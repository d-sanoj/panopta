// Layer bookkeeping (layermodel.js): where imagery goes in the stack, when tiles really change, when a
// refresh needs a redraw, and which icons are in view.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BANDS, buildGrid, featureSignature, indicesInView, insertionIndex, isLive, isTimed, nextTileChange,
  placeImagery, rankOf, tileUrl,
} from "../../app/views/static/earth/layermodel.js";

// A stand-in for Cesium's ImageryLayerCollection: an ordered list with add(layer, index).
function stack(...names) {
  const items = names.map((name) => ({ name }));
  return {
    items,
    get length() { return items.length; },
    get(i) { return items[i]; },
    add(layer, index = items.length) { items.splice(index, 0, layer); },
    names() { return items.map((item) => item.name); },
  };
}

test("overlays go above the basemaps and dated imagery between them", () => {
  const layers = stack("preview", "esri-near", "esri-far");
  placeImagery(layers, { name: "radar" }, BANDS.overlay, 0.2);
  placeImagery(layers, { name: "wayback" }, BANDS.dated);
  assert.deepEqual(layers.names(), ["preview", "esri-near", "esri-far", "wayback", "radar"]);
});

test("a basemap switch (untagged layers at index 1) stays under everything banded", () => {
  const layers = stack("preview");
  placeImagery(layers, { name: "radar" }, BANDS.overlay);
  layers.add({ name: "new-base" }, 1);
  assert.deepEqual(layers.names(), ["preview", "new-base", "radar"]);
});

test("overlays keep catalog order whatever order they are turned on in", () => {
  const layers = stack("preview", "base");
  placeImagery(layers, { name: "third" }, BANDS.overlay, rankOf(2, 3));
  placeImagery(layers, { name: "first" }, BANDS.overlay, rankOf(0, 3));
  placeImagery(layers, { name: "second" }, BANDS.overlay, rankOf(1, 3));
  assert.deepEqual(layers.names(), ["preview", "base", "first", "second", "third"]);
});

test("a refreshed overlay goes back to its own place, not to the top", () => {
  const layers = stack("preview", "base");
  const radar = placeImagery(layers, { name: "radar" }, BANDS.overlay, rankOf(0, 3));
  placeImagery(layers, { name: "seamarks" }, BANDS.overlay, rankOf(2, 3));
  layers.items.splice(layers.items.indexOf(radar), 1);
  placeImagery(layers, { name: "radar-2" }, BANDS.overlay, rankOf(0, 3));
  assert.deepEqual(layers.names(), ["preview", "base", "radar-2", "seamarks"]);
});

test("a new frame of the same layer lands just above the outgoing one", () => {
  const layers = stack("base");
  placeImagery(layers, { name: "frame-1" }, BANDS.overlay, 0.5);
  placeImagery(layers, { name: "field" }, BANDS.field);
  placeImagery(layers, { name: "frame-2" }, BANDS.overlay, 0.5);
  assert.deepEqual(layers.names(), ["base", "frame-1", "frame-2", "field"]);
});

test("insertionIndex and rankOf handle edges", () => {
  assert.equal(insertionIndex([], BANDS.overlay), 0);
  assert.equal(insertionIndex([0, 0, 30], 20), 2);
  assert.equal(rankOf(-1, 5), 0);
  assert.equal(rankOf(3, 0), 0);
  assert.ok(rankOf(99, 100) < 1);
});

const nowcoast = { mode: "tiles", refresh: 600, tiles: ["https://nowcoast.noaa.gov/geoserver/x?LAYERS=a"] };
const seamarks = { mode: "tiles", refresh: 300, tiles: ["https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png"] };
const radar = { mode: "tiles", refresh: 300, tiles: ["/api/v1/tiles/rainviewer/{z}/{x}/{y}.png"] };
const worldpop = { mode: "tiles", refresh: 86400, tiles: ["/api/v1/tiles/worldpop/{z}/{x}/{y}.png"] };

test("only changing tiles count as live", () => {
  assert.equal(isLive(nowcoast), true);
  assert.equal(isLive(radar), true);
  assert.equal(isLive(seamarks), false);
  assert.equal(isLive(worldpop), false);
  assert.equal(isTimed(nowcoast), true);
  assert.equal(isTimed(radar), false);
  assert.equal(isLive({ mode: "data" }), false);
});

test("a fixed overlay keeps one URL across refresh periods", () => {
  const a = tileUrl(seamarks, seamarks.tiles[0], { now: 1_000_000_000_000 });
  const b = tileUrl(seamarks, seamarks.tiles[0], { now: 1_000_000_000_000 + 3_600_000 });
  assert.equal(a, b);
  assert.equal(a, "https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png");
});

test("a live proxy gets a new URL each refresh period, and the same one within it", () => {
  const t = 1_000_000_200_000;
  const a = tileUrl(radar, radar.tiles[0], { now: t, origin: "http://host" });
  assert.match(a, /^http:\/\/host\/api\/v1\/tiles\/rainviewer\/\{z\}\/\{x\}\/\{y\}\.png\?_v=\d+$/);
  assert.equal(tileUrl(radar, radar.tiles[0], { now: t + 1000, origin: "http://host" }), a);
  assert.notEqual(tileUrl(radar, radar.tiles[0], { now: t + 300_000, origin: "http://host" }), a);
});

test("nowCOAST uses the timeline frame when one is picked", () => {
  const url = tileUrl(nowcoast, nowcoast.tiles[0], { now: 0, tileTime: "2026-12-13T10:00:00Z" });
  assert.ok(url.endsWith("&TIME=2026-12-13T10%3A00%3A00Z"));
  assert.match(tileUrl(nowcoast, nowcoast.tiles[0], { now: 0 }), /&_refresh=0$/);
});

test("tile templates get Cesium's placeholders and the imagery day", () => {
  const url = tileUrl({ mode: "tiles", refresh: 86400 }, "https://x/{imagery-date}/{z}/{-y}?bbox={bbox-epsg-3857}", { now: Date.UTC(2026, 11, 13) });
  assert.equal(url, "https://x/2026-12-11/{z}/{reverseY}?bbox={westProjected},{southProjected},{eastProjected},{northProjected}");
});

test("tile layers wake when their URL can next change, never in under a minute", () => {
  const t = Date.UTC(2026, 11, 13, 12, 0, 10);
  assert.ok(nextTileChange(radar, t) <= 300_000 && nextTileChange(radar, t) >= 60_000);
  const fixed = nextTileChange(seamarks, t);
  assert.ok(fixed >= 11.9 * 3600_000 && fixed <= 12.1 * 3600_000, `${fixed}`);
  assert.equal(nextTileChange({ ...radar, refresh: 1 }, 0), 60_250);
});

const quake = (mag, status = "reviewed") => ({ type: "Feature", geometry: { type: "Point", coordinates: [10.5, 45.25] }, properties: { title: "M quake", mag, status } });

test("the signature changes when any property changes", () => {
  assert.equal(featureSignature([quake(5)]), featureSignature([quake(5)]));
  assert.notEqual(featureSignature([quake(5)]), featureSignature([quake(5.1)]));
  assert.notEqual(featureSignature([quake(5)]), featureSignature([quake(5, "automatic")]));
  const tinted = quake(5);
  tinted.properties._tint = "#ff0000";
  assert.notEqual(featureSignature([quake(5)]), featureSignature([tinted]));
});

test("the signature sees shapes that only change at their far end or in length", () => {
  const line = (coords) => ({ geometry: { type: "LineString", coordinates: coords }, properties: {} });
  const base = featureSignature([line([[0, 0], [1, 1]])]);
  assert.notEqual(base, featureSignature([line([[0, 0], [1, 2]])]));
  assert.notEqual(base, featureSignature([line([[0, 0], [0.5, 0.5], [1, 1]])]));
  assert.notEqual(featureSignature([]), featureSignature([line([[0, 0], [1, 1]])]));
});

test("the signature copes with missing geometry and nested values", () => {
  const odd = [{}, { geometry: null, properties: { list: [1, 2], nested: { a: 1 }, none: null } }];
  assert.equal(typeof featureSignature(odd), "number");
  assert.notEqual(featureSignature(odd), featureSignature([{}, { geometry: null, properties: { list: [1, 3] } }]));
});

test("the grid finds points in view and skips the rest", () => {
  const positions = [[10.2, 45.1], [10.8, 45.9], [-73.9, 40.7], [179.5, 0], [-179.5, 0.5], [Number.NaN, 0], null];
  const grid = buildGrid(positions, 1);
  assert.deepEqual(indicesInView(grid, { west: 10, south: 45, east: 11, north: 46 }).sort(), [0, 1]);
  assert.deepEqual(indicesInView(grid, { west: -74.5, south: 40, east: -73, north: 41 }), [2]);
  // Across the antimeridian.
  assert.deepEqual(indicesInView(grid, { west: 179, south: -1, east: -179, north: 1 }).sort(), [3, 4]);
  assert.deepEqual(indicesInView(grid, { west: 0, south: -10, east: 5, north: -5 }), []);
  assert.deepEqual(indicesInView(null, { west: 0, south: 0, east: 1, north: 1 }), []);
});

test("a wide view walks the points instead of every empty cell", () => {
  const grid = buildGrid([[0, 0], [100, 50]], 0.01);
  assert.deepEqual(indicesInView(grid, { west: -180, south: -85, east: 180, north: 85 }).sort(), [0, 1]);
  assert.deepEqual(indicesInView(grid, { west: -10, south: -10, east: 10, north: 10 }), [0]);
});

test("a 20,000-point grid answers a city-sized view quickly", () => {
  const positions = Array.from({ length: 20000 }, (_, i) => [((i * 37) % 360) - 180, ((i * 11) % 170) - 85]);
  const grid = buildGrid(positions, 1);
  const start = performance.now();
  for (let i = 0; i < 200; i++) indicesInView(grid, { west: 10, south: 45, east: 10.4, north: 45.3 });
  assert.ok(performance.now() - start < 200);
});


test("archive dates request the selected imagery day and supported forest year", () => {
  const layer = { mode: "tiles", refresh: 86400 };
  assert.equal(tileUrl(layer, "https://example.com/{archive-date}/{z}", { archiveDay: "2021-03-20" }),
    "https://example.com/2021-03-20/{z}");
  const forest = "https://example.com/{z}?density=30{archive-year}";
  assert.equal(tileUrl(layer, forest, { archiveDay: "2021-03-20" }),
    "https://example.com/{z}?density=30&start_year=2021&end_year=2021");
  assert.equal(tileUrl(layer, forest, { archiveDay: "2026-12-13" }), "https://example.com/{z}?density=30");
});
