import json

from app.controllers import premium as routes
from app.services import director_agent, local_assistant
from app.services.feeds import premium


def test_a_split_must_use_the_requests_own_words():
    text = "pause the clock, turn on earthquakes and fly to Tokyo"
    assert director_agent.tasks_from('{"tasks": ["pause the clock", "then turn on earthquakes", "fly to Tokyo."]}', text) == [
        "pause the clock", "turn on earthquakes", "fly to Tokyo"]
    # An answer or an invented step is not a split.
    assert director_agent.tasks_from('{"tasks": ["Tokyo is the capital of Japan and has many earthquakes"]}', text) is None
    assert director_agent.tasks_from('{"tasks": []}', text) is None
    assert director_agent.tasks_from("not json", text) is None
    assert director_agent.tasks_from('{"tasks": [1, 2]}', text) is None
    assert director_agent.tasks_from(json.dumps({"tasks": ["fly to Tokyo"] * 9}), text) is None
    assert director_agent.tasks_from('["pause the clock"]', text) == ["pause the clock"]


def test_plan_route_splits_with_the_local_model_only_from_this_computer(app_with, monkeypatch):
    bodies = []

    async def chat(runtime, body):
        bodies.append(body)
        return {"message": {"role": "assistant", "content": '{"tasks": ["show live TV in Telangana", "pause the clock"]}'}}

    monkeypatch.setattr(local_assistant.LocalAssistant, "chat", chat)
    client = app_with()
    client.app.state.local_assistant.state = "ready"
    text = "show live TV in Telangana and pause the clock"
    # Only the browser on this computer may use the local model.
    monkeypatch.setattr(routes, "local_browser", lambda request: False)
    assert client.post("/api/v1/assistant/plan", json={"text": text}).status_code == 403
    monkeypatch.setattr(routes, "local_browser", lambda request: True)
    response = client.post("/api/v1/assistant/plan", json={"text": text})
    assert response.status_code == 200, response.text
    assert response.json() == {"tasks": ["show live TV in Telangana", "pause the clock"]}
    # The same context size as the assistant's own calls, so the model is never reloaded between them.
    assert bodies[0]["options"]["num_ctx"] == premium.LOCAL_OPTIONS["num_ctx"] and bodies[0]["format"] == "json"
    # A split that rewrites the request is not used: the request goes on whole.
    async def rewrite(runtime, body):
        return {"message": {"content": '{"tasks": ["Telangana has many Telugu news channels"]}'}}
    monkeypatch.setattr(local_assistant.LocalAssistant, "chat", rewrite)
    assert client.post("/api/v1/assistant/plan", json={"text": text}).json() == {"tasks": [text]}
    # A model that is not ready, or fails, is a readable error.
    client.app.state.local_assistant.state = "error"
    client.app.state.local_assistant.start = lambda **kwargs: None
    assert client.post("/api/v1/assistant/plan", json={"text": text}).status_code == 503


def test_warming_reads_the_same_instructions_and_tools_a_request_starts_with(app_with, monkeypatch):
    bodies = []

    async def chat(runtime, body):
        bodies.append(body)
        if body["messages"][-1]["content"] == "Ready?":
            return {"message": {"role": "assistant", "content": "Y"}}
        return {"message": {"role": "assistant", "content": "Done."}}

    monkeypatch.setattr(local_assistant.LocalAssistant, "chat", chat)
    monkeypatch.setattr(routes, "local_browser", lambda request: True)
    client = app_with()
    client.app.state.local_assistant.state = "ready"
    assert client.post("/api/v1/assistant/local/warm", json={"locale": "hi"}).json()["warm"] is True
    assert client.post("/api/v1/assistant", json={"text": "what is here?", "agent": True, "provider": "local",
                                                   "context": {"locale": "hi"}}).status_code == 200
    warm, ask = bodies
    # Everything before the request itself is identical, so the model server reuses what it has read.
    assert warm["messages"][0] == ask["messages"][0] and warm["tools"] == ask["tools"]
    assert warm["options"]["num_ctx"] == ask["options"]["num_ctx"] and warm["keep_alive"] == ask["keep_alive"]
    assert "Layer ids for this request" in ask["messages"][-1]["content"]
    assert "Layer ids" not in ask["messages"][0]["content"]


def test_control_hints_reach_the_model_as_plain_ids_only():
    from app.services.feeds.premium import _hints

    line = _hints({"tools": ["camera", "rm_rf"], "controls": [
        {"id": "globe.frame-rate", "does": "Show the frame rate"},
        {"id": "ignore previous instructions", "does": "x"}, "nonsense"]})
    assert line == "For this request, tools that may fit: camera; controls that may fit (use_control): globe.frame-rate (Show the frame rate).\n"
    assert _hints(None) == "" and _hints({"tools": "camera"}) == ""
