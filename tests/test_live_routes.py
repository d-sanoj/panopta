"""The live connection's routes that had no test of their own: what fits someone's words, saving a job, and one command
that takes several trips to the page."""

import asyncio

from fastapi.testclient import TestClient
import pytest

from app.main import app
from app.services import capabilities as cap, jobs, live

PAGE = {"origin": "http://127.0.0.1"}  # the TestClient's own address: the map's page asking


@pytest.fixture
def client():
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000)) as made:
        yield made


def test_the_layers_that_fit_what_someone_said(client):
    found = client.get("/api/v1/live/meaning", params={"q": "is it safe to breathe outside", "most": 3})
    assert found.status_code == 200 and found.json()[0]["layer"] == "air-quality" and len(found.json()) <= 3
    assert {"layer", "name", "about"} <= set(found.json()[0])
    for wrong in ({"q": ""}, {"q": "x" * 401}, {"q": "fires", "most": 21}, {"q": "fires", "most": 0}):
        assert client.get("/api/v1/live/meaning", params=wrong).status_code == 422


def test_a_job_is_saved_only_by_its_own_page(client, monkeypatch):
    board = live.Live()
    monkeypatch.setattr("app.controllers.capabilities.LIVE", board)
    opened = board.open()
    session = board.sessions[opened["session"]]
    made = session.desk.open({"asked": "turn on the clouds", "parts": [{"kind": "control", "because": "turn on", "slots": {"subject": {"value": "clouds", "from": "said", "because": "the clouds"}}}]})
    saved = client.post("/api/v1/live/job", json={"session": opened["session"]}, headers=PAGE)
    assert saved.status_code == 200 and saved.json()["job"] == made["job"] and "intent.json" in saved.json()["files"]
    assert client.post("/api/v1/live/job", json={"session": opened["session"]}).status_code == 403  # not from the map's page
    assert client.post("/api/v1/live/job", json={"session": opened["session"], "job": "job_none"}, headers=PAGE).status_code == 404
    assert client.post("/api/v1/live/job", json={"session": "gone"}, headers=PAGE).status_code == 410


async def test_one_command_over_several_trips_to_the_page():
    """jobs.carry may send a drawing and then ask the map to measure it: two trips, each with its own id, one answer."""
    board = live.Live()
    opened = board.open()
    held = board.claim(opened["code"])["connection"]

    async def carry(session, send):
        drawn = await send([{"tool": "run_code", "arguments": {}}])
        measured = await send([{"tool": "measure", "arguments": {}}])
        return {"ok": True, "calls": drawn["calls"] + measured["calls"]}

    async def page():
        seen = []
        for _ in range(2):
            command = await board.next(opened["session"])
            seen.append(command["request_id"])
            board.report(opened["session"], command["request_id"], {"ok": True, "calls": [{"tool": command["calls"][0]["tool"], "ok": True}]})
        return seen

    answering = asyncio.ensure_future(page())
    answer = await board.run(held, "trips-1", {"calls": [{"tool": "run_code", "arguments": {}}]}, carry)
    trips = await answering
    assert [one["tool"] for one in answer["calls"]] == ["run_code", "measure"]
    assert trips[0] == "trips-1" and trips[1] != "trips-1"  # the first trip carries the app's id, later ones their own
    assert await board.run(held, "trips-1", {"calls": [{"tool": "run_code", "arguments": {}}]}, carry) == answer  # not run twice


async def test_a_report_for_a_trip_nobody_waits_for_is_refused():
    board = live.Live()
    opened = board.open()
    with pytest.raises(cap.CapabilityError, match="No command"):
        board.report(opened["session"], "never-sent", {"ok": True})
    with pytest.raises(jobs.Refused):
        board.saved(opened["session"])  # no job yet
