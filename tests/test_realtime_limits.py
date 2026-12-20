"""The hourly cap on paid voice sessions."""

import json
import pytest

from app.services import agent, realtime


def test_sessions_per_hour_cap(monkeypatch):
    monkeypatch.setenv("REALTIME_SESSIONS_PER_HOUR", "3")
    monkeypatch.setattr(realtime, "_started", realtime.deque())
    for minute in range(3):
        realtime.take_session_slot(1000 + minute * 60)
    with pytest.raises(realtime.RealtimeBusy, match="3 voice sessions in the last hour"):
        realtime.take_session_slot(1000 + 600)
    # An hour after the first one, a slot frees up.
    realtime.take_session_slot(1000 + 3600)
    assert len(realtime._started) == 3


def test_bad_setting_falls_back(monkeypatch):
    monkeypatch.setenv("REALTIME_SESSIONS_PER_HOUR", "lots")
    assert realtime._per_hour() == 20


def test_voice_has_the_same_tools_as_the_chat_but_no_place_for_code():
    assert {tool["name"] for tool in realtime.TOOLS} == set(agent.TOOLS) - agent.OWN
    text = json.dumps(realtime.gemini_setup()["tools"])
    assert "$ref" not in text and "anyOf" not in text and "additionalProperties" not in text


def test_every_value_a_live_tool_takes_has_a_type():
    def typed(schema):
        assert schema["type"].isupper(), schema
        for part in (*schema.get("properties", {}).values(), *([schema["items"]] if "items" in schema else [])):
            typed(part)
        if schema["type"] == "ARRAY":
            assert "items" in schema
    for tool in realtime.gemini_setup()["tools"][0]["functionDeclarations"]:
        if "parameters" in tool:
            typed(tool["parameters"])
