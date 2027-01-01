"""Hazards to aircraft from the Aviation Weather Center's Data API, and live gliders from the Open Glider
Network.

AWC asks for at most 100 requests a minute and a User-Agent (the FeedClient sends one); each layer here is
one or two requests per refresh, cached on the server for every viewer. AWC answers in JSON with polygon
vertices as {lat, lon} objects (strings in the G-AIRMET product), which become GeoJSON rings here.

OGN data is ODbL and comes with privacy rules: devices whose owner turned tracking off are never shown,
and an aircraft is only named when its owner agreed to be identified (the DDB flags).
"""

import asyncio
import json
from datetime import UTC, datetime
from xml.etree import ElementTree

from app.services.feeds.datasets import box, iso, parse_time, switched_on
from app.services.feeds.geo import collect, finite, json_data, point, shape
from app.services.feeds.http import FeedError

AWC = "https://aviationweather.gov/api/data"
AWC_DOCS = "https://aviationweather.gov/data/api/"
PIREPS_ENABLED = switched_on("AWC_PIREPS_ENABLED")

# One colour per hazard, shared by every product, so ice is always the same blue on the globe.
HAZARD_COLORS = {
    "TURB": "#ffa94d", "TURB-HI": "#ffa94d", "TURB-LO": "#ffc078", "LLWS": "#ffd8a8", "SFC_WND": "#ffe066",
    "ICE": "#74c0fc", "FZLVL": "#a5d8ff", "M_FZLVL": "#a5d8ff",
    "CONVECTIVE": "#ff6b6b", "TS": "#ff6b6b", "TC": "#e03131",
    "VA": "#cc5de8", "ASH": "#cc5de8", "IFR": "#adb5bd", "MT_OBSC": "#868e96", "MTN OBSCN": "#868e96", "DS": "#d9a066", "SS": "#d9a066",
}
HAZARD_NAMES = {
    "TURB": "Turbulence", "TURB-HI": "Turbulence (high)", "TURB-LO": "Turbulence (low)", "LLWS": "Low-level wind shear",
    "SFC_WND": "Strong surface wind", "ICE": "Icing", "FZLVL": "Freezing level", "M_FZLVL": "Multiple freezing levels",
    "CONVECTIVE": "Thunderstorms", "TS": "Thunderstorms", "TC": "Tropical cyclone", "VA": "Volcanic ash", "ASH": "Volcanic ash",
    "IFR": "Low cloud and visibility", "MT_OBSC": "Mountains hidden", "MTN OBSCN": "Mountains hidden", "DS": "Dust storm", "SS": "Sandstorm",
}


def hazard_name(code):
    code = str(code or "").strip().upper()
    return HAZARD_NAMES.get(code, code.title() or "Hazard")


def ring(coords):
    """AWC vertex objects (numbers or strings) as a closed GeoJSON ring, or None if fewer than three."""
    points = []
    for vertex in coords or []:
        if not isinstance(vertex, dict):
            continue
        lon, lat = finite(vertex.get("lon")), finite(vertex.get("lat"))
        if lon is None or lat is None or not (-180 <= lon <= 180 and -90 <= lat <= 90):
            continue
        points.append([round(lon, 4), round(lat, 4)])
    if len(points) < 3:
        return None
    if points[0] != points[-1]:
        points.append(points[0])
    return points if len(points) >= 4 else None


def flight_levels(low, high):
    def level(value):
        feet = finite(value)
        if feet is None:
            return None
        return "surface" if feet <= 0 else f"FL{round(feet / 100):03d}" if feet >= 18000 else f"{feet:,.0f} ft"

    low, high = level(low), level(high)
    if low and low == high:
        return low  # a single reported level, as in a pilot report
    if low and high:
        return f"{low} to {high}"
    return high and f"up to {high}" or low and f"from {low}" or None


def _area(coords, title, subtitle, code, **details):
    outline = ring(coords)
    if not outline:
        return None
    return shape({"type": "Polygon", "coordinates": [outline]}, title, subtitle,
                 url=AWC_DOCS, _tint=HAZARD_COLORS.get(str(code or "").upper(), "#ffd43b"), _fill=0.18, **details)


async def _awc(client, product, **params):
    data = await json_data(client, f"{AWC}/{product}", {"format": "json", **params})
    if not isinstance(data, list):
        raise FeedError("The Aviation Weather Center did not return a list.")
    return data


async def sigmets(client, *_):
    """International SIGMETs (every FIR that reports to the WMO) plus US SIGMETs and Center Weather Advisories."""
    world, us, cwa = await asyncio.gather(_awc(client, "isigmet"), _awc(client, "airsigmet"), _awc(client, "cwa"),
                                          return_exceptions=True)
    if all(isinstance(result, Exception) for result in (world, us, cwa)):
        raise FeedError("The Aviation Weather Center is not answering.")
    features = []
    for item in [] if isinstance(world, Exception) else world:
        code = item.get("hazard")
        features.append(_area(item.get("coords"), f"{hazard_name(code)} SIGMET · {item.get('firName') or item.get('firId') or ''}".strip(" ·"),
            flight_levels(item.get("base"), item.get("top")) or (item.get("qualifier") or ""), code,
            **{"Hazard": hazard_name(code), "Qualifier": item.get("qualifier"), "Region": item.get("firName"),
               "Issued by": item.get("icaoId"), "Valid from": iso(parse_time(item.get("validTimeFrom"))),
               "Valid to": iso(parse_time(item.get("validTimeTo"))), "Moving": _motion(item),
               "Text": str(item.get("rawSigmet") or "")[:600]}))
    for item in [] if isinstance(us, Exception) else us:
        code = item.get("hazard")
        kind = str(item.get("airSigmetType") or "SIGMET").title()
        features.append(_area(item.get("coords"), f"{hazard_name(code)} {kind} (US)",
            flight_levels(item.get("altitudeLow1"), item.get("altitudeHi1")) or "", code,
            **{"Hazard": hazard_name(code), "Severity": item.get("severity"), "Valid from": iso(parse_time(item.get("validTimeFrom"))),
               "Valid to": iso(parse_time(item.get("validTimeTo"))), "Text": str(item.get("rawAirSigmet") or "")[:600]}))
    for item in [] if isinstance(cwa, Exception) else cwa:
        code = item.get("hazard")
        features.append(_area(item.get("coords"), f"{hazard_name(code)} advisory · {item.get('cwsu') or 'US center'}",
            flight_levels(item.get("base"), item.get("top")) or (item.get("qualifier") or ""), code,
            **{"Hazard": hazard_name(code), "Center": item.get("name") or item.get("cwsu"),
               "Valid from": iso(parse_time(item.get("validTimeFrom"))), "Valid to": iso(parse_time(item.get("validTimeTo"))),
               "Text": str(item.get("cwaText") or "")[:600]}))
    missing = [name for name, result in (("international", world), ("US", us), ("center advisories", cwa)) if isinstance(result, Exception)]
    note = "SIGMETs in force worldwide, with US SIGMETs and Center Weather Advisories, from the NOAA Aviation Weather Center."
    if missing:
        note += f" Not available right now: {', '.join(missing)}."
    return collect(features), note


def _motion(item):
    direction, speed = item.get("dir"), finite(item.get("spd"))
    if direction and speed:
        return f"{direction} at {speed:.0f} kt"
    return "Stationary" if str(item.get("chng") or "").upper() == "NC" and not speed else None


def _nearest_snapshot(items, now=None):
    """The G-AIRMET items valid at the forecast snapshot nearest to now.

    G-AIRMETs are snapshots three hours apart (issued at hour 0, valid for hours 0, 3, 6 ...). The Aviation
    Weather Center does not always answer with hour 0: through much of the cycle it serves hour 3 only, so
    keeping hour 0 left the layer empty. Whatever hours come back, the one whose valid time is closest to now
    is never more than about 90 minutes off. Items with no readable valid time count only when none has one.
    """
    now = now or datetime.now(UTC)
    timed = [(parse_time(item.get("validTime")), item) for item in items]
    times = {when for when, _ in timed if when}
    if not times:
        return list(items), None
    best = min(times, key=lambda when: abs((when - now).total_seconds()))
    return [item for when, item in timed if when == best], best


async def gairmets(client, *_):
    """US Graphical AIRMETs nearest to now: turbulence, icing, low cloud, wind shear."""
    data, valid_at = _nearest_snapshot(await _awc(client, "gairmet"))
    features = []
    seen = set()
    for item in data:
        code = item.get("hazard")
        key = (item.get("tag"), code, json.dumps(item.get("coords"), sort_keys=True)[:200])
        if key in seen:
            continue
        seen.add(key)
        features.append(_area(item.get("coords"), f"{hazard_name(code)} G-AIRMET",
            flight_levels(item.get("base"), item.get("top")) or str(item.get("product") or "").title(), code,
            **{"Hazard": hazard_name(code), "Product": str(item.get("product") or "").title() or None,
               "Valid": iso(parse_time(item.get("validTime"))), "Issued": iso(parse_time(item.get("issueTime"))),
               "Due to": item.get("dueTo")}))
    note = "Graphical AIRMETs over the US, from the NOAA Aviation Weather Center"
    note += f", the forecast snapshot valid at {valid_at:%H:%M} UTC (the one nearest to now)." if valid_at else "."
    return collect(features), note


async def pilot_reports(client, *_):
    """Pilot reports of turbulence and icing over the last two hours (opt-in: AWC_PIREPS_ENABLED=1)."""
    raw = await client.read(f"{AWC}/pirep", {"format": "json", "age": 2, "bbox": "15,-170,75,-50"})
    data = json.loads(raw) if raw else []
    if not isinstance(data, list):
        raise FeedError("Pilot reports were not a list.")
    features = []
    for item in data:
        turbulence = item.get("tbInt1")
        icing = item.get("icgInt1")
        kind = "Turbulence" if turbulence else "Icing" if icing else "Report"
        features.append(point(item.get("lon"), item.get("lat"), f"{kind} reported by {item.get('acType') or 'an aircraft'}",
            _report_level(item.get("fltLvl")) or "",
            url=AWC_DOCS, **{"Turbulence": turbulence, "Icing": icing, "Observed": iso(parse_time(item.get("obsTime"))),
                             "Report": str(item.get("rawOb") or "")[:400]}))
    return collect(features), "North American pilot reports from the last two hours, NOAA Aviation Weather Center. Results may be capped."


def _report_level(value):
    """A pilot report's flight level (hundreds of feet) as one level, e.g. "FL350" or "8,000 ft"."""
    hundreds = finite(value)
    return flight_levels(hundreds * 100, hundreds * 100) if hundreds is not None else None


# --- Open Glider Network -----------------------------------------------------------------------------------
OGN_LIVE = "https://live.glidernet.org/lxml.php"
OGN_DDB = "https://ddb.glidernet.org/download/?j=1"
OGN_TYPES = {"1": "Glider", "2": "Tow plane", "3": "Helicopter", "4": "Parachute", "5": "Drop plane", "6": "Hang glider",
             "7": "Paraglider", "8": "Powered aircraft", "9": "Jet", "11": "Balloon", "12": "Airship", "13": "Drone"}


async def _ogn_registry(client):
    """The device database as {device id: (tracked, identified, registration, competition number)}."""
    async def load():
        try:
            data = json.loads(await client.read(OGN_DDB, max_bytes=40_000_000))
        except ValueError as error:
            raise FeedError("The OGN device database answered with something that is not JSON.") from error
        devices = data.get("devices") if isinstance(data, dict) else None
        if not isinstance(devices, list):
            raise FeedError("The OGN device database did not return a list.")
        return {str(item.get("device_id") or "").upper(): (item.get("tracked") != "N", item.get("identified") == "Y",
                                                           item.get("registration") or "", item.get("cn") or "")
                for item in devices if item.get("device_id")}
    return await client.cached(("ogn-ddb",), 6 * 3600, load)


def ogn_markers(text, registry):
    """Parse OGN's live XML markers, applying the owners' privacy choices."""
    try:
        root = ElementTree.fromstring(text)
    except ElementTree.ParseError as error:
        raise FeedError("The Open Glider Network answered with something that is not XML.") from error
    features = []
    for marker in root.iter("m"):
        fields = (marker.get("a") or "").split(",")
        if len(fields) < 10:
            continue
        lat, lon = finite(fields[0]), finite(fields[1])
        device = next((part.strip().upper() for part in fields[10:] if len(part.strip()) == 6 and _is_hex(part.strip())), "")
        tracked, identified, registration, competition = registry.get(device, (True, False, "", ""))
        if not tracked:
            continue  # the owner asked not to be tracked
        kind = OGN_TYPES.get(fields[10].strip() if len(fields) > 10 else "", "Aircraft")
        name = (competition or registration) if identified else ""
        features.append(point(lon, lat, f"{kind} {name}".strip() if name else f"{kind} (anonymous)", f"{finite(fields[4]) or 0:,.0f} m",
            url="https://live.glidernet.org/", **{"Altitude (m)": finite(fields[4]), "Last seen (UTC)": fields[5] or None,
                                                  "Track (°)": finite(fields[7]), "Speed (km/h)": finite(fields[8]),
                                                  "Climb (m/s)": finite(fields[9]), "Registration": registration if identified else None}))
    return collect(features)


def _is_hex(text):
    return all(ch in "0123456789ABCDEFabcdef" for ch in text)


async def _ogn(client, west, south, east, north):
    text = (await client.read(OGN_LIVE, {"a": 0, "b": f"{north:.3f}", "c": f"{south:.3f}", "d": f"{east:.3f}", "e": f"{west:.3f}", "z": 2})).decode("utf-8", "replace")
    try:
        registry = await _ogn_registry(client)
    except FeedError:
        registry = {}  # without the registry everyone is shown anonymously, which the rules allow
    return ogn_markers(text, registry)


async def all_gliders(client):
    """Everyone flying anywhere, by the same privacy rules."""
    return await _ogn(client, -180, -85, 180, 85)


async def gliders(client, lat, lon):
    features = await _ogn(client, *box(lat, lon, 250))
    return features, ("Live gliders, tow planes and paragliders within about 250 km, from the Open Glider Network "
                      "(ODbL). Owners who opted out are hidden; others are named only if they agreed.")
