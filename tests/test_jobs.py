"""The job engine: what kind of request it is, the seven gates, the scratchpad and who may use what. The map is a stand-in."""

import asyncio
import copy

import pytest

from app.models.jobs import Answer, Design, Intent, Plan, Question
from app.services import intents, jobs, map_tools, rules

ASKED = "show me flights from India to Japan"
INTENT = {"asked": ASKED, "parts": [{"kind": "show", "because": "show me", "slots": {
    "subject": {"value": "flights", "from": "said", "because": "flights"}, "place": {"value": ["India", "Japan"], "from": "said", "because": "from india to japan"},
    "time": {"value": "now", "from": "assumed"}}}]}
QUESTION = {"subject": ["all-aircraft"], "place": {"names": ["India", "Japan"]}, "time": "now", "must_show": ["ways"], "assumed": ["now"], "unclear": []}
PLAN = {"tasks": [{"id": "t1", "agent": "flights-space", "tool": "flight_paths", "goal": "Every way to fly", "covers": ["ways"], "done_when": "routes found"}]}
DESIGN = {"id": "d1", "claim": "Six cities are joined directly", "form": "routes", "shows": ["r1"], "ramp": "heat", "motion": {"means": "aircraft fly there now"},
          "layers": [{"role": "path", "block": "routes", "what": "direct ways", "result": "r1"}]}
ROUTES = {"count": 6, "shape": "lines", "fields": {"part": {"type": "text"}}, "above_ground": False, "warnings": []}


class Map:
    """The open map, as far as the engine sees it. What each tool answers can be changed by a test."""

    def __init__(self):
        self.sent, self.profiles, self.drawn, self.pictures = [], {"r1": copy.deepcopy(ROUTES)}, 0, 0
        self.measured = {"drawn": {"r1": {"rows": 6, "drawn": 6}}, "labels": {"asked": 2, "hidden": []}, "fps": 60, "contrast": [{"color": "gold", "ratio": 6}]}
        self.failing, self.wrong, self.flight = set(), None, {"stayed": "following"}

    async def send(self, calls):
        self.sent.append(copy.deepcopy(calls))
        await asyncio.sleep(0)
        return {"ok": True, "calls": [self.do(call["tool"], call["arguments"]) for call in calls], "state": {}}

    def do(self, tool, given):
        if tool in self.failing:
            return {"tool": tool, "ok": False, "error": "The source did not answer."}
        if tool in jobs.FINDING:
            return {"tool": tool, "ok": True, "result": {"result": "r1", "matched": 6, "groups": [{"value": "Tokyo", "count": 41}]}, "profiles": self.profiles}
        if tool == "run_code":
            self.drawn += 1
            return {"tool": tool, "ok": True, "result": {"drawing": f"d{self.drawn}"}}
        if tool == "take_picture":
            self.pictures += 1
            return {"tool": tool, "ok": True, "result": {"picture": f"p{self.pictures}"}}
        if tool == "measure":
            return {"tool": tool, "ok": True, "result": self.measured}
        if tool == "go_to_drawing":
            if self.flight.get("went"):
                self.measured = {**self.measured, "in_view": 1.0}
            return {"tool": tool, "ok": True, "result": self.flight}
        if tool == "trace":
            return {"tool": tool, "ok": True, "result": {"wrong": [self.wrong] * len(given["numbers"])}}
        return {"tool": tool, "ok": True, "result": {}}

    @property
    def tools(self):
        return [call["tool"] for calls in self.sent for call in calls]


class Desk:
    def __init__(self):
        self.desk, self.map = jobs.Desk(), Map()

    async def __call__(self, *calls, role="lead", job=None):
        async def real(name):
            return name != "Atlantis"
        answer = await jobs.carry(self.desk, {"calls": [{"tool": tool, "arguments": copy.deepcopy(given)} for tool, given in calls], "role": role, "job": job}, self.map.send, real)
        return answer

    async def one(self, tool, given=None, **more):
        return (await self((tool, given or {}), **more))["calls"][0]

    async def step(self, step, record, **more):
        return await self.one("submit", {"step": step, "record": record}, **more)

    @property
    def job(self):
        return next(reversed(self.desk.jobs.values()))


@pytest.fixture
def desk(monkeypatch):
    monkeypatch.setattr(jobs.meanings, "missed", lambda words, chosen, most=3: [])
    monkeypatch.setattr(jobs.meanings, "complete", lambda ids, kind="show": {"always": [{"id": "ways", "what": "every way to fly"}], "also": [], "on_click": [], "say": ["No timetables"]})
    return Desk()


async def drawn(desk):
    """A job that has come as far as its first drawing."""
    await desk(("open_job", INTENT), ("submit", {"step": "question", "record": QUESTION}), ("submit", {"step": "plan", "record": PLAN}), ("flight_paths", {"from": "India", "to": "Japan"}))
    assert (await desk.step("design", DESIGN, role="visuals"))["ok"]
    return await desk.one("run_code", {"title": "Flights", "code": "draw()", "legend": []}, role="visuals")


async def test_a_whole_job_from_the_words_to_the_answer(desk):
    first = await desk(("open_job", INTENT), ("submit", {"step": "question", "record": QUESTION}), ("submit", {"step": "plan", "record": PLAN}), ("flight_paths", {"from": "India", "to": "Japan"}))
    assert first["ok"] and first["job"]["step"] == "design" and first["calls"][0]["result"]["lane"] == "full"
    assert first["calls"][3]["results_suit"]["r1"]["fits"][0] == "routes" and first["calls"][3]["run"] == "run_01"
    assert "say" in first["calls"][1]["result"]["complete_answer_adds"]
    assert (await desk.step("design", DESIGN, role="visuals"))["result"]["step"] == "draw"
    made = await desk.one("run_code", {"title": "Flights", "code": "draw()", "legend": []}, role="visuals")
    assert made["result"]["version"] == "d1.v1" and made["result"]["measured"]["fps"] == 60 and desk.job.step == "review"
    review = {"drawing": "d1.v1", "picture": "p1", "must_show": {"ways": True}, "verdict": "pass"}
    assert "older" in (await desk.step("review", review, role="critic"))["problems"][0]["change"]
    await desk.one("take_picture", role="critic")
    assert (await desk.step("review", review, role="critic"))["result"]["step"] == "answer"
    said = await desk.step("answer", {"text": "6 cities are joined directly, and Tokyo has 41 flights.", "numbers": [{"value": 6, "from": "r1", "field": "count"}, {"value": 41, "from": "run_01"}]})
    assert said["result"]["tell_the_person"]["assumed"] == ["now"] and desk.job.step == "done"
    assert {"intent.json", "question.json", "plan.json", "design/d1.json", "code/d1.v1.js", "reviews/d1.v1.json", "results/r1.profile.json", "answer.json"} <= set(desk.job.files)


async def test_nothing_but_looking_works_before_the_request_is_understood(desk):
    for tool in ("query_data", "run_code", "set_layer", "submit", "pad", "move_camera"):
        assert "open_job" in (await desk.one(tool))["error"], tool
    assert (await desk.one("look_at_map"))["ok"] and (await desk.one("find_capability", {"about": "ships"}))["ok"]
    assert desk.map.tools == ["look_at_map", "find_capability"]


@pytest.mark.parametrize(("change", "says"), [
    (lambda one: one["parts"][0].update(because="please display"), "not in what the person said"),
    (lambda one: one["parts"][0].update(kind="compare", slots={"subject": one["parts"][0]["slots"]["subject"]}), "two"),
    (lambda one: one["parts"][0].update(kind="relate"), "two subjects"),
    (lambda one: one["parts"][0]["slots"].pop("subject"), "needs subject"),
    (lambda one: one["parts"][0]["slots"]["subject"].pop("because"), "assumed"),
    (lambda one: one.update(second_choice="show"), "same as the first"),
    (lambda one: one["parts"][0].update(kind="paint"), "Input should be"),
])
async def test_a_wrong_reading_is_sent_back(desk, change, says):
    given = copy.deepcopy(INTENT)
    change(given)
    answer = await desk.one("open_job", given)
    assert not answer["ok"] and says in " ".join(one["change"] for one in answer["problems"]) and not desk.desk.jobs


def test_words_are_found_however_they_were_typed():
    assert intents.quoted("Flüge nach Japan", "zeig mir FLUGE nach  japan!") and intents.quoted("地震", "昨日の地震を見せて")
    assert not intents.quoted("plan", "show me planes") and not intents.quoted("", "anything")


@pytest.mark.parametrize(("kinds", "lane"), [(["control"], "fast"), (["find"], "short"), (["show"], "full"), (["control", "find"], "short"), (["follow", "explain"], "full"), (["outside"], "fast")])
def test_the_lane_follows_the_biggest_part(kinds, lane):
    slots = {"subject": {"value": "x", "from": "assumed"}}
    assert intents.lane(Intent.model_validate({"asked": "x", "parts": [{"kind": kind, "because": "x", "slots": slots} for kind in kinds]})) == lane


FIND = {"asked": "how many ships are near Dubai", "parts": [{"kind": "find", "because": "how many", "slots": {"subject": {"value": "ships", "from": "said", "because": "ships"}}}]}
SIX = {"text": "6 ships.", "numbers": [{"value": 6, "from": "r1"}]}


async def test_what_is_looked_up_is_drawn_before_it_is_answered(desk):
    asked = await desk(("open_job", FIND), ("query_data", {"layer": "vessels"}))
    assert asked["job"]["step"] == "design" and asked["calls"][0]["result"]["lane"] == "short" and asked["calls"][1]["results_suit"]
    early = await desk.step("answer", SIX)
    assert not early["ok"] and "sees a map" in early["error"]
    assert not (await desk.step("question", QUESTION))["ok"], "a short question has no plan to write down"
    assert (await desk.step("design", DESIGN, role="visuals"))["result"]["step"] == "draw"
    made = await desk.one("run_code", {"title": "Ships", "code": "draw()", "legend": []}, role="visuals")
    assert made["ok"] and desk.job.step == "answer"
    assert (await desk.step("answer", SIX))["ok"] and desk.job.step == "done"


async def test_what_has_no_place_or_was_not_found_is_answered_in_words(desk):
    await desk(("open_job", FIND), ("query_data", {"layer": "vessels"}))
    for profile in desk.job.profiles.values():
        profile["shape"] = "table"
    assert (await desk.step("answer", SIX))["ok"]
    await desk(("open_job", FIND), ("query_data", {"layer": "vessels"}))
    for profile in desk.job.profiles.values():
        profile.update(shape="points", count=0)
    assert (await desk.step("answer", {"text": "No ships are there now."}))["ok"] and desk.job.step == "done"


async def test_a_switch_needs_no_records(desk):
    switch = {"asked": "turn on the clouds", "parts": [{"kind": "control", "because": "turn on", "slots": {"subject": {"value": "clouds", "from": "said", "because": "clouds"}}}]}
    done = await desk(("open_job", switch), ("set_layer", {"layer": "clouds", "on": True}))
    assert done["ok"] and done["job"]["step"] == "done" and (await desk.one("set_layer", {"layer": "clouds"}))["ok"]
    assert "no records" in (await desk.step("question", QUESTION))["error"]


async def test_outside_requests_change_nothing(desk):
    await desk.one("open_job", {"asked": "book me a flight", "parts": [{"kind": "outside", "because": "book me a flight"}]})
    assert "nothing for this" in (await desk.one("query_data"))["error"] and not desk.map.sent


async def test_an_open_question_is_asked_first(desk):
    await desk.one("open_job", {**INTENT, "ask": "Flights now, or in general?"})
    assert "Ask the person" in (await desk.step("question", QUESTION))["error"] and "Ask the person" in (await desk.one("flight_paths"))["error"]


@pytest.mark.parametrize(("change", "says"), [
    (lambda one: one.update(subject=["flying-things"]), "no layer called flying-things"),
    (lambda one: one.update(place={"names": ["Atlantis"]}), "No place of that name"),
    (lambda one: one.update(unclear=["Which Hyderabad?"]), "Which Hyderabad?"),
    (lambda one: one.update(must_show=["prices"]), "every way to fly"),
    (lambda one: one.update(place={"names": ["Japan"], "world": True}), "Say one of"),
    (lambda one: one.update(time={"since": "2026-01-02T00:00:00Z", "until": "2026-01-01T00:00:00Z"}), "reversed"),
    (lambda one: one.update(time={"since": "1492-01-02T00:00:00Z"}), "1900"),
])
async def test_gate_one_holds_the_question(desk, change, says):
    await desk.one("open_job", INTENT)
    given = copy.deepcopy(QUESTION)
    change(given)
    answer = await desk.step("question", given)
    assert not answer["ok"] and says in " ".join(one["change"] for one in answer["problems"]) and desk.job.step == "question"


async def test_a_better_layer_is_named_once(desk, monkeypatch):
    monkeypatch.setattr(jobs.meanings, "missed", lambda words, chosen, most=3: [{"layer": "airports", "name": "Airports", "about": "Where they land."}])
    await desk.one("open_job", INTENT)
    assert "Airports fits" in (await desk.step("question", QUESTION))["problems"][0]["change"]
    assert (await desk.step("question", QUESTION))["ok"]  # left out on purpose


async def test_what_the_person_does_not_want_can_be_left_out(desk):
    await desk.one("open_job", INTENT)
    assert (await desk.step("question", {**QUESTION, "must_show": ["prices"], "left_out": [{"item": "ways", "because": "only prices"}]}))["ok"]


@pytest.mark.parametrize(("tasks", "says"), [
    ([{"id": "a", "agent": "flights-space", "tool": "flight_paths", "goal": "x", "covers": [], "done_when": "x"}], "No task covers"),
    ([{"id": "a", "agent": "visuals", "tool": "query_data", "goal": "x", "covers": ["ways"], "done_when": "x"}], "may not use"),
    ([{"id": "a", "agent": "nobody", "tool": "query_data", "goal": "x", "covers": ["ways"], "done_when": "x"}], "no agent nobody"),
    ([{"id": name, "agent": "weather", "tool": "query_data", "goal": "x", "covers": ["ways"], "needs": [need], "done_when": "x"} for name, need in (("a", "b"), ("b", "a"))], "circle"),
    ([{"id": "a", "agent": "weather", "tool": "query_data", "goal": "x", "covers": ["ways"], "needs": ["z"], "done_when": "x"}], "no task here"),
])
async def test_gate_two_holds_the_plan(desk, tasks, says):
    await desk(("open_job", INTENT), ("submit", {"step": "question", "record": QUESTION}))
    answer = await desk.step("plan", {"tasks": tasks})
    assert not answer["ok"] and says in " ".join(one["change"] for one in answer["problems"])


async def test_steps_cannot_be_skipped_and_can_be_done_again(desk):
    await desk.one("open_job", INTENT)
    assert "First: question" in (await desk.step("plan", PLAN))["error"] and "after the plan" in (await desk.one("flight_paths"))["error"]
    await desk.step("question", QUESTION)
    assert "after the design" not in (await desk.step("plan", PLAN)).get("error", "") and "after the design" in (await desk.one("run_code", {"code": "x"}))["error"]
    assert "not complete" in (await desk.step("design", DESIGN))["error"]  # the data is not there yet
    await desk.one("flight_paths")
    assert "First: design" in (await desk.step("review", {"drawing": "d1.v1", "picture": "p", "must_show": {}, "verdict": "pass"}, role="critic"))["error"]
    assert "comes last" in (await desk.step("answer", {"text": "Done."}))["error"]
    assert (await desk.step("question", QUESTION))["result"]["step"] == "plan" and "plan" not in desk.job.records  # one step back undoes what followed


async def test_a_task_that_keeps_failing_is_told_in_the_answer(desk):
    await desk(("open_job", INTENT), ("submit", {"step": "question", "record": QUESTION}), ("submit", {"step": "plan", "record": PLAN}))
    desk.map.failing = {"flight_paths"}
    for _ in range(2):
        await desk.one("flight_paths")
        assert desk.job.step == "query"
    assert "The last try failed" in (await desk.step("design", DESIGN))["problems"][0]["change"]
    await desk.one("flight_paths")
    assert desk.job.step == "design"  # three tries are enough
    desk.map.failing = set()
    await desk.one("query_data", {"layer": "airports"})
    await desk.step("design", DESIGN)
    desk.job.step = "answer"
    desk.job.runs = [run for run in desk.job.runs if run["status"] != "ok"]
    assert "Every way to fly: could not be found" in (await desk.step("answer", {"text": "Nothing."}))["result"]["tell_the_person"]["limits"]


async def test_each_agent_keeps_to_its_own_work(desk):
    await drawn(desk)
    for role, tool in (("data", "run_code"), ("visuals", "query_data"), ("critic", "run_code"), ("controls", "flight_paths"), ("lead", "take_picture"), ("data", "move_camera")):
        assert "may not use" in (await desk.one(tool, role=role))["error"], (role, tool)
    assert "written by" in (await desk.step("review", {}, role="visuals"))["error"] and "written by" in (await desk.step("plan", PLAN, role="data"))["error"]


async def test_a_drawing_is_measured_and_goes_back_three_times(desk):
    desk.map.measured = {**desk.map.measured, "drawn": {"r1": {"rows": 6, "drawn": 2}}, "fps": 12}
    made = await drawn(desk)
    told = " ".join(one["change"] for one in made["result"]["fix"])
    assert "2 of 6 are shown" in told and "12 frames" in told and made["result"]["round"] == "1 of 3" and desk.job.step == "draw"
    again = await desk.one("run_code", {"title": "Flights", "file": "code/d1.v1.js", "edits": [{"find": "draw()", "replace": "draw(all)"}], "legend": []}, role="visuals")
    assert again["result"]["version"] == "d1.v2" and desk.map.sent[-2][0]["arguments"] == {"title": "Flights", "legend": [], "code": "draw(all)", "replace": "d1"}
    last = await desk.one("run_code", {"title": "Flights", "code": "x", "legend": []}, role="visuals")
    assert "Name what is not right" in last["result"]["kept"] and desk.job.step == "answer"
    assert (await desk.step("answer", {"text": "Here they are."}))["result"]["tell_the_person"]["not_right_yet"]


async def test_the_critic_cannot_pass_what_was_measured_as_wrong(desk):
    await drawn(desk)
    await desk.one("take_picture", role="critic")
    desk.job.measured = {**desk.job.measured, "labels": {"asked": 9, "hidden": ["Tokyo", "Osaka"]}, "contrast": [{"color": "navy", "ratio": 1.2}]}
    review = {"drawing": "d1.v1", "picture": "p1", "must_show": {"ways": True}, "verdict": "pass"}
    told = " ".join(one["change"] for one in (await desk.step("review", review, role="critic"))["problems"])
    assert "2 names found no room" in told and "1.2 to 1" in told
    assert "cannot pass" in (await desk.step("review", {**review, "must_show": {"ways": False}}, role="critic"))["problems"][0]["change"]
    assert "Say what to change" in (await desk.step("review", {**review, "verdict": "fix"}, role="critic"))["problems"][0]["change"]
    back = await desk.step("review", {**review, "verdict": "fix", "problems": [{"rule": "must_show", "where": "Tokyo", "change": "Name it"}]}, role="critic")
    assert back["result"]["step"] == "draw" and back["result"]["fix"][0]["where"] == "Tokyo"


async def test_numbers_without_a_source_hold_the_answer_back(desk):
    await drawn(desk)
    desk.job.step = "answer"
    assert "without a source" in (await desk.step("answer", {"text": "There are 14 flights."}))["problems"][0]["change"]
    desk.map.wrong = "r1 says 6 for count, not 14."
    assert "not 14" in (await desk.step("answer", {"text": "There are 14 flights.", "numbers": [{"value": 14, "from": "r1"}]}))["problems"][0]["change"]
    assert "never said 99" in (await desk.step("answer", {"text": "99", "numbers": [{"value": 99, "from": "run_01"}]}))["problems"][0]["change"]
    assert (await desk.step("answer", {"text": "On 14 March 2026 at 10:30, JL30 flew."}))["ok"]  # dates, times and names are no counts


async def test_a_change_keeps_what_was_found(desk):
    await drawn(desk)
    desk.job.step, first = "done", desk.job
    change = {"asked": "make it blue", "parts": [{"kind": "refine", "because": "make it blue", "slots": {"refers_to": {"value": first.id, "from": "seen"}}}]}
    answer = await desk(("open_job", change), ("run_code", {"title": "Flights", "file": "code/d1.v1.js", "edits": [{"find": "draw", "replace": "blue"}], "legend": []}), role="visuals")
    assert not answer["ok"] and "may not use open_job" in answer["calls"][0]["error"]
    answer = await desk(("open_job", change), ("run_code", {"title": "Flights", "file": "code/d1.v1.js", "edits": [{"find": "draw", "replace": "blue"}], "legend": []}))
    assert answer["ok"] and desk.job.id != first.id and desk.job.step == "review" and desk.map.tools.count("flight_paths") == 1
    assert "code/d1.v2.js" in desk.job.files and "code/d1.v2.js" not in first.files


async def test_a_drawing_out_of_view_is_not_called_seen(desk):
    desk.map.measured = {**desk.map.measured, "in_view": 0.0}
    made = await drawn(desk)
    assert "Nothing of this drawing is in the person's view" in made["result"]["measured"]["not_in_view"]
    assert "without it" in made["result"]["measured"]["not_in_view"]
    desk.map.measured = {**desk.map.measured, "in_view": 0.4}
    again = await desk.one("run_code", {"title": "Flights", "code": "again()", "legend": []}, role="visuals")
    assert "shows the part that is" in again["result"]["measured"]["not_in_view"]
    desk.job.step = "answer"
    assert "Fly there" in (await desk.step("answer", {"text": "Here they are."}))["result"]["tell_the_person"]["where_it_is"]
    desk.job.measured["in_view"] = 0.9
    assert "where_it_is" not in (await desk.step("answer", {"text": "Here they are."}))["result"]["tell_the_person"]


async def test_a_drawing_nobody_sees_is_flown_to_once(desk):
    unseen = {**desk.map.measured, "in_view": 0.0}
    desk.map.measured, desk.map.flight = unseen, {"went": True}
    made = (await drawn(desk))["result"]
    assert "flew there" in made["camera"] and made["measured"]["in_view"] == 1 and "not_in_view" not in made["measured"]
    assert desk.map.tools[-3:] == ["measure", "go_to_drawing", "measure"]  # judged by what the person sees now
    desk.map.measured = unseen  # they looked elsewhere since, and are left there
    again = await desk.one("run_code", {"title": "Flights", "code": "again()", "legend": []}, role="visuals")
    assert "camera" not in again["result"] and desk.map.tools.count("go_to_drawing") == 1


async def test_the_view_stays_when_it_should(desk):
    desk.map.flight = {"went": True}
    desk.map.measured = {**desk.map.measured, "in_view": 0.1}
    assert "camera" not in (await drawn(desk))["result"]  # a part of it is seen
    desk.map.measured = {**desk.map.measured, "in_view": 0.0}
    kept = await desk.one("run_code", {"title": "Flights", "code": "again()", "legend": [], "keep_view": True}, role="visuals")
    assert "not_in_view" in kept["result"]["measured"] and "go_to_drawing" not in desk.map.tools
    assert not any("keep_view" in call["arguments"] for calls in desk.map.sent for call in calls)
    desk.job.step, first = "done", desk.job
    change = {"asked": "make it blue", "parts": [{"kind": "refine", "because": "make it blue", "slots": {"refers_to": {"value": first.id, "from": "seen"}}}]}
    await desk(("open_job", change), ("run_code", {"title": "Flights", "code": "blue()", "legend": []}))
    assert "go_to_drawing" not in desk.map.tools


async def test_two_things_that_belong_together_are_two_subjects():
    desk = Desk()
    words = "which nuclear power plants are close to recent earthquakes"
    opened = await desk(("open_job", {"asked": words, "parts": [{"kind": "relate", "because": words, "slots": {"subject": {"value": ["nuclear power plants", "earthquakes"], "from": "said", "because": words}}}]}))
    whole = opened["calls"][0]["result"]["a_complete_answer"]
    assert whole["for_subject"] == ["power-plants", "earthquakes"] and [one["id"] for one in whole["always"]] == ["plants", "quakes", "pairs", "closest"]


async def test_the_review_may_name_the_drawing_by_the_id_the_map_gave_it(desk):
    made = await drawn(desk)
    await desk.one("take_picture", role="critic")
    assert made["result"]["version"] == "d1.v1" and next(iter(desk.job.drawings.values()))["drawing"] == "d1"
    assert (await desk.step("review", {"drawing": "d1", "picture": "p1", "must_show": {"ways": True}, "verdict": "pass"}, role="critic"))["ok"]


async def test_a_change_says_to_make_it_first(desk):
    await drawn(desk)
    await desk.one("take_picture", role="critic")
    assert (await desk.step("review", {"drawing": "d1.v1", "picture": "p1", "must_show": {"ways": True}, "verdict": "pass"}, role="critic"))["ok"]
    assert (await desk.step("answer", {"text": "Here they are."}))["ok"]
    change = {"asked": "make it blue", "parts": [{"kind": "refine", "because": "make it blue", "slots": {"refers_to": {"value": desk.job.id, "from": "seen"}}}]}
    opened = await desk(("open_job", change))
    assert opened["calls"][0]["result"]["next"].startswith("Make the change first") and opened["job"]["next"].startswith("Make the change first")
    await desk.one("run_code", {"title": "Flights", "code": "blue()", "legend": []}, role="visuals")
    assert "take_picture" in desk.job.next()


async def test_nothing_to_change_yet(desk):
    change = {"asked": "make it blue", "parts": [{"kind": "refine", "because": "make it blue", "slots": {"refers_to": {"value": "it", "from": "seen"}}}]}
    assert "no earlier job" in (await desk.one("open_job", change))["error"]


async def test_the_scratchpad(desk):
    await drawn(desk)
    listed = (await desk.one("pad", {"action": "list"}))["result"]["files"]
    assert "code/d1.v1.js" in listed
    assert (await desk.one("pad", {"action": "copy", "path": "code/d1.v1.js", "to": "code/idea.js", "edits": [{"find": "draw()", "replace": "sing()"}]}))["ok"]
    assert (await desk.one("pad", {"action": "read", "path": "code/idea.js"}))["result"]["text"] == "sing()"
    assert "+sing()" in (await desk.one("pad", {"action": "diff", "path": "code/d1.v1.js", "to": "code/idea.js"}))["result"]["changes"]
    again = await desk.one("pad", {"action": "promote", "path": "code/d1.v1.js"}, role="visuals")
    assert again["ok"] and again["tool"] == "run_code" and again["result"]["version"] == "d1.v2" and desk.job.files["code/d1.v2.js"] == desk.job.files["code/d1.v1.js"]
    for given, says in (({"action": "read", "path": "code/d1.v9.js"}, "Close: code/d1.v"), ({"action": "write", "path": "question.json", "text": "{}"}, "written with submit"),
                        ({"action": "write", "path": "code/../../x.js", "text": ""}, "Write into"), ({"action": "edit", "path": "code/idea.js", "edits": [{"find": "none", "replace": ""}]}, "0 times"),
                        ({"action": "read"}, "needs path"), ({"action": "promote", "path": "queries/none.js"}, "promote takes")):
        answer = await desk.one("pad", given)
        assert not answer["ok"] and says in answer["error"], given


async def test_the_same_query_is_not_run_twice(desk):
    await desk(("open_job", INTENT), ("submit", {"step": "question", "record": QUESTION}), ("submit", {"step": "plan", "record": PLAN}))
    first = await desk.one("run_query", {"title": "Count", "code": "return 1"})
    again = await desk.one("run_query", {"title": "Count", "code": "return 1"})
    assert first["ok"] and "less than a minute" in again["result"]["reused"] and desk.map.tools == ["run_query"]
    assert (await desk.one("run_query", {"title": "Count", "file": "queries/q1.js", "edits": [{"find": "1", "replace": "2"}]}))["ok"] and "queries/q3.js" in desk.job.files


async def test_the_scratchpad_has_an_end(desk, monkeypatch):
    await desk.one("open_job", INTENT)
    monkeypatch.setattr(jobs, "MOST_TEXT", 200)
    assert "full" in (await desk.one("pad", {"action": "write", "path": "notes/a.md", "text": "x" * 500}))["error"]
    monkeypatch.setattr(jobs, "MOST_FILES", 1)
    assert "1 files at most" in (await desk.one("pad", {"action": "write", "path": "notes/b.md", "text": "x"}))["error"]


async def test_jobs_are_forgotten(desk, monkeypatch):
    first = (await desk.one("open_job", INTENT))["result"]["job"]
    monkeypatch.setattr(jobs, "KEPT_SECONDS", -1)
    assert "may have ended" in (await desk.one("submit", {"step": "question", "record": QUESTION}, job=first))["error"]
    assert (await desk.one("look_at_map", job=first))["ok"]
    monkeypatch.setattr(jobs, "KEPT_SECONDS", 1800)
    for _ in range(jobs.MOST_JOBS + 5):
        await desk.one("open_job", INTENT)
    assert len(desk.desk.jobs) <= jobs.MOST_JOBS + 1


async def test_many_agents_at_once_on_one_job(desk):
    """Twelve specialists query at the same time: every run is written down once, and nothing is mixed up."""
    tasks = [{"id": f"t{at}", "agent": "weather", "tool": "run_query", "goal": f"Part {at}", "covers": ["ways"], "done_when": "x"} for at in range(12)]
    await desk(("open_job", INTENT), ("submit", {"step": "question", "record": QUESTION}), ("submit", {"step": "plan", "record": {"tasks": tasks}}))
    answers = await asyncio.gather(*(desk.one("run_query", {"title": "x", "code": f"return {at}", "task": f"t{at}"}, role="data") for at in range(12)))
    assert all(one["ok"] for one in answers) and len({one["run"] for one in answers}) == 12
    assert len([path for path in desk.job.files if path.endswith(".js")]) == 12 and desk.job.step == "design"
    assert {run["task"] for run in desk.job.runs} == {f"t{at}" for at in range(12)}


# --- The rules by themselves -------------------------------------------------------------------------------

def suited(profile, **changes):
    layer = {"role": "field", "block": "heat", "what": "x", "result": "r1", **changes.pop("layer", {})}
    return " ".join(one[2] for one in rules.design(Design.model_validate({**DESIGN, "form": layer["block"], "layers": [layer], **changes}), {"r1": profile}, changes.pop("kinds", ())))


@pytest.mark.parametrize(("profile", "layer", "says"), [
    ({"count": 40, "shape": "points"}, {}, "too few for a density"),
    ({"count": 16000, "shape": "points", "above_ground": True}, {}, "flat on the ground"),
    ({"count": 16000, "shape": "points", "above_ground": True}, {}, "counts_by_area: true"),
    ({"count": 16000, "shape": "points", "above_ground": True}, {"counts_by_area": True}, ""),
    ({"count": 16000, "shape": "points", "above_ground": True}, {"block": "landscape", "counts_by_area": True}, ""),
    ({"count": 16000, "shape": "points", "above_ground": True}, {"block": "nearest", "counts_by_area": True}, "flat on the ground"),
    ({"count": 9000, "shape": "points"}, {}, ""),
    ({"count": 9000, "shape": "points"}, {"block": "labels", "most": 500}, "At most 8 names"),
    ({"count": 50, "shape": "points"}, {"block": "timeline"}, "no time field"),
    ({"count": 5, "shape": "points"}, {"block": "contours"}, "needs a grid"),
    ({"count": 3, "shape": "grid"}, {"block": "contours"}, ""),
    ({"count": 300, "shape": "points", "fields": {"magnitude": {}}}, {"value": "size"}, "There is no field size"),
    ({"count": 300, "shape": "points"}, {"block": "sparkle"}, "no such block"),
    ({"count": 300, "shape": "lines"}, {}, "Lines are not points"),
])
def test_the_picture_suits_the_data(profile, layer, says):
    told = suited(profile, layer=layer)
    assert says in told if says else not told, told


def test_black_shapes_are_sent_back():
    assert "is black" in rules.readable({"black": 0.97})[0][2] and not rules.readable({"black": 0.1}) and not rules.readable({})


def test_no_action_changes_the_base_map():
    assert not [name for name in map_tools.actions() if "basemap" in name]


def test_movement_comparisons_and_the_camera():
    design = Design.model_validate({**DESIGN, "motion": "none", "camera": "go", "camera_because": "zoom in"})
    told = " ".join(one[2] for one in rules.design(design, {"r1": ROUTES}, {"compare"}, lambda words: words in ASKED))
    assert "moves by itself" in told and "one scale" in told and "belongs to the person" in told


def test_every_form_has_a_shape_it_suits():
    offered = {block for count in (3, 5000) for shape in ("points", "lines", "areas", "grid", "table") for above in (True, False) for timed in (None, {"field": "time"})
               for block in rules.fits({"count": count, "shape": shape, "above_ground": above, "timed": timed})}
    assert offered <= set(rules.BLOCKS) and len(rules.BLOCKS) == 36


@pytest.mark.parametrize(("text", "numbers"), [("16,412 satellites, 3.5 km up", [16412, 3.5]), ("JL30 and B737 on 2026-03-04 at 12:30", []), ("in March 2011", []), ("-4.5 to +12", [4.5, 12]), ("5\u202f400 km", [5400])])
def test_numbers_in_a_text(text, numbers):
    assert rules.numbers_in(text) == numbers


def test_the_records_refuse_what_they_do_not_know():
    for model, given in ((Question, {**QUESTION, "extra": 1}), (Plan, {"tasks": []}), (Design, {**DESIGN, "ramp": "rainbow"}), (Answer, {"text": ""})):
        with pytest.raises(ValueError):
            model.model_validate(given)


# --- As the architecture says: reading, running, two readings and going on ---------------------------------------

async def test_each_agent_reads_and_writes_only_its_own_files(desk):
    await drawn(desk)
    listed = {role: set((await desk.one("pad", {"action": "list"}, role=role))["result"]["files"]) for role in ("lead", "data", "visuals", "critic", "controls")}
    assert listed["lead"] == set(desk.job.files)
    assert {"question.json", "plan.json", "results/r1.profile.json"} <= listed["data"] and not any(name.startswith(("code/", "design/")) for name in listed["data"])
    assert {"results/r1.profile.json", "code/d1.v1.js", "design/d1.json"} <= listed["visuals"] and "question.json" not in listed["visuals"]
    assert {"question.json", "design/d1.json"} <= listed["critic"] and not any(name.startswith("code/") for name in listed["critic"])
    refused = await desk.one("pad", {"action": "read", "path": "code/d1.v1.js"}, role="critic")
    assert not refused["ok"] and "critic does not read code/d1.v1.js" in refused["error"] and "question.json" in refused["error"]
    assert not (await desk.one("pad", {"action": "write", "path": "queries/x.js", "text": "1"}, role="visuals"))["ok"]
    assert (await desk.one("pad", {"action": "write", "path": "code/x.js", "text": "a\nb\nc"}, role="visuals"))["ok"]
    assert (await desk.one("pad", {"action": "read", "path": "code/x.js", "lines": 2}))["result"]["text"] == "a\nb"


async def test_pad_runs_a_query_and_a_drawing(desk):
    await desk.one("open_job", INTENT)
    await desk.step("question", QUESTION)
    await desk.step("plan", PLAN)
    wrote, ran = (await desk(("pad", {"action": "write", "path": "queries/mine.js", "text": "return 1"}), ("pad", {"action": "run", "path": "queries/mine.js", "task": "t1"}), role="data"))["calls"]
    assert wrote["ok"] and ran["ok"] and ran["tool"] == "run_query" and desk.job.runs[-1]["code"] == "queries/mine.js" and desk.job.runs[-1]["task"] == "t1"
    assert "comes after" in (await desk.one("pad", {"action": "write", "path": "code/d1.js", "text": "draw()"}, role="visuals") and await desk.one("pad", {"action": "run", "path": "code/d1.js"}, role="visuals"))["error"]
    assert "may not use run_code" in (await desk.one("pad", {"action": "run", "path": "code/d1.js"}, role="data"))["error"]
    assert "takes a file" in (await desk.one("pad", {"action": "run", "path": "question.json"}))["error"]


async def test_a_word_with_two_meanings_is_asked_about_or_settled(desk):
    vague = {"asked": "show me the stations", "parts": [{"kind": "show", "because": "show me", "slots": {"subject": {"value": "weather stations", "from": "inferred", "because": "stations"}}}]}
    held = await desk.one("open_job", vague)
    assert not held["ok"] and held["problems"][0]["rule"] == "intent.two_ways" and "radio stations" in held["ask_for_example"] and not desk.desk.jobs
    assert (await desk.one("open_job", {**vague, "ask": "Which stations?"}))["result"]["next"].startswith("Ask the person: Which stations?")
    assert (await desk.one("open_job", {**vague, "settled": "the weather stations layer is on"}))["ok"]
    seen = copy.deepcopy(vague)
    seen["parts"][0]["slots"]["subject"] = {"value": "weather stations", "from": "seen"}
    assert (await desk.one("open_job", seen))["ok"]


def test_a_second_reading_that_would_do_something_else_is_settled_first():
    part = {"kind": "control", "because": "clear", "slots": {"subject": {"value": "fires", "from": "said", "because": "fires"}}}
    given = {"asked": "clear the fires", "parts": [part], "second_choice": "find"}
    assert intents.doubts(Intent.model_validate(given), None)[0][0][0] == "intent.two_ways"
    assert not intents.doubts(Intent.model_validate({**given, "second_choice": "refine"}), None)[0]
    assert not intents.doubts(Intent.model_validate({**given, "settled": "fires are on"}), None)[0]


@pytest.mark.parametrize("shape, block, refused", [("grid", "beams", True), ("grid", "contours", False), ("areas", "reach", True), ("areas", "raise", False), ("areas", "rings", False),
                                                   ("lines", "columns", True), ("lines", "routes", False), ("points", "reach", False), ("mixed", "clusters", False), ("table", "beams", True)])
def test_the_form_table(shape, block, refused):
    design = Design.model_validate({**DESIGN, "form": block, "layers": [{"role": "things", "block": block, "what": "it", "result": "r1"}]})
    wrong = rules.design(design, {"r1": {"count": 60, "shape": shape}})
    assert any(rule == "design.fits" for rule, *_ in wrong) == refused, wrong


def test_events_say_when_they_were_if_that_was_asked():
    events = {"r1": {"count": 60, "shape": "points", "timed": True, "fields": {"time": {"min": "2026-12-19 04:10", "max": "2026-12-26 04:10"}, "magnitude": {"min": 2, "max": 6}}}}
    draw = lambda **layer: Design.model_validate({**DESIGN, "form": "reach", "layers": [{"role": "things", "block": "reach", "what": "quakes", "result": "r1", **layer}]})  # noqa: E731
    assert any("says when" in change for _, _, change in rules.design(draw(value="magnitude"), events, must_show=["when"]))
    assert not rules.design(draw(value="time"), events, must_show=["when"]) and not rules.design(draw(), events, must_show=["count"])


def test_a_label_on_each_of_many_is_refused_in_own_code_too():
    own = Design.model_validate({**DESIGN, "form": "own", "layers": [{"role": "words", "block": "own", "what": "names", "result": "r1"}]})
    assert any("8 names" in change for _, _, change in rules.design(own, {"r1": {"count": 60, "shape": "points"}}))
    own.layers[0].most = 6
    assert not rules.design(own, {"r1": {"count": 60, "shape": "points"}})


@pytest.mark.parametrize("ramp, ratios, named", [("kinds", [9, 2, 6], 1), ("heat", [1.4, 2.7, 5, 9, 13], 0), ("heat", [1.1, 1.4, 2.1, 2.5, 2.9], 3), ("split", [4, 8, 1.2, 6, 4], 0), ("split", [2, 8, 11, 6, 4], 1), ("kinds", [], 0)])
def test_every_color_that_must_be_seen_is_checked(ramp, ratios, named):
    wrong = rules.readable({"contrast": [{"color": f"c{at}", "ratio": ratio} for at, ratio in enumerate(ratios)]}, ramp)
    assert len(wrong[0][1].split(", ")) == named if named else not wrong


def test_a_strong_color_is_seen_by_its_hue():
    seen = lambda ratio, apart: not rules.readable({"contrast": [{"color": "x", "ratio": ratio, "apart": apart}]})  # noqa: E731
    assert seen(2.2, 0.28) and not seen(2.0, 0.17) and not seen(1.3, 0.3) and seen(3.1, 0.2)  # orange, light gray, deep red, gold


async def test_a_job_with_nothing_to_draw_is_answered_at_once(desk):
    begin = lambda plan=PLAN: desk(("open_job", INTENT), ("submit", {"step": "question", "record": QUESTION}), ("submit", {"step": "plan", "record": plan}))  # noqa: E731
    say = lambda: desk.step("answer", {"text": "Nothing is there right now."})  # noqa: E731
    # Nothing was found.
    await begin()
    await desk.one("flight_paths")
    assert "design" in desk.job.next() and not (await say())["ok"]
    for profile in desk.job.profiles.values():
        profile["count"] = 0
    assert "nothing to draw" in desk.job.next() and (await say())["ok"] and desk.job.step == "done"
    # No source answered, three times.
    await begin()
    desk.map.failing = {"flight_paths"}
    for _ in range(3):
        await desk.one("flight_paths")
    assert (await say())["result"]["tell_the_person"]["limits"] == ["Every way to fly: could not be found"]
    # The answer is a layer of the map's own: it has to be on first.
    await begin({"tasks": [{"id": "t1", "agent": "controls", "tool": "set_layer", "goal": "Show how deep the sea is", "covers": ["ways"], "done_when": "on"}]})
    assert "Do the tasks" in desk.job.next() and not (await say())["ok"]
    await desk.one("set_layer", {"layer": "ocean-floor", "on": True}, role="controls")
    assert (await say())["ok"]
    # Code that ran and forgot to save is no reason to leave the drawing out.
    desk.map.profiles = {}
    await begin({"tasks": [{"id": "t1", "agent": "lead", "tool": "run_query", "goal": "Every way to fly", "covers": ["ways"], "done_when": "saved"}]})
    await desk.one("run_query", {"title": "Ways", "code": "return 1"})
    assert "q.save" in desk.job.next() and not (await say())["ok"]


async def test_a_change_to_an_answered_question_changes_the_map_too(desk):
    draw = lambda: desk(("submit", {"step": "design", "record": DESIGN}), ("run_code", {"title": "Trains", "code": "draw()", "legend": []}), role="visuals")  # noqa: E731
    asked, answer = "where is my train", {"text": "There are 6.", "numbers": [{"value": 6, "from": "r1", "field": "count"}]}
    await desk.one("open_job", {"asked": asked, "parts": [{"kind": "find", "because": asked, "slots": {"subject": {"value": "train", "from": "said", "because": "my train"}}}]})
    await desk.one("query_data", {"layer": "rail"})
    assert (await draw())["ok"]
    told = await desk.step("answer", answer)
    assert told["ok"], told
    words = "only the late ones"
    change = await desk.one("open_job", {"asked": words, "parts": [{"kind": "refine", "because": words, "slots": {"refers_to": {"value": desk.job.id, "from": "seen"}}}]})
    assert change["result"]["lane"] == "short"
    assert (await desk.one("query_data", {"layer": "rail"}))["ok"] and desk.job.step == "design"
    assert not (await desk.step("answer", answer))["ok"], "the old picture does not show the late ones"
    assert (await draw())["ok"] and (await desk.step("answer", answer))["ok"]


def test_one_field_of_several_is_a_whole_picture():
    design = Design.model_validate({**DESIGN, "form": "contours", "shows": ["r1"], "layers": [{"role": "things", "block": "contours", "what": "wind", "result": "r1"}]})
    seen = lambda drawn, shape: rules.drawing(design, {"drawn": {"r1": {"rows": 3, "drawn": drawn}}, "fps": 60}, {"r1": {"shape": shape, "count": 3}})  # noqa: E731
    assert not seen(1, "grid") and seen(0, "grid") and seen(1, "points")


async def test_a_few_of_thousands_may_lack_a_height_and_the_answer_says_so(desk):
    await drawn(desk)
    design = desk.job.records["design"]
    count = lambda drawn: rules.drawing(design, {"drawn": {"r1": {"rows": 16024, "drawn": drawn}}, "fps": 60}, {"r1": {"shape": "points", "count": 16024}})  # noqa: E731
    assert not count(16017) and count(15000)
    desk.job.measured = {"drawn": {"r1": {"rows": 16024, "drawn": 16017}}}
    assert jobs.Desk._few_missing(desk.job) == ["7 of 16,024 have no position or height to draw them at"]


def test_a_drawing_without_a_legend_is_still_judged_by_its_paint():
    found = rules.readable({"painted": 1.1, "contrast": []})
    assert found[0][0] == "review.contrast" and "1.1 to 1" in found[0][2]
    assert not rules.readable({"painted": 5.0, "contrast": []}) and not rules.readable({"contrast": []})
