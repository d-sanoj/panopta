// Terrain shading for the street basemaps. It is drawn as an imagery layer computed from the elevation
// tiles instead of from the terrain mesh, so mountains stay smooth and detailed while the mesh is still
// coarse and triangle edges never show. The colours carry no theme: the layer's alpha sets the strength.

import * as Cesium from "../vendor/cesium/index.js";
import { terrariumUrl } from "./terrain.js";

const SIZE = 256;
const FIRST_LEVEL = 5; // farther out, slopes average to nothing
const SOURCE_LEVEL = 13; // ~19 m samples: most of the data is 30 m, so finer tiles only cost downloads
const SEAM_LEVEL = 12; // from here on a tile is large enough on screen to show a seam at its edges
const MAX_LEVEL = 17; // past the source, heights are interpolated along a smooth curve
const MAX_ACTIVE = 12;

const pending = new Map();
let worker;
let nextId = 0;

function draw(job) {
  if (!worker) {
    worker = new Worker(new URL("./street-relief-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      const waiting = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) waiting?.reject(new Error(data.error));
      // The form Cesium takes raw texture bytes in.
      else waiting?.resolve({ width: SIZE, height: SIZE, arrayBufferView: data.pixels });
    };
    worker.onerror = () => {
      for (const waiting of pending.values()) waiting.reject(new Error("The terrain shading worker stopped."));
      pending.clear();
      worker.terminate();
      worker = null;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, ...job });
  });
}

/**
 * The elevation tiles for one shading tile: the source tile under it and, close up, the neighbours its
 * smoothing reaches into. Farther out the edge is extended instead, which saves about half the downloads.
 */
export function reliefSource(x, y, level) {
  const z = Math.min(level, SOURCE_LEVEL);
  const factor = 2 ** (level - z), n = 2 ** z;
  const cx = Math.floor(x / factor), cy = Math.floor(y / factor);
  const span = SIZE / factor;
  const column = (x % factor) * span, row = (y % factor) * span;
  const tiles = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    // Only an edge of the source tile needs the neighbour beyond it.
    const needed = (level >= SEAM_LEVEL || (dx === 0 && dy === 0)) && (dx === 0 || (dx < 0 ? column === 0 : column + span === SIZE)) &&
      (dy === 0 || (dy < 0 ? row === 0 : row + span === SIZE));
    const ty = cy + dy;
    if (needed && ty >= 0 && ty < n) tiles.push({ dx, dy, url: terrariumUrl(z, (cx + dx + n) % n, ty) });
  }
  return { z, factor, column, row, tiles };
}

export function streetReliefProvider({ seafloor = false, lowMemory = false } = {}) {
  const tilingScheme = new Cesium.WebMercatorTilingScheme();
  const blank = document.createElement("canvas");
  blank.width = blank.height = 1;
  return {
    tilingScheme, rectangle: tilingScheme.rectangle, tileWidth: SIZE, tileHeight: SIZE,
    minimumLevel: 0, maximumLevel: MAX_LEVEL, hasAlphaChannel: true,
    errorEvent: new Cesium.Event(), credit: undefined, proxy: undefined, tileDiscardPolicy: undefined,
    getTileCredits: () => undefined,
    pickFeatures: () => undefined,
    requestImage(x, y, level) {
      if (level < FIRST_LEVEL) return Promise.resolve(blank);
      // Undefined tells Cesium to ask again, nearest tiles first.
      if (pending.size >= MAX_ACTIVE) return undefined;
      return draw({ x, y, level, seafloor, lowMemory, ...reliefSource(x, y, level) });
    },
  };
}
