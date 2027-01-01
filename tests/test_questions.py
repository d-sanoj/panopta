"""100 everyday questions: does the layer that answers each come up, from the person's own words?"""

import importlib.util
from pathlib import Path

import pytest

from app.services import lookup, map_tools, meanings

_spec = importlib.util.spec_from_file_location("score", Path(__file__).parent.parent / "scripts" / "score.py")
score = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(score)

KINDS = {"control", "follow", "find", "show", "compare", "relate", "explain", "refine", "outside"}
EVERYDAY = {"how shaky is the ground": {"earthquakes", "emsc-quakes"}, "planes stuck because of storms": {"airport-delays"}, "electricity going out": {"us-grid", "ercot"},
            "is it safe to breathe outside": {"air-quality", "air-sensors"}, "things burning in the forest": {"active-fires"}, "places where GPS is being jammed": {"gnss-interference"},
            "northern lights tonight": {"aurora"}, "where do underwater internet wires go": {"submarine-cables"}, "people fighting each other": {"conflicts"},
            "how high is the river": {"river-gauges", "river-forecasts"}}


@pytest.fixture(scope="module")
def rows():
    return score.tried()


def test_the_questions_are_complete_and_name_real_things():
    asked = score.questions()
    assert len(asked) == 100 and len({one["id"] for one in asked}) == 100 and {one["kind"] for one in asked} == KINDS
    assert sum(one["held_out"] for one in asked) == 33
    layers, tools = lookup.every_layer(), {*map_tools.TOOLS, "run_query"}
    for one in asked:
        assert 3 <= len(one["says"]) <= 5 and one["must"] and (one["tool"] is None or one["tool"] in tools), one["id"]
        assert not (one["layers"] and one["kind"] in ("control", "outside")), one["id"]
        for layer in one["layers"]:
            # Some layers are in the catalog only with a key; the card says that the id is a real one.
            assert layer in lookup.DATASETS or layer in layers or layer in lookup.WHOLE or meanings._written()["cards"].get(layer), f"{one['id']}: {layer}"


def test_no_question_is_copied_into_a_card():
    asks = {ask.casefold().strip("? ") for one in meanings._written()["cards"].values() for ask in one["asks"]}
    copied = [says for one in score.questions() for says in one["says"] if says.casefold().strip("? ") in asks]
    assert not copied, copied


def test_all_twelve_categories_are_asked_about():
    assert len({score.category(one) for one in score.questions() if one["layers"]}) == 12


def test_the_right_layer_comes_up(rows):
    seen, held = [row for row in rows if not row["question"]["held_out"]], [row for row in rows if row["question"]["held_out"]]
    print(f"open: first {score.share(seen, 1):.0%}, first five {score.share(seen, 5):.0%}. held out: first {score.share(held, 1):.0%}, first five {score.share(held, 5):.0%}")
    assert score.share(rows, 5) >= 0.95 and score.share(rows, 1) >= 0.82
    assert score.share(held, 5) >= 0.90 and score.share(held, 1) >= 0.72


def test_ten_phrasings_that_name_matching_got_wrong():
    wrong = [says for says, right in EVERYDAY.items() if not right & {row["layer"] for row in meanings.rank(says, 3)}]
    assert len(wrong) <= 1, wrong


def test_a_good_choice_is_left_alone(rows):
    alarms = [row["says"] for row in rows if (found := meanings.missed(row["says"], row["question"]["layers"][:1])) and found[0]["layer"] not in row["question"]["layers"]]
    assert len(alarms) <= 0.06 * len(rows), alarms


def test_the_score_script_runs(capsys):
    assert score.main() == 0
    assert "held out" in capsys.readouterr().out


def test_the_reading_of_an_app_is_scored():
    app = score.read_by()
    assert app["wordings"] == 99 and app["layer"] >= 0.95 and app["side"] >= 0.95 and app["read_by"]


def test_every_question_has_a_recipe_that_can_be_scored(monkeypatch):
    spec = importlib.util.spec_from_file_location("score_live", Path(__file__).parent.parent / "scripts" / "score_live.py")
    live = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(live)
    outside = {one["id"] for one in score.questions() if one["kind"] == "outside"}
    assert {*live.STEPS, *live.AFTER, *outside} == set(live.QUESTIONS) and len(live.QUESTIONS) == 100
    tools = {*map_tools.TOOLS, "run_query"}
    assert {step[0] for steps in live.STEPS.values() for step in steps if not isinstance(step, str)} <= tools
