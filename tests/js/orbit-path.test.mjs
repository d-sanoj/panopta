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
  return { period: (2 * Math.PI) / n, inertial, radius: a };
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

// What the camera sees of a line: the sharpest turn between two pieces on its way over the screen, in degrees.
const looked = (p, eye) => { const v = [p.x - eye.x, p.y - eye.y, p.z - eye.z], size = Math.hypot(...v); return v.map((n) => n / size); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function sharpest(line, eye) {
  let worst = 0;
  const seen = line.map((p) => looked(p, eye)).filter((v, i, all) => !i || dot(v, all[i - 1]) < Math.cos(1e-4));
  for (let i = 2; i < seen.length; i++) {
    const [a, b, c] = seen.slice(i - 2, i + 1), way = (from, to) => { const along = dot(to, b) - dot(from, b), v = to.map((n, k) => n - from[k] - b[k] * along), size = Math.hypot(...v) || 1; return v.map((n) => n / size); };
    worst = Math.max(worst, Math.acos(Math.max(-1, Math.min(1, dot(way(a, b), way(b, c))))) * 180 / Math.PI);
  }
  return worst;
}
function beside(path, time, metres) {
  const here = path.at(time, spot()), then = path.at(time + 1000, spot()), size = Math.hypot(here.x, here.y, here.z);
  const up = [here.x / size, here.y / size, here.z / size], way = looked(then, here);
  const side = [up[1] * way[2] - up[2] * way[1], up[2] * way[0] - up[0] * way[2], up[0] * way[1] - up[1] * way[0]];
  const [x, y, z] = side.map((n, i) => 0.8 * n - 0.45 * way[i] + 0.4 * up[i]);
  return { x: here.x + x * metres, y: here.y + y * metres, z: here.z + z * metres };
}

test("beside a satellite its orbit is a curve, not a corner, and still runs through it", () => {
  for (const shape of [orbit(6.796e6, 0.0003, 0.9), orbit(2.956e7, 0.0002, 0.97), orbit(4.2164e7, 0.0001, 0.001), orbit(2.656e7, 0.7, 1.1)]) {
    const path = ringOf(shape);
    for (const share of [-0.3, 0, 0.21]) for (const metres of [5, 60, 3000]) {
      const time = EPOCH + share * shape.period * 1000, eye = beside(path, time, metres), here = path.at(time, spot());
      const line = path.line(time, [], eye), turnOf = sharpest(line, eye), corner = sharpest(path.line(time), eye);
      assert.ok(line.every((p) => Number.isFinite(p.x + p.y + p.z)));
      assert.ok(turnOf < 16 && turnOf < corner / 3, `a turn of ${turnOf}° at ${metres} m, where the true line turns ${corner}°`);
      assert.ok(fromLine(here, line) < 1e-3, `${fromLine(here, line)} m from its line`);
      for (let k = 0; k < 8; k++) {
        const point = spot(), forward = spot();
        path.mark((k + 0.5) / 8, time, point, forward, eye);
        const near = Math.min(...line.slice(1).map((p, i) => { // as seen: the angle to the nearest piece
          const to = looked(point, eye), a = looked(line[i], eye), b = looked(p, eye), n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], size = Math.hypot(...n);
          const piece = Math.acos(Math.min(1, dot(a, b)));
          return size && Math.max(Math.acos(Math.min(1, dot(to, a))), Math.acos(Math.min(1, dot(to, b)))) <= piece * 1.05 + 1e-3 ? Math.abs(Math.asin(dot(to, n) / size)) : 9;
        }));
        assert.ok(near < 0.01, `arrowhead ${k} is ${near} rad beside the line at ${metres} m`);
      }
    }
  }
});

test("on the way out the curve has no kink either", () => {
  for (const shape of [orbit(6.796e6, 0.0003, 0.9), orbit(2.956e7, 0.0002, 0.97), orbit(4.2164e7, 0.0001, 0.001)]) {
    const path = ringOf(shape);
    for (const share of [0.002, 0.005, 0.01, 0.02, 0.03, 0.05]) {
      const eye = beside(path, EPOCH, share * shape.radius), turnOf = sharpest(path.line(EPOCH, [], eye), eye);
      assert.ok(turnOf < 16, `a turn of ${turnOf}° at ${share} of the radius`);
    }
  }
});

test("from far away the line is the true orbit, and it changes over without a jump", () => {
  const high = orbit(2.956e7, 0.0002, 0.97), path = ringOf(high), far = beside(path, EPOCH, 5e6), fine = path.line(EPOCH);
  for (const p of path.line(EPOCH, [], far)) assert.ok(fromLine(p, fine) < 1500, `${fromLine(p, fine)} m from the true orbit`);
  let before = null;
  for (let metres = 2000; metres < 4e6; metres *= 1.02) {
    const eye = beside(path, EPOCH, metres), line = path.line(EPOCH, [], eye).map((p) => looked(p, eye));
    if (before) for (let i = 0; i < line.length; i += 7) assert.ok(dot(line[i], before[i]) > Math.cos(0.06), `a jump at ${Math.round(metres)} m`);
    before = line;
  }
});
