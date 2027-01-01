"""Merging amateur observers' element sets for classified satellites."""

import io
import zipfile
from datetime import UTC, datetime

import httpx
import pytest

from app.services.feeds import orbits
from app.services.feeds.http import FeedError

L2 = "2 90001  97.9000 120.0000 0010000  90.0000 270.0000 14.80000000 10000"


def line1(number, day, year=2026):
    return f"1 {number:05d}U 00000A   {year % 100:02d}{day:012.8f}  .00000000  00000-0  00000-0 0  9990"


def test_epoch_and_newest_set_wins():
    now = datetime(2026, 12, 9, tzinfo=UTC).timestamp()
    assert abs(orbits.tle_epoch(line1(90001, 343.0)) - now) < 1
    older = f"USA 1\n{line1(90001, 330.0)}\n{L2}\n"
    newer = f"USA 1 (new)\n{line1(90001, 342.5)}\n{L2}\n"
    stale = f"OLD\n{line1(90002, 200.0)}\n{L2.replace('90001', '90002')}\n"
    rows = orbits.merge_amateur([older, newer, stale], now)
    assert [element.name for element, _lines in rows] == ["USA 1 (new)"]


def test_nothing_current_is_an_error():
    now = datetime(2026, 12, 9, tzinfo=UTC).timestamp()
    with pytest.raises(FeedError):
        orbits.merge_amateur([f"OLD\n{line1(90002, 100.0)}\n{L2}\n"], now)


class StubClient:
    """Answers the two zip files and runs cached() loaders directly."""

    def __init__(self, files, fail=False):
        self.files, self.fail, self.asked = files, fail, []

    async def read(self, url, **_):
        self.asked.append(url)
        if self.fail:
            raise httpx.ConnectError("offline")
        return self.files[url.rsplit("/", 1)[-1]]

    async def cached(self, _key, _ttl, loader):
        return await loader()


def zipped(name, text):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr(name, text)
    return buffer.getvalue()


def test_loader_reads_zips_caches_and_falls_back(tmp_path, monkeypatch):
    import asyncio
    monkeypatch.setattr(orbits, "CACHE_DIR", tmp_path)
    monkeypatch.setitem(orbits._amateur, "failed", 0.0)
    now = datetime.now(UTC)
    text = f"USA 999\n{line1(90001, now.timetuple().tm_yday + 0.5, now.year)}\n{L2}\n"
    files = {"classfd.zip": zipped("classfd.tle", text), "inttles.zip": zipped("inttles.tle", text)}
    rows = asyncio.run(orbits.amateur_elements(StubClient(files)))
    assert [row[0] for row in rows] == ["USA 999"] and (tmp_path / "classified.tle").exists()
    # Stale cache and a failing server: the disk copy is served and the server is left alone for a while.
    import os
    os.utime(tmp_path / "classified.tle", (0, 0))
    failing = StubClient(files, fail=True)
    assert [row[0] for row in asyncio.run(orbits.amateur_elements(failing))] == ["USA 999"]
    again = StubClient(files, fail=True)
    asyncio.run(orbits.amateur_elements(again))
    assert failing.asked and not again.asked
