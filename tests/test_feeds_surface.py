"""surface.py: city cameras, wildlife, wrecks, radio, buoys, aurora, GTFS-Realtime transit, Open-Meteo weather,
place search and the regional wind-arrow grid."""

import json
import math
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit

import pytest
from google.transit import gtfs_realtime_pb2

from app.services.feeds import surface
from app.services.feeds.http import FeedError
from feedkit import answer, run, valid


async def test_singapore(feed):
    data = {"items": [{"cameras": [{"camera_id": "1701", "location": {"latitude": 1.3, "longitude": 103.8}, "image": "https://images.data.gov.sg/1701.jpg", "timestamp": "t"}]}]}
    (features, _), _ = await run(surface.singapore, feed, routes=[("GET", r"api\.data\.gov\.sg", answer(data))])
    assert valid(features)[0].properties["title"] == "Singapore traffic camera 1701"


async def test_river_cameras_need_a_recent_image(feed):
    recent = (datetime.now(UTC) - timedelta(hours=2)).isoformat()
    base = {"camId": "VA_Potomac", "camName": "Potomac at Little Falls", "lat": 38.95, "lng": -77.13, "smallDir": "https://apps.usgs.gov/hivis/small/", "nwisId": "01646500"}
    rows = [{**base, "newestImageDT": recent}, {**base, "newestImageDT": "2020-01-01T00:00:00+00:00"},
            {**base, "newestImageDT": "2026-12-10T10:00:00"}, {**base, "newestImageDT": "garbage"}, {**base, "newestImageDT": recent, "hideCam": True}]
    (features, _), _ = await run(surface.river_cameras, feed, routes=[("GET", r"nims/v0/cameras", answer(rows))])
    [camera] = valid(features)
    assert camera.properties["photo"] == "https://apps.usgs.gov/hivis/small/VA_Potomac_newest.jpg"
    assert camera.properties["url"] == "https://waterdata.usgs.gov/monitoring-location/01646500/"


async def test_london_cameras(feed):
    rows = [{"commonName": "A40 Westway", "lat": 51.52, "lon": -0.2,
             "additionalProperties": [{"key": "available", "value": "true"}, {"key": "imageUrl", "value": "https://s3-eu-west-1.amazonaws.com/jamcams/1.jpg"}]},
            {"commonName": "Off", "lat": 51.5, "lon": -0.1, "additionalProperties": [{"key": "available", "value": "false"}]}]
    (features, _), _ = await run(surface.london_cameras, feed, routes=[("GET", r"api\.tfl\.gov\.uk", answer(rows))])
    assert [f.properties["title"] for f in valid(features)] == ["A40 Westway"]


async def test_washington_cameras_convert_web_mercator(feed):
    x, y = -122.33 * math.pi / 180 * 6378137, math.log(math.tan(math.pi / 4 + math.radians(47.6) / 2)) * 6378137
    data = {"features": [{"geometry": {"x": x, "y": y}, "attributes": {"CameraTitle": "I-5 at Mercer – NB", "ImageURL": "https://images.wsdot.wa.gov/nw/005vc16.jpg"}},
                         {"geometry": {"x": 0, "y": 3e7}, "attributes": {"CameraTitle": "Off the map"}}]}
    body = json.dumps(data, ensure_ascii=False).encode("cp1252")
    (features, _), _ = await run(surface.washington_cameras, feed, routes=[("GET", r"data\.wsdot\.wa\.gov", answer(body))])
    [camera] = valid(features)
    assert camera.geometry["coordinates"] == pytest.approx([-122.33, 47.6], abs=1e-6) and "–" in camera.properties["title"]


async def test_wildlife_shipwrecks_radio(feed):
    inat = {"results": [{"geojson": {"type": "Point", "coordinates": [-0.1, 51.5]}, "taxon": {"name": "Vulpes vulpes", "preferred_common_name": "Red Fox"},
                         "uri": "https://www.inaturalist.org/observations/1", "observed_on": "2026-12-09"}]}
    (features, _), calls = await run(surface.wildlife, feed, 89.9, 179.9, routes=[("GET", r"inaturalist\.org", answer(inat))])
    assert valid(features)[0].properties["title"] == "Red Fox"
    assert calls.calls[0].request.url.params["nelat"] == "90" and calls.calls[0].request.url.params["nelng"] == "180"

    wrecks = {"features": [{"geometry": {"type": "Point", "coordinates": [-5, 50]}, "properties": {"name": "HMS X", "country": "UK", "sink_yr": 1917, "source_inf": "UKHO"}},
                           {"geometry": {"type": "Point", "coordinates": [-5, 50]}, "properties": {"name": "Copied", "source_inf": "Wrecksite.eu"}}]}
    (features, _), _ = await run(surface.shipwrecks, feed, routes=[("GET", r"emodnet", answer(wrecks))])
    assert [f.properties["title"] for f in valid(features)] == ["HMS X"]  # wrecksite.eu terms forbid reuse

    stations = [{"name": "Radio Paradise", "country": "USA", "geo_lat": 39.7, "geo_long": -121.8, "url_resolved": "https://stream.radioparadise.com/aac-320", "homepage": "https://radioparadise.com"},
                {"name": "No geo", "geo_lat": None, "geo_long": None}]
    (features, _), _ = await run(surface.radio, feed, routes=[("GET", r"radio-browser\.info", answer(stations))])
    assert valid(features)[0].properties["Stream"].startswith("https://")


async def test_buoys(feed):
    text = ("#STN     LAT      LON  YYYY MM DD hh mm WDIR WSPD   GST WVHT  DPD APD MWD   PRES  PTDY  ATMP  WTMP  DEWP  VIS   TIDE\n"
            "#text    deg      deg   yr mo day hr mn degT  m/s   m/s   m   sec sec degT   hPa   hPa  degC  degC  degC  nmi     ft\n"
            "41001   34.7    -72.2  2026 12 10 12 00  250  8.0  10.0  2.1   9   6  240 1015.0 +0.3  12.5  20.1   MM   MM    MM\n"
            "short line\n")
    (features, _), _ = await run(surface.buoys, feed, routes=[("GET", r"ndbc\.noaa\.gov", answer(text))])
    [buoy] = valid(features)
    assert buoy.properties["Wind (m/s)"] == 8.0 and buoy.properties["Significant wave height (m)"] == 2.1
    assert buoy.properties["Air (°C)"] == 12.5 and buoy.properties["UTC observation"] == "2026-12-10 12:00"


async def test_aurora_samples_a_two_degree_grid(feed):
    data = {"Forecast Time": "t", "coordinates": [[200, 66, 40], [201, 66, 90], [10, 70, 5], [358, 64, 15]]}
    (features, _), _ = await run(surface.aurora, feed, routes=[("GET", r"ovation_aurora", answer(data))])
    assert sorted(f.geometry["coordinates"][0] for f in valid(features, 2)) == [-160, -2]


def test_transit_sources_serve_the_view():
    assert any(urlsplit(row["url"]).hostname == "cdn.mbta.com" for row in surface.transit_sources(42.36, -71.06))
    assert surface.transit_sources(-80, 0) == []
    # No view is served by more feeds than are asked for it.
    assert all(len(surface.transit_sources(row["lat"], row["lon"])) < surface.TRANSIT_FEEDS for row in surface.transit_catalog())
    assert surface.distance_km(0, 0, 0, 180) == pytest.approx(math.pi * 6371, rel=1e-3)


def test_transit_sources_go_from_local_to_national(monkeypatch):
    rows = [{"id": "country", "lat": 50, "lon": 10, "radius": 400, "box": [47, 6, 53, 14]},
            {"id": "city", "lat": 50, "lon": 10, "radius": 20, "box": [49.9, 9.9, 50.1, 10.1]},
            {"id": "neighbour", "lat": 50, "lon": 10.3, "radius": 10, "box": [49.9, 10.12, 50.1, 10.4]},
            {"id": "far", "lat": 60, "lon": 10, "radius": 20, "box": [59.9, 9.9, 60.1, 10.1]},
            {"id": "circle", "lat": 50.05, "lon": 10, "radius": 30}]  # a list written before the boxes came
    monkeypatch.setattr(surface, "transit_catalog", lambda: rows)
    assert [row["id"] for row in surface.transit_sources(50, 10)] == ["city", "circle", "country", "neighbour"]


def vehicle_feed(*, route="Red", lat=42.36, lon=-71.06, speed=10.0, bearing=370.0, asked=None):
    message = gtfs_realtime_pb2.FeedMessage()
    message.header.gtfs_realtime_version = "2.0"
    if asked:
        message.header.timestamp = asked
    entity = message.entity.add(id="e1")
    entity.vehicle.position.latitude, entity.vehicle.position.longitude = lat, lon
    entity.vehicle.position.speed, entity.vehicle.position.bearing = speed, bearing
    entity.vehicle.trip.route_id = route
    entity.vehicle.vehicle.id, entity.vehicle.vehicle.label = "v1", "1850"
    entity.vehicle.timestamp = 1796900000
    zero = message.entity.add(id="zero").vehicle.position  # (0, 0) is a placeholder, not a position
    zero.latitude, zero.longitude = 0, 0
    message.entity.add(id="none")
    return message.SerializeToString()


async def test_load_transit(feed):
    provider = next(row for row in surface.transit_catalog() if urlsplit(row["url"]).hostname == "cdn.mbta.com")
    rows, _ = await run(surface.load_transit, feed, provider, routes=[("GET", r"cdn\.mbta\.com", answer(vehicle_feed()))])
    [bus] = valid(rows)
    assert bus.properties["title"] == "MBTA · Red" and bus.properties["Speed (km/h)"] == 36.0
    assert bus.properties["Vehicle ID"] == f"{provider['id']}:v1" and "Heading (°)" not in bus.properties  # 370° is not a bearing
    with pytest.raises(FeedError, match="GTFS-Realtime"):
        await run(surface.load_transit, feed, provider, routes=[("GET", r"cdn\.mbta\.com", answer(b"\xff\xfe<html>"))])


async def test_load_transit_leaves_out_what_is_not_driving(feed):
    provider = {"id": "a", "name": "Alpha", "region": "R", "url": "https://a.example/vp.pb", "license_url": "https://a.example", "credit": "A"}
    for body, found in ((b"", None), (vehicle_feed(lat=95), 0), (vehicle_feed(lat=-5.98386, lon=-1.36308), 0), (vehicle_feed(asked=1796900000 + 60), 1), (vehicle_feed(asked=1796900000 + 86_400), 0)):
        rows, _ = await run(surface.load_transit, feed, provider, routes=[("GET", r"a\.example", answer(body))])
        assert rows is None if found is None else len(rows) == found


async def test_entur_skips_mainline_rail(feed):
    provider = {"id": "entur", "name": "Entur", "region": "Norway", "without_routes": ["VYG", "GJB"], "url": "https://api.entur.io/x.pb", "license_url": "https://entur.no", "credit": "Entur"}
    rows, _ = await run(surface.load_transit, feed, provider, routes=[("GET", r"api\.entur\.io", answer(vehicle_feed(route="VYG:Line:R10", lat=59.9, lon=10.7)))])
    assert rows == []
    rows, _ = await run(surface.load_transit, feed, provider, routes=[("GET", r"api\.entur\.io", answer(vehicle_feed(route="RUT:Line:31", lat=59.9, lon=10.7)))])
    assert len(valid(rows)) == 1


async def test_transit_merges_sources_and_reports_failures(feed, monkeypatch):
    providers = [{"id": "a", "name": "Alpha", "region": "R", "url": "https://a.example/vp.pb", "license_url": "https://a.example", "credit": "A"},
                 {"id": "b", "name": "Beta", "region": "R", "url": "https://b.example/vp.pb", "license_url": "https://b.example", "credit": "B"}]
    monkeypatch.setattr(surface, "transit_sources", lambda lat, lon: providers)
    (features, note, _, partial), _ = await run(surface.transit, feed, 42.36, -71.06, routes=[
        ("GET", r"a\.example", answer(vehicle_feed())), ("GET", r"b\.example", answer("x", 503))])
    assert len(valid(features)) == 1 and note == "Sources: Alpha. Temporarily unavailable: Beta." and partial
    feed.cache.clear()
    (features, note, _, partial), _ = await run(surface.transit, feed, 42.36, -71.06, routes=[
        ("GET", r"a\.example", answer(vehicle_feed())), ("GET", r"b\.example", answer(vehicle_feed(lat=42.361)))])
    assert len(valid(features)) == 1 and note == "Sources: Alpha, Beta." and not partial  # the same bus in both
    feed.cache.clear()
    # An empty answer may mean that nothing runs or that the system is down: never a certain zero.
    (features, note, _, partial), _ = await run(surface.transit, feed, 42.36, -71.06, routes=[("GET", r"\.example", answer(b""))])
    assert features == [] and note == "Sent an empty answer, so perhaps nothing is running: Alpha, Beta." and partial
    feed.cache.clear()
    with pytest.raises(FeedError, match="could not be reached"):
        await run(surface.transit, feed, 42.36, -71.06, routes=[("GET", r"\.example", answer("x", 500))])
    monkeypatch.setattr(surface, "transit_sources", lambda lat, lon: [])
    features, note, _, partial = await surface.transit(feed, 0, 0)
    assert features == [] and "No registered" in note and partial  # no feed here: finding none is not a count of zero


@pytest.mark.parametrize(("field", "model", "host", "title"), [("forecast", "ecmwf_ifs025", r"api\.open-meteo\.com", "Current modeled weather"),
                                                               ("air", None, r"air-quality-api\.open-meteo\.com", "Estimated air quality")])
async def test_weather(feed, field, model, host, title):
    data = {"current": {"time": "2026-12-10T12:00", "interval": 900, "temperature_2m": 4.2, "pm2_5": 8},
            "current_units": {"temperature_2m": "°C"}}
    (features, _), calls = await run(surface.weather, feed, 51.5, -0.12, field=field, model=model, routes=[("GET", host, answer(data))])
    [here] = valid(features)
    assert here.properties["title"] == title and here.properties["Temperature 2M (°C)"] == 4.2 and here.properties["Pm2 5 (index)"] == 8
    assert "Interval (index)" not in here.properties
    assert calls.calls[0].request.url.params.get("models") == model


async def test_place_search(feed):
    data = {"features": [{"geometry": {"type": "Point", "coordinates": [2.35, 48.85]}, "properties": {"name": "Paris", "state": "Île-de-France", "country": "France"}}]}
    features, _ = await run(surface.place_search, feed, "paris", routes=[("GET", r"photon\.komoot\.io", answer(data))])
    assert valid(features)[0].properties["subtitle"] == "Île-de-France, France"


async def test_wind_grid_draws_downwind_arrows(feed):
    def forecast(request):
        count = len(request.url.params["latitude"].split(","))
        rows = [{"current": {"wind_speed_10m": 20, "wind_direction_10m": 270, "time": "t"}} for _ in range(count)]
        rows[0] = {"current": {"wind_speed_10m": 0.2, "wind_direction_10m": 0}}  # calm: a point, no arrow
        rows[1] = {"current": {}}
        return answer(rows)

    (features, _), _ = await run(surface.wind_grid, feed, 10, 20, model="gfs_seamless", routes=[("GET", r"api\.open-meteo\.com", forecast)])
    points = [f for f in features if f.geometry["type"] == "Point"]
    arrows = [f for f in features if f.geometry["type"] == "MultiLineString"]
    assert len(points) == 24 and len(arrows) == 23
    (start, tip), _ = arrows[0].geometry["coordinates"]
    assert tip[0] > start[0] and tip[1] == pytest.approx(start[1])  # wind from the west blows east


async def test_wind_grid_trims_cells_near_the_pole(feed):
    _, calls = await run(surface.wind_grid, feed, 84, 0, model="gfs_seamless", routes=[("GET", r"open-meteo", answer({"current": {}}))])
    latitudes = {float(value) for value in calls.calls[0].request.url.params["latitude"].split(",")}
    assert latitudes == {82.0, 83.0, 84.0}  # 85° and 86° are dropped
