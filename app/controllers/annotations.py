"""A small shared annotation board. Agents (through the MCP server) and scripts post pins here;
every open globe polls it and draws them. Kept in memory: a restart clears it."""

from datetime import UTC, datetime
from itertools import count
import os
from typing import Annotated

from fastapi import APIRouter, Header, HTTPException, Query
from pydantic import BaseModel, Field

from app.core.config import API_PREFIX

router = APIRouter(prefix=API_PREFIX, tags=["Annotations"])
LIMIT = 500
TOKEN = os.environ.get("ANNOTATIONS_TOKEN", "").strip()
BOARD: list[dict] = []
SEQUENCE = count(1)
STATE = {"cleared": 0}


class NewAnnotation(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    label: str = Field(min_length=1, max_length=80)
    note: str = Field(default="", max_length=600)
    color: str = Field(default="#ff6bd6", pattern=r"^#[0-9a-fA-F]{6}$")
    fly: bool = Field(default=False, description="Ask open globes to fly to this pin.")
    zoom: float = Field(default=10, ge=1, le=19)
    author: str = Field(default="agent", max_length=40)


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
    return item


@router.delete("/annotations", summary="Remove all annotations")
async def clear_annotations(x_annotations_token: Annotated[str | None, Header()] = None):
    check(x_annotations_token)
    BOARD.clear()
    STATE["cleared"] = next(SEQUENCE)
    return {"cleared": STATE["cleared"]}
