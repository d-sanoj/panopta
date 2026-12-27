"""Disasters and natural hazards from public agencies around the world: EU rapid damage mapping, Australian
bush fires, avalanche danger in the Alps and the US, US drought, Japanese and New Zealand earthquakes, New
Zealand volcano alert levels, and (opt-in) North American smoke plumes.

Each loader turns one provider's own format into map features and nothing more; caching, rate limits and
the HTTP route live in the FeedClient and the controller.
"""

import asyncio
import json
import re
from datetime import UTC, datetime, timedelta, timezone
from html import unescape
from xml.etree import ElementTree

from app.services.feeds.datasets import iso, parse_time, switched_on
from app.services.feeds.geo import collect, finite, json_data, point, safe_link, shape
from app.services.feeds.hazards import arcgis
from app.services.feeds.http import FeedError

# --- Copernicus Emergency Management Service: rapid mapping ---------------------------------------------
CEMS_API = "https://rapidmapping.emergency.copernicus.eu/backend/dashboard-api/public-activations-info/"
CEMS_SITE = "https://rapidmapping.emergency.copernicus.eu/"
CEMS_COLORS = {"flood": "#4dabf7", "fire": "#ff6b3d", "wildfire": "#ff6b3d", "earthquake": "#e8590c", "storm": "#9775fa",
               "wind": "#9775fa", "landslide": "#b08968", "volcan": "#e03131", "industrial": "#adb5bd", "humanitarian": "#ffd43b"}
WKT_POINT = re.compile(r"POINT\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)", re.IGNORECASE)


def wkt_point(text):
    match = WKT_POINT.search(str(text or ""))
    return (float(match.group(1)), float(match.group(2))) if match else (None, None)


def _countries(value):
    if isinstance(value, list):
        names = [item.get("name") or item.get("short_name") or "" if isinstance(item, dict) else str(item) for item in value]
        return ", ".join(name for name in names if name)
    return str(value or "")


async def copernicus_activations(client, *_):
    data = await json_data(client, CEMS_API, {"limit": 60, "offset": 0})
    rows = data.get("results") if isinstance(data, dict) else data
    if not isinstance(rows, list):
        raise FeedError("Copernicus rapid mapping did not return a list of activations.")
    features = []
    for row in rows:
        lon, lat = wkt_point(row.get("centroid"))
        category = str(row.get("category") or row.get("eventType") or "Event")
        tint = next((color for word, color in CEMS_COLORS.items() if word in category.lower()), "#ffa94d")
        code = str(row.get("code") or "").strip()
        closed = row.get("closed") in (True, "true", "True", 1)
        features.append(point(lon, lat, row.get("name") or code or "Activation", f"{category} · {_countries(row.get('countries'))}".strip(" ·"),
            url=f"{CEMS_SITE}{code}" if re.fullmatch(r"EMSR\d+", code) else CEMS_SITE,
            _tint=tint, **{"Activation": code or None, "Event": category, "Status": "Closed" if closed else "Active",
                           "Event time": iso(parse_time(row.get("eventTime"))), "Activated": iso(parse_time(row.get("activationTime"))),
                           "Last update": iso(parse_time(row.get("lastUpdate") or row.get("lastUpdateTime"))),
                           "Products": finite(row.get("n_products") or row.get("nProducts"))}))
    return collect(features), "Copernicus EMS rapid mapping activations, newest first, with links to their damage maps. Sensitive activations are withheld by Copernicus."


# --- NSW Rural Fire Service -------------------------------------------------------------------------------
NSW_RFS = "https://www.rfs.nsw.gov.au/feeds/majorIncidents.json"
NSW_LEVELS = {"emergency warning": "#e03131", "watch and act": "#ff922b", "advice": "#ffd43b"}


def rfs_details(description):
    """NSW RFS packs incident details into "KEY: value<br />" lines."""
    details = {}
    for part in re.split(r"<br\s*/?>", str(description or ""), flags=re.IGNORECASE):
        key, _, value = unescape(re.sub(r"<[^>]+>", "", part)).partition(":")
        if value.strip():
            details[key.strip().upper()] = value.strip()
    return details


async def nsw_fires(client, *_):
    data = await json_data(client, NSW_RFS)
    if not isinstance(data, dict) or not isinstance(data.get("features"), list):
        raise FeedError("The NSW Rural Fire Service feed was not GeoJSON.")
    features = []
    for item in data["features"]:
        props = item.get("properties") or {}
        details = rfs_details(props.get("description"))
        level = str(props.get("category") or details.get("ALERT LEVEL") or "Not applicable")
        tint = NSW_LEVELS.get(level.lower(), "#ffa94d")
        common = {"Alert level": level, "Status": details.get("STATUS"), "Type": details.get("TYPE"),
                  "Size": details.get("SIZE"), "Council area": details.get("COUNCIL AREA"),
                  "Responsible agency": details.get("RESPONSIBLE AGENCY"), "Updated": details.get("UPDATED") or props.get("pubDate")}
        geometry = item.get("geometry") or {}
        parts = geometry.get("geometries") if geometry.get("type") == "GeometryCollection" else [geometry]
        title = props.get("title") or "Incident"
        link = safe_link(props.get("link")) or "https://www.rfs.nsw.gov.au/fire-information/fires-near-me"
        for part in parts or []:
            if not isinstance(part, dict):
                continue
            if part.get("type") == "Point":
                features.append(shape(part, title, f"{level} · {details.get('STATUS') or ''}".strip(" ·"), url=link, _tint=tint, **common))
            elif part.get("type") in {"Polygon", "MultiPolygon"}:
                features.append(shape(part, title, "Fire area", url=link, _tint=tint, _fill=0.25, **common))
    return collect(features), "Current incidents from the NSW Rural Fire Service (CC BY 4.0, © State of New South Wales, NSW RFS)."


# --- Avalanche danger ------------------------------------------------------------------------------------
SLF = "https://aws.slf.ch/api/bulletin/caaml/v5/en/geojson"
AVALANCHE_ORG = "https://api.avalanche.org/v2/public/products/map-layer"
DANGER = {"low": 1, "moderate": 2, "considerable": 3, "high": 4, "very_high": 5, "very high": 5}
DANGER_NAMES = {1: "1 · Low", 2: "2 · Moderate", 3: "3 · Considerable", 4: "4 · High", 5: "5 · Very high"}
DANGER_COLORS = {1: "#7fd46b", 2: "#ffe14d", 3: "#ff9f1c", 4: "#f03e3e", 5: "#1a1a1a"}


def slf_level(properties):
    """The highest danger level in an SLF bulletin's ratings (low → 1 ... very_high → 5), or None."""
    ratings = properties.get("dangerRatings")
    if ratings is None:
        bulletin = properties.get("bulletin") if isinstance(properties.get("bulletin"), dict) else {}
        ratings = bulletin.get("dangerRatings")
    levels = [DANGER.get(str(rating.get("mainValue") or "").lower()) for rating in ratings or [] if isinstance(rating, dict)]
    levels = [level for level in levels if level]
    return max(levels) if levels else None


async def _slf(client):
    data = await json_data(client, SLF)
    features = []
    for item in (data or {}).get("features", []):
        props = item.get("properties") or {}
        level = slf_level(props)
        if not level:
            continue
        regions = props.get("regions") or []
        name = props.get("name") or ", ".join(region.get("name", "") for region in regions if isinstance(region, dict))[:160] or "Swiss Alps region"
        features.append(shape(item.get("geometry"), name, f"Danger {DANGER_NAMES[level]}", url="https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/",
            _tint=DANGER_COLORS[level], _fill=0.35, **{"Danger level": DANGER_NAMES[level], "Forecaster": "WSL Institute for Snow and Avalanche Research SLF",
                                                       "Valid from": iso(parse_time((props.get("validTime") or {}).get("startTime") if isinstance(props.get("validTime"), dict) else None))}))
    return collect(features)


async def _avalanche_org(client):
    data = await json_data(client, AVALANCHE_ORG)
    features = []
    for item in (data or {}).get("features", []):
        props = item.get("properties") or {}
        level = finite(props.get("danger_level"))
        if props.get("off_season") or level is None or level < 1:
            continue
        level = int(min(5, level))
        features.append(shape(item.get("geometry"), props.get("name") or "Forecast zone", f"Danger {DANGER_NAMES[level]} · {props.get('center') or ''}".strip(" ·"),
            url=safe_link(props.get("link")) or "https://avalanche.org/", _tint=DANGER_COLORS[level], _fill=0.35,
            **{"Danger level": DANGER_NAMES[level], "Forecaster": props.get("center"), "Travel advice": str(props.get("travel_advice") or "")[:400] or None}))
    return collect(features)


async def avalanche_danger(client, *_):
    swiss, american = await asyncio.gather(_slf(client), _avalanche_org(client), return_exceptions=True)
    if isinstance(swiss, Exception) and isinstance(american, Exception):
        raise FeedError("Neither avalanche service is answering.")
    features = [*([] if isinstance(swiss, Exception) else swiss), *([] if isinstance(american, Exception) else american)]
    note = "Today's avalanche danger: SLF for Switzerland (CC BY 4.0) and avalanche.org forecast zones in the US. Off-season zones are left out."
    if isinstance(swiss, Exception):
        note += " The Swiss bulletin is not available right now."
    if isinstance(american, Exception):
        note += " The US forecasts are not available right now."
    if not features:
        note += " No region has a rating today (outside the winter season)."
    return features, note


# --- US Drought Monitor ----------------------------------------------------------------------------------
USDM = "https://services5.arcgis.com/0OTVzJS4K09zlixn/arcgis/rest/services/USDM_current/FeatureServer/0/query"
DROUGHT = {0: ("D0 · Abnormally dry", "#ffff00"), 1: ("D1 · Moderate drought", "#fcd37f"), 2: ("D2 · Severe drought", "#ffaa00"),
           3: ("D3 · Extreme drought", "#e60000"), 4: ("D4 · Exceptional drought", "#730000")}


async def us_drought(client, *_):
    rows, note = await arcgis(client, USDM, "1=1", "DM,MapDate,ValidStart,ValidEnd")
    features = []
    for row in rows:
        props = row.get("properties") or {}
        category = finite(props.get("DM"))
        if category is None or int(category) not in DROUGHT:
            continue
        name, tint = DROUGHT[int(category)]
        features.append(shape(row.get("geometry"), name, f"Week of {_usdm_date(props.get('ValidStart') or props.get('MapDate')) or ''}".strip(),
            url="https://droughtmonitor.unl.edu/", _tint=tint, _fill=0.4,
            **{"Category": name, "Valid from": _usdm_date(props.get("ValidStart")), "Valid to": _usdm_date(props.get("ValidEnd"))}))
    return collect(features), "This week's US Drought Monitor (National Drought Mitigation Center, USDA and NOAA)." + note


def _usdm_date(value):
    moment = parse_time(value)
    return moment.date().isoformat() if moment else (str(value) if value else None)


# --- Japan: P2PQuake (JMA reports) ---------------------------------------------------------------------
P2PQUAKE = "https://api.p2pquake.net/v2/history"
JST = timezone(timedelta(hours=9))
SHINDO = {10: "1", 20: "2", 30: "3", 40: "4", 45: "5 lower", 46: "5 lower or more", 50: "5 upper", 55: "6 lower", 60: "6 upper", 70: "7"}
SHINDO_COLORS = {10: "#a5d8ff", 20: "#74c0fc", 30: "#69db7c", 40: "#ffd43b", 45: "#ffa94d", 46: "#ffa94d", 50: "#ff922b", 55: "#f03e3e", 60: "#c92a2a", 70: "#862e9c"}
TSUNAMI = {"None": "No tsunami", "Unknown": "Unknown", "Checking": "Being assessed", "NonEffective": "Slight sea-level change",
           "Watch": "Tsunami advisory", "Warning": "Tsunami warning"}


def jst(text):
    try:
        return datetime.strptime(str(text)[:19], "%Y/%m/%d %H:%M:%S").replace(tzinfo=JST).astimezone(UTC)
    except ValueError:
        return None


async def japan_quakes(client, *_):
    data = await json_data(client, P2PQUAKE, {"codes": 551, "limit": 60})
    if not isinstance(data, list):
        raise FeedError("P2PQuake did not return a list.")
    features = []
    for item in data:
        quake = item.get("earthquake") or {}
        centre = quake.get("hypocenter") or {}
        lat, lon = finite(centre.get("latitude")), finite(centre.get("longitude"))
        magnitude, depth = finite(centre.get("magnitude")), finite(centre.get("depth"))
        if lat is None or lat <= -200 or lon is None or lon <= -200:
            continue  # -200 means "not determined yet"
        scale = finite(quake.get("maxScale"))
        shaking = SHINDO.get(int(scale)) if scale and scale > 0 else None
        when = jst(quake.get("time"))
        features.append(point(lon, lat, centre.get("name") or "Earthquake in Japan",
            " · ".join(part for part in (magnitude and magnitude > -1 and f"M {magnitude}", shaking and f"Shindo {shaking}", iso(when)) if part),
            url="https://www.jma.go.jp/bosai/map.html#contents=earthquake_map", _tint=SHINDO_COLORS.get(int(scale or 0), "#ffd43b"),
            **{"Magnitude": magnitude if magnitude is not None and magnitude > -1 else None,
               "Depth (km)": depth if depth is not None and depth >= 0 else None,
               "Strongest shaking (JMA shindo)": shaking, "Tsunami": TSUNAMI.get(quake.get("domesticTsunami"), quake.get("domesticTsunami")),
               "Places that felt it": len(item.get("points") or []) or None, "Event time": iso(when)}))
    return collect(features), "Earthquake reports from the Japan Meteorological Agency, relayed by P2PQuake, newest first."


# --- New Zealand: GeoNet ---------------------------------------------------------------------------------
GEONET = "https://api.geonet.org.nz"
GEONET_HEADERS = {"Accept": "application/vnd.geo+json;version=2"}
VOLCANO_COLORS = {0: "#69db7c", 1: "#ffd43b", 2: "#ffa94d", 3: "#ff6b6b", 4: "#e03131", 5: "#862e9c"}


async def _geonet(client, path, params=None):
    try:
        data = json.loads(await client.read(f"{GEONET}{path}", params, headers=GEONET_HEADERS))
    except ValueError as error:
        raise FeedError("GeoNet answered with something that is not JSON.") from error
    if not isinstance(data, dict) or not isinstance(data.get("features"), list):
        raise FeedError("GeoNet did not return GeoJSON.")
    return data["features"]


async def nz_quakes(client, *_):
    features = []
    for item in await _geonet(client, "/quake", {"MMI": 3}):
        props = item.get("properties") or {}
        magnitude, mmi = finite(props.get("magnitude")), finite(props.get("mmi"))
        public_id = str(props.get("publicID") or "")
        features.append(shape(item.get("geometry"), props.get("locality") or "Earthquake",
            " · ".join(part for part in (magnitude is not None and f"M {magnitude:.1f}", mmi is not None and mmi >= 0 and f"MMI {mmi:.0f}", iso(parse_time(props.get("time")))) if part),
            url=f"https://www.geonet.org.nz/earthquake/{public_id}" if re.fullmatch(r"[\w-]+", public_id) else "https://www.geonet.org.nz/",
            **{"Magnitude": magnitude, "Depth (km)": finite(props.get("depth")), "Felt intensity (MMI)": mmi,
               "Quality": props.get("quality"), "Event time": iso(parse_time(props.get("time")))}))
    return collect(features), "New Zealand earthquakes felt at MMI 3 or more over the last days, from GeoNet (CC BY 3.0 NZ; GeoNet, EQC, GNS Science, LINZ)."


async def nz_volcanoes(client, *_):
    features = []
    for item in await _geonet(client, "/volcano/val"):
        props = item.get("properties") or {}
        level = finite(props.get("level"))
        features.append(shape(item.get("geometry"), props.get("volcanoTitle") or "Volcano",
            f"Alert level {level:.0f} · {props.get('activity') or ''}".strip(" ·") if level is not None else props.get("activity") or "",
            url="https://www.geonet.org.nz/volcano", _tint=VOLCANO_COLORS.get(int(level or 0), "#ffd43b"),
            **{"Volcanic alert level": level, "Aviation colour code": props.get("acc"), "Activity": props.get("activity"),
               "Hazards": props.get("hazards")}))
    return collect(features), "Volcanic alert levels for New Zealand's volcanoes, from GeoNet (CC BY 3.0 NZ)."


# --- NOAA Hazard Mapping System smoke (opt-in) ---------------------------------------------------------------
HMS_SMOKE_ENABLED = switched_on("HMS_SMOKE_ENABLED")
HMS_SMOKE = "https://satepsanone.nesdis.noaa.gov/pub/FIRE/web/HMS/Smoke_Polygons/KML/{y:%Y}/{y:%m}/hms_smoke{y:%Y%m%d}.kml"
SMOKE_COLORS = {"light": "#ced4da", "medium": "#868e96", "heavy": "#495057"}
KML = "{http://www.opengis.net/kml/2.2}"


def smoke_polygons(text):
    try:
        root = ElementTree.fromstring(text)
    except ElementTree.ParseError as error:
        raise FeedError("The smoke file is not valid KML.") from error
    features = []
    for mark in root.iter(f"{KML}Placemark"):
        label = " ".join(filter(None, [mark.findtext(f"{KML}name"), mark.findtext(f"{KML}description"),
                                       " ".join(data.findtext(f"{KML}value") or "" for data in mark.iter(f"{KML}Data"))]))
        density = next((word for word in ("heavy", "medium", "light") if word in label.lower()), "light")
        for polygon in mark.iter(f"{KML}Polygon"):
            coords = polygon.findtext(f".//{KML}outerBoundaryIs/{KML}LinearRing/{KML}coordinates") or ""
            ring = []
            for triple in coords.split():
                parts = triple.split(",")
                if len(parts) >= 2 and finite(parts[0]) is not None and finite(parts[1]) is not None:
                    ring.append([round(float(parts[0]), 4), round(float(parts[1]), 4)])
            if len(ring) >= 4:
                features.append(shape({"type": "Polygon", "coordinates": [ring]}, f"{density.title()} smoke", "Analyst-drawn smoke plume",
                    url="https://www.ospo.noaa.gov/products/land/hms.html", _tint=SMOKE_COLORS[density], _fill=0.3, Density=density.title()))
    return collect(features)


async def smoke_plumes(client, *_):
    today = datetime.now(UTC)
    for days_back in range(3):  # today's file appears late morning US Eastern; fall back to the last ones
        day = today - timedelta(days=days_back)
        try:
            text = (await client.read(HMS_SMOKE.format(y=day), max_bytes=30_000_000)).decode("utf-8", "replace")
        except Exception:  # noqa: BLE001 - a missing day is normal; the next older one is tried
            continue
        features = smoke_polygons(text)
        return features, f"NOAA Hazard Mapping System smoke analysis for {day:%Y-%m-%d} (US government)."
    raise FeedError("No smoke analysis from the last three days is available.")
