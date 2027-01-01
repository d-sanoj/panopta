// What the building blocks (blocks-*.js) are made with: colors, scales, plates for words, appearing, and one handle for
// everything a block put on the map. A block gives shape and motion. Colors, sizes and what goes together are the code's
// choice; what is here is only what a block uses when the code says nothing.

// More is brighter: the most stands out on dark imagery, and has a dark rim on a light map.
const RAMPS = { heat: ["#7d2618", "#b9441f", "#e78a2f", "#f8cd68", "#fff3cf"], cool: ["#1d4070", "#28628c", "#4a9fb5", "#9cd8d6", "#e4f5f3"],
  split: ["#3a80bd", "#86b9d8", "#ece9e2", "#e69a72", "#d1492f"], kinds: ["#f2c14d", "#4aa3c7", "#d65f4a", "#6d9c57", "#9a78bf"] };
const WIDTHS = { thin: 1, normal: 2, strong: 4 }, FAINT = 0.15, HALF = 0.45, APPEAR = 0.3, LETTERS = "system-ui, sans-serif";
const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
const mix = (a, b, t) => a + (b - a) * t;
const ease = (t) => { const x = clamp(t); return x * x * (3 - 2 * x); };
const finite = (value) => (value == null || value === "" || typeof value === "boolean" ? NaN : Number(value));

/** A CSS color as [red, green, blue, alpha], each 0 to 255. */
const known = new Map();
function rgbaOf(color) {
  if (Array.isArray(color)) return [color[0], color[1], color[2], color[3] ?? 255];
  if (known.has(color)) return known.get(color);
  const text = String(color).trim(), hex = /^#([0-9a-f]{3,8})$/i.exec(text)?.[1], numbers = /^rgba?\(([^)]+)\)$/i.exec(text)?.[1]?.split(/[\s,/]+/).filter(Boolean);
  let found;
  if (hex && [3, 4, 6, 8].includes(hex.length)) { const full = hex.length < 5 ? [...hex].map((one) => one + one).join("") : hex; found = [0, 2, 4, 6].map((at) => (at < full.length ? parseInt(full.slice(at, at + 2), 16) : 255)); }
  else if (numbers?.length >= 3) found = [...numbers.slice(0, 3).map(Number), Math.round((numbers[3] == null ? 1 : numbers[3].endsWith("%") ? parseFloat(numbers[3]) / 100 : Number(numbers[3])) * 255)];
  else { // a name, hsl() or anything else the browser knows: ask it
    const ink = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
    ink.fillStyle = "#010203"; ink.fillStyle = text;
    if (ink.fillStyle === "#010203") throw new Error(`"${text}" is not a CSS color.`);
    ink.clearRect(0, 0, 1, 1); ink.fillRect(0, 0, 1, 1);
    found = [...ink.getImageData(0, 0, 1, 1).data];
  }
  if (known.size > 2000) known.clear();
  known.set(color, found);
  return found;
}
/** [red, green, blue, alpha] as CSS, with its alpha times `strength`. */
const cssOf = ([r, g, b, a = 255], strength = 1) => `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${+((a / 255) * strength).toFixed(3)})`;
const fade = (color, strength) => cssOf(rgbaOf(color), strength);

/** The colors of a ramp by its name (heat, cool, split, kinds), or a list of CSS colors from least to most. */
function rampOf(ramp = "heat") {
  const list = Array.isArray(ramp) ? ramp : RAMPS[ramp] ?? (ramp ? [ramp, ramp] : null);
  if (!list?.length) throw new Error(`There is no ramp "${ramp}". Give heat, cool, split, kinds, or a list of CSS colors.`);
  return list.length === 1 ? [list[0], list[0]] : list;
}
/** A ramp as a quick function: a share from 0 to 1 gives [red, green, blue, alpha]. Made once, read often. */
function rampAt(ramp) {
  const colors = rampOf(ramp).map(rgbaOf), table = new Array(257);
  for (let at = 0; at <= 256; at++) { const x = (at / 256) * (colors.length - 1), low = Math.min(colors.length - 2, Math.floor(x)); table[at] = colors[low].map((part, i) => mix(part, colors[low + 1][i], x - low)); }
  return (share) => table[Math.round(clamp(share) * 256)];
}
/** The color of each kind of thing, in the order the kinds first appear. */
function kindsOf(names, colors = "kinds") { const list = rampOf(colors), seen = [...new Set(names)]; return new Map(seen.map((name, at) => [name, list[at % list.length]])); }

/** A number of a row: by the name of a field, by a function, or the same for all. */
function valueOf(what, fallback = NaN) {
  if (what == null) return () => fallback;
  if (typeof what === "function") return (row, at) => finite(what(row, at));
  if (typeof what === "number") return () => what;
  return (row) => finite(row[what]);
}
/** Numbers as shares from 0 to 1. `scale` is linear, sqrt or log; `low` and `high` fix the ends, so that two pictures can share them. */
function scaleOf(values, { scale = "linear", low, high } = {}) {
  let least = Infinity, most = -Infinity;
  for (const value of values) if (Number.isFinite(value)) { if (value < least) least = value; if (value > most) most = value; }
  const from = low ?? (scale === "linear" ? Math.min(0, least) : least), to = high ?? most;
  const bend = scale === "log" ? (value) => Math.log1p(Math.max(0, value - from)) : scale === "sqrt" ? (value) => Math.sqrt(Math.max(0, value - from)) : (value) => value - from, all = bend(to) || 1;
  const share = (value) => (Number.isFinite(value) ? clamp(bend(value) / all) : 0);
  return Object.assign(share, { low: from, high: to });
}

/** Rows given as rows, as one row, or as the id of a result. */
async function rowsFrom(what, options) {
  if (typeof what === "string") return map.rows(what, options);
  const rows = (Array.isArray(what) ? what : [what]).filter((row) => row != null);
  if (!rows.length) throw new Error("There are no rows to show. Give the rows of a result, or its id such as \"r1\".");
  return rows;
}
const located = (rows) => rows.filter((row) => Number.isFinite(row.lon) && Number.isFinite(row.lat));
/** A place given as its name, [lon, lat], or anything with lon and lat. */
async function spotFrom(what) {
  if (typeof what === "string") return map.place(what);
  if (Array.isArray(what)) return { lon: what[0], lat: what[1], height: what[2] };
  if (!Number.isFinite(what?.lon) || !Number.isFinite(what?.lat)) throw new Error("A place is a name, [lon, lat], or something with lon and lat.");
  return what;
}
/** An area given by its name, as a row with a geometry, or as GeoJSON: { name, geometry, row, lon, lat }. */
async function areaFrom(what) {
  if (typeof what === "string") return map.border(what);
  if (what?.geometry && /Polygon$/.test(what.geometry.type)) return { ...middleOf(what.geometry), name: what.name ?? what.title ?? what.properties?.title, geometry: what.geometry, row: what.card ? what : null };
  if (/Polygon$/.test(what?.type ?? "")) return { ...middleOf(what), geometry: what };
  if (typeof (what?.name ?? what?.country ?? what?.title) === "string") return { ...await map.border(what.name ?? what.country ?? what.title), row: what.card ? what : null };
  throw new Error("An area is the name of a country, state or city, a row with a geometry, or GeoJSON of a Polygon.");
}
/** The middle of the largest piece of an area. */
function middleOf(geometry) {
  let best = null;
  for (const [ring] of geometry?.type === "Polygon" ? [geometry.coordinates] : geometry?.type === "MultiPolygon" ? geometry.coordinates : []) {
    let twice = 0, x = 0, y = 0;
    for (let at = 0; at + 1 < ring.length; at++) { const [ax, ay] = ring[at], [bx, by] = ring[at + 1], part = ax * by - bx * ay; twice += part; x += (ax + bx) * part; y += (ay + by) * part; }
    if (twice && Math.abs(twice) > (best?.size ?? 0)) best = { size: Math.abs(twice), lon: x / (3 * twice), lat: y / (3 * twice) };
  }
  return best ? { lon: best.lon, lat: best.lat } : {};
}
/** A spot some km away along a compass heading. */
function away({ lon, lat }, heading, km) {
  const d = km / EARTH_KM, a = lat * RAD, b = heading * RAD, up = Math.asin(Math.sin(a) * Math.cos(d) + Math.cos(a) * Math.sin(d) * Math.cos(b));
  return { lon: wrap(lon + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(a), Math.cos(d) - Math.sin(a) * Math.sin(up)) / RAD), lat: up / RAD };
}
/** A circle on the round Earth as a closed ring of [lon, lat]. */
const circle = (spot, km, corners = 72) => Array.from({ length: corners + 1 }, (_, at) => { const one = away(spot, (at % corners) * (360 / corners), km); return [one.lon, one.lat]; });
const kmApart = (a, b) => apart([a.lon, a.lat], [b.lon, b.lat]) * EARTH_KM;

const isYear = (value) => Number.isInteger(value) && value >= 1000 && value <= 3000;
/** Whether a named field holds a whole year in every row that has it. */
const yearsIn = (rows, field) => Boolean(field) && rows.some((row) => row[field] != null) && rows.every((row) => row[field] == null || isYear(row[field]));
/** A moment of a row in milliseconds, from the named field or the first that holds one. */
const MOMENTS = ["time", "observed_at", "detected", "started", "updated", "date", "when", "published", "issued"];
// Sources name their times in many ways (peak_utc, raised, measured), so after the usual names any field written like a date
// counts, a day with or without its hour.
const timely = (name) => name.endsWith("_utc") || /time|date/.test(name), STAMPED = /^\d{4}-\d\d-\d\d([T ]\d\d:\d\d|$)/;
function momentOf(row, field, years = false) {
  for (const key of field ? [field] : [...MOMENTS, ...Object.keys(row).filter((one) => timely(one)), ...Object.keys(row).filter((one) => STAMPED.test(row[one]))]) {
    const value = row[key], at = typeof value === "number" ? (value > 1e11 ? value : value * 1000) : typeof value === "string" ? Date.parse(value) : NaN;
    if (Number.isFinite(at) && (typeof value === "string" || value > 1e8)) return at;
    // A field the code named that holds whole years in every row, such as the year a plant opened, is read as those years
    // (yearsIn says so). Times such as 1200 or seconds such as 1500 also fit, but not in every row.
    if (field && years && isYear(value)) return Date.UTC(value, 0, 1);
  }
  return NaN;
}

const numberText = (value) => (!Number.isFinite(value) ? "" : Math.abs(value) >= 1e9 ? `${+(value / 1e9).toFixed(1)}B` : Math.abs(value) >= 1e6 ? `${+(value / 1e6).toFixed(1)}M` : Math.abs(value) >= 1e4 ? `${Math.round(value / 1e3)}k` : Number.isInteger(value) ? value.toLocaleString("en-US") : String(+value.toFixed(Math.abs(value) < 10 ? 2 : 1)));

/** Up to three lines of words measured for a plate: { lines, width, height, draw(ctx, left, top, options) }. */
function plate(ctx, words, { size = 13, weight = 600, pad = 7 } = {}) {
  const lines = [words].flat().filter((one) => one != null && one !== "").slice(0, 3).map(String), font = (at) => `${at ? 500 : weight} ${at ? size - 1 : size}px ${LETTERS}`, step = size + 4;
  let width = 0;
  lines.forEach((line, at) => { ctx.font = font(at); width = Math.max(width, ctx.measureText(line).width); });
  const box = { width: Math.ceil(width) + pad * 2, height: lines.length * step + pad - 1 };
  return { ...box, lines, draw(ink, left, top, { color = "#ffffff", ground = "rgba(16, 18, 22, 0.86)", edge = null, strength = 1 } = {}) {
    ink.save();
    ink.globalAlpha *= strength;
    ink.beginPath(); ink.roundRect(left, top, box.width, box.height, 7); ink.fillStyle = ground; ink.fill();
    if (edge) { ink.lineWidth = 1; ink.strokeStyle = edge; ink.stroke(); }
    ink.textBaseline = "middle"; ink.textAlign = "left";
    lines.forEach((line, at) => { ink.font = font(at); ink.fillStyle = at ? fade(color, 0.78) : color; ink.fillText(line, left + pad, top + pad / 2 + step * (at + 0.5)); });
    ink.restore();
  } };
}

/**
 * How far something new has come in, 0 to 1: within a frame, `arrive(time)`. It takes the first time it hears as its
 * beginning. With less motion asked for it is there at once.
 */
function arriving(seconds = APPEAR) { let from = null; return (time, still) => { if (still) return 1; from ??= time; return ease((time - from) / seconds); }; }

/**
 * A painter that moves only for a while: `fps` until draw returns false, then it stands still and costs nothing.
 * `wake()` lets it move again.
 */
function moving(layer, draw, { fps = 30, rows = null } = {}) {
  const painter = onCanvas(layer, (frame) => { if (draw(frame) === false && !counting) painter.fps = 0; }, { fps, rows });
  return { wake: () => { painter.fps = fps; }, set rows(value) { painter.rows = value; }, remove: () => painter.remove() };
}

/** What a block has to tell about its drawing, such as rows it left out, reaches the app whether or not the code asks. */
const told = new Set();
function tell({ note, missing, left_out: left }) {
  for (const words of [note, missing?.length && `Not found: ${[missing].flat().slice(0, 12).join(", ")}.`, Number(left) > 0 && `${left} left out of the drawing.`]) if (words && !told.has(words)) { told.add(words); say(String(words)); }
}

/** Everything a block made as one thing the code can change or take away. `redo(options)` builds it anew with other options. */
function handle(parts, { redo = null, ...more } = {}) {
  let all = parts.filter(Boolean);
  tell(more);
  const drop = () => { const old = all; all = []; return Promise.all(old.map((one) => (typeof one === "function" ? one() : one.remove()))); };
  return Object.freeze({ ...more, remove: drop,
    async update(change = {}) { if (!redo) throw new Error("This one cannot be changed. Remove it and make it again."); const next = await redo(change), old = all; all = [next]; await Promise.all(old.map((one) => (typeof one === "function" ? one() : one.remove()))); } });
}
/**
 * Run a block with the options the code gave. A block reads all of its options as it starts, so what it has not read by then it
 * does not know. That is told, for a wrong name would otherwise change nothing and nobody would see why.
 */
function optioned(name, options, run) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new Error(`map.${name} takes its options in braces, such as map.${name}(rows, { }).`);
  const read = new Set(), made = run(new Proxy(options, { get: (all, key) => { read.add(key); return all[key]; } }));
  const strange = Object.keys(options).filter((key) => !read.has(key) && options[key] !== undefined && !["rows", "what"].includes(key));
  if (strange.length) { made.catch(() => {}); tell({ note: `map.${name} has no ${strange.join(", ")}, so nothing came of ${strange.length > 1 ? "them" : "it"}. It takes: ${[...read].filter((key) => typeof key === "string").join(", ")}.` }); }
  return made;
}
/** A block whose update makes it again: `make(what, options)` gives its parts, and extra methods as `more`. */
function rebuilt(name, make) {
  const build = async (what, options = {}) => {
    const { parts, more = {} } = await optioned(name, options, (seen) => make(what, seen));
    return handle(parts, { ...more, redo: (change) => build(change.rows ?? change.what ?? what, { ...options, ...change }) });
  };
  block(name, build);
}
