"""Match numbered streets without treating a nearby house or street centroid as the destination."""
import asyncio
import re

import httpx

from app.services import places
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
    verified = bool(rest) and all(word in locality or (word in _STATES and f" {_STATES[word]} " in local_text)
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
            if match(item, number, query):
                matches.append(item)
        return matches
    return []
