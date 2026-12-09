from fastapi import APIRouter

from app.models.globe import Health

router = APIRouter(tags=["Operations"])


@router.get("/healthz", summary="Check API availability")
async def health() -> Health:
    return Health()
