"""S2 Underground GhostMaps: open-source intelligence map products (KMZ) from a public GitHub repository.

Licence: CC BY-NC-SA 4.0 ("S2 Underground © 2025 by S2A1"). Non-commercial use only, with
attribution, and shares must keep the same licence. Every layer says so in its access line and credit.

The repository is not ours, so nothing pushes changes: the branch head is read from git's smart-HTTP
ref advertisement (half a kilobyte, outside GitHub's REST rate limit) at most every
GHOSTMAPS_POLL_SECONDS (default 15, at least 5). Only a new commit costs REST calls (one tree listing,
cached on disk by commit). Each product's newest edition is fetched by a commit-pinned raw URL and kept
on disk by blob sha, then read here into GeoJSON features: KML placemarks with their name, folder,
time, colour and plain-text description. Adapted from MIT-licensed prior work (THIRD_PARTY_NOTICES.md)
and src/layers/ghostMaps/catalog.js (MIT); the KML reader is Panopta's own.
"""

import io
import json
import os
import pathlib
import re
import zipfile
from datetime import UTC, datetime
from html import unescape
from urllib.parse import quote
from xml.etree import ElementTree

from app.services.feeds.geo import collect, shape
from app.services.feeds.http import FeedError

REPO = "s2underground/GhostMaps"
REPO_URL = f"https://github.com/{REPO}"
LICENCE_URL = "https://creativecommons.org/licenses/by-nc-sa/4.0/"
CREDIT = "S2 Underground GhostMaps © S2A1, CC BY-NC-SA 4.0 (non-commercial)"
CACHE = pathlib.Path(__file__).resolve().parents[3] / ".cache" / "ghostmaps"
MAX_FILE_BYTES = 50 * 1024 * 1024
MAX_INFLATED = 120 * 1024 * 1024
MAX_FEATURES = 20000


def poll_seconds(raw=None):
    raw = os.getenv("GHOSTMAPS_POLL_SECONDS", "") if raw is None else raw
    try:
        return max(5, int(float(raw)))
    except (TypeError, ValueError):
        return 15


ARCGIS = "ArcGIS Data for ATAK (KMZs)/"
INCIDENTS = "Incident Response Products for ATAK (KMZs and Documents)/"
# Curated products, each a series of dated uploads whose newest edition wins. Patterns match whole
# paths, so a renamed folder makes a product drop out instead of matching something else.
PRODUCTS = [
    ("cip", "Common Intelligence Picture", re.compile(rf"^{re.escape(ARCGIS)}Common Intelligence Picture/Master Database/[^/]+\.kmz$", re.I), "#ff6b6b"),
    ("cip-30d", "Intelligence picture, last 30 days", re.compile(rf"^{re.escape(ARCGIS)}Common Intelligence Picture/30-Day Pulls/[^/]+\.kmz$", re.I), "#ff9f43"),
    ("border-crisis", "Border crisis map", re.compile(rf"^{re.escape(ARCGIS)}Border Crisis Map/S2Underground_Border_Crisis_Map[^/]*\.kmz$", re.I), "#feca57"),
    ("iran-cip", "Iran intelligence picture", re.compile(rf"^{re.escape(INCIDENTS)}Iran[^/]*/Iran Common Intelligence Picture/[^/]+\.kmz$", re.I), "#48dbfb"),
    ("iran-kinetic", "Iran kinetic events", re.compile(rf"^{re.escape(INCIDENTS)}Iran[^/]*/Iran Kinetic Events/[^/]+\.kmz$", re.I), "#ee5253"),
    ("yemen-flot", "Yemen front line", re.compile(rf"^{re.escape(INCIDENTS)}Yemen[^/]*/Yemen FLOT[^/]*\.kmz$", re.I), "#10ac84"),
]

MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
DATE_IN_NAME = re.compile(r"(january|february|march|april|may|june|july|august|september|sept|october|november|december|"
                          r"jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)[ _-]?(\d{1,2})(?:st|nd|rd|th)?[ ,_-]+(20\d\d)", re.I)
EDITION = re.compile(r"(?:[ _-]export)?[ _-]v?(\d{1,3})$", re.I)


def edition_of(path):
    """(date, edition) written in an S2 file name; undated names sort below every dated one."""
    stem = re.sub(r"\.km[lz]$", "", path.rsplit("/", 1)[-1], flags=re.I)
    match = DATE_IN_NAME.search(stem)
    when = None
    if match:
        try:
            when = datetime(int(match[3]), MONTHS.index(match[1][:3].lower()) + 1, int(match[2]), tzinfo=UTC)
        except ValueError:
            when = None
    tail = stem[match.end():] if match else stem
    found = EDITION.search(tail)
    return when, int(found[1]) if found else 0


def build_catalog(tree):
    """The newest edition of each curated product in a repository tree listing."""
    products = []
    for product_id, title, pattern, colour in PRODUCTS:
        candidates = [item for item in tree if item.get("type") == "blob" and pattern.match(item.get("path", ""))
                      and "/archive/" not in item["path"].lower() and int(item.get("size") or 0) <= MAX_FILE_BYTES]
        if not candidates:
            continue

        def rank(item):
            when, number = edition_of(item["path"])
            return (when is not None, when or datetime.min.replace(tzinfo=UTC), number, item["path"])

        best = max(candidates, key=rank)
        when, _ = edition_of(best["path"])
        products.append({"id": product_id, "title": title, "color": colour, "path": best["path"], "sha": best["sha"],
                         "size": int(best.get("size") or 0), "edition": when.date().isoformat() if when else None})
    return products


def head_from_advertisement(text):
    for line in text.splitlines():
        match = re.search(r"([0-9a-f]{40}) (?:HEAD|refs/heads/main)", line)
        if match:
            return match[1]
    return None


async def head(client):
    async def load():
        raw = await client.read(f"{REPO_URL}.git/info/refs", {"service": "git-upload-pack"}, max_bytes=64 * 1024,
                                headers={"User-Agent": "Panopta/0.1"})
        sha = head_from_advertisement(raw.decode("latin-1"))
        if not sha:
            raise FeedError("GitHub did not say which commit GhostMaps is on.")
        return sha
    return await client.cached(("ghostmaps", "head"), poll_seconds(), load)


def _github_headers():
    token = os.getenv("GITHUB_TOKEN", "").strip()
    return {"Accept": "application/vnd.github+json", "User-Agent": "Panopta/0.1", **({"Authorization": f"Bearer {token}"} if token else {})}


async def catalog(client):
    """The current products, rebuilt only when the branch head moves."""
    sha = await head(client)
    saved = CACHE / "catalog.json"
    try:
        known = json.loads(saved.read_text(encoding="utf-8"))
        if known.get("commit") == sha:
            return known
    except (OSError, ValueError):
        known = None

    async def load():
        try:
            listing = json.loads(await client.read(f"https://api.github.com/repos/{REPO}/git/trees/{sha}", {"recursive": "1"},
                                                   max_bytes=16 * 1024 * 1024, headers=_github_headers()))
        except Exception as error:  # noqa: BLE001 - rate limits and outages: keep the last catalogue if there is one
            if known:
                return known
            raise FeedError("GitHub did not list the GhostMaps files (it may be rate-limiting; try again later, "
                            "or set GITHUB_TOKEN).") from error
        if not isinstance(listing.get("tree"), list):
            raise FeedError("GitHub returned an unreadable GhostMaps file list.")
        result = {"commit": sha, "checked": datetime.now(UTC).isoformat(), "products": build_catalog(listing["tree"])}
        CACHE.mkdir(parents=True, exist_ok=True)
        saved.write_text(json.dumps(result), encoding="utf-8")
        return result
    return await client.cached(("ghostmaps", "catalog", sha), 3600, load)


async def kmz(client, commit, product):
    """A product file, from disk by blob sha or once from the commit-pinned raw URL."""
    path = CACHE / f"{product['sha']}.kmz"
    try:
        return path.read_bytes()
    except OSError:
        pass
    url = f"https://raw.githubusercontent.com/{REPO}/{commit}/{quote(product['path'])}"
    data = await client.read(url, max_bytes=MAX_FILE_BYTES, headers={"User-Agent": "Panopta/0.1"})
    CACHE.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return data


# --- KML ----------------------------------------------------------------------------------------
KML = "{http://www.opengis.net/kml/2.2}"


def _local(tag):
    return tag.rsplit("}", 1)[-1]


def _child(node, name):
    for item in node:
        if _local(item.tag) == name:
            return item
    return None


def _text(node, name):
    found = _child(node, name) if node is not None else None
    return (found.text or "").strip() if found is not None and found.text else ""


def _coords(text):
    out = []
    for chunk in (text or "").split():
        parts = chunk.split(",")
        try:
            lon, lat = float(parts[0]), float(parts[1])
        except (ValueError, IndexError):
            continue
        if -180 <= lon <= 180 and -90 <= lat <= 90:
            out.append([round(lon, 6), round(lat, 6)])
    return out


def _geometry(node):
    kind = _local(node.tag)
    if kind == "Point":
        points = _coords(_text(node, "coordinates"))
        return {"type": "Point", "coordinates": points[0]} if points else None
    if kind == "LineString":
        points = _coords(_text(node, "coordinates"))
        return {"type": "LineString", "coordinates": points} if len(points) >= 2 else None
    if kind == "Polygon":
        rings = []
        for boundary in node:
            if _local(boundary.tag) in ("outerBoundaryIs", "innerBoundaryIs"):
                ring = _child(boundary, "LinearRing")
                points = _coords(_text(ring, "coordinates")) if ring is not None else []
                if len(points) >= 4:
                    rings.insert(0, points) if _local(boundary.tag) == "outerBoundaryIs" else rings.append(points)
        return {"type": "Polygon", "coordinates": rings} if rings else None
    if kind == "MultiGeometry":
        parts = [g for g in (_geometry(child) for child in node) if g]
        if not parts:
            return None
        kinds = {p["type"] for p in parts}
        if len(kinds) == 1 and parts[0]["type"] in ("Point", "LineString", "Polygon"):
            return {"type": f"Multi{parts[0]['type']}", "coordinates": [p["coordinates"] for p in parts]}
        return {"type": "GeometryCollection", "geometries": parts}
    return None


def _kml_colour(value):
    """KML aabbggrr to #rrggbb."""
    value = (value or "").strip().lstrip("#")
    return f"#{value[6:8]}{value[4:6]}{value[2:4]}" if re.fullmatch(r"[0-9a-fA-F]{8}", value) else None


def _plain(html, limit=280):
    text = re.sub(r"<(style|script)[^>]*>.*?</\1>", " ", unescape(html or ""), flags=re.S | re.I)
    text = re.sub(r"\.[\w-]+\{[^}]*\}", " ", text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:limit] + ("…" if len(text) > limit else "")


def read_kmz(data, *, colour="#ff6b6b", subtitle="S2 Underground GhostMaps"):
    """KMZ or KML bytes to features. Raises FeedError for anything that is not readable KML."""
    try:
        if data[:2] == b"PK":
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                names = [n for n in archive.namelist() if n.lower().endswith(".kml")]
                main = "doc.kml" if "doc.kml" in names else (names[0] if names else None)
                if not main:
                    raise FeedError("The GhostMaps file holds no KML document.")
                if archive.getinfo(main).file_size > MAX_INFLATED:
                    raise FeedError("The GhostMaps KML is too large to read.")
                data = archive.read(main)
        if b"<!ENTITY" in data[:4096]:
            raise FeedError("The GhostMaps KML declares entities, which Panopta does not read.")
        root = ElementTree.fromstring(data)
    except (zipfile.BadZipFile, ElementTree.ParseError, KeyError) as error:
        raise FeedError("The GhostMaps file could not be read as KML.") from error

    styles = {}
    for node in root.iter():
        if _local(node.tag) == "Style" and node.get("id"):
            found = None
            for kind in ("IconStyle", "LineStyle", "PolyStyle"):
                block = _child(node, kind)
                found = found or (_kml_colour(_text(block, "color")) if block is not None else None)
            if found:
                styles[node.get("id")] = found
        elif _local(node.tag) == "StyleMap" and node.get("id"):
            for pair in node:
                if _text(pair, "key") == "normal":
                    styles.setdefault(f"map:{node.get('id')}", _text(pair, "styleUrl").lstrip("#"))

    features = []

    def walk(node, folders):
        for child in node:
            kind = _local(child.tag)
            if kind in ("Folder", "Document"):
                name = _text(child, "name")
                walk(child, [*folders, name] if kind == "Folder" and name else folders)
            elif kind == "Placemark" and len(features) < MAX_FEATURES:
                geometry = next((g for g in (_geometry(item) for item in child) if g), None)
                if not geometry:
                    continue
                style = _text(child, "styleUrl").lstrip("#")
                style = styles.get(f"map:{style}", style)
                tint = styles.get(style)
                # Icon tints are usually plain black or white over a coloured icon: use the product's colour then.
                details = {"Folder": " / ".join(folders[-2:]) or None,
                           "Color": tint if tint and tint.lower() not in ("#000000", "#ffffff") else colour}
                when = _text(_child(child, "TimeStamp"), "when") if _child(child, "TimeStamp") is not None else ""
                if when:
                    details["When"] = when[:19]
                raw = unescape(_text(child, "description"))
                # ArcGIS exports put the attributes in a two-column HTML table: keep them as fields.
                pairs = [(_plain(k, 40), _plain(v, 160)) for k, v in
                         re.findall(r"<tr[^>]*>\s*<td[^>]*>(.*?)</td>\s*<td[^>]*>(.*?)</td>", raw, re.S | re.I)]
                pairs = [(k, v) for k, v in pairs if k and v and v.lower() not in ("<null>", "null", "none")
                         and not re.search(r"(?i)^(shape|objectid|fid|globalid|name)$|(^|\s)shape(__\w+)?$|^shape__", k)]
                if len(pairs) >= 2:
                    for key, value in pairs[:10]:
                        details.setdefault(key, value)
                elif (description := _plain(raw)):
                    details["Notes"] = description
                extended = _child(child, "ExtendedData")
                for item in list(extended or [])[:6]:
                    label = item.get("name")
                    value = _plain(_text(item, "value"), 80)
                    if label and value and label not in details and not label.lower().startswith(("fid", "objectid", "shape")):
                        details[label[:40]] = value
                link = next((v for k, v in pairs if k.lower().startswith(("research", "source", "link")) and v.startswith("https://")), None)
                if link:
                    details = {k: v for k, v in details.items() if v != link}
                    details["url"] = link
                title = _text(child, "name")[:120]
                if not title or title.upper() == "NULL":
                    title = next((v for k, v in pairs if k.lower() in ("area_label", "control", "incidentname", "title")), "") or "GhostMaps item"
                # Mixed collections and multi-points become one feature per part, so none is lost.
                if geometry["type"] == "GeometryCollection":
                    parts = geometry["geometries"]
                elif geometry["type"] == "MultiPoint":
                    parts = [{"type": "Point", "coordinates": c} for c in geometry["coordinates"]]
                else:
                    parts = [geometry]
                for part in parts[:50]:
                    features.append(shape(part, title, subtitle, **details))
    walk(root, [])
    if not features:
        raise FeedError("This GhostMaps product has nothing to draw.")
    return collect(features)


async def load_product(product_id, client, _lat=None, _lon=None):
    current = await catalog(client)
    product = next((p for p in current["products"] if p["id"] == product_id), None)
    if not product:
        raise FeedError("This GhostMaps product is not in the repository right now (it may have been renamed).")
    data = await kmz(client, current["commit"], product)
    edition = f", edition of {product['edition']}" if product["edition"] else ""
    features = read_kmz(data, colour=product["color"], subtitle=f"GhostMaps · {product['title']}")
    return features, f"{CREDIT}{edition}"
