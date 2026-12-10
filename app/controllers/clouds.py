"""Moving clouds: the list of 10-minute world cloud frames and each frame's image."""

from fastapi import APIRouter, HTTPException, Request, Response

from app.services.feeds.clouds import Clouds
from app.services.feeds.http import FeedError

router = APIRouter(prefix="/api/v1/weather", tags=["weather"])


def _clouds(request: Request) -> Clouds:
    state = request.app.state
    if not getattr(state, "clouds", None):
        state.clouds = Clouds(state.feed_client)
    return state.clouds


@router.get("/clouds", summary="World infrared cloud frames every 10 minutes for the last three hours")
async def cloud_frames(request: Request):
    clouds = _clouds(request)
    try:
        return await request.app.state.feed_client.cached(("cloud-frames",), 120, clouds.frames)
    except FeedError as error:
        raise HTTPException(502, str(error)) from error


@router.get("/clouds/{key}.jpg", summary="One world cloud frame: grey cloud cover, plate carree", include_in_schema=False)
async def cloud_frame(request: Request, key: str):
    clouds = _clouds(request)
    try:
        listing = await request.app.state.feed_client.cached(("cloud-frames",), 120, clouds.frames)
    except FeedError as error:
        raise HTTPException(502, str(error)) from error
    # Only frames from the current list can be built, so a request can never make the server fetch
    # arbitrary times; a frame that just left the list is still served from the disk cache.
    frame = next((item for item in listing["frames"] if item["key"] == key), None)
    if frame is None:
        cached = clouds.cached(key)
        if cached is None:
            raise HTTPException(404, "That cloud frame is no longer available; reload the frame list.")
        body = cached
    else:
        try:
            body = await clouds.frame(frame["sources"])
        except FeedError as error:
            raise HTTPException(502, str(error)) from error
    return Response(body, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=86400, immutable"})
