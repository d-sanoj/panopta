"""A flight's weather briefing: winds and temperature aloft at its altitude (Open-Meteo pressure-level
model data) and the latest observed METAR near it and near its destination (NOAA Aviation Weather).
Both sources are keyless; either may fail without taking the other down."""

import asyncio
import json
import math

import httpx

from app.services.feeds.geo import json_data
from app.services.feeds.http import FeedError

LEVELS = (1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300, 250, 200, 150, 100)


def pressure_at(feet):
    """International Standard Atmosphere pressure (hPa) at a pressure altitude."""
    metres = max(0.0, float(feet)) * 0.3048
    if metres <= 11000:
        return 1013.25 * (1 - 2.25577e-5 * metres) ** 5.25588
    return 226.32 * math.exp(-(metres - 11000) / 6341.6)


def nearest_level(feet):
    pressure = pressure_at(feet)
    return min(LEVELS, key=lambda level: abs(level - pressure))


def components(wind_from, wind_kt, track):
    """Headwind (positive) or tailwind (negative) and crosswind (positive from the right), in knots."""
    if wind_from is None or wind_kt is None or track is None:
        return None, None
    relative = math.radians(wind_from - track)
    return round(wind_kt * math.cos(relative)), round(wind_kt * math.sin(relative))


async def winds_aloft(client, lat, lon, feet):
    level = nearest_level(feet)
    names = [f"wind_speed_{level}hPa", f"wind_direction_{level}hPa", f"temperature_{level}hPa"]
    key = ("winds-aloft", round(lat * 2) / 2, round(lon * 2) / 2, level)

    async def load():
        data = await json_data(client, "https://api.open-meteo.com/v1/forecast", {
            "latitude": round(lat, 2), "longitude": round(lon, 2), "current": ",".join(names), "wind_speed_unit": "kn"})
        current = data.get("current") if isinstance(data, dict) else None
        if not isinstance(current, dict) or current.get(names[0]) is None:
            raise FeedError("The model returned no winds aloft here.")
        return {"level_hpa": level, "speed_kt": round(current[names[0]]), "from_deg": round(current[names[1]] or 0),
                "temperature_c": current.get(names[2]), "time": current.get("time")}

    return await client.cached(key, 900, load)


async def nearest_metar(client, lat, lon):
    key = ("metar-near", round(lat, 1), round(lon, 1))

    async def load():
        box = f"{max(-90, lat - 1.5)},{max(-180, lon - 1.5)},{min(90, lat + 1.5)},{min(180, lon + 1.5)}"
        try:
            raw = await client.read("https://aviationweather.gov/api/data/metar", {"bbox": box, "format": "json"})
        except httpx.HTTPStatusError as error:
            busy = error.response.status_code == 429
            raise FeedError("NOAA Aviation Weather is rate limiting; try again in a minute." if busy
                            else "NOAA Aviation Weather is not answering right now.") from error
        except httpx.HTTPError as error:
            raise FeedError("NOAA Aviation Weather is not answering right now.") from error
        if not raw.strip():
            return None  # 204 or empty: simply no reports in this box
        try:
            rows = json.loads(raw)
        except ValueError as error:
            raise FeedError("NOAA Aviation Weather sent an unreadable answer.") from error
        rows = [row for row in rows if isinstance(row, dict) and row.get("rawOb") and row.get("lat") is not None] if isinstance(rows, list) else []
        if not rows:
            return None
        row = min(rows, key=lambda item: (item["lat"] - lat) ** 2 + ((item["lon"] - lon) * math.cos(math.radians(lat))) ** 2)
        distance = 111.2 * math.hypot(row["lat"] - lat, (row["lon"] - lon) * math.cos(math.radians(lat)))
        return {"station": row.get("icaoId"), "name": row.get("name"), "raw": row["rawOb"], "category": row.get("fltCat"),
                "wind_from_deg": row.get("wdir") if isinstance(row.get("wdir"), (int, float)) else None,
                "wind_kt": row.get("wspd"), "gust_kt": row.get("wgst"), "visibility": row.get("visib"),
                "temperature_c": row.get("temp"), "observed": row.get("reportTime"), "distance_km": round(distance)}

    return await client.cached(key, 600, load)


async def briefing(client, lat, lon, feet, track=None, dest_lat=None, dest_lon=None):
    async def attempt(task):
        try:
            return await task, None
        except FeedError as error:
            return None, str(error)

    tasks = [attempt(winds_aloft(client, lat, lon, feet)), attempt(nearest_metar(client, lat, lon))]
    if dest_lat is not None and dest_lon is not None:
        tasks.append(attempt(nearest_metar(client, dest_lat, dest_lon)))
    (aloft, aloft_error), (here, here_error), *rest = await asyncio.gather(*tasks)
    dest, dest_error = rest[0] if rest else (None, None)
    if here is None and not here_error:
        here_error = "no airport reports within about 150 km"
    if aloft:
        aloft["headwind_kt"], aloft["crosswind_kt"] = components(aloft["from_deg"], aloft["speed_kt"], track)
    if not aloft and not here and not dest:
        raise FeedError(aloft_error or here_error or "No weather is available for this flight right now.")
    return {"aloft": aloft, "here": here, "destination": dest,
            "notes": [note for note in (aloft_error and f"Winds aloft: {aloft_error}", here_error and f"Nearby report: {here_error}",
                                        dest_error and f"Destination report: {dest_error}") if note],
            "sources": ["Open-Meteo (model winds aloft)", "NOAA Aviation Weather Center (METAR)"]}
