// Pure helpers behind the aircraft card's photo (planespotters.js) and the base imagery (robust.js):
// which Planespotters answers may be shown, which tiles are grey placeholders, and the far-mosaic fade.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readPhoto } from "../../app/views/static/earth/planespotters.js";
import { farMosaicAlpha, isFlatGray } from "../../app/views/static/earth/robust.js";

const photo = (overrides = {}) => ({
  link: "https://www.planespotters.net/photo/1104278/d-hoae",
  photographer: "  Tomas Milosch ",
  thumbnail_large: { src: "https://t.plnspttrs.net/38380/1104278_85bdba58a0_280.jpg", size: { width: 420, height: 280 } },
  thumbnail: { src: "https://t.plnspttrs.net/38380/1104278_85bdba58a0_t.jpg", size: { width: 200, height: 133 } },
  ...overrides,
});

test("the large thumbnail is preferred, credited and linked", () => {
  assert.deepEqual(readPhoto({ photos: [photo()] }), {
    src: "https://t.plnspttrs.net/38380/1104278_85bdba58a0_280.jpg", width: 420, height: 280,
    photographer: "Tomas Milosch", link: "https://www.planespotters.net/photo/1104278/d-hoae",
  });
  const small = readPhoto({ photos: [photo({ thumbnail_large: null })] });
  assert.equal(small.src, "https://t.plnspttrs.net/38380/1104278_85bdba58a0_t.jpg");
});

test("only Planespotters' own image host and pages are accepted", () => {
  assert.equal(readPhoto({ photos: [photo({ link: "https://evil.example/photo" })] }), null);
  assert.equal(readPhoto({ photos: [photo({ link: "http://www.planespotters.net/photo/1" })] }), null);
  const elsewhere = { src: "https://plnspttrs.net.evil.example/a.jpg" };
  assert.equal(readPhoto({ photos: [photo({ thumbnail_large: elsewhere, thumbnail: elsewhere })] }), null);
  // The next photo is used when the first fails the checks.
  assert.equal(readPhoto({ photos: [photo({ link: "javascript:alert(1)" }), photo()] }).photographer, "Tomas Milosch");
});

test("empty and malformed answers give no photo", () => {
  for (const answer of [null, {}, { photos: [] }, { photos: "x" }, { photos: [null, 3] }, { error: "User-Agent" }]) {
    assert.equal(readPhoto(answer), null);
  }
  assert.equal(readPhoto({ photos: [photo({ photographer: 42 })] }).photographer, "");
});

const tile = (pixel) => { const data = new Uint8ClampedArray(12 * 12 * 4); for (let i = 0; i < data.length; i += 4) data.set(pixel(i / 4), i); return data; };

test("a flat grey placeholder is recognised; photos, water, snow and black are not", () => {
  assert.equal(isFlatGray(tile(() => [204, 204, 204, 255])), true);
  assert.equal(isFlatGray(tile((i) => [128 + (i % 3), 129, 128, 255])), true);
  assert.equal(isFlatGray(tile((i) => [60 + (i % 40), 90 + (i % 30), 40, 255])), false); // fields
  assert.equal(isFlatGray(tile(() => [20, 50, 90, 255])), false);                          // water
  assert.equal(isFlatGray(tile((i) => [i % 2 ? 250 : 200, i % 2 ? 250 : 200, i % 2 ? 252 : 202, 255])), false); // textured snow
  assert.equal(isFlatGray(tile(() => [0, 0, 0, 255])), false);
  assert.equal(isFlatGray(new Uint8ClampedArray(0)), false);
});

test("the far mosaic fades smoothly with height", () => {
  const fade = [15000, 60000];
  assert.equal(farMosaicAlpha(1000, fade), 0);
  assert.equal(farMosaicAlpha(15000, fade), 0);
  assert.equal(farMosaicAlpha(37500, fade), 0.5);
  assert.equal(farMosaicAlpha(60000, fade), 1);
  assert.equal(farMosaicAlpha(2e7, fade), 1);
  let last = 0;
  for (let h = 15000; h <= 60000; h += 1500) { const a = farMosaicAlpha(h, fade); assert.ok(a >= last); last = a; }
});
