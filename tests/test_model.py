"""Which model answers (app/services/model.py), and the rule that another model is never used in its place."""

from pathlib import Path
import re
from types import SimpleNamespace

import httpx
import pytest

from app.controllers import premium as routes
from app.services import agent, key_store, local_assistant, model, realtime
from app.services.feeds import premium



@pytest.fixture
def local_app(app_with, monkeypatch):
    bodies = []

    async def chat(runtime, body):
        bodies.append(body)
        return {"message": {"role": "assistant", "content": "Hello."}, "prompt_eval_count": 10, "eval_count": 5}

    async def available(runtime):
        return True

    monkeypatch.setattr(local_assistant.LocalAssistant, "chat", chat)
    monkeypatch.setattr(local_assistant.LocalAssistant, "_available", available)
    client = app_with()
    client.app.state.local_assistant.enabled = True
    client.app.state.local_assistant.state = "ready"
    monkeypatch.setattr(routes, "local_browser", lambda request: True)
    return client, bodies


def ask(text="hello", **more):
    return {"messages": [{"role": "user", "text": text}], **more}


def test_warming_reads_the_instructions_and_tools_a_request_will_use(local_app):
    client, bodies = local_app
    assert client.post("/api/v1/assistant/local/warm", json={}).status_code == 200
    answer = client.post("/api/v1/assistant/turn", json=ask(provider="local"))
    assert answer.status_code == 200 and answer.json()["usage"]["cost_usd"] == 0 and answer.json()["text"] == "Hello."
    warm, asked = bodies
    assert asked["messages"][0] == warm["messages"][0] and asked["tools"] == warm["tools"] and asked["options"]["num_ctx"] == warm["options"]["num_ctx"]


def test_the_local_model_answers_only_this_computers_own_page(local_app, monkeypatch):
    client, _ = local_app
    body = ask(provider="local")
    assert client.post("/api/v1/assistant/turn", json=body, headers={"sec-fetch-site": "cross-site"}).status_code == 403
    monkeypatch.setattr(routes, "local_browser", lambda request: False)
    assert client.post("/api/v1/assistant/turn", json=body).status_code == 403


@pytest.mark.parametrize("state", ["idle", "starting", "downloading", "error"])
def test_a_local_model_that_is_not_ready_is_never_replaced_by_a_cloud_one(local_app, monkeypatch, state):
    client, bodies = local_app
    monkeypatch.setattr(premium, "OPENAI_KEY", "sk-test")
    client.app.state.local_assistant.state = state
    for provider in (None, "local"):
        refused = client.post("/api/v1/assistant/turn", json=ask(provider=provider))
        assert refused.status_code == 503 and model.NOTICE in refused.json()["detail"] and refused.headers["x-error-code"] == "needs_ai"
    assert client.get("/api/v1/assistant").json()["provider"] is None and not bodies


def test_a_configured_key_is_ready_only_when_the_provider_accepts_it(app_with, monkeypatch):
    monkeypatch.setattr(premium, "OPENAI_KEY", "sk-test")
    monkeypatch.setattr(premium, "GEMINI_KEY", "g-test")
    monkeypatch.setattr(model, "_checked", {})
    client = app_with(("GET", r"api\.openai\.com/v1/models/", httpx.Response(401)), ("GET", r"googleapis\.com/v1beta/models/", httpx.Response(200, json={})))
    assert client.get("/api/v1/assistant/providers").json()["cloud_state"] == {}  # nobody asked for a cloud model, so none is contacted
    refused = client.get("/api/v1/assistant/providers", params={"check": "openai"}).json()["cloud_state"]
    assert refused["openai"]["state"] == "error" and "rejected" in refused["openai"]["detail"] and "sk-test" not in str(refused)
    assert client.get("/api/v1/assistant/providers", params={"check": "gemini"}).json()["cloud_state"]["gemini"]["state"] == "ready"


def test_a_local_model_whose_runtime_has_gone_is_not_ready(local_app, monkeypatch):
    client, _ = local_app

    async def gone(runtime):
        return False

    monkeypatch.setattr(local_assistant.LocalAssistant, "_available", gone)
    monkeypatch.setattr(local_assistant.LocalAssistant, "start", lambda runtime, **_: None)
    assert client.get("/api/v1/assistant/providers", params={"check": "local"}).json()["local"]["state"] == "idle"


def test_the_page_is_told_each_actions_arguments(app_client):
    specs = app_client.get("/api/v1/assistant/actions").json()
    assert specs["navigate"]["required"] and specs["set_optics"]["required"] == ["mode"]
    assert specs["set_optics"]["properties"]["mode"] | {"description": ""} == {"type": "string", "enum": ["off", "nvg", "flir", "crt", "mono"], "description": ""}
    assert not {"set_layers", "spotlight", "follow_flight"} & set(specs)  # a tool does these


@pytest.mark.parametrize(("chosen", "used"), [("", ["gemini-3.1-flash-lite", "gemini-flash-lite-latest"]), ("gemini-3.1-flash-lite", ["gemini-3.1-flash-lite"])])
async def test_the_cheapest_gemini_model_gives_way_only_when_nobody_chose_it(monkeypatch, chosen, used):
    monkeypatch.setenv("GEMINI_MODEL", chosen)
    monkeypatch.setattr(premium, "GEMINI_MODEL", premium.GEMINI_CHEAPEST)
    asked = []

    async def post(url, json, headers, timeout):
        asked.append(url.split("/models/")[1].split(":")[0])
        gone = asked[-1] == premium.GEMINI_CHEAPEST
        data = {"candidates": [{"content": {"parts": [{"text": "Hello."}]}}], "modelVersion": "gemini-3.5-flash-lite", "usageMetadata": {"promptTokenCount": 1_000_000}}
        return httpx.Response(404 if gone else 200, json=data, request=httpx.Request("POST", url))

    call = agent.turn(SimpleNamespace(http=SimpleNamespace(post=post)), "gemini", [{"role": "user", "text": "x"}])
    if chosen:
        with pytest.raises(agent.TurnFailed, match="does not offer"):
            await call
    else:
        result = await call
        assert result["provider"] == "Gemini gemini-3.5-flash-lite" and result["usage"]["cost_usd"] == 0.3, "priced as the model that answered"
    assert asked == used


def test_a_gemini_key_saved_in_the_panel_is_used_without_a_restart(app_client, monkeypatch, tmp_path):
    monkeypatch.setattr(key_store, "ENV_FILE", tmp_path / ".env")
    monkeypatch.setenv("GEMINI_API_KEY", "old")
    for module in (premium, realtime):
        monkeypatch.setattr(module, "GEMINI_KEY", "old")
    monkeypatch.setattr(model, "_checked", {"gemini": (0, {"state": "error"})})
    local = {"Host": "localhost", "Origin": "http://localhost"}
    monkeypatch.setattr("app.controllers.globe._local", lambda request: True)
    saved = app_client.put("/api/v1/keys/GEMINI_API_KEY", json={"value": "g-new"}, headers=local)
    assert saved.status_code == 200 and "in use now" in saved.json()["message"] and "g-new" not in saved.text
    assert premium.GEMINI_KEY == realtime.GEMINI_KEY == "g-new" and not model._checked


def test_every_action_a_tool_carries_out_is_one_the_page_may_run():
    tools = Path("app/views/static/earth/agent-tools.js").read_text(encoding="utf-8")
    called = set(re.findall(r'\bact\("(\w+)"', tools))
    assert {"fly_to_place", "camera", "clear_marks"} <= called <= set(agent.actions())


def test_an_aircraft_keeps_its_country_when_its_type_is_known(monkeypatch):
    """The subtitle names the type once it is known, and the country used to be read from there."""
    from app.services import aircraft_types, computed
    from app.services.feeds import aviation
    monkeypatch.setattr(aircraft_types, "known", lambda address: {"name": "BOEING 737-800", "type": "B738"})
    row = ["71c001", "KAL12", "Republic of Korea", 1000, 1000, 127.0, 37.0, 9000, False, 200, 90, 0, None, 9000]
    plane = aviation.estimated_aircraft(row, 1000)
    assert plane.properties["subtitle"].startswith("BOEING") and computed.value("registration_country", plane.properties) == "South Korea"
    assert computed.wanted("registration_country", "Republic of Korea") == computed.wanted("registration_country", "South Korea")
    with pytest.raises(ValueError, match="do not know the country"):
        computed.wanted("registration_country", "Indian")
