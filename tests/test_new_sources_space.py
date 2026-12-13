"""Space events on the globe: fireballs, meteors, ground stations, EPIC, the Moon, DONKI, IceCube, magnetic poles
and GloTEC."""

from datetime import UTC, datetime

import pytest

from feedkit import answer, by_title, run, valid
from app.services.feeds import space_events as space
from app.services.feeds.http import FeedError


def no_orbit_key(features):
    # The satellite renderer claims any layer carrying this property; none of these layers may use it.
    assert all("Altitude (km)" not in feature.properties for feature in features)


async def test_fireballs_apply_hemispheres(feed):
    data = {"fields": ["date", "energy", "impact-e", "lat", "lat-dir", "lon", "lon-dir", "alt", "vel"],
            "data": [["2026-11-01 10:00:00", "12.3", "0.42", "10.5", "S", "20.0", "W", "31.0", "18.2"],
                     ["2026-10-01 10:00:00", "2", "3.1", None, None, None, None, None, None]]}
    (features, _), router = await run(space.fireballs, feed, routes=[("GET", r"ssd-api\.jpl\.nasa\.gov", answer(data))])
    assert len(valid(features)) == 1
    assert features[0].geometry["coordinates"] == [-20.0, -10.5]
    assert features[0].properties["Height of peak (km)"] == 31.0 and features[0].properties["subtitle"] == "0.42 kt"
    assert router.calls[0].request.url.params["req-loc"] == "true"
    no_orbit_key(features)


def test_jpl_rows_refuse_a_non_table():
    with pytest.raises(FeedError):
        space.jpl_rows({"error": "bad"})


GMN_TEXT = """# Unique trajectory ; Beginning ; IAU ; IAU ; Vgeo ; LatBeg ; LonBeg ; HtBeg ; LatEnd ; LonEnd ; HtEnd ; Peak
# identifier ; (UTC Time) ; (No) ; (code) ; (km/s) ; (+N deg) ; (+E deg) ; (km) ; (+N deg) ; (+E deg) ; (km) ; (AbsMag)
20261212-0001 ; 2026-12-12 21:00:01 ; 4 ; GEM ; 34.1 ; 45.1 ; 15.2 ; 98.4 ; 45.0 ; 15.4 ; 82.1 ; -1.2
20261212-0002 ; 2026-12-12 22:00:01 ; -1 ; ... ; 25.0 ; 40.0 ; 10.0 ; 110.0 ; 40.1 ; 10.1 ; 90.0 ; 0.5
20261212-0003 ; broken row
"""


def test_gmn_trajectories_are_3d_lines_in_metres():
    features = valid(space.gmn_trajectories(GMN_TEXT), 2)
    gem, sporadic = features
    assert gem.properties["title"] == "Meteor GEM" and gem.properties["Speed (km/s)"] == 34.1
    assert gem.geometry["coordinates"] == [[15.2, 45.1, 98400], [15.4, 45.0, 82100]]
    assert sporadic.properties["title"] == "Sporadic meteor"
    assert len(space.gmn_trajectories(GMN_TEXT, limit=1)) == 1
    no_orbit_key(features)


def test_gmn_needs_a_header():
    with pytest.raises(FeedError):
        space.gmn_trajectories("1;2;3\n")


async def test_meteors_read_the_daily_file(feed):
    (features, note), _ = await run(space.meteors, feed, routes=[("GET", r"globalmeteornetwork\.org", answer(GMN_TEXT))])
    assert len(features) == 2 and "true height" in note


async def test_satnogs_hides_offline_stations(feed):
    data = [{"id": 7, "name": "Athens", "lat": 37.9, "lng": 23.7, "status": "Online", "antenna": [{"band": "UHF"}, {"band": "VHF"}]},
            {"id": 8, "name": "Gone", "lat": 1, "lng": 1, "status": "Offline"},
            {"id": None, "name": "Testing", "lat": 2, "lng": 2, "status": "Testing"}]
    (features, _), _ = await run(space.satnogs_stations, feed, routes=[("GET", r"network\.satnogs\.org", answer(data))])
    titles = by_title(valid(features, 2))
    assert set(titles) == {"Athens", "Testing"}
    assert titles["Athens"].properties["Bands"] == "UHF, VHF"
    assert titles["Athens"].properties["url"] == "https://network.satnogs.org/stations/7/"


async def test_earth_photos_build_archive_links_and_skip_odd_names(feed):
    data = [{"image": "epic_1b_20261212003633", "date": "2026-12-12 00:31:45", "caption": "x",
             "centroid_coordinates": {"lat": 5.1, "lon": 170.2}},
            {"image": "../../etc", "date": "2026-12-12 01:00:00", "centroid_coordinates": {"lat": 1, "lon": 1}}]
    (features, _), _ = await run(space.earth_photos, feed, routes=[("GET", r"epic\.gsfc\.nasa\.gov/api/natural", answer(data))])
    props = valid(features)[0].properties
    assert len(features) == 1
    assert props["photo"] == "https://epic.gsfc.nasa.gov/archive/natural/2026/12/12/thumbs/epic_1b_20261212003633.jpg"
    assert props["url"].endswith("/png/epic_1b_20261212003633.png")


async def test_moon_converts_hours_to_degrees(feed):
    data = {"j2000_ra": 6.0, "j2000_dec": 20.0, "phase": 51.4, "age": 7.2, "distance": 384400,
            "image": {"url": "https://svs.gsfc.nasa.gov/vis/a000000/a005400/frames/730x730_1x1_30p/moon.0001.jpg"}}
    (features, _), router = await run(space.moon, feed, routes=[("GET", r"svs\.gsfc\.nasa\.gov/api/dialamoon/", answer(data))])
    props = valid(features)[0].properties
    assert features[0].geometry["coordinates"][1] == 20.0 and props["subtitle"] == "51% lit"
    assert props["photo"].startswith("https://svs.gsfc.nasa.gov/")
    assert router.calls[0].request.url.path.endswith(":00")


async def test_moon_needs_a_position(feed):
    with pytest.raises(FeedError):
        await run(space.moon, feed, routes=[("GET", r"dialamoon", answer({"phase": 3}))])


async def test_solar_storms_place_each_event_under_the_sun(feed):
    flares = [{"classType": "X1.2", "peakTime": "2026-12-01T12:00Z", "sourceLocation": "N10W20", "activeRegionNum": 14000,
               "link": "https://kauai.ccmc.gsfc.nasa.gov/DONKI/view/FLR/1/"}]
    cmes = [{"startTime": "2026-12-02T00:00Z", "cmeAnalyses": [{"speed": 900, "isMostAccurate": True, "type": "C"}]}]
    storms = [{"startTime": "2026-12-03T06:00Z", "allKpIndex": [{"kpIndex": 6.33}, {"kpIndex": 7}]}]

    def reply(request):
        return answer({"FLR": flares, "CME": cmes, "GST": storms}[request.url.path.rsplit("/", 1)[-1]])

    (features, _), router = await run(space.solar_storms, feed, routes=[("GET", r"ccmc\.gsfc\.nasa\.gov/DONKI/WS/get/", reply)])
    titles = by_title(valid(features, 3))
    flare = titles["X1.2 flare"]
    lon, lat = flare.geometry["coordinates"]
    assert abs(lon) < 3 and -23 < lat < -21  # the Sun at noon UT on 1 December
    assert flare.properties["_tint"] == space.FLARE_COLORS["X"]
    assert titles["Geomagnetic storm"].properties["Highest Kp"] == 7
    assert titles["Coronal mass ejection"].properties["Speed (km/s)"] == 900
    assert all(call.request.url.host == "ccmc.gsfc.nasa.gov" for call in router.calls)


async def test_donki_falls_back_to_the_mirror(feed):
    def reply(request):
        if request.url.host == "ccmc.gsfc.nasa.gov":
            return answer("<html>moved</html>", 503)
        return answer([])

    (features, _), router = await run(space.solar_storms, feed, routes=[("GET", r"ccmc\.gsfc\.nasa\.gov", reply)])
    assert features == [] and {call.request.url.host for call in router.calls} == {"ccmc.gsfc.nasa.gov", "kauai.ccmc.gsfc.nasa.gov"}


async def test_donki_down_everywhere_is_a_readable_error(feed):
    with pytest.raises(FeedError):
        await run(space.solar_storms, feed, routes=[("GET", r"ccmc", answer("<html>", 502))])


AMON = """<table><tr><th>EVENT</th><th>REV</th><th>Date</th><th>Time</th><th>Type</th><th>RA</th><th>Dec</th><th>Err90</th><th>x</th><th>Energy</th><th>Signal</th></tr>
<tr><td>139000_12345</td><td>0</td><td>26/12/10</td><td>05:06:07.89</td><td>Gold</td><td>100.0</td><td>-10.0</td><td>60</td><td>x</td><td>200</td><td>0.6</td></tr>
<tr><td>139000_12345</td><td>1</td><td>26/12/10</td><td>05:06:07.89</td><td>Gold</td><td>101.5</td><td>-11.0</td><td>40</td><td>x</td><td>210</td><td>0.61</td></tr>
<tr><td>139001_1</td><td>0</td><td>26/12/11</td><td>01:00:00</td><td>Bronze</td><td>&nbsp;</td><td>5</td><td>1</td></tr>
</table>"""


def test_icecube_keeps_the_latest_revision():
    features = valid(space.icecube_alerts(AMON))
    assert len(features) == 1
    props = features[0].properties
    assert props["Revision"] == 1 and props["Right ascension (°)"] == 101.5 and props["Arrived (UTC)"] == "2026-12-10T05:06:07Z"
    assert props["Energy (TeV)"] == 210 and props["title"] == "IceCube Gold neutrino"
    assert features[0].geometry["coordinates"][1] == -11.0


@pytest.mark.parametrize("date, clock, expected", [
    ("26/12/10", "05:06:07.89", "2026-12-10T05:06:07Z"), ("2026/12/10", "05:06:07", "2026-12-10T05:06:07Z"), ("bad", "1", None)])
def test_amon_time(date, clock, expected):
    moment = space.amon_time(date, clock)
    assert (moment and moment.isoformat().replace("+00:00", "Z")) == expected


async def test_neutrinos_need_the_table(feed):
    (features, _), _ = await run(space.neutrinos, feed, routes=[("GET", r"gcn\.gsfc\.nasa\.gov", answer(AMON))])
    assert len(features) == 1
    with pytest.raises(FeedError):
        await run(space.neutrinos, feed, routes=[("GET", r"gcn\.gsfc\.nasa\.gov", answer("<p>moved</p>"))])


def test_pole_track_sorts_and_wraps():
    track = space.pole_track("# lon lat year\n200.0 86.0 2026.0\n-170.0 85.0 2025.0\nbad line\n")
    assert track == [(2025.0, -170.0, 85.0), (2026.0, -160.0, 86.0)]


def test_split_dateline_breaks_at_180():
    parts = space._split_dateline([(178, 80), (179, 80), (-179, 80), (-178, 80), (-177, 80)])
    assert len(parts) == 2 and parts[0][-1][0] == 179 and parts[1][0][0] == -179


async def test_magnetic_poles_survive_one_missing_file(feed):
    def reply(request):
        return answer("-140.0 86.0 2025.0\n-145 86.2 2026.0\n-150 86.4 2027.0\n") if "NP" in request.url.path else answer("x", 404)

    (features, _), _ = await run(space.magnetic_poles, feed, routes=[("GET", r"ncei\.noaa\.gov", reply)])
    titles = by_title(valid(features, 2))
    assert set(titles) == {"North magnetic pole path", "North magnetic pole"}
    with pytest.raises(FeedError):
        await run(space.magnetic_poles, feed, routes=[("GET", r"ncei\.noaa\.gov", answer("x", 404))])


async def test_ionosphere_follows_only_swpc_files(feed):
    grid = {"features": [{"geometry": {"type": "Point", "coordinates": [lon, 0]}, "properties": {"tec": 40 + lon}} for lon in range(8)]}
    index = [{"url": "/products/glotec/geojson_2d_urt/glotec_20261213T0000.geojson"}]
    (features, _), _ = await run(space.ionosphere, feed, routes=[
        ("GET", r"services\.swpc\.noaa\.gov/products/glotec/geojson_2d_urt\.json", answer(index)),
        ("GET", r"services\.swpc\.noaa\.gov/products/glotec/geojson_2d_urt/", answer(grid))])
    assert len(valid(features)) == 2  # every fourth cell
    with pytest.raises(FeedError, match="outside"):
        await run(space.ionosphere, feed, routes=[("GET", r"swpc", answer([{"url": "https://elsewhere.example/x.json"}]))])


def test_fixed_moment_sanity():
    # The sky helpers agree with each other: the Sun at the March equinox sits on the equator.
    lon, lat = space.subsolar(datetime(2026, 3, 20, 14, 46, tzinfo=UTC))
    assert abs(lat) < 0.1
