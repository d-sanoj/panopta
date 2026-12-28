import asyncio
import logging
import zipfile
from collections import OrderedDict
from datetime import UTC, datetime
from app.core.clock import monotonic
from xml.etree.ElementTree import ParseError

import httpx

from app.models.layers import LayerSnapshot

log = logging.getLogger(__name__)


class FeedError(Exception):
    """A source could not return usable data."""


class BusyError(FeedError):
    """The server is refreshing too many sources at once; says nothing about the source itself."""


# How long a failed refresh is remembered before the source is asked again, by kind of failure. A dead or
# refused address will not come back in seconds, and an outage gains nothing from every visitor retrying it.
FAILURE_HOLD = {"gone": 600, "refused": 600, "limited": 60, "outage": 30, "unreadable": 120, "bug": 120}


def describe_failure(error):
    """(kind, readable message) for why a refresh failed, so a dead link or a bug never reads as an outage."""
    if isinstance(error, httpx.HTTPStatusError):
        status = error.response.status_code
        if status in (404, 410):
            return "gone", f"The provider no longer serves this data at its address (HTTP {status}): it was moved or removed."
        if status in (401, 403):
            return "refused", f"The provider refused access (HTTP {status})."
        if status == 429:
            return "limited", "The provider is limiting requests right now. Panopta will ask again shortly."
        if status >= 500:
            return "outage", f"The provider is temporarily unavailable (HTTP {status})."
        return "refused", f"The provider rejected the request (HTTP {status})."
    if isinstance(error, httpx.TimeoutException):
        return "outage", "The provider is temporarily unavailable: it did not answer in time."
    if isinstance(error, (httpx.HTTPError, OSError)):
        return "outage", "The provider is temporarily unavailable: it could not be reached."
    if isinstance(error, (ValueError, ParseError, zipfile.BadZipFile, EOFError)):
        return "unreadable", "The provider answered with data Panopta could not read. Its format may have changed."
    # LookupError, TypeError, AttributeError: an answer missing the fields the parser expects, or a Panopta bug.
    return "bug", "Panopta could not process the provider's answer. Its format may have changed, or this is a Panopta bug."


class _Failed:
    """A cache entry that remembers a failed refresh for a short while instead of a value."""
    __slots__ = ("message",)

    def __init__(self, message):
        self.message = message


def _retry_after(error):
    """Seconds from a 429's Retry-After header, when it gives a sensible number."""
    try:
        seconds = float(error.response.headers.get("retry-after", ""))
    except (AttributeError, ValueError):
        return None
    return seconds if 0 < seconds <= 3600 else None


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

    async def read(self, url, params=None, max_bytes=16_000_000, headers=None, timeout=None):
        """An upstream body. `timeout` (seconds) lifts the default 12 s for sources known to be slow."""
        extra = {"timeout": httpx.Timeout(timeout, connect=10)} if timeout else {}
        async with self.http.stream("GET", url, params=params, headers=headers, **extra) as response:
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
        """A layer's snapshot. A loader may return (features, note, retry_after) when its answer is partial:
        the snapshot is then kept only that many seconds, and tells the browser when to ask again. A fourth value, True,
        says the answer is partial for good: some of its feeds failed, or none covers this place."""
        async def load():
            features, note, *rest = await loader()
            retry = int(rest[0]) if rest and rest[0] else None
            partial = bool(retry) or (len(rest) > 1 and bool(rest[1]))
            return LayerSnapshot(features=features, fetched_at=datetime.now(UTC), note=note, retry_after=retry, partial=partial)

        return await self.cached(key, ttl, load, lambda value: value.model_copy(update={"stale": True}),
                                 ttl_of=lambda value: min(ttl, value.retry_after) if value.retry_after else ttl)

    def forget_layers(self, ids):
        """Drop the stored answers of these layers: the files they are read from have changed."""
        for key in [key for key in self.cache if isinstance(key, tuple) and key and key[0] in ids]:
            del self.cache[key]

    def peek(self, key):
        """The last value cached for a key, even past its refresh time, while it is still young enough to serve."""
        entry = self.cache.get(key)
        return entry[2] if entry and monotonic() < entry[1] and not isinstance(entry[2], _Failed) else None

    async def gather_within(self, budget, awaitables):
        """Results of the awaitables that finish within `budget` seconds (None for the rest, or for failures),
        and whether all finished. Unfinished work keeps running: when it goes through `cached`, it fills
        the cache for the next request instead of being thrown away."""
        tasks = [asyncio.ensure_future(item) for item in awaitables]
        if not tasks:
            return [], True
        done, pending = await asyncio.wait(tasks, timeout=budget)
        for task in pending:
            task.add_done_callback(lambda finished: finished.cancelled() or finished.exception())
        results = [task.result() if task in done and not task.exception() else None for task in tasks]
        return results, not pending

    async def cached(self, key, ttl, loader, mark_stale=None, ttl_of=None, hold_failures=True):
        """The value for a key, refreshed by `loader` once `ttl` seconds have passed. A refresh that fails
        serves the last value while it is young enough; with nothing to serve, the failure is remembered for a
        short while (FAILURE_HOLD) so a dead or struggling source is not asked again by every visitor.
        `hold_failures=False` asks again at once, for things a person retries by hand (a map tile)."""
        now = monotonic()
        previous = self.cache.get(key)
        if previous and isinstance(previous[2], _Failed):
            if now < previous[0]:
                self.cache.move_to_end(key)
                raise FeedError(previous[2].message)
            previous = None
        if previous and now < previous[0]:
            self.cache.move_to_end(key)
            return previous[2]

        if key not in self.inflight:
            if len(self.inflight) >= self.MAX_INFLIGHT:
                raise BusyError("The server is already refreshing other data.")
            self.inflight[key] = asyncio.create_task(self._refresh(key, ttl, loader, previous, mark_stale, ttl_of, hold_failures))
        return await asyncio.shield(self.inflight[key])

    async def _refresh(self, key, ttl, loader, previous, mark_stale, ttl_of=None, hold_failures=True):
        try:
            value = await loader()
            ttl = ttl_of(value) if ttl_of else ttl
            now = monotonic()
            self._remember(key, now + ttl, now + max(300, ttl * 6), value)
            return value
        # Anything an upstream's malformed answer can cause while parsing (HTML or empty bodies, truncated
        # archives, missing fields) becomes a readable answer instead of a server error.
        except (httpx.HTTPError, FeedError, LookupError, ValueError, TypeError, AttributeError, ParseError,
                zipfile.BadZipFile, EOFError, OSError) as error:
            if previous and monotonic() < previous[1]:
                value = mark_stale(previous[2]) if mark_stale else previous[2]
                self._remember(key, monotonic() + min(ttl, 30), previous[1], value)
                return value
            if isinstance(error, BusyError):
                raise
            if isinstance(error, FeedError):
                kind, message = "outage", str(error)
            else:
                kind, message = describe_failure(error)
                # Parts of the key come from the request: on one line, they cannot pass for a log entry of their own.
                name = repr(key).replace("\r", " ").replace("\n", " ")
                if kind == "bug":
                    log.exception("Refreshing %s failed inside Panopta", name)
                else:
                    log.warning("Refreshing %s failed: %s (%s)", name, message.replace("\r", " ").replace("\n", " "), type(error).__name__)
            if hold_failures:
                hold = (_retry_after(error) if kind == "limited" else None) or FAILURE_HOLD[kind]
                self._remember(key, monotonic() + hold, monotonic() + hold, _Failed(message))
            if isinstance(error, FeedError):
                raise
            raise FeedError(message) from error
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
