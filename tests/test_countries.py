"""People by country: the World Bank's figures on Panopta's own outlines."""

import re

import pytest

from feedkit import answer, by_title, run, valid
from app.services.feeds import countries
from app.services.feeds.http import FeedError


def bank(values, year="2025"):
    return answer([{"page": 1, "total": len(values)}, [{"countryiso3code": code, "date": year, "value": value} for code, value in values.items()]])


def routes(heads, **others):
    rest = {"EN.POP.DNST": {"IND": 488.02, "SSD": 18}, "SP.POP.GROW": {"IND": 0.891}, "SP.URB.TOTL.IN.ZS": {"IND": 35.7}, **others}
    return [("GET", re.escape(key) + r"\?", one if hasattr(one, "status_code") else bank(one)) for key, one in {countries.HEADS: heads, **rest}.items()]


async def test_each_country_carries_its_figures_on_its_own_outline(feed):
    heads = {"IND": 1463865525, "SSD": 12188788, "PSE": 5400000, "MCO": 38341, "WLD": 8.2e9, "": 5, "TON": None}
    (features, note), router = await run(countries.population, feed, routes=routes(heads))
    found = by_title(valid(features, 4))
    assert set(found) == {"India", "South Sudan", "Palestine", "Monaco"}  # "the world" is no country, and Tonga has no figure
    india = found["India"].properties
    assert india["Population"] == 1463865525 and india["Rank"] == 1 and india["subtitle"] == "1.46 billion people" and india["Year"] == "2025"
    assert india["People per km²"] == 488.0 and india["Growth in a year (%)"] == 0.89 and india["Living in towns (%)"] == 35.7
    assert "Growth in a year (%)" not in found["Monaco"].properties and found["Monaco"].properties["subtitle"] == "38,341 people"
    assert india["_tint"] != found["Monaco"].properties["_tint"]
    for feature in features:
        assert all(ring[0] == ring[-1] and len(ring) > 3 for polygon in feature.geometry["coordinates"] for ring in polygon)
    assert "Taiwan" in note and "did not arrive" not in note and len(router.calls) == 4


def test_neighbors_share_their_border_points():
    outlines = {name: countries.outline(parts) for _, name, parts in countries.geography.country_outlines() if name in ("France", "Germany")}
    france, germany = ({tuple(spot) for polygon in shape["coordinates"] for spot in polygon[0]} for shape in outlines.values())
    assert len(france & germany) > 10


async def test_a_missing_side_figure_is_said_and_missing_heads_are_an_error(feed):
    (features, note), _ = await run(countries.population, feed, routes=routes({"IND": 5}, **{"SP.POP.GROW": answer("<html>", 503)}))
    assert len(features) == 1 and "did not arrive" in note


@pytest.mark.parametrize("heads", [answer("<html>busy</html>", 200), answer([{"message": [{"id": "120"}]}]), answer({}, 503), bank({"WLD": 1})])
async def test_no_head_counts_is_a_readable_error(feed, heads):
    with pytest.raises(FeedError):
        await run(countries.population, feed, routes=routes(heads))
