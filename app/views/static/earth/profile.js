// What a result holds, in a few numbers: its shape, how far it reaches, what each field is like and what to be careful
// about. An AI app that has not seen the rows chooses a fitting picture from this. Nothing here touches the page.

import { codeName } from "./globe-results.js";

const MOST_FIELDS = 24, EARTH_KM = 6371, RAD = Math.PI / 180;
const PLACE = new Set(["title", "subtitle", "lon", "lat", "height", "layer", "geometry", "grid", "card", "rows", "feature"]);
// Links, inner numbers and what only names one thing say nothing about the whole.
const QUIET = /(^|_)(url|urls|link|links|image|images|icon|stream|photo|thumbnail|uuid|guid|id|ids|mmsi|imo|icao_address|squawk|row)$|^(observation_id|norad_id|source_layer|in_areas|areas|image_url|stream_url|(from|to)_(lon|lat|code)|at)$/;
const TIME_WORDS = ["event_time", "detected", "observed", "observation", "position_time", "report_time", "issued", "valid_from", "from_utc", "launch_time", "added", "updated", "time", "date", "utc", "started", "start"];
const UNITS = { km: "km", m: "m", ft: "ft", mi: "mi", nm: "nm", kt: "kt", mw: "MW", hpa: "hPa", km_h: "km/h", m_s: "m/s", ft_min: "ft/min", mph: "mph", km2: "km²", usd: "USD", percent: "%", k: "K" };
const RANKED = /magnitude|power|population|people|count|score|severity|intensity|wind|speed|height|depth|area|size|value|total/;

const empty = (value) => value == null || value === "" || value !== value;
const tidy = (number) => (Number.isInteger(number) ? number : Number(number.toPrecision(6)));

/** The value that would stand at `place` if the list were sorted. Only as much of it is sorted as that needs. */
function placeIn(list, place, low = 0, high = list.length - 1) {
  while (high > low) {
    const guess = list[(low + high) >> 1];
    let i = low, j = high;
    while (i <= j) { while (list[i] < guess) i++; while (list[j] > guess) j--; if (i <= j) { const one = list[i]; list[i++] = list[j]; list[j--] = one; } }
    if (place <= j) high = j; else if (place >= i) low = i; else break;
  }
  return list[place];
}

const STAMP = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?)?\s*(Z|UTC|GMT|[+-]\d\d:?\d\d)?$/i;
/** A moment in milliseconds, NaN when it is none. Without a zone it is UTC, as the sources publish it. */
function moment(value, numbers = false) {
  if (typeof value === "number") return numbers && value > 1e8 ? (value > 1e11 ? value : value * 1000) : NaN;
  if (typeof value?.getTime === "function") return value.getTime();
  const part = typeof value === "string" ? STAMP.exec(value.trim()) : null;
  if (!part) return typeof value === "string" && /\d{4}/.test(value) && /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(value) ? Date.parse(/(Z|GMT|UTC|[+-]\d{4})$/.test(value) ? value : `${value} UTC`) : NaN;
  const zone = /^([+-])(\d\d):?(\d\d)$/.exec(part[7] ?? "");
  return Date.UTC(part[1], part[2] - 1, part[3], part[4] ?? 0, part[5] ?? 0, part[6] ?? 0) - (zone ? (zone[1] === "-" ? -1 : 1) * (zone[2] * 60 + Number(zone[3])) * 60000 : 0);
}
const written = (time) => new Date(time).toISOString().replace(".000Z", "Z");

/** What kind of value a field holds, judged by some of its rows. */
function kindOf(name, some) {
  const numbers = some.filter((one) => typeof one === "number").length, timely = TIME_WORDS.some((word) => name.includes(word));
  if (numbers >= 0.95 * some.length) return timely && some.every((one) => one > 1e8) ? "time" : "number";
  if (some.every((one) => typeof one === "boolean" || /^(yes|no|true|false)$/i.test(one))) return "yes_no";
  if (some.filter((one) => Number.isFinite(moment(one))).length >= 0.8 * some.length) return "time";
  return Object.keys(UNITS).some((unit) => name.endsWith(`_${unit}`)) && some.every((one) => String(one).trim() && Number.isFinite(Number(one))) ? "number" : "text";
}

function numbersOf(rows, name) {
  const list = new Float64Array(rows.length);
  let count = 0, least = Infinity, most = -Infinity, sum = 0;
  for (const row of rows) { const raw = row[name]; if (empty(raw) || typeof raw === "boolean") continue; const one = Number(raw); if (!Number.isFinite(one)) continue; list[count++] = one; sum += one; if (one < least) least = one; if (one > most) most = one; }
  if (!count) return null;
  const there = list.subarray(0, count), median = (placeIn(there, count >> 1) + placeIn(there, (count - 1) >> 1)) / 2, high = placeIn(there, Math.min(count - 1, Math.floor(count * 0.9))), low = placeIn(there, Math.floor(count * 0.1));
  // Far above the usual: a few giants among small ones, or a tail that thins out slowly. This decides between a linear and a log scale.
  const usual = high - low || Math.abs(median) || 1, tail = (most - high) / usual;
  const skew = count < 8 || most === least ? "even" : tail > 8 ? "few very large" : (high - median) > 2.5 * (median - low || usual / 10) || tail > 2.5 ? "long tail" : "even";
  return { count, min: least, max: most, median, mean: sum / count, skew };
}

function timesOf(rows, name) {
  // Times written alike sort as text, so only the two ends need reading.
  let first = null, last = null, count = 0, alike = true, long = 0;
  for (const row of rows) {
    const one = row[name];
    if (empty(one)) continue;
    if (typeof one !== "string" || (long && one.length !== long) || one.charCodeAt(4) !== 45) { alike = false; break; }
    long = one.length; count++;
    if (first === null || one < first) first = one;
    if (last === null || one > last) last = one;
  }
  if (alike && count && /(\d|Z|UTC)$/.test(first) && !/[+-]\d\d:?\d\d$/.test(first.slice(11))) return { count, first: moment(first), last: moment(last) };
  let from = Infinity, to = -Infinity;
  count = 0;
  for (const row of rows) { const time = moment(row[name], true); if (time === time) { count++; if (time < from) from = time; if (time > to) to = time; } }
  return count ? { count, first: from, last: to } : null;
}

function wordsOf(rows, name) {
  const kinds = new Map();
  let count = 0;
  for (const row of rows) { const one = row[name]; if (empty(one) || typeof one === "object") continue; count++; kinds.set(one, (kinds.get(one) ?? 0) + 1); }
  const common = [];
  for (const [value, times] of kinds) { if (common.length === 5 && times <= common[4][1]) continue; let at = common.length; while (at && common[at - 1][1] < times) at--; common.splice(at, 0, [value, times]); common.length = Math.min(5, common.length); }
  return { count, kinds: kinds.size, common: common.map(([value, times]) => [typeof value === "string" ? value.slice(0, 60) : value, times]) };
}

/** One spot for each row, and which kinds of shape there are. A line or an area counts with its corners' box. */
function placesOf(rows) {
  const spots = new Float64Array(rows.length * 2).fill(NaN), shapes = { points: 0, lines: 0, areas: 0, grid: 0, table: 0 };
  const box = [Infinity, 90, -Infinity, -90], ends = [];
  let south = 90, north = -90;
  const take = (lon, lat) => { if (lat < south) south = lat; if (lat > north) north = lat; ends.push(lon); };
  const walk = (at, base) => { if (typeof at[0] !== "number") { for (const one of at) walk(one, base); return; } let [lon] = at; if (base.lon == null) base.lon = lon; else lon = base.lon + ((((lon - base.lon + 180) % 360) + 360) % 360) - 180; box[0] = Math.min(box[0], lon); box[2] = Math.max(box[2], lon); box[1] = Math.min(box[1], at[1]); box[3] = Math.max(box[3], at[1]); };
  rows.forEach((row, at) => {
    const shape = row.feature?.geometry ?? row.geometry, grid = row.grid ?? row.feature?.properties?._grid;
    if (grid?.values) { shapes.grid++; take(grid.west, grid.south); take((grid.west + (grid.east <= grid.west ? grid.east + 360 : grid.east)) / 2, grid.south); take(grid.east, grid.north); spots[2 * at] = grid.west; spots[2 * at + 1] = grid.south; return; }
    if (shape && shape.type !== "Point" && Array.isArray(shape.coordinates)) {
      box[0] = box[1] = Infinity; box[2] = box[3] = -Infinity;
      walk(shape.coordinates, {});
      if (Number.isFinite(box[0] + box[1])) { shapes[/Line/.test(shape.type) ? "lines" : /Polygon/.test(shape.type) ? "areas" : "points"]++; const middle = (box[0] + box[2]) / 2; for (const lon of [box[0], middle, box[2]]) { take(lon, box[1]); take(lon, box[3]); } spots[2 * at] = middle; spots[2 * at + 1] = (box[1] + box[3]) / 2; return; }
    }
    const lon = row.lon ?? shape?.coordinates?.[0], lat = row.lat ?? shape?.coordinates?.[1];
    if (Number.isFinite(lon) && Number.isFinite(lat)) { shapes.points++; take(lon, lat); spots[2 * at] = lon; spots[2 * at + 1] = lat; } else shapes.table++;
  });
  if (!ends.length) return { spots, shapes, bbox: null };
  // The widest stretch of longitude with nothing in it is the outside, so things around Fiji span a few degrees and not 360.
  const lons = Float64Array.from(ends, (lon) => (((lon % 360) + 360) % 360)).sort();
  let gap = lons[0] + 360 - lons[lons.length - 1], start = 0;
  for (let at = 1; at < lons.length; at++) if (lons[at] - lons[at - 1] > gap) { gap = lons[at] - lons[at - 1]; start = at; }
  const signed = (lon) => (lon > 180 ? lon - 360 : lon), west = lons[start], east = lons[(start + lons.length - 1) % lons.length];
  return { spots, shapes, wide: 360 - gap, bbox: gap < 5 ? [-180, south, 180, north] : [signed(west) === 180 && gap < 359 ? -180 : signed(west), south, signed(east), north].map((one) => Number(one.toFixed(4))) };
}

/** The most crowded places on a coarse grid, a cell together with the cells around it. */
function crowdsOf(spots, west, size) {
  const cells = new Map(), around = Math.max(1, Math.round(360 / size)), keyOf = (x, y) => (((x % around) + around) % around) * 100000 + y;
  for (let at = 0; at < spots.length; at += 2) {
    const lon = spots[at], lat = spots[at + 1];
    if (lon !== lon) continue;
    const east = (((lon - west) % 360) + 360) % 360, x = Math.floor(east / size), y = Math.floor((lat + 90) / size), key = keyOf(x, y), cell = cells.get(key);
    if (cell) { cell.count++; cell.east += east; cell.lat += lat; } else cells.set(key, { x, y, count: 1, east, lat });
  }
  const found = [];
  for (const cell of [...cells.values()].sort((a, b) => b.count - a.count)) {
    if (found.length === 5 || cell.count < 2) break;
    if (cell.used) continue;
    let count = 0, east = 0, lat = 0;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const one = cells.get(keyOf(cell.x + dx, cell.y + dy)); if (!one || one.used) continue; one.used = true; count += one.count; lat += one.lat; east += one.east - (one.x - cell.x - dx) * size * one.count; } // a cell on the other side of the seam is one turn away
    found.push({ lon: Number(((((west + east / count + 180) % 360) + 360) % 360 - 180).toFixed(2)), lat: Number((lat / count).toFixed(2)), count });
  }
  return found.sort((a, b) => b.count - a.count);
}

/**
 * The profile of a result. `items` are the things of a result (or `rows` as code gets them), `result` the server's answer
 * they came with: its field names, units, coverage and age are used where they are there.
 */
export function profileOf({ items, rows = items ?? [], name = null, layer = null, result = {} } = {}) {
  result ??= {};
  const count = rows.length, step = Math.max(1, Math.floor(count / 400)), some = rows.filter((_, at) => at % step === 0), names = new Set();
  for (const row of some) for (const key of Object.keys(row)) if (!PLACE.has(key) && !key.startsWith("_") && !QUIET.test(key)) names.add(key);
  const { spots, shapes, bbox, wide } = placesOf(rows), given = new Map(Object.entries(result.fields ?? {}));
  if (!given.size) for (const row of some.slice(0, 50)) for (const key of Object.keys(row.feature?.properties ?? {})) if (!key.startsWith("_")) given.set(codeName(key), key);
  const unitOf = (code) => result.units?.[code] ?? /\(([^()]{1,12})\)\s*$/.exec(given.get(code) ?? "")?.[1] ?? UNITS[Object.keys(UNITS).filter((one) => code.endsWith(`_${one}`)).sort((a, b) => b.length - a.length)[0]] ?? null;

  const fields = [], gaps = [], idle = [];
  for (const code of names) {
    const there = some.map((row) => row[code]).filter((one) => !empty(one));
    if (!there.length || there.every((one) => typeof one === "object" && typeof one?.getTime !== "function")) { if (!there.length) idle.push(code); continue; }
    const type = kindOf(code, there), about = { type }, share = (known) => Number((1 - known / count).toFixed(3));
    let worth = type === "number" ? 3 : type === "time" ? 2.5 : type === "yes_no" ? 1.5 : 2;
    if (type === "number") {
      const found = numbersOf(rows, code);
      if (!found) continue;
      const unit = unitOf(code);
      Object.assign(about, { ...(unit ? { unit } : {}), min: tidy(found.min), max: tidy(found.max), median: tidy(found.median), missing: share(found.count), skew: found.skew });
      worth += found.min === found.max ? -2 : (RANKED.test(code) ? 1 : 0) + (found.skew === "even" ? 0 : 0.2);
    } else if (type === "time") {
      const found = timesOf(rows, code);
      if (!found || !Number.isFinite(found.first) || !Number.isFinite(found.last)) continue;
      Object.assign(about, { min: written(found.first), max: written(found.last), missing: share(found.count) });
    } else {
      const found = wordsOf(rows, code);
      Object.assign(about, { missing: share(found.count), kinds: found.kinds, common: found.common });
      if (found.kinds > 0.9 * found.count && found.count > 20) worth -= 1; // a name of its own for each row
      if (found.kinds === 1) worth -= 1;
    }
    if (about.missing > 0.5) gaps.push([code, about.missing]);
    fields.push({ code, about, worth: worth - 2 * about.missing });
  }
  fields.sort((a, b) => b.worth - a.worth);
  const kept = fields.slice(0, MOST_FIELDS), described = Object.fromEntries(kept.map(({ code, about }) => [code, about]));

  const placed = count - shapes.table, kinds = Object.entries(shapes).filter(([kind, number]) => kind !== "table" && number > 0.01 * placed);
  const shape = !placed ? "table" : kinds.length === 1 ? kinds[0][0] : "mixed";
  let extent = null, clusters = [];
  if (bbox) {
    const [, south, , north] = bbox, middle = Math.min(Math.abs(south), Math.abs(north)) * (south * north < 0 ? 0 : 1), tall = (north - south) * 111.2, broad = Math.min(360, wide) * 111.2 * Math.cos(middle * RAD), across = Math.min(Math.PI * EARTH_KM, Math.hypot(tall, broad));
    extent = across < 5 ? "spot" : across < 150 ? "city" : across < 3000 ? "country" : across < 9000 ? "continent" : "world";
    if (placed > 4) clusters = crowdsOf(spots, bbox[0], Math.min(10, Math.max(0.005, Math.max(north - south, wide) / 24)));
  }

  const holds = (key) => some.filter((row) => !empty(row[key])).length > some.length / 2, flies = holds("norad_id") || holds("icao_address"), high = some.filter((row) => (row.height ?? 0) > 1000).length > some.length / 2;
  const asked = result.ranked_by && rows.some((row) => Number.isFinite(row[result.ranked_by])) ? result.ranked_by : null, by = asked ?? kept.find(({ about }) => about.type === "number" && about.min !== about.max)?.code ?? null, turn = asked && result.order === "asc" ? -1 : 1, top = [];
  if (by) for (const row of rows) { const value = Number(empty(row[by]) ? NaN : row[by]); if (value !== value || (top.length === 5 && turn * value <= turn * top[4][1])) continue; let at = top.length; while (at && turn * top[at - 1][1] < turn * value) at--; top.splice(at, 0, [String(row.title ?? "").slice(0, 90), value]); top.length = Math.min(5, top.length); }

  const when = kept.filter(({ about }) => about.type === "time").map(({ code }) => ({ code, rank: TIME_WORDS.findIndex((word) => code.includes(word)) })).sort((a, b) => (a.rank < 0 ? 99 : a.rank) - (b.rank < 0 ? 99 : b.rank))[0]?.code;
  const many = (number) => number.toLocaleString("en-US"), percent = (part) => `${Math.round(part * 100)}%`, warnings = [];
  if (result.stale) warnings.push(`The source did not answer, so this is its last good reading${result.fetched_at ? `, from ${result.fetched_at}` : ""}.`);
  if (result.coverage?.complete === false) warnings.push(result.coverage.reason ? `This does not cover everything asked about. ${String(result.coverage.reason).slice(0, 300)}` : "The source does not promise that this is all there is.");
  warnings.push(...(result.told ?? [])); // what the tool that found it knows about how sure it is
  if (result.matched > count) warnings.push(`${many(result.matched - count)} of ${many(result.matched)} matches are not in this result.`);
  if (placed && shapes.table) warnings.push(`${many(shapes.table)} of ${many(count)} rows have no place and cannot be drawn.`);
  gaps.sort((a, b) => a[1] - b[1]);
  if (gaps.length) warnings.push(`Often missing: ${gaps.slice(0, 5).map(([code, part]) => `${code} (${percent(part)})`).join(", ")}.`);

  return {
    ...(name ? { name } : {}), ...(layer ? { layer } : {}), count, shape, extent, bbox, fields: described, ...(fields.length > kept.length ? { more_fields: fields.slice(kept.length).map(({ code }) => code) } : {}),
    top_by: by, top: top.map(([title, value]) => [title, tidy(value)]), clusters, above_ground: flies || high, moving: flies || holds("mmsi"),
    timed: when ? { field: when, first: described[when].min, last: described[when].max } : null, warnings,
  };
}
