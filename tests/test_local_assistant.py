import json

import httpx

from app.controllers import premium as routes
from app.services import local_assistant
from app.services.feeds import premium


async def test_local_setup_reuses_running_runtime_and_pulls_only_once(monkeypatch):
    runtime = local_assistant.LocalAssistant()
    await runtime.http.aclose()
    ready = False
    calls = []

    def handler(request):
        nonlocal ready
        calls.append(request.url.path)
        if request.url.path == "/api/version":
            return httpx.Response(200, json={"version": "0.40.21"})
        if request.url.path == "/api/tags":
            return httpx.Response(200, json={"models": [{"name": runtime.model}] if ready else []})
        assert json.loads(request.content)["model"] == runtime.model
        ready = True
        return httpx.Response(200, text='{"digest":"example","total":100,"completed":50}\n{"status":"success"}\n')

    runtime.http = httpx.AsyncClient(base_url=local_assistant.URL, transport=httpx.MockTransport(handler))
    try:
        runtime.start()
        task = runtime.task
        runtime.start()
        assert runtime.task is task
        await task
        assert runtime.status()["state"] == "ready"
        runtime.start()
        assert calls == ["/api/version", "/api/tags", "/api/pull"]
        assert runtime.process is None
    finally:
        await runtime.close()


def test_ollama_executes_native_tools_and_cloud_choice_still_works(app_with, monkeypatch):
    monkeypatch.setattr(routes, "local_browser", lambda request: True)
    monkeypatch.setattr(premium, "OPENAI_KEY", "mock-key")
    messages = []

    async def chat(runtime, body):
        messages.append(body)
        assert body["model"] == runtime.model and body["think"] is False
        if len(messages) == 1:
            return {"message": {"role": "assistant", "content": "", "tool_calls": [
                {"function": {"name": "weather_here", "arguments": {"place": "Hyderabad"}}}
            ]}}
        message = body["messages"][-1]
        assert message["role"] == "tool" and message["tool_name"] == "weather_here"
        assert json.loads(message["content"])["temperature_c"] == 22
        return {"message": {"role": "assistant", "content": "Hyderabad is 22 °C."}, "eval_count": 10}

    monkeypatch.setattr(local_assistant.LocalAssistant, "chat", chat)
    client = app_with(("POST", r"api\.openai\.com", httpx.Response(200, json={
        "choices": [{"message": {"content": "Cloud option works."}}],
    })))
    client.app.state.local_assistant.state = "ready"
    local = client.post("/api/v1/assistant", json={"text": "Weather", "agent": True}).json()
    assert local["provider"].startswith("Local ")
    assert local["actions"] == [{"name": "weather_here", "args": {"place": "Hyderabad"}}]
    final = client.post("/api/v1/assistant/continue", json={
        "token": local["continuation"], "results": [{"ok": True, "temperature_c": 22}],
    }).json()
    assert final["reply"] == "Hyderabad is 22 °C." and final["usage"]["cost_usd"] == 0
    cloud = client.post("/api/v1/assistant", json={"text": "Use the cloud", "agent": True, "provider": "openai"}).json()
    assert cloud["reply"] == "Cloud option works." and len(messages) == 2


async def test_a_claimed_action_without_a_tool_call_is_asked_again_and_never_repeated():
    """A small model may say "Playing it now" and call nothing: the user must not be told it happened."""
    call = {"function": {"name": "show_on_map", "arguments": {"what": "live_tv", "name": "TV9 Telugu"}}}

    class Model:
        model = "test"

        def __init__(self, *turns):
            self.turns, self.bodies = list(turns), []

        async def chat(self, body):
            self.bodies.append(body)
            return {"message": {"role": "assistant", **self.turns.pop(0)}, "prompt_eval_count": 10, "eval_count": 2}

    async def ask(model):
        return await premium.assistant(None, "play the telugu one", {}, [], agent=True, preferred="local", local=model)

    fixed = Model({"content": "TV9 Telugu. Playing it now."}, {"content": "", "tool_calls": [call]})
    result = await ask(fixed)
    assert result["actions"] == [{"name": "show_on_map", "args": {"what": "live_tv", "name": "TV9 Telugu"}}]
    assert "No tool was called" in fixed.bodies[1]["messages"][-1]["content"] and result["usage"]["input_tokens"] == 20
    stuck = await ask(Model({"content": "Finding flights."}, {"content": "Finding flights now."}))
    assert stuck["actions"] == [] and stuck["reply"].startswith("I did not manage to do that")
    # Earlier turns reach a local model as notes, not as replies whose wording it would copy.
    later = Model({"content": "", "tool_calls": [call]})
    past = [{"role": "user", "text": "show me tv9"}, {"role": "assistant", "text": "Which one? [did: show_on_map{}]"}]
    await premium.assistant(None, "the telugu one", {}, [], past, agent=True, preferred="local", local=later)
    assert [turn["role"] for turn in later.bodies[0]["messages"]] == ["system", "user"]
    assert "You said: Which one?" in later.bodies[0]["messages"][1]["content"] and "[did:" not in later.bodies[0]["messages"][1]["content"]
    answer = Model({"content": "Radar colours show how hard it rains."})
    assert (await ask(answer))["reply"] == "Radar colours show how hard it rains." and len(answer.bodies) == 1
