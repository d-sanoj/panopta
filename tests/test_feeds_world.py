"""World feeds (world.py): military and emergency aircraft, flight routes, GNSS interference, fires, launches,
rail, bikeshare, GDELT conflict events, NHC cones, infrastructure, Overpass, camera packs and the local SDR."""

import gzip
import io
import zipfile

import h3
import httpx
import pytest

from app.services.feeds import rail, world
from app.services.feeds.http import FeedError
from feedkit import answer, by_title, run, valid

PLANE = {"hex": "~ABC123", "flight": "RCH123 ", "lat": 50.0, "lon": 8.0, "alt_baro": 30000, "gs": 420, "t": "C17", "r": "05-5140", "baro_rate": -64}


def test_aircraft_point_fields_and_bad_address():
    feature = world.aircraft_point(PLANE, "Military")
    assert feature.properties["ICAO address"] == "abc123" and feature.properties["title"] == "RCH123"
    assert feature.properties["Vertical rate (ft/min)"] == -64
    assert world.aircraft_point({**PLANE, "hex": "12"}, "x") is None
    assert world.aircraft_point({**PLANE, "flight": ""}, "x").properties["title"] == "05-5140"


async def test_military(feed):
    (features, _), _ = await run(world.military, feed, routes=[("GET", r"adsb\.lol/v2/mil", answer({"ac": [PLANE, {"hex": "x"}]}))])
    assert valid(features)[0].properties["subtitle"] == "Military · C17"
    with pytest.raises(FeedError, match="missing"):
        await run(world.military, feed, routes=[("GET", r"adsb\.lol/v2/mil", answer({"msg": "rate limited"}))])


async def test_emergencies(feed):
    def by_code(request):
        code = request.url.path.rsplit("/", 1)[1]
        return answer({"ac": [{**PLANE, "squawk": code}]}) if code == "7700" else answer("<html>", 500)

    (features, _), _ = await run(world.emergencies, feed, routes=[("GET", r"adsb\.lol/v2/sqk/", by_code)])
    [plane] = valid(features)
    assert plane.properties["Emergency"] == "General emergency"
    with pytest.raises(FeedError, match="unavailable"):
        await run(world.emergencies, feed, routes=[("GET", r"adsb\.lol/v2/sqk/", answer("x", 503))])


async def test_flight_route(feed):
    route = {"response": {"flightroute": {"airline": {"name": "Lufthansa"},
                                          "origin": {"name": "Frankfurt", "iata_code": "FRA", "latitude": 50.03, "longitude": 8.56},
                                          "destination": {"name": "JFK", "iata_code": "JFK", "latitude": "40.64", "longitude": "-73.78"}}}}
    result, calls = await run(world.flight_route, feed, " dlh400 ", routes=[("GET", r"adsbdb\.com", answer(route))])
    assert result["airline"] == "Lufthansa" and result["destination"]["lat"] == 40.64 and calls.calls[0].request.url.path.endswith("/DLH400")
    for bad in ("", "AB-12", "TOOLONGCALL"):
        assert await world.flight_route(feed, bad) is None
    for upstream in (answer("<html>", 502), answer({"response": "unknown callsign"})):
        result, _ = await run(world.flight_route, feed, "XYZ1", routes=[("GET", r"adsbdb\.com", upstream)])
        assert result is None


async def test_gnss_interference(feed):
    hot = h3.latlng_to_cell(50.0, 10.0, 4)
    quiet = h3.latlng_to_cell(40.0, -100.0, 4)
    manifest = gzip.compress(b"date,suspect\n2026-12-08,1\n2026-12-09,1\n")
    body = (f"hex,count_good_aircraft,count_bad_aircraft\n{hot},40,20\n{quiet},100,1\n"
            f"{h3.latlng_to_cell(0, 0, 4)},1,1\n").encode()
    (features, note), _ = await run(world.gnss_interference, feed, routes=[
        ("GET", r"manifest\.csv$", answer(manifest)), ("GET", r"2026-12-09-h3_4\.csv$", answer(gzip.compress(body)))])
    [cell] = valid(features)
    assert cell.properties["Level"] == "High" and cell.properties["Share low"] == 0.333 and "2026-12-09" in note
    with pytest.raises(FeedError, match="no days"):
        await run(world.gnss_interference, feed, routes=[("GET", r"manifest\.csv$", answer(b"date\n"))])


async def test_active_fires(feed):
    csv_text = ("latitude,longitude,brightness,acq_date,acq_time,satellite,confidence,frp,daynight\n"
                "-15.2,-47.9,330.1,2026-12-10,45,T,80,12.5,D\n-15.2,-47.9,310,2026-12-10,1305,A,20,1,N\n")
    (features, _), _ = await run(world.active_fires, feed, routes=[("GET", r"firms\.modaps", answer(csv_text))])
    [fire] = valid(features)
    assert fire.properties["Detected"] == "2026-12-10 00:45 UTC" and fire.properties["subtitle"].startswith("MODIS Terra")


async def test_launches(feed, monkeypatch):
    monkeypatch.setenv("LL2_API_TOKEN", "ll2-test")
    data = {"results": [{"name": "Falcon 9 | Starlink", "net": "2026-12-11T03:00:00Z", "status": {"name": "Go"},
                         "pad": {"latitude": "28.56", "longitude": "-80.57", "name": "SLC-40", "location": {"name": "Cape Canaveral"}},
                         "rocket": {"configuration": {"full_name": "Falcon 9 Block 5"}}, "mission": {"name": "Starlink", "orbit": {"name": "LEO"}},
                         "launch_service_provider": {"name": "SpaceX"}, "vid_urls": [{"url": "https://www.youtube.com/watch?v=x"}],
                         "image": {"image_url": "https://img.example/f9.jpg"}}]}
    (features, _), calls = await run(world.launches, feed, routes=[("GET", r"thespacedevs\.com", answer(data))])
    [launch] = valid(features)
    assert launch.properties["subtitle"] == "Go · 2026-12-11 03:00 UTC" and launch.properties["url"] == "https://www.youtube.com/watch?v=x"
    assert launch.properties["photo"] == "https://img.example/f9.jpg" and launch.properties["Orbit"] == "LEO"
    assert calls.calls[0].request.headers["Authorization"] == "Token ll2-test"


IRISH = """<ArrayOfObjTrainPositions xmlns="http://api.irishrail.ie/realtime/"><objTrainPositions>
  <TrainStatus>R</TrainStatus><TrainLatitude>53.35</TrainLatitude><TrainLongitude>-6.25</TrainLongitude><TrainCode>A123</TrainCode>
  <PublicMessage>A123\\nDublin to Cork</PublicMessage><Direction>Southbound</Direction></objTrainPositions></ArrayOfObjTrainPositions>"""


async def test_rail_operators(feed, monkeypatch):
    from app.services.feeds import extra

    async def broken(client):
        raise httpx.ConnectError("down")

    async def one_train(client):
        return [world.point(10.7, 59.9, "Train 1", "Entur")]

    for name in ("renfe_trains", "ktmb_trains", "queensland_trains"):
        monkeypatch.setattr(extra, name, broken)
    monkeypatch.setattr(extra, "norway_trains", one_train)
    amtrak = {"5": [{"trainState": "Active", "lat": 38.9, "lon": -77.0, "routeName": "Capitol Limited", "trainNum": "29",
                     "origName": "Washington", "destName": "Chicago", "velocity": 55.3, "heading": "NW"},
                    {"trainState": "Completed", "lat": 1, "lon": 1}]}
    finland = [{"trainNumber": 9, "location": {"coordinates": [24.9, 60.2]}, "speed": 80}]
    (features, note), _ = await run(rail.rail, feed, routes=[
        ("GET", r"amtraker\.com", answer(amtrak)), ("GET", r"rata\.digitraffic\.fi", answer(finland)),
        ("GET", r"irishrail\.ie", answer(IRISH))])
    titles = by_title(valid(features, 4))
    assert titles["Capitol Limited 29"].properties["Track (°)"] == 315
    assert titles["Train A123"].properties["Message"] == "A123 · Dublin to Cork" and titles["Train A123"].properties["Status"] == "Running"
    assert "Unavailable now: Spain, Malaysia, Queensland." in note
    for name in ("norway_trains",):
        monkeypatch.setattr(extra, name, broken)
    with pytest.raises(FeedError, match="No rail operator"):
        await run(rail.rail, feed, routes=[("GET", r".*", answer("x", 500))])


def test_distance_km():
    assert world.distance_km(51.5, -0.13, 48.86, 2.35) == pytest.approx(343, abs=2)
    assert world.distance_km(0, 0, 0, 0) == 0


async def test_bikeshare(feed):
    networks = {"networks": [{"id": "santander", "name": "Santander Cycles", "location": {"latitude": 51.5, "longitude": -0.12}, "company": ["Serco"]},
                             {"id": "velib", "name": "Vélib'", "location": {"latitude": 48.86, "longitude": 2.35}}, {"id": "nowhere"}]}
    stations = {"network": {"stations": [{"name": "Waterloo", "latitude": 51.503, "longitude": -0.113, "free_bikes": 5, "empty_slots": 20,
                                          "extra": {"ebikes": 2}}]}}
    (features, note, *_), _ = await run(world.bikeshare, feed, 51.5, -0.12, routes=[
        ("GET", r"networks\?fields", answer(networks)), ("GET", r"networks/santander$", answer(stations))])
    [station] = valid(features)
    assert station.properties["E-bikes"] == 2 and station.properties["Operator"] == "Serco" and "Santander" in note
    features, note, _, partial = (await run(world.bikeshare, feed, -33.9, 151.2))[0]
    assert features == [] and "60 km" in note and partial  # no network here: finding none is not a count of zero
    feed.cache.clear()
    for broken in ({}, {"networks": []}, []):
        with pytest.raises(FeedError, match="list of networks"):
            await run(world.bikeshare, feed, 51.5, -0.12, routes=[("GET", r"networks\?fields", answer(broken))])
        feed.cache.clear()
    with pytest.raises(FeedError, match="stations of Santander"):
        await run(world.bikeshare, feed, 51.5, -0.12, routes=[("GET", r"networks\?fields", answer(networks)), ("GET", r"networks/santander$", answer({}))])


def gdelt_zip(rows):
    lines = []
    for code, url, lat, lon, place in rows:
        cells = [""] * 61
        cells[6], cells[16], cells[26], cells[28] = "POLICE", "PROTESTER", f"{code}0", code
        cells[33], cells[34], cells[52], cells[56], cells[57], cells[59], cells[60] = "3", "-5.2", place, lat, lon, "20261210120000", url
        lines.append("\t".join(cells))
    lines.append("too\tshort")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("x.export.CSV", "\n".join(lines))
    return buffer.getvalue()


async def test_conflicts(feed):
    listing = "1 2 http://data.gdeltproject.org/gdeltv2/20261210120000.export.CSV.zip\n"
    archive = gdelt_zip([("18", "https://news.example/a", "33.5", "36.3", "Damascus, Syria"),
                         ("18", "https://news.example/a", "33.5", "36.3", "Duplicate"),
                         ("14", "https://news.example/protest", "1", "1", "Not conflict")])

    def export(request):
        return answer(archive) if "20261210120000" in request.url.path else answer("missing", 404)

    (features, _), calls = await run(world.conflicts, feed, routes=[
        ("GET", r"lastupdate\.txt$", answer(listing)), ("GET", r"export\.CSV\.zip$", export)])
    [event] = valid(features)
    assert event.properties["title"] == "Damascus, Syria" and event.properties["subtitle"] == "Assault · Police vs Protester"
    assert event.properties["Tone"] == -5.2 and len(calls.calls) == 13  # the listing and 12 quarter-hour files


async def test_cyclone_forecasts(feed):
    storms = {"activeStorms": [{"binNumber": "AT1", "classification": "Hurricane", "name": "Rafael"}]}
    service = {"layers": [{"name": "AT1 Forecast Cone", "id": 5}, {"name": "AT1 Forecast Track", "id": 6}]}
    cone = {"features": [{"geometry": {"type": "Polygon", "coordinates": [[[-86, 24], [-80, 24], [-80, 30], [-86, 24]]]},
                          "properties": {"ADVISNUM": "12", "MAXWIND": 85}}]}

    def query(request):
        return answer(cone) if "/5/query" in request.url.path else answer("<html>", 500)

    (features, _), _ = await run(world.cyclone_forecasts, feed, routes=[
        ("GET", r"CurrentStorms\.json", answer(storms)), ("GET", r"MapServer\?f=json", answer(service)), ("GET", r"/query", query)])
    [part] = valid(features)
    assert part.properties["title"] == "Hurricane Rafael" and part.properties["Advisory"] == "12" and part.properties["Max wind (kt)"] == 85
    (features, note), _ = await run(world.cyclone_forecasts, feed, routes=[("GET", r"CurrentStorms", answer({"activeStorms": []}))])
    assert features == [] and "No active" in note


async def test_bundled_infrastructure_and_camera_packs():
    for loader in (world.datacenters, world.dams, world.world_cameras):
        features, note = await loader(None)
        valid(features, 1000)
        assert note
    centers, _ = await world.datacenters(None)
    assert {f.properties["subtitle"] for f in centers} == {"Datacenter"}
    assert all("" not in f.properties.values() for f in centers)
    dams = {f.properties["url"].rsplit("/", 1)[1]: f.properties for f in (await world.dams(None))[0]}
    assert dams["49938932"]["title"] == "Hoover Dam" and dams["49938932"]["Height (m)"] > 200
    assert dams["Q474551"]["Capacity"] == "6,400 MW"  # from Wikidata, where OpenStreetMap marks no dam
    cameras, _ = await world.world_cameras(None)
    assert any(f.properties.get("photo", "").startswith("https://www.tripcheck.com/") for f in cameras)
    assert any(len(f.properties.get("YouTube", "")) == 11 for f in cameras)


async def test_submarine_cables(feed):
    cables = {"features": [{"geometry": {"type": "MultiLineString", "coordinates": [[[0, 0], [10, 10]]]}, "properties": {"name": "2Africa", "id": "2africa", "color": "#f00"}}]}
    landings = {"features": [{"geometry": {"type": "Point", "coordinates": [-8.6, 41.1]}, "properties": {"name": "Porto", "id": "porto"}}]}
    (features, _), _ = await run(world.submarine_cables, feed, routes=[
        ("GET", r"cable-geo\.json", answer(cables)), ("GET", r"landing-point-geo\.json", answer(landings))])
    titles = by_title(valid(features, 2))
    assert titles["2Africa"].properties["Map color"] == "#f00" and titles["Porto"].properties["subtitle"] == "Cable landing point"


async def test_overpass_falls_through_mirrors(feed, monkeypatch):
    monkeypatch.setattr(world, "OVERPASS", ["https://a.example/api", "https://b.example/api", "https://c.example/api"])
    ok = {"elements": [{"type": "node", "id": 1, "lat": 52.5, "lon": 13.4, "tags": {"name": "Camera 1", "manufacturer": "Flock"}}]}
    payload, calls = await run(world.overpass, feed, "q", routes=[
        ("POST", r"a\.example", answer("<html>busy</html>", headers={"content-type": "text/html"})),
        ("POST", r"b\.example", answer({"remark": "runtime error: timeout"})),
        ("POST", r"c\.example", answer(ok))])
    assert payload == ok and len(calls.calls) == 3
    with pytest.raises(FeedError, match="busy"):
        await run(world.overpass, feed, "q", routes=[("POST", r".*", answer("x", 504))])


async def test_overpass_layers(feed, monkeypatch):
    monkeypatch.setattr(world, "OVERPASS", ["https://a.example/api"])
    elements = {"elements": [
        {"type": "node", "id": 1, "lat": 52.5, "lon": 13.4, "tags": {"manufacturer": "Flock", "direction": "90"}},
        {"type": "way", "id": 2, "center": {"lat": 52.6, "lon": 13.5}, "tags": {"name": "Base X", "military": "barracks"}},
        {"type": "way", "id": 3, "center": {"lat": 52.6, "lon": 13.5}, "tags": {"landuse": "military"}}]}
    routes = [("POST", r"a\.example", answer(elements))]
    (features, _), calls = await run(world.alpr, feed, 52.5, 13.4, routes=routes)
    assert valid(features, 3)[0].properties["Brand"] == "Flock" and "ALPR" in calls.calls[0].request.content.decode()
    (features, _), _ = await run(world.installations, feed, 52.5, 13.4, routes=routes)
    # Untagged land use is skipped: only named or typed military areas are shown.
    assert [f.properties["title"] for f in valid(features)] == ["Base X"]
    (features, note), _ = await run(world.osm_places, feed, "hospital", 52.5, 13.4, routes=routes)
    assert valid(features, 3)[1].properties["url"] == "https://www.openstreetmap.org/way/2" and "Hospital" in note


@pytest.mark.parametrize(("query", "kind"), [("hospitals", "hospital"), ("Fire stations", "fire station"), ("power plant", "power plant"),
                                              ("places of worship", "place of worship"), ("embassies near me", "embassy"),
                                              ("libraries", "library"), ("cafe", "cafe"), ("unicorns", None)])
def test_place_kind(query, kind):
    assert world.place_kind(query) == kind


async def test_austin_and_caltrans_cameras(feed):
    austin = [{"location": {"coordinates": [-97.7, 30.3]}, "location_name": " Lamar / 6th ", "screenshot_address": "https://cctv.austinmobility.io/1.jpg", "camera_id": "1"}]
    (features, _), _ = await run(world.austin_cameras, feed, routes=[("GET", r"austintexas\.gov", answer(austin))])
    assert valid(features)[0].properties["title"] == "Lamar / 6th"

    camera = {"cctv": {"inService": "true", "location": {"latitude": "37.8", "longitude": "-122.4", "locationName": "I-80 Bay Bridge",
                                                         "district": "4", "direction": "West", "route": "I-80"},
                       "imageData": {"static": {"currentImageURL": "https://cwwp2.dot.ca.gov/x.jpg"}, "streamingVideoURL": "https://wzmedia.dot.ca.gov/x.m3u8"}}}

    def district(request):
        return answer({"data": [camera, {"cctv": {"inService": "false"}}]}) if "/d4/" in request.url.path else answer("x", 500)

    (features, _), _ = await run(world.caltrans_cameras, feed, routes=[("GET", r"cwwp2\.dot\.ca\.gov", district)])
    [bay] = valid(features)
    assert bay.properties["Heading (°)"] == 270 and bay.properties["Live HLS"].endswith(".m3u8")
    feed.cache.clear()  # districts are cached for 15 minutes
    with pytest.raises(FeedError, match="unavailable"):
        await run(world.caltrans_cameras, feed, routes=[("GET", r"cwwp2", answer("x", 500))])


@pytest.mark.parametrize(("url", "ok"), [("http://192.168.1.20:8080/data/aircraft.json", True), ("http://127.0.0.1/a.json", True),
                                         ("http://8.8.8.8/a.json", False), ("http://receiver.local/a.json", False),
                                         ("ftp://10.0.0.1/a.json", False)])
def test_private_receiver(url, ok):
    assert world.private_receiver(url) is ok


async def test_sdr_receiver(feed, monkeypatch):
    monkeypatch.delenv("SDR_AIRCRAFT_URL", raising=False)
    features, note = await world.sdr_receiver(feed)
    assert features == [] and "SDR_AIRCRAFT_URL" in note
    monkeypatch.setenv("SDR_AIRCRAFT_URL", "http://8.8.8.8/aircraft.json")
    with pytest.raises(FeedError, match="private"):
        await world.sdr_receiver(feed)
    monkeypatch.setenv("SDR_AIRCRAFT_URL", "http://127.0.0.1:8080/data/aircraft.json")
    (features, note), _ = await run(world.sdr_receiver, feed, routes=[
        ("GET", r"127\.0\.0\.1", answer({"aircraft": [PLANE, {"hex": "def456"}]}))])
    assert len(valid(features)) == 1 and note.startswith("1 positions")
