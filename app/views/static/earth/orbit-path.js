// One satellite's path in space, from the server's evenly timed samples. The line of the orbit and the satellite on it
// both come from here, so that the line runs through the satellite however close the camera is. Drawn as straight pieces
// between the samples it would pass a low satellite at up to 270 metres. Plain functions, no Cesium.

const RAD = Math.PI / 180;
const EARTH_RATE = 7.2921159e-5; // rad/s: a point fixed in space moves west over the turning Earth
const RADIUS = 6378137, FLATTENING_E2 = 0.0066943799901413165; // WGS84
const REACH = 6; // samples joined by one curve

// Steps from the satellite outwards, in samples: close ones near it, then the samples' own distance all round.
const NEAR = Array.from({ length: 14 }, (_, i) => 1e-4 * 2 ** i);

// Seen from right beside the satellite, a perfect circle looks like a corner: its line runs straight to the horizon and
// straight down from there, because the whole bend lies too far away to be seen. Close by, that corner is rounded: from
// the satellite the line sweeps over to where the orbit is this share of a round further on, and is the true line again.
const BEND = 1 / 8, BEND_POINTS = 60;
const ROUND_WITHIN = 0.002, TRUE_BEYOND = 0.04; // the camera's distance, in shares of the orbit's radius
const part = (a, b, value) => { const f = Math.min(1, Math.max(0, (value - a) / (b - a))); return f * f * (3 - 2 * f); };
const unit = (x, y, z) => { const size = Math.hypot(x, y, z) || 1; return { x: x / size, y: y / size, z: z / size }; };

function fixed(lon, lat, height, out, at) {
  const sin = Math.sin(lat * RAD), cos = Math.cos(lat * RAD), curve = RADIUS / Math.sqrt(1 - FLATTENING_E2 * sin * sin);
  out[at] = (curve + height) * cos * Math.cos(lon * RAD);
  out[at + 1] = (curve + height) * cos * Math.sin(lon * RAD);
  out[at + 2] = (curve * (1 - FLATTENING_E2) + height) * sin;
}

/**
 * `ring`: [lon, lat, metres] at even times over one period centred on `epoch` (ms), with the Earth's turn frozen at
 * `epoch`; the last one repeats the first. `seconds`: the period. Null when the samples cannot be told apart in time.
 */
export function orbitPath(ring, epoch, seconds) {
  const steps = (ring?.length ?? 0) - 1;
  if (steps < 60 || !(seconds > 0) || !Number.isFinite(epoch) || !ring.every((point) => point?.length > 2 && point.every(Number.isFinite))) return null;
  const xyz = new Float64Array(steps * 3), span = seconds * 1000;
  for (let i = 0; i < steps; i++) fixed(ring[i][0], ring[i][1], ring[i][2], xyz, i * 3);

  // Where it is at sample `u` (a fraction lies between two), on the curve through the six samples around it.
  function curve(u, out) {
    const first = Math.min(steps - REACH, Math.max(0, Math.floor(u) - REACH / 2 + 1));
    let x = 0, y = 0, z = 0;
    for (let j = 0; j < REACH; j++) {
      let weight = 1;
      for (let k = 0; k < REACH; k++) if (k !== j) weight *= (u - first - k) / (j - k);
      const at = (first + j) * 3;
      x += weight * xyz[at]; y += weight * xyz[at + 1]; z += weight * xyz[at + 2];
    }
    out.x = x; out.y = y; out.z = z;
    return out;
  }
  function turn(point, time) {
    const angle = -EARTH_RATE * ((time - epoch) / 1000), c = Math.cos(angle), s = Math.sin(angle), { x, y } = point;
    point.x = x * c - y * s;
    point.y = x * s + y * c;
    return point;
  }
  const sampleAt = (time) => ((time - epoch) / span + 0.5) * steps;
  const around = (u) => ((u % steps) + steps) % steps;

  /** The two stretches beside the satellite as seen from `eye`: a function for a place `share` (0 to 1) along either one. */
  function bend(time, eye) {
    const here = sampleAt(time), reach = BEND * steps, spot = { x: 0, y: 0, z: 0 };
    const on = (offset) => turn(curve(around(here + offset), spot), time);
    const { x, y, z } = on(0), distance = Math.hypot(x - eye.x, y - eye.y, z - eye.z);
    const round = 1 - part(ROUND_WITHIN, TRUE_BEYOND, distance / Math.hypot(x, y, z));
    const start = unit(x - eye.x, y - eye.y, z - eye.z);
    const arms = [-1, 1].map((way) => {
      on(way * 0.01);
      const step = Math.hypot(spot.x - x, spot.y - y, spot.z - z) * 100; // metres from one sample to the next
      const along = unit(spot.x - x, spot.y - y, spot.z - z);
      on(way * reach);
      const end = unit(spot.x - eye.x, spot.y - eye.y, spot.z - eye.z);
      const angle = Math.max(1e-6, Math.acos(Math.min(1, Math.max(-1, start.x * along.x + start.y * along.y + start.z * along.z))));
      return { way, step, along, end, angle };
    });
    /** How far along the orbit, in samples, that place is: even steps for the eye, then ever longer ones on the orbit. */
    function offsetAt({ step, angle }, share) {
      const far = reach * share * share, left = angle * (1 - 2 * share) ** 2;
      if (share >= 0.5 || left < 1e-9) return far;
      const near = (distance * Math.sin(angle - left)) / Math.sin(left) / step;
      return near && (near * far) / (near + far); // the shorter one, without a kink where they change places
    }
    function shareAt(arm, offset) {
      let low = 0, high = 1;
      for (let i = 0; i < 24; i++) { const middle = (low + high) / 2; if (offsetAt(arm, middle) < offset) low = middle; else high = middle; }
      return high;
    }
    function place(arm, share, offset, out) {
      const { along, end, way } = arm;
      on(way * offset);
      const fx = spot.x - eye.x, fy = spot.y - eye.y, fz = spot.z - eye.z, far = Math.hypot(fx, fy, fz) || 1;
      const a = (1 - share) ** 2, b = 2 * share * (1 - share), c = share * share;
      const to = unit(a * start.x + b * along.x + c * end.x, a * start.y + b * along.y + c * end.y, a * start.z + b * along.z + c * end.z);
      const mix = unit(fx / far + (to.x - fx / far) * round, fy / far + (to.y - fy / far) * round, fz / far + (to.z - fz / far) * round);
      out.x = eye.x + mix.x * far; out.y = eye.y + mix.y * far; out.z = eye.z + mix.z * far;
      return out;
    }
    return { reach, here, back: arms[0], ahead: arms[1], round,
      point: (arm, share, out) => place(arm, share, offsetAt(arm, share), out),
      /** The place `offset` samples from the satellite, or false where the line is the true one. */
      moved(offset, out) {
        const size = Math.abs(offset);
        if (!round || size >= reach) return false;
        const arm = arms[offset < 0 ? 0 : 1];
        place(arm, shareAt(arm, size), size, out);
        return true;
      } };
  }

  return {
    /** How far `time` lies from the middle of the samples, in periods. Past half a period there are none. */
    phase: (time) => (time - epoch) / span,
    /** Where the satellite is at `time`, over the Earth as it stands then; null outside the samples. */
    at(time, out) {
      const u = sampleAt(time);
      return u < 0 || u > steps - 1 ? null : turn(curve(u, out), time);
    },
    /** The points the line goes through at `time`, written into `points` ({x, y, z} each, kept from call to call). With
     * `eye`, the camera's place, as it is drawn for a camera there: without a corner beside the satellite. */
    line(time, points = [], eye = null) {
      const here = sampleAt(time), half = Math.floor(steps / 2);
      let n = 0;
      const add = (u) => { turn(curve(around(u), points[n] ??= { x: 0, y: 0, z: 0 }), time); n++; };
      if (eye) {
        const seen = bend(time, eye), first = Math.ceil(seen.reach + 1e-9);
        const addSeen = (arm, i) => { seen.point(arm, i / BEND_POINTS, points[n] ??= { x: 0, y: 0, z: 0 }); n++; };
        for (let i = half; i >= first; i--) add(here - i);
        for (let i = BEND_POINTS; i >= 1; i--) addSeen(seen.back, i);
        add(here);
        for (let i = 1; i <= BEND_POINTS; i++) addSeen(seen.ahead, i);
        for (let i = first; i <= half; i++) add(here + i);
        points.length = n;
        return points;
      }
      for (let i = half; i >= 1; i--) add(here - i);
      for (let i = NEAR.length - 1; i >= 0; i--) add(here - NEAR[i]);
      add(here);
      for (const step of NEAR) add(here + step);
      for (let i = 1; i <= half; i++) add(here + i);
      points.length = n;
      return points;
    },
    /** The place at `share` (0 to 1) of the way round, and the direction of travel there, at `time`; on the line as `eye`
     * sees it when that is given. */
    mark(share, time, point, forward, eye = null) {
      const u = share * (steps - 1), before = curve(Math.max(0, u - 0.5), { x: 0, y: 0, z: 0 });
      curve(Math.min(steps - 1, u + 0.5), forward);
      forward.x -= before.x; forward.y -= before.y; forward.z -= before.z;
      const length = Math.hypot(forward.x, forward.y, forward.z) || 1;
      forward.x /= length; forward.y /= length; forward.z /= length;
      turn(forward, time);
      turn(curve(u, point), time);
      if (!eye) return;
      const seen = bend(time, eye), offset = u - seen.here, next = { x: 0, y: 0, z: 0 };
      if (!seen.moved(offset, point) || !seen.moved(offset + 0.05, next)) return;
      Object.assign(forward, unit(next.x - point.x, next.y - point.y, next.z - point.z));
    },
  };
}
