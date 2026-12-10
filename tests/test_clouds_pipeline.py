"""The cloud-frame pipeline end to end (feeds/clouds.py Clouds and controllers/clouds.py): frame lists from three
capabilities documents, a frame mosaicked from a base and satellite windows (tiles, a failed tile, the disk
cache), and the routes that list and serve frames."""

from datetime import UTC, datetime

import numpy as np
import pytest
from rasterio.io import MemoryFile

from app.controllers import clouds as cloud_routes
from app.services.feeds import clouds
from app.services.feeds.http import FeedError
from feedkit import answer, run

NOW = datetime(2026, 12, 10, 20, 5, tzinfo=UTC)
NOWCOAST_CAPS = """<WMS_Capabilities><Capability><Layer><Layer><Name>global_longwave_imagery_mosaic</Name>
<Dimension name="time" units="ISO8601">2026-12-10T16:00:00.000Z,2026-12-10T17:00:00.000Z,2026-12-10T18:00:00.000Z,2026-12-10T19:00:00.000Z,2026-12-10T20:00:00.000Z</Dimension>
</Layer></Layer></Capability></WMS_Capabilities>"""
GIBS_CAPS = """<Capabilities xmlns:ows="http://www.opengis.net/ows/1.1"><Contents><Layer><ows:Identifier>GOES-East_ABI_Band13_Clean_Infrared</ows:Identifier>
<Dimension><Value>2026-12-01T00:00:00Z/2026-12-10T20:00:00Z/PT10M</Value></Dimension></Layer></Contents></Capabilities>"""
# Grey levels 0..248 in steps of 4 stand for 40 C down to -84 C.
COLORMAP = "".join(f'<ColorMapEntry rgb="{g},{g},{g}" transparent="false" sourceValue="x" value="({t},{t + 1}]"/>'
                   for g, t in zip(range(0, 250, 4), range(40, -200, -2), strict=False))


@pytest.fixture(autouse=True)
def cloud_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(clouds, "CACHE_DIR", tmp_path / "clouds")
    clouds._frames.clear()
    clouds._locks.clear()
    return tmp_path / "clouds"


def png(bands):
    bands = np.asarray(bands, np.uint8)
    with MemoryFile() as memory:
        with memory.open(driver="PNG", width=bands.shape[2], height=bands.shape[1], count=bands.shape[0], dtype="uint8") as image:
            image.write(bands)
        return memory.read()


async def frames_of(client, now):
    return await clouds.Clouds(client).frames(now)


async def frame_of(client, sources):
    return await clouds.Clouds(client).frame(sources)


def caps_routes(eumetsat=None):
    return [("GET", r"nowcoast\.noaa\.gov.*GetCapabilities", answer(NOWCOAST_CAPS)),
            ("GET", r"WMTSCapabilities\.xml", answer(GIBS_CAPS)),
            ("GET", r"view\.eumetsat\.int.*GetCapabilities", eumetsat or answer("<html>down</html>", 503))]


async def test_frames_list_three_hours(feed):
    listing, _ = await run(frames_of, feed, NOW, routes=caps_routes())
    frames = listing["frames"]
    assert len(frames) == clouds.HISTORY_STEPS + 1 and frames[0]["time"] == "2026-12-10T17:00:00Z" and frames[-1]["time"] == "2026-12-10T20:00:00Z"
    assert frames[-1]["sources"] == {"base": "2026-12-10T20:00:00Z", "goes-east": "2026-12-10T20:00:00Z"}
    assert frames[1]["sources"]["base"] == "2026-12-10T17:00:00Z"  # 17:10 uses the hourly 17:00 base
    assert len({frame["key"] for frame in frames}) == len(frames)
    assert listing["width"] == 4096 and [w["id"] for w in listing["windows"]][:2] == ["goes-west", "goes-east"]


async def test_frames_need_the_base(feed):
    with pytest.raises(FeedError, match="nowCOAST"):
        await run(frames_of, feed, NOW, routes=[("GET", r"nowcoast", answer("x", 500)), ("GET", r"WMTS", answer(GIBS_CAPS)),
                                                                   ("GET", r"eumetsat", answer("x", 500))])
    old = NOWCOAST_CAPS.replace("2026-12-10T1", "2026-12-01T1").replace("2026-12-10T20", "2026-12-01T20")
    feed.cache.clear()
    with pytest.raises(FeedError, match="No infrared observations"):
        await run(frames_of, feed, NOW, routes=[("GET", r"nowcoast", answer(old)), ("GET", r"WMTS", answer(GIBS_CAPS)),
                                                                   ("GET", r"eumetsat", answer("x", 500))])


def test_key_and_cached_lookups(cloud_cache):
    clouds.Clouds.__init__(object.__new__(clouds.Clouds), None)  # makes the cache folder
    key = clouds.Clouds.key({"base": "a", "goes-east": "b"})
    assert key == clouds.Clouds.key({"goes-east": "b", "base": "a"}) and len(key) == 16
    assert clouds.Clouds.cached("../../etc/passwd") is None and clouds.Clouds.cached(key) is None
    (cloud_cache / f"frame-{key}.jpg").write_bytes(b"jpeg")
    assert clouds.Clouds.cached(key) == b"jpeg"


def test_prune_removes_old_files(cloud_cache):
    import os
    import time
    cloud_cache.mkdir(parents=True, exist_ok=True)
    old, new = cloud_cache / "src-old.img", cloud_cache / "src-new.img"
    old.write_bytes(b"x")
    new.write_bytes(b"x")
    stale = time.time() - clouds.KEEP_SECONDS - 60
    os.utime(old, (stale, stale))
    clouds.Clouds._prune()
    assert not old.exists() and new.exists()


def frame_routes(failing_tile=False):
    lons = -180 + (np.arange(2048) + 0.5) * 360 / 2048
    base = np.where(lons < 0, 200, 100)[None, None, :].repeat(1024, axis=1).astype(np.uint8)  # cold west, warm east

    def gibs(request):
        width, height = int(request.url.params["WIDTH"]), int(request.url.params["HEIGHT"])
        # -20 C in the west of the window to -84 C in the east: a spread the cross-satellite matching can map.
        ramp = np.linspace(120, 248, width)[None, None, :].repeat(height, axis=1).repeat(3, axis=0)
        return answer(png(ramp))

    seen = []

    def eumetsat(request):
        seen.append(request.url.params["bbox"])
        if failing_tile and len(seen) == 1:
            return answer("<ServiceExceptionReport/>", headers={"content-type": "text/xml"})
        width, height = int(request.url.params["width"]), int(request.url.params["height"])
        return answer(png(np.full((1, height, width), 230)))

    return [("GET", r"nowcoast\.noaa\.gov.*GetMap", answer(png(base))), ("GET", r"colormaps/.*\.xml", answer(COLORMAP)),
            ("GET", r"gibs\.earthdata\.nasa\.gov/wms", gibs), ("GET", r"view\.eumetsat\.int.*GetMap", eumetsat)], seen


def read_jpeg(body):
    with MemoryFile(body) as memory, memory.open() as image:
        return image.read(1)


def pixel(grey, lon, lat):
    return int(grey[int((90 - lat) / clouds.DEG), int((lon + 180) / clouds.DEG)])


async def test_frame_mosaic_and_cache(feed, cloud_cache):
    sources = {"base": "2026-12-10T20:00:00Z", "goes-east": "2026-12-10T20:00:00Z", "meteosat": "2026-12-10T20:00:00Z"}
    routes, seen = frame_routes(failing_tile=True)
    body, calls = await run(frame_of, feed, sources, routes=routes)
    grey = read_jpeg(body)
    assert grey.shape == (clouds.HEIGHT, clouds.WIDTH)
    assert pixel(grey, -45, 0) > pixel(grey, -95, 0) + 20  # the GOES-East ramp, matched to the base
    assert pixel(grey, -150, 0) == pytest.approx(185, abs=6)  # base only: -29 C at the equator
    assert pixel(grey, 100, 0) < 20 and pixel(grey, -150, 80) < 20  # warm sea; -29 C is clear sky near the pole
    assert len(seen) > 6  # Meteosat is read in 24-degree tiles; one failed and the base stands under it
    assert (cloud_cache / f"frame-{clouds.Clouds.key(sources)}.jpg").exists()
    assert len(list(cloud_cache.glob("src-*.img"))) == len(calls.calls) - 2  # every good image kept, not the error page

    again, calls = await run(frame_of, feed, sources)
    assert again == body and calls.calls == []  # from memory
    clouds._frames.clear()
    from_disk, calls = await run(frame_of, feed, sources)
    assert from_disk == body and calls.calls == []


async def test_frame_survives_a_window_of_the_wrong_size(feed):
    routes, _ = frame_routes()
    routes[2] = ("GET", r"gibs\.earthdata\.nasa\.gov/wms", answer(png(np.full((3, 10, 10), 200))))
    body, _ = await run(frame_of, feed, {"base": "2026-12-10T20:00:00Z", "goes-east": "2026-12-10T20:00:00Z"}, routes=routes)
    grey = read_jpeg(body)
    assert pixel(grey, -45, 0) == pytest.approx(pixel(grey, -95, 0), abs=6)  # only the base there, no window ramp


async def test_frame_without_base_fails_readably(feed):
    routes, _ = frame_routes()
    routes[0] = ("GET", r"nowcoast\.noaa\.gov.*GetMap", answer("<html>maintenance</html>"))
    with pytest.raises(FeedError, match="global infrared base image"):
        await run(frame_of, feed, {"base": "2026-12-10T20:00:00Z"}, routes=routes)


async def test_image_timeout(feed, monkeypatch, cloud_cache):
    import asyncio

    async def slow(*args, **kwargs):
        await asyncio.sleep(5)

    clouds.Clouds(feed)
    monkeypatch.setattr(feed, "read", slow)
    with pytest.raises(FeedError, match="took longer than 0 s"):
        await clouds.Clouds(feed)._image("gibs-test", "https://x.example", {}, 0.01)


# --- routes ------------------------------------------------------------------------------------

class FakeClouds:
    built = []

    def __init__(self, client):
        pass

    async def frames(self):
        return {"frames": [{"time": "t", "key": "0123456789abcdef", "sources": {"base": "b"}}]}

    async def frame(self, sources):
        FakeClouds.built.append(sources)
        if sources.get("base") == "broken":
            raise FeedError("NOAA nowCOAST is not answering.")
        return b"\xff\xd8 jpeg"

    @staticmethod
    def cached(key):
        return b"\xff\xd8 old" if key == "fedcba9876543210" else None


@pytest.fixture
def cloud_app(app_with, monkeypatch):
    from app.main import app
    if hasattr(app.state, "clouds"):
        monkeypatch.delattr(app.state, "clouds")
    monkeypatch.setattr(cloud_routes, "Clouds", FakeClouds)
    yield app_with()
    if hasattr(app.state, "clouds"):
        del app.state.clouds


def test_cloud_routes(cloud_app):
    assert cloud_app.get("/api/v1/weather/clouds").json()["frames"][0]["key"] == "0123456789abcdef"
    frame = cloud_app.get("/api/v1/weather/clouds/0123456789abcdef.jpg")
    assert frame.content == b"\xff\xd8 jpeg" and frame.headers["cache-control"] == "public, max-age=86400, immutable"
    assert cloud_app.get("/api/v1/weather/clouds/fedcba9876543210.jpg").content == b"\xff\xd8 old"  # left the list, still on disk
    missing = cloud_app.get("/api/v1/weather/clouds/aaaaaaaaaaaaaaaa.jpg")
    assert missing.status_code == 404 and "reload the frame list" in missing.json()["detail"]


def test_cloud_routes_report_upstream_failure(cloud_app, monkeypatch):
    async def down(self):
        raise FeedError("NOAA nowCOAST, the base of every cloud frame, is not answering.")

    monkeypatch.setattr(FakeClouds, "frames", down)
    response = cloud_app.get("/api/v1/weather/clouds")
    assert response.status_code == 502 and "nowCOAST" in response.json()["detail"]
    assert cloud_app.get("/api/v1/weather/clouds/0123456789abcdef.jpg").status_code == 502


def test_cloud_frame_build_failure(cloud_app, monkeypatch):
    async def broken(self):
        return {"frames": [{"time": "t", "key": "0123456789abcdef", "sources": {"base": "broken"}}]}

    monkeypatch.setattr(FakeClouds, "frames", broken)
    response = cloud_app.get("/api/v1/weather/clouds/0123456789abcdef.jpg")
    assert response.status_code == 502 and response.json()["detail"] == "NOAA nowCOAST is not answering."
