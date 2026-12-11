// Tiny procedural models (boxmodels.js): which vehicle or satellite model an object gets, its random paint,
// and that the glTF built from boxes and cylinders is valid and small.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildGltf, buildMesh, modelUrl, SATELLITES, satelliteKind, VEHICLES, vehicleColour, vehicleKind } from "../../app/views/static/earth/boxmodels.js";

test("vehicleKind: mostly cars, lorries on main roads, buses on bus lanes", () => {
  const count = (cls) => {
    const out = {};
    for (let i = 0; i < 1000; i++) { const kind = vehicleKind(cls, i / 1000); out[kind] = (out[kind] ?? 0) + 1; }
    return out;
  };
  const motorway = count("motorway"), residential = count("residential"), busway = count("busway");
  assert.ok(motorway.car > 500 && residential.car > 700);
  assert.ok(motorway.semi > residential.semi && motorway.truck > residential.truck);
  assert.ok(busway.bus > 800);
  for (const kind of Object.keys({ ...motorway, ...residential, ...busway })) assert.ok(VEHICLES[kind], kind);
});

test("vehicleColour gives real-road shares and fleet liveries", () => {
  const colours = new Set();
  for (let i = 0; i < 100; i++) colours.add(vehicleColour("car", i / 100));
  assert.ok(colours.size >= 8);
  assert.equal(vehicleColour("car", 0), "#f4f4f2"); // white is the commonest car
  assert.match(vehicleColour("bus", 0.99), /^#[0-9a-f]{6}$/);
  assert.match(vehicleColour("car", 0.9999), /^#[0-9a-f]{6}$/);
});

test("satelliteKind: one model per family", () => {
  assert.equal(satelliteKind("STARLINK-1008", "sat-active"), "starlink");
  assert.equal(satelliteKind("ONEWEB-0012"), "oneweb");
  assert.equal(satelliteKind("ISS (ZARYA)", "sat-active"), "station");
  assert.equal(satelliteKind("GPS BIIR-5  (PRN 22)"), "gnss");
  assert.equal(satelliteKind("GALILEO 7"), "gnss");
  assert.equal(satelliteKind("GOES 18"), "weather");
  assert.equal(satelliteKind("SENTINEL-2A"), "imaging");
  assert.equal(satelliteKind("INTELSAT 901"), "telecom");
  assert.equal(satelliteKind("CZ-4C R/B"), "rocket");
  assert.equal(satelliteKind("FENGYUN 1C DEB"), "debris");
  assert.equal(satelliteKind("COSMOS 2251 DEB"), "debris");
  assert.equal(satelliteKind("SOMESAT", "", 0.2), "cubesat");
  assert.equal(satelliteKind("SOMESAT", "sat-weather"), "weather");
  assert.equal(satelliteKind("SOMESAT"), "generic");
  for (const name of ["STARLINK-1", "GOES 18", "SOMESAT"]) assert.ok(SATELLITES[satelliteKind(name)]);
});

test("buildGltf makes a valid, tiny glTF with one primitive per colour", () => {
  for (const [name, parts] of [...Object.entries(VEHICLES), ...Object.entries(SATELLITES)]) {
    const gltf = buildGltf(parts);
    assert.equal(gltf.asset.version, "2.0");
    const primitives = gltf.meshes[0].primitives;
    assert.equal(primitives.length, new Set(parts.map((p) => `${p.color}|${p.metal ?? 0}|${p.rough ?? 0.7}|${p.emissive ?? 0}`)).size, name);
    assert.ok(gltf.buffers[0].byteLength < 40_000, `${name} is ${gltf.buffers[0].byteLength} bytes`);
    for (const primitive of primitives) {
      const position = gltf.accessors[primitive.attributes.POSITION], index = gltf.accessors[primitive.indices];
      assert.equal(index.count % 3, 0);
      assert.equal(gltf.accessors[primitive.attributes.NORMAL].count, position.count);
      assert.ok(position.min.every((v, k) => v <= position.max[k]));
    }
    for (const view of gltf.bufferViews) assert.equal(view.byteOffset % 4, 0);
  }
});

function facesOut(part) {
  const gltf = buildGltf([part]);
  const bytes = Buffer.from(gltf.buffers[0].uri.split(",")[1], "base64");
  const view = (i) => gltf.bufferViews[gltf.accessors[i].bufferView];
  const pos = new Float32Array(bytes.buffer, bytes.byteOffset + view(0).byteOffset, view(0).byteLength / 4);
  const nor = new Float32Array(bytes.buffer, bytes.byteOffset + view(1).byteOffset, view(1).byteLength / 4);
  const idx = new Uint16Array(bytes.buffer, bytes.byteOffset + view(2).byteOffset, view(2).byteLength / 2);
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]].map((i) => [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]]);
    const u = b.map((v, k) => v - a[k]), w = c.map((v, k) => v - a[k]);
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const i = idx[t];
    assert.ok(n[0] * nor[3 * i] + n[1] * nor[3 * i + 1] + n[2] * nor[3 * i + 2] > 0, `${part.kind} ${part.axis ?? ""} triangle ${t / 3} faces in`);
  }
}

test("box and cylinder faces point outward on every axis", () => {
  facesOut({ kind: "box", size: [2, 3, 4], at: [1, 0, 0], color: "#ffffff" });
  for (const axis of ["x", "y", "z"]) facesOut({ kind: "cyl", radius: 1, length: 3, at: [0, 0, 0], color: "#ffffff", axis, sides: 8 });
});

test("modelUrl is made once per name", () => {
  const a = modelUrl("test-car", VEHICLES.car);
  assert.equal(modelUrl("test-car", VEHICLES.car), a);
  assert.match(a, /^data:model\/gltf\+json;base64,/);
});

test("buildMesh merges a vehicle into one small mesh, marking the paint", () => {
  for (const [name, parts] of Object.entries(VEHICLES)) {
    const mesh = buildMesh(parts);
    const vertices = mesh.positions.length / 3;
    assert.equal(mesh.normals.length, mesh.positions.length, name);
    assert.equal(mesh.colors.length, vertices * 4, name);
    assert.equal(mesh.indices.length % 3, 0);
    assert.ok(Math.max(...mesh.indices) < vertices && vertices < 1000, `${name}: ${vertices} vertices`);
    assert.ok(mesh.length > 3 && mesh.length < 20, `${name} is ${mesh.length} m long`);
    const painted = mesh.colors.filter((_, i) => i % 4 === 3 && mesh.colors[i] === 255).length;
    assert.ok(painted > 0 && painted < vertices, `${name}: paint on ${painted} of ${vertices}`);
  }
});
