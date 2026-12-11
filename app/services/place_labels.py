"""Keyless place names for the globe, from Overture Maps' divisions.

Overture publishes every country, region, county, city, town, village and neighbourhood as a named point
with a prominence rank, in a PMTiles archive (zoom 0-12) beside its buildings. This module reads one tile
of it, keeps only what a map label needs (name, kind, prominence and position) and stores the answer on
disk for a month, so each tile is fetched once. The browser draws the names as real text (labels.js),
which stays sharp at any zoom, unlike names baked into picture tiles.
Licence: ODbL (OpenStreetMap) plus the sources Overture lists for divisions.
"""

import asyncio
import gzip
import json
import math
import re
import struct
import time
from collections import OrderedDict
from pathlib import Path

import httpx

from app.services import overture
from app.services.building_mvt import fields
from app.services.feeds.http import FeedError
from app.services.pmtiles import Archive, decompress

TILES = "https://tiles.overturemaps.org/{release}/divisions.pmtiles"
CACHE_DIR = Path(__file__).resolve().parents[2] / ".cache" / "labels"
FRESH_SECONDS = 30 * 24 * 3600
RELEASE_SECONDS = 24 * 3600
MAX_ZOOM = 12
ATTRIBUTION = "Place names: © OpenStreetMap contributors, Overture Maps Foundation"
# The kinds a map labels, in the order a crowded view gives up last.
KINDS = ("country", "dependency", "region", "macrocounty", "county", "localadmin", "locality", "borough",
         "macrohood", "neighborhood", "microhood")
MAX_PER_TILE = 400
LANGUAGE = re.compile(r"[a-z]{2,3}(-[A-Za-z]{2,4})?")

_release = {"name": None, "checked": 0.0, "archive": None}
_release_lock = asyncio.Lock()
_pending: dict[tuple[str, int, int, int], asyncio.Task] = {}
_memory: OrderedDict = OrderedDict()


async def archive(client):
    """The newest published divisions archive, found once a day the same way as the buildings'."""
    async with _release_lock:
        if _release["archive"] and time.time() - _release["checked"] < RELEASE_SECONDS:
            return _release["archive"]
        last_error = None
        for name in await overture._releases(client):
            candidate = Archive(TILES.format(release=name))
            try:
                await candidate._header(client)
            except (FeedError, httpx.HTTPError, ValueError, OSError) as error:
                last_error = error
                continue
            _release.update(name=name, checked=time.time(), archive=candidate)
            return candidate
        if _release["archive"]:  # keep the release that worked before while the catalog is unreachable
            _release["checked"] = time.time() - RELEASE_SECONDS + 600
            return _release["archive"]
        raise FeedError("Overture's place names are not reachable right now.") from last_error


# How strongly a name claims space, as labels.js ranks it: big kinds first (countries have no prominence),
# then Overture's prominence (0-100), which counts triple among cities and towns.
KIND_RANK = {"country": 900, "dependency": 760, "region": 700, "locality": 400, "borough": 300, "localadmin": 260,
             "macrocounty": 240, "county": 220, "macrohood": 160, "neighborhood": 120, "microhood": 80}


def rank(kind, prominence):
    return KIND_RANK.get(kind, 0) + (3 if kind == "locality" else 1) * (prominence or 0)


def _zigzag(n):
    return (n >> 1) ^ -(n & 1)


def _packed_varints(data):
    out, pos = [], 0
    while pos < len(data):
        value, shift = 0, 0
        while True:
            byte = data[pos]
            pos += 1
            value |= (byte & 127) << shift
            shift += 7
            if byte < 128:
                break
        out.append(value)
    return out


def _value(raw):
    """One MVT Value message as a Python value."""
    for tag, value, whole in fields(raw):
        if tag == 10:  # string
            return value.decode("utf-8", "replace")
        if tag == 17:  # float
            return struct.unpack("<f", whole[-4:])[0]
        if tag == 25:  # double
            return struct.unpack("<d", whole[-8:])[0]
        if tag in (32, 40):  # int64, uint64
            return value
        if tag == 48:  # sint64
            return _zigzag(value)
        if tag == 56:  # bool
            return bool(value)
    return None


def _common_name(props, lang):
    """The place's everyday name in `lang` (Germany, not Deutschland), when Overture has one."""
    raw = props.get("names")
    if not lang or not isinstance(raw, str) or '"common"' not in raw:
        return None
    try:
        common = json.loads(raw).get("common") or {}
    except (ValueError, AttributeError):
        return None
    name = common.get(lang) or common.get(lang.split("-")[0])
    return name.strip() if isinstance(name, str) and name.strip() else None


def decode(body, z, x, y, lang="en"):
    """Label points in one uncompressed division tile: [lon, lat, name, kind, prominence], named in `lang`
    where Overture knows the place's common name in it, else by its local name."""
    labels = []
    for tag, layer, _ in fields(body):
        if tag != 26:  # Tile.layers
            continue
        records = list(fields(layer))
        if next((value for t, value, _ in records if t == 10), None) != b"division":
            continue
        keys = [value.decode() for t, value, _ in records if t == 26]
        values = [_value(value) for t, value, _ in records if t == 34]
        extent = next((value for t, value, _ in records if t == 40), 4096)
        scale = 2 ** z
        for t, feature, _ in records:
            if t != 18:  # Layer.features
                continue
            tags, geometry, kind = [], [], None
            for ft, fv, _ in fields(feature):
                if ft == 18:
                    tags = _packed_varints(fv)
                elif ft == 34:  # Feature.geometry
                    geometry = _packed_varints(fv)
                elif ft == 24:
                    kind = fv
            if kind != 1 or len(geometry) < 3 or geometry[0] & 7 != 1:  # a point: MoveTo(1)
                continue
            props = {keys[tags[i]]: values[tags[i + 1]] for i in range(0, len(tags) - 1, 2)
                     if tags[i] < len(keys) and tags[i + 1] < len(values)}
            name = props.get("@name")
            subtype = props.get("subtype")
            if not isinstance(name, str) or not name.strip() or subtype not in KINDS:
                continue
            name = _common_name(props, lang) or name
            px, py = _zigzag(geometry[1]), _zigzag(geometry[2])
            lon = (x + px / extent) / scale * 360 - 180
            n = math.pi - 2 * math.pi * (y + py / extent) / scale
            lat = math.degrees(math.atan(math.sinh(n)))
            prominence = props.get("@prominence")
            labels.append([round(lon, 5), round(lat, 5), name.strip(), subtype,
                           int(prominence) if isinstance(prominence, (int, float)) else 0])
    labels.sort(key=lambda label: -rank(label[3], label[4]))
    return labels[:MAX_PER_TILE]


def _path(lang, z, x, y):
    return CACHE_DIR / lang / str(z) / str(x) / f"{y}.json.gz"


async def _fetch(client, z, x, y, lang, path):
    source = await archive(client)
    try:
        data, compression = await source.tile(client, z, x, y)
    except FeedError as error:
        raise FeedError("Overture's place names did not answer; try again in a minute.") from error
    labels = []
    if data:
        try:
            labels = await asyncio.to_thread(lambda: decode(decompress(data, compression), z, x, y, lang))
        except (ValueError, IndexError, OSError, struct.error, gzip.BadGzipFile) as error:
            raise FeedError("A place-name tile could not be read.") from error
    body = gzip.compress(json.dumps(labels, ensure_ascii=False, separators=(",", ":")).encode(), 6)

    def save():
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_suffix(".tmp")
        temp.write_bytes(body)
        temp.replace(path)

    try:
        await asyncio.to_thread(save)
    except OSError:
        pass  # a read-only disk only costs a refetch
    return body


async def tile(client, z, x, y, lang="en"):
    """Gzip-compressed JSON list of the tile's labels, named in `lang` (a language code such as en or pt-BR)."""
    if not (0 <= z <= MAX_ZOOM and 0 <= x < 2 ** z and 0 <= y < 2 ** z):
        raise FeedError("That place-name tile does not exist.")
    if not LANGUAGE.fullmatch(lang or ""):
        raise FeedError("That language code is not one a place name can be given in.")
    key = (lang, z, x, y)
    if key in _memory:
        _memory.move_to_end(key)
        return _memory[key]
    path = _path(lang, z, x, y)
    try:
        if time.time() - path.stat().st_mtime < FRESH_SECONDS:
            body = path.read_bytes()
            _remember(key, body)
            return body
    except OSError:
        pass
    if key not in _pending:
        _pending[key] = asyncio.create_task(_fetch(client, z, x, y, lang, path))
    try:
        body = await asyncio.shield(_pending[key])
    except FeedError:
        if path.exists():  # an old copy beats no names while the host is down
            return path.read_bytes()
        raise
    finally:
        if _pending.get(key) and _pending[key].done():
            _pending.pop(key, None)
    _remember(key, body)
    return body


def _remember(key, body):
    _memory[key] = body
    if len(_memory) > 512:
        _memory.popitem(last=False)
