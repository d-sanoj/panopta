"""The Refresh data button: one run at a time, followed and stopped from the page, without asking a source too often."""

import asyncio
import json
import sys
from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient
import pytest

from app.main import app
from app.services import datastore, refresh
from app.services.feeds.http import FeedClient
from app.services.refresh import manual

PAGE = {"origin": "http://127.0.0.1"}


@pytest.fixture
def lists(tmp_path, monkeypatch):
    monkeypatch.setattr(datastore, "FRESH", tmp_path / "fresh")
    monkeypatch.setattr(refresh, "DATASETS", {})
    monkeypatch.setattr(refresh, "_load_builders", lambda: None)
    monkeypatch.setattr(manual, "LOOK_EVERY", 0.01)
    refresh.dataset("a", "A", ["a.json"], 30, "test", layers=["dams"])(lambda fetch, log: {"a.json": b"[1]"})
    refresh.dataset("b", "B", ["b.json"], 30, "test")(lambda fetch, log: 1 / 0)
    refresh.dataset("c", "C", ["c.json"], 30, "test")(lambda fetch, log: {})
    return refresh.DATASETS


def states(report):
    return {row["name"]: row["state"] for row in report["steps"]}


async def until(done):
    async with asyncio.timeout(5):
        while not done():
            await asyncio.sleep(0.01)


def in_this_process(monkeypatch):
    """Runs the builders here instead of in a process of their own, as `--button` does."""
    async def child(*options, limit=None):
        assert options == ("--button",)
        results = await asyncio.to_thread(refresh.run, skip_recent=True, progress=manual.note_progress, log=lambda _text: None, fetcher=object())
        return 1 if any(not ok for ok, _ in results.values()) else 0
    monkeypatch.setattr(refresh, "run_child", child)


@pytest.mark.asyncio
async def test_a_run_tells_how_each_list_went_and_which_layers_changed(lists, monkeypatch):
    in_this_process(monkeypatch)
    button, changed = manual.Button(), []
    assert states(button.report()) == {"a": "kept", "b": "kept", "c": "kept"} and button.report()["state"] == "idle"
    button.start(changed.append)
    first = button.task
    button.start(changed.append)
    assert button.task is first  # a second press goes along with the first
    await until(lambda: not button.busy)
    assert button.report()["state"] == "done"
    assert states(button.report()) == {"a": "updated", "b": "failed", "c": "same"}
    assert changed == [{"dams"}]
    # At once again: what was just read is left alone, what failed is tried again.
    button.start(changed.append)
    await until(lambda: not button.busy)
    assert states(button.report()) == {"a": "recent", "b": "failed", "c": "recent"} and changed[-1] == set()


@pytest.mark.asyncio
async def test_a_scheduled_run_finishes_first(lists, monkeypatch):
    in_this_process(monkeypatch)
    button = manual.Button()
    with refresh._lock():
        button.start()
        await asyncio.sleep(0.05)
        assert button.report()["state"] == "waiting" and set(states(button.report()).values()) == {"waiting"}
    await until(lambda: not button.busy)
    assert button.report()["state"] == "done"


@pytest.mark.asyncio
async def test_stopping_ends_the_process_and_keeps_what_was_done(lists, monkeypatch, tmp_path):
    # A real process that finishes one list and then hangs in the next.
    script = tmp_path / "hang.py"
    script.write_text("import signal, sys, time\nsignal.signal(signal.SIGTERM, lambda *_: sys.exit(143))\ntry:\n    time.sleep(60)\n"
                      f"finally:\n    open({str(tmp_path / 'cleaned')!r}, 'w').close()\n")
    made, real = [], asyncio.create_subprocess_exec

    async def spawn(*_args, **options):
        made.append(await real(sys.executable, str(script), stdout=options["stdout"], stderr=options["stderr"]))
        return made[-1]
    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    button, changed = manual.Button(), []
    button.start(changed.append)
    await until(lambda: made)
    await asyncio.sleep(0.4)  # long enough for the script to have set its signal handler
    manual.note_progress("a", "updated")
    manual.note_progress("b", "now")
    assert states(button.report()) == {"a": "updated", "b": "now", "c": "waiting"}
    await button.cancel()
    assert made[0].returncode is not None and (tmp_path / "cleaned").exists()
    assert button.report()["state"] == "cancelled" and states(button.report()) == {"a": "updated", "b": "kept", "c": "kept"}
    assert changed == [{"dams"}]
    await button.cancel()  # nothing left to stop


@pytest.mark.asyncio
async def test_a_process_that_cannot_start_is_told(lists, monkeypatch):
    async def broken(*_options, **_more):
        raise OSError("no more processes")
    monkeypatch.setattr(refresh, "run_child", broken)
    button = manual.Button()
    button.start()
    await until(lambda: not button.busy)
    assert button.report()["state"] == "failed"


def test_a_source_is_left_alone_for_a_thirtieth_of_its_interval():
    now = datetime(2026, 12, 27, tzinfo=UTC)
    read = lambda hours, ok=True: {"ok": ok, "last_ok": (now - timedelta(hours=hours)).isoformat()}  # noqa: E731
    daily = refresh.Dataset("d", "D", (), 1, "test", None)
    yearly = refresh.Dataset("y", "Y", (), 365, "test", None)
    assert refresh.is_recent(daily, read(0.5), now) and not refresh.is_recent(daily, read(2), now)
    assert refresh.is_recent(yearly, read(48), now) and not refresh.is_recent(yearly, read(24 * 20), now)
    assert not refresh.is_recent(yearly, read(1, ok=False), now) and not refresh.is_recent(yearly, {}, now)


def test_a_broken_progress_file_reads_as_nothing(lists):
    datastore.FRESH.mkdir()
    (datastore.FRESH / manual.PROGRESS).write_text("half a fi")
    manual.note_progress("a", "now")
    assert json.loads((datastore.FRESH / manual.PROGRESS).read_text()) == {"a": "now"}


@pytest.mark.asyncio
async def test_layers_with_new_files_are_read_again():
    client = FeedClient()
    try:
        for key in [("dams", None, None), ("flights", 1, 2), "plain"]:
            await client.cached(key, 60, lambda: asyncio.sleep(0, "value"))
        client.forget_layers({"dams"})
        assert client.peek(("dams", None, None)) is None and client.peek(("flights", 1, 2)) == "value" and client.peek("plain") == "value"
    finally:
        await client.http.aclose()


def test_only_the_open_map_can_start_and_stop_it(lists, monkeypatch):
    in_this_process(monkeypatch)
    monkeypatch.setattr(manual.BUTTON, "state", "idle")
    path = "/api/v1/data/refresh/run"
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000)) as client:
        assert client.get(path).json()["busy"] is False
        for headers in ({}, {"origin": "https://elsewhere.test"}, {**PAGE, "sec-fetch-site": "cross-site"}):
            started, stopped = client.post(path, headers=headers), client.delete(path, headers=headers)
            assert (started.status_code, stopped.status_code) == (403, 403)
        started = client.post(path, headers=PAGE)
        assert started.status_code == 202
        stopped = client.delete(path, headers=PAGE)
        assert stopped.json()["busy"] is False
