// The line of an orbit runs through the satellite, for as long as its samples last.
import { test } from "node:test";
import assert from "node:assert/strict";
import { orbitPath } from "../../app/views/static/earth/orbit-path.js";

const MU = 3.986004418e14, EARTH_RATE = 7.2921159e-5, A = 6378137, E2 = 0.0066943799901413165;

// A Kepler orbit in space, then the same thing over the turning Earth.
function orbit(a, e, inclination) {
  const n = Math.sqrt(MU / a ** 3);
  const inertial = (t) => {
    let E = n * t;
    for (let i = 0; i < 60; i++) E -= (E - e * Math.sin(E) - n * t) / (1 - e * Math.cos(E));
    const x = a * (Math.cos(E) - e), y = a * Math.sqrt(1 - e * e) * Math.sin(E);
    return [x, y * Math.cos(inclination), y * Math.sin(inclination)];
  };
  return { period: (2 * Math.PI) / n, inertial };
}
function toGeodetic([x, y, z]) {
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - E2)), h = 0;
  for (let i = 0; i < 30; i++) {
    const N = A / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
    h = Math.abs(Math.cos(lat)) > 0.1 ? p / Math.cos(lat) - N : z / Math.sin(lat) - N * (1 - E2);
    lat = Math.atan2(z, p * (1 - (E2 * N) / (N + h)));
  }
  return [Math.atan2(y, x) * 180 / Math.PI, lat * 180 / Math.PI, h];
}
const spun = ([x, y, z], t) => {
  const c = Math.cos(-EARTH_RATE * t), s = Math.sin(-EARTH_RATE * t);
  return { x: x * c - y * s, y: x * s + y * c, z };
};
const EPOCH = 1.8e12;
function ringOf({ period, inertial }) {
  const ring = Array.from({ length: 361 }, (_, i) => {
    const [lon, lat, h] = toGeodetic(inertial(period * (i / 360 - 0.5)));
    return [+lon.toFixed(6), +lat.toFixed(6), +h.toFixed(1)];
  });
  return orbitPath(ring, EPOCH, period);
}
const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const spot = () => ({ x: 0, y: 0, z: 0 });
// How far a point is from the line drawn as straight pieces.
function fromLine(p, line) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], d = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
    const size = d.x ** 2 + d.y ** 2 + d.z ** 2 || 1;
    const f = Math.max(0, Math.min(1, ((p.x - a.x) * d.x + (p.y - a.y) * d.y + (p.z - a.z) * d.z) / size));
    best = Math.min(best, apart(p, { x: a.x + d.x * f, y: a.y + d.y * f, z: a.z + d.z * f }));
  }
  return best;
}

test("the satellite stands on its line, where it really is, over the whole of the samples", () => {
  const low = orbit(6.796e6, 0.0003, 0.9), path = ringOf(low);
  for (const share of [-0.49, -0.2, 0, 0.013, 0.3, 0.45, 0.49]) {
    const t = share * low.period, here = path.at(EPOCH + t * 1000, spot());
    assert.ok(apart(here, spun(low.inertial(t), t)) < 1, `${apart(here, spun(low.inertial(t), t))} m from its place at ${share}`);
    const line = path.line(EPOCH + t * 1000);
    assert.ok(fromLine(here, line) < 1e-3, `${fromLine(here, line)} m from its line at ${share}`);
    // The line leaves the satellite the way it flies: two kilometres on it is still on the path (as the Earth stands now).
    assert.ok(fromLine(spun(low.inertial(t + 0.25), t), line) < 1);
  }
});

test("the line keeps its number of points, so that it is moved and not built again, and closes", () => {
  const low = orbit(6.796e6, 0.0003, 0.9), path = ringOf(low), points = path.line(EPOCH);
  const count = points.length, first = points[0];
  assert.equal(path.line(EPOCH + 1234567, points).length, count);
  assert.equal(points[0], first);
  assert.ok(apart(points[0], points.at(-1)) < 1e-3);
});

test("a long, narrow orbit is followed through its fast low part too", () => {
  const molniya = orbit(2.656e7, 0.7, 1.1), path = ringOf(molniya);
  for (const share of [-0.3, -0.01, 0, 0.004, 0.02, 0.4]) {
    const t = share * molniya.period, here = path.at(EPOCH + t * 1000, spot());
    assert.ok(apart(here, spun(molniya.inertial(t), t)) < 3000, `${apart(here, spun(molniya.inertial(t), t))} m at ${share}`);
    assert.ok(fromLine(here, path.line(EPOCH + t * 1000)) < 1e-3);
  }
});

test("there is no place outside the samples, and no path without times", () => {
  const low = orbit(6.796e6, 0.0003, 0.9), path = ringOf(low);
  assert.equal(path.at(EPOCH + low.period * 510, spot()), null);
  assert.ok(Math.abs(path.phase(EPOCH + low.period * 350) - 0.35) < 1e-9);
  assert.equal(orbitPath([[0, 0, 1], [1, 0, 1], [2, 0, 1]], EPOCH, 5400), null);
  assert.equal(orbitPath(Array(361).fill([0, 0, 1]), EPOCH, NaN), null);
});

test("the arrowheads lie on the line and point the way the satellite flies", () => {
  const low = orbit(6.796e6, 0.0003, 0.9), path = ringOf(low), point = spot(), forward = spot();
  path.mark(0.5, EPOCH, point, forward);
  const a = path.at(EPOCH, spot()), b = path.at(EPOCH + 1000, spot()), step = apart(a, b);
  assert.ok(fromLine(point, path.line(EPOCH)) < 300);
  assert.ok((forward.x * (b.x - a.x) + forward.y * (b.y - a.y) + forward.z * (b.z - a.z)) / step > 0.99);
});
