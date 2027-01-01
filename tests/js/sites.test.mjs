// What stands at a dot, how it is framed, and what a click on a heat map means (sites.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { distanceKm } from "../../app/views/static/earth/net.js";
import { boxOf, bringsNearer, circle, framing, heatUnder, siteName, siteOf } from "../../app/views/static/earth/sites.js";

const at = (properties = {}) => ({ properties, geometry: { type: "Point", coordinates: [10, 50] } });

test("things with a shape ask for it; reports of an area are marked as wide as that", () => {
  assert.equal(siteOf({ id: "airports" }, at()).outline, "airport");
  assert.equal(siteOf({ id: "dams" }, at()).outline, "dam");
  assert.equal(siteOf({ id: "internet-censorship" }, at()).outline, "country");
  assert.ok(siteOf({ id: "earthquakes" }, at()).radius >= 1000 && !siteOf({ id: "earthquakes" }, at()).outline);
  assert.ok(siteOf({ id: "shipwrecks" }, at()).radius > 0);
});

test("nothing that moves, flies or is drawn by a connected app leaves a mark on the ground", () => {
  for (const layer of [{ id: "norway-ships" }, { id: "transit" }, { id: "sondes" }, { id: "anything", drawn: true }, { id: "x", category: "Cameras" }]) assert.equal(siteOf(layer, at()).radius, 0, layer.id);
  assert.equal(siteOf({ id: "new-tracker" }, at({ "Speed (kt)": 12 })).radius, 0);
});

test("a known size is drawn at that size", () => {
  const iceberg = siteOf({ id: "icebergs" }, at({ "Length (nmi)": 16, "Width (nmi)": 7 }));
  assert.deepEqual([iceberg.radius, iceberg.wide], [16 * 926, 7 * 926]);
  const fire = siteOf({ id: "nsw-fires" }, at({ Size: "1,250 ha" }));
  assert.ok(Math.abs(Math.PI * fire.radius ** 2 / 10000 - 1250) < 1);
  assert.equal(siteOf({ id: "nsw-fires" }, at({ Size: "unknown" })).radius, 90);
});

test("a name is cut from the figure behind it", () => {
  assert.equal(siteName(at({ title: "United Arab Emirates: 12.0% of tests look blocked" })), "United Arab Emirates");
  assert.equal(siteName(at({ title: "Falcon 9 | Starlink" })), "Falcon 9");
  assert.equal(siteName(null), "");
});

test("a circle has its size everywhere, also far north", () => {
  for (const lat of [0, 45, 78]) {
    const ring = circle(10, lat, 2000);
    assert.deepEqual(ring[0], ring.at(-1));
    for (const [lon, y] of ring) assert.ok(Math.abs(distanceKm({ lon: 10, lat }, { lon, lat: y }) - 2) < 0.02, String(lat));
  }
});

test("boxes and framing work across the date line", () => {
  const box = boxOf({ type: "MultiPolygon", coordinates: [[[[179, -18], [179.5, -17], [179, -17]]], [[[-179, -16], [-178, -15], [-179, -15]]]] });
  assert.ok(box[0] > box[2]);
  const view = framing(box);
  assert.ok(Math.abs(Math.abs(view.lon) - 179.5) < 1.01 && view.range < 1.5e6);
  assert.equal(boxOf({ type: "MultiPolygon", coordinates: [] }), null);
});

test("the view is as wide as the thing: a dam from near, a state from high above", () => {
  const dam = framing([-114.739, 36.015, -114.736, 36.017]), texas = framing([-106.6, 25.8, -93.5, 36.5]);
  assert.ok(dam.range >= 400 && dam.range < 1200 && dam.pitch === -45);
  assert.ok(texas.range > 1e6 && texas.range < 3e6 && texas.pitch === -89);
  assert.ok(framing([-180, -80, 180, 80]).range <= 2.2e7);
});

test("a click never throws anybody out who is near already", () => {
  assert.equal(bringsNearer(2600, 2500, true), false);
  assert.equal(bringsNearer(900, 2500, true), false);
  assert.equal(bringsNearer(900000, 2500, true), true);
  assert.equal(bringsNearer(900, 2500, false), true);
});

test("a heat map gives the thing under the pointer, or the crowd", () => {
  const rows = [[10, 50, null], [10.02, 50, null], [30, 10, null], [-179.99, 0, null]];
  assert.deepEqual([heatUnder(rows, 10.015, 50, 0.05).nearest, heatUnder(rows, 10.015, 50, 0.05).count], [1, 2]);
  assert.equal(heatUnder(rows, 20, 20, 0.5), null);
  assert.equal(heatUnder(rows, 179.99, 0, 0.1).nearest, 3); // over the date line
  assert.equal(heatUnder([], 0, 0, 1), null);
});
