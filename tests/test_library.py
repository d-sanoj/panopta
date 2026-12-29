"""The map library (services/library.py): manifest checks, your own entries, layers made from entries, and the
dataset adapters (ArcGIS paging, GeoJSON, GeoJSON lines, CSV, JSON records, GeoParquet with range-read footers
and a partitioned bucket)."""

import io
import json
import struct

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from app.services import library
from app.services.feeds.http import FeedError
from feedkit import answer, run, valid


async def load(feed, item, lat, lon):
    return await library.load_features(item, feed, lat, lon)  # the entry comes first; run() passes the client first


def entry(**overrides):
    base = {"id": "test-entry", "kind": "dataset", "family": "infrastructure", "title": "Test points", "provider": "Test provider",
            "source": {"format": "geojson", "url": "https://data.example/points.geojson"},
            "licence": {"name": "CC BY 4.0", "url": "https://creativecommons.org/licenses/by/4.0/"},
            "attribution": {"text": "© Test provider"}, "display": {"label": "name", "fields": ["kind"], "color": "#ff8800"}}
    for key, value in overrides.items():
        base[key] = value
    return base


# --- manifest checks ---------------------------------------------------------------------------

def test_a_good_entry_has_no_problems():
    assert library.check_entry(entry()) == []
    assert library.check_entry(entry(kind="tiles", source={"format": "xyz", "url": "https://t.example/{z}/{x}/{y}.png", "minZoom": 2})) == []


@pytest.mark.parametrize(("change", "problem"), [
    ({"id": "Bad_ID"}, "id must be"), ({"kind": "video"}, "kind must be"), ({"family": "misc"}, "family must be"),
    ({"title": ""}, "title is required"), ({"provider": "x" * 200}, "provider is required"),
    ({"source": {"format": "geojson", "url": "http://data.example/x"}}, "https address"),
    ({"source": {"format": "shp", "url": "https://data.example/x"}}, "A dataset needs"),
    ({"source": {"format": "json", "url": "https://data.example/x"}}, "source.columns"),
    ({"source": {"format": "geojson", "url": "https://data.example/x", "maxFeatures": 50000}}, "maxFeatures"),
    ({"source": {"format": "geoparquet", "url": "https://a.example/x", "partitions": {"listUrl": "https://b.example/", "keyBase": "https://b.example/"}}}, "same host"),
    ({"source": {"format": "geoparquet", "url": "https://a.example/x", "partitions": {"listUrl": "http://a.example/"}}}, "https listUrl"),
    ({"kind": "tiles", "source": {"format": "xyz", "url": "https://t.example/{z}/{x}.png"}}, "needs {z}, {x} and {y}"),
    ({"kind": "tiles", "source": {"format": "bbox", "url": "https://t.example/wms"}}, "{bbox-epsg-3857}"),
    ({"kind": "tiles", "source": {"format": "wmts", "url": "https://t.example/{z}/{x}/{y}"}}, "xyz or bbox"),
    ({"kind": "tiles", "source": {"format": "xyz", "url": "https://t.example/{z}/{x}/{y}", "encoding": "mapbox"}}, "encoding"),
    ({"kind": "tiles", "source": {"format": "xyz", "url": "https://t.example/{z}/{x}/{y}", "maxZoom": 30}}, "maxZoom"),
    ({"kind": "tiles", "source": {"format": "xyz", "url": "https://t.example/{z}/{x}/{y}", "tileSize": 300}}, "tileSize"),
    ({"coverage": {"bbox": [10, 50, 0, 40]}}, "coverage.bbox"), ({"display": {"color": "orange"}}, "display.color"),
    ({"display": {"opacity": 2}}, "opacity"), ({"licence": {}}, "licence.name"), ({"attribution": None}, "attribution.text"),
    ({"source": None}, "source is required"),
])
def test_problems_are_named(change, problem):
    assert any(problem in text for text in library.check_entry(entry(**change)))


def test_not_an_object():
    assert library.check_entry(["x"]) == ["An entry must be a JSON object."]


def test_bundled_register_is_valid():
    assert library.REGISTER["entries"] and not [row for row in library.REGISTER["rejected"] if row["file"] == "map-library.json"]


def test_user_entries(tmp_path):
    (tmp_path / "mine.json").write_text(json.dumps([entry(id="my-points"), entry(id="bad", kind="nope")]))
    (tmp_path / "broken.json").write_text("{ not json")
    (tmp_path / "dupe.json").write_text(json.dumps(entry(id=library.REGISTER["entries"][0]["id"])))
    (tmp_path / "huge.json").write_text(" " * (257 * 1024))
    register = library.load_register(tmp_path)
    mine = [e for e in register["entries"] if e.get("status") == "local"]
    assert [e["id"] for e in mine] == ["my-points"] and mine[0]["local_file"] == "mine.json" and register["user_entries"] == 1
    reasons = {row["file"]: row["problems"][0] for row in register["rejected"] if row["file"] != "map-library.json"}
    assert "already used" in reasons["dupe.json"] and "Could not read" in reasons["broken.json"]
    assert "256 KB" in reasons["huge.json"] and "kind must be" in reasons["mine.json"]


def test_layer_for(monkeypatch):
    data = library.layer_for(entry(coverage={"global": True}))
    assert data.id == "library-test-entry" and data.mode == "data" and data.coverage == "Worldwide" and data.color == "#ff8800"
    tiles = library.layer_for(entry(kind="tiles", source={"format": "xyz", "url": "https://t.example/{z}/{x}/{y}.png", "encoding": "terrarium"}))
    assert tiles.mode == "tiles" and tiles.tiles == ["https://t.example/{z}/{x}/{y}.png"] and tiles.encoding == "terrarium"
    assert library.layer_for(entry(licence={"name": "Ask first", "operatorOptIn": True})).mode == "data", "on by default"
    monkeypatch.setattr(library, "OPT_IN", set())
    gated = library.layer_for(entry(licence={"name": "Ask first", "operatorOptIn": True}))
    assert gated.mode == "reference" and gated.access == "Operator opt-in required"
    monkeypatch.setattr(library, "OPT_IN", {"test-entry"})
    assert library.layer_for(entry(licence={"name": "Ask first", "operatorOptIn": True})).mode == "data"


def test_opt_in_setting():
    assert library.opt_in_setting(None) is None and library.opt_in_setting("") is None and library.opt_in_setting(" All ") is None
    assert library.opt_in_setting("none") == set()
    assert library.opt_in_setting("a-entry, b-entry,") == {"a-entry", "b-entry"}
    local = library.layer_for(entry(source={"format": "arcgis", "url": "https://x.example/0", "view": {"maxAltitudeM": 3000}},
                                    coverage={"countries": ["US", "CA"]}))
    assert local.local and local.min_zoom == 12 and local.coverage == "US, CA"


def test_native_feature_colours_by_category():
    feature = library.native_feature(entry(display={"label": "name", "fields": ["kind"], "colorBy": {"field": "kind", "colors": {"dam": "#00f"}}}),
                                     {"geometry": {"type": "Point", "coordinates": [1, 2]}, "properties": {"name": "Hoover", "kind": "dam"}})
    assert feature.properties["title"] == "Hoover" and feature.properties["Color"] == "#00f" and feature.properties["subtitle"] == "Test provider"


# --- adapters ----------------------------------------------------------------------------------

def geojson(count, start=0):
    return {"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [10 + i * 0.001, 50]},
                                                       "properties": {"name": f"P{i}", "kind": "x"}} for i in range(start, start + count)]}


async def test_geojson_and_limits(feed):
    (features, credit), _ = await run(load, feed, entry(source={"format": "geojson", "url": "https://data.example/p.geojson", "maxFeatures": 3}),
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

    source = {"format": "arcgis", "url": "https://gis.example/FeatureServer/0/", "maxFeatures": 4, "maxPages": 9,
              "view": {"maxAltitudeM": 3000}, "query": {"where": "status='open'"}}
    (features, _), calls = await run(load, feed, entry(source=source), 40.0, -105.0,
                                     routes=[("GET", r"gis\.example/FeatureServer/0/query", page)])
    assert len(features) == 4 and len(calls.calls) == 2
    params = calls.calls[0].request.url.params
    assert params["where"] == "status='open'" and params["geometry"] == "-105.07,39.93,-104.93,40.07" and params["f"] == "geojson"


async def test_geojson_lines(feed):
    text = "\n".join(["\x1e" + json.dumps(f) for f in geojson(2)["features"]] + ["not json", json.dumps({"type": "Other"}), ""])
    (features, _), _ = await run(load, feed, entry(source={"format": "geojsonl", "url": "https://data.example/p.geojsonl"}),
                                 None, None, routes=[("GET", r"data\.example", answer(text))])
    assert [f.properties["title"] for f in features] == ["P0", "P1"]
    with pytest.raises(FeedError, match="one per line"):
        await run(load, feed, entry(source={"format": "geojsonl", "url": "https://data.example/p"}), None, None,
                  routes=[("GET", r"data\.example", answer("<html>error</html>"))])
    with pytest.raises(FeedError, match="readable text"):
        await run(load, feed, entry(source={"format": "geojsonl", "url": "https://data.example/p"}), None, None,
                  routes=[("GET", r"data\.example", answer(b"\xff\xfe\xfa"))])


async def test_csv_and_json_records(feed):
    csv_text = "﻿name,kind,longitude,latitude\nA,x,10,50\nB,y,nope,50\n"
    (features, _), _ = await run(load, feed, entry(source={"format": "csv", "url": "https://data.example/p.csv"}), None, None,
                                 routes=[("GET", r"data\.example", answer(csv_text))])
    assert [f.properties["title"] for f in features] == ["A"] and features[0].properties["kind"] == "x"
    with pytest.raises(FeedError, match="coordinates"):
        await run(load, feed, entry(source={"format": "csv", "url": "https://data.example/p.csv"}), None, None,
                  routes=[("GET", r"data\.example", answer("a,b\n1,2\n"))])
    source = {"format": "json", "url": "https://data.example/r.json", "records": "items", "columns": {"lon": "x", "lat": "y"}}
    (features, _), _ = await run(load, feed, entry(source=source), None, None,
                                 routes=[("GET", r"data\.example", answer({"items": [{"x": 1, "y": 2, "name": "R"}, "junk"]}))])
    assert features[0].geometry["coordinates"] == [1, 2]
    with pytest.raises(FeedError, match="list of records"):
        await run(load, feed, entry(source=source), None, None, routes=[("GET", r"data\.example", answer({"items": {}}))])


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
    source = {"format": "geoparquet", "url": "https://bucket.example/one.parquet"}
    (features, _), _ = await run(load, feed, entry(source=source), 50.0, 10.0, routes=[("GET", r"bucket\.example", answer(body))])
    assert [f.properties["title"] for f in features] == ["in view"]
    with pytest.raises(FeedError, match="as Parquet"):
        await run(load, feed, entry(source=source), 50.0, 10.0, routes=[("GET", r"bucket\.example", answer(b"not parquet"))])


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

    source = {"format": "geoparquet", "url": "https://bucket.example/data/", "partitions": {"listUrl": "https://bucket.example/", "keyBase": "https://bucket.example/data/"}}
    (features, _), _ = await run(load, feed, entry(id="parts", source=source), 50.0, 10.0, routes=[("GET", r"bucket\.example", bucket)])
    assert [f.properties["title"] for f in features] == ["west"]
    index = json.loads((tmp_path / "parts-index.json").read_text())["partitions"]
    assert sorted(p["url"].rsplit("/", 1)[1] for p in index) == ["a.parquet", "b.parquet"]
    feed.cache.clear()
    (features, _), calls = await run(load, feed, entry(id="parts", source=source), 0.0, 0.0, routes=[("GET", r"bucket\.example", bucket)])
    assert features == [] and calls.calls == []  # the saved index says nothing is there: no request at all


async def test_partition_listing_failures(feed, tmp_path, monkeypatch):
    monkeypatch.setattr(library, "CACHE_DIR", tmp_path)
    source = {"format": "geoparquet", "url": "https://bucket.example/", "partitions": {"listUrl": "https://bucket.example/", "keyBase": "https://bucket.example/"}}
    with pytest.raises(FeedError, match="listing was empty"):
        await run(load, feed, entry(id="none", source=source), 1.0, 1.0, routes=[("GET", r"bucket\.example/$", answer("<ListBucketResult/>"))])
    no_geo = io.BytesIO()
    pq.write_table(pa.table({"x": [1]}), no_geo)
    plain = no_geo.getvalue()
    listing = f"<ListBucketResult><Contents><Key>a.parquet</Key><Size>{len(plain)}</Size></Contents></ListBucketResult>"
    feed.cache.clear()
    with pytest.raises(FeedError, match="bounding box"):
        await run(load, feed, entry(id="nogeo", source=source), 1.0, 1.0,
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
         "partitions": {"listUrl": "https://bucket.example/", "keyBase": "https://bucket.example/"}}


async def test_only_the_blocks_near_the_view_are_read(feed, tmp_path, monkeypatch):
    monkeypatch.setattr(library, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(library, "FOOTER_BYTES", 64)
    monkeypatch.setattr(library, "NEAR_BYTES", 0)
    here = [(10.0 + i * 1e-5, 50.0 + i * 1e-6, f"home {i}", i % 2 == 0) for i in range(400)]
    far = [(11.0 + i * 1e-5, 50.0 + i * 1e-6, f"far {i}", True) for i in range(4000)]
    body = blocks_file([far, here])
    # The whole file is over the limit of the entry; the part near the view is not.
    source = {**HOMES, "maxBytes": len(body) // 4}
    (features, _), calls = await run(load, feed, entry(id="blocks", source=source), 50.0, 10.0, routes=[("GET", r"bucket\.example", bucket_of({"a.parquet": body}))])
    assert [f.properties["title"] for f in features] == [f"home {i}" for i in range(0, 400, 2)]  # the older ones stay out
    assert "latest" not in features[0].properties and "unused" not in features[0].properties
    assert all("Range" in call.request.headers for call in calls.calls if call.request.url.path != "/")
    feed.cache.clear()
    (few, _), _ = await run(load, feed, entry(id="blocks", source={**source, "maxFeatures": 3}), 50.0002, 10.002, routes=[("GET", r"bucket\.example", bucket_of({"a.parquet": body}))])
    assert {f.properties["title"] for f in few} == {"home 200", "home 198", "home 202"}  # nearest the middle, not the first read
    feed.cache.clear()
    with pytest.raises(FeedError, match="too much here"):
        await run(load, feed, entry(id="blocks", source={**HOMES, "maxBytes": 100}), 50.0, 10.0, routes=[("GET", r"bucket\.example", bucket_of({"a.parquet": body}))])


async def test_files_the_provider_replaced_are_found_again(feed, tmp_path, monkeypatch):
    monkeypatch.setattr(library, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(library, "FOOTER_BYTES", 64)
    old, new = blocks_file([[(10.0, 50.0, "old", True), (10.001, 50.001, "too", False)]]), blocks_file([[(10.0 + i * 1e-6, 50.0 + i * 1e-6, f"new {i}", True) for i in range(900)]])
    (features, _), _ = await run(load, feed, entry(id="moved", source=HOMES), 50.0, 10.0, routes=[("GET", r"bucket\.example", bucket_of({"a.parquet": old}))])
    assert [f.properties["title"] for f in features] == ["old"]
    feed.cache.clear()
    (features, _), _ = await run(load, feed, entry(id="moved", source=HOMES), 50.0, 10.0, routes=[("GET", r"bucket\.example", bucket_of({"a.parquet": new}))])
    assert len(features) == 900 and json.loads((tmp_path / "moved-index.json").read_text())["partitions"][0]["size"] == len(new)
