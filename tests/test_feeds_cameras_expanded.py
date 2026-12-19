"""Camera networks (cameras.py) and the expanded feeds (expanded.py): road cameras, Baltic AIS, METARs,
street photos, Sentinel-2 scenes, GDELT news, JTWC warnings, OSRM routes, Caltrans closures and more."""

import io
import zipfile
from datetime import UTC, datetime

import pytest

from app.services.feeds import cameras, expanded
from app.services.feeds.http import FeedError
from feedkit import answer, by_title, run, valid

NOW_MS = datetime.now(UTC).timestamp() * 1000


# --- cameras.py ---------------------------------------------------------------------------------

async def test_king_county(feed):
    row = lambda **props: {"geometry": {"type": "Point", "coordinates": [-122.2, 47.5]},
                           "properties": {"Live": 1, "CurrentStatus": "Active", "Owner": "King County", "Location": "Novelty Hill",
                                          "ImageURL": "http://info.kingcounty.gov/transportation/cam1.jpg", **props}}
    data = {"features": [row(), row(Owner="WSDOT"), row(Live=0), row(ImageURL="https://evil.example/x.jpg")]}
    (features, _), _ = await run(cameras.king_county, feed, routes=[("GET", r"services\.arcgis\.com", answer(data))])
    [camera] = valid(features)
    assert camera.properties["photo"] == "https://info.kingcounty.gov/transportation/cam1.jpg"
    with pytest.raises(FeedError, match="camera catalog"):
        await run(cameras.king_county, feed, routes=[("GET", r"services\.arcgis\.com", answer({"error": {"code": 400}}))])


LOCATIONS = """<d2:payload xmlns:d2="http://datex2.eu/schema/3/d2Payload" xmlns:loc="http://datex2.eu/schema/3/locationReferencing">
  <d2:predefinedLocation id="CAM1"><loc:value>Tallinn–Tartu km 12</loc:value><loc:latitude>59.3</loc:latitude><loc:longitude>24.9</loc:longitude></d2:predefinedLocation>
  <d2:predefinedLocation id="NOGEO"><loc:value>Nowhere</loc:value></d2:predefinedLocation></d2:payload>"""
IMAGES = """<d2:payload xmlns:d2="http://datex2.eu/schema/3/d2Payload">
  <d2:trafficView><d2:linearPredefinedLocationReference id="CAM1"/><d2:urlLinkAddress> https://tarktee.transpordiamet.ee/images/cam1.jpg </d2:urlLinkAddress></d2:trafficView>
  <d2:trafficView><d2:linearPredefinedLocationReference id="CAM1"/><d2:urlLinkAddress>https://evil.example/x.jpg</d2:urlLinkAddress></d2:trafficView>
  <d2:trafficView><d2:linearPredefinedLocationReference id="NOGEO"/><d2:urlLinkAddress>https://tarktee.transpordiamet.ee/images/2.jpg</d2:urlLinkAddress></d2:trafficView>
</d2:payload>"""


async def test_estonia(feed):
    (features, _), _ = await run(cameras.estonia, feed, routes=[
        ("GET", r"roadCameraLocations", answer(LOCATIONS)), ("GET", r"roadCameraImages", answer(IMAGES))])
    [camera] = valid(features)
    assert camera.properties["title"] == "Tallinn–Tartu km 12" and camera.properties["photo"].endswith("/images/cam1.jpg")
    with pytest.raises(FeedError, match="no camera"):
        await run(cameras.estonia, feed, routes=[("GET", r"roadCameraLocations", answer(LOCATIONS)),
                                                  ("GET", r"roadCameraImages", answer("<d2:payload xmlns:d2='x'/>"))])


async def test_houston(feed):
    data = {"cameras": [{"id": "123", "lat": 29.7, "lng": -95.4, "location": "I-10 @ Studemont"},
                        {"id": "../1", "lat": 29.7, "lng": -95.4}, {"id": "7", "lat": 29.7, "lng": -95.4}]}
    (features, _), _ = await run(cameras.houston, feed, routes=[("GET", r"houstontranstar\.org", answer(data))])
    [camera] = valid(features)
    assert camera.properties["photo"] == "https://www.houstontranstar.org/snapshots/cctv/123.jpg"


async def test_drive_bc_and_calgary(feed):
    rows = [{"id": 5, "is_on": True, "should_appear": True, "name": "Hope", "region_name": "Fraser Valley",
             "location": {"type": "Point", "coordinates": [-121.4, 49.4]}},
            {"id": "6", "is_on": True, "should_appear": True, "location": {"type": "Point", "coordinates": [-121, 49]}},
            {"id": 7, "is_on": False, "should_appear": True, "location": {"type": "Point", "coordinates": [-121, 49]}}]
    (features, _), _ = await run(cameras.drive_bc, feed, routes=[("GET", r"drivebc\.ca", answer(rows))])
    assert [f.properties["photo"] for f in valid(features)] == ["https://www.drivebc.ca/images/5.jpg"]

    rows = [{"camera_location": "Macleod Tr", "point": {"type": "Point", "coordinates": [-114.06, 51.0]},
             "camera_url": {"url": "http://trafficcam.calgary.ca/loc1.jpg"}},
            {"camera_location": "Bad", "point": {"type": "Point", "coordinates": [-114, 51]}, "camera_url": {"url": "https://evil.example/x.jpg"}}]
    (features, _), _ = await run(cameras.calgary, feed, routes=[("GET", r"data\.calgary\.ca", answer(rows))])
    photos = [f.properties.get("photo") for f in valid(features, 2)]
    assert photos == ["https://trafficcam.calgary.ca/loc1.jpg", None]


async def test_norway_keeps_the_video_record(feed):
    still = "https://kamera.atlas.vegvesen.no/api/images/3000001_1"
    base = {"stillImageUrl": still, "description": "E6 Sinsen", "cameraId": "3000001_1", "roadNumber": "E6"}
    video = {**base, "videoEncodingStandard": "HLS", "videoUrl": "https://kamera.vegvesen.no/public/3000001_1/manifest.m3u8", "videoServiceLevel": "1"}
    geometry = {"type": "Point", "coordinates": [10.78, 59.93]}
    data = {"features": [{"geometry": geometry, "properties": base}, {"geometry": geometry, "properties": video},
                         {"geometry": geometry, "properties": base},
                         {"geometry": geometry, "properties": {**video, "stillImageUrl": "https://kamera.atlas.vegvesen.no/api/images/2",
                                                               "videoUrl": "https://evil.example/x.m3u8"}},
                         {"geometry": geometry, "properties": {"stillImageUrl": "https://evil.example/x.jpg"}}]}
    (features, _), _ = await run(cameras.norway, feed, routes=[("GET", r"vegvesen\.no", answer(data))])
    streams = sorted(str(f.properties.get("Live HLS")) for f in valid(features, 2))
    assert streams == ["None", "https://kamera.vegvesen.no/public/3000001_1/manifest.m3u8"]


async def test_toronto(feed):
    payload = 'jsonTMCEarthCamerasCallback({"Data": [{"Number": "8001", "Name": "Yonge / Bloor", "Latitude": 43.67, "Longitude": -79.39},' \
              ' {"Number": "x/../1", "Name": "Bad", "Latitude": 43, "Longitude": -79}]});'
    (features, _), _ = await run(cameras.toronto, feed, routes=[("GET", r"opendata\.toronto\.ca", answer(b"\xef\xbb\xbf" + payload.encode()))])
    [camera] = valid(features)
    assert camera.properties["photo"].endswith("/CameraImages/loc8001.jpg")
    with pytest.raises(FeedError, match="Toronto"):
        await run(cameras.toronto, feed, routes=[("GET", r"opendata\.toronto\.ca", answer("<html>"))])


async def test_delaware_and_finland(feed):
    data = {"videoCameras": [{"enabled": True, "status": "Active", "lat": 39.7, "lon": -75.5, "title": "I-95 @ SR 141", "county": "New Castle",
                              "urls": {"m3u8s": "https://video.deldot.gov/live/x.m3u8"}},
                             {"enabled": False, "status": "Active", "lat": 39, "lon": -75}]}
    (features, _), _ = await run(cameras.delaware, feed, routes=[("GET", r"deldot\.gov", answer(data))])
    assert valid(features)[0].properties["Live HLS"].endswith(".m3u8")

    stations = {"features": [{"geometry": {"type": "Point", "coordinates": [24.9, 60.2]},
                              "properties": {"name": "vt1_Espoo", "presets": [{"id": "C0150200", "inCollection": True}]}},
                             {"geometry": {"type": "Point", "coordinates": [24, 60]}, "properties": {"presets": [{"id": "bad id", "inCollection": True}]}},
                             {"geometry": {"type": "Point", "coordinates": [24, 60]}, "properties": {"presets": [{"id": "C01", "inCollection": False}]}}]}
    (features, _), calls = await run(cameras.finland, feed, routes=[("GET", r"tie\.digitraffic\.fi", answer(stations))])
    [camera] = valid(features)
    assert camera.properties["title"] == "vt1 Espoo" and camera.properties["photo"] == "https://weathercam.digitraffic.fi/C0150200.jpg"
    assert calls.calls[0].request.headers["Digitraffic-User"]


async def test_baltic_vessels(feed):
    vessels = [{"mmsi": 230000001, "name": " VIKING GRACE ", "shipType": 60, "referencePointA": 150, "referencePointB": 68, "destination": "TURKU"},
               {"mmsi": 230000002, "name": "", "shipType": 70, "referencePointA": 400, "referencePointB": 400}, "junk"]
    positions = {"features": [
        {"geometry": {"type": "Point", "coordinates": [22.2, 60.4]}, "properties": {"mmsi": 230000001, "timestampExternal": NOW_MS, "sog": 18.2, "cog": 300, "heading": 511}},
        {"geometry": {"type": "Point", "coordinates": [22.0, 60.0]}, "properties": {"mmsi": 230000002, "timestampExternal": NOW_MS, "heading": 90}},
        {"geometry": {"type": "Point", "coordinates": [22.0, 60.0]}, "properties": {"mmsi": 3, "timestampExternal": NOW_MS - 3_600_000}}]}
    (features, _), _ = await run(cameras.baltic_vessels, feed, routes=[
        ("GET", r"/api/ais/v1/locations", answer(positions)), ("GET", r"/api/ais/v1/vessels", answer(vessels))])
    titles = by_title(valid(features, 2))
    grace = titles["VIKING GRACE"]
    assert grace.properties["Length (m)"] == 218 and grace.properties["Ship type"] == "Passenger" and "Heading (°)" not in grace.properties
    unnamed = titles["Vessel 230000002"]
    assert "Length (m)" not in unnamed.properties and unnamed.properties["Heading (°)"] == 90


async def test_baltic_vessels_without_metadata(feed):
    positions = {"features": [{"geometry": {"type": "Point", "coordinates": [22.2, 60.4]}, "properties": {"mmsi": 1, "timestampExternal": NOW_MS}}]}
    (features, _), _ = await run(cameras.baltic_vessels, feed, routes=[
        ("GET", r"/api/ais/v1/locations", answer(positions)), ("GET", r"/api/ais/v1/vessels", answer("<html>", 503))])
    assert valid(features)[0].properties["title"] == "Vessel 1"


# --- expanded.py ---------------------------------------------------------------------------------

async def test_nsw_and_hong_kong(feed):
    nsw = {"features": [{"geometry": {"type": "Point", "coordinates": [151.2, -33.87]}, "properties": {"title": "Harbour Bridge", "href": "https://webcams.transport.nsw.gov.au/x.jpg"}}]}
    (features, _), _ = await run(expanded.nsw_cameras, feed, routes=[("GET", r"livetraffic\.com", answer(nsw))])
    assert valid(features)[0].properties["photo"].startswith("https://")
    xml = """<image-list><image><key>K1</key><description>Gloucester Road</description><district>Wan Chai</district>
      <latitude>22.28</latitude><longitude>114.17</longitude><url>https://tdcctv.data.one.gov.hk/K1.JPG</url></image></image-list>"""
    (features, _), _ = await run(expanded.hong_kong_cameras, feed, routes=[("GET", r"static\.data\.gov\.hk", answer(xml))])
    assert valid(features)[0].properties["subtitle"] == "Wan Chai"
    with pytest.raises(FeedError, match="image list"):
        await run(expanded.hong_kong_cameras, feed, routes=[("GET", r"static\.data\.gov\.hk", answer("<html><body/></html>"))])


async def test_aviation_weather(feed):
    rows = [{"icaoId": "KJFK", "name": "New York/JFK", "lat": 40.64, "lon": -73.78, "rawOb": "KJFK 101251Z 31012KT", "temp": 3, "wspd": 12}]
    (features, _), calls = await run(expanded.aviation_weather, feed, 40.6, -73.8, routes=[("GET", r"aviationweather\.gov", answer(rows))])
    assert valid(features)[0].properties["Wind (kt)"] == 12 and calls.calls[0].request.url.params["bbox"] == "37.6,-76.8,43.6,-70.8"
    (features, note), _ = await run(expanded.aviation_weather, feed, 40.6, -73.8, routes=[("GET", r"aviationweather\.gov", answer(b""))])
    assert features == [] and "No airport reports" in note


def test_bbox_clamps():
    assert expanded.bbox(84.9, 179.9, 1) == "178.9,83.9,180,85"


async def test_street_photos_and_kartaview(feed):
    data = {"features": [{"id": "abc", "geometry": {"type": "Point", "coordinates": [2.35, 48.85]}, "properties": {"datetime": "2026-01-01"},
                          "links": [{"rel": "license", "href": "https://spdx.org/licenses/CC-BY-SA-4.0"}],
                          "assets": {"thumb": {"href": "https://panoramax.example/thumb.jpg"}}, "providers": [{"name": "Jane"}]},
                         {"id": "nocredit", "geometry": {"type": "Point", "coordinates": [2.35, 48.85]}, "assets": {"thumb": {"href": "https://x.example/t.jpg"}}}]}
    (features, _), _ = await run(expanded.street_photos, feed, 48.85, 2.35, routes=[("GET", r"panoramax\.xyz", answer(data))])
    credited, uncredited = valid(features, 2)
    assert credited.properties["photo"] == "https://panoramax.example/thumb.jpg" and credited.properties["Credit"] == "Jane"
    assert "photo" not in uncredited.properties  # no credit, no image shown

    karta = {"status": {"httpCode": 200}, "result": {"data": [{"lat": 48.85, "lng": 2.35, "sequenceId": 12, "sequenceIndex": 3}, {"lat": 1, "lng": 1}]}}
    (features, _), _ = await run(expanded.kartaview, feed, 48.85, 2.35, routes=[("GET", r"kartaview\.org", answer(karta))])
    assert valid(features)[0].properties["url"] == "https://kartaview.org/details/12/3"
    with pytest.raises(FeedError, match="KartaView"):
        await run(expanded.kartaview, feed, 48.85, 2.35, routes=[("GET", r"kartaview\.org", answer({"status": {"httpCode": 500}}))])


async def test_scenes(feed):
    data = {"features": [{"id": "S2B_31UDQ_20261201_0_L2A", "geometry": {"type": "Polygon", "coordinates": [[[2, 48], [3, 48], [3, 49], [2, 48]]]},
                          "properties": {"datetime": "2026-12-01T10:50:00Z", "eo:cloud_cover": 12.5, "platform": "sentinel-2b"},
                          "assets": {"thumbnail": {"href": "https://sentinel-cogs.s3.amazonaws.com/t.jpg"}}}]}
    (features, _), _ = await run(expanded.scenes, feed, 48.85, 2.35, routes=[("GET", r"earth-search", answer(data))])
    [scene] = valid(features)
    assert scene.properties["title"] == "Sentinel-2 · 2026-12-01" and scene.properties["Cloud cover (%)"] == 12.5


def news_zip(rows, size=None):
    lines = []
    for place, url in rows:
        cells = [""] * 61
        cells[26], cells[31], cells[52], cells[56], cells[57], cells[59], cells[60] = "190", "4", place, "50.45", "30.52", "20261210120000", url
        lines.append("\t".join(cells))
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("x.export.CSV", "\n".join(lines))
    return buffer.getvalue()


async def test_news(feed):
    manifest = "123 abc http://data.gdeltproject.org/gdeltv2/20261210120000.export.CSV.zip\n"
    archive = news_zip([("Kyiv, Ukraine", "https://news.example/a"), ("Kyiv, Ukraine", "https://news.example/a"),
                        ("Insecure", "http://news.example/b"), ("", "https://news.example/c")])
    (features, _), _ = await run(expanded.news, feed, routes=[
        ("GET", r"lastupdate\.txt$", answer(manifest)), ("GET", r"export\.CSV\.zip$", answer(archive))])
    [event] = valid(features)
    assert event.properties["Event code"] == "190"
    with pytest.raises(FeedError, match="manifest"):
        await run(expanded.news, feed, routes=[("GET", r"lastupdate\.txt$", answer("nothing here"))])
    with pytest.raises(FeedError, match="invalid event archive"):
        await run(expanded.news, feed, routes=[("GET", r"lastupdate\.txt$", answer(manifest)), ("GET", r"\.zip$", answer(b"not a zip"))])


async def test_jtwc(feed):
    rss = "<rss><channel><item><link>https://www.metoc.navy.mil/jtwc/products/wp3126.tcw</link></item>" \
          "<item><link>https://www.metoc.navy.mil/jtwc/products/sh0427.tcw</link></item></channel></rss>"
    warning = "WTPN31 PGTW 101500\nHEADER\n 000 152N 1305E 045\n 012 160N 1290E 055\n"

    def product(request):
        return answer(warning) if "wp3126" in request.url.path else answer("x", 404)

    (features, _), _ = await run(expanded.jtwc, feed, routes=[("GET", r"jtwc\.rss$", answer(rss)), ("GET", r"\.tcw$", product)])
    [storm] = valid(features)
    assert storm.geometry["coordinates"] == [130.5, 15.2] and storm.properties["Wind (kt)"] == 45
    with pytest.raises(FeedError, match="could not be read"):
        await run(expanded.jtwc, feed, routes=[("GET", r"jtwc\.rss$", answer(rss)), ("GET", r"\.tcw$", answer("x", 500))])
    with pytest.raises(FeedError, match="warning feed"):
        await run(expanded.jtwc, feed, routes=[("GET", r"jtwc\.rss$", answer("<html>maintenance</html>"))])


async def test_jtwc_southern_and_western_hemispheres(feed):
    rss = "<rss>/jtwc/products/sh0427.tcw</rss>"
    (features, _), _ = await run(expanded.jtwc, feed, routes=[
        ("GET", r"jtwc\.rss$", answer(rss)), ("GET", r"\.tcw$", answer("A\nB\n 000 185S 1720W 080\n"))])
    assert valid(features)[0].geometry["coordinates"] == [-172.0, -18.5]


async def test_street_route(feed):
    data = {"routes": [{"geometry": {"type": "LineString", "coordinates": [[2.35, 48.85], [2.29, 48.86]]}, "distance": 5432.1, "duration": 901}]}
    (features, _), calls = await run(expanded.street_route, feed, 48.85, 2.35, 48.86, 2.29, routes=[("GET", r"routed-car", answer(data))])
    [route] = valid(features)
    assert route.properties["Distance (km)"] == 5.4 and route.properties["Duration (min)"] == 15
    assert "/2.35,48.85;2.29,48.86" in calls.calls[0].request.url.path
    (features, note), _ = await run(expanded.street_route, feed, 0, 0, 1, 1, routes=[("GET", r"routed-car", answer({"code": "NoRoute", "routes": []}))])
    assert features == [] and note == "No driving route found."


async def test_california_traffic(feed):
    record = {"lcs": {"closure": {"typeOfClosure": "Lane", "typeOfWork": "Paving", "lanesClosed": "2",
                                  "closureTimestamp": {"closureStartDate": "2026-12-10", "closureStartTime": "21:00"}},
                      "location": {"begin": {"beginRoute": "I-5", "beginLatitude": "34.05", "beginLongitude": "-118.24", "beginCounty": "Los Angeles"}}}}

    def district(request):
        if "/d7/" in request.url.path:
            return answer({"data": [record]})
        if "/d4/" in request.url.path:
            return answer({"data": "maintenance"})
        return answer("x", 500)

    (features, note), _ = await run(expanded.california_traffic, feed, routes=[("GET", r"cwwp2\.dot\.ca\.gov", district)])
    [closure] = valid(features)
    assert closure.properties["title"] == "I-5 · Lane" and closure.properties["Start (local)"] == "2026-12-10 21:00"
    assert "Unavailable districts: 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12." in note
    with pytest.raises(FeedError, match="unavailable"):
        await run(expanded.california_traffic, feed, routes=[("GET", r"cwwp2", answer("x", 500))])


async def test_acartia_rounds_locations(feed):
    rows = [{"type": "Orca", "latitude": 48.12345, "longitude": -123.45678, "created": "2026-12-10", "no_sighted": 4},
            {"type": "Seagull", "latitude": 48, "longitude": -123}, {"type": "Orca", "latitude": None, "longitude": -123}]
    (features, _), _ = await run(expanded.acartia, feed, routes=[("GET", r"acartia\.io", answer(rows))])
    [orca] = valid(features)
    assert orca.geometry["coordinates"] == [-123.46, 48.12]


async def test_wikidata_wrecks(feed):
    data = {"results": {"bindings": [
        {"item": {"value": "http://www.wikidata.org/entity/Q1"}, "itemLabel": {"value": "RMS Titanic"}, "location": {"value": "Point(-49.9469 41.7325)"},
         "image": {"value": "http://commons.wikimedia.org/wiki/Special:FilePath/Titanic.jpg"}},
        {"item": {"value": "http://www.wikidata.org/entity/Q2"}, "location": {"value": "not a point"}}]}}
    (features, _), _ = await run(expanded.wikidata_wrecks, feed, routes=[("GET", r"query\.wikidata\.org", answer(data))])
    [titanic] = valid(features)
    assert titanic.properties["url"] == "https://www.wikidata.org/entity/Q1"
    assert titanic.properties["Wikimedia photo"] == "https://commons.wikimedia.org/wiki/File:Titanic.jpg"


async def test_regional_headlines(feed):
    geo = {"features": [{"properties": {"city": "Lyon", "country": "France"}}]}
    rss = "<rss><channel><item><title>Lyon opens new tram line</title><link>https://news.example/1</link></item>" \
          "<item><title>Insecure</title><link>http://news.example/2</link></item></channel></rss>"
    (features, _), calls = await run(expanded.regional_headlines, feed, 45.76, 4.84, routes=[
        ("GET", r"photon\.komoot\.io", answer(geo)), ("GET", r"news\.google\.com", answer(rss))])
    [pin] = valid(features)
    assert pin.properties["title"] == "Headlines for Lyon" and pin.properties["Lyon opens new tram line"] == "https://news.example/1"
    assert "Insecure" not in pin.properties and calls.calls[1].request.url.params["q"] == '"Lyon" when:1d'
    (features, note), _ = await run(expanded.regional_headlines, feed, 0, 0, routes=[("GET", r"photon", answer({"features": []}))])
    assert features == [] and "No locality" in note
    (features, note), _ = await run(expanded.regional_headlines, feed, 45.76, 4.84, routes=[
        ("GET", r"photon", answer(geo)), ("GET", r"news\.google", answer("<rss><channel/></rss>"))])
    assert features == [] and note == "No headlines returned for Lyon."


async def test_river_gauges(feed):
    data = {"features": [{"geometry": {"type": "Point", "coordinates": [-77.04, 38.9]},
                          "properties": {"monitoring_location_id": "USGS-01646500", "value": "4.2", "unit_of_measure": "ft", "time": "t", "approval_status": "Provisional"}}]}
    (features, _), _ = await run(expanded.river_gauges, feed, 38.9, -77.0, routes=[("GET", r"waterdata\.usgs\.gov", answer(data))])
    [gauge] = valid(features)
    assert gauge.properties["Gage height (ft)"] == 4.2
    assert gauge.properties["Height"] == "4.2 ft" and gauge.properties["url"] == "https://waterdata.usgs.gov/monitoring-location/01646500/"


async def test_news_missing_published_batch(feed):
    manifest = "123 abc http://data.gdeltproject.org/gdeltv2/20261210120000.export.CSV.zip\n"
    archive = news_zip([("Kyiv, Ukraine", "https://news.example/a")])
    (features, note), _ = await run(expanded.news, feed, routes=[
        ("GET", r"lastupdate\.txt$", answer(manifest)), ("GET", r"120000.export", answer("missing", 404)),
        ("GET", r"114500.export", answer(archive))])
    assert len(features) == 1 and "fallback" in note and "11:45" in note
