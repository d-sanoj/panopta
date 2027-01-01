"""The Refresh data button: one run at a time, started, followed and stopped from the page.

The run itself is the same child process as the scheduled one (see run_child). It notes how far it is in a small file,
which `Button.report` reads for the page. A scheduled run that is under way is let finish first.
"""

import asyncio
import contextlib
import json

from app.services import datastore, refresh

PROGRESS = "refresh-progress.json"
LIMIT = 1800
LOOK_EVERY = 1.0


def _path():
    return datastore.FRESH / PROGRESS


def _read():
    try:
        steps = json.loads(_path().read_text(encoding="utf-8"))
        return steps if isinstance(steps, dict) else {}
    except (OSError, ValueError):
        return {}


def note_progress(name, state):
    refresh._write_atomic(_path(), json.dumps({**_read(), name: state}).encode())


class Button:
    """`state` is idle, waiting (for a scheduled run), running, done, cancelled or failed."""

    def __init__(self):
        self.task = None
        self.state = "idle"

    @property
    def busy(self):
        return self.task is not None and not self.task.done()

    def start(self, changed=lambda layers: None):
        """Begin a run, or go along with the one that is under way. `changed` hears which layers have new data."""
        if self.busy:
            return
        _path().unlink(missing_ok=True)
        self.state = "waiting"
        self.task = asyncio.create_task(self._run(changed))

    async def _run(self, changed):
        try:
            while True:
                while refresh.running():
                    self.state = "waiting"
                    await asyncio.sleep(LOOK_EVERY)
                self.state = "running"
                code = await refresh.run_child("--button", limit=LIMIT)
                if code != 2 or not refresh.running():  # 2: a scheduled run got in first
                    break
            self.state = "done" if code in (0, 1) else "failed"  # 1: some sources failed, and their rows say so
        except asyncio.CancelledError:
            self.state = "cancelled"
            raise
        except (OSError, TimeoutError):
            self.state = "failed"
        finally:
            steps = _read()
            changed({layer for name, item in refresh.DATASETS.items() if steps.get(name) == "updated" for layer in item.layers})

    async def cancel(self):
        if not self.busy:
            return
        self.task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await self.task

    def report(self):
        refresh._load_builders()
        steps = _read() if self.state != "idle" else {}
        # A step that was under way when the run ended was not finished.
        unfinished = {"now": "kept"} if not self.busy else {}
        rows = [{"name": item.name, "title": item.title, "state": steps.get(item.name, "waiting" if self.busy else "kept")}
                for item in refresh.DATASETS.values()]
        for row in rows:
            row["state"] = unfinished.get(row["state"], row["state"])
        return {"state": self.state, "busy": self.busy, "steps": rows}


BUTTON = Button()
