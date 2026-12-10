"""GhostMaps: catalogue rules, ref parsing and the KML reader (no network)."""

import io
import zipfile

import pytest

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
