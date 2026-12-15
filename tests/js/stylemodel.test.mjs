// Drawing styles (stylemodel.js): which styles a layer offers, reading values, and the binning behind
// clusters, hexagons and heat maps.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AGGREGATE, PLANS, STYLE_NAMES, cellSize, clusterGrid, countLabel, findValueKey, heatImage, hexCorners, hexbin,
  latOfY, mercY, normalize, planFor, rampAt, rampStops, stylesFor, timeOf, valueKey, valueOf,
} from "../../app/views/static/earth/stylemodel.js";
import { runQuery } from "../../app/views/static/earth/analyst.js";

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

test("analyst calculations distinguish measurements, bearings, counts and additive quantities", () => {
  const rows = [350, 10].map((bearing, i) => ({ properties: {
    "Air (°C)": i * 20, "Wind direction (°)": bearing, "Bikes free": i + 2,
  } }));
  const aggregate = (op, field) => runQuery(rows, { aggregate: { op, field } }).aggregate;
  assert.deepEqual(aggregate("sum", "Air (°C)"), { op: "avg", field: "Air (°C)", value: 10, count: 2 });
  assert.equal(aggregate("avg", "Wind direction").value, 0);
  assert.equal(aggregate("count").value, 2);
  assert.equal(aggregate("sum", "Bikes free").value, 5);
});
