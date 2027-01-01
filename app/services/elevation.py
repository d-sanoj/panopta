"""Lidar terrain (about 1 m) for the United States and New Zealand, as Terrarium PNG tiles.

The globe's keyless terrain (AWS Terrain Tiles) stops at about 19 m samples. Where national lidar is
public, the server reads it and re-encodes it the same way, so the browser's terrain worker decodes it
unchanged and simply gets more levels there:

  United States  USGS 3DEP elevation ImageServer (public domain). One exportImage call per tile, already
                 in Web Mercator, from the best resolution available (1 m lidar for most of the country).
  New Zealand    LINZ national 1 m DEM (CC BY 4.0) on the public nz-elevation bucket: Cloud-Optimised
                 GeoTIFFs on the Topo50 sheet grid in NZTM2000, read by range requests. LINZ's own
                 terrain-rgb tile service needs an API key past what is already in its cache.

Tiles are cached on disk: lidar does not change, and each one costs an upstream read of up to a second.
"""

import asyncio
import io
import json
import math
import os
import struct
import zlib
from collections import OrderedDict
from pathlib import Path

import numpy as np

from app.services.feeds.http import FeedError

MIN_ZOOM = 14
MAX_ZOOM = 16
CACHE_DIR = Path(os.getenv("PANOPTA_CACHE_DIR", ".cache")) / "terrain-lidar"
THREEDEP = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage"
NZ_BUCKET = "https://nz-elevation.s3.ap-southeast-2.amazonaws.com/new-zealand/new-zealand/dem_1m/2193"
ATTRIBUTION = {"us": "USGS 3D Elevation Program (public domain)",
               "nz": "LINZ New Zealand 1 m DEM (CC BY 4.0)"}

# West, south, east, north. Generous: a tile with no lidar under it still gets the best data there is.
COVERAGE = {
    "us": [(-125.0, 24.4, -66.8, 49.5), (-170.0, 51.0, -129.9, 71.5), (-160.4, 18.8, -154.7, 22.4),
           (-67.4, 17.8, -65.2, 18.6)],
    "nz": [(166.3, -47.4, 178.7, -34.3)],
}

_memory: OrderedDict = OrderedDict()
_MEMORY_TILES = 200
_reads = asyncio.Semaphore(6)


def tile_bounds(z, x, y):
    """West, south, east, north in degrees of a Web Mercator tile."""
    n = 2 ** z

    def lat(row):
        return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * row / n))))

    return x / n * 360 - 180, lat(y + 1), (x + 1) / n * 360 - 180, lat(y)


def mercator_bounds(z, x, y):
    """The same tile in EPSG:3857 metres."""
    half = 20037508.342789244
    size = 2 * half / 2 ** z
    return -half + x * size, half - (y + 1) * size, -half + (x + 1) * size, half - y * size


def coverage(z, x, y):
    """Which lidar source covers this tile, or None."""
    if not MIN_ZOOM <= z <= MAX_ZOOM:
        return None
    west, south, east, north = tile_bounds(z, x, y)
    for name, boxes in COVERAGE.items():
        if any(west < e and east > w and south < n and north > s for w, s, e, n in boxes):
            return name
    return None


def terrarium_png(heights):
    """Encode a 2D array of metres as a Terrarium PNG (h = R*256 + G + B/256 - 32768)."""
    value = np.clip(np.nan_to_num(np.asarray(heights, dtype=np.float64), nan=0.0) + 32768.0, 0, 65535.996)
    whole = np.floor(value)
    rgb = np.stack([(whole // 256), (whole % 256), np.floor((value - whole) * 256)], axis=-1).astype(np.uint8)
    rows, cols = rgb.shape[:2]
    raw = b"".join(b"\x00" + rgb[row].tobytes() for row in range(rows))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", cols, rows, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b"")


def topo50_sheet(easting, northing):
    """The Topo50 sheet code (e.g. BQ31) holding an NZTM2000 point. Sheets are 24 km wide and 36 km tall;
    rows run A..Z without I and O, two letters, AS at the top of the North Island."""
    letters = "ABCDEFGHJKLMNPQRSTUVWXYZ"
    column = math.floor((easting - 988000) / 24000)
    row = 16 + math.floor((6234000 - northing) / 36000)
    if column < 0 or column > 99 or row < 0 or row >= 24 * 24:
        return None
    return f"{letters[row // 24]}{letters[row % 24]}{column:02d}"


async def _nz_sheets(client):
    async def load():
        collection = json.loads(await client.read(f"{NZ_BUCKET}/collection.json", max_bytes=4_000_000))
        return {link["href"][2:-5] for link in collection.get("links", [])
                if link.get("rel") == "item" and str(link.get("href", "")).startswith("./")}

    return await client.cached("nz-dem-sheets", 86400, load)


def _nz_hrefs(z, x, y, sheets):
    from pyproj import Transformer

    west, south, east, north = tile_bounds(z, x, y)
    to_nztm = Transformer.from_crs(4326, 2193, always_xy=True)
    codes = set()
    for lon in (west, (west + east) / 2, east):
        for lat in (south, (south + north) / 2, north):
            code = topo50_sheet(*to_nztm.transform(lon, lat))
            if code in sheets:
                codes.add(code)
    return [f"{NZ_BUCKET}/{code}.tiff" for code in sorted(codes)]


def _read_nz(hrefs, z, x, y):
    from rio_tiler.errors import EmptyMosaicError, TileOutsideBounds
    from rio_tiler.io import Reader
    from rio_tiler.mosaic import mosaic_reader

    def read(href, *args, **kwargs):
        with Reader(href) as src:
            return src.tile(*args, **kwargs)

    try:
        image, _ = mosaic_reader(hrefs, read, x, y, z, tilesize=256, resampling_method="bilinear")
    except (EmptyMosaicError, TileOutsideBounds):
        return None
    heights = image.array[0].filled(0) if np.ma.isMaskedArray(image.array) else image.array[0]
    return np.where(heights < -500, 0, heights)


async def _read_us(client, z, x, y):
    from rasterio.io import MemoryFile

    west, south, east, north = mercator_bounds(z, x, y)
    params = {"bbox": f"{west},{south},{east},{north}", "bboxSR": 3857, "imageSR": 3857, "size": "256,256",
              "format": "tiff", "pixelType": "F32", "noData": -9999, "interpolation": "RSP_BilinearInterpolation",
              "compression": "None", "f": "image"}
    body = await client.read(THREEDEP, params, max_bytes=4_000_000)
    if not body.startswith((b"II*\x00", b"MM\x00*")):
        raise FeedError("USGS 3DEP did not return an elevation image.")

    def decode():
        with MemoryFile(body) as memory, memory.open() as dataset:
            heights = dataset.read(1).astype(np.float32)
        return np.where((heights < -500) | ~np.isfinite(heights), 0, heights)

    return await asyncio.to_thread(decode)


def _disk(z, x, y):
    return CACHE_DIR / str(int(z)) / str(int(x)) / f"{int(y)}.png"  # whole numbers only: nothing else can become part of a path


_inflight: dict = {}


async def tile(client, z, x, y):
    """Terrarium PNG bytes for a lidar tile, or None outside coverage. Raises FeedError when the source fails.
    A read runs to the end even if the browser falls back to global tiles, so the tile is on disk
    the next time. Two requests for one tile share one read."""
    source = coverage(z, x, y)
    if not source:
        return None
    key = (z, x, y)
    if key in _memory:
        _memory.move_to_end(key)
        return _memory[key]
    if key not in _inflight:
        task = asyncio.create_task(_build(client, source, z, x, y))
        _inflight[key] = task
        task.add_done_callback(lambda _: _inflight.pop(key, None))
    return await asyncio.shield(_inflight[key])


async def _build(client, source, z, x, y):
    key = (z, x, y)
    path = _disk(z, x, y)
    if path.exists():
        body = await asyncio.to_thread(path.read_bytes)
    else:
        async with _reads:
            try:
                if source == "us":
                    heights = await _read_us(client, z, x, y)
                else:
                    hrefs = _nz_hrefs(z, x, y, await _nz_sheets(client))
                    heights = await asyncio.to_thread(_read_nz, hrefs, z, x, y) if hrefs else None
            except FeedError:
                raise
            except Exception as error:
                raise FeedError(f"The {ATTRIBUTION[source].split(' (')[0]} service did not answer.") from error
        if heights is None:
            return None
        body = terrarium_png(heights)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".tmp")
            tmp.write_bytes(body)
            tmp.replace(path)
        except OSError:
            pass  # a read-only disk only costs the cache
    _memory[key] = body
    if len(_memory) > _MEMORY_TILES:
        _memory.popitem(last=False)
    return body


def decode_terrarium(png):
    """Heights from a Terrarium PNG this module wrote (for tests and debugging)."""
    data = io.BytesIO(png)
    data.read(8)
    width = height = 0
    compressed = b""
    while True:
        length, kind = struct.unpack(">I4s", data.read(8))
        payload = data.read(length)
        data.read(4)
        if kind == b"IHDR":
            width, height = struct.unpack(">II", payload[:8])
        elif kind == b"IDAT":
            compressed += payload
        elif kind == b"IEND":
            break
    raw = zlib.decompress(compressed)
    rows = np.frombuffer(raw, dtype=np.uint8).reshape(height, 1 + width * 3)[:, 1:].reshape(height, width, 3)
    rgb = rows.astype(np.float64)
    return rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768
