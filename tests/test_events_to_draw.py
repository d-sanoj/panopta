"""What a connected app gets to draw one event or a journey from: the earthquake or disaster that is meant with the area it
reached, the weather as a field, the ways to fly between two places, and the picture it judges its work by."""

import json
import re
import sqlite3
from datetime import UTC, datetime

import httpx
import pytest
import respx

from app.models.layers import Feature, LayerSnapshot
from app.services import disasters, flight_paths, live, quakes, weather_field
from app.services.feeds import wind
from app.services.feeds.http import FeedError
from app.services.finder import NotFound

HOST = "https://earthquake.usgs.gov"


def quake(id, mag, lon, lat, when="2023-02-06T01:17:34", **more):
    at = datetime.fromisoformat(when).replace(tzinfo=UTC).timestamp() * 1000
    return {"type": "Feature", "id": id, "geometry": {"type": "Point", "coordinates": [lon, lat, 10]}, "properties": {"mag": mag, "place": f"Quake {id}", "time": at, "url": f"{HOST}/{id}", **more}}


GRID = {"domain": {"axes": {"x": {"start": 36, "stop": 38, "num": 3}, "y": {"start": 38, "stop": 37, "num": 2}}}, "ranges": {"MMI": {"values": [1, 2, 3, 7, 8, None]}}}
FILES = {"shakemap/a/download/coverage_mmi_low_res.covjson": GRID,
         "shakemap/a/download/cont_mmi.json": {"features": [{"geometry": {"type": "MultiLineString", "coordinates": [[[36, 37], [37, 38]]]}, "properties": {"value": 7.0, "color": "#ff0000"}}, {"geometry": None, "properties": {}}]},
         "losspager/a/json/cities.json": {"all_cities": [{"name": "Small", "lat": 37, "lon": 36.5, "mmi": 8.6, "pop": 100, "ccode": "TR"}, {"name": "Big", "lat": 37.1, "lon": 36.6, "mmi": 9.1, "pop": 9000, "ccode": "TR"}, {"name": "Calm", "lat": 30, "lon": 30, "mmi": 2.0}]},
         "losspager/a/json/exposures.json": {"population_exposure": {"mmi": [1, 2, 3, 4, 5], "aggregated_exposure": [5, 5, 5, 100, 0]}}}


def products():
    made = {}
    for path in FILES:
        kind, _, name = path.split("/", 2)
        made.setdefault(kind, [{"contents": {}}])[0]["contents"][name] = {"url": f"{HOST}/product/{path}"}
    made["dyfi"] = [{"contents": {"dyfi_geo_10km.geojson": {"url": "https://elsewhere.example/product/dyfi.json"}}}]  # not the USGS: never read
    return made


@pytest.fixture
def usgs():
    main, asked = quake("main1", 7.8, 37, 37.2, mmi=9.5, alert="red", felt=3182, tsunami=1), []
    main["properties"]["products"] = products()

    def catalog(request):
        q = dict(request.url.params)
        asked.append(q)
        if "eventid" in q:
            return httpx.Response(200, json=main) if q["eventid"] == "main1" else httpx.Response(404, text="Not found")
        if "maxradiuskm" in q and q["orderby"] == "magnitude" and q["starttime"].startswith("2023-02-06T01:17:35"):
            return httpx.Response(200, json={"features": [quake("after1", 6.0, 37.1, 37.3, "2023-02-07T00:00:00")]})
        return httpx.Response(200, json={"features": [main, quake("near1", 5.0, 36, 37), quake("far1", 5.0, 80, 10)] if q["starttime"].startswith("2023") else []})
    with respx.mock(assert_all_called=False) as router:
        router.get(url__startswith=quakes.CATALOG).mock(side_effect=catalog)
        for path, body in FILES.items():
            router.get(f"{HOST}/product/{path}").respond(200, json=body)
        yield asked


# --- Earthquakes ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("when, start, end", [("2023", "2023-01-01", "2024-01-01"), ("2023-12", "2023-12-01", "2024-01-01"), ("2011-03-11", "2011-03-11", "2011-03-12"), ("2020 to 2021", "2020-01-01", "2022-01-01")])
def test_a_time_is_a_year_a_month_a_day_or_two_of_them(when, start, end):
    assert [f"{one:%Y-%m-%d}" for one in quakes.period(when)] == [start, end]


@pytest.mark.parametrize("when", ["banana", "2023-13", "2023-02-31", "2023 to 2020"])
def test_a_time_that_cannot_be_is_said_so(when):
    with pytest.raises(ValueError, match="when|date"):
        quakes.period(when)


async def test_the_quake_that_is_meant_is_the_strongest_there_and_far_ones_do_not_count(feed, usgs):
    key, others, chosen = await quakes.which(feed, place="Turkey", when="2023")
    assert key == "main1" and [row["properties"]["title"] for row in others] == ["Quake near1"] and "strongest of 2" in chosen
    with pytest.raises(NotFound, match="no earthquake of magnitude 6 and up"):  # looked at 30 days, a year, then everything
        await quakes.which(feed, place="Turkey")
    assert [q["minmagnitude"] for q in usgs[-3:]] == ["4", "5", "6"] and usgs[-1]["starttime"].startswith("1900")


async def test_everything_known_about_a_quake_comes_as_layers(feed, usgs):
    found = await quakes.about(feed, "main1")
    parts, grid = found["parts"], found["parts"]["shaking_field"][0]["properties"]["_grid"]
    assert set(parts) == {"quake", "shaking_field", "shaking_outlines", "towns", "aftershocks"}  # no file, no part; the foreign address was not read
    assert grid["south"] == 37 and grid["values"] == [7, 8, None, 1, 2, 3]  # rows from south to north, whichever way they came
    assert [row["properties"]["title"] for row in parts["towns"]] == ["Big", "Small"] and len(parts["shaking_outlines"]) == 1
    assert found["people_by_shaking"] == {"light (4)": 100} and found["event"]["tsunami_message"] is True and not found["missing"]
    with pytest.raises(NotFound, match="no earthquake with the id"):
        await quakes.about(feed, "other")


async def test_a_quake_without_a_shaking_map_says_that_its_area_is_not_known(feed, usgs, monkeypatch):
    async def nothing(*_, **__):
        return None
    monkeypatch.setattr(quakes, "_part", nothing)
    found = await quakes.about(feed, "main1")
    assert "no shaking map" in found["missing"][0] and "shaking_field" not in found["parts"]


# --- Other disasters -------------------------------------------------------------------------------------

def event(kind, id, name, lon, lat, level="Orange", start="2024-10-05T15:00:00", country="", severity=0):
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]}, "properties": {"eventtype": kind, "eventid": id, "episodeid": 3, "name": name, "alertlevel": level, "country": country, "fromdate": start, "todate": start,
            "severitydata": {"severity": severity, "severitytext": f"{severity} km/h"}, "url": {"report": "https://www.gdacs.org/report.aspx?x=1"}}}


def box(lon, lat, half, **properties):
    return {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[lon - half, lat - half], [lon + half, lat - half], [lon + half, lat + half], [lon - half, lat + half], [lon - half, lat - half]]]}, "properties": properties}


async def test_a_storm_is_found_by_name_and_comes_with_track_winds_and_forecast(feed):
    asked = []

    def search(request):
        q = dict(request.url.params)
        asked.append(q)
        return httpx.Response(200, json={"features": [event("TC", 11, "Tropical Cyclone MILTON-24", -80, 28, severity=287), event("TC", 12, "Tropical Cyclone OSCAR-24", -75, 20, "Red")]}) if q["fromdate"].startswith("2024") else httpx.Response(204)
    middle = event("TC", 11, "Tropical Cyclone MILTON-24", -80, 28)
    middle["properties"]["Class"] = "Point_Centroid"
    when = {"polygondate": "2024-12-31T12:00:00"}
    shapes = [middle, box(-81, 27, 2, Class="Poly_Red", polygonlabel="120 km/h", **when), box(-81, 27, 5, Class="Poly_Green", polygonlabel="60 km/h", **when), box(-70, 30, 3, Class="Poly_Cones", **when),
              box(-79, 29, .03, Class="Point_Polygon_Point_1", polygonlabel="01/01 06:00 UTC", **when), box(-82, 27, .03, Class="Point_Polygon_Point_0", polygonlabel="31/12 06:00 UTC", **when),
              {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[-82, 27], [-81, 28]]}, "properties": {"Class": "Line_Line_0", "polygonlabel": "HU"}}]
    with respx.mock as router:
        router.get(url__startswith=disasters.SEARCH).mock(side_effect=search)
        router.get(url__startswith=disasters.GEOMETRY).respond(200, json={"features": shapes})
        meant, others, _ = await disasters.which(feed, "storm", name="hurricane Milton", when="2024")
        assert meant["eventid"] == 11 and not others
        found = await disasters.about(feed, "TC-11-3")
        with pytest.raises(NotFound, match="no storm called Nobody"):
            await disasters.which(feed, "storm", name="Nobody", when="2024")
    track = [row["properties"] for row in found["parts"]["track"]]
    assert [(row["Time"][:10], row["Forecast"], row["Stage"]) for row in track] == [("2024-12-31", "no", "Hurricane or typhoon"), ("2025-01-01", "yes", "Hurricane or typhoon")]  # over New Year
    assert [row["properties"]["Wind (km/h)"] for row in found["parts"]["winds"]] == [60, 120] and len(found["parts"]["cone"]) == 1


async def test_a_flood_is_looked_up_by_country_page_by_page_and_the_worst_comes_first(feed):
    def search(request):
        q = dict(request.url.params)
        assert q["country"] == "Pakistan"
        page = [event("FL", 100 + at, "Flood in Pakistan", 70, 30, "Green") for at in range(100)] if q["pagenumber"] == "1" else [event("FL", 7, "Flood in Pakistan", 70, 30, "Red")]
        return httpx.Response(200, json={"features": page})
    with respx.mock as router:
        router.get(url__startswith=disasters.SEARCH).mock(side_effect=search)
        meant, others, chosen = await disasters.which(feed, "flood", place="Pakistan", when="2022")
    assert meant["eventid"] == 7 and len(others) == 5 and chosen == "The most serious of 101 found."


# --- Any failure of theirs ------------------------------------------------------------------------------

@pytest.mark.parametrize("name, body", [("earthquake", {"place": "Japan"}), ("earthquake", {"event_id": "us6000jllz"}), ("disaster", {"kind": "flood", "place": "Japan"}), ("disaster", {"event_id": "TC-1-1"}), ("weather_field", {"place": "Japan"}),
                                        ("flight_paths", {"from": "India", "to": "Japan"})])
def test_a_source_that_fails_gives_a_sentence_and_never_a_crash(failing_upstreams, tmp_path, monkeypatch, name, body):
    monkeypatch.setattr(wind, "CACHE", tmp_path / "wind.json")  # never what this computer has kept
    monkeypatch.setattr(flight_paths.route_table, "CACHE", tmp_path / "routes.sqb")
    answer = failing_upstreams.post(f"/api/v1/capabilities/{name}", json=body)
    assert answer.status_code in (404, 502, 503, 504) and re.search(r"[a-z]{3,} [a-z]{2,}", answer.json()["detail"]) and "<" not in answer.json()["detail"], answer.text[:200]


# --- Weather as a field ---------------------------------------------------------------------------------

@pytest.fixture
def world_wind(monkeypatch):
    """A world of 10 degrees whose temperature is the longitude and whose pressure is the latitude."""
    lons, lats = range(0, 360, 10), range(90, -91, -10)

    async def made(_, overlay="none"):
        scalar = [lon if overlay == "temperature" else lat for lat in lats for lon in lons]
        return {"nx": 36, "ny": 19, "lo1": 0, "la1": 90, "dx": 10.0, "dy": 10.0, "u": [3.0] * 684, "v": [4.0] * 684, "scalar": scalar, "valid": "2026-01-01T00:00:00+00:00"}
    monkeypatch.setattr(wind, "global_wind", made)


async def test_weather_is_cut_to_the_area_from_south_to_north_and_over_the_date_line(world_wind):
    warm, press, blow = (row["properties"]["_grid"] for row in (await weather_field.field(None, [172, -20, -172, 10]))["parts"]["field"])
    assert warm["width"] * warm["height"] == len(warm["values"]) and warm["west"] < 180 < warm["east"]
    assert warm["values"][:3] == [170, 180, 190] and press["values"][0] == press["south"] and press["values"][-1] == press["north"]
    assert blow["values"][0] == 18.0 and blow["u"][0] == 3.0
    whole = (await weather_field.field(None))["parts"]["field"][0]["properties"]["_grid"]
    assert (whole["west"], whole["east"], whole["width"]) == (-180, 180, 37) and whole["values"][0] == whole["values"][36] == 180


# --- Flights between places --------------------------------------------------------------------------------

@pytest.fixture
def routes(tmp_path, monkeypatch):
    """Two Indian airports, two Japanese ones and Bangkok: a direct flight, a way over Bangkok and one that needs two airlines."""
    path = tmp_path / "routes.sqb"
    with sqlite3.connect(path) as db:
        db.executescript("""CREATE TABLE Country (CountryId INTEGER, Name TEXT); CREATE TABLE Operator (OperatorId INTEGER, Icao TEXT, Name TEXT);
        CREATE TABLE Airport (AirportId INTEGER, Iata TEXT, Icao TEXT, Name TEXT, Location TEXT, CountryId INTEGER, Latitude REAL, Longitude REAL);
        CREATE TABLE Route (Callsign TEXT, OperatorId INTEGER, FromAirportId INTEGER, ToAirportId INTEGER);
        INSERT INTO Country VALUES (1,'India'),(2,'Japan'),(3,'Thailand'); INSERT INTO Operator VALUES (1,'AIC','Air India'),(2,'THA','Thai Airways'),(3,'IGO','IndiGo');
        INSERT INTO Airport VALUES (1,'DEL','VIDP','Indira Gandhi','Delhi',1,28.57,77.1),(2,'HYD','VOHS','Rajiv Gandhi','Hyderabad',1,17.23,78.43),(3,'NRT','RJAA','Narita','Tokyo',2,35.76,140.39),(4,'KIX','RJBB','Kansai','Osaka',2,34.43,135.24),(5,'BKK','VTBS','Suvarnabhumi','Bangkok',3,13.68,100.75);
        INSERT INTO Route VALUES ('AIC306',1,1,3),('THA316',2,1,5),('THA642',2,5,3),('IGO77',3,2,5);""")

    async def ensure(client):
        return path
    monkeypatch.setattr(flight_paths.route_table, "ensure", ensure)
    monkeypatch.setattr(flight_paths, "_heard", lambda: {"AIC306"})


async def _flying(lat, lon):
    return LayerSnapshot(features=[Feature(geometry={"type": "Point", "coordinates": [100, 30]}, properties={"title": call, "_from_code": "DEL", "_to_code": "NRT"}) for call in ("AIC306", "BAW1")], fetched_at=datetime.now(UTC))


async def test_flights_between_countries_are_direct_or_over_one_hub_on_one_airline(feed, routes):
    found = await flight_paths.between(feed, _flying, "India", "Japan")
    assert found["from"] == "India" and found["to"] == "Japan" and "no times or days" in found["source"]
    parts = {}
    for row in found["paths"]:
        parts.setdefault(row["properties"]["Part"], []).append(row)
    codes = {(row["properties"]["From code"], row["properties"]["To code"]) for rows in parts.values() for row in rows}
    assert codes == {("DEL", "NRT"), ("DEL", "BKK"), ("BKK", "NRT")}, "IndiGo flies no further than Bangkok, so Hyderabad has no way on one airline"
    line = next(row for row in found["paths"] if row["properties"]["To code"] == "NRT" and row["properties"]["From code"] == "DEL")["geometry"]["coordinates"]
    assert len(line) > 20 and max(lat for _, lat, *_ in line) > 36, "the way follows the round Earth, north of both ends"
    assert [row["properties"]["title"] for row in found["in_the_air"]] == ["AIC306"]
    direct = await flight_paths.between(feed, _flying, "India", "Japan", stops=0)
    assert len(direct["paths"]) == 1


async def test_flights_whose_aircraft_cannot_be_read_are_still_shown(feed, routes):
    async def down(lat, lon):
        raise FeedError("down")
    found = await flight_paths.between(feed, down, "India", "Japan")
    assert found["paths"] and found["in_the_air"] is None and "missing, not zero" in found["notes"][0]
    with pytest.raises(NotFound):
        await flight_paths.between(feed, _flying, "India", "India")


# --- The picture -------------------------------------------------------------------------------------------

def test_only_the_connected_app_gets_a_picture_and_only_pictures_are_kept(app_with):
    from app.controllers import capabilities as controller
    client, origin = app_with(), {"origin": "http://127.0.0.1:4173"}
    opened = client.post("/api/v1/live/open", json={}, headers=origin).json()
    held = client.post("/api/v1/live/connect", json={"code": opened["code"]}).json()["connection"]
    mine = {**origin, "x-live-session": opened["session"]}
    jpeg = b"\xff\xd8\xff\xe0" + b"0" * 100
    kept = client.post("/api/v1/live/picture", content=jpeg, headers=mine).json()["picture"]
    seen = client.post("/api/v1/live/see", json={"connection": held, "picture": kept})
    assert seen.content == jpeg and seen.headers["content-type"] == "image/jpeg" and seen.headers["cache-control"] == "no-store"
    assert client.post("/api/v1/live/picture", content=b"<html>", headers=mine).status_code == 422
    assert client.post("/api/v1/live/picture", content=jpeg[:4] + b"0" * controller.MOST_PICTURE, headers=mine).status_code == 413
    assert client.post("/api/v1/live/picture", content=jpeg, headers={"x-live-session": opened["session"], "origin": "https://elsewhere.example"}).status_code == 403
    assert client.post("/api/v1/live/see", json={"connection": "x" * len(held), "picture": kept}).status_code >= 400
    for _ in range(live.MOST_PICTURES):
        client.post("/api/v1/live/picture", content=jpeg, headers=mine)
    assert client.post("/api/v1/live/see", json={"connection": held, "picture": kept}).status_code >= 400, "only the last few are kept"


async def test_see_globe_answers_with_a_picture_over_mcp(monkeypatch):
    from mcp.client.client import Client

    from app import mcp_server
    made = {"calls": [{"ok": True, "result": {"picture": "p1", "width": 640}}]}

    async def call(method, path, *, raw=False, **_):
        return b"\xff\xd8\xff\xe0jpeg" if raw else made
    monkeypatch.setattr(mcp_server, "call", call)
    async with Client(mcp_server.server) as client:
        answer = await client.call_tool("see_globe", {"connection": "c"})
        assert not answer.is_error and [one.type for one in answer.content] == ["image", "text"] and json.loads(answer.content[1].text) == {"picture": "p1", "width": 640}  # a review names the picture it judged
        made["calls"] = [{"ok": False, "error": "The map was closed."}]
        assert "The map was closed." in (await client.call_tool("see_globe", {"connection": "c"})).content[0].text

