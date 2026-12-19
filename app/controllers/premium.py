"""Keyed features: tile proxies (keys stay on the server), the imagery providers list and the globe assistant."""

import asyncio
import json
from collections import OrderedDict
from datetime import date as Date
from ipaddress import ip_address
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Path, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field

from app.controllers.layers import read_layer
from app.core.config import API_PREFIX, VIEWS_DIR
from app.services import code_agent, finder, planner, realtime
from app.services.feeds import premium
from app.services.feeds.catalog import LAYERS
from app.services.feeds.http import FeedError

router = APIRouter(prefix=API_PREFIX, tags=["Keyed features"])
Zoom = Annotated[int, Path(ge=0, le=20)]
Index = Annotated[int, Path(ge=0)]

# A small in-memory tile cache, separate from the feature cache so tiles never push data out.
_tiles: OrderedDict = OrderedDict()


async def _tile(key, load, media_type="image/png", max_age=3600):
    if key in _tiles:
        _tiles.move_to_end(key)
        body = _tiles[key]
    else:
        body = await load()
        _tiles[key] = body
        if len(_tiles) > 600:
            _tiles.popitem(last=False)
    if body is None:
        return Response(status_code=204, headers={"Cache-Control": f"public, max-age={max_age}"})
    return Response(body, media_type=media_type, headers={"Cache-Control": f"public, max-age={max_age}"})


def _check(z, x, y):
    if x >= 2**z or y >= 2**z:
        raise HTTPException(422, "Tile is outside the grid.")


@router.get("/imagery/providers", summary="Keyed imagery sources this server can offer (Planet, Sentinel Hub)")
async def imagery_providers(request: Request) -> dict:
    result = {"planet": [], "sentinelhub": bool(premium.SH_ID and premium.SH_SECRET), "sentinelhub_modes": list(premium.EVALSCRIPTS)}
    if premium.PLANET_KEY:
        client = request.app.state.feed_client
        try:
            result["planet"] = await client.cached(("planet-mosaics",), 6 * 3600, lambda: premium.planet_mosaics(client))
        except Exception:
            result["planet_error"] = "Planet did not list any basemaps for this key."
    return result


@router.get("/tiles/gfw/{z}/{x}/{y}.png", include_in_schema=False)
async def gfw_tile(request: Request, z: Zoom, x: Index, y: Index):
    if not premium.GFW_TOKEN:
        raise HTTPException(404, "Global Fishing Watch is not configured (GFW_API_TOKEN).")
    _check(z, x, y)
    client = request.app.state.feed_client
    try:
        return await _tile(("gfw", z, x, y), lambda: premium.gfw_tile(client, z, x, y), max_age=21600)
    except Exception as error:
        raise HTTPException(502, "Global Fishing Watch did not return a tile.") from error


@router.get("/tiles/planet/{mosaic}/{z}/{x}/{y}.png", include_in_schema=False)
async def planet_tile(request: Request, mosaic: Annotated[str, Path(pattern=r"^[A-Za-z0-9_\-]{3,80}$")], z: Zoom, x: Index, y: Index):
    if not premium.PLANET_KEY:
        raise HTTPException(404, "Planet is not configured (PLANET_API_KEY).")
    _check(z, x, y)
    client = request.app.state.feed_client
    try:
        return await _tile(("planet", mosaic, z, x, y), lambda: premium.planet_tile(client, mosaic, z, x, y), max_age=86400)
    except Exception as error:
        raise HTTPException(502, "Planet did not return a tile.") from error


@router.get("/tiles/sentinelhub/{mode}/{day}/{z}/{x}/{y}.png", include_in_schema=False)
async def sentinelhub_tile(request: Request, mode: Literal["truecolor", "falsecolor", "burn", "ndvi", "radar"], day: Date,
                           z: Zoom, x: Index, y: Index):
    if not (premium.SH_ID and premium.SH_SECRET):
        raise HTTPException(404, "Sentinel Hub is not configured (SENTINEL_HUB_CLIENT_ID and SENTINEL_HUB_CLIENT_SECRET).")
    if z < 6:
        # Each tile costs processing units; whole-continent views stay on the free basemaps.
        return Response(status_code=204)
    _check(z, x, y)
    client = request.app.state.feed_client
    try:
        return await _tile(("sh", mode, day.isoformat(), z, x, y),
                           lambda: premium.sentinelhub_tile(client, mode, day.isoformat(), z, x, y), max_age=86400)
    except Exception as error:
        raise HTTPException(502, "Sentinel Hub did not return a tile.") from error


class Turn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=2000)


class CodeStep(BaseModel):
    code: str = Field(max_length=6000)
    result: str = Field(max_length=6000)


class CodeRequest(BaseModel):
    """One model reply for the code agent: the request, its map state, the scripts it has already run and what they
    returned, and the browser's control catalog (checked and shortened before it reaches the model)."""
    request: str = Field(min_length=1, max_length=600)
    context: dict = Field(default_factory=dict)
    history: list[Turn] = Field(default_factory=list, max_length=12)
    steps: list[CodeStep] = Field(default_factory=list, max_length=5)
    final: bool = False
    controls: list[dict] = Field(default_factory=list, max_length=420)
    provider: Literal["local", "gemini", "openai"] | None = None
    locale: str = Field(default="en", max_length=12)


class WarmRequest(BaseModel):
    locale: str = Field(default="en", max_length=12)
    controls: list[dict] = Field(default_factory=list, max_length=420)


class PlanResult(BaseModel):
    plan: dict
    result: str = Field(max_length=6000)


class PlanRequest(BaseModel):
    """One request for a typed plan. `context` is what the page shows: numbered results, the focus, the last search."""
    request: str = Field(min_length=1, max_length=600)
    context: dict = Field(default_factory=dict)
    history: list[Turn] = Field(default_factory=list, max_length=12)
    results: list[PlanResult] = Field(default_factory=list, max_length=3)
    controls: list[dict] = Field(default_factory=list, max_length=420)
    provider: Literal["local", "gemini", "openai"] | None = None
    locale: str = Field(default="en", max_length=12)


class PhraseRequest(BaseModel):
    request: str = Field(min_length=1, max_length=600)
    answer: str = Field(min_length=1, max_length=2000)
    provider: Literal["local", "gemini", "openai"] | None = None
    locale: str = Field(default="en", max_length=12)


class FindPlan(BaseModel):
    """What to look for, as the assistant's code filled it in. Data only: nothing in it is run."""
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


@router.get("/assistant", summary="Which model answers the globe assistant, if any")
async def assistant_status(request: Request) -> dict:
    local = request.app.state.local_assistant
    if local_browser(request) and local.state == "ready":
        return {"provider": "local", "model": local.model}
    provider = premium.assistant_provider()
    return {"provider": provider, "model": premium.OPENAI_MODEL if provider == "openai" else premium.GEMINI_MODEL if provider == "gemini" else None}


def local_browser(request):
    try:
        return request.url.hostname in {"127.0.0.1", "localhost", "::1"} and ip_address(request.client.host).is_loopback
    except (ValueError, AttributeError):
        return False


@router.get("/assistant/providers", summary="Read local AI setup and configured cloud model options")
async def assistant_providers(request: Request) -> dict:
    local = request.app.state.local_assistant
    return {"local": local.status() if local_browser(request) else {"state": "disabled"},
            "cloud": premium.cloud_models(), "preferred_cloud": premium.assistant_provider()}


@router.post("/assistant/local", summary="Prepare the local assistant for this browser")
async def prepare_local_assistant(request: Request, retry: bool = False) -> dict:
    if not local_browser(request) or request.headers.get("sec-fetch-site") == "cross-site":
        raise HTTPException(403, "Local AI setup is available from the local app.")
    local = request.app.state.local_assistant
    local.start(retry=retry)
    return local.status()


@router.post("/assistant/local/warm", summary="Load the local model and read the assistant's instructions ahead of a request")
async def warm_local_assistant(request: Request, body: WarmRequest) -> dict:
    local = _ready_local(request)
    try:
        return {"warm": True, "ms": await planner.warm(local)}
    except RuntimeError as error:
        raise HTTPException(502, "Local AI could not load. Try again in a moment.") from error


def _ready_local(request):
    if not local_browser(request) or request.headers.get("sec-fetch-site") == "cross-site":
        raise HTTPException(403, "Local AI is available from the local app.")
    local = request.app.state.local_assistant
    if local.state != "ready":
        local.start()
        raise HTTPException(503, local.detail or "Local AI is getting ready.")
    return local


@router.get("/assistant/realtime", summary="Whether realtime voice is configured for this local browser, and with whom")
async def realtime_status(request: Request):
    local = local_browser(request)
    providers = [name for name, ready in (("gemini", bool(realtime.GEMINI_KEY)), ("openai", bool(realtime.KEY))) if ready and local]
    return {"available": bool(providers), "providers": providers}


class LiveRequest(BaseModel):
    locale: str = Field(default="en", max_length=8)


@router.post("/assistant/realtime/gemini", summary="Start an optional local Gemini Live voice session (single-use token)")
async def gemini_live(request: Request, response: Response, body: LiveRequest):
    origin = f"{request.url.scheme}://{request.url.netloc}"
    if not local_browser(request) or request.headers.get("origin") != origin:
        raise HTTPException(403, "Live voice is available from the local Panopta page.")
    if not realtime.GEMINI_KEY:
        raise HTTPException(503, "Set GEMINI_API_KEY to enable live voice.")
    try:
        token = await realtime.create_gemini_token(request.app.state.feed_client)
    except realtime.RealtimeBusy as error:
        raise HTTPException(429, str(error)) from error
    except FeedError as error:
        raise HTTPException(502, str(error)) from error
    response.headers["Cache-Control"] = "no-store"
    return {"token": token, "setup": realtime.gemini_setup(premium.LANGUAGES.get(body.locale))}


@router.post("/assistant/realtime", summary="Start an optional local OpenAI Realtime voice session")
async def realtime_secret(request: Request, response: Response):
    origin = f"{request.url.scheme}://{request.url.netloc}"
    if not local_browser(request) or request.headers.get("origin") != origin:
        raise HTTPException(403, "Realtime voice is available from the local Panopta page.")
    if not realtime.KEY:
        raise HTTPException(503, "Set OPENAI_REALTIME_API_KEY to enable realtime voice.")
    try:
        secret = await realtime.create_secret(request.app.state.feed_client)
    except realtime.RealtimeBusy as error:
        raise HTTPException(429, str(error)) from error
    except FeedError as error:
        raise HTTPException(502, str(error)) from error
    response.headers["Cache-Control"] = "no-store"
    return {"secret": secret}


def _layers():
    return [{"id": layer.id, "name": layer.name} for layer in LAYERS.values() if layer.mode != "reference"]


def _provider(request, provider):
    """The model that answers: the one asked for, else the local AI when this computer runs it, else a cloud model."""
    local = request.app.state.local_assistant
    if provider is None and local_browser(request) and local.state == "ready":
        provider = "local"
    if provider == "local":
        if not local_browser(request) or request.headers.get("sec-fetch-site") == "cross-site":
            raise HTTPException(403, "Local AI is available from the local app.")
        if local.state != "ready":
            local.start()
            raise HTTPException(503, local.detail or "Local AI is getting ready. Try again once the model is ready.")
        return provider
    if (provider and provider not in premium.cloud_models()) or (not provider and not premium.assistant_provider()):
        raise HTTPException(404, "The assistant needs an AI: use the local AI, or add OPENAI_API_KEY or GEMINI_API_KEY to .env.")
    return provider or premium.assistant_provider()


@router.post("/assistant/code", summary="The Director: one model reply for a request, as JavaScript to run in the sandbox or as the answer")
async def assistant_code(request: Request, body: CodeRequest) -> dict:
    provider = _provider(request, body.provider)
    if "layers_on" in body.context and "workspace" not in body.context:
        raise HTTPException(409, "The assistant has been updated. Reload this tab before asking again.")
    if len(json.dumps(body.context)) > 20_000:
        raise HTTPException(422, "The map context is too large.")
    locale = body.locale if body.locale in premium.LANGUAGES else "en"
    system = code_agent.instructions(_layers(), body.controls, locale)
    conversation = code_agent.messages(body.request, body.context, [turn.model_dump() for turn in body.history],
                                       [step.model_dump() for step in body.steps], final=body.final)
    return await _answer(request, provider, code_agent.think(request.app.state.feed_client, provider, system, conversation,
                                                             local=request.app.state.local_assistant))


async def _answer(request, provider, thinking):
    """A model call's result. When the page gives up on the request (a newer one replaced it), the model stops too:
    a local model answers one request at a time, so a forgotten one would hold up the next."""
    task = asyncio.ensure_future(thinking)
    try:
        while not (await asyncio.wait({task}, timeout=0.25))[0]:
            if await request.is_disconnected():
                task.cancel()
                raise HTTPException(499, "The request was cancelled.")
        return task.result()
    except HTTPException:
        raise
    except asyncio.CancelledError:
        task.cancel()
        raise
    except Exception as error:
        status = getattr(getattr(error, "response", None), "status_code", None)
        if provider == "local":
            raise HTTPException(502, "Local AI could not answer. Try again in a moment.") from error
        if status in (401, 403):
            raise HTTPException(502, "The model provider rejected the configured credentials. Check the assistant API keys in .env.") from error
        raise HTTPException(502, f"The assistant could not answer ({type(error).__name__}{f' {status}' if status else ''}).") from error


@router.post("/assistant/phrase", summary="Reword a finished answer in the person's language")
async def assistant_phrase(request: Request, body: PhraseRequest) -> dict:
    provider = _provider(request, body.provider)
    return await _answer(request, provider, planner.phrase(
        request.app.state.feed_client, provider, body.request, body.answer, body.locale, request.app.state.local_assistant))


@router.post("/assistant/plan", summary="Turn a request into checked, typed steps. Nothing is run here")
async def assistant_plan(request: Request, body: PlanRequest) -> dict:
    provider = _provider(request, body.provider)
    if len(json.dumps(body.context)) > 20_000:
        raise HTTPException(422, "The map context is too large.")
    return await _answer(request, provider, planner.plan(
        request.app.state.feed_client, provider, body.request, body.context, history=[turn.model_dump() for turn in body.history],
        controls=body.controls, results=[done.model_dump() for done in body.results],
        locale=body.locale if body.locale in premium.LANGUAGES else "en", local=request.app.state.local_assistant))


@router.get("/assistant/actions", summary="Each assistant action's arguments: order, required ones and allowed choices")
async def assistant_actions() -> dict:
    return code_agent.argument_specs()


# The sandbox the AI's code runs in. Its own security policy is the wall: no fetch, socket or import may leave it
# (connect-src and script-src 'none'), and only evaluating the AI's code is allowed. The worker also removes the
# network functions itself, in case a browser ignores a worker's policy.
SANDBOX = {"Content-Security-Policy": "default-src 'none'; script-src 'unsafe-eval'", "Cache-Control": "no-cache",
           "X-Content-Type-Options": "nosniff"}


@router.get("/assistant/sandbox.js", include_in_schema=False)
async def assistant_sandbox() -> FileResponse:
    return FileResponse(VIEWS_DIR / "static" / "earth" / "agent-sandbox.js", media_type="text/javascript", headers=SANDBOX)


@router.post("/assistant/find", summary="Find exactly what a request names in the map's data, and keep the matches for follow-ups")
async def assistant_find(request: Request, plan: FindPlan) -> dict:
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
