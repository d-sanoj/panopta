// Builds the buildings of whole map tiles away from the main thread (see buildings.js).
// In:  {id, kind: "build", key, x, y, source, bytes, heights, marks, ground, street, minArea, bevelAt, sites, landmark}
//      {id, kind: "paint", key, sites, marks, ground, heights, fresh}: the same tile again, with what is given changed
//      {kind: "drop", key}
// Out: {id, mesh, marks, empty, same} or {id, error}. A mesh is null where there is nothing to draw. The page moves a
// mesh with the ground by itself (mesh.footing), so new ground alone is no reason for another mesh.

import { readLayers } from "../city-mvt.js";
import { BUILDING_FIELDS, buildingParts, estimateHeights, footingsOf, gridSampler, landmarkParts, meshOf, overlapsLandmark, packFootprints,
  subtractLandmarkFootprints, uvOf, withoutCovered } from "./building-mesh.js";

let versions = 0; // a mesh and a list of grounds belong together when they were made from the same buildings
const tiles = new Map(); // key → what a tile was built from, for painting it again

// Only the used part of a buffer travels.
const trim = (values) => (values.byteLength === values.buffer.byteLength ? values : values.slice());

async function paint(tile) {
  const { x, y } = tile;
  if (tile.marks) { tile.roofs = landmarkParts(x, y, tile.marks); tile.marks = null; }
  const marks = tile.roofs ?? [];
  const siteKey = tile.sites.map(site => site.id).join("/");
  const cancelled = () => tiles.get(tile.key) !== tile;
  if (tile.drawn && !tile.fresh && tile.drawn.roofs === tile.roofs && tile.drawn.siteKey === siteKey && tile.drawn.bevelAt === tile.bevelAt) {
    return { same: true, marks: marks.length };
  }
  if (!tile.prepared || tile.prepared.roofs !== tile.roofs || tile.prepared.siteKey !== siteKey) {
    const parts = [...withoutCovered(tile.parts, marks), ...marks]
      .filter(part => !tile.landmark || !overlapsLandmark(tile.landmark, part))
      .flatMap(part => subtractLandmarkFootprints(part, tile.sites, x, y));
    tile.prepared = { roofs: tile.roofs, siteKey, parts, version: ++versions, footing: footingsOf(parts, x, y) };
  }
  const { parts, version, footing } = tile.prepared;
  tile.fresh = false;
  tile.drawn = { roofs: tile.roofs, siteKey, bevelAt: tile.bevelAt };
  if (!parts.length) return { mesh: null, marks: 0 };
  const groundAt = gridSampler(tile.ground);
  const mesh = await meshOf(parts, groundAt, cancelled, (lon, lat) => groundAt(...uvOf(x, y, lon, lat)), tile.street, tile.bevelAt);
  if (!mesh) return { mesh: null, cancelled: true, marks: 0 };
  const { attributes, indices, boundingSphere: { center, radius } } = mesh.geometry;
  // Distances from the tile's centre fit 32-bit numbers to a fraction of a millimetre, which the GPU can use as they are.
  const positions = Float32Array.from(attributes.position.values, (value, i) => value - center[i % 3]);
  return { marks: marks.length, mesh: { positions, center, radius, version, grounds: Float32Array.from(mesh.grounds), facts: trim(attributes.buildingFacts.values),
    footing: { points: footing.points.slice(), ends: footing.ends.slice(), bases: footing.bases.slice(), leaders: footing.leaders.slice() },
    indices: trim(indices), footprints: packFootprints(mesh.footprints) } };
}

async function build({ key, x, y, source, bytes, heights, marks, ground, street, minArea, bevelAt, sites, landmark }) {
  const layers = bytes ? readLayers(new Uint8Array(bytes), ["building", "building_part"], 3, BUILDING_FIELDS) : {};
  const empty = !layers.building?.features.length && !layers.building_part?.features.length;
  const tile = { key, x, y, ground, street, sites, marks, landmark, bevelAt, parts: [] };
  tiles.set(key, tile);
  tile.parts = estimateHeights(await buildingParts(x, y, layers, source, minArea, () => tiles.get(key) !== tile), x, y,
    heights ? new Uint16Array(heights) : null);
  return { ...await paint(tile), empty };
}

self.onmessage = async ({ data }) => {
  const { id, kind, key } = data;
  if (kind === "drop") { tiles.delete(key); return; }
  try {
    let result;
    if (kind === "build") result = await build(data);
    else {
      const tile = tiles.get(key);
      if (!tile) throw new Error("This tile is gone.");
      for (const field of ["sites", "marks", "ground", "bevelAt", "fresh"]) if (Object.hasOwn(data, field)) tile[field] = data[field];
      // Satellite heights that came after the first mesh: the same buildings, taller.
      if (data.heights) {
        estimateHeights(tile.parts, tile.x, tile.y, new Uint16Array(data.heights));
        tile.prepared = null;
        tile.fresh = true;
      }
      result = await paint(tile);
    }
    const mesh = result.mesh;
    self.postMessage({ id, ...result }, mesh ? [mesh.positions.buffer, mesh.facts.buffer, mesh.indices.buffer, mesh.grounds.buffer,
      ...Object.values(mesh.footing).map(values => values.buffer), mesh.footprints.points.buffer] : []);
  } catch (error) {
    self.postMessage({ id, error: String(error?.message ?? error) });
  }
};
