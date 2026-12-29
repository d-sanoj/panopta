from asyncio import create_task, gather
from contextlib import asynccontextmanager

import logging

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles

from app.services import flight_history, refresh
from app.services.refresh import manual
from app.services.feeds import aviation
from app.controllers import annotations, capabilities, clouds, globe, health, history, layers, mcp, media, pages, premium, streetview, tiles3d
from app.core.config import VIEWS_DIR
from app.services.feeds.http import FeedClient

async def _warm(client):
    from app.services.feeds.catalog import DATA_LOADERS, LAYERS
    lat, lon = 24.0, 7.0  # the globe's default opening view (see app/services/globe.py)
    try:
        await client.snapshot(("flights", lat, lon), LAYERS["flights"].refresh, lambda: DATA_LOADERS["flights"](client, lat, lon))
    except Exception:
        pass  # the page will simply fetch it itself


@asynccontextmanager
async def lifespan(app: FastAPI):
    client = FeedClient()
    app.state.feed_client = client
    annotations.watch_shutdown()
    # Fetch the opening view's aircraft (the worldwide snapshot is the slowest feed, ~4 s) while the
    # server starts, so the first page load reads it from the cache instead of waiting on it.
    warming = create_task(_warm(client))
    # Places being recorded for flight history carry on after a restart.
    app.state.flight_watches = flight_history.Watches(client, aviation.regional_rows)
    app.state.flight_watches.start()
    # Bundled data snapshots that go stale (landmarks, cities, cameras...) are refreshed in a background process.
    refreshing = create_task(refresh.schedule())
    try:
        async with mcp.serving():
            yield
    finally:
        warming.cancel()
        refreshing.cancel()
        await gather(refreshing, manual.BUTTON.cancel(), return_exceptions=True)
        app.state.flight_watches.stop()
        tasks = tuple(client.inflight.values())
        for task in tasks:
            task.cancel()
        await gather(*tasks, return_exceptions=True)
        await client.http.aclose()


app = FastAPI(title="Globe API", version="0.1.0", lifespan=lifespan, license_info={"name": "MIT", "identifier": "MIT"})


@app.exception_handler(Exception)
async def unexpected_error(request: Request, error: Exception):
    """Anything unhandled still answers in JSON with a readable message, never a bare text 500."""
    logging.getLogger("panopta").exception("Unhandled error on %s", request.url.path)
    slow = isinstance(error, TimeoutError)
    return JSONResponse({"detail": "An upstream service took too long to answer. Try again in a moment." if slow
                         else "Something went wrong on the server while answering that."}, status_code=504 if slow else 500)
# zlib's usual level: the highest one (Starlette's default) takes several times as long for a 2% smaller answer, and a
# large answer, such as every satellite for a query, held every other request back while it was compressed.
app.add_middleware(GZipMiddleware, minimum_size=2048, compresslevel=6)


@app.middleware("http")
async def static_cache_headers(request, call_next):
    """App scripts revalidate on every load (a cheap 304), so a changed module is never served stale;
    vendored libraries and the Draco decoder only change with their file names, so they cache for a day."""
    response = await call_next(request)
    path = request.url.path
    if path.startswith("/static/") and "cache-control" not in response.headers:
        response.headers["Cache-Control"] = "public, max-age=86400" if path.startswith("/static/vendor/") else "no-cache"
    return response
app.mount("/static", StaticFiles(directory=VIEWS_DIR / "static"), name="static")
app.include_router(globe.router)
app.include_router(layers.router)
app.include_router(premium.router)
app.include_router(media.router)
app.include_router(annotations.router)
app.include_router(capabilities.router)
app.include_router(streetview.router)
app.include_router(health.router)
app.include_router(pages.router)
app.include_router(tiles3d.router)
app.include_router(clouds.router)
app.include_router(history.router)
app.include_router(mcp.router)
app.add_route("/mcp", mcp.tools, include_in_schema=False)
