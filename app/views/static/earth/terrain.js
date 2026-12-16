// Fast keyless terrain: AWS Terrain Tiles (Terrarium PNGs: SRTM, GMTED, NED and more, ~30 m and finer),
// served pre-built from S3, about 0.2 s a tile. On-demand mesh services can take more than a second per
// tile on a cache miss, which is why zooming into new ground used to crawl.
//
// Cesium's globe tiles are geographic, the source is Web Mercator, so each terrain tile is resampled
// (bilinear, 65×65 samples) from the one to four Mercator tiles under it. Decoding runs in workers.
// Past MAX_LEVEL (~19 m samples, finer than the data) Cesium refines the mesh itself with no requests,
// and imagery keeps sharpening on top. Where national lidar is public (the United States and New Zealand)
// the server serves the same encoding from ~1 m data, so those areas get LIDAR_LEVEL levels instead.

import * as Cesium from "../vendor/cesium/index.js";
import { withRetry } from "./robust.js";

const MAX_LEVEL = 13;
const LIDAR_LEVEL = 15;
const LIDAR_TIMEOUT = 350;
const LIDAR_CONCURRENCY = 6;
// The server's lidar coverage (west, south, east, north), kept in step with app/services/elevation.py.
export const LIDAR_AREAS = [[-125.0, 24.4, -66.8, 49.5], [-170.0, 51.0, -129.9, 71.5], [-160.4, 18.8, -154.7, 22.4],
  [-67.4, 17.8, -65.2, 18.6], [166.3, -47.4, 178.7, -34.3]];
const RAD = 180 / Math.PI;

/** The part of a 256×256 parent tile under child (x, y) `levels` zooms down, interpolated to 256×256. */
export function upsample(parent, x, y, levels) {
  const factor = 1 << levels, size = 256 / factor;
  const ox = (x % factor) * size, oy = (y % factor) * size;
  const out = new Float32Array(256 * 256);
  const place = (offset, i) => {
    const at = Math.max(0, Math.min(255, offset + (i + 0.5) / factor - 0.5)), low = Math.min(254, Math.floor(at));
    return [low, at - low];
  };
  for (let row = 0; row < 256; row++) {
    const [y0, wy] = place(oy, row);
    for (let col = 0; col < 256; col++) {
      const [x0, wx] = place(ox, col), p = y0 * 256 + x0;
      const top = parent[p] * (1 - wx) + parent[p + 1] * wx;
      const bottom = parent[p + 256] * (1 - wx) + parent[p + 257] * wx;
      out[row * 256 + col] = top * (1 - wy) + bottom * wy;
    }
  }
  return out;
}

/** Whether a geographic rectangle (radians) touches the lidar coverage. */
export function inLidar(rect) {
  const w = rect.west * RAD, e = rect.east * RAD, s = rect.south * RAD, n = rect.north * RAD;
  return LIDAR_AREAS.some(([aw, as, ae, an]) => w < ae && e > aw && s < an && n > as);
}
const SIZE = 65;
const MERCATOR_MAX_LAT = 85.05112878;
// Five names for the same public bucket: browsers open six connections per HTTP/1.1 host, so spreading
// tiles across them lets about thirty download at once.
const HOSTS = [
  "https://s3.amazonaws.com/elevation-tiles-prod",
  "https://elevation-tiles-prod.s3.amazonaws.com",
  "https://elevation-tiles-prod.s3.us-east-1.amazonaws.com",
  "https://s3.us-east-1.amazonaws.com/elevation-tiles-prod",
  "https://elevation-tiles-prod.s3.dualstack.us-east-1.amazonaws.com",
];
function createPool(size) {
  const workers = [];
  const pending = new Map();
  let next = 0, seq = 0;
  for (let i = 0; i < size; i++) {
    const worker = new Worker(new URL("./terrain-worker.js", import.meta.url));
    worker.onmessage = ({ data }) => {
      const job = pending.get(data.id);
      if (!job) return;
      pending.delete(data.id);
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(data.heights);
    };
    workers.push(worker);
  }
  return (url, options = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    workers[next++ % workers.length].postMessage({ id, url, ...options });
  });
}

/** URL of one Terrarium elevation tile (Web Mercator z/x/y), spread over the same hosts. */
export const terrariumUrl = (z, x, y) => `${HOSTS[(x * 7 + y * 13) % HOSTS.length]}/terrarium/${z}/${x}/${y}.png`;

export class TerrariumTerrainProvider {
  constructor({ credit, seafloor = false, lidar = true, api = "/api/v1" } = {}) {
    this.seafloor = seafloor;
    this.lidar = lidar;
    this._api = api;
    this.tilingScheme = new Cesium.GeographicTilingScheme();
    this.errorEvent = new Cesium.Event();
    this.credit = credit ? new Cesium.Credit(credit, true) : undefined;
    // No water mask: the globe draws still water (no animated waves, no per-frame shader time).
    this.hasWaterMask = false;
    this.hasVertexNormals = false;
    this.availability = undefined;
    this.ready = true;
    this._levelZeroError = Cesium.TerrainProvider.getEstimatedLevelZeroGeometricErrorForAHeightmap(
      this.tilingScheme.ellipsoid, SIZE, this.tilingScheme.getNumberOfXTilesAtLevel(0));
    this._decode = createPool(Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) >> 1)));
    this._tiles = new Map(); // "z/x/y" → Promise<Float32Array>, oldest first
    this._cacheLimit = (navigator.deviceMemory || 8) <= 4 || matchMedia("(pointer: coarse)").matches ? 120 : 240;
    this._active = 0;
    this._lidarActive = 0;
  }

  // The source tile (Web Mercator z/x/y) for a terrain level, spread over the bucket's host names.
  urlFor(z, x, y) {
    return terrariumUrl(z, x, y);
  }
  get maximumLevel() { return this.lidar ? LIDAR_LEVEL : MAX_LEVEL; }

  getLevelMaximumGeometricError(level) { return this._levelZeroError / (1 << level); }
  _lidarTile(x, y, level) { return this.lidar && inLidar(this.tilingScheme.tileXYToRectangle(x, y, level)); }
  getTileDataAvailable(x, y, level) {
    return level <= MAX_LEVEL || (level <= LIDAR_LEVEL && this._lidarTile(x, y, level));
  }
  loadTileDataAvailability() { return undefined; }

  _source(z, x, y, globalOnly = false) {
    const key = `${globalOnly ? "global:" : ""}${z}/${x}/${y}`;
    let tile = this._tiles.get(key);
    if (tile) {
      this._tiles.delete(key); // move to newest
      this._tiles.set(key, tile);
      return tile;
    }
    // Keep retries in one place so one slow source cannot occupy a worker through repeated retry loops.
    const options = { seafloor: this.seafloor };
    // The global tiles stop at z15: past it, the parent tile's quarter is scaled up to this tile's grid.
    const up = Math.max(0, z - 15);
    const global = () => up
      ? this._source(z - up, x >> up, y >> up, true).then((heights) => upsample(heights, x, y, up))
      : withRetry(() => this._decode(this.urlFor(z, x, y), options), { attempts: 2, base: 350 });
    // Cesium cannot display a child tile's sharp imagery until the terrain mesh is drawable.
    // Give cached lidar a short chance and let slower reads finish on the server for future visits.
    const read = !globalOnly && z > MAX_LEVEL && this.lidar && this._lidarActive < LIDAR_CONCURRENCY;
    if (read) this._lidarActive++;
    tile = (read
      ? this._decode(`${this._api}/terrain/lidar/${z}/${x}/${y}.png`, { ...options, timeout: LIDAR_TIMEOUT })
        .finally(() => { this._lidarActive--; }).catch(global)
      : global()).catch((error) => {
      if (this._tiles.get(key) === tile) this._tiles.delete(key); // a newer retry may already own this key
      throw error;
    });
    this._tiles.set(key, tile);
    while (this._tiles.size > this._cacheLimit) this._tiles.delete(this._tiles.keys().next().value);
    return tile;
  }

  // Fetch and decode, ahead of need, the source tiles under a point for these levels (a few around it).
  warm(lon, lat, levels, radius = 1) {
    const requests = new Set();
    for (const level of levels) {
      const z = Math.max(0, Math.min(level, MAX_LEVEL));
      const n = 2 ** z;
      const s = Math.sin((Math.max(-MERCATOR_MAX_LAT, Math.min(MERCATOR_MAX_LAT, lat)) * Math.PI) / 180);
      const cx = Math.floor(((lon + 180) / 360) * n);
      const cy = Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n);
      for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
        const x = ((cx + dx) % n + n) % n, y = cy + dy;
        if (y >= 0 && y < n) requests.add(this._source(z, x, y));
      }
    }
    return Promise.allSettled(requests);
  }

  /** Ground heights at [lon, lat] points, read from the elevation tiles of zoom `z` without building any terrain. */
  heightsAt(points, z) {
    const n = 2 ** z, tiles = new Map();
    const places = points.map(([lon, lat]) => {
      const s = Math.sin((Math.max(-MERCATOR_MAX_LAT, Math.min(MERCATOR_MAX_LAT, lat)) * Math.PI) / 180);
      const px = ((lon + 180) / 360) * n, py = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
      const x = Math.max(0, Math.min(n - 1, Math.floor(px))), y = Math.max(0, Math.min(n - 1, Math.floor(py)));
      const key = `${x}/${y}`;
      if (!tiles.has(key)) tiles.set(key, this._source(z, x, y));
      return { key, u: (px - x) * 256 - 0.5, v: (py - y) * 256 - 0.5 };
    });
    return Promise.all(tiles.values()).then((sources) => {
      const found = new Map([...tiles.keys()].map((key, i) => [key, sources[i]]));
      return places.map(({ key, u, v }) => {
        const heights = found.get(key);
        const x = Math.max(0, Math.min(254, Math.floor(u))), y = Math.max(0, Math.min(254, Math.floor(v)));
        const a = Math.max(0, Math.min(1, u - x)), b = Math.max(0, Math.min(1, v - y)), at = y * 256 + x;
        return (heights[at] * (1 - a) + heights[at + 1] * a) * (1 - b) + (heights[at + 256] * (1 - a) + heights[at + 257] * a) * b;
      });
    });
  }

  requestTileGeometry(x, y, level, request) {
    // Returning undefined defers a throttled Cesium request, so the foreground scheduler can reprioritize it.
    if (request?.throttle && this._active >= 10) return undefined;
    this._active++;
    const rect = this.tilingScheme.tileXYToRectangle(x, y, level);
    // Source zoom: the Mercator tile is as wide as two of these tiles, so ~128 source pixels per 64 samples.
    const lidar = level > MAX_LEVEL;
    // Inside lidar coverage one zoom finer, so the ~1 m data is not averaged away (z16 is ~1.8 m a pixel).
    const z = lidar ? Math.min(level + 1, LIDAR_LEVEL + 1) : Math.max(0, Math.min(level, MAX_LEVEL + 1));
    const world = 256 * 2 ** z;
    const lons = new Float64Array(SIZE), rows = new Float64Array(SIZE);
    const west = Cesium.Math.toDegrees(rect.west), east = Cesium.Math.toDegrees(rect.east);
    const north = Cesium.Math.toDegrees(rect.north), south = Cesium.Math.toDegrees(rect.south);
    for (let i = 0; i < SIZE; i++) {
      const lon = west + (east - west) * (i / (SIZE - 1));
      lons[i] = ((lon + 180) / 360) * world;
      const lat = Math.max(-MERCATOR_MAX_LAT, Math.min(MERCATOR_MAX_LAT, north + (south - north) * (i / (SIZE - 1))));
      const s = Math.sin((lat * Math.PI) / 180);
      rows[i] = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world;
    }
    const n = 2 ** z;
    const tx0 = Math.max(0, Math.floor((lons[0] - 1) / 256)), tx1 = Math.min(n - 1, Math.floor((lons[SIZE - 1] + 1) / 256));
    const ty0 = Math.max(0, Math.floor((rows[0] - 1) / 256)), ty1 = Math.min(n - 1, Math.floor((rows[SIZE - 1] + 1) / 256));
    const keys = [];
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) keys.push([tx, ty]);
    return Promise.all(keys.map(([tx, ty]) => this._source(z, tx, ty))).then((sources) => {
      const lookup = new Map();
      keys.forEach(([tx, ty], i) => lookup.set(ty * n + tx, sources[i]));
      const at = (px, py) => {
        px = Math.max(0, Math.min(world - 1, px));
        py = Math.max(0, Math.min(world - 1, py));
        const tx = px >> 8, ty = py >> 8;
        const src = lookup.get(ty * n + tx);
        return src[(py & 255) * 256 + (px & 255)];
      };
      const heights = new Float32Array(SIZE * SIZE);
      for (let r = 0; r < SIZE; r++) {
        const fy = rows[r] - 0.5, y0 = Math.floor(fy), wy = fy - y0;
        for (let c = 0; c < SIZE; c++) {
          const fx = lons[c] - 0.5, x0 = Math.floor(fx), wx = fx - x0;
          const top = at(x0, y0) * (1 - wx) + at(x0 + 1, y0) * wx;
          const bottom = at(x0, y0 + 1) * (1 - wx) + at(x0 + 1, y0 + 1) * wx;
          const h = top * (1 - wy) + bottom * wy;
          heights[r * SIZE + c] = h;
        }
      }
      return new Cesium.HeightmapTerrainData({
        buffer: heights,
        width: SIZE,
        height: SIZE,
        childTileMask: level < MAX_LEVEL || (level < LIDAR_LEVEL && this._lidarTile(x, y, level)) ? 15 : 0,
        structure: { heightScale: 1, heightOffset: 0, elementsPerHeight: 1, stride: 1, elementMultiplier: 256, isBigEndian: false, lowestEncodedHeight: -1e5, highestEncodedHeight: 1e5 },
      });
    }).finally(() => { this._active--; });
  }
}

// One small request to make sure the bucket answers before the globe depends on it.
export async function terrariumReachable(timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${HOSTS[0]}/terrarium/0/0/0.png`, { signal: controller.signal, mode: "cors", credentials: "omit" });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
