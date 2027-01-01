import assert from "node:assert/strict";
import { test } from "node:test";
import { slopeShade } from "../../app/views/static/earth/relief.js";
import { reliefSource } from "../../app/views/static/earth/street-relief.js";

const SIZE = 256;
const TILE = { z: 14, factor: 1, column: 0, row: 0, level: 14, y: 6000 };

// The heights of a tile and its eight neighbours, sampled from one continuous surface.
function around(surface) {
  const tiles = new Map();
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const heights = new Float32Array(SIZE * SIZE);
    for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE; i++) heights[j * SIZE + i] = surface(i + dx * SIZE, j + dy * SIZE);
    tiles.set(dy * 3 + dx, heights);
  }
  return tiles;
}
// Signed opacity at a column and a row counted from the north: light slopes positive, dark ones negative.
const shadeAt = (pixels, i, j) => {
  const o = (j * SIZE + i) * 4;
  return pixels[o + 3] * (pixels[o] < 128 ? -1 : 1);
};
const hills = (x, y) => 60 * Math.sin(x / 17) * Math.cos(y / 23);

test("street relief is lit from the north-west and leaves flat ground clear", () => {
  assert.ok(slopeShade(around(() => 1200), TILE).every((value, i) => i % 4 !== 3 || value === 0));
  assert.ok(shadeAt(slopeShade(around((x) => x * 4), TILE), 90, 120) > 0, "a west-facing slope is light");
  assert.ok(shadeAt(slopeShade(around((x, y) => y * 4), TILE), 90, 120) > 0, "a north-facing slope is light");
  assert.ok(shadeAt(slopeShade(around((x, y) => -(x + y) * 4), TILE), 90, 120) < 0, "a south-east slope is dark");
});

test("street relief is continuous across neighbouring tiles", () => {
  const west = slopeShade(around(hills), TILE), east = slopeShade(around((x, y) => hills(x + SIZE, y)), TILE);
  for (let j = 0; j < SIZE; j++) assert.ok(Math.abs(shadeAt(west, 255, j) - shadeAt(east, 0, j)) <= 6, `row ${j}`);
});

test("street relief stays smooth when zoomed past the elevation data", () => {
  const child = slopeShade(around(hills), { ...TILE, factor: 8, column: 32, row: 64, level: 17, y: 48016 });
  let step = 0;
  for (let j = 0; j < SIZE; j++) for (let i = 1; i < SIZE; i++) {
    step = Math.max(step, Math.abs(shadeAt(child, i, j) - shadeAt(child, i - 1, j)));
  }
  assert.ok(step <= 2, `neighbouring pixels differ by at most two levels, not ${step}`);
});

test("without neighbours the slope carries on past the edge", () => {
  const slope = (x, y) => 300 + 3 * x + y;
  const alone = slopeShade(new Map([[0, around(slope).get(0)]]), TILE);
  for (const [i, j] of [[0, 0], [255, 0], [0, 255], [255, 255], [0, 90]]) {
    assert.equal(shadeAt(alone, i, j), shadeAt(alone, 128, 128), `the rim at ${i}, ${j} matches the middle`);
  }
});

test("a relief tile asks only for the elevation tiles it touches", () => {
  assert.equal(reliefSource(5, 6, 10).tiles.length, 1, "far tiles skip their neighbours");
  assert.equal(reliefSource(5, 6, 12).tiles.length, 9);
  const inner = reliefSource(16 * 100 + 3, 16 * 200 + 4, 17);
  assert.deepEqual([inner.z, inner.factor, inner.column, inner.row, inner.tiles.length], [13, 16, 48, 64, 1]);
  assert.match(inner.tiles[0].url, /\/terrarium\/13\/100\/200\.png$/);
  assert.equal(reliefSource(16 * 100, 16 * 200 + 4, 17).tiles.length, 2, "a west edge adds its neighbour");
  assert.equal(reliefSource(0, 0, 12).tiles.length, 6, "nothing lies north of the top row");
  assert.ok(reliefSource(0, 3, 12).tiles.some(({ url }) => /\/12\/4095\/3\.png$/.test(url)), "columns wrap at the date line");
});
