"""Google Photorealistic 3D Tiles, passed through this server so the API key never reaches the browser.

The tileset's own links are root-relative (/v1/3dtiles/...), so the proxy lives at that same path and
every child tile comes back through here; each request gets the key added on the way out.
"""

import re

import httpx
from fastapi import APIRouter, HTTPException, Request, Response

from app.services.feeds import optional

router = APIRouter(include_in_schema=False)
UPSTREAM = "https://tile.googleapis.com/v1/3dtiles/"
SAFE_PATH = re.compile(r"^[A-Za-z0-9_\-./]+$")


@router.get("/v1/3dtiles/{path:path}")
async def google_3d_tiles(request: Request, path: str) -> Response:
    if not optional.GOOGLE_MAPS_KEY:
        raise HTTPException(404, "Photorealistic 3D tiles need GOOGLE_MAPS_API_KEY in .env.")
    if ".." in path or not SAFE_PATH.match(path):
        raise HTTPException(400, "Bad tile path.")
    params = {k: v for k, v in request.query_params.items() if k in ("session",)}
    params["key"] = optional.GOOGLE_MAPS_KEY
    client = request.app.state.feed_client
    try:
        upstream = await client.http.get(UPSTREAM + path, params=params, timeout=httpx.Timeout(30, connect=8))
    except httpx.HTTPError as error:
        raise HTTPException(502, "Google 3D tiles did not answer.") from error
    if upstream.status_code >= 400:
        # Google's message names the problem (key not enabled for the Map Tiles API, quota, billing).
        raise HTTPException(upstream.status_code, upstream.text[:300])
    headers = {"Cache-Control": upstream.headers.get("cache-control", "private, max-age=3600")}
    return Response(upstream.content, media_type=upstream.headers.get("content-type"), headers=headers)
