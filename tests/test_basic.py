"""Search without an AI (app/services/basic.py): places and one layer's switch, and nothing else."""

import ast
import inspect

import pytest

from app.services import basic, model
from app.services.feeds.geo import point
from app.services.feeds.http import FeedError


async def look(text, rows=(), down=None):
    asked = []

    async def find(name):
        asked.append(name)
        if down:
            raise FeedError(down)
        return list(rows)
    return await basic.search(text, find), asked


@pytest.mark.parametrize("text", [
    "show me flights in india and Japan only", "Show flights in India and Japan only", "flights in India and Japan",
    "turn on aircraft above 30,000 feet", "turn off flights and show fires", "turn on satellites and earthquakes", "turn on everything",
    "Find callsign UAL123", "flight UAL123", "satellite 25544", "Which aircraft is fastest?", "fastest plane", "hospitals near Paris", "airports within 100 km",
    "Directions from Paris to Lyon", "fly to Mount Everest then show ships", "follow it", "undo", "How many earthquakes today", "highlight the first three",
    "<script>alert(1)</script>", '{"steps":[{"do":"undo"}]}', "javascript:alert(1)", "https://example.com/Paris",
    "aircraft over Texas", "compare fires with last week", "play my saved workflow", "ships between Dover and Calais",
])
async def test_a_request_does_nothing_and_goes_to_no_place_service(text):
    found, asked = await look(text)
    assert not asked and found["switch"] is None and found["exact"] is None and found["places"] == []
    assert found["notice"] == model.NOTICE or found["layers"]


@pytest.mark.parametrize(("text", "layer", "on"), [("turn on Earthquakes", "earthquakes", True), ("Turn off Aircraft", "flights", False), ("turn flights on", "flights", True),
                                                   ("switch off the Military aircraft layer.", "military-flights", False), ("TURN ON emsc-quakes", "emsc-quakes", True)])
async def test_a_whole_command_switches_exactly_one_layer(text, layer, on):
    found, asked = await look(text)
    assert found["switch"] == {"layer": layer, "on": on} and not asked and not found["notice"]


async def test_a_bare_layer_name_lists_its_switch_and_does_not_use_it():
    found, asked = await look("earthquakes")
    assert found["layers"][0] == "earthquakes" and found["switch"] is None and found["exact"] is None and not asked


@pytest.mark.parametrize(("text", "title"), [("India", "India"), ("Trinidad and Tobago", "Trinidad and Tobago"), ("Bosnia and Herzegovina", "Bosnia and Herzegovina"),
                                             ("Isle of Man", "Isle of Man"), ("the USA", "United States of America"), ("hyderabad, pakistan", "Hyderabad"), ("Fire Island", "Fire Island")])
async def test_one_place_with_exactly_that_name_is_known_without_a_place_service(text, title):
    found, asked = await look(text)
    assert not asked and found["places"][found["exact"]].properties["title"] == title and found["notice"] is None


async def test_places_that_share_a_name_are_listed_for_the_person_to_choose():
    for text in ("Hyderabad", "Georgia", "Paris"):
        found, _ = await look(text)
        assert found["exact"] is None and len(found["places"]) > 1 and found["places"][0].properties["subtitle"] != found["places"][1].properties["subtitle"]


async def test_coordinates_are_one_place():
    found, asked = await look("27.98, 86.92")
    assert found["exact"] == 0 and found["places"][0].geometry["coordinates"][0] == pytest.approx(86.92) and not asked


async def test_no_match_is_not_a_failed_lookup_and_an_unlike_result_is_dropped():
    nothing, asked = await look("Xyzzyville Heights")
    assert asked == ["Xyzzyville Heights"] and nothing["places"] == [] and nothing["failed"] is None and nothing["notice"] is None
    unlike, _ = await look("Xyzzyville Heights", [point(1, 1, "Bakery", "Shop")])
    assert unlike["places"] == []
    down, _ = await look("Xyzzyville Heights", down="Photon did not answer")
    assert down["failed"] == "The place search failed: Photon did not answer" and down["places"] == []
    near, _ = await look("Xyzzyvile Hights", [point(1, 1, "Xyzzyville Heights", "Village · XX")])
    assert len(near["places"]) == 1 and near["exact"] is None  # a guess is offered, never travelled to


def test_it_cannot_reach_the_assistant_or_its_tools():
    imported = {name.name for node in ast.walk(ast.parse(inspect.getsource(basic))) if isinstance(node, ast.ImportFrom | ast.Import) for name in node.names}
    assert imported <= {"re", "lru_cache", "lookup", "places", "LAYERS", "NOTICE", "SequenceMatcher"}


def test_the_route_needs_no_model_and_the_ask_routes_refuse_without_one(app_with, monkeypatch):
    client = app_with()
    started = []
    monkeypatch.setattr(client.app.state.local_assistant, "start", lambda **_: started.append(1))
    answer = client.get("/api/v1/basic/search", params={"q": "turn on Earthquakes"}).json()
    assert answer["switch"] == {"layer": "earthquakes", "on": True} and answer["status"] == basic.STATUS and not started
    refused = client.post("/api/v1/assistant/turn", json={"messages": [{"role": "user", "text": "turn on earthquakes"}]})
    assert refused.status_code in (404, 503) and model.NOTICE in refused.json()["detail"]
