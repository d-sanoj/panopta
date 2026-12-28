// One satellite's path in space, from the server's evenly timed samples. The line of the orbit and the satellite on it
// both come from here, so that the line runs through the satellite however close the camera is. Drawn as straight pieces
// between the samples it would pass a low satellite at up to 270 metres. Plain functions, no Cesium.

const RAD = Math.PI / 180;
const EARTH_RATE = 7.2921159e-5; // rad/s: a point fixed in space moves west over the turning Earth
const RADIUS = 6378137, FLATTENING_E2 = 0.0066943799901413165; // WGS84
const REACH = 6; // samples joined by one curve

// Steps from the satellite outwards, in samples: close ones near it, then the samples' own distance all round.
const NEAR = Array.from({ length: 14 }, (_, i) => 1e-4 * 2 ** i);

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

  return {
    /** How far `time` lies from the middle of the samples, in periods. Past half a period there are none. */
    phase: (time) => (time - epoch) / span,
    /** Where the satellite is at `time`, over the Earth as it stands then; null outside the samples. */
    at(time, out) {
      const u = sampleAt(time);
      return u < 0 || u > steps - 1 ? null : turn(curve(u, out), time);
    },
    /** The points the line goes through at `time`, written into `points` ({x, y, z} each, kept from call to call). */
    line(time, points = []) {
      const here = sampleAt(time), half = Math.floor(steps / 2);
      let n = 0;
      const add = (u) => { turn(curve(around(u), points[n] ??= { x: 0, y: 0, z: 0 }), time); n++; };
      for (let i = half; i >= 1; i--) add(here - i);
      for (let i = NEAR.length - 1; i >= 0; i--) add(here - NEAR[i]);
      add(here);
      for (const step of NEAR) add(here + step);
      for (let i = 1; i <= half; i++) add(here + i);
      points.length = n;
      return points;
    },
    /** The place at `share` (0 to 1) of the way round, and the direction of travel there, at `time`. */
    mark(share, time, point, forward) {
      const u = share * (steps - 1), before = curve(Math.max(0, u - 0.5), { x: 0, y: 0, z: 0 });
      curve(Math.min(steps - 1, u + 0.5), forward);
      forward.x -= before.x; forward.y -= before.y; forward.z -= before.z;
      const length = Math.hypot(forward.x, forward.y, forward.z) || 1;
      forward.x /= length; forward.y /= length; forward.z /= length;
      turn(forward, time);
      turn(curve(u, point), time);
    },
  };
}
