"""Building heights from Google's Open Buildings 2.5D Temporal dataset (CC BY 4.0), for footprints with none.

Across Africa, South and Southeast Asia and Latin America, Overture often has a footprint but no height,
and the globe used to guess one from the footprint's size. Open Buildings estimates a height for every
0.5 m pixel from Sentinel-2 time series. The server reads the year's GeoTIFFs by range requests (they are
Cloud-Optimised, in UTM) and returns one coarse grid per z14 map tile:

  256 x 256 unsigned 16-bit little-endian heights in decimetres, rows north to south, gzip-compressed.

Files are listed in per-(S2 level-2 cell, UTM zone, year) manifests; the manifest names alone say which
exist, so a place outside the dataset costs one cached listing and no reads. A first read takes several
seconds, so grids are kept on disk; the browser builds with estimates meanwhile.
"""

import asyncio
import gzip
import json
import math
import os
from pathlib import Path

import numpy as np

from app.services.elevation import tile_bounds
from app.services.feeds.http import FeedError
from app.services.s2cell import cell_token

BUCKET = "https://storage.googleapis.com/open-buildings-temporal-data"
LISTING = "https://storage.googleapis.com/storage/v1/b/open-buildings-temporal-data/o"
YEAR = 2023
ZOOM = 14
# building_height is the second band (tilesetBandIndex 1) in every v1 manifest.
HEIGHT_BAND = 2
SIZE = 256
ATTRIBUTION = "Google Open Buildings 2.5D Temporal (CC BY 4.0)"
CACHE_DIR = Path(os.getenv("PANOPTA_CACHE_DIR", ".cache")) / "open-buildings"
_reads = asyncio.Semaphore(3)


def utm_epsg(lat, lon):
    zone = min(60, int((lon + 180) // 6) + 1)
    return (32600 if lat >= 0 else 32700) + zone


def manifest_name(lat, lon, year=YEAR):
    return f"{cell_token(lat, lon, 2)}_EPSG_{utm_epsg(lat, lon)}_{year}_06_30.json"


async def _manifest_names(client):
    async def load():
        names, page = set(), None
        for _ in range(20):
            params = {"prefix": "v1/manifests/", "fields": "items(name),nextPageToken", "maxResults": 1000}
            if page:
                params["pageToken"] = page
            data = json.loads(await client.read(LISTING, params, max_bytes=4_000_000))
            names.update(item["name"].rsplit("/", 1)[-1] for item in data.get("items", []))
            page = data.get("nextPageToken")
            if not page:
                break
        if not names:
            raise FeedError("Open Buildings listed no files.")
        return names

    return await client.cached("open-buildings-manifests", 86400 * 7, load)


def footprints(manifest):
    """(west, south, east, north, href) in the manifest's UTM metres for every GeoTIFF it lists."""
    prefix = manifest["uriPrefix"].replace("gs://", "https://storage.googleapis.com/")
    tileset = manifest["tilesets"][0]
    result = []
    for source in tileset.get("sources", []):
        transform, size = source.get("affineTransform") or {}, source.get("dimensions") or tileset.get("dimensions") or {}
        try:
            west, top = float(transform["translateX"]), float(transform["translateY"])
            east = west + float(transform["scaleX"]) * int(size["width"])
            south = top + float(transform["scaleY"]) * int(size["height"])
        except (KeyError, TypeError, ValueError):
            continue
        for uri in source.get("uris", [])[:1]:
            # The prefix and the URI join without a slash ("…/geotiffs/1" + "03bc_2023_06_30/tile_….tif").
            result.append((west, min(south, top), east, max(south, top), prefix + uri))
    return result


async def _footprints(client, name):
    async def load():
        manifest = json.loads(await client.read(f"{BUCKET}/v1/manifests/{name}", max_bytes=12_000_000))
        return footprints(manifest)

    return await client.cached(f"open-buildings:{name}", 86400, load)


def _read(hrefs, x, y):
    from rio_tiler.errors import EmptyMosaicError, TileOutsideBounds
    from rio_tiler.io import Reader
    from rio_tiler.mosaic import mosaic_reader

    def read(href, *args, **kwargs):
        with Reader(href, options={"nodata": -99}) as src:
            return src.tile(*args, indexes=(HEIGHT_BAND,), **kwargs)

    try:
        image, _ = mosaic_reader(hrefs, read, x, y, ZOOM, tilesize=SIZE, resampling_method="nearest")
    except (EmptyMosaicError, TileOutsideBounds):
        return None
    data = image.array[0]
    heights = data.filled(0) if np.ma.isMaskedArray(data) else data
    return encode(heights)


def encode(heights):
    """The wire format: decimetres as little-endian uint16, gzip-compressed."""
    decimetres = np.clip(np.nan_to_num(np.asarray(heights, dtype=np.float64), nan=0.0) * 10, 0, 65535)
    return gzip.compress(decimetres.round().astype("<u2").tobytes(), 6)


def _disk(x, y):
    return CACHE_DIR / str(int(x)) / f"{int(y)}.bin"  # whole numbers only: nothing else can become part of a path


_inflight: dict = {}


async def heights(client, x, y):
    """Gzipped height grid for a z14 tile, or b"" when Open Buildings has nothing there. The read finishes
    and is saved even when the browser stops waiting for it, so the tile is ready on its next visit."""
    key = (x, y)
    if key not in _inflight:
        task = asyncio.create_task(_heights(client, x, y))
        _inflight[key] = task
        task.add_done_callback(lambda _: _inflight.pop(key, None))
    return await asyncio.shield(_inflight[key])


async def _heights(client, x, y):
    path = _disk(x, y)
    if path.exists():
        return await asyncio.to_thread(path.read_bytes)
    west, south, east, north = tile_bounds(ZOOM, x, y)
    lat, lon = (south + north) / 2, (west + east) / 2
    name = manifest_name(lat, lon)
    body = b""
    if name in await _manifest_names(client):
        from pyproj import Transformer

        to_utm = Transformer.from_crs(4326, utm_epsg(lat, lon), always_xy=True)
        xs, ys = to_utm.transform([west, east, west, east], [south, south, north, north])
        box = (min(xs), min(ys), max(xs), max(ys))
        hrefs = [href for w, s, e, n, href in await _footprints(client, name)
                 if w < box[2] and e > box[0] and s < box[3] and n > box[1]]
        if hrefs:
            async with _reads:
                try:
                    body = await asyncio.to_thread(_read, hrefs[:4], x, y) or b""
                except Exception as error:
                    raise FeedError("Open Buildings' height files did not answer.") from error
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_bytes(body)
        tmp.replace(path)
    except OSError:
        pass  # a read-only disk only costs the cache
    return body


def decode(body):
    """Metres as a SIZE x SIZE float array (tests and debugging)."""
    return np.frombuffer(gzip.decompress(body), dtype="<u2").reshape(SIZE, SIZE) / 10.0


def mercator_pixel(lon, lat, x, y):
    n = 2 ** ZOOM
    s = math.sin(math.radians(lat))
    px = ((lon + 180) / 360 * n - x) * SIZE
    py = ((0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * n - y) * SIZE
    return px, py
