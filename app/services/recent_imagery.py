"""Recent satellite imagery over an area: what was captured in the last weeks, newest first, at three
detail levels, all keyless.

    10 m   Sentinel-2 L2A scenes (Element 84 Earth Search STAC). Rendered here into map tiles from each
           scene's true-colour cloud-optimised GeoTIFF (TCI.tif on AWS Open Data), outside the footprint
           transparent. Only for areas up to about 400 km across.
    30 m   NASA HLS: Sentinel-2 (S30) and Landsat 8/9 (L30) passes, found in NASA CMR and drawn from the
           NASA GIBS daily tiles for that day.
    250 m  NASA VIIRS (NOAA-20) daily true colour of the whole planet from GIBS: always there, every day.

Each result is one satellite on one day: sensor, time, cloud cover and how much of the area it covers.
"""

import asyncio
import json
import math
import os
from collections import OrderedDict
from datetime import UTC, datetime, timedelta

# GDAL settings for reading public COGs over HTTP: only the ranges a tile needs, no directory listing.
for _key, _value in {"GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR", "AWS_NO_SIGN_REQUEST": "YES", "GDAL_HTTP_MULTIPLEX": "YES",
                     "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES", "VSI_CACHE": "TRUE", "VSI_CACHE_SIZE": "50000000",
                     "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif", "GDAL_CACHEMAX": "256"}.items():
    os.environ.setdefault(_key, _value)

STAC = "https://earth-search.aws.element84.com/v1/search"
CMR = "https://cmr.earthdata.nasa.gov/search/granules.umm_json"
GIBS = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best"
HLS = {"hls-s30": ("C2021957295-LPCLOUD", "Sentinel-2 (HLS)", "HLS_S30_Nadir_BRDF_Adjusted_Reflectance"),
       "hls-l30": ("C2021957657-LPCLOUD", "Landsat 8/9 (HLS)", "HLS_L30_Nadir_BRDF_Adjusted_Reflectance")}
S2_MAX_KM = 400
RANK = {"s2": 0, "hls-s30": 1, "hls-l30": 2, "viirs": 3}

# Scene id → its TCI.tif, filled by searches (the tile route only renders scenes a search returned).
HREFS: dict[str, str] = {}


def _km(bbox):
    west, south, east, north = bbox
    mid = math.radians((south + north) / 2)
    return (east - west) * 111.32 * math.cos(mid), (north - south) * 110.57


def _inside(ring, x, y):
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def _rings(geometry):
    if not geometry:
        return []
    if geometry["type"] == "Polygon":
        return [geometry["coordinates"][0]]
    if geometry["type"] == "MultiPolygon":
        return [polygon[0] for polygon in geometry["coordinates"]]
    return []


def coverage(bbox, rings, steps=14):
    """Share of the area (0–100) inside any of the footprints, from a grid of sample points."""
    if not rings:
        return 0
    west, south, east, north = bbox
    hits = 0
    for i in range(steps):
        for j in range(steps):
            x = west + (east - west) * (i + 0.5) / steps
            y = south + (north - south) * (j + 0.5) / steps
            hits += any(_inside(ring, x, y) for ring in rings)
    return round(100 * hits / steps**2)


def _bounds(rings):
    xs = [point[0] for ring in rings for point in ring]
    ys = [point[1] for ring in rings for point in ring]
    return [min(xs), min(ys), max(xs), max(ys)] if xs else None


async def _sentinel2(client, bbox, start):
    body = {"collections": ["sentinel-2-l2a"], "bbox": bbox, "datetime": f"{start}T00:00:00Z/..", "limit": 100,
            "sortby": [{"field": "properties.datetime", "direction": "desc"}],
            "fields": {"include": ["id", "geometry", "properties.datetime", "properties.eo:cloud_cover", "properties.platform",
                                   "assets.visual.href", "assets.thumbnail.href"], "exclude": ["links"]}}
    response = await client.http.post(STAC, json=body, timeout=20)
    response.raise_for_status()
    days = {}
    for item in response.json().get("features", []):
        props, assets = item.get("properties", {}), item.get("assets", {})
        href = (assets.get("visual") or {}).get("href")
        if not href:
            continue
        HREFS[item["id"]] = href
        when = props.get("datetime", "")
        key = (when[:10], props.get("platform", "sentinel-2"))
        entry = days.setdefault(key, {"ids": [], "rings": [], "clouds": [], "time": when, "thumbnail": (assets.get("thumbnail") or {}).get("href")})
        entry["ids"].append(item["id"])
        entry["rings"] += _rings(item.get("geometry"))
        entry["clouds"].append(props.get("eo:cloud_cover"))
    out = []
    for (day, platform), entry in days.items():
        ids = entry["ids"][:6]
        clouds = [value for value in entry["clouds"] if isinstance(value, (int, float))]
        out.append({
            "id": f"s2:{','.join(ids)}", "product": "s2", "label": "Sentinel-2", "sensor": f"Sentinel-2{platform[-1].upper()}" if platform.startswith("sentinel-2") else platform,
            "resolution_m": 10, "day": day, "time": entry["time"], "cloud": round(sum(clouds) / len(clouds)) if clouds else None,
            "coverage": coverage(bbox, entry["rings"]), "footprint": {"type": "MultiPolygon", "coordinates": [[ring] for ring in entry["rings"]]},
            "bounds": _bounds(entry["rings"]), "thumbnail": entry["thumbnail"],
            "tiles": f"/api/v1/imagery/s2/{','.join(ids)}/{{z}}/{{x}}/{{y}}.png", "min_zoom": 8, "max_zoom": 15,
            "credit": f"Copernicus Sentinel-2 {day[:4]} (ESA), via Element 84 Earth Search",
        })
    return out


async def _hls(client, bbox, start, product):
    concept, label, layer = HLS[product]
    params = {"collection_concept_id": concept, "bounding_box": ",".join(f"{v:.5f}" for v in bbox),
              "temporal": f"{start}T00:00:00Z,", "sort_key": "-start_date", "page_size": 200}
    data = json.loads(await client.read(CMR, params, max_bytes=20_000_000))
    days = {}
    for item in data.get("items", []):
        umm = item.get("umm", {})
        when = umm.get("TemporalExtent", {}).get("RangeDateTime", {}).get("BeginningDateTime", "")
        attributes = {a.get("Name"): (a.get("Values") or [None])[0] for a in umm.get("AdditionalAttributes", [])}
        rings = []
        for polygon in umm.get("SpatialExtent", {}).get("HorizontalSpatialDomain", {}).get("Geometry", {}).get("GPolygons", []):
            rings.append([[p["Longitude"], p["Latitude"]] for p in polygon.get("Boundary", {}).get("Points", [])])
        entry = days.setdefault(when[:10], {"rings": [], "clouds": [], "time": when})
        entry["rings"] += rings
        try:
            entry["clouds"].append(float(attributes.get("CLOUD_COVERAGE")))
        except (TypeError, ValueError):
            pass  # a picture without a cloud figure is kept without one
    out = []
    for day, entry in days.items():
        clouds = entry["clouds"]
        out.append({
            "id": f"{product}:{day}", "product": product, "label": "NASA HLS", "sensor": label, "resolution_m": 30, "day": day,
            "time": entry["time"], "cloud": round(sum(clouds) / len(clouds)) if clouds else None, "coverage": coverage(bbox, entry["rings"]),
            "footprint": {"type": "MultiPolygon", "coordinates": [[ring] for ring in entry["rings"]]}, "bounds": _bounds(entry["rings"]),
            "thumbnail": None, "tiles": f"{GIBS}/{layer}/default/{day}/GoogleMapsCompatible_Level12/{{z}}/{{y}}/{{x}}.png",
            "min_zoom": 0, "max_zoom": 12, "credit": f"NASA HLS {label} {day} (NASA GIBS)",
        })
    return out


def _viirs(bbox, days=7):
    today = datetime.now(UTC).date()
    out = []
    for back in range(1, days + 1):  # today's mosaic is still filling in
        day = (today - timedelta(days=back)).isoformat()
        out.append({
            "id": f"viirs:{day}", "product": "viirs", "label": "NASA VIIRS", "sensor": "NOAA-20 VIIRS", "resolution_m": 250,
            "day": day, "time": f"{day}T13:30:00Z", "cloud": None, "coverage": 100, "footprint": None, "bounds": None, "thumbnail": None,
            "tiles": f"{GIBS}/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/{day}/GoogleMapsCompatible_Level9/{{z}}/{{y}}/{{x}}.jpg",
            "min_zoom": 0, "max_zoom": 9, "credit": f"NASA VIIRS NOAA-20 {day} (NASA GIBS)",
        })
    return out


def best_pick(results, max_cloud=20):
    """The image to start with: the newest clear one at the finest detail, falling back step by step."""
    useful = [r for r in results if r["coverage"] >= 60]
    for products in (("s2",), ("hls-s30", "hls-l30")):
        clear = [r for r in useful if r["product"] in products and r["cloud"] is not None and r["cloud"] <= max_cloud]
        if clear:
            return clear[0]["id"]
    sharp = [r for r in useful if r["product"] != "viirs" and r["cloud"] is not None]
    if sharp:
        return min(sharp, key=lambda r: (r["cloud"], -RANK[r["product"]]))["id"]
    viirs = [r for r in results if r["product"] == "viirs"]
    return viirs[0]["id"] if viirs else None


def before_pick(results, best_id, min_gap_days=7):
    """The other half of a before/after pair: the clearest earlier image like the start pick (same kind
    of sensor, nearly the same coverage), at least a week older so a change has had time to happen."""
    best = next((r for r in results if r["id"] == best_id), None)
    if not best:
        return None
    family = ("s2",) if best["product"] == "s2" else ("hls-s30", "hls-l30") if best["product"].startswith("hls") else ("viirs",)
    cutoff = (datetime.fromisoformat(best["day"]) - timedelta(days=min_gap_days)).date().isoformat()
    older = [r for r in results if r["product"] in family and r["day"] <= cutoff and r["coverage"] >= min(60, best["coverage"])]
    if not older:
        return None
    # Clearest first; among equally clear ones the newest (a fairer comparison).
    return min(older, key=lambda r: (r["cloud"] if r["cloud"] is not None else 100, -int(r["day"].replace("-", ""))))["id"]


async def search(client, bbox, days=30):
    start = (datetime.now(UTC).date() - timedelta(days=days)).isoformat()
    width, height = _km(bbox)
    sharp = max(width, height) <= S2_MAX_KM
    jobs = {"hls-s30": _hls(client, bbox, start, "hls-s30"), "hls-l30": _hls(client, bbox, start, "hls-l30")}
    if sharp:
        jobs["s2"] = _sentinel2(client, bbox, start)
    found = await asyncio.gather(*jobs.values(), return_exceptions=True)
    results, errors = _viirs(bbox), []
    for name, value in zip(jobs, found):
        if isinstance(value, Exception):
            errors.append(f"{name}: {type(value).__name__}")
        else:
            results += value
    results = [r for r in results if r["coverage"] > 0]
    results.sort(key=lambda r: (r["day"], -RANK[r["product"]]), reverse=True)
    notes = [] if sharp else [f"The area is {max(width, height):.0f} km across: zoom in under {S2_MAX_KM} km for 10 m Sentinel-2 scenes."]
    best = best_pick(results)
    return {"bbox": bbox, "days": days, "results": results, "best": best, "before": before_pick(results, best),
            "notes": notes, "errors": errors}


# --- Sentinel-2 tiles ---------------------------------------------------------------------------

_tiles: OrderedDict = OrderedDict()
_TILE_CACHE = 800
_render = asyncio.Semaphore(8)


def _href(scene_id):
    """The TCI.tif of a scene from its id alone (S2B_11SLT_20261208_1_L2A → …/11/S/LT/2026/12/…), so tiles
    still render after a server restart, before any search has run."""
    import re
    match = re.fullmatch(r"S2[A-D]_(\d{1,2})([C-X])([A-Z]{2})_(\d{4})(\d{2})\d{2}_\d+_L2A", scene_id)
    if not match:
        return None
    zone, band, square, year, month = match.groups()
    return (f"https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/{int(zone)}/{band}/{square}/"
            f"{year}/{int(month)}/{scene_id}/TCI.tif")


def _render_tile(hrefs, z, x, y):
    from rio_tiler.errors import EmptyMosaicError, TileOutsideBounds
    from rio_tiler.io import Reader
    from rio_tiler.mosaic import mosaic_reader

    def read(href, *args, **kwargs):
        with Reader(href, options={"nodata": 0}) as src:
            return src.tile(*args, **kwargs)

    try:
        image, _ = mosaic_reader(hrefs, read, x, y, z, tilesize=256)
    except (EmptyMosaicError, TileOutsideBounds):
        return b""
    return image.render(img_format="PNG")


async def s2_tile(ids, z, x, y):
    key = (ids, z, x, y)
    if key in _tiles:
        _tiles.move_to_end(key)
        return _tiles[key]
    hrefs = [HREFS.get(i) or _href(i) for i in ids]
    hrefs = [href for href in hrefs if href]
    if not hrefs:
        raise KeyError("unknown scene")
    async with _render:
        body = await asyncio.to_thread(_render_tile, hrefs, z, x, y)
    _tiles[key] = body
    if len(_tiles) > _TILE_CACHE:
        _tiles.popitem(last=False)
    return body
