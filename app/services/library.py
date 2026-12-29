"""The bundled map library and its bounded data-source adapters."""

import asyncio
import csv
import json
import os
import re
import struct
import time
from functools import partial
from io import BytesIO, StringIO
from pathlib import Path
from urllib.parse import urljoin, urlsplit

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
DATA_FORMATS = {"arcgis", "geojson", "geojsonl", "json", "csv", "geoparquet"}
TILE_FORMATS = {"xyz", "bbox"}
KINDS = {"dataset", "tiles", "pack"}
FAMILIES = {"imagery", "environment", "infrastructure", "cameras", "events", "movement", "weather", "reference"}
ENCODINGS = {"terrarium"}
# Your own entries: one manifest per JSON file in this folder (git-ignored), checked like the bundled ones.
USER_DIR = Path(os.getenv("MAP_LIBRARY_DIR", "").strip() or APP_DIR.parent / "library")
CACHE_DIR = APP_DIR.parent / ".cache" / "library"


# --- Manifest checks ----------------------------------------------------------------------------
# Every entry, bundled or your own, is checked before it can become a layer, so a typo in a manifest
# shows up as a readable reason in the Library instead of a broken layer.
SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{1,63}$")
HEX = re.compile(r"^#[0-9a-fA-F]{6}$")


def _https(url):
    try:
        parts = urlsplit(str(url))
    except ValueError:
        return False
    return parts.scheme == "https" and bool(parts.hostname)


def check_entry(entry):
    """Problems with one manifest, in plain words; an empty list means it is usable."""
    if not isinstance(entry, dict):
        return ["An entry must be a JSON object."]
    problems = []
    need = lambda key, kind: isinstance(entry.get(key), kind) and bool(entry.get(key))  # noqa: E731
    if not isinstance(entry.get("id"), str) or not SLUG.match(entry["id"]):
        problems.append("id must be 2-64 lower-case letters, digits or hyphens.")
    if entry.get("kind") not in KINDS:
        problems.append(f"kind must be one of {', '.join(sorted(KINDS))}.")
    if entry.get("family") not in FAMILIES:
        problems.append(f"family must be one of {', '.join(sorted(FAMILIES))}.")
    for key in ("title", "provider"):
        if not need(key, str) or len(entry[key]) > 160:
            problems.append(f"{key} is required (at most 160 characters).")
    source = entry.get("source")
    if not isinstance(source, dict):
        return [*problems, "source is required."]
    fmt = source.get("format")
    if not _https(source.get("url")):
        problems.append("source.url must be an https address.")
    if entry.get("kind") == "tiles":
        if fmt not in TILE_FORMATS:
            problems.append("A tiles entry needs source.format xyz or bbox.")
        url = str(source.get("url", ""))
        if fmt == "xyz" and not ("{z}" in url and "{x}" in url and any(y in url for y in ("{y}", "{-y}", "{reverseY}"))):
            problems.append("An xyz url needs {z}, {x} and {y} (or {reverseY} for TMS).")
        if fmt == "bbox" and "{bbox-epsg-3857}" not in url:
            problems.append("A bbox url needs {bbox-epsg-3857}.")
        if source.get("encoding") not in (None, *ENCODINGS):
            problems.append(f"source.encoding must be one of {', '.join(sorted(ENCODINGS))}.")
        for key, low, high in (("minZoom", 0, 24), ("maxZoom", 0, 24), ("firstZoom", 0, 24)):
            if key in source and not (isinstance(source[key], int) and low <= source[key] <= high):
                problems.append(f"source.{key} must be a whole number from {low} to {high}.")
        if source.get("tileSize", 256) not in (256, 512):
            problems.append("source.tileSize must be 256 or 512.")
        overview = source.get("overview")
        if overview is not None and not (isinstance(overview, dict) and _https(overview.get("url")) and "{z}" in overview["url"]
                                         and all(isinstance(overview.get(key, 0), int) and 0 <= overview.get(key, 0) <= 24 for key in ("minZoom", "maxZoom"))
                                         and "maxZoom" in overview):
            problems.append("source.overview needs an https url with {z} and a maxZoom from 0 to 24.")
    elif entry.get("kind") == "dataset":
        if fmt not in DATA_FORMATS:
            problems.append(f"A dataset needs source.format {', '.join(sorted(DATA_FORMATS))}.")
        if fmt == "json" and not isinstance(source.get("columns"), dict):
            problems.append("A json dataset needs source.columns with lon and lat.")
        if fmt == "geoparquet" and source.get("partitions") is not None:
            parts = source["partitions"]
            if not isinstance(parts, dict) or not _https(parts.get("listUrl")) or not _https(parts.get("keyBase")):
                problems.append("source.partitions needs https listUrl and keyBase.")
            elif urlsplit(parts["listUrl"]).hostname != urlsplit(source["url"]).hostname:
                problems.append("source.partitions must be on the same host as source.url.")
        for key, high in (("maxFeatures", 10000), ("maxBytes", 16 * 1024 * 1024)):
            if key in source and not (isinstance(source[key], int) and 0 < source[key] <= high):
                problems.append(f"source.{key} must be a whole number up to {high}.")
    place = (entry.get("coverage") or {}).get("place")
    if place is not None and not (isinstance(place, str) and 0 < len(place) <= 80):
        problems.append("coverage.place must be a short name such as \"Arkansas, United States\".")
    bbox = (entry.get("coverage") or {}).get("bbox")
    if bbox is not None and not (isinstance(bbox, list) and len(bbox) == 4 and all(isinstance(v, (int, float)) for v in bbox)
                                 and -180 <= bbox[0] <= 180 and -180 <= bbox[2] <= 180 and -90 <= bbox[1] < bbox[3] <= 90):
        problems.append("coverage.bbox must be [west, south, east, north] in degrees.")
    display = entry.get("display") or {}
    if "color" in display and not HEX.match(str(display["color"])):
        problems.append("display.color must be a #rrggbb colour.")
    if "opacity" in display and not (isinstance(display["opacity"], (int, float)) and 0 <= display["opacity"] <= 1):
        problems.append("display.opacity must be between 0 and 1.")
    licence = entry.get("licence")
    if not isinstance(licence, dict) or not licence.get("name"):
        problems.append("licence.name is required: say under what terms the data may be used.")
    attribution = entry.get("attribution")
    if not isinstance(attribution, dict) or not attribution.get("text"):
        problems.append("attribution.text is required: the credit shown on the map.")
    return problems


def provider_health():
    """Which bundled providers answered the last weekly check (written by the data refresh), by entry id."""
    try:
        return datastore.read_json("library-health.json").get("entries") or {}
    except (OSError, ValueError, AttributeError):
        return {}


def load_register(user_dir=None):
    bundled = json.loads((DATA_DIR / "map-library.json").read_text(encoding="utf-8"))
    health = provider_health()
    entries, rejected, seen = [], [], set()
    for entry in bundled["entries"]:
        problems = check_entry(entry)
        if problems:
            rejected.append({"id": entry.get("id"), "file": "map-library.json", "problems": problems})
            continue
        if isinstance(health.get(entry["id"]), dict):
            entry = {**entry, "health": health[entry["id"]]}
        entries.append(entry)
        seen.add(entry["id"])
    folder = Path(user_dir) if user_dir else USER_DIR
    files = sorted(folder.glob("*.json"))[:200] if folder.is_dir() else []
    for path in files:
        try:
            if path.stat().st_size > 256 * 1024:
                raise ValueError("The file is larger than 256 KB.")
            loaded = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError, UnicodeError) as error:
            rejected.append({"id": None, "file": path.name, "problems": [f"Could not read it: {error}"]})
            continue
        for entry in loaded if isinstance(loaded, list) else [loaded]:
            problems = check_entry(entry)
            if not problems and entry["id"] in seen:
                problems = [f"The id {entry['id']} is already used by another entry."]
            if problems:
                rejected.append({"id": entry.get("id") if isinstance(entry, dict) else None, "file": path.name, "problems": problems})
                continue
            entries.append({**entry, "status": "local", "local_file": path.name})
            seen.add(entry["id"])
    return {"provenance": bundled["provenance"], "entries": entries, "rejected": rejected,
            "user_dir": folder.name, "user_entries": sum(1 for e in entries if e.get("status") == "local")}


REGISTER = load_register()


def layer_for(entry):
    raw = entry["source"]
    display = entry.get("display", {})
    attribution = entry["attribution"]
    licence = entry["licence"]
    coverage = entry.get("coverage", {})
    bbox = coverage.get("bbox")
    zone = "Worldwide" if coverage.get("global") else ", ".join(coverage.get("countries", [])) or "Provider coverage"
    mode = "reference"
    if licence.get("operatorOptIn") and OPT_IN is not None and entry["id"] not in OPT_IN:
        access = "Operator opt-in required"
    elif entry["kind"] == "tiles":
        mode, access = "tiles", licence["name"]
    elif raw["format"] in DATA_FORMATS:
        mode, access = "data", licence["name"]
    else:
        access = "Provider reference · adapter required"
    health = entry.get("health") or {}
    # One failed check can be a passing outage; two in a row are worth telling the reader about.
    if health.get("failures", 0) >= 2:
        access += f" · not answering since {health.get('last_ok') or 'before ' + str(health.get('checked'))}"

    view = raw.get("view", {})
    return Layer(
        id=f"library-{entry['id']}", name=entry["title"], category="Data Library",
        mode=mode, coverage=zone, access=access, description=licence["name"],
        sources=[Source(name=attribution["text"], url=attribution.get("url") or raw["url"]),
                 Source(name="Provider terms", url=licence.get("url") or raw["url"])],
        refresh=max(60, raw.get("cacheSeconds", 86400)), color=display.get("color", "#78dbc7"),
        local=bool(view), bbox=bbox, library_family=entry["family"],
        tiles=[raw["url"]] if mode == "tiles" else [], tile_size=raw.get("tileSize", 256),
        max_zoom=raw.get("maxZoom", 18), min_zoom=raw.get("minZoom", 12 if view else 0),
        opacity=display.get("opacity", 0.85), encoding=raw.get("encoding") if mode == "tiles" else None,
        photo=mode == "tiles" and bool(display.get("aerial")), place=coverage.get("place"), first_zoom=raw.get("firstZoom"),
        overview_tiles=(raw.get("overview") or {}).get("url"), overview_max_zoom=(raw.get("overview") or {}).get("maxZoom", 0),
        overview_min_zoom=(raw.get("overview") or {}).get("minZoom", 0),
    )


def native_feature(entry, feature):
    display = entry.get("display", {})
    properties = feature.get("properties") or {}
    details = {key: properties.get(key) for key in display.get("fields", [])}
    ramp = display.get("colorBy", {})
    category = str(properties.get(ramp.get("field"), ""))
    if category in ramp.get("colors", {}):
        details["Color"] = ramp["colors"][category]
    return shape(feature.get("geometry"), properties.get(display.get("label")) or entry["title"],
                 entry["provider"], **details)


async def load_features(entry, client, lat, lon):
    raw = entry["source"]
    format = raw["format"]
    params = dict(raw.get("query", {}))
    limit = min(raw.get("maxFeatures", 2000), 10000)
    limit_bytes = min(raw.get("maxBytes", 8 * 1024 * 1024), 16 * 1024 * 1024)
    url = raw["url"]
    credit = entry["attribution"]["text"]
    if format == "arcgis":
        page_size = min(limit, 2000)
        url = f"{url.rstrip('/')}/query"
        params = {"where": "1=1", "outFields": "*", **params, "f": "geojson", "outSR": 4326,
                  "returnGeometry": "true", "resultRecordCount": page_size}
        if raw.get("view"):
            # Limit dense feature services to the city or neighborhood currently being inspected.
            span = 0.07 if raw["view"].get("maxAltitudeM", 15000) <= 4000 else 0.18
            params.update({"geometryType": "esriGeometryEnvelope", "inSR": 4326,
                           "geometry": f"{max(-180, lon-span)},{lat-span},{min(180, lon+span)},{lat+span}"})
        rows = []
        for page in range(min(raw.get("maxPages", 1), 5)):
            payload = await read_json(client, url, {**params, "resultOffset": page * page_size}, limit_bytes)
            page_rows = feature_rows(payload)
            rows.extend(page_rows)
            if not page_rows or len(rows) >= limit or (len(page_rows) < page_size and not payload.get("exceededTransferLimit")):
                break
        return collect(native_feature(entry, row) for row in rows[:limit]), credit

    if format == "geojson":
        payload = await read_json(client, url, params, limit_bytes)
        return collect(native_feature(entry, row) for row in feature_rows(payload)[:limit]), credit

    if format == "geojsonl":
        # Newline-delimited GeoJSON: one Feature per line; unreadable lines are skipped, not fatal.
        try:
            text = (await client.read(url, params, max_bytes=limit_bytes)).decode("utf-8-sig")
        except UnicodeError as error:
            raise FeedError("The provider did not return readable text.") from error
        rows = []
        for line in text.splitlines():
            line = line.strip().lstrip("\x1e")
            if not line:
                continue
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if isinstance(row, dict) and row.get("type") == "Feature":
                rows.append(row)
            if len(rows) >= limit:
                break
        if not rows and text.strip():
            raise FeedError("The provider did not return GeoJSON features, one per line.")
        return collect(native_feature(entry, row) for row in rows), credit

    if format == "geoparquet":
        return await load_geoparquet(entry, client, lat, lon, limit, limit_bytes), credit

    display = entry.get("display", {})
    if format == "csv":
        try:
            text = (await client.read(url, params, max_bytes=limit_bytes)).decode("utf-8-sig")
        except UnicodeError as error:
            raise FeedError("The provider did not return a readable CSV.") from error
        rows = csv.DictReader(StringIO(text))
        columns = {"lon": "longitude", "lat": "latitude"}
        if not {"longitude", "latitude"}.issubset(rows.fieldnames or []):
            raise FeedError("The provider did not return a CSV with coordinates.")
    else:
        payload = await read_json(client, url, params, limit_bytes)
        rows = payload.get(raw.get("records", "")) if isinstance(payload, dict) else payload
        if not isinstance(rows, list):
            raise FeedError("The provider did not return a list of records.")
        columns = raw["columns"]

    features = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        fields = {key: row.get(key) for key in display.get("fields", [])}
        feature = point(row.get(columns["lon"]), row.get(columns["lat"]), row.get(display.get("label")),
                        entry["provider"], **fields)
        if feature:
            features.append(feature)
        if len(features) == limit:
            break
    return features, credit


async def read_json(client, url, params, max_bytes):
    try:
        return json.loads(await client.read(url, params, max_bytes=max_bytes,
                                            headers={"User-Agent": "Panopta/0.1", "Accept": "application/json"}))
    except (ValueError, UnicodeError) as error:
        raise FeedError("The provider did not return readable data.") from error


# --- GeoParquet (one file, or files partitioned across an S3-style bucket) ------------------------
# Adapted from MIT-licensed prior work (THIRD_PARTY_NOTICES.md): list the bucket, read each file's footer
# with a range request for the bounding box in its "geo" metadata, then read only the files that
# overlap the view, and of them only the blocks near it and the columns the entry shows: a city's file can hold
# 30 MB, of which a view needs one or two. The footer index is saved for a week.
MAX_PARTITIONS = 4
FOOTER_BYTES = 64 * 1024
NEAR_BYTES = 64 * 1024  # two pieces closer than this are read as one


def geo_bbox(metadata):
    raw = (metadata.metadata or {}).get(b"geo")
    if not raw:
        return None, None
    try:
        geo = json.loads(raw)
        column = geo.get("primary_column") or next(iter(geo.get("columns") or {}), None)
        bbox = (geo.get("columns") or {}).get(column, {}).get("bbox")
    except (ValueError, AttributeError):
        return None, None
    if isinstance(bbox, list) and len(bbox) in (4, 6) and all(isinstance(v, (int, float)) for v in bbox):
        bbox = [bbox[0], bbox[1], bbox[3], bbox[4]] if len(bbox) == 6 else bbox
        return column, bbox
    return column, None


async def footer_of(client, url, size):
    """The Parquet footer from the end of a remote file."""
    return (await sparse_of(client, url, size))[1]


async def sparse_of(client, url, size):
    """A buffer as long as a remote file with only the footer filled in, which pyarrow can parse, and that footer."""
    import pyarrow.parquet as pq

    tail = min(size, FOOTER_BYTES)
    data = await client.read(url, max_bytes=tail + 1024, headers={"Range": f"bytes={size - tail}-{size - 1}",
                                                                   "User-Agent": "Panopta/0.1"})
    if len(data) == size:
        buffer = bytearray(data)
    else:
        if len(data) != tail:
            raise FeedError("The provider sent a short answer for a file footer.")
        length = struct.unpack("<I", data[-8:-4])[0] if data[-4:] == b"PAR1" else 0
        if not length:
            raise FeedError("A file in this dataset is not Parquet.")
        if length + 8 > tail:
            data = await client.read(url, max_bytes=length + 1024 + 8,
                                     headers={"Range": f"bytes={size - length - 8}-{size - 1}", "User-Agent": "Panopta/0.1"})
            tail = len(data)
        buffer = bytearray(size)
        buffer[size - tail:] = data
        buffer[:4] = b"PAR1"
    try:
        return buffer, pq.read_metadata(BytesIO(bytes(buffer)))
    except Exception as error:  # noqa: BLE001 - pyarrow's own error types; a non-Parquet file is not worth retrying
        raise FeedError("A file in this dataset is not Parquet.") from error


async def list_partitions(client, source):
    parts = source["partitions"]
    objects, token = [], None
    for _ in range(20):
        params = {"continuation-token": token} if token else None
        xml = (await client.read(parts["listUrl"], params, max_bytes=4 * 1024 * 1024)).decode("utf-8", "replace")
        for key, size in re.findall(r"<Contents>.*?<Key>([^<]+)</Key>.*?<Size>(\d+)</Size>.*?</Contents>", xml, re.S):
            if key.endswith(".parquet") and int(size) > 0:
                objects.append((urljoin(parts["keyBase"], key), int(size)))
        token = (re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", xml) or [None, None])[1]
        if not token or len(objects) >= 5000:
            break
    if not objects:
        raise FeedError("The dataset's file listing was empty.")
    return objects


def blocks_near(metadata, box):
    """The blocks (row groups) of a file that can hold a point of the box; one that does not say where it lies counts."""
    def near(block):
        reach = {}
        for number in range(block.num_columns):
            column = block.column(number)
            if column.path_in_schema in ("bbox.xmin", "bbox.ymin", "bbox.xmax", "bbox.ymax") and column.statistics and column.statistics.has_min_max:
                reach[column.path_in_schema[5:]] = (column.statistics.min, column.statistics.max)
        return len(reach) < 4 or (reach["xmin"][0] <= box[2] and reach["xmax"][1] >= box[0]
                                  and reach["ymin"][0] <= box[3] and reach["ymax"][1] >= box[1])

    return [number for number in range(metadata.num_row_groups) if not box or near(metadata.row_group(number))]


async def read_blocks(client, url, buffer, metadata, blocks, columns, limit_bytes):
    """Fill the buffer of sparse_of with these columns of these blocks."""
    pieces = []
    for number in blocks:
        block = metadata.row_group(number)
        for place in range(block.num_columns):
            column = block.column(place)
            if column.path_in_schema.split(".")[0] in columns:
                start = min(at for at in (column.dictionary_page_offset, column.data_page_offset) if at)
                pieces.append([start, start + column.total_compressed_size])
    runs = []
    for start, end in sorted(pieces):
        if runs and start - runs[-1][1] <= NEAR_BYTES:
            runs[-1][1] = max(runs[-1][1], end)
        else:
            runs.append([start, end])
    if sum(end - start for start, end in runs) > limit_bytes:
        raise FeedError("This dataset holds too much here to read at once.")

    async def one(start, end):
        data = await client.read(url, max_bytes=end - start + 1024, headers={"Range": f"bytes={start}-{end - 1}", "User-Agent": "Panopta/0.1"})
        if len(data) != end - start:
            raise FeedError("The provider sent a short answer for a part of a file.")
        buffer[start:end] = data

    await asyncio.gather(*(one(start, end) for start, end in runs))


async def partition_index(entry, client, fresh=False):
    """Every file of the dataset with its size and place. `fresh` builds it anew: the provider replaced its files."""
    path = CACHE_DIR / f"{entry['id']}-index.json"
    try:
        saved = json.loads(path.read_text(encoding="utf-8"))
        if not fresh and time.time() - saved["built"] < 7 * 86400 and saved["partitions"]:
            return saved["partitions"]
    except (OSError, ValueError, KeyError, TypeError):
        pass  # no usable index was saved: it is built below

    async def build():
        objects = await list_partitions(client, entry["source"])
        gate = asyncio.Semaphore(8)

        async def one(url, size):
            async with gate:
                for attempt in range(3):
                    try:
                        _, bbox = geo_bbox(await footer_of(client, url, size))
                        return {"url": url, "bbox": bbox, "size": size} if bbox else None
                    except FeedError:
                        return None
                    except Exception:  # noqa: BLE001 - a dropped connection; try that file again
                        await asyncio.sleep(0.5 * (attempt + 1))
                return None

        found = [row for row in await asyncio.gather(*(one(url, size) for url, size in objects)) if row]
        if not found:
            raise FeedError("None of the dataset's files carried a GeoParquet bounding box.")
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"built": time.time(), "partitions": found}), encoding="utf-8")
        return found

    return await client.cached(("library-index", entry["id"], fresh), 3600, build)


def wkb_point(value):
    """Longitude and latitude from a WKB (or ISO/EWKB) point; None for any other geometry."""
    if not isinstance(value, (bytes, bytearray)) or len(value) < 21:
        return None
    order = "<" if value[0] == 1 else ">"
    kind = struct.unpack(order + "I", value[1:5])[0]
    offset = 5
    if kind & 0x20000000:  # EWKB with an SRID
        offset += 4
    if (kind & 0xFFFF) % 1000 != 1:
        return None
    x, y = struct.unpack(order + "dd", value[offset:offset + 16])
    return (x, y) if -180 <= x <= 180 and -90 <= y <= 90 else None


async def load_geoparquet(entry, client, lat, lon, limit, limit_bytes):
    source = entry["source"]
    span = 0.02 if source.get("view", {}).get("maxAltitudeM", 15000) <= 4000 else 0.08
    box = [lon - span * 1.6, lat - span, lon + span * 1.6, lat + span] if lat is not None else None
    if not source.get("partitions"):
        return await read_geoparquet(entry, client, [{"url": source["url"], "size": None}], box, limit, limit_bytes)
    try:
        return await read_geoparquet(entry, client, files_near(await partition_index(entry, client), box), box, limit, limit_bytes)
    except (FeedError, httpx.HTTPStatusError):
        # The provider may have replaced its files since the index was saved: their sizes and names are then wrong.
        return await read_geoparquet(entry, client, files_near(await partition_index(entry, client, fresh=True), box), box, limit, limit_bytes)


def files_near(index, box):
    """The files that overlap the box, those that lie mostly inside it first."""
    def share(bbox):
        across = max(0, min(bbox[2], box[2]) - max(bbox[0], box[0])) * max(0, min(bbox[3], box[3]) - max(bbox[1], box[1]))
        return across / max(1e-12, (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]))

    return sorted((part for part in index if share(part["bbox"]) > 0), key=lambda part: -share(part["bbox"]))[:MAX_PARTITIONS]


async def read_geoparquet(entry, client, files, box, limit, limit_bytes):
    import pyarrow.parquet as pq

    display, only = entry.get("display", {}), entry["source"].get("only") or {}
    found = []
    for item in files:
        if item["size"]:
            data, metadata = await sparse_of(client, item["url"], item["size"])
        else:
            data = await client.read(item["url"], max_bytes=limit_bytes, headers={"User-Agent": "Panopta/0.1"})
            try:
                metadata = pq.read_metadata(BytesIO(data))
            except Exception as error:  # noqa: BLE001 - pyarrow raises its own error types for a bad file
                raise FeedError("A file in this dataset could not be read as Parquet.") from error
        column = geo_bbox(metadata)[0] or "geometry"
        names = set(metadata.schema.to_arrow_schema().names)
        if column not in names:
            raise FeedError("This dataset has no geometry column.")
        wanted = [name for name in dict.fromkeys([column, display.get("label"), *display.get("fields", []),
                                                  (display.get("colorBy") or {}).get("field"), *only]) if name and name in names]
        blocks = blocks_near(metadata, box)
        if not blocks:
            continue
        if item["size"]:
            await read_blocks(client, item["url"], data, metadata, blocks, wanted, limit_bytes)
        try:
            rows = pq.ParquetFile(BytesIO(bytes(data))).read_row_groups(blocks, columns=wanted).to_pylist()
        except Exception as error:  # noqa: BLE001 - as above
            raise FeedError("A file in this dataset could not be read as Parquet.") from error
        for row in rows:
            if any(row.get(name, value) != value for name, value in only.items()):
                continue
            spot = wkb_point(row.pop(column, None))
            if not spot or (box and not (box[0] <= spot[0] <= box[2] and box[1] <= spot[1] <= box[3])):
                continue
            found.append((spot, {name: value for name, value in row.items() if name not in only}))
    if box and len(found) > limit:  # too many to show: those nearest the middle of the view, not whichever were read first
        across, up = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
        found.sort(key=lambda one: ((one[0][0] - across) / (box[2] - box[0])) ** 2 + ((one[0][1] - up) / (box[3] - box[1])) ** 2)
    return collect(native_feature(entry, {"type": "Feature", "properties": row, "geometry": {"type": "Point", "coordinates": list(spot)}})
                   for spot, row in found[:limit])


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
