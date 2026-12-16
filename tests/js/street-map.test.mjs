import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseWorker, streetSource } from "../../app/views/static/earth/street-map.js";

test("four imagery tiles share one source tile, and every deeper tile the last one", () => {
  assert.deepEqual(streetSource(5, 3, 3), { x: 2, y: 1, z: 2, span: 2, column: 1, row: 1 });
  assert.deepEqual(streetSource(0, 1, 1), { x: 0, y: 0, z: 0, span: 2, column: 0, row: 1 });
  const x = 14552 * 8 + 5, y = 6451 * 8 + 2;
  assert.deepEqual(streetSource(x, y, 17), { x: 14552, y: 6451, z: 14, span: 8, column: 5, row: 2 });
});

test("a source tile goes to the worker that holds it, until that one is much busier", () => {
  const worker = (busy, ...urls) => ({ busy, tiles: new Set(urls) });
  const holder = worker(2, "a"), idle = worker(0);
  assert.equal(chooseWorker([idle, holder], "a"), holder);
  assert.equal(chooseWorker([idle, holder], "b"), idle);
  holder.busy = 4;
  assert.equal(chooseWorker([idle, holder], "a"), idle);
});
