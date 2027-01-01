"""Finding layers by what a person means (services/meanings.py): the cards, the ranking, what was missed and complete answers."""

from time import perf_counter

import pytest

from app.services import lookup, meanings
from app.services.feeds.catalog import LAYERS


def ids(words, most=8, **options):
    return [row["layer"] for row in meanings.rank(words, most, **options)]


def _held():
    """Every id a card must exist for, under the name the tools use."""
    layers = {meanings.called(key): layer for key, layer in lookup.every_layer().items()}
    return layers, [name for name, parts in lookup.DATASETS.items() if len(parts) > 1]


def test_every_layer_has_a_card_written_by_hand():
    layers, whole = _held()
    without = [name for name in [*layers, *whole] if name not in meanings._written()["cards"] and (name in whole or layers[name].mode != "reference")]
    assert not without, f"write a card in meanings_data.json for: {', '.join(without)}"


def test_cards_are_whole_and_point_to_real_layers():
    layers, whole = _held()
    known, held = {*layers, *whole}, meanings._written()
    # Keys and a person's own library change what is in the catalog, so a card may be for a layer that is not here now.
    for name, one in held["cards"].items():
        least, most = (3, 8) if name in layers and layers[name].mode == "tiles" else (8, 15)
        assert least <= len(one["asks"]) <= most, f"{name} has {len(one['asks'])} ways of asking"
        assert len(set(one["asks"])) == len(one["asks"]) and one["about"].endswith("."), name
        assert one["subject"] in held["lists"], f"{name}: no complete answer is written for {one['subject']}"
        assert all(other in known | set(held["cards"]) and why for other, why in one.get("not_for", {}).items()), name
        assert one.get("after", name) in held["cards"] and set(one.get("places", ())) <= set(held["places"]), name


def test_a_card_is_found_under_every_name_the_tools_take():
    assert meanings.card("satellites")["layer"] == meanings.card("satellite")["layer"] == "all-satellites"
    assert meanings.card("brightest-satellites")["layer"] == "brightest-satellites"
    assert meanings.card("aircraft")["layer"] == "all-aircraft" and meanings.card("radar")["layer"] == "world-radar"
    card = meanings.card("air-quality")
    assert card["by_hand"] and card["subject"] == "air_quality" and "air-sensors" in card["not_for"] and len(card["asks"]) >= 8
    with pytest.raises(KeyError, match="no layer called nothing-here"):
        meanings.card("nothing-here")


def test_a_new_layer_works_at_once_without_a_card(monkeypatch):
    monkeypatch.setitem(LAYERS, "beehives", LAYERS["earthquakes"].model_copy(update={"id": "beehives", "name": "Beehives", "category": "Farming life", "description": "Beehives that keepers registered. More text."}))
    card = meanings.card("beehives")
    assert not card["by_hand"] and card["about"] == "Beehives that keepers registered." and card["subject"] == "farming_life"
    assert ids("where are beehives")[0] == "beehives"
    assert [row["id"] for row in meanings.complete(["beehives"])["always"]] == ["things", "count", "strongest"]


def test_what_a_row_says():
    row = meanings.rank("wildfires in Canada", 1)[0]
    assert row["layer"] == "canada-active-fires" and row["kind"] == "data" and 0 < row["score"] <= 1 and row["about"] and row["needs_place"] is False
    assert any("people also ask" in one for one in row["because"]) and "covers the place that was named" in row["because"]
    assert next(row for row in meanings.rank("how is the weather") if row["layer"] == "weather")["needs_place"] is True


def test_ids_are_ones_the_tools_take():
    layers, whole = _held()
    for words in ("satellites I can see with my eyes", "planes", "ships", "satellites"):
        assert all(name in layers or name in whole for name in ids(words))
    assert "satellites" not in ids("satellites") and ids("satellites")[0] == "all-satellites" and ids("planes in the air")[0] == "all-aircraft"


def test_places_decide_between_layers_of_different_countries():
    assert ids("wildfire near Sydney")[0] == "nsw-fires" and ids("wildfire near Calgary")[0] == "canada-active-fires" and ids("wildfire in Greece")[0] == "active-fires"
    assert ids("traffic camera in London")[0] == "london-cameras" and ids("traffic camera in Austin")[0] == "austin-cameras" and "austin-cameras" not in ids("traffic camera in London", 3)
    assert ids("weather warning in Miami")[0] == "nws-alerts"
    assert ids("should I worry about storms, tell us")[0] != "us-grid", "the word us is not the country"


def test_typing_mistakes_word_forms_and_other_languages():
    assert "earthquakes" in ids("eartquakes this weak", 2) and ids("volcanoe", 1) == ["global-volcanoes"]
    assert "earthquakes" in ids("erdbeben", 2) and "earthquakes" in ids("terremoto en chile", 2) and "active-fires" in ids("wo brennt es gerade", 2)
    assert ids("Málaga: ¿dónde hay un incendio?", 1) == ["active-fires"]


def test_nothing_fits_what_has_no_layer():
    for words in ("", "   ", "???", "tell me a joke", "zoom in", "the of and", "7700000", None):
        assert meanings.rank(words) == []
    assert meanings.rank("ship " * 3000, 2) and meanings.rank("earthquakes", 0) == []


def test_pictures_come_only_when_asked_for():
    assert all(row["kind"] == "data" for row in meanings.rank("where is it raining"))
    assert ids("where is it raining", modes=("tiles",))[0] in ("world-radar", "rain-radar")
    assert "sea-ice" in ids("frozen ocean", modes=("data", "tiles"))


def test_missed_names_what_the_choice_leaves_out():
    missed = lambda words, chosen: [row["layer"] for row in meanings.missed(words, chosen)]  # noqa: E731
    assert missed("earthquakes near nuclear plants", ["earthquakes"]) == ["power-plants"]
    assert missed("how is the air I breathe", ["earthquakes"]) == ["air-quality"]
    assert missed("earthquakes near nuclear plants", ["earthquakes", "power-plants"]) == []
    # A part of a chosen whole, the whole of a chosen part and another source of the same subject are covered.
    assert missed("satellites", ["satellites"]) == [] and missed("starlink satellites", ["all-satellites"]) == []
    assert missed("planes in the air", ["flights"]) == [] and missed("is the air clean", ["air-sensors"]) == []
    assert missed("the big quake in Chile", ["earthquake"]) == [] and missed("zoom in", []) == []
    assert missed("where is it burning", ["no-such-layer"]) == ["active-fires"]


def test_a_complete_answer():
    between = meanings.complete(["flight_paths"])
    assert [row["id"] for row in between["always"]] == ["direct_routes", "aircraft_flying", "airports", "airlines"] and between["also"][0]["id"] == "one_stop"
    assert {"flight_number", "aircraft", "height_speed"} <= {row["id"] for row in between["on_click"]} and "Timetables" in between["say"][0]
    two = meanings.complete(["earthquakes", "submarine-cables"], "relate")
    assert {"quakes", "lines"} <= {row["id"] for row in two["always"]} and len(two["always"]) <= 5 and len(two["say"]) == 2
    assert [row["id"] for row in meanings.complete(["earthquakes", "power-plants"], "relate")["always"]] == ["quakes", "plants", "pairs", "closest"]  # not how much power each source gives
    assert meanings.complete("earthquakes", "find")["also"] == [] and meanings.complete(["earthquakes"], "control")["always"] == []
    with pytest.raises(ValueError, match="show"):
        meanings.complete(["earthquakes"], "dance")


def test_every_layer_and_tool_has_a_complete_answer():
    layers, whole = _held()
    for name in [*whole, *(key for key, layer in layers.items() if layer.mode != "reference"), *meanings.TOOLS]:
        assert 2 <= len(meanings.complete([name])["always"]) <= 5, name
    said = meanings.subjects()
    assert {"flights", "one_quake", "storms", "iss", "borders"} <= set(said) and all(one["always"] and len(one["always"]) + len(one["also"]) < 200 for one in said.values())


def test_it_is_quick():
    meanings._index_of.cache_clear()
    started = perf_counter()
    meanings.rank("ships")
    assert perf_counter() - started < 0.6  # about 0.07 s; the room is for a busy machine
    started = perf_counter()
    for _ in range(50):
        meanings.rank("which planes fly close to the big storm over the Atlantic tonight")
    assert (perf_counter() - started) / 50 < 0.005


@pytest.mark.parametrize("says, word", [("show me the stations", "station"), ("stations in Berlin", "station"), ("where are the lines", "line"), ("any strikes today", "strike"), ("turn on the stations", "station"),
                                        ("weather stations in Peru", None), ("which power lines cross the river", None), ("show me the ships", None), ("plants that make electricity", None)])
def test_a_word_with_several_meanings_is_noticed_only_when_nothing_decides_it(says, word):
    found = meanings.two_ways(says)
    assert (found["word"] if found else None) == word
    assert not found or len(found["means"]) > 1


def test_every_meaning_leads_to_a_layer():
    held = meanings._written()
    assert all(one["layer"] in held["cards"] for means in held["either"].values() for one in means)
