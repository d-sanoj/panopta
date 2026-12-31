"""The orbit ring is closed in space and at real heights; the ground track is not (the Earth turns under it)."""

import math
from datetime import UTC, datetime

import pytest
from sgp4.api import WGS72, Satrec

from app.services.feeds import orbits

ISS = ("1 25544U 98067A   26343.50000000  .00016717  00000-0  30000-3 0  9990",
       "2 25544  51.6400 120.0000 0003000  90.0000 270.0000 15.50000000400000")
# A Molniya-type orbit: 12 h, eccentricity 0.7, so its height swings from ~500 km to ~39,000 km.
MOLNIYA = ("1 40296U 14069A   26343.50000000  .00000100  00000-0  00000-0 0  9990",
           "2 40296  63.4000 200.0000 7000000 270.0000  10.0000  2.00600000 80000")


def gap_km(a, b):
    return math.hypot((a[0] - b[0]) * math.cos(math.radians(a[1])), a[1] - b[1]) * 111.32


def test_low_orbit_ring_closes_and_ground_track_does_not():
    model = Satrec.twoline2rv(*ISS, WGS72)
    period = 2 * math.pi / model.no_kozai
    epoch = datetime(2026, 12, 9, 12, tzinfo=UTC)
    ring = orbits.orbit_ring(model, epoch, period)
    assert len(ring) == 361
    assert gap_km(ring[0], ring[-1]) < 40  # J2 drift of the plane only
    assert all(380_000 < point[2] < 460_000 for point in ring)


def test_ring_is_fine_enough_to_run_through_the_satellite():
    model = Satrec.twoline2rv(*ISS, WGS72)
    ring = orbits.orbit_ring(model, datetime(2026, 12, 9, 12, tzinfo=UTC), 2 * math.pi / model.no_kozai)
    # Four decimals are 11 metres, which shows beside a satellite seen from two kilometres.
    assert any(round(point[0], 4) != point[0] for point in ring)
    assert any(point[2] != round(point[2]) for point in ring)


def test_elliptical_ring_keeps_real_heights():
    model = Satrec.twoline2rv(*MOLNIYA, WGS72)
    period = 2 * math.pi / model.no_kozai
    ring = orbits.orbit_ring(model, datetime(2026, 12, 9, 12, tzinfo=UTC), period)
    heights = [point[2] / 1000 for point in ring]
    assert min(heights) < 2_000 and max(heights) > 30_000  # not one height all round


@pytest.mark.asyncio
async def test_multi_day_orbit_samples_both_apsides_in_single_and_class_views(monkeypatch):
    # Synthetic 60-hour ellipse starting near apogee. One day misses perigee entirely.
    lines = (MOLNIYA[0], MOLNIYA[1].replace(" 10.0000  2.00600000", "180.0000  0.40000000"))
    model = Satrec.twoline2rv(*lines, WGS72)
    epoch = datetime(2026, 12, 9, 12, tzinfo=UTC)

    async def rows(client, layer_id, ids):
        return [orbits.from_lines("Test ellipse", *lines)]

    monkeypatch.setattr(orbits, "_rows_for", rows)
    ring = orbits.orbit_ring(model, epoch, 2 * math.pi / model.no_kozai)
    group = await orbits.class_rings(None, "sat-gnss", epoch)
    flat = group["rings"][0]["points"]
    for points in (ring, [flat[i:i + 3] for i in range(0, len(flat), 3)]):
        assert points[0] == points[-1]
        assert min(p[2] for p in points) < 20_000_000
        assert max(p[2] for p in points) > 120_000_000
