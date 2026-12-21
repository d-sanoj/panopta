"""Lines people travel and things run along: railways, bus routes, ferries, runways, pipelines, cables,
airspace and official boundaries.

Every feature carries `_draw` (rail, bus, stop, ferry, runway, taxiway, apron, pipeline, cable, airspace,
boundary), which the browser's ways renderer reads to draw it like the real thing: a raised track bed with
rails and sleepers close up, a runway strip with its markings, a coloured bus line with its stops. The
underscore fields are drawing hints; the rest are the facts shown in the feature card.

Sources: OpenStreetMap through Overpass (ODbL), the US national rail network and FAA class airspace (US
public domain), OurAirports (public domain), geoBoundaries (CC BY 4.0 / ODbL), and two optional keyed
upgrades, openAIP airspace and Transitland routes.
"""

import asyncio
import math
import os
import re

from app.services import datastore, geography
from app.services.feeds.geo import collect, finite, json_data, point, shape
from app.services.feeds.http import FeedError

OSM_COPYRIGHT = "https://www.openstreetmap.org/copyright"
HEX = re.compile(r"^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$")
OPENAIP_KEY = os.environ.get("OPENAIP_API_KEY", "").strip()
TRANSITLAND_KEY = os.environ.get("TRANSITLAND_API_KEY", "").strip()


def css_color(value):
    """A tag or GTFS colour as #rrggbb, or None (named colours like "red" are left to the layer colour)."""
    match = HEX.match(str(value or "").strip())
    if not match:
        return None
    digits = match.group(1)
    if len(digits) == 3:
        digits = "".join(c * 2 for c in digits)
    return f"#{digits.lower()}"


def parts_of(geometry):
    """Overpass `geom` points as line parts. Points cut off by the query box arrive as null, which split a line."""
    parts, chunk = [], []
    for p in geometry or []:
        lon, lat = (finite(p.get("lon")), finite(p.get("lat"))) if isinstance(p, dict) else (None, None)
        if lon is not None and lat is not None:
            chunk.append([round(lon, 6), round(lat, 6)])
            continue
        if len(chunk) >= 2:
            parts.append(chunk)
        chunk = []
    if len(chunk) >= 2:
        parts.append(chunk)
    return parts


def number(value):
    """The first number in a tag value ("1435;1000" → 1435, "12 m" → 12), or None."""
    match = re.search(r"-?\d+(?:\.\d+)?", str(value or ""))
    return float(match.group()) if match else None


def yes(value):
    return str(value or "").strip().lower() not in ("", "no", "false", "0")


async def osm(client, query):
    from app.services.feeds.world import overpass

    return (await overpass(client, query)).get("elements", [])


def osm_url(element):
    return f"https://www.openstreetmap.org/{element.get('type')}/{element.get('id')}"


# Railways -----------------------------------------------------------------------------------------------------

RAIL_KINDS = {"rail": "Railway", "light_rail": "Light rail", "subway": "Metro", "tram": "Tramway",
              "narrow_gauge": "Narrow-gauge railway", "monorail": "Monorail", "funicular": "Funicular",
              "preserved": "Heritage railway", "construction": "Railway under construction"}


def rail_feature(element):
    tags = element.get("tags") or {}
    kind = tags.get("railway")
    parts = parts_of(element.get("geometry"))
    if kind not in RAIL_KINDS or not parts:
        return None
    gauge = number(tags.get("gauge"))
    label = RAIL_KINDS[kind]
    service = tags.get("service")
    title = tags.get("name") or tags.get("ref") or (f"{label} ({service})" if service else label)
    electrified = tags.get("electrified")
    return shape({"type": "MultiLineString", "coordinates": parts}, title,
                 " · ".join(filter(None, (label, tags.get("operator")))), url=osm_url(element),
                 _draw="rail", _kind=kind, _service=service, _usage=tags.get("usage"),
                 _bridge=yes(tags.get("bridge")), _tunnel=yes(tags.get("tunnel")) or tags.get("location") == "underground",
                 _gauge=gauge / 1000 if gauge and 300 < gauge < 2000 else None,
                 **{"Line": tags.get("line") or tags.get("ref"), "Operator": tags.get("operator"), "Usage": tags.get("usage"),
                    "Service track": service, "Gauge (mm)": int(gauge) if gauge else None,
                    "Electrified": None if not electrified else "No" if electrified == "no" else electrified.replace("_", " "),
                    "Voltage (V)": number(tags.get("voltage")), "Max speed": tags.get("maxspeed"),
                    "Tracks": number(tags.get("tracks")), "Bridge": yes(tags.get("bridge")) or None,
                    "Tunnel": yes(tags.get("tunnel")) or None, "Opened": tags.get("start_date")})


async def rail_lines(client, lat, lon):
    from app.services.feeds.world import box

    # Every track close to the view comes first and in full; the wider ring around it is capped, so a dense
    # city's yards can never crowd out the line under the camera.
    near, area = box(lat, lon, .015), box(lat, lon, .045)
    rails = f'way["railway"~"^({"|".join(RAIL_KINDS)})$"]'
    elements = await osm(client, f'[out:json][timeout:60];{rails}({near})->.near;.near out tags geom({area});'
                                 f'({rails}({area}); - .near;)->.far;.far out tags geom({area}) 3000;')
    features = collect(rail_feature(element) for element in elements)
    return features, f"{len(features):,} mapped track sections near the view, from OpenStreetMap contributors (ODbL)."


# Passenger, freight and owner codes the US national rail network uses.
US_PASSENGER = {"A": "Amtrak", "C": "Commuter rail", "T": "Tourist railway", "X": "Amtrak and commuter rail",
                "B": "Amtrak and commuter rail", "R": "Rapid transit"}
US_RAIL = "https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_North_American_Rail_Network_Lines/FeatureServer/0/query"


async def us_rail_network(client, lat, lon):
    half = .35
    data = await json_data(client, US_RAIL, {
        "f": "geojson", "where": "1=1", "geometry": f"{lon - half},{lat - half},{lon + half},{lat + half}",
        "geometryType": "esriGeometryEnvelope", "inSR": 4326, "outSR": 4326, "spatialRel": "esriSpatialRelIntersects",
        "outFields": "RROWNER1,RROWNER2,TRKRGHTS1,SUBDIV,YARDNAME,PASSNGR,TRACKS,NET,MILES,STATEAB,COUNTRY",
        "resultRecordCount": 2000,
    })
    if not isinstance(data.get("features"), list):
        raise FeedError("The US rail network service did not return lines.")
    features = []
    for row in data["features"]:
        attrs = row.get("properties") or {}
        owner = attrs.get("RROWNER1")
        passengers = US_PASSENGER.get(attrs.get("PASSNGR") or "")
        tracks = attrs.get("TRACKS") if isinstance(attrs.get("TRACKS"), int) else None
        yard = attrs.get("YARDNAME")
        title = attrs.get("SUBDIV") or yard or (f"{owner} line" if owner else "Rail line")
        features.append(shape(row.get("geometry"), title, " · ".join(filter(None, ("Rail line", owner, passengers))),
                              url="https://geodata.bts.gov/datasets/usdot::north-american-rail-network-lines/about",
                              _draw="rail", _kind="rail", _service="yard" if yard else None, _tracks=tracks,
                              **{"Owner": owner, "Second owner": attrs.get("RROWNER2"), "Trackage rights": attrs.get("TRKRGHTS1"),
                                 "Subdivision": attrs.get("SUBDIV"), "Yard": yard, "Passenger service": passengers,
                                 "Main tracks": tracks or None, "Length (mi)": round(attrs["MILES"], 2) if finite(attrs.get("MILES")) else None,
                                 "State": attrs.get("STATEAB")}))
    note = "US and Canada rail lines from the North American Rail Network (US DOT BTS, public domain)."
    if data.get("exceededTransferLimit"):
        note += " Showing the first 2,000 lines; zoom in for the rest."
    return collect(features), note


# Bus routes, ferries ------------------------------------------------------------------------------------------

BUS_KINDS = {"bus": "Bus route", "trolleybus": "Trolleybus route", "minibus": "Minibus route", "share_taxi": "Shared taxi route"}


def route_features(element, draw="bus"):
    """A route relation as one line feature, and its stops as points."""
    tags = element.get("tags") or {}
    parts, stops = [], []
    for member in element.get("members") or []:
        role = member.get("role") or ""
        if member.get("type") == "way" and not role.startswith(("platform", "stop")):
            parts.extend(parts_of(member.get("geometry")))
        elif member.get("type") == "node" and role.startswith(("stop", "platform")):
            stops.append(member)
    if not parts:
        return []
    label = BUS_KINDS.get(tags.get("route"), "Route")
    ref = tags.get("ref")
    name = tags.get("name") or (f"{label} {ref}" if ref else label)
    color = css_color(tags.get("colour"))
    route = shape({"type": "MultiLineString", "coordinates": parts}, name,
                  " · ".join(filter(None, (label, tags.get("network"), tags.get("operator")))), url=osm_url(element),
                  _draw=draw, _tint=color, _ref=ref,
                  **{"Route": ref, "From": tags.get("from"), "To": tags.get("to"), "Network": tags.get("network"),
                     "Operator": tags.get("operator"), "Runs": tags.get("opening_hours"), "Every": tags.get("interval")})
    out = [route] if route else []
    for stop in stops:
        out.append(point(stop.get("lon"), stop.get("lat"), f"Stop on {ref or name}", label, url=f"https://www.openstreetmap.org/node/{stop.get('ref')}",
                         _draw="stop", _tint=color, _id=f"n{stop.get('ref')}"))
    return out


async def osm_bus_routes(client, lat, lon):
    from app.services.feeds.world import box

    area = box(lat, lon, .03)
    elements = await osm(client, f'[out:json][timeout:60];relation["route"~"^(bus|trolleybus|minibus|share_taxi)$"]({area});'
                                 f'out tags geom({area}) 250;')
    features, seen = [], set()
    for element in elements:
        for feature in route_features(element):
            key = feature.properties.get("_id")
            if key:
                if key in seen:
                    continue
                seen.add(key)
            features.append(feature)
    routes = sum(1 for feature in features if feature.properties.get("_draw") == "bus")
    return features, f"{routes:,} bus routes mapped in OpenStreetMap near the view (ODbL)."


async def ferry_routes(client, lat, lon):
    from app.services.feeds.world import box

    area = box(lat, lon, 1.2)
    elements = await osm(client, f'[out:json][timeout:60];way["route"="ferry"]({area});out tags geom({area}) 900;')
    features = []
    for element in elements:
        tags = element.get("tags") or {}
        parts = parts_of(element.get("geometry"))
        if not parts:
            continue
        cars = yes(tags.get("motor_vehicle")) or yes(tags.get("motorcar"))
        features.append(shape({"type": "MultiLineString", "coordinates": parts}, tags.get("name") or "Ferry route",
                              " · ".join(filter(None, ("Ferry", tags.get("operator")))), url=osm_url(element),
                              _draw="ferry", **{"Operator": tags.get("operator"), "Crossing time": tags.get("duration"),
                                                "Carries cars": cars or None, "Foot passengers": yes(tags.get("foot")) or None,
                                                "From": tags.get("from"), "To": tags.get("to")}))
    return features, f"{len(features):,} ferry routes mapped in OpenStreetMap around the view (ODbL)."


# Pipelines and cables -----------------------------------------------------------------------------------------

SUBSTANCES = {"gas": "Gas", "natural_gas": "Gas", "oil": "Oil", "crude_oil": "Oil", "fuel": "Fuel", "water": "Water",
              "sewage": "Sewage", "heat": "District heating", "hot_water": "District heating", "steam": "Steam",
              "hydrogen": "Hydrogen", "carbon_dioxide": "CO₂", "rainwater": "Storm water", "wastewater": "Sewage"}


async def pipelines(client, lat, lon):
    from app.services.feeds.world import box

    area = box(lat, lon, .12)
    elements = await osm(client, f'[out:json][timeout:60];way["man_made"="pipeline"]({area});out tags geom({area}) 1500;')
    features = []
    for element in elements:
        tags = element.get("tags") or {}
        parts = parts_of(element.get("geometry"))
        if not parts:
            continue
        substance = (tags.get("substance") or tags.get("type") or "").lower()
        label = SUBSTANCES.get(substance, substance.replace("_", " ").capitalize() or "Unknown")
        location = (tags.get("location") or "underground").lower()
        diameter = number(tags.get("diameter"))
        features.append(shape({"type": "MultiLineString", "coordinates": parts}, tags.get("name") or f"{label} pipeline",
                              " · ".join(filter(None, ("Pipeline", label, tags.get("operator")))), url=osm_url(element),
                              _draw="pipeline", _substance=substance or None, _buried=location not in ("overground", "overhead", "aboveground"),
                              _diameter=diameter / 1000 if diameter and diameter < 4000 else None,
                              **{"Carries": label, "Where": location.replace("_", " "), "Diameter (mm)": diameter,
                                 "Operator": tags.get("operator"), "Pressure": tags.get("pressure")}))
    return features, f"{len(features):,} mapped pipelines near the view, from OpenStreetMap contributors (ODbL)."


async def cable_lines(client, lat, lon):
    from app.services.feeds.world import box

    area = box(lat, lon, .08)
    elements = await osm(client, f'[out:json][timeout:60];(way["telecom"="line"]({area});way["communication"="line"]({area});'
                                 f'way["power"="cable"]({area}););out tags geom({area}) 1500;')
    features = []
    for element in elements:
        tags = element.get("tags") or {}
        parts = parts_of(element.get("geometry"))
        if not parts:
            continue
        power = tags.get("power") == "cable"
        label = "Power cable" if power else "Telecom cable"
        features.append(shape({"type": "MultiLineString", "coordinates": parts}, tags.get("name") or label,
                              " · ".join(filter(None, (label, tags.get("operator")))), url=osm_url(element),
                              _draw="cable", _cable="power" if power else "telecom",
                              **{"Operator": tags.get("operator"), "Voltage (V)": number(tags.get("voltage")),
                                 "Medium": tags.get("telecom:medium"), "Where": tags.get("location")}))
    return features, f"{len(features):,} mapped telecom and buried power cables near the view (OpenStreetMap, ODbL)."


# Runways and airfields ----------------------------------------------------------------------------------------

DEFAULT_WIDTH = {"runway": 45, "taxiway": 18, "stopway": 45, "taxilane": 12}


async def osm_airfields(client, lat, lon):
    from app.services.feeds.world import box

    area = box(lat, lon, .06)
    elements = await osm(client, f'[out:json][timeout:60];(way["aeroway"~"^(runway|taxiway|stopway|taxilane|apron|helipad)$"]({area});'
                                 f'nwr["aeroway"="aerodrome"]({area}););out tags geom({area}) 3000;')
    features = []
    for element in elements:
        tags = element.get("tags") or {}
        kind = tags.get("aeroway")
        if kind == "aerodrome":
            bounds = element.get("bounds")
            lon_c = element.get("lon") if element.get("type") == "node" else (bounds["minlon"] + bounds["maxlon"]) / 2 if bounds else None
            lat_c = element.get("lat") if element.get("type") == "node" else (bounds["minlat"] + bounds["maxlat"]) / 2 if bounds else None
            features.append(point(lon_c, lat_c, tags.get("name") or "Airfield", "Aerodrome", url=osm_url(element),
                                  _draw="aerodrome", **{"ICAO": tags.get("icao"), "IATA": tags.get("iata"), "Operator": tags.get("operator")}))
            continue
        parts = parts_of(element.get("geometry"))
        if not parts:
            continue
        ring = parts[0]
        closed = len(parts) == 1 and len(ring) >= 4 and ring[0] == ring[-1]
        surface = tags.get("surface")
        details = {"Surface": surface, "Width (m)": number(tags.get("width")), "Length (m)": number(tags.get("length")),
                   "Lit": yes(tags.get("lit")) or None}
        if kind in ("apron", "helipad") or (closed and tags.get("area") == "yes"):
            features.append(shape({"type": "Polygon", "coordinates": [ring]} if closed else {"type": "MultiLineString", "coordinates": parts},
                                  tags.get("ref") or tags.get("name") or kind.capitalize(), kind.capitalize(), url=osm_url(element),
                                  _draw="apron" if kind != "helipad" else "helipad", _surface=surface, **details))
            continue
        width = number(tags.get("width"))
        features.append(shape({"type": "MultiLineString", "coordinates": parts},
                              f"Runway {tags['ref']}" if kind == "runway" and tags.get("ref") else tags.get("ref") or tags.get("name") or kind.capitalize(),
                              kind.capitalize(), url=osm_url(element), _draw="runway" if kind in ("runway", "stopway") else "taxiway",
                              _width=width if width and 3 <= width <= 120 else DEFAULT_WIDTH.get(kind, 20), _surface=surface,
                              _ref=tags.get("ref") if kind == "runway" else None, **details))
    return features, "Runways, taxiways and aprons mapped in OpenStreetMap near the view (ODbL)."


AIRFIELD_KINDS = {"small_airport": ("Small airfield", "#9fd3a5"), "heliport": ("Heliport", "#f5c26b"),
                  "seaplane_base": ("Seaplane base", "#7cc8ff"), "balloonport": ("Balloon port", "#ff9fb2"),
                  "medium_airport": ("Medium airport", "#b8c7d1"), "large_airport": ("Large airport", "#ffffff")}


@datastore.follows("places/airfields.json.gz")
def airfield_table():
    return datastore.read_json("places/airfields.json.gz")


def near(rows, lat, lon, radius_km, at=lambda row: (row[0], row[1])):
    dlat = radius_km / 111.32
    dlon = radius_km / (111.32 * max(.05, math.cos(math.radians(lat))))
    for row in rows:
        y, x = at(row)
        if abs(y - lat) <= dlat and abs(((x - lon + 180) % 360) - 180) <= dlon:
            yield row


async def airfields(client, lat, lon):
    table = airfield_table()
    columns = {name: i for i, name in enumerate(table["meta"]["airport_columns"])}
    features = []
    for row in near(table["airports"], lat, lon, 450, at=lambda r: (r[columns["lat"]], r[columns["lon"]])):
        kind = row[columns["type"]]
        if kind in ("large_airport", "medium_airport"):
            continue  # the Airports layer shows these
        label, color = AIRFIELD_KINDS.get(kind, ("Airfield", "#cccccc"))
        ident = row[columns["ident"]]
        place = ", ".join(filter(None, (row[columns["city"]], row[columns["country"]])))
        features.append(point(row[columns["lon"]], row[columns["lat"]], row[columns["name"]], f"{label} · {place}" if place else label,
                              url=f"https://ourairports.com/airports/{ident}/", _color=color,
                              **{"Ident": ident, "Kind": label, "Elevation (ft)": row[columns["elevation"]],
                                 "Runways": row[columns["runways"]] or None}))
    return collect(features), "Small airfields, heliports and seaplane bases within about 450 km, from OurAirports (public domain)."


FT = .3048


def destination(lat, lon, bearing, metres):
    """The point `metres` away along `bearing` (degrees from north), on a sphere."""
    r = 6371008.8
    d, b = metres / r, math.radians(bearing)
    p1, l1 = math.radians(lat), math.radians(lon)
    p2 = math.asin(math.sin(p1) * math.cos(d) + math.cos(p1) * math.sin(d) * math.cos(b))
    l2 = l1 + math.atan2(math.sin(b) * math.sin(d) * math.cos(p1), math.cos(d) - math.sin(p1) * math.sin(p2))
    return math.degrees(p2), (math.degrees(l2) + 540) % 360 - 180


def ident_heading(ident):
    """A runway end's heading from its number: "09" → 90°, "27L" → 270°; None for helipads and letters."""
    match = re.match(r"^0?(\d{1,2})[LRCGSWT]?$", str(ident or "").strip().upper())
    if not match or not 1 <= int(match.group(1)) <= 36:
        return None
    return int(match.group(1)) * 10.0


def runway_ends(runway, airport):
    """((lat, lon), (lat, lon), estimated) for a runway: its surveyed ends, or ends laid out from the airport's
    reference point along the runway's heading and length when OurAirports has no end positions."""
    le, he = runway["le"], runway["he"]
    if le[1] is not None and he[1] is not None and (le[1], le[2]) != (he[1], he[2]):
        return (le[1], le[2]), (he[1], he[2]), False
    heading = runway["heading"] if runway["heading"] is not None else ident_heading(le[0])
    length = runway["length_ft"]
    if heading is None or not length or not airport:
        return None
    half = length * FT / 2
    lat, lon = airport
    back = destination(lat, lon, heading + 180, half)
    ahead = destination(lat, lon, heading, half)
    return back, ahead, True


SURFACES = (("asp", "asphalt"), ("bit", "asphalt"), ("con", "concrete"), ("pem", "asphalt"), ("tar", "asphalt"),
            ("grs", "grass"), ("gras", "grass"), ("turf", "grass"), ("gre", "gravel"), ("grv", "gravel"), ("grav", "gravel"),
            ("dirt", "dirt"), ("clay", "dirt"), ("sand", "sand"), ("snow", "snow"), ("ice", "snow"), ("wat", "water"),
            ("coral", "gravel"), ("mat", "metal"), ("psp", "metal"), ("alum", "metal"), ("roof", "concrete"))


def surface_kind(text):
    text = str(text or "").lower()
    for code, kind in SURFACES:
        if text.startswith(code) or code in text:
            return kind
    return "asphalt" if not text else "unknown"


async def runways(client, lat, lon):
    table = airfield_table()
    columns = {name: i for i, name in enumerate(table["meta"]["airport_columns"])}
    rcol = {name: i for i, name in enumerate(table["meta"]["runway_columns"])}
    airports = {row[columns["ident"]]: row for row in table["airports"]}
    features = []
    radius = 160
    for row in table["runways"]:
        airport = airports.get(row[rcol["airport"]])
        if not airport:
            continue
        ref = (airport[columns["lat"]], airport[columns["lon"]])
        if not next(near([ref], lat, lon, radius, at=lambda r: r), None):
            continue
        runway = {"le": (row[rcol["le_ident"]], row[rcol["le_lat"]], row[rcol["le_lon"]]),
                  "he": (row[rcol["he_ident"]], row[rcol["he_lat"]], row[rcol["he_lon"]]),
                  "heading": row[rcol["le_heading"]], "length_ft": row[rcol["length_ft"]]}
        ends = runway_ends(runway, ref)
        if not ends:
            continue
        (lat1, lon1), (lat2, lon2), estimated = ends
        width_ft = row[rcol["width_ft"]]
        surface = row[rcol["surface"]]
        idents = "/".join(filter(None, (row[rcol["le_ident"]], row[rcol["he_ident"]])))
        water = surface_kind(surface) == "water" or airport[columns["type"]] == "seaplane_base"
        features.append(shape({"type": "LineString", "coordinates": [[round(lon1, 6), round(lat1, 6)], [round(lon2, 6), round(lat2, 6)]]},
                              f"Runway {idents}" if idents else "Runway", airport[columns["name"]],
                              url=f"https://ourairports.com/airports/{airport[columns['ident']]}/",
                              _draw="runway", _width=round(width_ft * FT, 1) if width_ft and 10 <= width_ft <= 400 else None,
                              _surface="water" if water else surface_kind(surface), _ref=idents or None,
                              _ends=f"{row[rcol['le_ident']] or ''}|{row[rcol['he_ident']] or ''}", _estimated=estimated,
                              **{"Airport": airport[columns["name"]], "Length (ft)": runway["length_ft"], "Width (ft)": width_ft,
                                 "Surface": surface, "Lighted": bool(row[rcol["lighted"]]) or None,
                                 "Position": "Estimated from the airport's reference point and heading" if estimated else None}))
    return collect(features), f"Runways within about {radius} km, drawn from OurAirports' runway ends (public domain)."


# Airspace -----------------------------------------------------------------------------------------------------

FAA_CLASS = "https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/Class_Airspace/FeatureServer/0/query"
AIRSPACE_COLORS = {"A": "#ff6b6b", "B": "#4c9dff", "C": "#d36bff", "D": "#4c9dff", "E": "#d36bff", "F": "#ffb347",
                   "G": "#9fe0a8", "R": "#ff5d5d", "P": "#ff2f2f", "DANGER": "#ff9b45", "TMZ": "#ffd166", "OTHER": "#c0c8d2"}
FL180_FT = 17999


def faa_limit(value, unit, code, ceiling):
    """(metres, above ground?) for an FAA limit. -9998 means "up to but not including FL180"."""
    value = finite(value)
    if value is None:
        return None, False
    if value == -9998:
        return FL180_FT * FT, False
    if str(unit or "").upper() == "FL":
        return value * 100 * FT, False
    above_ground = str(code or "").upper() in ("SFC", "AGL")
    if ceiling and above_ground and value == 0:
        return None, False
    return value * FT, above_ground


async def faa_airspace(client, lat, lon):
    half = 1.2
    data = await json_data(client, FAA_CLASS, {
        "f": "geojson", "where": "CLASS IN ('B','C','D') OR LOCAL_TYPE IN ('CLASS_E2','CLASS_E3','CLASS_E4')",
        "geometry": f"{lon - half},{lat - half},{lon + half},{lat + half}", "geometryType": "esriGeometryEnvelope",
        "inSR": 4326, "outSR": 4326, "spatialRel": "esriSpatialRelIntersects", "maxAllowableOffset": .0005,
        "outFields": "NAME,CLASS,LOCAL_TYPE,UPPER_VAL,UPPER_UOM,UPPER_CODE,LOWER_VAL,LOWER_UOM,LOWER_CODE,ICAO_ID,WKHR_RMK",
        "resultRecordCount": 1500,
    })
    if not isinstance(data.get("features"), list):
        raise FeedError("The FAA airspace service did not return shapes.")
    features = []
    for row in data["features"]:
        attrs = row.get("properties") or {}
        cls = str(attrs.get("CLASS") or "").upper()
        floor, floor_agl = faa_limit(attrs.get("LOWER_VAL"), attrs.get("LOWER_UOM"), attrs.get("LOWER_CODE"), False)
        ceiling, ceiling_agl = faa_limit(attrs.get("UPPER_VAL"), attrs.get("UPPER_UOM"), attrs.get("UPPER_CODE"), True)
        features.append(shape(row.get("geometry"), attrs.get("NAME") or f"Class {cls} airspace", f"Class {cls} airspace",
                              url="https://www.faa.gov/air_traffic/flight_info/aeronav/",
                              _draw="airspace", _class=cls, _tint=AIRSPACE_COLORS.get(cls, AIRSPACE_COLORS["OTHER"]),
                              _floor=floor or 0, _floor_agl=floor_agl or not floor, _ceiling=ceiling or 3000 * FT, _ceiling_agl=ceiling_agl,
                              **{"Floor": limit_text(attrs.get("LOWER_VAL"), attrs.get("LOWER_UOM"), attrs.get("LOWER_CODE")),
                                 "Ceiling": limit_text(attrs.get("UPPER_VAL"), attrs.get("UPPER_UOM"), attrs.get("UPPER_CODE")),
                                 "Airport": attrs.get("ICAO_ID"), "Hours": attrs.get("WKHR_RMK")}))
    return collect(features), "FAA class B, C, D and surface E airspace near the view, drawn between its floor and ceiling (public domain). Not for navigation."


def limit_text(value, unit, code):
    value = finite(value)
    if value is None:
        return None
    if value == -9998:
        return "Up to FL180"
    if value == 0 and str(code or "").upper() in ("SFC", ""):
        return "Surface"
    if str(unit or "").upper() == "FL":
        return f"FL{int(value):03d}"
    return f"{int(value):,} ft {code or 'MSL'}"


OPENAIP_TYPES = {1: "Restricted", 2: "Danger", 3: "Prohibited", 4: "CTR", 5: "TMZ", 6: "RMZ", 7: "TMA", 8: "TRA", 9: "TSA",
                 10: "FIR", 11: "UIR", 13: "ATZ", 14: "MATZ", 15: "Airway", 16: "MTR", 21: "Gliding sector",
                 26: "CTA", 28: "Sport and recreation", 29: "Low overflight restriction"}
OPENAIP_CLASSES = {0: "A", 1: "B", 2: "C", 3: "D", 4: "E", 5: "F", 6: "G"}


def openaip_limit(limit):
    """(metres, above ground?) for an openAIP limit: unit 0 m, 1 ft, 6 flight level; datum 0 ground, 1 MSL, 2 standard."""
    if not isinstance(limit, dict) or finite(limit.get("value")) is None:
        return None, False
    value, unit, datum = float(limit["value"]), limit.get("unit"), limit.get("referenceDatum")
    metres = value * 100 * FT if unit == 6 else value * FT if unit == 1 else value
    return metres, datum == 0


async def openaip_airspace(client, lat, lon):
    half = 1.5
    # The key travels in a header, so it never appears in a logged URL.
    data = await keyed_json(client, "https://api.core.openaip.net/api/airspaces", {
        "bbox": f"{lon - half},{lat - half},{lon + half},{lat + half}", "limit": 1000,
    }, {"x-openaip-api-key": OPENAIP_KEY})
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, list):
        raise FeedError("openAIP did not return airspaces.")
    features = []
    for item in items:
        kind = OPENAIP_TYPES.get(item.get("type"), "Airspace")
        cls = OPENAIP_CLASSES.get(item.get("icaoClass"))
        key = "R" if kind == "Restricted" else "P" if kind == "Prohibited" else "DANGER" if kind == "Danger" else "TMZ" if kind in ("TMZ", "RMZ") else cls or "OTHER"
        floor, floor_agl = openaip_limit(item.get("lowerLimit"))
        ceiling, ceiling_agl = openaip_limit(item.get("upperLimit"))
        if kind in ("FIR", "UIR"):
            continue  # flight information regions cover whole countries
        features.append(shape(item.get("geometry"), item.get("name") or kind, " · ".join(filter(None, (kind, f"Class {cls}" if cls else None))),
                              url="https://www.openaip.net/", _draw="airspace", _class=key, _tint=AIRSPACE_COLORS.get(key, AIRSPACE_COLORS["OTHER"]),
                              _floor=floor or 0, _floor_agl=floor_agl or not floor, _ceiling=ceiling if ceiling else 3000, _ceiling_agl=ceiling_agl,
                              **{"Kind": kind, "Class": cls, "Floor (m)": round(floor) if floor else 0, "Ceiling (m)": round(ceiling) if ceiling else None,
                                 "Country": item.get("country")}))
    return collect(features), "Airspace from openAIP (CC BY-NC 4.0), drawn between its floor and ceiling. Not for navigation."


async def keyed_json(client, url, params, headers):
    import json

    try:
        return json.loads(await client.read(url, params, headers=headers))
    except ValueError as error:
        raise FeedError("The service did not send JSON.") from error


# Transitland (optional key) ------------------------------------------------------------------------------------

async def transitland_routes(client, lat, lon):
    data = await keyed_json(client, "https://transit.land/api/v2/rest/routes", {
        "lat": f"{lat:.4f}", "lon": f"{lon:.4f}", "radius": 8000, "route_type": 3, "include_geometry": "true", "limit": 200,
    }, {"apikey": TRANSITLAND_KEY})
    routes = data.get("routes") if isinstance(data, dict) else None
    if not isinstance(routes, list):
        raise FeedError("Transitland did not return routes.")
    features = []
    for route in routes:
        agency = (route.get("agency") or {}).get("agency_name")
        short, long_name = route.get("route_short_name"), route.get("route_long_name")
        features.append(shape(route.get("geometry"), " · ".join(filter(None, (short, long_name))) or "Bus route",
                              " · ".join(filter(None, ("Bus route", agency))), url=f"https://www.transit.land/routes/{route.get('onestop_id')}",
                              _draw="bus", _tint=css_color(route.get("route_color")), _ref=short,
                              **{"Route": short, "Name": long_name, "Agency": agency}))
    return collect(features), "Bus routes from Transitland, with each operator's own timetable data."


# Official boundaries -------------------------------------------------------------------------------------------

GEOBOUNDARIES = "https://www.geoboundaries.org/api/current/gbOpen/{iso}/{level}/"
# Natural Earth splits a few countries into parts with their own codes; geoBoundaries uses the country's.
ISO_PARENTS = {"ENG": "GBR", "SCT": "GBR", "WLS": "GBR", "NIR": "GBR", "WSB": "GBR", "ESB": "GBR", "KOS": "XKX",
               "SDS": "SSD", "PSX": "PSE", "SAH": "ESH", "CYN": "CYP", "SOL": "SOM", "KAB": "KAZ", "ALD": "ALA"}


async def _boundaries(client, iso, level):
    async def load():
        about = await json_data(client, GEOBOUNDARIES.format(iso=iso, level=level))
        url = about.get("simplifiedGeometryGeoJSON") if isinstance(about, dict) else None
        if not url:
            return None
        data = await json_data_large(client, url)
        return {"about": {k: about.get(k) for k in ("boundaryName", "boundaryLicense", "boundarySource", "boundaryYearRepresented")},
                "features": data.get("features") or []}

    return await client.cached(("geoboundaries", iso, level), 30 * 86400, load)


async def json_data_large(client, url):
    import json

    return json.loads(await client.read(url, max_bytes=120_000_000))


def outline(geometry):
    rings = [] if not isinstance(geometry, dict) else [geometry["coordinates"]] if geometry.get("type") == "Polygon" \
        else geometry.get("coordinates", []) if geometry.get("type") == "MultiPolygon" else []
    return [[[round(x, 5), round(y, 5)] for x, y, *_ in ring] for polygon in rings for ring in polygon[:1] if len(ring) >= 4]


def touches_box(lines, west, south, east, north):
    return any(west <= x <= east and south <= y <= north for line in lines for x, y in line)


async def official_boundaries(client, lat, lon):
    iso = await asyncio.to_thread(geography.iso3_at, lon, lat)
    iso = ISO_PARENTS.get(iso, iso)
    if not iso:
        return [], "No country under the view."
    half = 4.0
    west, south, east, north = lon - half / max(.2, math.cos(math.radians(lat))), lat - half, lon + half / max(.2, math.cos(math.radians(lat))), lat + half
    features, about = [], None
    for level, depth in (("ADM1", 1), ("ADM2", 2)):
        try:
            data = await _boundaries(client, iso, level)
        except FeedError:
            data = None
        if not data:
            continue
        about = about or data["about"]
        for item in data["features"]:
            lines = outline(item.get("geometry"))
            if not lines or not touches_box(lines, west, south, east, north):
                continue
            props = item.get("properties") or {}
            name = props.get("shapeName") or props.get("shapeID") or f"{level} unit"
            features.append(shape({"type": "MultiLineString", "coordinates": lines}, name,
                                  f"{'First' if depth == 1 else 'Second'}-level division · {data['about'].get('boundaryName') or iso}",
                                  url="https://www.geoboundaries.org/countryDownloads.html", _draw="boundary", _level=depth,
                                  **{"Code": props.get("shapeISO") or None, "Level": level}))
    if not features:
        return [], f"geoBoundaries has no open first- or second-level divisions for {iso}."
    source = about.get("boundarySource") if about else None
    return collect(features), (f"Official divisions of {about.get('boundaryName') or iso} from geoBoundaries"
                               + (f" (source: {source})" if source else "") + f", {about.get('boundaryLicense') or 'open licence'}.")
