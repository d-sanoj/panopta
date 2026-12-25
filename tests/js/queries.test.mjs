// The page's side of queries: real workers, real copies of the rows, and what is kept of what the code saves.
import test from "node:test";
import assert from "node:assert/strict";
import { createQueries, labelOf, thingsOf } from "../../app/views/static/earth/queries.js";
import { codeName, itemsOf } from "../../app/views/static/earth/globe-results.js";
import { makeWorker, workers } from "./query-worker.mjs";

const point = (title, lon, lat, properties = {}) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: { title, ...properties } });
const answerOf = (features, more = {}) => ({ matched: features.length, features, coverage: { complete: true }, fetched_at: "2026-12-25T10:00:00Z", stale: false, ...more });
const QUAKES = [point("Kamchatka", 158, 53, { "Depth (km)": 20, Magnitude: 7.2, _observation_id: "q1" }), point("Hokkaido", 144, 42, { "Depth (km)": 60, Magnitude: 7.1, _observation_id: "q2" })];
const PLANE = point("ANA1", 140, 36, { "ICAO address": "84a1b2", "Ground speed (kt)": 450, "NORAD ID": null, _from_code: "HND", _from_lon: 139.8, _from_lat: 35.5, _to_code: "CTS", _to_lon: 141.7, _to_lat: 42.8 });
const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Queries over named layers. `kept` holds what was saved, as [found, layer, title, items]. */
function over(layers = {}, { limits, ...more } = {}) {
  const kept = [], asked = [], reading = [];
  const queries = createQueries({ url: "x", makeWorker, limits, keepSet: (...all) => `r${kept.push(all)}`, itemsIn: (id) => { const set = kept[id.slice(1) - 1]; if (!set) throw new Error(`There is no result called ${id}.`); return set[3]; },
    read: async (layer, question, signal) => { reading.push([layer, question]); const found = layers[layer]; if (!found) throw new Error(`No single layer is called ${layer}. It could be: quakes.`); return typeof found === "function" ? found(question, signal) : Array.isArray(found) ? answerOf(found) : found; },
    ask: async (...all) => { asked.push(all.slice(0, 2)); return { name: "Japan", geometry: { type: "Polygon", coordinates: [[[130, 30], [146, 30], [146, 46], [130, 46], [130, 30]]] } }; }, ...more });
  return { queries, kept, asked, reading, run: (code, options) => queries.run({ code, title: "Test" }, options) };
}

test("a query reads, calculates and saves, and the row stays the very thing it was", async () => {
  const { run, kept, reading } = over({ quakes: QUAKES });
  const done = await run('const rows = await q.layer("quakes", { last_hours: 24 }); console.log("read", rows.length); const japan = q.inside(rows, await q.area("Japan")); return { id: await q.save(japan.map((row) => ({ ...row, felt_by: 1e6 })), { name: "In Japan", units: { felt_by: "people" } }), all: rows.length };');
  assert.deepEqual({ ...done, took_ms: 0 }, { status: "ok", took_ms: 0, read: [{ layer: "quakes", rows: 2, matched: 2, fetched_at: "2026-12-25T10:00:00Z", stale: false, complete: true }], results: ["r1"],
    saved: [{ result: "r1", name: "In Japan", rows: 1, fields: ["title", "depth_km", "magnitude", "area", "felt_by"] }], returned: { id: "r1", all: 2 }, log: ["read 2"], error: null });
  assert.deepEqual(reading, [["quakes", { last_hours: 24, rows_most: 200000 }]]);
  const [found, layer, title, [item]] = kept[0];
  assert.deepEqual([layer, title, found.matched, found.units, found.fetched_at, found.coverage.complete], ["quakes", "In Japan", 1, { felt_by: "people" }, "2026-12-25T10:00:00Z", true]);
  assert.deepEqual([item.title, item.depth_km, item.area, item.felt_by, item.observation_id, item.layer], ["Hokkaido", 60, "Japan", 1e6, "q2", "quakes"]);
  assert.deepEqual(item.feature.properties, { title: "Hokkaido", "Depth (km)": 60, Magnitude: 7.1, _observation_id: "q2", Area: "Japan", "Felt by": 1e6 });
  assert.equal(item.feature.geometry, QUAKES[1].geometry);
  assert.equal("Area" in QUAKES[1].properties, false); // the layer's own feature is untouched
});

test("rows that were not changed are the same objects, and results can be read again", async () => {
  const { run, kept } = over({ quakes: QUAKES, planes: [PLANE] });
  const done = await run('const a = await q.layer("quakes"); const id = await q.save(a, { name: "A", sort: "magnitude" }); const again = await q.result(id); await q.save([...again, ...await q.layer("planes")], { name: "Both" }); return again.map((one) => one.title)');
  assert.deepEqual([done.returned, done.results], [["Kamchatka", "Hokkaido"], ["r1", "r2"]]);
  assert.deepEqual([kept[0][0].ranked_by, kept[0][0].order], ["magnitude", "desc"]);
  assert.equal(kept[1][3][0], kept[0][3][0]);
  assert.equal(kept[0][3][0].feature.properties, QUAKES[0].properties);
  assert.deepEqual([kept[1][1], kept[1][3].map((one) => one.layer), kept[1][3][2].feature.properties === PLANE.properties], ["query", ["quakes", "quakes", "planes"], true]); // the ends of its flight are no new fields
});

test("a thing that was moved is no longer the thing that moves by itself", async () => {
  const items = itemsOf({ features: [point("ISS", 10, 10, { "NORAD ID": 25544, "Source layer": "satellites" })] }, "all");
  const { items: [moved] } = await thingsOf({ rows: [{ from: [0, 0], stays: false, fields: { title: "ISS later", norad_id: 25544 }, geometry: { type: "Point", coordinates: [50, 20, 400000] } }] }, [{ items }]);
  assert.deepEqual([moved.title, moved.lon, moved.layer, moved.norad_id, moved.satellite_number], ["ISS later", 50, "query", undefined, 25544]);
});

test("a field's name for people reads back as the same field", () => {
  for (const [code, unit, label] of [["nearest_km", null, "Nearest (km)"], ["wind_speed", "m/s", "Wind speed"], ["wind_speed_m_s", "m/s", "Wind speed (m/s)"], ["people", "people", "People"], ["km", null, "Km"], ["größe", null, "Größe"], ["size_km2", null, "Size (km2)"]]) { assert.equal(labelOf(code, unit), label); assert.equal(codeName(label), code); }
});

test("new rows, tables, shapes and grids are kept, and broken ones named", async () => {
  const { run, kept } = over();
  const done = await run('await q.save([{ title: "a", lon: 1, lat: 2, curve: [1, 2, 3], n: 1 }, { title: "b", n: 2 }], "Some"); await q.save([{ title: "t", n: 1 }], "Table"); await q.save([{ title: "f", lon: 0, lat: 0, grid: { west: 0, south: 0, east: 1, north: 1, width: 2, height: 2, values: [1, NaN, 3, 4] } }], "Field");');
  assert.deepEqual([done.status, done.saved[0].without_place, done.saved[1].table, kept[1][0].table], ["ok", 1, "no row has a place, so it can be read but not drawn", true]);
  assert.deepEqual([kept[0][3][0].curve, "Curve" in kept[0][3][0].feature.properties, kept[0][3][1].feature.geometry], [[1, 2, 3], false, null]);
  assert.deepEqual(kept[2][3][0].feature.properties._grid.values, [1, null, 3, 4]);
  for (const [row, message] of [['{ geometry: { type: "Polygon", coordinates: [[[139, 95], [1, 2], [3, 4]]] } }', /Row 1 has the latitude 95/], ['{ geometry: { type: "Polygon", coordinates: [] } }', /empty or broken/], ['{ geometry: { type: "Circle", coordinates: [1, 2] } }', /no GeoJSON shape/], ['{ geometry: { type: "LineString", coordinates: [[1, 2], ["x", 3]] } }', /not \[longitude, latitude\]/]]) {
    const { status, error } = await run(`const a = 1;\nawait q.save([${row}]);`);
    assert.deepEqual([status, error.kind, error.line], ["failed", "code", 2]);
    assert.match(error.message, message);
  }
});

test("errors say their kind and line, and what was saved before them stays", async () => {
  const { run, kept } = over({ quakes: QUAKES });
  const threw = await run('const rows = await q.layer("quakes");\nawait q.save(rows, "First");\nnull.x;');
  assert.deepEqual([threw.status, threw.results, threw.error.kind, threw.error.line, kept.length], ["failed", ["r1"], "code", 3, 1]);
  const none = await run('\nawait q.layer("quaks");');
  assert.deepEqual([none.error.kind, none.error.line], ["data", 2]);
  assert.match(none.error.message, /could be: quakes/);
  assert.match((await run('await q.tool("run_code", {})')).error.message, /cannot use "run_code"/);
  assert.match((await run("for (let i = 0; i < 7; i++) await q.save([{ n: i }]);")).error.message, /at most 6 results/);
  assert.equal((await run("  ")).status, "failed");
  assert.match((await run("const a = 1;")).log[0], /gave nothing back/);
  assert.equal((await run("Promise.reject(new Error('lost')); await new Promise((r) => setTimeout(r, 50));")).error.message, "Error: lost");
});

test("a time window reaches the server with the field it finds itself", async () => {
  const { run, reading } = over({ quakes: QUAKES });
  await run('await q.layer("quakes", { since: "2026-12-24" })');
  assert.deepEqual(reading[0][1], { since: "2026-12-24T00:00:00Z", time_field: "auto", rows_most: 200000 });
});

test("what was not read whole is said, in the answer and in what is saved from it", async () => {
  const { run, kept } = over({ many: answerOf(QUAKES, { matched: 900, stale: true, coverage: { complete: false, reason: "One source is silent." } }) });
  const done = await run('await q.save(await q.layer("many"), "Part")');
  assert.deepEqual([done.read[0].complete, done.read[0].stale, done.read[0].matched], [false, true, 900]);
  assert.match(done.log[0], /only 2 of 900/);
  assert.deepEqual([kept[0][0].stale, kept[0][0].coverage], [true, { complete: false, reason: "many: One source is silent." }]);
});

test("the code reaches nothing but q", async () => {
  const { run } = over();
  assert.deepEqual((await run('return [typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof indexedDB, typeof importScripts, typeof Worker, typeof self.postMessage, typeof send, typeof sources, Object.isFrozen(q)]')).returned, [...new Array(9).fill("undefined"), true]);
});

// --- The clock -----------------------------------------------------------------------------------------

test("an endless loop is ended, also one that hides behind a waiting layer", async () => {
  const { run } = over({ quakes: QUAKES }, { limits: { seconds: 0.4 } });
  const before = performance.now(), loop = await run('await q.layer("quakes"); while (true) {}');
  assert.deepEqual([loop.status, loop.error.kind, loop.read.length], ["stopped", "time", 1]);
  assert.match(loop.error.try_this, /endless loop/);
  assert.equal((await run('q.layer("quakes"); for (;;) {}')).status, "stopped");
  assert.ok(performance.now() - before < 4000);
  await later(100);
  assert.equal(workers.running, 0);
});

test("waiting for a slow source does not count, up to a limit of its own", async () => {
  const slow = (ms) => async () => { await later(ms); return answerOf(QUAKES); };
  const { run } = over({ slow: slow(500), never: () => new Promise(() => {}) }, { limits: { seconds: 0.35, wait: 0.9 } });
  assert.equal((await run('return (await q.layer("slow")).length')).returned, 2);
  const never = await run('await q.layer("never")');
  assert.deepEqual([never.status, never.error.kind], ["stopped", "time"]);
  assert.match(never.error.message, /sources had not answered/);
});

test("giving up in the middle ends the worker and what it was reading", async () => {
  let given = null;
  const { run } = over({ slow: (_, signal) => { given = signal; return new Promise(() => {}); } }), stop = new AbortController();
  const going = run('await q.layer("slow")', { signal: stop.signal });
  await later(150);
  stop.abort(new Error("The person stopped it."));
  await assert.rejects(going, /The person stopped it/);
  assert.equal(given.aborted, true);
  await assert.rejects(run("return 1", { signal: stop.signal }), /stopped it/);
  await later(100);
  assert.equal(workers.running, 0);
});

test("a fourth query waits its turn, and one that gives up while waiting frees it", async () => {
  let now = 0, most = 0;
  const { run } = over({ slow: async () => { most = Math.max(most, ++now); await later(150); now--; return answerOf(QUAKES); } }), stop = new AbortController(), code = 'return (await q.layer("slow")).length';
  const all = [1, 2, 3, 4, 5].map((number) => run(`${code} + ${number}`)), left = run(code, { signal: stop.signal });
  stop.abort(new Error("gone"));
  await assert.rejects(left, /gone/);
  assert.deepEqual((await Promise.all(all)).map((one) => one.returned), [3, 4, 5, 6, 7]);
  assert.equal(most, 3);
});

// --- Much ----------------------------------------------------------------------------------------------

test("25,000 against 25,000 and 200,000 rows go through quickly", async () => {
  let now = 5;
  const next = () => (now = (now * 48271) % 2147483647) / 2147483647, list = (count) => Array.from({ length: count }, (_, i) => point(`t${i}`, next() * 360 - 180, Math.asin(next() * 2 - 1) * 57.29577951, { "Power (MW)": next() * 100, Kind: `k${i % 50}`, Detected: "2026-12-24 00:49 UTC" }));
  const { run, kept } = over({ a: list(25000), b: list(25000), many: list(150000), more: list(1) });
  const done = await run(`const [a, b] = await Promise.all([q.layer("a"), q.layer("b")]); let from = performance.now(); const near = q.within(a, b, { km: 25 }); const took = performance.now() - from;
    const many = await q.layer("many"); from = performance.now(); const groups = q.group(many, "kind", { mean: "power" }), spots = q.cluster(many, { km: 20 }); await q.save(q.nearest(a, b).map((one) => ({ ...one.row, nearest_km: one.km })), "Near"); return { took, near: near.length, groups: groups.length, spots: spots.length, rest: performance.now() - from };`);
  assert.equal(done.error, null);
  assert.ok(done.returned.took < 1000, `within took ${done.returned.took} ms`);
  assert.ok(done.returned.near > 1500 && done.returned.groups === 50 && done.took_ms < 12000, JSON.stringify(done.returned));
  assert.equal(kept[0][3].length, 25000);
  assert.equal(kept[0][3][7].title, "t7"); // two layers read at once do not mix up whose row is whose
  const crowd = await run('const same = Array.from({ length: 25000 }, () => ({ lon: 5, lat: 5 })); return [q.nearest(same, same).length, q.cluster(same, { km: 1 })[0].count]');
  assert.deepEqual(crowd.returned, [25000, 25000]);
  assert.ok(crowd.took_ms < 4000);
  assert.equal((await run('await q.layer("many"); await q.layer("a"); await q.layer("b"); await q.layer("more");')).error.kind, "limit");
});
