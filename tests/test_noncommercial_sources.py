"""Layers from sources free for personal, non-commercial use or with no published terms: BirdWeather, OONI,
INTERMAGNET, NMDB, InterRidge vents, Meteostat, WHOI whale buoys, FEWS NET and GraceDB."""

import gzip
import json
import math
import struct
from datetime import UTC, datetime, timedelta
from io import BytesIO

import pytest

from feedkit import answer, by_title, run, valid
from app.services.feeds import noncommercial as nc
from app.services.feeds import observations
from app.services.feeds.catalog import DATA_LOADERS, LAYERS
from app.services.feeds.http import FeedError

BUILT = ["gravitational-waves", "neutron-monitors", "magnetic-observatories", "bird-song", "whale-buoys", "hydrothermal-vents",
         "food-security", "weather-stations", "internet-censorship"]


@pytest.mark.parametrize("layer_id", BUILT)
def test_former_reference_rows_are_working_layers(layer_id):
    layer = LAYERS[layer_id]
    assert layer.mode == "data" and layer_id in DATA_LOADERS and not layer.access.startswith("Not built")
    assert layer.sources and all(source.url.startswith("https://") for source in layer.sources)


def test_noncommercial_layers_say_so():
    for layer_id in ("neutron-monitors", "magnetic-observatories", "bird-song", "hydrothermal-vents", "internet-censorship"):
        layer = LAYERS[layer_id]
        assert "personal" in (layer.access + layer.description).lower()


def test_raspberry_shake_is_not_in_the_catalog():
    # Its terms forbid passing its data on through another back end (DATA_SOURCES.md, "Checked and not built").
    assert "home-seismometers" not in LAYERS and "home-seismometers" not in DATA_LOADERS


# --- BirdWeather ---------------------------------------------------------------------------------------------------------
async def test_bird_song_pages_through_stations(feed):
    pages = [
        {"data": {"stations": {"nodes": [{"id": "12", "name": "Backyard", "type": "puc", "country": "United States", "state": "Oregon",
                                          "coords": {"lat": 45.5, "lon": -122.6}, "latestDetectionAt": "2026-12-22T10:00:00-08:00",
                                          "topSpecies": [{"count": 40, "species": {"commonName": "Song Sparrow"}},
                                                         {"count": 7, "species": {"commonName": "Spotted Towhee"}}]}],
                               "pageInfo": {"hasNextPage": True, "endCursor": "abc"}}}},
        {"data": {"stations": {"nodes": [{"id": "13", "name": "No place", "coords": None, "topSpecies": []}],
                               "pageInfo": {"hasNextPage": False, "endCursor": None}}}},
    ]
    replies = iter(pages)
    (features, note), router = await run(nc.bird_song, feed, routes=[("POST", r"app\.birdweather\.com/graphql", lambda _: answer(next(replies)))])
    props = valid(features)[0].properties
    assert len(features) == 1 and props["title"] == "Song Sparrow" and props["Most heard (24 h)"] == "Song Sparrow, Spotted Towhee"
    assert props["Latest detection (UTC)"] == "2026-12-22T18:00:00Z" and props["url"].endswith("/stations/12")
    assert len(router.calls) == 2 and json.loads(router.calls[1].request.content)["variables"]["after"] == "abc"
    assert "no terms" in note.lower() and "non-commercial" in note


async def test_bird_song_without_any_station_is_an_error(feed):
    empty = {"data": {"stations": {"nodes": [], "pageInfo": {"hasNextPage": False}}}}
    with pytest.raises(FeedError):
        await run(nc.bird_song, feed, routes=[("POST", r"birdweather", answer(empty))])


# --- OONI ------------------------------------------------------------------------------------------------------------------
def test_censorship_shares_per_country():
    places = [({"iran"}, "Iran", 32.0, 53.0, 5, "IR"), ({"norway"}, "Norway", 61.0, 9.0, 5, "NO"), ({"tiny"}, "Tiny", 1.0, 1.0, 5, "TY")]
    rows = [{"probe_cc": "IR", "anomaly_count": 300, "confirmed_count": 50, "measurement_count": 1000},
            {"probe_cc": "NO", "anomaly_count": 5, "confirmed_count": 0, "measurement_count": 1000},
            {"probe_cc": "TY", "anomaly_count": 5, "confirmed_count": 0, "measurement_count": 5}]
    features = by_title(valid(nc.censorship_countries(rows, places), 2))
    iran = features["Iran: 35.0% of tests look blocked"].properties
    assert iran["_tint"] == "#c92a2a" and iran["Confirmed blocks"] == 50 and iran["url"].endswith("/country/IR")
    assert features["Norway: 0.5% of tests look blocked"].properties["_tint"] == "#69db7c"
    assert len(features) == 2  # five tests say nothing about a country


async def test_censorship_asks_for_one_weeks_country_totals(feed):
    rows = {"result": [{"probe_cc": "IR", "anomaly_count": 300, "confirmed_count": 50, "measurement_count": 1000}]}
    (features, note), router = await run(nc.internet_censorship, feed, routes=[("GET", r"api\.ooni\.io/api/v1/aggregation", answer(rows))])
    params = router.calls[0].request.url.params
    assert params["axis_x"] == "probe_cc" and params["test_name"] == "web_connectivity"
    assert len(valid(features)) == 1 and "CC BY-NC-SA" in note


# --- INTERMAGNET -------------------------------------------------------------------------------------------------------
async def test_magnetic_observatories_skip_closed_ones_and_open_a_card(feed):
    listing = {"ObservatoryList": [
        {"IagaCode": "ESK", "Name": "Eskdalemuir, UK", "Latitude": 55.314, "Longitude": 356.794, "Elevation": 245},
        {"IagaCode": "AAE", "Name": "Addis Ababa, Ethiopia (closed)", "Latitude": 9.03, "Longitude": 38.77},
    ]}
    (features, _), _ = await run(nc.magnetic_observatories, feed, routes=[("GET", r"imag-data\.bgs\.ac\.uk", answer(listing))])
    props = valid(features)[0].properties
    assert len(features) == 1 and props["title"] == "Eskdalemuir, UK (ESK)" and props["_observation"] == "intermagnet"
    assert features[0].geometry["coordinates"][0] == pytest.approx(-3.206)


IAGA = """ Format                 IAGA-2002                                    |
 IAGA Code              ESK                                          |
DATE       TIME         DOY     ESKX      ESKY      ESKZ      ESKF   |
2026-12-21 00:00:00.000 355     17300.00  -400.00   46000.00  99999.00
2026-12-21 00:01:00.000 355     99999.00  99999.00  46000.00  99999.00
2026-12-21 00:02:00.000 355     17303.00  -401.00   46001.00  99999.00
"""


def test_iaga2002_gives_the_horizontal_field_and_skips_gaps():
    rows = nc.iaga2002(IAGA)
    assert [stamp for stamp, _ in rows] == ["2026-12-21T00:00:00Z", "2026-12-21T00:02:00Z"]
    assert rows[0][1] == pytest.approx(math.hypot(17300, -400), abs=0.1)


async def test_intermagnet_card_reads_two_days(feed):
    result, router = await run(observations.detail, feed, "intermagnet", "ESK", routes=[("GET", r"imag-data\.bgs\.ac\.uk", answer(IAGA))])
    assert len(result["series"][0]["points"]) == 2 and "CC BY-NC" in result["note"]
    params = router.calls[0].request.url.params
    assert params["observatoryIagaCode"] == "ESK" and params["format"] == "iaga2002" and params["dataDuration"] == "2"
    assert observations.DETAIL_PATTERNS["intermagnet"] == r"[A-Z]{3}"


# --- NMDB ------------------------------------------------------------------------------------------------------------------
NEST = """<html><body><pre><code>
#  start_date_time   OULU;   KERG;
2026-12-22 00:00:00;100.0;50.0
2026-12-22 01:00:00;100.0;null
2026-12-22 02:00:00;106.0;50.0
2026-12-22 03:00:00;   ;51.0
</code></pre><br>Total
"""


def test_neutron_table_reads_each_stations_column():
    series = nc.neutron_table(NEST.replace("#  start_date_time   ", ""))
    assert [value for _, value in series["OULU"]] == [100.0, 100.0, 106.0]
    assert series["KERG"][-1] == ("2026-12-22T03:00:00Z", 51.0)


async def test_neutron_monitors_colour_the_change_against_the_day(feed):
    text = NEST.replace("#  start_date_time   ", "")
    (features, note), router = await run(nc.neutron_monitors, feed, routes=[("GET", r"www\.nmdb\.eu/nest/draw_graph\.php", answer(text))])
    oulu = by_title(valid(features, 2))["Oulu, Finland: 106.0 counts/s"].properties
    assert oulu["Change from 24-hour mean (%)"] == pytest.approx(3.92, abs=0.01) and oulu["_tint"] == "#c92a2a"
    url = str(router.calls[0].request.url)
    assert url.count("stations%5B%5D=") == len(nc.NEUTRON_MONITORS) and "output=ascii" in url
    assert "non-commercial" in note


async def test_neutron_monitors_fall_back_to_the_mirror(feed):
    text = NEST.replace("#  start_date_time   ", "")
    (features, _), _ = await run(nc.neutron_monitors, feed, routes=[("GET", r"www\.nmdb\.eu", answer("down", 503)),
                                                                    ("GET", r"previ\.obspm\.fr", answer(text))])
    assert len(features) == 2


# --- InterRidge ------------------------------------------------------------------------------------------------------------
async def test_hydrothermal_vents_ship_with_panopta(feed):
    (features, note), router = await run(nc.hydrothermal_vents, feed)
    assert len(valid(features, 700)) == 721 and not router.calls
    tints = {feature.properties["_tint"] for feature in features}
    assert tints == set(nc.VENT_COLORS.values()) and "non-commercial" in note
    deep = [feature for feature in features if (feature.properties.get("Depth (m)") or 0) > 4000]
    assert deep and all(feature.properties["subtitle"] for feature in deep)


# --- Meteostat ---------------------------------------------------------------------------------------------------------------
def parquet_stations():
    import pyarrow as pa
    import pyarrow.parquet as pq

    table = pa.table({"id": ["10637", "10384", "72503"], "name": ["Frankfurt", "Berlin", "New York"], "country": ["DE", "DE", "US"],
                      "region": ["HE", "BE", "NY"], "latitude": [50.05, 52.47, 40.77], "longitude": [8.6, 13.4, -73.88],
                      "elevation": [111, 49, 3]})
    out = BytesIO()
    pq.write_table(table, out)
    return out.getvalue()


async def test_weather_stations_near_the_map_center(feed):
    (features, note), _ = await run(nc.weather_stations, feed, 50.1, 8.7, routes=[("GET", r"data\.meteostat\.net/stations\.parquet", answer(parquet_stations()))])
    titles = [feature.properties["title"] for feature in valid(features)]
    assert titles[0] == "Frankfurt" and "New York" not in titles and "CC BY 4.0" in note
    assert features[0].properties["_observation"] == "meteostat" and features[0].properties["_observation_id"] == "10637"


async def test_meteostat_card_shows_the_last_three_days(feed):
    now = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    lines = []
    for hours in (100, 30, 2):
        moment = now - timedelta(hours=hours)
        lines.append(f"{moment.year},{moment.month},{moment.day},{moment.hour},{hours / 10},metar,80,12,0,1013")

    def of_year(request):  # one file a year: in the first days of January the three days lie in two of them
        year = request.url.path.split("/")[-2]
        return answer(gzip.compress("\n".join(["year,month,day,hour,temp,temp_source,rhum,wspd,prcp,pres", *(line for line in lines if line.startswith(year))]).encode()))

    result, _ = await run(observations.detail, feed, "meteostat", "10637",
                          routes=[("GET", r"data\.meteostat\.net/hourly/\d{4}/10637\.csv\.gz", of_year)])
    assert [value for _, value in result["series"][0]["points"]] == [3.0, 0.2]
    assert result["rows"][0][1] == 0.2


# --- WHOI whale buoys ----------------------------------------------------------------------------------------------------
async def test_whale_buoys_show_what_each_active_platform_heard(feed):
    recent = (datetime.now(UTC) - timedelta(hours=5)).strftime("%Y-%m-%dT%H:%M:%SZ")
    listing = ("datasetID,title,maxTime\n,,UTC\n"
               f"New_York_Bight_SE_buoy_dmon,\"Autonomous Real-time Marine Mammal Detections, New York Bight SE Buoy\",{recent}\n"
               "Old_buoy_dmon,\"Autonomous Real-time Marine Mammal Detections, Old Buoy\",2019-01-01T00:00:00Z\n"
               "allDatasets,Everything,\n")
    rows = ("time,latitude,longitude,sei,fin,right,humpback,mission_name\nUTC,degrees_north,degrees_east,,,,,\n"
            f"2026-12-21T10:00:00Z,40.3,-73.3,0,1,0,2,nybse2608\n{recent},40.31,-73.31,0,0,1,0,nybse2608\n")
    (features, note, retry), router = await run(nc.whale_buoys, feed, routes=[
        ("GET", r"erddap\.maracoos\.org/erddap/tabledap/allDatasets\.csv", answer(listing)),
        ("GET", r"erddap\.maracoos\.org/erddap/tabledap/New_York_Bight_SE_buoy_dmon\.csv", answer(rows))])
    props = valid(features)[0].properties
    assert len(features) == 1 and props["title"] == "New York Bight SE Buoy" and props["_tint"] == "#e03131"
    assert props["Whales heard (3 days)"] == "North Atlantic right whale, Fin whale" and props["Possibly heard"] == "Humpback whale"
    assert features[0].geometry["coordinates"] == [-73.31, 40.31]
    assert len(router.calls) == 2 and "time%3E=now-3days" in str(router.calls[1].request.url) and "CC0" in note and retry is None


# --- FEWS NET -------------------------------------------------------------------------------------------------------------
async def test_food_security_finds_the_newest_classification(feed):
    square = [[30.0, 0.0], [30.001, 0.0], [31.0, 0.0], [31.0, 1.0], [30.0, 1.0], [30.0, 0.0]]
    found = {"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [square]},
         "properties": {"value": 4, "geographic_unit_name": "Turkana", "country": "Kenya", "projection_start": "2026-10-01",
                        "projection_end": "2027-01-31", "reporting_date": "2026-10-15"}},
        {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [square]}, "properties": {"value": 99}}]}

    def reply(request):
        wanted = request.url.params["collection_date"]
        return answer(found if wanted <= (datetime.now(UTC) - timedelta(days=40)).strftime("%Y-%m-01") else {"type": "FeatureCollection", "features": []})

    (features, note), router = await run(nc.food_security, feed, routes=[("GET", r"fdw\.fews\.net/api/ipcphase\.geojson", reply)])
    props = valid(features)[0].properties
    assert len(features) == 1 and props["title"] == "Turkana: phase 4 (Emergency)" and props["_tint"] == "#c80000"
    assert len(features[0].geometry["coordinates"][0]) == 5  # the near-duplicate vertex is dropped
    assert router.calls[0].request.url.params["scenario"] == "CS" and 2 <= len(router.calls) <= 3
    assert "FEWS NET does not endorse" in note


# --- GraceDB -------------------------------------------------------------------------------------------------------------
def multiorder_fits(rows):
    def header(cards):
        text = "".join(f"{key:<8}= {value:>20}".ljust(80) for key, value in cards) + "END".ljust(80)
        return (text + " " * (-len(text) % 2880)).encode()

    primary = header([("SIMPLE", "T"), ("BITPIX", "8"), ("NAXIS", "0")])
    table = header([("XTENSION", "'BINTABLE'"), ("BITPIX", "8"), ("NAXIS", "2"), ("NAXIS1", "16"), ("NAXIS2", str(len(rows))),
                    ("TFIELDS", "2"), ("TTYPE1", "'UNIQ'"), ("TFORM1", "'K'"), ("TTYPE2", "'PROBDENSITY'"), ("TFORM2", "'D'")])
    body = b"".join(struct.pack(">qd", uniq, density) for uniq, density in rows)
    return primary + table + body + b"\0" * (-len(body) % 2880)


def test_sky_position_from_a_multiorder_map():
    # Order 0 pixel 4 sits on the celestial equator at right ascension 0; order 1 (nside 2) pixel 0, at z = 1/3, is the densest here.
    data = multiorder_fits([(4 + 4, 0.1), (16 + 0, 5.0), (16 + 1, 0.2)])
    ra, dec = nc.most_likely_sky_position(data)
    assert ra == pytest.approx(45.0) and dec == pytest.approx(90 - math.degrees(math.acos(1 / 3)), abs=1e-6)
    ra, dec = nc.most_likely_sky_position(gzip.compress(multiorder_fits([(4 + 4, 1.0)])))
    assert (ra, dec) == (pytest.approx(0.0), pytest.approx(0.0))


def test_gps_time():
    assert nc.gps_time(1_400_000_000) == datetime(2024, 5, 17, 16, 53, 2, tzinfo=UTC)


async def test_gravitational_waves_place_significant_events_under_their_sky_position(feed):
    events = {"superevents": [
        {"superevent_id": "S250101a", "t_0": 1_419_724_818.0, "far": 1e-10, "labels": ["SKYMAP_READY"]},
        {"superevent_id": "S250102b", "t_0": 1_419_811_218.0, "far": 1e-4, "labels": []},  # not significant
        {"superevent_id": "S250103c", "t_0": 1_419_897_618.0, "far": 1e-12, "labels": ["RETRACTED"]},
    ]}
    files = {"bayestar.multiorder.fits": "https://gracedb.ligo.org/api/superevents/S250101a/files/bayestar.multiorder.fits",
             "p_astro.json": "https://gracedb.ligo.org/api/superevents/S250101a/files/p_astro.json"}
    (features, note, retry), router = await run(nc.gravitational_waves, feed, routes=[
        ("GET", r"/superevents/\?", answer(events)),
        ("GET", r"/S250101a/files/\?", answer(files)),
        ("GET", r"/files/bayestar\.multiorder\.fits", answer(multiorder_fits([(4 + 4, 1.0)]))),
        ("GET", r"/files/p_astro\.json", answer({"BBH": 0.97, "Terrestrial": 0.03}))])
    props = valid(features)[0].properties
    assert len(features) == 1 and props["title"] == "S250101a: Two black holes" and props["Probability (%)"] == 97.0
    lon, lat = features[0].geometry["coordinates"]
    expected = nc.overhead(0.0, 0.0, nc.gps_time(1_419_724_818.0))
    assert lon == pytest.approx(expected[0], abs=1e-4) and lat == pytest.approx(0.0, abs=1e-6)
    assert "overhead" in note and router.calls[0].request.url.params["sort"] == "-t_0"


# --- ISS telemetry, ship photos and Overture places ---------------------------------------------------------------
async def test_iss_telemetry_layer_puts_readings_in_the_station_card(feed, monkeypatch):
    from app.models.layers import Feature
    from app.services.feeds import aviation, iss_telemetry

    station = Feature(geometry={"type": "Point", "coordinates": [10.0, 20.0]}, properties={"title": "International Space Station", "NORAD ID": 25544})

    async def iss(_client):
        return [station], ""

    monkeypatch.setattr(aviation, "iss", iss)
    monkeypatch.delenv("ISS_TELEMETRY_ENABLED", raising=False)
    monkeypatch.setattr(iss_telemetry.RELAY, "demand", lambda: None)
    monkeypatch.setattr(iss_telemetry.RELAY, "snapshot", lambda: {"status": "live", "groups": {
        "Solar arrays": [{"label": "Port solar alpha joint", "unit": "°", "value": 358.71234}]}})
    features, note, retry = await iss_telemetry.telemetry_layer(feed)
    props = features[0].properties
    assert props["Port solar alpha joint (°)"] == 358.71 and props["Telemetry status"] == "live" and "personal" in note and retry is None
    assert "Port solar alpha joint (°)" not in station.properties  # the shared ISS feature is not changed

    monkeypatch.setattr(iss_telemetry.RELAY, "snapshot", lambda: {"status": "connecting", "groups": {}})
    *_, retry = await iss_telemetry.telemetry_layer(feed)
    assert retry == 10
    monkeypatch.setenv("ISS_TELEMETRY_ENABLED", "0")
    with pytest.raises(FeedError):
        await iss_telemetry.telemetry_layer(feed)


async def test_ship_photos_credit_each_photo(feed):
    from app.services.feeds import extra

    pages = {"query": {"pages": {"1": {"title": "File:MV Example in Rotterdam.jpg", "coordinates": [{"lat": 51.9, "lon": 4.1}],
                                       "imageinfo": [{"thumburl": "https://upload.wikimedia.org/thumb.jpg",
                                                      "descriptionurl": "https://commons.wikimedia.org/wiki/File:MV_Example.jpg",
                                                      "extmetadata": {"Artist": {"value": "<a href='x'>Jan</a>"},
                                                                      "LicenseShortName": {"value": "CC BY-SA 4.0"}}}]}}}}
    (features, note), router = await run(extra.commons_ships, feed, 51.9, 4.1, routes=[("GET", r"commons\.wikimedia\.org/w/api\.php", answer(pages))])
    props = valid(features)[0].properties
    assert props["title"] == "MV Example in Rotterdam" and props["subtitle"] == "Photo: Jan · CC BY-SA 4.0" and props["Licence"] == "CC BY-SA 4.0"
    search = router.calls[0].request.url.params["gsrsearch"]
    assert "nearcoord:25km,51.9000,4.1000" in search and "ship" in search and "licence" in note


def place_tile():
    from app.services.building_mvt import packed

    values = [packed(10, b"Cafe Uno"), packed(10, b'{"primary": "coffee_shop", "alternate": ["cafe"]}'), b"\x19" + struct.pack("<d", 0.93)]
    feature = packed(18, bytes([0, 0, 1, 1, 2, 2])) + b"\x18\x01" + packed(34, b"\x09\x04\x04")
    nameless = packed(18, bytes([2, 2])) + b"\x18\x01" + packed(34, b"\x09\x06\x06")
    layer = packed(10, b"place") + packed(18, feature) + packed(18, nameless)
    layer += packed(26, b"@name") + packed(26, b"categories") + packed(26, b"confidence") + b"".join(packed(34, value) for value in values)
    return packed(26, layer)


def test_overture_place_rows_read_names_and_categories():
    from app.services import overture

    rows = overture.place_rows(place_tile(), 8000, 5000)
    assert len(rows) == 1
    lat, lon, name, category, confidence = rows[0]
    assert name == "Cafe Uno" and category == "coffee shop" and confidence == pytest.approx(0.93)
    assert -180 <= lon <= 180 and -85 <= lat <= 85


async def test_overture_places_read_nine_tiles_once(feed, monkeypatch):
    from app.services import overture

    calls = []

    class Places:
        async def tile(self, client, z, x, y):
            calls.append((z, x, y))
            return place_tile(), 1

    async def archive(_client):
        raise FeedError("catalog down")

    monkeypatch.setattr(overture, "archive", archive)
    monkeypatch.setitem(overture._places, overture.FALLBACK_RELEASE, Places())
    features, note = await overture.places_near(feed, 52.37, 4.89)
    assert len(calls) == 9 and all(z == 14 for z, _, _ in calls) and len(features) == 9
    assert features[0].properties["Category"] == "coffee shop" and overture.FALLBACK_RELEASE in note
    await overture.places_near(feed, 52.37, 4.89)
    assert len(calls) == 9  # each tile is cached
