"""Build the bundled demo scene data pack from Panopta's own keyless sources.

The pack covers the first week of the 2024 Noto Peninsula earthquake sequence (Japan): every
event in the USGS catalogue (U.S. public domain) as GeoJSON, plus a heat map of where the
shaking clustered, drawn here from those same events as a PNG. Run it to refresh the files:

    uv run python scripts/build_demo_pack.py
"""

import hashlib
import json
import math
import struct
import sys
import zlib
from pathlib import Path

import httpx

OUT = Path(__file__).resolve().parents[1] / "app" / "data" / "packs" / "noto-2024"
BOUNDS = [135.6, 36.4, 138.4, 38.2]  # west, south, east, north
QUERY = {"format": "geojson", "starttime": "2024-01-01", "endtime": "2024-01-08", "minmagnitude": 2.5,
         "minlongitude": BOUNDS[0], "maxlongitude": BOUNDS[2], "minlatitude": BOUNDS[1], "maxlatitude": BOUNDS[3],
         "orderby": "time-asc"}
SIZE = 512


def quakes():
    response = httpx.get("https://earthquake.usgs.gov/fdsnws/event/1/query", params=QUERY, timeout=60,
                         headers={"User-Agent": "Panopta pack builder"})
    response.raise_for_status()
    features = []
    for row in response.json()["features"]:
        p = row["properties"]
        lon, lat, depth = row["geometry"]["coordinates"]
        features.append({"type": "Feature", "id": row["id"],
                         "geometry": {"type": "Point", "coordinates": [round(lon, 4), round(lat, 4)]},
                         "properties": {"title": p["title"], "Magnitude": p["mag"], "Depth (km)": round(depth, 1),
                                        "Time (UTC)": p["time"], "url": p["url"]}})
    if not features:
        sys.exit("USGS returned no events; try again later.")
    return {"type": "FeatureCollection", "features": features}


def png(width, height, rgba):
    """A minimal RGBA PNG writer, so the build needs no imaging library."""
    rows = b"".join(b"\x00" + bytes(rgba[y * width * 4:(y + 1) * width * 4]) for y in range(height))
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))  # noqa: E731
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))


def heat(collection):
    """Energy-weighted kernel density of the events, as a translucent warm ramp."""
    west, south, east, north = BOUNDS
    grid = [0.0] * (SIZE * SIZE)
    radius = 14
    for feature in collection["features"]:
        lon, lat = feature["geometry"]["coordinates"]
        weight = 10 ** (0.5 * (feature["properties"]["Magnitude"] or 0))
        cx = (lon - west) / (east - west) * SIZE
        cy = (north - lat) / (north - south) * SIZE
        for y in range(max(0, int(cy) - radius * 3), min(SIZE, int(cy) + radius * 3)):
            for x in range(max(0, int(cx) - radius * 3), min(SIZE, int(cx) + radius * 3)):
                d2 = (x - cx) ** 2 + (y - cy) ** 2
                grid[y * SIZE + x] += weight * math.exp(-d2 / (2 * radius * radius))
    top = max(grid) or 1
    ramp = [(255, 237, 160), (254, 178, 76), (240, 59, 32), (189, 0, 38)]
    rgba = bytearray(SIZE * SIZE * 4)
    for i, value in enumerate(grid):
        t = math.sqrt(value / top)
        if t < 0.04:
            continue
        k = min(len(ramp) - 2, int(t * (len(ramp) - 1)))
        f = t * (len(ramp) - 1) - k
        colour = [round(a + (b - a) * f) for a, b in zip(ramp[k], ramp[k + 1])]
        rgba[i * 4:i * 4 + 4] = bytes([*colour, round(60 + 160 * t)])
    return png(SIZE, SIZE, rgba)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    collection = quakes()
    files = {"quakes.geojson": json.dumps(collection, separators=(",", ":")).encode(), "shaking.png": heat(collection)}
    for name, data in files.items():
        (OUT / name).write_bytes(data)
    digest = {name: {"byteLength": len(data), "sha256": hashlib.sha256(data).hexdigest()} for name, data in files.items()}
    largest = max(collection["features"], key=lambda f: f["properties"]["Magnitude"] or 0)
    lon, lat = largest["geometry"]["coordinates"]
    credit = {"text": "U.S. Geological Survey earthquake catalogue", "license": "U.S. public domain",
              "url": "https://earthquake.usgs.gov/earthquakes/search/"}
    manifest = {
        "version": 1, "id": "noto-2024",
        "title": "Noto Peninsula earthquakes, first week of January 2024",
        "summary": f"{len(collection['features'])} earthquakes of magnitude 2.5 and above recorded by USGS "
                   f"from 1 to 7 January 2024, led by the {largest['properties']['title']}.",
        "anchors": [{"id": "mainshock", "label": largest["properties"]["title"], "lon": lon, "lat": lat, "height": 0}],
        "packs": [
            {"id": "noto-quakes", "version": 1, "format": "geojson", "title": "Earthquakes",
             "source": {"adapter": "bundled", "pack": "noto-2024", "path": "quakes.geojson", **digest["quakes.geojson"]},
             "attribution": credit, "placement": {"altitudeReference": "ground"}},
            {"id": "noto-shaking", "version": 1, "format": "image", "title": "Where the shaking clustered",
             "source": {"adapter": "bundled", "pack": "noto-2024", "path": "shaking.png", **digest["shaking.png"]},
             "attribution": {**credit, "text": "Panopta heat map of the USGS earthquake catalogue"},
             "placement": {"bounds": BOUNDS, "altitudeReference": "ground"}},
        ],
        "shots": [
            {"lon": 136.9, "lat": 35.2, "height": 420000, "heading": 5, "pitch": -45, "roll": 0, "duration": 4, "hold": 2,
             "packIds": ["noto-shaking"]},
            {"lon": lon, "lat": lat - 0.9, "height": 90000, "heading": 0, "pitch": -50, "roll": 0, "duration": 5, "hold": 3,
             "packIds": ["noto-shaking", "noto-quakes"]},
            {"lon": lon, "lat": lat - 0.25, "height": 30000, "heading": 0, "pitch": -55, "roll": 0, "duration": 4, "hold": 3,
             "packIds": ["noto-quakes"]},
        ],
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"{len(collection['features'])} events; files in {OUT.relative_to(Path.cwd()) if OUT.is_relative_to(Path.cwd()) else OUT}")


if __name__ == "__main__":
    main()
