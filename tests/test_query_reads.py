"""The longer read that a query's code gets: every match, far beyond what a map draws, and only the fields it names."""

from datetime import UTC, datetime

import pytest

from app.models.layers import Feature, LayerSnapshot
from app.models.workspace import DataQuery
from app.services import workspace

NOW = datetime(2026, 12, 25, 12, tzinfo=UTC)


def fire(at, **more):
    return Feature(geometry={"type": "Point", "coordinates": [(at % 3600) / 10 - 180, (at // 3600) / 10 - 60]},
                   properties={"title": f"Fire {at}", "Fire radiative power (MW)": at % 500, "Confidence (%)": 80, "Detected": "2026-12-25 08:00 UTC", "url": "https://example.org", **more})


@pytest.fixture(scope="module")
def many():
    return LayerSnapshot(features=[fire(at) for at in range(30_000)], fetched_at=NOW)


def read(snapshot, **asked):
    return workspace.analyze(snapshot, DataQuery(raw=True, **asked))


def test_a_query_reads_every_match_and_a_map_selection_still_stops_where_it_did(many):
    assert len(read(many, rows_most=200_000)["features"]) == 30_000
    assert len(read(many, rows_most=200_000, map_selection=True)["features"]) == 30_000
    assert len(read(many, map_selection=True)["features"]) == workspace.MAP_ROWS
    found = read(many, rows_most=26_000)
    assert (found["matched"], found["returned"], found["limited"]) == (30_000, 26_000, False)


def test_the_longer_read_is_for_raw_answers_and_never_beats_a_limit(many):
    small = many.model_copy(update={"features": many.features[:200]})
    assert len(workspace.analyze(small, DataQuery(rows_most=150))["items"]) == 20
    assert len(read(many, rows_most=1000, limit=5)["features"]) == 5


def test_sorted_rows_without_the_measurement_come_last_and_are_not_lost(many):
    rows = [*many.features[:50], Feature(geometry={"type": "Point", "coordinates": [0, 0]}, properties={"title": "Unknown power"})]
    found = read(many.model_copy(update={"features": rows}), rows_most=1000, sort="fire_radiative_power_mw")
    assert len(found["features"]) == 51 and found["features"][0]["properties"]["title"] == "Fire 49" and found["features"][-1]["properties"]["title"] == "Unknown power"


def test_only_the_named_fields_travel_with_the_title_and_the_identity():
    plane = Feature(geometry={"type": "Point", "coordinates": [10, 50]}, properties={"title": "DLH12", "ICAO address": "3c1234", "Ground speed (kt)": 420, "Type": "A320", "_from_code": "FRA"})
    snapshot = LayerSnapshot(features=[plane], fetched_at=NOW)
    found = read(snapshot, rows_most=10, fields=["ground speed", "airline"])["features"][0]["properties"]
    assert found == {"title": "DLH12", "ICAO address": "3c1234", "Ground speed (kt)": 420, "_from_code": "FRA", "Airline": "Lufthansa"}
    assert plane.properties["Type"] == "A320" and "Airline" not in plane.properties  # the shared snapshot is untouched
    with pytest.raises(ValueError, match="Unknown field colour. Available fields: .*ground_speed_kt"):
        read(snapshot, rows_most=10, fields=["colour"])
    assert "Type" in read(snapshot, rows_most=10)["features"][0]["properties"]


def test_more_rows_than_that_are_refused():
    with pytest.raises(ValueError, match="200000"):
        DataQuery(rows_most=200_001)
