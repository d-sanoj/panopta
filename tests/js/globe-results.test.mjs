// Exact results on the globe: the rows asked for and no others, in one go, and every change taken back one at a time.
import test from "node:test";
import assert from "node:assert/strict";
import { createGlobeResults, exactKey, itemsOf, rowKey } from "../../app/views/static/earth/globe-results.js";

const plane = (title, icao, lon = 0) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, 0] }, properties: { title, "ICAO address": icao } });
const answer = (features, more = {}) => ({ matched: features.length, features, fields: {}, coverage: { complete: true }, ...more });

// A globe that only keeps track: what is pinned, what color it has, what can be undone.
function globe({ lose = null } = {}) {
  const states = new Map(), edits = [], moves = [];
  const state = (id) => { if (!states.has(id)) states.set(id, { selected: false, status: "ok", features: null, layer: { id, name: id, mode: "data" } }); return states.get(id); };
  const results = { current: null, close() { for (const id of Object.keys(this.current?.pins ?? {})) Object.assign(state(id), { selected: false, features: null }); this.current = null; } };
  const showSets = (sets, options) => {
    moves.push(options.move);
    results.close();
    const pins = {};
    for (const set of sets) for (const item of set.items) (pins[item.layer] ??= [[], {}])[0].push(item.feature);
    for (const [id, [features]] of Object.entries(pins)) Object.assign(state(id), { selected: true, features });
    results.current = { pins, items: [] };
    return { pins, close: () => results.close() };
  };
  const opacity = new Map(), look = { tints: [] };
  const layers = { state, spotlight: null, setTints: (next) => { look.tints = next; }, held: (id) => (state(id).features ?? []).filter((feature) => !lose?.(feature)),
    opacityOf: (id) => opacity.get(id) ?? 1, setOpacity: (id, value) => opacity.set(id, value), setLayer: (id, on) => { state(id).selected = on; }, onChange: () => () => {} };
  const workspace = { journal: (edit) => edits.push(edit), forget() {} };
  const viewer = { camera: { positionWC: { clone: () => ({}) }, heading: 0, pitch: 0, roll: 0, setView() {} } };
  const made = createGlobeResults({ api: "/api/v1", earth: { viewer, center: () => ({ lat: 1, lon: 2 }) }, layers, results, workspace, showSets,
    air: { following: null, stop() {} }, space: { riding: null, stopRide() {} }, info: { current: null } });
  const titles = (id) => (state(id).features ?? []).map((feature) => feature.properties.title);
  return { made, state, layers, look, edits, moves, titles, results, undo: () => edits.pop().remove() };
}

test("rows keep their exact identity: same titles differ, text IDs keep their case rules", () => {
  const [a, b] = itemsOf({ features: [plane("N1", "ABC123"), plane("N1", "abc124")] }, "flights");
  assert.notEqual(rowKey(a), rowKey(b));
  assert.deepEqual(exactKey(a), { key: "ICAO address", value: "abc123" });
  assert.equal(exactKey({ title: "A fire" }), null);
});

test("showing draws exactly those rows, never moves the camera, and undo brings the earlier ones back", () => {
  const { made, titles, moves, undo, results } = globe();
  const first = made.keep(answer([plane("A", "a1"), plane("B", "b2")]), "flights", "Two"), second = made.keep(answer([plane("C", "c3")]), "flights", "One");
  made.show([first]);
  assert.deepEqual(titles("flights"), ["A", "B"]);
  made.show([second]);
  assert.deepEqual(titles("flights"), ["C"]);
  undo();
  assert.deepEqual(titles("flights"), ["A", "B"]);
  assert.deepEqual(made.shown, [first]);
  undo();
  assert.equal(results.current, null);
  assert.ok(moves.every((move) => move === false));
});

test("beside keeps what is shown, and each set can be taken off on its own", () => {
  const { made, state, undo } = globe();
  const quakes = made.keep(answer([plane("Q", "q1")]), "earthquakes", "Quakes"), ports = made.keep(answer([plane("P", "p1")]), "airports", "Airports");
  made.show([quakes]);
  made.show([ports], { beside: true });
  assert.deepEqual(made.shown.map((set) => set.name), ["Quakes", "Airports"]);
  assert.equal(made.hide([quakes]), 1);
  assert.equal(state("earthquakes").selected, false);
  assert.equal(state("airports").selected, true);
  undo();
  assert.equal(state("earthquakes").selected, true);
  assert.equal(made.hide([made.keep(answer([plane("X", "x")]), "flights", "Never shown")]), 0);
});

test("a color goes to that result's icons and comes off again", () => {
  const { made, look, undo } = globe();
  const set = made.keep(answer([plane("A", "a1")]), "flights", "India"), other = made.keep(answer([plane("B", "b2")]), "flights", "Pakistan");
  made.show([set], { color: "orange" });
  made.show([other], { color: "blue", beside: true });
  assert.deepEqual(look.tints.map((tint) => [tint.color, [...tint.keys]]), [["orange", ["icao_address:a1"]], ["blue", ["icao_address:b2"]]]);
  undo();
  assert.deepEqual(look.tints.map((tint) => tint.color), ["orange"]);
});

test("a globe that does not take every row is said so, and what was there comes back", () => {
  const { made, titles } = globe({ lose: (feature) => feature.properties.title === "B" });
  made.show([made.keep(answer([plane("A", "a1")]), "flights", "One")]);
  assert.throws(() => made.show([made.keep(answer([plane("C", "c3"), plane("B", "b2")]), "flights", "Two")]), /did not take 1 of the flights results, so I put back what was there/);
  assert.deepEqual(titles("flights"), ["A"]);
});

test("a layer's switch and strength come back with undo", async () => {
  const { made, layers, undo, state } = globe();
  const signal = new AbortController().signal;
  layers.setOpacity("world-radar", 0.7);
  assert.match(await made.setLayer({ layer: "world-radar", name: "Radar", set: "opacity", opacity: 0.4 }, signal), /40% opacity/);
  undo();
  assert.equal(layers.opacityOf("world-radar"), 0.7);
  assert.equal(state("world-radar").selected, false);
  assert.match(await made.setLayer({ layer: "airports", name: "Airports", set: "on" }, signal), /Turned Airports on/);
  assert.match(await made.setLayer({ layer: "airports", name: "Airports", set: "on" }, signal), /already on/);
});
