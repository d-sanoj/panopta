// The short description of a result from which an AI app chooses a picture.
import test from "node:test";
import assert from "node:assert/strict";
import { itemsOf } from "../../app/views/static/earth/globe-results.js";
import { profileOf } from "../../app/views/static/earth/profile.js";

const point = (title, lon, lat, properties = {}) => ({ type: "Feature", geometry: lon == null ? null : { type: "Point", coordinates: [lon, lat] }, properties: { title, ...properties } });
const profile = (features, result = {}, layer = "things") => profileOf({ items: itemsOf({ features }, layer), name: "Things", layer, result });

test("a profile says what the fields hold, with units, kinds and what is missing", () => {
  const rows = Array.from({ length: 100 }, (_, i) => point(`q${i}`, 140 + i / 100, 36, { Magnitude: 4 + (i % 30) / 10, "Depth (km)": i < 40 ? null : i, Network: i % 3 ? "us" : "jma", Felt: i % 2 === 0, "Event time": `2026-12-${String(1 + (i % 20)).padStart(2, "0")} 10:00 UTC`, url: "https://x", _observation_id: `o${i}`, Report: i < 90 ? null : "yes, a long one", People: i === 7 ? 5e6 : 10 + i }));
  const { fields, ...about } = profile(rows, { matched: 130, stale: true, fetched_at: "2026-12-25T00:00:00Z", coverage: { complete: false, reason: "One network is silent." } });
  assert.deepEqual(fields.magnitude, { type: "number", min: 4, max: 6.9, median: 5.3, missing: 0, skew: "even" });
  assert.deepEqual([fields.depth_km.unit, fields.depth_km.missing, fields.people.skew], ["km", 0.4, "few very large"]);
  assert.deepEqual(fields.network, { type: "text", missing: 0, kinds: 2, common: [["us", 66], ["jma", 34]] });
  assert.equal(fields.felt.type, "yes_no");
  assert.deepEqual([fields.event_time.type, about.timed], ["time", { field: "event_time", first: "2026-12-01T10:00:00Z", last: "2026-12-20T10:00:00Z" }]);
  assert.deepEqual(["url", "observation_id", "title"].filter((key) => key in fields), []);
  assert.deepEqual([about.count, about.shape, about.extent, about.above_ground, about.moving], [100, "points", "city", false, false]);
  assert.equal(about.warnings.length, 4);
  assert.match(about.warnings.join(" "), /last good reading.*One network is silent.*30 of 130 matches.*report \(90%\)/);
});

test("the extent goes over the date line and is the world only when it is", () => {
  const fiji = profile([point("a", 177, -18), point("b", -178, -17), point("c", 179, -19)]);
  assert.deepEqual([fiji.bbox, fiji.extent], [[177, -19, -178, -17], "country"]);
  assert.equal(profile([point("a", 2, 48), point("b", 2.001, 48)]).extent, "spot");
  const world = profile(Array.from({ length: 200 }, (_, i) => point(`w${i}`, i * 1.8 - 180, (i % 150) - 75)));
  assert.deepEqual([world.extent, world.bbox.length], ["world", 4]);
});

test("the ranking field, the first five and the crowds are found", () => {
  const rows = [...Array.from({ length: 60 }, (_, i) => point(`a${i}`, 179.9 + (i % 5) / 25 > 180 ? 179.9 + (i % 5) / 25 - 360 : 179.9 + (i % 5) / 25, 10, { Speed: i })), ...Array.from({ length: 20 }, (_, i) => point(`b${i}`, 20 + i / 100, 45, { Speed: -i }))];
  const near = profile(rows, { ranked_by: "speed", order: "asc" });
  assert.deepEqual([near.top_by, near.top[0], near.top.length], ["speed", ["b19", -19], 5]);
  assert.deepEqual(profile(rows).top[0], ["a59", 59]);
  assert.deepEqual(near.clusters.map((one) => one.count), [60, 20]);
  assert.ok(Math.abs(Math.abs(near.clusters[0].lon) - 180) < 0.2);
});

test("lines, areas, grids, tables and what flies are told apart", () => {
  const line = { type: "Feature", geometry: { type: "LineString", coordinates: [[170, 0], [-170, 5]] }, properties: { title: "Cable" } }, area = { type: "Feature", geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }, properties: { title: "Area" } };
  assert.deepEqual([profile([line]).shape, profile([line]).bbox, profile([area]).shape, profile([line, area]).shape], ["lines", [170, 0, -170, 5], "areas", "mixed"]);
  assert.deepEqual([profile([point("t", null, null, { n: 1 })]).shape, profile([point("t", null, null, { n: 1 })]).extent], ["table", null]);
  assert.equal(profile([point("g", 0, 0, { _grid: { west: 0, south: 0, east: 5, north: 5, width: 2, height: 2, values: [1, 2, 3, 4] } })]).shape, "grid");
  const planes = profile([point("p", 0, 0, { "ICAO address": "abc123" }), point("p2", 1, 0, { "ICAO address": "abc124" })]);
  assert.deepEqual([planes.above_ground, planes.moving, profile([point("s", 0, 0, { MMSI: 5 })]).above_ground, profile([point("s", 0, 0, { MMSI: 5 })]).moving], [true, true, false, true]);
  assert.equal(profileOf({ rows: [{ title: "x", lon: 0, lat: 0, height: 9000 }] }).above_ground, true);
});

test("nothing, or nothing useful, is no trouble", () => {
  for (const given of [undefined, {}, { items: [] }, { rows: [{}], result: null }, { rows: [{ title: null, lon: NaN, lat: 1, odd: { a: 1 }, none: null, v: NaN }] }]) { const made = profileOf(given); assert.deepEqual([made.shape, made.bbox, made.top, made.clusters, made.timed], ["table", null, [], [], null]); }
  assert.equal(Object.keys(profileOf({ rows: [Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}`, i]))] }).fields).length, 24);
});

test("25,000 rows take a moment", () => {
  const items = itemsOf({ features: Array.from({ length: 25000 }, (_, i) => point(`t${i}`, (i * 7.7) % 360 - 180, (i * 3.3) % 170 - 85, { Power: (i * 31) % 997, "Brightness (K)": 300 + (i % 50), Kind: `k${i % 40}`, Detected: "2026-12-24 00:49 UTC", Country: `c${i % 190}`, Note: `n${i}` })) }, "x");
  const times = Array.from({ length: 5 }, () => { const from = performance.now(); profileOf({ items }); return performance.now() - from; }).sort((a, b) => a - b);
  assert.ok(times[2] < 50, `${times[2]} ms`);
});
