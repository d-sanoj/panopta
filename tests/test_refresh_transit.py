"""The builder of the transit list: which feeds it takes, where it says they are, and what makes it keep the old list."""

import json
import time

import httpx
import pytest
import respx
from google.transit import gtfs_realtime_pb2

from app.services import datastore, refresh
from app.services.refresh import transit

TABLE = {"licences": [{"name": "Open terms", "url": "https://terms.test/open", "match": ["terms.test/open"], "feeds": ["asked"]}],
         "feeds": [{"id": "own", "name": "Own", "credit": "Own Lines", "country": "XX", "url": "https://own.test/vp.pb", "license": "Open terms"}],
         "extras": {"tram": {"mode": "tram"}}, "skip": {"rail": "in the Rail layer"}}
CITIES = [["Town", 10.2, 20.2, 50_000, "XX", "Q1"], ["Bigger", 10.45, 20.45, 90_000, "XX", "Q2"], ["Abroad", 14, 20, 900_000, "YY", "Q3"]]
COUNTRIES = {"XX": "Exland", "YY": "Whyland"}


def catalog_row(**values):
    row = {"id": "x", "data_type": "gtfs_rt", "entity_type": "vp", "status": "active", "urls.authentication_type": "0",
           "urls.direct_download": f"https://{values.get('id', 'x')}.test/vp.pb", "urls.license": "http://www.terms.test/open/",
           "provider": "Metro", "location.municipality": "Village", "location.country_code": "XX",
           "location.bounding_box.minimum_latitude": "10", "location.bounding_box.maximum_latitude": "10.5",
           "location.bounding_box.minimum_longitude": "20", "location.bounding_box.maximum_longitude": "20.5"}
    return row | values


def message(*vehicles, trips=(), age=0):
    """A GTFS-Realtime body with vehicles given as (id, lat, lon)."""
    feed = gtfs_realtime_pb2.FeedMessage()
    feed.header.gtfs_realtime_version = "2.0"
    feed.header.timestamp = int(time.time() - age)
    for name, lat, lon in vehicles:
        vehicle = feed.entity.add(id=name).vehicle
        vehicle.vehicle.id = name
        vehicle.position.latitude, vehicle.position.longitude = lat, lon
    for name in trips:
        feed.entity.add(id=f"trip {name}").trip_update.trip.trip_id = name
    return feed.SerializeToString()


def read(*args, **options):
    return transit.read_answer(message(*args, **options), time.time())


def test_only_open_feeds_under_terms_that_were_read_are_taken():
    rows = [catalog_row(id="good"), catalog_row(id="tram"), catalog_row(id="rail"),
            catalog_row(id="asked", **{"urls.license": ""}),  # its terms were found with the agency
            catalog_row(id="unknown", **{"urls.license": "https://terms.test/other"}), catalog_row(id="none", **{"urls.license": ""}),
            catalog_row(id="keyed", **{"urls.authentication_type": "2"}), catalog_row(id="old", status="deprecated"),
            catalog_row(id="trips", entity_type="tu"), catalog_row(id="twice", **{"urls.direct_download": "http://www.good.test/vp.pb"})]
    feeds = transit.candidates(rows, TABLE)
    assert [feed["id"] for feed in feeds] == ["good", "tram", "asked", "own"]
    assert feeds[1]["mode"] == "tram" and all(feed["license_url"] == "https://terms.test/open" for feed in feeds)


def test_names_and_boxes_of_the_catalog():
    assert transit.names_of("Bay Transportation Authority (BTA)") == ("BTA", "Bay Transportation Authority (BTA)")
    assert transit.names_of("Town Buses; Other") == ("Town Buses", "Town Buses")
    assert transit.catalog_box(catalog_row()) == (10, 20, 10.5, 20.5)
    for wrong in ({"minimum_latitude": ""}, {"minimum_latitude": "-3", "minimum_longitude": "-3"}, {"maximum_longitude": "120"}, {"maximum_latitude": "9"}):
        assert transit.catalog_box(catalog_row(**{f"location.bounding_box.{key}": value for key, value in wrong.items()})) is None


def test_what_counts_as_a_working_feed():
    good = read(("a", 10.1, 20.1), ("nowhere", 0, 0), ("grid zero", -5.98386, -1.36308), ("beyond", 95, 20), ("nan", float("nan"), 20))
    assert good.trouble is None and list(good.vehicles) == [("a", "")]
    assert read(age=3600).trouble is None  # nothing driving at night
    assert "30 days" in read(("a", 10.1, 20.1), age=30 * 86_400).trouble
    assert transit.read_answer(b"<html>not a feed</html>", 0).trouble
    assert transit.read_answer(b"", 0).trouble


def test_asking_never_raises(monkeypatch):
    monkeypatch.setattr(transit, "MAX_BYTES", 1000)
    replies = {"ok": httpx.Response(200, content=message(("a", 10.1, 20.1))), "quiet": httpx.Response(204), "gone": httpx.Response(404),
               "large": httpx.Response(200, content=b"x" * 1001), "slow": httpx.ReadTimeout("slow"), "down": httpx.ConnectError("down")}
    with respx.mock, httpx.Client() as http:
        routes = {name: respx.get(f"https://{name}.test/vp.pb") for name in replies}
        for name, reply in replies.items():
            routes[name].mock(**({"side_effect": reply} if isinstance(reply, Exception) else {"return_value": reply}))
        answers = dict(zip(replies, transit.ask_all(http, [{"url": f"https://{name}.test/vp.pb"} for name in replies]), strict=True))
    assert [name for name, answer in answers.items() if not answer.trouble] == ["ok", "quiet"]
    assert "404" in answers["gone"].trouble and "MB" in answers["large"].trouble
    # Only a feed that gave no answer at all is asked a second time.
    assert [routes[name].call_count for name in replies] == [1, 1, 1, 1, 2, 2]


def test_a_box_leaves_out_wrong_positions_and_joins_what_touches():
    seen = transit.seen_box([(10.1, 20.1), (10.2, 20.2), (10.3, 20.3), (48, 2)])
    assert 10 < seen[0] < 10.1 and 10.3 < seen[2] < 10.4
    assert transit.seen_box([]) is None and transit.joined(None, None) is None
    assert transit.joined((10, 20, 11, 21), None, (10.5, 20, 12, 21)) == (10, 20, 12, 21)
    assert transit.joined((10, 20, 11, 21), (40, 2, 41, 3)) == (10, 20, 11, 21)


def test_regions():
    feed = {"country": "XX", "place": "Village", "credit": "Lines"}
    name = lambda box, **values: transit.region_of(feed | values, box, CITIES, COUNTRIES)  # noqa: E731
    assert name((10.1, 20.1, 10.3, 20.3)) == "Town, Exland"
    assert name((10.6, 20.6, 10.7, 20.7)) == "Village, Exland"      # no known city inside
    assert name((8, 18, 12, 22)) == "Exland"                        # much of the country
    assert name((13.9, 19.9, 14.1, 20.1)) == "Abroad, Whyland"      # filed under the wrong country
    assert transit.region_of(feed | {"country": "", "place": ""}, (10.1, 20.1, 10.3, 20.3), [], {}) == "Lines"


def test_doubles_are_found_by_vehicles_and_by_trips():
    city = [("1", 10.1, 20.1), ("2", 10.2, 20.2), ("3", 10.3, 20.3)]
    answers = [read(*city), read(*city, ("4", 10.4, 20.4)), read(*((name, lat + 5, lon) for name, lat, lon in city)),
               read(trips="abcd"), read(trips="abcde"), read(trips="ab"), read(), read()]
    assert transit.doubles([{"id": str(number)} for number in range(8)], answers) == {0, 3}


def test_a_listed_feed_may_fail_a_few_times():
    feeds = transit.candidates([catalog_row(id="good")], {**TABLE, "feeds": []})
    rows, _ = transit.listed_feeds(feeds, [read(("a", 10.2, 20.2))], {}, CITIES, COUNTRIES)
    assert rows[0]["region"] == "Town, Exland" and "misses" not in rows[0] and rows[0]["box"] == [10, 20, 10.5, 20.5]
    broken = [transit.Answer("answered 503")]
    for misses in range(1, transit.MISSES_ALLOWED + 1):
        rows, _ = transit.listed_feeds(feeds, broken, {row["id"]: row for row in rows}, CITIES, COUNTRIES)
        assert rows[0]["misses"] == misses
    assert transit.listed_feeds(feeds, broken, {rows[0]["id"]: rows[0]}, CITIES, COUNTRIES)[0] == []
    assert transit.listed_feeds(feeds, broken, {}, CITIES, COUNTRIES)[0] == []  # never worked here


@pytest.fixture
def folders(tmp_path, monkeypatch):
    bundled = tmp_path / "bundled"
    (bundled / "places").mkdir(parents=True)
    (bundled / "places/cities.json").write_text(json.dumps({"rows": CITIES}))
    (bundled / transit.LICENCES).write_text(json.dumps(TABLE))
    monkeypatch.setattr(datastore, "BUNDLED", bundled)
    monkeypatch.setattr(datastore, "FRESH", tmp_path / "fresh")


def catalog_text(rows):
    head = list(rows[0])
    return "\n".join([",".join(head)] + [",".join(row[key] for key in head) for row in rows]) + "\n"


def test_the_whole_run(folders):
    rows = [catalog_row(id="good")] + [catalog_row(id=f"n{number}", data_type="gtfs") for number in range(1000)]
    fetch, said = refresh.Fetcher(pause=0), []
    with respx.mock(assert_all_called=False) as router:
        catalog = router.get(transit.CATALOG).mock(return_value=httpx.Response(200, text=catalog_text(rows)))
        router.get("https://good.test/vp.pb").mock(return_value=httpx.Response(200, content=message(("a", 10.2, 20.2))))
        own = router.get("https://own.test/vp.pb").mock(return_value=httpx.Response(200, content=message(("b", 10.44, 20.44))))
        listed = json.loads(transit.transit(fetch, said.append)[transit.SOURCES])
        assert [row["id"] for row in listed] == ["own", "good"] and said[-1] == "2 feeds listed"
        own.mock(return_value=httpx.Response(500))
        with pytest.raises(refresh.RefreshError, match="Only 1 of 2"):
            transit.transit(fetch, said.append)
        catalog.mock(return_value=httpx.Response(200, text=catalog_text(rows[:20])))
        with pytest.raises(refresh.RefreshError, match="incomplete"):
            transit.transit(fetch, said.append)
    fetch.close()


def test_the_shipped_list_and_its_terms_agree():
    listed = json.loads((datastore.BUNDLED / transit.SOURCES).read_text(encoding="utf-8"))
    table = json.loads((datastore.BUNDLED / transit.LICENCES).read_text(encoding="utf-8"))
    names = {row["name"]: row["url"] for row in table["licences"]}
    assert len(listed) > 300 and len({row["id"] for row in listed}) == len(listed)
    assert all(names[row["license"]] == row["license_url"] and row["credit"] and row["region"] for row in listed)
    assert all(row["license"] in names for row in table["feeds"])
    assert not [row["id"] for row in listed if "token=" in row["url"]], "somebody else's access code"


def test_an_access_code_that_is_not_needed_is_left_out():
    home = "https://proxy.transport.data.gouv.fr/resource/lines"
    assert transit.without_code(f"{home}?token=abc") == home
    assert transit.without_code(f" {home}?part=2&token=abc") == f"{home}?part=2"
    assert transit.without_code("https://own.test/vp.pb?token=abc") == "https://own.test/vp.pb?token=abc", "elsewhere it may be needed"
