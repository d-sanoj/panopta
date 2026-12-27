"""Oceans and heritage: Argo, marine forecasts, gliders, OBIS, ports, icebergs, meteorites, Pleiades, Glottolog and
Globe at Night."""

import gzip

import pytest

from feedkit import answer, by_title, run, valid
from app.services.feeds import heritage, seas
from app.services.feeds.http import FeedError

ARGO = """# Title : Profile directory file of the Argo Global Data Assembly Center
# Date of update : 20261213
file,date,latitude,longitude,ocean,profiler_type,institution,date_update
aoml/1901234/profiles/R1901234_100.nc,20261210120000,10.5,-40.25,A,846,AO,20261211
aoml/1901234/profiles/R1901234_101.nc,20261212120000,10.7,-40.1,A,846,AO,20261213
coriolis/6901111/profiles/R6901111_010.nc,20261211000000,-30,99999,I,844,IF,20261212
csiro/5905555/profiles/R5905555_001.nc,20261209000000,-45.5,150.1,P,844,CS,20261210
"""


def test_argo_keeps_each_floats_latest_profile():
    features = by_title(valid(seas.argo_floats(ARGO), 2))
    assert set(features) == {"Argo float 1901234", "Argo float 5905555"}  # the impossible longitude is dropped
    newest = features["Argo float 1901234"]
    assert newest.geometry["coordinates"] == [-40.1, 10.7]
    assert newest.properties["Last profile (UTC)"] == "2026-12-12T12:00:00Z" and newest.properties["Data center"] == "AOML (US)"
    assert features["Argo float 5905555"].properties["Ocean"] == "Pacific"


async def test_argo_reads_the_weekly_index(feed):
    (features, _), _ = await run(seas.argo, feed, routes=[("GET", r"data-argo\.ifremer\.fr", answer(gzip.compress(ARGO.encode())))])
    assert len(features) == 2


def test_marine_grid_wraps_and_skips_the_poles():
    grid = seas.marine_grid(0, 179.5)
    assert len(grid) == 49 and all(-180 <= lon < 180 for _, lon in grid) and (0.0, -178.5) in grid
    assert len(seas.marine_grid(79, 0)) == 7 * 5  # rows beyond 80°N are left out


async def test_marine_forecast_skips_land_and_points_waves_the_way_they_travel(feed):
    data = [{"latitude": 40.0, "longitude": -70.0, "current": {"time": "2026-12-13T12:00", "wave_height": 2.1, "wave_direction": 270,
                                                              "wave_period": 9, "sea_surface_temperature": 14.2}},
            {"latitude": 41.0, "longitude": -71.0, "current": {"wave_height": None}}]
    (features, _), router = await run(seas.marine_forecast, feed, 40.0, -70.0, routes=[("GET", r"marine-api\.open-meteo\.com", answer(data))])
    props = valid(features)[0].properties
    assert len(features) == 1 and props["Heading (°)"] == 90 and props["Wave from (°)"] == 270
    assert props["title"] == "Waves 2.1 m" and props["_tint"] == "#74c0fc"
    params = router.calls[0].request.url.params
    assert params["latitude"].count(",") == 48 and "wave_height" in params["current"]


async def test_ocean_gliders_follow_each_deployment(feed):
    deployments = {"results": [{"name": "ru29-20261101T1500", "completed": False, "operator": "Rutgers", "deployment_date": 1793545200000},
                               {"name": "../../etc", "completed": False}, {"name": "done-1", "completed": True}]}
    table = {"table": {"columnNames": ["time", "latitude", "longitude"],
                       "rows": [["2026-12-12T10:00:00Z", 39.0, -72.0], ["2026-12-13T08:00:00Z", 39.1, -72.2]]}}
    (features, _, retry), router = await run(seas.ocean_gliders, feed, routes=[
        ("GET", r"gliders\.ioos\.us/providers/api/deployment", answer(deployments)),
        ("GET", r"gliders\.ioos\.us/erddap/tabledap/ru29-20261101T1500\.json", answer(table))])
    props = valid(features)[0].properties
    assert len(features) == 1 and features[0].geometry["coordinates"] == [-72.2, 39.1]
    assert props["Last fix (UTC)"] == "2026-12-13T08:00:00Z" and props["Operator"] == "Rutgers"
    assert len(router.calls) == 2 and retry is None  # the odd and finished deployments are never asked about


async def test_ocean_gliders_with_no_fixes_is_an_error(feed):
    deployments = [{"name": "abc-1", "completed": False}]
    with pytest.raises(FeedError, match="three days"):
        await run(seas.ocean_gliders, feed, routes=[("GET", r"deployment", answer(deployments)), ("GET", r"tabledap", answer("", 404))])


async def test_marine_life(feed):
    data = {"results": [{"id": "0a1b-2c3d", "scientificName": "Megaptera novaeangliae", "vernacularName": "Humpback whale",
                         "decimalLatitude": -33.9, "decimalLongitude": 151.3, "eventDate": "2026-11-30T06:00:00", "depth": 0},
                        {"id": "bad id!", "scientificName": "Sea star", "decimalLatitude": 1, "decimalLongitude": 1}]}
    (features, _), router = await run(seas.marine_life, feed, routes=[("GET", r"api\.obis\.org", answer(data))])
    titles = by_title(valid(features, 2))
    assert titles["Megaptera novaeangliae"].properties["url"] == "https://obis.org/occurrence/0a1b-2c3d"
    assert titles["Sea star"].properties["url"] == "https://obis.org/"
    assert router.calls[0].request.url.params["size"] == "500"
    with pytest.raises(FeedError):
        await run(seas.marine_life, feed, routes=[("GET", r"obis", answer({"total": 0}))])


WPI = """World Port Index Number,Main Port Name,Country Code,Latitude,Longitude,Harbor Size,Harbor Type,Channel Depth (m),Anchorage Depth (m),Maximum Vessel Length (m)
45730,Rotterdam,Netherlands,51.9,4.5,L,RN,16.5,23.2,400
1,Nowhere,X,,,S,,,,
"""


async def test_world_ports(feed):
    (features, _), _ = await run(seas.world_ports, feed, routes=[("GET", r"msi\.nga\.mil", answer(WPI))])
    props = valid(features)[0].properties
    assert len(features) == 1 and props["Harbor size"] == "Large" and props["Channel depth (m)"] == 16.5
    with pytest.raises(FeedError):
        await run(seas.world_ports, feed, routes=[("GET", r"msi\.nga\.mil", answer("a,b\n1,2\n"))])


@pytest.mark.parametrize("text, value", [("-66.5", -66.5), ("66 30S", -66.5), ("6630S", -66.5), ("120 15E", 120.25), ("170W", -170), ("", None), ("x", None)])
def test_coordinate(text, value):
    assert seas.coordinate(text) == (pytest.approx(value) if value is not None else None)


async def test_icebergs(feed):
    text = "Iceberg,Length (NM),Width (NM),Latitude,Longitude,Remarks,Last Update\nA23A,40,32,-60.5,-45.2,,12/5/2026\nB22A,30,,6630S,11010E,,\nBAD,,,,,,\n"
    (features, _), _ = await run(seas.icebergs, feed, routes=[("GET", r"usicecenter\.gov", answer(text))])
    titles = by_title(valid(features, 2))
    assert titles["Iceberg A23A"].properties["subtitle"] == "40.0 × 32.0 nautical miles"
    assert titles["Iceberg B22A"].geometry["coordinates"] == [pytest.approx(110.1667, abs=1e-3), -66.5]


METEORITES = """name,id,nametype,recclass,mass (g),fall,year,reclat,reclong,GeoLocation
Chelyabinsk,57165,Valid,LL5,100000,Fell,2013,54.81667,61.11667,
Tiny find,1,Valid,H5,5,Found,1990,10,10,
Big find,2,Valid,Iron,60000000,Found,1920-01-01T00:00:00.000,-19.58,17.91,
Nowhere,3,Valid,L6,500,Fell,2000,0,0,
"""


def test_meteorites_keep_falls_and_big_finds():
    features = by_title(valid(heritage.meteorite_features(METEORITES), 2))
    assert set(features) == {"Chelyabinsk", "Big find"}
    assert features["Chelyabinsk"].properties["subtitle"] == "Seen falling · 2013 · 100.0 kg"
    assert features["Big find"].properties["Year"] == 1920 and features["Big find"].properties["Mass (kg)"] == 60000


PLEIADES = """id,title,reprLat,reprLong,featureTypes,path,timePeriodsKeys,description
1,Roma,41.891,12.486,"settlement,temple",/places/423025,"archaic,classical,roman",The capital of the empire.
2,Ostia,41.756,12.291,port,/places/422995,roman,Harbour town.
3,Far away,30.0,31.2,settlement,/places/1,roman,
4,Bad path,41.9,12.5,settlement,javascript:alert(1),,
5,No place,,,settlement,/places/2,,
"""


async def test_ancient_places_are_cached_and_filtered_by_distance(feed):
    routes = [("GET", r"atlantides\.org", answer(gzip.compress(PLEIADES.encode())))]
    (features, _), router = await run(heritage.ancient_places, feed, 41.9, 12.5, routes=routes)
    titles = by_title(valid(features, 3))
    assert set(titles) == {"Roma", "Ostia", "Bad path"}
    assert list(titles)[0] in {"Roma", "Bad path"}  # nearest first
    assert titles["Roma"].properties["url"] == "https://pleiades.stoa.org/places/423025"
    assert titles["Bad path"].properties["url"] == "https://pleiades.stoa.org/"
    assert titles["Roma"].properties["Periods"] == "archaic, classical, roman"
    # A second view nearby reuses the downloaded table: no new request.
    (_, _), second = await run(heritage.ancient_places, feed, 41.8, 12.4, routes=routes)
    assert len(router.calls) == 1 and len(second.calls) == 0


GLOTTOLOG = """glottocode,name,isocodes,level,macroarea,latitude,longitude
stan1293,English,eng,language,Eurasia,53,-1
amer1254,American English,,dialect,North America,40,-100
abcd1234,No place,,language,Africa,,
"""


def test_languages_keep_languages_only():
    features = valid(heritage.language_features(GLOTTOLOG))
    assert len(features) == 1
    props = features[0].properties
    assert props["url"] == "https://glottolog.org/resource/languoid/id/stan1293" and props["_tint"] == heritage.MACRO_COLORS["Eurasia"]


GAN = """﻿ID,Latitude,Longitude,LimitingMag,SQMReading,CloudCover,Constellation,UTDate,Country
1,40,-105,6.5,,0,Orion,2025-01-20,United States
2,51.5,-0.1,1.5,,0,Orion,2025-01-21,United Kingdom
3,45,7,,21.3,1/4,Orion,2025-02-01,Italy
4,10,10,0,,0,Orion,2025-02-01,X
"""


async def test_night_sky_reads_the_bom_and_colours_by_darkness(feed):
    (features, note), _ = await run(heritage.night_sky, feed, routes=[("GET", r"globeatnight\.org", answer(GAN.encode("utf-8")))])
    assert len(valid(features, 3)) == 3
    dark, bright, meter = features
    assert dark.properties["_tint"] == "#5c7cfa" and bright.properties["_tint"] == "#ff922b"
    assert meter.properties["title"] == "Sky brightness 21.3 mag/arcsec²"
    assert "Blue points" in note


async def test_heritage_tables_that_come_back_empty_are_errors(feed, monkeypatch):
    monkeypatch.setattr(heritage, "METEORITE_COPY", heritage.Path("/nonexistent/meteorites.csv.gz"))
    for loader, pattern in ((heritage.meteorites, r"data\.nasa\.gov|githubusercontent"), (heritage.languages, r"zenodo\.org"), (heritage.night_sky, r"globeatnight")):
        with pytest.raises(FeedError):
            await run(loader, feed, routes=[("GET", pattern, answer("a,b\n"))])
