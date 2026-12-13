import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { decodeWaterMask } from "../../app/views/static/earth/water.js";

const radians = Math.PI / 180;
const rectangle = (west, south, east, north) => ({
  west: west * radians, south: south * radians, east: east * radians, north: north * radians,
});

test("the bundled mask distinguishes ocean, a major lake, land, and a mixed coastal tile", () => {
  const bytes = gunzipSync(readFileSync(new URL("../../app/views/static/earth/data/water-mask.bin.gz", import.meta.url)));
  const mask = decodeWaterMask(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));

  assert.deepEqual(mask(rectangle(-47, 24, -46, 25)), Uint8Array.of(255));
  assert.deepEqual(mask(rectangle(-87.25, 43.3, -87.2, 43.35)), Uint8Array.of(255));
  assert.deepEqual(mask(rectangle(21, 21, 22, 22)), Uint8Array.of(0));

  const coast = mask(rectangle(-124, 36, -120, 39));
  assert.equal(coast.length, 64 * 64);
  assert.equal(coast[0], 255);
  assert.equal(coast.at(-1), 0);
});
