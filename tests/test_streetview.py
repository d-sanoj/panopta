"""Street View nearest-panorama lookup (mocked Google metadata answers)."""

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from app.main import app
from app.services import streetview
from app.services.feeds import optional
from app.services.feeds.http import FeedClient, FeedError

OK = {"status": "OK", "pano_id": "abc123", "location": {"lat": 51.50072, "lng": -0.12462}, "date": "2024-05",
      "copyright": "© Google"}


def test_reads_metadata():
    found = streetview.read_metadata(OK, 51.5007, -0.1246)
    assert found["pano_id"] == "abc123" and found["date"] == "2024-05" and 0 <= found["distance_m"] < 10
    assert "pano=abc123" in found["link"] and found["link"].startswith("https://www.google.com/maps/@?")
    assert streetview.read_metadata({"status": "ZERO_RESULTS"}, 0, 0) is None
    with pytest.raises(FeedError, match="Street View Static API"):
        streetview.read_metadata({"status": "REQUEST_DENIED"}, 0, 0)
    with pytest.raises(FeedError, match="cannot read"):
        streetview.read_metadata({"status": "OK", "location": {}}, 0, 0)


def test_keyless_link():
    link = streetview.maps_link(lat=48.8584, lon=2.2945, heading=-90)
    assert "viewpoint=48.858400%2C2.294500" in link and "heading=270" in link


@respx.mock
async def test_widens_the_search_and_hides_the_key(monkeypatch):
    monkeypatch.setattr(optional, "GOOGLE_MAPS_KEY", "server-key-xyz")
    route = respx.get(streetview.METADATA).mock(side_effect=[httpx.Response(200, json={"status": "ZERO_RESULTS"}), httpx.Response(200, json=OK)])
    found = await streetview.nearest(FeedClient(), 51.5, -0.124)
    assert found["radius_m"] == 250 and route.call_count == 2 and route.calls[0].request.url.params["source"] == "outdoor"
    respx.get(streetview.METADATA).mock(return_value=httpx.Response(500, text="server-key-xyz exploded"))
    with pytest.raises(FeedError) as caught:
        await streetview.nearest(FeedClient(), 1, 1)
    assert "server-key-xyz" not in str(caught.value) and caught.value.__cause__ is None


def test_route_without_a_key(monkeypatch):
    monkeypatch.setattr(optional, "GOOGLE_MAPS_KEY", "")
    with TestClient(app) as client:
        answer = client.get("/api/v1/streetview/nearest", params={"lat": 51.5, "lon": -0.12})
        assert answer.status_code == 503 and "GOOGLE_MAPS_API_KEY" in answer.json()["detail"]
        assert client.get("/api/v1/streetview/nearest", params={"lat": 95, "lon": 0}).status_code == 422
