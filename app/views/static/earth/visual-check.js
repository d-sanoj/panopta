// How a drawing is measured, without moving the person's map: the views it is asked to draw for, and whether its colors
// stand out from what lies under them. Plain numbers, so it can be tested without a globe.

const EARTH = 6378137;
const cross = ([a, b, c], [d, e, f]) => [b * f - c * e, c * d - a * f, a * e - b * d];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v) => { const size = Math.hypot(...v) || 1; return v.map((part) => part / size); };

/** Column-major product of two 4 x 4 matrices. */
export function times(a, b) {
  const out = new Array(16).fill(0);
  for (let column = 0; column < 4; column++) for (let row = 0; row < 4; row++) for (let at = 0; at < 4; at++) out[column * 4 + row] += a[at * 4 + row] * b[column * 4 + at];
  return out;
}

/** The view matrix of a camera at `eye` (Earth-centered meters) that looks at the middle of the Earth, north up. */
export function lookIn(eye) {
  const back = unit(eye), right = unit(Math.abs(back[2]) > 0.999 ? [0, 1, 0] : cross([0, 0, 1], back)), up = cross(back, right);
  return [right[0], up[0], back[0], 0, right[1], up[1], back[1], 0, right[2], up[2], back[2], 0, -dot(right, eye), -dot(up, eye), -dot(back, eye), 1];
}

const place = ([x, y, z]) => ({ lon: (Math.atan2(y, x) * 180) / Math.PI, lat: (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI, altitude: Math.hypot(x, y, z) - EARTH });

/**
 * Views from every side: near enough to see things on the ground, and from far out for what is in high orbit. `view` is
 * the person's own (its size and panels stay), `projection` their camera's, column-major.
 */
export function around(view, projection) {
  const spots = [[1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0], [0.05, 0, 1], [0.05, 0, -1]].map((way) => [way, 3]);
  spots.push([[1, 0.4, 0.3], 14], [[-1, -0.4, -0.3], 14]);
  // The depth range of the person's camera may end before 14 Earth radii. Only x, y and w are read, so that is no harm.
  return spots.map(([way, far]) => {
    const eye = unit(way).map((part) => part * EARTH * far);
    return { ...view, matrix: times(projection, lookIn(eye)), eye, ...place(eye), heading: 0, pitch: -90 };
  });
}

/** The person's own view as the Earth turns under it: `count` steps of a turn of `degrees` about the poles. */
export function turning(view, count = 24, degrees = 40) {
  return Array.from({ length: count }, (_, at) => {
    const angle = ((degrees * at) / Math.max(1, count - 1)) * (Math.PI / 180), c = Math.cos(angle), s = Math.sin(angle);
    const eye = [c * view.eye[0] - s * view.eye[1], s * view.eye[0] + c * view.eye[1], view.eye[2]];
    // Turning the camera one way about the pole is turning the world the other way.
    return { ...view, matrix: times(view.matrix, [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), eye, ...place(eye), altitude: view.altitude };
  });
}

const luminance = ([r, g, b]) => [r, g, b].map((part) => { const x = part / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }).reduce((sum, part, at) => sum + part * [0.2126, 0.7152, 0.0722][at], 0);
/** How far two colors stand apart, 1 (the same) to 21 (black on white), as the web's accessibility rules measure it. */
export function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** The average color of the map where a drawing has ink (or of all of it, when the drawing is geometry on the globe).
 * Both are RGBA bytes of the same size. */
export function under(map, ink) {
  const sum = [0, 0, 0];
  let count = 0;
  for (const wanted of ink ? [96, -1] : [-1]) {
    for (let at = 0; at < map.length; at += 4) if (wanted < 0 || ink[at + 3] > wanted) { for (let part = 0; part < 3; part++) sum[part] += map[at + part]; count++; }
    if (count) break;
  }
  return count ? sum.map((part) => part / count) : [0, 0, 0];
}

/** What several drawings of one design measured, as one: a result counts as shown where any of them shows it. */
export function together(found) {
  const drawn = {}, labels = { asked: 0, hidden: [] };
  let part = null, slowest = 0, error = null;
  for (const one of found) {
    if (!one) continue;
    if (one.error) { error = one.error; continue; }
    for (const [id, { rows, drawn: count }] of Object.entries(one.drawn ?? {})) if (rows != null) drawn[id] = { rows, drawn: Math.max(count, drawn[id]?.drawn ?? 0) };
    labels.asked += one.labels?.asked ?? 0;
    labels.hidden.push(...(one.labels?.hidden ?? []));
    if (one.part != null) part = Math.max(part ?? 0, one.part);
    slowest = Math.max(slowest, one.frame_ms ?? 0);
  }
  return { drawn, labels, part, frame_ms: slowest, ...(error ? { error } : {}) };
}
