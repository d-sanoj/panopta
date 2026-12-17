import assert from "node:assert/strict";
import test from "node:test";
import { subtractLandmarkFootprints } from "../../app/views/static/earth/building-mesh.js";

import { landmarksFromAir, landmarksInCity, replacesFootprint } from "../../app/views/static/earth/designed-landmarks.js";

const model = { osm: ["way/123"], type: "building", height: 30, name: "Courthouse",
  bounds: [0, 0, 0.002, 0.002], anchor: [0.001, 0.001] };

test("designed buildings replace mapped matches and preserve neighboring blocks", () => {
  const base = { west: 0.0003, south: 0.0003, east: 0.0014, north: 0.0014 };
  assert.equal(replacesFootprint(model, { ...base, osmId: "way/123" }), true);
  assert.equal(replacesFootprint(model, base), true);
  assert.equal(replacesFootprint(model, { ...base, west: -0.006 }), false);
  assert.equal(replacesFootprint(model, { ...base, east: 0.0004, north: 0.0004 }), false);
  assert.equal(replacesFootprint({ ...model, type: "sculpture" }, base), false);
  const anonymous = { ...model, osm: [] };
  const ring = [0.0003, 0.0003, 0.0014, 0.0003, 0.0014, 0.0014, 0.0003, 0.0014];
  assert.equal(replacesFootprint(anonymous, { ...base, ring }), true);
  assert.equal(replacesFootprint(anonymous, { ...base, ring: ring.map((v, i) => i % 2 ? v : v - 0.0009) }), false);
});

test("from the air, landmarks rank by how large they look and those behind are left out", () => {
  const site = (id, lon, lat, height) => ({ id, anchor: [lon, lat], height, bounds: [lon - 0.0005, lat - 0.0005, lon + 0.0005, lat + 0.0005] });
  const eye = { lon: 0, lat: 0, height: 3000 }, north = [0, 1];
  const sites = [site("hut", 0, 0.2, 12), site("tower", 0, 0.1, 400), site("near", 0.01, 0.02, 200),
    site("behind", 0, -0.1, 500), site("far", 0, 0.9, 900)];
  assert.deepEqual(landmarksFromAir(sites, eye, north).map(({ site }) => site.id), ["near", "tower"]);
  // One already drawn stays a little longer than a new one would be picked up.
  const edge = [site("edge", 0, 0.5, 300)];
  assert.equal(landmarksFromAir(edge, eye, north).length, 0);
  assert.equal(landmarksFromAir(edge, eye, north, () => true).length, 1);
  // Across the date line.
  assert.equal(landmarksFromAir([site("east", -179.98, 0.02, 300)], { ...eye, lon: 179.98 }, north).length, 1);
});

test("the city view keeps recognizable landmarks as it zooms out and pans", () => {
  const site = (id, lon, height) => ({ id, anchor: [lon, 0], height, bounds: [lon - 0.00005, -0.00005, lon + 0.00005, 0.00005] });
  const sites = [site("small", 0.001, 14), site("tower", 0.04, 330), site("far", 0.3, 330)];
  const skyline = { lon: 0, lat: 0, height: 4500 };
  assert.deepEqual(landmarksInCity(sites, skyline, skyline).map(({ site }) => site.id), ["tower"]);
  const edge = site("edge", 0.11, 330);
  assert.equal(landmarksInCity([edge], skyline, skyline).length, 0);
  assert.equal(landmarksInCity([edge], skyline, skyline, id => id === "edge").length, 1);
});

test("replacement polygons remove anonymous tower parts and keep the adjacent half of merged buildings", () => {
  const site = { ...model, footprint: [[[[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0]]]] };
  const box = (west, east) => ({
    west, east, south: 0.0002, north: 0.0008, base: 40, height: 100,
    ring: [west, 0.0002, east, 0.0002, east, 0.0008, west, 0.0008], holes: [],
  });
  assert.deepEqual(subtractLandmarkFootprints(box(0.0002, 0.0007), [site], 8192, 8191), []);
  assert.deepEqual(subtractLandmarkFootprints(box(0.0002, 0.00102), [site], 8192, 8191), []);
  const [remaining] = subtractLandmarkFootprints(box(0.0005, 0.0015), [site], 8192, 8191);
  assert.equal(remaining.west, 0.001);
  assert.equal(remaining.east, 0.0015);
  assert.equal(remaining.height, 100);
  const neighbor = box(0.0012, 0.0016);
  assert.equal(subtractLandmarkFootprints(neighbor, [site], 8192, 8191)[0], neighbor);
});
