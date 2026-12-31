// Which life-size model stands for a vehicle, with the real model list and type tables read from disk.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { aidModel, aircraftSpec, shipCodeOf, fleetSet, loadFleetSet, transitSpec, vesselSpec } from "../../app/views/static/earth/fleetset.js";

const onDisk = (url) => new URL(`../../app/views${url}`, import.meta.url);
const read = (name) => JSON.parse(readFileSync(onDisk(`/static/models/fleet/${name}`), "utf8"));
const catalog = read("catalog.json"), types = read("types.json");
const asked = [];
globalThis.fetch = async (url) => { asked.push(url); return { ok: true, status: 200, json: async () => JSON.parse(readFileSync(onDisk(url), "utf8")) }; };

const model = (spec) => spec?.model;
const near = (actual, expected, within = 1e-6) => assert.ok(Math.abs(actual - expected) <= within, `${actual} is not within ${within} of ${expected}`);

test("nothing is known before the set has loaded, and it loads once", async () => {
  assert.equal(fleetSet(), null);
  assert.deepEqual([aircraftSpec("A320"), vesselSpec("Tanker", 250), transitSpec({ mode: "bus" })], [null, null, null]);
  const [one, two] = await Promise.all([loadFleetSet(), loadFleetSet()]);
  assert.ok(one && one === two && one === await loadFleetSet() && one === fleetSet());
  assert.equal(asked.length, 2);
});

test("a spec has the size and the turn of its model", () => {
  const long = aircraftSpec("B739"), scale = 42.1 / catalog["737"].length;
  assert.equal(long.model, "737");
  near(long.scale, scale);
  near(long.length, 42.1);
  assert.deepEqual([long.label, long.category, long.elevation, long.headingOffset, long.key], ["Boeing 737", "aircraft", 0, -Math.PI / 2, `737@${scale.toFixed(3)}`]);
  assert.ok(existsSync(onDisk(long.url)));
  assert.equal(aircraftSpec("B739"), long, "the same question gives the same object");
  assert.equal(vesselSpec("Cargo", 200).key === vesselSpec("Cargo", 210).key, false);
  assert.equal(aircraftSpec("A321").scale, 1, "a type with its own model is not stretched");
});

test("aircraft: callsign of airport vehicles, type, shape class, category, default", () => {
  assert.equal(model(aircraftSpec("ZVEH", "C2", "fire12 ")), "fire-truck");
  assert.equal(model(aircraftSpec("ZVEH", "", "TUG 4")), "pushback-tug");
  assert.equal(model(aircraftSpec("ZVEH", "", "OPS1")), "van");
  assert.equal(model(aircraftSpec(" b77w ")), "777");
  assert.equal(model(aircraftSpec("R44", "A1", "", "helicopter")), "robinson-r44");
  const own = { A319: "a319", B752: "boeing-757", GA5C: "gulfstream-g500", MD82: "md-80", E190: "e190", AT45: "atr-42", C25A: "citationjet-cj2", F16: "f-16", EC75: "ec175", BE35: "beech-bonanza", BE36: "piper-comanche", E120: "beech-1900", MU2: "aero-commander", DRON: "small-drone" };
  for (const [type, expected] of Object.entries(own)) assert.equal(model(aircraftSpec(type)), expected, type);
  for (const [kind, expected] of Object.entries(types.classes)) assert.equal(model(aircraftSpec(null, null, null, kind)), expected, kind);
  assert.equal(model(aircraftSpec("", "B1", "", "light")), "glider", "a glider is not a light plane");
  assert.equal(model(aircraftSpec("????", "A5", "", "narrowbody")), "777", "narrowbody is a guess: the category knows better");
  assert.equal(model(aircraftSpec("", "B2")), "hot-air-balloon");
  for (const type of [undefined, "", "CONSTRUCTOR", "__proto__"]) assert.equal(model(aircraftSpec(type)), types.otherwise.aircraft);
});

test("a jet whose version is known has that model, and an unknown word changes nothing", () => {
  assert.deepEqual([aircraftSpec("CL60"), aircraftSpec("CL60", null, null, null, "challenger-604"), aircraftSpec("E545", null, null, null, "legacy-450")].map(model), ["challenger-650", "challenger-604", "legacy-450"]);
  for (const version of [null, "", "tug", "__proto__", "challenger-999"]) assert.equal(model(aircraftSpec("CL60", null, null, null, version)), "challenger-650");
});

test("no type stands in two rows, and a given length is a real one", () => {
  const seen = new Set();
  for (const [name, codes] of Object.entries(types.aircraft)) for (const entry of codes.split(" ")) {
    const [type, length] = entry.split(":");
    assert.match(type, /^[A-Z0-9]{2,4}$/, name);
    assert.ok(!seen.has(type), type);
    seen.add(type);
    if (length !== undefined) assert.ok(length > 5 && length < 80 && Math.abs(length / catalog[name].length - 1) < 0.65, entry);
  }
  assert.ok(seen.size > 380);
});

test("AIS ship types from numbers and labels", () => {
  assert.deepEqual([70, "70", " 89 ", 0, 100, "", null, "Reserved", -3, 7.5].map(shipCodeOf), [70, 70, 89, undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
  const labels = { Cargo: 7, "Oil tanker": 8, Tanker: 8, Passenger: 6, "High-speed craft": 4, "High speed ferry": 4, "Wing in ground": 2, Other: 9 };
  for (const [label, tens] of Object.entries(labels)) assert.equal(Math.floor(shipCodeOf(label) / 10), tens, label);
  // The labels of the server (feeds/geo.py) come back as the code they were made from.
  const exact = { Fishing: 30, Towing: 31, "Towing (large)": 32, Dredging: 33, "Diving operations": 34, Military: 35, Sailing: 36, "Pleasure craft": 37, "Pilot vessel": 50,
    "Search and rescue": 51, Tug: 52, "Port tender": 53, "Anti-pollution": 54, "Law enforcement": 55, "Coast guard": 55, "Medical transport": 58 };
  for (const [label, code] of Object.entries(exact)) assert.equal(shipCodeOf(label), code, label);
});

test("aids to navigation by the labels of ITU-R M.1371", () => {
  const marks = {
    "cardinal-north": ["Cardinal Mark N", "Beacon, Cardinal N", "North cardinal buoy"], "cardinal-east": ["Cardinal Mark E", "Beacon, Cardinal E"],
    "cardinal-south": ["Cardinal Mark S"], "cardinal-west": ["Beacon, Cardinal W", "Cardinal mark west"],
    "lateral-port": ["Port hand Mark", "Beacon, Port hand", "Preferred Channel Port hand"], "lateral-starboard": ["Starboard hand Mark", "Beacon, Preferred Channel starboard hand"],
    "isolated-danger": ["Isolated danger", "Beacon, Isolated danger", "Emergency Wreck Marking Buoy"], "safe-water": ["Safe Water", "Light Vessel / LANBY / Rigs"],
    special: ["Special Mark", "Beacon, Special mark", "RACON", "Light, without sectors", "Leading Light Front", "Reference point"],
  };
  for (const [expected, labels] of Object.entries(marks)) for (const label of labels) {
    assert.equal(aidModel(label), expected, label);
    assert.equal(model(vesselSpec(label, 200)), expected, label);
    assert.equal(shipCodeOf(label), undefined, label);
  }
  for (const ship of ["Port tender", "Buoy tender", "Pilot vessel", "Cargo", 30, "21", null]) assert.equal(aidModel(ship), undefined, String(ship));
  for (const unknown of ["Navigation aid", "Aid to navigation", "AtoN", "Buoy"]) assert.equal(model(vesselSpec(unknown)), "red-can", unknown);
  assert.notEqual(model(vesselSpec("Buoy tender", 50)), "red-can");
});

test("vessels by type, size, slimness and name", () => {
  const is = { tanker: ["Tanker", 250], "product-tanker": ["Tanker", 120], "lng-carrier": [80, 290, 45, "Arctic LNG"], "inland-tanker": [80, 110, 11.4],
    "car-carrier": ["Cargo", 200, 32, "Morning Highway"], "inland-cargo": ["Cargo", "110", "11.4"], "bulk-carrier": ["Cargo", 229, 38], "container-ship": ["Cargo", 366, 51],
    feeder: ["Cargo", 134, 22, "X-Press Elbe"], "cruise-ship": [60, 300, 40, "Odyssey"], ferry: [60, 212, 31, "Stena Germanica"], "tour-boat": [60, 22], speedboat: [37, 8],
    "motor-yacht": [37, 18], superyacht: [37, 60], trawler: [30, 40], "fishing-boat": [30, 12], "supply-vessel": ["Offshore supply", 80], patrol: ["Coast guard", 50] };
  for (const [expected, asked] of Object.entries(is)) assert.equal(model(vesselSpec(...asked)), expected, String(asked));
  assert.equal(model(vesselSpec("Cargo", 110)), "general-cargo", "slim needs a length and a beam");
  assert.equal(model(vesselSpec("Cargo", 110, 102.2)), "general-cargo", "a beam nobody has is a placeholder");
  const usual = vesselSpec("Cargo", 0);
  assert.deepEqual([usual.model, usual.scale], ["general-cargo", 1], "no length: the group's usual ship, as built");
  near(vesselSpec("Tug", 30).length, 30);
});

test("a vessel of no known type or an impossible length is a plain ship", () => {
  for (const spec of [vesselSpec(undefined, 600), vesselSpec("", 511), vesselSpec()]) {
    assert.equal(spec.model, types.otherwise.vessel);
    assert.equal(spec.scale, 1);
  }
  assert.equal(vesselSpec(null, 458).length, 458);
});

test("public transport from the most exact field", () => {
  assert.equal(model(transitSpec({ railMode: "rail", railCategory: "national", mode: "bus" })), "intercity");
  assert.equal(model(transitSpec({ railMode: "ship", railCategory: "regional" })), "regional-train", "an unknown mode of a category is its train");
  assert.equal(model(transitSpec({ railMode: "metro", railCategory: "national", routeType: 3 })), "metro");
  assert.equal(model(transitSpec({ routeType: 0, mode: "bus" })), "tram");
  assert.equal(model(transitSpec({ routeType: "109" })), "commuter-train");
  assert.equal(model(transitSpec({ routeType: 208 })), "coach");
  assert.equal(model(transitSpec({ routeType: 299 })), "coach", "extended types come in hundreds");
  assert.equal(model(transitSpec({ mode: "Light rail" })), "light-rail");
  for (const asked of [{ mode: "zeppelin" }, undefined]) assert.equal(model(transitSpec(asked)), types.otherwise.transit);
  assert.equal(transitSpec({ mode: "monorail" }).elevation, types.raised.monorail);
});

test("every model that the tables name is in the list, and the list is the files with their true sizes", () => {
  const { about, ...transit } = types.transit;
  const named = new Set([types.aircraft, transit].flatMap(Object.keys).concat([types.categories, types.classes, types.rail, types.otherwise].flatMap(Object.values),
    types.ground.map((one) => one.model), types.vessels.flatMap(({ choose }) => choose.map((one) => one.model))));
  assert.deepEqual([...named].filter((name) => !catalog[name]), []);
  const files = readdirSync(onDisk("/static/models/fleet/"), { recursive: true }).filter((name) => name.endsWith(".glb"));
  assert.deepEqual(files.sort(), Object.values(catalog).map(({ file }) => file).sort());
  for (const [name, { file, length, beam }] of Object.entries(catalog)) {
    const data = readFileSync(onDisk(`/static/models/fleet/${file}`)), gltf = JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)));
    const { scale = [1, 1, 1], mesh } = gltf.nodes.find((node) => node.mesh !== undefined), { min, max, normalized } = gltf.accessors[gltf.meshes[mesh].primitives[0].attributes.POSITION];
    const size = [0, 1, 2].map((k) => ((max[k] - min[k]) / (normalized ? 32767 : 1)) * scale[k]);
    near(size[2], length, 0.02 + length * 1e-3);
    near(size[0], beam, 0.02 + beam * 2e-3);
    assert.ok(name);
  }
});

test("a server that is down gives null and one warning, and is not asked again at once", async (t) => {
  const { fetch } = globalThis, { warn } = console;
  t.after(() => { globalThis.fetch = fetch; console.warn = warn; });
  let calls = 0, warnings = 0;
  globalThis.fetch = async () => { calls++; return { ok: false, status: 503 }; };
  console.warn = () => { warnings++; };
  const fresh = await import("../../app/views/static/earth/fleetset.js?down");
  assert.deepEqual([await fresh.loadFleetSet(), await fresh.loadFleetSet(), fresh.fleetSet()], [null, null, null]);
  assert.deepEqual([calls, warnings], [2, 1]);
});

test("a name rule that cannot be read is left out, not taken for every ship", async (t) => {
  const { fetch } = globalThis, { warn } = console;
  t.after(() => { globalThis.fetch = fetch; console.warn = warn; });
  console.warn = () => {};
  const vessels = [{ codes: [70, 79], choose: [{ named: "(", model: "car-carrier" }, { model: "feeder" }] }];
  globalThis.fetch = async (url) => ({ ok: true, json: async () => (url.endsWith("types.json") ? { ...types, vessels } : catalog) });
  const fresh = await import("../../app/views/static/earth/fleetset.js?broken");
  await fresh.loadFleetSet();
  assert.equal(fresh.vesselSpec("Cargo", 100, 20, "(").model, "feeder");
  assert.equal(fresh.vesselSpec("Tanker", 100).model, types.otherwise.vessel);
});

test("thousands of vehicles resolve in a few milliseconds", () => {
  const started = performance.now();
  for (let i = 0; i < 20000; i++) { vesselSpec("Cargo", 80 + (i % 300), 20, "Ever Given"); aircraftSpec("B738", "A3", "DLH123", "narrowbody"); }
  const took = performance.now() - started;
  assert.ok(took < 200, `${took} ms`);
});
