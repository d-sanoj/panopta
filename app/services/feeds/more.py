"""More public feeds: road sensors and disruptions, shared scooters, GPS traces, alerts in more
countries, tides, power grids, internet probes, airports, crime and fuel prices. Layers that need
a free key read it from the environment and are listed as references until it is set."""

import asyncio
import csv
import io
import json
import math
import os
import xml.etree.ElementTree as ET
from datetime import UTC, datetime, timedelta
from time import time

from app.services.feeds.geo import collect, finite, json_data, point, safe_link, shape
from app.services.feeds.http import FeedError
from app.services.feeds.live import CACHE, ROOT, _pm25_color, _polygons
from app.services.feeds.world import distance_km

PURPLEAIR_KEY = os.environ.get("PURPLEAIR_API_KEY", "").strip()
EBIRD_KEY = os.environ.get("EBIRD_API_KEY", "").strip()
OCM_KEY = os.environ.get("OPENCHARGEMAP_API_KEY", "").strip()
OPENCELLID_KEY = os.environ.get("OPENCELLID_API_KEY", "").strip()
EIA_KEY = os.environ.get("EIA_API_KEY", "").strip()
RELIEFWEB_APPNAME = os.environ.get("RELIEFWEB_APPNAME", "").strip()

DIGITRAFFIC = {"Digitraffic-User": "Panopta/1.0", "Accept-Encoding": "gzip"}


def _speed_color(kmh):
    return "#ff5a5a" if kmh < 40 else "#ffd166" if kmh < 70 else "#5ee08a"


async def _slow_json(client, url, params=None, timeout=60):
    """For large public files that take longer than the default 12 s."""
    response = await client.http.get(url, params=params, timeout=timeout)
    response.raise_for_status()
    return response.json()


# --- Finland road sensors (Digitraffic TMS) ----------------------------------------------------
async def finland_tms(client, *_):
    stations, readings = await asyncio.gather(
        client.cached(("tms-stations",), 86400, lambda: _read_json(client, "https://tie.digitraffic.fi/api/tms/v1/stations", DIGITRAFFIC)),
        _read_json(client, "https://tie.digitraffic.fi/api/tms/v1/stations/data", DIGITRAFFIC))
    values = {}
    for station in readings.get("stations", []):
        values[station.get("id")] = {sensor.get("name"): sensor.get("value") for sensor in station.get("sensorValues") or []}
    features = []
    for station in stations.get("features", []):
        props = station.get("properties") or {}
        sensors = values.get(props.get("id")) or values.get(station.get("id")) or {}
        speeds = [finite(sensors.get(f"KESKINOPEUS_5MIN_LIUKUVA_SUUNTA{d}")) for d in (1, 2)]
        counts = [finite(sensors.get(f"OHITUKSET_5MIN_LIUKUVA_SUUNTA{d}")) for d in (1, 2)]
        known = [s for s in speeds if s]
        if not known:
            continue
        coords = (station.get("geometry") or {}).get("coordinates") or []
        if len(coords) < 2:
            continue
        average = sum(known) / len(known)
        features.append(point(coords[0], coords[1], props.get("name") or f"Station {props.get('id')}",
            f"Road sensor · {round(average)} km/h", url="https://liikennetilanne.fintraffic.fi/",
            **{"Speed direction 1 (km/h)": speeds[0], "Speed direction 2 (km/h)": speeds[1],
               "Vehicles/h direction 1": counts[0], "Vehicles/h direction 2": counts[1], "_color": _speed_color(average)}))
    return collect(features), "Finnish road sensors: 5-minute average speed and vehicles per hour in each direction (Fintraffic, CC BY 4.0)."


async def _read_json(client, url, headers=None, params=None):
    return json.loads(await client.read(url, params, headers=headers))


# --- London road disruptions (TfL) ------------------------------------------------------------
TFL_COLORS = {"Serious": "#ff4d4d", "Severe": "#ff4d4d", "Moderate": "#ff9f43", "Minimal": "#ffd43b"}


async def tfl_disruptions(client, *_):
    rows = await json_data(client, "https://api.tfl.gov.uk/Road/all/Disruption")
    features = []
    for item in rows:
        try:
            lon, lat = json.loads(item.get("point") or "null")
        except (TypeError, ValueError):
            continue
        severity = item.get("severity") or ""
        features.append(point(lon, lat, item.get("location") or item.get("category"),
            f"{item.get('category') or 'Disruption'} · {severity}", url="https://tfl.gov.uk/traffic/status/",
            **{"Severity": severity, "Category": item.get("subCategory") or item.get("category"),
               "Details": item.get("currentUpdate") or item.get("comments"), "Starts": item.get("startDateTime"),
               "Ends": item.get("endDateTime"), "_color": TFL_COLORS.get(severity, "#7ad3ff")}))
    return collect(features), "Current London road works and incidents from Transport for London."


# --- Shared scooters and bikes (GBFS) ----------------------------------------------------------
GBFS_INDEX = CACHE / "gbfs-index.json"
_gbfs = {"systems": None, "task": None, "done": 0, "total": 0}


def _gbfs_feeds(document):
    data = document.get("data") or {}
    feeds = data.get("feeds")
    if feeds is None:  # GBFS 1-2: feeds per language
        language = data.get("en") or next(iter(data.values()), {})
        feeds = language.get("feeds") or []
    return {feed.get("name"): feed.get("url") for feed in feeds if feed.get("name") and safe_link(feed.get("url"))}


async def _gbfs_locate(client, row, gate):
    async with gate:
        try:
            feeds = _gbfs_feeds(json.loads(await client.read(row["url"], max_bytes=500_000)))
            for name, key in (("station_information", "stations"), ("free_bike_status", "bikes"), ("vehicle_status", "vehicles")):
                if name not in feeds:
                    continue
                data = json.loads(await client.read(feeds[name], max_bytes=6_000_000)).get("data") or {}
                spots = [(finite(i.get("lon")), finite(i.get("lat"))) for i in (data.get(key) or [])[:60]]
                spots = [(x, y) for x, y in spots if x is not None and y is not None and (x or y)]
                if spots:
                    spots.sort()
                    lon, lat = spots[len(spots) // 2]
                    return {**row, "lon": lon, "lat": lat, "feeds": feeds}
        except Exception:
            return None
        finally:
            _gbfs["done"] += 1
    return None


async def _gbfs_build(client):
    text = (await client.read("https://raw.githubusercontent.com/MobilityData/gbfs/master/systems.csv", max_bytes=2_000_000)).decode("utf-8-sig")
    rows = []
    for item in csv.DictReader(io.StringIO(text)):
        url = safe_link(item.get("Auto-Discovery URL"))
        if url and not (item.get("Authentication Info URL") or item.get("Authentication Type")):
            rows.append({"id": item.get("System ID"), "name": item.get("Name"), "location": item.get("Location"),
                         "country": item.get("Country Code"), "url": url})
    _gbfs["total"] = len(rows)
    gate = asyncio.Semaphore(8)
    found = await asyncio.gather(*(_gbfs_locate(client, row, gate) for row in rows))
    systems = [system for system in found if system]
    if not systems:
        # The network was down, not the world without scooters: kept, this would hide them all for a month.
        raise FeedError("None of the shared mobility systems answered.")
    CACHE.mkdir(exist_ok=True)
    GBFS_INDEX.write_text(json.dumps({"built": time(), "systems": systems}))
    _gbfs["systems"] = systems


def _start_gbfs(client):
    def finished(task):
        if not task.cancelled() and task.exception() is not None:
            # Keep the previous index. A failed first build can retry after a short cooldown.
            _gbfs["retry"] = time() + 300
        if _gbfs["task"] is task:
            _gbfs["task"] = None

    _gbfs["done"] = 0
    task = asyncio.create_task(_gbfs_build(client))
    _gbfs["task"] = task
    task.add_done_callback(finished)


def _gbfs_systems(client):
    if _gbfs["systems"] is None and GBFS_INDEX.exists():
        saved = json.loads(GBFS_INDEX.read_text())
        _gbfs["systems"] = saved["systems"] or None
        if saved["systems"] and time() - saved.get("built", 0) > 30 * 86400:
            _start_gbfs(client)
    if _gbfs["systems"] is None and not _gbfs["task"] and time() >= _gbfs.get("retry", 0):
        _start_gbfs(client)
    return _gbfs["systems"]


async def gbfs_vehicles(client, lat, lon):
    systems = _gbfs_systems(client)
    if systems is None:
        if time() < _gbfs.get("retry", 0):
            raise FeedError("The shared mobility index could not load. Try again in five minutes.")
        return [], (f"Finding where each of the world's shared-mobility systems operates (first run only): "
                    f"{_gbfs['done']} of {_gbfs['total'] or '~1,300'} checked. Try again in a few minutes.")
    near = sorted(((distance_km(lat, lon, s["lat"], s["lon"]), s) for s in systems
                   if "free_bike_status" in s["feeds"] or "vehicle_status" in s["feeds"]), key=lambda pair: pair[0])
    near = [s for d, s in near if d < 40][:6]
    if not near:
        return [], "No free-floating scooter or bike system publishes open data within 40 km of the map center."

    async def one(system):
        feeds = system["feeds"]
        url = feeds.get("vehicle_status") or feeds.get("free_bike_status")
        data, kinds = await asyncio.gather(_read_json(client, url),
            _read_json(client, feeds["vehicle_types"]) if "vehicle_types" in feeds else asyncio.sleep(0, {}), return_exceptions=True)
        if isinstance(data, Exception):
            return []
        types = {}
        if isinstance(kinds, dict):
            for kind in (kinds.get("data") or {}).get("vehicle_types") or []:
                types[kind.get("vehicle_type_id")] = f"{kind.get('propulsion_type', '').replace('_', ' ')} {kind.get('form_factor', 'vehicle')}".strip()
        items = (data.get("data") or {}).get("vehicles") or (data.get("data") or {}).get("bikes") or []
        out = []
        for item in items[:2500]:
            if item.get("is_disabled") or item.get("is_reserved"):
                continue
            kind = types.get(item.get("vehicle_type_id")) or "vehicle"
            range_m = finite(item.get("current_range_meters"))
            out.append(point(item.get("lon"), item.get("lat"), f"{system['name']} {kind}", f"Available · {system['location']}",
                **{"System": system["name"], "Type": kind, "Range (km)": round(range_m / 1000, 1) if range_m else None,
                   "_color": "#ffb3f0" if "scooter" in kind else "#9ef0ff" if "bicycle" in kind else "#ffe08a"}))
        return out

    groups = await asyncio.gather(*(one(system) for system in near))
    features = [feature for group in groups for feature in group]
    names = ", ".join(system["name"] for system in near)
    return collect(features), f"Available shared scooters and bikes from {names} (GBFS open data)."


# --- OpenStreetMap public GPS traces -----------------------------------------------------------
GPX = "{http://www.topografix.com/GPX/1/0}"


async def gps_traces(client, lat, lon):
    half = 0.04
    body = await client.read("https://api.openstreetmap.org/api/0.6/trackpoints",
        {"bbox": f"{lon - half:.5f},{lat - half:.5f},{lon + half:.5f},{lat + half:.5f}", "page": 0}, max_bytes=8_000_000)
    root = ET.fromstring(body)
    features = []
    loose = []
    for track in root.iter(f"{GPX}trk"):
        name = track.findtext(f"{GPX}name") or "GPS trace"
        link = track.findtext(f"{GPX}url") or ""
        link = f"https://www.openstreetmap.org{link}" if link.startswith("/") else link
        for segment in track.iter(f"{GPX}trkseg"):
            coords = [[float(p.get("lon")), float(p.get("lat"))] for p in segment.iter(f"{GPX}trkpt")]
            if len(coords) >= 2 and link:
                when = segment.find(f"{GPX}trkpt/{GPX}time")
                features.append(shape({"type": "LineString", "coordinates": coords}, name, "Public GPS trace (OpenStreetMap)",
                    url=safe_link(link), **{"Points": len(coords), "Recorded": when.text if when is not None else None}))
            else:
                loose.extend(coords)
    for lon_, lat_ in loose[:4000]:
        features.append(point(lon_, lat_, "Anonymous GPS point", "Private trace: shown as points only"))
    return collect(features), "GPS traces people uploaded to OpenStreetMap within about 4 km of the map center (historical, not live)."


# --- Meteoalarm (Europe) -----------------------------------------------------------------------
METEOALARM = {"austria": "Austria", "belgium": "Belgium", "bosnia-herzegovina": "Bosnia and Herzegovina", "bulgaria": "Bulgaria",
    "croatia": "Croatia", "cyprus": "Cyprus", "czechia": "Czech Republic", "denmark": "Denmark", "estonia": "Estonia",
    "finland": "Finland", "france": "France", "germany": "Germany", "greece": "Greece", "hungary": "Hungary", "iceland": "Iceland",
    "ireland": "Ireland", "israel": "Israel", "italy": "Italy", "latvia": "Latvia", "lithuania": "Lithuania", "luxembourg": "Luxembourg",
    "malta": "Malta", "moldova": "Moldova", "montenegro": "Montenegro", "netherlands": "Netherlands", "north-macedonia": "North Macedonia",
    "norway": "Norway", "poland": "Poland", "portugal": "Portugal", "romania": "Romania", "serbia": "Serbia", "slovakia": "Slovakia",
    "slovenia": "Slovenia", "spain": "Spain", "sweden": "Sweden", "switzerland": "Switzerland", "ukraine": "Ukraine",
    "united-kingdom": "United Kingdom"}
ATOM = "{http://www.w3.org/2005/Atom}"
CAP = "{urn:oasis:names:tc:emergency:cap:1.2}"
SEVERITY_RANK = {"Extreme": 4, "Severe": 3, "Moderate": 2, "Minor": 1}
ALERT_COLORS = {4: "#ff3b6b", 3: "#ff7a3d", 2: "#ffc53d", 1: "#7ad3ff"}
_shapes = {}


def _country_shapes():
    if not _shapes:
        data = json.loads((ROOT / "app" / "data" / "countries.geojson").read_text())
        for feature in data["features"]:
            _shapes[feature["properties"]["name"]] = feature["geometry"]
    return _shapes


async def meteoalarm(client, *_):
    shapes = _country_shapes()
    gate = asyncio.Semaphore(8)
    now = datetime.now(UTC)

    async def one(slug, name):
        async with gate:
            try:
                response = await client.http.get(f"https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-{slug}", timeout=30)
                root = ET.fromstring(response.content)
            except Exception:
                return None
        events = {}
        worst = 0
        for entry in root.iter(f"{ATOM}entry"):
            expires = entry.findtext(f"{CAP}expires") or ""
            try:
                if expires and datetime.fromisoformat(expires) < now:
                    continue
            except ValueError:
                pass  # a warning with an unreadable end is shown rather than dropped
            severity = entry.findtext(f"{CAP}severity") or ""
            rank = SEVERITY_RANK.get(severity, 0)
            if rank < 2:  # Minor ("green/yellow-ish") warnings are everywhere; show Moderate and up
                continue
            worst = max(worst, rank)
            event = (entry.findtext(f"{CAP}event") or "Warning").strip()
            events.setdefault(event, set()).add((entry.findtext(f"{CAP}areaDesc") or "").strip())
        if not worst or name not in shapes:
            return None
        lines = [f"{event} ({len(areas)} area{'s' if len(areas) != 1 else ''})" for event, areas in sorted(events.items())]
        level = next(k for k, v in SEVERITY_RANK.items() if v == worst)
        return shape(shapes[name], f"Weather warnings: {name}", f"Highest level: {level}", url="https://meteoalarm.org/en/live/",
            **{"Warnings": "; ".join(lines)[:600], "Highest level": level, "_color": ALERT_COLORS[worst]})

    features = await asyncio.gather(*(one(slug, name) for slug, name in METEOALARM.items()))
    return collect(features), "Countries with Moderate or worse weather warnings from national services, via Meteoalarm (EUMETNET)."


# --- Environment Canada alerts -----------------------------------------------------------------
CANADA_COLORS = {"warning": "#ff4d4d", "watch": "#ff9f43", "advisory": "#ffd43b", "statement": "#7ad3ff"}


async def canada_alerts(client, *_):
    data = await _slow_json(client, "https://api.weather.gc.ca/collections/weather-alerts/items", {"f": "json", "limit": 1000, "lang": "en"})
    features = []
    seen = set()
    for item in data.get("features", []):
        p = item.get("properties") or {}
        key = (p.get("alert_name_en"), p.get("feature_name_en"))
        if key in seen:
            continue
        seen.add(key)
        polygons = _polygons(item.get("geometry"))
        if not polygons:
            continue
        kind = (p.get("alert_type") or "").lower()
        features.append(shape({"type": "MultiPolygon", "coordinates": polygons}, (p.get("alert_name_en") or "Alert").title(),
            p.get("feature_name_en") or "", url="https://weather.gc.ca/warnings/index_e.html",
            **{"Type": kind.title() or None, "Expires": p.get("expiration_datetime"), "Details": p.get("alert_text_en"),
               "_color": CANADA_COLORS.get(kind, "#7ad3ff")}))
    return collect(features), "Weather warnings, watches and advisories from Environment and Climate Change Canada."


# --- England flood warnings --------------------------------------------------------------------
FLOOD_LEVELS = {1: ("Severe flood warning", "#ff3b6b"), 2: ("Flood warning", "#ff7a3d"), 3: ("Flood alert", "#ffc53d"), 4: ("No longer in force", "#8aa0ad")}


async def uk_floods(client, *_):
    base = "https://environment.data.gov.uk/flood-monitoring/id"
    floods = await json_data(client, f"{base}/floods")
    gate = asyncio.Semaphore(8)

    async def place(notation):
        async def load():
            async with gate:
                items = (await json_data(client, f"{base}/floodAreas/{notation}")).get("items") or {}
            items = items[0] if isinstance(items, list) else items
            return items.get("long"), items.get("lat")
        try:
            return await client.cached(("flood-area", notation), 7 * 86400, load)
        except Exception:
            return None, None

    current = [item for item in floods.get("items", []) if item.get("severityLevel") != 4]
    places = await asyncio.gather(*(place((item.get("floodArea") or {}).get("notation") or item.get("floodAreaID")) for item in current))
    features = []
    for item, (lon, lat) in zip(current, places):
        level = item.get("severityLevel")
        area = item.get("floodArea") or {}
        label, color = FLOOD_LEVELS.get(level, ("Flood notice", "#7ad3ff"))
        features.append(point(lon, lat, item.get("description") or "Flood area", f"{label} · {item.get('eaAreaName') or ''}",
            url="https://check-for-flooding.service.gov.uk/",
            **{"Level": label, "River or sea": area.get("riverOrSea"), "County": area.get("county"), "Raised": item.get("timeRaised"),
               "Message": item.get("message"), "_color": color}))
    return collect(features), "Flood alerts and warnings in force in England (Environment Agency, Open Government Licence)."


# --- NOAA tide gauges near the map center -------------------------------------------------------
async def tides(client, lat, lon):
    stations = await client.cached(("tide-stations",), 86400, lambda: json_data(client,
        "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json", {"type": "waterlevels"}))
    near = sorted(((distance_km(lat, lon, s["lat"], s["lng"]), s) for s in stations.get("stations", [])), key=lambda pair: pair[0])
    near = [s for d, s in near if d < 500][:20]
    if not near:
        return [], "No NOAA water-level station within 500 km of the map center (US coasts, Great Lakes and territories)."

    async def one(station):
        try:
            data = await json_data(client, "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter", {
                "date": "latest", "station": station["id"], "product": "water_level", "datum": "MLLW", "units": "metric",
                "time_zone": "gmt", "format": "json", "application": "Panopta"})
            reading = (data.get("data") or [None])[0]
        except Exception:
            reading = None
        level = finite(reading and reading.get("v"))
        return point(station["lng"], station["lat"], station.get("name"), f"Water level · {level:.2f} m" if level is not None else "Water level station",
            url=f"https://tidesandcurrents.noaa.gov/stationhome.html?id={station['id']}",
            **{"Water level (m above MLLW)": level, "Time (UTC)": reading and reading.get("t"), "Station": station["id"], "State": station.get("state")})

    features = await asyncio.gather(*(one(station) for station in near))
    return collect(features), "Latest water level at the 20 NOAA gauges nearest the map center, in metres above mean lower low water."


# --- Earthquakes (EMSC) ------------------------------------------------------------------------
def _quake_color(mag):
    return "#ff3b6b" if mag >= 6 else "#ff7a3d" if mag >= 5 else "#ffc53d" if mag >= 4 else "#ffe9a8" if mag >= 3 else "#a8d8ff"


async def emsc_quakes(client, *_):
    start = (datetime.now(UTC) - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%S")
    data = await json_data(client, "https://www.seismicportal.eu/fdsnws/event/1/query", {"format": "json", "limit": 1000, "starttime": start})
    features = []
    for item in data.get("features", []):
        p = item.get("properties") or {}
        mag = finite(p.get("mag")) or 0
        coords = (item.get("geometry") or {}).get("coordinates") or []
        if len(coords) < 2:
            continue
        features.append(point(coords[0], coords[1], f"M{mag:.1f} · {(p.get('flynn_region') or '').title()}", p.get("time", "")[:19].replace("T", " ") + " UTC",
            url=f"https://www.seismicportal.eu/eventdetails.html?unid={p.get('unid')}",
            **{"Magnitude": mag, "Type": p.get("magtype"), "Depth (km)": finite(p.get("depth")), "Reported by": p.get("auth"), "_color": _quake_color(mag)}))
    return collect(features), "Earthquakes in the last 24 hours from the European-Mediterranean Seismological Centre (faster in Europe)."


# --- UK grid carbon intensity by region -------------------------------------------------------
UK_REGIONS = {1: (-4.5, 57.5), 2: (-3.8, 55.6), 3: (-2.6, 53.8), 4: (-1.7, 54.9), 5: (-1.2, 53.9), 6: (-3.3, 53.2), 7: (-3.5, 51.7),
              8: (-2.0, 52.5), 9: (-1.0, 52.9), 10: (0.6, 52.3), 11: (-3.8, 50.7), 12: (-1.2, 51.0), 13: (-0.12, 51.5), 14: (0.7, 51.2)}
INTENSITY_COLORS = {"very low": "#2fbf71", "low": "#8fd16a", "moderate": "#ffd43b", "high": "#ff9f43", "very high": "#ff4d4d"}


async def uk_carbon(client, *_):
    data = await json_data(client, "https://api.carbonintensity.org.uk/regional")
    features = []
    for period in data.get("data", [])[:1]:
        for region in period.get("regions", []):
            place = UK_REGIONS.get(region.get("regionid"))
            if not place:
                continue
            intensity = region.get("intensity") or {}
            mix = sorted(region.get("generationmix") or [], key=lambda m: -(m.get("perc") or 0))
            index = intensity.get("index") or ""
            features.append(point(*place, region.get("shortname"), f"{intensity.get('forecast')} gCO₂/kWh · {index}",
                url="https://carbonintensity.org.uk/",
                **{"Carbon intensity (gCO₂/kWh)": intensity.get("forecast"), "Level": index,
                   "Generation mix": ", ".join(f"{m['fuel']} {m['perc']:.0f}%" for m in mix if m.get("perc")),
                   "Period (UTC)": f"{period.get('from')} – {period.get('to')}", "_color": INTENSITY_COLORS.get(index, "#7ad3ff")}))
    return collect(features), "Forecast carbon intensity of electricity for each GB region this half hour (National Energy System Operator)."


# --- Power demand: Texas (ERCOT) and US balancing areas (EIA) ---------------------------------
async def ercot(client, *_):
    data = await json_data(client, "https://www.ercot.com/api/1/services/read/dashboards/supply-demand.json")
    actual = [row for row in data.get("data", []) if not row.get("forecast") and row.get("demand")]
    if not actual:
        return [], "ERCOT returned no current reading."
    row = actual[-1]
    demand, capacity = row["demand"], row.get("capacity") or 0
    reserve = capacity - demand
    color = "#ff4d4d" if reserve < 3000 else "#ffc53d" if reserve < 6000 else "#51cf66"
    return collect([point(-99.3, 31.2, "Texas grid (ERCOT)", f"{demand:,} MW demand · {reserve:,} MW spare",
        url="https://www.ercot.com/gridmktinfo/dashboards/supplyanddemand",
        **{"Demand (MW)": demand, "Available capacity (MW)": capacity, "Spare (MW)": reserve, "As of": row.get("timestamp"), "_color": color})]), \
        "Live demand and available capacity on the Texas grid, every 5 minutes."


# Rough centers of the larger US balancing authorities (EIA codes).
BALANCING = {"CISO": (-119.5, 37.0), "ERCO": (-98.5, 31.0), "PJM": (-78.0, 39.8), "MISO": (-91.0, 41.0), "NYIS": (-75.0, 42.8),
    "ISNE": (-71.5, 43.0), "SWPP": (-98.0, 37.5), "SOCO": (-85.5, 32.8), "TVA": (-86.5, 35.6), "FPL": (-80.8, 27.0),
    "FPC": (-82.2, 28.6), "DUK": (-80.5, 35.6), "CPLE": (-78.5, 35.3), "SC": (-80.0, 33.5), "SCEG": (-81.0, 34.0),
    "BPAT": (-120.5, 46.5), "PACW": (-122.8, 44.0), "PACE": (-111.9, 41.0), "PSCO": (-105.0, 39.6), "AZPS": (-112.0, 33.8),
    "SRP": (-111.8, 33.4), "NEVP": (-115.2, 36.6), "LDWP": (-118.3, 34.1), "IPCO": (-115.8, 43.6), "NWMT": (-110.5, 46.8),
    "PNM": (-106.6, 35.1), "TEPC": (-110.9, 32.2), "EPE": (-106.4, 31.8), "PGE": (-122.7, 45.5), "PSEI": (-122.3, 47.5),
    "SCL": (-122.33, 47.62), "AVA": (-117.4, 47.6), "LGEE": (-85.7, 38.0), "AECI": (-92.5, 38.0), "WACM": (-106.0, 41.0),
    "WALC": (-114.0, 34.5), "BANC": (-121.4, 38.6), "IID": (-115.5, 32.9), "TEC": (-82.5, 27.9), "JEA": (-81.7, 30.3),
    "TAL": (-84.3, 30.45), "GVL": (-82.3, 29.65), "SEC": (-82.0, 28.9), "FMPP": (-81.4, 28.5), "TIDC": (-120.8, 37.5),
    "HST": (-80.45, 25.47), "NSB": (-80.95, 29.0)}


async def eia_demand(client, *_):
    key = EIA_KEY or "DEMO_KEY"
    data = await _slow_json(client, "https://api.eia.gov/v2/electricity/rto/region-data/data/", {
        "api_key": key, "frequency": "hourly", "data[0]": "value", "facets[type][]": "D",
        "sort[0][column]": "period", "sort[0][direction]": "desc", "length": 400}, timeout=40)
    latest = {}
    for row in (data.get("response") or {}).get("data", []):
        latest.setdefault(row.get("respondent"), row)
    features = []
    for code, row in latest.items():
        place = BALANCING.get(code)
        value = finite(row.get("value"))
        if not place or value is None:
            continue
        features.append(point(*place, row.get("respondent-name") or code, f"{value:,.0f} MWh demand in hour ending {row.get('period')} UTC",
            url="https://www.eia.gov/electricity/gridmonitor/", **{"Balancing authority": code, "Demand (MWh)": value, "Hour (UTC)": row.get("period")}))
    note = "Hourly electricity demand for US balancing authorities (EIA-930), placed at each area's rough center."
    return collect(features), note + ("" if EIA_KEY else " Using EIA's shared DEMO_KEY; add EIA_API_KEY to .env for a reliable quota.")


# --- RIPE Atlas probes -------------------------------------------------------------------------
async def ripe_atlas(client, *_):
    base = "https://atlas.ripe.net/api/v2/probes/"
    params = {"status": 1, "page_size": 500, "fields": "id,geometry,country_code,asn_v4,description"}
    first = await _slow_json(client, base, params, timeout=40)
    pages = math.ceil((first.get("count") or 0) / 500)
    gate = asyncio.Semaphore(3)

    async def page(number):
        async with gate:
            for attempt in range(3):  # RIPE throttles bursts; back off and retry
                try:
                    return await _slow_json(client, base, {**params, "page": number}, timeout=40)
                except Exception:
                    await asyncio.sleep(2 + 3 * attempt)
            return {}

    rest = await asyncio.gather(*(page(n) for n in range(2, pages + 1)))
    features = []
    for chunk in [first, *rest]:
        for probe in chunk.get("results", []):
            coords = (probe.get("geometry") or {}).get("coordinates") or []
            if len(coords) < 2:
                continue
            features.append(point(coords[0], coords[1], f"RIPE Atlas probe {probe['id']}", f"Connected · {probe.get('country_code') or ''} · AS{probe.get('asn_v4') or '?'}",
                url=f"https://atlas.ripe.net/probes/{probe['id']}/", **{"Network (ASN)": probe.get("asn_v4"), "Country": probe.get("country_code"),
                "Description": probe.get("description")}))
    return collect(features), "Connected RIPE Atlas internet-measurement probes; positions are rounded by their hosts."


# --- Airports (OurAirports) --------------------------------------------------------------------
async def airports(client, *_):
    response = await client.http.get("https://davidmegginson.github.io/ourairports-data/airports.csv", timeout=60)
    response.raise_for_status()
    features = []
    for row in csv.DictReader(io.StringIO(response.text)):
        kind = row.get("type")
        if kind not in ("large_airport", "medium_airport"):
            continue
        large = kind == "large_airport"
        features.append(point(row.get("longitude_deg"), row.get("latitude_deg"), row.get("name"),
            f"{'Large' if large else 'Medium'} airport · {row.get('municipality') or ''} {row.get('iso_country') or ''}".strip(),
            url=safe_link(row.get("home_link")) or safe_link(row.get("wikipedia_link")) or f"https://ourairports.com/airports/{row.get('ident')}/",
            **{"ICAO / ident": row.get("ident"), "IATA": row.get("iata_code") or None, "Elevation (ft)": finite(row.get("elevation_ft")),
               "Scheduled service": row.get("scheduled_service") == "yes", "_color": "#ffffff" if large else "#b8c7d1"}))
    return collect(features), "Large and medium airports worldwide from OurAirports (public domain)."


# --- Street crime (England, Wales, Northern Ireland) ------------------------------------------
CRIME_COLORS = {"violent-crime": "#ff4d4d", "robbery": "#ff4d4d", "burglary": "#ff9f43", "vehicle-crime": "#ffc53d",
                "anti-social-behaviour": "#c3a6ff", "drugs": "#7ad3ff", "shoplifting": "#9be7a5"}


async def uk_crime(client, lat, lon):
    if not (49.8 < lat < 55.9 and -8.2 < lon < 1.8):
        return [], "Street-level crime is published for England, Wales and Northern Ireland only."
    rows = await _slow_json(client, "https://data.police.uk/api/crimes-street/all-crime", {"lat": f"{lat:.4f}", "lng": f"{lon:.4f}"}, timeout=40)
    features = []
    month = None
    for row in rows[:4000]:
        place = row.get("location") or {}
        category = row.get("category") or "other-crime"
        month = row.get("month") or month
        outcome = (row.get("outcome_status") or {}).get("category")
        features.append(point(place.get("longitude"), place.get("latitude"), category.replace("-", " ").capitalize(),
            (place.get("street") or {}).get("name") or "", url="https://www.police.uk/",
            **{"Month": row.get("month"), "Outcome": outcome, "_color": CRIME_COLORS.get(category, "#d0d8de")}))
    return collect(features), f"Crimes reported within one mile of the map center in {month or 'the latest month'}; positions are snapped to nearby streets for privacy (data.police.uk)."


# --- France fuel prices ------------------------------------------------------------------------
async def france_fuel(client, *_):
    rows = await _slow_json(client, "https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/prix-des-carburants-en-france-flux-instantane-v2/exports/json",
        {"select": "id,adresse,ville,geom,gazole_prix,sp95_prix,sp98_prix,e10_prix,gazole_maj"}, timeout=60)
    diesel = sorted(p for p in (finite(r.get("gazole_prix")) for r in rows) if p)
    low, high = (diesel[len(diesel) // 3], diesel[2 * len(diesel) // 3]) if diesel else (0, 0)
    features = []
    for row in rows:
        geom = row.get("geom") or {}
        price = finite(row.get("gazole_prix"))
        color = "#8aa0ad" if price is None else "#51cf66" if price <= low else "#ffd43b" if price <= high else "#ff7a3d"
        features.append(point(geom.get("lon"), geom.get("lat"), row.get("adresse") or "Fuel station",
            f"{row.get('ville') or ''} · diesel {price:.3f} €/L" if price else row.get("ville") or "",
            url="https://www.prix-carburants.gouv.fr/",
            **{"Diesel (€/L)": price, "SP95 (€/L)": finite(row.get("sp95_prix")), "SP98 (€/L)": finite(row.get("sp98_prix")),
               "E10 (€/L)": finite(row.get("e10_prix")), "Diesel updated": row.get("gazole_maj"), "_color": color}))
    return collect(features), f"Live pump prices at French fuel stations. Green is the cheapest third for diesel (≤ {low:.3f} €/L), orange the dearest."


# --- Keyed layers ------------------------------------------------------------------------------
async def purpleair(client, lat, lon):
    half = 0.6
    data = json.loads(await client.read("https://api.purpleair.com/v1/sensors", {
        "fields": "name,latitude,longitude,pm2.5_10minute,last_seen", "location_type": 0, "max_age": 3600,
        "nwlng": lon - half, "nwlat": lat + half, "selng": lon + half, "selat": lat - half}, headers={"X-API-Key": PURPLEAIR_KEY}))
    fields = data.get("fields") or []
    features = []
    for values in data.get("data") or []:
        row = dict(zip(fields, values))
        pm = finite(row.get("pm2.5_10minute"))
        features.append(point(row.get("longitude"), row.get("latitude"), row.get("name") or f"Sensor {row.get('sensor_index')}",
            f"PM2.5 {pm:.1f} µg/m³" if pm is not None else "PurpleAir sensor", url=f"https://map.purpleair.com/?select={row.get('sensor_index')}",
            **{"PM2.5, 10-min (µg/m³)": pm, "_color": _pm25_color(pm)}))
    return collect(features), "Outdoor PurpleAir sensors within about 60 km of the map center (10-minute PM2.5)."


async def ebird(client, lat, lon):
    rows = json.loads(await client.read("https://api.ebird.org/v2/data/obs/geo/recent",
        {"lat": f"{lat:.3f}", "lng": f"{lon:.3f}", "dist": 25, "back": 3, "maxResults": 1000}, headers={"X-eBirdApiToken": EBIRD_KEY}))
    features = [point(r.get("lng"), r.get("lat"), r.get("comName"), f"{r.get('howMany') or 'Some'} seen · {r.get('locName') or ''}",
        url=f"https://ebird.org/checklist/{r.get('subId')}" if r.get("subId") else None,
        **{"Species": r.get("sciName"), "Count": r.get("howMany"), "Seen": r.get("obsDt"), "Place": r.get("locName")}) for r in rows]
    return collect(features), "Bird sightings reported to eBird in the last 3 days within 25 km of the map center (Cornell Lab of Ornithology)."


async def charge_points(client, lat, lon):
    rows = json.loads(await client.read("https://api.openchargemap.io/v3/poi", {"latitude": f"{lat:.4f}", "longitude": f"{lon:.4f}",
        "distance": 25, "distanceunit": "KM", "maxresults": 1000, "compact": "true", "verbose": "false", "key": OCM_KEY}))
    features = []
    for row in rows:
        place = row.get("AddressInfo") or {}
        power = max((finite(c.get("PowerKW")) or 0 for c in row.get("Connections") or []), default=0)
        features.append(point(place.get("Longitude"), place.get("Latitude"), place.get("Title"),
            f"EV charging · {row.get('NumberOfPoints') or '?'} points" + (f" · up to {power:.0f} kW" if power else ""),
            url=f"https://map.openchargemap.io/?id={row.get('ID')}",
            **{"Charge points": row.get("NumberOfPoints"), "Max power (kW)": power or None, "Cost": row.get("UsageCost"),
               "Town": place.get("Town"), "_color": "#5ee08a" if power >= 50 else "#9ef0ff"}))
    return collect(features), "EV charging locations within 25 km of the map center from Open Charge Map. Green: rapid (50 kW+)."


async def cell_towers(client, lat, lon):
    half_lat = 0.009
    half_lon = 0.009 / max(0.2, math.cos(math.radians(lat)))
    data = json.loads(await client.read("https://opencellid.org/cell/getInArea", {"key": OPENCELLID_KEY,
        "BBOX": f"{lat - half_lat:.5f},{lon - half_lon:.5f},{lat + half_lat:.5f},{lon + half_lon:.5f}", "format": "json", "limit": 1000}))
    colors = {"LTE": "#7ad3ff", "NR": "#ff9df5", "UMTS": "#ffd43b", "GSM": "#ff9f43"}
    features = [point(c.get("lon"), c.get("lat"), f"{c.get('radio')} cell {c.get('cellid')}", f"MCC {c.get('mcc')} · MNC {c.get('mnc')}",
        **{"Radio": c.get("radio"), "Area code": c.get("lac") or c.get("area"), "Range (m)": c.get("range"), "Samples": c.get("samples"),
           "_color": colors.get(c.get("radio"), "#d0d8de")}) for c in data.get("cells", [])]
    return collect(features), "Cell towers (estimated positions) within about 1 km of the map center, from OpenCelliD (CC BY-SA 4.0)."


async def reliefweb(client, *_):
    data = await json_data(client, "https://api.reliefweb.int/v2/disasters", {"appname": RELIEFWEB_APPNAME, "profile": "list",
        "preset": "latest", "limit": 200, "filter[field]": "status", "filter[value]": "ongoing",
        "fields[include][]": ["name", "primary_country", "primary_type", "date", "url_alias", "status"]})
    features = []
    for item in data.get("data", []):
        fields = item.get("fields") or {}
        country = fields.get("primary_country") or {}
        place = country.get("location") or {}
        features.append(point(place.get("lon"), place.get("lat"), fields.get("name"), (fields.get("primary_type") or {}).get("name") or "Disaster",
            url=safe_link(fields.get("url_alias")) or "https://reliefweb.int/disaster", **{"Country": country.get("name"),
            "Started": (fields.get("date") or {}).get("event"), "Status": fields.get("status")}))
    return collect(features), "Ongoing disasters tracked by UN OCHA's ReliefWeb, placed at the main affected country."


# --- Country facts (World Bank) -----------------------------------------------------------------
ISO3 = {"Democratic Republic of the Congo": "COD", "Somalia": "SOM", "Bahamas": "BHS", "Venezuela": "VEN", "Puerto Rico": "PRI",
    "Côte d'Ivoire": "CIV", "Republic of the Congo": "COG", "Kingdom of eSwatini": "SWZ", "Palestine": "PSE", "The Gambia": "GMB",
    "Vietnam": "VNM", "Dem. Rep. Korea": "PRK", "Republic of Korea": "KOR", "Kyrgyzstan": "KGZ", "Iran": "IRN", "Syria": "SYR",
    "Turkey": "TUR", "Slovakia": "SVK", "Czech Republic": "CZE", "Yemen": "YEM", "Egypt": "EGY"}
INDICATORS = {"SP.POP.TOTL": "Population", "NY.GDP.MKTP.CD": "GDP (US$)", "NY.GDP.PCAP.CD": "GDP per person (US$)",
    "SP.DYN.LE00.IN": "Life expectancy (years)", "EG.ELC.ACCS.ZS": "Access to electricity (%)", "IT.NET.USER.ZS": "Internet users (%)"}


def _compact(value):
    for size, suffix in ((1e12, " trillion"), (1e9, " billion"), (1e6, " million")):
        if abs(value) >= size:
            return f"{value / size:.2f}{suffix}"
    return f"{value:,.0f}" if abs(value) >= 100 else f"{value:.1f}"


async def country_facts(client, name):
    countries = await client.cached(("wb-countries",), 7 * 86400, lambda: _slow_json(client, "https://api.worldbank.org/v2/country",
        {"format": "json", "per_page": 400}, timeout=40))
    by_name = {row["name"]: row for row in countries[1] if row["region"]["value"] != "Aggregates"}
    by_iso = {row["id"]: row for row in by_name.values()}
    row = by_name.get(name) or by_iso.get(ISO3.get(name, ""))
    if not row:
        return None
    codes = ";".join(INDICATORS)
    data = await client.cached(("wb-facts", row["id"]), 86400, lambda: _slow_json(client,
        f"https://api.worldbank.org/v2/country/{row['id']}/indicator/{codes}", {"source": 2, "format": "json", "mrnev": 1, "per_page": 50}, timeout=40))
    facts = []
    for item in (data[1] if len(data) > 1 and data[1] else []):
        value = finite(item.get("value"))
        if value is not None:
            facts.append({"label": INDICATORS.get(item["indicator"]["id"], item["indicator"]["value"]), "value": _compact(value), "year": item.get("date")})
    try:
        displaced = (await refugee_totals(client)).get(row["id"])
    except Exception:
        displaced = None
    if displaced:
        out, hosted, idps, year = displaced
        for label, value in (("Refugees from here", out), ("Refugees hosted", hosted), ("Displaced inside", idps)):
            if value:
                facts.append({"label": label, "value": _compact(value), "year": str(year)})
    order = list(INDICATORS.values()) + ["Refugees from here", "Refugees hosted", "Displaced inside"]
    facts.sort(key=lambda fact: order.index(fact["label"]) if fact["label"] in order else 99)
    return {"name": row["name"], "iso3": row["id"], "capital": row.get("capitalCity") or None,
            "income": (row.get("incomeLevel") or {}).get("value"), "facts": facts,
            "url": f"https://data.worldbank.org/country/{row['iso2Code'].lower()}"}


# --- Refugees (UNHCR) for the country card -----------------------------------------------------
async def refugee_totals(client):
    """ISO3 -> (refugees from, refugees hosted, internally displaced, year), for the latest year published."""
    async def load():
        for year in (datetime.now(UTC).year - 1, datetime.now(UTC).year - 2):
            origin, hosted = await asyncio.gather(
                json_data(client, "https://api.unhcr.org/population/v1/population/", {"year": year, "coo_all": "true", "limit": 400}),
                json_data(client, "https://api.unhcr.org/population/v1/population/", {"year": year, "coa_all": "true", "limit": 400}))
            if origin.get("items"):
                table = {}
                for row in origin["items"]:
                    table.setdefault(row.get("coo_iso"), [None, None, None, year])
                    table[row["coo_iso"]][0] = finite(row.get("refugees"))
                    table[row["coo_iso"]][2] = finite(row.get("idps"))
                for row in hosted.get("items") or []:
                    table.setdefault(row.get("coa_iso"), [None, None, None, year])[1] = finite(row.get("refugees"))
                return table
        return {}
    return await client.cached(("unhcr",), 7 * 86400, load)
