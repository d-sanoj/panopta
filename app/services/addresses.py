"""Match numbered streets without treating a nearby house or street centroid as the destination."""
import asyncio
import json
import re

import httpx

from app.services import places
from app.services.feeds.geo import point
from app.services.feeds.http import FeedError

_NUMBER = re.compile(r"^(\d+[a-z]?(?:-\d+[a-z]?)?)\s+(?=\w)", re.I)
_UNIT = re.compile(r"(?:,\s*|\s+)(?:(?:apt|apartment|suite|unit|ste)\.?\s*#?|#)\s*[\w-]+(?=,|\s|$)", re.I)
_SUFFIXES = {
    "ave": "avenue", "blvd": "boulevard", "ct": "court", "dr": "drive", "ln": "lane",
    "pkwy": "parkway", "rd": "road", "st": "street", "ter": "terrace", "cir": "circle",
    "hwy": "highway", "pl": "place", "trl": "trail", "way": "way", "sq": "square",
}
_SUFFIX = re.compile(r"\b(" + "|".join(_SUFFIXES) + r")\.?(?=,|\s|$)", re.I)
_DIRECTIONS = {"n": "north", "s": "south", "e": "east", "w": "west", "ne": "northeast",
               "nw": "northwest", "se": "southeast", "sw": "southwest"}
_STATES = dict(zip(
    "al ak az ar ca co ct de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy dc".split(),
    ("alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|"
     "illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|"
     "missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|"
     "ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|"
     "virginia|washington|west virginia|wisconsin|wyoming|district of columbia").split("|"), strict=True))
_STATE_NAMES = set(_STATES.values())

EXACT = "Exact"
ESTIMATED = "Estimated along the block"
CENSUS = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress"
# Lower 48, Alaska, Hawaii and Puerto Rico, as rough boxes (south, north, west, east).
_US_BOXES = ((24.4, 49.5, -125.0, -66.9), (51.0, 71.6, -180.0, -129.9), (18.8, 22.4, -160.3, -154.7),
             (17.8, 18.6, -67.3, -65.2))


def normalize(query):
    query = " ".join(query.split())
    number = _NUMBER.match(query)
    if not number or not any(ch.isalpha() for ch in query[number.end():]):
        return None, query
    # Strip apartment identifiers before sending the building query to the place services.
    street, *rest = _UNIT.sub("", query).split(",")
    street = _SUFFIX.sub(lambda m: _SUFFIXES[m[1].lower()], street, count=1)
    return number[1].casefold(), ",".join([street, *rest])


def _words(text):
    return [_DIRECTIONS.get(word, _SUFFIXES.get(word, word)) for word in places.fold(text).split()]


def match(feature, number, query):
    if (feature.geometry or {}).get("type") != "Point":
        return False
    props = feature.properties
    street = props.get("Street")
    if not street or str(props.get("House number", "")).casefold() != number:
        return False
    wanted = _words(query.partition(" ")[2])
    road = _words(str(street))
    if not road or wanted[:len(road)] != road:
        return False
    rest = places.fold(query.partition(" ")[2]).split()[len(road):]
    locality = places.fold(props.get("subtitle", "")).split()
    # Missing locality fields require a choice. A contradictory postal code is never a match.
    codes = {word for word in locality if word.isdigit() and len(word) >= 4}
    requested = {word for word in rest if word.isdigit() and len(word) >= 4}
    if codes and requested and codes.isdisjoint(requested):
        return False
    if rest and rest[0] in _SUFFIXES.values() and road[-1] not in _SUFFIXES.values():
        return False
    local_text = " " + " ".join(locality) + " "
    american = " united states " in local_text or bool({"us", "usa"} & set(locality))
    verified = bool(rest) and all(word in locality or (word in _STATES and f" {_STATES[word]} " in local_text)
                                  or (american and word in {"us", "usa", "america"})
                                  for word in rest)
    props["Locality verified"] = verified
    props["Zoom"] = 18
    return True


async def nearby_match(client, candidates, number, query):
    """Use one bounded lookup in the existing address tiles if the geocoder only located the road."""
    for candidate in candidates:
        p = candidate.properties
        road = p.get("Street") or p.get("title")
        if not road or (candidate.geometry or {}).get("type") != "Point":
            continue
        words = _words(str(road))
        if not words or _words(query.partition(" ")[2])[:len(words)] != words:
            continue
        lon, lat = candidate.geometry["coordinates"][:2]
        if abs(lat) > 80:
            continue
        try:
            nearby = await asyncio.wait_for(places.overture_addresses(client, lat, lon), 2)
        except (TimeoutError, FeedError, httpx.HTTPError, ValueError, TypeError, KeyError):
            return []
        matches = []
        for item in nearby:
            props = item.properties
            props["House number"] = str(props.get("address", "")).partition(" ")[0]
            props["Street"] = props.get("street")
            props["Source"], props["Pin"] = "Overture Maps", EXACT
            if match(item, number, query):
                matches.append(item)
        return matches
    return []


def us_address(query, near=None):
    """Whether a numbered address is worth one US Census lookup: it ends with a US state or the US, names
    a ZIP code, or the map is over the US. A query that ends with another country never is."""
    words = places.fold(query).split()[1:]
    tail = [word for word in words if not word.isdigit()]
    while tail and tail[-1] in {"us", "usa", "america"}:
        tail.pop()
    text = " " + " ".join(tail) + " "
    # Checked before the country: "New Mexico", "New Jersey" and "Georgia" are also other places' names.
    if len(words) >= 3 and tail and (tail[-1] in _STATES or any(text.endswith(f" {name} ") for name in _STATE_NAMES)):
        return True
    scope = places.country_scope(query)
    if scope:
        return scope[1] == "US"
    if any(len(word) == 5 and word.isdigit() for word in words[1:]):
        return True
    if near:
        lat, lon = near
        return any(south <= lat <= north and west <= lon <= east for south, north, west, east in _US_BOXES)
    return False


def _title(text):
    return " ".join(word.capitalize() for word in str(text).split())


def _census_street(parts):
    """ "PENNSYLVANIA AVE NW" as "Pennsylvania Avenue Northwest", spelled the way OpenStreetMap spells streets."""
    words = " ".join(str(parts.get(key) or "") for key in
                     ("preQualifier", "preDirection", "preType", "streetName", "suffixType", "suffixDirection", "suffixQualifier"))
    return " ".join(_DIRECTIONS.get(word, _SUFFIXES.get(word, word)).capitalize() for word in words.casefold().split())


def _census_rows(data):
    rows = []
    for row in ((data.get("result") or {}).get("addressMatches") or [])[:6]:
        coordinates, parts = row.get("coordinates") or {}, row.get("addressComponents") or {}
        number = str(row.get("matchedAddress") or "").partition(" ")[0]
        street = _census_street(parts)
        if not number or not street:
            continue
        state = str(parts.get("state") or "").casefold()
        locality = ", ".join(filter(None, (_title(parts.get("city") or ""), _title(_STATES.get(state, state.upper())),
                                           str(parts.get("zip") or ""), "United States")))
        rows.append(point(coordinates.get("x"), coordinates.get("y"), f"{number} {street}", locality,
                          Kind="address", Zoom=18, Source="US Census", Pin=ESTIMATED,
                          **{"House number": number, "Street": street}))
    return [row for row in rows if row is not None]


async def census_places(client, query, near=None):
    """US addresses from the Census Bureau's keyless geocoder. Its points are placed along the TIGER address
    range of the block, so they are estimates; answers are kept for days because the ranges rarely change."""
    async def load():
        body = await client.read(CENSUS, {"address": query, "benchmark": "Public_AR_Current", "format": "json"},
                                 max_bytes=500_000)
        data = json.loads(body)
        if not isinstance(data, dict):
            raise FeedError("The US Census geocoder sent an unreadable answer.")
        return _census_rows(data)

    return await client.cached(("census-address", places.fold(query)), 3 * 86400, load)
