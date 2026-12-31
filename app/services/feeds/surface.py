from datetime import UTC, datetime, timedelta
import json
import math
from urllib.parse import quote

from google.transit import gtfs_realtime_pb2
from google.protobuf.message import DecodeError

from app.services import datastore
from app.services.address_text import latin
from app.services.feeds.geo import collect, finite, json_data, point, shape
from app.services.feeds.http import FeedError


async def singapore(client, *_):
    data = await json_data(client, "https://api.data.gov.sg/v1/transport/traffic-images")
    return collect(point(c["location"]["longitude"], c["location"]["latitude"], f"Singapore traffic camera {c['camera_id']}",
        "LTA road snapshot", photo=c.get("image"), url="https://data.gov.sg/",
        **{"Capture time": c.get("timestamp")}) for item in data["items"] for c in item["cameras"]), "LTA snapshots from data.gov.sg."


async def river_cameras(client, *_):
    rows = await json_data(client, "https://api.waterdata.usgs.gov/nims/v0/cameras")
    cutoff = datetime.now(UTC) - timedelta(days=3)
    features = []
    for row in rows:
        if row.get("hideCam") or not row.get("newestImageDT") or not row.get("smallDir"):
            continue
        try:
            when = datetime.fromisoformat(row["newestImageDT"])
        except ValueError:
            continue
        if when.tzinfo is None or when < cutoff:
            continue
        camera_id = row["camId"]
        features.append(point(row["lng"], row["lat"], row["camName"], "USGS monitoring station still",
            photo=f"{row['smallDir']}{camera_id}_newest.jpg", url=f"https://waterdata.usgs.gov/monitoring-location/{quote(row.get('nwisId') or '')}/" if row.get("nwisId") else "https://www.usgs.gov/tools/hydrologic-imagery-visualization-and-information-system-hivis",
            **{"Capture time": row["newestImageDT"]}))
    return collect(features), "USGS public water-monitoring cameras with an image in the past three days."


async def london_cameras(client, *_):
    rows = await json_data(client, "https://api.tfl.gov.uk/Place/Type/JamCam")
    result = []
    for row in rows:
        attrs = {item.get("key"): item.get("value") for item in row.get("additionalProperties", [])}
        available = attrs.get("available")
        if available == "false":
            continue
        result.append(point(row.get("lon"), row.get("lat"), row.get("commonName"), "TfL JamCam",
            photo=attrs.get("imageUrl"), url="https://tfl.gov.uk/traffic/status/"))
    return collect(result), "Powered by TfL Open Data. Coverage depends on currently available cameras."


async def washington_cameras(client, *_):
    raw = await client.read("https://data.wsdot.wa.gov/travelcenter/Cameras.json")
    data = json.loads(raw.decode("cp1252"))
    rows = []
    for row in data["features"]:
        g, p = row.get("geometry", {}), row["attributes"]
        x, y = finite(g.get("x")), finite(g.get("y"))
        if x is None or y is None or abs(y) > 25_000_000:
            continue
        longitude = math.degrees(x / 6378137)
        latitude = math.degrees(math.atan(math.sinh(y / 6378137)))
        photo = p.get("ImageURL") or p.get("ImageUrl") or p.get("ImageURLFull")
        rows.append(point(longitude, latitude, p.get("CameraTitle"), "WSDOT highway camera",
            photo=photo, url="https://wsdot.com/travel/real-time/cameras"))
    return collect(rows), "Washington State highway camera locations."


async def wildlife(client, lat, lon):
    data = await json_data(client, "https://api.inaturalist.org/v1/observations", {
        "nelat": min(lat + 0.5, 90), "nelng": min(lon + 0.5, 180),
        "swlat": max(lat - 0.5, -90), "swlng": max(lon - 0.5, -180),
        "d1": (datetime.now(UTC) - timedelta(days=7)).date().isoformat(),
        "quality_grade": "research", "taxon_id": 1, "per_page": 100, "order_by": "observed_on",
        "order": "desc", "geo": "true",
    })
    result = []
    for row in data["results"]:
        taxon = row.get("taxon") or {}
        result.append(shape(row.get("geojson"), taxon.get("preferred_common_name") or taxon.get("name"),
            "Research-grade observation", url=row.get("uri"), **{"Observed on": row.get("observed_on")}))
    return collect(result), "Recent publicly georeferenced animal observations near the map center."


async def shipwrecks(client, *_):
    data = await json_data(client, "https://ows.emodnet-humanactivities.eu/wfs", {
        "service": "WFS", "version": "2.0.0", "request": "GetFeature",
        "typeNames": "emodnet:heritageshipwrecks", "outputFormat": "application/json",
        "count": 7500, "propertyName": "the_geom,name,country,sink_yr,least_depth,source_inf,website1",
    })
    return collect(shape(row.get("geometry"), row["properties"].get("name"), row["properties"].get("country"),
        url=row["properties"].get("website1") or "https://emodnet.ec.europa.eu/en/human-activities",
        **{"Year lost": row["properties"].get("sink_yr"), "Least depth (m)": row["properties"].get("least_depth"),
           "Originating source": row["properties"].get("source_inf")})
        for row in data["features"] if "wrecksite" not in str(row["properties"].get("source_inf")).lower()), "EMODnet heritage wreck records in European waters."


async def radio(client, *_):
    data = await json_data(client, "https://de1.api.radio-browser.info/json/stations/search",
        {"has_geo_info": "true", "hidebroken": "true", "limit": 650, "order": "votes", "reverse": "true"})
    return collect(point(row.get("geo_long"), row.get("geo_lat"), row.get("name"), row.get("country"),
        url=row.get("homepage") or "https://www.radio-browser.info/", **{"Stream": row.get("url_resolved"), "Language": row.get("language")})
        for row in data), "Up to 650 popular geolocated stations. Streams are operated by the stations."


async def buoys(client, *_):
    raw = await client.read("https://www.ndbc.noaa.gov/data/latest_obs/latest_obs.txt")
    rows = []
    for line in raw.decode("ascii", "replace").splitlines()[2:]:
        parts = line.split()
        if len(parts) < 18:
            continue
        station, lat, lon = parts[:3]
        rows.append(point(lon, lat, f"Buoy {station}", "NOAA NDBC latest observation",
            url=f"https://www.ndbc.noaa.gov/station_page.php?station={station}",
            **{"Wind (m/s)": finite(parts[9]), "Significant wave height (m)": finite(parts[11]),
               "Air (°C)": finite(parts[17]), "UTC observation": f"{'-'.join(parts[3:6])} {':'.join(parts[6:8])}"}))
    return collect(rows), "Stations and moorings reporting through the NOAA NDBC network."


async def aurora(client, *_):
    data = await json_data(client, "https://services.swpc.noaa.gov/json/ovation_aurora_latest.json")
    coords = data["coordinates"]
    rows = [point((lon + 180) % 360 - 180, lat, "Aurora probability", "NOAA OVATION forecast",
        url="https://www.swpc.noaa.gov/products/aurora-30-minute-forecast",
        **{"Probability (%)": value, "Forecast time": data.get("Forecast Time")})
        for lon, lat, value in coords if value >= 15 and lon % 2 == 0 and lat % 2 == 0]
    return collect(rows), "Forecast probabilities of 15% and above sampled on a two-degree grid."


@datastore.follows("transit-feeds.json")
def transit_catalog():
    return datastore.read_json("transit-feeds.json")


def distance_km(lat_a, lon_a, lat_b, lon_b):
    dlat = math.radians(lat_b - lat_a)
    dlon = math.radians(lon_b - lon_a)
    value = math.sin(dlat / 2)**2 + math.cos(math.radians(lat_a)) * math.cos(math.radians(lat_b)) * math.sin(dlon / 2)**2
    return 12742 * math.asin(min(1, math.sqrt(value)))


# A view this close to where a feed's vehicles run still shows some of them.
TRANSIT_NEAR_KM = 10
TRANSIT_FEEDS = 24       # asked for one view at most: as many as the client has connections
TRANSIT_WAIT = 9         # seconds; a slower feed fills the cache for the next request
TRANSIT_VEHICLES = 5000  # read from one feed at most
TRANSIT_PARKED = 2 * 3600  # a position this much older than its feed is of a vehicle put away
SAME_VEHICLE_KM = 1.5


def transit_distance_km(row, lat, lon):
    """How far a point is from the area a feed serves; 0 inside it. A list without boxes has circles."""
    if not row.get("box"):
        return max(0, distance_km(lat, lon, row["lat"], row["lon"]) - row["radius"])
    south, west, north, east = row["box"]
    return distance_km(lat, lon, min(max(lat, south), north), min(max(lon, west), east))


def transit_sources(lat, lon):
    """The feeds to ask for a view: those that serve it, then its neighbours, the most local ones first."""
    near = sorted(((transit_distance_km(row, lat, lon), row["radius"], row["id"], row) for row in transit_catalog()),
                  key=lambda item: (item[0] > 0, item[1], item[2]))
    return [row for away, *_, row in near if away <= TRANSIT_NEAR_KM][:TRANSIT_FEEDS]


async def transit(client, lat, lon):
    providers = transit_sources(lat, lon)
    if not providers:
        return [], "No registered vehicle-position feed near this view. Try a city listed in the transit catalog.", None, True

    async def fetch_provider(provider):
        async def fresh():
            return await load_transit(client, provider), False

        return await client.cached(("transit-positions", provider["id"]), 25, fresh,
                                   lambda previous: (previous[0], True))

    results, finished = await client.gather_within(TRANSIT_WAIT, [fetch_provider(provider) for provider in providers])
    answered = [(provider["name"], *result) for provider, result in zip(providers, results, strict=True) if result]
    missing = [provider["name"] for provider, result in zip(providers, results, strict=True) if not result]
    if not answered and finished:
        raise FeedError("The nearby transit sources could not be reached.")
    stale = [name for name, _, cached in answered if cached]
    silent = [name for name, rows, _ in answered if rows is None]
    parts = [("Sources", [name for name, rows, _ in answered if rows is not None]), ("Sent an empty answer, so perhaps nothing is running", silent), ("Temporarily unavailable" if finished else "Not answered yet", missing),
             ("Showing cached positions", stale)]
    note = " ".join(f"{label}: {', '.join(dict.fromkeys(names))}." for label, names in parts if names)
    # Feeds still being read are in the cache a moment later, so the browser is told to ask again soon.
    return without_doubles(rows or [] for _, rows, _ in answered), note, None if finished else 5, bool(missing or silent)


def without_doubles(feeds):
    """The vehicles of several feeds in one list. A bus that a city and its region both report is one bus."""
    kept, seen = [], {}
    for rows in feeds:
        own = []
        for row in rows:
            lon, lat = row.geometry["coordinates"][:2]
            vehicle = str(row.properties.get("Vehicle ID") or "").partition(":")[2]
            key = vehicle, row.properties.get("Route")
            if vehicle and any(distance_km(lat, lon, *place) <= SAME_VEHICLE_KM for place in seen.get(key, ())):
                continue
            own.append((key, (lat, lon)))
            kept.append(row)
        # Compared with other feeds only: within one feed a coupled tram may well repeat its number.
        for key, place in own:
            seen.setdefault(key, []).append(place)
    return kept


# What trackers without a fix send: zero, and the zero of the French national grid turned into degrees. Both lie in the sea.
NOT_POSITIONS = (0.0, 0.0), (-5.984, -1.363)


def is_position(position):
    """Whether a GTFS-Realtime position is a place on Earth, not the filler of a tracker that knows none (or NaN)."""
    lat, lon = position.latitude, position.longitude
    return (-90 <= lat <= 90 and -180 <= lon <= 180
            and all(abs(lat - no_lat) > 0.005 or abs(lon - no_lon) > 0.005 for no_lat, no_lon in NOT_POSITIONS))


async def load_transit(client, provider):
    """The vehicles of one feed. None for an answer without anything in it: some operators send that while nothing drives,
    others when their system is down, so it must not count as "no vehicles"."""
    body = await client.read(provider["url"], max_bytes=8_000_000, headers=provider.get("headers"))
    if not body:
        return None
    feed = gtfs_realtime_pb2.FeedMessage()
    try:
        feed.ParseFromString(body)
    except DecodeError as error:
        raise FeedError("Transit source did not return GTFS-Realtime.") from error
    if not feed.IsInitialized():
        raise FeedError("Incomplete GTFS-Realtime feed.")
    # Routes that another layer shows already, such as the main line trains in Entur's feed.
    elsewhere = set(provider.get("without_routes") or ())
    rows = []
    for entity in feed.entity:
        vehicle, coords = entity.vehicle, entity.vehicle.position
        if len(rows) >= TRANSIT_VEHICLES:
            break
        if not vehicle.HasField("position") or not is_position(coords):
            continue
        if vehicle.timestamp and feed.header.timestamp - vehicle.timestamp > TRANSIT_PARKED:
            continue
        route = vehicle.trip.route_id
        if route.split(":")[0] in elsewhere:
            continue
        rows.append(point(coords.longitude, coords.latitude, f"{provider['name']} · {route or 'Vehicle'}", provider["region"],
            url=provider["license_url"], **{"Operator": provider["credit"], "Mode": provider.get("mode"), "Route": route, "Vehicle": vehicle.vehicle.label,
             "Vehicle ID": f"{provider['id']}:{vehicle.vehicle.id or entity.id}" if vehicle.vehicle.id or entity.id else None,
             "Speed (km/h)": round(coords.speed * 3.6, 1) if coords.HasField("speed") and 0 <= coords.speed <= 150 else None,
             "Heading (°)": round(coords.bearing) % 360 if coords.HasField("bearing") and 0 <= coords.bearing <= 360 else None,
             "Position time": datetime.fromtimestamp(vehicle.timestamp, UTC).isoformat() if 0 < vehicle.timestamp < 4_102_444_800 else None}))
    return collect(rows)


async def weather(client, lat, lon, *, field="forecast", model=None):
    params = {"latitude": lat, "longitude": lon}
    if field == "air":
        origin = "https://air-quality-api.open-meteo.com/v1/air-quality"
        params["current"] = "pm2_5,pm10,european_aqi,us_aqi"
    else:
        origin = "https://api.open-meteo.com/v1/forecast"
        params["current"] = "temperature_2m,wind_speed_10m,wind_direction_10m,precipitation,cloud_cover"
        if model:
            params["models"] = model
    data = await json_data(client, origin, params)
    current = data["current"]
    units = data.get("current_units") or {}
    details = {f"{key.replace('_', ' ').title()} ({units.get(key, 'index')})": value
        for key, value in current.items() if key not in {"time", "interval"}}
    title = "Estimated air quality" if field == "air" else "Current modeled weather"
    return collect([point(lon, lat, title, f"{current.get('time', '')} UTC", url="https://open-meteo.com/", **details)]), "Point estimate at the map center. The public service is for eligible noncommercial use."


# A soft pull toward where the person is looking: matches nearby rank first, far ones still come back.
PHOTON_BIAS = {"zoom": 12, "location_bias_scale": 0.3}


async def place_search(client, query, near=None):
    # "default" answers in the place's own language, which words in another script are compared with.
    params = {"q": query, "limit": 6, "lang": "en" if latin(query) else "default"}
    if near:
        params.update(lat=near[0], lon=near[1], **PHOTON_BIAS)
    data = await json_data(client, "https://photon.komoot.io/api/", params)
    features = []
    for row in data["features"]:
        props = row["properties"]
        name, number, street = props.get("name"), props.get("housenumber"), props.get("street")
        subtitle = ", ".join(str(props[key]) for key in ("city", "state", "country") if props.get(key))
        if number and street and props.get("postcode"):
            subtitle = f"{subtitle}, {props['postcode']}"
        if number and street:
            name = f"{number} {street}"
        features.append(shape(row.get("geometry"), name, subtitle, Kind=props.get("type"),
                              Zoom=17 if number and street else None, Source="OpenStreetMap (Photon)",
                              Pin="Exact" if number and street else None,
                              Area=", ".join(dict.fromkeys(str(props[key]) for key in ("locality", "district", "city", "county") if props.get(key))) or None,
                              **{"House number": number, "Street": street, "Country code": props.get("countrycode")}))
    return collect(features)

async def wind_grid(client, lat, lon, *, model):
    cells = [(lat + dy, lon + dx) for dy in (-2, -1, 0, 1, 2) for dx in (-2, -1, 0, 1, 2)
             if abs(lat + dy) < 85 and abs(lon + dx) < 180]
    data = await json_data(client, "https://api.open-meteo.com/v1/forecast", {
        "latitude": ",".join(str(y) for y, _ in cells), "longitude": ",".join(str(x) for _, x in cells),
        "current": "wind_speed_10m,wind_direction_10m", "models": model,
    })
    rows = data if isinstance(data, list) else [data]
    features = []
    for (y, x), row in zip(cells, rows):
        sample = row.get("current") or {}
        speed, direction = finite(sample.get("wind_speed_10m")), finite(sample.get("wind_direction_10m"))
        if speed is None or direction is None:
            continue
        data = {
            "Wind (km/h)": speed, "Wind from (°)": direction, "Model": model,
            "UTC forecast time": sample.get("time"),
        }
        label = f"Wind {speed:.0f} km/h"
        features.append(point(x, y, label, "Modeled wind at 10 m", **data))
        if speed < 0.5:
            continue
        # Weather bearings describe where wind comes from; arrows point downwind.
        bearing = math.radians((direction + 180) % 360)
        length = min(0.32, max(0.08, speed / 160))
        dx = math.sin(bearing) / max(0.14, math.cos(math.radians(y)))
        dy = math.cos(bearing)
        tip = (x + dx * length, y + dy * length)
        wings = [
            (tip[0] - dx * length * 0.33 + side * math.cos(bearing) * length * 0.19,
             tip[1] - dy * length * 0.33 - side * math.sin(bearing) * length * 0.19)
            for side in (-1, 1)
        ]
        if abs(tip[0]) <= 180 and all(abs(wing[0]) <= 180 for wing in wings):
            features.append(shape({"type": "MultiLineString", "coordinates": [[(x, y), tip], [wings[0], tip, wings[1]]]},
                label, "Modeled wind at 10 m", **data))
    return collect(features), "Modeled wind vectors on a one-degree regional grid; arrows point downwind."
