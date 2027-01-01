"""Where every single thing in a layer is, for layers whose own answer only covers the ground near the view.

From far away these layers are drawn as clusters that split as the view comes closer, so what is seen from space is the
same set of things that is found on the ground. That needs all their positions at once, and nothing else about them:
the details still come with the layer itself, near the view.

A layer that is read city by city (bike shares, bus timetables, vehicles) has one position for each city or operator,
because the vehicles themselves are only known once somebody looks there.
"""

import asyncio
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from itertools import chain
from urllib.parse import quote

from app.services import places
from app.services.feeds import aviation_hazards, gtfs_routes, heritage, more, noncommercial, observations, open_earth, surface, ways
from app.services.feeds.datasets import read_text, table
from app.services.feeds.geo import finite, json_data
from app.services.feeds.http import FeedError

# Positions travel as whole numbers of 1/10,000 degree (11 m), which is a third of the size of decimals.
SCALE = 10_000
METARS = "https://aviationweather.gov/data/cache/metars.cache.csv.gz"
LANDSLIDE_PAGE, LANDSLIDE_PAGES = 2000, 25
DAY = 86400


@dataclass(frozen=True)
class Source:
    load: Callable[..., Awaitable]
    # How long the answer stays good, in seconds.
    fresh: int = DAY
    # What the layer's own answer covers around the view, so that nothing is drawn twice: a distance in km, or a box
    # reaching so many degrees (east, north) each way. None when the two are matched by their position alone.
    km: float | None = None
    box: tuple[float, float] | None = None
    # The zoom from which the layer's own things are big enough to see. The clusters stay until then.
    visible: int = 0


async def _gliders(client):
    return [feature.geometry["coordinates"][::-1] for feature in await aviation_hazards.all_gliders(client)]


async def _transit(_client):
    return [(row["lat"], row["lon"]) for row in surface.transit_catalog()]


async def _metar(client):
    rows = table(await read_text(client, METARS))
    if not rows or "station_id" not in rows[0]:
        raise FeedError("NOAA did not return its list of airport reports.")
    # A station that has just reported twice is still one station.
    return list({row["station_id"]: (row["latitude"], row["longitude"]) for row in rows}.values())


async def _bikeshare(client):
    networks = await client.cached(("citybikes-networks",), DAY,
        lambda: json_data(client, "https://api.citybik.es/v2/networks?fields=id,name,location,company"))
    found = networks.get("networks") if isinstance(networks, dict) else None
    return [(row["location"].get("latitude"), row["location"].get("longitude")) for row in found or [] if row.get("location")]


async def _scooters(client):
    systems = more._gbfs_systems(client)
    if systems is None:
        raise FeedError("The list of shared mobility systems is still being made. Try again in a few minutes.")
    # Only systems that say where their vehicles stand: the layer has nothing to show for the others.
    return [(row["lat"], row["lon"]) for row in systems if "free_bike_status" in row["feeds"] or "vehicle_status" in row["feeds"]]


async def _bus(client):
    boxes = [feed["box"] for feed in await gtfs_routes.catalog(client)]
    return [((south + north) / 2, (west + east) / 2) for west, south, east, north in boxes
            if gtfs_routes.reach_km((west, south, east, north)) <= gtfs_routes.REACH_KM]


async def _tides(client):
    stations = await client.cached(("tide-stations",), DAY, lambda: json_data(client,
        "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json", {"type": "waterlevels"}))
    return [(row.get("lat"), row.get("lng")) for row in stations.get("stations", [])]


async def _ancient(client):
    return [row[:2] for row in await heritage._pleiades(client)]


async def _meteostat(client):
    return [row[:2] for row in await noncommercial._meteostat_list(client)]


async def _climate(client):
    text = await client.cached(("ghcn-stations",), DAY,
        lambda: read_text(client, f"{open_earth.GHCN}/ghcnd-stations.txt", max_bytes=20_000_000))
    return [(line[12:20], line[21:30]) for line in text.splitlines()]


async def _landslides(client):
    """Every report, a page at a time: the service gives at most 2,000 in one answer."""
    async def page(number):
        data = await json_data(client, open_earth.LANDSLIDES, {"where": "1=1", "outFields": "objectid", "outSR": 4326, "geometryPrecision": 5,
            "orderByFields": "objectid", "resultOffset": number * LANDSLIDE_PAGE, "resultRecordCount": LANDSLIDE_PAGE, "f": "geojson"})
        rows = data.get("features") if isinstance(data, dict) else None
        if not isinstance(rows, list):
            raise FeedError("NASA's landslide service did not return GeoJSON.")
        return [(row.get("geometry") or {}).get("coordinates") or [None, None] for row in rows]

    found = []
    for first in range(0, LANDSLIDE_PAGES, 3):
        pages = await asyncio.gather(*(page(number) for number in range(first, first + 3)))
        found += chain.from_iterable(pages)
        if len(pages[-1]) < LANDSLIDE_PAGE:
            break
    return [(row[1], row[0]) for row in found]


def _airport_rows(keep):
    data = ways.airfield_table()
    at = {name: i for i, name in enumerate(data["meta"]["airport_columns"])}
    return [(row[at["lat"]], row[at["lon"]]) for row in data["airports"] if keep(row, at)]


async def _airfields(_client):
    return _airport_rows(lambda row, at: row[at["type"]] not in ("large_airport", "medium_airport"))


async def _runways(_client):
    data = ways.airfield_table()
    with_runway = {row[data["meta"]["runway_columns"].index("airport")] for row in data["runways"]}
    return _airport_rows(lambda row, at: row[at["ident"]] in with_runway)


async def _airports(_client):
    return [(row[3], row[4]) for _, row in places.airports()]


async def _drifters(client):
    query = 'platform_code,time,latitude,longitude&time>=now-3days&orderByMax("platform_code,time")'
    data = await json_data(client, f"{observations.DRIFTERS}.json?{quote(query, safe=',=&')}")
    return [(row[2], row[3]) for row in data["table"]["rows"]]


SOURCES = {
    "gliders": Source(_gliders, 120, km=250),
    "transit": Source(_transit, km=60),
    "metar": Source(_metar, 900, box=(3, 3)),
    "bikeshare": Source(_bikeshare, km=60),
    "scooters": Source(_scooters, km=40),
    "tides": Source(_tides),
    "ancient-places": Source(_ancient),
    "weather-stations": Source(_meteostat),
    "landslides": Source(_landslides),
    "climate-stations": Source(_climate),
    "bus-routes": Source(_bus, km=gtfs_routes.VIEW_KM * 2),
    "airfields": Source(_airfields),
    "runways": Source(_runways, km=160, visible=9),
    "osm-airfields": Source(_airports, km=8),
    "gdp-ocean-drifters": Source(_drifters, 3600, box=(5, 5)),
}


def packed(rows):
    """[lat, lon, lat, lon, ...] in 1/10,000 degree, without what is not a place on Earth."""
    flat = []
    for lat, lon in rows:
        lat, lon = finite(lat), finite(lon)
        if lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180) or (lat == 0 and lon == 0):
            continue
        flat += round(lat * SCALE), round(lon * SCALE)
    return flat


async def positions(client, layer_id):
    """The answer as JSON text, made once for as long as it stays good: some lists have over 100,000 places."""
    source = SOURCES[layer_id]

    async def load():
        try:
            rows = await source.load(client)
        except (KeyError, IndexError, TypeError, AttributeError, ValueError) as error:
            raise FeedError("The source's list of places is not in the form it should be.") from error
        flat = await asyncio.to_thread(packed, rows)
        if not flat and layer_id != "gliders":  # nobody may be gliding; every other list always has something
            raise FeedError("The source's list of places came back empty.")
        return json.dumps({"scale": SCALE, "fresh": source.fresh, "km": source.km, "box": source.box, "visible": source.visible, "at": flat}, separators=(",", ":"))

    # The layer's name comes first in the key, so that Refresh data forgets this answer along with the layer's own.
    return await client.cached((layer_id, "positions"), source.fresh, load)
