import asyncio
from datetime import UTC, datetime, timedelta
from io import BytesIO
import re
from urllib.parse import quote
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile

import httpx

from app.services.feeds.geo import collect, finite, json_data, point, safe_link, shape
from app.services.feeds.http import FeedError


async def nsw_cameras(client, *_):
    data = await json_data(client, "https://data.livetraffic.com/cameras/traffic-cam.json")
    return collect(shape(row.get("geometry"), row["properties"].get("title"), "Transport for NSW public road camera",
        photo=row["properties"].get("href"), url="https://www.livetraffic.com/") for row in data["features"]), "Transport for NSW, Live Traffic NSW."


async def hong_kong_cameras(client, *_):
    endpoint = "https://static.data.gov.hk/td/traffic-snapshot-images/code/Traffic_Camera_Locations_En.xml"
    xml = ET.fromstring(await client.read(endpoint))
    if xml.tag != "image-list":
        raise FeedError("Hong Kong camera catalog was not an image list.")
    return collect(point(row.findtext("longitude"), row.findtext("latitude"), row.findtext("description"),
        row.findtext("district") or "Hong Kong Transport Department",
        photo=row.findtext("url"), url="https://data.gov.hk/en-data/dataset/hk-td-tis_2-traffic-snapshot-images")
        for row in xml.findall("image")), "Public road snapshots courtesy of Hong Kong Transport Department."


async def aviation_weather(client, lat, lon):
    bounds = f"{max(-85, lat - 3)},{max(-180, lon - 3)},{min(85, lat + 3)},{min(180, lon + 3)}"
    try:
        data = await json_data(client, "https://aviationweather.gov/api/data/metar", {"bbox": bounds, "format": "json"})
    except ValueError:
        return [], "No airport reports returned in this area."
    return collect(point(row.get("lon"), row.get("lat"), row.get("name") or row.get("icaoId"), row.get("rawOb"),
         url="https://aviationweather.gov/", **{"Station": row.get("icaoId"), "Temperature (°C)": row.get("temp"),
         "Wind (kt)": row.get("wspd"), "Wind direction (°)": row.get("wdir"), "Report time": row.get("reportTime")})
        for row in data), "Measured METAR observations in the area around the map center."


def bbox(lat, lon, margin):
    return ",".join(str(value) for value in (max(-180, lon - margin), max(-85, lat - margin), min(180, lon + margin), min(85, lat + margin)))


async def street_photos(client, lat, lon):
    data = await json_data(client, "https://api.panoramax.xyz/api/search", {"bbox": bbox(lat, lon, 0.13), "limit": 45})
    features = []
    for row in data["features"]:
        p = row.get("properties") or {}
        license_link = next((link.get("href") for link in row.get("links", []) if link.get("rel") == "license"), None)
        thumbnail = next((entry.get("href") for name, entry in (row.get("assets") or {}).items()
            if name in {"thumb", "thumbnail", "sd"} and safe_link(entry.get("href"))), None)
        view = f"https://api.panoramax.xyz/?focus=pic&pic={quote(row['id'])}"
        credit = ", ".join(item.get("name", "") for item in row.get("providers", []) if isinstance(item, dict))
        features.append(shape(row.get("geometry"), "Panoramax street photo", "Contributor imagery", photo=thumbnail if credit else None,
            url=view, **{"Taken": p.get("datetime"), "Image license": license_link, "Credit": credit}))
    return collect(features), "Public federated images within about 0.13° of the center. The viewer lists each image’s attribution."


async def scenes(client, lat, lon):
    start = (datetime.now(UTC) - timedelta(days=21)).date().isoformat()
    data = await json_data(client, "https://earth-search.aws.element84.com/v1/search", {
        "collections": "sentinel-2-l2a", "bbox": bbox(lat, lon, 0.35), "limit": 18, "datetime": f"{start}T00:00:00Z/..",
    })
    features = []
    for row in data["features"]:
        p = row["properties"]
        browse = row.get("assets", {}).get("thumbnail", {}) or row.get("assets", {}).get("preview", {})
        features.append(shape(row["geometry"], f"Sentinel-2 · {str(p.get('datetime', ''))[:10]}", row["id"],
            photo=browse.get("href"), url=f"https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/{quote(row['id'])}",
            **{"Cloud cover (%)": p.get("eo:cloud_cover"), "Acquired": p.get("datetime"), "Platform": p.get("platform")}))
    return collect(features), "Nearby Sentinel-2 scene footprints and preview links, from the last 21 days."


async def news(client, *_):
    manifest = (await client.read("https://data.gdeltproject.org/gdeltv2/lastupdate.txt", max_bytes=12000)).decode()
    match = re.search(r"/gdeltv2/(\d{14}\.export\.CSV\.zip)\s", manifest)
    if not match:
        raise FeedError("GDELT file manifest is unavailable.")
    # The manifest sometimes leads the archive by a batch or two. Only a missing file merits another request.
    latest = datetime.strptime(match[1][:14], "%Y%m%d%H%M%S").replace(tzinfo=UTC)
    for lag in range(3):
        stamp = latest - timedelta(minutes=15 * lag)
        try:
            binary = await client.read(f"https://data.gdeltproject.org/gdeltv2/{stamp:%Y%m%d%H%M%S}.export.CSV.zip", max_bytes=3_000_000)
            break
        except httpx.HTTPStatusError as error:
            if error.response.status_code != 404 or lag == 2:
                raise
    try:
        with ZipFile(BytesIO(binary)) as bundle:
            [entry] = bundle.infolist()
            if entry.file_size > 8_000_000:
                raise FeedError("GDELT event archive exceeded its size limit.")
            content = bundle.read(entry).decode("utf-8", "replace")
    except (BadZipFile, ValueError) as error:
        raise FeedError("GDELT returned an invalid event archive.") from error
    features = []
    seen = set()
    for record in content.splitlines():
        fields = record.split("\t")
        if len(fields) != 61 or not fields[52] or not safe_link(fields[60]):
            continue
        key = (fields[52], fields[60])
        if key in seen:
            continue
        seen.add(key)
        event = point(fields[57], fields[56], fields[52], "Media-reported GDELT event", url=fields[60],
            **{"Event code": fields[26], "Source timestamp (UTC)": fields[59], "Reported mentions": fields[31]})
        if event:
            features.append(event)
    status = "Older fallback" if lag else "Latest"
    return features[:500], f"{status} GDELT 15-minute event batch ({stamp:%Y-%m-%d %H:%M} UTC). Pins represent geocoded reporting and may be approximate."


async def jtwc(client, *_):
    origin = "https://www.metoc.navy.mil/jtwc"
    payload = (await client.read(f"{origin}/rss/jtwc.rss", max_bytes=150000)).decode("utf-8", "replace")
    products = list(dict.fromkeys(re.findall(r"/jtwc/products/((?:wp|io|sh|ep|cp)\d{4})\.tcw\b", payload, re.I)))[:12]
    if "<rss" not in payload:
        raise FeedError("JTWC did not return its warning feed.")

    async def warning(code):
        text = (await client.read(f"{origin}/products/{code}.tcw", max_bytes=100000)).decode("ascii", "replace")
        lines = text.splitlines()
        if lines and lines[0].startswith("ALERT") and len(lines) > 5:
            coords = lines[5].split()
            if len(coords) == 2:
                return point(coords[1], coords[0], f"{code.upper()} formation alert", "JTWC tropical cyclone formation alert",
                    url=f"{origin}/products/{code}.tcw")
        # JMV forecast rows start with forecast hour and positions in tenths of a degree.
        fix = next((match for line in lines if (match := re.match(r"^\s*0{1,3}\s+(\d+[NS])\s+(\d+[EW])\s+(\d+)", line))), None)
        if fix:
            lat = int(fix[1][:-1]) / (10 if fix[1][-1] == "N" else -10)
            lon = int(fix[2][:-1]) / (10 if fix[2][-1] == "E" else -10)
            return point(lon, lat, f"{code.upper()} tropical cyclone", "JTWC warning position",
                url=f"{origin}/products/{code}.tcw", **{"Wind (kt)": int(fix[3])})
        return None

    results = await asyncio.gather(*(warning(code) for code in products), return_exceptions=True)
    if products and all(isinstance(result, Exception) for result in results):
        raise FeedError("JTWC warning products could not be read.")
    return collect(item for item in results if not isinstance(item, Exception)), "Current JTWC warning and formation-alert centers where a position is present."


async def street_route(client, start_lat, start_lon, end_lat, end_lon):
    endpoints = f"{start_lon},{start_lat};{end_lon},{end_lat}"
    data = await json_data(client, f"https://routing.openstreetmap.de/routed-car/route/v1/driving/{endpoints}",
        {"overview": "simplified", "geometries": "geojson", "steps": "false"})
    if not data.get("routes"):
        return [], "No driving route found."
    route = data["routes"][0]
    feature = shape(route["geometry"], "Driving route", "OSRM / OpenStreetMap",
        url="https://routing.openstreetmap.de/", **{"Distance (km)": round(route["distance"] / 1000, 1), "Duration (min)": round(route["duration"] / 60)})
    return collect([feature]), "Estimated route from OSRM. Route duration does not include live traffic."

async def california_traffic(client, *_):
    districts = (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12)

    async def load(district):
        url = f"https://cwwp2.dot.ca.gov/data/d{district}/lcs/lcsStatusD{district:02}.json"
        data = await json_data(client, url)
        if not isinstance(data.get("data"), list):
            raise FeedError("Caltrans did not return a closure list.")
        output = []
        for record in data["data"][:300]:
            row = record.get("lcs") or {}
            closure = row.get("closure") or {}
            locations = row.get("location") or {}
            start = locations.get("begin") or {}
            date = closure.get("closureTimestamp") or {}
            road = start.get("beginRoute") or "Road"
            output.append(point(start.get("beginLongitude"), start.get("beginLatitude"),
                f"{road} · {closure.get('typeOfClosure') or 'Closure'}", closure.get("typeOfWork"),
                url="https://quickmap.dot.ca.gov/", **{"County": start.get("beginCounty"),
                "Lanes closed": closure.get("lanesClosed"), "Start (local)": f"{date.get('closureStartDate', '')} {date.get('closureStartTime', '')}",
                "End (local)": f"{date.get('closureEndDate', '')} {date.get('closureEndTime', '')}",
                "Estimated delay": closure.get("estimatedDelay")}))
        return collect(output)

    results = await asyncio.gather(*(load(number) for number in districts), return_exceptions=True)
    if all(isinstance(result, Exception) for result in results):
        raise FeedError("Caltrans closure feeds were unavailable.")
    features = [feature for result in results if not isinstance(result, Exception) for feature in result]
    unavailable = [str(number) for number, result in zip(districts, results, strict=True) if isinstance(result, Exception)]
    note = "Scheduled and active Caltrans lane closures. See each record for its schedule."
    if unavailable:
        note += f" Unavailable districts: {', '.join(unavailable)}."
    return features, note

async def kartaview(client, lat, lon):
    payload = await json_data(client, "https://api.kartaview.org/2.0/photo/", {
        "lat": lat, "lng": lon, "radius": 500, "itemsPerPage": 65,
    })
    data = payload.get("result", {}).get("data") or []
    if payload.get("status", {}).get("httpCode") not in {200, "200"}:
        raise FeedError("KartaView search is unavailable.")
    return collect(point(row.get("lng"), row.get("lat"), "KartaView street photo", "Contributor imagery",
        url=f"https://kartaview.org/details/{quote(str(row.get('sequenceId', '')))}/{quote(str(row.get('sequenceIndex', '')))}",
        **{"Added": row.get("dateAdded"), "Image terms": "https://kartaview.org/terms"})
        for row in data if row.get("sequenceId")), "Public KartaView photo locations within 500 m of the map center. The provider viewer shows the image and attribution."


async def acartia(client, *_):
    data = await json_data(client, "https://acartia.io/api/v1/sightings/current")
    marine_mammals = {"Orca", "Humpback Whale", "Gray Whale", "Minke Whale", "Harbor Porpoise",
                      "Pacific White-sided Dolphin", "Fin Whale", "Sea Lion", "Harbor Seal", "Dall's Porpoise"}
    features = []
    for row in data:
        lat, lon = finite(row.get("latitude")), finite(row.get("longitude"))
        if row.get("type") not in marine_mammals or lat is None or lon is None:
            continue
        features.append(point(round(lon, 2), round(lat, 2), row["type"], "Community marine mammal sighting",
            url="https://acartia.io/", **{"Observed": row.get("created"), "Provider": row.get("data_source_entity"),
            "Animals reported": row.get("no_sighted")}))
    return collect(features), "Recent Salish Sea reports shown at reduced location precision."


async def wikidata_wrecks(client, *_):
    query = """
    SELECT ?item ?itemLabel ?location ?image WHERE {
      ?item wdt:P31 wd:Q852190; wdt:P625 ?location.
      OPTIONAL { ?item wdt:P18 ?image. }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
    } LIMIT 1200
    """
    data = await json_data(client, "https://query.wikidata.org/sparql", {"format": "json", "query": query})
    features = []
    for row in data["results"]["bindings"]:
        coords = re.fullmatch(r"Point\((-?[\d.]+) (-?[\d.]+)\)", row["location"]["value"])
        if not coords:
            continue
        image = (row.get("image") or {}).get("value", "")
        # Commons pages preserve the per-image author and license details.
        commons = image.replace("Special:FilePath/", "File:").replace("http://", "https://", 1)
        features.append(point(coords[1], coords[2], row.get("itemLabel", {}).get("value"), "Wikidata shipwreck",
            url=row["item"]["value"].replace("http://", "https://", 1), **{"Wikimedia photo": safe_link(commons)}))
    return collect(features), "Wikidata shipwreck coordinates with a Wikimedia Commons link when a photo is associated."


async def regional_headlines(client, lat, lon):
    geo = await json_data(client, "https://photon.komoot.io/reverse", {"lat": lat, "lon": lon, "limit": 1, "lang": "en"})
    if not geo.get("features"):
        return [], "No locality resolved at this point."
    attrs = geo["features"][0]["properties"]
    locality = attrs.get("city") or attrs.get("county") or attrs.get("state") or attrs.get("country")
    if not locality:
        return [], "No locality resolved at this point."
    raw = await client.read("https://news.google.com/rss/search",
        {"q": f'"{locality}" when:1d', "hl": "en-US", "gl": "US", "ceid": "US:en"}, max_bytes=1_000_000)
    items = ET.fromstring(raw).findall("./channel/item")[:8]
    if not items:
        return [], f"No headlines returned for {locality}."
    # Group the pins at the searched locality. Individual articles may describe other places.
    links = {str(item.findtext("title") or f"Headline {index}")[:105]: safe_link(item.findtext("link")) for index, item in enumerate(items, 1)}
    return collect([point(lon, lat, f"Headlines for {locality}", "Google News RSS locality query", **links)]), (
        "Headline links grouped at the searched locality. Article locations are not inferred."
    )


async def river_gauges(client, lat, lon):
    data = await json_data(client, "https://api.waterdata.usgs.gov/ogcapi/v0/collections/latest-continuous/items", {
        "bbox": bbox(lat, lon, 1.5), "parameter_code": "00065", "limit": 250, "f": "json",
    })
    features = []
    for row in data["features"]:
        p = row["properties"]
        station = p["monitoring_location_id"]
        features.append(shape(row.get("geometry"), station, "Latest USGS gage height",
            url=f"https://waterdata.usgs.gov/monitoring-location/{quote(station.removeprefix('USGS-'))}/",
            **{"Height": f"{p.get('value')} {p.get('unit_of_measure', '')}",
               "Gage height (ft)": finite(p.get("value")) if p.get("unit_of_measure") == "ft" else None, "Observed at": p.get("time"), "Status": p.get("approval_status")}))
    return collect(features), "Provisional USGS river gage heights in the surrounding region."
