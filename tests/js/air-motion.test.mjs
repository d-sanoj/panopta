// The aircraft layer's dead-reckoning step (air.js travel): the cheap flat step used for short moves must
// agree with the great circle it replaced, cross the date line cleanly, and leave long moves to the sphere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { easeFrom, fixIsBehind, flownLegs, joinReports, passedFixes, planeFrom, positionAt, reportedFix, routeLine, trackAt, trailLine, travel } from "../../app/views/static/earth/air.js";
import { featureDetails, flightArrival } from "../../app/views/static/earth/feature-details.js";

test("recorded flight legs are ordered, join OpenSky's sparse cruise fixes and reject future fixes", () => {
  const points = [[80, -179.99, 0, 1010], [40, 179.99, 0, 1000],
    [400, -179.4, 0, 1200], [450, -179.38, 0, 1200], [600, -179.2, 0, 1200]];
  // OpenSky keeps a fix at least every 15 minutes in a straight cruise: a 5-minute gap is one line.
  assert.deepEqual(flownLegs(points, 500).map((leg) => leg.map((row) => row[0])), [[40, 80, 400, 450]]);
  assert.ok(fixIsBehind(points[1], [-179.98, 0], 90));
  assert.equal(fixIsBehind(points[0], [179.98, 0], 90), false);
});

test("recorded flight legs break only at a coverage gap or an impossible jump, and fill missing heights", () => {
  // 14 minutes of straight cruise at about 230 m/s between fixes, then 40 minutes out of coverage.
  const cruise = [[0, 10, 50, 11000], [840, 12.8, 50, 11000], [1680, 15.6, 50, 11000], [4080, 23.6, 50, 11000], [4140, 23.8, 50, 11000]];
  assert.deepEqual(flownLegs(cruise, 5000).map((leg) => leg.map((row) => row[0])), [[0, 840, 1680], [4080, 4140]]);
  // 500 km in two minutes is no aircraft.
  const jump = [[0, 0, 0, 9000], [60, 0.1, 0, 9000], [180, 4.6, 0, 9000], [240, 4.7, 0, 9000]];
  assert.deepEqual(flownLegs(jump, 500).map((leg) => leg.map((row) => row[0])), [[0, 60], [180, 240]]);
  // A fix without a height keeps its place on the line at the last height reported.
  const legs = flownLegs([[0, 0, 0, null], [60, 0.1, 0, 3000], [120, 0.2, 0, null], [180, 0.3, 0, 3300]], 500);
  assert.deepEqual(legs.map((leg) => leg.map((row) => row[3])), [[3000, 3000, 3000, 3300]]);
});

test("the estimated route holds the aircraft's height and comes down only near the airports", () => {
  const unit = (lon, lat) => [Math.cos(lat * Math.PI / 180) * Math.cos(lon * Math.PI / 180),
    Math.cos(lat * Math.PI / 180) * Math.sin(lon * Math.PI / 180), Math.sin(lat * Math.PI / 180)];
  // About 2,200 km out of the departure airport and 3,300 km to go, at 11 km.
  const line = routeLine(unit(0, 0), [20, 0, 11000], unit(50, 0), 11000);
  const rows = [];
  for (let i = 0; i < line.length; i += 3) rows.push(line.slice(i, i + 3));
  assert.deepEqual(rows[0].map((v) => Math.round(v)), [0, 0, 0]);
  assert.deepEqual(rows.at(-1).map((v) => Math.round(v)), [50, 0, 0]);
  assert.ok(rows.some(([lon, , h]) => Math.abs(lon - 20) < 1e-6 && Math.abs(h - 11000) < 1e-6), "passes through the aircraft");
  // Away from the airports (more than 220 km, about 2° here) it never sinks below the aircraft's height.
  for (const [lon, , h] of rows) if (lon > 2 && lon < 48) assert.ok(h > 10999, `${lon}° at ${h} m`);
  // Lon steps stay short, so each piece follows the sphere closely.
  for (let i = 1; i < rows.length; i++) assert.ok(Math.abs(rows[i][0] - rows[i - 1][0]) < 0.6);
  // Across the date line the longitudes wrap instead of sweeping round the world.
  const wrapped = routeLine(unit(170, 10), [-178, 12, 9000], unit(-160, 15), 9000);
  for (let i = 0; i < wrapped.length; i += 3) assert.ok(wrapped[i] >= 169.9 || wrapped[i] <= -159.9);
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

test("an aircraft is moved on from the moment its report was true, however late the report is read", () => {
  const made = (seconds) => ({ geometry: { coordinates: [10, 0] }, properties: { "Track (°)": 90, "Ground speed (kt)": 480, "Barometric altitude (ft)": 33000, _at: Date.now() / 1000 - seconds } });
  const now = performance.now(), [fresh] = positionAt(planeFrom(made(0), now), now), [old] = positionAt(planeFrom(made(60), now), now);
  assert.ok(Math.abs(fresh - 10) < 1e-3);
  assert.ok(Math.abs((old - 10) * 111.32 - 14.8) < 0.3, `${(old - 10) * 111.32} km in a minute`);
  // Two readers of one report agree; a report without a time counts from when it was first read.
  const plain = { geometry: { coordinates: [10, 0] }, properties: { "Track (°)": 90, "Ground speed (kt)": 480 } };
  assert.equal(planeFrom(plain, now).at, planeFrom(plain, now + 5000).at);
});

test("a new report takes over without a jump, across the date line too, and ends on its own course", () => {
  const plane = (lon, lat, alt, track, t0) => ({ lon, lat, alt, track, speed: 240, vs: NaN, t0 });
  const old = plane(179.98, 10, 10000, 90, 0), next = plane(-179.995, 10.01, 10100, 100, 9000);
  const before = positionAt(old, 10000);
  easeFrom(old, next, 10000);
  const after = positionAt(next, 10000);
  before.forEach((value, i) => assert.ok(Math.abs(value - after[i]) < 1e-6, `${value} is ${after[i]}`));
  assert.ok(Math.abs(trackAt(next, 10000) - 90) < 1e-9);
  assert.equal(trackAt(next, 13000), 100);
  assert.deepEqual(positionAt(next, 13000), positionAt({ ...next, ease: null }, 13000));
  const elsewhere = plane(20, 10, 0, 0, 9000);
  easeFrom(old, elsewhere, 10000);
  assert.equal(elsewhere.ease, undefined);
});

test("the flown line drops only fixes the aircraft has yet to reach", () => {
  const plane = { at: 100, since: 100, track: 90 }, here = [1, 0];
  const leg = [[50, 1.5, 0, 0], [100, 0.9, 0, 0], [110, 0.95, 0, 0], [120, 1.1, 0, 0]];
  // The first lies ahead, but it is older than the report: the aircraft turned round since.
  assert.deepEqual(passedFixes(leg, here, plane).map((row) => row[0]), [50, 100, 110]);
  assert.equal(passedFixes(leg.slice(0, 3), here, plane).length, 3);
  assert.deepEqual(passedFixes([], here, plane), []);
});

test("a recent fix ahead of an aircraft whose report has no time is left out until it is passed", () => {
  const properties = { "ICAO address": "abc123", "Track (°)": 90, "Ground speed (kt)": 505 }, now = Date.now() / 1000;
  const report = (extra) => planeFrom({ geometry: { coordinates: [87.7, 55.19] }, properties: { ...properties, ...extra } });
  const leg = [[now - 100, 87.58, 55.19, 0], [now - 25, 87.67, 55.19, 0], [now - 4, 87.82, 55.19, 0]];
  assert.equal(passedFixes(leg, [87.7, 55.19], report({})).length, 2);
  assert.equal(passedFixes(leg, [87.9, 55.19], report({})).length, 3);
  assert.equal(passedFixes(leg, [87.7, 55.19], report({ _at: now })).length, 3); // a dated report is newer: it turned round
  // Nor is the report itself put after that fix, which would turn the line back. Reports in order all stay.
  assert.deepEqual(joinReports(leg, [reportedFix(report({}))]), leg);
  assert.equal(joinReports(leg, [reportedFix(report({ _at: now }))]).length, 4);
  assert.equal(joinReports(leg.slice(0, 2), [reportedFix(report({}))]).length, 3);
});

test("a long gap between fixes is filled along the great circle at an even climb", () => {
  const line = trailLine([[0, 0, 50, 9000], [900, 3, 50, 10000]]), rows = line.length / 3;
  assert.ok(rows > 10);
  assert.deepEqual(line.slice(0, 3), [0, 50, 9000]);
  assert.deepEqual(line.slice(-3), [3, 50, 10000]);
  const middle = Math.floor(rows / 2) * 3;
  assert.ok(line[middle + 1] > 50 && line[middle + 2] > 9400 && line[middle + 2] < 9600);
  assert.deepEqual(trailLine([]), []);
});
