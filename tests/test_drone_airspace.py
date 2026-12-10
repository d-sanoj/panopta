"""Drone airspace: ceiling colours, grid cells, and the point check's verdicts."""

import asyncio

from app.services.feeds import drones


def test_ceiling_colours_run_red_to_green():
    assert drones.ceiling_color(0) == "#ff3b30"
    assert drones.ceiling_color(100) == "#ffb020"
    assert drones.ceiling_color(400) == "#6fdc8c"


def test_grid_cell_card():
    row = {"geometry": {"type": "Polygon", "coordinates": [[[0, 0], [0, 1], [1, 1], [0, 0]]]},
           "properties": {"CEILING": 0, "APT1_NAME": "Laguardia", "APT1_LAANC": "TRUE"}}
    feature = drones.grid_feature(row)
    assert feature.properties["title"] == "0 ft drone ceiling"
    assert feature.properties["LAANC"].startswith("Not in a 0 ft cell")
    assert feature.properties["_tint"] == "#ff3b30"


def fake_query(answers):
    async def query(_client, endpoint, *_args, **_kwargs):
        for key, rows in answers.items():
            if key in endpoint:
                if isinstance(rows, Exception):
                    raise rows
                return {"features": [{"properties": row} for row in rows]}
        return {"features": []}
    return query


def test_check_orders_rules_and_drops_open_air_under_a_ban(monkeypatch):
    monkeypatch.setattr(drones, "query", fake_query({"Special_Use": [{"NAME": "P-56", "TYPE_CODE": "P"}]}))
    result = asyncio.run(drones.check(None, 38.8977, -77.0365))
    titles = [rule["title"] for rule in result["rules"]]
    assert result["verdict"] == "no"
    assert "Prohibited area P-56" in titles and "Washington DC Flight Restricted Zone" in titles
    assert "No UAS facility map grid here" not in titles


def test_check_open_country_and_laanc(monkeypatch):
    monkeypatch.setattr(drones, "query", fake_query({}))
    assert asyncio.run(drones.check(None, 39.5, -105.5))["verdict"] == "ok"
    monkeypatch.setattr(drones, "query", fake_query({"FacilityMap": [{"CEILING": 200, "APT1_NAME": "Denver", "APT1_LAANC": "TRUE"}]}))
    result = asyncio.run(drones.check(None, 39.8, -104.7))
    assert result["verdict"] == "caution" and "up to 200 ft" in result["rules"][0]["title"]


def test_check_reports_unavailable_services(monkeypatch):
    monkeypatch.setattr(drones, "query", fake_query({"Stadiums": RuntimeError("down")}))
    result = asyncio.run(drones.check(None, 39.5, -105.5))
    assert result["unavailable"] == ["stadiums"]
