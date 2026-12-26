"""What a layer's fields mean: plain code names, units, times and identities, read from the observations themselves."""

from collections import Counter
from datetime import UTC, datetime
from functools import lru_cache
import re

from app.services.feeds.geo import finite

# One unit name -> (what it measures, size in that measure's base unit, offset).
UNITS = {
    "m": ("length", 1, 0), "km": ("length", 1000, 0), "ft": ("length", 0.3048, 0), "mi": ("length", 1609.344, 0), "nm": ("length", 1852, 0),
    "cm": ("length", 0.01, 0), "mm": ("length", 0.001, 0), "in": ("length", 0.0254, 0),
    "kt": ("speed", 1852 / 3600, 0), "km/h": ("speed", 1 / 3.6, 0), "mph": ("speed", 0.44704, 0), "m/s": ("speed", 1, 0),
    "ft/min": ("climb", 0.00508, 0), "ft/s": ("speed", 0.3048, 0),
    "c": ("temperature", 1, 0), "f": ("temperature", 5 / 9, -32), "k": ("temperature", 1, -273.15),
    "w": ("power", 1, 0), "kw": ("power", 1e3, 0), "mw": ("power", 1e6, 0), "gw": ("power", 1e9, 0),
    "hpa": ("pressure", 1, 0), "mb": ("pressure", 1, 0), "min": ("time", 60, 0), "h": ("time", 3600, 0), "days": ("time", 86400, 0), "s": ("time", 1, 0),
}
SPELLINGS = {
    "meter": "m", "metre": "m", "kilometer": "km", "kilometre": "km", "kms": "km", "foot": "ft", "feet": "ft", "mile": "mi", "statute mile": "mi",
    "nautical mile": "nm", "nmi": "nm", "knot": "kt", "kts": "kt", "kn": "kt", "kph": "km/h", "kmh": "km/h", "kmph": "km/h", "mi/h": "mph", "mps": "m/s",
    "celsius": "c", "fahrenheit": "f", "kelvin": "k", "megawatt": "mw", "gigawatt": "gw", "kilowatt": "kw", "watt": "w", "fpm": "ft/min",
    "minute": "min", "mins": "min", "hour": "h", "hr": "h", "hrs": "h", "day": "days", "second": "s", "sec": "s", "inch": "in", "inches": "in",
}
# Identities that name one physical thing. A title never does: two ships may share one.
IDENTITIES = {"icao_address": "ICAO address", "norad_id": "NORAD ID", "mmsi": "MMSI", "observation_id": "_observation_id"}
TIME_WORDS = ("event_time", "detected", "observed", "observation", "position_time", "report_time", "issued", "valid_from", "from_utc",
              "launch_time", "added", "updated", "time", "date", "utc", "started", "start")


@lru_cache(maxsize=4096)
def field_name(key):
    return re.sub(r"[\W_]+", "_", key.lower()).strip("_") or key


def unit_name(text):
    """The short code of a unit however it is written, or None."""
    text = re.sub(r"[°.]", "", str(text or "").strip().lower())
    for form in (text, text.removesuffix("s"), text.removesuffix("es")):
        form = SPELLINGS.get(form, form)
        if form in UNITS:
            return form
    return None


@lru_cache(maxsize=4096)
def unit_of(key):
    """The unit a field is published in, from its own name: "Ground speed (kt)" is in kt."""
    found = re.search(r"\(([^()]+)\)\s*$", key)
    return unit_name(found.group(1)) if found else None


@lru_cache(maxsize=4096)
def base_name(key):
    """The field's code name without its unit: barometric_altitude for "Barometric altitude (ft)"."""
    return field_name(re.sub(r"\s*\([^()]*\)\s*$", "", key))


def convert(value, unit, target):
    """A number in another unit of the same kind. Feet cannot become knots."""
    a, b = UNITS.get(unit_name(unit)), UNITS.get(unit_name(target))
    if not a or not b or a[0] != b[0]:
        raise ValueError(f"{unit} cannot be compared with {target or 'a field that has no unit'}.")
    return ((value + a[2]) * a[1]) / b[1] - b[2]


def parse_time(value):
    """A UTC time from the ways feeds write one, or None. A time without a zone is UTC: every feed here publishes UTC."""
    if value is None or isinstance(value, bool):
        return None
    text = str(value).strip()
    try:
        if re.fullmatch(r"\d{14}", text):
            return datetime.strptime(text, "%Y%m%d%H%M%S").replace(tzinfo=UTC)
        if re.fullmatch(r"\d{10}(\.\d+)?|\d{13}", text):
            number = float(text)
            return datetime.fromtimestamp(number / 1000 if number > 1e11 else number, UTC)
        stamp = datetime.fromisoformat(re.sub(r"\s*(UTC|GMT)$", "", text))
    except (ValueError, OverflowError, OSError):
        return None
    return stamp if stamp.tzinfo else stamp.replace(tzinfo=UTC)


def names_of(features):
    """code name -> the published key, for every public field in these observations."""
    names, observed, points, seen = {}, False, False, set()
    for feature in features:
        points = points or feature.geometry.get("type") == "Point"
        observed = observed or "_observation_id" in feature.properties
        for key in feature.properties:
            if key not in seen:  # thousands of rows share a few keys: each is named once
                seen.add(key)
                if not key.startswith("_"):
                    names.setdefault(field_name(key), key)
    if observed:
        names["observation_id"] = "_observation_id"
    if points:
        names.setdefault("lat", "Latitude")
        names.setdefault("lon", "Longitude")
    return names


def match(name, names):
    """The code name of the field meant by `name`, or None when nothing or more than one thing fits."""
    code = re.sub(r"_(knots?|kts)$", "_kt", field_name(name))
    if code in names:
        return code
    if code == "name" and "title" in names:
        return "title"
    bases = {key: base_name(original) for key, original in names.items()}
    possible = [key for key in names if key.endswith("_" + code)] or [key for key, base in bases.items() if base == code or base.endswith("_" + code)]
    if not possible and code == "speed":
        # A plain "speed" is the one speed published. An airspeed is never answered with a ground speed.
        possible = [key for key in names if key.startswith(("ground_speed_", "speed_"))]
    return possible[0] if len(possible) == 1 else None


def time_field(features, names):
    """The field that says when each observation happened: the best-named one whose values really are times."""
    sample = features[:200]
    best = None
    for key, original in names.items():
        rank = next((at for at, word in enumerate(TIME_WORDS) if word in key), None)
        if rank is None or unit_of(original):
            continue
        values = [row.properties.get(original) for row in sample if row.properties.get(original) is not None]
        if values and sum(parse_time(v) is not None for v in values) >= 0.8 * len(values) and (best is None or rank < best[0]):
            best = (rank, key)
    return best and best[1]


def identity(properties):
    """(field, value) that names one physical thing, or None."""
    for code, key in IDENTITIES.items():
        value = properties.get(key)
        if value is not None and str(value).strip():
            return code, str(value).strip().lower()
    return None


def profile(features):
    """Each field's type, unit, how many rows carry it, its range, and common values of a short text field."""
    names = names_of(features)
    when = time_field(features, names)
    out = {}
    for code, key in names.items():
        if key in ("Latitude", "Longitude"):
            continue
        values = [row.properties[key] for row in features if row.properties.get(key) is not None]
        numbers = [number for value in values if not isinstance(value, (bool, str)) and (number := finite(value)) is not None]
        entry = {"present": len(values)}
        if values and len(numbers) == len(values):
            entry |= {"type": "number", "unit": unit_of(key), "minimum": min(numbers), "maximum": max(numbers)}
        elif code == when:
            stamps = sorted(stamp for value in values if (stamp := parse_time(value)))
            entry |= {"type": "time", "earliest": stamps[0].isoformat(), "latest": stamps[-1].isoformat()}
        elif values and all(isinstance(value, bool) for value in values):
            entry["type"] = "true or false"
        else:
            common = Counter(str(value)[:60] for value in values)
            entry["type"] = "text"
            if len(common) <= 40:
                entry["values"] = [value for value, _ in common.most_common(12)]
        out[code] = {k: v for k, v in entry.items() if v is not None}
    return {"fields": out, "time_field": when, "identity": next((code for code in IDENTITIES if code in out), None)}
