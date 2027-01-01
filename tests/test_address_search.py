"""Address search: the pull toward the view, the US Census geocoder raced beside Photon and Nominatim, and
the label that says where each pin came from and whether it is exact or estimated."""

import asyncio
import json

import pytest

from app.controllers import layers as routes
from app.services import address_text, addresses, places
from app.services.feeds import surface
from app.services.feeds.geo import point
from app.services.feeds.http import FeedError
from feedkit import answer, run

CENSUS_ROUTE = r"geocoding\.geo\.census\.gov/geocoder/locations/onelineaddress"


def census(*matches):
    return {"result": {"input": {}, "addressMatches": list(matches)}}


def census_match(number="6600", name="MCKINNEY RANCH", kind="PKWY", city="MCKINNEY", state="TX", zip_code="75070",
                 x=-96.6996, y=33.1572, pre="", post=""):
    return {"matchedAddress": f"{number} {name} {kind}, {city}, {state}, {zip_code}",
            "coordinates": {"x": x, "y": y}, "tigerLine": {"side": "L", "tigerLineId": "1"},
            "addressComponents": {"fromAddress": "6500", "toAddress": "6698", "preQualifier": "", "preDirection": pre,
                                  "preType": "", "streetName": name, "suffixType": kind, "suffixDirection": post,
                                  "suffixQualifier": "", "city": city, "state": state, "zip": zip_code}}


def photon_street(name="McKinney Ranch Parkway", x=-96.69, y=33.15):
    return {"geometry": {"type": "Point", "coordinates": [x, y]}, "properties": {"name": name, "type": "street"}}


@pytest.fixture
def no_bundled(monkeypatch):
    monkeypatch.setattr(places, "local_places", lambda q, near=None: [])


# --- which addresses get a Census lookup ----------------------------------------------------------------

@pytest.mark.parametrize(("query", "near", "expected"), [
    ("6600 McKinney Ranch Pkwy, McKinney TX 75070", None, True),
    ("6600 McKinney Ranch Pkwy, McKinney, Texas", None, True),
    ("12 Main Street, Santa Fe, New Mexico", None, True),
    ("12 Peachtree Street, Atlanta, Georgia", None, True),
    ("12 Main Street, Springfield, USA", None, True),
    ("12 Main St 62701", None, True),
    ("10 Downing Street, London, United Kingdom", None, False),
    ("12 Rue de Rivoli, 75001 Paris, France", None, False),
    ("12 Rue de Rivoli, 75001 Paris, France", (40.7, -74.0), False),
    ("221 Baker Street", None, False),
    ("221 Baker Street", (40.7, -74.0), True),
    ("221 Baker Street", (21.3, -157.8), True),
    ("221 Baker Street", (51.5, -0.1), False),
])
def test_us_address(query, near, expected):
    _, normalized = addresses.normalize(query)
    assert addresses.us_address(normalized, near) is expected


def test_census_street_is_spelled_out():
    assert addresses._census_street({"streetName": "PENNSYLVANIA", "suffixType": "AVE", "suffixDirection": "NW"}) \
        == "Pennsylvania Avenue Northwest"
    assert addresses._census_street({"preDirection": "N", "streetName": "MAIN", "suffixType": "ST"}) == "North Main Street"


def test_a_usa_ending_still_verifies_a_us_address():
    found = point(-77.0365, 38.8976, "1600 Pennsylvania Avenue Northwest", "Washington, District Of Columbia, 20500, United States",
                  **{"House number": "1600", "Street": "Pennsylvania Avenue Northwest"})
    address = address_text.read("1600 Pennsylvania Ave NW, Washington, DC 20500, USA")
    assert addresses.judge(found, address) == (2, 2) and found.properties["Locality verified"]


# --- the providers ---------------------------------------------------------------------------------------

async def test_photon_and_nominatim_look_near_the_view(feed):
    _, calls = await run(surface.place_search, feed, "main street", (33.2, -96.7), routes=[
        ("GET", r"photon\.komoot\.io", answer({"features": []}))])
    params = calls.calls[0].request.url.params
    assert (params["lat"], params["lon"], params["zoom"], params["location_bias_scale"]) == ("33.2", "-96.7", "12", "0.3")
    _, calls = await run(surface.place_search, feed, "main street", routes=[("GET", r"photon\.komoot\.io", answer({"features": []}))])
    assert "lat" not in calls.calls[0].request.url.params
    _, calls = await run(routes.nominatim_places, feed, "main street", (33.2, -96.7), routes=[("GET", r"nominatim", answer([]))])
    params = calls.calls[0].request.url.params
    assert params["viewbox"] == "-97,33.5,-96.4,32.9" and params["bounded"] == "0"
    assert routes.nominatim_viewbox(89.9, 179.9) == "179.6,90,180,89.6"


async def test_census_places_reads_and_labels_matches(feed):
    rows, calls = await run(addresses.census_places, feed, "6600 McKinney Ranch parkway, McKinney TX", routes=[
        ("GET", CENSUS_ROUTE, answer(census(census_match(), {"matchedAddress": "", "coordinates": {}})))])
    found, = rows
    assert found.properties["title"] == "6600 Mckinney Ranch Parkway"
    assert found.properties["subtitle"] == "Mckinney, Texas, 75070, United States"
    assert found.properties["Source"] == "US Census" and found.properties["Pin"] == addresses.ESTIMATED
    assert found.geometry["coordinates"] == [-96.6996, 33.1572]
    params = calls.calls[0].request.url.params
    assert params["benchmark"] == "Public_AR_Current" and params["format"] == "json"
    # Kept for days: asking again reads nothing.
    again, calls = await run(addresses.census_places, feed, "6600 mckinney ranch parkway, mckinney tx", routes=[])
    assert again == rows and not calls.calls


async def test_census_places_handles_odd_answers(feed):
    rows, _ = await run(addresses.census_places, feed, "1 Main St, Austin TX", routes=[
        ("GET", CENSUS_ROUTE, answer({"errors": ["Address cannot be empty"], "status": "400"}))])
    assert rows == []
    for query, body in (("2 Main St, Austin TX", []), ("3 Main St, Austin TX", "<html>busy</html>")):
        with pytest.raises(FeedError):
            await run(addresses.census_places, feed, query, routes=[("GET", CENSUS_ROUTE, answer(body))])


# --- the race --------------------------------------------------------------------------------------------

def provider(rows, delay=0.0, calls=None):
    async def lookup(client, query, near=None):
        if calls is not None:
            calls.append((query, near))
        await asyncio.sleep(delay)
        if isinstance(rows, Exception):
            raise rows
        return rows
    return lookup


def osm_house(x=-96.6995, y=33.1573):
    return point(x, y, "6600 McKinney Ranch Parkway", "McKinney, Texas, 75070, United States",
                 Source="OpenStreetMap (Photon)", Pin=addresses.EXACT,
                 **{"House number": "6600", "Street": "McKinney Ranch Parkway"})


def census_house():
    return addresses._census_rows(census(census_match()))[0]


QUERY = "6600 McKinney Ranch Pkwy, McKinney TX 75070"


async def test_an_exact_building_that_answers_within_the_grace_beats_the_estimate(monkeypatch):
    monkeypatch.setattr(surface, "place_search", provider([osm_house()], delay=0.2))
    monkeypatch.setattr(routes, "nominatim_places", provider([], delay=5))
    monkeypatch.setattr(addresses, "census_places", provider([census_house()]))
    found, note = await routes.remote_places(None, QUERY)
    assert note is None and [f.properties["Pin"] for f in found] == [addresses.EXACT]


async def test_the_estimate_is_used_once_the_grace_runs_out(monkeypatch):
    monkeypatch.setattr(routes, "EXACT_GRACE", 0.05)
    monkeypatch.setattr(surface, "place_search", provider([osm_house()], delay=2))
    monkeypatch.setattr(routes, "nominatim_places", provider([], delay=2))
    monkeypatch.setattr(addresses, "census_places", provider([census_house()]))
    started = asyncio.get_running_loop().time()
    found, _ = await routes.remote_places(None, QUERY)
    assert asyncio.get_running_loop().time() - started < 1
    assert [f.properties["Source"] for f in found] == ["US Census"] and found[0].properties["Locality verified"]


async def test_an_exact_building_returns_without_waiting_for_slower_providers(monkeypatch):
    monkeypatch.setattr(surface, "place_search", provider([osm_house()]))
    monkeypatch.setattr(routes, "nominatim_places", provider([], delay=5))
    monkeypatch.setattr(addresses, "census_places", provider([census_house()], delay=5))
    started = asyncio.get_running_loop().time()
    found, _ = await routes.remote_places(None, QUERY)
    assert asyncio.get_running_loop().time() - started < 1 and found[0].properties["Pin"] == addresses.EXACT


async def test_unconfirmed_choices_list_exact_buildings_first(monkeypatch):
    monkeypatch.setattr(surface, "place_search", provider([osm_house()]))
    monkeypatch.setattr(routes, "nominatim_places", provider([]))
    monkeypatch.setattr(addresses, "census_places", provider([census_house()]))
    found, _ = await routes.remote_places(None, "6600 McKinney Ranch Pkwy", near=(33.2, -96.7))
    assert [f.properties["Pin"] for f in found] == [addresses.EXACT, addresses.ESTIMATED]


async def test_census_is_asked_only_for_full_us_addresses(monkeypatch):
    asked = []
    monkeypatch.setattr(surface, "place_search", provider([]))
    monkeypatch.setattr(routes, "nominatim_places", provider([]))
    monkeypatch.setattr(addresses, "census_places", provider([], calls=asked))
    await routes.remote_places(None, "10 Downing Street, London, United Kingdom")
    await routes.remote_places(None, QUERY, suggest=True)
    await routes.remote_places(None, "Dallas", near=(32.8, -96.8))
    assert not asked
    await routes.remote_places(None, "221 Baker Street", near=(40.7, -74.0))
    assert asked == [("221 Baker Street", (40.7, -74.0))]


async def test_every_provider_failing_reads_as_an_outage(monkeypatch):
    monkeypatch.setattr(surface, "place_search", provider(FeedError("down")))
    monkeypatch.setattr(routes, "nominatim_places", provider(TimeoutError()))
    monkeypatch.setattr(addresses, "census_places", provider(FeedError("down")))
    assert await routes.remote_places(None, QUERY) == ([], "The place search services did not answer. Try again in a moment.")


# --- the route -------------------------------------------------------------------------------------------

def test_census_finds_a_house_openstreetmap_lacks(app_with, no_bundled):
    client = app_with(("GET", r"photon\.komoot\.io", answer({"features": [photon_street()]})),
                      ("GET", r"nominatim", answer([])),
                      ("GET", CENSUS_ROUTE, answer(census(census_match()))))
    found, = client.get("/api/v1/places", params={"q": QUERY}).json()
    props = found["properties"]
    assert props["Source"] == "US Census" and props["Pin"] == addresses.ESTIMATED and props["Locality verified"]
    assert found["geometry"]["coordinates"] == [-96.6996, 33.1572]


def test_the_view_reaches_the_geocoders_and_the_cache(app_with, no_bundled):
    client = app_with(("GET", r"photon\.komoot\.io", answer({"features": [photon_street("Main Street")]})),
                      ("GET", r"nominatim", answer([])))
    for near in ("33.21,-96.71", "33.24,-96.68", "40.71,-74.01"):
        assert client.get("/api/v1/places", params={"q": "Main Street", "near": near}).status_code == 200
    photon = [call.request.url.params for call in client.calls if "photon" in call.request.url.host]
    # The first two round to the same tenth of a degree, so the second is served from the cache.
    assert [(p["lat"], p["lon"]) for p in photon] == [("33.2", "-96.7"), ("40.7", "-74.0")]


def test_no_census_call_without_a_us_sign(app_with, no_bundled):
    client = app_with(("GET", r"photon\.komoot\.io", answer({"features": []})), ("GET", r"nominatim", answer([])))
    assert client.get("/api/v1/places", params={"q": "221 Baker Street, London", "near": "51.52,-0.16"}).status_code == 404
    assert not [call for call in client.calls if "census" in call.request.url.host]


def test_overture_addresses_are_labelled_exact(app_with, no_bundled, monkeypatch):
    road = photon_street("Pennsylvania Avenue Northwest", -77.036, 38.897)
    client = app_with(("GET", r"photon\.komoot\.io", answer({"features": [road]})), ("GET", r"nominatim", answer([])),
                      ("GET", CENSUS_ROUTE, answer(census())))
    tile = point(-77.0365, 38.8976, "1600 Pennsylvania Avenue Northwest", "Washington, 20500, US",
                 street="Pennsylvania Avenue Northwest", address="1600 Pennsylvania Avenue Northwest")

    async def nearby(*_args):
        return [tile]
    monkeypatch.setattr(places, "overture_addresses", nearby)
    found, = client.get("/api/v1/places", params={"q": "1600 Pennsylvania Ave NW, Washington 20500"}).json()
    assert found["properties"]["Source"] == "Overture Maps" and found["properties"]["Pin"] == addresses.EXACT


def test_census_rows_survive_json_round_trip():
    row = census_house()
    assert json.loads(row.model_dump_json())["properties"]["House number"] == "6600"
