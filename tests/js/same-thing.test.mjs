// Finding a selected thing again after its layer brought new data (same-thing.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { findAgain, identityOf, sameSpot } from "../../app/views/static/earth/same-thing.js";

const at = (lon, lat, properties, id) => ({ type: "Feature", ...(id === undefined ? {} : { id }), geometry: { type: "Point", coordinates: [lon, lat] }, properties });

test("a thing with a name of its own is found wherever it went", () => {
  const bus = at(10, 50, { title: "Line 5", "Vehicle ID": "x:7" });
  const now = at(10.3, 50.2, { title: "Line 5 (short)", "Vehicle ID": "x:7" });
  assert.equal(findAgain(bus, [at(10, 50, { title: "Line 5", "Vehicle ID": "x:8" }), now]), now);
  // It left the data: the other bus standing where it was is not it.
  assert.equal(findAgain(bus, [at(10, 50, { title: "Line 5", "Vehicle ID": "x:8" })]), null);
});

test("ids of 0 count, empty ones do not", () => {
  assert.equal(identityOf(at(0, 0, { MMSI: 0 })), "MMSI:0");
  assert.equal(identityOf(at(0, 0, { MMSI: "", title: "a" })), null);
  assert.equal(identityOf(at(0, 0, { title: "a" }, 0)), "id:0");
  assert.equal(identityOf(null), null);
});

test("without an id, the same name at the same place wins over a nearer copy in the list", () => {
  const quake = at(5, 5, { title: "M 2.1" }), same = at(5, 5, { title: "M 2.1" });
  assert.equal(findAgain(quake, [at(5.001, 5, { title: "M 2.1" }), same]), same);
  assert.ok(sameSpot(quake, same));
});

test("of several with one name, the nearest is taken when it moves", () => {
  const p = { title: "Glider (anonymous)", "Track (°)": 90 }, glider = at(7, 46, p);
  const near = at(7.01, 46, p), far = at(7.1, 46, p);
  assert.equal(findAgain(glider, [far, near]), near);
  assert.equal(findAgain(glider, [at(8, 46, p), at(9, 46, p)]), null); // 77 km in one refresh is another one
});

test("a warning that ran out is not swapped for its neighbour", () => {
  const p = { title: "Flood Warning" };
  assert.equal(findAgain(at(7, 46, p), [at(7.01, 46, p), at(7.02, 46, p)]), null);
});

test("the only thing of its name may have moved a fair way, over the date line too", () => {
  const p = { title: "Radiosonde X1" }, moved = at(-179.9, 10, p);
  assert.equal(findAgain(at(179.9, 10, p), [moved, at(1, 1, { title: "Radiosonde X2" })]), moved);
  assert.equal(findAgain(at(100, 10, p), [moved]), null);
});

test("the same object, nothing to look in, and things without a place", () => {
  const one = at(1, 1, { title: "a" });
  assert.equal(findAgain(one, [one]), one);
  for (const list of [[], null, undefined]) assert.equal(findAgain(one, list), null);
  assert.equal(findAgain(null, [one]), null);
  const area = { geometry: { type: "Polygon", coordinates: [] }, properties: { title: "Area" } }, again = { ...area };
  assert.equal(findAgain(area, [again]), again);
});
