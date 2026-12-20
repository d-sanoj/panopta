// The assistant's tools (services/agent.py describes them to the model), carried out on this page. Ask, live voice and a
// connected app all come through `call`. Each tool does one plain thing and says what really happened, with counts and
// ids the model can go on with. One that cannot do something says why and what would work; nothing here guesses what
// was meant or changes what was asked.
//
// Finding never draws and drawing never moves the camera. The rows of a result stay here in full; the model gets the
// count, the first few and an id, so a question about 16,000 satellites costs no more than one about two earthquakes.

import { getJSON, isShortPlusCode, resolvePlace } from "./net.js";
import { clip } from "./code-runner.js";
import { chart } from "./figure.js";
import { rowKey } from "./globe-results.js";
import { BY_ID, CONTROLS } from "./control-catalog.js";

const KEEP_RESULTS = 30, ROWS_SAID = 10, FIELDS_SAID = 14;
const QUIET_FIELDS = new Set(["url", "image", "image_url", "stream", "stream_url", "icon", "observation_id", "source_layer", "in_areas", "areas"]);

/** An error the model can act on. */
export class ToolError extends Error {}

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

// Other names for the same thing, where only one reading is possible: a mark's title is its label. Code often holds a
// spot as { lat, lon }, or names a result or place directly; all of those are `at`.
const SAME = { title: "label", text: "label", name: "label", colour: "color", radius: "radius_km", latitude: "lat", longitude: "lon", lng: "lon" };
const spotText = (one) => (one === null || typeof one !== "object" ? one : one.result ? `${one.result}${one.item ? `#${one.item}` : ""}` : one.place ?? (one.lat != null || one.latitude != null ? `${one.lat ?? one.latitude}, ${one.lon ?? one.lng ?? one.longitude}` : one));
export function sameMeaning(mark) {
  if (!mark || typeof mark !== "object" || Array.isArray(mark)) return mark;
  const { result, item, items, place, lat, lon, points, at, ...out } = Object.fromEntries(Object.entries(mark).map(([key, value]) => [SAME[key] && !(SAME[key] in mark) ? SAME[key] : key, value]).filter(([key]) => !SAME[key]));
  // An SVG written where a made picture's id goes is the mark's own symbol.
  if (!out.svg && /^\s*<(svg|\?xml)/i.test(out.picture ?? "")) { out.svg = out.picture; delete out.picture; }
  const rows = [items ?? item ?? []].flat();
  const where = at ?? points ?? (result ? (rows.length ? rows.map((row) => `${result}#${row}`) : result) : place ?? (lat != null && lon != null ? `${lat}, ${lon}` : null));
  if (where == null) return out;
  const spots = [where].flat().map(spotText);
  // ["27.175", "78.042"] is one spot in two parts, not two places called by numbers.
  const numbers = spots.length % 2 === 0 && spots.every((one) => /^-?\d+(\.\d+)?$/.test(String(one).trim()));
  return { ...out, at: numbers ? spots.flatMap((one, index) => (index % 2 ? [] : [`${one}, ${spots[index + 1]}`])) : spots };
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

/** One row as the model reads it: its number, name, place and plain values. Links and inner ids stay behind. */
export function brief(item, number, fields = null) {
  const row = { n: number, title: tidy(item.title) };
  const keys = fields ?? Object.keys(item).filter((key) => !QUIET_FIELDS.has(key) && key !== "title" && key !== "lat" && key !== "lon").slice(0, FIELDS_SAID);
  for (const key of keys) if (item[key] != null && typeof item[key] !== "object") row[key] = tidy(item[key]);
  if (Number.isFinite(item.lat)) Object.assign(row, { lat: Number(item.lat.toFixed(3)), lon: Number(item.lon.toFixed(3)) });
  return row;
}

/** `globe` is globe-results.js; `canvas`, `dispatcher`, `workspace` and `layers` are the app's. */
export function createAgentTools({ api, specs, globe, canvas, layers, dispatcher, workspace, earth, results: panel, context, drawnShape, pointer, showFigure, runner = null, onEvidence = () => {} }) {
  const kept = new Map(); // result id → set
  const pictures = new Map();
  let serial = 0, drawn = 0, shots = 0;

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
    if (area.drawn) {
      const points = drawnShape();
      if (!points) throw new ToolError("The person has not drawn a shape.");
      parts.push({ name: "the drawn shape", polygon: points.slice(0, 500) });
    }
    if (area.view) parts.push({ name: "the current view", ...globe.viewArea() });
    if (!parts.length) parts.push({ world: true });
    return parts.length === 1 ? parts[0] : { all: parts };
  }

  /** Whether every thing of a layer is drawn now, not only what a search picked from it. */
  async function wholeIsOn(layer) {
    const picked = new Set((globe.shown ?? []).flatMap((set) => set.items.map((item) => item.layer)));
    return (await layerParts(layer).catch(() => [])).some((part) => layers.state(part)?.selected && !picked.has(part));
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
    onEvidence(found);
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
      ...(found.matched > set.items.length ? { left_out: `${(found.matched - set.items.length).toLocaleString("en-US")} of the ${found.matched.toLocaleString("en-US")} matches are not in this result${most ? `, because top is ${most}` : ""}.` } : {}),
      ...(set.items.length > ROWS_SAID ? { more: `${set.items.length - ROWS_SAID} more rows; read_rows gives them.` } : {}),
      ...(set.items.length ? { on_the_globe: await wholeIsOn(layer) && found.matched < found.examined
        ? `The whole layer is on, so everything in it shows, not only these. show_results with ${id} leaves only these.`
        : `Not changed by this search. show_results with ${id} shows exactly these.` } : {}),
    };
  }
  // A comparison is always about a number, also when the model wrote it as text.
  const numeric = (rule) => {
    const one = (value) => ([">", ">=", "<", "<=", "between"].includes(rule.op) && typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : value);
    return { ...rule, value: Array.isArray(rule.value) ? rule.value.map(one) : one(rule.value) };
  };
  const scopeNote = (found) => (found.scope?.areas ?? []).map((area) => [area.name, area.could_also_be?.length ? `(could also be ${area.could_also_be.slice(0, 2).join(", ")})` : ""].filter(Boolean).join(" ")).join("; ");
  const describe = (found, layer, { limit, sort, hours }) => [limit && sort ? `Top ${limit}` : "", found.layer_name ?? name(layer), found.areas?.length ? `in ${found.areas.map((area) => String(area.name ?? "an area").split(",")[0]).slice(0, 4).join(", ")}` : found.region ? `in ${found.region}` : "", hours ? `in the last ${hours === 1 ? "hour" : `${hours} hours`}` : ""].filter(Boolean).join(" ");

  // --- What there is -----------------------------------------------------------------------------

  /** A layer by the name that means only it. "satellites" means every satellite, so the layer with that id, which holds
   *  the brightest, goes by another one. */
  let wholes = {}, told = [];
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
    return [...spots.map((one) => `place ${one.name}: ${one.is}. Not a layer; draw marks it with at: ["${one.lat}, ${one.lon}"]`), ...rank(text, entries, most, { spread: true }).filter((one) => one.kind !== without).map((one) => one.line)];
  }

  async function capabilities({ about, kind = "any" }, { signal } = {}) {
    const { actions, datasets, whole } = await specs();
    const out = {};
    if (kind === "any" || kind === "layer") {
      const entries = [...Object.entries(datasets).map(([id, parts]) => ({ id, name: id.replaceAll("-", " "), about: parts.map(name).join(" "), parts })),
        ...layers.catalog.map((layer) => ({ id: layer.id, name: layer.name, about: `${layer.category} ${layer.description ?? ""}`, layer }))];
      out.layers = rank(about, entries, kind === "layer" ? 16 : 10).map(({ id, name: title, layer, parts }) => (parts ? { id, covers: parts.map((part) => callName(part, whole)) } : {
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
    if (spots.length) Object.assign(out, { places: spots, places_note: "Places are not layers. draw marks one by its name in at, and query_data searches inside or around one by its name in areas." });
    // Looked for among layers only, "the 3D sea floor" would never be found: it is a switch.
    if (kind !== "any") {
      const others = (await closest(String(about ?? ""), signal, { most: 5, without: kind })).filter((line) => !/^(place|tool) /.test(line)).slice(0, 3);
      if (others.length) out.other_kinds_that_fit = others;
    }
    if (!Object.values(out).some((list) => list.length)) return { found: "Nothing by those words. Try other ones, or build it with draw or run_code." };
    return out;
  }

  async function layerParts(called) {
    const { datasets, whole = {} } = await specs(), id = whole[called] ?? called;
    const parts = datasets[id] ?? (layers.state(id) ? [id] : null);
    if (parts) return parts;
    const close = rank(id, layers.catalog.map((layer) => ({ id: layer.id, name: layer.name, about: "" })), 5);
    throw new ToolError(`There is no layer "${id}".${close.length ? ` Close ones: ${close.map((one) => `${one.id} (${one.name})`).join(", ")}.` : " Use find_capability."}`);
  }

  // --- Drawing -----------------------------------------------------------------------------------

  /** What one entry of a mark's `at` names: { things }, or for an area { rings, center }. */
  async function whereIs(text, at, { type }, signal) {
    const row = /^(r\d+)(?:#(\d+))?$/.exec(text.trim()), spot = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(text.trim());
    if (row) {
      const items = itemsIn(row[1], row[2] ? Number(row[2]) : undefined);
      const shapes = type === "area" ? items.map((item) => item.feature?.geometry).filter((shape) => /Polygon$/.test(shape?.type)) : [];
      if (shapes.length) return { rings: shapes.flatMap((shape) => (shape.type === "Polygon" ? [shape.coordinates] : shape.coordinates)) };
      const things = items.map(thingOf).filter((one) => Number.isFinite(one.lon));
      if (!things.length) throw new ToolError(`Mark ${at}: ${row[1]} has ${items.length ? "no things with a single position. Use an area mark, or show_results." : "no rows, so there is nothing to mark."}`);
      return { things };
    }
    if (spot) {
      const lat = Number(spot[1]), lon = Number(spot[2]);
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new ToolError(`Mark ${at}: "${text}" is not "latitude, longitude".`);
      return { things: [{ lat, lon }] };
    }
    if (type !== "area") return { things: [await placeOf(text, signal)] };
    let region;
    try { region = await getJSON(`${api}/regions?q=${encodeURIComponent(text)}`, { signal }); } catch (error) { if (signal?.aborted) throw error; throw new ToolError(`Mark ${at}: ${text} has no border to draw (${error.message}). Use a circle or a marker.`); }
    const [w, s, e, n] = region.bbox;
    return { rings: region.geometry.type === "Polygon" ? [region.geometry.coordinates] : region.geometry.coordinates, center: { name: region.name, lon: w > e ? ((w + e + 360) / 2 + 540) % 360 - 180 : (w + e) / 2, lat: (s + n) / 2 } };
  }

  async function settle({ at: where, ...mark }, at, signal) {
    const spec = { ...mark };
    if (mark.picture) {
      if (!pictures.has(mark.picture)) throw new ToolError(`There is no picture ${mark.picture}. Make it in run_code with panopta.picture(canvas).`);
      spec.image = pictures.get(mark.picture);
    }
    if (mark.type === "image" && mark.bbox) return spec;
    const found = [];
    for (const one of where) found.push(await whereIs(one, at, mark, signal));
    const things = found.flatMap((one) => one.things ?? []), rings = found.flatMap((one) => one.rings ?? []);
    if (!things.length && !rings.length) {
      // Say what is there to stand on, so the next try needs no guess.
      const ready = [...kept].filter(([, set]) => set.items.length).slice(-4).map(([id, set]) => `"${id}" for ${set.name} (${set.items.length})`);
      throw new ToolError(`Mark ${at} (${mark.meaning}) does not say where it goes. Fill in at: ${ready.length ? `${ready.join(", ")}, or ` : ""}a place name, or "latitude, longitude".`);
    }
    if (rings.length) {
      if (things.length) throw new ToolError(`Mark ${at}: an area is drawn from borders or from corner points, not from both.`);
      Object.assign(spec, { rings }, found.length === 1 && found[0].center ? { center: found[0].center } : {});
    } else if (["line", "arrow", "area"].includes(mark.type)) {
      if (mark.type === "area" && things.length < 3) throw new ToolError(`Mark ${at}: an area needs a place with a border, or at least three corners. Use a circle or a marker.`);
      spec.points = things.map((one) => ({ name: one.item?.title ?? one.name, lon: one.lon, lat: one.lat, height: one.item ? one.height : mark.height_m }));
    } else spec.things = things;
    return spec;
  }

  async function draw({ title, marks, replace }, { signal }) {
    if (!marks.length) throw new ToolError("Give at least one mark.");
    if (/^(none|null|no)$/i.test(replace ?? "")) replace = null;
    // A mark on an aircraft or a satellite would be wrong within seconds if the thing itself were not on the globe.
    const there = new Set(globe.shown.flatMap((set) => set.items.map(rowKey)));
    const along = [...new Set(marks.flatMap((mark) => mark.at.map((one) => /^r\d+/.exec(one.trim())?.[0])).filter(Boolean))].map(result).filter((set) => set.items.some(moving) && set.items.some((item) => !there.has(rowKey(item)))).sort((a, b) => b.items.length - a.items.length);
    for (const set of along) if (set.items.some((item) => !there.has(rowKey(item)))) { globe.show([set], { beside: true }); set.items.forEach((item) => there.add(rowKey(item))); }
    if (marks.length > 400) throw new ToolError(`That is ${marks.length} marks; the most is 400 in one drawing. Use one mark with a result, or an image.`);
    if (replace && !canvas.has(replace)) throw new ToolError(`There is no drawing ${replace}. There are: ${canvas.list().map((one) => one.id).join(", ") || "none"}.`);
    const ready = [];
    for (const [at, mark] of marks.entries()) ready.push(await settle(mark, at + 1, signal));
    const id = `d${++drawn}`;
    let drawing, old = null;
    try { drawing = await canvas.draw(title, ready, { signal, id }); } catch (error) { if (signal?.aborted) throw error; throw new ToolError(error.message); }
    drawing.specs = ready;
    if (replace) { old = canvas.get(replace); canvas.remove(replace); }
    workspace.journal({ name: `drawing ${drawing.title}`, what: "graphic", remove() { const gone = canvas.remove(id); if (old) void canvas.restore(old); return gone; } });
    const total = drawing.markers.length;
    return { drawing: id, drawn: drawing.groups.map((group) => ({ type: group.type, meaning: group.meaning, count: group.count, color: ready[group.index]?.color_by ? `by ${ready[group.index].color_by}` : ready[group.index]?.color ?? "not given, so one was picked", ...(group.scale ? { scale: group.scale } : {}), ...(group.kinds ? { kinds: group.kinds.map((kind) => `${kind.name}: ${kind.count}`) } : {}) })),
      ...(total ? { in_view_now: inView(drawing.markers) } : {}), camera: "left where the person has it",
      ...(along.length ? { also_on_globe: along.map(keep), because: "they move, and their marks move with them" } : {}) };
  }
  const moving = (item) => item.icao_address != null || item.norad_id != null || item.mmsi != null;

  /** The shaking the USGS measured around one earthquake. Where it published none, that is the answer. */
  async function shaking({ result: id, item = 1 }, signal) {
    const [quake] = itemsIn(id, item);
    if (quake.layer !== "earthquakes" || !quake.observation_id) throw new ToolError("Shaking outlines exist only for things of the layer earthquakes.");
    const data = await getJSON(`${api}/observations/shake/${encodeURIComponent(quake.observation_id)}`, { signal });
    if (!data.geometry?.features?.length) throw new ToolError(`The USGS has published no shaking map for ${quake.title}, so there is no measured outline to draw. A circle of a chosen distance is possible, if it is called that.`);
    const graphic = await workspace.draw(quake.title, [quake], {}, signal, data.geometry);
    workspace.journal({ name: `the shaking outline of ${quake.title}`, what: "graphic", remove: graphic.remove });
    return { done: `Drew the USGS shaking outlines for ${quake.title}.` };
  }

  // --- The tools ---------------------------------------------------------------------------------

  const say = (value) => (typeof value === "string" ? { done: value } : value);

  const TOOLS = {
    look_at_map: () => state(),
    find_capability: capabilities,
    async describe_layer({ layer }, { signal }) {
      const about = await getJSON(`${api}/capabilities/describe_layer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ layer, ...earth.center() }), signal });
      const fields = Object.fromEntries(Object.entries(about.fields ?? {}).filter(([key]) => !QUIET_FIELDS.has(key)).map(([key, field]) => [key, [field.type, field.unit, field.minimum != null ? `${tidy(field.minimum)} to ${tidy(field.maximum)}` : field.earliest ? `${field.earliest} to ${field.latest}` : field.values?.slice(0, 5).map(tidy).join(" | ")].filter(Boolean).join(", ")]));
      return { layer, name: about.name, rows: about.rows, coverage: about.coverage, updated: about.fetched_at, ...(about.covers ? { covers: about.covers } : {}), ...(about.note ? { note: about.note } : {}), ...(about.reason ? { reason: about.reason } : {}), fields };
    },
    query_data: query,
    read_rows({ result: id, first_row: start = 1, count = 20, fields }) {
      const { items } = result(id), known = new Set(items.slice(0, 200).flatMap(Object.keys));
      const strange = (fields ?? []).filter((field) => !known.has(field));
      if (strange.length) throw new ToolError(`${id} has no field called ${strange.join(" or ")}. Its fields: ${[...known].filter((field) => field !== "feature" && field !== "layer" && !QUIET_FIELDS.has(field)).join(", ")}.`);
      return { result: id, of: items.length, rows: items.slice(Math.max(0, start - 1), start - 1 + Math.min(60, count)).map((item, index) => brief(item, start + index, fields)) };
    },
    show_results({ results: ids, keep_others: beside, color }) {
      const sets = ids.map(result), empty = ids.filter((id, at) => !sets[at].items.length);
      const full = sets.filter((set) => set.items.length);
      if (!full.length) throw new ToolError(`${empty.join(" and ")} ${empty.length === 1 ? "has" : "have"} no rows, so there is nothing to show.`);
      if (color && globalThis.CSS && !CSS.supports("color", color)) throw new ToolError(`"${color}" is not a CSS color.`);
      globe.show(full, { beside, color });
      const there = globe.shown;
      return { on_globe: there.map((set) => ({ result: keep(set), what: set.name, count: set.items.length, ...(set.result.matched > set.items.length ? { of_all_matched: set.result.matched } : {}) })), ...(empty.length ? { empty } : {}), in_view_now: inView(full.flatMap((set) => set.items)), camera: "left where the person has it" };
    },
    draw,
    async show_figure({ title, chart: values, svg, description }) {
      if (!values === !svg) throw new ToolError("Give either chart or svg.");
      if (svg && !description) throw new ToolError("Describe the picture in words too, for people who cannot see it.");
      const made = values ? chart(values) : { svg, text: description };
      await showFigure({ title, svg: made.svg, description: description ?? made.text });
      return { shown: title };
    },
    async run_code({ code }, { signal, inside, said, wants }) {
      if (inside || !runner) throw new ToolError("Code cannot be run here.");
      return clip(await runner(code, signal, { said, wants }), 9000);
    },
    async move_camera({ place: called, view, result: given, item: row, lat, lon, height_km: high, motion, asked_with: asked, those_words_ask: kind }, { signal, said, wants }) {
      // The view is the person's. Whether they asked for it to change is read from what they really wrote: by the model
      // asked about nothing else, or, where there is none to ask, from the words given as theirs.
      const meant = given ? null : asResult(called), id = given ?? meant?.result, item = row ?? meant?.item, place = meant ? null : called;
      const stays = "so the view stays as it is, whatever words this is called with. Put things on the globe, tell the person where they are, and offer to take them there.";
      if (kind.startsWith("to show") || (wants && !(await wants()))) throw new ToolError(`This request does not ask for the view to move, ${stays}`);
      if (!wants && said && !said.some((text) => words(asked).length && words(text).join(" ").includes(words(asked).join(" ")))) throw new ToolError(`The person did not say "${asked}", ${stays}`);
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
        ...(on && layers.state((await layerParts(layer))[0])?.layer.mode === "data" ? { note: "That is everything in it, all over the world. If they asked for only some of it, such as one place, turn it off and use query_data and show_results." } : {}) };
    },
    async use_capability({ name: called, arguments: args, value, go_there: going }, { signal }) {
      const id = called.trim().replace(/^(control|action)\s+/i, ""); // "control globe.labels" is the control and its kind
      const { actions } = await specs();
      if (id === "shaking_outline") return shaking(args ?? {}, signal);
      if (Object.hasOwn(actions, id)) {
        const takes = Object.entries(actions[id].properties).map(([key, part]) => `${key} (${part.enum?.join("|") ?? part.type})`).join(", ");
        if (value != null && !args) throw new ToolError(`${id} is an action, so it takes arguments and no value: ${takes || "none"}.`);
        const stays = ALSO_FLIES.has(id) && !going && !args?.drive, act = () => dispatcher.act(id, args ?? {});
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
      if (canvas.has(id)) { const old = canvas.get(id); canvas.remove(id); workspace.journal({ name: `removing ${old.title}`, what: "graphic", remove() { void canvas.restore(old); } }); return { done: `Removed ${old.title}.` }; }
      if (kept.has(id)) {
        const name = kept.get(id).name;
        return { done: globe.hide([kept.get(id)]) ? `Took ${name} off the globe.` : `${name} was not on the globe.` };
      }
      const told = [];
      if (["drawings", "everything"].includes(id)) { const all = canvas.clear(); void dispatcher.act("clear_marks", {}).catch(() => {}); told.push(`${all} drawings removed`); }
      if (["results", "everything"].includes(id)) { const all = globe.hide(globe.shown); if (!all) panel.close?.(); told.push(`${all} results taken off`); }
      if (["layers", "everything"].includes(id)) { const on = layers.active().map((st) => st.layer.id); for (const layer of on) layers.setLayer(layer, false); told.push(`${on.length} layers turned off`); }
      if (!told.length) throw new ToolError(`There is no "${id}" on the map. Drawings: ${canvas.list().map((one) => one.id).join(", ") || "none"}. Results: ${[...kept.keys()].join(", ") || "none"}. Or: last_change, drawings, results, layers, everything.`);
      return { done: `${told.join(", ")}.` };
    },
  };

  function inView(items) {
    const points = items.filter((item) => Number.isFinite(item.lon));
    if (!points.length) return "areas or lines";
    // Behind an open panel is not in view. Asking the page what is on top is slow, so a crowd is judged by a sample.
    const sample = points.length > 300 ? points.filter((_, at) => at % Math.ceil(points.length / 300) === 0) : points;
    const seen = Math.round((sample.filter((item) => earth.sees(item)).length * points.length) / sample.length);
    return seen ? `${seen} of ${points.length}` : "none: they are on another part of the globe. Say where, and offer to take the person there";
  }

  /** What the model starts from: names, counts and ids, never whole tables. */
  function state() {
    const now = context(), focus = globe.focus, there = globe.shown;
    // Something the person clicked gets an id like any other result, so "follow this" has something to name.
    const clicked = focus ? { result: keep(focus.set ?? globe.keep({ matched: 1, features: [], fields: {} }, focus.item.layer, String(focus.item.title), [focus.item])), row: focus.set ? focus.set.items.indexOf(focus.item) + 1 : 1, ...brief(focus.item, undefined) } : null;
    for (const set of there) keep(set);
    return Object.fromEntries(Object.entries({
      time_utc: now.utc, camera: { over: now.view_centre, height_km: Math.round(now.camera.altitude_m / 1000) }, basemap: now.basemap,
      layers_on: now.layers_on.map((layer) => ({ id: callName(layer.id, wholes), count: layer.count, ...(layer.status !== "ok" ? { status: layer.status } : {}) })),
      results_newest_first: [...kept].slice(-8).reverse().map(([id, set]) => ({ id, what: set.name, count: set.items.length, ...(there.includes(set) ? { on_globe: true } : {}), first: set.items.slice(0, 3).map((item) => item.title) })),
      ...((latest) => (latest ? { last_change: { was: latest.name, ...(latest.back ? { 'remove "last_change" brings back': latest.back } : {}) } } : {}))(workspace.latest?.()),
      drawings: canvas.list(), selected: clicked, pointer: now.pointer, following: now.following_flight, route: now.route, last_place: now.last_place?.name,
      drawn_shape: drawnShape() ? true : null, voice: now.voice,
    }).filter(([, value]) => value != null && !(Array.isArray(value) && !value.length)));
  }

  return {
    state, closest,
    /** The names the server gives things, read before the first look at the map. */
    async ready() { const { whole, tools } = await specs(); wholes = whole ?? {}; told = tools; },
    /** The call in a text that is nothing but one: "look_at_map", or "remove everything" where the tool needs one text. */
    written(text) {
      const [, name, rest] = /^\W*(?:tool\s+)?([a-z_]+)\b[\s:("']*([\w# -]{0,40}?)\W*$/.exec(text) ?? [], about = told.find((one) => one.name === name);
      if (!about) return null;
      const [key, more] = about.parameters?.required ?? [], takes = key && !more && about.parameters.properties[key]?.type === "string";
      return rest ? (takes && rest.split(/\s+/).length < 3 ? { name, arguments: { [key]: rest } } : null) : { name, arguments: {} };
    },
    names: () => Object.keys(TOOLS),
    /** What an id stands for, in words the person knows. */
    titleOf: (id, row = null) => (row && kept.get(id)?.items[row - 1]?.title) || kept.get(id)?.name || canvas.get(id)?.title || null,
    /** Run one tool. `schemas` come from the server, so what the model was told and what is accepted are the same. */
    async call(tool, given, { signal, inside = false, without = [], said = null, wants = null } = {}) {
      const { tools } = await specs();
      const about = tools.find((one) => one.name === tool);
      if (!about || !Object.hasOwn(TOOLS, tool) || without.includes(tool)) throw new ToolError(`There is no tool called ${tool}. There are: ${tools.map((one) => one.name).filter((one) => !without.includes(one)).join(", ")}.`);
      if (given?._unreadable) throw new ToolError("The arguments were not valid JSON. Send them again.");
      signal?.throwIfAborted();
      if (tool === "draw" && Array.isArray(given?.marks)) given = { ...given, marks: given.marks.map(sameMeaning) };
      return TOOLS[tool](fit(about.parameters, given ?? {}), { signal, inside, said, wants });
    },
    rows({ result: id, start = 0, count = 5000 }) {
      return result(id).items.slice(start, start + Math.min(5000, count)).map((item) => {
        const spot = globe.spot(item);
        return { ...Object.fromEntries(Object.entries(item).filter(([, value]) => typeof value !== "object")), lon: spot.lon ?? item.lon, lat: spot.lat ?? item.lat };
      });
    },
    picture(bytes) {
      const png = new Uint8Array(bytes);
      if (![137, 80, 78, 71].every((value, at) => png[at] === value)) throw new Error("That is not a picture.");
      let text = "";
      for (let at = 0; at < png.length; at += 32768) text += String.fromCharCode(...png.subarray(at, at + 32768));
      const id = `p${++shots}`;
      pictures.set(id, `data:image/png;base64,${btoa(text)}`);
      if (pictures.size > 20) pictures.delete(pictures.keys().next().value);
      return id;
    },
    set runner(next) { runner = next; },
    /** A new conversation: ids start again and the drawings go. */
    reset() { kept.clear(); pictures.clear(); canvas.clear(); serial = drawn = shots = 0; },
  };
}
