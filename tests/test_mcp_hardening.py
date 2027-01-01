"""The MCP server under attack: every tool with every kind of wrong, hostile or huge argument, against a fake globe and
against the real app; the app's answers when Panopta or its upstreams fail in every way; and many calls at once.

The rule for every case: the client gets either an answer or an error whose text says what to do. Never a hidden
error, a Python internal, a server error, a wall of echoed input, a closed connection or a count of zero that is
really a failure.
"""

import asyncio
import json
import math

import anyio
import httpx
from mcp import Client
import pytest
import respx

from conftest import FAILURES
from mcpkit import cases, point_at, real_app, unexplained
from test_mcp_server import fake_globe

from app import mcp_server as mcp


@pytest.fixture
def api(monkeypatch):
    """The fake globe the tool tests use (test_mcp_server.py), with the calls it was asked."""
    return fake_globe(monkeypatch)


async def fuzz_every_tool(client):
    """Every hostile case of every tool; returns what went wrong, by tool. Checks the session after each tool."""
    wrong = {}
    for tool in (await client.list_tools()).tools:
        for arguments in cases(tool.input_schema):
            try:
                answer = await asyncio.wait_for(client.call_tool(tool.name, arguments), 60)
            except Exception as error:  # the session itself failed
                wrong.setdefault(tool.name, []).append(f"{type(error).__name__}: {error}"[:200])
                continue
            if answer.is_error and (why := unexplained(answer.content[0].text if answer.content else "")):
                wrong.setdefault(tool.name, []).append(f"{why} for {json.dumps(arguments, default=str)[:120]}")
        assert (await client.list_tools()).tools, f"the session died after {tool.name}"
    return wrong


async def test_every_tool_survives_hostile_arguments_against_a_fake_globe(api):
    async with Client(mcp.server) as client:
        assert await fuzz_every_tool(client) == {}


async def test_every_tool_survives_hostile_arguments_against_the_real_app(monkeypatch):
    with real_app() as url:
        point_at(monkeypatch, mcp, url)
        async with Client(mcp.server) as client:
            assert await fuzz_every_tool(client) == {}


# --- Text from a model only ever names a thing ------------------------------------------------------------------

@pytest.mark.parametrize("text", ["..", ".", "../../status", "../annotations", "flights?lat=1#x", "a/b", "%2e%2e", "\x00", "x" * 300, " "])
async def test_text_in_a_path_can_never_reach_another_route(api, text):
    calls = [mcp.get_layer_features(text), mcp.flight_route(text), mcp.get_vessel_track(text)]
    for one in calls:
        try:
            await one
        except mcp.Problem as error:
            assert "not valid" in str(error) or "Globe API" not in str(error)
    for _, path, *_ in api:
        route, *rest = path.strip("/").split("/")
        assert ".." not in path.split("/") and "?" not in path and "#" not in path, path
        assert route in ("layers", "flights", "vessels") and len(rest) == 2, path


async def test_numbers_that_json_cannot_carry_are_refused_by_name(api):
    with pytest.raises(mcp.Problem, match="lat must be a finite number"):
        await mcp.add_annotation(lat=math.nan, lon=0, label="x")
    with pytest.raises(mcp.Problem, match="points.1.0 must be a finite number"):
        await mcp.add_drawing(kind="line", points=[[0, 0], [math.inf, 1]], label="x")
    with pytest.raises(mcp.Problem, match="criteria.last_hours must be a finite number"):
        await mcp.query_layer(layer="flights", criteria=mcp.Criteria.model_construct(last_hours=math.nan))
    assert not api, "nothing was sent"


async def test_drawings_are_checked_before_they_are_sent(api):
    for kind, points, why in (("circle", [[0, 0], [1, 1]], "kind must be"), ("line", [[]], "two numbers"), ("line", [[0, 0, 0], [1, 1]], "two numbers"),
                              ("line", [[0, 0]], "at least 2"), ("area", [[0, 0], [1, 1]], "at least 3")):
        with pytest.raises(mcp.Problem, match=why):
            await mcp.add_drawing(kind=kind, points=points, label="x")
    assert not api


async def test_blank_or_half_given_places_are_explained(api):
    with pytest.raises(mcp.Problem, match="Give both lat and lon"):
        await mcp.get_weather(lat=10)
    for place in ("", "   ", "\t"):
        with pytest.raises(mcp.Problem, match="Give a place name"):
            await mcp.aircraft_in_area(place)
    with pytest.raises(mcp.Problem, match="at most 40 layer ids"):
        await mcp.show_in_panopta(lat=0, lon=0, layers=["flights&evil=1"])


# --- When Panopta itself misbehaves -------------------------------------------------------------------------------

def globe_answers(response):
    """respx routes for the globe API answering every call with `response` (a Response or an exception to raise)."""
    router = respx.mock(assert_all_called=False)
    route = router.route(url__startswith=mcp.API)
    route.mock(side_effect=response) if isinstance(response, Exception) or callable(response) else route.mock(return_value=response)
    return router


@pytest.mark.parametrize(("response", "said"), [
    (httpx.ConnectError("refused"), "not answering at"),
    (httpx.ReadTimeout("slow"), "took too long to answer"),
    (httpx.RemoteProtocolError("cut"), "broke off before it answered"),
    (httpx.Response(200, text="<html>a router login page</html>"), "not with Panopta's data"),
    (httpx.Response(502, text="<html>Bad gateway</html>"), "Globe API 502: <html>Bad gateway"),
    (httpx.Response(503, content=b""), "Globe API 503: Service Unavailable"),
    (httpx.Response(422, json={"detail": [{"loc": ["body", "label"], "msg": "String should have at most 80 characters", "input": "x" * 5000}]}),
     "Globe API 422: label: String should have at most 80 characters"),
    (httpx.Response(409, json=["not", "an", "object"]), "Globe API 409"),
    (httpx.Response(410, json={"detail": {"odd": "shape"}}), "Globe API 410: {'odd': 'shape'}"),
    (httpx.Response(404, json={"detail": "y" * 5000}), "Globe API 404: yyy"),
])
async def test_every_way_panopta_can_answer_badly_reads_well(response, said):
    with globe_answers(response):
        async with Client(mcp.server) as client:
            for tool, arguments in (("provider_status", {}), ("add_annotation", {"lat": 1, "lon": 2, "label": "Pin"}), ("get_weather", {"lat": 1, "lon": 2})):
                answer = await client.call_tool(tool, arguments)
                text = answer.content[0].text
                assert answer.is_error and said in text and len(text) < 800 and not unexplained(text), text


async def test_a_bug_in_a_tool_is_named_and_logged_not_hidden(monkeypatch, caplog):
    async def broken(*_args, **_kwargs):
        return {"features": [{"geometry": {"type": "Point", "coordinates": [1, 2]}, "properties": None}]}

    monkeypatch.setattr(mcp, "call", broken)
    monkeypatch.setattr(mcp, "summarize", lambda feature: feature["missing"])
    async with Client(mcp.server) as client:
        answer = await client.call_tool("get_layer_features", {"layer_id": "flights"})
    text = answer.content[0].text
    assert answer.is_error and "get_layer_features failed inside Panopta's MCP server (KeyError)" in text and "bug" in text
    assert "MCP tool get_layer_features failed" in caplog.text


# --- When upstream sources fail ------------------------------------------------------------------------------------

AT = {"lat": 51.5, "lon": -0.12}
AREA_TOOLS = [("get_earthquakes", {}), ("get_earthquakes", AT), ("get_active_fires", AT), ("aircraft_in_area", AT), ("vessels_in_area", AT),
              ("get_alerts", AT), ("get_cyclones", {}), ("find_cctv_cameras", AT), ("get_traffic_flow", AT), ("get_weather", AT), ("get_news", AT),
              ("situation_brief", AT), ("military_awareness", AT), ("satellites_overhead", AT), ("query_layer", {"layer": "earthquakes"}),
              ("query_layer", {"layer": "flights", **AT, "radius_km": 100}), ("describe_layer", {"layer": "earthquakes"}), ("get_recent_launches", {}),
              ("find_radio_stations", {"query": "jazz"}), ("get_layer_features", {"layer_id": "earthquakes"}), ("get_bike_share", AT),
              ("find_submarine_cables", {}), ("get_gnss_integrity", AT), ("get_transit_vehicles", AT), ("get_fire_perimeters", {}),
              ("next_satellite_pass", AT), ("get_regional_brief", AT)]


def zero_called_complete(value, path="answer"):
    """Places in an answer that report none found with complete coverage."""
    found = []
    if isinstance(value, dict):
        total = value.get("total", value.get("matched"))
        if total == 0 and isinstance(value.get("coverage"), dict) and value["coverage"].get("complete"):
            found.append(path)
        for key, inner in value.items():
            found += zero_called_complete(inner, f"{path}.{key}")
    return found


@pytest.mark.parametrize("failure", list(FAILURES))
async def test_a_failing_source_is_never_reported_as_none_found(monkeypatch, failure):
    with real_app(FAILURES[failure]) as url:
        point_at(monkeypatch, mcp, url)
        async with Client(mcp.server) as client:
            for tool, arguments in AREA_TOOLS:
                answer = await asyncio.wait_for(client.call_tool(tool, arguments), 90)
                if answer.is_error:
                    assert not unexplained(answer.content[0].text), (tool, answer.content[0].text)
                else:
                    assert zero_called_complete(answer.structured_content) == [], (tool, answer.structured_content)


# --- Many calls at once, and calls given up halfway -----------------------------------------------------------------

async def test_two_hundred_calls_at_once_on_one_session(api):
    async with Client(mcp.server) as client:
        asks = [("aircraft_in_area", {"place": "London"}), ("get_weather", {"place": "London"}), ("query_layer", {"layer": "flights", "place": "France"}),
                ("get_aircraft_info", {"address": "zz"}), ("show_in_panopta", {"lat": 1, "lon": 2})] * 40
        answers = await asyncio.gather(*(client.call_tool(tool, arguments) for tool, arguments in asks))
        for (tool, _), answer in zip(asks, answers):
            assert answer.is_error == (tool == "get_aircraft_info"), (tool, answer.content[0].text[:200])
        assert len({answer.structured_content["url"] for answer in answers[4::5]}) == 1


async def test_twenty_sessions_at_once(api):
    async def session(number):
        async with Client(mcp.server) as client:
            answer = await client.call_tool("situation_brief", {"place": "London", "radius_km": 100 + number})
            return answer.structured_content["radius_km"]
    assert await asyncio.gather(*(session(number) for number in range(20))) == [100 + number for number in range(20)]


async def test_a_call_given_up_halfway_leaves_the_session_working(monkeypatch, api):
    started = asyncio.Event()

    async def slow(*_args, **_kwargs):
        started.set()
        await asyncio.sleep(30)

    async with Client(mcp.server) as client:
        with monkeypatch.context() as patch:
            patch.setattr(mcp, "call", slow)
            with anyio.move_on_after(0.3):
                await client.call_tool("provider_status", {})
        assert started.is_set()
        answer = await client.call_tool("show_in_panopta", {"lat": 1, "lon": 2})
        assert not answer.is_error and (await client.list_tools()).tools


async def test_large_answers_are_bounded(api, monkeypatch):
    many = [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [0, 0]}, "properties": {"title": f"{n}", "blob": "z" * 200}} for n in range(20_000)]

    async def huge(method, path, **_kwargs):
        if path.endswith("/track"):
            return {"hex": "abc123", "path": [[n, n] for n in range(100_000)]}
        return {"features": many}

    monkeypatch.setattr(mcp, "call", huge)
    async with Client(mcp.server) as client:
        rows = (await client.call_tool("get_layer_features", {"layer_id": "flights", "limit": 10**9})).structured_content
        assert rows["total"] == 20_000 and len(rows["features"]) == 500
        track = (await client.call_tool("get_aircraft_track", {"address": "ABC123"})).structured_content
        assert len(track["points"]) <= 201
        launches = (await client.call_tool("get_recent_launches", {"limit": 10**9})).structured_content
        assert len(launches["launches"]) == 60


async def test_every_tool_answers_with_structured_content(api):
    """A client that reads structuredContent gets an object from every tool, not only from some."""
    async with Client(mcp.server) as client:
        tools = [tool for tool in (await client.list_tools()).tools if tool.name != "see_globe"]  # it answers with a picture
        assert all(tool.output_schema and tool.output_schema.get("type") == "object" for tool in tools), [t.name for t in tools if not t.output_schema]
        for tool in ("get_weather", "find_cctv_cameras", "get_alerts", "get_aircraft_track"):
            arguments = {"address": "abc123"} if tool == "get_aircraft_track" else {"place": "London"}
            answer = await client.call_tool(tool, arguments)
            assert not answer.is_error and isinstance(answer.structured_content, dict), tool


# --- A broken answer is a failure, never "none here" ---------------------------------------------------------------
# Found by test_a_failing_source_is_never_reported_as_none_found: these sources turned an error page or an empty
# document into an empty map, so the MCP tools said "0 found" with complete coverage.

async def test_firms_without_its_table_is_a_failure(feed):
    from feedkit import answer, run

    from app.services.feeds import world
    from app.services.feeds.http import FeedError

    for broken in ("<!doctype html><html>maintenance</html>", "", "{}"):
        with pytest.raises(FeedError, match="without its fire table"):
            await run(world.active_fires, feed, routes=[("GET", r"firms\.modaps", answer(broken))])
    header = "latitude,longitude,brightness,scan,track,acq_date,acq_time,satellite,confidence,version,bright_t31,frp,daynight\n"
    (features, _), _ = await run(world.active_fires, feed, routes=[("GET", r"firms\.modaps", answer(header))])
    assert features == []  # the real table with no rows: that is no fires


async def test_overpass_without_its_elements_is_a_failure(feed, monkeypatch):
    from app.services.feeds import world
    from app.services.feeds.http import FeedError

    monkeypatch.setattr(world, "OVERPASS", ["https://a.example/api"])
    with respx.mock() as router:
        router.post("https://a.example/api").mock(return_value=httpx.Response(200, json={}))
        with pytest.raises(FeedError, match="busy"):
            await world.overpass(feed, "[out:json];node(1);out;")
        router.post("https://a.example/api").mock(return_value=httpx.Response(200, json={"elements": []}))
        assert await world.overpass(feed, "[out:json];node(1);out;") == {"elements": []}


async def test_submarine_cables_without_their_map_are_a_failure(feed):
    from feedkit import answer, run

    from app.services.feeds import world
    from app.services.feeds.http import FeedError

    with pytest.raises(FeedError, match="without its cables"):
        await run(world.submarine_cables, feed, routes=[("GET", r"submarinecablemap", answer({}))])


def test_a_partial_snapshot_is_never_complete_coverage():
    from datetime import UTC, datetime

    from app.models.layers import LayerSnapshot
    from app.models.workspace import DataQuery
    from app.services import workspace
    from app.services.feeds.catalog import LAYERS

    query = DataQuery(lat=51.5, lon=-0.12, radius_km=5)
    whole = LayerSnapshot(features=[], fetched_at=datetime.now(UTC), note="Sources: Alpha.")
    assert workspace.coverage(LAYERS["transit"], whole, None, query)["complete"]
    for partial in (whole.model_copy(update={"partial": True, "note": "No registered vehicle-position feed near this view."}),
                    whole.model_copy(update={"partial": True, "retry_after": 20})):
        found = workspace.coverage(LAYERS["transit"], partial, None, query)
        assert not found["complete"] and found["reason"].startswith("Only part of this source answered"), found
