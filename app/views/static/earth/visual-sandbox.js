// Where a connected AI app's own JavaScript runs, to draw whatever it likes on the map (visuals.js is the page's side).
//
// It is a Web Worker: the code has a transparent canvas over the whole map, real 3D geometry on the globe, the rows of
// its results and the pointer. It has no page, no keys, no storage and no files. The server sends this file from
// /api/v1/live/sandbox.js with a policy that blocks every request and import; what could make one is removed here too,
// in case a browser ignores a worker's policy. It draws in its own thread, so code that hangs never freezes the map.

for (const name of ["fetch", "XMLHttpRequest", "WebSocket", "WebSocketStream", "EventSource", "importScripts", "indexedDB", "caches", "cookieStore", "BroadcastChannel",
  "Worker", "SharedWorker", "WebTransport", "RTCPeerConnection", "Notification", "navigator", "location", "close", "FontFace", "webkitRequestFileSystem", "webkitRequestFileSystemSync"]) {
  for (let scope = self; scope; scope = Object.getPrototypeOf(scope)) {
    try { delete scope[name]; } catch { /* not removable here */ }
    try { if (name in scope) Object.defineProperty(scope, name, { value: undefined, configurable: false }); } catch { /* fixed */ }
  }
}

const send = self.postMessage.bind(self);
// The code speaks to the page only through map, so it can neither forge a message nor listen in on one.
for (let scope = self; scope; scope = Object.getPrototypeOf(scope)) { try { delete scope.postMessage; } catch { /* fixed */ } }
const RADII = [6378137, 6378137, 6356752.314245179], E2 = 1 - (RADII[2] / RADII[0]) ** 2, RAD = Math.PI / 180;
const waiting = new Map(), handlers = { click: [], move: [] }, tracked = new Map(), heights = new Map(), missing = new Map();
let next = 0, logs = 0, canvas = null, view = null, painter = null, context = null, gl = false, last = 0, reported = false, tiles = -1;

/** Something the page does or knows. */
function call(name, args, transfer = []) {
  const id = ++next;
  return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); send({ type: "call", id, name, args }, transfer); });
}

/** Longitude, latitude and metres of height as metres from the centre of the Earth. */
function xyz(lon, lat, height = 0) {
  const sin = Math.sin(lat * RAD), cos = Math.cos(lat * RAD), n = RADII[0] / Math.sqrt(1 - E2 * sin * sin);
  return [(n + height) * cos * Math.cos(lon * RAD), (n + height) * cos * Math.sin(lon * RAD), (n * (1 - E2) + height) * sin];
}

/** The height of the ground, once the page has said. Until then, and from far away where it makes no difference, 0. */
function groundAt(lon, lat) {
  if (!view || view.altitude > 400000) return 0;
  const key = `${lon.toFixed(4)},${lat.toFixed(4)}`, known = heights.get(key);
  if ((!known || known.tiles !== tiles) && missing.size < 3000) missing.set(key, [lon, lat]);
  return known?.height ?? 0;
}

// The rows the code was given, and the spots of the one the person flies along with now: they see that as a model, so its mark
// is nowhere on the screen meanwhile. `first` is where it was when the code read it.
const given = new Map();
let gone = [];
function leaveOut(cards = []) {
  gone = cards.flatMap((card) => {
    const cut = card.lastIndexOf(":"), at = Number(card.slice(cut + 1));
    return (given.get(card.slice(0, cut)) ?? []).flatMap(({ rows, first }) => [[rows[at]?.lon, rows[at]?.lat], first[at]]).filter((spot) => Number.isFinite(spot?.[0]));
  });
}
/** Which moving thing's row a mark stands for, by its place: a card, or undefined. */
function cardAt() {
  const known = new Map();
  for (const sets of given.values()) for (const { rows, first } of sets) rows.forEach((row, at) => {
    if (row.icao_address == null && row.norad_id == null) return;
    known.set(first[at][0], [first[at][1], row.card]);
    known.set(row.lon, [row.lat, row.card]);
  });
  return (lon, lat) => { const found = known.get(lon); return found?.[0] === lat ? found[1] : undefined; };
}

/** Where a spot is on the screen, in CSS pixels, and whether it is on this side of the Earth and inside the view. */
function project(lon, lat, height) {
  if (gone.length && gone.some(([east, north]) => east === lon && north === lat)) return { x: -1e5, y: -1e5, front: false, visible: false, distance: Infinity, pixelsPerMetre: 0 };
  const [x, y, z] = xyz(lon, lat, height ?? groundAt(lon, lat)), { matrix: m, eye, width, height: tall } = view;
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  const px = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w * 0.5 + 0.5) * width, py = (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w * 0.5) * tall;
  // Behind the horizon: the test Cesium uses, on an Earth scaled to a unit sphere.
  const c = eye.map((part, at) => part / RADII[at]), t = [x, y, z].map((part, at) => part / RADII[at] - c[at]);
  const far = c[0] ** 2 + c[1] ** 2 + c[2] ** 2 - 1, along = -(t[0] * c[0] + t[1] * c[1] + t[2] * c[2]);
  const hidden = far >= 0 && along > far * 1.000001 && along * along / (t[0] ** 2 + t[1] ** 2 + t[2] ** 2) > far;
  const front = w > 0 && !hidden, distance = Math.hypot(x - eye[0], y - eye[1], z - eye[2]);
  return { x: px, y: py, front, visible: front && px >= 0 && py >= 0 && px <= width && py <= tall, distance, pixelsPerMetre: view.focal / distance };
}

// --- Shapes and ways ------------------------------------------------------------------------------------
// Geometry only: how anything looks is up to the code.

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

/** How far to turn something drawn pointing up so that it points along a compass heading on the screen, in radians. */
function facing(lon, lat, heading, height) {
  const reach = view.altitude > 2e6 ? 0.3 : 0.02, a = project(lon, lat, height), b = project(lon + (reach * Math.sin(heading * RAD)) / Math.max(0.05, Math.cos(lat * RAD)), lat + reach * Math.cos(heading * RAD), height);
  return Math.atan2(b.x - a.x, a.y - b.y);
}

// A border as rings of Earth-centered points, thinner for views from farther away.
const outlines = new WeakMap(), COARSE = [0, 2000, 8000, 30000];
function ringsOf(shape) {
  if (outlines.has(shape)) return outlines.get(shape);
  const rings = [], add = (points, closed) => {
    const way = points.map(([lon, lat, height]) => xyz(lon, lat, height ?? 0));
    if (way.length < 2) return;
    rings.push({ closed, levels: COARSE.map((least) => {
      const kept = [way[0]];
      for (const one of way) if (Math.hypot(...one.map((part, at) => part - kept.at(-1)[at])) > least) kept.push(one);
      return kept.length > (closed ? 3 : 1) ? kept : least ? null : way;
    }) });
  };
  const read = (one) => {
    if (one.type === "FeatureCollection") one.features.forEach(read);
    else if (one.type === "Feature") read(one.geometry);
    else if (one.type === "GeometryCollection") one.geometries.forEach(read);
    else if (one.type === "Polygon") one.coordinates.forEach((ring) => add(ring, true));
    else if (one.type === "MultiPolygon") one.coordinates.forEach((part) => part.forEach((ring) => add(ring, true)));
    else if (one.type === "LineString") add(one.coordinates, false);
    else if (one.type === "MultiLineString") one.coordinates.forEach((line) => add(line, false));
  };
  // A path, or several; one that comes back to where it began is an area.
  const ways = !Array.isArray(shape) ? [] : Array.isArray(shape[0]?.[0]) || shape[0]?.[0]?.lon != null ? shape : [shape];
  for (const way of ways) { const line = pairs(way); add(line, line.length > 3 && line[0][0] === line.at(-1)[0] && line[0][1] === line.at(-1)[1]); }
  if (!Array.isArray(shape)) read(shape.geometry && !shape.coordinates ? shape.geometry : shape);
  outlines.set(shape, rings);
  return rings;
}

/**
 * A border, any other GeoJSON or a path as it looks on the screen now: { area, edge }, two Path2D. The area is closed
 * along the horizon where the shape goes on behind the Earth; the edge stops there.
 */
function trace(shape) {
  const area = new Path2D(), edge = new Path2D(), { matrix: m, eye, width, height: tall } = view;
  const c = eye.map((part, at) => part / RADII[at]), far = Math.hypot(...c), n = c.map((part) => part / far), limb = 1 / far, wide = Math.sqrt(Math.max(0, 1 - limb * limb));
  const coarse = Math.max(0, COARSE.findLastIndex((least) => least < view.altitude / view.focal * 1.2));
  const put = ([x, y, z]) => { const w = m[3] * x + m[7] * y + m[11] * z + m[15]; return w > 0 ? [((m[0] * x + m[4] * y + m[8] * z + m[12]) / w * 0.5 + 0.5) * width, (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w * 0.5) * tall] : null; };
  for (const { closed, levels } of ringsOf(shape)) {
    const way = levels[coarse] ?? levels.findLast((one, at) => one && at <= coarse) ?? levels[0];
    if (way === levels[0] && coarse > 1 && closed && levels[1] === null) continue; // an islet far too small to see
    let shown = false, some = false, first = true, last = null;
    const ring = [];
    for (const one of way) {
      const p = one.map((part, at) => part / RADII[at]), up = p[0] * n[0] + p[1] * n[1] + p[2] * n[2], side = p.map((part, at) => part - up * n[at]), out = Math.hypot(...side);
      const front = up >= limb || out > 1; // beside the Earth's edge a raised line is seen even past the horizon
      const spot = put(front ? one : side.map((part, at) => (part / out * wide + n[at] * limb) * RADII[at]));
      if (!spot) { shown = false; continue; }
      if (last && Math.abs(spot[0] - last[0]) < 0.6 && Math.abs(spot[1] - last[1]) < 0.6 && one !== way.at(-1) && front === shown) continue;
      last = spot;
      some ||= front;
      ring.push(spot);
      if (front) { if (shown) edge.lineTo(...spot); else edge.moveTo(...spot); }
      shown = front;
    }
    if (some && closed) { for (const spot of ring) { if (first) area.moveTo(...spot); else area.lineTo(...spot); first = false; } area.closePath(); }
  }
  return { area, edge };
}

const around = (x, y, width, height, gap) => { const middle = y - height / 2, centre = x - width / 2; return [[x + gap, middle], [centre, y - gap - height], [centre, y + gap], [x - gap - width, middle], [x + gap, y - gap - height], [x + gap, y + gap], [x - gap - width, y - gap - height], [x - gap - width, y + gap]]; };
/**
 * Places for labels where none covers another, a panel of Panopta's or the edge of the map. Takes [{ x, y, width, height,
 * gap }], the most important first, where x, y is the thing it names; gives { left, top } for each, or null where there is no room.
 * `away` is true when it had to stand off, so that a thin line back to the thing helps.
 */
function spread(boxes) {
  const taken = [...view.panels, ...view.names.map((one) => one.box)], { left: west, top: north, right: east, bottom: south } = view.free;
  return boxes.map(({ x, y, width, height, gap = 10 }) => {
    if (![x, y, width, height].every(Number.isFinite)) return null;
    if (x < west - width || x > east + width || y < north - height || y > south + height) return null;
    for (const off of [gap, gap + 22, gap + 46]) for (const [left, top] of around(x, y, width, height, off)) {
      if (left < west || top < north || left + width > east || top + height > south) continue;
      if (taken.some((one) => left < one[2] + 4 && left + width > one[0] - 4 && top < one[3] + 3 && top + height > one[1] - 3)) continue;
      taken.push([left, top, left + width, top + height]);
      return { left, top, away: off > gap };
    }
    return null;
  });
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

/** A field as a smooth picture for map.ground: paint(value, { lon, lat, edge }) gives [red, green, blue, alpha], 0 to 255. edge goes from 0 at the border of the grid to 1 inside. */
function shade(grid, paint, { size = 640 } = {}) {
  checkGrid(grid);
  const wide = eastOf(grid) - grid.west, tall = grid.north - grid.south, most = Math.min(2048, Math.max(32, size)), width = Math.round(wide >= tall ? most : Math.max(2, most * wide / tall)), height = Math.round(wide >= tall ? Math.max(2, most * tall / wide) : most);
  const image = new OffscreenCanvas(width, height), ink = image.getContext("2d"), sheet = ink.createImageData(width, height);
  for (let y = 0, at = 0; y < height; y++) for (let x = 0; x < width; x++, at += 4) {
    const u = x / (width - 1), v = 1 - y / (height - 1), value = between(grid, u * (grid.width - 1), v * (grid.height - 1));
    if (value == null) continue;
    const color = paint(value, { lon: grid.west + u * wide, lat: grid.south + v * tall, edge: Math.min(1, Math.min(u, v, 1 - u, 1 - v) * 8) });
    if (color) { sheet.data[at] = color[0]; sheet.data[at + 1] = color[1]; sheet.data[at + 2] = color[2]; sheet.data[at + 3] = color[3] ?? 255; }
  }
  ink.putImageData(sheet, 0, 0);
  return { bbox: [wrap(grid.west), grid.south, wrap(grid.east) === -180 ? 180 : wrap(grid.east), grid.north], image };
}

/** A field as a landscape for map.mesh: height(value, about) in meters and color(value, about) as [red, green, blue, alpha]. */
function relief(grid, { height, color, detail = 150 }) {
  checkGrid(grid);
  const wide = eastOf(grid) - grid.west, tall = grid.north - grid.south, columns = Math.round(Math.min(300, detail) * Math.min(1, wide / tall)) + 2, rows = Math.round(Math.min(300, detail) * Math.min(1, tall / wide)) + 2;
  const positions = [], colors = [], triangles = [], known = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
    const u = x / (columns - 1), v = y / (rows - 1), value = between(grid, u * (grid.width - 1), v * (grid.height - 1)), about = { lon: grid.west + u * wide, lat: grid.south + v * tall, edge: Math.min(1, Math.min(u, v, 1 - u, 1 - v) * 8) };
    const tint = value == null ? null : color(value, about);
    known.push(Boolean(tint) && (tint[3] ?? 255) > 2);
    positions.push(about.lon, about.lat, value == null ? 0 : height(value, about));
    colors.push(...(tint ? [tint[0], tint[1], tint[2], tint[3] ?? 255] : [0, 0, 0, 0]));
  }
  for (let y = 0; y < rows - 1; y++) for (let x = 0; x < columns - 1; x++) {
    const a = y * columns + x, b = a + 1, c = a + columns, d = c + 1;
    if (known[a] || known[b] || known[c] || known[d]) triangles.push(a, b, d, a, d, c);
  }
  if (!triangles.length) throw new Error("Nothing of this field has a color, so there is no landscape to draw.");
  return { positions, triangles, colors, lit: true };
}

/** Many points as a field of how many lie around each spot, or of the sum of weight(row). The grid also has `most`, its highest value. */
function density(points, { radius_km: far = 100, weight = null, cells = 240, bbox = null } = {}) {
  const spots = points.map((one) => (Array.isArray(one) ? { lon: one[0], lat: one[1], one } : { lon: one.lon, lat: one.lat, one })).filter((one) => Number.isFinite(one.lon) && Number.isFinite(one.lat));
  if (!spots.length) throw new Error("density needs points with lon and lat.");
  const middle = spots[0].lon, reach = far / 111, near = (lon) => middle + wrap(lon - middle);
  let [west, south, east, north] = bbox ?? spots.reduce((all, { lon, lat }) => [Math.min(all[0], near(lon)), Math.min(all[1], lat), Math.max(all[2], near(lon)), Math.max(all[3], lat)], [Infinity, Infinity, -Infinity, -Infinity]);
  if (!bbox) { const side = 3 * reach / Math.max(0.15, Math.cos(Math.max(Math.abs(south), Math.abs(north)) * RAD)); west -= side; east += side; south = Math.max(-85, south - 3 * reach); north = Math.min(85, north + 3 * reach); }
  if (east <= west) east += 360;
  if (east - west > 359) { west = -180; east = 180; }
  const most = Math.min(600, Math.max(8, cells)), step = Math.max(east - west, north - south) / most, width = Math.max(2, Math.round((east - west) / step)), height = Math.max(2, Math.round((north - south) / step)), values = new Array(width * height).fill(0);
  for (const { lon, lat, one } of spots) {
    const heavy = weight ? Number(weight(one)) || 0 : 1, squeeze = Math.max(0.1, Math.cos(lat * RAD)), x = ((((lon - west) % 360) + 360) % 360) / (east - west) * (width - 1), y = (lat - south) / (north - south) * (height - 1);
    const across = Math.min(width, 3 * reach / squeeze / step), down = 3 * reach / step;
    for (let row = Math.max(0, Math.ceil(y - down)); row <= Math.min(height - 1, y + down); row++) for (let column = Math.max(0, Math.ceil(x - across)); column <= Math.min(width - 1, x + across); column++) {
      const dx = (column - x) * step * squeeze / reach, dy = (row - y) * step / reach;
      values[row * width + column] += heavy * Math.exp(-(dx * dx + dy * dy) / 2);
    }
  }
  return { west, south, east, north, width, height, values, most: values.reduce((all, one) => Math.max(all, one), 0) };
}

// What can be clicked in the frame on the screen now, the last drawn on top. A row opens its card on the map.
let touchable = [], probe = null;
function touch(what, shape, width = 0) {
  if (!what || !shape || touchable.length >= 20000) return;
  touchable.push([what, shape, width]);
}

/** What is at a spot of the screen: { card } of a row, or { facts } the code wrote, and whether it is only a wide area under it. */
function touched(x, y) {
  probe ??= new OffscreenCanvas(17, 17).getContext("2d", { willReadFrequently: true });
  let broad = null;
  for (let at = touchable.length - 1; at >= 0; at--) {
    const [what, shape, width] = touchable[at];
    let hit = false, wide = false;
    if (shape instanceof Path2D) { probe.lineWidth = Math.max(12, width); hit = width ? probe.isPointInStroke(shape, x, y) : probe.isPointInPath(shape, x, y, "evenodd"); wide = !width; }
    else if (Number.isFinite(shape.radius)) hit = Math.hypot(x - shape.x, y - shape.y) <= Math.max(9, shape.radius);
    else { const left = shape.left ?? shape.x, top = shape.top ?? shape.y; hit = x >= left && x <= left + shape.width && y >= top && y <= top + shape.height; }
    if (!hit) continue;
    let told = null;
    if (typeof what.card === "string") told = { card: what.card };
    else { try { told = { facts: JSON.parse(JSON.stringify(what)) }; } catch { continue; } }
    if (!wide) return { exact: told };
    broad ??= told;
  }
  return { broad };
}
/** Whether anything is painted near a spot, so a row the code chose not to draw is not found there. */
function inked(x, y) {
  if (!context || !canvas.width) return false;
  probe ??= new OffscreenCanvas(17, 17).getContext("2d", { willReadFrequently: true });
  probe.clearRect(0, 0, 17, 17);
  probe.drawImage(canvas, x * view.ratio - 8, y * view.ratio - 8, 17, 17, 0, 0, 17, 17);
  return probe.getImageData(0, 0, 17, 17).data.some((value, at) => at % 4 === 3 && value > 20);
}

const flat = (value, make = Float64Array) => (ArrayBuffer.isView(value) ? new make(value) : new make((value ?? []).flat(2)));

/** An OffscreenCanvas or ImageBitmap as something the page can take. The canvas stays usable. */
async function bitmap(image) {
  if (image == null) return null;
  if (typeof image.width !== "number" || image.width > 4096 || image.height > 4096) throw new Error("An image must be an OffscreenCanvas or ImageBitmap of at most 4096 by 4096 pixels.");
  try { return await createImageBitmap(image); } catch { throw new Error("An image has nothing drawn on it yet."); }
}

/** One 3D thing on the globe that the code can change and take away. */
function thing(kind, prepare) {
  return async (spec) => {
    const make = async (from) => { const { args, transfer } = await prepare(from); return { args: { kind, ...args }, transfer }; };
    let { args, transfer } = await make(spec);
    const id = await call("add", args, transfer);
    return Object.freeze({
      async update(change) { spec = { ...spec, ...change }; ({ args, transfer } = await make(spec)); await call("update", { id, ...args }, transfer); },
      remove: () => call("take", { id }),
    });
  };
}

const map = Object.freeze({
  /** Every row of a result, with all its fields and lon, lat and height. `live`: what moves keeps moving, in the same row objects. */
  async rows(result, { live = false } = {}) {
    const rows = await call("rows", { result, live });
    if (live) tracked.set(result, rows);
    (given.get(result) ?? given.set(result, []).get(result)).push({ rows, first: rows.map(({ lon, lat }) => [lon, lat]) });
    return rows;
  },
  /** Where a named place is, and the border of one that has it. */
  place: (name) => call("place", { name }),
  border: (name) => call("border", { name }),
  /** The way a flight, ship or satellite of a result has come and where it is going: { been, ahead }, each a list of [lon, lat, height]. */
  async track(row) {
    const found = await call("track", { layer: row.layer, icao_address: row.icao_address, norad_id: row.norad_id, mmsi: row.mmsi, title: row.title, lon: row.lon, lat: row.lat, height: row.height, to: [row.to_lon, row.to_lat], from: [row.from_lon, row.from_lat] });
    // Only its end is known: the shortest way there, at its height until the descent of the last 200 km.
    if (found.ahead.length === 2) { const up = found.ahead[0][2], end = found.ahead[1]; found.ahead = path(found.ahead, { step: 60 }).map((spot) => [spot[0], spot[1], up * Math.min(1, apart(spot, end) * 6371 / 200)]); }
    return found;
  },
  path, along, shade, relief, density, sample,
  /** One of the map's finding tools, such as query_data. */
  tool: (name, args = {}) => call("tool", { name, args }),
  /** Draw on the canvas over the map: again whenever the map moves, and `fps` times a second for animation. */
  frame(draw, { fps = 0, webgl = false } = {}) {
    if (typeof draw !== "function") throw new Error("map.frame takes a function.");
    if (context && gl !== webgl) throw new Error("The canvas is already used the other way: choose 2D or WebGL once.");
    if (!context) {
      gl = webgl;
      context = webgl ? canvas.getContext("webgl2", { premultipliedAlpha: true, preserveDrawingBuffer: true }) : canvas.getContext("2d");
      if (!context) throw new Error("This browser cannot give the code that canvas.");
    }
    painter = draw;
    send({ type: "framing", fps: Math.min(60, Math.max(0, Number(fps) || 0)) });
  },
  canvas: (width, height, draw) => { const made = new OffscreenCanvas(Math.min(4096, Math.max(1, width)), Math.min(4096, Math.max(1, height))); if (draw) draw(made.getContext("2d"), made); return made; },
  mesh: thing("mesh", async ({ positions, triangles, colors, color, image, uv, lit = false, seeThrough = false }) => {
    const args = { positions: flat(positions), triangles: flat(triangles, Uint32Array), colors: colors ? flat(colors, Uint8ClampedArray) : null, color, uv: uv ? flat(uv, Float32Array) : null, lit, seeThrough, image: await bitmap(image) };
    return { args, transfer: [args.positions.buffer, args.triangles.buffer, args.colors?.buffer, args.uv?.buffer, args.image].filter(Boolean) };
  }),
  lines: thing("lines", async (spec) => ({ args: { lines: (Array.isArray(spec) ? spec : spec.lines ?? Object.values(spec)).map(({ points, color, width, glow, arrow }) => ({ points: flat(points.map(([lon, lat, height]) => [lon, lat, height ?? NaN])), color, width, glow, arrow })) }, transfer: [] })),
  sprites: thing("sprites", async (spec) => {
    const all = Array.isArray(spec) ? spec : spec.sprites ?? Object.values(spec), images = [...new Set(all.map((one) => one.image))];
    if (images.length > 256) throw new Error("Use at most 256 different images; many sprites can share one.");
    const pictures = await Promise.all(images.map(bitmap)), card = cardAt(), index = new Map(images.map((image, at) => [image, at]));
    return { args: { images: pictures, sprites: all.map(({ lon, lat, height, image, size, rotate, color }) => ({ card: card(lon, lat), lon, lat, height, image: index.get(image), size, rotate, color })) }, transfer: pictures.filter(Boolean) };
  }),
  ground: thing("ground", async ({ bbox, image, opacity }) => { const picture = await bitmap(image); return { args: { bbox, opacity, image: picture }, transfer: [picture] }; }),
  area: thing("area", async ({ geometry, bbox, color, height, base }) => ({ args: { geometry: geometry?.geometry ?? geometry, bbox, color, height, base }, transfer: [] })),
  /** "click" or "move": hears { x, y, lon, lat }. */
  on(what, listener) { if (!handlers[what]) throw new Error('map.on takes "click" or "move".'); handlers[what].push(listener); send({ type: "listening", what }); },
  redraw: () => send({ type: "redraw" }),
  xyz,
  project: (lon, lat, height) => project(lon, lat, height),
  // The page looks up 5,000 at a time, so that a long list does not hold up the globe.
  async heights(points) {
    if (!Array.isArray(points)) throw new Error("map.heights takes a list of [lon, lat] pairs.");
    const all = [];
    for (let from = 0; from < points.length; from += 5000) for (const one of await call("heights", { points: points.slice(from, from + 5000) })) all.push(one);
    return all;
  },
  get view() { return view && { width: view.width, height: view.height, lon: view.lon, lat: view.lat, altitude: view.altitude, heading: view.heading, pitch: view.pitch, calm: view.calm, free: view.free, panels: view.panels, names: view.names }; },
});

const say = (...words) => {
  if (++logs > 60) return;
  send({ type: "log", text: words.map((word) => { if (typeof word === "string") return word; try { return JSON.stringify(word); } catch { return String(word); } }).join(" ").slice(0, 1000) });
};
const told = Object.freeze({ log: say, info: say, warn: say, error: say, debug: say });

const LINES_ABOVE = 3; // of the function the code is wrapped in
function explain(error) {
  const line = Number(/(?:<anonymous>|Function|anonymous):(\d+)(?::\d+)?\)?/.exec(String(error?.stack ?? "").split("\n").slice(1).join("\n"))?.[1]);
  return `${error?.name ?? "Error"}: ${error?.message ?? error}${line > LINES_ABOVE ? ` (line ${line - LINES_ABOVE})` : ""}`;
}
const failed = (error) => { painter = null; send({ type: "failed", message: explain(error) }); };
self.addEventListener("unhandledrejection", (event) => { event.preventDefault(); failed(event.reason); });

/** How much of the canvas has anything on it, 0 to 1, so an app that cannot see the map knows whether it drew. */
function painted() {
  const small = new OffscreenCanvas(96, 60), ink = small.getContext("2d", { willReadFrequently: true });
  ink.drawImage(canvas, 0, 0, 96, 60);
  const { data } = ink.getImageData(0, 0, 96, 60);
  let some = 0;
  for (let at = 3; at < data.length; at += 4) if (data[at] > 2) some++;
  return some / (data.length / 4);
}

function paint(data) {
  view = data.view;
  leaveOut(data.gone);
  touchable = [];
  if (tiles !== data.tiles) tiles = data.tiles; // finer ground may have arrived, so heights are asked again
  if (painter) {
    const wide = Math.round(view.width * view.ratio), tall = Math.round(view.height * view.ratio);
    if (canvas.width !== wide || canvas.height !== tall) { canvas.width = wide; canvas.height = tall; }
    const about = { width: view.width, height: view.height, time: data.time, dt: last ? data.time - last : 0, project, trace, spread, facing, touch, selected: view.selected ?? null, map, view: map.view, calm: view.calm };
    last = data.time;
    try {
      if (gl) painter({ ...about, gl: context, canvas, matrix: view.matrix, eye: view.eye });
      else {
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.globalAlpha = 1;
        context.globalCompositeOperation = "source-over";
        context.clearRect(0, 0, wide, tall);
        context.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
        painter({ ...about, ctx: context });
      }
    } catch (error) { failed(error); }
  }
}

function frame(data) {
  paint(data);
  let part = null;
  if (painter && data.measure) { try { part = painted(); } catch { part = null; } }
  const ask = [...missing.values()];
  missing.clear();
  send({ type: "drawn", part, ask });
}

const AsyncFunction = (async () => {}).constructor;

self.addEventListener("message", async (event) => {
  event.stopImmediatePropagation();
  const { data } = event;
  if (data.type === "reply") {
    const one = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) one?.reject(new Error(data.error)); else one?.resolve(data.value);
  } else if (data.type === "frame") frame(data);
  else if (data.type === "snapshot") {
    let image = null;
    if (painter) { paint(data); try { const copy = new OffscreenCanvas(canvas.width, canvas.height); copy.getContext("2d").drawImage(canvas, 0, 0); image = copy.transferToImageBitmap(); } catch { /* nothing on it yet */ } }
    send({ type: "snapshot", image }, image ? [image] : []);
  }
  else if (data.type === "pick") {
    let found = {};
    try { found = { ...touched(data.x, data.y), ink: inked(data.x, data.y), chosen: touchable.length > 0 }; } catch { /* nothing there */ }
    send({ type: "picked", id: data.id, found });
  } else if (data.type === "ping") send({ type: "pong" });
  else if (data.type === "heights") {
    if (heights.size > 20000) heights.clear();
    data.points.forEach(([lon, lat], at) => { if (data.heights[at] != null) heights.set(`${lon.toFixed(4)},${lat.toFixed(4)}`, { height: data.heights[at], tiles: data.tiles }); });
  } else if (data.type === "moved") {
    const rows = tracked.get(data.result) ?? [];
    rows.forEach((row, at) => { if (Number.isFinite(data.spots[at * 3])) { row.lon = data.spots[at * 3]; row.lat = data.spots[at * 3 + 1]; row.height = data.spots[at * 3 + 2]; } });
  } else if (data.type === "pointer") {
    for (const listener of handlers[data.what]) { try { await listener(data.at); } catch (error) { failed(error); } }
  } else if (data.type === "run" && !reported) {
    reported = true;
    ({ canvas, view } = data);
    try {
      const value = await new AsyncFunction("map", "console", `"use strict";\n${data.code}\n`)(map, told);
      let plain; // only plain data leaves: functions, cycles and the like become text
      try { plain = value === undefined ? null : JSON.parse(JSON.stringify(value)); } catch { plain = String(value); }
      send({ type: "done", value: plain });
    } catch (error) { failed(error); }
  }
});
