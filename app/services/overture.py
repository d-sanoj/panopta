"""Keyless 3D building footprints from Overture Maps.

Overture merges OpenStreetMap with Microsoft and Google open building footprints, so it covers cities
where OpenStreetMap alone has few buildings (much of India, Africa and South America). Overture
publishes each monthly release as a PMTiles archive at tiles.overturemaps.org; this module finds the
newest published release from Overture's STAC catalog, reads z14 tiles from it, and keeps every tile on
disk for a month so a tile is fetched once. Licence: ODbL (OpenStreetMap) and CDLA Permissive 2.0.
"""

import asyncio
import gzip
import os
import time
from pathlib import Path

import httpx

from app.services.feeds.http import FeedError
from app.services.building_mvt import compact
from app.services.pmtiles import Archive

CATALOG = "https://stac.overturemaps.org/catalog.json"
TILES = "https://tiles.overturemaps.org/{release}/buildings.pmtiles"
FALLBACK_RELEASE = "2026-11-18.0"
CACHE_DIR = Path(__file__).resolve().parents[2] / ".cache" / "overture"
LOCAL_FILE = os.getenv("OVERTURE_PMTILES_PATH", "").strip()
LOCAL_ARCHIVE = Archive(Path(LOCAL_FILE).expanduser()) if LOCAL_FILE else None
FRESH_SECONDS = 30 * 24 * 3600
RELEASE_SECONDS = 24 * 3600
ATTRIBUTION = "© OpenStreetMap contributors, © Overture Maps Foundation"

_release = {"name": None, "checked": 0.0, "archive": None}
_release_lock = asyncio.Lock()
_gate = asyncio.Semaphore(8)
_pending: dict[tuple[int, int], asyncio.Task] = {}
_compacting: dict[tuple[int, int], asyncio.Task] = {}


async def _releases(client):
    """Newest first, from the catalog; the pinned release is the last resort."""
    names = []
    try:
        response = await client.http.get(CATALOG, timeout=10)
        response.raise_for_status()
        catalog = response.json()
        if catalog.get("latest"):
            names.append(catalog["latest"])
        children = [link.get("href", "").rstrip("/").split("/")[-2] for link in catalog.get("links", [])
                    if link.get("rel") == "child"]
        names += sorted((name for name in children if name and name[0].isdigit()), reverse=True)
    except (httpx.HTTPError, ValueError, AttributeError, IndexError):
        pass  # the catalog did not answer: the pinned release is used
    names.append(FALLBACK_RELEASE)
    return list(dict.fromkeys(names))


async def archive(client):
    async with _release_lock:
        if _release["archive"] and time.time() - _release["checked"] < RELEASE_SECONDS:
            return _release["archive"]
        last_error = None
        for name in await _releases(client):
            candidate = Archive(TILES.format(release=name))
            try:
                await candidate._header(client)
            except FeedError as error:
                last_error = error
                continue
            except (httpx.HTTPError, ValueError, OSError) as error:
                last_error = FeedError("Overture's building tiles did not answer.")
                last_error.__cause__ = error
                continue
            _release.update(name=name, checked=time.time(), archive=candidate)
            return candidate
        if _release["archive"]:  # keep serving the release that worked before
            _release["checked"] = time.time() - RELEASE_SECONDS + 600
            return _release["archive"]
        raise last_error or FeedError("No Overture building release is reachable.")


def release_name():
    return _release["name"]


def _path(x, y):
    return CACHE_DIR / str(x) / f"{y}.mvt.gz"


async def tile(client, x, y):
    """Gzip-compressed MVT bytes of one z14 tile, or b"" where Overture has no buildings."""
    if LOCAL_ARCHIVE:
        data, compression = await LOCAL_ARCHIVE.tile(client, 14, x, y)
        if not data:
            return b""
        return gzip.compress(data, 5) if compression in (0, 1) else data
    path = _path(x, y)
    try:
        if time.time() - path.stat().st_mtime < FRESH_SECONDS:
            return path.read_bytes()
    except OSError:
        pass  # not saved yet: it is made below
    key = (x, y)
    if key not in _pending:
        _pending[key] = asyncio.create_task(_fetch(client, x, y, path))
    try:
        return await asyncio.shield(_pending[key])
    except FeedError:
        # An old copy beats no buildings while the host is down.
        if path.exists():
            return path.read_bytes()
        raise
    finally:
        if _pending.get(key) and _pending[key].done():
            _pending.pop(key, None)


async def render_tile(client, x, y):
    if LOCAL_ARCHIVE:
        return await asyncio.to_thread(_compact_or_original, await tile(client, x, y))

    path = CACHE_DIR / "render-v1" / str(x) / f"{y}.mvt.gz"
    try:
        if time.time() - path.stat().st_mtime < FRESH_SECONDS:
            return path.read_bytes()
    except OSError:
        pass  # not saved yet: it is made below
    key = (x, y)
    if key not in _compacting:
        async def prepare():
            try:
                data = await tile(client, x, y)
                rendered = await asyncio.to_thread(_compact_or_original, data)
                return _store(path, rendered)
            finally:
                _compacting.pop(key, None)

        _compacting[key] = asyncio.create_task(prepare())
    return await asyncio.shield(_compacting[key])


def _compact_or_original(data):
    try:
        return compact(data)
    except (OSError, ValueError, EOFError):
        return data


async def _fetch(client, x, y, path):
    async with _gate:
        source = await archive(client)
        try:
            data, compression = await source.tile(client, 14, x, y)
        except FeedError:
            # A release can be withdrawn between catalog checks: look again once.
            _release["checked"] = 0
            source = await archive(client)
            data, compression = await source.tile(client, 14, x, y)
    if data is None:
        data = b""
    elif compression in (0, 1):
        data = gzip.compress(data, 5)
    return _store(path, data)


def _store(path, data):
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(".part")
        temporary.write_bytes(data)
        temporary.replace(path)
    except OSError:
        pass  # a read-only disk only costs a refetch
    return data


# --- Overture places: points of interest around the map center ---------------------------------------------------
PLACES = "https://tiles.overturemaps.org/{release}/places.pmtiles"
PLACE_ZOOM = 14
_places = {}


def _text(value):
    """A tile value that may hold a JSON object (Overture keeps nested fields as JSON text in its tiles)."""
    if isinstance(value, str) and value[:1] in "{[":
        try:
            import json

            return json.loads(value)
        except ValueError:
            return value
    return value


def place_rows(body, x, y):
    from app.services.building_mvt import point_features

    rows = []
    for lon, lat, props in point_features(body, b"place", PLACE_ZOOM, x, y):
        names = _text(props.get("names"))
        name = props.get("@name") or props.get("names.primary") or (names.get("primary") if isinstance(names, dict) else None)
        if not name:
            continue
        categories = _text(props.get("categories"))
        category = (props.get("basic_category") or props.get("categories.primary")
                    or (categories.get("primary") if isinstance(categories, dict) else None) or "")
        confidence = props.get("confidence")
        rows.append((round(lat, 6), round(lon, 6), str(name)[:120], str(category).replace("_", " "),
                     confidence if isinstance(confidence, (int, float)) else None))
    return rows


async def places_near(client, lat, lon):
    """Overture places in the z14 tile under the map center and its eight neighbours (each cached a week)."""
    import math

    from app.services.feeds.geo import collect, point
    from app.services.pmtiles import decompress

    try:
        await archive(client)
        release = release_name() or FALLBACK_RELEASE
    except FeedError:
        release = FALLBACK_RELEASE
    places = _places.setdefault(release, Archive(PLACES.format(release=release)))
    scale = 2 ** PLACE_ZOOM
    cx = math.floor((lon + 180) / 360 * scale)
    cy = math.floor((1 - math.asinh(math.tan(math.radians(max(-85, min(85, lat))))) / math.pi) / 2 * scale)

    async def one(x, y):
        async def load():
            data, compression = await places.tile(client, PLACE_ZOOM, x, y)
            return await asyncio.to_thread(place_rows, decompress(data, compression), x, y) if data else []
        return await client.cached(("overture-places", release, x, y), 7 * 86400, load)

    tiles = await asyncio.gather(*(one((cx + dx) % scale, cy + dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1)
                                   if 0 <= cy + dy < scale), return_exceptions=True)
    if all(isinstance(result, Exception) for result in tiles):
        raise FeedError("Overture's place tiles did not answer.")
    rows = [row for result in tiles if not isinstance(result, Exception) for row in result]
    rows.sort(key=lambda row: -(row[4] or 0))
    features = collect(point(p_lon, p_lat, name, category.capitalize() if category else "Place",
        url="https://explore.overturemaps.org/", _tint="#ffa8a8",
        **{"Category": category or None, "Confidence": round(confidence, 2) if confidence is not None else None})
        for p_lat, p_lon, name, category, confidence in rows[:1500])
    return features, (f"Places of interest around the map center from Overture Maps release {release} (CDLA Permissive 2.0 and "
                      "ODbL, depending on the source), most confident first.")
