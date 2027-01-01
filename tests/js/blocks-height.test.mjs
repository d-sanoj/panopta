// The blocks for what lies above and below the ground, run in the real draw sandbox with the browser's parts stood in for.
import test from "node:test";
import assert from "node:assert/strict";
import { start, viewOver } from "./sandbox.mjs";

const page = (results = {}, others = {}) => (name, args) => (name === "rows" ? structuredClone(results[args.result]) : name in others ? others[name](args) : name === "add" ? 1 : null);
const cards = (rows, id = "r1") => rows.map((row, at) => ({ ...row, card: `${id}:${at}` }));
const drawnOf = (one, id = "r1") => one.measure({ results: [id] }).drawn[id].drawn;
const sound = (calls) => { for (const call of calls) for (const part of call) { if (typeof part === "number") assert.ok(Number.isFinite(part), `${call[0]} got ${part}`); if (part?.steps) for (const step of part.steps) for (const one of step) if (typeof one === "number") assert.ok(Number.isFinite(one), `${step[0]} got ${one}`); } return calls; };
const texts = (calls) => calls.filter(([name]) => name === "fillText").map(([, text]) => text);
const paceOf = (one) => one.messages.findLast((message) => message.type === "framing")?.fps;
const added = (one, kind) => one.calls.filter(([name, args]) => name === "add" && args.kind === kind).map(([, args]) => args);
const quick = (one, view) => Math.min(...[5, 5.1, 5.2].map((time) => { const from = performance.now(); one.frame(time, view); return performance.now() - from; }));
/** What the page asks of a mesh. */
function checked({ positions, triangles, colors, uv }) {
  const corners = positions.length / 3;
  assert.ok(corners <= 400000 && positions.every(Number.isFinite) && triangles.every((one) => one < corners) && colors.length === corners * 4 && (!uv || uv.length === corners * 2));
  for (let at = 0; at < positions.length; at += 3) assert.ok(Math.abs(positions[at]) <= 540 && Math.abs(positions[at + 1]) <= 90);
  return corners;
}

const SATS = cards(Array.from({ length: 1000 }, (_, at) => ({ norad_id: at, title: `S${at}`, lon: (at * 37) % 360 - 180, lat: (at * 17) % 120 - 60, height: 1000 * (at % 10 < 7 ? 400 + at % 700 : at % 10 < 9 ? 19500 + (at * 7) % 3500 : 35786) })));
test("shells find the natural groups of heights themselves and draw every satellite", async () => {
  const one = await start('const h = await map.shells("r1"); return [h.layers, h.legend.length]', { answer: page({ r1: SATS }), view: viewOver(0, 20, 1e8) }), [layers, legend] = one.value;
  assert.deepEqual(layers.map(({ name, count }) => [name, count]), [["Near", 700], ["Middle", 200], ["Far", 100]]);
  assert.ok(layers[0].height_km < 1100 && layers[2].height_km === 35786 && legend === 3);
  one.frame(0);
  assert.ok(["Near", "Middle", "Far"].every((name) => texts(sound(one.frame(1))).includes(name)));
  assert.equal(drawnOf(one), 1000);
  assert.equal(paceOf(one), 0);
});

test("shells at given heights have the size they really have, and none from within", async () => {
  const altitude = 1e8, view = viewOver(0, 0, altitude), one = await start("await map.shells([550, 35786], { names: ['Low'] })", { view });
  one.frame(0);
  const rims = one.frame(1).filter(([name, shape]) => name === "fill" && shape?.steps.length > 100).map(([, shape]) => Math.max(...shape.steps.filter(([name]) => name !== "closePath").map((step) => step[1])) - 600);
  const wanted = (km) => { const r = 6378137 + km * 1000, far = 6378137 + altitude; return view.focal * r / Math.sqrt(far * far - r * r); };
  assert.ok(Math.abs(rims[0] - wanted(35786)) < 2 && Math.abs(rims[1] - wanted(550)) < 1, String(rims));
  assert.deepEqual(texts(one.frame(1)), ["Low", "550 km", "35,786 km"]);
  assert.equal(one.frame(1.1, viewOver(0, 0, 3e5)).filter(([name, shape]) => name === "fill" && shape?.steps).length, 0);
  await assert.rejects(start("await map.shells([-5])"), /Heights are in km/);
  await assert.rejects(start("await map.shells([{ lon: 0, lat: 0 }])"), /None of these rows has a height/);
});

test("aircraft are one layer, and 25,000 satellites stay quick", async () => {
  const plane = await start("const h = await map.shells(Array.from({ length: 200 }, (_, at) => ({ lon: at, lat: 0, height: 9000 + at * 15 }))); return h.layers.length");
  assert.equal(plane.value, 1);
  const many = cards(Array.from({ length: 25 }, () => SATS).flat()), one = await start('await map.shells("r1")', { answer: page({ r1: many }) });
  one.frame(0);
  assert.ok(quick(one, viewOver(3, 3, 1e8)) < 40);
});

/** One loop of a satellite, over an Earth that turns beneath it. */
const loop = (tilt, height, minutes) => Array.from({ length: 241 }, (_, at) => { const a = at / 240 * 2 * Math.PI, t = tilt * Math.PI / 180; return [((Math.atan2(Math.sin(a) * Math.cos(t), Math.cos(a)) * 180 / Math.PI - at / 240 * minutes / 4 + 540) % 360) - 180, Math.asin(Math.sin(a) * Math.sin(t)) * 180 / Math.PI, height * 1000]; });
test("an orbit is a line around the Earth, with the satellite on it", async () => {
  const rows = cards([{ norad_id: 25544, title: "ISS", lon: 0, lat: 0, height: 420000 }, { norad_id: 2, title: "Lost" }, { title: "No satellite" }]);
  const one = await start('const h = await map.orbit("r1", { loops: 2 }); return [h.satellites, h.left_out]', { answer: page({ r1: rows }, { track: ({ norad_id }) => ({ been: [], ahead: norad_id === 25544 ? loop(51.6, 420, 92.8) : [] }) }), view: viewOver(0, 0, 1.5e7) });
  assert.deepEqual(one.value, [[{ name: "ISS", loop_minutes: 93, lowest_km: 420, highest_km: 420 }], 2]);
  one.frame(0);
  const calls = sound(one.frame(2));
  assert.equal(calls.filter(([name]) => name === "drawImage").length, 1);
  // No piece jumps across the picture where one loop goes over into the next.
  const line = calls.filter(([name, shape]) => name === "stroke" && shape?.steps.length > 100)[1][1].steps;
  let last = null, longest = 0;
  for (const [name, x, y] of line) { if (name === "lineTo" && last) longest = Math.max(longest, Math.hypot(x - last[0], y - last[1])); last = [x, y]; }
  assert.ok(longest > 0 && longest < 25, `${longest} px`);
  assert.equal(drawnOf(one), 1);
  await assert.rejects(start("await map.orbit([{ lon: 0, lat: 0 }])"), /rows with a norad_id/);
  await assert.rejects(start("await map.orbit([{ norad_id: 5 }])", { answer: page({}, { track: () => { throw new Error("It has decayed."); } }) }), /could not be read. It has decayed/);
});

test("beams stand on the strongest, the tallest being the most, and then cost nothing", async () => {
  const rows = cards([{ title: "A", lon: 0, lat: 0, people: 5 }, { title: "B", lon: 10, lat: 10, people: 50 }, { title: "C", lon: -5, lat: 5, people: null }, { title: "D", lon: 179, lat: 5, people: 20 }]), one = await start('const h = await map.beams("r1", { height: "people", most: 3, height_km: 900 }); return [h.most.map((m) => m.title), h.left_out, h.height_km]', { answer: page({ r1: rows }) });
  assert.deepEqual(one.value, [["B", "D", "A"], 1, 900]);
  one.frame(0); sound(one.frame(2));
  assert.equal(paceOf(one), 0);
  assert.equal(drawnOf(one), 3);
  await assert.rejects(start('await map.beams([{ lon: 0, lat: 0 }], { height: "people" })'), /No row has a number above 0 in "people"/);
  const many = await start("await map.beams(Array.from({ length: 25000 }, (_, at) => ({ lon: at % 360 - 180, lat: at % 160 - 80, n: at })), { value: 'n', most: 500 })");
  many.frame(0);
  assert.ok(quick(many) < 20);
});

const QUAKES = (many = 200) => cards(Array.from({ length: many }, (_, at) => ({ title: `q${at}`, lon: ((181 - (at % 40) / 10 + 540) % 360) - 180, lat: -20 + (at * 7 % 50) / 10, depth_km: 10 + (at % 40) * 15 })));
test("depths hang under a line laid the way they change, with true numbers", async () => {
  const view = viewOver(179, -18, 3e6), one = await start('const h = await map.below("r1"); return [h.deepest_km, h.left_out, h.about]', { answer: page({ r1: [...QUAKES(), { card: "r1:200", lon: 0, lat: 0 }] }), view });
  assert.deepEqual(one.value.slice(0, 2), [595, 1]);
  assert.match(one.value[2], /laid the way depth changes most/);
  one.frame(0, view);
  const calls = sound(one.frame(2, view)), said = texts(calls);
  assert.ok(["200 km", "400 km", "600 km", "Ground", "Below the ground"].every((text) => said.includes(text)), String(said));
  const at = (text) => calls.find(([name, one]) => name === "fillText" && one === text)[3];
  assert.ok(Math.abs((at("400 km") - at("Ground")) / (at("200 km") - at("Ground")) - 2) < 0.01);
  assert.equal(drawnOf(one), 200);
  assert.equal(paceOf(one), 0);
});

test("the wall under the line fades out seen from above, and the picture leaves the map room", async () => {
  const wallAt = async (pitch, size) => {
    const view = { ...viewOver(179, -18, 3e6, size), pitch }, one = await start('await map.below("r1")', { answer: page({ r1: QUAKES() }), view });
    one.frame(0, view);
    const calls = sound(one.frame(2, view)), [left, top, right, low] = one.messages.findLast((message) => message.grips?.length).grips[0].box, box = calls.find(([name, , , wide]) => name === "roundRect" && wide > 100);
    assert.ok(right > left && low > top && box[3] <= view.width * 0.3 + 0.01 && box[4] <= view.height * 0.26 + 0.01, `${box[3]} x ${box[4]}`);
    assert.ok(texts(calls).includes("Ground"));
    return calls.filter(([name, shape]) => name === "fill" && shape?.steps.length === 5 && shape.steps[4][0] === "closePath").length;
  };
  assert.deepEqual([await wallAt(-90), await wallAt(-56), await wallAt(-40), await wallAt(-90, { width: 700, height: 420 })], [0, 0, 1, 0]);
});

test("the picture of the depths can be moved, is quick with 25,000 and survives odd rows", async () => {
  const view = viewOver(179, -18, 3e6), one = await start('await map.below("r1")', { answer: page({ r1: QUAKES(25000) }), view }), box = () => one.messages.findLast((message) => message.grips).grips[0].box;
  one.frame(0, view); one.frame(2, view);
  const [left, top] = box();
  one.send({ type: "held", id: "below the ground 1", at: { phase: "start", x: left + 5, y: top + 5 } });
  one.send({ type: "held", id: "below the ground 1", at: { phase: "move", x: left - 45, y: top - 25 } });
  one.frame(2.1, view);
  assert.deepEqual(Array.from(box().slice(0, 2), Math.round), [left - 50, top - 30].map(Math.round));
  assert.ok(quick(one, view) < 40);
  for (const rows of ["[{ lon: 5, lat: 5, depth_km: 0 }]", "[{ lon: 5, lat: 5, depth_km: 9 }, { lon: 5, lat: 5, depth_km: 3 }]", "[{ lon: 0, lat: 90, depth_km: 9 }, { lon: 180, lat: -90, depth_km: 3 }]"]) { const odd = await start(`await map.below(${rows})`, { view: viewOver(5, 5, 1e6) }); odd.frame(0); sound(odd.frame(2)); }
  const wells = await start('const h = await map.below([{ lon: 5, lat: 5, depth_m: 120 }, { lon: 5.1, lat: 5, depth_m: 40 }], { depth: "depth_m" }); return h.legend.at(-1).meaning');
  assert.equal(wells.value, "120 m deep");
  await assert.rejects(start("await map.below([{ lon: 0, lat: 0, deep: 5 }])"), /No row has a field "depth_km".*deep/);
});

const ASH = (west) => ({ type: "Polygon", coordinates: [[[west, 10], [west + 6, 10], [west + 6, 14], [west, 14], [west, 10]].map(([lon, lat]) => [((lon + 540) % 360) - 180, lat])] });
test("a cloud is soft sheets between its two heights, over the date line too", async () => {
  const one = await start('const h = await map.cloud("r1", { from_ft: 10000, to_ft: 40000 }); return [h.clouds, h.legend[0].meaning]', { answer: page({ r1: cards([{ title: "Ash", geometry: ASH(177) }]) }) });
  assert.deepEqual(one.value, [1, "10,000 ft to 40,000 ft"]);
  const [mesh] = added(one, "mesh"), lons = mesh.positions.filter((_, at) => at % 3 === 0), heights = mesh.positions.filter((_, at) => at % 3 === 2);
  checked(mesh);
  assert.ok(Math.max(...lons) - Math.min(...lons) < 9 && heights.every((up) => up > 1000 && up < 14500));
  sound(one.frame(1));
  assert.equal(paceOf(one), 0);
  assert.equal(drawnOf(one), 1);
});

test("a cloud takes places and grids, drifts with a wind, and is quick", async () => {
  const from = performance.now(), one = await start("const spots = Array.from({ length: 25000 }, (_, at) => ({ lon: at % 100 / 20, lat: at % 77 / 20 })); const h = await map.cloud(spots, { to_m: 5000, radius_km: 40, wind: { u: 12, v: 3 } }); return h.clouds", { view: viewOver(2, 2, 2e6) });
  assert.ok(performance.now() - from < 3000);
  assert.equal(paceOf(one), 20);
  const puffs = (time) => sound(one.frame(time)).filter(([name]) => name === "drawImage").map((call) => call[2]);
  const before = puffs(1), after = puffs(1.2);
  assert.ok(before.length > 10 && after[0] !== before[0]);
  const grid = await start("await map.cloud({ west: 0, south: 0, east: 4, north: 4, width: 3, height: 3, values: [0, 0, 0, 0, 9, 0, null, 0, 0] })");
  checked(added(grid, "mesh")[0]);
  await assert.rejects(start("await map.cloud({ lon: 0, lat: 0 }, { from_m: 5000, to_m: 100 })"), /between two heights/);
  await assert.rejects(start("await map.cloud({ title: 'x' })"), /needs areas, places or a grid/);
});

test("a dome is as wide and as high as said, stands on its circle, and satellites see their own circle", async () => {
  const rows = cards([{ title: "Radar", lon: 179.5, lat: 60 }, { title: "ISS", norad_id: 25544, lon: 170, lat: 50, height: 420000 }]), view = viewOver(175, 55, 6e6), one = await start('const h = await map.dome("r1", { radius_km: 240, height_km: 15 }); return h.reach', { answer: page({ r1: rows }), view });
  assert.deepEqual(one.value[0], { title: "Radar", radius_km: 240 });
  assert.ok(Math.abs(one.value[1].radius_km - 2250) < 60); // to the horizon from 420 km up
  const [mesh] = added(one, "mesh");
  checked(mesh);
  assert.ok(Math.abs(Math.max(...mesh.positions.filter((_, at) => at % 3 === 2)) - 15060) < 1);
  one.frame(0, view); sound(one.frame(1, view));
  assert.equal(drawnOf(one), 2);
  assert.equal(paceOf(one), 0);
  const seen = await start("const h = await map.dome([10, 50], { height_km: 420, elevation_deg: 10 }); return h.reach[0].radius_km");
  assert.ok(seen.value > 1300 && seen.value < 1600, String(seen.value)); // a pass of the ISS, 10 degrees above the horizon
  await assert.rejects(start("await map.dome([10, 50])"), /Say how far it reaches/);
  await assert.rejects(start("await map.dome([10, 50], { radius_km: -3 })"), /radius_km must be a number/);
  const many = await start("const h = await map.dome(Array.from({ length: 25000 }, (_, at) => ({ lon: at % 360 - 180, lat: at % 170 - 85 })), { radius_km: 100 }); return h.left_out");
  assert.equal(many.value, 24750);
  checked(added(many, "mesh")[0]);
  many.frame(0);
  assert.ok(quick(many) < 40);
});

test("every block can be changed and taken away, and is finished at once in calm", async () => {
  const calm = viewOver(0, 0, 9e7, { calm: true }), answer = page({ r1: SATS }, { track: () => ({ been: [], ahead: loop(30, 800, 100) }) });
  for (const make of ['map.shells("r1")', "map.orbit({ norad_id: 1, lon: 0, lat: 0 })", "map.beams([{ lon: 0, lat: 0 }])", "map.below([{ lon: 0, lat: 0, depth_km: 5 }])", "map.cloud({ lon: 0, lat: 0 })", "map.dome([0, 0], { radius_km: 500 })"]) {
    const one = await start(`await ${make}`, { answer, view: calm }), painted = (calls) => calls.filter(([name]) => ["fill", "stroke", "drawImage"].includes(name)).length;
    if (!make.includes("cloud")) assert.ok(painted(one.frame(0, calm)) > 0, make);
    const gone = await start(`const h = await ${make}; await h.update({}); await h.remove();`, { answer, view: calm });
    assert.equal(painted(gone.frame(1, calm)), 0, make);
    assert.equal(gone.calls.filter(([name]) => name === "take").length, gone.calls.filter(([name]) => name === "add").length, make);
  }
});

test("areas of a cloud that overlap make one cloud, and ones far apart keep a picture of their own", async () => {
  const box = (west, south, size) => ({ type: "Polygon", coordinates: [[[west, south], [west + size, south], [west + size, south + size], [west, south + size], [west, south]]] });
  const strongest = async (...areas) => {
    const one = await start('await map.cloud("r1", { from_m: 3000, to_m: 9000 })', { answer: page({ r1: cards(areas.map((geometry, at) => ({ title: `Ash ${at}`, geometry }))) }) });
    sound(one.frame(1));
    assert.equal(drawnOf(one), areas.length);
    return added(one, "mesh");
  };
  const [alone] = await strongest(box(0, 0, 4)), [twice] = await strongest(box(0, 0, 4), box(0, 0, 4));
  assert.equal(twice.positions.length, alone.positions.length); // two warnings for the same ash do not cancel each other out
  const apart = await strongest(box(0, 0, 4), box(120, 40, 4)), lons = apart.flatMap((mesh) => Array.from(mesh.positions).filter((_, at) => at % 3 === 0));
  assert.ok(lons.some((lon) => lon < 6) && lons.some((lon) => lon > 118) && !lons.some((lon) => lon > 10 && lon < 110));
});

test("a cloud too small to see from far away gets a ring, and loses it up close", async () => {
  const small = { type: "Polygon", coordinates: [[[0, 0], [0.4, 0], [0.4, 0.4], [0, 0.4], [0, 0]]] }, rings = async (altitude) => {
    const view = viewOver(0.2, 0.2, altitude), one = await start('await map.cloud("r1", { from_m: 3000, to_m: 9000 })', { answer: page({ r1: cards([{ title: "Ash", geometry: small }]) }), view });
    return sound(one.frame(1, view)).filter(([name, shape]) => name === "stroke" && shape?.steps?.[0]?.[0] === "arc").length;
  };
  assert.deepEqual([await rings(6e6), await rings(1e5)], [2, 0]);
});
