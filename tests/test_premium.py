"""Keyed features (feeds/premium.py and controllers/premium.py): FIRMS VIIRS, World News, Global Fishing Watch,
Planet and Sentinel Hub tiles.
Every key here is a made-up test value."""

import json

import httpx
import pytest

from app.controllers import premium as routes
from app.services.feeds import premium
from feedkit import answer, run, valid

PNG = b"\x89PNG\r\n\x1a\n tile"


@pytest.fixture(autouse=True)
def fresh_state(monkeypatch):
    monkeypatch.setattr(premium, "_gfw", {"url": None, "until": 0.0})
    monkeypatch.setattr(premium, "_sh", {"token": None, "until": 0.0})
    routes._tiles.clear()
    for name in ("FIRMS_KEY", "WORLDNEWS_KEY", "GFW_TOKEN", "PLANET_KEY", "SH_ID", "SH_SECRET"):
        monkeypatch.setattr(premium, name, "")


# --- feeds -------------------------------------------------------------------------------------

async def test_firms_viirs(feed, monkeypatch):
    monkeypatch.setattr(premium, "FIRMS_KEY", "firms-test")
    csv_text = ("latitude,longitude,bright_ti4,acq_date,acq_time,confidence,frp,daynight\n"
                "-3.1,-60.0,340.2,2026-12-10,532,h,22.1,N\n-3.1,-60.0,300,2026-12-10,532,l,1,N\n")
    (features, _), calls = await run(premium.firms_viirs, feed, routes=[("GET", r"firms\.modaps", answer(csv_text))])
    fires = valid(features, 2)
    assert {f.properties["Satellite"] for f in fires} == {"NOAA-20", "Suomi NPP"}
    assert fires[0].properties["Confidence"] == "high" and fires[0].properties["Detected"] == "2026-12-10 05:32 UTC"
    assert "/firms-test/VIIRS_NOAA20_NRT/world/1" in str(calls.calls[0].request.url)
    with pytest.raises(ValueError, match="rejected the map key"):
        await run(premium.firms_viirs, feed, routes=[("GET", r"firms\.modaps", answer("Invalid MAP_KEY."))])


async def test_world_news_spiral(feed):
    news = {"news": [{"title": f"Story {index}", "url": f"https://news.example/{index}", "source_country": "fr",
                      "publish_date": "2026-12-10 09:30:00", "summary": "x" * 500, "sentiment": 0.2} for index in range(3)]}
    (features, _), _ = await run(premium.world_news, feed, 48.85, 2.35, routes=[("GET", r"worldnewsapi\.com", answer(news))])
    stories = valid(features, 3)
    assert len({tuple(f.geometry["coordinates"]) for f in stories}) == 3
    assert stories[0].properties["subtitle"] == "FR · 2026-12-10 09:30" and len(stories[0].properties["Summary"]) == 400


async def test_gfw_template_is_reused_and_tiles_fill_it(feed, monkeypatch):
    monkeypatch.setattr(premium, "GFW_TOKEN", "gfw-test")

    def tile(request):
        return answer(b"", 204) if request.url.path.endswith("/0/0/0") else answer(PNG)

    template = {"url": "https://gateway.api.globalfishingwatch.org/v3/4wings/tile/heatmap/{z}/{x}/{y}?style=abc"}
    routes_ = [("POST", r"generate-png", answer(template)), ("GET", r"/tile/heatmap/", tile)]
    body, calls = await run(premium.gfw_tile, feed, 3, 4, 5, routes=routes_)
    assert body == PNG and calls.calls[1].request.url.path.endswith("/3/4/5")
    assert calls.calls[0].request.headers["Authorization"] == "Bearer gfw-test"
    empty, calls = await run(premium.gfw_tile, feed, 0, 0, 0, routes=routes_)
    assert empty is None and len(calls.calls) == 1  # the template was cached


async def test_planet(feed, monkeypatch):
    monkeypatch.setattr(premium, "PLANET_KEY", "planet-test")
    data = {"mosaics": [{"name": "global_monthly_2026_10_mosaic", "first_acquired": "2026-10-01T00:00:00Z"},
                        {"name": "global_monthly_2026_11_mosaic", "first_acquired": "2026-11-01T00:00:00Z"}, {"first_acquired": "x"}]}
    mosaics, _ = await run(premium.planet_mosaics, feed, routes=[("GET", r"api\.planet\.com", answer(data))])
    assert [m["date"] for m in mosaics] == ["2026-11-01", "2026-10-01"]
    tile, calls = await run(premium.planet_tile, feed, "global_monthly_2026_11_mosaic", 4, 2, 3, routes=[("GET", r"tiles\.planet\.com", answer(PNG))])
    assert tile == PNG and calls.calls[0].request.url.params["api_key"] == "planet-test"
    none, _ = await run(premium.planet_tile, feed, "m", 4, 2, 3, routes=[("GET", r"tiles\.planet\.com", answer(b"", 404))])
    assert none is None
    with pytest.raises(httpx.HTTPStatusError):
        await run(premium.planet_tile, feed, "m", 4, 2, 3, routes=[("GET", r"tiles\.planet\.com", answer(b"", 401))])


@pytest.mark.parametrize("mode", sorted(premium.EVALSCRIPTS))
async def test_sentinelhub_tile(feed, monkeypatch, mode):
    monkeypatch.setattr(premium, "SH_ID", "sh-id")
    monkeypatch.setattr(premium, "SH_SECRET", "sh-secret")
    tile, calls = await run(premium.sentinelhub_tile, feed, mode, "2026-12-01", 1, 1, 0, routes=[
        ("POST", r"openid-connect/token", answer({"access_token": "tok", "expires_in": 3600})), ("POST", r"/api/v1/process", answer(PNG))])
    assert tile == PNG
    token_request, process = calls.calls[0].request, calls.calls[1].request
    assert b"client_id=sh-id" in token_request.content and process.headers["Authorization"] == "Bearer tok"
    body = json.loads(process.content)
    assert body["input"]["bounds"]["bbox"] == pytest.approx([0, 0, premium.HALF, premium.HALF])
    data_filter = body["input"]["data"][0]["dataFilter"]
    assert data_filter["timeRange"]["from"].startswith("2026-11-11")
    assert ("maxCloudCoverage" in data_filter) == (mode != "radar")


async def test_sentinelhub_token_is_reused(feed, monkeypatch):
    monkeypatch.setattr(premium, "SH_ID", "sh-id")
    routes_ = [("POST", r"token", answer({"access_token": "tok", "expires_in": 30})), ("POST", r"process", answer(PNG))]
    _, calls = await run(premium.sentinelhub_tile, feed, "truecolor", "2026-12-01", 7, 1, 1, routes=routes_)
    _, again = await run(premium.sentinelhub_tile, feed, "truecolor", "2026-12-01", 7, 1, 2, routes=routes_)
    assert len(calls.calls) == 2 and len(again.calls) == 1


def test_routes_say_what_is_not_configured(app_with):
    client = app_with()
    for path in ("/api/v1/tiles/gfw/1/0/0.png", "/api/v1/tiles/planet/global_monthly/1/0/0.png", "/api/v1/tiles/sentinelhub/ndvi/2026-12-01/8/1/1.png"):
        response = client.get(path)
        assert response.status_code == 404 and "not configured" in response.json()["detail"]
    assert client.get("/api/v1/imagery/providers").json()["sentinelhub"] is False


def test_tile_routes(app_with, monkeypatch):
    monkeypatch.setattr(premium, "PLANET_KEY", "planet-test")
    monkeypatch.setattr(premium, "SH_ID", "sh-id")
    monkeypatch.setattr(premium, "SH_SECRET", "sh-secret")
    client = app_with(("GET", r"tiles\.planet\.com/.+/2/1/1\.png", answer(PNG)), ("GET", r"tiles\.planet\.com/.+/2/1/2\.png", answer(b"", 404)),
                      ("GET", r"tiles\.planet\.com/.+/2/1/3\.png", answer(b"", 500)),
                      ("GET", r"api\.planet\.com/basemaps", answer({"mosaics": [{"name": "global_monthly_2026_11_mosaic", "first_acquired": "2026-11-01"}]})))
    ok = client.get("/api/v1/tiles/planet/global_monthly_2026_11_mosaic/2/1/1.png")
    assert ok.status_code == 200 and ok.content == PNG and ok.headers["Cache-Control"] == "public, max-age=86400"
    assert client.get("/api/v1/tiles/planet/global_monthly_2026_11_mosaic/2/1/2.png").status_code == 204
    assert client.get("/api/v1/tiles/planet/global_monthly_2026_11_mosaic/2/1/3.png").status_code == 502
    assert client.get("/api/v1/tiles/planet/global_monthly_2026_11_mosaic/2/4/0.png").status_code == 422  # off the grid
    assert client.get("/api/v1/tiles/planet/bad name!/2/1/1.png").status_code in (404, 422)
    before = len(client.calls)
    assert client.get("/api/v1/tiles/planet/global_monthly_2026_11_mosaic/2/1/1.png").content == PNG
    assert len(client.calls) == before  # served from the tile cache
    assert client.get("/api/v1/tiles/sentinelhub/ndvi/2026-12-01/3/1/1.png").status_code == 204  # too far out to spend units on
    assert client.get("/api/v1/tiles/sentinelhub/thermal/2026-12-01/8/1/1.png").status_code == 422
    providers = client.get("/api/v1/imagery/providers").json()
    assert providers["planet"] == [{"name": "global_monthly_2026_11_mosaic", "date": "2026-11-01"}] and providers["sentinelhub"] is True


def test_tile_cache_is_bounded():
    import asyncio

    async def fill():
        for index in range(650):
            await routes._tile(("t", index), lambda: _value(b"x"))

    async def _value(body):
        return body

    asyncio.run(fill())
    assert len(routes._tiles) == 600 and ("t", 0) not in routes._tiles and ("t", 649) in routes._tiles


def test_a_sample_uses_cached_layer_and_projects_records(app_with):
    feed = {"current": {"temperature_2m": 23, "time": "2026-12-17T12:00"},
            "current_units": {"temperature_2m": "°C"}}
    client = app_with(("GET", r"api\.open-meteo\.com", answer(feed)))
    url = "/api/v1/layers/weather/sample?lat=17.4&lon=78.5"
    result = client.get(f"{url}&match=weather&limit=1")
    assert result.status_code == 200, result.text
    sample = result.json()
    assert sample["count"] == 1 and sample["rows"][0]["properties"]["Temperature 2M (°C)"] == 23
    assert sample["sources"][0]["name"] == "Open-Meteo"
    assert client.get(f"{url}&match=missing").json()["count"] == 0
    assert sum(call.request.url.host == "api.open-meteo.com" for call in client.calls) == 1
