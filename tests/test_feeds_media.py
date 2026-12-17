"""Live media feeds (feeds/media.py): iptv-org TV placement and stream health, Radio Browser with mirror
fallback and its disk copy, YouTube live, wildfire, volcano, national-park and Windy cameras."""

import json
from time import time

import pytest

from app.services.feeds import media
from app.services.feeds.http import FeedError
from feedkit import answer, by_title, run, valid


@pytest.fixture
def media_state(tmp_path, monkeypatch):
    monkeypatch.setattr(media, "PLACE_CACHE", tmp_path / "news-places.json")
    monkeypatch.setattr(media, "TV_HEALTH", tmp_path / "tv-health.json")
    monkeypatch.setattr(media, "RADIO_CACHE", tmp_path / "radio.json")
    monkeypatch.setattr(media, "_capitals", {"at": 0.0, "rows": {}})
    monkeypatch.setattr(media, "_health_task", None)
    return tmp_path


WORLD_BANK = [{"page": 1}, [
    {"iso2Code": "IN", "name": "India", "capitalCity": "New Delhi", "longitude": "77.225", "latitude": "28.6353"},
    {"iso2Code": "GB", "name": "United Kingdom", "capitalCity": "London", "longitude": "-0.126", "latitude": "51.5002"},
    {"iso2Code": "US", "name": "United States", "capitalCity": "Washington D.C.", "longitude": "-77.032", "latitude": "38.8895"},
    {"iso2Code": "ES", "name": "Spain", "capitalCity": "Madrid", "longitude": "-3.70", "latitude": "40.42"},
    {"iso2Code": "XA", "name": "Aggregate", "capitalCity": "", "longitude": "", "latitude": ""}]]


def test_spread_and_wkt():
    assert media._spread(10, 20, 0, 1) == (10, 20)
    points = {media._spread(10, 20, index, 8) for index in range(8)}
    assert len(points) == 8
    assert media._wkt("Point(-118.24 34.05)") == (-118.24, 34.05) and media._wkt("garbage") is None and media._wkt(None) is None


@pytest.mark.parametrize(("categories", "group"), [(["news"], "news"), (["legislative", "news"], "parliament"), (["news", "movies"], None),
                                                   ([], None), (None, None), (["auto"], "sports"), (["cooking"], "culture")])
def test_tv_group(categories, group):
    assert media._tv_group(categories) == group


def test_first_match_prefers_the_earliest_name():
    import re
    candidates = [(code, name, re.compile(rf"\b{name}\b", re.I)) for code, name in (("IN-RJ", "Rajasthan"), ("IN-MP", "Madhya Pradesh"))]
    assert media._first_match("Madhya Pradesh and Rajasthan News", candidates) == ("IN-MP", "Madhya Pradesh")
    assert media._first_match("Zee News", candidates) is None


async def test_capitals_cached_for_a_week(feed, media_state):
    rows, calls = await run(media.capitals, feed, routes=[("GET", r"worldbank\.org", answer(WORLD_BANK))])
    assert rows["GB"] == ("United Kingdom", "London", -0.126, 51.5002) and "XA" not in rows
    again, calls = await run(media.capitals, feed)
    assert again is rows and calls.calls == []


def channel(channel_id, name, country, categories=("news",), **extra):
    return {"id": channel_id, "name": name, "country": country, "categories": list(categories), **extra}


def stream(channel_id, url=None, **extra):
    return {"channel": channel_id, "url": url or f"https://cdn.example/{channel_id}/index.m3u8", "quality": "720p", **extra}


IPTV_DATA = {
    "channels": [channel("ZeeRajasthan.in", "Zee Rajasthan", "IN"), channel("BBCNews.uk", "BBC News", "UK", website="https://www.bbc.co.uk/news"),
                 channel("TV9Telugu.in", "TV9 Telugu", "IN"), channel("KTLA.us", "KTLA 5 News", "US"),
                 channel("BTV.es", "BTV Notícies", "ES"), channel("UPNews.in", "Live UP News", "IN"),
                 channel("Movies.in", "Movie Max", "IN", ("movies", "news")), channel("Adult.us", "X", "US", is_nsfw=True),
                 channel("Closed.us", "Gone", "US", closed="2024-01-01"), channel("Referrer.us", "Needs referrer", "US"),
                 channel("Http.us", "Plain http", "US"), channel("Dead.us", "Dead News", "US"), channel("Parl.gb", "BBC Parliament", "UK", ("legislative",))],
    "streams": [stream("ZeeRajasthan.in"), stream("BBCNews.uk", quality="480p"), stream("BBCNews.uk", url="https://cdn.example/bbc/1080.m3u8", quality="1080p"),
                stream("TV9Telugu.in"), stream("KTLA.us", feed="LA"), stream("BTV.es"), stream("UPNews.in"), stream("Movies.in"), stream("Adult.us"),
                stream("Closed.us"), stream("Referrer.us", referrer="https://x.example"), stream("Http.us", url="http://cdn.example/x.m3u8"),
                stream("Dead.us"), stream("Parl.gb")],
    "feeds": [{"channel": "KTLA.us", "id": "LA", "broadcast_area": ["ct/USLAX"]}, {"channel": "BTV.es", "id": "main", "is_main": True, "languages": ["cat"]},
              {"channel": "BBCNews.uk", "id": "main", "is_main": True, "languages": ["eng"]}],
    "subdivisions": [{"code": "IN-RJ", "name": "Rajasthan", "country": "IN"}, {"code": "IN-UP", "name": "Uttar Pradesh", "country": "IN"},
                     {"code": "ES-CT", "name": "Catalonia", "country": "ES"}, {"code": "US-CA", "name": "California", "country": "US"}],
    "cities": [{"code": "USLAX", "name": "Los Angeles", "country": "US", "wikidata_id": "Q65", "subdivision": "US-CA"}],
}


def iptv_routes(wikidata=None):
    return [("GET", rf"iptv-org\.github\.io/api/{name}\.json$", answer(body)) for name, body in IPTV_DATA.items()] + [
        ("GET", r"worldbank\.org", answer(WORLD_BANK)),
        ("POST", r"query\.wikidata\.org", wikidata or answer({"results": {"bindings": [
            {"item": {"value": "http://www.wikidata.org/entity/Q65"}, "coord": {"value": "Point(-118.243 34.052)"}}]}}))]


async def test_live_tv_places_channels(feed, media_state):
    every = {s["url"] for s in IPTV_DATA["streams"]}
    media.TV_HEALTH.write_text(json.dumps({"at": time(), "live": sorted(every - {"https://cdn.example/Dead.us/index.m3u8"}),
                                           "checked": sorted(every)}))
    (news, note), calls = await run(media.news_tv, feed, routes=iptv_routes())
    titles = by_title(valid(news, 5))
    assert set(titles) == {"Zee Rajasthan", "BBC News", "TV9 Telugu", "KTLA 5 News", "BTV Notícies", "Live UP News"}
    assert titles["Zee Rajasthan"].properties["Placed at"] == "Rajasthan (from its name)"
    assert titles["BBC News"].properties["Coverage"] == "National" and titles["BBC News"].properties["Live HLS"].endswith("1080.m3u8")
    assert titles["TV9 Telugu"].properties["Placed at"].endswith("(from where it is based)")
    assert titles["KTLA 5 News"].properties["Placed at"] == "Los Angeles (from the city it broadcasts to)"
    assert titles["BTV Notícies"].properties["Placed at"].endswith("(from its language)")
    assert titles["Live UP News"].properties["Placed at"].endswith("(from its name)")
    assert "Film and series" in note
    # The Wikidata answer is kept on disk; a second build does not ask again.
    assert json.loads(media.PLACE_CACHE.read_text())["cities"]["Q65"] == [-118.243, 34.052]
    (parliament, _), _ = await run(media.live_tv("parliament"), feed)
    assert [f.properties["title"] for f in parliament] == ["BBC Parliament"]


async def test_live_tv_city_falls_back_to_its_state_when_wikidata_is_busy(feed, media_state):
    (news, _), _ = await run(media.news_tv, feed, routes=iptv_routes(wikidata=answer("busy", 503)))
    ktla = by_title(news)["KTLA 5 News"]
    assert ktla.geometry["coordinates"] == [-120.0, 37.0] and ktla.properties["Coverage"] == "Regional"
    assert "failed_at" in json.loads(media.PLACE_CACHE.read_text())


async def test_check_streams_writes_health(feed, media_state):
    def playlist(request):
        if "good" in request.url.path:
            return answer("#EXTM3U\n#EXT-X-VERSION:3\n")
        if "html" in request.url.path:
            return answer("<html>")
        return answer("x", 404)

    urls = ["https://s.example/good.m3u8", "https://s.example/html.m3u8", "https://s.example/gone.m3u8"]
    _, calls = await run(media._check_streams, feed, urls, routes=[("GET", r"s\.example", playlist)])
    saved = json.loads(media.TV_HEALTH.read_text())
    assert saved["live"] == ["https://s.example/good.m3u8"] and saved["checked"] == urls
    assert calls.calls[0].request.headers["Range"] == "bytes=0-512"


def test_stream_health_reads_the_last_check(feed, media_state, monkeypatch):
    started = []
    monkeypatch.setattr(media.asyncio, "create_task", lambda coroutine: started.append(coroutine.close()) or _Done())
    media.TV_HEALTH.write_text(json.dumps({"at": time(), "live": ["a"], "checked": ["a", "b"]}))
    assert media._stream_health(feed, {"a", "b"}) == ({"a"}, {"a", "b"}) and started == []
    media.TV_HEALTH.write_text(json.dumps({"at": time() - 2 * 86400, "live": [], "checked": []}))
    assert media._stream_health(feed, {"a"}) == (set(), set()) and len(started) == 1  # stale: a new check starts
    media.TV_HEALTH.write_text("not json")
    monkeypatch.setattr(media, "_health_task", None)
    assert media._stream_health(feed, {"a"}) is None


class _Done:
    def done(self):
        return False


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


async def test_live_channel_lookup_is_exact_and_country_scoped(feed, media_state, monkeypatch):
    channels = [*IPTV_DATA["channels"], channel("OtherBBC.us", "BBC News", "US", alt_names=["American BBC"]),
                channel("BBCThree.uk", "BBC News 3", "UK")]
    streams = [*IPTV_DATA["streams"], stream("OtherBBC.us"), stream("BBCThree.uk")]

    async def directory(client):
        return channels, streams, IPTV_DATA["feeds"], IPTV_DATA["subdivisions"], IPTV_DATA["cities"]

    monkeypatch.setattr(media, "_news_sources", directory)
    monkeypatch.setattr(media, "_stream_health", lambda *_: None)
    found, _ = await run(media.find_live_channel, feed, "BBC News", "U.K.", routes=iptv_routes())
    assert found["status"] == "match" and found["layer"] == "news-tv"
    assert found["feature"].properties["Live HLS"].endswith("bbc/1080.m3u8")
    wrong, _ = await run(media.find_live_channel, feed, "BBC News", "India")
    assert wrong == {"status": "not_found", "country": "India", "matches": []}
    ambiguous, _ = await run(media.find_live_channel, feed, "BBC News")
    assert ambiguous["status"] == "ambiguous"
    assert {option["country"] for option in ambiguous["matches"]} == {"United Kingdom", "United States"}
    alias, _ = await run(media.find_live_channel, feed, "American BBC", "US")
    assert alias["feature"].properties["_channel_id"] == "OtherBBC.us"
    suggestions, _ = await run(media.find_live_channel, feed, "BBC", "GB")
    assert suggestions["status"] == "not_found" and "feature" not in suggestions
    assert "OtherBBC.us" not in {option["id"] for option in suggestions["matches"]}
