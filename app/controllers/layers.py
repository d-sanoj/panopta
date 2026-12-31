import asyncio
import json
import re
from dataclasses import replace
from time import time
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, HTTPException, Path, Query, Request, Response
from starlette.concurrency import run_in_threadpool

from app.core.config import API_PREFIX
from app.models.layers import Feature, Layer, LayerSnapshot
from app.services import ais_replay, credits, overviews, positions, rasters
from app.services.selections import ResultSets
from app.services import address_text, addresses, aircraft_types, building_heights, building_tilesets, buildings, designed_landmarks, elevation, library, overture, geography, place_labels, places, street_tiles
from app.services import density, outlines
from app.services import recent_imagery as latest
from app.services import tracks
from app.services import briefing as flight_briefing
from app.services.grid_coordinates import CoordinateError
import os
from datetime import UTC, date, datetime

from app.models.workspace import DataQuery
from app.services import awareness, workspace
from app.services.feeds import drones, iss_telemetry, ndw, observations, open_space
from app.services.feeds import aviation, expanded, extra, ifs, optional, orbits, surface, tools, wind, world
from app.services.feeds.catalog import DATA_LOADERS, LAYERS, local_precision
from app.services.feeds.http import FeedError

router = APIRouter(prefix=API_PREFIX, tags=["Public data"])
Latitude = Annotated[float, Query(ge=-85, le=85)]
Longitude = Annotated[float, Query(ge=-180, le=180)]


@router.get("/layers", summary="List map layers and source terms")
async def list_layers() -> list[Layer]:
    return [*LAYERS.values(), *library.LAYERS.values()]


@router.get("/credits", summary="Credit every source, model and library with its terms")
async def list_credits() -> list[dict]:
    return credits.sections()


@router.get("/library", summary="Browse the bundled map library and provider terms")
async def list_library():
    return library.REGISTER


@router.get("/transit/sources", summary="List registered transit operators")
async def list_transit_sources():
    return surface.transit_catalog()


@router.get("/layers/{layer_id}/features", summary="Read a cached provider snapshot")
async def read_layer(request: Request, layer_id: str, lat: Annotated[float | None, Query(ge=-85, le=85)] = None, lon: Annotated[float | None, Query(ge=-180, le=180)] = None, day: date | None = None) -> LayerSnapshot:
    info = LAYERS.get(layer_id) or library.LAYERS.get(layer_id)
    loader = DATA_LOADERS.get(layer_id) or library.LOADERS.get(layer_id)
    if not info or not loader:
        raise HTTPException(404, "No feature feed for this layer.")
    if info.local and (lat is None or lon is None):
        raise HTTPException(422, "Latitude and longitude are required for this layer.")
    if info.local and info.bbox:
        west, south, east, north = info.bbox
        if not west <= lon <= east or not south <= lat <= north:
            return LayerSnapshot(features=[], fetched_at=datetime.now(UTC), note="The view is outside this source's coverage.")
    if info.local:
        precision = local_precision(layer_id, library=bool(info.library_family))
        location = (round(lat * precision) / precision, round(lon * precision) / precision)
    else:
        location = (None, None)
    client = request.app.state.feed_client
    started = time()
    try:
        if layer_id == "meteor-archive" and day is not None:
            snapshot = await client.snapshot((layer_id, day), 86400,
                lambda: open_space.meteor_archive(client, day=day))
        else:
            snapshot = await client.snapshot((layer_id, *location), info.refresh, lambda: loader(client, *location))
    except FeedError as error:
        STATUS[layer_id] = {"ok": False, "checked": started, "error": str(error), "ms": round((time() - started) * 1000)}
        raise HTTPException(502, str(error)) from error
    tracks.record(layer_id, snapshot.features)
    STATUS[layer_id] = {"ok": True, "checked": started, "count": len(snapshot.features), "stale": snapshot.stale,
                        "fetched_at": snapshot.fetched_at.isoformat(), "ms": round((time() - started) * 1000)}
    return snapshot


@router.get("/layers/{layer_id}/overview", summary="Where a layer has data, for the far view")
async def read_overview(request: Request, layer_id: str):
    """Named places to go to and the outline of the area, for a layer that draws nothing from far away."""
    info = _info(layer_id)
    if not info or info.mode == "reference":
        raise HTTPException(404, "No such layer.")
    return await overviews.overview(request.app.state.feed_client, info)


@router.get("/layers/{layer_id}/positions", summary="Every position in a layer, for its clusters from far away")
async def read_positions(request: Request, layer_id: str):
    """`at` holds latitude, longitude, latitude, longitude ... as whole numbers of 1/`scale` degree."""
    if layer_id not in positions.SOURCES:
        raise HTTPException(404, "This layer has no list of all its positions.")
    try:
        return Response(await positions.positions(request.app.state.feed_client, layer_id), media_type="application/json")
    except FeedError as error:
        raise HTTPException(502, str(error)) from error


def _info(layer_id):
    return LAYERS.get(layer_id) or library.LAYERS.get(layer_id)


def _results(request):
    """What recent queries matched, for questions about "those"."""
    state = request.app.state
    if not hasattr(state, "result_sets"):
        state.result_sets = ResultSets()
    return state.result_sets


@router.post("/layers/{layer_id}/query", summary="Filter, summarize and rank a cached layer")
async def query_layer(request: Request, layer_id: str, query: DataQuery):
    if query.day and layer_id != "meteor-archive":
        raise HTTPException(422, "This feed does not support archive days.")
    try:
        return await workspace.answer(request.app.state.feed_client, layer_id, query, info=_info, results=_results(request),
                                      read=lambda part, lat, lon: read_layer(request, part, lat, lon, query.day))
    except FeedError as error:
        raise HTTPException(502, str(error)) from error
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


def _sample_records(features, words, limit):
    if not words:
        return len(features), features[:limit]
    matches = []
    count = 0
    for feature in features:
        text = " ".join(str(value) for key, value in feature.properties.items()
                        if not key.startswith("_") and key != "url").casefold()
        if all(word in text for word in words):
            count += 1
            if len(matches) < limit:
                matches.append(feature)
    return count, matches


@router.get("/layers/{layer_id}/sample", summary="Read a small sample of a layer without sending the full snapshot")
async def sample_layer(request: Request, layer_id: str, lat: Latitude, lon: Longitude,
                       limit: Annotated[int, Query(ge=1, le=6)] = 3,
                       match: Annotated[str, Query(max_length=100)] = ""):
    snapshot = await read_layer(request, layer_id, lat, lon)
    words = match.casefold().split()
    features = snapshot.features
    if words and len(features) > 2000:
        matched, examples = await run_in_threadpool(_sample_records, features, words, limit)
    else:
        matched, examples = _sample_records(features, words, limit)
    rows = []
    for feature in examples:
        fields = {key: value[:160] if isinstance(value, str) else value
                  for key, value in feature.properties.items() if not key.startswith("_") and key != "url"}
        rows.append({"properties": dict(list(fields.items())[:18]),
                     "geometry": feature.geometry if feature.geometry.get("type") == "Point" else None})
    layer = LAYERS.get(layer_id) or library.LAYERS[layer_id]
    return {"count": matched, "count_before_filter": len(features), "rows": rows, "fetched_at": snapshot.fetched_at,
            "stale": snapshot.stale, "note": snapshot.note[:350], "coverage": layer.coverage, "sources": layer.sources[:3]}


# Last result per layer since the server started, for the provider status panel.
STATUS: dict[str, dict] = {}


@router.get("/status", summary="Last fetch result for each data layer since the server started")
async def provider_status():
    rows = []
    for layer_id, layer in {**LAYERS, **library.LAYERS}.items():
        if layer_id not in DATA_LOADERS and layer_id not in library.LOADERS:
            continue
        entry = STATUS.get(layer_id)
        state = "unused" if not entry else "stale" if entry.get("stale") else "ok" if entry["ok"] else "error"
        rows.append({"id": layer_id, "name": layer.name, "category": layer.category, "state": state,
                     "sources": [source.name for source in layer.sources], **(entry or {})})
    counts = {state: sum(row["state"] == state for row in rows) for state in ("ok", "stale", "error", "unused")}
    return {"layers": rows, "counts": counts}


@router.get("/aircraft/search", summary="Find aircraft anywhere by call sign, registration or ICAO address")
async def search_aircraft(request: Request, q: Annotated[str, Query(min_length=2, max_length=12)]) -> LayerSnapshot:
    client = request.app.state.feed_client
    key = q.strip().upper().replace(" ", "")
    try:
        features = await client.cached(("aircraft-search", key), 15, lambda: aviation.find_aircraft(client, key))
    except FeedError as error:
        raise HTTPException(422 if "Give a" in str(error) else 502, str(error)) from error
    return LayerSnapshot(features=features, fetched_at=datetime.now(UTC), note="Live positions from adsb.lol.")


@router.get("/vessels/{vessel_id}/track", summary="Recent positions of one ship, recorded from the AIS layers")
async def vessel_track(vessel_id: Annotated[str, Path(min_length=1, max_length=80)]):
    trail = tracks.track(vessel_id)
    if not trail:
        raise HTTPException(404, "No recorded positions for this ship yet. Open an AIS layer that covers it first.")
    return trail


@router.get("/aircraft/types", summary="Aircraft types by ICAO address (remembered, else asked of adsbdb within a budget)")
async def aircraft_types_route(request: Request, hex: Annotated[str, Query(min_length=6, max_length=400)]) -> dict:
    addresses = [part for part in hex.split(",") if part.strip()]
    if not addresses:
        raise HTTPException(422, "Give one or more 6-digit ICAO addresses, comma separated.")
    return await aircraft_types.lookup(request.app.state.feed_client, addresses)


@router.get("/aircraft/{address}", summary="Look up aircraft metadata and an available photo")
async def read_aircraft(request: Request, address: Annotated[str, Path(pattern=r"^[0-9a-fA-F]{6}$")]):
    client = request.app.state.feed_client
    address = address.lower()
    try:
        return await client.cached(("aircraft", address), 900, lambda: aviation.aircraft_details(client, address))
    except FeedError as error:
        raise HTTPException(502, str(error)) from error


@router.get("/aircraft/{address}/track", summary="The path an aircraft has flown so far (OpenSky)")
async def read_aircraft_track(request: Request, address: Annotated[str, Path(pattern=r"^[0-9a-fA-F]{6}$")]):
    client = request.app.state.feed_client
    address = address.lower()
    try:
        return await client.cached(("aircraft-track", address), 60, lambda: aviation.aircraft_track(client, address))
    except FeedError as error:
        raise HTTPException(502, str(error)) from error


@router.get("/satellites/rings", summary="The orbits of a whole satellite class as rings (constellation shape)")
async def satellite_rings(request: Request, layer: Annotated[str, Query(pattern=r"^sat-[a-z]+$")],
                          t: Annotated[float | None, Query(description="Unix time in seconds; default now")] = None):
    if layer not in orbits.CLASSES and layer != orbits.CLASSIFIED:
        raise HTTPException(404, "Unknown satellite class.")
    if t is not None and abs(t - time()) > orbits.MAX_SHIFT_DAYS * 86400:
        raise HTTPException(422, f"Orbits are only predicted within {orbits.MAX_SHIFT_DAYS} days of now.")
    minute = int((t if t is not None else time()) // 600) * 600  # rings change slowly: one set per 10 minutes
    when = datetime.fromtimestamp(minute, UTC)
    client = request.app.state.feed_client
    try:
        return await client.cached(("class-rings", layer, minute), 600, lambda: orbits.class_rings(client, layer, when))
    except FeedError as error:
        raise HTTPException(502, str(error)) from error


@router.get("/satellites/positions", summary="Every satellite of a layer at another time (the world clock)")
async def satellite_positions(
    request: Request,
    layer: Annotated[str, Query(pattern=r"^[a-z0-9-]{2,40}$")],
    t: Annotated[float, Query(description="Unix time in seconds")],
    ahead: Annotated[int, Query(ge=1, le=600)] = 60,
    ids: Annotated[str | None, Query(max_length=16000, pattern=r"^[0-9,]*$")] = None,
):
    """SGP4 positions at time `t` and `ahead` seconds later, for every satellite in a `sat-*` class layer, or
    for the NORAD `ids` given (the Satellites and ISS layers). Flat [lon, lat, alt_km] lists in `ids` order."""
    if layer not in orbits.CLASSES and not ids:
        raise HTTPException(422, "Give a satellite class layer or a list of NORAD ids.")
    norads = [int(part) for part in (ids or "").split(",") if part][:2000]
    if abs(t - time()) > orbits.MAX_SHIFT_DAYS * 86400:
        raise HTTPException(422, f"Satellite positions are only predicted within {orbits.MAX_SHIFT_DAYS} days of now.")
    when = datetime.fromtimestamp(round(t, 1), UTC)
    client = request.app.state.feed_client
    try:
        key = ("sat-positions", layer, round(t, 1), ahead, hash(tuple(norads)))
        return await client.cached(key, 30, lambda: orbits.positions_at(client, layer, when, ahead, norads))
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    except FeedError as error:
        raise HTTPException(502, str(error)) from error


@router.get("/awareness", summary="Military aircraft, vessels and installations within a radius of a point")
async def military_awareness(request: Request, lat: Annotated[float, Query(ge=-85, le=85)], lon: Annotated[float, Query(ge=-180, le=180)],
                             radius_km: Annotated[int, Query(ge=10, le=500)] = awareness.RADIUS_KM):
    return await awareness.context(request.app.state.feed_client, lat, lon, radius_km)


@router.get("/drone-airspace/check", summary="What limits a drone at a point in the US (FAA public data)")
async def drone_check(request: Request, lat: Annotated[float, Query(ge=-90, le=90)], lon: Annotated[float, Query(ge=-180, le=180)]):
    west, south, east, north = drones.US_BBOX
    if not (west <= lon <= east and south <= lat <= north):
        return {"lat": lat, "lon": lon, "verdict": "unknown", "rules": [], "unavailable": [],
                "note": "FAA drone airspace covers the United States and its territories only."}
    client = request.app.state.feed_client
    key = ("drone-check", round(lat, 4), round(lon, 4))
    try:
        result = await client.cached(key, 600, lambda: drones.check(client, lat, lon))
    except FeedError as error:
        raise HTTPException(502, str(error)) from error
    # Only a complete answer is kept: when an FAA service failed, the next check asks it again.
    if result.get("unavailable"):
        client.cache.pop(key, None)
    return result


@router.get("/iss/telemetry", summary="Live ISS telemetry (NASA ISSLive), unless the operator switches it off")
async def iss_telemetry_snapshot():
    """Joint angles and cabin readings, relayed from one shared feed session. On by default for personal use
    (NASA's feed publishes no terms of use); ISS_TELEMETRY_ENABLED=0 switches it off."""
    if not iss_telemetry.enabled():
        return {"configured": False}
    iss_telemetry.RELAY.demand()
    return iss_telemetry.RELAY.snapshot()


@router.get("/satellites/{norad}/orbit", summary="Ground track of one orbit from now (or from time t), with its imaging sensor")
async def satellite_orbit(request: Request, norad: Annotated[int, Path(ge=1, le=999999)],
                          t: Annotated[float | None, Query(description="Unix time in seconds; default now")] = None):
    if t is not None and abs(t - time()) > orbits.MAX_SHIFT_DAYS * 86400:
        raise HTTPException(422, f"Orbits are only predicted within {orbits.MAX_SHIFT_DAYS} days of now.")
    start = datetime.fromtimestamp(int(t // 60) * 60, UTC) if t is not None else None
    client = request.app.state.feed_client
    try:
        minute = int((t if t is not None else time()) // 60)
        return await client.cached(("orbit", norad, minute), 60, lambda: orbits.orbit_track(client, norad, start))
    except FeedError as error:
        raise HTTPException(502, str(error)) from error


@router.get("/satellites/{norad}/passes", summary="Next passes of a satellite over a location")
async def satellite_passes(request: Request, norad: Annotated[int, Path(ge=1, le=999999)], lat: Latitude, lon: Longitude):
    client = request.app.state.feed_client
    location = (round(lat, 2), round(lon, 2))
    try:
        return await client.cached(("passes", norad, *location, int(time() // 300)), 300,
                                   lambda: orbits.passes(client, norad, *location))
    except FeedError as error:
        raise HTTPException(502, str(error)) from error


@router.get("/flights/{call_sign}/route", summary="Origin and destination for a flight call sign")
async def flight_route(request: Request, call_sign: Annotated[str, Path(pattern=r"^[A-Za-z0-9]{2,8}$")]):
    client = request.app.state.feed_client
    route = await client.cached(("route", call_sign.upper()), 3600, lambda: world.flight_route(client, call_sign))
    if not route:
        raise HTTPException(404, "No published route for this call sign.")
    return route


@router.get("/wind-global", summary="Current 10 m wind on a global 1° grid")
async def wind_global(request: Request, model: Literal["gfs", "ifs"] = "gfs",
                      overlay: Literal["none", "speed", "temperature", "pressure"] = "none"):
    client = request.app.state.feed_client
    try:
        return await (ifs.global_wind(client, overlay) if model == "ifs" else wind.global_wind(client, overlay))
    except FeedError as error:
        raise HTTPException(502, str(error)) from error


@router.get("/routes/{profile}", summary="Walking, cycling or driving route with turn-by-turn steps")
async def route_with_steps(request: Request, profile: Literal["car", "foot", "bike"], start_lat: Latitude,
                           start_lon: Longitude, end_lat: Latitude, end_lon: Longitude):
    limit = tools.ROUTE_LIMITS_KM[profile]
    if surface.distance_km(start_lat, start_lon, end_lat, end_lon) > limit:
        raise HTTPException(422, f"Choose two points within {limit} km for this profile.")
    coordinates = tuple(round(value, 5) for value in (start_lat, start_lon, end_lat, end_lon))
    client = request.app.state.feed_client
    try:
        route = await client.cached(("route-profile", profile, *coordinates), 600,
                                    lambda: tools.route_profile(client, profile, *coordinates))
    except FeedError as error:
        raise HTTPException(502, str(error)) from error
    if not route:
        raise HTTPException(404, "No route found between these points.")
    return route


@router.get("/imagery/recent", summary="Recent low-cloud Sentinel-2 scenes covering a point")
async def recent_imagery(request: Request, lat: Latitude, lon: Longitude):
    client = request.app.state.feed_client
    try:
        return await client.cached(("imagery", round(lat, 2), round(lon, 2), int(time() // 3600)), 3600,
                                   lambda: tools.recent_imagery(client, round(lat, 2), round(lon, 2)))
    except FeedError as error:
        raise HTTPException(502, str(error)) from error


@router.get("/imagery/latest", summary="Recent satellite images of an area: Sentinel-2 (10 m), NASA HLS (30 m), VIIRS (250 m)")
async def latest_imagery(request: Request, bbox: Annotated[str, Query(pattern=r"^-?[\d.]+,-?[\d.]+,-?[\d.]+,-?[\d.]+$")],
                         days: Annotated[int, Query(ge=3, le=90)] = 30):
    west, south, east, north = (float(value) for value in bbox.split(","))
    if not (-180 <= west < east <= 180 and -85.06 <= south < north <= 85.06):
        raise HTTPException(422, "bbox must be west,south,east,north with west < east and south < north.")
    if east - west > 20 or north - south > 20:
        raise HTTPException(422, "The area is too large: zoom in to under about 2,000 km.")
    box = [round(west, 3), round(south, 3), round(east, 3), round(north, 3)]
    client = request.app.state.feed_client
    try:
        return await client.cached(("latest-imagery", *box, days), 1800, lambda: latest.search(client, box, days))
    except FeedError as error:
        raise HTTPException(502, str(error)) from error


@router.get("/imagery/s2/{ids}/{z}/{x}/{y}.png", include_in_schema=False)
async def sentinel2_tile(ids: Annotated[str, Path(pattern=r"^S2[A-D]_[0-9A-Z_]+(,S2[A-D]_[0-9A-Z_]+){0,5}$")],
                         z: Annotated[int, Path(ge=6, le=16)], x: Annotated[int, Path(ge=0)], y: Annotated[int, Path(ge=0)]):
    """A map tile cut from the scenes' true-colour COGs; transparent outside them."""
    if x >= 2**z or y >= 2**z:
        raise HTTPException(422, "Tile is outside the grid.")
    try:
        body = await latest.s2_tile(tuple(ids.split(",")), z, x, y)
    except KeyError as error:
        raise HTTPException(404, "Unknown scene.") from error
    except Exception as error:
        raise HTTPException(502, "The Sentinel-2 scene could not be read.") from error
    if not body:
        return Response(status_code=204, headers={"Cache-Control": "public, max-age=86400"})
    return Response(body, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


# TomTom's free tier is a daily request quota. Count tiles fetched from TomTom (cache hits are free)
# and stop at TOMTOM_DAILY_TILES (default 20,000) so a busy session cannot run past the quota.
TOMTOM_DAILY_TILES = int(os.environ.get("TOMTOM_DAILY_TILES", "20000") or 20000)
_tomtom_budget = {"day": None, "used": 0}


def _tomtom_spend(read):
    async def counted():
        today = datetime.now(UTC).date()
        if _tomtom_budget["day"] != today:
            _tomtom_budget.update(day=today, used=0)
        if _tomtom_budget["used"] >= TOMTOM_DAILY_TILES:
            raise HTTPException(429, f"Today's TomTom tile budget ({TOMTOM_DAILY_TILES:,}) is used up; it resets at 00:00 UTC.")
        _tomtom_budget["used"] += 1
        return await read()
    return counted


@router.get("/tiles/tomtom-flow/{z}/{x}/{y}.png", include_in_schema=False)
async def tomtom_flow_tile(request: Request, z: Annotated[int, Path(ge=0, le=22)], x: Annotated[int, Path(ge=0)],
                           y: Annotated[int, Path(ge=0)]):
    if not optional.TOMTOM_KEY:
        raise HTTPException(404, "TomTom traffic is not configured.")
    if x >= 2**z or y >= 2**z:
        raise HTTPException(422, "Tile is outside the grid.")
    client = request.app.state.feed_client
    url = f"https://api.tomtom.com/traffic/map/4/tile/flow/relative0/{z}/{x}/{y}.png"
    try:
        body = await client.cached(("tomtom", z, x, y, int(time() // 120)), 120,
                                   _tomtom_spend(lambda: client.read(url, {"key": optional.TOMTOM_KEY, "tileSize": 256}, max_bytes=2_000_000)))
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(502, "TomTom did not return a tile.") from error
    return Response(bytes(body), media_type="image/png", headers={"Cache-Control": "public, max-age=120"})


@router.get("/tiles/tomtom-flow/{z}/{x}/{y}.pbf", include_in_schema=False)
async def tomtom_flow_vector(request: Request, z: Annotated[int, Path(ge=0, le=22)], x: Annotated[int, Path(ge=0)],
                             y: Annotated[int, Path(ge=0)]):
    """Vector flow tiles: every road segment with its relative speed (traffic_level, 0 = stopped, 1 = free flow).
    The traffic simulator reads these to set each simulated vehicle's speed."""
    if not optional.TOMTOM_KEY:
        raise HTTPException(404, "TomTom traffic is not configured.")
    if x >= 2**z or y >= 2**z:
        raise HTTPException(422, "Tile is outside the grid.")
    client = request.app.state.feed_client
    url = f"https://api.tomtom.com/traffic/map/4/tile/flow/relative0/{z}/{x}/{y}.pbf"
    try:
        body = await client.cached(("tomtom-vector", z, x, y, int(time() // 120)), 120,
                                   _tomtom_spend(lambda: client.read(url, {"key": optional.TOMTOM_KEY, "tags": "[road_type,traffic_level,road_closure]"}, max_bytes=4_000_000)))
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(502, "TomTom did not return a tile.") from error
    return Response(bytes(body), media_type="application/x-protobuf", headers={"Cache-Control": "public, max-age=120"})


@router.get("/buildings/overture/14/{x}/{y}", summary="Overture Maps building footprints (OSM, Microsoft, Google) in one z14 vector tile",
            responses={200: {"content": {"application/x-protobuf": {}}}, 204: {"description": "No buildings in this tile"}})
async def read_overture_buildings(
    request: Request,
    x: Annotated[int, Path(ge=0, lt=2**14)],
    y: Annotated[int, Path(ge=0, lt=2**14)],
    render: bool = False,
) -> Response:
    try:
        loader = overture.render_tile if render else overture.tile
        body = await loader(request.app.state.feed_client, x, y)
    except FeedError as error:
        raise HTTPException(503, str(error) or "Overture's building tiles are unavailable.") from error
    # Header values must be ASCII: a raw "©" is an invalid byte to strict clients (and broke the test client).
    headers = {"Cache-Control": "public, max-age=604800", "X-Attribution": overture.ATTRIBUTION.replace("©", "(c)")}
    if not body:
        return Response(status_code=204, headers=headers)
    # The tile stays gzip-compressed end to end; the browser inflates it.
    return Response(body, media_type="application/x-protobuf", headers={**headers, "Content-Encoding": "gzip"})


@router.get("/streets/{build}/{z}/{x}/{y}.pbf", summary="One OpenFreeMap street tile by way of this server, for when the direct download stalls",
            responses={200: {"content": {"application/x-protobuf": {}}}, 204: {"description": "Nothing is mapped in this tile"}})
async def read_street_tile(
    request: Request,
    build: Annotated[str, Path(pattern=r"^\d{8}_\d{6}_[a-z]{2,8}$", description="OpenFreeMap's name for a build of the map")],
    z: Annotated[int, Path(ge=0, le=14)],
    x: Annotated[int, Path(ge=0)],
    y: Annotated[int, Path(ge=0)],
) -> Response:
    if x >= 2 ** z or y >= 2 ** z:
        raise HTTPException(422, "That tile is outside the map at this zoom.")
    try:
        body = await street_tiles.tile(request.app.state.feed_client, build, z, x, y)
    except FeedError as error:
        raise HTTPException(503, str(error) or "The street map is unavailable right now.") from error
    headers = {"Cache-Control": "public, max-age=2592000"}
    if not body:
        return Response(status_code=204, headers=headers)
    return Response(body, media_type="application/x-protobuf", headers=headers)


@router.get("/traffic/ndw", summary="Live road speeds measured by NDW sensors in the Netherlands, inside a box",
            responses={200: {"content": {"application/json": {"example": {"sensors": [[4.901155, 52.379673, 300, 87.5, 2400]]}}}}})
async def read_ndw_speeds(
    request: Request,
    west: Annotated[float, Query(ge=-180, le=180)], south: Annotated[float, Query(ge=-90, le=90)],
    east: Annotated[float, Query(ge=-180, le=180)], north: Annotated[float, Query(ge=-90, le=90)],
) -> dict:
    """`sensors`: [lon, lat, travel bearing (degrees, or null), km/h averaged over lanes, vehicles an hour]
    for every sensor in the box that measured traffic in the last minute. Empty outside the Netherlands."""
    if west >= east or south >= north or east - west > 5 or north - south > 5:
        raise HTTPException(422, "Give a box at most 5 degrees across, west < east and south < north.")
    if east < 3 or west > 8 or north < 50 or south > 54:
        return {"sensors": [], "attribution": ndw.ATTRIBUTION}
    try:
        rows = await ndw.speeds(request.app.state.feed_client)
    except FeedError as error:
        raise HTTPException(503, str(error) or "NDW speeds are unavailable right now.") from error
    return {"sensors": [list(row[:5]) for row in ndw.within(rows, west, south, east, north)], "attribution": ndw.ATTRIBUTION}


@router.get("/buildings/heights/14/{x}/{y}", summary="Estimated building heights (Google Open Buildings 2.5D) for one z14 tile",
            responses={200: {"content": {"application/octet-stream": {}}}, 204: {"description": "The dataset does not cover this tile"}})
async def read_building_heights(
    request: Request,
    x: Annotated[int, Path(ge=0, lt=2**14)],
    y: Annotated[int, Path(ge=0, lt=2**14)],
) -> Response:
    """256 x 256 little-endian uint16 heights in decimetres, rows north to south over the Web Mercator tile,
    gzip-compressed (the browser inflates it). Covers Africa, South and Southeast Asia and Latin America."""
    try:
        body = await building_heights.heights(request.app.state.feed_client, x, y)
    except FeedError as error:
        raise HTTPException(503, str(error) or "Open Buildings heights are unavailable right now.") from error
    headers = {"Cache-Control": "public, max-age=2592000", "X-Attribution": building_heights.ATTRIBUTION}
    if not body:
        return Response(status_code=204, headers=headers)
    return Response(body, media_type="application/octet-stream", headers={**headers, "Content-Encoding": "gzip"})


@router.get("/buildings/plateau/tileset.json", summary="Japan's PLATEAU buildings as one 3D Tiles tileset (textured LOD2 where published, else LOD1)")
async def read_plateau_tileset(request: Request) -> Response:
    try:
        body = await building_tilesets.plateau(request.app.state.feed_client)
    except FeedError as error:
        raise HTTPException(503, str(error) or "PLATEAU's building catalog is unavailable right now.") from error
    return Response(body, media_type="application/json", headers={"Cache-Control": "public, max-age=21600"})


@router.get("/terrain/lidar/{z}/{x}/{y}.png", summary="Lidar terrain (~1 m) for the United States and New Zealand as a Terrarium PNG",
            responses={200: {"content": {"image/png": {}}}, 204: {"description": "No lidar source covers this tile"}})
async def read_lidar_terrain(
    request: Request,
    z: Annotated[int, Path(ge=elevation.MIN_ZOOM, le=elevation.MAX_ZOOM)],
    x: Annotated[int, Path(ge=0)],
    y: Annotated[int, Path(ge=0)],
) -> Response:
    """Heights encoded as h = R*256 + G + B/256 - 32768, from USGS 3DEP (public domain) or LINZ's 1 m DEM
    (CC BY 4.0). Outside both, 204: use the global Terrain Tiles."""
    if x >= 2 ** z or y >= 2 ** z:
        raise HTTPException(422, "That tile is outside the map at this zoom.")
    try:
        body = await elevation.tile(request.app.state.feed_client, z, x, y)
    except FeedError as error:
        raise HTTPException(503, str(error) or "The lidar terrain source is unavailable right now.") from error
    if not body:
        return Response(status_code=204)
    return Response(body, media_type="image/png", headers={"Cache-Control": "public, max-age=2592000"})


@router.get("/labels/{z}/{x}/{y}", summary="Place names (countries to neighbourhoods) in one map tile, for sharp text labels",
            responses={200: {"content": {"application/json": {"example": [[-0.1277, 51.507, "London", "locality", 99]]}}}})
async def read_place_labels(
    request: Request,
    z: Annotated[int, Path(ge=0, le=place_labels.MAX_ZOOM)],
    x: Annotated[int, Path(ge=0)],
    y: Annotated[int, Path(ge=0)],
    lang: Annotated[str, Query(pattern=r"^[a-z]{2,3}(-[A-Za-z]{2,4})?$", description="Name language, e.g. en, fr, pt-BR")] = "en",
) -> Response:
    """[lon, lat, name, kind, prominence] for each place Overture Maps labels at this zoom, most prominent first,
    named in `lang` where Overture has the place's common name in it (Germany, not Deutschland)."""
    if x >= 2 ** z or y >= 2 ** z:
        raise HTTPException(422, "That tile is outside the map at this zoom.")
    try:
        body = await place_labels.tile(request.app.state.feed_client, z, x, y, lang)
    except FeedError as error:
        raise HTTPException(503, str(error) or "Place names are unavailable right now.") from error
    headers = {"Cache-Control": "public, max-age=604800", "X-Attribution": place_labels.ATTRIBUTION.replace("©", "(c)"),
               "Content-Encoding": "gzip"}
    return Response(body, media_type="application/json", headers=headers)


@router.get("/buildings/designed/14/{x}/{y}", summary="Designed Landmarks near one z14 tile")
async def designed_landmark_index(
    x: Annotated[int, Path(ge=0, lt=2**14)],
    y: Annotated[int, Path(ge=0, lt=2**14)],
    reach: Annotated[int, Query(ge=0, le=2)] = 1,
) -> Response:
    rows = await run_in_threadpool(designed_landmarks.nearby, x, y, reach)
    return Response(json.dumps(rows, separators=(",", ":")), media_type="application/json",
                    headers={"Cache-Control": "public, max-age=3600"})


@router.get("/buildings/designed/8/{x}/{y}", summary="Designed Landmarks around one z8 tile, for views from the air")
async def designed_landmark_region(
    x: Annotated[int, Path(ge=0, lt=2**8)],
    y: Annotated[int, Path(ge=0, lt=2**8)],
) -> Response:
    rows = await run_in_threadpool(designed_landmarks.around, x, y)
    return Response(json.dumps(rows, separators=(",", ":")), media_type="application/json",
                    headers={"Cache-Control": "public, max-age=3600"})


@router.get("/buildings/designed/model/{landmark_id}/{digest}/{tier}.glb", summary="Download one designed landmark model")
async def designed_landmark_model(
    request: Request, landmark_id: str, digest: str, tier: Literal["low", "detail"],
) -> Response:
    try:
        result = await designed_landmarks.model(request.app.state.feed_client, landmark_id, digest, tier)
    except FeedError as error:
        raise HTTPException(502, "The landmark model is temporarily unavailable.") from error
    if result is None:
        raise HTTPException(404, "This model is not in the landmark catalog.")
    body, lighting = result
    return Response(body, media_type="model/gltf-binary", headers={
        "Cache-Control": "public, max-age=86400", "X-Landmark-Lighting": lighting,
    })


@router.get("/buildings/landmarks/14/{x}/{y}", summary="OpenStreetMap buildings with roof shapes and colours in one z14 tile")
async def read_landmarks(
    request: Request,
    x: Annotated[int, Path(ge=0, lt=2**14)],
    y: Annotated[int, Path(ge=0, lt=2**14)],
) -> Response:
    try:
        result = await buildings.landmarks(request.app.state.feed_client, x, y)
    except FeedError as error:
        raise HTTPException(503, "OpenStreetMap's public query servers are busy. Try again in a few minutes.") from error
    body = json.dumps(result, separators=(",", ":"))
    return Response(body, media_type="application/json", headers={"Cache-Control": "public, max-age=86400"})


@router.get("/osm-places", summary="Find OpenStreetMap places of a kind around a point")
async def find_osm_places(request: Request, q: Annotated[str, Query(min_length=3, max_length=60)], lat: Latitude, lon: Longitude) -> LayerSnapshot:
    kind = world.place_kind(q)
    if not kind:
        raise HTTPException(422, f"Try one of: {', '.join(sorted(world.PLACE_TAGS))}.")
    client = request.app.state.feed_client
    location = (round(lat, 2), round(lon, 2))
    try:
        return await client.snapshot(("osm-places", kind, *location), 3600, lambda: world.osm_places(client, kind, *location))
    except FeedError as error:
        raise HTTPException(502, "OpenStreetMap's public query servers are busy. Try again in a minute.") from error


@router.get("/places/reverse", summary="Find mapped addresses and streets near a point")
async def reverse_addresses(request: Request, response: Response, lat: Latitude, lon: Longitude,
                            source: Literal["all", "photon", "overture"] = "all") -> list[Feature]:
    try:
        matches = await places.reverse_addresses(request.app.state.feed_client, lat, lon, source)
    except FeedError as error:
        raise HTTPException(502, "Address lookup is temporarily unavailable.") from error
    if source != "all":
        response.headers["Cache-Control"] = "private, max-age=900" if matches else "private, max-age=60"
    return matches


@router.get("/places", summary="Search public place names")
async def search_places(request: Request, q: Annotated[str, Query(min_length=2, max_length=100)],
                        near: Annotated[str | None, Query(description="lat,lon: rank matches by distance from here "
                                                          "(many places share a name)")] = None,
                        suggest: bool = False,
                        bundled: Annotated[bool, Query(description="Only the index that ships with the app: instant, and asks no one")] = False) -> list[Feature]:
    q = q.strip()
    if len(q) < 2:
        raise HTTPException(422, "Enter at least two characters.")
    point_near = places.parse_coordinates(near) if near else None
    try:
        local = await run_in_threadpool(places.local_places, q, near=point_near)
    except CoordinateError as error:
        raise HTTPException(422, str(error)) from error
    address = address_text.read(q)
    if bundled or local and (local[0].properties.get("Kind") == "coordinates" or not (address and address.first)):
        return local
    client = request.app.state.feed_client
    # The geocoders are pulled toward the view, so the answer depends on it. A tenth of a degree (about
    # 10 km) is fine enough for that pull and keeps panning around one city on the same cached answer.
    bias = (round(point_near[0], 1), round(point_near[1], 1)) if point_near else None
    try:
        snapshot = await client.snapshot(("place-v5", q.casefold(), suggest, bias), 300 if suggest else 3600,
            lambda: remote_place_results(client, q, suggest=suggest, near=bias))
    except FeedError as error:
        raise HTTPException(404 if "No place" in str(error) else 502, str(error)) from error
    features = list(snapshot.features)
    # A town written after the street decides more than the view does.
    if point_near and not (address and address.place and not address.first):
        lat, lon = point_near
        def away(feature):
            geometry = feature.geometry or {}
            if geometry.get("type") != "Point":
                return 1e9
            x, y = geometry["coordinates"][:2]
            return surface.distance_km(lat, lon, y, x)
        features.sort(key=lambda feature: (bool(address) and not feature.properties.get("Locality verified"), away(feature)))
    return features


@router.get("/regions", summary="Outline of a named region (country, state, county, city, park, airport)")
async def region_outline(request: Request, q: Annotated[str, Query(min_length=2, max_length=100)]) -> dict:
    """Used to scope a request to one place ("wildfires in California")."""
    try:
        return await geography.region(request.app.state.feed_client, q)
    except FeedError as error:
        raise HTTPException(404, str(error)) from error
    except (httpx.HTTPError, ValueError, KeyError) as error:
        raise HTTPException(502, "The region lookup (OpenStreetMap Nominatim) did not answer.") from error


@router.get("/outline", summary="The true shape of one thing on the map (an airport, a dam, a building, a city, a country)")
async def site_outline(
    request: Request, response: Response, lat: Latitude, lon: Longitude,
    kind: Annotated[str, Query(description=f"One of: {', '.join(outlines.KINDS)}")],
    name: Annotated[str, Query(max_length=200, description="Its name, to tell it from its neighbours")] = "",
    what: Annotated[str, Query(max_length=40, description="For a place: its kind, such as city")] = "",
) -> dict:
    """`geometry` is null when no shape of it is mapped. `view` is the box that frames it."""
    if kind not in outlines.KINDS:
        raise HTTPException(422, f"Try one of: {', '.join(outlines.KINDS)}.")
    try:
        found = await outlines.outline(request.app.state.feed_client, kind, lat, lon, name, what)
    except FeedError as error:
        raise HTTPException(503, str(error)) from error
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as error:
        raise HTTPException(502, "OpenStreetMap did not answer with an outline.") from error
    response.headers["Cache-Control"] = "public, max-age=86400"
    return found


@router.get("/density/{layer}", summary="What a density map shows at one spot (ships, people, land cover)")
async def density_at(request: Request, layer: str, lat: Latitude, lon: Longitude) -> dict:
    """The number behind the colour of one cell. `properties` is null where the map is empty."""
    if layer not in density.READERS:
        raise HTTPException(404, f"Try one of: {', '.join(density.READERS)}.")
    try:
        return await density.read(request.app.state.feed_client, layer, lat, lon)
    except FeedError as error:
        raise HTTPException(503, str(error)) from error
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as error:
        raise HTTPException(502, "The map's source did not answer for this spot.") from error


async def remote_place_results(client, q, *, suggest=False, near=None):
    remote, note = await remote_places(client, q, suggest=suggest, near=near)
    if not remote:
        raise FeedError(note or f"No place called {q} was found.")
    return remote, "Photon, OpenStreetMap Nominatim, the US Census geocoder or Overture Maps addresses."


def nominatim_viewbox(lat, lon, reach=0.3):
    """A box about 30 km around the view. With bounded=0 Nominatim ranks matches in it first and still
    finds ones outside it."""
    return ",".join(f"{value:g}" for value in (max(-180, lon - reach), min(90, lat + reach),
                                                 min(180, lon + reach), max(-90, lat - reach)))


async def nominatim_places(client, q, near=None, *, local=False):
    params = {"q": q, "format": "jsonv2", "limit": 6, "addressdetails": 1}
    if address_text.latin(q) and not local:
        params["accept-language"] = "en"  # words in another script are answered, and compared, in that script
    if near:
        params.update(viewbox=nominatim_viewbox(*near), bounded=0)
    rows = json.loads(await client.nominatim_search(params, max_bytes=2_000_000))
    features = []
    for row in rows:
        try:
            lon, lat = float(row["lon"]), float(row["lat"])
        except (KeyError, TypeError, ValueError):
            continue
        display = row.get("display_name", q).split(",")
        name = row.get("name") or display[0]
        address = row.get("address") or {}
        number, street = address.get("house_number"), address.get("road")
        if street and not number:
            # "221B Baker Street" is mapped as a name on Baker Street, without a number of its own.
            called = address_text.read(name)
            found = called and address_text.fit(street, called)
            if found and found.grade == 2 and not found.left:
                number = called.number.upper()
        rest = ", ".join(part.strip() for part in display[1:4])
        if number and street:
            name = f"{number} {street}"
            locality = address.get("city") or address.get("town") or address.get("village")
            rest = ", ".join(filter(None, (locality, address.get("state"), address.get("postcode"), address.get("country"))))
        area = ", ".join(dict.fromkeys(str(address[key]) for key in AREAS if address.get(key)))
        features.append(surface.point(lon, lat, name, rest or row.get("type", "Place"),
            Kind=row.get("addresstype") or row.get("type") or "place", Zoom=17 if number and street else 15,
            Source="OpenStreetMap (Nominatim)", Pin=addresses.EXACT if number and street else None, Area=area or None,
            **{"House number": number, "Street": street, "Country code": str(address.get("country_code") or "").upper() or None}))
    return surface.collect(features)


# The parts of an answer that name the town and its districts, not the province or the country.
AREAS = ("neighbourhood", "quarter", "suburb", "borough", "city_district", "village", "town", "municipality", "city", "county")

# When only an estimated pin (the Census block range) has been confirmed, the providers that place
# buildings exactly get this much longer to answer before the estimate is used.
EXACT_GRACE = 0.6
# Once one service has answered an address, the others get this much longer before the address tiles are read.
OTHERS_GRACE = 2.5
PLACES_DOWN = "The place search services did not answer. Try again in a moment."


async def remote_places(client, q, *, suggest=False, near=None):
    """Ask the geocoders at once and answer with the first one that confirms the place. An address must match house
    number, street and locality; an exact building beats a point estimated along the block."""
    address = address_text.read(q)
    query = address.query if address else " ".join(q.split())
    providers = [(surface.place_search, 7)]
    if not suggest:
        providers.append((nominatim_places, 7))
        if address and address.first and addresses.us_address(query, near):
            providers.append((addresses.census_places, 5))
    pending = {asyncio.create_task(asyncio.wait_for(provider(client, query, near), cap)) for provider, cap in providers}
    asked = len(pending)
    loop = asyncio.get_running_loop()
    failures = 0
    candidates, judged = [], []
    estimated, deadline = None, None
    try:
        while pending:
            wait = None if deadline is None else max(0, deadline - loop.time())
            done, pending = await asyncio.wait(pending, timeout=wait, return_when=asyncio.FIRST_COMPLETED)
            if not done:
                break
            for finished in done:
                try:
                    features = finished.result()
                except (FeedError, TimeoutError, httpx.HTTPError, ValueError, KeyError, TypeError):
                    failures += 1
                    continue
                if not address:
                    if features:
                        return features, None
                    continue
                candidates.extend(features)
                answers = [(f, *addresses.judge(f, address)) for f in features]
                answers = [row for row in answers if row[1]]
                verified = [f for f in addresses.settle(answers, address) if f.properties["Locality verified"]]
                exact = [f for f in verified if f.properties.get("Pin") != addresses.ESTIMATED]
                if exact:
                    return exact, None
                if verified and estimated is None:
                    estimated, deadline = verified, loop.time() + EXACT_GRACE
                elif deadline is None:
                    deadline = loop.time() + OTHERS_GRACE
                judged.extend(answers)
    finally:
        for task in pending:
            task.cancel()
    if estimated:
        return estimated, None
    if not address:
        return [], PLACES_DOWN if failures == asked else None
    choices = addresses.settle(judged, address)
    # A name that only looked like an address ("Studio 54") is itself.
    named = [f for f in candidates if not f.properties.get("House number")
             and address.number in address_text.words(f.properties.get("title", ""))]
    streets = [f for f in candidates if addresses.on_street(f, address)]
    # A choice made only because no city was written stays one: the tiles cannot know which city either.
    if not suggest and not named and failures < asked and (not choices or address.place):
        houses, streets = await mapped_houses(client, address, candidates, choices, near)
        verified = [f for f in houses if f.properties["Locality verified"]]
        if verified:
            return verified, None
        choices = choices or houses
    if choices:
        return choices, None
    if address.first and not (streets and addresses.country_of(streets[0]) == "JP"):
        return [], PLACES_DOWN if failures == asked else None
    # The street without its number, said to be so.
    if not named:
        for feature in streets:
            feature.properties["missing_number"] = address.number
    return named or streets or candidates, PLACES_DOWN if failures == asked else None


async def street_pieces(client, address, candidates, near):
    """The pieces of an address's street that are in its town: from the first answers, else by asking for the street alone."""
    def here(rows):
        return [f for f in rows if addresses.on_street(f, address) and addresses.in_town(f, address)]

    async def ask(provider, query):
        try:
            return await asyncio.wait_for(provider(client, query, near), 5)
        except (FeedError, TimeoutError, httpx.HTTPError, ValueError, KeyError, TypeError):
            return []

    pieces = here(candidates)
    # Nominatim matches every word, so a street it finds is in the town that was written, in whatever language.
    if addresses.sure_pieces(pieces, address):
        return pieces
    for query in filter(None, (address.street_query, address.bare_query)):
        answers = await asyncio.gather(ask(nominatim_places, query), ask(surface.place_search, query))
        found = here([f for rows in answers for f in rows])
        if found:
            return found + pieces
    # An answer may not say its town at all; the houses along it are compared with the written one anyway.
    return pieces or [f for f in candidates if addresses.on_street(f, address)]


async def mapped_houses(client, address, candidates, choices, near):
    """(houses, pieces of the street) for a number the geocoders did not confirm: the choices that lie on the street
    in the right town, and what the open address tiles hold along it."""
    japanese = re.fullmatch(r"\d+-\d+(?:-\d+)?", address.number) and not address.blocks
    streets = await street_pieces(client, address, candidates, near)
    sure = addresses.sure_pieces(streets, address)
    confirmed = [f for f in choices if addresses.beside(f, sure)
                 and addresses.judge(f, address, trusted=addresses.HERE)[0] and f.properties["Locality verified"]]
    if confirmed:
        return confirmed, streets
    if japanese and streets and addresses.country_of(streets[0]) == "JP":
        # "1-7-1 Nagatacho": the tiles have the town in Japanese only.
        try:
            local = await asyncio.wait_for(nominatim_places(client, address.street_query, near, local=True), 5)
        except (FeedError, TimeoutError, httpx.HTTPError, ValueError, KeyError, TypeError):
            local = []
        if local:
            town = str(local[0].properties.get("title", ""))
            place, address = address.place, replace(address, street=town, place=(), blocks=address_text.town_blocks(town, address.number.split("-")))
            houses = await addresses.tile_houses(client, local[:1], address)
            for house in houses:
                house.properties["Locality verified"] = True  # the town was found with the whole address
                house.properties["subtitle"] = ", ".join([*place, "Japan"])
            return houses, streets
    return (await addresses.tile_houses(client, streets, address) if streets else []), streets


@router.get("/directions", summary="Get driving directions between two points")
async def directions(request: Request, start_lat: Latitude, start_lon: Longitude,
                     end_lat: Latitude, end_lon: Longitude) -> LayerSnapshot:
    if surface.distance_km(start_lat, start_lon, end_lat, end_lon) > 600:
        raise HTTPException(422, "Route endpoints must be within 600 km.")
    coordinates = tuple(round(value, 5) for value in (start_lat, start_lon, end_lat, end_lon))
    client = request.app.state.feed_client
    try:
        return await client.snapshot(("directions", *coordinates), 600, lambda: expanded.street_route(client, *coordinates))
    except FeedError as error:
        raise HTTPException(502, str(error)) from error


@router.get("/cameras/txdot/{district}", include_in_schema=False)
async def txdot_snapshot(request: Request, district: Annotated[str, Path(pattern="^[A-Z]{3}$")],
                         id: Annotated[str, Query(min_length=2, max_length=120)]):
    """TxDOT publishes snapshots as base64 inside JSON; serve them as plain images."""
    client = request.app.state.feed_client
    try:
        body = await client.cached(("txdot", district, id), 60, lambda: extra.txdot_snapshot(client, district, id))
    except FeedError as error:
        raise HTTPException(404, str(error)) from error
    except Exception as error:
        raise HTTPException(502, "TxDOT did not return a snapshot.") from error
    return Response(body, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=60"})


@router.post("/ships/replay", summary="Vessel tracks from a NOAA AccessAIS extract (CSV, GeoParquet or a zip of either)")
async def read_ship_replay(request: Request) -> dict:
    """Send the file as the request body. Returns each vessel's track, one fix every 30 s, for the globe's
    replay player. Nothing is stored."""
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > ais_replay.MAX_BYTES:
            raise HTTPException(413, "The file is larger than 300 MB; request a smaller area or time range from AccessAIS.")
    try:
        return await run_in_threadpool(ais_replay.tracks, bytes(body), request.headers.get("x-file-name", ""))
    except FeedError as error:
        raise HTTPException(422, str(error)) from error


@router.get("/tiles/worldpop/{z}/{x}/{y}.png", include_in_schema=False)
async def worldpop_tile(request: Request, z: Annotated[int, Path(ge=0, le=14)], x: Annotated[int, Path(ge=0)],
                        y: Annotated[int, Path(ge=0)], year: Annotated[int, Query(ge=2000, le=2020)] = 2020):
    """WorldPop people per 100 m cell, proxied because its map server sends no CORS header."""
    if x >= 2**z or y >= 2**z:
        raise HTTPException(422, "Tile is outside the grid.")
    try:
        body = await rasters.worldpop_tile(request.app.state.feed_client, z, x, y, year)
    except FeedError as error:
        raise HTTPException(503, str(error)) from error
    except Exception as error:
        raise HTTPException(502, "WorldPop did not return a tile.") from error
    return Response(body, media_type="image/png", headers={"Cache-Control": "public, max-age=604800"})


@router.get("/tiles/worldcover/{z}/{x}/{y}.png", include_in_schema=False)
async def worldcover_tile(z: Annotated[int, Path(ge=0, le=18)], x: Annotated[int, Path(ge=0)], y: Annotated[int, Path(ge=0)]):
    """ESA WorldCover 2021 land cover, rendered from its Cloud-Optimised GeoTIFFs on AWS."""
    if x >= 2**z or y >= 2**z:
        raise HTTPException(422, "Tile is outside the grid.")
    try:
        body = await rasters.worldcover_tile(z, x, y)
    except FeedError as error:
        raise HTTPException(503, str(error)) from error
    return Response(body or rasters.BLANK_PNG, media_type="image/png", headers={"Cache-Control": "public, max-age=2592000"})


@router.get("/tiles/shipping/{z}/{x}/{y}.png", include_in_schema=False)
async def shipping_tile(z: Annotated[int, Path(ge=0, le=12)], x: Annotated[int, Path(ge=0)], y: Annotated[int, Path(ge=0)]):
    """World shipping traffic density, rendered from the raster the data refresh builds."""
    if x >= 2**z or y >= 2**z:
        raise HTTPException(422, "Tile is outside the grid.")
    try:
        body = await rasters.shipping_tile(z, x, y)
    except FeedError as error:
        raise HTTPException(503, str(error)) from error
    return Response(body or rasters.BLANK_PNG, media_type="image/png", headers={"Cache-Control": "public, max-age=604800"})


@router.get("/population", summary="People living within a few radii of a point (WorldPop, 100 m grid)")
async def read_population(
    request: Request,
    lat: Annotated[float, Query(ge=-90, le=90)],
    lon: Annotated[float, Query(ge=-180, le=180)],
    radius_km: Annotated[list[float] | None, Query(description="Up to five radii, 0.1-100 km")] = None,
    year: Annotated[int, Query(ge=2000, le=2020)] = 2020,
) -> dict:
    """Cumulative head counts per radius from WorldPop's constrained 100 m grid, the people in the 100 m cell
    under the point, and the ESA WorldCover land-cover class there."""
    radii = [r for r in (radius_km or [1, 5, 10]) if 0.1 <= r <= 100][:5]
    if not radii:
        raise HTTPException(422, "Give radius_km between 0.1 and 100.")
    try:
        result, cover = await asyncio.gather(
            rasters.population(request.app.state.feed_client, lat, lon, radii, year, os.getenv("WORLDPOP_API_KEY", "").strip() or None),
            rasters.land_cover_at(lat, lon))
    except FeedError as error:
        raise HTTPException(503, str(error)) from error
    return {**result, "land_cover": cover, "land_cover_attribution": "ESA WorldCover 2021 (CC BY 4.0)"}


@router.get("/tiles/rainviewer/{z}/{x}/{y}.png", include_in_schema=False)
async def rainviewer_tile(request: Request, z: Annotated[int, Path(ge=0, le=7)], x: Annotated[int, Path(ge=0)], y: Annotated[int, Path(ge=0)]):
    """Latest worldwide radar frame. RainViewer's tile path changes every 10 minutes, so look it up and proxy."""
    if x >= 2**z or y >= 2**z:
        raise HTTPException(422, "Tile is outside the grid.")
    client = request.app.state.feed_client

    async def latest():
        import json as _json
        data = _json.loads(await client.read("https://api.rainviewer.com/public/weather-maps.json"))
        return data["host"] + data["radar"]["past"][-1]["path"]
    try:
        base = await client.cached(("rainviewer",), 300, latest)
    except Exception as error:
        raise HTTPException(502, "RainViewer did not answer.") from error
    # Served from here, not redirected: a same-origin tile that redirects to another host reaches WebGL
    # as a cross-origin image Cesium did not request with CORS, which taints it and stops the globe.
    try:
        body = await client.cached(("rainviewer-tile", base, z, x, y), 300,
                                   lambda: client.read(f"{base}/256/{z}/{x}/{y}/4/1_1.png", max_bytes=1_000_000))
    except Exception as error:
        raise HTTPException(502, "RainViewer did not return a tile.") from error
    return Response(bytes(body), media_type="image/png", headers={"Cache-Control": "public, max-age=120"})


@router.get("/flight/briefing", summary="Weather for a flight: winds aloft at its altitude and the nearest METARs")
async def flight_weather(
    request: Request,
    lat: Annotated[float, Query(ge=-90, le=90)],
    lon: Annotated[float, Query(ge=-180, le=180)],
    altitude_ft: Annotated[float, Query(ge=-1500, le=60000)] = 0,
    track: Annotated[float | None, Query(ge=0, le=360)] = None,
    dest_lat: Annotated[float | None, Query(ge=-90, le=90)] = None,
    dest_lon: Annotated[float | None, Query(ge=-180, le=180)] = None,
):
    try:
        return await flight_briefing.briefing(request.app.state.feed_client, lat, lon, altitude_ft, track, dest_lat, dest_lon)
    except FeedError as error:
        raise HTTPException(503, str(error)) from error


@router.get("/space/watch/{source}", summary="Read a keyless near-Earth object or orbital decay watchlist")
async def space_watch(request: Request, source: Literal["scout", "sentry", "esa", "decays"]):
    client = request.app.state.feed_client
    try:
        return await client.cached(("space-watch", source), 900 if source == "scout" else 21600,
            lambda: open_space.watchlist(client, source))
    except FeedError as error:
        raise HTTPException(502, str(error)) from error


@router.get("/observations/{provider}/{identifier}", summary="Fetch official details for a selected public observation")
async def read_observation(request: Request, provider: str, identifier: str):
    rule = observations.DETAIL_PATTERNS.get(provider)
    if rule is None or not re.fullmatch(rule, identifier):
        raise HTTPException(404, "Unknown public observation.")
    client = request.app.state.feed_client
    ttl = 90 if provider in {"rail", "river"} else 600
    try:
        return await client.cached(("observation", provider, identifier), ttl,
            lambda: observations.detail(client, provider, identifier))
    except FeedError as error:
        raise HTTPException(502, str(error)) from error


@router.post("/layers/{layer_id}/selections", summary="Save a scoped map snapshot and return a small preview")
async def select_layer(request: Request, layer_id: str, query: DataQuery):
    from app.services.selections import Selections, TTL

    result = await query_layer(request, layer_id, query.model_copy(update={"map_selection": True}))
    if result["items"]:
        state = request.app.state
        if not hasattr(state, "selections"):
            state.selections = Selections()
        selection = dict(result, layer=layer_id, options=query.model_dump(mode="json", exclude_unset=True))
        result["selection_id"] = state.selections.save(selection)
        result["expires_in_seconds"] = TTL
    result["items"] = [{k: v for k, v in row.items() if k != "geometry"} for row in result["items"][:5]]
    result["preview_count"] = len(result["items"])
    return result


@router.get("/selections/{selection_id}", summary="Retrieve the exact saved snapshot")
async def read_selection(request: Request, selection_id: str):
    store = getattr(request.app.state, "selections", None)
    data = store.get(selection_id) if store else None
    if not data:
        raise HTTPException(404, "This selection expired or is unavailable. Run the search again.")
    return Response(data, media_type="application/json", headers={"Cache-Control": "no-store"})
