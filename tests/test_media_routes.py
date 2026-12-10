"""The image and HLS relays (controllers/media.py): only public hosts, only media, size limits, redirects
re-checked at every hop, playlists rewritten so every URI comes back through the relay."""

import asyncio
import socket
from urllib.parse import quote, unquote

import pytest

from app.controllers import media
from feedkit import answer

JPEG = b"\xff\xd8\xff\xe0 jpeg"
PUBLIC = {"cams.example", "cdn.example", "other.example"}


@pytest.fixture
def public_hosts(monkeypatch):
    """Name lookups are faked: these tests must not ask DNS."""
    async def is_public(url):
        from urllib.parse import urlsplit
        return urlsplit(url).hostname in PUBLIC

    monkeypatch.setattr(media, "_public", is_public)
    media._cache.clear()


@pytest.mark.parametrize(("url", "addresses", "public"), [
    ("https://cams.example/a.jpg", ["93.184.216.34"], True),
    ("https://cams.example/a.jpg", ["93.184.216.34", "10.0.0.5"], False),  # one private answer is enough to refuse
    ("http://router.local/a.jpg", ["192.168.1.1"], False),
    ("https://v6.example/a.jpg", ["2606:2800:220:1:248:1893:25c8:1946"], True),
    ("https://v6.example/a.jpg", ["fe80::1%en0"], False),
    ("https://meta.example/a.jpg", ["169.254.169.254"], False),
    ("https://loop.example/a.jpg", ["127.0.0.1"], False),
    ("ftp://cams.example/a.jpg", ["93.184.216.34"], False),
    ("https://user:pass@cams.example/a.jpg", ["93.184.216.34"], False),
    ("https:///a.jpg", [], False),
])
async def test_public_checks_every_address(monkeypatch, url, addresses, public):
    loop = asyncio.get_running_loop()

    async def lookup(host, port, **kwargs):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, port)) for address in addresses]

    monkeypatch.setattr(loop, "getaddrinfo", lookup)
    assert await media._public(url) is public


async def test_public_refuses_names_that_do_not_resolve(monkeypatch):
    loop = asyncio.get_running_loop()

    async def lookup(host, port, **kwargs):
        raise socket.gaierror("nodename nor servname provided")

    monkeypatch.setattr(loop, "getaddrinfo", lookup)
    assert await media._public("https://nowhere.example/x.jpg") is False


def test_image_relay(app_with, public_hosts):
    client = app_with(
        ("GET", r"cams\.example/ok\.jpg", answer(JPEG, headers={"content-type": "image/jpeg; charset=binary"})),
        ("GET", r"cams\.example/hop\.jpg", answer(b"", 302, headers={"location": "https://cdn.example/final.jpg"})),
        ("GET", r"cdn\.example/final\.jpg", answer(JPEG, headers={"content-type": "image/jpeg"})),
        ("GET", r"cams\.example/inside\.jpg", answer(b"", 302, headers={"location": "http://169.254.169.254/latest/meta-data"})),
        ("GET", r"cams\.example/page", answer("<html>", headers={"content-type": "text/html"})),
        ("GET", r"cams\.example/vector\.svg", answer("<svg/>", headers={"content-type": "image/svg+xml"})),
        ("GET", r"cams\.example/huge\.jpg", answer(b"x" * (media.MAX_BYTES + 1), headers={"content-type": "image/jpeg"})),
        ("GET", r"cams\.example/loop\.jpg", answer(b"", 301, headers={"location": "/loop.jpg"})),
    )
    get = lambda path: client.get("/api/v1/media/image", params={"url": f"https://cams.example/{path}"})
    ok = get("ok.jpg")
    assert ok.status_code == 200 and ok.content == JPEG and ok.headers["content-type"] == "image/jpeg"
    calls = len(client.calls)
    assert get("ok.jpg").content == JPEG and len(client.calls) == calls  # ten-second cache
    assert get("hop.jpg").content == JPEG
    assert get("inside.jpg").status_code == 400  # the redirect target is checked too
    assert get("page").status_code == 502 and get("vector.svg").status_code == 502
    assert get("huge.jpg").json()["detail"] == "The image is too large."
    assert get("loop.jpg").json()["detail"] == "Too many redirects."
    assert get("missing.jpg").json()["detail"] == "The camera did not answer."
    assert client.get("/api/v1/media/image", params={"url": "http://10.0.0.1/x.jpg"}).status_code == 400
    assert client.get("/api/v1/media/image", params={"url": "x"}).status_code == 422


def test_image_cache_is_bounded(app_with, public_hosts):
    client = app_with(("GET", r"cams\.example/", answer(JPEG, headers={"content-type": "image/jpeg"})))
    for index in range(125):
        client.get("/api/v1/media/image", params={"url": f"https://cams.example/{index}.jpg"})
    assert len(media._cache) == 120 and "https://cams.example/0.jpg" not in media._cache


MASTER = """#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000
low/index.m3u8
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="audio/en.m3u8"
#EXT-X-KEY:METHOD=AES-128,URI="https://other.example/key.bin"
https://other.example/high/index.m3u8
"""


def test_rewrite_sends_every_uri_through_the_relay():
    text = media._rewrite(MASTER, "https://cams.example/live/master.m3u8")
    lines = text.splitlines()
    assert lines[0] == "#EXTM3U" and lines[1].startswith("#EXT-X-STREAM-INF")
    assert lines[2] == "/api/v1/media/hls?url=" + quote("https://cams.example/live/low/index.m3u8", safe="")
    assert 'URI="/api/v1/media/hls?url=' + quote("https://cams.example/live/audio/en.m3u8", safe="") + '"' in lines[3]
    assert unquote(lines[4].split("url=")[1].rstrip('"')) == "https://other.example/key.bin"
    assert unquote(lines[5].split("url=")[1]) == "https://other.example/high/index.m3u8"
    assert text.endswith("\n")


def test_hls_relay(app_with, public_hosts):
    client = app_with(
        ("GET", r"cams\.example/live/master\.m3u8", answer(MASTER, headers={"content-type": "application/vnd.apple.mpegurl"})),
        ("GET", r"cams\.example/live/plain\.m3u8", answer(MASTER, headers={"content-type": "text/plain"})),
        ("GET", r"cams\.example/seg1\.ts", answer(b"\x47" * 188, headers={"content-type": "video/mp2t"})),
        ("GET", r"cams\.example/untyped\.ts", answer(b"\x47" * 188)),
        ("GET", r"cams\.example/hop\.m3u8", answer(b"", 307, headers={"location": "/live/master.m3u8"})),
        ("GET", r"cams\.example/page", answer("<html>", headers={"content-type": "text/html"})),
        ("GET", r"cams\.example/gone\.ts", answer(b"", 404)),
        ("GET", r"cams\.example/big\.ts", answer(b"\x47" * (media.MAX_SEGMENT + 1), headers={"content-type": "video/mp2t"})),
    )
    get = lambda path: client.get("/api/v1/media/hls", params={"url": f"https://cams.example/{path}"})
    playlist = get("live/master.m3u8")
    assert playlist.headers["content-type"] == "application/vnd.apple.mpegurl" and playlist.headers["cache-control"] == "no-cache"
    assert "/api/v1/media/hls?url=" in playlist.text and "\nlow/index.m3u8" not in playlist.text
    assert get("live/plain.m3u8").headers["content-type"] == "application/vnd.apple.mpegurl"  # sniffed from #EXTM3U
    segment = get("seg1.ts")
    assert segment.content == b"\x47" * 188 and segment.headers["cache-control"] == "public, max-age=30"
    assert get("untyped.ts").headers["content-type"] == "video/mp2t"
    assert "/api/v1/media/hls?url=" in get("hop.m3u8").text
    assert get("page").json()["detail"] == "That is not a media stream."
    assert get("gone.ts").json()["detail"] == "The stream answered 404."
    assert get("big.ts").json()["detail"] == "The stream segment is too large."
    assert get("nothing.ts").json()["detail"] == "The stream did not answer."
    assert client.get("/api/v1/media/hls", params={"url": "https://192.168.0.10/x.m3u8"}).status_code == 400
