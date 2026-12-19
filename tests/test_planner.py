"""The plan route's checks: what a model may not slip in, and how a wrong plan is put right. The model is a stub that
replays the mistakes real local models made."""

import json

import pytest

from app.models.plan import Plan
from app.services import code_agent, grounding, lookup, planner

REGION = {"kind": "region", "name": "Texas", "said": "above Texas"}
CONTROLS = [{"id": "globe.seafloor", "does": "Show the sea floor in 3D"}, {"id": "globe.frame-rate", "does": "Show the FPS counter (frame rate)"}]
SHOWN = {"groups": [{"name": "Aircraft", "count": 5, "matched": 5, "items": list("ABCDE")}],
         "last_request": {"layer": "flights", "scope": {"kind": "near", "name": "Dallas", "radius_km": 150}, "query": {"limit": 5}}}


def show(**parts):
    return {"do": "show", "keep": None, "layer": "flights", "limit": None, "rank": None, "scope": REGION, **parts}


def problems(request, *steps, **options):
    return " ".join(grounding.check(Plan.model_validate({"steps": list(steps)}), request, **options))


def steps(request, *plan, context=None):
    return planner.prepare(Plan.model_validate({"steps": list(plan)}), request, context or {}, CONTROLS)


@pytest.mark.parametrize("text, expected", [
    ("five fastest", [5]), ("2 hundred miles", [200]), ("one hundred and fifty km", [150]), ("twenty five", [25]), ("20,000 feet", [20000]),
    ("20k feet", [20000]), ("follow UAL123", []), ("buildings in 3d", []), ("keep both groups", []), ("मुझे पाँच विमान", [5]), ("-12.5 degrees", [-12.5])])
def test_numbers_people_write(text, expected):
    assert grounding.numbers(text) == expected


def test_a_plain_request_passes():
    assert not problems("show me flight flying above Texas", show())


@pytest.mark.parametrize("request_text, step, said", [
    ("show flights above Texas", show(limit=5), "did not ask for 5"),
    ("show flights above Texas", show(scope={"kind": "near", "name": "Texas", "said": "above Texas", "distance": 50, "unit": "km"}), "does not say 50"),
    ("show flights above Texas", show(rank={"by": "ground_speed_kt", "order": "desc", "said": "fastest"}), "did not ask for an order"),
    ("show flights above Texas", show(where=[{"field": "ground_speed_kt", "op": ">", "said": "flights", "unit": None, "value": 0}]), "gives no number"),
    ("show flights above india", show(), "not in this request"),
    ("show planes near Tokyo", show(scope={"kind": "region", "name": "Tokyo", "said": "near Tokyo"}), "Use scope near"),
    ("the five fastest flights above Texas", show(rank={"by": "ground_speed_kt", "order": "desc", "said": "fastest"}), "says 5 but the plan does not use it"),
    ("show one aircraft above Texas", show(), "Set limit to 1"),
])
def test_invented_and_dropped_constraints_are_refused(request_text, step, said):
    assert said in problems(request_text, step)


def test_undo_and_the_same_again_are_held_to_their_steps():
    assert "Use the undo step" in problems("undo", {"do": "clear_marks"})
    assert "Use again" in problems("do the same above Texas", show(), last={"layer": "flights"})


def test_distances_become_kilometres_and_a_state_is_never_a_circle():
    near = {"kind": "near", "name": "Dallas", "said": "near Dallas", "distance": 10, "unit": "miles"}
    assert steps("10 miles near Dallas", show(scope=near))[0]["scope"]["radius_km"] == pytest.approx(16.09344)
    assert steps("near Texas", show(scope={"kind": "near", "name": "Texas", "said": "near Texas"}))[0]["scope"] == {"kind": "region", "name": "Texas"}
    edge = steps("100 km near Texas", show(scope={"kind": "near", "name": "Texas", "said": "near Texas", "distance": 100, "unit": "km"}))
    assert edge[0]["scope"] == {"kind": "around", "name": "Texas", "radius_km": 100}


def test_a_named_place_never_becomes_the_world():
    with pytest.raises(planner.Refused, match="names Texas"):
        steps("planes in texas", show(scope={"kind": "world"}))


def test_the_whole_of_a_layer_is_the_layer_itself():
    assert steps("all ships", show(layer="ships", scope={"kind": "world"})) == [
        {"do": "layer", "layer": layer, "name": lookup.layer_name(layer), "set": "on"} for layer in lookup.DATASETS["vessels"]]


def test_one_named_thing_does_not_switch_its_layer_on():
    iss = {"do": "isolate", "target": {"kind": "named", "layer": "satellites", "name": "ISS"}}
    assert [step["do"] for step in steps("show the ISS", {"do": "layer", "layer": "satellites", "set": "on"}, iss)] == ["isolate"]


def test_pointing_needs_something_to_point_at():
    it = {"do": "fly_to", "target": {"kind": "it"}}
    with pytest.raises(planner.Refused, match="nothing is selected"):
        steps("fly to it", it)
    with pytest.raises(planner.Refused, match="5 things are shown"):
        steps("fly to it", it, context=SHOWN)
    with pytest.raises(planner.Refused, match="only 5 results"):
        steps("fly to number 9", {"do": "fly_to", "target": {"kind": "item", "number": 9}}, context=SHOWN)
    assert steps("fly to it", it, context={**SHOWN, "focus": "A, Aircraft"})


def test_after_a_search_that_found_nothing_the_person_is_asked():
    near = show(layer="airports", keep="keep both", scope={"kind": "near_results", "distance": 30, "unit": "km"})
    (step,) = steps("airports within 30 km of those", near, context={"last_search_failed": "The last search found no earthquakes."})
    assert step["do"] == "ask" and "found no earthquakes" in step["text"]


def test_the_last_place_is_not_carried_into_a_request_that_does_not_name_it():
    with pytest.raises(planner.Refused, match="does not name Dallas"):
        steps("airports near those", show(layer="airports", scope={"kind": "near", "name": "Dallas", "said": "near those"}), context=SHOWN)


def test_actions_are_checked_against_their_own_arguments():
    assert "needs place" in lookup.action_problem("mark_place", {}) or "place" in str(lookup.actions()["mark_place"])
    assert "no action called" in lookup.action_problem("eval", {})
    assert "no argument colour" in lookup.action_problem("weather_here", {"colour": "red"})


def test_data_nobody_has_is_not_searched_for_and_close_names_are_offered():
    def look(what):
        return steps("show it", {"do": "action", "name": "show_on_map", "args": {"what": what}})
    with pytest.raises(planner.Refused) as refused:
        look("fps countr")
    assert "globe.frame-rate" in str(refused.value.problems)
    assert look("flights") and look("news tv")


@pytest.mark.parametrize("name, expected", [("flights", "flights"), ("ships", "vessels"), ("planes", "flights"), ("submarine cables", "submarine-cables")])
def test_layer_names(name, expected):
    assert lookup.layer(name)[0] == expected


def test_a_name_that_fits_several_layers_is_not_guessed():
    found, others = lookup.layer("volcanoes")
    assert found is None and "volcano-alerts" in others


# --- The loop ----------------------------------------------------------------------------------------

@pytest.fixture
def model(monkeypatch):
    """A model that gives these replies in turn, and remembers what it was told."""
    def play(*replies):
        told, left = [], list(replies)

        async def think(client, provider, system, conversation, **options):
            told.append(conversation[-1]["content"])
            reply = left.pop(0) if len(left) > 1 else left[0]
            return {"reply": reply if isinstance(reply, str) else json.dumps({"steps": reply}), "provider": provider,
                    "usage": {"input_tokens": 10, "output_tokens": 5, "cost_usd": 0}}
        monkeypatch.setattr(code_agent, "think", think)
        return told
    return play


async def test_a_wrong_plan_goes_back_once_and_the_corrected_one_is_used(model):
    told = model([show(limit=5)], [show()])
    made = await planner.plan(None, "local", "show flights above Texas", {})
    assert made["steps"][0]["query"] == {} and len(made["attempts"]) == 2 and made["usage"]["input_tokens"] == 20
    assert "did not ask for 5" in told[1]


async def test_the_same_wrong_plan_twice_stops_and_nothing_runs(model):
    told = model([show(limit=5)])
    made = await planner.plan(None, "local", "show flights above Texas", {})
    assert made["refused"] and "steps" not in made and len(told) == 2
    assert made["note"].startswith("I did not change anything")


async def test_a_reply_that_is_not_a_plan_is_refused_readably(model):
    model("I would be happy to help!")
    made = await planner.plan(None, "local", "show flights above Texas", {})
    assert made["refused"] and "could not find a way" in made["note"]


async def test_look_up_answers_inside_the_loop(model):
    told = model([{"do": "look_up", "what": "sea floor"}], [{"do": "control", "name": "globe.seafloor", "said": "sea floor", "value": True}])
    made = await planner.plan(None, "local", "turn on the sea floor", {}, controls=CONTROLS)
    assert "globe.seafloor" in told[1] and made["steps"] == [{"do": "control", "control": "globe.seafloor", "value": True}]


async def test_data_the_request_never_names_is_questioned_once(model):
    world = show(layer="flights", scope={"kind": "world"})
    switch = {"do": "control", "name": "globe.frame-rate", "said": "frame rate", "value": True}
    told = model([world], [switch])
    made = await planner.plan(None, "local", "show the frame rate", {}, controls=CONTROLS)
    assert "no word of" in told[1] and "globe.frame-rate" in told[1] and made["steps"][0]["control"] == "globe.frame-rate"


async def test_a_part_no_step_covers_goes_back_by_name(model):
    sea = {"do": "control", "name": "globe.seafloor", "said": "turn on the see flor", "value": True}
    told = model([sea], [sea, {**sea, "name": "globe.frame-rate", "said": "show fps countr"}])
    made = await planner.plan(None, "local", "turn on the see flor and show fps countr", {}, controls=CONTROLS)
    assert 'No step does "show fps countr"' in told[1] and "globe.frame-rate" in told[1] and len(made["steps"]) == 2


@pytest.mark.parametrize("request_text, said", [("please turn on the sea floor now", "sea floor"), ("hide the sea floor", "sea floor"), ("turn on the sea floor", "turn on the sea floor")])
def test_politeness_is_not_a_missing_part(request_text, said):
    plan = Plan.model_validate({"steps": [{"do": "control", "name": "globe.seafloor", "said": said, "value": True}]})
    assert not planner.skipped(plan, request_text, CONTROLS)


def test_a_comparison_never_switches_the_whole_layer_on():
    with pytest.raises(planner.Refused, match="whole layer"):
        steps("compare that with the 12 hours before", {"do": "compare", "with": "previous_window"}, {"do": "layer", "layer": "flights", "set": "on"}, context=SHOWN)
    assert steps("turn the flights layer on", {"do": "layer", "layer": "flights", "set": "on"}, context=SHOWN)


def test_a_search_never_brings_its_whole_layer_along():
    with pytest.raises(planner.Refused, match="whole layer"):
        steps("show flights above Texas", show(), {"do": "layer", "layer": "flights", "set": "on"})


def test_an_order_already_says_which_one():
    ranked = show(rank={"by": "ground_speed_kt", "order": "desc", "said": "fastest"})
    assert "already says which one" in problems("follow the fastest plane above Texas", ranked, {"do": "ask", "text": "Which one?"})


def test_a_small_word_the_model_added_to_a_quote_is_forgiven_but_not_a_place():
    read = {"do": "read", "group_by": None, "layer": "flights", "limit": None, "measure": None, "rank": None}
    asked = "combien d'avions survolent l'Inde ?"
    assert not problems(asked, {**read, "scope": {"kind": "region", "name": "India", "said": "in l'Inde"}}, locale="fr")
    assert "not in this request" in problems(asked, {**read, "scope": {"kind": "region", "name": "France", "said": "en France"}}, locale="fr")


def test_only_some_of_them_narrows_the_globe():
    read = {"do": "read", "group_by": None, "layer": "flights", "limit": 2, "measure": None, "rank": {"by": "ground_speed_kt", "order": "desc", "said": "fastest"}, "scope": {"kind": "results"}}
    assert "Use again" in problems("just the 2 fastest", read) and "Use again" not in problems("which 2 are fastest", read)
    faster = {**read, "limit": None, "rank": None, "where": [{"field": "ground_speed_kt", "op": ">", "said": "above 587 knots", "unit": "knots", "value": 587}]}
    assert "Use again" in problems("only those above 587 knots", faster) and "Use again" not in problems("are any above 587 knots", faster)


def test_a_question_about_one_numbered_result_is_pointed_at_its_details():
    read = {"do": "read", "group_by": None, "layer": "flights", "limit": None, "measure": "ground_speed_kt", "rank": None, "scope": {"kind": "results"}}
    assert '"do":"details","target":{"kind":"item","number":3}' in problems("how fast is the third one", read)


def test_a_stretch_of_time_is_a_window_and_not_a_filter():
    rule = {"field": "when", "op": ">=", "said": "in the last 3 days", "unit": "days", "value": 3}
    assert '"when":{"last":NUMBER' in problems("quakes above Texas in the last 3 days", show(layer="earthquakes", where=[rule]))


def test_the_name_of_the_layer_is_never_a_filter():
    with pytest.raises(planner.Refused, match="not a filter"):
        steps("which jets are above Texas", show(where=[{"field": "type", "op": "contains", "said": "jets", "unit": None, "value": "jets"}]))
    assert steps("cargo planes above Texas", show(where=[{"field": "type", "op": "contains", "said": "cargo", "unit": None, "value": "cargo"}]))


def test_a_short_misspelled_word_suggests_but_does_not_decide():
    assert lookup.control("see flor", CONTROLS) == (None, ["globe.seafloor"])
    assert lookup.layer("jets")[0] == "flights" and lookup.layer("cats")[0] is None


async def test_a_sentence_in_place_of_a_step_is_questioned(model):
    sea = {"do": "control", "name": "globe.seafloor", "said": "sea floor", "value": True}
    told = model([sea, {"do": "say", "text": "Here you go."}], [sea, {**sea, "name": "globe.frame-rate", "said": "fps countr"}])
    made = await planner.plan(None, "local", "turn on the sea floor and show fps countr", {}, controls=CONTROLS)
    assert 'No step does "show fps countr"' in told[1] and [step["control"] for step in made["steps"]] == ["globe.seafloor", "globe.frame-rate"]


async def test_the_model_may_stand_by_another_word_for_the_data(model):
    told = model([show(scope={"kind": "region", "name": "India", "said": "sobre la India"})])
    made = await planner.plan(None, "local", "muéstrame los vuelos sobre la India", {})
    assert len(told) == 2 and made["steps"][0]["layer"] == "flights"


@pytest.mark.parametrize("request_text", ["show planes over India", "shw me plains ovr indai", "how many aircraft are over Texas", "FLIGHTS over Iceland"])
def test_everyday_and_misspelled_names_are_not_questioned(request_text):
    assert lookup.speaks_of(request_text, "flights", lookup.layer_name("flights"))


def test_keeping_needs_the_persons_own_words():
    assert "did not ask to keep" in problems("show flights above Texas", show(keep="show flights"))
    assert "did not ask to keep" in problems("show flights above Texas", show(keep="also"))
    assert "they ask to keep" in problems("show flights above Texas and keep both", show())
    assert not problems("show flights above Texas and keep both", show(keep="also"))
    assert not problems("also show flights above Texas", show(keep="also"))


def test_by_type_is_a_group_and_never_a_value():
    by_type = {"field": "ship_type", "op": "=", "said": "by type", "unit": None, "value": "type"}
    step = {"do": "read", "layer": "vessels", "group_by": None, "limit": None, "measure": None, "rank": None, "where": [by_type], "scope": {"kind": "world"}}
    assert "use group_by" in problems("count ships by type", step)


def test_right_now_is_not_a_window_of_time():
    now = {"last": 0, "unit": "hours", "said": "right now"}
    assert not problems("show flights above Texas right now", show(when=now))
    made = Plan.model_validate({"steps": [show(when=now)]})
    assert "last_hours" not in planner.prepare(made, "show flights above Texas right now", {})[0]["query"]


def test_a_comparison_uses_the_length_of_the_last_search():
    compare = {"do": "compare", "with": "previous_window"}
    last = {"layer": "active-fires", "query": {"last_hours": 12}}
    assert not problems("compare that with the 12 hours before", compare, last=last)
    assert "first write a read" in problems("compare that with the 6 hours before", compare, last=last)


def test_the_fastest_of_them_is_found_by_a_search_among_them():
    request = "show flights above Texas and highlight the fastest one"
    among = {"do": "read", "layer": "flights", "group_by": None, "measure": None, "limit": 1, "rank": {"by": "ground_speed_kt", "order": "desc", "said": "fastest"}, "scope": {"kind": "results"}}
    it = {"do": "highlight", "target": {"kind": "it"}}
    assert not problems(request, show(), among, it)
    assert [step["do"] for step in steps(request, show(), among, it)] == ["show", "read", "highlight"]
    assert "put this step right before it" in problems(request, show(), {"do": "highlight", "target": {"kind": "item", "number": 1}})
    assert not problems("highlight the first one", {"do": "highlight", "target": {"kind": "item", "number": 1}})
    for target in ({"kind": "it"}, {"kind": "those", "group": "fastest"}):
        with pytest.raises(planner.Refused, match="put this step right before it"):
            steps(request, show(), {"do": "highlight", "target": target})


def test_a_place_stands_when_its_quote_was_translated():
    india = {"kind": "region", "name": "India", "said": "over India"}
    assert not problems("muéstrame los vuelos sobre la India", show(scope=india))
    assert "not in this request" in problems("muéstrame los vuelos sobre Chile", show(scope=india))


def test_the_nearest_five_need_an_order():
    tokyo = {"kind": "near", "name": "Tokyo", "said": "to Tokyo"}
    assert "nearest is an order" in problems("the 5 nearest airports to Tokyo", show(layer="airports", limit=5, scope=tokyo))
    assert not problems("the 5 nearest airports to Tokyo", show(layer="airports", limit=5, scope=tokyo, rank={"by": "distance_km", "order": "asc", "said": "nearest"}))
    assert "not the name of anything" in problems("fly to the strongest", {"do": "fly_to", "target": {"kind": "named", "layer": "earthquakes", "name": "strongest"}})
