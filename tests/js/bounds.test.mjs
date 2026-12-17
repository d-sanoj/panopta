// The box the camera frames for a set of matches.
import { test } from "node:test";
import assert from "node:assert/strict";
import { boundsOf, framed, padded } from "../../app/views/static/earth/bounds.js";

test("a box around points, with room around a single one", () => {
  assert.deepEqual(boundsOf([[10, 20], [14, 26]]), [10, 20, 14, 26]);
  const [w, s, e, n] = boundsOf([[78.5, 17.4]], 0.4);
  assert.ok(Math.abs(w - 78.3) < 1e-9 && Math.abs(e - 78.7) < 1e-9 && Math.abs(s - 17.2) < 1e-9 && Math.abs(n - 17.6) < 1e-9);
  assert.equal(boundsOf([null, [NaN, 2]]), null);
});

test("points on both sides of the date line make a small box across it", () => {
  assert.deepEqual(boundsOf([[178, -18], [-175, -21]]), [178, -21, -175, -18]);
  const [w, , e] = padded([178, -21, -175, -18], 0.5);
  assert.ok(w > 170 && w < 178 && e > -175 && e < -170);
  assert.deepEqual(padded([-170, -10, 170, 10], 0.15).filter((_, i) => i % 2 === 0), [-180, 180]);
});

test("a box is framed in the free part of the screen, between the panels", () => {
  const box = [0, 0, 10, 2];
  assert.deepEqual(framed(box, { left: 0, right: 0 }), box);
  const [w, , e] = framed(box, { left: 0.5, right: 0.25, aspect: 1.6 });
  // The free quarter starts halfway across; the box fills it exactly.
  assert.ok(Math.abs(w + 20) < 1e-9 && Math.abs(e - 20) < 1e-9, `${w} ${e}`);
  assert.deepEqual(framed([-80, 0, 80, 50], { left: 0.5, right: 0.25 }), [-80, 0, 80, 50], "too wide to move aside");
});
