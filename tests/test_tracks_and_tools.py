"""Vessel trails recorded from AIS snapshots, and the MCP server's area helpers."""

import pytest

from app import mcp_server
from app.services import tracks


def ship(mmsi, lon, lat, name="TEST SHIP"):
    return {"geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": {"title": name, "MMSI": mmsi, "Speed (kt)": 12.0, "Course (°)": 90.0}}


@pytest.fixture(autouse=True)
def fresh_trails():
    tracks._trails.clear()
    tracks._names.clear()
    yield
    tracks._trails.clear()
    tracks._names.clear()


def test_trail_records_moves_and_skips_repeats():
    tracks.record("baltic-ais", [ship(1, 20.0, 60.0)], now=1000)
    tracks.record("baltic-ais", [ship(1, 20.0, 60.0)], now=1060)  # the same report again
    tracks.record("baltic-ais", [ship(1, 20.1, 60.0)], now=1120)
    trail = tracks.track("1", now=1200)
    assert [point["lon"] for point in trail["points"]] == [20.0, 20.1]
    assert trail["name"] == "TEST SHIP"


def test_trail_ignores_other_layers_and_forgets_old_ships():
    tracks.record("earthquakes", [ship(2, 0, 0)], now=1000)
    assert tracks.track("2", now=1000) is None
    tracks.record("norway-ships", [ship(3, 5, 60)], now=1000)
    assert tracks.track("3", now=1000 + tracks.KEEP_SECONDS + 1) is None


def test_trail_caps_ships():
    for index in range(tracks.MAX_SHIPS + 5):
        tracks.record("baltic-ais", [ship(index, 0, 0)], now=1000)
    assert len(tracks._trails) == tracks.MAX_SHIPS
    assert tracks.track("0", now=1000) is None  # the oldest went first


def test_distance_and_nearest():
    assert mcp_server.distance_km(0, 0, 0, 1) == pytest.approx(111.2, abs=0.2)
    features = [ship(1, 0.5, 0), ship(2, 0.1, 0), ship(3, 5, 0)]
    rows = mcp_server.nearest(features, 0, 0, 100)
    assert [row["details"]["MMSI"] for row in rows] == [2, 1]


def test_anchor_reads_lines_and_areas():
    line = {"geometry": {"type": "LineString", "coordinates": [[1, 2], [3, 4]]}}
    area = {"geometry": {"type": "MultiPolygon", "coordinates": [[[[5, 6], [7, 8], [5, 6]]]]}}
    assert mcp_server.anchor(line) == (1, 2)
    assert mcp_server.anchor(area) == (5, 6)
    assert mcp_server.anchor({"geometry": None}) is None


def test_elevation_overhead_and_below_horizon():
    assert mcp_server.elevation_deg(0, 0, 0, 0, 400) == pytest.approx(90, abs=0.01)
    assert mcp_server.elevation_deg(0, 0, 0, 60, 400) < 0


def test_view_link_shape():
    assert mcp_server.view_link(51.5, -0.12, 8, ["flights", "weather"]).endswith("/?c=51.5000,-0.1200,8,0,0&layers=flights,weather")


def test_server_offers_forty_tools():
    import asyncio
    tools = asyncio.run(mcp_server.server.list_tools())
    assert len(tools) >= 40
