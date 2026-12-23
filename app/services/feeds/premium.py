"""Features that need an account key, free or paid. Each one turns on only when its key is in the environment;
keys stay on the server, and the browser only ever sees this server's own URLs.

    FIRMS_MAP_KEY                 NASA FIRMS API: VIIRS fire detections (375 m) instead of the public MODIS file
    LL2_API_TOKEN                 Launch Library 2 with a higher rate limit
    WORLDNEWSAPI_KEY              local news around the camera
    GFW_API_TOKEN                 Global Fishing Watch apparent fishing effort tiles
    PLANET_API_KEY                Planet monthly basemaps for the imagery time machine
    SENTINEL_HUB_CLIENT_ID/SECRET Copernicus Data Space Sentinel Hub: Sentinel-2 band combinations and Sentinel-1 radar
"""

import csv
import html
import io
import json
import math
import os
from datetime import UTC, datetime, timedelta
from app.core.clock import monotonic

import httpx

from app.services.feeds.geo import collect, finite, point
from app.services.feeds.http import FeedError

env = lambda name: os.environ.get(name, "").strip()  # noqa: E731

FIRMS_KEY = env("FIRMS_MAP_KEY")
LL2_TOKEN = env("LL2_API_TOKEN")
WORLDNEWS_KEY = env("WORLDNEWSAPI_KEY")
LIVEUAMAP_KEY = env("LIVEUAMAP_API_KEY")
GFW_TOKEN = env("GFW_API_TOKEN")
PLANET_KEY = env("PLANET_API_KEY")
SH_ID = env("SENTINEL_HUB_CLIENT_ID")
SH_SECRET = env("SENTINEL_HUB_CLIENT_SECRET")


# --- NASA FIRMS (VIIRS) ------------------------------------------------------------------------

async def firms_viirs(client, *_):
    rows = []
    for source in ("VIIRS_NOAA20_NRT", "VIIRS_SNPP_NRT"):
        url = f"https://firms.modaps.eosdis.nasa.gov/api/area/csv/{FIRMS_KEY}/{source}/world/1"
        text = (await client.read(url, max_bytes=60_000_000)).decode("utf-8", "replace")
        if text.lstrip().lower().startswith("invalid"):
            raise ValueError("NASA FIRMS rejected the map key.")
        table = csv.DictReader(io.StringIO(text))
        if not {"latitude", "longitude"} <= set(table.fieldnames or ()):
            raise FeedError("NASA FIRMS answered without its fire table.")
        for row in table:
            if (row.get("confidence") or "").lower() in ("l", "low"):
                continue
            when = f"{row.get('acq_date')} {row.get('acq_time', '').zfill(4)[:2]}:{row.get('acq_time', '').zfill(4)[2:]} UTC"
            satellite = "NOAA-20" if "NOAA20" in source else "Suomi NPP"
            rows.append(point(row.get("longitude"), row.get("latitude"), "Satellite fire detection", f"VIIRS {satellite} · {when}",
                              url="https://firms.modaps.eosdis.nasa.gov/map/",
                              **{"Detected": when, "Fire radiative power (MW)": finite(row.get("frp")),
                                 "Confidence": {"n": "nominal", "h": "high"}.get((row.get("confidence") or "").lower(), row.get("confidence")),
                                 "Brightness (K)": finite(row.get("bright_ti4")), "Day or night": row.get("daynight"), "Satellite": satellite}))
    return collect(rows), "NASA FIRMS VIIRS (NOAA-20 and Suomi NPP) detections from the last 24 hours, nominal and high confidence."


# --- World News API ----------------------------------------------------------------------------

async def world_news(client, lat, lon):
    params = {"api-key": WORLDNEWS_KEY, "location-filter": f"{lat:.3f},{lon:.3f},100", "number": 50,
              "sort": "publish-time", "sort-direction": "DESC"}
    data = json.loads(await client.read("https://api.worldnewsapi.com/search-news", params))
    rows = []
    articles = data.get("news") or []
    # Articles carry a place filter but no coordinates: lay them on a small spiral around the camera.
    for index, item in enumerate(articles):
        angle = index * 2.399963
        radius = 0.012 * math.sqrt(index + 1)
        rows.append(point(lon + radius * math.cos(angle) / max(0.2, math.cos(math.radians(lat))), lat + radius * math.sin(angle),
                          item.get("title") or "News", f"{item.get('source_country', '').upper()} · {(item.get('publish_date') or '')[:16]}",
                          url=item.get("url"), photo=item.get("image"),
                          **{"Published": item.get("publish_date"), "Summary": (item.get("summary") or item.get("text") or "")[:400] or None,
                             "Language": item.get("language"), "Sentiment": finite(item.get("sentiment"))}))
    return collect(rows), "World News API articles about places within 100 km of the camera, newest first (positions are approximate)."


# --- Liveuamap (metered key) --------------------------------------------------------------------
# Conflict events Liveuamap has placed on its maps in the last day. The key is metered, so the layer
# reads at most once per refresh (5 min) and at most LIVEUAMAP_DAILY_READS times a UTC day (default 300).
# The key rides in the query string: no error or log line may carry the URL, so upstream errors are
# replaced by plain messages. Request format follows MIT-licensed prior work (THIRD_PARTY_NOTICES.md).
_lum = {"day": None, "reads": 0}


def liveuamap_daily_reads():
    try:
        return max(0, int(env("LIVEUAMAP_DAILY_READS") or 300))
    except ValueError:
        return 300


def liveuamap_items(payload):
    """Venues with an id, title, real point, time and https link."""
    venues = payload.get("venues") if isinstance(payload, dict) else None
    if not isinstance(venues, list):
        raise FeedError("Liveuamap sent an answer Panopta cannot read.")
    rows = []
    for venue in venues:
        if not isinstance(venue, dict):
            continue
        lat, lon, seconds = finite(venue.get("lat")), finite(venue.get("lng")), finite(venue.get("timestamp"))
        title = html.unescape(str(venue.get("name") or "")).strip()
        link = str(venue.get("link") or "")
        if lat is None or lon is None or seconds is None or not title or not link.startswith("https://") or (lat == 0 and lon == 0):
            continue
        when = datetime.fromtimestamp(seconds, UTC)
        rows.append(point(lon, lat, title[:180], f"Liveuamap · {html.unescape(str(venue.get('location') or ''))[:80]}".rstrip(" ·"),
                          url=link, photo=venue.get("img_share") if str(venue.get("img_share") or "").startswith("https://") else None,
                          **{"Published (UTC)": when.strftime("%Y-%m-%d %H:%M")}))
    return collect(rows)


async def liveuamap(client, *_):
    today = datetime.now(UTC).date().isoformat()
    if _lum["day"] != today:
        _lum.update(day=today, reads=0)
    if _lum["reads"] >= liveuamap_daily_reads():
        raise FeedError(f"Liveuamap's daily read limit for this server is used up ({liveuamap_daily_reads()} reads; "
                        "LIVEUAMAP_DAILY_READS). It resets at midnight UTC.")
    _lum["reads"] += 1
    since = int(datetime.now(UTC).timestamp()) - 86400
    try:
        raw = await client.read("https://a.liveuamap.com/api", {"a": "mpts", "resid": "1", "time": since, "count": 500, "key": LIVEUAMAP_KEY},
                                max_bytes=16 * 1024 * 1024, headers={"User-Agent": "Panopta/0.1"})
    except httpx.HTTPStatusError as error:
        status = error.response.status_code
        message = "Liveuamap refused the key." if status in (401, 403) else "Liveuamap is limiting requests; try later." if status == 429 \
            else f"Liveuamap answered with an error ({status})."
        raise FeedError(message) from None
    except httpx.HTTPError:
        raise FeedError("Liveuamap could not be reached.") from None
    try:
        payload = json.loads(raw)
    except ValueError:
        raise FeedError("Liveuamap sent an answer Panopta cannot read.") from None
    return liveuamap_items(payload), "Liveuamap: conflict events mapped in the last 24 hours (positions as Liveuamap places them)."


# --- Global Fishing Watch ----------------------------------------------------------------------

_gfw = {"url": None, "until": 0.0}


async def gfw_tile_template(client):
    """A signed-style tile URL from GFW's generate-png endpoint, refreshed every 6 hours."""
    if _gfw["url"] and monotonic() < _gfw["until"]:
        return _gfw["url"]
    end = datetime.now(UTC).date() - timedelta(days=4)
    start = end - timedelta(days=30)
    response = await client.http.post(
        "https://gateway.api.globalfishingwatch.org/v3/4wings/generate-png",
        params={"interval": "DAY", "datasets[0]": "public-global-fishing-effort:latest", "color": "#ff7a3d",
                "date-range": f"{start},{end}"},
        headers={"Authorization": f"Bearer {GFW_TOKEN}"}, timeout=30)
    response.raise_for_status()
    _gfw.update(url=response.json()["url"], until=monotonic() + 6 * 3600)
    return _gfw["url"]


async def gfw_tile(client, z, x, y):
    template = await gfw_tile_template(client)
    url = template.replace("{z}", str(z)).replace("{x}", str(x)).replace("{y}", str(y))
    response = await client.http.get(url, headers={"Authorization": f"Bearer {GFW_TOKEN}"}, timeout=30)
    if response.status_code in (204, 404):
        return None
    response.raise_for_status()
    return response.content


# --- Planet basemaps ---------------------------------------------------------------------------

async def planet_mosaics(client):
    data = json.loads(await client.read("https://api.planet.com/basemaps/v1/mosaics",
                                        {"api_key": PLANET_KEY, "name__contains": "global_monthly", "_page_size": 250}))
    mosaics = [{"name": item["name"], "date": (item.get("first_acquired") or "")[:10]} for item in data.get("mosaics", []) if item.get("name")]
    return sorted(mosaics, key=lambda item: item["date"], reverse=True)


async def planet_tile(client, mosaic, z, x, y):
    url = f"https://tiles.planet.com/basemaps/v1/planet-tiles/{mosaic}/gmap/{z}/{x}/{y}.png"
    response = await client.http.get(url, params={"api_key": PLANET_KEY}, timeout=30)
    if response.status_code in (204, 404):
        return None
    response.raise_for_status()
    return response.content


# --- Copernicus Data Space Sentinel Hub ----------------------------------------------------------

_sh = {"token": None, "until": 0.0}
HALF = 20037508.342789244

EVALSCRIPTS = {
    "truecolor": ("sentinel-2-l2a", """//VERSION=3
function setup(){return{input:["B02","B03","B04","dataMask"],output:{bands:4}}}
function evaluatePixel(s){return[2.6*s.B04,2.6*s.B03,2.6*s.B02,s.dataMask]}"""),
    "falsecolor": ("sentinel-2-l2a", """//VERSION=3
function setup(){return{input:["B03","B04","B08","dataMask"],output:{bands:4}}}
function evaluatePixel(s){return[2.4*s.B08,2.4*s.B04,2.4*s.B03,s.dataMask]}"""),
    "burn": ("sentinel-2-l2a", """//VERSION=3
function setup(){return{input:["B04","B8A","B12","dataMask"],output:{bands:4}}}
function evaluatePixel(s){return[2.5*s.B12,2.5*s.B8A,2.5*s.B04,s.dataMask]}"""),
    "ndvi": ("sentinel-2-l2a", """//VERSION=3
function setup(){return{input:["B04","B08","dataMask"],output:{bands:4}}}
function evaluatePixel(s){var n=(s.B08-s.B04)/(s.B08+s.B04+1e-6);
if(n<0)return[0.05,0.1,0.35,s.dataMask];if(n<0.2)return[0.75,0.6,0.4,s.dataMask];
if(n<0.4)return[0.6,0.8,0.3,s.dataMask];if(n<0.6)return[0.25,0.65,0.15,s.dataMask];return[0.05,0.4,0.05,s.dataMask]}"""),
    "radar": ("sentinel-1-grd", """//VERSION=3
function setup(){return{input:["VV","dataMask"],output:{bands:4}}}
function evaluatePixel(s){var v=Math.max(0,Math.log(s.VV)*0.21714724095+1);return[v,v,v,s.dataMask]}"""),
}


async def _sh_token(client):
    if _sh["token"] and monotonic() < _sh["until"]:
        return _sh["token"]
    response = await client.http.post(
        "https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token",
        data={"grant_type": "client_credentials", "client_id": SH_ID, "client_secret": SH_SECRET}, timeout=30)
    response.raise_for_status()
    body = response.json()
    _sh.update(token=body["access_token"], until=monotonic() + max(60, int(body.get("expires_in", 600)) - 60))
    return _sh["token"]


async def sentinelhub_tile(client, mode, date, z, x, y):
    collection, script = EVALSCRIPTS[mode]
    size = 2 * HALF / 2**z
    bbox = [-HALF + x * size, HALF - (y + 1) * size, -HALF + (x + 1) * size, HALF - y * size]
    day = datetime.fromisoformat(date).replace(tzinfo=UTC)
    data_filter = {"timeRange": {"from": (day - timedelta(days=20)).isoformat(), "to": (day + timedelta(days=1)).isoformat()},
                   "mosaickingOrder": "leastCC" if collection.startswith("sentinel-2") else "mostRecent"}
    if collection.startswith("sentinel-2"):
        data_filter["maxCloudCoverage"] = 60
    body = {
        "input": {"bounds": {"bbox": bbox, "properties": {"crs": "http://www.opengis.net/def/crs/EPSG/0/3857"}},
                  "data": [{"type": collection, "dataFilter": data_filter}]},
        "output": {"width": 256, "height": 256, "responses": [{"identifier": "default", "format": {"type": "image/png"}}]},
        "evalscript": script,
    }
    token = await _sh_token(client)
    response = await client.http.post("https://sh.dataspace.copernicus.eu/api/v1/process", json=body,
                                      headers={"Authorization": f"Bearer {token}", "Accept": "image/png"}, timeout=60)
    response.raise_for_status()
    return response.content
