"""Keyless, cached canopy grids from Meta/WRI with ESA WorldCover as the fallback."""

import asyncio

import numpy as np
import rasterio
from rasterio.errors import RasterioIOError
from rio_tiler.errors import TileOutsideBounds
from rio_tiler.io import Reader

from app.services import rasters

ZOOM = 16
SIZE = 64
DETAIL_SIZE = 256
_CANOPY = "https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3"
_LOADING = asyncio.Semaphore(4)


def _canopy_url(x, y, detail=False):
    level = 10 if detail else 7
    bits = range(ZOOM - 1, ZOOM - level - 1, -1)
    quadkey = "".join(str(((x >> bit) & 1) + 2 * ((y >> bit) & 1)) for bit in bits)
    directory = _CANOPY if detail else f"{_CANOPY}_10m_mean"
    return f"{directory}/chm/{quadkey}.tif"


def _read_canopy(x, y, detail=False):
    size = DETAIL_SIZE if detail else SIZE
    try:
        with Reader(_canopy_url(x, y, detail), options={"nodata": 255}) as source:
            return source.tile(x, y, ZOOM, tilesize=size).array[0]
    except (RasterioIOError, TileOutsideBounds):
        return np.ma.masked_all((size, size), dtype="uint8")


def crown_points(heights):
    """Pack x, y and height for well-supported canopy peaks in a detailed tile."""
    size = heights.shape[0]
    block = 4
    padded = np.pad(heights >= 3, 1)
    support = sum(padded[y:y + size, x:x + size].astype(np.uint8) for y in range(3) for x in range(3))
    # Prefer the interior of crowns to boundary cells. A tall isolated pixel is not enough.
    eligible = (heights >= 3) & (support >= 4)
    score = np.where(eligible, heights.astype(np.uint16) + support * 3, 0)
    windows = score.reshape(size // block, block, size // block, block).transpose(0, 2, 1, 3)
    windows = windows.reshape(-1, block * block)
    order = np.array([5, 6, 9, 10, 1, 2, 4, 7, 8, 11, 13, 14, 0, 3, 12, 15])
    windows = windows[:, order]
    blocks = np.flatnonzero(windows.max(axis=1))
    offsets = order[windows[blocks].argmax(axis=1)]
    y = blocks // (size // block) * block + offsets // block
    x = blocks % (size // block) * block + offsets % block
    # Reject duplicate peaks on either side of a sampling block boundary.
    blocked = np.zeros_like(eligible)
    points = bytearray()
    for i in np.argsort(-score[y, x].astype(np.int16), kind="stable"):
        col, row = int(x[i]), int(y[i])
        if blocked[row, col]:
            continue
        points.extend((col, row, int(heights[row, col])))
        blocked[max(0, row - 2):row + 3, max(0, col - 2):col + 3] = True
    return bytes(points)


def _read(x, y, detail=False):
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_CONNECTTIMEOUT=2, GDAL_HTTP_TIMEOUT=4,
                      CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif"):
        if detail:
            fine = _read_canopy(x, y, detail=True)
            if not np.ma.getmaskarray(fine).all():
                return crown_points(np.minimum(fine.filled(0), 55)), "crowns"
        values = _read_canopy(x, y)
        missing = np.ma.getmaskarray(values)
        height = values.filled(0)
        if missing.any():
            files = rasters.worldcover_files(ZOOM, x, y)
            image, _ = rasters.read_worldcover(files, ZOOM, x, y, SIZE) if files else (None, {})
            if image is not None:
                classes = image.array[0].filled(0)
                height[missing & (classes == 10)] = 14
                height[missing & (classes == 95)] = 8
        # Mixed cells with very low mean height rarely produce useful visible trees.
        height[height < 3] = 0
        np.minimum(height, 55, out=height)
        return (height.tobytes() if height.any() else b""), "grid"


async def tile(client, x, y, detail=False):
    async def load():
        async with _LOADING:
            return await asyncio.to_thread(_read, x, y, detail)

    return await client.cached(("vegetation", x, y, detail), 86400, load)
