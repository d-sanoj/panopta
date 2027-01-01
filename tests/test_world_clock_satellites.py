"""Satellite positions at another time (the world clock): vectorised SGP4 agrees with one-at-a-time SGP4."""

import asyncio
import math
from datetime import UTC, datetime, timedelta

import pytest

from app.services.feeds import orbits

ISS = ("ISS (ZARYA)",
       "1 25544U 98067A   26343.50000000  .00016717  00000+0  30000-3 0  9990",
       "2 25544  51.6400 120.0000 0005000  90.0000 270.0000 15.50000000400000")
HUBBLE = ("HST",
          "1 20580U 90037B   26343.50000000  .00001000  00000+0  50000-4 0  9990",
          "2 20580  28.4700 200.0000 0002500 100.0000 260.0000 15.10000000700000")


@pytest.fixture(autouse=True)
def known_elements(monkeypatch):
    monkeypatch.setitem(orbits.ELEMENTS, 25544, orbits.from_lines(*ISS))
    monkeypatch.setitem(orbits.ELEMENTS, 20580, orbits.from_lines(*HUBBLE))


def one_at_a_time(row, when):
    model = orbits.Satrec.twoline2rv(row[1], row[2], orbits.WGS72)
    jd, fraction = orbits.julian(when)
    _error, position, _velocity = model.sgp4(jd, fraction)
    lat, lon, alt = orbits.geodetic(position, orbits.gmst(jd, fraction))
    return lon, lat, alt


def test_positions_match_single_sgp4_now_and_ahead():
    when = datetime.now(UTC) - timedelta(hours=6)
    out = asyncio.run(orbits.positions_at(None, "iss", when, ahead=60, ids=[25544, 20580]))
    assert out["ids"] == [25544, 20580] and out["ahead"] == 60
    for index, row in enumerate((ISS, HUBBLE)):
        for key, moment in (("now", when), ("next", when + timedelta(seconds=60))):
            lon, lat, alt = one_at_a_time(row, moment)
            got = out[key][index * 3:index * 3 + 3]
            assert math.isclose(got[0], lon, abs_tol=1e-3) and math.isclose(got[1], lat, abs_tol=1e-3)
            assert math.isclose(got[2], alt, abs_tol=0.2)


def test_positions_refuse_times_far_from_now():
    with pytest.raises(ValueError):
        asyncio.run(orbits.positions_at(None, "iss", datetime.now(UTC) + timedelta(days=40), ids=[25544]))


def test_route_checks_its_inputs(app_client):
    now = datetime.now(UTC).timestamp()
    assert app_client.get("/api/v1/satellites/positions", params={"layer": "iss", "t": now}).status_code == 422
    assert app_client.get("/api/v1/satellites/positions", params={"layer": "iss", "t": 1, "ids": "25544"}).status_code == 422
    answer = app_client.get("/api/v1/satellites/positions", params={"layer": "iss", "t": now, "ids": "25544,20580"})
    assert answer.status_code == 200 and answer.json()["ids"] == [25544, 20580]
    # Unknown satellites and no network: a readable 502, not a crash.
    missing = app_client.get("/api/v1/satellites/positions", params={"layer": "iss", "t": now, "ids": "99999"})
    assert missing.status_code == 502 and missing.json()["detail"]
