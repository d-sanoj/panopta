"""Where a layer's data is (services/overviews.py): the marks and outlines the globe shows from far away."""

import pytest

from app.services import library, overviews
from app.services.feeds.catalog import LAYERS

EVERY = {**LAYERS, **library.LAYERS}
MARKED = [layer.id for layer in EVERY.values() if overviews.needs_spots(layer)]


def test_the_far_view_says_which_part_of_the_world_a_layer_covers():
    area = overviews.area_of(EVERY["library-ar-statewide-imagery"])
    assert area["name"] == "Arkansas, United States"
    assert area["lines"] and all(line[0] == line[-1] for line in area["lines"])
    assert overviews.area_of(EVERY["earthquakes"]) is None


def test_an_outline_keeps_only_the_points_that_shape_it():
    import numpy as np

    square = [[x / 100, 0] for x in range(101)] + [[1, y / 100] for y in range(1, 101)] + [[0, 1]]
    line = overviews.outline(np.array(square))
    assert line[0] == line[-1] and len(line) == 5


@pytest.mark.parametrize("layer_id", MARKED)
async def test_every_layer_that_needs_a_near_view_has_somewhere_to_go_with_its_source_down(layer_id, app_with):
    """Every upstream refuses: the well-known places still stand in."""
    answer = app_with().get(f"/api/v1/layers/{layer_id}/overview")
    assert answer.status_code == 200
    body = answer.json()
    assert body["spots"], layer_id
    for mark in body["spots"]:
        assert mark["name"] and -90 <= mark["lat"] <= 90 and -180 <= mark["lon"] <= 180


def test_no_layer_draws_nothing_from_far_away_without_saying_where_it_is():
    silent = [layer.id for layer in EVERY.values()
              if layer.mode == "data" and layer.local and layer.min_zoom > 0 and layer.id not in MARKED]
    assert silent == []


def test_an_unknown_layer_has_no_overview(app_with):
    assert app_with().get("/api/v1/layers/nothing-here/overview").status_code == 404
