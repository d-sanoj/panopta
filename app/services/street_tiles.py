"""Street map tiles (OpenFreeMap vector tiles, OpenMapTiles schema, © OpenStreetMap contributors) by way of this server.

Browsers read these tiles straight from OpenFreeMap. They put all of them on one connection, where a single
lost packet can hold up every tile of a view for seconds. This route is their second way: the page asks here
when the first one stalls. Tiles never change within a build of the map, so they are kept on disk.
"""

import asyncio
import os
from pathlib import Path

import httpx

from app.services.feeds.http import FeedError

SOURCE = "https://tiles.openfreemap.org/planet"
CACHE_DIR = Path(os.getenv("PANOPTA_CACHE_DIR", ".cache")) / "street-tiles"
MAX_BYTES = 6_000_000
MAX_FILES = 3000  # a few hundred megabytes; the oldest go first
PRUNE_EVERY = 200
_written = 0


def _prune():
    files = sorted((path for path in CACHE_DIR.rglob("*.pbf")), key=lambda path: path.stat().st_mtime)
    for path in files[:max(0, len(files) - MAX_FILES)]:
        path.unlink(missing_ok=True)


def _keep(path: Path, body: bytes):
    global _written
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_suffix(f".{os.getpid()}.part")
        part.write_bytes(body)
        part.replace(path)
        _written += 1
        if _written % PRUNE_EVERY == 0:
            _prune()
    except OSError:
        pass  # a read-only or full disk only costs the cache


async def tile(client, build: str, z: int, x: int, y: int) -> bytes:
    """One tile's bytes, empty where nothing is mapped. `build` is OpenFreeMap's name for a version of the map."""
    path = CACHE_DIR / build / str(z) / str(x) / f"{y}.pbf"
    try:
        return await asyncio.to_thread(path.read_bytes)
    except OSError:
        pass

    async def load():
        try:
            body = await client.read(f"{SOURCE}/{build}/{z}/{x}/{y}.pbf", max_bytes=MAX_BYTES)
        except httpx.HTTPStatusError as error:
            if error.response.status_code in (204, 404):
                return b""
            raise
        if body[:1] == b"<":
            raise FeedError("The street map returned a web page instead of a tile.")
        await asyncio.to_thread(_keep, path, body)
        return body

    # A short stay in memory is only there so that requests for one tile share one download.
    return await client.cached(("street-tile", build, z, x, y), 20, load, hold_failures=False)
