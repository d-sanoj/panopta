// The tools a connected MCP client has on this map (services/map_tools.py describes them to it), carried out on this page.
// Each tool does one plain thing and says what really happened, with counts and ids the app can go on with. One that
// cannot do something says why and what would work; nothing here guesses what was meant or changes what was asked.
//
// Finding never draws and drawing does not move the camera, except once for a job whose drawing nobody could see from
// where they are (services/jobs.py decides that, CHECKS below carries it out). What is drawn is the app's own code (visuals.js); there are no
// ready-made marks here. The rows of a result stay here in full; the app gets the
// count, the first few and an id, so a question about 20,000 satellites costs no more than one about two earthquakes.

import { getJSON, isShortPlusCode, resolvePlace } from "./net.js";
import { BY_ID, CONTROLS } from "./control-catalog.js";
import { profileOf } from "./profile.js";
import { createQueries } from "./queries.js";
import { isolatedWorkers } from "./isolated-worker.js";
import { identityOf } from "./same-thing.js";

const KEEP_RESULTS = 30, ROWS_SAID = 10, FIELDS_SAID = 14;
const QUIET_FIELDS = new Set(["url", "image", "image_url", "stream", "stream_url", "icon", "observation_id", "source_layer", "in_areas", "areas"]);

/** An error the app can act on. */
export class ToolError extends Error {}

/** The ids of the results an answer brought, wherever in it they are named. */
export function resultsIn(answer, deep = 3) {
  if (!answer || typeof answer !== "object" || deep < 0) return [];
  const own = (id) => (typeof id === "string" && /^r\d+$/.test(id) ? [id] : []);
  return [...new Set(Array.isArray(answer) ? answer.flatMap((one) => (typeof one === "string" ? own(one) : resultsIn(one, deep - 1)))
    : Object.entries(answer).flatMap(([key, value]) => (key === "result" ? own(value) : key === "rows" ? [] : resultsIn(value, deep - 1))))];
}

const SUMS = {
  count: (numbers, items) => items.length, total: (numbers) => numbers.reduce((sum, one) => sum + one, 0), mean: (numbers) => numbers.reduce((sum, one) => sum + one, 0) / numbers.length,
  most: (numbers) => numbers.reduce((best, one) => Math.max(best, one), -Infinity), least: (numbers) => numbers.reduce((best, one) => Math.min(best, one), Infinity),
};
/** Whether a number of an answer is really in the result it names. Gives null, or what is wrong. */
export function traceNumber({ value, from, row, field, times = 1 }, set) {
  if (!set) return `There is no result ${from}.`;
  const { items } = set, close = (actual) => {
    const digits = /\.(\d+)$/.exec(String(value))?.[1].length ?? 0; // 5.4 stands for 5.43, and 5,400 for 5,423
    return Math.abs(value - actual * times) <= Math.max(0.5 * 10 ** -digits, Math.abs(actual * times) * 0.01) + 1e-9;
  };
  const [how, of] = String(field ?? "count").split(/:(.*)/);
  if (row == null) {
    if (!Object.hasOwn(SUMS, how) || (how !== "count" && !of)) return `Give row with ${field}, or a field such as count, total:${field}, mean:${field}, most:${field} or least:${field}.`;
    const numbers = how === "count" ? [] : items.map((item) => Number(item[of] ?? NaN)).filter(Number.isFinite);
    if (how !== "count" && !numbers.length) return `${from} has no numbers in ${of}.`;
    const actual = SUMS[how](numbers, items);
    return close(actual) || (how === "count" && set.result?.matched === value) ? null : `${from} says ${tidy(actual)} for ${field ?? "count"}, not ${value}.`;
  }
  const item = items[row - 1];
  if (!item) return `${from} has rows 1 to ${items.length}.`;
  if (!field) return "Give the field the number is from.";
  if (item[field] == null) return `Row ${row} of ${from} has no ${field}. It has: ${Object.keys(item).filter((key) => !QUIET_FIELDS.has(key) && key !== "feature").slice(0, 16).join(", ")}.`;
  const actual = Number(item[field]);
  return Number.isFinite(actual) && close(actual) ? null : `Row ${row} of ${from} says ${tidy(item[field])} for ${field}, not ${value}.`;
}

// Actions that answer something and also fly there. Asked for the weather in Delhi, nobody asked to go to Delhi.
const ALSO_FLIES = new Set(["weather_here", "satellite_pass", "navigate", "show_on_map", "mark_place", "population_near"]);

const KIND = { string: "text", number: "a number", integer: "a whole number", boolean: "true or false", array: "a list", object: "named values" };

/**
 * Arguments as the tool's schema wants them. Small slips of form are put right, where only one reading is possible: "5"
 * for 5, one thing where a list goes, a bare name where a place goes. Anything else is an error that names the choices.
 */
export function fit(schema, value, path = "") {
  const at = path || "arguments";
  if (schema.type === "array") {
    const list = Array.isArray(value) ? value : [value];
    return list.filter((one) => one != null).map((one, index) => fit(schema.items ?? {}, one, `${path}[${index + 1}]`));
  }
  if (schema.type === "object") {
    if (typeof value === "string" && /^\s*\{/.test(value)) { try { value = JSON.parse(value); } catch { /* said below */ } }
    if (typeof value === "string" && schema.properties?.place) value = { place: value };
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new ToolError(`${at} must be named values${schema.properties ? `: ${Object.keys(schema.properties).join(", ")}` : ""}.`);
    if (!schema.properties || schema.additionalProperties === true) return value;
    const out = {};
    for (const [key, part] of Object.entries(value)) {
      if (part === null || part === undefined || part === "") continue;
      if (!Object.hasOwn(schema.properties, key)) throw new ToolError(`${at} has no "${key}". It takes: ${Object.keys(schema.properties).join(", ") || "nothing"}.`);
      // "none" in a part that may be left out means it was left out.
      if (/^(none|null|undefined)$/.test(part) && !(schema.required ?? []).includes(key) && !schema.properties[key].enum?.includes(part)) continue;
      out[key] = fit(schema.properties[key], part, path ? `${path}.${key}` : key);
    }
    const missing = (schema.required ?? []).filter((key) => out[key] === undefined);
    if (missing.length) throw new ToolError(`${at} needs ${missing.join(" and ")}.`);
    return out;
  }
  if ((schema.type === "number" || schema.type === "integer") && typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) value = Number(value);
  if (schema.type === "boolean" && (value === "true" || value === "false")) value = value === "true";
  if (schema.type === "string" && typeof value === "number") value = String(value);
  const right = { string: typeof value === "string", number: Number.isFinite(value), integer: Number.isInteger(value), boolean: typeof value === "boolean" }[schema.type] ?? true;
  if (!right) throw new ToolError(`${at} must be ${KIND[schema.type]}.`);
  if (schema.enum && !schema.enum.includes(value)) throw new ToolError(`${at} "${value}" is not one of: ${schema.enum.join(", ")}.`);
  return value;
}

const words = (text) => String(text ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
// "fires" is fire, "volcanoes" volcano and "boxes" box.
const stem = (word) => word.replace(/(?<=[a-z]{2})ies$/, "y").replace(/(?<=[a-z]{2}(?:s|x|z|ch|sh|o))es$/, "").replace(/(?<=[a-z]{2}[^s])s$/, "").replace(/(?<=[a-z]{3})(ing|ed)$/, "");

const LOCKED = "Operator opt-in required"; // a layer whose terms the server's owner has not accepted

// Words that name nothing: without this, "show me" finds the state of Maine.
const FILLER = new Set(["show", "me", "my", "the", "an", "of", "over", "in", "on", "to", "and", "or", "please", "can", "you", "is", "are", "it", "with", "for", "turn", "switch", "put", "make", "what", "which", "how", "has", "have", "there", "now"]);

/** One letter wrong, missing, extra or swapped: "flor" for "floor". Short words are too alike to forgive. */
function slip(a, b) {
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 4 || a[0] !== b[0]) return false;
  let at = 0;
  while (at < a.length && a[at] === b[at]) at++;
  const rest = (word, from) => word.slice(from);
  return rest(a, at + 1) === rest(b, at + 1) || rest(a, at + 1) === rest(b, at) || rest(a, at) === rest(b, at + 1)
    || (a[at] === b[at + 1] && a[at + 1] === b[at] && rest(a, at + 2) === rest(b, at + 2));
}

/** How well a word fits one of a set: whole, nearly whole ("labels" for "label"), with one slip, or only its beginning. */
function likeness(set, word) {
  if (set.has(word)) return 1;
  if (word.length < 4) return 0;
  let best = 0;
  for (const other of set) {
    if (other.length < 4) continue;
    if (other.startsWith(word) || word.startsWith(other)) best = Math.max(best, Math.abs(other.length - word.length) <= 2 ? 0.95 : 0.5);
    else if (other.endsWith(word) || word.endsWith(other)) best = Math.max(best, 0.6); // "wildfire" is a fire
    // A missing or extra letter is the commoner slip: "countr" is "counter" before it is "county".
    else if (slip(word, other)) best = Math.max(best, other.length === word.length ? 0.55 : 0.8);
  }
  return best;
}

/**
 * The entries that best fit some words. A word in the name counts most, and a rare word more than a common one. With
 * `spread`, a word already answered counts less for the next pick, so a request for two things finds both.
 */
export function rank(query, entries, most = 12, { spread = false } = {}) {
  const wanted = [...new Set(words(query).filter((word) => !FILLER.has(word)).map(stem))].filter((word) => word.length > 1);
  const read = entries.map((entry) => {
    const name = new Set(words(entry.name).filter((word) => !FILLER.has(word)).map(stem)), id = new Set(words(entry.id).map(stem)), about = new Set(words(entry.about).map(stem));
    return { entry, size: Math.sqrt(1 + name.size / 6), hits: wanted.map((word) => Math.max(3 * likeness(name, word), 2.5 * likeness(id, word), likeness(about, word))),
      // Short words are too alike to count alone, but "see flor" is nearer to "sea floor" than to any other floor.
      near: wanted.map((word) => (word.length === 3 && !name.has(word) && [...name].some((other) => other.length === 3 && other[0] === word[0] && other[1] === word[1]) ? 2 : 0)) };
  });
  const rare = wanted.map((_, at) => Math.log(1 + read.length / (1 + read.filter((one) => one.hits[at]).length)));
  const score = (one, left) => {
    const sum = one.hits.reduce((all, hit, at) => all + hit * rare[at] * left[at], 0);
    return (sum && sum + one.near.reduce((all, hit, at) => all + hit * rare[at] * left[at], 0)) / one.size;
  };
  const all = wanted.map(() => 1), scored = read.map((one) => ({ one, score: score(one, all) })).filter((row) => row.score > 0).sort((a, b) => b.score - a.score);
  // What fits far worse than the best shares only a common word with it ("turn on"), and a list of those invites a wrong pick.
  const good = scored.filter((row) => row.score >= scored[0].score * 0.3).map((row) => row.one);
  if (!spread) return good.slice(0, most).map((one) => one.entry);
  const picked = [], left = [...all];
  while (good.length && picked.length < most) {
    let best = 0;
    for (let at = 1; at < good.length; at++) if (score(good[at], left) > score(good[best], left)) best = at;
    const [one] = good.splice(best, 1);
    picked.push(one.entry);
    one.hits.forEach((hit, at) => { if (hit >= 1.5) left[at] *= 0.4; });
  }
  return picked;
}

const tidy = (value) => (typeof value === "number" ? (Number.isInteger(value) ? value : Number(value.toFixed(Math.abs(value) < 1 ? 4 : 3))) : typeof value === "string" && value.length > 90 ? `${value.slice(0, 89)}…` : value);

/** One row as the app reads it: its number, name, place and plain values. Links and inner ids stay behind. */
export function brief(item, number, fields = null) {
  const row = { n: number, title: tidy(item.title) };
  const keys = fields ?? Object.keys(item).filter((key) => !QUIET_FIELDS.has(key) && key !== "title" && key !== "lat" && key !== "lon").slice(0, FIELDS_SAID);
  for (const key of keys) if (item[key] != null && typeof item[key] !== "object") row[key] = tidy(item[key]);
  if (Number.isFinite(item.lat)) Object.assign(row, { lat: Number(item.lat.toFixed(3)), lon: Number(item.lon.toFixed(3)) });
  return row;
}

/** Any value cut down to what a message can carry, saying what was left out. */
export function clip(value, most = 6000) {
  const text = JSON.stringify(value ?? null);
  if (text.length <= most) return value ?? null;
  if (Array.isArray(value)) {
    const kept = [];
    let used = 2;
    for (const one of value) { const size = JSON.stringify(one ?? null).length + 1; if (used + size > most - 80) break; used += size; kept.push(one); }
    if (kept.length) return { first: kept, left_out: value.length - kept.length };
  }
  // A tool's answer keeps its form: its longest lists lose entries from the end, never the counts and ids around them.
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const kept = Object.fromEntries(Object.entries(value).map(([key, one]) => [key, Array.isArray(one) ? [...one] : one])), cut = {};
    const size = (key) => JSON.stringify(kept[key]).length;
    while (JSON.stringify(kept).length > most - 120) {
      const key = Object.keys(kept).filter((one) => Array.isArray(kept[one]) && kept[one].length > 1).sort((a, b) => size(b) - size(a))[0];
      if (!key) break;
      const gone = Math.ceil(kept[key].length / 8);
      kept[key].splice(-gone);
      cut[key] = (cut[key] ?? 0) + gone;
    }
    if (Object.keys(cut).length) kept.left_out_here = cut;
    if (JSON.stringify(kept).length <= most) return kept;
  }
  return { shortened: `${text.slice(0, most - 100)}…`, characters: text.length };
}

/** What one call is doing, in a few plain words, for the list of steps. */
export function stepText(name, args = {}, titleOf = () => null) {
  const called = (id, row) => titleOf(id, row) ?? `${id}${row ? ` number ${row}` : ""}`;
  const places = (list) => [list].flat().filter(Boolean).map((area) => area?.place ?? (area?.result && called(area.result, area.item)) ?? (area?.view ? "the view" : area?.pointer ? "the pointer" : area?.polygon || area?.lat != null ? "an area" : typeof area === "string" ? area : "")).filter(Boolean).slice(0, 3).join(", ");
  const said = {
    look_at_map: () => "Look at the map",
    find_capability: () => `Look for “${args.about ?? ""}”`,
    describe_layer: () => `Read what ${args.layer} holds`,
    query_data: () => `Search ${args.name ? `${args.layer} for ${args.name}` : args.layer}${places(args.areas) ? ` in ${places(args.areas)}` : ""}${args.rank?.by ? `, ${args.rank.order === "asc" ? "lowest" : "highest"} ${String(args.rank.by).replaceAll("_", " ")} first` : ""}`,
    flight_paths: () => `Find flights from ${args.from ?? ""} to ${args.to ?? ""}`,
    earthquake: () => `Look into the earthquake ${[args.result ? called(args.result, args.item ?? 1) : args.place ?? args.event_id, args.when].filter(Boolean).join(", ")}`,
    disaster: () => `Look into the ${args.kind ?? "disaster"} ${[args.result ? called(args.result, args.item ?? 1) : args.name ?? args.place ?? args.event_id, args.when].filter(Boolean).join(", ")}`,
    weather_field: () => `Read the weather over ${args.place ?? "the world"}`,
    take_picture: () => "Look at the picture",
    // The job's own checks, which Panopta asks of the page: named for the person, not by their tool names.
    measure: () => "Measure the drawing",
    trace: () => "Check where each number comes from",
    go_to_drawing: () => "Go to the drawing",
    read_rows: () => `Read more of ${called(args.result)}`,
    run_query: () => `Work out ${args.title ?? ""}`,
    run_code: () => `Draw ${args.title ?? ""}`,
    move_camera: () => `Go to ${args.place ?? (args.result ? called(args.result, args.item) : args.motion?.replaceAll("_", " ") ?? `${args.lat}, ${args.lon}`)}`,
    follow: () => (args.stop ? "Stop following" : `Follow ${called(args.result, args.item ?? 1)}`),
    set_layer: () => `${args.on === false ? "Turn off" : args.on ? "Turn on" : "Change"} ${args.layer}`,
    use_capability: () => `Use ${String(args.name ?? "").replaceAll("_", " ")}`,
    remove: () => `Remove ${titleOf(args.what) ?? String(args.what ?? "").replaceAll("_", " ")}`,
  }[name];
  return (said ? said() : name).replace(/\s+/g, " ").trim().slice(0, 110);
}

/** The middle of the largest piece of an area: where its name or number belongs. */
export function middleOf(geometry) {
  let best = null;
  for (const [ring] of geometry?.type === "Polygon" ? [geometry.coordinates] : geometry?.type === "MultiPolygon" ? geometry.coordinates : []) {
    let twice = 0, x = 0, y = 0;
    for (let at = 0; at + 1 < ring.length; at++) {
      const [ax, ay] = ring[at], [bx, by] = ring[at + 1], part = ax * by - bx * ay;
      twice += part; x += (ax + bx) * part; y += (ay + by) * part;
    }
    if (twice && Math.abs(twice) > (best?.size ?? 0)) best = { size: Math.abs(twice), lon: x / (3 * twice), lat: y / (3 * twice) };
  }
  return best ? { lon: best.lon, lat: best.lat } : {};
}

/** `globe` is globe-results.js, `visuals` runs the app's own code (visuals.js); `dispatcher`, `workspace` and `layers` are the app's. */
export function createMapTools({ api, specs, flyToPoints, timemachine, globe, visuals, layers, dispatcher, workspace, earth, results: panel, context, pointer }) {
  const kept = new Map(); // result id → set
  let serial = 0, drawn = 0;

  const name = (id) => layers.state(id)?.layer.name ?? id;

  function keep(set) {
    const there = [...kept].find(([, one]) => one === set);
    if (there) return there[0];
    const id = `r${++serial}`;
    kept.set(id, set);
    while (kept.size > KEEP_RESULTS) kept.delete([...kept].find(([, one]) => !globe.shown.includes(one))?.[0] ?? kept.keys().next().value);
    return id;
  }

  function result(id) {
    const set = kept.get(String(id ?? "").trim());
    if (!set) throw new ToolError(`There is no result called ${id}.${kept.size ? ` There ${kept.size === 1 ? "is" : "are"}: ${[...kept].slice(-8).map(([key, one]) => `${key} (${one.name})`).join(", ")}.` : " Use query_data first."}`);
    return set;
  }

  function itemsIn(id, numbers) {
    const set = result(id);
    if (numbers == null) return set.items;
    return [numbers].flat().map((number) => {
      if (!set.items[number - 1]) throw new ToolError(`${id} has rows 1 to ${set.items.length}, so there is no row ${number}.`);
      return set.items[number - 1];
    });
  }

  const thingOf = (item) => { const spot = globe.spot(item); return { item, lon: spot.lon, lat: spot.lat, height: spot.height || 0 }; };

  /** The thing of a result whose name is exactly these words, newest result first: "East of Hokkaido, Japan" is that quake. */
  function namedThing(text) {
    const wanted = words(text).join(" ");
    for (const set of [...kept.values()].reverse()) {
      const item = set.items.length <= 2000 && set.items.find((one) => words(one.title).join(" ") === wanted);
      if (item && Number.isFinite(thingOf(item).lon)) return item;
    }
    return null;
  }

  /** A result's id written where a place goes ("r1", "r1#2"): { result, item }. There are real places called R1. */
  function asResult(text) {
    const row = /^(r\d+)(?:#(\d+))?$/i.exec(String(text ?? "").trim()), id = row?.[1].toLowerCase();
    return id && kept.has(id) ? { result: id, ...(row[2] ? { item: Number(row[2]) } : {}) } : null;
  }

  async function placeOf(text, signal) {
    signal?.throwIfAborted();
    const thing = namedThing(text);
    if (thing) return thingOf(thing);
    try {
      // Where the person looks is no hint of which place they mean: resolvePlace would answer with that very spot. Only a short plus code is read from there.
      const found = await resolvePlace(api, text, isShortPlusCode(text) ? earth.center() : null);
      return { name: found.name, lon: found.lon, lat: found.lat };
    } catch (error) { throw new ToolError(`${text}: ${error.message}`); }
  }

  // --- Areas -------------------------------------------------------------------------------------

  async function areaOf(given, signal) {
    const { place: called, ...others } = given, meant = !others.result && asResult(called), area = meant ? { ...others, ...meant } : given;
    const { radius_km: far } = area, parts = [];
    if (area.place) {
      // A border where the place has one. A spot without one needs a distance, measured from its middle.
      if (far) {
        const region = await getJSON(`${api}/regions?q=${encodeURIComponent(area.place)}`, { signal }).catch((error) => { if (signal?.aborted) throw error; return null; });
        // "Within 50 km of Dallas" means from the middle of the city; of Japan, from its border. A name can be both, as
        // Tokyo is a province that reaches far out to sea: where the region holds a city of its own name, that is meant.
        const city = region && await resolvePlace(api, area.place).catch(() => null);
        const [w, s, e, n] = region?.bbox ?? [], inside = city && city.lat >= s && city.lat <= n && (w <= e ? city.lon >= w && city.lon <= e : city.lon >= w || city.lon <= e);
        if (region && !(inside && city.kind === "city")) parts.push({ region: area.place, around_km: Math.min(2000, far) });
        else { const spot = inside ? city : await placeOf(area.place, signal); parts.push({ name: String(spot.name ?? spot.item.title).slice(0, 100), lat: spot.lat, lon: spot.lon, radius_km: far }); }
      } else parts.push({ region: area.place });
    }
    if (area.result) {
      const set = result(area.result);
      if (far || area.item) {
        if (!far) throw new ToolError("Give radius_km to search around a row.");
        const things = itemsIn(area.result, area.item ?? undefined).map(thingOf).filter((one) => Number.isFinite(one.lon));
        if (!things.length) throw new ToolError(`${area.result} has no things with a position to measure from.`);
        if (things.length > 200) throw new ToolError(`Measuring around a result works for up to 200 things, and ${area.result} has ${things.length}. Narrow it first.`);
        parts.push({ name: things.length === 1 ? String(things[0].item.title).slice(0, 90) : `around ${area.result}`, centers: things.map((one) => [one.lon, one.lat]), radius_km: far });
      } else if (set.result.result_id) parts.push({ name: area.result, within: set.result.result_id });
      else throw new ToolError(`${area.result} cannot be searched again. Query the layer with the same filters instead.`);
    }
    if (area.lat != null || area.lon != null) {
      if (area.lat == null || area.lon == null || !far) throw new ToolError("A spot needs lat, lon and radius_km.");
      parts.push({ lat: area.lat, lon: area.lon, radius_km: far });
    }
    if (area.pointer) {
      const spot = pointer();
      if (!spot) throw new ToolError("The mouse is not over the globe.");
      if (!far) throw new ToolError("Give radius_km to search around the pointer.");
      parts.push({ name: "the pointer", lat: spot.lat, lon: spot.lon, radius_km: far });
    }
    if (area.polygon) parts.push({ polygon: area.polygon.slice(0, 500) });
    if (area.view) parts.push({ name: "the current view", ...globe.viewArea() });
    if (!parts.length) parts.push({ world: true });
    return parts.length === 1 ? parts[0] : { all: parts };
  }

  // --- Finding -----------------------------------------------------------------------------------

  // A layer has no field for the place a thing is in, but "country is Japan" can only mean the area.
  const PLACE_FIELDS = new Set(["place", "location", "region", "country", "state", "city", "area"]);
  async function query(asked, about) {
    try { return await search(asked, about); } catch (error) {
      const field = /^Unknown field (\w+)/.exec(error.message)?.[1], rule = asked.filters?.find((one) => one.field === field);
      const places = [rule?.value].flat().filter((value) => typeof value === "string" && value.trim());
      if (!PLACE_FIELDS.has(field) || asked.areas?.some((area) => Object.keys(area).length) || !places.length || !["=", "in", "contains"].includes(rule.op ?? "=")) throw error;
      const filters = asked.filters.filter((one) => one !== rule);
      return { ...await search({ ...asked, filters: filters.length ? filters : undefined, areas: places.map((place) => ({ place })) }, about), read_as: `${field} was read as an area: ${places.join(", ")}.` };
    }
  }

  async function search({ layer, areas, except_areas: except, filters, rank: order, inside_result: inside, name: called, ...rest }, { signal }) {
    // Groups come with the largest first, so ranking by what they are grouped by asks for nothing more.
    const rank = rest.group_by && order?.by === rest.group_by ? null : order;
    const { top: limit, in_each_area: each } = rank ?? {};
    const body = { layer, raw: true, save: true, ...rest, ...(rank ? { sort: rank.by, order: rank.order ?? (rank.by === "distance_km" ? "asc" : "desc") } : {}) };
    const filled = areas?.filter((area) => Object.keys(area).length && !(Object.keys(area).length === 1 && area.world));
    const made = [];
    // Inside an earlier result and an area at once means where the two overlap.
    for (const area of filled?.length ? filled : inside ? [{}] : []) made.push(await areaOf(inside ? { ...area, result: inside } : area, signal));
    const without = [];
    for (const area of except ?? []) without.push(await areaOf(area, signal));
    if (without.length) body.areas = (made.length ? made : [{ world: true }]).map((area) => ({ ...area, without }));
    else if (made.length) body.areas = made;
    // Feeds that are read around a spot are asked about where the person is looking.
    else Object.assign(body, (({ lat, lon }) => ({ lat, lon }))(earth.center()));
    if (filters?.length) body.filters = filters.map((rule) => (rule.any ? { any: rule.any.map(numeric) } : numeric(rule)));
    if (called) Object.assign(body, { name: called, limit: 20 });
    const most = limit ? Math.max(1, limit) : null;
    if (most && most <= 100) { body.limit = most; if (each && made.length > 1) body.limit_each = true; }
    if (!called && !body.limit) body.map_selection = true;
    const found = await getJSON(`${api}/capabilities/query_layer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
    signal?.throwIfAborted();
    // Where the person happens to look is not a place anything was measured from.
    if (!filled?.some((area) => area.radius_km) && rank?.by !== "distance_km") for (const feature of found.features ?? []) delete feature.distance_km;
    const set = globe.keep(found, layer, called ? String(called) : describe(found, layer, { limit: most, sort: rank?.by, hours: rest.last_hours }));
    if (most > 100 && set.items.length > most) {
      // The service ranks at most 100 at a time, so a longer list is cut here from all of them in order.
      set.items = set.items.slice(0, most);
      set.groups = [{ ...set.groups[0], name: set.name, whole: true, keys: globe.keep({ ...found, areas: undefined }, layer, set.name, set.items).groups[0].keys }];
      delete set.result.result_id;
    }
    // "How many of them" searched everywhere gives a right number for another question.
    // A subject goes by several ids (flights, all-aircraft), so what counts is the layers its things came from.
    const parts = await layerParts(layer).catch(() => [layer]);
    const before = !inside && !filled?.length && (filters?.length || rank || rest.measure || rest.group_by)
      ? [...kept].findLast(([, one]) => one.items.length < found.examined && one.items.some((item) => item.layer === layer || parts.includes(item.layer))) : null;
    const id = keep(set);
    return {
      result: id, layer, what: set.name, matched: found.matched, in_result: set.items.length, examined: found.examined,
      ...(before ? { searched_everything: `This looked at all of ${layer}, not at ${before[0]} (${before[1].name}, ${before[1].items.length}). For those, use inside_result: ${before[0]}.` } : {}),
      coverage: { complete: found.coverage?.complete ?? null, ...(found.coverage?.reason ? { reason: found.coverage.reason } : {}) },
      as_of: found.fetched_at, ...(found.stale ? { stale: true } : {}),
      ...(found.note ? { note: tidy(String(found.note).slice(0, 300)) } : {}),
      ...(found.areas ? { areas: found.areas.map((area) => ({ name: area.name, matched: area.matched, ...(area.error ? { error: area.error } : {}) })) } : {}),
      ...(called && !found.matched ? { nothing_called_that: `No name matches “${called}”. name looks for a proper name; for the strongest, largest, fastest or newest, use rank.` } : {}),
      ...(!called && !found.matched && filters?.length && !filled?.length ? { nothing_matched: "No row fits these filters. To look in a place, use areas instead of a text filter." } : {}),
      ...(rest.last_hours ? { time: `Only the last ${rest.last_hours} hours were searched, because last_hours says so. Without it, everything the layer holds is.` } : {}),
      ...(scopeNote(found) ? { searched: scopeNote(found) } : {}),
      ...(found.stats ? { stats: found.stats } : {}), ...(found.groups ? { groups: found.groups } : {}),
      ...(found.name_match?.similar?.length ? { similar_names: found.name_match.similar } : {}),
      fields: Object.keys(found.fields ?? {}).filter((key) => !QUIET_FIELDS.has(key)),
      rows_order: rank ? `${body.order === "asc" ? "lowest" : "highest"} ${rank.by} first` : "none: these are just the first rows, not the largest, fastest or nearest. Use rank, stats or groups for that.",
      rows: set.items.slice(0, ROWS_SAID).map((item, index) => brief(item, index + 1)),
      ...(found.matched > set.items.length ? { left_out: `${(found.matched - set.items.length).toLocaleString("en-US")} of the ${found.matched.toLocaleString("en-US")} matches are not in this result${most ? `, because top is ${most}` : ", so a drawing of it lacks them. For all of them, search one area at a time, and say so if some are missing"}.` } : {}),
      ...(set.items.length > ROWS_SAID ? { more: `${set.items.length - ROWS_SAID} more rows; read_rows gives them.` } : {}),
    };
  }
  // A comparison is always about a number, also when the app wrote it as text.
  const numeric = (rule) => {
    const one = (value) => ([">", ">=", "<", "<=", "between"].includes(rule.op) && typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : value);
    return { ...rule, value: Array.isArray(rule.value) ? rule.value.map(one) : one(rule.value) };
  };
  const scopeNote = (found) => (found.scope?.areas ?? []).map((area) => [area.name, area.could_also_be?.length ? `(could also be ${area.could_also_be.slice(0, 2).join(", ")})` : ""].filter(Boolean).join(" ")).join("; ");
  const describe = (found, layer, { limit, sort, hours }) => [limit && sort ? `Top ${limit}` : "", found.layer_name ?? name(layer), found.areas?.length ? `in ${found.areas.map((area) => String(area.name ?? "an area").split(",")[0]).slice(0, 4).join(", ")}` : found.region ? `in ${found.region}` : "", hours ? `in the last ${hours === 1 ? "hour" : `${hours} hours`}` : ""].filter(Boolean).join(" ");

  // --- What there is -----------------------------------------------------------------------------

  /** A layer by the name that means only it. "satellites" means every satellite, so the layer with that id, which holds
   *  the brightest, goes by another one. */
  let wholes = {};
  const callName = (id, whole = {}) => (whole[id] ? Object.keys(whole).find((key) => whole[key] === id) ?? id : id);

  /** Well-known places called this. A place is in no layer list, so "Apple Park" would otherwise look like nothing at all. */
  async function placesCalled(text, signal) {
    // "show me the Taj Mahal" names the Taj Mahal. Only the ends are trimmed: the Isle of Man keeps its "of".
    const parts = text.trim().split(/\s+/), idle = (word) => word != null && (!words(word).length || words(word).every((one) => FILLER.has(one)));
    while (idle(parts[0])) parts.shift();
    while (idle(parts.at(-1))) parts.pop();
    const called = parts.join(" "), said = words(called);
    if (!said.length || said.length > 6) return [];
    const found = await getJSON(`${api}/places?bundled=true&q=${encodeURIComponent(called.slice(0, 100))}`, { signal }).catch((error) => { if (signal?.aborted) throw error; return []; });
    return (Array.isArray(found) ? found : []).filter((one) => {
      const title = words(one.properties?.title ?? ""), code = /\(([A-Z0-9]{3,4})\)$/.exec(one.properties?.title ?? "")?.[1].toLowerCase();
      // One word inside a longer name is a coincidence more often than not: "volcanoes" is no request for a park.
      return said.length > 1 ? said.every((word) => title.includes(word)) : code === said[0] || title.join(" ") === said[0];
    }).slice(0, 3).map((one) => ({ name: one.properties.title, is: one.properties.subtitle, lat: tidy(one.geometry.coordinates[1]), lon: tidy(one.geometry.coordinates[0]) }));
  }

  /** What fits a request best among everything there is, the best first whatever its kind, one line each. */
  async function closest(text, signal, { most = 8, without = null } = {}) {
    const { actions, datasets, whole, tools } = await specs();
    const entries = [...tools.map(({ name, description = "" }) => ({ id: name, name: name.replaceAll("_", " "), about: description, kind: "tool", line: `tool ${name}: ${description.slice(0, 140)}` })),
      ...Object.keys(datasets).map((id) => ({ id, name: id.replaceAll("-", " "), about: "", kind: "layer", line: `layer ${id}: every source at once` })),
      ...layers.catalog.filter((layer) => layer.access !== LOCKED).map((layer) => ({ id: layer.id, name: layer.name, about: `${layer.category} ${layer.description ?? ""}`, kind: "layer", line: `layer ${callName(layer.id, whole)}: ${layer.name}` })),
      ...Object.entries(actions).filter(([, spec]) => spec.offered).map(([id, spec]) => ({ id, name: id.replaceAll("_", " "), about: spec.description, kind: "action", line: `use_capability name "${id}": ${spec.description.slice(0, 80)}` })),
      ...CONTROLS.filter((entry) => !entry.self).map((entry) => ({ id: entry.id, name: entry.does, about: "", kind: "control", line: `use_capability name "${entry.id}"${entry.input === "press" ? "" : `, value ${entry.input === "toggle" ? "true or false" : entry.input}`}: ${entry.does}` }))];
    const spots = await placesCalled(text, signal);
    return [...spots.map((one) => `place ${one.name}: ${one.is}. Not a layer; it is at latitude ${one.lat}, longitude ${one.lon}`), ...rank(text, entries, most, { spread: true }).filter((one) => one.kind !== without).map((one) => one.line)];
  }

  /** The layers that fit by meaning, as the server ranks them. Without an answer the words of their names decide. */
  async function byMeaning(about, most, signal) {
    const found = await getJSON(`${api}/live/meaning?most=${most}&q=${encodeURIComponent(String(about ?? "").slice(0, 400) || "anything")}`, { signal }).catch((error) => { if (signal?.aborted) throw error; return null; });
    return Array.isArray(found) && found.length ? found : null;
  }

  async function capabilities({ about, kind = "any" }, { signal } = {}) {
    const { actions, datasets, whole } = await specs();
    const out = {};
    if (kind === "any" || kind === "layer") {
      const entries = [...Object.entries(datasets).map(([id, parts]) => ({ id, name: id.replaceAll("-", " "), about: parts.map(name).join(" "), parts })),
        ...layers.catalog.map((layer) => ({ id: layer.id, name: layer.name, about: `${layer.category} ${layer.description ?? ""}`, layer }))];
      const most = kind === "layer" ? 16 : 10, meant = await byMeaning(about, most, signal), known = new Map(entries.map((entry) => [entry.id, entry]));
      out.layers = (meant ? meant.map(({ layer }) => known.get(whole[layer] ?? layer)).filter(Boolean) : rank(about, entries, most)).map(({ id, name: title, layer, parts }) => (parts ? { id, covers: parts.map((part) => callName(part, whole)) } : {
        id: callName(id, whole), name: title, about: tidy(layer.description), reads: layer.mode === "data" ? (layer.local ? "rows, around the place asked about" : "rows") : layer.mode === "reference" ? "nothing to draw" : "picture only: set_layer shows it, it cannot be queried",
        ...(layer.access === LOCKED ? { cannot_be_shown: "Only whoever runs this server can allow it." } : {}), ...(layers.state(id)?.selected ? { on: true } : {}) }));
    }
    if (kind === "any" || kind === "action") {
      out.actions = rank(about, Object.entries(actions).filter(([, spec]) => spec.offered).map(([id, spec]) => ({ id, name: id.replaceAll("_", " "), about: spec.description, spec })), 6)
        .map(({ id, spec }) => ({ name: id, does: tidy(spec.description.slice(0, 260)), arguments: Object.fromEntries(Object.entries(spec.properties).map(([key, part]) => [key, part.enum?.join("|") ?? part.type])), ...(spec.required.length ? { needs: spec.required } : {}) }));
    }
    if (kind === "any" || kind === "control") {
      out.controls = rank(about, CONTROLS.filter((entry) => !entry.self).map((entry) => ({ id: entry.id, name: entry.does, about: "", entry })), 8)
        .map(({ id, entry }) => ({ name: id, does: entry.does, value: { press: "none", toggle: "true or false" }[entry.input] ?? entry.input, ...(entry.user ? { only_the_person: entry.user } : {}), ...(entry.confirm ? { asks_first: true } : {}) }));
    }
    const spots = await placesCalled(String(about ?? ""), signal);
    if (spots.length) Object.assign(out, { places: spots, places_note: "Places are not layers. query_data searches inside or around one by its name in areas, and code finds one with map.place or map.border." });
    // Looked for among layers only, "the 3D sea floor" would never be found: it is a switch.
    if (kind !== "any") {
      const others = (await closest(String(about ?? ""), signal, { most: 5, without: kind })).filter((line) => !/^(place|tool) /.test(line)).slice(0, 3);
      if (others.length) out.other_kinds_that_fit = others;
    }
    if (!Object.values(out).some((list) => list.length)) return { found: "nothing by those words. Try other ones, or build it with run_code." };
    return out;
  }

  async function layerParts(called) {
    const { datasets, whole = {} } = await specs(), id = whole[called] ?? called;
    const parts = datasets[id] ?? (layers.state(id) ? [id] : null);
    if (parts) return parts;
    const close = rank(id, layers.catalog.map((layer) => ({ id: layer.id, name: layer.name, about: "" })), 5);
    throw new ToolError(`There is no layer "${id}".${close.length ? ` Close ones: ${close.map((one) => `${one.id} (${one.name})`).join(", ")}.` : " Use find_capability."}`);
  }

  // --- Showing: the app's own code -----------------------------------------------------------------

  const spotOf = (item) => { const { lon, lat, height } = thingOf(item); return Number.isFinite(lon) ? { lon, lat, height } : {}; };
  /** Both ends of a flight whose route is known. */
  const endsOf = ({ feature }) => { const p = feature?.properties ?? {}; return p._from_code ? { from_code: p._from_code, from_lon: p._from_lon, from_lat: p._from_lat, to_code: p._to_code, to_lon: p._to_lon, to_lat: p._to_lat } : {}; };
  /** Every row of a result as plain data for the code, and the items they are. A line or an area comes with its shape. */
  function rowsOf(id) {
    const items = itemsIn(String(id));
    return { items, rows: items.map((item) => ({ ...item, layer: item.layer, ...endsOf(item), ...(item.feature?.properties?._grid ? { grid: item.feature.properties._grid } : {}), ...spotOf(item), ...(item.feature?.geometry && item.feature.geometry.type !== "Point" ? { geometry: item.feature.geometry } : {}) })) };
  }

  // Code goes on running after the connection has ended, so it may look things up and never work the map's controls.
  const FOR_CODE = new Set(["query_data", "flight_paths", "earthquake", "disaster", "weather_field", "read_rows", "describe_layer", "find_capability", "look_at_map"]);
  async function answerCode(what, args, signal) {
    if (what === "place") { const { name: called, item, lon, lat } = await placeOf(args.name, signal); return { name: called ?? item?.title, lon, lat }; }
    if (what === "border") {
      const { name: called, bbox, geometry } = await getJSON(`${api}/regions?q=${encodeURIComponent(args.name)}`, { signal });
      return { name: called, bbox, ...middleOf(geometry), geometry };
    }
    if (what === "track") return trackOf(args, signal);
    if (!FOR_CODE.has(what)) throw new ToolError(`Code can use ${[...FOR_CODE].join(", ")}. Use ${what} as a tool of its own.`);
    return self.call(what, args, { signal });
  }

  /** Where a flight, a ship or a satellite has been, as recorded, and where a flight still has to go. */
  async function trackOf({ icao_address: hex, norad_id: norad, mmsi, title, lon, lat, height, to }, signal) {
    const read = async (path) => { try { return await getJSON(`${api}${path}`, { signal }); } catch (error) { if (signal?.aborted) throw error; return null; } };
    if (norad != null) {
      const orbit = await read(`/satellites/${encodeURIComponent(norad)}/orbit`);
      return { been: [], ahead: (orbit?.track ?? []).map(([east, north, km]) => [east, north, km * 1000]), ...(orbit ? { sensor: orbit.sensor ?? null } : { missing: "its orbit could not be read." }) };
    }
    if (/^[0-9a-f]{6}$/i.test(hex ?? "")) {
      const flown = await read(`/aircraft/${hex}/track`), been = (flown?.path ?? []).map(([, east, north, up]) => [east, north, up || 0]);
      if (been.length && Number.isFinite(lon)) been.push([lon, lat, height || 0]);
      return { been, ahead: to?.every(Number.isFinite) && Number.isFinite(lon) ? [[lon, lat, height || 0], [to[0], to[1], 0]] : [], ...(been.length ? {} : { missing: "no flown track was recorded for it." }) };
    }
    const sailed = await read(`/vessels/${encodeURIComponent(mmsi ?? `name:${title}`)}/track`);
    return { been: (sailed?.points ?? []).map((one) => [one.lon, one.lat, 0]), ahead: [], ...(sailed ? {} : { missing: "no earlier positions were recorded for it." }) };
  }

  /** A list of features as a result of its own: its id, how many, and the fields to draw from. */
  /** `told`: what is unsure about these rows. It goes into their profile, and from there into the limits of the answer. */
  function hold(features, layer, title, told = []) {
    if (!features?.length) return null;
    const set = globe.keep({ matched: features.length, features, fields: {}, told }, layer, title);
    return { result: keep(set), rows: features.length, fields: Object.keys(set.items[0]).filter((key) => !QUIET_FIELDS.has(key)) };
  }

  const ask = (capability, body, signal) => getJSON(`${api}/capabilities/${capability}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  const wordsOf = (name) => `${name[0].toUpperCase()}${name.slice(1)}`.replaceAll("_", " ");
  /** Each part of an answer as a result of its own, so code can read and draw it as a layer. */
  const heldParts = (parts, title, layerOf) => Object.fromEntries(Object.entries(parts).map(([name, rows]) => [name, hold(rows, layerOf(name), `${wordsOf(name)}, ${title}`)]));

  /** For a query: rows of a layer as they came, all of them, in the shape the server gives. */
  async function readLayer(layer, { areas, filters, fields, ...time }, signal) {
    const body = { layer, raw: true, ...Object.fromEntries(Object.entries(time).filter(([, value]) => value != null)), ...(fields?.length ? { fields } : {}) };
    const made = [];
    for (const area of (areas ?? []).filter((one) => one && Object.keys(one).length && !(Object.keys(one).length === 1 && one.world))) made.push(await areaOf(area, signal));
    if (made.length) body.areas = made; else Object.assign(body, (({ lat, lon }) => ({ lat, lon }))(earth.center()));
    if (filters?.length) body.filters = filters.map((rule) => (rule.any ? { any: rule.any.map(numeric) } : numeric(rule)));
    return getJSON(`${api}/capabilities/query_layer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  }
  const queries = createQueries({ api, url: `${api}/live/query-sandbox.js`, read: readLayer, itemsIn, ask: answerCode, spot: (item) => globe.spot(item), makeWorker: isolatedWorkers({ host: `${api}/live/query-host.html` }),
    keepSet: (found, layer, title, items) => keep(globe.keep(found, layer, title, items)) });

  async function runQuery({ title, code }, { signal }) {
    if (typeof code !== "string" || !code.trim()) throw new ToolError("There is no code to run.");
    const { status, error, results = [], returned, saved, ...told } = await queries.run({ code, title }, { signal });
    // A query that broke is a failed call, with everything needed to mend it.
    if (status !== "ok") throw new ToolError([`${error.message}${error.line ? ` (line ${error.line})` : ""}`, error.try_this, saved?.length && `These were already saved and can be used: ${saved.map((one) => `${one.result} (${one.name})`).join(", ")}.`, told.log.length && `It had logged: ${clip(told.log.slice(-5).join(" | "), 800)}`].filter(Boolean).join(" "));
    return { status, ...told, results: saved ?? results.map((id) => ({ result: id })), ...(returned !== undefined ? { returned: clip(returned, 6000) } : {}) };
  }

  /** One earthquake with all that is known about what it did, each part as a result. */
  async function oneQuake({ result: id, item = 1, ...asked }, { signal }) {
    if (id) {
      const [quake] = itemsIn(id, item);
      if (!quake?.observation_id || !/quake/.test(quake.layer)) throw new ToolError(`${id} holds no earthquakes of the layer earthquakes. Say place and when instead.`);
      asked = { event_id: quake.observation_id };
    }
    if (!Object.keys(asked).length) throw new ToolError("say which one: place, when, a row of a result, or an event_id.");
    const { parts, ...found } = await ask("earthquake", asked, signal);
    signal?.throwIfAborted();
    return { ...found, results: heldParts(parts, found.event.name, (name) => (name === "quake" || name === "aftershocks" ? "earthquakes" : `earthquake ${name.replaceAll("_", " ")}`)),
      reading_it: "shaking_field has one row: its grid goes into map.shade or map.relief. The others are rows with positions or geometry. Intensity 4 is felt by most, 6 frightens and does slight damage, 8 and up destroys." };
  }

  /** One storm, flood, wildfire, eruption or drought with the area it reached. */
  async function oneDisaster({ result: id, item = 1, ...asked }, { signal }) {
    if (id) {
      const key = itemsIn(id, item)[0]?.feature?.properties?._event_id;
      if (!key) throw new ToolError(`${id} holds no disasters of the layer gdacs. Say kind with name, place or when instead.`);
      asked = { event_id: key };
    }
    const { parts, ...found } = await ask("disaster", asked, signal);
    signal?.throwIfAborted();
    return { ...found, results: heldParts(parts, found.event.name, (name) => (name === "event" ? "gdacs" : `disaster ${name}`)) };
  }

  /** The weather as grids that code can color, raise or let drift. */
  async function weatherField({ place }, { signal }) {
    const { parts, ...found } = await ask("weather_field", place ? { place } : {}, signal);
    signal?.throwIfAborted();
    return { ...found, results: heldParts(parts, found.place, () => "weather field"), rows: parts.field.map(({ properties: { _grid: grid, ...about } }) => ({ ...about, cells: `${grid.width} x ${grid.height}` })),
      reading_it: "Rows in the order temperature, pressure, wind. Each has grid for map.shade, map.relief and map.sample; the grid of wind also has u and v in meters a second, toward the east and the north." };
  }

  /** Every way to fly between two places. The paths, the airports and the aircraft in the air are each a result of their own. */
  async function flightPaths({ from, to, stops = 1, airline }, { signal }) {
    const found = await getJSON(`${api}/capabilities/flight_paths`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from, to, stops, ...(airline ? { airline } : {}) }), signal });
    signal?.throwIfAborted();
    const name = `${found.from} to ${found.to}`, tally = (rows) => rows.reduce((all, { properties: { Part: part } }) => { all[part] = (all[part] ?? 0) + 1; return all; }, {});
    const { direct, hubs } = found, parted = (rows, layer, title, told) => (rows?.length ? { ...hold(rows, layer, title, told), by_part: tally(rows) } : null);
    const pairs = found.paths.filter((one) => one.properties.Part === "direct"), silent = pairs.filter((one) => !one.properties["Heard lately"]).length;
    const guessed = (found.in_the_air ?? []).filter((one) => /^estimated/.test(one.properties.Position ?? "")).length;
    const unsure = { paths: silent ? [`${silent} of ${pairs.length} direct airport pairs had no flight received in the last 48 hours: they are published routes that were not seen flying.`] : [],
      air: guessed ? [`The positions of ${guessed} of ${found.in_the_air.length} aircraft are estimated from their last report.`] : [] };
    return {
      from: found.from, to: found.to, direct, layover_hubs: hubs.length + found.hubs_left_out, ...(hubs.length ? { best_hubs: hubs.slice(0, 12) } : {}), ...(hubs.length > 12 ? { other_hubs: hubs.slice(12).map((one) => one.hub).join(", ") } : {}),
      paths: parted(found.paths, "flights", `Flight paths ${name}`, unsure.paths), airports: parted(found.airports, "airports", `Airports ${name}`),
      in_the_air: found.in_the_air?.length ? { ...parted(found.in_the_air, "flights", `In the air ${name}`, unsure.air), flights: found.in_the_air.filter((one) => one.properties.Part === "direct").map((one) => one.properties.title) } : found.in_the_air ? "none of them right now" : "could not be read",
      reading_it: "part is direct, first leg or second leg. Each row of paths is one airport pair with its line as geometry; from_lon, from_lat, to_lon and to_lat are its ends. The line is the shortest way, not the track flown.",
      ...(found.notes.length ? { notes: found.notes } : {}), source: found.source,
    };
  }

  async function runCode({ title, code, legend = [], replace }, { signal }) {
    if (/^(none|null|no)$/i.test(replace ?? "")) replace = null;
    const lost = replace && !visuals.has(replace) ? replace : null; // the person may have cleaned the map meanwhile
    if (lost) replace = null;
    const shares = (id) => legend.filter((entry) => entry.result === id).length > 1;
    const entries = legend.slice(0, 40).map(({ result: id, ...entry }) => {
      if (!id) return entry;
      const items = itemsIn(id);
      // Two lines of the legend that split one result between them each show a part of it. How large each part is, only
      // the code knows, so neither is given the number of the whole.
      if (shares(id)) return entry;
      return { ...entry, count: items.length, rows: items.length <= 12 ? items.map((item) => ({ text: String(item.title ?? ""), item })).filter((one) => Number.isFinite(thingOf(one.item).lon)) : [] };
    });
    const id = `d${++drawn}`;
    let made;
    try { made = await visuals.run({ id, title, code, legend: entries }, { signal, instead: replace }); } catch (error) { if (signal?.aborted) throw error; throw new ToolError(error.message); }
    const old = replace ? visuals.get(replace) : null, { visual, value } = made;
    if (old) visuals.remove(replace);
    workspace.journal({ name: `drawing ${visual.title}`, what: "graphic", remove() { const gone = visuals.remove(id); if (old) again(old); return gone; } });
    // Most drawings fade in, so an empty canvas is believed only after a moment.
    // A frame that has not come back yet (part is null) is waited for too: a busy graphics card can hold the first one up.
    for (let wait = 0; wait < 12 && visual.framing && !(visual.part > 0) && !Object.keys(visual.kinds).length && !signal?.aborted; wait++) await new Promise((resolve) => setTimeout(resolve, 100));
    const { canvas_covered: covered, on_globe: solid, stopped } = visuals.list().find((one) => one.id === id) ?? {};
    const unseen = visual.framing && visual.part == null && !solid; // its first frame is not back: whether it shows anything is not known yet
    if (!visuals.list().some((one) => one.id === id)) return { drawing: id, removed: "The person cleaned the map while this was being drawn, so it is not there. Draw it again only if they still want it.", camera: "left where the person has it" };
    // Stopped while its first frames were waited for: the reason is what is known, not whether anything shows.
    // It fails like code that stops before it has drawn.
    if (stopped) throw new ToolError(`${stopped}${visual.logs.length ? ` It had logged: ${visual.logs.slice(-5).join(" | ")}` : ""}`);
    return { drawing: id, ...(value != null ? { returned: clip(value, 6000) } : {}), ...(visual.logs.length ? { logged: visual.logs.slice(0, 30) } : {}),
      ...(covered ? { canvas_covered: covered } : {}), ...(solid ? { on_globe: solid } : {}),
      ...(unseen ? { not_seen_yet: "Its first frame has not come back from the browser yet, so whether it shows anything is not known. look_at_map tells, in a moment." } : {}),
      ...(!unseen && !solid && (!covered || covered === "0%") ? { nothing_seen: covered ? "The canvas is empty in the view the person has now. That is right only if everything is elsewhere on the globe; say where, or check the code." : "The code drew nothing: call map.frame, map.mesh, map.lines, map.sprites or map.ground." } : {}),
      ...(lost ? { not_replaced: `${lost} is no longer on the map, so nothing had to go.` } : {}), camera: "left where the person has it" };
  }
  /** Undo runs a drawing's code again. What it read may be gone by then, and then it stays away. */
  const again = (old) => { visuals.restore(old).catch((error) => console.warn(`${old.title} could not be drawn again`, error)); };

  /** The shaking the USGS measured around one earthquake. Where it published none, that is the answer. */
  async function shaking({ result: id, item = 1 }, signal) {
    const [quake] = itemsIn(id, item);
    if (quake.layer !== "earthquakes" || !quake.observation_id) throw new ToolError("Shaking outlines exist only for things of the layer earthquakes.");
    const data = await getJSON(`${api}/observations/shake/${encodeURIComponent(quake.observation_id)}`, { signal });
    if (!data.geometry?.features?.length) throw new ToolError(`The USGS has published no shaking map for ${quake.title}, so there is no measured outline to draw. A circle of a chosen distance is possible, if it is called that.`);
    const rows = data.geometry.features.map((feature) => ({ ...feature, properties: { ...feature.properties, title: feature.properties?.title ?? `Shaking around ${quake.title}` } }));
    const set = globe.keep({ matched: rows.length, features: rows, fields: {} }, "earthquakes", `Measured shaking around ${quake.title}`), kept = keep(set);
    return { result: kept, what: set.name, in_result: rows.length, fields: Object.keys(set.items[0] ?? {}), note: `Each row is one outline with its geometry: await map.rows("${kept}") in run_code.` };
  }

  // --- The tools ---------------------------------------------------------------------------------

  const say = (value) => (typeof value === "string" ? { done: value } : value);

  const TOOLS = {
    look_at_map: () => state(),
    find_capability: capabilities,
    async describe_layer({ layer }, { signal }) {
      const about = await getJSON(`${api}/capabilities/describe_layer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ layer, ...earth.center() }), signal });
      const fields = Object.fromEntries(Object.entries(about.fields ?? {}).filter(([key]) => !QUIET_FIELDS.has(key)).map(([key, field]) => [key, [field.type, field.unit, field.minimum != null ? `${tidy(field.minimum)} to ${tidy(field.maximum)}` : field.earliest ? `${field.earliest} to ${field.latest}` : field.values?.slice(0, 5).map(tidy).join(" | ")].filter(Boolean).join(", ")]));
      return { layer, name: about.name, rows: about.rows, coverage: about.coverage, updated: about.fetched_at, ...(about.covers ? { covers: about.covers } : {}), ...(about.note ? { note: about.note } : {}), ...(/map cent(er|re)/i.test(about.note ?? "") ? { measured_where: "These values are for the middle of the map, not for a place the person named. For that place, use query_data with its area." } : {}), ...(about.reason ? { reason: about.reason } : {}), fields };
    },
    query_data: query,
    flight_paths: flightPaths,
    earthquake: oneQuake,
    disaster: oneDisaster,
    weather_field: weatherField,
    read_rows({ result: id, first_row: start = 1, count = 20, fields }) {
      const { items } = result(id), known = new Set(items.slice(0, 200).flatMap(Object.keys));
      const strange = (fields ?? []).filter((field) => !known.has(field));
      if (strange.length) throw new ToolError(`${id} has no field called ${strange.join(" or ")}. Its fields: ${[...known].filter((field) => field !== "feature" && field !== "layer" && !QUIET_FIELDS.has(field)).join(", ")}.`);
      return { result: id, of: items.length, rows: items.slice(Math.max(0, start - 1), start - 1 + Math.min(60, count)).map((item, index) => brief(item, start + index, fields)) };
    },
    run_query: runQuery,
    run_code: runCode,
    async take_picture(_, { signal, upload }) {
      if (!upload) throw new ToolError("pictures go only to a connected app.");
      const { blob, width, height } = await visuals.picture({ signal });
      const { picture } = await upload(blob);
      return { picture, width, height, reading_it: "dark plates are where Panopta's panels cover the map. The place names are Panopta's own.", drawings: visuals.list() };
    },
    async move_camera({ place: called, view, result: given, item: row, lat, lon, height_km: high, motion, those_words_ask: kind }, { signal }) {
      const meant = given ? null : asResult(called), id = given ?? meant?.result, item = row ?? meant?.item, place = meant ? null : called;
      // The view is the person's: it moves only when their own words ask for that.
      if (kind.startsWith("to show")) throw new ToolError("This request does not ask for the view to move, so the view stays as it is, whatever words this is called with. Draw things where they are: when the person sees nothing of a drawing, Panopta takes them to it by itself.");
      // The answer waits for the camera, so what it says is in view really is.
      const arrived = async (answer) => {
        let late;
        if (earth.arrival) await Promise.race([earth.arrival, new Promise((resolve) => { late = setTimeout(resolve, 6000); })]);
        clearTimeout(late);
        return answer;
      };
      if (id) return say(await globe.flyTo(itemsIn(id, item), signal, (high ?? 600) * 1000));
      const thing = place && namedThing(place);
      if (thing) return say(await globe.flyTo([thing], signal, (high ?? 600) * 1000));
      if (place) return arrived(say(await dispatcher.act("fly_to_place", { place, ...(view ? { view } : {}) })));
      if (lat != null && lon != null) {
        workspace.journal({ name: "the camera move", what: "camera", remove: earth.keepView() });
        await earth.flyTo({ lat, lon, height: (high ?? { overview: 600, city: 12, street: 1 }[view] ?? 500) * 1000, pitch: -90 });
        return arrived({ done: `Flew to ${lat}, ${lon}.` });
      }
      if (!motion) throw new ToolError("Say where: place, result, lat and lon, or a motion.");
      return say(await dispatcher.act("camera", { action: motion === "tilt" ? "tilt_3d" : motion }));
    },
    async follow({ result: id, item, stop }, { signal }) {
      if (stop) return say(globe.stopFollowing());
      const items = itemsIn(id, item ?? undefined);
      if (items.length !== 1) throw new ToolError(`Say which one: item 1 to ${items.length}.`);
      return say(await globe.follow({ items, set: result(id) }, signal));
    },
    async set_layer({ layer, on, opacity }, { signal }) {
      if (on == null && opacity == null) throw new ToolError("Say on: true or false, or an opacity.");
      const told = [], failed = [], parts = await layerParts(layer);
      const already = opacity == null && parts.every((part) => Boolean(layers.state(part)?.selected) === Boolean(on));
      for (const part of parts) {
        const step = { layer: part, name: name(part) };
        try {
          if (on != null) told.push(await globe.setLayer({ ...step, set: on ? "on" : "off" }, signal));
          if (opacity != null && on !== false) told.push(await globe.setLayer({ ...step, set: "opacity", opacity }, signal));
        } catch (error) { if (signal?.aborted) throw error; failed.push(error.message); }
      }
      if (!told.length) throw new ToolError(failed.join(" "));
      return { done: told.join(" "), ...(already ? { changed: false, note: `It was already ${on ? "on" : "off"}.` } : {}), ...(failed.length ? { failed } : {}),
        ...(on && layers.state((await layerParts(layer))[0])?.layer.mode === "data" ? { note: "That is everything in it, all over the world. If they asked for only some of it, such as one place, turn it off, find those with query_data and draw them with run_code." } : {}) };
    },
    async use_capability({ name: called, arguments: args, value, go_there: going }, { signal }) {
      const id = called.trim().replace(/^(control|action)\s+/i, ""); // "control globe.labels" is the control and its kind
      const { actions } = await specs();
      if (id === "shaking_outline") return shaking(args ?? {}, signal);
      if (Object.hasOwn(actions, id)) {
        const takes = Object.entries(actions[id].properties).map(([key, part]) => `${key} (${part.enum?.join("|") ?? part.type})`).join(", ");
        if (value != null && !args) throw new ToolError(`${id} is an action, so it takes arguments and no value: ${takes || "none"}.`);
        const stays = ALSO_FLIES.has(id) && !going && !args?.drive;
        // These answer, and Panopta would also put a pin of its own there. What an app shows, it draws itself.
        const quiet = actions[id].properties.show && args?.show == null && !going ? { show: false } : {}, act = () => dispatcher.act(id, { ...args, ...quiet });
        const made = say(clip(await (stays ? earth.stay(act) : act()), 5000));
        // Called with nothing to do, it did nothing. "ok" would be read as done.
        if (takes && !Object.keys(args ?? {}).length && made.ok === true && Object.keys(made).length === 1) throw new ToolError(`Nothing changed, because no arguments were given. ${id} takes: ${takes}.`);
        return { ...made, ...(stays ? { camera: "left where the person has it" } : {}) };
      }
      if (BY_ID.has(id)) return dispatcher.use(id, value ?? args?.value);
      const close = rank(id, [...Object.entries(actions).map(([key, spec]) => ({ id: key, name: key, about: spec.description })), ...CONTROLS.filter((entry) => !entry.self).map((entry) => ({ id: entry.id, name: entry.id, about: entry.does }))], 5);
      throw new ToolError(`There is nothing called "${id}".${close.length ? ` Close: ${close.map((one) => one.id).join(", ")}.` : ""} Use find_capability for the exact name.`);
    },
    remove({ what }) {
      const id = String(what).trim();
      if (id === "last_change") { const undone = workspace.undoLast(); return { done: undone ? `Took back: ${undone}.` : "There was nothing to take back." }; }
      if (visuals.has(id)) { const old = visuals.get(id); visuals.remove(id); workspace.journal({ name: `removing ${old.title}`, what: "graphic", remove() { again(old); } }); return { done: `Removed ${old.title}.` }; }
      if (kept.has(id)) {
        const name = kept.get(id).name;
        return { done: globe.hide([kept.get(id)]) ? `Took ${name} off the globe.` : `${name} was not on the globe.` };
      }
      const told = [];
      if (["drawings", "everything"].includes(id)) { const all = visuals.clear(); void dispatcher.act("clear_marks", {}).catch(() => {}); told.push(`${all} drawings removed`); }
      if (["results", "everything"].includes(id)) { const all = globe.hide(globe.shown); if (!all) panel.close?.(); told.push(`${all} results taken off`); }
      if (["layers", "everything"].includes(id)) { const on = layers.active().map((st) => st.layer.id); for (const layer of on) layers.setLayer(layer, false); told.push(`${on.length} layers turned off`); }
      if (id === "everything" && timemachine?.clear()) told.push("dated imagery taken off");
      if (!told.length) throw new ToolError(`There is no "${id}" on the map. Drawings: ${visuals.list().map((one) => one.id).join(", ") || "none"}. Results: ${[...kept.keys()].join(", ") || "none"}. Or: last_change, drawings, results, layers, everything.`);
      return { done: `${told.join(", ")}.` };
    },
  };

  /** What the app starts from: names, counts and ids, never whole tables. */
  function state() {
    const now = context(), focus = globe.focus, there = globe.shown;
    // Something the person clicked gets an id like any other result, so "follow this" has something to name. It keeps that id while
    // it is selected: a new one with every command would push the results of the work off the list.
    const single = () => {
      const { item } = focus, key = `${item.layer}|${identityOf(item.feature) ?? item.title}`, known = [...kept.values()].find((one) => one.clicked === key);
      if (known) known.items[0] = item;
      return known ?? Object.assign(globe.keep({ matched: 1, features: [], fields: {} }, item.layer, String(item.title), [item]), { clicked: key });
    };
    const clicked = focus ? { result: keep(focus.set ?? single()), row: focus.set ? focus.set.items.indexOf(focus.item) + 1 : 1, ...brief(focus.item, undefined) } : null;
    for (const set of there) keep(set);
    return Object.fromEntries(Object.entries({
      time_utc: now.utc, camera: { over: now.view_centre, height_km: Math.round(now.camera.altitude_m / 1000) }, basemap: now.basemap,
      layers_on: now.layers_on.map((layer) => ({ id: callName(layer.id, wholes), count: layer.count, ...(layer.status !== "ok" ? { status: layer.status } : {}) })),
      results_newest_first: [...kept].slice(-8).reverse().map(([id, set]) => ({ id, what: set.name, count: set.items.length, ...(there.includes(set) ? { on_globe: true } : {}), first: set.items.slice(0, 3).map((item) => item.title) })),
      ...((latest) => (latest ? { last_change: { was: latest.name, ...(latest.back ? { 'remove "last_change" brings back': latest.back } : {}) } } : {}))(workspace.latest?.()),
      drawings: visuals.list(), selected: clicked, pointer: now.pointer, following: now.following_flight, route: now.route, last_place: now.last_place?.name,
    }).filter(([, value]) => value != null && !(Array.isArray(value) && !value.length)));
  }

  /** What Panopta itself asks to check a step (services/jobs.py). An app is never offered these. */
  const CHECKS = {
    trace: ({ numbers }) => ({ wrong: numbers.map((one) => traceNumber(one, kept.get(one.from))) }),
    measure: (asked, { signal }) => visuals.measure(asked, { signal }),
    /** Take the person to drawings of which they see nothing. Undo brings the old view back. */
    async go_to_drawing({ drawings }) {
      if (globe.accompanies()) return { stayed: "following" };
      const points = drawings.flatMap((id) => visuals.places(id));
      if (!points.length) return { stayed: "nowhere known" };
      workspace.journal({ name: "the camera move", what: "camera", remove: earth.keepView() });
      let late;
      await Promise.race([flyToPoints(points), new Promise((resolve) => { late = setTimeout(resolve, 6000); })]);
      clearTimeout(late);
      return { went: true };
    },
  };

  const profiles = new WeakMap(); // set -> its profile, made once
  const profileFor = (id) => {
    const set = kept.get(id);
    if (!set) return null;
    if (!profiles.has(set)) profiles.set(set, profileOf({ items: set.items, name: set.name, layer: set.result?.layer ?? set.items[0]?.layer, result: set.result }));
    return profiles.get(set);
  };

  const self = {
    /** What the data of an answer is like, for each result it brought. */
    profilesOf: (answer) => Object.fromEntries(resultsIn(answer).map((id) => [id, profileFor(id)]).filter(([, profile]) => profile)),
    /** For the code of a visual: the rows of a result, and answers to what it asks. */
    rowsOf, answerCode,
    /** What is on the map now. The names the server gives things are read first, once. */
    async look() { wholes = (await specs()).whole ?? {}; return state(); },
    /** What an id stands for, in words the person knows. */
    titleOf: (id, row = null) => (row && kept.get(id)?.items[row - 1]?.title) || kept.get(id)?.name || visuals.get(id)?.title || null,
    /** Run one tool. The schemas come from the server, so what the app was told and what is accepted are the same. */
    async call(tool, given, { signal, upload } = {}) {
      if (Object.hasOwn(CHECKS, tool)) return CHECKS[tool](given ?? {}, { signal });
      const { tools, whole } = await specs();
      wholes = whole ?? {};
      const about = tools.find((one) => one.name === tool);
      if (!about || !Object.hasOwn(TOOLS, tool)) throw new ToolError(`There is no tool called ${tool}. There are: ${tools.map((one) => one.name).join(", ")}.`);
      signal?.throwIfAborted();
      return TOOLS[tool](fit(about.parameters, given ?? {}), { signal, upload });
    },
  };
  return self;
}
