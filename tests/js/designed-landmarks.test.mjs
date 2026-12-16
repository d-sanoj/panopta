import assert from "node:assert/strict";
import test from "node:test";
import { landmarksFromAir, replacesFootprint } from "../../app/views/static/earth/designed-landmarks.js";

const model = { osm: ["way/123"], type: "building", height: 30, name: "Courthouse",
  bounds: [0, 0, 0.002, 0.002], anchor: [0.001, 0.001] };

test("designed buildings replace mapped matches and preserve neighboring blocks", () => {
  const base = { west: 0.0003, south: 0.0003, east: 0.0014, north: 0.0014 };
  assert.equal(replacesFootprint(model, { ...base, osmId: "way/123" }), true);
  assert.equal(replacesFootprint(model, base), true);
  assert.equal(replacesFootprint(model, { ...base, west: -0.006 }), false);
  assert.equal(replacesFootprint(model, { ...base, east: 0.0004, north: 0.0004 }), false);
  assert.equal(replacesFootprint({ ...model, type: "sculpture" }, base), false);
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
