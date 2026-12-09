"""Keyless place lookup: coordinates, geo: URIs, bundled cities (Wikidata, CC0) and airports
(OurAirports, public domain). Remote geocoders are only asked when these give nothing."""

import json
import re
import unicodedata
from functools import lru_cache

from app.core.config import DATA_DIR
from app.services.feeds.geo import point

COORDINATE = re.compile(
    r"^\s*(?:geo:)?\s*(-?\d{1,2}(?:\.\d+)?)\s*°?\s*([NSns])?\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([EWew])?\s*(?:;.*)?$"
)


def fold(text):
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9 ]+", " ", text.lower()).strip()


@lru_cache(maxsize=1)
def cities():
    payload = json.loads((DATA_DIR / "places" / "cities.json").read_text())
    return [(fold(row[0]), row) for row in payload["rows"]]


@lru_cache(maxsize=1)
def airports():
    payload = json.loads((DATA_DIR / "places" / "airports.json").read_text())
    return payload["rows"]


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


def local_places(query, limit=8):
    coordinates = parse_coordinates(query)
    if coordinates:
        lat, lon = coordinates
        return [point(lon, lat, f"{lat:.5f}, {lon:.5f}", "Coordinates (WGS84)", Kind="coordinates", Zoom=14)]

    needle = fold(query)
    if len(needle) < 2:
        return []
    results = []
    code = query.strip().upper()
    for row in airports():
        ident, iata, name, lat, lon, size, city, country = row[:8]
        icao = row[10] if len(row) > 10 else ident
        if code in {iata, ident, icao} and len(code) in {3, 4}:
            results.append(point(lon, lat, f"{name} ({iata or ident})", f"Airport · {city}, {country}", Kind="airport", Zoom=13))
    starts, contains = [], []
    for folded, row in cities():
        if folded == needle or folded.startswith(needle + " "):
            starts.append(row)
        elif needle in folded and len(needle) >= 4 and len(contains) < limit:
            contains.append(row)
        if len(starts) >= limit:
            break
    for name, lat, lon, population, country, _wikidata in (starts + contains)[:limit]:
        results.append(point(lon, lat, name, f"City · {country} · population {population:,}", Kind="city", Zoom=11))
    if len(results) < limit and len(needle) >= 4:
        for row in airports():
            if needle in fold(row[2]):
                ident, iata, name, lat, lon, _size, city, country = row[:8]
                results.append(point(lon, lat, f"{name} ({iata or ident})", f"Airport · {city}, {country}", Kind="airport", Zoom=13))
                if len(results) >= limit:
                    break
    return [item for item in results if item][:limit]


def nearest_city(lat, lon):
    best, best_distance = None, 1e9
    for _folded, row in cities():
        distance = (row[1] - lat) ** 2 + ((row[2] - lon) * 0.7) ** 2
        if distance < best_distance:
            best, best_distance = row, distance
    return best
