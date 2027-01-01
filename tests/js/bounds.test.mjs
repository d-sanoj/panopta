// The box the camera frames for a set of matches.
import { test } from "node:test";
import assert from "node:assert/strict";
import { bestView, boundsOf, edgeOf, padded, viewOf } from "../../app/views/static/earth/bounds.js";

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

// The laptop screen the India and Japan request was made on: sidebar, connection panel, results, the bars above and below.
const SCREEN = { width: 1440, height: 900, focal: 720 / Math.tan(Math.PI / 6),
  panels: [{ left: 10, top: 56, right: 327, bottom: 862 }, { left: 339, top: 56, right: 697, bottom: 471 }, { left: 1056, top: 56, right: 1428, bottom: 427 },
    { left: 0, top: 0, right: 1440, bottom: 50 }, { left: 648, top: 783, right: 1086, bottom: 825 }] };

/** Where a place lands on the screen of a camera looking straight down. */
function pixel([lon, lat], view) {
  const R = 6371000, rad = Math.PI / 180, a = view.lat * rad, b = lat * rad, d = (lon - view.lon) * rad;
  const facing = Math.sin(a) * Math.sin(b) + Math.cos(a) * Math.cos(b) * Math.cos(d), scale = SCREEN.focal * R / (view.height + R * (1 - facing));
  assert.ok(facing > R / (R + view.height), "beyond the horizon");
  return [SCREEN.width / 2 + scale * Math.cos(b) * Math.sin(d), SCREEN.height / 2 - scale * (Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(d))];
}

test("India and Japan are both in view, and neither is under a panel", () => {
  const places = [[72.8, 19], [77.2, 28.6], [80.3, 13.1], [72.6, 23], [88.4, 22.6], [91.7, 26.1], [76.3, 10], [139.7, 35.7], [130.4, 33.6], [135.4, 34.7], [141.7, 42.8]];
  const view = viewOf(places, SCREEN);
  for (const place of places) {
    const [x, y] = pixel(place, view);
    assert.ok(x > 0 && x < 1440 && y > 0 && y < 900, `${place} is off the screen at ${x}, ${y}`);
    assert.ok(!SCREEN.panels.some((panel) => x > panel.left && x < panel.right && y > panel.top && y < panel.bottom), `${place} is under a panel at ${x}, ${y}`);
  }
});

test("a small area comes closer, one across the date line stays whole, and a world of results is left to the globe", () => {
  const city = viewOf(edgeOf([77, 28.4, 77.4, 28.8]), SCREEN), country = viewOf(edgeOf([68, 6, 97, 36]), SCREEN);
  assert.ok(city.height < country.height / 20);
  const fiji = viewOf(edgeOf([176, -21, -178, -12]), SCREEN);
  for (const corner of [[176, -21], [-178, -12]]) { const [x, y] = pixel(corner, fiji); assert.ok(x > 327 && x < 1440 && y > 50 && y < 900); }
  assert.equal(viewOf(edgeOf([-120, -40, 140, 60]), SCREEN), null);
  const open = viewOf(edgeOf([0, 0, 10, 10]), { ...SCREEN, panels: [] });
  assert.ok(Math.abs(open.lon - 5) < 0.1 && Math.abs(open.lat - 5) < 0.2, "with nothing in the way it is centred");
});

test("things all over the world show the side where most of them are, not the empty middle", () => {
  const japan = [[139, 35], [141, 38], [135, 34], [131, 32], [143, 42]], chile = [[-71, -30], [-72, -35]];
  const view = bestView([...japan, ...chile], SCREEN);
  for (const place of japan) { const [x, y] = pixel(place, view); assert.ok(x > 0 && x < 1440 && y > 0 && y < 900); }
  assert.ok(view.clear > 0.6);
  const north = bestView(Array.from({ length: 36 }, (_, at) => [at * 10 - 180, 68]), SCREEN);
  assert.ok(north.lat > 20, "a ring around the pole is seen from the north");
  assert.deepEqual(bestView(edgeOf([0, 0, 10, 10]), SCREEN), viewOf(edgeOf([0, 0, 10, 10]), SCREEN)); // what fits is shown as before
  assert.equal(bestView([], SCREEN), null);
  const arc = (lat) => Array.from({ length: 24 }, (_, at) => [at * 5 - 40, lat]), lights = bestView([...arc(68), ...arc(70), ...arc(-72)], SCREEN);
  assert.ok(lights.lat > 40, "lights at both poles are seen from above one of them, not both from the side");
});
