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
