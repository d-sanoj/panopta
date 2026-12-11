// What a place mark says, and which fly-to requests mean the place marked last (placemark.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { markText, meansLastMark } from "../../app/views/static/earth/placemark.js";

test("a mark shows the name and what and where the place is, without the source's name", () => {
  assert.equal(markText({ name: "Taj Mahal", subtitle: "Tomb · IN · Wikidata" }), "Taj Mahal\nTomb · IN");
  assert.equal(markText({ name: "Paris" }), "Paris");
  assert.equal(markText({ name: " ", subtitle: "OpenStreetMap" }), "Marked place");
  assert.equal(markText(null), "Marked place");
});

test("there, it and that place mean the last mark; a real name does not", () => {
  for (const word of ["there", " It ", "that place", "the pin"]) assert.equal(meansLastMark(word), true, word);
  for (const word of ["Taj Mahal", "Therese", "", null]) assert.equal(meansLastMark(word), false, String(word));
});
