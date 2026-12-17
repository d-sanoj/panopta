// Paints street tiles from OpenMapTiles vector data, away from the main thread (see street-map.js).
// Accepts imagery jobs, named-feature jobs, and source-tile warmups.

import { readLayers } from "../city-mvt.js";
import { streetBytes } from "./street-tiles-worker.js";
import { matches, nightPositron, paintLayers, polarAlpha, polarStops, touchesPole } from "./positron.js";

const SIZE = 512;
const RATIO = 2; // canvas pixels per style pixel
const DECODED = 24;
const BATCH_POINTS = 600; // a path with a whole city in it draws far slower than the same shapes in small paths
const FIELDS = new Set(["class", "subclass", "brunnel", "admin_level", "maritime", "disputed", "claimed_by", "service", "name", "ref"]);
const PLACE_KIND = { city: "locality", town: "locality", village: "locality", suburb: "borough",
  quarter: "macrohood", neighbourhood: "neighborhood", hamlet: "microhood" };
const POI_PRIORITY = { hospital: 20, railway: 20, airport: 20, library: 16, school: 16, college: 16,
  university: 16, museum: 16, park: 16, police: 15, town_hall: 15, bus: 14, attraction: 12,
  stadium: 12, zoo: 12, pharmacy: 8, supermarket: 8, grocery: 8, shop: 5, restaurant: 5, cafe: 5 };
const ROAD_RANK = { motorway: 30, trunk: 29, primary: 28, secondary: 27, tertiary: 26, minor: 24, service: 22, track: 20, path: 18 };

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
  const read = [[3, readLayers(bytes, wanted, 3, FIELDS)], [2, readLayers(bytes, wanted, 2, FIELDS)]]
    .map(([type, found]) => [type, Object.fromEntries(Object.entries(found).map(([name, { extent, features }]) =>
      [name, { extent, features: features.flatMap(feature => pieces(feature, type)) }]))]);
  const byType = Object.fromEntries(read);
  const groups = new Map();
  for (const { id, type, source, filter } of layers) {
    const layer = byType[type === "fill" ? 3 : 2][source];
    const features = layer?.features.filter(feature => matches(filter, feature));
    if (features?.length) groups.set(id, { extent: layer.extent, features });
  }
  return { groups };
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

async function namesOf({ url, source: { x, y, z }, language }) {
  const bytes = await streetBytes(url);
  const fields = new Set(["class", "subclass", "rank", "name", "ref", "iata", "housenumber",
    `name:${language}`, `name_${language}`, "name:latin"]);
  const nameOf = props => props[`name:${language}`] || props[`name_${language}`] || props.name || props["name:latin"] || props.ref;
  const position = (px, py, extent) => {
    const scale = 2 ** z;
    return [(x + px / extent) / scale * 360 - 180,
      Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + py / extent) / scale))) * 180 / Math.PI];
  };
  const within = (x, y, extent) => x >= 0 && y >= 0 && x < extent && y < extent;
  const pointKinds = ["place", "poi", "park", "water_name", "aerodrome_label"];
  if (z >= 14) pointKinds.push("housenumber");
  const points = readLayers(bytes, pointKinds, 1, fields);
  const lines = readLayers(bytes, ["transportation_name", "water_name", "waterway"], 2, fields);
  const local = [];
  const details = new Map();
  for (const [layer, { features, extent }] of Object.entries(points)) {
    for (const { properties, rings } of features) {
      const type = properties.subclass || properties.class;
      const priority = Math.max(POI_PRIORITY[type] ?? 0, POI_PRIORITY[properties.class] ?? 0);
      const [px, py] = rings[0] ?? [];
      const name = layer === "housenumber" ? String(properties.housenumber ?? "") : nameOf(properties) || properties.iata;
      const kind = layer === "place" ? PLACE_KIND[properties.class]
        : layer === "poi" ? (priority >= 12 ? "facility" : "poi")
        : layer === "aerodrome_label" ? "airport" : layer === "water_name" ? "water"
        : layer === "housenumber" ? "address" : "park";
      if (!kind || !name || name.length > 64 || !within(px, py, extent)) continue;
      const prominence = kind === "address" ? 0 : Math.max(0, 22 - (Number(properties.rank) || 10)) + priority;
      const row = [...position(px, py, extent), name, kind, prominence];
      if (kind !== "poi" && kind !== "facility" && kind !== "address") {
        local.push(row);
        continue;
      }
      // Keep some named features in every neighborhood, even when a tile contains thousands of businesses.
      const grid = kind === "address" ? 52 : 12;
      const key = `${kind}|${Math.floor(grid * px / extent)}|${Math.floor(grid * py / extent)}`;
      const cell = details.get(key) ?? [];
      cell.push(row);
      if (cell.length > 2) {
        cell.sort((a, b) => b[4] - a[4] || a[2].length - b[2].length);
        cell.length = 2;
      }
      details.set(key, cell);
    }
  }
  const roads = lines.transportation_name;
  const cells = new Map();
  for (const { properties, rings } of roads?.features ?? []) {
    const name = nameOf(properties), importance = ROAD_RANK[properties.class];
    if (!importance || !name || name.length > 55) continue;
    const extent = roads.extent;
    for (const ring of rings) for (let i = 2; i < ring.length; i += 2) {
      const ax = ring[i - 2], ay = ring[i - 1], bx = ring[i], by = ring[i + 1];
      const length = Math.hypot(bx - ax, by - ay);
      if (length < 5) continue;
      const samples = Math.ceil((z >= 14 ? 24 : 8) * length / extent);
      for (let sample = 0; sample < samples; sample++) {
        const fraction = (sample + 0.5) / samples;
        const x = ax + (bx - ax) * fraction, y = ay + (by - ay) * fraction;
        if (!within(x, y, extent)) continue;
        const grid = z >= 14 ? 6 : 4;
        const cell = Math.floor(grid * x / extent) + grid * Math.floor(grid * y / extent);
        const named = cells.get(cell) ?? new Map();
        cells.set(cell, named);
        const previous = named.get(name);
        if (previous && (length < previous.length || (length === previous.length && previous.rows.length >= 3))) continue;
        const row = [...position(x, y, extent), name, "street", importance,
          ...position(ax, ay, extent), ...position(bx, by, extent)];
        if (previous?.length === length) {
          previous.rows.push(row);
        } else {
          named.set(name, { importance, length, rows: [row] });
        }
      }
    }
  }
  const streets = [...cells.values()].flatMap(named => [...named.values()]
    .sort((a, b) => b.importance - a.importance || b.length - a.length).slice(0, 8).flatMap(({ rows }) => rows));
  for (const layer of [lines.water_name, lines.waterway]) {
    const longest = new Map();
    for (const { properties, rings } of layer?.features ?? []) {
      const name = nameOf(properties);
      if (!name || name.length > 64) continue;
      for (const ring of rings) for (let i = 2; i < ring.length; i += 2) {
        const ax = ring[i - 2], ay = ring[i - 1], bx = ring[i], by = ring[i + 1];
        const px = (ax + bx) / 2, py = (ay + by) / 2;
        const length = Math.hypot(bx - ax, by - ay);
        if (!within(px, py, layer.extent) || length <= (longest.get(name)?.length ?? 0)) continue;
        longest.set(name, { length, row: [...position(px, py, layer.extent), name, "water", 15] });
      }
    }
    for (const { row } of longest.values()) local.push(row);
  }
  return [...local.sort((a, b) => b[4] - a[4]).slice(0, 64), ...streets, ...[...details.values()].flat()];
}

function paint({ groups }, { layers, land }, job) {
  const { z, theme, span, column, row, top: worldTop, bottom: worldBottom } = job;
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
    if (data.source) {
      self.postMessage({ id: data.id, rows: await namesOf(data) });
      return;
    }
    const [decoded, themed] = await Promise.all([tile(data.url), styles()]);
    const image = paint(decoded, themed[data.theme], data);
    self.postMessage({ id: data.id, image }, [image]);
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error?.message || error) });
  }
};
