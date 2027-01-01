"""What Panopta gives for the 100 questions, end to end on the open map: is the data there, does the picture hold, is the
answer accepted. Run it after every change to a tool, a block or a rule, against a running server:

    uv run --with playwright==1.58.0 python scripts/score_live.py [question id ...]

No AI takes part. Each question is read the way its author wrote it down, and answered with the finding tool and the form
that belong to it, so this scores Panopta and not how well an app reads a sentence (scripts/score.py does the layers).
Every step goes through the live connection and its gates, as an app's would. When a gate sends the form back, the forms it
names are tried, as an app would.

data     something was found, or the source itself says that there is nothing now
visual   the map drew it, measured it and had nothing to correct
answer   passed the last gate, with every number traced to a result

"not there" means that a provider did not answer or needs a key: not a pass, and counted apart from what Panopta got wrong.
Pictures and the whole table go to scripts/out/questions/."""

import json
from pathlib import Path
import re
import subprocess
import sys
import threading
import time

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]

from app.services import meanings  # noqa: E402
import score  # noqa: E402

FORMS = {"comet trails": "trails", "live routes": "routes", "shock wave": "wave", "heat field": "heat", "smart labels": "labels", "hex columns": "columns", "orbit shells": "shells", "orbit tracks": "orbit",
         "spreading front": "front", "spinning storm": "storm", "flow particles": "flow", "raised countries": "raise", "light beams": "beams", "share rings": "rings", "mini charts": "chart", "reach rings": "reach",
         "below the ground": "below", "coverage dome": "dome", "link web": "links", "before and after": "swipe", "earth slice": "slice", "ash cloud": "cloud", "day and night": "daylight",
         "nearest zones": "nearest", "lightning": "strikes", "relief": "landscape", "spotlight": "spotlight"}
# What drawing a result with a block needs beyond its rows. `rows` and `row` are there; an option names a field that is.
CODE = {"slice": "await map.slice({from: Math.max(-180, rows[0].lon - 12), to: Math.min(180, rows[0].lon + 12), rows})", "chart": "await map.chart(rows, {bars: Object.keys(rows[0]).filter((name) => typeof rows[0][name] === 'number' && !['lon', 'lat', 'height', 'layer'].includes(name)).slice(0, 4)})",
        "rings": "await map.rings([{lon: rows[0].lon, lat: rows[0].lat, title: 'All', parts: Object.fromEntries(GROUPS.map((one) => [one.value, one.count]))}], {parts: 'parts'}); map.shows(rows)",
        "wave": "await map.wave(rows.reduce((a, b) => (a.magnitude > b.magnitude ? a : b)), {}); await map.reach(rows, {})", "flow": "await map.flow(rows.find((row) => row.grid?.u).grid, {speed: 'true'})",
        "contours": "await map.contours(rows[0].grid, {})", "landscape": "await map.landscape(rows[0].grid, {})", "weather": "await map.weather(rows, {})",
        "raise": "const most = Object.fromEntries(GROUPS.map((one) => [one.value, one.count])); if (!GROUPS.length) for (const row of rows) most[row.title] = Math.max(most[row.title] ?? 0, NUMBER(row)); await map.raise(Object.entries(most).map(([name, value]) => ({name, value})), {value: 'value'}); map.shows(rows)",
        "spotlight": "await map.spotlight(rows, {})", "daylight": "await map.daylight({time: 'now'}); await map.labels(rows, {most: 8})", "labels": "await map.labels(rows, {most: 8})", "beams": "await map.beams(rows, {most: rows.length})",
        "own": """map.frame(({ctx, project, touch}) => { for (const row of rows) { if (row.lon == null) continue; const at = project(row.lon, row.lat, row.height); if (!at.front) continue;
  ctx.beginPath(); ctx.arc(at.x, at.y, 6, 0, 7); ctx.fillStyle = "#f2c14d"; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = "#101010"; ctx.stroke(); touch(row, {x: at.x, y: at.y, radius: 9}); } })""",
        "area": "map.frame(({ctx, trace, touch}) => { for (const row of rows) { const {area, edge} = trace(row.geometry); ctx.fillStyle = 'rgba(242, 193, 77, 0.35)'; ctx.fill(area, 'evenodd'); ctx.strokeStyle = '#f2c14d'; ctx.lineWidth = 1.5; ctx.stroke(edge); touch(row, area); touch(row, edge, 8); } })"}

near = lambda place, km=300: {"areas": [{"place": place, "radius_km": km}]}  # noqa: E731
inside = lambda *places: {"areas": list(places)}  # noqa: E731
rank = lambda by, top=10, order="desc": {"rank": {"by": by, "top": top, "order": order}}  # noqa: E731
only = lambda field, op, value: {"filters": [{"field": field, "op": op, "value": value}]}  # noqa: E731
Q = lambda layer, **more: ("query_data", {"layer": layer, **more})  # noqa: E731
DO = lambda name, value=None, **arguments: ("use_capability", {"name": name, **({"arguments": arguments} if arguments else {}), **({"value": value} if value is not None else {})})  # noqa: E731
JOIN = lambda title, code: ("run_query", {"title": title, "code": code})  # noqa: E731
CRACKS = """const plates = await q.layer("tectonic-plate-boundaries"), spots = plates.flatMap((line) => (line.geometry.type === "LineString" ? [line.geometry.coordinates] : line.geometry.coordinates).flat().map(([lon, lat]) => ({lon, lat, title: line.title})));
const rows = q.nearest(%s, spots).map(({row, km}) => ({...row, km_to_the_edge: Math.round(km)})).filter((row) => row.km_to_the_edge < %d);
return {many: rows.length, id: await q.save(rows, {name: "%s", units: {km_to_the_edge: "km"}})};"""

# question id: the calls that answer it. The last finding one is drawn, or the part of it named after it.
STEPS = {
    "zoom-in": [("move_camera", {"motion": "zoom_in", "asked_with": "zoom in", "those_words_ask": "to go, fly, zoom, turn or look somewhere"})],
    "go-to-paris": [("move_camera", {"place": "Paris", "view": "city", "asked_with": "take me to Paris", "those_words_ask": "to go, fly, zoom, turn or look somewhere"})],
    "whole-earth": [("move_camera", {"motion": "whole_earth", "asked_with": "show the whole Earth", "those_words_ask": "to go, fly, zoom, turn or look somewhere"})],
    "undo": [("set_layer", {"layer": "iss", "on": True}), ("remove", {"what": "last_change"})],
    "clear": [("remove", {"what": "everything"})],
    "night-shade": [DO("set_lighting", sunlight=True)],
    "dark-map": [("look_at_map", {})],  # the base map is the person's to choose, so it only says where
    "follow-iss": [Q("iss"), ("follow", {"result": "$", "item": 1})],
    "follow-plane": [Q("all-aircraft", areas=[{"lat": 48, "lon": -35, "radius_km": 1800}]), ("follow", {"result": "$", "item": 1})],
    "follow-ferry": [Q("wa-ferries"), ("follow", {"result": "$", "item": 1})],
    "follow-stop": [("follow", {"stop": True})],
    "track-balloon": [Q("sondes"), ("follow", {"result": "$", "item": 1})],
    "nearest-airport": [Q("airports", areas=[{"place": "Austin", "radius_km": 200}], **rank("distance_km", 3, "asc"))],
    "old-volcano": [Q("global-volcanoes", **near("Naples", 60))], "ev-gas-france": [Q("france-fuel", **near("Lyon, France", 25))], "plane-by-number": [Q("all-aircraft", name="BA117")],
    "a-train": [Q("rail", **near("Chicago", 400))], "bikes": [Q("bikeshare", **near("Barcelona", 15))], "ancient": [Q("ancient-places", **near("Tunis", 150))], "meteorite-heavy": [Q("meteorites", **rank("mass_kg", 3))],
    "shipwreck": [Q("wikidata-wrecks", **near("Greece", 500))], "biggest-dam": [Q("dams", **rank("height_m", 5))], "nuclear": [Q("power-plants", **inside("France"), **only("fuel", "=", "Nuclear"))],
    "military-base": [Q("installations", **inside("Djibouti"))], "datacentre": [Q("datacenters", **inside("Virginia"))], "radio-local": [Q("live-radio", **inside("Senegal"))],
    "toxic": [Q("library-superfund-sites", **near("Houston", 60))], "crime": [Q("uk-crime", **near("Camden, London", 2))], "wind-farm": [Q("wind-turbines", **inside("Iowa"))], "whales-now": [Q("whale-buoys")],
    "flights-now": [Q("all-aircraft")], "india-japan": [("flight_paths", {"from": "India", "to": "Japan"}), "paths"], "quakes-week": [Q("earthquakes", last_hours=168)],
    "quake-turkey": [("earthquake", {"place": "Turkey", "when": "2023-02-06"}), "quake"], "hurricane-now": [("disaster", {"kind": "storm"}), "track"], "fires-now": [Q("active-fires")], "sydney-smoke": [Q("nsw-fires", **near("Sydney"))],
    "aurora": [Q("aurora")], "sat-all": [Q("all-satellites")], "starlink": [Q("sat-starlink")], "spy-sats": [Q("sat-classified")], "internet-cables": [JOIN("Every cable", 'const lines = (await q.layer("submarine-cables")).filter((row) => /LineString$/.test(row.geometry?.type ?? "")); return {many: lines.length, id: await q.save(lines, {name: "Submarine cables"})};')], "ships-now": [Q("vessels")], "war-now": [Q("conflicts")],
    "headlines-place": [Q("google-news", **near("Nairobi", 200))], "rain-now": [DO("weather_here", place="Dublin")], "wind-europe": [("weather_field", {"place": "Europe"}), "field"], "air-delhi": [Q("air-quality", **near("Delhi", 60))],
    "power-cut-web": [Q("internet-outages")], "hunger": [Q("food-security")], "street-traffic-nl": [Q("ndw-speeds", **inside("Netherlands"))], "launches-soon": [Q("launches", **only("launch_time_utc", ">", "now"))], "dolphins-cams": [Q("wildlife-live")],
    "traffic-cam-london": [Q("london-cameras")], "gps-jam": [Q("gnss-interference")], "asteroids": [Q("close-approaches")], "ice-arctic": [("set_layer", {"layer": "sea-ice", "on": True})], "ocean-deep": [("set_layer", {"layer": "ocean-floor", "on": True})],
    "warm-sea": [("set_layer", {"layer": "sea-temperature", "on": True})], "hike": [("set_layer", {"layer": "hiking-routes", "on": True})], "city-lights": [("set_layer", {"layer": "earth-night-lights", "on": True})], "street-photo": [Q("kartaview", **near("Hanoi", 5))],
    "compare-quakes": [Q("earthquakes", last_hours=168, **inside("Japan", "Chile"), group_by="country")], "compare-green": [Q("europe-power")], "compare-airlines": [Q("all-aircraft", group_by="airline")],
    "compare-power": [Q("power-plants", **inside("India"), filters=[{"field": "fuel", "op": "in", "value": ["Coal", "Solar"]}], group_by="fuel")], "compare-air": [Q("air-quality", areas=[{"place": "Paris", "radius_km": 40}, {"place": "Madrid", "radius_km": 40}])],
    "compare-years-image": [("move_camera", {"place": "Dubai", "view": "city", "asked_with": "look like", "those_words_ask": "to go, fly, zoom, turn or look somewhere"}), DO("compare_imagery", before_year=2016, after_year=2026)],
    "compare-satmakers": [Q("all-satellites", group_by="class")], "compare-rivers": [Q("german-rivers", filters=[{"field": "title", "op": "exists"}])],
    "fires-near-people": [JOIN("The strongest fires", 'const rows = q.rank(await q.layer("active-fires"), "fire_radiative_power_mw", {top: 5}); return {id: await q.save(rows, {name: "The five strongest fires"})};'), DO("population_near", lat=7.8, lon=25.0, radius_km=50)],
    "quakes-plates": [JOIN("Quakes at the edges of plates", CRACKS % ('await q.layer("earthquakes", {last_hours: 168})', 300, "Quakes within 300 km of the edge of a plate"))],
    "cables-quake": [JOIN("Cables near strong quakes", """const cables = (await q.layer("submarine-cables")).filter((row) => /LineString$/.test(row.geometry?.type ?? "")), quakes = await q.layer("earthquakes", {filters: [{field: "magnitude", op: ">=", value: 5}]});
const spots = cables.flatMap((line) => (line.geometry.type === "LineString" ? [line.geometry.coordinates] : line.geometry.coordinates).flat().filter((_, at) => at % 4 === 0).map(([lon, lat]) => ({lon, lat, title: line.title})));
const rows = q.within(quakes, spots, {km: 100}).map(({row, found}) => ({...row, cables: [...new Set(found.map((one) => one.row.title))].slice(0, 6).join(", "), km: Math.round(found[0].km)}));
return {many: rows.length, id: await q.save(rows, {name: "Strong quakes within 100 km of a cable", units: {km: "km"}})};""")],
    "planes-storm": [JOIN("Planes in storm areas", 'const storms = (await q.layer("sigmets")).filter((row) => /thunder|convect|TS/i.test(row.hazard)); const planes = await q.layer("all-aircraft"); const rows = storms.filter((storm) => storm.geometry).flatMap((storm) => q.inside(planes, storm).map((plane) => ({...plane, storm: storm.title}))); return {many: rows.length, id: await q.save(rows, {name: "Aircraft inside a storm warning"})};')],
    "nuclear-quake": [JOIN("Nuclear plants near the edges of plates", CRACKS % ('(await q.layer("power-plants")).filter((row) => row.fuel === "Nuclear")', 200, "Nuclear plants within 200 km of the edge of a plate"))],
    "ships-chokepoints": [Q("library-shipping-chokepoints")], "iss-over-me": [DO("satellite_pass", satellite="ISS", place="Austin, Texas", lat=30.27, lon=-97.74)], "military-ships-planes": [Q("military-flights", **near("Ukraine", 900))],
    "volcano-flights": [Q("sigmets", **only("hazard", "contains", "ash"))], "why-aurora": [Q("aurora")], "tsunami-risk": [Q("tsunami")], "flooding-england": [Q("uk-floods")], "delays-us": [Q("airport-delays")], "radiation": [Q("radiation", **near("Fukushima", 150))],
    "solar-flare": [Q("solar-storms")], "co2-now": [Q("atmospheric-co2")], "eclipse-next": [Q("solar-eclipses")], "drought-us": [Q("us-drought")], "lightning-now": [Q("goes-lightning")], "migration-birds": [Q("bird-migration-live")],
}
# A change needs something to change: the question before it, and what is found or drawn anew.
AFTER = {"only-big-quakes": ("quakes-week", ("query_data", {"layer": "earthquakes", "last_hours": 168, **only("magnitude", ">", 6)})), "only-airindia": ("flights-now", Q("all-aircraft", **only("airline", "contains", "Air India"))),
         "top-three": ("quakes-week", Q("earthquakes", last_hours=168, **rank("magnitude", 3))), "bigger-labels": ("quakes-week", None), "fires-last-day": ("fires-now", Q("active-fires", **inside("Canada"))),
         "trains-only-late": ("a-train", Q("rail", **only("subtitle", "contains", "late")))}
TWO = {"compare-quakes": ("place", ["Japan", "Chile"]), "compare-green": ("place", ["France", "Germany"]), "compare-airlines": ("subject", ["one airline", "the others"]), "compare-power": ("subject", ["coal", "solar"]), "compare-air": ("place", ["Paris", "Madrid"]),
       "compare-years-image": ("time", ["ten years ago", "now"]), "compare-satmakers": ("subject", ["weather", "GPS"]), "compare-rivers": ("subject", ["Rhine", "Elbe"])}


class Refusal(Exception):
    """A step that could not be taken: which score it belongs to, and what was said."""

    def __init__(self, part, said):
        self.part, self.said = part, said


class Run:
    """One question on the open map, step by step as a connected app would."""

    def __init__(self, page, post, held):
        self.page, self.post, self.held, self.count = page, post, held, 0

    def do(self, tool, given, role="lead"):
        """What one call came back with, waiting on while the map says that it is still at work."""
        self.count += 1
        ask = {"connection": self.held, "request_id": f"score-{time.time_ns()}-{self.count}", "role": role, "calls": [{"tool": tool, "arguments": given}]}
        for _ in range(8):
            told = self.post("/live/run", ask)
            if told.get("calls"):
                return told["calls"][0]
            if not told.get("still_working") and "still" not in json.dumps(told):
                break
        return {"ok": False, "error": str(told)[:300]}

    def must(self, part, tool, given, role="lead"):
        told = self.do(tool, given, role)
        if not told["ok"]:
            raise Refusal(part, json.dumps(told.get("problems") or told.get("error"))[:400])
        return told

    def submit(self, part, step, record, role="lead"):
        return self.must(part, "submit", {"step": step, "record": record}, role)["result"]

    def begin(self, one, kind=None):
        says, kind = one["says"][0], kind or one["kind"]
        slot = lambda value: {"value": value, "from": "assumed"}  # noqa: E731
        slots = {"subject": slot(one["layers"][0] if one["layers"] else "the map")}
        if one["id"] in TWO:
            name, values = TWO[one["id"]]
            slots[name] = slot(values)
        if kind == "relate":
            slots["subject"] = slot([*one["layers"][:2], "their distance"][:2])
        if kind == "refine":
            slots = {"refers_to": slot("the last one")}
        return self.must("data", "open_job", {"asked": says, "settled": "how its author meant it", "parts": [{"kind": kind, "because": says, "slots": {} if kind == "outside" else slots}]})["result"]

    def find(self, steps):
        """Carry out the steps. Gives the last call that found something and the result to draw."""
        told, result = None, None
        for step in steps:
            if isinstance(step, str):
                result = ((told["result"].get("results") or told["result"]).get(step) or {}).get("result")
                continue
            tool, given = step
            given = {key: result if value == "$" else value for key, value in given.items()}
            if given.get("result", 0) is None:
                raise Refusal("data", "nothing was found to follow")
            for _ in range(3 if tool in ("query_data", "run_query", "disaster", "earthquake", "flight_paths", "weather_field") else 1):
                done = self.do(tool, given, "controls" if tool in ("set_layer", "use_capability") else "lead")
                failed = not done["ok"] or done["result"].get("status", "ok") != "ok"
                if not failed:
                    break
            if failed:
                raise Refusal("data", json.dumps(done.get("error") or done.get("result", {}).get("error"))[:400])
            if tool in ("set_layer", "use_capability", "move_camera", "follow", "remove"):
                told = told or done
                continue
            told = done
            result = (told["result"].get("returned") or {}).get("id") if tool == "run_query" else told["result"].get("result")
        return told, result

    def draw(self, one, told, result):
        """Design and draw what was found: the form that belongs to the question first, then those the gates name."""
        suits = (told.get("results_suit") or {}).get(result) or {}
        groups = told["result"].get("groups") or []
        if isinstance(groups, dict):
            groups = groups.get("rows") or groups.get("groups") or [{"value": name, "count": count} for name, count in groups.items() if isinstance(count, int)]
        first, tried, said = FORMS.get(one["form"]), [], ""
        forms = [form for form in dict.fromkeys([first, *suits.get("fits", []), "own"]) if form]
        for form in forms[:7]:
            block, code = ("own", CODE["area"]) if form == "own" and suits.get("shape") in ("areas", "lines") else (form, CODE.get(form, f"await map.{form}(rows, {{}})"))
            most = 8 if form == "labels" else 300 if form in ("ribbons",) else None
            design = {"id": "d1", "claim": f"{one['says'][0]}, as {form}", "form": block, "shows": [result], "ramp": "kinds", "same_scale": True, "motion": {"means": "the order and speed in which it happens"},
                      "layers": [{"role": "things", "block": block, "what": one["must"][0], "result": result, **({"most": most} if most else {})}]}
            wrong = self.do("submit", {"step": "design", "record": design}, "visuals")
            if not wrong["ok"]:
                tried.append(f"{form}: not for this data")
                said = json.dumps(wrong.get("problems") or wrong.get("error"))[:300]
                continue
            code = code.replace("GROUPS", json.dumps(groups[:8]))
            code = code.replace("NUMBER(row)", "(Number(Object.values(row).find((value) => typeof value === 'number' && value > 0 && value !== row.lon && value !== row.lat)) || 1)")
            made = self.do("run_code", {"title": one["says"][0][:60], "legend": [], "code": f"const rows = await map.rows({json.dumps(result)});\n{code}"}, "visuals")
            if made["ok"] and not made["result"].get("fix") and not made["result"].get("not_measured"):
                self.look()
                one["seen"] = self.seen
                self.page.screenshot(path=str(FOLDER / f"{one['id']}.jpg"), type="jpeg", quality=75)
                return form, tried, made["result"].get("measured")
            said = json.dumps(made.get("error") or made["result"].get("fix") or made["result"].get("not_measured"))[:300]
            tried.append(f"{form}: {said}")
            if made["ok"] and made["result"].get("kept"):
                break
        raise Refusal("visual", " / ".join(tried) or said)

    def look(self):
        """Go to the drawing the way the person would, by its link, and wait until the view and the imagery stand still."""
        self.seen = self.page.evaluate("""async () => {
          const wait = (ms) => new Promise((done) => setTimeout(done, ms)), camera = window.earth.earth.viewer.camera;
          [...document.querySelectorAll('[data-control="connect.drawing-fly"]')].at(-1)?.click();
          for (let turn = 0, last = ""; turn < 24; turn++) { await wait(250); const now = [camera.positionWC.x, camera.positionWC.y, camera.positionWC.z].map(Math.round).join(); if (now === last && turn > 6) break; last = now; }
          await wait(900);
          const { partInView } = await import("/static/earth/visual-check.js"), { Cesium } = await import("/static/earth/scene.js"), { visuals } = window.earth.control, frustum = camera.frustum;
          const m = Cesium.Matrix4.multiply(frustum.projectionMatrix, camera.viewMatrix, new Cesium.Matrix4()), eye = camera.positionWC;
          return partInView(visuals.places(visuals.list().at(-1)?.id), { matrix: Cesium.Matrix4.toArray(m), eye: [eye.x, eye.y, eye.z] });
        }""")

    def answer(self, told, result):
        count = (told or {}).get("result", {}).get("matched") if told else None
        numbers = [{"value": count, "from": result, "field": "count"}] if result and count else []
        text = f"There are {count:,}." if numbers else "This is what the map shows now." if told and count != 0 else "Nothing is there right now."
        self.submit("answer", "answer", {"text": text, "numbers": numbers})

    def ask(self, one):
        """{"data", "visual", "answer"}: True, False, or None where the question has no such part."""
        looked_up = one["kind"] == "find"  # a question that is only looked up has no review
        kind, out = one["kind"], {"id": one["id"], "kind": one["kind"], "data": None, "visual": None, "answer": None, "said": ""}
        try:
            if kind == "outside":
                self.begin(one)
                out["answer"] = not self.do("query_data", {"layer": "earthquakes"})["ok"]  # nothing is looked up for it
                return out
            if kind == "refine":
                before = QUESTIONS[AFTER[one["id"]][0]]
                looked_up = before["kind"] == "find"
                first = self.ask(before)
                if first["said"]:
                    raise Refusal("data", f"the question before it: {first['said']}")
                self.begin(one)
                change = AFTER[one["id"]][1]
                if change:
                    told, result = self.find([change])
                    out["data"] = True
                    if told["result"].get("matched"):
                        out["visual"] = False
                        out["form"], out["tried"], out["measured"] = self.draw(one, told, result)
                        out["visual"] = True
                else:
                    told, result, out["visual"] = None, None, self.do("run_code", {"title": "Larger names", "file": f"code/{first['version']}.js", "edits": [{"find": "map.labels(rows, {", "replace": "map.labels(rows, {size: 18, "}] if first["form"] == "labels" else [{"find": "const rows", "replace": "const rows "}], "legend": []}, "visuals")["ok"]
            else:
                lane = self.begin(one)["lane"]
                if lane == "full":
                    always = [item["id"] for item in meanings.complete([(one["layers"] or ["earth-search"])[0]], kind).get("always", ())]
                    shown = list(dict.fromkeys([*always, *one["must"]]))[:12]
                    record = {"subject": one["layers"][:1] or ["earth-search"], "place": "world", "time": "now", "must_show": shown}
                    first = self.do("submit", {"step": "question", "record": record})
                    if not first["ok"]:  # a layer that fits too is named once; the second time it is left out on purpose
                        self.submit("data", "question", record)
                    calls = [step for step in STEPS[one["id"]] if not isinstance(step, str)]
                    self.submit("data", "plan", {"tasks": [{"id": f"t{at}", "agent": "controls" if tool in ("set_layer", "use_capability", "move_camera") else "lead", "tool": tool, "goal": one["says"][0], "covers": shown if at == 1 else [], "done_when": "it is there"} for at, (tool, _) in enumerate(calls, 1)]})
                told, result = self.find(STEPS[one["id"]])
                out["data"] = True
                if lane == "fast":
                    return out
                if result and not (told["result"].get("matched") == 0 or (told["result"].get("returned") or {}).get("many") == 0):
                    out["visual"] = False
                    out["form"], out["tried"], out["measured"] = self.draw(one, told, result)
                    out["visual"] = True
            if out["visual"] and not looked_up:
                seen = self.must("visual", "take_picture", {}, "critic")
                job = self.do("pad", {"action": "list"})["result"]
                version = max(re.findall(r"code/(d1\.v\d+)\.js", json.dumps(job)), key=lambda name: int(name.rsplit("v", 1)[1]))
                out["version"], out["seen"] = version, one.get("seen")
                shown = json.loads(self.must("visual", "pad", {"action": "read", "path": "question.json"})["result"]["text"])["must_show"]
                self.submit("visual", "review", {"drawing": version, "picture": seen["result"]["picture"], "must_show": {item: True for item in shown}, "verdict": "pass"}, "critic")
            out["answer"] = False
            self.answer(told, result)
            out["answer"] = True
        except Refusal as error:
            out[error.part], out["said"] = False, error.said
        except (KeyError, TypeError, ValueError) as error:
            out["said"] = f"the scorer itself: {type(error).__name__} {error}"
        return out


QUESTIONS = {one["id"]: one for one in score.questions()}
FOLDER = ROOT / "scripts" / "out" / "questions"
# What a provider's silence sounds like in the map's own words.
SILENT = re.compile(r"temporarily unavailable|did not answer|has not answered|needs a key|needs an? .*key|No key|not count of zero|not a count of zero", re.I)


def worker(ids):
    import smoke
    from playwright.sync_api import sync_playwright
    base, rows = "http://127.0.0.1:4173", []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, executable_path=smoke.chromium(), args=[*smoke.ARGS, "--site-per-process"])
        page = browser.new_page(viewport={"width": 1440, "height": 900})

        def post(path, body):
            out = []
            thread = threading.Thread(target=lambda: out.append(smoke.api(base, f"/api/v1{path}", body)))
            thread.start()
            while thread.is_alive():
                page.wait_for_timeout(20)
            return out[0][1] if isinstance(out[0][1], dict) else {"note": str(out[0][1])}

        page.goto(base)
        page.locator("#splash").wait_for(state="detached", timeout=60000)
        page.locator("#connect-button").click()
        page.wait_for_function("() => window.earth.connect.state === 'ready'")
        held = post("/live/connect", {"code": re.search(r"code ([A-Z0-9-]{9})", page.evaluate("() => window.earth.connect.prompt"))[1]})["connection"]
        run = Run(page, post, held)
        for name in ids:
            started = time.monotonic()
            row = run.ask(QUESTIONS[name])
            rows.append({**row, "took": round(time.monotonic() - started, 1)})
            run.do("open_job", {"asked": "clear the map", "parts": [{"kind": "control", "because": "clear the map", "slots": {"subject": {"value": "the map", "from": "assumed"}}}]})
            run.do("remove", {"what": "everything"})
        browser.close()
    print(json.dumps(rows))


def main():
    FOLDER.mkdir(parents=True, exist_ok=True)
    ids = [name for name in sys.argv[1:] if name in QUESTIONS] or list(QUESTIONS)
    if "--one" in sys.argv:
        worker(ids)
        return 0
    many = min(4, len(ids))
    parts = [subprocess.Popen([sys.executable, __file__, "--one", *ids[at::many]], stdout=subprocess.PIPE, text=True) for at in range(many)]
    rows = {}
    for lines in [part.communicate()[0].splitlines() for part in parts]:
        rows |= {row["id"]: row for row in (json.loads(lines[-1]) if lines else [])}
    away = {name for name, row in rows.items() if row["said"] and SILENT.search(row["said"])}
    print(f"{'':<10}{'asked':>7}{'holds':>7}{'not there':>11}{'share':>8}")
    for part in ("data", "visual", "answer"):
        asked = [row for row in rows.values() if row[part] is not None and row["id"] not in away]
        good = sum(bool(row[part]) for row in asked)
        print(f"{part:<10}{len(asked):>7}{good:>7}{len(away):>11}{good / max(1, len(asked)):>8.0%}")
    first = [row for row in rows.values() if row.get("form")]
    print(f"the form that belongs to the question was the one drawn for {sum(row['form'] == FORMS.get(QUESTIONS[row['id']]['form']) for row in first)} of {len(first)}")
    seen = {row["id"]: row["seen"] for row in rows.values() if row.get("seen") is not None}
    print(f"after \"Fly there\" half of it or more is in view: {sum(part >= 0.5 for part in seen.values())} of {len(seen)}. Less: {', '.join(f'{name} {part:.0%}' for name, part in seen.items() if part < 0.5) or 'none'}")
    for name in ids:
        row = rows.get(name) or {"said": "the browser stopped before it", "id": name}
        if row["said"]:
            print(f"  {'not there' if name in away else 'WRONG':<10}{name:<22}{row['said'][:260]}")
    (FOLDER / "scores.json").write_text(json.dumps(rows, indent=1, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
