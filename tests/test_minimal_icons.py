"""The map's icons, drawing styles and sidebar topics (glyphmap.js, stylemodel.js, sidebar-topics.js) against
the real layer catalog: every layer gets an icon that exists, and every layer a plan or topic names is in the
catalog. The browser modules are pure, so node evaluates them; the test skips where node is not installed."""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from app.services import library
from app.services.feeds.catalog import LAYERS

EARTH = Path(__file__).resolve().parents[1] / "app" / "views" / "static" / "earth"
NODE = shutil.which("node")

SCRIPT = """
const read = async (stream) => { let text = ""; for await (const chunk of stream) text += chunk; return text; };
const layers = JSON.parse(await read(process.stdin));
const { glyphFor } = await import(process.argv[1] + "/glyphmap.js");
const { PLANS } = await import(process.argv[1] + "/stylemodel.js");
const { TOPICS, placeLayers } = await import(process.argv[1] + "/sidebar-topics.js");
const icons = Object.fromEntries(layers.map((layer) => [layer.id, glyphFor(layer)]));
process.stdout.write(JSON.stringify({ icons, plans: Object.keys(PLANS), members: TOPICS.flatMap((row) => row[4]).flatMap((member) => Array.isArray(member) ? member[1] : member),
  strays: placeLayers(layers).find((topic) => topic.id === "other")?.groups ?? [] }));
"""


@pytest.fixture(scope="module")
def evaluated():
    if not NODE:
        pytest.skip("node is not installed")
    catalog = [*LAYERS.values(), *library.LAYERS.values()]
    rows = [{"id": layer.id, "category": layer.category, "library_family": getattr(layer, "library_family", None)} for layer in catalog]
    done = subprocess.run([NODE, "--input-type=module", "-e", SCRIPT, EARTH.as_uri()], input=json.dumps(rows),
                          capture_output=True, text=True, timeout=60, check=True)
    return json.loads(done.stdout), {row["id"] for row in rows}


def test_every_layer_has_a_real_icon(evaluated):
    result, ids = evaluated
    shapes = json.loads((EARTH / "minimal-glyphs.json").read_text())
    assert set(result["icons"]) == ids
    missing = {layer: name for layer, name in result["icons"].items() if name not in shapes}
    assert not missing


def test_plans_and_topics_name_catalog_layers(evaluated):
    result, ids = evaluated
    assert not set(result["plans"]) - ids
    assert not set(result["members"]) - ids


def test_every_layer_has_a_place_in_the_sidebar(evaluated):
    # A new layer must be given a topic in sidebar-topics.js; until then it lands in "Everything else".
    result, ids = evaluated
    assert len(result["members"]) == len(set(result["members"]))
    assert ids - set(result["members"]) == set()
    assert result["strays"] == []


def test_glyph_file_is_small_and_flat():
    shapes = json.loads((EARTH / "minimal-glyphs.json").read_text())
    assert len(shapes) >= 140
    # It is fetched on first use; keep it well under a typical image's size.
    assert (EARTH / "minimal-glyphs.json").stat().st_size < 80_000
