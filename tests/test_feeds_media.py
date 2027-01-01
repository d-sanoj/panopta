"""Live media feeds (feeds/media.py): Radio Browser with mirror
fallback and its disk copy, YouTube live, wildfire, volcano, national-park and Windy cameras."""

import json
from time import time

import pytest

from app.services.feeds import media
from app.services.feeds.http import FeedError
from feedkit import answer, by_title, run, valid


@pytest.fixture
def media_state(tmp_path, monkeypatch):
    monkeypatch.setattr(media, "RADIO_CACHE", tmp_path / "radio.json")
    return tmp_path


def test_spread_keeps_points_apart():
    assert media._spread(10, 20, 0, 1) == (10, 20)
    assert len({media._spread(10, 20, index, 8) for index in range(8)}) == 8


def radio_station(index, **extra):
    return {"name": f"Station {index}", "url_resolved": f"https://radio.example/{index}.mp3", "lastcheckok": 1, "codec": "MP3", "bitrate": 128,
            "geo_lat": 48.85, "geo_long": 2.35, "votes": index, "country": "France", "tags": "jazz, , blues", **extra}


async def test_live_radio_tries_mirrors_and_saves(feed, media_state, monkeypatch):
    monkeypatch.setattr(media, "RADIO_MIN_STATIONS", 3)
    good = [radio_station(1), radio_station(2, favicon="https://radio.example/icon.png"), radio_station(3, url_resolved="http://insecure"),
            radio_station(4, codec="FLAC"), radio_station(5, codec="FLAC", hls=1), radio_station(6, lastcheckok=0)]

    def mirror(request):
        host = request.url.host
        if host.startswith("de2"):
            return answer("x", 502)
        if host.startswith("de1"):
            return answer([])  # a mirror that answers 200 with nothing
        return answer(good)

    (features, _), calls = await run(media.live_radio, feed, routes=[("GET", r"api\.radio-browser\.info", mirror)])
    titles = by_title(valid(features, 3))
    assert set(titles) == {"Station 1", "Station 2", "Station 5"}
    assert titles["Station 2"].properties["photo"] == "https://radio.example/icon.png" and titles["Station 1"].properties["Genre"] == "jazz, blues"
    assert titles["Station 1"].properties["Format"] == "MP3 · 128 kbps"
    assert [call.request.url.host.split(".")[0] for call in calls.calls] == ["de2", "de1", "fi1"]
    assert len(json.loads(media.RADIO_CACHE.read_text())["stations"]) == 6


async def test_live_radio_uses_the_saved_list(feed, media_state, monkeypatch):
    monkeypatch.setattr(media, "RADIO_MIN_STATIONS", 2)
    media.RADIO_CACHE.write_text(json.dumps({"at": time() - 13 * 3600, "stations": [radio_station(1), radio_station(2)]}))
    (features, _), calls = await run(media.live_radio, feed, routes=[("GET", r"radio-browser", answer("x", 500))])
    assert len(features) == 2 and len(calls.calls) == len(media.RADIO_SERVERS)
    feed.cache.clear()
    media.RADIO_CACHE.write_text(json.dumps({"at": time(), "stations": [radio_station(1)]}))  # too short to trust
    with pytest.raises(FeedError, match="No Radio Browser"):
        await run(media.live_radio, feed, routes=[("GET", r"radio-browser", answer("x", 500))])


async def test_youtube_live(feed):
    found = {"items": [{"id": {"videoId": "abc"}}, {"id": {"videoId": "def"}}, {"id": {"channelId": "x"}}]}
    details = {"items": [{"id": "abc", "snippet": {"title": "Shibuya crossing", "channelTitle": "Cams", "thumbnails": {"medium": {"url": "https://i.ytimg.com/abc.jpg"}}},
                          "recordingDetails": {"location": {"latitude": 35.66, "longitude": 139.7}}},
                         {"id": "def", "snippet": {"title": "Untagged"}}]}
    (features, _), calls = await run(media.youtube_live, feed, 35.6, 139.7, routes=[
        ("GET", r"youtube/v3/search", answer(found)), ("GET", r"youtube/v3/videos", answer(details))])
    titles = by_title(valid(features, 2))
    assert titles["Shibuya crossing"].properties["Position"] == "Tagged by the streamer"
    assert titles["Untagged"].properties["Position"].startswith("Not tagged")
    assert calls.calls[1].request.url.params["id"] == "abc,def"
    (features, note), _ = await run(media.youtube_live, feed, 0, 0, routes=[("GET", r"youtube/v3/search", answer({"items": []}))])
    assert features == [] and "No geotagged" in note


async def test_wildfire_and_volcano_cameras(feed):
    fresh, old = time() - 60, time() - 7 * 3600
    cams = {"features": [{"geometry": {"coordinates": [-122.1, 38.2]}, "properties": {"id": "Axis-Napa1", "name": "Napa 1", "county": "NAPA", "state": "CA", "last_frame_ts": fresh, "az_current": 270}},
                         {"geometry": {"coordinates": [-122, 38]}, "properties": {"id": "../etc", "last_frame_ts": fresh}},
                         {"geometry": {"coordinates": [-122, 38]}, "properties": {"id": "Old", "last_frame_ts": old}}]}
    (features, _), _ = await run(media.alertcalifornia, feed, routes=[("GET", r"alertcalifornia\.org", answer(cams))])
    [napa] = valid(features)
    assert napa.properties["subtitle"] == "Wildfire camera · Napa, CA" and napa.properties["photo"].endswith("/Axis-Napa1/latest-frame.jpg")

    webcams = {"webcams": [{"webcamName": "Kilauea summit", "vName": "Kilauea", "latitude": 19.4, "longitude": -155.3, "lastImageTimestamp": fresh,
                            "currentMediumImageUrl": "https://volcview.wr.usgs.gov/x.jpg", "externalUrl": "http://insecure.example"},
                           {"webcamName": "Old", "latitude": 19, "longitude": -155, "lastImageTimestamp": time() - 3 * 86400}]}
    (features, _), _ = await run(media.volcano_cameras, feed, routes=[("GET", r"volcview", answer(webcams))])
    [kilauea] = valid(features)
    assert kilauea.properties["url"] == "https://avo.alaska.edu/webcam"


async def test_nps_and_windy(feed, monkeypatch):
    monkeypatch.setattr(media, "NPS_KEY", "nps-test")
    monkeypatch.setattr(media, "WINDY_KEY", "windy-test")
    nps = {"data": [{"title": "Old Faithful", "latitude": 44.46, "longitude": -110.83, "status": "Active", "isStreaming": True, "url": "https://www.nps.gov/yell/x.htm",
                     "images": [{"url": "https://www.nps.gov/x.jpg"}], "relatedParks": [{"fullName": "Yellowstone National Park"}]},
                    {"title": "Down", "latitude": 44, "longitude": -110, "status": "Inactive"}]}
    (features, _), calls = await run(media.nps_webcams, feed, routes=[("GET", r"developer\.nps\.gov", answer(nps))])
    [geyser] = valid(features)
    assert geyser.properties["subtitle"] == "National Park webcam · streaming" and geyser.properties["Park"] == "Yellowstone National Park"
    assert calls.calls[0].request.url.params["api_key"] == "nps-test"

    windy = {"webcams": [{"title": "Zermatt", "status": "active", "location": {"latitude": 46.02, "longitude": 7.75, "city": "Zermatt", "country": "Switzerland"},
                          "images": {"current": {"preview": "https://imgproxy.windy.com/x.jpg"}}, "player": {"live": "https://webcams.windy.com/live", "day": "http://insecure"},
                          "urls": {"detail": "https://www.windy.com/webcams/1"}}]}
    (features, _), calls = await run(media.windy_webcams, feed, 46.0, 7.7, routes=[("GET", r"api\.windy\.com", answer(windy))])
    [zermatt] = valid(features)
    assert zermatt.properties["Live embed"] == "https://webcams.windy.com/live" and "Timelapse embed" not in zermatt.properties
    assert calls.calls[0].request.headers["x-windy-api-key"] == "windy-test"
