// Exact results on the globe: the rows asked for and no others, in one go, and every change taken back one at a time.
import test from "node:test";
import assert from "node:assert/strict";
import { createGlobeResults, exactKey, itemsOf, moves, movingAgain, rowKey } from "../../app/views/static/earth/globe-results.js";

const plane = (title, icao, lon = 0) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, 0] }, properties: { title, "ICAO address": icao } });
const answer = (features, more = {}) => ({ matched: features.length, features, fields: {}, coverage: { complete: true }, ...more });

// A globe that only keeps track: what is pinned, what is followed, what can be undone.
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
  const opacity = new Map(), following = { key: null };
  const layers = { state, spotlight: null, held: (id) => (state(id).features ?? []).filter((feature) => !lose?.(feature)),
    opacityOf: (id) => opacity.get(id) ?? 1, setOpacity: (id, value) => opacity.set(id, value), setLayer: (id, on) => { state(id).selected = on; }, onChange: () => () => {} };
  const workspace = { journal: (edit) => edits.push(edit), forget() {} };
  const viewer = { camera: { positionWC: { clone: () => ({}) }, heading: 0, pitch: 0, roll: 0, setView() {} } };
  const made = createGlobeResults({ api: "/api/v1", earth: { viewer, center: () => ({ lat: 1, lon: 2 }) }, layers, results, workspace, showSets,
    air: { get following() { return following.key ? following : null; }, positionOf: () => null, follow(_, feature) { following.key = feature.properties["ICAO address"]; }, stop() { following.key = null; },
      reckon: (feature) => () => ({ lon: feature.geometry.coordinates[0], lat: feature.geometry.coordinates[1], height: 900 }) }, space: { riding: null, stopRide() {},
      reckon: (feature) => () => ({ lon: feature.geometry.coordinates[0], lat: feature.geometry.coordinates[1], height: feature.properties["Altitude (km)"] * 1000 }) }, info: { current: null } });
  const titles = (id) => (state(id).features ?? []).map((feature) => feature.properties.title);
  return { made, state, layers, edits, moves, titles, results, undo: () => edits.pop().remove() };
}

test("rows keep their exact identity: same titles differ, text IDs keep their case rules", () => {
  const [a, b] = itemsOf({ features: [plane("N1", "ABC123"), plane("N1", "abc124")] }, "flights");
  assert.notEqual(rowKey(a), rowKey(b));
  assert.deepEqual(exactKey(a), { key: "ICAO address", value: "abc123" });
  assert.equal(exactKey({ title: "A fire" }), null);
});

test("following puts exactly that thing on the globe, and undo brings back what was there", async () => {
  const { made, state, titles, moves, undo, results } = globe();
  const planes = made.keep(answer([plane("A", "a1"), plane("B", "b2")]), "flights", "Two"), signal = new AbortController().signal;
  await made.follow({ items: [planes.items[0]], set: planes }, signal);
  assert.deepEqual(titles("flights"), ["A"]);
  const mine = made.shown;
  await made.follow({ items: [planes.items[1]], set: planes }, signal);
  assert.deepEqual(titles("flights"), ["B"]);
  undo(); // the follow
  undo(); // what it put there
  assert.deepEqual([titles("flights"), made.shown], [["A"], mine]);
  assert.equal(made.hide(made.shown), 1);
  assert.equal(state("flights").selected, false);
  assert.equal(results.current, null);
  assert.ok(moves.every((move) => move === false));
});

test("a globe that does not take the thing says so, and what was there comes back", async () => {
  const { made, titles } = globe({ lose: (feature) => feature.properties.title === "B" });
  const planes = made.keep(answer([plane("A", "a1"), plane("B", "b2")]), "flights", "Two"), signal = new AbortController().signal;
  await made.follow({ items: [planes.items[0]], set: planes }, signal);
  await assert.rejects(made.follow({ items: [planes.items[1]], set: planes }, signal), /did not take the flights results, so I put back what was there/);
  assert.deepEqual(titles("flights"), ["A"]);
});

test("things that move go on for a drawing of them, and stop when it does", () => {
  const { made } = globe();
  const planes = made.keep(answer([plane("A", "a1", 5)]), "flights", "One"), watched = made.watch(planes.items);
  assert.deepEqual(watched.spot(planes.items[0]), { lon: 5, lat: 0, height: 900 });
  assert.equal(watched.spot({ title: "someone else" }), null);
  watched.stop();
});

test("an aircraft or satellite whose layer is off stands at its height, and anything else on the ground", () => {
  const { made } = globe();
  const high = { type: "Feature", geometry: { type: "Point", coordinates: [-75, 0] }, properties: { title: "GOES 19", "NORAD ID": 60133, "Altitude (km)": 35781 } };
  const fire = { type: "Feature", geometry: { type: "Point", coordinates: [3, 4] }, properties: { title: "A fire" } };
  const spots = [["all-satellites", high], ["flights", plane("A", "a1", 5)], ["active-fires", fire]].map(([layer, feature]) => made.spot(made.keep(answer([feature]), layer, "One").items[0]));
  assert.deepEqual(spots, [{ lon: -75, lat: 0, height: 35781000 }, { lon: 5, lat: 0, height: 900 }, { lon: 3, lat: 4, height: 0 }]);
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

test("what says how it moves can be followed, by its number or by a name only it has", () => {
  const [ferry] = itemsOf({ features: [{ type: "Feature", geometry: { type: "Point", coordinates: [-122.9, 48.6] }, properties: { title: "MV Chelan", MMSI: 366709770 } }] }, "wa-ferries");
  const [balloon] = itemsOf({ features: [{ type: "Feature", geometry: { type: "Point", coordinates: [3, 50] }, properties: { title: "Radiosonde Y1", "Track (°)": 64, "Ground speed (m/s)": 7 } }] }, "sondes");
  const [quake] = itemsOf({ features: [{ type: "Feature", geometry: { type: "Point", coordinates: [3, 50] }, properties: { title: "Quake", Magnitude: 5 } }] }, "earthquakes");
  assert.deepEqual([ferry, balloon, quake].map(moves), [true, true, false]);
  const later = (title, lon, more = {}) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, 50] }, properties: { title, ...more } });
  assert.equal(movingAgain(ferry, [later("Another", 1, { MMSI: 5 }), later("Renamed", 2, { MMSI: 366709770 })]).geometry.coordinates[0], 2);
  assert.equal(movingAgain(balloon, [later("Radiosonde Y1", 4), later("Radiosonde Y2", 5)]).geometry.coordinates[0], 4);
  assert.equal(movingAgain(balloon, [later("Radiosonde Y1", 4), later("Radiosonde Y1", 5)]), null);
  assert.equal(movingAgain(balloon, []), null);
});
