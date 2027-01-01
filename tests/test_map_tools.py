"""What a connected MCP client is told it can do on an open map (app/services/map_tools.py), and how the names it uses for
layers and subjects are understood (app/services/lookup.py)."""

import pytest

from app.services import lookup, map_tools


def test_the_tools_name_what_exists(app_client):
    told = app_client.get("/api/v1/live/tools").json()
    assert [tool["name"] for tool in told["tools"]] == list(map_tools.TOOLS) and len(map_tools.TOOLS) == 20
    layers = lookup.every_layer()
    assert all(part in layers for parts in told["datasets"].values() for part in parts)
    *described, others = map_tools.LAYERS.splitlines()
    named = [line.split(":")[0] for line in described] + [name.split(" ")[0] for name in others.split(", ")]
    assert len(named) > 12 and all(name in layers or name in told["datasets"] for name in named), named
    assert {"open_job", "submit", "pad", "run_query", "run_code", "take_picture", "flight_paths", "earthquake", "disaster", "weather_field", "move_camera"} <= set(map_tools.TOOLS) and all(tool["parameters"]["additionalProperties"] is False for tool in told["tools"])


def test_every_action_offered_says_what_it_does_and_takes(app_client):
    actions = app_client.get("/api/v1/live/tools").json()["actions"]
    offered = {name for name, spec in actions.items() if spec["offered"]}
    assert len(offered) == 17 and not [name for name in actions if "basemap" in name] and {"navigate", "weather_here", "satellite_pass"} <= offered and "show_on_map" not in offered
    assert all(spec["description"] and set(spec["required"]) <= set(spec["properties"]) for spec in actions.values())


# --- Names --------------------------------------------------------------------------------------------

@pytest.mark.parametrize("name, expected", [("flights", "flights"), ("ships", "vessels"), ("planes", "flights"), ("submarine cables", "submarine-cables"), ("jets", "flights"), ("cats", None)])
def test_layer_names(name, expected):
    assert lookup.layer(name)[0] == expected


def test_a_name_that_fits_several_layers_is_not_guessed():
    found, others = lookup.layer("volcanoes")
    assert found is None and "volcano-alerts" in others


def test_a_subject_is_everything_in_it_and_a_layer_only_itself():
    """Satellites over the USA once showed only the few of one list that shared the word."""
    assert lookup.subject("satellites")[0] == "all-satellites" and lookup.subject("aircraft")[0] == "all-aircraft"
    assert lookup.layer("satellites")[0] == "satellites" and lookup.subject("sat-starlink")[0] == "sat-starlink"
    names = [layer.name.casefold() for layer in lookup.every_layer().values()]
    assert "satellites" not in names and "ungrouped satellites" not in names


# --- Building blocks ----------------------------------------------------------------------------------

def test_every_building_block_is_built_described_and_has_rules():
    """The picture rules, what the app reads and the sandbox itself name the same 36 blocks."""
    import re

    from app.services import rules, sandboxes
    script = sandboxes.script("draw")
    built = set(re.findall(r'^\s*(?:block|rebuilt|alone)\("(\w+)"', script, re.M))
    told = set(re.findall(r"^- map\.(\w+)\(", map_tools.BLOCKS, re.M))
    assert built == told == set(rules.BLOCKS) and len(built) == 36


def test_the_query_tools_described_are_the_ones_there():
    import re

    from app.services import sandboxes
    script = sandboxes.script("query")
    named = set(re.findall(r"\bq\.(\w+)\(", map_tools.QUERY))
    assert len(named) > 20 and all(re.search(rf"\b{name}\b", script) for name in named), named
