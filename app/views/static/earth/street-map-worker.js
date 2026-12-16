// Paints street tiles from OpenMapTiles vector data, away from the main thread (see street-map.js).
// In: {id, url, theme, names, z, span, column, row, top, bottom}, or {warm: url} to fetch and decode ahead.
// Out: {id, image} or {id, error}.

import { readLayers } from "../city-mvt.js";
import { streetBytes } from "./street-tiles-worker.js";
import { matches, nightPositron, paintLayers, polarAlpha, polarStops, touchesPole } from "./positron.js";

const SIZE = 512;
const RATIO = 2; // canvas pixels per style pixel
const DECODED = 24;
const NAMES_FROM = 15;
const BATCH_POINTS = 600; // a path with a whole city in it draws far slower than the same shapes in small paths
const FIELDS = new Set(["class", "subclass", "brunnel", "admin_level", "maritime", "disputed", "claimed_by", "service", "name", "ref"]);
// Not ferries, whose names would float on open water, or railways.
const STREETS = new Set(["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service", "track", "path"]);
const TEXT = { light: { color: "#454545", halo: "#f2f3f0" }, dark: { color: "#e5e5e3", halo: "#4e504c" } };

const canvas = new OffscreenCanvas(SIZE, SIZE);
const context = canvas.getContext("2d");

const read = async (name) => {
  const response = await fetch(new URL(name, import.meta.url), { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`Street style HTTP ${response.status}`);
  return response.json();
};
let stylesPromise;
function styles() {
  stylesPromise ??= Promise.all([read("./positron.json"), read("./positron-night.json")]).then(([day, paint]) => {
    const night = nightPositron(day, paint);
    const themed = style => ({ layers: paintLayers(style), land: style.layers.find(({ type }) => type === "background").paint["background-color"] });
    return { light: themed(day), dark: themed(night) };
  }).catch((error) => {
    stylesPromise = null;
    throw error;
  });
  return stylesPromise;
}

const tiles = new Map(); // URL → Promise of the decoded tile, oldest first

// Twice the signed area. Outer rings and holes turn opposite ways.
function turn(ring) {
  let sum = 0;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) sum += ring[j] * ring[i + 1] - ring[i] * ring[j + 1];
  return sum;
}

// The tiles join every building of one height, or every stretch of one kind of road, into a single feature.
// Painting only what a tile shows needs them apart: one piece per line, or per outer ring with its holes.
function pieces({ properties, rings }, type) {
  const found = [];
  for (const ring of rings) {
    if (type === 3 && found.length && turn(ring) < 0) { found.at(-1).rings.push(ring); continue; }
    let west = Infinity, north = Infinity, east = -Infinity, south = -Infinity;
    for (let i = 0; i < ring.length; i += 2) {
      west = Math.min(west, ring[i]); east = Math.max(east, ring[i]);
      north = Math.min(north, ring[i + 1]); south = Math.max(south, ring[i + 1]);
    }
    found.push({ type, properties, rings: [ring], west, north, east, south });
  }
  return found;
}

// Filters do not depend on the zoom, so each style layer's features are picked once for every child tile.
async function decode(url) {
  const [{ light: { layers } }, bytes] = await Promise.all([styles(), streetBytes(url)]);
  const wanted = [...new Set(layers.map(({ source }) => source))];
  const read = [[3, readLayers(bytes, wanted, 3, FIELDS)], [2, readLayers(bytes, [...wanted, "transportation_name"], 2, FIELDS)]]
    .map(([type, found]) => [type, Object.fromEntries(Object.entries(found).map(([name, { extent, features }]) =>
      [name, { extent, features: features.flatMap(feature => pieces(feature, type)) }]))]);
  const byType = Object.fromEntries(read);
  const groups = new Map();
  for (const { id, type, source, filter } of layers) {
    const layer = byType[type === "fill" ? 3 : 2][source];
    const features = layer?.features.filter(feature => matches(filter, feature));
    if (features?.length) groups.set(id, { extent: layer.extent, features });
  }
  const named = byType[2].transportation_name;
  return { groups, names: named && { ...named, features: named.features.filter(({ properties }) => STREETS.has(properties.class)) } };
}

function tile(url) {
  const found = tiles.get(url);
  tiles.delete(url);
  const decoded = found ?? decode(url);
  tiles.set(url, decoded);
  if (!found) decoded.catch(() => { if (tiles.get(url) === decoded) tiles.delete(url); });
  while (tiles.size > DECODED) tiles.delete(tiles.keys().next().value);
  return decoded;
}

// Features touching this part of the source tile, with room for the width of their lines.
function visible({ extent, features }, { span, column, row }, pad) {
  const step = extent / span, margin = pad / SIZE * step;
  const west = column * step - margin, east = (column + 1) * step + margin;
  const north = row * step - margin, south = (row + 1) * step + margin;
  return features.filter(f => f.east >= west && f.west <= east && f.south >= north && f.north <= south);
}

// Adds features to one path and draws it whenever it holds `limit` numbers.
function draw(features, scale, left, top, closed, limit, finish) {
  let size = 0;
  context.beginPath();
  for (const { rings } of features) {
    for (const ring of rings) {
      context.moveTo(ring[0] * scale - left, ring[1] * scale - top);
      for (let i = 2; i < ring.length; i += 2) context.lineTo(ring[i] * scale - left, ring[i + 1] * scale - top);
      if (closed) context.closePath();
      size += ring.length;
    }
    if (size < limit) continue;
    finish();
    context.beginPath();
    size = 0;
  }
  if (size) finish();
}

function drawNames(features, scale, left, top, { color, halo }) {
  const used = [];
  const drawn = new Set();
  context.font = "500 21px 'Noto Sans', system-ui, sans-serif";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.lineJoin = "round";
  context.fillStyle = color;
  context.strokeStyle = halo;
  context.lineWidth = 4;
  for (const { properties, rings } of features) {
    const name = properties.name || properties.ref;
    if (!name || drawn.has(name) || name.length > 38) continue;
    const width = context.measureText(name).width;
    const radius = width / 2 + 8;
    let best = null;
    for (const ring of rings) for (let i = 2; i < ring.length; i += 2) {
      const dx = (ring[i] - ring[i - 2]) * scale, dy = (ring[i + 1] - ring[i - 1]) * scale;
      const length = Math.hypot(dx, dy);
      if (length < width + 12 || (best && length <= best.length)) continue;
      const startX = ring[i - 2] * scale - left, startY = ring[i - 1] * scale - top;
      const inset = Math.min(0.5, radius / length);
      const middle = ((SIZE / 2 - startX) * dx + (SIZE / 2 - startY) * dy) / (length * length);
      const t = Math.max(inset, Math.min(1 - inset, middle));
      const x = startX + dx * t, y = startY + dy * t;
      // A name crossing the tile's edge would be cut, because the next tile places its own.
      const reachX = Math.abs(dx / length) * radius + 14, reachY = Math.abs(dy / length) * radius + 14;
      if (x < reachX || x > SIZE - reachX || y < reachY || y > SIZE - reachY) continue;
      if (used.some(other => Math.hypot(x - other.x, y - other.y) < radius + other.radius)) continue;
      best = { x, y, length, radius, angle: Math.atan2(dy, dx) };
    }
    if (!best) continue;
    const { x, y, angle } = best;
    context.save();
    context.translate(x, y);
    context.rotate(Math.abs(angle) > Math.PI / 2 ? angle - Math.sign(angle) * Math.PI : angle);
    context.strokeText(name, 0, 0);
    context.fillText(name, 0, 0);
    context.restore();
    used.push(best);
    drawn.add(name);
    if (used.length === 12) break;
  }
}

function paint({ groups, names: streets }, { layers, land }, job) {
  const { z, theme, names, span, column, row, top: worldTop, bottom: worldBottom } = job;
  const zoom = z - 1; // the style counts zooms for 512 px tiles, Cesium for 256 px ones
  const left = column * SIZE, top = row * SIZE;
  // Cesium expects ImageBitmap imagery south edge first.
  context.setTransform(1, 0, 0, -1, 0, SIZE);
  context.globalCompositeOperation = "source-over";
  context.globalAlpha = 1;
  context.fillStyle = land;
  context.fillRect(0, 0, SIZE, SIZE);
  for (const layer of layers) {
    const group = groups.get(layer.id);
    if (!group || zoom < layer.minzoom || zoom >= layer.maxzoom) continue;
    const opacity = layer.opacity(zoom);
    const width = layer.type === "line" ? layer.width(zoom) * RATIO : 1;
    if (opacity <= 0 || width < 0.1) continue;
    const features = visible(group, job, width + 2);
    if (!features.length) continue;
    const fill = layer.type === "fill";
    const color = layer.color(zoom);
    context.globalAlpha = opacity;
    if (fill) {
      context.fillStyle = color;
      context.strokeStyle = layer.outline ?? color;
      context.lineWidth = 1;
      context.lineJoin = "round";
      context.setLineDash([]);
    } else {
      context.strokeStyle = color;
      context.lineWidth = width;
      context.lineCap = layer.cap;
      context.lineJoin = layer.join;
      context.setLineDash(layer.dash ? layer.dash.map(part => part * width) : []);
    }
    // Batches of a see-through colour would show where they overlap, so those stay in one path.
    const limit = opacity < 0.9 || color.startsWith("hsla") ? Infinity : 2 * BATCH_POINTS;
    draw(features, SIZE * span / group.extent, left, top, fill, limit, () => {
      if (fill) context.fill();
      if (!fill || layer.outline) context.stroke();
    });
  }
  context.globalAlpha = 1;
  context.setLineDash([]);
  if (names && z >= NAMES_FROM && streets) {
    drawNames(visible(streets, job, 0), SIZE * span / streets.extent, left, top, TEXT[theme]);
  }
  if (touchesPole(worldTop, worldBottom)) {
    // Blend into the overview picture, which covers the poles.
    const fade = context.createLinearGradient(0, 0, 0, SIZE);
    for (const y of [worldTop, ...polarStops(worldTop, worldBottom), worldBottom]) {
      fade.addColorStop((y - worldTop) / (worldBottom - worldTop), `rgba(0,0,0,${polarAlpha(y)})`);
    }
    context.globalCompositeOperation = "destination-in";
    context.fillStyle = fade;
    context.fillRect(0, 0, SIZE, SIZE);
  }
  return canvas.transferToImageBitmap();
}

self.onmessage = async ({ data }) => {
  if (data.warm) {
    tile(data.warm).catch(() => {}); // the visible tile asks again and reports its own failure
    return;
  }
  try {
    const [decoded, themed] = await Promise.all([tile(data.url), styles()]);
    const image = paint(decoded, themed[data.theme], data);
    self.postMessage({ id: data.id, image }, [image]);
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error?.message || error) });
  }
};
