"""Liveuamap: parsing, the daily read cap, and keeping the key out of errors (mocked upstream)."""

import json

import httpx
import pytest
import respx

from app.services.feeds import premium
from app.services.feeds.http import FeedClient, FeedError

VENUES = {"venues": [
    {"id": 1, "name": "Strike reported near &quot;X&quot;", "lat": 48.5, "lng": 35.1, "timestamp": 1765300000,
     "link": "https://liveuamap.com/en/2026/1", "location": "Dnipro", "img_share": "https://img/x.jpg"},
    {"id": 2, "name": "No place", "lat": 0, "lng": 0, "timestamp": 1765300000, "link": "https://liveuamap.com/en/2"},
    {"id": 3, "name": "Bad link", "lat": 10, "lng": 10, "timestamp": 1765300000, "link": "javascript:alert(1)"},
]}


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    monkeypatch.setattr(premium, "LIVEUAMAP_KEY", "secret-key-123")
    monkeypatch.setattr(premium, "_lum", {"day": None, "reads": 0})


def test_parses_venues():
    rows = premium.liveuamap_items(VENUES)
    assert len(rows) == 1 and rows[0].properties["title"] == 'Strike reported near "X"'
    assert rows[0].properties["url"].startswith("https://liveuamap.com/") and "Published (UTC)" in rows[0].properties
    with pytest.raises(FeedError):
        premium.liveuamap_items({"error": "nope"})


@respx.mock
async def test_reads_and_caps(monkeypatch):
    route = respx.get("https://a.liveuamap.com/api").mock(return_value=httpx.Response(200, json=VENUES))
    monkeypatch.setenv("LIVEUAMAP_DAILY_READS", "2")
    client = FeedClient()
    features, note = await premium.liveuamap(client)
    assert len(features) == 1 and "24 hours" in note and route.calls[0].request.url.params["a"] == "mpts"
    await premium.liveuamap(client)
    with pytest.raises(FeedError, match="daily read limit"):
        await premium.liveuamap(client)
    assert route.call_count == 2


@respx.mock
async def test_errors_never_carry_the_key():
    client = FeedClient()
    for status, phrase in ((403, "refused the key"), (429, "limiting"), (500, "error (500)")):
        respx.get("https://a.liveuamap.com/api").mock(return_value=httpx.Response(status, text="secret-key-123 bad"))
        with pytest.raises(FeedError) as caught:
            await premium.liveuamap(client)
        assert phrase in str(caught.value) and "secret-key-123" not in str(caught.value)
        assert caught.value.__cause__ is None and caught.value.__suppress_context__
    respx.get("https://a.liveuamap.com/api").mock(return_value=httpx.Response(200, text="<html>oops</html>"))
    with pytest.raises(FeedError, match="cannot read"):
        await premium.liveuamap(client)
    assert json.dumps(premium._lum)  # state stays serialisable
