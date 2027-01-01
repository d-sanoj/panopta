"""The second way to a street tile: shared, kept on disk, and readable when OpenFreeMap fails."""

import os

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from app.main import app
from app.services import street_tiles

BUILD = "20261214_190122_pt"
URL = f"https://tiles.openfreemap.org/planet/{BUILD}/14/8760/6089.pbf"
ROUTE = f"/api/v1/streets/{BUILD}/14/8760/6089.pbf"


@pytest.fixture(autouse=True)
def cache_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(street_tiles, "CACHE_DIR", tmp_path / "street-tiles")


@pytest.fixture
def api():
    with respx.mock(assert_all_called=False) as router, TestClient(app, raise_server_exceptions=False) as client:
        yield client, router


def test_tile_is_fetched_once_then_read_from_disk(api):
    client, router = api
    route = router.get(URL).mock(return_value=httpx.Response(200, content=b"\x1a\x05tile"))
    for _ in range(2):
        response = client.get(ROUTE)
        assert response.status_code == 200 and response.content == b"\x1a\x05tile"
        assert response.headers["content-type"] == "application/x-protobuf"
        client.app.state.feed_client.cache.clear()
    assert route.call_count == 1


@pytest.mark.parametrize("status", [204, 404])
def test_nothing_mapped_is_an_empty_answer(api, status):
    client, router = api
    router.get(URL).mock(return_value=httpx.Response(status))
    assert client.get(ROUTE).status_code == 204


@pytest.mark.parametrize("answer", [httpx.Response(429), httpx.Response(200, content=b"<html>busy</html>"), httpx.ConnectTimeout("slow")])
def test_failures_are_readable_and_not_kept(api, answer):
    client, router = api
    router.get(URL).mock(side_effect=[answer, httpx.Response(200, content=b"\x1atile")])
    failed = client.get(ROUTE)
    assert failed.status_code == 503 and failed.json()["detail"]
    assert client.get(ROUTE).content == b"\x1atile"


@pytest.mark.parametrize("path", ["latest/14/1/1", f"{BUILD}/15/1/1", f"{BUILD}/2/4/0", "..%2F..%2Fetc/1/1/1"])
def test_only_real_tile_addresses_are_accepted(api, path):
    client, _ = api
    assert client.get(f"/api/v1/streets/{path}.pbf").status_code in (404, 422)


def test_the_oldest_tiles_make_room(monkeypatch):
    monkeypatch.setattr(street_tiles, "MAX_FILES", 2)
    for at in range(4):
        path = street_tiles.CACHE_DIR / BUILD / "1" / "0" / f"{at}.pbf"
        street_tiles._keep(path, b"x")
        os.utime(path, (at, at))
    street_tiles._prune()
    assert sorted(path.stem for path in street_tiles.CACHE_DIR.rglob("*.pbf")) == ["2", "3"]
