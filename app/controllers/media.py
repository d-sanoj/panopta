"""Camera snapshots re-served from this origin, so the 3D view can draw them as textures (WebGL needs CORS,
which most camera hosts don't send). Only public internet hosts, only images, at most 4 MB, a few redirects."""

import asyncio
import ipaddress
import re
import socket
from collections import OrderedDict
from app.core.clock import monotonic
from typing import Annotated
from urllib.parse import quote, urljoin, urlsplit

from fastapi import APIRouter, HTTPException, Query, Request, Response

from app.core.config import API_PREFIX
from app.services.feeds.http import FeedError
from app.services.feeds.media import find_live_channel

router = APIRouter(prefix=API_PREFIX, tags=["Media"])
MAX_BYTES = 4_000_000
_cache: OrderedDict = OrderedDict()  # url → (expires, content type, body)


@router.get("/media/channels/lookup", summary="Find a public live TV channel by exact name or alias and country")
async def lookup_channel(request: Request, name: Annotated[str, Query(min_length=1, max_length=160)],
                         country: Annotated[str | None, Query(max_length=100)] = None):
    try:
        return await find_live_channel(request.app.state.feed_client, name.strip(), country.strip() if country else None)
    except FeedError as error:
        raise HTTPException(502, "The live TV directory is temporarily unavailable.") from error


async def _public(url: str) -> bool:
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password:
        return False
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(parts.hostname, parts.port or (443 if parts.scheme == "https" else 80),
                                                            type=socket.SOCK_STREAM)
    except OSError:
        return False
    addresses = {ipaddress.ip_address(info[4][0].split("%")[0]) for info in infos}
    return bool(addresses) and all(address.is_global for address in addresses)


@router.get("/media/image", summary="A public camera snapshot, re-served for use as a 3D texture")
async def media_image(request: Request, url: Annotated[str, Query(min_length=8, max_length=2048)]) -> Response:
    hit = _cache.get(url)
    if hit and hit[0] > monotonic():
        return Response(hit[2], media_type=hit[1], headers={"Cache-Control": "public, max-age=10"})
    http = request.app.state.feed_client.http
    current = url
    for _ in range(4):
        if not await _public(current):
            raise HTTPException(400, "Only images on public internet hosts can be loaded.")
        try:
            async with http.stream("GET", current, follow_redirects=False, timeout=15,
                                   headers={"Accept": "image/*"}) as response:
                if response.status_code in (301, 302, 303, 307, 308) and response.headers.get("location"):
                    current = urljoin(current, response.headers["location"])
                    continue
                kind = response.headers.get("content-type", "").split(";")[0].strip().lower()
                if response.status_code != 200 or not kind.startswith("image/") or kind == "image/svg+xml":
                    raise HTTPException(502, "The camera did not return an image.")
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > MAX_BYTES:
                        raise HTTPException(502, "The image is too large.")
        except HTTPException:
            raise
        except Exception as error:
            raise HTTPException(502, "The camera did not answer.") from error
        _cache[url] = (monotonic() + 10, kind, bytes(body))
        if len(_cache) > 120:
            _cache.popitem(last=False)
        return Response(bytes(body), media_type=kind, headers={"Cache-Control": "public, max-age=10"})
    raise HTTPException(502, "Too many redirects.")


# --- HLS relay ---------------------------------------------------------------------------------
# Many camera networks send CORS on the master playlist but not on chunk lists or segments, so a browser
# player (and WebGL, for the 3D projection) cannot read them. This relays a stream from a public host:
# playlists are rewritten so every URI comes back through here; segments pass through unchanged.

MAX_SEGMENT = 16_000_000


def _relay(url: str) -> str:
    return f"{API_PREFIX}/media/hls?url={quote(url, safe='')}"


def _rewrite(text: str, base: str) -> str:
    lines = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped and not stripped.startswith("#"):
            lines.append(_relay(urljoin(base, stripped)))
        elif 'URI="' in line:
            lines.append(re.sub(r'URI="([^"]+)"', lambda m: f'URI="{_relay(urljoin(base, m.group(1)))}"', line))
        else:
            lines.append(line)
    return "\n".join(lines) + "\n"


@router.get("/media/hls", summary="Relay a public HLS camera stream (playlists rewritten, segments passed through)")
async def media_hls(request: Request, url: Annotated[str, Query(min_length=8, max_length=2048)]) -> Response:
    http = request.app.state.feed_client.http
    current = url
    for _ in range(4):
        if not await _public(current):
            raise HTTPException(400, "Only streams on public internet hosts can be relayed.")
        try:
            async with http.stream("GET", current, follow_redirects=False, timeout=20) as response:
                if response.status_code in (301, 302, 303, 307, 308) and response.headers.get("location"):
                    current = urljoin(current, response.headers["location"])
                    continue
                if response.status_code != 200:
                    raise HTTPException(502, f"The stream answered {response.status_code}.")
                kind = response.headers.get("content-type", "").split(";")[0].strip().lower()
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > MAX_SEGMENT:
                        raise HTTPException(502, "The stream segment is too large.")
        except HTTPException:
            raise
        except Exception as error:
            raise HTTPException(502, "The stream did not answer.") from error
        if bytes(body[:7]) == b"#EXTM3U" or "mpegurl" in kind:
            text = _rewrite(body.decode("utf-8", "replace"), current)
            return Response(text, media_type="application/vnd.apple.mpegurl", headers={"Cache-Control": "no-cache"})
        if kind.startswith(("text/html", "application/json", "application/javascript", "image/svg")):
            raise HTTPException(502, "That is not a media stream.")
        return Response(bytes(body), media_type=kind or "video/mp2t", headers={"Cache-Control": "public, max-age=30"})
    raise HTTPException(502, "Too many redirects.")
