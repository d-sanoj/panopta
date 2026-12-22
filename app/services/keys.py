"""Every API key the app can use: its environment variable, cost, what it unlocks and where to get it.

The browser reads this list (never the values) to show which features are on, and what each key adds.
"""

import os
from dataclasses import asdict, dataclass

# Cost tiers, cheapest first.
FREE_KEY = "Free key"
FREE_PERSONAL = "Free for personal use"
# The Gemini API has a free tier with rate limits; past it, use is billed.
METERED_FREE_TIER = "Metered (free tier with rate limits)"
# Google Maps Platform replaced its $200 monthly credit with free monthly usage caps per SKU (March 2025).
METERED = "Metered (free monthly usage cap)"
# OpenAI's API has no free tier: usage is paid from prepaid credits.
PAID_PER_USE = "Paid per use (prepaid credits)"
PAID = "Paid"


@dataclass(frozen=True)
class Key:
    env: str
    provider: str
    tier: str
    unlocks: str
    signup: str
    group: str
    browser: bool = False  # True when the value has to reach the browser (Cesium ion tokens do)


KEYS: tuple[Key, ...] = (
    # 3D and imagery
    Key("CESIUM_ION_TOKEN", "Cesium ion", FREE_PERSONAL,
        "Cesium World Terrain (sharper global terrain), Cesium OSM Buildings (3D buildings worldwide) and Google "
        "Photorealistic 3D Tiles through ion's free allowance.", "https://ion.cesium.com/signup", "3D and imagery", browser=True),
    Key("GOOGLE_MAPS_API_KEY", "Google Maps Platform (Map Tiles API)", METERED,
        "Google Photorealistic 3D Tiles direct (proxied, key stays on the server); with the Street View Static API enabled, "
        "Street View opens on the nearest panorama (free metadata lookups); with Places, Google place search.",
        "https://console.cloud.google.com/google/maps-apis/", "3D and imagery"),
    Key("GOOGLE_MAPS_BROWSER_KEY", "Google Maps Platform browser key (Map Tiles API)", METERED,
        "The fastest photorealistic 3D: tiles stream straight from Google in the browser. Restrict the key to your "
        "site's address (HTTP referrers) and to the Map Tiles API in Google Cloud, since the browser can see it.",
        "https://console.cloud.google.com/google/maps-apis/", "3D and imagery", browser=True),
    Key("GOOGLE_STREET_VIEW_EMBED_KEY", "Google Maps Embed API", "No usage charge",
        "Interactive Street View in the map’s camera panel. Enable Maps Embed API in a billing-enabled project, "
        "then restrict this browser key to your site and to Maps Embed API.",
        "https://developers.google.com/maps/documentation/embed/get-api-key", "3D and imagery", browser=True),
    Key("PLANET_API_KEY", "Planet (Education and Research or trial)", PAID,
        "Planet monthly basemaps (4.77 m PlanetScope mosaics) in the imagery time machine; needs basemap access on the account.", "https://www.planet.com/", "3D and imagery"),
    Key("SENTINEL_HUB_CLIENT_ID", "Copernicus Data Space (Sentinel Hub)", FREE_KEY,
        "Sentinel-2 at 10 m on any date, in true colour, false colour, burn scars and NDVI, plus Sentinel-1 radar that sees "
        "through cloud, in the imagery time machine. Pair with SENTINEL_HUB_CLIENT_SECRET.", "https://dataspace.copernicus.eu/", "3D and imagery"),
    Key("SENTINEL_HUB_CLIENT_SECRET", "Copernicus Data Space (Sentinel Hub)", FREE_KEY,
        "The secret that goes with SENTINEL_HUB_CLIENT_ID (create an OAuth client under your account's Sentinel Hub settings).",
        "https://shapps.dataspace.copernicus.eu/dashboard/#/account/settings", "3D and imagery"),
    Key("MAPILLARY_CLIENT_TOKEN", "Mapillary", FREE_KEY, "Street-level photos near the camera.",
        "https://www.mapillary.com/dashboard/developers", "3D and imagery"),
    Key("OPENAI_REALTIME_API_KEY", "OpenAI Realtime", PAID_PER_USE,
        "Optional local realtime voice and map tools. The long-lived key stays on the server.",
        "https://platform.openai.com/api-keys", "Assistant"),
    # Air, sea and space
    Key("OPENSKY_CLIENT_ID", "OpenSky Network", FREE_KEY,
        "Worldwide aircraft refreshed every 90 s instead of every 20 min. Pair with OPENSKY_CLIENT_SECRET.",
        "https://opensky-network.org/my-opensky/account", "Air, sea and space"),
    Key("OPENSKY_CLIENT_SECRET", "OpenSky Network", FREE_KEY, "The secret that goes with OPENSKY_CLIENT_ID (API client on your account page).",
        "https://opensky-network.org/my-opensky/account", "Air, sea and space"),
    Key("GFW_API_TOKEN", "Global Fishing Watch", FREE_KEY, "Fishing activity and vessel tracks.",
        "https://globalfishingwatch.org/our-apis/", "Air, sea and space"),
    Key("LL2_API_TOKEN", "The Space Devs (Launch Library 2)", PAID,
        "More than 15 launch-schedule requests an hour (the keyless limit).", "https://thespacedevs.com/", "Air, sea and space"),
    Key("SDR_AIRCRAFT_URL", "Your own ADS-B receiver", "Your hardware",
        "Aircraft from your dump1090/readsb receiver (a private-network URL, not a key).", "https://github.com/wiedehopf/readsb",
        "Air, sea and space"),
    # Hazards and weather
    Key("FIRMS_MAP_KEY", "NASA FIRMS", FREE_KEY,
        "Active fires from the FIRMS API (VIIRS and MODIS, near real time) instead of the public 24 h files.",
        "https://firms.modaps.eosdis.nasa.gov/api/map_key/", "Hazards and weather"),
    Key("OPENAQ_API_KEY", "OpenAQ", FREE_KEY, "Air-quality monitoring stations near the camera.",
        "https://explore.openaq.org/register", "Hazards and weather"),
    Key("PURPLEAIR_API_KEY", "PurpleAir", FREE_KEY, "Low-cost air sensors near the camera.",
        "https://develop.purpleair.com/", "Hazards and weather"),
    Key("RELIEFWEB_APPNAME", "ReliefWeb (UN OCHA)", "Free app name", "Ongoing disasters worldwide.",
        "https://apidoc.reliefweb.int/parameters#appname", "Hazards and weather"),
    # Traffic and cameras
    Key("TOMTOM_API_KEY", "TomTom", FREE_KEY, "Live traffic flow on roads, and real speeds in the traffic simulation.",
        "https://developer.tomtom.com/", "Traffic and cameras"),
    Key("WINDY_API_KEY", "Windy Webcams", FREE_KEY, "Tens of thousands of webcams worldwide.",
        "https://api.windy.com/keys", "Traffic and cameras"),
    Key("YOUTUBE_API_KEY", "YouTube Data API", FREE_KEY, "Live YouTube streams near the camera.",
        "https://console.cloud.google.com/apis/library/youtube.googleapis.com", "Traffic and cameras"),
    Key("NPS_API_KEY", "US National Park Service", FREE_KEY, "National park webcams.",
        "https://www.nps.gov/subjects/developer/get-started.htm", "Traffic and cameras"),
    Key("WI511_API_KEY", "511 Wisconsin", FREE_KEY, "Wisconsin traffic cameras with live video.",
        "https://511wi.gov/developers/doc", "Traffic and cameras"),
    Key("GA511_API_KEY", "511 Georgia", FREE_KEY, "Georgia traffic cameras with live video.",
        "https://511ga.org/developers/doc", "Traffic and cameras"),
    Key("LA511_API_KEY", "511 Louisiana", FREE_KEY, "Louisiana traffic cameras with live video.",
        "https://www.511la.org/developers/doc", "Traffic and cameras"),
    Key("ON511_API_KEY", "Ontario 511", FREE_KEY, "Ontario traffic cameras with live video.",
        "https://511on.ca/developers/doc", "Traffic and cameras"),
    Key("TARKTEE_API_KEY", "Tark Tee DATEX II", "Registration required", "Estonian road-weather camera snapshots.",
        "https://tarktee.transpordiamet.ee/assets/datex/DATEX_II_Estonian_profile_Tark_Tee.pdf", "Traffic and cameras"),
    # News and AI
    Key("LIVEUAMAP_API_KEY", "Liveuamap", PAID, "Conflict events mapped by Liveuamap in the last day. Reads at most every 5 minutes and LIVEUAMAP_DAILY_READS a day (default 300).",
        "https://liveuamap.com/promo/api", "News and AI"),
    Key("WORLDNEWSAPI_KEY", "World News API", FREE_KEY, "Local news headlines placed on the map by country and city.",
        "https://worldnewsapi.com/", "News and AI"),
    Key("OPENAI_API_KEY", "OpenAI", PAID_PER_USE, "The globe assistant: type or speak (\"show fires in California\", \"follow UAL123\") and it flies, toggles layers and compares imagery. Model: OPENAI_MODEL, default gpt-5-mini.",
        "https://platform.openai.com/api-keys", "News and AI"),
    Key("GEMINI_API_KEY", "Google Gemini", METERED_FREE_TIER, "The same assistant through Gemini (also the fallback when OpenAI refuses). Model: GEMINI_MODEL, default gemini-3.1-flash-lite (the cheapest open to new accounts).",
        "https://aistudio.google.com/apikey", "News and AI"),
    # Sensors and places
    Key("WORLDPOP_API_KEY", "WorldPop", FREE_KEY, "Higher rate limits for population counts around a place (they work without a key at a lower limit).",
        "https://api.worldpop.org/", "Sensors and places"),
    Key("EBIRD_API_KEY", "eBird", FREE_KEY, "Recent bird sightings near the camera.", "https://ebird.org/api/keygen", "Sensors and places"),
    Key("OPENCHARGEMAP_API_KEY", "Open Charge Map", FREE_KEY, "EV chargers near the camera.",
        "https://openchargemap.org/site/develop/api", "Sensors and places"),
    Key("OPENCELLID_API_KEY", "OpenCelliD", FREE_KEY, "Cell towers near the camera.", "https://opencellid.org/register",
        "Sensors and places"),
    Key("EIA_API_KEY", "US Energy Information Administration", FREE_KEY, "US grid demand without the shared demo key's limit.",
        "https://www.eia.gov/opendata/register.php", "Sensors and places"),
    Key("OPENAIP_API_KEY", "openAIP", FREE_KEY, "Airspace worldwide as 3D volumes (US airspace works without it).",
        "https://www.openaip.net/", "Traffic and cameras"),
    Key("TRANSITLAND_API_KEY", "Transitland", FREE_KEY, "More bus routes, from operator timetables the open catalog lacks.",
        "https://www.transit.land/documentation#signing-up-for-an-api-key", "Traffic and cameras"),
)


def configured(env: str) -> bool:
    return bool(os.environ.get(env, "").strip())


def key_status() -> list[dict]:
    return [{**asdict(key), "configured": configured(key.env)} for key in KEYS]
