import assert from "node:assert/strict";
import test from "node:test";
import { joinTiles, linkTile, splitRoads, clipLine } from "../../app/views/static/earth/road-graph.js";
import { choices, compatible, drivesOnLeft, isDeadEnd, isEdge, movement, TrafficSim } from "../../app/views/static/earth/traffic-sim.js";
import { learnDrop } from "../../app/views/static/earth/traffic.js";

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

test("cars maintain clearance and follow one-way roads through a busy grid", () => {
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
  let moved = 0;
  for (const seconds of [0.033, 0.5, 2]) for (let round = 0; round < 100; round++) {
    const previous = new Map(sim.cars.map(car => [car, car.at]));
    sim.step(seconds, 0.033);
    const lanesByRoad = new Map();
    for (const car of sim.cars) {
      if (previous.get(car) !== car.at) moved++;
      assert.ok([car.pos.x, car.pos.y, car.side, car.heading.x, car.v].every(Number.isFinite));
      assert.ok(!car.line.oneway || car.forward === (car.line.oneway === 1), "a car drives the wrong way");
      const lanes = lanesByRoad.get(car.line) ?? new Map();
      lanesByRoad.set(car.line, lanes);
      const key = `${car.forward}/${car.lane}`;
      const queue = lanes.get(key) ?? [];
      lanes.set(key, queue);
      queue.push(car);
    }
    for (const lanes of lanesByRoad.values()) for (const cars of lanes.values()) {
      cars.sort((a, b) => a.at - b.at);
      for (let i = 1; i < cars.length; i++) {
        const [a, b] = [cars[i - 1], cars[i]];
        assert.ok((b.at - a.at) * 1000 >= (a.length + b.length) / 2 + 2 - 1e-6, "two cars got too close in the same lane");
      }
    }
  }
  assert.ok(moved > 100, "the network still moves traffic");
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
  const slow = sim.add(roads[0], true, 0.06, looks, { grown: 1 }), fast = sim.add(roads[0], true, 0.012, looks, { grown: 1 });
  slow.jitter = 0.3; slow.v = 5; fast.jitter = 1.2;
  for (let i = 0; i < 600; i++) { sim.step(0.033); assert.ok(slow.at - fast.at >= 0.0066 - 1e-8, "the cars overlap"); }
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
  assert.ok(sim.add(roads[0], true, 0.15, looks).side < 0);
});

test("spawns need room for a truck and adjacent lanes leave room for its full width", () => {
  const { roads: [line] } = tile([road("motorway", [100, 100, 4000, 100], { oneway: 1, lanes: 3 })]);
  const sim = new TrafficSim({ random: () => 0 });
  const truck = { length: 17 };
  const first = sim.add(line, true, 0.15, truck);
  const second = sim.add(line, true, 0.15, truck);
  assert.ok(sim.add(line, true, 0.15, truck));
  assert.equal(sim.add(line, true, 0.15, truck), null);
  assert.equal(sim.add(line, false, 0.2, truck), null);
  assert.ok(Math.abs(first.side - second.side) >= 3);
});

test("a branch yields to the car already crossing the merge and queues at a safe distance", () => {
  const { roads } = tile([
    road("primary", [100, 1200, 1500, 1200, 3800, 1200], { oneway: 1 }),
    road("minor", [1000, 1800, 1500, 1200], { oneway: 1 }),
  ]);
  const [upstream, downstream, branch] = roads;
  const sim = new TrafficSim({ random: () => 0 });
  const truck = { length: 17 };
  const through = sim.add(upstream, true, upstream.length - 0.019, truck, { grown: 1 });
  const merging = sim.add(branch, true, branch.length - 0.022, truck, { grown: 1 });
  through.v = 17; merging.v = 15;
  sim.step(0.45, 0.033);
  assert.ok(through.crossings.length === 1);
  assert.equal(merging.line, branch);
  for (let n = 0; n < 80; n++) {
    sim.step(0.1, 0.033);
    if (through.line === downstream && merging.line === downstream) {
      assert.ok(through.at - merging.at >= 0.019 - 1e-8);
      return;
    }
  }
  assert.fail("the merge never cleared");
});

test("a fast truck cannot cut through a queued truck across a tile seam", () => {
  const west = tile([road("motorway", [3000, 1000, 4160, 1000], { oneway: 1, lanes: 1 })]);
  const east = tile([road("motorway", [-64, 1000, 1000, 1000], { oneway: 1, lanes: 1 })], 1);
  joinTiles(west, east, "e");
  const [before] = west.roads, [after] = east.roads;
  const sim = new TrafficSim({ random: () => 0 });
  const truck = { length: 17 };
  const leader = sim.add(after, true, 0.016, truck, { grown: 1 });
  const follower = sim.add(before, true, before.length - 0.021, truck, { grown: 1 });
  leader.jitter = 0;
  leader.v = 0;
  follower.v = 31;
  sim.step(1.5, 0.025);
  assert.equal(follower.line, before);
  assert.ok((before.length - follower.at + leader.at) * 1000 >= 19 - 1e-6);
});

test("opposing trucks clear a pair of nearby intersections without trapping each other", () => {
  const { roads } = tile([
    road("primary", [100, 1200, 1500, 1200, 1536, 1200, 3800, 1200]),
    road("minor", [1500, 1700, 1500, 1200]),
    road("minor", [1536, 1200, 1536, 600]),
  ]);
  const [west, connector, east] = roads;
  assert.equal(connector.length, 0.018);
  const sim = new TrafficSim({ random: () => 0 });
  const truck = { length: 17 }, grown = { grown: 1 };
  const rightbound = sim.add(west, true, west.length - 0.019, truck, grown);
  const leftbound = sim.add(east, false, 0.019, truck, grown);
  rightbound.next = choices(west, true).find(choice => choice.line === connector);
  leftbound.next = choices(east, false).find(choice => choice.line === connector);
  rightbound.v = leftbound.v = 17;
  sim.step(0.45);
  assert.equal(rightbound.crossings.length + leftbound.crossings.length, 1);
  let crossed = new Set();
  for (let i = 0; i < 300; i++) {
    sim.step(0.05);
    assert.ok(!(rightbound.line === connector && leftbound.line === connector));
    if (rightbound.line === connector) crossed.add(rightbound);
    if (leftbound.line === connector) crossed.add(leftbound);
  }
  assert.equal(crossed.size, 2);
  assert.equal(sim.junctions.size, 0);
});

function roundabout(roundabout, withExit) {
  const loop = [
    [1000, 1000, 1200, 1000], [1200, 1000, 1200, 1200],
    [1200, 1200, 1000, 1200], [1000, 1200, 1000, 1000],
  ].map(pts => road("minor", pts, { oneway: 1, roundabout }));
  if (withExit) loop.push(road("minor", [1000, 1200, 700, 1200], { oneway: 1 }));
  return tile(loop).roads;
}

for (const mapped of [true, false]) {
  test(`two vehicles leave a ${mapped ? "mapped" : "geometric"} roundabout without looping`, () => {
    const [first, , , , exit] = roundabout(mapped, true);
    const sim = new TrafficSim({ random: () => 0 }); // always prefers the next ring segment if it can
    const looks = { length: 4.6 };
    const cars = [sim.add(first, true, 0.065, looks, { grown: 1 }), sim.add(first, true, 0.02, looks, { grown: 1 })];
    const seen = new Set();
    for (let i = 0; i < 1200 && seen.size < cars.length; i++) {
      sim.step(0.1);
      for (const car of cars) {
        assert.equal(car.recent.filter(line => line === first).length, 1);
        if (car.line === exit) seen.add(car);
      }
    }
    assert.equal(seen.size, 2);
  });
}

test("cars are not seeded into an isolated one-way loop without an exit", () => {
  const [first] = roundabout(true, false);
  const sim = new TrafficSim({ random: () => 0 });
  assert.equal(sim.add(first, true, 0.02, { length: 4.6 }), null);
});

// A plain crossroads: a two-way main road east-west and a two-way side road north-south.
function crossroads() {
  const { roads } = tile([road("primary", [100, 2000, 2000, 2000, 3900, 2000]), road("minor", [2000, 100, 2000, 2000, 2000, 3900])]);
  return { roads };
}

test("turning across oncoming traffic is told apart from going straight or turning to the kerb", () => {
  const { roads } = crossroads();
  const west = roads.find((line) => line.cls === "primary" && line.pts[0] === 100);
  const car = { line: west, forward: true };
  const options = choices(west, true);
  const kinds = options.map((next) => {
    const move = movement(car, next);
    return [next.line.cls, next.straight > 0.8 ? "straight" : move.across ? "across" : "kerb"];
  });
  // Eastbound with traffic on the right: straight on along the main road, one turn across, one to the kerb.
  assert.deepEqual(kinds.map(([, kind]) => kind).sort(), ["across", "kerb", "straight"]);
  // Where traffic keeps left, the other turn crosses the oncoming lanes.
  const leftKinds = options.map((next) => (next.straight > 0.8 ? "straight" : movement(car, next, true).across ? "across" : "kerb"));
  assert.notDeepEqual(leftKinds, kinds.map(([, kind]) => kind));
});

test("opposite flows going straight share a junction; a turn across them waits", () => {
  const { roads } = crossroads();
  const west = roads.find((line) => line.cls === "primary" && line.pts[0] === 100);
  const east = roads.find((line) => line.cls === "primary" && line.pts[0] === 2000);
  const straightOn = (line, forward) => choices(line, forward).find((next) => next.straight > 0.8);
  const across = choices(west, true).find((next) => next.straight < 0.8 && movement({ line: west, forward: true }, next).across);
  const eastbound = movement({ line: west, forward: true }, straightOn(west, true));
  const westbound = movement({ line: east, forward: false }, straightOn(east, false));
  const turning = movement({ line: west, forward: true }, across);
  assert.ok(compatible(eastbound, westbound));
  assert.ok(compatible(eastbound, turning), "a queue from one approach follows its leader through");
  assert.ok(!compatible(westbound, turning));

  const sim = new TrafficSim({ random: () => 0 });
  const car = { length: 4.6 }, grown = { grown: 1 };
  const a = sim.add(west, true, west.length - 0.010, car, grown);
  const b = sim.add(east, false, 0.010, car, grown);
  a.next = straightOn(west, true);
  b.next = straightOn(east, false);
  a.v = b.v = 10;
  sim.step(0.4);
  assert.equal(a.crossings.length + b.crossings.length, 2, "both straight movements are in the junction at once");
});

test("a side road that has waited gets its turn while the main road keeps coming", () => {
  const { roads } = crossroads();
  const west = roads.find((line) => line.cls === "primary" && line.pts[0] === 100);
  const north = roads.find((line) => line.cls === "minor" && line.pts[1] === 100);
  const straightOn = (line) => choices(line, true).find((next) => next.straight > 0.8);
  const main = movement({ line: west, forward: true }, straightOn(west));
  const side = movement({ line: north, forward: true }, straightOn(north));
  const sim = new TrafficSim({ random: () => 0 });
  const area = sim.areaOf(west.end);
  const leader = {};
  sim.hold(area, leader, main);
  // Main-road cars keep joining their leader while the side road has only just arrived...
  sim.wait(area, side, true);
  assert.ok(sim.mayEnter(area, main));
  assert.ok(!sim.mayEnter(area, side));
  // ...but once it has waited past its turn, the main road stops joining and the side road goes next.
  for (let i = 0; i < 70; i++) { sim.time += 0.1; sim.wait(area, side, true); }
  assert.ok(!sim.mayEnter(area, main));
  sim.release(leader, area);
  assert.equal(sim.junctions.size, 0);
  assert.ok(sim.mayEnter(area, side));
  assert.ok(!sim.mayEnter(area, main));
  // A wait nobody renews (that car turned away or left) stops counting after a second.
  sim.time += 1.5;
  assert.ok(sim.mayEnter(area, main));
});

test("a vehicle that cannot move for a long time leaves the road", () => {
  const { roads } = tile([road("primary", [100, 1200, 3800, 1200], { oneway: 1 })]);
  const [line] = roads;
  const sim = new TrafficSim({ random: () => 0 });
  const car = sim.add(line, true, 0.5, { length: 4.6 }, { grown: 1 });
  line.closed = false;
  car.jitter = 0; // a car that will not drive
  car.v = 0;
  for (let i = 0; i < 95; i++) sim.step(1);
  assert.ok(car.leaving || !sim.cars.includes(car));
});

test("a road tile learns its offset to the drawn ground and ignores samples from coarse terrain", () => {
  const tile = {};
  let drop;
  for (const sample of [34, 33.8, 42000, 34.2, -5000, 34.1, 33.9]) drop = learnDrop(tile, sample);
  assert.ok(Math.abs(drop - 34) < 0.5, drop);
  for (let i = 0; i < 40; i++) drop = learnDrop(tile, 6);
  assert.equal(tile.drops.length, 31);
  assert.equal(drop, 6);
});
