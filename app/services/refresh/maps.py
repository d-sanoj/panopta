"""Map rasters built locally from large open datasets: global shipping traffic density.

The World Bank / IMF raster (CC BY 4.0) counts ship AIS positions per 0.005° cell over 2015-2021. Its
archive is about 535 MB, so it is fetched once a year and reduced here to a 0.02° grid on a log scale,
kept as a Cloud-Optimised GeoTIFF of a few tens of megabytes that the tile route renders from.
"""

import math
import tempfile
import zipfile
from pathlib import Path

from app.services import datastore
from app.services.refresh import RefreshError, dataset

SHIPPING_URL = "https://datacatalogfiles.worldbank.org/ddh-published/0037580/DR0045406/shipdensity_global.zip"
SHIPPING_FILE = "maps/shipping-density.tif"
REDUCE = 4
# Busy lanes reach tens of millions of positions per cell; one ship's track is a handful. A log scale keeps both.
TOP = 4e7


def scale(values):
    """Counts to bytes: 0 stays empty (transparent), then 1..255 on a log scale up to TOP."""
    import numpy as np

    values = np.asarray(values, dtype=np.float64)
    out = np.zeros(values.shape, dtype=np.uint8)
    busy = values > 0
    out[busy] = np.clip(1 + np.round(254 * np.log10(1 + values[busy]) / math.log10(1 + TOP)), 1, 255).astype(np.uint8)
    return out


def reduce_raster(source, factor=REDUCE, strip=256):
    """(grid of bytes, transform, crs) at 1/factor of the source resolution, read in strips from its overviews."""
    import numpy as np
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.windows import Window

    with rasterio.open(source) as src:
        width, height = src.width // factor, src.height // factor
        out = np.zeros((height, width), dtype=np.uint8)
        for row in range(0, height, strip):
            rows = min(strip, height - row)
            window = Window(0, row * factor, src.width, min(rows * factor, src.height - row * factor))
            data = src.read(1, window=window, out_shape=(rows, width), resampling=Resampling.nearest, masked=True)
            out[row:row + rows] = scale(np.where(data.mask, 0, data.filled(0)))
        transform = src.transform * src.transform.scale(src.width / width, src.height / height)
        return out, transform, src.crs


def write_cog(grid, transform, crs):
    from rasterio.io import MemoryFile

    profile = {"driver": "COG", "width": grid.shape[1], "height": grid.shape[0], "count": 1, "dtype": "uint8",
               "crs": crs, "transform": transform, "nodata": 0, "compress": "DEFLATE", "blocksize": 512,
               "overview_resampling": "average"}
    with MemoryFile() as memory:
        with memory.open(**profile) as out:
            out.write(grid, 1)
        return memory.read()


@dataset("shipping-density", "Shipping traffic density", [SHIPPING_FILE], 365, "World Bank / IMF (CC BY 4.0)")
def shipping_density(fetch, log):
    datastore.FRESH.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=datastore.FRESH) as work:
        archive = Path(work) / "shipdensity_global.zip"
        size = fetch.download(SHIPPING_URL, archive, max_bytes=900_000_000)
        log(f"downloaded {size / 1e6:.0f} MB")
        try:
            names = [info.filename for info in zipfile.ZipFile(archive).infolist()]
        except zipfile.BadZipFile as error:
            raise RefreshError("The shipping density archive is damaged.") from error
        tif = next((name for name in names if name.lower().endswith(".tif")), None)
        if not tif:
            raise RefreshError("The shipping density archive holds no GeoTIFF.")
        grid, transform, crs = reduce_raster(f"/vsizip/{archive}/{tif}")
    busy = int((grid > 0).sum())
    if busy < 1_000_000:
        raise RefreshError(f"Only {busy:,} ocean cells carry traffic; the raster looks incomplete.")
    log(f"{grid.shape[1]:,} × {grid.shape[0]:,} cells, {busy:,} with traffic")
    return {SHIPPING_FILE: write_cog(grid, transform, crs)}
