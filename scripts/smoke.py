"""End-to-end checks against a running server (default http://localhost:4173).

    uv run --with playwright==1.58.0 python scripts/smoke.py [--base URL] [--only NAME ...]

Runs headless Chromium with GPU flags, drives the globe through `window.earth`, prints one line per check
and exits non-zero if any fails. Screenshots go to scripts/out/. Add a check for every feature you build.
Most assistant checks give the page a fixed plan, so they need no model. `agent_understands_misspellings` asks the local
model itself and is skipped when that is not ready. No check sends anything to a cloud model.
"""

import argparse
import base64
import glob
import json
import time
import os
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

OUT = Path(__file__).parent / "out"
# macOS draws WebGL on the GPU through Metal; a Linux CI runner has no GPU, so SwiftShader renders in software
# (SMOKE_GPU=software tries that on a Mac).
SOFTWARE_GL = not (sys.platform == "darwin" and os.environ.get("SMOKE_GPU") != "software")
ARGS = (["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"]
        if not SOFTWARE_GL else ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])


# Software rendering starts the globe several times slower: every wait stretches by this factor there
# (SMOKE_TIMEOUT_SCALE overrides), so the same checks pass on a CI runner without loosening them on a Mac.
TIMEOUT_SCALE = float(os.environ.get("SMOKE_TIMEOUT_SCALE") or (3 if SOFTWARE_GL else 1))


def stretch_timeouts(scale):
    """Multiply the timeout of every Playwright wait and navigation by `scale`."""
    if scale == 1:
        return
    from playwright.sync_api import Locator, Page

    def scaled(method, default):
        def wrapper(*args, **kwargs):
            kwargs["timeout"] = (kwargs.get("timeout") or default) * scale
            return method(*args, **kwargs)
        return wrapper

    for cls, name in ((Page, "goto"), (Page, "reload"), (Page, "wait_for_function"), (Page, "wait_for_selector"),
                      (Page, "wait_for_load_state"), (Page, "wait_for_url"), (Locator, "wait_for")):
        setattr(cls, name, scaled(getattr(cls, name), 30000))


def chromium():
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
        page.goto(base + "/?welcome=0&buildings=0&c=32.7,-97.2,450,0,0", wait_until="domcontentloaded")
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
        page.goto(base + "/?welcome=0&buildings=0&c=51.4776,-0.4592,4,0,0", wait_until="domcontentloaded")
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
        page.goto(base + "/?welcome=0&buildings=0&c=30.24,-97.70,60,0,0", wait_until="domcontentloaded")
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
        page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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
        page.goto(base + "/?welcome=0&buildings=0&c=50.846,4.357,40,0,0", wait_until="domcontentloaded")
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
            "tallinn-cameras", "transit", "library-health"} <= names, names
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
    page.wait_for_function("() => window.earth?.assistant", timeout=90000)
    page.locator("#search-input").fill("Apple Park")
    # A fast click, before the places arrive, must not land on Ask.
    page.locator("#search-results button").filter(has_text="Apple Park").first.click(timeout=10000)
    page.wait_for_function("""() => { const c = window.earth.earth.center();
      return Math.abs(c.lat - 37.3348) < .06 && Math.abs(c.lon + 122.009) < .06; }""", timeout=20000)
    page.evaluate("""() => window.earth.assistant.actions.fly_to_place({place: 'Charminar', view: 'street'})""")
    page.wait_for_function("""() => { const c = window.earth.earth.center();
      return Math.abs(c.lat - 17.3616) < .02 && Math.abs(c.lon - 78.4747) < .02; }""", timeout=15000)
    return "16 place and grid lookups, proximity ranking, search and assistant navigation"


@check
def sky_api(base, page, ctx):
    status, data = api(base, "/api/v1/sky")
    assert status == 200 and len(data["bodies"]) == 9, data
    return "9 bodies"


@check
def page_loads(base, page, ctx):
    page.goto(base + "/")
    page.wait_for_function("() => window.earth?.assistant && window.earth?.sky", timeout=90000)
    page.wait_for_timeout(6000)  # the intro flight
    page.screenshot(path=str(OUT / "home.jpg"), type="jpeg", quality=60)
    # The Sun, Moon and planets start off and fetch nothing; asking for one loads them and turns them on.
    assert page.evaluate("() => !window.earth.sky.on && !window.earth.sky.data && !window.earth.earth.scene.moon.show")
    said = page.evaluate("() => window.earth.assistant.actions.show_sky_body({ body: 'mars' })")
    assert said.startswith("Mars is ") and page.evaluate("() => window.earth.sky.on && window.earth.earth.scene.moon.show"), said
    page.evaluate("() => { window.earth.info.close(); window.earth.sky.set(false); }")
    return "globe and assistant ready; planets off until asked for"


@check
def day_night_shading_is_off_until_asked_for(base, page, ctx):
    state = "() => { const { earth } = window.earth; return [earth.lighting, earth.nightClose, earth.globe.enableLighting, earth.globe.dynamicAtmosphereLighting]; }"
    page.goto(base + "/?welcome=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("() => window.earth?.assistant")
    # Street maps are never shaded; the satellite view from orbit is where day and night show.
    page.evaluate("() => window.earth.ui.setBasemap('esri', false)")
    page.wait_for_function("() => !window.earth.earth.streetView && window.earth.earth.globe.tilesLoaded", timeout=45000)
    assert page.evaluate(state) == [False, False, False, False], page.evaluate(state)
    page.screenshot(path=str(OUT / "shading-off.jpg"), type="jpeg", quality=80)
    # Each way of asking for night turns the shading on, since none of them shows without it.
    for asked in ("{ sunlight: true }", "{ night_close: true }", "{ hour_offset: 6 }"):
        page.evaluate(f"() => window.earth.assistant.actions.set_lighting({asked})")
        assert page.evaluate(state)[2:] == [True, True], asked
        if asked == "{ hour_offset: 6 }":
            page.wait_for_timeout(800)
            page.screenshot(path=str(OUT / "shading-on.jpg"), type="jpeg", quality=80)
        page.evaluate("() => window.earth.assistant.actions.set_lighting({ sunlight: false, night_close: false })")
        assert page.evaluate(state) == [False, False, False, False], asked
    page.evaluate("() => window.earth.assistant.actions.set_lighting({ sunlight: false, hour_offset: 0 })")
    # The switch is remembered for the next visit.
    page.evaluate("() => localStorage.setItem('panopta.earth.prefs', JSON.stringify({ ...JSON.parse(localStorage.getItem('panopta.earth.prefs') ?? '{}'), lighting: true }))")
    try:
        page.reload(wait_until="domcontentloaded")
        page.wait_for_function("() => window.earth?.assistant")
        assert page.evaluate("() => window.earth.earth.lighting")
    finally:
        page.evaluate("() => { const p = JSON.parse(localStorage.getItem('panopta.earth.prefs') ?? '{}'); delete p.lighting; localStorage.setItem('panopta.earth.prefs', JSON.stringify(p)); window.earth.earth.setLighting(false); window.earth.ui.setBasemap('osm', false); }")
    return "the globe opens evenly lit; the switch, close-up night and moving the sun each turn the shading on, and the choice is remembered"


@check
def moon_matches_cesium(base, page, ctx):
    page.evaluate("() => window.earth.sky.ready()")
    angle = page.evaluate("""() => { const E = window.earth, C = E.Cesium, t = E.earth.viewer.clock.currentTime;
      const m = C.Transforms.computeIcrfToFixedMatrix(t) ?? C.Transforms.computeTemeToPseudoFixedMatrix(t);
      const theirs = C.Matrix3.multiplyByVector(m, C.Simon1994PlanetaryPositions.computeMoonPositionInEarthInertialFrame(t), new C.Cartesian3());
      return C.Cartesian3.angleBetween(E.sky.positionOf('moon'), theirs) * 180 / Math.PI; }""")
    assert angle < 0.3, angle
    return f"Moon within {angle:.3f}° of Cesium's model"


def ready_ai(page):
    """Whether the AI chosen in the page can answer now. The local model gets time to load; without one, Ask is basic search."""
    try:
        page.wait_for_function("() => /^Ready/.test(document.querySelector('.ask-provider span')?.textContent ?? '')", timeout=60000)
        return True
    except Exception:  # noqa: BLE001 - no local model on this machine
        return False


def ask(page, text, wait=6000):
    page.evaluate("(q) => window.earth.assistant.ask(q)", text)
    page.wait_for_function("() => !document.querySelector('.is-busy')", timeout=60000)
    page.wait_for_timeout(wait)
    return page.evaluate("() => document.querySelector('.ask-reply')?.textContent ?? ''")


def script_ai(page, replies, bodies=None):
    """Answer as the AI would, from a script: {request: [(tool, arguments), ..., "the answer"]}. Each call is one turn, and
    the page carries it out with the assistant's real tools. "$1" stands for the id of the first result or drawing made in
    the same request. Without an answer, what the last tool said is the answer. Returns the route pattern, to unroute."""
    pattern = "**/api/v1/assistant/turn"

    def answer(route):
        body = route.request.post_data_json
        messages = body["messages"]
        if len(messages) == 1 and "Did they ask for their view of the globe to move" in messages[0]["text"]:
            # The scripts move the view only where the request in them asks for it.
            return route.fulfill(json={"text": "Yes.", "thought": "", "calls": [], "opaque": None, "provider": "Scripted test", "usage": {"input_tokens": 0, "output_tokens": 0, "cost_usd": 0}})
        asked = max(at for at, one in enumerate(messages) if one["role"] == "user" and "[The map now" in one["text"])
        text = messages[asked]["text"]
        request = text.split("[What the person says now]\n")[1] if "[What the person says now]\n" in text else text.split("\n\n[The map now")[0]
        if bodies is not None:
            bodies.append({**body, "request": request})
        told = [one["result"] for one in messages[asked:] if one["role"] == "tool"]
        script = replies.get(request, ["Not in the script."])
        reply = {"text": "", "thought": "", "calls": [], "opaque": None, "provider": "Scripted test", "usage": {"input_tokens": 0, "output_tokens": 0, "cost_usd": 0}}
        if messages[-1]["role"] == "user" and messages[-1]["text"].startswith("[A check"):
            reply["text"] = "DONE"
        elif len(told) < len(script) and not isinstance(script[len(told)], str):
            tool, arguments = script[len(told)]
            made = [one.get("result") or one.get("drawing") for one in told if one.get("result") or one.get("drawing")]
            filled = re.sub(r"\$(\d)", lambda found: made[int(found[1]) - 1], json.dumps(arguments))
            reply["calls"] = [{"id": f"c{len(told)}", "given_id": False, "name": tool, "arguments": json.loads(filled)}]
        elif script and isinstance(script[-1], str):
            reply["text"] = script[-1]
        else:
            reply["text"] = str(told[-1].get("failed") or told[-1].get("done") or told[-1].get("note") or "Done.")
        route.fulfill(json=reply)
    page.route(pattern, answer)
    return pattern


def tell(page, *calls, scripted={}):  # noqa: B006 - one growing script for the page's life, on purpose
    """Have a scripted AI make these tool calls through Ask. Returns what each one came back with; one that could not do
    its work has "failed"."""
    text = f"request {len(scripted) + 1}"
    scripted[text] = [*calls, "That is done."]
    pattern = script_ai(page, scripted)
    try:
        page.evaluate("(text) => window.earth.assistant.ask(text)", text)
        return page.evaluate("() => window.earth.assistant.lastRun.rounds.flatMap((round) => round.calls.map((call) => call.result))")
    finally:
        page.unroute(pattern)


STILL = """() => { const c = window.earth.earth.viewer.camera.positionWC, now = [c.x, c.y, c.z].map(Math.round).join(), t = performance.now();
  if (window.stillAt !== now) { window.stillAt = now; window.stillSince = t; return false; } return t - window.stillSince > 500; }"""


def still(page):
    """Wait until the camera has stopped."""
    page.wait_for_function(STILL, timeout=20000, polling=100)


PROVIDERS = "**/api/v1/assistant/providers*"
CLOUD_TEST = {"local": {"state": "disabled"}, "cloud": {"openai": "test"}, "preferred_cloud": "openai", "cloud_state": {"openai": {"state": "ready"}}}
NO_AI = {"local": {"state": "disabled"}, "cloud": {}, "preferred_cloud": None, "cloud_state": {}}


def assistant_place(text, lat, lon, km, flies):
    # "Show me X" marks X and leaves the camera where it is; "take me to X" flies there (and marks it too).
    def run(base, page, ctx):
        if not ctx["assistant"]:
            return "SKIP (no assistant key)"
        page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        if not ready_ai(page):
            return "SKIP (the local AI is not ready)"
        said = ask(page, text)
        pin = page.evaluate("""() => { const { canvas, placemarks } = window.earth.assistant, drawn = canvas.list().at(-1);
          const mark = drawn ? canvas.get(drawn.id).markers[0] : placemarks.last();
          if (mark) return [mark.lat, mark.lon];
          // Shown as the thing itself, as DFW in the airports layer, is as good as a mark. Then it is the only one there.
          const { layers } = window.earth, there = layers.active().flatMap((st) => layers.held(st.layer.id));
          return there.length === 1 ? there[0].geometry.coordinates.slice(0, 2).reverse() : null; }""")
        assert pin and near(pin, lat, lon, km), (said, pin)
        if flies:
            where = center(page)
            assert near(where, lat, lon, km), (said, where)
        return f"{said[:70]!r}"
    run.__name__ = "assistant: " + text
    return run


for prompt, lat, lon, flies in [("show the apple park", 37.3349, -122.009, False), ("show me DFW", 32.8998, -97.0403, False),
                                ("show me the Taj Mahal", 27.1751, 78.0421, False),
                                ("take me to Springfield, Illinois", 39.7817, -89.6501, True)]:
    CHECKS.append(assistant_place(prompt, lat, lon, 25, flies))


@check
def assistant_unknown_place(base, page, ctx):
    if not ctx["assistant"]:
        return "SKIP (no assistant key)"
    if not ready_ai(page):
        return "SKIP (the local AI is not ready)"
    said = ask(page, "fly to asdkjhqwe zzz", 2500)
    assert said and "pattern" not in said.lower(), said
    return f"{said[:70]!r}"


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
        page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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
    assert status == 200 and len(data["entries"]) == 96
    status, catalog = api(base, "/api/v1/layers")
    library = {layer["id"]: layer for layer in catalog if layer["library_family"]}
    assert status == 200 and library["library-cctv-florida-fl511"]["mode"] == "reference"
    assert library["library-gsi-japan-photo"]["mode"] == "tiles"
    assert library["library-epa-superfund-sites"]["mode"] == "data"

    page.goto(base + "/?c=35.68,139.76,10,0,0")
    page.locator("#splash").wait_for(state="detached", timeout=25000)
    open_panel(page, "Data Library")
    page.get_by_role("searchbox", name="Search the data library").fill("Japan aerial")
    with page.expect_response(lambda response: "cyberjapandata.gsi.go.jp/xyz/seamlessphoto" in response.url
                              and response.ok, timeout=30000):
        page.get_by_label("Japan aerial photos (GSI)", exact=True).check()
    assert page.evaluate("() => window.earth.layers.state('library-gsi-japan-photo').imagery.ready")
    page.locator('summary[aria-label="About Japan aerial photos (GSI)"]').click()
    page.screenshot(path=str(OUT / "map-library.jpg"), type="jpeg", quality=80)
    page.get_by_label("Japan aerial photos (GSI)", exact=True).uncheck()
    assert page.evaluate("() => !window.earth.layers.state('library-gsi-japan-photo').imagery")
    return "96 entries, acknowledgement gates, and live GSI tiles in Cesium"


@check
def library_formats(base, page, ctx):
    status, data = api(base, "/api/v1/library")
    assert status == 200 and data["rejected"] == [] and "user_entries" in data, data.get("rejected")
    status, catalog = api(base, "/api/v1/layers")
    layers = {layer["id"]: layer for layer in catalog}
    assert layers["library-mapterhorn-terrain"]["mode"] == "tiles" and layers["library-mapterhorn-terrain"]["encoding"] == "terrarium"
    assert layers["library-epc-england-wales"]["mode"] == "data"
    # GeoParquet: rated homes around central Cardiff, read from the partitioned bucket.
    status, epc = api(base, "/api/v1/layers/library-epc-england-wales/features?lat=51.48&lon=-3.18")
    assert status == 200 and len(epc["features"]) > 500, (status, str(epc)[:200])
    assert {"CURRENT_ENERGY_RATING", "Color"} <= set(epc["features"][0]["properties"])
    # Terrarium tiles become shaded relief: the drawn tile is coloured, not the raw encoding.
    page.goto(base + "/?welcome=0&c=46.4,8.6,8,0,0")
    page.locator("#splash").wait_for(state="detached", timeout=25000)
    page.evaluate("window.earth.layers.setLayer('library-mapterhorn-terrain', true)")
    page.wait_for_timeout(6000)
    pixels = page.evaluate("""async () => {
      const { terrariumToRelief, terrariumHeight } = await import('/static/earth/relief.js');
      const input = new Uint8ClampedArray(9 * 4);
      for (let i = 0; i < 9; i++) { input[i * 4] = 128; input[i * 4 + 1] = 100 + i; input[i * 4 + 3] = 255; }
      const out = terrariumToRelief(input, 3, 3, 30);
      const st = window.earth.layers.state('library-mapterhorn-terrain');
      return { height: terrariumHeight(128, 100, 0), alpha: out[3], red: out[0], on: Boolean(st.imagery), ready: st.imagery?.ready ?? st.imagery?.imageryProvider?.ready };
    }""")
    assert pixels["height"] == 100 and pixels["alpha"] == 255 and pixels["red"] > 150 and pixels["on"], pixels
    page.screenshot(path=str(OUT / "library-relief.jpg"), type="jpeg", quality=80)
    page.evaluate("window.earth.layers.setLayer('library-mapterhorn-terrain', false)")
    return f"manifests all valid; EPC GeoParquet {len(epc['features'])} homes; Mapterhorn relief drawn"


@check
def added_transit_providers(base, page, ctx):
    status, data = api(base, "/api/v1/transit/sources")
    assert status == 200
    ids = {entry["id"] for entry in data}
    assert {"entur-norway", "miway-mississauga", "adelaide-metro"} <= ids
    return f"{len(ids)} feeds including Entur, MiWay and Adelaide Metro"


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
        hero.locator(".aircraft-hero-label").get_by_text("EC45 · ec45 model").wait_for()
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
        page.evaluate("async () => { window.earth.sky.set(true); await window.earth.sky.ready(); }")
        page.evaluate("""() => {
          const { sky, earth, Cesium, select } = window.earth;
          const mars = sky.data.bodies.find(body => body.id === 'mars');
          select({ kind: 'sky', layer: { id: 'sky', name: 'Sun, Moon and planets' }, feature: sky.featureOf(mars), key: 'mars' });
          const all = [...Array(earth.scene.primitives.length)].map((_, i) => earth.scene.primitives.get(i));
          window.skyLabels = all.find(p => p instanceof Cesium.LabelCollection && p.length && p.get(0).id?.kind === 'sky');
          window.skyMarkers = all.find(p => p instanceof Cesium.BillboardCollection && p.length && p.get(0).id?.kind === 'sky');
        }""")
        card = page.locator(".info-panel")
        assert card.get_by_role("heading", name="Mars").is_visible()
        assert card.get_by_role("button", name="Look at it").count() == 0
        labels.click()
        page.wait_for_function("document.querySelector('.globe-labels').hidden && !window.skyLabels.show && window.skyMarkers.show")
        assert labels.get_attribute("aria-pressed") == "false"
        assert page.evaluate("JSON.parse(localStorage.getItem('panopta.earth.prefs')).placeNames") is False
        page.mouse.move(500, 180)
        page.screenshot(path=str(OUT / "globe-labels-off.jpg"), type="jpeg", quality=85)
        labels.click()
        page.wait_for_function("!document.querySelector('.globe-labels').hidden && window.skyLabels.show")
        assert labels.get_attribute("aria-pressed") == "true"
        card.get_by_role("button", name="Close").click()
        page.screenshot(path=str(OUT / "place-names.jpg"), type="jpeg", quality=85)
        reply = page.evaluate("() => window.earth.assistant.actions.mark_place({ place: 'Taj Mahal' })")
        assert reply.startswith("Marked Taj Mahal (Tomb, IN)"), reply
        assert page.evaluate("() => window.earth.assistant.placemarks.count") == 1
        page.wait_for_timeout(4500)
        spot = page.evaluate("""() => { const c = window.earth.earth.viewer.camera.positionCartographic, C = window.earth.Cesium;
          return [C.Math.toDegrees(c.latitude), C.Math.toDegrees(c.longitude), c.height]; }""")
        assert abs(spot[0] - 27.17) < 0.2 and abs(spot[1] - 78.04) < 0.2 and spot[2] < 20000, spot
        page.wait_for_timeout(1500)
        page.screenshot(path=str(OUT / "place-mark.jpg"), type="jpeg", quality=80)
        page.get_by_role("button", name="Remove pin for Taj Mahal").click()
        assert page.evaluate("() => window.earth.assistant.placemarks.count") == 0
        page.evaluate("""() => {
          const pins = window.earth.assistant.placemarks;
          pins.mark({ name: 'Taj Mahal', lat: 27.175, lon: 78.042 });
          pins.mark({ name: 'Statue of Liberty', lat: 40.689, lon: -74.044 });
        }""")
        page.locator("#ask-button").click()
        page.get_by_role("button", name="Clear all pins").click()
        assert page.evaluate("() => window.earth.assistant.placemarks.count") == 0
    finally:
        page.unroute(places)
    return "toolbar toggles globe and planet labels, Mars details have no camera action, and place pins remain usable"


@check
def flight_imagery_stays_consistent(base, page, ctx):
    path = "**/api/v1/aircraft/abc123/track"
    page.route(path, lambda route: route.fulfill(json={"path": []}))
    try:
        page.goto(base + "/?welcome=0&buildings=0&c=55.1935,87.7557,12,121,0", wait_until="domcontentloaded")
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
            page.goto(base + "/?welcome=0&buildings=1", wait_until="domcontentloaded")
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
    page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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
    now = time.time()
    page.route(registry, lambda route: route.fulfill(json={"details": {"Registration": "N842PT", "Manufacturer": "Airbus"}}))
    page.route(track, lambda route: route.fulfill(json={"path": [
        [now - 100, 87.58, 55.19, 11850, 90],
        [now - 25, 87.67, 55.19, 11887, 90],
        [now - 4, 87.82, 55.19, 11887, 90],
    ]}))
    try:
        page.goto(base + "/?welcome=0&buildings=0&c=55.19,87.7,13,90,0", wait_until="domcontentloaded")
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
            tiles.filter(tile => tile.data?.imagery?.some(item => item.readyImagery?.imageryLayer === earth.basemapLayers[1])).length / tiles.length >= 0.95;
        }""")
        page.screenshot(path=str(OUT / "flight-details-collapsed.jpg"), type="jpeg", quality=86)
        hud.get_by_text("Tracking details", exact=True).click()
        hud.get_by_text("Altitude", exact=True).wait_for()
        hud.get_by_text("Registration details", exact=True).click()
        hud.get_by_text("N842PT", exact=True).wait_for()
        page.wait_for_function("""() => {
          const { Cesium, earth } = window.earth;
          return earth.viewer.entities.values.some(e => e.polyline?.arcType?.getValue() === Cesium.ArcType.GEODESIC &&
            e.polyline.positions.getValue()?.length === 2) && !earth.viewer.entities.values.some(e => e.wall);
        }""")
        page.get_by_role("button", name="Leave flight view").click()
    finally:
        page.unroute(registry)
        page.unroute(track)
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
def story_chapters(base, page, ctx):
    page.add_init_script("""Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: { writeText: async value => { window.testStoryUrl = value; } } });""")
    page.goto(base + "/?c=22.2828,114.1575,12,0,0")
    page.locator("#splash").wait_for(state="detached", timeout=20000)
    open_panel(page, "Stories")
    page.get_by_label("Story title").fill("Two cities")
    page.get_by_role("button", name="Capture chapter").click()
    page.get_by_label("Chapter title").fill("Hong Kong waterfront")
    page.get_by_label("Caption", exact=True).fill("Chapter one")
    page.evaluate("""() => { const E = window.earth;
      E.earth.viewer.camera.setView({ destination: E.Cesium.Cartesian3.fromDegrees(2.35, 48.86, 5000),
        orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 } }); }""")
    page.get_by_role("button", name="Capture chapter").click()
    page.get_by_label("Chapter title").fill("Paris")
    page.get_by_label("Caption", exact=True).fill("Chapter two")
    # The assistant finds these by their catalog names; each must also do its work.
    page.locator('[data-control="stories.chapter"]', has_text="Hong Kong waterfront").click()
    page.wait_for_function("Math.abs(window.earth.earth.center().lon - 114.16) < 1", timeout=20000)
    play = page.locator('[data-control="stories.play"]')
    assert play.inner_text() == "Play story", play.inner_text()
    play.click()
    page.wait_for_function("document.querySelector('[data-control=\"stories.play\"]').textContent === 'Pause'", timeout=20000)
    page.locator('[data-control="stories.play"]').click()
    page.wait_for_function("document.querySelector('[data-control=\"stories.play\"]').textContent === 'Play story'", timeout=20000)
    page.locator('[data-control="stories.chapter"]', has_text="Paris").click()
    page.wait_for_function("Math.abs(window.earth.earth.center().lon - 2.35) < 1", timeout=20000)
    page.get_by_role("button", name="Copy chapter link").click()
    target = page.evaluate("() => window.testStoryUrl")
    assert "#story=" in target and "&chapter=2" in target
    page.goto(target)
    page.locator(".story-caption").get_by_text("Chapter two").wait_for(timeout=20000)
    page.locator("#splash").wait_for(state="detached", timeout=20000)
    assert near(center(page), 48.86, 2.35, 5)
    page.screenshot(path=str(OUT / "story-chapter.jpg"), type="jpeg", quality=80)
    return "author two chapters and restore the selected chapter from its share link"


@check
def realtime_voice_contract(base, page, ctx):
    voice_context = page.context.browser.new_context()
    voice = voice_context.new_page()
    voice.add_init_script("""(() => {
      window.__panoptaVoiceIdleMs = 3000;
      window.voiceEvents = [];
      const track = { stop: () => { window.micStopped = true; } };
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => ({
        getTracks: () => [track], getAudioTracks: () => [track],
      }) });
      window.RTCPeerConnection = class extends EventTarget {
        createDataChannel() {
          const channel = new EventTarget();
          channel.readyState = 'open';
          channel.send = text => window.voiceEvents.push(JSON.parse(text));
          channel.close = () => { channel.readyState = 'closed'; };
          this.channel = window.testChannel = channel;
          return channel;
        }
        addTrack() {}
        async createOffer() { return { type: 'offer', sdp: 'test-offer' }; }
        async setLocalDescription() {}
        async setRemoteDescription() { this.channel.dispatchEvent(new Event('open')); }
        close() {}
      };
    })()""")
    voice.route("**/api/v1/assistant/realtime", lambda route: route.fulfill(
        json={"secret": "test-session-token", "grant": "test-grant"} if route.request.method == "POST" else {"available": True}))
    voice.route("https://api.openai.com/v1/realtime/calls", lambda route: route.fulfill(
        body="test-answer", headers={"access-control-allow-origin": "*", "content-type": "application/sdp",
                                     "access-control-allow-methods": "POST, OPTIONS",
                                     "access-control-allow-headers": "authorization, content-type"}))
    try:
        voice.goto(base + "/?c=22.2828,114.1575,12,0,0")
        voice.locator("#splash").wait_for(state="detached", timeout=20000)
        voice.locator("#ask-button").click()
        voice.get_by_role("button", name="Start realtime voice").click()
        voice.get_by_text("Realtime voice connected.", exact=False).wait_for()
        voice.evaluate("""() => window.testChannel.dispatchEvent(new MessageEvent('message', {data: JSON.stringify({
          type: 'response.done', response: {status: 'completed',
            output: [{type: 'function_call', call_id: 'test-call', name: 'look_at_map', arguments: '{}'}]}
        })}))""")
        voice.wait_for_function("""() => window.voiceEvents.some(event =>
          event.item?.call_id === 'test-call' && JSON.parse(event.item.output).camera?.over)""")
        voice.get_by_role("button", name="Stop realtime voice").click()
        assert voice.evaluate("() => window.micStopped && window.testChannel.readyState === 'closed'")
        # Silence hangs up a paid session (the limit is shortened to 3 s for this test).
        voice.evaluate("() => { window.micStopped = false; }")
        voice.get_by_role("button", name="Start realtime voice").click()
        voice.get_by_text("Realtime voice connected.", exact=False).wait_for()
        voice.get_by_text("seconds of silence", exact=False).wait_for(timeout=10000)
        assert voice.evaluate("() => window.micStopped")
    finally:
        voice_context.close()
    return "mocked SDP negotiation, live map context tool result, teardown, and hang-up after silence"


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
          setTimeout(() => { stop(); resolve(samples); }, 5000);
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
    page.goto(base + "/?welcome=0&buildings=0&c=40.7505,-73.9880,15.0,320,54", wait_until="domcontentloaded")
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
    page.goto(base + "/?welcome=0&buildings=1&c=51.505,-0.103,16.7,35,42", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("""() => [...window.earth.buildings.tiles.values()].some(
      tile => tile.bevelAt && tile.primitive?.ready && tile.primitive.show && !tile.painting)""", timeout=45000)
    assert not page.locator(".cesium-widget-errorPanel").count()
    page.screenshot(path=str(OUT / "nearby-building-bevels.jpg"), type="jpeg", quality=86)
    return "nearby buildings upload their beveled roof edges while the city remains visible"


@check
def miami_building_foundations(base, page, ctx):
    """A late terrain correction used to bury low houses near NW 20th Avenue."""
    page.goto(f"{base}/?welcome=0&buildings=1&c=25.9257,-80.2336,18,329,70", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0&buildings=1&c=37.7945,-122.415,14.5,0,45", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0&buildings=1&c=17.4150,78.4350,16.6,20,58", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0&buildings=1&c=17.3728,78.4845,16.8,0,55")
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
    page.goto(base + "/?welcome=0&buildings=1&c=32.6594,-97.3831,16,25,47")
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
        page.goto(base + "/?welcome=0&c=32.75,-97.33,16,0,35", wait_until="domcontentloaded")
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
    # The life-size fleet set (MIT, see THIRD_PARTY_NOTICES.md): type tables load and pick the right model per vehicle.
    picks = page.evaluate("""async () => {
      const fs = await import('/static/earth/fleetset.js');
      if (!await fs.loadFleetSet()) return null;
      const a320 = fs.aircraftSpec('A320'), r = (s) => s?.model;
      const glb = await fetch(a320.url).then((x) => x.ok && x.headers.get('content-length'));
      return { a320: r(a320), a320len: a320.length, glb, wide: r(fs.aircraftSpec('', 'A5')), heli: r(fs.aircraftSpec('R44')),
               fire: r(fs.aircraftSpec('ZVEH', '', 'FIRE12')), tanker: r(fs.vesselSpec('Tanker', 250)),
               buoy: r(fs.vesselSpec('Cardinal Mark N')), unknown: r(fs.vesselSpec(undefined, 600)),
               bus: r(fs.transitSpec({ mode: 'bus' })), tram: r(fs.transitSpec({ routeType: 0 })) };
    }""")
    assert picks, "fleet tables did not load"
    assert picks["a320"] == "a320" and abs(picks["a320len"] - 37.57) < 0.1 and int(picks["glb"] or 0) > 1000, picks
    assert picks["wide"] == "b77w" and picks["heli"] == "r44" and picks["fire"] == "fire_truck", picks
    assert picks["tanker"] == "tanker" and picks["buoy"] == "buoy_cardinal_north" and picks["unknown"] == "generic_vessel", picks
    assert picks["bus"] == "city_bus" and picks["tram"] == "tram", picks
    return "fleet set loads; A320, B77W by category, R44, fire truck, tanker, cardinal buoy, bus and tram resolve"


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
    assert not result["remote"] and result["left"] == 0 and "not GeoJSON" in result["toast"], result
    return "GPX, KML and GeoJSON drawn, remote KML link ignored, bad JSON refused, files removed"


@check
def spotlight(base, page, ctx):
    page.goto(f"{base}/?c=40.6,-73.8,8,0,0&layers=flights", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.layers.features('flights').length > 100", timeout=60000)
    parsed = page.evaluate("""async () => {
      const s = await import('/static/earth/spotlight.js');
      const delta = s.matcherFor({ match: 'delta flights' });
      return { clear: s.parseSpotlight('clear spotlight'), quake: s.parseSpotlight('highlight earthquakes magnitude > 5'),
               dal: delta({ properties: { title: 'DAL123' } }), ual: delta({ properties: { title: 'UAL9' } }) };
    }""")
    assert parsed["clear"] == {"clear": True} and parsed["quake"]["field"] == "magnitude" and parsed["quake"]["op"] == ">", parsed
    assert parsed["dal"] and not parsed["ual"], parsed
    page.evaluate("window.earth.assistant.actions.spotlight({ match: 'delta flights' })")
    page.wait_for_function("window.earth.layers.spotlight?.count > 0", timeout=10000)
    page.locator(".spotlight-pill").wait_for()
    page.screenshot(path=str(OUT / "spotlight.jpg"), type="jpeg", quality=80)
    count = page.evaluate("window.earth.layers.spotlight.count")
    page.locator(".spotlight-pill button").click()
    assert page.evaluate("window.earth.layers.spotlight") is None and page.locator(".spotlight-pill").is_hidden()
    return f"{count} Delta flights lit by the spotlight action; the pill clears it"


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
    try:
        page.emulate_media(reduced_motion="no-preference")
        page.goto(f"{base}/?welcome=0&buildings=1&c=36.121244,-115.162067,15.4,35,0")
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
        assert page.evaluate("""() => ["sphere-earth.jpg", "sphere-clouds.jpg"].every(
          name => performance.getEntriesByType("resource").some(entry => entry.name.endsWith(name)))""")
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
        page.emulate_media(reduced_motion=None)
    return "the Sphere rotates Earth and clouds, casts ground glow, and respects reduced motion"


@check
def designed_buildings_and_night_lighting(base, page, ctx):
    page.goto(f"{base}/?welcome=0&buildings=1&c=39.77073,-86.1570453,16,25,0")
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
        page.goto(f"{base}/?welcome=0&buildings=1&c=48.8582685,2.2945138,15.4,270,50", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0&buildings=0&c=48.8582685,2.2945138,15.4,270,50")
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
            page.goto(f"{base}/?welcome=0&buildings=1&c={position}", wait_until="domcontentloaded")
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
    panels = ["active", "context", "navigate", "globe", "imagery", "library", "workflows", "director", "stories", "keys"]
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
        if panel == "stories":  # its playback buttons are there only once a story has a chapter
            page.get_by_role("button", name="Capture chapter").click()
            page.locator('[data-control="stories.play"]').wait_for()
        look(panel)
    assert len(seen) >= 60, sorted(seen)
    return f"{len(seen)} kinds of control on screen across the sidebar, {len(tools)} tools, {len(panels)} panels and the timeline; all named in the catalog"


@check
def story_player(base, page, ctx):
    page.goto(f"{base}/?c=20,0,2,0,0", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.storyPlayer", timeout=60000)
    result = page.evaluate("""async () => {
      const w = window.earth, wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const ids = () => w.layers.active().map((s) => s.layer.id).sort();
      const m = await import('/static/earth/storyplayer.js');
      const total = m.SHIPPED.map(m.durationOf);
      const at = m.chapterAt(m.SHIPPED[0], 25);
      w.layers.setLayer('earthquakes', true); await wait(300);
      w.ui.show('stories'); await wait(900);
      const rows = document.querySelectorAll('.story-row').length;
      w.storyPlayer.open('crowded-sky'); await wait(1200);
      const first = ids();
      w.storyPlayer.seek(40); await wait(400);
      const third = ids(), chapter = w.storyPlayer.chapter;
      w.storyPlayer.seek(45); w.storyPlayer.play(); await wait(800);
      const rate = w.clock.rate, t0 = w.storyPlayer.time; await wait(1200); const t1 = w.storyPlayer.time;
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      const paused = !w.storyPlayer.playing;
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(400);
      return { total, at, rows, first, third, chapter, rate, advanced: t1 - t0, paused, after: ids(), live: w.clock.live, hidden: document.querySelector('.player-bar').hidden };
    }""")
    page.screenshot(path=str(OUT / "story_player.jpg"), type="jpeg", quality=80)
    assert len(result["total"]) == 6 and all(t >= 30 for t in result["total"]) and result["at"]["index"] == 2, result
    assert result["rows"] >= 6 and result["first"] == ["sat-starlink"] and result["third"] == ["sat-stations"] and result["chapter"] == 3, result
    assert result["rate"] == 3600 and result["advanced"] > 0.6 and result["paused"], result
    assert result["after"] == ["earthquakes"] and result["live"] and result["hidden"], result
    return "6 stories; layers, chapters, clock and keys follow the story; Esc restores the person's layers and live time"


@check
def satellite_swath(base, page, ctx):
    page.goto(f"{base}/?c=20,0,2,0,0", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.space", timeout=60000)
    result = page.evaluate("""async () => {
      const s = await import('/static/earth/swath.js');
      const pushbroom = s.swathBands({ imagingMode: 'continuous_pushbroom', swathKm: 185 }, 705);
      const agile = s.swathBands({ imagingMode: 'tasked_agile', swathKm: 13, maxOffNadirDeg: 30 }, 617);
      const radar = s.swathBands({ imagingMode: 'side_looking_sar', type: 'SAR', swathKm: 250, lookSide: 'right',
        incidenceDeg: [20, 46], standardIncidenceDeg: [29.1, 46] }, 693);
      const track = Array.from({ length: 20 }, (_, i) => [10 + i * 0.5, 40 + i * 2, 700, i * 30]);
      const rings = s.bandPolygons(track, { fromKm: -50, toKm: 50 });
      const data = await fetch('/api/v1/satellites/39084/orbit').then((r) => r.ok ? r.json() : null);
      return { pushbroom, agileReach: agile.reach[0]?.toKm, radar, rings: rings.length, ringPoints: rings[0]?.length,
        sensor: data?.sensor?.id ?? null, track: data?.track?.length ?? 0 };
    }""")
    assert result["pushbroom"]["swath"] == [{"fromKm": -92.5, "toKm": 92.5}] and 340 < result["agileReach"] < 380, result
    assert result["radar"]["swath"] and result["radar"]["swath"][0]["fromKm"] > 0 and result["radar"]["reach"][0]["fromKm"] > 0, result
    assert result["rings"] == 1 and result["ringPoints"] == 41, result
    if result["track"]:
        assert result["sensor"] == "landsat-8-9" and result["track"] > 200, result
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
def first_run_missions(base, page, ctx):
    page.goto(f"{base}/?welcome=1", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.firstRun?.isOpen", timeout=60000)
    rules = page.evaluate("""async () => {
          const { shouldShow } = await import('/static/earth/firstrun.js');
          const store = (value) => () => ({ getItem: () => value, setItem() {} });
          const none = store(null), yes = store('1'), broken = () => { throw new Error('SecurityError'); };
          return { fresh: shouldShow({ search: '', hash: '', localStore: none, sessionStore: none }),
            shared: shouldShow({ search: '?c=1,2,3', hash: '', localStore: none, sessionStore: none }),
            story: shouldShow({ search: '', hash: '#play=ring-of-fire', localStore: none, sessionStore: none }),
            hidden: shouldShow({ search: '', hash: '', localStore: yes, sessionStore: none }),
            seen: shouldShow({ search: '', hash: '', localStore: none, sessionStore: yes }),
            replay: shouldShow({ search: '?welcome=1&c=1,2', hash: '', localStore: yes, sessionStore: yes }),
            off: shouldShow({ search: '?welcome=0', hash: '', localStore: none, sessionStore: none }),
            privateMode: shouldShow({ search: '', hash: '', localStore: broken, sessionStore: broken }) };
        }""")
    expected = {"fresh": True, "shared": False, "story": False, "hidden": False, "seen": False, "replay": True, "off": False, "privateMode": True}
    assert rules == expected, rules
    page.screenshot(path=str(OUT / "first-run.png"))
    result = page.evaluate("""async () => {
      document.querySelector('[data-mission="sky"]').click();
      await new Promise((r) => setTimeout(r, 1500));
      return { open: window.earth.firstRun.isOpen, on: window.earth.layers.active().map((st) => st.layer.id),
        seen: sessionStorage.getItem('panopta.firstRun.seen') };
    }""")
    assert not result["open"] and {"flights", "military-flights"} <= set(result["on"]) and result["seen"] == "1", result
    page.evaluate("for (const id of ['flights', 'military-flights']) window.earth.layers.setLayer(id, false)")
    return "show policy holds (share links, ?welcome, session and durable flags, private mode); Live sky mission turns its layers on"


@check
def radio_tuner(base, page, ctx):
    page.goto(f"{base}/?welcome=0&layers=live-radio", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0&layers=hong-kong-cameras&c=22.2828,114.1575,15,0,50", wait_until="domcontentloaded")
    page.wait_for_function("window.earth?.viewshed?.gizmo && window.earth.layers.features('hong-kong-cameras').length > 0", timeout=60000)
    math = page.evaluate("""async () => {
      const g = await import('/static/earth/cctvgizmo.js');
      const o = { x: 0, y: 0, z: 10 }, down = { x: 0, y: 0, z: -1 };
      return { axis: g.closestParamOnAxis({ x: 5, y: -10, z: 3 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }),
        hit: g.rayPlaneIntersect(o, down, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }),
        grazing: g.rayPlaneIntersect(o, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }),
        behind: g.rayPlaneIntersect(o, { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }),
        bearing: g.bearingOf(-1, 0), wrap: g.bearingDelta(350, 10) };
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
def scene_packs(base, page, ctx):
    page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    result = page.evaluate("""async () => {
      const d = window.earth.director;
      const tour = d.openPack('noto-2024');
      await new Promise((r) => setTimeout(r, 11000));
      const both = [...d.packs.active].sort();
      const cards = [...document.querySelectorAll('.pack-card strong')].map((e) => e.textContent);
      await tour;
      const last = [...d.packs.active];
      const quakes = window.earth.earth.viewer.dataSources.getByName('pack-noto-quakes')[0]?.entities.values.length;
      const saved = d.snapshot();
      // A changed file must be refused: same pack, wrong checksum.
      const { readPack, checkPack } = await import('/static/earth/packs.js');
      const tampered = { ...saved.packs[0], source: { ...saved.packs[0].source, sha256: '0'.repeat(64) } };
      let refused = '';
      try { await readPack(tampered); } catch (e) { refused = e.message; }
      const inline = { id: 'mine', version: 1, format: 'geojson', title: 'Mine',
        source: { adapter: 'inline', data: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [137, 37] }, properties: { title: 'x' } }] } },
        attribution: { text: 'Me', license: 'CC0' }, placement: {} };
      return { both, cards, last, quakes, savedPacks: saved.packs.length, shotPacks: saved.shots.map((s) => s.packIds),
               refused, inlineOk: checkPack(inline).length === 0, badUrl: checkPack({ ...inline, attribution: { text: 'a', license: 'b', url: 'javascript:x' } }) };
    }""")
    assert result["both"] == ["noto-quakes", "noto-shaking"] and len(result["cards"]) == 2, result
    assert result["last"] == ["noto-quakes"] and result["quakes"] > 50 and result["savedPacks"] == 2, result
    assert "checksum" in result["refused"] and result["inlineOk"] and result["badUrl"], result
    page.screenshot(path=str(OUT / "scene-packs.jpg"), type="jpeg", quality=80)
    page.evaluate("window.earth.director.packs.clear()")
    return f"Noto pack tour: {result['quakes']} quakes, heat map, per-shot packs, credits; tampered file refused"


@check
def cyber_sonar(base, page, ctx):
    page.goto(f"{base}/?welcome=0&layers=flights", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("window.earth.layers.state('flights')?.features?.length > 100", timeout=60000)
    maths = page.evaluate("""async () => {
      const m = await import('/static/earth/sonar.js');
      return { period: m.SONAR_PERIOD_MS, quarter: m.sonarAngle(1300), fresh: m.contactGlow(0, -50, 0, 200), later: m.contactGlow(0, -50, 2600, 200), outside: m.contactGlow(0, -500, 0, 200) };
    }""")
    assert maths["period"] == 5200 and abs(maths["quarter"] - 90) < 0.01, maths
    assert maths["fresh"] > 0.95 and maths["later"] < maths["fresh"] and maths["outside"] == 0, maths
    page.evaluate("window.earth.assistant.actions.sonar({ on: true })")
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
    page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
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
    page.goto(base + "/?welcome=0&buildings=0")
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
    page.goto(f"{base}/?welcome=0&c=51.5007,-0.1246,17,0,0", wait_until="domcontentloaded")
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
                "*/terrarium/*", "*://terrain.reearth.land/*", "*/api/v1/layers")
    cdp = page.context.new_cdp_session(page)
    cdp.on("Fetch.requestPaused", lambda request: leases.append(request["request"]["url"]))
    cdp.send("Fetch.enable", {"patterns": [{"urlPattern": pattern} for pattern in patterns]})
    try:
        with page.expect_response(lambda response: response.ok and "NaturalEarthII/" in response.url, timeout=10000):
            page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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
        page.goto(base + "/?welcome=0&buildings=0&c=30,-95,0,0,0")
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
    page.goto(base + "/?welcome=0&c=32.75,-97.33,16,0,20")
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
    three_d.click()
    page.wait_for_function("Math.abs(window.earth.Cesium.Math.toDegrees(window.earth.earth.scene.camera.pitch) + 26) < 0.5")
    assert abs(page.evaluate("window.viewRange()") - before) < 20
    assert three_d.get_attribute("aria-pressed") == "true"
    assert page.evaluate("window.earth.buildings.enabled")
    page.screenshot(path=str(OUT / "camera-3d-preset.jpg"), type="jpeg", quality=85)
    page.wait_for_function("!window.earth.earth.scene.camera._currentFlight")
    orbit = page.get_by_role("button", name="Orbit view")
    pivot = orbit.bounding_box()
    assert pivot
    x, y = pivot["x"] + pivot["width"] / 2, pivot["y"] + pivot["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 70, y + 24, steps=6)
    page.mouse.up()
    page.wait_for_function("""() => {
      const { Cesium, earth } = window.earth;
      return Cesium.Math.toDegrees(earth.scene.camera.heading) > 20 &&
        Cesium.Math.toDegrees(earth.scene.camera.pitch) > -21;
    }""")
    assert abs(page.evaluate("window.viewRange()") - before) < 20
    two_d.click()
    page.wait_for_function("window.earth.earth.scene.camera.pitch < -1.55")
    assert abs(page.evaluate("window.viewRange()") - before) < 20
    assert two_d.get_attribute("aria-pressed") == "true"
    page.screenshot(path=str(OUT / "camera-view-presets.jpg"), type="jpeg", quality=85)
    return "3D, an orbit drag and the 2D preset all preserve street-level zoom"


@check
def camera_tilt_and_street_level(base, page, ctx):
    page.goto(base + "/?welcome=0&buildings=1&c=51.5079,-0.1280,16,0,20")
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
    page.get_by_role("button", name="Tilt", exact=True).click()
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
        page.goto(base + "/?welcome=0&buildings=0&c=47.60,-122.444,13,0,40", wait_until="domcontentloaded")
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
def still_water_and_no_trees(base, page, ctx):
    # Trees and moving water were removed: the ocean must not keep the renderer busy, and nothing may ask
    # for canopy tiles or the old water mask.
    status, _ = api(base, "/api/v1/vegetation/1/1")
    assert status == 404, status
    requests = []
    page.on("request", lambda request: requests.append(request.url))
    page.goto(base + "/?welcome=0&buildings=0&c=25,-46,12,0,40", wait_until="domcontentloaded")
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
    page.goto(base + "/?welcome=0&buildings=0&c=41.88,-87.63,4,0,0")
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
    lidar_requests = []
    cdp = page.context.new_cdp_session(page)
    cdp.on("Fetch.requestPaused", lambda event: lidar_requests.append(event["request"]["url"]))
    cdp.send("Fetch.enable", {"patterns": [{"urlPattern": "*/terrain/lidar/*"}]})
    try:
        page.goto(base + "/?welcome=0&buildings=0&c=32.7531,-97.2945,6,328,55")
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
    page.goto(base + "/?welcome=0&buildings=0&c=41.88,-87.63,7,0,0")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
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
    page.goto(base + "/?welcome=0&c=20,-20,3,0,0")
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
    page.goto(base + "/?welcome=0&c=20,0,0,0,0")
    page.wait_for_function("() => window.earth?.space", timeout=60000)
    shown = page.evaluate("() => window.earth.space.showClassRings('sat-gnss')")
    assert shown["shown"] == data["shown"], shown
    lines = page.evaluate("() => window.earth.earth.scene.primitives._primitives.filter((p) => p instanceof window.earth.Cesium.PolylineCollection).reduce((n, p) => n + p.length, 0)")
    assert lines >= shown["shown"] * 2, lines  # each ring plus at least one chevron
    page.evaluate("() => window.earth.space.clearClassRings()")
    assert page.evaluate("() => window.earth.space.classRings") is None
    return f"GNSS {data['shown']} rings; Starlink thinned to {big['shown']} of {big['total']}"


@check
def imagery_compare(base, page, ctx):
    # Recent imagery: a start pick, an earlier clear pass of the same kind, and both on a swipe in one step.
    page.goto(base + "/?welcome=0&c=25.2,55.27,12,0,0")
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
    page.goto(base + "/?welcome=0&layers=flights&c=41.978,-87.905,9,0,0")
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
    page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0&c=32.8135,-96.7905,17,0,55", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0&c=32.7795,-96.8010,16,0,55", wait_until="domcontentloaded")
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
def buildings_fill_the_view(base, page, ctx):
    # After a flight the whole view has buildings, out to the far tiles, even when the terrain under the camera
    # is still coarse on landing (its height once read 11 km off, and no building was ever asked for).
    page.goto(f"{base}/?welcome=0&buildings=1&c=48.86,2.335,16,10,60", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0&c=51.5031,-0.1500,17.4,20,55", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0&layers=sat-stations", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("() => (window.earth.layers.state('sat-stations')?.features?.length ?? 0) > 0", timeout=60000)
    assert page.evaluate("() => window.earth.space.selectedModel") is None
    page.evaluate("""() => { const E = window.earth, st = E.layers.state('sat-stations');
      const f = st.features.find(f => /ISS/.test(f.properties.title)) ?? st.features[0];
      E.select({ layer: st.layer, feature: f, kind: 'satellite', key: String(f.properties['NORAD ID']) });
    }""")
    assert page.evaluate("() => window.earth.space.selectedModel") is None
    page.get_by_role("button", name="Ride along", exact=True).click()
    page.wait_for_function("() => window.earth.space.selectedModel?.shown", timeout=15000)
    model = page.evaluate("() => window.earth.space.selectedModel")
    assert model["kind"] == "station", model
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
    page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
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
        page.goto(f"{base}/?welcome=0&buildings=0&mesh=hong-kong", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.wait_for_function(stood_in, timeout=60000)
        page.get_by_text("3D model not available right now: Hong Kong").first.wait_for(timeout=5000)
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
        page.goto(f"{base}/?welcome=0&buildings=0&c=48.8566,2.3522,16,0,40", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0&buildings=1", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    log = page.evaluate("window.__bootLog")
    timings = page.evaluate("window.earth.boot.timings")
    stages = [entry["stage"] for entry in log]
    assert stages == ["settings", "engine", "layers", "view", "ready", "done"], log
    assert [e["now"] for e in log] == ["0", "1", "2", "3", "4", "5"] and log[-1]["progress"] == "1", log
    # It opens finished: the opening imagery was loaded when the loading screen went. (Read at that moment:
    # right after, the opening camera move may already be asking for new tiles.)
    assert log[-1]["tiles"] is True, ("the loading screen lifted before the view was drawn", log[-1])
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
    page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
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
    page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
    page.wait_for_function("document.querySelector('#splash')?.classList.contains('is-error')", timeout=15000)
    failure = page.evaluate("({ text: document.querySelector('.splash-step').textContent, stage: document.querySelector('#splash').dataset.stage })")
    page.screenshot(path=str(OUT / "boot-failure.jpg"), type="jpeg", quality=80)
    page.unroute("**/api/v1/globe")
    # Leave a working globe for the checks that reuse this page.
    page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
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
    page.wait_for_function("() => window.earth?.assistant", timeout=90000)
    page.locator('.workspace-dock [data-tab="tools"]').click()  # the language list is in the Tools menu
    page.select_option("select.locale-picker", "es")
    page.wait_for_function("() => document.documentElement.lang === 'es'", timeout=10000)
    page.wait_for_timeout(800)
    label = page.locator("#ask-button").inner_text()
    page.screenshot(path=str(OUT / "spanish.jpg"), type="jpeg", quality=60)
    page.select_option("select.locale-picker", "ar")
    page.wait_for_function("() => document.documentElement.dir === 'rtl'", timeout=10000)
    page.select_option("select.locale-picker", "en")
    page.wait_for_function("() => document.documentElement.lang === 'en' && document.documentElement.dir !== 'rtl'", timeout=10000)
    assert label.strip() and label.strip() != "Ask", label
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
    page.wait_for_function("() => window.earth?.assistant", timeout=90000)
    page.evaluate("() => window.earth.assistant.actions.find_features({layer: 'earthquakes', minimum: 4})")
    page.wait_for_function("() => window.earth.layers.state('earthquakes').filterSpec?.minimum === 4", timeout=30000)
    title = page.evaluate("""() => { const E = window.earth, st = E.layers.state('earthquakes');
      const f = st.features.filter(st.filter)[0]; E.select({ layer: st.layer, feature: f, kind: 'feature' }); return f.properties.title; }""")
    link = page.evaluate(r"""() => { const d = window.earth.director.snapshot();
      return btoa(unescape(encodeURIComponent(JSON.stringify(d)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }""")
    page.goto(base + "/#scene=" + link)
    page.reload()
    page.wait_for_function("() => window.earth?.layers?.state('earthquakes')?.filterSpec?.minimum === 4", timeout=60000)
    page.wait_for_function("(t) => window.earth?.director?.snapshot().selection?.title === t", arg=title, timeout=30000)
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
    page.goto(base + "/?welcome=0&buildings=0&c=40.7484,-73.9857,18,0,0", wait_until="domcontentloaded")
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
    page.goto(base + "/?welcome=0&buildings=1&c=40.7489,-73.986,16,0,0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.evaluate("window.earth.ui.setBasemap('dark', false)")
    assert page.evaluate("window.earth.earth.scene.mode === window.earth.Cesium.SceneMode.SCENE3D")
    page.wait_for_function("""() => {
      const { earth, buildings } = window.earth;
      return buildings.count > 0 && Array.from({length: earth.scene.primitives.length},
        (_, i) => earth.scene.primitives.get(i)).some(primitive =>
          primitive.show && primitive.ready && primitive.appearance?.fragmentShaderSource?.includes("floor line"));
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
    page.goto(base + "/?welcome=0&buildings=1", wait_until="domcontentloaded")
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
    page.goto(base + "/?welcome=0&buildings=1&c=40.6952,-73.9903,16,317,80", wait_until="domcontentloaded")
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
        page.goto(base + "/?welcome=0&buildings=0&c=32.8,-97.3,12,0,0", wait_until="domcontentloaded")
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
            const primitive = earth.scene.primitives;
            const lines = Array.from({length: primitive.length}, (_, i) => primitive.get(i))
                .map(p => p.buffer).filter(b => b?.count);
            const b = lines[0];
            const endpoint = i => {
                const v = j => b.high[i * 3 + j] + b.low[i * 3 + j];
                return Cesium.Cartographic.fromCartesian(new Cesium.Cartesian3(v(0), v(1), v(2)));
            };
            const ground = endpoint(0), satellite = endpoint(1), plane = icon('flights');
            return {
                plane: plane.image, rotation: plane.rotation, satellite: icon('satellites').image,
                lines: lines.map(b => b.count), lon: Math.abs(ground.longitude - satellite.longitude),
                lat: Math.abs(ground.latitude - satellite.latitude), height: satellite.height - ground.height,
                styles: layers.styleOptions('flights').map(s => s.id)
            };
        }""")
        assert "glyph|plane|#4fd1e8" in marker["plane"] and "glyph|satellite|#e599f7" in marker["satellite"], marker
        assert abs(marker["rotation"] - 0.785398) < 0.001 and marker["styles"] == ["icon"], marker
        assert marker["lines"] == [2] and marker["lon"] < 1e-7 and marker["lat"] < 1e-7 and marker["height"] > 410000, marker
        toggle = page.get_by_role("button", name="Standard map")
        assert page.evaluate("window.earth.earth.basemapId") == "dark"
        assert toggle.get_attribute("aria-pressed") == "true"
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
        toggle.click()
        assert toggle.get_attribute("aria-pressed") == "false" and page.evaluate("window.earth.earth.basemapId") == "esri"
        toggle.click()
        assert toggle.get_attribute("aria-pressed") == "true" and page.evaluate("window.earth.earth.basemapId") == "dark"
        toggle.click()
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
            return routeColor.equals(Cesium.Color.fromCssColorString("#f2c14e")) &&
                   Cesium.Cartographic.fromCartesian(points[0]).height < 1 &&
                   Cesium.Cartesian3.distance(points[1], window.earth.ring.billboard.position) < 50;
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
            return Array.from({length:p.length}, (_,i)=>p.get(i)).every(item=>!item.buffer?.count);
        }""")
    finally:
        page.unroute(orbit_url)
        page.unroute(track_url)
        for layer in rows:
            page.unroute(f"**/api/v1/layers/{layer}/features*")
    return "reference aircraft and satellite glyphs, one perpendicular satellite stem, a reversible street-map toggle, and paths scoped to the selected marker"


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
                              "Locality verified": "20500" in params["q"][0]}}
        route.fulfill(json=[row])

    places = "**/api/v1/places?*"
    page.route(places, geocode)
    page.route(PROVIDERS, lambda route: route.fulfill(json=CLOUD_TEST))
    try:
        page.goto(base + "/?welcome=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        box = page.locator("#search-input")
        box.fill("1600 Pennsylvania Ave NW")
        page.wait_for_timeout(400)
        assert not calls
        box.press("Enter")
        page.locator(".search-note").filter(has_text="Confirm the city").wait_for(timeout=5000)
        assert not page.locator(".place-mark").count()
        box.fill("1601 Pennsylvania Ave NW, Washington DC 20500")
        box.press("Enter")
        page.locator(".search-note").filter(has_text="No matching house").wait_for(timeout=5000)
        box.fill("1600 Pennsylvania Ave NW, Washington DC 20500")
        page.locator("#ask-button").click()
        page.locator(".place-mark-label").filter(has_text="1600 Pennsylvania").wait_for(timeout=10000)
        page.wait_for_function("Math.abs(window.earth.earth.center().lat - 38.8976) < .001", timeout=12000)
        assert len(calls) == 3 and all("suggest" not in params for params in calls)
        assert page.locator("#ask").is_hidden()
        assert "Pennsylvania" not in page.evaluate("localStorage.getItem('panopta.recentPlaces') || ''")
        page.screenshot(path=str(OUT / "glass-address.png"))
    finally:
        page.unroute(places)
        page.unroute(PROVIDERS)
    return "Address lookup waits for submission, confirms incomplete locations and pins a verified building"


@check
def glass_workspace(base, page, ctx):
    page.goto(base + "/?welcome=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    page.locator(".side-a").wait_for()
    page.screenshot(path=str(OUT / "glass.png"))
    page.locator('[data-tab="globe"]').click()
    assert page.locator("#drawer").is_visible() and not page.locator(".side-a").is_visible()
    page.locator("#ask-button").click()
    assert page.locator("#ask").is_visible() and page.locator("#drawer").is_visible()
    page.locator('[data-tab="layers"]').click()
    assert page.locator(".side-a").is_visible() and page.locator("#ask").is_visible()
    page.locator(".ask-close").click()
    page.locator(".workspace-focus").click()
    assert not page.locator(".workspace-dock").is_visible()
    page.locator(".workspace-focus").click()
    assert page.locator(".workspace-dock").is_visible()
    return "Glass dock switches panes and restores clean view"


@check
def visualization_detail(base, page, ctx):
    page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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
            gap = Math.max(gap,C.Cartesian3.distance(line.polyline.positions.getValue()[1],ring.billboard.position));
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
    # The corner mark stands still, curls while a layer that was just switched on is loading, and stops after.
    page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=40000)
    mark = "() => document.querySelector('.brand-mark').currentSrc || document.querySelector('.brand-mark').src"
    assert page.evaluate(mark).endswith("/panopta.svg"), page.evaluate(mark)
    held = []
    pattern = "**/api/v1/layers/earthquakes/features*"
    page.route(pattern, lambda route: held.append(route))
    try:
        page.evaluate("window.earth.layers.setLayer('earthquakes', true)")
        page.wait_for_function(mark + "().endsWith('/panopta-loading.svg')", timeout=5000)
        page.screenshot(path=str(OUT / "corner-mark-loading.jpg"), type="jpeg", quality=85)
        for route in held:
            route.fulfill(json={"type": "FeatureCollection", "features": [], "fetched_at": "2026-12-20T00:00:00Z"})
        page.wait_for_function(mark + "().endsWith('/panopta.svg')", timeout=5000)
    finally:
        page.unroute(pattern)
        page.evaluate("window.earth.layers.setLayer('earthquakes', false)")
    return "Corner mark curls while a switched-on layer loads and stands still after"


@check
def opening_zoom(base, page, ctx):
    page.set_viewport_size({"width": 1440, "height": 900})
    page.goto(base + "/?welcome=0", wait_until="domcontentloaded")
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
    page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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
        def view():
            return page.evaluate("""() => {
              const {earth,space,ring,Cesium:C} = window.earth;
              const cam = earth.viewer.camera;
              const point = ring.billboard.computeScreenSpacePosition(earth.scene);
              return [C.Cartesian3.magnitude(cam.position), Math.atan2(cam.position.x,cam.position.y),
                Math.hypot(point.x-earth.scene.canvas.clientWidth/2, point.y-earth.scene.canvas.clientHeight/2), !!space.riding];
            }""")
        assert page.evaluate("altitudeLine.show && altitudeLine.buffer.count === 2")
        initial = view()
        page.mouse.move(810, 430)
        page.mouse.wheel(0, -400)
        page.wait_for_timeout(700)
        closer = view()
        assert closer[0] < initial[0] and closer[2] < 1, (initial, closer)
        page.mouse.down()
        page.mouse.move(970, 490, steps=12)
        page.mouse.up()
        page.wait_for_timeout(500)
        rotated = view()
        assert abs(rotated[1]-closer[1]) > .01 and rotated[2] < 1 and rotated[3], rotated
        marker = page.locator(".satellite-subpoint.is-below")
        bounds = marker.bounding_box(timeout=3000)
        assert bounds and 0 < bounds["y"] < page.viewport_size["height"] - 70
        page.screenshot(path=str(OUT / "moving-ride.png"))
        page.locator('[data-control="view.zoom-out"]:visible').first.click()
        page.wait_for_timeout(800)
        assert view()[0] > rotated[0]
        page.locator('[data-view="ground"]:visible').first.click()
        page.wait_for_timeout(300)
        assert page.evaluate("window.earth.earth.viewer.camera.pitch < -1.5")
        check_endpoint()
        page.screenshot(path=str(OUT / "satellite-ground.png"))
        page.locator('[data-control="view.tilt-3d"]:visible').first.click()
        page.wait_for_timeout(300)
        assert page.evaluate("window.earth.earth.viewer.camera.pitch > -1")
        check_endpoint()
        page.screenshot(path=str(OUT / "satellite-ground-angled.png"))
        page.locator('[data-view="orbit"]:visible').first.click()
        page.wait_for_timeout(300)
        page.mouse.move(800, 420)
        page.mouse.wheel(130, 0)
        page.wait_for_timeout(300)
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
        assert not page.evaluate("altitudeLine.show")
        assert page.locator(".satellite-subpoint").is_hidden()
        gaps = []
        for _ in range(12):
            page.wait_for_timeout(45)
            gaps.append(view()[2])
        page.screenshot(path=str(OUT / "moving-flight.png"))
        assert max(gaps) < 1, gaps
    finally:
        page.unroute(orbit)
    return "Ride zoom and drag persist and both moving reticles stay centered"


@check
def glass_point_labels(base, page, ctx):
    page.goto(base + "/?welcome=0", wait_until="domcontentloaded")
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
        page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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
        page.goto(base + "/?welcome=0&buildings=0&sidebar=classic", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        assert sidebar.is_visible() and not page.locator("#rail").count()
        page.locator('[data-tab="tools"]').click()
        assert page.get_by_role("menuitem").count() >= 7 and not page.get_by_text("classic", exact=False).count()
    finally:
        page.unroute(feed)
    return "new sidebar turns layers on, switches styles and opacity, zooms into a cluster, and opens for old links to the classic one"


@check
def sidebar_layer_settings_expand_in_place(base, page, ctx):
    feed = "**/api/v1/layers/internet-outages/features*"
    page.route(feed, lambda route: route.fulfill(json={"type": "FeatureCollection", "features": []}))
    try:
        page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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
    page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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
    sidebar.get_by_label("Search layers and topics").fill("alaska statewide")
    sidebar.get_by_role("checkbox", name="Alaska Statewide Imagery (2023)").first.wait_for()
    return f"all {len(listed)} layers sit in {len(topics)} topics, each once, and the category icons jump to them"


@check
def sidebar_layer_info(base, page, ctx):
    page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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

    search.fill("")
    sidebar.locator('[data-topic="satellites"] .side-a-topic-main').click()
    topic = sidebar.locator('[data-topic="satellites"]')
    reference = topic.get_by_role("checkbox", name="NASA ISS engineering telemetry", exact=True)
    assert reference.is_disabled()
    topic.get_by_role("button", name="About NASA ISS engineering telemetry", exact=True).hover()
    assert details.inner_text().strip()
    return "layer info floats above the map on hover and keyboard focus, including for reference entries"


@check
def assistant_grounded_workflow(base, page, ctx):
    """With a scripted AI, an action runs through the dispatcher and its answer goes back to the model. Weather, a walking
    route and an ISS pass, the sources shown with them, a camera that stays, and the provider the person picks."""
    bodies = []
    expected = [78.4867, 17.3850]
    weather = {"type": "FeatureCollection", "fetched_at": "2026-12-17T12:00:00Z", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": expected}, "properties":
         {"title": "Current modeled weather", "subtitle": "2026-12-17T12:00 UTC", "Temperature 2M (°C)": 23}}]}
    patterns = ["**/api/v1/layers/weather/features*", "**/api/v1/places?*", "**/api/v1/routes/foot?*", "**/api/v1/satellites/25544/passes?*",
                PROVIDERS, "**/api/v1/assistant/local", "**/api/v1/assistant/local/warm"]

    def geocode(route):
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(route.request.url).query)["q"][0].lower()
        point = {"hyderabad": expected, "charminar": [78.4747, 17.3616]}.get(query, expected)
        route.fulfill(json=[{"type": "Feature", "geometry": {"type": "Point", "coordinates": point}, "properties": {"title": query.title(), "Kind": "city"}}])

    local = {"state": "ready", "model": "qwen3:4b-instruct"}
    page.route(patterns[4], lambda route: route.fulfill(json={"local": local, "cloud": {"gemini": "test", "openai": "test"}, "preferred_cloud": "gemini",
                                                              "cloud_state": {"gemini": {"state": "ready"}}}))
    page.route(patterns[5], lambda route: route.fulfill(json=local))
    page.route(patterns[6], lambda route: route.fulfill(json={"warm": True, "ms": 1}))
    page.route(patterns[0], lambda route: route.fulfill(json=weather))
    page.route(patterns[1], geocode)
    page.route(patterns[3], lambda route: route.fulfill(json={
        "name": "ISS", "passes": [{"visible": True, "peak": "2026-12-18T04:20:00Z", "peak_elevation": 54, "peak_direction": "NE"}]}))
    page.route(patterns[2], lambda route: route.fulfill(json={
        "geometry": {"type": "LineString", "coordinates": [expected, [78.4747, 17.3616]]},
        "distance_km": 4, "duration_min": 48, "steps": [], "source": "OpenStreetMap test route"}))
    code = script_ai(page, {
        "whats the wether in hyderbad": [("use_capability", {"name": "weather_here", "arguments": {"place": "Hyderabad"}})],
        "walking directions from hyderabad to charminar": [("use_capability", {"name": "navigate", "arguments": {"from": "Hyderabad", "to": "Charminar", "mode": "foot"}})],
        "when is the next visible iss pass over hyderabad": [("use_capability", {"name": "satellite_pass", "arguments": {"place": "Hyderabad", "visible": True}})],
        "which provider is answering": ["Gemini is answering."],
    }, bodies)
    try:
        page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.locator("#ask-button").click()
        ask = page.get_by_role("textbox", name="Ask the globe")
        reply = page.locator(".ask-reply")
        still(page)
        here = "() => { const at = window.earth.earth.center(); return [+at.lat.toFixed(2), +at.lon.toFixed(2)]; }"
        was = page.evaluate(here)
        ask.fill("whats the wether in hyderbad")
        ask.press("Enter")
        reply.get_by_text("23", exact=False).first.wait_for()
        assert bodies[0]["provider"] == "local", bodies[0]
        assert "layers_on" in bodies[0]["messages"][-1]["text"] or "camera" in bodies[0]["messages"][-1]["text"], "the AI is told what is on the map"
        assert page.locator(".ask-evidence a", has_text="Open-Meteo").count() == 1
        page.locator(".ask-code summary").click()
        assert "Use weather here" in page.locator(".ask-steps").inner_text() and "weather_here" in page.locator(".ask-code pre").inner_text()
        page.screenshot(path=str(OUT / "assistant-grounded-weather.jpg"), type="jpeg", quality=85)
        ask.fill("walking directions from hyderabad to charminar")
        ask.press("Enter")
        reply.get_by_text("Route 4 km, about 48 minutes.", exact=True).wait_for()
        assert page.evaluate("window.earth.nav.routeSummary.mode") == "foot"
        ask.fill("when is the next visible iss pass over hyderabad")
        ask.press("Enter")
        reply.get_by_text("54° above the horizon", exact=False).wait_for()
        page.wait_for_timeout(1500)
        assert page.evaluate(here) == was, ("nobody asked for the view to move", was, page.evaluate(here))
        picker = page.get_by_role("combobox", name="Assistant model provider")
        assert picker.input_value() == "local"
        picker.select_option("gemini")
        page.get_by_text("test", exact=True).first.wait_for()
        ask.fill("which provider is answering")
        ask.press("Enter")
        reply.get_by_text("Gemini is answering.", exact=True).wait_for()
        assert bodies[-1]["provider"] == "gemini" and len({body["request"] for body in bodies}) == 4, [body["request"] for body in bodies]
        picker.select_option("local")
        page.evaluate("localStorage.removeItem('panopta.assistant.provider')")
    finally:
        for pattern in [*patterns, code]:
            page.unroute(pattern)
    return "weather, a walking route and an ISS pass each ran as one listed action without moving the view; the sources and the picked provider are right"


@check
def assistant_workspace(base, page, ctx):
    """What the assistant adds to the map can be taken back one at a time or all together, the person's own things stay, and a
    saved result opens from its link with every row."""
    from fixed_globe import STATE, FixedGlobe
    key = "x" * 32
    link = "**/api/v1/selections/" + key
    rows = [{"title": f"FLT{i}", "icao_address": f"{i:06x}", "lat": 20, "lon": 77 + i / 100} for i in range(130)]
    page.route(PROVIDERS, lambda route: route.fulfill(json=CLOUD_TEST))
    page.route(link, lambda route: route.fulfill(json={
        "layer": "flights", "options": {"region": "India"}, "region": "India", "items": rows,
        "matched": len(rows), "fields": {"title": "title", "icao_address": "ICAO address"}}))
    try:
        with FixedGlobe(page):
            page.goto(f"{base}/?welcome=0&buildings=0", wait_until="domcontentloaded")
            # An earlier check may have left earthquakes drawn as clusters, where a highlight is a ring and not a glow.
            page.evaluate("() => localStorage.removeItem('panopta.earth.look')")
            page.reload(wait_until="domcontentloaded")
            page.locator("#splash").wait_for(state="detached", timeout=40000)
            page.evaluate("() => { window.earth.assistant.open(); window.earth.layers.setLayer('airports', true); }")
            page.wait_for_function("() => window.earth.layers.state('airports').features?.length === 4", timeout=20000)
            told = tell(page, ("query_data", {"layer": "earthquakes", "areas": [{"place": "Japan"}], "rank": {"by": "magnitude", "top": 2}}), ("show_results", {"results": ["$1"]}),
                        ("draw", {"title": "Strongest", "marks": [{"type": "marker", "at": ["$1#1"], "color": "orange", "meaning": "The strongest", "label": "M{magnitude}"}]}),
                        ("draw", {"title": "50 km around", "marks": [{"type": "circle", "at": ["$1#1"], "radius_km": 50, "color": "orange", "meaning": "50 km around it"}]}))
            state = page.evaluate(STATE)
            assert len(state["on"]["earthquakes"]) == 2 and state["marks"] == ["Strongest", "50 km around"], (state["marks"], told)
            tell(page, ("remove", {"what": "last_change"}))
            assert page.evaluate(STATE)["marks"] == ["Strongest"], "only the last change goes"
            tell(page, ("remove", {"what": "drawings"}), ("remove", {"what": "results"}))
            state = page.evaluate(STATE)
            assert not state["marks"] and "earthquakes" not in state["on"] and len(state["on"]["airports"]) == 4, state
            page.evaluate("() => window.earth.layers.setLayer('airports', false)")
        page.goto(f"{base}/?welcome=0&c=31,-99,5,0,0#selection={key}", wait_until="domcontentloaded")
        page.wait_for_function("window.earth?.results.current?.items.length === 130")
        assert page.evaluate("window.earth.layers.features('flights').length") == 130
        page.wait_for_function("Math.abs(window.earth.earth.center().lon - 77.65) < 2 && Math.abs(window.earth.earth.center().lat - 20) < 1", timeout=15000)
        page.locator("#splash").wait_for(state="detached")
        page.screenshot(path=str(OUT / "assistant-selection.jpg"), type="jpeg", quality=80)
    finally:
        page.unroute(PROVIDERS)
        page.unroute(link)
    return "drawings came off one at a time and together, the person's layer stayed, and a link opened 130 rows"


@check
def two_countries_are_one_answer(base, page, ctx):
    """"Flights in India and Japan only", on a world whose aircraft are known: both countries together, nothing else, never
    one after the other, then each in its own colour, one taken away and put back, and a search inside what was found."""
    from fixed_globe import ROWS, STATE, WATCH, FixedGlobe, titles
    india, japan, france = (sorted(titles("flights", name)) for name in ("India", "Japan", "France"))
    colors = """() => { const { layers } = window.earth, out = {}; for (const row of layers.features('flights')) {
      const tint = layers.tintOf('flights', `icao_address:${row.properties['ICAO address'].toLowerCase()}`) ?? 'none';
      (out[tint] ??= []).push(row.properties.title); } for (const list of Object.values(out)) list.sort(); return out; }"""
    page.route(PROVIDERS, lambda route: route.fulfill(json=CLOUD_TEST))
    try:
        with FixedGlobe(page) as fixed:
            page.goto(f"{base}/?welcome=0&buildings=0&c=40,-100,6,0,0", wait_until="domcontentloaded")
            page.locator("#splash").wait_for(state="detached", timeout=40000)
            page.evaluate("() => window.earth.assistant.open()")
            page.evaluate(WATCH)
            both = {"layer": "flights", "areas": [{"place": "India"}, {"place": "Japan"}]}
            found, shown = tell(page, ("query_data", both), ("show_results", {"results": ["$1"]}))
            state = page.evaluate(STATE)
            assert sorted(state["on"]["flights"]) == sorted(india + japan) and state["peak"] == {"flights": len(india + japan)}, (shown, state["peak"])
            assert {area["name"]: area["matched"] for area in found["areas"]} == {"India": len(india), "Japan": len(japan)} and not state["marks"], found
            assert page.evaluate("() => window.earth.layers.held('flights').length") == len(india + japan), "what the renderer holds"
            page.wait_for_timeout(600)
            page.screenshot(path=str(OUT / "two-countries.jpg"), type="jpeg", quality=85)
            one = lambda place, **more: ("query_data", {"layer": "flights", "areas": [{"place": place}], **more})
            in_india, in_japan, *_ = tell(page, one("India"), one("Japan"), ("show_results", {"results": ["$1"], "color": "green"}), ("show_results", {"results": ["$2"], "color": "blue", "keep_others": True}))
            painted = page.evaluate(colors)
            assert painted == {"green": india, "blue": japan}, painted
            page.wait_for_timeout(600)
            page.screenshot(path=str(OUT / "two-countries-colours.jpg"), type="jpeg", quality=85)
            tell(page, ("remove", {"what": in_japan["result"]}))
            assert sorted(page.evaluate(STATE)["on"]["flights"]) == india
            tell(page, ("remove", {"what": "last_change"}))
            assert sorted(page.evaluate(STATE)["on"]["flights"]) == sorted(india + japan) and page.evaluate(colors) == painted
            # A search inside an earlier result, shown in its place.
            high = sorted(one["properties"]["title"] for one in ROWS["flights"] if one["properties"]["title"] in india and one["properties"]["Barometric altitude (ft)"] > 30000)
            tell(page, ("query_data", {"layer": "flights", "inside_result": in_india["result"], "filters": [{"field": "barometric_altitude_ft", "op": ">", "value": 30000}]}), ("show_results", {"results": ["$1"]}))
            assert sorted(page.evaluate(STATE)["on"]["flights"]) == high
            # An empty country is a zero beside the other one's number, and a source that is down is neither.
            found, = tell(page, ("query_data", {"layer": "flights", "areas": [{"place": "India"}, {"place": "Iceland"}]}))
            assert {area["name"]: area["matched"] for area in found["areas"]} == {"India": len(india), "Iceland": 0}, found
            fixed.down.add("flights")
            found, = tell(page, ("query_data", both))
            assert "did not answer" in found["failed"], found
            tell(page, ("remove", {"what": "everything"}))
            assert not page.evaluate(STATE)["on"]
    finally:
        page.unroute(PROVIDERS)
    return f"India {len(india)} and Japan {len(japan)} drawn together once; colours, remove, undo, a search inside a result, an empty country and a failed source are right"


@check
def without_ai_only_places_and_switches(base, page, ctx):
    """No AI is ready: Search and Ask find a place or work one layer's switch. Everything else is refused in words, changes
    nothing and reaches no AI, action or geocoder; and words typed now are not kept for an AI that comes later."""
    sent = []
    note = lambda request: sent.append(request.url.split("/api/v1")[1]) if "/api/v1/" in request.url else None
    ai = {"now": NO_AI}
    page.route(PROVIDERS, lambda route: route.fulfill(json=ai["now"]))
    shown = """() => ({ on: window.earth.layers.active().map((st) => st.layer.id).sort(), at: Object.values(window.earth.earth.center()).map((v) => +v.toFixed(3)),
      results: window.earth.results.current?.items.length ?? 0, following: window.earth.air.following?.key ?? null })"""
    beyond = ["show flights in India and Japan only", "turn on earthquakes and fly to Tokyo", "turn on all hazards", "what is the fastest plane", "zoom in", "undo", "follow UAL1",
              "turn on earthquakes in Japan", "<script>alert(1)</script>", '{"steps":[{"do":"undo"}]}', "javascript:alert(1)"]
    page.on("request", note)
    try:
        page.goto(f"{base}/?welcome=0&buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        page.evaluate("localStorage.removeItem('panopta.recentPlaces')")
        page.locator("#ask-button").click()
        panel, reply = page.get_by_role("region", name="Assistant"), page.locator("[data-basic] .ask-note")
        panel.get_by_text("Basic search · Places and layer switches only").first.wait_for()
        box = page.locator("#search-input")
        assert panel.locator(".ask-examples button").count() == 0, "examples only an AI can read"
        page.screenshot(path=str(OUT / "basic-start.jpg"), type="jpeg", quality=85)

        def say(text):
            page.evaluate("() => document.querySelector('[data-basic]')?.remove()")
            box.fill(text)
            box.press("Enter")
            reply.wait_for(timeout=15000)
            return reply.inner_text()
        before = page.evaluate(shown)
        sent.clear()
        for text in beyond:
            assert say(text).startswith("This needs an AI assistant."), (text, reply.inner_text())
            assert box.input_value() == text, "the words stay in the box"
        assert page.evaluate(shown) == before, "something a refused request named was done"
        assert all(path.startswith(("/basic/search", "/assistant/providers")) for path in sent), sent
        page.screenshot(path=str(OUT / "basic-refused.jpg"), type="jpeg", quality=85)
        assert say("turn on Earthquakes") == "Earthquakes worldwide (USGS) switched on.", reply.inner_text()
        assert say("turn on Earthquakes") == "Earthquakes worldwide (USGS) was already switched on."
        page.wait_for_function("() => window.earth.layers.state('earthquakes').selected")
        assert say("turn off earthquakes") == "Earthquakes worldwide (USGS) switched off."
        assert say("Trinidad and Tobago").startswith("Going to Trinidad and Tobago")
        page.wait_for_function("Math.abs(window.earth.earth.center().lat - 10.5) < 2 && Math.abs(window.earth.earth.center().lon + 61.3) < 2", timeout=15000)
        # Two cities of one name are offered, not guessed between.
        still(page)
        was = page.evaluate(shown)["at"]
        assert say("Hyderabad") == "Choose one of these." and page.evaluate(shown)["at"] == was
        assert panel.locator("[data-basic] .ask-examples button").count() >= 2
        page.screenshot(path=str(OUT / "basic-choice.jpg"), type="jpeg", quality=85)
        assert panel.locator(".ask-said").count() == 0, "a basic search is not a conversation"
        page.keyboard.press("Escape")
        # The search box is the same thing: no aircraft, saved view or "Ask" row, and Enter does not guess.
        search, options = page.get_by_role("combobox", name="Search places, flights, layers or coordinates"), page.get_by_role("option")
        search.fill("earthquakes")
        options.filter(has_text="Turn on").first.wait_for()
        assert page.locator("#search-results .is-ask").count() == 0
        page.screenshot(path=str(OUT / "basic-search.jpg"), type="jpeg", quality=85)
        sent.clear()
        search.fill("UAL1 and everything near it")
        search.press("Enter")
        page.locator("#search-results").get_by_text("This needs an AI assistant.", exact=False).wait_for()
        assert all(path.startswith(("/basic/search", "/assistant/providers")) for path in sent), sent
        search.fill("India")
        search.press("Enter")
        page.wait_for_function("Math.abs(window.earth.earth.center().lat - 21.8) < 3 && Math.abs(window.earth.earth.center().lon - 82.7) < 3", timeout=15000)
        # An AI that becomes ready does not run what was typed before it.
        page.locator("#ask-button").click()
        say("show flights in India and Japan only")
        sent.clear()
        ai["now"] = CLOUD_TEST
        page.wait_for_timeout(1600)
        page.evaluate("() => document.querySelector('#search-input, [role=combobox]')?.dispatchEvent(new Event('focus'))")
        page.wait_for_timeout(1500)
        assert not any("/assistant/turn" in path for path in sent), sent
    finally:
        page.remove_listener("request", note)
        page.unroute(PROVIDERS)
    return f"{len(beyond)} requests refused with nothing changed and nothing sent on; a switch, a place and a choice between two cities work"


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
        page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        page.wait_for_function("() => window.earth?.assistant")
        page.evaluate("() => window.earth.assistant.open()")
        told = page.evaluate("() => window.earth.assistant.actions.share_map_control({ on: true })")
        code = told.split("other app: ")[1].split(".")[0]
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
        assert {"query_data", "draw", "move_camera"} <= names and not names & {"run_code", "show_figure"}, names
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
        _, state = do(("show_results", {"results": [five["result"]]}))
        assert state["on"]["flights"] == [one["properties"]["title"] for one in expected[:5]] and state["peak"] == {"flights": 5} and state["camera"] == start, state
        # Marks from another app are the assistant's own, numbered in the order found.
        _, state = do(("draw", {"title": "Fastest", "marks": [{"type": "marker", "at": [five["result"]], "color": "gold", "number": True, "label": "{title} {ground_speed_kt} kt", "meaning": "Fastest near Dallas"}]}))
        assert state["marked"] == state["on"]["flights"], state["marked"]
        page.screenshot(path=str(OUT / "connected-five-fastest.jpg"), type="jpeg", quality=80)
        do(("remove", {"what": "drawings"}))
        # A country is its border, detached islands included, and the earlier place leaves nothing behind.
        (india,), _ = do(find("India"))
        _, state = do(("show_results", {"results": [texas["result"], india["result"]]}))
        assert sorted(state["on"]["flights"]) == sorted(titles("flights", "Texas") + titles("flights", "India")) and state["peak"]["flights"] == inside + 32, state["peak"]
        _, state = do(("show_results", {"results": [india["result"]]}))
        assert sorted(state["on"]["flights"]) == sorted(titles("flights", "India")), state["on"]
        # Two places and a source's own words about what it covers.
        (quakes,), _ = do(("query_data", {"layer": "earthquakes", "areas": [{"place": "Japan"}], "last_hours": 168}))
        (near,), _ = do(("query_data", {"layer": "airports", "areas": [{"result": quakes["result"], "radius_km": 30}]}))
        _, state = do(("show_results", {"results": [quakes["result"], near["result"]]}))
        assert sorted(state["on"]["airports"]) == ["Haneda", "Yao"] and len(state["on"]["earthquakes"]) == 3 and state["peak"]["airports"] == 2 < len(AIRPORTS), state
        # "The second one", followed and let go.
        (slow,), _ = do(find("France", rank={"by": "ground_speed_kt", "order": "asc", "top": 3}, filters=[{"field": "barometric_altitude_ft", "op": ">", "value": 20000}]))
        assert [row["ground_speed_kt"] for row in slow["rows"]] == [250, 260, 270], slow
        _, state = do(("follow", {"result": slow["result"], "item": 2}))
        assert state["following"], state
        _, state = do(("follow", {"stop": True}))
        assert not state["following"]
        # What is in a shape the person drew, counted by type.
        page.evaluate("points => window.earth.director.restore({ app: 'panopta', drawings: [{ id: 'smoke', type: 'area', points, color: '#4fd1ff', label: '' }], shots: [] })", DRAWN)
        (ships,), _ = do(("query_data", {"layer": "vessels", "areas": [{"drawn": True}], "group_by": "Ship type"}))
        counts = json.dumps(ships["groups"])
        assert ships["matched"] == 9 and all(word in counts for word in ("Cargo", "Tanker", "Passenger")), ships
        assert not ships["coverage"]["complete"], "Ships were reported as every ship there is"
        page.evaluate("() => window.earth.director.clearDrawings()")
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
        # Only the listed tools get through, never code or the app's own controls.
        for tool in ("run_code", "script"):
            assert post("/live/run", {"connection": held["connection"], "request_id": f"smoke-bad-{tool}", "calls": [{"tool": tool, "arguments": {}}]})[0] == 422, tool
        # Clearing takes back everything the other app added, and stopping ends its access.
        _, state = do(("remove", {"what": "everything"}))
        assert not state["on"] and not state["marks"], state
        page.evaluate("() => window.earth.assistant.actions.share_map_control({ on: false })")
        status, gone = post("/live/run", {"connection": held["connection"], "request_id": "smoke-after-stop", "calls": [{"tool": "look_at_map", "arguments": {}}]})
        assert status == 410, gone
    return f"{count[0]} commands, {len(ROWS['flights'])} aircraft known, never more drawn than asked for"


@check
def a_full_layer_and_interruptions_survive_the_assistant(base, page, ctx):
    """The aircraft layer the person switched on comes back as it was, and a newer request stops an older one."""
    from fixed_globe import STATE, WATCH, FixedGlobe, ROWS
    page.route(PROVIDERS, lambda route: route.fulfill(json=CLOUD_TEST))
    with FixedGlobe(page) as fixed:
        page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        page.evaluate("() => window.earth.layers.setLayer('flights', true)")
        page.wait_for_function("() => window.earth.layers.state('flights').features?.length > 5000", timeout=30000)
        page.evaluate(WATCH)
        everyone = len(page.evaluate(STATE)["on"]["flights"])
        tell(page, ("query_data", {"layer": "flights", "areas": [{"place": "Dallas", "radius_km": 150}], "rank": {"by": "ground_speed_kt", "top": 5}}), ("show_results", {"results": ["$1"]}))
        assert len(page.evaluate(STATE)["on"]["flights"]) == 5
        page.evaluate("() => window.earth.results.close()")
        page.wait_for_function("(many) => window.earth.layers.state('flights').features?.length >= many", arg=everyone, timeout=30000)
        # How see-through a layer was comes back exactly.
        was = page.evaluate("() => window.earth.layers.opacityOf('flights')")
        tell(page, ("set_layer", {"layer": "flights", "opacity": 0.4}))
        assert page.evaluate("() => window.earth.layers.opacityOf('flights')") == 0.4
        tell(page, ("remove", {"what": "last_change"}))
        assert page.evaluate("() => window.earth.layers.opacityOf('flights')") == was and page.evaluate("() => window.earth.layers.state('flights').selected")
        page.evaluate("() => window.earth.layers.setLayer('flights', false)")
        # More than 5,000 matches: the count is whole even where the list is not.
        told, = tell(page, ("query_data", {"layer": "flights"}))
        distinct = len({one["properties"]["ICAO address"] for one in ROWS["flights"]})
        assert told["matched"] == distinct, told
        # A flight the person takes over is reported as interrupted, not as arrived.
        script = script_ai(page, {"fly to the strongest": [("query_data", {"layer": "earthquakes", "areas": [{"place": "Japan"}], "rank": {"by": "magnitude", "top": 1}}),
                                  ("move_camera", {"result": "$1", "asked_with": "fly to", "those_words_ask": "to go, fly, zoom, turn or look somewhere"})]})
        stopped = page.evaluate("""async () => {
          const { assistant, earth } = window.earth, flying = assistant.ask("fly to the strongest");
          while (!assistant.lastRun?.rounds[1]?.calls.some((call) => call.status === "running")) await new Promise((resolve) => setTimeout(resolve, 20));
          await new Promise((resolve) => setTimeout(resolve, 600));
          earth.viewer.camera.cancelFlight();
          await flying;
          return assistant.lastRun.answer;
        }""")
        page.unroute(script)
        assert "interrupted" in stopped, stopped
        assert fixed.seen
    page.unroute(PROVIDERS)
    return f"{everyone:,} aircraft came back after five; an interrupted flight says so"


@check
def the_assistants_code_is_sealed_off(base, page, ctx):
    """Code the model writes computes, draws its own markers and reaches the map through the listed tools. It cannot reach
    the page, the network or storage; an endless loop is stopped; and a wrong or unlisted request is refused in words."""
    page.route(PROVIDERS, lambda route: route.fulfill(json=CLOUD_TEST))
    try:
        page.goto(f"{base}/?welcome=0&buildings=0&c=35.6762,139.6503,5,0,0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.wait_for_function("() => window.earth.assistant && window.earth.clock")
        policy = page.evaluate("async () => (await fetch('/api/v1/assistant/sandbox.js')).headers.get('content-security-policy')")
        assert "default-src 'none'" in policy, policy
        run = lambda code: tell(page, ("run_code", {"purpose": "a test", "code": code}))[0]
        reach = run("""const seen = {};
          for (const name of ["document", "window", "fetch", "XMLHttpRequest", "WebSocket", "importScripts", "indexedDB", "caches", "navigator", "location", "Worker"]) seen[name] = typeof globalThis[name];
          try { await import("data:text/javascript,export default 1"); seen.import = "ran"; } catch { seen.import = "undefined"; }
          return seen;""")["value"]
        assert set(reach.values()) == {"undefined"}, reach
        # A marker no built-in shape gives: painted by code, put on the map through draw.
        run("""const canvas = panopta.canvas(160, 160), ink = canvas.getContext("2d");
          for (let turn = 0; turn < 12; turn++) { ink.fillStyle = turn % 2 ? "#d55e00" : "#f0e442"; ink.beginPath(); ink.moveTo(80, 80); ink.arc(80, 80, 76, turn * Math.PI / 6, (turn + 1) * Math.PI / 6); ink.fill(); }
          const picture = await panopta.picture(canvas);
          const marks = Array.from({ length: 10 }, (_, at) => ({ type: "marker", at: [`${35.68 + Math.sin(at / 10 * 2 * Math.PI) * 1.5}, ${139.69 + Math.cos(at / 10 * 2 * Math.PI) * 1.8}`], picture, size: 44, color: "orange", meaning: `Wheel ${at + 1}` }));
          return await panopta.draw({ title: "A ring of wheels", marks });""")
        state = page.evaluate("() => { const c = window.earth.assistant.canvas, one = c.get(c.list()[0].id); return [one.markers.length, c.inView(one)]; }")
        assert state == [10, 10], (state, page.evaluate("() => window.earth.assistant.canvas.get('d1').markers.map((mark) => [mark.visible, mark.onScreen])"))
        page.wait_for_timeout(1200)
        page.screenshot(path=str(OUT / "assistant-coded-markers.jpg"), type="jpeg", quality=85)
        assert "endless loop" in run("for (;;) {}")["failed"]
        refused = tell(page, ("use_capability", {"name": "make_coffee"}), ("use_capability", {"name": "constructor"}), ("use_capability", {"name": "set_optics", "arguments": {"mode": "thermal"}}),
                       ("use_capability", {"name": "set_optics", "arguments": {"mode": "flir", "script": "alert(1)"}}), ("use_capability", {"name": "keys.value", "value": "x"}),
                       ("draw", {"title": "x", "marks": [{"type": "marker", "at": ["Tokyo"], "color": "red", "meaning": "x", "svg": "<svg><script>alert(1)"}]}))
        coffee, inherited, choice, argument, key, svg = (one.get("failed") or str(one) for one in refused)
        assert "make_coffee" in coffee and "constructor" in inherited and "flir" in choice and "script" in argument and "yours to do" in key and "svg" in svg, refused
        assert page.evaluate("() => window.earth.optics.mode") == "off"
        tell(page, ("use_capability", {"name": "set_optics", "arguments": {"mode": "flir"}}), ("use_capability", {"name": "globe.seafloor", "value": True}))
        assert page.evaluate("() => [window.earth.optics.mode, document.querySelector('[data-control=\"globe.seafloor\"]').checked]") == ["flir", True]
        tell(page, ("use_capability", {"name": "set_optics", "arguments": {"mode": "off"}}), ("use_capability", {"name": "globe.seafloor", "value": False}))
    finally:
        page.unroute(PROVIDERS)
    return "code has no page, network or storage, drew its own markers, and a loop was stopped; unlisted and wrong requests are refused"


@check
def the_strongest_two_are_marked(base, page, ctx):
    """"Mark the top two earthquakes": both, numbered and labelled, the view unmoved, and a list the keyboard can use."""
    from fixed_globe import STATE, FixedGlobe
    page.route(PROVIDERS, lambda route: route.fulfill(json=CLOUD_TEST))
    try:
        with FixedGlobe(page):
            page.goto(f"{base}/?welcome=0&buildings=0&c=45,150,3,0,0", wait_until="domcontentloaded")
            page.locator("#splash").wait_for(state="detached", timeout=40000)
            page.evaluate("() => window.earth.assistant.open()")
            still(page)
            was = page.evaluate(STATE)["camera"]
            found, drawn = tell(page, ("query_data", {"layer": "earthquakes", "rank": {"by": "magnitude", "top": 2}}),
                                ("draw", {"title": "Two strongest earthquakes", "marks": [{"type": "marker", "at": ["$1"], "color": "#d55e00", "shape": "star", "number": True, "pulse": True, "label": "M{magnitude} {title}", "meaning": "Strongest earthquakes this week"}]}))
            page.wait_for_timeout(2500)
            state = page.evaluate(STATE)
            assert state["marked"] == ["Kamchatka, Russia", "East of Hokkaido, Japan"] and state["camera"] == was and drawn["in_view_now"] == "2 of 2", (state, drawn)
            size = page.evaluate("() => { const c = window.earth.assistant.canvas, one = c.get(c.list()[0].id); return one.markers.map((mark) => [mark.size, mark.billboard.show, mark.label.show]); }")
            assert all(pixels >= 28 and shown and words for pixels, shown, words in size), size
            page.screenshot(path=str(OUT / "assistant-top-two.jpg"), type="jpeg", quality=88)
            entries = page.locator(".ask-drawing .ask-link")
            assert entries.all_inner_texts() == ["1. M7.2 Kamchatka, Russia", "2. M7.1 East of Hokkaido, Japan", "Remove from the map"], entries.all_inner_texts()
            assert "Strongest earthquakes this week, 2" in page.locator("#ask .sr-only[aria-live]").inner_text()
            refused, = tell(page, ("move_camera", {"result": found["result"], "item": 1, "asked_with": "mark", "those_words_ask": "to show, mark, draw, find or compare things"}))
            assert "does not ask" in refused["failed"] or "did not say" in refused["failed"], refused
            assert page.evaluate(STATE)["camera"] == was
            entries.nth(1).focus()
            page.keyboard.press("Enter")
            page.wait_for_function("() => Math.abs(window.earth.earth.center().lat - 42) < 1", timeout=15000)
            entries.last.click()
            assert page.evaluate(STATE)["marks"] == [] and page.locator(".ask-drawing").count() == 0
    finally:
        page.unroute(PROVIDERS)
    return "both marked with a number, a label and a star of 28 pixels or more; the view moved only for the person's own key press"


@check
def satellites_mean_every_satellite(base, page, ctx):
    """"Satellites over the USA" reads every satellite list, not only the one that used to be called Satellites."""
    from fixed_globe import STATE
    page.route(PROVIDERS, lambda route: route.fulfill(json=CLOUD_TEST))
    try:
        page.goto(f"{base}/?welcome=0&buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=40000)
        page.evaluate("() => window.earth.assistant.open()")
        still(page)
        was = page.evaluate(STATE)["camera"]
        found, shown = tell(page, ("query_data", {"layer": "all-satellites", "areas": [{"place": "United States"}], "group_by": "source_layer"}), ("show_results", {"results": ["$1"]}))
        assert not found.get("failed"), found
        state = page.evaluate(STATE)
        drawn = {layer: len(rows) for layer, rows in state["on"].items()}
        assert found["examined"] > 10000 and found["matched"] > 100 and len(drawn) >= 4 and sum(drawn.values()) == found["matched"], (found["examined"], found["matched"], drawn)
        assert state["camera"] == was
        page.wait_for_timeout(1500)
        page.screenshot(path=str(OUT / "assistant-satellites-usa.jpg"), type="jpeg", quality=85)
        groups = page.evaluate("() => { const { catalog } = window.earth.layers, sats = catalog.filter((layer) => layer.category === 'Satellites'); return [sats.map((layer) => layer.name), [...new Set(catalog.map((layer) => layer.category))]]; }")
        assert not {name.lower() for name in groups[0]} & {name.lower() for name in groups[1]}, groups
    finally:
        page.unroute(PROVIDERS)
    return f"{found['matched']} of {found['examined']:,} satellites over the USA, from {len(drawn)} lists; no layer shares its heading's name"


@check
def agent_understands_misspellings(base, page, ctx):
    """The real local AI, no script: misspelled requests become steps that change the right things."""
    state = page.request.post(f"{base}/api/v1/assistant/local").json().get("state")
    if state != "ready":
        return f"SKIP (local AI is {state})"
    page.goto(f"{base}/?welcome=0&c=48.8566,2.3522,11,0,0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=30000)
    page.wait_for_function("() => window.earth.assistant && window.earth.clock")
    result = page.evaluate("""async () => {
      const { assistant, clock, earth } = window.earth;
      assistant.open();
      const on = (id) => document.querySelector(`[data-control="${id}"]`)?.checked;
      const runs = [];
      for (const said of ['turn on the see flor and show fps countr', 'hide the labls', 'play time 60 times fastr']) {
        await assistant.ask(said);
        runs.push({ said, answer: assistant.lastRun.answer, ms: assistant.lastRun.timings.total });
      }
      const after = { sea: on('globe.seafloor'), fps: on('globe.frame-rate'), labels: earth.placeNames, rate: clock.rate };
      for (const [control, value] of [["globe.seafloor", false], ["globe.frame-rate", false], ["view.labels", true]]) await assistant.operate({ control, value });
      clock.setRate?.(1);
      return { runs, after };
    }""")
    page.screenshot(path=str(OUT / "agent-misspellings.jpg"), type="jpeg", quality=80)
    assert result["after"] == {"sea": True, "fps": True, "labels": False, "rate": 60}, (result["after"], result)
    return "; ".join(f"“{run['said']}” {run['ms'] / 1000:.1f} s" for run in result["runs"])


@check
def every_visit_starts_with_nothing_on(base, page, ctx):
    """What an earlier visit switched on stays off until asked for, and a highlight goes with the layer it was on."""
    from fixed_globe import FixedGlobe
    on = "() => window.earth.layers.active().map((st) => st.layer.id)"
    try:
        with FixedGlobe(page):
            page.goto(f"{base}/?welcome=0&buildings=0", wait_until="domcontentloaded")
            page.evaluate("""() => { localStorage.setItem('panopta:smart-layers', '1'); localStorage.setItem('panopta.sonar', JSON.stringify({ on: true, settings: {} })); }""")
            page.reload(wait_until="domcontentloaded")
            page.locator("#splash").wait_for(state="detached", timeout=40000)
            page.wait_for_timeout(3500)  # Smart layers used to act about a second after the view settled.
            assert page.evaluate(on) == [] and not page.evaluate("() => window.earth.smart.enabled || document.body.classList.contains('sonar-on')")
            assert page.locator("aside.side-a input:checked").count() == 0
            page.screenshot(path=str(OUT / "starts-empty.jpg"), type="jpeg", quality=80)
            page.evaluate("() => window.earth.assistant.open()")
            page.route(PROVIDERS, lambda route: route.fulfill(json=CLOUD_TEST))
            tell(page, ("query_data", {"layer": "flights", "areas": [{"place": "India"}, {"place": "Japan"}]}), ("show_results", {"results": ["$1"]}))
            page.evaluate("() => window.earth.assistant.actions.spotlight({ match: 'FLT', layer: 'flights' })")
            pill = page.locator('[data-control="spotlight.clear"]')
            assert page.evaluate("() => window.earth.layers.spotlight?.count") == 42 and pill.is_visible()
            page.evaluate("() => window.earth.layers.setLayer('flights', false)")
            assert page.evaluate("() => window.earth.layers.spotlight") is None and not pill.is_visible()
    finally:
        page.unroute(PROVIDERS)
        page.evaluate("() => { localStorage.removeItem('panopta:smart-layers'); localStorage.removeItem('panopta.sonar'); }")
    return "Smart layers and the radar sweep of an earlier visit stay off, no switch is on, and a highlight leaves with its layer"


@check
def assistant_exact_requests(base, page, ctx):
    """"Show me X" shows only X: the search is answered here, so the check does not depend on what is live."""
    find, relay, providers, quakes = "**/api/v1/assistant/find", "**/api/v1/media/hls?*", PROVIDERS, "**/api/v1/layers/earthquakes/features*"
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
    page.route(providers, lambda route: route.fulfill(json=CLOUD_TEST))
    show = lambda **args: [("use_capability", {"name": "show_on_map", "arguments": args, "go_there": True})]
    code = script_ai(page, {"show me cameras in maryland": show(what="cameras", region="maryland"),
                            "show me harbor view": show(what="cameras", name="harbor view"), "show me bridge 98": show(what="cameras", name="bridge 98"),
                            "show me flights from usa to india": show(what="flights", **{"from": "usa", "to": "india"}),
                            "only the air india ones": show(match="air india", refine=True)})
    page.route(quakes, lambda route: route.fulfill(json={"features": [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [79.0, 18.0]},
                                                                      "properties": {"title": "Test quake", "Magnitude": 5}}], "fetched_at": "2026-12-17T00:00:00Z"}))
    state = """() => Object.fromEntries(window.earth.layers.active().map((st) => [st.layer.id, (st.filter ? st.features.filter(st.filter) : st.features ?? []).map((f) => f.properties.title).sort()]))"""
    try:
        page.goto(base + "/?welcome=0&buildings=0&layers=earthquakes", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.locator("#ask-button").click()
        reply, card = page.locator(".ask-reply"), page.locator(".info-panel")

        def say(line, expected):
            # The first question is typed in the bar; the open conversation then has its own box.
            ask = page.locator("#ask-input" if page.locator("#ask-input").is_visible() else "#search-input")
            ask.fill(line)
            ask.press("Enter")
            if page.locator("#ask-input").is_hidden():
                page.locator(".ask-history").click()
            reply.get_by_text(expected).first.wait_for(timeout=20000)

        say("show me cameras in maryland", "Found 3: Cameras in Maryland.")
        assert plans[-1] == {"what": "cameras", "region": "maryland"}
        assert page.evaluate(state) == {"maryland-cameras": ["Bridge 6", "Harbour View", "Tunnel"]}, "only the cameras asked for are on the globe"
        page.wait_for_function("Math.abs(window.earth.earth.center().lon + 76.85) < 1.5", timeout=15000)
        with page.expect_request(relay):
            say("show me harbor view", "Opening Harbour View, live from United States.")
        card.get_by_role("heading", name="Harbour View", exact=True).wait_for()
        assert set(playback) == {source} and page.evaluate(state) == {"maryland-cameras": ["Harbour View"]}
        page.wait_for_function("Math.abs(window.earth.earth.center().lon + 76.5) < 0.2", timeout=15000)
        page.screenshot(path=str(OUT / "exact-camera.jpg"), type="jpeg", quality=85)
        say("show me bridge 98", "no camera called")
        assert page.evaluate(state) == {"earthquakes": ["Test quake"]}, "with nothing found, the earlier layers are back"
        say("show me flights from usa to india", "Found 3: Flights from usa to india.")
        assert plans[-1] == {"what": "flights", "from": "usa", "to": "india"}
        assert page.evaluate(state) == {"flights": ["AIC102", "AIC126", "UAL48"]}
        page.wait_for_timeout(3500)
        page.screenshot(path=str(OUT / "exact-flights.jpg"), type="jpeg", quality=85)
        say("only the air india ones", "Found 2: Flights by Air India.")
        assert plans[-1] == {"match": "air india", "within": "Flights from usa to india"}
        assert page.evaluate(state) == {"flights": ["AIC102", "AIC126"]}
        page.get_by_role("button", name="Close results and show everything").click()
        page.wait_for_function("window.earth.layers.state('earthquakes').status === 'ok'", timeout=10000)
        assert page.evaluate(state) == {"earthquakes": ["Test quake"]}
    finally:
        for pattern in [find, relay, providers, quakes, code]:
            page.unroute(pattern)
    return "a place's cameras, one camera, flights between two countries and a follow-up each show only their matches; closing brings the earlier layers back"


@check
def search_and_assistant_panel(base, page, ctx):
    # One search box finds places, layers and flights, remembers places, and hands requests to the assistant,
    # which keeps the whole conversation beside the sidebar.
    places = "**/api/v1/places?*"
    def answer(route, request):
        time.sleep(0.4)
        route.fulfill(json={"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [-122.107, 42.942]},
            "properties": {"title": "Crater Lake", "subtitle": "Volcanogenic lake · US", "Zoom": 12}}]})
    page.route(places, answer)
    page.route(PROVIDERS, lambda route: route.fulfill(json=CLOUD_TEST))
    code = script_ai(page, {"how deep is that lake?": ["It is 594 m deep."],
                            "earthquakes near crater lake": [("set_layer", {"layer": "earthquakes", "on": True})]})
    try:
        page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        page.evaluate("localStorage.removeItem('panopta.recentPlaces')")
        box, rows = page.get_by_role("combobox", name="Search places, flights, layers or coordinates"), page.get_by_role("option")
        # Enter straight after typing waits for the place instead of asking or flying to whatever is on top.
        box.fill("crater lake")
        box.press("Enter")
        page.wait_for_function("window.earth.earth.center().lat > 42", timeout=15000)
        assert page.locator("#ask").is_hidden()
        box.fill("")
        box.click()
        assert "Crater Lake" in rows.first.inner_text()
        page.wait_for_timeout(200)
        # The list lies over the sidebar, not under it.
        assert page.evaluate("""() => { const r = document.querySelector('#search-results button').getBoundingClientRect();
          return Boolean(document.elementFromPoint(r.left + 30, r.top + 15).closest('#search-results')); }""")
        page.screenshot(path=str(OUT / "search-open.jpg"), type="jpeg", quality=85)
        box.fill("earthquakes")
        box.press("ArrowDown")
        box.press("ArrowUp")
        assert rows.first.get_attribute("aria-selected") == "true"
        # Nothing reads the words: a result that is not named by them ("Crater Lake" for a misspelt landmark)
        # leaves the first row to the assistant, which reads anything.
        box.fill("efiel twr")
        page.wait_for_function("document.querySelector('#search-results .is-ask')")
        assert rows.first.locator(".search-hint").inner_text() == "Ask" and "Crater Lake" in rows.nth(1).inner_text()
        box.fill("how deep is that lake?")
        page.wait_for_function("document.querySelector('#search-results .is-ask')")
        assert rows.first.locator(".search-hint").inner_text() == "Ask"
        box.press("Enter")
        panel = page.get_by_role("region", name="Assistant")
        panel.locator(".ask-reply").get_by_text("It is 594 m deep.").wait_for()
        # The answer stands in the bar; a click on it clears the bar for the next question.
        panel.locator(".ask-thread").click()
        assert page.evaluate("document.body.classList.contains('ask-typing')")
        ask_box = page.locator("#search-input")
        ask_box.fill("earthquakes near crater lake")
        ask_box.press("Enter")
        page.wait_for_function("window.earth.layers.state('earthquakes').selected")
        assert page.locator("#ask-input").is_hidden()
        assert panel.locator(".ask-past").first.is_hidden()
        row = """() => [...document.querySelectorAll('#ask .ask-head h2, #ask .ask-head > button:not([hidden])')]
          .map((node) => { const r = node.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; })"""
        compact_row = page.evaluate(row)
        panel.locator(".ask-history").click()
        assert panel.locator(".ask-said").all_inner_texts() == ["how deep is that lake?", "earthquakes near crater lake"]
        assert panel.locator(".ask-past").all_inner_texts() == ["It is 594 m deep."]
        # The details open under the same row: the mark and the buttons stay where they were, and a follow-up can be typed.
        assert page.evaluate(row) == compact_row, (compact_row, page.evaluate(row))
        assert page.locator("#ask-input").is_visible()
        panel.locator(".ask-history").click()
        page.screenshot(path=str(OUT / "assistant-panel.jpg"), type="jpeg", quality=85)
        # A new conversation can also start from the details.
        panel.locator(".ask-history").click()
        panel.get_by_role("button", name="New conversation").click()
        assert panel.locator(".ask-said").count() == 0 and panel.locator(".ask-examples button").first.is_visible()
        page.keyboard.press("Escape")
        assert page.locator("#ask").is_hidden()
        page.evaluate("window.earth.layers.setLayer('earthquakes', false)")
        # Ending a voice conversation is the AI's call too: an action, not a list of phrases.
        assert page.evaluate("window.earth.assistant.actions.stop_listening()") == "Nothing was listening."
    finally:
        page.unroute(places)
        page.unroute(code)
        page.unroute(PROVIDERS)
    return "search waits for places, puts the assistant first unless a row is named by the words, and lies over the sidebar; requests open a conversation under the same bar"


@check
def sidebar_has_every_control(base, page, ctx):
    # What is not a layer is in the new sidebar too: simulated traffic, moving wind, the sky, a receiver.
    page.goto(base + "/?welcome=0&buildings=0&c=48.8606,2.3376,16,0,40", wait_until="domcontentloaded")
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
    for words, label in (("traffic sim", "Traffic simulation"), ("wind and radar", "Moving wind and radar loop"), ("sun, moon", "Sun, Moon and planets"),
                         ("watchlists", "Near-Earth watchlists"), ("street view", "Google Street View"), ("receiver", "Your own aircraft receiver")):
        search.fill(words)
        row = sidebar.locator('[data-topic^="tool-"]').filter(has_text=label)
        row.locator(".side-a-topic-main").click()
        assert row.locator(".side-a-panel").inner_text().strip(), label
    return "traffic runs from its switch under Travel and transport; wind, sky, watchlists, Street View and the receiver are listed and open"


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
        page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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
        page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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
        page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
        page.locator("#splash").wait_for(state="detached", timeout=30000)
        satellites = page.locator('[data-topic="satellites"]')
        master = satellites.get_by_role("checkbox", name="Show Satellites and space stations")
        master.check()
        choices = satellites.locator(".side-a-members input:enabled")
        assert choices.count() >= 10
        assert choices.count() == satellites.locator(".side-a-members input:enabled:checked").count()
        assert satellites.get_by_role("checkbox", name="Other working satellites", exact=True).is_checked()
        assert satellites.get_by_role("button", name="Turn all off", exact=True).is_visible()
        assert satellites.get_by_role("checkbox", name="NASA ISS engineering telemetry", exact=True).is_disabled()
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
        page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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


def dark_pixels(page, clip):
    """How many nearly black pixels a part of the page shows."""
    return page.evaluate("""async (png) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
        const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
        g.drawImage(image, 0, 0);
        const { data } = g.getImageData(0, 0, image.width, image.height);
        let dark = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] < 210) dark++;
        return dark; }""", base64.b64encode(page.screenshot(clip=clip)).decode())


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
        page.goto(base + "/?welcome=0&buildings=0", wait_until="domcontentloaded")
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
                    shown = dark_pixels(page, spot)
                    page.evaluate("""() => { const { earth, layers } = window.earth;
                        for (const text of layers.state('global-volcanoes').agg.labels) text.show = false; earth.scene.requestRender(); }""")
                    page.wait_for_timeout(300)
                    hidden = dark_pixels(page, spot)
                    assert shown > hidden + 15, ("count not visible", height, shown, hidden)
        page.evaluate("window.earth.layers.setLayer('global-volcanoes', false)")
        assert page.evaluate("!window.earth.layers.state('global-volcanoes')?.agg")
    finally:
        page.unroute(feed)
    return f"width over height on screen: {ratios}"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:4173")  # the dev server binds 127.0.0.1; "localhost" may resolve to ::1, another app
    parser.add_argument("--only", nargs="*", help="substrings of check names to run")
    parser.add_argument("--skip", nargs="*", default=[], help="exact check names to leave out")
    options = parser.parse_args()
    results = []
    OUT.mkdir(exist_ok=True)
    status, info = api(options.base, "/api/v1/assistant")
    ctx = {"assistant": status == 200 and bool((info or {}).get("available", (info or {}).get("provider")))}
    failures = 0
    stretch_timeouts(TIMEOUT_SCALE)
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, executable_path=chromium(), args=ARGS)
        errors = []

        def fresh():
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            # The first-run missions dialog would cover other checks; first_run_missions replays it with ?welcome=1.
            page.add_init_script("try { localStorage.setItem('panopta.firstRun.hide', '1'); } catch {}")
            page.on("pageerror", lambda error: errors.append(str(error)))
            return page
        page = fresh()
        for fn in CHECKS:
            if options.only and not any(word in fn.__name__ for word in options.only):
                continue
            if fn.__name__ in options.skip:
                continue
            started = time.monotonic()
            try:
                note = fn(options.base, page, ctx)
                print(f"PASS  {fn.__name__}: {note}", flush=True)
                results.append((fn.__name__, True, str(note), time.monotonic() - started))
            except Exception as error:  # noqa: BLE001 - report every failure and carry on
                failures += 1
                print(f"FAIL  {fn.__name__}: {str(error)[:300]}", flush=True)
                results.append((fn.__name__, False, str(error)[:300], time.monotonic() - started))
                # A check that stopped halfway leaves a resized window, reduced motion or faked answers behind, and
                # the checks after it would fail for that. They start again on a page like the first one.
                page.close()
                page = fresh()
                page.goto(options.base, wait_until="domcontentloaded")
                page.wait_for_function("() => window.earth?.assistant && window.earth.layers.states.length > 0", timeout=60000)
        if errors:
            failures += 1
            print(f"FAIL  page errors: {errors[:3]}")
            results.append(("page errors", False, "; ".join(errors[:3])[:300], 0.0))
        browser.close()
    report(results)
    sys.exit(1 if failures else 0)


def report(results):
    """On GitHub Actions: an annotation per failure and a results table in the job summary."""
    if os.environ.get("GITHUB_ACTIONS") != "true":
        return
    one_line = lambda text: " ".join(text.split()).replace("|", "\\|")
    for name, ok, note, _ in results:
        if not ok:
            print(f"::error title=Smoke check {name} failed::{one_line(note)}")
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        passed = sum(ok for _, ok, _, _ in results)
        lines = [f"### Smoke checks: {passed} of {len(results)} passed", "", "| | Check | Result | Seconds |", "|---|---|---|---|"]
        lines += [f"| {'✅' if ok else '❌'} | {name} | {one_line(note)[:160]} | {seconds:.0f} |" for name, ok, note, seconds in results]
        with open(summary, "a", encoding="utf-8") as out:
            out.write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
