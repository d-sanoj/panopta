// The aircraft layer's dead-reckoning step (air.js travel): the cheap flat step used for short moves must
// agree with the great circle it replaced, cross the date line cleanly, and leave long moves to the sphere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixIsBehind, flownLegs, travel } from "../../app/views/static/earth/air.js";
import { featureDetails, flightArrival } from "../../app/views/static/earth/feature-details.js";

test("recorded flight legs are ordered, split at gaps and reject future fixes", () => {
  const points = [[80, -179.99, 0, 1010], [40, 179.99, 0, 1000],
    [400, -179.4, 0, 1200], [450, -179.38, 0, 1200], [600, -179.2, 0, 1200]];
  assert.deepEqual(flownLegs(points, 500).map((leg) => leg.map((row) => row[0])), [[40, 80], [400, 450]]);
  assert.ok(fixIsBehind(points[1], [-179.98, 0], 90));
  assert.equal(fixIsBehind(points[0], [179.98, 0], 90), false);
});

test("flight summary exposes arrival and separates live tracking from registration", () => {
  const input = { To: "LHR", "Ground speed (kt)": 250, Registration: "N842PT",
    "Barometric altitude (ft)": 20000, From: "JFK", _to_lon: 1, _to_lat: 0 };
  const groups = featureDetails(input, { aircraft: true, coordinates: [0, 0] });
  assert.deepEqual(groups.registration, [["Registration", "N842PT"]]);
  assert.deepEqual(groups.primary.slice(0, 2), [["Departure airport", "JFK"], ["Destination", "LHR"]]);
  assert.deepEqual(groups.extra, []);
  assert.equal(groups.tracking.length, 2);
  assert.equal(flightArrival(input, [0, 0], 100, Date.UTC(2026, 0, 1, 23, 55)), "Approx. 00:13 UTC · 2026-01-02");
  assert.equal(flightArrival({ ...input, Arrival: "18:40 UTC" }, [0, 0]), "18:40 UTC");
  assert.equal(flightArrival({ ...input, "Barometric altitude (ft)": "ground" }, [0, 0]), "Unavailable");
});

const R = 6371008.8, RAD = Math.PI / 180;
function greatCircle(lon, lat, bearing, meters) {
  const d = meters / R, p1 = lat * RAD, b = bearing * RAD;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [((l2 / RAD + 540) % 360) - 180, p2 / RAD];
}
const metres = ([a, b], [c, d]) => Math.hypot((a - c) * Math.cos(b * RAD), b - d) * RAD * R;

test("a short flat step lands within metres of the great circle", () => {
  for (const [lon, lat] of [[-0.45, 51.47], [114.17, 22.28], [-73.98, 40.76], [18.0, 69.6]]) {
    for (const bearing of [0, 45, 90, 180, 270, 333]) {
      const off = metres(travel(lon, lat, bearing, 24000), greatCircle(lon, lat, bearing, 24000));
      assert.ok(off < 150, `${lon},${lat} ${bearing}°: ${off.toFixed(0)} m`);
    }
  }
});

test("the flat step crosses the date line and keeps longitude in range", () => {
  const [lon] = travel(179.9, 10, 90, 30000);
  assert.ok(lon < -179 && lon >= -180, lon);
});

test("long moves and polar positions still use the sphere", () => {
  assert.deepEqual(travel(0, 10, 45, 500000), greatCircle(0, 10, 45, 500000));
  assert.deepEqual(travel(10, 82, 90, 20000), greatCircle(10, 82, 90, 20000));
});
