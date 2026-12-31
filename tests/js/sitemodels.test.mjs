// Which 3D model a place on a layer gets and how large (sitemodels.js), and the shapes built in code for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildGltf } from "../../app/views/static/earth/boxmodels.js";
import { FIELDS, SITE_LAYERS, loft, siteModel, solarParts, turbineParts } from "../../app/views/static/earth/sitemodels.js";

const NOW = Date.parse("2026-12-27T00:00:00Z");
const of = (layer, p, lat = 40) => siteModel(layer, p, lat, NOW);
const plant = (Fuel, megawatts, lat) => of("power-plants", { Fuel, "Capacity (MW)": megawatts }, lat);

test("a turbine takes its own hub height and rotor, and none without a height", () => {
  const spec = of("wind-turbines", { "Hub height (m)": 92, "Rotor diameter (m)": 117 });
  assert.deepEqual([spec.kind, spec.hub, spec.rotor], ["wind-turbine", 92, 117]);
  assert.ok(of("wind-turbines", { "Hub height (m)": 80 }).rotor > 60);
  assert.equal(of("wind-turbines", { "Hub height (m)": 80, "Rotor diameter (m)": 9999 }).rotor, 88);
  for (const hub of [null, "", 0, 2, 900, "tall"]) assert.equal(of("wind-turbines", { "Hub height (m)": hub }), null);
});

test("a power station is drawn by its fuel and grows with its capacity", () => {
  const kinds = { Nuclear: "nuclear-plant", Coal: "thermal-plant", Gas: "thermal-plant", Waste: "thermal-plant", Hydro: "dam", Wind: "wind-turbine", Solar: "solar-large" };
  for (const [fuel, kind] of Object.entries(kinds)) assert.equal(plant(fuel, 500).kind, kind, fuel);
  assert.ok(plant("Coal", 2000).scale > plant("Coal", 50).scale);
  assert.ok(plant("Coal", 1e9).scale <= 1.3 && plant("Coal", null).scale >= 0.3);
  assert.deepEqual([1, 20, 300].map((mw) => plant("Solar", mw).kind), ["solar-small", "solar-medium", "solar-large"]);
  assert.equal(plant("Storage", 100).kind, "battery-storage");
  for (const fuel of ["Other", "Wave and Tidal", undefined]) assert.equal(plant(fuel, 10), null);
});

test("solar panels look to the equator", () => {
  assert.equal(plant("Solar", 10, 40).heading, 0);
  assert.equal(plant("Solar", 10, -30).heading, Math.PI);
});

test("a dam is as high as the data says, and only what is built gives way to real buildings", () => {
  assert.ok(Math.abs(of("dams", { "Height (m)": "204" }).scale - 2) < 0.01);
  assert.ok(of("dams", {}).scale > 0.1);
  for (const layer of ["dams", "datacenters"]) assert.ok(of(layer, {}).yields > 0);
  assert.equal(of("buoys", {}).yields, undefined);
});

test("an iceberg takes its real length and width and needs both", () => {
  const { stretch, range } = of("icebergs", { "Length (nmi)": 10, "Width (nmi)": 5 });
  assert.ok(Math.abs(stretch[0] * 1000 - 18520) < 1 && Math.abs(stretch[1] * 977.5 - 9260) < 1);
  assert.ok(range > 18520);
  assert.equal(of("icebergs", { "Length (nmi)": 10 }), null);
});

test("a rocket stands on its pad only before a launch that is near", () => {
  const launch = (time, Status = "Go for Launch") => of("launches", { "Launch time (UTC)": time, Status });
  assert.equal(launch("2026-12-30T01:20:00Z").kind, "launch-rocket");
  assert.equal(launch("2026-12-30T01:20:00Z").real, undefined, "a rocket without its own model is only one of its kind");
  const rockets = { "Falcon 9 Block 5": "falcon-9", "Falcon Heavy": "falcon-heavy", "Ariane 62": "ariane-6", "H3-30": "h3", "PSLV XL": "pslv", "Soyuz 2.1a": "soyuz", "Starship V3": "starship",
    "Launch Vehicle Mark-3 (GSLV Mk III)": "lvm3", "Long March 5B": "long-march-5", "Long March 12": "launch-rocket", "Vulcan VC4S": "vulcan" };
  for (const [Rocket, kind] of Object.entries(rockets)) {
    const spec = of("launches", { Rocket, "Launch time (UTC)": "2026-12-30T01:20:00Z" });
    assert.equal(spec.kind, kind, Rocket);
    assert.ok(existsSync(fileURLToPath(spec.url)), spec.url);
  }
  assert.equal(launch("2026-12-26T22:28:02Z", "Launch Successful"), null);
  assert.equal(launch("2027-03-31T00:00:00Z", "To Be Determined"), null);
  assert.equal(launch(undefined), null);
});

test("every layer has a model whose file is there, and no other layer has one", () => {
  const p = { Fuel: "Nuclear", "Hub height (m)": 90, "Length (nmi)": 9, "Width (nmi)": 4, "Launch time (UTC)": "2026-12-30T01:20:00Z", "Mass (kg)": 50000, _mark: { family: "safe_water" } };
  for (const layer of SITE_LAYERS) {
    const spec = of(layer, { ...p, title: layer === "gliders" ? "Glider X" : "Electrical substation" });
    assert.ok(spec?.range > 0, layer);
    if (typeof spec.url === "string") assert.ok(existsSync(fileURLToPath(spec.url)), spec.url);
  }
  assert.equal(of("earthquakes", p), null);
});

test("every layer with a model of its own is in the catalogue, and every camera layer has the pole", () => {
  const catalogue = readFileSync(new URL("../../app/services/feeds/catalog.py", import.meta.url), "utf8"), ids = new Set([...catalogue.matchAll(/^add\("([\w-]+)"/gm)].map(([, id]) => id));
  assert.deepEqual([...SITE_LAYERS].filter((id) => !ids.has(id) && !catalogue.includes(`"${id}"`)), []);
  for (const id of ids) if (/-cameras$|-webcams$/.test(id) && id !== "sky-cameras") assert.equal(of(id, {})?.kind, "camera-pole", id);
});

test("things in the street show their model only from close by, and face where the data says", () => {
  for (const layer of ["ev-chargers", "bikeshare", "scooters", "alpr", "france-fuel"]) assert.ok(of(layer, {}).range <= 1000, layer);
  assert.equal(of("scooters", { Type: "electric assist bicycle" }).kind, "shared-bike");
  assert.equal(of("scooters", { Type: "electric scooter" }).kind, "shared-scooter");
  assert.equal(of("caltrans-cameras", { "Heading (°)": 90 }).heading, 0, "east is where the model's nose is");
  assert.ok(Math.abs(of("alpr", { Direction: "0" }).heading + Math.PI / 2) < 1e-9);
  for (const Direction of [undefined, "NW", "10;190"]) assert.equal(of("alpr", { Direction }).heading, 0);
  assert.equal(of("whale-buoys", { Platform: "Glider" }).kind, "sea-glider");
  assert.equal(of("osm-power-network", { title: "Power line" }), null);
  assert.equal(of("meteorites", { "Mass (kg)": 0.02 }), null, "a pebble leaves no crater");
});

test("what soars is told by its title", () => {
  const kinds = { "Glider (anonymous)": "glider", "Paraglider X": "paraglider", "Hang glider AB": "hang-glider", "Tow plane D-EABC": "piper-super-cub", "Helicopter HB-ZRB": "generic-helicopter", "Balloon D-O": "hot-air-balloon", "Drone 1": "small-drone" };
  for (const [title, kind] of Object.entries(kinds)) {
    const spec = of("gliders", { title, "Track (°)": 90 });
    assert.deepEqual([spec.kind, spec.heading, spec.flies], [kind, 0, true], title);
    assert.ok(existsSync(fileURLToPath(spec.url)), spec.url);
  }
  assert.equal(of("gliders", { title: "Aircraft (anonymous)" }), null);
});

test("a skin's faces point outwards", () => {
  const ring = (z) => [[1, 0, z], [0, 1, z], [-1, 0, z], [0, -1, z]];
  const { positions, normals, indices } = loft([ring(0), ring(1)]);
  assert.equal(indices.length, 24);
  for (let i = 0; i < positions.length; i += 3) assert.ok(positions[i] * normals[i] + positions[i + 1] * normals[i + 1] > 0.9);
});

test("the turbine moves in three pieces and the shapes stay small", () => {
  const nodes = [{ name: "tower" }, { name: "nacelle" }, { name: "rotor" }], turbine = buildGltf(turbineParts(), nodes);
  assert.deepEqual(turbine.nodes.map(({ name, mesh }) => [name, mesh]), [["tower", 0], ["nacelle", 1], ["rotor", 2]]);
  assert.ok(turbine.meshes.every((mesh) => mesh.primitives.length));
  const triangles = (gltf) => gltf.meshes.flatMap((mesh) => mesh.primitives).reduce((sum, one) => sum + gltf.accessors[one.indices].count / 3, 0);
  assert.ok(triangles(turbine) < 1500, String(triangles(turbine)));
  const field = buildGltf(solarParts(FIELDS.large));
  assert.ok(triangles(field) < 60000, String(triangles(field)));
  assert.ok(field.accessors.every((accessor) => accessor.count > 0));
});
