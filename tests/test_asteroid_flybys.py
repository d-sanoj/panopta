"""The path of an asteroid passing the Earth, as JPL Horizons is asked for it."""

import asyncio

import pytest

from app.services.feeds import open_space


class Direct:
    async def cached(self, _key, _ttl, loader):
        return await loader()


def test_horizons_gets_every_value_with_a_space_in_quotes(monkeypatch):
    asked = {}

    async def answer(_client, _url, params):
        asked.update(params)
        return {"result": "table"}
    monkeypatch.setattr(open_space, "read_jpl", answer)
    monkeypatch.setattr(open_space, "vector_path", lambda text, moment: [[0, 0, 0], [1, 1, 1]])
    assert len(asyncio.run(open_space.flyby_path(Direct(), "2020 BY", "2027-01-06T12:30:00Z"))) == 2
    assert asked["START_TIME"] == "'2027-01-05 12:30'" and asked["STOP_TIME"] == "'2027-01-07 12:30'"
    assert all(value.startswith("'") and value.endswith("'") for value in map(str, asked.values()) if " " in value)


def test_a_refusal_is_a_readable_failure(monkeypatch):
    async def answer(*_):
        return {"error": "INPUT ERROR", "result": "INPUT ERROR in VLADD"}
    monkeypatch.setattr(open_space, "read_jpl", answer)
    with pytest.raises(open_space.FeedError, match="flyby"):
        asyncio.run(open_space.flyby_path(Direct(), "2020 BY", "2027-01-06T12:30:00Z"))
