import { test } from "node:test";
import assert from "node:assert/strict";
import {
  airspaceBand, along, bridgeHeights, densify, designators, distance, heading, lineStyle, linesOf, nearestVertex, offset,
  parallel, paved, ringsOf, runwayMarks, stripRing,
} from "../../app/views/static/earth/waygeom.js";
import { wantsWays } from "../../app/views/static/earth/ways.js";

const near = (a, b, tolerance = 0.5) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not within ${tolerance} of ${b}`);

test("distance, heading and offset agree with each other", () => {
  near(distance([0, 0], [0, 1]), 111195, 300);
  near(heading([0, 0], [0, 1]), 0, 0.01);
  near(heading([0, 0], [1, 0]), 90, 0.01);
  near(heading([0, 0], [0, -1]), 180, 0.01);
  const moved = offset([10, 50], 90, 1000, 0);
  near(distance([10, 50], moved), 1000, 1);
  near(heading([10, 50], moved), 90, 0.1);
  // Positive "across" is to the right of the heading: heading north, right is east.
  assert.ok(offset([0, 0], 0, 0, 10)[0] > 0);
});

test("densify adds points so no step is longer than asked, and keeps both ends", () => {
  const line = densify([[0, 0], [0.01, 0]], 100);
  assert.deepEqual(line[0], [0, 0]);
  assert.deepEqual(line.at(-1), [0.01, 0]);
  for (let i = 1; i < line.length; i++) assert.ok(distance(line[i - 1], line[i]) <= 100.01);
  assert.deepEqual(densify([[1, 2]], 10), [[1, 2]]);
  assert.deepEqual(densify(null, 10), []);
});

test("along spaces points evenly across vertices and stops at its limit", () => {
  const line = [[0, 0], [0.001, 0], [0.002, 0]]; // two 111 m segments
  const points = along(line, 10);
  assert.equal(points.length, 22);
  for (let i = 1; i < points.length; i++) near(distance(points[i - 1].at, points[i].at), 10, 0.05);
  assert.ok(points.every((p) => Math.abs(p.heading - 90) < 0.01));
  assert.equal(points.at(-1).index, 1);
  assert.equal(along(line, 10, 5).length, 5);
});

test("parallel lines keep their spacing, including round a bend", () => {
  const line = [[0, 0], [0.001, 0], [0.001, 0.001]];
  const right = parallel(line, 2), left = parallel(line, -2);
  near(distance(right[0], left[0]), 4, 0.01);
  near(distance(right[2], left[2]), 4, 0.01);
  // Heading east the right-hand rail is to the south.
  assert.ok(right[0][1] < 0 && left[0][1] > 0);
  assert.deepEqual(parallel([[1, 1]], 2), [[1, 1]]);
});

test("a bridge deck runs straight between its ends", () => {
  assert.deepEqual(bridgeHeights([10, 2, 0, 3, 20]), [10, 12.5, 15, 17.5, 20]);
  assert.deepEqual(bridgeHeights([5]), [5]);
});

test("a runway strip ring is closed and as wide as the runway", () => {
  const ring = stripRing([0, 0], [0.03, 0], 45);
  assert.equal(ring.length, 5);
  assert.deepEqual(ring[0], ring[4]);
  near(distance(ring[0], ring[3]), 45, 0.1);
});

test("runway paint: threshold keys at both ends, a dashed centre line and edge stripes", () => {
  const a = [0, 0], b = [0.03, 0]; // about 3.3 km, 45 m wide
  const marks = runwayMarks(a, b, 45);
  const keys = marks.filter(([, , w]) => w === 1.8);
  assert.equal(keys.length, 24); // 12 keys at each end
  // The middle keys leave a gap for the centre line: none comes within a key's half width of it.
  assert.ok(keys.every(([from]) => Math.abs(from[1]) * 111195 > 0.9));
  const centre = marks.filter(([from, to, w]) => w < 1.8 && distance(from, to) < 31 && distance(from, to) > 29);
  assert.ok(centre.length > 50);
  const edges = marks.filter(([from, to]) => distance(from, to) > 3000);
  assert.equal(edges.length, 2);
  // Nothing is painted on strips too short or too narrow to carry markings.
  assert.deepEqual(runwayMarks(a, [0.001, 0], 45), []);
  assert.deepEqual(runwayMarks(a, b, 8), []);
  assert.ok(paved("asphalt") && paved(undefined) && !paved("grass") && !paved("water"));
});

test("runway numbers stand at each end, read from the approach", () => {
  const marks = designators([0, 0], [0.03, 0], "09|27");
  assert.deepEqual(marks.map((m) => m.text), ["09", "27"]);
  assert.ok(marks[0].at[0] < 0.015 && marks[1].at[0] > 0.015);
  assert.deepEqual(designators([0, 0], [0.03, 0], ""), []);
});

test("geometry readers and the nearest vertex", () => {
  assert.deepEqual(linesOf({ type: "LineString", coordinates: [[0, 0], [1, 1]] }), [[[0, 0], [1, 1]]]);
  assert.equal(linesOf({ type: "MultiLineString", coordinates: [[[0, 0]], [[1, 1]]] }).length, 2);
  assert.deepEqual(linesOf({ type: "Point", coordinates: [0, 0] }), []);
  assert.equal(ringsOf({ type: "MultiPolygon", coordinates: [[[[0, 0]], [[9, 9]]], [[[1, 1]]]] }).length, 2);
  assert.deepEqual(ringsOf(null), []);
  near(nearestVertex([[[0, 0], [0, 0.001]]], [0, 0.0011]), 11.1, 0.2);
  assert.equal(nearestVertex([], [0, 0]), Infinity);
});

test("line styles: railway symbol, cased bus routes, dashed buried pipes and ferries", () => {
  const main = lineStyle({ _draw: "rail", _kind: "rail" });
  assert.equal(main.railStroke, true);
  assert.ok(main.width < 1.5);
  assert.equal(main.dash, 0);
  assert.equal(main.casing, null);
  assert.ok(lineStyle({ _draw: "rail", _tracks: 2 }).width > main.width);
  assert.ok(lineStyle({ _draw: "rail", _service: "siding" }).width < main.width);
  assert.ok(lineStyle({ _draw: "rail", _tunnel: true }).dash > 0);
  assert.equal(lineStyle({ _draw: "rail", _kind: "rail", _tunnel: true }).casing, null);
  assert.equal(lineStyle({ _draw: "rail", _kind: "rail", _service: "siding" }).dash, 0);
  const bus = lineStyle({ _draw: "bus", _tint: "#0055aa" });
  assert.equal(bus.color, "#0055aa");
  assert.equal(bus.casing, "#ffffff");
  assert.equal(lineStyle({ _draw: "bus" }, "#ffb84d").color, "#ffb84d");
  assert.ok(lineStyle({ _draw: "pipeline", _substance: "gas", _buried: true }).dash > 0);
  assert.equal(lineStyle({ _draw: "pipeline", _substance: "gas", _buried: false }).dash, 0);
  assert.notEqual(lineStyle({ _draw: "pipeline", _substance: "gas" }).color, lineStyle({ _draw: "pipeline", _substance: "water" }).color);
  assert.ok(lineStyle({ _draw: "ferry" }).dash > 0);
  assert.notEqual(lineStyle({ _draw: "cable", _cable: "power" }).color, lineStyle({ _draw: "cable", _cable: "telecom" }).color);
  assert.ok(lineStyle({ _draw: "boundary", _level: 1 }).width > lineStyle({ _draw: "boundary", _level: 2 }).width);
});

test("airspace bands sit on the ground or the sea level datum as their limits say", () => {
  assert.deepEqual(airspaceBand({ _floor: 0, _floor_agl: true, _ceiling: 1500 }, 200), { low: 200, high: 1500 });
  assert.deepEqual(airspaceBand({ _floor: 600, _ceiling: 300, _ceiling_agl: true }, 100), { low: 600, high: 630 });
  assert.deepEqual(airspaceBand({ _floor: 0, _ceiling: 1000 }, 300), { low: 300, high: 1000 });
});

test("the ways renderer takes only layers whose features carry a drawing hint", () => {
  assert.equal(wantsWays([{ properties: { _draw: "rail" } }]), true);
  assert.equal(wantsWays([{ properties: { title: "x" } }]), false);
  assert.equal(wantsWays(null), false);
});
