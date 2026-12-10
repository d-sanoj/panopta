"""The bundled map library and its bounded data-source adapters."""

import csv
import json
import os
from functools import partial
from io import StringIO

from app.core.config import DATA_DIR
from app.models.layers import Layer, Source
from app.services.feeds.geo import collect, point, shape
from app.services.feeds.http import FeedError

REGISTER = json.loads((DATA_DIR / "map-library.json").read_text(encoding="utf-8"))
OPT_IN = {item.strip() for item in os.getenv("MAP_LIBRARY_OPT_IN", "").split(",")}
DATA_FORMATS = {"arcgis", "geojson", "json", "csv"}


def layer_for(entry):
    raw = entry["source"]
    display = entry.get("display", {})
    attribution = entry["attribution"]
    licence = entry["licence"]
    coverage = entry.get("coverage", {})
    bbox = coverage.get("bbox")
    zone = "Worldwide" if coverage.get("global") else ", ".join(coverage.get("countries", [])) or "Provider coverage"
    mode = "reference"
    if licence.get("operatorOptIn") and entry["id"] not in OPT_IN:
        access = "Operator opt-in required"
    elif raw.get("encoding"):
        access = "Elevation data requires a terrain renderer"
    elif entry["kind"] == "tiles":
        mode, access = "tiles", licence["name"]
    elif raw["format"] in DATA_FORMATS:
        mode, access = "data", licence["name"]
    else:
        access = "Provider reference · adapter required"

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
        opacity=display.get("opacity", 0.85),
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
