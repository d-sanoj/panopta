// Paint Positron into padded Web Mercator tiles for Cesium's globe. One small, offscreen
// MapLibre map shares glyphs, sprites and vector tiles across requests and both themes.
const TILE = 256;
const PADDING = 64;
const VIEW = 2 * (TILE + PADDING);
const PIXEL_RATIO = 2;
const MAX_PENDING = 5;
const CACHE_LIMIT = 4;
const TILE_TIMEOUT = 4500;
let assetsPromise;
let mapPromise;
let darkStylePromise;
let activeStyle;
const POLAR_FADE = (1 - Math.asinh(Math.tan(82 * Math.PI / 180)) / Math.PI) / 2;
let working = false;
let retryAfter = 0;
const pending = new Map();
const cache = new Map();

export function positronTileFrame(x, y, z) {
  const left = x - x % 2;
  const top = y - y % 2;
  const size = 2 ** z;
  return {
    key: `${z}/${left}/${top}`,
    worldTop: y / size,
    worldBottom: (y + 1) / size,
    center: [(left + 1) / size * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * (top + 1) / size))) * 180 / Math.PI],
    zoom: z - 1, // MapLibre uses a 512 px world tile. Cesium requests 256 px logical tiles.
    cropX: (PADDING + (x % 2) * TILE) * PIXEL_RATIO,
    cropY: (PADDING + (y % 2) * TILE) * PIXEL_RATIO,
  };
}

export function nightPositron(style, paint) {
  return {
    ...style,
    layers: style.layers.map(layer => paint[layer.id]
      ? { ...layer, paint: { ...layer.paint, ...paint[layer.id] } }
      : layer),
  };
}

async function json(name) {
  const response = await fetch(new URL(name, import.meta.url), { signal: AbortSignal.timeout(TILE_TIMEOUT) });
  if (!response.ok) throw new Error(`Positron stylesheet HTTP ${response.status}`);
  return response.json();
}

function getAssets(theme, tileUrl) {
  return assetsPromise ??= Promise.all([
    import("../vendor/maplibre/maplibre-gl.mjs"),
    json("./positron.json"),
    theme === "dark" ? nightPaint() : null,
  ]).then(([lib, day]) => {
    day.sources.openmaptiles.url = tileUrl;
    return { lib, day };
  }).catch(error => {
    assetsPromise = null;
    throw error;
  });
}

function getMap({ theme, names, styleKey, tileUrl, frame }) {
  return mapPromise ??= getAssets(theme, tileUrl).then(async ({ lib, day }) => {
    const style = await styleFor(day, theme, names);
    lib.setWorkerCount(1);
    lib.setWorkerUrl(new URL("../vendor/maplibre/maplibre-gl-worker.mjs", import.meta.url).href);
    const container = document.createElement("div");
    container.setAttribute("aria-hidden", "true");
    container.style.cssText = `position:fixed;left:-${VIEW}px;top:0;width:${VIEW}px;height:${VIEW}px;visibility:hidden;pointer-events:none`;
    document.body.append(container);
    try {
      const map = new lib.Map({
        container, style, center: frame.center, zoom: frame.zoom, interactive: false, attributionControl: false, fadeDuration: 0,
        pixelRatio: PIXEL_RATIO, maxTileCacheSize: 48, trackResize: false,
        // Keep polar metatiles and the whole-world batch aligned to the requested coordinates.
        transformConstrain: (center, zoom) => ({ center, zoom }),
        canvasContextAttributes: { antialias: false, preserveDrawingBuffer: true },
      });
      // Errors during rendering are handled for the active tile batch.
      map.on("error", () => {});
      activeStyle = styleKey;
      return { map, day };
    } catch (error) {
      container.remove();
      throw error;
    }
  }).catch(error => {
    mapPromise = null;
    throw error;
  });
}

export function preloadPositron(theme, tileUrl) {
  void getAssets(theme, tileUrl).catch(() => {});
}

function nightPaint() {
  darkStylePromise ??= json("./positron-night.json").catch(error => {
    darkStylePromise = null;
    throw error;
  });
  return darkStylePromise;
}

async function styleFor(day, theme, names) {
  const base = theme === "light" ? day : nightPositron(day, await nightPaint());
  const style = { ...base, transition: { duration: 0, delay: 0 } };
  // Place names are screen-space text in Cesium. Only street names and shields
  // need to follow the road geometry, and then only at street scale.
  style.layers = style.layers.flatMap(layer => {
    if (layer.type !== "symbol") return [layer];
    if (!names || layer["source-layer"] !== "transportation_name") return [];
    return [{ ...layer, minzoom: Math.max(14, layer.minzoom ?? 0) }];
  });
  return style;
}

async function render(group) {
  const { map, day } = await getMap(group);
  const style = group.styleKey !== activeStyle ? await styleFor(day, group.theme, group.names) : null;
  const { center, zoom } = group.frame;
  return new Promise((resolve, reject) => {
    let tileError;
    const stop = () => {
      clearTimeout(timer);
      map.off("idle", idle);
      map.off("error", onError);
    };
    const onError = ({ sourceId, error }) => {
      if (sourceId || error?.url) tileError = error;
    };
    const idle = () => {
      stop();
      if (tileError) { reject(tileError); return; }
      // Copy synchronously. The next batch is free to reuse MapLibre's drawing buffer.
      const canvas = document.createElement("canvas");
      const image = map.getCanvas();
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext("2d").drawImage(image, 0, 0);
      resolve(canvas);
    };
    const timer = setTimeout(() => {
      stop();
      reject(new DOMException("Positron tile batch timed out", "TimeoutError"));
    }, TILE_TIMEOUT);
    map.on("idle", idle);
    map.on("error", onError);
    try {
      if (style) {
        map.setStyle(style);
        activeStyle = group.styleKey;
      }
      map.jumpTo({ center, zoom });
      map.triggerRepaint();
    } catch (error) {
      stop();
      reject(error);
    }
  });
}

function discardCancelled() {
  for (const group of pending.values()) {
    if (group.started || group.requests.some(request => !request?.cancelled)) continue;
    pending.delete(group.key);
    group.resolve(null);
  }
}

function pump() {
  if (working || !pending.size) return;
  discardCancelled();
  const group = pending.values().next().value;
  if (!group) return;
  group.started = true;
  working = true;
  Promise.resolve().then(() => Date.now() >= retryAfter ? render(group) : null)
    .then(canvas => {
      if (canvas) {
        cache.set(group.key, canvas);
        if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
      }
      group.resolve(canvas);
    }).catch(error => {
      // A single upstream tile failure should not downgrade all the neighbouring tiles.
      if (!mapPromise || error.name === "TimeoutError") retryAfter = Date.now() + 5000;
      console.debug("Positron tile fallback", group.key, error.message);
      group.resolve(null);
    }).finally(() => {
      pending.delete(group.key);
      working = false;
      pump();
    });
}

function crop(canvas, { cropX, cropY, worldTop, worldBottom }) {
  const size = TILE * PIXEL_RATIO;
  const tile = new OffscreenCanvas(size, size);
  const paint = tile.getContext("2d");
  // Bake texture orientation into the pixels. Safari can ignore flipY options on
  // createImageBitmap when it crops, reversing the latitude within each tile.
  paint.setTransform(1, 0, 0, -1, 0, size);
  paint.drawImage(canvas, cropX, cropY, size, size, 0, 0, size, size);
  if (worldTop < POLAR_FADE || worldBottom > 1 - POLAR_FADE) {
    // Web Mercator ends at ~85°. Blend into the geographic overview at both poles.
    const span = worldBottom - worldTop;
    const alpha = y => Math.max(0, Math.min(1, Math.min(y, 1 - y) / POLAR_FADE));
    const fade = paint.createLinearGradient(0, 0, 0, size);
    fade.addColorStop(0, `rgba(0,0,0,${alpha(worldTop)})`);
    for (const end of [POLAR_FADE, 1 - POLAR_FADE]) {
      if (end > worldTop && end < worldBottom) fade.addColorStop((end - worldTop) / span, "#000");
    }
    fade.addColorStop(1, `rgba(0,0,0,${alpha(worldBottom)})`);
    paint.globalCompositeOperation = "destination-in";
    paint.fillStyle = fade;
    paint.fillRect(0, 0, size, size);
  }
  return tile.transferToImageBitmap();
}

// undefined means Cesium should retry when the bounded queue has room.
export function requestPositron(x, y, z, theme, tileUrl, request, fallback, names = true) {
  if (Date.now() < retryAfter) return fallback();
  const frame = positronTileFrame(x, y, z);
  const styleKey = `${theme}/${names}`;
  const key = `${styleKey}/${frame.key}`;
  const previous = cache.get(key);
  if (previous) {
    cache.delete(key);
    cache.set(key, previous);
    return Promise.resolve(crop(previous, frame));
  }
  let group = pending.get(key);
  if (!group) {
    if (pending.size >= MAX_PENDING) {
      discardCancelled();
      if (pending.size >= MAX_PENDING) return undefined;
    }
    let resolve;
    const result = new Promise(done => { resolve = done; });
    group = { key, frame, theme, names, styleKey, tileUrl, result, resolve, requests: [], started: false };
    pending.set(key, group);
  }
  group.requests.push(request);
  pump();
  return group.result.then(canvas => {
    if (request?.cancelled) return undefined;
    if (canvas) return crop(canvas, frame);
    const image = fallback(true);
    if (!image) throw new Error("Street tiles are busy");
    return image;
  });
}
