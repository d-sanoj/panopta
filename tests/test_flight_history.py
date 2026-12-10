"""Flight history: parsing feed rows, storing without repeats, querying tracks and the near filter."""

import asyncio
import time

import pytest

from app.services import flight_history as fh
from app.services.feeds.http import FeedError


@pytest.fixture(autouse=True)
def fresh_db(tmp_path, monkeypatch):
    monkeypatch.setattr(fh, "DB_PATH", tmp_path / "history.sqlite3")
    monkeypatch.setattr(fh, "_db", None)
    yield
    if fh._db is not None:
        fh._db.close()


def test_rows_from_adsb_and_opensky():
    rows = fh.rows_from_adsb([
        {"hex": "ABC123", "lat": 41.9, "lon": -87.9, "alt_baro": 3500, "gs": 180, "track": 90, "flight": "UAL1 ", "seen_pos": 2},
        {"hex": "abc124", "lat": 41.9, "lon": -87.9, "alt_baro": "ground"},
        {"hex": "bad", "lat": 1, "lon": 1}, {"hex": "abc125"}], now=1000)
    assert rows[0][:5] == ("abc123", 998, 41.9, -87.9, 3500) and rows[0][7] == "UAL1"
    assert rows[1][4] == 0 and len(rows) == 2
    sky = fh.rows_from_opensky([["a1b2c3", "DLH400 ", "DE", 990, 995, 8.5, 50.0, 10000.0, False, 250.0, 270.0, 0, None, 10100.0]])
    assert sky[0][0] == "a1b2c3" and sky[0][1] == 990 and sky[0][4] == 32808 and sky[0][5] == pytest.approx(486.0, abs=0.1)


NOW = int(time.time()) - 3600  # recent: older fixes are pruned (48 h)


def test_store_ignores_repeats_and_query_returns_tracks():
    fixes = [("abc123", NOW + 30 * i, 41.9 + 0.01 * i, -87.9, 3000 + 100 * i, 200.0, 90.0, "UAL1", "adsb.lol") for i in range(10)]
    assert fh._store(fixes) == 10
    assert fh._store(fixes) == 0
    found = asyncio.run(fh.tracks(-88.5, 41.5, -87.3, 42.4, NOW, NOW + 300))
    assert len(found["aircraft"]) == 1 and found["aircraft"][0]["call"] == "UAL1"
    assert [p[0] for p in found["aircraft"][0]["points"]][:3] == [NOW, NOW + 30, NOW + 60]


def test_near_filter_and_limits():
    fh._store([("aaa111", NOW, 41.98, -87.90, 0, 0.0, 0.0, "AAL1", "adsb.lol"),   # at O'Hare
               ("bbb222", NOW, 42.30, -87.40, 30000, 450.0, 0.0, "DAL2", "adsb.lol")])  # far away
    near = asyncio.run(fh.tracks(-88.5, 41.5, -87.3, 42.4, NOW - 100, NOW + 100, (41.978, -87.905, 5)))
    assert [item["call"] for item in near["aircraft"]] == ["AAL1"]
    with pytest.raises(FeedError):
        asyncio.run(fh.tracks(-88.5, 41.5, -87.3, 42.4, 0, 7 * 3600))
