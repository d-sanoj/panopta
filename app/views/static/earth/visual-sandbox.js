// Where a connected AI app's own JavaScript runs, to draw whatever it likes on the map (visuals.js is the page's side).
//
// It is a Web Worker: the code has a transparent canvas over the whole map, real 3D geometry on the globe, the rows of
// its results and the pointer. It has no page, no keys, no storage and no files. The server sends it from
// /api/v1/live/sandbox.js, put together from sandbox/parts.json: lock.js, geo.js, this file, then kit.js and the building
// blocks (blocks-*.js), which add themselves to map. A policy blocks every request and import. It draws in its own
// thread, so code that hangs never freezes the map.

const waiting = new Map(), handlers = { click: [], move: [] }, tracked = new Map(), heights = new Map(), missing = new Map();
let next = 0, logs = 0, canvas = null, view = null, context = null, gl = false, last = 0, reported = false, tiles = -1;

// Everything that draws on the canvas, from the ground up: the code's own frame and each building block is one painter.
const ORDER = { field: 0, area: 1, path: 2, flow: 3, things: 4, words: 5 };
const painters = [];
let made = 0, pace = -1;
const own = [], MOST_FRAMES = 12; // the frames of the code itself, the oldest first
/** Take the canvas for drawing in 2D or WebGL. It can be only one of them. */
function open(webgl) {
  if (context && gl !== webgl) throw new Error("The canvas is already used the other way: choose 2D or WebGL once. Building blocks that draw on the canvas need 2D.");
  if (context) return;
  gl = webgl;
  context = webgl ? canvas.getContext("webgl2", { premultipliedAlpha: true, preserveDrawingBuffer: true }) : canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot give the code that canvas.");
}
/** Ask the page for as many frames a second as the busiest painter needs. A picture that stands still costs nothing. */
function setPace() {
  const wanted = Math.min(60, Math.max(0, ...painters.map((one) => one.fps)));
  if (wanted === pace) { send({ type: "redraw" }); return; }
  pace = wanted;
  send({ type: "framing", fps: wanted });
}
/** Add a painter to the canvas. `layer` says how high it lies; `rows` are the things it stands for. */
function onCanvas(layer, draw, { fps = 0, rows = null, webgl = false } = {}) {
  if (!(layer in ORDER)) throw new Error(`There is no layer "${layer}". There are: ${Object.keys(ORDER).join(", ")}.`);
  open(webgl);
  const one = { rank: ORDER[layer], serial: ++made, draw, fps: Math.min(60, Math.max(0, Number(fps) || 0)), rows };
  painters.push(one);
  painters.sort((a, b) => a.rank - b.rank || a.serial - b.serial);
  setPace();
  return {
    get fps() { return one.fps; },
    set fps(value) { if (one.fps !== value) { one.fps = value; setPace(); } },
    set rows(value) { one.rows = value; },
    remove() { const at = painters.indexOf(one); if (at >= 0) { painters.splice(at, 1); setPace(); } },
  };
}

// What the drawing really shows, for the check that nothing is missing: rows a painter or a 3D thing stands for, and rows
// that were given a touch while it was measured.
const standing = new Set(), placed = new Map(); // 3D things by their number, with what they were made from
const owners = new WeakMap(); // the shape of a row, or its coordinates → the row's card
let counting = null, labels = { asked: 0, hidden: [] };
// The rows a field was counted from, by the field, its values, or a landscape or picture made of it. Such a field is 0 where there
// is nothing, and whatever shows it shows all of its rows.
const counted = new WeakMap();
const countedIn = (grid) => counted.get(grid) ?? (grid?.values && typeof grid.values === "object" ? counted.get(grid.values) : undefined);
/** What a field shows: the rows it was counted from, or the row it came with. */
const behind = (grid) => { const card = [grid, grid?.values, grid?.u].map((one) => (one && typeof one === "object" ? owners.get(one) : null)).find(Boolean); return countedIn(grid) ?? (card ? [{ card }] : null); };
/** A block draws this field: the row it came from is on the map, though no single spot of it can be clicked. */
function standField(grid) { const rows = behind(grid); if (rows) stand(rows); }
/** Say that something other than the canvas (a mesh, a field) stands for these rows. Gives a function that takes it back. */
function stand(rows) { const one = { rows }; standing.add(one); return () => standing.delete(one); }

// Parts of the canvas the person can take hold of or press, such as the line of a comparison. Told anew by every frame.
let grips = [], gripsSaid = "";
/** Within a frame: a box that can be dragged or pressed. `listen({ phase, x, y, lon, lat })` hears "start", "move", "end" and "press". */
function grip(id, { left, top, width, height }, listen, cursor = "grab") { grips.push({ id: String(id), box: [left, top, left + width, top + height], listen, cursor }); }
/** Within a frame: a box that lies over the map like a panel. Place names keep off it, and a press on it stays there. */
function cover(id, box) { grips.push({ id: String(id), box: box.map(Math.round), listen: () => {}, cursor: "default", covers: true }); }

/** Something the page does or knows. */
function call(name, args, transfer = []) {
  const id = ++next;
  return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); send({ type: "call", id, name, args }, transfer); });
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
  if (counting) { const card = shape.card ?? owners.get(shape); if (typeof card === "string") counting.add(card); }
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
  return boxes.map(({ x, y, width, height, gap = 10, text = "" }) => {
    if (![x, y, width, height].every(Number.isFinite)) return null;
    if (x < west - width || x > east + width || y < north - height || y > south + height) return null;
    for (const off of [gap, gap + 22, gap + 46]) for (const [left, top] of around(x, y, width, height, off)) {
      if (left < west || top < north || left + width > east || top + height > south) continue;
      if (taken.some((one) => left < one[2] + 4 && left + width > one[0] - 4 && top < one[3] + 3 && top + height > one[1] - 3)) continue;
      taken.push([left, top, left + width, top + height]);
      labels.asked++;
      return { left, top, away: off > gap };
    }
    if (x >= west && x <= east && y >= north && y <= south) { labels.asked++; if (labels.hidden.length < 20) labels.hidden.push(String(text).slice(0, 60)); }
    return null;
  });
}

/** A color the code gave, as [red, green, blue, alpha]. A CSS color will do too. Anything else is said: read as numbers it would be black. */
function paintOf(color, who) {
  if (color == null || color === false) return null;
  const parts = typeof color === "string" ? rgbaOf(color) : color;
  if (![parts[0], parts[1], parts[2], parts[3] ?? 255].every(Number.isFinite)) {
    let gave; try { gave = JSON.stringify(color); } catch { gave = String(color); }
    throw new Error(`${who} gave ${String(gave).slice(0, 60)}, which is not a color. Give [red, green, blue, alpha], each 0 to 255, or a CSS color. map.ramp("heat") gives a CSS color: hand it on as it is, or take map.rgba(color) for its numbers.`);
  }
  return parts;
}

/** A field as a smooth picture for map.ground: paint(value, { lon, lat, edge }) gives [red, green, blue, alpha], 0 to 255. edge goes from 0 at the border of the grid to 1 inside. */
function shade(grid, paint, { size = 640 } = {}) {
  checkGrid(grid);
  if (typeof paint !== "function") throw new Error("map.shade(grid, paint) takes a function: (value, { lon, lat, edge }) => [red, green, blue, alpha].");
  const wide = eastOf(grid) - grid.west, tall = grid.north - grid.south, most = Math.min(2048, Math.max(32, size)), width = Math.round(wide >= tall ? most : Math.max(2, most * wide / tall)), height = Math.round(wide >= tall ? Math.max(2, most * tall / wide) : most);
  const image = new OffscreenCanvas(width, height), ink = image.getContext("2d"), sheet = ink.createImageData(width, height);
  for (let y = 0, at = 0; y < height; y++) for (let x = 0; x < width; x++, at += 4) {
    const u = x / (width - 1), v = 1 - y / (height - 1), value = between(grid, u * (grid.width - 1), v * (grid.height - 1));
    if (value == null) continue;
    const color = paintOf(paint(value, { lon: grid.west + u * wide, lat: grid.south + v * tall, edge: Math.min(1, Math.min(u, v, 1 - u, 1 - v) * 8) }), "The paint function of map.shade");
    if (color) { sheet.data[at] = color[0]; sheet.data[at + 1] = color[1]; sheet.data[at + 2] = color[2]; sheet.data[at + 3] = color[3] ?? 255; }
  }
  ink.putImageData(sheet, 0, 0);
  if (behind(grid)) counted.set(image, behind(grid));
  return { bbox: [wrap(grid.west), grid.south, wrap(grid.east) === -180 ? 180 : wrap(grid.east), grid.north], image };
}

/**
 * A field as a landscape for map.mesh: height(value, about) in meters and color(value, about) as [red, green, blue, alpha].
 * It is a body: what is nearly solid is made solid, or its far side would show through. Where a counted field has next to
 * nothing the map stays clear, instead of lying under a floor of the weakest color.
 */
function relief(grid, { height, color, detail = 150 } = {}) {
  checkGrid(grid);
  if (typeof height !== "function" || typeof color !== "function") throw new Error("map.relief(grid, { height, color }) takes two functions: height: (value) => meters, color: (value) => [red, green, blue, alpha]. For a finished landscape use map.landscape(grid, { height_km, ramp }).");
  const wide = eastOf(grid) - grid.west, tall = grid.north - grid.south, columns = Math.round(Math.min(300, detail) * Math.min(1, wide / tall)) + 2, rows = Math.round(Math.min(300, detail) * Math.min(1, tall / wide)) + 2;
  const positions = [], colors = [], triangles = [], known = [], rows0 = countedIn(grid), top = rows0 ? grid.values.reduce((all, one) => (one > all ? one : all), 0) : 0;
  // Between its corners a triangle is flat and dips under the round Earth: wide ones are lifted by as much.
  const cell = Math.hypot(wide / (columns - 1), tall / (rows - 1)), lift = cell > 0.7 ? RADII[0] * (1 - Math.cos(cell * RAD / 2)) : 0;
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
    const u = x / (columns - 1), v = y / (rows - 1), value = between(grid, u * (grid.width - 1), v * (grid.height - 1)), about = { lon: grid.west + u * wide, lat: grid.south + v * tall, edge: Math.min(1, Math.min(u, v, 1 - u, 1 - v) * 8) };
    const tint = value == null ? null : paintOf(color(value, about), "The color function of map.relief"), up = value == null ? 0 : Number(height(value, about)), full = tint?.[3] ?? 255;
    if (!Number.isFinite(up)) throw new Error(`The height function of map.relief gave ${up} for the value ${value}. Give meters.`);
    const alpha = tint ? (full >= 180 ? 255 : full) * (top > 0 ? ease(value / top * 14) : 1) : 0;
    known.push(alpha > 2);
    positions.push(about.lon, about.lat, up + lift);
    colors.push(...(tint ? [tint[0], tint[1], tint[2], alpha] : [0, 0, 0, 0]));
  }
  for (let y = 0; y < rows - 1; y++) for (let x = 0; x < columns - 1; x++) {
    const a = y * columns + x, b = a + 1, c = a + columns, d = c + 1;
    if (known[a] || known[b] || known[c] || known[d]) triangles.push(a, b, d, a, d, c);
  }
  if (!triangles.length) throw new Error("Nothing of this field has a color, so there is no landscape to draw.");
  if (behind(grid)) counted.set(positions, behind(grid));
  return { positions, triangles, colors, lit: true };
}

// What can be clicked in the frame on the screen now, the last drawn on top. A row opens its card on the map.
let touchable = [], probe = null;
function touch(what, shape, width = 0) {
  if (!what || !shape) return;
  if (counting && what.card) counting.add(what.card);
  if (touchable.length >= 20000) return;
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

/** The colors of a mesh, four numbers a corner, or one CSS color or [red, green, blue, alpha] a corner. */
function tintsOf(colors) {
  if (ArrayBuffer.isView(colors)) return new Uint8ClampedArray(colors);
  if (!Array.isArray(colors)) throw new Error("colors is a list: red, green, blue and alpha, 0 to 255, for each corner.");
  const all = typeof colors[0] === "string" || Array.isArray(colors[0]) ? colors.flatMap((one) => { const [r, g, b, a = 255] = paintOf(one, "colors") ?? [0, 0, 0, 0]; return [r, g, b, a]; }) : colors;
  const wrong = all.findIndex((one) => !Number.isFinite(one));
  if (wrong >= 0) throw new Error(`colors holds ${JSON.stringify(all[wrong]) ?? all[wrong]} at place ${wrong}, which is not a number. Give red, green, blue and alpha, 0 to 255, for each corner. map.rgba(color) gives them for a CSS color.`);
  return new Uint8ClampedArray(all);
}

/** An OffscreenCanvas or ImageBitmap as something the page can take. The canvas stays usable. */
async function bitmap(image) {
  if (image == null) return null;
  if (typeof image.width !== "number" || image.width > 4096 || image.height > 4096) throw new Error("An image must be an OffscreenCanvas or ImageBitmap of at most 4096 by 4096 pixels.");
  try { return await createImageBitmap(image); } catch { throw new Error("An image has nothing drawn on it yet."); }
}

/** Many things given as a list, under their name, or as an update of a list. */
function listOf(spec, name) {
  const all = Array.isArray(spec) ? spec : spec?.[name] ?? (spec && typeof spec === "object" ? Object.values(spec) : null);
  if (!Array.isArray(all)) throw new Error(`map.${name} takes a list, such as map.${name}([{ ... }]).`);
  return all;
}

/** One 3D thing on the globe that the code can change and take away. */
function thing(kind, prepare) {
  return async (spec) => {
    const make = async (from) => { const { args, transfer } = await prepare(from); return { args: { kind, ...args }, transfer }; };
    let { args, transfer } = await make(spec);
    const id = await call("add", args, transfer);
    placed.set(id, { kind, spec });
    return Object.freeze({
      async update(change) { spec = Array.isArray(change) ? change : { ...(Array.isArray(spec) ? {} : spec), ...change }; ({ args, transfer } = await make(spec)); await call("update", { id, ...args }, transfer); placed.set(id, { kind, spec }); },
      remove: () => { placed.delete(id); return call("take", { id }); },
    });
  };
}

const map = {
  /** Every row of a result, with all its fields and lon, lat and height. `live`: what moves keeps moving, in the same row objects. */
  async rows(result, { live = false } = {}) {
    const rows = await call("rows", { result, live });
    if (live) tracked.set(result, rows);
    for (const { geometry, grid, card } of rows) if (typeof card === "string") {
      if (geometry) { owners.set(geometry, card); if (geometry.coordinates) owners.set(geometry.coordinates, card); }
      if (grid) for (const field of [grid, grid.values, grid.u]) if (field && typeof field === "object") owners.set(field, card);
    }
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
  path, along, shade, relief, sample,
  density(points, options) {
    if (!Array.isArray(points)) throw new Error('map.density takes rows or [lon, lat] pairs, such as map.density(await map.rows("r1"), { radius_km: 100 }).');
    const grid = density(points, options ?? {});
    counted.set(grid, points);
    counted.set(grid.values, points);
    return grid;
  },
  /** The height of the ground over an area as a grid, in meters, also where the person has not looked yet. */
  terrain: ({ bbox, cells = 96 }) => call("terrain", { bbox, cells }),
  /** One of the map's finding tools, such as query_data. */
  tool: (name, args = {}) => call("tool", { name, args }),
  /** Draw on the canvas over the map: again whenever the map moves, and `fps` times a second for animation. Each frame is a
   *  picture of its own that lies among the building blocks at `layer`, so land can glow under moving things and words stand on
   *  top. Gives { remove() }. Code that adds a new one at every click would never stop, so beyond twelve the oldest goes. */
  frame(draw, { fps = 0, webgl = false, layer = "things" } = {}) {
    if (typeof draw !== "function") throw new Error("map.frame takes a function.");
    const added = onCanvas(layer, draw, { fps, webgl }), one = { remove() { const at = own.indexOf(one); if (at >= 0) own.splice(at, 1); added.remove(); } };
    own.push(one);
    if (own.length > MOST_FRAMES) own[0].remove();
    return one;
  },
  /** Rows that a mesh, an area or a field of your own stands for, so that nothing counts as missing. */
  shows: (rows) => { stand([rows].flat()); },
  canvas: (width, height, draw) => { const made = new OffscreenCanvas(Math.min(4096, Math.max(1, width)), Math.min(4096, Math.max(1, height))); if (draw) draw(made.getContext("2d"), made); return made; },
  mesh: thing("mesh", async ({ positions, triangles, colors, color, image, uv, lit = false, seeThrough = false }) => {
    const args = { positions: flat(positions), triangles: flat(triangles, Uint32Array), colors: colors ? tintsOf(colors) : null, color, uv: uv ? flat(uv, Float32Array) : null, lit, seeThrough, image: await bitmap(image) };
    return { args, transfer: [args.positions.buffer, args.triangles.buffer, args.colors?.buffer, args.uv?.buffer, args.image].filter(Boolean) };
  }),
  lines: thing("lines", async (spec) => ({ args: { lines: listOf(spec, "lines").map((one, at) => {
    const { points, color, width, glow, arrow } = one ?? {};
    if (!Array.isArray(points) && !ArrayBuffer.isView(points)) throw new Error(`Line ${at + 1} has no points. A line is { points: [[lon, lat, height], ...], color, width, glow, arrow }${one && typeof one === "object" ? `, and this one has ${Object.keys(one).join(", ") || "nothing"}` : ""}.`);
    const lost = pairs(points).findIndex((spot) => !Number.isFinite(spot[0]) || !Number.isFinite(spot[1]));
    if (lost >= 0) throw new Error(`Point ${lost + 1} of line ${at + 1} has no place. A point is [lon, lat, height], each a number.`);
    return { points: flat(pairs(points).map(([lon, lat, height]) => [lon, lat, height ?? NaN])), color, width, glow, arrow };
  }) }, transfer: [] })),
  sprites: thing("sprites", async (spec) => {
    const all = listOf(spec, "sprites"), images = [...new Set(all.map((one) => one.image))];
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
  /** A named ramp or a list of colors as a function: a share from 0 to 1 gives a CSS color. */
  ramp: (colors = "heat") => { const at = rampAt(colors); return (share) => cssOf(at(share)); },
  /** Any CSS color as [red, green, blue, alpha], each 0 to 255. */
  rgba: (color) => [...paintOf(color ?? "", "map.rgba")],
  project: (lon, lat, height) => project(lon, lat, height),
  // The page looks up 5,000 at a time, so that a long list does not hold up the globe.
  async heights(points) {
    if (!Array.isArray(points)) throw new Error("map.heights takes a list of [lon, lat] pairs.");
    const all = [];
    for (let from = 0; from < points.length; from += 5000) for (const one of await call("heights", { points: points.slice(from, from + 5000) })) all.push(one);
    return all;
  },
  get view() { return view && { width: view.width, height: view.height, lon: view.lon, lat: view.lat, altitude: view.altitude, heading: view.heading, pitch: view.pitch, calm: view.calm, free: view.free, panels: view.panels, names: view.names }; },
};
/**
 * What the code has begun and not waited for. A block or a 3D thing takes a moment, and code that forgets its `await` would
 * be over before anything is drawn. The answer waits for it, and hears of its mistakes like of any other.
 */
let begun = 0, starts = 0, broken = false;
const pending = (name, make) => async (...args) => { begun++; starts++; try { return await make(...args); } catch (error) { throw plainly(name, error); } finally { begun--; } };
const checked = (name, make) => (...args) => { try { return make(...args); } catch (error) { throw plainly(name, error); } };
/** What each function takes, for whoever gave it something else. A block tells its own options (kit.js). */
const TAKES = {
  rows: '"r1", the id of a result', place: 'the name of a place, such as "Tokyo"', border: 'the name of a country, state or city, such as "Texas"', track: 'a row of a result: a flight, ship or satellite',
  terrain: "{ bbox: [west, south, east, north], cells }", tool: '"query_data", { ... }', heights: "[[lon, lat], ...]", path: "[[lon, lat], ...] or rows, { height, step }", along: "a path of map.path, and a share from 0 to 1",
  shade: "a grid, and (value, { lon, lat, edge }) => [red, green, blue, alpha]", relief: "a grid, { height: (value) => meters, color: (value) => [red, green, blue, alpha] }", sample: "a grid, lon, lat", density: "rows or [[lon, lat], ...], { radius_km, weight: (row) => number }",
  mesh: "{ positions: [lon, lat, height, ...], triangles: [0, 1, 2, ...], colors: [red, green, blue, alpha, ...] }", lines: "[{ points: [[lon, lat, height], ...], color, width }, ...]", sprites: "[{ lon, lat, height, image, size }, ...]",
  ground: "{ bbox: [west, south, east, north], image, opacity }", area: '{ geometry, color, height }, where geometry is that of (await map.border("Texas"))', canvas: "a width, a height, and (ctx) => { ... } that draws", frame: "({ ctx, project, ... }) => { ... }, { fps }", ramp: '"heat", "cool", "split", "kinds" or a list of colors',
  rgba: 'a CSS color, such as "#ff8c00"', xyz: "lon, lat, height", project: "lon, lat, height", shows: "rows, and the thing that stands for them", unshows: "rows", on: '"click" or "move", and a function',
};
/** An error from inside one of the functions says what JavaScript could not do. Whoever called it needs to know what to give instead. */
function plainly(name, error) {
  if (!(error instanceof TypeError || error instanceof RangeError) || error.told) return error;
  const said = new Error(`map.${name} could not use what it was given (${error.message}). It takes ${TAKES[name] ?? "the rows of a result, or its id such as \"r1\", and then its options in braces"}.`);
  return Object.assign(said, { told: true, stack: error.stack });
}
async function settled() {
  const until = performance.now() + 20000, before = starts, later = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  // Twice in a row, for one thing may begin the next. Code that never stops beginning things is animating, and is not waited for.
  for (let still = 0; still < 2 && !broken && performance.now() < until && starts - before < 400;) { await later(begun ? 10 : 0); still = begun ? 0 : still + 1; }
}

/** A building block: map[name]. It goes into map before the code runs, which gets it frozen. */
const BLOCKS = new Set();
function block(name, make) { if (name in map) throw new Error(`map.${name} is there twice.`); map[name] = make; BLOCKS.add(name); }

const say = (...words) => {
  if (++logs > 60) return;
  send({ type: "log", text: words.map((word) => { if (typeof word === "string") return word; try { return JSON.stringify(word); } catch { return String(word); } }).join(" ").slice(0, 1000) });
};
const listener = Object.freeze({ log: say, info: say, warn: say, error: say, debug: say });

const LINES_ABOVE = 3; // of the function the code is wrapped in
function explain(error) {
  const line = Number(/(?:<anonymous>|Function|anonymous):(\d+)(?::\d+)?\)?/.exec(String(error?.stack ?? "").split("\n").slice(1).join("\n"))?.[1]);
  return `${error?.name ?? "Error"}: ${error?.message ?? error}${line > LINES_ABOVE ? ` (line ${line - LINES_ABOVE})` : ""}`;
}
const failed = (error) => { broken = true; painters.length = 0; send({ type: "failed", message: explain(error) }); };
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
  view = { ...data.view, panels: [...data.view.panels ?? []] }; // blocks add their own plates to the panels, for this frame only
  leaveOut(data.gone);
  touchable = [];
  grips = [];
  labels = { asked: 0, hidden: [] };
  if (tiles !== data.tiles) tiles = data.tiles; // finer ground may have arrived, so heights are asked again
  if (!painters.length || !context) { if (context && !gl) { context.setTransform(1, 0, 0, 1, 0, 0); context.clearRect(0, 0, canvas.width, canvas.height); } return; }
  const wide = Math.round(view.width * view.ratio), tall = Math.round(view.height * view.ratio);
  if (canvas.width !== wide || canvas.height !== tall) { canvas.width = wide; canvas.height = tall; }
  const about = { width: view.width, height: view.height, time: data.time, dt: last ? Math.max(0, data.time - last) : 0, project, trace, spread, facing, touch, grip, selected: view.selected ?? null, map, view: map.view, calm: view.calm };
  last = data.time;
  try {
    if (gl) { for (const one of painters) one.draw({ ...about, gl: context, canvas, matrix: view.matrix, eye: view.eye }); return; }
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, wide, tall);
    for (const one of [...painters]) {
      context.save();
      context.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
      try { one.draw({ ...about, ctx: context }); } finally { context.restore(); }
    }
  } catch (error) { failed(error); }
}

/**
 * Say that the map itself now reads the canvas back. That waits for the graphics card, which a busy globe or a computer
 * without one can hold up for seconds; the page then does not take the silence for an endless loop in the app's code.
 */
function reading() { send({ type: "reading" }); }
/** The reading back is over: the app's own code runs again, under the usual watch. */
function heard() { send({ type: "pong" }); }

/** Wait until what was drawn is really on the canvas: reading one spot of a small copy makes the browser finish it. */
function flush() { probe ??= new OffscreenCanvas(17, 17).getContext("2d", { willReadFrequently: true }); probe.drawImage(canvas, 0, 0, 1, 1); probe.getImageData(0, 0, 1, 1); }

/** The rows that stand on the globe as sprites, lines or areas, known by their place or their shape. */
function cardsOnGlobe() {
  const cards = new Set(), spots = new Map();
  for (const { kind, spec } of placed.values()) {
    if (kind === "sprites") {
      if (!spots.size) for (const sets of given.values()) for (const { rows, first } of sets) rows.forEach((row, at) => { for (const [lon, lat] of [first[at], [row.lon, row.lat]]) { const key = `${lon},${lat}`; (spots.get(key) ?? spots.set(key, []).get(key)).push(row.card); } });
      for (const { lon, lat } of listOf(spec, "sprites")) for (const card of spots.get(`${lon},${lat}`) ?? []) cards.add(card);
    } else if (kind === "mesh" || kind === "ground") { for (const row of counted.get(kind === "mesh" ? spec.positions : spec.image) ?? []) if (row?.card) cards.add(row.card); }
    else if (kind === "lines") for (const { points } of listOf(spec, "lines")) { const card = points && typeof points === "object" ? owners.get(points) : null; if (card) cards.add(card); }
    else if (kind === "area") { const card = spec.geometry?.card ?? owners.get(spec.geometry); if (card) cards.add(card); }
  }
  return cards;
}

/**
 * What the drawing really does, measured without moving the person's map: which rows it shows from every side of the Earth,
 * the names that found no room, and how long a frame takes while the view turns.
 */
function measure({ now, around, turn, results }) {
  const cards = counting = new Set(), times = [];
  let hidden = { asked: 0, hidden: [] }, part = null;
  try {
    paint(now);
    hidden = labels;
    if (context) { reading(); try { part = painted(); } catch { part = null; } heard(); }
    for (const one of around) paint(one);
    counting = null;
    if (context) for (const one of turn) { const from = performance.now(); paint(one); reading(); flush(); heard(); times.push(performance.now() - from); } // for a page nobody looks at, which has no frames of its own
  } finally { counting = null; paint(now); }
  const add = (rows) => { for (const row of rows ?? []) if (row?.card) cards.add(row.card); };
  for (const card of cardsOnGlobe()) cards.add(card);
  for (const one of standing) add(one.rows);
  for (const one of painters) add(one.rows);
  const drawn = Object.fromEntries((results ?? [...given.keys()]).map((id) => { let count = 0; for (const card of cards) if (card.startsWith(`${id}:`)) count++; return [id, { rows: given.get(id)?.at(-1)?.rows.length ?? null, drawn: count }]; }));
  times.sort((a, b) => a - b);
  return { drawn, labels: { asked: hidden.asked, hidden: hidden.hidden }, part, frame_ms: times.length ? times[Math.floor(times.length * 0.9)] : 0 };
}

function frame(data) {
  paint(data);
  let part = null;
  if (painters.length && data.measure) { reading(); try { part = painted(); } catch { part = null; } }
  const ask = [...missing.values()], held = grips.map(({ id, box, cursor, covers }) => ({ id, box, cursor, ...(covers ? { covers } : {}) })), words = JSON.stringify(held);
  missing.clear();
  send({ type: "drawn", part, ask, ...(words !== gripsSaid ? { grips: held } : {}) });
  gripsSaid = words;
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
    if (context) { paint(data); reading(); try { const copy = new OffscreenCanvas(canvas.width, canvas.height); copy.getContext("2d").drawImage(canvas, 0, 0); image = copy.transferToImageBitmap(); } catch { /* nothing on it yet */ } }
    send({ type: "snapshot", image }, image ? [image] : []);
  }
  else if (data.type === "pick") {
    let found = {};
    try { reading(); found = { ...touched(data.x, data.y), ink: inked(data.x, data.y), chosen: touchable.length > 0 }; } catch { /* nothing there */ }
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
  } else if (data.type === "held") {
    try { await grips.find((one) => one.id === data.id)?.listen(data.at); send({ type: "redraw" }); } catch (error) { failed(error); }
  } else if (data.type === "pace") {
    // One frame of the two seconds a drawing runs before it is judged (visuals.js): the turned view is timed, and what the
    // person sees is painted again before anything reaches the screen.
    let ms = null;
    if (context && painters.length) { const from = performance.now(); paint(data.turned); reading(); try { flush(); } catch { /* nothing on it yet */ } ms = performance.now() - from; heard(); paint(data.now); }
    send({ type: "paced", id: data.id, ms });
  } else if (data.type === "measure") {
    let found = null;
    try { found = measure(data); } catch (error) { found = { error: explain(error) }; }
    send({ type: "measured", id: data.id, found });
  } else if (data.type === "run" && !reported) {
    reported = true;
    ({ canvas, view } = data);
    for (const name of [...BLOCKS, "rows", "place", "border", "track", "terrain", "tool", "heights", "mesh", "lines", "sprites", "ground", "area"]) map[name] = pending(name, map[name]);
    for (const name of ["path", "along", "shade", "relief", "sample", "density", "canvas", "frame", "ramp", "rgba", "xyz", "project", "shows", "unshows", "on"]) map[name] = checked(name, map[name]);
    try {
      const value = await new AsyncFunction("map", "console", `"use strict";\n${data.code}\n`)(Object.freeze(map), listener);
      await settled();
      if (broken) return; // something begun without an await went wrong, and the page has been told
      let plain; // only plain data leaves: functions, cycles and the like become text
      try { plain = value === undefined ? null : JSON.parse(JSON.stringify(value)); } catch { plain = String(value); }
      send({ type: "done", value: plain });
    } catch (error) { failed(error); }
  }
});
