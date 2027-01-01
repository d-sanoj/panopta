// Drawing styles (stylemodel.js): which styles a layer offers, reading values, and the binning behind
// clusters, hexagons and heat maps.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AGGREGATE, BUBBLE, PLANS, STYLE_NAMES, detailWeight, bubbleJoin, bubbleLevel, bubbleMeters, bubbleParent, bubblePoints, bubbleRadius, bubbleSeats, bubbleStep, bubbleTone, bubbleTree, cellSize, clusterGrid, countLabel, findValueKey, heatImage, heatBounds, hexResolution, hexCorners, hexbin,
  countRadius, latOfTileY, latOfY, mainKind, mercY, normalize, squareMeters, tileX, tileY, planFor, rampAt, rampStops, stylesFor, timeOf, valueKey, valueOf,
} from "../../app/views/static/earth/stylemodel.js";

test("every plan names known views and a sane value range", () => {
  for (const [id, [views, , , low, high]] of Object.entries(PLANS)) {
    assert.ok(views.length, id);
    assert.ok(high >= low, `${id}: ${low}..${high}`);
  }
  assert.ok(Object.keys(PLANS).length > 200);
});

test("a layer's recommended style comes first and only working styles are offered", () => {
  const quakes = stylesFor("earthquakes", { count: 300, hasValue: true });
  assert.equal(quakes[0], "size");
  for (const id of quakes) assert.ok(STYLE_NAMES[id], id);
  assert.equal(new Set(quakes).size, quakes.length);
  // Without a magnitude on the features, the styles that need one drop out.
  const bare = stylesFor("earthquakes", { count: 300, hasValue: false });
  assert.ok(!bare.includes("size") && !bare.includes("hexvalue"));
  assert.ok(bare.includes("icon"));
});

test("aircraft and satellites keep their own symbols and add only summaries", () => {
  const flights = stylesFor("flights", { count: 9000, hasValue: true, specialist: true });
  assert.equal(flights[0], "icon");
  for (const id of flights) assert.ok(id === "icon" || AGGREGATE.has(id), id);
});

test("layers without a plan get an order that suits their size", () => {
  assert.equal(stylesFor("unknown-layer", { count: 50 })[0], "icon");
  assert.equal(stylesFor("unknown-layer", { count: 800 })[0], "cluster");
  assert.equal(stylesFor("unknown-layer", { count: 20000 })[0], "cluster");
  assert.equal(planFor("unknown-layer"), null);
});

test("values are found by their label, with or without a unit", () => {
  assert.equal(valueKey({ title: "x", "Magnitude (M)": 4.2 }, "Magnitude"), "Magnitude (M)");
  assert.equal(valueKey({ "Fire power (MW)": "12" }, "Fire power"), "Fire power (MW)");
  assert.equal(valueKey({ title: "x", Depth: "n/a" }, "Magnitude"), null);
  const features = [{ properties: {} }, { properties: { Wind: 80 } }];
  assert.equal(findValueKey(features, "Wind"), "Wind");
});

test("normalize reads wide ranges on a log scale", () => {
  assert.equal(normalize(5, 0, 10), 0.5);
  assert.equal(normalize(-3, 0, 10), 0);
  assert.equal(normalize(100, 1, 10000), 0.5);
  assert.equal(normalize(Number.NaN, 0, 1), 0);
});

test("ramps start and end on their stops", () => {
  const stops = rampStops("heat");
  assert.deepEqual(rampAt(stops, 0), stops[0]);
  assert.deepEqual(rampAt(stops, 1), stops.at(-1));
  assert.equal(rampStops("seq", "#ff0000").length, 3);
});

test("mercator helpers round-trip", () => {
  for (const lat of [-80, -33.5, 0, 12.25, 60, 84]) assert.ok(Math.abs(latOfY(mercY(lat)) - lat) < 1e-9);
});

test("cell sizes snap to powers of two and grow with height", () => {
  const near = cellSize(2e4), far = cellSize(2e7);
  assert.ok(far > near);
  assert.equal(Math.log2(far) % 1, 0);
  assert.equal(cellSize(2e7), cellSize(2.1e7));
});

test("hexbin counts every point once and averages values", () => {
  const points = [[10, 50, 2], [10.01, 50.01, 4], [-70, -30, 1], [200, 95]];
  const bins = hexbin(points, 1);
  assert.equal(bins.reduce((sum, bin) => sum + bin.count, 0), 3);
  const first = bins.find((bin) => bin.count === 2);
  assert.equal(first.sum / first.valued, 3);
  assert.deepEqual([first.west, first.east, first.south, first.north], [10, 10.01, 50, 50.01]);
  // The hexagon's corners surround its centre.
  const corners = hexCorners(first, 1);
  assert.equal(corners.length, 6);
  const lons = corners.map((c) => c[0]), lats = corners.map((c) => c[1]);
  assert.ok(Math.min(...lons) < first.lon && Math.max(...lons) > first.lon);
  assert.ok(Math.min(...lats) < first.lat && Math.max(...lats) > first.lat);
});

test("clusters keep their points' indices and bounds", () => {
  const clusters = clusterGrid([[1, 1], [1.2, 1.1], [40, 40]], 4);
  assert.equal(clusters.length, 2);
  const pair = clusters.find((cell) => cell.count === 2);
  assert.deepEqual(pair.indices, [0, 1]);
  assert.equal(pair.west, 1);
  assert.equal(pair.east, 1.2);
});

test("clusters on either side of a cell edge join, so bubbles never overlap", () => {
  const clusters = clusterGrid([[3.9, 1], [3.95, 1.1], [3.8, 1.2], [4.1, 1], [20, 1]], 4);
  assert.equal(clusters.length, 2);
  const big = clusters.find((cell) => cell.count === 4);
  assert.deepEqual([...big.indices].sort(), [0, 1, 2, 3]);
  assert.equal(big.east, 4.1);
});

test("count labels stay few", () => {
  assert.deepEqual([7, 99, 150, 1234, 56789].map(countLabel), ["7", "99", "150+", "1.2k", "56k"]);
});

test("times are read from time-like fields in seconds, milliseconds or text", () => {
  assert.equal(timeOf({ Time: "2026-01-02T00:00:00Z" }), Date.parse("2026-01-02T00:00:00Z"));
  assert.equal(timeOf({ Updated: 1767312000 }), 1767312000000);
  assert.equal(timeOf({ title: "no time" }), null);
});

test("the heat map paints only near points", () => {
  const rect = { west: 0, south: 0, east: 10, north: 10 };
  const rgba = heatImage([[5, 5, 1]], rect, 100, 100, rampStops("heat"), 6);
  const alphaAt = (x, y) => rgba[(y * 100 + x) * 4 + 3];
  assert.ok(alphaAt(50, 50) > 0);
  assert.equal(alphaAt(5, 5), 0);
  assert.equal(rgba.length, 100 * 100 * 4);
});

test("measurement summaries use comparable readings, while trains and events keep density styles", () => {
  for (const id of ["weather", "buoys", "metar", "air-quality", "river-gauges", "air-sensors"]) {
    const styles = stylesFor(id, { count: 500, hasValue: true });
    assert.ok(styles.includes("hexvalue"), id);
    assert.ok(!styles.includes("hexcount") && !styles.includes("cluster"), id);
    assert.deepEqual(stylesFor(id, { count: 500 }).filter((style) => AGGREGATE.has(style)), []);
  }
  for (const id of ["rail", "transit", "earthquakes"]) {
    const styles = stylesFor(id, { count: 500, hasValue: true });
    assert.ok(styles.includes("hexcount") && !styles.includes("hexvalue"), id);
  }
  const buoy = planFor("buoys");
  const wave = "Significant wave height (m)";
  const features = [null, "", " ", true, -1, 0, "4"].map((reading) => ({ properties: {
    "Wind (m/s)": 20, [wave]: reading,
  } }));
  assert.equal(findValueKey(features, buoy.field, true), wave);
  const [bin] = hexbin(features.map((f) => [0, 0, valueOf(f, wave)]), 1);
  assert.equal(bin.count, 7);
  assert.equal(bin.valued, 3);
  assert.equal(bin.sum / bin.valued, 1);
  assert.equal(valueKey({ "Wind direction (°)": 300 }, planFor("metar").field, true), null);
});

test("a reading heat map averages overlapping observations before applying the color scale", () => {
  const rect = { west: 0, south: 0, east: 10, north: 10 };
  const stops = [[0, 0, 0], [200, 0, 0]];
  const box = { low: -10, high: 30 };
  const sample = (points) => Array.from(heatImage(points, rect, 10, 10, stops, 2, box).slice(220, 224));
  assert.deepEqual(sample([[5, 5, -8], [5, 5, 8], [5, 5, null]]), sample([[5, 5, 0]]));
  assert.equal(sample([[5, 5, 0]])[0], 50);
  assert.deepEqual(sample([[5, 5, -10]]).slice(0, 3), [0, 0, 0]);
  assert.ok(sample([[5, 5, -10]])[3] > 0);
});

test("3D bins respect measured averages and curtains require a probability", () => {
  assert.ok(stylesFor("earthquakes").includes("hex3d"));
  assert.ok(stylesFor("weather", { hasValue: true }).includes("hex3d"));
  assert.ok(!stylesFor("weather").includes("hex3d"));
  assert.equal(stylesFor("aurora", { hasValue: true, count: 500 })[0], "aurora");
  assert.ok(!stylesFor("aurora").includes("aurora"));
});

test("summary geography is independent of row order and heat preserves the basemap", () => {
  const rows = [[-97, 32], [-97.1, 32.5], [-97.5, 32.2]];
  const area = heatBounds(rows);
  assert.ok(area.west < -97.5 && area.east > -97);
  assert.equal(hexResolution(rows), hexResolution([...rows].reverse()));
  assert.deepEqual(heatBounds([...rows].reverse()), area);
  assert.equal(heatBounds([]), null);
  const image = heatImage(rows, area, 128, 128, rampStops("heat"));
  assert.ok(image.some((value,i) => i % 4 === 3 && value > 0));
  assert.ok(image.every((value,i) => i % 4 !== 3 || value <= 174));
});

test("detail crossfades smoothly over an octave at every scale", () => {
  for (const threshold of [1000, 10000, 300000]) {
    assert.equal(detailWeight(threshold * 2, threshold), 0);
    assert.equal(detailWeight(threshold, threshold), 1);
    assert.ok(Math.abs(detailWeight(threshold * Math.SQRT2, threshold) - 0.5) < 1e-8);
    assert.equal(detailWeight(-1, threshold), 1);
  }
});

// --- Nested bubbles ---------------------------------------------------------------------------
// A cloud of points around a few places, the same on every run.
function sample(count = 4000) {
  let seed = 7;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const places = [[-0.13, 51.5], [2.35, 48.86], [139.7, 35.7], [-74, 40.7], [28.98, 41.0]];
  const rows = [];
  for (let i = 0; i < count; i++) {
    const [lon, lat] = places[i % places.length];
    rows.push([lon + (rnd() - 0.5) * 3, lat + (rnd() - 0.5) * 2, i % 3 ? 10 + (i % 7) : null]);
  }
  return rows;
}

test("bubble squares are map tiles, so positions round-trip", () => {
  assert.equal(tileX(-180), 0);
  assert.equal(tileX(180), 1);
  assert.ok(Math.abs(tileY(0) - 0.5) < 1e-12);
  for (const lat of [-80, -33.9, 0, 12.5, 51.5, 84]) assert.ok(Math.abs(latOfTileY(tileY(lat)) - lat) < 1e-9, lat);
  assert.ok(Math.abs(squareMeters(0, 0) - 40075016.686) < 1);
  assert.ok(Math.abs(squareMeters(1, 60) - 40075016.686 / 4) < 1);
});

test("every bubble splits into its own children and keeps every point", () => {
  const rows = sample();
  const tree = bubbleTree(rows);
  assert.equal(tree.length, rows.length);
  for (let level = 2; level <= 12; level++) {
    const coarse = bubbleLevel(tree, level - 1), fine = bubbleLevel(tree, level);
    assert.equal(fine.cells.reduce((sum, cell) => sum + cell.n, 0), rows.length, `level ${level}`);
    const totals = new Map();
    for (const cell of fine.cells) {
      const parent = bubbleParent(cell, level, coarse);
      assert.ok(parent, `level ${level} has a parent`);
      totals.set(parent, (totals.get(parent) ?? 0) + cell.n);
      // A child sits inside its parent's square.
      assert.equal(cell.ix >> 1, parent.ix);
      assert.equal(cell.iy >> 1, parent.iy);
    }
    for (const [parent, total] of totals) assert.equal(total, parent.n);
    // Biggest first, so the small ones draw on top.
    for (let i = 1; i < fine.cells.length; i++) assert.ok(fine.cells[i - 1].weight >= fine.cells[i].weight);
  }
  // Built once per step: asking again costs nothing and gives the same cells.
  assert.equal(bubbleLevel(tree, 5), bubbleLevel(tree, 5));
});

test("a bubble sits on its own points, and its box frames them", () => {
  const rows = [[10, 20], [10.2, 20.1], [10.4, 19.9]];
  const [cell] = bubbleLevel(bubbleTree(rows), 3).cells;
  assert.equal(cell.n, 3);
  assert.ok(Math.abs(cell.x * 360 - 180 - 10.2) < 1e-9);
  assert.ok(Math.abs(latOfTileY(cell.y) - 20) < 0.01);
  assert.ok(Math.abs(cell.x0 * 360 - 180 - 10) < 1e-9 && Math.abs(cell.x1 * 360 - 180 - 10.4) < 1e-9);
  assert.ok(Math.abs(latOfTileY(cell.y0) - 20.1) < 1e-9 && Math.abs(latOfTileY(cell.y1) - 19.9) < 1e-9);
  assert.equal(cell.first, 0);
});

test("average bubbles skip missing readings and weigh by the readings they have", () => {
  const rows = [[5, 5, 10], [5.01, 5, 20], [5.02, 5, null], [80, -10, null]];
  const lv = bubbleLevel(bubbleTree(rows, true), 6);
  assert.equal(lv.cells.length, 1); // the square with no readings has no bubble
  const [cell] = lv.cells;
  assert.equal(cell.n, 3);
  assert.equal(cell.m, 2);
  assert.equal(cell.weight, 2);
  assert.equal(cell.mean, 15);
  assert.equal(cell.low, 10);
  assert.equal(cell.high, 20);
  const plan = { average: true, low: 0, high: 30 };
  assert.ok(Math.abs(bubbleTone(cell, lv.ref, plan) - (0.12 + 0.88 * 0.5)) < 1e-9);
});

test("bubble area grows with the count, the biggest fill their square, and lone points stay dots", () => {
  const most = BUBBLE.fill * BUBBLE.target;
  assert.equal(bubbleRadius(5000, 400), most);
  assert.ok(bubbleRadius(100, 400) < bubbleRadius(400, 400));
  // Area, not radius, follows the count.
  assert.ok(Math.abs(bubbleRadius(100, 400) ** 2 * 4 - bubbleRadius(400, 400) ** 2) < 1e-6);
  assert.ok(bubbleRadius(1, 1) <= BUBBLE.dot);
  assert.ok(bubbleRadius(1, 1e6) >= BUBBLE.min);
  // Counts colour on a log scale that never runs past the end of the ramp.
  assert.ok(bubbleTone({ n: 1 }, 400) < bubbleTone({ n: 300 }, 400));
  assert.ok(bubbleTone({ n: 1e6 }, 400) <= 1);
});

test("the bubble step follows the zoom and holds steady near a boundary", () => {
  const at = (level, lat = 0) => squareMeters(level, lat) / BUBBLE.target; // metres per pixel that make `level` exact
  assert.equal(bubbleStep(at(6)), 6);
  assert.equal(bubbleStep(at(13)), 13);
  // Halfway to the next step it stays put; well past it, it moves.
  assert.equal(bubbleStep(at(6.55), 6), 6);
  assert.equal(bubbleStep(at(6.55), 7), 7);
  assert.equal(bubbleStep(at(6.85), 6), 7);
  assert.equal(bubbleStep(at(40)), BUBBLE.maxLevel);
  assert.equal(bubbleStep(1e9), 1);
});

test("joined bubbles never touch, anywhere on the globe, and lose no point", () => {
  let seed = 11;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  // Everywhere, with a crowd in the far north and one on both sides of the date line.
  const rows = Array.from({ length: 6000 }, (_, i) => i % 3 === 0 ? [rnd() * 360 - 180, rnd() * 160 - 80]
    : i % 3 === 1 ? [10 + rnd() * 30, 60 + rnd() * 20] : [((178 + rnd() * 4 + 180) % 360) - 180, -20 + rnd() * 6]);
  const tree = bubbleTree(rows);
  const seat = (cell) => {
    const lat = latOfTileY(cell.y) * Math.PI / 180, lon = cell.x * 2 * Math.PI;
    return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)].map((v) => v * 6378137);
  };
  for (const level of [3, 4, 6, 9]) {
    const raw = bubbleLevel(tree, level);
    const radius = (cell) => bubbleRadius(cell.weight, raw.ref, countRadius(countLabel(cell.n)));
    const { cells, map } = bubbleJoin(raw, radius);
    assert.equal(cells.reduce((sum, cell) => sum + cell.n, 0), rows.length);
    assert.equal(cells.reduce((sum, cell) => sum + bubblePoints(tree, cell).length, 0), rows.length);
    assert.ok(cells.length < raw.cells.length && raw.cells.reduce((sum, cell) => sum + cell.n, 0) === rows.length, "the step itself is untouched");
    assert.equal(map.size, raw.map.size, "every square still finds its bubble");
    for (const cell of cells) assert.ok(cell.x >= 0 && cell.x < 1);
    const places = cells.map(seat);
    for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) {
      const gap = Math.hypot(places[i][0] - places[j][0], places[i][1] - places[j][1], places[i][2] - places[j][2]) / bubbleMeters(level);
      assert.ok(gap >= BUBBLE.close * (radius(cells[i]) + radius(cells[j])) - 1e-6, `level ${level}: ${gap}`);
    }
  }
});

test("bubbles of two layers in one place step aside instead of stacking", () => {
  const near = (a, b) => Math.hypot((a.lon - b.lon) * Math.cos(50 * Math.PI / 180), a.lat - b.lat) * 111195;
  const [big, small, far] = bubbleSeats([{ lon: 10, lat: 50, r: 5e4 }, { lon: 10.01, lat: 50, r: 3e4 }, { lon: 40, lat: 0, r: 3e4 }], 1e4);
  assert.deepEqual([big.lon, big.lat, big.moved], [10, 50, false], "the biggest stays");
  assert.deepEqual([far.lon, far.lat, far.moved], [40, 0, false]);
  assert.ok(small.moved && !small.tight);
  assert.ok(Math.abs(near(big, small) - BUBBLE.close * 8e4) < 4e3, near(big, small));
  // Ringed in on every side, it becomes a dot on the rim, clear of the number in the middle.
  const ring = Array.from({ length: 6 }, (_, i) => ({ lon: 10 + (0.85 * 1e5 / 111195 * Math.cos(i * Math.PI / 3)) / Math.cos(50 * Math.PI / 180),
    lat: 50 + 0.85 * 1e5 / 111195 * Math.sin(i * Math.PI / 3), r: 5e4 }));
  const crowded = bubbleSeats([{ lon: 10, lat: 50, r: 5.1e4 }, ...ring, { lon: 10, lat: 50, r: 3e4 }], 1e4);
  assert.ok(crowded.at(-1).tight);
  assert.ok(near({ lon: 10, lat: 50 }, crowded.at(-1)) > 4e4);
  assert.deepEqual(bubbleSeats([], 1), []);
});

test("a small cluster opens into its own points", () => {
  const rows = [[10, 20], [10.2, 20.1], [10.4, 19.9], [-60, -30]];
  const tree = bubbleTree(rows);
  const cell = bubbleLevel(tree, 3).cells.find((item) => item.n === 3);
  const points = bubblePoints(tree, cell);
  assert.deepEqual(points.map((point) => point.first).sort(), [0, 1, 2]);
  for (const point of points) {
    assert.equal(point.n, 1);
    assert.equal(point.ix, cell.ix); // same square, so a split still finds its parent
    assert.equal(point.iy, cell.iy);
    assert.ok(Math.abs(point.x * 360 - 180 - rows[point.first][0]) < 1e-9);
    assert.ok(Math.abs(latOfTileY(point.y) - rows[point.first][1]) < 1e-9);
  }
});

test("a cluster is never too small for its count, nor bigger than its square", () => {
  for (const n of [2, 42, 480, 9999, 125000]) {
    const text = countLabel(n), least = countRadius(text);
    assert.ok(bubbleRadius(n, 1e6, least) >= least, text);
    assert.ok(least <= BUBBLE.fill * BUBBLE.target, text);
  }
  assert.equal(bubbleRadius(1, 1e6), BUBBLE.min);
});

test("a cluster takes a kind's colour only when most of its points share it", () => {
  assert.equal(mainKind(new Map([["wind", 6], ["solar", 4]]), 10), "wind");
  assert.equal(mainKind(new Map([["wind", 4], ["solar", 3], ["gas", 3]]), 10), null);
  assert.equal(mainKind(new Map([[null, 9], ["gas", 1]]), 10), null);
});
