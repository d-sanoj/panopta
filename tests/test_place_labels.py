"""Place-name tiles (app/services/place_labels.py): decoding Overture's division points, naming them in the
asked language, ranking them, caching them on disk, surviving upstream trouble, and the route."""

import gzip
import json
import math
from types import SimpleNamespace

import pytest

from app.services import place_labels, places
from app.services.building_mvt import packed, varint
from app.services.feeds.http import FeedError


def zigzag(n):
    return (n << 1) ^ (n >> 63)


def string_value(text):
    return packed(10, text.encode())


def int_value(n):
    return varint(32) + varint(n)  # Value.int_value (field 4, varint)


def feature(tags, geometry, kind=1):
    body = packed(18, b"".join(varint(t) for t in tags)) + varint(24) + varint(kind)
    return packed(18, body + packed(34, b"".join(varint(g) for g in geometry)))


def tile(places, layer_name=b"division", extent=4096):
    """An MVT tile with one layer of points: each place is (px, py, {key: value})."""
    keys, values, features = [], [], b""
    for px, py, props in places:
        tags = []
        for key, value in props.items():
            if key not in keys:
                keys.append(key)
            encoded = string_value(value) if isinstance(value, str) else int_value(value)
            if encoded not in values:
                values.append(encoded)
            tags += [keys.index(key), values.index(encoded)]
        features += feature(tags, [9, zigzag(px), zigzag(py)])
    layer = packed(10, layer_name) + features + b"".join(packed(26, k.encode()) for k in keys) \
        + b"".join(packed(34, v) for v in values) + varint(40) + varint(extent) + varint(120) + varint(2)
    return packed(26, layer)


LONDON = {"@name": "London", "subtype": "locality", "@prominence": 99,
          "names": json.dumps({"primary": "London", "common": {"fr": "Londres", "pt-BR": "Londres BR"}})}
GERMANY = {"@name": "Deutschland", "subtype": "country", "names": json.dumps({"common": {"en": "Germany"}})}
VILLAGE = {"@name": "Hedsor", "subtype": "neighborhood", "@prominence": 3}


def test_decode_reads_points_names_kinds_and_positions():
    body = tile([(2048, 2048, LONDON), (0, 0, VILLAGE), (100, 100, {"@name": "Nowhere", "subtype": "river"}),
                 (10, 10, {"subtype": "locality"}), (20, 20, {"@name": "  ", "subtype": "locality"})])
    labels = place_labels.decode(body, 1, 0, 0, "en")
    assert [label[2] for label in labels] == ["London", "Hedsor"]  # unlabelled kinds and blank names dropped
    lon, lat, _, kind, prominence = labels[0]
    assert (lon, kind, prominence) == (-90.0, "locality", 99)
    assert math.isclose(lat, 66.51326, abs_tol=1e-4)  # the middle of tile 1/0/0 in Web Mercator
    assert labels[1][:2] == [-180.0, 85.05113]


@pytest.mark.asyncio
async def test_reverse_addresses_uses_overture_when_photon_is_down(feed, monkeypatch):
    z = places.ADDRESS_ZOOM
    center = 2 ** (z - 1)
    body = tile([(0, 0, {"number": "42", "street": "Main Street", "postal_city": "Example", "country": "US"})],
                layer_name=b"address")

    async def address_tile(client, zoom, x, y):
        assert zoom == z
        return (gzip.compress(body), 2) if (x, y) == (center, center) else (None, 2)

    async def photon_down(*args):
        raise FeedError("Photon unavailable")

    monkeypatch.setattr(places.ADDRESS_TILES, "tile", address_tile)
    monkeypatch.setattr(places, "photon_addresses", photon_down)
    matches = await places.reverse_addresses(feed, 0.0001, -0.0001)
    assert len(matches) == 1
    assert matches[0].properties["address"] == "42 Main Street"
    assert matches[0].properties["source"] == "Overture Maps"


def test_names_follow_the_language_and_fall_back_to_the_local_name():
    body = tile([(1, 1, LONDON), (2, 2, GERMANY)])
    names = lambda lang: {label[2] for label in place_labels.decode(body, 0, 0, 0, lang)}
    assert names("en") == {"London", "Germany"}
    assert names("fr") == {"Londres", "Deutschland"}
    assert names("pt-BR") == {"Londres BR", "Deutschland"}
    assert names("de") == {"London", "Deutschland"}
    broken = tile([(1, 1, {**GERMANY, "names": "{not json"})])
    assert place_labels.decode(broken, 0, 0, 0, "en")[0][2] == "Deutschland"


def test_countries_rank_first_then_cities_by_prominence():
    body = tile([(1, 1, VILLAGE), (2, 2, {"@name": "Town", "subtype": "locality", "@prominence": 20}),
                 (3, 3, GERMANY), (4, 4, LONDON)])
    assert [label[2] for label in place_labels.decode(body, 0, 0, 0, "en")] == ["Germany", "London", "Town", "Hedsor"]
    assert place_labels.rank("country", 0) > place_labels.rank("locality", 99) - 100


def test_other_layers_and_non_points_are_ignored():
    assert place_labels.decode(tile([(1, 1, LONDON)], layer_name=b"division_area"), 0, 0, 0) == []


class FakeArchive:
    def __init__(self, answer):
        self.answer, self.calls = answer, 0

    async def tile(self, _client, z, x, y):
        self.calls += 1
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


@pytest.fixture
def labels_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(place_labels, "CACHE_DIR", tmp_path)
    place_labels._memory.clear()
    place_labels._pending.clear()
    yield tmp_path
    place_labels._memory.clear()


def use(monkeypatch, archive):
    async def archive_for(_client):
        return archive
    monkeypatch.setattr(place_labels, "archive", archive_for)


async def test_tile_is_fetched_once_then_served_from_memory_and_disk(labels_cache, monkeypatch):
    source = FakeArchive((gzip.compress(tile([(1, 1, LONDON)])), 2))
    use(monkeypatch, source)
    body = await place_labels.tile(SimpleNamespace(), 3, 4, 2, "fr")
    assert json.loads(gzip.decompress(body))[0][2] == "Londres"
    assert await place_labels.tile(SimpleNamespace(), 3, 4, 2, "fr") == body and source.calls == 1
    place_labels._memory.clear()
    assert await place_labels.tile(SimpleNamespace(), 3, 4, 2, "fr") == body and source.calls == 1
    assert (labels_cache / "fr" / "3" / "4" / "2.json.gz").exists()


async def test_empty_tiles_and_bad_requests(labels_cache, monkeypatch):
    use(monkeypatch, FakeArchive((None, 2)))
    assert json.loads(gzip.decompress(await place_labels.tile(SimpleNamespace(), 2, 1, 1))) == []
    with pytest.raises(FeedError, match="does not exist"):
        await place_labels.tile(SimpleNamespace(), 13, 0, 0)
    with pytest.raises(FeedError, match="does not exist"):
        await place_labels.tile(SimpleNamespace(), 2, 4, 0)
    with pytest.raises(FeedError, match="language"):
        await place_labels.tile(SimpleNamespace(), 2, 1, 1, "../etc")


async def test_upstream_trouble_is_readable_and_an_old_copy_wins(labels_cache, monkeypatch):
    use(monkeypatch, FakeArchive(FeedError("The building tile host answered 500.")))
    with pytest.raises(FeedError, match="place names did not answer"):
        await place_labels.tile(SimpleNamespace(), 4, 8, 5)
    old = labels_cache / "en" / "4" / "8" / "6.json.gz"
    old.parent.mkdir(parents=True)
    old.write_bytes(gzip.compress(b"[]"))
    import os
    os.utime(old, (0, 0))  # stale, so it is refetched, but kept when the refetch fails
    assert await place_labels.tile(SimpleNamespace(), 4, 8, 6) == old.read_bytes()
    use(monkeypatch, FakeArchive((b"\x00garbage", 2)))
    with pytest.raises(FeedError, match="could not be read"):
        await place_labels.tile(SimpleNamespace(), 4, 8, 7)


def test_route(app_with, monkeypatch):
    client = app_with()
    seen = []

    async def answer(_client, z, x, y, lang="en"):
        seen.append((z, x, y, lang))
        return gzip.compress(b'[[-0.1,51.5,"London","locality",99]]')
    monkeypatch.setattr(place_labels, "tile", answer)
    reply = client.get("/api/v1/labels/6/31/21", params={"lang": "fr"})
    assert reply.json() == [[-0.1, 51.5, "London", "locality", 99]] and seen[-1] == (6, 31, 21, "fr")
    assert reply.headers["x-attribution"].isascii() and "max-age" in reply.headers["cache-control"]
    assert client.get("/api/v1/labels/6/31/21").status_code == 200 and seen[-1][3] == "en"
    assert client.get("/api/v1/labels/2/4/0").status_code == 422
    assert client.get("/api/v1/labels/13/0/0").status_code == 422
    assert client.get("/api/v1/labels/2/1/1", params={"lang": "x/../y"}).status_code == 422

    async def down(*_args, **_kwargs):
        raise FeedError("Overture's place names are not reachable right now.")
    monkeypatch.setattr(place_labels, "tile", down)
    assert client.get("/api/v1/labels/2/1/1").json()["detail"] == "Overture's place names are not reachable right now."
