"""Keyless layers: military and emergency aircraft, GNSS
interference, active fires, launches, rail, bikeshare, conflict events, cyclone forecasts,
infrastructure, OpenStreetMap queries, camera packs and an optional local SDR receiver."""

import csv
import gzip
import io
import ipaddress
import json
import math
import os
import zipfile
from asyncio import gather
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit
from xml.etree import ElementTree

import h3
import httpx

from app.services import datastore
from app.services.feeds.geo import collect, finite, json_data, point, reported_at, safe_link, shape
from app.services.feeds.http import FeedError

# Aircraft --------------------------------------------------------------------------------

EMERGENCY_CODES = {"7500": "Unlawful interference", "7600": "Radio failure", "7700": "General emergency"}


def aircraft_point(row, subtitle, **extra):
    address = str(row.get("hex") or "").strip().lower().lstrip("~")
    if len(address) != 6:
        return None
    call_sign = str(row.get("flight") or "").strip()
    altitude = row.get("alt_baro")
    return point(
        row.get("lon"), row.get("lat"), call_sign or row.get("r") or address.upper(),
        subtitle,
        **{
            "ICAO address": address,
            "Call sign": call_sign or None,
            "Registration": row.get("r"),
            "Type": row.get("t"),
            "Category": row.get("category"),
            "Description": row.get("desc"),
            "Barometric altitude (ft)": altitude,
            "Ground speed (kt)": row.get("gs"),
            "Track (°)": row.get("track"),
            "Vertical rate (ft/min)": row.get("baro_rate", row.get("geom_rate")),
            "Squawk": row.get("squawk"),
            "Seconds since position": row.get("seen_pos"),
            "_at": reported_at(row),
            **extra,
        },
    )


async def military(client, *_):
    payload = await json_data(client, "https://api.adsb.lol/v2/mil")
    rows = payload.get("ac")
    if not isinstance(rows, list):
        raise FeedError("Military aircraft data was missing.")
    features = collect(aircraft_point(row, f"Military · {row.get('t') or 'type unknown'}") for row in rows)
    return features, "Aircraft flagged military in the adsb.lol database, worldwide."


async def emergencies(client, *_):
    results = await gather(*(json_data(client, f"https://api.adsb.lol/v2/sqk/{code}") for code in EMERGENCY_CODES),
                           return_exceptions=True)
    features = []
    for code, payload in zip(EMERGENCY_CODES, results):
        if isinstance(payload, Exception):
            continue
        for row in payload.get("ac") or []:
            features.append(aircraft_point(row, f"Squawk {code} · {EMERGENCY_CODES[code]}", Emergency=EMERGENCY_CODES[code]))
    if all(isinstance(result, Exception) for result in results):
        raise FeedError("Emergency squawk data was unavailable.")
    return collect(features), "Aircraft broadcasting 7500, 7600 or 7700 worldwide. Codes can be set in error."


async def flight_route(client, call_sign):
    call_sign = call_sign.strip().upper()
    if not call_sign or not call_sign.isalnum() or len(call_sign) > 8:
        return None
    try:
        payload = await json_data(client, f"https://api.adsbdb.com/v0/callsign/{call_sign}")
    except (httpx.HTTPError, ValueError, FeedError):
        return None
    # adsbdb answers an unknown call sign with {"response": "unknown callsign"} (a string, not an object).
    response = payload.get("response") if isinstance(payload, dict) else None
    route = response.get("flightroute") if isinstance(response, dict) else None
    if not isinstance(route, dict):
        return None

    def airport(entry):
        entry = entry or {}
        return {
            "name": entry.get("name"), "iata": entry.get("iata_code"), "icao": entry.get("icao_code"),
            "city": entry.get("municipality"), "country": entry.get("country_name"),
            "lat": finite(entry.get("latitude")), "lon": finite(entry.get("longitude")),
        }

    airline = route.get("airline") or {}
    return {"airline": airline.get("name"), "origin": airport(route.get("origin")),
            "destination": airport(route.get("destination"))}


# GNSS interference (GPSJAM) ----------------------------------------------------------------

async def gnss_interference(client, *_):
    manifest = (await client.read("https://gpsjam.org/data/manifest.csv"))
    if manifest[:2] == b"\x1f\x8b":
        manifest = gzip.decompress(manifest)
    days = [line.split(",")[0] for line in manifest.decode().splitlines()[1:] if line.strip()]
    if not days:
        raise FeedError("GPSJAM published no days.")
    day = days[-1]
    body = await client.read(f"https://gpsjam.org/data/{day}-h3_4.csv")
    if body[:2] == b"\x1f\x8b":
        body = gzip.decompress(body)
    features = []
    for row in csv.DictReader(io.StringIO(body.decode())):
        good, bad = int(row["count_good_aircraft"]), int(row["count_bad_aircraft"])
        total = good + bad
        share = bad / total if total else 0
        if total < 3 or share < 0.02:
            continue
        ring = [[round(lng, 4), round(lat, 4)] for lat, lng in h3.cell_to_boundary(row["hex"])]
        if max(point[0] for point in ring) - min(point[0] for point in ring) > 180:
            continue
        ring.append(ring[0])
        level = "High" if share > 0.1 else "Medium"
        features.append(shape({"type": "Polygon", "coordinates": [ring]}, f"{level} GNSS interference",
                              f"{share:.0%} of {total} aircraft reported low navigation accuracy",
                              url="https://gpsjam.org/", **{"Day (UTC)": day, "Aircraft with low accuracy": bad,
                              "Aircraft with good accuracy": good, "Share low": round(share, 3), "Level": level}))
    return collect(features), f"GPSJAM daily aggregate for {day}. High rates suggest, but do not confirm, interference."


# Active fires (NASA FIRMS keyless CSV) ---------------------------------------------------------

async def active_fires(client, *_):
    url = "https://firms.modaps.eosdis.nasa.gov/data/active_fire/modis-c6.1/csv/MODIS_C6_1_Global_24h.csv"
    text = (await client.read(url, max_bytes=20_000_000)).decode("utf-8", "replace")
    features = []
    rows = csv.DictReader(io.StringIO(text))
    if not {"latitude", "longitude"} <= set(rows.fieldnames or ()):
        # An error page or an empty body has no rows either; only the real table, even an empty one, may mean "no fires".
        raise FeedError("NASA FIRMS answered without its fire table.")
    for row in rows:
        confidence = finite(row.get("confidence"))
        if confidence is not None and confidence < 50:
            continue
        frp = finite(row.get("frp"))
        when = f"{row.get('acq_date')} {row.get('acq_time', '').zfill(4)[:2]}:{row.get('acq_time', '').zfill(4)[2:]} UTC"
        features.append(point(row.get("longitude"), row.get("latitude"), "Satellite fire detection",
                              f"MODIS {'Terra' if row.get('satellite') == 'T' else 'Aqua'} · {when}",
                              url="https://firms.modaps.eosdis.nasa.gov/map/",
                              **{"Detected": when, "Fire radiative power (MW)": frp, "Confidence (%)": confidence,
                                 "Brightness (K)": finite(row.get("brightness")), "Day or night": row.get("daynight")}))
    return collect(features), "NASA FIRMS MODIS detections from the last 24 hours, confidence 50% and above."


# Launches (Launch Library 2) ----------------------------------------------------------------

async def launches(client, *_):
    # LL2_API_TOKEN lifts the keyless limit of 15 requests an hour.
    token = os.environ.get("LL2_API_TOKEN", "").strip()
    payload = json.loads(await client.read("https://ll.thespacedevs.com/2.3.0/launches/upcoming/?limit=40&mode=normal",
                                           headers={"Authorization": f"Token {token}"} if token else None))
    features = []
    for row in payload.get("results") or []:
        pad = row.get("pad") or {}
        rocket = ((row.get("rocket") or {}).get("configuration") or {}).get("full_name")
        mission = row.get("mission") or {}
        status = (row.get("status") or {}).get("name")
        provider = (row.get("launch_service_provider") or {}).get("name")
        orbit = (mission.get("orbit") or {}).get("name")
        streams = [item.get("url") for item in row.get("vid_urls") or [] if isinstance(item, dict)]
        image = row.get("image")
        features.append(point(
            pad.get("longitude"), pad.get("latitude"), row.get("name"), f"{status or 'Scheduled'} · {row.get('net', '')[:16].replace('T', ' ')} UTC",
            url=safe_link(streams[0]) if streams else safe_link(row.get("url")),
            photo=image.get("image_url") if isinstance(image, dict) else image,
            **{"Launch time (UTC)": row.get("net"), "Status": status, "Provider": provider, "Rocket": rocket,
               "Mission": mission.get("name"), "Mission type": mission.get("type"), "Orbit": orbit,
               "Mission description": mission.get("description"), "Pad": pad.get("name"),
               "Location": (pad.get("location") or {}).get("name")},
        ))
    return collect(features), "Next scheduled orbital launches from The Space Devs. Times can slip."


# Rail ----------------------------------------------------------------------------------------

DIGITRAFFIC = {"Digitraffic-User": "GlobeWorkbench/0.1", "Accept": "application/json", "Accept-Encoding": "gzip"}
COMPASS = {"N": 0, "NE": 45, "E": 90, "SE": 135, "S": 180, "SW": 225, "W": 270, "NW": 315}


async def amtrak(client):
    payload = await json_data(client, "https://api-v3.amtraker.com/v3/trains")
    features = []
    for trains in payload.values():
        for train in trains:
            if train.get("trainState") not in {"Active", None}:
                continue
            features.append(point(train.get("lon"), train.get("lat"), f"{train.get('routeName')} {train.get('trainNum')}",
                                  f"{train.get('provider') or 'Amtrak'} · {train.get('origName')} → {train.get('destName')}",
                                  url="https://www.amtrak.com/track-your-train.html",
                                  **{"Operator": train.get("provider") or "Amtrak", "Speed (mph)": finite(train.get("velocity")),
                                     "Track (°)": COMPASS.get(str(train.get("heading"))), "Status": train.get("trainTimely") or None,
                                     "Updated": train.get("updatedAt")}))
    return collect(features)


async def finland_trains(client):
    body = await client.read("https://rata.digitraffic.fi/api/v1/train-locations/latest/", headers=DIGITRAFFIC)
    features = []
    for row in json.loads(body):
        lon, lat = (row.get("location") or {}).get("coordinates", [None, None])[:2]
        features.append(point(lon, lat, f"Train {row.get('trainNumber')}", "VR / Fintraffic · live GPS",
                              url=f"https://junalahdot.fi/train/{row.get('trainNumber')}",
                              **{"Operator": "Fintraffic", "Speed (km/h)": row.get("speed"), "Updated": row.get("timestamp")}))
    return collect(features)


async def irish_rail(client):
    body = await client.read("https://api.irishrail.ie/realtime/realtime.asmx/getCurrentTrainsXML")
    tree = ElementTree.fromstring(body)
    namespace = {"r": "http://api.irishrail.ie/realtime/"}
    features = []
    for item in tree.findall("r:objTrainPositions", namespace):
        text = lambda tag: (item.findtext(f"r:{tag}", default="", namespaces=namespace) or "").strip()
        message = text("PublicMessage").replace("\\n", " · ")
        features.append(point(text("TrainLongitude"), text("TrainLatitude"), f"Train {text('TrainCode')}",
                              f"Iarnród Éireann · {text('Direction')}", url="https://www.irishrail.ie/en-ie/train-timetables/live-departure-times",
                              **{"Operator": "Irish Rail", "Status": "Running" if text("TrainStatus") == "R" else "Not yet running",
                                 "Message": message}))
    return collect(features)


async def rail(client, *_):
    from app.services.feeds import extra  # late import: extra builds on modules that import this one
    operators = {"Amtrak": amtrak, "Finland": finland_trains, "Ireland": irish_rail, "Spain": extra.renfe_trains,
                 "Norway": extra.norway_trains, "Malaysia": extra.ktmb_trains, "Queensland": extra.queensland_trains}
    results = await gather(*(load(client) for load in operators.values()), return_exceptions=True)
    features = [feature for result in results if not isinstance(result, Exception) for feature in result]
    if all(isinstance(result, Exception) for result in results):
        raise FeedError("No rail operator responded.")
    failed = [name for name, result in zip(operators, results) if isinstance(result, Exception)]
    note = ("Live trains from Amtrak (US/Canada), Fintraffic (Finland), Irish Rail, Renfe (Spain), Entur (Norway), "
            "KTMB (Malaysia) and Queensland Rail.")
    return features, note + (f" Unavailable now: {', '.join(failed)}." if failed else "")


# Bikeshare (CityBikes aggregates GBFS and operator feeds) -------------------------------------

def distance_km(lat_a, lon_a, lat_b, lon_b):
    phi_a, phi_b = math.radians(lat_a), math.radians(lat_b)
    d_phi, d_lambda = phi_b - phi_a, math.radians(lon_b - lon_a)
    a = math.sin(d_phi / 2) ** 2 + math.cos(phi_a) * math.cos(phi_b) * math.sin(d_lambda / 2) ** 2
    return 12742 * math.asin(math.sqrt(a))


async def bikeshare(client, lat, lon):
    async def listing():
        found = await json_data(client, "https://api.citybik.es/v2/networks?fields=id,name,location,company")
        # CityBikes lists hundreds of networks; an answer without that list is a failure, not a world without bikeshare.
        if not isinstance(found, dict) or not isinstance(found.get("networks"), list) or not found["networks"]:
            raise FeedError("CityBikes answered without its list of networks.")
        return found

    networks = await client.cached(("citybikes-networks",), 86400, listing)
    nearby = sorted(
        ((distance_km(lat, lon, item["location"]["latitude"], item["location"]["longitude"]), item)
         for item in networks.get("networks", []) if item.get("location")),
        key=lambda pair: pair[0],
    )[:2]
    nearby = [(distance, item) for distance, item in nearby if distance < 60]
    if not nearby:
        return [], "No bikeshare network within 60 km of the map center.", None, True  # none covers here: not a count of zero
    features = []
    for _distance, network in nearby:
        payload = await json_data(client, f"https://api.citybik.es/v2/networks/{network['id']}")
        if not isinstance(payload, dict) or not isinstance(payload.get("network"), dict):
            raise FeedError(f"CityBikes answered without the stations of {network.get('name') or 'a network'}.")
        for station in payload["network"].get("stations") or []:
            extra = station.get("extra") or {}
            features.append(point(station.get("longitude"), station.get("latitude"), station.get("name"),
                                  f"{network.get('name')} · {station.get('free_bikes')} bikes, {station.get('empty_slots')} docks",
                                  **{"Bikes available": station.get("free_bikes"), "Empty docks": station.get("empty_slots"),
                                     "E-bikes": extra.get("ebikes"), "Network": network.get("name"),
                                     "Operator": ", ".join(network.get("company") or []) or None, "Updated": station.get("timestamp")}))
    names = " and ".join(item["name"] for _d, item in nearby)
    return collect(features), f"Station availability for {names}, via CityBikes.", None, False


# Conflict events (GDELT 2.0 event export) -----------------------------------------------------

CONFLICT_ROOTS = {"18": "Assault", "19": "Fight", "20": "Mass violence"}


async def conflicts(client, *_):
    listing = (await client.read("https://data.gdeltproject.org/gdeltv2/lastupdate.txt")).decode()
    latest = listing.split()[2].rsplit("/", 1)[1][:14]
    stamp = datetime.strptime(latest, "%Y%m%d%H%M%S").replace(tzinfo=UTC)
    names = [(stamp - timedelta(minutes=15 * step)).strftime("%Y%m%d%H%M%S") for step in range(12)]

    async def one(name):
        async def load():
            body = await client.read(f"https://data.gdeltproject.org/gdeltv2/{name}.export.CSV.zip", max_bytes=12_000_000)
            with zipfile.ZipFile(io.BytesIO(body)) as archive:
                text = archive.read(archive.namelist()[0]).decode("utf-8", "replace")
            rows = []
            for line in text.splitlines():
                cells = line.split("\t")
                if len(cells) < 61 or cells[28] not in CONFLICT_ROOTS:
                    continue
                rows.append(cells)
            return rows
        return await client.cached(("gdelt-export", name), 86400, load)

    batches = await gather(*(one(name) for name in names), return_exceptions=True)
    seen, features = set(), []
    for batch in batches:
        if isinstance(batch, Exception):
            continue
        for cells in batch:
            url = cells[60]
            if url in seen:
                continue
            seen.add(url)
            actors = " vs ".join(name for name in (cells[6].title(), cells[16].title()) if name)
            features.append(point(cells[57], cells[56], cells[52] or "Reported event",
                                  f"{CONFLICT_ROOTS[cells[28]]} · {actors or 'actors not coded'}", url=url,
                                  **{"Category": CONFLICT_ROOTS[cells[28]], "CAMEO code": cells[26],
                                     "Reports": finite(cells[33]), "Tone": finite(cells[34]), "Added (UTC)": cells[59]}))
    if not features and all(isinstance(batch, Exception) for batch in batches):
        raise FeedError("GDELT event files were unavailable.")
    return collect(features), "Machine-coded violence reports from GDELT over the last 3 hours. Places and categories can be wrong."


# Cyclone forecast tracks and cones (NHC) -------------------------------------------------------

NHC_MAP = "https://mapservices.weather.noaa.gov/tropical/rest/services/tropical/NHC_tropical_weather/MapServer"


async def cyclone_forecasts(client, *_):
    storms = (await json_data(client, "https://www.nhc.noaa.gov/CurrentStorms.json")).get("activeStorms") or []
    if not storms:
        return [], "No active NHC or CPHC storms right now."
    service = await client.cached(("nhc-layers",), 86400, lambda: json_data(client, f"{NHC_MAP}?f=json"))
    by_name = {layer["name"]: layer["id"] for layer in service.get("layers", [])}
    features = []
    for storm in storms:
        bin_id = storm.get("binNumber")
        title = f"{storm.get('classification', '')} {storm.get('name', '')}".strip()
        for suffix, kind in (("Forecast Cone", "Cone of uncertainty"), ("Forecast Track", "Forecast track"),
                             ("Past Track", "Past track"), ("Forecast Points", "Forecast position")):
            layer_id = by_name.get(f"{bin_id} {suffix}")
            if layer_id is None:
                continue
            try:
                payload = await json_data(client, f"{NHC_MAP}/{layer_id}/query",
                                          {"where": "1=1", "outFields": "*", "f": "geojson"})
            except (httpx.HTTPError, ValueError, FeedError):
                continue
            for item in payload.get("features") or []:
                props = item.get("properties") or {}
                features.append(shape(item.get("geometry"), title, kind, url="https://www.nhc.noaa.gov/",
                                      **{"Part": kind, "Advisory": props.get("advisnum") or props.get("ADVISNUM"),
                                         "Valid time": props.get("fldatelbl") or props.get("FLDATELBL"),
                                         "Max wind (kt)": props.get("maxwind") or props.get("MAXWIND"),
                                         "Intensity": props.get("tcdvlp") or props.get("TCDVLP")}))
    return collect(features), "NHC/CPHC forecast cones, tracks and positions. The cone shows track uncertainty, not storm size."


# Infrastructure ---------------------------------------------------------------------------------

def bundled_lines(name):
    return datastore.read_lines(f"infrastructure/{name}")


def centroid(geometry):
    coords = []

    def walk(value):
        if isinstance(value, list) and value and isinstance(value[0], (int, float)):
            coords.append(value)
        elif isinstance(value, list):
            for item in value:
                walk(item)

    walk(geometry.get("coordinates"))
    if not coords:
        return None, None
    return sum(c[0] for c in coords) / len(coords), sum(c[1] for c in coords) / len(coords)


def infrastructure_points(file_name, kind):
    features = []
    for row in bundled_lines(file_name):
        tags = (row.get("properties") or {}).get("tags") or {}
        lon, lat = centroid(row.get("geometry") or {})
        osm_id = row.get("id")
        url = None
        if isinstance(osm_id, int):
            # Refreshed rows name their kind; the first snapshot only signed relations negative.
            kind = (row.get("properties") or {}).get("osm_type") or ("way" if osm_id > 0 else "relation")
            url = f"https://www.openstreetmap.org/{kind}/{abs(osm_id)}"
        features.append(point(lon, lat, tags.get("name") or tags.get("operator") or kind, kind, url=url,
                              **{"Operator": tags.get("operator"), "Owner": tags.get("owner"), "Website": safe_link(tags.get("website")),
                                 "Capacity": tags.get("capacity") or tags.get("telecom:capacity"), "Height (m)": tags.get("height"),
                                 "Waterway": tags.get("waterway"), "Start date": tags.get("start_date")}))
    return collect(features)


async def datacenters(_client, *_):
    return infrastructure_points("datacenters.geojsonl", "Datacenter"), "OpenStreetMap datacenters (bundled snapshot, ODbL)."


async def dams(_client, *_):
    return infrastructure_points("dams.geojsonl", "Dam"), "OpenStreetMap dams via Open Infrastructure Map (bundled snapshot, ODbL)."


async def submarine_cables(client, *_):
    cables, landings = await gather(
        json_data(client, "https://www.submarinecablemap.com/api/v3/cable/cable-geo.json"),
        json_data(client, "https://www.submarinecablemap.com/api/v3/landing-point/landing-point-geo.json"),
    )
    if not all(isinstance(part, dict) and isinstance(part.get("features"), list) for part in (cables, landings)):
        raise FeedError("The submarine cable map answered without its cables or landing points.")
    features = []
    for item in cables.get("features", []):
        props = item.get("properties") or {}
        features.append(shape(item.get("geometry"), props.get("name"), "Submarine cable",
                              url=f"https://www.submarinecablemap.com/submarine-cable/{props.get('id')}", **{"Map color": props.get("color")}))
    for item in landings.get("features", []):
        props = item.get("properties") or {}
        features.append(shape(item.get("geometry"), props.get("name"), "Cable landing point",
                              url=f"https://www.submarinecablemap.com/landing-point/{props.get('id')}"))
    return collect(features), "© TeleGeography — submarinecablemap.com (CC BY-NC-SA 3.0)."


# OpenStreetMap via Overpass --------------------------------------------------------------------

# An empty OVERPASS_URLS (as .env.example ships it) means the defaults, not "no mirrors".
OVERPASS = [url.strip() for url in (os.environ.get("OVERPASS_URLS", "").strip() or ",".join((
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.openstreetmap.fr/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
))).split(",") if url.strip()]


async def overpass(client, query):
    last_error = None
    for url in OVERPASS:
        try:
            response = await client.http.post(url, data={"data": query}, timeout=httpx.Timeout(100, connect=8))
            response.raise_for_status()
            if "json" not in response.headers.get("content-type", ""):
                raise ValueError("Overpass returned an error page.")
            payload = response.json()
            # A busy server answers 200 with only a remark ("runtime error: ... timed out", "Dispatcher ...");
            # treating that as an empty map would show "nothing here" where there is plenty.
            remark = str(payload.get("remark") or "")
            if remark and (not payload.get("elements") or remark.startswith("runtime error")):
                raise ValueError(remark)
            # Even an empty map is {"elements": []}: an answer without that list is a failure, not "nothing here".
            if not isinstance(payload, dict) or not isinstance(payload.get("elements"), list):
                raise ValueError("Overpass answered without its list of elements.")
            return payload
        except (httpx.HTTPError, ValueError) as error:
            last_error = error
    raise FeedError("OpenStreetMap query servers are busy.") from last_error


def osm_feature(element, title, subtitle, **extra):
    tags = element.get("tags") or {}
    center = element.get("center") or element
    url = f"https://www.openstreetmap.org/{element.get('type')}/{element.get('id')}"
    return point(center.get("lon"), center.get("lat"), tags.get("name") or title, subtitle, url=url,
                 **{"Operator": tags.get("operator"), **extra})


def box(lat, lon, half):
    return f"{lat - half:.4f},{lon - half:.4f},{lat + half:.4f},{lon + half:.4f}"


async def alpr(client, lat, lon):
    query = f'[out:json][timeout:90];node["surveillance:type"="ALPR"]({box(lat, lon, 0.35)});out 2000;'
    payload = await overpass(client, query)
    features = []
    for element in payload.get("elements", []):
        tags = element.get("tags") or {}
        features.append(osm_feature(element, "License-plate reader", "Mapped ALPR camera (OpenStreetMap)",
                                    **{"Brand": tags.get("manufacturer") or tags.get("brand"), "Direction": tags.get("direction") or tags.get("camera:direction"),
                                       "Mount": tags.get("camera:mount"), "Surveillance zone": tags.get("surveillance:zone")}))
    return collect(features), "Locations and tags mapped by OpenStreetMap contributors (incl. DeFlock). No plate data."


async def installations(client, lat, lon):
    area = box(lat, lon, 0.6)
    query = (f'[out:json][timeout:90];(nwr["landuse"="military"]({area});nwr["military"]({area}););'
             "out tags center 800;")
    payload = await overpass(client, query)
    features = []
    for element in payload.get("elements", []):
        tags = element.get("tags") or {}
        if not tags.get("name") and not tags.get("military"):
            continue
        features.append(osm_feature(element, "Military area", f"Mapped {tags.get('military') or 'military land use'}",
                                    **{"Military tag": tags.get("military"), "Land use": tags.get("landuse")}))
    return collect(features), "Community-mapped OpenStreetMap features in view. Incomplete by nature."


PLACE_TAGS = {
    "hospital": '["amenity"="hospital"]', "clinic": '["amenity"="clinic"]', "pharmacy": '["amenity"="pharmacy"]',
    "school": '["amenity"="school"]', "university": '["amenity"="university"]', "police": '["amenity"="police"]',
    "fire station": '["amenity"="fire_station"]', "embassy": '["office"="diplomatic"]', "airport": '["aeroway"="aerodrome"]',
    "helipad": '["aeroway"="helipad"]', "fuel": '["amenity"="fuel"]', "restaurant": '["amenity"="restaurant"]',
    "cafe": '["amenity"="cafe"]', "hotel": '["tourism"="hotel"]', "museum": '["tourism"="museum"]',
    "stadium": '["leisure"="stadium"]', "power plant": '["power"="plant"]', "substation": '["power"="substation"]',
    "port": '["landuse"="port"]', "lighthouse": '["man_made"="lighthouse"]', "bank": '["amenity"="bank"]',
    "supermarket": '["shop"="supermarket"]', "park": '["leisure"="park"]', "library": '["amenity"="library"]',
    "place of worship": '["amenity"="place_of_worship"]', "shelter": '["amenity"="shelter"]', "prison": '["amenity"="prison"]',
    "water tower": '["man_made"="water_tower"]', "telecom tower": '["man_made"="mast"]', "bridge": '["man_made"="bridge"]',
}


def _singular(word):
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"  # embassies, libraries
    return word[:-1] if len(word) > 3 and word.endswith("s") and not word.endswith("ss") else word


def place_kind(query):
    # Plurals anywhere in the phrase ("places of worship", "fire stations", "embassies").
    query = " ".join(_singular(word) for word in query.lower().split())
    for kind in sorted(PLACE_TAGS, key=len, reverse=True):
        if kind in query:
            return kind
    return None


async def osm_places(client, kind, lat, lon):
    selector = PLACE_TAGS[kind]
    area = box(lat, lon, 0.25)
    payload = await overpass(client, f"[out:json][timeout:60];nwr{selector}({area});out tags center 300;")
    features = [osm_feature(element, kind.title(), f"{kind.title()} · OpenStreetMap") for element in payload.get("elements", [])]
    return collect(features), f"{kind.title()} features mapped in OpenStreetMap around the map center."


# Camera packs (bundled catalogs with published poses) ------------------------------------------

def camera_pack(file_name):
    rows = datastore.read_json(f"camera-packs/{file_name}")
    features = []
    for row in rows:
        image = row.get("snapshotUrl") or (row.get("url") if row.get("feedType") == "image" else None)
        stream = row.get("url") if row.get("feedType") == "hls" else None
        features.append(point(row.get("lon"), row.get("lat"), row.get("name"), f"{row.get('provider')} · {row.get('city')}",
                              photo=image, **{"Live HLS": safe_link(stream), "Heading (°)": finite(row.get("headingDeg")),
                                              "Field of view (°)": finite(row.get("fovDeg")), "Range (m)": finite(row.get("rangeM")),
                                              "Pose": row.get("headingConfidence") and f"estimated ({row.get('headingConfidence')} confidence)",
                                              "License": row.get("license")}))
    return collect(features)


async def tallinn_cameras(_client, *_):
    return camera_pack("tallinn.json"), "City of Tallinn intersection cameras with estimated view directions."


async def world_cameras(_client, *_):
    return camera_pack("world-image-cameras.json"), "ODOT TripCheck (Oregon) and MLIT river cameras (Japan)."


async def austin_cameras(client, *_):
    rows = await json_data(client, "https://data.austintexas.gov/resource/b4k4-adkb.json", {"$limit": 2000, "camera_status": "TURNED_ON"})
    features = []
    for row in rows:
        coords = (row.get("location") or {}).get("coordinates") or [None, None]
        features.append(point(coords[0], coords[1], (row.get("location_name") or "Austin camera").strip(), "City of Austin traffic camera",
                              photo=row.get("screenshot_address"), **{"Camera ID": row.get("camera_id")}))
    return collect(features), "City of Austin Transportation and Public Works cameras."


CALTRANS_DIRECTION = {"North": 0, "Northeast": 45, "East": 90, "Southeast": 135, "South": 180, "Southwest": 225, "West": 270, "Northwest": 315}


async def caltrans_cameras(client, *_):
    async def district(number):
        url = f"https://cwwp2.dot.ca.gov/data/d{number}/cctv/cctvStatusD{number:02d}.json"
        return await client.cached(("caltrans-cctv", number), 900, lambda: json_data(client, url))

    results = await gather(*(district(number) for number in range(1, 13)), return_exceptions=True)
    features = []
    for payload in results:
        if isinstance(payload, Exception):
            continue
        for item in payload.get("data") or []:
            camera = item.get("cctv") or {}
            if camera.get("inService") != "true":
                continue
            location = camera.get("location") or {}
            image = camera.get("imageData") or {}
            features.append(point(location.get("longitude"), location.get("latitude"), location.get("locationName"),
                                  f"Caltrans District {location.get('district')} · {location.get('nearbyPlace') or location.get('county')}",
                                  photo=(image.get("static") or {}).get("currentImageURL"),
                                  **{"Live HLS": safe_link(image.get("streamingVideoURL")), "Route": location.get("route"),
                                     "Facing": location.get("direction"), "Heading (°)": CALTRANS_DIRECTION.get(location.get("direction")),
                                     "Field of view (°)": 50 if location.get("direction") in CALTRANS_DIRECTION else None,
                                     "Range (m)": 250 if location.get("direction") in CALTRANS_DIRECTION else None}))
    if not features:
        raise FeedError("Caltrans camera districts were unavailable.")
    return collect(features), "Caltrans highway cameras statewide; many offer live video."


# Optional local SDR receiver (dump1090 / readsb / tar1090) -----------------------------------------

def private_receiver(url):
    try:
        parts = urlsplit(url)
        address = ipaddress.ip_address(parts.hostname or "")
    except ValueError:
        return False
    return parts.scheme in {"http", "https"} and (address.is_private or address.is_loopback or address.is_link_local)


async def sdr_receiver(client, *_):
    url = os.environ.get("SDR_AIRCRAFT_URL", "").strip()
    if not url:
        return [], "Set SDR_AIRCRAFT_URL to your receiver's aircraft.json (e.g. http://192.168.1.20:8080/data/aircraft.json)."
    if not private_receiver(url):
        raise FeedError("SDR_AIRCRAFT_URL must use a private or loopback IP address.")
    payload = json.loads(await client.read(url, max_bytes=8_000_000))
    rows = payload.get("aircraft") or payload.get("ac") or []
    features = collect(aircraft_point(row, "Received by your SDR") for row in rows if row.get("lat") is not None)
    return features, f"{len(features)} positions from your local receiver."
