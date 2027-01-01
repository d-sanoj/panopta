"""One door to every server capability, and the pairing that lets a local app control one open map."""

import asyncio
from functools import partial
import json
from ipaddress import ip_address
from typing import Annotated, Any, Literal

import httpx
from fastapi import APIRouter, Header, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from pydantic_core import to_json

from app.controllers.layers import _info, _results, read_layer, remote_places, search_places
from app.core.config import API_PREFIX
from app.models.workspace import ClosedModel
from app.services import address_text, basic, capabilities, finder, geography, jobs, library, lookup, map_tools, meanings, sandboxes, specialists
from app.services.capabilities import CODES, REGISTRY, CapabilityError
from app.services.feeds.catalog import LAYERS
from app.services.feeds.http import FeedError
from app.services.grid_coordinates import CoordinateError
from app.services.live import LIVE
from app.services.talk import MOST_QUESTION, MOST_REPLY

router = APIRouter(prefix=API_PREFIX, tags=["Capabilities"])


def refuse(error):
    return HTTPException(CODES.get(error.code, 422), str(error), headers={"X-Error-Code": error.code})


@router.get("/basic/search", summary="What the search box finds: places by name, and one layer's switch")
async def basic_search(request: Request, q: Annotated[str, Query(min_length=2, max_length=100)], submitted: bool = False,
                       near: Annotated[str | None, Query(description="lat,lon: where an address without a city is looked for first")] = None) -> dict:
    # Only an address needs the view: a town of this name near it is no better than the famous one.
    near = near if submitted and address_text.read(q) else None

    async def find(text):
        try:
            return await search_places(request, text, near=near, suggest=not submitted)
        except HTTPException as error:
            if error.status_code == 404:
                return []  # nothing has that name, which is an answer, not a failure
            raise FeedError(str(error.detail)) from error

    try:
        return await basic.search(q, find)
    except CoordinateError as error:
        raise HTTPException(422, str(error)) from error


@router.get("/capabilities", summary="Everything Panopta can be asked to do, with its inputs, and what it cannot do and why")
async def list_capabilities(surface: Literal["mcp", "app"] | None = None) -> dict:
    return {"capabilities": REGISTRY.listed(surface), "measured": REGISTRY.metrics}


@router.get("/capabilities/layers", summary="What can be done with each layer in the catalog")
async def classify_layers() -> list[dict]:
    return [capabilities.classify(info) for info in (*LAYERS.values(), *library.LAYERS.values())]


class Gone(Exception):
    """Whoever asked has hung up."""


async def while_there(request, work):
    """What `work` returns, as long as the one who asked is still there; if not, it is given up and Gone is raised.
    Request.is_disconnected() never says so behind an "http" middleware, so this waits for the hang-up itself. The
    body has been read by then, and nothing else can come."""
    work, hung_up = asyncio.ensure_future(work), asyncio.ensure_future(request.receive())
    try:
        await asyncio.wait({work, hung_up}, return_when=asyncio.FIRST_COMPLETED)
        if not work.done():
            raise Gone
        return work.result()
    finally:
        work.cancel()
        hung_up.cancel()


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
    try:
        # A caller that has given up should not keep a search running.
        found = await while_there(request, REGISTRY.call(name, arguments, context, surface))
        # Written in one step: FastAPI's own encoder visits every value in Python, about a second for a query that reads all
        # 20,000 satellites, and while it does, no other request moves.
        return Response(to_json(found, by_alias=True, inf_nan_mode="null"), media_type="application/json")
    except Gone as error:
        raise HTTPException(499, "The request was cancelled.") from error
    except CapabilityError as error:
        raise refuse(error) from error


# --- Controlling one open map ----------------------------------------------------------------------------

class Opened(ClosedModel):
    before: Annotated[str, Field(max_length=64)] | None = None  # the key of this page's last sharing, to go on with its jobs


class SessionKey(ClosedModel):
    session: Annotated[str, Field(max_length=64)]


class Closing(SessionKey):
    coming_back: bool = False  # the page may only be reloading


class Waiting(SessionKey):
    heard: Annotated[int, Field(ge=0)] | None = None  # how far the page knows the conversation


class Asked(SessionKey):
    text: Annotated[str, Field(max_length=MOST_QUESTION * 2)]  # talk.py says in plain words when it is too long


class Report(SessionKey):
    request_id: Annotated[str, Field(max_length=64)]
    result: dict


class Code(ClosedModel):
    code: Annotated[str, Field(min_length=8, max_length=12)]


class Connection(ClosedModel):
    connection: Annotated[str, Field(max_length=64)]


class Listening(Connection):
    reply: Annotated[str, Field(max_length=MOST_REPLY)] | None = None
    answers: int | None = None  # the id of the question it answers
    wait_seconds: Annotated[float, Field(ge=0, le=3600)] = 45


class Seen(Connection):
    picture: Annotated[str, Field(max_length=32)]


class JobKey(SessionKey):
    job: Annotated[str, Field(max_length=40)] | None = None


APP_TOOLS = tuple(one["name"] for one in map_tools.schemas())


class Call(ClosedModel):
    """One use of the map's tools. The map holds the arguments to the tool's schema, and says what is wrong."""
    tool: Literal[APP_TOOLS]
    arguments: dict[str, Any] = Field(default_factory=dict)


class Command(Connection):
    request_id: Annotated[str, Field(min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")]
    calls: Annotated[list[Call], Field(max_length=8)] = Field(default_factory=list)  # none: only report the state
    job: Annotated[str, Field(max_length=40)] | None = None  # the latest one, when left out
    role: Annotated[str, Field(max_length=40)] = "lead"  # which agent asks: lead, a specialist's id, visuals, critic or controls


def local_browser(request):
    try:
        return request.url.hostname in {"127.0.0.1", "localhost", "::1"} and ip_address(request.client.host).is_loopback
    except (ValueError, AttributeError):
        return False


def same_computer(request):
    if not local_browser(request) or request.headers.get("sec-fetch-site") == "cross-site":
        raise HTTPException(403, "This works only on the computer Panopta runs on.")


def own_page(request):
    """Only Panopta's own page may share or answer for a map."""
    same_computer(request)
    if request.headers.get("origin") != f"{request.url.scheme}://{request.url.netloc}":
        raise HTTPException(403, "Only an open Panopta map can do this.")


@router.post("/live/open", summary="Start sharing control of this map and get a code to read out")
async def open_live(request: Request, body: Opened | None = None) -> dict:
    own_page(request)
    try:
        return LIVE.open(body.before if body else None)
    except CapabilityError as error:
        raise refuse(error) from error


@router.post("/live/next", summary="Wait for the next command for this map, and hear whether an app has connected")
async def next_live(request: Request, body: Waiting) -> dict:
    own_page(request)
    try:
        # A tab that closed or crashed stops waiting; its wait is given up at once, so a command sent to it is known to be lost.
        command = await while_there(request, LIVE.next(body.session, body.heard))
        return {"command": command, "connected": LIVE.connected(body.session), "job": LIVE.job(body.session), "talk": LIVE.talk(body.session, body.heard or 0)}
    except Gone:
        return {"command": None}
    except CapabilityError as error:
        raise refuse(error) from error


@router.post("/live/report", summary="Say what this map did with a command")
async def report_live(request: Request, body: Report) -> dict:
    own_page(request)
    if len(json.dumps(body.result)) > 200_000:
        raise HTTPException(422, "The report is too large.")
    try:
        LIVE.report(body.session, body.request_id, body.result)
    except CapabilityError as error:
        raise refuse(error) from error
    return {"ok": True}


MOST_PICTURE = 4_000_000  # bytes


@router.post("/live/picture", summary="Leave a picture of this map for the app connected to it")
async def keep_live_picture(request: Request, x_live_session: Annotated[str, Header(max_length=64)]) -> dict:
    own_page(request)
    data = bytearray()
    async for part in request.stream():
        data += part
        if len(data) > MOST_PICTURE:
            raise HTTPException(413, "The picture is too large.")
    if not data.startswith(b"\xff\xd8\xff"):
        raise HTTPException(422, "Only a JPEG picture can be left here.")
    try:
        return LIVE.keep_picture(x_live_session, bytes(data))
    except CapabilityError as error:
        raise refuse(error) from error


@router.post("/live/see", summary="Fetch a picture of a connected map that take_picture made", response_class=Response)
async def see_live(request: Request, body: Seen) -> Response:
    same_computer(request)
    try:
        return Response(LIVE.picture(body.connection, body.picture), media_type="image/jpeg", headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})
    except CapabilityError as error:
        raise refuse(error) from error


@router.post("/live/job", summary="Everything of a job as one file, for the person at the map to save")
async def save_live_job(request: Request, body: JobKey) -> dict:
    own_page(request)
    try:
        return LIVE.saved(body.session, body.job)
    except CapabilityError as error:
        raise refuse(error) from error
    except jobs.Refused as error:
        raise HTTPException(404, str(error)) from error


@router.post("/live/close", summary="Stop sharing control of this map")
async def close_live(request: Request, body: Closing) -> dict:
    own_page(request)
    return {"closed": (LIVE.leave if body.coming_back else LIVE.close)(body.session)}


@router.post("/live/back", summary="Go on sharing this map after its page was reloaded")
async def back_live(request: Request, body: SessionKey) -> dict:
    own_page(request)
    try:
        return LIVE.back(body.session)
    except CapabilityError as error:
        raise refuse(error) from error


@router.post("/live/ask", summary="Send what the person typed on the map to the app connected to it")
async def ask_live(request: Request, body: Asked) -> dict:
    own_page(request)
    try:
        return LIVE.ask(body.session, body.text)
    except CapabilityError as error:
        raise refuse(error) from error


@router.post("/live/halt", summary="Stop what the connected app is doing for the person's last question")
async def halt_live(request: Request, body: SessionKey) -> dict:
    own_page(request)
    try:
        return LIVE.halt(body.session)
    except CapabilityError as error:
        raise refuse(error) from error


@router.post("/live/listen", summary="Answer the person's last question on a connected map, and wait for the next one")
async def listen_live(request: Request, body: Listening) -> dict:
    same_computer(request)
    try:
        # An app that stopped waiting must not take a question with it.
        return await while_there(request, LIVE.listen(body.connection, body.reply, body.wait_seconds, body.answers))
    except Gone:
        return {"question": None}
    except CapabilityError as error:
        raise refuse(error) from error


@router.post("/live/connect", summary="Exchange a code from an open map for a connection to it")
async def connect_live(request: Request, body: Code, terminal: bool = False) -> dict:
    same_computer(request)
    try:
        # Everything a model needs to work the map well comes with the connection, so nothing has to be looked up first.
        held = LIVE.claim(body.code)
        # An app without Panopta's MCP tools can work the map from a terminal: it is told how, with its connection filled in.
        base = f"{request.url.scheme}://{request.url.netloc}"
        by_hand = {"use_the_tools": map_tools.by_terminal(base, held["connection"])} if terminal else {}
        return {**held, **by_hand, "keep_listening": map_tools.listening(base, held["connection"], terminal), "how_to_work": map_tools.GUIDE, "specialists": specialists.team(), "tools": map_tools.schemas()}
    except CapabilityError as error:
        raise refuse(error) from error


@router.post("/live/disconnect", summary="Give up a connection to a map")
async def disconnect_live(request: Request, body: Connection) -> dict:
    same_computer(request)
    try:
        return LIVE.release(body.connection)
    except CapabilityError as error:
        raise refuse(error) from error


@router.post("/live/run", summary="Use the map's tools on a connected map, and wait for what they did")
async def run_live(request: Request, body: Command) -> dict:
    same_computer(request)
    try:
        command = {"calls": [call.model_dump(mode="json") for call in body.calls], "job": body.job, "role": specialists.role(body.role)}
        if len(json.dumps(command)) > 200_000:
            raise CapabilityError("invalid_arguments", "That is too much for one request. Send less at a time.")

        async def carry(session, send):
            done = await jobs.carry(session.desk, command, send, partial(real_place, request.app.state.feed_client))
            for call in done.get("calls") or ():
                if call and call.get("ok") and isinstance(call.get("result"), dict) and (told := call["result"].get("tell_the_person")):
                    session.talk.draft = told["text"]  # shown to the person even if the app forgets to send it
            return done

        return await LIVE.run(body.connection, body.request_id, command, carry)
    except CapabilityError as error:
        raise refuse(error) from error


async def real_place(client, name):
    """Whether a place of this name exists. A lookup that does not answer is no reason to doubt the person."""
    if geography.plain(name) in geography.WORLD or geography.find(name)[0]:
        return True
    try:
        found, down = await remote_places(client, name)
        return bool(found or down)
    except (FeedError, httpx.HTTPError):
        return True


@router.get("/live/meaning", summary="The layers that fit what someone said, by meaning and not only by name")
async def live_meaning(q: Annotated[str, Query(min_length=1, max_length=400)], most: Annotated[int, Query(ge=1, le=20)] = 8) -> list[dict]:
    return meanings.rank(q, most=most, modes=("data", "tiles"))


@router.get("/live/specialists/{name}", summary="The brief of one specialist sub-agent: how it works, its layers and its tools")
async def live_specialist(name: str) -> dict:
    if found := specialists.brief(name):
        return found
    raise HTTPException(404, f"There is no specialist called {name[:60]}. There are: {', '.join(one['id'] for one in specialists.team())}.")


@router.get("/live/sandbox.js", include_in_schema=False)
async def live_sandbox() -> Response:
    return Response(sandboxes.script("draw"), media_type="text/javascript", headers=sandboxes.HEADERS)


@router.get("/live/query-sandbox.js", include_in_schema=False)
async def live_query_sandbox() -> Response:
    return Response(sandboxes.script("query"), media_type="text/javascript", headers=sandboxes.HEADERS)


QUERY_HOST = """<!doctype html><meta charset="utf-8"><title>Panopta query sandbox</title><script src="/static/earth/query-host.js"></script>"""
# The hidden page that runs queries in a browser process of their own (isolated-worker.js). Only the map may hold it.


@router.get("/live/query-host.html", include_in_schema=False)
async def live_query_host(request: Request) -> Response:
    port = f":{request.url.port}" if request.url.port else ""  # this Panopta only, not another app on this computer
    return Response(QUERY_HOST, media_type="text/html", headers={
        "Content-Security-Policy": f"default-src 'none'; script-src 'self'; worker-src 'self'; frame-ancestors http://127.0.0.1{port} http://localhost{port}",
        "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"})


@router.get("/live/tools", summary="The map's tools, the named actions they can use and which layers make up a whole subject")
async def live_tools() -> dict:
    return {"tools": map_tools.schemas(), "actions": map_tools.actions(), "datasets": {name: list(parts) for name, parts in lookup.DATASETS.items()}, "whole": lookup.WHOLE}


class FindPlan(BaseModel):
    """What to look for, as show_on_map filled it in. Data only: nothing in it is run."""
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    what: str | None = Field(default=None, max_length=80)
    name: str | None = Field(default=None, max_length=160)
    match: str | None = Field(default=None, max_length=100)
    region: str | None = Field(default=None, max_length=100)
    region_box: list[float] | None = Field(default=None, min_length=4, max_length=4)
    near: str | None = Field(default=None, max_length=100)
    near_lat: float | None = Field(default=None, ge=-90, le=90)
    near_lon: float | None = Field(default=None, ge=-180, le=180)
    radius_km: float | None = Field(default=None, gt=0, le=5000)
    origin: str | None = Field(default=None, alias="from", max_length=100)
    to: str | None = Field(default=None, max_length=100)
    airline: str | None = Field(default=None, max_length=60)
    minimum: float | None = None
    within: str | None = Field(default=None, max_length=40)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lon: float | None = Field(default=None, ge=-180, le=180)


@router.post("/live/find", summary="Find exactly what a request names in the map's data, and keep the matches for follow-ups")
async def find_live(request: Request, plan: FindPlan) -> dict:
    async def read(layer_id, lat, lon):
        try:
            return await read_layer(request, layer_id, lat, lon)
        except HTTPException as error:
            raise FeedError(str(error.detail)) from error

    wanted = {key: value.strip() if isinstance(value, str) else value for key, value in plan.model_dump(by_alias=True).items()}
    try:
        return await finder.find(request.app.state.feed_client, {key: value for key, value in wanted.items() if value not in (None, "")}, read)
    except finder.NotFound as error:
        return {"status": error.status, "count": 0, "note": str(error)}
    except FeedError as error:
        raise HTTPException(502, str(error)) from error
