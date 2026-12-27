"""Keyless lookup of coordinates, cities, airports and Wikidata landmarks."""

import asyncio
import json
import math
import re
import unicodedata
from bisect import bisect_left
from functools import lru_cache
from threading import Lock

from app.core.config import DATA_DIR
from app.services import datastore, geography
from app.services.building_mvt import point_features
from app.services.feeds.geo import point
from app.services.feeds.http import FeedError
from app.services.grid_coordinates import CoordinateError, grid_reference, is_plus_code, is_short_plus_code, plus_code
from app.services.overture import FALLBACK_RELEASE
from app.services.pmtiles import Archive, decompress

# Every run of spaces is taken once and never given back (the "+" after a repeat), so a long odd text is refused at once.
COORDINATE = re.compile(
    r"^\s*+(?:geo:\s*+)?+(-?\d{1,2}(?:\.\d+)?)(?:\s*+°)?+(?:\s*+([NSns]))?+(?:\s*+[,;]\s*+|\s++)"
    r"(-?\d{1,3}(?:\.\d+)?)(?:\s*+°)?+(?:\s*+([EWew]))?+\s*+(?:;.*)?$"
)
_landmark_lock = Lock()
# Landmark rows whose type says they are a whole town or region are framed like a city, not a building.
SETTLEMENT_KIND = re.compile(r"\b(city|town|village|capital|municipalit|county|district|province|administrative|"
                             r"country|sovereign state|settlement|region|territory)\b", re.I)


ADDRESS_TILES = Archive(f"https://tiles.overturemaps.org/{FALLBACK_RELEASE}/addresses.pmtiles")
ADDRESS_ZOOM = 14


def address_tile(lat, lon):
    scale = 2 ** ADDRESS_ZOOM
    return (math.floor((lon + 180) / 360 * scale),
            math.floor((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * scale))


async def overture_addresses(client, lat, lon, keep=None, reach=120):
    """Mapped addresses within walking distance of a point. With `keep(address, street)`, the ones it accepts anywhere
    in the tiles within `reach` metres instead: a street is longer than a walk from its middle."""
    scale = 2 ** ADDRESS_ZOOM

    async def tile(x, y):
        async def load():
            data, compression = await ADDRESS_TILES.tile(client, ADDRESS_ZOOM, x, y)
            if not data:
                return []
            return await asyncio.to_thread(decode_address_tile, data, compression, x, y)

        return await client.cached(("overture-addresses", x, y), 7 * 86400, load)

    # Include tiles across a seam within walking distance of the click.
    metres_lon = 111320 * math.cos(math.radians(lat))
    dx, dy = reach / metres_lon, reach / 110540
    (west, north), (east, south) = address_tile(lat + dy, lon - dx), address_tile(lat - dy, lon + dx)
    tiles = await asyncio.gather(*(tile(x % scale, y) for x in range(west, east + 1) for y in range(north, south + 1)),
                                 return_exceptions=True)
    if all(isinstance(result, Exception) for result in tiles):
        raise FeedError("Overture address tiles are temporarily unavailable.")
    if keep:
        # A city tile holds up to 70,000 addresses.
        tiles = await asyncio.to_thread(lambda: [[row for row in rows if keep(row[2], row[3])]
                                                 for rows in tiles if not isinstance(rows, Exception)])
    matches = []
    seen = set()
    for result in tiles:
        if isinstance(result, Exception):
            continue
        for lon_, lat_, address, street, locality in result:
            distance = math.hypot(math.remainder(lon_ - lon, 360) * metres_lon, (lat_ - lat) * 110540)
            key = (lon_, lat_, address)
            if (keep or distance <= reach) and key not in seen:
                seen.add(key)
                matches.append((distance, point(lon_, lat_, address, locality, address=address, street=street,
                                                source="Overture Maps")))
    matches.sort(key=lambda match: match[0])
    return [feature for _, feature in matches[:64] if feature]


def decode_address_tile(data, compression, x, y):
    matches = []
    for lon, lat, props in point_features(decompress(data, compression), b"address", ADDRESS_ZOOM, x, y):
        street, number = props.get("street"), props.get("number")
        if not street or not number:
            continue
        locality = ", ".join(str(props[key]) for key in ("postal_city", "postcode", "country") if props.get(key))
        matches.append((round(lon, 6), round(lat, 6), f"{number} {street}", street, locality))
    return matches


async def photon_addresses(client, lat, lon):
    lat, lon = round(lat, 5), round(lon, 5)

    async def load():
        params = {"lat": lat, "lon": lon, "limit": 16, "radius": 0.12, "layer": ["house", "street"]}
        data = json.loads(await client.read("https://photon.komoot.io/reverse", params, max_bytes=100_000))
        matches = []
        for row in data["features"]:
            props = row["properties"]
            street = props.get("street") or (props.get("name") if props.get("type") == "street" else None)
            number = props.get("housenumber")
            if not street:
                continue
            lon_, lat_ = row["geometry"]["coordinates"]
            locality = ", ".join(dict.fromkeys(str(props[key]) for key in ("city", "state", "postcode", "country")
                                               if props.get(key)))
            address = f"{number} {street}" if number else None
            match = point(lon_, lat_, address or street, locality, address=address, street=street,
                          name=props.get("name"), source="© OpenStreetMap contributors")
            if match:
                matches.append(match)
        return matches

    return await client.cached(("reverse-addresses", lat, lon), 86400, load)


async def reverse_addresses(client, lat, lon, source="all"):
    providers = {"photon": photon_addresses, "overture": overture_addresses}
    loaders = providers.values() if source == "all" else [providers[source]]
    results = await asyncio.gather(*(asyncio.wait_for(load(client, lat, lon), 5) for load in loaders),
                                   return_exceptions=True)
    if all(isinstance(result, Exception) for result in results):
        raise FeedError("Address sources are temporarily unavailable.")
    return [feature for result in results if not isinstance(result, Exception) for feature in result]


def fold(text):
    text = unicodedata.normalize("NFKD", text.casefold())
    text = "".join(character for character in text if not unicodedata.combining(character))
    return re.sub(r"[\W_]+", " ", text).strip()


def same_writing(some, others):
    """Whether two lists of words share a script, so that comparing them says anything."""
    def scripts(words):
        return {unicodedata.name(word[0], "").split(" ")[0] for word in words if word[0].isalpha()}
    return bool(scripts(some) & scripts(others))


@datastore.follows("places/cities.json")
def cities():
    payload = datastore.read_json("places/cities.json")
    return [(fold(row[0]), row) for row in payload["rows"]]


@datastore.follows("places/airports.json")
def airports():
    payload = datastore.read_json("places/airports.json")
    return [(fold(row[2]), row) for row in payload["rows"]]


@lru_cache(maxsize=1)
def countries():
    """Every country's names (CLDR, in the interface's languages) folded, to its ISO code."""
    payload = json.loads((DATA_DIR / "places" / "countries.json").read_text())
    return {fold(name): code for code, names in payload["rows"].items() for name in names if fold(name)}


def country_code(text):
    """The ISO code a country's name stands for ("the USA", "Pakistán"), or None."""
    name = fold(text)
    return countries().get(name) or countries().get(name.removeprefix("the "))


def country_scope(query):
    """ "Hyderabad, Pakistan", "Hyderabad in Pakistan" or "Hyderabad Pakistan" as ("Hyderabad", "PK", how), where
    how says whether a comma or "in" set the country apart (explicit) or it was only the last words."""
    for separator, explicit in ((",", True), (" in ", True)):
        head, found, tail = query.rpartition(separator) if separator == "," else query.lower().rpartition(separator)
        if found and head.strip():
            code = country_code(tail)
            if code:
                return query[:len(head)].strip(), code, explicit
    words = query.split()
    for size in (3, 2, 1):
        if len(words) > size:
            code = country_code(" ".join(words[-size:]))
            if code:
                return " ".join(words[:-size]), code, False
    return None


@lru_cache(maxsize=1)
def country_places():
    """Every country with the middle of its largest part and a zoom that fits that part on the screen."""
    names = {}
    for name, code in countries().items():
        names.setdefault(code, set()).add(name)
    # CLDR writes "Trinidad & Tobago". England and Scotland carry the United Kingdom's code, whose names belong to the
    # largest of them.
    short = {re.sub(r" and ", " ", name): code for name, code in countries().items()}
    code_of = lambda name: country_code(name) or short.get(re.sub(r" and ", " ", fold(name)))  # noqa: E731
    rows = sorted(geography.countries_at(), key=lambda row: -row[4])
    own = {name: code_of(name) for name, *_ in rows}
    taken, named = set(own.values()), set()
    out = []
    for name, others, lat, lon, span_km in rows:
        code = own[name] or next((found for found in map(code_of, others) if found and found not in taken), "")
        called = {fold(name).removeprefix("the ")} | (set() if code in named and code else names.get(code) or {fold(one) for one in others})
        taken.add(code)
        named.add(code)
        out.append((called, name, lat, lon, round(min(10, max(2, math.log2(40075 / max(span_km, 1)))), 1), code))
    return out


@datastore.follows("places/landmarks.json.gz")
def landmark_index():
    rows = datastore.read_json("places/landmarks.json.gz")["rows"]
    entries = []
    for index, row in enumerate(rows):
        name = fold(row[0])
        entries.append((name, index, False))
        aliases = {fold(alias) for alias in row[7]} - {name, ""}
        entries.extend((alias, index, True) for alias in aliases)
    entries.sort()
    return rows, entries


def landmark_matches(needle):
    # Concurrent searches on a cold server share the one index build.
    with _landmark_lock:
        rows, entries = landmark_index()
    start = bisect_left(entries, (needle,))
    stop = bisect_left(entries, (needle + chr(0x10FFFF),))
    ranks = {}
    for label, index, alias in entries[start:stop]:
        if label == needle:
            rank = 1 + alias
        elif len(needle) >= 3:
            rank = 3
        else:
            continue
        ranks[index] = min(rank, ranks.get(index, rank))
    return [(rank, rows[index]) for index, rank in ranks.items()]


def parse_coordinates(query):
    match = COORDINATE.match(query)
    if not match:
        return None
    lat, lat_hemisphere, lon, lon_hemisphere = match.groups()
    lat, lon = float(lat), float(lon)
    if lat_hemisphere and lat_hemisphere.upper() == "S":
        lat = -abs(lat)
    if lon_hemisphere and lon_hemisphere.upper() == "W":
        lon = -abs(lon)
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return None
    return lat, lon


def coordinate_match(query, near):
    coordinates = parse_coordinates(query)
    if coordinates:
        lat, lon = coordinates
        return lat, lon, "Coordinates"
    code, *rest = query.split(maxsplit=1)
    if is_plus_code(code):
        reference = near
        if rest and is_short_plus_code(code):
            locality = rest[0].split(",", 1)[0].strip()
            landmarks = named_places(locality, near, 1)
            if landmarks:
                lon, lat = landmarks[0].geometry["coordinates"]
                reference = (lat, lon)
            else:
                raise CoordinateError("The locality next to the plus code could not be found in the bundled places.")
        lat, lon = plus_code(code, reference)
        return lat, lon, "Plus code"
    return grid_reference(query)


def local_places(query, limit=8, *, near=None):
    query = query.strip()
    if not query or limit <= 0:
        return []
    coordinates = coordinate_match(query, near)
    if coordinates:
        lat, lon, kind = coordinates
        return [point(lon, lat, f"{lat:.5f}, {lon:.5f}", f"{kind} (WGS84)", Kind="coordinates", Zoom=14)]
    return named_places(query, near, limit)


def drop_copies(matches):
    """Wikidata also holds the cities and airports the other packs list (Paris, DFW). Those rows carry
    population, codes and the right zoom, so the Wikidata copy a few hundred metres away is dropped."""
    anchors = [(lat, lon, fold(name), kind) for _, _, lat, lon, name, _, kind, *_ in matches if kind != "landmark"]
    nations = {(fold(match[4]), match[8]) for match in matches if match[6] == "country"}

    def copy(match):
        _, _, lat, lon, name, _, kind, _, country = match
        return kind == "landmark" and ((fold(name), country) in nations) or kind == "landmark" and any(
            abs(lat - other_lat) < 0.03 and abs(lon - other_lon) < 0.03
            and (other_kind == "airport" or fold(name) == other_name)
            for other_lat, other_lon, other_name, other_kind in anchors)

    return [match for match in matches if not copy(match)]


def named_places(query, near, limit):
    needle = fold(query)
    if len(needle) < 2:
        return []
    matches = place_matches(query, needle)
    # A country after the name ("Hyderabad, Pakistan") picks among places that share it. Only when the whole
    # text names nothing exactly: "New Mexico" and "Papua New Guinea" stay themselves. A country set apart by a
    # comma or "in" with no match there leaves the search to the place service rather than another country's.
    scope = None if any(match[0] <= 2 for match in matches) else country_scope(query)
    if scope:
        place, country, explicit = scope
        inside = [match for match in place_matches(place, fold(place)) if match[8] == country]
        if explicit or any(match[0] <= 2 for match in inside):
            matches = inside
    return ordered(matches, near, limit)


def place_matches(query, needle):
    """Every bundled airport, city and landmark the text names, as
    (rank, notability, lat, lon, title, subtitle, kind, zoom, country); a lower rank is a closer match."""
    if len(needle) < 2:
        return []
    matches = []
    code = query.upper()
    for label, row in airports():
        ident, iata, name, lat, lon, size, city, country = row[:8]
        icao = row[10] if len(row) > 10 else ident
        if code in {iata, ident, icao} and len(code) in {3, 4}:
            rank = 0
        elif label == needle:
            rank = 1
        elif len(needle) >= 4 and needle in label:
            rank = 3 if label.startswith(needle) else 4
        else:
            continue
        title = f"{name} ({iata or ident})"
        matches.append((rank, 100 if size == "large_airport" else 20, lat, lon, title, f"Airport · {city}, {country}", "airport", 13, country))
    for folded, row in cities():
        if folded == needle:
            rank = 1
        elif len(needle) >= 3 and folded.startswith(needle):
            rank = 3
        elif len(needle) >= 4 and needle in folded:
            rank = 4
        else:
            continue
        name, lat, lon, population, country, _wikidata = row
        matches.append((rank, 25 * math.log10(max(1, population)), lat, lon, name,
                        f"City · {country} · population {population:,}", "city", 11, country))

    said = needle.removeprefix("the ")
    for label, name, lat, lon, zoom, country in country_places():
        # A country is what its bare name means: "India" is not the Indian Ocean, nor Indiana.
        if said in label or (len(said) >= 3 and any(one.startswith(said) for one in label)):
            matches.append((0 if said in label else 3, 400, lat, lon, name, "Country", "country", zoom, country))
    for rank, row in landmark_matches(needle):
        name, lat, lon, sitelinks, kind, country = row[:6]
        subtitle = " · ".join(part for part in (kind[:1].upper() + kind[1:] or "Landmark", country, "Wikidata") if part)
        matches.append((rank, sitelinks, lat, lon, name, subtitle, "landmark", 15, country))
    return matches


def ordered(matches, near, limit):
    def order(match):
        rank, notability, lat, lon, name, *_ = match
        distance = 0
        if near:
            # Haversine's intermediate value sorts by great-circle distance without a square root.
            latitude, longitude = map(math.radians, near)
            lat = math.radians(lat)
            distance = math.sin((lat - latitude) / 2) ** 2 + math.cos(latitude) * math.cos(lat) * math.sin((math.radians(lon) - longitude) / 2) ** 2
        return rank, distance, -notability, name

    results = []
    for _, _, lat, lon, name, subtitle, kind, zoom, _country in sorted(drop_copies(matches), key=order):
        if kind == "landmark" and SETTLEMENT_KIND.search(subtitle):
            zoom = 11
        feature = point(lon, lat, name, subtitle, Kind=kind, Zoom=zoom)
        if feature:
            results.append(feature)
        if len(results) == limit:
            break
    return results


def nearest_city(lat, lon):
    best, best_distance = None, 1e9
    for _folded, row in cities():
        distance = (row[1] - lat) ** 2 + ((row[2] - lon) * 0.7) ** 2
        if distance < best_distance:
            best, best_distance = row, distance
    return best
