// The building blocks for links and time, run in the real sandbox script with the browser parts stood in for.
import test from "node:test";
import assert from "node:assert/strict";
import { fakeInk, start, viewOver } from "./sandbox.mjs";

const HOUR = 3600000, DAY = Date.UTC(2026, 7, 1), square = (lon, lat, half) => ({ type: "Polygon", coordinates: [[[lon - half, lat - half], [lon + half, lat - half], [lon + half, lat + half], [lon - half, lat + half], [lon - half, lat - half]]] });
const answer = (sets) => (name, args) => (name === "rows" ? structuredClone(sets[args.result]).map((row, at) => ({ ...row, card: `${args.result}:${at}` })) : name === "place" ? ({ Tokyo: { lon: 139.7, lat: 35.7 }, Lima: { lon: -77, lat: -12 } })[args.name] ?? Promise.reject(new Error("No such place.")) : 1);
const draw = (code, sets = {}, view = viewOver(0, 0, 3e6)) => start(code, { answer: answer(sets), view });
const paths = (calls) => calls.flatMap(([, ...args]) => args).filter((one) => one?.steps);
/** Nothing on the canvas may be a number that is none, whether drawn at once or in a path. */
const sound = (calls) => { for (const [name, ...args] of [...calls, ...paths(calls).flatMap((one) => one.steps)]) for (const one of args) if (typeof one === "number") assert.ok(Number.isFinite(one), `${name} got ${args}`); return calls; };
const words = (calls) => calls.filter(([name]) => name === "fillText").map(([, text]) => text);
const play = (one, seconds, from = 0, view = undefined) => { let calls; for (let time = from; time <= from + seconds + 1e-6; time += 0.1) calls = one.frame(time, view); return sound(calls); };
const pace = (one) => one.messages.findLast((message) => message.type === "framing")?.fps;
const boxes = (one) => structuredClone(one.messages.findLast((message) => message.grips).grips);
const grips = (one) => boxes(one).filter((grip) => !grip.covers); // what can be held; a cover only keeps place names off

const hold = async (one, id, at) => { one.send({ type: "held", id, at }); await new Promise((resolve) => setTimeout(resolve)); };
const many = (count, more = () => ({})) => Array.from({ length: count }, (_, at) => ({ title: `Row ${at}`, lon: ((at * 137.508) % 360) - 180, lat: Math.asin(((at * 0.61803) % 1) * 2 - 1) * 57.29578, ...more(at) }));
const quick = (one, limit = 20) => { one.frame(3); const from = performance.now(); for (let at = 0; at < 10; at++) one.frame(3 + at / 30); const took = (performance.now() - from) / 10; assert.ok(took < limit, `a frame took ${took.toFixed(1)} ms`); };

test("reach counts what lies inside each ring, lights it up as the ring passes, and then stands still", async () => {
  const sets = { r1: [{ title: "Quake", lon: 0, lat: 0 }], r2: [{ lon: 0.5, lat: 0 }, { lon: 0, lat: 0.85 }, { lon: 1.2, lat: 0 }, { lon: 40, lat: 0 }, { lon: null, lat: 1 }] };
  const one = await draw('const { found, total } = await map.reach("r1", { km: 100, find: "r2", count: "plants" }); return [found.map(({ count }) => count), total];', sets);
  assert.deepEqual(one.value, [[2], 2]);
  one.frame(0);
  assert.ok(pace(one) > 0);
  const calls = play(one, 3, 0.1);
  assert.ok(words(calls).includes("2 plants") && words(calls).includes("within 100 km"));
  assert.equal(pace(one), 0);
  assert.deepEqual(one.measure({ results: ["r1", "r2"] }).drawn, { r1: { rows: 1, drawn: 1 }, r2: { rows: 5, drawn: 3 } }); // the one just outside is seen too, quietly
});

test("reach works over the date line and a pole, and says what is wrong", async () => {
  const one = await draw("return (await map.reach([[179.9, 0], [0, 89.9]], { km: 200, find: [{ lon: -179.5, lat: 0 }, { lon: 180, lat: 89.5 }] })).found.map((one) => one.count)", {}, viewOver(180, 40, 1e7));
  assert.deepEqual(one.value, [1, 1]);
  play(one, 2);
  assert.ok((await draw('return (await map.reach("Tokyo", { km: 50 })).found.length')).value === 1);
  await assert.rejects(draw("await map.reach([0, 0], { km: -5 })"), /km must be a number from/);
  await assert.rejects(draw("await map.reach([{ title: 'nowhere' }])"), /at least one place/);
});

test("a few hundred rings around 25,000 rows stay light", async () => {
  const from = performance.now(), one = await draw('return (await map.reach("r1", { km: 300, find: "r2" })).total', { r1: many(300), r2: many(25000) }, viewOver(0, 0, 2e7));
  assert.ok(one.value > 5000 && performance.now() - from < 2500, `${one.value} in ${performance.now() - from}`);
  quick(one, 25);
});

test("links find their ends in fields, functions, names and lines, and can be touched", async () => {
  const sets = { r1: [{ title: "A", from_lon: 0, from_lat: 0, to_lon: 10, to_lat: 5, n: 4 }, { title: "B", from_lon: 0, from_lat: 0, to_lon: -10, to_lat: 5, n: 100 }, { title: "C", from_lon: 0, from_lat: 0, to_lon: null, to_lat: null, n: 1 }] };
  const one = await draw('const { most, left_out } = await map.links("r1", { value: "n" }); return [most.links, left_out]', sets);
  assert.deepEqual(one.value, [2, 1]);
  play(one, 2);
  assert.equal(pace(one), 0);
  assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, 2);
  const named = await draw('return (await map.links([{ to: "Tokyo", lon: 0, lat: 0 }, { to: "Atlantis", lon: 1, lat: 1 }, { to: "Lima", lon: 2, lat: 2 }], { to: "to" })).left_out');
  assert.equal(named.value, 1);
  const cable = await draw('return (await map.links("r1")).drawn', { r1: [{ title: "Cable", lon: 180, lat: 0, geometry: { type: "MultiLineString", coordinates: [[[179, 0], [180, 1]], [[-180, 1], [-178, 2]]] } }] }, viewOver(180, 0, 2e6));
  play(cable, 2);
  assert.equal(cable.measure({ results: ["r1"] }).drawn.r1.drawn, 1);
  await assert.rejects(draw("await map.links([{ lon: 0, lat: 0 }])"), /two places to connect/);
  await assert.rejects(draw('await map.links([{ lon: 0, lat: 0, a: "x" }], { to: [5, 5], value: "nothing" })'), /number in value/);
});

test("the strongest 5,000 of 25,000 links are drawn, lightly", async () => {
  const from = performance.now(), one = await draw('return (await map.links("r1", { to: (row) => [row.lon + 20, row.lat / 2], value: "n" })).left_out', { r1: many(25000, (at) => ({ n: at })) }, viewOver(0, 0, 2e7));
  assert.equal(one.value, 20000);
  assert.ok(performance.now() - from < 2500);
  quick(one, 30);
});

const quakes = many(40, (at) => ({ lon: at / 10, lat: 0, time: new Date(DAY + at * HOUR).toISOString(), magnitude: 4 + (at % 5) }));
test("the timeline brings each event at its moment, says the date, and stops when asked", async () => {
  const one = await draw('const { first, shown, left_out } = await map.timeline("r1", { seconds: 2, value: "magnitude", loop: false, keep: "stay" }); return [first, shown, left_out]', { r1: [...quakes, { lon: 0, lat: 0 }] });
  assert.deepEqual(one.value, ["2026-08-01T00:00:00.000Z", 40, 1]);
  const early = play(one, 1), shapes = (calls) => paths(calls).flatMap((path) => path.steps).filter(([name]) => name === "arc").length;
  assert.ok(words(early).some((text) => /^1 Aug \d\d:\d\d UTC$/.test(text)));
  const first = shapes(early), late = shapes(play(one, 7, 1.1)); // 2 seconds were asked for, 6 is the least
  assert.ok(first > 0 && late > first * 3, `${first} then ${late}`);
  assert.equal(pace(one), 0);
  const [button, line] = grips(one);
  await hold(one, line.id, { phase: "start", x: line.box[0] + 8 });
  assert.ok(shapes(one.frame(9)) <= 4);
  await hold(one, line.id, { phase: "end", x: (line.box[0] + line.box[2]) / 2 });
  assert.ok(words(one.frame(9.1)).includes("1 Aug 19:30 UTC"));
  assert.equal(pace(one), 0); // it had ended, so it waits for the button
  await hold(one, button.id, { phase: "press" });
  one.frame(9.2);
  assert.ok(pace(one) > 0);
  assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, 40);
});

test("the timeline loops, fades, stands still for someone who wants less motion, and lets go", async () => {
  const one = await draw('const line = await map.timeline("r1", { window_hours: 2 }); globalThis.line = line; map.on("click", async () => { await line.update({ keep: "stay" }); }); map.on("move", () => line.remove());', { r1: quakes });
  play(one, 40);
  assert.ok(pace(one) > 0);
  const still = await draw('await map.timeline("r1")', { r1: quakes }, viewOver(0, 0, 3e6, { calm: true })), calls = sound(still.frame(0));
  assert.equal(pace(still), 0);
  assert.equal(paths(calls).flatMap((path) => path.steps).filter(([name]) => name === "arc").length, 80); // an outline and a filling share one path
  assert.equal(grips(still).length, 1);
  one.send({ type: "pointer", what: "click", at: {} }); await new Promise((resolve) => setTimeout(resolve, 20));
  play(one, 1, 41);
  await assert.rejects(draw('await map.timeline([{ lon: 0, lat: 0 }], { field: "when" })'), /No row has a place and a time in "when"/);
  await assert.rejects(draw("await map.timeline([], {})"), /no rows/);
  await assert.rejects(draw('await map.timeline("r1", { keep: "all" })', { r1: quakes }), /keep is "fade" or "stay"/);
  assert.equal((await draw('return (await map.timeline([{ lon: 0, lat: 0, time: "2026-01-01" }])).shown')).value, 1); // one moment: no bar to play
});

test("25,000 events play lightly", async () => {
  const from = performance.now(), one = await draw('return (await map.timeline("r1", { keep: "stay", value: "n" })).shown', { r1: many(25000, (at) => ({ time: DAY + at * 60000, n: at % 9 })) }, viewOver(0, 0, 2e7));
  assert.equal(one.value, 25000);
  assert.ok(performance.now() - from < 2500);
  play(one, 14);
  quick(one, 25);
});

/** A canvas with real pixels: every spot of a picture that was drawn on it has the color it was made with. */
class Paper { constructor(width, height) { Object.assign(this, { width, height }); } getContext() { return this.ink ??= Object.assign(fakeInk(this), { drawImage: (image) => { this.color = image.color; }, getImageData: (x, y, width, height) => { const data = new Uint8ClampedArray(width * height * 4); for (let at = 0; at < data.length; at += 4) data.set(this.color ?? [0, 0, 0, 0], at); return { width, height, data }; } }); } }
test("swipe lays each picture exactly on its place, cut at the line, which can be dragged", async () => {
  const sheets = [], one = await start(`const side = (color) => { const image = map.canvas(16, 16); image.color = color; return { image, bbox: [-1, -1, 1, 1] }; }; await map.swipe(side([255, 0, 0, 255]), side([0, 0, 255, 255]), { names: ["1989", "2024"] });`, { view: viewOver(0, 0, 5e5), lent: { OffscreenCanvas: class extends Paper { getContext() { const ink = super.getContext(); ink.putImageData = (sheet) => { if (sheet.width > 20) sheets.push(sheet); }; return ink; } } } });
  let calls = one.frame(0);
  assert.deepEqual(words(calls), ["1989", "2024"]);
  assert.equal(sheets.length, 2);
  const [then, now] = sheets, at = (sheet, x, y) => [...sheet.data.slice((y * sheet.width + x) * 4, (y * sheet.width + x) * 4 + 4)], middle = Math.floor(then.height / 2);
  assert.deepEqual([at(then, 10, middle), at(now, now.width - 11, middle)], [[255, 0, 0, 255], [0, 0, 255, 255]]);
  one.frame(0.1); // the map rests, so it is drawn once more, finer
  assert.ok(sheets.at(-1).width > now.width * 1.8);
  const reach = 111.3 / 500 * one.canvas.height / 2 / Math.tan(Math.PI / 6); // a degree on the screen
  assert.ok(Math.abs(sheets.at(-1).width - reach) < 4, `${sheets.at(-1).width} for ${reach}`);
  const [line] = grips(one);
  await hold(one, line.id, { phase: "move", x: 600 - reach / 2 });
  calls = one.frame(0.2);
  assert.ok(Math.abs(grips(one)[0].box[0] + 16 - (600 - reach / 2)) < 2);
});

test("swipe takes grids on one scale, areas and drawing functions, and refuses the rest", async () => {
  const grid = (value) => `{ west: 179, south: -1, east: -179, north: 1, width: 2, height: 2, values: [0, ${value}, ${value}, null] }`;
  const one = await draw(`const { legend } = await map.swipe(${grid(10)}, ${grid(40)}); return legend.map((one) => one.meaning)`, {}, viewOver(180, 0, 1e6));
  assert.deepEqual(one.value, ["0", "20", "40"]);
  sound(one.frame(0)); sound(one.frame(0.1));
  assert.equal(pace(one), 0);
  const areas = await draw('await map.swipe("r1", ({ ctx }) => ctx.fillText("mine", 0, 0))', { r1: [{ title: "Lake", geometry: square(0, 0, 2) }] });
  assert.ok(words(sound(areas.frame(0))).includes("mine"));
  assert.equal(areas.measure({ results: ["r1"] }).drawn.r1.drawn, 1);
  await assert.rejects(draw("await map.swipe([{ lon: 1, lat: 1 }], () => {})"), /first side of swipe is none of these/);
  await assert.rejects(draw("await map.swipe(() => {}, () => {}, { names: ['one'] })"), /names holds two words/);
  await assert.rejects(draw("await map.swipe(() => {})"), /two sides/);
});

test("a front grows step by step in order and stays at its last", async () => {
  const sets = { r1: [3, 1, 2, 10].map((day) => ({ title: `Fire ${day}`, day, geometry: square(180, 0, day / 5) })) }, view = viewOver(180, 0, 1e6);
  const one = await draw('const { steps, legend } = await map.front("r1", { by: "day" }); return [steps, legend.length]', sets, view);
  assert.deepEqual(one.value, [["Day 1", "Day 2", "Day 3", "Day 10"], 4]);
  assert.ok(words(play(one, 0.5)).includes("Day 1"));
  assert.ok(words(play(one, 6, 0.6)).includes("Day 10"));
  assert.equal(pace(one), 0);
  assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, 4);
  const dated = await draw('return (await map.front("r1")).steps', { r1: [{ date: "2026-08-02", geometry: square(0, 0, 1) }, { date: "2026-08-01", geometry: square(0, 0, 0.5) }] });
  assert.deepEqual(dated.value, ["1 Aug 2026", "2 Aug 2026"]);
  assert.ok(words(play(dated, 4)).includes("2 Aug 2026"));
  await assert.rejects(draw('await map.front("r1", { by: "week" })', sets), /No area has "week"/);
  await assert.rejects(draw("await map.front([{ lon: 0, lat: 0 }])"), /an area as geometry/);
});

test("the cone keeps what happened apart from what may come", async () => {
  const track = Array.from({ length: 12 }, (_, at) => ({ title: `Spot ${at}`, lon: 170 + at * 2, lat: 10 + at, time: new Date(DAY + at * 12 * HOUR).toISOString(), forecast: at > 5 ? "yes" : "no" })), view = viewOver(-178, 15, 6e6);
  const one = await draw('const { spread, has_forecast, legend } = await map.cone("r1", { hours: 72 }); return [spread, has_forecast, legend.length]', { r1: track }, view);
  assert.deepEqual(one.value, ["the usual error of hurricane forecasts", true, 2]);
  assert.deepEqual(words(play(one, 2)), ["4 Aug", "5 Aug", "6 Aug"]); // it was at noon on the third, so a day later is the fourth
  assert.equal(pace(one), 0);
  assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, 12);
  const given = await draw('const { spread } = await map.cone([...await map.rows("r1"), ...await map.rows("r2")]); return spread', { r1: track, r2: [{ title: "Where its center could go", geometry: square(-170, 20, 5) }] }, view);
  assert.equal(given.value, "the cone in the data");
  play(given, 2);
  const lines = await draw('return (await map.cone("r1", { spread_km: 300 })).has_forecast', { r1: [{ title: "Rita", part: "Past track", geometry: { type: "LineString", coordinates: [[0, 0], [2, 2]] } }, { title: "Rita", part: "Forecast track", geometry: { type: "LineString", coordinates: [[2, 2], [5, 6]] } }] });
  assert.equal(lines.value, true);
  play(lines, 2);
  const over = await draw('return (await map.cone("r1")).has_forecast', { r1: track.slice(0, 5) }, view); // it is over: no future is made up
  assert.equal(over.value, false);
  play(over, 2);
  await assert.rejects(draw('await map.cone("r1", { spread_km: [[0, 1]] })', { r1: track }), /two pairs/);
});

test("bars of several blocks stand above one another", async () => {
  const one = await draw('await map.timeline("r1"); await map.timeline("r1")', { r1: quakes });
  one.frame(0);
  const [first, second] = grips(one).filter(({ id }) => id.endsWith("line")).map(({ box }) => box);
  assert.ok(second[3] < first[1], `${first} and ${second}`);
});

test("a timeline finds the time under any name a source gives it, and never takes a number for one", async () => {
  const rows = (name, value) => ({ r1: many(3, (at) => ({ [name]: value(at) })) }), day = (at) => `2026-12-2${at + 1}`;
  for (const [name, value] of [["peak_utc", (at) => `${day(at)}T10:00:00Z`], ["raised", (at) => `${day(at)}T10:00:00`], ["valid_from", day]]) {
    const one = await draw('await map.timeline("r1", {})', rows(name, value));
    play(one, 13);
    assert.equal(one.measure({ results: ["r1"] }).drawn.r1.drawn, 3, name);
  }
  await assert.rejects(draw('await map.timeline("r1", {})', rows("depth_km", (at) => at + 5)), /Name the field that holds the time/);
  await assert.rejects(draw('await map.timeline("r1", {})', rows("code", (at) => `A-${at}`)), /Name the field that holds the time/);
});

test("place names are told to keep off the timeline's bar", async () => {
  const one = await draw('await map.timeline("r1", {})', { r1: quakes });
  one.frame(1);
  const [cover, ...more] = boxes(one).filter((grip) => grip.covers), line = grips(one).at(-1);
  assert.equal(more.length, 0);
  assert.ok(cover.box[0] <= line.box[0] && cover.box[2] >= line.box[2] && cover.box[3] > cover.box[1]);
});

test("swipe leaves the map clear where a count is nothing", async () => {
  // What was painted at the four corners of the first side is read from the sheets the block makes.
  const seen = async (then) => {
    const sheets = [];
    class Sheet {
      constructor(width, height) { Object.assign(this, { width, height }); }
      getContext() { const ink = new Proxy({}, { get: (_, name) => (name === "createImageData" ? (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) : name === "putImageData" ? (sheet) => sheets.push(sheet) : name === "measureText" ? () => ({ width: 10 }) : name === "canvas" ? this : () => ({ addColorStop() {} })), set: () => true }); return ink; }
    }
    const grid = (values) => `{ west: -1, south: -1, east: 1, north: 1, width: 3, height: 3, values: ${JSON.stringify(values)} }`;
    await start(`await map.swipe(${grid(then)}, ${grid([0, 8, 8, 8, 8, 8, 8, 8, 8])})`, { view: viewOver(0, 0, 5e5), lent: { OffscreenCanvas: Sheet } });
    return sheets.slice(0, 2).map(({ width, height, data }) => data[(Math.floor(height / 2) * width + Math.floor(width / 2)) * 4 + 3]);
  };
  const [none, some] = await seen(Array(9).fill(0)), [below] = await seen([-3, -3, -3, -3, 0, -3, -3, -3, -3]);
  assert.equal(none, 0);
  assert.ok(some > 100 && below > 100, `${some}, ${below}`); // where values go below nothing, 0 is a reading like any other
});
