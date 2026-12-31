"""Builders for the catalogs: OpenStreetMap data centres and dams, still and live cameras, and which map library providers answer.

OpenStreetMap features are read through QLever's OSM endpoint, which answers worldwide tag queries in seconds; the
public Overpass servers often turn whole-planet queries away. Only a middle point and the few tags a card shows are
asked for, so the lists stay small and no contact details ever come in. The map library is a list of agencies' own services; its refresh records
which of them still answer, and the library shows a note on any that failed two checks in a row.
"""

import csv
import io
import json
import math
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime

import httpx

from app.services import datastore
from app.services.refresh import RefreshError, dataset

OSM = "https://qlever.dev/api/osm-planet"
OSM_PREFIXES = ("PREFIX osmkey: <https://www.openstreetmap.org/wiki/Key:>\n"
                "PREFIX geo: <http://www.opengis.net/ont/geosparql#>\n"
                "PREFIX geof: <http://www.opengis.net/def/function/geosparql/>\n")
FEET = 0.3048
POINT = re.compile(r"POINT\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)", re.I)


def _packed(columns, rows):
    """A list as the names of its columns once and one short line a row: small to ship and readable in a diff."""
    lines = ",\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in rows)
    return f'{{"columns":{json.dumps(columns)},\n"rows":[\n{lines}\n]}}\n'.encode()


def _shipped_count(name):
    try:
        return len(datastore.read_json(name)["rows"])
    except (OSError, ValueError, KeyError, TypeError):
        return 0


# OpenStreetMap ---------------------------------------------------------------------------------------------------

def osm_points(fetch, where, tags):
    """What matches a pattern on ?osm, as dicts: `ref` ("way/12"), `lon`, `lat` and the asked `tags` ({name: OSM key})."""
    names = list(tags)
    asked = " ".join(f"OPTIONAL {{ ?osm osmkey:{key} ?{name} }}" for name, key in tags.items())
    query = (f"{OSM_PREFIXES}SELECT ?osm (geof:centroid(?shape) AS ?at) {' '.join('?' + name for name in names)} WHERE {{ "
             f"{{ SELECT DISTINCT ?osm WHERE {{ {where} }} }} ?osm geo:hasGeometry/geo:asWKT ?shape . {asked} }}")
    found = {}
    for row in fetch.table(OSM, query, ["osm", "at", *names]):
        ref = re.search(r"(node|way|relation)/\d+$", row["osm"])
        at = POINT.search(row["at"])
        if ref and at:
            found[ref[0]] = {"ref": ref[0], "lon": round(float(at[1]), 5), "lat": round(float(at[2]), 5),
                             **{name: " ".join(row[name].split()) for name in names}}
    return list(found.values())


def apart_km(one, other):
    """Kilometres between two places near each other (flat, which is enough for finding doubles)."""
    east = (one["lon"] - other["lon"]) * math.cos(math.radians(one["lat"]))
    return 111.2 * math.hypot(east, one["lat"] - other["lat"])


def without_doubles(places, same, reach_km):
    """One entry for a thing drawn in several pieces: of those `same` names alike and `reach_km` apart, the best described."""
    groups, kept = {}, []
    for place in sorted(places, key=lambda place: (-sum(1 for value in place.values() if value != ""), place["ref"])):
        name = same(place)
        near = groups.setdefault(name, []) if name else []
        if any(apart_km(place, other) <= reach_km for other in near):
            continue
        near.append(place)
        kept.append(place)
    return kept


def metres(text):
    """A height tag as metres: "74", "73,9 m" and "28 ft" are understood, anything else is None."""
    match = re.fullmatch(r"(\d+(?:[.,]\d+)?)\s*(m|metres|meters|ft|feet|'|)", (text or "").strip().lower())
    if not match:
        return None
    value = float(match[1].replace(",", ".")) * (FEET if match[2] in ("ft", "feet", "'") else 1)
    return round(value, 1) if 0 < value < 400 else None  # the tallest dam on Earth is a little over 300 m


def _osm_list(name, columns, places, least, what, log):
    old = _shipped_count(name)
    if len(places) < max(least, 0.85 * old):
        raise RefreshError(f"Only {len(places):,} {what} came back (now {old:,}); keeping the current copy.")
    log(f"{len(places):,} {what} (was {old:,})")
    rows = [[place[column] for column in columns] for place in places]
    for row in rows:
        while row[-1] == "":
            row.pop()  # most tags are missing: an empty tail need not be written
    return {name: _packed(columns, sorted(rows, key=lambda row: (row[0].split("/")[0], int(row[0].split("/")[1]))))}


@dataset("datacenters", "Data centres (OpenStreetMap)", ["infrastructure/datacenters.json"], 30,
         "OpenStreetMap via QLever (ODbL)", layers=["datacenters"])
def datacenters(fetch, log):
    found = osm_points(fetch, '{ ?osm osmkey:telecom "data_center" } UNION { ?osm osmkey:building "data_center" }', {
        "name": "name", "english": "name:en", "operator": "operator", "owner": "owner", "website": "website",
        "power": "input:electricity", "start": "start_date"})
    for place in found:
        place["name"] = place["english"] or place["name"]
    # A site and the building on it are often both mapped, under one name.
    places = without_doubles(found, lambda place: place["name"].casefold(), 0.3)
    return _osm_list("infrastructure/datacenters.json", ["ref", "lon", "lat", "name", "operator", "owner", "website", "power", "start"],
                     places, 3000, "data centres", log)


WIKIDATA = "https://qlever.dev/api/wikidata"
# Dams (Q12323 and its kinds) that Wikipedias in three languages or more write about, with their height in metres and power in watts.
KNOWN_DAMS = """PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX p: <http://www.wikidata.org/prop/>
PREFIX psn: <http://www.wikidata.org/prop/statement/value-normalized/>
PREFIX wikibase: <http://wikiba.se/ontology#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?item (SAMPLE(?at) AS ?place) (SAMPLE(?label) AS ?name) (MAX(?articles) AS ?links) (MAX(?high) AS ?height) (MAX(?watt) AS ?watts) WHERE {
  { SELECT DISTINCT ?item WHERE { ?item wdt:P31/wdt:P279* wd:Q12323 } }
  ?item wdt:P625 ?at . ?item wikibase:sitelinks ?articles . FILTER(?articles >= 3)
  MINUS { ?item wdt:P576 ?ended }
  OPTIONAL { ?item rdfs:label ?label . FILTER(LANG(?label) = "en") }
  OPTIONAL { ?item p:P2048/psn:P2048/wikibase:quantityAmount ?high }
  OPTIONAL { ?item p:P2109/psn:P2109/wikibase:quantityAmount ?watt }
} GROUP BY ?item"""
WIDELY_KNOWN = 5  # articles in this many languages put a dam on the map even where OpenStreetMap does not mark one


def known_dams(fetch):
    """Those dams by Wikidata id: name, position, number of articles, height and output."""
    found = {}
    for row in fetch.table(WIKIDATA, KNOWN_DAMS, ["item", "place", "name", "links", "height", "watts"]):
        at = POINT.search(row["place"])
        if not at:
            continue
        watts = float(row["watts"] or 0)
        found[row["item"].rsplit("/", 1)[1]] = {
            "name": row["name"], "lon": round(float(at[1]), 5), "lat": round(float(at[2]), 5), "links": int(row["links"]),
            "height": metres(str(round(float(row["height"]), 1))) if row["height"] else None,
            "output": f"{watts / 1e6:,.4g} MW" if 1e5 <= watts < 1e9 else f"{round(watts / 1e6):,} MW" if watts >= 1e9 else ""}
    return found


def notable_dams(mapped, known):
    """The dams for a world map, from OpenStreetMap's (as `osm_points` gives them) and the widely known ones of Wikidata.

    OpenStreetMap has over 270,000 dams, mostly farm ponds. One belongs here when it makes power, when an encyclopedia
    writes about it, or when it has a name and is "large" as the International Commission on Large Dams counts it: 15 m.
    """
    places = []
    for dam in mapped:
        article = known.get(dam["wikidata"], {})
        height = metres(dam["tall"]) or article.get("height")
        if not (dam["power"] in ("plant", "generator") or dam["wikipedia"] or article or dam["name"] and height and height >= 15):
            continue
        output = next((text for text in (dam["plant"], dam["generator"]) if re.match(r"\d", text)), "") or article.get("output", "")
        places.append({**dam, "name": dam["english"] or article.get("name") or dam["name"], "height": height or "", "output": output})
    # A long dam is drawn as several lines, or as its wall and its outline.
    places = without_doubles(places, lambda dam: dam["wikidata"] or dam["name"].casefold(), 3)
    places = without_doubles(places, lambda dam: dam["name"].casefold(), 3)
    drawn, cells = {dam["wikidata"] for dam in places}, {}
    for dam in places:
        cells.setdefault((math.floor(dam["lon"] * 20), math.floor(dam["lat"] * 20)), []).append(dam)
    blank = dict.fromkeys(("operator", "owner", "website", "start"), "")
    for item, dam in known.items():
        if item in drawn or dam["links"] < WIDELY_KNOWN or not dam["name"]:
            continue
        x, y = math.floor(dam["lon"] * 20), math.floor(dam["lat"] * 20)
        near = (other for i in (-1, 0, 1) for j in (-1, 0, 1) for other in cells.get((x + i, y + j), ()))
        if not any(apart_km(dam, other) < 2 for other in near):
            places.append({**blank, **dam, "ref": f"wikidata/{item[1:]}", "height": dam["height"] or ""})
    return places


@dataset("dams", "Notable dams", ["infrastructure/dams.json"], 30, "OpenStreetMap (ODbL) and Wikidata (CC0) via QLever", layers=["dams"])
def dams(fetch, log):
    known = known_dams(fetch)
    if len(known) < 2000:
        raise RefreshError(f"Wikidata listed only {len(known):,} dams; keeping the current copy.")
    keys = ("power", "wikipedia", "wikidata", "height")
    mapped = osm_points(fetch, '?osm osmkey:waterway "dam" . ' + " UNION ".join(f"{{ ?osm osmkey:{key} ?any }}" for key in keys), {
        "name": "name", "english": "name:en", "operator": "operator", "owner": "owner", "website": "website", "tall": "height",
        "plant": "plant:output:electricity", "generator": "generator:output:electricity", "start": "start_date",
        "power": "power", "wikipedia": "wikipedia", "wikidata": "wikidata"})
    return _osm_list("infrastructure/dams.json", ["ref", "lon", "lat", "name", "height", "output", "operator", "owner", "website", "start"],
                     notable_dams(mapped, known), 2500, "dams", log)


# Cameras ---------------------------------------------------------------------------------------------------------

TRIPCHECK_LIST = "https://www.tripcheck.com/Scripts/map/data/cctvinventory.js"
TOKYO_PACKAGE = "https://catalog.data.metro.tokyo.lg.jp/api/3/action/package_show"
TOKYO_DATASET = "t000014d0000000028"  # "Positions of the river monitoring cameras", CC BY 4.0
YOUTUBE_LINK = re.compile(r"https://(?:youtu\.be/|www\.youtube\.com/(?:watch\?v=|live/))([\w-]{11})(?:[?&].*)?")


def _place_in(row, lat, lon, box):
    """A row's position when it is a number inside [south, west, north, east], else None."""
    try:
        at = float(row.get(lat)), float(row.get(lon))
    except (TypeError, ValueError):
        return None
    return (round(at[0], 5), round(at[1], 5)) if box[0] <= at[0] <= box[2] and box[1] <= at[1] <= box[3] else None


def oregon_cameras(payload):
    """Rows of Oregon DOT's camera inventory (an ArcGIS feature set): ["oregon", number, name, lat, lon, picture file]."""
    rows = {}
    for feature in payload.get("features") or []:
        item = feature.get("attributes") or {}
        picture, at = str(item.get("filename") or ""), _place_in(item, "latitude", "longitude", (41, -125, 47, -116))
        if at and re.fullmatch(r"[^/\\?#]+\.jpe?g", picture, re.I):
            name = " ".join(str(item.get("title") or picture.rsplit(".", 1)[0]).split())
            rows[picture] = ["oregon", str(item.get("cameraId")), name, *at, picture]
    return sorted(rows.values(), key=lambda row: (row[2], row[1]))


def tokyo_cameras(table):
    """Rows of Tokyo's river camera list (CSV): ["tokyo", number, "station (river)", lat, lon, YouTube id]."""
    rows = []
    for item in csv.DictReader(io.StringIO(table.lstrip("\ufeff"))):
        video = YOUTUBE_LINK.fullmatch((item.get("URL（動画）") or "").strip())
        at = _place_in(item, "緯度", "経度", (35, 138.5, 36, 140.2))
        station, river = (item.get("観測所名（映像監視局）") or "").strip(), (item.get("河川名") or "").strip()
        if video and at and station:
            rows.append(["tokyo", (item.get("番号") or "").strip(), f"{station} ({river})" if river else station, *at, video[1]])
    return rows


@dataset("world-cameras", "Oregon road and Tokyo river cameras", ["cameras/oregon-tokyo.json"], 7,
         "Oregon DOT TripCheck inventory; Tokyo Metropolitan Government open data (CC BY 4.0)", layers=["world-cameras"])
def world_cameras(fetch, log):
    oregon = oregon_cameras(fetch.json(TRIPCHECK_LIST))
    if len(oregon) < 500:
        raise RefreshError(f"TripCheck listed only {len(oregon)} cameras; keeping the current list.")
    # The catalog names the current file, whose address changes with the year.
    package = fetch.json(TOKYO_PACKAGE, params={"id": TOKYO_DATASET}).get("result") or {}
    tables = [item.get("url") for item in package.get("resources") or [] if str(item.get("format")).upper() == "CSV"]
    if not tables or not str(tables[-1]).startswith("https://"):
        raise RefreshError("Tokyo's open data catalog no longer names a camera list; keeping the current list.")
    tokyo = tokyo_cameras(fetch.text(tables[-1]))
    if len(tokyo) < 60:
        raise RefreshError(f"Tokyo listed only {len(tokyo)} river cameras; keeping the current list.")
    log(f"{len(oregon):,} Oregon road cameras, {len(tokyo):,} Tokyo river cameras")
    return {"cameras/oregon-tokyo.json": _packed(["source", "id", "name", "lat", "lon", "media"], oregon + tokyo)}


# Map library -----------------------------------------------------------------------------------------------------

def tile_numbers(lon, lat, zoom):
    lat = max(-85.0, min(85.0, lat))
    count = 2 ** zoom
    x = int((lon + 180) / 360 * count) % count
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * count)
    return x, min(count - 1, max(0, y))


def probe_url(entry):
    """One request that shows whether an entry's provider still answers: a picture from the middle of its area, the
    description of its service, or the first bytes of its file."""
    url = entry["url"]
    if entry["type"] != "tiles":
        if entry.get("format") == "arcgis":
            return url.rstrip("/") + "?f=json"
        return (entry.get("files") or {}).get("list_url", url)
    west, south, east, north = entry.get("box") or (-10, 35, 10, 55)
    first, last = entry.get("zoom") or (0, 18)
    zoom = max(first, min(last, 10))
    x, y = tile_numbers((west + east) / 2, (south + north) / 2, zoom)
    size = 40075016.68557849 / 2 ** zoom
    left, top = x * size - 20037508.342789244, 20037508.342789244 - y * size
    flipped = str(2 ** zoom - 1 - y)
    for mark, value in {"{z}": str(zoom), "{x}": str(x), "{y}": str(y), "{-y}": flipped, "{reverseY}": flipped,
                        "{bbox-epsg-3857}": f"{left},{top - size},{left + size},{top}"}.items():
        url = url.replace(mark, value)
    return url


@dataset("library-health", "Map library: which providers answer", ["library-health.json"], 7,
         "Each map library entry's own provider")
def library_health(fetch, log):
    entries = json.loads((datastore.BUNDLED / "map-library.json").read_text(encoding="utf-8"))["entries"]
    try:
        earlier = datastore.read_json("library-health.json").get("entries", {})
    except (OSError, ValueError):
        earlier = {}

    def check(entry):
        url = probe_url(entry)
        try:
            with fetch.http.stream("GET", url, timeout=httpx.Timeout(25, connect=10)) as response:
                next(response.iter_bytes(), b"")
                return response.status_code
        except httpx.HTTPError as error:
            # A server that leaves a link out of its certificate chain is refused here, while browsers, which ask for the
            # pictures, look the link up themselves. It did answer.
            return 0 if entry["type"] == "tiles" and "unable to get local issuer" in str(error) else None

    with ThreadPoolExecutor(6) as pool:
        codes = list(pool.map(check, entries))
    failing = sum(1 for code in codes if code is None or code >= 400)
    if entries and failing > 0.6 * len(entries):
        raise RefreshError(f"{failing} of {len(entries)} providers failed at once: the network looks down.")
    today = datetime.now(UTC).date().isoformat()
    health = {}
    for entry, code in zip(entries, codes, strict=True):
        ok = code is not None and code < 400
        before = earlier.get(entry["id"], {})
        health[entry["id"]] = {"ok": ok, "status": code, "checked": today,
                               "failures": 0 if ok else before.get("failures", 0) + 1,
                               "last_ok": today if ok else before.get("last_ok")}
    log(f"{len(entries) - failing} of {len(entries)} providers answered")
    return {"library-health.json": json.dumps({"checked": today, "entries": health}, indent=1).encode()}
