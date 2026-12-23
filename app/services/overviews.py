"""Where a layer's data is, for the far view.

Many layers can only be read near the ground: a source answers for one town at a time, or has too much to
send for a whole country. From space such a layer used to draw nothing at all, which looks broken and tells
nobody where to go. An overview is what the globe shows instead: a few named places the layer covers, and the
outline of the area when it covers only part of the world. Picking a place flies there, where the layer itself
loads.

The places are the source's own wherever it publishes a list (stations, bike-share cities, harbours). A source
that covers everywhere gets the best-known cities, so there is always somewhere to start.
"""

import asyncio
import json
import logging
from functools import lru_cache
from urllib.parse import quote

import numpy as np

from app.core.config import DATA_DIR
from app.services import geography, places
from app.services.feeds import gtfs_routes, heritage, more, noncommercial, observations, open_earth, surface, ways
from app.services.feeds.datasets import read_text
from app.services.feeds.geo import finite, json_data
from app.services.feeds.http import FeedError

log = logging.getLogger(__name__)

MOST_SPOTS = 150
# How long a far view waits for a source's own list before it shows well-known cities instead.
PATIENCE = 6

US, UK = "United States", "England and Wales"
# Layers that cover only part of the world, by the name of that part.
AREAS = {
    "drone-airspace": US, "ndw-speeds": "Netherlands", "river-gauges": US, "tides": US, "uk-crime": UK, "wind-turbines": US,
    "us-rail-network": US, "us-airspace": US, "canada-river-gauges": "Canada", "river-forecasts": US, "water-quality-samples": US,
    "aquatic-invasive-reports": US, "us-protected-forest-areas": US, "library-epa-toxic-release-facilities": US,
    "library-epc-england-wales": UK, "library-fema-usa-structures": US, "library-ntad-national-bridges": US,
}
CODES = {US: "US", UK: "GB", "Netherlands": "NL", "Canada": "CA"}
# The police and energy-certificate records leave out Scotland, so nobody should be sent there for them.
NOT_SCOTLAND = {"uk-crime", "library-epc-england-wales"}
# Its population in the city list is far too high, which would make this district of Oldham one of Britain's largest cities.
MISTAKEN = {"Coppice"}

# Somewhere to start for a layer that covers the whole world, on every continent.
WORLD_CITIES = [
    ("London, United Kingdom", 51.507, -0.128), ("Paris, France", 48.857, 2.352), ("Berlin, Germany", 52.520, 13.405),
    ("Madrid, Spain", 40.417, -3.703), ("Rome, Italy", 41.893, 12.483), ("Stockholm, Sweden", 59.329, 18.069),
    ("Warsaw, Poland", 52.230, 21.012), ("Athens, Greece", 37.984, 23.728), ("Istanbul, Türkiye", 41.010, 28.970),
    ("Moscow, Russia", 55.756, 37.617), ("Reykjavík, Iceland", 64.147, -21.943), ("Cairo, Egypt", 30.044, 31.236),
    ("Casablanca, Morocco", 33.589, -7.604), ("Lagos, Nigeria", 6.455, 3.384), ("Nairobi, Kenya", -1.286, 36.817),
    ("Addis Ababa, Ethiopia", 9.022, 38.747), ("Johannesburg, South Africa", -26.204, 28.047), ("Cape Town, South Africa", -33.925, 18.424),
    ("Dubai, United Arab Emirates", 25.205, 55.271), ("Riyadh, Saudi Arabia", 24.713, 46.675), ("Tehran, Iran", 35.689, 51.389),
    ("Karachi, Pakistan", 24.861, 67.010), ("Delhi, India", 28.614, 77.209), ("Mumbai, India", 19.076, 72.878),
    ("Hyderabad, India", 17.385, 78.487), ("Dhaka, Bangladesh", 23.810, 90.412), ("Bangkok, Thailand", 13.756, 100.502),
    ("Singapore", 1.290, 103.852), ("Jakarta, Indonesia", -6.175, 106.827), ("Manila, Philippines", 14.600, 120.984),
    ("Hong Kong, China", 22.320, 114.170), ("Shanghai, China", 31.230, 121.474), ("Beijing, China", 39.904, 116.407),
    ("Seoul, South Korea", 37.567, 126.978), ("Tokyo, Japan", 35.690, 139.692), ("Sydney, Australia", -33.869, 151.209),
    ("Perth, Australia", -31.952, 115.861), ("Auckland, New Zealand", -36.849, 174.763), ("New York, United States", 40.713, -74.006),
    ("Miami, United States", 25.762, -80.192), ("Chicago, United States", 41.878, -87.630), ("Houston, United States", 29.760, -95.370),
    ("Denver, United States", 39.739, -104.990), ("Los Angeles, United States", 34.052, -118.244), ("Seattle, United States", 47.606, -122.332),
    ("Toronto, Canada", 43.653, -79.383), ("Vancouver, Canada", 49.283, -123.121), ("Honolulu, United States", 21.307, -157.858),
    ("Mexico City, Mexico", 19.433, -99.133), ("Bogotá, Colombia", 4.711, -74.072), ("Lima, Peru", -12.046, -77.043),
    ("São Paulo, Brazil", -23.551, -46.633), ("Rio de Janeiro, Brazil", -22.907, -43.173), ("Buenos Aires, Argentina", -34.604, -58.382),
    ("Santiago, Chile", -33.449, -70.669),
]
HARBOURS = [
    ("Rotterdam, Netherlands", 51.95, 4.10), ("Hamburg, Germany", 53.54, 9.93), ("Gothenburg, Sweden", 57.69, 11.85),
    ("Dover, United Kingdom", 51.12, 1.33), ("Brest, France", 48.37, -4.48), ("Gibraltar", 36.13, -5.37),
    ("Marseille, France", 43.33, 5.33), ("Venice, Italy", 45.42, 12.38), ("Piraeus, Greece", 37.94, 23.62),
    ("Istanbul, Türkiye", 41.02, 28.98), ("Kiel, Germany", 54.36, 10.16), ("Bergen, Norway", 60.40, 5.30),
    ("New York, United States", 40.64, -74.05), ("San Francisco, United States", 37.81, -122.44),
    ("Miami, United States", 25.76, -80.14), ("Vancouver, Canada", 49.30, -123.13), ("Panama Canal, Panama", 8.93, -79.56),
    ("Rio de Janeiro, Brazil", -22.91, -43.15), ("Cape Town, South Africa", -33.90, 18.43), ("Dubai, United Arab Emirates", 25.27, 55.27),
    ("Mumbai, India", 18.93, 72.86), ("Singapore", 1.25, 103.82), ("Hong Kong, China", 22.30, 114.15),
    ("Tokyo, Japan", 35.60, 139.80), ("Sydney, Australia", -33.85, 151.24), ("Auckland, New Zealand", -36.83, 174.80),
]
SKI_AREAS = [
    ("Chamonix, France", 45.95, 6.87), ("Val d'Isère, France", 45.45, 6.98), ("Zermatt, Switzerland", 45.99, 7.74),
    ("Davos, Switzerland", 46.81, 9.83), ("St. Anton, Austria", 47.13, 10.26), ("Kitzbühel, Austria", 47.43, 12.38),
    ("Cortina d'Ampezzo, Italy", 46.54, 12.13), ("Garmisch-Partenkirchen, Germany", 47.47, 11.06),
    ("Grandvalira, Andorra", 42.55, 1.70), ("Sierra Nevada, Spain", 37.09, -3.39), ("Åre, Sweden", 63.42, 13.07),
    ("Trysil, Norway", 61.30, 12.20), ("Levi, Finland", 67.80, 24.80), ("Zakopane, Poland", 49.27, 19.97),
    ("Bansko, Bulgaria", 41.80, 23.46), ("Aspen, United States", 39.18, -106.82), ("Vail, United States", 39.62, -106.37),
    ("Park City, United States", 40.64, -111.51), ("Mammoth, United States", 37.64, -119.02), ("Whistler, Canada", 50.09, -122.95),
    ("Banff, Canada", 51.12, -115.76), ("Portillo, Chile", -32.84, -70.13), ("Bariloche, Argentina", -41.16, -71.44),
    ("Niseko, Japan", 42.85, 140.68), ("Hakuba, Japan", 36.70, 137.83), ("Pyeongchang, South Korea", 37.65, 128.68),
    ("Queenstown, New Zealand", -45.03, 168.66), ("Thredbo, Australia", -36.50, 148.30),
]
FORESTS = [
    ("White Mountains, New Hampshire", 44.17, -71.38), ("Green Mountains, Vermont", 43.95, -72.95), ("Pisgah, North Carolina", 35.40, -82.78),
    ("Ocala, Florida", 29.17, -81.75), ("Boundary Waters, Minnesota", 48.00, -91.40), ("Ozark Mountains, Arkansas", 35.75, -93.40),
    ("Black Hills, South Dakota", 43.93, -103.70), ("Rocky Mountains, Colorado", 39.10, -106.40), ("Gila, New Mexico", 33.25, -108.30),
    ("Bob Marshall, Montana", 47.60, -113.20), ("Sawtooth Mountains, Idaho", 43.95, -114.95), ("Uinta Mountains, Utah", 40.75, -110.70),
    ("Sierra Nevada, California", 37.40, -118.90), ("Mount Hood, Oregon", 45.37, -121.70), ("North Cascades, Washington", 48.60, -120.90),
    ("Tongass, Alaska", 57.00, -133.50),
]
SEAS = [
    ("North Atlantic", 45, -35), ("Mid Atlantic", 25, -45), ("Equatorial Atlantic", 2, -25), ("South Atlantic", -28, -15), ("Gulf of Mexico", 25, -90),
    ("Caribbean Sea", 15, -75), ("Mediterranean Sea", 35, 18), ("Norwegian Sea", 67, 3), ("Arabian Sea", 13, 63), ("Bay of Bengal", 12, 88),
    ("Indian Ocean", -20, 78), ("Philippine Sea", 18, 133), ("North Pacific", 42, -170), ("Pacific near Hawaii", 21, -158),
    ("Equatorial Pacific", 0, -130), ("South Pacific", -30, -120), ("Coral Sea", -16, 153), ("Tasman Sea", -38, 160), ("Southern Ocean", -56, 20),
]


def spot(name, lat, lon, count=1, value=None):
    row = {"name": str(name)[:80], "lat": round(float(lat), 4), "lon": round(float(lon), 4), "count": count}
    if value:
        row["value"] = value
    return row


def _named(rows):
    return [spot(name, lat, lon) for name, lat, lon in rows]


@lru_cache(maxsize=1)
def _city_table():
    rows = [row for _, row in places.cities() if row[0] not in MISTAKEN]
    return rows, np.array([[row[1], row[2], row[3] or 0] for row in rows], dtype=float)


def familiar(lat, lon, reach_km=160):
    """A name people know for a spot: the largest city around it, else the country, else None at sea."""
    rows, table = _city_table()
    north = (table[:, 0] - lat) * 111.32
    east = ((table[:, 1] - lon + 180) % 360 - 180) * 111.32 * np.cos(np.radians(lat))
    size = np.where(np.hypot(north, east) <= reach_km, table[:, 2], -1)
    best = int(size.argmax())
    names = country_names()
    if size[best] >= 0:
        name, country = _title(rows[best][0]), names.get(rows[best][4])
        return f"{name}, {country}" if country and country != name else name
    return geography.countries_of([lon], [lat])[0]


def grouped(rows, cell=9.0, most=MOST_SPOTS, own_names=False):
    """One spot for every `cell` degrees that hold something: the heaviest thing there, and how many it stands for.
    `rows` is (name, lat, lon, weight). A spot is called after the best-known city near it, since few people could
    place "Donna Nook" on a map; `own_names` keeps the source's names."""
    cells = {}
    for name, lat, lon, weight in rows:
        lat, lon = finite(lat), finite(lon)
        if not name or lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180) or (lat == 0 and lon == 0):
            continue
        key = (int((lat + 90) // cell), int((lon + 180) // cell))
        held = cells.get(key)
        if held is None:
            cells[key] = [weight, name, lat, lon, 1]
        else:
            held[4] += 1
            if weight > held[0]:
                held[:4] = weight, name, lat, lon
    spots = {}
    for _, name, lat, lon, count in sorted(cells.values(), key=lambda row: -row[4])[:most]:
        name = (None if own_names else familiar(lat, lon)) or name
        if name in spots:
            spots[name]["count"] += count  # two cells beside one city are one mark
        else:
            spots[name] = spot(name, lat, lon, count)
    return list(spots.values())


@lru_cache(maxsize=1)
def country_names():
    # The first name of each country is the English one.
    payload = json.loads((DATA_DIR / "places" / "countries.json").read_text(encoding="utf-8"))
    return {code: names[0] for code, names in payload["rows"].items() if names}


def _title(name):
    """A city's everyday name: the list says "Metropolis of Lyon" and "Madrid city"."""
    return name.removeprefix("Metropolis of ").removesuffix(" city")


def cities(country, most=22, apart_km=260, keep=None):
    """A country's largest cities, spread out so no part of it is crowded: (name, lat, lon)."""
    label = country_names().get(country)
    chosen = []
    for _, (name, lat, lon, _population, code, *_rest) in places.cities():
        if name in MISTAKEN or code != country or (keep and not keep(lat, lon)):
            continue
        if any(surface.distance_km(lat, lon, other[1], other[2]) < apart_km for other in chosen):
            continue
        chosen.append((f"{_title(name)}, {label}" if label else _title(name), lat, lon))
        if len(chosen) >= most:
            break
    return chosen


# --- What a source's own list says ------------------------------------------------------------------

async def _transit(client):
    return grouped(((row["region"], row["lat"], row["lon"], 1) for row in surface.transit_catalog()), cell=2.5, own_names=True)


async def _bikeshare(client):
    networks = await client.cached(("citybikes-networks",), 86400,
        lambda: json_data(client, "https://api.citybik.es/v2/networks?fields=id,name,location,company"))
    return grouped(((row["location"].get("city"), row["location"].get("latitude"), row["location"].get("longitude"), 1)
                    for row in networks.get("networks", []) if row.get("location")), cell=6)


async def _scooters(client):
    systems = more._gbfs_systems(client)  # None while the index is being built for the first time
    return grouped(((row.get("location") or row.get("name"), row["lat"], row["lon"], 1) for row in systems or []), cell=6)


async def _bus(client):
    feeds = await gtfs_routes.catalog(client)
    return grouped(((feed["provider"], (feed["box"][1] + feed["box"][3]) / 2, (feed["box"][0] + feed["box"][2]) / 2, -gtfs_routes.reach_km(feed["box"]))
                    for feed in feeds if gtfs_routes.reach_km(feed["box"]) <= gtfs_routes.REACH_KM), cell=6)


async def _tides(client):
    stations = await client.cached(("tide-stations",), 86400, lambda: json_data(client,
        "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json", {"type": "waterlevels"}))
    return grouped(((row.get("name"), row.get("lat"), row.get("lng"), 1) for row in stations.get("stations", [])), cell=4)


async def _meteostat(client):
    stations = await noncommercial._meteostat_list(client)
    return grouped((name, lat, lon, 1) for lat, lon, _id, name, *_rest in stations)


async def _climate(client):
    text = await client.cached(("ghcn-stations",), 86400,
        lambda: read_text(client, f"{open_earth.GHCN}/ghcnd-stations.txt", max_bytes=20_000_000))
    return await asyncio.to_thread(lambda: grouped((line[41:71].strip().title(), line[12:20], line[21:30], 1) for line in text.splitlines()))


async def _ancient(client):
    return grouped(((row[2], row[0], row[1], len(row[4] or "")) for row in await heritage._pleiades(client)), cell=4)


async def _airfields(client):
    table = ways.airfield_table()
    at = {name: i for i, name in enumerate(table["meta"]["airport_columns"])}
    return grouped((row[at["name"]], row[at["lat"]], row[at["lon"]], row[at["runways"]] or 0) for row in table["airports"]
                   if row[at["type"]] not in ("large_airport", "medium_airport", "closed"))


async def _airports(client):
    sizes = {"large": 2, "medium": 1}
    return grouped((row[2], row[3], row[4], sizes.get(str(row[5]).split("_")[0], 0)) for _, row in places.airports())


async def _landslides(client):
    data = await json_data(client, open_earth.LANDSLIDES, {"where": "1=1", "outFields": open_earth.LANDSLIDE_FIELDS, "outSR": 4326,
        "orderByFields": "event_date DESC", "resultRecordCount": 2000, "f": "geojson"})
    return grouped(((row.properties["title"], row.geometry["coordinates"][1], row.geometry["coordinates"][0], -order)
                    for order, row in enumerate(open_earth.landslide_features(data))), cell=7)


async def _readings(client, origin, fields, say, rows, **more_params):
    """A live reading for each named place, in one request."""
    data = await json_data(client, origin, {"latitude": ",".join(str(row[1]) for row in rows), "longitude": ",".join(str(row[2]) for row in rows),
                                            "current": fields, "timezone": "UTC", **more_params})
    answers = data if isinstance(data, list) else [data]
    found = []
    for (name, lat, lon), answer in zip(rows, answers, strict=False):
        value = finite((answer.get("current") or {}).get(fields)) if isinstance(answer, dict) else None
        found.append(spot(name, lat, lon, value=None if value is None else say(value)))
    return found


FORECAST = "https://api.open-meteo.com/v1/forecast"


async def _temperature(client):
    return await _readings(client, FORECAST, "temperature_2m", lambda v: f"{v:.0f} °C", WORLD_CITIES)


async def _air(client):
    return await _readings(client, "https://air-quality-api.open-meteo.com/v1/air-quality", "us_aqi", lambda v: f"AQI {v:.0f}", WORLD_CITIES)


def _wind(model):
    async def load(client):
        return await _readings(client, FORECAST, "wind_speed_10m", lambda v: f"{v:.0f} km/h", WORLD_CITIES, models=model)
    return load


async def _waves(client):
    return await _readings(client, "https://marine-api.open-meteo.com/v1/marine", "wave_height", lambda v: f"{v:.1f} m", SEAS)


async def _countries(client):
    largest = sorted(geography.countries_at(), key=lambda row: -row[4])[:90]
    return [spot(name, lat, lon) for name, _other, lat, lon, _size in largest if lat > -60]


async def _drifters(client):
    query = 'platform_code,time,latitude,longitude&time>=now-2days&orderByMax("platform_code,time")'
    data = await json_data(client, f"{observations.DRIFTERS}.json?{quote(query, safe=',=&')}")
    return grouped(((f"Drifter {row[0]}", row[2], row[3], 1) for row in data["table"]["rows"]), cell=8, own_names=True)


def _fixed(rows):
    async def load(client):
        return _named(rows)
    return load


OWN = {
    "transit": _transit, "bikeshare": _bikeshare, "scooters": _scooters, "bus-routes": _bus, "tides": _tides,
    "weather-stations": _meteostat, "climate-stations": _climate, "ancient-places": _ancient, "airfields": _airfields,
    "runways": _airports, "metar": _airports, "osm-airfields": _airports, "landslides": _landslides, "weather": _temperature,
    "air-quality": _air, "gfs-wind": _wind("gfs_seamless"), "ecmwf-wind": _wind("ecmwf_ifs025"), "marine-forecast": _waves,
    "official-boundaries": _countries, "gdp-ocean-drifters": _drifters, "commons-ships": _fixed(HARBOURS), "sea-marks": _fixed(HARBOURS),
    "ski-pistes": _fixed(SKI_AREAS), "us-protected-forest-areas": _fixed(FORESTS),
}
# Shown when a sea source does not answer: cities would be the wrong place to look.
AT_SEA = {"marine-forecast", "gdp-ocean-drifters"}
# These change through the day; the rest are lists that hardly move.
LIVE = {"weather", "air-quality", "gfs-wind", "ecmwf-wind", "marine-forecast"}


def well_known(layer_id):
    """Places to start from when a source has no list of its own, or it did not answer."""
    if layer_id in AT_SEA:
        return _named(SEAS)
    country = CODES.get(AREAS.get(layer_id))
    keep = (lambda lat, lon: lat < 55 and lon > -6) if layer_id in NOT_SCOTLAND else None
    return _named(cities(country, apart_km=60 if country in ("NL", "GB") else 260, keep=keep) if country else WORLD_CITIES)


def outline(ring, detail=260):
    """A border with only the points that shape it at this size, so a straight line stays straight and a corner a corner."""
    points = [tuple(point) for point in ring.tolist()]
    if len(points) < 5:
        return [*map(list, points), list(points[0])]
    west, east = min(p[0] for p in points), max(p[0] for p in points)
    south, north = min(p[1] for p in points), max(p[1] for p in points)
    tolerance = max(east - west, north - south) / detail
    # The method needs a line with two ends: the ring is cut at its first point and the one farthest from it.
    far = max(range(len(points)), key=lambda i: (points[i][0] - points[0][0]) ** 2 + (points[i][1] - points[0][1]) ** 2)
    line = gtfs_routes.simplify(points[:far + 1], tolerance)[:-1] + gtfs_routes.simplify([*points[far:], points[0]], tolerance)
    return [[round(x, 3), round(y, 3)] for x, y in line]


def borders(area, within=None, most=40):
    """The largest parts of an area, as lines. `within` leaves out what the layer does not cover (France's islands overseas)."""
    parts = []
    for polygon, (west, south, east, north) in zip(area.parts, area.boxes, strict=True):
        if within and not (west < within[2] and east > within[0] and south < within[3] and north > within[1]):
            continue
        parts.append(((east - west) * (north - south), polygon[0]))
    parts.sort(key=lambda part: -part[0])
    # A speck beside the mainland would be a dot of outline.
    return [outline(ring) for size, ring in parts[:most] if size > parts[0][0] / 700]


def area_of(layer):
    """The part of the world a layer covers: its name, its box and lines to draw, or None when that is everywhere."""
    name = layer.place or AREAS.get(layer.id)
    if not name:
        return None
    found = [area for part in name.split(" and ") if (area := geography.find(part)[0])]
    if found:
        lines = [line for area in found for line in borders(area, layer.bbox)]
        # The box of the pictures says where to fly; a country's own box would take in islands an ocean away.
        boxes = [area.bbox for area in found]
        own = [min(box[0] for box in boxes), min(box[1] for box in boxes), max(box[2] for box in boxes), max(box[3] for box in boxes)]
        return {"name": name, "bbox": list(layer.bbox or own), "lines": lines}
    if not layer.bbox:
        return None
    west, south, east, north = layer.bbox
    return {"name": name, "bbox": list(layer.bbox), "lines": [[[west, south], [east, south], [east, north], [west, north], [west, south]]]}


def needs_spots(layer):
    return layer.far_empty or (layer.mode == "data" and layer.local and layer.min_zoom > 0)


async def overview(client, layer):
    """{area, spots, own}: `own` says whether the places come from the source itself."""
    area = await asyncio.to_thread(area_of, layer)
    if not needs_spots(layer):
        return {"area": area, "spots": [], "own": False}
    loader = OWN.get(layer.id)
    if loader:
        work = asyncio.ensure_future(client.cached(("overview", layer.id), 3600 if layer.id in LIVE else 86400, lambda: loader(client)))
        try:
            # A long list may still be on its way; it goes on loading and is there the next time.
            spots = await asyncio.wait_for(asyncio.shield(work), PATIENCE)
            if spots:
                return {"area": area, "spots": spots, "own": True}
        except (FeedError, TimeoutError) as error:
            work.add_done_callback(lambda task: task.cancelled() or task.exception())
            log.info("The far view of %s uses well-known places: %s", layer.id, error or "its list is still loading")
    return {"area": area, "spots": await asyncio.to_thread(well_known, layer.id), "own": False}
