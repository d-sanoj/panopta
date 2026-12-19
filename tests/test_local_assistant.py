from unittest.mock import AsyncMock
import json

import httpx

import pytest
import respx
from app.services import local_assistant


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


async def test_a_dropped_reply_is_asked_again_once_and_a_slow_one_is_not():
    local = local_assistant.LocalAssistant()
    local._available = AsyncMock(return_value=True)
    answer = {"message": {"content": "{}"}}
    with respx.mock(base_url=local_assistant.URL) as router:
        chat = router.post("/api/chat")
        for dropped in (httpx.RemoteProtocolError("closed"), httpx.Response(500)):
            chat.side_effect = [dropped, httpx.Response(200, json=answer)]
            assert await local.chat({}) == answer
        for failures, calls in (([httpx.Response(500)] * 2, 2), ([httpx.ReadTimeout("slow")], 1), ([httpx.Response(404)], 1)):
            before = chat.call_count
            chat.side_effect = failures
            with pytest.raises(RuntimeError, match="could not answer"):
                await local.chat({})
            assert chat.call_count - before == calls
    await local.close()
