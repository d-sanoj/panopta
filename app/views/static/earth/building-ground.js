// The ground under one tile of buildings, read from the terrain that is drawn.
// Cesium swaps rough terrain for finer terrain as the camera comes closer, and back. Two heights are kept for every
// point of a grid: the finest one ever measured, and the one on screen now. Buildings stand on the higher of the two, so
// no drawn ground covers them, and where the drawn ground is lower their foundations reach down to it.

import { gridSampler } from "./building-mesh.js";

export const STANDING_GRID = 128;
export const validHeight = (height) => Number.isFinite(height) && height > -500 && height < 9000;

// Zooming out replaces local terrain with coarser parents. Keep the best
// measurement at each grid point, including when a different corner refines.
export function refineHeight(levels, index, level, previous, measured, placed = false) {
  if (level <= levels[index] || !validHeight(measured)) return previous;
  const refined = levels[index] !== 0;
  levels[index] = level;
  // A first measurement just outside the old viewport should not lower
  // an existing house for sub-metre noise. Its foundation reaches below that.
  if (placed && previous > measured && previous - measured <= 1.25) return previous;
  return refined && Math.abs(measured - previous) <= 0.5 ? previous : measured;
}

/**
 * Read a terrain mesh at the points of a grid: put(i, j, height) for every point on one of its triangles.
 * `mesh` has u and v (0 to 1 over the terrain tile, v from the south), height and indices without the skirts that hide
 * the seams. `frame` places the grid over the tile: point i is at u = u0 + i * du, point j at v = v0 + j * dv.
 * Going over the triangles once is far cheaper than testing a ray for every point.
 */
export function readMesh({ u, v, height, indices }, { u0, du, v0, dv, size }, put) {
  const edge = 1e-5;
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    const ax = u[a], ay = v[a], bx = u[b], by = v[b], cx = u[c], cy = v[c];
    const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - edge - u0) / du)), i1 = Math.min(size, Math.floor((Math.max(ax, bx, cx) + edge - u0) / du));
    if (i0 > i1) continue;
    // Rows run from the north, so dv is negative.
    const j0 = Math.max(0, Math.ceil((Math.max(ay, by, cy) + edge - v0) / dv)), j1 = Math.min(size, Math.floor((Math.min(ay, by, cy) - edge - v0) / dv));
    if (j0 > j1) continue;
    const area = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (!area) continue;
    for (let j = j0; j <= j1; j++) {
      const y = v0 + j * dv;
      for (let i = i0; i <= i1; i++) {
        const x = u0 + i * du;
        const p = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / area, q = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / area;
        if (p < -edge || q < -edge || p + q > 1 + edge) continue;
        put(i, j, p * height[a] + q * height[b] + (1 - p - q) * height[c]);
      }
    }
  }
}

/** Cesium's terrain mesh as plain arrays. */
function unpack(mesh, scratch) {
  const { vertices, encoding } = mesh, count = vertices.length / encoding.stride;
  const u = new Float32Array(count), v = new Float32Array(count), height = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    encoding.decodeTextureCoordinates(vertices, i, scratch);
    u[i] = scratch.x;
    v[i] = scratch.y;
    height[i] = encoding.decodeHeight(vertices, i);
  }
  return { u, v, height, indices: mesh.indices.subarray(0, mesh.indexCountWithoutSkirts ?? mesh.indices.length) };
}

const RAD = Math.PI / 180;

export class TileGround {
  /**
   * `area` in degrees; `first` is a square grid of heights known before any terrain was drawn, about as fine as
   * terrain of `level` (0: a guess). Rougher terrain than that does not replace it: a flight ends over terrain that is
   * still that of a whole region, 100 m off in New York.
   */
  constructor(area, first, level = 0) {
    const size = STANDING_GRID, at = gridSampler(first);
    Object.assign(this, { area, size, changed: false, applied: new Set(), levels: new Uint8Array((size + 1) ** 2).fill(level) });
    this.finest = new Float32Array((size + 1) ** 2);
    for (let j = 0; j <= size; j++) for (let i = 0; i <= size; i++) this.finest[j * (size + 1) + i] = at(i / size, j / size);
    this.drawn = new Float32Array((size + 1) ** 2).fill(NaN);
    this.source = new Array((size + 1) ** 2).fill(null); // the terrain mesh each drawn height was read from
    this.top = null; // standing(), until something changes
  }

  /** Another terrain: measure everything again. The old heights stay until then. */
  forget() {
    this.levels.fill(0);
    this.drawn.fill(NaN);
    this.source.fill(null);
    this.applied.clear();
    this.top = null;
  }

  over(tiles) {
    const { west, south, east, north } = this.area;
    return tiles.filter(({ rectangle: r, data }) => data?.vertexArray && data.renderedMesh && data.terrainData &&
      r.east >= west * RAD && r.west <= east * RAD && r.north >= south * RAD && r.south <= north * RAD);
  }

  /** Read the terrain tiles that came on screen since last time, for about `ms`. True when all are read. */
  read(tiles, Cesium, { placed = false, ms = 3 } = {}) {
    const until = performance.now() + ms, here = this.over(tiles), now = new Set(here.map((tile) => tile.data.renderedMesh));
    for (const mesh of this.applied) if (!now.has(mesh)) { this.applied.delete(mesh); this.stale = true; }
    const { area, size } = this, scratch = new Cesium.Cartesian2();
    for (const tile of here) {
      const mesh = tile.data.renderedMesh;
      if (this.applied.has(mesh)) continue;
      if (performance.now() > until) return false;
      const { west, south, east, north } = tile.rectangle, width = east - west, depth = north - south;
      readMesh(unpack(mesh, scratch), {
        size, u0: (area.west * RAD - west) / width, du: ((area.east - area.west) * RAD) / size / width,
        v0: (area.north * RAD - south) / depth, dv: ((area.south - area.north) * RAD) / size / depth,
      }, (i, j, height) => {
        const at = j * (size + 1) + i;
        if (!validHeight(height)) return;
        const fine = refineHeight(this.levels, at, tile.level, this.finest[at], height, placed);
        if (fine !== this.finest[at] || Math.abs(height - (this.drawn[at] || 0)) > 0.05) this.changed = true;
        this.finest[at] = fine;
        this.drawn[at] = height;
        this.source[at] = mesh;
        this.top = null;
      });
      this.applied.add(mesh);
    }
    // Ground that went off screen with nothing in its place is not drawn any more. Kept, rough ground from a flight
    // would hold the buildings there up, to drop when a pan brings them into view.
    if (this.stale) {
      this.stale = false;
      for (let at = 0; at < this.source.length; at++) if (this.source[at] && !now.has(this.source[at])) {
        this.source[at] = null;
        this.drawn[at] = NaN;
        this.top = null;
        this.changed = true;
      }
    }
    return true;
  }

  /** The share (0 to 1) of the ground on screen that is more than `tolerance` metres from its best known height. */
  rough(tolerance) {
    let seen = 0, off = 0;
    for (let at = 0; at < this.drawn.length; at++) {
      const height = this.drawn[at];
      if (height !== height) continue; // NaN: not on screen
      seen++;
      if (Math.abs(height - this.finest[at]) > tolerance) off++;
    }
    return seen ? off / seen : 0;
  }

  /** The heights buildings stand on now. Shared: read it, do not change it. */
  standing() {
    return (this.top ??= this.finest.map((fine, at) => (this.drawn[at] > fine ? this.drawn[at] : fine)));
  }

  /** The same at a place in the tile, u and v from 0 to 1 (see uvOf). */
  heightAt(u, v) {
    return (this.sampler?.heights === this.standing() ? this.sampler : (this.sampler = Object.assign(gridSampler(this.top), { heights: this.top })))(u, v);
  }
}
