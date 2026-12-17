"""Keyed features (feeds/premium.py and controllers/premium.py): FIRMS VIIRS, World News, Global Fishing Watch,
Planet and Sentinel Hub tiles, the assistant with its provider fallback and cost meter, and the voice routes.
Every key here is a made-up test value."""

import json

import httpx
import pytest

from app.controllers import premium as routes
from app.services import realtime
from app.services.feeds import premium
from app.services.feeds.http import FeedError
from feedkit import answer, run, valid

PNG = b"\x89PNG\r\n\x1a\n tile"


@pytest.fixture(autouse=True)
def fresh_state(monkeypatch):
    monkeypatch.setattr(premium, "_gfw", {"url": None, "until": 0.0})
    monkeypatch.setattr(premium, "_sh", {"token": None, "until": 0.0})
    routes._tiles.clear()
    for name in ("FIRMS_KEY", "WORLDNEWS_KEY", "GFW_TOKEN", "PLANET_KEY", "SH_ID", "SH_SECRET", "OPENAI_KEY", "GEMINI_KEY"):
        monkeypatch.setattr(premium, name, "")
    monkeypatch.setattr(premium, "PREFERRED_PROVIDER", "")
    monkeypatch.delenv("ASSISTANT_PRICE", raising=False)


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


# --- assistant ---------------------------------------------------------------------------------

LAYERS = [{"id": "earthquakes", "name": "Earthquakes"}, {"id": "aircraft", "name": "Aircraft"}]


def test_providers_follow_the_preference(monkeypatch):
    assert premium.assistant_provider() is None
    monkeypatch.setattr(premium, "OPENAI_KEY", "sk-test")
    monkeypatch.setattr(premium, "GEMINI_KEY", "g-test")
    assert premium._providers() == ["openai", "gemini"]
    monkeypatch.setattr(premium, "PREFERRED_PROVIDER", "gemini")
    assert premium._providers() == ["gemini", "openai"] and premium.assistant_provider() == "gemini"


def test_instructions_language_and_catalog():
    english = premium._instructions(LAYERS, {"locale": "en", "camera": {"lat": 1}})
    assert "earthquakes=Earthquakes; aircraft=Aircraft" in english and not english.startswith("The interface")
    hindi = premium._instructions(LAYERS, {"locale": "hi"})
    assert hindi.startswith("The interface is in Hindi")
    assert len(premium._instructions(LAYERS, {"big": "x" * 5000})) < 6000  # the state is capped


@pytest.mark.parametrize(("model", "price"), [("gemini-flash-lite-latest", (0.10, 0.40)), ("gemini-2.5-flash", (0.30, 2.50)),
                                              ("gemini-2.5-flash-lite", (0.10, 0.40)), ("gemini-3-pro-preview", (1.25, 10.0)),
                                              ("gpt-5-mini", (0.25, 2.0)), ("gpt-5", (1.25, 10.0)), ("mystery-model", None)])
def test_price_picks_the_longest_prefix(model, price):
    assert premium._price(model) == price


def test_price_override_and_usage(monkeypatch):
    monkeypatch.setenv("ASSISTANT_PRICE", "1,2")
    assert premium._usage("openai", "anything", 1_000_000, 500_000) == {"input_tokens": 1_000_000, "output_tokens": 500_000, "cost_usd": 2.0}
    monkeypatch.setenv("ASSISTANT_PRICE", "garbage")
    assert premium._price("gpt-5-mini") == (0.25, 2.0)
    assert premium._usage("x", "mystery", None, None) == {"input_tokens": 0, "output_tokens": 0, "cost_usd": None}


def test_turns_keep_the_last_eight():
    history = [{"role": "user", "text": f"q{index}"} for index in range(10)] + [{"role": "assistant", "text": ""}, {"role": "system", "text": "y" * 900}]
    turns = premium._turns(history)
    assert len(turns) == 7 and turns[-1] == ("user", "y" * 600)  # empty turns dropped, unknown roles are the user's


async def test_openai_answer(feed, monkeypatch):
    monkeypatch.setattr(premium, "OPENAI_KEY", "sk-test")
    reply = {"choices": [{"message": {"content": "Flying to Tokyo.", "tool_calls": [
        {"function": {"name": "fly_to_place", "arguments": json.dumps({"place": "Tokyo", "lat": 35.7, "lon": 139.7})}},
        {"function": {"name": "set_layers", "arguments": ""}}]}}], "usage": {"prompt_tokens": 1000, "completion_tokens": 20}}
    result, calls = await run(premium.assistant, feed, "show me tokyo", {"locale": "en"}, LAYERS, [{"role": "assistant", "text": "Hi"}],
                              routes=[("POST", r"api\.openai\.com", answer(reply))])
    assert result["actions"] == [{"name": "fly_to_place", "args": {"place": "Tokyo", "lat": 35.7, "lon": 139.7}}, {"name": "set_layers", "args": {}}]
    assert result["usage"]["cost_usd"] == round((1000 * 0.25 + 20 * 2.0) / 1e6, 6)
    body = json.loads(calls.calls[0].request.content)
    assert [m["role"] for m in body["messages"]] == ["system", "assistant", "user"]
    assert {tool["function"]["name"] for tool in body["tools"]} == {name for name, *_ in premium.TOOLS}


async def test_gemini_answer(feed, monkeypatch):
    monkeypatch.setattr(premium, "GEMINI_KEY", "g-test")
    reply = {"candidates": [{"content": {"parts": [{"text": "Here"}, {"text": "you go."}, {"functionCall": {"name": "set_layers", "args": {"on": ["earthquakes"]}}}]}}],
             "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 5}}
    result, calls = await run(premium.assistant, feed, "quakes", {}, LAYERS, routes=[("POST", r"generativelanguage", answer(reply))])
    assert result["reply"] == "Here you go." and result["actions"] == [{"name": "set_layers", "args": {"on": ["earthquakes"]}}]
    body = json.loads(calls.calls[0].request.content)
    declarations = {d["name"]: d for d in body["tools"][0]["functionDeclarations"]}
    assert set(declarations) == {name for name, *_ in premium.TOOLS}
    for declaration in declarations.values():
        for prop in (declaration.get("parameters") or {}).get("properties", {}).values():
            assert prop["type"].isupper()
    filters = declarations["analyst_query"]["parameters"]["properties"]["filters"]
    assert filters["items"]["type"] == "OBJECT" and filters["items"]["properties"]["field"]["type"] == "STRING"
    assert calls.calls[0].request.headers["x-goog-api-key"] == "g-test"


async def test_assistant_retries_then_falls_back(feed, monkeypatch):
    monkeypatch.setattr(premium, "OPENAI_KEY", "sk-test")
    monkeypatch.setattr(premium, "GEMINI_KEY", "g-test")
    naps = []
    real_sleep = premium.asyncio.sleep

    async def no_wait(seconds):
        # premium.asyncio is the asyncio module itself: anything else that sleeps must still sleep.
        if seconds == 1.2:
            naps.append(seconds)
            seconds = 0
        await real_sleep(seconds)

    monkeypatch.setattr(premium.asyncio, "sleep", no_wait)
    gemini = {"candidates": [{"content": {"parts": [{"text": "Gemini here."}]}}]}
    result, calls = await run(premium.assistant, feed, "hi", {}, LAYERS, routes=[
        ("POST", r"api\.openai\.com", answer({"error": "busy"}, 429)), ("POST", r"generativelanguage", answer(gemini))])
    assert result["reply"] == "Gemini here." and naps == [1.2] and len(calls.calls) == 3


async def test_assistant_raises_the_preferred_providers_error(feed, monkeypatch):
    monkeypatch.setattr(premium, "OPENAI_KEY", "sk-test")
    monkeypatch.setattr(premium, "GEMINI_KEY", "g-test")
    with pytest.raises(httpx.HTTPStatusError) as caught:
        await run(premium.assistant, feed, "hi", {}, LAYERS, routes=[
            ("POST", r"api\.openai\.com", answer({}, 401)), ("POST", r"generativelanguage", answer({}, 400))])
    assert caught.value.response.status_code == 401


async def test_assistant_without_keys(feed):
    with pytest.raises(LookupError, match="OPENAI_API_KEY or GEMINI_API_KEY"):
        await premium.assistant(feed, "hi", {}, LAYERS)


# --- routes ------------------------------------------------------------------------------------

def test_routes_say_what_is_not_configured(app_with):
    client = app_with()
    for path in ("/api/v1/tiles/gfw/1/0/0.png", "/api/v1/tiles/planet/global_monthly/1/0/0.png", "/api/v1/tiles/sentinelhub/ndvi/2026-12-01/8/1/1.png"):
        response = client.get(path)
        assert response.status_code == 404 and "not configured" in response.json()["detail"]
    assert client.get("/api/v1/assistant").json() == {"provider": None, "model": None}
    response = client.post("/api/v1/assistant", json={"text": "hi"})
    assert response.status_code == 404 and "OPENAI_API_KEY" in response.json()["detail"]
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


def test_assistant_route(app_with, monkeypatch):
    monkeypatch.setattr(premium, "OPENAI_KEY", "sk-test")
    reply = {"choices": [{"message": {"content": "Done.", "tool_calls": []}}]}
    client = app_with(("POST", r"api\.openai\.com", answer(reply)))
    assert client.get("/api/v1/assistant").json() == {"provider": "openai", "model": premium.OPENAI_MODEL}
    result = client.post("/api/v1/assistant", json={"text": "hello", "context": {"locale": "fr"}}).json()
    assert result["reply"] == "Done." and result["provider"].startswith("OpenAI")
    assert client.post("/api/v1/assistant", json={"text": ""}).status_code == 422
    assert client.post("/api/v1/assistant", json={"text": "x" * 601}).status_code == 422


def test_assistant_route_reports_upstream_failure(app_with, monkeypatch):
    monkeypatch.setattr(premium, "OPENAI_KEY", "sk-test")
    client = app_with(("POST", r"api\.openai\.com", answer({}, 503)))
    response = client.post("/api/v1/assistant", json={"text": "hi"})
    assert response.status_code == 502 and response.json()["detail"] == "The assistant could not answer (HTTPStatusError 503)."
    assert "sk-test" not in response.text


def test_realtime_routes_only_for_the_local_page(app_with, monkeypatch):
    monkeypatch.setattr(realtime, "KEY", "rt-test")
    monkeypatch.setattr(realtime, "GEMINI_KEY", "")
    remote = app_with(local=False)
    assert remote.get("/api/v1/assistant/realtime").json() == {"available": False, "providers": []}
    assert remote.post("/api/v1/assistant/realtime", headers={"origin": "http://testserver"}).status_code == 403


def test_realtime_secret_route(app_with, monkeypatch):
    monkeypatch.setattr(realtime, "KEY", "rt-test")
    monkeypatch.setattr(realtime, "GEMINI_KEY", "")

    async def secret(client):
        return {"value": "ek_test", "expires_at": 1}

    monkeypatch.setattr(realtime, "create_secret", secret)
    client = app_with()
    origin = {"origin": "http://127.0.0.1:4173"}
    assert client.get("/api/v1/assistant/realtime").json() == {"available": True, "providers": ["openai"]}
    assert client.post("/api/v1/assistant/realtime").status_code == 403  # no origin: not our page
    response = client.post("/api/v1/assistant/realtime", headers=origin)
    assert response.json() == {"secret": {"value": "ek_test", "expires_at": 1}} and response.headers["Cache-Control"] == "no-store"
    assert client.post("/api/v1/assistant/realtime/gemini", headers=origin, json={}).status_code == 503

    async def busy(client):
        raise realtime.RealtimeBusy("Wait a moment.")

    monkeypatch.setattr(realtime, "create_secret", busy)
    assert client.post("/api/v1/assistant/realtime", headers=origin).status_code == 429

    async def broken(client):
        raise FeedError("OpenAI refused.")

    monkeypatch.setattr(realtime, "create_secret", broken)
    response = client.post("/api/v1/assistant/realtime", headers=origin)
    assert response.status_code == 502 and response.json()["detail"] == "OpenAI refused."


def test_gemini_live_route(app_with, monkeypatch):
    monkeypatch.setattr(realtime, "KEY", "")
    monkeypatch.setattr(realtime, "GEMINI_KEY", "g-test")

    async def token(client):
        return "auth_tokens/test"

    monkeypatch.setattr(realtime, "create_gemini_token", token)
    client = app_with()
    origin = {"origin": "http://127.0.0.1:4173"}
    response = client.post("/api/v1/assistant/realtime/gemini", headers=origin, json={"locale": "es"})
    body = response.json()
    assert body["token"] == "auth_tokens/test" and "Spanish" in json.dumps(body["setup"])
    assert client.post("/api/v1/assistant/realtime", headers=origin).status_code == 503
    assert client.post("/api/v1/assistant/realtime/gemini", json={}).status_code == 403


@pytest.mark.parametrize("provider", ["openai", "gemini"])
def test_agent_sees_browser_tool_results_and_keeps_provider_state(app_with, monkeypatch, provider):
    monkeypatch.setattr(premium, f"{provider.upper()}_KEY", "test-key")
    calls = []
    if provider == "openai":
        part = {"id": "call_weather", "type": "function", "function": {"name": "weather_here", "arguments": '{"place":"Hyderabad"}'}}
        first = {"choices": [{"message": {"role": "assistant", "tool_calls": [part]}}]}
        last = {"choices": [{"message": {"content": "Hyderabad is 23 °C."}}]}
        pattern = r"api\.openai\.com"
    else:
        part = {"functionCall": {"name": "weather_here", "args": {"place": "Hyderabad"}}, "thoughtSignature": "signed-part"}
        first = {"candidates": [{"content": {"role": "model", "parts": [part]}}]}
        last = {"candidates": [{"content": {"parts": [{"text": "Hyderabad is 23 °C."}]}}]}
        pattern = r"generativelanguage"

    def model(request):
        calls.append(json.loads(request.content))
        return answer(first if len(calls) == 1 else last)

    client = app_with(("POST", pattern, model))
    initial = client.post("/api/v1/assistant", json={"text": "Check conditions in Hyderabad", "agent": True}).json()
    assert initial["actions"] == [{"name": "weather_here", "args": {"place": "Hyderabad"}}]
    assert "_native" not in initial
    result = {"ok": True, "temperature_c": 23, "source": "Open-Meteo"}
    continuation = {"token": initial["continuation"], "results": [result]}
    completed = client.post("/api/v1/assistant/continue", json=continuation)
    assert completed.status_code == 200 and completed.json()["reply"] == "Hyderabad is 23 °C."
    assert "continuation" not in completed.json()
    assert client.post("/api/v1/assistant/continue", json=continuation).status_code == 409
    if provider == "openai":
        assert calls[1]["messages"][-2]["tool_calls"] == [part]
        assert calls[1]["messages"][-1]["tool_call_id"] == "call_weather"
        assert json.loads(calls[1]["messages"][-1]["content"]) == result
    else:
        assert calls[1]["contents"][-2]["parts"] == [part]
        assert calls[1]["contents"][-1]["parts"] == [
            {"functionResponse": {"name": "weather_here", "response": {"result": result}}}]
    assert len(calls) == 2


def test_agent_sample_uses_cached_layer_and_projects_records(app_with):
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
