"""Keyed features: tile proxies (keys stay on the server) and the imagery providers list."""

from collections import OrderedDict
from datetime import date as Date
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Path, Request, Response

from app.core.config import API_PREFIX
from app.services.feeds import premium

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
