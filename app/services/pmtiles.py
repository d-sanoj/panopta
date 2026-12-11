"""Read single tiles from a remote PMTiles v3 archive with HTTP range requests.

A PMTiles file is one large object: a 127-byte header, a compressed root directory, optional leaf
directories and the tile data. Finding a tile takes at most two directory reads, and directories are
small and shared by many tiles, so they are kept in memory. Spec: github.com/protomaps/PMTiles.
"""

import asyncio
import gzip
import struct
from collections import OrderedDict
from pathlib import Path

import httpx

from app.services.feeds.http import FeedError

HEADER_BYTES = 127
MAX_DIRECTORY = 4_000_000
MAX_TILE = 6_000_000


def zxy_to_tile_id(z, x, y):
    """Tile id along the Hilbert curve, as the spec defines it."""
    if z > 31:
        raise ValueError("zoom too large")
    base = ((1 << (2 * z)) - 1) // 3  # tiles in all lower zooms
    n = 1 << z
    d = 0
    rx = ry = 0
    s = n >> 1
    tx, ty = x, y
    while s > 0:
        rx = 1 if tx & s else 0
        ry = 1 if ty & s else 0
        d += s * s * ((3 * rx) ^ ry)
        # Rotate the quadrant so the curve stays continuous.
        if ry == 0:
            if rx == 1:
                tx = s - 1 - tx
                ty = s - 1 - ty
            tx, ty = ty, tx
        s >>= 1
    return base + d


def _varint(data, position):
    value = shift = 0
    while True:
        if position >= len(data):
            raise ValueError("truncated directory")
        byte = data[position]
        position += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, position
        shift += 7
        if shift > 63:
            raise ValueError("varint too long")


def parse_directory(data):
    """List of (tile_id, offset, length, run_length) entries."""
    count, position = _varint(data, 0)
    if count > 2_000_000:
        raise ValueError("directory too large")
    ids, runs, lengths, offsets = [], [], [], []
    last = 0
    for _ in range(count):
        delta, position = _varint(data, position)
        last += delta
        ids.append(last)
    for _ in range(count):
        value, position = _varint(data, position)
        runs.append(value)
    for _ in range(count):
        value, position = _varint(data, position)
        lengths.append(value)
    for index in range(count):
        value, position = _varint(data, position)
        # Zero means "right after the previous entry", which keeps clustered archives compact.
        offsets.append(offsets[index - 1] + lengths[index - 1] if value == 0 and index > 0 else value - 1)
    return list(zip(ids, offsets, lengths, runs, strict=True))


def find(entries, tile_id):
    low, high = 0, len(entries) - 1
    while low <= high:
        middle = (low + high) // 2
        if entries[middle][0] < tile_id:
            low = middle + 1
        elif entries[middle][0] > tile_id:
            high = middle - 1
        else:
            return entries[middle]
    # The entry just before may be a run of identical tiles (or a leaf directory, run length 0).
    if high >= 0:
        entry = entries[high]
        if entry[3] == 0 or tile_id - entry[0] < entry[3]:
            return entry
    return None


def decompress(data, kind):
    if kind in (0, 1):  # unknown or none
        return data
    if kind == 2:
        return gzip.decompress(data)
    raise FeedError("The tile archive uses a compression this server cannot read.")


class Archive:
    def __init__(self, url):
        self.url = url
        self.header = None
        self.directories = OrderedDict()
        self._lock = asyncio.Lock()

    async def _range(self, client, offset, length, limit):
        if offset < 0 or length <= 0 or length > limit:
            raise FeedError("The tile archive asked for an implausible read.")
        if isinstance(self.url, Path):
            def read():
                with self.url.open("rb") as stream:
                    stream.seek(offset)
                    return stream.read(length)

            data = await asyncio.to_thread(read)
            if len(data) != length and (offset != 0 or len(data) < HEADER_BYTES):
                raise FeedError("The local building archive returned a short read.")
            return data
        end = offset + length - 1
        response = await client.http.get(self.url, headers={"Range": f"bytes={offset}-{end}"}, timeout=20)
        if response.status_code == 429:
            raise FeedError("The building tile host is rate limiting requests. Try again shortly.")
        if response.status_code in (404, 410):
            raise FeedError("This building tile release is no longer published.")
        if response.status_code != 206:
            raise FeedError(f"The building tile host answered {response.status_code}.")
        if len(response.content) != length:
            raise FeedError("The building tile host returned a short read.")
        return response.content

    async def _header(self, client):
        async with self._lock:
            if self.header:
                return self.header
            data = await self._range(client, 0, 16384, 16384)
            if data[:7] != b"PMTiles" or data[7] != 3:
                raise FeedError("The building tile host did not return a PMTiles v3 archive.")
            (root_offset, root_length, _meta_offset, _meta_length, leaf_offset, _leaf_length, data_offset,
             _data_length) = struct.unpack_from("<8Q", data, 8)
            internal, tile_compression, tile_type, min_zoom, max_zoom = struct.unpack_from("<x2B B 2B", data, 96)
            if tile_type != 1:
                raise FeedError("The building archive does not hold vector tiles.")
            root = decompress(data[root_offset:root_offset + root_length], internal) \
                if root_offset + root_length <= len(data) else None
            if root is None:
                root = decompress(await self._range(client, root_offset, root_length, MAX_DIRECTORY), internal)
            self.header = {"internal": internal, "tiles": tile_compression, "leaf": leaf_offset, "data": data_offset,
                           "min_zoom": min_zoom, "max_zoom": max_zoom, "root": parse_directory(root)}
            return self.header

    async def _directory(self, client, offset, length):
        key = (offset, length)
        if key in self.directories:
            self.directories.move_to_end(key)
            return self.directories[key]
        header = self.header
        data = decompress(await self._range(client, header["leaf"] + offset, length, MAX_DIRECTORY), header["internal"])
        entries = parse_directory(data)
        self.directories[key] = entries
        if len(self.directories) > 96:
            self.directories.popitem(last=False)
        return entries

    async def tile(self, client, z, x, y):
        """The tile's bytes as stored (still compressed), and the compression kind; None when absent."""
        try:
            header = await self._header(client)
            if not header["min_zoom"] <= z <= header["max_zoom"]:
                return None, header["tiles"]
            tile_id = zxy_to_tile_id(z, x, y)
            entries = header["root"]
            for _depth in range(4):
                entry = find(entries, tile_id)
                if entry is None:
                    return None, header["tiles"]
                _id, offset, length, run = entry
                if run:
                    return await self._range(client, header["data"] + offset, length, MAX_TILE), header["tiles"]
                entries = await self._directory(client, offset, length)
            raise FeedError("The building archive's directories nest too deeply.")
        except httpx.HTTPError as error:
            raise FeedError("The building tile host did not answer.") from error
        except (ValueError, struct.error, OSError) as error:
            raise FeedError("The building tile archive could not be read.") from error
