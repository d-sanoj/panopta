"""Measure Panopta's performance in a real browser and record a baseline.

Startup (three cold samples), cold activation of chosen layers, and a few heavier scenes. For each:
time to ready, frames drawn per second while the camera turns and while it rests, and the JS heap.
The globe renders on demand, so the at-rest rate is the number of frames it still draws when
nothing changes: lower is better there; while moving, higher is better (capped at 60).

The server must be running (http://localhost:4173). Then:

    uv run --with playwright==1.58.0 python scripts/perf.py            # print the tables
    uv run --with playwright==1.58.0 python scripts/perf.py --write    # also rewrite docs/PERFORMANCE.md

The numbers depend on the machine, the GPU path and the upstream feeds at that moment; compare runs on
the same machine. Results are also saved to scripts/out/perf.json.
Measurement approach adapted from God's Eye View's docs/PERFORMANCE.md and scripts/qa-perf.mjs (MIT).
"""

import argparse
import json
import platform
import statistics
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from smoke import ARGS, OUT, chromium  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
DOC = ROOT / "docs" / "PERFORMANCE.md"
VIEWPORT = {"width": 1440, "height": 900}
WINDOW_S = 5

LAYERS = [
    ("flights", "Aircraft"), ("baltic-ais", "Baltic AIS vessels"), ("earthquakes", "Earthquakes"), ("satellites", "Satellites"),
    ("live-radio", "Live radio"), ("london-cameras", "London road cameras"), ("power-plants", "Power plants"),
    ("ghostmaps-iran-kinetic", "GhostMaps: Iran kinetic events"), ("library-epa-superfund-sites", "Library: EPA Superfund"),
]

SCENES = [
    ("Sonar sweep over aircraft", "flights", "window.earth.sonar.set(true)", "window.earth.sonar.set(false)"),
    ("Shaded relief (Mapterhorn)", "library-mapterhorn-terrain", None, None),
    ("Noto scene pack", None, "window.earth.director.openPack('noto-2024')", "window.earth.director.packs.clear()"),
    ("Thermal optics", None, "window.earth.optics.set('thermal')", "window.earth.optics.set('off')"),
]

# Counts frames Cesium actually draws, and turns the camera for a while.
PROBE = """
window.__perf = { frames: 0 };
window.__perfHook = () => { window.__perf.frames += 1; };
"""


def frames_per_second(page, moving):
    page.evaluate("""() => {
      const scene = window.earth.earth.viewer.scene;
      window.__perf ??= { frames: 0 };
      if (!window.__perfHooked) { scene.postRender.addEventListener(() => { window.__perf.frames += 1; }); window.__perfHooked = true; }
      window.__perf.frames = 0;
    }""")
    if moving:
        page.evaluate(f"""() => {{
          const camera = window.earth.earth.viewer.camera, until = performance.now() + {WINDOW_S * 1000};
          const turn = () => {{ if (performance.now() > until) return; camera.rotateRight(0.004); requestAnimationFrame(turn); }};
          turn();
        }}""")
    page.wait_for_timeout(WINDOW_S * 1000)
    return round(page.evaluate("window.__perf.frames") / WINDOW_S, 1)


def heap_mib(page):
    used = page.evaluate("performance.memory?.usedJSHeapSize ?? null")
    return round(used / 1048576, 1) if used else None


def settle(page, timeout_s=30):
    """Wait until the globe's tiles have loaded (or time out) and report how long that took."""
    started = time.perf_counter()
    try:
        page.wait_for_function("window.earth?.earth?.viewer?.scene?.globe?.tilesLoaded === true", timeout=timeout_s * 1000)
    except Exception:  # noqa: BLE001 - a slow tile server: report the timeout instead of failing the run
        pass
    return round((time.perf_counter() - started) * 1000)


def startup(browser, base):
    context = browser.new_context(viewport=VIEWPORT)
    context.add_init_script("try { localStorage.setItem('panopta.firstRun.hide', '1'); localStorage.removeItem('panopta.sonar'); } catch {}")
    page = context.new_page()
    page.add_init_script(PROBE)
    client = context.new_cdp_session(page)
    client.send("Network.setCacheDisabled", {"cacheDisabled": True})
    started = time.perf_counter()
    page.goto(f"{base}/?welcome=0", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=60000)
    ready = round((time.perf_counter() - started) * 1000)
    settled = ready + settle(page)
    load = page.evaluate("Math.round(performance.getEntriesByType('navigation')[0]?.loadEventEnd ?? 0)")
    stages = page.evaluate("window.earth.boot?.timings ?? {}")
    result = {"ready_ms": ready, "settled_ms": settled, "load_ms": load, "stages": stages,
              "fps_motion": frames_per_second(page, True), "fps_rest": frames_per_second(page, False), "heap_mib": heap_mib(page)}
    context.close()
    return result


def fresh_page(browser, base, query=""):
    context = browser.new_context(viewport=VIEWPORT)
    context.add_init_script("try { localStorage.setItem('panopta.firstRun.hide', '1'); localStorage.removeItem('panopta.sonar'); } catch {}")
    page = context.new_page()
    page.goto(f"{base}/?welcome=0{query}", wait_until="domcontentloaded")
    page.locator("#splash").wait_for(state="detached", timeout=60000)
    settle(page)
    return context, page


def activate(browser, base, layer_id):
    context, page = fresh_page(browser, base)
    try:
        started = time.perf_counter()
        page.evaluate(f"window.earth.layers.setLayer({json.dumps(layer_id)}, true)")
        page.wait_for_function(f"""() => {{ const st = window.earth.layers.state({json.dumps(layer_id)});
          return st && ['ok', 'stale', 'error', 'zoom'].includes(st.status); }}""", timeout=120000)
        elapsed = round((time.perf_counter() - started) * 1000)
        state = page.evaluate(f"(() => {{ const st = window.earth.layers.state({json.dumps(layer_id)}); return {{ status: st.status, count: st.features?.length ?? null, error: st.error ?? null }}; }})()")
        page.wait_for_timeout(1500)
        return {"ms": elapsed, **state, "fps_motion": frames_per_second(page, True), "fps_rest": frames_per_second(page, False), "heap_mib": heap_mib(page)}
    except Exception as error:  # noqa: BLE001
        return {"ms": None, "status": "timeout", "count": None, "error": str(error).splitlines()[0][:120]}
    finally:
        context.close()


def scene(browser, base, layer_id, start, stop):
    context, page = fresh_page(browser, base, f"&layers={layer_id}&c=46.4,8.6,8,0,0" if layer_id == "library-mapterhorn-terrain" else (f"&layers={layer_id}" if layer_id else ""))
    try:
        if layer_id:
            page.wait_for_function(f"['ok','stale'].includes(window.earth.layers.state({json.dumps(layer_id)})?.status)", timeout=90000)
        if start:
            page.evaluate(f"() => {{ {start}; }}")
        page.wait_for_timeout(3000)
        result = {"fps_motion": frames_per_second(page, True), "fps_rest": frames_per_second(page, False), "heap_mib": heap_mib(page)}
        if stop:
            page.evaluate(f"() => {{ {stop}; }}")
        return result
    except Exception as error:  # noqa: BLE001
        return {"error": str(error).splitlines()[0][:120]}
    finally:
        context.close()


def fmt(value, unit=""):
    if value is None:
        return "–"
    return f"{value:,}{unit}" if isinstance(value, int) else f"{value:g}{unit}"


def tables(results):
    lines = ["## Startup", "", "| Sample | App ready | Tiles settled | Load event | Moving / rest FPS | JS heap |",
             "| ---: | ---: | ---: | ---: | ---: | ---: |"]
    for i, row in enumerate(results["startup"], 1):
        lines.append(f"| {i} | {fmt(row['ready_ms'], ' ms')} | {fmt(row['settled_ms'], ' ms')} | {fmt(row['load_ms'], ' ms')} | "
                     f"{fmt(row['fps_motion'])} / {fmt(row['fps_rest'])} | {fmt(row['heap_mib'], ' MiB')} |")
    median = lambda key: statistics.median([r[key] for r in results["startup"] if r[key] is not None])  # noqa: E731
    lines.append(f"| Median | {fmt(round(median('ready_ms')), ' ms')} | {fmt(round(median('settled_ms')), ' ms')} | "
                 f"{fmt(round(median('load_ms')), ' ms')} | {fmt(median('fps_motion'))} / {fmt(median('fps_rest'))} | {fmt(median('heap_mib'), ' MiB')} |")
    stages = results["startup"][-1].get("stages") or {}
    if stages:
        lines += ["", "Boot stages in the last sample (`window.earth.boot.timings`): "
                  + ", ".join(f"{name} {ms:,} ms" for name, ms in stages.items()) + "."]
    lines += ["", "## Cold layer activation", "", "| Layer | Activation | Features | Status | Moving / rest FPS | JS heap |",
              "| --- | ---: | ---: | --- | ---: | ---: |"]
    for name, row in results["layers"]:
        status = row["status"] + (f" ({row['error']})" if row.get("error") else "")
        lines.append(f"| {name} | {fmt(row['ms'], ' ms')} | {fmt(row['count'])} | {status} | "
                     f"{fmt(row.get('fps_motion'))} / {fmt(row.get('fps_rest'))} | {fmt(row.get('heap_mib'), ' MiB')} |")
    lines += ["", "## Scenes", "", "| Scene | Moving / rest FPS | JS heap |", "| --- | ---: | ---: |"]
    for name, row in results["scenes"]:
        lines.append(f"| {name} | {fmt(row.get('fps_motion'))} / {fmt(row.get('fps_rest'))} | {fmt(row.get('heap_mib'), ' MiB')} |"
                     if "error" not in row else f"| {name} | failed: {row['error']} | – |")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", default="http://localhost:4173")
    parser.add_argument("--write", action="store_true", help="rewrite docs/PERFORMANCE.md with this run")
    parser.add_argument("--samples", type=int, default=3)
    options = parser.parse_args()
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, executable_path=chromium(), args=ARGS)
        version = browser.version
        results = {"captured": datetime.now(UTC).isoformat(timespec="seconds"), "browser": f"Chromium {version}",
                   "machine": f"{platform.system()} {platform.release()} ({platform.machine()})", "viewport": VIEWPORT,
                   "startup": [], "layers": [], "scenes": []}
        for _ in range(options.samples):
            results["startup"].append(startup(browser, options.base))
            print("startup", results["startup"][-1], flush=True)
        for layer_id, name in LAYERS:
            results["layers"].append((name, activate(browser, options.base, layer_id)))
            print("layer", name, results["layers"][-1][1], flush=True)
        for name, layer_id, start, stop in SCENES:
            results["scenes"].append((name, scene(browser, options.base, layer_id, start, stop)))
            print("scene", name, results["scenes"][-1][1], flush=True)
        browser.close()

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "perf.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    body = tables(results)
    print("\n" + body)
    if options.write:
        DOC.write_text(DOC_HEAD.format(**results, viewport_text=f"{VIEWPORT['width']} × {VIEWPORT['height']}", window=WINDOW_S)
                       + body + "\n" + DOC_TAIL, encoding="utf-8")
        print(f"\nWrote {DOC.relative_to(ROOT)}")


DOC_HEAD = """# Performance baseline

One run of `scripts/perf.py` on the development machine. It's a reference for comparing changes on the same
machine, not a hardware requirement. Feeds change minute to minute, so feature counts and activation times
move with the upstreams as well as with the code.

| Setting | Value |
| --- | --- |
| Captured | {captured} |
| Browser | {browser}, headless, `--use-angle=metal --enable-gpu` |
| Machine | {machine} |
| Viewport | {viewport_text} at device pixel ratio 1 |
| Sample window | {window} s of camera turning, then {window} s at rest |
| Startup | browser cache disabled, fresh profile each sample |

How to read it:
- **App ready** is when the loading screen goes.
- **Tiles settled** is when the first globe tiles have finished loading.
- **Moving FPS** counts frames drawn while the camera turns (60 is the cap).
- **Rest FPS** counts frames still drawn when nothing changes. The globe renders on demand, so this
  should be near 0 unless something on screen animates (moving aircraft, the sonar sweep).
- **JS heap** is Chromium's used JavaScript heap at the end of the sample.

"""

DOC_TAIL = """
## Rerun

With the server running:

```sh
uv run --with playwright==1.58.0 python scripts/perf.py --write
```

The raw numbers are saved to `scripts/out/perf.json`. To measure a new layer or scene, add it to `LAYERS` or
`SCENES` at the top of the script. Method adapted from God's Eye View's performance baseline (MIT).
"""


if __name__ == "__main__":
    main()
