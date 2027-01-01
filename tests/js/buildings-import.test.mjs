// Generated building facades and landmark parts (buildings.js), and file import (geoimport.js): format
// detection, KMZ archives, GeoJSON checks and bounds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { buildingParts, facadeStyle, landmarkParts, refineHeight, roofKind, withoutCovered } from "../../app/views/static/earth/buildings.js";
import { estimateHeights, footingsOf, footprintGround, gridSampler, groundsOf, groundsOn, meshOf, uvOf } from "../../app/views/static/earth/building-mesh.js";
import { readMesh, STANDING_GRID, TileGround } from "../../app/views/static/earth/building-ground.js";
import { boundsOf, detectFormat, displayName, ImportError, MAX_FEATURES, readGeoJson, readZip } from "../../app/views/static/earth/geoimport.js";

test("zoom and pan never replace detailed foundations with coarser or noisy terrain", () => {
  const levels = new Uint8Array(2);
  let ground = refineHeight(levels, 0, 17, -31, -25);
  assert.equal(ground, -25);
  for (const [level, height] of [[14, -28], [17, -27], [18, -24.8], [19, undefined]]) {
    ground = refineHeight(levels, 0, level, ground, height);
    assert.equal(ground, -25);
  }
  assert.equal(refineHeight(levels, 1, 14, 0, 102), 102);
  assert.equal(refineHeight(levels, 0, 19, ground, -22), -22);
});

// A terrain tile as Cesium draws it: a square with a skirt hanging below its edge.
const RAD = Math.PI / 180;
function terrainTile(level, heightOf, { west = 0, south = 0, east = 0.02, north = 0.02 } = {}) {
  const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => [u, v, heightOf(u, v)]);
  const points = [...corners, ...corners.map(([u, v, h]) => [u, v, h - 500])];
  return { level, rectangle: { west: west * RAD, south: south * RAD, east: east * RAD, north: north * RAD }, data: {
    vertexArray: {}, terrainData: {}, renderedMesh: {
      vertices: points.flat(), indexCountWithoutSkirts: 6, indices: Uint16Array.from([0, 1, 2, 1, 3, 2, 0, 4, 5, 0, 5, 1]),
      encoding: { stride: 3, decodeHeight: (list, i) => list[i * 3 + 2],
        decodeTextureCoordinates: (list, i, out) => { out.x = list[i * 3]; out.y = list[i * 3 + 1]; return out; } },
    } } };
}
const cesium = { Cartesian2: class { x = 0; y = 0; } };
const area = { west: 0, south: 0, east: 0.02, north: 0.02 };

test("terrain is read on its surface up to the edge, never on the skirt below a house", () => {
  const under = new TileGround(area, Float64Array.from({ length: 4 }, () => 0));
  assert.ok(under.read([terrainTile(14, (u, v) => 10 + 20 * u + 40 * v)], cesium, { ms: 1000 }));
  const at = gridSampler(under.standing());
  for (const u of [0, 0.3, 1]) for (const row of [0, 0.6, 1]) {
    assert.ok(Math.abs(at(u, row) - (10 + 20 * u + 40 * (1 - row))) < 0.01, `${u}, ${row}`);
  }
});

test("a terrain mesh only fills the part of the grid it covers", () => {
  const seen = new Set();
  readMesh({ u: [0, 1, 0], v: [0, 0, 1], height: [1, 1, 1], indices: [0, 1, 2] },
    { u0: -0.5, du: 0.5, v0: 1.5, dv: -0.5, size: 4 }, (i, j) => seen.add(`${i},${j}`));
  assert.deepEqual([...seen].sort(), ["1,1", "1,2", "1,3", "2,2", "2,3", "3,3"]);
});

test("buildings stand on the higher of the drawn and the finest ground", () => {
  const under = new TileGround(area, Float64Array.from({ length: 4 }, () => 5));
  const middle = () => under.standing()[(STANDING_GRID / 2) * (STANDING_GRID + 1) + STANDING_GRID / 2];
  const draw = (tile) => { under.read([tile], cesium, { placed: true, ms: 1000 }); return middle(); };
  assert.equal(draw(terrainTile(17, () => 20)), 20);
  assert.equal(draw(terrainTile(14, () => 28)), 28, "rougher ground that stands higher lifts them while it is drawn");
  assert.equal(draw(terrainTile(14, () => 9)), 20, "rougher ground that lies lower does not pull them down");
  under.changed = false;
  draw(terrainTile(14, () => 9));
  assert.equal(under.changed, false, "the same ground again moves nothing");
  under.forget();
  assert.equal(draw(terrainTile(12, () => 3)), 3, "another terrain provider starts over");
});

test("rough terrain from a flight neither replaces measured heights nor lingers off screen", () => {
  const west = { west: 0, south: 0, east: 0.01, north: 0.02 };
  const under = new TileGround(area, Float64Array.from({ length: 4 }, () => 10), 11);
  const at = (u) => gridSampler(under.standing())(u, 0.5);
  under.read([terrainTile(3, () => 110)], cesium, { ms: 1000 });
  assert.equal(under.rough(4), 1, "new buildings wait: the ground on screen is 100 m off");
  under.read([terrainTile(14, () => 11, west)], cesium, { ms: 1000 });
  assert.ok(Math.abs(at(0.25) - 11) < 0.01);
  assert.ok(Math.abs(at(0.75) - 10) < 0.01, "the half that went off screen is back at its measured height");
  assert.equal(under.rough(4), 0);
  assert.equal(new TileGround(area, Float64Array.from({ length: 4 }, () => 10), 11).rough(4), 0, "nothing drawn, nothing to wait for");
});

test("every vertex names its building, and the parts of one building share its ground", async () => {
  const part = (id, west, more = {}) => ({ id, ring: [west, 0, west + 0.0002, 0, west + 0.0002, 0.0002, west, 0.0002],
    west, east: west + 0.0002, south: 0, north: 0.0002, uv: [west * 1000, 0.5], base: 0, height: 5, tint: 1, ...more });
  const parts = [part("a", 0), part("b", 0.001), part("a-top", 0.0001, { parentId: "a", base: 5, height: 8 })];
  const terrain = (lon) => 100 + lon * 1e4;
  const mesh = await meshOf(parts, () => 100, () => false, terrain);
  assert.deepEqual([...mesh.grounds], [...await groundsOf(parts, () => 100, terrain)]);
  assert.equal(mesh.grounds[0], mesh.grounds[2]);
  assert.ok(mesh.grounds[1] > mesh.grounds[0]);
  const { position, buildingFacts } = mesh.geometry.attributes;
  assert.equal(buildingFacts.values.length / 4, position.values.length / 3);
  for (let i = 0; i < buildingFacts.values.length / 4; i++) {
    const lon = Math.atan2(position.values[i * 3 + 1], position.values[i * 3]) / RAD;
    assert.equal(buildingFacts.values[i * 4] === 1, lon > 0.0009);
  }
});

test("the page reads the same ground under each building as the mesh was made with", async () => {
  const x = 8192, y = 8192;
  const parts = [[0.00002, 0.0005], [0.0031, 0.0012], [0.009, 0.0002]].map(([lon, lat], i) => {
    const ring = [lon, -lat - 0.0003, lon + 0.0004, -lat - 0.0003, lon + 0.0004, -lat, lon, -lat];
    return { id: `b${i}`, ring, west: lon, east: lon + 0.0004, south: -lat - 0.0003, north: -lat,
      uv: uvOf(x, y, lon + 0.0002, -lat - 0.00015), base: i === 2 ? 4 : 0, parentId: i ? "same" : undefined };
  });
  const heights = Float64Array.from({ length: 49 * 49 }, (_, i) => 100 + (i % 49) * 3 + Math.floor(i / 49) * 7 + (i % 5));
  const at = gridSampler(heights);
  const made = await groundsOf(parts, at, (lon, lat) => at(...uvOf(x, y, lon, lat)));
  const read = groundsOn(footingsOf(parts, x, y), heights);
  made.forEach((ground, i) => assert.ok(Math.abs(ground - read[i]) < 0.05, `${ground} against ${read[i]}`));
  assert.equal(read[1], read[2], "two parts of one building share their ground");
});

test("foundations keep level roofs above terrain and connect to the downhill grade", async () => {
  const ring = [0, 0, 0.0004, 0, 0.0004, 0.0004, 0, 0.0004];
  const base = { ring, west: 0, south: 0, east: 0.0004, north: 0.0004, uv: [0.5, 0.5], base: 0,
    height: 5, tint: 1, id: "house" };
  const terrain = lon => lon >= 0.0003 ? 115 : 100;
  const roofPart = { ...base, id: "upper", parentId: "house", base: 5, height: 8 };
  const mesh = await meshOf([base, roofPart], () => 100, () => false, terrain);
  const positions = mesh.geometry.attributes.position.values;
  const heights = [];
  for (let i = 0; i < positions.length; i += 3) {
    heights.push(Math.hypot(...positions.subarray(i, i + 3)) - 6378137);
  }
  const rounded = heights.map(Math.round);
  assert.equal(Math.min(...rounded), 92, "downhill foundation reaches well below grade");
  assert.ok(rounded.includes(107), "uphill foundation stays connected");
  assert.ok(heights.some(height => Math.abs(height - 120.6) < 0.01), "the full five metre height clears the uphill edge");
  assert.ok(Math.abs(Math.max(...heights) - 123.6) < 0.01, "the elevated part shares the parent's foundation datum");
});

test("every building is one colour: a vertex carries its building and its light, nothing else", async () => {
  const ring = [0, 0, 0.0004, 0, 0.0004, 0.0004, 0, 0.0004];
  const part = { ring, uv: [0.5, 0.5], base: 0, height: 12, tint: 1, style: 1, colour: "#28323c", roofColour: "#783c28" };
  const { geometry } = await meshOf([part], () => 0, () => false);
  assert.deepEqual(Object.keys(geometry.attributes), ["position", "buildingFacts"]);
  const facts = geometry.attributes.buildingFacts.values;
  const roof = Array.from(facts.slice(-16));
  assert.deepEqual(roof, [...roof.slice(0, 4), ...roof.slice(0, 4), ...roof.slice(0, 4), ...roof.slice(0, 4)]);
  assert.equal(roof[2], Math.round(1.04 / 1.3 * 255), "a flat roof gets the roof light");
  for (let i = 0; i < facts.length; i += 4) assert.deepEqual([facts[i], facts[i + 1], facts[i + 3]], [0, 0, 0]);
});

test("nearby flat roofs bevel with the original footprints and vertex count", async () => {
  const ring = [0, 0, 0.0004, 0, 0.0004, 0.0004, 0, 0.0004];
  const reverse = [0, 0, 0, 0.0004, 0.0004, 0.0004, 0.0004, 0];
  const part = { ring, uv: [0.5, 0.5], base: 0, height: 12, tint: 1,
    west: 0, south: 0, east: 0.0004, north: 0.0004 };
  const mesh = (parts, near) => meshOf(parts, () => 0, () => false, null, true, near);
  const near = { lon: 0, lat: 0 };
  for (const outline of [ring, reverse]) {
    const [plain, beveled] = await Promise.all([mesh([{ ...part, ring: outline }]), mesh([{ ...part, ring: outline }], near)]);
    assert.equal(beveled.geometry.attributes.position.values.length, plain.geometry.attributes.position.values.length);
    assert.equal(beveled.geometry.indices.length - plain.geometry.indices.length, 4 * 6);
    assert.deepEqual(beveled.footprints[0].ring, outline);
    assert.ok(beveled.geometry.indices.every(index => index < beveled.geometry.attributes.position.values.length / 3));
    const wallTop = beveled.geometry.attributes.position.values.subarray(6, 9);
    assert.ok(Math.abs(Math.hypot(...wallTop) - 6378137 - 11.55) < 0.01);
    const cap = beveled.geometry.attributes.position.values.subarray(-12, -9);
    assert.ok(cap[1] > 0.4 && cap[2] > 0.4, "the solid roof starts just inside the original corner");
  }
  const [plain, far, crowded] = await Promise.all([
    mesh([part]), mesh([part], { lon: 0.03, lat: 0 }), mesh(Array.from({ length: 70 }, () => ({ ...part })), near),
  ]);
  assert.equal(far.geometry.indices.length, plain.geometry.indices.length);
  assert.equal(crowded.geometry.indices.length - 70 * plain.geometry.indices.length, 64 * 4 * 6);
});

test("an interior terrain bump sets the floor height even when the center and corners are lower", () => {
  const ring = [0, 0, 0.0008, 0, 0.0008, 0.0008, 0, 0.0008];
  const building = { ring, west: 0, south: 0, east: 0.0008, north: 0.0008, base: 0 };
  const terrain = (lon, lat) => lon > 0.00019 && lon < 0.00022 && lat > 0.00019 && lat < 0.00022 ? 114 : 100;
  assert.equal(footprintGround(building, 100, terrain), 114.6);
});

test("terrain interpolation accepts both coarse and dense square grids", () => {
  const ground = gridSampler(Float64Array.from({length: 25}, (_, i) => Math.floor(i / 5) * 10 + i % 5));
  assert.equal(ground(0.125, 0.375), 15.5);
  assert.ok(Math.abs(ground(1, 1) - 44) < 1e-6);
});

test("facade styles from type, height and size", () => {
  assert.equal(facadeStyle("warehouse", 30, 100), 3);
  assert.equal(facadeStyle("cathedral", 60, 5000), 4);
  assert.equal(facadeStyle("apartments", 60, 900), 1);
  assert.equal(facadeStyle("office", 60, 900), 2);
  assert.equal(facadeStyle("office", 20, 900), 2);
  assert.equal(facadeStyle(null, 10, 6000), 3); // a big low unknown building reads as a shed
  assert.equal(facadeStyle("house", 6, 6000), 0);
  assert.equal(facadeStyle(undefined, 12, 300), 1);
  assert.equal(facadeStyle(undefined, 5, 300), 0);
});

test("roof shapes map to the ones the mesh builds", () => {
  assert.deepEqual(["Dome", "onion", "half dome", "gambrel", "Half-Hipped", "lean_to", "cone", "flat", null, "weird"].map(roofKind),
    ["dome", "onion", "dome", "gabled", "hipped", "skillion", "pyramid", "flat", "flat", "flat"]);
});

const square = (lon, lat, size) => [[lon, lat], [lon + size, lat], [lon + size, lat + size], [lon, lat + size]];

test("city tiles keep building parts, roof metadata and courtyards", async () => {
  const outline = [10, 10, 100, 10, 100, 100, 10, 100];
  const interior = [30, 30, 30, 80, 80, 80, 80, 30];
  const feature = (properties, rings = [outline]) => ({ properties, rings });
  const layers = {
    building: { features: [
      feature({ id: "complex", has_parts: true, "@name": "Library" }),
      feature({ id: "courtyard", num_floors: 2, roof_shape: "gabled", roof_height: 2, roof_direction: 0 }, [outline, interior]),
      feature({ id: "missing-parts", has_parts: true, height: 7 }),
    ] },
    building_part: { features: [
      feature({ id: "base", building_id: "complex", height: 12 }),
      feature({ id: "upper", building_id: "complex", min_height: 12, height: 28, roof_shape: "pyramidal", roof_height: 3 }),
      feature({ id: "below", building_id: "missing-parts", is_underground: true, height: 3 }),
    ] },
  };
  const result = await buildingParts(8192, 8192, layers, "overture", 4);
  assert.deepEqual(result.map(({ id }) => id), ["base", "upper", "courtyard", "missing-parts"]);
  assert.equal(result[1].name, "Library");
  assert.equal(result[1].base, 12);
  assert.equal(result[1].height, 28);
  assert.equal(result[1].roof.kind, "pyramid");
  assert.equal(result[2].holes.length, 1);
  assert.equal(result[2].roof.direction, 0);
  assert.equal(result[2].heightSource, "Floor count");
  assert.equal(result[2].measured, false);
});

test("the street map's five-metre filler is not taken for a height", async () => {
  const ring = [20, 20, 42, 20, 42, 36, 20, 36];
  const feature = (properties, id) => ({ id, properties, rings: [ring] });
  const [mapped, floors, filler] = await buildingParts(8192, 8192, {
    building: { features: [
      feature({ render_height: 21, render_min_height: 4, roof_shape: "gabled" }, 1374251282),
      feature({ num_floors: 3, min_floor: 2 }, 1374251280),
      feature({ hide_3d: true, render_height: 7 }),
      feature({ render_height: 0 }),
      feature({ render_height: 5 }, 1374251292),
    ] },
    building_part: { features: [feature({ render_height: 30 })] },
  }, "osm", 0, () => false);
  assert.deepEqual([mapped.base, mapped.height, mapped.roof.kind, mapped.measured, mapped.guess], [4, 21, "gabled", true, null]);
  assert.deepEqual([floors.base, floors.heightSource, floors.measured, floors.guess], [0, "Floor count", false, null]);
  assert.ok(Math.abs(floors.height - 9.6) < 1e-9);
  assert.deepEqual([filler.measured, filler.heightSource, filler.guess.type], [false, null, undefined]);
  assert.equal(mapped.osmId, "way/137425128");
  assert.equal(floors.osmId, null);
});

test("heights for unmeasured buildings: satellite over the footprint, then like-sized neighbours, then a guess", () => {
  const x = 8192, y = 8192, n = 2 ** 14;
  const lonOf = px => (x + px / 256) / n * 360 - 180;
  const latOf = py => Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + py / 256) / n))) * 180 / Math.PI;
  const box = (px, py, cells, more) => {
    const west = lonOf(px), east = lonOf(px + cells), north = latOf(py), south = latOf(py + cells);
    return { ring: [west, south, east, south, east, north, west, north], west, east, south, north, base: 0, tint: 2,
      uv: [(px + cells / 2) / 256, (py + cells / 2) / 256], ...more };
  };
  const guess = area => ({ guess: { type: undefined, area, roofHeight: 0 }, height: 5 });
  const grid = new Uint16Array(256 * 256);
  // A tower seen as 30 m over most of its cells, 8 m at its blurred edge.
  for (let py = 10; py < 14; py++) for (let px = 10; px < 14; px++) grid[py * 256 + px] = py === 10 ? 80 : 300;
  const tower = box(10, 10, 4, guess(1200));
  const unseen = box(100, 100, 1, guess(100));
  const [seen] = estimateHeights([tower], x, y, grid);
  assert.deepEqual([seen.height, seen.estimate], [30, true]);
  assert.match(seen.heightSource, /satellite/);
  // Ten like-sized buildings measured at 12 m make an unmeasured one about as tall, not the 5 m guess.
  const measured = Array.from({ length: 10 }, (_, i) => box(150 + i * 2, 150, 1, { height: 12, guess: null }));
  estimateHeights([...measured, unseen], x, y, null);
  assert.ok(unseen.height > 10 && unseen.height < 14, unseen.height);
  assert.match(unseen.heightSource, /nearby/);
  // Without them it is the guess by size, and running again gives the same.
  const alone = box(100, 100, 1, guess(100));
  estimateHeights([alone], x, y, null);
  const first = alone.height;
  estimateHeights([alone], x, y, null);
  assert.equal(alone.height, first);
  assert.equal(alone.heightSource, null);
});

test("inferred roofs keep building heights and respect mapped flat roofs", async () => {
  const ring = [20, 20, 42, 20, 42, 36, 20, 36];
  const feature = (id, properties) => ({ properties: { id, height: 7, ...properties }, rings: [ring] });
  const [home, flat, shop, tall] = await buildingParts(8192, 8192, { building: {
    extent: 4096,
    features: [
      feature("home", { subtype: "house" }),
      feature("flat", { subtype: "house", roof_shape: "flat" }),
      feature("shop", { class: "commercial" }),
      feature("tall", { subtype: "house", height: 17 }),
    ],
  } }, "overture", 4);
  assert.equal(home.height, 7);
  assert.equal(home.roof.inferred, true);
  assert.ok(["gabled", "hipped"].includes(home.roof.kind));
  assert.equal(flat.roof, null);
  assert.equal(shop.roof, null);
  assert.equal(tall.roof, null);
});

test("Overture buffers draw an intact footprint once and retain edge fragments", async () => {
  const feature = (id, west, east) => ({
    properties: { id, height: 7 }, rings: [[west, 100, east, 100, east, 145, west, 145]],
  });
  const parts = (x, features) => buildingParts(x, 8192, { building: { extent: 4096, features } }, "overture", 4);
  const left = await parts(8192, [feature("shared", 4090, 4130), feature("clipped", 3950, 4160)]);
  const right = await parts(8193, [
    feature("shared", -6, 34), feature("clipped", -64, 90), feature("buffer-only", -50, -10),
  ]);
  assert.deepEqual(left.map(({ id }) => id), ["clipped"]);
  assert.deepEqual(right.map(({ id }) => id), ["shared", "clipped"]);
});

test("landmark parts get sensible heights, styles and roofs", () => {
  const [dome, glass, plain] = landmarkParts(8186, 5448, [
    { id: 1, ring: square(0, 51, 0.0005), roof_shape: "dome", type: "church" },
    { id: 2, ring: square(0.01, 51, 0.0005), material: "Glass", height: 120, min_height: 3 },
    { id: 3, ring: square(0.02, 51, 0.0002), roof_shape: "flat", height: 1 },
    { id: 4, ring: [[0, 0], [1, NaN]] },
  ]);
  assert.equal(dome.style, 4);
  assert.ok(dome.roof.kind === "dome" && dome.roof.height > 10 && dome.height >= dome.roof.height + 2);
  assert.equal(glass.style, 2);
  assert.equal(glass.base, 3);
  assert.equal(glass.height, 120);
  assert.equal(glass.measured, true);
  assert.equal(plain.roof, null);
  assert.equal(plain.height, 2); // never lower than the base plus two metres
  assert.equal(landmarkParts(0, 0, null).length, 0);
});

test("footprints a landmark already draws are dropped", () => {
  const [mark] = landmarkParts(0, 0, [{ id: 1, ring: square(0, 51, 0.001), roof_shape: "dome" }]);
  const part = (lon, lat, size) => {
    const points = square(lon, lat, size);
    return { ring: points.flat(), west: lon, east: lon + size, south: lat, north: lat + size };
  };
  const same = part(0.0001, 51.0001, 0.0008);
  const shed = part(0.0004, 51.0004, 0.0001);  // inside the landmark: its mesh already covers it
  const block = part(-0.001, 50.999, 0.003);   // far bigger than the landmark it contains: kept
  const elsewhere = part(0.01, 51, 0.001);
  assert.deepEqual(withoutCovered([same, shed, block, elsewhere], [mark]), [block, elsewhere]);
  assert.deepEqual(withoutCovered([same], []), [same]);
});

test("file formats from names and first bytes", () => {
  const bytes = (text) => new TextEncoder().encode(text);
  assert.equal(detectFormat("track.GPX"), "gpx");
  assert.equal(detectFormat("a.geojson"), "geojson");
  assert.equal(detectFormat("data.json"), "geojson");
  assert.equal(detectFormat("upload", bytes('﻿  {"type":"FeatureCollection"}')), "geojson");
  assert.equal(detectFormat("upload", bytes('<?xml version="1.0"?><kml xmlns="x">')), "kml");
  assert.equal(detectFormat("upload", bytes("<gpx version='1.1'>")), "gpx");
  assert.equal(detectFormat("upload", Uint8Array.from([0x50, 0x4b, 0x03, 0x04])), "kmz");
  assert.equal(detectFormat("notes.txt", bytes("hello")), null);
  assert.equal(displayName("  route\u0007.kml "), "route.kml");
  assert.equal(displayName(""), "Imported file");
  assert.equal(displayName("x".repeat(80)).length, 58);
});

// A minimal zip archive: local headers, central directory and end record, stored or deflated.
function zip(files) {
  const parts = [], central = [];
  let offset = 0;
  for (const { name, text, method = 8, flags = 0 } of files) {
    const nameBytes = new TextEncoder().encode(name);
    const raw = new TextEncoder().encode(text ?? "");
    const data = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(6, flags, true); local.setUint16(8, method, true);
    local.setUint32(18, data.length, true); local.setUint32(22, raw.length, true); local.setUint16(26, nameBytes.length, true);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true); entry.setUint16(8, flags, true); entry.setUint16(10, method, true);
    entry.setUint32(20, data.length, true); entry.setUint32(24, raw.length, true); entry.setUint16(28, nameBytes.length, true);
    entry.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, data);
    central.push(new Uint8Array(entry.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const dirSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, dirSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}

test("KMZ archives: only KML documents are read, stored or deflated", async () => {
  const entries = await readZip(zip([{ name: "doc.kml", text: "<kml>main</kml>" }, { name: "files/", text: "" },
    { name: "files/icon.png", text: "png" }, { name: "extra.KML", text: "<kml/>", method: 0 }]));
  assert.deepEqual([...entries.keys()], ["doc.kml", "extra.KML"]);
  assert.equal(new TextDecoder().decode(entries.get("doc.kml")), "<kml>main</kml>");
});

test("KMZ archives that are damaged, encrypted or too large are refused", async () => {
  await assert.rejects(readZip(new TextEncoder().encode("not a zip at all, just text.......")), (e) => e instanceof ImportError && /not a real KMZ/.test(e.message));
  await assert.rejects(readZip(zip([{ name: "doc.kml", text: "x", flags: 1 }])), /password/);
  await assert.rejects(readZip(zip([{ name: "doc.kml", text: "x", method: 12 }])), /packed in a way/);
  await assert.rejects(readZip(zip([{ name: "doc.kml", text: "a".repeat(5000) }]), 1000), /too large once it is unpacked/);
});

test("GeoJSON is checked, cleaned and limited", () => {
  const collection = readGeoJson(JSON.stringify({ type: "FeatureCollection", features: [
    { type: "Feature", properties: { name: "A", nested: { x: 1 }, nothing: null, long: "y".repeat(400) }, geometry: { type: "Point", coordinates: [1, 2] } },
    { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[0, 0], [500, 0], [1, 1]] } },
    { type: "Feature", geometry: { type: "Point", coordinates: [999, 0] } },
    { type: "Feature", geometry: null },
    { type: "Feature", geometry: { type: "GeometryCollection", geometries: [{ type: "Point", coordinates: [5, 5] }] } },
  ] }));
  assert.equal(collection.features.length, 3);
  assert.deepEqual(collection.features[0].properties, { name: "A", long: "y".repeat(300), title: "A" });
  assert.deepEqual(collection.features[1].geometry.coordinates, [[0, 0], [1, 1]]);
  assert.equal(collection.features[1].properties.title, "Feature");
  assert.deepEqual(readGeoJson('{"type":"Point","coordinates":[3,4]}').features[0].geometry, { type: "Point", coordinates: [3, 4] });
  assert.throws(() => readGeoJson("{nope"), /cannot be read as JSON/);
  assert.throws(() => readGeoJson('{"type":"Topology"}'), /holds no GeoJSON/);
  assert.throws(() => readGeoJson('{"type":"FeatureCollection","features":{}}'), /no features list/);
  const many = { type: "FeatureCollection", features: Array.from({ length: MAX_FEATURES + 1 }, () => ({})) };
  assert.throws(() => readGeoJson(JSON.stringify(many)), /import limit/);
});

test("bounds of what was imported", () => {
  const geojson = readGeoJson(JSON.stringify({ type: "FeatureCollection", features: [
    { type: "Feature", geometry: { type: "Point", coordinates: [10, -5] } },
    { type: "Feature", geometry: { type: "Polygon", coordinates: [[[-20, 30], [0, 30], [0, 40], [-20, 30]]] } },
  ] }));
  assert.deepEqual(boundsOf(geojson), { west: -20, south: -5, east: 10, north: 40 });
  assert.equal(boundsOf({ features: [] }), null);
});
