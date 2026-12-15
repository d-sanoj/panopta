import * as Cesium from "../vendor/cesium/index.js";
import { preloadPositron, requestPositron } from "./positron.js";
import { getJSON } from "./net.js";
import { retryingResource, withRetry } from "./robust.js";

const SIZE = 512;
const STREET_DETAIL_LEVEL = 19;
const LOCAL_VECTOR_LEVEL = 16;
const sourceTiles = new Map();
const pending = new Map();
let nextId = 0;
let worker;

function renderTile(bytes, style) {
  if (!worker) {
    worker = new Worker(new URL("./street-map-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      const job = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) job?.reject(new Error(data.error));
      else if (job) job.resolve(data.image);
      else data.image?.close();
    };
    worker.onerror = () => {
      for (const job of pending.values()) job.reject(new Error("The street map renderer stopped."));
      pending.clear();
      worker.terminate();
      worker = null;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, bytes, size: SIZE, ...style }, [bytes]);
  });
}

// Adjacent overzoom tiles and both themes can reuse the same source request.
function fetchSourceTile(tile) {
  const key = tile.url;
  const previous = sourceTiles.get(key);
  const bytes = previous ?? tile.fetchArrayBuffer();
  if (!bytes) return undefined;
  sourceTiles.delete(key);
  sourceTiles.set(key, bytes);
  if (sourceTiles.size > 16) sourceTiles.delete(sourceTiles.keys().next().value);
  if (!previous) bytes.catch(() => {
    if (sourceTiles.get(key) === bytes) sourceTiles.delete(key);
  });
  return bytes;
}

export async function streetProvider(tileJsonUrl, credit, theme, names) {
  preloadPositron(theme, tileJsonUrl);
  const source = await withRetry(() => getJSON(tileJsonUrl, { signal: AbortSignal.timeout(5000) }), { attempts: 2 });
  if (!source?.tiles?.[0]) throw new Error("The street map returned no tile URL.");
  const template = retryingResource(source.tiles[0], 1);
  const nativeLevel = source.maxzoom ?? 14;
  const provider = new Cesium.UrlTemplateImageryProvider({
    url: template,
    tileWidth: SIZE / 2,
    tileHeight: SIZE / 2,
    maximumLevel: Math.max(nativeLevel, STREET_DETAIL_LEVEL),
    credit: new Cesium.Credit(credit),
  });
  provider.warmSource = (lon, lat, target) => {
    const z = Math.min(nativeLevel, target);
    const position = Cesium.Cartographic.fromDegrees(lon, lat);
    const tile = provider.tilingScheme.positionToTileXY(position, z);
    if (tile) return fetchSourceTile(template.getDerivedResource({ templateValues: { x: tile.x, y: tile.y, z } }));
  };
  provider.requestImage = (x, y, z, request) => {
    if (z < 1) {
      const empty = document.createElement("canvas");
      empty.width = empty.height = SIZE;
      return Promise.resolve(empty);
    }
    // Beyond the relief scales, paint directly from the shared native vector tile.
    // This avoids the serial offscreen viewport and repeats no glyph or terrain requests.
    const innerLatitude = y >= 2 ** z / 12 && y < 2 ** z * 11 / 12;
    if (z >= LOCAL_VECTOR_LEVEL && innerLatitude) return paintVector(x, y, z, request);
    return requestPositron(x, y, z, theme, tileJsonUrl, request, (deferred) => paintVector(x, y, z, deferred ? undefined : request), names);
  };
  function paintVector(x, y, z, request) {
    const sourceLevel = Math.min(z, nativeLevel);
    const span = 2 ** (z - sourceLevel);
    const templateValues = { x: Math.floor(x / span), y: Math.floor(y / span), z: sourceLevel };
    if (z < nativeLevel) {
      const tile = template.getDerivedResource({ templateValues, request });
      return tile.fetchArrayBuffer()?.then((bytes) => renderTile(bytes, { z, theme, names, span, column: 0, row: 0 }));
    }
    const tile = template.getDerivedResource({
      templateValues,
      // A child leaving the view must not cancel the source request for its siblings.
      request: request && new Cesium.Request({
        throttle: request.throttle, throttleByServer: request.throttleByServer,
        priorityFunction: request.priorityFunction, type: request.type,
      }),
    });
    return fetchSourceTile(tile)?.then((bytes) => renderTile(bytes.slice(0), {
      z, theme, names, span, column: x % span, row: y % span, key: tile.url,
    }));
  }
  return provider;
}
