// What an AI app's query code gets: the tools of `q`, run in the sandbox as the server puts it together.
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { script, start } from "./sandbox.mjs";

/** Run a query over named lists. Resolves with { value, saved, logs, charts, calls }; `save` answers r1, r2, and so on. */
async function query(code, lists = {}, more = {}) {
  const saved = [], ran = await start(code, { kind: "query", ...more, answer: (name, args) => {
    if (name === "layer" || name === "result") { const rows = lists[args.layer ?? args.result]; if (!rows) throw new Error(`There is no layer "${args.layer}".`); return { rows: structuredClone(rows), about: { matched: rows.length, complete: true } }; }
    if (name === "save") { saved.push(structuredClone(args)); return `r${saved.length}`; }
    return more.answer?.(name, args) ?? null;
  } });
  return { value: ran.value, saved, calls: ran.calls, logs: ran.messages.filter((one) => one.type === "log").map((one) => one.text), charts: ran.messages.filter((one) => one.type === "chart").map((one) => one.chart) };
}
const valueOf = async (code, lists, more) => (await query(code, lists, more)).value;
/** The failed message with its parts: { kind, message, line, try_this }. */
async function wrong(code, lists = {}) {
  return new Promise((resolve, reject) => {
    let listen;
    const post = (data) => listen({ stopImmediatePropagation() {}, data });
    const self = Object.create({ postMessage(message) { if (message.type === "failed") resolve(message); if (message.type === "done") reject(new Error("it did not fail")); if (message.type === "call") { const rows = lists[message.args.layer]; setTimeout(() => post(message.name === "layer" ? rows ? { type: "reply", id: message.id, value: { rows: structuredClone(rows) } } : { type: "reply", id: message.id, error: "No single layer is called that. It could be: earthquakes.", kind: "data" } : { type: "reply", id: message.id, value: "r1" })); } } });
    self.addEventListener = (type, listener) => { if (type === "message") listen = listener; };
    vm.runInContext(script("query"), vm.createContext({ self, setTimeout }));
    post({ type: "run", code });
  });
}

const at = (title, lon, lat, more = {}) => ({ title, lon, lat, height: 0, layer: "things", ...more });
const RAD = Math.PI / 180, km = (a, b) => { const p = [a, b].map(({ lon, lat }) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)]); return 2 * Math.asin(Math.min(1, Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1], p[0][2] - p[1][2]) / 2)) * 6371; };
function scatter(count, seed = 7, make = () => ({})) { let now = seed; const next = () => (now = (now * 48271) % 2147483647) / 2147483647; return Array.from({ length: count }, (_, i) => at(`t${i}`, next() * 360 - 180, Math.asin(next() * 2 - 1) / RAD, { n: i, ...make(next, i) })); }

// --- Reading -------------------------------------------------------------------------------------------

test("a layer is asked for once, in the one form the page takes, however it was written", async () => {
  const { calls, value } = await query(`
    const a = await q.layer("quakes", { areas: "Japan", filters: { field: "magnitude", op: "==", value: 5 }, last_hours: "24" });
    const b = await q.layer("quakes", { areas: "Japan", filters: { field: "magnitude", op: "==", value: 5 }, last_hours: "24" });
    await q.layer("quakes", { area: ["Japan", { place: "Peru", radius_km: 20 }], where: ["magnitude", ">", 5], since: new Date(0), fields: ["lon", "magnitude"] });
    a.pop();
    return [a.length, b.length, b.about.matched, a[0] === b[0]];`, { quakes: [at("A", 1, 2), at("B", 3, 4)] });
  assert.deepEqual(value, [1, 2, 2, true]);
  assert.deepEqual(structuredClone(calls.map(([, args]) => args)), [{ layer: "quakes", areas: [{ place: "Japan" }], filters: [{ field: "magnitude", op: "=", value: 5 }], last_hours: 24 },
    { layer: "quakes", areas: [{ place: "Japan" }, { place: "Peru", radius_km: 20 }], filters: [{ field: "magnitude", op: ">", value: 5 }], since: "1970-01-01T00:00:00Z", fields: ["magnitude"] }]);
  assert.match((await wrong('await q.layer("quakes", { limit: 5 })')).try_this, /q\.rank/);
  assert.match((await wrong('await q.layer("quakes", { last_day: 5 })')).try_this, /last_hours/);
});

test("an error says the line, what was wrong and what to write instead", async () => {
  const lists = { quakes: [at("A", 1, 2, { magnitude: 5, depth_km: 10 })] };
  const field = await wrong('const rows = await q.layer("quakes");\n\nreturn q.stats(rows, "magnitud");', lists);
  assert.deepEqual([field.kind, field.line, field.message], ["code", 3, 'These rows have no field "magnitud".']);
  assert.match(field.try_this, /^Did you mean magnitude/);
  const promise = await wrong('const rows = q.layer("quakes");\nreturn q.group(rows, "title");', lists);
  assert.equal(promise.line, 2);
  assert.match(promise.try_this, /await/);
  for (const use of ["rows.length", "rows.filter(Boolean)", "[...rows]", "rows.map((one) => one)"]) assert.match((await wrong(`const rows = q.layer("quakes");\nreturn ${use};`, lists)).try_this, /Put await before q\.layer/, use);
  const layer = await wrong('const x = 1;\nawait q.layer("quaks");', lists);
  assert.deepEqual([layer.kind, layer.line], ["data", 2]);
  assert.match(layer.message, /could be: earthquakes/);
  assert.deepEqual(await wrong("const a = 1;\nlet b = 2;\nif (a) { b = ; }\nreturn b;\n// end").then(({ line, kind }) => [line, kind]), [3, "code"]);
  assert.match((await wrong("return rows[0].title")).try_this, /const or let/);
  assert.match((await wrong("const rows = []; return rows[0].title")).try_this, /rows\.length/);
  assert.match((await wrong("[1].forEach((one) => { await q.layer(one); });")).try_this, /for…of/);
  assert.match((await wrong("return q.filter([])")).try_this, /q has: layer/);
  assert.match((await wrong('return fetch("/x")')).try_this, /q\.layer/);
  assert.match((await wrong('const rows = await q.layer("quakes"); return q.rank(rows, "magnitude", { limit: 3 })', lists)).try_this, /order, top/);
  assert.equal((await wrong('throw "just text"')).message, "just text");
});

test("text that is a number counts, everything else is missing and never zero", async () => {
  const rows = [5, "7", "1,200", " 3.5 ", null, "", NaN, "n/a", undefined, true, Infinity].map((value, i) => at(`t${i}`, 0, 0, { value }));
  const { deviation, p90, ...rest } = await valueOf('return q.stats(await q.layer("a"), "value")', { a: rows }), list = [3.5, 5, 7, 1200];
  assert.deepEqual(rest, { count: 4, missing: 7, total: 1215.5, mean: 303.875, median: 6, least: 3.5, most: 1200, p10: 3.95 });
  assert.ok(Math.abs(deviation - Math.sqrt(list.reduce((sum, one) => sum + (one - 303.875) ** 2, 0) / 3)) < 1e-9 && Math.abs(p90 - 842.1) < 1e-9);
  assert.deepEqual(await valueOf('return [q.stats([], "x"), q.stats([4]), q.stats([1, 2, 3]).deviation]'), [{ count: 0, missing: 0, total: null, mean: null, median: null, least: null, most: null, deviation: null, p10: null, p90: null }, { count: 1, missing: 0, total: 4, mean: 4, median: 4, least: 4, most: 4, deviation: 0, p10: 4, p90: 4 }, 1]);
  assert.match((await wrong('return q.stats(await q.layer("a"), "title")', { a: rows })).message, /holds no numbers, but values such as "t0"/);
  assert.equal(await valueOf('return q.stats(await q.layer("a"), "Depth (km)").total', { a: [at("x", 0, 0, { depth_km: 3 })] }), 3);
  assert.equal(await valueOf('return q.stats(await q.layer("a"), "ground speed").total', { a: [at("x", 0, 0, { ground_speed_kt: 3, vertical_speed: 1 })] }), 3);
  assert.equal(await valueOf("return q.stats([1e16, 1, -1e16, 1]).total"), 2); // small numbers beside a large one are not lost
});

test("rows without a number come last in an order, and are never among the top ones", async () => {
  const rows = [3, null, "10", "none", 7].map((value) => at(String(value), 0, 0, { value }));
  assert.deepEqual(await valueOf('const a = await q.layer("a"); return [q.rank(a, "value"), q.rank(a, "value", { order: "asc" }), q.rank(a, "value", { top: 4 }), q.rank(a, "title", { order: "asc", top: 2 }), q.rank(a, (one) => one.value * 2, { top: 1 })].map((list) => list.map((one) => one.title))', { a: rows }),
    [["10", "7", "3", "null", "none"], ["3", "7", "10", "null", "none"], ["10", "7", "3"], ["3", "7"], ["10"]]);
});

// --- Space ----------------------------------------------------------------------------------------------

test("what lies within a distance is what measuring every pair finds, also over the poles and the date line", async () => {
  const a = [...scatter(500), at("east", 179.99, 10), at("pole", 20, 89.99), at("south", 0, -90), at("nowhere", null, null)], b = [...scatter(500, 99), at("west", -179.99, 10), at("other side", -160, 89.99), at("pole itself", 77, -90)];
  for (const far of [5, 300, 4000]) {
    const { saved } = await query(`const pairs = q.within(await q.layer("a"), await q.layer("b"), { km: ${far} }).flatMap(({ row, found }) => found.map((one) => [row.title + "|" + one.row.title, one.km]));
      for (let from = 0; from < pairs.length; from += 25000) await q.save(pairs.slice(from, from + 25000).map(([title, km]) => ({ title, km })), "pairs");`, { a, b });
    const got = saved.flatMap(({ rows }) => rows.map(({ fields }) => fields)), right = new Map(a.filter((one) => one.lon != null).flatMap((one) => b.map((other) => [`${one.title}|${other.title}`, km(one, other)])).filter(([, one]) => one <= far));
    assert.ok(right.size > 1);
    assert.equal(got.length, right.size, `${far} km`);
    for (const { title, km: one } of got) assert.ok(Math.abs(right.get(title) - one) < 1e-6, title);
  }
});

test("the nearest are the nearest, in order, whatever the distance", async () => {
  const a = scatter(300, 3), b = scatter(400, 5);
  const { saved } = await query('const n = q.nearest(await q.layer("a"), await q.layer("b"), { most: 3 }); await q.save(n.flatMap(({ row, found }) => found.map((one, place) => ({ title: `${row.title} ${place}`, other: one.row.title, km: one.km }))), { name: "n" });', { a, b });
  const got = new Map(saved[0].rows.map(({ fields }) => [fields.title, fields]));
  for (const one of a) [...b].map((other) => [km(one, other), other.title]).sort((x, y) => x[0] - y[0]).slice(0, 3).forEach(([far, title], place) => { const mine = got.get(`${one.title} ${place}`); assert.equal(mine.other, title); assert.ok(Math.abs(mine.km - far) < 1e-6); });
  assert.deepEqual(await valueOf('const a = await q.layer("a"); return [q.nearest(a, a)[0].nearest.title !== a[0].title, q.nearest(a, [], { keep: "all" }).length, q.nearest([], a), q.nearest(a[0], a[1])[0].nearest === a[1], q.nearest(a, [a[0]], { km: 0.001 }).length]', { a }), [true, 300, [], true, 0]);
});

test("a distance to a line or an area is measured to the line itself, and is 0 inside the area", async () => {
  const cable = { title: "Cable", layer: "cables", geometry: { type: "LineString", coordinates: [[170, 0], [-170, 0]] } }, square = { title: "Square", layer: "areas", geometry: { type: "Polygon", coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]] } };
  const found = await valueOf(`const spots = await q.layer("spots"), shapes = await q.layer("shapes");
    return q.within(spots, shapes, { km: 200 }).map(({ row, found }) => [row.title, found[0].row.title, Math.round(found[0].km * 10) / 10]);`, { spots: [at("on the cable", 179.5, 0), at("beside it", -179.5, 1), at("inside", 2, 2), at("in the hole", 5, 5), at("outside", 11, 5), at("far", 50, 50)], shapes: [cable, square] });
  assert.deepEqual(found, [["on the cable", "Cable", 0], ["beside it", "Cable", 111.2], ["inside", "Square", 0], ["in the hole", "Square", 110.8], ["outside", "Square", 110.8]]);
  assert.deepEqual(await valueOf('const [cable, square] = await q.layer("shapes"); return [Math.round(q.distance(square, [5, 11])), q.distance([5, 1], square), Math.round(q.distance([0, 0], [0, 1])), q.distance({ geometry: { type: "LineString", coordinates: [[-5, 5], [15, 5]] } }, square) < 0.01]', { shapes: [cable, square] }), [111, 0, 111, true]);
});

test("inside knows holes, several parts, the date line, a pole and a border", async () => {
  const square = (w, s, e, n) => [[w, s], [e, s], [e, n], [w, n], [w, s]];
  const lists = { spots: [at("in", 2, 2), at("hole", 5, 5), at("island", 31, 1), at("edge", 0, 5), at("fiji", 179.9, -17), at("fiji east", -179.9, -17), at("no", 100, 50), at("north pole", 0, 90), at("arctic", 120, 85), { title: "nowhere", layer: "x" }] };
  const found = await valueOf(`const rows = await q.layer("spots"), square = ${square};
    const areas = [{ title: "Holed", geometry: { type: "MultiPolygon", coordinates: [[square(0, 0, 10, 10), square(4, 4, 6, 6)], [square(30, 0, 32, 2)]] } },
      { name: "Fiji", geometry: { type: "Polygon", coordinates: [[[177, -20], [-178, -20], [-178, -15], [177, -15], [177, -20]]] } },
      { name: "Arctic", geometry: { type: "Polygon", coordinates: [Array.from({ length: 37 }, (_, i) => [((i * 10 + 180) % 360) - 180, 80])] } }];
    return q.inside(rows, areas, { name: "where" }).map((one) => [one.title, one.where]);`, lists);
  assert.deepEqual(found, [["in", "Holed"], ["island", "Holed"], ["edge", "Holed"], ["fiji", "Fiji"], ["fiji east", "Fiji"], ["north pole", "Arctic"], ["arctic", "Arctic"]]);
  // A line that only crosses an area lies in it as well.
  assert.deepEqual(await valueOf(`const square = ${square}; return q.inside([{ title: "through", geometry: { type: "LineString", coordinates: [[-5, 5], [15, 5]] } }, { title: "past", geometry: { type: "LineString", coordinates: [[-5, 15], [15, 15]] } }, { title: "around", geometry: { type: "Polygon", coordinates: [square(-20, -20, 20, 20)] } }], { name: "Box", geometry: { type: "Polygon", coordinates: [square(0, 0, 10, 10)] } }).map((one) => one.title)`), ["through", "around"]);
  assert.match((await wrong('return q.inside(await q.layer("spots"), "Japan")', lists)).try_this, /q\.area\("Japan"\)/);
});

test("overlap gives the shared square kilometers and shares", async () => {
  const square = (title, w, s, e, n) => ({ title, geometry: { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } });
  const [pair, east, ...rest] = await valueOf('return q.overlap(await q.layer("a"), await q.layer("b")).map((one) => [one.a.title, one.b.title, Math.round(one.km2), Math.round(one.share_a * 100), Math.round(one.share_b * 100)])', { a: [square("A", 0, 0, 10, 10), square("Date line", 175, 0, 185, 10)], b: [square("B", 5, 0, 15, 10), square("touches", 10, 0, 20, 10), square("West", -180, 0, -178, 5)] });
  const half = (5 * RAD) * Math.sin(10 * RAD) * 6371 ** 2;
  assert.deepEqual([pair[0], pair[1], pair[3], pair[4]], ["A", "B", 50, 50]);
  assert.ok(Math.abs(pair[2] / half - 1) < 1e-4);
  assert.deepEqual([east[0], east[1], east[4]], ["Date line", "West", 100]);
  assert.deepEqual(rest, []);
});

test("clusters are those of the plain method, on the date line and in a crowd", async () => {
  let now = 11;
  const next = () => (now = (now * 48271) % 2147483647) / 2147483647, blob = (lon, lat, count, wide) => Array.from({ length: count }, (_, i) => at(`${lon}/${i}`, ((lon + (next() - 0.5) * wide + 540) % 360) - 180, lat + (next() - 0.5) * wide));
  const points = [...blob(180, 0, 60, 1), ...blob(20, 45, 40, 0.5), ...blob(21.5, 45, 30, 0.5), ...scatter(60, 5), ...Array.from({ length: 50 }, (_, i) => at(`same ${i}`, 100, -30))];
  const plain = (rows, far, least) => { // DBSCAN as written in the book
    const near = rows.map((one) => rows.flatMap((other, i) => (km(one, other) <= far ? [i] : []))), core = near.map((list) => list.length >= least), label = new Array(rows.length).fill(-1);
    let count = 0;
    rows.forEach((_, i) => { if (!core[i] || label[i] >= 0) return; const id = count++, todo = [i]; label[i] = id; while (todo.length) for (const j of near[todo.pop()]) if (label[j] < 0) { label[j] = id; if (core[j]) todo.push(j); } });
    return { sizes: Array.from({ length: count }, (_, id) => label.filter((one, i) => one === id && core[i]).length).sort((a, b) => b - a), clustered: label.filter((one) => one >= 0).length };
  };
  for (const [far, least] of [[20, 3], [80, 4], [600, 5]]) {
    const found = await valueOf(`return q.cluster(await q.layer("p"), { km: ${far}, least: ${least} }).map((one) => [one.lon, one.lat, one.count, one.radius_km, one.rows.length])`, { p: points }), right = plain(points, far, least);
    assert.equal(found.length, right.sizes.length, `${far} km`);
    assert.equal(found.reduce((sum, one) => sum + one[2], 0), right.clustered);
    assert.ok(found.every(([, , count, , rows]) => count === rows));
  }
  const [first] = await valueOf('return q.cluster(await q.layer("p"), { km: 80 })', { p: blob(180, 0, 60, 1) });
  assert.ok(Math.abs(Math.abs(first.lon) - 180) < 0.3 && first.radius_km < 90 && first.rows === "(60 rows)");
  assert.deepEqual(await valueOf("return q.cluster([], { km: 5 })"), []);
  assert.match((await wrong("return q.cluster([{ lon: 1, lat: 1 }])")).message, /distance in kilometers/);
});

// --- Tables --------------------------------------------------------------------------------------------

test("join finds partners by value whatever the case, keeps the place, and says why nothing met", async () => {
  const lists = { a: [{ title: "Japan table", code: "JP ", people: 125 }, { title: "Peru table", code: "PE", people: 34 }, { title: "?", code: null }], b: [at("Japan", 138, 36, { iso: "jp", people: 1 }), at("Chile", -70, -30, { iso: "cl" })] };
  const [met, all, by, none] = await valueOf('const a = await q.layer("a"), b = await q.layer("b"); return [q.join(a, b, { on: ["code", "iso"] }), q.join(a, b, { on: ["code", "iso"], keep: "all" }).length, q.join(a, b, { on: (x, y) => x.people > 100 && y.iso === "cl" }).length, q.join(a, b, { on: ["title", "iso"] }).length]', lists);
  assert.deepEqual(met, [{ title: "Japan table", code: "JP ", people: 125, lon: 138, lat: 36, height: 0, layer: "things", iso: "jp", other_title: "Japan", other_people: 1 }]);
  assert.deepEqual([all, by, none], [3, 1, 0]);
  const { logs } = await query('q.join(await q.layer("a"), await q.layer("b"), { on: ["title", "iso"] }); return 1', lists);
  assert.match(logs[0], /found no pairs.*"Japan table".*"jp"/);
  assert.match((await wrong('const rows = Array.from({ length: 1100 }, () => ({ k: 1 })); q.join(rows, rows, { on: "k" })')).message, /more than 1,000,000 rows/);
});

test("groups come with their numbers, their middle and their rows", async () => {
  const rows = [at("a", 179, 0, { kind: "x", size: 1 }), at("b", -179, 0, { kind: "x", size: "3" }), at("c", 10, 10, { kind: "y", size: null }), at("d", 0, 0, { kind: "" })];
  const [x, none, y] = await valueOf('const g = q.group(await q.layer("a"), "kind", { mean: "size", total: ["size"] }); return g.map((one) => ({ ...one, again: one.mean, names: one.rows.map((row) => row.title), rows: undefined }))', { a: rows });
  assert.deepEqual([x.kind, x.title, x.count, x.mean_size, x.total_size, Math.abs(Math.round(x.lon)), x.names], ["x", "x", 2, 2, 4, 180, ["a", "b"]]);
  assert.deepEqual([y.mean_size, y.total_size, none.kind], [null, null, "Not reported"]);
  assert.deepEqual(await valueOf('return q.group(await q.layer("a"), (row) => Math.sign(row.lon)).map((one) => [one.group, one.count])', { a: rows }), [[1, 2], [-1, 1], [0, 1]]);
  assert.deepEqual(await valueOf('return q.group([], "kind")'), []);
});

test("a pivot counts or adds up, with every cell filled", async () => {
  const rows = [["JP", "sea", 5], ["JP", "land", 6], ["JP", "sea", 7], ["CL", "sea", null]].map(([country, where, size]) => at("q", 0, 0, { country, where, size }));
  assert.deepEqual(await valueOf('const a = await q.layer("a"), p = q.pivot(a, { row: "country", column: "where", value: "size", how: "max" }); return [q.pivot(a, { row: "country", column: "where" }), p, p.columns]', { a: rows }),
    [[{ country: "JP", title: "JP", count: 3, sea: 2, land: 1 }, { country: "CL", title: "CL", count: 1, sea: 1, land: 0 }], [{ country: "JP", title: "JP", count: 3, sea: 7, land: 6 }, { country: "CL", title: "CL", count: 1, sea: null, land: null }], ["sea", "land"]]);
});

test("scores say how they were made, and outliers how far out they are", async () => {
  const rows = [at("best", 0, 0, { wind: 10, price: 1 }), at("worst", 0, 0, { wind: 0, price: 9 }), at("half", 0, 0, { wind: 5, price: null })];
  const [list, how, again] = await valueOf('const s = q.score(await q.layer("a"), { wind: 3, price: 1 }, { invert: "price" }); return [s.map((one) => [one.title, one.score, one.score_lacks ?? ""]), s.how, q.score.how === s.how]', { a: rows });
  assert.deepEqual(list, [["best", 100, ""], ["half", 50, "price"], ["worst", 0, ""]]);
  assert.match(how, /wind \(75%\), price \(25%, lower is better\)/);
  assert.equal(again, true);
  assert.match((await wrong('return q.score(await q.layer("a"), { wind: 1 }, { invert: ["price"] })', { a: rows })).message, /invert names price/);
  const usual = Array.from({ length: 50 }, (_, i) => at(`n${i}`, 0, 0, { value: 10 + (i % 5) }));
  assert.deepEqual(await valueOf('return q.outliers(await q.layer("a"), "value").map((one) => [one.title, one.usual, one.how_far > 100])', { a: [...usual, at("odd", 0, 0, { value: 500 }), at("none", 0, 0, {})] }), [["odd", 12, true]]);
  assert.deepEqual(await valueOf('return [q.outliers(Array.from({ length: 30 }, () => ({ v: 4 })), "v"), q.outliers([...Array.from({ length: 30 }, () => ({ v: 4 })), { v: 9 }], "v").length]'), [[], 1]);
});

// --- Time ------------------------------------------------------------------------------------------------

test("a time is read as sources write it, and is UTC without a zone", async () => {
  assert.deepEqual(await valueOf(`return ["2026-12-24 00:49 UTC", "2026-12-24T00:49:00", "2026-12-24T02:49:00+02:00", 1798073340, "1798073340000", new Date(1798073340000), "20261224004900", "24 Dec 2026 00:49"].map((one) => q.time(one) === 1798073340000)`), new Array(8).fill(true));
  assert.deepEqual(await valueOf('return ["Boeing 737", "", null, "2026", 2026, "2026-13-40", "7700", true].map((one) => q.time(one))'), new Array(8).fill(null));
});

test("a trend has every period, also the empty ones, and compare says what changed", async () => {
  const quake = (time, magnitude, country = "JP") => at("q", 0, 0, { detected: time, magnitude, country });
  const rows = [quake("2026-11-30 23:59 UTC", 4), quake("2026-12-02 05:00 UTC", 6), quake("2026-12-02 06:00 UTC", 5), quake(null, 9)];
  const [days, months, weeks, about] = await valueOf('const a = await q.layer("a"), d = q.trend(a, { every: "day", value: "magnitude", how: "most" }); return [d.map((one) => [one.from, one.count, one.value]), q.trend(a, { every: "month" }).map((one) => [one.from, one.to, one.value]), q.trend(a, { every: "week" })[0].from, [d.field, d.undated]]', { a: rows });
  assert.deepEqual(days, [["2026-11-30T00:00:00Z", 1, 4], ["2026-12-01T00:00:00Z", 0, null], ["2026-12-02T00:00:00Z", 2, 6]]);
  assert.deepEqual(months, [["2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z", 1], ["2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z", 2]]);
  assert.deepEqual([weeks, about], ["2026-11-30T00:00:00Z", ["detected", 1]]); // a Monday
  assert.match((await wrong('return q.trend([{ time: 1 }, { time: "1970-01-01" }, { time: "2026-01-01" }], { every: "minute", field: "time" })')).message, /would give [\d,]+ periods/);
  assert.deepEqual(await valueOf('const a = await q.layer("a"); return [q.window(a, { since: "2026-12-01" }).length, q.window(a, { hours: 1, until: "2026-12-02 06:00" }).length, q.window(a, { hours: 1 }).length, q.window(a, { hours: 1 }).undated]', { a: rows }), [2, 2, 0, 1]);
  assert.deepEqual(await valueOf('return q.compare([{ k: "a", v: 2 }, { k: "b", v: 5 }, { k: "z", v: 0 }], [{ k: "a", v: 3 }, { k: "c", v: 1 }, { k: "z", v: 4 }], { by: "k", value: "v" }).map((one) => [one.key, one.before, one.after, one.change, one.change_percent])'), [["z", 0, 4, 4, null], ["a", 2, 3, 1, 50], ["b", 5, null, null, null], ["c", null, 1, null, null]]);
  assert.deepEqual(await valueOf('const r = q.replay(await q.layer("a")); return [r.map((one) => Math.round(one.at * 100) / 100), r.from, r.undated]', { a: rows }), [[0, 0.97, 1], "2026-11-30T23:59:00Z", 1]);
});

// --- What leaves -------------------------------------------------------------------------------------------

test("a saved row says which thing it is, and a moved or new one is a thing of its own", async () => {
  const shape = { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
  const { saved, value, logs } = await query(`const rows = await q.layer("a");
    rows[0].inPlace = 5;
    return q.save([rows[0], { ...rows[1], nearestKm: 2.5, lon: Number(rows[1].lon.toFixed(2)) }, { ...rows[0], lon: 90 }, { title: "new", lon: 1, lat: 2, height: 500, when: new Date(0), curve: [1, 2, null], bad: { a: 1 }, none: NaN }, { count: 7 }, { ...rows[2], people: 3n }], { name: "Mine", units: { nearestKm: "km", nothing: "m" } });`,
  { a: [at("one", 10.123456, 20, { magnitude: 5 }), at("two", 30.123456, 40), { title: "area", layer: "areas", geometry: shape }] });
  assert.equal(value, "r1");
  const [inPlace, copy, moved, fresh, count, area] = saved[0].rows;
  assert.deepEqual(inPlace, { from: [0, 0], stays: true, fields: { title: "one", magnitude: 5, in_place: 5 } });
  assert.deepEqual([copy.from, copy.stays, copy.fields.nearest_km, copy.geometry], [[0, 1], true, 2.5, undefined]); // a rounded position is the same place
  assert.deepEqual([moved.from, moved.stays, moved.geometry.coordinates], [[0, 0], false, [90, 20]]);
  assert.deepEqual([fresh.from, fresh.fields, fresh.geometry.coordinates], [null, { title: "new", when: "1970-01-01T00:00:00Z", curve: [1, 2, null], none: null }, [1, 2, 500]]);
  assert.deepEqual([count.fields.title, count.geometry, area.stays, area.fields.people], ["Mine: 7", undefined, true, 3]);
  assert.deepEqual(saved[0].units, { nearest_km: "km", nothing: "m" });
  assert.match(logs.join("\n"), /nearestKm is nearest_km[\s\S]*left out bad[\s\S]*units names nothing/);
});

test("saving takes what the tools give, sorts it, and refuses too much with a way on", async () => {
  const { saved } = await query('const a = await q.layer("a"); await q.save(q.within(a, a, { km: 200 }), { name: "Pairs", sort: ["nearest_km", "asc"] }); q.save(q.group(a, "kind"), "Kinds");', { a: [at("p", 0, 0, { kind: "x" }), at("r", 1, 0, { kind: "x" }), at("s", 1.2, 0, { kind: "x" })] });
  assert.deepEqual(saved[0].rows.map(({ fields }) => [fields.title, fields.near, fields.nearest]), [["r", 2, "s"], ["s", 2, "r"], ["p", 2, "r"]]);
  assert.deepEqual([saved.length, saved[1].name, saved[1].rows[0].fields], [2, "Kinds", { kind: "x", title: "x", count: 3 }]); // also without await
  const much = await wrong('await q.layer("a");\nawait q.save(Array.from({ length: 25001 }, (_, n) => ({ n })), { name: "All" });', { a: [] });
  assert.deepEqual([much.kind, much.line, much.message], ["limit", 2, 'q.save got 25,001 rows for "All", and a result holds at most 25,000.']);
  const nothing = await query('return [await q.save([], { name: "None" })]');
  assert.deepEqual([nothing.value, nothing.saved.length], [[null], 0]);
  assert.match(nothing.logs[0], /nothing to save/);
  assert.match((await wrong('await q.save([{ title: "a", place: q.area("Japan") }])')).message, /"place" holds a Promise/);
  assert.match((await wrong('await q.save([5])')).message, /one of these is number/);
});

test("what comes back is plain and short, without shapes and hidden parts", async () => {
  const value = await valueOf('const a = await q.layer("a"); console.log(a[0], a); return { map: new Map([["k", 1]]), set: new Set([1, 2]), a, first: a[0], big: 5n, bad: NaN, id: q.save(a, "Late"), when: new Date(0), call: () => 1 }', { a: Array.from({ length: 3000 }, (_, i) => at(`row ${i}`, i / 100, 0, i ? {} : { geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] } })) });
  assert.ok(JSON.stringify(value).length <= 6000);
  assert.deepEqual([value.map, value.set, value.big, value.bad, value.id, value.when, value.call], [{ k: 1 }, [1, 2], 5, null, "r1", "1970-01-01T00:00:00.000Z", "(a function)"]);
  assert.deepEqual([value.first.geometry, "_row" in value.first], ["(LineString)", false]);
  assert.match(value.a.at(-1), /… 2,9\d\d more/);
  const { charts } = await query('q.chart({ labels: ["a", "b"], values: [1, "2"], unit: "km" }); q.chart([{ title: "x", count: 4 }]); return 1');
  assert.deepEqual(structuredClone(charts), [{ unit: "km", labels: ["a", "b"], values: [1, 2] }, { labels: ["x"], values: [4] }]);
});

test("the way ahead of a flight is the shortest one, at its height until it comes down", async () => {
  const ahead = await valueOf('return (await q.track({ title: "ANA1", icao_address: "84a1b2", lon: 0, lat: 0, height: 10000, to_lon: 20, to_lat: 0 })).ahead.map((one) => one.map(Math.round))', {}, { answer: (name, args) => ({ been: [], ahead: [[args.lon, args.lat, args.height], [...args.to, 0]] }) });
  assert.ok(ahead.length > 30);
  assert.deepEqual([ahead[0], ahead.at(-1)], [[0, 0, 10000], [20, 0, 0]]);
});

test("empty lists give empty answers everywhere", async () => {
  assert.deepEqual(await valueOf(`const area = { name: "A", geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } };
    return [q.within([], [], { km: 5 }), q.nearest([], []), q.inside([], area), q.overlap([], []), q.join([], [], { on: "x" }), q.pivot([], { row: "a", column: "b" }), q.rank([], "x"), q.outliers([], "x"), q.score([], { x: 1 }), q.window([], { hours: 1 }), q.trend([]), q.compare([], [], { by: "x" }), q.replay([])].map((one) => one.length)`), new Array(13).fill(0));
});

test("a number the code returns under the name rows stays that number", async () => {
  // It was shown as "(NaN rows)": only a list of rows that says its count is shortened.
  assert.deepEqual(await valueOf("return { rows: 25000, sats: 3 };"), { rows: 25000, sats: 3 });
});

test("a warning that is only a spot is left out of an overlap, and an answer without any outline is refused", async () => {
  const area = (title, w) => ({ title, geometry: { type: "Polygon", coordinates: [[[w, 0], [w + 10, 0], [w + 10, 10], [w, 10], [w, 0]]] } }), spot = { title: "Spot", lon: 1, lat: 1 };
  const lists = { a: [area("A", 0), spot], b: [area("B", 5)], spots: [spot] };
  assert.deepEqual(await valueOf('return q.overlap(await q.layer("a"), await q.layer("b")).map((one) => one.a.title)', lists), ["A"]);
  assert.match((await wrong('return q.overlap(await q.layer("spots"), await q.layer("b"))', lists)).message ?? "", /no outline/);
});
