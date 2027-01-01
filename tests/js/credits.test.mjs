import { test } from "node:test";
import assert from "node:assert/strict";
import { matching } from "../../app/views/static/earth/credits.js";

const row = (who, use, terms = "") => ({ who: [{ text: who, url: "https://example.org/" }], use, terms: terms ? [{ text: terms }] : [] });
const sections = [
  { name: "Hazards", rows: [row("USGS", "Earthquakes worldwide"), row("GeoNet", "New Zealand earthquakes", "CC BY 3.0 NZ")] },
  { name: "transit", rows: [row("MBTA / MassDOT", "MBTA, Boston, MA", "MassDOT Developers License Agreement")] },
];
const found = (text) => matching(sections, text).flatMap((section) => section.rows.map((one) => one.who[0].text));

test("without a word to look for, everything is there", () => {
  assert.equal(matching(sections, "  "), sections);
});

test("a source is found by its name, what it is used for, its terms or its section", () => {
  assert.deepEqual(found("usgs"), ["USGS"]);
  assert.deepEqual(found("boston"), ["MBTA / MassDOT"]);
  assert.deepEqual(found("cc by"), ["GeoNet"]);
  assert.deepEqual(found("live transit"), ["MBTA / MassDOT"]);
  assert.deepEqual(found("earthquakes zealand"), ["GeoNet"]);
});

test("a section without a match is left out", () => {
  assert.deepEqual(matching(sections, "geonet").map((section) => section.name), ["Hazards"]);
  assert.deepEqual(matching(sections, "nobody"), []);
});
