"""Bulk call-sign routes from Virtual Radar Server's standing data.

VRS publishes a SQLite database of airline routes (call sign → origin and destination airports,
with coordinates) and rebuilds it about once a day. The app downloads it once a day to `.cache`
and looks up every visible flight with a few indexed queries, so no per-flight API calls are needed.
"""

import asyncio
import gzip
import math
from pathlib import Path
import sqlite3
from time import time

URL = "https://www.virtualradarserver.co.uk/Files/StandingData.sqb.gz"
CACHE = Path(__file__).resolve().parents[3] / ".cache" / "vrs-standing-data.sqb"
MAX_AGE = 24 * 3600
SOURCE = "Virtual Radar Server standing data (routes)"

_lock = asyncio.Lock()
_failed_at = 0.0

QUERY = """
SELECT r.Callsign,
       f.Iata, f.Icao, f.Location, f.Latitude, f.Longitude, a.Name,
       t.Iata, t.Icao, t.Location, t.Latitude, t.Longitude, b.Name
FROM Route r
JOIN Airport f ON f.AirportId = r.FromAirportId
JOIN Airport t ON t.AirportId = r.ToAirportId
LEFT JOIN Country a ON a.CountryId = f.CountryId
LEFT JOIN Country b ON b.CountryId = t.CountryId
WHERE r.Callsign IN ({marks})
"""


async def ensure(client):
    """Return the path of a usable database, downloading a fresh copy when the cached one is a day old."""
    global _failed_at
    fresh = CACHE.exists() and time() - CACHE.stat().st_mtime < MAX_AGE
    if fresh or time() - _failed_at < 1800:
        return CACHE if CACHE.exists() else None
    async with _lock:
        if CACHE.exists() and time() - CACHE.stat().st_mtime < MAX_AGE:
            return CACHE
        try:
            response = await client.http.get(URL, timeout=120)
            response.raise_for_status()
            data = await asyncio.to_thread(gzip.decompress, response.content)
            if not data.startswith(b"SQLite format 3"):
                raise ValueError("Not a SQLite database.")
            CACHE.parent.mkdir(parents=True, exist_ok=True)
            partial = CACHE.with_suffix(".part")
            partial.write_bytes(data)
            partial.replace(CACHE)
        except Exception:  # noqa: BLE001 - keep the previous copy and retry later
            _failed_at = time()
    return CACHE if CACHE.exists() else None


def _lookup(path, call_signs):
    routes = {}
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as db:
        signs = list(call_signs)
        for start in range(0, len(signs), 900):
            chunk = signs[start:start + 900]
            for row in db.execute(QUERY.format(marks=",".join("?" * len(chunk))), chunk):
                sign, *rest = row
                origin, destination = _airport(rest[:6]), _airport(rest[6:])
                if origin and destination:
                    routes[sign.upper()] = (origin, destination)
    return routes


def _airport(row):
    iata, icao, place, lat, lon, country = row
    if lat is None or lon is None:
        return None
    return {"code": iata or icao or "?", "place": place or "", "lat": lat, "lon": lon, "country": country}


async def lookup(client, call_signs):
    """Map upper-case call signs to (origin, destination) airports. Empty when the table is unavailable."""
    path = await ensure(client)
    if not path or not call_signs:
        return {}
    try:
        return await asyncio.to_thread(_lookup, path, {sign.upper() for sign in call_signs})
    except sqlite3.Error:
        return {}


def arc_km(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 12742 * math.asin(min(1.0, math.sqrt(a)))


def plausible(origin, destination, lat, lon):
    """True when the aircraft sits near the path between the two airports.

    Route tables go stale and airlines reuse call signs, so a route is kept only if flying
    origin → aircraft → destination is not much longer than the direct path.
    """
    direct = arc_km(origin["lat"], origin["lon"], destination["lat"], destination["lon"])
    if direct < 50:
        return False
    via = arc_km(origin["lat"], origin["lon"], lat, lon) + arc_km(lat, lon, destination["lat"], destination["lon"])
    return via <= direct * 1.25 + 250
