"""The 36 building blocks drawn once each with what the live sources say now, the way a connected app would use them.
block_examples.py has the same blocks on made-up rows, which never change; this one finds what only real data does:
missing fields, thousands of rows, shapes over the date line. Run it with

    uv run --with playwright==1.58.0 python scripts/live_blocks.py [block ...]

against a running server. Pictures go to scripts/out/live-blocks/. A source that does not answer is told as that, never as a pass."""

import json
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))

# name: (tool, arguments, which of its results). Each is asked once, and only when a chosen block needs it.
FOUND = {
    "quakes": ("query_data", {"layer": "earthquakes", "last_hours": 168}, None),
    "fires": ("query_data", {"layer": "active-fires"}, None),
    "plants": ("query_data", {"layer": "power-plants", "areas": ["Japan"], "rank": {"by": "capacity_mw", "top": 40}}, None),
    "airports": ("query_data", {"layer": "airports", "areas": ["Japan"]}, None),
    "planes": ("query_data", {"layer": "all-aircraft", "areas": ["Japan"]}, None),
    "cables": ("query_data", {"layer": "submarine-cables"}, None),
    "satellites": ("query_data", {"layer": "all-satellites"}, None),
    "iss": ("query_data", {"layer": "iss"}, None),
    "lightning": ("query_data", {"layer": "goes-lightning"}, None),
    "ash": ("query_data", {"layer": "sigmets", "filters": [{"field": "hazard", "op": "contains", "value": "ash"}]}, None),
    "ways": ("flight_paths", {"from": "India", "to": "Japan"}, "paths"),
    "flying": ("flight_paths", {"from": "India", "to": "Japan"}, "in_the_air"),
    "quake": ("earthquake", {"place": "Turkey", "when": "2023-02-06"}, "quake"),
    "shaking": ("earthquake", {"place": "Turkey", "when": "2023-02-06"}, "shaking_field"),
    "towns": ("earthquake", {"place": "Turkey", "when": "2023-02-06"}, "towns"),
    "aftershocks": ("earthquake", {"place": "Turkey", "when": "2023-02-06"}, "aftershocks"),
    "track": ("disaster", {"kind": "storm", "name": "Milton", "when": "2024"}, "track"),
    "flood": ("disaster", {"kind": "flood"}, "area"),
    "weather": ("weather_field", {"place": "Europe"}, "field"),
    "rain": ("run_query", {"title": "Where airports report rain or snow", "code": """const rows = await q.layer("metar", {areas: [{place: "Seattle", radius_km: 700}]});
const wet = rows.map((row) => ({...row, amount: ({"-": 1, "+": 4})[/ ([-+]?)(?:SH|TS|FZ)?(?:RA|DZ|SN)/.exec(row.subtitle)?.[1]] ?? (/ (?:SH|TS|FZ)?(?:RA|DZ|SN)/.test(row.subtitle) ? 2 : 0)}));
return {id: await q.save(wet.filter((row) => row.amount), {name: "Rain and snow at airports"})};"""}, None),
    # What one search cannot give is worked out first, as an app would: power by fuel for each country, and where it rains.
    "power": ("run_query", {"title": "Power by country and fuel", "code": """const plants = await q.layer("power-plants"), sums = {};
for (const country of ["France", "Germany", "Spain", "Italy", "Poland", "Turkey", "Sweden", "Ukraine"]) {
  const row = sums[country] = {title: country, coal: 0, gas: 0, nuclear: 0, hydro: 0, total: 0};
  for (const plant of plants) if (plant.subtitle.endsWith(country)) { row.total += plant.capacity_mw; const fuel = plant.fuel.toLowerCase(); if (fuel in row) row[fuel] += plant.capacity_mw; }
  const area = await q.area(country); row.lon = area.lon; row.lat = area.lat; for (const key of ["coal", "gas", "nuclear", "hydro", "total"]) row[key] = Math.round(row[key]); }
return {id: await q.save(Object.values(sums), {name: "Power by country", units: {total: "MW"}})};"""}, None),
}

JAPAN, WIDE, WORLD = (137, 36, 3000), (100, 28, 9000), (20, 20, 60000)
EUROPE, TURKEY, GULF = (12, 48, 4500), (37, 37.3, 1500), (-86, 25, 3500)
ROWS = "const rows = await map.rows(DATA.%s);\n"
# The strongest quake of the week, and a camera over it: where that is changes from day to day.
STRONGEST = ROWS % "quakes" + "const strongest = [...rows].sort((a, b) => b.magnitude - a.magnitude);\n"
FIELD = "const [temperature, pressure, wind] = (await map.rows(DATA.weather)).map((row) => row.grid);\n"

# block: (where the camera is: lon, lat, height in km; the code)
LIVE = {
    "heat": ((20, 5, 9000), ROWS % "fires" + "return (await map.heat(rows, {value: 'fire_radiative_power_mw'})).legend"),
    "contours": (EUROPE, FIELD + "await map.contours(pressure, {every: 4, unit: 'hPa'})"),
    "columns": ((20, 5, 9000), ROWS % "fires" + "await map.columns(rows, {cell_km: 250})"),
    "raise": (EUROPE, ROWS % "power" + "await map.raise(rows.map((row) => ({name: row.title, value: row.total})), {value: 'value'})"),
    "spotlight": (WIDE, "await map.spotlight(['India', 'Japan'], {})"),
    "nearest": (JAPAN, ROWS % "airports" + "await map.nearest(rows, {inside: 'Japan'})"),
    "flow": (EUROPE, FIELD + "await map.flow(wind, {speed: 'true'})"),
    "routes": (WIDE, ROWS % "ways" + "const live = await map.rows(DATA.flying, {live: true}); await map.routes(rows, {live})"),
    "trails": (JAPAN, ROWS % "planes" + "await map.trails(rows, {minutes: 40, most: 30})"),
    "ribbons": (WIDE, ROWS % "ways" + "const amounts = Object.keys(rows[0]).filter((key) => rows.some((row) => typeof row[key] === 'number' && /flights/i.test(key))); await map.ribbons(rows, {value: amounts[0]}); return amounts"),
    "wave": (TURKEY, ROWS % "quake" + "const towns = await map.rows(DATA.towns); await map.wave(rows[0], {towns: towns.slice(0, 40)})"),
    "storm": (GULF, ROWS % "track" + "await map.storm(rows, {forecast: 'forecast'})"),
    "shells": (WORLD, ROWS % "satellites" + "await map.shells(rows, {})"),
    "orbit": (WORLD, "const rows = await map.rows(DATA.iss, {live: true}); await map.orbit(rows, {loops: 1})"),
    "beams": (JAPAN, ROWS % "plants" + "await map.beams(rows, {value: 'capacity_mw', most: 12})"),
    "below": ("strongest", STRONGEST + "const near = strongest.filter((row) => Math.hypot((row.lon - strongest[0].lon) * Math.cos(row.lat / 57.3), row.lat - strongest[0].lat) < 12); await map.below(near, {depth: 'depth_km'})"),
    "cloud": ("ash", ROWS % "ash" + "await map.cloud(rows, {from_ft: 0, to_ft: 18000})"),
    "dome": (JAPAN, ROWS % "airports" + "await map.dome(rows.slice(0, 4), {radius_km: 200})"),
    "reach": (JAPAN, ROWS % "airports" + "const plants = await map.rows(DATA.plants); await map.reach(rows.slice(0, 5), {km: 100, find: plants})"),
    "links": ((-20, 35, 9000), ROWS % "cables" + "await map.links(rows, {})"),
    "timeline": (TURKEY, ROWS % "aftershocks" + "await map.timeline(rows, {field: 'event_time', value: 'magnitude'})"),
    # Two halves of the same week: before and after are both measured.
    "swipe": ("strongest", ROWS % "quakes" + """const times = rows.map((row) => Date.parse(row.event_time)).sort((a, b) => a - b), middle = times[times.length >> 1];
const early = rows.filter((row) => Date.parse(row.event_time) < middle), late = rows.filter((row) => Date.parse(row.event_time) >= middle);
await map.swipe(map.density(early, {radius_km: 300}), map.density(late, {radius_km: 300}), {names: ['First half of the week', 'Second half']})"""),
    "front": ("flood", ROWS % "flood" + "await map.front(rows, {by: 'as_of_utc'})"),
    "cone": (GULF, ROWS % "track" + "await map.cone(rows, {forecast: 'forecast'})"),
    "labels": ("strongest", STRONGEST + "await map.labels(strongest, {most: 8, by: 'magnitude'})"),
    "chart": (EUROPE, ROWS % "power" + "await map.chart(rows, {bars: ['coal', 'gas', 'nuclear', 'hydro'], unit: 'MW'})"),
    "rings": (EUROPE, ROWS % "power" + "await map.rings(rows, {parts: ['coal', 'gas', 'nuclear', 'hydro']})"),
    "clusters": ((20, 5, 9000), ROWS % "fires" + "await map.clusters(rows, {})"),
    "model": ("plane", ROWS % "planes" + "await map.model(rows.sort((a, b) => (b.barometric_altitude_ft ?? 0) - (a.barometric_altitude_ft ?? 0)), {})"),
    "tour": (WIDE, STRONGEST + "await map.tour(strongest.slice(0, 3).map((row) => ({title: row.title, text: `Magnitude ${row.magnitude}`, lon: row.lon, lat: row.lat, height_km: 900})))"),
    "daylight": (WORLD, "await map.daylight({time: 'now'})"),
    "landscape": (TURKEY, "const [row] = await map.rows(DATA.shaking); await map.landscape(row.grid, {height_km: 80})"),
    "water": ((5, 52.2, 500), "return (await map.water({level_m: 2, bbox: [3.5, 51.3, 6.5, 53.4]})).note"),
    "slice": ("strongest", STRONGEST + "const {lon} = strongest[0]; await map.slice({from: Math.max(-180, lon - 12), to: Math.min(180, lon + 12), rows})"),
    "strikes": ((-75, -5, 9000), ROWS % "lightning" + "await map.strikes(rows, {minutes: 60})"),
    "weather": ((-121, 47.5, 1500), ROWS % "rain" + "await map.weather(rows, {kind: 'rain', value: 'amount'})"),
}
# Where the camera goes when the place is in the data: (which result, height in km, what makes a row the one to look at).
OVER = {"strongest": ("quakes", 3500, "row.magnitude"), "ash": ("ash", 300, "Math.max(...row.geometry.coordinates.flat(9).filter((_, at) => at % 2)) - Math.min(...row.geometry.coordinates.flat(9).filter((_, at) => at % 2))"), "flood": ("flood", 900, "0"), "plane": ("planes", 40, "row.barometric_altitude_ft ?? 0")}

# What has height is looked at from the side, and what plays gets the time to have shown most of it.
TILTED = {"columns": -50, "raise": -50, "beams": -35, "below": -30, "cloud": -40, "dome": -35, "landscape": -35, "model": -25, "weather": -35, "routes": -55}
LATER = {"strikes": 14000, "front": 5000, "storm": 5000, "timeline": 6000}


def _over(page, name, found, tell):
    """The camera of a block whose place is in the data itself: over that row, or a corner of its shape."""
    of, high, most = OVER[name]
    (got,) = tell(page, ("run_code", {"title": "Where", "legend": [], "code": f"""const rows = await map.rows({json.dumps(found[of])}), high = (row) => {most};
const row = rows.reduce((best, row) => (high(row) > high(best) ? row : best)), flat = row.geometry?.coordinates?.flat(9) ?? [];
return [row.lon ?? flat[0], row.lat ?? flat[1]];"""}))
    tell(page, ("remove", {"what": "drawings"}))
    if "failed" in got:
        raise LookupError(f"nothing to look at in {of}: {got['failed'][:120]}")
    lon, lat = got["returned"]
    return lon, lat, high


def draw(page, names, folder, tell):
    """Draw these blocks one after another. {name: {"ok", "said", "fps", "drawn", "rows"}}"""
    found, down, told = {}, {}, {}

    def data(name):
        if name in found or name in down:
            return
        tool, arguments, part = FOUND[name]
        same = [one for one, call in FOUND.items() if call[:2] == (tool, arguments)]  # one search can give several results
        (got,) = tell(page, (tool, arguments))
        for one in same:
            of = FOUND[one][2]
            result = got.get("returned", {}).get("id") if tool == "run_query" else got.get("result") if of is None else ((got.get("results") or got).get(of) or {}).get("result")
            if result and got.get("matched") != 0:
                found[one] = result
            else:
                down[one] = got.get("failed") or json.dumps(got.get("error") or "nothing is there right now")[:200]

    for name in names:
        where, code = LIVE[name]
        needs = [one for one in FOUND if f"DATA.{one})" in code or f"DATA.{one}," in code] + ([OVER[where][0]] if isinstance(where, str) else [])
        for one in needs:
            data(one)
        missing = {one: down[one] for one in needs if one in down}
        if missing:
            told[name] = {"ok": None, "said": f"no data: {missing}"}
            continue
        try:
            lon, lat, high = _over(page, where, found, tell) if isinstance(where, str) else where
        except LookupError as error:
            told[name] = {"ok": None, "said": str(error)}
            continue
        page.evaluate("""([lon, lat, km, pitch, up]) => { const { Cesium: C, earth: { viewer: { camera } } } = window.earth;
            camera.lookAt(C.Cartesian3.fromDegrees(lon, lat, up), new C.HeadingPitchRange(0, C.Math.toRadians(pitch), km * 1000)); camera.lookAtTransform(C.Matrix4.IDENTITY); }""", [lon, lat, high, TILTED.get(name, -90), 10000 if name == "model" else 0])  # an aircraft is looked at where it flies
        started = time.monotonic()
        (made,) = tell(page, ("run_code", {"title": name, "code": f"const DATA = {json.dumps({one: found[one] for one in needs})};\n{code}", "legend": []}))
        if "failed" in made or "error" in made:
            told[name] = {"ok": False, "said": str(made.get("failed") or made.get("error"))[:300]}
            continue
        took = time.monotonic() - started
        page.wait_for_timeout(LATER.get(name, 2500))  # what arrives or grows has arrived
        page.screenshot(path=str(folder / f"{name}.jpg"), type="jpeg", quality=80)
        measured = page.evaluate("([drawings, results]) => window.earth.control.visuals.measure({ drawings, results })", [[made["drawing"]], [found[one] for one in needs]])
        stopped = [one["stopped"] for one in page.evaluate("() => window.earth.control.visuals.list()") if one.get("stopped")]
        bad = stopped or measured.get("blank") or measured.get("error")
        told[name] = {"ok": not bad, "said": str(stopped or measured.get("error") or ("nothing is seen" if bad else ""))[:300], "fps": measured.get("fps"), "painted": measured.get("painted"), "drawn": measured.get("drawn"), "took": round(took, 1), "returned": made.get("returned")}
        tell(page, ("remove", {"what": "drawings"}))
    return told


def main():
    import subprocess

    import smoke
    from playwright.sync_api import sync_playwright
    alone, names = "--one" in sys.argv, [name for name in sys.argv[1:] if name in LIVE] or list(LIVE)
    folder = smoke.OUT / "live-blocks"
    folder.mkdir(parents=True, exist_ok=True)
    if not alone and len(names) > 6:  # three browsers side by side; a frame rate below 30 is measured again by itself
        parts = [subprocess.Popen([sys.executable, __file__, "--one", *names[at::3]], stdout=subprocess.PIPE, text=True) for at in range(3)]
        told = {}
        for lines in [part.communicate()[0].splitlines() for part in parts]:
            told |= json.loads(lines[-1]) if lines else {}
        again = [name for name, one in told.items() if one.get("fps") is not None and one["fps"] < 30]
        if again:
            told |= json.loads(subprocess.run([sys.executable, __file__, "--one", *again], capture_output=True, text=True).stdout.splitlines()[-1])
    else:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, executable_path=smoke.chromium(), args=[*smoke.ARGS, "--site-per-process"])
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.goto("http://127.0.0.1:4173")
            page.locator("#splash").wait_for(state="detached", timeout=60000)
            page.wait_for_function("() => window.earth?.control && window.earth.connect")
            told = draw(page, names, folder, smoke.tell)
            browser.close()
        if alone:
            print(json.dumps(told))
            return 0
    for name in names:
        one = told.setdefault(name, {"ok": False, "said": "the browser stopped before this one"})
        print(f"{'ok  ' if one['ok'] else 'none' if one['ok'] is None else 'FAIL'} {name:<10} fps {one.get('fps')}  stands out {one.get('painted')}  drawn {json.dumps(one.get('drawn'))}  {one['said'] or json.dumps(one.get('returned'))[:120]}")
    good = [name for name in names if told[name]["ok"] and (told[name].get("fps") or 0) >= 30]
    print(f"{len(good)} of {len(names)} drawn with live data at 30 frames a second or more")
    return 0 if len(good) + sum(told[name]["ok"] is None for name in names) == len(names) else 1


if __name__ == "__main__":
    sys.exit(main())
