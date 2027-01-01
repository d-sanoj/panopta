"""End-to-end checks against a running server (default http://localhost:4173).

    uv run --with playwright==1.58.0 python scripts/smoke.py [--base URL] [--only NAME ...]

Runs headless Chromium with GPU flags, drives the globe through `window.earth`, prints one line per check
and exits non-zero if any fails. Screenshots go to scripts/out/. Add a check for every feature you build.
The checks of what a connected MCP client can do make its tool calls themselves, so no AI is needed or contacted.
"""

import argparse
import base64
import contextlib
import glob
import json
import time
import os
import re
import subprocess
import sys
import traceback
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

from playwright.sync_api import TimeoutError as PlaywrightTimeout
from playwright.sync_api import sync_playwright

OUT = Path(__file__).parent / "out"
# macOS draws WebGL on the GPU through Metal; a Linux CI runner has no GPU, so SwiftShader renders in software
# (SMOKE_GPU=software tries that on a Mac). There the drawings' 2D canvases are drawn by the processor too: through
# SwiftShader each of them would wait behind the globe's own frames, seconds at a time. Every desktop Chrome keeps
# another site's frames in a process of their own; the headless shell is told to.
SOFTWARE_GL = not (sys.platform == "darwin" and os.environ.get("SMOKE_GPU") != "software")
ARGS = (["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"]
        if not SOFTWARE_GL else ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--disable-accelerated-2d-canvas", "--site-per-process"])


# Software rendering starts the globe several times slower: every wait stretches by this factor there
# (SMOKE_TIMEOUT_SCALE overrides), so the same checks pass on a CI runner without loosening them on a Mac.
# There, a check that ran out of time on a page that cannot even give a picture any more says that the computer was too
# slow, not that the app is wrong. It is then a warning. More than SLOW_AT_MOST of them in one part fail all the same: a
# page that never draws is the app's fault.
SLOW_AT_MOST = 2
TIMEOUT_SCALE = float(os.environ.get("SMOKE_TIMEOUT_SCALE") or (3 if SOFTWARE_GL else 1))


def stretch_timeouts(scale):
    """Multiply the timeout of every Playwright wait, navigation, click and picture by `scale`."""
    if scale == 1:
        return
    from playwright.sync_api import Locator, Page

    def scaled(method, default):
        def wrapper(*args, **kwargs):
            kwargs["timeout"] = (kwargs.get("timeout") or default) * scale
            return method(*args, **kwargs)
        return wrapper

    for cls, name in ((Page, "goto"), (Page, "reload"), (Page, "wait_for_function"), (Page, "wait_for_selector"),
                      (Page, "wait_for_load_state"), (Page, "wait_for_url"), (Page, "screenshot"),
                      (Page, "click"), (Locator, "wait_for"), (Locator, "click"), (Locator, "screenshot")):
        setattr(cls, name, scaled(getattr(cls, name), 30000))


def chromium():
    # A Chromium that Playwright did not download (a Linux box that cannot reach its download host) is named here.
    if os.environ.get("SMOKE_CHROMIUM"):
        return os.environ["SMOKE_CHROMIUM"]
    found = glob.glob(os.path.expanduser("~/Library/Caches/ms-playwright/chromium-*/chrome-*/*.app/Contents/MacOS/*"))
    return found[0] if found else None


def api(base, path, body=None):
    request = urllib.request.Request(base + path, data=json.dumps(body).encode() if body else None,
                                     headers={"content-type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.status, json.loads(response.read() or b"null")
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read() or b"null")


def center(page):
    return page.evaluate("() => { const c = window.earth.earth.center(); return [c.lat, c.lon]; }")


def near(point, lat, lon, km):
    import math
    dlat, dlon = math.radians(point[0] - lat), math.radians(point[1] - lon)
    h = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat)) * math.cos(math.radians(point[0])) * math.sin(dlon / 2) ** 2
    return 12742 * math.asin(min(1, math.sqrt(h))) <= km


CHECKS = []


DOCK = {"Directions": "navigate", "Globe & 3D": "globe", "Imagery time machine": "imagery"}


def open_panel(page, name):
    """Open a panel the way a person does: from the dock, or from its Tools menu."""
    if name in DOCK:
        page.locator(f'.workspace-dock [data-tab="{DOCK[name]}"]').click()
    else:
        page.locator('.workspace-dock [data-tab="tools"]').click()
        page.get_by_role("menuitem", name=name, exact=True).click()


def find_layer(page, name):
    """A layer's own row in the sidebar's search results."""
    page.get_by_label("Search layers and topics").fill(name)
    row = page.locator(".side-a-body > div > .side-a-members > li").filter(has=page.get_by_role("checkbox", name=name, exact=True))
    row.wait_for()
    return row


def open_tool(page, name):
    """Open a simulation or player that lives in the sidebar, and return its panel."""
    page.get_by_label("Search layers and topics").fill(name)
    row = page.locator('[data-topic^="tool-"]').filter(has_text=name)
    row.locator(".side-a-topic-main").click()
    return row.locator(".side-a-panel")


def check(fn):
    CHECKS.append(fn)
    return fn


@check
def keyless_earth_space_layers(base, page, ctx):
    status, catalog = api(base, "/api/v1/layers")
    assert status == 200
    layers = {layer["id"]: layer for layer in catalog}
    for key in ("meteor-archive", "close-approaches", "goes-lightning", "landslides", "sea-ice", "forest-cover-loss"):
        assert layers[key]["access"] == "Keyless" and layers[key]["mode"] != "reference"
    archive = "**/api/v1/layers/meteor-archive/features*"
    watch = "**/api/v1/space/watch/scout"
    fetched = []
    def meteor(route):
        fetched.append(route.request.url)
        selected = "day=" in route.request.url
        route.fulfill(json={"fetched_at": "2026-12-13T12:00:00Z",
            "note": "One observed track.", "features": [{"type": "Feature",
                "geometry": {"type": "LineString", "coordinates": [[-97.2, 32.7, 95000], [-97.1, 32.71, 80000]]},
                "properties": {"title": "Selected meteor date" if selected else "Recent meteor"}}]})
    page.route(archive, meteor)
    page.route(watch, lambda route: route.fulfill(json={"title": "NASA Scout", "url": "https://cneos.jpl.nasa.gov/scout/",
        "note": "New observations pending confirmation.", "rows": [{"name": "Test candidate",
            "detail": "12 observations · NEO score 90", "url": "https://cneos.jpl.nasa.gov/scout/"}]}))
    try:
        page.goto(base + "/?buildings=0&c=32.7,-97.2,450,0,0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        assert not fetched
        row = find_layer(page, "Meteor tracks · recent archive")
        row.get_by_role("checkbox").check()
        page.wait_for_function("window.earth.layers.state('meteor-archive')?.features?.[0]?.properties.title === 'Recent meteor'")
        row.get_by_role("button", name="Settings for Meteor tracks · recent archive", exact=True).click()
        date_input = page.get_by_label("Archive date (UTC)")
        date_input.fill("2026-12-12")
        page.wait_for_function("window.earth.layers.state('meteor-archive')?.features?.[0]?.properties.title === 'Selected meteor date'")
        assert any("day=2026-12-12" in url for url in fetched)
        open_tool(page, "Near-Earth watchlists")
        page.get_by_text("Test candidate", exact=True).wait_for()
        page.screenshot(path=str(OUT / "keyless-earth-space.jpg"), type="jpeg", quality=85)
    finally:
        page.unroute(archive)
        page.unroute(watch)
    return "keyless layers are opt-in, meteor dates fetch the selected day, and the near-Earth watchlist expands"



def serve_features(page, layer, features, note="Test features."):
    """Answer one layer's feature requests with fixed features, so the check never waits on a public server."""
    pattern = f"**/api/v1/layers/{layer}/features*"
    page.route(pattern, lambda route: route.fulfill(json={"fetched_at": "2026-12-21T06:00:00Z", "note": note, "features": features}))
    return pattern


def primitive_instances(page):
    return page.evaluate("""() => { const prims = window.earth.earth.viewer.scene.primitives; let n = 0;
        for (let i = 0; i < prims.length; i++) n += prims.get(i)._instanceIds?.length ?? 0; return n; }""")


@check
def runways_and_raised_rail_track(base, page, ctx):
    line = lambda coordinates, **props: {"type": "Feature", "geometry": {"type": "LineString", "coordinates": coordinates},
                                         "properties": {"title": "Test", **props}}
    runway = line([[-0.4850, 51.4775], [-0.4333, 51.4777]], _draw="runway", _width=50, _surface="asphalt", _ends="09L|27R")
    grass = line([[-0.4700, 51.4700], [-0.4640, 51.4700]], _draw="runway", _width=30, _surface="grass", _ends="09|27")
    tracks = [line([[-0.2160, 51.5230 + d], [-0.2060, 51.5236 + d]], _draw="rail", _kind="rail", _gauge=1.435) for d in (0, 0.00004)]
    patterns = [serve_features(page, "runways", [runway, grass]), serve_features(page, "osm-railways", tracks)]
    try:
        page.goto(base + "/?buildings=0&c=51.4776,-0.4592,4,0,0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=60000)
        page.evaluate("""() => { window.earth.layers.setLayer('runways', true);
            window.earth.earth.flyTo({ lon: -0.4380, lat: 51.4776, range: 700, pitch: -40, heading: 270, duration: 0 }); }""")
        page.wait_for_function("window.earth.layers.state('runways')?.renderer && window.earth.layers.state('runways').count === 2")
        page.wait_for_timeout(2500)
        page.screenshot(path=str(OUT / "runway-markings.jpg"), type="jpeg", quality=85)
        page.evaluate("""async () => {
            const { layers, earth } = window.earth;
            layers.setLayer('runways', false);
            await earth.flyTo({ lon: -0.211, lat: 51.5233, range: 80000, pitch: -90, duration: 0 });
            layers.setLayer('osm-railways', true);
            if (layers.state('osm-railways').status !== 'zoom') throw Error('Expected zoom gate');
            window.earth.earth.flyTo({ lon: -0.2110, lat: 51.5233, range: 30, pitch: -25, heading: 110, duration: 0 }); }""")
        page.wait_for_function("window.earth.layers.state('osm-railways')?.renderer && window.earth.layers.state('osm-railways').count === 2")
        # Two tracks share three batches (beds, rails, sleepers), with feature-level picking.
        page.wait_for_function("""() => {
            const prims = window.earth.earth.viewer.scene.primitives;
            const counts = [];
            for (let i = 0; i < prims.length; i++) {
                const p = prims.get(i);
                if (p.ready && p._instanceIds?.[0]?.layerId === 'osm-railways') counts.push(p._instanceIds.length);
            }
            return counts.sort().join(',') === '2,2,4';
        }""", timeout=30000)
        page.wait_for_timeout(2000)
        page.screenshot(path=str(OUT / "raised-rail-track.jpg"), type="jpeg", quality=85)
        # Above the 3D range keep just one ground stroke per track, with no casing pass.
        page.evaluate("""() => window.earth.earth.flyTo({ lon: -0.211, lat: 51.5233,
            range: 4200, pitch: -90, duration: 0 })""")
        page.wait_for_function("""() => {
            const { scene } = window.earth.earth;
            const tracks = collection => Array.from({length: collection.length}, (_, i) => collection.get(i))
                .filter(p => (p._instanceIds ?? p._primitive?._instanceIds)?.[0]?.layerId === 'osm-railways');
            const ground = tracks(scene.groundPrimitives);
            return !tracks(scene.primitives).length && ground.length === 1 && ground[0].ready;
        }""")
        page.screenshot(path=str(OUT / "rail-overview.jpg"), type="jpeg", quality=85)
        page.evaluate("window.earth.layers.setLayer('osm-railways', false)")
    finally:
        for pattern in patterns:
            page.unroute(pattern)
    return "runways draw as marked strips, and rail close up is a raised bed with sleepers and rails"


@check
def bus_routes_airspace_and_map_overlays(base, page, ctx):
    route = {"type": "Feature", "geometry": {"type": "MultiLineString", "coordinates": [[[-97.76, 30.26], [-97.74, 30.27], [-97.72, 30.28]]]},
             "properties": {"title": "Route 1", "_draw": "bus", "_tint": "#0055aa", "_ref": "1"}}
    stop = {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-97.74, 30.27]},
            "properties": {"title": "Main St", "_draw": "stop", "_tint": "#0055aa"}}
    ring = [[-97.8, 30.15], [-97.6, 30.15], [-97.6, 30.30], [-97.8, 30.30], [-97.8, 30.15]]
    space = {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [ring]},
             "properties": {"title": "Austin class C", "_draw": "airspace", "_class": "C", "_tint": "#d36bff",
                            "_floor": 0, "_floor_agl": True, "_ceiling": 1463}}
    patterns = [serve_features(page, "bus-routes", [route, stop]), serve_features(page, "us-airspace", [space])]
    try:
        status, catalog = api(base, "/api/v1/layers")
        layers = {layer["id"]: layer for layer in catalog}
        for key in ("railway-map", "hiking-routes", "cycling-map", "topo-map", "shipping-density", "official-boundaries", "pipelines"):
            assert layers[key]["access"] == "Keyless", key
        assert layers["osm-railways"]["follow"] and layers["submarine-cables"].get("follow") is None
        page.goto(base + "/?buildings=0&c=30.24,-97.70,60,0,0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=60000)
        page.evaluate("""() => { window.earth.layers.setLayer('bus-routes', true); window.earth.layers.setLayer('us-airspace', true);
            window.earth.earth.flyTo({ lon: -97.70, lat: 30.05, range: 45000, pitch: -30, heading: 0, duration: 0 }); }""")
        page.wait_for_function("['bus-routes', 'us-airspace'].every(id => window.earth.layers.state(id)?.renderer)")
        # The shipping map is built by the data refresh; once built its tiles are pictures, before that a clear 503.
        tile = page.request.get(base + "/api/v1/tiles/shipping/2/2/1.png")
        assert tile.status in (200, 503), tile.status
        if tile.status == 200:
            assert tile.headers["content-type"] == "image/png"
        page.wait_for_timeout(2500)
        page.screenshot(path=str(OUT / "bus-routes-and-airspace.jpg"), type="jpeg", quality=85)
        page.evaluate("() => { window.earth.layers.setLayer('bus-routes', false); window.earth.layers.setLayer('us-airspace', false); }")
    finally:
        for pattern in patterns:
            page.unroute(pattern)
    return "bus routes with stops and 3D airspace draw; railway, trail and shipping maps are keyless overlays"

@check
def ungrouped_satellite_layer(base, page, ctx):
    status, catalog = api(base, "/api/v1/layers")
    assert status == 200
    assert next(layer["name"] for layer in catalog if layer["id"] == "sat-active") == "Other working satellites"
    feed = "**/api/v1/layers/sat-active/features"
    page.route(feed, lambda route: route.fulfill(json={"type": "FeatureCollection",
        "fetched_at": "2026-12-13T12:00:00Z", "features": [{
            "type": "Feature", "geometry": {"type": "Point", "coordinates": [4.35, 50.85]},
            "properties": {"title": "Test ungrouped satellite", "Altitude (km)": 420, "NORAD ID": 12345},
        }]}))
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        row = find_layer(page, "Other working satellites")
        assert not page.get_by_text("Satellites · All active", exact=True).count()
        row.get_by_role("checkbox").check()
        page.wait_for_function("window.earth.layers.state('sat-active')?.count === 1")
        page.screenshot(path=str(OUT / "ungrouped-satellites.jpg"), type="jpeg", quality=85)
    finally:
        page.unroute(feed)
    return "Other working satellites keeps the saved layer ID and appears in the sidebar"


@check
def keyless_live_observations(base, page, ctx):
    inventory = "**/api/v1/layers/belgian-rail/features*"
    departures = "**/api/v1/observations/rail/008813003"
    requests = []

    def watch(request):
        path = urllib.parse.urlsplit(request.url).path
        if path.startswith("/api/v1/observations/") or path.endswith("/fleet/catalog.json"):
            requests.append(path)

    page.on("request", watch)
    page.route(inventory, lambda route: route.fulfill(json={"features": [{
        "type": "Feature", "geometry": {"type": "Point", "coordinates": [4.357, 50.846]},
        "properties": {"title": "Brussels-Central", "_observation": "rail", "_observation_id": "008813003"},
    }]}))
    page.route(departures, lambda route: route.fulfill(json={"note": "Next published departures.",
        "columns": ["Destination", "Scheduled", "Platform", "Status"],
        "rows": [["Gent-Sint-Pieters", "18:40 UTC", "4", "On time"]]}))
    try:
        page.goto(base + "/?buildings=0&c=50.846,4.357,40,0,0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached")
        assert requests == []
        find_layer(page, "Belgian rail departures").get_by_role("checkbox").check()
        page.wait_for_function("window.earth.layers.state('belgian-rail')?.features?.length")
        page.evaluate("""() => {
            const st = window.earth.layers.state('belgian-rail');
            window.earth.select({ kind: 'feature', layer: st.layer, feature: st.features[0] });
        }""")
        summary = page.get_by_text("Live departures", exact=True)
        summary.wait_for()
        assert requests == []
        summary.click()
        page.get_by_role("cell", name="Gent-Sint-Pieters").wait_for()
        assert requests == ["/api/v1/observations/rail/008813003"]
        page.screenshot(path=str(OUT / "keyless-live-observations.jpg"), type="jpeg", quality=85)
    finally:
        page.remove_listener("request", watch)
        page.unroute(inventory)
        page.unroute(departures)
    return "the opening map skips fleet and detail requests; the departure table loads on expansion"


@check
def places_api(base, page, ctx):
    status, data = api(base, "/api/v1/places?q=DFW")
    assert status == 200 and data and near((data[0]["geometry"]["coordinates"][1], data[0]["geometry"]["coordinates"][0]), 32.9, -97.04, 10), data
    status, data = api(base, "/api/v1/places?q=Hogwarts%20xyzzy%20nowhere")
    assert status in (404, 502) and isinstance(data, dict) and data.get("detail"), (status, data)
    return "DFW found; nonsense gives a JSON message"


@check
def data_refresh_status(base, page, ctx):
    """Every refreshable snapshot is listed with the copy the app reads, and refreshed ones are used."""
    status, data = api(base, "/api/v1/data/refresh")
    assert status == 200 and isinstance(data, dict), (status, data)
    names = {row["name"] for row in data["datasets"]}
    assert {"cities", "airports", "named-landmarks", "designed-landmarks", "datacenters", "dams", "world-cameras",
            "transit", "library-health"} <= names, names
    refreshed = [item["name"] for row in data["datasets"] for item in row["files"] if item["copy"] == "refreshed"]
    failed = [f"{row['name']}: {row['message']}" for row in data["datasets"] if row["ok"] is False]
    if any(name == "places/airports.json" for name in refreshed):
        status, found = api(base, "/api/v1/places?q=DFW")
        assert status == 200 and found, (status, found)
    return f"{len(names)} datasets; refreshed: {len(refreshed)} files; failed: {'; '.join(failed) or 'none'}"


@check
def landmark_search(base, page, ctx):
    expected = {
        "Apple Park": (37.3348, -122.009), "Googleplex": (37.4221, -122.0844),
        "Taj Mahal": (27.1750, 78.0419), "Golden Gate Bridge": (37.8197, -122.4786),
        "Burj Khalifa": (25.1972, 55.2742), "Wembley Stadium": (51.5556, -0.2794),
        "Charminar": (17.3616, 78.4747), "DFW": (32.8968, -97.0380), "JFK": (40.6394, -73.7793),
        "Taj Mah": (27.1750, 78.0419), "taj mahál": (27.1750, 78.0419), "Cupertino Doughnut": (37.3348, -122.009),
        "849VCWC8+R9": (37.42206, -122.08406), "CWC8+R9 Mountain View, CA": (37.42206, -122.08406),
        "31U DQ 48251 11932": (48.8582, 2.2945), "31N 448252 5411933": (48.8582, 2.2945),
    }
    for query, (lat, lon) in expected.items():
        status, data = api(base, "/api/v1/places?" + urllib.parse.urlencode({"q": query}))
        assert status == 200 and data, (query, status, data)
        x, y = data[0]["geometry"]["coordinates"]
        assert near((y, x), lat, lon, 0.2), (query, data[0])

    status, data = api(base, "/api/v1/places?q=Springfield&near=39.7817,-89.6501")
    assert status == 200 and data and near(data[0]["geometry"]["coordinates"][::-1], 39.7817, -89.6501, 3), data
    status, data = api(base, "/api/v1/places?q=CWC8%2BR9")
    assert status == 422 and "short plus code" in data["detail"], (status, data)

    page.goto(base)
    page.wait_for_function("() => window.earth?.control", timeout=90000)
    page.locator("#search-input").fill("Apple Park")
    # A fast click, before the places arrive, must not land on a note.
    page.locator("#search-results button").filter(has_text="Apple Park").first.click(timeout=10000)
    page.wait_for_function("""() => { const c = window.earth.earth.center();
      return Math.abs(c.lat - 37.3348) < .06 && Math.abs(c.lon + 122.009) < .06; }""", timeout=20000)
    page.evaluate("""() => window.earth.control.actions.fly_to_place({place: 'Charminar', view: 'street'})""")
    page.wait_for_function("""() => { const c = window.earth.earth.center();
      return Math.abs(c.lat - 17.3616) < .02 && Math.abs(c.lon - 78.4747) < .02; }""", timeout=15000)
    return "16 place and grid lookups, proximity ranking, search and flying to a place"


@check
def page_loads(base, page, ctx):
    page.goto(base + "/")
    page.wait_for_function("() => window.earth?.control", timeout=90000)
    page.wait_for_timeout(6000)  # the intro flight
    page.screenshot(path=str(OUT / "home.jpg"), type="jpeg", quality=60)
    return "globe and map controls ready"


@check
def day_night_shading_is_off_until_asked_for(base, page, ctx):
    state = "() => { const { earth } = window.earth; return [earth.lighting, earth.nightClose, earth.globe.enableLighting, earth.globe.dynamicAtmosphereLighting]; }"
    page.goto(base + "/", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("() => window.earth?.control")
    # Street maps are never shaded; the satellite view from orbit is where day and night show.
    page.evaluate("() => window.earth.ui.setBasemap('esri', false)")
    page.wait_for_function("() => !window.earth.earth.streetView && window.earth.earth.globe.tilesLoaded", timeout=45000)
    assert page.evaluate(state) == [False, False, False, False], page.evaluate(state)
    page.screenshot(path=str(OUT / "shading-off.jpg"), type="jpeg", quality=80)
    # Each way of asking for night turns the shading on, since none of them shows without it.
    for asked in ("{ sunlight: true }", "{ night_close: true }", "{ hour_offset: 6 }"):
        page.evaluate(f"() => window.earth.control.actions.set_lighting({asked})")
        assert page.evaluate(state)[2:] == [True, True], asked
        if asked == "{ hour_offset: 6 }":
            page.wait_for_timeout(800)
            page.screenshot(path=str(OUT / "shading-on.jpg"), type="jpeg", quality=80)
        page.evaluate("() => window.earth.control.actions.set_lighting({ sunlight: false, night_close: false })")
        assert page.evaluate(state) == [False, False, False, False], asked
    page.evaluate("() => window.earth.control.actions.set_lighting({ sunlight: false, hour_offset: 0 })")
    # The switch is remembered for the next visit.
    page.evaluate("() => localStorage.setItem('panopta.earth.prefs', JSON.stringify({ ...JSON.parse(localStorage.getItem('panopta.earth.prefs') ?? '{}'), lighting: true }))")
    try:
        page.reload(wait_until="domcontentloaded")
        page.wait_for_function("() => window.earth?.control")
        assert page.evaluate("() => window.earth.earth.lighting")
    finally:
        page.evaluate("() => { const p = JSON.parse(localStorage.getItem('panopta.earth.prefs') ?? '{}'); delete p.lighting; localStorage.setItem('panopta.earth.prefs', JSON.stringify(p)); window.earth.earth.setLighting(false); window.earth.ui.setBasemap('osm', false); }")
    return "the globe opens evenly lit; the switch, close-up night and moving the sun each turn the shading on, and the choice is remembered"


def tell(page, *calls):
    """Carry out these tool calls the way the page does for a connected app. Returns what each one came back with; one
    that could not do its work has "failed". "$1" stands for the id of the first result or drawing made here."""
    return page.evaluate("""async (calls) => {
      const { connect } = window.earth, out = [], made = [];
      for (const [tool, given] of calls) {
        const args = JSON.parse(JSON.stringify(given).replace(/\\$(\\d)/g, (_, at) => made[at - 1]));
        const { calls: [done] } = await connect.carryOut({ calls: [{ tool, arguments: args }] });
        const result = done.ok ? done.result : { failed: done.error };
        if (result.result ?? result.drawing) made.push(result.result ?? result.drawing);
        out.push(result);
      }
      return out;
    }""", [list(call) for call in calls])


# A visual a connected app might write: a dot for every row, in the color given, that says which rows it had.
DOTS = """const rows = await map.rows("%s");
map.frame(({ ctx, project }) => {
  for (const row of rows) { const at = project(row.lon, row.lat); if (!at.front) continue;
    ctx.beginPath(); ctx.arc(at.x, at.y, 7, 0, 7); ctx.fillStyle = "%s"; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = "#000"; ctx.stroke(); }
});
return rows.map((row) => row.title);"""


def dots(result, title, color="orange", **more):
    """The call that draws a result with DOTS."""
    return "run_code", {"title": title, "code": DOTS % (result, color), "legend": [{"meaning": title, "color": color, "result": result}], **more}


# Between two slow frames a flying camera stands still too, so on a slow computer it has to rest for longer.
STILL = """() => { const c = window.earth.earth.viewer.camera.positionWC, now = [c.x, c.y, c.z].map(Math.round).join(), t = performance.now();
  if (window.stillAt !== now) { window.stillAt = now; window.stillSince = t; return false; } return t - window.stillSince > REST; }""".replace("REST", str(500 * TIMEOUT_SCALE))


class Keyless:
    """The map as it is without a Cesium ion key, whatever the .env of this computer holds: with one, Cesium's own terrain
    stands in for the keyless elevation tiles, the lidar levels and the relief of the street maps."""
    def __init__(self, page):
        self.page = page

    def _globe(self, route):
        answer = route.fetch()
        route.fulfill(response=answer, json={key: value for key, value in answer.json().items() if key != "cesium_ion_token"})

    def __enter__(self):
        self.page.route("**/api/v1/globe", self._globe)

    def __exit__(self, *_):
        self.page.unroute("**/api/v1/globe")


# With an outline the map frames the whole building, which may fill a block, and no longer the pin. Whether one comes
# depends on a live service, so a check about the pin answers for it: there is none.
OUTLINES = "**/api/v1/outline*"


def no_outline(route):
    route.fulfill(json={"geometry": None})


def still(page):
    """Wait until the camera has stopped."""
    page.wait_for_function(STILL, timeout=20000, polling=100)


@check
def camera_ring_and_outline(base, page, ctx):
    page.goto(base + "/?layers=caltrans-cameras&c=34.1155,-117.5266,12,0,0")
    page.wait_for_function("() => window.earth?.layers?.state('caltrans-cameras')?.status === 'ok'", timeout=90000)
    page.wait_for_timeout(2500)
    result = page.evaluate("""async () => {
      const E = window.earth, C = E.Cesium, v = E.earth.viewer, st = E.layers.state('caltrans-cameras');
      const f = st.features.find(f => /Baseline/.test(f.properties.title) && /I-15/.test(f.properties.title)) ?? st.features[0];
      const [x, y] = f.geometry.coordinates;
      v.camera.setView({ destination: C.Cartesian3.fromDegrees(x, y, 3000), orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 } });
      E.select({ kind: 'feature', layer: st.layer, feature: f, key: '' });
      await new Promise(r => setTimeout(r, 6000));
      const icon = E.layers.iconOf('caltrans-cameras', f)?.computeScreenSpacePosition(v.scene);
      const ring = E.ring.billboard.computeScreenSpacePosition(v.scene);
      return { gap: icon && ring ? Math.hypot(icon.x - ring.x, icon.y - ring.y) : null, wedge: !!E.viewshed.current?.wedge };
    }""")
    page.screenshot(path=str(OUT / "camera.jpg"), type="jpeg", quality=60)
    assert result["gap"] is not None and result["gap"] < 1 and result["wedge"], result
    return f"ring on icon ({result['gap']:.1f} px), coverage outline drawn"


@check
def selection_ring_stays_on_symbol(base, page, ctx):
    # Crater Lake lies 1,880 m up: a symbol drawn at sea level slides
    # away from its ring as soon as the view tilts. Each layer is drawn a different way.
    spots = {"global-volcanoes": (-122.107, 42.942, 1800), "airports": (-104.6738, 39.86, 1500), "caltrans-cameras": (-119.93, 38.8, 1500)}
    point = lambda lon, lat, title: {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]}, "properties": {"title": title}}
    feed = "**/api/v1/layers/*/features*"
    def answer(route, request):
        layer = urllib.parse.urlsplit(request.url).path.split("/")[-2]
        lon, lat, _ = spots.get(layer, (0, 0, 0))
        route.fulfill(json={"type": "FeatureCollection", "features": [point(lon, lat, "Here"), *(
            point(lon + 2 + (i % 60) * 0.5, lat - 8 + (i // 60) * 0.5, f"Far {i}") for i in range(1600 if layer == "airports" else 20))]})
    page.route(feed, answer)
    gaps = {}
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        for style in ("icon", "cluster"):
            for layer, (lon, lat, floor) in spots.items():
                page.evaluate("([id, style]) => { window.earth.layers.setStyle(id, style); window.earth.layers.setLayer(id, true); }", [layer, style])
                page.wait_for_function("id => window.earth.layers.state(id).features?.length", arg=layer, timeout=20000)
                page.evaluate("""id => { const E = window.earth, st = E.layers.state(id);
                  E.select({ kind: 'feature', layer: st.layer, feature: st.features[0], key: '' }); }""", layer)
                page.evaluate("([lon, lat]) => window.earth.earth.flyTo({ lon, lat, range: 14000, pitch: -40, heading: 0, duration: 0 })", [lon, lat])
                page.wait_for_timeout(1200)
                page.wait_for_function("window.earth.earth.globe.tilesLoaded", timeout=30000)
                page.wait_for_function("""id => window.earth.layers.iconOf(id, window.earth.layers.state(id).features[0])""", arg=layer, timeout=10000)
                page.wait_for_timeout(600)
                gap, height = page.evaluate("""id => { const E = window.earth, C = E.Cesium, s = E.earth.scene;
                  const icon = E.layers.iconOf(id, E.layers.state(id).features[0]), at = b => b.computeScreenSpacePosition(s);
                  const [a, b] = [at(icon), at(E.ring.billboard)];
                  return [Math.hypot(a.x - b.x, a.y - b.y), C.Cartographic.fromCartesian(icon._clampedPosition ?? icon.position).height]; }""", layer)
                gaps[f"{layer}/{style}"] = gap
                assert gap < 1 and height > floor, (layer, style, gap, height)
                if style == "cluster" and layer == "global-volcanoes":
                    page.screenshot(path=str(OUT / "ring-on-symbol.jpg"), type="jpeg", quality=85)
                page.evaluate("id => window.earth.layers.setLayer(id, false)", layer)
    finally:
        page.unroute(feed)
    return f"ring and symbol coincide on high ground in {len(gaps)} layer and style pairs, worst {max(gaps.values()):.2f} px"


@check
def camera_projection(base, page, ctx):
    page.goto(base + "/?layers=hong-kong-cameras&c=22.2828,114.1575,15,0,50")
    page.wait_for_function("() => window.earth?.layers?.state('hong-kong-cameras')?.status === 'ok'", timeout=45000)
    page.evaluate("""() => {
      const E = window.earth, state = E.layers.state('hong-kong-cameras');
      const feature = state.features.find(f => f.properties.title.includes('TDSIEC10001')) ?? state.features.find(f => f.properties.photo);
      E.select({kind: 'feature', layer: state.layer, feature, key: ''});
    }""")
    page.wait_for_function("() => window.earth.viewshed.projection?.plane && window.earth.viewshed.current.media.naturalWidth > 0",
                           timeout=45000)
    page.locator("#splash").wait_for(state="detached", timeout=20000)
    page.get_by_role("button", name="Coverage in 3D").click()
    page.wait_for_timeout(2600)
    page.screenshot(path=str(OUT / "camera-projection.jpg"), type="jpeg", quality=80)
    page.get_by_label("Project feed in 3D").uncheck()
    page.wait_for_function("() => !window.earth.viewshed.projection")
    assert page.evaluate("() => Boolean(window.earth.viewshed.current.wedge)")
    page.get_by_label("Project feed in 3D").check()
    page.wait_for_function("() => Boolean(window.earth.viewshed.projection)")
    page.get_by_role("button", name="Close", exact=True).click()
    assert len(page.context.pages) == 1 and page.evaluate("() => !window.earth.viewshed.projection")
    return "same-origin snapshot on the 3D plane, independent toggle, selection cleanup"


@check
def camera_video_projection(base, page, ctx):
    page.goto(base + "/?layers=delaware-cameras&c=39.161,-75.517,12,0,40")
    page.wait_for_function("() => window.earth?.layers?.state('delaware-cameras')?.status === 'ok'", timeout=45000)
    if not page.evaluate("() => window.earth.layers.state('delaware-cameras').features.some((f) => f.properties['Live HLS'])"):
        return "SKIP (DelDOT lists no live cameras right now)"
    page.evaluate("""() => {
      const E = window.earth, state = E.layers.state('delaware-cameras');
      const feature = state.features.find(f => f.properties['Live HLS']?.includes('KCAM001.stream'))
        ?? state.features.find(f => f.properties['Live HLS']);
      E.select({kind: 'feature', layer: state.layer, feature, key: ''});
    }""")
    page.wait_for_function("""() => {
      const view = window.earth.viewshed;
      return view.projection?.plane.material.image.getValue() === view.current?.media
        && view.current.media instanceof HTMLVideoElement && view.current.media.currentTime > .5;
    }""", timeout=50000)
    return "live HLS advances and the selected camera plane uses the same video element"


@check
def shared_annotation_board(base, page, ctx):
    board = {"annotations": [{"id": 3, "lat": 22.2828, "lon": 114.1575, "label": "Browser smoke pin",
                              "note": "Annotation from the board", "author": "smoke", "color": "#72ebe2",
                              "created": "2026-01-01T00:00:00Z", "fly": False, "zoom": 14}], "cleared": 0}
    page.route("**/api/v1/annotations", lambda route: route.fulfill(json=board))
    # This check drives the polling path: the mocked board changes without a server event.
    page.route("**/api/v1/annotations/stream", lambda route: route.abort())
    try:
        page.goto(base + "/?c=22.2828,114.1575,15,0,30")
        page.wait_for_function("() => window.earth?.annotations?.data.entities.getById('3')")
        page.evaluate("() => window.earth.select(window.earth.annotations.data.entities.getById('3').pick)")
        page.get_by_role("heading", name="Browser smoke pin").wait_for()
        page.locator("#splash").wait_for(state="detached", timeout=20000)
        page.screenshot(path=str(OUT / "shared-annotation.jpg"), type="jpeg", quality=80)
        board["annotations"] = []
        board["cleared"] = 4
        page.wait_for_function("() => !window.earth.annotations.data.entities.getById('3')", timeout=9000)
        page.get_by_role("heading", name="Browser smoke pin").wait_for(state="detached")
    finally:
        page.unroute("**/api/v1/annotations")
        page.unroute("**/api/v1/annotations/stream")
    return "pin renders and opens its details, a clear removes it from the globe and inspector"


@check
def map_library(base, page, ctx):
    status, data = api(base, "/api/v1/library")
    assert status == 200 and len(data["entries"]) == 90
    status, catalog = api(base, "/api/v1/layers")
    library = {layer["id"]: layer for layer in catalog if layer["library_family"]}
    assert status == 200 and library["library-lithuania-cameras"]["mode"] == "reference"
    assert library["library-japan-photos"]["mode"] == "tiles"
    assert library["library-superfund-sites"]["mode"] == "data"

    page.goto(base + "/?c=35.68,139.76,10,0,0")
    page.locator("#splash").wait_for(state="detached", timeout=25000)
    open_panel(page, "Data Library")
    page.get_by_role("searchbox", name="Search the data library").fill("Japan aerial")
    with page.expect_response(lambda response: "cyberjapandata.gsi.go.jp/xyz/seamlessphoto" in response.url
                              and response.ok, timeout=30000):
        page.get_by_label("Japan aerial photos", exact=True).check()
    assert page.evaluate("() => window.earth.layers.state('library-japan-photos').imagery.ready")
    page.locator('summary[aria-label="About Japan aerial photos"]').click()
    page.screenshot(path=str(OUT / "map-library.jpg"), type="jpeg", quality=80)
    page.get_by_label("Japan aerial photos", exact=True).uncheck()
    assert page.evaluate("() => !window.earth.layers.state('library-japan-photos').imagery")
    return "90 entries, acknowledgement gates, and live GSI tiles in Cesium"


@check
def library_formats(base, page, ctx):
    status, data = api(base, "/api/v1/library")
    assert status == 200 and data["rejected"] == [] and "user_entries" in data, data.get("rejected")
    status, catalog = api(base, "/api/v1/layers")
    layers = {layer["id"]: layer for layer in catalog}
    assert layers["library-world-relief"]["mode"] == "tiles" and layers["library-world-relief"]["encoding"] == "terrarium"
    assert layers["library-home-energy-ratings"]["mode"] == "data"
    # GeoParquet: rated homes around central Cardiff, read from the partitioned bucket.
    status, epc = api(base, "/api/v1/layers/library-home-energy-ratings/features?lat=51.48&lon=-3.18")
    assert status == 200 and len(epc["features"]) > 500, (status, str(epc)[:200])
    assert {"CURRENT_ENERGY_RATING", "Color"} <= set(epc["features"][0]["properties"])
    # Terrarium tiles become shaded relief: the drawn tile is coloured, not the raw encoding.
    page.goto(base + "/?c=46.4,8.6,8,0,0")
    page.locator("#splash").wait_for(state="detached", timeout=25000)
    page.evaluate("window.earth.layers.setLayer('library-world-relief', true)")
    page.wait_for_timeout(6000)
    pixels = page.evaluate("""async () => {
      const { shadeRelief, heightFromPixel } = await import('/static/earth/relief.js');
      const input = new Uint8ClampedArray(9 * 4);
      for (let i = 0; i < 9; i++) { input[i * 4] = 128; input[i * 4 + 1] = 100 + i; input[i * 4 + 3] = 255; }
      const out = shadeRelief(input, 3, 3, 30);
      const st = window.earth.layers.state('library-world-relief');
      return { height: heightFromPixel(128, 100, 0), alpha: out[3], red: out[0], on: Boolean(st.imagery), ready: st.imagery?.ready ?? st.imagery?.imageryProvider?.ready };
    }""")
    assert pixels["height"] == 100 and pixels["alpha"] == 255 and pixels["red"] > 150 and pixels["on"], pixels
    page.screenshot(path=str(OUT / "library-relief.jpg"), type="jpeg", quality=80)
    page.evaluate("window.earth.layers.setLayer('library-world-relief', false)")
    return f"entries all valid; EPC GeoParquet {len(epc['features'])} homes; Mapterhorn relief drawn"


@check
def added_transit_providers(base, page, ctx):
    status, data = api(base, "/api/v1/transit/sources")
    assert status == 200
    names = {entry["name"] for entry in data}
    assert {"Entur", "MiWay", "Adelaide Metro"} <= names, sorted(names)[:20]
    assert len({entry["id"] for entry in data}) == len(data), "two feeds share an id"
    return f"{len(data)} feeds including Entur, MiWay and Adelaide Metro"


@check
def view_context(base, page, ctx):
    page.goto(base + "/?layers=hong-kong-cameras&c=22.2828,114.1575,13,0,0")
    page.wait_for_function("() => window.earth?.layers.state('hong-kong-cameras')?.status === 'ok'", timeout=45000)
    page.locator("#splash").wait_for(state="detached", timeout=20000)
    open_panel(page, "View context")
    panel = page.locator(".viewport-context")
    panel.get_by_text("Hong Kong traffic snapshots", exact=True).wait_for()
    panel.get_by_text("Nearest in view").wait_for()
    panel.locator("button").first.click()
    page.locator(".info-panel h2").wait_for(state="visible")
    page.screenshot(path=str(OUT / "view-context.jpg"), type="jpeg", quality=80)
    return "counts follow the current view and nearest records open the common inspector"


@check
def analysis_workflows(base, page, ctx):
    path = "**/api/v1/satellites/25544/passes?*"
    fixture = {"name": "ISS (ZARYA)", "note": "Example forecast", "passes": [{
        "rise": "2026-12-09T20:10:00Z", "peak": "2026-12-09T20:15:00Z", "set": "2026-12-09T20:20:00Z",
        "peak_elevation": 27, "peak_direction": "NE", "visible": True,
    }]}
    page.route(path, lambda route: route.fulfill(json=fixture))
    try:
        page.goto(base + "/?c=22.2828,114.1575,12,0,0")
        page.locator("#splash").wait_for(state="detached", timeout=20000)
        open_panel(page, "Analysis workflows")
        page.get_by_role("button", name="Run at map center").click()
        page.get_by_text("Potentially visible", exact=False).wait_for()
        page.get_by_role("combobox", name="Workflow", exact=True).select_option("cameras")
        page.get_by_role("combobox", name="Camera source").select_option("hong-kong-cameras")
        page.get_by_role("button", name="Run at map center").click()
        page.get_by_text("cameras within 25 km", exact=False).wait_for(timeout=25000)
        page.locator(".viewport-context ul").first.get_by_role("button").first.click()
        page.locator(".info-panel h2").wait_for(state="visible")
        assert len(page.context.pages) == 1
        page.get_by_role("button", name="ISS (ZARYA)", exact=True).click()
        page.get_by_text("Potentially visible", exact=False).wait_for()
    finally:
        page.unroute(path)
    return "camera results open in place, satellite forecasts can be reopened from run history"


@check
def google_street_view_setup(base, page, ctx):
    def config(route):
        response = route.fetch()
        route.fulfill(response=response, json={**response.json(), "street_view_browser_key": "local-test-key"})

    config_path = "**/api/v1/globe"
    embed_path = "https://www.google.com/maps/embed/v1/streetview?*"
    page.route(config_path, config)
    page.route(embed_path, lambda route: route.fulfill(body="Panorama fixture", content_type="text/html"))
    try:
        page.goto(base + "/?c=48.8582,2.2945,15,0,0")
        page.locator("#splash").wait_for(state="detached", timeout=20000)
        page.evaluate("localStorage.removeItem('panopta.consent.google')")
        open_tool(page, "Google Street View")
        page.get_by_role("button", name="Open Street View here").click()
        with page.expect_request(lambda request: "/maps/embed/v1/streetview?" in request.url) as request:
            page.get_by_role("button", name="Allow Google and open").click()
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(request.value.url).query)
        assert query["key"] == ["local-test-key"]
        assert near(tuple(map(float, query["location"][0].split(","))), 48.8582, 2.2945, 0.2)
        page.locator(".street-view-media iframe").wait_for()
        assert page.locator(".media-badge").text_content().strip() == "Street View"
    finally:
        page.unroute(config_path)
        page.unroute(embed_path)
    page.evaluate("localStorage.removeItem('panopta.consent.google')")
    return "referrer-restricted key path asks consent, then opens an interactive panorama in the same page (mocked)"


@check
def ifs_wind_overlay(base, page, ctx):
    status, field = api(base, "/api/v1/wind-global?model=ifs&overlay=pressure")
    assert status == 200 and len(field["scalar"]) == 360 * 181 and 800 < max(field["scalar"]) < 1200, field.get("detail")
    page.goto(base + "/?c=48.86,2.35,3,0,0")
    page.locator("#splash").wait_for(state="detached", timeout=20000)
    open_tool(page, "Moving wind and radar loop")
    page.get_by_role("combobox", name="Wind forecast model").select_option("ifs")
    page.get_by_role("combobox", name="Wind colour field").select_option("pressure")
    page.locator('[data-topic="tool-wind"] .side-a-topic-switch input').check()
    page.get_by_text("Colour scale 975–1040 hPa", exact=False).wait_for(timeout=35000)
    page.wait_for_function("""() => Array.from({length: window.earth.earth.viewer.imageryLayers.length}, (_, i) =>
        window.earth.earth.viewer.imageryLayers.get(i)).some(l => l.imageryProvider instanceof window.earth.Cesium.SingleTileImageryProvider)""")
    page.screenshot(path=str(OUT / "ifs-wind.jpg"), type="jpeg", quality=80)
    return "live ECMWF pressure and winds decoded, draped, and labelled at the center"


@check
def public_city_mesh(base, page, ctx):
    page.goto(base + "/?mesh=hong-kong&layers=hong-kong-cameras")
    page.wait_for_function("""() => {
        const E = window.earth;
        if (E?.layers.state('hong-kong-cameras')?.status !== 'ok') return false;
        return E.earth.cityMesh?.statistics?.numberOfTilesWithContentReady > 0
          || (E.earth.standInHere() && document.querySelector('#splash') === null && E.buildings.count > 0);
    }""", timeout=55000)
    streamed = page.evaluate("window.earth.earth.cityMeshId === 'hong-kong'")
    page.locator("#splash").wait_for(state="detached", timeout=20000)
    page.wait_for_timeout(1400)
    page.screenshot(path=str(OUT / "public-city-mesh.jpg"), type="jpeg", quality=80)
    open_panel(page, "Globe & 3D")
    assert page.get_by_role("combobox", name="Public 3D city").input_value() == "hong-kong"
    page.get_by_role("combobox", name="Public 3D city").select_option("")
    page.wait_for_function("""() => !window.earth.earth.cityMesh && window.earth.layers.state('hong-kong-cameras').selected""")
    return ("Hong Kong mesh streams in the same scene as its public camera layer" if streamed
            else "Hong Kong's server does not give its mesh: generated buildings stand in beside its public camera layer")


@check
def share_current_view(base, page, ctx):
    page.add_init_script("""Object.defineProperty(navigator, 'clipboard', { configurable: true,
        value: { writeText: async value => { window.shareUrl = value; } } });""")
    page.goto(base + "/?mesh=hong-kong&layers=hong-kong-cameras&c=22.2828,114.1575,14,23,54")
    # The chosen city is shared whether or not its server gives the mesh right now.
    page.wait_for_function("() => window.earth?.earth.pickedCity === 'hong-kong'", timeout=35000)
    page.locator("#splash").wait_for(state="detached", timeout=20000)
    page.locator('.workspace-dock [data-tab="tools"]').click()
    page.get_by_role("button", name="Share current view").click()
    url = page.evaluate("() => window.shareUrl")
    assert "#scene=" in url
    page.goto(url)
    page.wait_for_function("""() => {
      const E = window.earth;
      return E?.earth.pickedCity === 'hong-kong' && E.layers.state('hong-kong-cameras')?.selected;
    }""", timeout=35000)
    return "a shared view restores the municipal mesh and active camera feed"


@check
def aircraft_card_photo_and_model(base, page, ctx):
    # The card shows Planespotters' photo of the airframe (credited, linked) and the type's turning fleet model.
    photo_api = "https://api.planespotters.net/pub/photos/hex/3d0f9c"
    image = "https://t.plnspttrs.net/smoke/1_280.jpg"
    jpeg = (OUT / "cockpit-instruments.jpg").read_bytes() if (OUT / "cockpit-instruments.jpg").exists() else b""
    page.route(photo_api, lambda route: route.fulfill(json={"photos": [{
        "link": "https://www.planespotters.net/photo/1/smoke", "photographer": "Smoke Tester",
        "thumbnail_large": {"src": image, "size": {"width": 420, "height": 280}}}]}))
    page.route(image, lambda route: route.fulfill(body=jpeg, content_type="image/jpeg") if jpeg else route.abort())
    page.route("**/api/v1/aircraft/3d0f9c", lambda route: route.fulfill(json={"type_code": "EC45", "details": {"Registration": "D-HOAE"}}))
    try:
        page.goto(base + "/?c=54.1,7.9,9,0,0&layers=flights")
        page.locator("#splash").wait_for(state="detached", timeout=20000)
        page.evaluate("""() => {
          const L = window.earth.layers;
          const layer = (L.layers ?? L.catalog ?? []).find?.((l) => l.id === 'flights') ?? L.get?.('flights');
          window.earth.select({ layer, feature: { type: 'Feature', geometry: { type: 'Point', coordinates: [7.9, 54.1] },
            properties: { title: 'NHC47', 'ICAO address': '3d0f9c', Category: 'A7',
              From: 'BRE · Bremen', To: 'HAM · Hamburg', 'Estimated arrival': '19:06 UTC',
              'Barometric altitude (ft)': 35000, Position: 'Estimated from an OpenSky report' } } });
        }""")
        info = page.locator(".info-panel")
        info.get_by_text("HAM · Hamburg", exact=True).wait_for()
        info.get_by_text("19:06 UTC", exact=True).wait_for()
        assert not info.get_by_text("Barometric altitude (ft)", exact=True).is_visible()
        assert not info.get_by_text("ICAO address", exact=True).is_visible()
        info.get_by_text("BRE · Bremen", exact=True).wait_for()
        assert info.locator("details").last.locator("summary").inner_text() == "Registration details"
        info.get_by_text("Tracking details", exact=True).click()
        info.get_by_text("Estimated from an OpenSky report", exact=True).wait_for()
        info.get_by_text("Tracking details", exact=True).click()
        info.get_by_text("Registration details", exact=True).click()
        info.get_by_text("D-HOAE", exact=True).wait_for()
        info.get_by_text("Registration details", exact=True).click()
        hero = page.locator(".aircraft-hero")
        assert not hero.is_visible()
        page.get_by_text("Aircraft preview", exact=True).click()
        hero.locator(".aircraft-hero-credit").get_by_text("Photo © Smoke Tester").wait_for(timeout=15000)
        assert hero.locator("a.aircraft-hero-photo").get_attribute("href") == "https://www.planespotters.net/photo/1/smoke"
        page.screenshot(path=str(OUT / "aircraft-card-photo.jpg"), type="jpeg", quality=80)
        hero.get_by_role("tab", name="3D model").click()
        hero.locator(".aircraft-hero-label").get_by_text("EC45 · EC145 model").wait_for()
        hero.locator(".aircraft-hero-status").wait_for(state="hidden", timeout=20000)
        size = page.evaluate("() => { const c = document.querySelector('.aircraft-hero-model canvas'); return [c.width, c.height]; }")
        assert size[0] > 100 and size[1] > 60, size
        page.wait_for_timeout(800)
        page.screenshot(path=str(OUT / "aircraft-card-model.jpg"), type="jpeg", quality=80)
        page.keyboard.press("Escape")
    finally:
        for pattern in (photo_api, image, "**/api/v1/aircraft/3d0f9c"):
            page.unroute(pattern)
    return "the card shows the credited, linked airframe photo and the EC145's turning fleet model"


@check
def aircraft_card_cockpit(base, page, ctx):
    # The card's Cockpit tab shows the view ahead from a live aircraft inside the card, with its instruments,
    # and the main camera does not move or follow.
    page.goto(base + "/?c=51.47,-0.45,9,0,0&layers=flights")
    page.locator("#splash").wait_for(state="detached", timeout=20000)
    page.wait_for_function("() => (window.earth.layers.state('flights')?.features?.length ?? 0) > 20", timeout=60000)
    page.evaluate("""() => { const st = window.earth.layers.state('flights');
      const f = st.features.find((f) => Number(f.properties['Barometric altitude (ft)']) > 3000 && f.properties['ICAO address']);
      window.earth.select({ layer: st.layer, feature: f, kind: 'aircraft', key: f.properties['ICAO address'] }); }""")
    before = center(page)
    hero = page.locator(".aircraft-hero")
    page.get_by_text("Aircraft preview", exact=True).click()
    hero.get_by_role("tab", name="Cockpit").click()
    hero.locator(".aircraft-hero-label").get_by_text(" kt · ").wait_for(timeout=10000)
    page.wait_for_timeout(2500)
    size = page.evaluate("() => { const c = document.querySelector('.aircraft-hero-model canvas'); return [c.width, c.height]; }")
    assert size[0] > 100 and size[1] > 60, size
    assert page.evaluate("() => !window.earth.air.following"), "the main camera started following"
    assert near(center(page), before[0], before[1], 1), "the main camera moved"
    page.screenshot(path=str(OUT / "aircraft-card-cockpit.jpg"), type="jpeg", quality=80)
    # Extra information opens in the right-hand column under the details, not over the left rail.
    page.get_by_role("button", name="Military context").click()
    box = page.locator(".awareness-panel")
    box.wait_for()
    place = page.evaluate("""() => { const a = document.querySelector('.awareness-panel'), i = document.querySelector('.info-panel');
      return { parent: a.parentElement.id, right: a.getBoundingClientRect().left > innerWidth / 2,
               below: a.getBoundingClientRect().top >= i.getBoundingClientRect().bottom - 1 }; }""")
    assert place == {"parent": "panels", "right": True, "below": True}, place
    page.wait_for_timeout(1500)
    page.screenshot(path=str(OUT / "military-context-right.jpg"), type="jpeg", quality=80)
    box.get_by_role("button", name="Close military context").click()
    page.keyboard.press("Escape")
    return "the card's Cockpit tab flies along in the card without moving the globe; military context opens under the details"


@check
def place_names_and_marks(base, page, ctx):
    # Place names lie over the satellite imagery; naming a place marks it in place; "fly there" goes to it.
    places = "**/api/v1/places?*"
    page.route(places, lambda route: route.fulfill(json=[{"type": "Feature", "geometry": {"type": "Point", "coordinates": [78.04194, 27.175]},
                                                          "properties": {"title": "Taj Mahal", "subtitle": "Tomb · IN · Wikidata", "Kind": "landmark"}}]))
    try:
        page.goto(base + "/?c=28.6,77.2,7,0,0")
        page.locator("#splash").wait_for(state="detached", timeout=20000)
        # Names are sharp HTML text (labels.js), not picture tiles, and follow the interface language.
        page.wait_for_function("() => window.earth.earth.labels.count >= 5", timeout=20000)
        names = page.evaluate("() => window.earth.earth.labels.shownNames()")
        assert "Delhi" in names or "New Delhi" in names, names
        label = page.evaluate("""() => { const n = document.querySelector('.globe-label.is-on'), m = new DOMMatrix(getComputedStyle(n).transform);
          return { tag: n.tagName, whole: Number.isInteger(m.e) && Number.isInteger(m.f) }; }""")
        assert label == {"tag": "DIV", "whole": True}, label
        labels = page.get_by_role("button", name="Map labels", exact=True)
        assert labels.get_attribute("aria-pressed") == "true"
        labels.click()
        page.wait_for_function("document.querySelector('.globe-labels').hidden")
        assert labels.get_attribute("aria-pressed") == "false"
        assert page.evaluate("JSON.parse(localStorage.getItem('panopta.earth.prefs')).placeNames") is False
        page.mouse.move(500, 180)
        page.screenshot(path=str(OUT / "globe-labels-off.jpg"), type="jpeg", quality=85)
        labels.click()
        page.wait_for_function("!document.querySelector('.globe-labels').hidden")
        assert labels.get_attribute("aria-pressed") == "true"
        page.screenshot(path=str(OUT / "place-names.jpg"), type="jpeg", quality=85)
        reply = page.evaluate("() => window.earth.control.actions.fly_to_place({ place: 'Taj Mahal' })")
        assert "Taj Mahal (Tomb, IN)" in reply["note"], reply
        assert page.evaluate("() => window.earth.control.placemarks.count") == 1
        page.wait_for_timeout(4500)
        spot = page.evaluate("""() => { const c = window.earth.earth.viewer.camera.positionCartographic, C = window.earth.Cesium;
          return [C.Math.toDegrees(c.latitude), C.Math.toDegrees(c.longitude), c.height]; }""")
        assert abs(spot[0] - 27.17) < 0.2 and abs(spot[1] - 78.04) < 0.2 and spot[2] < 20000, spot
        page.wait_for_timeout(1500)
        page.screenshot(path=str(OUT / "place-mark.jpg"), type="jpeg", quality=80)
        page.get_by_role("button", name="Remove pin for Taj Mahal").click()
        assert page.evaluate("() => window.earth.control.placemarks.count") == 0
        page.evaluate("""() => {
          const pins = window.earth.control.placemarks;
          pins.mark({ name: 'Taj Mahal', lat: 27.175, lon: 78.042 });
          pins.mark({ name: 'Statue of Liberty', lat: 40.689, lon: -74.044 });
        }""")
        page.locator("#connect-button").click()
        page.get_by_role("button", name="Clear all pins").click()
        assert page.evaluate("() => window.earth.control.placemarks.count") == 0
    finally:
        page.unroute(places)
    return "toolbar toggles the place names, and place pins remain usable"


@check
def flight_imagery_stays_consistent(base, page, ctx):
    path = "**/api/v1/aircraft/abc123/track"
    page.route(path, lambda route: route.fulfill(json={"path": []}))
    try:
        page.goto(base + "/?buildings=0&c=55.1935,87.7557,12,121,0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.evaluate("""() => {
          const { air, earth } = window.earth;
          earth.setBasemap("esri");
          earth.refineMap();
          window.settledFlightDetail = earth.globe.maximumScreenSpaceError;
          const warm = earth.prefetch.warmView;
          window.flightWarmCount = 0;
          earth.prefetch.warmView = (...args) => {
            if (args[3]?.flight) window.flightWarmCount++;
            return warm(...args);
          };
          air.follow("flights", {
            geometry: { type: "Point", coordinates: [87.7557, 55.1935] },
            properties: { title: "SMOKE842", "ICAO address": "abc123", "Track (°)": 122,
              "Barometric altitude (ft)": 39000, "Ground speed (kt)": 505 },
          }, "chase");
        }""")
        page.wait_for_function("""() => {
          const { earth } = window.earth;
          const [near, mosaic] = earth.basemapLayers;
          return window.flightWarmCount > 0 && !near.show && mosaic.show && mosaic.alpha === 1 &&
            earth.globe.maximumScreenSpaceError === window.settledFlightDetail;
        }""", timeout=20000)
        page.wait_for_function("""() => {
          const { earth } = window.earth;
          const mosaic = earth.basemapLayers[1];
          const tiles = earth.globe._surface._tilesToRender;
          const covered = tiles.filter(tile => tile.data?.imagery?.some(item => item.readyImagery?.imageryLayer === mosaic));
          return tiles.length > 0 && covered.length / tiles.length >= 0.95;
        }""", timeout=25000)
        page.screenshot(path=str(OUT / "flight-imagery-consistent.jpg"), type="jpeg", quality=85)
        page.get_by_role("button", name="Free", exact=True).click()
        page.wait_for_function("window.earth.earth.basemapLayers[0].show")
        page.get_by_role("button", name="Leave flight view").click()
    finally:
        page.unroute(path)
    return "chase uses one mosaic and full terrain refinement, warms the ground ahead, and restores Esri in free view"


@check
def flight_view_shows_landmarks(base, page, ctx):
    path = "**/api/v1/aircraft/abc123**"
    page.route(path, lambda route: route.fulfill(json={"path": []}))
    drawn = """() => {
      const { earth, buildings } = window.earth;
      const models = Array.from({length: earth.scene.primitives.length}, (_, i) => earth.scene.primitives.get(i))
        .filter(model => model.id?.landmarkId && model.show && model.ready);
      return { landmarks: models.length, tiles: [...buildings.tiles.values()].filter(tile => tile.primitive?.show).length };
    }"""
    try:
        for name, feet, knots, lon, lat in (("low", 2200, 170, -74.035, 40.66), ("cruise", 31000, 460, -74.2, 40.35)):
            page.goto(base + "/?buildings=1", wait_until="domcontentloaded")
            page.locator("#splash").wait_for(state="detached", timeout=30000)
            page.evaluate("""([lon, lat, feet, knots]) => {
              window.earth.ui.setBasemap("dark", false);
              window.earth.air.follow("flights", {
                geometry: { type: "Point", coordinates: [lon, lat] },
                properties: { title: "SMOKE843", "ICAO address": "abc123", "Track (°)": 25,
                  "Barometric altitude (ft)": feet, "Ground speed (kt)": knots },
              }, "chase");
            }""", [lon, lat, feet, knots])
            enough = "landmarks >= 10 && tiles >= 3" if name == "low" else "landmarks >= 10 && tiles === 0"
            page.wait_for_function(f"() => {{ const {{ landmarks, tiles }} = ({drawn})(); return {enough}; }}", timeout=35000)
            page.screenshot(path=str(OUT / f"flight-landmarks-{name}.png"))
        page.get_by_role("button", name="Leave flight view").click()
        page.wait_for_function("() => !window.earth.air.following", timeout=10000)
        page.evaluate("""() => {
          const { earth, Cesium } = window.earth;
          earth.viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(-74.05, 40.66, 100000) });
          earth.scene.requestRender();
        }""")
        page.wait_for_function(f"() => ({drawn})().landmarks === 0", timeout=10000)
    finally:
        page.unroute(path)
    return "landmarks and buildings while following an aircraft low, landmarks at cruise, cleared at globe scale after leaving"


@check
def street_roads_stay_crisp(base, page, ctx):
    page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.evaluate("window.earth.ui.setBasemap('dark', false)")
    # Screen pixels per painted pixel over the visible street tiles; above 1 the roads are being enlarged.
    stretch = """() => {
      const { earth } = window.earth;
      const { scene, globe } = earth;
      const street = earth.basemapLayers[0];
      const perMetre = scene.canvas.height / (2 * Math.tan(scene.camera.frustum.fovy / 2));
      const found = globe._surface._tilesToRender.map(tile => {
        const levels = (tile.data?.imagery ?? []).filter(item => item.readyImagery?.imageryLayer === street).map(item => item.readyImagery.level);
        const texel = 40075016 * Math.cos(tile.rectangle.south) / 2 ** Math.max(0, ...levels) / 512;
        return texel / Math.max(1, tile._distance) * perMetre;
      });
      return Math.max(...found);
    }"""
    took = []
    for lon, lat, height in ((2.3522, 48.8566, 9000), (139.76, 35.68, 2000), (2.3522, 48.8566, 900)):
        page.evaluate("""([lon, lat, height]) => {
          const { earth, Cesium } = window.earth;
          earth.viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(lon, lat, height) });
        }""", [lon, lat, height])
        started = time.monotonic()
        page.wait_for_timeout(150)  # let the new view draw, or the old one's tiles answer for it
        page.wait_for_function(f"() => window.earth.earth.globe.tilesLoaded && ({stretch})() < 1.35", timeout=15000, polling=50)
        took.append(round(time.monotonic() - started, 1))
    page.screenshot(path=str(OUT / "street-roads-crisp.png"))
    return f"whole city views painted at full sharpness in {took} s"


@check
def concise_feature_and_flight_details(base, page, ctx):
    registry = "**/api/v1/aircraft/abc123"
    track = "**/api/v1/aircraft/abc123/track"
    reports = "**/api/v1/capabilities/query_layer"  # where it is now: a real aircraft may be flying with this address
    now = time.time()
    page.route(registry, lambda route: route.fulfill(json={"details": {"Registration": "N842PT", "Manufacturer": "Airbus"}}))
    page.route(track, lambda route: route.fulfill(json={"path": [
        [now - 100, 87.58, 55.19, 11850, 90],
        [now - 25, 87.67, 55.19, 11887, 90],
        [now - 4, 87.80, 55.19, 11887, 90],  # newer than the report the flight starts from, so ahead of the aircraft
    ]}))
    page.route(reports, lambda route: route.fulfill(status=404, json={"detail": "Nothing to report."}))
    try:
        page.goto(base + "/?buildings=0&c=55.19,87.7,13,90,0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.evaluate("""() => {
          const { select, air } = window.earth;
          select({ kind: "feature", layer: { id: "example", name: "Earthquake", category: "Hazards" },
            feature: { geometry: null, properties: { title: "Example quake", Magnitude: 5.7, Provider: "USGS", Catalog: "Regional" } } });
          window.testDetailsFlight = () => air.follow("flights", { geometry: { type: "Point", coordinates: [87.7, 55.19] },
            properties: { title: "PAN842", "ICAO address": "abc123", "Track (°)": 90, "Barometric altitude (ft)": 39000,
              "Ground speed (kt)": 505, From: "VIE · Vienna", To: "PEK · Beijing", _to_lon: 116.6, _to_lat: 40.1 },
          }, "chase");
        }""")
        info = page.locator(".info-panel")
        info.get_by_text("5.7", exact=True).wait_for()
        assert not info.get_by_text("Regional", exact=True).is_visible()
        info.get_by_text("More details", exact=True).click()
        info.get_by_text("Regional", exact=True).wait_for()
        page.evaluate("window.testDetailsFlight()")
        hud = page.get_by_role("region", name="Flight telemetry")
        hud.get_by_text("PEK · Beijing", exact=True).wait_for()
        hud.get_by_text("Approx.", exact=False).wait_for()
        assert not hud.get_by_text("Altitude", exact=True).is_visible()
        hud.get_by_text("VIE · Vienna", exact=True).wait_for()
        page.wait_for_function("""() => {
          const { earth } = window.earth;
          const tiles = earth.globe._surface._tilesToRender;
          return earth.viewer.trackedEntity && tiles.length &&
            tiles.filter(tile => tile.data?.imagery?.some(item => earth.basemapLayers.includes(item.readyImagery?.imageryLayer))).length / tiles.length >= 0.95;
        }""")
        page.screenshot(path=str(OUT / "flight-details-collapsed.jpg"), type="jpeg", quality=86)
        hud.get_by_text("Tracking details", exact=True).click()
        hud.get_by_text("Altitude", exact=True).wait_for()
        hud.get_by_text("Registration details", exact=True).click()
        hud.get_by_text("N842PT", exact=True).wait_for()
        page.wait_for_function("""() => {
          // The line runs east from a fix the aircraft has passed to its tail, never on to the fix ahead of it.
          const { Cesium, earth } = window.earth, entities = earth.viewer.entities.values;
          const lon = (at) => Cesium.Math.toDegrees(Cesium.Cartographic.fromCartesian(at).longitude);
          const here = earth.viewer.trackedEntity?.position.getValue(earth.viewer.clock.currentTime);
          return Boolean(here) && !entities.some((e) => e.wall) && entities.some((e) => {
            const line = e.polyline?.positions?.getValue(earth.viewer.clock.currentTime) ?? [];
            return line.length > 1 && [87.67, 87.80].some((fix) => Math.abs(lon(line[0]) - fix) < 1e-4) &&
              lon(line[0]) < lon(line.at(-1)) && lon(line.at(-1)) < lon(here) && Cesium.Cartesian3.distance(line.at(-1), here) < 200;
          });
        }""")
        page.get_by_role("button", name="Leave flight view").click()
    finally:
        page.unroute(registry)
        page.unroute(track)
        page.unroute(reports)
    return "destination and approximate arrival stay visible, secondary details expand, and Chase draws only valid flown fixes"


@check
def cockpit_instruments(base, page, ctx):
    path = "**/api/v1/aircraft/abc123/track"
    page.route(path, lambda route: route.fulfill(json={"path": []}))
    try:
        page.goto(base + "/?c=22.28,114.17,8,0,0")
        page.locator("#splash").wait_for(state="detached", timeout=20000)
        page.evaluate("""() => window.earth.air.follow('flights', {
          geometry: {type: 'Point', coordinates: [114.17, 22.28]},
          properties: {title: 'SMOKE123', 'ICAO address': 'abc123', 'Track (°)': 90,
            'Barometric altitude (ft)': 12000, 'Vertical rate (ft/min)': 800, 'Ground speed (kt)': 260}
        }, 'cockpit')""")
        hud = page.get_by_role("group", name="Cockpit instruments")
        hud.get_by_text("090°").wait_for()
        hud.get_by_text("260 kt").wait_for()
        assert page.evaluate("() => window.earth.air.following.mode") == "cockpit"
        page.screenshot(path=str(OUT / "cockpit-instruments.jpg"), type="jpeg", quality=80)
        page.get_by_role("button", name="Chase", exact=True).click()
        hud.wait_for(state="hidden")
        page.get_by_role("button", name="Leave flight view").click()
        assert page.evaluate("() => !window.earth.air.following")
    finally:
        page.unroute(path)
    return "cockpit readouts appear, switching mode and exiting clean up the visor"


@check
def bridge_and_orbital_views(base, page, ctx):
    path = "**/api/v1/layers/iss/features"
    fixture = {"type": "FeatureCollection", "fetched_at": "2026-12-09T20:00:00Z", "features": [{
        "type": "Feature", "geometry": {"type": "Point", "coordinates": [-122.5, 47.6]},
        "properties": {"title": "ISS test", "NORAD ID": 25544, "Altitude (km)": 412,
                       "_time": time.time(), "_next_seconds": 60, "_next_lon": -118.35, "_next_lat": 47.6, "_next_alt_km": 412},
    }]}
    page.route(path, lambda route: route.fulfill(json=fixture))
    try:
        page.goto(base + "/?layers=iss&c=47.6,-122.5,10,0,0")
        page.locator("#splash").wait_for(state="detached", timeout=20000)
        page.evaluate("""() => {
          const E = window.earth;
          E.bridge.start({ id: 'wa-ferries' }, {
            geometry: { type: 'Point', coordinates: [-122.5, 47.6] },
            properties: { title: 'Test ferry', 'Speed (kn)': 12, 'Course (°)': 270 }
          });
        }""")
        page.get_by_role("heading", name="Test ferry").wait_for()
        page.locator(".flight-hud:visible").get_by_text("Tracking details", exact=True).click()
        page.get_by_text("12.0 kt", exact=True).wait_for()
        page.get_by_role("button", name="Leave bridge view").click()
        page.wait_for_function("() => window.earth.layers.features('iss').length === 1")
        page.evaluate("() => window.earth.space.ride(window.earth.layers.features('iss')[0])")
        page.get_by_role("heading", name="ISS test").wait_for()
        movements = page.evaluate("""() => new Promise((resolve) => {
          const { Cesium, earth: { scene } } = window.earth;
          let previous = Cesium.Cartesian3.clone(scene.camera.positionWC);
          const samples = [];
          const stop = scene.postRender.addEventListener(() => {
            const next = scene.camera.positionWC;
            samples.push(Cesium.Cartesian3.distance(previous, next));
            Cesium.Cartesian3.clone(next, previous);
            if (samples.length === 24) { stop(); resolve(samples); }
          });
          setTimeout(() => { stop(); resolve(samples); }, 60000); // as long as it takes: how fast the frames come is not the question
        })""")
        assert len(movements) == 24 and sum(step > 1 for step in movements[1:]) >= 20, movements
        page.get_by_role("button", name="Look down").click()
        assert page.get_by_role("button", name="Look down").get_attribute("aria-pressed") == "true"
        page.locator(".flight-hud:visible").get_by_text("Tracking details", exact=True).click()
        page.get_by_text("412 km altitude", exact=False).wait_for()
        page.screenshot(path=str(OUT / "orbital-view.jpg"), type="jpeg", quality=80)
        page.get_by_role("button", name="Leave orbital view").click()
        assert page.evaluate("() => window.earth.earth.scene.screenSpaceCameraController.enableInputs")
    finally:
        page.unroute(path)
    return "AIS bridge details are collapsed, the satellite camera moves every frame, and look-down and exit work"


@check
def king_county_cameras(base, page, ctx):
    status, data = api(base, "/api/v1/layers/king-county-cameras/features")
    assert status == 200 and data["features"]
    assert all(item["properties"]["photo"].startswith("https://info.kingcounty.gov/") for item in data["features"])
    status, catalog = api(base, "/api/v1/layers")
    houston = next(layer for layer in catalog if layer["id"] == "houston-cameras")
    assert "permission" in houston["access"].lower()
    return f"{len(data['features'])} active King County cameras with approved image origin; Houston licence gate"


@check
def map_feature_brackets(base, page, ctx):
    page.goto(base + "/?layers=hong-kong-cameras&c=22.2828,114.1575,13,0,0")
    page.locator("#splash").wait_for(state="detached", timeout=20000)
    page.wait_for_function("() => window.earth.layers.features('hong-kong-cameras').length > 0")
    page.keyboard.press("H")
    page.keyboard.press("D")
    page.locator(".tactical-overlay").get_by_text("UTC", exact=False).wait_for()
    page.wait_for_function("() => Number(document.querySelector('.detection-overlay').dataset.contacts) > 0")
    page.screenshot(path=str(OUT / "feature-brackets.jpg"), type="jpeg", quality=80)
    drawn = page.evaluate("window.earth.tactical.drawn")
    budget = page.evaluate("""async () => {
      const t = await import('/static/earth/tactical.js');
      const size = [innerWidth, innerHeight];
      return { sparse: t.budgetsFor(window.earth.earth.cameraHeight(), 25, ...size),
               all: t.budgetsFor(window.earth.earth.cameraHeight(), 100, ...size),
               orbit: t.weightFor('satellites', 2e7) > t.weightFor('transit', 2e7),
               street: t.weightFor('transit', 3000) > t.weightFor('satellites', 3000),
               shared: t.allocate([{ weight: 1, items: [1, 2, 3] }, { weight: 1, items: [4] }], 4).length };
    }""")
    assert page.evaluate("window.earth.tactical.settings.density") == 25, "detection density should default to 25%"
    assert drawn["labels"] <= budget["sparse"]["labels"] and drawn["boxes"] <= budget["sparse"]["boxes"], (drawn, budget)
    assert budget["all"]["boxes"] > budget["sparse"]["boxes"] and budget["orbit"] and budget["street"] and budget["shared"] == 4, budget
    page.keyboard.press("`")
    page.wait_for_function("() => /FPS \\d+/.test(document.querySelector('#status-fps')?.textContent || '')", timeout=5000)
    page.keyboard.press("`")
    page.keyboard.press("H")
    page.keyboard.press("D")
    assert page.locator(".tactical-overlay").is_hidden() and page.locator(".detection-overlay").is_hidden()
    assert page.locator("#status-fps").is_hidden()
    return f"{drawn['labels']} labels and {drawn['boxes']} brackets within the 25% budget; FPS readout and keyboard toggles work"


@check
def transit_vehicle_trail(base, page, ctx):
    path = "**/api/v1/layers/transit/features?*"
    position = {"lon": -71.05, "time": "20:03:00"}
    def transit(route):
        route.fulfill(json={"features": [{"type": "Feature", "geometry": {"type": "Point",
            "coordinates": [position["lon"], 42.36]}, "properties": {"title": "Test bus",
            "Vehicle ID": "mbta:42", "Position time": f"2026-12-09T{position['time']}Z"}}]})
    page.route(path, transit)
    try:
        page.goto(base + "/?layers=transit&c=42.36,-71.05,13,0,0")
        page.locator("#splash").wait_for(state="detached", timeout=20000)
        page.wait_for_function("() => window.earth.layers.features('transit').length === 1")
        page.evaluate("""() => { const E = window.earth, id = 'transit';
          E.select({ layer: E.layers.state(id).layer, feature: E.layers.features(id)[0], kind: 'feature' });
        }""")
        assert page.evaluate("() => window.earth.transitTrail.count") == 1
        position.update(lon=-71.047, time="20:03:30")
        page.evaluate("() => window.earth.layers.refresh('transit')")
        page.wait_for_function("() => window.earth.transitTrail.count === 2")
        page.get_by_role("button", name="Close", exact=True).click()
        assert page.evaluate("() => window.earth.transitTrail.count") == 0
    finally:
        page.unroute(path)
    return "new fixes extend the selected vehicle's trail and closing the inspector clears it"


@check
def city_buildings_upload_in_batches(base, page, ctx):
    page.goto(base + "/?buildings=0&c=40.7505,-73.9880,15.0,320,54", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.evaluate("""() => {
      const { earth, buildings, ui, Cesium } = window.earth;
      const buffers = new WeakSet();
      const buffer = Cesium.Buffer;
      for (const method of ["createVertexBuffer", "createIndexBuffer"]) {
        const create = buffer[method];
        buffer[method] = options => {
          const result = create(options);
          if (options.sizeInBytes && options.usage === Cesium.BufferUsage.STATIC_DRAW) buffers.add(result);
          return result;
        };
      }
      const copy = buffer.prototype.copyFromArrayView;
      window.buildingUploads = { batches: 0, max: 0 };
      let bytes = 0;
      buffer.prototype.copyFromArrayView = function (data, offset) {
        if (buffers.has(this)) bytes += data.byteLength;
        return copy.call(this, data, offset);
      };
      earth.scene.postRender.addEventListener(() => {
        if (!bytes) return;
        window.buildingUploads.batches++;
        window.buildingUploads.max = Math.max(window.buildingUploads.max, bytes);
        bytes = 0;
      });
      ui.setBasemap("dark", false);
      buildings.setEnabled(true);
    }""")
    page.wait_for_function("""() =>
      window.buildingUploads.batches > 2 && [...window.earth.buildings.tiles.values()]
        .filter(tile => tile.primitive?.ready && tile.primitive.show).length >= 3""", timeout=45000)
    measured = page.evaluate("window.buildingUploads")
    assert 0 < measured["max"] <= 2 * 1024 ** 2, measured
    page.screenshot(path=str(OUT / "city-building-upload-batches.png"))
    assert not page.locator(".cesium-widget-errorPanel").count()
    return f"dense city geometry uploaded across {measured['batches']} frames, capped at {measured['max']:,} bytes per frame"


@check
def nearby_building_bevels(base, page, ctx):
    page.goto(base + "/?buildings=1&c=51.505,-0.103,16.7,35,42", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("""() => [...window.earth.buildings.tiles.values()].some(
      tile => tile.bevelAt && tile.primitive?.ready && tile.primitive.show && !tile.painting)""", timeout=45000)
    assert not page.locator(".cesium-widget-errorPanel").count()
    page.screenshot(path=str(OUT / "nearby-building-bevels.jpg"), type="jpeg", quality=86)
    return "nearby buildings upload their beveled roof edges while the city remains visible"


@check
def miami_building_foundations(base, page, ctx):
    """A late terrain correction used to bury low houses near NW 20th Avenue."""
    page.goto(f"{base}/?buildings=1&c=25.9257,-80.2336,18,329,70", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    page.wait_for_function("""() => {
      const tile = window.earth.buildings.tiles.get("4540/6969");
      return tile?.primitive?.ready && tile.primitive.show && !tile.painting && tile.under;
    }""", timeout=45000)
    errors = page.evaluate("""async () => {
      const {buildings, earth, Cesium} = window.earth;
      const {gridSampler, uvOf} = await import("/static/earth/building-mesh.js");
      const errors = [], original = [];
      for (let pass = 0; pass < 9; pass++) {
        if (pass === 2) earth.viewer.camera.zoomOut(300);
        if (pass === 5) earth.viewer.camera.zoomIn(300);
        await new Promise(resolve => setTimeout(resolve, 500));
        const tile = buildings.tiles.get("4540/6969");
        if (!tile?.primitive?.show) throw new Error("The visible building mesh disappeared");
        const sample = gridSampler(tile.ground);
        for (let i = -2; i <= 2; i++) {
          const lon = -80.2336 + i * 0.0003, lat = 25.9257;
          const ground = earth.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
          const foundation = sample(...uvOf(tile.x, tile.y, lon, lat));
          if (!pass) original.push(foundation);
          if (Math.abs(original[i + 2] - foundation) > 0.5) throw new Error("Foundation moved on zoom");
          if (pass < 2 || pass >= 7) errors.push(ground - foundation);
        }
      }
      return errors;
    }""")
    page.screenshot(path=str(OUT / "miami-building-foundations.jpg"))
    assert all(delta is not None and abs(delta) < 2 for delta in errors), errors
    assert not page.locator(".cesium-widget-errorPanel").count()
    return "Miami houses stay at the rendered street elevation through late terrain updates"


@check
def buildings_keep_to_the_ground_while_zooming(base, page, ctx):
    """Finer terrain used to rise over the buildings until the camera stopped: 17 m in San Francisco."""
    page.goto(f"{base}/?buildings=1&c=37.7945,-122.415,14.5,0,45", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=60000)
    key = page.evaluate("""() => {
      const n = 2 ** 14, r = 37.7945 * Math.PI / 180;
      return Math.floor((180 - 122.415) / 360 * n) + "/" + Math.floor((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * n);
    }""")
    page.wait_for_function("""key => { const tile = window.earth.buildings.tiles.get(key);
      return tile?.status === "ok" && tile.primitive?.ready && tile.primitive.show && tile.under &&
        !tile.painting && !tile.refining && window.earth.earth.globe.tilesLoaded; }""", arg=key, timeout=60000)
    result = page.evaluate("""async key => {
      const {earth, buildings, Cesium: C} = window.earth, {viewer} = earth, {scene} = viewer;
      const id = f => `${((f.west + f.east) / 2).toFixed(6)},${((f.south + f.north) / 2).toFixed(6)}`;
      const near = buildings.tiles.get(key).footprints.map(f => ({ id: id(f), height: f.height,
        at: C.Cartographic.fromDegrees((f.west + f.east) / 2, (f.south + f.north) / 2) }))
        .sort((a, b) => Math.hypot(a.at.longitude + 2.136545, a.at.latitude - 0.659638) - Math.hypot(b.at.longitude + 2.136545, b.at.latitude - 0.659638)).slice(0, 30);
      // The triangle on screen under a point. globe.getHeight answers for the finest terrain loaded, drawn or not.
      const known = new WeakMap(), corner = new C.Cartesian2();
      const drawn = (point, i) => {
        const tile = scene.globe._surface._tilesToRender.find(tile => C.Rectangle.contains(tile.rectangle, point));
        const mesh = tile?.data?.renderedMesh;
        if (!mesh) return NaN;
        if (!known.has(mesh)) known.set(mesh, new Map());
        const seen = known.get(mesh);
        if (seen.has(i)) return seen.get(i);
        const {encoding, vertices, indices} = mesh, {west, south, east, north} = tile.rectangle;
        const u = (point.longitude - west) / (east - west), v = (point.latitude - south) / (north - south);
        let height = NaN;
        for (let t = 0; t < mesh.indexCountWithoutSkirts; t += 3) {
          const [[ax, ay], [bx, by], [cx, cy]] = [0, 1, 2].map(k => {
            encoding.decodeTextureCoordinates(vertices, indices[t + k], corner); return [corner.x, corner.y]; });
          const size = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
          const p = ((by - cy) * (u - cx) + (cx - bx) * (v - cy)) / size, q = ((cy - ay) * (u - cx) + (ax - cx) * (v - cy)) / size;
          if (!(p >= -1e-6 && q >= -1e-6 && p + q <= 1 + 1e-6)) continue;
          const h = k => encoding.decodeHeight(vertices, indices[t + k]);
          height = p * h(0) + q * h(1) + (1 - p - q) * h(2);
          break;
        }
        seen.set(i, height);
        return height;
      };
      let primitive, places, before, under = 0, buried = 0, jump = 0, frames = 0, hidden = 0, read = 0;
      const remove = scene.postRender.addEventListener(() => {
        const tile = buildings.tiles.get(key);
        frames++;
        if (!tile?.primitive?.show) { hidden++; return; }
        if (primitive !== tile.primitive) { primitive = tile.primitive; places = new Map(tile.footprints.map((f, i) => [id(f), i])); }
        const standing = near.map(({id}) => places.has(id) ? primitive.standing(places.get(id)) : NaN);
        let deep = 0, half = 0;
        near.forEach(({at, height}, i) => {
          const over = drawn(at, i) - standing[i];
          if (!Number.isFinite(over)) return;
          read++;
          deep = Math.max(deep, over);
          if (over > height / 2) half++;
          if (Number.isFinite(before?.[i])) jump = Math.max(jump, Math.abs(standing[i] - before[i]));
        });
        before = standing;
        if (deep > 1) under++;
        if (half) buried++;
      });
      const fly = (height, duration) => new Promise(resolve => viewer.camera.flyTo({ duration, complete: resolve, cancel: resolve,
        destination: C.Cartesian3.fromDegrees(-122.415, 37.7945 - height / 1e5, height + 60),
        orientation: { heading: 0, pitch: -0.72, roll: 0 }, easingFunction: C.EasingFunction.LINEAR_NONE }));
      for (const [height, seconds] of [[3000, 1], [1200, 2], [300, 2], [3000, 2]]) {
        await fly(height, seconds);
        await new Promise(resolve => setTimeout(resolve, 1200));
      }
      remove();
      return { frames, hidden, under, buried, jump, read };
    }""", key)
    page.screenshot(path=str(OUT / "buildings-while-zooming.jpg"), type="jpeg", quality=80)
    assert result["frames"] > 100 and result["read"] > 1000, result
    assert not result["hidden"] and not result["buried"], result
    # New terrain is on screen for a frame or two before the buildings have their new heights.
    assert result["under"] <= 12 and result["jump"] < 4, result
    assert not page.locator(".cesium-widget-errorPanel").count()
    return f"{result['frames']} frames of zooming: none buried, largest step {result['jump']:.1f} m"


@check
def building_heights_come_from_data(base, page, ctx):
    """Hyderabad's buildings were nearly all drawn 5 m tall: the street map's filler, taken for a height."""
    page.goto(f"{base}/?buildings=1&c=17.4150,78.4350,16.6,20,58", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=60000)
    page.wait_for_function("""() => { const tiles = [...window.earth.buildings.tiles.values()];
      return tiles.some(t => t.primitive?.show) && !tiles.some(t => t.status === "loading"); }""", timeout=90000)
    # Satellite heights that missed the first mesh replace it when they come.
    page.wait_for_function("""() => [...window.earth.buildings.tiles.values()].filter(t => t.primitive)
      .every(t => t.footprints.filter(f => !f.heightSource).length < t.footprints.length * 0.2)""", timeout=120000)
    found = page.evaluate("""() => {
      const tiles = [...window.earth.buildings.tiles.values()].filter(t => t.primitive), all = tiles.flatMap(t => t.footprints);
      const by = {}; for (const f of all) by[f.heightSource ?? "guess"] = (by[f.heightSource ?? "guess"] ?? 0) + 1;
      const heights = all.map(f => f.height).sort((a, b) => a - b);
      return { sources: [...new Set(tiles.map(t => t.source))], count: all.length, by,
        fives: all.filter(f => f.height === 5).length, middle: heights[heights.length >> 1], tall: heights[Math.floor(heights.length * 0.95)] };
    }""")
    page.screenshot(path=str(OUT / "building-heights-from-data.jpg"), type="jpeg", quality=80)
    assert found["sources"] == ["overture"] and found["count"] > 20000, found
    assert found["fives"] < found["count"] * 0.05, found
    assert 5 < found["middle"] < 30 and found["tall"] > found["middle"] * 1.5, found
    return f"{found['count']} buildings, middle height {found['middle']:.1f} m: " + ", ".join(f"{v} {k}" for k, v in found["by"].items())


@check
def street_buildings_on_uneven_terrain(base, page, ctx):
    page.goto(f"{base}/?buildings=1&c=17.3728,78.4845,16.8,0,55")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.evaluate("window.earth.ui.setBasemap('dark', false)")
    page.wait_for_function("""async () => {
      const {buildings, earth, Cesium} = window.earth;
      const eye = earth.viewer.camera.positionCartographic;
      if (!(eye.height > earth.globe.getHeight(eye)) || !earth.globe._surface._tilesToRender.length) return false;
      const tile = buildings.tiles.get("11763/7388");
      if (!tile?.street || !tile.primitive?.show || !tile.primitive.ready ||
          tile.painting || tile.ground?.length < 9000) return false;
      const {gridSampler, uvOf} = await import("/static/earth/building-mesh.js");
      const sample = gridSampler(tile.ground);
      return [[78.48444, 17.37196], [78.48410, 17.37162], [78.48547, 17.37196]].every(([lon, lat]) => {
        const height = earth.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
        return Number.isFinite(height) && Math.abs(height - sample(...uvOf(tile.x, tile.y, lon, lat))) < 2;
      });
    }""", timeout=60000)
    page.screenshot(path=str(OUT / "malakpet-building-foundations.png"))
    assert not page.locator(".cesium-widget-errorPanel").count()
    return "Malakpet building foundations match the drawn terrain at known problem points"


@check
def overture_buildings(base, page, ctx):
    # Hyderabad, where OpenStreetMap footprints are thin and Overture fills in.
    request = urllib.request.Request(base + "/api/v1/buildings/overture/14/11761/7493")
    with urllib.request.urlopen(request, timeout=90) as response:
        body = response.read()
        assert response.status in (200, 204), response.status
        assert "Overture" in (response.headers.get("X-Attribution") or ""), dict(response.headers)
    page.goto(base + "/?c=17.4440,78.4493,16,0,55")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    # Hyderabad's ground is ~540 m up: a view link must start above it, not under the terrain.
    clearance = page.evaluate("""() => { const v = window.earth.earth.viewer, c = v.camera.positionCartographic;
      return c.height - (v.scene.globe.getHeight(c) ?? 0); }""")
    assert clearance > 50, f"camera {clearance:.0f} m above the ground"
    # Off by default (the sharp photo reads as 3D); the switch turns on generated facades.
    assert page.evaluate("() => window.earth.buildings.enabled") is False
    page.evaluate("() => window.earth.buildings.setEnabled(true)")
    page.wait_for_function("() => window.earth?.buildings?.count > 0", timeout=45000)
    facades = page.evaluate("""async () => {
      const b = await import('/static/earth/buildings.js');
      return [b.facadeStyle('apartments', 60, 900), b.facadeStyle('office', 120, 2000), b.facadeStyle('warehouse', 8, 9000),
              b.facadeStyle('house', 6, 120), b.facadeStyle('church', 20, 600)];
    }""")
    assert facades == [1, 2, 3, 0, 4], facades
    # Every tile in view is kept, and a few around it, but never without limit.
    page.wait_for_function("() => window.earth?.buildings?.count >= 6", timeout=60000)
    busy = page.evaluate("() => window.earth.buildings.tiles.size")
    assert busy <= 60, f"{busy} building tiles held: at most 60 should be kept"
    page.wait_for_timeout(4000)
    page.screenshot(path=str(OUT / "overture-buildings.jpg"), type="jpeg", quality=70)
    return f"Overture tile answered ({len(body):,} bytes) and buildings draw over Hyderabad"


@check
def procedural_residential_roofs(base, page, ctx):
    page.goto(base + "/?buildings=1&c=32.6594,-97.3831,16,25,47")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.evaluate("window.earth.ui.setBasemap('esri', false)")
    page.wait_for_function("""() => [...window.earth.buildings.tiles.values()].some((tile) =>
      tile.primitive?.ready && tile.primitive.show && tile.sourceName)""", timeout=45000)
    heights = page.evaluate("""async () => {
      const { Cesium } = window.earth;
      const { meshOf } = await import("/static/earth/buildings.js");
      const west = -97.39, east = -97.3899, south = 32.65, north = 32.6501;
      const ring = [west, south, east, south, east, north, west, north];
      const part = {ring, west, east, south, north, uv: [0.5, 0.5], base: 0, height: 8, tint: 0};
      const { geometry } = await meshOf([part], () => 110, () => false, (lon) => lon === west ? 98 : 112);
      return [0, 3, 6, 9].map((i) => Math.round(Cesium.Cartographic.fromCartesian(
        Cesium.Cartesian3.fromArray(geometry.attributes.position.values, i)).height));
    }""")
    assert heights == [90, 104, 121, 121], heights  # walls reach 8 m below the lowest ground
    page.evaluate("""() => {
      const { Cesium, earth } = window.earth;
      earth.viewer.clock.currentTime = Cesium.JulianDate.fromIso8601("2026-12-11T18:00:00Z");
      earth.viewer.clock.clockStep = Cesium.ClockStep.SYSTEM_CLOCK_MULTIPLIER;
      earth.viewer.clock.shouldAnimate = false;
      earth.scene.requestRender();
    }""")
    page.screenshot(path=str(OUT / "procedural-residential-roofs.jpg"), type="jpeg", quality=88)
    return "the imagery view draws OpenStreetMap buildings and synthetic wall bases reach the ground on a slope"


@check
def building_street_address(base, page, ctx):
    path = "**/api/v1/places/reverse?*"
    candidates = [
        {"geometry": {"coordinates": [-97.3302, 32.75]},
         "properties": {"address": "10 Main Street", "street": "Main Street"}},
        {"geometry": {"coordinates": [-97.33, 32.75]},
         "properties": {"address": "12 Main Street", "street": "Main Street", "subtitle": "Fort Worth, Texas"}},
    ]

    delayed = []

    def addresses(route):
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(route.request.url).query)
        lon, source = query["lon"][0], query["source"][0]
        if lon == "-97.33000" and source == "overture":
            delayed.append(route)
            return
        route.fulfill(json=candidates[:1] if lon in ("-97.33000", "-97.32999") else [])

    page.route(path, addresses)
    try:
        page.goto(base + "/?c=32.75,-97.33,16,0,35", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        # Keep the address test independent of remote building tiles and terrain.
        page.evaluate("""() => {
          const { earth: { scene }, Cesium } = window.earth;
          const west = -97.33005, east = -97.32995, south = 32.74995, north = 32.75005;
          const footprint = { west, east, south, north, height: 14, name: "Building #123",
            ring: [west, south, east, south, east, north, west, north] };
          const pick = scene.pick, pickPosition = scene.pickPosition;
          window.mockBuilding = (offset) => {
            scene.pick = () => ({ id: { kind: "building", tile: { footprints: [footprint] } } });
            scene.pickPosition = () => Cesium.Cartesian3.fromDegrees(-97.33 + offset, 32.75);
          };
          window.restoreBuildingPick = () => { scene.pick = pick; scene.pickPosition = pickPosition; };
          window.mockBuilding(0);
        }""")
        page.mouse.click(720, 450)
        panel = page.locator(".info-panel")
        panel.get_by_role("heading", name="Near 10 Main Street", exact=True).wait_for()
        with page.expect_request_finished(lambda request: "source=overture" in request.url):
            delayed.pop().fulfill(json=candidates[1:])
        panel.get_by_role("heading", name="12 Main Street", exact=True).wait_for()
        panel.get_by_text("Fort Worth, Texas", exact=True).wait_for()
        page.screenshot(path=str(OUT / "building-street-address.jpg"), type="jpeg", quality=85)
        page.evaluate("window.mockBuilding(0.00001)")
        page.mouse.click(715, 445)
        panel.get_by_role("heading", name="Near 10 Main Street", exact=True).wait_for()
        panel.get_by_text("Nearest mapped address", exact=True).wait_for()
        page.evaluate("window.mockBuilding(0.00002)")
        page.mouse.click(710, 440)
        panel.get_by_role("heading", name="32.75000, -97.32998", exact=True).wait_for()
        panel.get_by_text("Street address unavailable", exact=True).wait_for()
        page.evaluate("window.restoreBuildingPick()")
        panel.get_by_role("button", name="Close", exact=True).click()
    finally:
        page.unroute(path, addresses)
    return "the first source updates the card immediately, and the delayed exact address replaces the nearby result"


@check
def fleet_models(base, page, ctx):
    # Panopta's life-size models: type tables load and pick the right model per vehicle.
    picks = page.evaluate("""async () => {
      const fs = await import('/static/earth/fleetset.js');
      if (!await fs.loadFleetSet()) return null;
      const a320 = fs.aircraftSpec('A320'), r = (s) => s?.model;
      // The file itself is looked at: an answer that is sent compressed names no length.
      const file = await fetch(a320.url).then((x) => x.ok ? x.arrayBuffer() : new ArrayBuffer(0));
      const glb = new TextDecoder().decode(file.slice(0, 4)) === 'glTF' ? file.byteLength : 0;
      return { a320: r(a320), a320len: a320.length, glb, wide: r(fs.aircraftSpec('', 'A5')), heli: r(fs.aircraftSpec('R44')),
               fire: r(fs.aircraftSpec('ZVEH', '', 'FIRE12')), tanker: r(fs.vesselSpec('Tanker', 250)),
               buoy: r(fs.vesselSpec('Cardinal Mark N')), unknown: r(fs.vesselSpec(undefined, 600)),
               bus: r(fs.transitSpec({ mode: 'bus' })), tram: r(fs.transitSpec({ routeType: 0 })) };
    }""")
    assert picks, "fleet tables did not load"
    assert picks["a320"] == "a320" and abs(picks["a320len"] - 37.57) < 0.1 and picks["glb"] > 1000, picks
    assert picks["wide"] == "777" and picks["heli"] == "robinson-r44" and picks["fire"] == "fire-truck", picks
    assert picks["tanker"] == "tanker" and picks["buoy"] == "cardinal-north" and picks["unknown"] == "generic-vessel", picks
    assert picks["bus"] == "city-bus" and picks["tram"] == "tram", picks
    return "fleet set loads; A320, 777 by category, R44, fire truck, tanker, cardinal buoy, bus and tram resolve"


@check
def smart_layers(base, page, ctx):
    # The planner picks layers by camera band and coverage, honours locks, and the switch drives the globe.
    page.goto(f"{base}/?c=20,0,2,0,0", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.smart && window.earth.layers.states.length > 0", timeout=60000)
    plan = page.evaluate("""async () => {
      const s = await import('/static/earth/smart.js');
      const ids = (r) => r.enable.slice().sort();
      const helsinki = { lat: 60.17, lon: 24.94 }, denver = { lat: 39.74, lon: -104.99 };
      return {
        bands: [s.bandFor(2e7), s.bandFor(1e6), s.bandFor(3000)],
        hysteresis: s.nextBand(2, 2.5e6),
        globe: ids(s.plan({ band: 0, lookAt: helsinki })),
        countryUS: ids(s.plan({ band: 2, lookAt: denver })),
        district: ids(s.plan({ band: 6, lookAt: helsinki, includeLongDwell: true })),
        locked: ids(s.plan({ band: 0, lookAt: helsinki, lockedOff: new Set(['flights']) })),
        retire: s.plan({ band: 6, lookAt: helsinki, auto: new Set(['satellites']) }).retire,
        capped: s.plan({ band: 6, lookAt: helsinki, includeLongDwell: true, profile: 'constrained' }).enable.length,
      };
    }""")
    assert plan["bands"] == [0, 2, 6] and plan["hysteresis"] == 2, plan
    assert plan["globe"] == ["active-fires", "cyclone-forecasts", "flights", "military-flights", "satellites"], plan
    assert "rain-radar" in plan["countryUS"] and "fire-perimeters" in plan["countryUS"] and "baltic-ais" not in plan["countryUS"], plan
    assert {"finland-cameras", "finland-traffic", "baltic-ais", "bikeshare"} <= set(plan["district"]), plan
    assert "norway-cameras" not in plan["district"] and "london-cameras" not in plan["district"], plan
    assert "flights" not in plan["locked"] and plan["retire"] == ["satellites"] and plan["capped"] <= 6, plan
    page.evaluate("window.earth.smart.setEnabled(true)")
    page.wait_for_function("window.earth.smart.owned.includes('flights')", timeout=20000)
    owned = page.evaluate("window.earth.smart.owned")
    page.evaluate("window.earth.smart.setEnabled(false)")
    assert page.evaluate("window.earth.layers.active().length") == 0, "turning Smart layers off leaves layers on"
    return f"bands, coverage, locks, cap and retirement plan right; globe view turned on {len(owned)} layers and off again"


@check
def geo_import(base, page, ctx):
    # GPX, KML (with a network link that must never be fetched) and GeoJSON import in the browser; a bad file is refused.
    page.goto(f"{base}/?c=48.858,2.30,13,0,0", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.imports", timeout=60000)
    result = page.evaluate("""async () => {
      const gpx = `<?xml version="1.0"?><gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="48.8584" lon="2.2945"><name>Tower</name></wpt>
        <trk><name>Walk</name><trkseg><trkpt lat="48.8584" lon="2.2945"/><trkpt lat="48.8606" lon="2.3036"/></trkseg></trk></gpx>`;
      const kml = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>
        <NetworkLink><Link><href>https://example.invalid/evil.kml</href></Link></NetworkLink>
        <Placemark><name>Field</name><ExtendedData><Data name="Area"><value>24 ha</value></Data></ExtendedData>
        <Polygon><outerBoundaryIs><LinearRing><coordinates>2.2945,48.858 2.301,48.853 2.304,48.8545 2.2945,48.858</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
        </Document></kml>`;
      const geo = JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", properties: { name: "Louvre" }, geometry: { type: "Point", coordinates: [2.3376, 48.8606] } }] });
      const files = [new File([gpx], "walk.gpx"), new File([kml], "field.kml"), new File([geo], "stops.geojson"), new File(['{"a":1}'], "bad.json")];
      const added = await window.earth.imports.add(files);
      const remote = performance.getEntriesByType("resource").some((entry) => entry.name.includes("example.invalid"));
      const kmlFeature = added.find((entry) => entry.format === "kml");
      const list = window.earth.imports.files.map((file) => `${file.format}:${file.count}`);
      for (const file of window.earth.imports.files) window.earth.imports.remove(file.id);
      return { list, remote, left: window.earth.imports.files.length, toast: document.querySelector("#toasts")?.textContent ?? "" };
    }""")
    assert result["list"] == ["gpx:2", "kml:1", "geojson:1"], result
    assert not result["remote"] and result["left"] == 0 and "holds no GeoJSON" in result["toast"], result
    return "GPX, KML and GeoJSON drawn, remote KML link ignored, bad JSON refused, files removed"


@check
def landmark_roofs(base, page, ctx):
    # Every roof shape builds a mesh whose indices stay inside its vertices, and mapped landmarks replace
    # the flat block under them.
    page.goto(f"{base}/", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.buildings", timeout=60000)
    result = page.evaluate("""async () => {
      const b = await import('/static/earth/buildings.js');
      const box = (lon, lat, d = 0.0002) => [[lon, lat], [lon + d * 2, lat], [lon + d * 2, lat + d], [lon, lat + d]];
      const shapes = ['dome', 'onion', 'pyramidal', 'gabled', 'hipped', 'skillion', 'flat', 'butterfly'];
      const items = shapes.map((shape, i) => ({ id: i + 1, ring: box(2.29 + i * 0.001, 48.85), roof_shape: shape, height: 20, roof_height: shape === 'flat' ? null : 6,
        roof_colour: shape === 'gabled' ? '#a0522d' : null, name: shape }));
      const parts = b.landmarkParts(8296, 5636, items);
      const out = {};
      for (const part of parts) {
        const mesh = await b.meshOf([part], () => 30, () => false);
        const idx = mesh.geometry.indices, n = mesh.geometry.attributes.position.values.length / 3;
        out[part.name] = { tris: idx.length / 3, ok: idx.every((i) => i < n), roof: mesh.footprints[0].roof };
      }
      const flatBlock = { ring: box(2.29, 48.85).flat(), west: 2.29, south: 48.85, east: 2.2904, north: 48.8502, height: 15, base: 0, uv: [0, 0], tint: 1 };
      const kept = b.withoutCovered([flatBlock], parts).length;
      return { out, kept, kinds: ['round', 'half-hipped', 'lean_to', 'weird'].map(b.roofKind) };
    }""")
    out = result["out"]
    assert all(v["ok"] and v["tris"] > 0 for v in out.values()), out
    assert out["dome"]["tris"] > out["flat"]["tris"] and out["gabled"]["roof"] == "gabled" and out["butterfly"]["roof"] is None, out
    assert result["kept"] == 0 and result["kinds"] == ["dome", "hipped", "skillion", "flat"], result
    return "dome, onion, pyramid, gabled, hipped and skillion roofs mesh cleanly; landmarks replace the flat block"


@check
def procedural_city_detail(base, page, ctx):
    page.goto(base + "/?buildings=1&c=40.712,-74.009,15,35,55")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("""() => {
      return [...window.earth.buildings.tiles.values()].some(tile =>
        tile.primitive?.ready && tile.primitive.show && tile.footprints?.length);

    }""", timeout=60000)
    geometry = page.evaluate("""async () => {
      const { Cesium } = window.earth;
      const { meshOf } = await import('/static/earth/buildings.js');
      const ring = [0, 0, .001, 0, .001, .001, 0, .001];
      const hole = [.0003, .0003, .0003, .0007, .0007, .0007, .0007, .0003];
      const reports = [];
      for (const kind of ['flat', 'gabled', 'hipped']) {
        const mesh = await meshOf([{ ring, holes: [hole], height: 24, tint: 1, base: 0, uv: [.5, .5],
          colour: '#28323c', roofColour: '#783c28',
          roof: kind === 'flat' ? null : { kind, height: 6, orientation: 'across' } }], () => 0, () => false);
        const positions = mesh.geometry.attributes.position.values;
        // One colour for all: the roof is what has no corner at the foot of a wall.
        const high = j => Cesium.Cartographic.fromCartesian(new Cesium.Cartesian3(positions[j*3], positions[j*3+1], positions[j*3+2])).height > 1;
        const indices = mesh.geometry.indices;
        let tops = 0, invalid = 0;
        for (let i = 0; i < indices.length; i += 3) {
          const tri = [indices[i], indices[i+1], indices[i+2]];
          if (!tri.every(high)) continue;
          const point = new Cesium.Cartesian3(...[0,1,2].map(axis => tri.reduce((sum, j) => sum + positions[j*3+axis], 0)/3));
          const location = Cesium.Cartographic.fromCartesian(point);
          const lon = Cesium.Math.toDegrees(location.longitude), lat = Cesium.Math.toDegrees(location.latitude);
          tops++;
          if (lon > .000301 && lon < .000699 && lat > .000301 && lat < .000699) invalid++;
        }
        reports.push({ kind, tops, invalid, valid: indices.every(j => j < positions.length / 3),
          attributes: Object.keys(mesh.geometry.attributes) });
      }
      return reports;
    }""")
    assert all(row["tops"] and row["valid"] and not row["invalid"]
               and row["attributes"] == ["position", "buildingFacts"] for row in geometry), geometry
    assert not page.locator(".cesium-widget-errorPanel").count()
    page.screenshot(path=str(OUT / "procedural-city-detail.jpg"), type="jpeg", quality=78)
    return "Manhattan draws its buildings; solid roof meshes preserve courtyard openings"


@check
def sphere_landmark_display(base, page, ctx):
    fetched = set()  # not from the page's own list, which ends at 250 files
    note = lambda response: fetched.add(response.url.rsplit("/", 1)[-1].split("?")[0])
    page.on("response", note)
    try:
        page.emulate_media(reduced_motion="no-preference")
        page.goto(f"{base}/?buildings=1&c=36.121244,-115.162067,15.4,35,0")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        sphere = """() => {
          const p = window.earth?.earth.scene.primitives;
          return p && Array.from({ length: p.length }, (_, i) => p.get(i)).find(model =>
            model.id?.properties?.title === "Sphere" && model.ready && model.show);
        }"""
        page.wait_for_function(f"() => Boolean(({sphere})()?.customShader)", timeout=55000)
        page.wait_for_function("""() => {
          const {earth, Cesium: C} = window.earth;
          return Number.isFinite(earth.globe.getHeight(C.Cartographic.fromDegrees(-115.162067, 36.121244)));
        }""")
        page.evaluate("""() => {
          const {earth, Cesium: C} = window.earth;
          const anchor = C.Cartographic.fromDegrees(-115.162067, 36.121244);
          const ground = earth.globe.getHeight(anchor);
          const camera = earth.viewer.camera;
          camera.lookAt(C.Cartesian3.fromDegrees(-115.162067, 36.121244, ground + 50),
            new C.HeadingPitchRange(C.Math.toRadians(35), C.Math.toRadians(-28), 285));
          camera.lookAtTransform(C.Matrix4.IDENTITY);
          earth.scene.requestRender();
        }""")
        seconds = f"() => ({sphere})()?.customShader.uniforms.u_seconds.value"
        page.wait_for_function(f"() => ({seconds})() > 0.5", timeout=12000)
        page.wait_for_function("""() => {
          const {scene} = window.earth.earth;
          if (!window.earth.Cesium.GroundPrimitive.supportsMaterials(scene)) return true;
          const ground = scene.groundPrimitives;
          return Array.from({length: ground.length}, (_, i) => ground.get(i)).some(primitive =>
            primitive.ready && primitive.show && Number.isFinite(primitive.appearance?.material?.uniforms?.strength));
        }""", timeout=9500)
        assert {"sphere-earth.jpg", "sphere-clouds.jpg"} <= fetched, fetched
        page.screenshot(path=str(OUT / "landmark-sphere.png"))
        before = page.evaluate(seconds)
        page.wait_for_function(f"(before) => ({seconds})() > before + 0.5", arg=before)
        page.emulate_media(reduced_motion="reduce")
        page.wait_for_function("matchMedia('(prefers-reduced-motion: reduce)').matches")
        frozen = page.evaluate(seconds)
        page.evaluate("window.earth.earth.viewer.render()")
        assert page.evaluate(seconds) == frozen
        page.evaluate("window.earth.buildings.setEnabled(false)")
        assert page.evaluate(f"() => !({sphere})()")
    finally:
        page.remove_listener("response", note)
        page.emulate_media(reduced_motion=None)
    return "the Sphere rotates Earth and clouds, casts ground glow, and respects reduced motion"


@check
def designed_buildings_and_night_lighting(base, page, ctx):
    page.goto(f"{base}/?buildings=1&c=39.77073,-86.1570453,16,25,0")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    courthouse = """() => {
      const p = window.earth?.earth.scene.primitives;
      return p && Array.from({length: p.length}, (_, i) => p.get(i))
        .find(model => model.id?.landmarkId === "indy-birch-bayh-federal-building" && model.ready && model.show);
    }"""
    page.wait_for_function(f"() => Boolean(({courthouse})()?.customShader)", timeout=35000)
    page.wait_for_function("""() => {
      const {earth, Cesium: C} = window.earth;
      return Number.isFinite(earth.globe.getHeight(C.Cartographic.fromDegrees(-86.1570453, 39.77073)));
    }""")
    page.evaluate("""() => {
      const {earth, Cesium: C} = window.earth;
      const lon = -86.1570453, lat = 39.77073;
      const ground = earth.globe.getHeight(C.Cartographic.fromDegrees(lon, lat)) ?? 0;
      const camera = earth.viewer.camera;
      camera.lookAt(C.Cartesian3.fromDegrees(lon, lat, ground + 12),
        new C.HeadingPitchRange(C.Math.toRadians(160), C.Math.toRadians(-58), 300));
      camera.lookAtTransform(C.Matrix4.IDENTITY);
      earth.scene.requestRender();
    }""")
    page.evaluate("window.earth.ui.setBasemap('dark', false)")
    page.wait_for_function(f"() => ({courthouse})()?.customShader.uniforms.u_night.value === 1")
    page.wait_for_function("window.earth.buildings.count > 0", timeout=45000)
    page.screenshot(path=str(OUT / "landmark-courthouse-dark.png"))
    assert not page.locator(".cesium-widget-errorPanel").count(), page.locator(".cesium-widget-errorPanel").all_inner_texts()
    page.evaluate("window.earth.ui.setBasemap('osm', false)")
    page.wait_for_function(f"() => ({courthouse})()?.customShader.uniforms.u_night.value === 0")
    page.screenshot(path=str(OUT / "landmark-courthouse-light.png"))
    assert page.evaluate("""async () => {
      const { createLandmarkLighting } = await import("/static/earth/landmark-lighting.js");
      const shaderFor = createLandmarkLighting(window.earth.earth);
      return shaderFor("unlit") === undefined && shaderFor("uplight") === undefined && shaderFor() === undefined;
    }""")
    measured = page.evaluate("""() => {
      const entries = performance.getEntriesByType('resource').filter(e => e.name.includes('/buildings/designed/model/'));
      return {count: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.encodedBodySize, 0)};
    }""")
    assert 0 < measured["count"] < 56 and 0 < measured["bytes"] <= 14 * 1024 ** 2, measured
    page.evaluate("window.earth.buildings.setEnabled(false)")
    assert page.evaluate(f"() => !({courthouse})()")
    return f"{measured['count']} nearby landmark GLBs transferred {measured['bytes']:,} body bytes; day/night and building visibility verified"


@check
def landmark_loading_accepts_a_cached_buildings_module(base, page, ctx):
    source = "**/static/earth/buildings.js"

    def cached_buildings(route):
        response = route.fetch()
        current = response.text()
        previous = current.replace("    canRefine: () => (!movingCamera || Boolean(preparing())) && !earth.lightDetail,\n", "")
        assert previous != current
        route.fulfill(response=response, body=previous)

    page.route(source, cached_buildings)
    try:
        page.goto(f"{base}/?buildings=1&c=48.8582685,2.2945138,15.4,270,50", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.wait_for_function("""() => {
          const { earth, buildings } = window.earth;
          const p = earth.scene.primitives;
          return buildings.count > 0 && Array.from({length: p.length}, (_, i) => p.get(i)).some(model =>
            model.id?.landmarkId === "eiffel-tower" && model.ready && model.show);
        }""", timeout=45000)
        assert not page.locator(".cesium-widget-errorPanel").count()
    finally:
        page.unroute(source)
    return "buildings and landmarks still render when the calling module lacks the optional refinement callback"


@check
def eiffel_replaces_generated_tower(base, page, ctx):
    page.goto(f"{base}/?buildings=0&c=48.8582685,2.2945138,15.4,270,50")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    eiffel = """() => {
      const p = window.earth.earth.scene.primitives;
      return Array.from({length: p.length}, (_, i) => p.get(i)).find(model =>
        model.id?.landmarkId === "eiffel-tower" && model.ready && model.show);
    }"""
    page.evaluate("""() => {
      const { earth, buildings, ui } = window.earth;
      ui.setBasemap("dark", false);
      window.eiffelReveal = {};
      const stop = earth.scene.preRender.addEventListener(() => {
        const batch = window.eiffelReveal;
        const at = performance.now();
        const tile = buildings.tiles.get("8296/5636");
        if (tile?.primitive?.show) batch.city ??= at;
        const models = earth.scene.primitives;
        for (let i = 0; i < models.length; i++) {
          const model = models.get(i);
          if (model.id?.landmarkId !== "eiffel-tower" || !model.ready) continue;
          batch.ready ??= at;
          if (model.show) {
            batch.landmark ??= at;
          }
        }
        if (batch.city && batch.landmark) stop();
      });
      buildings.setEnabled(true);
    }""")
    page.wait_for_function(f"() => ({eiffel})()?.customShader?.uniforms.u_night.value === 1", timeout=45000)
    page.wait_for_function("""async () => {
      const p = window.earth.earth.scene.primitives;
      const tile = Array.from({length: p.length}, (_, i) => p.get(i)).find(m => m.show && m.id?.tile?.key === "8296/5636");
      const parts = tile?.id.tile.footprints;
      if (!parts) return false;
      return parts.length > 15 && !parts.some(part => part.height > 45 &&
        part.west > 2.2933 && part.east < 2.2957 && part.south > 48.8574 && part.north < 48.8591);
    }""", timeout=30000)
    page.wait_for_function("window.eiffelReveal.city && window.eiffelReveal.landmark")
    timing = page.evaluate("window.eiffelReveal")
    assert timing["landmark"] >= timing["city"], timing
    if timing["ready"] < timing["city"]:
        assert timing["landmark"] == timing["city"], timing
    for distance in (650, 1700, 6500):
        page.evaluate("""(range) => {
          const { earth, Cesium: C } = window.earth;
          const { camera } = earth.viewer;
          const ground = earth.globe.getHeight(C.Cartographic.fromDegrees(2.2945138, 48.8582685)) ?? 35;
          camera.lookAt(C.Cartesian3.fromDegrees(2.2945138, 48.8582685, ground + 140),
            new C.HeadingPitchRange(C.Math.toRadians(260), C.Math.toRadians(-37), range));
          camera.lookAtTransform(C.Matrix4.IDENTITY);
          earth.scene.requestRender();
        }""", distance)
        page.wait_for_function(f"""() => {{
            const model = ({eiffel})();
            return model?.customShader?.uniforms.u_night.value === 1 &&
              model.customShader.fragmentShaderText.includes("attributes.floodlight");
        }}""", timeout=18000)
        page.screenshot(path=str(OUT / f"landmark-eiffel-{distance}.png"))
    page.wait_for_function("""() => {
      const {earth, buildings} = window.earth;
      return earth.viewer.camera.positionCartographic.height > 3500 &&
        !buildings.tiles.get("8296/5636")?.footprints?.some(part => part.height > 45 &&
          part.west > 2.2933 && part.east < 2.2957 && part.south > 48.8574 && part.north < 48.8591);
    }""")
    page.evaluate(f"() => {{ window.savedEiffel = ({eiffel})(); }}")
    page.evaluate("""() => {
      const { earth } = window.earth;
      earth.viewer.camera.lookLeft(0.15);
      earth.scene.requestRender();
    }""")
    page.wait_for_function(f"() => ({eiffel})() === window.savedEiffel && !window.savedEiffel.isDestroyed()")
    page.evaluate("""() => {
      const { earth, Cesium } = window.earth;
      earth.viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(2.2945138, 48.8582685, 7400) });
      earth.scene.requestRender();
    }""")
    page.wait_for_function(f"() => !({eiffel})()", timeout=10000)
    assert not page.locator(".cesium-widget-errorPanel").count()
    return "the replacement mask clears the Eiffel Tower's anonymous building parts and the model stays lit up close and from farther away"


@check
def landmark_model_refinement(base, page, ctx):
    for slug, title, position, tiers in (
        ("agra-taj-mahal", "Taj Mahal", "27.17502,78.04209,16.7,0,64", {"low", "detail"}),
        ("statue-of-liberty", "Statue of Liberty", "40.68925,-74.04455,16.1,315,65", {"low"}),
    ):
        assets = set()

        def observe(response):
            if response.ok and f"/buildings/designed/model/{slug}/" in response.url:
                assets.add(response.url.rsplit("/", 1)[-1])

        page.on("response", observe)
        try:
            page.goto(f"{base}/?buildings=1&c={position}", wait_until="domcontentloaded")
            page.locator("#splash").wait_for(state="detached", timeout=30000)
            if "detail" in tiers:
                page.evaluate("""() => {
                  const { earth, Cesium } = window.earth;
                  const { camera } = earth.viewer;
                  const lon = 78.04209, lat = 27.17502;
                  const ground = earth.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat)) ?? 165;
                  camera.lookAt(Cesium.Cartesian3.fromDegrees(lon, lat, ground + 25),
                    new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-64), 160));
                  camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
                  earth.scene.requestRender();
                }""")
            page.wait_for_function("""([id, name, tier]) => {
              const p = window.earth?.earth.scene.primitives;
              return p && Array.from({length: p.length}, (_, i) => p.get(i)).some(model =>
                model.ready && model.show && model.id?.landmarkId === id && model.id.properties.title === name &&
                model.id.lod === tier && model.id.properties.Source.startsWith("Landmarks") &&
                model.customShader?.uniforms.u_night);
            }""", arg=[slug, title, "detail" if "detail" in tiers else "low"], timeout=55000)
            assert assets == {f"{tier}.glb" for tier in tiers}, assets
            assert not page.locator(".cesium-widget-errorPanel").count()
            page.screenshot(path=str(OUT / f"landmark-{slug}-close.jpg"), type="jpeg", quality=82)
            if slug == "statue-of-liberty":
                point = page.evaluate("""() => {
                  const { earth, Cesium } = window.earth;
                  const { scene, viewer } = earth;
                  const models = scene.primitives;
                  const statue = Array.from({length: models.length}, (_, i) => models.get(i)).find(model =>
                    model.ready && model.id?.landmarkId === "statue-of-liberty");
                  const { x, y } = Cesium.SceneTransforms.worldToWindowCoordinates(scene, statue.boundingSphere.center);
                  const eye = Cesium.Cartesian3.distance(viewer.camera.positionWC, statue.boundingSphere.center);
                  window.libertyZooms = 0;
                  earth.zoomSettled.addEventListener(() => window.libertyZooms++);
                  return { x, y, eye };
                }""")
                page.mouse.move(point["x"], point["y"])
                for count in range(1, 6):
                    page.mouse.wheel(0, -370)
                    page.wait_for_function("count => window.libertyZooms >= count", arg=count, timeout=6000)
                assert page.evaluate("""({x, y, eye}) => {
                  const { earth, Cesium } = window.earth;
                  const pick = earth.scene.pick(new Cesium.Cartesian2(x, y), 1, 1);
                  return pick?.id?.landmarkId === "statue-of-liberty" && Cesium.Cartesian3.distance(
                    earth.viewer.camera.positionWC, pick.primitive.boundingSphere.center) < eye * 0.3;
                }""", point), "close zoom moved the camera through the Statue of Liberty"
            page.evaluate("window.earth.buildings.setEnabled(false)")
            assert page.evaluate("""(id) => {
              const p = window.earth.earth.scene.primitives;
              return Array.from({length: p.length}, (_, i) => p.get(i))
                .every(model => model.id?.landmarkId !== id || !model.show);
            }""", slug)
        finally:
            page.remove_listener("response", observe)
    return "both models use Landmarks, the Taj Mahal refines, and close zoom keeps the statue visible"


@check
def shortcuts(base, page, ctx):
    page.goto(f"{base}/?c=51.5,-0.12,11,0,0", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.shortcuts", timeout=60000)
    page.locator("#viewer").click(position={"x": 400, "y": 300})
    page.keyboard.press("?")
    page.locator(".shortcut-sheet").wait_for(state="visible")
    page.screenshot(path=str(OUT / "shortcuts.jpg"), type="jpeg", quality=80)
    rows = page.locator(".shortcut-grid dd").count()
    page.keyboard.press("Escape")
    page.locator(".shortcut-sheet").wait_for(state="hidden")
    result = page.evaluate("""async () => {
      const w = window.earth, key = (k, o = {}) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...o }));
      const ids = () => w.layers.active().map((s) => s.layer.id);
      const r = {};
      key('3'); r.style = w.optics.mode; key('1');
      key('w'); r.wind = w.weather.wind; key('w');
      key('f'); r.drawer = !document.querySelector('#drawer').hidden; key('f');
      key('c'); r.cams = ids().filter((i) => i.endsWith('-cameras')); key('c'); r.camsAfter = ids().filter((i) => i.endsWith('-cameras')).length;
      key('v'); r.clean = document.body.classList.contains('is-clean'); key('v');
      key('N', { shiftKey: true }); r.lock = w.shortcuts.northLocked; key('N', { shiftKey: true });
      const input = document.querySelector('#search-input'); input.focus();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', bubbles: true })); r.typing = document.body.classList.contains('is-clean'); input.blur();
      return r;
    }""")
    assert rows >= 20 and result["style"] == "nvg" and result["wind"] and result["drawer"], (rows, result)
    assert result["cams"] == ["london-cameras"] and result["camsAfter"] == 0, result
    assert result["clean"] and result["lock"] and not result["typing"], result
    return f"? lists {rows} shortcuts; styles, wind, drawer, London cameras, clean view and north lock all toggle; typing is left alone"


@check
def boxes_hold_what_is_in_them(base, page, ctx):
    # Nothing sticks out of a panel, card or bar, and each one's × is in its top right corner (scripts/boxes.py).
    import boxes
    page.goto(f"{base}/?buildings=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("window.earth?.clockUI && window.earth.ui.sidebar")

    def look(name, selector):
        if name == "time, in the past":
            page.screenshot(path=str(OUT / f"time-box-{page.viewport_size['width']}.jpg"), type="jpeg", quality=85)
    before, faults = page.viewport_size, []
    try:
        for width, height in ((1440, 860), (1100, 680)):
            faults += [f"{width} wide, {fault}" for fault in boxes.faults(page, width, height, look)]
    finally:
        page.set_viewport_size(before)
    assert not faults, faults
    return f"{len(boxes.BOXES)} boxes, every tool and every panel hold their contents at two window sizes; each × is top right"


@check
def every_control_is_named(base, page, ctx):
    """Every control on screen carries its control-catalog name, in the sidebar and the panels people open."""
    find_unnamed = """async () => {
      const { BY_ID } = await import('/static/earth/control-catalog.js');
      const seen = new Set(), unnamed = [], unknown = [];
      for (const node of document.querySelectorAll('button, input, select, textarea, summary')) {
        if (node.closest('.cesium-widget, .cesium-viewer-bottom, [hidden]') || !node.getClientRects().length) continue;
        const id = node.dataset.control;
        if (!id) unnamed.push((node.getAttribute('aria-label') || node.title || node.textContent || node.className).trim().slice(0, 40));
        else if (!BY_ID.has(id)) unknown.push(id);
        else seen.add(id);
      }
      return { seen: [...seen], unnamed, unknown };
    }"""
    panels = ["active", "context", "navigate", "globe", "imagery", "library", "workflows", "keys"]
    seen = set()
    page.goto(f"{base}/?c=51.5,-0.12,11,0,0", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.clockUI && window.earth.ui.sidebar", timeout=60000)

    def look(where):
        page.wait_for_timeout(300)
        found = page.evaluate(find_unnamed)
        assert not found["unnamed"] and not found["unknown"], (where, found["unnamed"][:8], found["unknown"][:8])
        seen.update(found["seen"])

    look("layers")
    tools = page.evaluate("window.earth.ui.tools.map((tool) => tool.id)")
    for tool in tools:
        page.evaluate("(id) => { window.earth.ui.sidebar.openTool(id); }", tool)
        look(tool)
    page.locator('[data-tab="tools"]').click()
    look("tools menu")
    page.evaluate("() => window.earth.clockUI.open?.()")
    for panel in panels:
        page.evaluate(f"() => {{ window.earth.ui.close(); window.earth.ui.toggle({panel!r}); }}")
        look(panel)
    assert len(seen) >= 60, sorted(seen)
    return f"{len(seen)} kinds of control on screen across the sidebar, {len(tools)} tools, {len(panels)} panels and the timeline; all named in the catalog"


@check
def satellite_swath(base, page, ctx):
    page.goto(f"{base}/?c=20,0,2,0,0", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.space", timeout=60000)
    result = page.evaluate("""async () => {
      const s = await import('/static/earth/swath.js');
      const pushbroom = s.viewStrips({ view: 'strip', swathKm: 185 }, 705);
      const agile = s.viewStrips({ view: 'agile', swathKm: 13, tiltDeg: 30 }, 617);
      const radar = s.viewStrips({ view: 'side', swathKm: 250, sides: 'right',
        reachDeg: [20, 46], stripDeg: [29.1, 46] }, 693);
      const track = Array.from({ length: 20 }, (_, i) => [10 + i * 0.5, 40 + i * 2, 700, i * 30]);
      const rings = s.stripOutlines(track, { fromKm: -50, toKm: 50 });
      const data = await fetch('/api/v1/satellites/39084/orbit').then((r) => r.ok ? r.json() : null);
      return { pushbroom, agileReach: agile.reach[0]?.toKm, radar, rings: rings.length, ringPoints: rings[0]?.length,
        sensor: data?.sensor?.id ?? null, track: data?.track?.length ?? 0 };
    }""")
    assert result["pushbroom"]["swath"] == [{"fromKm": -92.5, "toKm": 92.5}] and 340 < result["agileReach"] < 380, result
    assert result["radar"]["swath"] and result["radar"]["swath"][0]["fromKm"] > 0 and result["radar"]["reach"][0]["fromKm"] > 0, result
    assert result["rings"] == 1 and result["ringPoints"] == 41, result
    if result["track"]:
        assert result["sensor"] == "landsat" and result["track"] > 200, result
    return f"strip, agile and radar bands correct; Landsat orbit {'with' if result['track'] else 'without (no elements offline)'} its sensor"


@check
def iss_telemetry(base, page, ctx):
    page.goto(f"{base}/?c=20,0,2,0,0", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.layers?.states?.length > 0", timeout=60000)
    answer = page.evaluate("fetch('/api/v1/iss/telemetry').then((r) => r.json())")
    result = page.evaluate("""async () => {
      const w = window.earth;
      const feature = { type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] },
        properties: { title: 'ISS (ZARYA)', 'NORAD ID': 25544, 'Altitude (km)': 415 } };
      const layer = w.layers.catalog.find((l) => l.id === 'sat-stations');
      w.select({ kind: 'satellite', feature, layer, key: '25544' });
      await new Promise((r) => setTimeout(r, 600));
      const button = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Live telemetry');
      button?.click();
      await new Promise((r) => setTimeout(r, 1500));
      const panel = document.querySelector('.iss-telemetry');
      return { button: !!button, shown: panel && !panel.hidden, text: panel?.innerText ?? '' };
    }""")
    assert result["button"] and result["shown"], result
    if answer.get("configured"):
        assert answer["status"] in ("live", "no-signal", "connecting", "reconnecting"), answer
        return f"relay on: {answer['status']}, {sum(len(r) for r in answer.get('groups', {}).values())} items"
    assert "ISS_TELEMETRY_ENABLED" in result["text"], result
    return "ISS card offers Live telemetry; relay off by default and the panel says how to enable it"


@check
def languages(base, page, ctx):
    page.goto(f"{base}/?c=20,0,2,0,0", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.layers?.states?.length > 0", timeout=60000)
    result = page.evaluate("""async () => {
      const select = document.querySelector('.locale-picker');
      const options = [...select.options].map((o) => o.value);
      const seen = {};
      window.earth.ui.show('active');
      for (const lang of ['he', 'uk', 'zh-Hant', 'en']) {
        select.value = lang;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 2500));
        seen[lang] = { dir: document.documentElement.dir, panel: document.querySelector('.drawer-title').textContent };
      }
      const packs = await Promise.all(options.map((l) => fetch(`/static/earth/i18n/${l}.json`).then((r) => r.ok ? r.json() : null)));
      const size = (pack) => Object.keys(pack?.strings ?? pack ?? {}).length;
      return { options, seen, sizes: Object.fromEntries(options.map((l, i) => [l, size(packs[i])])) };
    }""")
    assert len(result["options"]) == 15, result["options"]
    assert result["seen"]["he"]["dir"] == "rtl" and result["seen"]["uk"]["dir"] == "ltr", result["seen"]
    assert result["seen"]["uk"]["panel"] != "On the map" and result["seen"]["zh-Hant"]["panel"] != "On the map", result["seen"]
    assert result["seen"]["en"]["panel"] == "On the map", result["seen"]
    assert not [l for l, n in result["sizes"].items() if n < 2], result["sizes"]
    return "15 languages; Hebrew right to left; Ukrainian and Traditional Chinese translated"


@check
def military_context(base, page, ctx):
    # Mid-Atlantic keeps the OpenStreetMap search small; the check is about the panel, ring and cohorts.
    page.goto(f"{base}/?c=20,0,2,0,0", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.awareness && window.earth.layers.states.length > 0", timeout=60000)
    result = page.evaluate("""async () => {
      const w = window.earth;
      w.awareness.open(() => ({ lat: 10, lon: -30, name: 'test point' }));
      for (let i = 0; i < 90 && document.querySelector('.awareness-summary').textContent.startsWith('Looking'); i++)
        await new Promise((r) => setTimeout(r, 1000));
      const panel = document.querySelector('.awareness-panel');
      const out = { shown: !panel.hidden, heads: [...panel.querySelectorAll('h4')].map((h) => h.textContent.trim()),
        summary: panel.querySelector('.awareness-summary').textContent, compass: !!panel.querySelector('.awareness-compass circle'),
        ring: w.earth.viewer.dataSources.getByName('military-context')[0]?.entities.values.length ?? 0 };
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
      out.closedByKey = panel.hidden;
      return out;
    }""")
    assert result["shown"] and len(result["heads"]) == 3, result
    assert result["compass"] and result["ring"] >= 1, result
    assert result["closedByKey"], result
    return f"three cohorts ({result['summary']}); ring and compass drawn; M closes it"


@check
def drone_airspace(base, page, ctx):
    page.goto(f"{base}/?c=20,0,2,0,0", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.droneCheck && window.earth.layers.states.length > 0", timeout=60000)
    check = page.evaluate("fetch('/api/v1/drone-airspace/check?lat=38.8977&lon=-77.0365').then((r) => r.json())")
    assert check["verdict"] == "no" and any("Washington DC" in r["title"] for r in check["rules"]), check
    result = page.evaluate("""async () => {
      const w = window.earth, C = w.Cesium;
      w.earth.viewer.camera.setView({ destination: C.Cartesian3.fromDegrees(-73.90, 40.76, 26000) });
      w.layers.setLayer('drone-airspace', true);
      for (let i = 0; i < 90 && !w.layers.features('drone-airspace').length; i++) await new Promise((r) => setTimeout(r, 1000));
      await new Promise((r) => setTimeout(r, 1500));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', bubbles: true }));
      for (let i = 0; i < 40 && /Checking|^$/.test(document.querySelector('.drone-verdict').textContent); i++) await new Promise((r) => setTimeout(r, 500));
      const st = w.layers.state('drone-airspace');
      return { features: w.layers.features('drone-airspace').length, ground: !!st.ground,
        verdict: document.querySelector('.drone-verdict').textContent, rules: document.querySelectorAll('.drone-rules li').length };
    }""")
    assert result["features"] > 100 and result["ground"], result
    assert result["rules"] >= 1 and "·" in result["verdict"], result
    page.screenshot(path=str(OUT / "drone-airspace.png"))
    return f"DC is a no-fly; NYC grid of {result['features']} cells drawn on the ground; U check: {result['verdict']}"


@check
def sea_marks_and_pistes(base, page, ctx):
    page.goto(f"{base}/?c=20,0,2,0,0", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.layers?.states?.length > 0", timeout=60000)
    result = page.evaluate("""async () => {
      const w = window.earth, C = w.Cesium, out = {};
      for (const [id, lon, lat] of [['sea-marks', 4.05, 51.97], ['ski-pistes', 7.75, 45.99]]) {
        w.earth.viewer.camera.setView({ destination: C.Cartesian3.fromDegrees(lon, lat, 15000) });
        w.layers.setLayer(id, true);
        await new Promise((r) => setTimeout(r, 6000));
        const layers = w.earth.viewer.imageryLayers;
        const mine = [...Array(layers.length).keys()].map((i) => layers.get(i)).find((l) => String(l.imageryProvider?.url ?? l.imageryProvider?._resource?.url ?? '').includes(id === 'sea-marks' ? 'openseamap' : 'opensnowmap'));
        out[id] = { drawn: !!mine && mine.show, credit: document.body.innerText.includes(id === 'sea-marks' ? 'OpenSeaMap' : 'opensnowmap') };
        w.layers.setLayer(id, false);
      }
      return out;
    }""")
    for id_, state in result.items():
        assert state["drawn"], (id_, result)
    tiles = page.evaluate("""Promise.all(['https://tiles.openseamap.org/seamark/12/2099/1351.png', 'https://tiles.opensnowmap.org/pistes/12/2136/1464.png']
      .map((u) => fetch(u).then((r) => r.status).catch(() => 0)))""")
    return f"both overlays drawn over Rotterdam and Zermatt; tile status {tiles}"


@check
def radio_tuner(base, page, ctx):
    page.goto(f"{base}/?layers=live-radio", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.radioTuner && window.earth.layers.states.length > 0", timeout=60000)
    rules = page.evaluate("""async () => {
      const { dialStations, tapeTicks } = await import('/static/earth/radiotuner.js');
      const f = (lon, lat, audio = true) => ({ geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { title: `${lon}`, ...(audio ? { 'Live audio': 'https://x/' } : {}) } });
      const list = [f(10, 50), f(9, 50), f(11, 50), f(40, 10), f(10.5, 50, false), f(179, 50), f(-179, 50)];
      const order = dialStations(list, { west: 0, south: 40, east: 20, north: 60 }, { lat: 50, lon: 10 }).map((x) => x.properties.title);
      const wrap = dialStations(list, { west: 170, south: 40, east: -170, north: 60 }, { lat: 50, lon: 180 }).map((x) => x.properties.title);
      const tape = tapeTicks(3.4, 10, 300);
      return { order, wrap, current: tape.ticks.find((t) => t.current).index };
    }""")
    assert rules == {"order": ["9", "10", "11"], "wrap": ["-179", "179"], "current": 3}, rules
    page.evaluate("window.earth.earth.flyTo({ lon: 13.4, lat: 52.5, height: 400000, pitch: -90, duration: 0 })")
    page.wait_for_function("window.earth.radioTuner.isOpen && window.earth.radioTuner.stations.length > 20", timeout=120000)
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    box = page.locator(".radio-dial").bounding_box()
    y = box["y"] + box["height"] / 2
    page.mouse.move(box["x"] + box["width"] - 20, y)
    page.mouse.down()
    page.mouse.move(box["x"] + box["width"] - 120, y, steps=8)
    page.mouse.up()
    try:
        page.wait_for_function("document.querySelector('.is-audio audio') && window.earth.radioTuner.tuned >= 0", timeout=20000)
    except Exception:
        raise AssertionError(page.evaluate("""([x, y]) => ({ index: window.earth.radioTuner.index, tuned: window.earth.radioTuner.tuned,
          audio: !!document.querySelector('.is-audio audio'), hit: document.elementFromPoint(x, y)?.outerHTML.slice(0, 120),
          rect: JSON.stringify(document.querySelector('.radio-dial').getBoundingClientRect()) })""", [box["x"] + box["width"] - 20, y]))
    result = page.evaluate("""() => ({ index: window.earth.radioTuner.index, tuned: window.earth.radioTuner.tuned,
      count: window.earth.radioTuner.stations.length, name: document.querySelector('.radio-name').textContent })""")
    assert result["index"] >= 4 and result["tuned"] == result["index"], result
    page.screenshot(path=str(OUT / "radio-tuner.png"))
    page.keyboard.press("]")
    page.wait_for_function(f"window.earth.radioTuner.tuned === {result['index'] + 1}", timeout=10000)
    page.evaluate("window.earth.layers.setLayer('live-radio', false); window.earth.info?.close?.()")
    page.wait_for_function("!window.earth.radioTuner.isOpen", timeout=5000)
    return f"{result['count']} stations on the dial; a drag tuned to #{result['index'] + 1} {result['name']!r} and ] stepped on"


@check
def cctv_gizmo(base, page, ctx):
    page.goto(f"{base}/?layers=hong-kong-cameras&c=22.2828,114.1575,15,0,50", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.viewshed?.gizmo && window.earth.layers.features('hong-kong-cameras').length > 0", timeout=60000)
    math = page.evaluate("""async () => {
      const g = await import('/static/earth/cctvgizmo.js');
      const o = { x: 0, y: 0, z: 10 }, down = { x: 0, y: 0, z: -1 };
      return { axis: g.placeAlong({ x: 5, y: -10, z: 3 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }),
        hit: g.meetPlane(o, down, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }),
        grazing: g.meetPlane(o, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }),
        behind: g.meetPlane(o, { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }),
        bearing: g.bearingOf(-1, 0), wrap: g.turnBetween(350, 10) };
    }""")
    assert math == {"axis": 5, "hit": {"x": 0, "y": 0, "z": 0}, "grazing": None, "behind": None, "bearing": 270, "wrap": 20}, math
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.evaluate("""() => { localStorage.removeItem('panopta.earth.aim');
      const st = window.earth.layers.state('hong-kong-cameras'); const f = st.features[0];
      window.earth.select({ layer: st.layer, feature: f, kind: 'feature', key: f.properties.title }); }""")
    page.wait_for_function("window.earth.viewshed.current?.apex", timeout=20000)
    page.locator(".viewshed-controls button", has_text="Adjust in 3D").click()
    page.wait_for_function("window.earth.viewshed.gizmo.active && window.earth.viewshed.gizmo.parts.length >= 13", timeout=10000)
    page.wait_for_timeout(3500)  # the camera flies to a three-quarter view of the camera

    def drag(part, dx, dy):
        at = page.evaluate(f"window.earth.viewshed.gizmo.screenOf('{part}')")
        assert at and 0 < at["x"] < 1440 and 0 < at["y"] < 900, (part, at)
        page.mouse.move(at["x"], at["y"])
        page.wait_for_timeout(150)
        page.mouse.down()
        page.mouse.move(at["x"] + dx, at["y"] + dy, steps=10)
        page.mouse.up()
        page.wait_for_timeout(400)

    view = "(() => { const c = window.earth.earth.viewer.camera.positionWC; return [c.x, c.y, c.z]; })()"
    before = page.evaluate(view)
    drag("heading", -160, -20)
    after = page.evaluate("({ aim: window.earth.viewshed.current.aim, slider: document.querySelector('.viewshed-controls input[aria-label=\"Heading\"]').value })")
    moved = max(abs(a - b) for a, b in zip(before, page.evaluate(view)))
    assert after["aim"]["heading"] != 0 and after["slider"] == str(after["aim"]["heading"]) and moved < 0.5, (after, moved)
    drag("up", 0, -40)
    mast = page.evaluate("window.earth.viewshed.current.aim.mast")
    assert mast > 10, mast
    saved = page.evaluate("Object.values(JSON.parse(localStorage.getItem('panopta.earth.aim')))[0]")
    assert saved["heading"] == after["aim"]["heading"] and saved["mast"] == mast, saved
    page.screenshot(path=str(OUT / "cctv-gizmo.png"))
    page.locator(".viewshed-controls button", has_text="Reset").click()
    reset = page.evaluate("window.earth.viewshed.current.aim")
    assert reset["heading"] == 0 and reset["mast"] == 9 and reset["offsetEast"] == 0, reset
    page.evaluate("window.earth.info?.close?.(); window.earth.viewshed.clear(); window.earth.layers.setLayer('hong-kong-cameras', false)")
    return f"heading dragged to {after['aim']['heading']}° (view still), mast raised to {mast} m, saved, Reset restores"



@check
def cyber_sonar(base, page, ctx):
    page.goto(f"{base}/?layers=flights", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("window.earth.layers.state('flights')?.features?.length > 100", timeout=60000)
    maths = page.evaluate("""async () => {
      const m = await import('/static/earth/sonar.js');
      return { period: m.SONAR_PERIOD_MS, quarter: m.sonarAngle(1300), fresh: m.contactGlow(0, -50, 0, 200), later: m.contactGlow(0, -50, 2600, 200), outside: m.contactGlow(0, -500, 0, 200) };
    }""")
    assert maths["period"] == 5200 and abs(maths["quarter"] - 90) < 0.01, maths
    assert maths["fresh"] > 0.95 and maths["later"] < maths["fresh"] and maths["outside"] == 0, maths
    page.evaluate("window.earth.sonar.set(true)")
    page.wait_for_timeout(1500)
    first = page.evaluate("document.querySelector('.sonar-overlay').dataset.angle")
    page.wait_for_timeout(1300)
    state = page.evaluate("({ on: window.earth.sonar.on, contacts: window.earth.sonar.contacts, angle: document.querySelector('.sonar-overlay').dataset.angle, visible: !document.querySelector('.sonar-overlay').hidden })")
    turned = (float(state["angle"]) - float(first)) % 360
    assert state["on"] and state["visible"] and state["contacts"] > 100 and 60 < turned < 120, (first, state)
    page.screenshot(path=str(OUT / "cyber-sonar.jpg"), type="jpeg", quality=80)
    page.keyboard.press("s")
    assert page.evaluate("!window.earth.sonar.on && document.querySelector('.sonar-overlay').hidden")
    # Reduced motion: rings and contacts, no turning beam.
    page.emulate_media(reduced_motion="reduce")
    page.evaluate("window.earth.sonar.set(true)")
    page.wait_for_timeout(600)
    still = page.evaluate("document.querySelector('.sonar-overlay').dataset.angle")
    page.evaluate("window.earth.sonar.set(false)")
    page.emulate_media(reduced_motion="no-preference")
    assert still == "", still
    return f"sweep turns {turned:.0f}° in 1.3 s over {state['contacts']} contacts; S toggles; still under reduced motion"


@check
def ghostmaps(base, page, ctx):
    status, catalog = api(base, "/api/v1/layers")
    ghost = {layer["id"]: layer for layer in catalog if layer["id"].startswith("ghostmaps-")}
    assert status == 200 and len(ghost) >= 5, ghost.keys()
    assert all("non-commercial" in layer["access"] and "CC BY-NC-SA" in " ".join(s["name"] for s in layer["sources"]) for layer in ghost.values())
    status, data = api(base, "/api/v1/layers/ghostmaps-yemen-flot/features")
    assert status == 200 and data["features"] and "CC BY-NC-SA 4.0" in data["note"], (status, str(data)[:300])
    assert any(f["geometry"]["type"] in ("Polygon", "MultiPolygon") for f in data["features"])
    status, kinetic = api(base, "/api/v1/layers/ghostmaps-iran-kinetic/features")
    assert status == 200 and len(kinetic["features"]) > 100
    sample = kinetic["features"][-1]["properties"]
    assert sample["title"] and "Color" in sample and not any(key.endswith("SHAPE") for key in sample), sample
    return f"{len(ghost)} products; Yemen {len(data['features'])} areas, Iran {len(kinetic['features'])} events; licence on every layer"


@check
def browser_sdr(base, page, ctx):
    page.goto(f"{base}/", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    # The decoder on reference messages, in the page (the same module the worker runs).
    decoded = page.evaluate("""async () => {
      const a = await import('/static/earth/adsb.js');
      const d = (h) => a.decode(a.hexToBytes(h));
      const even = d('8D40621D58C382D690C8AC2863A7'), odd = d('8D40621D58C386435CC412692AD6');
      const s = await import('/static/earth/sdr.js');
      return { ident: d('8D4840D6202CC371C32CE0576098').callsign, vel: d('8D485020994409940838175B284F'),
        pos: a.globalPosition({ ...even, at: 0 }, { ...odd, at: 1 }), alt: even.altitude, bad: d('8D4840D6202CC371C32CE0576099'),
        busy: s.explainUsbError(new Error('Unable to claim interface.')), none: s.explainUsbError({ name: 'NotFoundError', message: 'x' }) };
    }""")
    assert decoded["ident"] == "KLM1023" and decoded["alt"] == 38000 and decoded["bad"] is None, decoded
    assert abs(decoded["pos"]["lat"] - 52.2658) < 0.001 and abs(decoded["pos"]["lon"] - 3.9389) < 0.001, decoded
    assert decoded["vel"]["speed"] == 159 and decoded["vel"]["vertical"] == -832, decoded
    assert "busy" in decoded["busy"] and "No dongle" in decoded["none"], decoded
    # The whole pipeline: synthesized radio samples through the worker, onto the globe and into the drawer.
    page.evaluate("() => { window.earth.ui.sidebar.openTool('receiver'); }")
    page.wait_for_selector(".sdr-box", timeout=5000)
    page.evaluate("window.earth.sdr.selfTest()")
    page.wait_for_function("window.earth.sdr.tracks.some((t) => t.position) && window.earth.sdr.tracks.length === 3", timeout=10000)
    state = page.evaluate("""() => ({ tracks: window.earth.sdr.tracks, usb: window.earth.sdr.supported,
      text: document.querySelector('.sdr-box').innerText, button: document.querySelector('.sdr-box button').disabled })""")
    placed = [t for t in state["tracks"] if t.get("position")]
    assert len(placed) == 1 and abs(placed[0]["position"]["lat"] - 52.26) < 0.01, state["tracks"]
    assert "KLM1023" in state["text"] and "3 aircraft heard" in state["text"], state["text"]
    page.evaluate("window.earth.earth.viewer.camera.setView({ destination: window.earth.Cesium.Cartesian3.fromDegrees(3.94, 52.27, 400000) })")
    page.wait_for_timeout(800)
    page.screenshot(path=str(OUT / "browser-sdr.jpg"), type="jpeg", quality=80)
    page.evaluate("window.earth.sdr.clear()")
    return (f"reference messages decode (KLM1023, 38,000 ft, 52.266 N 3.939 E, 159 kt); self-test samples -> worker -> 3 tracks, "
            f"1 placed; WebUSB {'available' if state['usb'] else 'absent (button disabled)'}")


@check
def matching_glass_toolbars(base, page, ctx):
    page.goto(base + "/?buildings=0")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    dock = page.get_by_role("navigation", name="Workspace")
    layout = dock.evaluate("""(dock) => {
      const a = getComputedStyle(dock), b = getComputedStyle(document.querySelector(".nav-controls"));
      const properties = ["background", "borderColor", "backdropFilter", "boxShadow"];
      const [left, right] = [dock, document.querySelector(".nav-controls")].map((node) => node.getBoundingClientRect());
      return { sameGlass: properties.every((key) => a[key] === b[key]), sameRow: Math.abs(left.top - right.top) < 2, gap: Math.round(right.left - left.right) };
    }""")
    assert layout == {"sameGlass": True, "sameRow": True, "gap": 8}, layout
    dock.get_by_role("button", name="Settings", exact=True).click()
    drawer = page.locator("#drawer")
    assert drawer.is_visible() and drawer.bounding_box()["y"] + drawer.bounding_box()["height"] <= dock.bounding_box()["y"]
    drawer.get_by_role("button", name="Close panel").click()
    page.screenshot(path=str(OUT / "glass-toolbars.jpg"), type="jpeg", quality=85)
    return "the dock and the map controls stand in one row on the same glass, and a panel opens above them"


@check
def street_view(base, page, ctx):
    status, body = api(base, "/api/v1/streetview/nearest?lat=51.5&lon=-0.12")
    assert status in (200, 404, 503) and (status == 200 or "detail" in body), (status, body)
    page.goto(f"{base}/?c=51.5007,-0.1246,17,0,0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    # Keyless: both actions fit within a narrow drawer, even when the primary label wraps.
    if not page.evaluate("window.earth.earth.config.street_view_browser_key"):
        open_tool(page, "Google Street View")
        link = page.locator("a.button", has_text="Street View here")
        link.wait_for(timeout=5000)
        actions = link.locator("..")
        actions.evaluate("row => { row.style.width = '180px'; }")
        primary = link.bounding_box()
        secondary = actions.get_by_role("button", name="Show it inside Panopta").bounding_box()
        assert primary["height"] > 32 and primary["y"] + primary["height"] < secondary["y"], (primary, secondary)
        page.screenshot(path=str(OUT / "street-view-controls.jpg"), type="jpeg", quality=85)
        link.dispatch_event("click")
        href = link.get_attribute("href")
        assert href.startswith("https://www.google.com/maps/@?") and "viewpoint=51.5" in href and "map_action=pano" in href, href
    # Keyed flow with Google stubbed out, on a page that starts with a key: consent first, then the nearest panorama in the info panel.
    google = []
    page.route("**/maps/embed/**", lambda route: (google.append(route.request.url), route.fulfill(status=200, body="<html>stub</html>", content_type="text/html")))
    page.route("**/api/v1/streetview/nearest*", lambda route: route.fulfill(status=200, content_type="application/json",
        body='{"pano_id":"stubPano","lat":51.50072,"lon":-0.12462,"date":"2024-05","copyright":"© Google","distance_m":4,"radius_m":50,"link":"https://www.google.com/maps/@?api=1&map_action=pano&pano=stubPano"}'))

    def keyed(route):
        response = route.fetch()
        route.fulfill(response=response, json={**response.json(), "street_view_browser_key": "stub-key"})

    page.route("**/api/v1/globe", keyed)
    page.evaluate("localStorage.removeItem('panopta.consent.google')")
    page.reload(wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    open_tool(page, "Google Street View")
    page.locator("button", has_text="Open Street View here").click()
    page.locator("button", has_text="Allow Google and open").wait_for(timeout=5000)
    assert not google, "Google was contacted before consent"
    page.locator("button", has_text="Allow Google and open").click()
    page.wait_for_function("document.querySelector('.street-view-media iframe')?.src?.includes('pano=stubPano')", timeout=10000)
    page.locator(".info-panel summary", has_text="More details").click()
    text = page.evaluate("document.querySelector('.street-view-media').closest('aside, section, .panel, div[id]').innerText")
    assert "4 m from the map center" in text and "2024-05" in text, text
    page.screenshot(path=str(OUT / "street-view.jpg"), type="jpeg", quality=80)
    page.evaluate("localStorage.removeItem('panopta.consent.google')")
    page.unroute("**/api/v1/globe")
    page.unroute("**/maps/embed/**")
    page.unroute("**/api/v1/streetview/nearest*")
    return f"route answers {status}; keyless opens a Google Maps link; keyed asks consent first, then embeds the nearest panorama (stubbed)"


@check
def local_map_first_frame(base, page, ctx):
    # Withhold external terrain and imagery, plus the layer list. Only the bundled map can paint.
    leases = []
    patterns = ("*://server.arcgisonline.com/*", "*://tiles.maps.eox.at/*",
                "*/terrarium/*", "*://terrain.reearth.land/*", "*://tiles.openfreemap.org/*", "*/api/v1/layers")
    cdp = page.context.new_cdp_session(page)
    cdp.on("Fetch.requestPaused", lambda request: leases.append(request["request"]["url"]))
    cdp.send("Fetch.enable", {"patterns": [{"urlPattern": pattern} for pattern in patterns]})
    try:
        with page.expect_response(lambda response: response.ok and "/street-overview-dark.png" in response.url, timeout=10000):
            page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        # The loading screen waits for the finished view, but never longer than 10 s: with every remote
        # provider and the layer list withheld it still opens on the bundled map.
        page.locator("#splash").wait_for(state="detached", timeout=12500)
        assert page.locator("#viewer canvas").is_visible()
        assert any(url.endswith("/api/v1/layers") for url in leases), leases
        assert page.evaluate("window.earth === undefined"), "the layer catalog must still be pending"
        page.screenshot(path=str(OUT / "local-map-first-frame.jpg"), type="jpeg", quality=80)
    finally:
        cdp.send("Fetch.disable")
        cdp.detach()
    return "with the layer list and every remote map provider pending, the globe still opens on bundled imagery within 10 s"


@check
def sharp_orbital_imagery(base, page, ctx):
    cdp = page.context.new_cdp_session(page)
    cdp.send("Emulation.setDeviceMetricsOverride", {
        "width": 1440, "height": 900, "deviceScaleFactor": 2, "mobile": False,
    })
    try:
        page.goto(base + "/?buildings=0&c=30,-95,0,0,0")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.wait_for_function("window.earth?.earth")
        page.evaluate("""() => {
          const { earth } = window.earth;
          if (earth.basemapId !== "esri") earth.setBasemap("esri");
        }""")
        # Cesium exposes the imagery actually drawn on each terrain tile. Check the visible result,
        # since setting a lower error alone does not guarantee the imagery ever resolves.
        page.wait_for_function("""() => {
          const { earth } = window.earth;
          const tiles = earth.globe._surface._tilesToRender;
          const mosaic = earth.basemapLayers[1];
          const detailed = tiles.filter((tile) => tile.data?.imagery?.some(({readyImagery}) =>
            readyImagery?.imageryLayer === mosaic && readyImagery.level >= 3)).length;
          return earth.cameraHeight() > 2e7 && detailed >= 8 && detailed >= tiles.length / 2;
        }""", timeout=20000)
        page.screenshot(path=str(OUT / "sharp-orbital-imagery.jpg"), type="jpeg", scale="css", quality=88)
    finally:
        cdp.send("Emulation.clearDeviceMetricsOverride")
        cdp.detach()
    return "refined satellite tiles fill the visible globe at 25,000 km with buildings off"


@check
def camera_view_presets(base, page, ctx):
    page.goto(base + "/?c=32.75,-97.33,16,0,20")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("window.earth?.earth.globe.tilesLoaded")
    page.evaluate("""() => {
      const { Cesium, earth } = window.earth;
      const { camera, globe, canvas } = earth.scene;
      window.viewRange = () => {
        const ray = camera.getPickRay(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2));
        const hit = globe.pick(ray, earth.scene);
        return hit && Cesium.Cartesian3.distance(camera.positionWC, hit);
      };
      const place = Cesium.Cartographic.fromDegrees(-97.33, 32.75);
      const target = Cesium.Cartesian3.fromRadians(place.longitude, place.latitude, globe.getHeight(place) ?? 0);
      camera.lookAt(target, new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-70), 120));
      camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      earth.scene.requestRender();
    }""")
    before = page.wait_for_function("window.viewRange()").json_value()
    assert 50 < before < 200, before
    three_d = page.get_by_role("button", name="3D", exact=True)
    two_d = page.get_by_role("button", name="2D", exact=True)
    # One button is there at a time: 2D while the view is tilted, 3D once it is flat.
    two_d.click()
    page.wait_for_function("window.earth.earth.scene.camera.pitch < -1.55")
    page.wait_for_function("!window.earth.earth.scene.camera._currentFlight")
    three_d.click()
    page.wait_for_function("Math.abs(window.earth.Cesium.Math.toDegrees(window.earth.earth.scene.camera.pitch) + 26) < 0.5")
    assert abs(page.evaluate("window.viewRange()") - before) < 20
    page.wait_for_function("document.querySelector('[data-control=\"view.tilt-3d\"]').getAttribute('aria-pressed') === 'true'")
    assert two_d.is_visible() and not three_d.is_visible()
    page.screenshot(path=str(OUT / "camera-3d-preset.jpg"), type="jpeg", quality=85)
    page.wait_for_function("!window.earth.earth.scene.camera._currentFlight")
    page.wait_for_timeout(300)
    two_d.click()
    page.wait_for_function("window.earth.earth.scene.camera.pitch < -1.55")
    assert abs(page.evaluate("window.viewRange()") - before) < 20
    page.wait_for_function("document.querySelector('[data-control=\"view.top-down\"]').getAttribute('aria-pressed') === 'true'")
    assert three_d.is_visible() and not two_d.is_visible()
    page.screenshot(path=str(OUT / "camera-view-presets.jpg"), type="jpeg", quality=85)
    return "the 3D and 2D presets both preserve street-level zoom"


@check
def camera_tilt_and_street_level(base, page, ctx):
    page.goto(base + "/?buildings=1&c=51.5079,-0.1280,16,0,20")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("window.earth?.earth.globe.tilesLoaded")
    page.evaluate("""() => {
      const { Cesium, earth } = window.earth;
      const { camera, globe } = earth.scene;
      const place = Cesium.Cartographic.fromDegrees(-0.1280, 51.5079);
      place.height = globe.getHeight(place) ?? 0;
      window.streetTarget = globe.ellipsoid.cartographicToCartesian(place);
      camera.lookAt(window.streetTarget, new Cesium.HeadingPitchRange(0, -1.5, 160));
      camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      window.streetEye = () => {
        const point = camera.positionCartographic;
        return {
          height: point.height - (globe.getHeight(point) ?? place.height),
          pitch: Cesium.Math.toDegrees(camera.pitch),
          position: [camera.positionWC.x, camera.positionWC.y, camera.positionWC.z],
        };
      };
    }""")
    page.get_by_role("button", name="Camera tilt", exact=True).click()
    slider = page.get_by_role("slider", name="Camera tilt")
    slider.press("End")
    page.wait_for_function("window.streetEye().pitch > -6")
    distance = page.evaluate("window.earth.Cesium.Cartesian3.distance(window.earth.earth.scene.camera.positionWC, window.streetTarget)")
    assert 145 < distance < 175, distance
    page.get_by_role("button", name="Street level").click()
    page.wait_for_function("document.querySelector('canvas.street-camera') && Math.abs(window.streetEye().height - 1.75) < 0.1")
    page.get_by_role("slider", name="Look up or down").press("End")
    assert page.evaluate("window.streetEye().pitch") > 80
    size = page.locator("canvas.street-camera").bounding_box()
    x, y = size["x"] + size["width"] / 2, size["y"] + size["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 45, y - 302, steps=10)
    page.mouse.up()
    page.wait_for_function("window.streetEye().pitch > 10 && window.streetEye().pitch < 15")
    before = page.evaluate("window.streetEye().position")
    page.keyboard.down("w")
    page.wait_for_function("(before) => Math.hypot(...window.streetEye().position.map((p, i) => p - before[i])) > 1", arg=before)
    page.keyboard.up("w")
    assert abs(page.evaluate("window.streetEye().height") - 1.75) < 0.15
    page.wait_for_function("""() => {
      const { Cesium, earth } = window.earth;
      const { camera, canvas, globe } = earth.scene;
      const ray = camera.getPickRay(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight * 0.98));
      return !earth.scene.cameraUnderground && globe.tilesLoaded && Boolean(globe.pick(ray, earth.scene));
    }""")
    page.screenshot(path=str(OUT / "camera-street-level.jpg"), type="jpeg", quality=85)
    page.keyboard.press("Escape")
    page.wait_for_function("!document.querySelector('canvas.street-camera') && window.streetEye().height > 10")
    assert page.evaluate("window.earth.earth.scene.screenSpaceCameraController.enableCollisionDetection")
    return "Custom orbit tilt, street-level sky view, walking, and return to the original camera"


@check
def ships_become_models_and_an_empty_sea_rests(base, page, ctx):
    # Ships that arrive while the camera is still turn into models; with none left, nothing keeps drawing.
    ships = {"type": "FeatureCollection", "fetched_at": "2026-12-18T12:00:00Z", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-122.45 + 0.004 * n, 47.60]}, "properties":
         {"title": f"Test ferry {n}", "MMSI": str(366000000 + n), "Ship type": "Passenger", "Length (m)": 120, "Heading (°)": 90}} for n in (1, 2)]}
    pattern = "**/api/v1/layers/wa-ferries/features*"
    page.route(pattern, lambda route: route.fulfill(json=ships))
    try:
        page.goto(base + "/?buildings=0&c=47.60,-122.444,13,0,40", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.wait_for_function("window.earth?.earth.globe.tilesLoaded && window.earth.earth.governor.rate === 0", timeout=60000)
        page.evaluate("window.earth.layers.setLayer('wa-ferries', true)")
        page.wait_for_function("window.earth.fleet.count === 2", timeout=30000)
        page.screenshot(path=str(OUT / "ship-models.jpg"), type="jpeg", quality=85)
        page.evaluate("window.earth.layers.setLayer('wa-ferries', false)")
        page.wait_for_function("window.earth.fleet.count === 0", timeout=10000)
        page.wait_for_function("window.earth.earth.globe.tilesLoaded && window.earth.earth.governor.rate === 0", timeout=30000)
        page.wait_for_timeout(1500)
        frame = page.evaluate("window.earth.earth.scene.frameState.frameNumber")
        page.wait_for_timeout(3000)
        drawn = page.evaluate("window.earth.earth.scene.frameState.frameNumber") - frame
        assert drawn <= 2, drawn
        return f"two ships became models and went back to icons; {drawn} frames in 3 s afterwards"
    finally:
        page.unroute(pattern)


@check
def places_become_models_and_say_who_made_them(base, page, ctx):
    # A turbine and a power station near the camera stand there as models, the card shows the model with its maker, and
    # with the layers off nothing is left on the map.
    def layer(*features):
        return {"type": "FeatureCollection", "fetched_at": "2026-12-27T12:00:00Z", "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, 33.90]}, "properties": p} for lon, p in features]}

    def answer(data):  # a function of its own: Playwright hands the request to a second parameter, even one with a default
        return lambda route: route.fulfill(json=data)
    turbines = layer((-116.700, {"title": "Test turbine", "Hub height (m)": 80, "Rotor diameter (m)": 90}))
    plants = layer((-116.692, {"title": "Test plant", "Fuel": "Nuclear", "Capacity (MW)": 1500}))
    patterns = {f"**/api/v1/layers/{name}/features*": data for name, data in (("wind-turbines", turbines), ("power-plants", plants))}
    for pattern, data in patterns.items():
        page.route(pattern, answer(data))
    try:
        page.goto(base + "/?buildings=0&c=33.88,-116.696,13,0,40", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.evaluate("['wind-turbines', 'power-plants'].forEach((id) => window.earth.layers.setLayer(id, true))")
        page.wait_for_function("window.earth.sites.count === 2 && window.earth.sites.slots.every((slot) => slot.model.ready)", timeout=60000)
        page.screenshot(path=str(OUT / "site-models.jpg"), type="jpeg", quality=85)
        page.evaluate("""() => { const E = window.earth, st = E.layers.state('power-plants');
          E.select({ layer: st.layer, feature: st.features[0], kind: 'feature', key: 'test-plant' }); }""")
        page.locator(".info-panel summary", has_text="3D model").click()
        page.wait_for_function("/Tripo AI/.test(document.querySelector('.info-panel .aircraft-hero-credit')?.textContent)", timeout=15000)
        page.locator(".info-panel .aircraft-hero-status").wait_for(state="hidden", timeout=45000)
        page.locator(".info-panel").screenshot(path=str(OUT / "site-model-card.png"))
        page.evaluate("['wind-turbines', 'power-plants'].forEach((id) => window.earth.layers.setLayer(id, false))")
        page.wait_for_function("window.earth.sites.count === 0", timeout=15000)
        return "a turbine and a power station became models, the card credits the maker, and both went away"
    finally:
        for pattern in patterns:
            page.unroute(pattern)


@check
def the_mark_goes_along_with_what_it_marks(base, page, ctx):
    # A selected train is somewhere else after a refresh, between others of the same name. The mark stands on its icon again
    # in the next frame, close up too, and brings no dot of its own. "Fly here" goes to where the train is now.
    asked = []

    def trains(route):
        step = 0.004 * len(asked)
        asked.append(step)
        route.fulfill(json={"type": "FeatureCollection", "fetched_at": "2026-12-27T12:00:00Z", "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon + step, 47.5]},
             "properties": {"title": "Test line 1", "Track (°)": 90, "_vehicle": name}} for name, lon in (("a", 8.500), ("b", 8.504), ("c", 8.508))]})
    page.route("**/api/v1/layers/rail/features*", trains)
    gap = """() => { const { ring, layers, earth: { scene }, Cesium: C } = window.earth, icons = layers.iconsOf('rail');
      const at = (b) => C.SceneTransforms.worldToWindowCoordinates(scene, b._clampedPosition ?? b.position);
      for (let i = 0; i < icons.length; i++) if (icons.get(i).id.feature.properties._vehicle === 'b') {
        const a = at(icons.get(i)), b = at(ring.billboard); return a && b && ring.billboard.show ? Math.hypot(a.x - b.x, a.y - b.y) : null; }
      return null; }"""
    try:
        page.goto(base + "/?buildings=0&c=47.497,8.512,14,0,40", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.evaluate("window.earth.layers.setLayer('rail', true)")
        page.wait_for_function("window.earth.layers.iconsOf('rail')?.length === 3", timeout=30000)
        page.evaluate("""() => { const E = window.earth, st = E.layers.state('rail');
          E.select({ layer: st.layer, feature: st.features[1], kind: 'feature', key: 'b' }); }""")
        for _ in range(2):
            before = len(asked)
            page.evaluate("() => { const { layers } = window.earth; void layers.refresh('rail'); }")
            page.wait_for_function("(n) => window.earth.layers.state('rail').features[0].geometry.coordinates[0] > 8.4999 + 0.004 * n", arg=before, timeout=15000)
            page.wait_for_function(f"() => {{ window.earth.earth.scene.requestRender(); const gap = ({gap})(); return gap !== null && gap < 2; }}", timeout=15000)
            assert page.evaluate("() => window.earth.ring.alone") is False, "the mark brought a dot of its own"
        page.screenshot(path=str(OUT / "mark-follows.png"))
        assert page.evaluate("() => { const { ring, layers } = window.earth; return ring.feature === layers.state('rail').features[1]; }"), "the mark holds an old report"
        return "after two refreshes the mark stood on the same train, between two others of its name"
    finally:
        page.unroute("**/api/v1/layers/rail/features*")


@check
def the_orbit_runs_through_the_ridden_satellite(base, page, ctx):
    # Riding along: the line of the orbit goes through the satellite in every frame, others nearby move evenly past
    # it instead of jumping a few times a second, and what is docked to it has no icon of its own on top of the model.
    # New data halfway changes none of that.
    import math
    period, start, tilt = 5560.0, time.time(), math.radians(51.6)

    def where(seconds, ahead=0.0):  # over an Earth that stands still at `start`; heights are roughly above the ellipsoid
        angle = 2 * math.pi * seconds / period + ahead
        lat = math.degrees(math.asin(math.sin(tilt) * math.sin(angle)))
        return [round(math.degrees(math.atan2(math.cos(tilt) * math.sin(angle), math.cos(angle))), 6), round(lat, 6), 420000.0]

    def satellite(name, norad, ahead):
        now, later = where(0, ahead), where(60, ahead)
        return {"type": "Feature", "geometry": {"type": "Point", "coordinates": now[:2]}, "properties": {
            "title": name, "NORAD ID": norad, "Altitude (km)": 420, "_time": start, "_next_seconds": 60,
            "_next_lon": later[0] - 0.25, "_next_lat": later[1], "_next_alt_km": 420}}
    layer, orbit = "**/api/v1/layers/sat-stations/features*", "**/api/v1/satellites/90001/orbit*"
    page.route(layer, lambda route: route.fulfill(json={"type": "FeatureCollection", "fetched_at": "2026-12-27T12:00:00Z", "features": [
        satellite("Test station", 90001, 0), satellite("Test module", 90002, 0.00001), satellite("Test neighbour", 90003, 0.02)]}))
    page.route(orbit, lambda route: route.fulfill(json={
        "ring": [where(period * (i / 360 - 0.5)) for i in range(361)], "ring_epoch": start, "ring_seconds": period}))
    try:
        page.goto(base + "/?buildings=0&layers=sat-stations", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.wait_for_function("window.earth.layers.features('sat-stations').length === 3", timeout=30000)
        page.evaluate("""() => { const { layers, select, space } = window.earth, st = layers.state('sat-stations');
          select({ layer: st.layer, feature: st.features[0], kind: 'satellite', key: '90001' }); space.ride(st.features[0]); }""")
        page.wait_for_function("window.earth.space.selectedModel?.shown", timeout=60000)
        page.wait_for_timeout(2500)  # the blend from the icon's simpler path to the exact one
        seen = page.evaluate("""() => new Promise((resolve) => {
          const { Cesium: C, earth: { scene }, space, layers } = window.earth, off = [], steps = [];
          const icon = (name) => { // looked up each time: a refresh makes new icons
            const icons = layers.iconsOf('sat-stations');
            for (let i = 0; i < icons.length; i++) if (icons.get(i).id.feature.properties.title === name) return icons.get(i);
          };
          let was = null, renewed = null;
          const stop = scene.postRender.addEventListener(() => {
            if (steps.length === 12) layers.refresh('sat-stations').then(() => { renewed = steps.length; });
            const at = space.positionOf(layers.features('sat-stations')[0]);
            for (let i = 0; i < scene.primitives.length; i++) {
              const lines = scene.primitives.get(i);
              if (lines instanceof C.PolylineCollection && lines.length === 1 && lines.get(0).positions.length > 300)
                off.push(Math.min(...lines.get(0).positions.map((p) => C.Cartesian3.distance(p, at))));
            }
            const apart = C.Cartesian3.distance(icon('Test neighbour').position, at);
            if (was !== null) steps.push(Math.abs(apart - was));
            was = apart;
            if (renewed !== null && steps.length >= renewed + 12) { stop(); resolve({ off, steps, module: icon('Test module').show, neighbour: icon('Test neighbour').show }); }
          });
          setTimeout(() => { stop(); resolve({ off, steps }); }, 60000);
        })""")
        page.screenshot(path=str(OUT / "ride-on-the-line.png"))
        assert len(seen["steps"]) >= 24 and len(seen["off"]) >= 24, seen
        assert max(seen["off"]) < 1, f"the line passes the satellite at {max(seen['off']):.0f} m"
        # Both fly the same way, so the distance between them hardly changes. An icon that waits for its turn is 690 m behind.
        assert max(seen["steps"]) < 60, f"the neighbour jumped {max(seen['steps']):.0f} m"
        assert seen["module"] is False and seen["neighbour"] is True, seen
        return f"line within {max(seen['off']):.2f} m of the satellite, neighbour steady to {max(seen['steps']):.1f} m, docked module hidden"
    finally:
        page.unroute(layer)
        page.unroute(orbit)


@check
def data_credits_name_every_source(base, page, ctx):
    # The "i" at the top right: what is on the map now, then every source in sections with links and terms, and a search.
    page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    box = page.locator("#credits-box")
    page.locator(".credits-button").click()
    box.locator("summary", has_text="Globe, buildings and search").wait_for(timeout=10000)
    page.wait_for_function("document.querySelector('#credits').innerText.trim().length > 20", timeout=20000)
    page.screenshot(path=str(OUT / "data-credits.png"))
    sections = box.locator("details").count()
    assert sections >= 15, f"only {sections} sections"
    box.locator("summary", has_text="Hazards").click()
    box.get_by_role("link", name="USGS", exact=True).first.wait_for(timeout=5000)  # the rows are made as the section opens
    box.locator("input").fill("celestrak")
    page.wait_for_function("!document.querySelector('.credits-list').innerText.includes('Hazards')", timeout=5000)
    box.get_by_role("link", name="CelesTrak").first.wait_for(timeout=5000)  # a section with a match opens by itself
    box.locator("input").fill("no such source")
    box.get_by_text("Nothing here has that name.").wait_for(timeout=5000)
    page.keyboard.press("Escape")
    if box.is_visible():  # the first Escape empties the search field in some browsers
        page.keyboard.press("Escape")
    assert not box.is_visible()
    return f"{sections} sections"


@check
def refresh_data_blocks_the_page_until_it_is_over(base, page, ctx):
    # The pill beside MCP opens a box at the side that shows each source. Nothing behind it can be used and Escape does not
    # close it while it runs; Cancel stops it. The × that cleans the map is among the map controls. No source is really asked.
    looks, names = [], ["airports", "cities", "transit"]

    def run(route, request):
        looks.append(request.method)
        stopped = request.method == "DELETE"
        done = len([one for one in looks if one == "GET"])
        steps = [{"name": name, "title": name, "state": "updated" if at < done else "kept" if stopped else "now" if at == done else "waiting"}
                 for at, name in enumerate(names)]
        over = stopped or done >= len(names)
        route.fulfill(json={"state": "cancelled" if stopped else "done" if over else "running", "busy": not over, "steps": steps})
    page.route("**/api/v1/data/refresh/run", run)
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        assert page.locator(".nav-controls .clear-button").is_visible() and not page.locator(".topbar .clear-button").count()
        box, pill = page.locator(".refresh-box"), page.locator(".refresh-button")
        pill.click()
        box.wait_for(timeout=5000)
        behind = page.evaluate("""() => { const at = document.querySelector('.mcp button').getBoundingClientRect();
          return document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2)?.closest('.mcp') === null; }""")
        assert behind, "the page behind the box can still be clicked"
        page.keyboard.press("Escape")
        assert box.is_visible(), "Escape closed the box in the middle of a run"
        page.screenshot(path=str(OUT / "refresh-data.png"))
        page.locator(".refresh-box", has_text="All data is up to date").wait_for(timeout=20000)
        page.locator('[data-control="data.refresh-close"]').click()
        assert not box.is_visible()
        looks.clear()
        pill.click()
        page.locator('[data-control="data.refresh-stop"]').click()
        page.locator(".refresh-box", has_text="Stopped").wait_for(timeout=10000)
        assert "DELETE" in looks, looks
        page.keyboard.press("Escape")
        page.wait_for_function("() => !document.querySelector('.refresh-box').open", timeout=5000)
    finally:
        page.unroute("**/api/v1/data/refresh/run")
    return "the box follows each source, holds the page until it is over, and Cancel stops it"


@check
def still_water_and_no_trees(base, page, ctx):
    # Trees and moving water were removed: the ocean must not keep the renderer busy, and nothing may ask
    # for canopy tiles or the old water mask.
    status, _ = api(base, "/api/v1/vegetation/1/1")
    assert status == 404, status
    requests = []
    page.on("request", lambda request: requests.append(request.url))
    page.goto(base + "/?buildings=0&c=25,-46,12,0,40", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("window.earth?.earth.globe.tilesLoaded", timeout=30000)
    state = page.evaluate("""() => {
      const e = window.earth.earth;
      return { mask: e.globe.terrainProvider.hasWaterMask, effect: e.globe.showWaterEffect,
               trees: "vegetation" in window.earth };
    }""")
    assert state == {"mask": False, "effect": False, "trees": False}, state
    page.wait_for_function("window.earth.earth.governor.rate === 0", timeout=30000)
    frame = page.evaluate("window.earth.earth.scene.frameState.frameNumber")
    page.wait_for_timeout(1500)
    idle = page.evaluate("window.earth.earth.scene.frameState.frameNumber") - frame
    assert idle <= 2, idle
    assert not any("water-mask" in url or "/vegetation/" in url for url in requests)
    page.screenshot(path=str(OUT / "still-ocean.jpg"), type="jpeg", quality=85)
    return f"open ocean renders {idle} frames in 1.5 s at rest; no canopy or water-mask requests"


@check
def wheel_zoom_refines_immediately(base, page, ctx):
    page.goto(base + "/?buildings=0&c=41.88,-87.63,4,0,0")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("window.earth?.earth.globe.tilesLoaded")
    for direction in (-1, 1):
        result = page.evaluate("""async (direction) => {
          const { earth } = window.earth;
          const { camera, canvas } = earth.scene;
          const start = earth.cameraHeight();
          const quality = earth.globe.maximumScreenSpaceError;
          const rect = canvas.getBoundingClientRect();
          let moveEnded = false;
          const offMove = camera.moveEnd.addEventListener(() => { moveEnded = true; });
          let offZoom, timer;
          try {
            return await new Promise((resolve, reject) => {
              timer = setTimeout(() => reject(new Error("wheel zoom did not finish")), 3000);
              offZoom = earth.zoomSettled.addEventListener(() => resolve({
                moveEnded, direction: Math.sign(earth.cameraHeight() - start),
                fullQuality: earth.globe.maximumScreenSpaceError === quality,
              }));
              canvas.dispatchEvent(new WheelEvent("wheel", {
                cancelable: true, deltaY: direction * 850,
                clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
              }));
            });
          } finally { offMove(); offZoom?.(); clearTimeout(timer); }
        }""", direction)
        assert result == {"moveEnded": False, "direction": direction, "fullQuality": True}, result
        page.wait_for_function("window.earth.earth.globe.tilesLoaded", timeout=15000)
        # Let the native event finish before starting a second gesture.
        page.wait_for_timeout(600)
    return "wheel zoom in and out restore full detail before Cesium's delayed move-end event"


@check
def close_satellite_imagery_with_slow_lidar(base, page, ctx):
    # Match a tilted city zoom with buildings disabled. Keep every LiDAR response pending
    # so the test measures what the viewer draws when the elevation service is slow.
    with Keyless(page):
        lidar_requests = []
        cdp = page.context.new_cdp_session(page)
        cdp.on("Fetch.requestPaused", lambda event: lidar_requests.append(event["request"]["url"]))
        cdp.send("Fetch.enable", {"patterns": [{"urlPattern": "*/terrain/lidar/*"}]})
        try:
            page.goto(base + "/?buildings=0&c=32.7531,-97.2945,6,328,55")
            page.locator("#splash").wait_for(state="detached", timeout=30000)
            page.wait_for_function("window.earth?.earth")
            page.evaluate("""() => {
              const { Cesium, earth } = window.earth;
              if (earth.basemapId !== "esri") earth.setBasemap("esri");
              earth.viewer.camera.flyTo({
                destination: Cesium.Cartesian3.fromDegrees(-97.2945, 32.7531, 1301),
                orientation: { heading: Cesium.Math.toRadians(328), pitch: Cesium.Math.toRadians(-35) },
                duration: 0.8,
              });
            }""")
            page.wait_for_function("Math.abs(window.earth.earth.cameraHeight() - 1301) < 2", timeout=5000)
            page.wait_for_function("""() => {
              const { earth } = window.earth;
              const tiles = earth.globe._surface._tilesToRender;
              const esri = earth.basemapLayers[0];
              const detailed = tiles.filter((tile) => tile.data?.imagery?.some(({ readyImagery }) =>
                readyImagery?.imageryLayer === esri && readyImagery.level >= 15)).length;
              return detailed >= 8 && detailed >= tiles.length * 0.75;
            }""", timeout=4500)
            assert lidar_requests, "the test must intercept LiDAR before accepting the satellite imagery"
            page.screenshot(path=str(OUT / "fort-worth-satellite.jpg"), type="jpeg", quality=90)
        finally:
            cdp.send("Fetch.disable")
            cdp.detach()
        return "detailed satellite tiles cover the tilted Fort Worth view while LiDAR is withheld"


@check
def zoom_floor(base, page, ctx):
    # A fast zoom into a city must never show the bare globe, and the sharp layer (Esri, to level 23) runs at
    # every level so a loading tile shows its own parent, not the differently coloured far mosaic.
    page.goto(base + "/?buildings=0&c=41.88,-87.63,7,0,0")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.evaluate("window.earth.ui.setBasemap('esri', false)")  # the globe opens on the street map
    page.wait_for_timeout(3000)
    result = page.evaluate("""async () => {
      const w = window.earth, C = w.Cesium, v = w.earth.viewer, s = v.scene;
      const layers = [...Array(v.imageryLayers.length).keys()].map((i) => v.imageryLayers.get(i));
      const url = (l) => String(l.imageryProvider?._resource?.url ?? l.imageryProvider?.url ?? '');
      const sharp = layers.find((l) => url(l).includes('arcgisonline'));
      v.camera.flyTo({ destination: C.Cartesian3.fromDegrees(-87.63, 41.88, 900), orientation: { pitch: C.Math.toRadians(-35) }, duration: 2.5 });
      let worst = 0;
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 500));
        worst = Math.max(worst, await new Promise((resolve) => {
          s.requestRender();
          s.postRender.addEventListener(function once() {
            s.postRender.removeEventListener(once);
            const gl = s.context._gl, W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, px = new Uint8Array(W * H * 4);
            gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
            let bare = 0, total = 0;
            for (let k = 0; k < px.length; k += 4 * 7) { total++;
              if (Math.abs(px[k] - 11) < 10 && Math.abs(px[k + 1] - 21) < 10 && Math.abs(px[k + 2] - 32) < 12) bare++; }
            resolve(bare / total);
          });
        }));
      }
      return { sharpEveryLevel: !!sharp && sharp.minimumTerrainLevel === undefined && sharp.imageryProvider.maximumLevel === 23, worst };
    }""")
    page.screenshot(path=str(OUT / "zoom_floor.png"))
    assert result["sharpEveryLevel"], result
    # Before the fix the bare globe filled 97 % of the frame for 1.5 s. Lake Michigan's dark water matches the
    # base colour at regional zoom (about half the frame early in the flight), hence the margin.
    assert result["worst"] < 0.6, result
    page.wait_for_function("""() => window.earth.earth.globe._surface._tilesToRender.some((tile) =>
      tile.data?.imagery?.some(({readyImagery}) => readyImagery?.level >= 13 &&
        String(readyImagery.imageryLayer.imageryProvider.url).includes('World_Imagery')))""", timeout=8000)
    return f"City-level imagery resolves after a fast zoom with buildings off; at most {result['worst']:.0%} base colour"


@check
def moving_clouds(base, page, ctx):
    # One keyed world cloud frame per 10 minutes from five geostationary satellites over the hourly base,
    # drawn above the globe and following the weather timeline.
    status, data = api(base, "/api/v1/weather/clouds")
    assert status == 200 and len(data["frames"]) >= 4, data
    latest = data["frames"][-1]
    assert latest["sources"].get("base") and len(latest["sources"]) >= 4, latest  # base + most satellites
    request = urllib.request.Request(base + f"/api/v1/weather/clouds/{latest['key']}.jpg")
    with urllib.request.urlopen(request, timeout=240) as response:
        body = response.read()
        assert response.headers["Content-Type"] == "image/jpeg" and body[:2] == b"\xff\xd8" and len(body) > 200_000, len(body)
    page.goto(base + "/?c=20,-20,3,0,0")
    page.wait_for_function("() => window.earth?.clouds && window.earth?.layers", timeout=60000)
    page.evaluate("() => window.earth.layers.setLayer('clouds', true)")
    page.wait_for_function("() => window.earth.clouds.shown", timeout=240000)
    assert page.evaluate("() => !document.querySelector('.weather-timeline').hidden")
    page.evaluate("() => window.earth.weather.setOffset(-120)")
    page.wait_for_function("() => window.earth.clouds.shown && Date.parse(window.earth.clouds.shown.time) < Date.now() - 100 * 60000",
                           timeout=240000)
    page.evaluate("() => { window.earth.weather.setOffset(0); window.earth.layers.setLayer('clouds', false); }")
    return f"{len(data['frames'])} frames, latest from {len(latest['sources'])} sources ({len(body) // 1024} KB); timeline steps back"


@check
def class_rings(base, page, ctx):
    # A whole class's orbits as rings, with direction chevrons, turning with the Earth like the single ring.
    status, data = api(base, "/api/v1/satellites/rings?layer=sat-gnss")
    assert status == 200 and data["shown"] > 50 and len(data["rings"][0]["points"]) % 3 == 0, (status, data.get("shown"))
    status, big = api(base, "/api/v1/satellites/rings?layer=sat-starlink")
    assert status == 200 and big["shown"] <= 240 < big["total"], (big.get("shown"), big.get("total"))
    page.goto(base + "/?c=20,0,0,0,0")
    page.wait_for_function("() => window.earth?.space", timeout=60000)
    shown = page.evaluate("() => window.earth.space.showClassRings('sat-gnss')")
    assert shown["shown"] == data["shown"], shown
    count = "(type) => window.earth.earth.scene.primitives._primitives.filter((p) => p instanceof window.earth.Cesium[type]).reduce((n, p) => n + p.length, 0)"
    lines = page.evaluate(f"() => ({count})('PolylineCollection')")
    marks = page.evaluate(f"() => ({count})('BillboardCollection')")
    assert lines >= shown["shown"], lines  # each ring
    assert marks >= shown["shown"], marks  # and at least one screen-sized direction arrow on each
    page.evaluate("() => window.earth.space.clearClassRings()")
    assert page.evaluate("() => window.earth.space.classRings") is None
    return f"GNSS {data['shown']} rings; Starlink thinned to {big['shown']} of {big['total']}"


@check
def imagery_compare(base, page, ctx):
    # Recent imagery: a start pick, an earlier clear pass of the same kind, and both on a swipe in one step.
    page.goto(base + "/?c=25.2,55.27,12,0,0")
    page.wait_for_function("() => window.earth?.timemachine", timeout=60000)
    page.evaluate("() => window.earth.ui.show('imagery')")
    found = page.evaluate("async () => { const d = await window.earth.timemachine.searchRecent(); return { n: d.results.length, best: d.best, before: d.before }; }")
    assert found["n"] and found["best"], found
    bars = page.locator(".day-strip .day-bar").count()
    assert bars == 30, bars
    if not found["before"]:
        return f"{found['n']} passes; no earlier clear pass to compare (cloudy month)"
    assert page.evaluate("() => window.earth.timemachine.compareRecent()")
    state = page.evaluate("() => window.earth.timemachine.snapshot()")
    assert state["compare"] and state["before"]["value"] == found["before"] and state["after"]["value"] == found["best"], state
    return f"{found['n']} passes over Dubai; start {found['best'][:28]}…, compared with {found['before'][:28]}…"


@check
def flight_replay(base, page, ctx):
    # The live feed is recorded; moving the clock back replays it with trails, live aircraft step aside.
    page.goto(base + "/?layers=flights&c=41.978,-87.905,9,0,0")
    page.wait_for_function("() => window.earth?.history", timeout=60000)
    page.wait_for_timeout(8000)  # one live refresh records the area
    now = int(time.time())
    status, data = api(base, f"/api/v1/flight-history?bbox=-88.6,41.4,-87.2,42.5&start={now - 1800}&end={now}")
    assert status == 200 and data["aircraft"], data
    page.evaluate("() => { window.earth.clock.seek(Date.now() - 3 * 60000); }")
    page.wait_for_function("() => window.earth.history.active && window.earth.history.shown > 0 && window.earth.air.replaying", timeout=60000)
    shown = page.evaluate("() => window.earth.history.shown")
    page.evaluate("() => window.earth.clock.goLive()")
    page.wait_for_function("() => !window.earth.history.active && !window.earth.air.replaying", timeout=10000)
    status, watches = api(base, "/api/v1/flight-history/watches")
    assert status == 200 and "watches" in watches
    return f"{len(data['aircraft'])} aircraft recorded near O'Hare in 30 min; {shown} replayed 3 min back"


@check
def long_orbit_ring(base, page, ctx):
    status, data = api(base, "/api/v1/satellites/25867/orbit")
    assert status == 200 and data["properties"]["Period (min)"] > 1440
    ring = data["ring"]
    assert len(ring) == 361 and ring[0] == ring[-1]
    assert min(p[2] for p in ring) < 40_000_000 and max(p[2] for p in ring) > 100_000_000
    page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    page.evaluate("""async data => {
      const {earth,space,Cesium:C} = window.earth;
      const feature = {properties:{...data.properties,"Altitude (km)":data.ring[180][2]/1000}};
      await space.showOrbit(feature);
      const points = C.Cartesian3.fromDegreesArrayHeights(data.ring.flat());
      const sphere = C.BoundingSphere.fromPoints(points);
      const V = C.Cartesian3;
      const normal = V.normalize(V.cross(points[0],points[90],new V()),new V());
      const destination = V.add(sphere.center,V.multiplyByScalar(normal, sphere.radius*3.5,new V()),new V());
      const direction = V.negate(normal,new V());
      const up = V.normalize(V.cross(direction,V.UNIT_X,new V()),new V());
      earth.viewer.camera.setView({destination,orientation:{direction,up}});
      earth.scene.requestRender();
    }""", data)
    page.wait_for_timeout(600)
    page.screenshot(path=str(OUT / "cxo-orbit.png"))
    assert not page.locator(".cesium-widget-errorPanel").count()
    return "CXO spans its full multi-day ellipse"


@check
def orbit_ring(base, page, ctx):
    # The orbit is a closed ring in space at real heights, not the ground track lifted to one height.
    status, data = api(base, "/api/v1/satellites/25544/orbit")
    assert status == 200 and len(data["ring"]) > 300 and data["ring_epoch"] > 0, data.keys()
    import math
    a, b = data["ring"][0], data["ring"][-1]
    gap_km = math.hypot((a[0] - b[0]) * math.cos(math.radians(a[1])), a[1] - b[1]) * 111
    heights = [p[2] / 1000 for p in data["ring"]]
    assert gap_km < 40, gap_km  # only the slow J2 drift of the orbit plane in one period
    assert 300 < min(heights) <= max(heights) < 500, (min(heights), max(heights))
    return f"ISS ring closes to {gap_km:.1f} km, heights {min(heights):.0f}-{max(heights):.0f} km"


@check
def traffic_keeps_moving(base, page, ctx):
    # Dallas expressway and nearby streets. Queuing is allowed, overlapping is not.
    page.goto(f"{base}/?c=32.8135,-96.7905,17,0,55", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.evaluate("() => window.earth.traffic.set(true)")
    page.wait_for_function("() => window.earth.traffic.cars.filter(car => car.line.cls === 'motorway').length > 20", timeout=40000)
    measured = page.evaluate("""async () => {
      const { traffic } = window.earth;
      let worst = Infinity, compared = 0;
      for (const speed of [1, 60]) {
        traffic.setSpeed(speed);
        for (let tick = 0; tick < 30; tick++) {
          const roads = new Map();
          for (const car of traffic.cars) {
            const lanes = roads.get(car.line) ?? new Map();
            roads.set(car.line, lanes);
            const key = `${car.forward}/${car.lane}`;
            const queue = lanes.get(key) ?? [];
            lanes.set(key, queue);
            queue.push(car);
          }
          for (const lanes of roads.values()) for (const cars of lanes.values()) {
            cars.sort((a, b) => a.at - b.at);
            for (let i = 1; i < cars.length; i++) {
              const a = cars[i - 1], b = cars[i];
              worst = Math.min(worst, (b.at - a.at) * 1000 - (a.length + b.length) / 2);
              compared++;
            }
          }
          await new Promise(resolve => setTimeout(resolve, 55));
        }
      }
      traffic.setSpeed(1);
      return { compared, worst, drawn: Object.values(traffic.drawn).reduce((n, count) => n + count, 0) };
    }""")
    page.screenshot(path=str(OUT / "traffic-expressway.jpg"), type="jpeg", quality=80)
    assert measured["drawn"] > 100 and measured["compared"] > 100 and measured["worst"] >= 1.99, measured
    return f"{measured['compared']} adjacent vehicle checks at 1× and 60×, minimum bumper gap {measured['worst']:.2f} m"


@check
def traffic_sits_on_the_ground_and_flows(base, page, ctx):
    # Downtown Dallas: the roads' elevation tiles sit about 27 m above the ellipsoid-based terrain some setups
    # draw (the geoid), and cars once hovered over the streets; one-car-at-a-time junctions stopped a third of them.
    page.goto(f"{base}/?c=32.7795,-96.8010,16,0,55", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.evaluate("() => window.earth.traffic.set(true)")
    page.wait_for_function("() => window.earth.traffic.cars.length > 800", timeout=40000)
    page.wait_for_timeout(4000)
    measured = page.evaluate("""async () => {
      const { traffic, earth, Cesium } = window.earth;
      const spot = new Cesium.Cartographic(), above = [];
      for (const car of traffic.cars) {
        if (car.line.hidden || car.leaving || !Cesium.Ellipsoid.WGS84.cartesianToCartographic(car.pos, spot)) continue;
        const ground = earth.viewer.scene.globe.getHeight(spot);
        if (ground !== undefined) above.push(Math.abs(spot.height - (car.sink ?? 6) - ground));
      }
      above.sort((a, b) => a - b);
      traffic.setSpeed(15);
      await new Promise(resolve => setTimeout(resolve, 40000));
      const cars = traffic.cars.filter(car => !car.leaving);
      const stopped = cars.filter(car => car.v < 0.3).length / cars.length;
      traffic.setSpeed(1);
      return { cars: above.length, median: above[above.length >> 1], p90: above[Math.floor(above.length * 0.9)], stopped };
    }""")
    page.screenshot(path=str(OUT / "traffic-downtown.jpg"), type="jpeg", quality=80)
    assert measured["cars"] > 500 and measured["median"] < 1.5 and measured["p90"] < 4, measured
    # About 50% stood still with one car at a time per junction, about 30% with shared junctions (queues at lights are real).
    assert measured["stopped"] < 0.35, measured
    return (f"{measured['cars']} cars: {measured['median']:.1f} m from the drawn ground (90% within {measured['p90']:.1f} m); "
            f"{measured['stopped']:.0%} stopped after 10 min simulated")


@check
def buildings_appear_in_their_place(base, page, ctx):
    """After a flight to New York the city stood on the rough terrain of the flight, then dropped up to 130 m."""
    page.goto(f"{base}/?buildings=1", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    page.evaluate("""() => {
      const { earth, buildings, Cesium } = window.earth, seen = window.__placed = new Map(), { camera } = earth.viewer;
      earth.scene.postRender.addEventListener(() => {
        for (const [key, { primitive }] of buildings.tiles) {
          if (!primitive?.show) { seen.delete(key); continue; }
          const now = Array.from({ length: 30 }, (_, i) => primitive.standing(Math.floor(i * primitive.grounds.length / 30)));
          const row = seen.get(key);
          // Pixels moved on screen since they appeared: ten metres far below a diving camera are nothing to see.
          const pixels = earth.scene.canvas.clientHeight / (2 * Math.tan(camera.frustum.fovy / 2)) /
            Math.max(100, Cesium.Cartesian3.distance(camera.positionWC, primitive.boundingSphere.center));
          const step = row?.version === primitive.version ? Math.max(...now.map((height, i) => Math.abs(height - row.last[i]))) * pixels : 0;
          seen.set(key, { version: primitive.version, last: now, moved: (row?.moved ?? 0) + step });
        }
      });
    }""")
    result = {}
    # The second visit finds the buildings of the first still in memory.
    for visit in ("first", "again"):
        page.evaluate("() => { window.__placed.clear(); window.earth.earth.flyTo({ lon: -73.9857, lat: 40.7484, range: 2200, pitch: -28, duration: 3 }); }")
        page.wait_for_timeout(3500)
        page.wait_for_function("""() => { const near = [...window.earth.buildings.tiles.values()].filter((tile) => Math.abs(tile.x - 4824) < 3 && Math.abs(tile.y - 6157) < 2);
          return near.length > 6 && near.every((tile) => tile.status === "ok" && tile.primitive.show) && window.earth.earth.globe.tilesLoaded; }""", timeout=20000)
        page.wait_for_timeout(700)
        result[visit] = page.evaluate("() => ({ tiles: window.__placed.size, moved: Math.max(...[...window.__placed.values()].map((row) => row.moved)) })")
        page.screenshot(path=str(OUT / f"buildings-in-place-{visit}.jpg"), type="jpeg", quality=80)
        assert result[visit]["moved"] < 8, result  # it was more than 60
        page.evaluate("() => { const { earth, Cesium } = window.earth; earth.viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(-73.98, 40.7, 4e6), duration: 1 }); }")
        page.wait_for_timeout(2500)
    return "; ".join(f"{visit} visit: {r['tiles']} tiles, moved {r['moved']:.1f} px at most" for visit, r in result.items())


@check
def buildings_fill_the_view(base, page, ctx):
    # After a flight the whole view has buildings, out to the far tiles, even when the terrain under the camera
    # is still coarse on landing (its height once read 11 km off, and no building was ever asked for).
    page.goto(f"{base}/?buildings=1&c=48.86,2.335,16,10,60", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_timeout(2500)
    shown = []
    for lon, lat in ((2.1734, 41.4036), (12.4924, 41.8902)):
        page.evaluate("([lon, lat]) => window.earth.earth.flyTo({ lon, lat, range: 1500, pitch: -30 })", [lon, lat])
        page.wait_for_timeout(2500)
        page.wait_for_function("""(lon) => {
          const x = (lon + 180) / 360 * 2 ** 14, near = [...window.earth.buildings.tiles.values()].filter((tile) => Math.abs(tile.x - x) < 8);
          return near.length >= 8 && near.every((tile) => tile.status === "ok" && (!tile.primitive || tile.primitive.show));
        }""", arg=lon, timeout=20000)
        shown.append(page.evaluate("() => [...window.earth.buildings.tiles.values()].filter((tile) => tile.primitive?.show).length"))
    page.screenshot(path=str(OUT / "buildings-after-flight.jpg"), type="jpeg", quality=80)
    return f"tiles shown: {shown}"


@check
def traffic_vehicle_models(base, page, ctx):
    # Every vehicle is a tiny 3D model (cars, vans, lorries, buses) in a random colour, drawn instanced;
    # there are no dots, close up or from kilometres up, and turning traffic off clears them.
    page.goto(f"{base}/?c=51.5031,-0.1500,17.4,20,55", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.evaluate("() => window.earth.traffic.set(true)")
    page.wait_for_function("() => Object.values(window.earth.traffic.drawn).reduce((a, b) => a + b, 0) >= 200", timeout=40000)
    kinds = page.evaluate("() => window.earth.traffic.drawn")
    assert kinds.get("car", 0) > kinds.get("bus", 0) and len(kinds) >= 3, kinds
    assert page.evaluate("""() => window.earth.earth.scene.primitives._primitives
      .filter((p) => p instanceof window.earth.Cesium.BillboardCollection).every((c) => !c.length || ![...Array(c.length).keys()].some((i) => c.get(i).show && c.get(i).scaleByDistance?.near === 300))"""), "traffic dots are still drawn"
    page.wait_for_timeout(600)
    page.screenshot(path=str(OUT / "traffic-models.jpg"), type="jpeg", quality=75)
    # From a few kilometres up they are still models, grown to stay visible.
    page.evaluate("() => { const E = window.earth, C = E.Cesium; E.earth.viewer.camera.setView({ destination: C.Cartesian3.fromDegrees(-0.13, 51.47, 2500), orientation: { pitch: -0.9 } }); }")
    page.wait_for_function("() => Object.values(window.earth.traffic.drawn).reduce((a, b) => a + b, 0) >= 200", timeout=30000)
    page.wait_for_timeout(1500)
    page.screenshot(path=str(OUT / "traffic-models-far.jpg"), type="jpeg", quality=75)
    assert page.evaluate("""() => {
      const { traffic } = window.earth;
      const count = () => Object.values(traffic.drawn).reduce((a, b) => a + b, 0);
      const before = count();
      traffic.setMax(100);
      const kept = count() === before;
      traffic.setMax(3000);
      return kept;
    }"""), "lowering density removed cars before they could finish their trips"
    page.evaluate("() => window.earth.traffic.set(false)")
    assert page.evaluate("() => Object.keys(window.earth.traffic.drawn).length") == 0
    return f"{sum(kinds.values())} 3D vehicles: " + ", ".join(f"{n} {k}" for k, n in sorted(kinds.items()))


@check
def satellite_model_on_ride(base, page, ctx):
    # Selecting keeps the map glyph. A ride shows the satellite model until that ride ends.
    page.goto(f"{base}/?layers=sat-stations", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("() => (window.earth.layers.state('sat-stations')?.features?.length ?? 0) > 0", timeout=60000)
    assert page.evaluate("() => window.earth.space.selectedModel") is None
    page.evaluate("""() => { const E = window.earth, st = E.layers.state('sat-stations');
      const f = st.features.find(f => /ISS/.test(f.properties.title)) ?? st.features[0];
      E.select({ layer: st.layer, feature: f, kind: 'satellite', key: String(f.properties['NORAD ID']) });
    }""")
    assert page.evaluate("() => window.earth.space.selectedModel") is None
    page.get_by_role("button", name="Ride along", exact=True).click()
    page.wait_for_function("() => window.earth.space.selectedModel?.shown", timeout=45000)
    model = page.evaluate("() => window.earth.space.selectedModel")
    assert model["kind"] == "station", model
    if "ISS" in page.evaluate("() => document.querySelector('.info-panel h2')?.textContent ?? ''"):
        assert model["file"] == "space/iss", model
    page.wait_for_timeout(1200)
    page.screenshot(path=str(OUT / "satellite-model.jpg"), type="jpeg", quality=75)
    page.evaluate("() => window.earth.space.stopRide()")
    assert page.evaluate("() => window.earth.space.selectedModel") is None
    return f"{model['kind']} model shown on ride, gone on exit"


def fly_and_settle(page, lon, lat, height, pitch=-0.6, heading=0.0):
    page.evaluate(f"""() => {{ const E = window.earth, C = E.Cesium; E.earth.viewer.camera.setView({{
      destination: C.Cartesian3.fromDegrees({lon}, {lat}, {height}), orientation: {{ heading: {heading}, pitch: {pitch} }} }});
      E.earth.viewer.camera.moveEnd.raiseEvent(); }}""")


def tiles_settled(page, timeout=60000):
    page.wait_for_function("() => { const t = window.earth.earth.cityMesh; return t && t.tilesLoaded; }", timeout=timeout)


@check
def national_buildings(base, page, ctx):
    # Surveyed national models load by themselves inside their country (3DBAG, swisstopo, PLATEAU), replace
    # the generated buildings there, and go again outside it.
    page.goto(f"{base}/?buildings=1", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    shown = []
    for mesh, lon, lat, heading, shot in (("3dbag", 4.4777, 51.9165, 0.3, "national-3dbag.jpg"),
                                          ("swissbuildings3d", 8.5417, 47.3700, 0.2, "national-swiss.jpg"),
                                          ("plateau", 139.7005, 35.6860, -0.4, "national-plateau.jpg")):
        fly_and_settle(page, lon, lat, 700, pitch=-0.5, heading=heading)
        page.wait_for_function(f"() => window.earth.earth.cityMeshId === '{mesh}' && window.earth.earth.cityMeshAuto", timeout=30000)
        tiles_settled(page, 90000)
        page.wait_for_timeout(800)
        page.screenshot(path=str(OUT / shot), type="jpeg", quality=75)
        shown.append(mesh)
    fly_and_settle(page, 2.3522, 48.8566, 900)
    page.wait_for_function("() => window.earth.earth.cityMeshId === ''", timeout=20000)
    return "auto-loaded " + ", ".join(shown) + "; unloaded over Paris"


@check
def buildings_stand_in_for_a_failed_model(base, page, ctx):
    # A city or national model whose server refuses, whole or tile by tile, leaves the generated buildings in its
    # place even with their switch off, and comes back by itself when the server does.
    refuse = lambda route: route.fulfill(status=403, body="no")
    hong_kong, swiss = "https://data.map.gov.hk/**", "https://3d.geo.admin.ch/**"
    # A building under some point in view, so tiles left over from the last city do not count.
    stood_in = """() => { const E = window.earth, { lon, lat } = E.earth.center();
      if (!E.earth.standInHere() || E.earth.cityMesh || !E.buildings.active || E.buildings.enabled) return false;
      for (let i = -8; i <= 8; i++) for (let j = -8; j <= 8; j++) if (E.buildings.onGround([lon + i * 0.0002, lat + j * 0.0002])) return true;
      return false; }"""
    page.route(hong_kong, refuse)
    page.route(swiss, lambda route: route.continue_() if route.request.url.endswith("/tileset.json") else refuse(route))
    try:
        page.goto(f"{base}/?buildings=0&mesh=hong-kong", wait_until="domcontentloaded")
        # The message stays for four seconds, and the buildings may take longer to come: it is looked for first.
        page.get_by_text("3D model not available right now: Hong Kong").first.wait_for(timeout=35000)
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.wait_for_function(stood_in, timeout=60000)
        assert page.evaluate("window.earth.earth.pickedCity") == "hong-kong" and "mesh=hong-kong" in page.url
        page.wait_for_function("window.earth.earth.scene.globe.tilesLoaded", timeout=60000)
        page.screenshot(path=str(OUT / "stand-in-hong-kong.jpg"), type="jpeg", quality=80)
        page.evaluate("window.earth.buildings.setEnabled(false)")
        assert not page.evaluate("window.earth.buildings.active"), "the switch still turns them off"

        fly_and_settle(page, 8.5417, 47.3700, 700, pitch=-0.5)
        page.wait_for_function(stood_in, timeout=60000)
        page.screenshot(path=str(OUT / "stand-in-zurich.jpg"), type="jpeg", quality=80)
        tries = page.evaluate("performance.getEntriesByType('resource').filter((r) => r.name.endsWith('swissbuildings3d.3d/v1/tileset.json')).length")
        page.evaluate("window.earth.earth.followNationalBuildings()")
        page.wait_for_timeout(1000)
        assert page.evaluate("window.earth.earth.cityMesh") is None, f"asked again at once after {tries}"
        page.unroute(swiss)
        page.evaluate("() => { const now = Date.now; Date.now = () => now() + 130000; window.earth.earth.followNationalBuildings(); }")
        page.wait_for_function("""() => { const E = window.earth; return E.earth.cityMeshId === 'swissbuildings3d' && !E.earth.standInHere()
          && !E.buildings.active && E.earth.cityMesh.statistics.numberOfTilesWithContentReady > 0; }""", timeout=60000)

        # The worldwide sets that need a key, with a made-up one and every answer refused here: nothing leaves this computer.
        for pattern in ("**/v1/3dtiles/**", "https://api.cesium.com/**", "https://*.ion.cesium.com/**"):
            page.route(pattern, refuse)
        page.goto(f"{base}/?buildings=0&c=48.8566,2.3522,16,0,40", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.evaluate("window.earth.earth.photorealSource = 'google'; window.earth.earth.config.google_browser_key = null; window.earth.earth.config.cesium_ion_token = 'made-up'")
        for turn, wanted in (("setPhotoreal", "wantsPhotoreal"), ("setOsmBuildings", "wantsOsmBuildings")):
            assert page.evaluate(f"window.earth.earth.{turn}(true)") is False
            page.wait_for_function(stood_in, timeout=60000)
            assert page.evaluate(f"window.earth.earth.{wanted} && window.earth.earth.globe.show"), turn
            page.evaluate(f"window.earth.earth.{turn}(false).then(() => window.earth.buildings.sync())")
            page.wait_for_function("!window.earth.buildings.active", timeout=5000)
        return ("Hong Kong refused whole and Zürich refused by tile both show generated buildings, as do Google's and Cesium's "
                "worldwide sets; Zürich's model returned by itself")
    finally:
        page.unroute_all()


@check
def lidar_terrain(base, page, ctx):
    # In the US the globe gets two more terrain levels from 1 m USGS lidar: Half Dome's summit comes out
    # within a few metres of its surveyed 2,694 m.
    with Keyless(page):
        page.goto(f"{base}/", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.wait_for_function("() => window.earth.earth.viewer.terrainProvider?.maximumLevel === 15", timeout=30000)
        height = page.evaluate("""async () => { const E = window.earth, C = E.Cesium;
          const [p] = await C.sampleTerrain(E.earth.viewer.terrainProvider, 15, [C.Cartographic.fromDegrees(-119.53316, 37.74604)]);
          return p.height; }""")
        assert 2660 < height < 2720, height
        fly_and_settle(page, -119.555, 37.735, 2600, pitch=-0.35, heading=1.2)
        page.wait_for_function("() => window.earth.earth.scene.globe.tilesLoaded", timeout=90000)
        page.wait_for_timeout(1000)
        page.screenshot(path=str(OUT / "lidar-yosemite.jpg"), type="jpeg", quality=75)
        return f"Half Dome summit at {height:.0f} m from 3DEP lidar"


@check
def open_buildings_heights(base, page, ctx):
    # Lagos: Overture has footprints without heights; Open Buildings 2.5D gives each tile a height grid.
    request = urllib.request.Request(f"{base}/api/v1/buildings/heights/14/8346/7897")
    with urllib.request.urlopen(request, timeout=120) as response:
        assert response.status == 200, response.status
        grid = response.read()
    import gzip as _gzip
    raw = _gzip.decompress(grid) if grid[:2] == b"\x1f\x8b" else grid
    assert len(raw) == 256 * 256 * 2, len(raw)
    tallest = max(int.from_bytes(raw[i:i + 2], "little") for i in range(0, len(raw), 2)) / 10
    assert tallest > 20, tallest
    page.goto(f"{base}/?buildings=1", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    fly_and_settle(page, 3.392, 6.448, 900, pitch=-0.55)
    page.wait_for_function("() => window.earth.buildings.count > 0", timeout=90000)
    page.wait_for_timeout(2500)
    page.screenshot(path=str(OUT / "open-buildings-lagos.jpg"), type="jpeg", quality=75)
    return f"height grid served (tallest {tallest:.0f} m); Lagos buildings drawn"


@check
def spain_dgt_cameras(base, page, ctx):
    status, data = api(base, "/api/v1/layers/spain-cameras/features")
    assert status == 200, (status, data)
    features = data["features"]
    assert len(features) > 1500 and all(f["properties"].get("photo", "").startswith("https://etraffic.dgt.es/") for f in features[:50])
    return f"{len(features)} DGT cameras with stills"


@check
def ndw_live_speeds(base, page, ctx):
    # Amsterdam's ring road: the traffic simulation drives roads next to NDW sensors at the measured speed.
    status, data = api(base, "/api/v1/traffic/ndw?west=4.85&south=52.33&east=4.95&north=52.40")
    assert status == 200 and len(data["sensors"]) > 10, (status, data)
    page.goto(f"{base}/", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    fly_and_settle(page, 4.9012, 52.3797, 1200, pitch=-0.7)
    page.evaluate("() => window.earth.traffic.set(true)")
    page.wait_for_function("() => window.earth.traffic.measured > 0", timeout=60000)
    measured = page.evaluate("() => window.earth.traffic.measured")
    assert "NDW" in page.evaluate("() => window.earth.traffic.status")
    page.wait_for_timeout(800)
    page.screenshot(path=str(OUT / "ndw-traffic.jpg"), type="jpeg", quality=75)
    page.evaluate("() => window.earth.traffic.set(false)")
    return f"{len(data['sensors'])} sensors in the box; {measured} roads at measured speeds"


@check
def ais_replay(base, page, ctx):
    # An AccessAIS extract dropped on the globe plays as a ship replay with its own bar.
    csv = ("MMSI,BaseDateTime,LAT,LON,SOG,COG,Heading,VesselName,IMO,CallSign,VesselType,Status,Length,Width,Draft,Cargo,TransceiverClass\n"
           + "".join(f"36700000{v},2024-01-01T00:{m:02d}:00,{29.70 + v * 0.01:.4f},{-95.0 + m * 0.002:.4f},10,90,90,SHIP {v},,,{70 if v % 2 else 80},0,180,30,9,,A\n"
                     for v in range(1, 6) for m in range(0, 50, 2)))
    page.goto(f"{base}/", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    loaded = page.evaluate("async (text) => window.earth.ships.load(new File([text], 'ais-sample.csv', { type: 'text/csv' }))", csv)
    assert loaded, "replay did not load"
    page.wait_for_function("() => window.earth.ships.shown === 5", timeout=15000)
    assert page.locator(".ais-player").is_visible()
    page.evaluate("() => window.earth.ships.seek(1500)")
    page.wait_for_timeout(2500)
    page.screenshot(path=str(OUT / "ais-replay.jpg"), type="jpeg", quality=75)
    page.evaluate("() => window.earth.ships.close()")
    assert page.locator(".ais-player").count() == 0
    return "5 vessels replayed from a CSV extract"


@check
def population_landcover_floods(base, page, ctx):
    # Keyless raster layers: each one's first tile answers with a PNG, and the population query counts people.
    status, data = api(base, "/api/v1/population?lat=6.45&lon=3.39&radius_km=1&radius_km=5")
    assert status == 200 and data["rings"][-1]["people"] > 100000 and data["land_cover"], data
    for path in ("/api/v1/tiles/worldpop/9/260/246.png", "/api/v1/tiles/worldcover/10/524/340.png"):
        with urllib.request.urlopen(base + path, timeout=120) as response:
            assert response.status == 200 and response.read(4) == b"\x89PNG", path
    page.goto(f"{base}/", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    fly_and_settle(page, 4.48, 51.92, 30000, pitch=-1.4)
    page.evaluate("() => window.earth.layers.setLayer('worldcover', true)")
    page.wait_for_timeout(6000)
    page.screenshot(path=str(OUT / "worldcover-rotterdam.jpg"), type="jpeg", quality=75)
    page.evaluate("() => window.earth.layers.setLayer('worldcover', false)")
    page.evaluate("() => window.earth.layers.setLayer('glofas-points', true)")
    fly_and_settle(page, 90.4, 23.8, 1500000, pitch=-1.5)
    page.wait_for_timeout(6000)
    page.screenshot(path=str(OUT / "glofas-points.jpg"), type="jpeg", quality=75)
    page.evaluate("() => window.earth.layers.setLayer('glofas-points', false)")
    return f"{data['rings'][-1]['people']:,} people within 5 km of Lagos Island; land cover and flood tiles drawn"


@check
def seafloor_3d(base, page, ctx):
    # The sea floor in 3D: the Puerto Rico Trench comes out thousands of metres deep, then back to sea level.
    page.goto(f"{base}/", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.evaluate("() => window.earth.earth.setSeafloor(true)")
    page.evaluate("() => window.earth.layers.setLayer('ocean-floor', true)")
    depth = page.evaluate("""async () => { const E = window.earth, C = E.Cesium;
      const [p] = await C.sampleTerrain(E.earth.viewer.terrainProvider, 8, [C.Cartographic.fromDegrees(-66.0, 19.7)]);
      return p.height; }""")
    assert depth < -4000, depth
    # Hawaii stands on the abyssal plain: its seamounts and flanks show the relief best.
    fly_and_settle(page, -156.9, 18.2, 22000, pitch=-0.22, heading=0.75)
    page.wait_for_timeout(9000)
    page.screenshot(path=str(OUT / "seafloor.jpg"), type="jpeg", quality=75)
    page.evaluate("() => window.earth.earth.setSeafloor(false)")
    page.evaluate("() => window.earth.layers.setLayer('ocean-floor', false)")
    return f"Puerto Rico Trench at {depth:.0f} m"


@check
def google_3d_tiles_budget(base, page, ctx):
    status, data = api(base, "/api/v1/tiles3d/usage")
    assert status == 200 and data["limit"] <= data["free_tier"] == 1000 and data["roots"] >= 0, data
    assert data["session_reused_for_s"] <= 3 * 3600, data
    return f"{data['roots']}/{data['limit']} Google 3D tiles sessions this month (free tier 1,000), direct tiles {data['direct_tiles']}"


@check
def boot_sequence(base, page, ctx):
    # Record every stage the splash shows, from the very first script.
    watch = """window.__bootLog = []; new MutationObserver(() => { const s = document.querySelector('#splash');
      if (s && s.dataset.stage && window.__bootLog.at(-1)?.stage !== s.dataset.stage)
        window.__bootLog.push({ stage: s.dataset.stage, progress: s.style.getPropertyValue('--boot-progress'), now: s.getAttribute('aria-valuenow'),
          text: s.querySelector('.splash-step')?.textContent, slow: 'slow' in s.dataset,
          tiles: window.earth?.earth?.globe?.tilesLoaded ?? null }); })
      .observe(document, { subtree: true, attributes: true, childList: true });"""
    page.add_init_script(watch)
    page.goto(f"{base}/", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    log = page.evaluate("window.__bootLog")
    timings = page.evaluate("window.earth.boot.timings")
    stages = [entry["stage"] for entry in log]
    assert stages == ["settings", "engine", "layers", "view", "ready", "done"], log
    assert [e["now"] for e in log] == ["0", "1", "2", "3", "4", "5"] and log[-1]["progress"] == "1", log
    # It opens finished: the opening imagery was loaded when the loading screen went. (Read at that moment:
    # right after, the opening camera move may already be asking for new tiles.) It never waits longer than twelve seconds
    # for that (main.js), and without a graphics card those can run out: then it has to have waited them all.
    assert log[-1]["tiles"] is True or (SOFTWARE_GL and timings["ready"] >= 11900), ("the loading screen lifted before the view was drawn", log[-1])
    assert all(k in timings for k in ("settings", "engine", "layers", "view", "ready", "total")), timings
    home = page.get_by_role("link", name="Panopta home")
    assert home.inner_text() == "" and home.get_attribute("href") == "/"
    assert home.locator("img").evaluate("img => img.complete && img.naturalWidth > 0 && img.currentSrc.endsWith('panopta.svg')")
    page.screenshot(path=str(OUT / "panopta-header.jpg"), type="jpeg", quality=85)
    # A slow server: the settings stage says why it is waiting. The settings request is held open (not slept
    # on: a sleeping handler would stall this script too) until the hint has shown, then let through.
    held = []
    page.route("**/api/v1/globe", lambda route: held.append(route))
    page.emulate_media(reduced_motion="no-preference")
    page.goto(f"{base}/", wait_until="domcontentloaded")
    splash_asset = "name => { const img = document.querySelector('.splash-logo'); return img?.complete && img.naturalWidth > 0 && img.currentSrc.endsWith(name); }"
    page.wait_for_function(splash_asset, arg="panopta-loading.svg", timeout=5000)
    page.screenshot(path=str(OUT / "panopta-loading.jpg"), type="jpeg", quality=85)
    page.emulate_media(reduced_motion="reduce")
    page.wait_for_function(splash_asset, arg="panopta.svg", timeout=5000)
    page.emulate_media(reduced_motion=None)
    page.wait_for_function("(s => s?.dataset.slow !== undefined && s.dataset.stage === 'settings')(document.querySelector('#splash'))", timeout=12000)
    hint = page.evaluate("document.querySelector('.splash-step').textContent")
    for route in held:
        route.continue_()
    page.unroute("**/api/v1/globe")
    assert "server" in hint and "settings" in hint, hint
    # A failing server: a readable failure that names the part that failed.
    page.route("**/api/v1/globe", lambda route: route.fulfill(status=500, content_type="text/html", body="<h1>Internal error</h1>"))
    page.goto(f"{base}/", wait_until="domcontentloaded")
    page.wait_for_function("document.querySelector('#splash')?.classList.contains('is-error')", timeout=15000)
    failure = page.evaluate("({ text: document.querySelector('.splash-step').textContent, stage: document.querySelector('#splash').dataset.stage })")
    page.screenshot(path=str(OUT / "boot-failure.jpg"), type="jpeg", quality=80)
    page.unroute("**/api/v1/globe")
    # Leave a working globe for the checks that reuse this page.
    page.goto(f"{base}/", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    assert failure["stage"] == "failed-settings" and "could not read its settings" in failure["text"], failure
    return (f"stages settings→engine→layers→view→done in {timings['total']} ms "
            f"({', '.join(f'{k} {v}' for k, v in timings.items() if k != 'total')}); slow hint after 6 s; readable settings failure")


@check
def vehicle_models(base, page, ctx):
    kinds = page.evaluate("""async () => {
      const m = await import('/static/earth/models.js');
      return { a320: m.aircraftKind('A320'), b744: m.aircraftKind('B744'), c172: m.aircraftKind('C172'), r44: m.aircraftKind('R44'),
               heli: m.aircraftKind('', 'A7'), tanker: m.shipKind('Tanker'), sail: m.shipKind('Sailing'),
               url: (await m.modelUrl('widebody')).slice(0, 5) };
    }""")
    assert kinds["a320"] == "narrowbody" and kinds["b744"] == "jumbo" and kinds["c172"] == "light", kinds
    assert kinds["r44"] == "helicopter" and kinds["heli"] == "helicopter", kinds
    assert kinds["tanker"] == "tanker" and kinds["sail"] == "sailboat" and kinds["url"] in ("blob:", "data:"), kinds
    return "aircraft and ship types map to their procedural models"


@check
def device_budget(base, page, ctx):
    budget = page.evaluate("() => ({ tier: window.earth.earth.budget?.tier, level: window.earth.earth.frames?.level, fps: window.earth.earth.frames?.fps })")
    assert budget["tier"] in ("low", "medium", "high"), budget
    assert budget["level"] is not None, budget
    return f"budget tier {budget['tier']}, detail level {budget['level']}"


@check
def interface_language(base, page, ctx):
    page.goto(base + "/")
    page.wait_for_function("() => window.earth?.control", timeout=90000)
    page.locator('.workspace-dock [data-tab="tools"]').click()  # the language list is in the Tools menu
    page.select_option("select.locale-picker", "es")
    page.wait_for_function("() => document.documentElement.lang === 'es'", timeout=10000)
    page.wait_for_timeout(800)
    label = page.locator("#connect-button").get_attribute("aria-label")
    page.screenshot(path=str(OUT / "spanish.jpg"), type="jpeg", quality=60)
    page.select_option("select.locale-picker", "ar")
    page.wait_for_function("() => document.documentElement.dir === 'rtl'", timeout=10000)
    page.select_option("select.locale-picker", "en")
    page.wait_for_function("() => document.documentElement.lang === 'en' && document.documentElement.dir !== 'rtl'", timeout=10000)
    assert label.strip() and label.strip() != "Connect through MCP", label
    return f"Spanish ({label.strip()!r}), Arabic right-to-left, and back to English"


@check
def keys_panel(base, page, ctx):
    status, keys = api(base, "/api/v1/keys")
    keys = keys["keys"] if isinstance(keys, dict) else keys
    assert status == 200 and keys and all("configured" in key for key in keys), keys
    for key in keys:
        assert "value" not in key, key
    status, data = api(base, "/api/v1/keys/NOT_A_KEY/test", {"value": "x"})
    assert status in (403, 404, 422), (status, data)
    return f"{len(keys)} keys listed without values; unknown names refused"


@check
def annotation_shapes(base, page, ctx):
    page.goto(base + "/?c=48.85,2.35,9,-60,0")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    status, line = api(base, "/api/v1/annotations", {"lat": 48.86, "lon": 2.33, "label": "Smoke line", "kind": "line",
                                                     "points": [[2.29, 48.858], [2.337, 48.861], [2.35, 48.853]], "fly": False})
    assert status == 201, line
    # The push stream should deliver it well inside the 5-second poll.
    page.wait_for_function("(id) => !!window.earth.annotations.data.entities.getById(String(id))", arg=line["id"], timeout=4000)
    request = urllib.request.Request(f"{base}/api/v1/annotations/{line['id']}", method="DELETE")
    urllib.request.urlopen(request, timeout=10).read()
    page.wait_for_function("(id) => !window.earth.annotations.data.entities.getById(String(id))", arg=line["id"], timeout=4000)
    return "a shared line appears within seconds over the event stream and disappears when deleted"


@check
def share_link_restores_search(base, page, ctx):
    page.goto(base + "/")
    page.wait_for_function("() => window.earth?.control", timeout=90000)
    page.evaluate("() => window.earth.control.restoreFilter({id: 'earthquakes', minimum: 4})")
    page.wait_for_function("() => window.earth.layers.state('earthquakes').filterSpec?.minimum === 4", timeout=30000)
    title = page.evaluate("""() => { const E = window.earth, st = E.layers.state('earthquakes');
      const f = st.features.filter(st.filter)[0]; E.select({ layer: st.layer, feature: f, kind: 'feature' }); return f.properties.title; }""")
    link = page.evaluate(r"""() => { const d = window.earth.scenes.snapshot();
      return btoa(unescape(encodeURIComponent(JSON.stringify(d)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }""")
    page.goto(base + "/#scene=" + link)
    page.reload()
    page.wait_for_function("() => window.earth?.layers?.state('earthquakes')?.filterSpec?.minimum === 4", timeout=60000)
    page.wait_for_function("(t) => window.earth?.scenes?.snapshot().selection?.title === t", arg=title, timeout=30000)
    return f"the link brought back the magnitude 4+ search and the selected quake ({title})"


@check
def cockpit_map_and_briefing(base, page, ctx):
    status, data = api(base, "/api/v1/flight/briefing?lat=51.47&lon=-0.45&altitude_ft=35000&track=270")
    assert status in (200, 503), (status, data)
    if status == 200:
        assert data["aloft"] is None or data["aloft"]["level_hpa"] == 250, data
    page.goto(base + "/?layers=flights")
    page.wait_for_function("() => window.earth?.layers?.features('flights').length > 50", timeout=90000)
    page.evaluate("""() => { const E = window.earth, list = E.layers.features('flights');
      const f = list.find((x) => Number(x.properties['Barometric altitude (ft)']) > 25000) ?? list[0];
      E.air.follow('flights', f, 'cockpit'); }""")
    page.wait_for_function("() => !document.querySelector('.cockpit-nd').hidden", timeout=30000)
    page.wait_for_function("() => (document.querySelector('.cockpit-brief')?.textContent ?? '').length > 20", timeout=30000)
    page.wait_for_timeout(2000)
    page.screenshot(path=str(OUT / "cockpit.jpg"), type="jpeg", quality=70)
    page.evaluate("() => window.earth.air.stop()")
    return "moving map drawn and weather briefing loaded in the cockpit"


@check
def close_street_detail(base, page, ctx):
    page.goto(base + "/?buildings=0&c=40.7484,-73.9857,18,0,0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    fly_and_settle(page, -73.986, 40.7489, 220, pitch=-1.2)
    for theme in ("dark", "osm"):
        page.evaluate("(theme) => window.earth.ui.setBasemap(theme, false)", theme)
        page.wait_for_function("""(theme) => {
          const { earth } = window.earth;
          const layer = earth.basemapLayers[0];
          return earth.basemapId === theme && earth.globe._surface._tilesToRender.some(tile =>
            tile.data?.imagery?.some(item => item.readyImagery?.imageryLayer === layer && item.readyImagery.level >= 17));
        }""", arg=theme, timeout=18000)
        page.wait_for_function("window.earth.earth.globe.tilesLoaded", timeout=15000)
        page.screenshot(path=str(OUT / f"close-street-detail-{theme}.png"))
    return "both street themes draw fresh vector tiles beyond the source zoom limit"


@check
def landmarks_positron_globe(base, page, ctx):
    page.goto(base + "/?buildings=1&c=40.7489,-73.986,16,0,0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.evaluate("window.earth.ui.setBasemap('dark', false)")
    assert page.evaluate("window.earth.earth.scene.mode === window.earth.Cesium.SceneMode.SCENE3D")
    page.wait_for_function("""() => {
      const { earth, buildings } = window.earth;
      return buildings.count > 0 && Array.from({length: earth.scene.primitives.length},
        (_, i) => earth.scene.primitives.get(i)).some(primitive =>
          primitive.show && primitive.ready && primitive.appearance?.fragmentShaderSource?.includes("matte charcoal"));
    }""", timeout=35000)
    for theme in ("dark", "osm"):
        page.evaluate("(theme) => window.earth.ui.setBasemap(theme, false)", theme)
        page.wait_for_function("""() => {
          const { earth } = window.earth;
          const layer = earth.basemapLayers[0];
          return earth.globe._surface._tilesToRender.some(tile => tile.data?.imagery?.some(item =>
            item.readyImagery?.imageryLayer === layer && item.readyImagery.level >= 14));
        }""", timeout=22000)
        page.screenshot(path=str(OUT / f"landmarks-positron-city-{theme}.png"))
    page.evaluate("""() => {
      const { earth, Cesium } = window.earth;
      earth.viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(-97, 39, 11500000) });
      earth.scene.requestRender();
    }""")
    page.wait_for_function("""() => window.earth.earth.globe._surface._tilesToRender.some(tile =>
      tile.data?.imagery?.some(item => item.readyImagery?.imageryLayer === window.earth.earth.basemapLayers[0] &&
        item.readyImagery.level >= 1))""", timeout=22000)
    page.screenshot(path=str(OUT / "landmarks-positron-globe.png"))
    # Check the tile paint in isolation so the normal globe queue cannot delay this probe.
    sample_context = page.context.browser.new_context()
    sample = sample_context.new_page()
    try:
        sample.goto(base + "/static/earth/positron.json")
        colors = sample.evaluate("""async () => {
          const { streetProvider } = await import('/static/earth/street-map.js');
          const paint = new OffscreenCanvas(512, 512).getContext("2d");
          const tile = async (x, y, z, theme) => {
            const provider = await streetProvider('https://tiles.openfreemap.org/planet', '', theme, false);
            const image = await provider.requestImage(x, y, z);
            paint.clearRect(0, 0, 512, 512);
            paint.drawImage(image, 0, 0);
            image.close();
          };
          const pixel = (x, y) => [...paint.getImageData(x, y, 1, 1).data];
          await tile(432, 1689, 12, "light");
          const day = pixel(256, 256);
          await tile(432, 1689, 12, "dark");
          const night = pixel(256, 256);
          await tile(0, 0, 1, "dark");
          const localY = lat => Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) * 512);
          const greenlandX = Math.floor((-42 + 180) / 180 * 512);
          // Cesium textures begin at the south edge. At this longitude 73° is
          // Greenland's interior and 55° is the ocean. Reversing a tile swaps them.
          return { day, night, greenland: pixel(greenlandX, 511 - localY(73)), ocean: pixel(greenlandX, 511 - localY(55)),
            northLimit: pixel(200, 511)[3] };
        }""")
        assert colors["day"] == [194, 200, 202, 255], colors
        assert colors["night"] == colors["ocean"] == [101, 103, 103, 255], colors
        assert colors["greenland"][0] < colors["ocean"][0] - 6 and colors["northLimit"] < 8, colors
    finally:
        sample_context.close()
    return "Positron tiles in both themes, detailed facades, and full globe projection"


@check
def street_mountain_and_landmark_render(base, page, ctx):
    with Keyless(page):
        page.goto(base + "/?buildings=1", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        watch_render = """() => {
          const { earth } = window.earth;
          window.streetRenderErrors = [];
          earth.scene.renderError.addEventListener((scene, error) => window.streetRenderErrors.push(String(error)));
          window.earth.ui.setBasemap("dark", false);
        }"""
        page.evaluate(watch_render)
        fly_and_settle(page, 75.445, 35.641, 4600, pitch=-0.4363, heading=0.2618)
        page.wait_for_function("""() => {
          const { earth } = window.earth;
          const visible = earth.globe._surface._tilesToRender;
          const drawn = (layer, level) => layer && visible.some(tile => tile.data?.imagery?.some(item =>
            item.readyImagery?.imageryLayer === layer && item.readyImagery.level >= level));
          return visible.some(tile => tile.level >= 12) && drawn(earth.basemapLayers[0], 0) && drawn(earth.streetReliefLayer, 12);
        }""", timeout=20000)
        # The keyless mesh has no normals to shade with, so the relief has to come from the elevation layer,
        # and it belongs to the street maps only.
        assert page.evaluate("window.earth.earth.globe.material === undefined && window.earth.earth.streetReliefLayer.alpha > 0.8")
        page.wait_for_function("window.earth.earth.globe.tilesLoaded", timeout=30000)
        page.screenshot(path=str(OUT / "positron-shigar-relief.png"))
        # Only two shades, handed over as raw bytes: Safari turns a see-through ImageBitmap into rainbow bands.
        shades = page.evaluate("""async () => {
          const provider = window.earth.earth.streetReliefLayer.imageryProvider;
          const { arrayBufferView: p } = await provider.requestImage(5812, 3224, 13);
          const seen = new Set();
          for (let i = 0; i < p.length; i += 4) seen.add(`${p[i]},${p[i + 1]},${p[i + 2]}`);
          return [...seen].sort();
        }""")
        assert shades == ["12,11,10", "219,212,194"], shades
        page.evaluate("window.earth.ui.setBasemap('esri', false)")
        assert page.evaluate("window.earth.earth.streetReliefLayer") is None
        page.evaluate("window.earth.ui.setBasemap('osm', false)")
        assert page.evaluate("window.earth.earth.streetReliefLayer.alpha < 0.7")
        assert page.evaluate("window.streetRenderErrors") == []
        page.goto(base + "/?buildings=1&c=40.6952,-73.9903,16,317,80", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.evaluate(watch_render)
        fly_and_settle(page, -73.9903, 40.6952, 155, pitch=-0.1745, heading=5.5327)
        page.wait_for_function("""() => {
          const { earth } = window.earth;
          const primitives = earth.scene.primitives;
          const models = Array.from({length: primitives.length}, (_, i) => primitives.get(i))
            .filter(model => model.id?.landmarkId && model.show && model.ready);
          if (models.length < 2 || !models.some(model => model.customShader?.fragmentShaderText?.includes("attributes.floodlight"))) return false;
          const paths = models.map(model => model._loader._gltfResource.url);
          return paths.every((url, i) => url.includes(`/designed/model/${models[i].id.landmarkId}/`));
        }""", timeout=35000)
        page.screenshot(path=str(OUT / "positron-skyline-night.png"))
        assert page.evaluate("window.streetRenderErrors") == []
        assert not page.locator(".cesium-widget-errorPanel").count()
        return "smooth shaded relief in Shigar and individually cached, lit models in Lower Manhattan"


@check
def reference_markers_and_standard_map(base, page, ctx):
    rows = {
        "flights": {"title": "SMOKE123", "ICAO address": "abc123", "Type": "A320", "Track (°)": 0,
                    "Ground speed (kt)": 100, "Barometric altitude (ft)": 4000,
                    "_from_lon": -97.5, "_from_lat": 32.7, "_to_lon": -96.8, "_to_lat": 33.1},
        "satellites": {"title": "Test satellite", "NORAD ID": 12345, "Altitude (km)": 420},
    }
    for layer, properties in rows.items():
        def fixture(route, _request, *, properties=properties):
            route.fulfill(json={"type": "FeatureCollection", "features": [{
                "type": "Feature", "geometry": {"type": "Point", "coordinates": [-97.3, 32.8]},
                "properties": properties}]})
        page.route(f"**/api/v1/layers/{layer}/features*", fixture)
    orbit_url = "**/api/v1/satellites/12345/orbit*"
    orbit_coords = [[lon, 32.8, 420000] for lon in range(-180, 181, 5)]
    page.route(orbit_url, lambda route: route.fulfill(json={
        "ring": orbit_coords, "ring_epoch": time.time(), "geometry": {
            "type": "LineString", "coordinates": [[lon, lat] for lon, lat, _ in orbit_coords]
        }
    }))
    track_url = "**/api/v1/aircraft/abc124/track"
    page.route(track_url, lambda route: route.fulfill(json={"path": [
        [time.time() - 60, -97.3, 32.79, 1200], [time.time() - 20, -97.3, 32.8, 1300]
    ]}))
    try:
        page.goto(base + "/?buildings=0&c=32.8,-97.3,12,0,0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        fly_and_settle(page, -97.3, 32.8, 25000, pitch=-1.53)
        page.evaluate("""async () => {
            const { layers } = window.earth;
            await layers.glyphs();
            layers.setLayer('flights', true);
            layers.setLayer('satellites', true);
        }""")
        page.wait_for_function("""() => ['flights','satellites'].every(id => {
            const st = window.earth.layers.state(id);
            return st?.renderer?.billboards(st)?.length;
        })""")
        marker = page.evaluate("""() => {
            const { layers, earth, Cesium } = window.earth;
            const icon = id => { const st = layers.state(id); return st.renderer.billboards(st).get(0); };
            const primitive = earth.scene.primitives, plane = icon('flights');
            window.stemLines = () => {
                const lines = Array.from({length: primitive.length}, (_, i) => primitive.get(i))
                    .map(p => p.buffer).filter(b => b?.count);
                if (!lines.length) return { lines: [] };
                const b = lines[0];
                const endpoint = i => {
                    const v = j => b.high[i * 3 + j] + b.low[i * 3 + j];
                    return Cesium.Cartographic.fromCartesian(new Cesium.Cartesian3(v(0), v(1), v(2)));
                };
                const ground = endpoint(0), satellite = endpoint(1);
                return { lines: lines.map(b => b.count), lon: Math.abs(ground.longitude - satellite.longitude),
                    lat: Math.abs(ground.latitude - satellite.latitude), height: satellite.height - ground.height };
            };
            return {
                plane: plane.image, rotation: plane.rotation, satellite: icon('satellites').image,
                lines: window.stemLines().lines, styles: layers.styleOptions('flights').map(s => s.id)
            };
        }""")
        assert "glyph|plane|#4fd1e8" in marker["plane"] and "glyph|satellite|#e599f7" in marker["satellite"], marker
        assert abs(marker["rotation"] - 0.785398) < 0.001 and marker["styles"] == ["icon"], marker
        assert marker["lines"] == [], marker  # only a satellite that is selected has a line down to the ground
        assert page.evaluate("window.earth.earth.basemapId") == "dark"
        assert page.get_by_role("link", name="© OpenStreetMap contributors").is_visible()
        assert page.locator("#map-attribution").get_by_role("link", name="OpenFreeMap").is_visible()
        page.wait_for_function("""() => {
          const { earth } = window.earth;
          const layer = earth.basemapLayers[0];
          return layer.ready && layer.imageryProvider.url.includes('tiles.openfreemap.org') &&
            earth.globe._surface._tilesToRender.some(tile => tile.data?.imagery?.some(item =>
              item.readyImagery?.imageryLayer === layer && item.readyImagery.level >= 3));
        }""", timeout=18000)
        assert page.evaluate("""() => {
          const { earth } = window.earth;
          const detail = earth.globe.maximumScreenSpaceError;
          const camera = earth.viewer.camera;
          camera.moveStart.raiseEvent();
          const stable = earth.globe.maximumScreenSpaceError === detail;
          camera.moveEnd.raiseEvent();
          return stable && earth.globe.maximumScreenSpaceError === detail;
        }""")
        page.wait_for_function("window.earth.earth.globe.tilesLoaded", timeout=15000)
        page.screenshot(path=str(OUT / "dark-street-map.jpg"), type="jpeg", quality=85)
        fly_and_settle(page, -97.355, 32.741, 1900, pitch=-1.53)
        page.wait_for_function("""() => {
          const { earth } = window.earth;
          const layer = earth.basemapLayers[0];
          return earth.globe._surface._tilesToRender.some(tile => tile.data?.imagery?.some(item =>
            item.readyImagery?.imageryLayer === layer && item.readyImagery.level >= 13));
        }""", timeout=15000)
        page.wait_for_function("window.earth.earth.globe.tilesLoaded", timeout=15000)
        page.screenshot(path=str(OUT / "dark-street-park.jpg"), type="jpeg", quality=85)
        page.evaluate("window.earth.ui.setBasemap('osm', false)")
        page.wait_for_function("""() => {
          const { earth } = window.earth;
          const layer = earth.basemapLayers[0];
          return earth.basemapId === 'osm' && layer.ready && layer.imageryProvider.url.includes('tiles.openfreemap.org') &&
            earth.globe._surface._tilesToRender.some(tile => tile.data?.imagery?.some(item =>
              item.readyImagery?.imageryLayer === layer && item.readyImagery.level >= 13));
        }""", timeout=15000)
        page.wait_for_function("window.earth.earth.globe.tilesLoaded", timeout=15000)
        page.screenshot(path=str(OUT / "light-street-park.jpg"), type="jpeg", quality=85)
        page.evaluate("window.earth.ui.setBasemap('dark', false)")
        page.evaluate("""() => {
            const { earth, Cesium } = window.earth;
            const camera = earth.viewer.camera;
            camera.lookAt(Cesium.Cartesian3.fromDegrees(-97.3, 32.8, 200000),
                          new Cesium.HeadingPitchRange(0.5, -0.6, 1100000));
            camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
            camera.moveEnd.raiseEvent();
            earth.scene.requestRender();
        }""")
        page.wait_for_function("window.earth.earth.globe.tilesLoaded", timeout=15000)
        page.screenshot(path=str(OUT / "satellite-altitude-stem.jpg"), type="jpeg", quality=85)
        page.locator('[data-tab="globe"]').click()  # the choice of the map lives in the Globe settings
        for basemap in ("esri", "dark", "esri"):
            choice = page.get_by_role("radio", name=page.evaluate(f"import('/static/earth/scene.js').then((m) => m.BASEMAPS.{basemap}.name)"), exact=True)
            choice.click()
            assert page.evaluate("window.earth.earth.basemapId") == basemap
        page.locator('[data-tab="globe"]').click()
        assert page.evaluate("window.earth.earth.basemapId") == "esri"
        page.evaluate("""() => {
            const E = window.earth;
            window.selectMarker = (id, kind, feature) => {
                const st = E.layers.state(id);
                const picked = feature || st.features[0];
                E.select({layer: st.layer, feature: picked, kind,
                          key: String(picked.properties['ICAO address'] ?? picked.properties['NORAD ID'])});
            };
            window.flightLines = () => E.earth.viewer.entities.values.filter(e => e.name === "Estimated flight route" ||
                                                                                   e.name === "Reported flight track");
            window.orbitSources = () => E.earth.viewer.dataSources.getByName("orbit");
        }""")
        assert page.evaluate("window.flightLines().length === 0 && window.orbitSources().length === 0")
        fly_and_settle(page, -97.3, 32.8, 240000, pitch=-1.45)
        page.evaluate("window.selectMarker('flights', 'aircraft')")
        assert page.evaluate("""() => {
            const [line, extra] = window.flightLines();
            if (extra || line?.name !== "Estimated flight route") return false;
            const { Cesium, earth } = window.earth;
            const points = line.polyline.positions.getValue(earth.viewer.clock.currentTime);
            const routeColor = line.polyline.material.color.getValue(earth.viewer.clock.currentTime);
            // Through the aircraft, from the departure airport on the ground, and at cruise height between.
            const plane = window.earth.ring.billboard.position;
            return routeColor.equals(Cesium.Color.fromCssColorString("#f4c14b").withAlpha(0.92)) &&
                   line.polyline.width.getValue(earth.viewer.clock.currentTime) === 2 &&
                   Cesium.Cartographic.fromCartesian(points[0]).height < 1 &&
                   points.length > 3 && points.some((point) => Cesium.Cartesian3.distance(point, plane) < 50);
        }""")
        page.evaluate("""() => new Promise(resolve => {
            const scene = window.earth.earth.scene;
            const detach = scene.postRender.addEventListener(() => { detach(); resolve(); });
            scene.requestRender();
        })""")
        page.wait_for_timeout(1200)  # Cesium packs the static polyline in a worker.
        page.screenshot(path=str(OUT / "selected-flight-route.jpg"), type="jpeg", quality=85)
        page.evaluate("""() => {
            const st = window.earth.layers.state('flights');
            const feature = {geometry: st.features[0].geometry,
                             properties: { title: 'SMOKE124', 'ICAO address': 'abc124' }};
            window.selectMarker('flights', 'aircraft', feature);
        }""")
        page.wait_for_function("window.flightLines().length === 1 && window.flightLines()[0].name === 'Reported flight track'")
        page.evaluate("window.selectMarker('satellites', 'satellite')")
        page.wait_for_function("window.orbitSources().length === 1")
        assert page.evaluate("window.flightLines().length === 0")
        page.wait_for_function("window.stemLines().lines.length > 0")
        stem = page.evaluate("window.stemLines()")
        assert stem["lon"] < 1e-7 and stem["lat"] < 1e-7 and stem["height"] > 410000, stem
        fly_and_settle(page, -97.3, 32.8, 14e6, pitch=-1.57)
        page.evaluate("""() => new Promise(resolve => {
            const scene = window.earth.earth.scene;
            const detach = scene.postRender.addEventListener(() => { detach(); resolve(); });
            scene.requestRender();
        })""")
        page.screenshot(path=str(OUT / "selected-satellite-orbit.jpg"), type="jpeg", quality=85)
        page.evaluate("window.earth.info.close()")
        assert page.evaluate("window.orbitSources().length === 0")
        page.evaluate("() => window.earth.layers.setLayer('satellites', false)")
        assert page.evaluate("""() => {
            const p = window.earth.earth.scene.primitives;
            return Array.from({length:p.length}, (_,i)=>p.get(i)).every(item=>!item.show || !item.buffer?.count);  // the line to the ground is hidden, not emptied
        }""")
    finally:
        page.unroute(orbit_url)
        page.unroute(track_url)
        for layer in rows:
            page.unroute(f"**/api/v1/layers/{layer}/features*")
    return "reference aircraft and satellite glyphs, one perpendicular satellite stem, a reversible choice of the street map, and paths scoped to the selected marker"


@check
def glass_address_search(base, page, ctx):
    calls = []
    def geocode(route, request):
        params = urllib.parse.parse_qs(urllib.parse.urlparse(request.url).query)
        calls.append(params)
        if params["q"][0].startswith("1601"):
            route.fulfill(status=404, json={"detail": "No matching house"})
            return
        row = {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-77.036552, 38.897639]},
               "properties": {"title": "1600 Pennsylvania Avenue Northwest", "Street": "Pennsylvania Avenue Northwest",
                              "House number": "1600", "subtitle": "Washington, DC 20500",
                              "Source": "US Census", "Pin": "Estimated along the block",
                              "Locality verified": "20500" in params["q"][0]}}
        route.fulfill(json=[row])

    places = "**/api/v1/places?*"
    page.route(places, geocode)
    page.route(OUTLINES, no_outline)
    try:
        page.goto(base + "/", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        box = page.locator("#search-input")
        box.fill("1600 Pennsylvania Ave NW")
        page.wait_for_timeout(400)
        assert not calls
        box.press("Enter")
        page.locator(".search-note").filter(has_text="Confirm the city").wait_for(timeout=5000)
        page.locator(".search-text small").filter(has_text="US Census, estimated along the block").wait_for(timeout=5000)
        assert not page.locator(".place-mark").count()
        box.fill("1601 Pennsylvania Ave NW, Washington DC 20500")
        box.press("Enter")
        page.locator(".search-note").filter(has_text="No matching house").wait_for(timeout=5000)
        box.fill("1600 Pennsylvania Ave NW, Washington DC 20500")
        box.press("Enter")
        page.locator(".place-mark-label").filter(has_text="1600 Pennsylvania").wait_for(timeout=10000)
        page.wait_for_function("Math.abs(window.earth.earth.center().lat - 38.8976) < .001", timeout=12000)
        assert len(calls) == 3 and all("suggest" not in params and "near" in params for params in calls)
        assert "Pennsylvania" not in page.evaluate("localStorage.getItem('panopta.recentPlaces') || ''")
        page.screenshot(path=str(OUT / "glass-address.png"))
    finally:
        page.unroute(places)
        page.unroute(OUTLINES)
    return "Address lookup waits for submission, looks near the view, labels the pin's source and pins a verified building"


@check
def addresses_land_in_the_middle_of_the_screen(base, page, ctx):
    """A house written the local way flies straight to its pin, in the middle of the screen even where the ground is
    high; a number the map lacks says so; and a slow service while typing is not reported as a failure."""
    houses = {"Marienplatz 8, München": (11.575549, 48.137687), "Paseo de la Reforma 222, Ciudad de México": (-99.1625, 19.4288),
              "Calle Potosí 1200, La Paz": (-68.1335, -16.4970)}
    def answer(route, request):
        params = urllib.parse.parse_qs(urllib.parse.urlparse(request.url).query)
        text = params["q"][0]
        if params["submitted"][0] != "true":
            route.fulfill(json={"places": [], "layers": [], "exact": None, "failed": "The place search failed: Photon"})
            return
        assert "near" in params, "an address is looked for near the view first"
        lon, lat = houses.get(text, (3.7126, 51.0488))
        known = text in houses
        about = {"title": text.split(",")[0], "subtitle": text.split(", ")[1], "Zoom": 18, "Source": "OpenStreetMap (Nominatim)"}
        about |= {"House number": "8", "Street": "x", "Locality verified": True, "Pin": "Exact"} if known else {"missing_number": "9457"}
        route.fulfill(json={"places": [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]}, "properties": about}],
                            "layers": [], "exact": 0 if known else None, "address": "found" if known else "missing"})

    pattern = "**/api/v1/basic/search?*"
    page.route(pattern, answer)
    page.route(OUTLINES, no_outline)
    placed = """([lon, lat]) => { const { Cesium: C, earth } = window.earth, s = earth.viewer.scene;
      const height = s.globe.getHeight(C.Cartographic.fromDegrees(lon, lat));
      if (height === undefined || !s.globe.tilesLoaded) return null;
      const at = C.SceneTransforms.worldToWindowCoordinates(s, C.Cartesian3.fromDegrees(lon, lat, height));
      return at && [Math.abs(at.x / s.canvas.clientWidth - .5), Math.abs(at.y / s.canvas.clientHeight - .5), height]; }"""
    off = []
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        box = page.locator("#search-input")
        for text, spot in houses.items():
            box.fill(text)
            page.locator(".search-note").filter(has_text="Press Enter to look it up").wait_for(timeout=5000)
            box.press("Enter")
            page.locator(".place-mark-label").filter(has_text=text.split(",")[0]).wait_for(timeout=10000)
            still(page)
            page.wait_for_function(f"(spot) => {{ const at = ({placed})(spot); return at && at[0] < .12 && at[1] < .12; }}", arg=spot, timeout=20000)
            off.append(round(page.evaluate(placed, spot)[2]))
        page.screenshot(path=str(OUT / "address-high-city.jpg"), type="jpeg", quality=85)
        assert "Marienplatz" not in page.evaluate("localStorage.getItem('panopta.recentPlaces') || ''")
        box.fill("Coupure 9457, Gent")
        box.press("Enter")
        page.locator(".search-note").filter(has_text="That house number is not on the map").wait_for(timeout=5000)
        page.screenshot(path=str(OUT / "address-missing-number.jpg"), type="jpeg", quality=85)
    finally:
        page.unroute(pattern)
        page.unroute(OUTLINES)
    return f"three houses on ground {off} m high are in the middle of the screen; a missing number is said"


@check
def glass_workspace(base, page, ctx):
    page.goto(base + "/", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    page.locator(".side-a").wait_for()
    page.screenshot(path=str(OUT / "glass.png"))
    page.locator('[data-tab="globe"]').click()
    assert page.locator("#drawer").is_visible() and not page.locator(".side-a").is_visible()
    page.locator("#connect-button").click()
    assert page.locator("#connect").is_visible() and page.locator("#drawer").is_visible()
    page.locator('[data-tab="layers"]').click()
    assert page.locator(".side-a").is_visible()
    page.locator("#connect").wait_for(state="hidden", timeout=2000)  # a press elsewhere puts the dropdown away
    page.locator(".workspace-focus").click()
    assert not page.locator(".workspace-dock").is_visible()
    page.locator(".workspace-focus").click()
    assert page.locator(".workspace-dock").is_visible()
    return "Glass dock switches panes and restores clean view"


@check
def visualization_detail(base, page, ctx):
    # The layer reads its feed again after a while. That feed knows nothing of the aircraft made up here, and would take it off.
    page.route("**/api/v1/layers/flights/features*", lambda route: route.abort())
    try:
        return _visualization_detail(base, page)
    finally:
        page.unroute("**/api/v1/layers/flights/features*")


def _visualization_detail(base, page):
    page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    page.evaluate("""() => {
      const {earth,layers,select} = window.earth;
      window.problems = [];
      earth.scene.renderError.addEventListener((_,e) => problems.push(String(e)));
      const feature = (coordinates, properties) => ({type:'Feature',geometry:{type:'Point',coordinates}, properties});
      const plane = feature([-97.3,32.8], {title:"TEST42","ICAO address":"abc123","Ground speed (kt)":460,
        "Track (°)":95,"Barometric altitude (ft)":30000,_from_lon:-99,_from_lat:32,_to_lon:-95,_to_lat:32});
      layers.pin("flights",[plane],{keep: () => true});
      select({layer:layers.state("flights").layer,feature:plane,kind:"aircraft",key:"abc123"});
      window.fixturePoint = feature;
    }""")
    def aim(lon, lat, distance, pitch):
        page.evaluate("""([lon,lat,distance,pitch]) => {
          const {earth,Cesium:C} = window.earth;
          const camera = earth.viewer.camera;
          camera.lookAt(C.Cartesian3.fromDegrees(lon,lat),new C.HeadingPitchRange(0,pitch,distance));
          camera.lookAtTransform(C.Matrix4.IDENTITY);
          camera.moveEnd.raiseEvent();
          earth.scene.requestRender();
        }""", [lon,lat,distance,pitch])
        page.wait_for_timeout(500)

    aim(-97.3, 32.8, 350000, pitch=-.95)
    movement = page.evaluate("""async () => {
      const {earth,ring,Cesium:C} = window.earth;
      const line = earth.viewer.entities.values.find(e=>e.name==="Estimated flight route");
      const first = C.Cartesian3.clone(ring.billboard.position);
      let gap = 0;
      // Sample consecutive rendered frames. Bound the wait if a renderer stalls.
      await new Promise((resolve, reject) => {
        let frames = 0;
        const timer = setTimeout(() => { off(); reject(Error("No aircraft frames")); }, 5000);
        const off = earth.scene.postRender.addEventListener(() => {
          try {
            const nearest = Math.min(...line.polyline.positions.getValue().map((p) => C.Cartesian3.distance(p, ring.billboard.position)));
            gap = Math.max(gap, nearest);
            if (++frames < 6) return earth.scene.requestRender();
            resolve();
          } catch (error) { reject(error); }
          clearTimeout(timer);
          off();
        });
        earth.scene.requestRender();
      });
      return [gap,C.Cartesian3.distance(first,ring.billboard.position)];
    }""")
    assert movement[0] < .01 and movement[1] > 1, movement
    page.screenshot(path=str(OUT / "route-detail.png"))
    page.evaluate("""() => {
      const {layers} = window.earth;
      layers.setLayer("flights",false);
      layers.pin("earthquakes",Array.from({length:700},(_,i)=>fixturePoint(
        [-97.3+Math.sin(i)*i/1500,32.8+Math.cos(i*3.86)*i/1500],{title:"Event "+i,Magnitude:3})));
      layers.setStyle("earthquakes","hex3d");
      window.density = () => layers.state("earthquakes").agg;
    }""")
    aim(-97.3, 32.8, 36000, pitch=-.55)
    page.wait_for_function("density()?.ground?.ready || problems.length",timeout=10000)
    assert not page.evaluate("problems")
    page.screenshot(path=str(OUT / "hex-detail.png"))
    page.evaluate("void (window.fixedGrid = density().ground)")
    aim(-97.3, 32.8, 140000, pitch=-.65)
    assert page.evaluate("fixedGrid === density().ground")
    threshold = page.evaluate("density().detailHeight")
    aim(-97.3, 32.8, threshold * 1.4, pitch=-1.57079)
    page.wait_for_function("fixedGrid === density().ground && density().alpha > 0 && density().alpha < 158 && density().billboards?.show")
    page.screenshot(path=str(OUT / "hex-transition.png"))
    aim(-97.3, 32.8, 140000, pitch=-.65)
    page.evaluate("window.earth.layers.setStyle('earthquakes','heat')")
    page.wait_for_function("density()?.imagery",timeout=8000)
    page.wait_for_timeout(900)
    page.screenshot(path=str(OUT / "heat-detail.png"))
    page.evaluate("void (window.fixedHeat = density().imagery)")
    aim(-97.3, 32.8, 60000, pitch=-1.3)
    assert page.evaluate("fixedHeat === density().imagery && fixedHeat.show")
    aim(-97.3, 32.8, page.evaluate("density().detailHeight") * 1.4, pitch=-1.57079)
    page.wait_for_function("fixedHeat === density().imagery && fixedHeat.alpha > 0 && fixedHeat.alpha < 1 && density().billboards?.show")
    page.screenshot(path=str(OUT / "heat-transition.png"))
    aim(-97.3, 32.8, 6000, pitch=-1.4)
    page.wait_for_function("density().billboards?.length && !density().imagery.show",timeout=6000)
    page.screenshot(path=str(OUT / "heat-points.png"))
    page.evaluate("""() => {
      const {layers} = window.earth;
      layers.setLayer("earthquakes",false);
      layers.setStyle("earthquakes","size");
      layers.pin("aurora", Array.from({length:120},(_,i)=>fixturePoint(
        [-120+2*(i%40),64+2*Math.floor(i/40)+2*Math.round(Math.sin(i%40/5))],
        {title:"Aurora probability","Probability (%)":30+i%64})));
    }""")
    aim(-82, 66, 2200000, pitch=-.55)
    page.wait_for_timeout(1500)
    assert not page.evaluate("problems"), page.evaluate("problems")
    assert page.evaluate("window.earth.layers.styleOf('aurora')") == "aurora"
    page.screenshot(path=str(OUT / "aurora-preview.png"))
    page.evaluate("window.earth.layers.setLayer('aurora',false)")
    assert page.evaluate("!window.earth.layers.state('aurora').agg")
    return "Aircraft anchor, raised bins, density handoff and forecast curtains"


@check
def corner_mark_curls_while_loading(base, page, ctx):
    # The corner mark stands still, curls while a layer that was just switched on is loading, and stops after. Each run
    # is a copy of its own (busy.js), so that it starts and ends as the still mark.
    page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    mark = "() => document.querySelector('.brand-mark').src"
    assert page.evaluate(mark).endswith("/panopta.svg"), page.evaluate(mark)
    held = []
    pattern = "**/api/v1/layers/earthquakes/features*"
    page.route(pattern, lambda route: held.append(route))
    try:
        page.evaluate("window.earth.layers.setLayer('earthquakes', true)")
        page.wait_for_function("() => document.querySelector('.brand-mark[data-curling]')?.complete", timeout=5000)
        assert page.evaluate(mark).startswith("blob:"), page.evaluate(mark)
        page.screenshot(path=str(OUT / "corner-mark-loading.jpg"), type="jpeg", quality=85)
        for route in held:
            route.fulfill(json={"type": "FeatureCollection", "features": [], "fetched_at": "2026-12-20T00:00:00Z"})
        page.wait_for_function("() => document.querySelector('.brand-mark').src.endsWith('/panopta.svg')", timeout=5000)
        assert not page.locator(".brand-mark[data-curling]").count()
    finally:
        page.unroute(pattern)
        page.evaluate("window.earth.layers.setLayer('earthquakes', false)")
    return "Corner mark curls while a switched-on layer loads and stands still after"


@check
def opening_zoom(base, page, ctx):
    page.set_viewport_size({"width": 1440, "height": 900})
    page.goto(base + "/", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    diameter = page.evaluate("""() => {
      const {earth, Cesium:C} = window.earth;
      const camera = earth.viewer.camera;
      const angle = Math.asin(C.Ellipsoid.WGS84.maximumRadius / C.Cartesian3.magnitude(camera.positionWC));
      return earth.scene.canvas.clientHeight * Math.tan(angle) / Math.tan(camera.frustum.fovy / 2);
    }""")
    page.screenshot(path=str(OUT / "opening-zoom.png"))
    # The whole globe fits between the top pills and the foot row, 10 px clear of each.
    room = page.evaluate("() => document.querySelector('.bottom-row').getBoundingClientRect().top - document.querySelector('.topbar').getBoundingClientRect().bottom")
    assert abs(diameter - (room - 20)) < 6, (diameter, room)
    assert page.locator(".side-a").bounding_box()["width"] <= 273
    assert page.locator("#camera-coordinates").bounding_box()["y"] > 800
    assert page.locator(".nav-map:visible,.nav-orbit:visible").count() == 0
    labels = page.locator(".nav-labels")
    before = labels.get_attribute("aria-pressed")
    labels.click()
    assert labels.get_attribute("aria-pressed") != before
    labels.click()
    page.locator(".nav-3d").click()
    page.wait_for_timeout(900)
    page.locator('[data-control="view.top-down"]').wait_for(state="visible", timeout=3000)
    angle = page.evaluate("""() => {
      const {scene,viewer} = window.earth.earth;
      const C = window.earth.Cesium;
      const target = viewer.camera.pickEllipsoid(new C.Cartesian2(720,450));
      const local = C.Matrix4.inverseTransformation(C.Transforms.eastNorthUpToFixedFrame(target),new C.Matrix4());
      const heading = () => {
        const pos = C.Matrix4.multiplyByPoint(local,viewer.camera.positionWC,new C.Cartesian3());
        return Math.atan2(pos.y,pos.x);
      };
      const start = heading();
      for (const [type, rotation] of [["gesturestart",0], ["gesturechange",20], ["gesturechange",30], ["gestureend",30]]) {
        scene.canvas.dispatchEvent(Object.assign(new Event(type, {cancelable:true}), {rotation,scale:1}));
      }
      return Math.cos(heading() - start);
    }""")
    assert abs(angle - 0.866) < .04, angle
    page.locator('[data-control="view.top-down"]').click(timeout=4000)
    page.locator(".nav-3d").wait_for(state="visible", timeout=3000)
    page.wait_for_timeout(600)
    height = page.evaluate("""() => {
      const {scene,viewer} = window.earth.earth;
      for (const [type, scale] of [["gesturestart",1], ["gesturechange",1.2], ["gestureend",1.2]]) {
        scene.canvas.dispatchEvent(Object.assign(new Event(type, {cancelable:true}), {scale,rotation:0,clientX:720,clientY:450}));
      }
      return viewer.camera.positionCartographic.height;
    }""")
    page.wait_for_function("h => window.earth.earth.viewer.camera.positionCartographic.height < h * .96", arg=height, timeout=3000)
    return f"Opening globe spans {diameter:.0f}px at 1440 × 900"


@check
def moving_selection(base, page, ctx):
    page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    orbit = "**/api/v1/satellites/32903/orbit*"
    page.route(orbit, lambda route: route.fulfill(json={"ring": [[-98,36,549000],[-97,36,549000],[-96,36,549000]], "ring_epoch": time.time()}))
    try:
        page.evaluate("""() => {
          const {layers, select, space} = window.earth;
          const feature = {type:"Feature",geometry:{type:"Point",coordinates:[-97,36]},
            properties:{title:"STARLINK-32903","NORAD ID":32903,"Altitude (km)":549,
              _time:Date.now()/1000,_next_lon:-93,_next_lat:37,_next_alt_km:550,_next_seconds:60}};
          layers.pin("sat-starlink",[feature, {...feature, geometry:{type:"Point",coordinates:[-96,36]},
            properties:{title:"Neighbor","NORAD ID":32904,"Altitude (km)":550}}]);
          const primitives = window.earth.earth.scene.primitives;
          window.altitudeLine = Array.from({length:primitives.length}, (_,i) => primitives.get(i))
            .find(p => p.buffer?.segment && p._bounds?.radius === 6e7);
          if (window.altitudeLine.show) throw Error("Unselected satellite has a line");
          select({layer:layers.state("sat-starlink").layer,feature,kind:"satellite"});
          const {earth, Cesium:C} = window.earth;
          earth.viewer.camera.lookAt(C.Cartesian3.fromDegrees(-97,36),
            new C.HeadingPitchRange(0,-1.25,2000000));
          earth.viewer.camera.lookAtTransform(C.Matrix4.IDENTITY);
        }""")
        def check_endpoint():
            page.locator(".satellite-subpoint:not(.is-below)").wait_for(state="visible", timeout=4000)
            gap = page.evaluate("""() => {
              const {earth, Cesium:C} = window.earth;
              const {high,low} = altitudeLine.buffer;
              const foot = new C.Cartesian3(high[0]+low[0],high[1]+low[1],high[2]+low[2]);
              const point = C.SceneTransforms.worldToWindowCoordinates(earth.scene,foot);
              const box = document.querySelector(".satellite-subpoint").getBoundingClientRect();
              return Math.hypot(box.x+box.width/2-point.x,box.y+box.height/2-point.y);
            }""")
            assert gap < 1, gap

        page.wait_for_timeout(1200)
        check_endpoint()
        page.screenshot(path=str(OUT / "satellite-oklahoma.png"))
        page.evaluate("""() => {
          window.earth.space.ride(window.earth.ring.target.feature);
        }""")
        page.wait_for_function("window.earth.space.selectedModel?.shown", timeout=12000)
        look = """() => {
              const {earth,space,ring,Cesium:C} = window.earth;
              const cam = earth.viewer.camera;
              const point = ring.billboard.computeScreenSpacePosition(earth.scene);
              return [C.Cartesian3.magnitude(cam.position), Math.atan2(cam.position.x,cam.position.y),
                Math.hypot(point.x-earth.scene.canvas.clientWidth/2, point.y-earth.scene.canvas.clientHeight/2), !!space.riding];
            }"""

        def view():
            return page.evaluate(look)

        def until(so, *given):
            # A press moves the camera with the next frame, and on a slow computer that frame may be half a second away.
            page.wait_for_function(f"(given) => {{ const [distance, turn, off] = ({look})(), pitch = window.earth.earth.viewer.camera.pitch; return {so}; }}", arg=list(given), timeout=8000)
        assert page.evaluate("altitudeLine.show && altitudeLine.buffer.count === 2")
        initial = view()
        page.mouse.move(810, 430)
        page.mouse.wheel(0, -400)
        until("distance < given[0] && off < 1", initial[0])
        page.wait_for_timeout(700)
        closer = view()
        assert closer[0] < initial[0] and closer[2] < 1, (initial, closer)
        page.mouse.down()
        page.mouse.move(970, 490, steps=12)
        page.mouse.up()
        until("Math.abs(turn - given[0]) > .01 && off < 1", closer[1])
        page.wait_for_timeout(500)
        rotated = view()
        assert abs(rotated[1]-closer[1]) > .01 and rotated[2] < 1 and rotated[3], rotated
        marker = page.locator(".satellite-subpoint.is-below")
        bounds = marker.bounding_box(timeout=3000)
        assert bounds and 0 < bounds["y"] < page.viewport_size["height"] - 70
        page.screenshot(path=str(OUT / "moving-ride.png"))
        page.locator('[data-control="view.zoom-out"]:visible').first.click()
        page.wait_for_timeout(800)
        until("distance > given[0]", rotated[0])
        page.locator('[data-view="ground"]:visible').first.click()
        page.wait_for_timeout(300)
        until("pitch < -1.5")
        check_endpoint()
        page.screenshot(path=str(OUT / "satellite-ground.png"))
        page.locator('[data-control="view.tilt-3d"]:visible').first.click()
        page.wait_for_timeout(300)
        until("pitch > -1")
        check_endpoint()
        page.screenshot(path=str(OUT / "satellite-ground-angled.png"))
        page.locator('[data-view="orbit"]:visible').first.click()
        page.wait_for_timeout(300)
        until("off < 1")
        page.mouse.move(800, 420)
        page.mouse.wheel(130, 0)
        page.wait_for_timeout(300)
        until("Math.abs(turn) > .1 && off < 1")
        assert abs(view()[1]) > .1 and view()[2] < 1
        page.keyboard.press("Escape")
        assert not page.evaluate("window.earth.space.riding")
        page.evaluate("""() => {
          const {layers, select, air} = window.earth;
          const feature = {type:"Feature", geometry:{type:"Point",coordinates:[-90,24]},
            properties:{title:"SMOKE842","ICAO address":"abc123","Track (°)":122,
              "Barometric altitude (ft)":39000,"Ground speed (kt)":505}};
          layers.pin("flights",[feature]);
          select({layer:layers.state("flights").layer,feature,kind:"aircraft",key:"abc123"});
          air.follow("flights",feature);
        }""")
        page.wait_for_function("!!window.earth.earth.viewer.trackedEntity")
        page.wait_for_timeout(900)
        until("off < 1")  # the camera has caught up with the aircraft; from here on it has to stay with it
        assert not page.evaluate("altitudeLine.show")
        assert page.locator(".satellite-subpoint").is_hidden()
        gaps = []
        for _ in range(12):
            page.wait_for_timeout(45 * TIMEOUT_SCALE)
            gaps.append(view()[2])
        page.screenshot(path=str(OUT / "moving-flight.png"))
        assert max(gaps) < 1, gaps
    finally:
        page.unroute(orbit)
    return "Ride zoom and drag persist and both moving reticles stay centered"


@check
def glass_point_labels(base, page, ctx):
    page.goto(base + "/", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    page.locator(".side-a-search").fill("Earthquake")
    page.evaluate("""() => {
      const {layers, earth, Cesium} = window.earth;
      // Open Pacific, at the opening height: no country name sits near the test point, whatever the time zone.
      const camera = earth.viewer.camera;
      camera.setView({ destination: Cesium.Cartesian3.fromDegrees(-150, 5, camera.positionCartographic.height) });
      const {lon, lat} = earth.center();
      layers.pin("earthquakes", [[lon,lat],[lon+180, -lat]].map((coordinates, i) => ({
        type:"Feature", geometry:{type:"Point", coordinates}, properties:{title:i ? "Hidden test" : "Test epicentre", Magnitude:5}
      })));
    }""")
    label = page.locator(".feature-label:visible")
    label.first.wait_for(timeout=8000)
    assert label.all_text_contents() == ["Test epicentre"]
    page.evaluate("""() => {
      const {layers, select} = window.earth;
      select({layer:layers.state("earthquakes").layer,feature:layers.features("earthquakes")[0]});
    }""")
    page.locator(".feature-label.is-selected:visible").wait_for(timeout=5000)
    page.wait_for_timeout(350)
    page.screenshot(path=str(OUT / "glass-selection.png"))
    page.get_by_role("button", name="Military context").click()
    page.locator(".awareness-panel").wait_for(state="visible", timeout=5000)
    page.wait_for_timeout(350)
    assert page.evaluate("""() => {
      const stack = document.querySelector("#panels");
      const style = getComputedStyle(stack);
      stack.scrollTop = stack.scrollHeight;
      return style.scrollbarWidth === "none" && style.backgroundColor === "rgba(0, 0, 0, 0)";
    }""")
    page.screenshot(path=str(OUT / "glass-context.png"))
    page.get_by_role("button", name="Close military context").click()
    assert page.locator(".side-a-search").input_value() == "Earthquake"
    # The layers list fills the bottom of the left side and the details the bottom of the right, clear of each other.
    left = page.locator(".side-a").bounding_box()
    right = page.locator(".info-panel").bounding_box()
    assert left["x"] + left["width"] <= right["x"], (left, right)
    assert min(left["y"], right["y"]) > page.viewport_size["height"] * 0.3, (left, right)
    page.locator('[data-tab="inspect"]').click()
    assert page.locator(".info-panel").is_hidden()
    page.locator('[data-tab="inspect"]').click()
    assert page.locator(".info-panel").is_visible()
    page.evaluate("window.earth.layers.setLayer('earthquakes',false)")
    label.first.wait_for(state="hidden", timeout=5000)
    orbit = "**/api/v1/satellites/32903/orbit*"
    import math
    ring = [[lon, 24 * math.cos(math.radians(lon + 90)), 549000] for lon in range(-180, 181, 2)]
    page.route(orbit, lambda route: route.fulfill(json={"ring": ring, "ring_epoch": time.time()}))
    try:
        page.evaluate("""() => {
          const { layers, select } = window.earth;
          const feature = {type:"Feature",geometry:{type:"Point",coordinates:[-90,24]},
            properties:{title:"STARLINK-32903", "NORAD ID":32903, "Altitude (km)":549, "Period (min)":95.5, "Inclination (°)":53.2}};
          layers.pin("sat-starlink", [feature]);
          select({layer:layers.state("sat-starlink").layer,feature,kind:"satellite"});
        }""")
        page.locator(".feature-label.is-selected:visible").filter(has_text="STARLINK-32903").wait_for(timeout=5000)
        page.wait_for_timeout(400)
        assert page.locator(".satellite-sketch").evaluate("img => img.naturalWidth > 0")
        assert not page.locator(".cesium-widget-errorPanel").count()
        page.screenshot(path=str(OUT / "glass-satellite.png"))
        page.locator(".info-head button").click()
        assert page.locator(".side-a-search").input_value() == "Earthquake"
    finally:
        page.unroute(orbit)
    return "Point captions respect horizon, selection, pane switching and layer visibility"


@check
def new_sidebar_and_styles(base, page, ctx):
    # The new sidebar finds and turns on a layer, its card switches the drawing style and opacity,
    # and a cluster click zooms in. It is the only sidebar: an old link or saved choice of the classic one opens it too.
    feed = "**/api/v1/layers/earthquakes/features*"
    quakes = [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [-120 + (i % 40) * 0.6, 34 + (i // 40) * 0.5]},
               "properties": {"title": f"Test quake {i}", "Magnitude": 2 + (i % 50) / 10}} for i in range(400)]
    page.route(feed, lambda route: route.fulfill(json={"type": "FeatureCollection", "fetched_at": "2026-12-13T12:00:00Z", "features": quakes}))
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        sidebar = page.locator("aside.side-a")
        sidebar.wait_for()
        page.wait_for_function("window.earth.layers.glyphs && document.querySelector('.side-a svg') !== null", timeout=20000)
        sidebar.get_by_label("Search layers and topics").fill("earthquakes")
        sidebar.locator(".side-a-body > div > .side-a-members").get_by_role("checkbox", name="Earthquakes worldwide (USGS)", exact=True).check()
        page.wait_for_function("window.earth.layers.state('earthquakes')?.features?.length === 400", timeout=20000)
        options = page.evaluate("window.earth.layers.styleOptions('earthquakes').map((o) => o.id)")
        assert {"icon", "cluster", "hexcount", "heat"} <= set(options), options
        sidebar.get_by_role("button", name="Settings for Earthquakes worldwide (USGS)", exact=True).click()
        select = sidebar.locator(".side-a-member > .side-a-card select")
        for style in ("cluster", "hexcount", "heat", "size"):
            if style in options:
                select.select_option(style)
                page.wait_for_function(f"window.earth.layers.styleOf('earthquakes') === '{style}'")
                page.wait_for_timeout(700)
                page.screenshot(path=str(OUT / f"new-sidebar-{style}.jpg"), type="jpeg", quality=80)
        sidebar.get_by_label("Opacity of Earthquakes worldwide (USGS)").fill("40")
        sidebar.get_by_label("Opacity of Earthquakes worldwide (USGS)").dispatch_event("change")
        page.wait_for_function("Math.abs(window.earth.layers.opacityOf('earthquakes') - 0.4) < 0.01")
        select.select_option("cluster")
        page.wait_for_timeout(700)
        before = page.evaluate("window.earth.earth.viewer.camera.positionCartographic.height")
        clicked = page.evaluate("""() => { const { earth, layers } = window.earth;
          const id = { kind: 'cluster', layerId: 'earthquakes', count: 10, west: -120, south: 34, east: -114, north: 38 };
          layers.zoomToCluster(id); return true; }""")
        assert clicked
        page.wait_for_function(f"window.earth.earth.viewer.camera.positionCartographic.height < {before} * 0.8", timeout=10000)
        page.evaluate("""() => { window.earth.layers.setLayer('earthquakes', false);
          const prefs = JSON.parse(localStorage.getItem('panopta.earth.prefs') || '{}');
          localStorage.setItem('panopta.earth.prefs', JSON.stringify({ ...prefs, sidebar: 'classic' })); }""")
        page.goto(base + "/?buildings=0&sidebar=classic", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        assert sidebar.is_visible() and not page.locator("#rail").count()
        page.locator('[data-tab="tools"]').click()
        assert page.get_by_role("menuitem").count() >= 5 and not page.get_by_text("classic", exact=False).count()
    finally:
        page.unroute(feed)
    return "new sidebar turns layers on, switches styles and opacity, zooms into a cluster, and opens for old links to the classic one"


@check
def sidebar_layer_settings_expand_in_place(base, page, ctx):
    feed = "**/api/v1/layers/internet-outages/features*"
    page.route(feed, lambda route: route.fulfill(json={"type": "FeatureCollection", "features": []}))
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        sidebar = page.locator("aside.side-a")
        sidebar.get_by_label("Search layers and topics").fill("internet outages")
        layer = sidebar.locator(".side-a-body > div > .side-a-members > li").filter(
            has=page.get_by_role("checkbox", name="Internet outages", exact=True))
        layer.get_by_role("checkbox").check()
        assert sidebar.locator(".side-a-card").count() == 0
        button = layer.get_by_role("button", name="Settings for Internet outages", exact=True)
        button.click()
        settings = layer.locator(".side-a-card")
        assert settings.get_by_label("Opacity of Internet outages").is_visible()
        assert settings.bounding_box()["y"] > button.bounding_box()["y"]
        assert sidebar.locator(":scope > .side-a-card").count() == 0
        page.screenshot(path=str(OUT / "sidebar-outage-settings.png"))
        button.click()
        assert settings.is_hidden() and layer.get_by_role("checkbox").is_checked()
        sidebar.locator(".side-a-chip-main").filter(has_text="Internet outages").click()
        assert sidebar.locator("[data-topic] .side-a-member .side-a-card").is_visible()
        return "outage settings open directly below their layer, including from the active-layer chip"
    finally:
        page.unroute(feed)


@check
def sidebar_lists_every_layer(base, page, ctx):
    # Every layer in the catalog has one place in the new sidebar, reachable without searching.
    page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    sidebar = page.locator("aside.side-a")
    sidebar.locator("[data-topic]").first.wait_for()
    listed = []
    topics = page.eval_on_selector_all(".side-a [data-topic]:not([data-topic^='tool-'])", "rows => rows.map(row => row.dataset.topic)")
    for topic in topics:
        row = sidebar.locator(f'[data-topic="{topic}"]')
        row.locator(".side-a-topic-main").click()
        listed += row.locator(".side-a-members input").evaluate_all("boxes => boxes.map(box => box.dataset.focus.split('/')[1])")
    assert len(listed) == len(set(listed)), "a layer is listed twice"
    assert set(listed) == set(page.evaluate("window.earth.layers.catalog.map(layer => layer.id)"))
    sidebar.locator('[data-topic="aerial"] .side-a-topic-main').click()
    assert sidebar.locator('[data-topic="aerial"] .side-a-topic-switch').count() == 0
    page.screenshot(path=str(OUT / "sidebar-aerial.jpg"), type="jpeg", quality=85)
    for name in ("Moving now", "Cameras and photos", "Maps and imagery", "Hazards"):
        jump = sidebar.get_by_role("navigation", name="Categories").get_by_role("button", name=name, exact=True)
        jump.click()
        page.wait_for_function("name => document.querySelector('.side-a-jump[aria-current]')?.title === name", arg=name)
    assert page.evaluate("getComputedStyle(document.querySelector('.side-a-body')).scrollbarWidth") == "none"
    page.screenshot(path=str(OUT / "sidebar-categories.jpg"), type="jpeg", quality=85)
    sidebar.get_by_label("Search layers and topics").fill("alaska photos")
    sidebar.get_by_role("checkbox", name="Alaska photos from the air and space").first.wait_for()
    return f"all {len(listed)} layers sit in {len(topics)} topics, each once, and the category icons jump to them"


@check
def sidebar_layer_info(base, page, ctx):
    page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    sidebar = page.locator("aside.side-a")
    search = sidebar.get_by_label("Search layers and topics")
    search.fill("earthquakes")
    row = sidebar.locator(".side-a-members > li").filter(
        has=page.get_by_role("checkbox", name="Earthquakes worldwide (USGS)", exact=True))
    info = row.get_by_role("button", name="About Earthquakes worldwide (USGS)", exact=True)
    details = page.locator("#side-a-layer-info")
    layout = row.bounding_box()
    info.hover()
    details.wait_for()
    assert row.bounding_box() == layout
    assert details.get_by_role("link").first.is_visible()
    assert not row.get_by_role("checkbox").is_checked()
    assert not page.evaluate("window.earth.layers.state('earthquakes').selected")
    details.get_by_role("link").first.hover()
    assert details.is_visible()
    page.screenshot(path=str(OUT / "sidebar-layer-info.png"))
    search.hover()
    details.wait_for(state="hidden")
    info.press("Enter")
    assert details.get_by_role("link").first.evaluate("(node) => document.activeElement === node")
    page.keyboard.press("Escape")
    assert details.is_hidden()
    assert info.evaluate("(node) => document.activeElement === node")

    search.fill("OpenSky Network")
    assert sidebar.get_by_role("checkbox", name="OpenSky Network", exact=True).is_disabled()
    sidebar.get_by_role("button", name="About OpenSky Network", exact=True).hover()
    assert details.inner_text().strip()
    return "layer info floats above the map on hover and keyboard focus, including for reference entries"


@check
def a_connected_apps_actions_leave_the_view(base, page, ctx):
    """Weather, a walking route and an ISS pass, each asked for as one listed action: right answers, and a camera that stays."""
    expected = [78.4867, 17.3850]
    weather = {"type": "FeatureCollection", "fetched_at": "2026-12-17T12:00:00Z", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": expected}, "properties":
         {"title": "Current modeled weather", "subtitle": "2026-12-17T12:00 UTC", "Temperature 2M (°C)": 23}}]}

    def geocode(route):
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(route.request.url).query)["q"][0].lower()
        point = {"hyderabad": expected, "charminar": [78.4747, 17.3616]}.get(query, expected)
        route.fulfill(json=[{"type": "Feature", "geometry": {"type": "Point", "coordinates": point}, "properties": {"title": query.title(), "Kind": "city"}}])

    answers = {"**/api/v1/layers/weather/features*": lambda route: route.fulfill(json=weather), "**/api/v1/places?*": geocode,
               "**/api/v1/routes/foot?*": lambda route: route.fulfill(json={
                   "geometry": {"type": "LineString", "coordinates": [expected, [78.4747, 17.3616]]},
                   "distance_km": 4, "duration_min": 48, "steps": [], "source": "OpenStreetMap test route"}),
               "**/api/v1/satellites/25544/passes?*": lambda route: route.fulfill(json={
                   "name": "ISS", "passes": [{"visible": True, "peak": "2026-12-18T04:20:00Z", "peak_elevation": 54, "peak_direction": "NE"}]})}
    for pattern, answer in answers.items():
        page.route(pattern, answer)
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.evaluate("() => window.earth.connect.ask.open({ focus: false })")
        still(page)
        here = "() => { const at = window.earth.earth.center(); return [+at.lat.toFixed(2), +at.lon.toFixed(2)]; }"
        was = page.evaluate(here)
        use = lambda name, **arguments: ("use_capability", {"name": name, "arguments": arguments})  # noqa: E731
        air, route, iss = (json.dumps(one, ensure_ascii=False) for one in tell(page, use("weather_here", place="Hyderabad"), use("navigate", **{"from": "Hyderabad", "to": "Charminar", "mode": "foot"}),
                                                          use("satellite_pass", place="Hyderabad", visible=True)))
        assert "23" in air and "Route 4 km, about 48 minutes." in route and "54° above the horizon" in iss, (air, route, iss)
        assert page.evaluate("window.earth.nav.routeSummary.mode") == "foot"
        assert "Use weather here" in page.locator(".connect-steps").inner_text()
        page.wait_for_timeout(1500)
        assert page.evaluate(here) == was, ("nobody asked for the view to move", was, page.evaluate(here))
        page.screenshot(path=str(OUT / "connected-actions.jpg"), type="jpeg", quality=85)
    finally:
        for pattern in answers:
            page.unroute(pattern)
    return "weather, a walking route and an ISS pass each ran as one listed action without moving the view"


@check
def what_an_app_adds_comes_off_again(base, page, ctx):
    """What a connected app adds to the map can be taken back one at a time or all together, the person's own things stay, and a
    saved result opens from its link with every row."""
    from fixed_globe import STATE, FixedGlobe
    key = "x" * 32
    link = "**/api/v1/selections/" + key
    rows = [{"title": f"FLT{i}", "icao_address": f"{i:06x}", "lat": 20, "lon": 77 + i / 100} for i in range(130)]
    page.route(link, lambda route: route.fulfill(json={
        "layer": "flights", "options": {"region": "India"}, "region": "India", "items": rows,
        "matched": len(rows), "fields": {"title": "title", "icao_address": "ICAO address"}}))
    try:
        with FixedGlobe(page):
            page.goto(f"{base}/?buildings=0", wait_until="domcontentloaded")
            # An earlier check may have left earthquakes drawn as clusters, where a highlight is a ring and not a glow.
            page.evaluate("() => localStorage.removeItem('panopta.earth.look')")
            page.reload(wait_until="domcontentloaded")
            page.locator("#splash").wait_for(state="detached", timeout=40000)
            page.evaluate("() => { window.earth.connect.ask.open({ focus: false }); window.earth.layers.setLayer('airports', true); }")
            page.wait_for_function("() => window.earth.layers.state('airports').features?.length === 4", timeout=20000)
            told = tell(page, ("query_data", {"layer": "earthquakes", "areas": [{"place": "Japan"}], "rank": {"by": "magnitude", "top": 2}}), dots("$1", "Strongest"), dots("$1", "Again", "red"))
            state = page.evaluate(STATE)
            assert len(told[1]["returned"]) == 2 and state["marks"] == ["Strongest", "Again"], (state["marks"], told)
            assert len(state["on"]["airports"]) == 4 and "earthquakes" not in state["on"], "a drawing left the person's own layers alone"
            tell(page, ("remove", {"what": "last_change"}))
            assert page.evaluate(STATE)["marks"] == ["Strongest"], "only the last change goes"
            tell(page, ("remove", {"what": "drawings"}), ("remove", {"what": "results"}))
            state = page.evaluate(STATE)
            assert not state["marks"] and len(state["on"]["airports"]) == 4 and page.locator(".visual-canvas").count() == 0, state
            page.evaluate("() => window.earth.layers.setLayer('airports', false)")
        page.goto(f"{base}/?c=31,-99,5,0,0#selection={key}", wait_until="domcontentloaded")
        page.wait_for_function("window.earth?.results.current?.items.length === 130")
        assert page.evaluate("window.earth.layers.features('flights').length") == 130
        page.wait_for_function("Math.abs(window.earth.earth.center().lon - 77.65) < 2 && Math.abs(window.earth.earth.center().lat - 20) < 1", timeout=15000)
        page.locator("#splash").wait_for(state="detached")
        page.screenshot(path=str(OUT / "saved-selection.jpg"), type="jpeg", quality=80)
    finally:
        page.unroute(link)
    return "drawings came off one at a time and together, the person's layer stayed, and a link opened 130 rows"


@check
def two_countries_are_one_answer(base, page, ctx):
    """"Flights in India and Japan", on a world whose aircraft are known: both countries in one drawing the app wrote, each in
    its own colour, no layer of Panopta's switched on, then one replaced and put back, and a search inside what was found."""
    from fixed_globe import ROWS, STATE, WATCH, FixedGlobe, titles
    india, japan, france = (sorted(titles("flights", name)) for name in ("India", "Japan", "France"))
    code = """const groups = [[await map.rows("$1"), "#2ecc71"], [await map.rows("$2"), "#3b82f6"]];
map.frame(({ ctx, project }) => { for (const [rows, color] of groups) for (const row of rows) {
  const at = project(row.lon, row.lat, row.height); if (!at.front) continue;
  ctx.fillStyle = color; ctx.strokeStyle = "#000"; ctx.beginPath(); ctx.arc(at.x, at.y, 6, 0, 7); ctx.fill(); ctx.stroke(); } });
return groups.map(([rows]) => rows.map((row) => row.title).sort());"""
    # The colours on the canvas, counted where nothing is mixed.
    painted = """() => { const canvas = document.querySelector(".visual-canvas"), copy = new OffscreenCanvas(canvas.width, canvas.height), ctx = copy.getContext("2d"); ctx.drawImage(canvas, 0, 0);
      const { data } = ctx.getImageData(0, 0, copy.width, copy.height), seen = { green: 0, blue: 0 };
      for (let i = 0; i < data.length; i += 4) { if (data[i + 3] < 250) continue; if (data[i] === 46 && data[i + 1] === 204) seen.green++; if (data[i] === 59 && data[i + 1] === 130) seen.blue++; } return seen; }"""
    # A drawing is listed as soon as it is asked for. On a slow computer it is painted seconds later.
    on_canvas = f"() => {{ if (!document.querySelector('.visual-canvas')) return false; const {{ green, blue }} = ({painted})(); return green > 500 && blue > 100; }}"
    with FixedGlobe(page) as fixed:
        page.goto(f"{base}/?buildings=0&c=28,105,2,0,0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        page.evaluate("() => window.earth.connect.ask.open({ focus: false })")
        page.evaluate(WATCH)
        both = {"layer": "flights", "areas": [{"place": "India"}, {"place": "Japan"}]}
        found, = tell(page, ("query_data", both))
        assert {area["name"]: area["matched"] for area in found["areas"]} == {"India": len(india), "Japan": len(japan)}, found
        one = lambda place, **more: ("query_data", {"layer": "flights", "areas": [{"place": place}], **more})
        legend = [{"meaning": "Over India", "color": "#2ecc71", "result": "$1"}, {"meaning": "Over Japan", "color": "#3b82f6", "result": "$2"}]
        in_india, in_japan, drawn = tell(page, one("India"), one("Japan"), ("run_code", {"title": "India and Japan", "code": code, "legend": legend}))
        state = page.evaluate(STATE)
        assert drawn["returned"] == [india, japan] and not state["on"] and not state["peak"], (drawn, state["peak"])
        page.wait_for_function(on_canvas, timeout=10000)
        page.wait_for_timeout(600)
        page.screenshot(path=str(OUT / "two-countries.jpg"), type="jpeg", quality=85)
        seen = page.evaluate(painted)
        assert seen["green"] > 500 and seen["blue"] > 100, seen
        # Another drawing in its place, and the earlier one back.
        tell(page, dots(in_india["result"], "India alone", "#2ecc71", replace=drawn["drawing"]))
        page.wait_for_timeout(400)
        assert page.evaluate(STATE)["marks"] == ["India alone"] and page.evaluate(painted)["blue"] == 0
        tell(page, ("remove", {"what": "last_change"}))
        page.wait_for_function("() => window.earth.control.visuals.list().some((one) => one.title === 'India and Japan')", timeout=10000)
        page.wait_for_function(on_canvas, timeout=10000)
        page.wait_for_timeout(600)
        # Drawn again from the result, whose aircraft have flown on meanwhile: the same dots, a few pixels apart where they overlap.
        back = page.evaluate(painted)
        assert page.evaluate(STATE)["marks"] == ["India and Japan"] and abs(back["blue"] - seen["blue"]) <= seen["blue"] * 0.05, (back, seen)
        # A search inside an earlier result.
        high = sorted(one["properties"]["title"] for one in ROWS["flights"] if one["properties"]["title"] in india and one["properties"]["Barometric altitude (ft)"] > 30000)
        _, drawn = tell(page, ("query_data", {"layer": "flights", "inside_result": in_india["result"], "filters": [{"field": "barometric_altitude_ft", "op": ">", "value": 30000}]}), dots("$1", "High over India"))
        assert sorted(drawn["returned"]) == high
        # An empty country is a zero beside the other one's number, and a source that is down is neither.
        found, = tell(page, ("query_data", {"layer": "flights", "areas": [{"place": "India"}, {"place": "Iceland"}]}))
        assert {area["name"]: area["matched"] for area in found["areas"]} == {"India": len(india), "Iceland": 0}, found
        fixed.down.add("flights")
        found, = tell(page, ("query_data", both))
        assert "did not answer" in found["failed"], found
        tell(page, ("remove", {"what": "everything"}))
        state = page.evaluate(STATE)
        assert not state["on"] and not state["marks"]
    return f"India {len(india)} and Japan {len(japan)} in one drawing of the app's own; colours, replace, undo, a search inside a result, an empty country and a failed source are right"


@check
def an_app_draws_with_its_own_code(base, page, ctx):
    """run_code: shapes in 3D, lines, pictures and an animated canvas from code the app wrote; code that is wrong, never ends or
    reaches for the page, the network or the controls is stopped in words, and the globe goes on."""
    from fixed_globe import STATE, FixedGlobe
    towers = """const rows = await map.rows("$1"), positions = [], triangles = [], colors = [];
for (const row of rows) { const first = positions.length / 3, top = row.magnitude * 120000;
  for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { positions.push(row.lon + x, row.lat + y, 0); colors.push(130, 20, 170, 255); }
  positions.push(row.lon, row.lat, top); colors.push(255, 235, 120, 255);
  for (let i = 0; i < 4; i++) triangles.push(first + i, first + (i + 1) % 4, first + 4); }
await map.mesh({ positions, triangles, colors, lit: true });
await map.lines([{ points: rows.map((row) => [row.lon, row.lat]), color: "cyan", width: 4 }]);
const image = map.canvas(64, 64, (ctx) => { ctx.fillStyle = "#fff"; ctx.arc(32, 32, 28, 0, 7); ctx.fill(); });
await map.sprites(rows.map((row) => ({ lon: row.lon, lat: row.lat, height: row.magnitude * 120000, image, size: 18 })));
map.frame(({ ctx, project, time }) => { for (const row of rows) { const at = project(row.lon, row.lat); if (!at.front) continue;
  ctx.strokeStyle = "orange"; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(at.x, at.y, 20 + (time * 20) % 30, 0, 7); ctx.stroke(); } }, { fps: 20 });
return rows.length;"""
    wrong = {"a mistake": ("const a = 1;\nmissing.thing();", "missing"), "a syntax mistake": ("const a = ;", ""), "nothing real": ("await map.mesh({ positions: [0, 0, 0, 1, 1, 0, 2, 2, 0], triangles: [0, 1, 7] })", "corner 7"),
             "the network": (f"await fetch('{base}/api/v1/config')", "fetch"), "the page": ("document.title", "document"), "a control": ("await map.tool('use_capability', { name: 'connect.stop' })", "Code can use"), "a loop": ("while (true) {}", "")}
    with FixedGlobe(page):
        page.goto(f"{base}/?buildings=0&c=42,150,2.2,0,0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        page.evaluate("() => window.earth.connect.ask.open({ focus: false })")
        still(page)
        was = page.evaluate(STATE)["camera"]
        _, drawn = tell(page, ("query_data", {"layer": "earthquakes", "rank": {"by": "magnitude", "top": 4}}), ("run_code", {"title": "Towers", "code": towers, "legend": [{"meaning": "Strongest", "color": "purple", "result": "$1"}]}))
        assert drawn.get("returned") == 4 and drawn["on_globe"] and drawn["canvas_covered"], drawn
        page.wait_for_timeout(1500)
        page.screenshot(path=str(OUT / "own-code.jpg"), type="jpeg", quality=88)
        things = "() => window.earth.earth.viewer.scene.primitives.length"
        held = page.evaluate(things)
        asked = []
        page.on("request", lambda request: asked.append(request.url) if "/api/v1/config" in request.url else None)
        for name, (code, words) in wrong.items():
            got, = tell(page, ("run_code", {"title": name, "code": code, "legend": []}))
            assert got.get("failed") and words in got["failed"], (name, got)
        assert not asked, "code reached the network"
        assert page.evaluate(STATE)["marks"] == ["Towers"] and page.evaluate(STATE)["camera"] == was and page.locator(".visual-canvas").count() == 1
        assert page.locator(".cesium-widget-errorPanel").count() == 0
        tell(page, ("remove", {"what": "drawings"}))
        assert page.evaluate(things) < held and page.locator(".visual-canvas").count() == 0
    return "towers, a line, pictures and moving rings from the app's own code; seven kinds of wrong code were stopped in words"


@check
def one_event_is_drawn_in_layers_and_opens_cards(base, page, ctx):
    """earthquake: its shaken ground as a field and a landscape, the fault and a town, all drawn by the app's own code. A click on any
    of them opens the detail card, the app gets a picture of it, and Clean map takes everything away and can put it back."""
    side = 21
    values = [round(max(1, 9 - (((x - 10) ** 2 + (y - 10) ** 2) ** 0.5) * 0.7), 2) for y in range(side) for x in range(side)]
    point = lambda lon, lat, **about: {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]}, "properties": about}
    answer = {"event": {"name": "Test quake", "magnitude": 7.8}, "missing": [], "parts": {
        "quake": [point(37, 37, title="Test quake", Magnitude=7.8)], "towns": [point(38, 38, title="Test town", Shaking="severe", Population=1234)],
        "shaking_field": [{"type": "Feature", "geometry": None, "properties": {"title": "Field", "_grid": {"west": 34, "south": 34, "east": 40, "north": 40, "width": side, "height": side, "values": values}}}],
        "fault": [{"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[35.5, 35.5], [36.5, 36.6]]}, "properties": {"title": "Test fault"}}]}}
    code = """const [quake] = await map.rows("$1"), [field] = await map.rows("$3"), [town] = await map.rows("$2"), [fault] = await map.rows("$4");
const color = (v, { edge }) => [255, 220 - v * 22, 40, (v > 4 ? 200 : 0) * edge];
await map.ground(map.shade(field.grid, color));
await map.mesh(map.relief(field.grid, { height: (v) => 2000 + v * 6000, color: (v, about) => (about.lon > 37 ? color(v, about) : [0, 0, 0, 0]) }));
map.frame(({ ctx, project, trace, touch, spread, selected }) => {
  const { edge } = trace(fault); ctx.strokeStyle = "#fff"; ctx.lineWidth = 4; ctx.stroke(edge); touch(fault, edge, 12);
  for (const row of [quake, town]) { const p = project(row.lon, row.lat); ctx.fillStyle = selected === row.card ? "#0f0" : "#fff"; ctx.beginPath(); ctx.arc(p.x, p.y, 9, 0, 7); ctx.fill(); touch(row, { x: p.x, y: p.y, radius: 10 });
    const [spot] = spread([{ x: p.x, y: p.y, width: 80, height: 20, gap: 14 }]); if (spot) { ctx.fillStyle = "#111"; ctx.fillRect(spot.left, spot.top, 80, 20); ctx.fillStyle = "#fff"; ctx.fillText(row.title, spot.left + 6, spot.top + 13); } }
});
return [field.grid.width, town.population];"""
    page.route("**/api/v1/capabilities/earthquake", lambda route: route.fulfill(json=answer))
    try:
        page.goto(f"{base}/?buildings=0&c=37,37,1.1,0,0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        found, = tell(page, ("earthquake", {"place": "Turkey", "when": "2023"}))
        ids = [found["results"][name]["result"] for name in ("quake", "towns", "shaking_field", "fault")]
        for at, one in enumerate(ids, 1):
            code = code.replace(f"${at}", one)
        drawn, = tell(page, ("run_code", {"title": "Shaken ground", "code": code, "legend": [{"meaning": "Severe", "color": "red"}]}))
        assert drawn.get("returned") == [side, 1234] and drawn["on_globe"] == {"ground": 1, "mesh": 1}, drawn
        page.evaluate("() => { const { control, layers, earth } = window.earth; control.placemarks.mark({ name: 'A pin', lon: 40, lat: 39 }); layers.setLayers(['airports'], true); earth.viewer.camera.setView({ destination: window.earth.Cesium.Cartesian3.fromDegrees(37, 37, 1.1e6) }); }")
        page.wait_for_timeout(1800)
        page.screenshot(path=str(OUT / "event-layers.png"))
        spot = lambda lon, lat: page.evaluate("([lon, lat]) => { const { Cesium: C, earth } = window.earth, p = C.SceneTransforms.worldToWindowCoordinates(earth.scene, C.Cartesian3.fromDegrees(lon, lat)); return [p.x, p.y]; }", [lon, lat])
        card = page.locator(".info-panel")
        for lon, lat, words in ((38, 38, ["Test town", "severe", "1,234"]), (36, 36.05, ["Test fault"]), (37, 37, ["Test quake", "7.8"])):
            page.mouse.click(*spot(lon, lat))
            card.filter(has_text=words[0]).wait_for(timeout=5000)
            assert all(word in card.inner_text() for word in words), card.inner_text()
        size = page.evaluate("async () => { const { blob, width } = await window.earth.control.visuals.picture(); return [blob.type, blob.size, width]; }")
        assert size[0] == "image/jpeg" and 5_000 < size[1] < 4_000_000, size
        left = "() => [window.earth.control.visuals.list().length, window.earth.layers.active().length, window.earth.control.placemarks.count]"
        assert page.evaluate(left) == [1, 1, 1], page.evaluate(left)
        page.locator(".clear-button").click()
        page.wait_for_function(f"() => ({left})().every((count) => count === 0)", timeout=5000)
        assert not card.is_visible()
        page.locator(".toast-action").click()
        page.wait_for_function(f"() => ({left})().every((count) => count === 1)", timeout=10000)
        page.locator(".clear-button").click()
    finally:
        page.unroute("**/api/v1/capabilities/earthquake")
    return "a field, a landscape, a fault and a town in one drawing; each opens its card; Clean map and its Undo work"


@check
def a_drawn_flight_is_one_with_its_flight_view(base, page, ctx):
    """A flight a connected app drew, with no layer on: its dot, the selection mark and the aircraft are at one place, the dot and the
    mark step aside in flight view, and both are back after it. Something inside a cluster gets a mark with a point of its own."""
    code = """const rows = await map.rows("$1", { live: true });
map.frame(({ ctx, project, touch }) => { for (const row of rows) { const p = project(row.lon, row.lat, row.height); if (!p.front) continue;
  ctx.fillStyle = "#f0f"; ctx.beginPath(); ctx.arc(p.x, p.y, 9, 0, 7); ctx.fill(); touch(row, { x: p.x, y: p.y, radius: 9 }); } }, { fps: 20 });
return rows.length;"""
    # The dot in a picture of the map, and the mark in the very frame that picture was taken of: the aircraft flies on meanwhile.
    # The map's own loop hands its render the time; the picture asks for one more without it.
    look = """async () => { const { Cesium: C, earth: { scene }, control } = window.earth, render = scene.render; let mark = null;
      scene.render = function (...given) { render.apply(scene, given); if (given.length) return; const { ring } = window.earth, p = ring?.billboard.show && C.SceneTransforms.worldToWindowCoordinates(scene, ring.billboard.position); mark = p ? [p.x, p.y] : null; };
      let blob; try { ({ blob } = await control.visuals.picture()); } finally { delete scene.render; }
      const image = await createImageBitmap(blob), sheet = new OffscreenCanvas(image.width, image.height).getContext("2d");
      sheet.drawImage(image, 0, 0); const { data } = sheet.getImageData(0, 0, image.width, image.height); let n = 0, x = 0, y = 0;
      for (let at = 0; at < data.length; at += 4) if (data[at] > 200 && data[at + 1] < 80 && data[at + 2] > 200) { n++; x += (at / 4) % image.width; y += Math.floor(at / 4 / image.width); }
      const scale = innerWidth / image.width; return [n > 20 ? [x / n * scale, y / n * scale] : null, mark]; }"""
    away = lambda a, b: ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) ** 0.5
    page.goto(f"{base}/?buildings=0&c=48,10,4.5,0,0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    found, drawn = tell(page, ("query_data", {"layer": "flights", "rank": {"by": "ground_speed_kt", "top": 1}, "areas": [{"place": "Europe"}],
        # Now and then an aircraft reports thousands of knots. It would be somewhere else before it is clicked.
        "filters": [{"field": "ground_speed_kt", "op": "<", "value": 620}, {"field": "barometric_altitude_ft", "op": ">", "value": 20000}]}), ("run_code", {"title": "One flight", "code": code, "legend": []}))
    assert drawn.get("returned") == 1, (found, drawn)
    page.evaluate("""(id) => { const { control, air, earth, Cesium: C } = window.earth, now = air.reckon(control.tools.rowsOf(id).items[0].feature)();
      earth.viewer.camera.setView({ destination: C.Cartesian3.fromDegrees(now.lon, now.lat, 1.5e6) }); }""", found["result"])
    page.wait_for_timeout(1200)
    page.mouse.click(*page.evaluate(look)[0])
    page.get_by_role("button", name="Flight view").wait_for(timeout=8000)
    for _ in range(3):
        page.mouse.wheel(0, -300)
        page.wait_for_timeout(200)
        still(page)
        gap = away(*page.evaluate(look))
        assert gap < 7, f"the mark is {gap:.0f} px from the dot"
    page.screenshot(path=str(OUT / "drawn-flight-selected.png"))
    page.get_by_role("button", name="Flight view").click()
    page.wait_for_function("() => window.earth.air.following && window.earth.earth.viewer.trackedEntity", timeout=15000)
    page.wait_for_timeout(800)
    page.screenshot(path=str(OUT / "drawn-flight-followed.png"))
    assert page.evaluate(look) == [None, None], "the followed flight has a second mark"
    page.get_by_role("button", name="Leave flight view").click()
    page.wait_for_timeout(700)
    still(page)
    gap = away(*page.evaluate(look))
    assert gap < 12, f"after leaving, the mark is {gap:.0f} px from the dot"
    tell(page, ("remove", {"what": "drawings"}))
    # Clusters of several kinds, opened from far to near, and one of their points selected.
    page.evaluate("() => { const { layers, earth, Cesium: C } = window.earth; earth.viewer.camera.setView({ destination: C.Cartesian3.fromDegrees(12, 43, 6e6) }); layers.setLayers(['power-plants'], true); }")
    page.wait_for_function("() => window.earth.layers.state('power-plants').features?.length", timeout=30000)
    page.wait_for_timeout(1200)
    page.evaluate("() => { const st = window.earth.layers.state('power-plants'), feature = st.features.find(({ geometry: { coordinates: [lon, lat] } }) => Math.hypot(lon - 9.2, lat - 45.4) < 0.5); window.earth.select({ kind: 'feature', layer: st.layer, feature }); }")
    page.wait_for_timeout(500)
    assert page.evaluate("() => window.earth.ring.alone") is True
    for height in (1.5e6, 3e5, 4e4):
        page.evaluate("(height) => { const { earth, Cesium: C } = window.earth; earth.viewer.camera.setView({ destination: C.Cartesian3.fromDegrees(9.2, 45.4, height) }); }", height)
        page.wait_for_timeout(700)
    assert page.locator(".cesium-widget-errorPanel").count() == 0 and page.evaluate("() => window.earth.ring.alone") is False
    page.evaluate("() => window.earth.layers.setLayers(['power-plants'], false)")
    return "dot, mark and aircraft at one place while zooming; one aircraft in flight view; both marks back after it; clusters open without an error"


@check
def search_finds_places_and_works_one_switch(base, page, ctx):
    """The search box finds a place or works one layer's switch. Everything else is refused in words, changes nothing and
    reaches no action or geocoder."""
    sent = []
    note = lambda request: sent.append(request.url.split("/api/v1")[1]) if "/api/v1/" in request.url else None
    shown = """() => ({ on: window.earth.layers.active().map((st) => st.layer.id).sort(), at: Object.values(window.earth.earth.center()).map((v) => +v.toFixed(3)),
      results: window.earth.results.current?.items.length ?? 0, following: window.earth.air.following?.key ?? null })"""
    beyond = ["show flights in India and Japan only", "turn on earthquakes and fly to Tokyo", "turn on all hazards", "what is the fastest plane", "zoom in", "undo", "follow UAL1",
              "turn on earthquakes in Japan", "<script>alert(1)</script>", '{"steps":[{"do":"undo"}]}', "javascript:alert(1)"]
    page.on("request", note)
    try:
        page.goto(f"{base}/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        page.evaluate("localStorage.removeItem('panopta.recentPlaces')")
        box, options = page.get_by_role("combobox", name="Search places, flights, layers or coordinates"), page.get_by_role("option")
        before = page.evaluate(shown)
        sent.clear()
        for text in beyond:
            box.fill(text)
            box.press("Enter")
            page.locator(".search-note").filter(has_text="connect an MCP client with the MCP button").wait_for(timeout=15000)
            assert box.input_value() == text, "the words stay in the box"
        assert page.evaluate(shown) == before, "something a refused request named was done"
        assert all(path.startswith("/basic/search") for path in sent), sent
        page.screenshot(path=str(OUT / "search-refused.jpg"), type="jpeg", quality=85)
        for text, state in (("turn on Earthquakes", True), ("turn off earthquakes", False)):
            box.fill(text)
            box.press("Enter")
            page.wait_for_function("(on) => window.earth.layers.state('earthquakes').selected === on", arg=state)
        box.fill("Trinidad and Tobago")
        box.press("Enter")
        page.wait_for_function("Math.abs(window.earth.earth.center().lat - 10.5) < 2 && Math.abs(window.earth.earth.center().lon + 61.3) < 2", timeout=15000)
        # Two cities of one name are offered, not guessed between.
        still(page)
        was = page.evaluate(shown)["at"]
        box.fill("Hyderabad")
        box.press("Enter")
        page.locator(".search-note").filter(has_text="Choose one of these.").wait_for(timeout=15000)
        assert options.count() >= 2 and page.evaluate(shown)["at"] == was
        page.screenshot(path=str(OUT / "search-choice.jpg"), type="jpeg", quality=85)
        # Lately visited places are offered when the box is empty, and the list lies over everything below it.
        box.fill("")
        page.locator(".search-heading", has_text="Recent").wait_for()
        assert "Trinidad and Tobago" in options.first.inner_text()
        assert page.evaluate("""() => { const r = document.querySelector('#search-results button').getBoundingClientRect();
          return Boolean(document.elementFromPoint(r.left + 30, r.top + 15).closest('#search-results')); }""")
        page.keyboard.press("Escape")
        page.keyboard.press("Control+k")
        assert page.evaluate("document.activeElement.id") == "search-input"
    finally:
        page.remove_listener("request", note)
    return f"{len(beyond)} requests refused with nothing changed and nothing sent on; a switch, a place, a choice between two cities and recent places work"


@check
def the_prompt_works_without_mcp_tools(base, page, ctx):
    """An AI app that has nothing but a terminal: it runs the command in the copied prompt, follows the answer, opens a job
    and takes it as far as a drawing, and the marks are on the map. Nothing was installed or set up."""
    import tempfile

    from fixed_globe import FixedGlobe

    def terminal(command):
        job = subprocess.Popen(["/bin/sh", "-c", command], stdout=subprocess.PIPE, text=True)
        while job.poll() is None:
            page.wait_for_timeout(50)  # the page has to go on answering meanwhile
        return json.loads(job.stdout.read())

    with FixedGlobe(page), tempfile.TemporaryDirectory() as folder:
        page.goto(f"{base}/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        page.evaluate("() => window.earth.earth.flyTo({ lon: 138, lat: 36, range: 2500000, pitch: -90, heading: 0, duration: 0 })")
        page.locator("#connect-button").click()
        page.wait_for_function("() => window.earth.connect.state === 'ready'")
        held = terminal(page.evaluate("() => window.earth.connect.prompt").splitlines()[-1])
        command = next(line for line in held["use_the_tools"].splitlines() if line.startswith("curl"))
        looked = terminal(command)
        assert looked["ok"] and looked["calls"][0]["result"]["camera"], looked
        connection = re.search(r'"connection":"([^"]+)"', command)[1]

        # As the prompt says: longer text goes in a file sent with -d @file, and each command has its own request_id.
        def send(number, *calls):
            path = Path(folder) / f"request-{number}.json"
            path.write_text(json.dumps({"connection": connection, "request_id": f"request-{number:04}", "calls": [{"tool": tool, "arguments": arguments} for tool, arguments in calls]}))
            done = terminal(re.sub(r"-d '.*'$", f"-d @{path}", command))
            assert done["ok"], [one for one in done["calls"] if not one.get("ok")]
            return done["calls"]

        say = lambda step, record: ("submit", {"step": step, "record": record})
        send(2, ("open_job", {"asked": "mark where the ground shook near Japan", "parts": [{"kind": "show", "because": "mark where the ground shook", "slots": {
                 "subject": {"value": "earthquakes", "from": "inferred", "because": "the ground shook"}, "place": {"value": "Japan", "from": "said", "because": "near Japan"},
                 "limit": {"value": "only where", "from": "said", "because": "where"}}}]}),
             say("question", {"subject": ["earthquakes"], "place": "Japan", "time": {"last_hours": 168}, "must_show": ["quakes"]}),
             say("plan", {"tasks": [{"id": "t1", "agent": "hazards", "tool": "run_query", "goal": "Quakes near Japan", "covers": ["quakes"], "done_when": "saved"}]}))
        (found,) = send(3, ("run_query", {"title": "Quakes near Japan", "code": 'return await q.save(await q.layer("earthquakes", {areas: [{place: "Japan"}], last_hours: 168}), {name: "Quakes near Japan"});'}))
        result = found["result"]["returned"]
        code = f"""const rows = await map.rows("{result}");
map.frame(({{ctx, project, touch}}) => {{ ctx.fillStyle = "red"; for (const row of rows) {{ const at = project(row.lon, row.lat); if (!at.front) continue; ctx.fillRect(at.x - 9, at.y - 9, 18, 18); touch(row, {{x: at.x, y: at.y, radius: 12}}); }} }});"""
        _, drawn = send(4, say("design", {"id": "d1", "claim": "Quakes near Japan", "form": "own", "shows": [result], "ramp": "heat", "layers": [{"role": "things", "block": "own", "what": "each quake", "result": result}]}),
                    ("run_code", {"title": "Quakes", "code": code, "legend": [{"meaning": "Quake", "color": "red"}]}))
        assert drawn["result"].get("measured", {}).get("drawn", {}).get(result, {}).get("drawn"), drawn
        page.locator(".connect-drawing").filter(has_text="Quakes").wait_for(timeout=5000)
        page.wait_for_timeout(500)
        page.screenshot(path=str(OUT / "connect-terminal.jpg"), type="jpeg", quality=85)
    return "a terminal connected with the copied prompt, looked at the map, opened a job and drew on it"


@check
def the_mcp_pill_drops_copy_and_refresh(base, page, ctx):
    """The pill drops two choices, copy and refresh. What is copied has to connect to this map, and the same place then
    says so, survives being hidden, and ends the connection."""
    page.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=base)
    page.goto(f"{base}/?buildings=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    pill, panel, copy = page.locator("#connect-button"), page.locator("#connect"), page.locator('[data-control="connect.copy"]')
    box = "(one) => { const box = document.querySelector(one).getBoundingClientRect(); return [box.left, box.right, box.top, box.bottom]; }"
    bar = [page.evaluate(box, one) for one in ("#search", ".mcp", ".refresh", ".statusbar")]
    assert all(6 <= right[0] - left[1] <= 10 for left, right in zip(bar, bar[1:])) and bar[0][2:] == bar[1][2:], f"MCP and Refresh data are not pills of their own beside the search: {bar}"
    assert "MCP" in pill.inner_text() and bar[1][1] - bar[1][0] > 1.5 * (bar[1][3] - bar[1][2]), bar[1]
    pill.click()
    page.wait_for_function("() => window.earth.connect.state === 'ready'")
    page.wait_for_timeout(600)
    # Small, under its pill, and nothing in it but the choices.
    drop = page.evaluate(box, ".connect-drop")
    assert drop[1] - drop[0] < 260 and abs(sum(drop[:2]) - sum(bar[1][:2])) < 4 and 0 < drop[2] - bar[1][3] < 24, (drop, bar[1])
    assert panel.get_by_role("button").all_inner_texts() == ["Copy prompt", "", ""] and page.locator(".connect-more").is_hidden(), panel.get_by_role("button").all_inner_texts()
    page.screenshot(path=str(OUT / "connect-prompt.jpg"), type="jpeg", quality=85)
    # The arrow unfolds the prompt itself, and folds it away.
    first = page.evaluate("() => window.earth.connect.prompt")
    read, words = panel.get_by_role("button", name="Show the prompt"), page.locator(".connect-prompt")
    read.click()
    assert words.inner_text() == first and read.get_attribute("aria-expanded") == "true"
    # Under it, the add-on for the Claude app: a file, and what to do with it.
    link = panel.get_by_role("link", name="Add Panopta to the Claude app")
    with page.expect_download() as got:
        link.click()
    with zipfile.ZipFile(got.value.path()) as pack:
        assert got.value.suggested_filename == "panopta.mcpb" and {"manifest.json", "index.js", "panopta.json", "icon.png"} == set(pack.namelist())
        assert json.loads(pack.read("panopta.json"))["base"].endswith(base.rsplit(":", 1)[1]), "the add-on looks for Panopta at another port"
    assert panel.get_by_text("press Install").is_visible()
    page.wait_for_timeout(400)
    page.screenshot(path=str(OUT / "connect-prompt-shown.jpg"), type="jpeg", quality=85)
    read.click()
    assert words.is_hidden() and read.get_attribute("aria-expanded") == "false"
    # The yellow is the logo's and stays in the pill; the neck and the drop are glass.
    middle = round((bar[1][0] + bar[1][1]) / 2)
    assert any("liquid-worker" in worker.url for worker in page.workers), "the liquid is drawn on the page's own thread"
    pixels = page.evaluate("""async ([shot, spots]) => {
        const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + shot)).blob());
        const pen = new OffscreenCanvas(image.width, image.height).getContext('2d');
        pen.drawImage(image, 0, 0);
        return spots.map(([x, y]) => [...pen.getImageData(x, y, 1, 1).data].slice(0, 3));
    }""", [base64.b64encode(page.screenshot()).decode(), [[middle, 19], [middle, 47], [middle, 61], [middle - 40, 61]]])
    assert all(pixel == [244, 193, 75] for pixel in pixels[:2]), pixels
    assert max(pixels[2]) - min(pixels[2]) < 24 and sum(pixels[2]) > sum(pixels[3]) + 12, f"there is no glass neck between the pill and the drop: {pixels}"
    assert "path(" in page.evaluate("() => getComputedStyle(document.querySelector('.mcp.is-liquid .connect-frost')).clipPath"), "the frost is not cut to the drop"
    words, arrow = page.evaluate(box, ".connect-copy > span"), page.evaluate(box, ".connect-read svg")
    assert 2 < arrow[0] - words[1] < 12, f"the arrow is {arrow[0] - words[1]:.0f} px from the words"
    panel.get_by_role("button", name="Get a new prompt").click()
    page.wait_for_function("(old) => window.earth.connect.state === 'ready' && window.earth.connect.prompt !== old", arg=first)
    assert api(base, "/api/v1/live/connect", {"code": re.search(r"[A-Z0-9]{4}-[A-Z0-9]{4}", first)[0]})[0] == 410, "a replaced prompt still works"
    copy.click()
    page.wait_for_function("() => document.querySelector('.connect-copy').innerText === 'Copied'")
    assert page.evaluate(box, ".connect-drop") == drop, "the drop changed size when the prompt was copied"
    prompt = page.evaluate("() => navigator.clipboard.readText()")
    code = re.search(r"code ([A-Z0-9]{4}-[A-Z0-9]{4})", prompt)
    assert code and "connect_globe" in prompt and "control_globe" in prompt, "The prompt is incomplete"
    # Hiding and showing it, by key or by a press elsewhere, keeps the prompt that may already be on the clipboard.
    page.keyboard.press("Escape")
    panel.wait_for(state="hidden", timeout=2000)
    page.wait_for_function("() => !document.querySelector('.mcp').classList.contains('is-liquid')", timeout=4000)
    pill.click()
    page.mouse.click(700, 500)
    panel.wait_for(state="hidden", timeout=2000)
    pill.click()
    assert page.evaluate("() => window.earth.connect.prompt") == prompt
    status, held = api(base, "/api/v1/live/connect", {"code": code[1]})
    assert status == 200 and held["connection"], status
    chat = page.locator("#ask")
    chat.wait_for(timeout=5000)
    panel.wait_for(state="hidden", timeout=2000)  # the drop gives way to the chat
    assert page.evaluate("() => document.querySelector('#connect-button').classList.contains('is-connected')")
    page.wait_for_timeout(500)
    page.screenshot(path=str(OUT / "connect-connected.jpg"), type="jpeg", quality=85)
    chat.get_by_role("button", name="Disconnect the MCP client").click()
    pill.click()
    copy.wait_for()
    assert api(base, "/api/v1/live/disconnect", {"connection": held["connection"]})[0] == 410
    # A used prompt is never copied again: the button makes a new one first.
    copy.click()
    page.wait_for_function("() => document.querySelector('.connect-copy').innerText === 'Copied'")
    again = page.evaluate("() => navigator.clipboard.readText()")
    assert again != prompt, "the used prompt was copied again"
    assert api(base, "/api/v1/live/connect", {"code": re.search(r"[A-Z0-9]{4}-[A-Z0-9]{4}", again)[0]})[0] == 200
    return f"a drop {drop[1] - drop[0]:.0f} px wide with copy and refresh; the prompt connected, and hiding, stopping and a new prompt work"


@check
def the_chat_reaches_the_connected_app(base, page, ctx):
    """What is typed in Panopta goes to the app that waits for it, and its steps and answer show beside the map. The chat
    folds into the pill and out of it, a reload keeps it, Stop stops, and Disconnect ends it."""
    from concurrent.futures import ThreadPoolExecutor

    page.goto(f"{base}/?buildings=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    pill, chat, field = page.locator("#connect-button"), page.locator("#ask"), page.get_by_role("textbox", name="Message to your MCP client")
    pill.click()
    page.wait_for_function("() => window.earth.connect.state === 'ready'")
    held = api(base, "/api/v1/live/connect", {"code": re.search(r"[A-Z0-9]{4}-[A-Z0-9]{4}", page.evaluate("() => window.earth.connect.prompt"))[0]})[1]["connection"]
    chat.wait_for(timeout=5000)  # it opens by itself
    says = lambda state: page.wait_for_function("(state) => document.querySelector('.ask-state').textContent === state", arg=state, timeout=8000)
    with ThreadPoolExecutor() as apart:
        def app(path, **body):
            """The connected app, which asks from outside while the page goes on answering."""
            return apart.submit(api, base, f"/api/v1/live/{path}", {"connection": held, **body})

        def heard(answer):
            while not answer.done():
                page.wait_for_timeout(50)
            assert answer.result()[0] == 200, answer.result()
            return answer.result()[1]

        first = app("listen", wait_seconds=30)
        says("Listening")
        field.fill("How high is the camera?")
        page.keyboard.press("Enter")
        given = heard(first)
        assert given["question"] == "How high is the camera?", given
        says("Working")
        assert field.input_value() == ""
        assert heard(app("run", request_id="chat-look-1", calls=[{"tool": "open_job", "arguments": {"asked": "How high is the camera?", "parts": [{"kind": "control", "because": "How high", "slots": {
            "subject": {"value": "the camera", "from": "said", "because": "the camera"}}}]}}, {"tool": "look_at_map", "arguments": {}}]))["ok"]
        page.wait_for_function("() => document.querySelectorAll('.ask-steps li').length > 0", timeout=5000)
        # Folded away, the pill says that an answer came.
        chat.get_by_role("button", name="Put the chat into the MCP button").click()
        chat.wait_for(state="hidden", timeout=2000)
        waiting = app("listen", reply="**High.**\n- <b>very</b> high", answers=given["id"], wait_seconds=50)
        page.wait_for_function("() => document.querySelector('.mcp').hasAttribute('data-unread')", timeout=5000)
        pill.click()
        chat.wait_for()
        answer = chat.locator(".ask-answer")
        assert answer.locator("strong").inner_text() == "High." and answer.locator("li").inner_text() == "<b>very</b> high", answer.inner_html()
        page.wait_for_timeout(500)
        page.screenshot(path=str(OUT / "chat.jpg"), type="jpeg", quality=85)
        # The same connection and conversation after a reload, while the app goes on waiting.
        page.reload(wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        answer.wait_for(timeout=30000)
        assert chat.locator(".ask-said p").all_inner_texts() == ["How high is the camera?"]
        if waiting.done():  # a slow computer took longer to reload than one wait lasts
            waiting = app("listen", wait_seconds=50)
        field.fill("Go on")
        page.keyboard.press("Enter")
        assert heard(waiting)["question"] == "Go on"
        chat.get_by_role("button", name="Stop", exact=True).click(timeout=5000)
        page.wait_for_function("() => [...document.querySelectorAll('.ask-said small')].some((one) => one.textContent === 'Stopped')", timeout=5000)
        assert heard(app("run", request_id="chat-look-2", calls=[{"tool": "look_at_map", "arguments": {}}]))["code"] == "cancelled"
        last = app("listen", wait_seconds=30)
        says("Listening")
        chat.get_by_role("button", name="Disconnect the MCP client").click()
        assert heard(last)["ended"]
        says("Not connected")
    return "asked in Panopta, answered by the app, folded, reloaded, stopped and disconnected"

@check
def a_connected_app_controls_one_map(base, page, ctx):
    """Another app pairs with this map by code and does exact work on a world whose answers are known (fixed_globe.py).
    Every frame is watched: a request for five aircraft must never put the whole layer on the globe, even briefly."""
    import threading
    from fixed_globe import AIRPORTS, DRAWN, ROWS, STATE, WATCH, FixedGlobe, near_dallas, titles

    def post(path, body):
        """Ask the server from outside the page, while this thread keeps answering the page's own requests."""
        out = []
        worker = threading.Thread(target=lambda: out.append(api(base, f"/api/v1{path}", body)))
        worker.start()
        while worker.is_alive():
            page.wait_for_timeout(20)
        return out[0]

    with FixedGlobe(page) as fixed:
        page.goto(f"{base}/", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        page.locator("#connect-button").click()
        page.wait_for_function("() => window.earth.connect.state === 'ready'")
        code = re.search(r"code ([A-Z0-9-]{9})", page.evaluate("() => window.earth.connect.prompt"))[1]
        status, held = post("/live/connect", {"code": code})
        assert status == 200, held
        assert post("/live/connect", {"code": code})[0] == 410, "A code worked twice"
        count = [0]

        def do(*calls, ok=True, request_id=None):
            """These tool calls as one command. Returns what each gave, and the map."""
            count[0] += 1
            page.evaluate(WATCH)
            body = {"connection": held["connection"], "request_id": request_id or f"smoke-{time.time_ns()}-{count[0]}", "calls": [{"tool": tool, "arguments": arguments} for tool, arguments in calls]}
            status, done = post("/live/run", body)
            assert status == 200, done
            assert done["ok"] == ok, done
            return [call.get("result") or call["error"] for call in done["calls"]], page.evaluate(STATE)
        names = {tool["name"] for tool in held["tools"]}
        assert {"query_data", "run_code", "move_camera"} <= names and not names & {"draw", "show_results"}, names
        # Nothing is done before the request is understood, and a job is opened with the person's own words.
        (early,), _ = do(("query_data", {"layer": "flights"}), ok=False)
        assert "open_job" in early and not fixed.seen, early
        words = "show me flights over Texas"
        do(("open_job", {"asked": words, "parts": [{"kind": "show", "because": "show me", "slots": {"subject": {"value": "flights", "from": "said", "because": "flights"},
            "limit": {"value": "over Texas", "from": "said", "because": "over Texas"}}}]}),
           ("submit", {"step": "question", "record": {"subject": ["all-aircraft"], "place": {"names": ["Texas"]}, "time": "now", "must_show": ["aircraft"]}}),
           ("submit", {"step": "plan", "record": {"tasks": [{"id": "t1", "agent": "flights-space", "tool": "query_data", "goal": "Aircraft over Texas", "covers": ["aircraft"], "done_when": "counted"}]}}))
        start = page.evaluate(STATE)["camera"]
        find = lambda place, **more: ("query_data", {"layer": "flights", "areas": [{"place": place}], **more})
        # A count leaves the map alone.
        (texas,), state = do(find("Texas"))
        inside = len(titles("flights", "Texas"))
        assert texas["matched"] == inside and not state["on"] and not state["peak"] and state["camera"] == start, (texas, state["peak"])
        # Exactly the five fastest, with no whole layer for a single frame.
        (five,), _ = do(("query_data", {"layer": "flights", "areas": [{"place": "Dallas", "radius_km": 150}], "rank": {"by": "ground_speed_kt", "top": 5}}))
        expected = near_dallas(150)
        assert five["matched"] == len(expected), (five["matched"], len(expected), fixed.seen[-1])
        do(("submit", {"step": "design", "record": {"id": "d1", "claim": "The five fastest near Dallas", "form": "own", "shows": [five["result"]], "ramp": "kinds",
                                                    "layers": [{"role": "things", "block": "own", "what": "each aircraft where it is", "result": five["result"]}]}}))
        # Drawn by the app's own code: exactly those, in order, and not one row of a layer switched on for it.
        (drawn,), state = do(dots(five["result"], "Fastest near Dallas", "gold"))
        assert drawn["returned"] == [one["properties"]["title"] for one in expected[:5]] == state["marked"], (drawn, state["marked"])
        assert not state["on"] and not state["peak"] and state["camera"] == start, state
        page.screenshot(path=str(OUT / "connected-five-fastest.jpg"), type="jpeg", quality=80)
        do(("remove", {"what": "drawings"}))
        # A country is its border, detached islands included.
        (india,), _ = do(find("India"))
        (drawn,), _ = do(dots(india["result"], "Over India"))
        assert sorted(drawn["returned"]) == sorted(titles("flights", "India")), drawn
        # Two places and a source's own words about what it covers.
        (quakes,), _ = do(("query_data", {"layer": "earthquakes", "areas": [{"place": "Japan"}], "last_hours": 168}))
        (near,), _ = do(("query_data", {"layer": "airports", "areas": [{"result": quakes["result"], "radius_km": 30}]}))
        (first, second), _ = do(dots(quakes["result"], "Earthquakes"), dots(near["result"], "Airports", "cyan"))
        assert sorted(second["returned"]) == ["Haneda", "Yao"] and len(first["returned"]) == 3 and len(AIRPORTS) > 2, (first, second)
        # "The second one", followed and let go.
        (slow,), _ = do(find("France", rank={"by": "ground_speed_kt", "order": "asc", "top": 3}, filters=[{"field": "barometric_altitude_ft", "op": ">", "value": 20000}]))
        assert [row["ground_speed_kt"] for row in slow["rows"]] == [250, 260, 270], slow
        _, state = do(("follow", {"result": slow["result"], "item": 2}))
        assert state["following"], state
        _, state = do(("follow", {"stop": True}))
        assert not state["following"]
        # What is in a shape with no name, counted by type.
        (ships,), _ = do(("query_data", {"layer": "vessels", "areas": [{"polygon": DRAWN}], "group_by": "Ship type"}))
        counts = json.dumps(ships["groups"])
        assert ships["matched"] == 9 and all(word in counts for word in ("Cargo", "Tanker", "Passenger")), ships
        assert not ships["coverage"]["complete"], "Ships were reported as every ship there is"
        # A source that is down is not a count of zero.
        fixed.down.add("earthquakes")
        (down,), _ = do(("query_data", {"layer": "earthquakes", "areas": [{"place": "Japan"}]}), ok=False)
        assert "did not answer" in down, down
        fixed.down.clear()
        (wrong,), _ = do(find("Texas", rank={"by": "warp_speed"}), ok=False)
        assert "warp_speed" in wrong, wrong
        # The same request twice runs once.
        searches = len(fixed.seen)
        done, _ = do(find("Texas"), request_id="smoke-same-request")
        again, _ = do(find("Texas"), request_id="smoke-same-request")
        assert again == done and len(fixed.seen) == searches + 1, fixed.seen[searches:]
        # Only the listed tools get through.
        for tool in ("draw", "script"):
            assert post("/live/run", {"connection": held["connection"], "request_id": f"smoke-bad-{tool}", "calls": [{"tool": tool, "arguments": {}}]})[0] == 422, tool
        # Clearing takes back everything the other app added, and stopping ends its access.
        _, state = do(("remove", {"what": "everything"}))
        assert not state["on"] and not state["marks"], state
        page.locator('[data-control="connect.stop"]').click()
        status, gone = post("/live/run", {"connection": held["connection"], "request_id": "smoke-after-stop", "calls": [{"tool": "look_at_map", "arguments": {}}]})
        assert status == 410, gone
    return f"{count[0]} commands, {len(ROWS['flights'])} aircraft known, never more drawn than asked for"


@check
def a_job_goes_from_the_words_to_a_checked_answer(base, page, ctx):
    """One whole request over the live connection: understood, planned, queried with code, designed, drawn, measured by the
    map, judged and answered. A number nobody found, and a picture that leaves things out, are held back."""
    import threading

    from fixed_globe import FixedGlobe

    def post(path, body):
        out = []
        worker = threading.Thread(target=lambda: out.append(api(base, f"/api/v1{path}", body)))
        worker.start()
        while worker.is_alive():
            page.wait_for_timeout(20)
        assert out[0][0] == 200, out[0]
        return out[0][1]

    with FixedGlobe(page):
        page.goto(f"{base}/", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        page.locator("#connect-button").click()
        page.wait_for_function("() => window.earth.connect.state === 'ready'")
        held = post("/live/connect", {"code": re.search(r"code ([A-Z0-9-]{9})", page.evaluate("() => window.earth.connect.prompt"))[1]})["connection"]
        count = [0]

        def do(*calls, role="lead", ok=True):
            count[0] += 1
            done = post("/live/run", {"connection": held, "request_id": f"job-{time.time_ns()}-{count[0]}", "role": role, "calls": [{"tool": tool, "arguments": arguments} for tool, arguments in calls]})
            assert done["ok"] == ok, done
            return done["calls"]
        say = lambda step, record: ("submit", {"step": step, "record": record})
        asked = "where did the ground shake near Japan this week"
        done = do(("open_job", {"asked": asked, "parts": [{"kind": "show", "because": "where did the ground shake", "slots": {
                      "subject": {"value": "earthquakes", "from": "inferred", "because": "the ground shake"}, "place": {"value": "Japan", "from": "said", "because": "near Japan"},
                      "limit": {"value": "only where", "from": "said", "because": "where"}}}]}),
                  say("question", {"subject": ["earthquakes"], "place": {"names": ["Japan"]}, "time": {"last_hours": 168}, "must_show": ["quakes"]}),
                  say("plan", {"tasks": [{"id": "t1", "agent": "hazards", "tool": "run_query", "goal": "Quakes near Japan and the airports beside them", "covers": ["quakes"], "done_when": "saved"}]}))
        assert "earthquakes" in json.dumps(done[0]["result"]["layers_that_fit"][:4]), done[0]
        query = """const quakes = await q.layer("earthquakes", {areas: [{place: "Japan"}], last_hours: 168});
const airports = await q.layer("airports");
const rows = q.nearest(quakes, airports).map(({row, found}) => ({...row, airport_km: Math.round(found[0]?.km ?? 0)}));
return {id: await q.save(rows, {name: "Quakes and their nearest airport", units: {airport_km: "km"}}), many: rows.length};"""
        (found,) = do(("run_query", {"title": "Quakes near Japan", "code": query}), role="hazards")
        result, many = found["result"]["returned"]["id"], found["result"]["returned"]["many"]
        assert many == 3 and found["results_suit"][result]["count"] == 3, found
        draw = """const rows = await map.rows("%s");
map.frame(({ctx, project, touch, spread}) => { for (const row of rows.slice(0, MANY)) { const at = project(row.lon, row.lat); if (!at.front) continue;
  ctx.beginPath(); ctx.arc(at.x, at.y, 9, 0, 7); ctx.fillStyle = "#f2c14d"; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = "#101010"; ctx.stroke(); touch(row, {x: at.x, y: at.y, radius: 12}); } });""" % result
        design = {"id": "d1", "claim": "The ground shook in three places", "form": "own", "shows": [result], "ramp": "heat", "layers": [{"role": "things", "block": "own", "what": "each quake", "result": result}]}
        (wrong,) = do(say("design", {**design, "form": "heat", "layers": [{"role": "field", "block": "heat", "what": "density", "result": result}]}), ok=False)
        assert "too few" in json.dumps(wrong["problems"]), wrong
        do(say("design", design), role="visuals")
        # Over the South Atlantic nobody sees Japan. A drawing with a fault does not move the view, and the good one does.
        page.evaluate("() => { const E = window.earth, C = E.Cesium; E.earth.viewer.camera.setView({ destination: C.Cartesian3.fromDegrees(-20, -20, 4e6) }); }")
        (part,) = do(("run_code", {"title": "Quakes", "code": draw.replace("MANY", "1"), "legend": [{"meaning": "Quake", "color": "#f2c14d"}]}), role="visuals")
        assert "1 of 3 are shown" in json.dumps(part["result"]["fix"]), part
        assert near(center(page), -20, -20, 5) and "left where" in part["result"]["camera"], (center(page), part)
        (whole,) = do(("run_code", {"title": "Quakes", "file": "code/d1.v1.js", "edits": [{"find": "rows.slice(0, 1)", "replace": "rows"}], "legend": [{"meaning": "Quake", "color": "#f2c14d"}]}), role="visuals")
        assert whole["result"]["measured"]["drawn"][result] == {"rows": 3, "drawn": 3} and whole["result"]["measured"]["fps"] >= 30, whole
        assert "flew there" in whole["result"]["camera"] and whole["result"]["measured"]["in_view"] >= 0.5, whole
        lat, lon = center(page)
        assert 20 < lat < 50 and 120 < lon < 160, (lat, lon)
        page.screenshot(path=str(OUT / "job-flew-there.jpg"), type="jpeg", quality=80)
        assert len(page.evaluate("() => window.earth.control.visuals.list()")) == 1, "the first version stayed"
        (seen,) = do(("take_picture", {}), role="critic")
        do(say("review", {"drawing": "d1.v2", "picture": seen["result"]["picture"], "must_show": {"quakes": True}, "verdict": "pass"}), role="critic")
        (loose,) = do(say("answer", {"text": "It shook in 7 places."}), ok=False)
        assert "without a source" in json.dumps(loose["problems"]), loose
        (told,) = do(say("answer", {"text": "It shook in 3 places.", "numbers": [{"value": 3, "from": result, "field": "count"}]}))
        assert told["result"]["step"] == "done"
        page.wait_for_function("() => [...document.querySelectorAll('.connect-steps .is-job')].some((row) => row.textContent.includes('Answered'))", timeout=10000)
        assert page.locator("#ask").is_visible(), "the chat did not open when the app connected"
        page.screenshot(path=str(OUT / "job-steps.jpg"), type="jpeg", quality=80)
        with page.expect_download() as saved:
            page.locator('[data-control="connect.save-job"]').click()
        job = json.loads(Path(saved.value.path()).read_text())
        assert {"intent.json", "question.json", "plan.json", "queries/q1.js", "design/d1.json", "code/d1.v2.js", "reviews/d1.v2.json", "answer.json"} <= set(job["files"]), list(job["files"])
        page.locator('[data-control="connect.stop"]').click()
    return f"{count[0]} commands, {len(job['files'])} files in the job"


@check
def a_drawing_can_be_found_read_and_taken_over(base, page, ctx):
    """A lost connection's job goes on with a new prompt; a drawing far away and one of a field have a way there; place names
    keep off a drawing's card; a color that cannot be seen is sent back; Clean map takes the dated imagery off as well."""
    page.goto(f"{base}/", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    page.locator("#connect-button").click()

    def connect(before=""):
        page.wait_for_function("(old) => window.earth.connect.state === 'ready' && !(old && window.earth.connect.prompt.includes(old))", arg=before, timeout=15000)
        code = re.search(r"code ([A-Z0-9-]{9})", page.evaluate("() => window.earth.connect.prompt"))[1]
        return code, api(base, "/api/v1/live/connect", {"code": code})[1]

    def run(held, tool, given):
        out = page.evaluate("""([path, body]) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((answer) => answer.json())""",
                            ["/api/v1/live/run", {"connection": held, "request_id": f"take-{time.time_ns()}", "calls": [{"tool": tool, "arguments": given}]}])
        return out["calls"][0]
    code, first = connect()
    asked = "how many ships are near Dubai"
    job = run(first["connection"], "open_job", {"asked": asked, "parts": [{"kind": "find", "because": "how many", "slots": {"subject": {"value": "ships", "from": "said", "because": "ships"}}}]})["result"]["job"]
    page.locator('[data-control="connect.stop"]').click()
    if not page.locator('[data-control="connect.renew"]').is_visible():
        page.locator("#connect-button").click()
    page.locator('[data-control="connect.renew"]').click()
    _, second = connect(code)
    assert second["going_on"]["job"] == job and second["going_on"]["asked"] == asked, second

    # A wind over Europe, seen from over the Pacific.
    page.evaluate("() => { const E = window.earth, C = E.Cesium; E.earth.viewer.camera.setView({ destination: C.Cartesian3.fromDegrees(-150, -10, 1.2e7) }); }")
    wind = tell(page, ("weather_field", {"place": "Europe"}))[0]["results"]["field"]["result"]
    (blown,) = tell(page, ("run_code", {"title": "Wind", "legend": [], "code": f"await map.flow((await map.rows('{wind}')).find((row) => row.grid?.u), {{}});"}))
    found = page.evaluate("([drawings, results]) => window.earth.control.visuals.measure({ drawings, results })", [[blown["drawing"]], [wind]])
    assert found["drawn"][wind]["drawn"] >= 1 and not found.get("blank") and found["in_view"] == 0, found
    page.locator('[data-control="connect.drawing-fly"]').last.click()
    page.wait_for_function("""() => { const { latitude, longitude } = window.earth.earth.viewer.camera.positionCartographic; return latitude > 0.6 && longitude > -0.4 && longitude < 0.9; }""", timeout=15000)
    page.wait_for_timeout(1500)
    page.screenshot(path=str(OUT / "wind-found.jpg"), type="jpeg", quality=80)
    tell(page, ("remove", {"what": "drawings"}))

    # The card of a tour lies over the map, and no place name runs across it.
    tell(page, ("run_code", {"title": "Tour", "legend": [], "code": "const spots = Array.from({length: 12}, (_, at) => ({title: `Stop ${at}`, lon: at * 2, lat: 45 + at / 3, time: `2026-12-${10 + at}`})); await map.timeline(spots, {});"}))
    page.wait_for_function("() => window.earth.earth.drawnPanels?.length", timeout=8000)
    page.wait_for_timeout(1500)
    crossing = """() => { const canvas = window.earth.earth.scene.canvas.getBoundingClientRect(), panels = window.earth.earth.drawnPanels;
      return [...document.querySelectorAll('.globe-label')].filter((node) => { const b = node.getBoundingClientRect(); return b.width && getComputedStyle(node).opacity > 0.1 && panels.some(([l, t, r, d]) => b.left - canvas.left < r && b.right - canvas.left > l && b.top - canvas.top < d && b.bottom - canvas.top > t); }).map((node) => node.textContent); }"""
    with contextlib.suppress(PlaywrightTimeout):  # the names are laid out again a moment after the card comes
        page.wait_for_function(f"() => !({crossing})().length", timeout=5000)
    crossed = page.evaluate(crossing)
    assert not crossed, crossed
    tell(page, ("remove", {"what": "drawings"}))
    assert not page.evaluate("() => window.earth.earth.drawnPanels.length"), "the bar is gone and names still keep off it"

    # Gray on gray is on the map, but nobody sees it: the check that runs it for two seconds says so. What a color stands
    # out from is the finished map, not the empty globe before it.
    still(page)
    page.wait_for_function("() => window.earth.earth.scene.globe.tilesLoaded", timeout=30000)
    ask = lambda color: page.evaluate("(id) => window.earth.control.visuals.measure({ drawings: [id], results: [] })", tell(page, ("run_code", {"title": "Dots", "legend": [], "code":  # noqa: E731
              "map.frame(({ctx, project}) => { for (let at = 0; at < 30; at++) { const p = project(at % 6 * 3, 42 + Math.floor(at / 6) * 2); if (!p.front) continue; ctx.beginPath(); ctx.arc(p.x, p.y, 14, 0, 7); ctx.fillStyle = 'COLOR'; ctx.fill(); } });".replace("COLOR", color)}))[0]["drawing"])
    clear, faint = ask("#f2c14d"), ask("#666866")
    assert clear["painted"] >= 3 and faint["painted"] < 1.8 and clear["fps"] >= 30, (clear, faint)

    # A mountain of counts, begun without an await: it is there, in color, and the base map under it is as it was.
    hill = ("const all = Array.from({ length: 900 }, (_, at) => [(at * 7.3) % 20, 35 + (at * 3.7) % 15]), g = map.density(all, { radius_km: 300 }), ramp = map.ramp('heat');"
            "map.mesh(map.relief(g, { height: (v) => v / g.most * 600000, color: COLOR }));")
    chosen = page.evaluate("() => window.earth.earth.basemapId")
    (good,), (wrong,) = (tell(page, ("run_code", {"title": "Hill", "legend": [], "code": hill.replace("COLOR", color)})) for color in ("(v) => ramp(v / g.most)", "(v) => { const c = ramp(v); return [c[0], c[1], c[2], 255]; }"))
    assert "not a color" in json.dumps(wrong), wrong
    seen = page.evaluate("(id) => window.earth.control.visuals.measure({ drawings: [id], results: [] })", good["drawing"])
    assert seen["black"] < 0.2 and seen["painted"] >= 1.8 and page.evaluate("() => window.earth.earth.basemapId") == chosen, seen
    tell(page, ("remove", {"what": good["drawing"]}))

    page.evaluate("() => window.earth.timemachine.compareYears(2016, 2026)")
    assert page.evaluate("() => window.earth.timemachine.snapshot().active")
    page.locator(".clear-button").click()
    page.wait_for_function("() => !window.earth.timemachine.snapshot().active && !window.earth.control.visuals.size", timeout=8000)
    page.locator(".toast button", has_text="Undo").last.click()
    page.wait_for_function("() => window.earth.timemachine.snapshot().active && window.earth.timemachine.snapshot().compare", timeout=8000)
    return f"job {job} went on, the wind was found, names kept off the bar, faint {faint['painted']} against {clear['painted']}"


@check
def every_building_block_draws(base, page, ctx):
    """Each of the 36 blocks on data made here: it draws, says nothing is wrong, keeps up 30 frames a second, and leaves
    nothing behind. Pictures in scripts/out/blocks. Without a graphics card the speed says more about the computer than
    about the block, so it is told and not asked for."""
    from block_examples import DATA, EXAMPLES, SAVED
    folder = OUT / "blocks"
    folder.mkdir(exist_ok=True)
    page.goto(f"{base}/", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    page.wait_for_function("() => window.earth?.control && window.earth.connect")
    data, slow, wrong = {}, [], []
    for made in tell(page, *(("run_query", {"title": "Data for the blocks", "code": f"const WANTED = {json.dumps(names)};{DATA}"}) for names in SAVED)):
        assert made.get("status") == "ok", made
        data |= made["returned"]
    only = [name for name in os.environ.get("BLOCKS", "").split(",") if name]
    for name, ((lon, lat, high), code) in EXAMPLES.items():
        if only and name not in only:
            continue
        page.evaluate("""([lon, lat, km]) => { const E = window.earth, C = E.Cesium; E.earth.viewer.camera.setView({ destination: C.Cartesian3.fromDegrees(lon, lat, km * 1000), orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 } }); }""", [lon, lat, high])
        (drawn,) = tell(page, ("run_code", {"title": name, "code": f"const DATA = {json.dumps(data)};\n{code}", "legend": []}))
        if "failed" in drawn:
            wrong.append(f"{name}: {drawn['failed'][:160]}")
            continue
        page.wait_for_timeout(1400)  # what arrives or grows has arrived
        shown = [data[key] for key in data if f"DATA.{key}" in code]
        found = page.evaluate("([drawings, results]) => window.earth.control.visuals.measure({ drawings, results })", [[drawn["drawing"]], shown])
        page.screenshot(path=str(folder / f"{name}.jpg"), type="jpeg", quality=80)
        stopped = [one for one in page.evaluate("() => window.earth.control.visuals.list()") if one.get("stopped")]
        if stopped or found.get("blank") or found.get("error"):
            wrong.append(f"{name}: {stopped or found}")
        if found["fps"] < 30:
            slow.append(f"{name} {found['fps']}")
        tell(page, ("remove", {"what": "drawings"}))
    left = page.evaluate("() => document.querySelectorAll('.visual-canvas').length")
    assert not wrong and not left and (SOFTWARE_GL or not slow), (wrong, slow, left)
    return f"{len(only) or len(EXAMPLES)} blocks drawn, " + (f"without a graphics card; below 30 frames a second: {slow or 'none'}" if SOFTWARE_GL else "each at 30 frames a second or more")


@check
def a_drawing_moves_the_view_only_after_a_press_and_shows_ships_and_satellites_as_models(base, page, ctx):
    """A tour leaves the view where the person has it until they press its button, and then flies. A handle that is dragged
    keeps the globe still and hears start, move and end. A ship and a satellite of a result stand as their 3D models."""
    page.goto(f"{base}/?buildings=0&c=35.68,139.69,3000,0,0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    page.wait_for_function("() => window.earth?.control && window.earth.connect")
    was = center(page)
    tour = 'return (await map.tour([{ lon: 2.35, lat: 48.86, height_km: 2000, title: "Paris" }, { lon: 12.5, lat: 41.9, height_km: 2000, title: "Rome" }])).steps;'
    (made,) = tell(page, ("run_code", {"title": "A tour", "code": tour, "legend": [{"meaning": "Stops of the tour", "color": "#f2c14d"}]}))
    assert made.get("returned") == 2, made
    page.wait_for_function("(id) => window.earth.control.visuals.get(id)?.grips?.some(({ id }) => id.endsWith('next'))", arg=made["drawing"], timeout=20000)
    page.wait_for_timeout(800)
    assert near(center(page), *was, 5), "drawing a tour moved the view before any press"
    page.screenshot(path=str(OUT / "tour-before-press.jpg"), type="jpeg", quality=82)
    left, top, right, bottom = page.evaluate("(id) => window.earth.control.visuals.get(id).grips.find(({ id }) => id.endsWith('next')).box", made["drawing"])
    page.mouse.click((left + right) / 2, (top + bottom) / 2)
    page.wait_for_function("() => Math.abs(window.earth.earth.center().lat - 48.86) < 2 && Math.abs(window.earth.earth.center().lon - 2.35) < 2", timeout=20000)
    page.wait_for_timeout(600)
    page.screenshot(path=str(OUT / "tour-after-press.jpg"), type="jpeg", quality=82)
    tell(page, ("remove", {"what": "drawings"}))
    # A handle of the code's own: dragging it holds the globe still and the code hears every phase.
    button = """map.frame(({ ctx, width, height, grip }) => {
  const left = width / 2 - 70, top = height / 2 - 28;
  ctx.fillStyle = "#f2c14d"; ctx.fillRect(left, top, 140, 56); ctx.fillStyle = "#111"; ctx.font = "600 15px sans-serif"; ctx.fillText("Drag me", left + 36, top + 33);
  grip("drag", { left, top, width: 140, height: 56 }, ({ phase }) => { if (phase !== "move") console.log(phase); }, "grab");
});"""
    (made,) = tell(page, ("run_code", {"title": "A handle", "code": button, "legend": [{"meaning": "A handle", "color": "#f2c14d"}]}))
    drawing = made["drawing"]
    page.wait_for_function("(id) => window.earth.control.visuals.get(id)?.grips?.length > 0", arg=drawing, timeout=20000)
    width, height = page.viewport_size["width"], page.viewport_size["height"]
    was = center(page)
    page.mouse.move(width / 2, height / 2)
    page.mouse.down()
    for step in range(1, 8):
        page.mouse.move(width / 2 + step * 25, height / 2 + step * 12)
        page.wait_for_timeout(60)
    page.mouse.up()
    page.wait_for_timeout(800)
    assert near(center(page), *was, 5), "dragging a handle moved the globe"
    logs = page.evaluate("(id) => window.earth.control.visuals.get(id).logs", drawing)
    assert logs[:2] == ["start", "end"] and "press" not in logs, logs
    tell(page, ("remove", {"what": "drawings"}))
    # Far enough back to see the satellite, 420 km up, beside the ship.
    page.evaluate("() => window.earth.earth.flyTo({ lon: 2.4, lat: 48.9, range: 1800000, pitch: -25, heading: 0, duration: 0 })")
    rows = """return await q.save([{ title: "Ever Given", lon: 2.6, lat: 49.2, mmsi: 353136000, ship_type: "Cargo", course: 40 }, { title: "ISS (ZARYA)", lon: 2.2, lat: 48.6, height: 420000, norad_id: 25544 }], { name: "A ship and a satellite" });"""
    (saved,) = tell(page, ("run_query", {"title": "Models", "code": rows}))
    (shown,) = tell(page, ("run_code", {"title": "Models", "code": f'await map.model("{saved["returned"]}"); return 2;', "legend": [{"meaning": "A ship and a satellite", "color": "#f2c14d"}]}))
    assert shown.get("returned") == 2 and "failed" not in shown, shown
    page.wait_for_function("(id) => [...window.earth.control.visuals.get(id).things.values()].reduce((n, one) => n + (one.models?.length ?? 0), 0) === 2", arg=shown["drawing"], timeout=30000)
    page.wait_for_timeout(2500)
    page.screenshot(path=str(OUT / "models-ship-satellite.jpg"), type="jpeg", quality=82)
    tell(page, ("remove", {"what": "drawings"}))
    return "a tour flew only after its button was pressed; a dragged handle held the globe; a ship and a satellite stood as models"


@check
def a_full_layer_comes_back_and_interruptions_are_told(base, page, ctx):
    """The aircraft layer the person switched on comes back as it was, and a flight the person takes over says so."""
    from fixed_globe import STATE, WATCH, FixedGlobe, ROWS
    with FixedGlobe(page) as fixed:
        page.goto(f"{base}/", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        page.evaluate("() => window.earth.layers.setLayer('flights', true)")
        page.wait_for_function("() => window.earth.layers.state('flights').features?.length > 5000", timeout=30000)
        page.evaluate(WATCH)
        everyone = len(page.evaluate(STATE)["on"]["flights"])
        tell(page, ("query_data", {"layer": "flights", "areas": [{"place": "Dallas", "radius_km": 150}], "rank": {"by": "ground_speed_kt", "top": 5}}), dots("$1", "Fastest"))
        assert len(page.evaluate(STATE)["on"]["flights"]) == everyone, "a drawing left the person's layer alone"
        # Following something the layer does not hold puts that one thing on the globe.
        tell(page, ("follow", {"result": "r1", "item": 1}), ("follow", {"stop": True}))
        page.evaluate("() => window.earth.results.close()")
        page.wait_for_function("(many) => window.earth.layers.state('flights').features?.length >= many", arg=everyone, timeout=30000)
        # How see-through a layer was comes back exactly.
        was = page.evaluate("() => window.earth.layers.opacityOf('flights')")
        tell(page, ("set_layer", {"layer": "flights", "opacity": 0.4}))
        assert page.evaluate("() => window.earth.layers.opacityOf('flights')") == 0.4
        tell(page, ("remove", {"what": "last_change"}))
        assert page.evaluate("() => window.earth.layers.opacityOf('flights')") == was and page.evaluate("() => window.earth.layers.state('flights').selected")
        page.evaluate("() => window.earth.layers.setLayer('flights', false)")
        # More than 5,000 matches: all of them are there for a drawing.
        told, = tell(page, ("query_data", {"layer": "flights"}))
        distinct = len({one["properties"]["ICAO address"] for one in ROWS["flights"]})
        assert told["matched"] == told["in_result"] == distinct and "left_out" not in told, told
        # A flight the person takes over is reported as interrupted, not as arrived.
        strongest, = tell(page, ("query_data", {"layer": "earthquakes", "areas": [{"place": "Japan"}], "rank": {"by": "magnitude", "top": 1}}))
        stopped = page.evaluate("""async (result) => {
          const { connect, earth } = window.earth;
          const flying = connect.carryOut({ calls: [{ tool: "move_camera", arguments: { result, asked_with: "fly to", those_words_ask: "to go, fly, zoom, turn or look somewhere" } }] });
          await new Promise((resolve) => setTimeout(resolve, 900));
          earth.viewer.camera.cancelFlight();
          return JSON.stringify(await flying);
        }""", strongest["result"])
        assert "interrupted" in stopped, stopped
        assert fixed.seen
    return f"{everyone:,} aircraft came back after five; an interrupted flight says so"


@check
def wrong_requests_are_refused_in_words(base, page, ctx):
    """An unlisted tool, action or argument, a secret and code without a title or a legend are each refused with a reason, and a
    listed action and a named control work."""
    page.goto(f"{base}/?buildings=0&c=35.6762,139.6503,5,0,0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("() => window.earth.connect && window.earth.clock")
    refused = tell(page, ("run_code", {"code": "1"}), ("draw", {"title": "x"}), ("use_capability", {"name": "make_coffee"}), ("use_capability", {"name": "constructor"}), ("use_capability", {"name": "set_optics", "arguments": {"mode": "thermal"}}),
                   ("use_capability", {"name": "set_optics", "arguments": {"mode": "flir", "script": "alert(1)"}}), ("use_capability", {"name": "keys.value", "value": "x"}),
                   ("use_capability", {"name": "connect.stop"}))
    code, draw, coffee, inherited, choice, argument, key, own = (one.get("failed") or str(one) for one in refused)
    assert "title" in code and "no tool called draw" in draw and "make_coffee" in coffee and "constructor" in inherited and "flir" in choice and "script" in argument and "yours to do" in key and "connection itself" in own, refused
    assert page.evaluate("() => window.earth.optics.mode") == "off"
    tell(page, ("use_capability", {"name": "set_optics", "arguments": {"mode": "flir"}}), ("use_capability", {"name": "globe.seafloor", "value": True}))
    assert page.evaluate("() => [window.earth.optics.mode, document.querySelector('[data-control=\"globe.seafloor\"]').checked]") == ["flir", True]
    tell(page, ("use_capability", {"name": "set_optics", "arguments": {"mode": "off"}}), ("use_capability", {"name": "globe.seafloor", "value": False}))
    return "unlisted and wrong requests are refused with a reason; a listed action and a named control work"


# Which of the places ([lon, lat]) the person can see: on this side of the Earth and inside the window.
IN_VIEW = """(places) => { const { earth, Cesium } = window.earth, { scene } = earth, { canvas } = scene;
  const horizon = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, scene.camera.positionWC);
  return places.map(([lon, lat]) => { const at = Cesium.Cartesian3.fromDegrees(lon, lat);
    const spot = horizon.isPointVisible(at) && Cesium.SceneTransforms.worldToWindowCoordinates(scene, at);
    return Boolean(spot && spot.x > 0 && spot.y > 0 && spot.x < canvas.clientWidth && spot.y < canvas.clientHeight); }); }"""


@check
def the_strongest_two_are_marked(base, page, ctx):
    """"Mark the top two earthquakes": both, the view unmoved, and a list the keyboard can use."""
    from fixed_globe import STATE, FixedGlobe
    with FixedGlobe(page):
        page.goto(f"{base}/?buildings=0&c=45,150,3,0,0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        page.evaluate("() => window.earth.connect.ask.open({ focus: false })")
        still(page)
        was = page.evaluate(STATE)["camera"]
        found, drawn = tell(page, ("query_data", {"layer": "earthquakes", "rank": {"by": "magnitude", "top": 2}}), dots("$1", "Two strongest earthquakes", "#d55e00"))
        page.wait_for_timeout(800)
        state = page.evaluate(STATE)
        assert state["marked"] == drawn["returned"] == ["Kamchatka, Russia", "East of Hokkaido, Japan"] and state["camera"] == was, (state, drawn)
        page.screenshot(path=str(OUT / "marked-top-two.jpg"), type="jpeg", quality=88)
        entries = page.locator(".connect-drawing .connect-link")
        assert entries.all_inner_texts() == ["Kamchatka, Russia", "East of Hokkaido, Japan", "Fly there", "Remove from the map"], entries.all_inner_texts()
        assert "Two strongest earthquakes, 2" in page.locator(".connect-spoken").inner_text()
        refused, = tell(page, ("move_camera", {"result": found["result"], "item": 1, "asked_with": "mark", "those_words_ask": "to show, mark, draw, find or compare things"}))
        assert "does not ask" in refused["failed"], refused
        assert page.evaluate(STATE)["camera"] == was
        entries.nth(1).focus()
        page.keyboard.press("Enter")
        page.wait_for_function("() => Math.abs(window.earth.earth.center().lat - 42) < 1", timeout=15000)
        still(page)
        # "Fly there" of the whole drawing: both of its places end up in the picture, from the other side of the Earth too.
        page.evaluate("() => { const { earth, Cesium } = window.earth; earth.viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(-60, 0, 9e6) }); }")
        places = [[158.6, 53.0], [146.0, 42.0]]
        assert page.evaluate(IN_VIEW, places) == [False, False]
        entries.nth(2).focus()
        page.keyboard.press("Enter")
        page.wait_for_function(f"(places) => ({IN_VIEW})(places).every(Boolean)", arg=places, timeout=15000)
        still(page)
        assert page.evaluate(IN_VIEW, places) == [True, True]
        page.screenshot(path=str(OUT / "fly-to-drawing.jpg"), type="jpeg", quality=88)
        entries.last.click()
        assert page.evaluate(STATE)["marks"] == [] and page.locator(".connect-drawing").count() == 0
    return "both drawn and listed by name; the view moved only for the person's own key press"


@check
def satellites_mean_every_satellite(base, page, ctx):
    """"Satellites over the USA" reads every satellite list, not only the one that used to be called Satellites."""
    from fixed_globe import STATE
    page.goto(f"{base}/?buildings=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    page.evaluate("() => window.earth.connect.ask.open({ focus: false })")
    still(page)
    was = page.evaluate(STATE)["camera"]
    found, shown = tell(page, ("query_data", {"layer": "all-satellites", "areas": [{"place": "United States"}], "group_by": "source_layer"}),
                        ("run_code", {"title": "Satellites", "legend": [], "code": (DOTS % ("$1", "violet")).replace("rows.map((row) => row.title)", "Object.entries(Object.groupBy(rows, (row) => row.layer)).map(([name, own]) => [name, own.length])").replace("7, 0, 7", "2, 0, 7")}))
    assert not found.get("failed") and not shown.get("failed"), (found, shown)
    state = page.evaluate(STATE)
    drawn = dict(shown["returned"])
    assert found["examined"] > 10000 and found["matched"] > 100 and len(drawn) >= 4 and sum(drawn.values()) == found["matched"], (found["examined"], found["matched"], drawn)
    assert state["camera"] == was
    # Their layers are off, and still the code gets each at its real height, not on the ground.
    # One on a long orbit climbs or falls by hundreds of km between its report and now.
    low = page.evaluate("(id) => window.earth.control.tools.rowsOf(id).rows.filter((row) => !(Math.abs(row.height / 1000 - row.altitude_km) < Math.max(500, row.altitude_km / 10) && row.height > 1e5)).map((row) => [row.title, row.height, row.altitude_km]).slice(0, 5)", found["result"])
    assert not low, low
    page.wait_for_timeout(1500)
    page.screenshot(path=str(OUT / "satellites-usa.jpg"), type="jpeg", quality=85)
    groups = page.evaluate("() => { const { catalog } = window.earth.layers, sats = catalog.filter((layer) => layer.category === 'Satellites'); return [sats.map((layer) => layer.name), [...new Set(catalog.map((layer) => layer.category))]]; }")
    assert not {name.lower() for name in groups[0]} & {name.lower() for name in groups[1]}, groups
    return f"{found['matched']} of {found['examined']:,} satellites over the USA, from {len(drawn)} lists, each at its height; no layer shares its heading's name"


@check
def every_visit_starts_with_nothing_on(base, page, ctx):
    """What an earlier visit switched on stays off until asked for."""
    from fixed_globe import FixedGlobe
    on = "() => window.earth.layers.active().map((st) => st.layer.id)"
    try:
        with FixedGlobe(page):
            page.goto(f"{base}/?buildings=0", wait_until="domcontentloaded")
            page.evaluate("""() => { localStorage.setItem('panopta:smart-layers', '1'); localStorage.setItem('panopta.sonar', JSON.stringify({ on: true, settings: {} })); }""")
            page.reload(wait_until="domcontentloaded")
            page.locator("#splash").wait_for(state="detached", timeout=40000)
            page.wait_for_timeout(3500)  # Smart layers used to act about a second after the view settled.
            assert page.evaluate(on) == [] and not page.evaluate("() => window.earth.smart.enabled || document.body.classList.contains('sonar-on')")
            assert page.locator("aside.side-a input:checked").count() == 0
            page.screenshot(path=str(OUT / "starts-empty.jpg"), type="jpeg", quality=80)
    finally:
        page.evaluate("() => { localStorage.removeItem('panopta:smart-layers'); localStorage.removeItem('panopta.sonar'); }")
    return "Smart layers and the radar sweep of an earlier visit stay off, and no switch is on"


@check
def show_on_map_shows_only_what_was_asked(base, page, ctx):
    """"Show me X" shows only X: the search is answered here, so the check does not depend on what is live."""
    find, relay, quakes = "**/api/v1/live/find", "**/api/v1/media/hls?*", "**/api/v1/layers/earthquakes/features*"
    plans, playback = [], []
    source = "https://cams.example/harbour.m3u8"

    def camera(name, lon):
        return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, 39.0]}, "properties": {
            "title": name, "Country": "United States", "Live HLS": source}}

    def plane(sign, lon):
        return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, 52.0]}, "properties": {
            "title": sign, "ICAO address": sign.lower(), "From": "JFK · New York", "To": "DEL · Delhi", "Barometric altitude (ft)": 36000, "Ground speed (kt)": 480, "Track (°)": 90,
            "_from_code": "JFK", "_from_lon": -73.8, "_from_lat": 40.6, "_to_code": "DEL", "_to_lon": 77.1, "_to_lat": 28.6}}

    def answer(kind, layer, title, features):
        return {"status": "ok", "count": len(features), "title": title, "note": f"Found {len(features)}: {title}.", "caveat": "", "result_id": title, "kind": kind,
                "region": None, "layers": [{"id": layer, "name": layer, "features": features}]}

    def search(route):
        plan = {key: value for key, value in route.request.post_data_json.items() if key not in ("lat", "lon")}
        plans.append(plan)
        if plan.get("name") == "harbor view":
            return route.fulfill(json=answer("feature", "maryland-cameras", "Harbour View", [camera("Harbour View", -76.5)]))
        if plan.get("region") == "maryland":
            return route.fulfill(json=answer("feature", "maryland-cameras", "Cameras in Maryland", [camera("Harbour View", -76.5), camera("Bridge 6", -77.2), camera("Tunnel", -76.9)]))
        if plan.get("within"):
            return route.fulfill(json=answer("aircraft", "flights", "Flights by Air India", [plane("AIC102", 10.0), plane("AIC126", 20.0)]))
        if plan.get("to") == "india":
            return route.fulfill(json=answer("aircraft", "flights", "Flights from usa to india", [plane("AIC102", 10.0), plane("AIC126", 20.0), plane("UAL48", 30.0)]))
        return route.fulfill(json={"status": "none", "count": 0, "note": "I found no camera called “bridge 98” right now."})

    def hls(route):
        playback.append(urllib.parse.parse_qs(urllib.parse.urlsplit(route.request.url).query)["url"][0])
        route.fulfill(content_type="application/vnd.apple.mpegurl", body="#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n")

    page.route(find, search)
    page.route(relay, hls)
    page.route(quakes, lambda route: route.fulfill(json={"features": [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [79.0, 18.0]},
                                                                      "properties": {"title": "Test quake", "Magnitude": 5}}], "fetched_at": "2026-12-17T00:00:00Z"}))
    state = """() => Object.fromEntries(window.earth.layers.active().map((st) => [st.layer.id, (st.filter ? st.features.filter(st.filter) : st.features ?? []).map((f) => f.properties.title).sort()]))"""
    try:
        page.goto(base + "/?buildings=0&layers=earthquakes", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        card = page.locator(".info-panel")

        def show(expected, **args):
            done, = tell(page, ("use_capability", {"name": "show_on_map", "arguments": args, "go_there": True}))
            assert expected in json.dumps(done, ensure_ascii=False), done

        show("Found 3: Cameras in Maryland.", what="cameras", region="maryland")
        assert plans[-1] == {"what": "cameras", "region": "maryland"}
        assert page.evaluate(state) == {"maryland-cameras": ["Bridge 6", "Harbour View", "Tunnel"]}, "only the cameras asked for are on the globe"
        page.wait_for_function("Math.abs(window.earth.earth.center().lon + 76.85) < 1.5", timeout=15000)
        with page.expect_request(relay):
            show("Opening Harbour View, live from United States.", what="cameras", name="harbor view")
        card.get_by_role("heading", name="Harbour View", exact=True).wait_for()
        assert set(playback) == {source} and page.evaluate(state) == {"maryland-cameras": ["Harbour View"]}
        page.wait_for_function("Math.abs(window.earth.earth.center().lon + 76.5) < 0.2", timeout=15000)
        page.screenshot(path=str(OUT / "exact-camera.jpg"), type="jpeg", quality=85)
        show("no camera called", what="cameras", name="bridge 98")
        page.wait_for_function("window.earth.layers.state('earthquakes').status === 'ok'", timeout=10000)  # it is read again
        assert page.evaluate(state) == {"earthquakes": ["Test quake"]}, "with nothing found, the earlier layers are back"
        show("Found 3: Flights from usa to india.", what="flights", **{"from": "usa", "to": "india"})
        assert plans[-1] == {"what": "flights", "from": "usa", "to": "india"}
        assert page.evaluate(state) == {"flights": ["AIC102", "AIC126", "UAL48"]}
        page.wait_for_timeout(3500)
        page.screenshot(path=str(OUT / "exact-flights.jpg"), type="jpeg", quality=85)
        show("Found 2: Flights by Air India.", match="air india", refine=True)
        assert plans[-1] == {"match": "air india", "within": "Flights from usa to india"}
        assert page.evaluate(state) == {"flights": ["AIC102", "AIC126"]}
        page.get_by_role("button", name="Close results and show everything").click()
        page.wait_for_function("window.earth.layers.state('earthquakes').status === 'ok'", timeout=10000)
        assert page.evaluate(state) == {"earthquakes": ["Test quake"]}
    finally:
        for pattern in [find, relay, quakes]:
            page.unroute(pattern)
    return "a place's cameras, one camera, flights between two countries and a follow-up each show only their matches; closing brings the earlier layers back"


@check
def sidebar_has_every_control(base, page, ctx):
    # What is not a layer is in the new sidebar too: simulated traffic, moving wind, a receiver.
    page.goto(base + "/?buildings=0&c=48.8606,2.3376,16,0,40", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    sidebar = page.locator("aside.side-a")
    sidebar.get_by_role("button", name="Travel and transport", exact=True).click()
    sidebar.get_by_role("checkbox", name="Traffic simulation", exact=True).first.check()
    page.wait_for_function("window.earth.traffic.on && Object.values(window.earth.traffic.drawn).some(count => count > 0)", timeout=60000)
    traffic = sidebar.locator('[data-topic="tool-traffic"]')
    speed = traffic.get_by_label("Simulation speed")
    assert speed.is_hidden()
    traffic.get_by_role("button", name="Traffic simulation", exact=True).click()
    assert speed.is_visible()
    assert speed.bounding_box()["y"] > traffic.locator(".side-a-topic-main").bounding_box()["y"]
    speed.select_option("5")
    assert page.evaluate("window.earth.traffic.speedUp") == 5
    page.wait_for_timeout(1500)
    page.screenshot(path=str(OUT / "sidebar-traffic.jpg"), type="jpeg", quality=85)
    speed.evaluate("select => select.blur()")
    traffic.get_by_role("button", name="Traffic simulation", exact=True).click()
    assert speed.is_hidden() and page.evaluate("window.earth.traffic.on")
    sidebar.get_by_role("checkbox", name="Traffic simulation", exact=True).first.uncheck()
    assert not page.evaluate("window.earth.traffic.on")
    search = sidebar.get_by_label("Search layers and topics")
    for words, label in (("traffic sim", "Traffic simulation"), ("wind and radar", "Moving wind and radar loop"),
                         ("watchlists", "Near-Earth watchlists"), ("street view", "Google Street View"), ("receiver", "Your own aircraft receiver")):
        search.fill(words)
        row = sidebar.locator('[data-topic^="tool-"]').filter(has_text=label)
        row.locator(".side-a-topic-main").click()
        assert row.locator(".side-a-panel").inner_text().strip(), label
    return "traffic runs from its switch under Travel and transport; wind, watchlists, Street View and the receiver are listed and open"


@check
def far_side_stays_hidden(base, page, ctx):
    # Cameras and big line layers show through hills, but not through the planet. Each test layer has something on
    # both sides: Cesium skips a layer that is wholly behind the globe, which would hide the fault.
    pattern = "**/api/v1/layers/*/features*"
    def feed(route, request):
        layer = urllib.parse.urlsplit(request.url).path.split("/")[-2]
        features = []
        if layer == "delaware-cameras":
            features = [{"type": "Feature", "geometry": {"type": "Point", "coordinates": at},
                         "properties": {"title": f"Camera {at}"}} for at in ([-75.5, 38.6], [-75.5, 39], [115.9, -32])]
        elif layer == "rivers-and-lakes":
            features = [{"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[x + i * 0.05, y], [x + i * 0.05, y + 15]]},
                         "properties": {"title": f"River {x} {i}"}} for x, y in ((-100, 30), (120, -35)) for i in range(225)]
        route.fulfill(json={"type": "FeatureCollection", "features": features})
    page.route(pattern, feed)
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.evaluate("() => window.earth.layers.setLayers(['delaware-cameras', 'rivers-and-lakes'], true)")
        page.wait_for_function("""() => {
          const { layers } = window.earth;
          return layers.state('delaware-cameras')?.billboards?.length === 3 && layers.state('rivers-and-lakes')?.surface?.ready;
        }""", timeout=20000)
        seen = {}
        for name, lon, lat in (("near", -82, 38), ("far", 98, -38)):
            seen[name] = page.evaluate("""async ([lon, lat]) => {
              const { earth, layers, Cesium } = window.earth;
              const { scene, camera } = earth.viewer;
              camera.setView({ destination: Cesium.Cartesian3.fromDegrees(lon, lat, 1.2e7) });
              for (let i = 0; i < 20; i++) { scene.requestRender(); await new Promise(r => setTimeout(r, 60)); }
              const hit = (position, id) => {
                const at = Cesium.SceneTransforms.worldToWindowCoordinates(scene, position);
                return Boolean(at) && scene.drillPick(at, 30, 9, 9).some(o => o.id?.layerId === id);
              };
              const marks = layers.state('delaware-cameras').billboards;
              return { cameras: hit(marks.get(1).position, 'delaware-cameras'),
                       rivers: hit(Cesium.Cartesian3.fromDegrees(-94, 38), 'rivers-and-lakes') };
            }""", [lon, lat])
            page.screenshot(path=str(OUT / f"far-side-{name}.png"))
        assert seen["near"] == {"cameras": True, "rivers": True}, seen
        assert seen["far"] == {"cameras": False, "rivers": False}, seen
        return "cameras and rivers drawn on the near side, hidden from the far side"
    finally:
        page.unroute(pattern, feed)


@check
def sidebar_row_shortcuts(base, page, ctx):
    # A layer that needs a key opens the keys panel, one Smart layers turned on can be kept, old data says so,
    # and the view context is in the Tools menu.
    feed = "**/api/v1/layers/*/features*"
    page.route(feed, lambda route: route.fulfill(json={"type": "FeatureCollection", "features": []}))
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        locked = page.evaluate("window.earth.layers.catalog.find((l) => l.mode === 'reference' && /add [A-Z0-9_]+ to \\.env/.test(l.access ?? ''))?.name")
        if locked:
            find_layer(page, locked).get_by_role("button", name="needs key", exact=True).click()
            assert page.locator("#drawer .drawer-title").inner_text() == "API keys"
            page.locator('[data-tab="layers"]').click()
        page.get_by_label("Search layers and topics").fill("")
        page.evaluate("window.earth.smart.setEnabled(true)")
        page.wait_for_function("window.earth.smart.owned.length > 1", timeout=20000)
        keep = page.locator(".side-a-chip-auto")
        keep.first.wait_for()
        before = page.evaluate("window.earth.smart.owned.length")
        page.screenshot(path=str(OUT / "sidebar-auto-chips.jpg"), type="jpeg", quality=85)
        name = keep.first.get_attribute("aria-label").removeprefix("Keep ").removesuffix(" on")
        keep.first.click()
        page.wait_for_function(f"window.earth.smart.owned.length < {before}")
        page.evaluate("window.earth.smart.setEnabled(false)")
        assert page.evaluate("window.earth.layers.active().map((st) => st.layer.name)") == [name]
        page.evaluate("""() => { const st = window.earth.layers.active()[0]; Object.assign(st, { status: 'stale', count: 12, shown: null });
          window.earth.ui.sidebar.open(); }""")
        page.locator(".side-a-chip small", has_text="12 · old").wait_for()
        open_panel(page, "View context")
        page.locator(".viewport-context").wait_for()
    finally:
        page.evaluate("window.earth.smart.setEnabled(false)")
        page.unroute(feed)
    return f"needs key opens the keys panel ({'yes' if locked else 'no locked layer here'}), auto layers can be kept, old data is marked, view context opens"


@check
def sidebar_group_toggles(base, page, ctx):
    pattern = "**/api/v1/layers/*/features*"
    def feed(route, request):
        layer = urllib.parse.urlsplit(request.url).path.split("/")[-2]
        features = []
        if layer in {"satellites", "iss", "sat-stations"}:
            features.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [-97.3, 32.8]},
                             "properties": {"title": "Test ISS", "NORAD ID": 25544, "Altitude (km)": 420}})
        route.fulfill(json={"type": "FeatureCollection", "features": features})
    page.route(pattern, feed)
    rings_url = "**/api/v1/satellites/rings?*"
    page.route(rings_url, lambda route: route.fulfill(json={
        "rings": [{"alt_km": 420, "points": [-97, 32, 420000, -95, 33, 420000, -93, 32, 420000]}],
        "total": 1, "epoch": time.time(),
    }))
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        satellites = page.locator('[data-topic="satellites"]')
        master = satellites.get_by_role("checkbox", name="Show Satellites and space stations")
        master.check()
        choices = satellites.locator(".side-a-members input:enabled")
        assert choices.count() >= 10
        assert choices.count() == satellites.locator(".side-a-members input:enabled:checked").count()
        assert satellites.get_by_role("checkbox", name="Other working satellites", exact=True).is_checked()
        assert satellites.get_by_role("button", name="Turn all off", exact=True).is_visible()
        page.wait_for_function("""() => {
          const { layers } = window.earth;
          return ['satellites', 'iss', 'sat-stations'].every(id => layers.state(id)?.renderer?.billboards(layers.state(id))?.length === 1);
        }""")
        assert page.evaluate("""() => {
          const { layers } = window.earth;
          const shown = id => { const st = layers.state(id); return st.renderer.billboards(st).get(0).show; };
          return shown('iss') && !shown('sat-stations') && !shown('satellites');
        }""")
        satellites.get_by_role("checkbox", name="International Space Station", exact=True).uncheck()
        page.wait_for_function("""() => document.querySelector('[data-topic="satellites"] .side-a-topic-switch input').indeterminate""")
        assert page.evaluate("""() => {
          const { layers } = window.earth;
          const st = layers.state('sat-stations');
          return st.renderer.billboards(st).get(0).show;
        }""")
        page.screenshot(path=str(OUT / "satellite-group-dropdown.jpg"), type="jpeg", quality=85)
        satellites.get_by_role("button", name="Turn all on", exact=True).click()
        assert choices.count() == satellites.locator(".side-a-members input:enabled:checked").count()
        page.evaluate("window.earth.space.showClassRings('sat-stations')")
        assert page.evaluate("window.earth.space.classRings.shown === 1")
        off = satellites.get_by_role("button", name="Turn all off", exact=True)
        off.evaluate("""button => button.addEventListener("pointerdown", () => {
          window.earth.layers.refresh('sat-stations');
        }, { once: true })""")
        off.click(delay=320)
        assert satellites.locator(".side-a-members input:checked").count() == 0
        assert page.evaluate("""() => {
          const { layers, earth, space } = window.earth;
          const p = earth.scene.primitives;
          return layers.active().length === 0 && space.classRings === null &&
            Array.from({length:p.length}, (_, i) => p.get(i)).every(item => !item.buffer?.count);
        }""")
        assert not master.is_checked()
        cameras = page.locator('[data-topic="cameras"]')
        cameras.get_by_role("checkbox", name="Show Live cameras").check()
        camera_choices = cameras.locator(".side-a-members input:enabled")
        assert camera_choices.count() >= 20
        assert camera_choices.count() == cameras.locator(".side-a-members input:enabled:checked").count()
        cameras.get_by_role("checkbox", name="Singapore road cameras", exact=True).uncheck()
        cameras.get_by_role("button", name="Turn all off", exact=True).click()
        assert cameras.locator(".side-a-members input:checked").count() == 0
        aircraft = page.locator('[data-topic="aircraft"]')
        aircraft.get_by_role("checkbox", name="Show Aircraft").check()
        assert aircraft.locator(".side-a-members input:enabled:not(:checked)").count() == 0
        aircraft.get_by_role("button", name="Turn all off", exact=True).click()
        assert aircraft.locator(".side-a-members input:checked").count() == 0
        # The switch opens the list when turned on and closes it when turned off.
        assert aircraft.locator(".side-a-topic-menu").count() == 1
        aircraft.get_by_role("checkbox", name="Show Aircraft").check()
        aircraft.get_by_role("checkbox", name="Show Aircraft").uncheck()
        assert aircraft.locator(".side-a-topic-menu").count() == 0
        hazards = page.get_by_role("checkbox", name="All of Hazards", exact=True)
        hazards.check()
        section = page.locator('section[aria-label="Hazards"]')
        count = page.evaluate("window.earth.layers.active().length")
        assert count >= 20 and section.locator(".side-a-sub small").inner_text() == f"{count} of {count} on"
        page.evaluate("window.earth.layers.setLayer('earthquakes', false)")
        page.wait_for_function("""() => document.querySelector('section[aria-label="Hazards"] .side-a-sub input').indeterminate""")
        page.get_by_role("button", name="Turn all off", exact=True).first.click()
        page.wait_for_function("window.earth.layers.active().length === 0")
        page.wait_for_function("""() => !document.querySelector('section[aria-label="Hazards"] .side-a-sub input').checked""")
        assert not page.get_by_role("checkbox", name="All of Maps and imagery", exact=True).count()
    finally:
        page.unroute(pattern)
        page.unroute(rings_url)
    return "all available satellites, cameras and aircraft checked on enable, bulk off clears markers and orbit rings, a category switches as one"


@check
def measurement_averages_and_vehicle_counts(base, page, ctx):
    readings = {
        "weather": ("Temperature 2M (°C)", [0, 20, None]),
        "buoys": ("Significant wave height (m)", [2, 4, ""]),
        "rail": ("Speed (km/h)", [80, 140, 180]),
    }
    route_pattern = "**/api/v1/layers/{layer}/features*"
    for layer, (field, values) in readings.items():
        def fixture(route, _request, *, field=field, values=values):
            route.fulfill(json={"type": "FeatureCollection", "features": [
                {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-97.3, 32.8]},
                 "properties": {"title": f"Test observation {index}", field: value}}
                for index, value in enumerate(values)]})
        page.route(route_pattern.format(layer=layer), fixture)
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        fly_and_settle(page, -97.3, 32.8, 8e5, pitch=-1.57)
        for layer, style, mean in [("weather", "hexvalue", 10), ("buoys", "hexvalue", 3), ("rail", "hexcount", None)]:
            page.evaluate("""id => {
                const { layers } = window.earth;
                // Simulate an older saved count preference on a measurement layer.
                layers.setStyle(id, 'hexcount');
                layers.setLayer(id, true);
            }""", layer)
            page.wait_for_function("id => window.earth.layers.state(id)?.agg?.current?.length", arg=layer)
            # A ready primitive can precede the first pickable terrain frame.
            picked = page.wait_for_function("""() => {
                const { earth, Cesium } = window.earth;
                const pixel = Cesium.SceneTransforms.worldToWindowCoordinates(earth.scene, Cesium.Cartesian3.fromDegrees(-97.3, 32.8));
                return earth.scene.pick(pixel)?.id;
            }""", timeout=6000).json_value()
            assert picked and picked["layerId"] == layer and picked["mean"] == mean, picked
            assert picked["count"] == 3 and picked["samples"] == (2 if mean is not None else 3), picked
            assert page.evaluate("id => window.earth.layers.styleOf(id)", layer) == style
            if layer == "buoys":
                page.locator(".side-a-on .side-a-chip-main").filter(has_text="Buoy observations").click()
                assert page.locator(".side-a-card select").locator("option:checked").inner_text().startswith("Average wave height")
                page.evaluate("(picked) => window.earth.layers.zoomToCluster(picked)", picked)
                page.get_by_text("Average wave height 3 m from 2 readings.", exact=True).wait_for()
                page.wait_for_timeout(450)  # Let the card and toast animations finish before capture.
                page.screenshot(path=str(OUT / "average-buoy-readings.jpg"), type="jpeg", quality=85)
                page.evaluate("window.earth.earth.viewer.camera.cancelFlight()")
                fly_and_settle(page, -97.3, 32.8, 8e5, pitch=-1.57)
            page.evaluate("id => window.earth.layers.setLayer(id, false)", layer)
    finally:
        for layer in readings:
            page.unroute(route_pattern.format(layer=layer))
    return "weather and buoy cells exclude missing values and average readings, rail cells count vehicles"


def changed_pixels(page, before, after):
    """How many pixels clearly differ between two screenshots of the same part of the page."""
    return page.evaluate("""async (pngs) => {
        const [a, b] = await Promise.all(pngs.map(async (png) => {
            const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
            const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
            g.drawImage(image, 0, 0);
            return g.getImageData(0, 0, image.width, image.height).data; }));
        let changed = 0;
        for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 150) changed++;
        return changed; }""", [base64.b64encode(shot).decode() for shot in (before, after)])


@check
def bubbles_are_round_and_clusters_match(base, page, ctx):
    # Far out a bubble is hundreds of kilometres wide, and Cesium caps a billboard's width but not its height.
    feed = "**/api/v1/layers/global-volcanoes/features*"
    spots = [(-3 + (i % 20) * 0.3, 8 + (i // 20) * 0.3) for i in range(300)] + [(24, 10)]
    page.route(feed, lambda route: route.fulfill(json={"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": spot}, "properties": {"title": f"Test volcano {i}"}}
        for i, spot in enumerate(spots)]}))
    ratios = {}
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        for height in (1.2e7, 4e6, 9e5):
            fly_and_settle(page, 0, 10, height, pitch=-1.57)
            for style in ("cluster", "hexcount"):
                page.evaluate("""style => { const { layers } = window.earth;
                    layers.setStyle('global-volcanoes', style); layers.setLayer('global-volcanoes', true); }""", style)
                page.wait_for_function("style => { const a = window.earth.layers.state('global-volcanoes')?.agg; return a?.style === style && a.shown.length && !a.motion; }", arg=style)
                page.wait_for_timeout(500)
                wide, tall = page.evaluate("""() => {
                    const { earth, layers, Cesium } = window.earth, scene = earth.scene;
                    const big = layers.state('global-volcanoes').agg.shown[0].billboard;
                    const c = Cesium.SceneTransforms.worldToWindowCoordinates(scene, big.position);
                    const reach = (dx, dy) => { let n = 0;
                      while (n < 200 && scene.drillPick(new Cesium.Cartesian2(c.x + dx * n, c.y + dy * n)).some((hit) => hit.primitive === big)) n++;
                      return n; };
                    return [reach(1, 0) + reach(-1, 0), reach(0, 1) + reach(0, -1)]; }""")
                assert wide > 20 and 0.9 < wide / tall < 1.1, (style, height, wide, tall)
                ratios[f"{style}@{height:g}"] = round(wide / tall, 2)
                page.screenshot(path=str(OUT / f"bubbles-{style}-{height:.0f}.jpg"), type="jpeg", quality=85)
                if style == "cluster":
                    # Every cluster has its count, and the lone volcano keeps its own clickable icon.
                    state = page.evaluate("""() => { const { layers } = window.earth, a = layers.state('global-volcanoes').agg;
                        const lone = a.shown.filter((item) => item.icon && item.billboard.id.feature?.properties.title === 'Test volcano 300');
                        return { clusters: a.shown.filter((item) => !item.icon).length, labels: a.labels.length, lone: lone.length }; }""")
                    assert state["clusters"] and state["labels"] == state["clusters"], state
                    assert state["lone"] == 1 or height < 4e6, state
                    # The number is drawn on top of its disc: hiding the numbers must change the picture.
                    spot = page.evaluate("""() => { const { earth, layers, Cesium } = window.earth;
                        const c = Cesium.SceneTransforms.worldToWindowCoordinates(earth.scene, layers.state('global-volcanoes').agg.shown[0].billboard.position);
                        return { x: c.x - 9, y: c.y - 9, width: 18, height: 18 }; }""")
                    shown = page.screenshot(clip=spot)
                    page.evaluate("""() => { const { earth, layers } = window.earth;
                        for (const text of layers.state('global-volcanoes').agg.labels) text.show = false; earth.scene.requestRender(); }""")
                    page.wait_for_timeout(300)
                    changed = changed_pixels(page, shown, page.screenshot(clip=spot))  # numbers are black on light discs, white on dark
                    assert changed > 15, ("count not visible", height, changed)
        page.evaluate("window.earth.layers.setLayer('global-volcanoes', false)")
        assert page.evaluate("!window.earth.layers.state('global-volcanoes')?.agg")
    finally:
        page.unroute(feed)
    return f"width over height on screen: {ratios}"


@check
def bubbles_keep_their_size_when_the_globe_turns(base, page, ctx):
    # Turning the globe at one height must not regroup the bubbles, and no two numbers may cover each other,
    # not even those of two layers whose points share the same places.
    ids = ["global-volcanoes", "radio"]
    spots = [((i * 137.508) % 360 - 180, (i * 7.3) % 160 - 80) for i in range(1500)]
    spots += [(5 + (i % 40) * 0.6, 44 + (i // 40) * 0.6) for i in range(900)]
    answer = {"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": spot}, "properties": {"title": f"Test point {i}"}}
        for i, spot in enumerate(spots)]}
    feeds = [f"**/api/v1/layers/{layer}/features*" for layer in ids]
    for feed in feeds:
        page.route(feed, lambda route: route.fulfill(json=answer))
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        fly_and_settle(page, 10, 0, 3.18e7, pitch=-1.57)
        page.evaluate("""ids => { for (const id of ids) { window.earth.layers.setStyle(id, 'cluster'); window.earth.layers.setLayer(id, true); } }""", ids)
        page.wait_for_function("ids => ids.every((id) => { const a = window.earth.layers.state(id)?.agg; return a?.shown?.length && !a.motion; })", arg=ids)
        seen, numbers = {}, {}
        for lat in (0, 25, 50, 70, 89, -60):
            page.evaluate("""lat => { const { earth, Cesium } = window.earth;
                earth.viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(10, lat, 3.18e7), orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 } });
                earth.scene.requestRender(); }""", lat)
            page.wait_for_timeout(900)
            state = page.evaluate("""ids => {
                const { earth, layers, Cesium } = window.earth, { scene, viewer } = earth;
                const perMeter = scene.canvas.clientHeight / (2 * Math.tan(viewer.camera.frustum.fovy / 2));
                const aggs = ids.map((id) => layers.state(id).agg), boxes = [];
                for (const agg of aggs) for (const text of agg.labels) {
                    if (!text.show) continue;
                    const at = Cesium.SceneTransforms.worldToWindowCoordinates(scene, text.position);
                    const size = perMeter * text.scale / Cesium.Cartesian3.distance(viewer.camera.positionWC, text.position);
                    if (at) boxes.push([at.x, at.y, text.width * size / 2, text.height * size / 2 * 0.75]);
                }
                let covered = 0;
                for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
                    const [a, b] = [boxes[i], boxes[j]];
                    if (Math.abs(a[0] - b[0]) < a[2] + b[2] - 3 && Math.abs(a[1] - b[1]) < a[3] + b[3] - 3) covered++;
                }
                return { bubbles: aggs.map((a) => [a.level, a.shown.length, Math.round(Math.max(...a.shown.map((item) => item.end.diameter)))]), numbers: boxes.length, covered };
            }""", ids)
            seen[lat], numbers[lat] = state["bubbles"], state["numbers"]
            assert state["numbers"] > 5 and state["covered"] == 0, (lat, state)
            page.screenshot(path=str(OUT / f"bubbles-turned-{lat}.jpg"), type="jpeg", quality=85)
        assert all(value == seen[0] for value in seen.values()), seen
    finally:
        for feed in feeds:
            page.unroute(feed)
    return f"the same bubbles at every latitude; numbers shown: {numbers}"


@check
def far_layers_say_where_they_are(base, page, ctx):
    # A layer that can only be read near the ground marks its places by name; photos of one state show from
    # space inside an outline; a source that is down is named.
    marks = [{"name": "Lisbon, Portugal", "lat": 38.72, "lon": -9.14, "count": 15}, {"name": "Rabat, Morocco", "lat": 34.02, "lon": -6.84, "count": 1},
             {"name": "Tokyo, Japan", "lat": 35.69, "lon": 139.69, "count": 4}]
    picture = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
    page.route("**/api/v1/layers/wikipedia/overview", lambda route: route.fulfill(json={"area": None, "spots": marks, "own": True}))
    page.route("**/api/v1/layers/wikipedia/features*", lambda route: route.fulfill(json={"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-9.14, 38.72]}, "properties": {"title": "Test article"}}]}))
    page.route("**/gis.arkansas.gov/**", lambda route: route.fulfill(body=picture, content_type="image/png", headers={"access-control-allow-origin": "*"}))
    page.route("**/ogc.bgs.ac.uk/**", lambda route: route.fulfill(status=500, body="Site maintenance"))
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        fly_and_settle(page, -20, 36, 1.3e7, pitch=-1.57)
        page.evaluate("window.earth.layers.setLayer('wikipedia', true)")
        lisbon = page.locator(".globe-label.is-spot.is-on", has_text="Lisbon, Portugal · 15")
        lisbon.wait_for()
        assert page.locator(".globe-label.is-spot.is-on").count() == 2, "a place on the far side of the globe is named"
        page.screenshot(path=str(OUT / "whereabouts-marks.jpg"), type="jpeg", quality=85)
        box = lisbon.bounding_box()
        page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        page.wait_for_function("""() => { const { earth, layers } = window.earth, at = earth.center();
            return Math.abs(at.lat - 38.72) < 0.1 && Math.abs(at.lon + 9.14) < 0.1 && layers.state('wikipedia').count === 1; }""")
        assert page.locator(".globe-label.is-spot").count() == 0, "marks stay on after the layer has loaded"
        page.evaluate("window.earth.layers.setLayer('wikipedia', false); window.earth.earth.viewer.camera.cancelFlight()")

        fly_and_settle(page, -40, 40, 1.2e7, pitch=-1.57)
        page.evaluate("window.earth.layers.setLayers(['library-arkansas-photos', 'british-bedrock'], true)")
        page.locator(".globe-label.is-area.is-on", has_text="Arkansas, United States").wait_for()
        page.wait_for_function("window.earth.layers.state('library-arkansas-photos').watch.state === 'ok'")
        page.wait_for_function("window.earth.layers.state('british-bedrock').status === 'error'")
        page.screenshot(path=str(OUT / "whereabouts-area.jpg"), type="jpeg", quality=85)
        page.locator("aside.side-a").get_by_label("Search layers and topics").fill("arkansas")
        page.locator("aside.side-a").get_by_role("button", name="Show me").first.click()
        page.wait_for_function("""() => { const at = window.earth.earth.center();
            return Math.abs(at.lat - 34.75) < 1 && Math.abs(at.lon + 92.2) < 1; }""")
        page.wait_for_function("!window.earth.layers.away('library-arkansas-photos')")
    finally:
        for pattern in ("**/api/v1/layers/wikipedia/overview", "**/api/v1/layers/wikipedia/features*", "**/gis.arkansas.gov/**", "**/ogc.bgs.ac.uk/**"):
            page.unroute(pattern)
    return "far layers mark their places, a name or Show me flies there, state photos show from space, and a dead source is named"


@check
def far_clusters_split_and_become_the_layer(base, page, ctx):
    # A layer read only near the view is drawn from space as clusters of its real positions. They split on the way in,
    # and the layer's own things take their place without the number of things changing.
    here = [(47 + 0.05 * (i % 6), 9 + 0.05 * (i // 6)) for i in range(30)]
    far = [(40 + i, -100 + i) for i in range(10)]
    flat = [round(value * 10000) for place in here + far for value in place]
    page.route("**/api/v1/layers/gliders/positions", lambda route: route.fulfill(json={
        "scale": 10000, "fresh": 600, "km": 250, "box": None, "visible": 0, "at": flat}))
    page.route("**/api/v1/layers/gliders/features*", lambda route: route.fulfill(json={"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]}, "properties": {"title": f"Glider {i}", "Track (°)": 90}}
        for i, (lat, lon) in enumerate(here)]}))
    state = """() => { const st = window.earth.layers.state('gliders'), agg = st.far?.agg;
        return { status: st.status, loaded: st.features?.length ?? 0, things: agg?.points.length, drawn: agg?.shown.length, icons: agg?.icons.length }; }"""
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        fly_and_settle(page, 9, 47, 6e6, pitch=-1.57)
        page.evaluate("window.earth.layers.setLayer('gliders', true)")
        page.wait_for_function("window.earth.layers.state('gliders').far?.agg?.shown.length > 0")
        above = page.evaluate(state)
        assert above["status"] == "zoom" and above["things"] == 40 and above["loaded"] == 0, above
        assert page.locator(".globe-label.is-spot").count() == 0, "place signs are drawn beside the clusters"
        page.screenshot(path=str(OUT / "far-clusters.jpg"), type="jpeg", quality=85)
        page.evaluate("""() => { const { layers } = window.earth, item = layers.state('gliders').far.agg.shown[0];
            layers.zoomToCluster(item.billboard.id); }""")
        page.wait_for_function("window.earth.layers.state('gliders').features?.length === 30", timeout=20000)
        page.wait_for_function("window.earth.layers.state('gliders').far.agg.icons.length > 1")
        near = page.evaluate(state)
        assert near["status"] == "ok" and near["things"] == 40 and near["drawn"] > 1, near
        page.screenshot(path=str(OUT / "far-clusters-near.jpg"), type="jpeg", quality=85)
        fly_and_settle(page, 9, 47, 6e6, pitch=-1.57)
        page.wait_for_function("window.earth.layers.state('gliders').status === 'zoom'")
        assert page.evaluate(state)["things"] == 40
        page.evaluate("window.earth.layers.setLayer('gliders', false)")
        assert page.evaluate("window.earth.layers.state('gliders').far") is None
    finally:
        page.unroute("**/api/v1/layers/gliders/positions")
        page.unroute("**/api/v1/layers/gliders/features*")
    return f"{above['drawn']} clusters from space, {near['drawn']} marks near the ground, 40 things throughout"


@check
def a_click_flies_there_and_lights_up_the_ground(base, page, ctx):
    # A click on a dot goes to it and shows its true outline; a click on a heat map finds the thing under the pointer.
    ring = [[9.9, 46.95], [10.1, 46.95], [10.1, 47.05], [9.9, 47.05], [9.9, 46.95]]
    feature = lambda lon, lat, title: {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]}, "properties": {"title": title}}  # noqa: E731
    feeds = {"**/api/v1/layers/airports/features*": [feature(10, 47, "Test Airport")], "**/api/v1/layers/earthquakes/features*": [feature(10, 47, "Test quake")]}
    for path, features in feeds.items():
        page.route(path, lambda route, features=features: route.fulfill(json={"type": "FeatureCollection", "fetched_at": "2026-12-29T12:00:00Z", "features": features}))
    page.route("**/api/v1/outline*", lambda route: route.fulfill(json={"geometry": {"type": "Polygon", "coordinates": [ring]}, "name": "Test Airport",
        "kind": "airport", "source": "OpenStreetMap", "url": "https://www.openstreetmap.org/", "view": [9.9, 46.95, 10.1, 47.05]}))
    height = "() => window.earth.earth.viewer.camera.positionCartographic.height"
    marks = "() => window.earth.earth.scene.groundPrimitives.length"
    try:
        page.goto(base + "/?buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        before = page.evaluate(marks)
        box = page.locator("canvas").first.bounding_box()
        middle = (box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        for layer, style in (("airports", None), ("earthquakes", "heat")):
            fly_and_settle(page, 10, 47, 900000, pitch=-1.5708)
            page.evaluate("([id, style]) => { const { layers } = window.earth; layers.setLayer(id, true); if (style) layers.setStyle(id, style); }", [layer, style])
            page.wait_for_function("(id) => window.earth.layers.state(id).features?.length === 1", arg=layer, timeout=30000)
            page.wait_for_timeout(1000)
            page.mouse.click(*middle)
            page.locator(".info-panel h2").wait_for(timeout=10000)
            page.wait_for_function(f"(given) => ({marks})() > given", arg=before, timeout=10000)
            page.wait_for_function(f"() => ({height})() < 450000", timeout=20000)
            page.wait_for_timeout(1500)
            page.screenshot(path=str(OUT / f"click-{layer}.png"))
            page.locator(".info-panel").get_by_role("button", name="Close", exact=True).click()
            page.wait_for_function(f"(given) => ({marks})() === given", arg=before, timeout=5000)
            page.evaluate("(id) => window.earth.layers.setLayer(id, false)", layer)
    finally:
        for path in [*feeds, "**/api/v1/outline*"]:
            page.unroute(path)
    return "an airport and a thing on a heat map are flown to and lit up, and go dark with their card"


@check
def zooming_takes_hold_of_a_satellite(base, page, ctx):
    # The wheel on a selected satellite brings the camera down to it and keeps it in the middle; zooming far out lets go.
    layer = "**/api/v1/layers/sat-stations/features*"
    page.route(layer, lambda route: route.fulfill(json={"type": "FeatureCollection", "fetched_at": "2026-12-29T12:00:00Z", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [10, 20]}, "properties": {"title": "ISS (ZARYA)", "NORAD ID": 25544,
            "Altitude (km)": 420, "_time": time.time(), "_next_seconds": 60, "_next_lon": 13, "_next_lat": 22, "_next_alt_km": 420}}]}))
    look = """() => { const { earth, space, layers, Cesium: C } = window.earth, camera = earth.viewer.camera;
        const at = space.positionOf(layers.features('sat-stations')[0]);
        const way = C.Cartesian3.subtract(at, camera.positionWC, new C.Cartesian3());
        return { distance: C.Cartesian3.magnitude(way), off: C.Math.toDegrees(C.Cartesian3.angleBetween(way, camera.directionWC)), held: !!space.riding }; }"""
    try:
        page.goto(base + "/?buildings=0&layers=sat-stations", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.wait_for_function("window.earth.layers.features('sat-stations').length === 1", timeout=30000)
        fly_and_settle(page, 10, 16, 9e6, pitch=-1.5708)
        page.evaluate("""() => { const { layers, select } = window.earth, st = layers.state('sat-stations');
          select({ layer: st.layer, feature: st.features[0], kind: 'satellite', key: '25544' }); }""")
        page.mouse.move(720, 450)
        assert page.evaluate(look)["held"] is False
        for _ in range(60):
            page.mouse.wheel(0, -500)
            page.wait_for_timeout(120)
            if page.evaluate(look)["distance"] < 20000:
                break
        page.wait_for_timeout(1500)
        near = page.evaluate(look)
        assert near["held"] and near["distance"] < 60000 and near["off"] < 1, near
        page.screenshot(path=str(OUT / "satellite-zoom-in.png"))
        for _ in range(80):
            page.mouse.wheel(0, 500)
            page.wait_for_timeout(120)
            if not page.evaluate(look)["held"]:
                break
        far = page.evaluate(look)
        assert not far["held"] and far["distance"] > 5e6, far
        page.screenshot(path=str(OUT / "satellite-zoom-out.png"))
    finally:
        page.unroute(layer)
    return f"held from {near['distance'] / 1000:.0f} km, {near['off']:.2f} degrees off the middle; let go at {far['distance'] / 1000:.0f} km"


@check
def docked_ships_are_found_on_their_station(base, page, ctx):
    # Ships docked at a station hide behind it; its card opens each of them, and theirs leads back.
    layer = "**/api/v1/layers/sat-stations/features*"
    def craft(norad, title, **more):
        return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [10, 20]}, "properties": {"title": title, "NORAD ID": norad,
                "Altitude (km)": 420, "_time": time.time(), "_next_seconds": 60, "_next_lon": 13, "_next_lat": 22, "_next_alt_km": 420, **more}}
    page.route(layer, lambda route: route.fulfill(json={"type": "FeatureCollection", "fetched_at": "2026-12-30T12:00:00Z", "features": [
        craft(25544, "ISS (ZARYA)", _docked=[{"norad": 100057, "title": "SOYUZ-MS 29"}], **{"Docked here": "SOYUZ-MS 29"}),
        craft(100057, "SOYUZ-MS 29", _docked_at=25544, **{"Docked at": "International Space Station"})]}))
    try:
        page.goto(base + "/?buildings=0&layers=sat-stations", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.wait_for_function("window.earth.layers.features('sat-stations').length === 2", timeout=30000)
        fly_and_settle(page, 10, 16, 9e6, pitch=-1.5708)
        page.evaluate("""() => { const { layers, select } = window.earth, st = layers.state('sat-stations');
          select({ layer: st.layer, feature: st.features[0], kind: 'satellite', key: '25544' }); }""")
        page.get_by_role("button", name="SOYUZ-MS 29").click()
        page.get_by_role("button", name="Go to the station").wait_for(timeout=15000)
        page.screenshot(path=str(OUT / "docked-ship.png"))
        page.get_by_role("button", name="Go to the station").click()
        page.get_by_role("button", name="SOYUZ-MS 29").wait_for(timeout=15000)
    finally:
        page.unroute(layer)
    return "station to ship and back"


@check
def buoys_stand_in_the_harbour(base, page, ctx):
    # Each buoy is a model of its own shape and colour from close by.
    layer = "**/api/v1/layers/navigation-marks/features*"
    looks = [("red", "can"), ("green", "conical"), ("red", "conical"), ("green", "pillar"), ("yellow", "spherical")]
    page.route(layer, lambda route: route.fulfill(json={"type": "FeatureCollection", "fetched_at": "2026-12-30T12:00:00Z", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-74.05 + i * 0.0003, 40.6]}, "properties": {"title": f"{colour} {shape}",
            "_mark": {"family": "special_purpose" if colour == "yellow" else "lateral", "side": "starboard", "shape": shape, "colour": colour, "beacon": False, "top": False}}}
        for i, (colour, shape) in enumerate(looks)]}))
    try:
        page.goto(base + "/?buildings=0&layers=navigation-marks", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        fly_and_settle(page, -74.0494, 40.5985, 120, pitch=-0.6)
        page.wait_for_function("window.earth.layers.features('navigation-marks').length === 5", timeout=30000)
        page.wait_for_function("window.earth.sites.count === 5 && window.earth.sites.slots.every((slot) => slot.model.ready)", timeout=60000)
        page.screenshot(path=str(OUT / "harbour-buoys.png"))
        drawn = page.evaluate("window.earth.sites.slots.map((slot) => slot.kind).sort()")
        assert drawn == ["green-cone", "lateral-starboard", "red-can", "red-cone", "yellow-sphere"], drawn
    finally:
        page.unroute(layer)
    return ", ".join(drawn)


# The checks that run on every push (.github/workflows/ci.yml): the ones that lean on this server and its own data, not on
# somebody else's service answering, and that pass every time on a computer without a graphics card. Twenty-five heavy 3D checks ran out
# of time there, or came close, for no fault of the app: they run in the weekly full run with all the rest, which only reports.
CORE = """
places_api page_loads camera_ring_and_outline
shared_annotation_board map_library library_formats added_transit_providers view_context analysis_workflows
google_street_view_setup share_current_view aircraft_card_cockpit place_names_and_marks
bridge_and_orbital_views king_county_cameras map_feature_brackets transit_vehicle_trail building_street_address fleet_models
the_mark_goes_along_with_what_it_marks refresh_data_blocks_the_page_until_it_is_over data_credits_name_every_source smart_layers geo_import landmark_roofs
procedural_city_detail every_control_is_named satellite_swath iss_telemetry languages military_context sea_marks_and_pistes
browser_sdr matching_glass_toolbars street_view imagery_compare traffic_vehicle_models
spain_dgt_cameras ais_replay seafloor_3d google_3d_tiles_budget vehicle_models device_budget interface_language keys_panel
annotation_shapes share_link_restores_search cockpit_map_and_briefing glass_address_search
addresses_land_in_the_middle_of_the_screen glass_workspace corner_mark_curls_while_loading glass_point_labels
new_sidebar_and_styles sidebar_layer_settings_expand_in_place sidebar_lists_every_layer
a_connected_apps_actions_leave_the_view what_an_app_adds_comes_off_again an_app_draws_with_its_own_code
one_event_is_drawn_in_layers_and_opens_cards search_finds_places_and_works_one_switch the_prompt_works_without_mcp_tools
the_chat_reaches_the_connected_app a_connected_app_controls_one_map a_job_goes_from_the_words_to_a_checked_answer
a_full_layer_comes_back_and_interruptions_are_told wrong_requests_are_refused_in_words satellites_mean_every_satellite
every_visit_starts_with_nothing_on show_on_map_shows_only_what_was_asked sidebar_has_every_control far_side_stays_hidden
sidebar_row_shortcuts sidebar_group_toggles bubbles_keep_their_size_when_the_globe_turns far_layers_say_where_they_are
far_clusters_split_and_become_the_layer
""".split()

# Of those, the ones that also read somebody else's live service. It can be down, or answer with less, for no fault of the app:
# a failure here is told as a warning and does not fail the push. What the app makes of an answer is tested in tests/, offline.
LIVE = """
camera_ring_and_outline library_formats view_context share_current_view aircraft_card_cockpit king_county_cameras map_feature_brackets
spain_dgt_cameras seafloor_3d cockpit_map_and_briefing satellites_mean_every_satellite
""".split()


def chosen(options):
    """The checks asked for. A name that fits nothing stops the run: a renamed check would otherwise be left out in silence."""
    names = [fn.__name__ for fn in CHECKS]
    unknown = [word for word in options.only or [] if not any(word in name for name in names)]
    unknown += [name for name in [*CORE, *LIVE, *options.skip] if name not in names]
    if unknown:
        sys.exit(f"No check is called {', '.join(unknown)}. Look for its new name in scripts/smoke.py.")
    checks = [fn for fn in CHECKS if fn.__name__ not in options.skip
              and (not options.only or any(word in fn.__name__ for word in options.only))
              and (not options.core or fn.__name__ in CORE)]
    part, parts = (int(number) for number in options.shard.split("/"))
    if not 1 <= part <= parts:
        sys.exit("--shard is written like 2/4: the second of four parts")
    return checks[part - 1::parts]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:4173")  # the dev server binds 127.0.0.1; "localhost" may resolve to ::1, another app
    parser.add_argument("--only", nargs="*", help="substrings of check names to run")
    parser.add_argument("--skip", nargs="*", default=[], help="exact check names to leave out")
    parser.add_argument("--core", action="store_true", help="only the checks that run on every push")
    parser.add_argument("--shard", default="1/1", help="one part of the checks, such as 2/4, to run the parts side by side")
    parser.add_argument("--retry", type=int, default=0, help="how often a failed check is tried again; one that then passes is marked")
    parser.add_argument("--keyless", action="store_true", help="show the map as without a Cesium key, whatever this computer's .env holds")
    parser.add_argument("--report-only", action="store_true", help="exit zero even when checks fail; the summary says which")
    options = parser.parse_args()
    checks = chosen(options)
    results = []
    OUT.mkdir(exist_ok=True)
    ctx = {}
    stretch_timeouts(TIMEOUT_SCALE)
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, executable_path=chromium(), args=ARGS)
        errors = []

        def fresh():
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.on("pageerror", lambda error: errors.append(str(error)))
            if options.keyless:
                Keyless(page).__enter__()
            return page
        page = fresh()
        for fn, tries in ((fn, tries) for fn in checks for tries in range(options.retry + 1)):
            name = fn.__name__
            if tries and results and results[-1][:2] == (name, True):
                continue  # it passed already
            started = time.monotonic()
            try:
                note = f"{fn(options.base, page, ctx)}{f' (passed on try {tries + 1})' if tries else ''}"
                print(f"PASS  {name}: {note}", flush=True)
                results.append((name, True, note, time.monotonic() - started))
            except Exception as error:  # noqa: BLE001 - report every failure and carry on
                last = tries == options.retry
                said = str(error)[:300] or "not so: " + " ".join((traceback.extract_tb(error.__traceback__)[-1].line or "").split())[:300]
                drawing = False
                with contextlib.suppress(Exception):  # what the page showed when it failed
                    page.screenshot(path=str(OUT / f"failed-{name}.jpg"), type="jpeg", quality=60, timeout=20000)
                    drawing = True
                slow = last and SOFTWARE_GL and isinstance(error, PlaywrightTimeout) and not drawing
                print(f"{'SLOW' if slow else 'LIVE' if last and name in LIVE else 'FAIL' if last else 'AGAIN'}  {name}: {said}", flush=True)
                if last:
                    results.append((name, None if slow else "live" if name in LIVE else False, said, time.monotonic() - started))
                # A check that stopped halfway leaves a resized window, reduced motion or faked answers behind, and
                # the checks after it would fail for that. They start again on a page like the first one.
                page.close()
                page = fresh()
                page.goto(options.base, wait_until="domcontentloaded")
                page.wait_for_function("() => window.earth?.control && window.earth.layers.states.length > 0", timeout=60000)
        if errors:
            print(f"FAIL  page errors: {errors[:3]}")
            results.append(("page errors", False, "; ".join(errors[:3])[:300], 0.0))
        browser.close()
    report(results, "warning" if options.report_only else "error")
    sys.exit(1 if broken(results) and not options.report_only else 0)


def broken(results):
    """Whether the run fails: something went wrong, or so much was too slow that it cannot be the computer."""
    return any(ok is False for _, ok, _, _ in results) or sum(ok is None for _, ok, _, _ in results) > SLOW_AT_MOST


def report(results, level):
    """On GitHub Actions: an annotation per failure and a results table in the job summary."""
    if os.environ.get("GITHUB_ACTIONS") != "true":
        return
    one_line = lambda text: " ".join(text.split()).replace("|", "\\|")
    for name, ok, note, _ in results:
        if ok is None:
            print(f"::warning title=Smoke check {name}: this computer drew too slowly to tell::{one_line(note)}")
        elif ok == "live":
            print(f"::warning title=Smoke check {name} failed, and it reads a live service::{one_line(note)}")
        elif not ok:
            print(f"::{level} title=Smoke check {name} failed::{one_line(note)}")
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        passed = sum(ok is True for _, ok, _, _ in results)
        lines = [f"### Smoke checks: {passed} of {len(results)} passed", "", "| | Check | Result | Seconds |", "|---|---|---|---|"]
        lines += [f"| {'✅' if ok is True else '🐢' if ok is None else '🌐' if ok == 'live' else '❌'} | {name} | {one_line(note)[:160]} | {seconds:.0f} |" for name, ok, note, seconds in results]
        with open(summary, "a", encoding="utf-8") as out:
            out.write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
