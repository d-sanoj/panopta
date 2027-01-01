"""Routes for the national buildings, lidar, NDW, AIS replay and population: validation and answers that need
no network. Kept apart from the feed tests because the app fixture mocks every upstream for the whole module."""

from test_data_sources import AIS_CSV


def test_lidar_route_validates_and_answers_204_outside(app_client):
    assert app_client.get("/api/v1/terrain/lidar/14/8298/5636.png").status_code == 204
    assert app_client.get("/api/v1/terrain/lidar/12/1/1.png").status_code == 422
    assert app_client.get("/api/v1/terrain/lidar/14/99999/1.png").status_code == 422


def test_ndw_route_needs_no_network_outside_the_netherlands(app_client):
    response = app_client.get("/api/v1/traffic/ndw", params={"west": 2.2, "south": 48.8, "east": 2.4, "north": 48.9})
    assert response.status_code == 200 and response.json()["sensors"] == []
    bad = app_client.get("/api/v1/traffic/ndw", params={"west": 5, "south": 52, "east": 4, "north": 53})
    assert bad.status_code == 422


def test_ais_replay_route(app_client):
    ok = app_client.post("/api/v1/ships/replay", content=AIS_CSV, headers={"X-File-Name": "ais.csv"})
    assert ok.status_code == 200 and len(ok.json()["vessels"]) == 2
    bad = app_client.post("/api/v1/ships/replay", content=b"hello")
    assert bad.status_code == 422 and bad.json()["detail"]


def test_population_route_validates(app_client):
    assert app_client.get("/api/v1/population", params={"lat": 6, "lon": 3, "radius_km": 500}).status_code == 422
    assert app_client.get("/api/v1/population", params={"lat": 99, "lon": 3}).status_code == 422


def test_long_routes_are_simplified_but_keep_their_ends():
    from app.services.feeds.tools import ROUTE_POINTS, simplify

    # A wiggly 20,000-point line: the shape survives, the point count fits the browser's budget.
    line = [[78.0 + i * 0.00005, 27.0 + (0.001 if i % 2 else 0.0)] for i in range(20000)]
    out = simplify(line)
    assert len(out) <= ROUTE_POINTS and out[0] == line[0] and out[-1] == line[-1]
    assert simplify(line[:50]) == line[:50], "short routes are left alone"


def test_route_detail_budget_preserves_turns_and_extra_coordinates():
    from app.services.feeds.tools import simplify

    # Six legs with small alternating GPS errors. Raising the tolerance should
    # discard that noise without dropping any bend or changing the third value.
    line = [[i * .001, abs(i % 120 - 60) * .001 + (i % 2) * .0002, i] for i in range(361)]
    assert simplify(line, limit=8) == line[::60]
    assert simplify(line[::-1], limit=8) == line[::-60]


def test_long_drives_are_allowed(app_client):
    # Agra to Hyderabad is about 1,100 km in a straight line: a drive, not a flight. (Upstream is refused here,
    # so the answer is the readable 502, not the old 422 distance refusal.)
    response = app_client.get("/api/v1/routes/car", params={"start_lat": 27.1751, "start_lon": 78.0421, "end_lat": 17.3616, "end_lon": 78.4747})
    assert response.status_code == 502 and response.json()["detail"]
    too_far = app_client.get("/api/v1/routes/foot", params={"start_lat": 27.1751, "start_lon": 78.0421, "end_lat": 17.3616, "end_lon": 78.4747})
    assert too_far.status_code == 422
