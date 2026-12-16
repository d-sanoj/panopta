import assert from "node:assert/strict";
import test from "node:test";
import { tilesAlong } from "../../app/views/static/earth/buildings.js";
import { packFootprints, unpackFootprints } from "../../app/views/static/earth/building-mesh.js";
import { otherWay } from "../../app/views/static/earth/street-tiles.js";
import { triangulate } from "../../app/views/static/earth/triangulate.js";

test("every tile between the near ground and the horizon is asked for, nearest first", () => {
  const found = tilesAlong({ lon: -80.279, lat: 25.741 }, [[[0, 300], [0, 9000]], [[200, 300], [4000, 8000]]], 30);
  const rows = new Set(found.map(({ y }) => y));
  assert.equal(Math.max(...rows) - Math.min(...rows) + 1, rows.size, "a band of tiles is missing");
  assert.ok(rows.size >= 4);
  assert.deepEqual(found.map(({ distance }) => distance), found.map(({ distance }) => distance).sort((a, b) => a - b));
  assert.equal(tilesAlong({ lon: 0, lat: 0 }, [[[0, 0], [0, 30000]]], 5).length, 5);
});

test("a street tile has a second address on our server, and nothing else does", () => {
  assert.equal(otherWay("https://tiles.openfreemap.org/planet/20261214_190122_pt/14/8760/6089.pbf"), "/api/v1/streets/20261214_190122_pt/14/8760/6089.pbf");
  assert.equal(otherWay("https://example.com/planet/20261214_190122_pt/14/1/1.pbf"), null);
});

const area = (points, triangles) => {
  let sum = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => points[triangles[i + k]]);
    sum += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
  }
  return sum;
};
test("a roof with a courtyard covers all but the courtyard", () => {
  const rings = [[0, 0, 10, 0, 10, 10, 0, 10], [3, 3, 3, 6, 6, 6, 6, 3]];
  const flat = rings.flat(), points = flat.flatMap((x, i) => (i % 2 ? [] : [[x, flat[i + 1]]]));
  assert.ok(Math.abs(area(points, triangulate(rings, 1)) - 91) < 1e-6);
});

test("footprints survive the trip from the worker", () => {
  const ring = [2, 48, 2.001, 48, 2.001, 48.001, 2, 48.001], hole = [2.0002, 48.0002, 2.0002, 48.0004, 2.0004, 48.0004];
  const bounds = { west: 2, south: 48, east: 2.001, north: 48.001 };
  const sent = [{ ring, holes: [hole], height: 24, name: "Hotel", ...bounds }, { ring, holes: [], height: 6, ...bounds }];
  assert.deepEqual(unpackFootprints(packFootprints(sent)), sent);
});
