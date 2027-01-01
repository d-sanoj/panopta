// Where a connected AI app's own JavaScript reads, joins and calculates (queries.js is the page's side). It draws nothing.
//
// It is a Web Worker: the code gets `q` with the rows of layers and results, tools for space, tables, numbers and time, and
// `console`. It has no page, no network, no keys and no files. The server sends it from /api/v1/live/query-sandbox.js,
// put together from sandbox/parts.json: lock.js, geo.js, then this file. What it saves is checked again by the page.
//
// Everything here either gives an exact answer or stops with an error that says what to write instead. Numbers that are
// missing, empty or not numbers are left out of every calculation and counted as missing; they are never taken for zero.

const MOST_PAIRS = 1_000_000, MOST_TESTS = 50_000_000, MOST_PIECES = 1_000_000, MOST_PERIODS = 10_000, SHOWN = 6000;
Error.stackTraceLimit = 40; // so that the line of the code is still in the list below many calls of ours

/** An error the app can act on: what was wrong, and what to write instead. `kind` is code, data or limit. */
class Wrong extends Error { constructor(message, tryThis = null, kind = "code") { super(message); this.try_this = tryThis; this.kind = kind; } }

const many = (number) => Number(number).toLocaleString("en-US");
const thenable = (value) => typeof value?.then === "function";
const hidden = (object, values) => { for (const [key, value] of Object.entries(values)) Object.defineProperty(object, key, { value, enumerable: false, configurable: true, writable: true }); return object; };

// --- Talking to the page ----------------------------------------------------------------------------

const waiting = new Map(), unsaved = new Set();
let next = 0, logs = 0, running = false, limits = { out: 25000, logs: 60 };

// A list that was not waited for looks empty to the code, which would go on with nothing. So a use of it says so.
const early = Object.create(Promise.prototype), saidOf = new WeakMap();
for (const name of ["length", "map", "filter", "forEach", "reduce", "slice", "sort", "find", "some", "every", "flatMap", "at", Symbol.iterator, "geometry", "bbox", "lon", "lat", "rows", "result"]) {
  Object.defineProperty(early, name, { get() { throw new Wrong(`${saidOf.get(this)} was used before its answer was there.`, `Put await before ${saidOf.get(this)}, in brackets if you go on with it: (await ${saidOf.get(this)}).`); } });
}
const later = (promise, said) => { saidOf.set(promise, said); return Object.setPrototypeOf(promise, early); };

/** Ask the page for something. An error comes back with the line of the code that asked. */
function call(name, args) {
  const { stack } = new Error();
  return new Promise((resolve, reject) => { waiting.set(++next, { parts: [], resolve, reject: ({ error, try_this: tryThis, kind }) => reject(Object.assign(new Wrong(error, tryThis, kind ?? "data"), { stack })) }); send({ type: "call", id: next, name, args }); });
}
const note = (text) => { if (++logs <= limits.logs) send({ type: "log", text: String(text).slice(0, 1000) }); };

/** A value as plain data people can read: rows without their hidden parts, shapes and grids in a few words, long lists cut. */
function show(value, list = 50, depth = 0) {
  if (value == null || typeof value === "boolean" || typeof value === "string") return value ?? null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "function" || typeof value === "symbol") return "(a function)";
  if (thenable(value)) return "(a Promise: put await before it)";
  if (typeof value.getTime === "function") return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (depth > 6) return "…";
  if (value instanceof Map) return show(Object.fromEntries(value), list, depth);
  if (value instanceof Set || ArrayBuffer.isView(value)) value = [...value];
  if (Array.isArray(value)) return [...value.slice(0, list).map((one) => show(one, list, depth + 1)), ...(value.length > list ? [`… ${many(value.length - list)} more`] : [])];
  if (Array.isArray(value.coordinates) && value.type && value.type !== "Point") return `(${value.type})`;
  if (value.values && value.width && value.height) return `(a grid of ${value.width} x ${value.height})`;
  const out = {};
  for (const key of Object.keys(value)) if (key !== "_row") out[key] = key === "rows" && Array.isArray(value.rows) && value.rows.length === value.count ? `(${many(value.count)} rows)` : show(value[key], list, depth + 1);
  return out;
}
/** What the code returned, with its lists shortened until it fits into the answer. */
function fitted(value) {
  if (value === undefined) return null;
  for (const list of [500, 200, 100, 50, 25, 10, 5, 3, 1]) { const made = show(value, list); if (JSON.stringify(made).length <= SHOWN) return made; }
  return `${JSON.stringify(show(value, 1)).slice(0, SHOWN - 20)}… (cut)`;
}
const say = (...words) => note(words.map((word) => (typeof word === "string" ? word : JSON.stringify(show(word, 20)))).join(" "));
const listener = Object.freeze({ log: say, info: say, warn: say, error: say, debug: say, table: say });

// --- Reading what the code gives ----------------------------------------------------------------------

/** The rows a function was given. One row counts as a list of one. Anything else says what to write. */
function rowsIn(value, who, part = "rows") {
  if (Array.isArray(value)) return value;
  if (thenable(value)) throw new Wrong(`${who} got a Promise for ${part}, not rows.`, `Put await before it: const rows = await q.layer("…"); ${who}(rows, …).`);
  if (typeof value === "string") throw new Wrong(`${who} got the text "${value.slice(0, 40)}" for ${part}, not rows.`, `Read the rows first: const rows = await ${/^r\d+$/.test(value) ? `q.result("${value}")` : `q.layer("${value.slice(0, 40)}")`};`);
  if (value && typeof value === "object" && typeof value[Symbol.iterator] === "function") return [...value];
  if (value && typeof value === "object") return [value];
  throw new Wrong(`${who} needs a list of rows for ${part}, and got ${value === null ? "null" : typeof value}.`, "Give the rows of await q.layer(…) or await q.result(…).");
}
const optionsIn = (options, known, who) => {
  if (options != null && (typeof options !== "object" || Array.isArray(options))) throw new Wrong(`${who} takes its options as { ${known.join(", ")} }.`, `For example ${who}(rows, { ${known[0]}: … }).`);
  for (const key of Object.keys(options ?? {})) if (!known.includes(key)) throw new Wrong(`${who} has no option "${key}".`, `It takes: ${known.join(", ")}.`);
  return options ?? {};
};

/** A number, also when a source wrote it as text ("12.5", "1,204"). NaN for everything that is none. */
function num(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  if (typeof value === "bigint") return Number(value);
  if (typeof value !== "string" || !value.trim()) return NaN;
  const number = Number(/^\s*[-+]?\d{1,3}(,\d{3})+(\.\d+)?\s*$/.test(value) ? value.replaceAll(",", "") : value);
  return Number.isFinite(number) ? number : NaN;
}
const orNull = (number) => (Number.isFinite(number) ? number : null);

/** A field's name as the rows of a result will carry it. "nearestKm" becomes nearest_km, "Depth (km)" depth_km. */
const codeOf = (key) => (/^[a-z][a-z\d]*([A-Z][a-z\d]*)+$/.test(key) ? key.replace(/[A-Z]/g, "_$&") : String(key)).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "") || String(key);

function slips(a, b) { // how many letters must change to make one word of the other
  let row = Array.from({ length: b.length + 1 }, (_, at) => at);
  for (let i = 1; i <= a.length; i++) { const now = [i]; for (let j = 1; j <= b.length; j++) now.push(Math.min(row[j] + 1, now[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))); row = now; }
  return row[b.length];
}
/** The names most like one that does not exist. */
function closest(name, names, most = 5) {
  const asked = codeOf(name), parts = asked.split("_");
  return names.map((one) => { const code = codeOf(one), words = code.split("_"); return { one, score: 2 * words.filter((word) => parts.includes(word)).length / Math.max(words.length, parts.length) + (code.includes(asked) || asked.includes(code) ? 1 : 0) + 1 - slips(asked, code) / Math.max(asked.length, code.length, 1) }; })
    .sort((a, b) => b.score - a.score).slice(0, most).map(({ one }) => one);
}
function namesIn(rows) {
  const names = new Set(), step = Math.max(1, Math.floor(rows.length / 2000));
  for (let at = 0; at < rows.length; at += step) if (rows[at] && typeof rows[at] === "object") for (const key of Object.keys(rows[at])) if (key !== "_row") names.add(key);
  return [...names];
}

/** How to read a field of these rows: { name, read(row, at) }. A function is used as it is. A name written a little
 *  differently is accepted where only one field can be meant; otherwise the error names the closest ones. */
function fieldIn(rows, field, who) {
  if (typeof field === "function") return { name: field.name || "value", read: field };
  if (typeof field !== "string" && typeof field !== "number") throw new Wrong(`${who} needs the name of a field.`, rows.length ? `These rows have: ${namesIn(rows).slice(0, 30).join(", ")}.` : 'Give a name such as "magnitude".');
  const take = (name) => ({ name, read: (row) => row?.[name] });
  if (!rows.length || rows.some((row) => row && typeof row === "object" && field in row)) return take(field);
  const names = namesIn(rows), asked = codeOf(field), same = names.filter((one) => codeOf(one) === asked), near = same.length ? same : names.filter((one) => `_${codeOf(one)}_`.includes(`_${asked}_`));
  if (near.length === 1) return take(near[0]);
  throw new Wrong(`These rows have no field "${field}".`, `Did you mean ${closest(field, names).join(", ")}? All fields: ${names.slice(0, 40).join(", ")}.`);
}

/** The numbers of a field, NaN where a row has none. Text that is no number at all in any row is an error, not an empty answer. */
function numbersIn(rows, field, who) {
  const { name, read } = fieldIn(rows, field, who), values = new Float64Array(rows.length);
  let words, some = false;
  for (let at = 0; at < rows.length; at++) { const raw = read(rows[at], at); values[at] = num(raw); if (values[at] === values[at]) some = true; else if (words === undefined && raw != null && raw !== "" && raw === raw) words = raw; }
  if (thenable(words)) throw new Wrong(`${who}: the function for the values gave a Promise.`, "Work it out before, with await, and keep it as a field.");
  if (!some && words !== undefined) throw new Wrong(`${who}: "${name}" holds no numbers, but values such as ${JSON.stringify(show(words, 3)).slice(0, 60)}.`, `Fields with numbers: ${namesIn(rows).filter((one) => rows.slice(0, 200).some((row) => Number.isFinite(num(row?.[one])))).slice(0, 20).join(", ") || "none"}.`);
  return { name, values };
}

const MONTH = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i;
/** A moment in milliseconds from the ways sources write one, NaN when it is none. Without a zone it is UTC, as all of them publish. */
function moment(value) {
  if (value == null || value === "" || typeof value === "boolean") return NaN;
  if (typeof value.getTime === "function") return value.getTime();
  if (typeof value === "number" || /^(\d{10}(\.\d+)?|\d{13})$/.test(value)) { const number = Number(value); return number > 1e11 ? number : number > 1e8 ? number * 1000 : NaN; }
  const text = String(value).trim(), part = /^(\d{4})-?(\d\d)(?:-?(\d\d)(?:[T ]*(\d\d):?(\d\d)(?::?(\d\d)(\.\d+)?)?)?)?\s*(Z|UTC|GMT|([+-])(\d\d):?(\d\d)?)?$/i.exec(text);
  if (part && (part[3] || text.includes("-"))) {
    const [, year, month, day = 1, hour = 0, minute = 0, second = 0, rest = 0, , sign, east = 0, more = 0] = part;
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 24 || minute > 59 || second > 60) return NaN;
    return Date.UTC(year, month - 1, day, hour, minute, second, Math.round(rest * 1000)) - (sign ? (sign === "-" ? -1 : 1) * (Number(east) * 60 + Number(more)) * 60000 : 0);
  }
  return MONTH.test(text) && /\d{4}/.test(text) ? Date.parse(/(Z|GMT|UTC|[+-]\d\d:?\d\d)$/i.test(text) ? text : `${text} UTC`) : NaN;
}
const written = (time) => new Date(time).toISOString().replace(".000Z", "Z");
const TIME_WORDS = ["event_time", "detected", "observed", "observation", "position_time", "report_time", "issued", "valid_from", "from_utc", "launch_time", "added", "updated", "time", "date", "utc", "started", "start", "from", "when"];

/** The moments of these rows. Without a field, the best-named one whose values really are times. */
function timesIn(rows, field, who) {
  let found = field == null ? null : fieldIn(rows, field, who);
  if (!found && rows.length) {
    const step = Math.max(1, Math.floor(rows.length / 200)), some = rows.filter((_, at) => at % step === 0), rankOf = (name) => TIME_WORDS.findIndex((word) => codeOf(name).includes(word));
    const [best] = namesIn(some).filter((name) => { if (rankOf(name) < 0) return false; const values = some.map((row) => row?.[name]).filter((one) => one != null && one !== ""); return values.length && values.filter((one) => Number.isFinite(moment(one))).length >= 0.8 * values.length; }).sort((a, b) => rankOf(a) - rankOf(b));
    if (!best) throw new Wrong(`${who} found no field with a time in these rows.`, `Name it: { field: "…" }. The fields are: ${namesIn(rows).slice(0, 40).join(", ")}.`, "data");
    found = { name: best, read: (row) => row?.[best] };
  }
  const times = Float64Array.from(rows, (row, at) => moment(found.read(row, at)));
  if (rows.length && field != null && !times.some(Number.isFinite)) throw new Wrong(`${who}: "${found.name}" holds no times, but values such as ${JSON.stringify(show(rows.map(found.read).find((one) => one != null) ?? null, 3)).slice(0, 60)}.`, "Give the field that says when, or a function that gives a Date.");
  return { name: found?.name ?? null, times };
}

const alphabet = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
/** Rows in the order of a field: numbers as numbers, times as times, the rest as words. Rows without a value come last. */
function inOrder(rows, field, order = "desc", who = "q.rank") {
  if (!["asc", "desc"].includes(order)) throw new Wrong(`${who}: order is "asc" or "desc", not "${order}".`);
  const { read } = fieldIn(rows, field, who), raw = rows.map(read), there = raw.filter((one) => one != null && one !== "" && one === one), most = 0.5 * there.length;
  if (there.some(thenable)) throw new Wrong(`${who}: the function to sort by gave a Promise.`, "Work it out before, with await, and keep it as a field.");
  let keys = Float64Array.from(raw, num), text = false;
  if (there.length && keys.reduce((sum, one) => sum + (one === one), 0) < most) { keys = Float64Array.from(raw, moment); if (keys.reduce((sum, one) => sum + (one === one), 0) < most) text = true; }
  const turn = order === "asc" ? 1 : -1, has = (at) => (text ? raw[at] != null && raw[at] !== "" : keys[at] === keys[at]);
  const known = [], unknown = [];
  for (let at = 0; at < rows.length; at++) (has(at) ? known : unknown).push(at);
  known.sort(text ? (a, b) => turn * alphabet.compare(raw[a], raw[b]) || a - b : (a, b) => turn * (keys[a] - keys[b]) || a - b);
  return { rows: [...known, ...unknown].map((at) => rows[at]), known: known.length };
}

// --- The round Earth: where rows are, and an index to find what is near ----------------------------------

const chordOf = (km) => 2 * Math.sin(Math.min(Math.PI, km / EARTH_KM) / 2), kmOf = (chord) => 2 * Math.asin(Math.min(1, chord / 2)) * EARTH_KM;
const wantKm = (km, who, needed = true) => { const far = num(km); if (km == null && !needed) return Infinity; if (!(far >= 0)) throw new Wrong(`${who} needs a distance in kilometers.`, `Give { km: 50 }.`); return far; };

/** The lon and lat of a row or a [lon, lat] pair, or null. */
function spotOf(one) {
  const pair = Array.isArray(one) ? one : one?.geometry?.type === "Point" && one.lon == null ? one.geometry.coordinates : one ? [one.lon, one.lat] : [];
  const lon = num(pair?.[0]), lat = num(pair?.[1]);
  return Number.isFinite(lon) && Math.abs(lat) <= 90 ? [wrap(lon), lat] : null;
}
const shapeOf = (one) => { const shape = one?.coordinates ? one : one?.geometry?.geometry ?? one?.geometry; return shape?.type && shape.type !== "Point" ? shape : null; };
/** The parts of a shape: { points, lines, polygons }. */
function partsOf(shape, into = { points: [], lines: [], polygons: [] }) {
  const at = shape?.coordinates;
  if (shape?.type === "Point") into.points.push(at);
  else if (shape?.type === "MultiPoint") into.points.push(...at);
  else if (shape?.type === "LineString") into.lines.push(at);
  else if (shape?.type === "MultiLineString") for (const one of at) into.lines.push(one);
  else if (shape?.type === "Polygon") into.polygons.push(at);
  else if (shape?.type === "MultiPolygon") for (const one of at) into.polygons.push(one);
  else if (shape?.type === "GeometryCollection") for (const one of shape.geometries ?? []) partsOf(one, into);
  return into;
}

/** Many places as a tree that finds what is near any other. It works in space, so neither a pole nor the date line is special. */
function treeOf(at) {
  const count = at.length / 3, ids = Uint32Array.from({ length: count }, (_, i) => i), p = Float64Array.from(at);
  const swap = (a, b) => { const id = ids[a]; ids[a] = ids[b]; ids[b] = id; for (let k = 0; k < 3; k++) { const one = p[3 * a + k]; p[3 * a + k] = p[3 * b + k]; p[3 * b + k] = one; } };
  const settle = (left, right, axis) => { // the middle one in its place, smaller ones left of it, larger ones right
    if (right - left < 12) return;
    const middle = (left + right) >> 1;
    let low = left, high = right;
    while (high > low) {
      const guess = p[3 * ((low + high) >> 1) + axis];
      let i = low, j = high;
      while (i <= j) { while (p[3 * i + axis] < guess) i++; while (p[3 * j + axis] > guess) j--; if (i <= j) swap(i++, j--); }
      if (middle <= j) high = j; else if (middle >= i) low = i; else break;
    }
    settle(left, middle - 1, (axis + 1) % 3);
    settle(middle + 1, right, (axis + 1) % 3);
  };
  settle(0, count - 1, 0);
  /** Hears every place not further than `reach.far`, the nearer side first, so that `visit` may bring `far` in as it goes. */
  return function around(x, y, z, reach, visit) {
    const look = (i) => { const dx = p[3 * i] - x, dy = p[3 * i + 1] - y, dz = p[3 * i + 2] - z, square = dx * dx + dy * dy + dz * dz; if (square <= reach.far * reach.far) visit(ids[i], square); };
    const go = (left, right, axis) => {
      if (right - left < 12) { for (let i = left; i <= right; i++) look(i); return; }
      const middle = (left + right) >> 1, gap = (axis === 0 ? x : axis === 1 ? y : z) - p[3 * middle + axis], then = axis === 2 ? 0 : axis + 1;
      if (gap <= 0) go(left, middle - 1, then); else go(middle + 1, right, then);
      look(middle);
      if (Math.abs(gap) <= reach.far) { if (gap <= 0) go(middle + 1, right, then); else go(left, middle - 1, then); }
    };
    go(0, count - 1, 0);
  };
}

/** Rows as places and short straight pieces in space. A line or the edge of an area is cut into pieces of some kilometers,
 *  so that its distance is measured to the line itself and not to its corners. */
function piecesOf(rows) {
  const spots = rows.map((row) => (shapeOf(row) ? null : spotOf(row))), shapes = rows.map((row) => { const shape = shapeOf(row); return shape && partsOf(shape); });
  const ways = shapes.map((parts) => (parts ? [...parts.lines, ...parts.polygons.flat()] : []));
  let length = 0, corners = 0;
  const steps = (way, hear) => { for (let at = 1; at < way.length; at++) { const [ax, ay] = way[at - 1], [bx, by] = way[at], turn = Math.abs(bx - ax) > 359.999 ? bx - ax : wrap(bx - ax); if ([ax, ay, bx, by].every(Number.isFinite)) hear(ax, ay, turn, by - ay, apart([ax, ay], [bx, by]) * EARTH_KM || Math.hypot(turn * Math.cos(ay * RAD), by - ay) * 111); } };
  for (const list of ways) for (const way of list) steps(way, (ax, ay, dx, dy, km) => { length += km; corners++; });
  const step = Math.max(5, length / 300_000), parts = (dx, dy, km) => Math.max(1, Math.ceil(Math.max(km / step, Math.abs(dx))));
  if (corners > MOST_PIECES) throw new Wrong(`These shapes have ${many(corners)} corners, more than can be measured at once.`, "Keep fewer rows first, with areas or filters, or measure from their middle with rows that have lon and lat only.", "limit");
  let count = 0;
  for (let at = 0; at < rows.length; at++) { if (spots[at]) count++; for (const [lon, lat] of shapes[at]?.points ?? []) if (Number.isFinite(lon + lat)) count++; for (const way of ways[at]) steps(way, (ax, ay, dx, dy, km) => { count += parts(dx, dy, km); }); }
  const a = new Float64Array(count * 3), b = new Float64Array(count * 3), middle = new Float64Array(count * 3), half = new Float64Array(count), first = new Uint32Array(rows.length + 1), owner = new Uint32Array(count);
  let made = 0, widest = 0;
  const put = (from, to, row) => {
    const i = made * 3;
    for (let k = 0; k < 3; k++) { a[i + k] = from[k]; b[i + k] = to[k]; middle[i + k] = (from[k] + to[k]) / 2; }
    half[made] = from === to ? 0 : Math.hypot(from[0] - to[0], from[1] - to[1], from[2] - to[2]) / 2;
    widest = Math.max(widest, half[made]);
    owner[made++] = row;
  };
  for (let at = 0; at < rows.length; at++) {
    first[at] = made;
    for (const spot of spots[at] ? [spots[at]] : (shapes[at]?.points ?? []).filter(([lon, lat]) => Number.isFinite(lon + lat))) { const one = unit(spot); put(one, one, at); }
    for (const way of ways[at]) steps(way, (ax, ay, dx, dy, km) => { const n = parts(dx, dy, km); let from = unit([ax, ay]); for (let i = 1; i <= n; i++) { const to = unit([ax + dx * i / n, ay + dy * i / n]); put(from, to, at); from = to; } });
  }
  first[rows.length] = made;
  // A piece is a straight line just under the ground, at most this much of the Earth's radius.
  return { rows, spots, shapes, a, b, middle, half, first, owner, count, widest, slack: widest * widest };
}

/** The distance through space between two pieces, once both nearest spots are lifted to the ground. */
function gapOf(p, i, q, j) {
  const pa = p.a, pb = p.b, qa = q.a, qb = q.b, m = 3 * i, n = 3 * j;
  if (!p.half[i] && !q.half[j]) return Math.hypot(pa[m] - qa[n], pa[m + 1] - qa[n + 1], pa[m + 2] - qa[n + 2]);
  const ux = pb[m] - pa[m], uy = pb[m + 1] - pa[m + 1], uz = pb[m + 2] - pa[m + 2], vx = qb[n] - qa[n], vy = qb[n + 1] - qa[n + 1], vz = qb[n + 2] - qa[n + 2], rx = pa[m] - qa[n], ry = pa[m + 1] - qa[n + 1], rz = pa[m + 2] - qa[n + 2];
  const uu = ux * ux + uy * uy + uz * uz, vv = vx * vx + vy * vy + vz * vz, uv = ux * vx + uy * vy + uz * vz, ur = ux * rx + uy * ry + uz * rz, vr = vx * rx + vy * ry + vz * rz, bound = (one) => (one > 1 ? 1 : one > 0 ? one : 0);
  let s = 0, t = 0;
  if (!uu) t = bound(vr / vv);
  else if (!vv) s = bound(-ur / uu);
  else { const down = uu * vv - uv * uv; s = down > 1e-30 ? bound((uv * vr - ur * vv) / down) : 0; t = (uv * s + vr) / vv; if (t < 0) { t = 0; s = bound(-ur / uu); } else if (t > 1) { t = 1; s = bound((uv - ur) / uu); } }
  let x = pa[m] + ux * s, y = pa[m + 1] + uy * s, z = pa[m + 2] + uz * s, X = qa[n] + vx * t, Y = qa[n + 1] + vy * t, Z = qa[n + 2] + vz * t;
  const long = Math.hypot(x, y, z), far = Math.hypot(X, Y, Z);
  x /= long; y /= long; z /= long; X /= far; Y /= far; Z /= far;
  return Math.hypot(x - X, y - Y, z - Z);
}

const isSame = (a, b) => a === b || (a?._row != null && a._row === b?._row);
/** For every row the others not further than `km`, or the `most` nearest of them, as numbers: visit(row, [[other, km], …]). */
function near(rows, others, { km = Infinity, most = Infinity, who }, visit) {
  const p = piecesOf(rows), q = rows === others ? p : piecesOf(others), limit = km === Infinity ? 2 : chordOf(km) * (1 + 1e-12), extra = p.slack + q.slack;
  for (const [list, all, part] of [[p, rows, "first"], [q, others, "second"]]) if (all.length && !list.count) throw new Wrong(`${who}: none of the ${many(all.length)} rows in the ${part} list has a position.`, "Rows need lon and lat, or a geometry. q.join can bring rows without a place together with rows that have one.", "data");
  if (!p.count || !q.count) { rows.forEach((_, at) => visit(at, [])); return; }
  const around = treeOf(q.middle), holds = holding(p, q), stamp = new Uint32Array(others.length), best = new Float64Array(others.length);
  let pairs = 0;
  for (let at = 0; at < rows.length; at++) {
    const mark = at + 1, found = [], reach = { far: 0 };
    let edge = limit;
    const take = (other, gap) => {
      if (gap > edge || (gap === edge && found.length === most)) return;
      if (stamp[other] === mark) { if (gap >= best[other]) return; best[other] = gap; if (most === Infinity) return; found.splice(found.indexOf(other), 1); }
      else { if (isSame(rows[at], others[other])) return; stamp[other] = mark; best[other] = gap; }
      if (most === Infinity) { found.push(other); if (++pairs > MOST_PAIRS) throw new Wrong(`${who} found more than ${many(MOST_PAIRS)} pairs within ${km} km.`, "Use a smaller km, keep fewer rows first, or use q.nearest, which gives only the closest.", "limit"); return; }
      let place = found.length; // kept in order, so that the furthest one says how far there is still to look
      while (place && best[found[place - 1]] > gap) place--;
      found.splice(place, 0, other);
      if (found.length > most) stamp[found.pop()] = 0;
      if (found.length === most) edge = best[found[most - 1]];
    };
    for (const other of holds?.get(at) ?? []) take(other, 0);
    for (let i = p.first[at]; i < p.first[at + 1]; i++) {
      const wide = p.half[i] + q.widest + extra, bring = () => { reach.far = edge || found.length < most ? edge + wide : NaN; }; // nothing is nearer than 0, so then the search is over
      bring();
      around(p.middle[3 * i], p.middle[3 * i + 1], p.middle[3 * i + 2], reach, (j) => { take(q.owner[j], gapOf(p, i, q, j)); bring(); });
    }
    if (most === Infinity) found.sort((a, b) => best[a] - best[b] || a - b);
    visit(at, found.map((other) => [other, kmOf(best[other])]));
  }
}

// --- Areas ---------------------------------------------------------------------------------------------

/** One ring with longitudes that run on past 180 instead of jumping. A ring around a pole is closed over the pole. */
function ringOf(points) {
  const out = points.map(([lon, lat]) => [Number(lon), Number(lat)]).filter(([lon, lat]) => Number.isFinite(lon + lat));
  let turned = 0;
  for (let at = 1; at < out.length; at++) {
    const jump = out[at][0] + turned - out[at - 1][0];
    // A jump of exactly 360 runs along the edge of the map on purpose, as Antarctica's outline does.
    if (Math.abs(jump) > 180 && Math.abs(points[at][0] - points[at - 1][0]) < 360 - 1e-9) turned -= Math.sign(jump) * 360;
    out[at][0] += turned;
  }
  if (out.length > 2 && Math.abs(Math.abs(out.at(-1)[0] - out[0][0]) - 360) < 1e-6 && Math.abs(out.at(-1)[1] - out[0][1]) < 1e-6) {
    const pole = out.reduce((sum, [, lat]) => sum + lat, 0) < 0 ? -90 : 90;
    out.push([out.at(-1)[0], pole], [out[0][0], pole]);
  }
  return out;
}

const areasMade = new WeakMap();
/** An area ready for "is this inside": its polygons with their box and their edges, sorted into bands of latitude. */
function areaIn(shape) {
  if (areasMade.has(shape)) return areasMade.get(shape);
  const polygons = partsOf(shape).polygons.map((rings) => {
    const edges = [];
    let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
    rings.forEach((points, number) => {
      const ring = ringOf(points);
      if (ring.length < 3) return;
      let shift = 0;
      if (number) { const middle = (west + east) / 2; shift = Math.round((middle - ring[0][0]) / 360) * 360; } // a hole beyond the date line belongs to the same turn as its outline
      for (let at = 0; at < ring.length; at++) { const a = ring[at], b = ring[(at + 1) % ring.length]; edges.push(a[0] + shift, a[1], b[0] + shift, b[1]); if (!number) { west = Math.min(west, a[0]); east = Math.max(east, a[0]); south = Math.min(south, a[1]); north = Math.max(north, a[1]); } }
    });
    const count = edges.length / 4, bands = Math.max(1, Math.min(4096, count >> 3)), size = (north - south) / bands || 1, band = (lat) => Math.min(bands - 1, Math.max(0, Math.floor((lat - south) / size))), lists = Array.from({ length: bands }, () => []);
    for (let at = 0; at < count; at++) for (let one = band(Math.min(edges[4 * at + 1], edges[4 * at + 3])), last = band(Math.max(edges[4 * at + 1], edges[4 * at + 3])); one <= last; one++) lists[one].push(4 * at);
    return { edges: Float64Array.from(edges), west, south, east, north, band, lists };
  }).filter((one) => one.edges.length);
  areasMade.set(shape, polygons);
  return polygons;
}
/** Whether a spot lies in one polygon and in none of its holes. Its edge belongs to it. */
function isIn({ edges, west, south, east, north, band, lists }, lon, lat) {
  if (lat < south - 1e-9 || lat > north + 1e-9) return false;
  const x = west + ((((lon - west) % 360) + 360) % 360), px = x - west > 360 - 1e-9 ? west : x;
  if (px > east + 1e-9) return false;
  let odd = false;
  for (const at of lists[band(lat)]) {
    const x1 = edges[at], y1 = edges[at + 1], x2 = edges[at + 2], y2 = edges[at + 3];
    if (y1 > lat !== y2 > lat) { const cut = ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1; if (Math.abs(px - cut) <= 1e-9) return true; if (px < cut) odd = !odd; }
    else if ((y1 === lat && x1 === px) || (y1 === lat && y2 === lat && px >= Math.min(x1, x2) && px <= Math.max(x1, x2))) return true;
  }
  return odd;
}

/** Spots by latitude, so an area looks only at those in its own band. each(polygons, visit) hears the owner of every spot inside. */
function byLatitude(spots) {
  const order = spots.map((_, at) => at).sort((a, b) => spots[a][1] - spots[b][1]), lats = Float64Array.from(order, (at) => spots[at][1]);
  const from = (lat) => { let low = 0, high = lats.length; while (low < high) { const middle = (low + high) >> 1; if (lats[middle] < lat) low = middle + 1; else high = middle; } return low; };
  return (polygons, visit) => { for (const one of polygons) for (let at = from(one.south - 1e-9); at < lats.length && lats[at] <= one.north + 1e-9; at++) { const [lon, lat, owner] = spots[order[at]]; if (isIn(one, lon, lat)) visit(owner); } };
}
/** One spot of every part of every row, enough to know whether a row that touches no edge lies inside. */
const sampleSpots = ({ spots, shapes }) => spots.flatMap((spot, at) => (spot ? [[...spot, at]] : shapes[at] ? [...shapes[at].points, ...[...shapes[at].lines, ...shapes[at].polygons.map(([ring]) => ring ?? [])].map(([one]) => one)].filter((one) => one && Number.isFinite(one[0] + one[1])).map(([lon, lat]) => [lon, lat, at]) : []));

/** Which rows lie inside which others, or have them inside: row number → numbers of the others. Their distance is 0. */
function holding(p, q) {
  const areas = (one) => one.shapes.map((parts, at) => (parts?.polygons.length ? at : -1)).filter((at) => at >= 0), inQ = areas(q), inP = areas(p);
  if (!inQ.length && !inP.length) return null;
  const holds = new Map(), add = (row, other) => { (holds.get(row) ?? holds.set(row, new Set()).get(row)).add(other); };
  if (inQ.length) { const each = byLatitude(sampleSpots(p)); for (const other of inQ) each(areaIn(shapeOf(q.rows[other])), (row) => add(row, other)); }
  if (inP.length) { const each = byLatitude(sampleSpots(q)); for (const row of inP) each(areaIn(shapeOf(p.rows[row])), (other) => add(row, other)); }
  return holds;
}

/** Areas as the code gives them: one, a list, plain geometry, or rows with a geometry. */
function areasIn(value, who) {
  const list = (typeof value === "string" ? [value] : rowsIn(value, who, "the areas")).map((one) => ({ one, shape: shapeOf(one) }));
  const wrong = list.find(({ shape }) => !shape || !partsOf(shape).polygons.length);
  // Some warnings are published as a spot. Beside others with an outline they are left out, and the code is told.
  const outlined = wrong && typeof wrong.one !== "string" ? list.filter(({ shape }) => shape && partsOf(shape).polygons.length) : [];
  if (outlined.length) { note(`${who}: ${many(list.length - outlined.length)} of ${many(list.length)} areas have no outline and were left out.`); return outlined; }
  if (wrong) throw new Wrong(`${who}: ${typeof wrong.one === "string" ? `"${wrong.one}" is a name, not an area` : "one of the areas has no outline"}.`, `Get it first: const area = await q.area("${typeof wrong.one === "string" ? wrong.one : "Japan"}"). For distances around a spot use q.within.`);
  return list;
}

const LINES = 256; // of latitude an area is measured along
/** Where each of these latitudes crosses a polygon, west to east: two and two are inside. */
function crossings({ edges }, south, size) {
  const out = Array.from({ length: LINES }, () => []);
  for (let at = 0; at < edges.length; at += 4) {
    const x1 = edges[at], y1 = edges[at + 1], x2 = edges[at + 2], y2 = edges[at + 3], low = Math.min(y1, y2), high = Math.max(y1, y2);
    for (let line = Math.max(0, Math.ceil((low - south) / size - 0.5)); line < LINES; line++) { const lat = south + (line + 0.5) * size; if (lat >= high) break; if (lat >= low) out[line].push(x1 + ((x2 - x1) * (lat - y1)) / (y2 - y1)); }
  }
  for (const line of out) line.sort((a, b) => a - b);
  return out;
}
/** The square kilometers two polygons share, or those of one. */
function sharedKm2(a, b = null) {
  const south = Math.max(a.south, b?.south ?? -90), north = Math.min(a.north, b?.north ?? 90), shifts = b ? [-360, 0, 360].filter((turn) => b.west + turn < a.east && b.east + turn > a.west) : [];
  if (north <= south || (b && !shifts.length)) return 0;
  const size = (north - south) / LINES, mine = crossings(a, south, size), theirs = b && crossings(b, south, size);
  let sum = 0;
  for (let line = 0; line < LINES; line++) {
    let wide = 0;
    for (let i = 0; i + 1 < mine[line].length; i += 2) {
      if (!b) { wide += mine[line][i + 1] - mine[line][i]; continue; }
      for (const turn of shifts) for (let j = 0; j + 1 < theirs[line].length; j += 2) wide += Math.max(0, Math.min(mine[line][i + 1], theirs[line][j + 1] + turn) - Math.max(mine[line][i], theirs[line][j] + turn));
    }
    sum += wide * Math.cos((south + (line + 0.5) * size) * RAD);
  }
  return sum * size * (RAD * EARTH_KM) ** 2;
}

/** The middle of many places as { lon, lat }, or {} when they have none. A line or an area counts with the middle of its corners. */
function middleOf(rows) {
  let x = 0, y = 0, z = 0;
  for (const row of rows) { const spot = anchorOf(row); if (spot) { const one = unit(spot); x += one[0]; y += one[1]; z += one[2]; } }
  return Math.hypot(x, y, z) < 1e-9 ? {} : { lon: Math.atan2(y, x) / RAD, lat: Math.atan2(z, Math.hypot(x, y)) / RAD };
}
function anchorOf(row) {
  const spot = spotOf(row), shape = !spot && shapeOf(row);
  if (!shape) return spot;
  const { points, lines, polygons } = partsOf(shape), { lon, lat } = middleOf([...points, ...lines.flat(), ...polygons.flatMap(([ring]) => ring ?? [])].map(([east, north]) => [east, north]));
  return lon == null ? null : [lon, lat];
}

// --- Numbers ---------------------------------------------------------------------------------------------

const sorted = (values) => Float64Array.from(values).filter((one) => one === one).sort();
const share = (list, part) => { if (!list.length) return NaN; const at = (list.length - 1) * part, low = Math.floor(at); return list[low] + (list[Math.min(list.length - 1, low + 1)] - list[low]) * (at - low); };
const total = (list) => { let sum = 0, rest = 0; for (const one of list) { const next = sum + one; rest += Math.abs(sum) >= Math.abs(one) ? sum - next + one : one - next + sum; sum = next; } return sum + rest; }; // exact also for many small numbers beside a large one
const deviation = (list) => { if (list.length < 2) return list.length ? 0 : NaN; const mean = total(list) / list.length; let sum = 0; for (const one of list) sum += (one - mean) ** 2; return Math.sqrt(sum / (list.length - 1)); };
const HOW = { total: (list) => (list.length ? total(list) : NaN), mean: (list) => total(list) / list.length, median: (list) => share(list, 0.5), least: (list) => list[0] ?? NaN, most: (list) => list[list.length - 1] ?? NaN, deviation };
const wantHow = (how, who) => { const meant = { sum: "total", average: "mean", avg: "mean", min: "least", max: "most", minimum: "least", maximum: "most" }[how] ?? how; if (meant !== "count" && !Object.hasOwn(HOW, meant)) throw new Wrong(`${who} cannot work out "${how}".`, `how is one of: count, ${Object.keys(HOW).join(", ")}.`); return meant; };
const worked = (how, values, count) => (how === "count" ? count : orNull(HOW[how](sorted(values))));

const NONE = "Not reported";
/** The numbers of rows by the value they share. */
function together(rows, read) {
  const groups = new Map();
  rows.forEach((row, at) => { let key = read(row, at); if (key == null || key === "" || key !== key) key = NONE; else if (typeof key === "object") key = JSON.stringify(show(key)); (groups.get(key) ?? groups.set(key, []).get(key)).push(at); });
  return groups;
}

// --- What the code gets ----------------------------------------------------------------------------------

const sources = [], asked = new Map(); // the rows of each layer or result as they came, and what was already asked for

/** Rows that came from the page, each with where it came from. A copy made with {...row} keeps that, so a saved row is still that thing. */
function sourced({ rows = [], about = {}, number = sources.length }) { // the number is the page's: two layers read at once may arrive in any order
  const lon = new Float64Array(rows.length), lat = new Float64Array(rows.length), height = new Float64Array(rows.length);
  sources[number] = { lon, lat, height, geometry: rows.map((row) => row.geometry), grid: rows.map((row) => row.grid) };
  rows.forEach((row, at) => { lon[at] = row.lon ?? NaN; lat[at] = row.lat ?? NaN; height[at] = row.height ?? NaN; row._row = [number, at]; });
  return { rows, about };
}
/** Ask for something once: the same question again gets the same rows. */
function once(name, args, said, make = (value) => value) {
  const key = JSON.stringify([name, args]);
  if (!asked.has(key)) { const one = call(name, args).then(make); one.catch(() => asked.delete(key)); asked.set(key, one); }
  return later(asked.get(key).then((value) => (value?.about ? hidden([...value.rows], { about: value.about }) : value)), said);
}

const QUESTION = ["areas", "filters", "last_hours", "since", "until", "fields"], ALSO = { area: "areas", place: "areas", region: "areas", filter: "filters", where: "filters", hours: "last_hours", select: "fields" }, PLACE_FIELDS = ["title", "lon", "lat", "height", "layer", "geometry", "grid"];
/** The question for a layer in the one form the page takes, from the ways people write it. */
function question(options, who) {
  const out = {};
  for (let [key, value] of Object.entries(options ?? {})) {
    key = ALSO[key] ?? key;
    if (value == null) continue;
    if (["limit", "top", "rank", "sort", "order"].includes(key)) throw new Wrong(`${who} has no "${key}": it reads every match.`, 'Sort and cut afterwards: q.rank(rows, "magnitude", { top: 10 }).');
    if (!QUESTION.includes(key)) throw new Wrong(`${who} has no option "${key}".`, `It takes: ${QUESTION.join(", ")}. The closest is ${closest(key, QUESTION, 1)[0]}.`);
    out[key] = value;
  }
  if (out.areas) out.areas = [out.areas].flat().map((one) => { if (thenable(one)) throw new Wrong(`${who} got a Promise in areas.`, 'Write the name instead: areas: [{ place: "Japan" }].'); return typeof one === "string" ? { place: one } : one?.geometry && one.name ? { place: one.name } : one; });
  if (out.filters) out.filters = (Array.isArray(out.filters) && typeof out.filters[0] === "string" ? [out.filters] : [out.filters].flat()).flatMap((one) => {
    if (Array.isArray(one)) one = { field: one[0], op: one[1], value: one[2] };
    if (one?.any || one?.all || one?.none) return [one];
    if (one && typeof one === "object" && one.field == null) return Object.entries(one).map(([field, value]) => ({ field, op: Array.isArray(value) ? "in" : "=", value }));
    if (typeof one?.field !== "string") throw new Wrong(`${who} got a filter it cannot read.`, 'Write { field: "magnitude", op: ">=", value: 5 }, or filter afterwards with rows.filter(…).');
    return [{ ...one, ...(one.op ? { op: { "==": "=", "===": "=", "!==": "!=" }[one.op] ?? one.op } : {}) }];
  });
  if (out.last_hours != null) { out.last_hours = num(out.last_hours); if (!(out.last_hours > 0)) throw new Wrong(`${who}: last_hours must be a number of hours above 0.`); }
  for (const key of ["since", "until"]) if (out[key] != null) { const time = moment(out[key]); if (!Number.isFinite(time)) throw new Wrong(`${who}: ${key} is no time.`, `Write ${key}: "2026-12-24T00:00Z" or a Date.`); out[key] = written(time); }
  if (out.fields) out.fields = [out.fields].flat().map(String).filter((one) => !PLACE_FIELDS.includes(one));
  return out;
}

const layer = (id, options) => {
  if (typeof id !== "string" || !id) throw new Wrong("q.layer needs the id of a layer.", 'For example await q.layer("earthquakes").');
  return once("layer", { layer: id, ...question(options, "q.layer") }, `q.layer("${id}")`, sourced);
};
const result = (id) => { if (typeof id !== "string") throw new Wrong('q.result needs the id of a result, such as "r1".'); return once("result", { result: id }, `q.result("${id}")`, sourced); };
function area(name) {
  if (Array.isArray(name)) return later(Promise.all(name.map(area)), "q.area([…])");
  if (typeof name !== "string" || !name.trim()) throw new Wrong("q.area needs the name of a place with a border.", 'For example await q.area("Japan").');
  return once("area", { name }, `q.area("${name}")`);
}
const tool = (name, args = {}) => later(call("tool", { name: String(name), args }), `q.tool("${name}")`);
function track(row) {
  if (!row || typeof row !== "object") throw new Wrong("q.track needs one row: an aircraft, a ship or a satellite.");
  const ends = (one) => (Number.isFinite(num(row[`${one}_lon`])) ? [num(row[`${one}_lon`]), num(row[`${one}_lat`])] : undefined);
  return later(call("track", { layer: row.layer, icao_address: row.icao_address, norad_id: row.norad_id, mmsi: row.mmsi, title: row.title, lon: row.lon, lat: row.lat, height: row.height, to: ends("to"), from: ends("from") }).then((found) => {
    // Only its end is known: the shortest way there, at its height until the descent of the last 200 km, as a drawing gets it.
    if (found?.ahead?.length === 2) { const [[, , up], end] = found.ahead; found.ahead = path(found.ahead, { step: 60 }).map((spot) => [spot[0], spot[1], up * Math.min(1, apart(spot, end) * EARTH_KM / 200)]); }
    return found;
  }), "q.track(row)");
}

const keeping = (keep, who) => { if (!["matched", "all"].includes(keep)) throw new Wrong(`${who}: keep is "matched" or "all", not "${keep}".`); return keep === "all"; };
function within(rows, others, options) {
  const who = "q.within", { km, keep = "matched" } = optionsIn(options, ["km", "keep"], who), all = keeping(keep, who), out = [];
  rows = rowsIn(rows, who, "the first list"); others = rowsIn(others, who, "the second list");
  near(rows, others, { km: wantKm(km, who), who }, (at, found) => { if (found.length || all) out.push({ row: rows[at], found: found.map(([other, far]) => ({ row: others[other], km: far })) }); });
  return out;
}
function nearest(rows, others, options) {
  const who = "q.nearest", { most = 1, km, keep = "matched" } = optionsIn(options, ["most", "km", "keep"], who), all = keeping(keep, who), out = [];
  if (!(Number.isInteger(most) && most > 0 && most <= 1000)) throw new Wrong(`${who}: most is a whole number from 1 to 1,000.`);
  rows = rowsIn(rows, who, "the first list"); others = rowsIn(others, who, "the second list");
  if (rows.length * Math.min(most, others.length) > MOST_PAIRS) throw new Wrong(`${who} would give more than ${many(MOST_PAIRS)} pairs.`, "Use a smaller most, or fewer rows.", "limit");
  near(rows, others, { km: wantKm(km, who, false), most, who }, (at, pairs) => { const found = pairs.map(([other, far]) => ({ row: others[other], km: far })); if (found.length || all) out.push({ row: rows[at], nearest: found[0]?.row ?? null, km: found[0]?.km ?? null, found }); });
  return out;
}
function distance(a, b) {
  const one = shapeOf(a) ? null : spotOf(a), other = shapeOf(b) ? null : spotOf(b);
  if (one && other) return apart(one, other) * EARTH_KM;
  let km = null;
  near([a], [{ ...(Array.isArray(b) ? { lon: b[0], lat: b[1] } : b), _row: undefined }], { most: 1, who: "q.distance" }, (_, found) => { km = found[0]?.[1] ?? null; });
  return km;
}
/** The rows inside an area, each once, with the name of the first of the areas it lies in. */
function inside(rows, areas, options) {
  const who = "q.inside", { name = "area" } = optionsIn(options, ["name"], who);
  rows = rowsIn(rows, who);
  const list = areasIn(areas, who), first = new Int32Array(rows.length).fill(-1), points = [], shapes = [];
  rows.forEach((row, at) => { if (shapeOf(row)) shapes.push(at); else { const spot = spotOf(row); if (spot) points.push([...spot, at]); } });
  if (rows.length && !points.length && !shapes.length) throw new Wrong(`${who}: none of the ${many(rows.length)} rows has a position.`, "Rows need lon and lat, or a geometry.", "data");
  const each = byLatitude(points), put = (at, number) => { if (first[at] < 0 || number < first[at]) first[at] = number; };
  list.forEach(({ shape }, number) => each(areaIn(shape), (at) => put(at, number)));
  // A line or an area counts when any of it lies in the area or crosses its edge; a few meters are the rounding of the pieces.
  if (shapes.length) near(shapes.map((at) => ({ geometry: shapeOf(rows[at]) })), list.map(({ shape }) => ({ geometry: shape })), { km: 0.01, who }, (at, found) => { for (const [number] of found) put(shapes[at], number); });
  const out = [];
  rows.forEach((row, at) => { if (first[at] >= 0) { const { one } = list[first[at]]; out.push({ ...(Array.isArray(row) ? { lon: row[0], lat: row[1] } : row), [name]: one.name ?? one.title ?? `area ${first[at] + 1}` }); } });
  return out;
}
/** Which areas of two lists overlap, with the square kilometers they share and the share of each that is. */
function overlap(areasA, areasB) {
  const who = "q.overlap", [a, b] = [areasA, areasB].map((one) => areasIn(one, who).map(({ one: row, shape }) => { const polygons = areaIn(shape); return { row, polygons, south: Math.min(...polygons.map((part) => part.south)), north: Math.max(...polygons.map((part) => part.north)) }; }));
  const sizeOf = (one) => (one.size ??= one.polygons.reduce((sum, part) => sum + sharedKm2(part), 0)), out = [];
  const byNorth = [...b].sort((one, other) => one.south - other.south);
  for (const one of a) for (const other of byNorth) {
    if (other.south >= one.north) break;
    if (other.north <= one.south || isSame(one.row, other.row)) continue;
    let km2 = 0;
    for (const mine of one.polygons) for (const theirs of other.polygons) km2 += sharedKm2(mine, theirs);
    if (km2 > 1e-7 * Math.min(sizeOf(one), sizeOf(other))) out.push({ a: one.row, b: other.row, km2, share_a: Math.min(1, km2 / sizeOf(one)), share_b: Math.min(1, km2 / sizeOf(other)) });
  }
  return out.sort((x, y) => y.km2 - x.km2);
}

const hasPlace = (row) => Boolean(shapeOf(row) || spotOf(row)), PLACE = ["lon", "lat", "height", "geometry", "layer", "_row", "grid"];
/** Two lists as one: each row of `a` with the fields of the rows of `b` that belong to it. A field both have stays that of `a`;
 *  the other one is called other_…. A row without a place takes the place of its partner. */
function join(a, b, options) {
  const who = "q.join", { on, keep = "matched" } = optionsIn(options, ["on", "keep"], who), all = keeping(keep, who);
  a = rowsIn(a, who, "the first list"); b = rowsIn(b, who, "the second list");
  if (on == null) throw new Wrong(`${who} needs on: what the rows have in common.`, `For example { on: "country" } or { on: ["code", "iso_code"] }. The second list has: ${namesIn(b).slice(0, 30).join(", ")}.`);
  const out = [], merge = (one, other) => {
    const row = { ...one }, placed = hasPlace(one);
    for (const key of Object.keys(other)) if (PLACE.includes(key)) { if (!placed) row[key] = other[key]; } else if (one[key] === undefined) row[key] = other[key]; else if (one[key] !== other[key]) row[`other_${key}`] = other[key];
    if (out.push(row) > MOST_PAIRS) throw new Wrong(`${who} made more than ${many(MOST_PAIRS)} rows: many rows on both sides share the same value.`, "Group one side first with q.group, or join on something that names one thing.", "limit");
  };
  if (typeof on === "function" && on.length > 1) {
    if (a.length * b.length > MOST_TESTS) throw new Wrong(`${who} would have to try ${many(a.length * b.length)} pairs with that function.`, "Join on a field or a function of one row, or use q.within for distances.", "limit");
    for (const one of a) { let some = false; for (const other of b) if (on(one, other)) { some = true; merge(one, other); } if (!some && all) out.push({ ...one }); }
    return out;
  }
  const [first, second] = Array.isArray(on) ? on : [on, on], readA = fieldIn(a, first, who).read, readB = fieldIn(b, second ?? first, who).read, keyOf = (value) => (value == null || value !== value || String(value).trim() === "" ? null : String(value).trim().toLowerCase()), index = new Map();
  b.forEach((row, at) => { const key = keyOf(readB(row, at)); if (key != null) (index.get(key) ?? index.set(key, []).get(key)).push(row); });
  let met = 0;
  a.forEach((row, at) => { const mine = index.get(keyOf(readA(row, at))); if (mine) { met++; for (const other of mine) merge(row, other); } else if (all) out.push({ ...row }); });
  if (a.length && b.length && !met) note(`q.join found no pairs. The first list has values such as ${a.slice(0, 200).map(readA).filter((one) => one != null).slice(0, 3).map((one) => JSON.stringify(one)).join(", ") || "none"}; the second such as ${[...index.keys()].slice(0, 3).map((one) => JSON.stringify(one)).join(", ") || "none"}.`);
  return out;
}

/** Rows by what they have in common, the largest group first: { [by], title, count, mean_…, lon, lat, rows }. */
function group(rows, by, options) {
  const who = "q.group", { count = true, ...wanted } = optionsIn(options, ["count", ...Object.keys(HOW)], who);
  rows = rowsIn(rows, who);
  const keys = [by].flat().map((one) => fieldIn(rows, one, who)), names = keys.map(({ name }) => (name === "by" || name === "value" ? "group" : name));
  const sums = Object.entries(wanted).flatMap(([how, fields]) => [fields].flat().filter((one) => one != null && one !== false).map((field) => { const { name, values } = numbersIn(rows, field, who); return { how, as: `${how}_${codeOf(name)}`, values }; }));
  const groups = together(rows, keys.length === 1 ? keys[0].read : (row, at) => keys.map(({ read }) => read(row, at) ?? NONE).join(" · "));
  return [...groups].map(([key, list]) => {
    const mine = list.map((at) => rows[at]), out = { ...(keys.length === 1 ? { [names[0]]: key } : Object.fromEntries(names.map((name, at) => [name, keys[at].read(mine[0], list[0]) ?? NONE]))), title: String(key), ...(count ? { count: mine.length } : {}), ...middleOf(mine), rows: mine };
    for (const { how, as, values } of sums) { const value = worked(how, list.map((at) => values[at])); out[as] = value; if (!(how in out)) hidden(out, { [how]: value }); }
    return count ? out : hidden(out, { count: mine.length });
  }).sort((a, b) => b.count - a.count || alphabet.compare(a.title, b.title));
}

/** A table: one row for each value of `row`, one field for each value of `column`. */
function pivot(rows, options) {
  const who = "q.pivot", { row, column, value, how: asked } = optionsIn(options, ["row", "column", "value", "how"], who), how = wantHow(asked ?? (value == null ? "count" : "total"), who);
  rows = rowsIn(rows, who);
  if (row == null || column == null) throw new Wrong(`${who} needs row and column.`, 'For example { row: "country", column: "type" }.');
  if (how !== "count" && value == null) throw new Wrong(`${who} needs value to work out the ${how}.`, 'For example { row: "country", column: "type", value: "magnitude", how: "mean" }.');
  const side = fieldIn(rows, row, who), top = fieldIn(rows, column, who), values = value == null ? null : numbersIn(rows, value, who).values, columns = [...together(rows, top.read)].sort((a, b) => b[1].length - a[1].length).map(([key]) => key);
  if (columns.length > 200) throw new Wrong(`${who} would have ${many(columns.length)} columns: "${top.name}" has that many different values.`, `Swap row and column, or group "${top.name}" into fewer kinds with a function.`, "limit");
  const out = [...together(rows, side.read)].map(([key, list]) => {
    const cells = together(list, (at) => top.read(rows[at], at)), line = { [side.name]: key, title: String(key), count: list.length };
    for (const name of columns) { const mine = cells.get(name)?.map((at) => list[at]) ?? []; line[name] = worked(how, values ? mine.map((at) => values[at]) : [], mine.length); }
    return line;
  }).sort((a, b) => b.count - a.count || alphabet.compare(a.title, b.title));
  return hidden(out, { columns: columns.map(String) });
}

function rank(rows, field, options) {
  const { order = "desc", top } = optionsIn(options, ["order", "top"], "q.rank");
  if (top != null && !(Number.isInteger(top) && top > 0)) throw new Wrong("q.rank: top is a whole number above 0.");
  const { rows: all, known } = inOrder(rowsIn(rows, "q.rank"), field, order);
  return top == null ? all : all.slice(0, Math.min(top, known)); // "the ten strongest" are never some without a strength
}

function stats(rows, field) {
  rows = rowsIn(rows, "q.stats");
  const list = sorted(numbersIn(rows, field ?? ((one) => one), "q.stats").values), of = (how) => orNull(HOW[how](list));
  return { count: list.length, missing: rows.length - list.length, total: of("total"), mean: of("mean"), median: of("median"), least: of("least"), most: of("most"), deviation: of("deviation"), p10: orNull(share(list, 0.1)), p90: orNull(share(list, 0.9)) };
}

/** Rows far from what is usual, the furthest first, each with usual and how_far: how many usual distances from the middle it lies. */
function outliers(rows, field, options) {
  const who = "q.outliers", { by = "spread", beyond } = optionsIn(options, ["by", "beyond"], who);
  if (!["spread", "quarters"].includes(by)) throw new Wrong(`${who}: by is "spread" (distance from the median) or "quarters" (outside the middle half).`);
  rows = rowsIn(rows, who);
  const { values } = numbersIn(rows, field, who), list = sorted(values), middle = share(list, 0.5), limit = beyond ?? (by === "spread" ? 3.5 : 1.5);
  if (list.length < 5) return [];
  const low = share(list, 0.25), high = share(list, 0.75), gaps = sorted(list.map((one) => Math.abs(one - middle)));
  // When more than half are equal their median distance is 0, so the mean distance takes its place.
  const size = by === "quarters" ? high - low : 1.4826 * share(gaps, 0.5) || 1.2533 * (total(gaps) / gaps.length);
  if (!(size > 0)) return [];
  const far = (one) => (by === "spread" ? (one - middle) / size : one > high ? (one - high) / size : one < low ? (one - low) / size : 0);
  return rows.map((row, at) => ({ row, how_far: far(values[at]) })).filter((one) => Math.abs(one.how_far) > limit).sort((a, b) => Math.abs(b.how_far) - Math.abs(a.how_far)).map(({ row, how_far: value }) => ({ ...row, usual: middle, how_far: Number(value.toFixed(2)) }));
}

/** Places that lie together: at least `least` within `km` of one of them, and on from each such place (DBSCAN, exact). */
function cluster(points, options) {
  const who = "q.cluster", { km, least = 3 } = optionsIn(options, ["km", "least"], who), far = chordOf(wantKm(km, who));
  if (!(far > 0)) throw new Wrong(`${who}: km must be above 0.`);
  if (!(Number.isInteger(least) && least > 0)) throw new Wrong(`${who}: least is a whole number above 0.`);
  const rows = rowsIn(points, who), there = rows.map((row, at) => [anchorOf(row), at]).filter(([spot]) => spot);
  if (rows.length && !there.length) throw new Wrong(`${who}: none of the ${many(rows.length)} rows has a position.`, "Rows need lon and lat, or a geometry.", "data");
  if (!there.length) return [];
  const n = there.length, at = new Float64Array(n * 3), side = (far / Math.sqrt(3)) * (1 - 1e-9), cells = new Map(), cellOf = new Uint32Array(n), square = far * far * (1 + 1e-12);
  there.forEach(([spot], i) => { const one = unit(spot); at.set(one, 3 * i); const key = `${Math.floor(one[0] / side)},${Math.floor(one[1] / side)},${Math.floor(one[2] / side)}`; let cell = cells.get(key); if (!cell) cells.set(key, cell = { number: cells.size, key, list: [], cores: [] }); cell.list.push(i); cellOf[i] = cell.number; });
  // Everything in one small cube is within reach of the rest of it, so a crowded cube needs no measuring at all.
  const cubes = [...cells.values()], around = treeOf(Float64Array.from(cubes.flatMap(({ key }) => key.split(",").map((one) => (Number(one) + 0.5) * side))));
  for (const cube of cubes) { const [x, y, z] = cube.key.split(",").map((one) => (Number(one) + 0.5) * side); cube.near = []; around(x, y, z, { far: 2 * far }, (other) => { cube.near.push(other); }); }
  const close = (i, j) => (at[3 * i] - at[3 * j]) ** 2 + (at[3 * i + 1] - at[3 * j + 1]) ** 2 + (at[3 * i + 2] - at[3 * j + 2]) ** 2;
  const crowded = (i, cube) => { let count = 0; for (const other of cube.near) for (const j of cubes[other].list) if (close(i, j) <= square && ++count >= least) return true; return false; };
  for (const cube of cubes) cube.cores = cube.list.length >= least ? cube.list : cube.list.filter((i) => crowded(i, cube));
  const parent = cubes.map((_, i) => i), root = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (const cube of cubes) if (cube.cores.length) for (const other of cube.near) if (other > cube.number && cubes[other].cores.length && root(other) !== root(cube.number) && cube.cores.some((i) => cubes[other].cores.some((j) => close(i, j) <= square))) parent[root(other)] = root(cube.number);
  const groups = new Map(), core = new Uint8Array(n);
  for (const cube of cubes) for (const i of cube.cores) core[i] = 1;
  for (let i = 0; i < n; i++) {
    let home = core[i] ? cellOf[i] : -1;
    if (home < 0) { let best = square; for (const other of cubes[cellOf[i]].near) for (const j of cubes[other].cores) { const gap = close(i, j); if (gap <= best) { best = gap; home = other; } } }
    if (home >= 0) { const key = root(home); (groups.get(key) ?? groups.set(key, []).get(key)).push(i); }
  }
  return [...groups.values()].map((list) => {
    const mine = list.map((i) => rows[there[i][1]]), middle = middleOf(list.map((i) => there[i][0]));
    return { ...middle, count: mine.length, radius_km: middle.lon == null ? null : list.reduce((most, i) => Math.max(most, apart([middle.lon, middle.lat], there[i][0]) * EARTH_KM), 0), rows: mine };
  }).sort((a, b) => b.count - a.count);
}

/** One number from 0 to 100 for each row out of several fields, the highest first. */
function score(rows, weights, options) {
  const who = "q.score", { invert = [], by = "range" } = optionsIn(options, ["invert", "by"], who), low = [invert].flat();
  rows = rowsIn(rows, who);
  if (!weights || typeof weights !== "object" || !Object.keys(weights).length) throw new Wrong(`${who} needs the fields and how much each counts.`, "For example { magnitude: 2, people: 1 }.");
  if (!["range", "rank"].includes(by)) throw new Wrong(`${who}: by is "range" (from the lowest to the highest value) or "rank" (the share of rows below it).`);
  const parts = Object.entries(weights).map(([field, weight]) => {
    const { name, values } = numbersIn(rows, field, who), list = sorted(values), heavy = num(weight);
    if (!Number.isFinite(heavy)) throw new Wrong(`${who}: the weight of ${field} is not a number.`);
    const least = list[0], wide = list[list.length - 1] - least, places = by === "rank" ? new Map(Array.from(list, (one, at) => [one, at])) : null; // of equal values the last place counts for all
    const part = (one) => (places ? (list.length > 1 ? places.get(one) / (list.length - 1) : 0.5) : wide ? (one - least) / wide : 0.5), turned = low.some((one) => codeOf(one) === codeOf(field) || codeOf(one) === codeOf(name)) !== heavy < 0;
    return { name, values, weight: Math.abs(heavy), turned, of: (at) => (turned ? 1 - part(values[at]) : part(values[at])) };
  });
  const lost = low.filter((one) => !parts.some(({ name }) => codeOf(name) === codeOf(one)) && !Object.keys(weights).some((name) => codeOf(name) === codeOf(one)));
  if (lost.length) throw new Wrong(`${who}: invert names ${lost.join(", ")}, which has no weight.`, `The weights are for: ${Object.keys(weights).join(", ")}.`);
  const whole = parts.reduce((sum, one) => sum + one.weight, 0);
  if (!whole) throw new Wrong(`${who}: all weights are 0.`);
  const how = `0 to 100 from ${parts.map((one) => `${one.name} (${Math.round((100 * one.weight) / whole)}%${one.turned ? ", lower is better" : ""})`).join(", ")}, each ${by === "rank" ? "by its place among all rows" : "from its lowest to its highest value"}. A row that lacks a field is scored by the others and says so in score_lacks.`;
  const out = rows.map((row, at) => {
    const known = parts.filter((one) => one.values[at] === one.values[at]), weight = known.reduce((sum, one) => sum + one.weight, 0);
    return { ...row, score: weight ? Number(((100 * known.reduce((sum, one) => sum + one.weight * one.of(at), 0)) / weight).toFixed(1)) : null, ...(known.length < parts.length ? { score_lacks: parts.filter((one) => !known.includes(one)).map((one) => one.name).join(", ") } : {}) };
  });
  score.how = how;
  return hidden(out.sort((a, b) => (b.score ?? -1) - (a.score ?? -1)), { how });
}

function window(rows, options) {
  const who = "q.window", { hours, since, until, field } = optionsIn(options, ["hours", "since", "until", "field"], who), end = until == null ? Infinity : moment(until), from = hours != null ? (Number.isFinite(end) ? end : Date.now()) - num(hours) * 3.6e6 : since == null ? -Infinity : moment(since);
  if (hours == null && since == null && until == null) throw new Wrong(`${who} needs hours, since or until.`, 'For example { hours: 24 } or { since: "2026-12-24" }.');
  if (from !== from || end !== end) throw new Wrong(`${who}: ${hours != null && num(hours) !== num(hours) ? "hours is no number" : "since or until is no time"}.`, 'Write hours: 24, or since: "2026-12-24T00:00Z".');
  rows = rowsIn(rows, who);
  const { times } = timesIn(rows, field, who);
  return hidden(rows.filter((_, at) => times[at] >= from && times[at] <= end), { undated: times.reduce((sum, one) => sum + (one !== one), 0) });
}

const PERIOD = { minute: 60000, hour: 3.6e6, day: 8.64e7, week: 6.048e8 }, MONDAY = 4 * 8.64e7; // 1970 began on a Thursday
/** How many, or how much, in every hour, day, week or month (UTC), the empty ones too. */
function trend(rows, options) {
  const who = "q.trend", { every = "day", field, value, how: asked } = optionsIn(options, ["every", "field", "value", "how"], who), how = wantHow(asked ?? (value == null ? "count" : "mean"), who), long = PERIOD[every] ?? num(every), shift = every === "week" ? MONDAY : 0;
  if (every !== "month" && !(long > 0)) throw new Wrong(`${who}: every is "minute", "hour", "day", "week", "month" or a number of milliseconds, not "${every}".`);
  if (how !== "count" && value == null) throw new Wrong(`${who} needs value to work out the ${how}.`, 'For example { every: "day", value: "magnitude", how: "most" }.');
  rows = rowsIn(rows, who);
  const { name, times } = timesIn(rows, field, who), values = value == null ? null : numbersIn(rows, value, who).values;
  const number = every === "month" ? (time) => { const date = new Date(time); return date.getUTCFullYear() * 12 + date.getUTCMonth(); } : (time) => Math.floor((time - shift) / long), start = every === "month" ? (at) => Date.UTC(Math.floor(at / 12), ((at % 12) + 12) % 12) : (at) => at * long + shift;
  let first = Infinity, last = -Infinity;
  const lists = new Map();
  times.forEach((time, at) => { if (time !== time) return; const one = number(time); first = Math.min(first, one); last = Math.max(last, one); (lists.get(one) ?? lists.set(one, []).get(one)).push(at); });
  if (last - first >= MOST_PERIODS) throw new Wrong(`${who} would give ${many(last - first + 1)} periods, from ${written(start(first))} to ${written(start(last))}.`, "Use a longer every, or keep a shorter time with q.window first.", "limit");
  const out = [];
  for (let at = first; at <= last; at++) { const mine = lists.get(at) ?? []; out.push({ from: written(start(at)), to: written(start(at + 1)), count: mine.length, value: how === "total" && !mine.length ? 0 : worked(how, values ? mine.map((one) => values[one]) : [], mine.length) }); }
  return hidden(out, { field: name, undated: times.reduce((sum, one) => sum + (one !== one), 0) });
}

/** What changed from `a` (before) to `b` (after) for everything they share a value of `by` for. The largest change comes first. */
function compare(a, b, options) {
  const who = "q.compare", { by, value, how: asked } = optionsIn(options, ["by", "value", "how"], who), how = wantHow(asked ?? (value == null ? "count" : "total"), who);
  if (by == null) throw new Wrong(`${who} needs by: what names the same thing in both lists.`, 'For example { by: "country", value: "magnitude" }.');
  if (how !== "count" && value == null) throw new Wrong(`${who} needs value to work out the ${how}.`);
  const [before, after] = [[a, "the list before"], [b, "the list after"]].map(([list, part]) => { const rows = rowsIn(list, who, part), values = value == null ? null : numbersIn(rows, value, who).values; return new Map([...together(rows, fieldIn(rows, by, who).read)].map(([key, mine]) => [key, { rows: mine.map((at) => rows[at]), value: worked(how, values ? mine.map((at) => values[at]) : [], mine.length) }])); });
  const nothing = how === "count" ? 0 : null;
  return [...new Set([...before.keys(), ...after.keys()])].map((key) => {
    const was = before.get(key)?.value ?? nothing, is = after.get(key)?.value ?? nothing, change = was == null || is == null ? null : is - was, mine = after.get(key)?.rows ?? before.get(key).rows;
    // One thing on each side is still that thing, so it keeps its card on the map; a group gets its middle.
    const place = mine.length === 1 ? Object.fromEntries(PLACE.filter((one) => mine[0][one] !== undefined).map((one) => [one, mine[0][one]])) : middleOf(mine);
    return { key, title: String(mine.length === 1 ? mine[0].title ?? key : key), before: was, after: is, change, change_percent: change == null || !was ? null : Number(((100 * change) / Math.abs(was)).toFixed(1)), ...place };
  }).sort((x, y) => Math.abs(y.change ?? 0) - Math.abs(x.change ?? 0) || alphabet.compare(x.title, y.title));
}

/** Rows in the order they happened, with `at` from 0 (the first) to 1 (the last) for a replay. */
function replay(rows, options) {
  const who = "q.replay", { field } = optionsIn(options, ["field"], who);
  rows = rowsIn(rows, who);
  const { times } = timesIn(rows, field, who), order = [...times.keys()].filter((at) => times[at] === times[at]).sort((a, b) => times[a] - times[b] || a - b), first = times[order[0]], long = times[order.at(-1)] - first;
  return hidden(order.map((at) => ({ ...rows[at], at: long ? (times[at] - first) / long : 0 })), { from: order.length ? written(first) : null, to: order.length ? written(first + long) : null, undated: rows.length - order.length });
}

/** Small data for a chart in the app's own answer: chart({ labels, values, unit }) or chart(rows, { label, value, unit }). */
function chart(what, options) {
  let { labels, values, title = null, unit: measure = null, kind = null } = (Array.isArray(what) ? options : what) ?? {};
  if (Array.isArray(what)) { const { label = "title", value = "count" } = options ?? {}, name = fieldIn(what, label, "q.chart").read; labels = what.map(name); values = Array.from(numbersIn(what, value, "q.chart").values); }
  if (!labels?.length || labels.length !== values?.length) throw new Wrong("q.chart needs as many labels as values.", 'For example q.chart({ labels: ["Mon", "Tue"], values: [3, 5], unit: "quakes" }) or q.chart(rows, { label: "title", value: "count" }).');
  if (labels.length > 200) throw new Wrong(`q.chart takes up to 200 values, and got ${many(labels.length)}.`, "Group them first, or keep the top ones with q.rank.", "limit");
  const made = { ...(title ? { title: String(title) } : {}), ...(kind ? { kind: String(kind) } : {}), ...(measure ? { unit: String(measure) } : {}), labels: labels.map((one) => String(one ?? NONE).slice(0, 80)), values: Array.from(values, (one) => orNull(num(one))) };
  send({ type: "chart", chart: made });
  return made;
}

// --- Saving ------------------------------------------------------------------------------------------------

const APART = new Set(["_row", "lon", "lat", "height", "geometry", "grid", "layer", "card"]);
const simple = (value) => value == null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value);
/** A value a result can hold: a number, words, yes or no, a time as text, or a short list of such (for a small curve). undefined: it cannot. */
function kept(value) {
  if (typeof value === "string") return value.length > 5000 ? `${value.slice(0, 4999)}…` : value;
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return orNull(value);
  if (typeof value === "bigint") return Number(value);
  if (typeof value?.getTime === "function") return Number.isFinite(value.getTime()) ? written(value.getTime()) : null;
  if (Array.isArray(value) && value.length <= 500 && value.every((one) => simple(one) || (Array.isArray(one) && one.length <= 4 && one.every(simple)))) return value;
  return undefined;
}
/** Things the code may hand over as they are: what q.within and q.nearest gave, and published features. */
function asRow(one, who) {
  if (one?.row && Array.isArray(one.found)) return { ...one.row, near: one.found.length, ...(one.found.length ? { nearest: one.found[0].row?.title ?? null, nearest_km: one.found[0].km } : {}) };
  if (one?.type === "Feature" && one.properties) return { ...one.properties, geometry: one.geometry };
  if (Array.isArray(one) && spotOf(one)) return { lon: one[0], lat: one[1] };
  if (!one || typeof one !== "object" || Array.isArray(one)) throw new Wrong(`${who} takes rows, and one of these is ${one === null ? "null" : Array.isArray(one) ? "a list" : typeof one}.`, 'Each row is an object such as { title: "Tokyo", lon: 139.7, lat: 35.7, people: 14 }.');
  return one;
}
const same = (a, b, slack) => a === b || (a !== a && b == null) || b == null || Math.abs(a - b) <= slack; // rounding a position does not make another thing of it

async function saveRows(rows, options) {
  const who = "q.save", { name = "Query result", sort, units = {} } = optionsIn(typeof options === "string" ? { name: options } : options, ["name", "sort", "units"], who);
  let list = rowsIn(rows, who);
  if (!list.length) { note(`q.save: there was nothing to save for "${name}", so there is no result.`); return null; }
  if (list.length > limits.out) throw new Wrong(`${who} got ${many(list.length)} rows for "${name}", and a result holds at most ${many(limits.out)}.`, `Keep the most important ones: q.rank(rows, field, { top: ${limits.out} }), group them with q.group or q.cluster, or save them in parts.`, "limit");
  list = list.map((one) => asRow(one, who));
  if (sort) { const [field, order] = [sort].flat(); list = inOrder(list, field, order ?? "desc", who).rows; }
  const codes = new Map(), taken = new Map(), renamed = [], lost = new Set();
  const nameOf = (key) => {
    let code = codes.get(key);
    if (code) return code;
    code = codeOf(key);
    for (let more = 2; taken.has(code); more++) code = `${codeOf(key)}_${more}`;
    taken.set(code, key); codes.set(key, code);
    if (code !== key) renamed.push(`${key} is ${code}`);
    return code;
  };
  const out = list.map((row, number) => {
    const [from, at] = Array.isArray(row._row) ? row._row : [], source = sources[from], known = source && at < source.lon.length, fields = {};
    for (const key of Object.keys(row)) {
      if (APART.has(key) || key.startsWith("_") || row[key] === undefined || (key === "rows" && Array.isArray(row[key]))) continue; // the rows of a group stay behind
      if (thenable(row[key])) throw new Wrong(`${who}: the field "${key}" holds a Promise.`, `Put await before what gives ${key}.`);
      const value = kept(row[key]);
      if (value === undefined) lost.add(key); else fields[nameOf(key)] = value;
    }
    const lon = num(row.lon), lat = num(row.lat), height = num(row.height), shape = row.geometry?.geometry ?? row.geometry ?? null;
    const stays = known && (shape ? shape === source.geometry[at] : same(source.lon[at], row.lon, 0.006) && same(source.lat[at], row.lat, 0.006) && same(source.height[at], row.height, Math.max(100, Math.abs(source.height[at]) / 100)));
    fields.title ??= String(row.name ?? row.label ?? (Number.isFinite(row.count) ? `${name}: ${many(row.count)}` : `${name} ${number + 1}`));
    if (row.grid && row.grid !== source?.grid[at]) checkGrid(row.grid);
    return { from: known ? [from, at] : null, stays, fields, ...(stays ? {} : shape ? { geometry: shape } : Number.isFinite(lon) && Number.isFinite(lat) ? { geometry: { type: "Point", coordinates: [lon, lat, ...(height ? [height] : [])] } } : {}), ...(row.grid && row.grid !== source?.grid[at] ? { grid: row.grid } : {}) };
  });
  const measures = Object.fromEntries(Object.entries(units ?? {}).map(([key, one]) => [codes.get(key) ?? codeOf(key), String(one)]));
  if (renamed.length) note(`q.save: in the result ${renamed.slice(0, 12).join(", ")}.`);
  if (lost.size) note(`q.save left out ${[...lost].slice(0, 8).join(", ")} of "${name}": a field holds a number, words or a short list, not rows or objects.`);
  const odd = Object.keys(measures).filter((key) => !taken.has(key));
  if (odd.length) note(`q.save: units names ${odd.join(", ")}, which is no field of "${name}".`);
  const first = typeof [sort].flat()[0] === "string" ? codeOf([sort].flat()[0]) : null;
  return call("save", { name: String(name).slice(0, 120), rows: out, units: measures, ...(taken.has(first) ? { sort: { field: first, order: [sort].flat()[1] ?? "desc" } } : {}) });
}
function save(rows, options) {
  const { stack } = new Error(), one = saveRows(rows, options).catch((error) => { if (!lineOf(error)) error.stack = stack; throw error; });
  unsaved.add(one);
  one.then(() => unsaved.delete(one), () => {}); // one that failed stays, so that a forgotten await does not hide it
  return later(one, "q.save(…)");
}

const q = Object.freeze({ layer, result, area, track, tool, within, nearest, inside, overlap, distance, join, group, pivot, rank, stats, outliers, cluster, score, window, trend, compare, replay, chart, save,
  time: moment, path, along, sample, density });

// --- Running ---------------------------------------------------------------------------------------------------

const AsyncFunction = (async () => {}).constructor, LINES_ABOVE = 3; // of the function the code is wrapped in
const compile = (code) => new AsyncFunction("q", "console", `"use strict";\n${code}\n`);
function lineOf(error) {
  const line = Number(/(?:, <anonymous>|> \w*Function):(\d+)/.exec(String(error?.stack ?? ""))?.[1]); // as Chrome and Firefox write a line of code made from text
  return line > LINES_ABOVE ? line - LINES_ABOVE : null;
}
/** The line a mistake in the writing is in. A browser does not say, but the first lines up to it already give the same error. */
function lineOfSyntax(code, message) {
  const lines = code.split("\n"), same = (count) => { try { compile(lines.slice(0, count).join("\n")); return false; } catch (error) { return error.message === message; } };
  let low = 0, high = lines.length;
  while (high - low > 1) { const middle = (low + high) >> 1; if (same(middle)) high = middle; else low = middle; }
  return high;
}
/** What to try for the usual mistakes, by the browser's own words. */
function hintFor({ name, message }) {
  const missing = /^q\.(\w+) is not a function/.exec(message)?.[1];
  if (missing) return `q has: ${Object.keys(q).join(", ")}. The closest is q.${closest(missing, Object.keys(q), 1)[0]}.`;
  if (/await is only valid|await.*(async|reserved)/i.test(message)) return "await works in the code itself and in for…of, not inside a plain function given to map or forEach. Use for (const one of rows) { await … }, or await Promise.all(rows.map(async (one) => …)).";
  if (/(undefined|null) \(reading|of (undefined|null)|(undefined|null) is not an object|can't access property/i.test(message)) return "Something is empty here: a layer may give no rows and a row may lack a field. Check rows.length first, or write rows[0]?.title.";
  if (/^(document|window|fetch|map|earth|require|process|location|navigator|XMLHttpRequest|WebSocket) is not defined/i.test(message) || /(fetch|document|require) is not a function/i.test(message)) return "Only q and console are there. q.layer, q.result, q.area and q.tool read data; run_code draws.";
  if (name === "ReferenceError") return "Every name must be made first, with const or let.";
  if (/call stack/i.test(message)) return "A function calls itself without end, or a list is spread into arguments: use a loop instead of Math.max(...values), or q.stats.";
  if (name === "SyntaxError") return "Give the body of a function: statements with return at the end, no import, export or HTML.";
  return null;
}
function failed(error, code = "") {
  if (!running) return;
  running = false;
  const { name = "Error", message = String(error) } = error ?? {}, line = lineOf(error) ?? (name === "SyntaxError" ? lineOfSyntax(code, message) : null);
  send({ type: "failed", kind: error?.kind ?? "code", message: error instanceof Wrong || !error?.message ? message : `${name}: ${message}`, line, try_this: error?.try_this ?? hintFor({ name, message }) });
}
self.addEventListener("unhandledrejection", (event) => { event.preventDefault(); failed(event.reason); });

/** Wait also for what the code forgot to wait for, where it is plain what was meant: its saves, and answers put into what it returns. */
async function settledValue(value) {
  if (value && typeof value === "object" && !Array.isArray(value) && Object.values(value).some(thenable)) value = Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, one]) => [key, await one])));
  await Promise.all(unsaved);
  return value;
}

self.addEventListener("message", async (event) => {
  event.stopImmediatePropagation();
  const { data } = event;
  if (data.type === "part") waiting.get(data.id)?.parts.push(data.rows);
  else if (data.type === "reply") {
    const one = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) one?.reject(data); else one?.resolve(one.parts.length ? { ...data.value, rows: one.parts.flat() } : data.value);
  } else if (data.type === "run" && !running) {
    running = true;
    limits = { ...limits, ...data.limits };
    try {
      const value = await settledValue(await compile(data.code)(q, listener));
      if (!running) return;
      running = false;
      send({ type: "done", value: fitted(value) });
    } catch (error) { failed(error, data.code); }
  }
});
