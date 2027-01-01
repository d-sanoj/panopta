// Where the globe opens: a remembered spot, else the time zone's longitude, and a browser fix clamped for the view.
import { test } from "node:test";
import assert from "node:assert/strict";
import { guessStart, openingHeight, startFromFix } from "../../app/views/static/earth/startview.js";

const home = { longitude: 7, latitude: 24 };

test("the whole globe fills the room between the pill rows, for any window", () => {
  const radius = 6378137;
  const diameter = (view, height, fovy) => view.height * Math.tan(Math.asin(radius / (radius + height))) / Math.tan(fovy / 2);
  for (const view of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 2560, height: 1440 }, { width: 1920, height: 1080 }]) {
    const fovy = 2 * Math.atan(Math.tan(Math.PI / 6) / Math.max(1, view.width / view.height));
    const height = openingHeight({ fovy }, radius, view);
    assert.ok(Math.abs(diameter(view, height, fovy) - (view.height - 125)) < 0.01, JSON.stringify(view));
  }
  // A tall, narrow window is held by its width instead.
  const narrow = { width: 700, height: 1000 }, fovy = Math.PI / 3;
  assert.ok(Math.abs(diameter(narrow, openingHeight({ fovy }, radius, narrow), fovy) - 660) < 0.01);
});

test("time zone sets the longitude", () => {
  assert.deepEqual(guessStart({ offsetMinutes: 300, home }), { lon: -75, lat: 24, source: "timezone" }); // New York, UTC-5
  assert.deepEqual(guessStart({ offsetMinutes: -330, home }), { lon: 82.5, lat: 24, source: "timezone" }); // India, UTC+5:30
  assert.equal(guessStart({ offsetMinutes: -780, home }).lon, -165); // UTC+13 wraps across the date line
});

test("a recent remembered place wins; a stale one does not", () => {
  const now = Date.UTC(2026, 11, 11);
  const saved = { lon: -122.4, lat: 37.8, at: now - 1000 };
  assert.deepEqual(guessStart({ offsetMinutes: 0, saved, home, now }), { lon: -122.4, lat: 37.8, source: "saved" });
  assert.equal(guessStart({ offsetMinutes: 0, saved: { ...saved, at: now - 40 * 86400e3 }, home, now }).source, "timezone");
  assert.equal(guessStart({ offsetMinutes: 0, saved: { lon: "x", lat: 1, at: now }, home, now }).source, "timezone");
});

test("no time zone falls back to home", () => {
  assert.deepEqual(guessStart({ offsetMinutes: NaN, home }), { lon: 7, lat: 24, source: "home" });
});

test("a browser fix is clamped so the globe still fills the view", () => {
  assert.deepEqual(startFromFix({ longitude: 18.9, latitude: 69.6 }), { lon: 18.9, lat: 55, source: "browser" });
  assert.deepEqual(startFromFix({ longitude: 77.6, latitude: 12.97 }), { lon: 77.6, lat: 12.97, source: "browser" });
});
