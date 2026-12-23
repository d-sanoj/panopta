"""The MCP server (app/mcp_server.py): its HTTP helper, the geometry helpers, and every tool against a fake
globe API, so an agent's questions are answered nearest first, filtered and grouped as the tools promise."""

import asyncio
from pathlib import Path
from datetime import UTC, datetime
import json
import math

import anyio
import httpx
from mcp import Client
from pydantic_core import to_json
import pytest
import respx

from app import mcp_server as mcp
from app.controllers.layers import _info
from app.models.layers import Feature, LayerSnapshot
from app.services import capabilities
from app.services.feeds.http import FeedError
from app.services.selections import ResultSets


def feature(lon, lat, title, geometry="Point", **props):
    coords = {"Point": [lon, lat], "LineString": [[lon, lat], [lon + 1, lat]], "Polygon": [[[lon, lat], [lon + 1, lat], [lon, lat + 1], [lon, lat]]]}[geometry]
    return {"type": "Feature", "geometry": {"type": geometry, "coordinates": coords}, "properties": {"title": title, "subtitle": "sub", **props}}


LONDON = (51.5072, -0.1276)
LAYER_DATA = {
    "flights": [feature(-0.13, 51.51, "BAW1", Type="A320"), feature(-0.5, 51.47, "EZY2", Type="A320"), feature(2.35, 48.85, "AFR3", Type="B777")],
    "military-flights": [feature(-0.2, 51.6, "RRR1", Type="A400M")],
    "baltic-ais": [feature(-0.1, 51.5, "Thames Cargo", MMSI="235000001", **{"Ship type": "Cargo"})],
    "norway-ships": [feature(-0.12, 51.52, "Coast Guard 7", MMSI="257000002", **{"Ship type": "Law enforcement"})],
    "wa-ferries": [],
    "sat-stations": [feature(-0.1, 51.5, "ISS (ZARYA)", **{"NORAD ID": "25544", "Altitude (km)": 420}),
                     feature(100, -40, "TIANGONG", **{"NORAD ID": "48274", "Altitude (km)": 390})],
    "earthquakes": [feature(-0.3, 51.4, "M3 Kent", Magnitude=3.0), feature(140, 35, "M6 Japan", Magnitude=6.1), feature(0, 51, "M1", Magnitude=1.0)],
    "active-fires": [feature(-0.2, 51.5, "Small", **{"Fire radiative power (MW)": 2}), feature(-0.25, 51.5, "Big", **{"Fire radiative power (MW)": 90})],
    "weather": [feature(-0.13, 51.5, "Cloudy 9 °C")], "metar": [feature(-0.45, 51.47, "EGLL")],
    "air-quality": [feature(-0.13, 51.5, "AQI 30")], "air-sensors": [feature(-0.12, 51.5, "Sensor 1")],
    "gfs-wind": [feature(-0.13, 51.5, "GFS 12 kt")], "ecmwf-wind": [feature(-0.13, 51.5, "IFS 11 kt")],
    "alpr": [feature(-0.13, 51.5, "Reader")], "bikeshare": [feature(-0.128, 51.508, "Dock", Bikes=4)],
    "transit": [feature(-0.13, 51.51, "Bus 12", Route="12"), feature(-0.131, 51.51, "Bus 88", Route="88")],
    "finland-traffic": [], "california-traffic": [], "london-roadworks": [feature(-0.13, 51.5, "Roadworks", "LineString")],
    "autobahn": [], "airport-delays": [feature(-0.45, 51.47, "LHR delays")],
    "cyclones": [feature(-60, 20, "Hurricane Test")], "jtwc": [], "cyclone-forecasts": [],
    "fire-perimeters": [feature(-120, 38, "Small fire", "Polygon", **{"Incident acreage": 10}), feature(-121, 39, "Big fire", "Polygon", **{"Incident acreage": 9000})],
    "launches": [feature(-80.6, 28.5, f"Launch {i}") for i in range(5)],
    "submarine-cables": [feature(-5, 50, "Atlantic Crossing", "LineString"), feature(100, 1, "SEA-ME-WE")],
    "datacenters": [feature(-0.01, 51.5, "Docklands DC")], "dams": [], "power-plants": [],
    "installations": [feature(-0.6, 51.3, "RAF Base")],
    "gnss-interference": [feature(1, 52, "Low cell", Level="Low"), feature(2, 52, "High cell", Level="High")],
    "nws-alerts": [], "europe-warnings": [feature(-0.1, 51.5, "Wind warning")], "canada-alerts": [], "gdacs": [], "uk-floods": [feature(-0.3, 51.45, "Flood alert")],
    "germany-warnings": [], "tsunami": [], "volcano-alerts": [],
    "google-news": [feature(-0.13, 51.5, "Local headline")], "gdelt": [feature(-0.1, 51.5, "Mapped story")],
    "wikipedia": [feature(-0.1276, 51.5072, "London")],
    "radio": [feature(-0.13, 51.5, "Jazz FM", Tags="jazz"), feature(13.4, 52.5, "Radio Berlin", Tags="jazz german")],
    "london-cameras": [feature(-0.129, 51.507, "Camera A")], "volcano-cameras": [feature(-0.4, 51.4, "Far camera")],
}


PLACES = {"London": LONDON, "Paris": (48.8566, 2.3522)}
DOWN = set()  # layers whose source does not answer


async def run_capability(name, body):
    """The app's own capability code over the fake layers, so these tools are tested against what really answers them."""
    async def read(layer_id, lat, lon, day=None):
        if layer_id in DOWN:
            raise FeedError(f"{layer_id} did not answer.")
        rows = [Feature(**row) for row in LAYER_DATA.get(layer_id, [])]
        return LayerSnapshot(features=rows, fetched_at=datetime.now(UTC), note=f"{layer_id} note")

    async def find_place(text):
        at = PLACES.get(text)
        return [Feature(**feature(at[1], at[0], text))] if at else []

    context = capabilities.Context(None, read, _info, ResultSets(), find_place)
    try:
        return json.loads(to_json(await capabilities.REGISTRY.call(name, body, context, "mcp")))
    except capabilities.CapabilityError as error:
        raise mcp.Problem(f"Globe API {capabilities.CODES[error.code]}: {error}") from error


@pytest.fixture
def api(monkeypatch):
    return fake_globe(monkeypatch)


def fake_globe(monkeypatch):
    """Answer the MCP server's calls to the globe API from LAYER_DATA, through the app's own capabilities. Returns the calls made."""
    calls = []
    DOWN.clear()

    async def call(method, path, **kwargs):
        calls.append((method, path, kwargs.get("params"), kwargs.get("json")))
        if path == "/layers":
            return [{"id": "flights", "name": "Flights", "category": "Aviation", "coverage": "Global", "local": True, "mode": "data"},
                    {"id": "london-cameras", "name": "Traffic cameras", "category": "Cameras", "coverage": "UK", "local": False, "mode": "data"},
                    {"id": "volcano-cameras", "name": "Volcano cameras", "category": "Cameras", "coverage": "World", "local": False, "mode": "data"},
                    {"id": "osm-tiles", "name": "Tiles", "category": "Base", "coverage": "World", "local": False, "mode": "tiles"}]
        if path.startswith("/capabilities/"):
            return await run_capability(path.split("/")[2], kwargs["json"])
        if path.startswith("/layers/"):
            layer_id = path.split("/")[2]
            if layer_id == "broken":
                raise ValueError("Globe API 502: down")
            return {"features": LAYER_DATA.get(layer_id, []), "note": f"{layer_id} note", "fetched_at": "now"}
        if path == "/places":
            return [{"geometry": None}, feature(LONDON[1], LONDON[0], kwargs["params"]["q"])]
        if path == "/status":
            return {"counts": {"ok": 2}, "layers": [{"id": "a", "state": "ok"}, {"id": "b", "state": "error"}]}
        if path.startswith("/satellites/"):
            return {"passes": [{"rise": "t"}]}
        if path.startswith("/aircraft/") and path.endswith("/track"):
            return {"hex": "abc123", "path": [[i, i] for i in range(1000)]}
        if path == "/osm-places":
            return {"features": [feature(-0.13, 51.5, "Cafe")]}
        if path.startswith("/routes/"):
            return {"geometry": {"type": "LineString", "coordinates": [[i, i] for i in range(500)]}, "steps": list(range(100)), "km": 3}
        if path == "/imagery/latest":
            return {"results": []}
        return {"ok": True, "path": path}

    monkeypatch.setattr(mcp, "call", call)
    return calls


# --- the HTTP helper ---------------------------------------------------------------------------

async def test_call_reads_json_and_explains_errors(monkeypatch):
    monkeypatch.setattr(mcp, "TOKEN", "board-token")
    with respx.mock(assert_all_called=False) as router:
        ok = router.get(f"{mcp.API}/status").mock(return_value=httpx.Response(200, json={"counts": {}}))
        router.get(f"{mcp.API}/layers/x/features").mock(return_value=httpx.Response(502, json={"detail": "USGS is down."}))
        router.get(f"{mcp.API}/places").mock(return_value=httpx.Response(500, text="<html>Internal error</html>"))
        assert await mcp.call("GET", "/status") == {"counts": {}}
        assert ok.calls[0].request.headers["X-Annotations-Token"] == "board-token"
        with pytest.raises(ValueError, match="Globe API 502: USGS is down."):
            await mcp.call("GET", "/layers/x/features")
        with pytest.raises(ValueError, match="Globe API 500: <html>Internal error"):
            await mcp.call("GET", "/places")


async def test_every_tool_is_registered():
    names = {tool.name for tool in await mcp.server.list_tools()}
    assert {"list_layers", "situation_brief", "show_in_panopta", "military_awareness"} <= names and len(names) >= 45


# --- helpers -----------------------------------------------------------------------------------

def test_summarize_and_anchor():
    summary = mcp.summarize(feature(1, 2, "A", photo="https://x/p.jpg", Empty="", Speed=3))
    assert summary == {"title": "A", "subtitle": "sub", "geometry": "Point", "lon": 1, "lat": 2, "details": {"Speed": 3}}
    assert mcp.anchor(feature(1, 2, "L", "LineString")) == (1, 2) and mcp.anchor(feature(5, 6, "P", "Polygon")) == (5, 6)
    assert mcp.anchor({"geometry": None}) is None and mcp.anchor({"geometry": {"coordinates": ["a", "b"]}}) is None


def test_distance_elevation_and_numbers():
    assert mcp.distance_km(51.5072, -0.1276, 48.8566, 2.3522) == pytest.approx(344, abs=2)
    assert mcp.elevation_deg(0, 0, 0, 0, 400) == pytest.approx(90)
    assert mcp.elevation_deg(0, 0, 0, 30, 400) < 0  # 3300 km away at 400 km up: below the horizon
    assert mcp.number("3.5") == 3.5 and mcp.number("nan") is None and mcp.number(None) is None and mcp.number(math.inf) is None
    assert mcp.clamp(500, 1, 200) == 200 and mcp.clamp(-3, 1, 200) == 1


def test_nearest_grouped_and_view_link():
    rows = mcp.nearest(LAYER_DATA["flights"], *LONDON, 50)
    assert [r["title"] for r in rows] == ["BAW1", "EZY2"] and rows[0]["distance_km"] < rows[1]["distance_km"]
    assert len(mcp.nearest(LAYER_DATA["flights"], *LONDON, 50, limit=1)) == 1
    assert mcp.grouped(rows + [{"details": {}}], "Type") == {"A320": 2, "unknown": 1}
    assert mcp.view_link(51.5, -0.12, 8, ["flights", "metar"]) == f"{mcp.GLOBE_URL}/?c=51.5000,-0.1200,8,0,0&layers=flights,metar"


async def test_where(api):
    assert await mcp.where(None, 10, 20) == (10, 20, "10.000, 20.000")
    with pytest.raises(ValueError, match="within"):
        await mcp.where(None, 95, 0)
    with pytest.raises(ValueError, match="Give a place"):
        await mcp.where("  ", None, None)
    with pytest.raises(ValueError, match="No place called Nowhere"):
        await mcp.where("Nowhere", None, None)
    assert (await mcp.where("Texas", None, None))[2] == "the middle of Texas, United States of America"
    assert await mcp.where("Paris", None, None) == (48.8566, 2.3522, "Paris")


async def test_a_source_that_is_down_is_never_an_empty_answer(api):
    with pytest.raises(ValueError, match="Globe API 502: down"):
        await mcp.layer("broken")
    DOWN.update({"earthquakes", "norway-ships"})
    with pytest.raises(ValueError, match="earthquakes did not answer. This is not a count of zero"):
        await mcp.get_earthquakes()
    DOWN.add("uk-floods")
    alerts = await mcp.get_alerts("London")
    assert alerts["total"] == 1 and "uk-floods" in alerts["unavailable"] and not alerts["coverage"]["complete"]
    ships = await mcp.vessels_in_area("London")
    assert not ships["coverage"]["complete"] and "Norway" in ships["coverage"]["reason"]
    await mcp.layer("flights", 51.50721, -0.12764)
    assert api[-1][2] == {"lat": 51.5072, "lon": -0.1276}


# --- direct tools ------------------------------------------------------------------------------

async def test_layer_tools(api):
    rows = await mcp.list_layers()
    assert [r["id"] for r in rows] == ["flights", "london-cameras", "volcano-cameras"] and rows[0]["needs_location"]
    assert [r["id"] for r in await mcp.list_layers("camera")] == ["london-cameras", "volcano-cameras"]
    snapshot = await mcp.get_layer_features("flights", 51.5, -0.1, limit=2)
    assert snapshot["total"] == 3 and len(snapshot["features"]) == 2 and api[-1][2] == {"lat": 51.5, "lon": -0.1}
    assert len((await mcp.get_layer_features("flights", limit=0))["features"]) == 1
    assert (await mcp.search_places("London"))[1]["title"] == "London"
    assert await mcp.provider_status() == {"counts": {"ok": 2}, "problems": [{"id": "b", "state": "error"}]}


async def test_annotation_tools(api):
    await mcp.add_annotation(1, 2, "Pin")
    assert api[-1][:2] == ("POST", "/annotations") and api[-1][3]["author"] == "mcp" and api[-1][3]["label"] == "Pin"
    await mcp.add_drawing("area", [[0, 0], [2, 0], [1, 3]], "Zone")
    body = api[-1][3]
    assert body["kind"] == "area" and body["lon"] == 1 and body["lat"] == 1
    await mcp.remove_annotation(7)
    await mcp.clear_annotations()
    assert [c[:2] for c in api[-2:]] == [("DELETE", "/annotations/7"), ("DELETE", "/annotations")]


async def test_aircraft_tools(api):
    with pytest.raises(ValueError, match="6-digit"):
        await mcp.get_aircraft_track("xyz")
    with pytest.raises(ValueError, match="6-digit"):
        await mcp.get_aircraft_info("12345")
    track = await mcp.get_aircraft_track(" ABC123 ")
    assert track["hex"] == "abc123" and len(track["points"]) == 200 and api[-1][1] == "/aircraft/abc123/track"
    await mcp.get_aircraft_info("ABC123")
    assert api[-1][1] == "/aircraft/abc123"
    await mcp.flight_route("UAL1")
    await mcp.satellite_passes(25544, 1, 2)
    assert api[-1][2] == {"lat": 1, "lon": 2}
    found = await mcp.find_aircraft("BAW1")
    assert found["query"] == "BAW1"


async def test_aircraft_in_area(api):
    result = await mcp.aircraft_in_area("London", radius_km=50, group_by="Type", limit=1)
    assert result["total"] == 2 and [a["title"] for a in result["aircraft"]] == ["BAW1"] and result["counts"] == {"A320": 2}
    assert "layers=flights" in result["view"]
    military = await mcp.aircraft_in_area(lat=51.5, lon=-0.1, military=True, radius_km=9999)
    assert military["radius_km"] == 2000 and military["aircraft"][0]["title"] == "RRR1" and "military-flights" in military["view"]
    assumed = await mcp.aircraft_in_area("London")
    assert assumed["radius_km"] == 50 and assumed["distance_assumed"]
    # A country is its border: Paris is in France, and so is nothing else here, however near the middle of it.
    france = await mcp.aircraft_in_area("France")
    assert [a["title"] for a in france["aircraft"]] == ["AFR3"] and france["radius_km"] is None and france["area"] == "France"


async def test_vessel_tools(api):
    result = await mcp.vessels_in_area("London", ship_type="cargo", group_by="Ship type")
    assert [v["title"] for v in result["vessels"]] == ["Thames Cargo"] and result["counts"] == {"Cargo": 1}
    assert [v["title"] for v in (await mcp.find_vessel("257000002"))["vessels"]] == ["Coast Guard 7"]
    assert [v["title"] for v in (await mcp.find_vessel("thames"))["vessels"]] == ["Thames Cargo"]
    await mcp.get_vessel_track(" 235000001 ")
    assert api[-1][1] == "/vessels/235000001/track"


async def test_satellite_tools(api):
    iss = await mcp.next_satellite_pass("London")
    assert iss["norad"] == 25544 and iss["passes"]
    assert (await mcp.next_satellite_pass(lat=0, lon=0, satellite="Tiangong"))["norad"] == 48274
    with pytest.raises(ValueError, match="No satellite named"):
        await mcp.next_satellite_pass(lat=0, lon=0, satellite="Sputnik 1")
    assert (await mcp.next_satellite_pass(lat=0, lon=0, norad=1))["norad"] == 1
    overhead = await mcp.satellites_overhead("London")
    assert [s["title"] for s in overhead["satellites"]] == ["ISS (ZARYA)"] and overhead["satellites"][0]["elevation_deg"] > 80
    with pytest.raises(ValueError, match="group must be one of"):
        await mcp.satellites_overhead("London", group="spy")


async def test_hazard_tools(api):
    worldwide = await mcp.get_earthquakes()
    assert worldwide["area"] == "worldwide" and [q["title"] for q in worldwide["earthquakes"]] == ["M6 Japan", "M3 Kent"]
    assert [q["title"] for q in (await mcp.get_earthquakes("London", radius_km=100))["earthquakes"]] == ["M3 Kent"]
    assert [f["title"] for f in (await mcp.get_active_fires("London"))["fires"]] == ["Big", "Small"]
    cyclones = await mcp.get_cyclones()
    assert cyclones["area"] == "worldwide" and cyclones["total"] == 1
    assert (await mcp.get_cyclones("London", radius_km=100))["total"] == 0
    perimeters = await mcp.get_fire_perimeters()
    assert [p["title"] for p in perimeters["perimeters"]] == ["Big fire", "Small fire"] and perimeters["area"] == "United States"
    assert (await mcp.get_fire_perimeters("London"))["total"] == 0
    gnss = await mcp.get_gnss_integrity("London")
    assert [c["title"] for c in gnss["cells"]] == ["High cell", "Low cell"]
    alerts = await mcp.get_alerts("London")
    assert {a["source"] for a in alerts["alerts"]} == {"europe-warnings", "uk-floods"} and alerts["alerts"][0]["title"] == "Wind warning"


async def test_weather_tools(api):
    weather = await mcp.get_weather("London")
    assert weather["model"][0]["title"] == "Cloudy 9 °C" and weather["nearest_metar"][0]["title"] == "EGLL"
    air = await mcp.get_air_quality("London")
    assert air["model"][0]["title"] == "AQI 30" and air["sensors"][0]["title"] == "Sensor 1"
    assert (await mcp.get_wind("London"))["model"] == "gfs-wind"
    assert (await mcp.get_wind("London", model="IFS"))["wind"][0]["title"] == "IFS 11 kt"
    await mcp.get_flight_briefing(51, 0, 30000, track=90)
    assert api[-1][2] == {"lat": 51, "lon": 0, "altitude_ft": 30000, "track": 90}


async def test_place_and_route_tools(api):
    assert (await mcp.places_nearby("cafe", "London"))["places"][0]["title"] == "Cafe"
    with pytest.raises(ValueError, match="profile must be"):
        await mcp.plan_route("London", "Paris", "teleport")
    route = await mcp.plan_route("London", "Paris", "Walking")
    assert route["profile"] == "foot" and len(route["route"]["path"]) == 100 and len(route["route"]["steps"]) == 40
    assert api[-1][1] == "/routes/foot" and api[-1][2]["end_lat"] == 48.8566
    imagery = await mcp.get_recent_imagery("London", days=500)
    assert imagery["place"] == "London" and api[-1][2]["days"] == 120
    shown = await mcp.show_in_panopta("London", zoom=40, layers=["flights"])
    assert shown["url"].endswith("&layers=flights") and ",19,0,0" in shown["url"]


async def test_camera_and_city_tools(api):
    cameras = await mcp.find_cctv_cameras("London", radius_km=5)
    assert [c["title"] for c in cameras["cameras"]] == ["Camera A"]
    assert (await mcp.find_alpr_cameras("London"))["total"] == 1
    assert (await mcp.get_bike_share("London"))["stations"][0]["details"]["Bikes"] == 4
    assert [v["title"] for v in (await mcp.get_transit_vehicles("London", route="88"))["vehicles"]] == ["Bus 88"]
    traffic = await mcp.get_traffic_flow("London")
    assert [(t["source"], t["title"]) for t in traffic["items"]] == [("london-roadworks", "Roadworks"), ("airport-delays", "LHR delays")]


async def test_radio_launches_cables_infrastructure(api):
    assert [s["title"] for s in (await mcp.find_radio_stations("jazz german"))["stations"]] == ["Radio Berlin"]
    assert [s["title"] for s in (await mcp.find_radio_stations("jazz", "London"))["stations"]] == ["Jazz FM"]
    assert len((await mcp.get_recent_launches(limit=2))["launches"]) == 2
    assert [c["title"] for c in (await mcp.find_submarine_cables(name="atlantic"))["cables"]] == ["Atlantic Crossing"]
    assert (await mcp.find_submarine_cables(place="London", radius_km=500))["total"] == 1
    assert (await mcp.find_infrastructure("Datacenter", "London"))["sites"][0]["title"] == "Docklands DC"
    assert (await mcp.find_infrastructure("power plants", "London"))["kind"] == "power-plants"
    with pytest.raises(ValueError, match="kind must be"):
        await mcp.find_infrastructure("airports", "London")


async def test_briefs(api):
    regional = await mcp.get_regional_brief("London")
    assert regional["about"][0]["title"] == "London" and regional["headlines"][0]["title"] == "Local headline"
    news = await mcp.get_news("London")
    assert news["mapped"][0]["title"] == "Mapped story"
    brief = await mcp.situation_brief("London", radius_km=5000)
    assert brief["radius_km"] == 1000 and brief["aircraft"]["counts"] == {"A320": 2, "B777": 1} and brief["fires"]["total"] == 2
    military = await mcp.military_awareness("London")
    assert [s["title"] for s in military["ships"]["vessels"]] == ["Coast Guard 7"]
    assert military["aircraft"]["aircraft"][0]["title"] == "RRR1" and military["installations"]["total"] == 1


async def test_briefs_survive_a_failing_section(api, monkeypatch):
    async def broken(**_kwargs):
        raise ValueError("Globe API 502: METAR is down")

    monkeypatch.setattr(mcp, "get_weather", broken)
    brief = await mcp.situation_brief(lat=51.5, lon=-0.12)
    assert brief["weather"] == "Globe API 502: METAR is down" and brief["earthquakes"]["total"] == 1


async def test_query_workflow_and_followups_through_a_real_client(api):
    async with Client(mcp.server) as client:
        tools = {tool.name: tool for tool in (await client.list_tools()).tools}
        assert all(tool.input_schema["additionalProperties"] is False for tool in tools.values())
        assert tools["query_layer"].annotations.read_only_hint and not tools["control_globe"].annotations.read_only_hint
        answer = await client.call_tool("query_layer", {"layer": "planes", "place": "United Kingdom", "criteria": {"group_by": "Type"}})
        assert answer.structured_content["matched"] == 2 and answer.structured_content["groups"] == {"A320": 2}
        wrong = await client.call_tool("query_layer", {"layer": "flights", "region_name": "Texas"})
        assert wrong.is_error and "region_name" in wrong.content[0].text
        unknown = await client.call_tool("query_layer", {"layer": "flights", "criteria": {"sort": "warp_speed"}})
        assert unknown.is_error and "Unknown field warp_speed" in unknown.content[0].text
        picture = await client.call_tool("query_layer", {"layer": "world-radar"})
        assert picture.is_error and "picture without rows" in picture.content[0].text
        expired = await client.call_tool("query_layer", {"within": "gone"})
        assert expired.is_error and "expired" in expired.content[0].text
        both = await client.call_tool("run_workflow", {"workflow": "compare_areas", "arguments": {"layer": "flights", "places": ["France", "United Kingdom"]}})
        assert both.structured_content["summary"] == "France: 1; United Kingdom: 2" and both.structured_content["status"] == "done"


async def test_scoped_tools(monkeypatch):
    key = "a" * 32

    async def call(method, path, **kwargs):
        if path == "/capabilities/locate_place":
            return {"kind": "near", "name": "Dallas", "lat": 32.78, "lon": -96.8}
        if method == "GET":
            assert path == "/selections/" + key
            return {"items": [1, 2, 3]}
        assert path == "/layers/flights/selections"
        return {"selection_id": key, **kwargs["json"]}

    monkeypatch.setattr(mcp, "call", call)
    result = await mcp.select_region("flights", "Texas")
    assert result["region"] == "Texas" and "radius_km" not in result and "limit" not in result
    assert result["view"].endswith("#selection=" + key)
    assert (await mcp.read_selection(key, 1, 1))["items"] == [2]
    result = await mcp.select_radius("flights", "Dallas", 150, mcp.Criteria(sort="ground_speed_kt", limit=5))
    assert result["radius_km"] == 150 and result["limit"] == 5 and result["lat"] == 32.78


async def test_parts_of_a_tool_run_together_and_a_cancelled_call_stops_them():
    # asyncio.gather let a client's cancellation end the whole connection (scripts/mcp_check.py cancels a real call).
    stopped = []

    async def part(value, wait=0.0):
        try:
            await asyncio.sleep(wait)
        except asyncio.CancelledError:
            stopped.append(value)
            raise
        if value == "bad":
            raise ValueError("no answer")
        return value

    assert await mcp.together(part("a", 0.01), part("b")) == ["a", "b"]
    mixed = await mcp.together(part("a"), part("bad"), return_exceptions=True)
    assert mixed[0] == "a" and isinstance(mixed[1], ValueError)
    with pytest.raises(ValueError, match="no answer"):
        await mcp.together(part("a"), part("bad"))
    with anyio.move_on_after(0.02) as scope:
        await mcp.together(part("x", 5), part("y", 5))
    assert scope.cancelled_caught and sorted(stopped) == ["x", "y"]
    assert "asyncio.gather(" not in Path(mcp.__file__).read_text(encoding="utf-8")
