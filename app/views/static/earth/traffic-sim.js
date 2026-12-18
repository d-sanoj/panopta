// How the simulated cars drive, with no drawing and no downloads (traffic.js does both).
//
// Cars follow their lane, brake to keep a clear gap, and yield at shared junctions. Movements that do not
// cross share a junction (a queue following its leader through, or opposite approaches going straight on
// or turning to their own kerb), a side road that has waited gets its turn, and a vehicle that cannot move
// for a long time leaves the road, as dedicated traffic simulators do, so one knot never freezes a city.
export const FREE_FLOW = { motorway: 110, trunk: 90, primary: 70, secondary: 55, tertiary: 45, minor: 30, service: 15, busway: 35 };
export const PER_KM = { motorway: 40, trunk: 30, primary: 24, secondary: 16, tertiary: 12, minor: 5, service: 2, busway: 3 };
const SENSITIVITY = { motorway: 0.75, trunk: 0.7, primary: 0.6, secondary: 0.5, tertiary: 0.4, minor: 0.25, service: 0.1, busway: 0.3 };
const LANE = 3.2; // metres between lane centres
const BUMPER_GAP = 0.002; // km between stopped vehicles
const SHORT_CONNECTOR = 0.030; // km: a truck needs space for both junction approaches
const JUNCTION_PAD = 0.005; // km clear around crossings
const CRAWL = 8; // km/h to leave a closed road
const SPEED_UP = 2.5, SLOW_DOWN = 6; // m/s²
const TURNING = 22; // km/h round a corner
const ROUTE_HISTORY = 32; // recent road segments per trip
const ROUTE_LOOKAHEAD = 8;
const LOOK = 0.04; // km before a junction at which the next road is chosen
const GROW = 0.5; // seconds on screen
const FAIR = 6; // simulated seconds an approach waits before the junction stops admitting other flows
const GIVE_UP = 90; // simulated seconds without moving before a vehicle leaves the road

/** km/h on a road now. A closed road is left at a crawl: no car enters it. */
export function roadSpeed(line, load) {
  const free = FREE_FLOW[line.cls];
  if (line.closed) return CRAWL;
  if (line.level !== null && line.level !== undefined) return Math.max(CRAWL, free * line.level);
  return free * (1 - 0.7 * SENSITIVITY[line.cls] * load ** 2);
}

// Roughly, the countries that drive on the left: [west, south, east, north].
const LEFT = [[-11, 49.8, 1.9, 61], [128.5, 30, 146, 46], [122.9, 24, 131.5, 30], [112, -48, 180, -10], [60.9, 5.5, 89, 30], [89, 20.6, 92.7, 26.6],
  [61, 24, 75, 36.5], [95, -11, 141, 5.5], [97.5, 5.5, 105.5, 20.4], [99.6, 1, 119.3, 7.4], [113.8, 22.1, 114.5, 22.56], [11.7, -35, 41, -8], [29.5, -12, 41.9, 4.2],
  [32.3, 34.5, 34.6, 35.7], [-78.4, 17.7, -76.2, 18.6], [-61.9, 10, -57, 13.4], [14.1, 35.7, 14.6, 36.1], [166, -23, 180, -12]];
export const drivesOnLeft = (lon, lat) => LEFT.some(([w, s, e, n]) => lon >= w && lon <= e && lat >= s && lat <= n);

const progress = car => car.forward ? car.at : car.line.length - car.at;
const clearance = (car, other) => (car.length + other.length) / 2000 + BUMPER_GAP;
const lanesFor = (line, forward) => {
  const mapped = Math.floor(line.lanes || 0);
  if (!mapped) return line.cls === "motorway" && line.oneway ? 2 : 1;
  return Math.min(5, Math.max(1, line.oneway ? mapped : forward ? Math.ceil(mapped / 2) : Math.floor(mapped / 2)));
};
const laneFor = (car, line, forward) => Math.min(car.lane, lanesFor(line, forward) - 1);
const isJunction = node => node.ends.length + (node.twin?.ends.length ?? 0) > 2;
const endsAt = (car) => (car.forward ? car.line.end : car.line.start);
const canEnter = ({ line, atStart }) => !line.closed && (atStart ? line.oneway !== -1 : line.oneway !== 1);

// Unit direction into a road from one of its ends.
function into(line, atStart) {
  const key = atStart ? "intoStart" : "intoEnd";
  if (line[key]) return line[key];
  const { pos } = line, a = atStart ? 0 : pos.length - 3, b = atStart ? 3 : pos.length - 6;
  const d = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]], size = Math.hypot(...d) || 1;
  return (line[key] = d.map((v) => v / size));
}

/** Where a driver may go at a junction: [{line, atStart, weight, straight}]. Never back the way they came. */
export function choices(line, forward) {
  const junction = forward ? line.end : line.start;
  const came = into(line, !forward);
  const found = [];
  for (const from of [junction, junction.twin]) for (const end of from?.ends ?? []) {
    if ((end.line === line && end.atStart === !forward) || !canEnter(end)) continue;
    const go = into(end.line, end.atStart);
    const straight = -(came[0] * go[0] + came[1] * go[1] + came[2] * go[2]);
    // Most drivers carry on along the road they are on, and busy roads draw more of the rest.
    const weight = PER_KM[end.line.cls] * (straight > 0.8 ? 4 : straight > -0.6 ? 1 : 0.02) * (end.line.cls === line.cls ? 2 : 1);
    found.push({ ...end, weight, straight });
  }
  return found;
}

/** How a car crosses the junction at the end of its road into `next`: where from, where to, its direction
 *  of travel and whether it turns across the oncoming lanes. */
export function movement(car, next, left = false) {
  const came = into(car.line, !car.forward), go = into(next.line, next.atStart);
  const travel = [-came[0], -came[1], -came[2]];
  // Up at the junction: the Earth-fixed position, or +z on the flat test plane.
  const { pos } = car.line, i = car.forward ? pos.length - 3 : 0;
  const size = Math.hypot(pos[i], pos[i + 1], pos[i + 2]);
  const up = size > 6e6 ? [pos[i] / size, pos[i + 1] / size, pos[i + 2] / size] : [0, 0, 1];
  const turn = (travel[1] * go[2] - travel[2] * go[1]) * up[0] + (travel[2] * go[0] - travel[0] * go[2]) * up[1] + (travel[0] * go[1] - travel[1] * go[0]) * up[2];
  const straight = next.straight ?? (travel[0] * go[0] + travel[1] * go[1] + travel[2] * go[2]);
  // Turning left crosses the oncoming lanes where traffic keeps right, and turning right where it keeps left.
  const across = straight < 0.8 && (left ? turn < 0 : turn > 0);
  return { fromLine: car.line, fromForward: car.forward, to: next.line, travel, across };
}

/** Whether two movements can be in one junction at once without their paths crossing. */
export function compatible(a, b) {
  if (a.fromLine === b.fromLine && a.fromForward === b.fromForward) return true;
  if (a.to === b.to) return false;
  const opposite = a.travel[0] * b.travel[0] + a.travel[1] * b.travel[1] + a.travel[2] * b.travel[2] < -0.7;
  return opposite && !a.across && !b.across;
}

function soleExit(line, forward) {
  const node = forward ? line.end : line.start;
  let next = null;
  for (const part of [node, node.twin]) for (const end of part?.ends ?? []) {
    if ((end.line === line && end.atStart === !forward) || !canEnter(end)) continue;
    if (next) return null;
    next = end;
  }
  return next;
}

// Catch a return through tile seams and short connectors before choosing it.
function goesBack(next, recent) {
  for (let i = 0; i < ROUTE_LOOKAHEAD; i++) {
    if (recent.includes(next.line)) return true;
    next = soleExit(next.line, next.atStart);
    if (!next) return false;
  }
  return false;
}

// A vehicle already in a loop can reach an exit by retracing only as far as
// the first untouched branch. This search runs only when every immediate choice returns.
function pathOut(options, recent) {
  const pending = options.map(next => ({ next, first: next }));
  const seen = new Map();
  for (let i = 0; i < pending.length && i < 48; i++) {
    const { next, first } = pending[i];
    const direction = next.atStart ? 1 : 2;
    const prior = seen.get(next.line) ?? 0;
    if (prior & direction) continue;
    seen.set(next.line, prior | direction);
    if (!goesBack(next, recent)) return first;
    for (const choice of choices(next.line, next.atStart)) pending.push({ next: choice, first });
  }
  return null;
}

// An isolated one-way loop with no fork has nowhere to send a vehicle.
function isolatedLoop(line, forward) {
  const initial = line;
  for (let i = 0; i < ROUTE_LOOKAHEAD; i++) {
    const next = soleExit(line, forward);
    if (!next) return false;
    ({ line, atStart: forward } = next);
    if (line === initial) return true;
  }
  return false;
}

/** A single local road meets this junction: a real end, where trips begin and finish. */
export const isDeadEnd = (line, atStart) => {
  const junction = atStart ? line.start : line.end;
  return (line.cls === "minor" || line.cls === "service") && !junction.seam && junction.ends.length === 1;
};

/** The road goes on, but outside the roads loaded so far. */
export const isEdge = (line, atStart) => {
  const junction = atStart ? line.start : line.end;
  return junction.seam && !junction.twin;
};

export class TrafficSim {
  constructor({ random = Math.random } = {}) {
    this.random = random;
    this.cars = [];
    this.load = 0.5;
    this.left = false;
    this.occupancy = new Map();
    this.junctions = new Map();
    this.junctionAreas = new Map();
    this.isolated = new WeakMap();
    this.time = 0;
    this.waits = new Map(); // area → Map(approach line → {forward, since})
  }

  lane(line, forward, index) {
    let directions = this.occupancy.get(line);
    if (!directions) this.occupancy.set(line, (directions = [[], []]));
    const lanes = directions[forward ? 0 : 1];
    return (lanes[index] ??= new Set());
  }

  // Camera changes keep a subset of the cars. Reindex that subset before seeding any more.
  retain(keep) {
    this.cars = this.cars.filter(keep);
    this.occupancy.clear();
    this.junctions.clear();
    this.junctionAreas.clear();
    this.waits.clear();
    this.isolated = new WeakMap();
    for (const car of this.cars) {
      if (!car.leaving) car.next = undefined;
      this.lane(car.line, car.forward, car.lane).add(car);
      for (const crossing of car.crossings) {
        crossing.area = this.areaOf(crossing.node);
        this.hold(crossing.area, car, crossing.move);
      }
    }
  }

  /** Put a car on a road only if its full size fits. */
  add(line, forward, at, looks, { grown = 0 } = {}) {
    if (line.closed || !canEnter({ line, atStart: forward })) return null;
    if (line.length < SHORT_CONNECTOR && isJunction(line.start) && isJunction(line.end)) return null;
    if (line.oneway) {
      if (!this.isolated.has(line)) this.isolated.set(line, isolatedLoop(line, forward));
      if (this.isolated.get(line)) return null;
    }
    const lanes = lanesFor(line, forward);
    const first = Math.floor(this.random() * lanes);
    const car = { line, forward, at, seg: 0, next: undefined, jitter: 0.85 + this.random() * 0.3,
      lane: first, size: grown, leaving: false, heading: null, side: 0, crossings: [], waiting: 0, recent: [line], routeBlocked: false, pos: { x: 0, y: 0, z: 0 }, ...looks };
    const half = car.length / 2000 + BUMPER_GAP;
    if (at < half + (isJunction(line.start) ? JUNCTION_PAD : 0) ||
      line.length - at < half + (isJunction(line.end) ? JUNCTION_PAD : 0)) return null;
    for (let i = 0; i < lanes; i++) {
      car.lane = (first + i) % lanes;
      const lane = this.lane(line, forward, car.lane);
      let fits = true;
      for (const other of lane) if (Math.abs(other.at - at) < clearance(car, other)) { fits = false; break; }
      if (!fits) continue;
      car.v = roadSpeed(line, this.load) * car.jitter / 3.6;
      car.side = this.sideOf(car);
      this.place(car, 0);
      lane.add(car);
      this.cars.push(car);
      return car;
    }
    return null;
  }

  /** Metres to the right of the direction of travel. */
  sideOf(car) {
    const lanes = lanesFor(car.line, car.forward);
    if (car.line.oneway) return (car.lane - (lanes - 1) / 2) * LANE;
    return (car.lane + 0.5) * LANE * (this.left ? -1 : 1);
  }

  choose(car) {
    const options = choices(car.line, car.forward);
    const unvisited = options.filter(next => !goesBack(next, car.recent));
    const exits = car.line.roundabout ? unvisited.filter(next => !next.line.roundabout) : [];
    const found = exits.length ? exits : unvisited;
    if (!found.length) {
      const next = pathOut(options, car.recent);
      car.routeBlocked = options.length > 0 && !next;
      return next;
    }
    car.routeBlocked = false;
    let left = this.random() * found.reduce((sum, { weight }) => sum + weight, 0);
    return found.find(({ weight }) => (left -= weight) <= 0) ?? found.at(-1) ?? null;
  }

  // Position and heading from the distance along the road. The heading follows the road over a few metres,
  // so a car steers through a bend instead of snapping round.
  place(car, movedM) {
    const { cum, pos } = car.line;
    let i = Math.min(car.seg, cum.length - 2);
    while (i > 0 && cum[i] > car.at) i--;
    while (i < cum.length - 2 && cum[i + 1] < car.at) i++;
    car.seg = i;
    const span = cum[i + 1] - cum[i], t = span ? Math.min(1, Math.max(0, (car.at - cum[i]) / span)) : 0;
    const a = 3 * i, b = a + 3, sign = car.forward ? 1 : -1;
    const dx = pos[b] - pos[a], dy = pos[b + 1] - pos[a + 1], dz = pos[b + 2] - pos[a + 2];
    car.pos.x = pos[a] + dx * t; car.pos.y = pos[a + 1] + dy * t; car.pos.z = pos[a + 2] + dz * t;
    const size = (Math.hypot(dx, dy, dz) || 1) * sign;
    const turn = car.heading ? 1 - Math.exp(-movedM / 5) : 1;
    const h = (car.heading ??= { x: 0, y: 0, z: 0 });
    h.x += (dx / size - h.x) * turn; h.y += (dy / size - h.y) * turn; h.z += (dz / size - h.z) * turn;
    car.side += (this.sideOf(car) - car.side) * (1 - Math.exp(-movedM / 15));
  }

  // Distance the centre can travel before it intrudes on the car ahead.
  clearAhead(car, line, forward, lane, from = 0) {
    let available = Infinity;
    for (const other of this.lane(line, forward, lane)) {
      if (other === car) continue;
      const ahead = progress(other) - from;
      if (ahead >= 0) available = Math.min(available, ahead - clearance(car, other));
    }
    return available;
  }

  // Closely spaced intersections share right of way. A truck can span a
  // connector, so cars cannot claim its two ends independently.
  areaOf(node) {
    const cached = this.junctionAreas.get(node);
    if (cached) return cached;
    const pending = [node];
    this.junctionAreas.set(node, node);
    for (let i = 0; i < pending.length; i++) {
      const at = pending[i];
      const add = (neighbour) => {
        if (!neighbour || this.junctionAreas.has(neighbour)) return;
        this.junctionAreas.set(neighbour, node);
        pending.push(neighbour);
      };
      add(at.twin);
      for (const { line, atStart } of at.ends) {
        if (line.length < SHORT_CONNECTOR) add(atStart ? line.end : line.start);
      }
    }
    return node;
  }

  hold(area, car, move) {
    let holders = this.junctions.get(area);
    if (!holders) this.junctions.set(area, (holders = new Map()));
    holders.set(car, move);
  }

  release(car, area) {
    const holders = this.junctions.get(area);
    if (!holders?.delete(car)) return;
    if (!holders.size) this.junctions.delete(area);
  }

  // A car may enter when everyone in the junction moves compatibly with it, unless another approach has
  // waited past FAIR: then flows stop joining until that approach has had its turn. The two carriageways
  // of a divided road (one area, joined by short connectors) share like any junction; two vehicles never
  // enter the same connector from different approaches (compatible() refuses a shared exit).
  mayEnter(area, move) {
    const holders = this.junctions.get(area);
    const waits = this.waits.get(area);
    let longest = null;
    // A wait not renewed in the last second belongs to a car that turned away or left: it no longer counts.
    for (const [line, sides] of waits ?? []) for (const [forward, { since, seen }] of sides) {
      if ((line === move.fromLine && forward === move.fromForward) || this.time - seen > 1) continue;
      if (this.time - since >= FAIR && (longest === null || since < longest)) longest = since;
    }
    const mine = waits?.get(move.fromLine)?.get(move.fromForward)?.since;
    if (longest !== null && (holders?.size || mine === undefined || longest < mine)) return false;
    if (!holders?.size) return true;
    for (const other of holders.values()) if (!other || !compatible(move, other)) return false;
    return true;
  }

  wait(area, move, waiting) {
    let waits = this.waits.get(area);
    if (!waits) this.waits.set(area, (waits = new Map()));
    let sides = waits.get(move.fromLine);
    if (!sides) waits.set(move.fromLine, (sides = new Map()));
    if (waiting) {
      const record = sides.get(move.fromForward);
      if (record && this.time - record.seen <= 1) record.seen = this.time;
      else sides.set(move.fromForward, { since: this.time, seen: this.time });
      return;
    }
    sides.delete(move.fromForward);
    if (!sides.size) waits.delete(move.fromLine);
    if (!waits.size) this.waits.delete(area);
  }

  advance(car, distance) {
    let moved = 0;
    for (let hops = 0; distance > 1e-9 && hops < 30; hops++) {
      const along = progress(car), remaining = car.line.length - along;
      if (remaining < LOOK + distance && car.next === undefined) car.next = this.choose(car);
      if (car.next && !canEnter(car.next)) car.next = this.choose(car);
      const next = car.next;
      const node = endsAt(car);
      const area = next && (isJunction(node) || next.straight < 0.8 || car.crossings.length) ? this.areaOf(node) : null;
      const crossing = area ? car.crossings.find(item => item.area === area) : null;
      const junction = Boolean(area && (crossing || isJunction(node) || next.straight < 0.8));
      const inside = Boolean(area && this.junctions.get(area)?.has(car));
      const nextLane = next ? laneFor(car, next.line, next.atStart) : 0;
      const exitRoom = next ? this.clearAhead(car, next.line, next.atStart, nextLane) : Infinity;
      // Stop short of the junction if a crossing movement is in it, or if there is no room to clear the turn.
      const approach = car.length / 2000 + JUNCTION_PAD;
      const move = junction && !inside ? movement(car, next, this.left) : null;
      const yields = Boolean(move && !this.mayEnter(area, move));
      const blocked = junction && !inside && (yields || exitRoom < approach);
      if (move && remaining - Math.min(distance, remaining) < approach) this.wait(area, move, blocked);
      const headway = this.clearAhead(car, car.line, car.forward, car.lane, along);
      const limit = Math.max(0, Math.min(headway, remaining + exitRoom,
        blocked || car.routeBlocked ? remaining - approach : Infinity));
      const travel = Math.min(distance, remaining, limit);
      if (junction && !blocked && travel > 0 && remaining - travel < approach) {
        const connector = next.line.length < SHORT_CONNECTOR;
        if (crossing) {
          crossing.node = node;
          crossing.remaining = connector ? Infinity : remaining + approach;
        } else {
          const entering = move ?? movement(car, next, this.left);
          this.hold(area, car, entering);
          this.wait(area, entering, false);
          car.crossings.push({ node, area, move: entering, remaining: connector ? Infinity : remaining + approach });
        }
      }
      car.at += car.forward ? travel : -travel;
      moved += travel;
      distance -= travel;
      for (let i = car.crossings.length - 1; i >= 0; i--) {
        const crossing = car.crossings[i];
        crossing.remaining -= travel;
        if (crossing.remaining > 0) continue;
        this.release(car, crossing.area);
        car.crossings.splice(i, 1);
      }
      if (travel < remaining || limit <= travel) break;
      if (!next) {
        car.leaving = true;
        break;
      }
      this.lane(car.line, car.forward, car.lane).delete(car);
      car.line = next.line;
      car.forward = next.atStart;
      car.at = car.forward ? 0 : car.line.length;
      car.seg = car.forward ? 0 : car.line.cum.length - 2;
      car.lane = nextLane;
      car.next = undefined;
      car.recent.push(car.line);
      if (car.recent.length > ROUTE_HISTORY) car.recent.shift();
      this.lane(car.line, car.forward, car.lane).add(car);
    }
    return moved;
  }

  /** Move every car on by simulated seconds and advance fades by screen seconds. */
  step(seconds, real = seconds) {
    if (seconds <= 0) return;
    this.time += seconds;
    let kept = 0;
    for (const car of this.cars) {
      if (!car.leaving) {
        const along = progress(car), remaining = car.line.length - along;
        if (remaining < LOOK && car.next === undefined) car.next = this.choose(car);
        let limit = roadSpeed(car.line, this.load) * car.jitter / 3.6;
        if (car.next && remaining < 0.02 && car.next.straight < 0.6) limit = Math.min(limit, TURNING / 3.6);
        const free = Math.max(0, this.clearAhead(car, car.line, car.forward, car.lane, along) * 1000);
        limit = Math.min(limit, free / 1.5);
        car.v += Math.max(-SLOW_DOWN * seconds, Math.min(SPEED_UP * seconds, limit - car.v));
        const moved = this.advance(car, car.v * seconds / 1000) * 1000;
        car.v = Math.min(car.v, moved / seconds);
        car.waiting = moved > 0.05 ? 0 : car.waiting + seconds;
        if (car.waiting >= 8 && remaining < LOOK) {
          car.waiting = 0;
          if (car.routeBlocked) car.next = this.choose(car);
          const alternatives = choices(car.line, car.forward).filter(next => next.line !== car.next?.line &&
            !goesBack(next, car.recent) &&
            this.clearAhead(car, next.line, next.atStart, laneFor(car, next.line, next.atStart)) >= car.length / 2000 + JUNCTION_PAD);
          if (alternatives.length) car.next = alternatives.reduce((best, next) => next.weight > best.weight ? next : best);
        }
        car.stuck = moved > 0.5 ? 0 : (car.stuck ?? 0) + seconds;
        if (car.stuck >= GIVE_UP) {
          car.leaving = true;
          for (const crossing of car.crossings) this.release(car, crossing.area);
          car.crossings.length = 0;
        }
        this.place(car, moved);
      }
      car.size = car.leaving ? car.size - real / GROW : Math.min(1, car.size + real / GROW);
      if (car.size > 0) this.cars[kept++] = car;
      else {
        this.lane(car.line, car.forward, car.lane).delete(car);
        for (const crossing of car.crossings) this.release(car, crossing.area);
      }
    }
    this.cars.length = kept;
  }
}
