"""Pairing end to end: a map open in the browser shares control by code, an MCP client connects with that code and
works the map, through the real web app over loopback. The page is played by an HTTP client that sends what the
real page sends; the MCP client is the real client library talking to Panopta's MCP server.

Every way pairing can go wrong is tried: wrong, reused and expired codes, guessing, a tab that closed, a map that is
slow to answer, too many commands at once, a request sent twice, someone other than the page or this computer."""

import asyncio
from contextlib import asynccontextmanager

import httpx
from mcp import Client
import pytest

from mcpkit import point_at, real_app

from app import mcp_server as mcp
from app.services import live


@pytest.fixture
def globe(monkeypatch):
    live.LIVE.__init__()  # one fresh pairing board per test
    monkeypatch.setattr(live, "WAIT_SECONDS", 1)  # short long polls, so the server stops at once
    with real_app() as url:
        point_at(monkeypatch, mcp, url)
        yield url
    live.LIVE.__init__()


class Page:
    """What the map's page does (live.js): share, wait for commands, carry them out and report."""

    def __init__(self, url):
        self.url, self.http = url, httpx.AsyncClient(base_url=f"{url}/api/v1", headers={"Origin": url}, timeout=60)
        self.session = self.code = None
        self.commands, self.connected, self.delay, self.task = [], [], 0.0, None

    async def share(self):
        made = (await self.http.post("/live/open")).raise_for_status().json()
        self.session, self.code = made["session"], made["code"]
        return made

    def listen(self):
        async def loop():
            while True:
                answer = (await self.http.post("/live/next", json={"session": self.session})).json()
                self.connected.append(answer.get("connected"))
                if command := answer.get("command"):
                    self.commands.append(command)
                    await asyncio.sleep(self.delay)
                    did = [call["tool"] for call in command["calls"]]
                    await self.http.post("/live/report", json={"session": self.session, "request_id": command["request_id"],
                                                               "result": {"ok": True, "calls": [{"tool": one, "ok": True, "result": {}} for one in did], "did": did, "state": {"camera": "Paris"}}})
        self.task = asyncio.create_task(loop())

    async def stop(self):
        if self.task:
            self.task.cancel()
        await self.http.post("/live/close", json={"session": self.session})
        await self.http.aclose()


@asynccontextmanager
async def page_and_client(url, listening=True):
    page = Page(url)
    await page.share()
    if listening:
        page.listen()
    try:
        async with Client(mcp.server) as client:
            yield page, client
    finally:
        await page.stop()


async def until(check, seconds=10):
    for _ in range(int(seconds * 20)):
        if check():
            return
        await asyncio.sleep(0.05)
    raise AssertionError("it never happened")


def said(answer):
    return answer.content[0].text if answer.content else ""


async def test_pairing_end_to_end(globe):
    async with page_and_client(globe) as (page, client):
        typed = page.code.lower().replace("-", " - ")  # read out and typed sloppily
        joined = await client.call_tool("connect_globe", {"code": typed})
        assert not joined.is_error, said(joined)
        connection = joined.structured_content["connection"]
        assert joined.structured_content["seconds"] == 1800 and joined.structured_content["tools"] and joined.structured_content["how_to_work"]
        await until(lambda: True in page.connected)

        early = await client.call_tool("control_globe", {"connection": connection, "calls": [{"tool": "move_camera", "arguments": {"place": "Paris"}}]})
        assert not early.structured_content["ok"] and "open_job" in early.structured_content["calls"][0]["error"] and not page.commands
        go = {"asked": "take me to Paris", "parts": [{"kind": "control", "because": "take me to", "slots": {"subject": {"value": "the camera", "from": "inferred", "because": "take me"}}}]}
        calls = [{"tool": "open_job", "arguments": go}, {"tool": "look_at_map"}, {"tool": "move_camera", "arguments": {"place": "Paris"}}]
        ran = await client.call_tool("control_globe", {"connection": connection, "calls": calls, "request_id": "first-request"})
        assert ran.structured_content["ok"] and ran.structured_content["did"] == ["look_at_map", "move_camera"] and ran.structured_content["state"] == {"camera": "Paris"}
        assert ran.structured_content["calls"][0]["result"]["lane"] == "fast" and ran.structured_content["job"]["step"] == "done"
        again = await client.call_tool("control_globe", {"connection": connection, "calls": calls, "request_id": "first-request"})
        assert again.structured_content == ran.structured_content and len(page.commands) == 1  # asked twice, run once
        other = await client.call_tool("control_globe", {"connection": connection, "calls": [{"tool": "follow"}], "request_id": "first-request"})
        assert other.is_error and "already used for something else" in said(other)

        state = await client.call_tool("globe_state", {"connection": connection})
        assert state.structured_content == {"camera": "Paris"}

        left = await client.call_tool("disconnect_globe", {"connection": connection})
        assert left.structured_content == {"disconnected": True}
        await until(lambda: page.connected[-1] is False)
        gone = await client.call_tool("globe_state", {"connection": connection})
        assert gone.is_error and "connection has ended" in said(gone)


async def test_a_code_works_once_and_guessing_is_stopped(globe):
    async with page_and_client(globe) as (page, client):
        assert not (await client.call_tool("connect_globe", {"code": page.code})).is_error
        reused = await client.call_tool("connect_globe", {"code": page.code})
        assert reused.is_error and "not valid" in said(reused)
        for guess in range(9):
            await client.call_tool("connect_globe", {"code": f"AAAA-AAA{guess}"})
        stopped = await client.call_tool("connect_globe", {"code": "BBBB-BBBB"})
        assert stopped.is_error and "Too many wrong codes" in said(stopped)
        for code in ("", "x", "A" * 200, "\x00" * 8):
            bad = await client.call_tool("connect_globe", {"code": code})
            assert bad.is_error and len(said(bad)) < 600 and "Error executing tool connect_globe:" in said(bad)


async def test_a_correct_code_is_kept_while_guessing_is_stopped(globe):
    async with page_and_client(globe) as (page, client):
        for guess in range(10):
            await client.call_tool("connect_globe", {"code": f"AAAA-AAA{guess}"})
        blocked = await client.call_tool("connect_globe", {"code": page.code})
        assert blocked.is_error and "Too many wrong codes" in said(blocked)
        live.LIVE.guesses.clear()  # a minute later
        assert not (await client.call_tool("connect_globe", {"code": page.code})).is_error


async def test_codes_and_connections_expire(globe, monkeypatch):
    monkeypatch.setattr(live, "CODE_SECONDS", 0.2)
    async with page_and_client(globe) as (page, client):
        await asyncio.sleep(0.4)
        late = await client.call_tool("connect_globe", {"code": page.code})
        assert late.is_error and "not valid" in said(late)
    monkeypatch.setattr(live, "CODE_SECONDS", 300)
    monkeypatch.setattr(live, "HANDLE_SECONDS", 0.3)
    async with page_and_client(globe) as (page, client):
        connection = (await client.call_tool("connect_globe", {"code": page.code})).structured_content["connection"]
        await asyncio.sleep(0.5)
        over = await client.call_tool("control_globe", {"connection": connection, "calls": []})
        assert over.is_error and "connection has ended" in said(over)
        await until(lambda: page.connected and page.connected[-1] is False)


async def test_a_map_whose_tab_closed(globe, monkeypatch):
    monkeypatch.setattr(live, "LOST_SECONDS", 0.2)
    async with page_and_client(globe, listening=False) as (page, client):
        connection = (await client.call_tool("connect_globe", {"code": page.code})).structured_content["connection"]
        await asyncio.sleep(0.4)
        closed = await client.call_tool("control_globe", {"connection": connection, "calls": [{"tool": "look_at_map"}]})
        assert closed.is_error and "tab may be closed" in said(closed)


async def test_a_slow_map_answers_the_same_request_later(globe, monkeypatch):
    monkeypatch.setattr(live, "ANSWER_SECONDS", 0.3)
    async with page_and_client(globe) as (page, client):
        page.delay = 1.0
        connection = (await client.call_tool("connect_globe", {"code": page.code})).structured_content["connection"]
        ask = {"connection": connection, "calls": [{"tool": "look_at_map"}], "request_id": "slow-request"}
        waiting = await client.call_tool("control_globe", ask)
        told = waiting.structured_content
        assert not waiting.is_error and told["code"] == "still_working" and told["request_id"] == "slow-request" and '"slow-request"' in told["note"]
        await asyncio.sleep(1.0)
        heard = await client.call_tool("control_globe", ask)
        assert not heard.is_error and heard.structured_content["did"] == ["look_at_map"] and len(page.commands) == 1


async def test_commands_beyond_what_the_map_can_hold_are_refused_readably(globe, monkeypatch):
    monkeypatch.setattr(live, "ANSWER_SECONDS", 0.5)
    monkeypatch.setattr(live, "MOST_WAITING", 4)
    async with page_and_client(globe, listening=False) as (page, client):  # a map that has just shared, busy elsewhere
        connection = (await client.call_tool("connect_globe", {"code": page.code})).structured_content["connection"]
        answers = await asyncio.gather(*(client.call_tool("control_globe", {"connection": connection, "calls": [{"tool": "look_at_map"}]}) for _ in range(6)))
        refused = [said(one) for one in answers if one.is_error]
        assert len(refused) == 2 and all("still working on earlier commands" in text for text in refused)  # four wait in line, the rest are told why
        waiting = [one.structured_content for one in answers if not one.is_error]
        assert {one["code"] for one in waiting} == {"still_working"} and len({one["request_id"] for one in waiting}) == 4


async def test_a_specialist_gets_its_brief(globe):
    async with page_and_client(globe) as (page, client):
        team = (await client.call_tool("connect_globe", {"code": page.code})).structured_content["specialists"]
        for one in team:
            brief = (await client.call_tool("get_specialist", {"specialist": one["id"]})).structured_content
            assert brief["specialist"] == one["id"] and brief["tools"] and "mid-sized" in brief["model"]
        nobody = await client.call_tool("get_specialist", {"specialist": "nobody"})
        assert nobody.is_error and "hazards" in said(nobody)


async def test_requests_the_map_will_not_take(globe):
    async with page_and_client(globe) as (page, client):
        connection = (await client.call_tool("connect_globe", {"code": page.code})).structured_content["connection"]
        cases = [({"calls": [{"tool": "eval_js"}]}, "calls.0.tool: Input should be"),
                 ({"calls": [{"tool": "look_at_map"}] * 9}, "calls: List should have at most 8 items"),
                 ({"calls": [], "request_id": "short"}, "request_id: String should have at least 8 characters"),
                 ({"calls": [], "request_id": "has spaces in it"}, "request_id: String should match pattern"),
                 ({"calls": [{"tool": "run_code", "arguments": {"code": "x" * 300_000}}]}, "too much for one request")]
        for extra, words in cases:
            answer = await client.call_tool("control_globe", {"connection": connection, **extra})
            assert answer.is_error and words in said(answer) and len(said(answer)) < 700, said(answer)
        assert page.commands == []
        nobody = await client.call_tool("control_globe", {"connection": "not-a-connection", "calls": []})
        assert nobody.is_error and "connection has ended" in said(nobody)


async def test_stopping_sharing_answers_what_was_waiting(globe):
    async with page_and_client(globe, listening=False) as (page, client):
        connection = (await client.call_tool("connect_globe", {"code": page.code})).structured_content["connection"]
        call = asyncio.create_task(client.call_tool("control_globe", {"connection": connection, "calls": [{"tool": "look_at_map"}]}))
        await asyncio.sleep(0.3)
        await page.http.post("/live/close", json={"session": page.session})
        answer = await asyncio.wait_for(call, 10)
        assert answer.structured_content["ok"] is False and "stopped sharing" in answer.structured_content["note"]


async def test_only_the_open_page_on_this_computer_may_share(globe):
    from app.main import app

    async with httpx.AsyncClient(base_url=f"{globe}/api/v1", timeout=10) as http:
        assert (await http.post("/live/open")).status_code == 403  # no Origin: not the page
        assert (await http.post("/live/open", headers={"Origin": "http://evil.example"})).status_code == 403
        assert (await http.post("/live/open", headers={"Origin": globe, "Sec-Fetch-Site": "cross-site"})).status_code == 403
        assert (await http.post("/live/open", headers={"Origin": "http://evil.example", "Host": "evil.example"})).status_code == 403
        made = (await http.post("/live/open", headers={"Origin": globe})).json()
        for path, body in (("/live/next", {"session": made["session"]}), ("/live/report", {"session": made["session"], "request_id": "x", "result": {}}),
                           ("/live/close", {"session": made["session"]})):
            assert (await http.post(path, json=body)).status_code == 403, path
        huge = await http.post("/live/report", headers={"Origin": globe},
                               json={"session": made["session"], "request_id": "x", "result": {"blob": "x" * 300_000}})
        assert huge.status_code == 422 and "too large" in huge.text
    # Another computer on the network, even naming this one, is refused for every pairing step.
    elsewhere = httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=("192.168.1.20", 50000)), base_url="http://localhost/api/v1")
    async with elsewhere:
        for path, body in (("/live/connect", {"code": made["code"]}), ("/live/run", {"connection": "x" * 20, "request_id": "abcdefgh", "calls": []}),
                           ("/live/disconnect", {"connection": "x"}), ("/live/open", {})):
            assert (await elsewhere.post(path, json=body, headers={"Origin": "http://localhost"})).status_code == 403, path


async def test_at_most_eight_maps_share_at_once(globe):
    pages = [Page(globe) for _ in range(9)]
    try:
        for page in pages[:8]:
            await page.share()
        refused = await pages[8].http.post("/live/open")
        assert refused.status_code == 409 and "Too many maps" in refused.json()["detail"]
    finally:
        for page in pages[:8]:
            await page.stop()
