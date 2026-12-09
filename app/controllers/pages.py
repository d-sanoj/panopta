from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse

from app.views.globe import render_earth, render_globe

router = APIRouter(include_in_schema=False)


@router.get("/", response_class=HTMLResponse)
async def home(request: Request) -> HTMLResponse:
    return render_earth(request)


@router.get("/classic", response_class=HTMLResponse)
async def classic(request: Request) -> HTMLResponse:
    return render_globe(request)
