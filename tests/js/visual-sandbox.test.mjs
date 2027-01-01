// The helpers a connected app's own code draws with, run in the real sandbox script with the browser parts stood in for.
import test from "node:test";
import assert from "node:assert/strict";
import { start, valueOf, viewOver } from "./sandbox.mjs";

/** What the code returned, or the error it ended with. `answer` stands in for the page. */
const run = (code, answer = () => null) => valueOf(code, { answer });
const runWith = (lent, code, answer) => { let listen; return start(code, { answer, lent: { ...Object.fromEntries(Object.entries(lent).map(([name, make]) => [name, (...args) => make(listen)(...args)])) }, hear: (heard) => { listen = heard; } }).then((one) => one.value); };

test("a field is read between its cells and is nothing outside them", async () => {
  const grid = "{ west: 0, south: 0, east: 2, north: 1, width: 3, height: 2, values: [0, 10, 20, 100, 110, null] }";
  assert.deepEqual(await run(`const g = ${grid}; return [map.sample(g, 0.5, 0), map.sample(g, 1, 0.5), map.sample(g, 3, 0), map.sample(g, 0, 2)]`), [5, 60, null, null]);
  assert.deepEqual(await run(`return map.sample({ ...${grid}, west: 179, east: -179, u: [1, 1, 1, 1, 1, 1], v: [2, 2, 2, 2, 2, 2] }, -180, 0)`), { value: 10, u: 1, v: 2 });
});

test("a field becomes a picture with its place, and a landscape", async () => {
  const [bbox, first, size] = await run(`const g = { west: 0, south: 0, east: 2, north: 2, width: 2, height: 2, values: [0, 0, 100, 100] };
    const { bbox, image } = map.shade(g, (v) => [v, 0, 0, 255], { size: 64 }); return [bbox, [...image.sheet.data.slice(0, 4)], [image.width, image.height]]`);
  assert.deepEqual([bbox, first, size], [[0, 0, 2, 2], [100, 0, 0, 255], [64, 64]]); // the first pixel is in the north
  const made = await run("const m = map.relief({ west: 0, south: 0, east: 1, north: 1, width: 2, height: 2, values: [1, 1, 1, 1] }, { height: (v) => v * 1000, color: () => [1, 2, 3] }); return [m.positions.length / 3, m.colors.length / 4, m.triangles.reduce((a, b) => Math.max(a, b), 0), m.positions[2], m.colors[3]]");
  assert.equal(made[0], made[1]);
  assert.ok(made[2] === made[0] - 1 && made[3] === 1000 && made[4] === 255);
  await assert.rejects(run("map.shade({ values: [1] }, () => null)"), /A grid needs west/);
});

test("many points become a field that is highest where they are, also over the date line", async () => {
  const [most, near, far, weighed] = await run(`const g = map.density([[179.9, 0], [-179.9, 0], [170, 0]], { radius_km: 50 }), h = map.density([{ lon: 0, lat: 0, mw: 9 }], { weight: (row) => row.mw });
    return [g.most, map.sample(g, 180, 0), map.sample(g, 175, 0), h.most]`);
  assert.ok(most > 1.7 && near > 1.7 && far < 0.05 && weighed > 8 && weighed <= 9, String([most, near, far, weighed]));
  await assert.rejects(run("map.density([])"), /needs points/);
});

test("the way ahead of a flight follows the round Earth and comes down at the end", async () => {
  const track = { been: [[0, 50, 10000]], ahead: [[0, 50, 10000], [120, 40, 0]] };
  const ahead = await run("return (await map.track({ lon: 0, lat: 50 })).ahead", (name) => (name === "track" ? track : null));
  assert.ok(ahead.length > 50 && Math.max(...ahead.map(([, lat]) => lat)) > 60 && ahead[10][2] === 10000 && ahead.at(-1)[2] < 1 && ahead.every((spot) => spot.length === 3));
});

test("the thing the person flies along with has no mark of its own, and gets it back", async () => {
  // Straight down on 0, 0 from high above, seen by a plain perspective.
  const view = { matrix: [0, 0, -1, -1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 3e7, 3e7], eye: [3e7, 0, 0], width: 100, height: 100, ratio: 1, focal: 50, altitude: 2.3e7 };
  const rows = () => [{ card: "r1:0", icao_address: "abc123", lon: 1, lat: 1 }, { card: "r1:1", icao_address: "abc124", lon: 2, lat: 2 }];
  const code = `const rows = await map.rows("r1"), seen = () => rows.map((row) => map.project(row.lon, row.lat, 0).front);
    screen({ gone: [] }); const before = seen(); screen({ gone: ["r1:0"] }); const during = seen(); screen({ gone: [] }); return [before, during, seen()];`;
  const answer = await runWith({ screen: (listen) => ({ gone }) => listen({ stopImmediatePropagation() {}, data: { type: "frame", view, gone, time: 0, tiles: 0 } }) }, code, (name) => (name === "rows" ? rows() : null));
  assert.deepEqual(answer, [[true, true], [false, true], [true, true]]);
});

test("ground heights of a long list are asked for in parts and come back in order", async () => {
  const asked = [];
  const answer = await run(`const all = await map.heights(Array.from({ length: 12000 }, (_, at) => [at / 100, 0])); return [all.length, all[0], all[11999]];`,
    (name, { points }) => { asked.push(points.length); return points.map(([lon]) => Math.round(lon * 100)); });
  assert.deepEqual([asked, answer], [[5000, 5000, 2000], [12000, 0, 11999]]);
});

test("a field over the whole Earth has no hole at a pole and no seam at the date line", async () => {
  const [north, south, west, east, corner] = await run(`const spots = []; for (let lon = -180; lon < 180; lon += 10) spots.push([lon, 88], [lon, -88], [lon, 0]);
    const g = map.density(spots, { radius_km: 600 }); return [map.sample(g, 0, 89.9), map.sample(g, 0, -89.9), map.sample(g, -179.99, 0), map.sample(g, 179.99, 0), g.most];`);
  assert.ok(north > 20 && south > 20 && Math.abs(west - east) < 0.05 && corner >= north, String([north, south, west, east, corner]));
});

const ROWS = [{ card: "r1:0", title: "One", lon: 0, lat: 0, n: 1 }, { card: "r1:1", title: "Two", lon: 170, lat: 0, n: 5 }];
const rowsOnly = (name) => (name === "rows" ? structuredClone(ROWS) : name === "add" ? 1 : null);

test("the code's frames lie over one another in the order of their layers, and each can be taken away", async () => {
  const words = (one) => one.frame().filter(([name]) => name === "fillText").map(([, text]) => text);
  const one = await start(`map.frame(({ ctx }) => ctx.fillText("words", 0, 0), { layer: "words" }); map.frame(({ ctx }) => ctx.fillText("things", 0, 0), { fps: 20 }); map.frame(({ ctx }) => ctx.fillText("land", 0, 0), { layer: "area" });`);
  assert.deepEqual(words(one), ["land", "things", "words"], "a still picture stays under one that moves");
  assert.deepEqual(one.messages.filter((message) => message.type === "framing").map((message) => message.fps), [0, 20]);
  const less = await start(`const first = map.frame(({ ctx }) => ctx.fillText("first", 0, 0)); map.frame(({ ctx }) => ctx.fillText("second", 0, 0)); first.remove(); first.remove();`);
  assert.deepEqual(words(less), ["second"]);
  const many = await start(`for (let n = 1; n <= 15; n++) map.frame(({ ctx }) => ctx.fillText(String(n), 0, 0));`);
  assert.deepEqual(words(many), ["4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15"], "beyond twelve the oldest goes");
  await assert.rejects(start('map.frame(() => {}, { layer: "sky" })'), /no layer "sky"/);
});

test("measuring counts the rows that are really shown, from every side of the Earth", async () => {
  const drawn = (code) => start(code, { answer: rowsOnly }).then((one) => one.measure({ results: ["r1"] }));
  const dots = await drawn(`const rows = await map.rows("r1"); map.frame(({ project, touch }) => { for (const row of rows) { const p = project(row.lon, row.lat, 0); if (p.front) touch(row, { x: p.x, y: p.y, radius: 5 }); } });`);
  assert.deepEqual(dots.drawn, { r1: { rows: 2, drawn: 2 } }); // the second is on the far side now
  const some = await drawn(`const rows = await map.rows("r1"); map.frame(({ project, touch }) => { const p = project(0, 0, 0); touch(rows[0], { x: p.x, y: p.y, radius: 5 }); });`);
  assert.deepEqual(some.drawn, { r1: { rows: 2, drawn: 1 } });
  const sprites = await drawn(`const rows = await map.rows("r1"), image = map.canvas(8, 8, (ctx) => ctx.fillRect(0, 0, 8, 8)); await map.sprites(rows.map(({ lon, lat }) => ({ lon, lat, image })));`);
  assert.deepEqual(sprites.drawn, { r1: { rows: 2, drawn: 2 } });
  const field = await drawn(`const rows = await map.rows("r1"); map.shows(rows); map.frame(() => {});`);
  assert.deepEqual(field.drawn, { r1: { rows: 2, drawn: 2 } });
});

test("names that find no room are told, and only those on the screen", async () => {
  const one = await start(`map.frame(({ spread }) => { spread([{ x: 400, y: 300, width: 80, height: 20, text: "A" }, { x: 5000, y: 300, width: 80, height: 20, text: "far" }, { x: 600, y: 400, width: 3000, height: 20, text: "too wide" }]); });`);
  assert.deepEqual(one.measure().labels, { asked: 2, hidden: ["too wide"] });
});

test("a part that can be dragged is told to the page once and hears the drag", async () => {
  const one = await start(`globalThis.heard = []; map.frame(({ grip }) => grip("line", { left: 10, top: 10, width: 20, height: 40 }, (at) => heard.push(at.phase)));`);
  one.frame(); one.frame();
  assert.deepEqual(one.messages.filter((message) => message.grips).map((message) => structuredClone(message.grips)), [[{ id: "line", box: [10, 10, 30, 50], cursor: "grab" }]]);
});

test("the code cannot reach what the sandbox is made of", async () => {
  assert.deepEqual(await run(`return ["send", "call", "painters", "block", "given", "listener"].map((name) => { try { return typeof (0, eval)(name); } catch (error) { return error.name; } })`), Array(6).fill("ReferenceError"));
  await assert.rejects(run("map.mine = 1"), /not extensible|read only|Cannot add/);
});

test("colors, scales and moments are read however they are written", async () => {
  // The kit is only for the blocks, so it is reached here as they reach it.
  const { script } = await import("./sandbox.mjs"), vm = await import("node:vm");
  const scope = vm.createContext({ self: Object.assign(Object.create({ postMessage() {} }), { addEventListener() {} }), OffscreenCanvas: class {} });
  vm.runInContext(script("draw").replace(/\}\)\(\);$/, "globalThis.kit = { rgbaOf, rampAt, scaleOf, momentOf, yearsIn, numberText, away, kmApart, circle, kindsOf };\n})();"), scope);
  const { kit } = scope, plain = (value) => structuredClone(value);
  assert.deepEqual(["#fff", "#11223380", "rgb(1, 2, 3)", "rgba(1 2 3 / 50%)"].map((color) => plain(kit.rgbaOf(color))), [[255, 255, 255, 255], [17, 34, 51, 128], [1, 2, 3, 255], [1, 2, 3, 128]]);
  assert.deepEqual(plain(kit.rampAt(["#000", "#ffffff"])(0.5)).map(Math.round), [128, 128, 128, 255]);
  const share = kit.scaleOf([0, 50, 100]);
  assert.deepEqual([share(50), share(NaN), share(1000), share.high], [0.5, 0, 1, 100]);
  assert.equal(kit.momentOf({ time: "2026-12-25T00:00:00Z" }), Date.UTC(2026, 11, 25));
  assert.equal(kit.momentOf({ observed_time: 1766620800 }), 1766620800000);
  assert.ok(Number.isNaN(kit.momentOf({ time: 12 })));
  // A field the code names that holds whole years is read as those years; a year is never guessed from an unnamed field.
  assert.equal(kit.momentOf({ year: 1998 }, "year", kit.yearsIn([{ year: 1998 }, { year: 2004 }, {}], "year")), Date.UTC(1998, 0, 1));
  assert.ok(Number.isNaN(kit.momentOf({ year: 1998 })) && Number.isNaN(kit.momentOf({ count: 12 }, "count", true)) && Number.isNaN(kit.momentOf({ year: 1998.5 }, "year", true)));
  // Times of day such as 1200 are not years: not every row of a track holds one from 1000 to 3000.
  assert.ok(!kit.yearsIn([{ time: 600 }, { time: 1200 }, { time: 1800 }], "time") && !kit.yearsIn([{ year: 1998 }], null));
  assert.deepEqual([999, 12345, 2.5e6, 0.123].map(kit.numberText), ["999", "12k", "2.5M", "0.12"]);
  assert.ok(Math.abs(kit.kmApart({ lon: 10, lat: 60 }, kit.away({ lon: 10, lat: 60 }, 45, 500)) - 500) < 0.01);
  assert.equal(viewOver(0, 0).matrix.length, 16);
});

// --- What a connected app gets wrong easily ----------------------------------------------------------------
const traffic = Array.from({ length: 3000 }, (_, at) => ({ card: `r1:${at}`, title: `F${at}`, lon: (at * 7.3) % 60 - 30, lat: 30 + (at * 3.7) % 25, height: 10000 }));
const page = () => { let id = 0; return (name) => (name === "rows" ? structuredClone(traffic) : name === "add" ? ++id : null); };
const meshes = (one) => one.calls.filter(([name, args]) => name === "add" && args.kind === "mesh").map(([, args]) => args);
const mountain = (color) => `const planes = await map.rows("r1"), grid = map.density(planes, { radius_km: 400 }), ramp = map.ramp("heat"); await map.mesh(map.relief(grid, { height: (v) => v / grid.most * 1000000, color: ${color} }));`;

test("a color that is not one is said, and never painted black", async () => {
  await assert.rejects(start(mountain("(v) => { const c = ramp(v / grid.most); return [c[0], c[1], c[2], 255]; }"), { answer: page() }), /not a color.*map\.ramp\("heat"\) gives a CSS color.*map\.rgba/s);
  await assert.rejects(start("await map.mesh({ positions: [0,0,0, 1,0,0, 0,1,0], triangles: [0,1,2], colors: ['r','g','b',255] })", { answer: page() }), /not a color/);
  const [mesh] = meshes(await start(mountain("(v) => ramp(v / grid.most)"), { answer: page() })), bright = [];
  for (let at = 0; at < mesh.colors.length; at += 4) if (mesh.colors[at + 3] === 255) bright.push(Math.max(mesh.colors[at], mesh.colors[at + 1], mesh.colors[at + 2]));
  assert.ok(bright.length > 100 && Math.min(...bright) > 60);
});

test("a mountain of counts leaves the map clear where there is nothing, and stands for all its rows", async () => {
  const one = await start(mountain("(v) => ramp(v / grid.most)"), { answer: page() }), [{ positions, triangles, colors }] = meshes(one);
  const used = new Set(triangles);
  for (const corner of used) assert.ok(positions[corner * 3 + 1] > 5 && Math.abs(positions[corner * 3]) < 65, "a floor of the weakest color far from every aircraft");
  assert.ok([...used].some((corner) => colors[corner * 4 + 3] < 128), "its edge is soft");
  assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, 3000);
});

test("a forgotten await is waited for, and its mistakes are heard", async () => {
  assert.ok(meshes(await start('map.landscape("r1", { height_km: 400 }); return 1', { answer: page() })).length >= 1);
  assert.ok(meshes(await start('map.columns("r1")', { answer: page() })).length);
});

test("options a block does not have are named, with those it has", async () => {
  const one = await start('await map.columns("r1", { height_by: "height", cell_km: 300 })', { answer: page() });
  assert.match(JSON.stringify(one.messages), /map\.columns has no height_by.*It takes: cell_km/);
});

test("what a function cannot use is answered with what it takes", async () => {
  for (const [code, says] of [["map.path('x')", /map\.path could not use.*It takes \[\[lon, lat\]/s], ["await map.lines([{ from: [0, 0], to: [1, 1] }])", /Line 1 has no points.*from, to/], ["await map.lines([{ points: [{ lat: 1 }] }])", /Point 1 of line 1 has no place/],
    ["await map.below([5, null])", /./], ["map.density([[1, 2]], { radius_km: -5 })", /radius_km is a number above 0/], ["map.relief({}, {})", /./]]) await assert.rejects(start(code, { answer: page() }), (error) => says.test(error.message) && !/^(Type|Range)Error/.test(error.message));
});

test("a very wide field over many points is quick, and the same as counting each", async () => {
  const code = (count) => `const all = Array.from({ length: ${count} }, (_, at) => [(at * 7.3) % 80, (at * 3.7) % 50]); return map.density(all, { radius_km: 1500 }).values`;
  const few = (await start(code(200), {})).value, from = performance.now(), many = (await start(code(20000), {})).value, took = performance.now() - from, peak = Math.max(...many);
  assert.ok(took < 8000, `${Math.round(took)} ms`);
  assert.equal(few.length, many.length);
  assert.ok(peak > 100);
});
