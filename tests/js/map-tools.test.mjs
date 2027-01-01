// What a connected app's tools do in the page: the arguments they take, what they find, and how the app's own code gets what it needs.
import test from "node:test";
import assert from "node:assert/strict";
import { brief, clip, createMapTools, fit, middleOf, rank, stepText } from "../../app/views/static/earth/map-tools.js";
import { featureDetails } from "../../app/views/static/earth/feature-details.js";
import { placeLabels } from "../../app/views/static/earth/label-places.js";
import { checkMesh } from "../../app/views/static/earth/visuals.js";

test("steps read as plain words", () => {
  const titles = (id, row) => (id === "r1" ? (row ? "M7.1 Hokkaido" : "Top 2 Earthquakes") : null);
  assert.equal(stepText("query_data", { layer: "earthquakes", areas: [{ place: "Japan" }], rank: { by: "depth_km" } }), "Search earthquakes in Japan, highest depth km first");
  assert.equal(stepText("run_code", { title: "Shaking Japan", code: "" }, titles), "Draw Shaking Japan");
  assert.equal(stepText("move_camera", { result: "r1", item: 1 }, titles), "Go to M7.1 Hokkaido");
  assert.equal(stepText("set_layer", { layer: "flights", on: false }), "Turn off flights");
});

// --- What the tools take -----------------------------------------------------------------------------

test("arguments are put right only where one reading is possible, and refused with the choices otherwise", () => {
  const schema = { type: "object", properties: { n: { type: "integer" }, list: { type: "array", items: { type: "string" } }, kind: { type: "string", enum: ["any", "layer"] } }, required: ["n"], additionalProperties: false };
  assert.deepEqual(fit(schema, { n: "5", list: "r1" }), { n: 5, list: ["r1"] });
  assert.throws(() => fit(schema, { n: 1, kind: "thing" }), /any, layer/);
  assert.throws(() => fit(schema, {}), /n/);
  assert.throws(() => fit(schema, { n: 1, extra: 2 }), /extra/);
});

test("a place is found as a place, not mistaken for a layer or for nothing", async (t) => {
  const { tools } = await toolsOver(t);
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => { asked.push(String(url)); return Response.json([["Apple Park", -122, 37.3], ["Apple Park West", -120, 37]].map(([title, lon, lat]) => ({ geometry: { type: "Point", coordinates: [lon, lat] }, properties: { title, subtitle: "Cupertino" } }))); });
  const found = await tools.call("find_capability", { about: "Apple Park", kind: "layer" });
  assert.equal(found.places[0].name, "Apple Park");
  assert.match(found.places_note, /not layers/);
  assert.ok(asked.every((url) => url.startsWith("/api/")) && asked.some((url) => /bundled=true/.test(url))); // what someone is looking for goes to no outside service
  assert.equal((await tools.call("find_capability", { about: "park" })).places, undefined);
});

test("a result's id is never taken for a place of that name, and a question about them is told when it looked elsewhere", async (t) => {
  const { tools, flown } = await toolsOver(t);
  await tools.call("query_data", { layer: "earthquakes", rank: { by: "magnitude", top: 2 } });
  await tools.call("move_camera", { place: "r1", asked_with: "zoom in on them", those_words_ask: "to go, fly, zoom, turn or look somewhere" });
  assert.deepEqual(flown, [["Kamchatka", "Hokkaido"]]);
  const filters = [{ field: "magnitude", op: ">", value: 7.1 }];
  assert.match((await tools.call("query_data", { layer: "earthquakes", filters })).searched_everything, /not at r1.*inside_result: r1/);
  assert.equal((await tools.call("query_data", { layer: "earthquakes", filters, areas: [{ place: "Japan" }] })).searched_everything, undefined);
});

test("a misspelled word still finds what it meant", () => {
  const entries = [{ id: "globe.seafloor", name: "Show the sea floor in 3D", about: "" }, { id: "globe.frame-rate", name: "Show the FPS counter (frame rate)", about: "" }, { id: "view.labels", name: "Show or hide place names", about: "" }];
  assert.equal(rank("sea flor", entries)[0].id, "globe.seafloor");
  assert.equal(rank("countr", entries)[0].id, "globe.frame-rate");
  assert.equal(rank("countr", [{ id: "a", name: "Lee County", about: "" }, ...entries])[0].id, "globe.frame-rate");
  // Two things asked for at once: both come before a second thing for the first.
  const rows = [...entries, { id: "other", name: "FPS counter history", about: "" }];
  assert.deepEqual(rank("see flor fps countr", rows, 2, { spread: true }).map((one) => one.id).includes("globe.seafloor"), true);
  assert.equal(rank("wildfires", [{ id: "active-fires", name: "Active fires", about: "" }])[0].id, "active-fires");
  assert.equal(rank("labls", entries)[0].id, "view.labels");
  assert.deepEqual(rank("flow", [{ id: "x", name: "slow", about: "" }]), []);
});

test("a capability is found by what it is for, the name counting most", () => {
  const found = rank("ships near the harbour", [{ id: "a", name: "Aircraft", about: "planes near you" }, { id: "b", name: "Ships", about: "vessels" }, { id: "c", name: "Radar", about: "rain" }]);
  assert.equal(found[0].id, "b");
  assert.ok(!found.some((one) => one.id === "c"));
});

test("a row is told by its number, name and plain values", () => {
  assert.deepEqual(brief({ title: "Q", magnitude: 7.12345, url: "https://x", lat: 1.23456, lon: 2, geometry: {} }, 1), { n: 1, title: "Q", magnitude: 7.123, lat: 1.235, lon: 2 });
});

/** The real tools over a small world: two earthquakes, visuals that note the code they get, a camera that notes its moves. */
async function toolsOver(t, { catalog = [], switched = [], datasets = {}, whole = {}, act = null, actions = null, rows = [["Kamchatka", 7.2, 158, 53], ["Hokkaido", 7.1, 144, 42]] } = {}) {
  const features = rows.map(([title, magnitude, lon, lat]) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: { title, Magnitude: magnitude } }));
  const { execFileSync } = await import("node:child_process");
  toolsOver.specs ??= JSON.parse(execFileSync(process.env.PYTHON ?? ".venv/bin/python", ["-c", "import json; from app.services import map_tools; print(json.dumps(map_tools.schemas()))"], { encoding: "utf8" }));
  t.mock.method(globalThis, "fetch", async () => Response.json({ matched: features.length, examined: 400, features, fields: { title: "title", magnitude: "Magnitude" }, coverage: { complete: true } }));
  const ran = [], flown = [], shown = [], acts = [], stayed = [];
  const { itemsOf } = await import("../../app/views/static/earth/globe-results.js");
  const globe = { shown: [], focus: null, viewArea: () => ({}), spot: (item) => ({ lon: item.lon, lat: item.lat, height: 0 }), keep: (result, layer, name, items = itemsOf(result, layer)) => ({ name, layer, result, items, groups: [] }),
    show: (sets, options) => { shown.push([sets, options]); globe.shown = sets; }, flyTo: async (items) => { flown.push(items.map((item) => item.title)); return "Flew."; } };
  const visuals = { has: () => false, get: () => null, list: () => ran.map((one) => ({ id: one.id, title: one.title, canvas_covered: "3%" })), run: async (one) => { ran.push(one); return { visual: { ...one, logs: [] }, value: 1 }; } };
  const given = { ...globe, setLayer: async ({ layer }) => { switched.push(layer); return "On."; } };
  const tools = createMapTools({ api: "/api/v1", specs: async () => ({ tools: toolsOver.specs, whole, actions: actions ?? { navigate: { description: "Show a route", offered: true, properties: {}, required: [] } }, datasets }), globe: given, visuals,
    layers: { state: (id) => { const layer = catalog.find((one) => one.id === id); return layer ? { layer } : null; }, catalog, active: () => [] }, dispatcher: { act: act ?? (async (...all) => { acts.push(all); return { note: "ok" }; }) }, workspace: { journal() {} }, earth: { center: () => ({ lat: 12, lon: 34 }), sees: () => true, stay: async (work) => { stayed.push(1); return work(); } }, results: {}, context: () => ({ camera: { altitude_m: 1e6 }, layers_on: [] }), pointer: () => null });
  return { tools, ran, flown, shown, acts, stayed, globe: given };
}

test("the app's own code gets the rows, says what it did, and the camera stays", async (t) => {
  const { tools, ran, flown } = await toolsOver(t);
  const found = await tools.call("query_data", { layer: "earthquakes", rank: { by: "magnitude", top: 2 } });
  assert.deepEqual([found.result, found.matched, found.rows[0].title], ["r1", 2, "Kamchatka"]);
  const made = await tools.call("run_code", { title: "Strongest", code: "return 1", legend: [{ meaning: "Strongest earthquakes", color: "red", result: "r1" }] });
  assert.deepEqual([made.drawing, made.returned, made.canvas_covered], ["d1", 1, "3%"]);
  assert.deepEqual([ran[0].code, ran[0].legend[0].count, ran[0].legend[0].rows.map((row) => row.text)], ["return 1", 2, ["Kamchatka", "Hokkaido"]]);
  assert.match(made.camera, /left where the person has it/);
  assert.equal(flown.length, 0);
  // Two lines of the legend that share one result each show a part of it: neither may claim the number of the whole.
  await tools.call("run_code", { title: "Two", code: "return 1", legend: [{ meaning: "Direct", color: "red", result: "r1" }, { meaning: "One stop", color: "blue", result: "r1" }] });
  assert.deepEqual(ran[1].legend, [{ meaning: "Direct", color: "red" }, { meaning: "One stop", color: "blue" }]);
  const { rows, items } = tools.rowsOf("r1");
  assert.deepEqual(rows.map((row) => [row.title, row.magnitude, row.lon, row.lat, row.layer]), [["Kamchatka", 7.2, 158, 53, "earthquakes"], ["Hokkaido", 7.1, 144, 42, "earthquakes"]]);
  assert.equal(items.length, 2);
});

test("one selected thing keeps one id, so watching it pushes no other result off the list", async (t) => {
  const { tools, globe } = await toolsOver(t), plane = (lon) => ({ layer: "flights", title: "THA316", lon, lat: 10, feature: { properties: { title: "THA316", icao_address: "88517a" }, geometry: { type: "Point", coordinates: [lon, 10] } } });
  await tools.call("query_data", { layer: "earthquakes", rank: { by: "magnitude", top: 2 } });
  const seen = [];
  for (let lon = 0; lon < 60; lon++) { globe.focus = { item: plane(lon), set: null }; seen.push((await tools.call("look_at_map", {})).selected.result); } // its position is news each time, the aircraft is not
  assert.deepEqual([...new Set(seen)], ["r2"]);
  assert.equal(tools.rowsOf("r2").rows[0].lon, 59);
  assert.equal(tools.rowsOf("r1").rows.length, 2);
  globe.focus = { item: { ...plane(1), title: "UAL1", feature: { properties: { title: "UAL1", icao_address: "a1" }, geometry: { type: "Point", coordinates: [1, 10] } } }, set: null };
  assert.equal((await tools.call("look_at_map", {})).selected.result, "r3");
});

test("the base map is the person's: no action changes it, and its switch is theirs", async () => {
  const { CONTROLS } = await import("../../app/views/static/earth/control-catalog.js");
  assert.match(CONTROLS.find((one) => one.id === "globe.basemap").user, /the one you chose/);
});

test("code that runs on may look things up, and never work the map", async (t) => {
  const { tools } = await toolsOver(t);
  assert.equal((await tools.answerCode("query_data", { layer: "earthquakes" })).matched, 2);
  for (const other of ["use_capability", "move_camera", "run_code", "remove", "constructor"]) await assert.rejects(tools.answerCode(other, {}), /Code can use/);
});

test("ready-made marks are gone, and code needs a title and a legend", async (t) => {
  const { tools } = await toolsOver(t);
  for (const old of ["draw", "show_results"]) await assert.rejects(tools.call(old, {}), new RegExp(`no tool called ${old}`));
  await assert.rejects(tools.call("run_code", { code: "1" }), /needs title and legend/);
});

test("a shape from code is held to what the globe can draw", () => {
  const shape = (more) => ({ positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), triangles: new Uint32Array([0, 1, 2]), ...more });
  assert.equal(checkMesh(shape()), 3);
  assert.throws(() => checkMesh(shape({ triangles: new Uint32Array([0, 1, 7]) })), /corner 7, but there are 3/);
  assert.throws(() => checkMesh(shape({ positions: new Float64Array([0, 0, NaN, 1, 0, 0, 0, 1, 0]) })), /not a number/);
  assert.throws(() => checkMesh(shape({ positions: new Float64Array([0, 140, 0, 1, 0, 0, 0, 1, 0]) })), /longitude, latitude and meters of height, in that order/);
  assert.throws(() => checkMesh(shape({ colors: new Uint8Array(4) })), /colors must hold/);
  assert.throws(() => checkMesh(shape(), { vertices: 2 }), /at most 2/);
});

test("the view moves only when the request asks for it", async (t) => {
  const { tools, flown } = await toolsOver(t);
  await tools.call("query_data", { layer: "earthquakes" });
  const go = (asked_with, those_words_ask) => tools.call("move_camera", { result: "r1", item: 1, asked_with, those_words_ask });
  await assert.rejects(go("mark", "to show, mark, draw, find or compare things"), /does not ask for the view to move/);
  await assert.rejects(tools.call("move_camera", { result: "r1" }), /asked_with|those_words_ask/);
  assert.equal(flown.length, 0);
  await go("fly to the first", "to go, fly, zoom, turn or look somewhere");
  assert.deepEqual(flown, [["Kamchatka"]]);
});

test("an action that would also fly somewhere stays, unless going there was asked for", async (t) => {
  const { tools, acts, stayed } = await toolsOver(t);
  assert.match((await tools.call("use_capability", { name: "navigate" })).camera, /left where/);
  assert.equal(stayed.length, 1);
  assert.equal((await tools.call("use_capability", { name: "navigate", go_there: true })).camera, undefined);
  assert.deepEqual([stayed.length, acts.length], [1, 2]);
});

test("code finds a named place where it is, not where the person looks", async (t) => {
  const { tools } = await toolsOver(t);
  t.mock.method(globalThis, "fetch", async (url) => { assert.match(String(url), /places\?q=Texas$/); return Response.json([{ type: "Feature", geometry: { type: "Point", coordinates: [-99, 31] }, properties: { title: "Texas", Kind: "state" } }]); });
  const found = await tools.answerCode("place", { name: "Texas" });
  assert.deepEqual([found.lon, found.lat], [-99, 31]);
});

test("a distance is measured from the middle of a city and from the border of a country", async (t) => {
  const { tools } = await toolsOver(t);
  let asked;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (/regions/.test(url)) return Response.json(/Tokyo/.test(url) ? { kind: "province", bbox: [135, 20, 154, 36] } : { kind: "country", bbox: [123, 24, 146, 46] });
    if (/places/.test(url)) return Response.json([{ type: "Feature", geometry: { type: "Point", coordinates: [139.7, 35.7] }, properties: { title: "x", Kind: /Tokyo/.test(url) ? "city" : "country" } }]);
    asked = JSON.parse(options.body);
    return Response.json({ matched: 0, features: [], fields: {}, coverage: {} });
  });
  await tools.call("query_data", { layer: "earthquakes", areas: [{ place: "Tokyo", radius_km: 50 }] });
  assert.deepEqual([asked.areas[0].lon, asked.areas[0].radius_km, asked.areas[0].region], [139.7, 50, undefined]);
  await tools.call("query_data", { layer: "earthquakes", areas: [{ place: "Japan", radius_km: 50 }] });
  assert.deepEqual(asked.areas[0], { region: "Japan", around_km: 50 });
});

test("an action given nothing to do says so instead of ok", async (t) => {
  const { tools } = await toolsOver(t, { actions: { set_lighting: { description: "Sunlight", offered: true, properties: { sunlight: { type: "boolean" } }, required: [] } }, act: async () => ({ ok: true }) });
  await assert.rejects(tools.call("use_capability", { name: "set_lighting", value: true }), /takes arguments and no value: sunlight \(boolean\)/);
  await assert.rejects(tools.call("use_capability", { name: "set_lighting" }), /Nothing changed/);
  assert.equal((await tools.call("use_capability", { name: "set_lighting", arguments: { sunlight: true } })).ok, true);
  assert.equal((await tools.call("use_capability", { name: "action set_lighting", arguments: { sunlight: true } })).ok, true);
});

test("one satellite layer never goes by the name of them all", async (t) => {
  const layer = { id: "satellites", name: "Brightest satellites", category: "Satellites", mode: "data" }, switched = [];
  const { tools } = await toolsOver(t, { catalog: [layer], switched, datasets: { "all-satellites": ["satellites"] }, whole: { satellites: "all-satellites", "brightest-satellites": "satellites" } });
  const { layers } = await tools.call("find_capability", { about: "brightest satellites", kind: "layer" });
  assert.deepEqual(layers.map((one) => one.id).sort(), ["all-satellites", "brightest-satellites"]);
  await tools.call("set_layer", { layer: "brightest-satellites", on: true });
  assert.deepEqual(switched, ["satellites"]);
});

test("a country given as a filter is read as the area it names", async (t) => {
  const { tools } = await toolsOver(t), sent = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const body = JSON.parse(options?.body ?? "{}");
    if (String(url).includes("query_layer")) sent.push(body);
    if (body.filters) return Response.json({ detail: "Unknown field place. Available fields: title." }, { status: 422 });
    return Response.json({ matched: 0, examined: 400, features: [], fields: {}, coverage: { complete: true }, areas: [{ name: "Japan", matched: 0 }] });
  });
  const found = await tools.call("query_data", { layer: "earthquakes", filters: [{ field: "place", op: "contains", value: "Japan" }], last_hours: 7 });
  assert.equal(sent.length, 2);
  assert.match(JSON.stringify(sent[1].areas), /Japan/);
  assert.match(found.read_as, /place was read as an area: Japan/);
  assert.match(found.what, /in Japan in the last 7 hours/);
  await assert.rejects(tools.call("query_data", { layer: "earthquakes", filters: [{ field: "place", op: ">", value: "Japan" }] }), /Unknown field place/);
});

test("turning off what is off is no change", async (t) => {
  const { tools } = await toolsOver(t, { catalog: [{ id: "flights", name: "Flights", category: "Air", mode: "data" }] });
  assert.equal((await tools.call("set_layer", { layer: "flights", on: false })).changed, false);
  assert.equal("changed" in await tools.call("set_layer", { layer: "flights", on: true }), false);
});

test("a tool says what would work when something is missing or misnamed", async (t) => {
  const { tools } = await toolsOver(t);
  await assert.rejects(tools.call("run_code", { title: "x", code: "1", legend: [{ meaning: "x", result: "r9" }] }), /no result called r9.*query_data first/);
  await tools.call("query_data", { layer: "earthquakes" });
  await assert.rejects(tools.call("read_rows", { result: "r9" }), /There is: r1/);
  await assert.rejects(tools.call("read_rows", { result: "r1", fields: ["elevation"] }), /no field called elevation.*magnitude/);
  await assert.rejects(tools.call("use_capability", { name: "navigat" }), /navigate/);
});

// --- Marks anyone can read ---------------------------------------------------------------------------

test("labels never cover each other, and one without room waits", () => {
  const box = (x, y) => ({ x, y, radius: 10, width: 60, height: 18 });
  assert.deepEqual(placeLabels([box(100, 100), box(400, 100)]), [[1, 0], [1, 0]]);
  const [first, second] = placeLabels([box(100, 100), box(130, 100)]);
  assert.notDeepEqual(first, second);
  assert.ok(placeLabels(Array.from({ length: 12 }, () => box(100, 100))).includes(null));
});

test("a long value is cut and says how much was left out", () => {
  const cut = clip(Array.from({ length: 1000 }, (_, at) => ({ at })), 500);
  assert.equal(cut.first.length + cut.left_out, 1000);
  assert.deepEqual(clip({ a: 1 }), { a: 1 });
  const answer = clip({ result: "r1", matched: 300, rows: Array.from({ length: 300 }, (_, n) => ({ n })) }, 500);
  assert.deepEqual([answer.result, answer.matched, answer.rows.length + answer.left_out_here.rows], ["r1", 300, 300]);
});

test("the middle of a country is in its largest piece", () => {
  const box = (west, south, size) => [[[west, south], [west + size, south], [west + size, south + size], [west, south + size], [west, south]]];
  const { lon, lat } = middleOf({ type: "MultiPolygon", coordinates: [box(100, 50, 1), box(0, 0, 10)] });
  assert.ok(Math.abs(lon - 5) < 1e-9 && Math.abs(lat - 5) < 1e-9);
  assert.deepEqual(middleOf({ type: "Point", coordinates: [1, 2] }), {});
});

test("a card opened from a drawing shows its first facts at once", () => {
  const facts = { title: "Gaziantep", Shaking: "very strong", Population: 5, _hidden: 1 };
  assert.deepEqual(featureDetails(facts, { drawn: true }).primary, [["Shaking", "very strong"], ["Population", 5]]);
  assert.deepEqual(featureDetails(facts).primary, []);
});

// --- What Panopta checks for itself, and what a broken query leaves ----------------------------------------

test("the result ids of an answer are found wherever they are named, but not among its rows", async () => {
  const { resultsIn } = await import("../../app/views/static/earth/map-tools.js");
  assert.deepEqual(resultsIn({ result: "r1", paths: { result: "r2" }, results: [{ result: "r3" }, "r4", "not-an-id"], rows: [{ result: "r9" }] }).sort(), ["r1", "r2", "r3", "r4"]);
  assert.deepEqual(resultsIn({ a: { b: { c: { d: { result: "r5" } } } } }), []); // deeper than an answer goes
  assert.deepEqual([resultsIn(null), resultsIn("r1"), resultsIn({ result: "x1" })], [[], [], []]);
});

test("a number of an answer is traced to the result it names, and a wrong one says what the result holds", async (t) => {
  const { tools } = await toolsOver(t);
  await tools.call("query_data", { layer: "earthquakes", rank: { by: "magnitude", top: 2 } });
  const { wrong } = await tools.call("trace", { numbers: [
    { value: 2, from: "r1", field: "count" }, { value: 7.2, from: "r1", field: "most:magnitude" }, { value: 7.1, from: "r1", row: 2, field: "magnitude" },
    { value: 6.4, from: "r1", field: "most:magnitude" }, { value: 7.2, from: "r1", row: 3, field: "magnitude" }, { value: 1, from: "r9", field: "count" }, { value: 1, from: "r1", row: 1 }] });
  assert.deepEqual(wrong.slice(0, 3), [null, null, null]);
  assert.match(wrong[3], /r1 says 7\.2 for most:magnitude, not 6\.4/); // 7 would pass: it is 7.2 rounded
  assert.match(wrong[4], /r1 has rows 1 to 2/);
  assert.equal(wrong[5], "There is no result r9.");
  assert.equal(wrong[6], "Give the field the number is from.");
});

test("a query that breaks after it saved says which results it saved and can still be used", async (t) => {
  const { makeWorker } = await import("./query-worker.mjs");
  const was = globalThis.Worker;
  globalThis.Worker = class { constructor() { return makeWorker(); } };
  t.after(() => { globalThis.Worker = was; });
  const { tools } = await toolsOver(t);
  const failed = await tools.call("run_query", { title: "Two steps", code: 'const quakes = await q.layer("earthquakes"); await q.save(quakes, { name: "All quakes" }); return quakes[5].title.length;' }).catch((error) => error);
  assert.ok(failed instanceof Error, "it failed");
  assert.match(failed.message, /These were already saved and can be used: r\d+ \(All quakes\)/);
  assert.match(failed.message, /line 1/);
});

test("the view goes to a drawing nobody sees, but not while the person follows something", async () => {
  const went = [], undo = [];
  let following = true;
  const tools = createMapTools({ api: "/api/v1", specs: async () => ({ tools: {} }), flyToPoints: async (points) => { went.push(points); }, globe: { accompanies: () => following },
    visuals: { places: (id) => (id === "d1" ? [{ lon: 1, lat: 2 }] : []) }, workspace: { journal: (entry) => undo.push(entry.what) }, earth: { keepView: () => () => {} } });
  assert.deepEqual([await tools.call("go_to_drawing", { drawings: ["d1"] }), went.length], [{ stayed: "following" }, 0]);
  following = false;
  assert.deepEqual([await tools.call("go_to_drawing", { drawings: ["d2"] }), went.length], [{ stayed: "nowhere known" }, 0]);
  assert.deepEqual([await tools.call("go_to_drawing", { drawings: ["d1", "d2"] }), went, undo], [{ went: true }, [[{ lon: 1, lat: 2 }]], ["camera"]]);
});
