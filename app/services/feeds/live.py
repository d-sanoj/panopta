"""Live public feeds without keys: more live-video cameras, alerts, balloons, outages, sensors,
ships and airport delays. Optional 511 camera feeds (free developer keys) are at the end."""

import asyncio
import json
import math
import os
import re
import sqlite3
import xml.etree.ElementTree as ET
from datetime import UTC, datetime, timedelta
from pathlib import Path
from time import time

from app.services.feeds import route_table
from app.services.feeds.geo import collect, finite, json_data, point, safe_link, shape, ais_ship_type
from app.services.feeds.http import FeedError

ROOT = Path(__file__).resolve().parents[3]
CACHE = ROOT / ".cache"
NWS_HEADERS = {"User-Agent": "Panopta (local viewer)", "Accept": "application/geo+json"}


# Per-feature colors (the map reads "_color"; keys starting with "_" stay out of cards).
LEVEL_COLORS = {"red": "#ff4d4d", "orange": "#ff9f43", "yellow": "#ffd43b", "green": "#51cf66"}
SEVERITY_COLORS = {"Extreme": "#ff3b6b", "Severe": "#ff7a3d", "Moderate": "#ffc53d", "Minor": "#7ad3ff"}


def _pm25_color(value):
    """US EPA PM2.5 bands (µg/m³); grey for a sensor with no current reading (it must not break the layer)."""
    if value is None:
        return "#8aa0ad"
    for limit, color in ((9, "#51cf66"), (35.4, "#ffd43b"), (55.4, "#ff9f43"), (125.4, "#ff4d4d"), (225.4, "#b05cff")):
        if value <= limit:
            return color
    return "#8b1e3f"


def _now():
    return datetime.now(UTC)


def _parse_time(value):
    try:
        moment = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


# --- Maryland live cameras --------------------------------------------------------------------
MARYLAND_HOST = re.compile(r"strmr\d{1,2}\.sha\.maryland\.gov")


async def maryland_cameras(client, *_):
    rows = await json_data(client, "https://chart.maryland.gov/DataFeeds/GetCamerasJson")
    features = []
    for row in rows:
        host, ident = str(row.get("cctvIp") or ""), str(row.get("id") or "")
        if row.get("commMode") != "ONLINE" or not MARYLAND_HOST.fullmatch(host) or not re.fullmatch(r"[0-9a-f]{16,40}", ident):
            continue
        features.append(point(row.get("lon"), row.get("lat"), row.get("description") or row.get("name"),
            "Maryland CHART · public live camera", url=safe_link(row.get("publicVideoURL")) or "https://chart.maryland.gov/",
            **{"Live HLS": f"https://{host}/rtplive/{ident}/playlist.m3u8", "Mile post": finite(row.get("milePost"))}))
    return collect(features), "Maryland CHART traffic cameras with live video."


# --- US weather alerts (NWS) ------------------------------------------------------------------
ZONES = CACHE / "nws-zones"
_zone_lock = asyncio.Semaphore(10)


def _thin(ring, limit=300):
    """Round a polygon ring to about 100 m and keep at most `limit` points."""
    step = max(1, math.ceil(len(ring) / limit))
    out = [[round(x, 3), round(y, 3)] for x, y in ring[::step]]
    if out[0] != out[-1]:
        out.append(out[0])
    return out


def _polygons(geometry):
    if not geometry:
        return []
    if geometry["type"] == "Polygon":
        return [[_thin(ring) for ring in geometry["coordinates"][:1]]]
    if geometry["type"] == "MultiPolygon":
        return [[_thin(poly[0])] for poly in geometry["coordinates"]]
    return []


async def _zone(client, url):
    """Polygons of one forecast or county zone, kept on disk: zone shapes rarely change."""
    match = re.fullmatch(r"https://api\.weather\.gov/zones/(forecast|county|fire)/([A-Z]{2}[CZ]\d{3})", url)
    if not match:
        return []
    path = ZONES / f"{match[1]}-{match[2]}.json"
    if path.exists():
        return json.loads(path.read_text())
    async with _zone_lock:
        try:
            data = json.loads(await client.read(url, headers=NWS_HEADERS))
        except Exception:  # noqa: BLE001 - one missing zone should not drop the layer
            return []
    shapes = _polygons(data.get("geometry"))
    ZONES.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(shapes))
    return shapes


async def nws_alerts(client, *_):
    data = json.loads(await client.read("https://api.weather.gov/alerts/active?status=actual",
        headers=NWS_HEADERS, max_bytes=40_000_000))
    alerts = data.get("features", [])
    zone_urls = {url for alert in alerts if not alert.get("geometry") for url in alert["properties"].get("affectedZones", [])[:60]}
    zones = dict(zip(zone_urls, await asyncio.gather(*(_zone(client, url) for url in zone_urls))))
    features = []
    for alert in alerts:
        p = alert["properties"]
        shapes = _polygons(alert.get("geometry")) or [poly for url in p.get("affectedZones", [])[:60] for poly in zones.get(url, [])]
        if not shapes:
            continue
        geometry = {"type": "MultiPolygon", "coordinates": shapes}
        features.append(shape(geometry, p.get("event"), p.get("areaDesc"), url=f"https://alerts.weather.gov/search?id={p.get('id', '')}"
            if p.get("id") else "https://alerts.weather.gov/",
            **{"Severity": p.get("severity"), "Urgency": p.get("urgency"), "Headline": p.get("headline"),
               "Expires": p.get("expires"), "Issued by": p.get("senderName"), "Instruction": p.get("instruction"),
               "_color": SEVERITY_COLORS.get(p.get("severity"), "#9aa5b1")}))
    return collect(features), "Active US National Weather Service alerts, drawn over their warning areas."


# --- Global disasters (GDACS) -----------------------------------------------------------------
GDACS_TYPES = {"EQ": "Earthquake", "TC": "Tropical cyclone", "FL": "Flood", "VO": "Volcano", "DR": "Drought", "WF": "Wildfire"}


_gdacs_last = {}  # event type -> last good response; GDACS often takes 10-40 s per type


async def gdacs(client, *_):
    async def one(kind):
        try:
            response = await client.http.get("https://www.gdacs.org/gdacsapi/api/events/geteventlist/MAP",
                params={"eventtype": kind}, timeout=60)
            response.raise_for_status()
            _gdacs_last[kind] = response.json() if response.content else {"features": []}
        except Exception:  # noqa: BLE001 - keep this type's previous events; other types still show
            pass
        return _gdacs_last.get(kind, {"features": []})
    results = await asyncio.gather(*(one(kind) for kind in GDACS_TYPES))
    features = []
    for data in results:
        for row in data.get("features", []):
            p = row.get("properties") or {}
            if row.get("geometry", {}).get("type") != "Point":
                continue
            level = p.get("alertlevel") or "Unknown"
            features.append(shape(row["geometry"], p.get("name") or GDACS_TYPES.get(p.get("eventtype"), "Event"),
                f"{level} alert · {GDACS_TYPES.get(p.get('eventtype'), p.get('eventtype'))}", url=(p.get("url") or {}).get("report"),
                **{"Alert level": level, "Severity": (p.get("severitydata") or {}).get("severitytext"),
                   "Country": p.get("country"), "From (UTC)": p.get("fromdate"), "To (UTC)": p.get("todate"),
                   **({"_event_id": f"{p['eventtype']}-{p['eventid']}-{p['episodeid']}"} if p.get("eventtype") and p.get("eventid") and p.get("episodeid") else {}),
                   "_color": LEVEL_COLORS.get(level.lower(), "#9aa5b1")}))
    if not features and not any(data.get("features") for data in results):
        raise FeedError("GDACS returned no events.")
    return collect(features), "Current GDACS disaster alerts. Green, orange and red show the expected humanitarian impact."


# --- Tsunami messages -------------------------------------------------------------------------
ATOM = {"a": "http://www.w3.org/2005/Atom", "geo": "http://www.w3.org/2003/01/geo/wgs84_pos#"}


async def tsunami(client, *_):
    features = []
    for center, feed in (("NTWC, Palmer AK", "PAAQ"), ("PTWC, Honolulu", "PHEB")):
        try:
            root = ET.fromstring(await client.read(f"https://www.tsunami.gov/events/xml/{feed}Atom.xml"))
        except Exception:  # noqa: BLE001 - the other center still shows
            continue
        for entry in root.findall("a:entry", ATOM):
            node = entry.find("a:summary", ATOM)
            summary = " ".join(" ".join(node.itertext()).split()) if node is not None else ""
            def field(label):
                match = re.search(rf"{label}:\s*(.+?)\s*(?=Bulletin Issue Time:|Preliminary Magnitude:|Lat/Lon:|Affected Region:|Note:|Definition:|View bulletin|$)", summary)
                value = match[1].strip(" *") if match else ""
                return None if not value or value.endswith(":") else value
            fields = {"Category": field("Category"), "Preliminary Magnitude": field("Preliminary Magnitude")}
            note = field("Note")
            bulletin = next((link.get("href") for link in entry.findall("a:link", ATOM) if link.get("href", "").endswith(".txt")), None)
            features.append(point(entry.findtext("geo:long", namespaces=ATOM), entry.findtext("geo:lat", namespaces=ATOM),
                entry.findtext("a:title", namespaces=ATOM), f"{fields['Category'] or 'Message'} · {center}",
                url=bulletin or "https://www.tsunami.gov/",
                **{"Category": fields["Category"], "Magnitude": fields["Preliminary Magnitude"],
                   "Issued (UTC)": entry.findtext("a:updated", namespaces=ATOM), "Note": note and note[:300]}))
    return collect(features), "Latest tsunami messages from the US Tsunami Warning Centers. Most are information statements with no threat."


# --- Volcano alerts (USGS) --------------------------------------------------------------------
_volcano_places = {"at": 0.0, "rows": {}}


async def volcanoes(client, *_):
    if time() - _volcano_places["at"] > 86400:
        rows = await json_data(client, "https://volcanoes.usgs.gov/vsc/api/volcanoApi/volcanoesGVP")
        _volcano_places.update(at=time(), rows={str(row.get("vnum")): row for row in rows})
    elevated = await json_data(client, "https://volcanoes.usgs.gov/hans-public/api/volcano/getElevatedVolcanoes")
    features = []
    for row in elevated:
        place = _volcano_places["rows"].get(str(row.get("vnum")), {})
        features.append(point(place.get("longitude"), place.get("latitude"), row.get("volcano_name"),
            f"{row.get('alert_level', '').title()} · aviation {row.get('color_code', '').title()}", url=row.get("notice_url"),
            **{"Alert level": row.get("alert_level"), "Aviation color code": row.get("color_code"),
               "Observatory": row.get("obs_fullname"), "Latest notice (UTC)": row.get("sent_utc"), "Elevation (m)": place.get("elevation_m"),
               "_color": LEVEL_COLORS.get(str(row.get("color_code", "")).lower(), "#ff9248")}))
    return collect(features), "US volcanoes above normal alert level (advisory, watch or warning)."


# --- Weather balloons (SondeHub) --------------------------------------------------------------
async def sondes(client, *_):
    data = await json_data(client, "https://api.v2.sondehub.org/sondes")
    cutoff = _now() - timedelta(hours=3)
    features = []
    for serial, row in data.items():
        moment = _parse_time(row.get("datetime"))
        if not moment or moment < cutoff:
            continue
        alt = finite(row.get("alt"))
        climb = finite(row.get("vel_v"))
        heading = finite(row.get("heading"))
        features.append(point(row.get("lon"), row.get("lat"), f"Radiosonde {serial}",
            f"{row.get('type') or 'Weather balloon'} · {'rising' if (climb or 0) > 0.5 else 'falling' if (climb or 0) < -0.5 else 'level'}",
            url=f"https://sondehub.org/{serial}",
            **{"Altitude (m)": alt and round(alt), "Vertical speed (m/s)": climb and round(climb, 1),
               "Track (°)": heading if heading is not None and (finite(row.get("vel_h")) or 0) > 1 else None,
               "Ground speed (m/s)": finite(row.get("vel_h")) and round(row["vel_h"], 1),
               "Temperature (°C)": finite(row.get("temp")), "Frequency (MHz)": finite(row.get("frequency")),
               "Heard by": row.get("uploader_callsign"), "Last fix (UTC)": moment.isoformat(timespec="seconds")}))
    return collect(features), "Weather balloons heard by volunteer SondeHub receivers in the last 3 hours."


# --- Internet outages (IODA) ------------------------------------------------------------------
COUNTRY_ALIASES = {"Czechia": "Czech Republic", "Russia": "Russian Federation", "South Korea": "Republic of Korea",
    "North Korea": "Dem. Rep. Korea", "Laos": "Lao PDR", "Eswatini": "Kingdom of eSwatini", "Gambia": "The Gambia",
    "Brunei": "Brunei Darussalam", "DR Congo": "Democratic Republic of the Congo", "Congo": "Republic of the Congo",
    "Ivory Coast": "Côte d'Ivoire", "Cote d'Ivoire": "Côte d'Ivoire", "United States of America": "United States",
    "Republic of the Congo": "Republic of the Congo", "Democratic Republic of Congo": "Democratic Republic of the Congo",
    "Bosnia and Herz.": "Bosnia and Herzegovina", "Macedonia": "North Macedonia", "Turkiye": "Turkey", "Türkiye": "Turkey"}
_centroids = {}


def _country_centers():
    if _centroids:
        return _centroids
    data = json.loads((ROOT / "app" / "data" / "countries.geojson").read_text())
    for feature in data["features"]:
        geometry = feature["geometry"]
        rings = [geometry["coordinates"][0]] if geometry["type"] == "Polygon" else [poly[0] for poly in geometry["coordinates"]]
        ring = max(rings, key=len)  # the main landmass
        xs, ys = [p[0] for p in ring], [p[1] for p in ring]
        _centroids[feature["properties"]["name"]] = [(min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2]
    return _centroids


async def outages(client, *_):
    until = int(time())
    data = await json_data(client, "https://api.ioda.inetintel.cc.gatech.edu/v2/outages/alerts",
        {"from": until - 6 * 3600, "until": until, "limit": 3000})
    centers = _country_centers()
    countries = {}
    for alert in data.get("data") or []:
        entity = alert.get("entity") or {}
        attrs = entity.get("attrs") or {}
        if entity.get("type") == "country":
            name = entity.get("name")
        elif entity.get("type") == "region":
            name = attrs.get("country_name")
        else:
            continue
        name = COUNTRY_ALIASES.get(name, name)
        if name not in centers:
            continue
        entry = countries.setdefault(name, {"levels": set(), "regions": set(), "sources": set(), "latest": 0, "national": False})
        entry["levels"].add(alert.get("level"))
        entry["sources"].add(alert.get("datasource"))
        entry["latest"] = max(entry["latest"], alert.get("time") or 0)
        if entity.get("type") == "region":
            entry["regions"].add(entity.get("name"))
        else:
            entry["national"] = True
    features = []
    for name, entry in countries.items():
        level = "Critical" if "critical" in entry["levels"] else "Warning"
        lon, lat = centers[name]
        regions = sorted(filter(None, entry["regions"]))
        features.append(point(lon, lat, f"Internet outage signal: {name}",
            f"{level} · {'national' if entry['national'] else f'{len(regions)} region(s)'}",
            url="https://ioda.inetintel.cc.gatech.edu/dashboard",
            **{"Level": level, "Regions": ", ".join(regions[:12]) + ("…" if len(regions) > 12 else "") or None,
               "Signals": ", ".join(sorted(filter(None, entry["sources"]))),
               "Latest alert (UTC)": datetime.fromtimestamp(entry["latest"], UTC).isoformat(timespec="minutes") if entry["latest"] else None,
               "_color": "#ff4d4d" if level == "Critical" else "#ffb347"}))
    return collect(features), "Countries with IODA internet-connectivity alerts in the last 6 hours. Alerts are automatic signals, not confirmed outages."


# --- Radiation (Safecast) ---------------------------------------------------------------------
async def radiation(client, *_):
    since = (_now() - timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = await json_data(client, "https://api.safecast.org/measurements.json", {"captured_after": since, "per_page": 1000})
    latest = {}
    for row in rows:
        key = row.get("device_id") or (round(finite(row.get("latitude")) or 0, 3), round(finite(row.get("longitude")) or 0, 3))
        if key not in latest or str(row.get("captured_at")) > str(latest[key].get("captured_at")):
            latest[key] = row
    features = []
    for row in latest.values():
        value, unit = finite(row.get("value")), row.get("unit")
        if value is None:
            continue
        # Safecast's bGeigie units read 334 counts per minute per µSv/h of Cs-137.
        dose = round(value / 334, 3) if unit == "cpm" else None
        features.append(point(row.get("longitude"), row.get("latitude"), f"{value:g} {unit}",
            f"≈ {dose} µSv/h" if dose is not None else "Safecast reading",
            url=f"https://map.safecast.org/?y={row.get('latitude')}&x={row.get('longitude')}&z=14",
            **{"Reading": f"{value:g} {unit}", "Approx. dose (µSv/h)": dose, "Device": row.get("device_id"),
               "Captured (UTC)": row.get("captured_at")}))
    return collect(features), "Latest Safecast radiation reading per device in the last 24 hours. Dose is an approximation for Cs-137."


# --- Air quality sensors (Sensor.Community) ---------------------------------------------------
async def air_sensors(client, *_):
    rows = await json_data(client, "https://data.sensor.community/static/v2/data.dust.min.json")
    latest = {}
    for row in rows:
        place = row.get("location") or {}
        if str(place.get("indoor")) == "1":
            continue
        values = {item.get("value_type"): finite(item.get("value")) for item in row.get("sensordatavalues", [])}
        pm25, pm10 = values.get("P2"), values.get("P1")
        if pm25 is None or not 0 <= pm25 < 1000:
            continue
        key = place.get("id")
        if key not in latest or str(row.get("timestamp")) > latest[key][0]:
            latest[key] = (str(row.get("timestamp")), place, pm25, pm10)
    features = [point(place.get("longitude"), place.get("latitude"), f"PM2.5 {pm25:g} µg/m³", f"Sensor.Community · {place.get('country') or ''}",
        url=f"https://maps.sensor.community/#13/{place.get('latitude')}/{place.get('longitude')}",
        **{"PM2.5 (µg/m³)": pm25, "PM10 (µg/m³)": pm10, "Updated (UTC)": stamp, "_color": _pm25_color(pm25)})
        for stamp, place, pm25, pm10 in latest.values()]
    return collect(features), "Citizen outdoor particulate sensors, 5-minute averages. Low-cost sensors read high in fog and humidity."


# --- Norway ships (Kystverket AIS) ------------------------------------------------------------
async def norway_ships(client, *_):
    data = json.loads(await client.read("https://kystdatahuset.kystverket.no/ws/api/ais/realtime/geojson", max_bytes=30_000_000))
    cutoff = _now() - timedelta(minutes=30)
    features = []
    for row in data.get("features", []):
        coords = (row.get("geometry") or {}).get("coordinates") or []
        p = row.get("properties") or {}
        moment = _parse_time(p.get("date_time_utc"))
        if not coords or not moment or moment < cutoff:
            continue
        lon, lat = coords[-1][:2]
        name = re.sub(r"\s*\[\d+%\]\s*$", "", str(p.get("ship_name") or "")).strip() or f"MMSI {p.get('mmsi')}"
        course = finite(p.get("cog"))
        features.append(point(lon, lat, name, f"AIS class {p.get('ais_class') or '?'} · Kystverket",
            url="https://kystdatahuset.no/",
            **{"MMSI": p.get("mmsi"), "Speed (kt)": finite(p.get("speed")),
               "Course (°)": course if course is not None and 0 <= course < 360 and (finite(p.get("speed")) or 0) > 0.5 else None,
               "Destination": (p.get("destination") or "").strip() or None, "Call sign": (p.get("callsign") or "").strip() or None,
               "Length (m)": p.get("length") or None, "Ship type": ais_ship_type(p.get("ship_type")),
               # 511 means "not available" in AIS.
               "Heading (°)": p.get("true_heading") if isinstance(p.get("true_heading"), (int, float)) and 0 <= p["true_heading"] < 360 else None,
               "Observed (UTC)": moment.isoformat(timespec="seconds")}))
    return collect(features), "Ships reporting AIS along the Norwegian coast in the last 30 minutes (Norwegian Coastal Administration, NLOD)."


# --- US airport delays (FAA) ------------------------------------------------------------------
def _airports(path, codes):
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as db:
        marks = ",".join("?" * len(codes))
        rows = db.execute(f"SELECT Iata, Icao, Name, Latitude, Longitude FROM Airport WHERE Iata IN ({marks}) OR Icao IN ({marks})",
            [*codes, *(f"K{code}" for code in codes)]).fetchall()
    found = {}
    for iata, icao, name, lat, lon in rows:
        for code in (iata, (icao or "")[1:] if (icao or "").startswith("K") else None):
            if code and code.upper() in codes:
                found.setdefault(code.upper(), (name, lat, lon))
    return found


async def airport_delays(client, *_):
    root = ET.fromstring(await client.read("https://nasstatus.faa.gov/api/airport-status-information"))
    events = {}
    for kind in root.iter("Delay_type"):
        label = kind.findtext("Name") or "Delay"
        for item in kind.iter():
            code = item.findtext("ARPT")
            if not code or item.tag in ("Delay_type",):
                continue
            reason = (item.findtext("Reason") or "").strip()
            if label == "Airport Closures" and "CLSD TO NON SKED" in reason:
                continue  # standing general-aviation restrictions, not delays
            low, high, average = item.findtext(".//Min"), item.findtext(".//Max"), item.findtext(".//Avg")
            timing = f"{low}–{high}" if low and high else " · ".join(filter(None, [average and f"avg {average}", high and f"max {high}"]))
            detail = " · ".join(filter(None, [reason[:140], timing, item.findtext(".//Trend"),
                item.findtext("End_Time") and f"until {item.findtext('End_Time')}",
                item.findtext("Reopen") and f"reopens {item.findtext('Reopen')}"]))
            events.setdefault(code.upper(), []).append(f"{label}: {detail}" if detail else label)
    if not events:
        return [], f"No FAA delays reported at {root.findtext('Update_Time') or 'the last update'}."
    path = await route_table.ensure(client)
    places = await asyncio.to_thread(_airports, path, set(events)) if path else {}
    features = []
    for code, items in events.items():
        if code not in places:
            continue
        name, lat, lon = places[code]
        features.append(point(lon, lat, f"{code} · {name}", items[0].split(":")[0],
            url="https://nasstatus.faa.gov/", **{f"Status {i + 1}": text for i, text in enumerate(items[:6])}))
    return collect(features), f"FAA National Airspace System status, updated {root.findtext('Update_Time')}."


# --- 511 camera feeds (free developer keys, optional) -----------------------------------------
FIVE_ONE_ONE = {
    "wi511-cameras": ("WI511_API_KEY", "https://511wi.gov", "Wisconsin, US", "511 Wisconsin"),
    "ga511-cameras": ("GA511_API_KEY", "https://511ga.org", "Georgia, US", "511 Georgia"),
    "la511-cameras": ("LA511_API_KEY", "https://511la.org", "Louisiana, US", "511 Louisiana"),
    "on511-cameras": ("ON511_API_KEY", "https://511on.ca", "Ontario, Canada", "Ontario 511"),
}


def key_for(layer_id):
    return os.environ.get(FIVE_ONE_ONE[layer_id][0], "").strip()


def five_one_one(layer_id):
    variable, base, _, name = FIVE_ONE_ONE[layer_id]

    async def load(client, *_):
        rows = await json_data(client, f"{base}/api/v2/get/cameras", {"key": key_for(layer_id), "format": "json"})
        features = []
        for row in rows:
            for view in row.get("Views") or []:
                if str(view.get("Status", "Enabled")).lower() != "enabled":
                    continue
                video = safe_link(view.get("VideoUrl"))
                features.append(point(row.get("Longitude"), row.get("Latitude"), row.get("Location") or row.get("Roadway"),
                    " · ".join(filter(None, [(row.get("Roadway") or "").strip(), row.get("Direction") if row.get("Direction") not in ("Unknown", "None") else None])),
                    url=base, photo=safe_link(view.get("Url")),
                    **{"Live HLS": video if video and video.endswith(".m3u8") else None, "County": row.get("County"), "Region": row.get("Region")}))
        return collect(features), f"{name} cameras; live video where the agency publishes it. Uses your {variable}."
    return load
