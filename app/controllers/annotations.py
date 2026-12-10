"""A small shared annotation board. Agents (through the MCP server) and scripts post pins, lines and
areas here; every open globe draws them, told of changes by a server-sent event stream (and polling as
a fallback). Kept in memory: a restart clears it."""

import asyncio
from datetime import UTC, datetime
import signal
from itertools import count
import os
from typing import Annotated, Literal

from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, model_validator

from app.core.config import API_PREFIX

router = APIRouter(prefix=API_PREFIX, tags=["Annotations"])
LIMIT = 500
TOKEN = os.environ.get("ANNOTATIONS_TOKEN", "").strip()
BOARD: list[dict] = []
SEQUENCE = count(1)
STATE = {"cleared": 0, "version": 0}
CHANGED = asyncio.Event()


STOPPING = asyncio.Event()
STREAM_SECONDS = 300  # a stream ends after this long; EventSource reconnects on its own


def watch_shutdown():
    """End open event streams as soon as the server is asked to stop. The server waits for every open
    response before it exits or reloads, and a stream would otherwise never finish. The server's own
    signal handler still runs."""
    loop = asyncio.get_running_loop()
    for number in (signal.SIGINT, signal.SIGTERM):
        previous = signal.getsignal(number)
        if getattr(previous, "_panopta", False):
            continue

        def handler(signum, frame, previous=previous):
            loop.call_soon_threadsafe(STOPPING.set)
            if callable(previous):
                previous(signum, frame)
            elif previous == signal.SIG_DFL:
                raise KeyboardInterrupt

        handler._panopta = True
        try:
            signal.signal(number, handler)
        except ValueError:
            pass  # not the main thread (tests): streams then end by STREAM_SECONDS


def changed():
    """Wake every open stream; each one re-arms by waiting on a fresh event."""
    global CHANGED
    STATE["version"] += 1
    CHANGED.set()
    CHANGED = asyncio.Event()


class NewAnnotation(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    label: str = Field(min_length=1, max_length=80)
    note: str = Field(default="", max_length=600)
    color: str = Field(default="#ff6bd6", pattern=r"^#[0-9a-fA-F]{6}$")
    fly: bool = Field(default=False, description="Ask open globes to fly to this pin.")
    zoom: float = Field(default=10, ge=1, le=19)
    author: str = Field(default="agent", max_length=40)
    kind: Literal["pin", "line", "area"] = "pin"
    points: list[tuple[float, float]] = Field(default_factory=list, max_length=500,
                                              description="[lon, lat] vertices of a line or area.")

    @model_validator(mode="after")
    def shape(self):
        needed = {"pin": 0, "line": 2, "area": 3}[self.kind]
        if len(self.points) < needed:
            raise ValueError(f"A {self.kind} needs at least {needed} points.")
        for lon, lat in self.points:
            if not (-180 <= lon <= 180 and -90 <= lat <= 90):
                raise ValueError("Points are [lon, lat] in degrees.")
        if self.kind == "pin":
            self.points = []
        return self


def check(token):
    if TOKEN and token != TOKEN:
        raise HTTPException(401, "Send the annotations token in the X-Annotations-Token header.")


@router.get("/annotations", summary="List annotations, optionally only those after an id")
async def list_annotations(since: Annotated[int, Query(ge=0)] = 0):
    return {"annotations": [item for item in BOARD if item["id"] > since], "cleared": STATE["cleared"]}


@router.post("/annotations", status_code=201, summary="Add an annotation to every open globe")
async def add_annotation(body: NewAnnotation, x_annotations_token: Annotated[str | None, Header()] = None):
    check(x_annotations_token)
    item = {"id": next(SEQUENCE), "created": datetime.now(UTC).isoformat(), **body.model_dump()}
    BOARD.append(item)
    del BOARD[:-LIMIT]
    changed()
    return item


@router.delete("/annotations/{annotation_id}", summary="Remove one annotation")
async def remove_annotation(annotation_id: int, x_annotations_token: Annotated[str | None, Header()] = None):
    check(x_annotations_token)
    before = len(BOARD)
    BOARD[:] = [item for item in BOARD if item["id"] != annotation_id]
    if len(BOARD) == before:
        raise HTTPException(404, "No annotation has that id.")
    changed()
    return {"removed": annotation_id}


@router.get("/annotations/stream", summary="Server-sent events: one 'change' event whenever the board changes")
async def annotation_stream(request: Request):
    async def events():
        yield f"retry: 3000\nevent: change\ndata: {STATE['version']}\n\n"
        ends = asyncio.get_running_loop().time() + STREAM_SECONDS
        stop = asyncio.ensure_future(STOPPING.wait())
        try:
            while not STOPPING.is_set() and asyncio.get_running_loop().time() < ends and not await request.is_disconnected():
                change = asyncio.ensure_future(CHANGED.wait())
                done, _ = await asyncio.wait({change, stop}, timeout=20, return_when=asyncio.FIRST_COMPLETED)
                change.cancel()
                if stop in done:
                    break
                yield f"event: change\ndata: {STATE['version']}\n\n" if change in done else ": keep-alive\n\n"
        finally:
            stop.cancel()
    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@router.delete("/annotations", summary="Remove all annotations")
async def clear_annotations(x_annotations_token: Annotated[str | None, Header()] = None):
    check(x_annotations_token)
    BOARD.clear()
    STATE["cleared"] = next(SEQUENCE)
    changed()
    return {"cleared": STATE["cleared"]}
