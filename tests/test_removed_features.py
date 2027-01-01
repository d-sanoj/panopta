"""3D trees and animated water were removed (December 13). Nothing may serve, load or ship them again."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EARTH = ROOT / "app/views/static/earth"


def test_canopy_route_is_gone(app_client):
    assert app_client.get("/api/v1/vegetation/10597/22910").status_code == 404
    paths = app_client.get("/openapi.json").json()["paths"]
    assert not any("vegetation" in path for path in paths)


def test_tree_and_water_modules_and_assets_are_gone():
    for path in ("vegetation.js", "water.js", "data/water-mask.bin.gz"):
        assert not (EARTH / path).exists(), path
    assert not (ROOT / "app/services/vegetation.py").exists()
    assert not (ROOT / "scripts/build_water_mask.py").exists()


def test_no_browser_module_imports_the_removed_code():
    for module in EARTH.glob("*.js"):
        text = module.read_text(encoding="utf-8")
        for name in ("./water.js", "./vegetation.js", "createVegetation", "animateWater", "loadWaterMasks"):
            assert name not in text, (module.name, name)


def test_terrain_asks_for_no_water_mask_and_the_globe_draws_still_water():
    scene = (EARTH / "scene.js").read_text(encoding="utf-8")
    assert "requestWaterMask: true" not in scene
    assert "globe.showWaterEffect = false" in scene
    terrain = (EARTH / "terrain.js").read_text(encoding="utf-8")
    assert "this.hasWaterMask = false" in terrain and "waterMask:" not in terrain
