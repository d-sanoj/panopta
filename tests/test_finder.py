"""Exact requests (services/finder.py): the search plan, close names, flight countries and the scratchpad."""

import sqlite3
from datetime import UTC, datetime
from time import time

import pytest

from app.models.layers import Feature, LayerSnapshot
from app.services import finder, regions
from app.services.feeds import route_table
from app.services.feeds.http import FeedError
from feedkit import answer

SQUARE = {"Telangana": ("Telangana, India", [77.0, 15.8, 81.3, 19.9]), "Chile": ("Chile", [-76.0, -56.0, -66.0, -17.0]),
          "Texas": ("Texas, United States", [-106.6, 25.8, -93.5, 36.5]), "Hyderabad": ("Hyderabad, Telangana, India", [78.2, 17.2, 78.7, 17.6])}


def point(lon, lat, title, **properties):
    return Feature(geometry={"type": "Point", "coordinates": [lon, lat]}, properties={"title": title, **properties})


def flight(sign, origin=None, destination=None):
    ends = {}
    for side, end in (("from", origin), ("to", destination)):
        if end:
            code, city, country, lon, lat = end
            ends |= {side.title(): f"{code} · {city}", f"_{side}_code": code, f"_{side}_country": country, f"_{side}_lon": lon, f"_{side}_lat": lat}
    return point(0.0, 50.0, sign, **{"ICAO address": sign.lower(), **ends})


JFK = ("JFK", "New York", "United States", -73.8, 40.6)
DFW = ("DFW", "Dallas-Fort Worth", "United States", -97.0, 32.9)
DEL = ("DEL", "Delhi", "India", 77.1, 28.6)
LHR = ("LHR", "London", "United Kingdom", -0.5, 51.5)
DATA = {
    "flights": [flight("AIC102", JFK, DEL), flight("UAL48", DFW, DEL), flight("AIC161", DEL, LHR), flight("BAW178", JFK, LHR), flight("N123AB")],
    "military-flights": [flight("RCH500")],
    "earthquakes": [point(-71.0, -30.0, "24 km W of Ovalle", Magnitude=4.6), point(-70.0, -20.0, "Off Iquique", Magnitude=5.8), point(140.0, 38.0, "Japan", Magnitude=6.1)],
    "active-fires": [point(-70.5, -33.0, "Fire", Acres=100)],
}


@pytest.fixture(autouse=True)
def world(monkeypatch):
    finder._results.clear()

    async def outline(client, q):
        if q not in SQUARE:
            raise FeedError(f"No region called {q}.")
        label, bbox = SQUARE[q]
        return {"name": q, "label": label, "kind": "state", "bbox": bbox, "geometry": None}

    monkeypatch.setattr(regions, "outline", outline)


async def read(layer_id, lat, lon):
    if layer_id not in DATA:
        raise FeedError("down")
    return LayerSnapshot(features=DATA[layer_id], fetched_at=datetime.now(UTC), note="")


async def look(**plan):
    return await finder.find(None, {key.rstrip("_"): value for key, value in plan.items()}, read)


def titles(found):
    return sorted(feature.properties["title"] for layer in found.get("layers", []) for feature in layer["features"])


def test_names_are_matched_closely_but_never_guessed():
    rows = [(point(0, 0, title), [title]) for title in ("Camera 99 North", "Harbour View", "Harbour View East", "Bridge 9 Camera")]

    def named(name):
        found, how = finder.match_names(rows, name)
        return sorted(feature.properties["title"] for feature in found), how

    assert named("harbour view") == (["Harbour View"], "exact")
    assert named("north camera 99") == (["Camera 99 North"], "words")
    assert named("harbour") == (["Harbour View", "Harbour View East"], "part")
    assert named("harbor view") == (["Harbour View"], "close")
    # A number is never a typing mistake, and an unknown name never shows something else.
    for name in ("Bridge 8 Camera", "Nothing Like This"):
        assert named(name) == ([], "none"), name


async def test_live_tv_is_gone():
    for what in ("live_tv", "tv channel", "news-tv", "tv-sports"):
        with pytest.raises(finder.NotFound):
            await look(what=what, region="Telangana")


async def test_flights_between_countries_and_follow_ups():
    found = await look(what="flights", from_="usa", to="india")
    assert titles(found) == ["AIC102", "UAL48"] and "Routes are known for 80%" in found["note"]
    only = await look(within=found["result_id"], match="Air India")
    assert titles(only) == ["AIC102"] and only["title"] == "AIC102"
    assert titles(await look(within=found["result_id"], to="Delhi", from_="JFK")) == ["AIC102"]
    assert titles(await look(what="flights", from_="Texas")) == ["UAL48"]
    assert titles(await look(what="flights", from_="India", to="the UK")) == ["AIC161"]
    assert titles(await look(what="flights", airline="6E")) == []
    assert titles(await look(what="flights", name="AI 102")) == ["AIC102"]
    assert titles(await look(what="flights", name="RCH500")) == ["RCH500"]
    with pytest.raises(finder.NotFound):
        await look(within="gone", match="Air India")


async def test_other_layers_by_place_distance_and_strength():
    found = await look(what="earthquakes", region="Chile")
    assert [f.properties["title"] for f in found["layers"][0]["features"]] == ["Off Iquique", "24 km W of Ovalle"], "strongest first"
    assert titles(await look(what="earthquakes", region="Chile", minimum=5)) == ["Off Iquique"]
    both = await look(what="earthquakes,active-fires", region="Chile")
    assert both["count"] == 3 and {layer["id"] for layer in both["layers"]} == {"earthquakes", "active-fires"}
    near = await look(what="earthquakes", near="Tokyo", near_lat=35.7, near_lon=139.7)
    assert titles(near) == ["Japan"] and "within 1,000 km" in near["note"]
    assert (await look(what="earthquakes", region="Texas"))["status"] == "none"
    for plan in ({"what": "unicorns"}, {"what": "earthquakes", "region": "Atlantis"}, {"what": "cameras,earthquakes"}):
        with pytest.raises(finder.NotFound):
            await look(**plan)
    with pytest.raises(FeedError):
        await look(what="tsunami")


async def test_cameras_ask_only_the_networks_of_that_place():
    texas = {"name": "Texas", "label": "Texas, United States"}
    assert {"texas-cameras", "austin-cameras"} <= set(finder.camera_layers(texas))
    assert not {"london-cameras", "norway-cameras"} & set(finder.camera_layers(texas))
    assert "london-cameras" in finder.camera_layers({"name": "London", "label": "London, England, United Kingdom"})


def test_the_scratchpad_is_bounded_and_expires(monkeypatch):
    tokens = [finder.remember(("flights",), [], "x") for _ in range(finder.KEEP_RESULTS + 5)]
    assert len(finder._results) == finder.KEEP_RESULTS
    assert finder.recall(tokens[-1])
    later = finder.monotonic() + finder.KEEP_SECONDS + 1
    monkeypatch.setattr(finder, "monotonic", lambda: later)
    with pytest.raises(finder.NotFound):
        finder.recall(tokens[-1])


async def test_routes_carry_the_country_of_each_end(tmp_path, monkeypatch):
    db = tmp_path / "routes.sqb"
    with sqlite3.connect(db) as connection:
        connection.execute("CREATE TABLE Country (CountryId INTEGER, Name TEXT)")
        connection.execute("CREATE TABLE Airport (AirportId INTEGER, Iata TEXT, Icao TEXT, Location TEXT, CountryId INTEGER, Latitude REAL, Longitude REAL)")
        connection.execute("CREATE TABLE Route (Callsign TEXT, FromAirportId INTEGER, ToAirportId INTEGER)")
        connection.executemany("INSERT INTO Country VALUES (?,?)", [(1, "United States"), (2, "India")])
        connection.executemany("INSERT INTO Airport VALUES (?,?,?,?,?,?,?)", [(1, "JFK", "KJFK", "New York", 1, 40.6, -73.8), (2, "DEL", "VIDP", "Delhi", 2, 28.6, 77.1)])
        connection.execute("INSERT INTO Route VALUES ('AIC102', 1, 2)")

    async def ensure(client):
        return db

    monkeypatch.setattr(route_table, "ensure", ensure)
    routes = await route_table.lookup(None, ["AIC102"])
    origin, destination = routes["AIC102"]
    assert (origin["country"], destination["country"]) == ("United States", "India")


def test_the_route_answers_or_explains(app_with):
    webcam = {"webcamName": "Kilauea summit", "vName": "Kilauea", "latitude": 19.4, "longitude": -155.3, "lastImageTimestamp": time(),
              "currentMediumImageUrl": "https://volcview.wr.usgs.gov/x.jpg"}
    client = app_with(("GET", r"nominatim", answer([])), ("GET", r"volcview", answer({"webcams": [webcam]})))
    found = client.post("/api/v1/assistant/find", json={"what": "volcano-cameras", "name": "kilauea summit"}).json()
    assert found["count"] == 1 and found["layers"][0]["features"][0]["properties"]["title"].startswith("Kilauea")
    unknown = client.post("/api/v1/assistant/find", json={"what": "unicorns"}).json()
    assert unknown == {"status": "unknown_kind", "count": 0, "note": "I have no data called “unicorns”."}
    down = client.post("/api/v1/assistant/find", json={"what": "earthquakes"})
    assert down.status_code == 502 and "did not answer" in down.json()["detail"]
    assert client.post("/api/v1/assistant/find", json={"what": "flights", "radius_km": -4}).status_code == 422
