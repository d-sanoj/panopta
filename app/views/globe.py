from hashlib import sha256

from fastapi import Request
from fastapi.responses import HTMLResponse
from fastapi.templating import Jinja2Templates

from app.core.config import VIEWS_DIR

templates = Jinja2Templates(directory=VIEWS_DIR / "templates")


def _revision() -> str:
    assets = VIEWS_DIR / "static"
    revision = sha256()
    for path in sorted([*assets.glob("*.js"), *assets.glob("*.css"), *assets.glob("earth/*")]):
        revision.update(path.read_bytes())
    return revision.hexdigest()[:16]


def render_earth(request: Request) -> HTMLResponse:
    return templates.TemplateResponse(
        request=request,
        name="earth.html",
        context={"asset_revision": _revision()},
        headers={"Cache-Control": "no-cache"},
    )


def render_globe(request: Request) -> HTMLResponse:
    return templates.TemplateResponse(
        request=request,
        name="globe.html",
        context={"asset_revision": _revision()},
        headers={"Cache-Control": "no-cache"},
    )
