"""Features that need an account key, free or paid. Each one turns on only when its key is in the environment;
keys stay on the server, and the browser only ever sees this server's own URLs.

    FIRMS_MAP_KEY                 NASA FIRMS API: VIIRS fire detections (375 m) instead of the public MODIS file
    LL2_API_TOKEN                 Launch Library 2 with a higher rate limit
    WORLDNEWSAPI_KEY              local news around the camera
    GFW_API_TOKEN                 Global Fishing Watch apparent fishing effort tiles
    PLANET_API_KEY                Planet monthly basemaps for the imagery time machine
    SENTINEL_HUB_CLIENT_ID/SECRET Copernicus Data Space Sentinel Hub: Sentinel-2 band combinations and Sentinel-1 radar
    OPENAI_API_KEY / GEMINI_API_KEY  the globe assistant (text or voice commands)
"""

import asyncio
import csv
import html
import io
import json
import math
import os
import re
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
OPENAI_KEY = env("OPENAI_API_KEY")
OPENAI_MODEL = env("OPENAI_MODEL") or "gpt-5-mini"
GEMINI_KEY = env("GEMINI_API_KEY")
GEMINI_MODEL = env("GEMINI_MODEL") or "gemini-flash-lite-latest"


# --- NASA FIRMS (VIIRS) ------------------------------------------------------------------------

async def firms_viirs(client, *_):
    rows = []
    for source in ("VIIRS_NOAA20_NRT", "VIIRS_SNPP_NRT"):
        url = f"https://firms.modaps.eosdis.nasa.gov/api/area/csv/{FIRMS_KEY}/{source}/world/1"
        text = (await client.read(url, max_bytes=60_000_000)).decode("utf-8", "replace")
        if text.lstrip().lower().startswith("invalid"):
            raise ValueError("NASA FIRMS rejected the map key.")
        for row in csv.DictReader(io.StringIO(text)):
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


# --- Assistant (OpenAI or Gemini) ----------------------------------------------------------------

# Many places share a name ("Apple Park", "Springfield"), and the geocoders' first match is often the wrong
# one; the model knows roughly where well-known places are, so every place argument comes with its own
# coordinates, which the browser uses to pick the right match (or to go there when no geocoder answers).
HINT_LAT = {"type": "number", "description": "Approximate latitude of that place from your own knowledge (decimal degrees)."}
HINT_LON = {"type": "number", "description": "Approximate longitude of that place from your own knowledge (decimal degrees)."}

TOOLS = [
    ("mark_place", "Mark a named place (city, landmark, country, address) on the globe with a pin and its name, "
     "without moving the camera. Use it whenever the user names or asks about a place but does not ask to go there.",
     {"place": {"type": "string"}, "lat": HINT_LAT, "lon": HINT_LON}, ["place"]),
    ("clear_marks", "Remove the places marked on the globe.", {}, []),
    ("population_near", "How many people live within a few kilometres of a place (WorldPop 100 m grid, 2020) and the "
     "land cover there (ESA WorldCover). Leave place empty for the map center.",
     {"place": {"type": "string"}, "lat": HINT_LAT, "lon": HINT_LON,
      "radius_km": {"type": "number", "description": "Radius in km, 0.1 to 100 (default 5)."}}, []),
    ("fly_to_place", "Fly the camera to a named place (city, landmark, country, address) and mark it. Only when the user "
     "asks to go, fly, take them, zoom or travel there; \"fly there\" after a mark uses place \"there\".",
     {"place": {"type": "string"}, "lat": HINT_LAT, "lon": HINT_LON,
      "view": {"type": "string", "enum": ["overview", "city", "street"],
               "description": "overview: a country or region; city: a city or a large site such as an airport or campus; street: one building."}},
     ["place"]),
    ("fly_to_coordinates", "Fly to a latitude/longitude.",
     {"lat": {"type": "number"}, "lon": {"type": "number"}, "altitude_m": {"type": "number"}}, ["lat", "lon"]),
    ("camera", "Move the camera: zoom in or out, see the whole Earth, zoom far out to see every satellite at once, "
     "turn north up, look straight down, tilt to a 3D view, orbit the centre, or stop moving.",
     {"action": {"type": "string", "enum": ["zoom_in", "zoom_out", "whole_earth", "all_satellites", "north_up", "top_down", "tilt_3d", "orbit", "stop"]}}, ["action"]),
    ("set_layers", "Turn data layers on or off by id (ids are listed in the instructions).",
     {"on": {"type": "array", "items": {"type": "string"}}, "off": {"type": "array", "items": {"type": "string"}}}, []),
    ("navigate", "Show a route between two places with turn-by-turn steps (driving, cycling, walking, or a flight arc for long trips). "
     "Always pass 'from' when the user names a start; leave it empty only to start at the current view.",
     {"from": {"type": "string"}, "to": {"type": "string"}, "from_lat": HINT_LAT, "from_lon": HINT_LON, "to_lat": HINT_LAT, "to_lon": HINT_LON,
      "mode": {"type": "string", "enum": ["car", "bike", "foot", "flight"]},
      "drive": {"type": "boolean", "description": "Also fly the camera along the route."}}, ["to"]),
    ("find_features", "Search one data layer and show ONLY what matches, with a scrollable results list: within a named region "
     "(country, state, county, city, park), and/or containing words, and/or at least a minimum value of the layer's main measure "
     "(earthquake magnitude, fire size or power). Everything else on that layer is hidden until the list is closed. Use this whenever "
     "a request names a place or a condition for a layer (\"wildfires in California\", \"earthquakes in Japan above 4\", "
     "\"cameras in Paris\"). It turns the layer on and flies there by itself.",
     {"layer": {"type": "string", "description": "A layer id from the list."},
      "region": {"type": "string", "description": "Place name, e.g. 'California' or 'Los Angeles County'. Omit for worldwide."},
      "region_lat": HINT_LAT, "region_lon": HINT_LON,
      "match": {"type": "string", "description": "Words the feature must contain (name, type, ...)."},
      "minimum": {"type": "number", "description": "Smallest value of the main measure to keep (e.g. magnitude 5)."}}, ["layer"]),
    ("analyst_query", "Answer a counting or comparing question from the data the layers have loaded, without guessing: how many, "
     "the biggest/highest/fastest/strongest/closest, an average or total, which value is most common (group_by), with filters on "
     "any field. Count vehicles or events. Average comparable measurements like temperature, wind speed or wave height. "
     "Scope it to a named region, a radius around a place, the current view, or anywhere. Set follow_up to narrow the "
     "previous answer (\"which of those is fastest\"). Examples: \"how many flights over Texas\" (layers [flights], region Texas, "
     "aggregate count); \"strongest earthquake near Tokyo\" (layers [earthquakes], near Tokyo, aggregate max, field magnitude); "
     "\"which airline has the most flights here\" (scope view, group_by airline). It turns layers on and shows the matches in a list.",
     {"layers": {"type": "array", "items": {"type": "string"}, "description": "Layer ids from the list."},
      "region": {"type": "string", "description": "Named region (country, state, city). Omit for worldwide."},
      "region_lat": HINT_LAT, "region_lon": HINT_LON,
      "near": {"type": "string", "description": "A place to measure distance from (with radius_km)."},
      "near_lat": HINT_LAT, "near_lon": HINT_LON,
      "radius_km": {"type": "number", "description": "Radius around 'near' in km (default 50)."},
      "scope": {"type": "string", "enum": ["view", "anywhere"], "description": "When there is no region or near: the current view or anywhere."},
      "filters": {"type": "array", "items": {"type": "object", "properties": {
          "field": {"type": "string", "description": "A field in plain words: altitude, speed, magnitude, airline, type, country..."},
          "op": {"type": "string", "enum": ["=", "!=", ">", ">=", "<", "<=", "contains", "starts"]},
          "value": {"type": "string", "description": "A number or text, e.g. '30000' or 'Delta'."}}, "required": ["field", "op", "value"]}},
      "match": {"type": "string", "description": "Words every result must contain."},
      "aggregate": {"type": "string", "enum": ["count", "max", "min", "avg", "sum"]},
      "field": {"type": "string", "description": "The field for max, min, avg or sum."},
      "group_by": {"type": "string", "description": "Count per value of this field (most first)."},
      "sort_by": {"type": "string", "description": "A field to rank by, or 'distance' for closest first."},
      "order": {"type": "string", "enum": ["desc", "asc"]},
      "limit": {"type": "integer", "description": "Rows to list (default 50)."},
      "follow_up": {"type": "boolean", "description": "Narrow the previous analyst answer instead of the layers."}}, []),
    ("filter_flights", "Show ONLY the aircraft that match, with their route paths and a scrollable list: by flight (call sign or "
     "flight number, e.g. UAL837 or UA 837), airline, origin airport and/or destination airport. Use IATA airport codes (JFK, LHR) "
     "or city names; airline as the 3-letter ICAO code (BAW, UAL, DAL) or its name. Set follow to ride along with the first match.",
     {"call_sign": {"type": "string"}, "airline": {"type": "string"}, "from": {"type": "string"}, "to": {"type": "string"},
      "follow": {"type": "boolean"}, "view": {"type": "string", "enum": ["chase", "cockpit"]}}, []),
    ("follow_flight", "Follow one aircraft by call sign, flight number, registration or ICAO hex in its 3D flight view; only "
     "that aircraft and its route stay on the globe.",
     {"call_sign": {"type": "string"}, "view": {"type": "string", "enum": ["chase", "cockpit"]}}, ["call_sign"]),
    ("clear_results", "Close the results list and show every feature again.", {}, []),
    ("spotlight", "Light up the features that match on the layers already on the globe and dim the rest, without hiding "
     "anything (\"highlight Delta flights\", \"spotlight tankers\", \"highlight earthquakes above magnitude 5\"). Use find_features "
     "instead when the user wants only the matches or a list.",
     {"match": {"type": "string", "description": "Words or an airline name the feature must match."},
      "layer": {"type": "string", "description": "Optional layer id to limit the spotlight to."},
      "field": {"type": "string", "description": "Optional numeric property to compare, e.g. 'magnitude' or 'speed'."},
      "op": {"type": "string", "enum": [">", ">=", "<", "<=", "="]}, "value": {"type": "number"}}, []),
    ("clear_spotlight", "Remove the spotlight so every feature shows normally again.", {}, []),
    ("show_sky_body", "Show the Sun, the Moon or a planet where it really is right now (true positions from an ephemeris) and "
     "fly the camera to look at it; also answers where it is, how far, how bright, and in which constellation.",
     {"body": {"type": "string", "enum": ["moon", "sun", "mercury", "venus", "mars", "jupiter", "saturn", "uranus", "neptune"]}}, ["body"]),
    ("flight_view", "Change or leave the current flight view.", {"mode": {"type": "string", "enum": ["chase", "cockpit", "free", "leave"]}}, ["mode"]),
    ("follow_satellite", "Find a satellite by name (e.g. ISS, Hubble, a Starlink number), show its orbit and ride along.",
     {"name": {"type": "string"}}, ["name"]),
    ("select_feature", "Find something already loaded on the globe by name or words in its title (an earthquake, a camera, a ship, "
     "a news story, a fire) and open it.", {"query": {"type": "string"}}, ["query"]),
    ("show_nearest_camera", "Open the live camera closest to the centre of the view (or to a place) and project its picture into 3D.",
     {"place": {"type": "string"}, "lat": HINT_LAT, "lon": HINT_LON}, []),
    ("set_basemap", "Change the base imagery.", {"id": {"type": "string", "enum": ["esri", "sentinel", "osm", "dark", "bluemarble"]}}, ["id"]),
    ("set_optics", "Change the optical mode.", {"mode": {"type": "string", "enum": ["off", "nvg", "flir", "crt", "mono"]}}, ["mode"]),
    ("set_lighting", "Sunlight and time of day: turn day/night shading on or off, shade night close to the ground, shift the sun by hours.",
     {"sunlight": {"type": "boolean"}, "night_close": {"type": "boolean"}, "hour_offset": {"type": "number"}}, []),
    ("weather_motion", "Animate the weather: animated wind streaks over the globe (wind on/off), and loop the last three hours "
     "of radar, lightning or infrared satellite (loop play/pause; turns radar on if no timed weather layer is on).",
     {"wind": {"type": "boolean"}, "loop": {"type": "string", "enum": ["play", "pause", "live"]}}, []),
    ("traffic_simulation", "Simulate traffic: vehicles driving every road around the view (city zoom), with live TomTom speeds when "
     "configured. Optionally set how much faster than real time it runs.",
     {"on": {"type": "boolean"}, "speed": {"type": "integer", "description": "Times real time: 1, 5, 15 or 60."}}, ["on"]),
    ("set_buildings", "Turn the 3D buildings on or off.", {"on": {"type": "boolean"}}, ["on"]),
    ("toggle_photoreal", "Turn photorealistic 3D city tiles on or off.", {"on": {"type": "boolean"}}, ["on"]),
    ("compare_imagery", "Show a before/after swipe of dated satellite imagery for two years.",
     {"before_year": {"type": "integer"}, "after_year": {"type": "integer"}}, ["before_year", "after_year"]),
    ("recent_imagery", "Show the most recent satellite image of a place (or the current view): searches the last 30 days of "
     "Sentinel-2 (10 m), NASA HLS Sentinel-2/Landsat (30 m) and VIIRS (250 m), drapes the newest clear one and lists every pass "
     "in the Imagery panel. Use for 'latest satellite image of X', 'what does X look like now', 'recent imagery here'.",
     {"place": {"type": "string", "description": "Place name; omit for the current view."}, "lat": HINT_LAT, "lon": HINT_LON,
      "max_cloud": {"type": "number", "description": "Highest cloud cover in percent, e.g. 10."},
      "detail": {"type": "string", "enum": ["10", "30", "250"], "description": "Only this resolution in metres."}}, []),
    ("director", "Director tools: save the scene, add the current view as a tour shot, play the tour, or clear drawings.",
     {"action": {"type": "string", "enum": ["save_scene", "add_shot", "play_tour", "clear_drawings"]}, "name": {"type": "string"}}, ["action"]),
    ("open_panel", "Open a side panel (or close it with 'none').",
     {"panel": {"type": "string", "enum": ["active", "air", "sea", "hazards", "weather", "cameras", "ground", "infra", "news", "media", "maps",
                                          "navigate", "globe", "imagery", "director", "keys", "none"]}}, ["panel"]),
    ("clear", "Clear the route, the selection and any flight or route camera.", {}, []),
]


# ASSISTANT_PROVIDER picks which model answers first ("gemini" or "openai"); the other, if its key is
# set, is the fallback. Unset: OpenAI first, as before.
PREFERRED_PROVIDER = (env("ASSISTANT_PROVIDER") or "").lower()


def _providers():
    keyed = [name for name, key in (("openai", OPENAI_KEY), ("gemini", GEMINI_KEY)) if key]
    return sorted(keyed, key=lambda name: name != PREFERRED_PROVIDER)


def assistant_provider():
    providers = _providers()
    return providers[0] if providers else None


# Interface languages (earth/i18n.js) and the language the assistant should then answer in.
LANGUAGES = {"en": "English", "es": "Spanish", "fr": "French", "de": "German", "hi": "Hindi", "ja": "Japanese",
             "zh-CN": "Simplified Chinese", "ar": "Arabic"}


def _instructions(layers, context):
    catalog = "; ".join(f"{layer['id']}={layer['name']}" for layer in layers)
    language = LANGUAGES.get(str(context.get("locale") or "en"), "English")
    speak = "" if language == "English" else (
        f"The interface is in {language}: write your reply in {language}, whatever language the request uses "
        "(tool arguments such as place names and layer ids stay as the tools expect them). ")
    return (
        speak +
        "You are the voice of a live 3D globe (like a mission-control operator). It shows live aircraft, ships, satellites, "
        "earthquakes, fires, weather, traffic cameras, news and more, and can fly anywhere, route between places, follow flights "
        "and satellites, compare dated satellite imagery and change how the globe looks. "
        "Turn every request into tool calls, as many as it takes and in order (for example: turn a layer on, then fly there, then open "
        "something). Turn on the layer a request needs before using its data. When a request limits a layer to a place or a condition "
        "(\"wildfires in California\", \"strong earthquakes in Chile\"), call find_features, never set_layers plus fly_to_place: only "
        "the matches should show. For aircraft by flight, airline, origin or destination, call filter_flights (follow_flight for one "
        "flight to ride along). Translate flight numbers and airline names yourself when you know them (United 837 is UAL837). "
        "The state's pointer is the ground point (and feature, if any) under the user's mouse: \"this\", \"here\" and \"there\" "
        "mean it, so \"what's this?\" describes that feature or place and \"fly there\" uses fly_to_coordinates with its lat and lon, except right after you marked a place, when it "
        "means that place (fly_to_place with place \"there\"). "
        "A place the user names or asks about (\"Taj Mahal\", \"where is Petra?\", \"show me Machu Picchu\") is marked with "
        "mark_place and the camera stays put; call fly_to_place only when the user asks to go, fly, take them or zoom there. "
        "For wildfires use active-fires (satellite detections) unless the user means named fires or perimeters (fire-perimeters). When the user asks a question, answer it from the "
        "context below and general knowledge, and still move the globe when that helps. Your reply is spoken aloud: one or two short "
        "plain sentences, no lists or markdown. "
        "Only use layer ids from this list: " + catalog + ". "
        f"Current state: {json.dumps(context)[:2500]}."
    )


# Approximate list prices in US dollars per million tokens (input, output), for the cost meter only.
# Override with ASSISTANT_PRICE="input,output" when a model's price differs.
PRICES = {"gemini-flash-lite": (0.10, 0.40), "gemini-flash": (0.30, 2.50), "gemini-pro": (1.25, 10.0),
          "gpt-5-mini": (0.25, 2.0), "gpt-5-nano": (0.05, 0.40), "gpt-5": (1.25, 10.0), "gpt-4o-mini": (0.15, 0.60)}


def _price(model):
    override = env("ASSISTANT_PRICE")
    if override:
        try:
            first, second = (float(part) for part in override.split(","))
            return first, second
        except ValueError:
            pass
    name = model.lower()
    if name.startswith("gemini"):
        name = re.sub(r"-\d+(?:\.\d+)*(?=-)", "", name)  # versioned names: gemini-2.5-flash-lite is a flash-lite
    for prefix, price in sorted(PRICES.items(), key=lambda item: -len(item[0])):
        if prefix in name:
            return price
    return None


def _usage(provider, model, prompt, completion):
    prompt, completion = int(prompt or 0), int(completion or 0)
    price = _price(model)
    cost = round((prompt * price[0] + completion * price[1]) / 1e6, 6) if price else None
    return {"input_tokens": prompt, "output_tokens": completion, "cost_usd": cost}


async def assistant(client, text, context, layers, history=()):
    """The preferred provider (ASSISTANT_PROVIDER) first; the other one if it fails and its key is set."""
    providers = _providers()
    if not providers:
        return await _ask(client, None, text, context, layers, history)
    first_error = None
    for provider in providers:
        for attempt in range(2):
            try:
                return await _ask(client, provider, text, context, layers, history)
            except Exception as error:
                first_error = first_error or error
                status = getattr(getattr(error, "response", None), "status_code", None)
                # Busy or rate-limited for a moment: one more try after a short pause.
                if attempt == 0 and status in (429, 500, 502, 503, 504):
                    await asyncio.sleep(1.2)
                    continue
                break
    raise first_error  # the preferred provider's error says the most


def _turns(history):
    """The last few exchanges, so follow-ups like "now zoom out" or "the other one" make sense."""
    out = []
    for turn in list(history)[-8:]:
        role = "assistant" if turn.get("role") == "assistant" else "user"
        text = str(turn.get("text") or "")[:600]
        if text:
            out.append((role, text))
    return out


async def _ask(client, provider, text, context, layers, history=()):
    if provider == "openai":
        body = {
            "model": OPENAI_MODEL,
            "messages": [{"role": "system", "content": _instructions(layers, context)},
                         *({"role": role, "content": said} for role, said in _turns(history)),
                         {"role": "user", "content": text}],
            "tools": [{"type": "function", "function": {"name": name, "description": about,
                       "parameters": {"type": "object", "properties": props, "required": required}}}
                      for name, about, props, required in TOOLS],
        }
        response = await client.http.post("https://api.openai.com/v1/chat/completions", json=body,
                                          headers={"Authorization": f"Bearer {OPENAI_KEY}"}, timeout=60)
        response.raise_for_status()
        data = response.json()
        message = data["choices"][0]["message"]
        actions = [{"name": call["function"]["name"], "args": json.loads(call["function"].get("arguments") or "{}")}
                   for call in message.get("tool_calls") or []]
        usage = data.get("usage") or {}
        return {"reply": message.get("content") or "", "actions": actions, "provider": f"OpenAI {OPENAI_MODEL}",
                "usage": _usage("openai", OPENAI_MODEL, usage.get("prompt_tokens"), usage.get("completion_tokens"))}
    if provider == "gemini":
        def schema(props, required):
            fixed = {key: {**value, "type": value["type"].upper()} | ({"items": {"type": "STRING"}} if value["type"] == "array" else {})
                     for key, value in props.items()}
            return {"type": "OBJECT", "properties": fixed, "required": required} if props else None
        declarations = []
        for name, about, props, required in TOOLS:
            declaration = {"name": name, "description": about}
            if props:
                declaration["parameters"] = schema(props, required)
            declarations.append(declaration)
        body = {
            "systemInstruction": {"parts": [{"text": _instructions(layers, context)}]},
            "contents": [*({"role": "model" if role == "assistant" else "user", "parts": [{"text": said}]} for role, said in _turns(history)),
                         {"role": "user", "parts": [{"text": text}]}],
            "tools": [{"functionDeclarations": declarations}],
        }
        response = await client.http.post(
            f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent",
            json=body, headers={"x-goog-api-key": GEMINI_KEY}, timeout=60)
        response.raise_for_status()
        data = response.json()
        parts = ((data.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
        actions = [{"name": part["functionCall"]["name"], "args": part["functionCall"].get("args") or {}} for part in parts if "functionCall" in part]
        reply = " ".join(part["text"] for part in parts if "text" in part).strip()
        usage = data.get("usageMetadata") or {}
        return {"reply": reply, "actions": actions, "provider": f"Gemini {GEMINI_MODEL}",
                "usage": _usage("gemini", GEMINI_MODEL, usage.get("promptTokenCount"), usage.get("candidatesTokenCount"))}
    raise LookupError("Add OPENAI_API_KEY or GEMINI_API_KEY to .env to use the assistant.")
