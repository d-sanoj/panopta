"""US drone airspace from the FAA's public ArcGIS services (keyless): what limits a drone at a place.

- UAS Facility Map grid: the ceiling (ft above ground) up to which LAANC can authorize a drone near an
  airport, per 30-arc-second cell. 0 ft means no automatic authorization.
- National security UAS flight restrictions (part-time) and national defense airspace TFR areas.
- Special use airspace: prohibited (P) and restricted (R) areas.
- Recreational flyer fixed sites (FAA-recognized fields with their own ceilings).
- Stadiums: drones are barred within 3 NM during major events (FAA FDC NOTAM 4/3621).

The MIT-licensed drone airspace layer this follows draws only the P and R special use airspace (Panopta already has
that as "Restricted airspace"); this layer adds the drone-specific FAA sets and a point check."""

import asyncio
import math

from app.services.feeds.geo import collect, json_data, point, shape
from app.services.feeds.http import FeedError

RETRY_PAUSES = (0.4, 1.0, 2.0, 0)  # pauses after attempts 1-3; four attempts in all
FAA = "https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services"
FACILITY_MAP = f"{FAA}/FAA_UAS_FacilityMap_Data/FeatureServer/0/query"
NATIONAL_SECURITY = f"{FAA}/Part_Time_National_Security_UAS_Flight_Restrictions/FeatureServer/0/query"
DEFENSE_TFR = f"{FAA}/National_Defense_Airspace_TFR_Areas/FeatureServer/0/query"
SPECIAL_USE = f"{FAA}/Special_Use_Airspace/FeatureServer/0/query"
RECREATIONAL = f"{FAA}/Recreational_Flyer_Fixed_Sites/FeatureServer/0/query"
STADIUMS = f"{FAA}/Stadiums/FeatureServer/0/query"

B4UFLY = "https://www.faa.gov/uas/getting_started/b4ufly"
# The Washington DC Flight Restricted Zone and Special Flight Rules Area (14 CFR 93 subpart V) are fixed
# rings around the DCA VOR/DME that the FAA's drone datasets leave out.
DCA = (38.8594, -77.0364)
DC_FRZ_NM, DC_SFRA_NM = 15, 30
STADIUM_NM = 3
HALF_BOX = 0.3      # degrees around the view: grid cells are ~900 m, so this is up to ~5,000 cells
MAX_CELLS = 5000
US_BBOX = (-180, 15, -60, 72)


def ceiling_color(feet):
    """Red at 0 ft through green at 400 ft, so the cells read at a glance."""
    stops = ((0, "#ff3b30"), (50, "#ff7a00"), (100, "#ffb020"), (200, "#ffd84d"), (300, "#c6e86b"), (400, "#6fdc8c"))
    for limit, css in stops:
        if feet <= limit:
            return css
    return stops[-1][1]


async def query(client, endpoint, geometry, fields, where="1=1", limit=2000, offset=0, extra=None):
    params = {"where": where, "outFields": fields, "outSR": 4326, "inSR": 4326, "f": "geojson",
              "spatialRel": "esriSpatialRelIntersects", "resultRecordCount": limit, "resultOffset": offset,
              **geometry, **(extra or {})}
    # FAA's ArcGIS services sometimes refuse a valid query ("Unable to perform query", answered as HTTP 200
    # with an error body) and accept the identical one a moment later, so error answers are retried.
    for attempt, pause in enumerate(RETRY_PAUSES):
        data = await json_data(client, endpoint, params)
        if isinstance(data, dict) and isinstance(data.get("features"), list):
            return data
        if not (isinstance(data, dict) and "error" in data) or attempt == len(RETRY_PAUSES) - 1:
            break
        await asyncio.sleep(pause)
    if isinstance(data, dict) and "error" in data:
        raise FeedError("The FAA airspace service refused the query several times; it is having trouble, try again shortly.")
    raise FeedError("The FAA service did not return GeoJSON.")


def envelope(lat, lon, half):
    return {"geometry": f"{lon - half},{lat - half},{lon + half},{lat + half}", "geometryType": "esriGeometryEnvelope"}


def at_point(lat, lon):
    return {"geometry": f"{lon},{lat}", "geometryType": "esriGeometryPoint"}


def altitude(value, unit):
    if value in (None, ""):
        return None
    return f"{value} {unit or 'ft'}".strip()


def grid_feature(row):
    a = row.get("properties") or {}
    feet = a.get("CEILING")
    airports = [a.get(f"APT{i}_NAME") for i in range(1, 5) if a.get(f"APT{i}_NAME")]
    laanc = any(str(a.get(f"APT{i}_LAANC")).upper() in ("TRUE", "1", "Y", "YES") for i in range(1, 5))
    return shape(row.get("geometry"), f"{feet} ft drone ceiling" if feet is not None else "UAS facility map cell",
                 f"UAS facility map · {airports[0]}" if airports else "UAS facility map", url=B4UFLY,
                 **{"Ceiling (ft AGL)": feet, "Airports": ", ".join(airports) or None,
                    "LAANC": ("Not in a 0 ft cell (request through FAA DroneZone)" if feet == 0 else
                              f"Instant approval up to {feet} ft" if laanc else "Not available (request through FAA DroneZone)"),
                    "Map effective": a.get("MAP_EFF"), "_tint": ceiling_color(feet if isinstance(feet, (int, float)) else 0),
                    "_fill": 0.28})


def security_feature(row):
    a = row.get("properties") or {}
    return shape(row.get("geometry"), a.get("Facility") or a.get("Base") or "National security UAS restriction",
                 "National security UAS flight restriction (part-time)", url=B4UFLY,
                 **{"Branch": a.get("Branch"), "Reason": a.get("Reason"), "Floor": a.get("Floor"), "Ceiling": a.get("Ceiling"),
                    "Active": a.get("ACTIVETIME"), "Ends": a.get("ENDTIME"), "Note": a.get("ADVISENOTE"),
                    "_tint": "#ff2d55", "_fill": 0.32})


def defense_feature(row):
    a = row.get("properties") or {}
    return shape(row.get("geometry"), a.get("NAME") or "National defense airspace", "National defense airspace (TFR area)",
                 url="https://tfr.faa.gov/", **{"Hours": a.get("WKHR_RMK") or a.get("WKHR_CODE"), "City": a.get("CITY"),
                                                 "State": a.get("STATE"), "_tint": "#d61f69", "_fill": 0.3})


def special_use_feature(row):
    a = row.get("properties") or {}
    prohibited = a.get("TYPE_CODE") == "P"
    return shape(row.get("geometry"), a.get("NAME"), "Prohibited area" if prohibited else "Restricted area",
                 url="https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/dtpp/",
                 **{"Floor": altitude(a.get("LOWER_VAL"), a.get("LOWER_UOM")), "Ceiling": altitude(a.get("UPPER_VAL"), a.get("UPPER_UOM")),
                    "Published times": a.get("TIMESOFUSE"), "_tint": "#ff3b30" if prohibited else "#ff7a00", "_fill": 0.18})


def recreational_feature(row):
    a = row.get("properties") or {}
    return shape(row.get("geometry"), a.get("SITE_NAME") or "Recreational flyer site", "FAA-recognized recreational flyer fixed site",
                 url=B4UFLY, **{"Ceiling": altitude(a.get("CEILING"), a.get("UNIT")), "City": a.get("CITY"), "State": a.get("STATE"),
                                "Contact": a.get("POC"), "_tint": "#4fc3f7", "_fill": 0.3})


def stadium_feature(row):
    a = row.get("properties") or {}
    coords = (row.get("geometry") or {}).get("coordinates") or [None, None]
    return point(coords[0], coords[1], a.get("NAME") or "Stadium",
                 f"Stadium: no drones within {STADIUM_NM} NM during major events", url="https://tfr.faa.gov/",
                 **{"City": a.get("CITY"), "State": a.get("STATE"),
                    "Rule": "FDC NOTAM 4/3621: within 3 NM and below 3,000 ft AGL, one hour before to one hour after events with 30,000+ seats"})


async def drone_airspace(client, lat, lon):
    west, south, east, north = US_BBOX
    if not (west <= lon <= east and south <= lat <= north):
        return [], "FAA drone airspace covers the United States and its territories."
    box = envelope(lat, lon, HALF_BOX)

    async def grid():
        rows = []
        for offset in range(0, MAX_CELLS, 2000):
            data = await query(client, FACILITY_MAP, box, "CEILING,UNIT,MAP_EFF,APT1_NAME,APT1_LAANC,APT2_NAME,APT2_LAANC,APT3_NAME,APT4_NAME",
                               offset=offset)
            rows += data["features"]
            if not data.get("exceededTransferLimit") and len(data["features"]) < 2000:
                return rows, False
        return rows, True

    jobs = {
        "grid": grid(),
        "security": query(client, NATIONAL_SECURITY, box, "*"),
        "defense": query(client, DEFENSE_TFR, box, "*"),
        "special": query(client, SPECIAL_USE, box, "NAME,TYPE_CODE,UPPER_VAL,UPPER_UOM,LOWER_VAL,LOWER_UOM,TIMESOFUSE",
                         where="TYPE_CODE IN ('P','R')", extra={"maxAllowableOffset": 0.001}),
        "recreational": query(client, RECREATIONAL, box, "*"),
        "stadiums": query(client, STADIUMS, box, "NAME,CITY,STATE"),
    }
    results = dict(zip(jobs, await asyncio.gather(*jobs.values(), return_exceptions=True)))
    failed = [name for name, result in results.items() if isinstance(result, Exception)]
    if len(failed) == len(jobs):
        raise FeedError("The FAA drone airspace services are unavailable.")
    features = []
    capped = False
    if "grid" not in failed:
        cells, capped = results["grid"]
        features += [grid_feature(row) for row in cells]
    for name, build in (("security", security_feature), ("defense", defense_feature), ("special", special_use_feature),
                        ("recreational", recreational_feature), ("stadiums", stadium_feature)):
        if name not in failed:
            features += [build(row) for row in results[name]["features"]]
    note = ("FAA drone airspace around the view: LAANC grid ceilings (red 0 ft to green 400 ft), national security "
            "restrictions, prohibited and restricted areas, recreational sites and stadiums. Informational only; check "
            "B4UFLY or a LAANC app and current TFRs before flying.")
    if capped:
        note += f" Grid limited to {MAX_CELLS:,} cells; zoom in for the rest."
    if failed:
        note += f" Unavailable now: {', '.join(failed)}."
    return collect(features), note


def distance_nm(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * 6371.0088 * math.asin(min(1.0, math.sqrt(a))) / 1.852


async def check(client, lat, lon):
    """What limits a drone at one point: the rules that apply, most restrictive first, with a verdict."""
    here = at_point(lat, lon)
    near = {**here, "distance": STADIUM_NM * 1852, "units": "esriSRUnit_Meter"}
    jobs = {
        "grid": query(client, FACILITY_MAP, here, "CEILING,APT1_NAME,APT1_LAANC"),
        "security": query(client, NATIONAL_SECURITY, here, "*"),
        "defense": query(client, DEFENSE_TFR, here, "*"),
        "special": query(client, SPECIAL_USE, here, "NAME,TYPE_CODE,LOWER_VAL,LOWER_UOM,UPPER_VAL,UPPER_UOM,TIMESOFUSE",
                         where="TYPE_CODE IN ('P','R')"),
        "recreational": query(client, RECREATIONAL, here, "SITE_NAME,CEILING,UNIT"),
        "stadiums": query(client, STADIUMS, near, "NAME,CITY,STATE"),
    }
    results = dict(zip(jobs, await asyncio.gather(*jobs.values(), return_exceptions=True)))
    failed = [name for name, result in results.items() if isinstance(result, Exception)]
    if len(failed) == len(jobs):
        raise FeedError("The FAA drone airspace services are unavailable.")
    rows = lambda name: [] if name in failed else [row.get("properties") or {} for row in results[name]["features"]]
    rules = []
    for a in rows("special"):
        prohibited = a.get("TYPE_CODE") == "P"
        rules.append({"level": "no" if prohibited else "caution", "title": f"{'Prohibited' if prohibited else 'Restricted'} area {a.get('NAME')}",
                      "detail": f"From {altitude(a.get('LOWER_VAL'), a.get('LOWER_UOM')) or 'the surface'} to "
                                f"{altitude(a.get('UPPER_VAL'), a.get('UPPER_UOM')) or 'unlimited'}."
                                + (f" Times: {a['TIMESOFUSE']}." if a.get("TIMESOFUSE") else "")})
    for a in rows("defense"):
        rules.append({"level": "no", "title": f"National defense airspace: {a.get('NAME')}",
                      "detail": "Drone flight is restricted; check tfr.faa.gov for the active NOTAM."})
    for a in rows("security"):
        rules.append({"level": "no", "title": f"National security UAS restriction: {a.get('Facility') or a.get('Base')}",
                      "detail": f"{a.get('Floor') or 'Surface'} to {a.get('Ceiling') or '400 ft AGL'} when active"
                                + (f" ({a['ACTIVETIME']} to {a['ENDTIME']})." if a.get("ACTIVETIME") else ".")})
    for a in rows("stadiums"):
        rules.append({"level": "caution", "title": f"Within {STADIUM_NM} NM of {a.get('NAME')}",
                      "detail": "No drones below 3,000 ft AGL from an hour before to an hour after major events."})
    grid = rows("grid")
    if grid:
        feet = grid[0].get("CEILING")
        laanc = str(grid[0].get("APT1_LAANC")).upper() in ("TRUE", "1", "Y", "YES")
        airport = grid[0].get("APT1_NAME") or "an airport"
        if feet == 0:
            rules.append({"level": "no", "title": f"Controlled airspace near {airport}: 0 ft",
                          "detail": "No automatic LAANC approval here; flying needs a waiver or authorization through FAA DroneZone."})
        else:
            rules.append({"level": "caution", "title": f"Controlled airspace near {airport}: up to {feet} ft",
                          "detail": f"Fly up to {feet} ft above ground with authorization"
                                    + (" (instant through a LAANC app)." if laanc else " (through FAA DroneZone; LAANC not available here).")})
    elif "grid" not in failed:
        rules.append({"level": "ok", "title": "No UAS facility map grid here",
                      "detail": "Usually uncontrolled (class G) airspace: up to 400 ft above ground under Part 107 or the recreational rules, unless a TFR applies."})
    for a in rows("recreational"):
        rules.append({"level": "ok", "title": f"Recreational flyer site: {a.get('SITE_NAME')}",
                      "detail": f"FAA-recognized field; its ceiling is {altitude(a.get('CEILING'), a.get('UNIT')) or 'set by the site'}."})
    from_dca = distance_nm(lat, lon, *DCA)
    if from_dca <= DC_FRZ_NM:
        rules.append({"level": "no", "title": "Washington DC Flight Restricted Zone",
                      "detail": "Within 15 NM of DCA: drones are prohibited without specific FAA and TSA approval."})
    elif from_dca <= DC_SFRA_NM:
        rules.append({"level": "caution", "title": "Washington DC Special Flight Rules Area",
                      "detail": "15 to 30 NM from DCA: fly only under the FAA's SFRA drone conditions (under 400 ft, good weather, in sight)."})
    # "No grid" means uncontrolled airspace only where nothing stronger applies.
    if any(rule["level"] == "no" for rule in rules):
        rules = [rule for rule in rules if rule["title"] != "No UAS facility map grid here"]
    order = {"no": 0, "caution": 1, "ok": 2}
    rules.sort(key=lambda rule: order[rule["level"]])
    verdict = rules[0]["level"] if rules else "unknown"
    return {"lat": lat, "lon": lon, "verdict": verdict, "rules": rules, "unavailable": failed,
            "note": "Informational only, from FAA public data. Temporary flight restrictions (TFRs) change daily: "
                    "check B4UFLY or a LAANC app before flying."}
