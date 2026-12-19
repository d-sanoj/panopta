"""The shared helpers behind the new open-data layers, and the aviation hazard and glider feeds."""

import json
from datetime import UTC, datetime

import pytest

from feedkit import answer, by_title, run, valid
from app.services.feeds import aviation_hazards as awc
from app.services.feeds import datasets
from app.services.feeds.http import FeedError


# --- Helpers ----------------------------------------------------------------------------------------------

@pytest.mark.parametrize("value", ["1", "true", "YES", " on "])
def test_switched_on_accepts_the_usual_yes_words(monkeypatch, value):
    monkeypatch.setenv("SOME_SOURCE_ENABLED", value)
    assert datasets.switched_on("SOME_SOURCE_ENABLED")


@pytest.mark.parametrize("value", ["", "0", "no", "false", "maybe"])
def test_switched_on_is_off_by_default(monkeypatch, value):
    monkeypatch.setenv("SOME_SOURCE_ENABLED", value)
    assert not datasets.switched_on("SOME_SOURCE_ENABLED")


def test_table_skips_comments_and_reads_columns_by_folded_name():
    rows = datasets.table("# made by a script\n# another note\nName,Lat (deg),Lon\nA,1.5,2\nB,3,4\n")
    assert [row["Name"] for row in rows] == ["A", "B"]
    assert datasets.column(rows[0], "lat_deg", "latitude") == "1.5"
    assert datasets.column(rows[0], "nothing") is None


def test_box_and_nearest_find_the_closest_items_first():
    west, south, east, north = datasets.box(50, 10, 111.32)
    assert south == pytest.approx(49) and north == pytest.approx(51)
    assert east - west > 2  # a degree of longitude is shorter at 50°N
    items = [(50.5, 10.0, "half"), (50.1, 10.0, "near"), (55, 10, "far"), (None, 1, "broken")]
    assert [item[2] for item in datasets.nearest(items, 50, 10, 100, 5)] == ["near", "half"]
    assert [item[2] for item in datasets.nearest(items, 50, 10, 100, 1)] == ["near"]


def test_distance_matches_a_known_pair():
    # London to Paris is about 344 km.
    assert datasets.distance_km(51.5074, -0.1278, 48.8566, 2.3522) == pytest.approx(343.5, abs=2)


@pytest.mark.parametrize("value, expected", [
    ("2026-12-13T10:20:30Z", "2026-12-13T10:20:30Z"),
    ("2026-12-13 10:20:30", "2026-12-13T10:20:30Z"),
    ("2026-12-13T10:20:30+09:00", "2026-12-13T01:20:30Z"),
    (1797152400, "2026-12-13T09:00:00Z"),
    (1797152400000, "2026-12-13T09:00:00Z"),
    ("2026-12-13", "2026-12-13T00:00:00Z"),
])
def test_parse_time_reads_every_form_providers_use(value, expected):
    assert datasets.iso(datasets.parse_time(value)) == expected


@pytest.mark.parametrize("value", [None, "", "not a date", float("nan")])
def test_parse_time_gives_none_for_rubbish(value):
    assert datasets.parse_time(value) is None


def test_sidereal_time_matches_the_almanac():
    # At J2000.0 (2000-01-01 12:00 UT) Greenwich mean sidereal time is 280.46°.
    assert datasets.gmst_degrees(datetime(2000, 1, 1, 12, tzinfo=UTC)) == pytest.approx(280.4606, abs=1e-3)


def test_subsolar_point_follows_the_seasons():
    lon, lat = datasets.subsolar(datetime(2026, 6, 21, 12, tzinfo=UTC))
    assert lat == pytest.approx(23.44, abs=0.1)
    assert abs(lon) < 5  # near Greenwich at noon UT
    _, december = datasets.subsolar(datetime(2026, 12, 21, 12, tzinfo=UTC))
    assert december == pytest.approx(-23.44, abs=0.1)
    _, march = datasets.subsolar(datetime(2026, 3, 20, 12, tzinfo=UTC))
    assert abs(march) < 0.5


def test_overhead_wraps_longitude():
    lon, lat = datasets.overhead(10, 95, datetime(2000, 1, 1, 12, tzinfo=UTC))
    assert -180 <= lon < 180 and lat == 90


@pytest.mark.parametrize("locator, lon, lat", [
    ("JN58", 11.0, 48.5), ("FN31pr", -72.708, 41.729), ("IO91wm", -0.125, 51.521), ("AA", -170, -85),
])
def test_maidenhead_gives_the_square_center(locator, lon, lat):
    found = datasets.maidenhead(locator)
    assert found[0] == pytest.approx(lon, abs=0.01) and found[1] == pytest.approx(lat, abs=0.01)


@pytest.mark.parametrize("locator", ["", "J", "ZZ", "JN5", "JNx8", "JN58zz", None])
def test_maidenhead_rejects_bad_locators(locator):
    assert datasets.maidenhead(locator) is None


def test_budget_refuses_a_burst_and_recovers():
    now = [0.0]
    budget = datasets.Budget(2, 60, clock=lambda: now[0])
    assert budget.take() and budget.take() and not budget.take()
    now[0] = 61
    assert budget.take()


async def test_read_text_gunzips_and_refuses_error_pages(feed):
    import gzip

    text, _ = await run(datasets.read_text, feed, "https://data.example/a.csv",
                        routes=[("GET", r"data\.example", answer(gzip.compress(b"a,b\n1,2\n")))])
    assert text == "a,b\n1,2\n"
    with pytest.raises(FeedError):
        await run(datasets.read_text, feed, "https://data.example/b.csv",
                  routes=[("GET", r"data\.example", answer("<!DOCTYPE html><html>sorry</html>"))])


# --- Aviation Weather Center --------------------------------------------------------------------------------

SQUARE = [{"lat": 10, "lon": 10}, {"lat": 10, "lon": 11}, {"lat": 11, "lon": 11}, {"lat": 11, "lon": 10}]


def test_ring_closes_and_drops_bad_vertices():
    assert awc.ring(SQUARE)[0] == awc.ring(SQUARE)[-1]
    assert len(awc.ring(SQUARE)) == 5
    assert awc.ring([{"lat": "10.5", "lon": "-20"}, {"lat": 11, "lon": -20}, {"lat": 11, "lon": -21}])[0] == [-20.0, 10.5]
    assert awc.ring([{"lat": 10, "lon": 10}, {"lat": 95, "lon": 10}, "junk", {"lat": 11, "lon": 11}]) is None
    assert awc.ring(None) is None


@pytest.mark.parametrize("low, high, text", [
    (0, 24000, "surface to FL240"), (10000, None, "from 10,000 ft"), (None, 35000, "up to FL350"), (None, None, None),
])
def test_flight_levels_read_like_a_pilot_says_them(low, high, text):
    assert awc.flight_levels(low, high) == text


async def test_sigmets_combine_three_products(feed):
    world = [{"hazard": "TURB", "firName": "SHANWICK", "coords": SQUARE, "base": 25000, "top": 37000,
              "validTimeFrom": 1797150000, "validTimeTo": 1797160000, "dir": "E", "spd": 20, "rawSigmet": "TEXT"}]
    us = [{"hazard": "CONVECTIVE", "airSigmetType": "SIGMET", "coords": SQUARE, "altitudeHi1": 45000}]
    cwa = [{"hazard": "ICE", "cwsu": "ZDV", "coords": SQUARE}, {"hazard": "ICE", "coords": SQUARE[:2]}]

    def reply(request):
        product = request.url.path.rsplit("/", 1)[-1]
        assert request.url.params["format"] == "json"
        return answer({"isigmet": world, "airsigmet": us, "cwa": cwa}[product])

    (features, note), _ = await run(awc.sigmets, feed, routes=[("GET", r"aviationweather\.gov/api/data/", reply)])
    titles = by_title(valid(features, 3))
    turbulence = titles["Turbulence SIGMET · SHANWICK"].properties
    assert turbulence["subtitle"] == "FL250 to FL370" and turbulence["Moving"] == "E at 20 kt"
    assert turbulence["_tint"] == awc.HAZARD_COLORS["TURB"]
    assert "Thunderstorms Sigmet (US)" in titles and "Icing advisory · ZDV" in titles
    assert len(features) == 3  # the two-vertex advisory is dropped
    assert "Not available" not in note


async def test_sigmets_say_which_product_is_missing(feed):
    def reply(request):
        if request.url.path.endswith("/cwa"):
            return answer("<html>down</html>", 502)
        return answer([])

    (features, note), _ = await run(awc.sigmets, feed, routes=[("GET", r"aviationweather\.gov", reply)])
    assert features == [] and "center advisories" in note


async def test_sigmets_fail_readably_when_awc_is_down(feed):
    with pytest.raises(FeedError):
        await run(awc.sigmets, feed, routes=[("GET", r"aviationweather\.gov", answer({"error": "x"}))])


async def test_gairmets_keep_the_current_hour_once(feed):
    strings = [{"lat": "40.0", "lon": "-100.0"}, {"lat": "41.0", "lon": "-100.0"}, {"lat": "41.0", "lon": "-101.0"}]
    data = [{"tag": "1W", "hazard": "ICE", "forecastHour": 0, "coords": strings, "base": "8000", "top": "16000"},
            {"tag": "1W", "hazard": "ICE", "forecastHour": 0, "coords": strings},
            {"tag": "1W", "hazard": "ICE", "forecastHour": 3, "coords": strings}]
    (features, _), _ = await run(awc.gairmets, feed, routes=[("GET", r"gairmet", answer(data))])
    assert len(valid(features)) == 1 and features[0].properties["subtitle"] == "8,000 ft to 16,000 ft"


async def test_pilot_reports(feed):
    data = [{"lat": 40, "lon": -100, "tbInt1": "MOD", "acType": "B738", "fltLvl": "350", "rawOb": "UA /OV"}]
    (features, _), router = await run(awc.pilot_reports, feed, routes=[("GET", r"pirep", answer(data))])
    assert valid(features)[0].properties["title"] == "Turbulence reported by B738"
    assert features[0].properties["subtitle"] == "FL350"
    assert router.calls[0].request.url.params["age"] == "2"
    assert "bbox" in router.calls[0].request.url.params


# --- Open Glider Network ------------------------------------------------------------------------------------

def marker(lat, lon, device, kind="1", cn="X1", reg="D-1234"):
    return f'<m a="{lat},{lon},{cn},{reg},1200,10:20:30,12,270,95,1.5,{kind},RECV,{device},0"/>'


def test_ogn_markers_respect_the_owners_choices():
    xml = "<markers>" + marker(47, 8, "DD1234") + marker(47.1, 8.1, "ABCDEF") + marker(47.2, 8.2, "123ABC", "7") + "</markers>"
    registry = {"DD1234": (True, True, "D-1234", "X1"), "ABCDEF": (False, True, "D-9", ""), "123ABC": (True, False, "D-5", "")}
    features = {feature.properties["title"]: feature for feature in awc.ogn_markers(xml, registry)}
    assert set(features) == {"Glider X1", "Paraglider (anonymous)"}
    assert features["Paraglider (anonymous)"].properties.get("Registration") is None
    assert features["Glider X1"].properties["Speed (km/h)"] == 95


def test_ogn_markers_refuse_non_xml():
    with pytest.raises(FeedError):
        awc.ogn_markers("<html><body>oops", {})


async def test_gliders_ask_for_a_box_and_survive_a_missing_registry(feed):
    xml = "<markers>" + marker(46.5, 7.5, "DD1234") + "</markers>"
    (features, note), router = await run(awc.gliders, feed, 46.5, 7.5, routes=[
        ("GET", r"live\.glidernet\.org", answer(xml)),
        ("GET", r"ddb\.glidernet\.org", answer("<html>maintenance</html>")),
    ])
    assert valid(features)[0].properties["title"] == "Glider (anonymous)"
    params = router.calls[0].request.url.params
    assert float(params["c"]) < 46.5 < float(params["b"]) and float(params["e"]) < 7.5 < float(params["d"])
    assert "opted out" in note


async def test_gliders_use_the_registry(feed):
    xml = "<markers>" + marker(46.5, 7.5, "DD1234") + "</markers>"
    ddb = {"devices": [{"device_id": "DD1234", "tracked": "Y", "identified": "Y", "registration": "HB-123", "cn": "AB"}]}
    (features, _), _ = await run(awc.gliders, feed, 46.5, 7.5, routes=[
        ("GET", r"live\.glidernet\.org", answer(xml)), ("GET", r"ddb\.glidernet\.org", answer(json.dumps(ddb)))])
    assert features[0].properties["title"] == "Glider AB"
