"""Hazard feeds, keyed extras and the 'more' feeds, each fed a realistic upstream answer: they must return
well-formed features with the fields the info cards show, skip bad rows, and page or fan out correctly."""

import asyncio
import json
from datetime import UTC, datetime, timedelta

import pytest

from app.services.feeds import hazards, live, more, optional
from app.services.feeds.http import FeedError
from feedkit import answer, by_title, run, valid

NOW = datetime.now(UTC)
STAMP = NOW.strftime("%Y-%m-%dT%H:%M:%SZ")


# --- Hazards ------------------------------------------------------------------------------------------
async def test_earthquakes(feed):
    usgs = {"features": [{"geometry": {"type": "Point", "coordinates": [142.1, 38.3, 24.5]},
                          "properties": {"time": 1796900000000, "mag": 5.8, "place": "80 km E of Sendai", "url": "https://earthquake.usgs.gov/x"}}]}
    (features, note), _ = await run(hazards.earthquakes, feed, routes=[("GET", r"earthquake\.usgs\.gov", answer(usgs))])
    [quake] = valid(features)
    assert quake.properties["Magnitude"] == 5.8 and quake.properties["Depth (km)"] == 24.5
    assert quake.properties["subtitle"].startswith("M 5.8 · 2026-") and "2.5" in note


async def test_natural_events_keep_shapes_and_drop_bad_geometry(feed):
    eonet = {"features": [
        {"geometry": {"type": "Point", "coordinates": [-120, 37]}, "properties": {"title": "Wildfire A", "date": STAMP, "link": "https://eonet.gsfc.nasa.gov/a"}},
        {"geometry": {"type": "Polygon", "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 0]]]}, "properties": {"title": "Ice B"}},
        {"geometry": None, "properties": {"title": "No place"}}]}
    (features, _), router = await run(hazards.natural_events, feed, routes=[("GET", r"eonet\.gsfc\.nasa\.gov", answer(eonet))])
    assert set(by_title(valid(features, 2))) == {"Wildfire A", "Ice B"}
    assert "status=open" in str(router.calls[0].request.url)


def arcgis_page(count, more_pages=False, **attrs):
    row = {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[-120, 37], [-119, 37], [-119, 38], [-120, 37]]]},
           "properties": attrs}
    return {"type": "FeatureCollection", "features": [row] * count, **({"exceededTransferLimit": True} if more_pages else {})}


async def test_fires_and_paging(feed):
    pages = [arcgis_page(1000, True, poly_IncidentName="Big Fire", attr_POOState="US-CA", attr_IncidentSize=5000, attr_PercentContained=40),
             arcgis_page(3, poly_IncidentName="Big Fire")]
    (features, note), router = await run(hazards.fires, feed, routes=[("GET", r"arcgis\.com", lambda request: answer(pages.pop(0)))])
    features = valid(features, 1003)
    assert features[0].properties["Contained (%)"] == 40 and "inciweb" in features[0].properties["url"]
    assert len(router.calls) == 2 and "limited" not in note


async def test_arcgis_stops_at_five_thousand_and_says_so(feed):
    (rows, note), router = await run(hazards.arcgis, feed, "https://services.arcgis.com/q", "1=1", "*",
                                     routes=[("GET", r"services\.arcgis\.com", answer(arcgis_page(1000, True)))])
    assert len(rows) == 5000 and len(router.calls) == 5 and "first 5,000" in note
    with pytest.raises(FeedError, match="GeoJSON"):
        await run(hazards.arcgis, feed, "https://services.arcgis.com/q", "1=1", "*",
                  routes=[("GET", r"services\.arcgis\.com", answer({"error": {"code": 400}}))])


async def test_airspace(feed):
    page = arcgis_page(2, NAME="R-2508", TYPE_CODE="R", UPPER_VAL=60000, UPPER_UOM="MSL", LOWER_VAL=0, LOWER_UOM=None, TIMESOFUSE="Continuous")
    page["features"][1] = {**page["features"][1], "properties": {**page["features"][1]["properties"], "NAME": "P-56", "TYPE_CODE": "P"}}
    (features, _), _ = await run(hazards.airspace, feed, routes=[("GET", r"arcgis\.com", answer(page))])
    titles = by_title(valid(features, 2))
    assert titles["R-2508"].properties["subtitle"] == "Restricted" and titles["P-56"].properties["subtitle"] == "Prohibited"
    assert titles["R-2508"].properties["Ceiling"] == "60000 MSL" and titles["R-2508"].properties["Floor"] == "0 "


async def test_cyclones(feed):
    nhc = {"activeStorms": [{"name": "Rafael", "classification": "HU", "latitudeNumeric": 24.1, "longitudeNumeric": -86.0,
                             "intensity": "85", "pressure": "975", "publicAdvisory": {"url": "https://www.nhc.noaa.gov/a"}},
                            {"name": "Lost", "latitudeNumeric": None, "longitudeNumeric": None}]}
    (features, _), _ = await run(hazards.cyclones, feed, routes=[("GET", r"nhc\.noaa\.gov", answer(nhc))])
    [storm] = valid(features)
    assert storm.properties["Max wind (kt)"] == "85" and storm.properties["url"] == "https://www.nhc.noaa.gov/a"


# --- Keyed extras -------------------------------------------------------------------------------------
async def test_mapillary(feed):
    data = {"data": [{"id": "123", "thumb_256_url": "https://images.mapillary.com/t.jpg", "computed_geometry": {"coordinates": [13.4, 52.5]},
                      "captured_at": 1700000000000, "compass_angle": 91.5},
                     {"id": "124", "geometry": {"coordinates": [13.41, 52.51]}}]}
    (features, _), router = await run(optional.mapillary_images, feed, 52.5, 13.4, routes=[("GET", r"graph\.mapillary\.com", answer(data))])
    first = valid(features, 2)[0]
    assert first.properties["photo"].startswith("https://") and first.properties["Heading (°)"] == 91.5
    assert first.properties["Captured"] == datetime.fromtimestamp(1700000000).date().isoformat()
    assert "bbox=13.38" in str(router.calls[0].request.url)


async def test_openaq(feed):
    data = {"results": [{"id": 7, "name": "Station 7", "coordinates": {"latitude": 51.5, "longitude": -0.1},
                         "sensors": [{"parameter": {"displayName": "PM2.5"}}, {"parameter": {"displayName": "NO₂"}}, {"parameter": {}}],
                         "datetimeLast": {"utc": STAMP}, "provider": {"name": "DEFRA"}, "owner": {"name": "UK"}}]}
    (features, _), router = await run(optional.openaq_stations, feed, 51.5, -0.1, routes=[("GET", r"api\.openaq\.org", answer(data))])
    [station] = valid(features)
    assert station.properties["Measures"] == "NO₂, PM2.5" and station.properties["subtitle"] == "DEFRA"
    assert "X-API-Key" in router.calls[0].request.headers


# --- more.py ------------------------------------------------------------------------------------------
async def test_finland_road_sensors(feed):
    stations = {"features": [
        {"id": 1, "geometry": {"coordinates": [24.9, 60.2]}, "properties": {"id": 1, "name": "Helsinki ring"}},
        {"id": 2, "geometry": {"coordinates": [25.0, 61.0]}, "properties": {"id": 2, "name": "No readings"}},
        {"id": 3, "geometry": {"coordinates": []}, "properties": {"id": 3}}]}
    readings = {"stations": [{"id": 1, "sensorValues": [{"name": "KESKINOPEUS_5MIN_LIUKUVA_SUUNTA1", "value": 30},
                                                        {"name": "KESKINOPEUS_5MIN_LIUKUVA_SUUNTA2", "value": 90},
                                                        {"name": "OHITUKSET_5MIN_LIUKUVA_SUUNTA1", "value": 1200}]},
                             {"id": 3, "sensorValues": [{"name": "KESKINOPEUS_5MIN_LIUKUVA_SUUNTA1", "value": 50}]}]}
    (features, _), _ = await run(more.finland_tms, feed, routes=[
        ("GET", r"stations/data$", answer(readings)), ("GET", r"tms/v1/stations$", answer(stations))])
    [station] = valid(features)
    assert station.properties["subtitle"] == "Road sensor · 60 km/h" and station.properties["_color"] == "#ffd166"
    assert station.properties["Vehicles/h direction 1"] == 1200


def test_speed_colours():
    assert [more._speed_color(v) for v in (20, 50, 100)] == ["#ff5a5a", "#ffd166", "#5ee08a"]


async def test_tfl_disruptions(feed):
    rows = [{"point": "[-0.12,51.5]", "severity": "Serious", "location": "A40 Westway", "category": "Works", "currentUpdate": "Lane closed"},
            {"point": "not json", "location": "Broken"}, {"point": None}]
    (features, _), _ = await run(more.tfl_disruptions, feed, routes=[("GET", r"api\.tfl\.gov\.uk", answer(rows))])
    [item] = valid(features)
    assert item.properties["_color"] == "#ff4d4d" and item.properties["Details"] == "Lane closed"


def test_gbfs_feed_lists_v2_and_v3():
    v3 = {"data": {"feeds": [{"name": "vehicle_status", "url": "https://x.org/vs.json"}, {"name": "bad", "url": "http://insecure"}]}}
    v2 = {"data": {"en": {"feeds": [{"name": "free_bike_status", "url": "https://x.org/fbs.json"}]}}}
    assert more._gbfs_feeds(v3) == {"vehicle_status": "https://x.org/vs.json"}
    assert more._gbfs_feeds(v2) == {"free_bike_status": "https://x.org/fbs.json"}


@pytest.fixture
def gbfs_state(tmp_path, monkeypatch):
    monkeypatch.setattr(more, "GBFS_INDEX", tmp_path / "gbfs-index.json")
    monkeypatch.setattr(more, "CACHE", tmp_path)
    monkeypatch.setattr(more, "_gbfs", {"systems": None, "task": None, "done": 0, "total": 0})
    return tmp_path


async def test_gbfs_index_build(feed, gbfs_state):
    csv_text = ("Country Code,Name,Location,System ID,URL,Auto-Discovery URL,Authentication Info URL\n"
                "FR,Velo,Paris,velo,https://v.fr,https://v.fr/gbfs.json,\n"
                "DE,Locked,Berlin,locked,https://l.de,https://l.de/gbfs.json,https://l.de/auth\n"
                "US,Broken,Nowhere,broken,https://b.us,https://b.us/gbfs.json,\n")
    discovery = {"data": {"feeds": [{"name": "vehicle_status", "url": "https://v.fr/vs.json"}]}}
    vehicles = {"data": {"vehicles": [{"lon": 2.35, "lat": 48.85}, {"lon": 2.36, "lat": 48.86}, {"lon": 0, "lat": 0}]}}
    _, router = await run(more._gbfs_build, feed, routes=[
        ("GET", r"systems\.csv$", answer(csv_text)), ("GET", r"v\.fr/gbfs\.json$", answer(discovery)),
        ("GET", r"v\.fr/vs\.json$", answer(vehicles)), ("GET", r"b\.us/gbfs\.json$", answer("<html>", 500))])
    [system] = more._gbfs["systems"]
    assert system["id"] == "velo" and (system["lon"], system["lat"]) == (2.36, 48.86)
    assert more._gbfs["total"] == 2 and more._gbfs["done"] == 2
    assert json.loads((gbfs_state / "gbfs-index.json").read_text())["systems"][0]["id"] == "velo"


async def test_gbfs_vehicles_near_the_map(feed, gbfs_state):
    more._gbfs["systems"] = [
        {"id": "velo", "name": "Velo", "location": "Paris", "lat": 48.86, "lon": 2.35,
         "feeds": {"vehicle_status": "https://v.fr/vs.json", "vehicle_types": "https://v.fr/types.json"}},
        {"id": "far", "name": "Far", "location": "Tokyo", "lat": 35.6, "lon": 139.7, "feeds": {"free_bike_status": "https://f.jp/b.json"}}]
    types = {"data": {"vehicle_types": [{"vehicle_type_id": "s", "propulsion_type": "electric", "form_factor": "scooter"}]}}
    vehicles = {"data": {"vehicles": [{"lon": 2.35, "lat": 48.86, "vehicle_type_id": "s", "current_range_meters": 12500},
                                      {"lon": 2.36, "lat": 48.86, "is_disabled": True}, {"lon": 2.37, "lat": 48.87, "is_reserved": True}]}}
    (features, note), _ = await run(more.gbfs_vehicles, feed, 48.85, 2.35, routes=[
        ("GET", r"types\.json$", answer(types)), ("GET", r"vs\.json$", answer(vehicles))])
    [scooter] = valid(features)
    assert scooter.properties["Type"] == "electric scooter" and scooter.properties["Range (km)"] == 12.5
    assert "Velo" in note and "Far" not in note
    (features, note), _ = await run(more.gbfs_vehicles, feed, -33.9, 151.2)
    assert features == [] and "No free-floating" in note


async def test_gbfs_first_run_reports_progress(feed, gbfs_state, monkeypatch):
    started = []
    monkeypatch.setattr(more, "_gbfs_build", lambda client: started.append(client) or asyncio.sleep(0))
    features, note = await more.gbfs_vehicles(feed, 0, 0)
    await asyncio.sleep(0)
    assert features == [] and "first run only" in note and started


async def test_gps_traces(feed):
    gpx = """<?xml version="1.0"?><gpx xmlns="http://www.topografix.com/GPX/1/0">
      <trk><name>Morning ride</name><url>/user/a/traces/1</url><trkseg>
        <trkpt lat="51.50" lon="-0.10"><time>2026-01-01T08:00:00Z</time></trkpt><trkpt lat="51.51" lon="-0.11"/></trkseg></trk>
      <trk><trkseg><trkpt lat="51.52" lon="-0.12"/><trkpt lat="51.53" lon="-0.13"/></trkseg></trk></gpx>"""
    (features, _), _ = await run(more.gps_traces, feed, 51.5, -0.1, routes=[("GET", r"api\.openstreetmap\.org", answer(gpx))])
    features = valid(features, 3)
    line = features[0]
    assert line.geometry["type"] == "LineString" and line.properties["url"] == "https://www.openstreetmap.org/user/a/traces/1"
    assert line.properties["Recorded"] == "2026-01-01T08:00:00Z"
    assert [f.properties["title"] for f in features[1:]] == ["Anonymous GPS point"] * 2


def cap_feed(*entries):
    body = "".join(f"""<entry><cap:event>{event}</cap:event><cap:severity>{severity}</cap:severity>
        <cap:areaDesc>{area}</cap:areaDesc><cap:expires>{expires}</cap:expires></entry>""" for event, severity, area, expires in entries)
    return f"""<feed xmlns="http://www.w3.org/2005/Atom" xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">{body}</feed>"""


async def test_meteoalarm(feed):
    later = (NOW + timedelta(hours=6)).isoformat()
    earlier = (NOW - timedelta(hours=6)).isoformat()

    def by_country(request):
        if request.url.path.endswith("-germany"):
            return answer(cap_feed(("Storm", "Severe", "Bavaria", later), ("Storm", "Severe", "Saxony", later),
                                   ("Rain", "Moderate", "Berlin", "not a date"), ("Fog", "Minor", "Hamburg", later),
                                   ("Snow", "Extreme", "Alps", earlier)))
        if request.url.path.endswith("-france"):
            return answer("<html>down</html>")
        return answer(cap_feed())

    (features, _), router = await run(more.meteoalarm, feed, routes=[("GET", r"feeds\.meteoalarm\.org", by_country)])
    [germany] = valid(features)
    assert germany.geometry["type"] in ("Polygon", "MultiPolygon")
    assert germany.properties["Highest level"] == "Severe" and germany.properties["_color"] == more.ALERT_COLORS[3]
    assert germany.properties["Warnings"] == "Rain (1 area); Storm (2 areas)"
    assert len(router.calls) == len(more.METEOALARM)


async def test_canada_alerts_deduplicate(feed):
    polygon = {"type": "Polygon", "coordinates": [[[-79, 43], [-78, 43], [-78, 44], [-79, 43]]]}
    item = {"geometry": polygon, "properties": {"alert_name_en": "snowfall warning", "feature_name_en": "Toronto", "alert_type": "warning"}}
    data = {"features": [item, item, {"geometry": None, "properties": {"alert_name_en": "x", "feature_name_en": "y"}}]}
    (features, _), _ = await run(more.canada_alerts, feed, routes=[("GET", r"api\.weather\.gc\.ca", answer(data))])
    [alert] = valid(features)
    assert alert.properties["title"] == "Snowfall Warning" and alert.properties["_color"] == "#ff4d4d"


async def test_uk_floods(feed):
    floods = {"items": [
        {"description": "River Thames at Oxford", "severityLevel": 2, "eaAreaName": "Thames", "floodArea": {"notation": "061FWF", "county": "Oxfordshire", "riverOrSea": "Thames"}},
        {"description": "Old", "severityLevel": 4, "floodArea": {"notation": "X"}},
        {"description": "Unknown place", "severityLevel": 3, "floodAreaID": "BAD"}]}
    (features, _), _ = await run(more.uk_floods, feed, routes=[
        ("GET", r"/floods$", answer(floods)),
        ("GET", r"floodAreas/061FWF$", answer({"items": {"long": -1.25, "lat": 51.75}})),
        ("GET", r"floodAreas/BAD$", answer("<html>", 500))])
    [flood] = valid(features)
    assert flood.properties["Level"] == "Flood warning" and flood.properties["County"] == "Oxfordshire"


async def test_tides(feed):
    stations = {"stations": [{"id": "8518750", "name": "The Battery", "lat": 40.70, "lng": -74.01, "state": "NY"},
                             {"id": "9414290", "name": "San Francisco", "lat": 37.8, "lng": -122.47}]}
    (features, _), router = await run(more.tides, feed, 40.7, -74.0, routes=[
        ("GET", r"stations\.json", answer(stations)),
        ("GET", r"datagetter", answer({"data": [{"t": "2026-12-10 12:00", "v": "1.234"}]}))])
    [battery] = valid(features)
    assert battery.properties["subtitle"] == "Water level · 1.23 m" and len(router.calls) == 2
    (features, note), _ = await run(more.tides, feed, -33.9, 151.2)  # stations are cached; none near Sydney
    assert features == [] and "500 km" in note


async def test_emsc_quakes(feed):
    data = {"features": [{"geometry": {"coordinates": [23.5, 38.0, -10]}, "properties": {"mag": 4.6, "flynn_region": "GREECE", "time": STAMP,
                                                                                    "unid": "abc", "depth": 10, "magtype": "mb"}},
                         {"geometry": {"coordinates": []}, "properties": {}}]}
    (features, _), _ = await run(more.emsc_quakes, feed, routes=[("GET", r"seismicportal\.eu", answer(data))])
    [quake] = valid(features)
    assert quake.properties["title"] == "M4.6 · Greece" and quake.properties["_color"] == "#ffc53d"
    assert [more._quake_color(m) for m in (6.1, 5, 4, 3, 1)] == ["#ff3b6b", "#ff7a3d", "#ffc53d", "#ffe9a8", "#a8d8ff"]


async def test_uk_carbon(feed):
    data = {"data": [{"from": "a", "to": "b", "regions": [
        {"regionid": 13, "shortname": "London", "intensity": {"forecast": 120, "index": "moderate"},
         "generationmix": [{"fuel": "gas", "perc": 40.2}, {"fuel": "wind", "perc": 30}, {"fuel": "coal", "perc": 0}]},
        {"regionid": 99, "shortname": "Unknown"}]}]}
    (features, _), _ = await run(more.uk_carbon, feed, routes=[("GET", r"carbonintensity", answer(data))])
    [london] = valid(features)
    assert london.properties["Generation mix"] == "gas 40%, wind 30%" and london.properties["_color"] == "#ffd43b"


@pytest.mark.parametrize(("capacity", "colour"), [(80000, "#51cf66"), (74000, "#ffc53d"), (71000, "#ff4d4d")])
async def test_ercot(feed, capacity, colour):
    data = {"data": [{"demand": 69000, "capacity": capacity, "timestamp": "t1"}, {"forecast": True, "demand": 1}]}
    (features, _), _ = await run(more.ercot, feed, routes=[("GET", r"ercot\.com", answer(data))])
    [grid] = valid(features)
    assert grid.properties["_color"] == colour and grid.properties["Spare (MW)"] == capacity - 69000
    (features, note), _ = await run(more.ercot, feed, routes=[("GET", r"ercot\.com", answer({"data": []}))])
    assert features == [] and "no current" in note


async def test_eia_demand(feed, monkeypatch):
    rows = [{"respondent": "CISO", "respondent-name": "California ISO", "value": "25000", "period": "2026-12-10T10"},
            {"respondent": "CISO", "value": "1", "period": "older"}, {"respondent": "NOPE", "value": "5"}]
    monkeypatch.setattr(more, "EIA_KEY", "")
    (features, note), router = await run(more.eia_demand, feed, routes=[("GET", r"api\.eia\.gov", answer({"response": {"data": rows}}))])
    [ciso] = valid(features)
    assert ciso.properties["Demand (MWh)"] == 25000 and "DEMO_KEY" in note
    assert "api_key=DEMO_KEY" in str(router.calls[0].request.url)


async def test_ripe_atlas_pages(feed):
    def page(request):
        number = int(request.url.params.get("page", 1))
        return answer({"count": 600, "results": [{"id": number * 1000 + i, "geometry": {"coordinates": [10.0, 50.0]},
                                                  "country_code": "DE", "asn_v4": 3320} for i in range(2)] + [{"id": 9, "geometry": None}]})

    (features, _), router = await run(more.ripe_atlas, feed, routes=[("GET", r"atlas\.ripe\.net", page)])
    assert len(valid(features, 4)) == 4 and len(router.calls) == 2


async def test_airports(feed):
    csv_text = ("ident,type,name,latitude_deg,longitude_deg,elevation_ft,iso_country,municipality,scheduled_service,iata_code,home_link,wikipedia_link\n"
                "EGLL,large_airport,Heathrow,51.47,-0.46,83,GB,London,yes,LHR,http://insecure.example,https://en.wikipedia.org/wiki/Heathrow\n"
                "EGKB,medium_airport,Biggin Hill,51.33,0.03,598,GB,London,no,BQH,,\n"
                "X1,heliport,Pad,51,0,,GB,,no,,,\n")
    (features, _), _ = await run(more.airports, feed, routes=[("GET", r"ourairports-data", answer(csv_text))])
    titles = by_title(valid(features, 2))
    assert set(titles) == {"Heathrow", "Biggin Hill"}
    assert titles["Heathrow"].properties["url"].startswith("https://en.wikipedia.org/")  # http link refused
    assert titles["Biggin Hill"].properties["url"] == "https://ourairports.com/airports/EGKB/"
    assert titles["Heathrow"].properties["Scheduled service"] is True


async def test_uk_crime(feed):
    rows = [{"category": "anti-social-behaviour", "month": "2026-10", "location": {"latitude": "51.5", "longitude": "-0.1", "street": {"name": "On or near High St"}},
             "outcome_status": None}]
    (features, note), _ = await run(more.uk_crime, feed, 51.5, -0.1, routes=[("GET", r"data\.police\.uk", answer(rows))])
    [crime] = valid(features)
    assert crime.properties["title"] == "Anti social behaviour" and "2026-10" in note
    features, note = await more.uk_crime(feed, 48.85, 2.35)
    assert features == [] and "England" in note


async def test_france_fuel_thirds(feed):
    rows = [{"adresse": f"Station {i}", "ville": "Lyon", "geom": {"lon": 4.8, "lat": 45.7}, "gazole_prix": 1.5 + i / 100} for i in range(6)]
    rows.append({"adresse": "No price", "geom": {"lon": 4.8, "lat": 45.7}})
    (features, note), _ = await run(more.france_fuel, feed, routes=[("GET", r"data\.economie\.gouv\.fr", answer(rows))])
    colours = [f.properties["_color"] for f in valid(features, 7)]
    assert colours[0] == "#51cf66" and colours[5] == "#ff7a3d" and colours[6] == "#8aa0ad"
    assert "1.520" in note


async def test_purpleair_handles_sensors_without_a_reading(feed):
    data = {"fields": ["sensor_index", "name", "latitude", "longitude", "pm2.5_10minute"],
            "data": [[1, "Garden", 37.8, -122.3, 12.5], [2, "Offline", 37.81, -122.31, None]]}
    (features, _), _ = await run(more.purpleair, feed, 37.8, -122.3, routes=[("GET", r"api\.purpleair\.com", answer(data))])
    titles = by_title(valid(features, 2))
    assert titles["Garden"].properties["_color"] == "#ffd43b"
    assert titles["Offline"].properties["subtitle"] == "PurpleAir sensor"


def test_pm25_colour_bands():
    assert [live._pm25_color(v) for v in (5, 20, 50, 100, 200, 300, None)] == ["#51cf66", "#ffd43b", "#ff9f43", "#ff4d4d", "#b05cff", "#8b1e3f", "#8aa0ad"]


async def test_ebird_charge_points_cell_towers(feed):
    birds = [{"lng": -0.1, "lat": 51.5, "comName": "Robin", "howMany": 2, "subId": "S1", "locName": "Park"}]
    (features, _), _ = await run(more.ebird, feed, 51.5, -0.1, routes=[("GET", r"api\.ebird\.org", answer(birds))])
    assert valid(features)[0].properties["url"] == "https://ebird.org/checklist/S1"
    chargers = [{"ID": 5, "NumberOfPoints": 4, "AddressInfo": {"Title": "Car park", "Latitude": 51.5, "Longitude": -0.1, "Town": "London"},
                 "Connections": [{"PowerKW": 7}, {"PowerKW": 150}, {"PowerKW": None}]},
                {"ID": 6, "AddressInfo": {"Title": "Slow", "Latitude": 51.5, "Longitude": -0.1}, "Connections": []}]
    (features, _), _ = await run(more.charge_points, feed, 51.5, -0.1, routes=[("GET", r"openchargemap", answer(chargers))])
    titles = by_title(valid(features, 2))
    assert titles["Car park"].properties["Max power (kW)"] == 150 and titles["Car park"].properties["_color"] == "#5ee08a"
    assert titles["Slow"].properties["subtitle"] == "EV charging · ? points"
    cells = {"cells": [{"lon": 13.4, "lat": 52.5, "radio": "LTE", "cellid": 1, "mcc": 262, "mnc": 1, "lac": 5}]}
    (features, _), _ = await run(more.cell_towers, feed, 52.5, 13.4, routes=[("GET", r"opencellid", answer(cells))])
    assert valid(features)[0].properties["_color"] == "#7ad3ff"


async def test_reliefweb(feed):
    data = {"data": [{"fields": {"name": "Floods 2026", "primary_country": {"name": "Chad", "location": {"lon": 18.7, "lat": 15.4}},
                                 "primary_type": {"name": "Flood"}, "date": {"event": STAMP}, "status": "ongoing",
                                 "url_alias": "https://reliefweb.int/disaster/fl-2026"}}]}
    (features, _), _ = await run(more.reliefweb, feed, routes=[("GET", r"api\.reliefweb\.int", answer(data))])
    [disaster] = valid(features)
    assert disaster.properties["subtitle"] == "Flood" and disaster.properties["Country"] == "Chad"


async def test_country_facts(feed, monkeypatch):
    countries = [{"page": 1}, [
        {"id": "FRA", "iso2Code": "FR", "name": "France", "region": {"value": "Europe"}, "capitalCity": "Paris", "incomeLevel": {"value": "High income"}},
        {"id": "WLD", "iso2Code": "1W", "name": "World", "region": {"value": "Aggregates"}},
        {"id": "VNM", "iso2Code": "VN", "name": "Viet Nam", "region": {"value": "Asia"}}]]
    indicators = [{"page": 1}, [{"indicator": {"id": "SP.POP.TOTL", "value": "Population"}, "value": 68_000_000, "date": "2024"},
                                {"indicator": {"id": "IT.NET.USER.ZS", "value": "Internet"}, "value": 85.4, "date": "2023"},
                                {"indicator": {"id": "NY.GDP.MKTP.CD", "value": "GDP"}, "value": None, "date": "2024"}]]

    async def refugees(client):
        return {"FRA": (100, 600_000, 0, 2025)}

    from app.services.feeds import extra
    monkeypatch.setattr(extra, "refugee_totals", refugees)
    result, _ = await run(more.country_facts, feed, "France", routes=[
        ("GET", r"/v2/country\?", answer(countries)), ("GET", r"/v2/country/FRA/indicator", answer(indicators))])
    assert result["capital"] == "Paris" and result["url"] == "https://data.worldbank.org/country/fr"
    assert [(f["label"], f["value"]) for f in result["facts"]] == [
        ("Population", "68.00 million"), ("Internet users (%)", "85.4"), ("Refugees from here", "100"), ("Refugees hosted", "600,000")]
    vietnam, _ = await run(more.country_facts, feed, "Vietnam", routes=[("GET", r"/v2/country/VNM/indicator", answer([{}]))])
    assert vietnam["iso3"] == "VNM" and vietnam["facts"] == []
    assert await more.country_facts(feed, "Atlantis") is None


def test_compact_numbers():
    assert [more._compact(v) for v in (2.5e12, 3e9, 4.2e6, 12345, 42.25)] == ["2.50 trillion", "3.00 billion", "4.20 million", "12,345", "42.2"]


async def test_gbfs_failed_background_build_has_cooldown(feed, gbfs_state, monkeypatch):
    async def fail(_):
        raise FeedError("offline")

    monkeypatch.setattr(more, "_gbfs_build", fail)
    await more.gbfs_vehicles(feed, 0, 0)
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    with pytest.raises(FeedError, match="five minutes"):
        await more.gbfs_vehicles(feed, 0, 0)
    assert more._gbfs["task"] is None
