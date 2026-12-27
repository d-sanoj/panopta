"""Disaster and hazard feeds added in the open-data round: every parser, and how each copes with a bad answer."""

import json

import pytest

from feedkit import answer, by_title, run, valid
from app.services.feeds import disasters
from app.services.feeds.http import FeedError

POLYGON = {"type": "Polygon", "coordinates": [[[7, 46], [8, 46], [8, 47], [7, 47], [7, 46]]]}


# --- Copernicus EMS -----------------------------------------------------------------------------------------

def test_wkt_point_reads_centroids():
    assert disasters.wkt_point("SRID=4326;POINT (12.5 -3.25)") == (12.5, -3.25)
    assert disasters.wkt_point("POLYGON((1 2,3 4))") == (None, None)
    assert disasters.wkt_point(None) == (None, None)


async def test_copernicus_activations(feed):
    data = {"results": [
        {"code": "EMSR812", "name": "Flood in Valencia", "category": "Flood", "centroid": "POINT (-0.4 39.4)",
         "countries": [{"name": "Spain"}], "closed": False, "eventTime": "2026-12-01T10:00:00Z", "n_products": 14},
        {"code": "EMSN999'><script>", "name": "Odd code", "category": "Wildfire", "centroid": "POINT (20 40)", "closed": True},
        {"code": "EMSR1", "name": "No place", "centroid": None},
    ]}
    (features, note), router = await run(disasters.copernicus_activations, feed,
                                         routes=[("GET", r"rapidmapping\.emergency\.copernicus\.eu", answer(data))])
    titles = by_title(valid(features, 2))
    flood = titles["Flood in Valencia"].properties
    assert flood["url"] == "https://rapidmapping.emergency.copernicus.eu/EMSR812"
    assert flood["subtitle"] == "Flood · Spain" and flood["Status"] == "Active" and flood["_tint"] == "#4dabf7"
    assert titles["Odd code"].properties["url"] == disasters.CEMS_SITE  # an odd code never becomes a link
    assert titles["Odd code"].properties["Status"] == "Closed"
    assert len(features) == 2
    assert router.calls[0].request.url.params["limit"] == "60"


async def test_copernicus_refuses_a_non_list(feed):
    with pytest.raises(FeedError):
        await run(disasters.copernicus_activations, feed, routes=[("GET", r"copernicus", answer({"detail": "x"}))])


# --- NSW RFS ------------------------------------------------------------------------------------------------

def test_rfs_details_split_the_description():
    details = disasters.rfs_details("ALERT LEVEL: Advice <br />LOCATION: Bago<br/>STATUS: Under control<br />SIZE: 12 ha<br />EMPTY:")
    assert details == {"ALERT LEVEL": "Advice", "LOCATION": "Bago", "STATUS": "Under control", "SIZE": "12 ha"}


async def test_nsw_fires_keep_points_and_fire_areas(feed):
    data = {"type": "FeatureCollection", "features": [{
        "type": "Feature", "properties": {"title": "Bago Bluff", "category": "Watch and Act", "link": "https://www.rfs.nsw.gov.au/x",
                                          "description": "STATUS: Being controlled<br />TYPE: Bush Fire<br />SIZE: 340 ha"},
        "geometry": {"type": "GeometryCollection", "geometries": [
            {"type": "Point", "coordinates": [152.7, -31.5]},
            {"type": "Polygon", "coordinates": [[[152.6, -31.6], [152.8, -31.6], [152.8, -31.4], [152.6, -31.6]]]},
            "junk"]},
    }, {"type": "Feature", "properties": {"title": "Bad link", "link": "javascript:alert(1)"}, "geometry": {"type": "Point", "coordinates": [150, -33]}}]}
    (features, _), _ = await run(disasters.nsw_fires, feed, routes=[("GET", r"rfs\.nsw\.gov\.au", answer(data))])
    valid(features, 3)
    point, area = features[0].properties, features[1].properties
    assert point["subtitle"] == "Watch and Act · Being controlled" and point["_tint"] == "#ff922b"
    assert area["subtitle"] == "Fire area" and area["Size"] == "340 ha"
    assert features[2].properties["url"].startswith("https://www.rfs.nsw.gov.au/")


async def test_nsw_fires_refuse_other_answers(feed):
    with pytest.raises(FeedError):
        await run(disasters.nsw_fires, feed, routes=[("GET", r"rfs", answer([1, 2]))])


# --- Avalanches ---------------------------------------------------------------------------------------------

@pytest.mark.parametrize("properties, level", [
    ({"dangerRatings": [{"mainValue": "moderate"}, {"mainValue": "considerable"}]}, 3),
    ({"bulletin": {"dangerRatings": [{"mainValue": "low"}]}}, 1),
    ({"dangerRatings": [{"mainValue": "no_rating"}]}, None),
    ({}, None),
])
def test_slf_level_takes_the_highest_rating(properties, level):
    assert disasters.slf_level(properties) == level


async def test_avalanche_danger_merges_both_services(feed):
    slf = {"features": [{"geometry": POLYGON, "properties": {"name": "Davos", "dangerRatings": [{"mainValue": "high"}],
                                                             "validTime": {"startTime": "2026-12-13T16:00:00Z"}}},
                        {"geometry": POLYGON, "properties": {"name": "No rating"}}]}
    us = {"features": [{"geometry": POLYGON, "properties": {"name": "Teton", "danger_level": 2, "center": "BTAC"}},
                       {"geometry": POLYGON, "properties": {"name": "Summer", "danger_level": 3, "off_season": True}},
                       {"geometry": POLYGON, "properties": {"name": "Unknown", "danger_level": -1}}]}
    (features, note), _ = await run(disasters.avalanche_danger, feed, routes=[
        ("GET", r"aws\.slf\.ch", answer(slf)), ("GET", r"api\.avalanche\.org", answer(us))])
    titles = by_title(valid(features, 2))
    assert set(titles) == {"Davos", "Teton"}
    assert titles["Davos"].properties["_tint"] == disasters.DANGER_COLORS[4]
    assert titles["Teton"].properties["subtitle"] == "Danger 2 · Moderate · BTAC"
    assert "not available" not in note


async def test_avalanche_danger_says_which_service_is_down(feed):
    (features, note), _ = await run(disasters.avalanche_danger, feed, routes=[
        ("GET", r"aws\.slf\.ch", answer("<html>", 503)), ("GET", r"api\.avalanche\.org", answer({"features": []}))])
    assert features == [] and "Swiss bulletin is not available" in note and "outside the winter season" in note
    with pytest.raises(FeedError):
        await run(disasters.avalanche_danger, feed, routes=[("GET", r".*", answer("<html>", 503))])


# --- US Drought Monitor -------------------------------------------------------------------------------------

async def test_us_drought_names_each_category(feed):
    data = {"features": [{"geometry": POLYGON, "properties": {"DM": 3, "ValidStart": 1796515200000, "ValidEnd": "2026-12-08"}},
                         {"geometry": POLYGON, "properties": {"DM": 9}}]}
    (features, _), _ = await run(disasters.us_drought, feed, routes=[("GET", r"arcgis", answer(data))])
    assert len(valid(features)) == 1
    props = features[0].properties
    assert "Week of 2026-12-06" in props.values()  # a day, not a count of milliseconds
    assert props["title"] == "D3 · Extreme drought" and props["Valid from"] == "2026-12-06" and props["Valid to"] == "2026-12-08"


# --- Japan --------------------------------------------------------------------------------------------------

async def test_japan_quakes_read_jst_and_skip_undetermined(feed):
    data = [{"earthquake": {"time": "2026/12/13 18:30:00", "maxScale": 45, "domesticTsunami": "None",
                            "hypocenter": {"name": "Off Ibaraki", "latitude": 36.3, "longitude": 141.1, "depth": 40, "magnitude": 5.2}},
             "points": [{}, {}]},
            {"earthquake": {"hypocenter": {"latitude": -200, "longitude": -200, "magnitude": -1}, "maxScale": 30}}]
    (features, _), router = await run(disasters.japan_quakes, feed, routes=[("GET", r"api\.p2pquake\.net", answer(data))])
    props = valid(features)[0].properties
    assert len(features) == 1
    assert props["Event time"] == "2026-12-13T09:30:00Z"
    assert props["Strongest shaking (JMA shindo)"] == "5 lower" and props["Tsunami"] == "No tsunami"
    assert props["subtitle"].startswith("M 5.2 · Shindo 5 lower") and props["Places that felt it"] == 2
    assert router.calls[0].request.url.params["codes"] == "551"


def test_jst_rejects_rubbish():
    assert disasters.jst("not a time") is None


# --- New Zealand --------------------------------------------------------------------------------------------

async def test_nz_quakes_send_the_geojson_header(feed):
    data = {"type": "FeatureCollection", "features": [{"geometry": {"type": "Point", "coordinates": [174.8, -41.3]},
        "properties": {"publicID": "2026p123456", "locality": "10 km N of Wellington", "magnitude": 4.4, "mmi": 5, "depth": 22,
                       "time": "2026-12-13T01:02:03.000Z"}}]}
    (features, _), router = await run(disasters.nz_quakes, feed, routes=[("GET", r"api\.geonet\.org\.nz/quake", answer(data))])
    props = valid(features)[0].properties
    assert props["url"] == "https://www.geonet.org.nz/earthquake/2026p123456" and props["subtitle"].startswith("M 4.4 · MMI 5")
    request = router.calls[0].request
    assert request.headers["Accept"].startswith("application/vnd.geo+json") and request.url.params["MMI"] == "3"


async def test_nz_volcanoes(feed):
    data = {"features": [{"geometry": {"type": "Point", "coordinates": [177.18, -37.52]},
        "properties": {"volcanoTitle": "Whakaari/White Island", "level": 2, "acc": "Orange", "activity": "Moderate to heightened unrest."}}]}
    (features, _), _ = await run(disasters.nz_volcanoes, feed, routes=[("GET", r"volcano/val", answer(data))])
    props = valid(features)[0].properties
    assert props["subtitle"].startswith("Alert level 2") and props["_tint"] == disasters.VOLCANO_COLORS[2]


async def test_geonet_turns_a_web_page_into_a_readable_error(feed):
    with pytest.raises(FeedError, match="GeoNet"):
        await run(disasters.nz_volcanoes, feed, routes=[("GET", r"geonet", answer("<html>maintenance</html>"))])
    with pytest.raises(FeedError, match="GeoNet"):
        await run(disasters.nz_volcanoes, feed, routes=[("GET", r"geonet", answer({"type": "x"}))])


# --- Smoke --------------------------------------------------------------------------------------------------

KML = """<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>
<Placemark><name>Smoke (Heavy)</name><Polygon><outerBoundaryIs><LinearRing><coordinates>
-110,40,0 -109,40,0 -109,41,0 -110,40,0</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
<Placemark><description>Density: Light</description><Polygon><outerBoundaryIs><LinearRing><coordinates>
-100,30 -99,30 x,y -99,31 -100,30</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
<Placemark><name>tiny</name><Polygon><outerBoundaryIs><LinearRing><coordinates>1,1 2,2</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
</Document></kml>"""


def test_smoke_polygons_read_density():
    features = valid(disasters.smoke_polygons(KML), 2)
    assert [feature.properties["Density"] for feature in features] == ["Heavy", "Light"]
    with pytest.raises(FeedError):
        disasters.smoke_polygons("<html><body>")


async def test_smoke_plumes_walk_back_to_the_last_file(feed):
    calls = []

    def reply(request):
        calls.append(str(request.url))
        return answer("missing", 404) if len(calls) == 1 else answer(KML)

    (features, note), _ = await run(disasters.smoke_plumes, feed, routes=[("GET", r"satepsanone\.nesdis\.noaa\.gov", reply)])
    assert len(features) == 2 and len(calls) == 2 and "smoke analysis for" in note
    assert all("/hms_smoke" in url and url.endswith(".kml") for url in calls)


async def test_smoke_plumes_give_up_after_three_days(feed):
    with pytest.raises(FeedError, match="three days"):
        await run(disasters.smoke_plumes, feed, routes=[("GET", r"satepsanone", answer("missing", 404))])


def test_feature_json_has_no_markup_injection():
    # Titles and text from providers are stored as plain values; the browser renders them as text.
    feature = disasters.shape({"type": "Point", "coordinates": [0, 0]}, "<b>x</b>", "")
    assert json.loads(feature.model_dump_json())["properties"]["title"] == "<b>x</b>"
