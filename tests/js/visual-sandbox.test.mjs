// The helpers a connected app's own code draws with, run in the real sandbox script with the browser parts stood in for.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../../app/views/static/earth/visual-sandbox.js", import.meta.url), "utf8");
class OffscreenCanvas {
  constructor(width, height) { Object.assign(this, { width, height }); }
  getContext() { return { createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }), putImageData: (sheet) => { this.sheet = sheet; } }; }
}
/** What the code returned, or the error it ended with. `answer` stands in for the page. */
const run = (code, answer) => runWith({}, code, answer);
function runWith(lent, code, answer = () => null) {
  return new Promise((resolve, reject) => {
    let listen;
    const self = Object.create({ postMessage(message) {
      if (message.type === "done") resolve(structuredClone(message.value)); // out of the sandbox's own world
      if (message.type === "failed") reject(new Error(message.message));
      if (message.type === "call") listen({ stopImmediatePropagation() {}, data: { type: "reply", id: message.id, value: answer(message.name, message.args) } });
    } });
    self.addEventListener = (type, listener) => { if (type === "message") listen = listener; };
    const scope = vm.createContext({ self, OffscreenCanvas, ImageBitmap: class {}, setTimeout });
    vm.runInContext(source, scope);
    for (const [name, make] of Object.entries(lent)) scope[name] = make(listen);
    listen({ stopImmediatePropagation() {}, data: { type: "run", code, canvas: {}, view: null } });
  });
}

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
