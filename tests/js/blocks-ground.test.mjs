// The ground blocks (heat, contours, columns, raised areas, spotlight, nearest zones) in the real sandbox script.
import test from "node:test";
import assert from "node:assert/strict";
import { start, viewOver } from "./sandbox.mjs";

let seed = 5;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const world = Array.from({ length: 25000 }, (_, at) => ({ card: `r1:${at}`, title: `Thing ${at}`, lon: random() * 360 - 180, lat: Math.asin(random() * 2 - 1) * 180 / Math.PI, mw: random() * 100, country: at % 2 ? "Squareland" : "Boxland" }));
const box = (west, south, east, north) => ({ type: "Polygon", coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] });
const LANDS = { Squareland: box(0, 0, 10, 10), Boxland: box(20, 0, 30, 10), Dateland: { type: "MultiPolygon", coordinates: [box(170, -20, 180, -10).coordinates, box(-180, -20, -170, -10).coordinates] } };
let rows = world.slice(0, 200), serial = 0;
const answer = (name, args) => {
  if (name === "rows") return structuredClone(rows);
  if (name === "border") { if (!LANDS[args.name]) throw new Error(`There is no place called ${args.name}.`); return { name: args.name, geometry: LANDS[args.name], lon: 5, lat: 5 }; }
  if (name === "heights") return args.points.map(() => null);
  return name === "add" ? ++serial : null;
};
const go = (code, { view = viewOver(5, 5, 6e6), using = rows } = {}) => { rows = using; return start(code, { answer, view }); };
const added = (one, kind) => one.calls.filter(([name, args]) => name === "add" && args.kind === kind).map(([, args]) => args);
/** Every number that reached the canvas, also inside paths, is a real number. */
const sound = (calls) => { const check = (value) => { if (typeof value === "number") assert.ok(Number.isFinite(value), "NaN on the canvas"); else if (value?.steps) value.steps.flat().forEach(check); }; calls.flat().forEach(check); };
const settled = (one) => { one.frame(0.1); sound(one.frame(2)); one.frame(3); return one.messages.filter((message) => message.type === "framing").at(-1)?.fps; };
const HILL = `const grid = { west: 0, south: 0, east: 20, north: 20, width: 41, height: 41, values: Array.from({ length: 1681 }, (_, at) => 100 * Math.exp(-(((at % 41) - 20) ** 2 + (Math.floor(at / 41) - 20) ** 2) / 120)) };`;

test("heat lies on the ground, stands for its rows and is strongest where most are", async () => {
  const one = await go(`const h = await map.heat([{ lon: 10, lat: 10, card: "r1:0" }, { lon: 10.1, lat: 10, card: "r1:1" }, { lon: 30, lat: -5, card: "r1:2" }], { radius_km: 100 }); return { most: h.most, radius: h.radius_km, grid: Boolean(h.grid.values), legend: h.legend }`);
  assert.ok(Math.abs(one.value.most.lon - 10) < 0.5 && Math.abs(one.value.most.lat - 10) < 0.5 && one.value.most.value > 1.8);
  assert.deepEqual([one.value.radius, one.value.grid, one.value.legend.length, added(one, "ground").length], [100, true, 3, 1]);
  assert.equal(one.messages.some((message) => message.type === "framing"), false); // a still picture asks for no frames
  assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, 3);
});

test("heat finds its own radius, weighs rows, crosses the date line and is quick with 25,000", async () => {
  const from = performance.now(), one = await go(`const h = await map.heat("r1", { value: "mw" }); return [h.radius_km, h.grid.west, h.grid.east]`, { using: world });
  assert.ok(performance.now() - from < 4000 && one.value[0] > 100 && one.value[1] === -180 && one.value[2] === 180, String(one.value));
  const line = await go(`const h = await map.heat([[179.9, 0], [-179.9, 0], [179, 1]].map(([lon, lat]) => ({ lon, lat }))); return h.most`);
  assert.ok(Math.abs(line.value.lon) > 179);
  await go(`await map.heat({ lon: 1, lat: 1 })`);
  await assert.rejects(go(`await map.heat([{ title: "x" }])`), /None of these rows has a place/);
  await assert.rejects(go(`await map.heat("r1", { value: "mass" })`), /above 0 in "mass"/);
  await assert.rejects(go(`await map.heat("r1", { bbox: [0, 1] })`), /bbox is/);
  await assert.rejects(go(`await map.heat("r1", { ramp: "" })`), /no ramp/);
  await assert.rejects(go(`await map.heat("r1", { radius_km: "wide" })`), /radius_km is a number/);
});

test("contours are closed rings at the right distance, with every fifth stronger and numbered", async () => {
  const one = await go(`${HILL} const h = await map.contours(grid, { every: 10, unit: "m" }); return { levels: h.levels, high: h.high, legend: h.legend }`, { view: viewOver(10, 10, 3e6) });
  assert.deepEqual(one.value.levels, [10, 20, 30, 40, 50, 60, 70, 80, 90]);
  assert.deepEqual([one.value.high.lon, one.value.high.lat, one.value.legend.map((part) => part.meaning)], [10, 10, ["50 m"]]);
  const calls = one.frame(2), strokes = calls.filter(([name]) => name === "stroke");
  assert.equal(strokes.length, 18);
  // 50 is reached where exp(-d2/120) is a half: 9.12 cells of half a degree from the top.
  const ring = strokes[8][1].steps, middle = [600, 400], far = ring.map(([, x, y]) => Math.hypot(x - middle[0], y - middle[1]));
  assert.ok(Math.max(...far) / Math.min(...far) < 1.06, `${Math.min(...far)} to ${Math.max(...far)}`);
  assert.ok(Math.hypot(ring[0][1] - ring.at(-1)[1], ring[0][2] - ring.at(-1)[2]) < 0.01, "closed");
  assert.ok(calls.some(([name, text]) => name === "fillText" && text === "50 m"));
  assert.equal(settled(one), 0);
});

test("contours keep a gap where nothing is known, part two ridges, and say what is wrong", async () => {
  const gap = await go(`const grid = { west: 0, south: 0, east: 3, north: 3, width: 4, height: 4, values: [0, 0, 9, 9, 0, null, 9, 9, 0, 0, 9, 9, 0, 0, 9, 9] }; await map.contours([{ card: "r1:0", title: "Field", grid }], { levels: [5], labels: false })`, { view: viewOver(1, 1, 1e6) });
  assert.equal(gap.frame(2).filter(([name]) => name === "stroke")[0][1].steps.filter(([name]) => name === "moveTo").length, 1);
  assert.equal(gap.measure({ results: ["r1"] }).drawn.r1.drawn, 1);
  const saddle = await go(`await map.contours({ west: 0, south: 0, east: 1, north: 1, width: 2, height: 2, values: [9, 0, 0, 9] }, { levels: [5], labels: false })`, { view: viewOver(0.5, 0.5, 3e5) });
  assert.equal(saddle.frame(2).filter(([name]) => name === "stroke")[0][1].steps.filter(([name]) => name === "moveTo").length, 2);
  await assert.rejects(go(`${HILL} await map.contours(grid, { every: 0.001 })`), /would make .* Try every: 10/);
  await assert.rejects(go(`${HILL} await map.contours(grid, { levels: [500] })`), /No line crosses this field: its values go from/);
  await assert.rejects(go(`${HILL} await map.contours(grid, { value: "u" })`), /has no "u". It has: values/);
  await assert.rejects(go(`await map.contours("r1")`), /no field in them/);
  await assert.rejects(go(`await map.contours({ west: 0, south: 0, east: 1, north: 1, width: 2, height: 2, values: [null, null, null, null] })`), /holds no numbers/);
});

test("columns count every row once in cells of nearly one size, over the poles and the date line", async () => {
  const from = performance.now(), one = await go(`const h = await map.columns("r1", { cell_km: 700 }); return { cells: h.cells, most: h.most[0] }`, { using: world, view: viewOver(5, 5, 6e6, { calm: true }) });
  assert.ok(performance.now() - from < 2500);
  const [{ positions, triangles, colors }] = added(one, "mesh"), RAD = Math.PI / 180, sizes = [];
  assert.equal(positions.length / 90, one.value.cells);
  assert.deepEqual([positions.every(Number.isFinite), colors.length, triangles.length], [true, positions.length / 3 * 4, one.value.cells * 48]);
  for (let at = 0; at < positions.length; at += 90) {
    const spots = Array.from({ length: 6 }, (_, k) => { const lon = positions[at + k * 3] * RAD, lat = positions[at + k * 3 + 1] * RAD; return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)]; });
    let sum = [0, 0, 0];
    spots.forEach((a, k) => { const b = spots[(k + 1) % 6]; sum = [sum[0] + a[1] * b[2] - a[2] * b[1], sum[1] + a[2] * b[0] - a[0] * b[2], sum[2] + a[0] * b[1] - a[1] * b[0]]; });
    sizes.push(Math.hypot(...sum) / 2);
  }
  sizes.sort((a, b) => a - b);
  assert.ok(sizes.at(-1) / sizes[0] < 1.45, `sizes differ ${sizes.at(-1) / sizes[0]} times`);
  // Together, with the gaps between them, they cover the whole ball once.
  assert.ok(Math.abs(sizes.reduce((a, b) => a + b, 0) / 0.92 ** 2 / (4 * Math.PI) - 1) < 0.03);
  assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, 25000);
  one.frame(1);
  const turned = performance.now(); one.frame(1.1, viewOver(6, 5, 6e6)); assert.ok(performance.now() - turned < 40);
});

test("columns add up a field, tell the biggest things, grow once and can be changed and removed", async () => {
  const code = `const rows = [{ lon: 179.99, lat: 0, mw: 5, title: "Small" }, { lon: -179.99, lat: 0, mw: 50, title: "Big" }, { lon: 0, lat: 90, mw: 1, title: "Pole" }, { lon: 3, lat: 3, title: "Unknown" }];
    const h = await map.columns(rows, { cell_km: 300, value: "mw", how: "HOW" }); const first = [h.most[0], h.left_out]; await new Promise((done) => setTimeout(done, 800)); await h.update({ how: "most", cell_km: 200 }); await h.remove(); return first`;
  const one = await go(code.replace("HOW", "total"));
  assert.deepEqual([one.value[0].value, one.value[0].count, one.value[1]], [55, 2, 1]);
  const grown = one.calls.filter(([name, args]) => name === "update" && args.kind === "mesh").map(([, args]) => args.positions[2]);
  assert.ok(grown.length > 2 && grown.every((height, at) => !at || height >= grown[at - 1]));
  assert.equal(one.calls.filter(([name]) => name === "take").length, 2);
  await assert.rejects(go(code.replace("HOW", "sum")), /how is total, mean, most, not "sum"/);
  await assert.rejects(go(`await map.columns("r1", { value: "mass" })`), /No row has a number in "mass"/);
  assert.match((await go(`return (await map.columns("r1", { cell_km: 1 })).note`, { using: world })).value, /more than 6,000 towers/);
});

test("raised areas take names, rows and numbers, and count rows that only name their country", async () => {
  const one = await go(`const h = await map.raise([{ name: "Squareland", value: 10 }, { name: "Boxland", value: 40 }, { name: "Nowhere", value: 5 }], { height_km: 100 }); return { areas: h.areas, missing: h.missing }`);
  assert.deepEqual(one.value, { areas: [{ name: "Boxland", value: 40 }, { name: "Squareland", value: 10 }], missing: ["Nowhere"] });
  assert.deepEqual(added(one, "area").map(({ height }) => Math.round(height)), [100000, 26500]);
  const [{ lines }] = added(one, "lines");
  assert.ok(lines[0].points.length / 3 > 40 && lines[0].points[2] > 100000); // long straight sides bend with the Earth
  assert.equal(settled(one), 0);
  const counted = await go(`return (await map.raise("r1")).areas`, { using: world });
  assert.deepEqual(counted.value.map((area) => area.value), [12500, 12500]);
  assert.equal(counted.measure({ results: ["r1"] }).drawn.r1.drawn, 25000);
  await assert.rejects(go(`await map.raise([{ name: "Nowhere", value: 1 }])`), /no place called Nowhere/);
  await assert.rejects(go(`await map.raise([{ name: "Boxland", value: 1 }, ...["Nowhere", "Nowhere 2", "Nowhere 3"].map((name) => ({ name, value: 1 }))])`), /Only 1 of 4 names are regions/);
  await assert.rejects(go(`await map.raise([])`), /no areas to show/);
  await assert.rejects(go(`await map.raise(["Boxland"], { value: "gdp" })`), /has a number in "gdp"/);
});

test("the spotlight dims the Earth around the areas and nothing in them, also at the horizon", async () => {
  const one = await go(`const h = await map.spotlight(["Squareland", "Dateland"], { dim: 0.5 }); return h.areas.map((area) => area.name)`);
  assert.deepEqual(one.value, ["Squareland", "Dateland"]);
  one.frame(0);
  const calls = one.frame(1), clips = calls.filter(([name]) => name === "clip");
  assert.ok(clips.length === 2 && clips.every(([, , rule]) => rule === "evenodd"));
  assert.ok(calls.findIndex(([name]) => name === "clip") < calls.findIndex(([name]) => name === "fillRect") && calls.findIndex(([name]) => name === "fillRect") < calls.findIndex(([name]) => name === "fill"));
  sound(calls);
  assert.equal(settled(one), 0);
  const [, earth] = clips[0], disc = earth.steps[0][1].steps.filter(([name]) => name !== "closePath");
  assert.ok(disc.every(([, x, y]) => Math.abs(Math.hypot(x - 600, y - 400) - Math.hypot(disc[0][1] - 600, disc[0][2] - 400)) < 3), "a circle from straight above");
  await assert.rejects(go(`await map.spotlight("Nowhere")`), /no place called Nowhere/);
  await assert.rejects(go(`await map.spotlight("Boxland", { dim: 5 })`), /dim is a number from 0 to 1, not 5/);
});

test("nearest zones are exact, cover the border once and differ from their neighbours", async () => {
  const one = await go(`const places = [[2, 5], [8, 5], [5, 9], [25, 5]].map(([lon, lat], at) => ({ lon, lat, title: "Place " + at, card: "r1:" + at })); const h = await map.nearest(places, { inside: "Squareland" }); return { zones: h.zones, without: h.without_zone }`);
  assert.deepEqual([one.value.zones.map((zone) => zone.name).sort(), one.value.without], [["Place 0", "Place 1", "Place 2"], 1]);
  assert.ok(Math.abs(one.value.zones.reduce((sum, zone) => sum + zone.km2, 0) - 1233204) < 9000, "the size of ten by ten degrees");
  assert.ok(Math.abs(one.value.zones.find((zone) => zone.name === "Place 0").km2 - one.value.zones.find((zone) => zone.name === "Place 1").km2) < 200);
  assert.equal(settled(one), 0);
  assert.deepEqual(one.measure({ results: ["r1"] }).drawn.r1.drawn, 3);
  assert.equal(new Set(one.frame(4).filter(([name]) => name === "fill").map(([, shape]) => shape)).size, 4); // three colors and the dots
});

test("nearest zones hold at the poles, for one place, for places on one spot and for 25,000", async () => {
  const pole = await go(`const h = await map.nearest([[0, 89], [120, 89], [-120, 89], [0, 89]].map(([lon, lat]) => ({ lon, lat })), { km: 500 }); return h.zones.map((zone) => zone.km2)`, { view: viewOver(0, 89, 4e6) });
  assert.ok(pole.value.length === 3 && Math.max(...pole.value) / Math.min(...pole.value) < 1.02);
  settled(pole);
  assert.equal((await go(`return (await map.nearest({ lon: 0, lat: 0, title: "Alone" })).zones.length`)).value, 1);
  const from = performance.now(), many = await go(`const h = await map.nearest("r1", { inside: "Squareland" }); return [h.left_out, h.note]`, { using: world });
  assert.ok(performance.now() - from < 3000 && many.value[0] === 23500 && /1500 of the 25000/.test(many.value[1]));
  await assert.rejects(go(`await map.nearest([{ lon: 0, lat: 0 }], { inside: "Dateland", km: 10 })`), /closest to anything inside Dateland within 10 km/);
  await assert.rejects(go(`await map.nearest("r1", { inside: 5 })`), /An area is the name/);
});
