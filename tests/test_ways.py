"""Ways drawn like the real thing (ways.py, gtfs_routes.py): rail, bus and ferry routes, pipelines, cables,
airfields and runways, airspace and official borders, plus the bundled airfield table and the shipping map."""

import zipfile
from urllib.parse import unquote_plus

import pytest

from app.services import geography
from app.services.feeds import gtfs_routes, ways, world
from app.services.feeds.http import FeedError
from app.services.refresh import maps, places
from feedkit import answer, by_title, run, valid


def way(id_, tags, points):
    return {"type": "way", "id": id_, "tags": tags, "geometry": [None if p is None else {"lon": p[0], "lat": p[1]} for p in points]}


@pytest.fixture
def one_mirror(monkeypatch):
    monkeypatch.setattr(world, "OVERPASS", ["https://a.example/api"])


def test_small_helpers():
    assert ways.css_color("F0a") == "#ff00aa" and ways.css_color("#123ABC") == "#123abc"
    assert ways.css_color("red") is None and ways.css_color(None) is None
    assert ways.number("1435;1000") == 1435 and ways.number("12 m") == 12 and ways.number("wide") is None
    assert ways.yes("yes") and ways.yes("viaduct") and not ways.yes("no") and not ways.yes("")
    # A point cut off by the query box splits the line; a lone point is dropped.
    parts = ways.parts_of([{"lon": 0, "lat": 0}, {"lon": 1, "lat": 1}, None, {"lon": 2, "lat": 2}, {"lon": "x", "lat": 1},
                           {"lon": 3, "lat": 3}, {"lon": 4, "lat": 4}])
    assert parts == [[[0, 0], [1, 1]], [[3, 3], [4, 4]]]


def test_rail_feature_hints():
    feature = ways.rail_feature(way(7, {"railway": "rail", "name": "Main line", "gauge": "1435", "bridge": "yes",
                                        "electrified": "contact_line", "operator": "Rail Co"}, [(0, 0), (0.01, 0)]))
    props = feature.properties
    assert props["_draw"] == "rail" and props["_kind"] == "rail" and props["_bridge"] and props["_gauge"] == pytest.approx(1.435)
    assert props["Electrified"] == "contact line" and props["url"] == "https://www.openstreetmap.org/way/7"
    siding = ways.rail_feature(way(8, {"railway": "rail", "service": "siding"}, [(0, 0), (0.01, 0)]))
    assert siding.properties["title"] == "Railway (siding)" and siding.properties["_service"] == "siding"
    assert ways.rail_feature(way(9, {"railway": "platform"}, [(0, 0), (1, 1)])) is None
    assert ways.rail_feature(way(9, {"railway": "rail"}, [(0, 0)])) is None


async def test_rail_lines_asks_for_the_near_tracks_first(feed, one_mirror):
    elements = {"elements": [way(1, {"railway": "rail", "name": "A"}, [(0, 0), (0.01, 0)]),
                             way(2, {"railway": "tram"}, [(0, 0.01), (0.01, 0.01)])]}
    (features, note), calls = await run(ways.rail_lines, feed, 51.5, -0.2, routes=[("POST", r"a\.example", answer(elements))])
    assert {f.properties["_kind"] for f in valid(features, 2)} == {"rail", "tram"} and "2 mapped" in note
    query = unquote_plus(calls.calls[0].request.content.decode())
    # The near box is printed in full before the capped ring around it.
    assert "->.near" in query and "- .near" in query and "3000" in query


async def test_bus_routes_from_openstreetmap(feed, one_mirror):
    relation = {"type": "relation", "id": 5, "tags": {"route": "bus", "ref": "12", "colour": "#0a0", "network": "City"},
                "members": [{"type": "way", "role": "", "geometry": [{"lon": 0, "lat": 0}, {"lon": 0.01, "lat": 0}]},
                            {"type": "way", "role": "platform", "geometry": [{"lon": 5, "lat": 5}, {"lon": 6, "lat": 6}]},
                            {"type": "node", "role": "stop", "ref": 99, "lon": 0.005, "lat": 0}]}
    (features, _), _ = await run(ways.osm_bus_routes, feed, 51.5, -0.1, routes=[("POST", r"a\.example", answer({"elements": [relation]}))])
    route, stop = valid(features, 2)
    assert route.properties["_draw"] == "bus" and route.properties["_tint"] == "#00aa00" and route.properties["_ref"] == "12"
    assert route.geometry["coordinates"] == [[[0, 0], [0.01, 0]]]  # the platform way is not part of the line
    assert stop.properties["_draw"] == "stop" and stop.properties["title"] == "Stop on 12"


async def test_ferries_pipelines_and_cables(feed, one_mirror):
    elements = {"elements": [
        way(1, {"route": "ferry", "name": "Crossing", "duration": "00:35"}, [(0, 0), (0.1, 0.1)]),
        way(2, {"man_made": "pipeline", "substance": "gas", "location": "underground", "diameter": "600"}, [(0, 0), (0.1, 0)]),
        way(3, {"telecom": "line"}, [(0, 0), (0, 0.1)]),
        way(4, {"power": "cable", "voltage": "132000"}, [(0, 0), (0.1, 0.1)])]}
    routes = [("POST", r"a\.example", answer(elements))]
    (features, _), _ = await run(ways.ferry_routes, feed, 47.6, -122.4, routes=routes)
    assert by_title(valid(features))["Crossing"].properties["_draw"] == "ferry"
    (features, _), _ = await run(ways.pipelines, feed, 29.7, -95.2, routes=routes)
    pipe = by_title(valid(features))["Gas pipeline"]
    assert pipe.properties["_substance"] == "gas" and pipe.properties["_buried"] is True
    (features, _), _ = await run(ways.cable_lines, feed, 52.4, 4.9, routes=routes)
    cables = by_title(valid(features))
    assert cables["Power cable"].properties["_cable"] == "power" and cables["Power cable"].properties["Voltage (V)"] == 132000
    assert cables["Telecom cable"].properties["_cable"] == "telecom"


async def test_overpass_busy_is_a_readable_error(feed, one_mirror):
    with pytest.raises(FeedError, match="busy"):
        await run(ways.rail_lines, feed, 51.5, -0.2, routes=[("POST", r"a\.example", answer("<html>", 504))])
    # A mirror that answers only a remark (a timeout it reports as success) counts as busy, not as "no tracks".
    with pytest.raises(FeedError, match="busy"):
        await run(ways.rail_lines, feed, 51.5, -0.2, routes=[("POST", r"a\.example", answer({"elements": [], "remark": "runtime error: timeout"}))])


async def test_osm_airfield_parts(feed, one_mirror):
    elements = {"elements": [
        way(1, {"aeroway": "runway", "ref": "09L/27R", "width": "50", "surface": "asphalt"}, [(-0.48, 51.477), (-0.43, 51.477)]),
        way(2, {"aeroway": "taxiway", "ref": "A"}, [(-0.47, 51.476), (-0.46, 51.476)]),
        {"type": "way", "id": 3, "tags": {"aeroway": "apron"}, "geometry": [{"lon": 0, "lat": 0}, {"lon": 0.01, "lat": 0},
                                                                        {"lon": 0.01, "lat": 0.01}, {"lon": 0, "lat": 0}]}]}
    (features, _), _ = await run(ways.osm_airfields, feed, 51.47, -0.45, routes=[("POST", r"a\.example", answer(elements))])
    draws = {f.properties["_draw"]: f for f in valid(features, 3)}
    assert draws["runway"].properties["_width"] == 50 and draws["taxiway"].properties["_width"] == ways.DEFAULT_WIDTH["taxiway"]
    assert draws["apron"].geometry["type"] == "Polygon"


def test_runway_numbers_ends_and_surfaces():
    assert ways.ident_heading("09") == 90 and ways.ident_heading("27L") == 270 and ways.ident_heading("H1") is None
    assert ways.ident_heading("37") is None
    surveyed = {"le": ["09", 51.0, 0.0], "he": ["27", 51.0, 0.05], "heading": None, "length_ft": 9000}
    assert ways.runway_ends(surveyed, (51.0, 0.02)) == ((51.0, 0.0), (51.0, 0.05), False)
    # No surveyed ends: laid out from the airport point along the runway's number and length.
    guessed = {"le": ["18", None, None], "he": ["36", None, None], "heading": None, "length_ft": 10000}
    (lat1, lon1), (lat2, lon2), estimated = ways.runway_ends(guessed, (30.0, -97.0))
    assert estimated and lat1 > 30 > lat2 and lon1 == pytest.approx(-97.0) and (lat1 - lat2) * 111_195 == pytest.approx(3048, rel=.01)
    assert ways.runway_ends({**guessed, "le": ["H", None, None]}, (30.0, -97.0)) is None
    assert ways.surface_kind("ASP") == "asphalt" and ways.surface_kind("Grass") == "grass" and ways.surface_kind("WATER") == "water"
    assert ways.surface_kind("") == "asphalt" and ways.surface_kind("unpaved?") == "unknown"


async def test_bundled_airfields_and_runways_near_austin(feed):
    (fields, _), _ = await run(ways.airfields, feed, 30.19, -97.67)
    fields = valid(fields, 50)
    assert all(f.properties.get("subtitle") not in ("Large airport", "Medium airport") for f in fields)
    (strips, _), _ = await run(ways.runways, feed, 30.19, -97.67)
    strips = valid(strips, 20)
    austin = [f for f in strips if f.properties.get("_ends") in ("18L|36R", "18R|36L")]
    assert len(austin) == 2 and all(f.properties["_draw"] == "runway" and f.properties["_width"] > 40 for f in austin)


def test_airfield_rows_skip_closed_duplicates_and_helipads():
    airports = [
        {"ident": "K1", "type": "small_airport", "name": "Field", "latitude_deg": "30.1", "longitude_deg": "-97.1", "elevation_ft": "500"},
        {"ident": "K2", "type": "closed", "name": "Gone", "latitude_deg": "30", "longitude_deg": "-97"},
        {"ident": "K3", "type": "heliport", "name": "Pad (Duplicate)", "latitude_deg": "30", "longitude_deg": "-97"},
        {"ident": "K4", "type": "seaplane_base", "name": "Lake", "latitude_deg": "nan", "longitude_deg": "-97"}]
    runways = [{"airport_ident": "K1", "length_ft": "3000", "width_ft": "60", "surface": "ASP", "le_ident": "17", "he_ident": "35"},
               {"airport_ident": "K1", "le_ident": "H1", "he_ident": ""},
               {"airport_ident": "K1", "closed": "1", "le_ident": "08", "he_ident": "26"},
               {"airport_ident": "K2", "le_ident": "01", "he_ident": "19"}]
    fields, strips = places.airfield_rows(airports, runways)
    assert [row[0] for row in fields] == ["K1"] and fields[0][-1] == 2  # two open runway rows, the helipad included
    assert [(row[0], row[1]) for row in strips] == [("K1", 3000)]


def test_airspace_limits():
    ft = ways.FT
    assert ways.faa_limit(-9998, "FT", "MSL", True) == (pytest.approx(17999 * ft), False)
    assert ways.faa_limit(100, "FL", "STD", True) == (pytest.approx(10000 * ft), False)
    assert ways.faa_limit(0, "FT", "SFC", False) == (0, True)
    assert ways.faa_limit(None, "FT", "MSL", True) == (None, False)
    assert ways.limit_text(-9998, "FT", "MSL") == "Up to FL180" and ways.limit_text(0, "FT", "SFC") == "Surface"
    assert ways.limit_text(4000, "FT", "MSL") == "4,000 ft MSL" and ways.limit_text(80, "FL", "STD") == "FL080"
    assert ways.openaip_limit({"value": 65, "unit": 6, "referenceDatum": 2}) == (pytest.approx(6500 * ft), False)
    assert ways.openaip_limit({"value": 0, "unit": 1, "referenceDatum": 0}) == (0, True)
    assert ways.openaip_limit(None) == (None, False)


async def test_faa_airspace(feed):
    ring = [[-97.8, 30.1], [-97.6, 30.1], [-97.6, 30.3], [-97.8, 30.1]]
    data = {"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [ring]},
            "properties": {"NAME": "AUSTIN CLASS C", "CLASS": "C", "LOWER_VAL": 0, "LOWER_UOM": "FT", "LOWER_CODE": "SFC",
                           "UPPER_VAL": 4800, "UPPER_UOM": "FT", "UPPER_CODE": "MSL", "ICAO_ID": "KAUS"}}]}
    (features, note), _ = await run(ways.faa_airspace, feed, 30.2, -97.7, routes=[("GET", r"services6\.arcgis\.com", answer(data))])
    [space] = valid(features)
    assert space.properties["_class"] == "C" and space.properties["_floor_agl"] and space.properties["_ceiling"] == pytest.approx(4800 * ways.FT)
    assert space.properties["Floor"] == "Surface" and "Not for navigation" in note
    with pytest.raises(FeedError):
        await run(ways.faa_airspace, feed, 30.2, -97.7, routes=[("GET", r"services6\.arcgis\.com", answer({"error": {"code": 500}}))])


def test_country_at_a_point():
    assert geography.iso3_at(78.47, 17.38) == "IND" and geography.iso3_at(-97.74, 30.27) == "USA"
    assert geography.iso3_at(2.35, 48.85) == "FRA" and geography.iso3_at(-30.0, 30.0) is None


# GTFS bus timetables

CATALOG = """id,data_type,status,provider,name,urls.latest,urls.direct_download,urls.authentication_type,urls.license,redirect.id,location.country_code,location.bounding_box.minimum_latitude,location.bounding_box.maximum_latitude,location.bounding_box.minimum_longitude,location.bounding_box.maximum_longitude
mdb-1,gtfs,active,City Bus,,https://files.example/1.zip,,0,,,US,30.0,30.5,-98.0,-97.5
mdb-2,gtfs,active,Region Bus,,https://files.example/2.zip,,0,,,US,29.0,32.0,-99.0,-96.0
mdb-7,gtfs,active,Statewide,,https://files.example/7.zip,,0,,,US,25.0,36.5,-106.6,-93.5
mdb-3,gtfs,deprecated,Old,,https://files.example/3.zip,,0,,,US,30.0,30.5,-98.0,-97.5
mdb-4,gtfs,active,Keyed,,https://files.example/4.zip,,2,,,US,30.0,30.5,-98.0,-97.5
mdb-5,gtfs-rt,active,Realtime,,https://files.example/5,,0,,,US,30.0,30.5,-98.0,-97.5
mdb-6,gtfs,active,No box,,https://files.example/6.zip,,0,,,US,,,,
"""


def test_catalog_and_candidates():
    feeds = gtfs_routes.parse_catalog(CATALOG)
    assert [feed["id"] for feed in feeds] == ["mdb-1", "mdb-2", "mdb-7"]
    # The city's own feed comes before the regional one; one wider than REACH_KM or far away is not a candidate.
    assert [feed["id"] for feed in gtfs_routes.candidates(feeds, 30.27, -97.74)] == ["mdb-1", "mdb-2"]
    assert gtfs_routes.candidates(feeds, 40.7, -74.0) == []


def test_simplify_keeps_corners_and_drops_jitter():
    line = [[0, 0], [0.001, 0.000001], [0.002, 0], [0.002, 0.002]]
    assert gtfs_routes.simplify(line) == [[0, 0], [0.002, 0], [0.002, 0.002]]
    assert gtfs_routes.simplify([[0, 0], [1, 1]]) == [[0, 0], [1, 1]]


def gtfs_zip(tmp_path, with_rail=False):
    tables = {
        "agency.txt": "agency_id,agency_name\nA,City Bus\n",
        "routes.txt": "route_id,agency_id,route_short_name,route_long_name,route_type,route_color\n"
                      "R1,A,1,Downtown,3,0055AA\n" + ("R2,A,Red,Metro,1,FF0000\n" if with_rail else ""),
        "trips.txt": "route_id,trip_id,shape_id\nR1,T1,S1\nR1,T2,S1\nR1,T3,S2\n",
        "shapes.txt": "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n"
                      "S1,30.2,-97.7,2\nS1,30.1,-97.7,1\nS1,30.3,-97.7,3\nS2,30.1,-97.8,1\nS2,30.2,-97.8,2\nS2,bad,-97.8,3\n",
        "stops.txt": "stop_id,stop_name,stop_lat,stop_lon,location_type\n1,Main St,30.2,-97.7,0\n2,Station,30.2,-97.7,1\n",
    }
    path = tmp_path / "feed.zip"
    with zipfile.ZipFile(path, "w") as archive:
        for name, text in tables.items():
            archive.writestr(f"gtfs/{name}", text)
    return path


def test_read_feed(tmp_path):
    feed = gtfs_routes.read_feed(gtfs_zip(tmp_path))
    [route] = feed["routes"]
    assert route["short"] == "1" and route["color"] == "#0055aa" and route["agency"] == "City Bus"
    assert sorted(route["lines"]) == [[[-97.8, 30.1], [-97.8, 30.2]], [[-97.7, 30.1], [-97.7, 30.3]]]
    assert feed["stops"] == [["Main St", 30.2, -97.7]]
    # A feed that also runs trains gives its bus routes but not its stops (they could be stations).
    mixed = gtfs_routes.read_feed(gtfs_zip(tmp_path, with_rail=True))
    assert len(mixed["routes"]) == 1 and mixed["stops"] == []


def test_view_box_overlap():
    view = gtfs_routes.view_box(30.27, -97.74)
    assert gtfs_routes.overlaps([-97.8, 30.2, -97.7, 30.3], view)
    assert not gtfs_routes.overlaps([-96.0, 30.2, -95.9, 30.3], view)


# Shipping density

def test_shipping_scale():
    out = maps.scale([0, 1, 1000, maps.TOP, maps.TOP * 10])
    assert out[0] == 0 and 1 <= out[1] < out[2] < out[3] and out[3] == 255 and out[4] == 255


def test_shipping_tiles_before_the_map_is_built(app_client, monkeypatch, tmp_path):
    from app.services import datastore

    monkeypatch.setattr(datastore, "path", lambda name: tmp_path / name)
    response = app_client.get("/api/v1/tiles/shipping/2/1/1.png")
    assert response.status_code == 503 and "not been built" in response.json()["detail"]
    assert app_client.get("/api/v1/tiles/shipping/2/9/1.png").status_code == 422


def test_small_box_layers_refetch_sooner(app_client):
    layers = {layer["id"]: layer for layer in app_client.get("/api/v1/layers").json()}
    assert layers["osm-railways"]["follow"] == pytest.approx(.012)
    assert layers["airports"].get("follow") is None
    for identifier in ("runways", "bus-routes", "pipelines", "official-boundaries", "railway-map", "shipping-density"):
        assert identifier in layers
