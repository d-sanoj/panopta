// A layer's far positions, and which of them the loaded layer takes the place of (farpoints.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { remaining, unpack } from "../../app/views/static/earth/farpoints.js";
import { headingOf } from "../../app/views/static/earth/layermodel.js";

const places = (points) => points.map(({ geometry }) => geometry.coordinates);
const at = (...pairs) => unpack({ scale: 10000, at: pairs.flatMap(([lon, lat]) => [Math.round(lat * 10000), Math.round(lon * 10000)]) });
const loaded = (...pairs) => pairs.map((coordinates) => ({ geometry: { type: "Point", coordinates }, properties: {} }));

test("the server's numbers become points, longitude first", () => {
  const [point] = unpack({ scale: 10000, at: [515000, -1200] });
  assert.deepEqual(point.geometry, { type: "Point", coordinates: [-0.12, 51.5] });
  assert.equal(point.far, true);
});

test("a loaded thing takes the place of its own far point, though the two were rounded differently", () => {
  const far = at([2.35, 48.85], [2.36, 48.85], [139.7, 35.7]);
  assert.deepEqual(places(remaining(far, loaded([2.350049, 48.849951]), null)), [[2.36, 48.85], [139.7, 35.7]]);
});

test("nothing goes before the layer has answered, or when it found nothing", () => {
  const far = at([2.35, 48.85]);
  assert.equal(remaining(far, null, { lon: 2.35, lat: 48.85 }, { km: 60 }), far);
  assert.equal(remaining(far, [], { lon: 2.35, lat: 48.85 }, { km: 60 }), far);
});

test("a layer that says how far it reaches replaces all far points within, across the date line too", () => {
  const far = at([179.5, 0], [-179.5, 0], [-170, 0]);
  assert.deepEqual(places(remaining(far, loaded([179.9, 0]), { lon: 179.9, lat: 0 }, { km: 100 })), [[-170, 0]]);
  assert.deepEqual(places(remaining(at([10, 50], [12, 50], [10, 54]), loaded([10, 50]), { lon: 10, lat: 50 }, { box: [3, 3] })), [[10, 54]]);
});

test("a course is a number of degrees, or nothing", () => {
  assert.equal(headingOf({ "Track (°)": 90 }), 90);
  assert.equal(headingOf({}), null);
  assert.equal(headingOf({ "Track (°)": 400 }), null);
});
