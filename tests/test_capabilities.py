"""The shared capabilities: one registry, closed arguments, workflows that survive a source being down, and control of
an open map that only its owner can give."""

import asyncio
from datetime import UTC, datetime

import httpx
from pydantic import BaseModel
import pytest

from app.controllers.layers import _info
from app.models.layers import Feature, LayerSnapshot
from app.models.workspace import ClosedModel
from app.services import capabilities as cap
from app.services import live
from app.services.feeds.http import FeedError
from app.services.selections import ResultSets


def plane(title, lon, lat, speed):
    return Feature(geometry={"type": "Point", "coordinates": [lon, lat]}, properties={"title": title, "ICAO address": title.lower(), "Ground speed (kt)": speed})


DATA = {"flights": [plane("TX1", -97, 31, 400), plane("TX2", -100, 32, 500), plane("OK1", -97.5, 35.5, 900), plane("FR1", 2.3, 48.8, 300)],
        "airports": [Feature(geometry={"type": "Point", "coordinates": [139.8, 35.5]}, properties={"title": "Haneda"})],
        "earthquakes": [Feature(geometry={"type": "Point", "coordinates": [139.7, 35.6]}, properties={"title": "M5 Tokyo", "Magnitude": 5.0})]}


@pytest.fixture
def context():
    reads, down = [], set()

    async def read(layer_id, lat, lon, day=None):
        reads.append(layer_id)
        if layer_id in down:
            raise FeedError(f"{layer_id} did not answer.")
        return LayerSnapshot(features=DATA.get(layer_id, []), fetched_at=datetime.now(UTC))

    async def find_place(name):
        return [plane("Dallas", -96.8, 32.78, 0)] if name == "Dallas" else []
    made = cap.Context(None, read, _info, ResultSets(), find_place)
    made.reads, made.down = reads, down
    return made


class Open(BaseModel):
    anything: str = ""


def ask(context, name, /, **arguments):
    return cap.REGISTRY.call(name, arguments, context)


def test_the_registry_refuses_duplicates_and_open_arguments():
    registry = cap.Registry()
    entry = cap.Capability("one", "", ClosedModel, ask)
    registry.add(entry)
    with pytest.raises(ValueError, match="twice"):
        registry.add(entry)
    with pytest.raises(ValueError, match="refuse arguments"):
        registry.add(cap.Capability("two", "", Open, ask))
    with pytest.raises(ValueError, match="surface"):
        registry.add(cap.Capability("three", "", ClosedModel, surfaces=("fax",)))


async def test_a_state_is_its_border_and_a_city_a_stated_distance(context):
    texas = await ask(context, "query_layer", layer="flights", place="Texas")
    assert [row["title"] for row in texas["items"]] == ["TX1", "TX2"] and texas["place"]["kind"] == "region"
    dallas = await ask(context, "query_layer", layer="flights", place="Dallas")
    assert dallas["matched"] == 0 and dallas["place"]["assumed_distance"] and dallas["place"]["radius_km"] == 50
    wide = await ask(context, "query_layer", layer="flights", place="Dallas", radius_km=400, sort="ground_speed_kt", limit=1)
    assert wide["items"][0]["title"] == "OK1" and wide["matched"] == 3


async def test_what_lies_off_the_coast_is_said_but_never_counted(context, monkeypatch):
    def quake(title, lon, lat, size):
        return Feature(geometry={"type": "Point", "coordinates": [lon, lat]}, properties={"title": title, "Magnitude": size})
    monkeypatch.setitem(DATA, "earthquakes", [quake("Iwate", 141.0, 39.0, 4.7), quake("East of Hokkaido", 144.5, 42.0, 7.1),
                                              quake("Busan, on land in Korea", 129.0, 35.4, 6.0), quake("Far out", 155.0, 35.0, 8.0)])
    found = await ask(context, "query_layer", layer="earthquakes", place="Japan", sort="magnitude")
    assert [row["title"] for row in found["items"]] == ["Iwate"]
    assert found["off_coast"] == {"within_km": 200, "matched": 1, "first": {"title": "East of Hokkaido", "value": 7.1}}
    strong = await ask(context, "query_layer", layer="earthquakes", place="Japan", filters=[{"field": "magnitude", "op": "<", "value": 7}])
    assert strong["off_coast"]["matched"] == 0
    assert "off_coast" not in await ask(context, "query_layer", layer="flights", place="Japan")


async def test_follow_ups_search_only_what_was_found(context):
    texas = await ask(context, "query_layer", layer="flights", place="Texas", save=True)
    fastest = await ask(context, "query_layer", within=texas["result_id"], sort="ground_speed_kt", limit=1)
    assert fastest["items"][0]["title"] == "TX2" and context.reads == ["flights"]


@pytest.mark.parametrize("arguments, code, said", [
    ({"layer": "flights", "regon": "Texas"}, "invalid_arguments", "no such argument"),
    ({"layer": "flights", "place": "Texas", "region": "India"}, "invalid_arguments", "Give one area"),
    ({"layer": "volcanoes"}, "invalid_arguments", "It could be"),
    ({"layer": "world-radar"}, "unsupported", "picture"),
    ({"within": "nope"}, "expired", "expired"),
    ({"layer": "flights", "place": "Atlantis"}, "invalid_arguments", "No place called Atlantis"),
])
async def test_failures_carry_a_code_and_say_what_to_do(context, arguments, code, said):
    with pytest.raises(cap.CapabilityError, match=said) as caught:
        await ask(context, "query_layer", **arguments)
    assert caught.value.code == code


async def test_what_cannot_be_done_says_why(context):
    with pytest.raises(cap.CapabilityError, match="No free source covers every sea") as caught:
        await ask(context, "ships_everywhere")
    assert caught.value.code == "unsupported"
    with pytest.raises(cap.CapabilityError, match="runs in an open Panopta map"):
        await ask(context, "map.run_code")


async def test_describe_layer_lists_units_and_ranges(context):
    about = await ask(context, "describe_layer", layer="planes")
    speed = about["fields"]["ground_speed_kt"]
    assert speed["unit"] == "kt" and speed["minimum"] == 300 and speed["maximum"] == 900 and about["identity"] == "icao_address"


async def test_a_workflow_names_a_source_that_is_down_and_finishes_the_rest(context):
    context.down.add("earthquakes")
    brief = await ask(context, "run_workflow", workflow="area_brief", arguments={"place": "Texas", "layers": ["flights", "earthquakes"]})
    assert brief["status"] == "partial" and brief["results"]["flights"]["matched"] == 2
    assert "not a count of zero" in brief["results"]["earthquakes"]["error"]


async def test_a_step_that_depends_on_a_failed_one_is_skipped(context):
    near = {"event_layer": "earthquakes", "event_place": "Japan", "layer": "airports", "radius_km": 30}
    done = await ask(context, "run_workflow", workflow="near_events", arguments=near)
    assert done["status"] == "done" and done["results"]["nearby"]["items"][0]["title"] == "Haneda"
    context.down.add("earthquakes")
    broken = await ask(context, "run_workflow", workflow="near_events", arguments=near)
    assert broken["status"] == "failed" and broken["results"]["nearby"]["code"] == "skipped"


async def test_one_request_id_is_one_run(context):
    body = {"workflow": "compare_areas", "arguments": {"layer": "flights", "places": ["Texas", "France"]}, "request_id": "compare-0001"}
    first, second = await asyncio.gather(ask(context, "run_workflow", **body), ask(context, "run_workflow", **body))
    assert first is second and len(context.reads) == 2 and first["summary"] == "Texas: 2; France: 1"
    with pytest.raises(cap.CapabilityError, match="already used"):
        await ask(context, "run_workflow", **{**body, "arguments": {"layer": "flights", "places": ["Texas", "India"]}})


async def test_one_request_cannot_fan_out_without_end(context):
    context.calls = cap.MAX_CALLS
    with pytest.raises(cap.CapabilityError, match="too many"):
        await ask(context, "query_layer", layer="flights")


def test_every_catalog_layer_is_classified(app_client):
    rows = app_client.get("/api/v1/capabilities/layers").json()
    assert len(rows) > 300 and all(row["operations"] or row["reason"] for row in rows)
    listed = app_client.get("/api/v1/capabilities", params={"surface": "mcp"}).json()["capabilities"]
    assert {"query_layer", "map.run_code", "run_workflow"} <= {row["name"] for row in listed}
    assert not {"map.draw", "map.show_results"} & {row["name"] for row in listed}, "Panopta offers no ready-made marks"


def test_the_route_gives_the_code_and_the_reason(app_client):
    refused = app_client.post("/api/v1/capabilities/query_layer", json={"layer": "flights", "regon": "Texas"})
    assert refused.status_code == 422 and refused.headers["x-error-code"] == "invalid_arguments"
    assert app_client.post("/api/v1/capabilities/eval", json={}).status_code == 404


# --- Control of a shared map by a connected app ----------------------------------------------------------

HOST = "http://localhost:4173"


@pytest.fixture
def page(app_client, monkeypatch):
    """The app as its own page reaches it, with a fresh set of shared maps."""
    from app.controllers import capabilities as routes
    monkeypatch.setattr(routes, "LIVE", live.Live())
    monkeypatch.setattr(routes, "local_browser", lambda request: True)
    app_client.base_url = HOST

    def post(path, body, **headers):
        return app_client.post(f"/api/v1{path}", json=body, headers={"origin": HOST, **headers})
    return post


async def test_a_connected_app_gets_the_tools_and_uses_them_on_that_map(page, app_client):
    from app.controllers import capabilities as routes
    board = routes.LIVE
    opened = board.open()
    joined = page("/live/connect", {"code": opened["code"]}).json()
    tools = {tool["name"]: tool["parameters"] for tool in joined["tools"]}
    assert {"query_data", "run_code", "use_capability"} <= set(tools) and not {"draw", "show_results"} & set(tools)
    assert "code" in tools["run_code"]["properties"] and "open_job" in joined["how_to_work"] and "map.rows" not in joined["how_to_work"]  # only who draws reads how to draw
    assert {"hazards", "weather", "visuals", "critic", "controls"} <= {one["id"] for one in joined["specialists"]}
    calls = [{"tool": "describe_layer", "arguments": {"layer": "flights"}}]
    # The test client answers in a loop of its own, where nothing here could wake it. This one shares the board's.
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_client.app), base_url=HOST, headers={"origin": HOST}) as other:
        sent = asyncio.ensure_future(other.post("/api/v1/live/run", json={"connection": joined["connection"], "request_id": "request-9", "calls": calls}))
        assert (await board.next(opened["session"]))["calls"] == calls
        board.report(opened["session"], "request-9", {"ok": True})
        assert (await sent).json() == {"ok": True}
        early = await other.post("/api/v1/live/run", json={"connection": joined["connection"], "request_id": "request-10", "calls": [{"tool": "query_data", "arguments": {}}]})
        assert not early.json()["ok"] and "open_job" in early.json()["calls"][0]["error"]  # refused here, the map never hears of it


@pytest.mark.parametrize("call", [{"tool": "draw"}, {"tool": "show_results"}, {"tool": "eval"}, {"tool": "run_code", "ai": True}])
def test_unknown_tools_never_reach_a_map(page, call):
    from app.controllers import capabilities as routes
    held = routes.LIVE.claim(routes.LIVE.open()["code"])["connection"]
    assert page("/live/run", {"connection": held, "request_id": "request-9", "calls": [call]}).status_code == 422


def test_code_runs_from_a_file_that_may_reach_nothing(app_client):
    answer = app_client.get("/api/v1/live/sandbox.js")
    assert answer.headers["content-security-policy"] == "default-src 'none'; script-src 'unsafe-eval'" and "javascript" in answer.headers["content-type"]


def test_only_the_page_can_share_and_only_this_computer_can_connect(page, monkeypatch):
    from app.controllers import capabilities as routes
    assert page("/live/open", {}, origin="https://elsewhere.example").status_code == 403
    assert page("/live/open", {}, **{"sec-fetch-site": "cross-site"}).status_code == 403
    monkeypatch.setattr(routes, "local_browser", lambda request: False)
    assert page("/live/connect", {"code": "ABCD-EFGH"}).status_code == 403


async def test_a_code_works_once_and_a_command_runs_once():
    board = live.Live()
    opened = board.open()
    with pytest.raises(cap.CapabilityError, match="not valid"):
        board.claim("AAAA-AAAA")
    held = board.claim(opened["code"].lower())["connection"]
    with pytest.raises(cap.CapabilityError, match="not valid"):
        board.claim(opened["code"])
    command = {"calls": [{"tool": "remove", "arguments": {"what": "last_change"}}]}
    sent = [asyncio.ensure_future(board.run(held, "request-1", command)) for _ in range(2)]
    got = await board.next(opened["session"])
    assert got["request_id"] == "request-1"
    board.report(opened["session"], "request-1", {"ok": True, "note": "Undid showing Aircraft."})
    assert [answer["note"] for answer in await asyncio.gather(*sent)] == ["Undid showing Aircraft."] * 2
    assert (await board.run(held, "request-1", command))["ok"] and board.sessions[opened["session"]].queue.empty()
    with pytest.raises(cap.CapabilityError, match="something else"):
        await board.run(held, "request-1", {"calls": []})


async def test_the_page_hears_when_an_app_connects_and_when_it_leaves():
    """The panel says "connected" at once, not at the app's first command."""
    board = live.Live()
    opened = board.open()
    waiting = asyncio.ensure_future(board.next(opened["session"]))
    await asyncio.sleep(0)
    held = board.claim(opened["code"])["connection"]
    assert await asyncio.wait_for(waiting, 2) is None and board.connected(opened["session"])
    waiting = asyncio.ensure_future(board.next(opened["session"]))
    await asyncio.sleep(0)
    board.release(held)
    assert await asyncio.wait_for(waiting, 2) is None and not board.connected(opened["session"])


async def test_a_map_that_stops_sharing_or_goes_quiet_is_not_reported_as_done(monkeypatch):
    board = live.Live()
    opened = board.open()
    held = board.claim(opened["code"])["connection"]
    waiting = asyncio.ensure_future(board.run(held, "request-2", {"calls": []}))
    await asyncio.sleep(0)
    board.close(opened["session"])
    assert (await waiting)["code"] == "unavailable"
    with pytest.raises(cap.CapabilityError, match="ended"):
        await board.run(held, "request-3", {"calls": []})
    opened = board.open()
    held = board.claim(opened["code"])["connection"]
    board.sessions[opened["session"]].seen -= live.GONE_SECONDS + 1
    with pytest.raises(cap.CapabilityError, match="not answering"):
        await board.run(held, "request-4", {"calls": []})


async def test_guessing_codes_is_stopped_and_connections_expire(monkeypatch):
    board = live.Live()
    for _ in range(live.MOST_GUESSES):
        with pytest.raises(cap.CapabilityError, match="not valid"):
            board.claim("ZZZZ-ZZZZ")
    with pytest.raises(cap.CapabilityError, match="Too many wrong"):
        board.claim(board.open()["code"])
    board.guesses.clear()
    opened = board.open()
    held = board.claim(opened["code"])["connection"]
    board.sessions[opened["session"]].until = 0
    with pytest.raises(cap.CapabilityError, match="ended"):
        await board.run(held, "request-5", {"calls": []})
