"""Save API keys to the project's .env and test them against their providers.

Only for the machine the server runs on: the routes refuse anything that is not a loopback request for a
localhost page (see controllers/globe.py). Values are never logged or sent anywhere except to the
provider the key belongs to, during a test.
"""

import os
import re
import stat
from pathlib import Path

import httpx

from app.services.keys import KEYS

ENV_FILE = Path(__file__).resolve().parents[2] / ".env"
NAMES = {key.env for key in KEYS} | {"SENTINEL_HUB_CLIENT_SECRET", "OPENSKY_CLIENT_SECRET"}
VALUE = re.compile(r"^[\x21-\x7e]{1,512}$")  # printable ASCII, no spaces, quotes are checked below


class KeyError_(ValueError):
    """The key name or value is not acceptable."""


def check(name, value):
    if name not in NAMES:
        raise KeyError_("That is not a key this app uses.")
    if value and (not VALUE.match(value) or any(char in value for char in "\"'`\\")):
        raise KeyError_("Paste the key on its own: no spaces, quotes or line breaks.")


def save(name, value):
    """Set (or with an empty value, remove) one line in .env, keeping every other line as it is."""
    check(name, value)
    lines = ENV_FILE.read_text().splitlines() if ENV_FILE.exists() else []
    pattern = re.compile(rf"^\s*(export\s+)?{re.escape(name)}\s*=")
    kept = [line for line in lines if not pattern.match(line)]
    if value:
        kept.append(f"{name}={value}")
    temporary = ENV_FILE.with_suffix(".tmp")
    temporary.write_text("\n".join(kept) + "\n")
    os.chmod(temporary, stat.S_IRUSR | stat.S_IWUSR)  # only the owner can read keys
    temporary.replace(ENV_FILE)
    # Visible to code that reads the environment on each request at once; modules that read it at start-up
    # pick it up after a restart.
    if value:
        os.environ[name] = value
    else:
        os.environ.pop(name, None)


def _value(name, supplied):
    return supplied or os.environ.get(name, "").strip()


# name → (method, url, headers, params) built from the value. Headers are preferred over query strings
# so values do not end up in any URL log.
def _probe(name, value):
    if name == "CESIUM_ION_TOKEN":
        return "GET", "https://api.cesium.com/v1/assets/1/endpoint", {"Authorization": f"Bearer {value}"}, None
    if name == "GEMINI_API_KEY":
        return "GET", "https://generativelanguage.googleapis.com/v1beta/models", {"x-goog-api-key": value}, {"pageSize": 1}
    if name in ("OPENAI_API_KEY", "OPENAI_REALTIME_API_KEY"):
        return "GET", "https://api.openai.com/v1/models", {"Authorization": f"Bearer {value}"}, None
    if name in ("GOOGLE_MAPS_API_KEY", "GOOGLE_MAPS_BROWSER_KEY"):
        return "GET", "https://tile.googleapis.com/v1/3dtiles/root.json", {"X-Goog-Api-Key": value, "Referer": "http://localhost:4173/"}, None
    if name == "YOUTUBE_API_KEY":
        return "GET", "https://www.googleapis.com/youtube/v3/i18nLanguages", {"X-Goog-Api-Key": value}, {"part": "snippet", "hl": "en"}
    if name == "FIRMS_MAP_KEY":
        return "GET", f"https://firms.modaps.eosdis.nasa.gov/mapserver/mapkey_status/?MAP_KEY={value}", {}, None
    if name == "TOMTOM_API_KEY":
        return "GET", "https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json", {}, {"point": "52.41,4.84", "key": value}
    if name == "WINDY_API_KEY":
        return "GET", "https://api.windy.com/webcams/api/v3/webcams", {"x-windy-api-key": value}, {"limit": 1}
    if name == "OPENAQ_API_KEY":
        return "GET", "https://api.openaq.org/v3/locations", {"X-API-Key": value}, {"limit": 1}
    if name == "PURPLEAIR_API_KEY":
        return "GET", "https://api.purpleair.com/v1/keys", {"X-API-Key": value}, None
    if name == "EBIRD_API_KEY":
        return "GET", "https://api.ebird.org/v2/ref/region/list/country/world", {"X-eBirdApiToken": value}, None
    if name == "OPENCHARGEMAP_API_KEY":
        return "GET", "https://api.openchargemap.io/v3/poi", {"X-API-Key": value}, {"maxresults": 1, "latitude": 51.5, "longitude": -0.1}
    if name == "NPS_API_KEY":
        return "GET", "https://developer.nps.gov/api/v1/parks", {"X-Api-Key": value}, {"limit": 1}
    if name == "EIA_API_KEY":
        return "GET", "https://api.eia.gov/v2/", {}, {"api_key": value}
    if name == "MAPILLARY_CLIENT_TOKEN":
        return "GET", "https://graph.mapillary.com/images", {"Authorization": f"OAuth {value}"}, {"limit": 1, "bbox": "13.40,52.51,13.41,52.52", "fields": "id"}
    if name == "GFW_API_TOKEN":
        return "GET", "https://gateway.api.globalfishingwatch.org/v3/vessels/search", {"Authorization": f"Bearer {value}"}, {"query": "maersk", "datasets[0]": "public-global-vessel-identity:latest", "limit": 1}
    if name == "WORLDNEWSAPI_KEY":
        return "GET", "https://api.worldnewsapi.com/search-news", {"x-api-key": value}, {"text": "earth", "number": 1}
    if name == "LL2_API_TOKEN":
        return "GET", "https://ll.thespacedevs.com/2.3.0/launches/upcoming/", {"Authorization": f"Token {value}"}, {"limit": 1}
    if name == "OPENCELLID_API_KEY":
        return "GET", "https://opencellid.org/cell/getInArea", {}, {"key": value, "BBOX": "52.51,13.40,52.52,13.41", "format": "json", "limit": 1}
    return None


async def _pair_token(client, url, client_id, secret):
    response = await client.post(url, data={"grant_type": "client_credentials", "client_id": client_id, "client_secret": secret}, timeout=12)
    return response.status_code


async def test(client, name, supplied=None):
    """{ok: bool|None, message} — None when there is no online check for this key."""
    check(name, supplied or "")
    value = _value(name, supplied)
    if not value:
        return {"ok": False, "message": "No value to test. Paste the key first."}
    try:
        if name in ("OPENSKY_CLIENT_ID", "OPENSKY_CLIENT_SECRET"):
            client_id, secret = (value, os.environ.get("OPENSKY_CLIENT_SECRET", "")) if name.endswith("ID") else (os.environ.get("OPENSKY_CLIENT_ID", ""), value)
            if not client_id or not secret:
                return {"ok": None, "message": "Save both OPENSKY_CLIENT_ID and OPENSKY_CLIENT_SECRET, then test."}
            status = await _pair_token(client, "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token", client_id, secret)
        elif name in ("SENTINEL_HUB_CLIENT_ID", "SENTINEL_HUB_CLIENT_SECRET"):
            client_id, secret = (value, os.environ.get("SENTINEL_HUB_CLIENT_SECRET", "")) if name.endswith("ID") else (os.environ.get("SENTINEL_HUB_CLIENT_ID", ""), value)
            if not client_id or not secret:
                return {"ok": None, "message": "Save both the client id and the client secret, then test."}
            status = await _pair_token(client, "https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token", client_id, secret)
        else:
            probe = _probe(name, value)
            if probe is None:
                return {"ok": None, "message": "This key has no online check. It is used the next time its layer loads."}
            method, url, headers, params = probe
            response = await client.request(method, url, headers=headers, params=params, timeout=12)
            status = response.status_code
    except httpx.HTTPError:
        return {"ok": None, "message": "The provider did not answer. Check the network and try again."}
    if 200 <= status < 300:
        return {"ok": True, "message": "The provider accepted this key."}
    if status == 429:
        return {"ok": None, "message": "The provider is rate limiting right now; the key may still be fine."}
    if status in (401, 403):
        return {"ok": False, "message": "The provider rejected this key (wrong value, or the API is not enabled for it)."}
    return {"ok": False, "message": f"The provider answered {status}."}
