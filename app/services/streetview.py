"""Google Street View: find the nearest panorama, at no cost.

Street View's metadata endpoint is not billed (Google documents metadata requests as "no charge"), so this
lookup never spends money. Viewing then goes through the Maps Embed API, also free, in the browser
(GOOGLE_STREET_VIEW_EMBED_KEY), or through a plain Google Maps link without any key. The billed Maps
JavaScript panorama that God's Eye View uses is not loaded. The server key (GOOGLE_MAPS_API_KEY) rides in
the query string, so no error carries the URL.
"""

import json
import math

import httpx

from app.services.feeds import optional
from app.services.feeds.http import FeedError

METADATA = "https://maps.googleapis.com/maps/api/streetview/metadata"
RADII = (50, 250)  # metres: a close look first, then a wider one


def maps_link(pano_id=None, lat=None, lon=None, heading=0):
    """A Google Maps link that opens Street View (Maps URLs: no key, no charge)."""
    params = {"api": "1", "map_action": "pano", "heading": str(round(heading) % 360)}
    params.update({"pano": pano_id} if pano_id else {"viewpoint": f"{lat:.6f},{lon:.6f}"})
    return "https://www.google.com/maps/@?" + str(httpx.QueryParams(params))


def _metres(a_lat, a_lon, b_lat, b_lon):
    r = math.radians
    h = math.sin(r(b_lat - a_lat) / 2) ** 2 + math.cos(r(a_lat)) * math.cos(r(b_lat)) * math.sin(r(b_lon - a_lon) / 2) ** 2
    return round(12_742_000 * math.asin(math.sqrt(h)))


def read_metadata(data, lat, lon):
    """The panorama from a metadata answer, None when there is none, FeedError for the rest."""
    status = data.get("status") if isinstance(data, dict) else None
    if status == "OK":
        where = data.get("location") or {}
        if not isinstance(where.get("lat"), (int, float)) or not isinstance(where.get("lng"), (int, float)) or not data.get("pano_id"):
            raise FeedError("Google sent a Street View answer Panopta cannot read.")
        return {"pano_id": str(data["pano_id"]), "lat": where["lat"], "lon": where["lng"], "date": data.get("date"),
                "copyright": data.get("copyright"), "distance_m": _metres(lat, lon, where["lat"], where["lng"]),
                "link": maps_link(str(data["pano_id"]))}
    if status in ("ZERO_RESULTS", "NOT_FOUND"):
        return None
    if status == "REQUEST_DENIED":
        raise FeedError("Google refused GOOGLE_MAPS_API_KEY for Street View: enable the Street View Static API on it "
                        "(metadata lookups are free).")
    if status == "OVER_QUERY_LIMIT":
        raise FeedError("Google is limiting Street View lookups for this key; try again shortly.")
    raise FeedError("Google sent a Street View answer Panopta cannot read.")


async def nearest(client, lat, lon):
    if not optional.GOOGLE_MAPS_KEY:
        raise FeedError("Finding the nearest panorama needs GOOGLE_MAPS_API_KEY with the Street View Static API enabled.")
    for radius in RADII:
        try:
            raw = await client.read(METADATA, {"location": f"{lat:.6f},{lon:.6f}", "radius": radius, "source": "outdoor",
                                               "key": optional.GOOGLE_MAPS_KEY}, max_bytes=64 * 1024)
        except httpx.HTTPStatusError as error:
            raise FeedError(f"Google Street View answered with an error ({error.response.status_code}).") from None
        except httpx.HTTPError:
            raise FeedError("Google Street View could not be reached.") from None
        try:
            data = json.loads(raw)
        except ValueError:
            raise FeedError("Google sent a Street View answer Panopta cannot read.") from None
        found = read_metadata(data, lat, lon)
        if found:
            return {**found, "radius_m": radius}
    return None
