// Queries a connected AI app writes itself: its JavaScript reads, joins and calculates in a worker (query-sandbox.js), and
// what it saves becomes a result like any other, with an id that can be drawn, listed and searched in.
//
// This is the page's side: it fetches what the code asks for, hands over plain rows, watches the clock and ends the worker
// afterwards. Everything that comes back is checked here as data. Nothing from the code is ever run in the page.

import { codeName, itemsOf } from "./globe-results.js";

export const QUERY_LIMITS = { code: 100000, seconds: 20, wait: 60, rows: 200000, out: 25000, saves: 6, together: 3, logs: 60, calls: 500, charts: 6, returned: 6000 };

const FINDING = new Set(["query_data", "flight_paths", "earthquake", "disaster", "weather_field", "read_rows", "describe_layer", "find_capability"]);
const PART = 5000; // rows made and sent in one go, a few milliseconds of the page's time
const SHAPES = { Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3 };
const LONG_SHAPE = 3_000_000; // corners in all the new shapes of one result
const IDENTITY = new Set(["norad_id"]); // what makes the globe work out a place of its own for a thing
const many = (number) => Number(number).toLocaleString("en-US");

/** Trouble the app can act on: kind is code, data, time or limit. */
export class QueryError extends Error { constructor(message, tryThis = null, kind = "data") { super(message); this.try_this = tryThis; this.kind = kind; } }

/** Let the page draw and hear the person. A timer would wait a whole second each time in a tab that is not in front. */
const pause = () => new Promise((resolve) => { const { port1, port2 } = new MessageChannel(); port1.onmessage = () => { port1.close(); resolve(); }; port2.postMessage(0); });

/** Both ends of a flight whose route is known. */
const endsOf = (p) => (p._from_code ? { from_code: p._from_code, from_lon: p._from_lon, from_lat: p._from_lat, to_code: p._to_code, to_lon: p._to_lon, to_lat: p._to_lat } : {});
/** One thing as the code sees it, the same as a drawing does. `spot` says where it is now. */
function rowOf(item, spot) {
  const { lon, lat, height } = spot(item), { feature } = item, p = feature?.properties ?? {};
  return { ...item, layer: item.layer, ...endsOf(p), ...(p._grid ? { grid: p._grid } : {}), ...(Number.isFinite(lon) ? { lon, lat, height: height || 0 } : {}), ...(feature?.geometry && feature.geometry.type !== "Point" ? { geometry: feature.geometry } : {}) };
}
const reported = (item) => ({ lon: item.lon, lat: item.lat, height: item.feature?.geometry?.type === "Point" ? item.feature.geometry.coordinates[2] : 0 });

// --- What comes back ----------------------------------------------------------------------------------

const UNITS = { km: "km", m: "m", ft: "ft", mi: "mi", kt: "kt", mw: "MW", hpa: "hPa", km_h: "km/h", m_s: "m/s", ft_min: "ft/min", km2: "km2", usd: "USD" };
const codes = new Map();
const codeOf = (key) => { let code = codes.get(key); if (code === undefined) { if (codes.size > 5000) codes.clear(); codes.set(key, code = codeName(key)); } return code; };
/** A field's name for people, which reads back as the same field: "nearest_km" is "Nearest (km)". */
export function labelOf(code, unit = null) {
  const spoken = (text) => { const words = text.replaceAll("_", " ").trim(); return `${words[0]?.toUpperCase() ?? ""}${words.slice(1)}`; };
  const end = Object.keys(UNITS).sort((a, b) => b.length - a.length).find((one) => code.endsWith(`_${one}`));
  for (const label of [unit && `${spoken(code)} (${unit})`, end && `${spoken(code.slice(0, -end.length - 1))} (${UNITS[end]})`, unit && end && `${spoken(code.slice(0, -end.length - 1))} (${unit})`, spoken(code)]) if (label && codeName(label) === code) return label;
  return code;
}

/** A new shape as GeoJSON the map can take, or an error that names the row. */
function checkedShape(shape, number, left) {
  if (!Object.hasOwn(SHAPES, shape?.type ?? "") || !Array.isArray(shape.coordinates)) throw new QueryError(`Row ${number + 1} has a geometry that is no GeoJSON shape.`, `Give { type: "Polygon", coordinates: [[[lon, lat], …]] }, or one of ${Object.keys(SHAPES).join(", ")}.`, "code");
  const walk = (at, depth) => {
    if (depth) { if (!Array.isArray(at) || !at.length) throw new QueryError(`Row ${number + 1} has a ${shape.type} with an empty or broken list of corners.`, "Leave out rows without a shape.", "code"); for (const one of at) walk(one, depth - 1); return; }
    const [lon, lat, height] = Array.isArray(at) ? at : [];
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || (height != null && !Number.isFinite(height)) || Math.abs(lon) > 540) throw new QueryError(`Row ${number + 1} has a corner that is not [longitude, latitude].`, "Use numbers only, longitude first.", "code");
    if (Math.abs(lat) > 90) throw new QueryError(`Row ${number + 1} has the latitude ${lat}.`, "Longitude comes first: [lon, lat].", "code");
    if (--left.corners < 0) throw new QueryError(`The new shapes have more than ${many(LONG_SHAPE)} corners.`, "Save fewer or simpler shapes.", "limit");
  };
  walk(shape.coordinates, SHAPES[shape.type]);
  if (shape.type === "LineString" && shape.coordinates.length < 2) throw new QueryError(`Row ${number + 1} has a line with one point only.`, "A line needs two or more.", "code");
  return { type: shape.type, coordinates: shape.coordinates };
}
function checkedGrid(grid, number) {
  const { west, south, east, north, width, height, values, u, v } = grid ?? {}, count = width * height;
  if (![west, south, east, north].every(Number.isFinite) || !(width > 1 && height > 1 && count <= 1_000_000) || [values, u, v].some((list, at) => (at === 0 || list) && list?.length !== count)) throw new QueryError(`Row ${number + 1} has a grid that does not fit together.`, "A grid needs west, south, east, north, width, height and width x height values, at most a million.", "code");
  const clean = (list) => Array.from(list, (one) => (Number.isFinite(one) ? one : null));
  return { west, south, east, north, width, height, values: clean(values), ...(u && v ? { u: clean(u), v: clean(v) } : {}) };
}
const plain = (value) => value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value);

/**
 * What the code saved as features and items. A row that came from a layer or a result stays that very thing, with its card,
 * shape and layer; new fields are added to a copy of what it says. A row that was moved, or is new, is a thing of its own.
 */
export async function thingsOf({ rows, units = {} }, sources, { signal } = {}) {
  const features = [], items = [], keys = new Map(), left = { corners: LONG_SHAPE };
  for (let number = 0; number < rows.length; number++) {
    if (number && number % PART === 0) { await pause(); signal?.throwIfAborted(); }
    const { from, stays, fields, geometry, grid } = rows[number], old = Array.isArray(from) ? sources[from[0]]?.items[from[1]] : null, was = old?.feature?.properties ?? {}, ends = old ? endsOf(was) : {};
    const properties = { ...was }, lists = {}, known = new Map();
    let changed = !old || !stays || Boolean(grid);
    if (old) for (const key of Object.keys(was)) if (!key.startsWith("_")) known.set(codeOf(key), key);
    for (const [code, value] of Object.entries(fields ?? {})) {
      if (old && (Object.is(old[code], value) || Object.is(ends[code], value))) continue;
      if (Array.isArray(value)) { lists[code] = value; continue; } // for a drawing; a card shows words and numbers
      if (!plain(value)) continue;
      changed = true;
      let key = known.get(code) ?? keys.get(code);
      if (!key) keys.set(code, key = ["title", "subtitle"].includes(code) ? code : labelOf(code, units[code]));
      properties[key] = value;
    }
    if (!changed && !Object.keys(lists).length) { features.push(old.feature); items.push(old); continue; }
    if (grid) properties._grid = checkedGrid(grid, number);
    let layer = old?.layer ?? "query";
    if (!stays) { // it lies where the code put it, so nothing may take it for the thing that moves by itself
      layer = "query";
      delete properties["Source layer"];
      for (const [key, value] of Object.entries(properties)) if (IDENTITY.has(codeOf(key))) { delete properties[key]; properties["Satellite number"] = value; }
    }
    const feature = { type: "Feature", properties, geometry: stays && old ? old.feature.geometry : geometry ? checkedShape(geometry, number, left) : null };
    if (old?.distance_km != null && !("distance_km" in (fields ?? {}))) feature.distance_km = old.distance_km;
    const [item] = itemsOf({ features: [feature] }, layer);
    items.push(Object.assign(item, lists));
    features.push(feature);
  }
  return { features, items };
}

/** The fields of a result, code name -> the name it has in the source, as the server gives them. */
function fieldsOf(features) {
  const names = {}, step = Math.max(1, Math.floor(features.length / 500));
  for (let at = 0; at < features.length; at += step) for (const key of Object.keys(features[at].properties)) if (!key.startsWith("_")) names[codeOf(key)] ??= key;
  return names;
}

// --- Running --------------------------------------------------------------------------------------------

/**
 * `read(layer, { areas, filters, last_hours, since, until, time_field, fields, rows_most }, signal)` gives the server's answer for a layer,
 * `itemsIn(id)` the things of an earlier result, `spot(item)` where a thing is now, `ask(name, args, signal)` a finding tool,
 * "border" or "track", and `keepSet(found, layer, title, items)` makes a result and gives its id.
 */
export function createQueries({ url, read, itemsIn, keepSet, ask, spot = reported, limits: given = {}, makeWorker = (address) => new Worker(address, { name: "AI query" }) }) {
  const limits = { ...QUERY_LIMITS, ...given }, queue = [];
  let busy = 0;

  /** A turn: only a few queries run at once, so that the laptop stays quiet. */
  async function turn(signal) {
    if (busy < limits.together) { busy++; return; }
    await new Promise((resolve, reject) => {
      const one = { go() { signal?.removeEventListener("abort", leave); resolve(); } }, leave = () => { queue.splice(queue.indexOf(one), 1); reject(signal.reason); };
      queue.push(one);
      signal?.addEventListener("abort", leave, { once: true });
    });
  }
  const over = () => { const one = queue.shift(); if (one) one.go(); else busy--; };

  async function run({ code, title = "Query" } = {}, { signal } = {}) {
    signal?.throwIfAborted();
    const wrong = typeof code !== "string" || !code.trim() ? "There is no code to run." : code.length > limits.code ? `The code is too long. Keep it under ${many(limits.code)} characters.` : null;
    if (wrong) return { status: "failed", took_ms: 0, read: [], results: [], saved: [], returned: null, log: [], error: { kind: "code", line: null, message: wrong, try_this: "Give the body of an async function, such as: const rows = await q.layer(\"earthquakes\"); return q.stats(rows, \"magnitude\");" } };
    await turn(signal);
    try { return await running({ code, title }, signal); } finally { over(); }
  }

  function running({ code, title }, signal) {
    const began = performance.now(), inner = new AbortController(), sources = [], answer = { status: "ok", took_ms: 0, read: [], results: [], saved: [], returned: null, log: [], error: null }, charts = [];
    let rowsRead = 0, rowsAsked = 0, calls = 0, saves = 0, ended = false;
    return new Promise((resolve, reject) => {
      let worker = null, timer = 0, open = 0, spent = 0, waited = 0, since = performance.now();
      const stop = () => { ended = true; clearTimeout(timer); signal?.removeEventListener("abort", aborted); inner.abort(); worker?.terminate(); };
      const finish = (change) => { if (ended) return; stop(); resolve({ ...answer, ...change, ...(charts.length ? { charts } : {}), took_ms: Math.round(performance.now() - began) }); };
      const fail = (message, { kind = "code", line = null, try_this: tryThis = null } = {}, status = "failed") => finish({ status, error: { kind, line, message: String(message).slice(0, 2000), try_this: tryThis } });
      const aborted = () => { if (ended) return; stop(); reject(signal.reason); };
      signal?.addEventListener("abort", aborted, { once: true });

      // The clock counts the code's own work. While it waits for the page, another one runs: a slow source is not its fault.
      const wind = () => {
        clearTimeout(timer);
        const left = open ? limits.wait * 1000 - waited : limits.seconds * 1000 - spent;
        timer = setTimeout(() => (open
          ? fail(`The sources had not answered after ${limits.wait} seconds in all, so the query was stopped.`, { kind: "time", try_this: "Ask for fewer or smaller parts of the layers, with areas, filters or last_hours, or try again in a moment." }, "stopped")
          : fail(`The code ran for ${limits.seconds} seconds without finishing and was stopped.`, { kind: "time", try_this: "Is there an endless loop? Two loops inside each other over long lists take too long: q.within, q.nearest, q.inside and q.join do the same in a moment." }, "stopped")), Math.max(0, left));
      };
      const waits = (change) => { const now = performance.now(); if (open) waited += now - since; else spent += now - since; since = now; open += change; wind(); };

      try { worker = makeWorker(url); } catch (error) { fail(`The query could not be started: ${error.message}`); return; }
      const send = (message, transfer = []) => { if (!ended) worker.postMessage(message, transfer); };

      /** Hand a list of things to the code as rows, in parts, and remember them, so that a saved row is still its thing. */
      async function hand(id, items, about) {
        const number = sources.push({ items, about }) - 1;
        for (let from = 0; from < items.length; from += PART) {
          send({ type: "part", id, rows: items.slice(from, from + PART).map((item) => rowOf(item, spot)) });
          await pause();
          if (ended) return null;
        }
        return { number, about };
      }

      const does = {
        async layer({ layer, ...question }, id) {
          const room = limits.rows - rowsAsked;
          if (room <= 0) throw new QueryError(`This query has already read ${many(limits.rows)} rows, the most there are for one.`, "Narrow the layers with areas, filters or last_hours, and read each only once.", "limit");
          const found = await read(layer, { ...question, ...(question.since || question.until ? { time_field: "auto" } : {}), rows_most: room }, inner.signal); // auto: the server finds the field that says when
          if (ended) return null;
          const features = found?.features ?? [];
          rowsAsked += features.length;
          if (rowsAsked > limits.rows) throw new QueryError(`${layer} has ${many(features.length)} rows, more than the ${many(limits.rows)} one query may read in all.`, "Narrow it with areas, filters or last_hours.", "limit");
          rowsRead += features.length;
          const items = [];
          for (let from = 0; from < features.length; from += PART) { for (const one of itemsOf({ features: features.slice(from, from + PART) }, layer)) items.push(one); await pause(); if (ended) return null; }
          const matched = found.matched ?? features.length, cut = matched > features.length, complete = !cut && found.coverage?.complete !== false;
          const about = { layer, rows: features.length, matched, fetched_at: found.fetched_at ?? null, stale: Boolean(found.stale), complete, ...(found.coverage?.reason ? { reason: String(found.coverage.reason).slice(0, 300) } : {}) };
          answer.read.push(about);
          if (cut && answer.log.length < limits.logs) answer.log.push(`${layer}: only ${many(features.length)} of ${many(matched)} matches were read, so counts and totals of it are too low. Narrow it with areas, filters or last_hours.`);
          return hand(id, items, about);
        },
        async result({ result: called }, id) {
          const items = itemsIn(called);
          rowsAsked += items.length;
          if (rowsAsked > limits.rows) throw new QueryError(`This query would read more than ${many(limits.rows)} rows.`, "Read fewer results or smaller parts of the layers.", "limit");
          return hand(id, items, { result: called, rows: items.length });
        },
        area: ({ name }) => ask("border", { name }, inner.signal),
        track: (row) => ask("track", row, inner.signal),
        tool({ name, args }) {
          if (!FINDING.has(name)) throw new QueryError(`A query cannot use "${name}".`, `It can use ${[...FINDING].join(", ")}.`, "code");
          return ask(name, args ?? {}, inner.signal);
        },
        async save({ name, rows, units, sort }) {
          if (++saves > limits.saves) throw new QueryError(`A query saves at most ${limits.saves} results.`, "Save fewer, larger ones, and return small numbers instead.", "limit");
          if (!Array.isArray(rows) || !rows.length || rows.length > limits.out) throw new QueryError(`A result holds 1 to ${many(limits.out)} rows.`, null, "limit");
          const { features, items } = await thingsOf({ rows, units }, sources, { signal: inner.signal });
          if (ended) return null;
          const layers = new Set(items.map((item) => item.layer)), layer = layers.size === 1 ? [...layers][0] : "query", placed = features.reduce((sum, one) => sum + (one.geometry ? 1 : 0), 0), read = answer.read, fields = fieldsOf(features);
          const partly = read.filter((one) => !one.complete).map((one) => `${one.layer}: ${one.reason ?? "not all of it was read"}`), oldest = read.map((one) => one.fetched_at).filter(Boolean).sort()[0];
          const found = { matched: features.length, examined: rowsRead || features.length, features, fields, units, query: title, ...(sort ? { ranked_by: sort.field, order: sort.order } : {}), stale: read.some((one) => one.stale), coverage: { complete: !partly.length, reason: partly.join(" ") }, ...(oldest ? { fetched_at: oldest } : {}), ...(placed ? {} : { table: true }) };
          const id = await keepSet(found, layer, name || title, items);
          if (ended) return null;
          answer.results.push(id);
          answer.saved.push({ result: id, name: name || title, rows: features.length, fields: Object.keys(fields), ...(placed === features.length ? {} : placed ? { without_place: features.length - placed } : { table: "no row has a place, so it can be read but not drawn" }) });
          return id;
        },
      };

      worker.onerror = (event) => { event.preventDefault?.(); fail(event.message || "The query could not be started.", { try_this: "If it held very many rows at once, read fewer of them." }); };
      worker.onmessage = async ({ data }) => {
        if (ended) return;
        if (data.type === "log") { if (answer.log.length < limits.logs) answer.log.push(String(data.text).slice(0, 1000)); }
        else if (data.type === "chart") { if (charts.length < limits.charts) charts.push(data.chart); }
        else if (data.type === "failed") fail(data.message, data);
        else if (data.type === "done") {
          const text = JSON.stringify(data.value ?? null);
          if (data.value == null && !answer.results.length && !answer.log.length && !charts.length) answer.log.push("The code gave nothing back: no return, no q.save and no console.log.");
          finish({ returned: text.length > limits.returned ? `${text.slice(0, limits.returned - 10)}… (cut)` : data.value ?? null });
        } else if (data.type === "call") {
          waits(1);
          const reply = { type: "reply", id: data.id };
          try {
            if (!Object.hasOwn(does, data.name)) throw new QueryError(`There is no ${data.name}.`, null, "code");
            if (++calls > limits.calls) throw new QueryError(`The code asked for more than ${limits.calls} things.`, "Ask once for a whole layer and work on its rows, not once for each row.", "limit");
            reply.value = await does[data.name](data.args ?? {}, data.id);
          } catch (error) { Object.assign(reply, { error: String(error?.message ?? error), try_this: error?.try_this ?? null, kind: error?.kind ?? "data" }); }
          if (ended) return;
          try { send(reply); } catch { send({ type: "reply", id: data.id, error: "The answer could not be handed to the code." }); }
          waits(-1);
        }
      };
      wind();
      send({ type: "run", code, limits: { out: limits.out, logs: limits.logs } });
    });
  }

  return { run };
}
