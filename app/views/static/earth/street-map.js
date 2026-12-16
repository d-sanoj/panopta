// The street basemap: OpenFreeMap vector tiles painted as Positron Day or Night by a pool of workers.
//
// One 512 px source tile covers four of Cesium's 256 px tiles, and the deepest source level covers every
// tile below it. So most of a zoom repaints data that is already decoded, with no download to wait for.

import * as Cesium from "../vendor/cesium/index.js";
import { getJSON } from "./net.js";
import { withRetry } from "./robust.js";
import { serveStreetTiles } from "./street-tiles.js";

const SIZE = 512;
const MAX_LEVEL = 19;
const MAX_PENDING = 64;
const KEPT = 24; // decoded source tiles per worker, as in street-map-worker.js
const SPREAD = 4; // a worker this much busier than the idlest one shares its tile

const pending = new Map();
let nextId = 0;
let pool = [];

function failAll(worker) {
  worker.port.terminate();
  pool = pool.filter(other => other !== worker);
  for (const [id, job] of pending) if (job.worker === worker) {
    pending.delete(id);
    job.reject(new Error("The street map renderer stopped."));
  }
}

function workers() {
  if (pool.length) return pool;
  const size = Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) >> 1));
  pool = Array.from({ length: size }, () => {
    const worker = { port: new Worker(new URL("./street-map-worker.js", import.meta.url), { type: "module" }), busy: 0, tiles: new Set() };
    worker.port.onmessage = ({ data }) => {
      const job = pending.get(data.id);
      if (!job) { data.image?.close(); return; }
      pending.delete(data.id);
      worker.busy--;
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(data.image);
    };
    worker.port.onerror = () => failAll(worker);
    serveStreetTiles(worker.port);
    return worker;
  });
  return pool;
}

/** The worker for a source tile: one that holds it already, unless another is much less busy. */
export function chooseWorker(all, url) {
  const idlest = all.reduce((best, worker) => worker.busy < best.busy ? worker : best);
  const holder = all.filter(worker => worker.tiles.has(url)).reduce((best, worker) => !best || worker.busy < best.busy ? worker : best, null);
  return holder && holder.busy < idlest.busy + SPREAD ? holder : idlest;
}

function remember(worker, url) {
  worker.tiles.delete(url);
  worker.tiles.add(url);
  if (worker.tiles.size > KEPT) worker.tiles.delete(worker.tiles.values().next().value);
}

function paint(job) {
  const worker = chooseWorker(workers(), job.url);
  remember(worker, job.url);
  worker.busy++;
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject, worker });
    worker.port.postMessage({ id, ...job });
  });
}

// Download and decode a source tile before a visible tile asks for it.
function warm(url) {
  const all = workers();
  if (all.some(worker => worker.tiles.has(url))) return;
  // Spread by what each worker already holds, because warming does not count as busy.
  const worker = all.reduce((best, other) => other.tiles.size < best.tiles.size ? other : best);
  remember(worker, url);
  worker.port.postMessage({ warm: url });
}

/** The source tile under an imagery tile, and which part of it the imagery tile shows. */
export function streetSource(x, y, z, deepest = 14) {
  const level = Math.min(z - 1, deepest);
  const span = 2 ** (z - level);
  return { x: Math.floor(x / span), y: Math.floor(y / span), z: level, span, column: x % span, row: y % span };
}

export async function streetProvider(tileJsonUrl, credit, theme, names, lowMemory = false) {
  workers();
  const source = await withRetry(() => getJSON(tileJsonUrl, { signal: AbortSignal.timeout(5000) }), { attempts: 2 });
  const template = source?.tiles?.[0];
  if (!template) throw new Error("The street map returned no tile URL.");
  const deepest = source.maxzoom ?? 14;
  const urlOf = ({ x, y, z }) => template.replace("{z}", z).replace("{x}", x).replace("{y}", y);
  // Cesium picks levels by this size. Understating it by half a level keeps a tile from being enlarged until
  // its roads look thick and soft; small devices keep the cheaper level.
  const logical = lowMemory ? SIZE / 2 : Math.round(SIZE / 2 / Math.SQRT2);
  const provider = new Cesium.UrlTemplateImageryProvider({
    url: template, tileWidth: logical, tileHeight: logical, maximumLevel: MAX_LEVEL, credit: new Cesium.Credit(credit),
  });
  const blank = document.createElement("canvas");
  blank.width = blank.height = 1;
  provider.requestImage = (x, y, z) => {
    if (z < 1) return Promise.resolve(blank);
    // Undefined tells Cesium to ask again, nearest tiles first.
    if (pending.size >= MAX_PENDING) return undefined;
    const { span, column, row, ...tile } = streetSource(x, y, z, deepest);
    return paint({ url: urlOf(tile), theme, names, z, span, column, row, top: y / 2 ** z, bottom: (y + 1) / 2 ** z });
  };
  /** Loads the source tiles under these points for an imagery level. */
  provider.warmSource = (points, level) => {
    const z = Math.max(1, Math.min(level, MAX_LEVEL));
    const urls = new Set();
    for (const { lon, lat } of points) {
      const at = provider.tilingScheme.positionToTileXY(Cesium.Cartographic.fromDegrees(lon, lat), z);
      if (at) urls.add(urlOf(streetSource(at.x, at.y, z, deepest)));
    }
    for (const url of urls) warm(url);
  };
  return provider;
}
