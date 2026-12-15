import assert from "node:assert/strict";
import test from "node:test";
import { replacesFootprint } from "../../app/views/static/earth/designed-landmarks.js";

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
