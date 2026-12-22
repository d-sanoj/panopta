"""The public-data routes (controllers/layers.py): layer snapshots and the status panel, aircraft and satellite
look-ups, imagery, sky, TomTom's daily budget, buildings, places, regions, directions and tile proxies. Upstream
functions are replaced where the feed has its own tests; HTTP is answered with respx where the route reads it."""

import gzip
import json
from datetime import UTC, datetime
from time import time

import pytest

from app.controllers import layers as routes
from app.services import buildings, overture, places
from app.services import recent_imagery as latest
from app.services.feeds import aviation, drones, iss_telemetry, optional, orbits, tools, wind, world
from app.services.feeds.catalog import DATA_LOADERS, LAYERS
from app.services.feeds.geo import point
from app.services.feeds.http import FeedError
from feedkit import answer


async def _raise(*_args, message="The upstream is down.", **_kwargs):
    raise FeedError(message)


def returns(value):
    async def loader(*_args, **_kwargs):
        return value
    return loader


def fails(message="The upstream is down."):
    async def loader(*_args, **_kwargs):
        raise FeedError(message)
    return loader


@pytest.fixture
def client(app_with):
    return app_with()


def test_catalog_routes(client):
    ids = {layer["id"] for layer in client.get("/api/v1/layers").json()}
    assert "earthquakes" in ids and len(ids) > 100
    assert client.get("/api/v1/library").status_code == 200
    assert any(row["id"] == "mbta" for row in client.get("/api/v1/transit/sources").json())


def test_layer_snapshot_and_status(client, monkeypatch):
    monkeypatch.setitem(DATA_LOADERS, "earthquakes", returns(([point(10, 20, "Quake", "M5")], "test note")))
    snapshot = client.get("/api/v1/layers/earthquakes/features").json()
    assert snapshot["features"][0]["properties"]["title"] == "Quake" and snapshot["note"] == "test note"
    monkeypatch.setitem(DATA_LOADERS, "volcano-alerts", fails("USGS is down."))
    response = client.get("/api/v1/layers/volcano-alerts/features")
    assert response.status_code == 502 and response.json()["detail"] == "USGS is down."
    status = {row["id"]: row for row in client.get("/api/v1/status").json()["layers"]}
    assert status["earthquakes"]["state"] == "ok" and status["earthquakes"]["count"] == 1
    assert status["volcano-alerts"]["state"] == "error" and status["volcano-alerts"]["error"] == "USGS is down."
    assert client.get("/api/v1/layers/no-such-layer/features").status_code == 404


def test_local_layer_needs_a_place_and_its_coverage(client, monkeypatch):
    assert client.get("/api/v1/layers/wikipedia/features").status_code == 422
    seen = []

    async def loader(feed, lat, lon):
        seen.append((lat, lon))
        return [], "ok"

    monkeypatch.setitem(DATA_LOADERS, "wikipedia", loader)
    client.get("/api/v1/layers/wikipedia/features", params={"lat": 48.8566, "lon": 2.3522})
    assert seen == [(48.86, 2.36)]  # Wikipedia rounds the view to 1/50 of a degree, so nearby views share a fetch
    monkeypatch.setitem(LAYERS, "wikipedia", LAYERS["wikipedia"].model_copy(update={"bbox": (-10.0, 35.0, 30.0, 60.0)}))
    snapshot = client.get("/api/v1/layers/wikipedia/features", params={"lat": 10, "lon": 0}).json()
    assert snapshot["features"] == [] and "outside" in snapshot["note"] and len(seen) == 1


def test_aircraft_routes(client, monkeypatch):
    monkeypatch.setattr(aviation, "find_aircraft", returns([point(1, 2, "UAL837")]))
    assert client.get("/api/v1/aircraft/search", params={"q": "ual 837"}).json()["features"][0]["properties"]["title"] == "UAL837"
    monkeypatch.setattr(aviation, "find_aircraft", fails("Give a call sign, registration or ICAO address."))
    assert client.get("/api/v1/aircraft/search", params={"q": "zz"}).status_code == 422
    monkeypatch.setattr(aviation, "aircraft_details", returns({"registration": "N12345"}))
    assert client.get("/api/v1/aircraft/A1B2C3").json() == {"registration": "N12345"}
    monkeypatch.setattr(aviation, "aircraft_track", fails())
    assert client.get("/api/v1/aircraft/a1b2c3/track").status_code == 502
    assert client.get("/api/v1/aircraft/xyz").status_code == 422
    assert client.get("/api/v1/vessels/123456789/track").status_code == 404


def test_flight_route(client, monkeypatch):
    monkeypatch.setattr(world, "flight_route", returns(None))
    assert client.get("/api/v1/flights/XX1/route").status_code == 404
    monkeypatch.setattr(world, "flight_route", returns({"airline": "United"}))
    assert client.get("/api/v1/flights/UAL837/route").json() == {"airline": "United"}
    assert client.get("/api/v1/flights/UAL-837/route").status_code == 404 or client.get("/api/v1/flights/UAL-837/route").status_code == 422


def test_satellite_routes(client, monkeypatch):
    far = time() + (orbits.MAX_SHIFT_DAYS + 1) * 86400
    assert client.get("/api/v1/satellites/rings", params={"layer": "sat-nothing"}).status_code == 404
    layer = next(iter(orbits.CLASSES))
    assert client.get("/api/v1/satellites/rings", params={"layer": layer, "t": far}).status_code == 422
    monkeypatch.setattr(orbits, "class_rings", fails("CelesTrak is down."))
    assert client.get("/api/v1/satellites/rings", params={"layer": layer}).status_code == 502
    assert client.get("/api/v1/satellites/positions", params={"layer": "iss", "t": time()}).status_code == 422
    assert client.get("/api/v1/satellites/positions", params={"layer": layer, "t": far}).status_code == 422

    async def bad_ids(*_args):
        raise ValueError("Unknown NORAD id.")

    monkeypatch.setattr(orbits, "positions_at", bad_ids)
    assert client.get("/api/v1/satellites/positions", params={"layer": "iss", "t": time(), "ids": "25544"}).status_code == 502
    monkeypatch.setattr(orbits, "positions_at", fails())
    assert client.get("/api/v1/satellites/positions", params={"layer": "iss", "t": time() + 1, "ids": "25544"}).status_code == 502
    assert client.get("/api/v1/satellites/25544/orbit", params={"t": far}).status_code == 422
    monkeypatch.setattr(orbits, "orbit_track", returns({"points": []}))
    assert client.get("/api/v1/satellites/25544/orbit", params={"t": time()}).json() == {"points": []}
    monkeypatch.setattr(orbits, "orbit_track", fails())
    assert client.get("/api/v1/satellites/25545/orbit").status_code == 502
    monkeypatch.setattr(orbits, "passes", fails())
    assert client.get("/api/v1/satellites/25544/passes", params={"lat": 10, "lon": 10}).status_code == 502


def test_drone_check(client, monkeypatch):
    outside = client.get("/api/v1/drone-airspace/check", params={"lat": 48.85, "lon": 2.35}).json()
    assert outside["verdict"] == "unknown" and "United States" in outside["note"]
    calls = []

    async def check(feed, lat, lon):
        calls.append((lat, lon))
        return {"verdict": "caution", "unavailable": ["FAA UAS facility map"]}

    monkeypatch.setattr(drones, "check", check)
    for _ in range(2):
        assert client.get("/api/v1/drone-airspace/check", params={"lat": 38.9, "lon": -77.0}).json()["verdict"] == "caution"
    assert len(calls) == 2  # an incomplete answer is not cached
    monkeypatch.setattr(drones, "check", fails())
    assert client.get("/api/v1/drone-airspace/check", params={"lat": 38.95, "lon": -77.0}).status_code == 502


def test_iss_telemetry_can_be_switched_off(client, monkeypatch):
    monkeypatch.setattr(iss_telemetry, "enabled", lambda: False)
    assert client.get("/api/v1/iss/telemetry").json() == {"configured": False}


def test_wind_and_routes(client, monkeypatch):
    monkeypatch.setattr(wind, "global_wind", fails("NOAA GFS is down."))
    assert client.get("/api/v1/wind-global").json()["detail"] == "NOAA GFS is down."
    assert client.get("/api/v1/wind-global", params={"overlay": "humidity"}).status_code == 422
    far = {"start_lat": 51.5, "start_lon": -0.12, "end_lat": 48.85, "end_lon": 2.35}
    assert client.get("/api/v1/routes/foot", params=far).status_code == 422  # 340 km on foot
    monkeypatch.setattr(tools, "route_profile", returns(None))
    near = {"start_lat": 51.5, "start_lon": -0.12, "end_lat": 51.51, "end_lon": -0.1}
    assert client.get("/api/v1/routes/bike", params=near).status_code == 404
    monkeypatch.setattr(tools, "route_profile", returns({"steps": []}))
    assert client.get("/api/v1/routes/car", params=near).json() == {"steps": []}
    monkeypatch.setattr(tools, "route_profile", fails())
    assert client.get("/api/v1/routes/foot", params=near).status_code == 502
    assert client.get("/api/v1/directions", params={"start_lat": 0, "start_lon": 0, "end_lat": 10, "end_lon": 10}).status_code == 422


def test_imagery_routes(client, monkeypatch):
    monkeypatch.setattr(tools, "recent_imagery", fails("Earth Search is down."))
    assert client.get("/api/v1/imagery/recent", params={"lat": 1, "lon": 1}).status_code == 502
    for bbox in ("10,10,5,20", "0,0,30,10", "0,-89,1,-88"):
        assert client.get("/api/v1/imagery/latest", params={"bbox": bbox}).status_code == 422
    asked = []

    async def search(feed, box, days):
        asked.append((box, days))
        return {"results": []}

    monkeypatch.setattr(latest, "search", search)
    assert client.get("/api/v1/imagery/latest", params={"bbox": "2.30001,48.8,2.4,48.9", "days": 14}).json() == {"results": []}
    assert asked == [([2.3, 48.8, 2.4, 48.9], 14)]


def test_sentinel2_tile_route(client, monkeypatch):
    tile = "/api/v1/imagery/s2/S2B_31UDQ_20261201_0_L2A/10/512/352.png"
    monkeypatch.setattr(latest, "s2_tile", returns(b"\x89PNG"))
    assert client.get(tile).content == b"\x89PNG"
    monkeypatch.setattr(latest, "s2_tile", returns(b""))
    assert client.get(tile).status_code == 204

    async def unknown(*_args):
        raise KeyError("unknown scene")

    monkeypatch.setattr(latest, "s2_tile", unknown)
    assert client.get(tile).status_code == 404

    async def broken(*_args):
        raise OSError("HTTP 403 from S3")

    monkeypatch.setattr(latest, "s2_tile", broken)
    assert client.get(tile).json()["detail"] == "The Sentinel-2 scene could not be read."
    assert client.get("/api/v1/imagery/s2/S2B_31UDQ_20261201_0_L2A/10/2000/1.png").status_code == 422
    assert client.get("/api/v1/imagery/s2/../../etc/10/1/1.png").status_code == 404


def test_sky(client):
    sky = client.get("/api/v1/sky", params={"time": "2026-12-10T12:34:00Z"})
    assert sky.status_code == 200 and sky.headers["cache-control"] == "public, max-age=600"
    assert client.get("/api/v1/sky", params={"time": "not a time"}).status_code == 422


def test_tomtom_tiles_and_budget(app_with, monkeypatch):
    monkeypatch.setattr(optional, "TOMTOM_KEY", "")
    client = app_with(("GET", r"api\.tomtom\.com/.+\.png", answer(b"\x89PNG flow")), ("GET", r"api\.tomtom\.com/.+\.pbf", answer(b"\x1a\x02pbf")))
    assert client.get("/api/v1/tiles/tomtom-flow/3/1/1.png").status_code == 404
    monkeypatch.setattr(optional, "TOMTOM_KEY", "tomtom-test")
    monkeypatch.setattr(routes, "_tomtom_budget", {"day": None, "used": 0})
    monkeypatch.setattr(routes, "TOMTOM_DAILY_TILES", 2)
    assert client.get("/api/v1/tiles/tomtom-flow/3/1/1.png").content == b"\x89PNG flow"
    assert client.get("/api/v1/tiles/tomtom-flow/3/1/1.png").status_code == 200  # cached: not counted again
    assert client.get("/api/v1/tiles/tomtom-flow/3/1/2.pbf").headers["content-type"] == "application/x-protobuf"
    over = client.get("/api/v1/tiles/tomtom-flow/3/2/2.png")
    assert over.status_code == 429 and "resets at 00:00 UTC" in over.json()["detail"]
    assert client.get("/api/v1/tiles/tomtom-flow/3/9/9.png").status_code == 422
    assert "tomtom-test" not in over.text


def test_building_routes(client, monkeypatch):
    monkeypatch.setattr(overture, "tile", returns(gzip.compress(b"mvt")))
    tile = client.get("/api/v1/buildings/overture/14/8000/5000")
    assert tile.headers["content-encoding"] == "gzip" and tile.headers["x-attribution"].isascii()
    assert tile.headers["x-attribution"] == "(c) OpenStreetMap contributors, (c) Overture Maps Foundation"
    monkeypatch.setattr(overture, "tile", returns(b""))
    assert client.get("/api/v1/buildings/overture/14/8000/5001").status_code == 204
    monkeypatch.setattr(overture, "tile", fails(""))
    assert client.get("/api/v1/buildings/overture/14/8000/5002").json()["detail"] == "Overture's building tiles are unavailable."
    assert client.get("/api/v1/buildings/overture/14/16384/0").status_code == 422
    monkeypatch.setattr(buildings, "landmarks", returns({"buildings": []}))
    assert client.get("/api/v1/buildings/landmarks/14/8000/5000").json() == {"buildings": []}
    monkeypatch.setattr(buildings, "landmarks", fails())
    assert client.get("/api/v1/buildings/landmarks/14/8000/5000").status_code == 503


def test_osm_places_route(client, monkeypatch):
    assert "Try one of" in client.get("/api/v1/osm-places", params={"q": "unicorns", "lat": 1, "lon": 1}).json()["detail"]
    monkeypatch.setattr(world, "osm_places", fails())
    assert client.get("/api/v1/osm-places", params={"q": "hospitals", "lat": 1, "lon": 1}).status_code == 502
    monkeypatch.setattr(world, "osm_places", returns(([point(1, 1, "St Mary's")], "note")))
    assert client.get("/api/v1/osm-places", params={"q": "hospitals", "lat": 1.5, "lon": 1}).json()["features"][0]["properties"]["title"] == "St Mary's"


def test_reverse_addresses(app_with, monkeypatch):
    rows = [
        {"geometry": {"type": "Point", "coordinates": [-97.33, 32.75]},
         "properties": {"housenumber": "12A", "street": "Main Street", "city": "Fort Worth"}},
        {"geometry": {"type": "Point", "coordinates": [-97.3301, 32.75]},
         "properties": {"name": "Main Street", "type": "street"}},
    ]
    monkeypatch.setattr(places, "overture_addresses", returns([]))
    client = app_with(("GET", r"photon\.komoot\.io/reverse", answer({"features": rows})))
    url = "/api/v1/places/reverse"
    response = client.get(url, params={"lat": 32.75, "lon": -97.33})
    assert response.status_code == 200
    house, street = response.json()
    assert house["properties"]["address"] == "12A Main Street"
    assert house["properties"]["subtitle"] == "Fort Worth"
    assert house["geometry"]["coordinates"] == [-97.33, 32.75]
    assert "address" not in street["properties"] and street["properties"]["street"] == "Main Street"
    photon = client.get(url, params={"lat": 32.75, "lon": -97.33, "source": "photon"})
    assert photon.json() == response.json()
    assert photon.headers["cache-control"] == "private, max-age=900"
    overture = client.get(url, params={"lat": 32.75, "lon": -97.33, "source": "overture"})
    assert overture.json() == [] and overture.headers["cache-control"] == "private, max-age=60"
    assert client.get(url, params={"lat": 100, "lon": 0}).status_code == 422


def test_place_search_falls_back_to_the_network(app_with, monkeypatch):
    monkeypatch.setattr(places, "local_places", lambda q, near=None: [])
    photon = {"features": [{"geometry": {"type": "Point", "coordinates": [-89.65, 39.8]}, "properties": {"name": "Springfield", "state": "Illinois"}},
                           {"geometry": {"type": "Point", "coordinates": [-72.59, 42.1]}, "properties": {"name": "Springfield", "state": "Massachusetts"}}]}
    client = app_with(("GET", r"photon\.komoot\.io", answer(photon)), ("GET", r"nominatim", answer([])))
    near_boston = client.get("/api/v1/places", params={"q": "Springfield", "near": "42.36,-71.06"}).json()
    assert [f["properties"]["subtitle"] for f in near_boston] == ["Massachusetts", "Illinois"]
    assert client.get("/api/v1/places", params={"q": " a "}).status_code == 422


def test_the_bundled_place_search_asks_no_one(app_with):
    client = app_with()
    found = client.get("/api/v1/places", params={"q": "Apple Park", "bundled": True}).json()
    assert found[0]["properties"]["title"] == "Apple Park"
    assert client.get("/api/v1/places", params={"q": "no such place at all", "bundled": True}).json() == []
    assert not [one for one in client.calls if any(host in one.request.url.host for host in ("photon", "nominatim"))]


def test_place_search_when_both_services_fail(app_with, monkeypatch):
    monkeypatch.setattr(places, "local_places", lambda q, near=None: [])
    client = app_with(("GET", r"photon\.komoot\.io", answer("<html>", 502)), ("GET", r"nominatim", answer("<html>", 503)))
    response = client.get("/api/v1/places", params={"q": "Atlantis"})
    assert response.status_code == 502 and "did not answer" in response.json()["detail"]


def test_place_search_uses_nominatim_when_photon_finds_nothing(app_with, monkeypatch):
    monkeypatch.setattr(places, "local_places", lambda q, near=None: [])
    client = app_with(("GET", r"photon\.komoot\.io", answer({"features": []})),
                      ("GET", r"nominatim", answer([{"lat": "x", "lon": "1"}, {"lat": "10", "lon": "20", "display_name": "Zed, Region, Land", "addresstype": "town"}])))
    found = client.get("/api/v1/places", params={"q": "Zed"}).json()
    assert found[0]["properties"]["title"] == "Zed" and found[0]["properties"]["subtitle"] == "Region, Land"



def test_exact_street_address_uses_expanded_osm_match(app_with, monkeypatch):
    monkeypatch.setattr(places, "local_places", lambda q, near=None: [])
    photon = {"features": [
        {"geometry": {"type": "Point", "coordinates": [-96.7, 33.15]},
         "properties": {"name": "McKinney Ranch Parkway Pumping Station"}},
        {"geometry": {"type": "Point", "coordinates": [-96.9, 33.1]},
         "properties": {"housenumber": "6600", "street": "Other Road"}},
    ]}
    requests = []

    def nominatim(request):
        requests.append(request.url.params["q"])
        return answer([{"lat": "33.157212", "lon": "-96.699584",
                        "display_name": "6600, McKinney Ranch Parkway, McKinney, Texas",
                        "address": {"house_number": "6600", "road": "McKinney Ranch Parkway",
                                    "city": "McKinney", "state": "Texas"}}])

    client = app_with(("GET", r"photon\.komoot\.io", answer(photon)), ("GET", r"nominatim", nominatim))
    url = "/api/v1/places"
    params = {"q": "6600 McKinney Ranch Pkwy"}
    assert client.get(url, params={**params, "suggest": True}).status_code == 404
    assert not requests
    response = client.get(url, params=params)
    assert response.status_code == 200
    found, = response.json()
    assert found["properties"]["title"] == "6600 McKinney Ranch Parkway"
    assert found["geometry"]["coordinates"] == [-96.699584, 33.157212]
    assert requests == ["6600 McKinney Ranch parkway"]

def test_place_search_nothing_found(app_with, monkeypatch):
    monkeypatch.setattr(places, "local_places", lambda q, near=None: [])
    client = app_with(("GET", r"photon\.komoot\.io", answer({"features": []})), ("GET", r"nominatim", answer([])))
    response = client.get("/api/v1/places", params={"q": "Qwzxv"})
    assert response.status_code == 404 and response.json()["detail"] == "No place called Qwzxv was found."


def test_regions(app_with):
    california = [{"display_name": "California, United States", "addresstype": "state", "boundingbox": ["32.5", "42.0", "-124.4", "-114.1"],
                   "geojson": {"type": "Polygon", "coordinates": [[[-124, 32], [-114, 32], [-114, 42], [-124, 32]]]}}]

    def nominatim(request):
        q = request.url.params["q"]
        if q == "Marin County":
            return answer(california)
        if q == "Main Street":
            return answer([{**california[0], "display_name": "Main Street", "geojson": {"type": "LineString", "coordinates": []}}])
        if q == "Broken":
            return answer("<html>", 503)
        return answer([])

    client = app_with(("GET", r"nominatim\.openstreetmap\.org/search", nominatim))
    # A state has its own outline in the app; other places are looked up.
    region = client.get("/api/v1/regions", params={"q": "California"}).json()
    assert region["kind"] == "state" and region["geometry"]["type"] == "MultiPolygon" and not any("nominatim" in str(call.request.url) for call in client.calls)
    region = client.get("/api/v1/regions", params={"q": "Marin County"}).json()
    assert region["bbox"] == [-124.4, 32.5, -114.1, 42.0] and region["geometry"]["type"] == "Polygon"
    assert client.get("/api/v1/regions", params={"q": "Main Street"}).json()["geometry"] is None
    assert client.get("/api/v1/regions", params={"q": "Nowhere"}).status_code == 404
    assert client.get("/api/v1/regions", params={"q": "Broken"}).status_code in (404, 502)


def test_txdot_and_rainviewer(app_with, monkeypatch):
    from app.services.feeds import extra
    monkeypatch.setattr(extra, "txdot_snapshot", fails("This camera has no snapshot right now."))
    maps = {"host": "https://tilecache.rainviewer.com", "radar": {"past": [{"path": "/v2/radar/1"}, {"path": "/v2/radar/2"}]}}
    client = app_with(("GET", r"weather-maps\.json", answer(maps)), ("GET", r"tilecache\.rainviewer\.com/v2/radar/2/256/3/1/1/4/1_1\.png", answer(b"\x89PNG radar")))
    assert client.get("/api/v1/cameras/txdot/AUS", params={"id": "AUS-1"}).status_code == 404
    assert client.get("/api/v1/tiles/rainviewer/3/1/1.png").content == b"\x89PNG radar"
    assert client.get("/api/v1/tiles/rainviewer/3/1/2.png").json()["detail"] == "RainViewer did not return a tile."
    assert client.get("/api/v1/tiles/rainviewer/3/8/1.png").status_code == 422


def test_flight_briefing_route(client, monkeypatch):
    from app.services import briefing
    monkeypatch.setattr(briefing, "briefing", fails("Aviation Weather Center is down."))
    response = client.get("/api/v1/flight/briefing", params={"lat": 40, "lon": -74, "altitude_ft": 35000})
    assert response.status_code == 503 and response.json()["detail"] == "Aviation Weather Center is down."


# --- recent imagery search -----------------------------------------------------------------------

BOX = [2.30, 48.80, 2.40, 48.90]
FOOTPRINT = {"type": "Polygon", "coordinates": [[[2.0, 48.5], [3.0, 48.5], [3.0, 49.2], [2.0, 49.2], [2.0, 48.5]]]}


def test_coverage_and_km():
    assert latest.coverage(BOX, latest._rings(FOOTPRINT)) == 100
    half = [[[2.35, 48.0], [3.0, 48.0], [3.0, 49.5], [2.35, 49.5], [2.35, 48.0]]]
    assert latest.coverage(BOX, half) == 50 and latest.coverage(BOX, []) == 0
    assert latest._rings({"type": "Point", "coordinates": [0, 0]}) == [] and latest._rings(None) == []
    width, height = latest._km(BOX)
    assert width == pytest.approx(7.3, abs=0.1) and height == pytest.approx(11.1, abs=0.1)


@pytest.mark.parametrize(("scene", "href"), [
    ("S2B_31UDQ_20261201_0_L2A", "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/31/U/DQ/2026/12/S2B_31UDQ_20261201_0_L2A/TCI.tif"),
    ("S2A_7VEG_20260305_1_L2A", "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/7/V/EG/2026/3/S2A_7VEG_20260305_1_L2A/TCI.tif"),
    ("../etc/passwd", None), ("S2B_31UDQ_2026", None)])
def test_href_from_scene_id(scene, href):
    assert latest._href(scene) == href


async def test_s2_tile_renders_once(monkeypatch):
    latest._tiles.clear()
    rendered = []
    monkeypatch.setattr(latest, "_render_tile", lambda hrefs, z, x, y: rendered.append(hrefs) or b"png")
    assert await latest.s2_tile(("S2B_31UDQ_20261201_0_L2A",), 10, 1, 1) == b"png"
    assert await latest.s2_tile(("S2B_31UDQ_20261201_0_L2A",), 10, 1, 1) == b"png" and len(rendered) == 1
    with pytest.raises(KeyError):
        await latest.s2_tile(("not-a-scene",), 10, 1, 1)


def stac_item(scene, day, cloud, platform="sentinel-2b"):
    return {"id": scene, "geometry": FOOTPRINT, "properties": {"datetime": f"{day}T10:50:00Z", "eo:cloud_cover": cloud, "platform": platform},
            "assets": {"visual": {"href": f"https://sentinel-cogs.example/{scene}/TCI.tif"}, "thumbnail": {"href": "https://x.example/t.jpg"}}}


def cmr_item(day, cloud):
    return {"umm": {"TemporalExtent": {"RangeDateTime": {"BeginningDateTime": f"{day}T10:55:00Z"}},
                    "AdditionalAttributes": [{"Name": "CLOUD_COVERAGE", "Values": [str(cloud)]}],
                    "SpatialExtent": {"HorizontalSpatialDomain": {"Geometry": {"GPolygons": [{"Boundary": {"Points": [
                        {"Longitude": lon, "Latitude": lat} for lon, lat in FOOTPRINT["coordinates"][0]]}}]}}}}}


async def test_search_ranks_and_pairs(feed):
    from feedkit import run
    today = datetime.now(UTC).date()
    day = lambda back: (today.fromordinal(today.toordinal() - back)).isoformat()
    stac = {"features": [stac_item("S2B_31UDQ_A_0_L2A", day(2), 70), stac_item("S2A_31UDQ_B_0_L2A", day(5), 4, "sentinel-2a"),
                         stac_item("S2B_31UDQ_C_0_L2A", day(15), 1), {"id": "no-asset", "assets": {}}]}

    def cmr(request):
        if request.url.params["collection_concept_id"] == latest.HLS["hls-s30"][0]:
            return answer({"items": [cmr_item(day(3), 12)]})
        return answer("<html>", 500)

    result, calls = await run(latest.search, feed, BOX, 30, routes=[("POST", r"earth-search", answer(stac)), ("GET", r"cmr\.earthdata", cmr)])
    products = [(r["product"], r["day"]) for r in result["results"]]
    assert products[0] == ("viirs", day(1)) and products[1] == ("s2", day(2))  # newest day first
    assert ("hls-s30", day(3)) in products and sum(p == "viirs" for p, _ in products) == 7
    by_id = {r["id"]: r for r in result["results"]}
    assert result["best"] == "s2:S2A_31UDQ_B_0_L2A" and by_id[result["best"]]["sensor"] == "Sentinel-2A"
    assert result["before"] == "s2:S2B_31UDQ_C_0_L2A"  # the clear scene at least a week older
    assert result["errors"] == ["hls-l30: HTTPStatusError"] and result["notes"] == []
    assert latest.HREFS["S2B_31UDQ_A_0_L2A"].endswith("/TCI.tif")
    body = json.loads(next(call.request for call in calls.calls if call.request.method == "POST").content)
    assert body["bbox"] == BOX and body["collections"] == ["sentinel-2-l2a"]


async def test_search_of_a_large_area_skips_sentinel2(feed):
    from feedkit import run
    result, calls = await run(latest.search, feed, [0, 40, 8, 46], 30, routes=[("GET", r"cmr\.earthdata", answer({"items": []}))])
    assert all(call.request.method == "GET" for call in calls.calls)
    assert "zoom in under 400 km" in result["notes"][0] and result["best"].startswith("viirs:")


def test_address_number_direction_and_postcode(app_with):
    rows = [{"geometry": {"type": "Point", "coordinates": [-77.0365, 38.8976]},
             "properties": {"housenumber": number, "street": road, "city": "Washington",
                            "state": "District of Columbia", "postcode": code}}
            for number, road, code in [("1600", "Pennsylvania Avenue Northwest", "20500"),
                                       ("1601", "Pennsylvania Avenue Northwest", "20500"),
                                       ("1600", "Pennsylvania Avenue Southeast", "20500"),
                                       ("1600", "Pennsylvania Avenue Northwest", "12345")]]
    client = app_with(("GET", r"photon\.komoot\.io", answer({"features": rows})), ("GET", r"nominatim", answer([])))
    query = "1600 Pennsylvania Ave. NW, Suite 45, Washington, DC 20500"
    match, = client.get("/api/v1/places", params={"q": query}).json()
    assert match["properties"]["Locality verified"] is True
    assert match["properties"]["Zoom"] == 18
    assert all("Suite" not in call.request.url.params.get("q", "") for call in client.calls)


def test_address_street_only_requires_matching_house_from_tiles(app_with, monkeypatch):
    road = {"geometry": {"type": "Point", "coordinates": [-77.036, 38.897]},
            "properties": {"name": "Pennsylvania Avenue Northwest", "type": "street"}}
    client = app_with(("GET", r"photon\.komoot\.io", answer({"features": [road]})), ("GET", r"nominatim", answer([])))
    tile = point(-77.0365, 38.8976, "1600 Pennsylvania Avenue Northwest", "Washington, 20500, US",
                 street="Pennsylvania Avenue Northwest", address="1600 Pennsylvania Avenue Northwest")
    monkeypatch.setattr(places, "overture_addresses", returns([tile]))
    query = "1600 Pennsylvania Ave NW, Washington 20500"
    found, = client.get("/api/v1/places", params={"q": query}).json()
    assert found["geometry"]["coordinates"] == [-77.0365, 38.8976]
    assert found["properties"]["Locality verified"]
    assert client.get("/api/v1/places", params={"q": query.replace("1600", "1602")}).status_code == 404
