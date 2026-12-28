// Which 3D model a place on a layer gets and how large (sitemodels.js), and the shapes built in code for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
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
  for (const fuel of ["Storage", "Other", "Wave and Tidal", undefined]) assert.equal(plant(fuel, 10), null);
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
  assert.equal(launch("2026-12-26T22:28:02Z", "Launch Successful"), null);
  assert.equal(launch("2027-03-31T00:00:00Z", "To Be Determined"), null);
  assert.equal(launch(undefined), null);
});

test("every layer has a model whose file is there, and no other layer has one", () => {
  const p = { Fuel: "Nuclear", "Hub height (m)": 90, "Length (nmi)": 9, "Width (nmi)": 4, "Launch time (UTC)": "2026-12-30T01:20:00Z" };
  for (const layer of SITE_LAYERS) {
    const spec = of(layer, p);
    assert.ok(spec?.range > 0, layer);
    if (typeof spec.url === "string") assert.ok(existsSync(fileURLToPath(spec.url)), spec.url);
  }
  assert.equal(of("earthquakes", p), null);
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
