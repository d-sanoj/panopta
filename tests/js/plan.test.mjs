import test from "node:test";
import assert from "node:assert/strict";
import { changed, createPlanRunner, exactKey, itemsOf, rowKey } from "../../app/views/static/earth/plan-runner.js";
import { coverageText, factsText, sameNumbers, searchText } from "../../app/views/static/earth/plan-text.js";

const plane = (title, icao, speed, lon = 0) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, 0] },
  properties: { title, "ICAO address": icao, "Ground speed (kt)": speed } });
const answer = (features, more = {}) => ({ matched: features.length, examined: 900, returned: features.length, features, limited: false, scope: {},
  fields: { title: "title", icao_address: "ICAO address", ground_speed_kt: "Ground speed (kt)" }, fetched_at: "2026-12-18T00:00:00Z",
  coverage: { complete: true, reason: "", age_seconds: 12 }, result_id: "r1", ...more });

// A globe that only keeps track: what is pinned, what is undone, where results are shown.
function globe(t, replies) {
  const log = { asked: [], acts: [] }, states = new Map(), edits = [];
  const state = (id) => { if (!states.has(id)) states.set(id, { selected: false, status: "ok", features: null, layer: { id, name: id, mode: "data" } }); return states.get(id); };
  const results = { current: null, close() { for (const id of Object.keys(this.current?.pins ?? {})) Object.assign(state(id), { selected: false, features: null }); this.current = null; } };
  const showSets = (sets) => {
    results.close();
    const pins = {};
    for (const set of sets) for (const item of set.items) (pins[item.layer] ??= [[], {}])[0].push(item.feature);
    for (const [id, [features]] of Object.entries(pins)) Object.assign(state(id), { selected: true, features });
    results.current = { pins, items: [] };
    return { pins, arrived: null, close: () => results.close() };
  };
  const opacity = new Map();
  const layers = { state, spotlight: null, setSpotlight(spec) { this.spotlight = spec; return spec ? 1 : 0; }, opacityOf: (id) => opacity.get(id) ?? 1,
    setOpacity: (id, value) => opacity.set(id, value), setLayer: (id, on) => { state(id).selected = on; }, onChange: () => () => {} };
  const workspace = { journal: (edit) => edits.push(edit), forget() {}, clearAll() { const n = edits.length; while (edits.length) edits.pop().remove({ still: true }); return n; },
    undoLast() { while (edits.length) { const edit = edits.pop(); if (edit.remove() !== false) return edit.name; } return null; } };
  const camera = { positionWC: { clone: () => ({}) }, heading: 0, pitch: 0, roll: 0, setView() {} };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const body = JSON.parse(options?.body ?? "{}");
    log.asked.push({ url, body });
    const reply = typeof replies === "function" ? await replies(url, body, options) : replies.shift();
    return reply instanceof Response ? reply : Response.json(reply);
  });
  const runner = createPlanRunner({ api: "/api/v1", earth: { viewer: { camera }, center: () => ({ lat: 1, lon: 2 }) }, layers, results, workspace, showSets,
    air: { following: null, stop() {} }, space: { riding: null, stopRide() {} }, info: { current: null },
    act: async (name, args) => { log.acts.push([name, args]); return { note: `did ${name}` }; }, use: async () => ({ ok: true, note: "used" }), script: async () => ({ note: "" }) });
  const run = (...steps) => runner.run(steps, { signal: new AbortController().signal });
  return { log, layers, results, runner, run, state, edits };
}
const SHOW = { do: "show", layer: "flights", name: "Aircraft", scope: { kind: "region", name: "Texas" }, query: {} };

test("rows keep their exact identity: same titles differ, text IDs keep their case rules", () => {
  const [a, b] = itemsOf({ features: [plane("N1", "ABC123", 1), plane("N1", "abc124", 1)] }, "flights");
  assert.notEqual(rowKey(a), rowKey(b));
  assert.deepEqual(exactKey(a), { key: "ICAO address", value: "abc123" });
  assert.equal(exactKey({ title: "A fire" }), null);
});

test("the last search changes only where asked, and drops an order another subject does not have", () => {
  const last = { layer: "flights", name: "Aircraft", scope: { kind: "region", name: "France" }, query: { limit: 3, sort: "ground_speed_kt", filters: [{ field: "altitude", op: ">", value: 1 }] } };
  assert.deepEqual(changed(last, { scope: { kind: "region", name: "Germany" } }).query, last.query);
  assert.equal(changed(last, { query: { limit: 2 } }).query.limit, 2);
  assert.deepEqual(changed(last, { query: { filters: [{ field: "altitude", op: "<", value: 5 }] } }).query.filters, [{ field: "altitude", op: "<", value: 5 }]);
  assert.equal(changed(last, { layer: "earthquakes" }).query.sort, undefined);
});

test("a search shows exactly its matches, and only the region is sent: no radius, limit or order", async (t) => {
  const { run, log, state } = globe(t, [answer([plane("A", "a1", 1), plane("B", "b2", 2)])]);
  const { done, ok } = await run(SHOW);
  assert.ok(ok);
  assert.equal(state("flights").features.length, 2);
  const { body } = log.asked[0];
  assert.equal(body.region, "Texas");
  for (const key of ["radius_km", "limit", "sort", "lat", "bbox"]) assert.equal(body[key], undefined, key);
  assert.match(done[0].note, /^Showing 2 aircraft in Texas\. 1\. A, 2\. B\. Checked 900 records from 12 s ago\.$/);
});

test("a question reads the data and leaves the globe alone", async (t) => {
  const { run, results, edits } = globe(t, [answer([plane("A", "a1", 1)], { matched: 739 })]);
  const { done } = await run({ ...SHOW, do: "read" });
  assert.match(done[0].note, /There are 739 aircraft in Texas/);
  assert.equal(results.current, null);
  assert.equal(edits.length, 0);
});

test("nothing found closes the old results, and it and those then mean nothing until the next search", async (t) => {
  const { run, results, runner } = globe(t, [answer([plane("A", "a1", 1)]), answer([])]);
  await run(SHOW);
  assert.ok(results.current);
  const { done } = await run({ ...SHOW, scope: { kind: "region", name: "Lesotho" } }, { do: "highlight", target: { kind: "it" } });
  assert.match(done[0].note, /There are no aircraft in Lesotho/);
  assert.equal(done[1].skipped, true);
  assert.equal(results.current, null);
  assert.equal(runner.context().focus, null);
  assert.match(runner.context().last_search_failed, /found no aircraft/);
  const later = await run({ do: "highlight", target: { kind: "item", number: 1 } });
  assert.equal(later.ok, false);
});

test("a source that is down is a failure, never zero, and keeps what was on the globe", async (t) => {
  const { run, results } = globe(t, [answer([plane("A", "a1", 1)]), new Response('{"detail":"Aircraft positions did not answer."}', { status: 502 })]);
  await run(SHOW);
  const { done, ok } = await run({ ...SHOW, scope: { kind: "region", name: "India" } });
  assert.equal(ok, false);
  assert.equal(done[0].note, "Aircraft positions did not answer.");
  assert.ok(results.current);
});

test("undo takes back one change at a time and brings earlier results back", async (t) => {
  const { run, state, layers } = globe(t, [answer([plane("A", "a1", 1), plane("B", "b2", 2)]), answer([plane("C", "c3", 1)])]);
  await run(SHOW);
  await run({ do: "highlight", target: { kind: "item", number: 2 } });
  assert.deepEqual(layers.spotlight.exact, { key: "ICAO address", value: "b2" });
  await run({ ...SHOW, scope: { kind: "region", name: "India" } });
  assert.deepEqual(state("flights").features.map((feature) => feature.properties.title), ["C"]);
  await run({ do: "undo" });
  assert.deepEqual(state("flights").features.map((feature) => feature.properties.title), ["A", "B"]);
  await run({ do: "undo" });
  assert.equal(layers.spotlight, null);
  await run({ do: "clear_marks" });
  assert.equal(state("flights").selected, false);
  const { done } = await run({ do: "undo" });
  assert.match(done[0].note, /nothing of mine left/);
});

test("keeping both groups draws them together", async (t) => {
  const { run, state } = globe(t, [answer([plane("A", "a1", 1)]), answer([plane("X", "x9", 1, 1)])]);
  await run({ ...SHOW, layer: "earthquakes" });
  await run({ ...SHOW, layer: "airports", keep: true, scope: { kind: "near_results", radius_km: 30 } });
  assert.equal(state("earthquakes").features.length, 1);
  assert.equal(state("airports").features.length, 1);
});

test("a newer request stops an older one before it touches the globe", async (t) => {
  const { runner, results } = globe(t, () => new Promise((resolve) => setTimeout(() => resolve(answer([plane("A", "a1", 1)])), 20)));
  const controller = new AbortController();
  const old = runner.run([SHOW], { signal: controller.signal });
  controller.abort();
  await assert.rejects(old, /abort/i);
  assert.equal(results.current, null);
});

test("an unknown field goes back to the model once, before anything has happened", async (t) => {
  const { run } = globe(t, [new Response('{"detail":"Unknown field velocity. Available fields: ground_speed_kt"}', { status: 422 })]);
  assert.match((await run(SHOW)).repair, /Unknown field velocity/);
});

test("a layer's opacity comes back to what it was", async (t) => {
  const { run, layers } = globe(t, []);
  layers.setOpacity("world-radar", 0.7);
  const { done } = await run({ do: "layer", layer: "world-radar", name: "Radar", set: "opacity", opacity: 0.4 }, { do: "layer", layer: "world-radar", name: "Radar", set: "restore" });
  assert.match(done[0].note, /now at 40%/);
  assert.equal(layers.opacityOf("world-radar"), 0.7);
});

test("answers separate none from unknown, and say what was not ranked", () => {
  const none = answer([], { coverage: { complete: false, reason: "Only Norway is covered.", age_seconds: 5 } });
  assert.match(searchText({ name: "Ships", scope: SHOW.scope, result: none, items: [] }), /does not mean there are none.*Only Norway is covered/);
  const ranked = answer([plane("A", "a1", 512)], { matched: 40, limited: true, ranked_by: "ground_speed_kt", order: "desc", without_measurement: 3 });
  const text = searchText({ name: "Aircraft", scope: SHOW.scope, result: ranked, items: itemsOf(ranked, "flights"), drawn: 1 });
  assert.match(text, /The highest ground speed of 40 aircraft in Texas: A \(512 kt\)\. 3 more do not report it/);
  assert.match(coverageText(none), /Checked 900 records from 5 s ago/);
  assert.equal(factsText({ title: "A", type: "B738", url: "https://x", source_layer: "q" }, { type: "Type" }), "A: type B738.");
});

test("a reworded answer may not bring a number of its own", () => {
  assert.ok(sameNumbers("Hay 1.234 aviones", "There are 1,234 aircraft."));
  assert.ok(!sameNumbers("Hay 1.235 aviones", "There are 1,234 aircraft."));
});
