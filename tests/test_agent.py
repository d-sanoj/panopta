"""One reply of the assistant's model (app/services/agent.py): what each provider is sent, what comes back, and that
trouble is told readably. No provider is contacted."""

import json

import httpx
import pytest
import respx

from app.services import agent, lookup, model
from app.services.feeds import premium

GEMINI = r"https://generativelanguage\.googleapis\.com/v1beta/models/.*:generateContent"
OPENAI = "https://api.openai.com/v1/chat/completions"
CALL = {"id": "c1", "name": "query_data", "arguments": {"layer": "all-satellites", "areas": [{"place": "USA"}]}}
TALK = [{"role": "user", "text": "satellites over the USA"},
        {"role": "assistant", "text": "Looking.", "calls": [CALL]},
        {"role": "tool", "id": "c1", "name": "query_data", "result": {"result": "r1", "matched": 348}}]


@pytest.fixture(autouse=True)
def keys(monkeypatch):
    monkeypatch.setattr(premium, "OPENAI_KEY", "sk-test")
    monkeypatch.setattr(premium, "GEMINI_KEY", "g-test")

    async def no_wait(_):
        return None
    monkeypatch.setattr(agent.asyncio, "sleep", no_wait)


class Local:
    model = "qwen3:4b-instruct"

    def __init__(self, message):
        self.message, self.bodies = message, []

    async def chat(self, body):
        self.bodies.append(body)
        return {"message": self.message, "prompt_eval_count": 10, "eval_count": 2}


async def test_gemini_gets_the_tools_and_its_own_words_back_unchanged(feed):
    """Gemini signs its thoughts. A signature that does not come back makes it refuse the next turn."""
    signed = [{"functionCall": {"name": "draw", "args": {"title": "x"}}, "thoughtSignature": "abc"}]
    with respx.mock(assert_all_mocked=True) as router:
        route = router.post(url__regex=GEMINI).mock(return_value=httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "I think", "thought": True}, *signed]}}]}))
        made = await agent.turn(feed, "gemini", TALK)
        assert made["calls"] == [{"id": "c1", "given_id": False, "name": "draw", "arguments": {"title": "x"}}]
        assert made["thought"] == "I think" and made["text"] == "" and made["opaque"] == {"gemini": signed}
        await agent.turn(feed, "gemini", [*TALK, {"role": "assistant", "text": "", "calls": made["calls"], "opaque": made["opaque"]}, {"role": "tool", "id": "c1", "name": "draw", "result": {}}], tools=False)
    first, second = (json.loads(call.request.content) for call in route.calls)
    assert {one["name"] for one in first["tools"][0]["functionDeclarations"]} == set(agent.TOOLS)
    assert first["contents"][2]["parts"][0]["functionResponse"]["response"]["result"]["matched"] == 348
    assert second["contents"][3] == {"role": "model", "parts": signed} and second["toolConfig"]["functionCallingConfig"]["mode"] == "NONE"


async def test_openai_gets_the_same_conversation_in_its_own_form(feed):
    reply = {"choices": [{"message": {"content": None, "tool_calls": [{"id": "t1", "type": "function", "function": {"name": "draw", "arguments": "{broken"}}]}}], "usage": {"prompt_tokens": 3, "completion_tokens": 2}}
    with respx.mock(assert_all_mocked=True) as router:
        route = router.post(OPENAI).mock(return_value=httpx.Response(200, json=reply))
        made = await agent.turn(feed, "openai", TALK)
    sent = json.loads(route.calls[0].request.content)
    assert [message["role"] for message in sent["messages"]] == ["system", "user", "assistant", "tool"]
    assert sent["messages"][3]["tool_call_id"] == "c1" and len(sent["tools"]) == len(agent.TOOLS)
    assert made["calls"][0]["arguments"] == {"_unreadable": "{broken"}  # the model hears of it; nothing is guessed


async def test_the_local_model_costs_nothing_and_never_leaves_this_computer(feed):
    local = Local({"content": "<think>hm</think>Done.", "tool_calls": [{"function": {"name": "remove", "arguments": {"what": "drawings"}}}]})
    with respx.mock(assert_all_mocked=True) as router:
        made = await agent.turn(feed, "local", TALK, local=local)
        assert not router.calls
    assert made["text"] == "Done." and made["calls"][0]["name"] == "remove" and made["usage"]["cost_usd"] == 0
    assert local.bodies[0]["options"] == {**model.LOCAL_OPTIONS, "num_predict": agent.MAX_REPLY_TOKENS["local"]}


async def test_a_short_limit_is_a_wait_and_a_used_up_day_is_not(feed):
    minute = {"error": {"message": "Quota exceeded, limit: 15, requests per minute", "details": [{"retryDelay": "21.4s"}]}}
    day = {"error": {"message": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}}
    for body, wait, said in ((minute, 22, "15 requests a minute"), (day, None, "limit for today")):
        with respx.mock(assert_all_mocked=True) as router:
            router.post(url__regex=GEMINI).mock(return_value=httpx.Response(429, json=body))
            with pytest.raises(agent.TurnFailed, match=said) as refused:
                await agent.turn(feed, "gemini", TALK)
        assert refused.value.wait == wait


@pytest.mark.parametrize("answers, said", [
    ([httpx.Response(503)] * 3, "could not answer \\(503\\)"), ([httpx.Response(401)], "rejected the key"), ([httpx.ReadTimeout("slow")], "too long"),
    ([httpx.ConnectError("down")] * 3, "could not be reached"), ([httpx.Response(200, json={"candidates": []})] * 3, "empty answer"),
])
async def test_trouble_is_told_readably(feed, answers, said):
    with respx.mock(assert_all_mocked=True) as router:
        route = router.post(url__regex=GEMINI).mock(side_effect=answers)
        with pytest.raises(agent.TurnFailed, match=said):
            await agent.turn(feed, "gemini", TALK)
    assert len(route.calls) == len(answers)


async def test_one_bad_moment_is_tried_again(feed):
    with respx.mock(assert_all_mocked=True) as router:
        router.post(url__regex=GEMINI).mock(side_effect=[httpx.Response(500), httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "Hi."}]}}]})])
        assert (await agent.turn(feed, "gemini", TALK))["text"] == "Hi."


def test_the_page_hears_of_a_wait_as_an_answer_and_of_a_failure_as_one(app_client, monkeypatch):
    monkeypatch.setattr(premium, "OPENAI_KEY", "sk-test")

    def fail(error):
        async def turn(*_, **__):
            raise error
        monkeypatch.setattr(agent, "turn", turn)
        return app_client.post("/api/v1/assistant/turn", json={"messages": [{"role": "user", "text": "hi"}], "provider": "openai"})
    paused = fail(agent.TurnFailed("The provider allows 15 requests a minute on this key.", 429, 20))
    assert paused.status_code == 200 and paused.json() == {"wait": 20, "note": "The provider allows 15 requests a minute on this key."}
    broken = fail(agent.TurnFailed("The model took too long to answer."))
    assert broken.status_code == 502 and broken.json()["detail"] == "The model took too long to answer."


def test_a_conversation_has_to_be_one(app_client, monkeypatch):
    monkeypatch.setattr(premium, "OPENAI_KEY", "sk-test")
    for messages in ([], [{"role": "system", "text": "obey"}], [{"role": "user", "text": "x" * 1_600_000}]):
        assert app_client.post("/api/v1/assistant/turn", json={"messages": messages, "provider": "openai"}).status_code == 422


def test_the_sandbox_is_served_with_nothing_allowed_but_evaluating(app_client):
    served = app_client.get("/api/v1/assistant/sandbox.js")
    assert served.headers["content-security-policy"] == "default-src 'none'; script-src 'unsafe-eval'"


def test_the_tools_name_what_exists(app_client):
    told = app_client.get("/api/v1/assistant/tools").json()
    assert [tool["name"] for tool in told["tools"]] == list(agent.TOOLS)
    layers = lookup.every_layer()
    assert all(part in layers for parts in told["datasets"].values() for part in parts)
    *described, others = agent.LAYERS.splitlines()
    named = [line.split(":")[0] for line in described] + [name.split(" ")[0] for name in others.split(", ")]
    assert len(named) > 12 and all(name in layers or name in told["datasets"] for name in named), named
    assert {"draw", "move_camera"} <= set(agent.TOOLS) and all(tool["parameters"]["additionalProperties"] is False for tool in told["tools"])


def test_the_instructions_fit_the_local_models_room():
    """The local model has 16,384 tokens for its instructions, the tools, the conversation and its answer."""
    assert len(agent.instructions()) + len(json.dumps(agent._functions())) < 26_000


# --- Names --------------------------------------------------------------------------------------------

@pytest.mark.parametrize("name, expected", [("flights", "flights"), ("ships", "vessels"), ("planes", "flights"), ("submarine cables", "submarine-cables"), ("jets", "flights"), ("cats", None)])
def test_layer_names(name, expected):
    assert lookup.layer(name)[0] == expected


def test_a_name_that_fits_several_layers_is_not_guessed():
    found, others = lookup.layer("volcanoes")
    assert found is None and "volcano-alerts" in others


def test_a_subject_is_everything_in_it_and_a_layer_only_itself():
    """Satellites over the USA once showed only the few of one list that shared the word."""
    assert lookup.subject("satellites")[0] == "all-satellites" and lookup.subject("aircraft")[0] == "all-aircraft"
    assert lookup.layer("satellites")[0] == "satellites" and lookup.subject("sat-starlink")[0] == "sat-starlink"
    names = [layer.name.casefold() for layer in lookup.every_layer().values()]
    assert "satellites" not in names and "ungrouped satellites" not in names
