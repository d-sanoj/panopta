"""Flight history: recorded aircraft tracks for the world clock's replay, and places being recorded."""

from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.services import flight_history
from app.services.feeds import aviation
from app.services.feeds.http import FeedError

router = APIRouter(prefix="/api/v1/flight-history", tags=["aircraft"])
BBOX = r"^-?[\d.]+,-?[\d.]+,-?[\d.]+,-?[\d.]+$"


def _bbox(text):
    west, south, east, north = (float(value) for value in text.split(","))
    if not (-180 <= west <= 180 and -180 <= east <= 180 and -90 <= south < north <= 90):
        raise HTTPException(422, "bbox must be west,south,east,north in degrees.")
    return west, south, east, north


def watches(request: Request) -> flight_history.Watches:
    state = request.app.state
    if not getattr(state, "flight_watches", None):
        state.flight_watches = flight_history.Watches(state.feed_client, aviation.regional_rows)
        state.flight_watches.start()
    return state.flight_watches


@router.get("", summary="Recorded aircraft tracks in an area and time window (for replay)")
async def history(request: Request, bbox: Annotated[str, Query(pattern=BBOX)], start: float, end: float,
                  near: Annotated[str | None, Query(pattern=r"^-?[\d.]+,-?[\d.]+$")] = None,
                  radius_km: Annotated[float, Query(gt=0, le=200)] = 15):
    point = None
    if near:
        lat, lon = (float(value) for value in near.split(","))
        point = (lat, lon, radius_km)
    try:
        return await flight_history.tracks(*_bbox(bbox), start, end, point)
    except FeedError as error:
        raise HTTPException(422, str(error)) from error


@router.get("/coverage", summary="How much traffic is recorded per 10 minutes in an area")
async def coverage(bbox: Annotated[str, Query(pattern=BBOX)], start: float, end: float):
    if end - start > 49 * 3600 or end <= start:
        raise HTTPException(422, "The window must be positive and at most 48 hours.")
    return await flight_history.coverage(*_bbox(bbox), start, end)


class Watch(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    name: str = ""
    hours: float = Field(default=6, gt=0, le=24)


@router.get("/watches", summary="Places whose traffic is being recorded every 30 s")
async def list_watches(request: Request):
    return {"watches": watches(request).list(), "max": flight_history.MAX_WATCHES}


@router.post("/watches", summary="Record the traffic around a place every 30 s for a few hours")
async def add_watch(request: Request, body: Watch):
    try:
        return watches(request).add(body.lat, body.lon, body.name, body.hours)
    except FeedError as error:
        raise HTTPException(409, str(error)) from error


@router.delete("/watches/{identifier}", summary="Stop recording a place")
async def remove_watch(request: Request, identifier: str):
    if not watches(request).remove(identifier):
        raise HTTPException(404, "That place is not being recorded.")
    return {"ok": True}
