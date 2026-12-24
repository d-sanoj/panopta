// The ground a camera aims at: in Munich, 570 m up, a guess of sea level puts the place off the screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { soonest } from "../../app/views/static/earth/robust.js";

const after = (ms, value) => new Promise((resolve) => setTimeout(resolve, ms, value));

test("the detailed height is used when it is quick, else whichever arrives first", async () => {
  assert.equal(await soonest(after(5, 570), () => after(1, 607), 60, 200), 570);
  assert.equal(await soonest(after(120, 570), () => after(1, 607), 20, 400), 607);
  assert.equal(await soonest(after(60, 570), () => after(5, null), 20, 400), 570);
});

test("sea level is the last resort, and a silent terrain service does not hold the camera", async () => {
  assert.equal(await soonest(after(5, null), () => after(5, null), 20, 5000), 0);
  assert.equal(await soonest(new Promise(() => {}), () => new Promise(() => {}), 10, 40), 0);
  assert.equal(await soonest(after(1, 0), () => after(1, 30), 20, 40), 0);
});
