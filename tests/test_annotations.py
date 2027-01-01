"""The shared annotation board: shapes, single delete and validation."""


def test_pins_lines_and_areas(app_client):
    pin = app_client.post("/api/v1/annotations", json={"lat": 10, "lon": 20, "label": "P"}).json()
    line = app_client.post("/api/v1/annotations", json={"lat": 10, "lon": 20, "label": "L", "kind": "line",
                                                         "points": [[20, 10], [21, 11]]}).json()
    assert line["kind"] == "line" and len(line["points"]) == 2
    bad = app_client.post("/api/v1/annotations", json={"lat": 10, "lon": 20, "label": "A", "kind": "area", "points": [[1, 1], [2, 2]]})
    assert bad.status_code == 422
    wrong = app_client.post("/api/v1/annotations", json={"lat": 10, "lon": 20, "label": "L", "kind": "line", "points": [[200, 1], [2, 2]]})
    assert wrong.status_code == 422
    ids = {item["id"] for item in app_client.get("/api/v1/annotations").json()["annotations"]}
    assert {pin["id"], line["id"]} <= ids
    deleted = app_client.delete(f"/api/v1/annotations/{pin['id']}")
    again = app_client.delete(f"/api/v1/annotations/{pin['id']}")
    assert deleted.status_code == 200 and again.status_code == 404
    ids = {item["id"] for item in app_client.get("/api/v1/annotations").json()["annotations"]}
    assert pin["id"] not in ids and line["id"] in ids
