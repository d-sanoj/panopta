"""Every 3D model file says who made it and on what terms, and the lists shown to people match the files."""

import importlib.util
import json
from pathlib import Path
import struct

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("model_credits", ROOT / "scripts" / "model_credits.py")
model_credits = importlib.util.module_from_spec(spec)
spec.loader.exec_module(model_credits)

FILES = [path for folder in model_credits.FOLDERS for path in sorted((model_credits.MODELS / folder).rglob("*.glb"))]


def test_every_model_carries_its_credits_and_the_lists_match():
    credits = model_credits.read()  # raises where a file lacks one
    assert len(credits) == len(FILES) > 30
    assert json.loads((model_credits.MODELS / "credits.json").read_text(encoding="utf-8")) == credits
    assert (model_credits.MODELS / "CREDITS.md").read_text(encoding="utf-8") == model_credits.markdown(credits)


def test_only_licences_that_allow_it():
    for key, made in model_credits.read().items():
        assert made["ai"] or made["license"] == "CC BY 4.0" or made["author"] == "NASA" or (model_credits.ours(made) and made["license"] == "MIT License"), key
        assert made["source"].startswith("https://"), key
        # Cesium shows this line under Data credits while the model is on the map.
        assert made["title"] in model_credits.asset(model_credits.MODELS / f"{key}.glb")["copyright"], key


def test_models_made_with_ai_keep_their_mark():
    made_here = {key for key, made in model_credits.read().items() if "Tripo" in made["author"]}
    assert made_here
    for key in made_here:
        assert model_credits.asset(model_credits.MODELS / f"{key}.glb")["extras"].get("AIGC"), key


def test_models_stay_small_and_whole():
    for path in FILES:
        size = path.stat().st_size
        assert size < (4_000_000 if path.stem == "iss" else 1_200_000), path.name
        assert struct.unpack("<I", path.read_bytes()[8:12])[0] == size, path.name
