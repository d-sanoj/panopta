"""National 3D buildings, lidar terrain, Open Buildings heights, DGT cameras, NDW speeds, AIS replay, WorldPop
and WorldCover: parsing, caching and every way their upstreams fail."""

import gzip
import io
import json
import zipfile
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from feedkit import answer, run, valid
from app.services import ais_replay, building_heights, building_tilesets, elevation, globe, rasters, s2cell, vegetation
from app.services.feeds import cameras, ndw
from app.services.feeds.http import FeedError


# --- S2 ------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("lat, lon, token", [(6.5, 3.4, "11"), (19.0, 72.8, "3b"), (-23.5, -46.6, "95"),
                                             (-1.29, 36.82, "19"), (-6.2, 106.8, "2f"), (23.8, 90.4, "37")])
def test_s2_level_two_tokens_match_open_buildings_files(lat, lon, token):
    # Each pair was checked against the dataset's real manifest names.
    assert s2cell.cell_token(lat, lon, 2) == token


def test_s2_rejects_impossible_levels():
    with pytest.raises(ValueError):
        s2cell.cell_token(0, 0, 31)
    assert s2cell.cell_token(0, 0, 0) in {"1", "3", "5", "7", "9", "b"}


# --- PLATEAU --------------------------------------------------------------------------------------------

def ward(code, lod, region=(2.43, 0.62, 2.44, 0.63, -50, 500)):
    return {"boundingVolume": {"region": list(region)}, "geometricError": 500,
            "content": {"uri": f"https://assets.example.jp/x/{code}_ward_city_2025_citygml_1_op_bldg_3dtiles_{code}_ward_lod{lod}/tileset.json"}}


def test_plateau_merge_prefers_textured_wards_and_fills_with_blocks():
    textured = {"root": {"children": [ward("13104", 2), {"content": {"uri": "http://insecure/tileset.json"}}]}}
    blocks = {"root": {"children": [ward("13104", 1), ward("13114", 1, (2.42, 0.61, 2.45, 0.64, -60, 400))]}}
    merged = building_tilesets.merge_plateau(textured, blocks)
    uris = [child["content"]["uri"] for child in merged["root"]["children"]]
    assert len(uris) == 2
    assert any("13104" in uri and uri.endswith("lod2/tileset.json") for uri in uris)
    assert any("13114" in uri and "lod1" in uri for uri in uris)
    assert merged["root"]["boundingVolume"]["region"] == [2.42, 0.61, 2.45, 0.64, -60, 500]
    assert merged["root"]["refine"] == "ADD"


def test_plateau_merge_refuses_an_empty_catalog():
    with pytest.raises(FeedError):
        building_tilesets.merge_plateau({"root": {"children": []}}, {"root": {"children": []}})
    with pytest.raises(FeedError):
        building_tilesets.merge_plateau({"nothing": 1}, {})


async def test_plateau_tileset_survives_a_missing_block_composite(feed):
    textured = {"root": {"children": [ward("13104", 2)]}}
    body, _ = await run(building_tilesets.plateau, feed, routes=[
        ("GET", r"lod2-texture-latest", answer(textured)),
        ("GET", r"lod1-latest", answer(status=500, body="down")),
    ])
    assert json.loads(body)["root"]["children"][0]["content"]["uri"].endswith("lod2/tileset.json")


def test_national_outlines_are_shared_with_the_browser_tests():
    shared = json.loads((Path(__file__).parent / "js" / "national-areas.json").read_text())
    current = json.loads(json.dumps({"JAPAN": globe.JAPAN, "NETHERLANDS": globe.NETHERLANDS, "SWITZERLAND": globe.SWITZERLAND}))
    assert shared == current, "regenerate tests/js/national-areas.json from app/services/globe.py"


def test_globe_lists_the_national_building_models():
    config = globe.get_globe_configuration("x")
    ids = {mesh.id: mesh for mesh in config.city_meshes}
    assert {"plateau", "3dbag", "swissbuildings3d"} <= set(ids)
    assert ids["3dbag"].lit and ids["plateau"].area and ids["plateau"].tileset.startswith("/api/v1/")


# --- Lidar terrain --------------------------------------------------------------------------------------

def test_lidar_coverage_and_topo50_sheets():
    assert elevation.coverage(15, 5509, 12657) == "us"   # Yosemite
    assert elevation.coverage(15, 32292, 20516) == "nz"  # Wellington
    assert elevation.coverage(15, 16597, 11273) is None  # Paris
    assert elevation.coverage(13, 1377, 3164) is None    # below the lidar zooms
    assert elevation.topo50_sheet(1740000, 5420000) == "BQ31"
    assert elevation.topo50_sheet(1500000, 6200000) == "AS21"
    assert elevation.topo50_sheet(1230000, 5050000) == "CA10"
    assert elevation.topo50_sheet(-5e6, 0) is None


def test_terrarium_round_trip_keeps_centimetres_and_depths():
    heights = np.array([[0.0, 12.34], [-35.5, 4321.0]])
    back = elevation.decode_terrarium(elevation.terrarium_png(heights))
    assert np.allclose(back, heights, atol=0.004)


def _float_tiff(values):
    from rasterio.io import MemoryFile
    from rasterio.transform import from_origin

    with MemoryFile() as memory:
        with memory.open(driver="GTiff", width=values.shape[1], height=values.shape[0], count=1, dtype="float32",
                         crs="EPSG:3857", transform=from_origin(0, 0, 1, 1)) as dataset:
            dataset.write(values.astype("float32"), 1)
        return memory.read()


@pytest.fixture
def lidar_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(elevation, "CACHE_DIR", tmp_path)
    elevation._memory.clear()
    yield tmp_path
    elevation._memory.clear()


async def test_us_lidar_tile_is_read_encoded_and_cached(feed, lidar_cache):
    values = np.full((256, 256), 1500.25, dtype=np.float32)
    values[0, 0] = -9999  # no data becomes sea level, never a 10 km pit
    body, log = await run(elevation.tile, feed, 15, 5509, 12657, routes=[("GET", r"3DEPElevation", answer(_float_tiff(values)))])
    heights = elevation.decode_terrarium(body)
    assert abs(heights[100, 100] - 1500.25) < 0.01 and heights[0, 0] == 0
    assert (lidar_cache / "15" / "5509" / "12657.png").exists()
    # Second time: from memory, no upstream call.
    again, log = await run(elevation.tile, feed, 15, 5509, 12657, routes=[])
    assert again == body and not log.calls


@pytest.mark.parametrize("response", [answer(b"<html>busy</html>"), answer(status=429, body="slow down")])
async def test_us_lidar_failures_are_readable(feed, lidar_cache, response):
    with pytest.raises(FeedError) as error:
        await run(elevation.tile, feed, 15, 5509, 12657, routes=[("GET", r"3DEPElevation", response)])
    assert "3DEP" in str(error.value) or "USGS" in str(error.value)


async def test_lidar_outside_coverage_needs_no_request(feed, lidar_cache):
    body, log = await run(elevation.tile, feed, 15, 16597, 11273, routes=[])
    assert body is None and not log.calls


# --- Open Buildings heights -----------------------------------------------------------------------------

def test_open_buildings_names_and_footprints():
    assert building_heights.manifest_name(6.45, 3.39) == "11_EPSG_32631_2023_06_30.json"
    assert building_heights.utm_epsg(-23.5, -46.6) == 32723
    manifest = {"uriPrefix": "gs://open-buildings-temporal-data/v1/geotiffs/1", "tilesets": [{"sources": [
        {"uris": ["03bc_2023_06_30/tile_a.tif"], "affineTransform": {"scaleX": 0.5, "translateX": 1000.0,
         "scaleY": -0.5, "translateY": 9000.0}, "dimensions": {"width": 100, "height": 200}},
        {"uris": ["broken"], "affineTransform": {}}]}]}
    [(west, south, east, north, href)] = building_heights.footprints(manifest)
    assert (west, south, east, north) == (1000.0, 8900.0, 1050.0, 9000.0)
    assert href == "https://storage.googleapis.com/open-buildings-temporal-data/v1/geotiffs/103bc_2023_06_30/tile_a.tif"


def test_height_grid_wire_format():
    heights = np.zeros((256, 256))
    heights[3, 4] = 87.65
    heights[5, 6] = -99  # missing data never goes negative on the wire
    back = building_heights.decode(building_heights.encode(heights))
    assert back[3, 4] == pytest.approx(87.65, abs=0.06) and back[5, 6] == 0


@pytest.fixture
def heights_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(building_heights, "CACHE_DIR", tmp_path)
    return tmp_path


async def test_heights_outside_the_dataset_cost_one_listing(feed, heights_cache):
    listing = {"items": [{"name": "v1/manifests/11_EPSG_32631_2023_06_30.json"}]}
    body, log = await run(building_heights.heights, feed, 8298, 5636, routes=[("GET", r"storage/v1/b/", answer(listing))])
    assert body == b"" and len(log.calls) == 1
    assert (heights_cache / "8298" / "5636.bin").read_bytes() == b""


@pytest.mark.parametrize("response", [answer(status=503, body="<html>down</html>"), answer({"items": []})])
async def test_heights_listing_failures_are_readable_and_not_cached(feed, heights_cache, response):
    with pytest.raises(FeedError):
        await run(building_heights.heights, feed, 8298, 5636, routes=[("GET", r"storage/v1/b/", response)])
    assert not (heights_cache / "8298" / "5636.bin").exists()


# --- Spain DGT cameras ----------------------------------------------------------------------------------

DGT_XML = b"""<?xml version="1.0" encoding="UTF-8"?>
<d2:payload xmlns:d2="http://levelC/schema/3/d2Payload" xmlns:ns2="http://levelC/schema/3/faultAndStatus"
  xmlns:loc="http://levelC/schema/3/locationReferencing" xmlns:lse="http://levelC/schema/3/locationReferencingSpanishExtension"
  xmlns:fse="http://levelC/schema/3/faultAndStatusSpanishExtension">
 <ns2:device id="176130"><ns2:typeOfDevice>camera</ns2:typeOfDevice>
  <ns2:lastUpdateOfDeviceInformation>2025-10-28T14:19:42.000+01:00</ns2:lastUpdateOfDeviceInformation>
  <loc:roadDestination>BURGOS</loc:roadDestination><loc:roadName>A-62</loc:roadName>
  <loc:latitude>42.2624</loc:latitude><loc:longitude>-3.9403</loc:longitude>
  <lse:kilometerPoint>25.3</lse:kilometerPoint><lse:province>BURGOS</lse:province>
  <lse:tpegDirectionRoad>negative</lse:tpegDirectionRoad>
  <fse:deviceUrl>https://etraffic.dgt.es/camarasEtraffic/176130.jpg</fse:deviceUrl></ns2:device>
 <ns2:device id="9"><ns2:typeOfDevice>variableMessageSign</ns2:typeOfDevice><loc:latitude>40</loc:latitude><loc:longitude>-3</loc:longitude></ns2:device>
 <ns2:device id="10"><ns2:typeOfDevice>camera</ns2:typeOfDevice><loc:latitude>oops</loc:latitude></ns2:device>
</d2:payload>"""


async def test_dgt_cameras(feed):
    (features, note), _ = await run(cameras.spain_dgt, feed, routes=[("GET", r"nap\.dgt\.es", answer(DGT_XML))])
    valid(features)
    [camera] = features
    assert camera.properties["title"] == "A-62 km 25.3"
    assert camera.properties["photo"] == "https://etraffic.dgt.es/camarasEtraffic/176130.jpg"
    assert "Burgos" in camera.properties["subtitle"] and "Catalonia" in note


async def test_dgt_without_cameras_says_so(feed):
    with pytest.raises(FeedError):
        await run(cameras.spain_dgt, feed, routes=[("GET", r"nap\.dgt\.es", answer(b"<d2:payload xmlns:d2='x'/>"))])


# --- NDW ------------------------------------------------------------------------------------------------

NDW_SITES = b"""<mc:messageContainer xmlns:mc="m" xmlns:roa="r" xmlns:loc="l" xmlns:com="c"><roa:measurementSiteTable>
<roa:measurementSite id="A1"><roa:measurementSiteName><com:values><com:value>A10 west</com:value></com:values></roa:measurementSiteName>
<roa:measurementSiteLocation><loc:pointByCoordinates><loc:bearing>300</loc:bearing><loc:pointCoordinates>
<loc:latitude>52.379673</loc:latitude><loc:longitude>4.901155</loc:longitude></loc:pointCoordinates></loc:pointByCoordinates></roa:measurementSiteLocation></roa:measurementSite>
<roa:measurementSite id="B2"><loc:latitude>52.1</loc:latitude><loc:longitude>5.1</loc:longitude></roa:measurementSite>
<roa:measurementSite id="FAR"><loc:latitude>40.0</loc:latitude><loc:longitude>-3.0</loc:longitude></roa:measurementSite>
</roa:measurementSiteTable></mc:messageContainer>"""

NDW_MEASURED = b"""<mc:messageContainer xmlns:mc="m" xmlns:roa="r" xmlns:com="c"><mc:payload>
<roa:siteMeasurements><roa:measurementSiteReference id="A1"/>
<com:vehicleFlowRate>600</com:vehicleFlowRate><com:vehicleFlowRate>120</com:vehicleFlowRate>
<com:speed>88.0</com:speed><com:speed>92.0</com:speed><com:speed>-1.0</com:speed></roa:siteMeasurements>
<roa:siteMeasurements><roa:measurementSiteReference id="B2"/><com:speed>-1</com:speed></roa:siteMeasurements>
<roa:siteMeasurements><roa:measurementSiteReference id="GHOST"/><com:speed>50</com:speed></roa:siteMeasurements>
</mc:payload></mc:messageContainer>"""


def test_ndw_parsers():
    sites = ndw.parse_sites(io.BytesIO(NDW_SITES))
    assert sites["A1"] == (4.901155, 52.379673, 300.0, "A10 west") and "FAR" not in sites
    measured = ndw.parse_measurements(io.BytesIO(NDW_MEASURED))
    assert measured == {"A1": (90.0, 720), "GHOST": (50.0, 0)}


@pytest.fixture
def ndw_disk(tmp_path, monkeypatch):
    monkeypatch.setattr(ndw, "SITES_FILE", tmp_path / "ndw-sites.json")
    return tmp_path / "ndw-sites.json"


async def test_ndw_speeds_join_sites_and_keep_the_site_table_on_disk(feed, ndw_disk):
    routes = [("GET", r"configuratie_meetlocaties", answer(gzip.compress(NDW_SITES))),
              ("GET", r"meetgegevens\.xml", answer(gzip.compress(NDW_MEASURED)))]
    rows, log = await run(ndw.speeds, feed, routes=routes)
    assert rows == [(4.901155, 52.379673, 300.0, 90.0, 720, "A10 west")]
    assert ndw_disk.exists() and len(log.calls) == 2
    (features, note), _ = await run(ndw.layer, feed, 52.37, 4.9, routes=[])
    valid(features)
    assert features[0].properties["title"] == "90 km/h"


async def test_ndw_rate_limit_is_explained(feed, ndw_disk):
    with pytest.raises(FeedError) as error:
        await run(ndw.speeds, feed, routes=[("GET", r"opendata\.ndw\.nu", answer(status=429, body="slow"))])
    assert "limiting" in str(error.value)


async def test_ndw_uses_yesterdays_site_table_when_the_download_fails(feed, ndw_disk):
    ndw_disk.write_text(json.dumps({"A1": [4.9, 52.37, 300, "A10 west"]}))
    import os
    old = ndw_disk.stat().st_mtime - 3 * 86400
    os.utime(ndw_disk, (old, old))
    rows, _ = await run(ndw.speeds, feed, routes=[
        ("GET", r"configuratie_meetlocaties", answer(status=503, body="<html>maintenance</html>")),
        ("GET", r"meetgegevens\.xml", answer(gzip.compress(NDW_MEASURED)))])
    assert rows[0][3] == 90.0


# --- AIS replay -----------------------------------------------------------------------------------------

AIS_CSV = b"""MMSI,BaseDateTime,LAT,LON,SOG,COG,Heading,VesselName,IMO,CallSign,VesselType,Status,Length,Width,Draft,Cargo,TransceiverClass
367000001,2024-01-01T00:00:00,29.70,-95.00,10.2,90.0,90,EXAMPLE ONE,,,70,0,180,30,9,70,A
367000001,2024-01-01T00:00:10,29.7001,-94.9995,10.2,90.0,90,EXAMPLE ONE,,,70,0,180,30,9,70,A
367000001,2024-01-01T00:01:00,29.701,-94.995,10.3,91.0,90,EXAMPLE ONE,,,70,0,180,30,9,70,A
367000002,2024-01-01T00:00:30,29.60,-94.90,0.1,,511,EXAMPLE TWO,,,52,5,30,10,4,,A
367000003,2024-01-01T00:00:30,0,0,0,,511,NULL ISLAND,,,52,5,30,10,4,,A
"""


def test_ais_csv_tracks():
    result = ais_replay.tracks(AIS_CSV, "ais.csv")
    assert result["start"] == 1704067200 and result["end"] == 1704067260
    one, two = result["vessels"]
    assert one["type"] == "Cargo" and len(one["points"]) == 2, "fixes under 30 s apart are thinned"
    assert two["type"] == "Tug" and two["points"][0][4] is None
    assert all(v["mmsi"] != 367000003 for v in result["vessels"]), "0,0 is a missing position"


def test_ais_parquet_with_geometry_and_zip():
    import pyarrow as pa
    import pyarrow.parquet as pq
    import struct

    point = lambda lon, lat: b"\x01" + struct.pack("<I", 1) + struct.pack("<dd", lon, lat)
    table = pa.table({"mmsi": [1, 1], "base_date_time": pa.array([1704067200, 1704067320], pa.timestamp("s")),
                      "geometry": [point(-70.1, 42.1), point(-70.2, 42.2)], "vessel_name": ["A", "A"]})
    sink = io.BytesIO()
    pq.write_table(table, sink)
    result = ais_replay.tracks(sink.getvalue(), "x.parquet")
    assert result["vessels"][0]["points"][1][:3] == [120, -70.2, 42.2]
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, "w") as archive:
        archive.writestr("AIS_2024_01_01.csv", AIS_CSV)
    assert len(ais_replay.tracks(packed.getvalue(), "AIS_2024_01_01.zip")["vessels"]) == 2


@pytest.mark.parametrize("body, message", [
    (b"name,lat,lon\nx,1,2\n", "MMSI"),
    (b"MMSI,BaseDateTime,LAT,LON\n1,soon,1,2\n", "times"),
    (b"MMSI,BaseDateTime,LAT,LON\n", "no rows"),
    (b"PK\x03\x04garbage", ""),
])
def test_ais_files_that_are_not_ais(body, message):
    with pytest.raises((FeedError, zipfile.BadZipFile)) as error:
        ais_replay.tracks(body, "x")
    assert message.lower() in str(error.value).lower()


# --- WorldPop and WorldCover ----------------------------------------------------------------------------

def test_worldcover_file_names():
    files = rasters.worldcover_files(10, 524, 340)  # Rotterdam
    assert files == [f"{rasters.WORLDCOVER}/ESA_WorldCover_10m_2021_v200_N51E003_Map.tif"]
    south = rasters.worldcover_files(10, 521, 493)  # Lagos
    assert any("N06E003" in name for name in south)


def test_vegetation_fills_missing_canopy_but_preserves_measured_clearings(monkeypatch):
    canopy = np.ma.masked_all((1, 64, 64), dtype=np.uint8)
    canopy[0, 0, :3] = [0, 22, 2]
    cover = np.ma.array(np.full((1, 64, 64), 10, dtype=np.uint8))
    cover[0, 0, 4:6] = [95, 50]

    class Canopy:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def tile(self, x, y, zoom, tilesize):
            return SimpleNamespace(array=canopy)

    monkeypatch.setattr(vegetation, "Reader", lambda *_args, **_kwargs: Canopy())
    monkeypatch.setattr(rasters, "read_worldcover", lambda *_args: (SimpleNamespace(array=cover), {}))
    grid, encoding = vegetation._read(10597, 22910)
    assert encoding == "grid" and grid[:6] == bytes([0, 22, 0, 14, 8, 0])


def test_crown_points_pack_several_trees_inside_canopy_and_ignore_isolated_noise():
    heights = np.zeros((256, 256), dtype=np.uint8)
    heights[40:54, 60:77] = 14
    heights[20, 33] = 25
    points = np.frombuffer(vegetation.crown_points(heights), dtype=np.uint8).reshape(-1, 3)
    assert len(points) > 4
    assert all(40 <= y < 54 and 60 <= x < 77 and height == 14 for x, y, height in points)
    for i, (x, y, _) in enumerate(points.astype(int)):
        assert all(max(abs(x - xx), abs(y - yy)) > 2 for xx, yy, _ in points[i + 1:].astype(int))


async def test_worldpop_tile_rejects_service_exceptions(feed):
    rasters._tiles.clear()
    with pytest.raises(FeedError):
        await run(rasters.worldpop_tile, feed, 9, 260, 248, routes=[("GET", r"ogc\.worldpop\.org", answer(b"<ServiceExceptionReport/>"))])
    png = b"\x89PNG\r\n\x1a\nrest"
    body, _ = await run(rasters.worldpop_tile, feed, 9, 260, 248, routes=[("GET", r"ogc\.worldpop\.org", answer(png))])
    assert body == png


async def test_population_counts(feed):
    catchment = {"data_year": 2020, "points": [{"id": "here", "rings": [{"to_km": 1.0, "cumulative": 21673.6}, {"to_km": 5.0, "cumulative": 481619.7}]}]}
    result, _ = await run(rasters.population, feed, 6.45, 3.39, (1, 5), routes=[
        ("POST", r"/v3/catchment", answer(catchment)),
        ("GET", r"/v3/point", answer({"population": 38.04, "cell_area_km2": 0.0085, "country": "Nigeria", "unit": "Lagos"}))])
    assert result["rings"] == [{"radius_km": 1.0, "people": 21674}, {"radius_km": 5.0, "people": 481620}]
    assert result["cell"]["country"] == "Nigeria"


@pytest.mark.parametrize("response, words", [(answer(status=429, body="no"), "limiting"), (answer({"oops": 1}), "did not answer"),
                                             (answer(b"<html>down</html>", status=502), "did not answer")])
async def test_population_failures_are_readable(feed, response, words):
    with pytest.raises(FeedError) as error:
        await run(rasters.population, feed, 6.45, 3.39, routes=[("POST", r"/v3/catchment", response)])
    assert words in str(error.value)


def test_blank_tile_is_a_transparent_png():
    assert rasters.BLANK_PNG.startswith(b"\x89PNG") and len(rasters.BLANK_PNG) < 1000


def test_new_layers_are_in_the_catalog():
    from app.services.feeds.catalog import LAYERS

    for identifier in ("spain-cameras", "ndw-speeds", "worldpop", "worldcover", "ocean-floor", "glofas-floods",
                       "glofas-points", "flood-hazard-100y", "ship-transits"):
        assert identifier in LAYERS, identifier
    assert LAYERS["worldpop"].tiles[0].startswith("/api/v1/tiles/worldpop/")
    assert "{bbox-epsg-3857}" in LAYERS["glofas-floods"].tiles[0]
