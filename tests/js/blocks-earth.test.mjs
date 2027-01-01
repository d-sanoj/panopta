// The Earth effects (daylight, landscape, water, slice, lightning, rain and snow) in the real sandbox script.
import test from "node:test";
import assert from "node:assert/strict";
import { start, viewOver } from "./sandbox.mjs";

let seed = 9, serial = 0;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const world = Array.from({ length: 25000 }, (_, at) => ({ card: `r1:${at}`, title: `Thing ${at}`, lon: random() * 360 - 180, lat: Math.asin(random() * 2 - 1) * 180 / Math.PI, depth_km: random() * 600, rain_mm: random() * 20, time: new Date(1.78e12 + at * 100).toISOString() }));
// Sea in the west, a beach, a dike of 5 m, and a polder of 1 m behind it, then hills.
const across = (column) => (column < 10 ? -5 : column < 14 ? 0.5 : column < 16 ? 5 : column < 24 ? 1 : 50);
const terrain = (height) => ({ bbox: [west, south, east, north], cells }) => ({ west, south, east, north, width: cells, height: cells, values: Array.from({ length: cells * cells }, (_, at) => height(at % cells / cells * 32, Math.floor(at / cells) / cells * 32)) });
const TOWN = { type: "Polygon", coordinates: [[[4, 52], [5, 52], [5, 53], [4, 53], [4, 52]]] };
const answering = (rows, ground = terrain(across)) => (name, args) => {
  if (name === "rows") return structuredClone(rows);
  if (name === "terrain") return ground(args);
  if (name === "border") return { name: args.name, geometry: TOWN, lon: 4.5, lat: 52.5 };
  return name === "add" ? ++serial : null;
};
const go = (code, { view = viewOver(5, 5, 6e6), rows = world.slice(0, 300), ground } = {}) => start(code, { answer: answering(rows, ground), view });
const added = (one, kind) => one.calls.filter(([name, args]) => name === "add" && args.kind === kind).map(([, args]) => args);
const sound = (calls) => { const check = (value) => { if (typeof value === "number") assert.ok(Number.isFinite(value), "NaN on the canvas"); else if (value?.steps) value.steps.flat().forEach(check); }; calls.flat().forEach(check); return calls; };
const paceOf = (one) => one.messages.filter((message) => message.type === "framing").at(-1)?.fps;
const HILL = `const grid = { west: 0, south: 0, east: 20, north: 20, width: 41, height: 41, values: Array.from({ length: 1681 }, (_, at) => 100 * Math.exp(-(((at % 41) - 20) ** 2 + (Math.floor(at / 41) - 20) ** 2) / 120)) };`;

test("daylight puts the sun where it is and lies still for a date", async () => {
  // Known: at the June solstice the sun stands over the tropic; the equation of time is about -2 minutes then, +16 in early November.
  const at = async (time) => (await go(`return (await map.daylight({ time: ${JSON.stringify(time)} })).sun`)).value;
  const june = await at("2026-06-21T12:00:00Z"), november = await at("2026-11-03T12:00:00Z"), march = await at("2026-03-20T14:46:00Z");
  assert.ok(Math.abs(june.lat - 23.44) < 0.02 && Math.abs(june.lon - 0.45) < 0.15, JSON.stringify(june));
  assert.ok(Math.abs(november.lon + 4.1) < 0.15 && Math.abs(march.lat) < 0.03, JSON.stringify([november, march]));
  const one = await go(`await map.daylight({ time: "2026-03-20T12:00:00Z" })`), [{ bbox, image }] = added(one, "ground");
  assert.deepEqual([structuredClone(bbox), image.width], [[-180, -90, 180, 90], 1440]);
  assert.equal(one.messages.some((message) => message.type === "framing"), false);
  await assert.rejects(go(`await map.daylight({ time: "tomorrow" })`), /time is "now" or a date/);
  await assert.rejects(go(`await map.daylight("now")`), /takes its options in braces/);
});

test("daylight is dark on the night side only, follows now, and can be changed and removed", async () => {
  const seen = [], one = await start(`const h = await map.daylight({ time: "2026-03-20T12:00:00Z" }); await h.update({ twilight: false }); await h.remove(); const live = await map.daylight(); await live.remove();`,
    { answer: answering([]), lent: { createImageBitmap: async (image) => { seen.push([0, 360, 720, 1080].map((x) => image.sheet.data[(360 * 1440 + x) * 4 + 3])); return { width: image.width, height: image.height }; } } });
  assert.deepEqual([seen[0][0] > 150, seen[0][2]], [true, 0]); // midnight at the date line, noon at Greenwich
  assert.equal(seen.length, 3);
  assert.equal(one.calls.filter(([name]) => name === "take").length, 3);
});

test("a landscape is a solid mountain with a soft edge, of the height asked for", async () => {
  const one = await go(`${HILL} const h = await map.landscape([{ card: "r1:0", grid }], { height_km: 80, detail: 60 }); return { high: h.high, legend: h.legend.length }`), meshes = added(one, "mesh");
  assert.deepEqual([one.value.high.lon, one.value.high.lat, one.value.legend, meshes.length], [10, 10, 3, 2]);
  const [solid, soft] = meshes;
  assert.ok(solid.lit && solid.colors.every((part, at) => at % 4 !== 3 || part === 255) && soft.colors.some((part, at) => at % 4 === 3 && part < 200));
  assert.ok(Math.abs(solid.positions.filter((_, at) => at % 3 === 2).reduce((a, b) => Math.max(a, b)) - 81000) < 1500);
  assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, 1);
  await go(`${HILL} await map.landscape(grid, { color: "#3388aa" }); await map.landscape(grid, { color: (value) => [value, 0, 0, 255] })`);
  // Plain rows are counted by area, and all of them are shown by it.
  const plain = await go(`await map.landscape("r1", { height_km: 300 })`);
  assert.ok(added(plain, "mesh").length && plain.measure({ results: ["r1"] }).drawn.r1.drawn === 300);
  await assert.rejects(go(`${HILL} await map.landscape(grid, { detail: 5000 })`), /detail is a number from 8 to 300/);
});

test("water floods only what the sea reaches, and waits behind a dike", async () => {
  const code = (options) => `const h = await map.water({ inside: "Town", animate: false, ${options} }); return { cells: h.cells, km2: h.flooded_km2, note: h.note }`;
  const [low, open, high] = await Promise.all(["level_m: 2", "level_m: 2, connected: false", "level_m: 6"].map(async (options) => (await go(code(options))).value));
  assert.ok(low.cells > 0 && open.cells > low.cells * 1.5 && high.cells > open.cells, JSON.stringify([low, open, high]));
  assert.match(low.note, /sea walls, dikes, pumps, tides and waves are not known/);
  const land = 111.13 * 111.32 * Math.cos(52.5 * Math.PI / 180);
  assert.ok(high.km2 < land && low.km2 > 100);
  const inland = await go(code("level_m: 30"), { ground: terrain((column, row) => (column > 14 && column < 18 && row > 5 && row < 25 ? -80 : 20)) }); // a valley below the sea, with no sea near
  assert.deepEqual([inland.value.cells, /No sea reaches/.test(inland.value.note), added(inland, "ground").length], [0, true, 0]);
});

test("water rises to its level once, and says what it needs", async () => {
  const one = await go(`const h = await map.water({ level_m: 6, bbox: [179.5, 10, -179.5, 11] }); await new Promise((done) => setTimeout(done, 700)); await h.remove();`);
  assert.ok(one.calls.filter(([name, args]) => name === "update" && args.kind === "ground").length >= 2);
  assert.deepEqual(structuredClone(added(one, "ground")[0].bbox), [179.5, 10, -179.5, 11]);
  assert.equal(one.calls.at(-1)[0], "take");
  assert.equal((await go(`await map.water({ level_m: 6, inside: "Town" }); await new Promise((done) => setTimeout(done, 300));`, { view: viewOver(5, 5, 6e6, { calm: true }) })).calls.filter(([name]) => name === "update").length, 0);
  await assert.rejects(go(`await map.water({ inside: "Town" })`), /Say how many meters/);
  await assert.rejects(go(`await map.water({ level_m: 3 })`), /Say where/);
  await assert.rejects(go(`await map.water({ level_m: -3, inside: "Town" })`), /level_m is a number/);
});

test("a slice shows its walls in true proportion with the quakes inside it", async () => {
  const one = await go(`const h = await map.slice({ from: -30, to: 40, rows: "r1" }); return { inside: h.inside, outside: h.outside, layers: h.layers.map((layer) => layer.name) }`, { rows: world, view: viewOver(5, 5, 1.6e7) });
  assert.deepEqual(one.value.layers, ["Crust", "Mantle", "Outer core", "Inner core"]);
  assert.ok(Math.abs(one.value.inside - 25000 * 70 / 720) < 200, String(one.value.inside)); // a fifth of the northern half
  const calls = sound(one.frame(2)), fills = calls.filter(([name, shape]) => name === "fill" && shape).map(([, shape]) => shape.steps);
  assert.deepEqual(calls.filter(([name]) => name === "fillText").map(([, text]) => text).filter((text) => one.value.layers.includes(text)).sort(), [...one.value.layers].sort());
  // Three walls of ten shells: the core's edge lies as far from the middle as it does in the Earth.
  const far = (steps, at) => Math.hypot(steps[at][1] - steps[0][1], steps[at][2] - steps[0][2]);
  assert.ok(Math.abs(far(fills[5], 49) / far(fills[0], 49) - 3480 / 6371) < 0.03);
  assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, one.value.inside);
  one.frame(3); one.frame(4);
  assert.equal(paceOf(one), 0);
  one.frame(5, viewOver(180, 0, 1.6e7)); // from the other side nothing is seen
  assert.equal(one.ink.calls.filter(([name]) => name === "fill").length, 0);
});

test("a slice crosses the date line, opens to the south, and refuses what is no slice", async () => {
  sound((await go(`await map.slice({ from: 160, to: -150, lat: -20 })`, { view: viewOver(-175, -40, 1.6e7) })).frame(1));
  await assert.rejects(go(`await map.slice({ from: 40, to: 30 })`), /350 degrees eastwards.*western side/);
  await assert.rejects(go(`await map.slice({ from: 0, to: 60, rows: "r1", depth: "deep" })`), /number in "deep"/);
  const changed = await go(`const h = await map.slice({ from: 0, to: 60 }); await h.update({ rows: [{ lon: 30, lat: 30, depth_km: 10, card: "r1:0" }] });`);
  assert.equal(changed.measure({ results: ["r1"] }).drawn.r1.drawn, 1);
});

test("lightning strikes in the order it happened, then stands still and can play again", async () => {
  const rows = [30, 0, 60].map((minutes, at) => ({ card: `r1:${at}`, lon: at * 3, lat: 5, time: new Date(1.78e12 + minutes * 60000).toISOString() }));
  const one = await go(`const h = await map.strikes("r1", { seconds: 10 }); globalThis.again = h.play; map.on("click", () => h.play()); return { strikes: h.strikes, seconds: h.seconds, from: h.from }`, { rows });
  assert.deepEqual([one.value.strikes, one.value.seconds, one.value.from], [3, 10, "2026-05-28T20:26:40.000Z"]);
  const dots = (calls) => sound(calls).filter(([name]) => name === "arc").length, forks = (calls) => calls.filter(([name]) => name === "drawImage").length;
  assert.deepEqual([dots(one.frame(100)), forks(one.frame(100.05))], [1, 1]);
  assert.deepEqual([dots(one.frame(103)), dots(one.frame(105.1)), forks(one.frame(105.1)), forks(one.frame(108)), dots(one.frame(111))], [1, 2, 1, 0, 3]);
  one.frame(130);
  assert.equal(paceOf(one), 0);
  one.send({ type: "pointer", what: "click", at: {} });
  await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual([paceOf(one), dots(one.frame(200))], [30, 1]);
});

test("lightning takes only the last minutes, 25,000 strikes, rows without a time, and less motion", async () => {
  const many = await go(`const h = await map.strikes("r1", { minutes: 10 }); return [h.strikes, h.left_out]`, { rows: world });
  assert.deepEqual(many.value, [6001, 18999]);
  many.frame(0); many.frame(29);
  const from = performance.now(); many.frame(29.5, viewOver(9, 5, 6e6)); assert.ok(performance.now() - from < 60);
  assert.match((await go(`return (await map.strikes([{ lon: 0, lat: 0 }, { lon: 1, lat: 1 }])).note`)).value, /no time/);
  const calm = await go(`await map.strikes("r1")`, { view: viewOver(5, 5, 6e6, { calm: true }) });
  calm.frame(0);
  assert.equal(paceOf(calm), 0);
  await assert.rejects(go(`await map.strikes([{ title: "x" }])`), /None of these strikes has a place/);
});

test("rain falls only over the wet part of the screen, and stays put on the ground", async () => {
  const code = `const grid = { west: -10, south: -10, east: 20, north: 20, width: 31, height: 31, values: Array.from({ length: 961 }, (_, at) => (at % 31 > 15 ? 8 : 0)) }; const h = await map.weather(grid, { kind: "rain" }); return h.most.value`;
  const one = await go(code, { view: viewOver(5, 5, 3e6) });
  assert.equal(one.value, 8);
  assert.equal(added(one, "ground").length, 1);
  one.frame(0);
  const streaks = sound(one.frame(0.05)).filter(([name]) => name === "stroke").slice(0, 3).flatMap(([, shape]) => shape.steps);
  assert.ok(streaks.length > 200 && streaks.every(([, x]) => x > 575), `${streaks.length} from ${Math.min(...streaks.map(([, x]) => x))}`); // the dry half is left of the middle
  assert.equal(paceOf(one), 40);
  assert.equal(sound(one.frame(0.1, viewOver(180, 0, 3e6))).filter(([name]) => name === "stroke").flatMap(([, shape]) => shape.steps).length, 0);
});

test("rain and snow come from rows with an amount, also 25,000, and stand still when asked for calm", async () => {
  const from = performance.now(), one = await go(`await map.weather("r1", { kind: "snow", value: "rain_mm" })`, { rows: world, view: viewOver(5, 5, 6e6, { calm: true }) });
  assert.ok(performance.now() - from < 5000);
  assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, 25000);
  const first = structuredClone(one.frame(1).filter(([name]) => name === "fill").map(([, shape]) => shape.steps)), then = structuredClone(one.frame(9).filter(([name]) => name === "fill").map(([, shape]) => shape.steps));
  assert.ok(first.flat().length > 50);
  assert.deepEqual(first, then);
  await go(`await map.weather("r1")`); // finds rain_mm by its name
  assert.match((await go(`return (await map.weather([{ lon: 1, lat: 1, rain: 0 }])).note`)).value, /No rain falls here/);
  await assert.rejects(go(`await map.weather("r1", { kind: "hail" })`), /kind is "rain" or "snow", not "hail"/);
  await assert.rejects(go(`await map.weather([{ lon: 1, lat: 1, wind: 3 }])`), /Say which field holds the amount.*wind/);
});
