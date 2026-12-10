"""The PMTiles v3 reader: tile ids, directories and lookups."""

import gzip
import struct

import httpx
import pytest
import respx

from app.services.feeds.http import FeedError
from app.services.pmtiles import Archive, find, parse_directory, zxy_to_tile_id


def test_tile_ids_follow_the_spec():
    assert zxy_to_tile_id(0, 0, 0) == 0
    assert [zxy_to_tile_id(1, x, y) for x, y in [(0, 0), (0, 1), (1, 1), (1, 0)]] == [1, 2, 3, 4]
    assert zxy_to_tile_id(2, 0, 0) == 5


def varint(value):
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        out.append(byte | (0x80 if value else 0))
        if not value:
            return bytes(out)


def directory(entries):
    """Encode (tile_id, offset, length, run) entries the way PMTiles writes them."""
    data = varint(len(entries))
    last = 0
    for tile_id, *_ in entries:
        data += varint(tile_id - last)
        last = tile_id
    for *_, run in entries:
        data += varint(run)
    for _, _, length, _ in entries:
        data += varint(length)
    previous_end = None
    for tile_id, offset, length, _ in entries:
        data += varint(0 if previous_end == offset else offset + 1)
        previous_end = offset + length
    return data


def test_directory_round_trip_and_runs():
    entries = [(0, 0, 10, 1), (1, 10, 20, 1), (5, 30, 5, 3)]
    parsed = parse_directory(directory(entries))
    assert parsed == entries
    assert find(parsed, 6)[0] == 5  # inside the run of three identical tiles
    assert find(parsed, 9) is None


def archive_bytes(tile=b"MVT-DATA"):
    """A minimal archive with one z0 tile, gzip-compressed everywhere."""
    compressed_tile = gzip.compress(tile)
    root = gzip.compress(directory([(0, 0, len(compressed_tile), 1)]))
    header = bytearray(127)
    header[:7] = b"PMTiles"
    header[7] = 3
    data_offset = 127 + len(root)
    struct.pack_into("<8Q", header, 8, 127, len(root), 0, 0, 0, 0, data_offset, len(compressed_tile))
    struct.pack_into("<BBBBBB", header, 96, 1, 2, 2, 1, 0, 14)
    return bytes(header) + root + compressed_tile


class FakeClient:
    def __init__(self):
        self.http = httpx.AsyncClient()


def ranged(body):
    def answer(request):
        start, end = map(int, request.headers["range"].removeprefix("bytes=").split("-"))
        return httpx.Response(206, content=body[start:end + 1])
    return answer


@respx.mock
async def test_archive_reads_a_tile():
    body = archive_bytes(b"hello tile")
    respx.get("https://tiles.example/a.pmtiles").mock(side_effect=ranged(body + b"\0" * 20000))
    data, compression = await Archive("https://tiles.example/a.pmtiles").tile(FakeClient(), 0, 0, 0)
    assert compression == 2 and gzip.decompress(data) == b"hello tile"


@respx.mock
async def test_archive_reports_missing_tiles_and_bad_hosts():
    body = archive_bytes()
    respx.get("https://tiles.example/a.pmtiles").mock(side_effect=ranged(body + b"\0" * 20000))
    assert (await Archive("https://tiles.example/a.pmtiles").tile(FakeClient(), 3, 1, 1))[0] is None
    respx.get("https://tiles.example/gone.pmtiles").mock(return_value=httpx.Response(410))
    with pytest.raises(FeedError):
        await Archive("https://tiles.example/gone.pmtiles").tile(FakeClient(), 0, 0, 0)
    respx.get("https://tiles.example/html.pmtiles").mock(return_value=httpx.Response(200, html="<html></html>"))
    with pytest.raises(FeedError):
        await Archive("https://tiles.example/html.pmtiles").tile(FakeClient(), 0, 0, 0)
