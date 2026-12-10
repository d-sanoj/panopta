"""OpenSky credit governor, 429 cooldown, the honest 'unavailable' note, and the sleep-proof clock."""

import time

import httpx
import pytest
import respx

from app.core import clock
from app.services.feeds import aviation
from app.services.feeds.http import FeedClient


@pytest.fixture(autouse=True)
def fresh(monkeypatch, tmp_path):
    monkeypatch.setattr(aviation, "_opensky", {"remaining": None, "cooldown_until": 0.0, "last_ok": None, "last_error": None})
    monkeypatch.setattr(aviation, "OPENSKY_CACHE", tmp_path / "opensky.json")
    monkeypatch.setattr(aviation, "OPENSKY_CLIENT_ID", "")


def test_clock_counts_sleep_and_only_moves_forward():
    a = clock.monotonic()
    b = clock.monotonic()
    assert b >= a > 0
    # On macOS the system clock it reads counts sleep, unlike time.monotonic (equal when never slept).
    assert clock.monotonic() >= time.monotonic() - 1


def test_ttl_spreads_the_remaining_credits_to_midnight():
    noon = 86400 * 20000 + 12 * 3600  # 12 h before the UTC reset
    assert aviation.opensky_ttl(noon) == aviation.OPENSKY_ANON_TTL  # balance unknown
    aviation._opensky["remaining"] = 400  # 100 calls, 98 spent over 12 h: one every ~7 min
    assert aviation.opensky_ttl(noon) == round(12 * 3600 / 98)
    aviation._opensky["remaining"] = 4  # nearly spent: the slowest refresh
    assert aviation.opensky_ttl(noon) == aviation.OPENSKY_ANON_TTL
    aviation._opensky["remaining"] = 400
    assert aviation.opensky_ttl(86400 * 20001 - 60) == aviation.OPENSKY_MIN_TTL[False]  # a minute to the reset


def test_cooldown_is_bounded():
    assert aviation.opensky_cooldown(httpx.Response(429, headers={"x-rate-limit-retry-after-seconds": "5"})) == 30
    assert aviation.opensky_cooldown(httpx.Response(429, headers={"x-rate-limit-retry-after-seconds": "99999"})) == 1800
    assert aviation.opensky_cooldown(httpx.Response(429)) == 120


@respx.mock
async def test_reads_the_balance_and_honours_a_429():
    now = time.time()
    row = ["abc123", "TST1", "X", now - 30, now, 7.0, 24.0, 10000, False, 230, 90, 0, None, 10100]
    respx.get(aviation.OPENSKY_URL).mock(return_value=httpx.Response(200, json={"states": [row]}, headers={"x-rate-limit-remaining": "360"}))
    states = await aviation.opensky_states(FeedClient())
    assert len(states) == 1 and aviation._opensky["remaining"] == 360 and aviation._opensky["last_ok"]
    # Expired snapshot plus a 429: cooldown set, the last snapshot served, OpenSky not called again during it.
    aviation.OPENSKY_CACHE.write_text(aviation.json.dumps({"saved": now - 99999, "states": [row]}))
    route = respx.get(aviation.OPENSKY_URL).mock(return_value=httpx.Response(429, headers={"x-rate-limit-retry-after-seconds": "600"}))
    assert await aviation.opensky_states(FeedClient()) == [row]
    assert aviation._opensky["cooldown_until"] > now + 500
    calls = route.call_count
    await aviation.opensky_states(FeedClient())
    assert route.call_count == calls


@respx.mock
async def test_stale_world_says_so_instead_of_zero():
    old = time.time() - 7200
    aviation.OPENSKY_CACHE.write_text(aviation.json.dumps({"saved": old, "states": [["abc123", "OLD1", "X", old, old, 7.0, 24.0, 10000, False, 230, 90]]}))
    respx.get(aviation.OPENSKY_URL).mock(side_effect=httpx.ConnectError("down"))
    respx.get(url__regex=r"https://(api\.adsb\.lol|opendata\.adsb\.fi)/.*").mock(return_value=httpx.Response(200, json={"ac": []}))
    respx.get(url__regex=r".*").mock(return_value=httpx.Response(404))
    features, note = await aviation.flights(FeedClient(), 24.0, 7.0)
    assert len(features) == 0 and "worldwide positions are unavailable" in note.lower()
