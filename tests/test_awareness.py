"""Military context: distance and bearing, filtering by radius, and unknown cohorts."""

import asyncio

from app.services import awareness
from app.services.feeds.http import FeedError


def test_distance_and_bearing():
    km, bearing = awareness.distance_bearing(51.5, -1.5, 51.5, -0.5)
    assert 68 < km < 70 and 89 < bearing < 91
    km, bearing = awareness.distance_bearing(0, 0, 1, 0)
    assert 110 < km < 112 and bearing == 0


def test_nearby_filters_sorts_and_keeps():
    features = [
        {"geometry": {"type": "Point", "coordinates": [0, 2]}, "properties": {"title": "far", "Ship type": "Military"}},
        {"geometry": {"type": "Point", "coordinates": [0, 0.5]}, "properties": {"title": "near", "Ship type": "Military"}},
        {"geometry": {"type": "Point", "coordinates": [0, 0.2]}, "properties": {"title": "cargo", "Ship type": "Cargo"}},
        {"geometry": {"type": "Point", "coordinates": [0, 9]}, "properties": {"title": "outside", "Ship type": "Military"}},
        {"geometry": {"type": "LineString", "coordinates": [[0, 0], [1, 1]]}, "properties": {"title": "line"}},
    ]
    rows = awareness.nearby(features, 0, 0, 250, "baltic-ais", keep=lambda p: p.get("Ship type") == "Military")
    assert [row["title"] for row in rows] == ["near", "far"]
    assert rows[0]["bearing"] == 0 and rows[0]["layer"] == "baltic-ais"


class Failing:
    async def snapshot(self, *_):
        raise FeedError("upstream down")

    async def cached(self, *_):
        raise FeedError("Overpass busy")


def test_failed_sources_are_unknown_not_zero():
    data = asyncio.run(awareness.context(Failing(), 51.5, -1.5))
    assert [c["count"] for c in data["cohorts"]] == [None, None, None]
    assert "upstream down" in data["cohorts"][0]["note"]
