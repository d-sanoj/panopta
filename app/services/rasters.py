"""Population and land cover: map tiles and point answers from WorldPop and ESA WorldCover.

WorldPop (CC BY 4.0)
  Tiles come from its GeoServer WMS (people per 100 m cell, 2000-2020). The server proxies them because
  that GeoServer sends no CORS header, and a cross-origin image without one cannot become a WebGL texture.
  Point and radius counts come from the v3 REST API (keyless; an X-API-Key only raises its limits).

ESA WorldCover 10 m 2021 (CC BY 4.0)
  ESA's Terrascope WMTS refuses connections from many networks, so tiles are rendered here from the
  Cloud-Optimised GeoTIFFs on AWS Open Data (3 x 3 degree files with overviews and their own colour
  table), by range requests. Files for open ocean do not exist; those tiles are transparent.
"""

import asyncio
import math
from collections import OrderedDict

from app.services.elevation import tile_bounds
from app.services.feeds.http import FeedError

WORLDPOP_WMS = "https://ogc.worldpop.org/geoserver/wms"
WORLDPOP_API = "https://api.worldpop.org/v3"
WORLDPOP_YEARS = range(2000, 2021)
WORLDCOVER = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map"
WORLDCOVER_MIN_ZOOM = 7
WORLDCOVER_CLASSES = {
    10: "Tree cover", 20: "Shrubland", 30: "Grassland", 40: "Cropland", 50: "Built-up", 60: "Bare / sparse vegetation",
    70: "Snow and ice", 80: "Permanent water", 90: "Herbaceous wetland", 95: "Mangroves", 100: "Moss and lichen",
}

def _blank_png():
    """A fully transparent 256 x 256 PNG, for tiles with nothing to show (an empty answer is an error to Cesium)."""
    import struct
    import zlib

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + b"\x00" * 256 * 4 for _ in range(256))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 256, 256, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


BLANK_PNG = _blank_png()
_tiles: OrderedDict = OrderedDict()
_TILE_CACHE = 600
_render = asyncio.Semaphore(6)


def _remember(key, body):
    _tiles[key] = body
    if len(_tiles) > _TILE_CACHE:
        _tiles.popitem(last=False)
    return body


def _mercator_bbox(z, x, y):
    half = 20037508.342789244
    size = 2 * half / 2 ** z
    return f"{-half + x * size},{half - (y + 1) * size},{-half + (x + 1) * size},{half - y * size}"


async def worldpop_tile(client, z, x, y, year=2020):
    key = ("worldpop", year, z, x, y)
    if key in _tiles:
        _tiles.move_to_end(key)
        return _tiles[key]
    params = {"service": "WMS", "request": "GetMap", "version": "1.3.0", "layers": f"wpGlobal:ppp_{year}", "styles": "",
              "crs": "EPSG:3857", "bbox": _mercator_bbox(z, x, y), "width": 256, "height": 256,
              "format": "image/png", "transparent": "true"}
    body = await client.read(WORLDPOP_WMS, params, max_bytes=2_000_000)
    if not body.startswith(b"\x89PNG"):
        # GeoServer reports errors as XML with a 200 status.
        raise FeedError("WorldPop's map server returned an error instead of a tile.")
    return _remember(key, body)


def worldcover_files(z, x, y):
    """URLs of the 3 x 3 degree WorldCover files under a map tile (named by their south-west corner)."""
    west, south, east, north = tile_bounds(z, x, y)
    files = []
    for lat in range(int(math.floor(south / 3) * 3), int(math.ceil(north / 3) * 3), 3):
        for lon in range(int(math.floor(west / 3) * 3), int(math.ceil(east / 3) * 3), 3):
            if -60 <= lat < 84 and -180 <= lon < 180:
                ns = f"{'N' if lat >= 0 else 'S'}{abs(lat):02d}"
                ew = f"{'E' if lon >= 0 else 'W'}{abs(lon):03d}"
                files.append(f"{WORLDCOVER}/ESA_WorldCover_10m_2021_v200_{ns}{ew}_Map.tif")
    return files


def read_worldcover(hrefs, z, x, y, size=256):
    from rasterio.errors import RasterioIOError
    from rio_tiler.errors import EmptyMosaicError, TileOutsideBounds
    from rio_tiler.io import Reader
    from rio_tiler.models import ImageData
    from rio_tiler.mosaic import mosaic_reader

    colormap = {}

    def read(href, *args, **kwargs):
        with Reader(href, options={"nodata": 0}) as src:
            if not colormap:
                colormap.update(src.colormap or {})
            return src.tile(*args, **kwargs)

    try:
        image, _ = mosaic_reader(hrefs, read, x, y, z, tilesize=size, resampling_method="nearest",
                                 allowed_exceptions=(TileOutsideBounds, RasterioIOError))
    except (EmptyMosaicError, TileOutsideBounds, RasterioIOError):
        return None, colormap
    return image if isinstance(image, ImageData) else None, colormap


def _render_worldcover(hrefs, z, x, y):
    image, colormap = read_worldcover(hrefs, z, x, y)
    if image is None:
        return b""
    return image.render(img_format="PNG", colormap=colormap or None)


async def worldcover_tile(z, x, y):
    key = ("worldcover", z, x, y)
    if key in _tiles:
        _tiles.move_to_end(key)
        return _tiles[key]
    files = worldcover_files(z, x, y)
    if not files or z < WORLDCOVER_MIN_ZOOM:
        return b""
    async with _render:
        try:
            body = await asyncio.to_thread(_render_worldcover, files[:9], z, x, y)
        except Exception as error:
            raise FeedError("ESA WorldCover's files on AWS did not answer.") from error
    return _remember(key, body)


def _point_value(href, lon, lat):
    import rasterio

    with rasterio.open(href) as dataset:
        return int(next(dataset.sample([(lon, lat)]))[0])


async def land_cover_at(lat, lon):
    """The WorldCover class at a point, or None over open ocean."""
    tile_lat, tile_lon = int(math.floor(lat / 3) * 3), int(math.floor(lon / 3) * 3)
    ns = f"{'N' if tile_lat >= 0 else 'S'}{abs(tile_lat):02d}"
    ew = f"{'E' if tile_lon >= 0 else 'W'}{abs(tile_lon):03d}"
    href = f"{WORLDCOVER}/ESA_WorldCover_10m_2021_v200_{ns}{ew}_Map.tif"
    try:
        value = await asyncio.to_thread(_point_value, href, lon, lat)
    except Exception:
        return None
    return {"code": value, "name": WORLDCOVER_CLASSES.get(value, "No data")} if value else None


async def population(client, lat, lon, radii_km=(1, 5, 10), year=2020, key=None):
    """People within each radius of a point, and in the 100 m cell under it (WorldPop)."""
    import json

    headers = {"Content-Type": "application/json", **({"X-API-Key": key} if key else {})}
    payload = {"points": [{"id": "here", "lon": round(lon, 5), "lat": round(lat, 5)}],
               "radii_km": sorted({float(r) for r in radii_km}), "year": year}
    try:
        response = await client.http.post(f"{WORLDPOP_API}/catchment", json=payload, headers=headers, timeout=30)
        if response.status_code == 429:
            raise FeedError("WorldPop is limiting requests right now; try again in a minute.")
        response.raise_for_status()
        data = response.json()
        rings = data["points"][0]["rings"]
    except FeedError:
        raise
    except Exception as error:
        raise FeedError("WorldPop's population service did not answer.") from error
    cell = None
    try:
        cell = json.loads(await client.read(f"{WORLDPOP_API}/point", {"lon": lon, "lat": lat, "year": year}))
    except Exception:
        pass  # the radius counts are the main answer
    return {
        "year": data.get("data_year", year),
        "rings": [{"radius_km": ring["to_km"], "people": round(ring["cumulative"])} for ring in rings],
        "cell": {"people": cell.get("population"), "area_km2": cell.get("cell_area_km2"),
                 "country": cell.get("country"), "unit": cell.get("unit")} if isinstance(cell, dict) else None,
        "attribution": "WorldPop (CC BY 4.0)",
    }


# Shipping traffic density: a local Cloud-Optimised GeoTIFF the data refresh builds (refresh/maps.py).
SHIPPING_FILE = "maps/shipping-density.tif"


def shipping_colormap():
    """Dark blue for a few ships, through cyan and amber, to near white on the busiest lanes; empty cells clear."""
    stops = [(1, (20, 60, 140, 90)), (70, (30, 120, 210, 170)), (130, (40, 200, 230, 215)), (185, (250, 200, 70, 235)),
             (235, (255, 245, 210, 250)), (255, (255, 255, 255, 255))]
    colors = {0: (0, 0, 0, 0)}
    for value in range(1, 256):
        for (a, ca), (b, cb) in zip(stops, stops[1:]):
            if a <= value <= b:
                t = (value - a) / (b - a)
                colors[value] = tuple(round(x + (y - x) * t) for x, y in zip(ca, cb))
                break
    return colors


_SHIPPING_COLORS = shipping_colormap()


def _render_shipping(path, z, x, y):
    from rio_tiler.errors import TileOutsideBounds
    from rio_tiler.io import Reader

    try:
        with Reader(str(path), options={"nodata": 0}) as src:
            image = src.tile(x, y, z, tilesize=256, resampling_method="nearest" if z >= 6 else "bilinear")
    except TileOutsideBounds:
        return b""
    return image.render(img_format="PNG", colormap=_SHIPPING_COLORS)


async def shipping_tile(z, x, y):
    from app.services import datastore

    path = datastore.path(SHIPPING_FILE)
    if not path.is_file():
        raise FeedError("The shipping density map has not been built yet; the data refresh builds it on its first run.")
    key = ("shipping", path.stat().st_mtime, z, x, y)
    if key in _tiles:
        return _tiles[key]
    async with _render:
        body = await asyncio.to_thread(_render_shipping, path, z, x, y)
    return _remember(key, body)
