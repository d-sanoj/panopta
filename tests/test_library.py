"""The Data Library (services/library.py): the checks of an entry, your own entries, layers made from entries, and the
dataset adapters (ArcGIS paging, GeoJSON, GeoJSON lines, CSV, JSON records, GeoParquet with range-read footers
and a partitioned bucket)."""

import io
import json
import os
import struct

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from app.services import library
from app.services.feeds.http import FeedError
from feedkit import answer, run, valid


async def load(feed, item, lat, lon):
    return await library.load_features(item, feed, lat, lon)  # the entry comes first; run() passes the client first


def entry(**changes):
    """A usable data entry with these fields changed; a field set to None is left out."""
    base = {"id": "test-entry", "type": "data", "group": "infrastructure", "title": "Test points", "provider": "Test provider",
            "format": "geojson", "url": "https://data.example/points.geojson",
            "licence": "CC BY 4.0", "licence_url": "https://creativecommons.org/licenses/by/4.0/", "credit": "© Test provider",
            "label": "name", "fields": ["kind"], "color": "#ff8800"}
    return {key: value for key, value in {**base, **changes}.items() if value is not None}


def tiles(**changes):
    return entry(**{"type": "tiles", "url": "https://t.example/{z}/{x}/{y}.png", "format": None, "label": None, "fields": None, **changes})


# --- what an entry says --------------------------------------------------------------------------

def test_a_good_entry_has_no_problems():
    assert library.check_entry(entry()) == []
    assert library.check_entry(tiles(zoom=[2, 18], overview={"url": "https://o.example/{z}/{y}/{x}", "zoom": [0, 9]})) == []
    assert library.check_entry(tiles(url="https://t.example/tms/{z}/{x}/{reverseY}.png")) == []
    assert library.check_entry(tiles(url="https://t.example/wms?bbox={bbox-epsg-3857}")) == []
    assert library.check_entry(entry(type="link", url="https://a.example/", format=None)) == []


@pytest.mark.parametrize(("change", "problem"), [
    ({"id": "Bad_ID"}, "id must be"), ({"id": 7}, "id must be"), ({"id": "a-good-start\n"}, "id must be"), ({"type": "video"}, "type must be"),
    ({"type": ["data"]}, "type must be"), ({"group": "misc"}, "group must be"), ({"title": ""}, "title is needed"), ({"provider": "x" * 200}, "provider is needed"),
    ({"url": "http://data.example/x"}, "https address"), ({"url": None}, "https address"), ({"url": "https://[broken"}, "https address"),
    ({"format": "shp"}, "format must be"), ({"format": None}, "format must be"), ({"format": ["csv"]}, "format must be"),
    ({"format": "json"}, "lon and lat columns"), ({"format": "csv", "columns": {"lon": "x"}}, "lon and lat columns"),
    ({"max_features": 50000}, "max_features"), ({"max_bytes": "a lot"}, "max_bytes"), ({"max_pages": True}, "max_pages"), ({"near": "galaxy"}, "near must be"),
    ({"query": "a=b"}, "query must be"), ({"fields": "kind"}, "fields must be"), ({"color_by": {"field": "kind", "colors": {"x": "red"}}}, "color_by"),
    ({"format": "geoparquet", "url": "https://a.example/x", "files": {"list_url": "https://b.example/", "base_url": "https://b.example/"}}, "same host"),
    ({"format": "geoparquet", "url": "https://a.example/x", "files": {"list_url": "https://a.example/", "base_url": "https://b.example/"}}, "same host"),
    ({"format": "geoparquet", "url": "https://a.example/x", "files": {"list_url": "http://a.example/"}}, "https list_url"),
    ({"box": [10, 50, 0, 40]}, "box must be"), ({"box": [0, 0, float("nan"), 1]}, "box must be"), ({"color": "orange"}, "color must be"),
    ({"opacity": 2}, "opacity"), ({"place": "x" * 90}, "place must be"), ({"countries": "US"}, "countries must be"),
    ({"licence": None}, "licence is needed"), ({"licence_url": "ftp://a.example"}, "licence_url must be"), ({"credit": None}, "credit is needed"),
])
def test_problems_are_named(change, problem):
    assert any(problem in text for text in library.check_entry(entry(**change)))


@pytest.mark.parametrize(("change", "problem"), [
    ({"url": "https://t.example/{z}/{x}.png"}, "needs {z}, {x} and {y}"), ({"encoding": "mapbox"}, "encoding must be"), ({"zoom": [0, 30]}, "zoom must be"),
    ({"zoom": [9, 3]}, "zoom must be"), ({"zoom": 9}, "zoom must be"), ({"first_zoom": -1}, "first_zoom"), ({"tile_size": 300}, "tile_size"),
    ({"overview": {"url": "https://o.example/{z}"}}, "overview needs"), ({"overview": "https://o.example/{z}"}, "overview needs"),
])
def test_problems_of_tiles_are_named(change, problem):
    assert any(problem in text for text in library.check_entry(tiles(**change)))


def test_not_an_object():
    assert library.check_entry(["x"]) == ["An entry must be a JSON object."]


def test_the_bundled_library_is_usable_and_says_its_terms():
    assert len(library.REGISTER["entries"]) > 70 and not [row for row in library.REGISTER["rejected"] if row["file"] == "map-library.json"]
    known = {"id", "title", "provider", "group", "url", "type", "health", "ask_first", "worldwide", "photo", "format", "records",
             *(field for rows in library.ALLOWED.values() for field, *_ in rows), *(field for field, *_ in library.NEEDED)}
    for one in library.REGISTER["entries"]:
        assert set(one) <= known, one["id"]  # a misspelt field would be passed over in silence
        assert one["licence_url"] and one["credit_url"], one["id"]
        assert one.get("worldwide") or one.get("countries"), one["id"]
        assert not one.get("photo") or one["box"] and one["place"], one["id"]


def test_user_entries(tmp_path):
    (tmp_path / "mine.json").write_text(json.dumps([entry(id="my-points"), entry(id="bad", type="nope"), "text"]))
    (tmp_path / "broken.json").write_text("{ not json")
    (tmp_path / "bytes.json").write_bytes(b"\xff\xfe\xfa")
    (tmp_path / "dupe.json").write_text(json.dumps(entry(id=library.REGISTER["entries"][0]["id"])))
    (tmp_path / "huge.json").write_text(" " * (257 * 1024))
    register = library.load_register(tmp_path)
    mine = [e for e in register["entries"] if "file" in e]
    assert [e["id"] for e in mine] == ["my-points"] and mine[0]["file"] == "mine.json" and register["user_entries"] == 1
    reasons = {}
    for row in register["rejected"]:
        reasons.setdefault(row["file"], []).append(row["problems"][0])
    assert "already used" in reasons["dupe.json"][0] and "Could not read" in reasons["broken.json"][0] and "Could not read" in reasons["bytes.json"][0]
    assert "256 KB" in reasons["huge.json"][0] and "type must be" in reasons["mine.json"][0] and "JSON object" in reasons["mine.json"][1]


def test_layer_for(monkeypatch):
    data = library.layer_for(entry(worldwide=True))
    assert data.id == "library-test-entry" and data.mode == "data" and data.coverage == "Worldwide" and data.color == "#ff8800"
    assert data.access == "CC BY 4.0" and [source.name for source in data.sources] == ["© Test provider", "Provider terms"]
    drawn = library.layer_for(tiles(encoding="terrarium", zoom=[3, 15], first_zoom=5, tile_size=512, photo=True, box=[0, 0, 1, 1],
                                    overview={"url": "https://o.example/{z}/{y}/{x}", "zoom": [4, 9]}))
    assert drawn.mode == "tiles" and drawn.tiles == ["https://t.example/{z}/{x}/{y}.png"] and drawn.encoding == "terrarium"
    assert (drawn.min_zoom, drawn.max_zoom, drawn.first_zoom, drawn.tile_size, drawn.photo) == (3, 15, 5, 512, True)
    assert (drawn.overview_tiles, drawn.overview_min_zoom, drawn.overview_max_zoom) == ("https://o.example/{z}/{y}/{x}", 4, 9)
    assert library.layer_for(entry(type="link", format=None)).mode == "reference"
    local = library.layer_for(entry(format="arcgis", near="street", countries=["US", "CA"]))
    assert local.local and local.min_zoom == 12 and local.coverage == "US, CA"
    asked = entry(licence="Ask first", ask_first=True)
    assert library.layer_for(asked).mode == "data", "on by default"
    monkeypatch.setattr(library, "OPT_IN", set())
    gated = library.layer_for(asked)
    assert gated.mode == "reference" and gated.access == "Operator opt-in required"
    monkeypatch.setattr(library, "OPT_IN", {"test-entry"})
    assert library.layer_for(asked).mode == "data"


def test_opt_in_setting():
    assert library.opt_in_setting(None) is None and library.opt_in_setting("") is None and library.opt_in_setting(" All ") is None
    assert library.opt_in_setting("none") == set()
    assert library.opt_in_setting("a-entry, b-entry,") == {"a-entry", "b-entry"}


def test_native_feature_colours_by_category():
    item = entry(fields=["kind", "title"], color_by={"field": "kind", "colors": {"dam": "#0000ff"}})
    place = {"type": "Point", "coordinates": [1, 2]}
    feature = library.native_feature(item, {"geometry": place, "properties": {"name": "Hoover", "kind": "dam", "title": "in the way"}})
    assert feature.properties == {"title": "Hoover", "subtitle": "Test provider", "kind": "dam", "Color": "#0000ff"}
    assert library.native_feature(item, {"geometry": place, "properties": None}).properties["title"] == "Test points"
    assert library.native_feature(item, {"geometry": None}) is None


# --- adapters ----------------------------------------------------------------------------------

def geojson(count, start=0):
    return {"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [10 + i * 0.001, 50]},
                                                       "properties": {"name": f"P{i}", "kind": "x"}} for i in range(start, start + count)]}


async def test_geojson_and_limits(feed):
    (features, credit), _ = await run(load, feed, entry(format="geojson", url="https://data.example/p.geojson", max_features=3),
                                      None, None, routes=[("GET", r"data\.example", answer(geojson(5)))])
    assert len(valid(features, 3)) == 3 and credit == "© Test provider"
    with pytest.raises(FeedError, match="GeoJSON features"):
        await run(load, feed, entry(), None, None, routes=[("GET", r"data\.example", answer({"error": "x"}))])
    with pytest.raises(FeedError, match="readable data"):
        await run(load, feed, entry(), None, None, routes=[("GET", r"data\.example", answer("<html>"))])


async def test_arcgis_pages_and_view(feed):
    def page(request):
        offset = int(request.url.params["resultOffset"])
        return answer({**geojson(2, offset), "exceededTransferLimit": offset == 0})

    item = entry(format="arcgis", url="https://gis.example/FeatureServer/0/", max_features=4, max_pages=5, near="street", query={"where": "status='open'"})
    (features, _), calls = await run(load, feed, item, 40.0, -105.0,
                                     routes=[("GET", r"gis\.example/FeatureServer/0/query", page)])
    assert len(features) == 4 and len(calls.calls) == 2
    params = calls.calls[0].request.url.params
    assert params["where"] == "status='open'" and params["outFields"] == "name,kind" and params["geometry"] == "-105.07,39.93,-104.93,40.07" and params["f"] == "geojson"


async def test_geojson_lines(feed):
    text = "\n".join(["\x1e" + json.dumps(f) for f in geojson(2)["features"]] + ["not json", json.dumps({"type": "Other"}), ""])
    (features, _), _ = await run(load, feed, entry(format="geojsonl", url="https://data.example/p.geojsonl"),
                                 None, None, routes=[("GET", r"data\.example", answer(text))])
    assert [f.properties["title"] for f in features] == ["P0", "P1"]
    with pytest.raises(FeedError, match="one per line"):
        await run(load, feed, entry(format="geojsonl", url="https://data.example/p"), None, None,
                  routes=[("GET", r"data\.example", answer("<html>error</html>"))])
    with pytest.raises(FeedError, match="readable text"):
        await run(load, feed, entry(format="geojsonl", url="https://data.example/p"), None, None,
                  routes=[("GET", r"data\.example", answer(b"\xff\xfe\xfa"))])


PLACES = {"lon": "longitude", "lat": "latitude"}


async def test_csv_and_json_records(feed):
    csv_text = "﻿name,kind,longitude,latitude\nA,x,10,50\nB,y,nope,50\n"
    (features, _), _ = await run(load, feed, entry(format="csv", url="https://data.example/p.csv", columns=PLACES), None, None,
                                 routes=[("GET", r"data\.example", answer(csv_text))])
    assert [f.properties["title"] for f in features] == ["A"] and features[0].properties["kind"] == "x"
    with pytest.raises(FeedError, match="coordinates"):
        await run(load, feed, entry(format="csv", url="https://data.example/p.csv", columns=PLACES), None, None,
                  routes=[("GET", r"data\.example", answer("a,b\n1,2\n"))])
    item = entry(format="json", url="https://data.example/r.json", records="items", columns={"lon": "x", "lat": "y"})
    (features, _), _ = await run(load, feed, item, None, None,
                                 routes=[("GET", r"data\.example", answer({"items": [{"x": 1, "y": 2, "name": "R"}, "junk"]}))])
    assert features[0].geometry["coordinates"] == [1, 2]
    with pytest.raises(FeedError, match="list of records"):
        await run(load, feed, item, None, None, routes=[("GET", r"data\.example", answer({"items": {}}))])


# --- GeoParquet --------------------------------------------------------------------------------

def wkb(x, y, srid=None, big=False):
    order = ">" if big else "<"
    kind = 1 | (0x20000000 if srid else 0)
    head = bytes([0 if big else 1]) + struct.pack(order + "I", kind) + (struct.pack(order + "I", srid) if srid else b"")
    return head + struct.pack(order + "dd", x, y)


@pytest.mark.parametrize(("value", "spot"), [(wkb(10, 50), (10, 50)), (wkb(-70, -33, big=True), (-70, -33)), (wkb(1, 2, srid=4326), (1, 2)),
                                             (wkb(500, 0), None), (b"\x01\x02\x00\x00\x00" + b"\x00" * 20, None), (b"short", None), (None, None)])
def test_wkb_point(value, spot):
    assert library.wkb_point(value) == spot


def parquet(points, bbox):
    table = pa.table({"geometry": [wkb(x, y) for x, y, _ in points], "name": [name for *_, name in points], "kind": ["x"] * len(points)})
    geo = {"primary_column": "geometry", "columns": {"geometry": {"encoding": "WKB", "bbox": bbox}}}
    table = table.replace_schema_metadata({b"geo": json.dumps(geo).encode()})
    sink = io.BytesIO()
    pq.write_table(table, sink)
    return sink.getvalue()


def ranged(body):
    def reply(request):
        header = request.headers.get("Range")
        if not header:
            return answer(body)
        start, end = (int(v) for v in header.removeprefix("bytes=").split("-"))
        return answer(body[start:end + 1], 206)
    return reply


async def test_single_geoparquet_file_reads_the_view(feed):
    body = parquet([(10.0, 50.0, "in view"), (10.5, 50.5, "outside")], [10, 50, 10.5, 50.5])
    item = entry(format="geoparquet", url="https://bucket.example/one.parquet")
    (features, _), _ = await run(load, feed, item, 50.0, 10.0, routes=[("GET", r"bucket\.example", answer(body))])
    assert [f.properties["title"] for f in features] == ["in view"]
    with pytest.raises(FeedError, match="as Parquet"):
        await run(load, feed, item, 50.0, 10.0, routes=[("GET", r"bucket\.example", answer(b"not parquet"))])


async def test_footer_of_small_and_large_footers(feed):
    body = parquet([(10.0, 50.0, "a")], [10, 50, 10, 50])
    metadata, _ = await run(library.footer_of, feed, "https://bucket.example/a.parquet", len(body), routes=[("GET", r"bucket\.example", ranged(body))])
    assert library.geo_bbox(metadata) == ("geometry", [10, 50, 10, 50])
    big = parquet([(10.0 + i * 1e-4, 50.0, "x" * 40 + str(i)) for i in range(3000)], [10, 50, 10.3, 50])
    import importlib
    monkey = importlib.import_module("app.services.library")
    old = monkey.FOOTER_BYTES
    monkey.FOOTER_BYTES = 64  # smaller than the footer: a second, exact range read is needed
    try:
        metadata, calls = await run(library.footer_of, feed, "https://bucket.example/b.parquet", len(big), routes=[("GET", r"bucket\.example", ranged(big))])
    finally:
        monkey.FOOTER_BYTES = old
    assert metadata.num_rows == 3000 and len(calls.calls) == 2
    with pytest.raises(FeedError, match="not Parquet"):
        await run(library.footer_of, feed, "https://bucket.example/c", 5000, routes=[("GET", r"bucket\.example", ranged(b"x" * 5000))])


LISTING = """<ListBucketResult><Contents><Key>part=1/a.parquet</Key><Size>{a}</Size></Contents>
<Contents><Key>part=2/b.parquet</Key><Size>{b}</Size></Contents><Contents><Key>readme.txt</Key><Size>10</Size></Contents>
<Contents><Key>empty.parquet</Key><Size>0</Size></Contents>{more}</ListBucketResult>"""


async def test_partitioned_geoparquet(feed, tmp_path, monkeypatch):
    monkeypatch.setattr(library, "CACHE_DIR", tmp_path)
    west = parquet([(10.0, 50.0, "west")], [9.9, 49.9, 10.1, 50.1])
    east = parquet([(30.0, 50.0, "east")], [29.9, 49.9, 30.1, 50.1])
    files = {"/data/part=1/a.parquet": west, "/data/part=2/b.parquet": east}

    def bucket(request):
        if request.url.path == "/":
            token = request.url.params.get("continuation-token")
            more = "" if token else "<NextContinuationToken>t2</NextContinuationToken>"
            return answer(LISTING.format(a=len(west), b=len(east), more=more) if not token else "<ListBucketResult/>")
        return ranged(files[request.url.path])(request)

    source = {"format": "geoparquet", "url": "https://bucket.example/data/", "files": {"list_url": "https://bucket.example/", "base_url": "https://bucket.example/data/"}}
    (features, _), _ = await run(load, feed, entry(id="parts", **source), 50.0, 10.0, routes=[("GET", r"bucket\.example", bucket)])
    assert [f.properties["title"] for f in features] == ["west"]
    index = json.loads((tmp_path / "parts-index.json").read_text())["partitions"]
    assert sorted(p["url"].rsplit("/", 1)[1] for p in index) == ["a.parquet", "b.parquet"]
    feed.cache.clear()
    (features, _), calls = await run(load, feed, entry(id="parts", **source), 0.0, 0.0, routes=[("GET", r"bucket\.example", bucket)])
    assert features == [] and calls.calls == []  # the saved index says nothing is there: no request at all


async def test_partition_listing_failures(feed, tmp_path, monkeypatch):
    monkeypatch.setattr(library, "CACHE_DIR", tmp_path)
    source = {"format": "geoparquet", "url": "https://bucket.example/", "files": {"list_url": "https://bucket.example/", "base_url": "https://bucket.example/"}}
    with pytest.raises(FeedError, match="listing was empty"):
        await run(load, feed, entry(id="none", **source), 1.0, 1.0, routes=[("GET", r"bucket\.example/$", answer("<ListBucketResult/>"))])
    no_geo = io.BytesIO()
    pq.write_table(pa.table({"x": [1]}), no_geo)
    plain = no_geo.getvalue()
    listing = f"<ListBucketResult><Contents><Key>a.parquet</Key><Size>{len(plain)}</Size></Contents></ListBucketResult>"
    feed.cache.clear()
    with pytest.raises(FeedError, match="bounding box"):
        await run(load, feed, entry(id="nogeo", **source), 1.0, 1.0,
                  routes=[("GET", r"bucket\.example/$", answer(listing)), ("GET", r"bucket\.example/a\.parquet", ranged(plain))])


def blocks_file(groups):
    """A file in blocks that each say where they lie: `groups` is a list of lists of (lon, lat, name, latest)."""
    sink = io.BytesIO()
    every = [row for group in groups for row in group]
    geo = {"primary_column": "geometry", "columns": {"geometry": {"bbox": [min(r[0] for r in every), min(r[1] for r in every), max(r[0] for r in every), max(r[1] for r in every)]}}}
    tables = [pa.table({"geometry": [wkb(x, y) for x, y, *_ in group], "name": [r[2] for r in group], "latest": [r[3] for r in group],
                        "unused": [str(i) * 90 for i, _ in enumerate(group)],
                        "bbox": [{"xmin": x, "ymin": y, "xmax": x, "ymax": y} for x, y, *_ in group]}).replace_schema_metadata({b"geo": json.dumps(geo).encode()}) for group in groups]
    with pq.ParquetWriter(sink, tables[0].schema) as out:
        for table in tables:
            out.write_table(table)
    return sink.getvalue()


def bucket_of(files):
    def bucket(request):
        if request.url.path == "/":
            return answer("<ListBucketResult>" + "".join(f"<Contents><Key>{name}</Key><Size>{len(body)}</Size></Contents>" for name, body in files.items()) + "</ListBucketResult>")
        return ranged(files[request.url.path.strip("/")])(request)
    return bucket


HOMES = {"format": "geoparquet", "url": "https://bucket.example/", "only": {"latest": True},
         "files": {"list_url": "https://bucket.example/", "base_url": "https://bucket.example/"}}


async def test_only_the_blocks_near_the_view_are_read(feed, tmp_path, monkeypatch):
    monkeypatch.setattr(library, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(library, "FOOTER_BYTES", 64)
    monkeypatch.setattr(library, "NEAR_BYTES", 0)
    here = [(10.0 + i * 1e-5, 50.0 + i * 1e-6, f"home {i}", i % 2 == 0) for i in range(400)]
    far = [(11.0 + i * 1e-5, 50.0 + i * 1e-6, f"far {i}", True) for i in range(4000)]
    body = blocks_file([far, here])
    # The whole file is over the limit of the entry; the part near the view is not.
    source = {**HOMES, "max_bytes": len(body) // 4}
    (features, _), calls = await run(load, feed, entry(id="blocks", **source), 50.0, 10.0, routes=[("GET", r"bucket\.example", bucket_of({"a.parquet": body}))])
    assert [f.properties["title"] for f in features] == [f"home {i}" for i in range(0, 400, 2)]  # the older ones stay out
    assert "latest" not in features[0].properties and "unused" not in features[0].properties
    assert all("Range" in call.request.headers for call in calls.calls if call.request.url.path != "/")
    feed.cache.clear()
    (few, _), _ = await run(load, feed, entry(id="blocks", **source, max_features=3), 50.0002, 10.002, routes=[("GET", r"bucket\.example", bucket_of({"a.parquet": body}))])
    assert {f.properties["title"] for f in few} == {"home 200", "home 198", "home 202"}  # nearest the middle, not the first read
    feed.cache.clear()
    with pytest.raises(FeedError, match="too much here"):
        await run(load, feed, entry(id="blocks", **HOMES, max_bytes=100), 50.0, 10.0, routes=[("GET", r"bucket\.example", bucket_of({"a.parquet": body}))])


async def test_files_the_provider_replaced_are_found_again(feed, tmp_path, monkeypatch):
    monkeypatch.setattr(library, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(library, "FOOTER_BYTES", 64)
    old, new = blocks_file([[(10.0, 50.0, "old", True), (10.001, 50.001, "too", False)]]), blocks_file([[(10.0 + i * 1e-6, 50.0 + i * 1e-6, f"new {i}", True) for i in range(900)]])
    (features, _), _ = await run(load, feed, entry(id="moved", **HOMES), 50.0, 10.0, routes=[("GET", r"bucket\.example", bucket_of({"a.parquet": old}))])
    assert [f.properties["title"] for f in features] == ["old"]
    feed.cache.clear()
    (features, _), _ = await run(load, feed, entry(id="moved", **HOMES), 50.0, 10.0, routes=[("GET", r"bucket\.example", bucket_of({"a.parquet": new}))])
    assert len(features) == 900 and json.loads((tmp_path / "moved-index.json").read_text())["partitions"][0]["size"] == len(new)


async def test_a_new_look_reads_only_the_footers_that_changed(feed, tmp_path, monkeypatch):
    monkeypatch.setattr(library, "CACHE_DIR", tmp_path)
    files = {"a.parquet": blocks_file([[(10.0, 50.0, "a", True)]]), "b.parquet": blocks_file([[(30.0, 50.0, "b", True)]])}
    item = entry(id="weekly", **HOMES)
    await run(library.partition_index, item, feed, routes=[("GET", r"bucket\.example", bucket_of(files))])
    old = tmp_path / "weekly-index.json"
    os.utime(old, (0, 0))
    feed.cache.clear()
    files["b.parquet"] = blocks_file([[(40.0, 50.0, "moved", True), (40.1, 50.0, "more", True)]])
    index, calls = await run(library.partition_index, item, feed, routes=[("GET", r"bucket\.example", bucket_of(files))])
    assert sorted(row["bbox"][0] for row in index) == [10.0, 40.0]
    assert {call.request.url.path for call in calls.calls} == {"/", "/b.parquet"}
