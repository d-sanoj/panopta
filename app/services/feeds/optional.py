"""Layers that need a free account key. Each registers only when its key is in the environment."""

import json
import os

from app.services.feeds.geo import collect, finite, point

MAPILLARY_TOKEN = os.environ.get("MAPILLARY_CLIENT_TOKEN", "").strip()
OPENAQ_KEY = os.environ.get("OPENAQ_API_KEY", "").strip()
TOMTOM_KEY = os.environ.get("TOMTOM_API_KEY", "").strip()
# Google Map Tiles API key for Photorealistic 3D Tiles (proxied, never sent to the browser).
GOOGLE_MAPS_KEY = os.environ.get("GOOGLE_MAPS_API_KEY", "").strip()
# A second, browser-facing key (restricted by HTTP referrer in Google Cloud): 3D tiles load straight from
# Google in the browser, which is much faster than through this server.
GOOGLE_MAPS_BROWSER_KEY = os.environ.get("GOOGLE_MAPS_BROWSER_KEY", "").strip()
GOOGLE_STREET_VIEW_EMBED_KEY = os.environ.get("GOOGLE_STREET_VIEW_EMBED_KEY", "").strip()
# Cesium ion token for the same Google tiles through Cesium ion (asset 2275207). Sent to the browser.
CESIUM_ION_TOKEN = os.environ.get("CESIUM_ION_TOKEN", "").strip()


async def mapillary_images(client, lat, lon):
    half = 0.02
    params = {
        "access_token": MAPILLARY_TOKEN, "fields": "id,thumb_256_url,computed_geometry,geometry,captured_at,compass_angle",
        "bbox": f"{lon - half},{lat - half},{lon + half},{lat + half}", "limit": 400,
    }
    data = json.loads(await client.read("https://graph.mapillary.com/images", params))
    rows = []
    for item in data.get("data", []):
        geometry = item.get("computed_geometry") or item.get("geometry") or {}
        coordinates = geometry.get("coordinates") or [None, None]
        rows.append(point(coordinates[0], coordinates[1], f"Street image {item.get('id')}", "Mapillary",
                          url=f"https://www.mapillary.com/app/?pKey={item.get('id')}", photo=item.get("thumb_256_url"),
                          **{"Captured": item.get("captured_at") and __import__("datetime").datetime.fromtimestamp(
                              item["captured_at"] / 1000).date().isoformat(),
                             "Heading (°)": finite(item.get("compass_angle"))}))
    return collect(rows), "Mapillary street-level images within about 2 km of the map center (CC BY-SA)."


async def openaq_stations(client, lat, lon):
    params = {"coordinates": f"{lat:.4f},{lon:.4f}", "radius": 25000, "limit": 200}
    data = json.loads(await client.read("https://api.openaq.org/v3/locations", params, headers={"X-API-Key": OPENAQ_KEY}))
    rows = []
    for item in data.get("results", []):
        place = item.get("coordinates") or {}
        sensors = ", ".join(sorted({(sensor.get("parameter") or {}).get("displayName") or "" for sensor in item.get("sensors", [])} - {""}))
        latest = (item.get("datetimeLast") or {}).get("utc")
        rows.append(point(place.get("longitude"), place.get("latitude"), item.get("name") or "Air quality station",
                          (item.get("provider") or {}).get("name") or "OpenAQ",
                          url=f"https://explore.openaq.org/locations/{item.get('id')}",
                          **{"Measures": sensors or None, "Last report (UTC)": latest,
                             "Owner": (item.get("owner") or {}).get("name")}))
    return collect(rows), "OpenAQ monitoring locations within 25 km of the map center."
