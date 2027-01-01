// Pure logic behind the national 3D buildings, lidar terrain, Open Buildings heights, NDW speeds and the
// AIS replay. The outlines come from the server's own config (tests/js/national-areas.json is written from
// app/services/globe.py by tests/test_data_sources.py, which fails if the two drift apart).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inRing, meshCovers, modelHealth } from "../../app/views/static/earth/coverage.js";
import { inLidar, LIDAR_AREAS, TerrariumTerrainProvider, upsample } from "../../app/views/static/earth/terrain.js";
import { heightSampler } from "../../app/views/static/earth/buildings.js";
import { matchSensors, nearNetherlands } from "../../app/views/static/earth/traffic.js";
import { shipAt, SHIP_FILES } from "../../app/views/static/earth/aisreplay.js";

const AREAS = JSON.parse(readFileSync(new URL("./national-areas.json", import.meta.url)));
const RAD = Math.PI / 180;

test("national outlines hold their cities and leave the neighbours out", () => {
  const japan = { area: AREAS.JAPAN }, netherlands = { area: AREAS.NETHERLANDS }, swiss = { area: AREAS.SWITZERLAND };
  assert.ok(meshCovers(japan, { lon: 139.69, lat: 35.69 }), "Tokyo");
  assert.ok(meshCovers(japan, { lon: 141.35, lat: 43.06 }), "Sapporo");
  assert.ok(meshCovers(japan, { lon: 127.68, lat: 26.21 }), "Naha");
  assert.ok(!meshCovers(japan, { lon: 129.07, lat: 35.18 }), "Busan is Korea");
  assert.ok(meshCovers(netherlands, { lon: 4.48, lat: 51.92 }), "Rotterdam");
  assert.ok(meshCovers(netherlands, { lon: 6.57, lat: 53.22 }), "Groningen");
  assert.ok(!meshCovers(netherlands, { lon: 4.40, lat: 51.22 }), "Antwerp is Belgium");
  assert.ok(!meshCovers(netherlands, { lon: 6.96, lat: 50.94 }), "Cologne is Germany");
  assert.ok(meshCovers(swiss, { lon: 8.54, lat: 47.38 }), "Zürich");
  assert.ok(meshCovers(swiss, { lon: 6.14, lat: 46.2 }), "Geneva");
  assert.ok(!meshCovers(swiss, { lon: 9.08, lat: 45.81 }), "Como is Italy");
  assert.ok(!meshCovers(swiss, { lon: 7.34, lat: 47.75 }), "Mulhouse is France");
});

test("a city mesh without an outline covers about 35 km around its centre", () => {
  const lyon = { latitude: 45.763, longitude: 4.829 };
  assert.ok(meshCovers(lyon, { lon: 4.9, lat: 45.8 }));
  assert.ok(!meshCovers(lyon, { lon: 5.5, lat: 45.8 }));
  assert.ok(inRing([[0, 0], [1, 0], [1, 1], [0, 1]], 0.5, 0.5));
  assert.ok(!inRing([[0, 0], [1, 0], [1, 1], [0, 1]], 1.5, 0.5));
});

test("a 3D model is given up when its tiles keep failing, not for a gap", () => {
  const refused = modelHealth();
  for (let i = 0; i < 7; i++) assert.ok(!refused.failed());
  assert.ok(refused.failed(), "eight refusals and nothing drawn");

  const small = modelHealth();
  assert.ok(!small.finished(), "nothing asked for yet");
  small.loaded(false); // an index of more tiles is not a building
  small.failed();
  assert.ok(small.finished(), "its only tile failed");

  const gap = modelHealth();
  gap.loaded(true);
  for (let i = 0; i < 29; i++) assert.ok(!gap.failed());
  assert.ok(!gap.finished());
  gap.loaded(true);
  for (let i = 0; i < 29; i++) assert.ok(!gap.failed(), "a tile that loads starts the count again");
  assert.ok(gap.failed(), "a model that stops answering halfway");
});

test("lidar levels are offered only over the US and New Zealand", () => {
  const rect = (w, s, e, n) => ({ west: w * RAD, south: s * RAD, east: e * RAD, north: n * RAD });
  assert.ok(inLidar(rect(-119.6, 37.7, -119.5, 37.8)), "Yosemite");
  assert.ok(inLidar(rect(174.7, -41.3, 174.8, -41.2)), "Wellington");
  assert.ok(!inLidar(rect(2.3, 48.8, 2.4, 48.9)), "Paris");
  assert.equal(LIDAR_AREAS.length, 5);
});

test("the height sampler reads decimetres and looks around a courtyard", () => {
  const grid = new Uint16Array(256 * 256);
  const x = 8000, y = 7000, n = 2 ** 14;
  // The centre pixel of the tile holds a 23.5 m building; its neighbour 40 m.
  grid[128 * 256 + 128] = 235;
  grid[128 * 256 + 140] = 400;
  const lonOf = (px) => ((x + px / 256) / n) * 360 - 180;
  const latOf = (py) => Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / 256)) / n))) / RAD;
  const at = heightSampler(grid, x, y);
  assert.equal(at(lonOf(128.5), latOf(128.5)), 23.5);
  assert.equal(at(lonOf(139.5), latOf(128.5)), 40, "an empty centre takes the tallest neighbour");
  assert.equal(at(lonOf(60.5), latOf(60.5)), 0);
  assert.equal(at(lonOf(-10), latOf(10)), 0, "outside the tile");
});

test("NDW sensors give one-way carriageways their own direction's speed", () => {
  const road = (coords, oneway, cls = "motorway") => ({ cls, oneway, coords: Float64Array.from(coords),
    midLon: (coords[0] + coords.at(-2)) / 2, midLat: (coords[1] + coords.at(-1)) / 2, level: null });
  // Two carriageways 30 m apart running east and west, and a minor street.
  const eastbound = road([4.900, 52.3700, 4.910, 52.3700], 1);
  const westbound = road([4.910, 52.3703, 4.900, 52.3703], 1);
  const street = road([4.905, 52.3800, 4.906, 52.3800], 0, "minor");
  const sensors = [[4.905, 52.37001, 90, 45, 1800], [4.905, 52.37029, 270, 110, 2200], [4.9055, 52.3800, 90, 12, 50]];
  assert.equal(matchSensors([eastbound, westbound, street], sensors), 2);
  assert.equal(eastbound.sensor[3], 45);
  assert.equal(westbound.sensor[3], 110);
  assert.ok(Math.abs(eastbound.level - 45 / 110) < 1e-9);
  assert.equal(street.level, null, "minor streets are left to the simulation");
  // A refresh without sensors hands the roads back to the simulation.
  matchSensors([eastbound, westbound], []);
  assert.equal(eastbound.level, null);
  assert.equal(eastbound.sensor, null);
});

test("roads TomTom already timed keep TomTom's speed", () => {
  const line = { cls: "primary", oneway: 0, coords: Float64Array.from([4.9, 52.37, 4.901, 52.37]), midLon: 4.9005, midLat: 52.37, level: 0.5 };
  assert.equal(matchSensors([line], [[4.9005, 52.37, null, 20, 100]]), 0);
  assert.equal(line.level, 0.5);
});

test("nearNetherlands spots boxes over the Dutch sensors only", () => {
  assert.ok(nearNetherlands(["4.8", "52.3", "5.0", "52.4"]));
  assert.ok(!nearNetherlands(["2.2", "48.8", "2.4", "48.9"]));
});

test("ship replay interpolates between fixes and does not bridge long silences", () => {
  const track = [[0, -95, 29, 10, 90], [60, -94.99, 29, 10, 90], [3000, -94.5, 29.2, 8, 45]];
  const [lon, lat, , , index] = shipAt(track, 30);
  assert.ok(Math.abs(lon - -94.995) < 1e-9 && lat === 29 && index === 0);
  assert.equal(shipAt(track, -5), null);
  assert.equal(shipAt(track, 1500), null, "a 49-minute gap is not drawn as a straight line");
  assert.deepEqual(shipAt(track, 3000).slice(0, 2), [-94.5, 29.2]);
  assert.ok(SHIP_FILES.test("ais-2024.parquet") && SHIP_FILES.test("AIS_2024_01_01.zip") && !SHIP_FILES.test("route.gpx"));
});

test("a z16 tile falling back to z15 takes the right quarter of its parent, scaled up", () => {
  const parent = new Float32Array(256 * 256);
  for (let row = 0; row < 256; row++) for (let col = 0; col < 256; col++) parent[row * 256 + col] = row * 1000 + col;
  // Child (x odd, y even): the parent's top-right quarter.
  const child = upsample(parent, 3, 4, 1);
  const at = (row, col) => row * 1000 + col;
  assert.equal(child[2 * 256 + 2], at(0.75, 128.75), "heights are interpolated, so a slope does not become steps");
  assert.equal(child[2 * 256 + 3] - child[2 * 256 + 2], 0.5, "each parent pixel covers two child pixels");
  assert.equal(child[255 * 256 + 100], at(127.25, 177.75));
  assert.equal(child[2 * 256 + 255], at(0.75, 255), "clamped at the parent's edge");
});

test("neighbouring high-resolution terrain fallbacks share the decoded parent", async () => {
  const provider = Object.create(TerrariumTerrainProvider.prototype);
  let downloads = 0;
  Object.assign(provider, {
    _tiles: new Map(),
    _cacheLimit: 8,
    lidar: false,
    async _decode() {
      downloads++;
      return new Int16Array(256 * 256).fill(42);
    },
  });
  const [west, east] = await Promise.all([provider._source(16, 10, 12), provider._source(16, 11, 12)]);
  assert.equal(downloads, 1);
  assert.equal(west[0], 42);
  assert.equal(east.at(-1), 42);
});
