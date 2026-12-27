"""Google Photorealistic 3D Tiles, passed through this server so the API key never reaches the browser.

The tileset's own links are root-relative (/v1/3dtiles/...), so the proxy lives at that same path and
every child tile comes back through here; each request gets the key added on the way out.

Google bills only the root tileset request (1,000 free a month on the Enterprise SKU, reset on the 1st
at midnight Pacific time); the renderer's tile requests after it are free for the three hours the
session in the root's links lasts. So the root answer is kept and shared for 2.5 hours, which makes
one billable request serve every page load in that window (at most ~10 a day, ~300 a month), and a
counter kept on disk stops new root requests at GOOGLE_3DTILES_MONTHLY_ROOTS (default 900, under the
free 1,000) with a readable 429 until the month turns over.

Speed: a browser opens at most 6 HTTP/1.1 connections to this server, so a city view of ~1,200 small
tiles queued 6 at a time and took 25 s to settle. With GOOGLE_3DTILES_DIRECT on (the default), the root
still comes from here (counted and shared) but its child links point at tile.googleapis.com with the
session and key, so the browser fetches the free renderer tiles from Google over HTTP/2.
That hands the key to the browser that opened Panopta: restrict it to the
Map Tiles API (and to your referrer) in Google Cloud, or set GOOGLE_3DTILES_DIRECT=0 to keep every tile
on this server at the slower pace.
"""

import json
import os
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from time import time

import httpx
from fastapi import APIRouter, HTTPException, Request, Response

from app.services.feeds import optional

router = APIRouter(include_in_schema=False)
UPSTREAM = "https://tile.googleapis.com/v1/3dtiles/"
SAFE_PATH = re.compile(r"^[A-Za-z0-9_\-./]+$")
ROOT_PATH = "root.json"
ROOT_REUSE_S = 2.5 * 3600  # sessions last 3 h; leave half an hour for a page that opened late in the window
MONTHLY_ROOTS = int(os.environ.get("GOOGLE_3DTILES_MONTHLY_ROOTS", "900") or 900)
USAGE_FILE = Path(".cache/google-3dtiles-usage.json")
# The shared root (it holds the session, never the key) survives restarts: `fastapi dev` restarts on every
# code change, and each fresh start would otherwise open a new billable session.
ROOT_FILE = Path(".cache/google-3dtiles-root.json")
DIRECT = (os.environ.get("GOOGLE_3DTILES_DIRECT", "1") or "1").strip().lower() not in ("0", "false", "no", "off")
GOOGLE_ORIGIN = "https://tile.googleapis.com"
_root = {"body": None, "type": None, "at": 0.0}


def _saved_root() -> None:
    if _root["body"] is not None:
        return
    try:
        saved = json.loads(ROOT_FILE.read_text())
        if time() - float(saved["at"]) < ROOT_REUSE_S:
            _root.update(body=saved["body"].encode(), type=saved.get("type"), at=float(saved["at"]))
    except (OSError, ValueError, KeyError, TypeError):
        pass  # nothing usable was saved: the root is fetched again


def _save_root() -> None:
    try:
        ROOT_FILE.parent.mkdir(parents=True, exist_ok=True)
        ROOT_FILE.write_text(json.dumps({"at": _root["at"], "type": _root["type"], "body": _root["body"].decode()}))
    except (OSError, UnicodeDecodeError):
        pass  # without the copy a restart only costs one more root request


def direct_links(body: bytes, key: str) -> bytes:
    """The root with each child link made absolute to Google and carrying the key. Cesium carries a parent's
    query (key, session) on to the links inside each child, so every later tile goes straight to Google."""
    tree = json.loads(body)

    def walk(node):
        content = node.get("content") or {}
        uri = content.get("uri") or content.get("url")
        if isinstance(uri, str) and uri.startswith("/v1/3dtiles/"):
            content["uri" if "uri" in content else "url"] = f"{GOOGLE_ORIGIN}{uri}{'&' if '?' in uri else '?'}key={key}"
        for child in node.get("children") or []:
            walk(child)

    walk(tree.get("root") or {})
    return json.dumps(tree, separators=(",", ":")).encode()


def _root_response(body: bytes, media_type: str | None) -> Response:
    if DIRECT:
        try:
            body = direct_links(body, optional.GOOGLE_MAPS_KEY)
        except (ValueError, AttributeError):
            pass  # an unexpected shape is served as it came, through this proxy
    return Response(body, media_type=media_type or "application/json", headers={"Cache-Control": "no-store"})


def billing_month(now: float | None = None) -> str:
    """The Google billing month: it starts at midnight US Pacific time (UTC-8, or UTC-7 in summer; UTC-8 is
    used so a reset is never counted early)."""
    moment = datetime.fromtimestamp(time() if now is None else now, UTC) - timedelta(hours=8)
    return moment.strftime("%Y-%m")


def usage(now: float | None = None) -> dict:
    month = billing_month(now)
    try:
        saved = json.loads(USAGE_FILE.read_text())
        if saved.get("month") == month:
            return {"month": month, "roots": int(saved.get("roots", 0)), "limit": MONTHLY_ROOTS}
    except (OSError, ValueError, TypeError):
        pass  # no count yet, or an unreadable one: the month starts at zero
    return {"month": month, "roots": 0, "limit": MONTHLY_ROOTS}


def _count_root(now: float | None = None) -> dict:
    current = usage(now)
    current["roots"] += 1
    try:
        USAGE_FILE.parent.mkdir(parents=True, exist_ok=True)
        USAGE_FILE.write_text(json.dumps({"month": current["month"], "roots": current["roots"]}))
    except OSError:
        pass  # a read-only disk: the count then lasts until the restart
    return current


@router.get("/v1/3dtiles/{path:path}")
async def google_3d_tiles(request: Request, path: str) -> Response:
    if not optional.GOOGLE_MAPS_KEY:
        raise HTTPException(404, "Photorealistic 3D tiles need GOOGLE_MAPS_API_KEY in .env.")
    if ".." in path or not SAFE_PATH.match(path):
        raise HTTPException(400, "Bad tile path.")
    root = path == ROOT_PATH
    if root:
        _saved_root()
        if _root["body"] is not None and time() - _root["at"] < ROOT_REUSE_S:
            return _root_response(_root["body"], _root["type"])
        if usage()["roots"] >= MONTHLY_ROOTS:
            raise HTTPException(429, f"This month's Google 3D tiles budget ({MONTHLY_ROOTS} sessions, under the free "
                                     "1,000) is used up; Photorealistic 3D returns on the 1st. The satellite globe "
                                     "is unaffected.")
    params = {k: v for k, v in request.query_params.items() if k in ("session",)}
    params["key"] = optional.GOOGLE_MAPS_KEY
    client = request.app.state.feed_client
    try:
        upstream = await client.http.get(UPSTREAM + path, params=params, timeout=httpx.Timeout(30, connect=8))
    except httpx.HTTPError as error:
        raise HTTPException(502, "Google 3D tiles did not answer.") from error
    if root:
        _count_root()  # Google counts the request whatever it answers
    if upstream.status_code >= 400:
        # Google's message names the problem (key not enabled for the Map Tiles API, quota, billing).
        raise HTTPException(upstream.status_code, upstream.text[:300])
    if root:
        _root.update(body=upstream.content, type=upstream.headers.get("content-type"), at=time())
        _save_root()
        return _root_response(upstream.content, _root["type"])
    headers = {"Cache-Control": upstream.headers.get("cache-control", "private, max-age=3600")}
    return Response(upstream.content, media_type=upstream.headers.get("content-type"), headers=headers)


@router.get("/api/v1/tiles3d/usage", include_in_schema=True, tags=["globe"],
            summary="Google 3D tiles sessions used this billing month (billable root requests) and the cap")
async def tiles3d_usage() -> dict:
    return {**usage(), "free_tier": 1000, "session_reused_for_s": int(ROOT_REUSE_S), "direct_tiles": DIRECT}
