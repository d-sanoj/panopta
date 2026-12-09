from asyncio import gather
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles

from app.controllers import annotations, globe, health, layers, media, pages, premium, tiles3d
from app.core.config import VIEWS_DIR
from app.services.feeds.http import FeedClient

@asynccontextmanager
async def lifespan(app: FastAPI):
    client = FeedClient()
    app.state.feed_client = client
    try:
        yield
    finally:
        tasks = tuple(client.inflight.values())
        for task in tasks:
            task.cancel()
        await gather(*tasks, return_exceptions=True)
        await client.http.aclose()


app = FastAPI(title="Globe API", version="0.1.0", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=2048)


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
app.include_router(health.router)
app.include_router(pages.router)
app.include_router(tiles3d.router)
