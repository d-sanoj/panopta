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

/** Which part (0 to 1) of these [lon, lat] places the person sees in this view: on the near side, and not off the edge. Null for none. */
export function partInView(places, { matrix, eye }) {
  if (!places.length) return null;
  const far = Math.hypot(...eye);
  let seen = 0;
  for (const [lon, lat] of places) {
    const flat = Math.cos((lat * Math.PI) / 180), at = [flat * Math.cos((lon * Math.PI) / 180), flat * Math.sin((lon * Math.PI) / 180), Math.sin((lat * Math.PI) / 180)].map((part) => part * EARTH);
    if (dot(at, eye) / far < EARTH * (EARTH / far)) continue; // behind the horizon
    const w = matrix[3] * at[0] + matrix[7] * at[1] + matrix[11] * at[2] + matrix[15];
    if (w <= 0) continue;
    const x = (matrix[0] * at[0] + matrix[4] * at[1] + matrix[8] * at[2] + matrix[12]) / w, y = (matrix[1] * at[0] + matrix[5] * at[1] + matrix[9] * at[2] + matrix[13]) / w;
    if (Math.abs(x) <= 1 && Math.abs(y) <= 1) seen += 1;
  }
  return seen / places.length;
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

/** A raised line's points (longitude, latitude, height, flat), with more of them wherever the straight way between two would
 * go through the Earth. A line of sight above the ground stays straight, and so does one that is meant to lie below it. */
export function overTheEarth(points) {
  const out = [], rad = Math.PI / 180;
  const unit = (at) => { const lon = points[at] * rad, lat = points[at + 1] * rad; return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)]; };
  for (let at = 0; at < points.length; at += 3) {
    if (at) {
      const a = unit(at - 3), b = unit(at), from = points[at - 1], to = points[at + 2], turn = Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
      // How deep the middle of the straight way lies, from the two heights and the angle between them.
      const middle = Math.hypot(...a.map((part, n) => (part * (EARTH + from) + b[n] * (EARTH + to)) / 2)) - EARTH;
      if (turn > 0.02 && turn < Math.PI - 1e-3 && from > -1000 && to > -1000 && middle < Math.min(from, to, 0) - 500) {
        const steps = Math.min(180, Math.ceil(turn / 0.0175));
        for (let step = 1; step < steps; step++) {
          const part = step / steps, p = Math.sin((1 - part) * turn) / Math.sin(turn), q = Math.sin(part * turn) / Math.sin(turn), [x, y, z] = a.map((one, n) => one * p + b[n] * q);
          out.push(Math.atan2(y, x) / rad, Math.asin(Math.min(1, Math.max(-1, z))) / rad, from + (to - from) * part);
        }
      }
    }
    out.push(points[at], points[at + 1], points[at + 2]);
  }
  return out;
}

const luminance = ([r, g, b]) => [r, g, b].map((part) => { const x = part / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }).reduce((sum, part, at) => sum + part * [0.2126, 0.7152, 0.0722][at], 0);
/**
 * How different two colors look, hue included, by their distance in the OKLab space (B. Ottosson, 2020): 0 for the same, 1
 * between black and white. Contrast only compares brightness, so by it a strong orange fails on gray, where anyone sees it.
 */
export function apart(a, b) {
  const lab = (color) => {
    const [r, g, b] = color.map((part) => { const share = part / 255; return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4; });
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  };
  const [one, other] = [lab(a), lab(b)];
  return Math.hypot(...one.map((part, at) => part - other[at]));
}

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

/**
 * How well the drawing stands out by what is really painted, whatever its legend says: the contrast that its clearest tenth
 * reaches against the map right under it. A dark outline or a faint edge does not count against it. Null when there is
 * hardly any ink, or none (3D things on the globe). Both are RGBA bytes of the same size.
 */
export function standsOut(map, ink) {
  const found = [];
  for (let at = 0; at < map.length; at += 4) if (ink[at + 3] > 40) found.push(contrast([ink[at], ink[at + 1], ink[at + 2]], [map[at], map[at + 1], map[at + 2]]));
  return found.length < 12 ? null : found.sort((a, b) => b - a)[Math.floor(found.length / 10)];
}

/** What 3D things paint: the pixels of `after` that are not as in `before`, and nothing where the map is unchanged. RGBA bytes of one size. */
export function changed(before, after) {
  const out = new Uint8ClampedArray(after.length);
  for (let at = 0; at < after.length; at += 4) {
    if (Math.abs(after[at] - before[at]) + Math.abs(after[at + 1] - before[at + 1]) + Math.abs(after[at + 2] - before[at + 2]) < 18) continue;
    out[at] = after[at]; out[at + 1] = after[at + 1]; out[at + 2] = after[at + 2]; out[at + 3] = 255;
  }
  return out;
}

/** Which part (0 to 1) of what is painted is all but black. Null when next to nothing is painted. */
export function darkPart(ink) {
  let all = 0, black = 0;
  for (let at = 0; at < ink.length; at += 4) if (ink[at + 3] > 40) { all++; if (Math.max(ink[at], ink[at + 1], ink[at + 2]) < 26) black++; }
  return all < 60 ? null : black / all;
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
