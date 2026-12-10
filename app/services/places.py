"""Keyless lookup of coordinates, cities, airports and Wikidata landmarks."""

import gzip
import json
import math
import re
import unicodedata
from bisect import bisect_left
from functools import lru_cache
from threading import Lock

from app.core.config import DATA_DIR
from app.services.feeds.geo import point
from app.services.grid_coordinates import CoordinateError, grid_reference, is_plus_code, is_short_plus_code, plus_code

COORDINATE = re.compile(
    r"^\s*(?:geo:)?\s*(-?\d{1,2}(?:\.\d+)?)\s*°?\s*([NSns])?\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([EWew])?\s*(?:;.*)?$"
)
_landmark_lock = Lock()
# Landmark rows whose type says they are a whole town or region are framed like a city, not a building.
SETTLEMENT_KIND = re.compile(r"\b(city|town|village|capital|municipalit|county|district|province|administrative|"
                             r"country|sovereign state|settlement|region|territory)\b", re.I)


def fold(text):
    text = unicodedata.normalize("NFKD", text.casefold())
    text = "".join(character for character in text if not unicodedata.combining(character))
    return re.sub(r"[\W_]+", " ", text).strip()


@lru_cache(maxsize=1)
def cities():
    payload = json.loads((DATA_DIR / "places" / "cities.json").read_text())
    return [(fold(row[0]), row) for row in payload["rows"]]


@lru_cache(maxsize=1)
def airports():
    payload = json.loads((DATA_DIR / "places" / "airports.json").read_text())
    return [(fold(row[2]), row) for row in payload["rows"]]


@lru_cache(maxsize=1)
def landmark_index():
    with gzip.open(DATA_DIR / "places" / "landmarks.json.gz", "rt", encoding="utf-8") as source:
        rows = json.load(source)["rows"]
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
        return *coordinates, "Coordinates"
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
        return *plus_code(code, reference), "Plus code"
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
    anchors = [(lat, lon, fold(name), kind) for _, _, lat, lon, name, _, kind, _ in matches if kind != "landmark"]

    def copy(match):
        _, _, lat, lon, name, _, kind, _ = match
        return kind == "landmark" and any(
            abs(lat - other_lat) < 0.03 and abs(lon - other_lon) < 0.03
            and (other_kind == "airport" or fold(name) == other_name)
            for other_lat, other_lon, other_name, other_kind in anchors)

    return [match for match in matches if not copy(match)]


def named_places(query, near, limit):
    needle = fold(query)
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
        matches.append((rank, 100 if size == "large_airport" else 20, lat, lon, title, f"Airport · {city}, {country}", "airport", 13))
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
                        f"City · {country} · population {population:,}", "city", 11))

    for rank, row in landmark_matches(needle):
        name, lat, lon, sitelinks, kind, country = row[:6]
        subtitle = " · ".join(part for part in (kind[:1].upper() + kind[1:] or "Landmark", country, "Wikidata") if part)
        matches.append((rank, sitelinks, lat, lon, name, subtitle, "landmark", 15))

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
    for _, _, lat, lon, name, subtitle, kind, zoom in sorted(drop_copies(matches), key=order):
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
