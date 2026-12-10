"""Moving clouds for the whole planet: one infrared cloud image of the world every 10 minutes, keyless.

No single free source has the whole planet every 10 minutes, so each frame is a mosaic, the same way
weather agencies build their world composites:

    base         NOAA nowCOAST global longwave IR mosaic: whole world, hourly, 2-3 h behind.
    GOES-West    NASA GIBS, ABI band 13 (10.3 um), every 10 min: the east Pacific (180 W - 108 W).
    GOES-East    NASA GIBS, ABI band 13, every 10 min: the Americas and west Atlantic (108 W - 35 W).
    Meteosat     EUMETSAT MTG FCI 10.5 um, every 10 min: Europe, Africa, the Atlantic (35 W - 42 E).
    Meteosat IO  EUMETSAT MSG SEVIRI 10.8 um over the Indian Ocean, every 15 min (42 E - 95 E).
    Himawari     NASA GIBS, AHI band 13, every 10 min: Asia, Australia, west Pacific (95 E - 180).

Every source is turned into a brightness temperature (GIBS draws a colour scale, published as a colour
map; nowCOAST and EUMETSAT draw grey, calibrated here against GIBS over the same scene), then into cloud
cover: warm ground and sea are clear, cold cloud tops opaque. That is the "cloud key" (God's Eye View
does the same in src/layers/weather/infraredAlpha.js): clear sky becomes transparent instead of a grey
wash over the map. Each geostationary window is feathered into the hourly base, which also fills the
poles (beyond 62 degrees the disks are too oblique) and any source that does not answer.

A frame is one grey JPEG (4096 x 2048, plate carree, white = thick cold cloud) that the browser uses as
the transparency of a cloud layer drawn above the globe. Upstream images are cached on disk: an
observation at a given time never changes.
"""

import asyncio
import hashlib
import math
import re
import time
from collections import OrderedDict
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
from rasterio.io import MemoryFile

from app.core.config import APP_DIR
from app.services.feeds.http import FeedError

STEP = timedelta(minutes=10)
HISTORY_STEPS = 18  # three hours of 10-minute frames
WIDTH, HEIGHT = 4096, 2048
DEG = 360 / WIDTH  # degrees per output pixel
CACHE_DIR = Path(APP_DIR).parent / ".cache" / "clouds"
KEEP_SECONDS = 30 * 3600
LAT_LIMIT = 62  # geostationary disks are too oblique beyond this
FEATHER = 4.0  # degrees over which a window blends into its neighbours and the base

NOWCOAST = "https://nowcoast.noaa.gov/geoserver/observations/satellite/ows"
GIBS_WMS = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi"
GIBS_CAPS = "https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/1.0.0/WMTSCapabilities.xml"
GIBS_COLORMAP = "https://gibs.earthdata.nasa.gov/colormaps/v1.3/Clean_Longwave_Infrared_Window_Band.xml"
EUMETSAT = "https://view.eumetsat.int/geoserver/ows"

# Grey level to temperature (degrees C), fitted against GIBS band 13 over the same area and time
# (2026-12-10 20:00 UTC; tropical Atlantic and Americas). Good to a few degrees for EUMETSAT; nowCOAST's
# mosaic is older than the GOES scene it was compared with, so its fit is looser, which is why it is
# only the base.
GREY_FIT = {"nowcoast": (-0.3501, 40.67), "eumetsat": (-0.4051, 43.70)}

WINDOWS = [
    # id, label, kind, layer, west, east, max age of an observation for a frame (minutes)
    ("goes-west", "GOES-West", "gibs", "GOES-West_ABI_Band13_Clean_Infrared", -180.0, -108.0, 60),
    ("goes-east", "GOES-East", "gibs", "GOES-East_ABI_Band13_Clean_Infrared", -108.0, -35.0, 60),
    ("meteosat", "Meteosat MTG", "eumetsat", "mtg_fd:ir105_hrfi", -35.0, 42.0, 40),
    ("meteosat-io", "Meteosat IODC", "eumetsat", "msg_iodc:ir108", 42.0, 95.0, 45),
    ("himawari", "Himawari", "gibs", "Himawari_AHI_Band13_Clean_Infrared", 95.0, 180.0, 60),
]
BASE_MAX_AGE = 240  # minutes

ATTRIBUTION = ("NOAA nowCOAST; NASA GIBS (GOES-East, GOES-West, Himawari, ABI/AHI band 13); "
               "EUMETSAT (Meteosat MTG and MSG IODC)")

_frames: OrderedDict = OrderedDict()  # frame key -> JPEG bytes (a few in memory; all on disk)
_locks: dict = {}
# Requests at once per service. EUMETSAT answers a large area from a coarse overview (blocky), so its
# windows are read as tiles of at most TILE_DEG degrees, several at a time.
_gates = {"nowcoast": asyncio.Semaphore(2), "gibs": asyncio.Semaphore(4), "eumetsat": asyncio.Semaphore(6)}
TILE_DEG = {"gibs": 400.0, "eumetsat": 24.0}


def _iso(moment: datetime) -> str:
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(text: str) -> datetime:
    return datetime.strptime(text.replace(".000Z", "Z"), "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=UTC)


def expand_interval(text: str, since: datetime) -> list[datetime]:
    """Times in an ISO 8601 interval `start/end/PT10M` (or a single time) from `since` on."""
    parts = text.strip().split("/")
    if len(parts) == 1:
        moment = parse_iso(parts[0])
        return [moment] if moment >= since else []
    start, end = parse_iso(parts[0]), parse_iso(parts[1])
    period = re.fullmatch(r"PT(?:(\d+)H)?(?:(\d+)M)?", parts[2] if len(parts) > 2 else "PT10M")
    if not period or not (period.group(1) or period.group(2)):
        return []
    step = timedelta(hours=int(period.group(1) or 0), minutes=int(period.group(2) or 0))
    if end < since:
        return []
    first = start if start >= since else start + step * math.ceil((since - start) / step)
    out, moment = [], first
    while moment <= end and len(out) < 500:
        out.append(moment)
        moment += step
    return out


def times_from_wms(xml: str, layer: str, since: datetime) -> list[datetime]:
    """Observation times of one layer in a WMS 1.3 capabilities document."""
    start = xml.find(f"<Name>{layer}</Name>")
    if start < 0:
        raise FeedError(f"{layer} is not offered any more.")
    end = xml.find("</Layer>", start)
    dimension = re.search(r'<Dimension[^>]*name="time"[^>]*>([^<]*)</Dimension>', xml[start:end])
    if not dimension:
        raise FeedError(f"{layer} lists no times.")
    times = set()
    for item in dimension.group(1).split(","):
        times.update(expand_interval(item, since))
    return sorted(times)


def times_from_wmts(xml: str, layer: str, since: datetime) -> list[datetime]:
    """Observation times of one GIBS layer from its WMTS capabilities (intervals of 10 minutes)."""
    start = xml.find(f"<ows:Identifier>{layer}</ows:Identifier>")
    if start < 0:
        raise FeedError(f"{layer} is not offered any more.")
    end = xml.find("</Layer>", start)
    times = set()
    for value in re.findall(r"<Value>([^<]+)</Value>", xml[start:end]):
        times.update(expand_interval(value, since))
    return sorted(times)


def colormap(xml: str) -> np.ndarray:
    """GIBS colour map as a lookup table: RGB (5 bits a channel, 32768 cells) -> temperature (degrees C).

    Each cell takes the nearest entry of the map. GIBS resamples its images, so about a quarter of the
    pixels are blends of two neighbouring colours that are in no table; read exactly, they would be holes
    (and speckle). Cells far from every entry (> 40 in RGB) are no data."""
    entries = []
    for match in re.finditer(r'rgb="(\d+),(\d+),(\d+)" transparent="false"[^>]*?value="[\[(]([-\d.]+),([-\d.]+)[\])]"', xml):
        r, g, b, low, high = match.groups()
        entries.append((int(r), int(g), int(b), (float(low) + float(high)) / 2))
    if len(entries) < 50:
        raise FeedError("The GIBS colour map could not be read.")
    table = np.array(entries, np.float64)
    levels = np.arange(32) * 8 + 4.0
    cells = np.stack(np.meshgrid(levels, levels, levels, indexing="ij"), -1).reshape(-1, 3)
    distance = ((cells[:, None, :] - table[None, :, :3]) ** 2).sum(-1)
    nearest = distance.argmin(1)
    lut = table[nearest, 3]
    lut[distance[np.arange(len(cells)), nearest] > 40 ** 2] = np.nan
    return lut


def decode(body: bytes) -> tuple[np.ndarray, np.ndarray | None]:
    """An image as (bands, height, width) uint8, plus its palette (index -> RGBA) when it has one."""
    if not (body.startswith(b"\x89PNG") or body.startswith(b"\xff\xd8")):
        snippet = body[:120].decode("utf-8", "replace").strip()
        raise FeedError(f"The satellite service sent no image ({snippet[:80] or 'empty answer'}).")
    try:
        with MemoryFile(body) as memory, memory.open() as image:
            data = image.read()
            palette = None
            if image.count == 1:
                try:
                    entries = image.colormap(1)
                    palette = np.zeros((256, 4), np.uint8)
                    for index, rgba in entries.items():
                        palette[index] = rgba
                except ValueError:
                    palette = None
            return data, palette
    except Exception as error:  # rasterio raises its own error types for a broken image
        raise FeedError("A satellite image could not be decoded.") from error


def temperature_of(kind: str, data: np.ndarray, palette: np.ndarray | None, table: np.ndarray | None) -> np.ndarray:
    """Brightness temperature (degrees C) per pixel; NaN where the image has no data."""
    if palette is not None:
        data = np.moveaxis(palette[data[0]], -1, 0)
    if kind == "gibs":
        index = ((data[0].astype(np.int64) >> 3) << 10) | ((data[1].astype(np.int64) >> 3) << 5) | (data[2].astype(np.int64) >> 3)
        out = table[index]
    else:
        grey = data[0].astype(np.float64)
        slope, intercept = GREY_FIT[kind]
        out = slope * grey + intercept
    if data.shape[0] in (2, 4):
        out[data[-1] == 0] = np.nan
    if kind == "eumetsat":
        out[data[0] == 0] = np.nan  # outside the disk
    return out


def cover_of(temperature: np.ndarray, lats: np.ndarray) -> np.ndarray:
    """Cloud cover 0..1 from temperature: ground and sea warmer than the clear-sky threshold are clear,
    tops below -45 C opaque. The threshold falls towards the poles (8 C up to 35 degrees, -40 C from 72 degrees to the
    pole), so frozen ground in winter is not drawn as a grey haze; the faintest few percent are dropped,
    which removes the speckle of warm sea."""
    clear = 8.0 - 1.3 * np.clip(np.abs(lats) - 35.0, 0.0, 37.0)
    cover = np.clip((clear[:, None] - temperature) / (clear[:, None] + 45.0), 0.0, 1.0)
    cover = np.clip((cover - 0.06) / 0.94, 0.0, 1.0)
    return np.where(np.isnan(temperature), np.nan, cover ** 0.85)


def match_to(cover: np.ndarray, reference: np.ndarray, weight: np.ndarray) -> np.ndarray:
    """Map a window's cover onto the base's distribution over the same area (quantile matching). The
    satellites use different sensors and calibrations, so the same cloud reads a little warmer or colder
    in each; without this the window edges show as seams. Needs a large common area to be safe."""
    both = (weight > 0.5) & ~np.isnan(cover) & ~np.isnan(reference)
    if both.sum() < 20000:
        return cover
    levels = np.linspace(0.02, 0.98, 33)
    source = np.quantile(cover[both], levels)
    target = np.quantile(reference[both], levels)
    source = np.maximum.accumulate(source + np.arange(len(levels)) * 1e-6)
    target = np.maximum.accumulate(target)
    return np.where(np.isnan(cover), np.nan, np.interp(cover, source, target))


def window_weight(west: float, east: float, lons: np.ndarray, lats: np.ndarray) -> np.ndarray:
    """1 inside a window, falling to 0 over FEATHER degrees at its edges (none at the antimeridian)."""
    ramp_w = np.ones_like(lons) if west <= -180 else np.clip((lons - west) / FEATHER + 0.5, 0, 1)
    ramp_e = np.ones_like(lons) if east >= 180 else np.clip((east - lons) / FEATHER + 0.5, 0, 1)
    ramp_lat = np.clip((LAT_LIMIT - np.abs(lats)) / FEATHER, 0, 1)
    return ramp_w[None, :] * ramp_e[None, :] * ramp_lat[:, None]


def encode_jpeg(cover: np.ndarray) -> bytes:
    grey = np.round(np.nan_to_num(cover, nan=0.0) * 255).astype(np.uint8)
    with MemoryFile() as memory:
        with memory.open(driver="JPEG", width=grey.shape[1], height=grey.shape[0], count=1, dtype="uint8",
                         quality=88) as image:
            image.write(grey, 1)
        return memory.read()


class Clouds:
    """Frame lists and frames, with the upstream images cached on disk and in-flight requests shared."""

    def __init__(self, client):
        self.client = client
        CACHE_DIR.mkdir(parents=True, exist_ok=True)

    # --- what exists --------------------------------------------------------------------------------
    async def _source_times(self, since: datetime) -> dict[str, list[datetime]]:
        async def nowcoast():
            xml = await self.client.cached(("clouds-caps", "nowcoast"), 300, lambda: self._text(
                NOWCOAST, {"service": "WMS", "version": "1.3.0", "request": "GetCapabilities"}))
            return times_from_wms(xml, "global_longwave_imagery_mosaic", since - timedelta(minutes=BASE_MAX_AGE))

        async def gibs():
            return await self.client.cached(("clouds-caps", "gibs"), 300, lambda: self._text(GIBS_CAPS, None, 40_000_000))

        async def eumetsat():
            return await self.client.cached(("clouds-caps", "eumetsat"), 300, lambda: self._text(
                EUMETSAT, {"service": "WMS", "version": "1.3.0", "request": "GetCapabilities"}))

        results = await asyncio.gather(nowcoast(), gibs(), eumetsat(), return_exceptions=True)
        if isinstance(results[0], Exception):
            raise FeedError("NOAA nowCOAST, the base of every cloud frame, is not answering.") from results[0]
        out = {"base": results[0]}
        for window_id, _label, kind, layer, *_rest, max_age in WINDOWS:
            source = results[1] if kind == "gibs" else results[2]
            if isinstance(source, Exception):
                out[window_id] = []
                continue
            parse = times_from_wmts if kind == "gibs" else times_from_wms
            try:
                out[window_id] = parse(source, layer, since - timedelta(minutes=max_age))
            except FeedError:
                out[window_id] = []
        return out

    async def _text(self, url, params, max_bytes=4_000_000):
        body = await self.client.read(url, params=params, max_bytes=max_bytes)
        return body.decode("utf-8", "replace")

    @staticmethod
    def pick(times: list[datetime], moment: datetime, max_age_min: int) -> datetime | None:
        """The newest observation at or before `moment`, no older than `max_age_min`."""
        best = None
        for value in times:
            if value <= moment and moment - value <= timedelta(minutes=max_age_min):
                best = value
        return best

    async def frames(self, now: datetime | None = None) -> dict:
        now = now or datetime.now(UTC)
        latest = now.replace(second=0, microsecond=0) - timedelta(minutes=now.minute % 10)
        since = latest - STEP * HISTORY_STEPS
        sources = await self._source_times(since)
        frames = []
        for step in range(HISTORY_STEPS, -1, -1):
            moment = latest - STEP * step
            base = self.pick(sources["base"], moment, BASE_MAX_AGE)
            if not base:
                continue
            used = {"base": _iso(base)}
            for window_id, *_rest, max_age in WINDOWS:
                picked = self.pick(sources[window_id], moment, max_age)
                if picked:
                    used[window_id] = _iso(picked)
            frames.append({"time": _iso(moment), "key": self.key(used), "sources": used})
        if not frames:
            raise FeedError("No infrared observations from the last few hours are available yet.")
        return {
            "frames": frames,
            "width": WIDTH, "height": HEIGHT, "bounds": [-180, -90, 180, 90],
            "windows": [{"id": w[0], "name": w[1], "west": w[4], "east": w[5]} for w in WINDOWS],
            "attribution": ATTRIBUTION,
            "note": "Infrared cloud tops: cold high cloud is opaque, warm low cloud faint; very cold ground "
                    "(polar ice in winter) can read as cloud.",
        }

    @staticmethod
    def key(used: dict) -> str:
        text = "|".join(f"{name}={value}" for name, value in sorted(used.items()))
        return hashlib.sha1(text.encode()).hexdigest()[:16]

    # --- one frame ----------------------------------------------------------------------------------
    async def frame(self, sources: dict) -> bytes:
        """The JPEG for one frame, built from the named source times (validated against `frames`)."""
        key = self.key(sources)
        if key in _frames:
            _frames.move_to_end(key)
            return _frames[key]
        path = CACHE_DIR / f"frame-{key}.jpg"
        if path.exists():
            return self._remember(key, path.read_bytes())
        lock = _locks.setdefault(key, asyncio.Lock())
        async with lock:
            if path.exists():
                return self._remember(key, path.read_bytes())
            body = await self._build(sources)
            path.write_bytes(body)
            self._prune()
            _locks.pop(key, None)
            return self._remember(key, body)

    @staticmethod
    def cached(key: str) -> bytes | None:
        """A frame built before, if it is still in memory or on disk."""
        if not re.fullmatch(r"[0-9a-f]{16}", key):
            return None
        if key in _frames:
            return _frames[key]
        path = CACHE_DIR / f"frame-{key}.jpg"
        return path.read_bytes() if path.exists() else None

    @staticmethod
    def _remember(key, body):
        _frames[key] = body
        while len(_frames) > 24:
            _frames.popitem(last=False)
        return body

    @staticmethod
    def _prune():
        cutoff = time.time() - KEEP_SECONDS
        for old in CACHE_DIR.glob("*"):
            try:
                if old.stat().st_mtime < cutoff:
                    old.unlink()
            except OSError:
                pass

    async def _image(self, name: str, url: str, params: dict, timeout_s: float, service: str = "gibs") -> bytes:
        """One upstream image, from disk when it was fetched before (observations never change)."""
        digest = hashlib.sha1((url + repr(sorted(params.items()))).encode()).hexdigest()[:20]
        path = CACHE_DIR / f"src-{name}-{digest}.img"
        if path.exists():
            return path.read_bytes()
        async with _gates[service]:
            if path.exists():
                return path.read_bytes()
            try:
                body = await asyncio.wait_for(self.client.read(url, params=params, max_bytes=30_000_000), timeout_s)
            except TimeoutError as error:
                raise FeedError(f"{name} took longer than {timeout_s:.0f} s.") from error
            decode(body)  # refuse an error page before it is cached
            path.write_bytes(body)
            return body

    async def _build(self, sources: dict) -> bytes:
        lons = -180 + (np.arange(WIDTH) + 0.5) * DEG
        lats = 90 - (np.arange(HEIGHT) + 0.5) * DEG

        async def base():
            body = await self._image("nowcoast", NOWCOAST, {
                "service": "WMS", "version": "1.3.0", "request": "GetMap", "format": "image/png", "transparent": "true",
                "crs": "EPSG:4326", "styles": "", "bbox": "-90,-180,90,180", "width": str(WIDTH // 2),
                "height": str(HEIGHT // 2), "layers": "global_longwave_imagery_mosaic", "time": sources["base"]}, 60, "nowcoast")

            def work():
                data, palette = decode(body)
                cover = cover_of(temperature_of("nowcoast", data, palette, None), lats[::2])
                return np.repeat(np.repeat(cover, 2, axis=0), 2, axis=1)  # 2048 x 1024 doubled to the frame size
            return await asyncio.to_thread(work)

        table = None
        if any(w[2] == "gibs" and w[0] in sources for w in WINDOWS):
            table = colormap(await self.client.cached(("clouds-colormap",), 86400, lambda: self._text(GIBS_COLORMAP, None)))

        async def window(spec):
            window_id, label, kind, layer, west, east, _age = spec
            col0, col1 = int(round((west + 180) / DEG)), int(round((east + 180) / DEG))
            row0, row1 = int(round((90 - LAT_LIMIT - FEATHER) / DEG)), int(round((90 + LAT_LIMIT + FEATHER) / DEG))
            # Read a little past the window so the feather has data to blend from.
            pad = int(FEATHER / DEG)
            c0, c1 = max(0, col0 - pad), min(WIDTH, col1 + pad)
            w0, e0 = -180 + c0 * DEG, -180 + c1 * DEG
            n0, s0 = 90 - row0 * DEG, 90 - row1 * DEG
            width, height = c1 - c0, row1 - row0
            step = max(1, int(TILE_DEG[kind] / DEG))
            cols = [(x, min(c1, x + step)) for x in range(c0, c1, step)]
            rows = [(y, min(row1, y + step)) for y in range(row0, row1, step)]

            async def tile(x0, x1, y0, y1):
                bbox = f"{90 - y1 * DEG:.4f},{-180 + x0 * DEG:.4f},{90 - y0 * DEG:.4f},{-180 + x1 * DEG:.4f}"
                if kind == "gibs":
                    url, params, timeout_s = GIBS_WMS, {
                        "SERVICE": "WMS", "REQUEST": "GetMap", "VERSION": "1.3.0", "FORMAT": "image/png", "TRANSPARENT": "true",
                        "CRS": "EPSG:4326", "STYLES": "", "LAYERS": layer, "BBOX": bbox, "WIDTH": str(x1 - x0),
                        "HEIGHT": str(y1 - y0), "TIME": sources[window_id]}, 40
                else:
                    url, params, timeout_s = EUMETSAT, {
                        "service": "WMS", "version": "1.3.0", "request": "GetMap", "format": "image/png", "transparent": "true",
                        "crs": "EPSG:4326", "styles": "", "layers": layer, "bbox": bbox, "width": str(x1 - x0),
                        "height": str(y1 - y0), "time": sources[window_id]}, 45
                body = await self._image(window_id, url, params, timeout_s, kind)

                def work():
                    data, palette = decode(body)
                    if data.shape[1:] != (y1 - y0, x1 - x0):
                        raise FeedError(f"{label} sent an image of the wrong size.")
                    return temperature_of(kind, data, palette, table)
                return x0, y0, await asyncio.to_thread(work)

            parts = await asyncio.gather(*(tile(x0, x1, y0, y1) for x0, x1 in cols for y0, y1 in rows), return_exceptions=True)
            if all(isinstance(part, Exception) for part in parts):
                raise parts[0]
            temperature = np.full((height, width), np.nan)
            for part in parts:
                if isinstance(part, Exception):
                    continue  # a missing tile leaves the base under it
                x0, y0, values = part
                temperature[y0 - row0:y0 - row0 + values.shape[0], x0 - c0:x0 - c0 + values.shape[1]] = values
            return spec, (row0, row1, c0, c1), cover_of(temperature, lats[row0:row1])

        tasks = [base()] + [window(spec) for spec in WINDOWS if spec[0] in sources]
        results = await asyncio.gather(*tasks, return_exceptions=True)
        if isinstance(results[0], Exception):
            raise FeedError("The global infrared base image is unavailable.") from results[0]
        out = results[0].copy()
        for result in results[1:]:
            if isinstance(result, Exception):
                continue  # the hourly base stands in for a satellite that did not answer
            (window_id, _label, _kind, _layer, west, east, _age), (row0, row1, c0, c1), cover = result
            weight = window_weight(west, east, lons[c0:c1], lats[row0:row1])
            target = out[row0:row1, c0:c1]
            cover = match_to(cover, target, weight)
            weight = np.where(np.isnan(cover), 0.0, weight)
            base_part = np.nan_to_num(target, nan=0.0)
            out[row0:row1, c0:c1] = base_part * (1 - weight) + np.nan_to_num(cover, nan=0.0) * weight
        return await asyncio.to_thread(encode_jpeg, out)
