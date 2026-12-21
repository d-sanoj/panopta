from fastapi import APIRouter

from app.core.config import API_PREFIX
from app.models.globe import Health
from app.services import refresh

router = APIRouter(tags=["Operations"])


@router.get("/healthz", summary="Check API availability")
async def health() -> Health:
    return Health()


@router.get(f"{API_PREFIX}/data/refresh", summary="Show which bundled data snapshots were refreshed and when")
async def data_refresh():
    return refresh.status()
