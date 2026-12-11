"""The PMTiles v3 reader: tile ids, directories and lookups."""

import gzip
import struct

import httpx
import pytest
import respx

from app.services.feeds.http import FeedError
from app.services.pmtiles import Archive, find, parse_directory, zxy_to_tile_id
from app.services.building_mvt import compact, fields, packed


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
    for _tile_id, offset, length, _ in entries:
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


async def test_local_archive_without_network(tmp_path):
    path = tmp_path / "local.pmtiles"
    path.write_bytes(archive_bytes(b"known local tile"))
    data, compression = await Archive(path).tile(None, 0, 0, 0)
    assert compression == 2 and gzip.decompress(data) == b"known local tile"


def test_compact_mvt_keeps_building_parts_and_remaps_values():
    metadata = packed(10, b"irrelevant source record")
    height = b"\x28\x15"
    feature = packed(18, b"\x00\x00\x01\x01") + b"\x18\x03" + packed(34, b"\x09\x02\x02")
    layer = packed(10, b"building_part") + packed(18, feature)
    layer += packed(26, b"sources") + packed(26, b"height") + packed(34, metadata) + packed(34, height)
    result = gzip.decompress(compact(gzip.compress(packed(26, layer) + packed(26, packed(10, b"irrelevant")))))
    drawing = list(fields(result))
    assert len(drawing) == 1
    layer = {tag: value for tag, value, _ in fields(drawing[0][1])}
    assert layer[10] == b"building_part" and layer[26] == b"height" and layer[34] == height
    feature = {tag: value for tag, value, _ in fields(layer[18])}
    assert feature[18] == b"\x00\x00" and feature[34] == b"\x09\x02\x02"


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
