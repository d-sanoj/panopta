"""What a density map says at one spot: the number behind the colour, and the cell it belongs to.

A heat map drawn as tiles is only a picture to the globe. A click on one asks here what lies under it.
"""

import asyncio
import json
import math

from app.services import datastore, rasters
from app.services.feeds.http import FeedError
from app.services.refresh.maps import TOP

TRANSITS = "https://coast.noaa.gov/arcgis/rest/services/MarineCadastre/AISVesselTransitCounts2025/MapServer/identify"
EMPTY = {"properties": None, "cell": None}


def _square(lat, lon, size):
    """The box of about `size` metres around a spot."""
    dy = size / 2 / 110570
    dx = dy / max(0.05, math.cos(math.radians(lat)))
    return [round(lon - dx, 6), round(lat - dy, 6), round(lon + dx, 6), round(lat + dy, 6)]


def _found(title, subtitle, cell, **properties):
    return {"properties": {"title": title, "subtitle": subtitle, **properties}, "cell": cell}


async def ship_transits(client, lat, lon):
    params = {"geometry": f"{lon:.5f},{lat:.5f}", "geometryType": "esriGeometryPoint", "sr": 4326, "layers": "all", "tolerance": 1,
              "mapExtent": f"{lon - 0.01:.5f},{lat - 0.01:.5f},{lon + 0.01:.5f},{lat + 0.01:.5f}", "imageDisplay": "200,200,96",
              "returnGeometry": "false", "f": "json"}
    results = json.loads(await client.read(TRANSITS, params, max_bytes=200_000)).get("results")
    if results is None:
        raise FeedError("NOAA's ship traffic map did not answer.")
    text = next((str(row["attributes"].get("Classify.Pixel Value")) for row in results if isinstance(row.get("attributes"), dict)), "")
    count = int(float(text)) if text.replace(".", "", 1).isdigit() else 0
    if not count:
        return EMPTY
    return _found(f"{count:,} ship passages in 2025", "US ship traffic (NOAA AIS), 100 m cell", _square(lat, lon, 100),
                  **{"Ship passages in 2025": count, "Per day": round(count / 365, 1)})


def _shipping_cell(path, lat, lon):
    import rasterio
    from rasterio.windows import Window

    with rasterio.open(path) as source:
        row, column = source.index(lon, lat)
        if not (0 <= row < source.height and 0 <= column < source.width):
            return 0, None
        value = int(source.read(1, window=Window(column, row, 1, 1))[0, 0])
        west, south, east, north = source.window_bounds(Window(column, row, 1, 1))
    return value, [round(west, 6), round(south, 6), round(east, 6), round(north, 6)]


async def shipping_density(client, lat, lon):
    path = datastore.path(rasters.SHIPPING_FILE)
    if not path.is_file():
        raise FeedError("The shipping density map has not been built yet; the data refresh builds it on its first run.")
    value, cell = await asyncio.to_thread(_shipping_cell, path, lat, lon)
    if not value:
        return EMPTY
    # The bytes are on a log scale (refresh/maps.py): back to a count, rounded to what that scale can tell apart.
    count = 10 ** ((value - 1) / 254 * math.log10(1 + TOP)) - 1
    count = max(1, round(count, 1 - int(math.floor(math.log10(max(count, 1))))))
    busy = "One of the busiest lanes" if value >= 185 else "A busy lane" if value >= 130 else "Regular traffic" if value >= 70 else "A few ships"
    return _found(busy, "Shipping traffic density 2015-2021 (World Bank / IMF)", cell,
                  **{"Ship positions reported, about": f"{int(count):,}", "Years": "2015-2021"})


async def worldpop(client, lat, lon):
    cell = json.loads(await client.read(f"{rasters.WORLDPOP_API}/point", {"lon": round(lon, 5), "lat": round(lat, 5), "year": 2020}, max_bytes=100_000))
    people = cell.get("population") if isinstance(cell, dict) else None
    if not people:
        return EMPTY
    return _found(f"About {people:,.0f} people live here" if people >= 1 else "Less than one person lives here", "Population density (WorldPop 2020), 100 m cell",
                  _square(lat, lon, 100), **{"People in this cell": round(people, 1), "Country": cell.get("country")})


async def worldcover(client, lat, lon):
    cover = await rasters.land_cover_at(lat, lon)
    return _found(cover["name"], "Land cover 2021 (ESA WorldCover), 10 m cell", _square(lat, lon, 10)) if cover else EMPTY


READERS = {"ship-transits": ship_transits, "shipping-density": shipping_density, "worldpop": worldpop, "worldcover": worldcover}


async def read(client, layer, lat, lon):
    lat, lon = round(lat, 4), round(lon, 4)
    return await client.cached(("density", layer, lat, lon), 86400, lambda: READERS[layer](client, lat, lon))
