from fastapi import APIRouter, Request

from app.controllers.capabilities import own_page
from app.core.config import API_PREFIX
from app.models.globe import Health
from app.services import refresh
from app.services.refresh.manual import BUTTON

router = APIRouter(tags=["Operations"])


@router.get("/healthz", summary="Check API availability")
async def health() -> Health:
    return Health()


@router.get(f"{API_PREFIX}/data/refresh", summary="Show which bundled data snapshots were refreshed and when")
async def data_refresh():
    return refresh.status()


@router.get(f"{API_PREFIX}/data/refresh/run", summary="How far the refresh started with the Refresh data button is")
async def refresh_run():
    return BUTTON.report()


@router.post(f"{API_PREFIX}/data/refresh/run", summary="Refresh the bundled data now (from Panopta's own page)", status_code=202)
async def start_refresh(request: Request):
    own_page(request)
    BUTTON.start(request.app.state.feed_client.forget_layers)
    return BUTTON.report()


@router.delete(f"{API_PREFIX}/data/refresh/run", summary="Stop the refresh started with the button")
async def stop_refresh(request: Request):
    own_page(request)
    await BUTTON.cancel()
    return BUTTON.report()
