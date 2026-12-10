from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request

from app.core.config import API_PREFIX
from app.services import streetview
from app.services.feeds.http import FeedError

router = APIRouter(prefix=API_PREFIX, tags=["Street View"])
Lat = Annotated[float, Query(ge=-90, le=90)]
Lon = Annotated[float, Query(ge=-180, le=180)]


@router.get("/streetview/nearest", summary="The nearest Google Street View panorama (free metadata lookup; needs GOOGLE_MAPS_API_KEY)")
async def nearest(request: Request, lat: Lat, lon: Lon) -> dict:
    client = request.app.state.feed_client
    try:
        # Rounded to about 10 m so nearby looks share one lookup for a day.
        found = await client.cached(("streetview", round(lat, 4), round(lon, 4)), 86400, lambda: streetview.nearest(client, lat, lon))
    except FeedError as error:
        status = 503 if "needs GOOGLE_MAPS_API_KEY" in str(error) else 502
        raise HTTPException(status, str(error)) from None
    if not found:
        raise HTTPException(404, f"No Street View panorama within {streetview.RADII[-1]} m of that point.")
    return found
