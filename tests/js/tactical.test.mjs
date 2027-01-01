// The tactical display's planning: density stops, budgets, weights by height, the sharing of brackets and their opacity.
import { test } from "node:test";
import assert from "node:assert/strict";
import { allocate, budgetsFor, canonicalDensity, DENSITY_NAMES, DENSITY_STOPS, cockpitFade, kindOf, weightFor } from "../../app/views/static/earth/tactical.js";

const between = (value, low, high) => assert.ok(value >= low && value <= high, `${value} is not between ${low} and ${high}`);
const items = (count, name = "") => Array.from({ length: count }, (_, at) => `${name}${at}`);

test("a density is its nearest stop, and 25 when it is nonsense", () => {
  assert.equal(DENSITY_NAMES.length, DENSITY_STOPS.length);
  assert.deepEqual([0, 10, 13, "60", 70, 99, 400, -5].map(canonicalDensity), [0, 0, 25, 50, 75, 100, 100, 0]);
  assert.deepEqual([undefined, null, "", NaN, "many", {}].map(canonicalDensity), [25, 25, 25, 25, 25, 25]);
});

test("budgets: calm at the start, rich at the end, fewer from orbit", () => {
  const street = (density) => budgetsFor(500, density), orbit = (density) => budgetsFor(2e7, density);
  between(street(25).labels, 20, 30); between(street(25).boxes, 60, 80);
  between(orbit(25).labels, 9, 13); between(orbit(25).boxes, 18, 28);
  assert.ok(street(0).labels < 10 && street(0).boxes < 10);
  assert.deepEqual([street(100), orbit(100)], [{ labels: 140, boxes: 420 }, { labels: 64, boxes: 160 }]);
  for (const height of [0, 100, 5e3, 1e5, 2e6, 3e7, NaN]) {
    let before = { labels: 1, boxes: 1 };
    for (const density of DENSITY_STOPS) {
      const now = budgetsFor(height, density);
      assert.ok(now.labels >= before.labels && now.boxes >= before.boxes && now.boxes >= now.labels, `${height} ${density}`);
      before = now;
    }
  }
});

test("budgets follow the size of the window, within limits", () => {
  const boxes = (width, height) => budgetsFor(1000, 100, width, height).boxes;
  assert.ok(boxes(390, 800) < boxes(1440, 1000) && boxes(1440, 1000) < boxes(1920, 1200));
  assert.equal(boxes(8000, 4000), boxes(20000, 9000));
  assert.ok(budgetsFor(1000, 0, 1, 1).labels >= 1 && budgetsFor(1000, 25, 0, 0).boxes >= 1);
});

test("the kind of a layer", () => {
  const kind = (id, category = "") => kindOf({ id, category });
  assert.deepEqual(["military-flights", "flights", "sdr", "satellites", "iss", "sat-gnss", "baltic-ais", "active-fires", "earthquakes", "emsc-quakes", "launches"].map((id) => kind(id)),
    ["military", "air", "air", "satellites", "satellites", "satellites", "ships", "fires", "earthquakes", "earthquakes", "launches"]);
  assert.deepEqual(["transit", "rail", "bikeshare", "scooters", "autobahn"].map((id) => kind(id)), ["transit", "rail", "bikeshare", "bikeshare", "roads"]);
  assert.deepEqual([kind("alpr", "Cameras"), kind("london-cameras", "Cameras"), kind("dams"), kindOf(null)], ["alpr", "cameras", null, null]);
});

test("each kind matters most at the height it reads best", () => {
  const order = (height, ...kinds) => kinds.sort((a, b) => weightFor(b, height) - weightFor(a, height))[0];
  assert.equal(order(3000, "satellites", "fires", "transit", "earthquakes"), "transit");
  assert.equal(order(30_000, "cameras", "rail", "fires", "satellites"), "rail");
  assert.equal(order(300_000, "transit", "air", "rail", "earthquakes"), "air");
  assert.equal(order(4_000_000, "transit", "rail", "ships", "earthquakes"), "earthquakes");
  assert.equal(order(12_000_000, "air", "fires", "satellites", "ships"), "satellites");
  for (const height of [1e3, 1e5, 1e7]) assert.ok(weightFor("military", height) > weightFor("air", height));
  assert.deepEqual([weightFor("dams", 5000), weightFor(null, 5e6), weightFor("constructor", 5000), weightFor("air", NaN)], [1, 1, 1, 1]);
});

test("far out only satellites count, and no weight jumps on the way", () => {
  for (const kind of ["air", "military", "earthquakes", "transit", null]) assert.equal(weightFor(kind, 26_000_000), 0);
  assert.ok(weightFor("satellites", 26_000_000) > 1 && weightFor("satellites", 4e8) > 1);
  for (const kind of ["air", "transit", "satellites", "fires", null]) {
    for (let height = 100; height < 5e7; height *= 1.02) assert.ok(Math.abs(weightFor(kind, height * 1.02) - weightFor(kind, height)) < 0.08, `${kind} at ${height}`);
  }
});

test("shares go by weight, best first, and what one cannot use goes to the others", () => {
  assert.deepEqual(allocate([{ weight: 1, items: [1, 2, 3] }, { weight: 1, items: [4] }], 4), [1, 2, 3, 4]);
  assert.deepEqual(allocate([{ weight: 3, items: items(50, "a") }, { weight: 1, items: items(50, "b") }], 8), [...items(6, "a"), ...items(2, "b")]);
  assert.deepEqual(allocate([{ weight: 9, items: items(2, "a") }, { weight: 1, items: items(50, "b") }], 10), [...items(2, "a"), ...items(8, "b")]);
});

test("every group gets one when there is enough, else the heaviest do", () => {
  const groups = [{ weight: 0.01, items: items(9, "a") }, { weight: 5, items: items(90, "b") }, { weight: 2, items: items(9, "c") }];
  assert.deepEqual(allocate(groups, 6).filter((item) => item.startsWith("a")), ["a0"]);
  assert.deepEqual(allocate(groups, 2), ["b0", "c0"]);
  assert.deepEqual([allocate(groups, 0), allocate(groups, -1), allocate(groups, NaN), allocate([], 5)], [[], [], [], []]);
  assert.deepEqual(allocate([{ weight: 0, items: [1] }, { weight: 1, items: [] }], 5), []);
});

test("the budget is spent to the last one and never passed", () => {
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let round = 0; round < 400; round++) {
    const groups = Array.from({ length: 1 + Math.floor(random() * 12) }, (_, at) => ({ weight: random() ** 3 * 2 + 1e-4, items: items(Math.floor(random() * 60), `${at}:`) }));
    const budget = Math.floor(random() * 200), held = groups.reduce((sum, group) => sum + group.items.length, 0);
    const picked = allocate(groups, budget);
    assert.equal(picked.length, Math.min(budget, held));
    assert.equal(new Set(picked).size, picked.length);
  }
});

test("brackets fade from the middle to the edge, moving things less", () => {
  const at = (x, y, kind) => cockpitFade(x, y, 1440, 1000, kind);
  assert.deepEqual([at(720, 500), at(720, 500, "air")], [1, 1]);
  let before = 1;
  for (let x = 720; x <= 1440; x += 20) { assert.ok(at(x, 500) <= before); before = at(x, 500); }
  between(at(1440, 500), 0.1, 0.4);
  assert.equal(at(1440, 1000), at(0, 0));
  assert.ok(at(1300, 800, "air") > at(1300, 800, "ships") && at(1300, 800, "military") > at(1300, 800, null));
});
