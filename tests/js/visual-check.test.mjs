// How a drawing is measured without moving the person's map (visual-check.js).
import assert from "node:assert/strict";
import test from "node:test";
import { apart, around, contrast, lookIn, overTheEarth, times, together, turning, under } from "../../app/views/static/earth/visual-check.js";

const R = 6378137, WIDE = 1, near = 1, far = 1e9;
const projection = [1 / WIDE, 0, 0, 0, 0, 1 / WIDE, 0, 0, 0, 0, -(far + near) / (far - near), -1, 0, 0, (-2 * far * near) / (far - near), 0];
const seen = (matrix, [x, y, z]) => { const at = [0, 1, 2, 3].map((row) => matrix[row] * x + matrix[4 + row] * y + matrix[8 + row] * z + matrix[12 + row]); return [at[0] / at[3], at[1] / at[3], at[3]]; };
const close = (a, b, by = 1e-6) => a.forEach((part, at) => assert.ok(Math.abs(part - b[at]) < by, `${a} is not ${b}`));

test("a camera above a place has it in the middle, north up and east to the right", () => {
  const eye = [3 * R, 0, 0], matrix = times(projection, lookIn(eye));
  close(seen(matrix, [R, 0, 0]).slice(0, 2), [0, 0]);
  assert.ok(seen(matrix, [R * 0.99, 0, R * 0.1])[1] > 0 && seen(matrix, [R * 0.99, R * 0.1, 0])[0] > 0);
});

test("from the views all around, every spot of the Earth and of high orbit is seen from the front", () => {
  const views = around({ width: 800, height: 800, matrix: [], eye: [], altitude: 1 }, projection);
  for (let lon = -180; lon < 180; lon += 30) for (let lat = -90; lat <= 90; lat += 30) for (const up of [1, 6.6]) {
    const a = (lon * Math.PI) / 180, b = (lat * Math.PI) / 180, spot = [Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)].map((part) => part * R * up);
    const found = views.some(({ matrix, eye }) => { const [x, y, w] = seen(matrix, spot), to = spot.map((part, at) => part - eye[at]); const long = Math.hypot(...to), t = -(eye[0] * to[0] + eye[1] * to[1] + eye[2] * to[2]) / long, past = Math.hypot(...eye.map((part, at) => part + (to[at] / long) * t)); return w > 0 && Math.abs(x) <= 1 && Math.abs(y) <= 1 && (t > long || past > R); }); // the Earth is not in the way
    assert.ok(found, `${lon}, ${lat} at ${up} Earth radii`);
  }
  assert.deepEqual(Math.round(views[4].lat), 87);
});

test("turning the view keeps its first step and moves the Earth evenly", () => {
  const eye = [3 * R, 0, 0], view = { matrix: times(projection, lookIn(eye)), eye, altitude: 2 * R }, steps = turning(view, 5, 40);
  close(steps[0].matrix, view.matrix, 1e-3);
  assert.deepEqual(steps.map((one) => Math.round(one.lon)), [0, 10, 20, 30, 40]);
  const at = (40 * Math.PI) / 180;
  close(seen(steps[4].matrix, [R * Math.cos(at), R * Math.sin(at), 0]).slice(0, 2), [0, 0]); // what lies under it now is in the middle
});

test("contrast is what the web's rules say", () => {
  assert.equal(contrast([255, 255, 255], [0, 0, 0]), 21);
  assert.equal(contrast([10, 20, 30], [10, 20, 30]), 1);
  assert.ok(contrast([242, 193, 77], [20, 30, 40]) > 8);
  assert.ok(Math.abs(apart([255, 255, 255], [0, 0, 0]) - 1) < 1e-3 && apart([9, 8, 7], [9, 8, 7]) === 0);
  const gray = [102, 104, 102]; // the dark map
  assert.ok(apart([255, 122, 69], gray) > 0.26 && apart([154, 154, 154], gray) < 0.2, "orange is told apart by its hue, light gray is not");
});

test("the ground under a drawing is averaged only where it has ink", () => {
  const map = [200, 0, 0, 255, 0, 100, 0, 255], ink = [0, 0, 0, 0, 9, 9, 9, 255];
  assert.deepEqual(under(map, ink), [0, 100, 0]);
  assert.deepEqual(under(map, null), [100, 50, 0]);
  assert.deepEqual(under(map, new Uint8Array(8)), [100, 50, 0]); // nothing drawn: all of it
});

test("several drawings of one design count together", () => {
  const all = together([{ drawn: { r1: { rows: 5, drawn: 2 }, r2: { rows: null, drawn: 0 } }, labels: { asked: 2, hidden: ["A"] }, part: 0.1, frame_ms: 4 }, { drawn: { r1: { rows: 5, drawn: 5 } }, labels: { asked: 1, hidden: [] }, part: 0.3, frame_ms: 9 }, null]);
  assert.deepEqual(all, { drawn: { r1: { rows: 5, drawn: 5 } }, labels: { asked: 3, hidden: ["A"] }, part: 0.3, frame_ms: 9 });
  assert.equal(together([{ error: "late" }]).error, "late");
});

test("how much of a drawing the person sees: not what is behind the Earth or off the edge", async () => {
  const { partInView } = await import("../../app/views/static/earth/visual-check.js");
  const eye = [3 * 6378137, 0, 0]; // above 0, 0
  const lens = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, -1, -1, 0, 0, -1, 0], view = { matrix: times(lens, lookIn(eye)), eye };
  assert.equal(partInView([], view), null);
  assert.equal(partInView([[0, 0], [10, 10]], view), 1);
  assert.equal(partInView([[180, 0], [140, 35]], view), 0); // the far side
  assert.equal(partInView([[0, 0], [180, 0]], view), 0.5);
  assert.equal(partInView([[60, 0]], { ...view, matrix: times([9, 0, 0, 0, 0, 9, 0, 0, 0, 0, -1, -1, 0, 0, -1, 0], lookIn(eye)) }), 0); // zoomed in: off the edge
});

test("a raised line never goes through the Earth, and a line of sight stays straight", () => {
  const far = overTheEarth([78, 20, 10000, 139, 36, 10000]);
  assert.ok(far.length > 90 && far.slice(0, 3).join() === "78,20,10000" && far.slice(-3).join() === "139,36,10000");
  assert.ok(far.filter((_, at) => at % 3 === 2).every((height) => Math.abs(height - 10000) < 1e-6));
  const middle = far.slice(3 * Math.floor(far.length / 6), 3 * Math.floor(far.length / 6) + 2);
  assert.ok(middle[0] > 95 && middle[0] < 120 && middle[1] > 28, `${middle}`); // the great circle bends north
  assert.equal(overTheEarth([0, 0, 0, 10, 0, 420000]).length, 6); // up to a satellite in view
  assert.equal(overTheEarth([0, 0, 0, 0.5, 0, 0]).length, 6); // too short to matter
  assert.equal(overTheEarth([0, 0, -50000, 40, 0, -50000]).length, 6); // meant to lie below
});

test("a drawing is judged by its paint, also without a legend", async () => {
  const { standsOut } = await import("../../app/views/static/earth/visual-check.js");
  const sheet = (color, many, alpha = 255) => Uint8ClampedArray.from({ length: 400 * 4 }, (_, at) => (at < many * 4 ? [...color, alpha][at % 4] : 0)), map = sheet([100, 102, 100], 400);
  assert.ok(standsOut(map, sheet([242, 193, 77], 60)) > 3);
  assert.ok(standsOut(map, sheet([104, 106, 104], 60)) < 1.2);
  assert.equal(standsOut(map, sheet([255, 255, 255], 5)), null); // a few specks say nothing
  const outlined = sheet([20, 20, 20], 100); outlined.set(sheet([242, 193, 77], 20).slice(0, 80));
  assert.ok(standsOut(map, outlined) > 3); // gold dots with a dark rim
});

test("a field has places too, so the person can be taken to it", async () => {
  const { placesIn } = await import("../../app/views/static/earth/visuals.js");
  const over = (west, east) => placesIn([{ items: [{ title: "Wind", feature: { geometry: null, properties: { _grid: { west, east, south: 30, north: 60 } } } }], rows: [{}] }]);
  assert.equal(over(-10, 30).length, 9);
  assert.deepEqual([Math.min(...over(-10, 30).map(([lon]) => lon)), Math.max(...over(-10, 30).map(([lon]) => lon))], [-10, 30]);
  assert.ok(over(170, -170).every(([lon]) => Math.abs(lon) >= 170)); // over the date line, not around the Earth
});

test("what 3D shapes paint is what differs from the map without them, and black paint is told", async () => {
  const { changed, darkPart } = await import("../../app/views/static/earth/visual-check.js"), { solidAndSoft } = await import("../../app/views/static/earth/visuals.js");
  const map = new Uint8ClampedArray(400).fill(120), after = map.slice(), orange = map.slice();
  for (let at = 0; at < 320; at += 4) { after.set([2, 2, 2, 255], at); orange.set([230, 120, 30, 255], at); }
  const ink = changed(map, after);
  assert.deepEqual([ink[3], ink[399]], [255, 0]);
  assert.deepEqual([darkPart(ink), darkPart(changed(map, orange)), darkPart(changed(map, map))], [1, 0, null]);
  // A solid part hides what is behind it; only its soft edge is see-through.
  const parts = solidAndSoft(new Uint32Array([0, 1, 2, 1, 2, 3]), new Uint8Array([9, 9, 9, 255, 9, 9, 9, 255, 9, 9, 9, 255, 9, 9, 9, 40]));
  assert.deepEqual(parts.map((one) => [one.clear, [...one.triangles]]), [[false, [0, 1, 2]], [true, [1, 2, 3]]]);
  assert.equal(solidAndSoft(new Uint32Array([0, 1, 2]), new Uint8Array(12).fill(255)).length, 1);
});
