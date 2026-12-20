from typing import Annotated

from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Path, Query, Request
from pydantic import BaseModel, Field
from fastapi.responses import FileResponse

from app.core.config import API_PREFIX, DATA_DIR
from app.models.globe import GlobeConfiguration
from app.services.feeds import more
from app.services.globe import get_globe_configuration
from app.services import key_store
from app.services import model
from app.services.keys import key_status

router = APIRouter(prefix=API_PREFIX, tags=["Globe"])


@router.get("/globe", summary="Get globe configuration")
async def read_globe(request: Request) -> GlobeConfiguration:
    configuration = get_globe_configuration(countries_url=request.url_for("list_countries").path)
    # Only the country, and only when a CDN already worked it out; the app never looks up an address itself.
    for header in ("cf-ipcountry", "cloudfront-viewer-country", "x-vercel-ip-country", "x-appengine-country", "x-country-code"):
        code = (request.headers.get(header) or "").strip().upper()
        if len(code) == 2 and code.isalpha() and code not in ("XX", "ZZ", "T1"):
            configuration.country_hint = code
            break
    return configuration


@router.get(
    "/countries",
    summary="Get country boundaries",
    response_class=FileResponse,
    responses={200: {"content": {"application/geo+json": {}}, "description": "Country boundaries as GeoJSON."}},
)
async def list_countries() -> FileResponse:
    return FileResponse(DATA_DIR / "countries.geojson", media_type="application/geo+json")


@router.get("/countries/facts", summary="Key World Bank indicators for a country")
async def country_facts(request: Request, name: Annotated[str, Query(min_length=2, max_length=80)]) -> dict:
    try:
        facts = await more.country_facts(request.app.state.feed_client, name)
    except Exception as error:
        raise HTTPException(502, "The World Bank did not answer. Try again in a minute.") from error
    if not facts:
        raise HTTPException(404, "The World Bank publishes no data for this place.")
    return facts


@router.get("/keys", summary="Which optional API keys are set, what each unlocks and where to get it (never the values)")
async def list_keys(request: Request) -> list[dict]:
    editable = _local(request)
    return [{**key, "editable": editable} for key in key_status()]


LOOPBACK = {"127.0.0.1", "::1", "localhost"}


def _local(request: Request) -> bool:
    """A request from this machine for a localhost page. The Host and Origin checks stop another site
    (or a DNS-rebinding page) from driving the browser to change keys."""
    client = request.client.host if request.client else ""
    host = (urlsplit(f"//{request.headers.get('host', '')}").hostname or "").lower()
    origin = request.headers.get("origin")
    origin_host = (urlsplit(origin).hostname or "").lower() if origin else host
    return client in LOOPBACK and host in LOOPBACK and origin_host in LOOPBACK


class KeyValue(BaseModel):
    value: str = Field(default="", max_length=512)


KeyName = Annotated[str, Path(pattern=r"^[A-Z][A-Z0-9_]{2,60}$")]


@router.put("/keys/{name}", summary="Save (or with an empty value remove) a key in .env. Local machine only.")
async def save_key(request: Request, name: KeyName, body: KeyValue) -> dict:
    if not _local(request):
        raise HTTPException(403, "Keys can only be changed from the machine the server runs on.")
    try:
        key_store.save(name, body.value.strip())
    except key_store.KeyError_ as error:
        raise HTTPException(422, str(error)) from error
    except OSError as error:
        raise HTTPException(500, "The .env file could not be written.") from error
    in_use = model.use_key(name, body.value.strip())
    return {"name": name, "configured": bool(body.value.strip()),
            "message": "Saved to .env and in use now." if in_use else "Saved to .env. Restart the server so every feature picks it up."}


@router.post("/keys/{name}/test", summary="Check a key with its provider (the pasted value, else the saved one). Local machine only.")
async def test_key(request: Request, name: KeyName, body: KeyValue) -> dict:
    if not _local(request):
        raise HTTPException(403, "Keys can only be tested from the machine the server runs on.")
    try:
        return await key_store.test(request.app.state.feed_client.http, name, body.value.strip() or None)
    except key_store.KeyError_ as error:
        raise HTTPException(422, str(error)) from error


WAYBACK_CONFIG = "https://s3-us-west-2.amazonaws.com/config.maptiles.arcgis.com/waybackconfig.json"


async def _wayback_releases(client) -> list[dict]:
    response = await client.http.get(WAYBACK_CONFIG, timeout=30)
    response.raise_for_status()
    releases = []
    for release_id, item in response.json().items():
        title = item.get("itemTitle", "")
        date = title.rsplit(" ", 1)[-1].rstrip(")") if "Wayback" in title else ""
        url = item.get("itemURL", "").replace("{level}", "{z}").replace("{row}", "{y}").replace("{col}", "{x}")
        if len(date) == 10 and url.startswith("https://"):
            releases.append({"id": int(release_id), "date": date, "url": url, "metadata": item.get("metadataLayerUrl")})
    return sorted(releases, key=lambda release: release["date"], reverse=True)


@router.get("/imagery/wayback", summary="Every dated release of Esri World Imagery (Wayback), newest first")
async def wayback_releases(request: Request) -> list[dict]:
    client = request.app.state.feed_client
    try:
        return await client.cached(("wayback",), 6 * 3600, lambda: _wayback_releases(client))
    except Exception as error:
        raise HTTPException(502, "Esri Wayback did not answer. Try again in a minute.") from error
