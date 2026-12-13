"""Build Panopta's keyless water mask from Natural Earth's 1:10m ocean and lakes.

Run with: uv run --with pyshp python scripts/build_water_mask.py
"""

import gzip
from io import BytesIO
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZipFile

import numpy as np
import shapefile
from rasterio.features import bounds, rasterize
from rasterio.transform import from_bounds

WIDTH, HEIGHT = 32768, 16384
OUTPUT = Path(__file__).resolve().parents[1] / "app/views/static/earth/data/water-mask.bin.gz"


def shapes(name):
    url = f"https://naturalearth.s3.amazonaws.com/10m_physical/ne_10m_{name}.zip"
    with urlopen(url, timeout=45) as response:
        archive = ZipFile(BytesIO(response.read()))
    with archive, shapefile.Reader(shp=BytesIO(archive.read(f"ne_10m_{name}.shp"))) as source:
        return [shape.__geo_interface__ for shape in source.shapes()]


def main():
    polygons = shapes("ocean") + shapes("lakes")
    features = [(bounds(shape), shape) for shape in polygons]
    # Store only the columns where each row switches between land and water. The offsets
    # allow random access to any row without decoding a full-size texture.
    offsets = [0]
    columns = []
    count = 0
    for start in range(0, HEIGHT, 256):
        end = min(start + 256, HEIGHT)
        north, south = 90 - 180 * start / HEIGHT, 90 - 180 * end / HEIGHT
        strip = rasterize([shape for (_, low, _, high), shape in features if low <= north and high >= south],
                          out_shape=(end - start, WIDTH), dtype="uint8",
                          transform=from_bounds(-180, south, 180, north, WIDTH, end - start))
        for row in strip:
            transitions = np.flatnonzero(np.diff(row, prepend=np.uint8(0))).astype("<u2")
            columns.append(transitions.tobytes())
            count += len(transitions)
            offsets.append(count)
    with gzip.GzipFile(OUTPUT, "wb", compresslevel=9, mtime=0) as out:
        out.write(np.array([WIDTH, HEIGHT, *offsets], dtype="<u4").tobytes())
        out.writelines(columns)
    print(f"{OUTPUT.name}: {OUTPUT.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
