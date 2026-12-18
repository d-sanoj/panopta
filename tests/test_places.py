"""Offline place search: bundled cities, airports and Wikidata landmarks, plus coordinate formats."""

import pytest

from app.services.grid_coordinates import CoordinateError
from app.services.places import local_places


def first(query, **kwargs):
    results = local_places(query, 3, **kwargs)
    assert results, f"nothing for {query!r}"
    return results[0]


@pytest.mark.parametrize(("query", "lat", "lon"), [
    ("Eiffel Tower", 48.858, 2.294),
    ("Statue of Liberty", 40.689, -74.044),
    ("Apple Park", 37.335, -122.009),
    ("Taj Mahal", 27.175, 78.042),
    ("Charminar", 17.362, 78.475),
    ("Central Park", 40.78, -73.97),
    ("eiffel tower", 48.858, 2.294),  # case-folded
])
def test_landmarks_resolve_offline(query, lat, lon):
    feature = first(query)
    found_lon, found_lat = feature.geometry["coordinates"]
    assert abs(found_lat - lat) < 0.05 and abs(found_lon - lon) < 0.05


def test_city_is_framed_as_a_city_not_a_building():
    paris = first("Paris")
    assert paris.properties["Kind"] == "city"
    assert paris.properties["Zoom"] <= 11


def test_airport_code_is_listed_once():
    results = local_places("DFW", 5)
    near_dfw = [f for f in results if abs(f.geometry["coordinates"][1] - 32.9) < 0.05]
    assert len(near_dfw) == 1 and near_dfw[0].properties["Kind"] == "airport"


def test_near_prefers_the_closer_match():
    texas = first("Paris", near=(33.66, -95.55))
    assert texas.geometry["coordinates"][0] < -90


def test_coordinates_and_grid_references():
    assert first("48.8584, 2.2945").properties["Kind"] == "coordinates"
    lon, lat = first("8FW4V75V+8Q").geometry["coordinates"]  # Eiffel Tower plus code
    assert abs(lat - 48.858) < 0.01 and abs(lon - 2.294) < 0.01
    lon, lat = first("31U DQ 48251 11932").geometry["coordinates"]  # MGRS near the Eiffel Tower
    assert abs(lat - 48.858) < 0.01 and abs(lon - 2.294) < 0.01


def test_short_plus_code_needs_a_reference():
    with pytest.raises(CoordinateError):
        local_places("V75V+8Q")
    lon, lat = first("V75V+8Q Paris").geometry["coordinates"]
    assert abs(lat - 48.858) < 0.01


def test_nonsense_finds_nothing():
    assert local_places("qqzzxxyyw", 5) == []
    assert local_places("", 5) == []


@pytest.mark.parametrize("query", ["Hyderabad, Pakistan", "Hyderabad Pakistan", "hyderabad in pakistan", "Hyderabad, Pakistán", "Hyderabad, باكستان"])
def test_a_country_after_the_name_picks_that_countrys_place(query):
    # The airport's Wikidata alias "Hyderabad, Pakistan Airport" used to win, and the plain name meant India.
    first = local_places(query)[0]
    assert first.properties["title"] == "Hyderabad" and "PK" in first.properties["subtitle"], first.properties
    assert "IN" in local_places("Hyderabad")[0].properties["subtitle"]
    assert "IN" in local_places("Hyderabad, India")[0].properties["subtitle"]


def test_a_country_word_inside_a_name_is_left_alone():
    assert local_places("New Mexico")[0].properties["title"] == "New Mexico"
    assert local_places("Papua New Guinea")[0].properties["title"] == "Papua New Guinea"
    assert "FR" in local_places("Paris France")[0].properties["subtitle"]
    assert "US" in local_places("Springfield in the USA")[0].properties["subtitle"]


def test_a_named_country_with_no_such_place_leaves_it_to_the_place_service():
    # "Georgia" is a country too; Atlanta is not in it, so the search goes on to the place service.
    assert local_places("Atlanta, Georgia") == []
