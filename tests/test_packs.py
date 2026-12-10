"""Scene data packs: manifest rules, integrity checks and the file boundary."""

import hashlib
import json

from fastapi.testclient import TestClient

from app.main import app
from app.services import packs


def manifest(**changes):
    base = {"version": 1, "id": "demo", "title": "Demo", "anchors": [{"id": "here", "lon": 1, "lat": 2, "height": 0}],
            "packs": [{"id": "dots", "version": 1, "format": "geojson",
                       "source": {"adapter": "bundled", "pack": "demo", "path": "dots.geojson"},
                       "attribution": {"text": "Me", "license": "CC0"}, "placement": {"altitudeReference": "ground"}}]}
    base.update(changes)
    return base


def test_bundled_pack_is_valid_and_served():
    assert "noto-2024" in packs.PACKS and packs.REJECTED == []
    client = TestClient(app)
    listed = client.get("/api/v1/packs").json()
    assert [p["id"] for p in listed["packs"]] == ["noto-2024"] and "_dir" not in json.dumps(listed)
    image = client.get("/api/v1/packs/noto-2024/shaking.png")
    assert image.status_code == 200 and image.headers["content-type"] == "image/png"
    source = next(p["source"] for p in packs.PACKS["noto-2024"]["packs"] if p["format"] == "image")
    assert hashlib.sha256(image.content).hexdigest() == source["sha256"]


def test_only_named_files_are_served():
    client = TestClient(app)
    for path in ("manifest.json", "../../../main.py", "..%2F..%2Fmain.py", "missing.png"):
        assert client.get(f"/api/v1/packs/noto-2024/{path}").status_code == 404
    assert client.get("/api/v1/packs/nope/quakes.geojson").status_code == 404


def test_manifest_rules():
    assert packs.check_manifest(manifest()) == []
    bad_path = manifest(packs=[{**manifest()["packs"][0], "source": {"adapter": "bundled", "pack": "demo", "path": "../x.geojson"}}])
    assert any("plain relative" in p for p in packs.check_manifest(bad_path))
    no_licence = manifest(packs=[{**manifest()["packs"][0], "attribution": {"text": "Me"}}])
    assert any("license" in p for p in packs.check_manifest(no_licence))
    image = {**manifest()["packs"][0], "id": "pic", "format": "image", "placement": {"bounds": [170, 0, -170, 10]}}
    assert any("date line" in p for p in packs.check_manifest(manifest(packs=[image])))
    media = {**manifest()["packs"][0], "id": "clip", "format": "media", "placement": {"anchorId": "elsewhere"}}
    assert any("anchors" in p for p in packs.check_manifest(manifest(packs=[media])))
    assert any("not declared" in p for p in packs.check_manifest(manifest(shots=[{"packIds": ["ghost"]}])))
    assert any("at most" in p or "1 to" in p for p in packs.check_manifest(manifest(packs=[manifest()["packs"][0]] * 9)))


def test_local_packs_are_checked(tmp_path):
    folder = tmp_path / "demo"
    folder.mkdir()
    data = b'{"type":"FeatureCollection","features":[]}'
    (folder / "dots.geojson").write_bytes(data)
    good = manifest()
    good["packs"][0]["source"].update(byteLength=len(data), sha256=hashlib.sha256(data).hexdigest())
    (folder / "manifest.json").write_text(json.dumps(good))
    found, rejected = packs.load_packs(tmp_path)
    assert found["demo"]["origin"] == "local" and rejected == []
    good["packs"][0]["source"]["sha256"] = "0" * 64
    (folder / "manifest.json").write_text(json.dumps(good))
    found, rejected = packs.load_packs(tmp_path)
    assert "demo" not in found and "sha256" in rejected[0]["problems"][0]
