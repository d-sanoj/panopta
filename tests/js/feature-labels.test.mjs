import test from "node:test";
import assert from "node:assert/strict";
import { featureTitle, labelLimit } from "../../app/views/static/earth/feature-labels.js";

test("Only reported names or identifiers appear on markers", () => {
  assert.equal(featureTitle({ properties: { title: " STARLINK-32903 ", "NORAD ID": 123 } }), "STARLINK-32903");
  assert.equal(featureTitle({ properties: { MMSI: 123456789 } }), "123456789");
  assert.equal(featureTitle({ properties: {} }), "");
  assert.equal(featureTitle({ properties: { title: "a".repeat(200) } }).length, 80);
});

test("Density grows with zoom and screen area but remains bounded", () => {
  assert.ok(labelLimit(390, 844, 30000000) < labelLimit(1440, 900, 30000000));
  assert.ok(labelLimit(1440, 900, 30000000) < labelLimit(1440, 900, 20000));
  assert.equal(labelLimit(7680, 4320, 100), 24);
});

test("a small zoom across the old density cutoff cannot change a screenful of names", () => {
  for (const h of [50000, 2000000]) {
    assert.ok(Math.abs(labelLimit(1440, 900, h - 1) - labelLimit(1440, 900, h + 1)) <= 1);
  }
});
