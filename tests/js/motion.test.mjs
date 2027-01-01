import { test } from "node:test";
import assert from "node:assert/strict";
import { frameDate, frameTime, smoothRate } from "../../app/views/static/earth/motion.js";

test("slow things keep the slow pace and quick ones get the frames they need", () => {
  assert.equal(smoothRate(0, 5), 5);
  assert.equal(smoothRate(6, 5), 5);
  assert.equal(smoothRate(20, 5), 20);
  assert.equal(smoothRate(35, 5), 30);
  assert.equal(smoothRate(5000, 5), 60);
  assert.equal(smoothRate(5000, 5, 30), 30);
  assert.equal(smoothRate(Infinity, 12), 60);
});

test("everything in one frame is drawn for the same moment", () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { timeline: { currentTime: performance.now() } } });
  try {
    const time = frameTime(), date = frameDate();
    const until = performance.now() + 8;
    while (performance.now() < until);
    assert.equal(frameTime(), time);
    assert.ok(Math.abs(frameDate() - date) < 1e-6);
    assert.ok(Math.abs(date - Date.now()) < 200);
  } finally {
    if (had) Object.defineProperty(globalThis, "document", had); else delete globalThis.document;
  }
});
