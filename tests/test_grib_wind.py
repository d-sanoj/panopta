"""The GRIB2 reader and the GFS wind feed: fields are written with a small encoder here (both packings the
reader supports) and must decode back exactly; the feed picks the newest run, falls back and caches."""

import asyncio
import json
import struct
from datetime import UTC, datetime

import httpx
import pytest
import respx

from app.services.feeds import grib, wind
from app.services.feeds.grib import GribError, read_fields
from app.services.feeds.http import FeedClient, FeedError


# --- A minimal GRIB2 writer ---------------------------------------------------------------------------
def signed(value, width):
    """Sign and magnitude, as GRIB2 stores negative integers."""
    return (1 << (width * 8 - 1)) | -value if value < 0 else value


class Bits:
    def __init__(self):
        self.value, self.length = 0, 0

    def put(self, value, bits):
        assert 0 <= value < (1 << bits) or bits == 0
        self.value = (self.value << bits) | value
        self.length += bits

    def align(self):
        pad = -self.length % 8
        self.put(0, pad)

    def bytes(self):
        self.align()
        return self.value.to_bytes(self.length // 8, "big") if self.length else b""


def section(number, body, length=None):
    content = bytes([number]) + body
    total = length or len(content) + 4
    content = content + bytes(total - 4 - len(content))
    return struct.pack(">I", total) + content


def grid_section(ni, nj, la1, lo1, la2, lo2, template=0, scan=0):
    body = bytearray(68)  # section bytes 5..72
    body[12 - 5:14 - 5] = struct.pack(">H", template)
    body[30 - 5:38 - 5] = struct.pack(">II", ni, nj)
    body[46 - 5:54 - 5] = struct.pack(">II", signed(round(la1 * 1e6), 4), signed(round(lo1 * 1e6), 4))
    body[55 - 5:63 - 5] = struct.pack(">II", signed(round(la2 * 1e6), 4), signed(round(lo2 * 1e6), 4))
    body[71 - 5] = scan
    return section(3, bytes(body))


def product_section(category, number):
    body = bytearray(29)
    body[9 - 5], body[10 - 5] = category, number
    return section(4, bytes(body))


def simple_packing(values, reference, binary_scale, decimal_scale, bits):
    """Template 5.0: raw integers so that value = (R + raw * 2^E) / 10^D."""
    raw = [round((value * 10 ** decimal_scale - reference) / 2 ** binary_scale) for value in values]
    sec5 = bytearray(16)
    sec5[0:4] = struct.pack(">I", len(values))
    sec5[9 - 5:11 - 5] = struct.pack(">H", 0)
    sec5[11 - 5:15 - 5] = struct.pack(">f", reference)
    sec5[15 - 5:17 - 5] = struct.pack(">H", signed(binary_scale, 2))
    sec5[17 - 5:19 - 5] = struct.pack(">H", signed(decimal_scale, 2))
    sec5[19 - 5] = bits
    stream = Bits()
    for value in raw:
        stream.put(value, bits)
    return len(values), bytes(sec5), stream.bytes()


def complex_packing(integers, order, group_lengths, extra=2, missing=0):
    """Template 5.3 (complex packing with spatial differencing) of whole numbers, R = 0, E = D = 0."""
    count = len(integers)
    if order == 1:
        diffs = [integers[0]] + [integers[i] - integers[i - 1] for i in range(1, count)]
        firsts = integers[:1]
    else:
        diffs = integers[:2] + [integers[i] - 2 * integers[i - 1] + integers[i - 2] for i in range(2, count)]
        firsts = integers[:2]
    minimum = min(diffs[order:])
    stored = [0] * order + [d - minimum for d in diffs[order:]]
    assert sum(group_lengths) == count
    groups, start = [], 0
    for length in group_lengths:
        chunk = stored[start:start + length]
        reference = min(chunk)
        width = max(value - reference for value in chunk).bit_length()
        groups.append((reference, width, length, [value - reference for value in chunk]))
        start += length
    bits = max(1, max(g[0] for g in groups).bit_length())
    width_bits = max(1, max(g[1] for g in groups).bit_length())
    length_reference = min(group_lengths)
    length_bits = max(1, max(length - length_reference for length in group_lengths).bit_length())
    sec5 = bytearray(44)
    put = lambda offset, data: sec5.__setitem__(slice(offset - 5, offset - 5 + len(data)), data)
    put(5, struct.pack(">I", count))
    put(9, struct.pack(">H", 3))
    put(11, struct.pack(">f", 0.0))
    put(15, struct.pack(">H", 0))
    put(17, struct.pack(">H", 0))
    sec5[19 - 5] = bits
    sec5[22 - 5] = missing
    put(31, struct.pack(">I", len(groups)))
    sec5[35 - 5], sec5[36 - 5] = 0, width_bits
    put(37, struct.pack(">I", length_reference))
    sec5[41 - 5] = 1
    put(42, struct.pack(">I", group_lengths[-1]))
    sec5[46 - 5], sec5[47 - 5], sec5[48 - 5] = length_bits, order, extra
    stream = Bits()
    for first in firsts:
        stream.put(signed(first, extra), extra * 8)
    stream.put(signed(minimum, extra), extra * 8)
    for reference, *_ in groups:
        stream.put(reference, bits)
    stream.align()
    for _, width, *_ in groups:
        stream.put(width, width_bits)
    stream.align()
    for *_, length, _ in groups:
        stream.put(length - length_reference, length_bits)
    stream.align()
    for _, width, _, values in groups:
        for value in values:
            stream.put(value, width)
    return count, bytes(sec5), stream.bytes()


def message(grid, parameter, packed, bitmap=255, edition=2):
    count, sec5_body, data = packed
    sec5 = section(5, sec5_body)
    sec6 = section(6, bytes([bitmap]))
    sec7 = section(7, data)
    body = section(1, bytes(16)) + grid + product_section(*parameter) + sec5 + sec6 + sec7 + b"7777"
    total = 16 + len(body)
    return b"GRIB" + bytes(2) + bytes([0, edition]) + struct.pack(">Q", total) + body


GRID = dict(ni=4, nj=3, la1=90, lo1=0, la2=-90, lo2=270)


# --- The reader ---------------------------------------------------------------------------------------
def test_signed_and_bit_reader():
    assert grib._signed(0x8000_0005, 4) == -5 and grib._signed(5, 4) == 5
    reader = grib.BitReader(bytes([0b1011_0011, 0xFF]))
    assert reader.read(3) == 0b101 and reader.read(0) == 0
    reader.align()
    assert reader.read(8) == 0xFF
    with pytest.raises(GribError):
        reader.read(1)


def test_simple_packing_round_trip_with_negative_grid_corners():
    values = [250.0 + 0.5 * i for i in range(12)]
    data = message(grid_section(4, 3, 89.5, -180, -89.5, 90), (0, 0), simple_packing(values, 250.0, -1, 0, 8))
    [(grid, decoded)] = read_fields(b"junk before" + data)
    assert grid == {"ni": 4, "nj": 3, "la1": 89.5, "lo1": -180, "la2": -89.5, "lo2": 90, "parameter": (0, 0)}
    assert decoded == values


@pytest.mark.parametrize("order", [1, 2])
def test_complex_packing_with_spatial_differencing(order):
    integers = [10, 12, 15, 15, 15, 14, 9, -3, -3, 0, 4, 30]
    packed = complex_packing(integers, order, [3, 4, 5])
    [(_, decoded)] = read_fields(message(grid_section(**GRID), (2, 2), packed))
    assert decoded == [float(value) for value in integers]


def test_constant_group_has_zero_width():
    integers = [5, 5, 5, 5, 7, 9, 11, 13, 13, 13, 13, 13]
    [(_, decoded)] = read_fields(message(grid_section(**GRID), (2, 3), complex_packing(integers, 1, [4, 4, 4])))
    assert decoded == [float(value) for value in integers]


def test_several_messages_in_one_file():
    u = message(grid_section(**GRID), (2, 2), simple_packing([1.0] * 12, 0.0, 0, 0, 4))
    v = message(grid_section(**GRID), (2, 3), simple_packing([2.0] * 12, 0.0, 0, 0, 4))
    assert [grid["parameter"] for grid, _ in read_fields(u + v)] == [(2, 2), (2, 3)]


@pytest.mark.parametrize(("change", "words"), [
    (dict(edition=1), "edition 2"),
    (dict(bitmap=0), "Bitmaps"),
    (dict(grid=grid_section(**GRID, template=40)), "Grid template 40"),
    (dict(grid=grid_section(**GRID, scan=0b1000_0000)), "scanning"),
])
def test_unsupported_files_are_refused(change, words):
    args = dict(grid=grid_section(**GRID), parameter=(2, 2), packed=simple_packing([1.0] * 12, 0.0, 0, 0, 4))
    args.update(change)
    with pytest.raises(GribError, match=words):
        read_fields(message(**args))


def test_unsupported_packing_is_refused():
    count, sec5, data = simple_packing([1.0] * 12, 0.0, 0, 0, 4)
    sec5 = sec5[:4] + struct.pack(">H", 40) + sec5[6:]  # template 5.40 (JPEG 2000)
    with pytest.raises(GribError, match="5.40"):
        read_fields(message(grid_section(**GRID), (2, 2), (count, sec5, data)))
    with pytest.raises(GribError, match="Missing-value"):
        read_fields(message(grid_section(**GRID), (2, 2), complex_packing(list(range(12)), 1, [6, 6], missing=1)))
    with pytest.raises(GribError, match="order 3"):
        count, sec5, data = complex_packing(list(range(12)), 1, [6, 6])
        sec5 = bytearray(sec5)
        sec5[47 - 5] = 3
        read_fields(message(grid_section(**GRID), (2, 2), (count, bytes(sec5), data)))


def test_truncated_data_is_an_error():
    count, sec5, data = simple_packing([1.0] * 12, 0.0, 0, 0, 8)
    with pytest.raises(GribError, match="ended early"):
        read_fields(message(grid_section(**GRID), (2, 2), (count, sec5, data[:5])))


# --- The GFS wind feed --------------------------------------------------------------------------------
def gfs_file(overlay="none"):
    parts = [message(grid_section(**GRID), (2, 2), simple_packing([float(i) for i in range(12)], 0.0, 0, 0, 8)),
             message(grid_section(**GRID), (2, 3), simple_packing([-1.0] * 12, -1.0, 0, 0, 1))]
    if overlay == "temperature":
        parts.append(message(grid_section(**GRID), (0, 0), simple_packing([273.15 + 20] * 12, 293.0, -4, 0, 8)))
    if overlay == "pressure":
        parts.append(message(grid_section(**GRID), (3, 1), simple_packing([101300.0] * 12, 101300.0, 0, 0, 1)))
    return b"".join(parts)


def test_candidates_are_newest_first_on_three_hour_steps():
    now = datetime(2026, 12, 10, 13, 40, tzinfo=UTC)
    runs = list(wind.candidates(now))
    assert runs[0] == (datetime(2026, 12, 10, 12, tzinfo=UTC), 3)
    assert runs[1] == (datetime(2026, 12, 10, 6, tzinfo=UTC), 9)
    assert len(runs) == 5 and all(hour % 3 == 0 for _, hour in runs)


@pytest.mark.parametrize("overlay", ["none", "temperature", "pressure"])
def test_to_grid(overlay):
    run = datetime(2026, 12, 10, 12, tzinfo=UTC)
    grid = wind.to_grid(gfs_file(overlay), run, 3, overlay)
    assert (grid["nx"], grid["ny"], grid["dx"], grid["dy"]) == (4, 3, 90, 90)
    assert grid["u"][:3] == [0.0, 1.0, 2.0] and set(grid["v"]) == {-1.0}
    assert grid["valid"] == "2026-12-10T15:00:00+00:00"
    if overlay == "temperature":
        assert set(grid["scalar"]) == {20.0}
    elif overlay == "pressure":
        assert set(grid["scalar"]) == {1013.0}
    else:
        assert grid["scalar"] is None


def test_to_grid_needs_both_components():
    only_u = message(grid_section(**GRID), (2, 2), simple_packing([1.0] * 12, 0.0, 0, 0, 4))
    with pytest.raises(GribError, match="U and V"):
        wind.to_grid(only_u, datetime.now(UTC), 0)


def test_global_wind_falls_back_to_an_older_run_and_caches(tmp_path, monkeypatch):
    monkeypatch.setattr(wind, "CACHE", tmp_path / "gfs-wind.json")

    async def run():
        client = FeedClient()
        with respx.mock(assert_all_mocked=True) as router:
            route = router.get(url__startswith=wind.FILTER).mock(side_effect=[
                httpx.Response(404, text="not yet"),            # the newest run is not out
                httpx.Response(200, content=b"<html>busy</html>"),  # an HTML page instead of GRIB
                httpx.Response(200, content=gfs_file()),
            ])
            grid = await wind.global_wind(client)
            assert route.call_count == 3
            again = await wind.global_wind(client)  # served from memory
            assert route.call_count == 3
        await client.http.aclose()
        return grid, again

    grid, again = asyncio.run(run())
    assert grid == again and grid["nx"] == 4
    saved = json.loads((tmp_path / "gfs-wind.json").read_text())
    assert saved["grid"]["u"] == grid["u"]


def test_global_wind_uses_the_disk_copy_when_fresh_and_when_every_run_fails(tmp_path, monkeypatch):
    cache = tmp_path / "gfs-wind.json"
    monkeypatch.setattr(wind, "CACHE", cache)
    cache.write_text(json.dumps({"saved": 0, "grid": {"stale": True}}))  # old, so a download is tried

    async def run():
        client = FeedClient()
        with respx.mock(assert_all_mocked=True) as router:
            router.get(url__startswith=wind.FILTER).mock(return_value=httpx.Response(503))
            stale = await wind.global_wind(client)
        await client.http.aclose()
        return stale

    assert asyncio.run(run()) == {"stale": True}

    cache.unlink()

    async def nothing():
        client = FeedClient()
        with respx.mock(assert_all_mocked=True) as router:
            router.get(url__startswith=wind.FILTER).mock(return_value=httpx.Response(503))
            with pytest.raises(FeedError, match="unavailable"):
                await wind.global_wind(client)
        await client.http.aclose()

    asyncio.run(nothing())
