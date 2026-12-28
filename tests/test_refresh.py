"""The data refresh: where readers look, how a run writes and records, and each builder's own rules (no network)."""

import gzip
import json
import re
from datetime import UTC, datetime, timedelta

import httpx
import pytest
import respx

from app.services import datastore, library, refresh
from app.services.feeds import surface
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


def test_gzip_and_json_lines_are_read(fresh):
    (datastore.BUNDLED / "a.json.gz").write_bytes(gzip.compress(b'{"x": 1}'))
    (datastore.BUNDLED / "b.geojsonl").write_text('{"id": 1}\n\n{"id": 2}\n')
    assert datastore.read_json("a.json.gz") == {"x": 1}
    assert [row["id"] for row in datastore.read_lines("b.geojsonl")] == [1, 2]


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
            "tallinn-cameras", "transit", "library-health"} <= set(refresh.DATASETS)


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

def test_wkt_shapes():
    assert catalogs.parse_wkt('"POINT(1.5 2.5)"^^<http://www.opengis.net/ont/geosparql#wktLiteral>') == {
        "type": "Point", "coordinates": [1.5, 2.5]}
    assert catalogs.parse_wkt("POLYGON((0 0,1 0,1 1,0 0))")["coordinates"] == [[[0, 0], [1, 0], [1, 1], [0, 0]]]
    multi = catalogs.parse_wkt("MULTIPOLYGON(((0 0,1 0,1 1,0 0)),((5 5,6 5,6 6,5 5),(5.1 5.1,5.2 5.1,5.2 5.2,5.1 5.1)))")
    assert len(multi["coordinates"]) == 2 and len(multi["coordinates"][1]) == 2
    assert catalogs.parse_wkt("LINESTRING(0 0,1 1)")["type"] == "LineString"
    assert catalogs.parse_wkt("GEOMETRYCOLLECTION EMPTY") is None


def test_contact_details_are_left_out():
    tags = {"name": "DC", "phone": "+1 555 0100", "contact:email": "a@b.c", "operator:email": "x", "fax": "1",
            "note": "call +44 20 7946 0000", "description": "Tier III", "communication:mobile_phone": "yes"}
    assert catalogs.public_tags(tags) == {"name": "DC", "description": "Tier III", "communication:mobile_phone": "yes"}
    assert catalogs.osm_ref("https://www.openstreetmap.org/relation/42") == ("relation", 42)


def test_oregon_cameras_from_the_inventory():
    payload = {"features": [
        {"attributes": {"cameraId": 764, "filename": "3rd St at Harwood_pid3527.JPG", "latitude": 44.3, "longitude": -120.85,
                        "title": "3rd St  at Harwood"}},
        {"attributes": {"cameraId": 1, "filename": "../etc/passwd", "latitude": 44.3, "longitude": -120.85}},
        {"attributes": {"cameraId": 2, "filename": "far.jpg", "latitude": 10, "longitude": 10}}]}
    rows = catalogs.tripcheck_rows(payload)
    assert [row["id"] for row in rows] == ["world-or-764"]
    assert rows[0]["name"] == "3rd St at Harwood"
    assert rows[0]["url"] == "https://www.tripcheck.com/roadcams/cams/3rd St at Harwood_pid3527.JPG"


def test_cameras_whose_image_is_gone_are_left_out(fresh):
    rows = [{"url": f"https://cams.test/{n}.jpg"} for n in range(10)]
    fetch = refresh.Fetcher(pause=0)
    with respx.mock() as router:
        router.head(url__regex=r"/9\.jpg").mock(return_value=httpx.Response(404))
        router.head(url__regex=r"/8\.jpg").mock(return_value=httpx.Response(503))
        router.head(url__regex=r"\.jpg").mock(return_value=httpx.Response(200))
        kept, gone = catalogs.alive(fetch, rows, workers=2)
    assert gone == 1 and len(kept) == 9  # a busy camera stays; only a missing one goes
    with respx.mock() as router:
        router.head(url__regex=r"\.jpg").mock(side_effect=httpx.ConnectError("down"))
        with pytest.raises(refresh.RefreshError, match="looks down"):
            catalogs.alive(fetch, rows)
    fetch.close()


def catalog_row(**values):
    row = {"id": "x", "data_type": "gtfs_rt", "entity_type": "vp", "status": "active", "urls.authentication_type": "0",
           "urls.direct_download": "https://feeds.test/vp.pb", "urls.license": "https://feeds.test/terms",
           "provider": "Metro", "location.municipality": "Town", "location.country_code": "XX",
           "location.bounding_box.minimum_latitude": "10", "location.bounding_box.maximum_latitude": "10.5",
           "location.bounding_box.minimum_longitude": "20", "location.bounding_box.maximum_longitude": "20.5"}
    row.update(values)
    return row


def test_transit_follows_moved_feeds_and_adds_open_ones():
    curated = [{"id": "own", "name": "Own", "url": "https://old.test/vp.pb", "lat": 0, "lon": 0, "radius": 50}]
    catalog = [catalog_row(id="old", status="deprecated", **{"urls.direct_download": "https://old.test/vp.pb", "redirect.id": "new"}),
               catalog_row(id="new", **{"urls.direct_download": "https://new.test/vp.pb"}),
               catalog_row(id="keyed", **{"urls.direct_download": "https://keyed.test/vp.pb", "urls.authentication_type": "2"}),
               catalog_row(id="nolicence", **{"urls.direct_download": "https://free.test/vp.pb", "urls.license": ""}),
               catalog_row(id="trips", entity_type="tu", **{"urls.direct_download": "https://trips.test/tu.pb"}),
               catalog_row(id="metro")]
    rows, moved, added = catalogs.transit_rows(curated, catalog)
    assert moved == 1 and rows[0]["url"] == "https://new.test/vp.pb" and rows[0]["id"] == "own"
    assert [row["id"] for row in rows[1:]] == ["mdb-metro"]
    assert added == 1 and rows[1]["catalog"] == "Mobility Database" and rows[1]["lat"] == 10.25


def test_hand_checked_transit_feeds_come_first(monkeypatch):
    rows = [{"id": "added", "lat": 42.36, "lon": -71.06, "radius": 50, "catalog": "Mobility Database"},
            {"id": "own", "lat": 42.5, "lon": -71.2, "radius": 50}]
    monkeypatch.setattr(surface, "transit_catalog", lambda: rows)
    assert [row["id"] for row in surface.transit_sources(42.36, -71.06)] == ["own", "added"]


def test_library_probes_ask_one_tile_in_the_coverage():
    entry = {"kind": "tiles", "source": {"format": "xyz", "url": "https://t.test/{z}/{x}/{y}.png", "maxZoom": 8},
             "coverage": {"bbox": [-1, -1, 1, 1]}}
    assert catalogs.probe_url(entry) == "https://t.test/8/128/128.png"
    entry["source"] = {"format": "bbox", "url": "https://t.test/export?bbox={bbox-epsg-3857}"}
    assert catalogs.probe_url(entry).startswith("https://t.test/export?bbox=0.0,-39135.758")
    assert catalogs.probe_url({"kind": "dataset", "source": {"format": "arcgis", "url": "https://a.test/0/"}}) == "https://a.test/0?f=json"


def test_library_notes_providers_that_failed_twice():
    entry = next(entry for entry in library.REGISTER["entries"] if entry["kind"] == "tiles")
    assert "not answering" not in library.layer_for({**entry, "health": {"failures": 1}}).access
    note = library.layer_for({**entry, "health": {"failures": 2, "last_ok": "2026-12-01"}}).access
    assert note.endswith("not answering since 2026-12-01")


# Last: the shared app client keeps its own network mock for the rest of the module.
def test_the_refresh_route_reports_state(app_client):
    report = app_client.get("/api/v1/data/refresh").json()
    assert report["enabled"] is False  # tests turn it off
    assert any(row["name"] == "cities" for row in report["datasets"])
