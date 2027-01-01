// How near and far the zoom goes from something that moves, and how large its model is on the way (reach.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { FLIGHT_REACH, HOLD_WITHIN, holdOffset, LET_GO_BEYOND, MAX_DISTANCE, modelPixels, MODEL_WITHIN, zoomedDistance } from "../../app/views/static/earth/reach.js";

const near = (a, b, by = 1e-6) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);
const camera = (heading, pitch) => { // the direction and up of a level camera, east-north-up
  const [h, p] = [heading, pitch].map((deg) => deg * Math.PI / 180);
  return [{ x: Math.sin(h) * Math.cos(p), y: Math.cos(h) * Math.cos(p), z: Math.sin(p) }, { x: -Math.sin(h) * Math.sin(p), y: -Math.cos(h) * Math.sin(p), z: Math.cos(p) }];
};

test("a zoom step stops at its ends and never jumps back to one it has passed", () => {
  near(zoomedDistance(1000, Math.log(0.5), FLIGHT_REACH), 500);
  assert.equal(zoomedDistance(20, -3, FLIGHT_REACH), 15);
  assert.equal(zoomedDistance(10, -1, FLIGHT_REACH), 10); // nearer already: stays
  near(zoomedDistance(10, Math.log(2), FLIGHT_REACH), 20);
  assert.equal(zoomedDistance(4e6, 1, FLIGHT_REACH), 5e6);
  assert.equal(zoomedDistance(8e6, 1, FLIGHT_REACH), 8e6);
});

test("a ridden satellite can be left behind as far as the whole sky, and approached to its hull", () => {
  let distance = 27000;
  for (let i = 0; i < 60; i++) distance = zoomedDistance(distance, 0.3, { nearest: 5, farthest: MAX_DISTANCE });
  assert.equal(distance, MAX_DISTANCE);
  for (let i = 0; i < 90; i++) distance = zoomedDistance(distance, -0.3, { nearest: 5, farthest: MAX_DISTANCE });
  assert.equal(distance, 5);
});

test("holding on and letting go lie apart, and the model is there for both", () => {
  assert.ok(LET_GO_BEYOND > HOLD_WITHIN * 1.5 && MODEL_WITHIN > LET_GO_BEYOND);
});

test("the model shrinks to about an icon on the way out", () => {
  assert.equal(modelPixels(3000), 150);
  assert.equal(modelPixels(0), 150);
  assert.equal(modelPixels(1e8), 44);
  assert.equal(modelPixels(3000, 54), 54);
  let last = 151;
  for (const distance of [1e6, 2e6, 4e6, 6e6, 9e6]) { const now = modelPixels(distance); assert.ok(now <= last); last = now; }
});

test("taking hold keeps the way the camera looks", () => {
  for (const [heading, pitch] of [[0, -30], [135, -60], [250, -10], [20, 40]]) {
    const [direction, up] = camera(heading, pitch), offset = holdOffset(direction, up, 5000);
    near(Math.hypot(offset.x, offset.y, offset.z), 5000, 1e-6);
    for (const axis of ["x", "y", "z"]) near(-offset[axis] / 5000, direction[axis]);
  }
});

test("a view that leans a little off the vertical is not spun round", () => {
  // Over a place some way off the satellite, straight down there is a few degrees off its own vertical, to any side.
  for (const lean of [0, 90, 180, 270]) {
    const [side, slant] = [lean * Math.PI / 180, 8 * Math.PI / 180];
    const direction = { x: Math.sin(side) * Math.sin(slant), y: Math.cos(side) * Math.sin(slant), z: -Math.cos(slant) };
    const offset = holdOffset(direction, { x: 0, y: 1, z: 0 }, 1000);
    assert.ok(offset.y < 0 && Math.abs(offset.x) < 1e-9, String(lean)); // north stays up
  }
});

test("straight down, the heading comes from the top of the picture and the view stays off the vertical", () => {
  for (const heading of [0, 90, 200]) {
    const [direction, up] = camera(heading, -90), offset = holdOffset(direction, up, 1000), turn = heading * Math.PI / 180;
    assert.ok(offset.z > 999 && offset.z < 1000);
    const flat = Math.hypot(offset.x, offset.y);
    near(-offset.x / flat, Math.sin(turn), 1e-9);
    near(-offset.y / flat, Math.cos(turn), 1e-9);
  }
});
