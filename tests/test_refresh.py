"""The data refresh: where readers look, how a run writes and records, and each builder's own rules (no network)."""

import gzip
import json
import re
from datetime import UTC, datetime, timedelta

import httpx
import pytest
import respx

from app.services import datastore, library, refresh
from app.services.refresh import catalogs, places


@pytest.fixture
def fresh(tmp_path, monkeypatch):
    """An empty refreshed-copies folder and a bundled folder of our own."""
    bundled = tmp_path / "bundled"
    bundled.mkdir()
    monkeypatch.setattr(datastore, "FRESH", tmp_path / "fresh")
    monkeypatch.setattr(datastore, "BUNDLED", bundled)
    monkeypatch.setattr("time.sleep", lambda _seconds: None)
    return tmp_path


@pytest.fixture
def scratch_datasets(monkeypatch):
    monkeypatch.setattr(refresh, "DATASETS", {})
    monkeypatch.setattr(refresh, "_load_builders", lambda: None)
    return refresh.DATASETS


# Where readers look -----------------------------------------------------------------------------------------------

def test_a_refreshed_copy_wins_and_cached_readers_notice_it(fresh):
    (datastore.BUNDLED / "list.json").write_text('{"rows": [1]}')
    calls = []

    @datastore.follows("list.json")
    def rows():
        calls.append(1)
        return datastore.read_json("list.json")["rows"]

    assert rows() == [1] and rows() == [1] and len(calls) == 1
    (datastore.FRESH).mkdir()
    (datastore.FRESH / "list.json").write_text('{"rows": [1, 2]}')
    assert datastore.is_fresh("list.json")
    assert rows() == [1, 2] and len(calls) == 2


def test_gzip_files_are_read(fresh):
    (datastore.BUNDLED / "a.json.gz").write_bytes(gzip.compress(b'{"x": 1}'))
    assert datastore.read_json("a.json.gz") == {"x": 1}


# Running ----------------------------------------------------------------------------------------------------------

def test_a_run_writes_its_files_and_records_success(fresh, scratch_datasets):
    refresh.dataset("demo", "Demo", ["demo.json"], 7, "test")(lambda fetch, log: {"demo.json": b'{"rows": [1, 2, 3]}'})
    results = refresh.run(log=lambda _text: None, fetcher=object())
    assert results == {"demo": (True, "Updated demo.json (3 rows)")}
    assert json.loads((datastore.FRESH / "demo.json").read_text()) == {"rows": [1, 2, 3]}
    record = refresh.read_state()["demo"]
    assert record["ok"] and record["counts"] == {"demo.json": 3}
    # Not due again until its interval has passed.
    assert not refresh.is_due(scratch_datasets["demo"], record)
    later = datetime.now(UTC) + timedelta(days=8)
    assert refresh.is_due(scratch_datasets["demo"], record, later)


def test_a_failed_build_keeps_the_previous_copy_and_retries_sooner(fresh, scratch_datasets):
    datastore.FRESH.mkdir()
    (datastore.FRESH / "demo.json").write_text("old")

    def broken(fetch, log):
        raise refresh.RefreshError("The source sent half a list.")

    refresh.dataset("demo", "Demo", ["demo.json"], 30, "test")(broken)
    results = refresh.run(log=lambda _text: None, fetcher=object())
    assert results["demo"] == (False, "The source sent half a list.")
    assert (datastore.FRESH / "demo.json").read_text() == "old"
    record = refresh.read_state()["demo"]
    assert refresh.next_due(scratch_datasets["demo"], record) <= datetime.now(UTC) + refresh.RETRY_AFTER


def test_one_broken_source_does_not_stop_the_others(fresh, scratch_datasets):
    refresh.dataset("a", "A", ["a.json"], 1, "test")(lambda fetch, log: 1 / 0)
    refresh.dataset("b", "B", ["b.json"], 1, "test")(lambda fetch, log: {"b.json": b"[]"})
    refresh.dataset("c", "C", ["c.json"], 1, "test")(lambda fetch, log: {"elsewhere.json": b"[]"})
    results = refresh.run(log=lambda _text: None, fetcher=object())
    assert results["a"][0] is False and "ZeroDivisionError" in results["a"][1]
    assert results["b"][0] is True
    assert results["c"] == (False, "The builder wrote files it does not own: elsewhere.json.")
    assert not (datastore.FRESH / "elsewhere.json").exists()


def test_due_only_skips_what_is_current_and_unknown_names_are_refused(fresh, scratch_datasets):
    calls = []
    refresh.dataset("demo", "Demo", ["demo.json"], 7, "test")(lambda fetch, log: calls.append(1) or {})
    refresh.run(log=lambda _text: None, fetcher=object())
    refresh.run(due_only=True, log=lambda _text: None, fetcher=object())
    assert len(calls) == 1
    assert refresh.read_state()["demo"]["message"] == "No change at the source."
    with pytest.raises(refresh.RefreshError, match="Unknown dataset"):
        refresh.run(["nope"], fetcher=object())


def test_status_lists_every_dataset(fresh, scratch_datasets):
    refresh.dataset("demo", "Demo", ["demo.json"], 7, "Somewhere")(lambda fetch, log: {})
    report = refresh.status()
    assert report["datasets"][0]["files"] == [{"name": "demo.json", "copy": "bundled"}]
    assert report["datasets"][0]["next"] == "at the next check"


def test_every_dataset_owns_its_files_once():
    refresh._load_builders()
    files = [name for item in refresh.DATASETS.values() for name in item.files]
    assert len(files) == len(set(files))
    assert {"cities", "airports", "named-landmarks", "designed-landmarks", "datacenters", "dams", "world-cameras",
            "transit", "library-health"} <= set(refresh.DATASETS)


# Fetching ---------------------------------------------------------------------------------------------------------

def test_fetcher_retries_busy_answers_and_names_bad_ones(fresh):
    fetch = refresh.Fetcher(pause=0)
    with respx.mock(assert_all_called=False) as router:
        router.get("https://busy.test/a").mock(side_effect=[httpx.Response(503), httpx.Response(200, json={"ok": 1})])
        router.get("https://html.test/a").mock(return_value=httpx.Response(200, text="<html>down</html>",
                                                                          headers={"content-type": "text/html"}))
        router.get("https://gone.test/a").mock(return_value=httpx.Response(404))
        router.get("https://slow.test/a").mock(side_effect=httpx.ConnectTimeout("slow"))
        assert fetch.json("https://busy.test/a") == {"ok": 1}
        with pytest.raises(refresh.RefreshError, match="did not send JSON"):
            fetch.json("https://html.test/a")
        with pytest.raises(refresh.RefreshError, match="answered 404"):
            fetch.json("https://gone.test/a")
        with pytest.raises(refresh.RefreshError, match="did not answer in time"):
            fetch.json("https://slow.test/a", attempts=2)
    fetch.close()


# Places -----------------------------------------------------------------------------------------------------------

def airport(ident, kind="large_airport", iata="AAA", name="An Airport", service="yes", icao=""):
    return {"ident": ident, "type": kind, "iata_code": iata, "name": name, "scheduled_service": service,
            "latitude_deg": "10.123456", "longitude_deg": "20.5", "elevation_ft": "12", "municipality": "Town",
            "iso_country": "XX", "icao_code": icao}


def test_airport_rows_follow_the_rules():
    airports = [airport("BIG", icao="ICAO"), airport("MID", "medium_airport", ""), airport("SML", "small_airport", "SSS"),
                airport("NOS", "small_airport", "NNN", service="no"), airport("HEL", "heliport"),
                airport("DUP", name="(Duplicate) Big"), airport("PLC", iata=""), airport("CLS", "closed")]
    runways = [{"airport_ident": "BIG", "le_ident": "09", "he_ident": "27", "closed": "0"},
               {"airport_ident": "BIG", "le_ident": "9", "he_ident": "27", "closed": "0"},
               {"airport_ident": "BIG", "le_ident": "H1", "he_ident": "", "closed": "0"},
               {"airport_ident": "BIG", "le_ident": "18", "he_ident": "36", "closed": "1"}]
    rows = places.airport_rows(airports, runways)
    assert [row[0] for row in rows] == ["BIG", "MID", "SML"]
    assert rows[0] == ["BIG", "AAA", "An Airport", 10.1235, 20.5, "large", "Town", "XX", 12, 1, "ICAO"]


def binding(item, kind, pop=20000, coord="Point(10 50)"):
    return {"item": f"http://www.wikidata.org/entity/{item}", "type": f"http://www.wikidata.org/entity/{kind}",
            "pop": str(pop), "coord": coord}


def test_settle_keeps_settlements_and_drops_groupings_and_former_places():
    rows = [binding("Q1", "Qcity", 50000), binding("Q1", "Qcity", 60000, "Point(11 51)"),
            binding("Q2", "Q1907114"), binding("Q2", "Qcity"),
            binding("Q3", "Qghost"), binding("Q4", "Qcomune"), binding("Q5", "Qcomune")]
    found = places.settle(rows, classes={"Qcity", "Qghost"}, groupings={"Q1907114"}, former={"Qghost"}, keep={"Q4"})
    assert found["Q1"]["pop"] == 60000 and (found["Q1"]["lat"], found["Q1"]["lon"]) == (50.0, 10.0)
    assert "Q2" not in found  # a grouping, even though it is also typed as a city
    assert found["Q3"]["former_only"]
    assert "Q4" in found and "Q5" not in found  # a listed place survives a class-tree edit; a new one must qualify


def test_dissolved_places_go_only_where_another_names_the_spot():
    found = {"A": {"id": "A", "name": "Old", "lat": 10.0, "lon": 10.0, "pop": 1, "ended": True},
             "B": {"id": "B", "name": "New", "lat": 10.05, "lon": 10.05, "pop": 2},
             "C": {"id": "C", "name": "Alone", "lat": 40.0, "lon": 40.0, "pop": 3, "ended": True},
             "D": {"id": "D", "name": "Ruin", "lat": 0.0, "lon": 0.0, "pop": 4, "former_only": True}}
    places.drop_ended(found, 2026)
    assert set(found) == {"B", "C"}
    assert [row[0] for row in places.city_rows(found)] == ["Alone", "New"]


def test_airport_rows_leave_out_mistaken_closed_and_unfinished_entries():
    airports = [airport("OLD", name="Old Field [CLOSED]"), airport("TWO", name="(Misplaced duplicate?)Two"),
                airport("NEW", name="New Airport (Under Construction)", service="no"),
                airport("SHUT", "medium_airport", name="All Runways Closed"),
                airport("NONE", "medium_airport", name="Nothing Listed [IN-ACTIVE]"), airport("GPS", iata="") | {"gps_code": "GPS"},
                airport("BAD") | {"latitude_deg": ""}, airport("SAME", icao="SAME"), airport("POLE") | {"latitude_deg": "90"}]
    runways = [{"airport_ident": "SHUT", "le_ident": "09", "he_ident": "27", "closed": "1"},
               {"airport_ident": "SAME", "le_ident": "27", "he_ident": "09", "closed": "0"},
               {"airport_ident": "SAME", "le_ident": "9", "he_ident": "27", "closed": "0"},
               {"airport_ident": "SAME", "le_ident": "", "he_ident": "", "closed": "0"}]
    rows = {row[0]: row for row in places.airport_rows(airports, runways)}
    assert set(rows) == {"GPS", "SAME", "NONE"}
    assert rows["NONE"][2] == "Nothing Listed" and rows["NONE"][9] == 0  # no runway known is not the same as none open
    assert rows["SAME"][9] == 2 and len(rows["SAME"]) == 10  # the same strip twice, and one without a name


def test_airports_are_refused_when_well_known_ones_are_missing(fresh):
    fetch = refresh.Fetcher(pause=0)
    with respx.mock(assert_all_called=False) as router:
        router.get(places.OURAIRPORTS + "airports.csv").mock(return_value=httpx.Response(200, text="ident,type,name\n"))
        router.get(places.OURAIRPORTS + "runways.csv").mock(return_value=httpx.Response(200, text="airport_ident\n"))
        with pytest.raises(refresh.RefreshError, match="Well-known airports are missing: ATL"):
            places.airports(fetch, lambda _line: None)
    fetch.close()


@pytest.mark.parametrize(("figures", "stated"), [
    ("900|2001-01-01|0|1 700|2021-01-01|0|1", (700, 2021)),  # the latest, though it is smaller
    ("900|2001-01-01|0|1 700||1|1", (700, 0)),  # preferred without a date: today's
    ("900|2001-01-01|0|1 700||0|1", (900, 2001)),
    ("400|2010-01-01|0|1 8000|2020-01-01|0|1 410|2020-01-01|0|1", (410, 2020)),  # the state's beside the city's
    ("35282|2015-01-01|0|1 39684|2020-01-01|0|1 383383|2024-01-01|0|1", (39684, 2020)),  # a digit too many
    ("426381|2012-01-01|0|1 750|2020-01-01|0|1", (426381, 2012)),  # and three too few
    ("8851|2010-01-01|0|1 261440|2020-01-01|0|1", (261440, 2020)),
    ("5000|2020-01-01|0|1 90000|2021-01-01|0|0", (5000, 2020)),  # a part of it does not count beside the whole
    ("172|2021-01-01|0|0 17936|2021-01-01|0|0", (17936, 2021)),
    ("500|2050-01-01|0|1 400|2020-01-01|0|1", (400, 2020)),  # a forecast
    ("80000|49500-01-01|0|1", (80000, 0)),  # a mistyped year
    ("http://unknown|2020-01-01|0|1", None), ("", None)])
def test_stated_population_takes_the_latest_believable_count(figures, stated):
    assert places.stated_population(figures, 2026) == stated


def test_settle_tells_a_city_from_the_area_around_it():
    rows = [binding("Q1", "Qmetro") | {"name": "Lagos"}, binding("Q1", "Qcity") | {"name": "Lagos"},
            binding("Q2", "Qmetro") | {"name": "Greater Lagos"}, binding("Q2", "Qcity") | {"name": "Greater Lagos"},
            binding("Q3", "Qcity") | {"name": "Greater Sudbury"}, binding("Q4", "Qplace") | {"name": "Greater Malang"},
            binding("Q5", "Qmetro") | {"name": "Randstad"}]
    found = places.settle(rows, classes={"Qcity", "Qplace"}, groupings={"Qmetro"}, former=set(), keep={"Q5"}, towns={"Qcity"})
    assert set(found) == {"Q1", "Q3"}


def _town(item, name, pop, lat=10.0, known=10, **more):
    return {"id": item, "name": name, "lat": lat, "lon": 10.0, "pop": pop, "known": known, "seats": (), "city": False} | more


def test_one_place_has_one_row():
    found = {place["id"]: place for place in [
        _town("Q1", "Monterrey", 1_100_000, known=90, city=True), _town("Q2", "Monterrey Municipality", 1_140_000, 10.1, seats=["Q1"]),
        _town("Q3", "Totutla Municipality", 17_000, 20.0, seats=["Q30-"]),  # its seat has fewer people than the list asks for
        _town("Q4", "Tromsø Municipality", 80_000, 30.0, known=110), _town("Q5", "Tromsø", 39_000, 30.05, known=18),
        _town("Q6", "Kansas City", 508_000, 40.0, known=124), _town("Q7", "Kansas City", 156_000, 40.02, known=92),
        _town("Q8", "Tromsø Municipality", 20_000, 60.0), _town("Q9", "Veere", 22_000, 50.0, seats=["Q31-"]),
        _town("Q10", "Jassy", 270_000, 70.0, known=0), _town("Q11", "Iași", 270_000, 70.0, known=99)]}
    places.merge_copies(found)
    assert set(found) == {"Q1", "Q5", "Q6", "Q7", "Q8", "Q9", "Q11"}


def test_a_dissolved_city_is_not_replaced_by_a_hamlet_beside_it():
    found = {"Q1": _town("Q1", "Nha Trang", 420_000, ended=2025), "Q2": _town("Q2", "A Ward", 16_000, 10.01),
             "Q3": _town("Q3", "To Be Merged", 20_000, 20.0, ended=2030), "Q4": _town("Q4", "Neighbour", 90_000, 20.01)}
    places.drop_ended(found, 2026)
    assert set(found) == {"Q1", "Q2", "Q3", "Q4"}


class WikidataCities:
    """Answers the three city queries: every root is its own class, a city and a town are settlements, and the well-known cities are always there."""

    def __init__(self, extra=(), without=()):
        self.places = [(item, "Q515", "Point(1 1)", item, "", "XX", "", "", "90") for item in places.MUST_HAVE_CITIES
                       if item not in without]
        self.places = [(item, kind, f"Point({index} 1)", *rest) for index, (item, kind, _, *rest) in enumerate(self.places)] + list(extra)

    def table(self, _endpoint, query, columns, **_options):
        if columns == places.CLASS_COLUMNS:
            rows = [(root, root) for root in re.findall(r"wd:(Q\d+)", query)] + [("Q486972", "Q515"), ("Q486972", "Q3957")]
        elif columns == places.FIGURE_COLUMNS:
            rows = [(row[0], "20000|2020-01-01T00:00:00Z|0|1") for row in self.places]
        else:
            rows = [row for row in self.places if row[1]]  # an entry without a type is not in this answer
        return [dict(zip(columns, row, strict=True)) for row in rows]


def test_cities_keep_a_listed_place_through_edits_of_its_entry(fresh, monkeypatch):
    def build(source):
        file = places.cities(source, lambda _line: None)[places.CITIES_FILE]
        (datastore.FRESH / "places").mkdir(parents=True, exist_ok=True)
        (datastore.FRESH / places.CITIES_FILE).write_bytes(file)
        return {row[5]: row for row in json.loads(file)["rows"]}
    first = build(WikidataCities([("Q900", "Q515", "Point(50 40)", "Town", "", "RS XK", "", "", "30"),
                                  ("Q901", "Q3957", "Point(60 40)", "", "Any Language", "", "", "", "3"),
                                  ("Q902", "Q10864048", "Point(70 40)", "Province", "", "XX", "", "", "30")]))
    assert first["Q900"] == ["Town", 40.0, 50.0, 20000, "XK", "Q900"] and first["Q901"][0] == "Any Language" and "Q902" not in first
    # Its type, its label and its point are all taken away.
    after = build(WikidataCities([("Q900", "", "", "", "", "RS XK", "", "", "30"), ("Q901", "Q159313", "Point(60 40)", "", "Any", "", "", "", "3"),
                                  ("Q903", "", "Point(80 40)", "Not Listed", "", "", "", "", "9")]))
    assert after["Q900"] == first["Q900"] and "Q901" not in after and "Q903" not in after


def test_a_city_has_one_country_that_exists_today():
    one = places.one_country
    assert one(["FR"], "Germany") == "FR"  # what is stated goes before the outline
    assert one(["TP", "TL"], None) == "TL" and one(["BU", "MM"], "Myanmar") == "MM"
    assert one(["IL", "PS"], "Israel") == "IL" and one(["CA", "US"], "Canada") == "CA"  # the outline chooses between two
    assert one(["RU", "UA"], "Russia") == "UA" and one(["RS", "XK"], "Kosovo") == "XK" and one(["EH", "MA"], "Morocco") == "EH"
    assert one([], "Iraq") == "IQ" and one([], "Somaliland") == "SO" and one([], None) == ""


def test_cities_are_refused_without_the_well_known_or_with_an_area_around_one(fresh):
    with pytest.raises(refresh.RefreshError, match="Well-known cities are missing: Tokyo"):
        places.cities(WikidataCities(without=("Q1490",)), lambda _line: None)
    manila = ("Q13580", "Q515", "Point(120 14)", "Metro Manila", "", "PH", "", "", "72")
    with pytest.raises(refresh.RefreshError, match="Areas around cities came back as cities: Metro Manila"):
        places.cities(WikidataCities([manila]), lambda _line: None)


def test_landmark_rows_leave_out_settlements_cities_and_other_worlds():
    def row(item, kinds, point="Point(2.29 48.85)", links="90"):
        return {"item": f"http://www.wikidata.org/entity/{item}", "label": " Tower  ", "point": point, "n": links,
                "kinds": kinds, "country": "FR", "aliases": "A|" + "x" * 70}
    found = places.landmark_rows([row("Q1", "tower"), row("Q2", "commune of France"), row("Q3", "village|museum"),
                                  row("Q4", "tower", point="<http://moon> Point(1 1)"), row("Q5", "bridge")], {"Q5"})
    assert [r[6] for r in found] == ["Q1", "Q3"]
    assert found[0][0] == "Tower" and found[0][7] == ["A"]


# Named landmarks: only what changed ----------------------------------------------------------------------------------

def _csv(columns, rows):
    return ",".join(columns) + "\n" + "".join(",".join(row) + "\n" for row in rows)


def _place(item, label, links=90, changed="2026-12-20T10:00:00Z", kinds="tower"):
    return (f"http://www.wikidata.org/entity/{item}", label, "POINT(2.29 48.85)", str(links), kinds, "FR", "", changed)


class Wikidata:
    """Answers the landmark queries from a list of places, as the source would, and remembers what it was asked."""

    def __init__(self, there):
        self.there, self.asked, self.broken = there, [], 0

    def __call__(self, request):
        query = httpx.QueryParams(request.content.decode())["query"]
        self.asked.append(query)
        assert request.headers["accept"] == "text/csv"
        if "SELECT DISTINCT ?item" in query:
            return httpx.Response(200, text=_csv(["item"], [row[:1] for row in self.there]))
        since = re.search(r'edited >= "([^"]+)"', query)
        low, high = int(re.search(r"links >= (\d+)", query)[1]), re.search(r"links < (\d+)", query)
        rows = [row for row in self.there if int(row[3]) >= low and not (high and int(row[3]) >= int(high[1]))
                and not (since and row[7] < since[1])]
        text = _csv(places.LANDMARK_COLUMNS, rows)
        if self.broken:
            self.broken -= 1
            text = text[:-30] + "\n!!!!>># An error has occurred\n"
        return httpx.Response(200, text=text)


@pytest.fixture
def wikidata(fresh, monkeypatch):
    """The five places that must be there, a bundled list with them, and a source to refresh from."""
    known = [_place(item, name, changed="2026-11-01T00:00:00Z") for item, name in places.MUST_HAVE_LANDMARKS.items()]
    more = [_place(f"Q{n}", f"Tower {n}", links=8 + n % 30, changed="2026-11-01T00:00:00Z") for n in range(20000, 20040)]
    source = Wikidata(known + more)
    (datastore.BUNDLED / "places").mkdir()
    (datastore.BUNDLED / "places/cities.json").write_text('{"rows": []}')
    source.fetch = refresh.Fetcher(transport=httpx.MockTransport(source), pause=0)

    def update():
        files = places.named_landmarks(source.fetch, source.log.append)
        for name, data in files.items():
            refresh._write_atomic(datastore.FRESH / name, data)
        return datastore.read_json(places.LANDMARK_FILE)
    source.log, source.update = [], update
    yield source
    source.fetch.close()


def names(payload):
    return {row[6]: row[0] for row in payload["rows"]}


def test_the_first_landmarks_are_read_whole_in_bands_that_leave_no_gap(wikidata):
    payload = wikidata.update()
    assert len(payload["rows"]) == len(wikidata.there) == 45
    assert len(wikidata.asked) == 5 and "?links < " not in wikidata.asked[-1]
    assert payload["meta"]["through"] == "2026-11-01T00:00:00Z"
    assert [row[3] for row in payload["rows"]] == sorted((row[3] for row in payload["rows"]), reverse=True)


def test_later_only_what_was_edited_is_asked_for_and_merged(wikidata):
    first = wikidata.update()
    wikidata.asked.clear()
    there = {row[0].rsplit("/", 1)[1]: row for row in wikidata.there}
    there["Q20001"] = _place("Q20001", "Renamed", changed="2026-12-20T10:00:00Z")
    there["Q20002"] = _place("Q20002", "Now a town", changed="2026-12-19T10:00:00Z", kinds="town")
    there["Q20050"] = _place("Q20050", "Brand new", changed="2026-12-21T10:00:00Z")
    del there["Q20003"]  # deleted, or too little known by now: no edit tells
    wikidata.there = list(there.values())
    second = wikidata.update()
    assert len(wikidata.asked) == 2 and '?edited >= "2026-10-31T00:00:00Z"' in wikidata.asked[0]
    found = names(second)
    assert found["Q20001"] == "Renamed" and found["Q20050"] == "Brand new" and not {"Q20002", "Q20003"} & found.keys()
    assert len(found) == 44 and found["Q20004"] == "Tower 20004"
    assert second["meta"]["through"] == "2026-12-21T10:00:00Z" and second["meta"]["whole"] == first["meta"]["whole"]
    assert "1 landmarks new, 1 changed, 2 gone" in " ".join(wikidata.log)


def test_merging_gives_the_same_list_as_reading_it_whole(wikidata):
    wikidata.update()
    wikidata.there = [_place("Q20050", "New", links=12), *wikidata.there[:20], *wikidata.there[23:]]
    merged = wikidata.update()["rows"]
    (datastore.FRESH / places.LANDMARK_FILE).unlink()
    assert wikidata.update()["rows"] == merged


def test_a_bundled_list_without_a_date_is_asked_for_from_well_before_it_was_built(wikidata):
    payload = wikidata.update()
    built = datetime.now(UTC) - timedelta(days=30)
    payload["meta"] = {"minSitelinks": 8, "built": built.isoformat(timespec="seconds")}
    (datastore.FRESH / places.LANDMARK_FILE).write_bytes(gzip.compress(json.dumps(payload).encode()))
    wikidata.asked.clear()
    after = wikidata.update()
    assert f'?edited >= "{built - timedelta(days=14):%Y-%m-%d}' in wikidata.asked[0]
    assert len(after["rows"]) == 45  # nothing was edited: the list stays, and so does the date to ask from
    assert after["meta"]["through"].startswith(f"{built - timedelta(days=13):%Y-%m-%d}")


def test_the_whole_list_is_read_again_after_half_a_year(wikidata):
    payload = wikidata.update()
    payload["meta"]["whole"] = (datetime.now(UTC) - timedelta(days=181)).isoformat(timespec="seconds")
    (datastore.FRESH / places.LANDMARK_FILE).write_bytes(gzip.compress(json.dumps(payload).encode()))
    wikidata.asked.clear()
    wikidata.update()
    assert len(wikidata.asked) == 5


def test_an_answer_that_breaks_off_is_asked_for_again_and_never_saved(wikidata):
    wikidata.broken = 2
    assert len(wikidata.update()["rows"]) == 45
    assert len(wikidata.asked) == 7  # one band three times, the other four once
    wikidata.broken = 99
    before = (datastore.FRESH / places.LANDMARK_FILE).read_bytes()
    with pytest.raises(refresh.RefreshError, match="broke off"):
        wikidata.update()
    assert (datastore.FRESH / places.LANDMARK_FILE).read_bytes() == before


def test_a_source_that_lost_most_places_changes_nothing(wikidata):
    wikidata.update()
    wikidata.there = wikidata.there[:20]
    with pytest.raises(refresh.RefreshError, match="keeping the current list"):
        wikidata.update()
    wikidata.there = wikidata.there[1:]
    with pytest.raises(refresh.RefreshError, match="missing"):
        wikidata.update()


@pytest.mark.parametrize("text", ["", "a,b\n1,2", "a,b\n1\n", "a,c\n1,2\n", 'a,b\n1,"2\n', "<html>\n"])
def test_a_table_that_is_not_whole_is_refused(text):
    assert refresh._whole_table(text, ("a", "b")) is None


def test_a_table_keeps_commas_quotes_and_line_breaks():
    assert refresh._whole_table('a,b\n"x, ""y""","1\n2"\n', ("a", "b")) == [{"a": 'x, "y"', "b": "1\n2"}]


def test_landmark_models_refuse_unexpected_paths():
    asset = {"id": "tower", "artisticLicense": "CC0-1.0", "axes": "X east / Y up / Z south", "name": "T",
             "anchor": [0, 0], "bounds": [0, 0, 1, 1], "height": 10, "type": "tower", "place": {"name": "P"},
             "authors": [], "osm": {"type": "way", "id": 1},
             "lods": {"low": {"sha256": "a" * 64, "url": f"/models/tower/{'a' * 64}/low.glb", "bytes": 1, "triangles": 2}}}
    model = places.landmark_models([asset], {"tower": [[[[0, 0], [2, 0], [2, 2], [0, 0]]]]})[0]
    assert model["osm"] == ["way/1"] and model["bounds"] == [0, 0, 2, 2]
    asset["lods"]["low"]["url"] = "https://elsewhere/x.glb"
    with pytest.raises(refresh.RefreshError, match="Unexpected model path"):
        places.landmark_models([asset], {})


# Catalogs ---------------------------------------------------------------------------------------------------------

DAM = {"ref": "way/1", "lon": 10.0, "lat": 50.0, "name": "", "english": "", "operator": "", "owner": "", "website": "", "tall": "",
       "plant": "", "generator": "", "start": "", "power": "", "wikipedia": "", "wikidata": ""}


def test_osm_points_are_read_from_the_table():
    csv = "osm,at,name\nhttps://www.openstreetmap.org/way/12,POINT(10.1234567 -5.5),A  B\nhttps://www.openstreetmap.org/way/13,,Lost\n"
    with respx.mock() as router:
        asked = router.post(catalogs.OSM).mock(return_value=httpx.Response(200, text=csv))
        fetch = refresh.Fetcher(pause=0)
        rows = catalogs.osm_points(fetch, '?osm osmkey:telecom "data_center"', {"name": "name"})
        fetch.close()
    assert rows == [{"ref": "way/12", "lon": 10.12346, "lat": -5.5, "name": "A B"}]  # one without a position is left out
    assert "data_center" in str(httpx.QueryParams(asked.calls[0].request.content.decode())["query"])


def test_heights_in_any_unit_become_metres():
    texts = ["74", "73,9 m", "28 ft", "27'", "about 30", "3-4", "", None, "9000"]
    assert [catalogs.metres(text) for text in texts] == [74, 73.9, 8.5, 8.2, None, None, None, None, None]


def test_pieces_of_one_thing_become_one_entry():
    places = [{"ref": "way/1", "lon": 10, "lat": 50, "name": "Dam", "operator": ""}, {"ref": "way/2", "lon": 10.01, "lat": 50, "name": "Dam", "operator": "Us"},
              {"ref": "way/3", "lon": 12, "lat": 50, "name": "Dam", "operator": ""}, {"ref": "way/4", "lon": 10, "lat": 50, "name": "", "operator": ""},
              {"ref": "way/5", "lon": 10, "lat": 50, "name": "", "operator": ""}]
    kept = catalogs.without_doubles(places, lambda place: place["name"], 3)
    # The better described piece stands for both; a namesake far away and things without a name stay.
    assert sorted(place["ref"] for place in kept) == ["way/2", "way/3", "way/4", "way/5"]


def test_only_notable_dams_are_kept():
    mapped = [{**DAM, "ref": "way/1", "name": "Farm pond"}, {**DAM, "ref": "way/2", "lon": 11.0, "power": "plant", "plant": "12 MW"},
              {**DAM, "ref": "way/3", "lon": 12.0, "name": "High", "tall": "50 ft"}, {**DAM, "ref": "way/4", "lon": 13.0, "tall": "40"},
              {**DAM, "ref": "way/5", "lon": 14.0, "name": "الكبير", "wikidata": "Q5"}, {**DAM, "ref": "way/6", "lon": 15.0, "name": "Low", "tall": "3"}]
    known = {"Q5": {"name": "The Great", "lon": 14.0, "lat": 50.0, "links": 3, "height": 111, "output": "2,100 MW"},
             "Q6": {"name": "Unmapped", "lon": 30.0, "lat": 5.0, "links": 9, "height": None, "output": ""},
             "Q7": {"name": "Nearly unknown", "lon": 31.0, "lat": 5.0, "links": 3, "height": 90, "output": ""},
             "Q8": {"name": "High again", "lon": 12.001, "lat": 50.001, "links": 9, "height": None, "output": ""}}
    found = {dam["ref"]: dam for dam in catalogs.notable_dams(mapped, known)}
    assert set(found) == {"way/2", "way/3", "way/5", "wikidata/6"}  # not the pond, the nameless or low one, nor one twice
    assert (found["way/5"]["name"], found["way/5"]["height"], found["way/5"]["output"]) == ("The Great", 111, "2,100 MW")
    assert found["way/3"]["height"] == 15.2 and found["wikidata/6"]["operator"] == ""


def test_lists_are_packed_without_empty_tails(fresh):
    places = [{"ref": f"way/{number}", "name": "N" if number == 2 else "", "owner": ""} for number in (10, 2)]
    files = catalogs._osm_list("infrastructure/x.json", ["ref", "name", "owner"], places, 1, "things", lambda _text: None)
    assert json.loads(files["infrastructure/x.json"]) == {"columns": ["ref", "name", "owner"], "rows": [["way/2", "N"], ["way/10"]]}
    with pytest.raises(refresh.RefreshError, match="Only 2 things"):
        catalogs._osm_list("infrastructure/x.json", ["ref"], places, 5, "things", lambda _text: None)


def test_oregon_cameras_from_the_inventory():
    payload = {"features": [
        {"attributes": {"cameraId": 764, "filename": "3rd St at Harwood_pid3527.JPG", "latitude": 44.3, "longitude": -120.85,
                        "title": "3rd St  at Harwood"}},
        {"attributes": {"cameraId": 1, "filename": "../etc/passwd", "latitude": 44.3, "longitude": -120.85}},
        {"attributes": {"cameraId": 2, "filename": "far.jpg", "latitude": 10, "longitude": 10}}]}
    assert catalogs.oregon_cameras(payload) == [["oregon", "764", "3rd St at Harwood", 44.3, -120.85, "3rd St at Harwood_pid3527.JPG"]]


def test_tokyo_cameras_from_the_open_data_list():
    table = ("\ufeff番号,観測所名（映像監視局）,河川名,URL（動画）,緯度,経度\r\n"
             "1,飯田橋,神田川,https://youtu.be/8p11ESAA15w,35.70286194,139.749895\r\n"
             "2,和田見橋,神田川,https://www.youtube.com/watch?v=32xkX2_7rxA&t=1,35.68935694,139.6645219\r\n"
             "3,別の橋,神田川,https://example.test/8p11ESAA15w,35.7,139.7\r\n4,遠い橋,川,https://youtu.be/8p11ESAA15w,1,2\r\n,,,,,\r\n")
    assert catalogs.tokyo_cameras(table) == [["tokyo", "1", "飯田橋 (神田川)", 35.70286, 139.7499, "8p11ESAA15w"],
                                             ["tokyo", "2", "和田見橋 (神田川)", 35.68936, 139.66452, "32xkX2_7rxA"]]


def test_the_camera_builder_asks_both_and_refuses_a_short_list(fresh):
    camera = {"filename": "a.jpg", "latitude": 44.3, "longitude": -120.85, "title": "A"}
    inventory = {"features": [{"attributes": {**camera, "cameraId": n, "filename": f"{n}.jpg"}} for n in range(600)]}
    header = "番号,観測所名（映像監視局）,河川名,URL（動画）,緯度,経度\n"
    lines = [f"{n},橋{n},川,https://youtu.be/8p11ESAA15w,35.7,139.7\n" for n in range(70)]
    with respx.mock() as router:
        router.get(catalogs.TRIPCHECK_LIST).mock(return_value=httpx.Response(200, json=inventory))
        router.get(catalogs.TOKYO_PACKAGE).mock(return_value=httpx.Response(200, json={"result": {"resources": [
            {"format": "CSV", "url": "https://tokyo.test/list.csv"}]}}))
        table = router.get("https://tokyo.test/list.csv").mock(return_value=httpx.Response(200, text=header + "".join(lines)))
        fetch = refresh.Fetcher(pause=0)
        files = catalogs.world_cameras(fetch, lambda _text: None)
        assert len(json.loads(files["cameras/oregon-tokyo.json"])["rows"]) == 670
        table.mock(return_value=httpx.Response(200, text=header + lines[0]))
        with pytest.raises(refresh.RefreshError, match="only 1 river cameras"):
            catalogs.world_cameras(fetch, lambda _text: None)
        fetch.close()


def test_library_probes_ask_one_tile_in_the_coverage():
    entry = {"type": "tiles", "url": "https://t.test/{z}/{x}/{y}.png", "zoom": [0, 8], "box": [-1, -1, 1, 1]}
    assert catalogs.probe_url(entry) == "https://t.test/8/128/128.png"
    assert catalogs.probe_url({**entry, "url": "https://t.test/{z}/{x}/{reverseY}.png"}) == "https://t.test/8/128/127.png"
    entry |= {"url": "https://t.test/export?bbox={bbox-epsg-3857}", "zoom": [0, 18]}
    assert catalogs.probe_url(entry).startswith("https://t.test/export?bbox=0.0,-39135.758")
    assert catalogs.probe_url({"type": "data", "format": "arcgis", "url": "https://a.test/0/"}) == "https://a.test/0?f=json"
    assert catalogs.probe_url({"type": "data", "format": "geoparquet", "url": "https://a.test/", "files": {"list_url": "https://a.test/?list"}}) == "https://a.test/?list"
    assert catalogs.probe_url({"type": "link", "url": "https://a.test/page"}) == "https://a.test/page"


def test_library_notes_providers_that_failed_twice():
    entry = next(entry for entry in library.REGISTER["entries"] if entry["type"] == "tiles")
    assert "not answering" not in library.layer_for({**entry, "health": {"failures": 1}}).access
    note = library.layer_for({**entry, "health": {"failures": 2, "last_ok": "2026-12-01"}}).access
    assert note.endswith("not answering since 2026-12-01")


def test_library_health_counts_failures_and_forgives_a_short_certificate_chain(monkeypatch):
    chain = httpx.ConnectError("[SSL: CERTIFICATE_VERIFY_FAILED] unable to get local issuer certificate")
    entries = [{"id": "good", "type": "link", "url": "https://good.test/"}, {"id": "chain", "type": "tiles", "url": "https://chain.test/{z}/{x}/{y}"},
               {"id": "down", "type": "link", "url": "https://down.test/"}]
    monkeypatch.setattr(catalogs.json, "loads", lambda _text: {"entries": entries})
    monkeypatch.setattr(catalogs.datastore, "read_json", lambda _name: {"entries": {"down": {"failures": 1, "last_ok": "2026-12-01"}}})
    with respx.mock() as router:
        router.get(host="good.test").mock(return_value=httpx.Response(200))
        router.get(host="chain.test").mock(side_effect=chain)
        router.get(host="down.test").mock(side_effect=httpx.ConnectTimeout("late"))
        fetch = refresh.Fetcher(pause=0)
        files = catalogs.library_health(fetch, lambda _text: None)
        router.get(host="good.test").mock(return_value=httpx.Response(500))
        with pytest.raises(refresh.RefreshError, match="network looks down"):
            catalogs.library_health(fetch, lambda _text: None)
        fetch.close()
    monkeypatch.undo()
    found = json.loads(files["library-health.json"])["entries"]
    assert found["good"]["ok"] and found["chain"]["ok"] and found["chain"]["failures"] == 0
    assert found["down"] | {"checked": ""} == {"ok": False, "status": None, "checked": "", "failures": 2, "last_ok": "2026-12-01"}


# Last: the shared app client keeps its own network mock for the rest of the module.
def test_the_refresh_route_reports_state(app_client):
    report = app_client.get("/api/v1/data/refresh").json()
    assert report["enabled"] is False  # tests turn it off
    assert any(row["name"] == "cities" for row in report["datasets"])
