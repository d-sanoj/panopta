// Pictures for the raster layers (photo-tiles.js): which zoom to start at, tile addresses, and when a
// source counts as down.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWatch, fillTile, firstZoom, overviewParts, watchProvider } from "../../app/views/static/earth/photo-tiles.js";

test("photos of one area start at the zoom where a few pictures cover it", () => {
  assert.equal(firstZoom({ photo: true, bbox: [-94.6, 33, -89.6, 36.5], max_zoom: 19 }), 6); // Arkansas
  assert.equal(firstZoom({ photo: true, bbox: [-82.3, 26.3, -81.5, 26.8], max_zoom: 19 }), 8); // a county
  assert.equal(firstZoom({ photo: true, bbox: [-94.6, 33, -89.6, 36.5], first_zoom: 13 }), 13);
  assert.equal(firstZoom({ photo: true }), 0);
  assert.equal(firstZoom({ bbox: [0, 0, 1, 1] }), 0); // only photos are asked for this way
});

test("a tile address is filled in for every kind of template", () => {
  assert.equal(fillTile("https://a/{z}/{y}/{x}", 3, 5, 4), "https://a/4/5/3");
  assert.equal(fillTile("https://a/{z}/{x}/{-y}.png", 3, 5, 4), "https://a/4/3/10.png");
  assert.equal(fillTile("https://a?bbox={bbox-epsg-3857}", 3, 5, 4, (x, y, z) => [x, y, z, 9]), "https://a?bbox=3,5,4,9");
});

test("a slow source gets ready-made pictures between two zooms, four of them for a large one", () => {
  const layer = { overview_tiles: "o/{z}/{y}/{x}", overview_min_zoom: 10, overview_max_zoom: 15, tile_size: 512 };
  assert.equal(overviewParts(layer, 1, 1, 9), null);
  assert.equal(overviewParts(layer, 1, 1, 15), null);
  assert.deepEqual(overviewParts(layer, 3, 5, 14).map((part) => part.url), ["o/15/10/6", "o/15/10/7", "o/15/11/6", "o/15/11/7"]);
  assert.deepEqual(overviewParts({ ...layer, tile_size: 256 }, 3, 5, 15), [{ url: "o/15/5/3", left: 0, top: 0 }]);
  assert.equal(overviewParts({}, 3, 5, 12), null);
});

test("a source is down after failures alone, and back with its first picture", () => {
  const seen = [];
  const watch = createWatch({ onChange: (state) => seen.push(state) });
  for (let i = 0; i < 3; i++) watch.bad({ statusCode: 500 });
  assert.deepEqual(seen, []);
  watch.bad({ statusCode: 500 });
  watch.good();
  assert.deepEqual(seen, ["down", "ok"]);
  // Holes at the edge of an area do not make a working source a broken one.
  for (let i = 0; i < 15; i++) watch.bad({ statusCode: 500 });
  assert.equal(watch.state, "ok");
  watch.bad({ statusCode: 500 });
  assert.equal(watch.state, "down");
});

test("a source that answers without pictures is empty, not down", () => {
  const watch = createWatch();
  for (let i = 0; i < 4; i++) watch.bad({ statusCode: 404 });
  assert.equal(watch.state, "empty");
});

test("a source that never answers is down once patience runs out; an unanswered queue is not", async () => {
  const watch = createWatch();
  const provider = { requestImage: (x) => (x ? new Promise(() => {}) : undefined) };
  const stop = watchProvider(provider, watch, { patience: 20 });
  assert.equal(provider.requestImage(0), undefined);
  await new Promise((done) => setTimeout(done, 40));
  assert.equal(watch.state, "waiting");
  provider.requestImage(1);
  await new Promise((done) => setTimeout(done, 40));
  assert.equal(watch.state, "down");
  stop();
});
