"""The Data Library: maps and data sets that agencies publish themselves, listed in app/data/map-library.json, and the
readers for the formats they come in."""

import asyncio
import csv
import heapq
import json
import math
import os
import re
import struct
import time
from functools import partial
from io import StringIO
from itertools import islice
from pathlib import Path
from urllib.parse import quote, urlsplit
from xml.etree import ElementTree

import httpx

from app.core.config import APP_DIR, DATA_DIR
from app.services import datastore
from app.models.layers import Layer, Source
from app.services.feeds.geo import collect, point, shape
from app.services.feeds.http import FeedError


def opt_in_setting(value):
    """Entries whose licence asks the server's owner to opt in. Unset, empty or "all" turns them all on; "none" turns
    them all off; a comma-separated list of entry IDs turns on only those. None stands for all."""
    value = (value or "").strip()
    if value.lower() in ("", "all"):
        return None
    if value.lower() == "none":
        return set()
    return {item.strip() for item in value.split(",") if item.strip()}


OPT_IN = opt_in_setting(os.getenv("MAP_LIBRARY_OPT_IN"))
# Your own entries: one JSON file each, or a list of them, in this folder (git-ignored), checked like the bundled ones.
USER_DIR = Path(os.getenv("MAP_LIBRARY_DIR", "").strip() or APP_DIR.parent / "library")
CACHE_DIR = APP_DIR.parent / ".cache" / "library"


# --- What an entry says ---------------------------------------------------------------------------
# An entry is one flat JSON object:
#   id, title, provider, group     what it is called, who makes it, and which part of the library it stands in
#   type, url                      tiles: an address with {z} {x} {y} (or {reverseY}), or with {bbox-epsg-3857}
#                                  data:  a file or service in one of the formats below
#                                  link:  a page to visit; nothing is drawn
#   licence, licence_url           the terms, and where they stand; ask_first: the server's owner has to agree to them
#   credit, credit_url             the credit shown on the map
#   place, countries, box, worldwide   where it is: a name, country codes, [west, south, east, north]
#   color, opacity, cache_seconds
# Tiles: zoom [first, last], first_zoom (where the pictures begin, if later than the view needs them), tile_size,
#   encoding, photo (aerial pictures, kept in the browser), overview {url, zoom}: ready-made tiles for the far view of
#   a service that draws slowly.
# Data: format, query, label and fields (what a card shows), color_by {field, colors}, near ("street" or "town": only
#   asked for around a close view), max_features, max_bytes, max_pages; records and columns {lon, lat} for tables;
#   files {list_url, base_url} for a bucket of GeoParquet files, only {column: value} to pick its rows.
GROUPS = {"imagery", "environment", "infrastructure", "cameras", "events", "movement", "weather", "reference"}
TYPES = {"tiles", "data", "link"}
DATA_FORMATS = {"arcgis", "geojson", "geojsonl", "json", "csv", "geoparquet"}
ENCODINGS = {"terrarium"}
# Degrees around the middle of the view that are asked for. The blocks of a GeoParquet file are large, so less will do.
NEAR = {"street": {"arcgis": 0.07, "geoparquet": 0.02}, "town": {"arcgis": 0.18, "geoparquet": 0.08}}
NEAR_ZOOM = 12
MOST_FEATURES, MOST_BYTES, MOST_PAGES, DEEPEST = 10_000, 16 * 1024 * 1024, 5, 24
PAGE_ROWS = 2000
SLUG = re.compile(r"[a-z0-9][a-z0-9-]{1,63}")
HEX = re.compile(r"#[0-9a-fA-F]{6}")


def _text(value, longest=160):
    return isinstance(value, str) and 0 < len(value.strip()) <= longest


def _whole(value, low, high):
    return isinstance(value, int) and not isinstance(value, bool) and low <= value <= high


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _host(url):
    """The host of an https address, or None for anything else."""
    try:
        parts = urlsplit(url)
        return parts.hostname if parts.scheme == "https" else None
    except (ValueError, TypeError, AttributeError):
        return None


def _zoom(value):
    return isinstance(value, list) and len(value) == 2 and all(_whole(one, 0, DEEPEST) for one in value) and value[0] <= value[1]


def _box(value):
    if not (isinstance(value, list) and len(value) == 4 and all(map(_number, value))):
        return False
    west, south, east, north = value
    return -180 <= west <= 180 and -180 <= east <= 180 and -90 <= south < north <= 90


def _tile_address(url):
    return "{bbox-epsg-3857}" in url or "{z}" in url and "{x}" in url and any(y in url for y in ("{y}", "{-y}", "{reverseY}"))


def _table(value, *keys):
    return isinstance(value, dict) and all(_text(value.get(key), 2000) for key in keys)


def _colors(value):
    return _table(value, "field") and isinstance(value.get("colors"), dict) and all(HEX.fullmatch(str(one)) for one in value["colors"].values())


# What every entry needs, and what may stand in one of each type: field, whether its value will do, and what to say if not.
NEEDED = [
    ("id", lambda v: isinstance(v, str) and SLUG.fullmatch(v), "must be 2-64 lower-case letters, digits or hyphens"),
    ("title", _text, "is needed (at most 160 characters)"),
    ("provider", _text, "is needed (at most 160 characters)"),
    ("group", lambda v: v in GROUPS, f"must be one of {', '.join(sorted(GROUPS))}"),
    ("type", lambda v: v in TYPES, f"must be one of {', '.join(sorted(TYPES))}"),
    ("url", _host, "must be an https address"),
    ("licence", _text, "is needed: say under what terms the data may be used"),
    ("credit", lambda v: _text(v, 300), "is needed: the credit shown on the map"),
]
ALLOWED = {
    "all": [
        ("licence_url", _host, "must be an https address"),
        ("credit_url", _host, "must be an https address"),
        ("place", lambda v: _text(v, 80), 'must be a short name such as "Arkansas, United States"'),
        ("countries", lambda v: isinstance(v, list) and all(_text(one, 60) for one in v), "must be a list of country codes or names"),
        ("box", _box, "must be [west, south, east, north] in degrees"),
        ("color", lambda v: isinstance(v, str) and HEX.fullmatch(v), "must be a #rrggbb colour"),
        ("opacity", lambda v: _number(v) and 0 <= v <= 1, "must be between 0 and 1"),
        ("cache_seconds", lambda v: _whole(v, 1, 366 * 86400), "must be a whole number of seconds"),
    ],
    "tiles": [
        ("url", _tile_address, "needs {z}, {x} and {y} (or {reverseY}), or {bbox-epsg-3857}"),
        ("zoom", _zoom, f"must be [first, last], whole numbers from 0 to {DEEPEST}"),
        ("first_zoom", lambda v: _whole(v, 0, DEEPEST), f"must be a whole number from 0 to {DEEPEST}"),
        ("tile_size", lambda v: v in (256, 512), "must be 256 or 512"),
        ("encoding", lambda v: v in ENCODINGS, f"must be one of {', '.join(sorted(ENCODINGS))}"),
        ("overview", lambda v: _table(v, "url") and _host(v["url"]) and "{z}" in v["url"] and _zoom(v.get("zoom")),
         "needs an https url with {z}, and zoom [first, last]"),
    ],
    "data": [
        ("near", lambda v: v in NEAR, f"must be one of {', '.join(sorted(NEAR))}"),
        ("query", lambda v: isinstance(v, dict), "must be an object of names and values"),
        ("label", _text, "must be the name of a field"),
        ("fields", lambda v: isinstance(v, list) and all(map(_text, v)), "must be a list of field names"),
        ("color_by", _colors, "needs a field, and colors as #rrggbb for its values"),
        ("columns", lambda v: _table(v, "lon", "lat"), "must name the lon and lat columns"),
        ("only", lambda v: isinstance(v, dict), "must be an object of columns and values"),
        ("files", lambda v: _table(v, "list_url", "base_url") and _host(v["list_url"]) and _host(v["base_url"]), "needs https list_url and base_url"),
        ("max_features", lambda v: _whole(v, 1, MOST_FEATURES), f"must be a whole number up to {MOST_FEATURES}"),
        ("max_bytes", lambda v: _whole(v, 1, MOST_BYTES), f"must be a whole number up to {MOST_BYTES}"),
        ("max_pages", lambda v: _whole(v, 1, MOST_PAGES), f"must be a whole number up to {MOST_PAGES}"),
    ],
}


def check_entry(entry):
    """What is wrong with an entry, in plain words; an empty list means it can be used. A slip in a file then shows as a
    reason in the library's answer instead of as a broken layer."""
    if not isinstance(entry, dict):
        return ["An entry must be a JSON object."]

    def right(test, value):
        try:
            return bool(test(value))
        except TypeError:  # a list where a word belongs cannot be looked up in a set
            return False

    problems = [f"{field} {problem}." for field, test, problem in NEEDED if not right(test, entry.get(field))]
    kind = entry.get("type") if isinstance(entry.get("type"), str) else None
    problems += [f"{field} {problem}." for field, test, problem in ALLOWED["all"] + ALLOWED.get(kind, [])
                 if entry.get(field) is not None and not right(test, entry[field])]
    if kind == "data":
        if not right(DATA_FORMATS.__contains__, entry.get("format")):
            problems.append(f"format must be one of {', '.join(sorted(DATA_FORMATS))}.")
        elif entry["format"] in ("json", "csv") and not entry.get("columns"):
            problems.append("columns must name the lon and lat columns.")
        # The list of a bucket decides which addresses are read, so it may not lead to another host.
        files = entry.get("files")
        if isinstance(files, dict) and len({_host(entry.get("url")), _host(files.get("list_url")), _host(files.get("base_url"))}) > 1:
            problems.append("files must be on the same host as url.")
    return problems


def provider_health():
    """Which bundled providers answered the last weekly check (written by the data refresh), by entry id."""
    try:
        return datastore.read_json("library-health.json").get("entries") or {}
    except (OSError, ValueError, AttributeError):
        return {}


def own_files(folder):
    """(file name, entries, problem) of each JSON file in the folder of own entries."""
    for path in sorted(folder.glob("*.json"))[:200] if folder.is_dir() else []:
        try:
            if path.stat().st_size > 256 * 1024:
                raise ValueError("The file is larger than 256 KB.")
            found = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            yield path.name, [], f"Could not read it: {error}"
        else:
            yield path.name, found if isinstance(found, list) else [found], None


def load_register(user_dir=None):
    """Every usable entry, bundled ones first, and the ones that were turned down with the reasons."""
    bundled = json.loads((DATA_DIR / "map-library.json").read_text(encoding="utf-8"))
    folder = Path(user_dir) if user_dir else USER_DIR
    health = provider_health()
    entries, rejected = {}, []

    def take(entry, file, own):
        problems = check_entry(entry)
        if not problems and entry["id"] in entries:
            problems = [f"The id {entry['id']} is already used by another entry."]
        if problems:
            rejected.append({"id": entry.get("id") if isinstance(entry, dict) else None, "file": file, "problems": problems})
        elif own:
            entries[entry["id"]] = {**entry, "file": file}
        else:
            known = health.get(entry["id"])
            entries[entry["id"]] = {**entry, "health": known} if isinstance(known, dict) else entry

    for entry in bundled["entries"]:
        take(entry, "map-library.json", own=False)
    for file, found, problem in own_files(folder):
        if problem:
            rejected.append({"id": None, "file": file, "problems": [problem]})
        for entry in found:
            take(entry, file, own=True)
    return {"about": bundled["about"], "entries": list(entries.values()), "rejected": rejected,
            "user_dir": folder.name, "user_entries": sum(1 for entry in entries.values() if "file" in entry)}


REGISTER = load_register()


def layer_for(entry):
    """The catalog layer of an entry."""
    kind, near = entry["type"], entry.get("near")
    if kind == "link":
        mode, access = "reference", "Provider reference · adapter required"
    elif entry.get("ask_first") and OPT_IN is not None and entry["id"] not in OPT_IN:
        mode, access = "reference", "Operator opt-in required"
    else:
        mode, access = kind, entry["licence"]
    health = entry.get("health") or {}
    # One failed check can be a passing outage; two in a row are worth telling the reader about.
    if health.get("failures", 0) >= 2:
        access += f" · not answering since {health.get('last_ok') or 'before ' + str(health.get('checked'))}"
    first, last = entry.get("zoom") or (NEAR_ZOOM if near else 0, 18)
    layer = Layer(
        id=f"library-{entry['id']}", name=entry["title"], category="Data Library", library_family=entry["group"], mode=mode,
        coverage="Worldwide" if entry.get("worldwide") else ", ".join(entry.get("countries") or []) or "Provider coverage",
        access=access, description=entry["licence"], color=entry.get("color", "#78dbc7"), opacity=entry.get("opacity", 0.85),
        sources=[Source(name=entry["credit"], url=entry.get("credit_url") or entry["url"]),
                 Source(name="Provider terms", url=entry.get("licence_url") or entry["url"])],
        refresh=max(60, entry.get("cache_seconds", 86400)), local=bool(near), bbox=entry.get("box"), place=entry.get("place"),
        min_zoom=first, max_zoom=last,
    )
    if mode == "tiles":
        layer.tiles, layer.tile_size, layer.encoding = [entry["url"]], entry.get("tile_size", 256), entry.get("encoding")
        layer.photo, layer.first_zoom = bool(entry.get("photo")), entry.get("first_zoom")
        if overview := entry.get("overview"):
            layer.overview_tiles = overview["url"]
            layer.overview_min_zoom, layer.overview_max_zoom = overview["zoom"]
    return layer


# --- Reading data ---------------------------------------------------------------------------------
OWN_NAMES = {"geometry", "lon", "lat", "title", "subtitle"}  # what a map feature is made of; a field cannot take their place


def wanted_fields(entry):
    """The fields an entry shows, or colours by, each once and in the order given."""
    return list(dict.fromkeys(filter(None, [entry.get("label"), *entry.get("fields", []), (entry.get("color_by") or {}).get("field")])))


def native_feature(entry, feature):
    """One GeoJSON feature of a provider as a map feature that holds only what the entry shows."""
    properties = feature.get("properties")
    properties = properties if isinstance(properties, dict) else {}
    details = {name: properties.get(name) for name in entry.get("fields", []) if name not in OWN_NAMES}
    if ramp := entry.get("color_by"):
        if color := ramp["colors"].get(str(properties.get(ramp["field"]))):
            details["Color"] = color
    return shape(feature.get("geometry"), properties.get(entry.get("label")) or entry["title"], entry["provider"], **details)


async def load_features(entry, client, lat, lon):
    """(features, credit) of a data entry, around a place where the entry is only asked for close up."""
    limit = min(entry.get("max_features", PAGE_ROWS), MOST_FEATURES)
    limit_bytes = min(entry.get("max_bytes", 8 * 1024 * 1024), MOST_BYTES)
    if entry["format"] == "geoparquet":
        return await load_geoparquet(entry, client, lat, lon, limit, limit_bytes), entry["credit"]
    if entry["format"] == "arcgis":
        rows = await arcgis_rows(entry, client, lat, lon, limit, limit_bytes)
    else:
        rows = READERS[entry["format"]](entry, await client.read(
            entry["url"], dict(entry.get("query", {})), max_bytes=limit_bytes,
            headers={"User-Agent": "Panopta/0.1", "Accept": ACCEPT[entry["format"]]}))
    # Rows without a usable place are left out before the limit counts them.
    return list(islice(filter(None, (native_feature(entry, row) for row in rows)), limit)), entry["credit"]


async def arcgis_rows(entry, client, lat, lon, limit, limit_bytes):
    """The features of an ArcGIS layer, page by page. A dense one is only asked around the view."""
    size = min(limit, PAGE_ROWS)
    params = {"where": "1=1", **entry.get("query", {}), "outFields": ",".join(wanted_fields(entry)) or "*",
              "f": "geojson", "outSR": 4326, "returnGeometry": "true", "resultRecordCount": size}
    if (near := entry.get("near")) and lat is not None and lon is not None:
        span = NEAR[near]["arcgis"]
        params |= {"geometryType": "esriGeometryEnvelope", "inSR": 4326,
                   "geometry": f"{max(-180, lon - span)},{max(-90, lat - span)},{min(180, lon + span)},{min(90, lat + span)}"}
    rows = []
    for page in range(entry.get("max_pages", 1)):
        payload = await read_json(client, f"{entry['url'].rstrip('/')}/query", {**params, "resultOffset": page * size}, limit_bytes)
        found = feature_rows(payload)
        rows += found
        if not found or len(rows) >= limit or len(found) < size and not payload.get("exceededTransferLimit"):
            break
    return rows


def parsed(body):
    try:
        return json.loads(body)
    except ValueError as error:  # also text that is not UTF-8
        raise FeedError("The provider did not return readable data.") from error


def decoded(body):
    try:
        return body.decode("utf-8-sig")
    except UnicodeError as error:
        raise FeedError("The provider did not return readable text.") from error


def geojson_rows(entry, body):
    return feature_rows(parsed(body))


def line_rows(entry, body):
    """GeoJSON with one feature per line. A line that cannot be read is left out; a file of only such lines is an error."""
    text, found = decoded(body), False
    for line in text.splitlines():
        try:
            row = json.loads(line.strip().lstrip("\x1e"))
        except ValueError:
            continue
        if isinstance(row, dict) and row.get("type") == "Feature":
            found = True
            yield row
    if not found and text.strip():
        raise FeedError("The provider did not return GeoJSON features, one per line.")


def placed(entry, records):
    """The records of a table as GeoJSON features, read from its two columns of coordinates."""
    columns = entry["columns"]
    for record in records:
        if isinstance(record, dict) and (spot := point(record.get(columns["lon"]), record.get(columns["lat"]), None, None)):
            yield {"geometry": spot.geometry, "properties": record}


def csv_rows(entry, body):
    table = csv.DictReader(StringIO(decoded(body)))
    if not set(entry["columns"].values()) <= set(table.fieldnames or []):
        raise FeedError("The provider did not return a CSV with coordinates.")
    return placed(entry, table)


def json_rows(entry, body):
    payload = parsed(body)
    records = payload.get(entry.get("records", "")) if isinstance(payload, dict) else payload
    if not isinstance(records, list):
        raise FeedError("The provider did not return a list of records.")
    return placed(entry, records)


READERS = {"geojson": geojson_rows, "geojsonl": line_rows, "csv": csv_rows, "json": json_rows}
ACCEPT = {"geojson": "application/geo+json, application/json;q=0.9, */*;q=0.5", "geojsonl": "*/*", "csv": "text/csv, */*;q=0.5", "json": "application/json, */*;q=0.5"}


async def read_json(client, url, params, max_bytes):
    return parsed(await client.read(url, params, max_bytes=max_bytes,
                                    headers={"User-Agent": "Panopta/0.1", "Accept": "application/json"}))


# --- GeoParquet ---------------------------------------------------------------------------------
# A Parquet file ends in a footer that says where each column of each block of rows (row group) lies. So a file of
# hundreds of megabytes on a plain file server is read like a database: the footer, then only the byte ranges of the
# wanted columns in the blocks near the view.
FOOTER_BYTES = 64 * 1024  # read off the end of a file at first: holds the footer of most files whole
NEAR_BYTES = 64 * 1024  # ranges closer than this are asked for as one: the gap costs less time than another request
MAX_FILES = 4  # of a partitioned dataset, for one view
MAX_PARTITIONS = 5000
INDEX_SECONDS = 7 * 86400
FOOTER_SECONDS = 86400
INDEX_READS = 12  # footers read at once while an index is built: half of the shared client's connections
VIEW_READS = 6


class ParquetError(FeedError):
    """A file is not what the index or its own footer says: the provider may have replaced it."""


class TooMuchError(FeedError):
    """The view holds more than an entry may read; asking again would not change that."""

    def __init__(self):
        super().__init__("This dataset holds too much here to read at once.")


class RemoteFile:
    """The pieces of a remote file that were fetched, as the read-only file pyarrow asks for. Memory follows what was
    fetched, not the size of the file; a read outside the pieces fails instead of returning nothing."""
    closed = False

    def __init__(self, size, pieces):
        self.size, self.pieces, self.at = size, sorted(pieces), 0

    def readable(self):
        return True

    seekable = readable

    def writable(self):
        return False

    def tell(self):
        return self.at

    def seek(self, offset, whence=0):
        self.at = offset + (0, self.at, self.size)[whence]
        return self.at

    def read(self, count=-1):
        end = self.size if count is None or count < 0 else min(self.size, self.at + count)
        if end <= self.at:
            return b""
        for start, data in self.pieces:
            if start <= self.at and end <= start + len(data):
                part = data[self.at - start:end - start]
                self.at = end
                return part
        raise OSError("Parquet asked for bytes that were not fetched.")

    def close(self):
        self.closed = True


async def read_range(client, url, start, end, etag=None):
    """The bytes start..end (exclusive). With the version the index saw, a file replaced since is refused by the server."""
    headers = {"Range": f"bytes={start}-{end - 1}", "Accept-Encoding": "identity", **({"If-Match": etag} if etag else {})}
    data = await patiently(client, url, headers=headers, max_bytes=end - start)
    if len(data) != end - start:
        raise ParquetError("The provider's file is shorter than its index says.")
    return data


GONE = (404, 410, 412, 416)
MOVED = "The provider moved or replaced a file of this dataset."


async def patiently(client, url, params=None, **options):
    """`client.read`, tried again when the provider is busy or a connection drops: an index takes hundreds of requests."""
    for wait in (0.5, 2):
        try:
            return await client.read(url, params, **options)
        except httpx.HTTPStatusError as error:
            status = error.response.status_code
            if status in GONE:
                raise ParquetError(MOVED) from error
            if status != 429 and status < 500:
                raise
        except httpx.TransportError:
            pass  # a dropped connection: worth another try after the wait
        await asyncio.sleep(wait)
    try:
        return await client.read(url, params, **options)
    except httpx.HTTPStatusError as error:
        if error.response.status_code in GONE:
            raise ParquetError(MOVED) from error
        raise


def parse_footer(tail):
    """The metadata in the last bytes of a file, or how many bytes are needed for it."""
    import pyarrow as pa
    import pyarrow.parquet as pq

    problem = "The provider's file is not Parquet, or too damaged to be read as Parquet."
    if len(tail) < 12 or tail[-4:] != b"PAR1":
        raise ParquetError(problem)
    needed = int.from_bytes(tail[-8:-4], "little") + 8
    if needed > len(tail):
        return needed
    try:
        # pyarrow reads metadata off the end of a file, whatever stands before it.
        return pq.read_metadata(pa.BufferReader(b"PAR1" + tail[-needed:]))
    except (pa.ArrowException, OSError) as error:
        raise ParquetError(problem) from error


async def footer_of(client, url, size, etag=None):
    """A remote file's metadata: one small request, and a second for the rest of a long footer."""
    start = max(0, size - FOOTER_BYTES)
    tail = await read_range(client, url, start, size, etag)
    found = parse_footer(tail)
    if isinstance(found, int):
        if found > min(size, 32 * 1024 * 1024):
            raise ParquetError("The provider's file is not Parquet: its footer is longer than it can be.")
        found = parse_footer(await read_range(client, url, size - found, start, etag) + tail)
    return found


def geo_metadata(metadata):
    """What the file says about its main geometry column: (name, details)."""
    try:
        geo = json.loads((metadata.metadata or {})[b"geo"])
        name = geo["primary_column"]
        return name, geo["columns"][name]
    except (LookupError, ValueError, TypeError):
        return "geometry", {}


def geo_bbox(metadata):
    """(geometry column, [west, south, east, north]); None for a box the file does not state."""
    name, details = geo_metadata(metadata)
    box = details.get("bbox") if isinstance(details, dict) else None
    if not isinstance(box, list) or len(box) not in (4, 6) or not all(isinstance(value, (int, float)) for value in box):
        return name, None
    half = len(box) // 2  # six numbers hold heights too
    return name, [box[0], box[1], box[half], box[half + 1]]


async def list_bucket(entry, client):
    """[{url, size, etag}] of the Parquet files in an S3-style bucket (ListObjectsV2, page by page)."""
    parts = entry["files"]
    files, token = [], None
    while True:
        address = httpx.URL(parts["list_url"])
        if token:
            address = address.copy_merge_params({"continuation-token": token})
        try:
            root = ElementTree.fromstring(await patiently(client, str(address), max_bytes=4_000_000))
        except ElementTree.ParseError as error:
            raise FeedError("The provider did not return a readable file listing.") from error
        token = None
        for node in root:
            name = node.tag.rsplit("}", 1)[-1]
            if name == "NextContinuationToken":
                token = node.text
            elif name == "Contents":
                item = {child.tag.rsplit("}", 1)[-1]: child.text or "" for child in node}
                key, size = item.get("Key", ""), item.get("Size", "")
                if key.endswith(".parquet") and size.isdigit() and int(size) >= 12:
                    files.append({"url": parts["base_url"] + quote(key), "size": int(size), "etag": item.get("ETag") or None})
        if len(files) > MAX_PARTITIONS:
            raise FeedError(f"This dataset has more than {MAX_PARTITIONS:,} files, which is more than Panopta reads.")
        if not token:
            break
    if not files:
        raise FeedError("The provider's file listing was empty.")
    return files


async def partition_index(entry, client, anew=False):
    """[{url, bbox, size, etag}]: which file of the dataset covers which area, kept on disk for a week. A new look lists
    the bucket and reads only the footers of files that are new or replaced; `anew` looks now."""
    path = CACHE_DIR / f"{entry['id']}-index.json"
    key = ("library-index", entry["id"])

    def saved():
        try:
            rows = json.loads(path.read_text(encoding="utf-8"))["partitions"]
            usable = isinstance(rows, list) and all(len(row["bbox"]) == 4 and row["url"] and row["size"] for row in rows)
            return (rows if usable else []), time.time() - path.stat().st_mtime
        except (OSError, ValueError, LookupError, TypeError):
            return [], INDEX_SECONDS

    async def build(known):
        same = {(row["url"], row["size"], row.get("etag")): row for row in known}
        gate = asyncio.Semaphore(INDEX_READS)

        async def row_for(file):
            if row := same.get((file["url"], file["size"], file["etag"])):
                return row
            async with gate:
                try:
                    _, box = geo_bbox(await footer_of(client, **file))
                except ParquetError:
                    return None  # one broken file does not take the others away
            return {**file, "bbox": box} if box else None

        async with asyncio.TaskGroup() as group:
            tasks = [group.create_task(row_for(file)) for file in await list_bucket(entry, client)]
        rows = [row for row in (task.result() for task in tasks) if row]
        if not rows:
            raise FeedError("None of this dataset's files states its bounding box.")
        try:
            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            part = path.with_suffix(f".{os.getpid()}.part")
            part.write_text(json.dumps({"partitions": rows}, separators=(",", ":")), encoding="utf-8")
            part.replace(path)
        except OSError:
            pass  # a disk that cannot be written to only costs the next build
        return rows

    async def load():
        rows, age = saved()
        if rows and age < INDEX_SECONDS and not anew:
            return rows
        try:
            return await build(rows)
        except* (FeedError, httpx.HTTPError) as errors:
            error = first_error(errors)
        if rows and not anew:
            return rows  # an old index still finds most of the data
        raise error

    if anew:
        client.cache.pop(key, None)
    return await client.cached(key, 86400, load)


def first_error(group):
    """The first plain error in a (nested) exception group, for a message a person can read."""
    while isinstance(group, BaseExceptionGroup):
        group = group.exceptions[0]
    return group


def view_box(entry, lat, lon):
    """[west, south, east, north] around the middle of the view: a neighbourhood for entries shown only close up, else a
    town. None (no position) stands for everything."""
    if lat is None or lon is None:
        return None
    high = NEAR[entry.get("near", "town")]["geoparquet"]
    # A degree of longitude is shorter away from the equator: widened by as much, the box stays as wide as it is high.
    wide = high / max(0.05, math.cos(math.radians(lat)))
    return [max(-180, lon - wide), max(-90, lat - high), min(180, lon + wide), min(90, lat + high)]


def overlap(box, view):
    """How much of a box lies in the view: 0 for none of it, up to 1 for all of it."""
    share = 1
    for low, high in ((0, 2), (1, 3)):
        inside = min(box[high], view[high]) - max(box[low], view[low])
        if inside < 0:
            return 0
        length = box[high] - box[low]
        # A box without width (a single point, a column of them) lies inside whole; touching one still counts.
        share *= max(inside / length, 1e-9) if length > 0 else 1
    return share


def block_boxes(metadata):
    """The box of each row group from the statistics of its bbox column; None for a group that states none."""
    _, details = geo_metadata(metadata)
    try:
        covering = details["covering"]["bbox"]
        edges = [(".".join(covering[edge]), edge) for edge in ("xmin", "ymin", "xmax", "ymax")]
    except (LookupError, TypeError):
        edges = [(f"bbox.{edge}", edge) for edge in ("xmin", "ymin", "xmax", "ymax")]  # the usual name
    columns = {metadata.schema.column(i).path: i for i in range(metadata.num_columns)}
    places = [(columns.get(path), "min" if edge.endswith("min") else "max") for path, edge in edges]
    boxes = []
    for number in range(metadata.num_row_groups):
        box = None
        if all(column is not None for column, _ in places):
            group = metadata.row_group(number)
            facts = [(group.column(column).statistics, side) for column, side in places]
            if all(found is not None and found.has_min_max for found, _ in facts):
                box = [getattr(found, side) for found, side in facts]
        boxes.append(box)
    return boxes


def wanted_ranges(metadata, groups, columns):
    """The byte ranges [start, end] of these columns in these row groups, those close to each other joined."""
    spans = []
    for number in groups:
        group = metadata.row_group(number)
        for i in range(group.num_columns):
            chunk = group.column(i)
            if chunk.path_in_schema.split(".", 1)[0] in columns:
                start = chunk.data_page_offset
                if chunk.has_dictionary_page and chunk.dictionary_page_offset:
                    start = min(start, chunk.dictionary_page_offset)
                spans.append([start, start + chunk.total_compressed_size])
    joined = []
    for start, end in sorted(spans):
        if joined and start - joined[-1][1] <= NEAR_BYTES:
            joined[-1][1] = max(joined[-1][1], end)
        else:
            joined.append([start, end])
    return joined


# The same point little and big end first: byte order, type, then x and y.
WKB_HEADS = {1: struct.Struct("<I"), 0: struct.Struct(">I")}
WKB_POINTS = {1: struct.Struct("<dd"), 0: struct.Struct(">dd")}


def wkb_point(value):
    """(lon, lat) of a WKB point, or None. Reads the ISO form (1001 with height, 2001, 3001) and the extended one (flag
    bits, and a reference system before the numbers)."""
    if not isinstance(value, (bytes, memoryview)) or len(value) < 21 or value[0] not in WKB_HEADS:
        return None
    order = value[0]
    kind = WKB_HEADS[order].unpack_from(value, 1)[0]
    if (kind & 0x0FFFFFFF) not in (1, 1001, 2001, 3001):
        return None
    start = 9 if kind & 0x20000000 else 5
    if len(value) < start + 16:
        return None
    lon, lat = WKB_POINTS[order].unpack_from(value, start)
    return (lon, lat) if -180 <= lon <= 180 and -90 <= lat <= 90 else None  # an empty point holds NaN and fails too


def read_rows(entry, metadata, groups, columns, file, view):
    """[(lon, lat, table, row)] of the points in the view that match `only`."""
    import pyarrow as pa
    import pyarrow.parquet as pq

    geometry, _ = geo_bbox(metadata)
    try:
        table = pq.ParquetFile(file, metadata=metadata).read_row_groups(groups, columns=columns, use_threads=False)
    except (pa.ArrowException, OSError) as error:
        raise ParquetError("The provider's file could not be read as Parquet.") from error
    checks = [(table[name].to_pylist(), value) for name, value in entry.get("only", {}).items()]
    west, south, east, north = view or (-180, -90, 180, 90)
    rows = []
    for row, value in enumerate(table[geometry].to_pylist()):
        spot = wkb_point(value)
        if spot and west <= spot[0] <= east and south <= spot[1] <= north and all(held[row] == want for held, want in checks):
            rows.append((*spot, table, row))
    return rows


async def load_geoparquet(entry, client, lat, lon, limit, limit_bytes):
    """The points of a GeoParquet dataset around the view, as map features."""
    view = view_box(entry, lat, lon)
    if not entry.get("files"):
        return await read_files(entry, client, [{"url": entry["url"]}], view, limit, limit_bytes)

    def chosen(index):
        near = [(overlap(row["bbox"], view) if view else 1, row) for row in index]
        near.sort(key=lambda pair: -pair[0])
        return [row for share, row in near if share][:MAX_FILES]

    files = chosen(await partition_index(entry, client))
    try:
        return await read_files(entry, client, files, view, limit, limit_bytes)
    except ParquetError:
        fresh = chosen(await partition_index(entry, client, anew=True))
        if fresh == files:
            raise  # nothing was replaced: the files themselves are broken
        return await read_files(entry, client, fresh, view, limit, limit_bytes)


async def open_remote(client, file, limit_bytes):
    """(metadata, all of its bytes or None, size) of a file. An address without a known size is asked for its last bytes;
    a small file, or a server that does not serve parts, answers with all of it."""
    url = file["url"]
    if size := file.get("size"):
        key = ("library-footer", url, size, file.get("etag"))
        return await client.cached(key, FOOTER_SECONDS, lambda: footer_of(client, url, size, file.get("etag"))), None, size

    async def tail(count):
        return await patiently(client, url, headers={"Range": f"bytes=-{count}", "Accept-Encoding": "identity"},
                               max_bytes=max(limit_bytes, count))

    body = await tail(FOOTER_BYTES)
    found = parse_footer(body)
    if isinstance(found, int):
        if found > limit_bytes:
            raise TooMuchError()
        body = await tail(found)
        found = parse_footer(body)
        if isinstance(found, int):
            raise ParquetError("The provider's file is not Parquet: its footer is cut short.")
    # Only a whole file starts with the mark. The size is not known otherwise, and only has to lie past the data.
    return found, body if body[:4] == b"PAR1" else None, 1 << 62


async def read_files(entry, client, files, view, limit, limit_bytes):
    wanted = set(wanted_fields(entry))
    only = entry.get("only", {})
    plans, total = [], 0
    for metadata, body, size, file in [(*await open_remote(client, file, limit_bytes), file) for file in files]:
        geometry, _ = geo_bbox(metadata)
        held = {metadata.schema.column(i).path.split(".", 1)[0] for i in range(metadata.num_columns)}
        if missing := {geometry, *only} - held:
            raise FeedError(f"This dataset has no column named {', '.join(sorted(missing))}.")
        columns = sorted(({geometry, *only} | wanted) & held)
        boxes = block_boxes(metadata)
        groups = [i for i, box in enumerate(boxes) if not view or not box or overlap(box, view)]
        ranges = [] if body else wanted_ranges(metadata, groups, columns)
        total += sum(end - start for start, end in ranges)
        if groups:
            plans.append((file, metadata, groups, columns, body, size, ranges))
    if total > limit_bytes:
        raise TooMuchError()

    gate = asyncio.Semaphore(VIEW_READS)

    async def piece(file, start, end):
        async with gate:
            return start, await read_range(client, file["url"], start, end, file.get("etag"))

    async def rows_of(file, metadata, groups, columns, body, size, ranges):
        pieces = [(0, body)] if body else await asyncio.gather(*(piece(file, start, end) for start, end in ranges))
        remote = RemoteFile(len(body) if body else size, pieces)
        return await asyncio.to_thread(read_rows, entry, metadata, groups, columns, remote, view)

    found = [row for rows in await asyncio.gather(*(rows_of(*plan) for plan in plans)) for row in rows]
    if len(found) > limit and view:
        # Too many to draw: a full circle around the middle of the view, not whichever came first in the file.
        west, south, east, north = view
        lon, lat = (west + east) / 2, (south + north) / 2
        shrink = math.cos(math.radians(lat))
        near = heapq.nsmallest(limit, range(len(found)), key=lambda i: ((found[i][0] - lon) * shrink) ** 2 + (found[i][1] - lat) ** 2)
        found = [found[i] for i in sorted(near)]
    return collect(native_feature(entry, {"geometry": {"type": "Point", "coordinates": [lon, lat]}, "properties": properties})
                   for lon, lat, properties in with_properties(found[:limit], wanted))


def with_properties(found, wanted):
    """(lon, lat, properties) of the rows that are shown: only these are turned into Python values."""
    tables = {}
    for place, (_, _, table, row) in enumerate(found):
        tables.setdefault(id(table), (table, []))[1].append((place, row))
    out = [None] * len(found)
    for table, picks in tables.values():
        shown = table.select([name for name in table.column_names if name in wanted]).take([row for _, row in picks])
        for (place, _), values in zip(picks, shown.to_pylist(), strict=True):
            lon, lat = found[place][:2]
            # Dates and decimals are written out: the map's fields hold text, numbers and yes or no.
            out[place] = lon, lat, {name: value if value is None or isinstance(value, (str, int, float, bool)) else str(value)
                                    for name, value in values.items()}
    return out


def feature_rows(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("features"), list):
        raise FeedError("The provider did not return GeoJSON features.")
    return [row for row in payload["features"] if isinstance(row, dict)]


LAYERS = {}
LOADERS = {}
for entry in REGISTER["entries"]:
    layer = layer_for(entry)
    LAYERS[layer.id] = layer
    if layer.mode == "data":
        LOADERS[layer.id] = partial(load_features, entry)
