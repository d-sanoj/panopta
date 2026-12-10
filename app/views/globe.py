from hashlib import sha256

from fastapi import Request
from fastapi.responses import HTMLResponse
from fastapi.templating import Jinja2Templates

from app.core.config import VIEWS_DIR

templates = Jinja2Templates(directory=VIEWS_DIR / "templates")


def _revision() -> str:
    assets = VIEWS_DIR / "static"
    revision = sha256()
    # Files only (earth/ has folders such as i18n/), and the language tables count too.
    for path in sorted([*assets.glob("*.js"), *assets.glob("earth/*"), *assets.glob("earth/i18n/*.json")]):
        if path.is_file():
            revision.update(path.read_bytes())
    return revision.hexdigest()[:16]


def render_earth(request: Request) -> HTMLResponse:
    return templates.TemplateResponse(
        request=request,
        name="earth.html",
        context={"asset_revision": _revision()},
        headers={"Cache-Control": "no-cache"},
    )

