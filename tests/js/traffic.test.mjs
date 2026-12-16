import assert from "node:assert/strict";
import test from "node:test";
import { joinTiles, linkTile, splitRoads, clipLine } from "../../app/views/static/earth/road-graph.js";
import { drivesOnLeft, isDeadEnd, isEdge, TrafficSim } from "../../app/views/static/earth/traffic-sim.js";

const road = (cls, pts, more = {}) => ({ cls, oneway: 0, hidden: false, level: 0, pts, ...more });
// A tile's roads on a flat plane, 1 unit = 0.5 m, offset by whole tiles.
function tile(lines, tx = 0) {
  const { roads, nodes } = splitRoads(lines, 4096);
  for (const line of roads) {
    const n = line.pts.length / 2;
    line.pos = new Float64Array(n * 3); line.cum = new Float64Array(n); line.level = null; line.closed = false;
    for (let i = 0; i < n; i++) {
      line.pos[3 * i] = (line.pts[2 * i] + tx * 4096) / 2; line.pos[3 * i + 1] = -line.pts[2 * i + 1] / 2;
      if (i) line.cum[i] = line.cum[i - 1] + Math.hypot(line.pos[3 * i] - line.pos[3 * i - 3], line.pos[3 * i + 1] - line.pos[3 * i - 2]) / 1000;
    }
    line.length = line.cum[n - 1];
  }
  return linkTile(roads, nodes);
}
const seeded = (seed = 7) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

test("a line is clipped to its tile and says where it was cut", () => {
  assert.deepEqual(clipLine([-50, 100, 200, 100, 300, 100], 4096), [{ pts: [0, 100, 200, 100, 300, 100], startCut: true, endCut: false }]);
  const twice = clipLine([100, 4000, 100, 4200, 300, 4200, 300, 4000], 4096);
  assert.deepEqual(twice.map(({ startCut, endCut }) => [startCut, endCut]), [[false, true], [true, false]]);
});

test("a side street joins the middle of the road it ends on, even a metre short of it", () => {
  for (const end of [1000, 1002]) {
    const { roads } = tile([road("primary", [100, 1000, 2000, 1000]), road("minor", [900, 2000, 900, end])]);
    assert.equal(roads.length, 3, `ending at ${end}`);
    const side = roads.find(({ cls }) => cls === "minor");
    assert.equal(side.end.ends.length, 3);
    assert.equal(isDeadEnd(side, true), true);
    assert.equal(isDeadEnd(side, false), false);
  }
});

test("a bridge does not join the road under it", () => {
  const under = road("primary", [100, 1000, 900, 1000, 2000, 1000]);
  const over = (level) => road("motorway", [900, 100, 900, 1000, 900, 2000], { level });
  assert.equal(tile([under, over(1)]).roads.length, 2);
  assert.equal(tile([under, over(0)]).roads.length, 4);
});

test("the two copies of a road at a tile edge are one road", () => {
  const west = tile([road("motorway", [3000, 1000, 4160, 1000], { oneway: 1 }), road("motorway", [4160, 1030, 3000, 1030], { oneway: 1 })]);
  const east = tile([road("motorway", [-64, 1001, 1000, 1001], { oneway: 1 }), road("motorway", [1000, 1031, -64, 1031], { oneway: 1 })], 1);
  assert.equal(isEdge(west.roads[0], false), true);
  assert.equal(joinTiles(west, east, "e"), 2);
  assert.equal(isEdge(west.roads[0], false), false);
  assert.equal(west.roads[0].end.twin, east.roads[0].start);
  assert.equal(east.roads[1].end.twin, west.roads[1].start);
});

test("no car ever stands still, whatever road it ends up on", () => {
  // A grid of streets with one-way expressways, a closed road, dead ends, a tunnel and one-way roads that stop.
  const lines = [];
  for (let i = 1; i <= 7; i++) {
    lines.push(road(i % 3 ? "minor" : "secondary", [200, i * 500, 3800, i * 500]));
    lines.push(road(i % 2 ? "service" : "tertiary", [i * 500, 200, i * 500, 3800], { oneway: i === 3 ? 1 : i === 5 ? -1 : 0 }));
  }
  lines.push(road("motorway", [-64, 1750, 4160, 1750], { oneway: 1, level: 1 }), road("motorway", [1000, 3700, 2000, 3650], { oneway: 1 }),
    road("trunk", [500, 1250, 3500, 1250], { hidden: true }));
  const { roads } = tile(lines);
  roads[4].closed = true;
  const sim = new TrafficSim({ random: seeded() });
  const random = seeded(11);
  for (let i = 0; i < 300; i++) {
    const line = roads[Math.floor(random() * roads.length)];
    if (!line.closed) sim.add(line, line.oneway ? line.oneway === 1 : random() < 0.5, random() * line.length, { kind: "car", colour: [1, 1, 1], length: 4.6 }, { grown: 1 });
  }
  for (const seconds of [0.033, 0.5, 2]) for (let round = 0; round < 60; round++) {
    const driven = new Map(sim.cars.map((car) => [car, 0]));
    for (let i = 0; i < 10; i++) {
      const was = new Map(sim.cars.map((car) => [car, [car.pos.x, car.pos.y]]));
      sim.step(seconds);
      for (const [car, [x, y]] of was) driven.set(car, driven.get(car) + Math.hypot(car.pos.x - x, car.pos.y - y));
    }
    for (const car of sim.cars) {
      assert.ok(car.v > 2, `a car crawls at ${car.v} m/s`);
      if (!car.leaving) assert.ok(driven.get(car) > 0.3, `a car stopped on a ${car.line.cls} road`);
      assert.ok([car.pos.x, car.pos.y, car.side, car.heading.x].every(Number.isFinite));
      assert.ok(!car.line.oneway || car.forward === (car.line.oneway === 1), "a car drives the wrong way");
    }
  }
});

test("a car at the end of a one-way road with nowhere to go leaves instead of blocking it", () => {
  const { roads } = tile([road("motorway", [100, 100, 1000, 100], { oneway: 1 })]);
  const sim = new TrafficSim({ random: seeded() });
  sim.add(roads[0], true, roads[0].length - 0.01, { kind: "car", colour: [1, 1, 1], length: 4.6 }, { grown: 1 });
  for (let i = 0; i < 100; i++) sim.step(0.05);
  assert.equal(sim.cars.length, 0);
});

test("a fast car slows behind a slow one instead of driving through it", () => {
  const { roads } = tile([road("primary", [100, 100, 4000, 100])]);
  const sim = new TrafficSim({ random: () => 0.1 });
  const looks = { kind: "car", colour: [1, 1, 1], length: 4.6 };
  const slow = sim.add(roads[0], true, 0.06, looks, { grown: 1 }), fast = sim.add(roads[0], true, 0, looks, { grown: 1 });
  slow.jitter = 0.3; slow.v = 5; fast.jitter = 1.2;
  for (let i = 0; i < 600; i++) { sim.step(0.033); assert.ok(slow.at - fast.at > 0.0035, "the cars overlap"); }
});

test("cars keep to their side of the road", () => {
  assert.equal(drivesOnLeft(-0.12, 51.5), true);
  for (const [lon, lat] of [[-96.79, 32.8], [2.35, 48.86], [116.4, 39.9]]) assert.equal(drivesOnLeft(lon, lat), false);
  for (const [lon, lat] of [[139.7, 35.7], [151.2, -33.9], [77.2, 28.6]]) assert.equal(drivesOnLeft(lon, lat), true);
  const { roads } = tile([road("minor", [100, 100, 4000, 100])]);
  const sim = new TrafficSim({ random: seeded() });
  const looks = { kind: "car", colour: [1, 1, 1], length: 4.6 };
  assert.ok(sim.add(roads[0], true, 0.1, looks).side > 0);
  sim.left = true;
  assert.ok(sim.add(roads[0], true, 0.1, looks).side < 0);
});
