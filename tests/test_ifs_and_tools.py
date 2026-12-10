"""ECMWF IFS wind (byte-range reads of an indexed GRIB2 file) and the map tools' back ends: OSRM routes
with spoken-style instructions, UTM corner maths and Sentinel-2 scene previews."""

import json
from datetime import UTC, datetime

import httpx
import numpy as np
import pytest
import respx
from rasterio.io import MemoryFile
from rasterio.transform import from_origin

from app.services.feeds import ifs, tools
from app.services.feeds.http import FeedError


# --- ECMWF IFS ----------------------------------------------------------------------------------------
def test_runs_wait_six_hours_and_step_back():
    now = datetime(2026, 12, 10, 13, 0, tzinfo=UTC)
    runs = list(ifs.runs(now))
    assert [run.hour for run, _, _ in runs] == [6, 0, 18]
    assert runs[0][1] == 6 and runs[0][2].endswith("/20261210/06z/ifs/0p25/oper/20261210060000-6h-oper-fc")


def field(value=1.0, unit=None, shape=(721, 1440), west=-180.125, top=90.125, step=0.25, nodata=None):
    profile = dict(driver="GTiff", width=shape[1], height=shape[0], count=1, dtype="float32",
                   transform=from_origin(west, top, step, step), nodata=nodata)
    with MemoryFile() as memory:
        with memory.open(**profile) as dataset:
            data = np.full(shape, value, dtype="float32")
            if nodata is not None:
                data[0, 0] = nodata
            dataset.write(data, 1)
            if unit:
                dataset.update_tags(1, GRIB_UNIT=unit)
        return memory.read()


def test_decode_resamples_to_one_degree_and_converts_units():
    lon, values = ifs.decode(field(293.15, "[K]"), "2t")
    assert lon == -180 and len(values) == 181 * 360 and set(values) == {20.0}
    _, values = ifs.decode(field(101300.0, "[Pa]"), "msl")
    assert set(values) == {1013.0}
    lon, values = ifs.decode(field(3.0, west=-0.125), "10u")
    assert lon == 0 and set(values) == {3.0}


@pytest.mark.parametrize(("kwargs", "words"), [
    (dict(shape=(100, 200)), "unexpected grid"),
    (dict(west=10.0), "grid origin"),
    (dict(nodata=-9999.0), "missing values"),
])
def test_decode_refuses_odd_grids(kwargs, words):
    with pytest.raises(FeedError, match=words):
        ifs.decode(field(**kwargs), "10u")


async def test_read_range_checks_the_partial_answer(feed):
    url = "https://data.ecmwf.int/x.grib2"
    with pytest.raises(FeedError, match="invalid field size"):
        await ifs.read_range(feed, url, -1, 10)
    with pytest.raises(FeedError, match="invalid field size"):
        await ifs.read_range(feed, url, 0, ifs.MAX_FIELD + 1)
    with respx.mock(assert_all_mocked=True) as router:
        route = router.get(url)
        route.mock(return_value=httpx.Response(206, headers={"content-range": "bytes 10-17/99"}, content=b"GRIBdata"))
        assert await ifs.read_range(feed, url, 10, 8) == b"GRIBdata"
        assert route.calls[0].request.headers["Range"] == "bytes=10-17"
        route.mock(return_value=httpx.Response(200, content=b"GRIBdata"))  # range ignored
        with pytest.raises(FeedError, match="did not return"):
            await ifs.read_range(feed, url, 10, 8)
        route.mock(return_value=httpx.Response(206, headers={"content-range": "bytes 10-17/99"}, content=b"GRIBdataEXTRA"))
        with pytest.raises(FeedError, match="exceeded"):
            await ifs.read_range(feed, url, 10, 8)
        route.mock(return_value=httpx.Response(206, headers={"content-range": "bytes 10-17/99"}, content=b"<html>"))
        with pytest.raises(FeedError, match="incomplete"):
            await ifs.read_range(feed, url, 10, 8)


async def test_global_wind_reads_the_index_then_each_field(feed):
    fields = {"10u": field(4.0), "10v": field(-2.0), "2t": field(283.15, "[K]")}
    blob, index = b"", []
    for name, data in fields.items():
        index.append(json.dumps({"param": name, "_offset": len(blob), "_length": len(data)}))
        blob += data
    # Inside the GRIB2 file each field must start with GRIB; the GeoTIFF stands in, so prefix the check.
    blob_by_offset = {}

    def ranged(request):
        start, end = (int(v) for v in request.headers["Range"].removeprefix("bytes=").split("-"))
        body = blob[start:end + 1]
        blob_by_offset[start] = body
        return httpx.Response(206, headers={"content-range": f"bytes {start}-{end}/{len(blob)}"}, content=body)

    original = ifs.read_range

    async def tiff_range(client, url, offset, length):
        try:
            return await original(client, url, offset, length)
        except FeedError as error:
            if "incomplete" in str(error):  # TIFF, not GRIB: accept for this test
                return blob_by_offset[offset]
            raise

    ifs_read = pytest.MonkeyPatch()
    ifs_read.setattr(ifs, "read_range", tiff_range)
    try:
        with respx.mock(assert_all_mocked=True) as router:
            router.get(url__regex=r".*\.index$").mock(return_value=httpx.Response(200, text="\n".join(index) + "\n"))
            router.get(url__regex=r".*\.grib2$").mock(side_effect=ranged)
            grid = await ifs.global_wind(feed, "temperature")
    finally:
        ifs_read.undo()
    assert (grid["nx"], grid["ny"], grid["lo1"]) == (360, 181, -180)
    assert set(grid["u"]) == {4.0} and set(grid["v"]) == {-2.0} and set(grid["scalar"]) == {10.0}
    assert grid["source"] == ifs.SOURCE


async def test_global_wind_tries_older_runs_then_gives_up(feed):
    with respx.mock(assert_all_mocked=True) as router:
        route = router.get(url__regex=r".*\.index$").mock(return_value=httpx.Response(404))
        with pytest.raises(FeedError, match="unavailable"):
            await ifs.global_wind(feed, "none")
    assert route.call_count == 3


# --- Routing --------------------------------------------------------------------------------------------
@pytest.mark.parametrize(("step", "text"), [
    ({"maneuver": {"type": "depart", "bearing_after": 92}, "name": "Main St"}, "Head east on Main St"),
    ({"maneuver": {"type": "depart"}}, "Head out"),
    ({"maneuver": {"type": "arrive"}}, "Arrive at the destination"),
    ({"maneuver": {"type": "roundabout", "exit": 2}, "name": "A1"}, "At the roundabout take exit 2 onto A1"),
    ({"maneuver": {"type": "rotary"}}, "Go through the roundabout"),
    ({"maneuver": {"type": "turn", "modifier": "left"}, "name": "Elm"}, "Turn left onto Elm"),
    ({"maneuver": {"type": "turn", "modifier": "straight"}, "ref": "B4"}, "Continue onto B4"),
    ({"maneuver": {"type": "new name"}, "name": "Oak"}, "Continue onto Oak"),
    ({"maneuver": {"type": "fork", "modifier": "slight right"}}, "Keep slight right"),
    ({"maneuver": {"type": "notification"}}, "Notification"),
    ({}, "Continue"),
])
def test_instructions(step, text):
    assert tools.instruction(step) == text


def test_direction_names():
    assert [tools.direction(b) for b in (0, 44, 68, 180, 359, -90)] == ["north", "northeast", "east", "south", "north", "west"]


async def test_route_profile(feed):
    answer = {"routes": [{"geometry": {"type": "LineString", "coordinates": [[0, 0], [1, 1]]}, "distance": 1234.5,
                          "duration": 610, "legs": [{"steps": [
                              {"maneuver": {"type": "depart", "bearing_after": 0, "location": [0, 0]}, "distance": 100.4},
                              {"maneuver": {"type": "arrive", "location": [1, 1]}}]}]}]}
    with respx.mock(assert_all_mocked=True) as router:
        route = router.get(url__startswith=tools.PROFILES["foot"]).mock(return_value=httpx.Response(200, json=answer))
        result = await tools.route_profile(feed, "foot", 51.5, -0.1, 51.6, -0.2)
        assert "/-0.1,51.5;-0.2,51.6" in str(route.calls[0].request.url)
        router.get(url__startswith=tools.PROFILES["car"]).mock(return_value=httpx.Response(200, json={"code": "NoRoute", "routes": []}))
        assert await tools.route_profile(feed, "car", 0, 0, 1, 1) is None
    assert result["distance_km"] == 1.23 and result["duration_min"] == 10
    assert [s["text"] for s in result["steps"]] == ["Head north", "Arrive at the destination"]
    assert result["steps"][0]["distance_m"] == 100 and result["steps"][1]["distance_m"] == 0


# --- UTM and Sentinel-2 previews ---------------------------------------------------------------------------
@pytest.mark.parametrize(("lon", "lat"), [(3.0, 0.0), (2.2945, 48.8584), (151.2093, -33.8688), (-74.006, 40.7128),
                                         (19.9, 69.6), (-70.6, -53.1), (5.9, 1.0)])
def test_utm_to_lonlat_matches_proj(lon, lat):
    """Against PROJ (through rasterio): inside a zone, well under a metre (1e-5 degrees)."""
    from rasterio.warp import transform

    zone = int((lon + 180) // 6) + 1
    north = lat >= 0
    epsg = (32600 if north else 32700) + zone
    [easting], [northing] = transform("EPSG:4326", f"EPSG:{epsg}", [lon], [lat])
    assert tools.utm_to_lonlat(easting, northing, zone, north) == pytest.approx([lon, lat], abs=1e-5)


def scene(id_, epsg=32631, nodata=0.0, cloud=5.0, thumbnail=True):
    assets = {"visual": {"proj:transform": [10, 0, 399960, 0, -10, 5500020], "proj:shape": [10980, 10980]}}
    if thumbnail:
        assets["thumbnail"] = {"href": f"https://example.org/{id_}.jpg"}
    return {"id": id_, "properties": {"proj:epsg": epsg, "datetime": "2026-12-01T10:00:00Z", "eo:cloud_cover": cloud,
                                      "s2:nodata_pixel_percentage": nodata}, "assets": assets}


async def test_recent_imagery_scenes(feed):
    features = [scene("mostly-empty", nodata=80), scene("good"), scene("no-thumb", thumbnail=False),
                scene("not-utm", epsg=3857), scene("south", epsg=32731)]
    with respx.mock(assert_all_mocked=True) as router:
        route = router.post("https://earth-search.aws.element84.com/v1/search").mock(return_value=httpx.Response(200, json={"features": features}))
        result = await tools.recent_imagery(feed, 48.85, 2.29, days=10, max_cloud=20)
        body = json.loads(route.calls[0].request.content)
        router.post("https://earth-search.aws.element84.com/v1/search").mock(return_value=httpx.Response(500))
        with pytest.raises(FeedError, match="Earth Search"):
            await tools.recent_imagery(feed, 0, 0)
    assert body["intersects"]["coordinates"] == [2.29, 48.85] and body["query"]["eo:cloud_cover"] == {"lt": 20}
    assert [s["id"] for s in result["scenes"]] == ["good", "south", "mostly-empty"]
    corners = result["scenes"][0]["corners"]
    assert len(corners) == 4 and corners[0][1] > corners[2][1]  # top edge north of the bottom edge
    assert result["scenes"][1]["corners"][0][1] < 0  # southern zone
