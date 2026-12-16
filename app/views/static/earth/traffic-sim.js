// How the simulated cars drive, with no drawing and no downloads (traffic.js does both).
//
// A car drives along a road, picks the next one shortly before the junction, and keeps its distance from
// the car ahead. It never waits for anything but that car, and the car ahead always moves, so nothing can
// lock up. Trips end at a real dead end or where the loaded roads end; a car that comes or goes there grows
// or shrinks for a moment, so it does not pop.

export const FREE_FLOW = { motorway: 110, trunk: 90, primary: 70, secondary: 55, tertiary: 45, minor: 30, service: 15, busway: 35 };
export const PER_KM = { motorway: 40, trunk: 30, primary: 24, secondary: 16, tertiary: 12, minor: 5, service: 2, busway: 3 };
const SENSITIVITY = { motorway: 0.75, trunk: 0.7, primary: 0.6, secondary: 0.5, tertiary: 0.4, minor: 0.25, service: 0.1, busway: 0.3 };
const LANES = { motorway: 3, trunk: 2, primary: 2 }; // each way
const LANE = 1.7; // m: about half a real lane, because the map draws its roads that narrow
const CRAWL = 8; // km/h: the slowest jam. Nothing ever stands still in the road.
const SPEED_UP = 2.5, SLOW_DOWN = 6; // m/s²
const TURNING = 22; // km/h round a corner
const LOOK = 0.04; // km before a junction at which the next road is chosen
const GROW = 0.5; // seconds on screen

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
  }

  /** Put a car on a road, `at` km along it. `looks` is carried for the drawing ({kind, colour, length in m}). */
  add(line, forward, at, looks, { grown = 0 } = {}) {
    const lanes = LANES[line.cls] ?? 1;
    const car = { line, forward, at, seg: 0, next: undefined, jitter: 0.85 + this.random() * 0.3, pick: this.random(), lane: 0,
      size: grown, leaving: false, heading: null, side: 0, pos: { x: 0, y: 0, z: 0 }, ...looks };
    car.lane = Math.min(lanes - 1, Math.floor(car.pick * lanes));
    car.v = roadSpeed(line, this.load) * car.jitter / 3.6;
    car.side = this.sideOf(car);
    this.place(car, 0);
    this.cars.push(car);
    return car;
  }

  /** Metres right of the road's line: the middle of the car's lane on its own side of the road. */
  sideOf(car) {
    const lanes = LANES[car.line.cls] ?? 1;
    if (car.line.oneway) return (car.lane - (lanes - 1) / 2) * LANE;
    return (car.lane + 0.5) * LANE * (this.left ? -1 : 1);
  }

  choose(car) {
    const found = choices(car.line, car.forward);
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

  /** Move every car on by `seconds` of simulated time, `real` seconds on screen. */
  step(seconds, real = seconds) {
    // Who is ahead of whom: the cars of each road and direction, the furthest along first.
    const groups = new Map();
    for (const car of this.cars) {
      car.along = car.forward ? car.at : car.line.length - car.at;
      let both = groups.get(car.line);
      if (!both) groups.set(car.line, (both = [[], []]));
      both[car.forward ? 0 : 1].push(car);
    }
    for (const both of groups.values()) for (const list of both) {
      if (list.length > 1) list.sort((a, b) => b.along - a.along);
      const ahead = [];
      for (const car of list) { car.leader = ahead[car.lane] ?? null; ahead[car.lane] = car; }
    }

    let kept = 0;
    for (const car of this.cars) {
      const toEnd = car.line.length - car.along;
      if (toEnd < LOOK && !car.next) car.next = this.choose(car);
      let limit = roadSpeed(car.line, this.load) * car.jitter / 3.6;
      if (car.next && toEnd < 0.02 && car.next.straight < 0.6) limit = Math.min(limit, TURNING / 3.6);
      let { leader } = car, gap = leader ? (leader.along - car.along) * 1000 : Infinity;
      if (!leader && car.next) {
        const list = groups.get(car.next.line)?.[car.next.atStart ? 0 : 1];
        leader = list?.findLast((other) => other !== car && other.lane === car.lane) ?? null;
        if (leader) gap = (toEnd + leader.along) * 1000;
      }
      if (leader) {
        const free = gap - (car.length + leader.length) / 2 - 2;
        if (free < car.v * 1.5) limit = Math.min(limit, free > 0 ? leader.v + free / 3 : leader.v * 0.6);
      }
      limit = Math.max(CRAWL / 3.6, limit);
      car.v += Math.max(-SLOW_DOWN * seconds, Math.min(SPEED_UP * seconds, limit - car.v));
      car.leader = null;

      let left = car.v * seconds / 1000;
      const moved = left * 1000;
      for (let hops = 0; left > 0 && !car.leaving; hops++) {
        const room = car.forward ? car.line.length - car.at : car.at;
        if (left < room) { car.at += car.forward ? left : -left; break; }
        left -= room;
        car.at = car.forward ? car.line.length : 0;
        const next = car.next ?? this.choose(car);
        car.next = undefined;
        if (!next || hops > 30) {
          // A two-way road that ends at a gap in the map: turn round. Otherwise the trip ends here.
          if (!next && !car.line.oneway && !car.line.closed && !isDeadEnd(car.line, !car.forward) && !endsAt(car).seam) { car.forward = !car.forward; continue; }
          car.leaving = true;
          break;
        }
        car.line = next.line;
        car.forward = next.atStart;
        car.at = next.atStart ? 0 : next.line.length;
        car.seg = next.atStart ? 0 : next.line.cum.length - 2;
        car.lane = Math.min((LANES[car.line.cls] ?? 1) - 1, Math.floor(car.pick * (LANES[car.line.cls] ?? 1)));
      }
      this.place(car, moved);
      car.size = car.leaving ? car.size - real / GROW : Math.min(1, car.size + real / GROW);
      if (car.size > 0) this.cars[kept++] = car;
    }
    this.cars.length = kept;
  }
}
