"""The hourly cap on paid voice sessions."""

import pytest

from app.services import realtime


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


def test_voice_gets_every_assistant_tool():
    names = {tool[0] for tool in realtime.TOOLS}
    assert {"analyst_query", "find_features", "fly_to_place"} <= names
