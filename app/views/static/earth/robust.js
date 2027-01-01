// Rendering robustness: how much this device can hold, tile requests that survive rate limits and
// flaky networks, and a frame-rate watch that trades detail for smoothness when the GPU falls behind.

import * as Cesium from "../vendor/cesium/index.js";

/** Memory and detail budget for this device, from navigator.deviceMemory, cores and pointer type. */
export function deviceBudget() {
  const memory = navigator.deviceMemory || 8; // GB, rounded down by the browser; unknown means desktop
  const cores = navigator.hardwareConcurrency || 4;
  const touch = matchMedia("(pointer: coarse)").matches;
  const tier = memory <= 2 || cores <= 2 ? "low" : memory <= 4 || touch ? "medium" : "high";
  return {
    tier,
    globeTiles: { low: 220, medium: 440, high: 900 }[tier],
    cityMeshMB: { low: 96, medium: 192, high: 384 }[tier],
    photorealMB: { low: 256, medium: 384, high: 1536 }[tier],
    buildingTiles: { low: 16, medium: 28, high: 48 }[tier],
    aircraftModels: { low: 12, medium: 24, high: 40 }[tier],
    shipModels: { low: 10, medium: 20, high: 30 }[tier],
    transitModels: { low: 12, medium: 25, high: 40 }[tier],
    siteModels: { low: 10, medium: 24, high: 45 }[tier],
  };
}

// Statuses worth asking again: rate limits, gateway errors, and network failures (status undefined).
const retryable = (status) => status === undefined || status === 0 || status === 408 || status === 425 || status === 429 || status >= 500;

/**
 * A Cesium Resource that retries a failed tile up to four times, waiting 0.5, 1, 2 then 4 s (plus a
 * little jitter, so a burst of failures does not come back as a burst), and longer when the server
 * says how long with Retry-After.
 */
export function retryingResource(url, attempts = 4) {
  const tries = new WeakMap();
  return new Cesium.Resource({
    url,
    retryAttempts: attempts,
    retryCallback(resource, error) {
      const status = error?.statusCode;
      if (!retryable(status)) return Promise.resolve(false);
      const attempt = (tries.get(resource) ?? 0) + 1;
      tries.set(resource, attempt);
      const after = Number(error?.response?.headers?.["retry-after"]);
      const wait = Number.isFinite(after) && after > 0 ? Math.min(30, after) * 1000 : 500 * 2 ** Math.min(4, attempt - 1);
      return new Promise((resolve) => setTimeout(() => resolve(true), wait + Math.random() * 250));
    },
  });
}

/** Retries a promise-returning function with exponential back-off. */
export async function withRetry(task, { attempts = 3, base = 400 } = {}) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await task(attempt);
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, base * 2 ** attempt + Math.random() * 150));
    }
  }
  throw lastError;
}

/**
 * Watches the frame rate while the scene is animating and sheds load in steps when it stays slow.
 * It never coarsens the ground imagery or terrain (that reads as a blurry map, which is worse than a
 * slower frame); it trims the expensive extras instead: coarser photoreal and city-mesh tiles, a
 * smaller ring of 3D building tiles (earth.lightDetail), then at most 10% fewer pixels. Detail comes
 * back after a few seconds of quick frames, or of rest (the scene renders on request, so an idle
 * globe produces no frames to measure).
 */
export function createFrameMonitor(earth, { onChange } = {}) {
  const { viewer, scene } = earth;
  const base = { resolution: viewer.resolutionScale };
  const steps = [
    { resolution: 1, tileError: 0, light: false },
    { resolution: 1, tileError: 8, light: true },
    { resolution: 0.9, tileError: 16, light: true },
  ];
  let level = 0;
  let last = 0;
  let frames = [];
  let since = performance.now();
  let manual = false;

  function apply() {
    const step = steps[level];
    viewer.resolutionScale = base.resolution * step.resolution;
    earth.lightDetail = step.light;
    for (const tileset of [earth.photoreal, earth.cityMesh]) {
      if (tileset && !tileset.isDestroyed?.()) {
        tileset._panoptaBaseError ??= tileset.maximumScreenSpaceError;
        tileset.maximumScreenSpaceError = tileset._panoptaBaseError + step.tileError;
      }
    }
    onChange?.(level);
    scene.requestRender();
  }

  scene.postRender.addEventListener(() => {
    const now = performance.now();
    const gap = now - last;
    last = now;
    // A gap over 200 ms is an idle pause between requested frames, not a slow frame.
    if (gap > 200 || manual) return;
    frames.push(gap);
    if (frames.length < 90) return;
    const fps = 1000 / (frames.reduce((a, b) => a + b, 0) / frames.length);
    frames = [];
    const want = Math.min(60, Math.max(24, earth.governor?.rate || 30));
    if (fps < want * 0.55 && level < steps.length - 1 && now - since > 3000) {
      level++; since = now; apply();
    } else if (fps > want * 0.9 && level > 0 && now - since > 8000) {
      level--; since = now; apply();
    }
  });
  // At rest, step back up one level every 4 s.
  setInterval(() => {
    const now = performance.now();
    if (!manual && level > 0 && now - last > 1500 && now - since > 4000) { level--; since = now; frames = []; apply(); }
  }, 1000);

  return {
    get level() { return level; },
    get fps() { return frames.length ? 1000 / (frames.reduce((a, b) => a + b, 0) / frames.length) : null; },
    /** Pin a detail level (0 = full) or hand control back with null. */
    set(value) {
      manual = value != null;
      level = Math.max(0, Math.min(steps.length - 1, value ?? 0));
      apply();
    },
    // The Globe panel's resolution slider changes the base this works from.
    rebase() { base.resolution = viewer.resolutionScale / steps[level].resolution; },
  };
}

/**
 * Whether a tile is one flat shade of gray: a placeholder, not a photo. Under load Esri sometimes answers a
 * real tile with its grey "Map data not yet available" image, and variants of it slip past the one-image
 * check, painting grey bands across the map at some zooms. Real imagery is never a single neutral grey
 * (water is blue, snow and salt flats carry texture), so such a tile is dropped and its parent shows instead.
 */
export function isFlatGray(pixels) {
  let sum = 0, sumSquares = 0, count = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
    if (Math.max(r, g, b) - Math.min(r, g, b) > 8) return false;
    const light = (r + g + b) / 3;
    sum += light; sumSquares += light * light; count++;
  }
  if (!count) return false;
  const mean = sum / count;
  return mean > 80 && mean < 235 && sumSquares / count - mean * mean < 16;
}

/** How much of the far mosaic shows at camera height `height` (m): 1 above the fade, 0 below, eased between. */
export function farMosaicAlpha(height, [near, far]) {
  const t = Math.min(1, Math.max(0, (height - near) / (far - near)));
  return t * t * (3 - 2 * t);
}

/** `exact` when it answers within `wait` ms, else the first of it and `rough()` with a value within `most` ms, else 0. */
export async function soonest(exact, rough, wait, most) {
  const after = (ms) => new Promise((resolve) => setTimeout(resolve, ms, null));
  const coarse = rough(), late = after(most);
  const height = await Promise.race([exact, after(wait)]);
  if (height !== null) return height;
  const some = (asked) => asked.then((value) => value ?? new Promise(() => {}));
  const none = Promise.all([exact, coarse]).then(() => null);
  return await Promise.race([some(exact), some(coarse), none, late]) ?? 0;
}
