"""Aircraft types by ICAO address: remembered from adsb.lol rows and adsbdb answers, looked up within a budget,
and put on OpenSky's worldwide features (with OpenSky's emitter category, so helicopters show as such)."""

import json
import time

import httpx
import pytest

from app.services import aircraft_types as types
from app.services.feeds import aviation
from tests.feedkit import answer, run

ADSBDB = r"api\.adsbdb\.com/v0/aircraft/"


def adsbdb(icao_type="EC45", registration="D-HOAE", manufacturer="Airbus Helicopters", kind="EC 145"):
    return {"response": {"aircraft": {"icao_type": icao_type, "registration": registration,
                                      "manufacturer": manufacturer, "type": kind}}}


def test_rows_are_remembered_and_cleaned():
    changed = types.remember_rows([
        {"hex": "3D0F9C", "t": "ec45", "r": "D-HOAE", "desc": "AIRBUS HELICOPTERS EC-145"},
        {"hex": "abc", "t": "A320"},          # not an address
        {"hex": "4ca7b5", "t": "A320 NEO"},   # not a type code
        {"hex": "4ca7b6"},                    # no type
        "junk",
    ])
    assert changed == 1
    assert types.known("3d0f9c") == {"type": "EC45", "registration": "D-HOAE", "name": "AIRBUS HELICOPTERS EC-145"}
    assert types.known("4ca7b5") is None and types.known("nothex") is None
    # The same type again within a day is not a change.
    assert types.remember_rows([{"hex": "3d0f9c", "t": "EC45"}]) == 0


def test_saved_to_disk_and_read_back(tmp_path):
    types.remember_rows([{"hex": "a1b2c3", "t": "B738", "r": "N1"}])  # no running loop: written at once
    saved = json.loads(types.CACHE_PATH.read_text())
    assert saved["a1b2c3"]["type"] == "B738"
    types.reset_for_tests(types.CACHE_PATH)
    assert types.known("A1B2C3")["type"] == "B738"


def test_unreadable_cache_starts_empty():
    types.CACHE_PATH.write_text("{not json")
    assert types.known("a1b2c3") is None
    types.reset_for_tests(types.CACHE_PATH)
    types.CACHE_PATH.write_text("[1, 2]")
    assert types.known("a1b2c3") is None


def test_stale_entries_expire():
    types.remember_details("a1b2c3", adsbdb())
    types._load()["a1b2c3"]["at"] = time.time() - types.FOUND_S - 1
    assert types.known("a1b2c3") is None


def test_unknown_address_is_remembered_as_unknown():
    types.remember_details("a1b2c3", None)
    assert types.known("a1b2c3") is None
    assert types._fresh(types._load()["a1b2c3"])
    types._load()["a1b2c3"]["at"] = time.time() - types.MISSING_S - 1
    assert not types._fresh(types._load()["a1b2c3"])


def test_table_is_capped(monkeypatch):
    monkeypatch.setattr(types, "MAX_ENTRIES", 3)
    types.remember_rows([{"hex": f"a0000{i}", "t": "C172"} for i in range(5)])
    assert list(types._load()) == ["a00002", "a00003", "a00004"]


async def test_lookup_asks_adsbdb_and_remembers(feed):
    def upstream(request):
        address = request.url.path.rsplit("/", 1)[-1]
        return {"aaaaaa": answer(adsbdb()), "bbbbbb": answer({"response": "unknown aircraft"}, 404)}.get(
            address, answer(status=503))

    result, calls = await run(types.lookup, feed, ["AAAAAA", "bbbbbb", "cccccc", "zz", "aaaaaa"],
                              routes=[("GET", ADSBDB, upstream)])
    assert result == {"aaaaaa": {"type": "EC45", "registration": "D-HOAE", "name": "Airbus Helicopters EC 145"},
                      "bbbbbb": None, "cccccc": None}
    assert len(calls.calls) == 3
    # Found and not-found answers are remembered; the 503 is asked again.
    again, calls = await run(types.lookup, feed, ["aaaaaa", "bbbbbb", "cccccc"], routes=[("GET", ADSBDB, upstream)])
    assert again["aaaaaa"]["type"] == "EC45" and again["bbbbbb"] is None
    assert [str(c.request.url).rsplit("/", 1)[-1] for c in calls.calls] == ["cccccc"]


@pytest.mark.parametrize("trouble", [
    lambda request: (_ for _ in ()).throw(httpx.ReadTimeout("slow", request=request)),
    lambda request: httpx.Response(429, text="Too Many Requests"),
    lambda request: httpx.Response(200, text="<html>oops</html>"),
    lambda request: httpx.Response(200, json=["not", "a", "dict"]),
])
async def test_lookup_survives_upstream_trouble(feed, trouble):
    result, _ = await run(types.lookup, feed, ["aaaaaa"], routes=[("GET", ADSBDB, trouble)])
    assert result == {"aaaaaa": None}


async def test_lookup_keeps_to_its_budget(feed, monkeypatch):
    monkeypatch.setattr(types, "LOOKUPS_PER_MINUTE", 2)
    result, calls = await run(types.lookup, feed, ["a00001", "a00002", "a00003"],
                              routes=[("GET", ADSBDB, answer(adsbdb("C172")))])
    assert len(calls.calls) == 2 and result["a00003"] is None
    assert sum(1 for value in result.values() if value) == 2


async def test_lookup_caps_each_request(feed, monkeypatch):
    monkeypatch.setattr(types, "MAX_PER_REQUEST", 2)
    result, _ = await run(types.lookup, feed, ["a00001", "a00002", "a00003"],
                          routes=[("GET", ADSBDB, answer(adsbdb("C172")))])
    assert list(result) == ["a00001", "a00002"]


def opensky_row(address="3d0f9c", category=8):
    now = int(time.time())
    row = [address, "NHC47   ", "Germany", now, now, 7.9, 54.1, 400.0, False, 50.0, 347.0, 0.0, None, 420.0,
           "1000", False, 0]
    return row + [category] if category is not None else row


def test_opensky_category_and_remembered_type():
    now = time.time()
    helicopter = aviation.estimated_aircraft(opensky_row(), now)
    assert helicopter.properties["Category"] == "A7" and helicopter.properties.get("Type") is None
    types.remember_rows([{"hex": "3d0f9c", "t": "EC45", "r": "D-HOAE", "desc": "Airbus Helicopters H145"}])
    typed = aviation.estimated_aircraft(opensky_row(), now)
    assert typed.properties["Type"] == "EC45" and typed.properties["Registration"] == "D-HOAE"
    assert typed.properties["subtitle"].startswith("Airbus Helicopters H145")
    # Rows without the extended field, or with a number OpenSky reserves, carry no category.
    assert aviation.estimated_aircraft(opensky_row(category=None), now).properties.get("Category") is None
    assert aviation.estimated_aircraft(opensky_row(category=13), now).properties.get("Category") is None
    assert aviation.estimated_aircraft(opensky_row(category="8"), now).properties.get("Category") is None
    assert {aviation.OPENSKY_CATEGORY[n] for n in (2, 6, 14, 20)} == {"A1", "A5", "B6", "C5"}


def test_opensky_asks_for_the_extended_states():
    assert "extended=1" in aviation.OPENSKY_URL


async def test_details_remember_the_type(feed):
    result, calls = await run(aviation.aircraft_details, feed, "3d0f9c", routes=[("GET", ADSBDB, answer(adsbdb()))])
    assert result["type_code"] == "EC45" and result["details"]["Registration"] == "D-HOAE"
    assert "photo" not in result  # the browser asks Planespotters itself
    assert [c.request.url.host for c in calls.calls] == ["api.adsbdb.com"]
    assert types.known("3d0f9c")["type"] == "EC45"


async def test_details_of_an_unknown_aircraft(feed):
    result, _ = await run(aviation.aircraft_details, feed, "a1b2c3", routes=[("GET", ADSBDB, answer({"response": "unknown aircraft"}, 404))])
    assert result["type_code"] is None and result["details"] == {}


@pytest.mark.parametrize("trouble", [answer(status=503), answer("<html>down</html>")])
async def test_details_report_adsbdb_trouble(feed, trouble):
    with pytest.raises(aviation.FeedError, match="adsbdb"):
        await run(aviation.aircraft_details, feed, "a1b2c3", routes=[("GET", ADSBDB, trouble)])


def test_types_route(app_with):
    client = app_with(("GET", ADSBDB, answer(adsbdb("R44", "G-ABCD", "Robinson", "R44 Raven"))))
    data = client.get("/api/v1/aircraft/types", params={"hex": "aaaaaa,zzz"}).json()
    assert data == {"aaaaaa": {"type": "R44", "registration": "G-ABCD", "name": "Robinson R44 Raven"}}
    assert client.get("/api/v1/aircraft/types", params={"hex": ",,,,,,"}).status_code == 422
    assert client.get("/api/v1/aircraft/types").status_code == 422


def test_every_aircraft_says_when_it_was_there():
    """The browser moves it on from that moment, so an answer from a cache does not put it back."""
    from app.services.feeds import world

    now = time.time()
    assert aviation.estimated_aircraft(opensky_row(), now).properties["_at"] == round(now, 1)
    row = {"hex": "abc123", "lat": 1, "lon": 2, "seen_pos": 30}
    for made in (aviation.aircraft(row), world.aircraft_point(row, "x")):
        assert abs(now - 30 - made.properties["_at"]) < 2
    assert abs(now - aviation.aircraft({**row, "seen_pos": None}).properties["_at"]) < 2
