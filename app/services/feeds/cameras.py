from asyncio import gather
import json
import os
import re
from xml.etree import ElementTree

from app.services.feeds.geo import ais_ship_type, collect, json_data, point, safe_link, shape
from app.services.feeds.http import FeedError

HOUSTON_ENABLED = os.getenv("CCTV_HOUSTON_ENABLED", "").strip() == "1"
KING_COUNTY = "https://www5.kingcounty.gov/sdc/?Layer=trafficcamera_point"
TARKTEE = "https://tarktee.transpordiamet.ee"
TARKTEE_KEY = os.getenv("TARKTEE_API_KEY", "").strip()
TARKTEE_DOCS = f"{TARKTEE}/assets/datex/DATEX_II_Estonian_profile_Tark_Tee.pdf"
HOUSTON_TERMS = "https://traffic.houstontranstar.org/disclaimer.aspx"


async def king_county(client, *_):
    url = "https://services.arcgis.com/Ej0PsM5Aw677QF1W/arcgis/rest/services/TRAFFICCAMERA_POINT_2029/FeatureServer/0/query"
    parameters = {"where": "1=1", "outFields": "Location,ImageURL,Live,Owner,CurrentStatus", "f": "geojson", "outSR": 4326}
    data = json.loads(await client.read(url, parameters, max_bytes=1_000_000))
    if not isinstance(data.get("features"), list):
        raise FeedError("King County did not return a camera catalog.")
    features = []
    for row in data["features"]:
        props = row.get("properties") or {}
        if props.get("Live") != 1 or props.get("CurrentStatus") != "Active" or props.get("Owner") == "WSDOT":
            continue
        photo = str(props.get("ImageURL") or "").strip().replace("http://info.kingcounty.gov/", "https://info.kingcounty.gov/", 1)
        if photo.startswith("https://info.kingcounty.gov/transportation/"):
            features.append(shape(row.get("geometry"), props.get("Location"), "King County road camera",
                                  url=KING_COUNTY, photo=photo, Agency=props.get("Owner")))
    return collect(features), "King County Road Services traffic snapshots."


async def estonia(client, *_):
    headers = {"X-DATEX-API-KEY": TARKTEE_KEY, "Accept": "application/xml"}
    roots = await gather(*(client.read(f"{TARKTEE}/api/v1/datex/{name}", max_bytes=2_000_000, headers=headers)
                           for name in ("roadCameraLocations", "roadCameraImages")))
    locations, images = (ElementTree.fromstring(data) for data in roots)
    by_id = {item.get("id"): item for item in locations.findall(".//{*}predefinedLocation")
             if item.find(".//{*}latitude") is not None}
    features = []
    for view in images.findall(".//{*}trafficView"):
        reference = view.find(".//{*}linearPredefinedLocationReference")
        item = by_id.get(reference.get("id")) if reference is not None else None
        photo = (view.findtext(".//{*}urlLinkAddress") or "").strip()
        if item is None or not photo.startswith(f"{TARKTEE}/images/"):
            continue
        features.append(point(item.findtext(".//{*}longitude"), item.findtext(".//{*}latitude"),
                              item.findtext(".//{*}value") or item.get("id"), "Tarktee road weather camera",
                              url=TARKTEE, photo=photo))
    features = collect(features)
    if not features:
        raise FeedError("Tarktee supplied no camera locations with available frames.")
    return features, "Transpordiamet road-weather snapshots from Tarktee."


async def houston(client, *_):
    origin = "https://traffic.houstontranstar.org/"
    data = json.loads(await client.read(f"{origin}data/layers/cctvSnapshots_json.js", max_bytes=2_000_000))
    if not isinstance(data.get("cameras"), list):
        raise FeedError("Houston TranStar did not return a camera catalog.")
    features = []
    for row in data["cameras"]:
        id_ = str(row.get("id") or "")
        if re.fullmatch(r"[1-9][0-9]{2,4}", id_):
            features.append(point(row.get("lng"), row.get("lat"), row.get("location"), "Houston TranStar",
                                  url=f"{origin}cctv/transtar/", photo=f"https://www.houstontranstar.org/snapshots/cctv/{id_}.jpg"))
    return collect(features), "Houston TranStar traffic snapshots."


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


async def _baltic_metadata(client):
    """Name, type and length per MMSI. Ships send these less often than positions, so a stale or
    missing list only leaves vessels unnamed."""
    async def load():
        rows = json.loads(await client.read("https://meri.digitraffic.fi/api/ais/v1/vessels", headers=DIGITRAFFIC_HEADERS,
                                            max_bytes=40_000_000))
        table = {}
        for row in rows if isinstance(rows, list) else []:
            if not isinstance(row, dict) or not row.get("mmsi"):
                continue
            a, b = row.get("referencePointA"), row.get("referencePointB")
            length = a + b if isinstance(a, int) and isinstance(b, int) and 0 < a + b < 500 else None
            table[row["mmsi"]] = ((row.get("name") or "").strip() or None, ais_ship_type(row.get("shipType")), length,
                                  (row.get("destination") or "").strip() or None)
        return table

    try:
        return await client.cached(("baltic-vessel-metadata",), 6 * 3600, load)
    except FeedError:
        return {}


async def baltic_vessels(client, *_):
    from datetime import UTC, datetime

    origin = "https://meri.digitraffic.fi/api/ais/v1/locations"
    positions, metadata = await gather(client.read(origin, headers=DIGITRAFFIC_HEADERS), _baltic_metadata(client))
    positions = json.loads(positions)
    cutoff = datetime.now(UTC).timestamp() - 1800
    rows = []
    for item in positions["features"]:
        props = item.get("properties") or {}
        mmsi = props.get("mmsi")
        timestamp = props.get("timestampExternal")
        if not isinstance(timestamp, (float, int)) or not cutoff <= timestamp / 1000 <= 4_102_444_800:
            continue
        name, kind, length, destination = metadata.get(mmsi, (None, None, None, None))
        heading = props.get("heading")
        rows.append(shape(item.get("geometry"), name or f"Vessel {mmsi}", f"{kind or 'Vessel'} · Fintraffic AIS report",
            url="https://www.digitraffic.fi/en/marine-traffic/",
            **{"MMSI": mmsi, "Ship type": kind, "Length (m)": length, "Destination": destination,
               "Speed (kt)": props.get("sog"), "Course (°)": props.get("cog"),
               "Heading (°)": heading if isinstance(heading, (int, float)) and 0 <= heading < 360 else None,
               "Observed at": datetime.fromtimestamp(timestamp / 1000, UTC).isoformat()}))
    return collect(rows), "AIS reports from the last 30 minutes in Fintraffic’s receiver area."


DGT_CAMERAS = "https://nap.dgt.es/datex2/v3/dgt/DevicePublication/camaras_datex2_v37.xml"


def _local(tag):
    return tag.rsplit("}", 1)[-1]


def dgt_devices(body):
    """Spain's DGT road cameras from its DATEX II v3 device publication. Tags are matched by local name:
    the namespace prefixes are the profile's own and have changed between versions."""
    root = ElementTree.fromstring(body)
    for device in root.iter():
        if _local(device.tag) != "device":
            continue
        values = {}
        for child in device.iter():
            name = _local(child.tag)
            if name not in values and child.text and child.text.strip():
                values[name] = child.text.strip()
        if values.get("typeOfDevice", "camera") != "camera":
            continue
        road, towards = values.get("roadName", ""), values.get("roadDestination", "")
        km, province = values.get("kilometerPoint"), (values.get("province") or "").title()
        title = f"{road} km {km}" if road and km else road or "DGT camera"
        where = " · ".join(part for part in (f"towards {towards.title()}" if towards else "", province) if part)
        yield point(values.get("longitude"), values.get("latitude"), title, f"DGT road camera · {where}".rstrip(" ·"),
            url="https://etraffic.dgt.es/etrafficWEB/", photo=values.get("deviceUrl"),
            **{"Road": road or None, "Kilometre": km, "Province": province or None,
               "Direction": values.get("tpegDirectionRoad"), "Camera": device.get("id"),
               "Updated": values.get("lastUpdateOfDeviceInformation")})


async def spain_dgt(client, *_):
    body = await client.read(DGT_CAMERAS, max_bytes=24_000_000)
    features = collect(dgt_devices(body))
    if not features:
        raise FeedError("DGT published no cameras.")
    return features, ("DGT (Spanish traffic authority) road camera stills, refreshed by DGT every few minutes. "
                      "Catalonia and the Basque Country run their own cameras.")

