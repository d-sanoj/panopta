from datetime import UTC, datetime

import pytest

from app.models.layers import LayerSnapshot
from app.models.workspace import DataQuery
from app.services import workspace
from app.services.feeds.geo import point, shape
from app.services.workspace import analyze
from feedkit import answer


def snapshot(rows):
    return LayerSnapshot(features=rows, fetched_at=datetime.now(UTC), stale=True)


def test_rank_after_radius_before_clipping():
    rows = [point(140, 35, "small", Magnitude=3)] * 5100
    rows += [point(140, 36, "target", Magnitude=5, _observation_id="test123", _private="hidden"),
             point(148, 44, "outside", Magnitude=8)]
    result = analyze(snapshot(rows), DataQuery(lat=35.68, lon=139.69, radius_km=500, sort="magnitude", measure="Magnitude", limit=1))
    assert result["matched"] == 5101 and result["examined"] == 5102 and result["stale"]
    assert result["stats"]["maximum"] == 5
    target, = result["items"]
    assert target["observation_id"] == "test123" and target["distance_km"] < 500 and "_private" not in target
    assert rows[-2].properties["_private"] == "hidden"


def test_join_dateline_time_and_groups():
    rows = [point(x, 4, "test", **{"Speed (kt)": i, "Seen": "2026-01-02T12:00:00Z", "Flag": "A"})
            for i, x in enumerate([178, 179, -179, 0])]
    rows.append(shape({"type": "LineString", "coordinates": [[1, 2], [3, 4]]}, "line"))
    result = analyze(snapshot(rows), DataQuery(centers=[(179, 4), (-179, 4)], radius_km=100, bbox=(177, 0, -177, 10),
                     time_field="seen", since="2026-01-02T11:00:00Z", filters=[{"field": "speed_kt", "op": ">=", "value": 1}],
                     sort="speed_kt", order="asc", group_by="flag", offset=1, limit=1))
    assert result["items"][0]["lon"] == -179 and result["groups"] == {"A": 2} and result["skipped_nonpoints"] == 1


@pytest.mark.parametrize("body", [{"radius_km": 1}, {"limit": 101}, {"centers": [[0, 0]] * 21},
                                  {"since": "2025-01-01T00:00:00Z"}, {"extra": "unrecognized"}, {"lat": 99, "lon": 0}])
def test_scope_validation(app_with, body):
    assert app_with().post("/api/v1/layers/flights/query", json=body).status_code == 422


def test_route_uses_existing_cache(app_with):
    data = {"features": [{"id": "us123", "properties": {"place": "example", "time": 1, "mag": 3.5},
                          "geometry": {"type": "Point", "coordinates": [20, 30, 2]}}]}
    client = app_with(("GET", r"earthquake.usgs.gov", answer(data)))
    url = "/api/v1/layers/earthquakes/"
    first = client.get(url + "features")
    assert first.status_code == 200, (first.text, list(client.calls))
    result = client.post(url + "query", json={"sort": "magnitude", "limit": 1})
    assert result.status_code == 200 and result.json()["items"][0]["observation_id"] == "us123"
    assert client.post(url + "query", json={"measure": "nonsense"}).status_code == 422
    assert len([c for c in client.calls if "2.5_week" in str(c.request.url)]) == 1


def test_projection_and_empty_result_preserve_metadata():
    data = snapshot([point(15, 60, "A", **{"NORAD ID": 2, "Size": 1, "Type": "Satellite"})])
    result = analyze(data, DataQuery(select=["size"]))
    assert result["items"] == [{"title": "A", "norad_id": 2, "size": 1, "lat": 60, "lon": 15}]
    result = analyze(data, DataQuery(filters=[{"field": "size", "op": ">", "value": 10}]))
    assert result["items"] == [] and result["fields"]["type"] == "Type" and result["matched"] == 0


def test_around_local_layer_uses_one_center(app_with):
    client = app_with(("GET", "open-meteo", answer({"current": {"temperature_2m": 15, "time": "2026-01-01T12:00"}})))
    response = client.post("/api/v1/layers/weather/query", json={"centers": [[3, 4], [5, 6]], "radius_km": 80})
    assert response.status_code == 200, response.text
    assert response.json()["source_center"] == {"lat": 4, "lon": 3}
    assert sum("open-meteo" in str(c.request.url) for c in client.calls) == 1


async def test_world_scope_and_units(feed):
    from app.services.workspace import boundary

    assert await boundary(feed, "World") is None
    data = snapshot([point(15, 60, "A", **{"Barometric altitude (ft)": 32000})])
    result = analyze(data, DataQuery(filters=[{"field": "altitude_ft", "op": ">", "value": 30000}]))
    assert result["matched"] == 1 and result["resolved_fields"]["altitude_ft"] == "barometric_altitude_ft"
    with pytest.raises(ValueError, match="Unknown field"):
        analyze(data, DataQuery(sort="altitude_m"))


def test_point_coordinates_are_available_for_filtering_and_projection():
    data = snapshot([point(10, 2, "A"), point(30, 5, "B")])
    result = analyze(data, DataQuery(select=["lat", "lon"], filters=[{"field": "lon", "op": ">", "value": 20}]))
    assert result["items"] == [{"title": "B", "lon": 30, "lat": 5}]


@pytest.mark.parametrize("speed", ["speed_knots", "ground_speed_knots", "speed", "ground_speed_kt"])
def test_fastest_in_radius_rank_valid_ground_speeds_only(speed):
    rows = [point(-96.8, 32.78, "missing"), point(-80, 32.78, "outside", **{"Ground speed (kt)": 999})]
    rows += [point(-96.8, 32.78, str(i), **{"Ground speed (kt)": i}) for i in range(5100)]
    result = analyze(snapshot(rows), DataQuery(lat=32.78, lon=-96.8, radius_km=150, sort=speed, limit=5))
    assert result["ranked_by"] == "ground_speed_kt"
    assert [f["title"] for f in result["items"]] == ["5099", "5098", "5097", "5096", "5095"]
    with pytest.raises(ValueError, match="Unknown field"):
        analyze(snapshot(rows), DataQuery(sort="true_airspeed_knots"))


def test_selection_uses_polygon_center_and_freezes_full_map(app_with, monkeypatch):
    from app.controllers import layers

    async def boundary(client, name):
        return {"label": name, "bbox": [70, 10, 90, 30], "geometry": {
            "type": "Polygon", "coordinates": [[[70, 10], [90, 10], [70, 30], [70, 10]]]}}

    async def read(request, layer_id, lat, lon, day):
        assert (lat, lon) == (20, 80)
        return snapshot([point(72, 12, str(i)) for i in range(135)] + [point(89, 29, "outside")])

    monkeypatch.setattr(layers.workspace, "boundary", boundary)
    monkeypatch.setattr(layers, "read_layer", read)
    client = app_with()
    url = "/api/v1/layers/flights/selections"
    result = client.post(url, json={"region": "India", "lat": 31, "lon": -99}).json()
    assert result["matched"] == result["returned"] == 135 and len(result["items"]) == 5
    saved = client.get("/api/v1/selections/" + result["selection_id"]).json()
    assert len(saved["items"]) == 135 and saved["items"][-1]["title"] == "134"
    assert client.post(url, json={"region": "India", "limit": 1}).json()["returned"] == 1
    assert client.get("/api/v1/selections/missing").status_code == 404


def test_map_budget_preserves_total_and_default_page():
    data = snapshot([point(5, 5, "x")] * (workspace.MAP_ROWS + 10))
    scope = {"bbox": [1, 1, 10, 10]}
    assert analyze(data, DataQuery(**scope))["returned"] == 20
    result = analyze(data, DataQuery(**scope, map_selection=True, raw=True))
    assert result["matched"] == workspace.MAP_ROWS + 10 and result["returned"] == workspace.MAP_ROWS == 25_000
