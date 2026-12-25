// Heights above the sea for drawings (above-sea.js).
import assert from "node:assert/strict";
import test from "node:test";
import { heightsAboveSea, pixelOf, zoomFor } from "../../app/views/static/earth/above-sea.js";

/** Tiles whose height is what `of(pixel x, pixel y)` says. */
const tiles = (of, asked = []) => async (zoom, x, y) => {
  asked.push(`${zoom}/${x}/${y}`);
  const data = new Uint8ClampedArray(256 * 256 * 4);
  for (let row = 0; row < 256; row++) for (let column = 0; column < 256; column++) { const up = of(x * 256 + column, y * 256 + row) + 32768, i = (row * 256 + column) * 4; data[i] = up >> 8; data[i + 1] = up & 255; data[i + 2] = (up % 1) * 256; }
  return data;
};

test("a zoom level is fine enough for each cell, and never finer than there is", () => {
  assert.equal(zoomFor(360 / 256), 0);
  assert.equal(zoomFor(0.05), 5);
  assert.equal(zoomFor(1e-9), 13);
  assert.deepEqual(pixelOf(0, 0, 0), [128, 128]);
});

test("heights are read between the pixels, north is up, and each tile is loaded once", async () => {
  const asked = [], heights = await heightsAboveSea([[0.1, 50], [0.1, 40], [-0.1, 40], [0.1, 40]], 0.5, { load: tiles((x, y) => 500 - y, asked) });
  assert.ok(heights[0] > heights[1] && heights[1] === heights[3] && Math.abs(heights[1] - heights[2]) < 0.2);
  const [, y] = pixelOf(0.1, 40, zoomFor(0.5));
  assert.ok(Math.abs(heights[1] - (500.5 - y)) < 0.2);
  assert.equal(new Set(asked).size, asked.length);
});

test("across the 180th meridian and at the poles there is still a height", async () => {
  const heights = await heightsAboveSea([[179.999, 0], [-179.999, 0], [180, 0], [540, 0], [0, 90], [0, -90]], 0.5, { load: tiles(() => -12.5) });
  assert.deepEqual(heights, Array(6).fill(-12.5));
});

test("what cannot be a height is left out, and a tile that does not come is told", async () => {
  assert.deepEqual(await heightsAboveSea([[0, 0]], 1, { load: tiles(() => -32768) }), [null]);
  await assert.rejects(heightsAboveSea([[0, 0]], 1, { load: async () => { throw new Error("HTTP 503"); } }), /503/);
});
