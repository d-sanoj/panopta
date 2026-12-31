// Smart layers: which layers a band and a place ask for, and the controller that carries it out on a stand-in for the globe.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { BAND_NAMES, bandFor, COVERAGE, createSmartLayers, membersAt, nextBand, plan } from "../../app/views/static/earth/smart.js";

const HELSINKI = { lat: 60.17, lon: 24.94 }, LONDON = { lat: 51.5, lon: -0.1 }, DENVER = { lat: 39.74, lon: -104.99 };
const [GLOBE, CONTINENTAL, COUNTRY, REGIONAL, METRO, CITY, DISTRICT] = BAND_NAMES.keys();
const on = (band, lookAt, more = {}) => plan({ band, lookAt, ...more }).enable;
const reasons = (result) => Object.fromEntries(result.skipped.map(({ id, reason }) => [id, reason]));

test("bands go down with the camera, and none of their edges flickers", () => {
  const heights = [2e7, 5e6, 1.5e6, 4e5, 8e4, 1.5e4, 500];
  assert.deepEqual(heights.map(bandFor), [0, 1, 2, 3, 4, 5, 6]);
  for (let height = 1e7; height > 1000; height *= 0.97) {
    const band = bandFor(height), below = nextBand(band, height * 0.95), back = nextBand(below, height);
    assert.ok(below === band || back === below, `flickers at ${height}`);
  }
  assert.equal(nextBand(GLOBE, 500), DISTRICT, "a jump lands in the right band");
});

test("which regional layers reach Helsinki, London and Denver", () => {
  const all = (at) => ["ais", "roads", "cameras", "rain-radar", "fire-perimeters"].flatMap((key) => membersAt(key, at)).sort();
  assert.deepEqual(all(HELSINKI), ["baltic-ais", "finland-cameras", "finland-traffic", "norway-ships"]);
  assert.deepEqual(all(LONDON), ["london-cameras", "london-roadworks"]);
  assert.deepEqual(all(DENVER), ["fire-perimeters", "rain-radar"]);
  assert.deepEqual([membersAt("rain-radar", null), membersAt("no-such-layer", LONDON)], [[], []]);
});

test("a place whose neighbours are near keeps to itself", () => {
  const has = (id, lat, lon) => membersAt("cameras", { lat, lon }).includes(id);
  assert.ok(has("norway-cameras", 59.91, 10.75) && has("norway-cameras", 69.65, 18.96) && !has("norway-cameras", 59.33, 18.07));
  assert.ok(has("caltrans-cameras", 34.05, -118.24) && has("caltrans-cameras", 37.77, -122.42) && !has("caltrans-cameras", 36.17, -115.14));
  assert.ok(has("nsw-cameras", -33.87, 151.21) && !has("nsw-cameras", -37.81, 144.96) && !has("nsw-cameras", -27.47, 153.03));
  assert.ok(has("drivebc-cameras", 49.28, -123.12) && !has("drivebc-cameras", 51.05, -114.07));
  assert.ok(membersAt("fire-perimeters", { lat: 52, lon: 179.8 }).length, "half a degree over the date line");
  for (const [id, boxes] of Object.entries(COVERAGE)) for (const [west, south, east, north] of boxes) assert.ok(west < east && south < north && west >= -180 && east <= 180, id);
});

test("what comes on at each height", () => {
  assert.deepEqual(on(GLOBE, HELSINKI).sort(), ["active-fires", "cyclone-forecasts", "flights", "military-flights", "satellites"]);
  assert.deepEqual(on(CONTINENTAL, DENVER).sort(), ["active-fires", "cyclone-forecasts", "earthquakes", "fire-perimeters", "flights", "lightning", "military-flights", "satellites"]);
  assert.ok(on(COUNTRY, DENVER).includes("rain-radar") && !on(COUNTRY, LONDON).includes("rain-radar") && !on(COUNTRY, DENVER).includes("satellites"));
  assert.ok(on(REGIONAL, HELSINKI).includes("rail") && !on(REGIONAL, HELSINKI).includes("transit"));
  assert.ok(on(METRO, HELSINKI).includes("transit") && !on(METRO, HELSINKI).includes("finland-traffic"));
  assert.deepEqual(on(CITY, HELSINKI, { includeLongDwell: true }).filter((id) => /cameras|bike|traffic/.test(id)), []);
  assert.deepEqual(on(DISTRICT, HELSINKI).slice(0, 6), ["flights", "military-flights", "baltic-ais", "norway-ships", "finland-traffic", "transit"]);
  assert.ok(on(DISTRICT, HELSINKI, { includeLongDwell: true }).includes("finland-cameras"));
});

test("a layer that started stays a little beyond where it starts", () => {
  const stays = (id, band, at = HELSINKI) => !plan({ band, lookAt: at, auto: new Set([id]), enabled: new Set([id]) }).retire.length;
  assert.deepEqual([stays("satellites", COUNTRY), stays("satellites", REGIONAL)], [true, false]);
  assert.deepEqual([stays("cyclone-forecasts", REGIONAL), stays("cyclone-forecasts", METRO)], [true, false]);
  assert.deepEqual([stays("rain-radar", METRO, DENVER), stays("rain-radar", CITY, DENVER), stays("rain-radar", COUNTRY, LONDON)], [true, false, false]);
  assert.deepEqual([stays("active-fires", DISTRICT), stays("transit", REGIONAL), stays("transit", COUNTRY)], [true, true, false]);
  assert.deepEqual([stays("finland-cameras", CITY), stays("finland-cameras", METRO), stays("finland-cameras", CITY, LONDON)], [true, false, false]);
  assert.deepEqual(plan({ band: CITY, lookAt: HELSINKI, auto: new Set(["finland-cameras"]), profile: "constrained" }).retire, ["finland-cameras"]);
});

test("at most ten of its own, the lesser ones give way, and the ones in use count", () => {
  const settled = new Set([...on(DISTRICT, HELSINKI, { includeLongDwell: true }), "active-fires"]);
  assert.equal(settled.size, 10);
  const again = plan({ band: DISTRICT, lookAt: HELSINKI, includeLongDwell: true, auto: settled, enabled: settled });
  assert.deepEqual([again.enable, again.retire], [[], []], "the same view asks for nothing new");
  const phone = plan({ band: DISTRICT, lookAt: HELSINKI, auto: settled, enabled: settled, profile: "constrained", protectedIds: new Set(["bikeshare"]) });
  assert.equal(settled.size - phone.retire.length, 6);
  assert.ok(phone.retire.includes("active-fires") && !phone.retire.includes("bikeshare") && !phone.retire.includes("flights"));
  assert.equal(reasons(phone).bikeshare, "selected");
});

test("the memory budget holds heavy layers back, light and loaded ones fit", () => {
  const full = new Set(Array.from({ length: 60 }, (_, at) => `x${at}`));
  const tight = plan({ band: COUNTRY, lookAt: DENVER, hydrated: full });
  assert.deepEqual([reasons(tight).flights, reasons(tight)["rain-radar"]], ["budget", "budget"]);
  assert.ok(tight.enable.includes("military-flights") && tight.enable.includes("earthquakes"));
  assert.ok(on(COUNTRY, DENVER, { hydrated: new Set([...full, "flights"]) }).includes("flights"));
});

test("what has nothing to show here is left out", () => {
  const result = plan({ band: METRO, lookAt: LONDON, available: (id) => id !== "transit" });
  assert.ok(!result.enable.includes("transit"));
  assert.equal(reasons(result).transit, "coverage");
  assert.equal(reasons(plan({ band: METRO, lookAt: LONDON, lockedOff: new Set(["rail"]) })).rail, "locked-off");
});

// --- The controller ------------------------------------------------------------------------------

const event = () => { const heard = new Set(); return { addEventListener: (one) => heard.add(one), fire: () => { for (const one of heard) one(); } }; };

function globe({ height = 2e7, at = LONDON, modes = {}, feeds = [{ lat: 51.5, lon: -0.1, radius: 30 }] } = {}) {
  const ids = ["flights", "military-flights", "satellites", "active-fires", "cyclone-forecasts", "earthquakes", "rail", "transit", "bikeshare", "london-roadworks", "london-cameras", "dams"];
  const states = new Map(ids.map((id) => [id, { layer: { id, mode: modes[id] ?? "data" }, selected: false, status: "off", features: null }]));
  const listeners = new Set(), notify = () => { for (const listener of listeners) listener(); };
  const set = (id, value) => { const st = states.get(id); if (st) Object.assign(st, { selected: value, status: value ? "loading" : "off", features: null }); };
  const layers = {
    get states() { return [...states.values()]; }, state: (id) => states.get(id), active: () => [...states.values()].filter((st) => st.selected),
    setLayer(id, value) { set(id, value); notify(); }, setLayers(list, value) { for (const id of list) set(id, value); notify(); },
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    says(id, status) { const st = states.get(id); st.status = status; if (status === "ok") st.features = []; notify(); },
  };
  const camera = { moveStart: event(), moveEnd: event() };
  const earth = { viewer: { camera }, cameraHeight: () => height, center: () => at };
  const asked = [];
  globalThis.fetch = async (url) => { asked.push(url); return { ok: Boolean(feeds), status: feeds ? 200 : 503, text: async () => JSON.stringify(feeds ?? {}) }; };
  const inUse = new Set();
  return { layers, asked, inUse, smart: createSmartLayers(earth, layers, { api: "/api/v1", protectedIds: () => inUse }), on: () => layers.active().map((st) => st.layer.id).sort(),
    move(to, there = at) { camera.moveStart.fire(); height = to; at = there; camera.moveEnd.fire(); } };
}
const answers = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

const { fetch } = globalThis;
beforeEach((t) => { t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1e12 }); });
afterEach(() => { globalThis.fetch = fetch; });

test("off at first; on, it follows the camera; off again, it takes away only its own", async (t) => {
  const g = globe();
  let told = 0;
  const stop = g.smart.onChange(() => { told++; });
  g.move(2e7);
  t.mock.timers.tick(5000);
  assert.deepEqual([g.smart.enabled, g.smart.evaluate(), g.on()], [false, null, []]);
  g.layers.setLayer("dams", true);
  g.smart.setEnabled(true);
  assert.deepEqual(g.on(), ["active-fires", "cyclone-forecasts", "dams", "flights", "military-flights", "satellites"]);
  assert.ok(told > 0 && g.smart.bandName === "Globe" && g.smart.owns("flights") && !g.smart.owns("dams"));
  g.move(3000);
  t.mock.timers.tick(1000);
  assert.equal(g.smart.band, 0, "not before the camera has stood still");
  t.mock.timers.tick(400);
  assert.equal(g.smart.bandName, "District");
  assert.ok(!g.on().includes("satellites") && g.on().includes("london-roadworks") && !g.on().includes("london-cameras"));
  assert.ok(!g.on().includes("transit"), "its feeds are not known yet");
  await answers();
  assert.ok(g.on().includes("transit"));
  t.mock.timers.tick(1300);
  assert.ok(g.on().includes("london-cameras"), "after a longer look");
  assert.deepEqual(g.asked, ["/api/v1/transit/sources"]);
  stop();
  g.smart.setEnabled(false);
  assert.deepEqual([g.on(), g.smart.owned, g.smart.bandName], [["dams"], [], ""]);
});

test("a camera that moves on starts nothing on its way", (t) => {
  const g = globe();
  g.smart.setEnabled(true);
  for (let i = 0; i < 5; i++) { g.move(3000); t.mock.timers.tick(1000); }
  assert.equal(g.smart.band, 0);
});

test("a layer the person switches is theirs from then on", (t) => {
  const g = globe();
  g.smart.setEnabled(true);
  g.layers.setLayer("satellites", false);
  assert.equal(g.smart.owns("satellites"), false);
  g.smart.evaluate();
  assert.ok(!g.on().includes("satellites"));
  assert.equal(g.smart.pin("cyclone-forecasts"), true);
  assert.equal(g.smart.pin("dams"), false, "it is not on");
  g.layers.setLayer("earthquakes", true);
  g.layers.state("active-fires").filter = () => true; // somebody asked for some of them
  g.layers.setLayer("dams", true);
  g.move(3000);
  t.mock.timers.tick(3000);
  for (const id of ["cyclone-forecasts", "earthquakes", "active-fires"]) assert.ok(g.on().includes(id) && !g.smart.owns(id), id);
  g.smart.setEnabled(false);
  assert.deepEqual(g.on(), ["active-fires", "cyclone-forecasts", "dams", "earthquakes"]);
});

test("a layer in use is not taken away while the camera moves", (t) => {
  const g = globe();
  g.smart.setEnabled(true);
  g.inUse.add("satellites");
  g.move(3000);
  t.mock.timers.tick(1300);
  assert.ok(g.on().includes("satellites"));
  g.inUse.clear();
  g.smart.evaluate();
  assert.ok(!g.on().includes("satellites"));
});

test("a start that fails is put away, and each time for longer", (t) => {
  const g = globe();
  g.smart.setEnabled(true);
  t.mock.timers.tick(3000);
  for (const wait of [15_000, 60_000, 300_000, 300_000]) {
    g.layers.says("satellites", "error");
    t.mock.timers.tick(1);
    assert.equal(g.on().includes("satellites"), false);
    assert.equal(g.smart.evaluate().skipped.find(({ id }) => id === "satellites").reason, "cooldown");
    t.mock.timers.tick(wait - 1000);
    assert.equal(g.on().includes("satellites"), false, `too early for ${wait}`);
    t.mock.timers.tick(1100);
    assert.ok(g.on().includes("satellites") && g.smart.owns("satellites"), `back after ${wait}`);
  }
  // One that had its data keeps it: the layer itself tries again.
  g.layers.says("satellites", "ok");
  g.layers.says("satellites", "error");
  t.mock.timers.tick(1);
  assert.ok(g.on().includes("satellites"));
});

test("layers that cannot run here are not tried, and no list of feeds means no transit", async (t) => {
  const { warn } = console;
  t.after(() => { console.warn = warn; });
  console.warn = () => {};
  const g = globe({ height: 20_000, modes: { rail: "reference" }, feeds: null });
  g.smart.setEnabled(true);
  await answers();
  g.smart.evaluate();
  assert.ok(!g.on().includes("rail") && !g.on().includes("transit") && g.on().includes("flights"));
  assert.equal(g.asked.length, 1, "asked again only after a while");
  assert.equal(g.smart.debug().feeds, null);
});
