// How a drawing is measured without moving the person's map (visual-check.js).
import assert from "node:assert/strict";
import test from "node:test";
import { around, contrast, lookIn, times, together, turning, under } from "../../app/views/static/earth/visual-check.js";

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
