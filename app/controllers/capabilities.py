"""One door to every server capability, and the pairing that lets a local app control one open map."""

import asyncio
import json
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import Field

from app.controllers.layers import _info, _results, read_layer, search_places
from app.controllers.premium import local_browser
from app.core.config import API_PREFIX
from app.models.workspace import ClosedModel
from app.services import agent, basic, capabilities, library
from app.services.capabilities import CODES, REGISTRY, CapabilityError
from app.services.feeds.catalog import LAYERS
from app.services.feeds.http import FeedError
from app.services.grid_coordinates import CoordinateError
from app.services.live import LIVE

router = APIRouter(prefix=API_PREFIX, tags=["Capabilities"])


def refuse(error):
    return HTTPException(CODES.get(error.code, 422), str(error), headers={"X-Error-Code": error.code})


@router.get("/basic/search", summary="What search can do without an AI: places by name, and one layer's switch")
async def basic_search(request: Request, q: Annotated[str, Query(min_length=2, max_length=100)], submitted: bool = False) -> dict:
    async def find(text):
        try:
            return await search_places(request, text, suggest=not submitted)
        except HTTPException as error:
            if error.status_code == 404:
                return []  # nothing has that name, which is an answer, not a failure
            raise FeedError(str(error.detail)) from error

    try:
        return await basic.search(q, find)
    except CoordinateError as error:
        raise HTTPException(422, str(error)) from error


@router.get("/capabilities", summary="Everything Panopta can be asked to do, with its inputs, and what it cannot do and why")
async def list_capabilities(surface: Literal["chat", "voice", "mcp", "app"] | None = None) -> dict:
    return {"capabilities": REGISTRY.listed(surface), "measured": REGISTRY.metrics}


@router.get("/capabilities/layers", summary="What can be done with each layer in the catalog")
async def classify_layers() -> list[dict]:
    return [capabilities.classify(info) for info in (*LAYERS.values(), *library.LAYERS.values())]


@router.post("/capabilities/{name}", summary="Run one capability")
async def run_capability(request: Request, name: str, arguments: dict[str, Any], surface: Literal["mcp", "app"] = "app"):
    async def read(layer_id, lat, lon, day=None):
        try:
            return await read_layer(request, layer_id, lat, lon, day)
        except HTTPException as error:
            raise (FeedError if error.status_code >= 500 else ValueError)(str(error.detail)) from error

    async def find_place(text):
        try:
            return await search_places(request, text)
        except HTTPException as error:
            if error.status_code == 404:
                return []
            raise FeedError(str(error.detail)) from error

    context = capabilities.Context(request.app.state.feed_client, read, _info, _results(request), find_place)
    task = asyncio.ensure_future(REGISTRY.call(name, arguments, context, surface))
    try:
        # A caller that has given up should not keep a search running.
        while not (await asyncio.wait({task}, timeout=0.5))[0]:
            if await request.is_disconnected():
                raise HTTPException(499, "The request was cancelled.")
        return task.result()
    except CapabilityError as error:
        raise refuse(error) from error
    finally:
        task.cancel()


# --- Controlling one open map ----------------------------------------------------------------------------

class SessionKey(ClosedModel):
    session: Annotated[str, Field(max_length=64)]


class Report(SessionKey):
    request_id: Annotated[str, Field(max_length=64)]
    result: dict


class Code(ClosedModel):
    code: Annotated[str, Field(min_length=8, max_length=12)]


class Connection(ClosedModel):
    connection: Annotated[str, Field(max_length=64)]


APP_TOOLS = tuple(one["name"] for one in agent.schemas(without=agent.OWN))


class Call(ClosedModel):
    """One use of the assistant's own tools. The map holds the arguments to the tool's schema, and says what is wrong."""
    tool: Literal[APP_TOOLS]
    arguments: dict[str, Any] = Field(default_factory=dict)


class Command(Connection):
    request_id: Annotated[str, Field(min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")]
    calls: Annotated[list[Call], Field(max_length=8)] = Field(default_factory=list)  # none: only report the state


def _same_computer(request):
    if not local_browser(request) or request.headers.get("sec-fetch-site") == "cross-site":
        raise HTTPException(403, "This works only on the computer Panopta runs on.")


def _page(request):
    """Only Panopta's own page may share or answer for a map."""
    _same_computer(request)
    if request.headers.get("origin") != f"{request.url.scheme}://{request.url.netloc}":
        raise HTTPException(403, "Only an open Panopta map can do this.")


@router.post("/live/open", summary="Start sharing control of this map and get a code to read out")
async def open_live(request: Request) -> dict:
    _page(request)
    try:
        return LIVE.open()
    except CapabilityError as error:
        raise refuse(error) from error


@router.post("/live/next", summary="Wait for the next command for this map")
async def next_live(request: Request, body: SessionKey) -> dict:
    _page(request)
    try:
        return {"command": await LIVE.next(body.session)}
    except CapabilityError as error:
        raise refuse(error) from error


@router.post("/live/report", summary="Say what this map did with a command")
async def report_live(request: Request, body: Report) -> dict:
    _page(request)
    if len(json.dumps(body.result)) > 200_000:
        raise HTTPException(422, "The report is too large.")
    try:
        LIVE.report(body.session, body.request_id, body.result)
    except CapabilityError as error:
        raise refuse(error) from error
    return {"ok": True}


@router.post("/live/close", summary="Stop sharing control of this map")
async def close_live(request: Request, body: SessionKey) -> dict:
    _page(request)
    return {"closed": LIVE.close(body.session)}


@router.post("/live/connect", summary="Exchange a code from an open map for a connection to it")
async def connect_live(request: Request, body: Code) -> dict:
    _same_computer(request)
    try:
        # Everything a model needs to work the map well comes with the connection, so nothing has to be looked up first.
        return {**LIVE.claim(body.code), "how_to_work": agent.GUIDE, "tools": agent.schemas(without=agent.OWN)}
    except CapabilityError as error:
        raise refuse(error) from error


@router.post("/live/disconnect", summary="Give up a connection to a map")
async def disconnect_live(request: Request, body: Connection) -> dict:
    _same_computer(request)
    try:
        return LIVE.release(body.connection)
    except CapabilityError as error:
        raise refuse(error) from error


@router.post("/live/run", summary="Use the assistant's tools on a connected map, and wait for what they did")
async def run_live(request: Request, body: Command) -> dict:
    _same_computer(request)
    try:
        command = {"calls": [call.model_dump(mode="json") for call in body.calls]}
        if len(json.dumps(command)) > 200_000:
            raise CapabilityError("invalid_arguments", "That is too much for one request. Send fewer or smaller marks at a time.")
        return await LIVE.run(body.connection, body.request_id, command)
    except CapabilityError as error:
        raise refuse(error) from error
