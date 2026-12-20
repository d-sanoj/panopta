"""A world whose right answers are known, for checking the assistant in a real browser.

Live feeds change between two runs, so a wrong count can hide behind "it moved". Here the rows are fixed and each one
carries, outside its own data, what it is for: inside Texas, inside its box but not its border, on an island that
belongs to India, faster but just too far from Dallas. The page's searches are answered by the app's real search code
over these rows; the expected answers below come from how the rows were made and from plain trigonometry, never from
that search code.
"""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
import math
from pathlib import Path
import re
import sys

from pydantic_core import to_json

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.controllers.capabilities import REGISTRY  # noqa: E402
from app.controllers.layers import _info  # noqa: E402
from app.models.layers import Feature, LayerSnapshot  # noqa: E402
from app.models.workspace import DataQuery  # noqa: E402
from app.services import lookup, workspace  # noqa: E402
from app.services.capabilities import CODES, CapabilityError, Context  # noqa: E402
from app.services.feeds.http import FeedClient, FeedError  # noqa: E402
from app.services.selections import ResultSets  # noqa: E402

DALLAS, TOKYO = (-96.797, 32.777), (139.69, 35.69)
NOW = datetime.now(UTC).replace(microsecond=0)
HIDDEN = "_made_for"  # dropped before a row is served


def km(a, b):
    """Great-circle distance, written here on purpose: the answers must not come from the code under test."""
    (x, y), (u, v) = ([math.radians(part) for part in point] for point in (a, b))
    return 12742 * math.asin(math.sqrt(math.sin((v - y) / 2) ** 2 + math.cos(y) * math.cos(v) * math.sin((u - x) / 2) ** 2))


def row(lon, lat, title, made_for, **properties):
    return {"lon": lon, "lat": lat, HIDDEN: made_for, "properties": {"title": title, **properties}}


def planes():
    made, number = [], 0

    def add(lon, lat, made_for, speed=400, altitude=35000, title=None, address=None):
        nonlocal number
        number += 1
        made.append(row(lon, lat, title or f"FLT{number}", made_for, **{"ICAO address": address or f"{number:06x}", "Type": ("A320", "B738", "E190")[number % 3],
                        "Ground speed (kt)": speed, "Barometric altitude (ft)": altitude, "Track (°)": 90}))
    for i in range(120):  # spread over the middle of Texas, well inside its border
        add(-101 + (i % 12) / 3, 30 + (i // 12) / 3.2, "Texas", 300 + i)
    add(-97.1, 33.0, "Texas", 600)                              # the fastest near Dallas
    add(-96.5, 32.5, "Texas", 595)
    add(-96.9, 32.2, "Texas", 590, title="TWIN")                # two aircraft with one call sign
    add(-97.2, 32.6, "Texas", 590, title="TWIN")                # and one speed
    add(-96.6, 33.1, "Texas", 585)
    add(-96.8, 32.8, "Texas", None)                             # no speed reported: cannot be ranked
    add(-96.7, 32.7, "Texas", 0, altitude=0)                    # zero is a value
    add(-97.1, 33.0, "copy", 600, address=made[120]["properties"]["ICAO address"])  # the same aircraft twice in the feed
    add(-96.0, 34.3, "outside", 900)                            # faster, 180 km from Dallas, in Oklahoma
    add(-103.6, 33.4, "outside", 880)                           # New Mexico, inside Texas's box
    add(-93.0, 31.0, "outside", 870)                            # Louisiana
    add(-100.5, 28.0, "outside", 860)                           # Mexico
    for i in range(30):
        add(75 + i % 6, 18 + i // 6, "India", 420 + i, 24500 + i * 500)
    add(92.75, 11.65, "India", 350)                             # Port Blair, 1,200 km from the mainland
    add(93.8, 7.0, "India", 340)                                # Great Nicobar, nearer to Sumatra than to India
    for i in range(9):
        add(138.5 + (i % 3) / 2, 35.6 + (i // 3) / 2, "Japan", 430 + i, 28000 + i * 1000)
    add(127.75, 26.3, "Japan", 440, 37000)                      # Okinawa
    for i in range(12):
        add(142 + i % 4, -34 + i // 4, "Australia", 400 + i * 10, 27500 + i * 1000)
    add(147.3, -42.2, "Australia", 380, 33000)                  # Tasmania
    add(127.0, 37.4, "outside", 700)                            # Seoul, inside Japan's box
    for lon, lat in ((84.1, 28.3), (70.0, 30.2), (80.7, 7.6), (90.4, 23.8), (96.1, 21.0)):
        add(lon, lat, "outside", 700)                           # Nepal, Pakistan, Sri Lanka, Bangladesh, Myanmar
    for i, (speed, altitude) in enumerate(((210, 12000), (250, 21000), (260, 24000), (270, 30000), (390, 36000), (455, 38000), (200, None), (240, 20000))):
        add(1 + i / 2, 46 + (i % 3) / 2, "France", speed, altitude)
    add(9.1, 42.2, "France", 300, 25000)                        # Corsica
    add(8.2, 46.8, "outside", 180, 22000)                       # Switzerland: slower and high enough, not France
    for i in range(6000):
        add(-50 + (i % 100) * 0.25, 36 + (i // 100) * 0.3, "ocean", 350 + i % 150)
    return made


def ago(hours):
    return (NOW - timedelta(hours=hours)).isoformat()


def quakes():
    made = []

    def add(lon, lat, magnitude, hours, made_for, title):
        made.append(row(lon, lat, title, made_for, **{"Magnitude": magnitude, "Depth (km)": 20.0, "Event time": ago(hours), "_observation": "shake", "_observation_id": f"fx{len(made)}"}))
    add(139.75, 35.55, 6.1, 30, "Japan", "10 km SW of Tokyo, Japan")
    add(135.5, 34.45, 5.2, 50, "Japan", "Osaka, Japan")
    add(144.5, 42.0, 7.1, 40, "at sea", "East of Hokkaido, Japan")
    add(141.0, 39.0, 4.7, 5, "Japan", "Iwate, Japan")
    add(158.6, 53.0, 7.2, 20, "outside", "Kamchatka, Russia")
    add(-97.0, 35.5, 3.1, 60, "outside", "Oklahoma")
    return made


AIRPORTS = [row(139.78, 35.55, "Haneda", "near"), row(135.44, 34.60, "Yao", "near"), row(140.39, 35.77, "Narita", "far"), row(141.13, 39.43, "Hanamaki", "far")]
DRAWN = [[18.0, 57.5], [20.5, 57.5], [20.5, 59.0], [18.5, 59.0]]
SHIPS = [row(19 + i / 10, 58 + (i % 4) / 10, f"SHIP {i}", "drawn", MMSI=str(230000000 + i), **{"Ship type": kind, "Speed (kn)": 10 + i})
         for i, kind in enumerate(["Cargo"] * 4 + ["Tanker"] * 3 + ["Passenger"] * 2)] + [
    row(22.0, 59.5, "SHIP OUT", "outside", MMSI="230000099", **{"Ship type": "Cargo", "Speed (kn)": 12}),
    row(18.1, 58.9, "SHIP CORNER", "outside", MMSI="230000098", **{"Ship type": "Tanker", "Speed (kn)": 9})]  # in the shape's box, outside its slanted side
FIRES = [row(-120.5 + i / 20, 37 + i / 20, "Satellite fire detection", "California", **{"Detected": f"{NOW - timedelta(hours=1 + i):%Y-%m-%d %H:%M} UTC", "Fire radiative power (MW)": 10.0 + i})
         for i in range(8)] + [
    row(-119.5 + i / 20, 36 + i / 20, "Satellite fire detection", "California", **{"Detected": f"{NOW - timedelta(hours=13 + i):%Y-%m-%d %H:%M} UTC", "Fire radiative power (MW)": 5.0})
    for i in range(11)] + [row(-117, 39, "Satellite fire detection", "outside", **{"Detected": f"{NOW - timedelta(hours=2):%Y-%m-%d %H:%M} UTC", "Fire radiative power (MW)": 99.0})]
ROWS = {"flights": planes(), "earthquakes": quakes(), "airports": AIRPORTS, "baltic-ais": SHIPS, "active-fires": FIRES}


# Other live sources of the same things. They do not answer here, or real earthquakes would mix with the made ones.
ELSEWHERE = {"emsc-quakes", "japan-quakes", "nz-quakes"}


def ours(layer):
    """Whether this world answers for a layer, or for a whole subject such as all-aircraft."""
    return layer in ROWS or layer in ELSEWHERE or any(part in ROWS for part in lookup.DATASETS.get(layer, ()))


def titles(layer, made_for):
    return [one["properties"]["title"] for one in ROWS[layer] if one[HIDDEN] == made_for]


def near_dallas(radius):
    """Every distinct aircraft within `radius` km, fastest first, worked out by hand."""
    once = {}
    for one in ROWS["flights"]:
        if one[HIDDEN] != "copy" and km((one["lon"], one["lat"]), DALLAS) <= radius:
            once[one["properties"]["ICAO address"]] = one
    return sorted(once.values(), key=lambda one: -(one["properties"]["Ground speed (kt)"] if one["properties"]["Ground speed (kt)"] is not None else -1))


class FixedGlobe:
    """Answers a page's layer reads and searches from the rows above. `down` holds layers that fail; `slow` adds a wait."""

    def __init__(self, page):
        self.page, self.down, self.slow, self.seen = page, set(), {}, []
        self.results, self.pool = ResultSets(), ThreadPoolExecutor(1)
        self.patterns = [("**/api/v1/capabilities/query_layer", self._capability), ("**/api/v1/layers/*/query", self._query), ("**/api/v1/layers/*/features*", self._features)]

    def __enter__(self):
        for pattern, handler in self.patterns:
            self.page.route(pattern, handler)
        return self

    def __exit__(self, *_):
        for pattern, handler in self.patterns:
            self.page.unroute(pattern, handler)
        self.pool.shutdown()

    def snapshot(self, layer):
        if layer in self.down or layer in ELSEWHERE:
            raise FeedError(f"{layer} did not answer.")
        rows = [Feature(geometry={"type": "Point", "coordinates": [one["lon"], one["lat"]]}, properties=one["properties"]) for one in ROWS.get(layer, [])]
        return LayerSnapshot(features=rows, fetched_at=datetime.now(UTC), note="A fixed world for testing.")

    def _reply(self, route, work):
        try:
            route.fulfill(status=200, content_type="application/json", body=to_json(work()))
        except FeedError as error:
            route.fulfill(status=502, json={"detail": str(error)})
        except ValueError as error:
            route.fulfill(status=422, json={"detail": str(error)})
        except Exception as error:  # noqa: BLE001 - an unanswered request would leave the page waiting for ever
            route.fulfill(status=500, json={"detail": f"The fixed world broke: {error!r}"})

    def _layer(self, route):
        layer = re.search(r"/layers/([^/]+)/", route.request.url)[1]
        if layer in self.slow:
            self.page.wait_for_timeout(self.slow[layer])
        return layer

    def _query(self, route):
        body = route.request.post_data_json
        layer = self._layer(route)
        if not ours(layer):
            route.fallback()  # not part of this world: the app answers
            return
        self.seen.append((layer, body))

        async def read(part, lat, lon):
            return self.snapshot(part)

        async def answer():
            client = FeedClient()  # only used for an outline the app does not carry
            try:
                return await workspace.answer(client, layer, DataQuery(**body), read=read, info=_info, results=self.results)
            finally:
                await client.http.aclose()
        self._reply(route, lambda: self.pool.submit(asyncio.run, answer()).result())

    def _capability(self, route):
        """The page's own searches go through the app's registry, so this does too, over the rows above."""
        body = route.request.post_data_json
        layer = body.get("layer")
        if not ours(layer):
            route.fallback()
            return
        if layer in self.slow:
            self.page.wait_for_timeout(self.slow[layer])
        self.seen.append((layer, body))

        async def read(part, lat, lon, day=None):
            return self.snapshot(part)

        async def find_place(text):
            return []

        async def answer():
            client = FeedClient()
            try:
                return await REGISTRY.call("query_layer", body, Context(client, read, _info, self.results, find_place), "app")
            except CapabilityError as error:
                raise (FeedError if CODES.get(error.code, 400) >= 500 else ValueError)(str(error)) from error
            finally:
                await client.http.aclose()
        self._reply(route, lambda: self.pool.submit(asyncio.run, answer()).result())

    def _features(self, route):
        layer = self._layer(route)
        if not ours(layer) and not any(layer in parts and ours(name) for name, parts in lookup.DATASETS.items()):
            route.fallback()
            return
        self.seen.append((layer, "whole layer"))
        self._reply(route, lambda: self.snapshot(layer))


# Watches every frame for rows on the globe beyond the ones asked for.
WATCH = """() => {
  const { layers } = window.earth;
  window.peak = {};
  clearInterval(window.peakTimer);
  window.peakTimer = setInterval(() => {
    for (const st of layers.active()) if (st.layer.mode === "data") window.peak[st.layer.id] = Math.max(window.peak[st.layer.id] ?? 0, st.features?.length ?? 0);
  }, 8);
}"""
STATE = """() => {
  const { layers, earth, air, info, assistant } = window.earth, camera = earth.viewer.camera.positionCartographic;
  const drawings = assistant.canvas.list().map(({ id }) => assistant.canvas.get(id)), markers = drawings.flatMap((drawing) => drawing.markers);
  return { peak: window.peak, on: Object.fromEntries(layers.active().filter((st) => st.layer.mode === "data").map((st) => [st.layer.id, (st.features ?? []).map((row) => row.properties.title)])),
    camera: [camera.longitude * 57.29578, camera.latitude * 57.29578, camera.height / 1000].map((value) => +value.toFixed(3)),
    marks: drawings.map((drawing) => drawing.title), marked: markers.map((mark) => mark.item?.title ?? null), spots: markers.map((mark) => [mark.lon, mark.lat]),
    opacity: layers.state("world-radar")?.selected ? layers.opacityOf("world-radar") : null,
    following: air.following?.key ?? null, lit: layers.spotlight?.label ?? null, card: info.current?.feature?.properties?.title ?? null,
    sea: document.querySelector('[data-control="globe.seafloor"]')?.checked ?? null, fps: document.querySelector('[data-control="globe.frame-rate"]')?.checked ?? null,
    names: earth.placeNames, rate: window.earth.clock.rate };
}"""
