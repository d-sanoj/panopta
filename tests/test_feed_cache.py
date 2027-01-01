"""The shared upstream cache: room for every layer, no dead entries, and a readable busy answer."""

import asyncio

import pytest

from app.services.feeds.http import FeedClient, FeedError


async def test_cache_holds_every_layer_and_its_recent_places(feed):
    for index in range(FeedClient.CACHE_ENTRIES):
        await feed.cached(("layer", index), 60, lambda index=index: _value(index))
    assert len(feed.cache) == FeedClient.CACHE_ENTRIES
    # One more evicts only the least recently used entry.
    await feed.cached(("layer", "new"), 60, lambda: _value("new"))
    assert len(feed.cache) == FeedClient.CACHE_ENTRIES
    assert ("layer", 0) not in feed.cache
    assert ("layer", 1) in feed.cache


async def test_dead_entries_go_before_live_ones(feed):
    feed.cache.clear()
    for index in range(FeedClient.CACHE_ENTRIES):
        feed._remember(("old", index), until=0, discard_at=0, snapshot=index)  # long past serving
    feed._remember(("fresh", 0), until=10**12, discard_at=10**12, snapshot="fresh")
    assert list(feed.cache) == [("fresh", 0)]


async def test_a_recent_entry_survives_eviction(feed):
    feed.cache.clear()
    await feed.cached("keep", 600, lambda: _value("keep"))
    for index in range(FeedClient.CACHE_ENTRIES + 10):
        await feed.cached(("filler", index), 600, lambda index=index: _value(index))
        await feed.cached("keep", 600, lambda: _value("never called"))  # a hit moves it to the front
    assert feed.cache["keep"][2] == "keep"


async def test_too_many_refreshes_at_once_get_a_readable_answer(feed):
    gate = asyncio.Event()

    async def slow():
        await gate.wait()
        return "done"

    tasks = [asyncio.create_task(feed.cached(("busy", i), 60, slow)) for i in range(FeedClient.MAX_INFLIGHT)]
    await asyncio.sleep(0)
    with pytest.raises(FeedError, match="already refreshing"):
        await feed.cached(("busy", "one too many"), 60, slow)
    gate.set()
    assert set(await asyncio.gather(*tasks)) == {"done"}
    assert not feed.inflight


async def _value(value):
    return value
