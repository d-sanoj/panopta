"""GhostMaps: catalogue rules, ref parsing and the KML reader (no network)."""

import io
import zipfile

import httpx
import pytest
import respx

from app.services.feeds import ghostmaps as g
from app.services.feeds.http import FeedError

KML = b"""<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
<Style id="red"><LineStyle><color>ff0000ff</color></LineStyle></Style>
<Folder><name>Strikes</name>
 <Placemark><name>Strike A</name><TimeStamp><when>2026-12-01T10:00:00Z</when></TimeStamp>
  <description><![CDATA[<style>.x{color:red}</style><table><tr><td>SHAPE</td><td>Point</td></tr>
   <tr><td>IncidentType</td><td>Drone</td></tr><tr><td>Date</td><td>12/1/2026</td></tr>
   <tr><td>Research1</td><td>https://example.org/report</td></tr></table>]]></description>
  <Point><coordinates>51.4,35.7,0</coordinates></Point></Placemark>
 <Placemark><name>NULL</name><styleUrl>#red</styleUrl><description><![CDATA[<table><tr><td>control</td><td>Group B</td></tr><tr><td>area_km2</td><td>12</td></tr></table>]]></description>
  <Polygon><outerBoundaryIs><LinearRing><coordinates>44,15 45,15 45,16 44,15</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
 <Placemark><name>Two spots</name><MultiGeometry><Point><coordinates>1,2</coordinates></Point><LineString><coordinates>1,2 3,4</coordinates></LineString></MultiGeometry></Placemark>
 <Placemark><name>No geometry</name></Placemark>
</Folder></Document></kml>"""


def kmz(data=KML):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("doc.kml", data)
    return buffer.getvalue()


def test_reads_placemarks_tables_and_styles():
    features = g.read_kmz(kmz(), colour="#123456")
    assert len(features) == 4  # the point, the polygon, and the collection split in two
    strike = features[0].properties
    assert strike["title"] == "Strike A" and strike["IncidentType"] == "Drone" and strike["When"] == "2026-12-01T10:00:00"
    assert strike["url"] == "https://example.org/report" and "SHAPE" not in strike and strike["Color"] == "#123456"
    area = features[1].properties
    assert area["title"] == "Group B" and area["Color"] == "#ff0000" and features[1].geometry["type"] == "Polygon"
    assert {f.geometry["type"] for f in features[2:]} == {"Point", "LineString"}


def test_refuses_bad_files():
    with pytest.raises(FeedError):
        g.read_kmz(b"PK\x03\x04 broken")
    with pytest.raises(FeedError):
        g.read_kmz(b'<?xml version="1.0"?><!DOCTYPE k [<!ENTITY x "y">]><kml/>')
    with pytest.raises(FeedError, match="nothing to draw"):
        g.read_kmz(kmz(b'<kml xmlns="http://www.opengis.net/kml/2.2"><Document/></kml>'))


def test_newest_edition_wins():
    base = "Incident Response Products for ATAK (KMZs and Documents)/Iran 2026/Iran Kinetic Events/"
    tree = [{"type": "blob", "path": base + name, "sha": name, "size": 10} for name in (
        "Iran_Kinetic_Events_November_9_2026_v1.kmz", "Iran_Kinetic_Events_December_1_2026_v1.kmz",
        "Iran_Kinetic_Events_December_1_2026_v2.kmz", "Archive/Iran_Kinetic_Events_December_9_2026_v1.kmz")]
    product = next(p for p in g.build_catalog(tree) if p["id"] == "iran-kinetic")
    assert product["sha"] == "Iran_Kinetic_Events_December_1_2026_v2.kmz" and product["edition"] == "2026-12-01"
    assert g.edition_of("x_September_31_2026_v1.kmz")[0] is None  # not a real date


def test_head_and_poll_settings():
    advert = "001e# service=git-upload-pack\n0000015b" + "a" * 40 + " HEAD\x00multi_ack\n"
    assert g.head_from_advertisement(advert) == "a" * 40
    assert g.head_from_advertisement("nothing") is None
    assert g.poll_seconds("2") == 5 and g.poll_seconds("30") == 30 and g.poll_seconds("x") == 15


# The repository ---------------------------------------------------------------------------------------------------

KINETIC = "Incident Response Products for ATAK (KMZs and Documents)/Iran 2026/Iran Kinetic Events/Iran_Kinetic_Events_December_1_2026_v1.kmz"
REFS = f"{g.REPO_URL}.git/info/refs"
FIRST, SECOND = "a" * 40, "b" * 40


def advertisement(commit):
    return httpx.Response(200, text=f"001e# service=git-upload-pack\n0000015b{commit} HEAD\0multi_ack\n")


def listing(data, **more):
    return httpx.Response(200, json={"tree": [{"type": "blob", "path": KINETIC, "sha": g._blob_sha(data), "size": len(data)},
                                              {"type": "blob", "path": "README.md", "sha": "c" * 40, "size": 9}]} | more)


def tree_url(commit):
    return f"https://api.github.com/repos/{g.REPO}/git/trees/{commit}"


@pytest.fixture
def kept(tmp_path, monkeypatch):
    monkeypatch.setattr(g, "CACHE", tmp_path / "ghostmaps")
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)
    return tmp_path / "ghostmaps"


async def test_only_a_new_commit_costs_a_listing_and_a_file_is_fetched_once(feed, kept):
    data = kmz()
    with respx.mock(assert_all_called=False) as router:
        router.get(url__startswith=REFS).mock(return_value=advertisement(FIRST))
        tree = router.get(url__startswith=tree_url(FIRST)).mock(return_value=listing(data))
        raw = router.get(url__startswith="https://raw.githubusercontent.com/").mock(return_value=httpx.Response(200, content=data))
        found = await g.catalog(feed)
        assert found["commit"] == FIRST and [product["id"] for product in found["products"]] == ["iran-kinetic"]
        assert await g.kmz(feed, FIRST, found["products"][0]) == data
        feed.cache.clear()  # as after a restart
        assert (await g.catalog(feed))["commit"] == FIRST
        assert await g.kmz(feed, FIRST, found["products"][0]) == data
        assert tree.call_count == 1 and raw.call_count == 1
    assert {path.name for path in kept.iterdir()} == {g.LISTING, g._blob_sha(data) + ".kmz"}


async def test_the_last_listing_serves_while_github_does_not_answer(feed, kept):
    data = kmz()
    with respx.mock(assert_all_called=False) as router:
        refs = router.get(url__startswith=REFS).mock(return_value=httpx.Response(503))
        with pytest.raises(FeedError):
            await g.catalog(feed)  # nothing kept yet
        feed.cache.clear()
        refs.mock(return_value=advertisement(FIRST))
        router.get(url__startswith=tree_url(FIRST)).mock(return_value=listing(data))
        await g.catalog(feed)
        feed.cache.clear()
        refs.mock(return_value=advertisement(SECOND))  # a new commit, and the hourly limit is spent
        refused = router.get(url__startswith=tree_url(SECOND)).mock(return_value=httpx.Response(403))
        found = await g.catalog(feed)
        assert found["commit"] == FIRST and found["products"]
        await g.catalog(feed)
        assert refused.call_count == 1


async def test_a_shortened_listing_is_not_kept(feed, kept):
    with respx.mock(assert_all_called=False) as router:
        router.get(url__startswith=REFS).mock(return_value=advertisement(FIRST))
        router.get(url__startswith=tree_url(FIRST)).mock(return_value=listing(kmz(), truncated=True))
        with pytest.raises(FeedError):
            await g.catalog(feed)
    assert not (kept / g.LISTING).exists()


async def test_a_token_that_ran_out_is_left_away(feed, kept, monkeypatch):
    monkeypatch.setenv("GITHUB_TOKEN", "test-token")
    with respx.mock(assert_all_called=False) as router:
        router.get(url__startswith=REFS).mock(return_value=advertisement(FIRST))
        tree = router.get(url__startswith=tree_url(FIRST))
        tree.mock(side_effect=lambda request: httpx.Response(401) if "authorization" in request.headers else listing(kmz()))
        assert (await g.catalog(feed))["products"]
        assert tree.call_count == 2


async def test_a_damaged_file_is_refused_and_a_damaged_copy_fetched_again(feed, kept):
    data = kmz()
    product = {"path": KINETIC, "sha": g._blob_sha(data)}
    with respx.mock(assert_all_called=False) as router:
        raw = router.get(url__startswith="https://raw.githubusercontent.com/").mock(return_value=httpx.Response(200, content=data[:-9]))
        with pytest.raises(FeedError, match="did not arrive whole"):
            await g.kmz(feed, FIRST, product)
        assert not kept.exists()
        kept.mkdir()
        (kept / f"{product['sha']}.kmz").write_bytes(b"half")
        raw.mock(return_value=httpx.Response(200, content=data))
        assert await g.kmz(feed, FIRST, product) == data
        assert (kept / f"{product['sha']}.kmz").read_bytes() == data


def test_a_product_never_takes_files_of_another_folder():
    size = {"type": "blob", "sha": "d" * 40}
    assert g.build_catalog([size | {"path": KINETIC, "size": g.MAX_FILE_BYTES + 1}]) == []
    assert g.build_catalog([size | {"path": KINETIC.replace("Iran 2026", "Iran 2027"), "size": 10}]) == []


@pytest.mark.parametrize(("name", "edition"), [
    ("Yemen FLOT June_02_2026.kmz", ("2026-06-02", 0)), ("Map_Sep_5_2025_v3.kmz", ("2025-09-05", 3)),
    ("Map August 24, 2026.kmz", ("2026-08-24", 0)), ("Map_December_28_2026_Export_6.kmz", ("2026-12-28", 6)), ("Map.kmz", (None, 0))])
def test_the_ways_a_file_name_states_its_edition(name, edition):
    assert g.edition_of(name) == edition
