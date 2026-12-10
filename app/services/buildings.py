"""OpenStreetMap buildings with real roof shapes, for the 3D city layer.

The vector tiles the map uses carry every building as a flat-topped block. OpenStreetMap often knows
more: `roof:shape` (gabled, hipped, dome, onion…), `roof:height` and `building:colour`/`roof:colour`
from the Simple 3D Buildings scheme. This module asks Overpass for those shaped buildings and parts,
one z14 tile at a time, and keeps each answer on disk for a month so a tile is asked once.
"""

import asyncio
import json
import math
import re
import time
from pathlib import Path

from app.services.feeds.http import FeedError
from app.services.feeds.world import overpass

TILE_ZOOM = 14
CACHE_DIR = Path(__file__).resolve().parents[2] / ".cache" / "landmarks"
FRESH_SECONDS = 30 * 24 * 3600
RETRY_SECONDS = 10 * 60  # after Overpass fails, try that tile again in ten minutes
LEVEL_METERS = 3.2

# Overpass's public servers allow a couple of queries at a time per address.
_gate = asyncio.Semaphore(2)
_failed: dict[tuple[int, int], float] = {}
_pending: dict[tuple[int, int], asyncio.Task] = {}


def tile_bounds(x: int, y: int) -> tuple[float, float, float, float]:
    """South, west, north, east of a z14 tile."""
    n = 2**TILE_ZOOM

    def lat(t: float) -> float:
        return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * t / n))))

    return lat(y + 1), x / n * 360 - 180, lat(y), (x + 1) / n * 360 - 180


def meters(value) -> float | None:
    """'12', '12 m', '12.5m', "40'" or '40 ft' as meters."""
    if value is None:
        return None
    text = str(value).strip().lower().replace(",", ".")
    match = re.match(r"^(-?\d+(?:\.\d+)?)\s*(m|ft|'|feet)?", text)
    if not match:
        return None
    number = float(match.group(1))
    return number * 0.3048 if match.group(2) in ("ft", "'", "feet") else number


def number(value) -> float | None:
    try:
        return float(str(value).strip().replace(",", "."))
    except (TypeError, ValueError):
        return None


def part(element: dict) -> dict | None:
    tags = element.get("tags") or {}
    geometry = element.get("geometry") or []
    if len(geometry) < 4:
        return None
    ring = [[round(point["lon"], 7), round(point["lat"], 7)] for point in geometry]
    if ring[0] == ring[-1]:
        ring.pop()
    levels = number(tags.get("building:levels"))
    roof_levels = number(tags.get("roof:levels"))
    roof_height = meters(tags.get("roof:height"))
    if roof_height is None and roof_levels:
        roof_height = roof_levels * LEVEL_METERS
    height = meters(tags.get("height"))
    if height is None and levels is not None:
        height = levels * LEVEL_METERS + (roof_height or 0)
    min_height = meters(tags.get("min_height"))
    if min_height is None and number(tags.get("building:min_level")) is not None:
        min_height = number(tags.get("building:min_level")) * LEVEL_METERS
    return {
        "id": element["id"],
        "ring": ring,
        "height": height,
        "min_height": min_height or 0,
        "roof_shape": (tags.get("roof:shape") or "flat").strip().lower(),
        "roof_height": roof_height,
        "roof_direction": tags.get("roof:direction"),
        "roof_orientation": tags.get("roof:orientation"),
        "colour": tags.get("building:colour") or tags.get("colour"),
        "roof_colour": tags.get("roof:colour"),
        "material": tags.get("building:material"),
        "roof_material": tags.get("roof:material"),
        "part": "building:part" in tags,
        # What the building is, for its generated facade (church, office, apartments...).
        "type": next((value for value in (tags.get("building"), tags.get("building:part"), tags.get("amenity"))
                      if value and value not in ("yes", "part")), None),
        "name": tags.get("name"),
    }


async def _ask(client, x: int, y: int) -> list[dict]:
    south, west, north, east = tile_bounds(x, y)
    area = f"{south:.6f},{west:.6f},{north:.6f},{east:.6f}"
    shaped = '["roof:shape"]["roof:shape"!="flat"]'
    query = (
        "[out:json][timeout:60];("
        f'way["building:part"]{shaped}({area});'
        f'way["building"]{shaped}({area});'
        f'way["building:part"]["building:colour"]({area});'
        f'way["building:part"]["roof:colour"]({area});'
        ");out tags geom;"
    )
    async with _gate:
        payload = await overpass(client, query)
    seen = set()
    parts = []
    for element in payload.get("elements", []):
        if element.get("type") != "way" or element["id"] in seen:
            continue
        seen.add(element["id"])
        item = part(element)
        if item:
            parts.append(item)
    return parts


async def landmarks(client, x: int, y: int) -> dict:
    """Shaped and coloured buildings in one z14 tile: {"parts": [...], "fetched": unix time}."""
    path = CACHE_DIR / f"{TILE_ZOOM}-{x}-{y}.json"
    if path.exists() and time.time() - path.stat().st_mtime < FRESH_SECONDS:
        try:
            return json.loads(path.read_text())
        except ValueError:
            pass
    key = (x, y)
    if time.time() - _failed.get(key, 0) < RETRY_SECONDS:
        raise FeedError("OpenStreetMap query servers are busy.")
    task = _pending.get(key)
    if task is None:
        task = asyncio.create_task(_ask(client, x, y))
        _pending[key] = task
    try:
        parts = await task
    except FeedError:
        _failed[key] = time.time()
        raise
    finally:
        _pending.pop(key, None)
    result = {"parts": parts, "fetched": int(time.time())}
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(result, separators=(",", ":")))
    return result
