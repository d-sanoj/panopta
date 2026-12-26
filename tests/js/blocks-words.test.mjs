// The building blocks for words and numbers, run in the real sandbox script with the browser parts stood in for.
import test from "node:test";
import assert from "node:assert/strict";
import { start, viewOver } from "./sandbox.mjs";

const rowsOf = (sets) => (name, args) => (name === "rows" ? structuredClone(sets[args.result]).map((row, at) => ({ ...row, card: `${args.result}:${at}` })) : 1);
const draw = (code, sets = {}, view = viewOver(0, 0, 3e6), answer = rowsOf(sets)) => start(code, { answer, view });
const paths = (calls) => calls.flatMap(([, ...args]) => args).filter((one) => one?.steps);
const sound = (calls) => { for (const [name, ...args] of [...calls, ...paths(calls).flatMap((one) => one.steps)]) for (const one of args) if (typeof one === "number") assert.ok(Number.isFinite(one), `${name} got ${args}`); return calls; };
const words = (calls) => calls.filter(([name]) => name === "fillText").map(([, text]) => text);
const plates = (calls) => calls.filter(([name, , , , , corner]) => name === "roundRect" && corner === 7).map(([, left, top, width, height]) => [left, top, left + width, top + height]);
const overlap = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const play = (one, seconds, from = 0, view = undefined) => { let calls; for (let time = from; time <= from + seconds + 1e-6; time += 0.05) calls = one.frame(time, view); return sound(calls); };
const pace = (one) => one.messages.findLast((message) => message.type === "framing")?.fps;
const grips = (one) => structuredClone(one.messages.findLast((message) => message.grips).grips);
const press = async (one, id) => { one.send({ type: "held", id, at: { phase: "press", x: 0, y: 0 } }); await new Promise((resolve) => setTimeout(resolve)); };
const many = (count, more = () => ({})) => Array.from({ length: count }, (_, at) => ({ title: `Row ${at}`, lon: ((at * 137.508) % 360) - 180, lat: Math.asin(((at * 0.61803) % 1) * 2 - 1) * 57.29578, ...more(at) }));
const quick = (one, limit = 20) => { one.frame(3); const from = performance.now(); for (let at = 0; at < 10; at++) one.frame(3 + at / 30, viewOver(at / 5, 0, 2e7)); const took = (performance.now() - from) / 10; assert.ok(took < limit, `a frame took ${took.toFixed(1)} ms`); };

const cities = ["London", "Paris", "Brussels", "Amsterdam", "Frankfurt", "Zurich", "Lille", "Ghent", "Antwerp", "Cologne"].map((title, at) => ({ title, lon: 4 + (at % 4) * 0.3, lat: 50 + (at >> 2) * 0.3, flights: 31 - at }));
test("labels name the most important, apart from each other and from Panopta's own names", async () => {
  const view = { ...viewOver(4.5, 50.3, 6e5), names: [{ name: "Paris", box: [560, 420, 600, 436] }], panels: [[620, 100, 900, 380]] };
  const one = await draw('const { shown } = await map.labels("r1", { most: 6, sub: "flights", by: "flights" }); return shown', { r1: [...cities].reverse() }, view);
  assert.deepEqual(one.value, ["London", "Paris", "Brussels", "Amsterdam", "Frankfurt", "Zurich"]);
  const calls = play(one, 1), boxes = plates(calls);
  assert.ok(boxes.length >= 5 && boxes.length <= 6, `${boxes.length} plates`);
  for (const [at, box] of boxes.entries()) { assert.ok(!boxes.some((other, i) => i !== at && overlap(box, other)), `plates cover each other: ${boxes}`); assert.ok(!overlap(box, [620, 100, 900, 380]) && !overlap(box, [560, 420, 600, 436])); }
  assert.ok(words(calls).includes("London") && words(calls).includes("31"));
  assert.equal(pace(one), 0);
});

test("a name that is on the map already is not written again", async () => {
  const spot = { title: "Paris", lon: 0, lat: 0 }, view = { ...viewOver(0, 0, 1e6), names: [{ name: "Paris", box: [610, 390, 650, 410] }] };
  assert.deepEqual(words(play(await draw('await map.labels("r1")', { r1: [spot] }, view), 1)), []);
  assert.deepEqual(words(play(await draw('await map.labels("r1", { sub: "n" })', { r1: [{ ...spot, n: 28 }] }, view), 1)), ["28"]);
});

test("a label keeps its side while the map turns", async () => {
  const one = await draw('await map.labels("r1", { most: 10 })', { r1: cities }, viewOver(4.5, 50.3, 1.5e6)), sides = new Map(), moved = new Map(); // one glide takes a few frames
  let changes = 0;
  for (let at = 0; at <= 100; at++) {
    const calls = one.frame(at / 30, viewOver(4.5 + at / 40, 50.3, 1.5e6)), pins = calls.filter(([name, , , radius]) => name === "arc" && radius === 3.6);
    plates(calls).forEach(([left, top], i) => { const [, x, y] = pins[i], key = words(calls)[i], now = [left - x, top - y], before = sides.get(key); if (before && Math.hypot(now[0] - before[0], now[1] - before[1]) > 12) { if (at - (moved.get(key) ?? -99) > 10) changes++; moved.set(key, at); }; sides.set(key, now); });
  }
  assert.ok(changes <= 2, `${changes} jumps`);
});

test("labels say what is missing and are light with 25,000 rows", async () => {
  await assert.rejects(draw("await map.labels([{ lon: 0, lat: 0 }])"), /words to write in "title"/);
  await assert.rejects(draw('await map.labels([{ title: "a", lon: 0, lat: 0 }], { by: "size" })'), /number in "size"/);
  await assert.rejects(draw('await map.labels([{ title: "a", lon: 0, lat: 0 }], { most: 0 })'), /most must be a number from 1/);
  const one = await draw('await map.labels("r1", { by: "n", color: "n" })', { r1: many(25000, (at) => ({ n: at })) }, viewOver(0, 0, 2e7));
  play(one, 1); quick(one);
});

test("charts share one scale, say the last value and open their row", async () => {
  const sets = { r1: [{ title: "Delhi", lon: 0, lat: 0, week: [10, 20, null, 40] }, { title: "A very long name of a town", lon: 8, lat: 3, week: [1, 2, 3, 4] }, { title: "None", lon: 5, lat: 5 }] };
  const one = await draw('const { low, high, left_out } = await map.chart("r1", { bars: "week", unit: "µg" }); return [low, high, left_out]', sets);
  assert.deepEqual(one.value, [1, 40, 1]);
  const calls = play(one, 1), tall = calls.filter(([name]) => name === "rect").map(([, , , , height]) => height);
  assert.ok(words(calls).includes("40 µg") && words(calls).includes("Delhi") && words(calls).some((text) => text.endsWith("…")));
  assert.ok(Math.abs(Math.max(...tall) / tall.find((height) => Math.abs(height - 42 * 4 / 40) < 0.2) - 10) < 0.6, String(tall));
  assert.equal(pace(one), 0);
  assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, 2);
  sound((await draw('await map.chart([{ lon: 0, lat: 0, a: -3, b: null, c: 5 }], { line: ["a", "b", "c"] })')).frame(0));
  await assert.rejects(draw("await map.chart([{ lon: 0, lat: 0, n: 1 }])"), /Say what to draw/);
  await assert.rejects(draw("await map.chart([{ lon: 0, lat: 0 }], { bars: 'a', line: 'a' })"), /not both/);
});

test("rings give a part the same color everywhere and name the biggest", async () => {
  const sets = { r1: [{ title: "France", lon: 0, lat: 0, power: { nuclear: 68, gas: 14, wind: 18 } }, { title: "Spain", lon: -8, lat: -5, power: { gas: 30, wind: 40, solar: 30, coal: 0 } }, { title: "Empty", lon: 9, lat: 9, power: {} }] };
  const one = await draw('const { legend, left_out } = await map.rings("r1", { parts: "power", names: { nuclear: "Nuclear" } }); return [legend.map((one) => one.meaning), left_out]', sets), calls = play(one, 1.2);
  assert.deepEqual(one.value, [["Nuclear", "Wind", "Gas", "Solar"], 1]);
  assert.ok(words(calls).includes("68%") && words(calls).includes("Nuclear") && words(calls).includes("40%"));
  assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, 2);
  const listed = await draw('return (await map.rings([{ lon: 0, lat: 0, a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7 }], { parts: ["a", "b", "c", "d", "e", "f", "g"] })).legend.map((one) => one.meaning)');
  assert.deepEqual(listed.value, ["G", "F", "E", "D", "C", "other"]);
  await assert.rejects(draw("await map.rings([{ lon: 0, lat: 0, a: 1 }])"), /parts says what each ring/);
  await assert.rejects(draw("await map.rings([{ lon: 0, lat: 0, a: 0 }], { parts: ['a'] })"), /parts above zero/);
});

const numbers = (calls) => words(calls).filter((text) => /^[\d,.]+k?$/.test(text)).map((text) => (text.endsWith("k") ? parseFloat(text) * 1000 : Number(text.replaceAll(",", ""))));
test("clusters open as the map comes closer, and no number covers another", async () => {
  const rows = many(600, (at) => ({ lon: 178 + (at % 25) * 0.17, lat: 10 + Math.floor(at / 25) * 0.17 })).map((row) => ({ ...row, lon: row.lon > 180 ? row.lon - 360 : row.lon }));
  const one = await draw('await map.clusters("r1")', { r1: rows }, viewOver(180, 12, 2e7)), far = play(one, 1);
  assert.deepEqual(numbers(far), [600]); // one group, although the date line runs through it
  assert.equal(pace(one), 0);
  const nearer = play(one, 1, 1.1, viewOver(180, 12, 1.5e6)), counts = numbers(nearer);
  assert.ok(counts.length > 2 && counts.reduce((a, b) => a + b, 0) <= 600, String(counts));
  const spots = nearer.filter(([name]) => name === "fillText").map(([, , x, y]) => [x, y]);
  spots.forEach((a, i) => spots.forEach((b, j) => assert.ok(i === j || Math.hypot(a[0] - b[0], a[1] - b[1]) > 22, `${a} on ${b}`)));
  assert.equal(pace(one), 0); // it has settled, and then costs nothing
  assert.deepEqual(numbers(play(one, 1, 2.2, viewOver(180, 12, 40000))), []);
  assert.deepEqual(numbers(play(one, 1, 3.3, viewOver(180, 12, 2e7))), [600]);
  assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, 600);
});

test("close to the map a group is opened although its middle is far outside", async () => {
  const one = await draw('await map.clusters("r1")', { r1: many(900, (at) => ({ lon: (at % 30) / 3, lat: Math.floor(at / 30) / 3 })) }, viewOver(0.1, 0.1, 60000));
  assert.ok(paths(play(one, 1)).flatMap((path) => path.steps).some(([name, x, y]) => name === "arc" && x > 300 && x < 900 && y > 200 && y < 700));
});

test("things at one address are fanned out close up, and kinds keep their colors", async () => {
  const one = await draw('return (await map.clusters("r1", { color: "kind" })).legend.map((one) => one.meaning)', { r1: Array.from({ length: 9 }, (_, at) => ({ title: `Camera ${at}`, lon: 5, lat: 0, kind: at < 6 ? "road" : "sea" })) }, viewOver(5, 0, 300));
  assert.deepEqual(one.value, ["road", "sea"]);
  const dots = paths(play(one, 1)).flatMap((path) => path.steps).filter(([name]) => name === "arc"), places = new Set(dots.map(([, x, y]) => `${Math.round(x)},${Math.round(y)}`));
  assert.equal(places.size, 9);
  assert.deepEqual(numbers(play(await draw('await map.clusters("r1")', { r1: [{ title: "Alone", lon: 0, lat: 89.99 }] }, viewOver(0, 89, 1e6)), 1)), []);
  await assert.rejects(draw("await map.clusters([{ lon: null }])"), /lon and lat/);
});

test("25,000 rows are grouped quickly and turn lightly", async () => {
  const from = performance.now(), one = await draw('await map.clusters("r1")', { r1: many(25000) }, viewOver(0, 0, 2e7)), took = performance.now() - from;
  assert.ok(took < 2000, `${took} ms`);
  play(one, 1); quick(one);
});

test("models are handed to the page with where they are and which way they head", async () => {
  const sets = { r1: [{ title: "AIC101", lon: 0, lat: 0, height: 11000, track: 250, icao_address: "abc" }, { title: "Ever Given", lon: 3, lat: 1, course: 511, mmsi: 1 }, { title: "Lost", lon: null, lat: 1, mmsi: 2 }] };
  const one = await draw('return (await map.model("r1", { size: "true" })).left_out', sets), [, args] = structuredClone(one.calls.find(([name]) => name === "add"));
  assert.equal(one.value, 1);
  assert.deepEqual(args, { kind: "models", models: [{ card: "r1:0", lon: 0, lat: 0, height: 11000, heading: 250, pitch: 0, size: "true", kind: "aircraft" }, { card: "r1:1", lon: 3, lat: 1, height: 0, heading: null, pitch: 0, size: "true", kind: "ship" }] });
  assert.deepEqual(words(play(one, 1)), ["AIC101", "Ever Given"]);
  assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, 2);
  // A satellite that a query placed itself keeps only its number as satellite_number: it is still a satellite.
  const placed = await draw('await map.model([{ title: "ISS (ZARYA)", lon: 2, lat: 48, height: 420000, satellite_number: 25544 }])');
  assert.equal(placed.calls.find(([name]) => name === "add")[1].models[0].kind, "satellite");
  await assert.rejects(draw('await map.model([{ title: "Thing", lon: 0, lat: 0 }])'), /no telling what "Thing" is/);
  await assert.rejects(draw('await map.model("r1", { kind: "car" })', sets), /kind is aircraft, helicopter, ship/);
});

test("the tour moves the camera only when it is pressed, and tells where it is", async () => {
  const flown = [], answer = (name, args) => { if (name === "fly") { flown.push(structuredClone(args)); if (flown.length === 2) throw new Error("Press something first."); } if (name === "border") throw new Error("No border."); return name === "place" ? { name: "Kyoto", lon: 135.8, lat: 35 } : 1; };
  const one = await draw('return (await map.tour([{ lon: 0, lat: 0, height_km: 500, title: "First", text: "One long sentence that needs more than a single line because it goes on and on and on." }, { place: "Kyoto", title: "Second" }, { rows: [{ lon: 179, lat: 0 }, { lon: -179, lat: 0 }], text: "Third" }])).steps', {}, viewOver(0, 0, 2e7), answer);
  assert.equal(one.value, 3);
  let calls = sound(one.frame(0));
  assert.ok(words(calls).includes("1 of 3") && words(calls).includes("Show") && words(calls).filter((text) => /sentence|and on/.test(text)).length >= 2);
  assert.equal(flown.length, 0);
  const next = () => grips(one).find(({ id }) => id.endsWith("next")).id;
  await press(one, next());
  assert.deepEqual([flown.length, flown[0].height, flown[0].pitch], [1, 500000, -90]);
  one.frame(0.1); await press(one, next()); // refused by the page: the words turn all the same
  assert.ok(words(sound(one.frame(0.2))).includes("2 of 3"));
  await press(one, next());
  assert.ok(Math.abs(Math.abs(flown[2].lon) - 180) < 0.01 && flown[2].height > 2e5, JSON.stringify(flown[2]));
  assert.ok(words(sound(one.frame(0.3))).includes("Third"));
  assert.ok(!grips(one).some(({ id }) => id.endsWith("next")));
  await assert.rejects(draw("await map.tour([])"), /list of 1 to 30 steps/);
  await assert.rejects(draw('await map.tour([{ title: "Nowhere" }])'), /Step 1 of the tour has no place/);
});

test("every block changes with update, goes with remove, and is there at once with less motion", async () => {
  const rows = [{ title: "One", lon: 0, lat: 0, n: 3, list: [1, 2, 3], mmsi: 5, icao_address: null }, { title: "Two", lon: 12, lat: 4, n: 5, list: [3, 2, 1], mmsi: 6 }];
  const blocks = { labels: "{}", chart: "{ bars: 'list' }", rings: "{ parts: ['n', 'mmsi'] }", clusters: "{}", model: "{}" };
  for (const [name, options] of Object.entries(blocks)) {
    const one = await draw(`const made = await map.${name}("r1", ${options}); map.on("click", () => made.update({ rows: [${JSON.stringify(rows[0])}] })); map.on("move", () => made.remove());`, { r1: rows }, viewOver(5, 0, 3e6, { calm: true })), at = async (what) => { one.send({ type: "pointer", what, at: {} }); await new Promise((resolve) => setTimeout(resolve, 10)); };
    const before = sound(one.frame(0)).length;
    one.frame(0.1);
    assert.ok(before > 10 && pace(one) === 0, name);
    await at("click");
    const after = sound(one.frame(0.2)).length;
    assert.ok(after > 5 && after < before, `${name}: ${before} then ${after}`);
    await at("move");
    assert.ok(!words(one.frame(0.3)).length && one.frame(0.3).length < 4, `${name} is still there`);
  }
});
