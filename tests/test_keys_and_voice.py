"""Online key checks (every outcome, values kept out of URLs where the provider allows) and the voice
session tokens for OpenAI Realtime and Gemini Live (pacing, schema translation, upstream failures)."""

import json

import httpx
import pytest
import respx

from app.services import key_store, realtime
from app.services.feeds.http import FeedError

# Providers that only accept the key in the query string; everywhere else it must travel in a header.
QUERY_ONLY = {"FIRMS_MAP_KEY", "TOMTOM_API_KEY", "EIA_API_KEY", "OPENCELLID_API_KEY"}
SECRET = "test-value-123"


@pytest.mark.parametrize("name", sorted(key_store.NAMES))
def test_every_probe_is_well_formed(name):
    probe = key_store._probe(name, SECRET)
    if probe is None:
        return
    method, url, headers, params = probe
    assert method == "GET" and url.startswith("https://")
    in_url = SECRET in url or SECRET in json.dumps(params or {})
    assert in_url == (name in QUERY_ONLY), name
    if name not in QUERY_ONLY:
        assert any(SECRET in value for value in headers.values())


@pytest.fixture
def no_saved_keys(monkeypatch):
    for name in key_store.NAMES:
        monkeypatch.delenv(name, raising=False)


@pytest.mark.parametrize(("status", "ok", "words"), [
    (200, True, "accepted"), (204, True, "accepted"), (429, None, "rate limiting"),
    (401, False, "rejected"), (403, False, "rejected"), (500, False, "answered 500"),
])
async def test_probe_outcomes(no_saved_keys, status, ok, words):
    async with httpx.AsyncClient() as client:
        with respx.mock(assert_all_mocked=True) as router:
            router.get(url__startswith="https://api.openai.com/v1/models").mock(return_value=httpx.Response(status))
            result = await key_store.test(client, "OPENAI_API_KEY", SECRET)
    assert result["ok"] is ok and words in result["message"]


async def test_probe_network_failure_and_missing_values(no_saved_keys):
    async with httpx.AsyncClient() as client:
        with respx.mock(assert_all_mocked=True) as router:
            router.get(url__startswith="https://api.openai.com").mock(side_effect=httpx.ConnectError("down"))
            down = await key_store.test(client, "OPENAI_API_KEY", SECRET)
        empty = await key_store.test(client, "OPENAI_API_KEY")
    assert down["ok"] is None and "did not answer" in down["message"]
    assert empty["ok"] is False and "No value" in empty["message"]


async def test_saved_value_is_used_when_none_is_supplied(monkeypatch, no_saved_keys):
    monkeypatch.setenv("NPS_API_KEY", " saved-key ")
    async with httpx.AsyncClient() as client:
        with respx.mock(assert_all_mocked=True) as router:
            route = router.get(url__startswith="https://developer.nps.gov").mock(return_value=httpx.Response(200))
            assert (await key_store.test(client, "NPS_API_KEY"))["ok"] is True
    assert route.calls[0].request.headers["X-Api-Key"] == "saved-key"


@pytest.mark.parametrize(("name", "partner", "url"), [
    ("OPENSKY_CLIENT_ID", "OPENSKY_CLIENT_SECRET", "https://auth.opensky-network.org/"),
    ("OPENSKY_CLIENT_SECRET", "OPENSKY_CLIENT_ID", "https://auth.opensky-network.org/"),
    ("SENTINEL_HUB_CLIENT_ID", "SENTINEL_HUB_CLIENT_SECRET", "https://identity.dataspace.copernicus.eu/"),
    ("SENTINEL_HUB_CLIENT_SECRET", "SENTINEL_HUB_CLIENT_ID", "https://identity.dataspace.copernicus.eu/"),
])
async def test_client_credential_pairs(monkeypatch, no_saved_keys, name, partner, url):
    async with httpx.AsyncClient() as client:
        alone = await key_store.test(client, name, SECRET)
        assert alone["ok"] is None and "both" in alone["message"]
        monkeypatch.setenv(partner, "other-half")
        with respx.mock(assert_all_mocked=True) as router:
            route = router.post(url__startswith=url).mock(return_value=httpx.Response(200, json={"access_token": "x"}))
            assert (await key_store.test(client, name, SECRET))["ok"] is True
    form = route.calls[0].request.content.decode()
    assert "grant_type=client_credentials" in form and SECRET in form and "other-half" in form


async def test_keys_without_an_online_check(no_saved_keys):
    names = [name for name in key_store.NAMES if key_store._probe(name, SECRET) is None
             and not name.startswith(("OPENSKY_", "SENTINEL_HUB_"))]
    if not names:
        pytest.skip("every key has an online check")
    async with httpx.AsyncClient() as client:
        result = await key_store.test(client, names[0], SECRET)
    assert result["ok"] is None and "no online check" in result["message"]


async def test_test_refuses_bad_names_and_values():
    async with httpx.AsyncClient() as client:
        with pytest.raises(key_store.KeyError_):
            await key_store.test(client, "HOME", SECRET)
        with pytest.raises(key_store.KeyError_):
            await key_store.test(client, "OPENAI_API_KEY", "has space")


def test_save_creates_the_file_and_handles_export_lines(tmp_path, monkeypatch):
    path = tmp_path / ".env"
    monkeypatch.setattr(key_store, "ENV_FILE", path)
    key_store.save("NPS_API_KEY", "abc")
    assert path.read_text() == "NPS_API_KEY=abc\n"
    path.write_text("  export NPS_API_KEY = old\nKEEP=1\n")
    key_store.save("NPS_API_KEY", "")
    assert path.read_text() == "KEEP=1\n"
    monkeypatch.delenv("NPS_API_KEY", raising=False)


# --- Voice sessions -------------------------------------------------------------------------------------
@pytest.fixture
def fresh_voice(monkeypatch):
    monkeypatch.setattr(realtime, "_last_request", float("-inf"))
    monkeypatch.setattr(realtime, "_last_gemini", float("-inf"))
    monkeypatch.setattr(realtime, "_started", realtime.deque())
    monkeypatch.setattr(realtime, "KEY", "openai-test")
    monkeypatch.setattr(realtime, "GEMINI_KEY", "gemini-test")


async def test_openai_secret_carries_every_tool_and_is_paced(feed, fresh_voice):
    with respx.mock(assert_all_mocked=True) as router:
        route = router.post("https://api.openai.com/v1/realtime/client_secrets").mock(
            return_value=httpx.Response(200, json={"value": "ek_123"}))
        assert await realtime.create_secret(feed) == "ek_123"
        with pytest.raises(realtime.RealtimeBusy, match="Wait"):
            await realtime.create_secret(feed)
    sent = json.loads(route.calls[0].request.content)
    names = {tool["name"] for tool in sent["session"]["tools"]}
    assert {"read_map_state", "find_map_layers"} <= names and len(names) == len(realtime.TOOLS) == len(sent["session"]["tools"])
    assert route.calls[0].request.headers["Authorization"] == "Bearer openai-test"
    no_args = next(tool for tool in sent["session"]["tools"] if tool["name"] == "read_map_state")
    assert "required" not in no_args["parameters"]


@pytest.mark.parametrize("answer", [httpx.Response(401), httpx.Response(200, json={}), httpx.Response(200, text="<html>")])
async def test_openai_failures_are_readable(feed, fresh_voice, answer):
    with respx.mock(assert_all_mocked=True) as router:
        router.post("https://api.openai.com/v1/realtime/client_secrets").mock(return_value=answer)
        with pytest.raises(FeedError, match="OpenAI could not start"):
            await realtime.create_secret(feed)


async def test_gemini_token(feed, fresh_voice):
    with respx.mock(assert_all_mocked=True) as router:
        route = router.post("https://generativelanguage.googleapis.com/v1alpha/auth_tokens").mock(
            return_value=httpx.Response(200, json={"name": "auth_tokens/abc"}))
        assert await realtime.create_gemini_token(feed) == "auth_tokens/abc"
        with pytest.raises(realtime.RealtimeBusy):
            await realtime.create_gemini_token(feed)
    body = json.loads(route.calls[0].request.content)
    assert body["uses"] == 1 and body["expireTime"].endswith("Z") and body["newSessionExpireTime"] < body["expireTime"]
    assert route.calls[0].request.headers["x-goog-api-key"] == "gemini-test"


@pytest.mark.parametrize("answer", [httpx.Response(500), httpx.Response(200, json={"name": "wrong/1"})])
async def test_gemini_failures_are_readable(feed, fresh_voice, answer):
    with respx.mock(assert_all_mocked=True) as router:
        router.post("https://generativelanguage.googleapis.com/v1alpha/auth_tokens").mock(return_value=answer)
        with pytest.raises(FeedError, match="Gemini could not start"):
            await realtime.create_gemini_token(feed)


def test_gemini_schema_translation():
    schema = {"type": "object", "title": "dropped", "properties": {
        "where": {"type": "string", "description": "a place", "enum": ["a", "b"]},
        "points": {"type": "array", "items": {"type": "number", "minimum": 0}}}, "required": ["where"]}
    assert realtime._gemini_schema(schema) == {"type": "OBJECT", "properties": {
        "where": {"type": "STRING", "description": "a place", "enum": ["a", "b"]},
        "points": {"type": "ARRAY", "items": {"type": "NUMBER", "minimum": 0}}}, "required": ["where"]}
    assert realtime._gemini_schema("x") == "x"


def test_gemini_setup_language_and_tools():
    setup = realtime.gemini_setup("French")
    assert setup["systemInstruction"]["parts"][0]["text"].endswith("Speak French.")
    assert realtime.gemini_setup("English")["systemInstruction"]["parts"][0]["text"] == realtime.INSTRUCTIONS
    declarations = setup["tools"][0]["functionDeclarations"]
    plain = next(d for d in declarations if d["name"] == "read_map_state")
    assert "parameters" not in plain
    assert all(d.get("parameters", {"type": "OBJECT"})["type"] == "OBJECT" for d in declarations)
