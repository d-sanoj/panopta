"""Fixes from the 22 December review: G-AIRMET snapshots, NASA's moved tables, readable failures that are
remembered briefly, partial answers from slow fan-out layers, and Tor relays known only by country."""

import asyncio
from datetime import UTC, datetime

import httpx
import pytest

from feedkit import answer, by_title, run, valid
from app.services.feeds import aviation_hazards as awc
from app.services.feeds import extra, heritage, networks, open_earth
from app.services.feeds.http import FeedError, describe_failure

RING = [{"lat": "40.0", "lon": "-100.0"}, {"lat": "41.0", "lon": "-100.0"}, {"lat": "41.0", "lon": "-101.0"}]


# --- G-AIRMETs ------------------------------------------------------------------------------------------------
def test_gairmets_keep_the_snapshot_nearest_now():
    items = [{"tag": "1", "validTime": "2026-12-22T18:00:00Z"}, {"tag": "2", "validTime": "2026-12-22T21:00:00Z"},
             {"tag": "3", "validTime": "2026-12-23T00:00:00Z"}]
    kept, at = awc._nearest_snapshot(items, now=datetime(2026, 12, 22, 22, 0, tzinfo=UTC))
    assert [item["tag"] for item in kept] == ["2"] and at.hour == 21
    kept, _ = awc._nearest_snapshot(items, now=datetime(2026, 12, 22, 22, 40, tzinfo=UTC))
    assert [item["tag"] for item in kept] == ["3"]


async def test_gairmets_show_an_hour_3_only_answer(feed):
    # The Aviation Weather Center's default answer often carries forecast hour 3 only; the layer was empty then.
    data = [{"tag": "2E", "hazard": "IFR", "forecastHour": 3, "validTime": "2026-12-22T00:00:00.000Z", "coords": RING}]
    (features, note), _ = await run(awc.gairmets, feed, routes=[("GET", r"gairmet", answer(data))])
    assert len(valid(features)) == 1 and "00:00 UTC" in note


# --- Meteorites and landslides ----------------------------------------------------------------------------------
async def test_meteorites_fall_back_to_the_api_json(feed, monkeypatch):
    monkeypatch.setattr(heritage, "METEORITE_COPY", heritage.Path("/nonexistent/meteorites.csv.gz"))
    records = [{"name": "Chelyabinsk", "id": "57165", "recclass": "LL5", "mass": "100000", "fall": "Fell", "year": "2013-01-01T00:00:00.000",
                "reclat": "54.81667", "reclong": "61.11667"}]
    (features, _), router = await run(heritage.meteorites, feed, routes=[
        ("GET", r"Meteorite_Landings\.csv", answer("gone", 404)), ("GET", r"Meteorite_Landings\.json", answer("gone", 404)),
        ("GET", r"gh4g-9sfh\.json", answer(records))])
    assert by_title(valid(features))["Chelyabinsk"].properties["Year"] == 2013
    assert len(router.calls) == 3


async def test_meteorites_say_the_table_moved_when_every_address_is_gone(feed, monkeypatch):
    monkeypatch.setattr(heritage, "METEORITE_COPY", heritage.Path("/nonexistent/meteorites.csv.gz"))
    with pytest.raises(httpx.HTTPStatusError):
        await run(heritage.meteorites, feed, routes=[("GET", r"data\.nasa\.gov|githubusercontent", answer("gone", 404))])


async def test_meteorites_read_the_tidytuesday_copy_by_its_column_names(feed, monkeypatch):
    monkeypatch.setattr(heritage, "METEORITE_COPY", heritage.Path("/nonexistent/meteorites.csv.gz"))
    text = "name,id,name_type,class,mass,fall,year,lat,long,geolocation\nAachen,1,Valid,L5,21,Fell,1880,50.775,6.08333,x\n"
    (features, _), _ = await run(heritage.meteorites, feed, routes=[
        ("GET", r"data\.nasa\.gov", answer("gone", 404)), ("GET", r"githubusercontent", answer(text))])
    aachen = by_title(valid(features))["Aachen"]
    assert aachen.properties["Class"] == "L5" and aachen.geometry["coordinates"][:2] == [6.08333, 50.775]


async def test_meteorites_ship_with_the_table_and_need_no_network(feed):
    (features, note), router = await run(heritage.meteorites, feed)
    assert len(valid(features, 4000)) == 4182 and not router.calls
    assert by_title(features)["Chelyabinsk"].properties["Fall or find"] == "Fell"


async def test_landslides_ask_nasas_map_service_once_for_the_view(feed):
    data = {"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-2.46, 53.6]},
         "properties": {"event_title": "Forest Road", "event_date": 1451433600000, "country_name": "United Kingdom",
                        "landslide_trigger": "flooding", "fatality_count": 0, "event_import_source": "GLC",
                        "source_link": "https://example.org/story"}},
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-2.0, 53.0]},
         "properties": {"event_title": "Slip", "event_date": 1767225600000, "event_import_source": None}}]}
    (features, note), router = await run(open_earth.landslides, feed, 53.5, -2.5, routes=[("GET", r"COOLR_Reports_Points", answer(data))])
    titles = by_title(valid(features, 2))
    assert titles["Forest Road"].properties["Event time"] == "2015-12-30"
    assert titles["Forest Road"].properties["Catalog"] == "NASA Global Landslide Catalog"
    assert titles["Slip"].properties["Catalog"] == "Landslide Reporter"
    params = router.calls[0].request.url.params
    assert len(router.calls) == 1 and params["f"] == "geojson" and params["geometry"] == "-10.5,47.5,5.5,59.5"
    assert "Kirschbaum" in note


async def test_landslides_without_geojson_fail_readably(feed):
    with pytest.raises(FeedError):
        await run(open_earth.landslides, feed, 10, 10, routes=[("GET", r"COOLR", answer({"error": {"code": 400}}))])


# --- Readable failures, remembered briefly ----------------------------------------------------------------------
def _status(code, **headers):
    request = httpx.Request("GET", "https://example.org/")
    return httpx.HTTPStatusError("x", request=request, response=httpx.Response(code, request=request, headers=headers))


@pytest.mark.parametrize("error, kind, words", [
    (_status(404), "gone", "moved or removed"), (_status(410), "gone", "moved or removed"),
    (_status(403), "refused", "refused"), (_status(429), "limited", "limiting"), (_status(503), "outage", "temporarily"),
    (httpx.ReadTimeout("slow"), "outage", "in time"), (ValueError("not json"), "unreadable", "could not read"),
    (KeyError("x"), "bug", "Panopta bug"), (AttributeError("x"), "bug", "Panopta bug"),
])
def test_failures_name_their_cause(error, kind, words):
    found, message = describe_failure(error)
    assert found == kind and words in message


async def test_a_failure_is_remembered_and_not_retried_by_every_visitor(feed):
    calls = []

    async def dead():
        calls.append(1)
        raise _status(404)

    for _ in range(3):
        with pytest.raises(FeedError, match="moved or removed"):
            await feed.cached("dead", 60, dead)
    assert len(calls) == 1
    feed.cache.clear()
    with pytest.raises(FeedError):
        await feed.cached("dead", 60, dead)
    assert len(calls) == 2


async def test_a_failure_can_be_retried_at_once_when_asked(feed):
    answers = iter([_status(503), "ok"])

    async def flaky():
        value = next(answers)
        if isinstance(value, Exception):
            raise value
        return value

    with pytest.raises(FeedError):
        await feed.cached("tile", 60, flaky, hold_failures=False)
    assert await feed.cached("tile", 60, flaky, hold_failures=False) == "ok"


async def test_a_failure_still_serves_the_last_good_value(feed):
    await feed.cached("kept", 0, lambda: _value("old"))

    async def broken():
        raise _status(500)

    assert await feed.cached("kept", 0, broken) == "old"


async def test_a_partial_snapshot_is_kept_briefly(feed):
    snapshot = await feed.snapshot("partial", 300, lambda: _value(([], "Still loading", 20)))
    assert snapshot.retry_after == 20
    assert feed.cache["partial"][0] - feed.cache["partial"][1] < 0  # refresh time before the discard time
    from app.core.clock import monotonic
    assert feed.cache["partial"][0] - monotonic() <= 20


async def test_gather_within_returns_what_finished_and_lets_the_rest_run(feed):
    gate = asyncio.Event()

    async def slow():
        await gate.wait()
        return "late"

    results, complete = await feed.gather_within(0.05, [_value("fast"), slow()])
    assert results == ["fast", None] and not complete
    gate.set()
    await asyncio.sleep(0)


# --- Slow fan-out layers ---------------------------------------------------------------------------------------
async def test_autobahn_falls_back_to_each_roads_last_answer(feed, monkeypatch):
    roads = {"roads": ["A1", "A2"]}
    item = {"identifier": "w1", "title": "A1 | Köln", "coordinate": {"lat": "50.9", "long": "6.9"}, "description": []}
    feed._remember(("autobahn", "A2", "warning"), 0, 10**12, [dict(item, identifier="w2", title="A2 | Berlin")])

    def service(request):
        if "/A2/" in str(request.url):
            return httpx.Response(503)
        kind = str(request.url).rstrip("/").rsplit("/", 1)[1]
        return httpx.Response(200, json={kind: [item] if kind == "warning" else []})

    (features, note, _, partial), _ = await run(extra.autobahn, feed, routes=[
        ("GET", r"verkehr\.autobahn\.de/o/autobahn/$", answer(roads)), ("GET", r"/services/", service)])
    assert set(by_title(valid(features, 2))) == {"A1 | Köln", "A2 | Berlin"}
    assert "1 of 4 road lists did not answer" in note and partial  # A2's closures: nothing cached for them, so none found is not zero


async def test_autobahn_answers_partially_when_roads_are_slow(feed, monkeypatch):
    monkeypatch.setattr(extra, "AUTOBAHN_BUDGET", 0.05)

    async def service(request):
        await asyncio.sleep(0.5)
        return httpx.Response(200, json={"warning": [], "closure": []})

    result, _ = await run(extra.autobahn, feed, routes=[
        ("GET", r"verkehr\.autobahn\.de/o/autobahn/$", answer({"roads": ["A1"]})), ("GET", r"/services/", service)])
    features, note, retry, partial = result
    assert features == [] and "Still loading 2 of 2" in note and retry == 20 and partial


# --- Tor relays ---------------------------------------------------------------------------------------------------
async def test_tor_relays_without_coordinates_are_counted_by_country(feed):
    data = {"relays": [
        {"nickname": "a", "country": "de", "observed_bandwidth": 2_000_000, "flags": ["Exit", "Running"]},
        {"nickname": "b", "country": "de", "observed_bandwidth": 1_000_000, "flags": ["Guard"]},
        {"nickname": "c", "country": "fr", "flags": ["Running"]},
        {"nickname": "d", "flags": ["Running"]}]}
    (features, note), _ = await run(networks.tor_relays, feed, routes=[("GET", r"onionoo\.torproject\.org", answer(data))])
    titles = by_title(valid(features, 2))
    germany = titles["2 Tor relays in Germany"]
    assert germany.properties["Exit relays"] == 1 and germany.properties["Guard relays"] == 1
    assert "1 Tor relay in France" in titles
    assert "country's middle" in note


async def _value(value):
    return value
