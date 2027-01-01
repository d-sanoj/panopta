// The blocks for what moves, run in the real draw sandbox with the browser's parts stood in for.
import test from "node:test";
import assert from "node:assert/strict";
import { start, viewOver } from "./sandbox.mjs";

/** Stands in for the page: results by id, and tracks, places and 3D things. */
const page = (results = {}, others = {}) => (name, args) => (name === "rows" ? structuredClone(results[args.result]) : name in others ? others[name](args) : name === "add" ? 1 : null);
const cards = (rows, id = "r1") => rows.map((row, at) => ({ ...row, card: `${id}:${at}` }));
const drawnOf = (one, id = "r1") => one.measure({ results: [id] }).drawn[id].drawn;
/** Every number that reached the canvas is a real one. */
const sound = (calls) => { for (const call of calls) for (const part of call) { if (typeof part === "number") assert.ok(Number.isFinite(part), `${call[0]} got ${part}`); if (part?.steps) for (const step of part.steps) for (const one of step) if (typeof one === "number") assert.ok(Number.isFinite(one), `${step[0]} got ${one}`); } return calls; };
const count = (calls, name) => calls.filter((call) => call[0] === name).length;
const steps = (calls) => calls.reduce((all, call) => all + (call[1]?.steps?.length ?? 0), 0);
const paceOf = (one) => one.messages.findLast((message) => message.type === "framing")?.fps;
const quick = (one, view, times = [5, 5.03, 5.06]) => { const took = times.map((time) => { const from = performance.now(); one.frame(time, view); return performance.now() - from; }); return Math.min(...took); };

const windGrid = (change = {}) => { const width = 37, height = 19, u = [], v = []; for (let row = 0; row < height; row++) for (let at = 0; at < width; at++) { u.push(10); v.push(0); } return { west: -180, south: -90, east: 180, north: 90, width, height, values: u.map(() => 36), u, v, ...change }; };

test("flow drifts with the wind, stands for its row and knows its fastest", async () => {
  const one = await start('const h = await map.flow("r1"); return [h.legend.length, h.fastest_m_s];', { answer: page({ r1: cards([{ title: "Temperature", grid: { ...windGrid(), u: undefined, v: undefined } }, { title: "Wind", grid: windGrid() }]) }), view: viewOver(0, 0, 8e6) });
  assert.deepEqual(one.value, [3, 10]);
  one.frame(0);
  assert.ok(steps(sound(one.frame(1.5))) > 2000);
  assert.equal(drawnOf(one), 1);
  assert.equal(paceOf(one), 30);
});

test("flow leaves unknown cells and the land beside the grid empty, over the date line too", async () => {
  const view = viewOver(180, 0, 3e6), unknown = windGrid(); unknown.u = unknown.u.map((one, at) => (at === 0 ? one : null));
  const none = await start(`await map.flow(${JSON.stringify(unknown)})`, { view: viewOver(20, 20, 2e6) });
  none.frame(0);
  assert.equal(steps(none.frame(1.4)), 0);
  const line = await start(`await map.flow(${JSON.stringify(windGrid({ west: 170, south: -10, east: -170, north: 10 }))})`, { view });
  line.frame(0);
  const xs = sound(line.frame(1.4)).flatMap((call) => call[1]?.steps?.map((step) => step[1]) ?? []);
  assert.ok(xs.length > 200 && xs.some((x) => x < 560) && xs.some((x) => x > 640));
});

test("flow keeps drawing through a move and a zoom, and stands still for someone who asked for less motion", async () => {
  const one = await start(`await map.flow(${JSON.stringify(windGrid())})`);
  one.frame(0, viewOver(0, 0, 2e7));
  for (const [time, view] of [[0.5, viewOver(60, 30, 5e6)], [0.6, viewOver(61, 30, 2e4)], [90, viewOver(179, 85, 1e6)], [90.5, viewOver(179, 85, 1e6)]]) assert.ok(steps(sound(one.frame(time, view))) > 200, `at ${time}`);
  const calm = viewOver(0, 0, 8e6, { calm: true }), still = await start(`await map.flow(${JSON.stringify(windGrid())})`, { view: calm });
  still.frame(0, calm);
  const first = JSON.stringify(still.frame(1, calm)), later = JSON.stringify(still.frame(9, calm));
  assert.equal(first, later);
  assert.ok(first.length > 1000);
});

test("flow says what is wrong", async () => {
  await assert.rejects(start('await map.flow({ west: 0, south: 0, east: 1, north: 1, width: 2, height: 2, values: [1, 1, 1, 1] })'), /needs a grid with u and v/);
  await assert.rejects(start(`await map.flow(${JSON.stringify(windGrid({ u: Array(703).fill(null) }))})`), /Every cell/);
  await assert.rejects(start(`await map.flow(${JSON.stringify(windGrid())}, { speed: "slow" })`), /"true".*"even"/);
  await assert.rejects(start(`await map.flow(${JSON.stringify(windGrid())}, { count: 1e6 })`), /count must be a number from 1 to 6,000/);
});

const LEGS = cards([
  { title: "DEL to HND", part: "direct", from_code: "DEL", from_lon: 77.1, from_lat: 28.6, to_code: "HND", to_lon: 139.8, to_lat: 35.5, flights: 9, geometry: { type: "LineString", coordinates: [[77.1, 28.6], [110, 37], [139.8, 35.5]] } },
  { title: "DEL to BKK", part: "first leg", from_code: "DEL", from_lon: 77.1, from_lat: 28.6, to_code: "BKK", to_lon: 100.7, to_lat: 13.7, flights: 3, geometry: { type: "LineString", coordinates: [[77.1, 28.6], [100.7, 13.7]] } },
  { title: "HND to LAX", part: "direct", from_lon: 139.8, from_lat: 35.5, to_lon: -118.4, to_lat: 33.9, flights: 5 }]);
const PLANES = cards([{ title: "AI306", icao_address: "800abc", lon: 100, lat: 34, height: 11000, track: 75, part: "direct" }, { title: "TG316", icao_address: "885abc", lon: 90, lat: 20, height: 10000, part: "first leg", to_lon: 100.7, to_lat: 13.7 }], "r2");

test("routes draw the ways, the ends and what moves on them, and everything can be touched", async () => {
  const one = await start('const h = await map.routes("r1", { live: "r2", value: "flights" }); return [h.shown, h.left_out, h.legend.map((l) => l.meaning), h.places[0].routes]', { answer: page({ r1: LEGS, r2: PLANES }), view: viewOver(110, 25, 1.2e7) });
  assert.deepEqual(one.value, [3, 0, ["Direct", "With a stop"], 2]);
  one.frame(0);
  const calls = sound(one.frame(2));
  assert.equal(count(calls, "drawImage"), 2);
  const told = one.measure({ results: ["r1", "r2"] }).drawn;
  assert.deepEqual([told.r1.drawn, told.r2.drawn], [3, 2]);
  assert.equal(paceOf(one), 0); // once it has appeared, it costs nothing
});

test("routes take names, are laid the way asked, and follow a moving aircraft", async () => {
  const spots = { Japan: { lon: 138, lat: 36 }, India: { lon: 79, lat: 22 } };
  const one = await start('const planes = await map.rows("r2", { live: true }); const h = await map.routes([{ from: "India", to: "Japan" }, { from: "India", to: "Nowhere" }], { live: planes, height: 50000 }); return h.left_out', { answer: page({ r2: PLANES }, { place: ({ name }) => { if (!spots[name]) throw new Error(`Nothing called ${name}.`); return spots[name]; } }), view: viewOver(110, 25, 1.2e7) });
  assert.equal(one.value, 1);
  one.frame(0);
  const at = () => one.frame(2).filter(([name]) => name === "setTransform").map((call) => call[5]).find((x) => x > 0), before = at();
  one.send({ type: "moved", result: "r2", spots: new Float64Array([115, 34, 11000, 95, 18, 10000]) });
  assert.ok(at() > before + 20);
  await assert.rejects(start('await map.routes([{ title: "x" }])'), /None of these rows has two ends/);
  await assert.rejects(start('await map.routes([{ from: [0, 0], to: [1, 1] }], { live: true })'), /live takes the moving rows/);
  await assert.rejects(start("await map.routes([])"), /no rows to show/);
});

test("25,000 routes are built and turned quickly", async () => {
  const rows = cards(Array.from({ length: 25000 }, (_, at) => ({ from_lon: (at * 7) % 360 - 180, from_lat: (at * 3) % 120 - 60, to_lon: (at * 13) % 360 - 180, to_lat: (at * 11) % 120 - 60, flights: at % 50 }))), from = performance.now();
  const one = await start('const h = await map.routes("r1", { value: "flights" }); return [h.shown, h.left_out]', { answer: page({ r1: rows }) });
  const built = performance.now() - from;
  assert.ok(built < 3000, `${built} ms`);
  assert.ok(one.value[0] > 19000 && one.value[0] + one.value[1] <= 25000, String(one.value));
  one.frame(0); one.frame(2);
  const took = Math.min(...[1, 2, 3].map((turn) => quick(one, viewOver(turn, 0), [3 + turn])));
  assert.ok(took < 40, `${took} ms`);
});

test("trails read a few tracks, grow for the others and end where the time ends", async () => {
  let together = 0, most = 0;
  const ships = cards([{ title: "A", mmsi: 1, lon: 10, lat: 0, ground_speed_kt: 10 }, { title: "B", mmsi: 2, lon: 12, lat: 1, ground_speed_kt: 10 }, { title: "C", lon: 11, lat: -1 }, { title: "nowhere" }]);
  const track = async ({ lon, lat, mmsi }) => { most = Math.max(most, ++together); await new Promise((done) => setTimeout(done, 2)); together--; if (mmsi === 2) throw new Error("no track"); return { been: Array.from({ length: 50 }, (_, at) => [lon - 5 + at / 10, lat, 0]), ahead: [] }; };
  const one = await start('const h = await map.trails("r1", { hours: 6 }); return [h.with_track, h.growing_from_now]', { answer: page({ r1: ships }, { track }), view: viewOver(11, 0, 3e6) });
  assert.deepEqual(one.value, [1, 2]);
  assert.ok(most <= 4);
  one.frame(0); one.frame(3);
  const long = () => sound(one.frame(4)).filter(([name]) => name === "stroke").flatMap((call) => call[1]?.steps ?? []).filter(([name]) => name === "lineTo").map((step) => step[1]);
  // Six hours at 10 knots are 111 km, about one degree of the five that were recorded.
  const view = viewOver(11, 0, 3e6), perDegree = view.focal / 3e6 * 111320, back = 600 - perDegree - Math.min(...long());
  assert.ok(back > perDegree * 0.8 && back < perDegree * 1.2, `${back / perDegree} degrees`);
  assert.equal(drawnOf(one), 3);
  one.send({ type: "moved", result: "r1", spots: new Float64Array([10.5, 0, 0, 12, 1, 0, 11, -3, 0, NaN, NaN, NaN]) });
  assert.ok(steps(one.frame(5)) > 0);
  assert.equal(paceOf(one), 0);
});

test("without a known track, a short line points back along the heading, and the handle says so", async () => {
  const rows = cards([{ title: "East", icao_address: "abc123", lon: 1, lat: 0, height: 0, track: 90, ground_speed_kt: 480 }, { title: "Still", mmsi: 5, lon: -3, lat: 0 }]), view = viewOver(0, 0, 2e6), one = await start('return await map.trails("r1")', { answer: page({ r1: rows }, { track: () => ({ been: [], ahead: [] }) }), view });
  assert.match(one.value.note, /flown track is not known for any of these.*heading and speed now, not where it has been/);
  one.frame(0);
  const lines = sound(one.frame(1)).filter(([name]) => name === "stroke").flatMap((call) => call[1]?.steps ?? []), head = 600 + view.focal / 2e6 * 111320, back = head - Math.min(...lines.filter(([name, x]) => name === "lineTo" && x > 550).map((step) => step[1]));
  assert.ok(back > 25 && back < 50, `${back} px behind it`); // west of it, as it flies east
  assert.ok(lines.filter(([name]) => name === "lineTo").every(([, x]) => x > 550), "nothing behind the one without a heading");
  one.send({ type: "moved", result: "r1", spots: new Float64Array([4, 0, 0, -3, 0, 0]) });
  assert.ok(steps(one.frame(2)) > 0);
  const some = await start('const h = await map.trails("r1"); return h.note', { answer: page({ r1: rows }, { track: ({ mmsi }) => ({ been: mmsi ? [[-5, 0, 0], [-3, 0, 0]] : [], ahead: [] }) }), view });
  assert.match(some.value, /not known for 1 of these 2/);
});

test("trails stay quick with 25,000 things and refuse none at all", async () => {
  const rows = cards(Array.from({ length: 25000 }, (_, at) => ({ lon: (at * 7.3) % 360 - 180, lat: (at * 1.7) % 160 - 80 }))), one = await start('await map.trails("r1", { most: 0 })', { answer: page({ r1: rows }) });
  one.frame(0); assert.ok(quick(one) < 40);
  await assert.rejects(start('await map.trails([{ title: "x" }])'), /None of these rows has a place/);
  await assert.rejects(start('await map.trails([{ lon: 0, lat: 0 }], { hours: "six" })'), /hours must be a number/);
});

const TRADE = cards([{ from: [112, 30], to: [0, 51], tonnes: 50 }, { from: [0, 51], to: [112, 30], tonnes: 10 }, { from: [112, 30], to: [-120, 35], tonnes: 25 }, { from: [112, 30], to: [36, -1], tonnes: 0 }, { from: null, to: [1, 1], tonnes: 5 }]);
test("ribbons are as wide as their amount, the biggest at the back, and flow", async () => {
  const one = await start('const h = await map.ribbons("r1", { width: "tonnes" }); return [h.total, h.most.map((m) => m.amount), h.left_out]', { answer: page({ r1: TRADE }), view: viewOver(60, 40, 1.4e7) });
  assert.deepEqual(one.value, [85, [50, 25, 10], 2]);
  one.frame(0);
  const calls = sound(one.frame(2)), fills = calls.filter(([name, shape]) => name === "fill" && shape?.steps);
  assert.equal(fills.length, 3);
  const wide = (shape) => { const [, x, y] = shape.steps[0], last = shape.steps.at(-2); return Math.hypot(x - last[1], y - last[2]); };
  assert.ok(Math.abs(wide(fills[0][1]) - 22) < 0.5 && Math.abs(wide(fills[0][1]) / wide(fills[2][1]) - 5) < 0.3);
  assert.equal(paceOf(one), 30);
  assert.equal(drawnOf(one), 3);
  const still = await start('await map.ribbons("r1", { width: "tonnes", animate: false })', { answer: page({ r1: TRADE }) });
  still.frame(0); still.frame(2);
  assert.equal(paceOf(still), 0);
  await assert.rejects(start('await map.ribbons("r1", { width: "tons" })', { answer: page({ r1: TRADE }) }), /No row has an amount above 0/);
});

test("quake waves arrive when they really do, deeper ones later overhead", async () => {
  const towns = [{ title: "Near", lon: 1, lat: 0 }, { title: "Far", lon: 30, lat: 0 }, { title: "Beyond", lon: 90, lat: 0 }];
  const one = await start(`const at = async (depth_km, lon = 0) => { const h = await map.wave({ lon, lat: 0, depth_km }, { radius_km: 5000, towns: ${JSON.stringify(towns)} }); return [h.arrivals, h.left_out, h.lasts_s]; }; return [await at(0), await at(600)]`);
  const [[shallow, left, lasts], [deep]] = one.value;
  assert.equal(left, 1);
  assert.deepEqual(shallow.map((town) => town.name), ["Near", "Far"]);
  assert.ok(Math.abs(shallow[0].p_after_s - 19) <= 1 && Math.abs(shallow[0].s_after_s - 33) <= 1); // 111 km through the crust
  assert.ok(Math.abs(shallow[1].p_after_s - 370) <= 4 && Math.abs(shallow[1].s_after_s - 670) <= 6); // as the published tables say for 30 degrees
  assert.ok(deep[0].p_after_s > 65 && deep[1].p_after_s < shallow[1].p_after_s);
  assert.ok(lasts > 800);
});

test("the wave plays once, lights the towns, tells its clock and can be played again", async () => {
  const quake = cards([{ title: "M 7", lon: 143, lat: 38, depth_km: 20, magnitude: 7 }]), one = await start('const h = await map.wave("r1", { towns: ["Sendai", "Atlantis"], seconds: 5 }); return h.arrivals', { answer: page({ r1: quake }, { place: ({ name }) => { if (name !== "Sendai") throw new Error("no"); return { lon: 140.9, lat: 38.3 }; } }), view: viewOver(141, 38, 2e6) });
  assert.equal(one.value.length, 1);
  one.frame(0);
  const texts = sound(one.frame(2.5)).filter(([name]) => name === "fillText").map(([, text]) => text);
  assert.ok(texts.some((text) => /( s| min .*) after$/.test(text)) && texts.includes("Sendai"), String(texts));
  assert.equal(paceOf(one), 40);
  one.frame(6);
  assert.equal(paceOf(one), 0);
  one.send({ type: "held", id: "wave clock 1", at: { phase: "press", x: 0, y: 0 } });
  assert.equal(paceOf(one), 40);
  assert.equal(drawnOf(one), 1);
  await assert.rejects(start('await map.wave({ lon: 0, lat: 0 }, { speeds: ["X"] })'), /speeds names the waves/);
  await assert.rejects(start('await map.wave({ title: "x" })'), /needs a quake with lon and lat/);
});

const TRACK = (side = 1) => cards(Array.from({ length: 6 }, (_, at) => ({ lon: 178 + at, lat: side * (12 + at), time: new Date(Date.now() + (at - 3) * 216e5).toISOString(), max_wind_km_h: 60 + at * 40, forecast: at > 3 ? "yes" : "no" })));
test("a storm goes over the date line, turns the right way and shows its forecast apart", async () => {
  const turnOf = async (side) => {
    const view = viewOver(180, side * 14, 3e6), one = await start('const h = await map.storm("r1"); return [h.strongest_kt, h.known_places, h.forecast_places]', { answer: page({ r1: TRACK(side) }), view });
    assert.deepEqual(one.value, [Math.round(260 / 1.852), 4, 2]);
    one.frame(0, view);
    one.frame(20, view);
    // The outer end of the first arm, seen from above, a moment apart.
    const armAt = (time) => { const calls = sound(one.frame(time, view)), arms = calls.filter(([name, shape]) => name === "fill" && shape?.steps.length > 200)[0][1].steps, points = arms.slice(0, 23), middle = points[0], end = points.at(-1); return Math.atan2(end[2] - middle[2], end[1] - middle[1]); };
    const a = armAt(20.1), b = armAt(20.2);
    assert.ok(one.ink.calls.some(([name, dash]) => name === "setLineDash" && dash.length));
    assert.equal(drawnOf(one), 6);
    return Math.sin(b - a);
  };
  assert.ok(await turnOf(1) < 0, "against the clock in the north"); // y grows downward on a screen
  assert.ok(await turnOf(-1) > 0, "with the clock in the south");
});

test("a storm that is over comes to rest, one place is enough, and a wrong field is told", async () => {
  const old = TRACK().map((row, at) => ({ ...row, time: `2020-05-0${at + 1}T00:00:00Z`, forecast: "no" })), one = await start('await map.storm("r1", { seconds: 3 })', { answer: page({ r1: old }), view: viewOver(180, 14, 3e6) });
  one.frame(0); one.frame(5);
  assert.equal(paceOf(one), 0);
  const single = await start("const h = await map.storm({ lon: 0, lat: 89.9, stage: 'Super typhoon' }); return h.strongest_kt", { view: viewOver(0, 89, 2e6) });
  sound(single.frame(1));
  assert.equal(single.value, 135);
  await assert.rejects(start('await map.storm({ lon: 0, lat: 0 }, { wind: "speed" })'), /No row of the track has a field "speed"/);
});

test("every block can be changed and taken away, and draws the finished picture at once in calm", async () => {
  const calm = viewOver(110, 25, 1.2e7, { calm: true }), answer = page({ r1: LEGS, r3: TRACK() }, { track: () => ({ been: [], ahead: [] }) });
  for (const make of [`map.flow(${JSON.stringify(windGrid())})`, 'map.routes("r1")', 'map.trails([{ lon: 110, lat: 25 }])', 'map.ribbons("r1", { value: "flights" })', "map.wave({ lon: 110, lat: 25, magnitude: 6 })", 'map.storm("r3")']) {
    const one = await start(`globalThis.keep = await ${make}; return Object.keys(keep).length`, { answer, view: calm });
    one.frame(0, calm);
    assert.ok(one.frame(0.01, calm).length > 5, make);
    const gone = await start(`const h = await ${make}; await h.update({}); await h.remove();`, { answer, view: calm });
    assert.equal(gone.frame(1, calm).filter(([name]) => name === "stroke" || name === "fill").length, 0, make);
  }
});
