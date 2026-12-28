"""extra.py feeds: trains (Renfe JSON, GTFS-Realtime protobuf, Entur GraphQL), road cameras (TxDOT, Catalonia,
Iceland, New Zealand), ferries, Autobahn, river levels, DWD and Met Éireann warnings, Wikipedia and Commons,
power plants, space weather and UNHCR figures."""

import base64
import json

import pytest
from google.transit import gtfs_realtime_pb2

from app.services.feeds import extra, more, surface
from app.services.feeds.http import FeedError
from feedkit import answer, by_title, run, valid


def test_stamp():
    assert extra._stamp(1796900000) == "2026-12-10T10:53:20+00:00"
    assert extra._stamp(0) is None and extra._stamp("x") is None and extra._stamp(5e9) is None


async def test_renfe(feed):
    cercanias = {"entity": [{"id": "1", "vehicle": {"vehicle": {"label": "C4-23500"}, "position": {"latitude": 40.4, "longitude": -3.7},
                                                    "currentStatus": "IN_TRANSIT_TO", "timestamp": 1796900000}}]}

    def by_feed(request):
        return answer(cercanias) if request.url.path.endswith("vehicle_positions.json") else answer("<html>", 500)

    features, _ = await run(extra.renfe_trains, feed, routes=[("GET", r"gtfsrt\.renfe\.com", by_feed)])
    [train] = valid(features)
    assert train.properties["Line"] == "C4" and train.properties["Status"] == "in transit to"
    with pytest.raises(FeedError, match="Renfe"):
        await run(extra.renfe_trains, feed, routes=[("GET", r"gtfsrt\.renfe\.com", answer("x", 503))])


def gtfs_feed():
    message = gtfs_realtime_pb2.FeedMessage()
    message.header.gtfs_realtime_version = "2.0"
    moving = message.entity.add(id="1")
    moving.vehicle.position.latitude, moving.vehicle.position.longitude, moving.vehicle.position.bearing = -27.47, 153.02, 90
    moving.vehicle.vehicle.label = "IMU 100"
    moving.vehicle.trip.route_id = "BNSH"
    moving.vehicle.timestamp = 1796900000
    message.entity.add(id="2").vehicle.vehicle.label = "no position"
    return message.SerializeToString()


@pytest.mark.parametrize(("loader", "pattern", "operator"), [(extra.ktmb_trains, r"api\.data\.gov\.my", "KTMB"),
                                                             (extra.queensland_trains, r"translink\.com\.au", "Queensland Rail")])
async def test_gtfs_realtime_trains(feed, loader, pattern, operator):
    features, _ = await run(loader, feed, routes=[("GET", pattern, answer(gtfs_feed()))])
    [train] = valid(features)
    assert train.properties["title"] == f"{operator} IMU 100" and train.properties["Route"] == "BNSH" and train.properties["Track (°)"] == 90
    with pytest.raises(FeedError, match="GTFS-Realtime"):
        await run(loader, feed, routes=[("GET", pattern, answer(b"\xff\xfe not protobuf"))])


async def test_norway_trains(feed):
    data = {"data": {"vehicles": [{"vehicleId": "75-12", "location": {"latitude": 59.9, "longitude": 10.75}, "line": {"publicCode": "R10", "lineName": "Drammen - Lillehammer"},
                                   "bearing": 12.5, "codespace": {"codespaceId": "VYG"}},
                                  {"location": {}, "codespace": {"codespaceId": "XXX"}}]}}
    features, calls = await run(extra.norway_trains, feed, routes=[("POST", r"api\.entur\.io", answer(data))])
    [train] = valid(features)
    assert train.properties["_vehicle"] == "Vy:75-12"  # nine trains can share one line name
    assert train.properties["title"] == "Vy R10" and calls.calls[0].request.headers["ET-Client-Name"] == "panopta"
    assert "vehicles(mode: RAIL)" in json.loads(calls.calls[0].request.content)["query"]


async def test_txdot_cameras_and_snapshot(feed):
    cams = {"roadwayCctvStatuses": {"IH35": [
        {"icd_Id": "AUS-1", "name": "IH35 @ 6th", "latitude": 30.27, "longitude": -97.74, "statusDescription": "Device Online",
         "hasSnapshot": True, "dirDescription": "North", "equipLoc": {"roadway": "IH35"}},
        {"icd_Id": "AUS-1", "statusDescription": "Device Online", "latitude": 30, "longitude": -97},
        {"icd_Id": "AUS-2", "statusDescription": "Offline", "latitude": 30, "longitude": -97}]}}

    def district(request):
        return answer(cams) if request.url.params["districtCode"] == "AUS" else answer("<html>", 500)

    (features, _), calls = await run(extra.txdot_cameras, feed, routes=[("GET", r"GetCctvStatusListByDistrict", district)])
    [camera] = valid(features)
    assert camera.properties["photo"] == "/api/v1/cameras/txdot/AUS?id=AUS-1" and len(calls.calls) == len(extra.TXDOT_DISTRICTS)
    jpeg = b"\xff\xd8 jpeg"
    image, _ = await run(extra.txdot_snapshot, feed, "AUS", "AUS-1", routes=[
        ("GET", r"GetCctvSnapshotByIcdId", answer({"snippet": base64.b64encode(jpeg).decode()}))])
    assert image == jpeg
    with pytest.raises(FeedError, match="Unknown"):
        await extra.txdot_snapshot(feed, "XXX", "1")
    with pytest.raises(FeedError, match="no snapshot"):
        await run(extra.txdot_snapshot, feed, "AUS", "AUS-1", routes=[("GET", r"Snapshot", answer({"snippet": ""}))])


CATALONIA = """<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs" xmlns:gml="http://www.opengis.net/gml" xmlns:cite="http://www.opengeospatial.net/cite">
  <gml:featureMember><cite:cameres><cite:carretera>AP-7</cite:carretera><cite:municipi>GIRONA</cite:municipi><cite:pk>63</cite:pk>
    <cite:link>http://www.gencat.cat/transit/cam1.jpg</cite:link><cite:font>SCT</cite:font>
    <cite:geom><gml:Point><gml:coordinates>2.82,41.98</gml:coordinates></gml:Point></cite:geom></cite:cameres></gml:featureMember>
  <gml:featureMember><cite:cameres><cite:carretera>C-1</cite:carretera></cite:cameres></gml:featureMember></wfs:FeatureCollection>"""

NZ = """<response><camera><name> SH1 Auckland Harbour Bridge </name><latitude>-36.83</latitude><longitude>174.75</longitude>
  <imageUrl>/camera/1.jpg</imageUrl><offline>false</offline><underMaintenance>false</underMaintenance><region><name>Auckland</name></region>
  <highway>SH1</highway><direction>North</direction></camera>
  <camera><name>Off</name><latitude>-36</latitude><longitude>174</longitude><offline>true</offline></camera></response>"""


async def test_camera_networks(feed):
    (features, _), _ = await run(extra.catalonia_cameras, feed, routes=[("GET", r"gencat\.cat", answer(CATALONIA))])
    [camera] = valid(features)
    assert camera.properties["title"] == "AP-7 · Girona" and camera.properties["photo"] == "https://www.gencat.cat/transit/cam1.jpg"

    iceland = [{"Lengd": -21.9, "Breidd": 64.1, "Myndavel": "Hellisheiði", "Vegheiti": "Suðurlandsvegur", "Slod": "https://myndavelar.vegagerdin.is/1.jpg"}]
    (features, _), _ = await run(extra.iceland_cameras, feed, routes=[("GET", r"vegagerdin\.is", answer(iceland))])
    assert valid(features)[0].properties["photo"].startswith("https://")

    (features, _), calls = await run(extra.nz_cameras, feed, routes=[("GET", r"trafficnz\.info", answer(NZ))])
    [bridge] = valid(features)
    assert bridge.properties["title"] == "SH1 Auckland Harbour Bridge" and bridge.properties["photo"] == "https://www.trafficnz.info/camera/1.jpg"
    assert "Mozilla" in calls.calls[0].request.headers["User-Agent"]


async def test_wa_ferries(feed):
    rows = [{"InService": True, "VesselName": "Tacoma", "Latitude": 47.6, "Longitude": -122.4, "AtDock": False, "Speed": 15.2,
             "DepartingTerminalName": "Seattle", "ArrivingTerminalName": "Bainbridge Island"},
            {"InService": True, "VesselName": "Kaleetan", "Latitude": 47.6, "Longitude": -122.5, "AtDock": True, "DepartingTerminalName": "Bremerton"},
            {"InService": False, "VesselName": "Laid up"}]
    (features, _), _ = await run(extra.wa_ferries, feed, routes=[("GET", r"wsdot\.wa\.gov", answer(rows))])
    titles = by_title(valid(features, 2))
    assert titles["MV Tacoma"].properties["subtitle"] == "Under way · Seattle → Bainbridge Island"
    assert titles["MV Kaleetan"].properties["subtitle"] == "At dock · Bremerton"


async def test_autobahn(feed):
    roads = {"roads": ["A1", "A99", "B27 ", "A 8"]}
    warning = {"warning": [{"identifier": "w1", "title": "A1 | Köln", "subtitle": "Stau ", "coordinate": {"lat": "50.9", "long": "6.9"},
                            "description": ["Stau", "", "10 km"], "delayTimeValue": "20", "isBlocked": "false"},
                           {"identifier": "w2", "future": True, "coordinate": {"lat": "50", "long": "7"}}]}
    closure = {"closure": [{"identifier": "c1", "title": "A99 | München", "coordinate": {"lat": "48.2", "long": "11.6"}, "isBlocked": "true"},
                           {"identifier": "w1", "title": "duplicate"}]}

    def service(request):
        path = request.url.path
        if path.endswith("/A1/services/warning"):
            return answer(warning)
        if path.endswith("/A99/services/closure"):
            return answer(closure)
        return answer({}) if "A99" in path else answer("<html>", 500)

    (features, *_), calls = await run(extra.autobahn, feed, routes=[
        ("GET", r"verkehr\.autobahn\.de/o/autobahn/$", answer(roads)), ("GET", r"/services/", service)])
    titles = by_title(valid(features, 2))
    assert titles["A1 | Köln"].properties["_color"] == "#ff4d4d" and titles["A1 | Köln"].properties["Details"] == "Stau 10 km"
    assert titles["A99 | München"].properties["Blocked"] is True
    assert len(calls.calls) == 1 + 2 * 2  # only A1 and A99 are motorways


async def test_german_rivers(feed):
    rows = [{"longname": "KÖLN", "number": "2730010", "latitude": 50.94, "longitude": 6.96, "water": {"longname": "RHEIN"},
             "timeseries": [{"currentMeasurement": {"value": 412.0, "stateMnwMhw": "normal", "timestamp": "2026-12-10T12:00:00+01:00"}}]},
            {"longname": "EMPTY", "timeseries": []}]
    (features, _), _ = await run(extra.german_rivers, feed, routes=[("GET", r"pegelonline", answer(rows))])
    [cologne] = valid(features)
    assert cologne.properties["title"] == "Köln (Rhein)" and cologne.properties["subtitle"] == "Water level 412 cm · normal"


async def test_dwd_warnings(feed):
    square = [[[6, 50], [7, 50], [7, 51], [6, 50]]]
    item = lambda severity, group, area: {"geometry": {"type": "Polygon", "coordinates": square},
                                          "properties": {"SEVERITY": severity, "EC_GROUP": group, "AREADESC": area, "EVENT": "STURMBÖEN"}}
    data = {"features": [item("Severe", "WIND", "Köln"), item("Severe", "WIND", "Köln"), item("Minor", "FROST", "Bonn"),
                         item("Minor", "WIND", "Aachen"), {"geometry": None, "properties": {"EVENT": "x", "AREADESC": "y"}}]}
    (features, _), _ = await run(extra.dwd_warnings, feed, routes=[("GET", r"maps\.dwd\.de", answer(data))])
    titles = [f.properties["subtitle"] for f in valid(features, 2)]
    assert titles == ["Köln", "Aachen"]


async def test_ireland_warnings(feed):
    rows = [{"level": "yellow", "type": "Wind", "headline": "Gusty"}, {"level": "orange", "type": "Rain", "headline": "Heavy rain", "description": "Flooding likely"}]
    (features, _), _ = await run(extra.ireland_warnings, feed, routes=[("GET", r"met\.ie", answer(rows))])
    [ireland] = valid(features)
    assert ireland.properties["subtitle"] == "Highest level: Orange" and ireland.properties["Warnings"] == "Yellow Wind: Gusty; Orange Rain: Heavy rain"
    (features, note), _ = await run(extra.ireland_warnings, feed, routes=[("GET", r"met\.ie", answer([]))])
    assert features == [] and "No weather warnings" in note


async def test_wikipedia_and_commons(feed):
    wiki = {"query": {"pages": {"1": {"title": "Eiffel Tower", "coordinates": [{"lat": 48.858, "lon": 2.294}], "description": "Tower in Paris",
                                      "thumbnail": {"source": "https://upload.wikimedia.org/e.jpg"}, "extract": "A tower."},
                                "2": {"title": "No coordinates"}}}}
    (features, _), _ = await run(extra.wikipedia_nearby, feed, 48.858, 2.294, routes=[("GET", r"en\.wikipedia\.org", answer(wiki))])
    [tower] = valid(features)
    assert tower.properties["url"] == "https://en.wikipedia.org/wiki/Eiffel_Tower" and tower.properties["Summary"] == "A tower."
    commons = {"query": {"pages": {"9": {"title": "File:Tour Eiffel.jpg", "coordinates": [{"lat": 48.858, "lon": 2.294}],
                                         "imageinfo": [{"descriptionurl": "https://commons.wikimedia.org/wiki/File:x", "thumburl": "https://upload.wikimedia.org/t.jpg",
                                                        "extmetadata": {"Artist": {"value": "<a href='x'>Jane Doe</a>"}, "LicenseShortName": {"value": "CC BY-SA 4.0"}}}]}}}}
    (features, _), _ = await run(extra.commons_photos, feed, 48.858, 2.294, routes=[("GET", r"commons\.wikimedia\.org", answer(commons))])
    [photo] = valid(features)
    assert photo.properties["title"] == "Tour Eiffel" and photo.properties["Photographer"] == "Jane Doe" and photo.properties["Licence"] == "CC BY-SA 4.0"


async def test_power_plants(feed):
    csv_text = ("country_long,name,capacity_mw,latitude,longitude,primary_fuel,owner,commissioning_year,url\n"
                "France,Flamanville,2660,49.54,-1.88,Nuclear,EDF,1986,https://www.edf.fr\n"
                "France,Tiny,5,49,-1,Solar,,,\n")
    (features, _), _ = await run(extra.power_plants, feed, routes=[("GET", r"global-power-plant-database", answer(csv_text))])
    [plant] = valid(features)
    assert plant.properties["subtitle"] == "Nuclear · 2,660 MW · France" and plant.properties["_color"] == "#c084fc"


@pytest.mark.parametrize(("rows", "expected"), [
    ([{"time_tag": "t", "Kp": 2.33}], (2.33, "no storm", "t")),
    ([["time_tag", "Kp"], ["t2", "7.0"]], (7.0, "G3 storm", "t2")),
    ([], None),
    ([{"time_tag": "t", "Kp": None}], None),
])
async def test_geomagnetic(feed, rows, expected):
    result, _ = await run(extra.geomagnetic, feed, routes=[("GET", r"swpc\.noaa\.gov", answer(rows))])
    assert result == expected


async def test_geomagnetic_unavailable(feed):
    result, _ = await run(extra.geomagnetic, feed, routes=[("GET", r"swpc\.noaa\.gov", answer("x", 500))])
    assert result is None


async def test_aurora_note_carries_kp(feed, monkeypatch):
    async def aurora(client, *args):
        return ["feature"], "NOAA OVATION aurora forecast."

    monkeypatch.setattr(surface, "aurora", aurora)
    (features, note), _ = await run(extra.aurora_with_kp, feed, routes=[("GET", r"swpc\.noaa\.gov", answer([{"time_tag": "t", "Kp": 5.67}]))])
    assert features == ["feature"] and note.startswith("Geomagnetic activity now: Kp 5.7 (G1 storm). NOAA")


async def test_refugee_totals_fall_back_a_year(feed):
    def population(request):
        params = request.url.params
        if params["year"] == str(extra.datetime.now(extra.UTC).year - 1):
            return answer({"items": []})
        if "coo_all" in params:
            return answer({"items": [{"coo_iso": "SYR", "refugees": 6_000_000, "idps": 7_000_000}]})
        return answer({"items": [{"coa_iso": "TUR", "refugees": 3_000_000}, {"coa_iso": "SYR", "refugees": 10}]})

    table, calls = await run(more.refugee_totals, feed, routes=[("GET", r"api\.unhcr\.org", population)])
    year = extra.datetime.now(extra.UTC).year - 2
    assert table["SYR"] == [6_000_000, 10, 7_000_000, year] and table["TUR"] == [None, 3_000_000, None, year]
    assert len(calls.calls) == 4
