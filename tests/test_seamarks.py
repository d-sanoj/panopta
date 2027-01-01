"""Buoys and beacons from OpenStreetMap: what the card says and what the globe picks a model from."""

import asyncio

import pytest

from app.services.feeds import seamarks


def node(kind, **tags):
    own = {f"seamark:{kind}:{name}": value for name, value in tags.pop("own", {}).items()}
    return {"type": "node", "id": 7, "lat": 40.6, "lon": -74.05, "tags": {"seamark:type": kind, **own, **tags}}


def test_a_lit_channel_buoy_says_its_side_look_and_light():
    found = seamarks.mark(node("buoy_lateral", own={"shape": "pillar", "colour": "red", "category": "starboard", "system": "iala-b"}, **{
        "seamark:name": "Ambrose Channel Buoy 20", "seamark:light:character": "Fl", "seamark:light:group": "2", "seamark:light:colour": "red",
        "seamark:light:period": "6", "seamark:light:range": "3"})).properties
    assert found["title"] == "Ambrose Channel Buoy 20" and found["subtitle"] == "Channel mark · buoy"
    assert found["Meaning"] == "Starboard side of the channel" and found["Light"] == "Fl(2) R 6s" and found["Buoyage system"] == "IALA region B"
    assert found["_mark"] == {"family": "lateral", "side": "starboard", "shape": "pillar", "colour": "red", "beacon": False, "top": False}
    assert found["_tint"] == seamarks.TINTS["red"] and found["url"] == "https://www.openstreetmap.org/node/7"


def test_a_mark_without_a_name_is_called_by_its_look():
    def title(kind, **own):
        return seamarks.mark(node(kind, own=own)).properties["title"]
    assert title("buoy_cardinal", shape="pillar", colour="black;yellow", category="north") == "Black and yellow pillar buoy"
    assert title("buoy_special_purpose", shape="can", colour="orange;white;orange") == "Orange and white can buoy"
    assert title("beacon_lateral", shape="stake") == "Stake beacon"
    assert title("beacon_special_purpose") == "Beacon"


def test_other_things_and_broken_ones_are_left_out():
    for element in (node("light_major"), node("buoy_unheard_of"), {"id": 1}, {**node("buoy_lateral"), "lat": None}):
        assert seamarks.mark(element) is None


@pytest.mark.parametrize(("count", "full"), [(2, False), (seamarks.MOST, True)])
def test_the_layer_asks_around_the_view_and_says_when_there_is_more(monkeypatch, count, full):
    asked = []

    async def overpass(_client, query):
        asked.append(query)
        return {"elements": [node("buoy_lateral")] * count}
    monkeypatch.setattr(seamarks, "overpass", overpass)
    features, note = asyncio.run(seamarks.navigation_marks(None, 40.6, -74.05))
    assert len(features) == count and "40.3500,-74.3000,40.8500,-73.8000" in asked[0]
    assert "Not for navigation" in note and ("zoom in further" in note) is full
