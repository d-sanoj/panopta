"""Imaging sensor matching and the orbit track the swath is drawn from."""

from app.services import sensors
from app.services.feeds import orbits


def test_match_by_norad_then_name():
    assert sensors.match(39084, "anything")["id"] == "landsat-8-9"
    assert sensors.match(None, "SENTINEL-2B")["id"] == "sentinel-2"
    assert sensors.match(25544, "ISS (ZARYA)") is None


def test_info_fields_and_client_shape():
    rows = sensors.fields(None, "SENTINEL-2B")
    assert rows["Swath (km)"] == 290 and rows["Best resolution (m)"] == 10 and rows["Imaging"] == "Continuous strip"
    radar = orbits.sensor_for_client(sensors.match(None, "SENTINEL-1A"))
    assert radar["imagingMode"] == "side_looking_sar" and radar["lookSide"] in ("right", "left", "both")
    assert radar["swathKm"] > 0 and len(radar["incidenceDeg"]) == 2
    assert sensors.fields(25544, "ISS (ZARYA)") == {}
