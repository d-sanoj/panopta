// The search box: what comes first. It never reads the words as a request; the assistant does that.
import { test } from "node:test";
import assert from "node:assert/strict";
import { named, ranked, readPoint } from "../../app/views/static/earth/searchbox.js";

test("an exact name wins, and a place comes before a layer that matches as well", () => {
  const rows = [{ kind: "layer", title: "London road cameras" }, { kind: "place", title: "New London" }, { kind: "view", title: "London" },
    { kind: "place", title: "Londonderry" }];
  assert.deepEqual(ranked(rows, "london").map((row) => row.title), ["London", "Londonderry", "London road cameras", "New London"]);
  assert.equal(ranked([{ kind: "place", title: "Earthquake Lake" }, { kind: "layer", title: "Earthquakes" }], "earthquakes")[0].kind, "layer");
});

test("the same place is listed once", () => {
  assert.equal(ranked([{ kind: "view", title: "Paris" }, { kind: "place", title: "Paris" }, { kind: "place", title: "Paris", sub: "US" }], "paris").length, 2);
});

test("a row comes before the assistant only when it is named by what was typed", () => {
  assert.equal(named({ kind: "place", title: "Paris" }, "paris"), true);
  assert.equal(named({ kind: "layer", title: "London road cameras" }, "london road"), true);
  assert.equal(named({ kind: "point", title: "27.98, 86.92" }, "27.98, 86.92"), true);
  // A result that only contains a word of the request, or a misspelling, leaves it to the assistant.
  assert.equal(named({ kind: "place", title: "Chile" }, "show earthquakes in chile"), false);
  assert.equal(named({ kind: "place", title: "Eiffel Tower" }, "efiel tower"), false);
  assert.equal(named({ kind: "place", title: "Paris" }, ""), false);
});

test("coordinates are read only when they are on Earth", () => {
  assert.deepEqual(readPoint("27.98, 86.92"), { lat: 27.98, lon: 86.92 });
  assert.equal(readPoint("127, 86"), null);
  assert.equal(readPoint("Paris"), null);
});

test("numbered addresses are distinct from map commands and coordinates", async () => {
  const { addressQuery } = await import("../../app/views/static/earth/net.js");
  for (const text of ["1600 Pennsylvania Ave NW, Washington DC", "12A High St", "10-14 Baker Road"]) assert.equal(addressQuery(text), true);
  for (const text of ["40 N, 74 W", "32.5, -96.5", "5 fastest aircraft", "150 km of Dallas", "5 flights in India"]) assert.equal(addressQuery(text), false);
});
