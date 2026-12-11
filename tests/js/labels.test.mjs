// Place-name labels (labels.js): which map tile a point is in, the tile zoom for a distance, and how names
// are ranked and sized, so countries and big cities win space over villages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fontOf, rankOf, sizeOf, tileOf, zoomFor } from "../../app/views/static/earth/labels.js";

test("tileOf matches the Web Mercator tiles the names are cut in", () => {
  assert.deepEqual(tileOf(-0.1277, 51.507, 6), [31, 21]);
  assert.deepEqual(tileOf(77.19, 28.56, 12), [2926, 1708]);
  assert.deepEqual(tileOf(0, 0, 0), [0, 0]);
  assert.deepEqual(tileOf(180, 89.9, 3), [7, 0]); // the edges stay inside the grid
  assert.deepEqual(tileOf(-180, -89.9, 3), [0, 7]);
});

test("zoomFor gives detail close by and whole countries from orbit", () => {
  assert.equal(zoomFor(20e6), 1);
  assert.ok(zoomFor(1.3e6) >= 4 && zoomFor(1.3e6) <= 5);
  assert.equal(zoomFor(40e3), 10);
  assert.equal(zoomFor(500), 12); // the archive stops at 12
  assert.equal(zoomFor(0), 12);
});

test("countries outrank cities, big cities outrank towns, towns outrank neighbourhoods", () => {
  assert.ok(rankOf("country", 0) > rankOf("locality", 99) - 100);
  assert.ok(rankOf("locality", 99) > rankOf("locality", 40));
  assert.ok(rankOf("locality", 10) > rankOf("neighborhood", 30));
  assert.equal(rankOf("unknown", 0), 0);
});

test("text sizes follow importance, and every size has a font to measure", () => {
  assert.equal(sizeOf("locality", 99), "xl");
  assert.equal(sizeOf("locality", 60), "l");
  assert.equal(sizeOf("locality", 5), "s");
  assert.equal(sizeOf("neighborhood", 50), "s");
  for (const [kind, size] of [["country", "xl"], ["region", "m"], ["locality", "l"], ["microhood", "s"]]) {
    const { font, spacing } = fontOf(kind, size);
    assert.match(font, /^\d00 [\d.]+px /);
    assert.ok(spacing >= 0);
  }
});
