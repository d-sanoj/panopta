"""Class rings: every orbit of a satellite class as a closed ring, thinned evenly for big classes."""

import asyncio
from datetime import UTC, datetime

from app.services.feeds import orbits

ISS = ("ISS (ZARYA)",
       "1 25544U 98067A   26340.50000000  .00016717  00000+0  30000-3 0  9993",
       "2 25544  51.6400 200.0000 0005000  90.0000 270.0000 15.50000000400000")
GPS = ("GPS BIIR-2  (PRN 13)",
       "1 24876U 97035A   26340.50000000  .00000000  00000+0  00000+0 0  9990",
       "2 24876  55.5000 100.0000 0040000 100.0000 260.0000  2.00560000200000")


def test_class_rings_are_closed_and_thinned(monkeypatch):
    async def rows(client, layer_id, ids):
        return [ISS, GPS]
    monkeypatch.setattr(orbits, "_rows_for", rows)
    when = datetime(2026, 12, 6, 12, tzinfo=UTC)
    data = asyncio.run(orbits.class_rings(None, "sat-gnss", when, steps=48))
    assert data["total"] == 2 and data["shown"] == 2
    heights = sorted(ring["alt_km"] for ring in data["rings"])
    assert 350 < heights[0] < 500 and 19000 < heights[1] < 21000
    for ring in data["rings"]:
        points = ring["points"]
        assert len(points) == 49 * 3
        # One period with Earth frozen: the ring closes on itself (first and last sample nearly coincide).
        assert abs(points[0] - points[-3]) < 3 and abs(points[1] - points[-2]) < 3
    thin = asyncio.run(orbits.class_rings(None, "sat-gnss", when, steps=24, limit=1))
    assert thin["total"] == 2 and thin["shown"] == 1
