// Pictures for the raster layers, with two things Cesium's own tile provider does not do:
//  - aerial photos are kept in the browser between visits. Many photo services draw every picture when it is
//    asked for, which can take seconds; a picture that was seen once then opens at once;
//  - a layer can take its far view from one service and its close view from another.
// It also counts what arrives, so a service that is down can be named instead of leaving an empty globe.

import { Cesium } from "./scene.js";

const STORE = "panopta-photos-1";
// About 300 MB at the usual size of a picture. The oldest go first.
const MOST_KEPT = 5000, DROP_AT_ONCE = 600;
const KEEP_DAYS = 60;
const AGE_HEADER = "x-kept-at";

/** The first zoom to ask pictures for: far enough out that about four of them cover the area. Asking a state's
 *  service for the whole world gives a speck, and some answer with nothing at all. */
export function firstZoom(layer) {
  if (Number.isFinite(layer.first_zoom)) return layer.first_zoom;
  if (!layer.photo || !layer.bbox) return 0;
  const [west, south, east, north] = layer.bbox;
  const span = Math.max(1e-3, east - west, (north - south) * 1.4);
  return Math.max(0, Math.min(layer.max_zoom ?? 18, Math.floor(Math.log2(360 / span))));
}

/** The address of one picture. `edges` is the tile's box in the projection's own units, asked for only when used. */
export function fillTile(template, x, y, level, edges) {
  let url = template.replace("{z}", level).replace("{x}", x).replace("{y}", y).replace(/\{(?:-y|reverseY)\}/, 2 ** level - 1 - y);
  if (url.includes("{bbox-epsg-3857}")) url = url.replace("{bbox-epsg-3857}", edges(x, y, level).join(","));
  return url;
}

/** The ready-made tiles that stand in for one picture of a slow source, or null where its own is wanted. A
 *  512 px picture is put together from the four tiles of the next zoom, so it is as sharp as its neighbours. */
export function overviewParts(layer, x, y, level) {
  const { overview_tiles: tiles, overview_min_zoom: least = 0, overview_max_zoom: most = 0, tile_size: size = 256 } = layer;
  const step = size > 256 ? 1 : 0;
  if (!tiles || level < least || level + step > most) return null;
  if (!step) return [{ url: fillTile(tiles, x, y, level), left: 0, top: 0 }];
  return [[0, 0], [1, 0], [0, 1], [1, 1]].map(([i, j]) =>
    ({ url: fillTile(tiles, x * 2 + i, y * 2 + j, level + 1), left: i * 256, top: j * 256 }));
}

/** Counts what a source sends: "ok" once a picture arrives, "down" when only failures do, and "empty" when it
 *  answers but has no picture for any place in the view. */
export function createWatch({ failures = 4, onChange = () => {} } = {}) {
  let state = "waiting", bad = 0, missing = 0;
  const become = (next) => { if (next !== state) { state = next; onChange(state); } };
  return {
    get state() { return state; },
    good() { bad = missing = 0; become("ok"); },
    bad(error) {
      bad += 1;
      if (error?.statusCode === 404) missing += 1;
      // A few holes at the edge of an area are normal, so a source that has worked gets more patience.
      if (bad >= (state === "ok" ? failures * 4 : failures)) become(missing === bad ? "empty" : "down");
    },
    late() { if (state === "waiting") become("down"); },
  };
}

// --- The pictures kept in the browser --------------------------------------------------------------

let opening = null, kept = new Set(), store = null, trimming = false;

function openStore() {
  opening ??= (async () => {
    try {
      store = await caches.open(STORE);
      kept = new Set((await store.keys()).map((request) => request.url));
    } catch { store = null; } // private windows and plain http addresses have no such store
  })();
  return opening;
}

async function fromStore(url) {
  const held = await store.match(url);
  if (!held) { kept.delete(url); return null; }
  if (Date.now() - Number(held.headers.get(AGE_HEADER)) > KEEP_DAYS * 86400e3) {
    kept.delete(url);
    void store.delete(url);
    return null;
  }
  return held.blob();
}

async function keep(url, blob) {
  if (!store) return;
  try {
    await store.put(url, new Response(blob, { headers: { "content-type": blob.type, [AGE_HEADER]: String(Date.now()) } }));
    kept.add(url);
    if (kept.size > MOST_KEPT && !trimming) {
      trimming = true;
      for (const old of [...kept].slice(0, DROP_AT_ONCE)) { kept.delete(old); await store.delete(old); }
      trimming = false;
    }
  } catch { trimming = false; } // the disk is full: the pictures still show, they are only not kept
}

// How the globe wants its pictures: upside down, colours as they are.
const FOR_GLOBE = { imageOrientation: "flipY", premultiplyAlpha: "none", colorSpaceConversion: "default" };

async function decode(blob, options = FOR_GLOBE) {
  // Some map servers send real pictures as "application/octet-stream", so only what is plainly text is refused.
  if (blob.type.startsWith("text/") || /json|xml/.test(blob.type)) throw new Error("not a picture");
  return createImageBitmap(blob, options);
}

const absolute = (url) => new URL(url, location.href).href;

/** Make a provider's pictures come from the store when they are there, and count what the source sends. */
export function photoProvider(provider, layer) {
  void openStore();
  const { tilingScheme } = provider;
  const edges = (x, y, level) => {
    const box = tilingScheme.tileXYToNativeRectangle(x, y, level);
    return [box.west, box.south, box.east, box.north];
  };
  const load = (url, request, options) => new Cesium.Resource({ url, request }).fetchBlob()?.then(async (blob) => {
    const image = await decode(blob, options);
    void keep(url, blob);
    return image;
  });
  // From the store when it is there, else from the source. Undefined when Cesium's queue is full.
  const get = (url, request, options) => (store && kept.has(url)
    ? fromStore(url).then((blob) => (blob ? decode(blob, options) : load(url, undefined, options))) : load(url, request, options));

  async function join(parts) {
    const images = await Promise.all(parts.map(({ url }) => get(absolute(url), undefined, {})));
    const canvas = new OffscreenCanvas(512, 512), context = canvas.getContext("2d");
    images.forEach((image, index) => { context.drawImage(image, parts[index].left, parts[index].top); image.close(); });
    return createImageBitmap(canvas, FOR_GLOBE);
  }

  provider.requestImage = (x, y, level, request) => {
    const own = (again) => get(absolute(fillTile(layer.tiles[0], x, y, level, edges)), again);
    const parts = overviewParts(layer, x, y, level);
    if (!parts) return own(request);
    // Where the ready-made pictures have a hole, the layer's own service still draws one.
    return (parts.length > 1 ? join(parts) : get(absolute(parts[0].url))).catch(() => own());
  };
  return provider;
}

/** Tell `watch` about every picture a provider delivers or fails to, and `onPicture` when one is ready to draw. */
export function watchProvider(provider, watch, { patience = 20000, onPicture = () => {} } = {}) {
  const request = provider.requestImage.bind(provider);
  let timer = 0;
  provider.requestImage = (...args) => {
    const pending = request(...args);
    if (!pending) return pending; // Cesium's own queue is full: it asks again
    if (watch.state === "waiting" && !timer) timer = setTimeout(watch.late, patience);
    return Promise.resolve(pending).then((image) => { clearTimeout(timer); watch.good(); onPicture(); return image; },
      (error) => { watch.bad(error); throw error; });
  };
  return () => clearTimeout(timer);
}
