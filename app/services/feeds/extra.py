"""More keyless feeds: trains in Spain, Malaysia, Queensland and Norway; road cameras in Texas,
Catalonia, Iceland and New Zealand; Washington State ferries; German motorway warnings, river
levels and weather warnings; Irish weather warnings; nearby Wikipedia articles and Commons
photos; power plants; space weather; and refugee figures for the country card."""

import asyncio
import csv
import io
import re
import xml.etree.ElementTree as ET
from datetime import UTC, datetime
from urllib.parse import quote

from google.protobuf.message import DecodeError
from google.transit import gtfs_realtime_pb2

from app.services.feeds.geo import collect, finite, json_data, point, safe_link, shape
from app.services.feeds.http import FeedError
from app.services.feeds.live import _polygons
from app.services.feeds.more import _country_shapes, _slow_json

UA = {"User-Agent": "Panopta/1.0 (local viewer)"}


def _stamp(seconds):
    seconds = finite(seconds)
    return datetime.fromtimestamp(seconds, UTC).isoformat(timespec="seconds") if seconds and 0 < seconds < 4_102_444_800 else None


# --- Trains -------------------------------------------------------------------------------------
async def renfe_trains(client):
    """Renfe commuter (Cercanías) and long/medium-distance trains, live GPS."""
    feeds = await asyncio.gather(*(json_data(client, f"https://gtfsrt.renfe.com/{name}.json")
                                   for name in ("vehicle_positions", "vehicle_positions_LD")), return_exceptions=True)
    features = []
    for kind, feed in zip(("Cercanías", "Long and medium distance"), feeds):
        if isinstance(feed, Exception):
            continue
        for entity in feed.get("entity", []):
            vehicle = entity.get("vehicle") or {}
            place = vehicle.get("position") or {}
            label = (vehicle.get("vehicle") or {}).get("label") or entity.get("id")
            line = label.split("-")[0] if kind == "Cercanías" else None
            features.append(point(place.get("longitude"), place.get("latitude"), f"Renfe {label}", f"{kind} · live GPS",
                url="https://www.renfe.com/es/es/viajar/informacion-util/tren-en-tiempo-real",
                **{"Operator": "Renfe", "Service": kind, "Line": line, "Status": (vehicle.get("currentStatus") or "").replace("_", " ").lower() or None,
                   "Updated": _stamp(vehicle.get("timestamp"))}))
    if all(isinstance(feed, Exception) for feed in feeds):
        raise FeedError("Renfe did not answer.")
    return collect(features)


async def _gtfs_trains(client, url, operator, region, link):
    feed = gtfs_realtime_pb2.FeedMessage()
    try:
        feed.ParseFromString(await client.read(url, max_bytes=5_000_000, headers=UA))
    except DecodeError as error:
        raise FeedError(f"{operator} did not return GTFS-Realtime.") from error
    features = []
    for entity in feed.entity:
        vehicle = entity.vehicle
        if not vehicle.HasField("position"):
            continue
        route = vehicle.trip.route_id or None
        bearing = finite(vehicle.position.bearing) if vehicle.position.HasField("bearing") else None
        features.append(point(vehicle.position.longitude, vehicle.position.latitude,
            f"{operator} {vehicle.vehicle.label or vehicle.vehicle.id or route or 'train'}", f"{region} · live GPS", url=link,
            **{"Operator": operator, "Route": route, "Track (°)": bearing, "Updated": _stamp(vehicle.timestamp)}))
    return collect(features)


async def ktmb_trains(client):
    return await _gtfs_trains(client, "https://api.data.gov.my/gtfs-realtime/vehicle-position/ktmb", "KTMB", "Malaysia",
                              "https://www.ktmb.com.my/")


async def queensland_trains(client):
    return await _gtfs_trains(client, "https://gtfsrt.api.translink.com.au/api/realtime/SEQ/VehiclePositions/Rail",
                              "Queensland Rail", "South East Queensland", "https://www.queenslandrail.com.au/")


ENTUR_QUERY = "{ vehicles(mode: RAIL) { vehicleId line { publicCode lineName } location { latitude longitude } bearing lastUpdated codespace { codespaceId } } }"
ENTUR_OPERATORS = {"VYG": "Vy", "GOA": "Go-Ahead Nordic", "SJN": "SJ Norge", "FLT": "Flytoget", "NSB": "Vy"}


async def norway_trains(client):
    response = await client.http.post("https://api.entur.io/realtime/v2/vehicles/graphql", json={"query": ENTUR_QUERY},
                                      headers={"ET-Client-Name": "panopta", "Content-Type": "application/json"}, timeout=20)
    response.raise_for_status()
    features = []
    for row in (response.json().get("data") or {}).get("vehicles") or []:
        place = row.get("location") or {}
        line = row.get("line") or {}
        operator = ENTUR_OPERATORS.get((row.get("codespace") or {}).get("codespaceId"), "Norwegian rail")
        features.append(point(place.get("longitude"), place.get("latitude"), f"{operator} {line.get('publicCode') or ''}".strip(),
            f"{line.get('lineName') or 'Train'} · live GPS", url="https://entur.no/",
            **{"Operator": operator, "Line": line.get("publicCode"), "Track (°)": finite(row.get("bearing")), "Updated": row.get("lastUpdated"),
               "_vehicle": f"{operator}:{row['vehicleId']}" if row.get("vehicleId") else None}))
    return collect(features)


# --- Road cameras -------------------------------------------------------------------------------
TXDOT_DISTRICTS = ("ABL", "AMA", "ATL", "AUS", "BMT", "BWD", "BRY", "CHS", "CRP", "DAL", "ELP", "FTW", "HOU", "LRD", "LBB",
                   "LFK", "ODA", "PAR", "PHR", "SJT", "SAT", "TYL", "WAC", "WFS", "YKM")


async def txdot_cameras(client, *_):
    gate = asyncio.Semaphore(6)

    async def district(code):
        async with gate:
            try:
                return code, await json_data(client, "https://its.txdot.gov/its/DistrictIts/GetCctvStatusListByDistrict", {"districtCode": code})
            except Exception:
                return code, {}

    features = []
    seen = set()
    for code, data in await asyncio.gather(*(district(code) for code in TXDOT_DISTRICTS)):
        for cameras in (data.get("roadwayCctvStatuses") or {}).values():
            for cam in cameras:
                ident = cam.get("icd_Id")
                if not ident or ident in seen or "online" not in (cam.get("statusDescription") or "").lower():
                    continue
                seen.add(ident)
                features.append(point(cam.get("longitude"), cam.get("latitude"), cam.get("name") or ident,
                    f"TxDOT camera · {code} district · {cam.get('dirDescription') or ''}".strip(" ·"),
                    url="https://drivetexas.org/", photo=f"/api/v1/cameras/txdot/{code}?id={quote(ident)}" if cam.get("hasSnapshot") else None,
                    **{"Roadway": (cam.get("equipLoc") or {}).get("roadway"), "Facing": cam.get("dirDescription")}))
    return collect(features), "Texas Department of Transportation cameras that are online, statewide. Snapshots refresh when you open a card."


async def txdot_snapshot(client, district, ident):
    if district not in TXDOT_DISTRICTS:
        raise FeedError("Unknown TxDOT district.")
    import base64
    data = await json_data(client, "https://its.txdot.gov/its/DistrictIts/GetCctvSnapshotByIcdId", {"icdId": ident, "districtCode": district})
    snippet = data.get("snippet") or ""
    if not snippet:
        raise FeedError("This camera has no snapshot right now.")
    return base64.b64decode(snippet)


GML = "{http://www.opengis.net/gml}"
CITE = "{http://www.opengeospatial.net/cite}"


async def catalonia_cameras(client, *_):
    root = ET.fromstring(await client.read("https://www.gencat.cat/transit/opendata/cameres.xml"))
    features = []
    for item in root.iter(f"{CITE}cameres"):
        coords = (item.findtext(f".//{GML}coordinates") or "").split(",")
        if len(coords) < 2:
            continue
        road, town = item.findtext(f"{CITE}carretera"), item.findtext(f"{CITE}municipi")
        link = (item.findtext(f"{CITE}link") or "").replace("http://", "https://", 1)
        features.append(point(coords[0], coords[1], f"{road} · {(town or '').title()}", f"Catalonia road camera · km {item.findtext(f'{CITE}pk')}",
            url="https://cit.transit.gencat.cat/cit/AppJava/views/cameres.xhtml", photo=safe_link(link),
            **{"Road": road, "Town": (town or "").title() or None, "Source": item.findtext(f"{CITE}font")}))
    return collect(features), "Servei Català de Trànsit road cameras (Generalitat de Catalunya open data)."


async def iceland_cameras(client, *_):
    rows = await json_data(client, "https://gagnaveita.vegagerdin.is/api/vefmyndavelar2014_1")
    features = [point(row.get("Lengd"), row.get("Breidd"), row.get("Myndavel"), f"Iceland road camera · {row.get('Vegheiti') or ''}",
        url="https://umferdin.is/", photo=safe_link(row.get("Slod")), **{"Road": row.get("NrVegur"), "View": row.get("Skyring")}) for row in rows]
    return collect(features), "Icelandic Road and Coastal Administration (Vegagerðin) road cameras."


async def nz_cameras(client, *_):
    # This server drops requests without a browser-style User-Agent.
    root = ET.fromstring(await client.read("https://trafficnz.info/service/traffic/rest/4/cameras/all",
                                           headers={"User-Agent": "Mozilla/5.0 (compatible; Panopta)", "Accept": "application/xml"}))
    features = []
    for cam in root.iter("camera"):
        if cam.findtext("offline") == "true" or cam.findtext("underMaintenance") == "true":
            continue
        image = cam.findtext("imageUrl") or ""
        features.append(point(cam.findtext("longitude"), cam.findtext("latitude"), (cam.findtext("name") or "Camera").strip(),
            f"NZTA camera · {cam.findtext('region/name') or ''}", url="https://www.journeys.nzta.govt.nz/traffic-cameras",
            photo=f"https://www.trafficnz.info{image}" if image.startswith("/") else None,
            **{"Highway": cam.findtext("highway"), "View": cam.findtext("description"), "Facing": cam.findtext("direction")}))
    return collect(features), "New Zealand Transport Agency (Waka Kotahi) highway cameras."


# --- Ferries ------------------------------------------------------------------------------------
async def wa_ferries(client, *_):
    rows = await json_data(client, "https://www.wsdot.wa.gov/ferries/api/vessels/rest/vessellocations")
    features = []
    for row in rows:
        if not row.get("InService"):
            continue
        route = f"{row.get('DepartingTerminalName')} → {row.get('ArrivingTerminalName')}" if row.get("ArrivingTerminalName") else row.get("DepartingTerminalName")
        features.append(point(row.get("Longitude"), row.get("Latitude"), f"MV {row.get('VesselName')}",
            ("At dock · " if row.get("AtDock") else "Under way · ") + (route or ""), url="https://wsdot.com/ferries/vesselwatch/",
            **{"Route": route, "Speed (kn)": finite(row.get("Speed")), "Course (°)": finite(row.get("Heading")), "MMSI": row.get("Mmsi"),
               "ETA basis": row.get("EtaBasis")}))
    return collect(features), "Washington State Ferries vessels in service, live."


# --- German motorways (Autobahn GmbH) ------------------------------------------------------------
AUTOBAHN_KINDS = {"warning": ("Traffic warning", "#ff9f43"), "closure": ("Closure", "#ff4d4d")}


AUTOBAHN = "https://verkehr.autobahn.de/o/autobahn/"
# The API has no countrywide call: each motorway's warnings and closures are separate requests (about 220).
# Each answer is cached on its own and the layer answers after a short wait with whatever is in, falling back
# to each road's last answer, so a first visit is quick and later refreshes are always complete. Roads still
# loading on a cold start fill in by themselves, and the browser asks again shortly for them.
AUTOBAHN_BUDGET = 8


async def _autobahn_roads(client):
    roads = (await json_data(client, AUTOBAHN)).get("roads") or []
    roads = [road.strip() for road in roads if isinstance(road, str) and re.fullmatch(r"A\d{1,3}", road.strip())]
    if not roads:
        raise FeedError("The Autobahn API returned no motorways.")
    return roads


async def autobahn(client, *_):
    roads = await client.cached(("autobahn-roads",), 86400, lambda: _autobahn_roads(client))
    gate = asyncio.Semaphore(12)

    async def one(road, kind):
        data = await json_data(client, f"{AUTOBAHN}{road}/services/{kind}")
        items = data.get(kind) if isinstance(data, dict) else None
        if not isinstance(items, list):
            raise FeedError(f"The Autobahn API answered {road} {kind} without a list.")
        return items

    async def cached_one(road, kind):
        # The gate sits outside the cache so only a dozen refreshes are ever in flight (the cache caps the
        # server's refreshes in flight at once); cached roads pass straight through.
        async with gate:
            return await client.cached(("autobahn", road, kind), 240, lambda: one(road, kind))

    keys = [(road, kind) for road in roads for kind in AUTOBAHN_KINDS]
    results, complete = await client.gather_within(AUTOBAHN_BUDGET, (cached_one(road, kind) for road, kind in keys))
    features = []
    seen = set()
    missing = 0
    for (road, kind), items in zip(keys, results, strict=True):
        if items is None:
            items = client.peek(("autobahn", road, kind))
        if items is None:
            missing += 1
            continue
        label, color = AUTOBAHN_KINDS[kind]
        for item in items:
            ident = item.get("identifier")
            if ident in seen or item.get("future"):
                continue
            seen.add(ident)
            place = item.get("coordinate") or {}
            details = " ".join(line for line in item.get("description") or [] if line).strip()
            delay = finite(item.get("delayTimeValue"))
            features.append(point(place.get("long"), place.get("lat"), item.get("title"), f"{label} · {(item.get('subtitle') or '').strip()}",
                url="https://verkehr.autobahn.de/", **{"Type": label, "Delay (min)": delay, "Since": item.get("startTimestamp"),
                "Blocked": item.get("isBlocked") == "true", "Details": details[:500], "_color": "#ff4d4d" if (delay or 0) >= 15 else color}))
    note = "Current traffic warnings and closures on German motorways (Autobahn GmbH des Bundes)."
    if missing == len(keys) and complete:
        raise FeedError("The Autobahn API did not answer for any motorway.")
    if missing and not complete:
        return collect(features), note + f" Still loading {missing} of {len(keys)} road lists; they appear in a moment.", 20, True
    if missing:
        note += f" {missing} of {len(keys)} road lists did not answer."
    return collect(features), note, None, bool(missing)


# --- German river levels (Pegelonline) ---------------------------------------------------------
LEVEL_STATE = {"low": "#ffc53d", "normal": "#4dabf7", "high": "#ff4d4d", "unknown": "#8aa0ad"}


async def german_rivers(client, *_):
    rows = await json_data(client, "https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json",
                           {"includeTimeseries": "true", "includeCurrentMeasurement": "true", "timeseries": "W"})
    features = []
    for row in rows:
        series = next(iter(row.get("timeseries") or []), {})
        current = series.get("currentMeasurement") or {}
        value = finite(current.get("value"))
        state = current.get("stateMnwMhw") or "unknown"
        if value is None:
            continue
        water = (row.get("water") or {}).get("longname", "").title()
        features.append(point(row.get("longitude"), row.get("latitude"), f"{row.get('longname', '').title()} ({water})",
            f"Water level {value:.0f} cm · {state}", url=f"https://www.pegelonline.wsv.de/gast/stammdaten?pegelnr={row.get('number')}",
            **{"River": water, "Water level (cm)": value, "Compared with mean low/high": state, "Measured": current.get("timestamp"),
               "_color": LEVEL_STATE.get(state, "#4dabf7")}))
    return collect(features), "Water levels on Germany's federal waterways (WSV Pegelonline), every 15 minutes."


# --- Weather warnings: Germany (DWD) and Ireland (Met Éireann) ---------------------------------
DWD_COLORS = {"Extreme": "#b0006e", "Severe": "#ff3b3b", "Moderate": "#ff9f43", "Minor": "#ffd43b"}


async def dwd_warnings(client, *_):
    data = await _slow_json(client, "https://maps.dwd.de/geoserver/dwd/ows", {"service": "WFS", "version": "2.0.0", "request": "GetFeature",
        "typeName": "dwd:Warnungen_Landkreise", "outputFormat": "application/json"}, timeout=60)
    features = []
    seen = set()
    for item in data.get("features", []):
        p = item.get("properties") or {}
        severity = p.get("SEVERITY") or ""
        if severity == "Minor" and (p.get("EC_GROUP") or "") in ("", "FROST"):
            continue
        key = (p.get("AREADESC"), p.get("EVENT"))
        if key in seen:
            continue
        seen.add(key)
        polygons = _polygons(item.get("geometry"))
        if not polygons:
            continue
        features.append(shape({"type": "MultiPolygon", "coordinates": polygons}, (p.get("EVENT") or "Warning").title(), p.get("AREADESC") or "",
            url="https://www.dwd.de/DE/wetter/warnungen/warnWetter_node.html",
            **{"Severity": severity, "From": p.get("ONSET"), "Until": p.get("EXPIRES"), "Details": p.get("DESCRIPTION"),
               "Instruction": p.get("INSTRUCTION"), "_color": DWD_COLORS.get(severity, "#7ad3ff")}))
    return collect(features), "Weather warnings for German districts from Deutscher Wetterdienst (in German)."


IRELAND_COLORS = {"red": "#ff3b3b", "orange": "#ff9f43", "yellow": "#ffd43b"}


async def ireland_warnings(client, *_):
    rows = await json_data(client, "https://www.met.ie/Open_Data/json/warning_IRELAND.json")
    if not rows:
        return [], "No weather warnings in force in Ireland."
    shapes = _country_shapes()
    worst = max(rows, key=lambda row: ("yellow", "orange", "red").index(row.get("level", "yellow")) if row.get("level") in IRELAND_COLORS else -1)
    lines = "; ".join(f"{(row.get('level') or '').title()} {row.get('type') or ''}: {row.get('headline') or ''}".strip() for row in rows)
    return collect([shape(shapes.get("Ireland"), f"Weather warnings: Ireland ({len(rows)})", f"Highest level: {(worst.get('level') or '').title()}",
        url="https://www.met.ie/warnings", **{"Warnings": lines[:600], "Details": (worst.get("description") or "")[:500],
        "_color": IRELAND_COLORS.get(worst.get("level"), "#7ad3ff")})]), "Weather warnings in force from Met Éireann."


# --- Nearby Wikipedia articles and Commons photos ---------------------------------------------
async def wikipedia_nearby(client, lat, lon):
    data = await json_data(client, "https://en.wikipedia.org/w/api.php", {"action": "query", "generator": "geosearch",
        "ggscoord": f"{lat:.4f}|{lon:.4f}", "ggsradius": 10000, "ggslimit": 100, "prop": "coordinates|pageimages|description|extracts", "colimit": "max", "pilimit": "max",
        "exintro": 1, "explaintext": 1, "exsentences": 2, "exlimit": "max", "piprop": "thumbnail", "pithumbsize": 400, "format": "json"})
    features = []
    for page in ((data.get("query") or {}).get("pages") or {}).values():
        place = (page.get("coordinates") or [{}])[0]
        title = page.get("title") or ""
        features.append(point(place.get("lon"), place.get("lat"), title, page.get("description") or "Wikipedia article",
            url=f"https://en.wikipedia.org/wiki/{quote(title.replace(' ', '_'))}", photo=(page.get("thumbnail") or {}).get("source"),
            **{"Summary": page.get("extract")}))
    return collect(features), "English Wikipedia articles about places within 10 km of the map center (CC BY-SA)."


async def commons_photos(client, lat, lon):
    data = await json_data(client, "https://commons.wikimedia.org/w/api.php", {"action": "query", "generator": "geosearch",
        "ggscoord": f"{lat:.4f}|{lon:.4f}", "ggsradius": 3000, "ggslimit": 50, "ggsnamespace": 6, "prop": "coordinates|imageinfo", "colimit": "max",
        "iiprop": "url|extmetadata", "iiurlwidth": 480, "iiextmetadatafilter": "Artist|LicenseShortName|DateTimeOriginal", "format": "json"})
    features = []
    for page in ((data.get("query") or {}).get("pages") or {}).values():
        place = (page.get("coordinates") or [{}])[0]
        info = (page.get("imageinfo") or [{}])[0]
        meta = info.get("extmetadata") or {}
        text = lambda key: re.sub(r"<[^>]+>", "", (meta.get(key) or {}).get("value", "")).strip() or None
        title = re.sub(r"^File:|\.\w+$", "", page.get("title") or "")
        features.append(point(place.get("lon"), place.get("lat"), title, "Wikimedia Commons photo",
            url=info.get("descriptionurl"), photo=info.get("thumburl"),
            **{"Photographer": text("Artist"), "Licence": text("LicenseShortName"), "Taken": text("DateTimeOriginal")}))
    return collect(features), "Geotagged Wikimedia Commons photos within 3 km of the map center; each card credits the photographer and licence."


# --- Ship photos (Wikimedia Commons) --------------------------------------------------------------
SHIP_SEARCH = "filetype:bitmap nearcoord:{radius}km,{lat:.4f},{lon:.4f} (ship OR vessel OR boat OR ferry OR tanker OR freighter)"


async def commons_ships(client, lat, lon):
    """Geotagged Commons photos of ships within 25 km, each credited to its own author and licence."""
    data = await json_data(client, "https://commons.wikimedia.org/w/api.php", {"action": "query", "generator": "search",
        "gsrsearch": SHIP_SEARCH.format(radius=25, lat=lat, lon=lon), "gsrnamespace": 6, "gsrlimit": 50,
        "prop": "coordinates|imageinfo", "colimit": "max", "iiprop": "url|extmetadata", "iiurlwidth": 480,
        "iiextmetadatafilter": "Artist|LicenseShortName|DateTimeOriginal|ObjectName|AttributionRequired", "format": "json"})
    features = []
    for page in ((data.get("query") or {}).get("pages") or {}).values():
        place = (page.get("coordinates") or [{}])[0]
        info = (page.get("imageinfo") or [{}])[0]
        meta = info.get("extmetadata") or {}
        text = lambda key, meta=meta: re.sub(r"<[^>]+>", "", (meta.get(key) or {}).get("value", "")).strip() or None  # noqa: E731
        title = text("ObjectName") or re.sub(r"^File:|\.\w+$", "", page.get("title") or "")
        artist, licence = text("Artist"), text("LicenseShortName")
        features.append(point(place.get("lon"), place.get("lat"), title,
            " · ".join(part for part in (f"Photo: {artist}" if artist else "", licence or "") if part)[:200] or "Wikimedia Commons photo",
            url=info.get("descriptionurl"), photo=info.get("thumburl"), _tint="#74c0fc",
            **{"Photographer": artist, "Licence": licence, "Taken": text("DateTimeOriginal")}))
    return collect(features), ("Geotagged Wikimedia Commons photos of ships and boats within 25 km of the map center. Each photo has its own "
                               "licence: the card names the photographer and licence, and links to the file page with the full terms.")


# --- Power plants (WRI Global Power Plant Database) ----------------------------------------------
FUEL_COLORS = {"Coal": "#8c6d62", "Gas": "#ff9f43", "Oil": "#c0504d", "Nuclear": "#c084fc", "Hydro": "#4dabf7", "Wind": "#9ef0ff",
               "Solar": "#ffd43b", "Biomass": "#8fd16a", "Geothermal": "#ff7a3d", "Waste": "#a0a0a0"}


async def power_plants(client, *_):
    response = await client.http.get("https://raw.githubusercontent.com/wri/global-power-plant-database/master/output_database/global_power_plant_database.csv", timeout=90)
    response.raise_for_status()
    features = []
    for row in csv.DictReader(io.StringIO(response.text)):
        capacity = finite(row.get("capacity_mw")) or 0
        if capacity < 10:
            continue
        fuel = row.get("primary_fuel") or "Other"
        features.append(point(row.get("longitude"), row.get("latitude"), row.get("name"), f"{fuel} · {capacity:,.0f} MW · {row.get('country_long')}",
            url=safe_link(row.get("url")), **{"Fuel": fuel, "Capacity (MW)": capacity, "Owner": row.get("owner") or None,
            "Commissioned": row.get("commissioning_year") or None, "_color": FUEL_COLORS.get(fuel, "#d0d8de")}))
    return collect(features), "Power plants of 10 MW and more from the WRI Global Power Plant Database (CC BY 4.0; last updated 2021)."


# --- Space weather (NOAA SWPC) -----------------------------------------------------------------
async def geomagnetic(client):
    """Latest planetary Kp index and its NOAA storm scale, or None."""
    try:
        rows = await client.cached(("kp",), 600, lambda: json_data(client, "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json"))
    except Exception:
        return None
    if not rows:
        return None
    latest = rows[-1]
    kp = finite(latest.get("Kp") if isinstance(latest, dict) else latest[1])
    if kp is None:
        return None
    storm = "no storm" if kp < 5 else f"G{min(5, int(kp) - 4)} storm"
    return kp, storm, latest.get("time_tag") if isinstance(latest, dict) else latest[0]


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


async def aurora_with_kp(client, *args):
    """NOAA's aurora forecast, with the current geomagnetic storm level in the note."""
    from app.services.feeds import surface
    (features, note), kp = await asyncio.gather(surface.aurora(client, *args), geomagnetic(client))
    if kp:
        value, storm, when = kp
        note = f"Geomagnetic activity now: Kp {value:.1f} ({storm}). " + note
    return features, note
