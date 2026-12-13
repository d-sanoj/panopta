import assert from "node:assert/strict";
import { test } from "node:test";
import { crownSamples, treeSamples } from "../../app/views/static/earth/vegetation.js";

test("vegetation is repeatable, stays inside canopy cells, and obeys the density budget", () => {
  const grid = new Uint8Array(64 * 64);
  grid.fill(12, 64 * 20, 64 * 40);
  const fine = treeSamples(grid, 22, 38, 3);
  const coarse = treeSamples(grid, 22, 38, 6);
  assert.deepEqual(fine, treeSamples(grid, 22, 38, 3));
  assert.ok(fine.length > coarse.length && coarse.length <= 121);
  assert.ok(fine.every(({ u, v, height }) => grid[Math.floor(v * 64) * 64 + Math.floor(u * 64)] === height));
  assert.deepEqual(treeSamples(new Uint8Array(64 * 64), 22, 38, 3), []);
});

test("detailed crowns use the mapped canopy cell centers and keep a bounded count", () => {
  const bytes = Uint8Array.of(5, 8, 14, 9, 11, 17, 10, 20, 18);
  const crowns = crownSamples(bytes, 22, 38, 3);
  assert.deepEqual(crowns.map(({ u, v, height }) => [u * 256, v * 256, height]),
    [[5.5, 8.5, 14], [9.5, 11.5, 17], [10.5, 20.5, 18]]);
  assert.deepEqual(crownSamples(bytes, 22, 38, 2), crownSamples(bytes, 22, 38, 2));
  assert.equal(crownSamples(bytes, 22, 38, 2).length, 2);
});
