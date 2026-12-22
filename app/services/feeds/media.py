"""Live radio, video and camera feeds: Radio Browser, YouTube live search, NASA video, wildfire and
volcano cameras, national-park and Windy webcams. Keyed sources read their key from the environment."""

import json
import math
import os
import pathlib
import re
from time import time

from app.services.feeds.http import FeedError
from app.services.feeds.geo import collect, finite, json_data, point, safe_link

YOUTUBE_KEY = os.environ.get("YOUTUBE_API_KEY", "").strip()
NPS_KEY = os.environ.get("NPS_API_KEY", "").strip()
WINDY_KEY = os.environ.get("WINDY_API_KEY", "").strip()

# NASA's own ISS broadcasts on YouTube (exterior cameras, crew and space-to-ground audio).
ISS_STREAMS = ("ROboUHfPUrU", "M3HKLzjvKPc")


def _spread(lon, lat, index, total, turn=0.0, step=0.09):
    """Fan points out around a place (golden-angle spiral) so every one stays clickable."""
    if total <= 1:
        return lon, lat
    radius = step * math.sqrt(index + 0.5)
    angle = index * 2.399963 + turn
    return lon + radius * math.cos(angle) / max(0.2, math.cos(math.radians(lat))), lat + radius * math.sin(angle)


# --- Live radio (Radio Browser) -----------------------------------------------------------------
RADIO_SERVERS = ("de2", "de1", "fi1", "nl1", "at1")
RADIO_CODECS = {"MP3", "AAC", "AAC+", "OGG", "UNKNOWN"}
RADIO_MIN_STATIONS = 1000  # the geolocated https directory has about 20,000


RADIO_CACHE = pathlib.Path(__file__).resolve().parents[3] / ".cache" / "radio-stations.json"
RADIO_FIELDS = ("name", "url_resolved", "homepage", "favicon", "tags", "country", "state", "language", "codec",
                "bitrate", "hls", "lastcheckok", "votes", "geo_lat", "geo_long")


async def live_radio(client, *_):
    async def load():
        # The community mirrors are often briefly down, so the last good list is kept on disk and used
        # when it is under 12 hours old or when no mirror answers.
        saved = None
        if RADIO_CACHE.exists():
            try:
                saved = json.loads(RADIO_CACHE.read_text())
            except ValueError:
                saved = None
        # A saved list is only good if it is a real directory: an empty one came from a broken mirror.
        if saved and len(saved.get("stations") or []) < RADIO_MIN_STATIONS:
            saved = None
        if saved and time() - saved["at"] < 12 * 3600:
            return saved["stations"]
        for server in RADIO_SERVERS:
            try:
                response = await client.http.get(f"https://{server}.api.radio-browser.info/json/stations/search",
                    params={"hidebroken": "true", "has_geo_info": "true", "is_https": "true", "limit": 100000},
                    headers={"User-Agent": "Panopta/1.0"}, timeout=120)
                response.raise_for_status()
                stations = [{key: row.get(key) for key in RADIO_FIELDS} for row in response.json()]
                # Some mirrors answer 200 with an empty or truncated list (fi1 does); try the next one.
                if len(stations) < RADIO_MIN_STATIONS:
                    continue
                RADIO_CACHE.parent.mkdir(exist_ok=True)
                RADIO_CACHE.write_text(json.dumps({"at": time(), "stations": stations}))
                return stations
            except Exception:  # try the next mirror
                continue
        if saved:
            return saved["stations"]
        raise FeedError("No Radio Browser server answered.")
    stations = await client.cached(("radio-browser",), 12 * 3600, load)

    spots = {}
    for station in stations:
        url = station.get("url_resolved") or ""
        lon, lat = finite(station.get("geo_long")), finite(station.get("geo_lat"))
        if not url.startswith("https://") or station.get("lastcheckok") != 1 or lon is None or lat is None:
            continue
        if (station.get("codec") or "UNKNOWN") not in RADIO_CODECS and not station.get("hls"):
            continue
        spots.setdefault((round(lon, 3), round(lat, 3)), []).append(station)
    features = []
    for (x, y), items in spots.items():
        items.sort(key=lambda s: -(s.get("votes") or 0))
        for index, station in enumerate(items):
            px, py = _spread(x, y, index, len(items), 0, step=0.03)
            tags = [t.strip() for t in (station.get("tags") or "").split(",") if t.strip()][:4]
            bitrate = station.get("bitrate")
            favicon = station.get("favicon") or ""
            features.append(point(px, py, (station.get("name") or "Radio").strip(), f"Live radio · {station.get('country') or ''}",
                url=safe_link(station.get("homepage")), photo=favicon if favicon.startswith("https://") else None,
                **{"Live audio": url, "Genre": ", ".join(tags) or None, "Language": station.get("language") or None,
                   "Region": station.get("state") or None,
                   "Format": " · ".join(x for x in (station.get("codec"), f"{bitrate} kbps" if bitrate else None) if x) or None,
                   "Votes": station.get("votes") or None}))
    return collect(features), ("About 20,000 internet radio stations with a known location and a secure stream, from the "
        "community Radio Browser directory. Click one to listen. Streams belong to their stations.")


# --- YouTube live streams near the map center (free key) ---------------------------------------
async def youtube_live(client, lat, lon):
    found = await json_data(client, "https://www.googleapis.com/youtube/v3/search", {
        "part": "snippet", "type": "video", "eventType": "live", "location": f"{lat:.3f},{lon:.3f}",
        "locationRadius": "100km", "maxResults": 50, "key": YOUTUBE_KEY})
    ids = [item["id"]["videoId"] for item in found.get("items", []) if item.get("id", {}).get("videoId")]
    if not ids:
        return [], "No geotagged live streams within 100 km of the map center."
    details = await json_data(client, "https://www.googleapis.com/youtube/v3/videos", {
        "part": "snippet,recordingDetails", "id": ",".join(ids), "key": YOUTUBE_KEY})
    features = []
    for index, item in enumerate(details.get("items", [])):
        place = (item.get("recordingDetails") or {}).get("location") or {}
        x, y = finite(place.get("longitude")), finite(place.get("latitude"))
        exact = x is not None and y is not None
        if not exact:
            x, y = _spread(lon, lat, index, 50)
        snippet = item.get("snippet") or {}
        features.append(point(x, y, snippet.get("title"), f"YouTube live · {snippet.get('channelTitle', '')}",
            url=f"https://www.youtube.com/watch?v={item['id']}", photo=((snippet.get("thumbnails") or {}).get("medium") or {}).get("url"),
            **{"YouTube": item["id"], "Channel": snippet.get("channelTitle"),
               "Position": "Tagged by the streamer" if exact else "Not tagged; shown near the search center"}))
    return collect(features), "Live YouTube streams the API finds within 100 km of the map center (each search uses 100 of 10,000 daily quota units)."


# --- Wildfire cameras (ALERTCalifornia) --------------------------------------------------------
async def alertcalifornia(client, *_):
    data = await json_data(client, "https://cameras.alertcalifornia.org/public-camera-data/all_cameras-v3.json")
    cutoff = time() - 6 * 3600
    features = []
    for row in data.get("features", []):
        p = row.get("properties") or {}
        coords = (row.get("geometry") or {}).get("coordinates") or []
        ident = str(p.get("id") or "")
        if len(coords) < 2 or not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", ident) or (p.get("last_frame_ts") or 0) < cutoff:
            continue
        heading = finite(p.get("az_current"))
        features.append(point(coords[0], coords[1], p.get("name") or ident, f"Wildfire camera · {p.get('county', '').title()}, {p.get('state', '')}",
            url="https://ops.alertcalifornia.org/", photo=f"https://cameras.alertcalifornia.org/public-camera-data/{ident}/latest-frame.jpg",
            **{"Heading (°)": heading, "Field of view (°)": finite(p.get("fov")), "Sponsor": p.get("sponsor")}))
    return collect(features), "ALERTCalifornia wildfire cameras that sent a frame in the last 6 hours (UC San Diego)."


# --- Volcano cameras (USGS ash cams) -----------------------------------------------------------
async def volcano_cameras(client, *_):
    data = json.loads(await client.read("https://volcview.wr.usgs.gov/ashcam-api/webcamApi/webcams"))
    cutoff = time() - 2 * 86400
    features = []
    for cam in data.get("webcams", []):
        if (cam.get("lastImageTimestamp") or 0) < cutoff:
            continue
        features.append(point(cam.get("longitude"), cam.get("latitude"), cam.get("webcamName"), f"Volcano camera · {cam.get('vName') or ''}",
            url=safe_link(cam.get("externalUrl")) or "https://avo.alaska.edu/webcam", photo=safe_link(cam.get("currentMediumImageUrl")),
            **{"Volcano": cam.get("vName"), "Heading (°)": finite(cam.get("bearingDeg")), "Last image (UTC)": cam.get("lastImageDate")}))
    return collect(features), "USGS and FAA volcano cameras with an image from the last 2 days."


# --- National park webcams (free key) ----------------------------------------------------------
async def nps_webcams(client, *_):
    data = await json_data(client, "https://developer.nps.gov/api/v1/webcams", {"limit": 500, "api_key": NPS_KEY})
    features = []
    for cam in data.get("data", []):
        if str(cam.get("status", "Active")).lower() != "active":
            continue
        image = next((safe_link(i.get("url")) for i in cam.get("images") or [] if i.get("url")), None)
        parks = ", ".join(p.get("fullName", "") for p in cam.get("relatedParks") or []) or None
        features.append(point(cam.get("longitude"), cam.get("latitude"), cam.get("title"),
            f"National Park webcam{' · streaming' if cam.get('isStreaming') else ''}", url=safe_link(cam.get("url")), photo=image,
            **{"Park": parks, "Streaming": bool(cam.get("isStreaming")), "About": (cam.get("description") or "")[:300] or None}))
    return collect(features), "US National Park Service webcams. Streaming cameras play on the park's page."


# --- Windy webcams near the map center (free key) ----------------------------------------------
async def windy_webcams(client, lat, lon):
    data = json.loads(await client.read("https://api.windy.com/webcams/api/v3/webcams",
        {"nearby": f"{lat:.3f},{lon:.3f},100", "limit": 50, "include": "images,location,player,urls"},
        headers={"x-windy-api-key": WINDY_KEY}))
    features = []
    for cam in data.get("webcams", []):
        place = cam.get("location") or {}
        images = (cam.get("images") or {}).get("current") or {}
        player = cam.get("player") or {}
        features.append(point(place.get("longitude"), place.get("latitude"), cam.get("title"),
            f"Windy webcam · {place.get('city') or ''}", url=safe_link(((cam.get("urls") or {}).get("detail"))) or "https://www.windy.com/webcams",
            photo=safe_link(images.get("preview")),
            **{"Live embed": safe_link(player.get("live")), "Timelapse embed": safe_link(player.get("day")),
               "Country": place.get("country"), "Status": cam.get("status")}))
    return collect(features), "Windy webcams within 100 km of the map center. Free-tier images expire after 10 minutes; reopen the card to refresh."
