"""Class rings: every orbit of a satellite class as a closed ring, thinned evenly for big classes."""

import asyncio
from datetime import UTC, datetime

import pytest

from app.services.feeds import orbits
from app.services.feeds.http import FeedError

ISS = orbits.from_lines(*(ISS_LINES := ("ISS (ZARYA)",
       "1 25544U 98067A   26340.50000000  .00016717  00000+0  30000-3 0  9993",
       "2 25544  51.6400 200.0000 0005000  90.0000 270.0000 15.50000000400000")))
GPS = orbits.from_lines(*(GPS_LINES := ("GPS BIIR-2  (PRN 13)",
       "1 24876U 97035A   26340.50000000  .00000000  00000+0  00000+0 0  9990",
       "2 24876  55.5000 100.0000 0040000 100.0000 260.0000  2.00560000200000")))


@pytest.mark.asyncio
async def test_ungrouped_satellites_exclude_catalogued_ids_across_views(feed, monkeypatch):
    def numbered(identifier):
        return orbits.from_lines("Test object", f"1 {identifier}{ISS_LINES[1][7:]}", f"2 {identifier}{ISS_LINES[2][7:]}")

    renamed_gps = GPS._replace(name="Renamed GPS")
    visual, classified, other = (numbered(identifier) for identifier in ("30001", "30002", "A0003"))
    groups = {"active": [ISS, renamed_gps, visual, classified, other], "gnss": [GPS], "visual": [visual]}

    async def group_elements(client, group):
        return groups.get(group, [])

    async def amateur_elements(client):
        return [classified]

    async def sizes(client):
        return {}

    monkeypatch.setattr(orbits, "group_elements", group_elements)
    monkeypatch.setattr(orbits, "amateur_elements", amateur_elements)
    async def no_tracks(client):
        return []

    monkeypatch.setattr(orbits.satcat, "table", sizes)
    monkeypatch.setattr(orbits.far_spacecraft, "tracks", no_tracks)
    assert await orbits._rows_for(feed, orbits.UNGROUPED, []) == [other]
    points, _ = await orbits.satellite_class(feed, layer_id=orbits.UNGROUPED)
    assert [point.properties["NORAD ID"] for point in points] == [100003]
    rings = await orbits.class_rings(feed, orbits.UNGROUPED, datetime(2026, 12, 6, tzinfo=UTC))
    assert rings["total"] == 1


@pytest.mark.asyncio
async def test_ungrouped_does_not_publish_unverified_membership(feed, monkeypatch):
    async def group_elements(client, group):
        if group == "weather":
            raise FeedError("Weather unavailable.")
        return [ISS]

    async def amateur_elements(client):
        return []

    monkeypatch.setattr(orbits, "group_elements", group_elements)
    monkeypatch.setattr(orbits, "amateur_elements", amateur_elements)
    with pytest.raises(FeedError, match="membership is temporarily unavailable"):
        await orbits.ungrouped_elements(feed)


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
