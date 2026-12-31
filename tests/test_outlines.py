"""The outline of one thing on the map (outlines.py) and the number behind a density map (density.py)."""

import json

import httpx
import numpy as np
import pytest
import respx

from app.services import density, outlines
from app.services.feeds.http import FeedError

LAT, LON = 40.0, 10.0


def square(half, lat=LAT, lon=LON):
    return [{"lat": lat + y * half, "lon": lon + x * half} for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1), (-1, -1))]


def way(half, identifier=1, lat=LAT, lon=LON, **tags):
    return {"type": "way", "id": identifier, "tags": tags, "geometry": square(half, lat, lon)}


def answers(monkeypatch, *elements):
    asked = []

    async def overpass(_client, query):
        asked.append(query)
        return {"elements": list(elements)}

    monkeypatch.setattr(outlines, "overpass", overpass)
    return asked


async def test_an_airport_is_the_one_with_its_name(feed, monkeypatch):
    asked = answers(monkeypatch, way(0.001, 1, name="City Heliport"), way(0.02, 2, name="Springfield International Airport"))
    found = await outlines.outline(feed, "airport", LAT, LON, "Springfield International")
    assert found["url"].endswith("way/2") and found["geometry"]["type"] == "Polygon"
    assert found["view"] == pytest.approx([9.98, 39.98, 10.02, 40.02])
    assert "is_in(40.00000,10.00000)" in asked[0] and '["aeroway"' in asked[0]
    await outlines.outline(feed, "airport", LAT, LON, "Springfield International")
    assert len(asked) == 1  # kept


async def test_the_innermost_building_and_the_whole_power_plant(feed, monkeypatch):
    answers(monkeypatch, way(0.02, 1), way(0.001, 2))
    assert (await outlines.outline(feed, "building", LAT, LON))["url"].endswith("way/2")
    assert (await outlines.outline(feed, "power", LAT, LON))["url"].endswith("way/1")


async def test_a_dam_may_be_a_line_and_nothing_mapped_is_no_error(feed, monkeypatch):
    answers(monkeypatch, {"type": "way", "id": 5, "tags": {}, "geometry": [{"lat": 40, "lon": 10.001}, {"lat": 40.002, "lon": 10.001}]}, {"type": "way", "id": 6}, "junk")
    assert (await outlines.outline(feed, "dam", LAT, LON))["geometry"]["type"] == "LineString"
    answers(monkeypatch)
    assert await outlines.outline(feed, "port", LAT, LON) == {"geometry": None}


def test_an_outline_in_pieces_is_put_together_and_half_of_one_is_not():
    a, b, c, d = (0, 0), (1, 0), (1, 1), (0, 1)
    (ring,) = outlines.join([[a, b], [d, c, b], [d, a]])
    assert ring[0] == ring[-1] and set(ring) == {a, b, c, d}
    assert outlines.join([[a, b], [b, c]]) == []
    points = [{"lon": x, "lat": y} for x, y in (a, b, c, d, a)]
    hole = [{"lon": x, "lat": y} for x, y in ((0.4, 0.4), (0.6, 0.4), (0.6, 0.6), (0.4, 0.4))]
    shape = outlines.shape_of({"type": "relation", "members": [{"type": "way", "role": "outer", "geometry": points[:3]}, {"type": "way", "role": "outer", "geometry": points[2:]},
                                                              {"type": "way", "role": "inner", "geometry": hole}, {"type": "node"}]})
    assert shape["type"] == "MultiPolygon" and len(shape["coordinates"][0]) == 2
    assert outlines.shape_of({"type": "relation", "members": []}) is None


async def test_a_country_by_name_or_by_where_it_is(feed):
    assert (await outlines.outline(feed, "country", 0.0, -30.0, "Fiji"))["name"] == "Fiji"  # the dot itself lies at sea
    france = await outlines.outline(feed, "country", 47.0, 2.5, "no such name")
    assert france["name"] == "France" and france["view"][0] > -10 and france["view"][2] < 12  # framed without its overseas parts
    assert await outlines.outline(feed, "country", 0.0, -30.0) == {"geometry": None}


def test_a_large_coast_is_thinned_and_a_small_ring_is_not():
    turn = np.linspace(0, 2 * np.pi, 50_001)
    big = [[float(x), float(y)] for x, y in zip(np.cos(turn), np.sin(turn))]
    light = outlines._light({"type": "MultiPolygon", "coordinates": [[big], [[[5, 5], [6, 5], [6, 6], [5, 5]]]]})
    assert len(light["coordinates"][0][0]) <= outlines.MOST_POINTS + 2 and light["coordinates"][0][0][-1] == [1, 0]
    assert len(light["coordinates"][1][0]) == 4


@respx.mock


async def test_a_place_is_looked_for_around_its_spot_only(feed):
    ring = [[9.9, 39.9], [10.1, 39.9], [10.1, 40.1], [9.9, 40.1], [9.9, 39.9]]
    route = respx.get("https://nominatim.openstreetmap.org/search").mock(return_value=httpx.Response(200, json=[
        {"name": "Elsewhere", "geojson": {"type": "Polygon", "coordinates": [[[20, 0], [21, 0], [21, 1], [20, 0]]]}},
        {"name": "A dot", "geojson": {"type": "Point", "coordinates": [10, 40]}},
        {"name": "Springfield", "addresstype": "city", "osm_type": "relation", "osm_id": 7, "geojson": {"type": "Polygon", "coordinates": [ring]}}]))
    found = await outlines.outline(feed, "place", LAT, LON, "Springfield", "city")
    assert (found["name"], found["kind"]) == ("Springfield", "city")
    assert route.calls[0].request.url.params["bounded"] == "1"


async def test_a_state_comes_from_the_bundled_borders_and_a_city_of_its_name_does_not(feed, monkeypatch):
    assert (await outlines.outline(feed, "place", 31.0, -100.0, "Texas", "landmark"))["source"] == "Natural Earth"

    async def search(params, max_bytes):
        return b"[]"

    monkeypatch.setattr(feed, "nominatim_search", search)
    assert await outlines.outline(feed, "place", 40.7, -74.0, "New York", "city") == {"geometry": None}


async def test_slow_servers_are_given_up_on(feed, monkeypatch):
    import asyncio

    async def never(*_):
        await asyncio.sleep(30)

    monkeypatch.setattr(outlines, "overpass", never)
    monkeypatch.setattr(outlines, "PATIENCE", 0.01)
    with pytest.raises(FeedError, match="busy"):
        await outlines.outline(feed, "dam", 1, 1)


# --- Density maps ---------------------------------------------------------------------------------

@respx.mock


async def test_us_ship_traffic_gives_its_count(feed):
    route = respx.get(density.TRANSITS)
    route.mock(return_value=httpx.Response(200, json={"results": [{"attributes": {"Classify.Pixel Value": "874"}}]}))
    found = await density.read(feed, "ship-transits", 40.5, -74.03)
    assert found["properties"]["Ship passages in 2025"] == 874
    west, south, east, north = found["cell"]
    assert west < -74.03 < east and south < 40.5 < north
    route.mock(return_value=httpx.Response(200, json={"results": [{"attributes": {"Classify.Pixel Value": "NoData"}}]}))
    assert (await density.read(feed, "ship-transits", 39, -100))["properties"] is None
    route.mock(return_value=httpx.Response(200, json={"error": {"code": 500}}))
    with pytest.raises(FeedError):
        await density.read(feed, "ship-transits", 38, -100)


async def test_the_shipping_map_gives_the_cell_and_a_count(feed, monkeypatch, tmp_path):
    import rasterio
    from rasterio.transform import from_origin

    from app.services.refresh.maps import scale

    path = tmp_path / "maps" / "shipping-density.tif"
    path.parent.mkdir()
    grid = scale(np.array([[0, 5], [40_000, 3e7]]))
    with rasterio.open(path, "w", driver="GTiff", width=2, height=2, count=1, dtype="uint8", crs="EPSG:4326", transform=from_origin(0, 2, 1, 1)) as out:
        out.write(grid, 1)
    monkeypatch.setattr(density.datastore, "path", lambda name: tmp_path / name)
    busy = await density.read(feed, "shipping-density", 0.5, 1.5)
    assert busy["cell"] == [1, 0, 2, 1] and busy["properties"]["title"] == "One of the busiest lanes"
    count = int((await density.read(feed, "shipping-density", 0.5, 0.5))["properties"]["Ship positions reported, about"].replace(",", ""))
    assert 36_000 <= count <= 44_000
    assert (await density.read(feed, "shipping-density", 1.5, 0.5))["properties"] is None
    assert (await density.read(feed, "shipping-density", 60, 60))["properties"] is None  # off the map


@respx.mock


async def test_people_and_land_cover(feed, monkeypatch):
    respx.get(f"{density.rasters.WORLDPOP_API}/point").mock(side_effect=[httpx.Response(200, json={"population": 212.1, "country": "France"}), httpx.Response(200, json={"population": None})])
    assert "212" in (await density.read(feed, "worldpop", 48.8, 2.3))["properties"]["title"]
    assert (await density.read(feed, "worldpop", 0, 0))["properties"] is None

    async def cover(lat, lon):
        return {"code": 10, "name": "Tree cover"} if lat > 0 else None

    monkeypatch.setattr(density.rasters, "land_cover_at", cover)
    assert (await density.read(feed, "worldcover", 1, 1))["properties"]["title"] == "Tree cover"
    assert (await density.read(feed, "worldcover", -1, 1)) == density.EMPTY


def test_every_density_layer_the_globe_asks_for_has_a_reader():
    from pathlib import Path
    import re

    sites = Path("app/views/static/earth/sites.js").read_text()
    named = json.loads(re.search(r"DENSITY_LAYERS = new Set\((\[.*?\])\)", sites)[1])
    kinds = set(re.findall(r"^  (\w+): \{ range", sites, re.M))
    assert set(named) == set(density.READERS) and kinds <= set(outlines.KINDS)


# The routes come last: app_client refuses all outside traffic from its first use to the end of the file.

def test_the_outline_route_says_what_went_wrong(app_client, monkeypatch):
    assert app_client.get("/api/v1/outline", params={"kind": "moon", "lat": 1, "lon": 1}).status_code == 422
    assert app_client.get("/api/v1/outline", params={"kind": "country", "lat": 31, "lon": -100}).json()["name"] == "United States of America"

    async def busy(*_):
        raise FeedError("OpenStreetMap query servers are busy.")

    monkeypatch.setattr(outlines, "overpass", busy)
    response = app_client.get("/api/v1/outline", params={"kind": "dam", "lat": 12, "lon": 1})
    assert response.status_code == 503 and "busy" in response.json()["detail"]


def test_the_density_route(app_client, monkeypatch, tmp_path):
    assert app_client.get("/api/v1/density/nothing", params={"lat": 1, "lon": 1}).status_code == 404
    monkeypatch.setattr(density.datastore, "path", lambda name: tmp_path / name)
    response = app_client.get("/api/v1/density/shipping-density", params={"lat": 1, "lon": 1})
    assert response.status_code == 503 and "not been built" in response.json()["detail"]
