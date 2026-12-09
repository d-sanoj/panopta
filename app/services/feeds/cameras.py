import json
import re

from app.services.feeds.geo import collect, json_data, point, safe_link, shape
from app.services.feeds.http import FeedError


async def drive_bc(client, *_):
    rows = await json_data(client, "https://www.drivebc.ca/api/webcams/")
    return collect(shape(row.get("location"), row.get("name"), row.get("region_name"), url="https://www.drivebc.ca/",
        photo=f"https://www.drivebc.ca/images/{int(row['id'])}.jpg",
        **{"Catalog update": row.get("last_update_modified"), "Stale flag": row.get("marked_stale")})
        for row in rows if row.get("is_on") and row.get("should_appear") and isinstance(row.get("id"), int)), "DriveBC public highway cameras."


async def calgary(client, *_):
    rows = await json_data(client, "https://data.calgary.ca/resource/k7p9-kppz.json", {"$limit": 500})
    result = []
    for row in rows:
        raw = (row.get("camera_url") or {}).get("url", "")
        url = raw.replace("http://trafficcam.calgary.ca/", "https://trafficcam.calgary.ca/", 1)
        result.append(shape(row.get("point"), row.get("camera_location"), "City of Calgary road camera",
            photo=url if url.startswith("https://trafficcam.calgary.ca/") else None,
            url="https://data.calgary.ca/Transportation-Transit/Traffic-Cameras/k7p9-kppz"))
    return collect(result), "Contains information licensed under the Open Government Licence – City of Calgary."


async def norway(client, *_):
    url = "https://ogckart-sn1.atlas.vegvesen.no/ogc/features/v1/collections/datex_3_1:CctvSimple/items"
    data = await json_data(client, url, {"limit": 1500, "f": "application/geo+json"})
    features = {}
    for row in data["features"]:
        p = row["properties"]
        image = p.get("stillImageUrl") or ""
        if not image.startswith("https://kamera.atlas.vegvesen.no/api/images/"):
            continue
        # About 150 cameras also stream live video; accept only the agency's own stream address.
        camera = str(p.get("cameraId") or "")
        video = f"https://kamera.vegvesen.no/public/{camera}/manifest.m3u8"
        live = (re.fullmatch(r"[A-Za-z0-9_-]{1,40}", camera) and str(p.get("videoEncodingStandard", "")).lower() == "hls"
            and p.get("videoUrl") == video and float(p.get("videoServiceLevel") or 0) > 0)
        # The feed lists some cameras twice, once with video and once without; keep the video record.
        if image in features and not live:
            continue
        features[image] = shape(row.get("geometry"), p.get("description"), p.get("orientationDescription"),
            photo=image, url="https://www.vegvesen.no/trafikk",
            **{"Live HLS": video if live else None, "Road": p.get("roadNumber"), "Updated": p.get("lastUpdateTime")})
    return collect(features.values()), "Norwegian Public Roads Administration road cameras. About 150 stream live video; the rest show stills."


async def toronto(client, *_):
    base = "https://opendata.toronto.ca/transportation/tmc/rescucameraimages"
    content = (await client.read(f"{base}/Data/tmcearthcameras.json", max_bytes=2_000_000)).decode("utf-8-sig")
    match = re.fullmatch(r"\s*jsonTMCEarthCamerasCallback\((.*)\)\s*;?\s*", content, re.S)
    if not match:
        raise FeedError("The Toronto camera catalog could not be read.")
    data = json.loads(match[1])
    return collect(point(row.get("Longitude"), row.get("Latitude"), row.get("Name"), "City of Toronto RESCU",
        photo=f"{base}/CameraImages/loc{row['Number']}.jpg", url="https://open.toronto.ca/dataset/traffic-cameras/")
        for row in data["Data"] if re.fullmatch(r"\d{1,8}", str(row.get("Number")))), "Open Government Licence – Toronto."


async def delaware(client, *_):
    data = await json_data(client, "https://tmc.deldot.gov/json/videocamera.json")
    return collect(point(row.get("lon"), row.get("lat"), row.get("title"), f"{row.get('county', '')} · public live camera",
        url="https://m.deldot.gov/TrafficCameras/index.shtml", **{"Live HLS": safe_link((row.get("urls") or {}).get("m3u8s"))})
        for row in data["videoCameras"] if row.get("enabled") and row.get("status") == "Active"), "DelDOT camera locations with official video links where available."

DIGITRAFFIC_HEADERS = {"Digitraffic-User": "GlobeWorkbench/0.1", "Accept": "application/json", "Accept-Encoding": "gzip"}


async def finland(client, *_):
    origin = "https://tie.digitraffic.fi/api/weathercam/v1/stations"
    catalog = json.loads(await client.read(origin, headers=DIGITRAFFIC_HEADERS))
    results = []
    for row in catalog["features"]:
        properties = row["properties"]
        preset = next((preset for preset in properties.get("presets", []) if preset.get("inCollection")), None)
        if not preset or not re.fullmatch(r"[A-Z0-9]{4,16}", str(preset.get("id", ""))):
            continue
        results.append(shape(row.get("geometry"), properties.get("name", "").replace("_", " "),
            "Fintraffic road weather camera", url="https://www.digitraffic.fi/en/road-traffic/",
            photo=f"https://weathercam.digitraffic.fi/{preset['id']}.jpg",
            **{"Catalog update": properties.get("dataUpdatedTime")}))
    return collect(results), "Fintraffic Digitraffic camera snapshots."


async def baltic_vessels(client, *_):
    from datetime import UTC, datetime

    origin = "https://meri.digitraffic.fi/api/ais/v1/locations"
    positions = json.loads(await client.read(origin, headers=DIGITRAFFIC_HEADERS))
    cutoff = datetime.now(UTC).timestamp() - 1800
    rows = []
    for item in positions["features"]:
        props = item.get("properties") or {}
        mmsi = props.get("mmsi")
        timestamp = props.get("timestampExternal")
        if not isinstance(timestamp, (float, int)) or not cutoff <= timestamp / 1000 <= 4_102_444_800:
            continue
        rows.append(shape(item.get("geometry"), f"Vessel {mmsi}", "Fintraffic AIS report",
            url="https://www.digitraffic.fi/en/marine-traffic/",
            **{"MMSI": mmsi, "Speed (kt)": props.get("sog"), "Course (°)": props.get("cog"),
               "Observed at": datetime.fromtimestamp(timestamp / 1000, UTC).isoformat()}))
    return collect(rows), "AIS reports from the last 30 minutes in Fintraffic’s receiver area."
