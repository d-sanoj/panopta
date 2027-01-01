"""Several areas in one question: "show me flights in india and Japan only" once showed only Japan.

Every fixture has identities worked out by hand, so each test compares who was found and not only how many."""

from datetime import UTC, datetime, timedelta

import pytest

from app.controllers.layers import _info
from app.models.layers import Feature, LayerSnapshot
from app.models.workspace import DataQuery
from app.services import capabilities as cap
from app.services import workspace
from app.services.feeds.http import FeedError
from app.services.selections import ResultSets

NOW = datetime(2026, 12, 19, 12, tzinfo=UTC)


def plane(icao, lon, lat, speed=400, feet=30000, **more):
    return Feature(geometry={"type": "Point", "coordinates": [lon, lat]},
                   properties={"title": more.pop("title", icao.upper()), "ICAO address": icao, "Ground speed (kt)": speed, "Barometric altitude (ft)": feet, **more})


INDIA = [plane("in1", 77.2, 28.6, 450, 35000), plane("in2", 72.9, 19.1, 300, 12000), plane("in3", 80.2, 13.1, 500, 36000), plane("in4", 78.5, 17.4, 0, 0),
         plane("in5", 92.85, 12.6, 350, 31000)]  # in5 is over the Andaman Islands
JAPAN = [plane("jp1", 139.7, 35.7, 480, 33000), plane("jp2", 141.35, 43.06, 520, 38000), plane("jp3", 127.7, 26.2, 250, 9000)]  # Tokyo, Sapporo, Okinawa
OTHER = [plane("us1", -97, 31, 900, 40000), plane("cn1", 116.4, 39.9, 700, 37000), plane("sea1", 100, 5.0 - 5, 610, 41000)]
WORLD = [*OTHER, *JAPAN, *INDIA]
IN, JP = {row.properties["ICAO address"] for row in INDIA}, {row.properties["ICAO address"] for row in JAPAN}


@pytest.fixture
def context():
    reads, data = [], {"flights": WORLD}

    async def read(layer_id, lat, lon, day=None):
        reads.append((layer_id, lat, lon))
        rows = data.get(layer_id, [])
        if isinstance(rows, Exception):
            raise rows
        return LayerSnapshot(features=rows(lat, lon) if callable(rows) else rows, fetched_at=NOW)

    async def find_place(name):
        places = {"Dallas": (-96.8, 32.78), "Delhi": (77.2, 28.6), "Tokyo": (139.7, 35.7)}
        return [Feature(geometry={"type": "Point", "coordinates": places[name]}, properties={"title": name})] if name in places else []
    made = cap.Context(None, read, _info, ResultSets(), find_place)
    made.reads, made.data = reads, data
    return made


def ask(context, **arguments):
    return cap.REGISTRY.call("query_layer", {"layer": "flights", **arguments}, context)


def ids(result):
    return {(row.get("properties") or {}).get("ICAO address") or row.get("icao_address") for row in result.get("features") or result["items"]}


# --- The question that failed -------------------------------------------------------------------------

@pytest.mark.parametrize("order", [["India", "Japan"], ["Japan", "India"]])
async def test_flights_in_india_and_japan_only(context, order):
    found = await ask(context, areas=[{"region": name} for name in order], raw=True, map_selection=True, save=True)
    assert ids(found) == IN | JP
    assert found["matched"] == 8 and len(context.reads) == 1  # one worldwide snapshot answers both
    groups = {area["name"]: area for area in found["areas"]}
    assert [area["name"] for area in found["areas"]] == order
    assert {name: area["matched"] for name, area in groups.items()} == {"India": 5, "Japan": 3}
    for feature in found["features"]:
        icao = feature["properties"]["ICAO address"]
        assert [order[at] for at in feature["areas"]] == ["India" if icao in IN else "Japan"]
    assert found["coverage"]["complete"]


# --- The query itself ----------------------------------------------------------------------------------

async def test_the_union_counts_each_thing_once_and_says_who_is_in_both(context):
    found = await ask(context, areas=[{"region": "Japan"}, {"name": "near Tokyo", "lat": 35.7, "lon": 139.7, "radius_km": 100}], raw=True)
    assert [area["matched"] for area in found["areas"]] == [3, 1]
    assert found["matched"] == 3 and found["in_several_areas"] == 1
    assert next(row["areas"] for row in found["features"] if row["properties"]["ICAO address"] == "jp1") == [0, 1]


async def test_overlap_and_taking_away(context):
    overlap = await ask(context, areas=[{"all": [{"region": "India"}, {"lat": 28.6, "lon": 77.2, "radius_km": 500}]}], raw=True)
    assert ids(overlap) == {"in1"}
    without = {"lat": 28.6, "lon": 77.2, "radius_km": 500}
    left = await ask(context, areas=[{"region": "India", "without": [without]}, {"region": "Japan", "without": [without]}], raw=True)
    assert ids(left) == (IN | JP) - {"in1"}
    world = await ask(context, areas=[{"world": True, "without": [{"any": [{"region": "India"}, {"region": "Japan"}]}]}], raw=True)
    assert ids(world) == {"us1", "cn1", "sea1"}
    nested = await ask(context, areas=[{"any": [{"region": "India"}, {"region": "Japan"}], "without": [{"region": "Japan", "without": [{"lat": 35.7, "lon": 139.7, "radius_km": 50}]}]}], raw=True)
    assert ids(nested) == IN | {"jp1"}


async def test_the_first_few_together_and_in_each_are_different(context):
    areas = [{"region": "India"}, {"region": "Japan"}]
    rank = {"sort": "ground_speed_kt", "limit": 2}
    together = await ask(context, areas=areas, **rank)
    assert [row["icao_address"] for row in together["items"]] == ["jp2", "in3"]
    each = await ask(context, areas=areas, limit_each=True, **rank)
    assert [row["icao_address"] for row in each["items"]] == ["in3", "in1", "jp2", "jp1"]
    assert each["matched"] == 8 and [area["returned"] for area in each["areas"]] == [2, 2]


async def test_the_nearest_of_each_is_measured_from_its_own_place(context):
    spots = [{"name": "Delhi", "lat": 28.6, "lon": 77.2, "radius_km": 20020}, {"name": "Tokyo", "lat": 35.7, "lon": 139.7, "radius_km": 20020}]
    found = await ask(context, areas=spots, sort="distance_km", order="asc", limit=1, limit_each=True)
    assert ids(found) == {"in1", "jp1"}


async def test_rules_nest_and_a_missing_value_is_neither_yes_nor_no(context):
    context.data["flights"] = [plane("a", 77, 28, 600, 35000), plane("b", 78, 27, 100, 35000, title="UAE12"), plane("c", 77, 26, 100, 5000),
                               Feature(geometry={"type": "Point", "coordinates": [77, 25]}, properties={"title": "D", "ICAO address": "d", "Ground speed (kt)": 90})]
    high = {"field": "barometric_altitude_ft", "op": ">", "value": 30000}
    quick = {"field": "ground_speed_kt", "op": ">", "value": 500}
    emirates = {"field": "airline", "value": "Emirates"}
    assert ids(await ask(context, region="India", filters=[high, {"any": [quick, emirates]}], raw=True)) == {"a", "b"}
    not_high = await ask(context, region="India", filters=[{"none": [high]}], raw=True)
    assert ids(not_high) == {"c"} and not_high["without_value"] == 1  # d reports no altitude: it is not "not high"
    assert ids(await ask(context, region="India", filters=[{"field": "barometric_altitude_ft", "op": "missing"}], raw=True)) == {"d"}
    assert ids(await ask(context, region="India", filters=[{"field": "barometric_altitude_ft", "op": "between", "value": [1, 2], "unit": "km"}], raw=True)) == {"c"}
    assert ids(await ask(context, region="India", filters=[{"field": "airline", "op": "in", "value": ["EK", "Air India"]}], raw=True)) == {"b"}


async def test_one_area_that_fails_is_reported_and_never_counted_as_empty(context, monkeypatch):
    from app.services import geography
    resolve = geography.resolve

    async def flaky(client, name):
        if name == "India":
            raise FeedError("The outline service did not answer.")
        return await resolve(client, name)
    monkeypatch.setattr(geography, "resolve", flaky)
    found = await ask(context, areas=[{"region": "India"}, {"region": "Japan"}], raw=True)
    india, japan = found["areas"]
    assert india["matched"] is None and "did not answer" in india["error"] and japan["matched"] == 3
    assert ids(found) == JP and not found["coverage"]["complete"] and "India was not searched" in found["coverage"]["reason"]
    assert all(row["areas"] == [1] for row in found["features"])
    with pytest.raises(cap.CapabilityError, match="did not answer"):
        await ask(context, areas=[{"region": "India"}, {"region": "India", "around_km": 5}])


async def test_an_empty_area_keeps_its_zero_and_its_frame(context):
    context.data["flights"] = JAPAN
    found = await ask(context, areas=[{"region": "India"}, {"region": "Japan"}])
    assert [area["matched"] for area in found["areas"]] == [0, 3]
    west, south, east, north = found["areas"][0]["frame"][0]
    assert west < 70 and east > 88 and south < 10 and north > 33


async def test_follow_ups_search_the_saved_groups_and_read_nothing_new(context):
    first = await ask(context, areas=[{"region": "India"}, {"region": "Japan"}], save=True, map_selection=True, raw=True)
    context.data["flights"] = [plane("new", 77, 28, 999)]
    groups = [{"name": area["name"], "within": area["result_id"]} for area in first["areas"]]
    top = await ask(context, areas=groups, sort="ground_speed_kt", limit=1, limit_each=True, save=True)
    assert [row["icao_address"] for row in top["items"]] == ["in3", "jp2"]
    assert len(context.reads) == 1


async def test_too_many_rows_are_shared_out_between_the_areas(context, monkeypatch):
    monkeypatch.setattr(workspace, "MAP_ROWS", 10)
    context.data["flights"] = [*(plane(f"i{n}", 77 + n / 100, 25) for n in range(40)), *JAPAN]
    found = await ask(context, areas=[{"region": "India"}, {"region": "Japan"}], map_selection=True, raw=True)
    assert len(found["features"]) == 10 and JP <= ids(found)
    assert [area["matched"] for area in found["areas"]] == [40, 3]


async def test_a_local_source_is_asked_once_for_each_area_and_its_rows_are_joined(context):
    """Airports and cameras near a point come from feeds that only read around one."""
    def nearby(lat, lon):
        shared = Feature(geometry={"type": "Point", "coordinates": [100, 20]}, properties={"title": "Shared", "Value": 1})
        return [Feature(geometry={"type": "Point", "coordinates": [lon, lat]}, properties={"title": f"At {lat:.0f}"}), shared]
    local = next(info.id for info in cap.lookup.LAYERS.values() if info.local and info.mode == "data" and info.id != "flights") if hasattr(cap.lookup, "LAYERS") else "openaq"
    context.data[local] = nearby
    found = await ask(context, layer=local, areas=[{"region": "India"}, {"region": "Japan"}], raw=True)
    assert len(context.reads) == 2 and [area["matched"] for area in found["areas"]] == [1, 1]
    assert not found["coverage"]["complete"]


async def test_the_newer_of_two_reports_of_one_ship_stands(context):
    older = Feature(geometry={"type": "Point", "coordinates": [139.7, 35.7]}, properties={"title": "S", "MMSI": 1, "Position time": (NOW - timedelta(hours=1)).isoformat()})
    newer = Feature(geometry={"type": "Point", "coordinates": [141.35, 43.06]}, properties={"title": "S", "MMSI": 1, "Position time": NOW.isoformat()})
    result = workspace.analyze(LayerSnapshot(features=[older, newer], fetched_at=NOW), DataQuery(raw=True))
    assert result["matched"] == 1 and result["features"][0]["geometry"]["coordinates"][0] == 141.35


@pytest.mark.parametrize("bad, why", [
    ({"areas": [{"region": "India", "lat": 1, "lon": 2, "radius_km": 5}]}, "exactly one"), ({"areas": [{}]}, "exactly one"),
    ({"areas": [{"region": "India"}], "region": "Japan"}, "either areas or one area"), ({"areas": [{"region": "India", "colour": "red"}]}, "no such argument"),
    ({"limit_each": True, "limit": 3, "region": "India"}, "limit_each needs areas"), ({"filters": [{"field": "a", "op": "between", "value": 3}]}, "list of two"),
    ({"areas": [{"region": f"A{n}"} for n in range(13)]}, "12"),
])
async def test_a_malformed_question_is_refused_with_a_reason(context, bad, why):
    with pytest.raises(cap.CapabilityError, match=why):
        await ask(context, **bad)


async def test_nesting_is_bounded(context):
    area = {"region": "India"}
    for _ in range(6):
        area = {"any": [area]}
    with pytest.raises(cap.CapabilityError, match="deep"):
        await ask(context, areas=[area])
    rule = {"field": "title", "value": "x"}
    for _ in range(6):
        rule = {"none": [rule]}
    with pytest.raises(cap.CapabilityError, match="deep"):
        await ask(context, filters=[rule])


async def test_the_answer_keeps_its_published_shape(context):
    for question in ({"areas": [{"region": "India"}, {"region": "Japan"}]}, {"region": "India"}, {}):
        cap.QueryAnswer.model_validate(await ask(context, **question))


async def test_old_worldwide_reports_are_not_the_whole_answer_when_the_live_source_is_down(context):
    """At night, half an hour after the last worldwide report, "none near Dallas" was called complete while nothing answered."""
    read = context.read

    async def down(layer_id, lat, lon, day=None):
        return (await read(layer_id, lat, lon, day)).model_copy(update={"note": "Worldwide positions are OpenSky reports; live positions near the map center are unavailable right now."})
    context.read = down
    near = await ask(context, lat=32.78, lon=-96.8, radius_km=50)
    assert near["matched"] == 0 and not near["coverage"]["complete"] and "took off" in near["coverage"]["reason"]
    assert (await ask(context))["coverage"]["complete"]  # the whole world was never asked of the live source


async def test_a_field_with_moments_is_compared_with_moments(context):
    quakes = [Feature(geometry={"type": "Point", "coordinates": [at, 0]}, properties={"title": f"q{at}", "ICAO address": f"q{at}", "Seen": f"2026-12-{at}T12:00:00Z"}) for at in (10, 12, 14)]
    context.data["flights"] = [*quakes, plane("none", 1, 1)]
    seen = lambda op, value: ask(context, filters=[{"field": "Seen", "op": op, "value": value}], raw=True)  # noqa: E731
    assert ids(await seen(">", "2026-12-12T00:00Z")) == {"q12", "q14"}
    assert ids(await seen("between", ["2026-12-13", "2026-12-11"])) == {"q12"}
    assert ids(await seen("<=", "now")) == {"q10", "q12", "q14"}
    with pytest.raises(cap.CapabilityError, match="a moment such as"):
        await seen(">", "lately")
