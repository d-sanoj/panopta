"""Live keyless feeds (live.py): cameras, NWS alerts with zone shapes, GDACS, tsunami messages, volcanoes,
radiosondes, internet outages, radiation, air sensors, Norwegian AIS, FAA delays and the 511 camera feeds."""

import sqlite3
from datetime import UTC, datetime, timedelta

import pytest

from app.services.feeds import live
from app.services.feeds.http import FeedError
from feedkit import answer, by_title, run, valid

NOW = datetime.now(UTC)
RECENT = (NOW - timedelta(minutes=5)).isoformat()
OLD = (NOW - timedelta(days=1)).isoformat()


def test_thin_and_polygons():
    ring = [[i * 0.0001, 0.0] for i in range(1000)] + [[0.5, 0.5]]
    thin = live._thin(ring, limit=100)
    assert len(thin) <= 102 and thin[0] == thin[-1]
    square = [[0, 0], [1, 0], [1, 1], [0, 0]]
    assert live._polygons({"type": "Polygon", "coordinates": [square, square]}) == [[square]]
    assert live._polygons({"type": "MultiPolygon", "coordinates": [[square], [square, square]]}) == [[square], [square]]
    assert live._polygons({"type": "Point", "coordinates": [0, 0]}) == [] and live._polygons(None) == []


def test_parse_time():
    assert live._parse_time("2026-12-10T10:00:00Z").tzinfo is not None
    assert live._parse_time("2026-12-10T10:00:00").tzinfo == UTC
    assert live._parse_time("yesterday") is None


async def test_maryland_cameras_only_trusted_streams(feed):
    rows = [{"cctvIp": "strmr5.sha.maryland.gov", "id": "a" * 24, "commMode": "ONLINE", "lat": 39.3, "lon": -76.6, "description": "I-95 at MD 43", "milePost": "64.2"},
            {"cctvIp": "evil.example.com", "id": "a" * 24, "commMode": "ONLINE", "lat": 39.3, "lon": -76.6},
            {"cctvIp": "strmr5.sha.maryland.gov", "id": "../../etc", "commMode": "ONLINE", "lat": 39.3, "lon": -76.6},
            {"cctvIp": "strmr5.sha.maryland.gov", "id": "b" * 24, "commMode": "OFFLINE", "lat": 39.3, "lon": -76.6}]
    (features, _), _ = await run(live.maryland_cameras, feed, routes=[("GET", r"chart\.maryland\.gov", answer(rows))])
    [camera] = valid(features)
    assert camera.properties["Live HLS"] == f"https://strmr5.sha.maryland.gov/rtplive/{'a' * 24}/playlist.m3u8"
    assert camera.properties["Mile post"] == 64.2


async def test_nws_alerts_use_zone_shapes_and_cache_them(feed, tmp_path, monkeypatch):
    monkeypatch.setattr(live, "ZONES", tmp_path / "zones")
    square = [[-97, 35], [-96, 35], [-96, 36], [-97, 35]]
    alerts = {"features": [
        {"geometry": {"type": "Polygon", "coordinates": [square]},
         "properties": {"id": "urn:1", "event": "Tornado Warning", "areaDesc": "Oklahoma County", "severity": "Extreme"}},
        {"geometry": None, "properties": {"event": "Wind Advisory", "severity": "Moderate",
                                          "affectedZones": ["https://api.weather.gov/zones/forecast/OKZ025", "https://bad.example/zone"]}},
        {"geometry": None, "properties": {"event": "No shape", "affectedZones": []}}]}
    zone = {"geometry": {"type": "MultiPolygon", "coordinates": [[square]]}}
    (features, _), calls = await run(live.nws_alerts, feed, routes=[
        ("GET", r"alerts/active", answer(alerts)), ("GET", r"zones/forecast/OKZ025$", answer(zone))])
    titles = by_title(valid(features, 2))
    assert titles["Tornado Warning"].properties["_color"] == "#ff3b6b"
    assert titles["Tornado Warning"].properties["url"] == "https://alerts.weather.gov/search?id=urn:1"
    assert titles["Wind Advisory"].geometry["type"] == "MultiPolygon"
    assert (tmp_path / "zones" / "forecast-OKZ025.json").exists()
    # Second time the zone comes from disk.
    (features, _), calls = await run(live.nws_alerts, feed, routes=[("GET", r"alerts/active", answer(alerts))])
    assert len(valid(features, 2)) == 2 and len(calls.calls) == 1


async def test_nws_zone_failure_drops_only_that_alert(feed, tmp_path, monkeypatch):
    monkeypatch.setattr(live, "ZONES", tmp_path / "zones")
    alerts = {"features": [{"geometry": None, "properties": {"event": "Flood Watch", "affectedZones": ["https://api.weather.gov/zones/county/TXC001"]}}]}
    (features, _), _ = await run(live.nws_alerts, feed, routes=[
        ("GET", r"alerts/active", answer(alerts)), ("GET", r"zones/county", answer("<html>", 503))])
    assert features == []


async def test_gdacs_keeps_each_types_last_answer(feed, monkeypatch):
    monkeypatch.setattr(live, "_gdacs_last", {})
    event = {"features": [{"geometry": {"type": "Point", "coordinates": [120.5, 15.2]},
                           "properties": {"name": "Typhoon X", "eventtype": "TC", "alertlevel": "Red", "country": "Philippines",
                                          "url": {"report": "https://www.gdacs.org/report"}, "severitydata": {"severitytext": "Cat 4"}}},
                          {"geometry": {"type": "Polygon", "coordinates": []}, "properties": {}}]}

    def by_type(request):
        return answer(event) if request.url.params["eventtype"] == "TC" else answer("<html>", 502)

    (features, _), _ = await run(live.gdacs, feed, routes=[("GET", r"gdacs\.org", by_type)])
    [storm] = valid(features)
    assert storm.properties["_color"] == "#ff4d4d" and storm.properties["Severity"] == "Cat 4"
    # GDACS down entirely: the previous typhoon is still shown.
    (features, _), _ = await run(live.gdacs, feed, routes=[("GET", r"gdacs\.org", answer("", 500))])
    assert len(features) == 1
    monkeypatch.setattr(live, "_gdacs_last", {})
    with pytest.raises(FeedError, match="no events"):
        await run(live.gdacs, feed, routes=[("GET", r"gdacs\.org", answer(b""))])


TSUNAMI = """<feed xmlns="http://www.w3.org/2005/Atom" xmlns:geo="http://www.w3.org/2003/01/geo/wgs84_pos#">
  <entry><title>Tsunami Information Statement Number 1</title><updated>2026-12-10T01:00:00Z</updated>
    <geo:lat>51.2</geo:lat><geo:long>-178.3</geo:long>
    <summary type="xhtml"><div>Category: <strong>Information</strong> Bulletin Issue Time: 0100 UTC
      Preliminary Magnitude: 6.1(Mwp) Lat/Lon: 51.2 / -178.3 Note: There is no tsunami danger. Definition: x</div></summary>
    <link href="https://www.tsunami.gov/events/PAAQ/2026/x.txt"/><link href="https://www.tsunami.gov/x.html"/></entry></feed>"""


async def test_tsunami_messages(feed):
    def by_center(request):
        return answer(TSUNAMI) if "PAAQ" in request.url.path else answer("not xml <")

    (features, _), _ = await run(live.tsunami, feed, routes=[("GET", r"tsunami\.gov", by_center)])
    [message] = valid(features)
    assert message.properties["Category"] == "Information" and message.properties["Magnitude"] == "6.1(Mwp)"
    assert message.properties["Note"] == "There is no tsunami danger."
    assert message.properties["url"].endswith(".txt") and "NTWC" in message.properties["subtitle"]


async def test_volcanoes(feed, monkeypatch):
    monkeypatch.setattr(live, "_volcano_places", {"at": 0.0, "rows": {}})
    places = [{"vnum": "311240", "latitude": 19.4, "longitude": -155.3, "elevation_m": 1222}]
    elevated = [{"vnum": "311240", "volcano_name": "Kilauea", "alert_level": "WATCH", "color_code": "ORANGE",
                 "notice_url": "https://volcanoes.usgs.gov/n", "obs_fullname": "HVO"}]
    (features, _), _ = await run(live.volcanoes, feed, routes=[
        ("GET", r"volcanoesGVP", answer(places)), ("GET", r"getElevatedVolcanoes", answer(elevated))])
    [kilauea] = valid(features)
    assert kilauea.properties["subtitle"] == "Watch · aviation Orange" and kilauea.properties["_color"] == "#ff9f43"
    assert kilauea.properties["Elevation (m)"] == 1222


async def test_sondes(feed):
    data = {"S123": {"datetime": RECENT, "lat": 51.0, "lon": 0.1, "alt": 21000.4, "vel_v": 5.2, "vel_h": 12.0, "heading": 80, "type": "RS41"},
            "S124": {"datetime": RECENT, "lat": 51.0, "lon": 0.1, "vel_v": -9, "vel_h": 0.5, "heading": 80},
            "S125": {"datetime": OLD, "lat": 51.0, "lon": 0.1}}
    (features, _), _ = await run(live.sondes, feed, routes=[("GET", r"sondehub\.org", answer(data))])
    titles = by_title(valid(features, 2))
    assert titles["Radiosonde S123"].properties["subtitle"] == "RS41 · rising" and titles["Radiosonde S123"].properties["Track (°)"] == 80
    assert titles["Radiosonde S124"].properties["subtitle"].endswith("falling") and "Track (°)" not in titles["Radiosonde S124"].properties


async def test_outages_group_by_country(feed):
    data = {"data": [
        {"entity": {"type": "country", "name": "Iran"}, "level": "critical", "datasource": "bgp", "time": 1796900000},
        {"entity": {"type": "region", "name": "Tehran", "attrs": {"country_name": "Iran"}}, "level": "warning", "datasource": "ping-slash24"},
        {"entity": {"type": "region", "name": "Bavaria", "attrs": {"country_name": "Germany"}}, "level": "warning", "datasource": "merit-nt"},
        {"entity": {"type": "asn", "name": "AS1"}}, {"entity": {"type": "country", "name": "Atlantis"}}]}
    (features, _), _ = await run(live.outages, feed, routes=[("GET", r"ioda\.inetintel", answer(data))])
    titles = by_title(valid(features, 2))
    iran = titles["Internet outage signal: Iran"]
    assert iran.properties["Level"] == "Critical" and iran.properties["Regions"] == "Tehran" and iran.properties["subtitle"].endswith("national")
    assert titles["Internet outage signal: Germany"].properties["subtitle"] == "Warning · 1 region(s)"


async def test_radiation_latest_per_device(feed):
    rows = [{"device_id": 7, "value": 40, "unit": "cpm", "latitude": 37.4, "longitude": 141.0, "captured_at": "2026-12-10T10:00:00Z"},
            {"device_id": 7, "value": 30, "unit": "cpm", "latitude": 37.4, "longitude": 141.0, "captured_at": "2026-12-10T09:00:00Z"},
            {"device_id": None, "value": 0.1, "unit": "usv", "latitude": 35.0, "longitude": 139.0},
            {"device_id": 9, "value": None, "unit": "cpm", "latitude": 35.0, "longitude": 139.0}]
    (features, _), _ = await run(live.radiation, feed, routes=[("GET", r"safecast\.org", answer(rows))])
    titles = by_title(valid(features, 2))
    assert titles["40 cpm"].properties["Approx. dose (µSv/h)"] == round(40 / 334, 3)
    assert titles["0.1 usv"].properties["subtitle"] == "Safecast reading"


async def test_air_sensors(feed):
    rows = [{"location": {"id": 1, "latitude": "52.5", "longitude": "13.4", "country": "DE", "indoor": 0}, "timestamp": "2026-12-10 10:00:00",
             "sensordatavalues": [{"value_type": "P2", "value": "12.5"}, {"value_type": "P1", "value": "20"}]},
            {"location": {"id": 1, "latitude": "52.5", "longitude": "13.4"}, "timestamp": "2026-12-10 09:00:00",
             "sensordatavalues": [{"value_type": "P2", "value": "99"}]},
            {"location": {"id": 2, "indoor": 1}, "sensordatavalues": [{"value_type": "P2", "value": "5"}]},
            {"location": {"id": 3}, "sensordatavalues": [{"value_type": "P2", "value": "5000"}]}]
    (features, _), _ = await run(live.air_sensors, feed, routes=[("GET", r"sensor\.community", answer(rows))])
    [sensor] = valid(features)
    assert sensor.properties["PM2.5 (µg/m³)"] == 12.5 and sensor.properties["_color"] == "#ffd43b"


async def test_norway_ships(feed):
    data = {"features": [
        {"geometry": {"coordinates": [[5.0, 60.0], [5.1, 60.1]]},
         "properties": {"ship_name": "HURTIGRUTEN [80%]", "mmsi": 257000000, "date_time_utc": RECENT, "cog": 45, "speed": 12,
                        "true_heading": 511, "ship_type": 60, "destination": " BERGEN ", "callsign": ""}},
        {"geometry": {"coordinates": [[5.0, 60.0]]}, "properties": {"mmsi": 1, "date_time_utc": OLD}}]}
    (features, _), _ = await run(live.norway_ships, feed, routes=[("GET", r"kystverket\.no", answer(data))])
    [ship] = valid(features)
    assert ship.properties["title"] == "HURTIGRUTEN" and ship.geometry["coordinates"] == [5.1, 60.1]
    assert ship.properties["Course (°)"] == 45 and "Heading (°)" not in ship.properties
    assert ship.properties["Ship type"] == "Passenger" and ship.properties["Destination"] == "BERGEN"


FAA = """<AIRPORT_STATUS_INFORMATION><Update_Time>Tue Dec 10 12:00:00 2026 GMT</Update_Time>
  <Delay_type><Name>Ground Delay Programs</Name><Ground_Delay_List><Ground_Delay><ARPT>SFO</ARPT><Reason>low ceilings</Reason>
    <Avg>45 minutes</Avg><Max>1 hour</Max></Ground_Delay></Ground_Delay_List></Delay_type>
  <Delay_type><Name>Airport Closures</Name><Airport_Closure_List>
    <Airport><ARPT>JFK</ARPT><Reason>runway work</Reason><Start>now</Start><Reopen>14:00</Reopen></Airport>
    <Airport><ARPT>XXX</ARPT><Reason>!XXX CLSD TO NON SKED TRANSIENT GA ACFT</Reason></Airport></Airport_Closure_List></Delay_type>
</AIRPORT_STATUS_INFORMATION>"""


async def test_airport_delays(feed, tmp_path, monkeypatch):
    db = tmp_path / "routes.sqlite"
    with sqlite3.connect(db) as connection:
        connection.execute("CREATE TABLE Airport (Iata TEXT, Icao TEXT, Name TEXT, Latitude REAL, Longitude REAL)")
        connection.executemany("INSERT INTO Airport VALUES (?,?,?,?,?)", [
            ("SFO", "KSFO", "San Francisco International", 37.62, -122.38), ("JFK", "KJFK", "John F Kennedy", 40.64, -73.78)])

    async def ensure(client):
        return db

    monkeypatch.setattr(live.route_table, "ensure", ensure)
    (features, note), _ = await run(live.airport_delays, feed, routes=[("GET", r"nasstatus\.faa\.gov", answer(FAA))])
    titles = by_title(valid(features, 2))
    sfo = titles["SFO · San Francisco International"]
    assert sfo.properties["Status 1"] == "Ground Delay Programs: low ceilings · avg 45 minutes · max 1 hour"
    assert titles["JFK · John F Kennedy"].properties["Status 1"].endswith("reopens 14:00")
    assert "Dec 10" in note
    empty = "<AIRPORT_STATUS_INFORMATION><Update_Time>noon</Update_Time></AIRPORT_STATUS_INFORMATION>"
    (features, note), _ = await run(live.airport_delays, feed, routes=[("GET", r"nasstatus", answer(empty))])
    assert features == [] and note == "No FAA delays reported at noon."


@pytest.mark.parametrize("layer_id", sorted(live.FIVE_ONE_ONE))
async def test_511_cameras(feed, monkeypatch, layer_id):
    variable, base, *_ = live.FIVE_ONE_ONE[layer_id]
    monkeypatch.setenv(variable, "test-key")
    rows = [{"Location": "I-94 at Exit 1", "Roadway": "I-94 ", "Direction": "Unknown", "Latitude": 43.0, "Longitude": -89.4,
             "Views": [{"Url": "https://cams.example/1.jpg", "VideoUrl": "https://cams.example/1.m3u8", "Status": "Enabled"},
                       {"Url": "https://cams.example/2.jpg", "Status": "Disabled"}]}]
    (features, note), calls = await run(live.five_one_one(layer_id), feed, routes=[("GET", r"/api/v2/get/cameras", answer(rows))])
    [camera] = valid(features)
    assert camera.properties["subtitle"] == "I-94" and camera.properties["Live HLS"] == "https://cams.example/1.m3u8"
    assert "key=test-key" in str(calls.calls[0].request.url) and variable in note
