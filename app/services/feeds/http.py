import asyncio
import zipfile
from collections import OrderedDict
from datetime import UTC, datetime
from app.core.clock import monotonic
from xml.etree.ElementTree import ParseError

import httpx

from app.models.layers import LayerSnapshot


class FeedError(Exception):
    """A source could not return usable data."""


class FeedClient:
    # Every data layer keeps one snapshot per place it was asked about, so the cache holds a few hundred
    # entries: enough for every global layer plus the local layers around a few recent views, without
    # one busy layer pushing the others out and sending each of them back to its provider.
    CACHE_ENTRIES = 400
    # Distinct upstream refreshes running at once; past this a request gets a readable "busy" answer.
    MAX_INFLIGHT = 64

    def __init__(self):
        self.http = httpx.AsyncClient(
            headers={"User-Agent": "GlobeWorkbench/0.1 (public geographic data)"},
            timeout=httpx.Timeout(12, connect=5),
            limits=httpx.Limits(max_connections=24, max_keepalive_connections=12),
            follow_redirects=True,
        )
        self.cache = OrderedDict()
        self.inflight = {}
        self._nominatim_lock = asyncio.Lock()
        self._next_nominatim = 0.0

    async def read(self, url, params=None, max_bytes=16_000_000, headers=None):
        async with self.http.stream("GET", url, params=params, headers=headers) as response:
            response.raise_for_status()
            body = bytearray()
            async for chunk in response.aiter_bytes():
                body.extend(chunk)
                if len(body) > max_bytes:
                    raise FeedError("The upstream response exceeded its size limit.")
            return bytes(body)

    async def nominatim_search(self, params, *, max_bytes):
        async with self._nominatim_lock:
            delay = self._next_nominatim - monotonic()
            if delay > 0:
                await asyncio.sleep(delay)
            self._next_nominatim = monotonic() + 1
        return await self.read("https://nominatim.openstreetmap.org/search", params, max_bytes=max_bytes)

    async def snapshot(self, key, ttl, loader):
        async def load():
            features, note = await loader()
            return LayerSnapshot(features=features, fetched_at=datetime.now(UTC), note=note)

        return await self.cached(key, ttl, load, lambda value: value.model_copy(update={"stale": True}))

    async def cached(self, key, ttl, loader, mark_stale=None):
        now = monotonic()
        previous = self.cache.get(key)
        if previous and now < previous[0]:
            self.cache.move_to_end(key)
            return previous[2]

        if key not in self.inflight:
            if len(self.inflight) >= self.MAX_INFLIGHT:
                raise FeedError("The server is already refreshing other data.")
            self.inflight[key] = asyncio.create_task(self._refresh(key, ttl, loader, previous, mark_stale))
        return await asyncio.shield(self.inflight[key])

    async def _refresh(self, key, ttl, loader, previous, mark_stale):
        try:
            value = await loader()
            now = monotonic()
            self._remember(key, now + ttl, now + max(300, ttl * 6), value)
            return value
        # Anything an upstream's malformed answer can cause while parsing (HTML or empty bodies, truncated
        # archives, missing fields) becomes a readable "unavailable" instead of a server error.
        except (httpx.HTTPError, FeedError, LookupError, ValueError, TypeError, AttributeError, ParseError,
                zipfile.BadZipFile, EOFError, OSError) as error:
            if previous and monotonic() < previous[1]:
                value = mark_stale(previous[2]) if mark_stale else previous[2]
                self._remember(key, monotonic() + min(ttl, 30), previous[1], value)
                return value
            if isinstance(error, FeedError):
                raise
            raise FeedError("The provider is temporarily unavailable.") from error
        finally:
            self.inflight.pop(key, None)

    def _remember(self, key, until, discard_at, snapshot):
        self.cache[key] = (until, discard_at, snapshot)
        self.cache.move_to_end(key)
        if len(self.cache) > self.CACHE_ENTRIES:
            self._prune(monotonic())

    def _prune(self, now):
        """Drop entries too old to serve even as stale, then the least recently used until it fits."""
        for key in [key for key, entry in self.cache.items() if entry[1] <= now]:
            del self.cache[key]
        while len(self.cache) > self.CACHE_ENTRIES:
            self.cache.popitem(last=False)
