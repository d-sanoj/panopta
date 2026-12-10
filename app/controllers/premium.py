"""Keyed features: tile proxies (keys stay on the server), the imagery providers list and the globe assistant."""

from collections import OrderedDict
from datetime import date as Date
from ipaddress import ip_address
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Path, Request, Response
from pydantic import BaseModel, Field

from app.core.config import API_PREFIX
from app.services import realtime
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


class AssistantRequest(BaseModel):
    text: str = Field(min_length=1, max_length=600)
    context: dict = Field(default_factory=dict)
    history: list[dict] = Field(default_factory=list, max_length=20)


@router.get("/assistant", summary="Which model answers the globe assistant, if any")
async def assistant_status() -> dict:
    provider = premium.assistant_provider()
    return {"provider": provider, "model": premium.OPENAI_MODEL if provider == "openai" else premium.GEMINI_MODEL if provider == "gemini" else None}


def local_browser(request):
    try:
        return request.url.hostname in {"127.0.0.1", "localhost", "::1"} and ip_address(request.client.host).is_loopback
    except (ValueError, AttributeError):
        return False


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


@router.post("/assistant", summary="Turn a text or voice request into globe actions (OpenAI or Gemini)")
async def assistant(request: Request, body: AssistantRequest) -> dict:
    if not premium.assistant_provider():
        raise HTTPException(404, "Add OPENAI_API_KEY or GEMINI_API_KEY to .env and restart to use the assistant.")
    layers = [{"id": layer.id, "name": layer.name} for layer in LAYERS.values() if layer.mode != "reference"]
    try:
        return await premium.assistant(request.app.state.feed_client, body.text, body.context, layers, body.history)
    except Exception as error:
        status = getattr(getattr(error, "response", None), "status_code", None)
        raise HTTPException(502, f"The assistant could not answer ({type(error).__name__}{f' {status}' if status else ''}).") from error
