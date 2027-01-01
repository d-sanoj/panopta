// The round Earth, for both sandboxes: distances, ways over it, grids of values and how to read them. Plain mathematics
// that draws nothing and reads nothing.

const RADII = [6378137, 6378137, 6356752.314245179], E2 = 1 - (RADII[2] / RADII[0]) ** 2, RAD = Math.PI / 180, EARTH_KM = 6371;

/** Longitude, latitude and metres of height as metres from the centre of the Earth. */
function xyz(lon, lat, height = 0) {
  const sin = Math.sin(lat * RAD), cos = Math.cos(lat * RAD), n = RADII[0] / Math.sqrt(1 - E2 * sin * sin);
  return [(n + height) * cos * Math.cos(lon * RAD), (n + height) * cos * Math.sin(lon * RAD), (n * (1 - E2) + height) * sin];
}

const pairs = (points) => (ArrayBuffer.isView(points) ? Array.from({ length: points.length / 2 }, (_, at) => [points[at * 2], points[at * 2 + 1]]) : points.map((one) => (Array.isArray(one) ? one : [one.lon, one.lat, one.height])));
const unit = ([lon, lat]) => { const cos = Math.cos(lat * RAD); return [cos * Math.cos(lon * RAD), cos * Math.sin(lon * RAD), Math.sin(lat * RAD)]; };
const apart = (a, b) => { const p = unit(a), q = unit(b), cross = Math.hypot(p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]); return Math.atan2(cross, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]); };

/** The shortest way over the Earth through two or more places, as [lon, lat, height] every `step` km, rising to `height` meters halfway along each part. */
function path(places, { height = 0, step = 60 } = {}) {
  const stops = pairs(places), out = [];
  for (let at = 0; at < stops.length - 1; at++) {
    const a = stops[at], b = stops[at + 1], angle = apart(a, b), sin = Math.sin(angle), p = unit(a), q = unit(b), count = Math.min(400, Math.max(8, Math.ceil(angle * 6371 / Math.max(1, step))));
    for (let i = out.length ? 1 : 0; i <= count; i++) {
      const t = i / count, m = sin < 1e-9 ? 1 - t : Math.sin((1 - t) * angle) / sin, n = sin < 1e-9 ? t : Math.sin(t * angle) / sin;
      const [x, y, z] = [0, 1, 2].map((part) => p[part] * m + q[part] * n);
      out.push([Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD, (a[2] ?? 0) * (1 - t) + (b[2] ?? 0) * t + height * Math.sin(Math.PI * t)]);
    }
  }
  return out;
}

const measured = new WeakMap();
/** The spot a share (0 to 1) of the way along a path: { lon, lat, height, heading, km }. */
function along(points, share) {
  let lengths = measured.get(points);
  if (!lengths) { lengths = [0]; for (let at = 1; at < points.length; at++) lengths.push(lengths[at - 1] + apart(points[at - 1], points[at]) * 6371); measured.set(points, lengths); }
  const far = Math.min(1, Math.max(0, share)) * lengths.at(-1);
  let low = 0, high = lengths.length - 1;
  while (high - low > 1) { const middle = (low + high) >> 1; if (lengths[middle] <= far) low = middle; else high = middle; }
  const a = points[low], b = points[high], t = (far - lengths[low]) / (lengths[high] - lengths[low] || 1), turn = ((b[0] - a[0] + 540) % 360) - 180, lat = a[1] + (b[1] - a[1]) * t;
  return { lon: ((a[0] + turn * t + 540) % 360) - 180, lat, height: (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * t, heading: (Math.atan2(turn * Math.cos(lat * RAD), b[1] - a[1]) / RAD + 360) % 360, km: far };
}

// --- Fields ------------------------------------------------------------------------------------------
// A grid is { west, south, east, north, width, height, values }, rows from south to north, null where nothing is known.

const eastOf = (grid) => (grid.east <= grid.west ? grid.east + 360 : grid.east);
const wrap = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;
/** The value between the four around a spot, given in columns and rows of the grid. */
function between({ width, height, values }, column, row) {
  const x = Math.min(width - 1, Math.max(0, column)), y = Math.min(height - 1, Math.max(0, row)), left = Math.min(width - 2, Math.floor(x)), low = Math.min(height - 2, Math.floor(y)), u = x - left, v = y - low;
  let sum = 0, all = 0;
  for (const [dx, dy, part] of [[0, 0, (1 - u) * (1 - v)], [1, 0, u * (1 - v)], [0, 1, (1 - u) * v], [1, 1, u * v]]) { const one = values[(low + dy) * width + left + dx]; if (one != null && part) { sum += one * part; all += part; } }
  return all > 0.5 ? sum / all : null;
}
const checkGrid = (grid) => { if (!grid?.values || !(grid.width > 1) || !(grid.height > 1) || grid.values.length !== grid.width * grid.height) throw new Error("A grid needs west, south, east, north, width, height and that many values. shaking_field has one in its first row: (await map.rows(id))[0].grid."); };

/** The value of a field at a place, null outside it. A wind grid gives { value, u, v }, so things can drift with it. */
function sample(grid, lon, lat) {
  const wide = eastOf(grid) - grid.west, x = ((((lon - grid.west) % 360) + 360) % 360) / wide * (grid.width - 1), y = (lat - grid.south) / (grid.north - grid.south) * (grid.height - 1);
  if (x > grid.width - 1 || y < 0 || y > grid.height - 1) return null;
  const value = between(grid, x, y);
  return grid.u ? { value, u: between({ ...grid, values: grid.u }, x, y), v: between({ ...grid, values: grid.v }, x, y) } : value;
}

/** Many points as a field of how many lie around each spot, or of the sum of weight(row). The grid also has `most`, its
 *  highest value. Distances are true on the round Earth, so a field over a pole or the date line has no seam or hole. */
function density(points, { radius_km: far = 100, weight = null, cells = null, bbox = null } = {}) {
  if (!(far > 0 && far <= 20000)) throw new Error(`radius_km is a number above 0 and up to 20,000, not ${JSON.stringify(far) ?? typeof far}.`);
  if (cells != null && !Number.isFinite(cells)) throw new Error("cells is a number from 8 to 600.");
  if (weight != null && typeof weight !== "function") throw new Error("weight is a function: (row) => number.");
  if (bbox && !(Array.isArray(bbox) && bbox.length === 4 && bbox.every(Number.isFinite) && bbox[3] > bbox[1])) throw new Error("bbox is [west, south, east, north].");
  const spots = points.map((one) => (Array.isArray(one) ? { lon: one[0], lat: one[1], one } : { lon: one?.lon, lat: one?.lat, one })).filter((one) => Number.isFinite(one.lon) && Math.abs(one.lat) <= 90);
  if (!spots.length) throw new Error("density needs points with lon and lat.");
  const middle = spots[0].lon, reach = far / 111, near = (lon) => middle + wrap(lon - middle);
  let [west, south, east, north] = bbox ?? spots.reduce((all, { lon, lat }) => [Math.min(all[0], near(lon)), Math.min(all[1], lat), Math.max(all[2], near(lon)), Math.max(all[3], lat)], [Infinity, Infinity, -Infinity, -Infinity]);
  if (!bbox) { south = Math.max(-89.99, south - 4 * reach); north = Math.min(89.99, north + 4 * reach); const side = 4 * reach / Math.max(0.02, Math.cos(Math.max(Math.abs(south), Math.abs(north)) * RAD)); west -= side; east += side; }
  if (east <= west) east += 360;
  if (east - west > 359) { west = -180; east = 180; }
  const round = east - west === 360;
  // A wide radius makes a field without detail: finer than an eighth of it there is nothing to see, only work.
  const most = Math.min(600, Math.max(8, cells ?? Math.min(240, Math.max(48, Math.ceil(Math.max(east - west, north - south) / (reach / 8)))))), step = Math.max(east - west, north - south) / most, width = Math.max(2, Math.round((east - west) / step)) + (round ? 1 : 0), height = Math.max(2, Math.round((north - south) / step)) + 1, values = new Array(width * height).fill(0);
  const dLon = (east - west) / (width - 1), dLat = (north - south) / (height - 1), around = round ? width - 1 : width, r = reach * RAD, edge = 4 * r, low = Math.exp(-8);
  // Thousands of points that each reach over much of the grid would take a minute. Those within a sixth of the radius of one
  // another count as one at their middle, which changes the field by about a thousandth.
  const wide = Math.min(around, 8 * reach / dLon), tall = Math.min(height, 8 * reach / dLat);
  let heavy = spots.map(({ lon, lat, one }) => [lon, lat, weight ? Number(weight(one)) || 0 : 1]);
  if (spots.length * wide * tall > 5e5) {
    const size = reach / 6, bins = new Map();
    for (const [lon, lat, much] of heavy) {
      const row = Math.floor(lat / size), side = size / Math.max(0.01, Math.cos(Math.min(89.4, Math.abs(row * size)) * RAD)), from = near(lon), key = `${row},${Math.floor((from - middle) / side)},${much < 0}`;
      const bin = bins.get(key) ?? bins.set(key, [0, 0, 0]).get(key);
      bin[0] += from * much; bin[1] += lat * much; bin[2] += much;
    }
    heavy = [...bins.values()].filter((bin) => bin[2]).map(([x, y, much]) => [wrap(x / much), y / much, much]);
  }
  for (const [lon, lat, much] of heavy) {
    const y = (lat - south) / dLat, x = ((((lon - west) % 360) + 360) % 360) / dLon, down = 4 * reach / dLat, c = Math.cos(lat * RAD);
    for (let row = Math.max(0, Math.ceil(y - down)); row <= Math.min(height - 1, y + down); row++) {
      const at = south + row * dLat, cc = c * Math.cos(at * RAD), h = Math.sin((at - lat) * RAD / 2) ** 2, room = Math.sin(Math.min(Math.PI, edge) / 2) ** 2 - h;
      if (room < 0) continue;
      const turn = cc <= room ? 180 : 2 * Math.asin(Math.sqrt(room / cc)) / RAD, span = Math.min(turn / dLon, around / 2);
      for (let k = Math.ceil(x - span); k <= x + span; k++) {
        if (k >= x - span + around) break;
        const column = round ? ((k % around) + around) % around : k;
        if (column < 0 || column >= width) continue;
        const d = 2 * Math.asin(Math.min(1, Math.sqrt(h + cc * Math.sin((k - x) * dLon * RAD / 2) ** 2))) / r;
        if (d < 4) values[row * width + column] += much * (Math.exp(-d * d / 2) - low);
      }
    }
  }
  if (round) for (let row = 0; row < height; row++) values[row * width + width - 1] = values[row * width];
  return { west, south, east, north, width, height, values, most: values.reduce((all, one) => Math.max(all, one), 0) };
}
