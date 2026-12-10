"""Sun, Moon and planet positions."""

import math
from datetime import UTC, datetime

from app.services import ephemeris


def test_bodies_and_distances():
    data = ephemeris.positions(datetime(2026, 1, 1, tzinfo=UTC))
    bodies = {body["id"]: body for body in data["bodies"]}
    assert {"sun", "moon", "mercury", "venus", "mars", "jupiter", "saturn", "uranus", "neptune"} <= set(bodies)
    assert 356_000 < bodies["moon"]["distance_km"] < 407_000
    assert 0.98 < bodies["sun"]["distance_au"] < 1.02
    assert 0 <= bodies["moon"]["lit_fraction"] <= 1


def test_bodies_move_over_an_hour():
    moon = next(body for body in ephemeris.positions(datetime(2026, 1, 1, tzinfo=UTC))["bodies"] if body["id"] == "moon")
    a, b = moon["position"], moon["position_1h"]
    angle = math.degrees(math.acos(sum(x * y for x, y in zip(a, b)) / (math.dist(a, [0, 0, 0]) * math.dist(b, [0, 0, 0]))))
    assert 0.3 < angle < 0.8  # the Moon moves about half a degree an hour against the stars
