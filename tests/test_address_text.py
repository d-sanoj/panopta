"""Reading addresses in the orders and scripts people write them, and deciding which mapped house each one is."""

import pytest

from app.controllers import layers as routes
from app.services import address_text, addresses, places
from app.services.feeds import surface
from app.services.feeds.geo import point
from app.services.feeds.http import FeedError


@pytest.mark.parametrize(("text", "number", "query"), [
    ("Marienplatz 8, München", "8", "Marienplatz 8, München"),
    ("Friedrichstraße 43 10117 Berlin", "43", "Friedrichstraße 43, 10117 Berlin"),
    ("Dam 1 Amsterdam", "1", "Dam 1, Amsterdam"),
    ("Avenida Paulista, 1578, São Paulo", "1578", "Avenida Paulista 1578, São Paulo"),
    ("Avenida 9 de Julio 1000, Buenos Aires", "1000", "Avenida 9 de Julio 1000, Buenos Aires"),
    ("Carrera 6 # 15-88, Bogotá", "15-88", "Carrera 6 15-88, Bogotá"),
    ("Krakowskie Przedmieście 46/48, Warszawa", "46/48", "Krakowskie Przedmieście 46/48, Warszawa"),
    ("Via Roma 12 A, Torino", "12a", "Via Roma 12 A, Torino"),
    ("Москва, ул. Арбат, д. 53", "53", "ул. Арбат 53, Москва"),
    ("서울특별시 종로구 세종대로 175", "175", "서울특별시 종로구 세종대로 175"),
    ("شارع التحرير ١٢، القاهرة", "12", "شارع التحرير 12, القاهرة"),
    ("上海市浦东新区世纪大道1号", "1", "世纪大道 1, 浦东新区, 上海市"),
    ("台北市信義區信義路五段7號", "7", "信義路五段 7, 信義區, 台北市"),
    ("東京都港区芝公園4-2-8", "4-2-8", "芝公園四丁目, 港区, 東京都"),
    ("東京都港区芝公園四丁目2番8号", "4-2-8", "芝公園四丁目, 港区, 東京都"),
    ("12 bis Rue de Rivoli, Paris", "12bis", "12 bis Rue de Rivoli, Paris"),
    ("1bis Place Antonin Jutard, Lyon", "1bis", "1bis Place Antonin Jutard, Lyon"),
    ("999/9 Rama I Road, Bangkok", "999/9", "999/9 Rama I Road, Bangkok"),
    ("10 St James's Street, London", "10", "10 St James's Street, London"),
    ("Flat 2, 10 Downing Street, London", "10", "10 Downing Street, London"),
])
def test_an_address_is_read_in_the_order_it_is_written(text, number, query):
    found = address_text.read(text)
    assert (found.number, found.query) == (number, query)


@pytest.mark.parametrize("text", ["Pier 39, San Francisco", "Route 66", "Area 51, Nevada", "Road No. 36, Jubilee Hills, Hyderabad", "Calle 5, Cali",
                                  "Straße des 17. Juni, Berlin", "Avenida 9 de Julio, Buenos Aires", "Unter den Linden, 10117 Berlin",
                                  "Main Street, Sydney NSW 2000", "9/11 Memorial", "Hyderabad, Pakistan", "32.5, -96.5", "東京タワー", "", "42"])
def test_a_name_or_a_postal_code_is_not_a_house_number(text):
    assert address_text.read(text) is None


def test_both_numbers_of_a_czech_house_are_its_own():
    assert address_text.same_number("233/47", "47", either=True) == 1
    assert verified(house("233/47", "Nerudova", "Prague, 118 00, Czechia", 14.3977, 50.0887), "Nerudova 47, Prague")
    assert not verified(house("62/2", "Pärnu maantee", "Tallinn, Estonia", 24.745, 59.43), "Pärnu maantee 2, Tallinn")


def test_a_street_is_found_without_its_direction_but_a_house_is_not():
    address = address_text.read("1177 N Race St, Denver, CO")
    assert address_text.fit_loosely("Race Street", address).grade == 2 and address_text.fit("Race Street", address).grade == 0


def test_japanese_numbers_name_a_block():
    assert address_text.read("東京都千代田区永田町1丁目7番1号").blocks == (("永田町一丁目", "7"),)
    assert address_text.town_blocks("銀座", ["12", "3"]) == (("銀座十二丁目", "3"), ("銀座", "12"))


@pytest.mark.parametrize(("mapped", "asked", "same"), [
    ("43", "43", 2), ("12 bis", "12bis", 2), ("７號", "7", 2), ("15 88", "15-88", 2), ("43-45", "43", 1), ("468/26", "468", 1), ("62/2", "2", 0),
    ("1514,1516,1516 BIS", "1514", 1), ("43-12", "43", 0), ("7A", "7", 0), ("143", "43", 0), (None, "43", 0)])
def test_a_mapped_number_may_cover_the_one_asked_for(mapped, asked, same):
    assert address_text.same_number(mapped, asked) == same


@pytest.mark.parametrize(("road", "written", "grade"), [
    ("Via dei Condotti", "Via Condotti 86, Roma", 2), ("Carrer de Quevedo", "Calle Quevedo 2, Valencia", 2), ("KR 6", "Carrera 6 15-88, Bogotá", 2),
    ("Schmalbeinstraße", "Schmalbeinstr. 35, Köln", 2), ("Rue de la Loi - Wetstraat", "Rue de la Loi 16, Bruxelles", 2), ("세종대로", "서울특별시 종로구 세종대로 175", 2),
    ("Arbat Street", "улица Арбат 53, Москва", 1),
    ("Calle 6", "Carrera 6 15-88, Bogotá", 0), ("Main Avenue", "12 Main Street, Springfield", 0), ("North Main Street", "12 Main Street, Springfield", 0)])
def test_streets_compare_by_name_and_kind(road, written, grade):
    assert address_text.fit(road, address_text.read(written)).grade == grade


def test_a_word_the_mapped_street_lacks_is_left_to_be_confirmed():
    found = address_text.fit("De la Reserva Boulevard", address_text.read("Malecón de la Reserva 610, Lima"))
    assert found.grade == 2 and found.left == ("malecon",)


def house(number, street, line, lon, lat, source="OpenStreetMap (Nominatim)", **more):
    return point(lon, lat, f"{number} {street}", line, Source=source, Pin=addresses.EXACT, **{"House number": number, "Street": street, **more})


def verified(feature, text):
    addresses.judge(feature, address_text.read(text))
    return feature.properties.get("Locality verified")


def test_a_city_in_another_language_is_confirmed_only_by_a_service_that_matches_every_word():
    line = "Prague, 118 00, Czechia"
    assert verified(house("47", "Nerudova", line, 14.3977, 50.0887), "Nerudova 47, Praha")
    assert not verified(house("47", "Nerudova", line, 14.3977, 50.0887, "OpenStreetMap (Photon)"), "Nerudova 47, Praha")


def test_a_province_named_like_the_city_is_not_the_city():
    assert not verified(house("2", "Calle Quevedo", "Buñol, Valencia, 46360, Spain", -0.7906, 39.4192), "Calle Quevedo 2, Valencia")


def test_other_country_and_missing_type_need_a_choice():
    assert not verified(house("12", "Karl Johans gate", "Oslo, 0154, Norway", 10.74, 59.913), "Karl Johans gate 12, Oslo, Sweden")
    assert not verified(house("12", "Main Street", "Austin, Texas, United States", -97.74, 30.27), "12 Main, Austin, Texas")


def test_every_shop_of_a_building_is_one_answer_and_a_flat_is_its_house():
    address = address_text.read("Marienplatz 8, München")
    rows = [house("8", "Marienplatz", "Munich, Bavaria, 80331, Germany", 11.5755 + step / 5000, 48.1377, Kind=kind) for step, kind in enumerate(["amenity", "shop", "building"])]
    kept = addresses.settle([(row, *addresses.judge(row, address)) for row in rows], address)
    assert [row.properties["Kind"] for row in kept] == ["building"]
    flat = house("11/444", "Hagley Avenue", "Christchurch, Canterbury, 8011, New Zealand", 172.62, -43.54)
    assert addresses.judge(flat, address_text.read("444 Hagley Avenue, Christchurch")) == (2, 2)
    assert flat.properties["title"] == "444 Hagley Avenue"


def test_the_town_itself_comes_before_its_neighbours():
    address = address_text.read("Zentralstrasse 1, Zürich")
    rows = [house("1", "Zentralstrasse", f"{town}, Zurich, Switzerland", lon, 47.38) for town, lon in (("Volketswil", 8.60), ("Zurich", 8.52))]
    kept = addresses.settle([(row, *addresses.judge(row, address)) for row in rows], address)
    assert [row.properties["subtitle"].split(",")[0] for row in kept] == ["Zurich"]


# --- the whole lookup, with services that answer from a table --------------------------------------------

def service(answers, asked=None):
    async def lookup(_client, query, _near=None, **_more):
        if asked is not None:
            asked.append(query)
        rows = answers.get(query, [])
        if isinstance(rows, Exception):
            raise rows
        return [row.model_copy(deep=True) for row in rows]
    return lookup


def road(name, lon, lat, line, area, source="OpenStreetMap (Nominatim)"):
    return point(lon, lat, name, line, Source=source, Street=name, Area=area, Kind="road")


@pytest.fixture
def world(monkeypatch):
    def build(nominatim, photon=None, tile=()):
        asked = []
        monkeypatch.setattr(routes, "nominatim_places", service(nominatim, asked))
        monkeypatch.setattr(surface, "place_search", service(photon or {}))

        async def overture(_client, _lat, _lon, keep=None, _reach=0):
            return [point(lon, lat, text, line, address=text, street=street) for lon, lat, text, street, line in tile if keep(text, street)]
        monkeypatch.setattr(places, "overture_addresses", overture)
        return asked
    return build


async def test_a_number_the_geocoders_lack_is_read_from_the_tiles_along_the_street(world):
    asked = world({"Coupure, Gent": [road("Coupure Links", 3.71, 51.05, "Ghent, Belgium", "Ghent, Gent")]},
                  tile=[(3.7123, 51.0512, "457 Coupure", "Coupure", "9000, BE"), (3.7124, 51.0513, "459 Coupure", "Coupure", "9000, BE")])
    found, note = await routes.remote_places(None, "Coupure 457, Gent")
    assert asked == ["Coupure 457, Gent", "Coupure, Gent"] and note is None
    assert [row.properties["title"] for row in found] == ["457 Coupure"] and found[0].properties["Locality verified"]


async def test_a_house_in_the_right_town_beats_the_same_address_elsewhere(world):
    world({"CALLE QUEVEDO 2, Valencia": [house("2", "Calle Quevedo", "Buñol, Valencian Community, 46360, Spain", -0.7906, 39.4192)],
           "CALLE QUEVEDO, Valencia": [road("Carrer de Quevedo", -0.3806, 39.4695, "Ciutat Vella, Valencia", "Ciutat Vella, Valencia")]},
          tile=[(-0.3805, 39.4694, "2 CALLE QUEVEDO", "CALLE QUEVEDO", "46001, ES")])
    found, _ = await routes.remote_places(None, "CALLE QUEVEDO 2, Valencia")
    assert [(row.properties["title"], row.properties["subtitle"], row.properties["Locality verified"]) for row in found] == [("2 Calle Quevedo", "Valencia, 46001, ES", True)]


async def test_a_block_in_japan_says_it_is_not_the_door(world):
    world({"芝公園四丁目, 港区, 東京都": [point(139.748, 35.656, "芝公園四丁目", "港区", Source="OpenStreetMap (Nominatim)", Area="芝公園四丁目, 港区", **{"Country code": "JP"})]},
          tile=[(139.7455, 35.6586, "2 芝公園四丁目", "芝公園四丁目", "JP"), (139.7475, 35.6586, "3 芝公園四丁目", "芝公園四丁目", "JP")])
    found, _ = await routes.remote_places(None, "東京都港区芝公園4-2-8")
    assert [(row.properties["title"], row.properties["Pin"], row.properties["Locality verified"]) for row in found] == [("芝公園四丁目 2", addresses.BLOCK, True)]


async def test_a_missing_number_offers_the_street_and_says_so(world):
    street = road("Friedrichstrasse", 13.39, 52.51, "Mitte, Berlin", "Mitte, Berlin")
    world({"Friedrichstraße 9999, Berlin": [street], "Friedrichstraße, Berlin": [street]})
    found, _ = await routes.remote_places(None, "Friedrichstraße 9999, Berlin")
    assert [row.properties.get("missing_number") for row in found] == ["9999"]
    world({"9999 Main Street, Springfield": []})
    assert await routes.remote_places(None, "9999 Main Street, Springfield") == ([], None)


async def test_a_dead_service_still_reads_as_an_outage(world):
    world({"Dam 1, Amsterdam": FeedError("down")}, {"Dam 1, Amsterdam": FeedError("down")})
    assert await routes.remote_places(None, "Dam 1, Amsterdam") == ([], routes.PLACES_DOWN)


async def test_the_search_box_goes_to_one_confirmed_house_and_reports_a_missing_number():
    from app.services import basic

    async def look(rows):
        async def find(_text):
            return rows
        return await basic.search("Marienplatz 8, München", find)
    one = house("8", "Marienplatz", "Munich, Bavaria, 80331, Germany", 11.5755, 48.1377, **{"Locality verified": True})
    found = await look([one])
    assert found["exact"] == 0 and found["address"] == "found"
    found = await look([point(11.5, 48.1, "Marienplatz", "Munich", missing_number="8")])
    assert found["exact"] is None and found["address"] == "missing" and len(found["places"]) == 1
