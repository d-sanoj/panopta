"""Who a connected AI app starts for each kind of data (services/specialists.py), and that no slow source holds up the rest."""

import asyncio
from time import monotonic

import pytest

from app.services import library, map_tools, specialists, workspace
from app.services.feeds.catalog import LAYERS
from app.services.feeds.http import FeedError


def test_every_layer_has_exactly_one_specialist():
    held = [layer.id for layers in specialists.by_kind().values() for layer in layers]
    assert len(held) == len(set(held)) and set(held) == {layer.id for layer in {**LAYERS, **library.LAYERS}.values() if layer.mode != "reference"}
    assert "Data Library" not in specialists.by_kind(), "a library family has no specialist"
    ids = [one["id"] for one in specialists.team()]
    assert len(ids) == len(set(ids)) and all(specialists.brief(one)["specialist"] == one for one in ids)


def test_a_new_layer_joins_its_kind_and_a_new_kind_brings_its_own(monkeypatch):
    any_layer = LAYERS["earthquakes"]
    monkeypatch.setitem(LAYERS, "tremor-test", any_layer.model_copy(update={"id": "tremor-test", "name": "Test tremors"}) if hasattr(any_layer, "model_copy") else any_layer)
    monkeypatch.setitem(LAYERS, "whales-test", any_layer.model_copy(update={"id": "whales-test", "name": "Whale songs", "category": "Deep sea"}))
    assert any(row.startswith("tremor-test: Test tremors") for row in specialists.brief("hazards")["layers"])
    assert [row.split(":")[0] for row in specialists.brief("deep-sea")["layers"]] == ["whales-test"] and "deep-sea" in {one["id"] for one in specialists.team()}


def test_a_finder_cannot_draw_and_only_the_visuals_one_programs():
    tools = {one["id"]: {tool["name"] for tool in specialists.brief(one["id"])["tools"]} for one in specialists.team()}
    assert [name for name, own in tools.items() if "run_code" in own] == ["visuals"]
    assert "set_layer" not in tools["hazards"] and "move_camera" in tools["controls"]
    assert "all-aircraft" in specialists.brief("flights-space")["whole_subjects"] and specialists.brief("nobody") is None


def test_the_guide_asks_for_specialists_a_mid_sized_model_and_the_apps_own_code():
    for words in ("get_specialist", "all at the same time", "mid-sized", "none needs your largest", "no ready-made markers"):
        assert words in map_tools.GUIDE, words


async def _after(seconds, answer):
    await asyncio.sleep(seconds)
    if isinstance(answer, Exception):
        raise answer
    return answer


async def test_a_slow_source_is_named_and_does_not_hold_up_the_others(monkeypatch):
    monkeypatch.setattr(workspace, "PATIENCE", 0.1)
    started = monotonic()
    quick, slow, broken = await workspace._in_time([_after(0, "rows"), _after(5, "late"), _after(0, FeedError("down"))])
    assert monotonic() - started < 1 and quick == "rows" and isinstance(slow, FeedError) and "slow" in str(slow) and str(broken) == "down"


async def test_when_nothing_has_answered_yet_the_first_answer_is_waited_for(monkeypatch):
    monkeypatch.setattr(workspace, "PATIENCE", 0.05)
    first, second = await workspace._in_time([_after(0.3, "rows"), _after(0, FeedError("down"))])
    assert first == "rows" and isinstance(second, FeedError)


@pytest.mark.parametrize("name", ["Hazards", "hazards", "HAZARDS "])
def test_a_specialist_is_found_however_its_name_is_written(name):
    assert specialists.brief(name)["specialist"] == "hazards"
