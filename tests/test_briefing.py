"""Pressure levels and wind components for the cockpit briefing."""

from app.services.briefing import components, nearest_level, pressure_at


def test_standard_atmosphere():
    assert round(pressure_at(0)) == 1013
    assert 260 < pressure_at(32000) < 280
    assert nearest_level(35000) == 250
    assert nearest_level(5000) == 850
    assert nearest_level(-500) == 1000


def test_wind_components():
    assert components(270, 50, 270) == (50, 0)     # straight on the nose
    assert components(90, 50, 270) == (-50, 0)     # straight behind
    head, cross = components(360, 40, 270)          # from the right of a westbound track
    assert head == 0 and cross == 40
    assert components(None, 10, 90) == (None, None)
