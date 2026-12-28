// Marks for a layer's places (whereabouts.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { heightFor } from "../../app/views/static/earth/layermodel.js";
import { frameOf, labelOf, mergeMarks, nearestSpot } from "../../app/views/static/earth/whereabouts.js";

test("a mark says the place and its reading or its number", () => {
  assert.equal(labelOf({ name: "Paris, France", value: "8 °C", count: 1 }), "Paris, France · 8 °C");
  assert.equal(labelOf({ name: "Paris, France", count: 12 }), "Paris, France · 12");
  assert.equal(labelOf({ name: "Paris, France", count: 1 }), "Paris, France");
});

test("two layers in one city share a mark, which then gives no number", () => {
  const a = { layer: { id: "a" } }, b = { layer: { id: "b" } };
  const marks = mergeMarks([{ st: a, spots: [{ name: "Rome", lat: 42, lon: 12, count: 3 }] },
    { st: b, spots: [{ name: "Rome", lat: 42, lon: 12, count: 9 }, { name: "Oslo", lat: 60, lon: 11, count: 2 }] }]);
  assert.deepEqual(marks.map((mark) => [mark.text, mark.owners.length]), [["Rome", 2], ["Oslo · 2", 1]]);
});

test("the nearest mark is found across the date line", () => {
  const spots = [{ name: "Honolulu", lat: 21, lon: -158 }, { name: "Auckland", lat: -37, lon: 175 }];
  assert.equal(nearestSpot(spots, { lat: -20, lon: -178 }).name, "Auckland");
  assert.equal(nearestSpot([], { lat: 0, lon: 0 }), null);
});

test("a country is framed by its mainland, a photo layer by its pictures", () => {
  const lines = [[[0, 40], [10, 40], [10, 50], [0, 50], [0, 40]], [[-60, 2], [-59, 2], [-59, 3], [-60, 2]]];
  assert.deepEqual(frameOf({ bbox: [-60, 2, 10, 50], lines }).box, [0, 40, 10, 50]);
  assert.deepEqual(frameOf({ bbox: [1, 41, 9, 49], lines }, true).box, [1, 41, 9, 49]);
});

test("the height to stop at is inside the layer's range", () => {
  // The same relation as scene.js zoom(): log2(around / (1.2 · height)).
  for (const zoom of [4, 8, 13]) assert.ok(Math.log2(40075016.686 / (1.2 * heightFor(zoom))) > zoom + 1);
});
