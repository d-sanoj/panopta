"""Map products that S2 Underground publishes as KMZ files in the public GitHub repository GhostMaps.

Each product is one map layer that follows the newest edition in its folder. A look at the repository costs one small
request to git's own address; its files are only listed again after a new commit, and a file is only fetched when its
contents are new. The data is licensed CC BY-NC-SA 4.0: non-commercial use, with credit.
"""

import asyncio
import hashlib
import io
import json
import os
import re
import tempfile
import zipfile
from contextlib import suppress
from datetime import date
from html import unescape
from pathlib import Path
from urllib.parse import quote
from xml.etree import ElementTree

import httpx

from app.core.config import APP_DIR
from app.services.feeds.geo import collect, shape
from app.services.feeds.http import FeedError

REPO = "s2underground/GhostMaps"
REPO_URL = f"https://github.com/{REPO}"
LICENCE_URL = "https://creativecommons.org/licenses/by-nc-sa/4.0/"
CREDIT = "S2 Underground GhostMaps © S2A1, CC BY-NC-SA 4.0 (non-commercial)"
MAX_FILE_BYTES = 50_000_000
MAX_INFLATED = 120_000_000
MAX_FEATURES = 20_000
CACHE = APP_DIR.parent / ".cache" / "ghostmaps"
LISTING = "listing.json"


# --- Products -----------------------------------------------------------------------------------
def _series(folder, name):
    """The files of one product: this folder itself (not the ones below it, such as an archive) and this start of a name.
    Both are matched whole, so a folder that is renamed leaves its product without files instead of with others."""
    return re.compile(rf"{re.escape(folder)}/{re.escape(name)}[^/]*\.km[zl]", re.I)


_ATAK = "ArcGIS Data for ATAK (KMZs)"
_INCIDENTS = "Incident Response Products for ATAK (KMZs and Documents)"
# (id, title, files, layer colour)
PRODUCTS = (
    ("cip", "Common Intelligence Picture",
     _series(f"{_ATAK}/Common Intelligence Picture/Master Database", "S2Underground_Common_Intelligence_Picture"), "#ff6b6b"),
    ("cip-30d", "Intelligence picture, last 30 days",
     _series(f"{_ATAK}/Common Intelligence Picture/30-Day Pulls", "S2Underground_Common_Intelligence_Picture_Last_30_Days"), "#ff9f43"),
    ("border-crisis", "Border crisis map", _series(f"{_ATAK}/Border Crisis Map", "S2Underground_Border_Crisis_Map"), "#feca57"),
    ("iran-cip", "Iran intelligence picture", _series(f"{_INCIDENTS}/Iran 2026/Iran Common Intelligence Picture", "Iran_CIP"), "#48dbfb"),
    ("iran-kinetic", "Iran kinetic events", _series(f"{_INCIDENTS}/Iran 2026/Iran Kinetic Events", "Iran_Kinetic_Events"), "#ee5253"),
    ("yemen-flot", "Yemen front line", _series(f"{_INCIDENTS}/Yemen 2026", "Yemen FLOT"), "#10ac84"),
)

MONTHS = {name: number for number, name in
          enumerate(("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1)}
# "June_02_2026", "Sep_5_2025", "August 24, 2026": an English month, a day and a year with any of the repository's separators.
NAMED_DATE = re.compile(r"(?<![a-z])([a-z]{3,9})[ _-]+(\d{1,2}),?[ _-]+(20\d\d)(?!\d)", re.I)
# "_v2", "_Export_v1" and "_Export_6" number the editions of one day.
EDITION = re.compile(r"[ _-](?:export[ _-]*v?|v)(\d{1,4})(?![a-z0-9])", re.I)


def edition_of(name):
    """(date as YYYY-MM-DD or None, edition number) that a file name states. A date that does not exist is none."""
    when = None
    for month, day, year in NAMED_DATE.findall(name):
        with suppress(KeyError, ValueError):
            when = date(int(year), MONTHS[month[:3].lower()], int(day)).isoformat()
    numbers = EDITION.findall(name)
    return when, int(numbers[-1]) if numbers else 0


def build_catalog(tree):
    """The products that have a usable file in a git tree listing, each with its newest edition."""
    newest = {}
    for item in tree:
        path, size = item.get("path") or "", item.get("size") or 0
        if item.get("type") != "blob" or not 0 < size <= MAX_FILE_BYTES:
            continue
        for identifier, _title, files, _colour in PRODUCTS:
            if files.fullmatch(path):
                name = path.rsplit("/", 1)[1]
                when, number = edition_of(name)
                order = (when or "", number, name)
                if identifier not in newest or order > newest[identifier][0]:
                    newest[identifier] = order, item
                break
    return [{"id": identifier, "title": title, "color": colour, "edition": newest[identifier][0][0] or None,
             "path": newest[identifier][1]["path"], "sha": newest[identifier][1]["sha"], "size": newest[identifier][1]["size"]}
            for identifier, title, _files, colour in PRODUCTS if identifier in newest]


# --- The repository -----------------------------------------------------------------------------
def poll_seconds(value=None):
    """How long to wait between looks for a new commit: 15 seconds unless set otherwise, never under 5."""
    try:
        return max(5, int(os.getenv("GHOSTMAPS_POLL_SECONDS", "") if value is None else value))
    except ValueError:
        return 15


def head_from_advertisement(text):
    """The commit HEAD points at in git's list of refs, which always names it first; None when it is not there."""
    found = re.search(r"([0-9a-f]{40}) HEAD[\0\n]", text)
    return found[1] if found else None


async def head(client):
    """The newest commit, from the address every `git fetch` starts at: it does not count against the API's hourly limit."""
    async def load():
        body = await client.read(f"{REPO_URL}.git/info/refs", {"service": "git-upload-pack"}, max_bytes=2_000_000)
        commit = head_from_advertisement(body.decode("latin-1"))
        if not commit:
            raise FeedError("GitHub did not say which commit GhostMaps is at.")
        return commit

    return await client.cached(("ghostmaps-head",), poll_seconds(), load)


def _save(path, data):
    """Write beside the file and move it into place, so that a crash leaves the old file or the new one, never a half.
    A disk that cannot be written to only costs the next download."""
    part = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, suffix=".part", delete=False) as out:
            part = Path(out.name)
            out.write(data)
        part.replace(path)
    except OSError:
        if part:
            with suppress(OSError):
                part.unlink(missing_ok=True)


def _kept_listing():
    """The last listing as {"commit", "files"}, or None."""
    try:
        kept = json.loads((CACHE / LISTING).read_text(encoding="utf-8"))
        return kept if isinstance(kept["commit"], str) and isinstance(kept["files"], list) else None
    except (OSError, ValueError, LookupError, TypeError):
        return None


async def _list_files(client, commit):
    """One REST call for every file of a commit. Only the map files are kept."""
    url = f"https://api.github.com/repos/{REPO}/git/trees/{commit}"
    headers = {"Accept": "application/vnd.github+json"}
    token = os.getenv("GITHUB_TOKEN", "").strip()
    try:
        body = await client.read(url, {"recursive": 1}, max_bytes=8_000_000,
                                 headers={**headers, "Authorization": f"Bearer {token}"} if token else headers)
    except httpx.HTTPStatusError as error:
        if not token or error.response.status_code != 401:
            raise
        # A token that has run out must not take away what works without one.
        body = await client.read(url, {"recursive": 1}, max_bytes=8_000_000, headers=headers)
    answer = json.loads(body)
    if answer.get("truncated") or not isinstance(answer.get("tree"), list):
        raise FeedError("GitHub sent only part of the list of GhostMaps files.")
    return [{key: item.get(key) for key in ("type", "path", "sha", "size")} for item in answer["tree"]
            if str(item.get("path")).lower().endswith((".kmz", ".kml")) and re.fullmatch(r"[0-9a-f]{40}", str(item.get("sha")))]


def _sweep(products):
    """Remove kept files that no product uses any more, and parts an interrupted write left behind."""
    wanted = {LISTING, *(product["sha"] + ".kmz" for product in products)}
    with suppress(OSError):
        for path in CACHE.iterdir():
            if path.is_file() and path.name not in wanted:
                path.unlink(missing_ok=True)


async def catalog(client):
    """{"commit", "products"} of the newest commit; of the last one known while GitHub does not answer."""
    async def load(commit):
        files = await _list_files(client, commit)
        _save(CACHE / LISTING, json.dumps({"commit": commit, "files": files}).encode())
        _sweep(build_catalog(files))
        return {"commit": commit, "files": files}

    kept = _kept_listing()
    try:
        commit = await head(client)
        # The cache remembers a refusal for some minutes, so a spent hourly limit is not asked about at every look.
        listing = kept if kept and kept["commit"] == commit else \
            await client.cached(("ghostmaps-files", commit), 86400, lambda: load(commit))
    except FeedError:
        if not kept:
            raise
        listing = kept
    return {"commit": listing["commit"], "products": build_catalog(listing["files"])}


def _blob_sha(data):
    """The name git gives these contents, which tells a whole file from a damaged one."""
    return hashlib.sha1(b"blob %d\0" % len(data) + data, usedforsecurity=False).hexdigest()


async def kmz(client, commit, product):
    """The bytes of a product's file: the copy kept on disk, else fetched once from the commit it belongs to."""
    kept = CACHE / f"{product['sha']}.kmz"

    def read_kept():
        with suppress(OSError):
            data = kept.read_bytes()
            return data if _blob_sha(data) == product["sha"] else None

    data = await asyncio.to_thread(read_kept)
    if data is None:
        data = await client.read(f"https://raw.githubusercontent.com/{REPO}/{commit}/{quote(product['path'])}",
                                 max_bytes=MAX_FILE_BYTES, timeout=60)
        if _blob_sha(data) != product["sha"]:
            raise FeedError("The GhostMaps file did not arrive whole.")
        await asyncio.to_thread(_save, kept, data)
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
