"""The sensors of imaging satellites: which satellite carries which, and what the card and the globe are told."""

import json

from app.services import sensors

ROWS = json.loads(sensors.PATH.read_text(encoding="utf-8"))["sensors"]


def test_match_by_number_then_name():
    assert sensors.match(39084, "anything")["id"] == "landsat"
    assert sensors.match(None, "SENTINEL-2B")["id"] == "sentinel-2"
    assert sensors.match(99999, "ICEYE-X99")["id"] == "iceye"  # a family that grows is known by name
    assert sensors.match(25544, "ISS (ZARYA)") is None and sensors.match(None, None) is None


def test_card_and_globe():
    card = sensors.fields(None, "SENTINEL-2B")
    assert card == {"Sensor": "MSI (optical)", "Platform": "Sentinel-2", "Swath (km)": 290, "Best resolution (m)": 10, "Imaging": "Continuous strip"}
    radar = sensors.for_globe(sensors.match(None, "SENTINEL-1A"))
    assert (radar["view"], radar["sides"], radar["swathKm"], radar["stripDeg"]) == ("side", "right", 250, [29.1, 46])
    assert sensors.fields(25544, "ISS (ZARYA)") == {} and sensors.for_globe(None) is None


def test_every_row_makes_sense():
    numbers = [number for row in ROWS for number in row.get("norad", ())]
    assert len(ROWS) > 80 and len({row["id"] for row in ROWS}) == len(ROWS) and len(set(numbers)) == len(numbers)
    for row in ROWS:
        assert row["view"] in sensors.VIEWS and row["source"].startswith("https://") and (row.get("norad") or row.get("names")), row["id"]
        assert 0 < row.get("swath_km", 1) <= 3000 and 0 < row.get("best_m", 1) <= 3000 and 0 < row.get("tilt_deg", 1) < 65, row["id"]
        assert row.get("sides") in (None, "left", "right", "both") and row.get("usual") in (None, "left", "right"), row["id"]
        for near, far in (row[key] for key in ("reach_deg", "strip_deg") if key in row):
            assert 0 < near < far <= 70, row["id"]
