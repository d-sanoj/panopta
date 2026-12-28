import json
import math
from time import time
from urllib.parse import urlsplit

from app.models.layers import Feature


def finite(value):
    try:
        number = float(value)
        return number if math.isfinite(number) else None
    except (TypeError, ValueError):
        return None


def safe_link(value):
    if not isinstance(value, str):
        return None
    try:
        parts = urlsplit(value)
        return value if parts.scheme == "https" and parts.hostname else None
    except ValueError:
        return None


def _compact(value):
    # Six decimals is about 10 cm in degrees; longer floats only make big layers slower to send and parse.
    return round(value, 6) if isinstance(value, float) else value[:600] if isinstance(value, str) else value


def properties(title, subtitle="", url=None, photo=None, **details):
    result = {"title": str(title or "Unnamed")[:180], "subtitle": str(subtitle or "")[:220]}
    url = safe_link(url)
    # Our own image proxy (same origin) is allowed as a relative path.
    photo = photo if isinstance(photo, str) and photo.startswith("/api/v1/") and len(photo) < 400 else safe_link(photo)
    # Empty links are left out: on layers with thousands of features they add up.
    if url:
        result["url"] = url
    if photo:
        result["photo"] = photo
    result.update({key: _compact(value) for key, value in details.items()
                   if isinstance(value, (str, int, float, bool)) and (not isinstance(value, float) or math.isfinite(value))})
    return result


def point(lon, lat, title, subtitle="", **kwargs):
    lon, lat = finite(lon), finite(lat)
    if lon is None or lat is None or not (-180 <= lon <= 180 and -90 <= lat <= 90):
        return None
    return Feature(geometry={"type": "Point", "coordinates": [round(lon, 6), round(lat, 6)]}, properties=properties(title, subtitle, **kwargs))


def shape(geometry, title, subtitle="", **kwargs):
    if not isinstance(geometry, dict):
        return None
    kind, coords = geometry.get("type"), geometry.get("coordinates")
    if kind == "Point" and isinstance(coords, list) and len(coords) >= 2:
        return point(coords[0], coords[1], title, subtitle, **kwargs)
    if kind in {"LineString", "MultiLineString", "Polygon", "MultiPolygon"} and isinstance(coords, list) and coords:
        return Feature(geometry={"type": kind, "coordinates": coords}, properties=properties(title, subtitle, **kwargs))
    return None


def collect(features):
    return [feature for feature in features if feature is not None]


async def json_data(client, url, params=None):
    return json.loads(await client.read(url, params))


def ais_ship_type(code):
    """Readable AIS ship and cargo type (ITU-R M.1371 table 53), or None when not reported."""
    try:
        code = int(code)
    except (TypeError, ValueError):
        return None
    special = {30: "Fishing", 31: "Towing", 32: "Towing (large)", 33: "Dredging", 34: "Diving operations",
               35: "Military", 36: "Sailing", 37: "Pleasure craft", 50: "Pilot vessel", 51: "Search and rescue",
               52: "Tug", 53: "Port tender", 54: "Anti-pollution", 55: "Law enforcement", 58: "Medical transport"}
    if code in special:
        return special[code]
    return {2: "Wing in ground", 4: "High-speed craft", 6: "Passenger", 7: "Cargo", 8: "Tanker", 9: "Other"}.get(code // 10)


def reported_at(row):
    """When an ADS-B row's position was true (Unix time). The browser moves the aircraft on from that moment, so an
    answer that waited in a cache does not put it back to where it was."""
    age = row.get("seen_pos")
    return round(time() - (age if isinstance(age, (int, float)) and age > 0 else 0), 1)


def card(name, identifier):
    """The fields that tell the map which observation to open when the point is clicked."""
    return {"_observation": name, "_observation_id": identifier}
