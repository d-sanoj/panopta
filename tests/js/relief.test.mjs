// Elevation tiles as coloured relief (relief.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { metresPerPixel, reliefProvider, heightFromPixel, shadeRelief } from "../../app/views/static/earth/relief.js";

// A Terrarium tile of the heights that `at(x, y)` gives.
function tile(size, at) {
  const pixels = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const value = at(i % size, Math.floor(i / size)) + 32768;
    pixels.set([value >> 8, value & 255, (value % 1) * 256, 255], i * 4);
  }
  return pixels;
}
const middle = (at, metres = 30) => [...shadeRelief(tile(3, at), 3, 3, metres).slice(16, 20)];

test("heights and the ground size of a pixel", () => {
  assert.equal(heightFromPixel(128, 100, 128), 100.5);
  assert.equal(heightFromPixel(127, 255, 0), -1);
  assert.ok(Math.abs(metresPerPixel(0, 0, 256) - 156543.034) < 0.001);
  assert.ok(Math.abs(metresPerPixel(1, 0, 256) / metresPerPixel(1, 1, 256) - 1) < 1e-12, "north and south alike");
  assert.ok(metresPerPixel(10, 100, 256) < metresPerPixel(10, 400, 256), "smaller towards the pole");
  assert.equal(metresPerPixel(10, 400, 512), metresPerPixel(10, 400, 256) / 2);
});

test("relief: clear sea, pale lowland, deep summits", () => {
  assert.equal(middle(() => 0)[3], 0);
  const low = middle(() => 1), hill = middle(() => 100), top = middle(() => 5000);
  assert.ok(low[0] > 200 && hill[0] > 150 && [low, hill, top].every((pixel) => pixel[3] === 255));
  assert.ok(low[1] > hill[1] && hill[1] > top[1] && top[0] > top[1] && top[1] > top[2], "it goes to a warm brown");
  assert.equal(middle(() => -50)[3], 255, "dry land below the sea is land");
  assert.deepEqual(middle(() => 12000), middle(() => 8000));
  assert.equal(shadeRelief(new Uint8ClampedArray(4), 1, 1, 30)[3], 0, "a pixel without data is clear");
});

test("relief: lit from the north-west, to the very edge of a tile", () => {
  const flat = middle(() => 2000)[1];
  assert.ok(middle((x, y) => 2000 + 9 * (x + y))[1] > flat, "a slope that faces north-west is lighter");
  assert.ok(middle((x, y) => 2000 - 9 * (x + y))[1] < flat, "one that faces south-east is darker");
  const slope = shadeRelief(tile(16, (x, y) => 2000 + (x + y) / 4), 16, 16, 30);
  assert.ok(Math.abs(slope[1] - slope[(8 * 16 + 8) * 4 + 1]) <= 1, "no rim at the corner");
});

test("a wrapped provider passes on a full queue and hands out relief", async (t) => {
  const pixels = tile(4, (x, y) => (y === 0 ? 0 : 500));
  const kept = globalThis.OffscreenCanvas;
  t.after(() => { globalThis.OffscreenCanvas = kept; });
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { Object.assign(this, { width, height }); }
    getContext() { return { canvas: this, setTransform() {}, drawImage() {}, getImageData: () => ({ data: pixels }) }; }
  };
  let queue = null, closed = false;
  const provider = { requestImage: () => queue ?? undefined };
  assert.equal(reliefProvider(provider, 4), provider);
  assert.equal(provider.requestImage(0, 0, 3), undefined);
  queue = Promise.resolve({ width: 4, height: 4, close() { closed = true; } });
  const image = await provider.requestImage(0, 0, 3);
  assert.deepEqual([image.width, image.height, image.arrayBufferView.length, closed], [4, 4, 64, true]);
  assert.deepEqual([image.arrayBufferView[3], image.arrayBufferView[63]], [0, 255]);
  queue = Promise.reject(new Error("no tile"));
  await assert.rejects(provider.requestImage(0, 0, 3), /no tile/);
});
