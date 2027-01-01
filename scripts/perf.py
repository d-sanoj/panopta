"""How fast Panopta is in a real browser on this computer: its start, single layers and a few heavy scenes.

    uv run --with playwright==1.58.0 python scripts/perf.py [--write] [--base URL] [--samples N]

The server must be running, and nothing else heavy should be: the numbers are of this computer, for comparing before and
after a change. Prints Markdown tables and saves scripts/out/perf.json; --write also writes docs/PERFORMANCE.md.
"""

import argparse
import json
import platform
import statistics
import sys
from datetime import UTC, datetime
from pathlib import Path

from playwright.sync_api import Error as BrowserError
from playwright.sync_api import sync_playwright
from smoke import ARGS, OUT, chromium

DOCUMENT = Path(__file__).parents[1] / "docs" / "PERFORMANCE.md"
VIEWPORT = {"width": 1440, "height": 900}
START_SECONDS, LAYER_SECONDS = 90, 60
TURN_SECONDS, REST_SECONDS, SETTLE_SECONDS = 4, 3, 30

FAR = {"lon": 8, "lat": 47, "range": 6_000_000, "pitch": -90}
CITY = {"lon": -0.12, "lat": 51.5, "range": 30_000, "pitch": -45}
# Layer and the view it is measured from: one that lies over its data, at a height where it draws.
LAYERS = {
    "flights": FAR,
    "baltic-ais": {"lon": 22, "lat": 59.5, "range": 900_000, "pitch": -90},
    "earthquakes": {"lon": 140, "lat": 20, "range": 12_000_000, "pitch": -90},
    "satellites": {"lon": 0, "lat": 20, "range": 25_000_000, "pitch": -90},
    "live-radio": FAR,
    "london-cameras": CITY,
    "power-plants": FAR,
    "ghostmaps-iran-kinetic": {"lon": 51, "lat": 33, "range": 2_500_000, "pitch": -90},
    "library-superfund-sites": {"lon": -95, "lat": 38, "range": 5_000_000, "pitch": -90},
}
# Name, view, the layer it needs or None, and what turns the scene itself on and off again.
SCENES = [
    ("Sonar over aircraft", FAR, "flights", "sonar.set(true)", "sonar.set(false)"),
    ("Shaded relief", {"lon": 8.6, "lat": 46.4, "range": 60_000, "pitch": -45}, "library-world-relief", None, None),
    ("Thermal optics", CITY, None, "optics.set('thermal')", "optics.set('off')"),
]

FINISHED = ("ok", "stale", "error", "zoom")
WAIT_LAYER = """async ([id, seconds, finished]) => {
  const { layers } = window.earth, from = performance.now();
  layers.setLayer(id, true);
  let state;
  do {
    await new Promise((done) => setTimeout(done, 20));
    state = layers.state(id);
  } while (!finished.includes(state?.status) && performance.now() - from < seconds * 1000);
  return { ms: Math.round(performance.now() - from), status: finished.includes(state?.status) ? state.status : "no answer",
           count: state?.count ?? state?.features?.length ?? null, error: state?.error ? String(state.error) : null };
}"""
# Turning on the spot draws everything anew without asking for new places. What counts is the time from one drawn frame to
# the next, so a globe that skips frames shows long ones.
TURN = """async (seconds) => {
  const { scene, camera } = window.earth.earth.viewer, gaps = [];
  let last = 0;
  const stop = scene.postRender.addEventListener(() => {
    const now = performance.now();
    if (last) gaps.push(now - last);
    last = now;
  });
  const until = performance.now() + seconds * 1000;
  while (performance.now() < until) {
    camera.twistRight(0.004);
    scene.requestRender();
    await new Promise(requestAnimationFrame);
  }
  stop();
  return gaps;
}"""
REST = """async (seconds) => {
  let frames = 0;
  const stop = window.earth.earth.viewer.scene.postRender.addEventListener(() => { frames += 1; });
  await new Promise((done) => setTimeout(done, seconds * 1000));
  stop();
  return frames / seconds;
}"""


def open_globe(browser, base):
    """A page of a new profile with an empty cache, the globe on it ready, and how long that took."""
    context = browser.new_context(viewport=VIEWPORT)
    page = context.new_page()
    tools = context.new_cdp_session(page)
    tools.send("Network.enable")
    tools.send("Network.setCacheDisabled", {"cacheDisabled": True})
    page.goto(base, wait_until="commit")
    clock = "Math.round(performance.now())"  # since the page began to load
    page.locator("#splash").wait_for(state="detached", timeout=START_SECONDS * 1000)
    ready = page.evaluate(clock)
    settled = page.evaluate(clock) if settle(page, START_SECONDS) else None
    return page, tools, {"ready": ready, "settled": settled, "stages": page.evaluate("window.earth.boot?.timings ?? {}")}


def settle(page, seconds=SETTLE_SECONDS):
    """Whether the ground's tiles all arrived in time. A slow tile server is no reason to stop."""
    try:
        page.wait_for_function("window.earth?.earth.globe.tilesLoaded", timeout=seconds * 1000)
        return True
    except BrowserError:
        return False


def view_from(page, view):
    page.evaluate("(view) => window.earth.earth.flyTo({ heading: 0, ...view, duration: 0 })", view)
    page.wait_for_timeout(300)  # the globe asks for the new view's tiles with its next frame
    settle(page)


def quantile(values, share):
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(len(ordered) * share))]


def drawing(page, tools):
    """Smoothness while turning, frames drawn at rest, and memory, of what is on the globe now."""
    settle(page)
    gaps = page.evaluate(TURN, TURN_SECONDS)
    settle(page)
    rest = page.evaluate(REST, REST_SECONDS)
    tools.send("HeapProfiler.collectGarbage")
    heap = tools.send("Runtime.getHeapUsage")["usedSize"]
    return {"median": round(statistics.median(gaps), 1) if gaps else None, "p95": round(quantile(gaps, 0.95), 1) if gaps else None,
            "rest": round(rest, 1), "heap": round(heap / 1e6)}


def measured(name, work):
    """What the work returns with its name, or the name and why it failed: one broken layer does not end the run."""
    print(f"  {name}", file=sys.stderr)
    try:
        return {"name": name, **work()}
    except BrowserError as error:
        return {"name": name, "error": error.message.splitlines()[0]}


def measure_layer(page, tools, layer, view):
    view_from(page, view)
    try:
        answer = page.evaluate(WAIT_LAYER, [layer, LAYER_SECONDS, FINISHED])
        return answer | drawing(page, tools)
    finally:
        page.evaluate("(id) => window.earth.layers.setLayer(id, false)", layer)


def measure_scene(page, tools, view, layer, on, off):
    view_from(page, view)
    try:
        if layer:
            page.evaluate(WAIT_LAYER, [layer, LAYER_SECONDS, FINISHED])
        if on:
            page.evaluate(f"async () => {{ await window.earth.{on}; }}")
        return drawing(page, tools)
    finally:
        if off:
            page.evaluate(f"async () => {{ await window.earth.{off}; }}")
        if layer:
            page.evaluate("(id) => window.earth.layers.setLayer(id, false)", layer)


def table(columns, rows):
    """A Markdown table of rows of values; None is a dash."""
    def line(cells):
        return "| " + " | ".join("-" if cell is None else str(cell).replace("|", "/") for cell in cells) + " |"
    return "\n".join([line(columns), line(["---"] + ["---:"] * (len(columns) - 1)), *map(line, rows)])


def report(result):
    drawn = ("median", "p95", "rest", "heap")
    heads = ["Frame, median ms", "Frame, 95 % ms", "Frames/s at rest", "Memory, MB"]
    starts = [[f"Start {number}", start.get("ready"), start.get("settled"), start.get("error")
               or ", ".join(f"{stage} {ms}" for stage, ms in start["stages"].items())]
              for number, start in enumerate(result["starts"], 1)]
    layers = [[row["name"], row.get("ms"), row.get("status", "failed"), row.get("count"), *map(row.get, drawn), row.get("error")]
              for row in result["layers"]]
    scenes = [[row["name"], *map(row.get, drawn), row.get("error")] for row in result["scenes"]]
    return "\n\n".join([
        "## Cold start", table(["", "Ready, ms", "Ground settled, ms", "Stages, ms"], starts),
        "## Layers", table(["Layer", "Answer, ms", "Status", "Things", *heads, "Trouble"], layers),
        "## Scenes", table(["Scene", *heads, "Trouble"], scenes)])


def document(result):
    return f"""# Performance

Measured {result["measured"][:10]} on {result["computer"]} with `scripts/perf.py`, which writes this file (`--write`).
The numbers are of one computer and one network: compare them with a run on the same one, before and after a change.

- **Ready** is when the splash is gone, **Ground settled** when every tile of the first view is there. Each start has a new
  profile and no cache.
- **Answer** is the time from switching a layer on to its data or its message. It includes the source's own time on a server
  that has nothing cached yet, so a second run is often faster. The status `zoom` means the layer waits for a closer view.
- **Frame** is the time between two drawn frames while the camera turns: 16.7 ms is 60 a second. The median tells how it
  usually feels, the 95 % value how bad the stutters are.
- **Frames/s at rest** should be near 0: the globe draws only when something changes. Things that move keep it higher.
- **Memory** is the page's JavaScript memory after a clean-up, without what the graphics card holds.

{report(result)}
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base", default="http://localhost:4173")
    parser.add_argument("--samples", type=int, default=3, help="cold starts to measure (3)")
    parser.add_argument("--write", action="store_true", help="also write docs/PERFORMANCE.md")
    options = parser.parse_args()
    samples = max(1, options.samples)
    result = {"measured": datetime.now(UTC).isoformat(timespec="seconds"), "computer": f"{platform.system()} {platform.machine()}",
              "starts": [], "layers": [], "scenes": []}
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, executable_path=chromium(), args=ARGS)
        page = tools = None
        for number in range(samples):
            if page:
                page.context.close()
                page = None

            def start():
                nonlocal page, tools
                page, tools, times = open_globe(browser, options.base)
                return times
            result["starts"].append(measured(f"start {number + 1}", start))
        if page is None:
            browser.close()
            sys.exit(f"The globe did not start at {options.base}: {result['starts'][-1]['error']}")
        # The last start's page serves for the rest: its globe is as fresh as any.
        result["scenes"].append(measured("Globe alone", lambda: view_from(page, FAR) or drawing(page, tools)))
        for layer, view in LAYERS.items():
            result["layers"].append(measured(layer, lambda layer=layer, view=view: measure_layer(page, tools, layer, view)))
        for name, *scene in SCENES:
            result["scenes"].append(measured(name, lambda scene=scene: measure_scene(page, tools, *scene)))
        browser.close()
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "perf.json").write_text(json.dumps(result, indent=2) + "\n")
    print(report(result))
    if options.write:
        DOCUMENT.write_text(document(result))


if __name__ == "__main__":
    main()
