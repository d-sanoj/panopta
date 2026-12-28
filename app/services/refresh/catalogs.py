"""Builders for the catalogs: OpenStreetMap data centres and dams, still-image cameras, transit feeds, map library.

OpenStreetMap features are read through QLever's OSM endpoint, which answers worldwide tag queries in seconds; the
public Overpass servers often turn whole-planet queries away. Camera lists with no public index (Japan's river cameras,
Tallinn's intersections) are curated: their refresh asks every camera once and leaves out the ones whose image is gone,
so a camera that comes back returns at the next refresh. The map library is curated too; its refresh records which
providers still answer, and the library shows a note on any that failed two checks in a row.
"""

import csv
import io
import json
import math
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from urllib.parse import quote, urlsplit

import httpx

from app.services import datastore
from app.services.refresh import RefreshError, dataset

OSM = "https://qlever.dev/api/osm-planet"
OSM_PREFIXES = ("PREFIX osmkey: <https://www.openstreetmap.org/wiki/Key:>\n"
                "PREFIX geo: <http://www.opengis.net/ont/geosparql#>\n")
KEY_PREFIX = "https://www.openstreetmap.org/wiki/Key:"
# Contact details are left out of the published copy: the map never shows them, and they identify people.
CONTACT_KEY = re.compile(r"(^|:)(e-?mail|phone|fax|mobile|whatsapp|telegram)($|:)|^contact:", re.I)
CONTACT_TEXT = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+|\+?\d[\d ()./-]{7,}\d")
FREE_TEXT = {"note", "description", "fixme", "FIXME", "comment"}


# OpenStreetMap ---------------------------------------------------------------------------------------------------

def parse_wkt(text):
    """A GeoJSON geometry from the WKT QLever gives (POINT, LINESTRING, POLYGON and their MULTI forms)."""
    text = (text or "").strip().strip('"')
    text = re.sub(r'"?\^\^<[^>]+>$', "", text).strip('"')
    match = re.match(r"^\s*(MULTIPOLYGON|POLYGON|MULTILINESTRING|LINESTRING|MULTIPOINT|POINT)\s*(\(.*\))\s*$", text, re.I | re.S)
    if not match:
        return None
    kind, body = match[1].upper(), match[2]

    def coords(chunk):
        pairs = []
        for pair in chunk.strip().strip("()").split(","):
            parts = pair.split()
            if len(parts) < 2:
                continue
            pairs.append([round(float(parts[0]), 7), round(float(parts[1]), 7)])
        return pairs

    def groups(chunk, depth):
        # Split "(a),(b)" at the given nesting depth into its parts.
        out, level, start = [], 0, None
        for index, char in enumerate(chunk):
            if char == "(":
                level += 1
                if level == depth:
                    start = index
            elif char == ")":
                if level == depth and start is not None:
                    out.append(chunk[start:index + 1])
                level -= 1
        return out

    try:
        if kind == "POINT":
            point = coords(body)
            return {"type": "Point", "coordinates": point[0]} if point else None
        if kind in ("LINESTRING", "MULTIPOINT"):
            return {"type": "LineString" if kind == "LINESTRING" else "MultiPoint", "coordinates": coords(body)}
        if kind in ("POLYGON", "MULTILINESTRING"):
            rings = [coords(ring) for ring in groups(body, 2)]
            return {"type": "Polygon" if kind == "POLYGON" else "MultiLineString", "coordinates": rings}
        polygons = [[coords(ring) for ring in groups(polygon, 2)] for polygon in groups(body[1:-1], 1)]
        return {"type": "MultiPolygon", "coordinates": polygons}
    except ValueError:
        return None


def osm_ref(uri):
    """("way", 123) from https://www.openstreetmap.org/way/123."""
    match = re.search(r"openstreetmap\.org/(node|way|relation)/(\d+)", uri or "")
    return (match[1], int(match[2])) if match else (None, None)


def public_tags(tags):
    """Tags without contact details, and free-text notes that carry an address or a number."""
    return {key: value for key, value in tags.items()
            if not CONTACT_KEY.search(key) and not (key in FREE_TEXT and CONTACT_TEXT.search(value))}


def osm_features(fetch, where, *, extra=None):
    """Features matching a SPARQL pattern on ?osm: their geometry and their public tags."""
    shapes = fetch.sparql(OSM, OSM_PREFIXES + f"SELECT ?osm ?wkt WHERE {{ {where} ?osm geo:hasGeometry/geo:asWKT ?wkt }}",
                          timeout=600)
    tags = fetch.sparql(OSM, OSM_PREFIXES + f"SELECT ?osm ?key ?value WHERE {{ {where} ?osm ?key ?value . "
                                            f'FILTER(STRSTARTS(STR(?key), "{KEY_PREFIX}")) }}', timeout=600)
    by_osm = {}
    for row in tags:
        by_osm.setdefault(row["osm"], {})[row["key"][len(KEY_PREFIX):]] = row["value"]
    features, seen = [], set()
    for row in shapes:
        kind, number = osm_ref(row["osm"])
        geometry = parse_wkt(row.get("wkt"))
        if not kind or not geometry or row["osm"] in seen:
            continue
        seen.add(row["osm"])
        osm_id = -number if kind == "relation" else number
        found = public_tags(by_osm.get(row["osm"], {}))
        properties = {"id": len(features) + 1, "tags": found, "osm_id": osm_id, "osm_type": kind}
        properties.update((extra or (lambda _tags: {}))(found))
        features.append({"id": osm_id, "type": "Feature", "geometry": geometry, "properties": properties})
    features.sort(key=lambda feature: (feature["properties"]["osm_type"], feature["properties"]["osm_id"]))
    return features


def _lines(features):
    return "".join(json.dumps(feature, ensure_ascii=False, separators=(",", ":")) + "\n" for feature in features).encode()


def _bundled_count(name):
    try:
        return len(datastore.read_lines(name))
    except (OSError, ValueError):
        return 0


@dataset("datacenters", "Data centres (OpenStreetMap)", ["infrastructure/datacenters.geojsonl"], 30,
         "OpenStreetMap via QLever (ODbL)", layers=["datacenters"])
def datacenters(fetch, log):
    features = osm_features(fetch, '{ ?osm osmkey:telecom "data_center" } UNION { ?osm osmkey:building "data_center" }',
                            extra=lambda tags: {"type": "data_center"})
    old = _bundled_count("infrastructure/datacenters.geojsonl")
    if len(features) < 0.85 * old:
        raise RefreshError(f"Only {len(features):,} data centres came back (now {old:,}); keeping the current copy.")
    log(f"{len(features):,} data centres (was {old:,})")
    return {"infrastructure/datacenters.geojsonl": _lines(features)}


@dataset("dams", "Hydropower dams (OpenStreetMap)", ["infrastructure/dams.geojsonl"], 30, "OpenStreetMap via QLever (ODbL)",
         layers=["dams"])
def dams(fetch, log):
    # The layer is the dams that are also power stations, as in Open Infrastructure Map's power layer, plus every dam
    # already in the shipped list (reservoir and pumping dams from that map's other layers, and the hand-added ones),
    # read again so their names and outlines stay current. One deleted from OpenStreetMap drops out.
    shipped = [json.loads(line)["id"] for line in (datastore.BUNDLED / "infrastructure" / "dams.geojsonl").open()
               if line.strip()]
    known = " ".join(f"<https://www.openstreetmap.org/{'relation' if osm_id < 0 else 'way'}/{abs(osm_id)}>"
                     for osm_id in shipped if isinstance(osm_id, int))
    where = ('{ ?osm osmkey:waterway "dam" . ?osm osmkey:power ?power . FILTER(?power IN ("plant", "generator")) } '
             f"UNION {{ VALUES ?osm {{ {known} }} }}")
    features = osm_features(fetch, where, extra=lambda tags: {
        "name": tags.get("name", ""), "output": tags.get("plant:output:electricity") or tags.get("generator:output:electricity", ""),
        "source": tags.get("plant:source") or tags.get("generator:source", "")})
    old = _bundled_count("infrastructure/dams.geojsonl")
    if len(features) < 0.75 * old:
        raise RefreshError(f"Only {len(features):,} dams came back (now {old:,}); keeping the current copy.")
    log(f"{len(features):,} dams (was {old:,})")
    return {"infrastructure/dams.geojsonl": _lines(features)}


# Cameras ---------------------------------------------------------------------------------------------------------

TRIPCHECK_LIST = "https://www.tripcheck.com/Scripts/map/data/cctvinventory.js"
TRIPCHECK_IMAGES = "https://www.tripcheck.com/roadcams/cams/"
MLIT_IMAGES = "https://cam.river.go.jp/cam/now/"
TALLINN_IMAGES = "https://ristmikud.tallinn.ee/last/"


def tripcheck_rows(payload):
    """Oregon DOT's camera inventory (an ArcGIS feature set) as camera-pack rows."""
    rows = []
    for feature in payload.get("features") or []:
        item = feature.get("attributes") or {}
        filename, lat, lon = item.get("filename"), item.get("latitude"), item.get("longitude")
        if not isinstance(filename, str) or not re.fullmatch(r"[^/?#]+\.jpe?g", filename, re.I):
            continue
        if not (isinstance(lat, (int, float)) and isinstance(lon, (int, float)) and 41 <= lat <= 47 and -125 <= lon <= -116):
            continue
        url = TRIPCHECK_IMAGES + filename
        rows.append({"id": f"world-or-{item.get('cameraId')}", "name": " ".join(str(item.get("title") or filename).split()),
                     "city": "Oregon", "cityId": "oregon", "provider": "TripCheck (ODOT)", "lat": round(lat, 6),
                     "lon": round(lon, 6), "feedType": "image", "sourceKind": "tripcheck-odot",
                     "license": "Oregon DOT TripCheck public CCTV inventory", "credit": "Oregon Department of Transportation",
                     "url": url, "snapshotUrl": url, "frameRefreshMs": 300000})
    unique = {row["id"]: row for row in rows}
    return sorted(unique.values(), key=lambda row: row["id"])


def alive(fetch, rows, *, workers=4, give_up=0.25):
    """The rows whose image still answers. Only 404 and 410 count as gone; if many fail, the provider is down."""
    def check(row):
        url = row.get("snapshotUrl") or row.get("url")
        try:
            response = fetch.http.head(quote(url, safe=":/?=&%"), timeout=httpx.Timeout(20, connect=10))
            if response.status_code == 405:
                response = fetch.http.get(url, timeout=httpx.Timeout(20, connect=10), headers={"Range": "bytes=0-0"})
            return response.status_code
        except httpx.HTTPError:
            return None

    # Ask a few first: a provider that does not answer at all is reported in seconds, not after every camera times out.
    sample = rows[:8]
    with ThreadPoolExecutor(workers) as pool:
        first = list(pool.map(check, sample))
        if sample and all(code is None for code in first):
            raise RefreshError("The camera images could not be reached; the provider looks down.")
        codes = first + list(pool.map(check, rows[len(sample):]))
    unreachable = sum(1 for code in codes if code is None or code >= 500)
    if rows and unreachable > give_up * len(rows):
        raise RefreshError(f"{unreachable} of {len(rows)} camera images could not be reached; the provider looks down.")
    gone = [row for row, code in zip(rows, codes, strict=True) if code in (404, 410)]
    if rows and len(gone) > give_up * len(rows):
        raise RefreshError(f"{len(gone)} of {len(rows)} camera images are missing at once; keeping the list until that settles.")
    return [row for row, code in zip(rows, codes, strict=True) if code not in (404, 410)], len(gone)


def _camera_pack(name):
    """The curated list as shipped (not the last refreshed copy), so a camera that comes back returns."""
    return json.loads((datastore.BUNDLED / "camera-packs" / name).read_text(encoding="utf-8"))


@dataset("world-cameras", "Oregon road and Japan river cameras", ["camera-packs/world-image-cameras.json"], 7,
         "Oregon DOT TripCheck inventory; MLIT river cameras (checked one by one)", layers=["world-cameras"])
def world_cameras(fetch, log):
    oregon = tripcheck_rows(fetch.json(TRIPCHECK_LIST))
    if len(oregon) < 500:
        raise RefreshError(f"TripCheck listed only {len(oregon)} cameras; keeping the current list.")
    japan = [row for row in _camera_pack("world-image-cameras.json") if row.get("sourceKind") == "mlit-river"
             and str(row.get("url", "")).startswith(MLIT_IMAGES)]
    japan, gone = alive(fetch, japan)
    log(f"{len(oregon):,} Oregon cameras, {len(japan):,} Japan river cameras ({gone} gone)")
    rows = oregon + japan
    return {"camera-packs/world-image-cameras.json": json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode()}


@dataset("tallinn-cameras", "Tallinn intersection cameras", ["camera-packs/tallinn.json"], 7,
         "City of Tallinn (each camera checked)")
def tallinn_cameras(fetch, log):
    rows = [row for row in _camera_pack("tallinn.json") if str(row.get("url", "")).startswith(TALLINN_IMAGES)]
    rows, gone = alive(fetch, rows)
    log(f"{len(rows)} cameras ({gone} gone)")
    return {"camera-packs/tallinn.json": json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode()}


# Transit ---------------------------------------------------------------------------------------------------------

MOBILITY_CATALOG = "https://files.mobilitydatabase.org/feeds_v2.csv"


def _norm(url):
    parts = urlsplit((url or "").strip())
    return f"{parts.netloc.lower()}{parts.path.rstrip('/')}?{parts.query}"


def _bbox(row):
    try:
        south, north = float(row["location.bounding_box.minimum_latitude"]), float(row["location.bounding_box.maximum_latitude"])
        west, east = float(row["location.bounding_box.minimum_longitude"]), float(row["location.bounding_box.maximum_longitude"])
    except (KeyError, TypeError, ValueError):
        return None
    if not (-90 <= south < north <= 90 and -180 <= west < east <= 180):
        return None
    return south, west, north, east


def transit_rows(curated, catalog):
    """The curated feeds with moved addresses followed, plus the catalog's other open vehicle-position feeds."""
    by_id = {row.get("id"): row for row in catalog}
    by_url = {_norm(row.get("urls.direct_download")): row for row in catalog if row.get("data_type") == "gtfs_rt"}
    moved = 0
    rows = []
    for item in curated:
        found = by_url.get(_norm(item["url"]))
        target = by_id.get(found.get("redirect.id")) if found and found.get("status") in ("deprecated", "inactive") else None
        if (target and target.get("urls.direct_download", "").startswith("https://")
                and target.get("urls.authentication_type", "0") in ("", "0")):
            item = {**item, "url": target["urls.direct_download"]}
            moved += 1
        rows.append(item)
    listed = {_norm(row["url"]) for row in rows}
    added = []
    for row in catalog:
        url = row.get("urls.direct_download") or ""
        kinds = set(re.split(r"[|, ]+", row.get("entity_type") or ""))
        if (row.get("data_type") != "gtfs_rt" or "vp" not in kinds or row.get("status") not in ("", "active")
                or row.get("urls.authentication_type") not in ("", "0") or not url.startswith("https://")
                or not row.get("urls.license") or _norm(url) in listed):
            continue
        box = _bbox(row)
        if not box:
            continue
        south, west, north, east = box
        lat, lon = (south + north) / 2, (west + east) / 2
        reach = math.hypot((north - south) * 111, (east - west) * 111 * math.cos(math.radians(lat))) / 2
        if reach > 1500:
            continue  # a whole-continent feed is too broad to pick by distance
        provider = " ".join((row.get("provider") or row.get("name") or row["id"]).split())[:80]
        region = ", ".join(part for part in (row.get("location.municipality"), row.get("location.subdivision_name"),
                                             row.get("location.country_code")) if part)
        added.append({"id": f"mdb-{row['id']}", "name": provider, "region": region or provider, "url": url,
                      "license": "Provider licence (see link)", "license_url": row["urls.license"],
                      "lat": round(lat, 4), "lon": round(lon, 4), "radius": int(min(800, max(40, reach + 25))),
                      "credit": provider, "catalog": "Mobility Database"})
        listed.add(_norm(url))
    return rows + sorted(added, key=lambda row: row["id"]), moved, len(added)


@dataset("transit", "Transit vehicle-position feeds", ["transit-sources.json"], 14,
         "Curated list, checked against the Mobility Database catalog")
def transit(fetch, log):
    text = fetch.text(MOBILITY_CATALOG, timeout=120, max_bytes=40_000_000)
    catalog = list(csv.DictReader(io.StringIO(text)))
    if len(catalog) < 1000 or "urls.direct_download" not in (catalog[0] if catalog else {}):
        raise RefreshError("The Mobility Database catalog came back incomplete.")
    curated = json.loads((datastore.BUNDLED / "transit-sources.json").read_text(encoding="utf-8"))
    rows, moved, added = transit_rows(curated, catalog)
    log(f"{len(rows)} feeds: {moved} moved, {added} added from the catalog")
    return {"transit-sources.json": json.dumps(rows, ensure_ascii=False, indent=1).encode()}


# Map library -----------------------------------------------------------------------------------------------------

def tile_numbers(lon, lat, zoom):
    lat = max(-85.0, min(85.0, lat))
    count = 2 ** zoom
    x = int((lon + 180) / 360 * count) % count
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * count)
    return x, min(count - 1, max(0, y))


def probe_url(entry):
    """One request that shows whether an entry's provider still answers: a tile in the middle of its coverage, its
    service description, or its first bytes."""
    source = entry["source"]
    url = source["url"]
    bbox = (entry.get("coverage") or {}).get("bbox") or [-10, 35, 10, 55]
    lon, lat = (bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2
    if entry["kind"] == "tiles":
        zoom = max(source.get("minZoom", 0), min(source.get("maxZoom", 12), 10))
        x, y = tile_numbers(lon, lat, zoom)
        if source["format"] == "bbox":
            size = 40075016.68557849 / 2 ** zoom
            west, north = -20037508.342789244 + x * size, 20037508.342789244 - y * size
            return url.replace("{bbox-epsg-3857}", f"{west},{north - size},{west + size},{north}")
        return (url.replace("{z}", str(zoom)).replace("{x}", str(x)).replace("{y}", str(y))
                .replace("{-y}", str(2 ** zoom - 1 - y)).replace("{reverseY}", str(2 ** zoom - 1 - y))
                .replace("{s}", "a"))
    if source.get("format") == "arcgis":
        return url.rstrip("/") + "?f=json"
    if source.get("format") == "geoparquet" and isinstance(source.get("partitions"), dict):
        return source["partitions"]["listUrl"]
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
        except httpx.HTTPError:
            return None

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
