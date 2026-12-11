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
        pass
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
        pass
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
        pass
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
