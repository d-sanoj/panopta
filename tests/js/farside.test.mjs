import test from "node:test";
import assert from "node:assert/strict";

import { horizonDistance, TO_HORIZON } from "../../app/views/static/earth/farside.js";

const R = 6378137;
const ball = { x: R, y: R, z: R };
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const at = (lon, lat, r = R) => {
  const [l, p] = [lon, lat].map((d) => (d * Math.PI) / 180);
  return { x: r * Math.cos(p) * Math.cos(l), y: r * Math.cos(p) * Math.sin(l), z: r * Math.sin(p) };
};

test("the horizon is as far as a tangent line reaches", () => {
  assert.ok(Math.abs(horizonDistance(at(0, 0, 2 * R), ball) - R * Math.sqrt(3)) < 1);
  assert.ok(Math.abs(horizonDistance(at(10, 50, R + 1000), ball) - 112_950) < 100);
});

test("markers on the near side are inside the horizon, those on the far side are past it", () => {
  const overAustralia = at(134, -25, R + 1.2e7);
  const reach = horizonDistance(overAustralia, ball);
  assert.ok(distance(overAustralia, at(151, -34)) < reach);
  assert.ok(distance(overAustralia, at(-75.5, 39)) > reach); // Delaware
});

test("an eye at or below sea level still gets a usable distance", () => {
  assert.equal(horizonDistance(at(35, 31, R - 430), ball), 20_000);
});

test("markers leave the distance to the scene, never infinity", () => assert.equal(TO_HORIZON, 0));
