// Pure layer bookkeeping shared by the layer engine and the other modules that add imagery. Nothing here
// touches Cesium or the page, so every rule can be tested in Node: where an imagery layer goes in the
// stack, when a tile layer really needs new tiles, whether a refresh changed anything worth redrawing,
// and which icons sit inside the view.

// Imagery bands, bottom to top. Anything without a band (Cesium's own preview, the basemaps) counts as
// the base, so a data overlay can never slide under the ground imagery it is meant to sit on.
export const BANDS = Object.freeze({ base: 0, dated: 10, overlay: 20, field: 30 });

/** The index at which a layer of `band` goes, given the bands of the layers already stacked (bottom first).
 * It lands above everything of its own band and below everything higher, so equal bands keep their order
 * of arrival and a refresh put back at its old index does not jump over its neighbours. */
export function insertionIndex(bands, band) {
  let index = 0;
  for (let i = 0; i < bands.length; i++) if (bands[i] <= band) index = i + 1;
  return index;
}

/** Add `layer` to a Cesium ImageryLayerCollection (or anything with length/get/add) inside `band`. */
export function placeImagery(collection, layer, band, rank = 0) {
  const bands = [];
  for (let i = 0; i < collection.length; i++) bands.push(bandValue(collection.get(i)));
  layer._band = band;
  layer._rank = rank;
  collection.add(layer, insertionIndex(bands, band + rank));
  return layer;
}

// Overlays of the same band are ordered by catalog position (a fraction of a band), so turning layers on
// in any order still gives one stable stack.
function bandValue(layer) {
  if (layer?._band === undefined) return BANDS.base;
  return layer._band + (layer._rank ?? 0);
}

/** A rank inside a band from a catalog position: 0 for the first layer, approaching 1 for the last. */
export function rankOf(position, total) {
  if (!Number.isFinite(position) || position < 0 || !total) return 0;
  return Math.min(0.999, position / (total + 1));
}

// --- Tile URLs -------------------------------------------------------------------------------------

export const hasArchiveDate = (layer) => layer?.id === "meteor-archive" ||
  (layer?.tiles ?? []).some((url) => url.includes("{archive-date}") || url.includes("{archive-year}"));

const fromNowCoast = (url) => url.startsWith("https://nowcoast.noaa.gov/");

export const isTimed = (layer) => layer?.mode === "tiles" && (layer.tiles ?? []).some(fromNowCoast);

/** Whether a tile layer's pictures change while it is on. Our own tile proxies (radar, traffic, fishing)
 * and nowCOAST do; a fixed map overlay (sea marks, pistes, the seafloor) does not and is never refetched. */
export function isLive(layer, template = layer?.tiles?.[0] ?? "") {
  if (!layer || layer.mode !== "tiles") return false;
  if (fromNowCoast(template)) return true;
  return template.startsWith("/api/") && (layer.refresh ?? 86400) < 86400;
}

/** Whether a tile template asks for tiles in plain longitude and latitude (a WMS in EPSG:4326) rather
 * than Web Mercator. Such a layer needs Cesium's geographic tiling scheme, or its tiles land stretched. */
export const isGeographic = (template = "") => template.includes("{bbox-epsg-4326}");

/** The URL Cesium fetches for a tile layer. Only the parts that really change (the imagery day, a live
 * layer's refresh period, the weather timeline's frame) change it, so the same URL means the same tiles. */
export function tileUrl(layer, template, { now = Date.now(), tileTime = null, archiveDay = null, origin = "", daysBack = 0 } = {}) {
  const day = new Date(now - ((layer.lag_days ?? 2) + daysBack) * 86400000).toISOString().slice(0, 10);
  const year = Number(archiveDay?.slice(0, 4));
  const forestYear = year >= 2001 && year <= 2024 ? `&start_year=${year}&end_year=${year}` : "";
  let url = (template.startsWith("/") ? origin + template : template)
    .replace("{imagery-date}", day)
    .replace("{archive-date}", archiveDay || day)
    .replace("{archive-year}", forestYear)
    .replace("{bbox-epsg-3857}", "{westProjected},{southProjected},{eastProjected},{northProjected}")
    .replace("{bbox-epsg-4326}", "{westDegrees},{southDegrees},{eastDegrees},{northDegrees}")
    .replace("{-y}", "{reverseY}");
  const period = Math.floor(now / (Math.max(60, layer.refresh ?? 300) * 1000));
  if (fromNowCoast(template)) {
    url += tileTime ? `&TIME=${encodeURIComponent(tileTime)}` : `&_refresh=${period}`;
  } else if (isLive(layer, template)) {
    url += `${url.includes("?") ? "&" : "?"}_v=${period}`;
  }
  return url;
}

/** How long until a tile layer's URL can next change, in milliseconds (at least a minute). */
export function nextTileChange(layer, now = Date.now()) {
  const dayMs = 86400000;
  if (!isLive(layer)) return Math.max(60000, dayMs - (now % dayMs) + 1000);
  const period = Math.max(60, layer.refresh ?? 300) * 1000;
  return Math.max(60000, period - (now % period) + 250);
}

// --- Feature colours -------------------------------------------------------------------------------

const HEX6 = /^#[0-9a-f]{6}$/i;

/** The colour a point icon is drawn in: the feature's own `_tint` (or the older `_color`) when it is a plain
 * six-digit hex colour, otherwise the layer's. Icons add their own alpha to the hex, so any other form
 * (a name, rgba, three digits) would draw a broken gradient and falls back instead. Icons are cached per
 * colour, so a few dozen tints cost a few dozen small canvases, not one per feature. */
export function pointTint(properties, fallback) {
  const own = properties?._tint ?? properties?._color;
  return typeof own === "string" && HEX6.test(own) ? own.toLowerCase() : fallback;
}

// --- Redraw signatures -----------------------------------------------------------------------------

// FNV-1a over a string, folded into a running 32-bit hash.
function mix(hash, text) {
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function firstPosition(geometry) {
  let c = geometry?.coordinates;
  while (Array.isArray(c) && Array.isArray(c[0])) c = c[0];
  return Array.isArray(c) ? c : null;
}

function lastPosition(geometry) {
  let c = geometry?.coordinates;
  while (Array.isArray(c) && Array.isArray(c.at(-1))) c = c.at(-1);
  return Array.isArray(c) ? c : null;
}

/** A fingerprint of what a set of features looks like on screen and in its cards. Two refreshes with the
 * same fingerprint draw the same picture, so the second one skips the rebuild. It covers every property
 * (a changed magnitude, colour or status shows), both ends of each shape and the vertex count. */
export function featureSignature(features) {
  let hash = mix(2166136261, String(features.length));
  for (const feature of features) {
    const geometry = feature?.geometry;
    const first = firstPosition(geometry);
    const last = lastPosition(geometry);
    hash = mix(hash, `${geometry?.type}|${first?.[0]},${first?.[1]}|${last?.[0]},${last?.[1]}|${vertexCount(geometry?.coordinates)}`);
    const properties = feature?.properties;
    if (properties) for (const key in properties) hash = mix(hash, `${key}=${scalar(properties[key])};`);
  }
  return hash;
}

function vertexCount(c) {
  if (!Array.isArray(c)) return 0;
  if (!Array.isArray(c[0])) return 1;
  let count = 0;
  for (const part of c) count += vertexCount(part);
  return count;
}

function scalar(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

// --- Spatial grid ------------------------------------------------------------------------------------

/** A coarse grid over point positions ([lon, lat] per index), so work near the view (lifting icons onto
 * the terrain) visits the few cells in view instead of every icon of a 20,000-point layer. */
export function buildGrid(positions, cellDegrees = 1) {
  const cells = new Map();
  for (let i = 0; i < positions.length; i++) {
    const [lon, lat] = positions[i] ?? [];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const key = cellKey(lon, lat, cellDegrees);
    let list = cells.get(key);
    if (!list) cells.set(key, (list = []));
    list.push(i);
  }
  return { cells, size: cellDegrees };
}

function cellKey(lon, lat, size) {
  return `${Math.floor(lon / size)}:${Math.floor(lat / size)}`;
}

/** Indices of the points whose cells overlap a view box in degrees (west may exceed east across 180°). */
export function indicesInView(grid, { west, south, east, north }, pad = 0) {
  if (!grid) return [];
  const { cells, size } = grid;
  const out = [];
  const spans = west <= east ? [[west - pad, east + pad]] : [[west - pad, 180], [-180, east + pad]];
  const y0 = Math.floor((south - pad) / size);
  const y1 = Math.floor((north + pad) / size);
  // A view wider than the grid would visit more empty cells than points: walk the points instead.
  const span = spans.reduce((sum, [a, b]) => sum + (b - a), 0);
  if ((span / size) * (y1 - y0 + 1) > cells.size * 4) {
    for (const [key, list] of cells) {
      const [cx, cy] = key.split(":").map(Number);
      if (cy < y0 || cy > y1) continue;
      if (spans.some(([a, b]) => cx >= Math.floor(a / size) && cx <= Math.floor(b / size))) out.push(...list);
    }
    return out;
  }
  for (const [a, b] of spans) {
    for (let x = Math.floor(a / size); x <= Math.floor(b / size); x++) {
      for (let y = y0; y <= y1; y++) {
        const list = cells.get(`${x}:${y}`);
        if (list) out.push(...list);
      }
    }
  }
  return out;
}

/** The compass course of something that moves, in degrees, or null. */
export function headingOf(properties) {
  const value = Number(properties["Track (°)"] ?? properties["Course (°)"] ?? properties["Heading (°)"]);
  return Number.isFinite(value) && value >= 0 && value < 360 ? value : null;
}

const EARTH_AROUND = 40075016.686;
/** How high (m above the ground) to stop so that a layer needing `zoom` is well inside its range. */
export const heightFor = (zoom) => (EARTH_AROUND / (1.2 * 2 ** (zoom + 1))) * 0.6;
