// The assistant in the page: its loop and memory, the arguments its tools take, its drawing rules and its sandbox.
import test from "node:test";
import assert from "node:assert/strict";
import { createAgent, factsCheck, fitMessages, leftWhole, recall, shorten, stepText } from "../../app/views/static/earth/agent.js";
import { brief, createAgentTools, fit, rank, sameMeaning } from "../../app/views/static/earth/agent-tools.js";
import { cleanSvg, fillLabel, inkOn, placeLabels, rampColor, scaleOf } from "../../app/views/static/earth/canvas.js";
import { clip, createCodeRunner } from "../../app/views/static/earth/code-runner.js";
import { chart } from "../../app/views/static/earth/figure.js";

// --- The loop --------------------------------------------------------------------------------------

/** An assistant whose model says these replies in turn, with tools that only note what they were asked. */
function assistant(replies, { provider = "gemini", closest = [], call = async () => ({ done: true }) } = {}) {
  const sent = [], used = [];
  const tools = { ready: async () => {}, state: () => ({ layers_on: [] }), titleOf: () => null, reset() {}, written: (text) => (text === "remove" ? { name: "remove", arguments: {} } : null), closest: async () => closest, call: async (name, args, about) => { used.push([name, args]); return call(name, args, about); } };
  const agent = createAgent({ api: "", tools, provider: () => provider, post: async (body) => { sent.push(structuredClone(body)); const next = replies.shift(); return typeof next === "function" ? next(body) : { text: "", calls: [], provider: "Test", usage: {}, ...next }; } });
  return { agent, sent, used, run: (text, options) => agent.run(text, { signal: new AbortController().signal, ...options }) };
}
const calls = (...list) => ({ calls: list.map(([name, args = {}], at) => ({ id: `c${at}`, name, arguments: args })) });

test("a request goes round until the model has nothing left to do, and each result goes back to it", async () => {
  const { run, sent, used } = assistant([calls(["query_data", { layer: "earthquakes" }]), calls(["draw", { title: "Top 2" }]), { text: "Marked both." }],
    { call: async (name) => (name === "query_data" ? { result: "r1", matched: 2 } : { drawing: "d1" }) });
  const pad = await run("mark the top two earthquakes");
  assert.equal(pad.answer, "Marked both.");
  assert.deepEqual(used.map(([name]) => name), ["query_data", "draw"]);
  assert.deepEqual(sent[2].messages.filter((message) => message.role === "tool").map((message) => message.result), [{ result: "r1", matched: 2 }, { drawing: "d1" }]);
  assert.deepEqual(pad.rounds.flatMap((round) => round.calls).map((call) => call.status), ["done", "done"]);
});

test("a tool that fails tells the model why, and the work goes on", async () => {
  let tries = 0;
  const { run, sent } = assistant([calls(["draw", { a: 1 }]), calls(["draw", { a: 1 }]), { text: "Done." }], { call: async () => { if (++tries < 3) throw new Error("Give at least one mark."); } });
  const pad = await run("mark it");
  const told = sent[2].messages.filter((message) => message.role === "tool").map((message) => message.result);
  assert.equal(told[0].failed, "Give at least one mark.");
  assert.match(told[1].note, /failed 2 times/);
  assert.equal(pad.ok, true);
});

test("the last request is remembered in words, and one that broke off says what it had done", async () => {
  const { run, sent } = assistant([{ text: "348 satellites." }, calls(["show_results", { results: ["r1"] }]), () => { throw new Error("The model could not be reached."); }, { text: "Hi." }]);
  await run("satellites over the USA");
  await assert.rejects(run("show them"), /could not be reached/);
  await run("and now?");
  const before = sent.at(-1).messages.slice(0, -1).map((message) => message.text);
  assert.equal(before[1], "348 satellites.");
  assert.match(before[3], /not finished: The model could not be reached\. Done before that: Show r1 on the globe/);
});

test("a provider's pause is waited out and told, and the request goes on", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { run } = assistant([{ wait: 3, note: "15 requests a minute." }, { text: "Here." }]), seen = [];
  const going = run("hello", { onStep: (pad) => { if (pad.waiting) { seen.push(pad.waiting); setImmediate(() => t.mock.timers.tick(3000)); } } });
  assert.equal((await going).answer, "Here.");
  assert.deepEqual(seen, [{ note: "15 requests a minute.", seconds: 3 }]);
});

test("a newer request stops an older one between its steps", async () => {
  const stop = new AbortController();
  const { run, used } = assistant([calls(["query_data"], ["draw"])], { call: async () => { stop.abort(); } });
  await assert.rejects(run("mark them", { signal: stop.signal }), /abort/i);
  assert.equal(used.length, 1);
});

test("a small model's claim is checked against what was really done", async () => {
  const { run, sent, used } = assistant([{ text: "I have marked them." }, calls(["draw", { title: "Top 2" }]), { text: "Marked two." }, { text: "DONE" }], { provider: "local", closest: ["layer earthquakes: Earthquakes"], call: async () => ({}) });
  const pad = await run("mark the top two earthquakes");
  assert.equal(pad.answer, "Marked two.");
  assert.deepEqual(used.map(([name]) => name), ["draw"]);
  assert.equal(sent.length, 4);
  assert.match(sent[0].messages.at(-1).text, /layer earthquakes: Earthquakes[^]*mark the top two earthquakes$/);
  assert.match(sent[1].messages.at(-1).text, /Changed on the map: nothing, .*Data read: none\..*has not happened/);
  assert.match(sent[3].messages.at(-1).text, /Changed on the map: Draw Top 2/);
});

test("a tool's bare name is taken as the call it meant, and a claim about nothing is never passed on", async () => {
  const named = assistant([{ text: "remove" }, calls(["remove", { what: "everything" }]), { text: "All gone." }, { text: "DONE" }], { provider: "local" });
  assert.equal((await named.run("remove all that")).answer, "All gone.");
  assert.deepEqual(named.used, [["remove", {}], ["remove", { what: "everything" }]]);
  const claim = assistant([{ text: "DONE" }, { text: "I removed it all." }, { text: "I removed it all." }, { text: "I removed it all." }, { text: "Yes." }], { provider: "local" });
  assert.match((await claim.run("remove all that")).answer, /could not do this.*nothing on the map was changed/);
  const known = assistant([{ text: "Paris." }, { text: "Paris." }, { text: "Paris." }, { text: "Paris." }, { text: "No." }], { provider: "local" });
  assert.equal((await known.run("what is the capital of France")).answer, "Paris.");
});

test("small talk stays small talk", async () => {
  const { run } = assistant([{ text: "Hello! What shall we look at?" }, { text: "CHAT" }], { provider: "local" });
  assert.equal((await run("hello")).answer, "Hello! What shall we look at?");
  assert.match(factsCheck("hi", []), /CHAT/);
});

test("finding is not marking: the check names the result that is still to be drawn", () => {
  const found = { name: "query_data", label: "Search earthquakes", result: { result: "r4" } };
  assert.match(factsCheck("mark them", [found]), /nothing is shown, marked or highlighted.*draw now with r4/);
  assert.match(factsCheck("mark them", [found, { name: "draw", label: "Draw Top 2" }]), /Changed on the map: Draw Top 2\..*DONE/);
  // The satellites over one country, asked for while the whole layer is on: the globe still shows all of them.
  const part = { name: "query_data", label: "Search", result: { result: "r1", layer: "all-satellites", in_result: 350, what: "satellites in USA", on_the_globe: "The whole layer is on, so everything in it shows, not only these." } };
  const all = { name: "set_layer", label: "Turn on all-satellites", args: { on: true }, result: { done: "On." } };
  assert.equal(leftWhole([all, part]), null); // the person's own layer, or another one
  const own = { ...all, args: { on: true, layer: "all-satellites" } };
  assert.equal(leftWhole([own, part]).result, "r1");
  assert.equal(leftWhole([own, part, { name: "show_results", label: "Show r1" }]), null);
  assert.match(factsCheck("night lights on", [{ name: "use_capability", label: "Use globe sunlight", result: { ok: true, changed: false } }]), /Changed on the map: nothing/);
  const broke = factsCheck("mark them", [found, { name: "draw", label: "Draw Top 2", status: "failed", note: "No row has a value for none." }]);
  assert.match(broke, /Changed on the map: nothing.*Not done, because it failed: Draw Top 2 \(No row has/);
  assert.doesNotMatch(factsCheck("mark them", [{ name: "draw", label: "a", status: "failed", note: "x" }, { name: "draw", label: "b", status: "done" }]), /Not done/);
  assert.match(factsCheck("x", [{ name: "set_layer", label: "Turn on flights", args: { on: true } }]), /Turn on flights \(all of it/);
});

test("the conversation stays within the model's room: the oldest results shrink first, ids and counts stay", () => {
  const big = { result: "r1", matched: 9, rows: Array.from({ length: 200 }, (_, at) => ({ at, title: "x".repeat(20) })) };
  const messages = [{ role: "user", text: "go" }, ...["a", "b", "c", "d", "e"].map((id) => ({ role: "tool", id, name: "query_data", result: structuredClone(big) }))];
  fitMessages(messages, 25000);
  assert.deepEqual([messages[1].result.result, messages[1].result.matched, messages[1].result.rows], ["r1", 9, undefined]);
  assert.equal(messages.at(-1).result.rows.length, 200);
  assert.ok(shorten(big).earlier);
  const turns = Array.from({ length: 10 }, (_, at) => ({ text: `q${at}`, answer: `a${at}` }));
  assert.deepEqual(recall(turns, { turns: 2, conversation: 9999 }).map((one) => one.text), ["q8", "a8", "q9", "a9"]);
});

test("steps read as plain words", () => {
  const titles = (id, row) => (id === "r1" ? (row ? "M7.1 Hokkaido" : "Top 2 Earthquakes") : null);
  assert.equal(stepText("query_data", { layer: "earthquakes", areas: [{ place: "Japan" }], rank: { by: "depth_km" } }), "Search earthquakes in Japan, highest depth km first");
  assert.equal(stepText("show_results", { results: ["r1"] }, titles), "Show Top 2 Earthquakes on the globe");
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

test("the ways models write where a mark goes all mean one thing", () => {
  assert.deepEqual(sameMeaning({ type: "marker", result: "r1" }).at, ["r1"]);
  assert.deepEqual(sameMeaning({ type: "marker", result: "r1", items: [1, 2] }).at, ["r1#1", "r1#2"]);
  assert.deepEqual(sameMeaning({ type: "text", lat: 30, lon: -97 }).at, ["30, -97"]);
  assert.deepEqual(sameMeaning({ type: "marker", at: "r1", picture: "<svg></svg>" }), { type: "marker", svg: "<svg></svg>", at: ["r1"] });
  assert.deepEqual(sameMeaning({ type: "marker", at: ["27.175", "78.042"] }).at, ["27.175, 78.042"]);
  assert.deepEqual(sameMeaning({ type: "line", at: [1, 2, 3, 4] }).at, ["1, 2", "3, 4"]);
  assert.deepEqual(sameMeaning({ type: "marker", at: ["Paris", "Rome"] }).at, ["Paris", "Rome"]);
  assert.deepEqual(sameMeaning({ type: "arrow", at: ["Hyderabad", { place: "London" }] }).at, ["Hyderabad", "London"]);
});

test("every model is asked on its own whether the person wants the view to move", async () => {
  let wanted;
  const { run, sent } = assistant([calls(["move_camera"]), { text: "Yes." }, { text: "There." }], { call: async (name, args, { wants }) => { wanted = await wants(); return {}; } });
  await run("take me to Paris");
  assert.equal(wanted, true);
  assert.match(sent[1].messages[0].text, /The person wrote: "take me to Paris"/);
  assert.equal(sent[1].tools, false);
});

test("a place is found as a place, not mistaken for a layer or for nothing", async (t) => {
  const { tools } = await toolsOver(t);
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => { asked.push(String(url)); return Response.json([["Apple Park", -122, 37.3], ["Apple Park West", -120, 37]].map(([title, lon, lat]) => ({ geometry: { type: "Point", coordinates: [lon, lat] }, properties: { title, subtitle: "Cupertino" } }))); });
  const found = await tools.call("find_capability", { about: "Apple Park", kind: "layer" });
  assert.equal(found.places[0].name, "Apple Park");
  assert.match(found.places_note, /not layers/);
  assert.match(asked[0], /bundled=true/); // what someone is looking for goes to no outside service
  assert.equal((await tools.call("find_capability", { about: "park" })).places, undefined);
});

test("a result's id is never taken for a place of that name, and a question about them is told when it looked elsewhere", async (t) => {
  const { tools, flown } = await toolsOver(t);
  await tools.call("query_data", { layer: "earthquakes", rank: { by: "magnitude", top: 2 } });
  await tools.call("move_camera", { place: "r1", asked_with: "zoom in on them", those_words_ask: "to go, fly, zoom, turn or look somewhere" }, { said: ["zoom in on them"] });
  assert.deepEqual(flown, [["Kamchatka", "Hokkaido"]]);
  const filters = [{ field: "magnitude", op: ">", value: 7.1 }];
  assert.match((await tools.call("query_data", { layer: "earthquakes", filters })).searched_everything, /not at r1.*inside_result: r1/);
  assert.equal((await tools.call("query_data", { layer: "earthquakes", filters, areas: [{ place: "Japan" }] })).searched_everything, undefined);
});

test("the closest things come first whatever their kind, with the place a request names", async (t) => {
  const { tools } = await toolsOver(t, { catalog: [{ id: "lee", name: "Lee County Florida imagery", category: "Maps", mode: "overlay" }, { id: "satellites", name: "Brightest satellites", category: "Satellites", mode: "data" }], datasets: { "all-satellites": ["satellites"] }, whole: { satellites: "all-satellites", "brightest-satellites": "satellites" } });
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => { asked.push(decodeURIComponent(url)); return Response.json([{ geometry: { type: "Point", coordinates: [78.042, 27.175] }, properties: { title: "Taj Mahal", subtitle: "Tomb" } }]); });
  assert.match((await tools.call("find_capability", { about: "sea floor", kind: "layer" })).other_kinds_that_fit[0], /"globe\.seafloor"/);
  assert.match((await tools.closest("turn on the sea flor"))[0], /^use_capability name "globe\.seafloor", value true or false/);
  assert.match((await tools.closest("show me the Taj Mahal"))[0], /^place Taj Mahal: Tomb.*27\.175, 78\.042/);
  assert.match(asked.at(-1), /q=Taj Mahal$/);
  assert.ok((await tools.closest("brightest satellites")).some((line) => line.startsWith("layer brightest-satellites: Brightest")));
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

/** The real tools over a small world: two earthquakes, a canvas that notes what it draws, a camera that notes its moves. */
async function toolsOver(t, { catalog = [], switched = [], datasets = {}, whole = {}, act = null, actions = null, rows = [["Kamchatka", 7.2, 158, 53], ["Hokkaido", 7.1, 144, 42]] } = {}) {
  const features = rows.map(([title, magnitude, lon, lat]) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: { title, Magnitude: magnitude } }));
  const { execFileSync } = await import("node:child_process");
  toolsOver.specs ??= JSON.parse(execFileSync(process.env.PYTHON ?? ".venv/bin/python", ["-c", "import json; from app.services import agent; print(json.dumps(agent.schemas()))"], { encoding: "utf8" }));
  t.mock.method(globalThis, "fetch", async () => Response.json({ matched: features.length, examined: 400, features, fields: { title: "title", magnitude: "Magnitude" }, coverage: { complete: true } }));
  const drawn = [], flown = [], shown = [], acts = [], stayed = [];
  const { itemsOf } = await import("../../app/views/static/earth/globe-results.js");
  const globe = { shown: [], focus: null, viewArea: () => ({}), spot: (item) => ({ lon: item.lon, lat: item.lat, height: 0 }), keep: (result, layer, name) => ({ name, layer, result, items: itemsOf(result, layer), groups: [] }),
    show: (sets, options) => { shown.push([sets, options]); globe.shown = sets; }, flyTo: async (items) => { flown.push(items.map((item) => item.title)); return "Flew."; } };
  const canvas = { has: () => false, list: () => [], draw: async (title, marks) => { drawn.push(marks); return { title, markers: marks.flatMap((mark) => mark.things ?? []), groups: marks.map((mark, index) => ({ index, type: mark.type, meaning: mark.meaning, count: mark.things?.length ?? 1 })) }; } };
  const tools = createAgentTools({ api: "/api/v1", specs: async () => ({ tools: toolsOver.specs, whole, actions: actions ?? { navigate: { description: "Show a route", offered: true, properties: {}, required: [] } }, datasets }), globe: { ...globe, setLayer: async ({ layer }) => { switched.push(layer); return "On."; } }, canvas,
    layers: { state: (id) => { const layer = catalog.find((one) => one.id === id); return layer ? { layer } : null; }, catalog, active: () => [] }, dispatcher: { act: act ?? (async (...all) => { acts.push(all); return { note: "ok" }; }) }, workspace: { journal() {} }, earth: { center: () => ({ lat: 12, lon: 34 }), sees: () => true, stay: async (work) => { stayed.push(1); return work(); } }, results: {}, context: () => ({}), drawnShape: () => null, pointer: () => null });
  return { tools, drawn, flown, shown, acts, stayed };
}

test("the top two earthquakes are found and marked, and the camera stays", async (t) => {
  const { tools, drawn, flown } = await toolsOver(t);
  const found = await tools.call("query_data", { layer: "earthquakes", rank: { by: "magnitude", top: 2 } });
  assert.deepEqual([found.result, found.matched, found.rows[0].title], ["r1", 2, "Kamchatka"]);
  const made = await tools.call("draw", { title: "Strongest", marks: [{ type: "marker", at: ["r1"], color: "red", meaning: "Strongest earthquakes", number: true, label: "M{magnitude}" }] });
  assert.deepEqual(drawn[0][0].things.map((thing) => [thing.lon, thing.lat]), [[158, 53], [144, 42]]);
  assert.match(made.camera, /left where the person has it/);
  assert.equal(flown.length, 0);
});

test("the view moves only when the person's own words ask for it", async (t) => {
  const { tools, flown } = await toolsOver(t);
  await tools.call("query_data", { layer: "earthquakes" });
  const go = (asked_with, those_words_ask, about) => tools.call("move_camera", { result: "r1", item: 1, asked_with, those_words_ask }, about);
  const going = "to go, fly, zoom, turn or look somewhere";
  await assert.rejects(go("mark", "to show, mark, draw, find or compare things", { said: ["mark the top two"] }), /does not ask for the view to move/);
  await assert.rejects(go("fly there", going, { said: ["mark the top two"] }), /did not say "fly there"/);
  await assert.rejects(go("mark", going, { said: ["mark the top two"], wants: async () => false }), /does not ask.*whatever words/);
  assert.equal(flown.length, 0);
  await go("fly to the first", going, { said: ["Fly to the first!"] });
  assert.deepEqual(flown, [["Kamchatka"]]);
});

test("an action that would also fly somewhere stays, unless going there was asked for", async (t) => {
  const { tools, acts, stayed } = await toolsOver(t);
  assert.match((await tools.call("use_capability", { name: "navigate" })).camera, /left where/);
  assert.equal(stayed.length, 1);
  assert.equal((await tools.call("use_capability", { name: "navigate", go_there: true })).camera, undefined);
  assert.deepEqual([stayed.length, acts.length], [1, 2]);
});

test("a named place is drawn where it is, not where the person looks", async (t) => {
  const { tools, drawn } = await toolsOver(t);
  t.mock.method(globalThis, "fetch", async (url) => { assert.match(String(url), /places\?q=Texas$/); return Response.json([{ type: "Feature", geometry: { type: "Point", coordinates: [-99, 31] }, properties: { title: "Texas", Kind: "state" } }]); });
  await tools.call("draw", { title: "x", marks: [{ type: "marker", at: ["Texas"], color: "red", meaning: "Texas" }] });
  assert.deepEqual([drawn[0][0].things[0].lon, drawn[0][0].things[0].lat], [-99, 31]);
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

test("a call written as words is read as that call, and a sentence is not", async (t) => {
  const { tools } = await toolsOver(t);
  await tools.ready();
  assert.deepEqual(tools.written("look_at_map"), { name: "look_at_map", arguments: {} });
  assert.deepEqual(tools.written("remove everything"), { name: "remove", arguments: { what: "everything" } });
  assert.deepEqual(tools.written('remove("d1")'), { name: "remove", arguments: { what: "d1" } });
  for (const text of ["Paris", "draw a circle", "remove the old marks from the map", "I can remove everything."]) assert.equal(tools.written(text), null);
});

test("a tool says what would work when something is missing or misnamed", async (t) => {
  const { tools } = await toolsOver(t);
  await assert.rejects(tools.call("show_results", { results: ["r9"] }), /no result called r9.*query_data first/);
  await tools.call("query_data", { layer: "earthquakes" });
  await assert.rejects(tools.call("read_rows", { result: "r9" }), /There is: r1/);
  await assert.rejects(tools.call("read_rows", { result: "r1", fields: ["elevation"] }), /no field called elevation.*magnitude/);
  await assert.rejects(tools.call("draw", { title: "x", marks: [{ type: "marker", at: [], color: "red", meaning: "m" }] }), /"r1" for/);
  await assert.rejects(tools.call("use_capability", { name: "navigat" }), /navigate/);
  await assert.rejects(tools.call("run_code", { purpose: "x", code: "1" }, { without: ["run_code"] }), /no tool called run_code/);
  await assert.rejects(tools.call("query_data", { _unreadable: "{" }), /not valid JSON/);
});

// --- Marks anyone can read ---------------------------------------------------------------------------

test("ink on a marker is the one easier to read", () => {
  assert.equal(inkOn([240, 228, 66]), "#000000");
  assert.equal(inkOn([0, 60, 120]), "#ffffff");
});

test("a label takes a row's own values and leaves out what it lacks", () => {
  assert.equal(fillLabel("M{magnitude} {title} {nothing}", { magnitude: 7.1, title: "Hokkaido" }), "M7.1 Hokkaido");
  assert.equal(fillLabel("{population}", { population: 1234567 }), "1,234,567");
});

test("values set sizes and colors, and a missing one is not the smallest", () => {
  const scale = scaleOf([10, "20", null, 30]);
  assert.deepEqual([scale(10), scale(20), scale(30), scale(null)], [0, 0.5, 1, null]);
  assert.equal(rampColor(0), "rgb(68, 1, 84)");
  assert.equal(rampColor(1), "rgb(253, 231, 37)");
});

test("labels never cover each other, and one without room waits", () => {
  const box = (x, y) => ({ x, y, radius: 10, width: 60, height: 18 });
  assert.deepEqual(placeLabels([box(100, 100), box(400, 100)]), [[1, 0], [1, 0]]);
  const [first, second] = placeLabels([box(100, 100), box(130, 100)]);
  assert.notDeepEqual(first, second);
  assert.ok(placeLabels(Array.from({ length: 12 }, () => box(100, 100))).includes(null));
});

test("the model's own symbol keeps its shapes and loses everything that could act or load", () => {
  const svg = cleanSvg('<svg viewBox="0 0 9 9" onload="x()"><script>alert(1)</script><image href="https://evil.example/a.png"/><a href="javascript:x()"><path d="M0 0" fill="url(#g)" onclick=\'y()\'/></a><rect style="fill:url(https://evil.example)"/></svg>');
  assert.doesNotMatch(svg, /script|onload|onclick|evil|javascript/i);
  assert.match(svg, /<path d="M0 0" fill="url\(#g\)"/);
  assert.match(svg, /^<svg xmlns=/);
  for (const bad of ["<div></div>", "<svg>", "<!DOCTYPE x><svg></svg>", `<svg>${" ".repeat(60001)}</svg>`]) assert.throws(() => cleanSvg(bad));
});

test("a chart writes every value out, in the picture and in words, and escapes names", () => {
  const { svg, text } = chart({ kind: "bars", unit: "MW", values: [{ label: "Gravelines <1>", value: 5460 }, { label: "Paluel", value: 5320 }] });
  assert.equal(text, "Gravelines <1>: 5,460 MW; Paluel: 5,320 MW.");
  assert.match(svg, /Gravelines &lt;1&gt;/);
  assert.match(chart({ kind: "line", values: [{ label: "Mon", value: 3 }, { label: "Tue", value: 9 }] }).svg, /polyline/);
  assert.throws(() => chart({ values: [{ label: "a", value: "many" }] }), /needs values/);
  assert.throws(() => chart({ values: Array.from({ length: 31 }, (_, at) => ({ label: `${at}`, value: at })) }), /room for 30/);
});

// --- The sandbox's keeper ------------------------------------------------------------------------------

function runner(script, limits) {
  const made = { ended: false, replies: [] };
  const run = createCodeRunner({ url: "x", rows: () => [{ lat: 1 }], picture: () => "p1", call: async (name) => ({ did: name }),
    ...(limits ? { limits: { code: 100, quiet: 30, total: 60, calls: 2, picture: 10, logs: 3, ...limits } } : {}),
    makeWorker: () => { const worker = { terminate() { made.ended = true; }, postMessage(data) { if (data.type === "reply") made.replies.push(data); queueMicrotask(() => script(worker, data, made)); } }; return worker; } });
  return { run, made };
}
const say = (worker, data) => worker.onmessage({ data });

test("code reaches the map only through tool calls, and its worker always ends", async () => {
  const { run, made } = runner((worker, data) => (data.type === "run" ? say(worker, { type: "call", id: 1, name: "draw", args: {} }) : say(worker, { type: "done", value: data.value })));
  assert.deepEqual(await run("return 1"), { value: { did: "draw" }, calls: 1 });
  assert.ok(made.ended);
});

test("code that loops, calls without end or starts other code is stopped or refused", async () => {
  const loop = runner(() => {}, {});
  await assert.rejects(loop.run("for(;;);"), /endless loop/);
  assert.ok(loop.made.ended);
  const many = runner((worker, data, made) => (made.replies.length < 3 ? say(worker, { type: "call", id: made.replies.length, name: made.replies.length ? "draw" : "run_code" }) : say(worker, { type: "done" })), {});
  await many.run("x");
  assert.match(many.made.replies[0].error, /cannot start other code/);
  assert.match(many.made.replies[2].error, /more than 2 calls/);
  await assert.rejects(runner(() => {}, {}).run("x".repeat(101)), /too long/);
  const stop = new AbortController(), kept = runner(() => {}), going = kept.run("wait", stop.signal);
  stop.abort();
  await assert.rejects(going, /abort/i);
  assert.ok(kept.made.ended);
});

test("a long value is cut and says how much was left out", () => {
  const cut = clip(Array.from({ length: 1000 }, (_, at) => ({ at })), 500);
  assert.equal(cut.first.length + cut.left_out, 1000);
  assert.deepEqual(clip({ a: 1 }), { a: 1 });
  const answer = clip({ result: "r1", matched: 300, rows: Array.from({ length: 300 }, (_, n) => ({ n })) }, 500);
  assert.deepEqual([answer.result, answer.matched, answer.rows.length + answer.left_out_here.rows], ["r1", 300, 300]);
});
