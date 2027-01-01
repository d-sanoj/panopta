"""What the stress test over the live connection found, kept from coming back: a map that stops answering in the middle of
a command, a drawing that could not be measured or was stopped, and answers too slow to encode or name."""

import asyncio
import json
from time import monotonic

from fastapi.testclient import TestClient
import pytest

from app.main import app
from app.models.layers import Feature
from app.services import fields, jobs, live, rules
from tests.test_jobs import Desk, drawn

@pytest.fixture
def desk(monkeypatch):
    monkeypatch.setattr(jobs.meanings, "missed", lambda words, chosen, most=3: [])
    monkeypatch.setattr(jobs.meanings, "complete", lambda ids, kind="show": {"always": [{"id": "ways", "what": "every way to fly"}], "also": [], "on_click": [], "say": []})
    return Desk()


async def test_a_command_to_a_map_that_stopped_asking_is_answered_in_words(monkeypatch):
    """A tab that crashed (code that filled memory), closed or slept mid-command: the app hears why, soon, and the same
    request_id gives the same answer, never "still working" for ever."""
    monkeypatch.setattr(live, "LOST_SECONDS", 0.3)
    board = live.Live()
    opened = board.open()
    held = board.claim(opened["code"])["connection"]
    asking = asyncio.ensure_future(board.next(opened["session"]))
    running = asyncio.ensure_future(board.run(held, "crash-1", {"calls": [{"tool": "run_query", "arguments": {}}]}))
    assert (await asyncio.wait_for(asking, 2))["request_id"] == "crash-1"  # the page took it, and then went away
    answer = await asyncio.wait_for(running, 5)
    assert answer["code"] == "unavailable" and "stopped answering in the middle" in answer["note"] and "memory" in answer["note"]
    # The sharing ends with it, so a page that was only frozen cannot run the command after all, once the app heard it failed.
    assert opened["session"] not in board.sessions
    with pytest.raises(live.CapabilityError, match="ended"):
        await board.run(held, "crash-1", {"calls": [{"tool": "run_query", "arguments": {}}]})


async def test_a_page_that_keeps_asking_is_waited_for():
    """A slow command on a page that is still there is not given up: it asks for the next command meanwhile."""
    board = live.Live()
    opened = board.open()
    held = board.claim(opened["code"])["connection"]
    first = asyncio.ensure_future(board.next(opened["session"]))
    running = asyncio.ensure_future(board.run(held, "slow-1", {"calls": [{"tool": "look_at_map", "arguments": {}}]}))
    sent = await asyncio.wait_for(first, 2)
    again = asyncio.ensure_future(board.next(opened["session"]))  # the page waits for more while it works
    await asyncio.sleep(0.2)
    assert not running.done()
    board.report(opened["session"], sent["request_id"], {"ok": True, "calls": [{"tool": "look_at_map", "ok": True, "result": {}}]})
    assert (await asyncio.wait_for(running, 3))["ok"]
    again.cancel()


def test_a_page_that_closes_while_it_waits_is_noticed():
    """The page's long wait for commands ends when its tab goes, so the map counts as gone from then on, not 25 s later."""
    session = live.Session("k", monotonic(), monotonic())
    assert not live.Live.lost(session)
    session.seen -= live.LOST_SECONDS + 1
    assert live.Live.lost(session)
    session.waiting = 1
    assert not live.Live.lost(session)


async def test_a_drawing_the_map_could_not_measure_costs_no_round(desk):
    desk.map.measured = {"drawn": {}, "labels": {"asked": 0, "hidden": []}, "fps": 60, "error": "It could not be measured in time."}
    made = (await drawn(desk))["result"]
    assert "could not measure" in made["not_measured"] and "not counted as a round" in made["not_measured"] and "fix" not in made
    assert desk.job.step == "draw" and desk.job.rounds == 0
    # A second time in a row is the drawing's own doing, so it counts: it cannot be sent again for free forever.
    again = (await desk.one("run_code", {"title": "Flights", "code": "draw()", "legend": []}, role="visuals"))["result"]
    assert again["fix"][0]["rule"] == "draw.unmeasured" and "twice in a row" in again["fix"][0]["change"] and desk.job.rounds == 1


async def test_a_drawing_the_map_stopped_is_not_called_empty(desk):
    desk.map.measured = {"stopped": "The code was busy for 8 seconds without a pause and was stopped. Is there an endless loop?", "drawn": {}, "labels": {"asked": 0, "hidden": []}}
    made = (await drawn(desk))["result"]
    assert made["fix"][0]["rule"] == "draw.stopped" and "endless loop" in made["fix"][0]["change"] and "Nothing can be seen" not in json.dumps(made)
    assert rules.drawing(desk.job.records["design"], {"blank": True}, {})[0][0] == "draw.blank"


def test_field_names_are_the_same_when_rows_share_their_keys():
    rows = [Feature(geometry={"type": "Point", "coordinates": [0, 0]}, properties={"Altitude (km)": 1, "NORAD ID": n, "_hidden": 1, **({"Owner": "x"} if n % 2 else {})}) for n in range(50)]
    assert fields.names_of(rows) == {"altitude_km": "Altitude (km)", "norad_id": "NORAD ID", "owner": "Owner", "lat": "Latitude", "lon": "Longitude"}


def test_a_capability_answer_is_plain_json_with_its_published_names():
    """Answers are written in one step now; they must read as before: aliases, times as text, no NaN."""
    with TestClient(app) as client:
        found = client.post("/api/v1/capabilities/find_layers", json={"text": "earthquakes"})
        assert found.status_code == 200 and found.headers["content-type"] == "application/json" and found.json()["matches"]



def test_a_capability_answer_with_a_number_that_is_not_one_reads_as_null(monkeypatch):
    """A source can hand over NaN or infinity; JSON has neither, so the answer says null rather than failing."""
    from app.controllers import capabilities as route

    async def odd(name, arguments, context, surface):
        return {"mean": float("nan"), "most": float("inf"), "rows": [1.5]}

    monkeypatch.setattr(route.REGISTRY, "call", odd)
    with TestClient(app) as client:
        answer = client.post("/api/v1/capabilities/find_layers", json={"text": "earthquakes"})
    assert answer.status_code == 200 and answer.json() == {"mean": None, "most": None, "rows": [1.5]}


def test_the_hidden_page_for_queries_only_runs_panoptas_sandbox():
    with TestClient(app) as client:
        page = client.get("/api/v1/live/query-host.html")
        policy = page.headers["content-security-policy"]
        assert page.status_code == 200 and "/static/earth/query-host.js" in page.text
        assert "default-src 'none'" in policy and "frame-ancestors http://127.0.0.1 http://localhost" in policy and ":*" not in policy
        script = client.get("/static/earth/query-host.js").text
        assert 'const SANDBOX = "/api/v1/live/query-sandbox.js"' in script and "event.source !== parent" in script and "location.port" in script


async def test_a_drawing_the_person_cleaned_away_is_not_sent_back_as_empty(desk):
    desk.map.measured = {"removed": True, "drawn": {}, "labels": {"asked": 0, "hidden": []}}
    made = (await drawn(desk))["result"]
    assert "cleaned the map" in made["not_measured"] and "fix" not in made and desk.job.rounds == 0


def test_what_an_app_writes_plainly_is_taken_or_told_plainly():
    """Found by acting as a connected app: "world" or a name as the place was refused with a class name, and an empty
    list with pydantic's words."""
    from app.models.jobs import Place, Question
    assert Place.model_validate("world").world and Place.model_validate("Japan").names == ["Japan"] and Place.model_validate(["India", "Japan"]).names == ["India", "Japan"]
    assert Place.model_validate("the current view").view and Place.model_validate(["world"]).world and Place.model_validate(" Japan ").names == ["Japan"]
    with pytest.raises(jobs.Refused) as refused:
        jobs._shape(Question, {"subject": ["earthquakes"], "place": 5, "time": "now", "must_show": []})
    said = {one["where"]: one["change"] for one in refused.value.problems}
    assert said["must_show"] == "Give at least one." and "named fields" in said["place"] and "instance of" not in json.dumps(said)


async def test_a_change_to_an_earlier_job_is_not_matched_to_layers_by_its_words(desk):
    await drawn(desk)
    made = await desk.one("open_job", {"asked": "make it blue", "parts": [{"kind": "refine", "because": "make it blue", "slots": {
        "refers_to": {"value": "the last drawing", "from": "inferred", "because": "it"}, "limit": {"value": "blue", "from": "said", "because": "blue"}}}]})
    assert made["ok"] and "layers_that_fit" not in made["result"]


async def test_a_change_that_names_a_subject_of_its_own_is_matched_to_layers(desk):
    await drawn(desk)
    made = await desk.one("open_job", {"asked": "add ships too", "parts": [{"kind": "refine", "because": "add ships too", "slots": {
        "refers_to": {"value": "the last drawing", "from": "inferred", "because": "too"}, "subject": {"value": "ships", "from": "said", "because": "ships"}}}]})
    assert made["ok"] and any("ship" in one["layer"] or "vessel" in one["layer"] for one in made["result"]["layers_that_fit"]), made["result"].get("layers_that_fit")
