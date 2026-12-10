"""Google 3D tiles: one billable root request is shared for 2.5 h, and a monthly cap stops new ones."""

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from app.controllers import tiles3d
from app.main import app
from app.services.feeds import optional


@pytest.fixture(autouse=True)
def setup(monkeypatch, tmp_path):
    monkeypatch.setattr(optional, "GOOGLE_MAPS_KEY", "test-key")
    monkeypatch.setattr(tiles3d, "USAGE_FILE", tmp_path / "usage.json")
    monkeypatch.setattr(tiles3d, "ROOT_FILE", tmp_path / "root.json")
    monkeypatch.setattr(tiles3d, "_root", {"body": None, "type": None, "at": 0.0})
    monkeypatch.setattr(tiles3d, "DIRECT", False)


def test_billing_month_turns_at_pacific_midnight():
    # 2026-12-01 07:59 UTC is still November in California; 08:00 UTC is December.
    assert tiles3d.billing_month(1796111940) == "2026-11"
    assert tiles3d.billing_month(1796112000) == "2026-12"


@respx.mock
def test_root_is_shared_and_counted_once():
    root = respx.get("https://tile.googleapis.com/v1/3dtiles/root.json").mock(
        return_value=httpx.Response(200, json={"root": {"children": [{"content": {"uri": "/v1/3dtiles/datasets/x?session=s"}}]}}))
    tile = respx.get(url__regex=r"https://tile\.googleapis\.com/v1/3dtiles/datasets/.*").mock(return_value=httpx.Response(200, content=b"glb"))
    with TestClient(app) as client:
        for _ in range(3):
            assert client.get("/v1/3dtiles/root.json").status_code == 200
        assert client.get("/v1/3dtiles/datasets/x?session=s").content == b"glb"
        assert root.call_count == 1 and tile.call_count == 1
        tiles3d._root.update(body=None, at=0.0)  # a restart: the saved session is used, not a new one
        assert client.get("/v1/3dtiles/root.json").status_code == 200 and root.call_count == 1
        assert "key=test-key" in str(tile.calls[0].request.url) and "session=s" in str(tile.calls[0].request.url)
        used = client.get("/api/v1/tiles3d/usage").json()
        assert used["roots"] == 1 and used["limit"] == tiles3d.MONTHLY_ROOTS and used["free_tier"] == 1000


@respx.mock
def test_cap_refuses_new_sessions_but_not_tiles(monkeypatch):
    monkeypatch.setattr(tiles3d, "MONTHLY_ROOTS", 2)
    root = respx.get("https://tile.googleapis.com/v1/3dtiles/root.json").mock(return_value=httpx.Response(403, text="API not enabled"))
    respx.get(url__regex=r".*/datasets/.*").mock(return_value=httpx.Response(200, content=b"glb"))
    with TestClient(app) as client:
        assert client.get("/v1/3dtiles/root.json").status_code == 403  # a refused root still counts
        assert client.get("/v1/3dtiles/root.json").status_code == 403
        capped = client.get("/v1/3dtiles/root.json")
        assert capped.status_code == 429 and "budget" in capped.json()["detail"]
        assert root.call_count == 2
        assert client.get("/v1/3dtiles/datasets/x?session=s").status_code == 200


@respx.mock
def test_direct_mode_points_children_at_google(monkeypatch):
    monkeypatch.setattr(tiles3d, "DIRECT", True)
    respx.get("https://tile.googleapis.com/v1/3dtiles/root.json").mock(return_value=httpx.Response(
        200, json={"root": {"children": [{"content": {"uri": "/v1/3dtiles/datasets/x.json?session=s"}, "children": [{"content": {"uri": "/v1/3dtiles/y.glb"}}]}]}}))
    with TestClient(app) as client:
        tree = client.get("/v1/3dtiles/root.json").json()
    child = tree["root"]["children"][0]
    assert child["content"]["uri"] == "https://tile.googleapis.com/v1/3dtiles/datasets/x.json?session=s&key=test-key"
    assert child["children"][0]["content"]["uri"] == "https://tile.googleapis.com/v1/3dtiles/y.glb?key=test-key"
