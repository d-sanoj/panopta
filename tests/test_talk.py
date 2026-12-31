"""The conversation between the person at a map and the app connected to it (talk.py): no question is lost, taken twice
or left without a word, whatever the app does. End to end it runs through the real web app, the page and MCP client played
as in test_mcp_live_e2e.py."""

import asyncio

import httpx
import pytest

from test_mcp_live_e2e import globe, page_and_client, said, until  # noqa: F401  (globe is a fixture)

from app.services import live, talk
from app.services.talk import Talk, TalkError


def shown(one):
    return [(message.who, message.text, message.state) for message in one.messages]


async def test_a_question_goes_to_the_waiting_app_and_its_answer_comes_back():
    one = Talk()
    one.arrived()
    assert one.state() == "arriving"
    waits = asyncio.create_task(one.listen(5))
    await asyncio.sleep(0)
    assert one.state() == "listening"
    one.ask("  Show me the storms \n")
    given = await asyncio.wait_for(waits, 1)
    assert given["question"] == "Show me the storms" and one.state() == "working"
    one.reply("Three storms.", given["id"])
    assert shown(one) == [("person", "Show me the storms", "answered"), ("app", "Three storms.", "")] and one.state() == "listening"
    one.reply("Three storms.")  # sent again, because the first answer to it was lost
    assert len(one.messages) == 2


async def test_questions_typed_quickly_are_answered_one_after_another():
    one = Talk()
    for text in ("first", "second"):
        one.ask(text)
    got = await one.listen(0)
    one.ask("third")
    one.reply("1", got["id"])
    assert [(await one.listen(0))["question"], one.reply("2"), (await one.listen(0))["question"]] == ["second", None, "third"]


async def test_a_question_without_an_answer_is_given_again_once():
    one = Talk()
    one.ask("How many ships?")
    first = await one.listen(0)
    again = await one.listen(0)
    assert again["id"] == first["id"] and "sent no answer" in again["note"]
    assert (await one.listen(0))["question"] is None and shown(one)[0][2] == "unanswered"
    one.reply("Found it after all: 12.", first["id"])  # late, but still shown
    assert shown(one)[-1][1] == "Found it after all: 12."


async def test_the_answer_of_a_finished_job_is_shown_when_the_app_forgets_to_send_it():
    one = Talk()
    one.ask("How many ships?")
    await one.listen(0)
    one.draft = "12 ships."
    assert (await one.listen(0))["question"] is None
    assert shown(one) == [("person", "How many ships?", "answered"), ("app", "12 ships.", "")]


async def test_only_the_newest_wait_gets_the_question(monkeypatch):
    one = Talk()
    old = asyncio.create_task(one.listen(5))
    await asyncio.sleep(0)
    new = asyncio.create_task(one.listen(5))
    assert (await asyncio.wait_for(old, 1))["question"] is None
    one.ask("hello")
    assert (await asyncio.wait_for(new, 1))["question"] == "hello"


async def test_another_connection_gets_what_the_last_one_left():
    one = Talk()
    one.ask("hello")
    await one.listen(0)
    one.arrived()
    assert (await one.listen(0))["question"] == "hello"


def test_what_the_person_may_send():
    one = Talk()
    for wrong in ("", "  \n", "x" * (talk.MOST_QUESTION + 1)):
        with pytest.raises(TalkError):
            one.ask(wrong)
    for number in range(talk.MOST_OPEN):
        one.ask(str(number))
    with pytest.raises(TalkError, match="waiting already"):
        one.ask("one more")


async def test_an_open_question_is_not_forgotten_in_a_long_conversation():
    one = Talk()
    one.ask("the first")
    for number in range(talk.MOST_MESSAGES + 20):
        one.reply(f"news {number}")
    assert len(one.messages) == talk.MOST_MESSAGES and (await one.listen(0))["question"] == "the first"


async def test_stop_takes_back_or_halts():
    one = Talk()
    assert not one.stop()
    one.ask("a")
    assert one.stop() and shown(one)[0][2] == "stopped" and not one.halted
    one.ask("b")
    await one.listen(0)
    assert one.stop() and one.halted
    await one.listen(0)
    assert not one.halted  # it heard, and listens again


async def test_silence_is_said(monkeypatch):
    one = Talk()
    one.arrived()
    monkeypatch.setattr(talk, "ARRIVE_SECONDS", -1)
    assert one.state() == "away"
    await one.listen(0)
    assert one.state() == "listening"
    monkeypatch.setattr(talk, "GAP_SECONDS", -1)
    assert one.state() == "away"
    one.ask("a")
    await one.listen(0)
    monkeypatch.setattr(talk, "SILENT_SECONDS", -1)
    assert one.state() == "away" and one.state(busy=True) == "working"
    monkeypatch.setattr(talk, "REST_SHORT", -1)
    one.reply("done")
    assert (await one.listen(0))["rest"]


# --- Through the web app -----------------------------------------------------------------------------------------

async def connect(page, client):
    return (await client.call_tool("connect_globe", {"code": page.code})).structured_content["connection"]


async def test_the_person_asks_on_the_map_and_reads_the_answer_there(globe):  # noqa: F811
    async with page_and_client(globe) as (page, client):
        joined = (await client.call_tool("connect_globe", {"code": page.code})).structured_content
        connection = joined["connection"]
        assert "next_request" in joined["keep_listening"] and connection in joined["keep_listening"]
        waits = asyncio.create_task(client.call_tool("next_request", {"connection": connection, "wait_seconds": 20}))
        await asyncio.sleep(0.3)
        asked = await page.http.post("/live/ask", json={"session": page.session, "text": "Fly to Paris"})
        assert asked.status_code == 200
        got = (await asyncio.wait_for(waits, 5)).structured_content
        assert got["question"] == "Fly to Paris"
        await client.call_tool("next_request", {"connection": connection, "reply": "You are over Paris.", "answers": got["id"], "wait_seconds": 0})
        heard = (await page.http.post("/live/next", json={"session": page.session, "heard": 0})).json()["talk"]
        assert [(one["who"], one["text"], one["state"]) for one in heard["messages"]] == [("person", "Fly to Paris", "answered"), ("app", "You are over Paris.", "")]
        nothing = (await page.http.post("/live/next", json={"session": page.session, "heard": heard["version"]})).json()["talk"]
        assert nothing["messages"] == []


async def test_only_the_page_asks_and_only_this_computer_listens(globe):  # noqa: F811
    async with page_and_client(globe) as (page, client):
        early = await page.http.post("/live/ask", json={"session": page.session, "text": "hello"})
        assert early.status_code == 410 and "No MCP client" in early.text
        connection = await connect(page, client)
        async with httpx.AsyncClient(base_url=f"{globe}/api/v1") as other:
            for path, body in (("/live/ask", {"text": "x"}), ("/live/halt", {}), ("/live/back", {})):
                assert (await other.post(path, json={"session": page.session, **body})).status_code == 403, path
        nobody = await client.call_tool("next_request", {"connection": "not-a-connection", "wait_seconds": 0})
        assert nobody.is_error and "connection has ended" in said(nobody)
        for wrong in ("", " " * 5, "x" * 5000):
            assert (await page.http.post("/live/ask", json={"session": page.session, "text": wrong})).status_code == 422
        assert not (await client.call_tool("next_request", {"connection": connection, "wait_seconds": 0})).is_error

        from app.main import app
        elsewhere = httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=("192.168.1.20", 50000)), base_url="http://localhost/api/v1")
        async with elsewhere:
            assert (await elsewhere.post("/live/listen", json={"connection": connection})).status_code == 403


async def test_a_wait_the_app_gave_up_takes_no_question(globe):  # noqa: F811
    async with page_and_client(globe) as (page, client):
        connection = await connect(page, client)
        async with httpx.AsyncClient(base_url=f"{globe}/api/v1", timeout=0.5) as terminal:
            with pytest.raises(httpx.ReadTimeout):
                await terminal.post("/live/listen", json={"connection": connection, "wait_seconds": 60})
        await asyncio.sleep(0.2)
        await page.http.post("/live/ask", json={"session": page.session, "text": "still there?"})
        got = await client.call_tool("next_request", {"connection": connection, "wait_seconds": 5})
        assert got.structured_content["question"] == "still there?" and "before" not in got.structured_content["note"]


async def test_stop_ends_the_work_on_the_map(globe):  # noqa: F811
    async with page_and_client(globe) as (page, client):
        page.delay = 5
        connection = await connect(page, client)
        await page.http.post("/live/ask", json={"session": page.session, "text": "look around"})
        await client.call_tool("next_request", {"connection": connection, "wait_seconds": 5})
        look = {"connection": connection, "calls": [{"tool": "look_at_map"}]}
        work = asyncio.create_task(client.call_tool("control_globe", look))
        await until(lambda: page.commands)
        assert (await page.http.post("/live/halt", json={"session": page.session})).json() == {"stopped": True}
        ended = (await asyncio.wait_for(work, 3)).structured_content  # it does not wait for the map
        assert "pressed Stop" in str(ended)
        assert (await client.call_tool("control_globe", look)).structured_content["code"] == "cancelled"
        await client.call_tool("next_request", {"connection": connection, "wait_seconds": 0})
        page.delay = 0


async def test_a_reloaded_map_keeps_its_connection_and_conversation(globe):  # noqa: F811
    async with page_and_client(globe) as (page, client):
        connection = await connect(page, client)
        await page.http.post("/live/ask", json={"session": page.session, "text": "hello"})
        await client.call_tool("next_request", {"connection": connection, "wait_seconds": 5})
        waits = asyncio.create_task(client.call_tool("next_request", {"connection": connection, "reply": "Hi.", "wait_seconds": 20}))
        await asyncio.sleep(0.3)
        page.task.cancel()
        await page.http.post("/live/close", json={"session": page.session, "coming_back": True})
        look = asyncio.create_task(client.call_tool("control_globe", {"connection": connection, "calls": [{"tool": "look_at_map"}]}))
        await asyncio.sleep(0.3)
        assert not look.done() and not waits.done()  # both wait for the map to come back
        assert (await page.http.post("/live/back", json={"session": page.session})).status_code == 200
        again = (await page.http.post("/live/next", json={"session": page.session, "heard": 0})).json()
        assert again["connected"], again
        assert [one["text"] for one in again["talk"]["messages"]] == ["hello", "Hi."]
        if again["command"]:  # what this one look took along is carried out like any other
            await page.http.post("/live/report", json={"session": page.session, "request_id": again["command"]["request_id"], "result": {"ok": True, "calls": [{"tool": "look_at_map", "ok": True, "result": {}}]}})
        page.listen()
        seen = (await asyncio.wait_for(look, 10)).structured_content
        assert seen["ok"] and "reloaded" in seen["map_was_reloaded"]
        await page.http.post("/live/ask", json={"session": page.session, "text": "and now?"})
        assert (await asyncio.wait_for(waits, 5)).structured_content["question"] == "and now?"


async def test_a_map_that_does_not_come_back_ends_the_wait(globe, monkeypatch):  # noqa: F811
    monkeypatch.setattr(live, "BACK_SECONDS", 0.3)
    monkeypatch.setattr(talk, "TICK_SECONDS", 0.1)
    async with page_and_client(globe, listening=False) as (page, client):
        connection = await connect(page, client)
        waits = asyncio.create_task(client.call_tool("next_request", {"connection": connection, "wait_seconds": 20}))
        await asyncio.sleep(0.2)
        await page.http.post("/live/close", json={"session": page.session, "coming_back": True})
        assert (await asyncio.wait_for(waits, 5)).structured_content["ended"]
        assert (await page.http.post("/live/back", json={"session": page.session})).status_code == 410


async def test_a_connection_lasts_as_long_as_it_is_used(globe, monkeypatch):  # noqa: F811
    monkeypatch.setattr(live, "HANDLE_SECONDS", 1.0)
    monkeypatch.setattr(talk, "TICK_SECONDS", 0.2)
    async with page_and_client(globe) as (page, client):
        connection = await connect(page, client)
        for _ in range(2):
            assert (await client.call_tool("next_request", {"connection": connection, "wait_seconds": 1.5})).structured_content["question"] is None
        await asyncio.sleep(1.3)
        assert (await client.call_tool("next_request", {"connection": connection, "wait_seconds": 0})).is_error


async def test_the_conversation_goes_on_under_a_new_prompt(globe):  # noqa: F811
    async with page_and_client(globe, listening=False) as (page, client):
        connection = await connect(page, client)
        await page.http.post("/live/ask", json={"session": page.session, "text": "hello"})
        await client.call_tool("disconnect_globe", {"connection": connection})
        old = page.session
        await page.http.post("/live/close", json={"session": old})
        made = (await page.http.post("/live/open", json={"before": old})).json()
        page.session, page.code = made["session"], made["code"]
        between = (await page.http.post("/live/next", json={"session": page.session, "heard": 0})).json()["talk"]
        assert between["state"] == "off" and [one["text"] for one in between["messages"]] == ["hello"]
        got = await client.call_tool("next_request", {"connection": await connect(page, client), "wait_seconds": 5})
        assert got.structured_content["question"] == "hello"
