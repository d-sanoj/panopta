"""Satellites numbered above 99,999, spacecraft beyond the orbit lists, and ships docked at a station."""

import asyncio
import math
import os
from datetime import UTC, datetime, timedelta

import httpx
import numpy as np
import pytest

from app.services.feeds import far_spacecraft, orbits
from app.services.feeds.http import FeedError

HEAD = ("OBJECT_NAME,OBJECT_ID,EPOCH,MEAN_MOTION,ECCENTRICITY,INCLINATION,RA_OF_ASC_NODE,ARG_OF_PERICENTER,MEAN_ANOMALY,"
        "EPHEMERIS_TYPE,CLASSIFICATION_TYPE,NORAD_CAT_ID,ELEMENT_SET_NO,REV_AT_EPOCH,BSTAR,MEAN_MOTION_DOT,MEAN_MOTION_DDOT")
LINES = ("ISS (ZARYA)", "1 25544U 98067A   26343.50000000  .00016717  00000+0  30000-3 0  9990",
         "2 25544  51.6400 120.0000 0005000  90.0000 270.0000 15.50000000400000")


def row(name, norad, anomaly=270):
    return f"{name},1998-067A,2026-12-09T12:00:00.000000,15.50,.0005,51.64,120,90,{anomaly},0,U,{norad},999,40000,.3E-3,.16717E-3,0"


def table(*rows):
    return "\r\n".join((HEAD, *rows)) + "\r\n"


# The newer form of the lists ---------------------------------------------------------------------------------------

def test_both_forms_of_one_orbit_give_the_same_place():
    old, [new] = orbits.from_lines(*LINES), orbits.parse_elements(table(row("ISS (ZARYA)", 25544)))
    assert (old.name, old.norad) == (new.name, new.norad) == ("ISS (ZARYA)", 25544)
    jd, fraction = orbits.julian(datetime(2026, 12, 12, 3, 4, 5, tzinfo=UTC))
    assert math.dist(old.model.sgp4(jd, fraction)[1], new.model.sgp4(jd, fraction)[1]) < 1e-3  # km


def test_numbers_of_six_digits_and_more_are_kept():
    rows = orbits.parse_elements(table(row("SOYUZ-MS 29", 100057), row("A LATER ONE", 812345)))
    assert [(element.name, element.norad) for element in rows] == [("SOYUZ-MS 29", 100057), ("A LATER ONE", 812345)]
    jd, fraction = orbits.julian(datetime(2026, 12, 9, 12, tzinfo=UTC))
    assert all(element.model.sgp4(jd, fraction)[0] == 0 for element in rows)


@pytest.mark.parametrize("text", ["", "No GP data found", "GP data has not updated since your last successful download", "<html>busy</html>"])
def test_a_refusal_holds_no_satellites(text):
    assert orbits.parse_elements(text) == []


def test_a_broken_line_takes_nothing_else_with_it():
    rows = orbits.parse_elements("\ufeff" + table(row("ONE", 1), "TWO,1998-067A,2026-12", row("THREE", "x"), row("FOUR", 4)))
    assert [element.name for element in rows] == ["ONE", "FOUR"]


class Upstream:
    """Answers every read with one text, or fails; cached() runs the loader."""

    def __init__(self, text=None):
        self.text, self.asked = text, []

    async def read(self, url, **_):
        self.asked.append(url)
        if self.text is None:
            raise httpx.ConnectError("offline")
        return self.text.encode()

    async def cached(self, _key, _ttl, loader):
        return await loader()


def test_a_group_is_kept_on_disk_and_served_when_celestrak_refuses(tmp_path, monkeypatch):
    monkeypatch.setattr(orbits, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(orbits, "ELEMENTS", {})
    older = tmp_path / "stations.tle"
    older.write_text("\n".join(LINES))
    refusing = Upstream("GP data has not updated since your last successful download")
    assert [element.norad for element in asyncio.run(orbits.group_elements(refusing, "stations"))] == [25544], "the copy in the older form still serves"
    assert older.exists()
    good = Upstream(table(row("SOYUZ-MS 29", 100057)))
    assert [element.norad for element in asyncio.run(orbits.group_elements(good, "stations"))] == [100057]
    assert "FORMAT=CSV" in good.asked[0] and not older.exists() and 100057 in orbits.ELEMENTS
    os.utime(tmp_path / "stations.csv", (0, 0))
    assert [element.norad for element in asyncio.run(orbits.group_elements(Upstream(), "stations"))] == [100057]
    (tmp_path / "stations.csv").unlink()
    with pytest.raises(FeedError, match="no elements"):
        asyncio.run(orbits.group_elements(Upstream(), "stations"))


# Beyond the lists: TESS and James Webb -----------------------------------------------------------------------------

RADIUS, ROUND = 200_000.0, 10.0  # km, days: a plain circle, whose every position is known


def on_circle(jd, start):
    angle, speed = 2 * math.pi * (jd - start) / ROUND, 2 * math.pi * RADIUS / (ROUND * 86400)
    return (RADIUS * math.cos(angle), RADIUS * math.sin(angle), 0.0), (-speed * math.sin(angle), speed * math.cos(angle), 0.0)


def horizons(start, hours=1, count=24 * 20):
    lines = []
    for index in range(count):
        jd = start + index * hours / 24
        position, velocity = on_circle(jd, start)
        lines.append(", ".join([f"{jd:.9f}", "A.D. a day", *(f"{value:.9E}" for value in (*position, *velocity))]) + ",")
    return "header\n$$SOE\n" + "\n".join(lines) + "\n$$EOE\nfooter"


def test_a_table_is_joined_by_smooth_curves(monkeypatch):
    monkeypatch.setattr(far_spacecraft, "of_date", lambda jd, vectors: vectors)
    start = 2461000.5
    track = far_spacecraft.read_table(far_spacecraft.CRAFT[0], horizons(start))
    for jd in (start, start + 3.3337, start + 19.9):
        error, position, velocity = track.sgp4(math.floor(jd), jd - math.floor(jd))
        true, speed = on_circle(jd, start)
        assert error == 0 and math.dist(position, true) < 1 and math.dist(velocity, speed) < 1e-3
    assert track.inclo == pytest.approx(0, abs=1e-6) and track.satnum == 43435
    errors, positions, _ = track.sgp4_array([start - 1, start + 1, start + 99], [0, 0, 0])
    assert errors.tolist() == [1, 0, 1] and np.isnan(positions[0]).all()


def test_the_equator_of_another_day_is_turned_a_little():
    turned = far_spacecraft.of_date(np.array([2451545.0, 2461000.0]), np.array([[1.0, 0, 0], [1.0, 0, 0]]))
    assert turned[0].tolist() == pytest.approx([1, 0, 0])
    assert math.degrees(math.atan2(turned[1][1], turned[1][0])) == pytest.approx(0.332, abs=0.01)  # 46.1 seconds of arc a year
    assert np.linalg.norm(turned[1]) == pytest.approx(1)


@pytest.mark.parametrize("text", ["", "No ephemeris for target", "$$SOE\nnothing, here\n$$EOE", None])
def test_a_table_without_positions_is_refused(text):
    with pytest.raises(FeedError):
        far_spacecraft.read_table(far_spacecraft.CRAFT[0], text)


def test_a_track_is_asked_once_kept_and_served_when_horizons_fails(tmp_path, monkeypatch):
    monkeypatch.setattr(far_spacecraft, "CACHE_DIR", tmp_path)
    today = datetime.now(UTC).timestamp() / 86400 + 2440587.5
    asked = []

    async def answer(_client, _url, params):
        asked.append(params["COMMAND"])
        return {"result": horizons(today - 10)}

    async def silent(*_):
        raise httpx.ConnectError("offline")

    client, craft = Upstream(), far_spacecraft.CRAFT[0]
    monkeypatch.setattr(far_spacecraft, "read_jpl", answer)
    asyncio.run(far_spacecraft.track(client, craft))
    asyncio.run(far_spacecraft.track(client, craft))
    assert asked == ["'-95'"], "the second time the copy on disk is fresh"
    os.utime(tmp_path / f"{craft.norad}.json", (0, 0))
    monkeypatch.setattr(far_spacecraft, "read_jpl", silent)
    assert asyncio.run(far_spacecraft.track(client, craft)).satnum == craft.norad
    found = asyncio.run(far_spacecraft.tracks(client))
    assert [one.name for one, _track in found] == ["TESS"], "the one that is missing leaves the other"


def test_the_far_ones_stand_among_the_working_satellites(monkeypatch):
    now = datetime.now(UTC)
    track = far_spacecraft.read_table(far_spacecraft.CRAFT[0], horizons(now.timestamp() / 86400 + 2440587.5 - 10))

    async def rows(*_):
        return [orbits.Element("TESS", 43435, track)]

    async def sizes(_client):
        return {}
    monkeypatch.setattr(orbits, "_rows_for", rows)
    monkeypatch.setattr(orbits.satcat, "table", sizes)
    [feature], _note = asyncio.run(orbits.satellite_class(None, layer_id=orbits.UNGROUPED))
    assert "Moon" in feature.properties["Orbit"] and "Horizons" in feature.properties["Position source"]
    assert feature.properties["Altitude (km)"] == pytest.approx(RADIUS - 6378, abs=30)
    placed = asyncio.run(orbits.positions_at(None, orbits.UNGROUPED, now + timedelta(hours=1), ahead=60))
    assert placed["ids"] == [43435]


# Docked ships ------------------------------------------------------------------------------------------------------

def test_docked_ships_and_modules_name_their_station_and_it_names_the_ships(monkeypatch):
    elements = orbits.parse_elements(table(row("ISS (ZARYA)", 25544), row("SOYUZ-MS 29", 100057), row("CYGNUS NG-25", 101527), row("POISK", 36086),
                                           row("CSS (TIANHE)", 48274, 100), row("A CUBESAT", 66906, 90)))

    async def rows(*_):
        return elements

    async def sizes(_client):
        return {}
    monkeypatch.setattr(orbits, "_rows_for", rows)
    monkeypatch.setattr(orbits.satcat, "table", sizes)
    features, _note = asyncio.run(orbits.satellite_class(None, layer_id="sat-stations"))
    by = {feature.properties["NORAD ID"]: feature.properties for feature in features}
    assert by[25544]["Docked here"] == "CYGNUS NG-25, SOYUZ-MS 29"
    assert by[25544]["_docked"] == [{"norad": 101527, "title": "CYGNUS NG-25"}, {"norad": 100057, "title": "SOYUZ-MS 29"}]
    assert by[100057]["Docked at"] == by[36086]["Part of"] == "International Space Station" and by[100057]["_docked_at"] == 25544
    assert "Docked here" not in by[48274] and not {"Docked at", "Part of", "_docked_at"} & set(by[66906])
