// Where an imaging satellite's sensor sees the ground, on a round Earth. Pure geometry: no Cesium, no page.
//
// A band is {fromKm, toKm}: a strip along the ground track, given as distances across it. Positive is to the
// right of the direction of flight, negative to the left.

const EARTH_KM = 6371.0088; // mean radius
const RAD = Math.PI / 180;
const NOTHING = () => ({ swath: [], reach: [] });

const positive = (value) => Number.isFinite(value) && value > 0;

/** Kilometres from the ground track to where a line of sight `offNadirDeg` from straight down lands; null when it
 *  passes over the horizon. */
export function reachOnGround(altitudeKm, offNadirDeg) {
  if (!positive(altitudeKm) || !Number.isFinite(offNadirDeg) || offNadirDeg < 0 || offNadirDeg >= 90) return null;
  const look = offNadirDeg * RAD;
  // The law of sines in the triangle Earth's centre, satellite, spot gives the angle at the spot.
  const sinIncidence = (1 + altitudeKm / EARTH_KM) * Math.sin(look);
  return sinIncidence > 1 ? null : EARTH_KM * (Math.asin(sinIncidence) - look);
}

/** The look angle from straight down that meets the ground `incidenceDeg` away from the vertical there. */
export function offNadirForIncidence(altitudeKm, incidenceDeg) {
  if (!positive(altitudeKm) || !Number.isFinite(incidenceDeg) || incidenceDeg < 0 || incidenceDeg > 90) return null;
  return Math.asin(Math.sin(incidenceDeg * RAD) / (1 + altitudeKm / EARTH_KM)) / RAD;
}

const centred = (halfKm) => (positive(halfKm) ? [{ fromKm: -halfKm, toKm: halfKm }] : []);

// The band between two incidence angles, on the right (side 1) or the left (side -1).
function sideBand(altitudeKm, incidence, side) {
  if (!Array.isArray(incidence)) return null;
  const [near, far] = incidence.map((angle) => reachOnGround(altitudeKm, offNadirForIncidence(altitudeKm, angle) ?? NaN));
  if (near == null || far == null || near >= far) return null;
  return side > 0 ? { fromKm: near, toKm: far } : { fromKm: -far, toKm: -near };
}

const SIDES = { right: [1], left: [-1], both: [1, -1] };
// Up to this many times the published swath, the incidence range describes one strip. A wider one says where
// a strip can be placed.
const ONE_STRIP = 1.5;

/** What a sensor covers now (`swath`) and what it could be pointed at (`reach`). Both empty when that is not known.
 *  `sensor.view`: "strip" and "agile" look down, "side" is a radar, "disk" sees one side of the Earth and has no strip. */
export function viewStrips(sensor, altitudeKm) {
  if (!sensor || !positive(altitudeKm)) return NOTHING();
  if (sensor.view === "strip" || sensor.view === "agile") {
    return { swath: centred(sensor.swathKm / 2), reach: centred(reachOnGround(altitudeKm, sensor.tiltDeg)) };
  }
  const sides = sensor.view === "side" && SIDES[sensor.sides];
  if (!sides) return NOTHING();
  const reach = sides.map((side) => sideBand(altitudeKm, sensor.reachDeg, side)).filter(Boolean);
  // A radar that can look either way shows its strip only where it usually looks: without that, a side would be a guess.
  const usual = sides.length === 1 ? sides : SIDES[sensor.usualSide];
  const strip = usual?.length === 1 ? sideBand(altitudeKm, sensor.stripDeg, usual[0]) : null;
  const single = strip && positive(sensor.swathKm) && strip.toKm - strip.fromKm <= sensor.swathKm * ONE_STRIP;
  return { swath: single ? [strip] : [], reach };
}

/** The compass bearing (0 to 360) in which the shortest way from one [lon, lat] to another starts. */
export function bearing([lon1, lat1], [lon2, lat2]) {
  const turn = (lon2 - lon1) * RAD, from = lat1 * RAD, to = lat2 * RAD;
  const east = Math.sin(turn) * Math.cos(to);
  const north = Math.cos(from) * Math.sin(to) - Math.sin(from) * Math.cos(to) * Math.cos(turn);
  return (Math.atan2(east, north) / RAD + 360) % 360;
}

/** Where one arrives from [lon, lat] after `km` along the great circle that starts at `bearingDeg`. */
export function destination([lon, lat], bearingDeg, km) {
  const way = km / EARTH_KM, course = bearingDeg * RAD, from = lat * RAD;
  const sinTo = Math.sin(from) * Math.cos(way) + Math.cos(from) * Math.sin(way) * Math.cos(course);
  const turn = Math.atan2(Math.sin(course) * Math.sin(way) * Math.cos(from), Math.cos(way) - Math.sin(from) * sinTo);
  return [nearestTurn(lon + turn / RAD), Math.asin(Math.max(-1, Math.min(1, sinTo))) / RAD];
}

// --- Bands along a track ---------------------------------------------------------------------------
// A corner is [x, y, z, lon]: a unit vector and its longitude, which runs on past 180 along a strip, so that a strip
// over the antimeridian is one ordinary shape until it is cut there.

/** Degrees brought to -180 to 180. */
const nearestTurn = (degrees) => degrees - 360 * Math.round(degrees / 360);
const lonOf = (x, y) => Math.atan2(y, x) / RAD;

function unitOf([lon, lat]) {
  const flat = Math.cos(lat * RAD);
  return [flat * Math.cos(lon * RAD), flat * Math.sin(lon * RAD), Math.sin(lat * RAD)];
}

// The track cut into runs without a break: a gap in time means the satellite was not followed there.
function runsOf(track, longest) {
  const runs = [];
  let run = null, last = null;
  for (const point of track) {
    if (!Number.isFinite(point?.[0]) || !Number.isFinite(point[1])) { run = null; continue; }
    const wait = run ? point[3] - last : 0;
    if (!run || !(wait >= 0 && wait <= longest)) runs.push(run = []);
    run.push(unitOf(point));
    last = point[3];
  }
  return runs;
}

// Both edges of the band along a run: flat arrays of corners, one pair for every track point.
function edgesOf(run, band) {
  const from = band.fromKm / EARTH_KM, to = band.toKm / EARTH_KM;
  const cosFrom = Math.cos(from), sinFrom = Math.sin(from), cosTo = Math.cos(to), sinTo = Math.sin(to);
  const left = [], right = [];
  for (let i = 0; i < run.length; i++) {
    const [px, py, pz] = run[i], a = run[Math.max(0, i - 1)], b = run[Math.min(run.length - 1, i + 1)];
    const fx = b[0] - a[0], fy = b[1] - a[1], fz = b[2] - a[2]; // the way it flies
    // Forward × up points to the right, along the ground, and serves both edges.
    let rx = fy * pz - fz * py, ry = fz * px - fx * pz, rz = fx * py - fy * px;
    const length = Math.hypot(rx, ry, rz);
    if (length < 1e-9) continue; // it stands still: there is no sideways
    rx /= length; ry /= length; rz /= length;
    const edge = (cos, sin) => {
      const x = px * cos + rx * sin, y = py * cos + ry * sin;
      return [x, y, pz * cos + rz * sin, lonOf(x, y)];
    };
    left.push(edge(cosFrom, sinFrom));
    right.push(edge(cosTo, sinTo));
  }
  return [left, right];
}

// The part of a ring between the meridian `at` and the side `keep` of it (1: east, -1: west). `at` is always the
// antimeridian (an odd multiple of 180), where y = 0, so the great circle between two corners meets it at their mean
// weighted by each other's y.
function cutAt(ring, at, keep) {
  const kept = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const aIn = (a[3] - at) * keep >= 0, bIn = (b[3] - at) * keep >= 0;
    if (aIn) kept.push(a);
    if (aIn === bIn || a[3] === at || b[3] === at) continue;
    const wa = Math.abs(b[1]), wb = Math.abs(a[1]);
    kept.push([a[0] * wa + b[0] * wb, 0, a[2] * wa + b[2] * wb, at]);
  }
  return kept;
}

// One strip as closed rings of [lon, lat], cut wherever it passes the antimeridian.
function ringsOf(left, right, rings) {
  const ring = left.concat(right.reverse());
  let west = Infinity, east = -Infinity;
  for (const corner of ring) { west = Math.min(west, corner[3]); east = Math.max(east, corner[3]); }
  const first = Math.floor((west + 180) / 360), last = Math.max(first, Math.ceil((east + 180) / 360) - 1);
  for (let turn = first; turn <= last; turn++) {
    const middle = turn * 360;
    let part = ring;
    if (west < middle - 180) part = cutAt(part, middle - 180, 1);
    if (east > middle + 180) part = cutAt(part, middle + 180, -1);
    if (part.length < 3 || part.every((corner) => corner[3] === part[0][3])) continue; // it only touches the meridian
    const closed = part.map(([x, y, z, lon]) => [lon - middle, Math.atan2(z, Math.hypot(x, y)) / RAD]);
    closed.push([...closed[0]]);
    rings.push(closed);
  }
}

/**
 * A band along a ground track, as closed rings of [lon, lat]. `track` is [[lon, lat, altitude km, seconds], ...].
 * The band breaks where the time between two points is over four steps, and is cut at the antimeridian. The one
 * step in which a wide band sweeps over a pole becomes a ring of its own: around a pole, longitudes have no order
 * to cut by.
 */
export function stripOutlines(track, band, { stepSeconds = 30 } = {}) {
  const rings = [];
  if (!Array.isArray(track) || !(band?.fromKm < band?.toKm)) return rings;
  for (const run of runsOf(track, stepSeconds * 4)) {
    const [left, right] = edgesOf(run, band);
    let start = 0;
    if (left.length) right[0][3] = left[0][3] + nearestTurn(right[0][3] - left[0][3]);
    for (let i = 1; i < left.length; i++) {
      const l0 = left[i - 1], l1 = left[i], r0 = right[i - 1], r1 = right[i];
      const alongLeft = nearestTurn(l1[3] - l0[3]), alongRight = nearestTurn(r1[3] - r0[3]), across = nearestTurn(r1[3] - l1[3]);
      // Walked once round, the longitudes of this step come back to where they began, unless a pole lies inside.
      if (Math.abs(alongLeft + across - alongRight - (r0[3] - l0[3])) > 180) {
        if (i - start > 1) ringsOf(left.slice(start, i), right.slice(start, i), rings);
        rings.push([l0, l1, r1, r0, l0].map(([x, y, z]) => [lonOf(x, y), Math.atan2(z, Math.hypot(x, y)) / RAD]));
        start = i;
        r1[3] = l1[3] + across;
        continue;
      }
      l1[3] = l0[3] + alongLeft;
      r1[3] = r0[3] + alongRight;
    }
    if (left.length - start > 1) ringsOf(left.slice(start), right.slice(start), rings);
  }
  return rings;
}
