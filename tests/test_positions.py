"""Every position of a layer (services/positions.py), for the clusters the globe shows from far away."""

import gzip
import json

import pytest

from app.services import positions
from app.services.feeds import more
from app.services.feeds.catalog import LAYERS
from app.services.feeds.http import FeedError
from feedkit import answer, run

BUNDLED = ["transit", "airfields", "runways", "osm-airfields"]
FETCHED = [layer_id for layer_id in positions.SOURCES if layer_id not in BUNDLED]


async def read(feed, layer_id, *routes):
    text, _ = await run(positions.positions, feed, layer_id, routes=routes)
    body = json.loads(text)
    at = body["at"]
    return body, [(at[i] / body["scale"], at[i + 1] / body["scale"]) for i in range(0, len(at), 2)]


def test_the_catalog_and_the_sources_name_the_same_layers():
    assert {layer.id for layer in LAYERS.values() if layer.clusters} == set(positions.SOURCES)
    assert all(LAYERS[layer_id].local and LAYERS[layer_id].min_zoom > 0 for layer_id in positions.SOURCES)


def test_only_places_on_earth_are_sent():
    assert positions.packed([(51.5, -0.12), (None, 3), (91, 0), (0, 0), ("48.85", "2.35"), ("", "")]) == [515000, -1200, 488500, 23500]


@pytest.mark.parametrize("layer_id, at_least", [("transit", 50), ("airfields", 50_000), ("runways", 20_000), ("osm-airfields", 4000)])
async def test_bundled_lists_need_no_network(feed, layer_id, at_least):
    _, places = await read(feed, layer_id)
    assert len(places) >= at_least


async def test_a_station_that_reports_twice_is_one_station(feed):
    csv = "raw_text,station_id,latitude,longitude\nA,EGLL,51.47,-0.45\nB,EGLL,51.47,-0.45\nC,LFPG,49.01,2.55\n"
    body, places = await read(feed, "metar", ("GET", r"metars\.cache\.csv\.gz$", answer(gzip.compress(csv.encode()))))
    assert places == [(51.47, -0.45), (49.01, 2.55)] and body["box"] == [3, 3]


async def test_landslides_are_read_page_by_page(feed):
    def page(request):
        first = int(request.url.params["resultOffset"])
        count = max(0, min(positions.LANDSLIDE_PAGE, 4500 - first))
        return answer({"features": [{"geometry": {"coordinates": [10 + i / 1000, 20]}} for i in range(count)]})

    _, places = await read(feed, "landslides", ("GET", r"Landslides", page))
    assert len(places) == 4500 and places[0] == (20, 10)


async def test_gliders_keep_out_whoever_asked_not_to_be_tracked(feed):
    fields = "{},{},,AB,500,12:00:00,10,90,100,1.0,1,X,{}"
    xml = "<markers>" + "".join(f'<m a="{fields.format(lat, 9, device)}"/>' for lat, device in ((47, "DD1111"), (48, "DD2222"))) + "</markers>"
    registry = {"devices": [{"device_id": "DD1111", "tracked": "N", "identified": "N", "registration": "D-1"}]}
    _, places = await read(feed, "gliders", ("GET", r"live\.glidernet\.org", answer(xml)), ("GET", r"ddb\.glidernet\.org", answer(registry)))
    assert places == [(48, 9)]


async def test_scooters_leave_out_systems_that_do_not_say_where_their_vehicles_are(feed, monkeypatch):
    rows = [{"lat": 48.8, "lon": 2.3, "feeds": {"station_information": "x"}}, {"lat": 52.5, "lon": 13.4, "feeds": {"vehicle_status": "x"}}]
    monkeypatch.setattr(more, "_gbfs", {"systems": rows, "task": None, "done": 0, "total": 0})
    assert (await read(feed, "scooters"))[1] == [(52.5, 13.4)]


async def test_a_list_of_scooter_systems_with_nobody_in_it_is_not_kept(feed, tmp_path, monkeypatch):
    monkeypatch.setattr(more, "GBFS_INDEX", tmp_path / "gbfs-index.json")
    monkeypatch.setattr(more, "CACHE", tmp_path)
    monkeypatch.setattr(more, "_gbfs", {"systems": None, "task": None, "done": 0, "total": 0})
    csv = "Country Code,Name,Location,System ID,URL,Auto-Discovery URL\nFR,Velo,Paris,velo,https://v.fr,https://v.fr/gbfs.json\n"
    with pytest.raises(FeedError):
        await run(more._gbfs_build, feed, routes=[("GET", r"systems\.csv$", answer(csv)), ("GET", r"v\.fr", answer("down", 500))])
    assert not (tmp_path / "gbfs-index.json").exists() and more._gbfs["systems"] is None


@pytest.mark.parametrize("layer_id", FETCHED)
def test_a_source_that_is_down_gets_a_readable_answer(layer_id, app_with, tmp_path, monkeypatch):
    monkeypatch.setattr(more, "GBFS_INDEX", tmp_path / "gbfs-index.json")
    monkeypatch.setattr(more, "_gbfs", {"systems": None, "task": None, "done": 0, "total": 0})
    reply = app_with().get(f"/api/v1/layers/{layer_id}/positions")
    assert reply.status_code == 502 and reply.json()["detail"]


@pytest.mark.parametrize("layer_id", FETCHED)
def test_a_source_that_answers_nonsense_gets_a_readable_answer(layer_id, failing_upstreams, tmp_path, monkeypatch):
    monkeypatch.setattr(more, "GBFS_INDEX", tmp_path / "gbfs-index.json")
    monkeypatch.setattr(more, "_gbfs", {"systems": None, "task": None, "done": 0, "total": 0})
    reply = failing_upstreams.get(f"/api/v1/layers/{layer_id}/positions")
    assert reply.status_code == 502 and reply.json()["detail"], reply.text[:200]


def test_other_layers_have_no_such_list(app_with):
    assert app_with().get("/api/v1/layers/earthquakes/positions").status_code == 404
