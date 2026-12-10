"""Convert WGS84 grid references to decimal latitude and longitude."""

import re
from functools import lru_cache

import mgrs
from mgrs.core import MGRSError
from openlocationcode import openlocationcode as olc
from pyproj import Transformer

MGRS = re.compile(r"(?:\d{1,2}[C-HJ-NP-X]|[ABYZ])[A-HJ-NP-Z]{2}(?:\d{2}){0,5}", re.I)
UTM = re.compile(r"(?:UTM\s+)?(\d{1,2})\s*([NS])[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)", re.I)


class CoordinateError(ValueError):
    """A recognized coordinate format could not be resolved."""


def is_plus_code(code):
    return olc.isValid(code)


def is_short_plus_code(code):
    return olc.isShort(code)


def plus_code(code, reference):
    if is_short_plus_code(code):
        if reference is None:
            raise CoordinateError("A short plus code needs a nearby place or map location. You can also enter the full code.")
        code = olc.recoverNearest(code, *reference)
    try:
        area = olc.decode(code)
    except ValueError as error:
        raise CoordinateError("Enter a valid plus code.") from error
    return area.latitudeCenter, area.longitudeCenter


@lru_cache(maxsize=120)
def utm_to_wgs84(zone, hemisphere):
    epsg = (32600 if hemisphere == "N" else 32700) + zone
    return Transformer.from_crs(epsg, 4326, always_xy=True)


def grid_reference(text):
    utm = UTM.fullmatch(text)
    if utm:
        zone, hemisphere, east, north = utm.groups()
        zone, east, north = int(zone), float(east), float(north)
        if 1 <= zone <= 60 and 100_000 <= east < 1_000_000 and 0 <= north <= 10_000_000:
            lon, lat = utm_to_wgs84(zone, hemisphere.upper()).transform(east, north)
            if -80 <= lat <= 84:
                return lat, lon, "UTM"
        raise CoordinateError("Enter a valid WGS84 UTM zone, hemisphere (N or S), easting and northing.")

    explicit = text.upper().startswith("MGRS ")
    code = "".join((text[5:] if explicit else text).split()).upper()
    if MGRS.fullmatch(code) and (explicit or len(code) > 3):
        try:
            lat, lon = mgrs.MGRS().toLatLon(code)
        except MGRSError as error:
            raise CoordinateError("Enter a valid MGRS grid reference.") from error
        return lat, lon, "MGRS"
    return None
