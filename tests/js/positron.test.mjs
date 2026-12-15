import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nightPositron, positronTileFrame } from "../../app/views/static/earth/positron.js";

const asset = name => JSON.parse(readFileSync(new URL(`../../app/views/static/earth/${name}`, import.meta.url)));

test("adjacent Cesium tiles share the same Positron camera and take different quadrants", () => {
  const northwest = positronTileFrame(2, 2, 3);
  const southeast = positronTileFrame(3, 3, 3);
  assert.equal(northwest.key, southeast.key);
  assert.deepEqual(northwest.center, southeast.center);
  assert.equal(northwest.zoom, 2);
  assert.equal(southeast.cropX - northwest.cropX, 512);
  assert.equal(southeast.cropY - northwest.cropY, 512);
  assert.deepEqual(positronTileFrame(1, 1, 1).center, [0, 0]);
});

test("Positron Night keeps the same source, geometry and labels with Landmarks' paint", () => {
  const day = asset("positron.json");
  const night = nightPositron(day, asset("positron-night.json"));
  assert.equal(day.layers.find(layer => layer.id === "water").paint["fill-color"], "rgb(194, 200, 202)");
  assert.equal(night.layers.find(layer => layer.id === "water").paint["fill-color"], "#656767");
  assert.equal(day.glyphs, night.glyphs);
  assert.deepEqual(day.layers.map(layer => layer.id), night.layers.map(layer => layer.id));
  assert.equal(night.terrain, undefined);
});
