from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse

from app.core.config import API_PREFIX, DATA_DIR
from app.models.globe import GlobeConfiguration
from app.services.feeds import more
from app.services.globe import get_globe_configuration
from app.services.keys import key_status

router = APIRouter(prefix=API_PREFIX, tags=["Globe"])


@router.get("/globe", summary="Get globe configuration")
async def read_globe(request: Request) -> GlobeConfiguration:
    imagery_root = request.url_for("static", path="imagery").path
    configuration = get_globe_configuration(
        countries_url=request.url_for("list_countries").path,
        imagery_tile_url=f"{imagery_root}/{{z}}/{{x}}/{{y}}.webp",
    )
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
async def list_keys() -> list[dict]:
    return key_status()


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
