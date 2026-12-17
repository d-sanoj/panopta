"""Exact requests (services/finder.py): the search plan, close names, flight countries and the scratchpad."""

import json
import sqlite3
from datetime import UTC, datetime

import pytest

from app.models.layers import Feature, LayerSnapshot
from app.services import finder, regions
from app.services.feeds import media, route_table
from app.services.feeds.http import FeedError
from feedkit import answer

SQUARE = {"Telangana": ("Telangana, India", [77.0, 15.8, 81.3, 19.9]), "Chile": ("Chile", [-76.0, -56.0, -66.0, -17.0]),
          "Texas": ("Texas, United States", [-106.6, 25.8, -93.5, 36.5]), "Hyderabad": ("Hyderabad, Telangana, India", [78.2, 17.2, 78.7, 17.6])}


def point(lon, lat, title, **properties):
    return Feature(geometry={"type": "Point", "coordinates": [lon, lat]}, properties={"title": title, **properties})


def tv(title, place, country="India", aliases=(), **properties):
    return point(78.0, 18.0, title, **{"Live HLS": "https://tv.example/a.m3u8", "Country": country, "Placed at": place, "_channel_id": title.replace(" ", ""),
                                       "_channel_aliases": json.dumps(list(aliases)), "_country_code": "IN", **properties})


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

    async def channels(client, *, check_streams=True):
        return {"news": [tv("99TV", "Telangāna (from its language)"), tv("TV9 Telugu", "Telangāna", Categories="News"), tv("NTV Telugu", "Telangāna")],
                "general": [tv("TV5 Monde", "Paris", "France"), tv("TV9 Gujarati", "Gujarāt", aliases=["Tv9 Gujarat"])]}

    async def outline(client, q):
        if q not in SQUARE:
            raise FeedError(f"No region called {q}.")
        label, bbox = SQUARE[q]
        return {"name": q, "label": label, "kind": "state", "bbox": bbox, "geometry": None}

    monkeypatch.setattr(media, "placed_channels", channels)
    monkeypatch.setattr(regions, "outline", outline)


async def read(layer_id, lat, lon):
    if layer_id not in DATA:
        raise FeedError("down")
    return LayerSnapshot(features=DATA[layer_id], fetched_at=datetime.now(UTC), note="")


async def look(**plan):
    return await finder.find(None, {key.rstrip("_"): value for key, value in plan.items()}, read)


def titles(found):
    return sorted(feature.properties["title"] for layer in found.get("layers", []) for feature in layer["features"])


async def test_live_tv_in_a_state_is_only_that_states_channels():
    found = await look(what="live tvs", region="Telangana")
    assert titles(found) == ["99TV", "NTV Telugu", "TV9 Telugu"] and found["kind"] == "tv"
    assert found["note"] == "Found 3 live TV channels in Telangana."
    city = await look(what="live_tv", region="Hyderabad")
    assert city["count"] == 3 and "only listed by state" in city["note"]
    assert titles(await look(what="live_tv", region="France")) == ["TV5 Monde"]
    assert titles(await look(what="live_tv", match="news", region="Telangana")) == ["TV9 Telugu"]


async def test_a_named_channel_is_the_only_one_shown():
    for name in ("tv99", "TV 99", "99TV", "99 tv channel"):
        assert titles(await look(what="live_tv", name=name)) == ["99TV"], name
    several = await look(what="live_tv", name="TV9")
    assert titles(several) == ["TV9 Gujarati", "TV9 Telugu"] and several["ask_which"]
    assert titles(await look(what="live_tv", name="TV9", region="Telangana")) == ["TV9 Telugu"]
    close = await look(what="live_tv", name="NTV Telgu")
    assert titles(close) == ["NTV Telugu"] and "no exact" in close["note"]
    # A number is never a typing mistake, and an unknown name never shows something else.
    for name in ("TV98", "TV6 Telugu", "Nothing Like This"):
        missing = await look(what="live_tv", name=name)
        assert missing["status"] == "none" and "layers" not in missing, name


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
    for plan in ({"what": "unicorns"}, {"what": "earthquakes", "region": "Atlantis"}, {"what": "live_tv,earthquakes"}):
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
    client = app_with(("GET", r"nominatim", answer([])))
    found = client.post("/api/v1/assistant/find", json={"what": "live_tv", "name": "tv99"}).json()
    assert found["count"] == 1 and found["layers"][0]["features"][0]["properties"]["title"] == "99TV"
    unknown = client.post("/api/v1/assistant/find", json={"what": "unicorns"}).json()
    assert unknown == {"status": "unknown_kind", "count": 0, "note": "I have no data called “unicorns”."}
    down = client.post("/api/v1/assistant/find", json={"what": "earthquakes"})
    assert down.status_code == 502 and "did not answer" in down.json()["detail"]
    assert client.post("/api/v1/assistant/find", json={"what": "flights", "radius_km": -4}).status_code == 422
