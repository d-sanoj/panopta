// Builds 3D city meshes off the main thread.
//
// For each z14 tile: read the OpenMapTiles "building" layer, add OpenStreetMap buildings with real roof
// shapes and colours (from our /buildings/landmarks endpoint), set each building on the ground with the
// terrain tile, and return one interleaved vertex buffer plus indices. city.js draws them.
//
// Vertex (24 bytes):
//   0  int16 x, y         tile units (0..extent)
//   4  int16 z            decimeters above the building's ground
//   6  int16 u            decimeters along the wall (window columns), wrapped
//   8  int8  nx, ny, nz   outward normal, x east, y north, z up (×127)
//  11  int8  kind         0 wall, 1 flat roof, 2 sloped roof
//  12  uint8 r, g, b      surface colour
//  15  uint8 style        facade style (see city.js)
//  16  uint16 seed        per-building random number
//  18  uint16 top         building top in meters (for the parapet)
//  20  float32 ground     terrain height under the building, meters

import earcut from "./vendor/earcut.mjs";
import { readLayer } from "./city-mvt.js";

const STRIDE = 24;
const ZOOM = 14;
const CIRCUMFERENCE = 40075016.686;
const U_WRAP = 30000; // decimeters; window columns repeat every 3 km, far beyond any wall
const SKIRT = 3; // meters of wall below ground, so small terrain mismatches never show a gap

let tilesUrl = null;
let landmarksUrl = null;
let elevationUrl = null;
const cancelled = new Set();

// Colours -----------------------------------------------------------------------------------------

const NAMED = {
  white: "#f2f0ea", black: "#2a2a2a", grey: "#8e8e8e", gray: "#8e8e8e", lightgrey: "#c4c4c0", lightgray: "#c4c4c0",
  darkgrey: "#5c5c5c", darkgray: "#5c5c5c", silver: "#b9bdc0", red: "#9c3b2e", darkred: "#6e2a22", maroon: "#6b2b26",
  brown: "#7b4f36", tan: "#c8ad86", beige: "#d9c9a6", cream: "#ece0c4", ivory: "#eee8d5", yellow: "#d7b94a",
  gold: "#c9a33a", orange: "#c77a3c", pink: "#d8a3a0", green: "#5f7f55", darkgreen: "#3d5a3b", olive: "#7d7d4a",
  blue: "#4f6f95", lightblue: "#9fb8cc", navy: "#2d3e5c", teal: "#3f7f7e", turquoise: "#5aa3a0", purple: "#6c5379",
  copper: "#6f9f8a", sandstone: "#cdb38b", brick: "#8c4a36", terracotta: "#b0603f",
};

function parseColour(value) {
  if (!value) return null;
  let text = String(value).trim().toLowerCase().replace(/[\s_-]/g, "");
  if (NAMED[text]) text = NAMED[text];
  let match = text.match(/^#?([0-9a-f]{6})$/);
  if (match) {
    const n = parseInt(match[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  match = text.match(/^#?([0-9a-f]{3})$/);
  if (match) return [...match[1]].map((c) => parseInt(c + c, 16));
  return null;
}

const hex = (text) => parseColour(text);
const PALETTE = {
  2: ["#56616b", "#8d99a3", "#6b5a45", "#3f5560", "#7d8a94"].map(hex), // glass tower frames
  3: ["#b8b2a6", "#cfc4ad", "#9da3a6", "#6a6c70", "#c2b59b", "#a89f91"].map(hex), // office
  4: ["#8c4a36", "#9b5b43", "#7a3f32", "#a8735a", "#8a5a48"].map(hex), // brick
  5: ["#d9cdb4", "#e3d6c1", "#cdbfa6", "#c9b7a0", "#d8c3a5", "#bfc9c2", "#e0d2b8"].map(hex), // render, stucco
  6: ["#cbbf9f", "#d4c8ad", "#bfb18f"].map(hex), // stone landmark
  7: ["#8e9497", "#a3a59b", "#7c8a8f", "#9a9a90"].map(hex), // industrial
};
const ROOFS = ["#6d6f6f", "#7a7b76", "#5f6466", "#85837b", "#6a6862"].map(hex);
const MATERIAL_WALL = {
  brick: "#8c4a36", stone: "#c9bc9c", sandstone: "#cdb38b", limestone: "#d6ccb2", marble: "#e8e4da",
  concrete: "#b2ada3", glass: "#5f7380", metal: "#9aa1a6", steel: "#8f979c", wood: "#8a6a4a", timber_framing: "#d9cdb4",
  plaster: "#ddd2bd", granite: "#8d8a86", adobe: "#c39a6b",
};
const MATERIAL_ROOF = {
  copper: "#6f9f8a", metal: "#8a9399", tin: "#8a9399", zinc: "#7f878d", roof_tiles: "#9c4b35", tiles: "#9c4b35",
  tile: "#9c4b35", slate: "#4b5158", glass: "#7aa2b8", gold: "#c9a33a", concrete: "#7b7c78", asphalt: "#4e5052",
  wood: "#6b4e36", thatch: "#a48a5b", stone: "#8d8577", tar_paper: "#45484a", eternit: "#7d807c",
};

function pick(list, seed) { return list[seed % list.length]; }

function hash(n) {
  let h = Math.imul((n % 2147483647) ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

// Facade style from what we know about a building.
function styleFor(height, area, seed, material) {
  if (material === "glass") return 2;
  if (material === "brick") return 4;
  if (height >= 70) return seed % 10 < 7 ? 2 : 3;
  if (height >= 22) return seed % 10 < 5 ? 3 : seed % 10 < 7 ? 2 : seed % 2 ? 4 : 5;
  if (area > 2500 && height < 16) return 7;
  return seed % 10 < 4 ? 4 : 5;
}

// Mesh writer -------------------------------------------------------------------------------------

class Mesh {
  constructor() {
    this.capacity = 1 << 15;
    this.allocate(this.capacity);
    this.count = 0;
    this.indices = new Uint32Array(1 << 16);
    this.indexCount = 0;
  }
  allocate(capacity) {
    const old = this.bytes;
    this.buffer = new ArrayBuffer(capacity * STRIDE);
    this.bytes = new Uint8Array(this.buffer);
    if (old) this.bytes.set(old);
    this.i16 = new Int16Array(this.buffer);
    this.i8 = new Int8Array(this.buffer);
    this.u16 = new Uint16Array(this.buffer);
    this.f32 = new Float32Array(this.buffer);
  }
  vertex(x, y, z, u, n, kind, colour, style, seed, top, ground) {
    if (this.count === this.capacity) { this.capacity *= 2; this.allocate(this.capacity); }
    const o = this.count * STRIDE;
    const s = o >> 1;
    this.i16[s] = Math.round(x);
    this.i16[s + 1] = Math.round(y);
    this.i16[s + 2] = Math.max(-32000, Math.min(32000, Math.round(z * 10)));
    this.i16[s + 3] = Math.round(u * 10) % U_WRAP;
    this.i8[o + 8] = Math.round(n[0] * 127);
    this.i8[o + 9] = Math.round(n[1] * 127);
    this.i8[o + 10] = Math.round(n[2] * 127);
    this.i8[o + 11] = kind;
    this.bytes[o + 12] = colour[0];
    this.bytes[o + 13] = colour[1];
    this.bytes[o + 14] = colour[2];
    this.bytes[o + 15] = style;
    this.u16[s + 8] = seed & 0xffff;
    this.u16[s + 9] = Math.max(0, Math.min(65535, Math.round(top)));
    this.f32[(o >> 2) + 5] = ground;
    return this.count++;
  }
  triangle(a, b, c) {
    if (this.indexCount + 3 > this.indices.length) {
      const next = new Uint32Array(this.indices.length * 2);
      next.set(this.indices);
      this.indices = next;
    }
    this.indices[this.indexCount++] = a;
    this.indices[this.indexCount++] = b;
    this.indices[this.indexCount++] = c;
  }
  result() {
    return {
      vertices: this.buffer.slice(0, this.count * STRIDE),
      indices: this.indices.slice(0, this.indexCount).buffer,
      vertexCount: this.count,
      indexCount: this.indexCount,
    };
  }
}

// Geometry helpers. A ring is a flat [x0, y0, x1, y1, ...] array in tile units (y down).

function signedArea(ring) {
  let sum = 0;
  for (let i = 0, n = ring.length; i < n; i += 2) {
    const j = (i + 2) % n;
    sum += ring[i] * ring[j + 1] - ring[j] * ring[i + 1];
  }
  return sum / 2;
}

function reverseRing(ring) {
  const out = new Array(ring.length);
  for (let i = 0, n = ring.length / 2; i < n; i++) {
    out[i * 2] = ring[(n - 1 - i) * 2];
    out[i * 2 + 1] = ring[(n - 1 - i) * 2 + 1];
  }
  return out;
}

// Group MVT rings into polygons: an exterior (positive area) followed by its holes.
function polygons(rings) {
  const out = [];
  for (const ring of rings) {
    if (ring.length < 6) continue;
    const area = signedArea(ring);
    if (area > 0 || !out.length) out.push([area > 0 ? ring : reverseRing(ring)]);
    else out[out.length - 1].push(ring);
  }
  return out;
}

// Walls around one ring. `tops` gives each vertex's wall top (meters); `unit` is meters per tile unit.
function walls(mesh, ring, base, tops, unit, extent, colour, style, seed, top, ground, skip = true) {
  const n = ring.length / 2;
  let u = 0;
  const bottom = base > 0.5 ? base : base - SKIRT;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = ring[i * 2], y0 = ring[i * 2 + 1];
    const x1 = ring[j * 2], y1 = ring[j * 2 + 1];
    const dx = x1 - x0, dy = y1 - y0;
    const length = Math.hypot(dx, dy) * unit;
    if (length < 0.05) continue;
    // Tile edges cut buildings in two; their cut faces stay inside the building, so leave them out.
    if (skip && ((x0 <= 0 && x1 <= 0) || (x0 >= extent && x1 >= extent) || (y0 <= 0 && y1 <= 0) || (y0 >= extent && y1 >= extent))) {
      u += length;
      continue;
    }
    const scale = 1 / Math.hypot(dx, dy);
    // Exterior rings run clockwise on screen (y down), so the outside is on the left of travel,
    // which in x-east, y-north terms is (-dy, -dx).
    const normal = [-dy * scale, -dx * scale, 0];
    const a = mesh.vertex(x0, y0, bottom, u, normal, 0, colour, style, seed, top, ground);
    const b = mesh.vertex(x1, y1, bottom, u + length, normal, 0, colour, style, seed, top, ground);
    const c = mesh.vertex(x1, y1, tops[j], u + length, normal, 0, colour, style, seed, top, ground);
    const d = mesh.vertex(x0, y0, tops[i], u, normal, 0, colour, style, seed, top, ground);
    mesh.triangle(a, b, c);
    mesh.triangle(a, c, d);
    u += length;
  }
}

function flatRoof(mesh, rings, height, colour, seed, top, ground, kind = 1, style = 0) {
  const flat = [];
  const holes = [];
  for (const ring of rings) {
    if (flat.length) holes.push(flat.length / 2);
    for (const value of ring) flat.push(value);
  }
  const triangles = earcut(flat, holes);
  const first = mesh.count;
  for (let i = 0; i < flat.length; i += 2) mesh.vertex(flat[i], flat[i + 1], height, 0, [0, 0, 1], kind, colour, style, seed, top, ground);
  for (let i = 0; i < triangles.length; i += 3) mesh.triangle(first + triangles[i], first + triangles[i + 2], first + triangles[i + 1]);
}

// Terrain -----------------------------------------------------------------------------------------

async function terrain(x, y) {
  if (!elevationUrl) return null;
  try {
    const url = elevationUrl.replace("{z}", ZOOM).replace("{x}", x).replace("{y}", y);
    const response = await fetch(url);
    if (!response.ok) return null;
    const bitmap = await createImageBitmap(await response.blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    const heights = new Float32Array(width * height);
    for (let i = 0; i < heights.length; i++) heights[i] = data[i * 4] * 256 + data[i * 4 + 1] + data[i * 4 + 2] / 256 - 32768;
    return { heights, width, height };
  } catch {
    return null;
  }
}

function groundAt(dem, x, y, extent) {
  if (!dem) return 0;
  const gx = Math.max(0, Math.min(dem.width - 1.001, (x / extent) * dem.width - 0.5));
  const gy = Math.max(0, Math.min(dem.height - 1.001, (y / extent) * dem.height - 0.5));
  const ix = Math.floor(gx), iy = Math.floor(gy);
  const fx = gx - ix, fy = gy - iy;
  const h = dem.heights;
  const w = dem.width;
  const top = h[iy * w + ix] * (1 - fx) + h[iy * w + ix + 1] * fx;
  const bottom = h[(iy + 1) * w + ix] * (1 - fx) + h[(iy + 1) * w + ix + 1] * fx;
  return top * (1 - fy) + bottom * fy;
}

function centroid(ring) {
  let x = 0, y = 0;
  const n = ring.length / 2;
  for (let i = 0; i < ring.length; i += 2) { x += ring[i]; y += ring[i + 1]; }
  return [x / n, y / n];
}

// Plain buildings from the vector tile ------------------------------------------------------------

function addBuilding(mesh, feature, extent, unit, dem) {
  const p = feature.properties;
  if (p.hide_3d === true || p.hide_3d === "true") return;
  const height = Math.max(0, Number(p.render_height) || 0);
  const base = Math.min(height, Math.max(0, Number(p.render_min_height) || 0));
  if (height < 1 || height - base < 0.5) return;
  for (const rings of polygons(feature.rings)) {
    const outer = rings[0];
    const area = Math.abs(signedArea(outer)) * unit * unit;
    const seed = hash(feature.id ?? Math.round(outer[0] * 7919 + outer[1]));
    const style = styleFor(height, area, seed, null);
    const osmColour = parseColour(p.colour);
    const colour = osmColour ?? pick(PALETTE[style], seed >>> 3);
    const [cx, cy] = centroid(outer);
    const ground = groundAt(dem, cx, cy, extent);
    for (const ring of rings) {
      walls(mesh, ring, base, new Array(ring.length / 2).fill(height), unit, extent, colour, style, seed, height, ground);
    }
    flatRoof(mesh, rings, height, pick(ROOFS, seed >>> 5), seed, height, ground);
  }
}

// Shaped OpenStreetMap buildings ------------------------------------------------------------------

// Clip a ring (meters, [[x, y], ...]) to the half-plane where a·x + b·y + c >= 0.
function clip(ring, a, b, c) {
  const out = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    const fp = a * p[0] + b * p[1] + c;
    const fq = a * q[0] + b * q[1] + c;
    if (fp >= 0) out.push(p);
    if ((fp >= 0) !== (fq >= 0)) {
      const t = fp / (fp - fq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

const COMPASS = { n: 0, nne: 22.5, ne: 45, ene: 67.5, e: 90, ese: 112.5, se: 135, sse: 157.5, s: 180, ssw: 202.5, sw: 225, wsw: 247.5, w: 270, wnw: 292.5, nw: 315, nnw: 337.5 };
function compass(value) {
  if (value == null) return null;
  const text = String(value).trim().toLowerCase();
  if (COMPASS[text] !== undefined) return COMPASS[text];
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

// Roof as the lowest of a few planes f(x, y) = k0 + kx·x + ky·y, scaled 0..1 to the roof height.
// Gabled: two planes meeting at the ridge. Hipped: two more for the ends. Skillion: one.
function roofPlanes(shape, pts, part) {
  // Ridge along the longest wall, or across it when tagged so.
  let best = 0, angle = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (length > best) { best = length; angle = Math.atan2(q[1] - p[1], q[0] - p[0]); }
  }
  if (String(part.roof_orientation || "").toLowerCase() === "across") angle += Math.PI / 2;
  const ax = Math.cos(angle), ay = Math.sin(angle);
  const bx = -ay, by = ax;
  let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
  for (const [x, y] of pts) {
    const a = x * ax + y * ay, b = x * bx + y * by;
    minA = Math.min(minA, a); maxA = Math.max(maxA, a); minB = Math.min(minB, b); maxB = Math.max(maxB, b);
  }
  const cA = (minA + maxA) / 2, cB = (minB + maxB) / 2;
  const hl = Math.max(0.5, (maxA - minA) / 2), hw = Math.max(0.5, (maxB - minB) / 2);
  if (shape === "skillion" || shape === "lean_to") {
    // roof:direction is the way the slope faces (downhill).
    const direction = compass(part.roof_direction);
    let dx = bx, dy = by;
    if (direction !== null) { dx = Math.sin((direction * Math.PI) / 180); dy = Math.cos((direction * Math.PI) / 180); }
    let lo = Infinity, hi = -Infinity;
    for (const [x, y] of pts) { const v = x * dx + y * dy; lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const span = Math.max(0.5, hi - lo);
    return { planes: [[hi / span, -dx / span, -dy / span]], halfWidth: span / 2 };
  }
  // f = 1 - (b - cB)/hw  and  f = 1 + (b - cB)/hw
  const planes = [
    [1 + cB / hw, -bx / hw, -by / hw],
    [1 - cB / hw, bx / hw, by / hw],
  ];
  if (!["gabled", "round", "saltbox", "gambrel", "double_saltbox", "quadruple_saltbox"].includes(shape)) {
    // Hipped ends: f = (hl - (a - cA))/hw and f = (hl + (a - cA))/hw.
    const steep = shape === "half-hipped" || shape === "half_hipped" ? 2 : 1;
    planes.push([(hl + cA) * steep / hw, (-ax * steep) / hw, (-ay * steep) / hw]);
    planes.push([(hl - cA) * steep / hw, (ax * steep) / hw, (ay * steep) / hw]);
    planes.push([1, 0, 0]);
  }
  return { planes, halfWidth: hw };
}

const evaluate = (plane, x, y) => plane[0] + plane[1] * x + plane[2] * y;

function addPart(mesh, part, toTile, unit, extent, dem, z) {
  // Footprint in tile units, outside on the left like the vector tile (positive area).
  let ring = [];
  for (const [lon, lat] of part.ring) ring.push(...toTile(lon, lat));
  if (ring.length < 6) return;
  if (signedArea(ring) < 0) ring = reverseRing(ring);
  const n = ring.length / 2;
  const [cx, cy] = centroid(ring);
  // Local meters around the centroid, y north.
  const pts = [];
  for (let i = 0; i < n; i++) pts.push([(ring[i * 2] - cx) * unit, -(ring[i * 2 + 1] - cy) * unit]);
  const back = (x, y) => [cx + x / unit, cy - y / unit];

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of pts) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  const radius = Math.max(1, Math.min(maxX - minX, maxY - minY) / 2);
  const shape = part.roof_shape || "flat";
  const base = Math.max(0, part.min_height || 0);
  let height = part.height ?? (shape === "flat" ? 10 : 8 + radius);
  let roofHeight = part.roof_height;
  if (roofHeight == null) {
    roofHeight = {
      flat: 0, dome: radius, onion: radius * 1.6, pyramidal: radius * 1.1, cone: radius * 1.8, skillion: Math.min(3, (height - base) * 0.3),
      round: radius * 0.6,
    }[shape] ?? Math.min(radius * 0.75, (height - base) * 0.45);
  }
  roofHeight = Math.max(0, Math.min(roofHeight, height - base));
  if (part.height == null && shape !== "flat") height = Math.max(height, base + roofHeight + 3);
  const eave = height - roofHeight;
  const seed = hash(part.id);
  const material = String(part.material || "").toLowerCase();
  const area = Math.abs(signedArea(ring)) * unit * unit;
  const style = height - base < 14 && shape !== "flat" ? (material === "brick" ? 4 : 5) : material === "glass" ? 2
    : part.part && (shape === "dome" || shape === "onion" || height > 40) ? 6 : styleFor(height, area, seed, material);
  const wall = parseColour(part.colour) ?? parseColour(MATERIAL_WALL[material]) ?? pick(PALETTE[style], seed >>> 3);
  const roofMaterial = String(part.roof_material || "").toLowerCase();
  const roofColour = parseColour(part.roof_colour) ?? parseColour(MATERIAL_ROOF[roofMaterial])
    ?? (shape === "dome" || shape === "onion" ? hex("#7d8e96") : shape === "flat" ? pick(ROOFS, seed >>> 5) : hex("#8f4c3a"));
  const ground = groundAt(dem, cx, cy, extent);

  if (shape === "flat" || roofHeight < 0.2) {
    walls(mesh, ring, base, new Array(n).fill(height), unit, extent, wall, style, seed, height, ground, false);
    flatRoof(mesh, [ring], height, roofColour, seed, height, ground);
    return;
  }

  if (["dome", "onion", "pyramidal", "cone", "spherical"].includes(shape)) {
    walls(mesh, ring, base, new Array(n).fill(eave), unit, extent, wall, style, seed, eave, ground, false);
    // Rings shrinking toward the centre: a profile of (scale, height fraction) pairs.
    const profile = shape === "onion"
      ? [[1, 0], [1.14, 0.1], [1.22, 0.24], [1.16, 0.4], [0.98, 0.54], [0.7, 0.68], [0.42, 0.8], [0.18, 0.91], [0.05, 0.97], [0, 1]]
      : shape === "dome" || shape === "spherical"
        ? Array.from({ length: 9 }, (_, k) => { const t = (k / 8) * (Math.PI / 2); return [Math.cos(t), Math.sin(t)]; })
        : [[1, 0], [0, 1]];
    for (let k = 0; k + 1 < profile.length; k++) {
      const [s0, t0] = profile[k];
      const [s1, t1] = profile[k + 1];
      for (let i = 0; i < n; i++) {
        const p = pts[i], q = pts[(i + 1) % n];
        const quad = [[p[0] * s0, p[1] * s0, eave + roofHeight * t0], [q[0] * s0, q[1] * s0, eave + roofHeight * t0],
          [q[0] * s1, q[1] * s1, eave + roofHeight * t1], [p[0] * s1, p[1] * s1, eave + roofHeight * t1]];
        // Face normal from two edges (x east, y north, z up); pick the corner that is not collapsed.
        const e1 = [quad[1][0] - quad[0][0], quad[1][1] - quad[0][1], quad[1][2] - quad[0][2]];
        const e2 = [quad[3][0] - quad[0][0], quad[3][1] - quad[0][1], quad[3][2] - quad[0][2]];
        let nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
        const length = Math.hypot(nx, ny, nz) || 1;
        nx /= length; ny /= length; nz /= length;
        if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
        const ids = quad.map(([x, y, zM]) => mesh.vertex(...back(x, y), zM, 0, [nx, ny, nz], 2, roofColour, 0, seed, height, ground));
        mesh.triangle(ids[0], ids[1], ids[2]);
        if (s1 > 0) mesh.triangle(ids[0], ids[2], ids[3]);
      }
    }
    return;
  }

  // Plane roofs (gabled, hipped, skillion and their relatives).
  const { planes } = roofPlanes(shape, pts, part);
  const roofAt = (x, y) => {
    let f = Infinity;
    for (const plane of planes) f = Math.min(f, evaluate(plane, x, y));
    return eave + roofHeight * Math.max(0, Math.min(1, f));
  };
  // Add footprint points where a ridge or hip crosses a wall, so gable ends reach the ridge.
  const dense = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    dense.push(p);
    const ts = [];
    for (let a = 0; a < planes.length; a++) {
      for (let b = a + 1; b < planes.length; b++) {
        const fp = evaluate(planes[a], ...p) - evaluate(planes[b], ...p);
        const fq = evaluate(planes[a], ...q) - evaluate(planes[b], ...q);
        if ((fp > 0) !== (fq > 0) && Math.abs(fp - fq) > 1e-9) ts.push(fp / (fp - fq));
      }
    }
    ts.sort((a, b) => a - b);
    for (const t of ts) if (t > 0.01 && t < 0.99) dense.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
  }
  const denseRing = [];
  for (const [x, y] of dense) denseRing.push(...back(x, y));
  walls(mesh, denseRing, base, dense.map(([x, y]) => roofAt(x, y)), unit, extent, wall, style, seed, eave, ground, false);
  // Each plane covers the part of the footprint where it is the lowest.
  for (let i = 0; i < planes.length; i++) {
    let region = dense;
    for (let j = 0; j < planes.length && region.length >= 3; j++) {
      if (j === i) continue;
      const a = planes[j][1] - planes[i][1], b = planes[j][2] - planes[i][2], c = planes[j][0] - planes[i][0];
      region = clip(region, a, b, c);
    }
    if (region.length < 3) continue;
    const flat = region.flat();
    const triangles = earcut(flat);
    if (!triangles.length) continue;
    const [, kx, ky] = planes[i];
    let nx = -roofHeight * kx, ny = -roofHeight * ky, nz = 1;
    const length = Math.hypot(nx, ny, nz);
    nx /= length; ny /= length; nz /= length;
    const first = mesh.count;
    for (const [x, y] of region) mesh.vertex(...back(x, y), roofAt(x, y), 0, [nx, ny, nz], nz > 0.999 ? 1 : 2, roofColour, 0, seed, height, ground);
    for (let t = 0; t < triangles.length; t += 3) mesh.triangle(first + triangles[t], first + triangles[t + 1], first + triangles[t + 2]);
  }
}

// Tiles -------------------------------------------------------------------------------------------

async function loadTile({ key, x, y, landmarks }) {
  const url = tilesUrl.replace("{z}", ZOOM).replace("{x}", x).replace("{y}", y);
  const [bytes, dem] = await Promise.all([
    // A missing tile (open sea, 404/204) is simply empty; a network or server error is retried later.
    fetch(url).then((response) => {
      if (response.ok) return response.arrayBuffer();
      if (response.status === 404 || response.status === 204) return null;
      throw new Error(`tile ${key}: HTTP ${response.status}`);
    }),
    terrain(x, y),
  ]);
  if (cancelled.has(key)) { cancelled.delete(key); return; }
  const layer = bytes ? readLayer(new Uint8Array(bytes), "building") : { extent: 4096, features: [] };
  const extent = layer.extent;
  const n = 2 ** ZOOM;
  const latitude = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI;
  const unit = (CIRCUMFERENCE * Math.cos((latitude * Math.PI) / 180)) / n / extent;
  const toTile = (lon, lat) => {
    const mx = (lon + 180) / 360;
    const s = Math.sin((lat * Math.PI) / 180);
    const my = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
    return [(mx * n - x) * extent, (my * n - y) * extent];
  };

  const build = (parts) => {
    const mesh = new Mesh();
    // Vector-tile features of buildings we draw from OpenStreetMap ourselves (way id × 10 + 2).
    const replaced = new Set(parts.map((part) => part.id * 10 + 2));
    for (const feature of layer.features) {
      if (feature.id != null && replaced.has(feature.id)) continue;
      addBuilding(mesh, feature, extent, unit, dem);
    }
    for (const part of parts) {
      try { addPart(mesh, part, toTile, unit, extent, dem); } catch { /* one odd shape should not lose the tile */ }
    }
    return mesh.result();
  };

  const send = (mesh, stage) => {
    self.postMessage({ type: "mesh", key, x, y, extent, stage, ...mesh, latitude }, [mesh.vertices, mesh.indices]);
  };
  send(build([]), "base");
  if (!landmarks || !landmarksUrl) return;
  // Roof shapes come from a slow query (seconds, sometimes tens of seconds in a city nobody has
  // opened yet). They run in their own small queue so they never hold up plain buildings elsewhere.
  refinements.push({ key, run: async () => {
    if (cancelled.has(key) || (focus && !focus.has(key))) return;
    try {
      const response = await fetch(landmarksUrl.replace("{x}", x).replace("{y}", y), { signal: AbortSignal.timeout(45000) });
      if (!response.ok || cancelled.has(key)) return;
      const { parts } = await response.json();
      if (parts?.length) send(build(parts), "landmarks");
    } catch {
      // Overpass busy: the tile keeps its plain buildings.
    }
  } });
  refine();
}

let refinements = [];
let refining = 0;
let focus = null; // keys of the tiles in view, from the page
function refine() {
  while (refining < 2 && refinements.length) {
    const job = refinements.shift();
    refining++;
    job.run().finally(() => { refining--; refine(); });
  }
}

let active = 0;
const queue = [];
function pump() {
  while (active < 4 && queue.length) {
    const job = queue.shift();
    if (cancelled.has(job.key)) { cancelled.delete(job.key); continue; }
    active++;
    loadTile(job)
      .catch((error) => self.postMessage({ type: "error", key: job.key, message: String(error?.message || error) }))
      .finally(() => { active--; pump(); });
  }
}

self.onmessage = async ({ data }) => {
  if (data.type === "init") {
    landmarksUrl = data.landmarksUrl;
    elevationUrl = data.elevationUrl;
    try {
      const tilejson = await (await fetch(data.tileJsonUrl)).json();
      tilesUrl = tilejson.tiles[0];
      self.postMessage({ type: "ready" });
    } catch (error) {
      self.postMessage({ type: "failed", message: String(error?.message || error) });
    }
  } else if (data.type === "load") {
    cancelled.delete(data.key);
    queue.push(data);
    // Closest tiles first.
    queue.sort((a, b) => a.priority - b.priority);
    pump();
  } else if (data.type === "focus") {
    // The view moved on: drop roof-shape queries for tiles that left it.
    focus = new Set(data.keys);
    refinements = refinements.filter((job) => focus.has(job.key));
  } else if (data.type === "cancel") {
    if (queue.some((job) => job.key === data.key)) cancelled.add(data.key);
  }
};
