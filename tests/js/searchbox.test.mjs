// The search box's own rules: what comes first, and when the words are meant for the assistant.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ranked, readPoint, readsAsRequest } from "../../app/views/static/earth/searchbox.js";

const CATALOG = [["earthquakes", "Earthquakes"], ["london-cameras", "London road cameras"], ["airports", "Airports"]]
  .map(([id, name]) => ({ id, name, mode: "data", category: "x" }));

test("an exact name wins, and a place comes before a layer that matches as well", () => {
  const rows = [{ kind: "layer", title: "London road cameras" }, { kind: "place", title: "New London" }, { kind: "view", title: "London" },
    { kind: "place", title: "Londonderry" }];
  assert.deepEqual(ranked(rows, "london").map((row) => row.title), ["London", "Londonderry", "London road cameras", "New London"]);
  assert.equal(ranked([{ kind: "place", title: "Earthquake Lake" }, { kind: "layer", title: "Earthquakes" }], "earthquakes")[0].kind, "layer");
});

test("the same place is listed once", () => {
  assert.equal(ranked([{ kind: "view", title: "Paris" }, { kind: "place", title: "Paris" }, { kind: "place", title: "Paris", sub: "US" }], "paris").length, 2);
});

test("requests go to the assistant first, names are searched", () => {
  for (const text of ["show earthquakes near Tokyo", "what is the deepest lake", "follow BAW123", "north up", "is it raining?", "fly to Mount Everest"]) {
    assert.equal(readsAsRequest(text, CATALOG), true, text);
  }
  for (const text of ["Tokyo", "Crater Lake", "North Korea", "Can Tho", "London road cameras", "earthquakes", "27.98, 86.92", "Golden Gate Bridge", "Isle of Man"]) {
    assert.equal(readsAsRequest(text, CATALOG), false, text);
  }
});

test("coordinates are read only when they are on Earth", () => {
  assert.deepEqual(readPoint("27.98, 86.92"), { lat: 27.98, lon: 86.92 });
  assert.equal(readPoint("127, 86"), null);
  assert.equal(readPoint("Paris"), null);
});
