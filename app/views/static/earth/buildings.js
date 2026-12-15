// 3D buildings everywhere, with no key. The first source is Overture Maps (served and cached by our
// server), which merges OpenStreetMap with Microsoft and Google open building footprints, so cities
// where OpenStreetMap alone is sparse (much of India and Africa) still fill in. When Overture cannot be
// reached, OpenStreetMap footprints from the OpenFreeMap vector tiles (z14) stand in. Buildings are
// extruded on the terrain, loaded around the camera when it is low enough to see buildings, and
// dropped when the camera moves away. Positron uses OpenMapTiles footprints and mapped extrusion heights, with GPU facades
// for ordinary buildings and independent detailed models for landmarks.
//
// Kept deliberately light: each tile is ONE merged mesh built here in a single pass (walls and a roof
// per footprint, lighting baked into vertex colours, no normals, no per-building pick ids, no worker
// round-trips), only a few tiles near the view centre are held, and nothing loads while the camera is
// high or riding along with a fast aircraft. A click finds its building by footprint.
//
// Procedural facades: no free source has photographs of every wall, so the walls are generated, the way
// game engines and OSM renderers (Streets GL, OSM2World) do it. Each footprint gets a facade style from
// its type, height and size (house, apartment block, glass tower, industrial shed); every wall gets a
// whole number of window bays and floors, so windows never cut at a corner; the fragment shader draws
// floor lines, window glass with a sky reflection, shopfronts on the ground floor and, after sunset,
// randomly lit windows. Far away the pattern fades to its average colour, so it never shimmers.
// With a Cesium ion token, Cesium OSM Buildings (scene.js) or Google photoreal tiles replace this.

import { Cesium, sampleGround } from "./scene.js";
import { readLayers } from "../city-mvt.js";
import { getJSON } from "./net.js";
import { createDesignedLandmarks } from "./designed-landmarks.js";
import { createLandmarkLighting } from "./landmark-lighting.js";
import { createLandmarkMeshes, hasLandmarkMesh, overlapsLandmark } from "./landmark-meshes.js";

const Z = 14;
const MAX_HEIGHT = 3500; // camera height (m) above which no buildings load
const KEEP_DEFAULT = 16; // tiles kept in memory (the device budget may lower it)
const SLICE_MS = 6; // yield during dense tiles so camera input can run

// Simple fixed light for the baked shading: walls facing it are brighter, roofs brightest, wall feet
// a little darker (a cheap contact shadow).
const LIGHT = (() => { const a = (220 * Math.PI) / 180; return [Math.sin(a), Math.cos(a)]; })();

// Facade styles: floor height (m), bay width (m), window width and height (fractions of a bay and a
// floor) and sill (fraction of a floor). Index = style id in the mesh.
export const FACADES = [
  { name: "house", floor: 3.0, bay: 3.6 },
  { name: "apartments", floor: 3.0, bay: 3.2 },
  { name: "glass tower", floor: 3.8, bay: 1.5 },
  { name: "industrial", floor: 6.0, bay: 8.0 },
  { name: "landmark", floor: 4.0, bay: 4.0 }, // plain walls: churches and monuments have no window grid
];

const VERTEX_SHADER = `
in vec3 position3DHigh;
in vec3 position3DLow;
in vec4 buildingColor;
in vec4 facade;
in float batchId;
out vec4 v_color;
out vec4 v_facade;
out float v_night;
void main() {
  vec4 p = czm_computePosition();
  v_color = buildingColor;
  v_facade = facade;
  // Night where the sun is below this point's horizon: windows light up.
  vec3 world = position3DHigh + position3DLow;
  v_night = 1.0 - smoothstep(-0.1, 0.03, dot(normalize(world), normalize(czm_sunPositionWC)));
  gl_Position = czm_modelViewProjectionRelativeToEye * p;
}`;
const FRAGMENT_SHADER = `
in vec4 v_color;
in vec4 v_facade;
in float v_night;
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec3 base = v_color.rgb;
  float shade = v_color.a * 1.3;
  float dark = 1.0 - 0.40 * v_night;
  float style = floor(v_facade.z / 1024.0 + 0.001);
  float seed = mod(v_facade.z, 512.0);
  if (v_facade.w < 0.5) {
    // Flat roofs of blocks, towers and sheds are tar, gravel or concrete, not the wall colour (a mapped
    // roof:colour arrives with style bit 512 set and is kept).
    bool mappedRoof = mod(v_facade.z, 1024.0) >= 512.0;
    vec3 roof = style > 0.5 && style < 3.5 && !mappedRoof ? mix(base, vec3(0.47, 0.47, 0.45), 0.6) : base;
    vec2 metres = v_facade.xy;
    vec2 pixel = fwidth(metres);
    float footprint = max(pixel.x, pixel.y);
    // Blend out material detail when the roof is too small to resolve it.
    float broadGrain = hash12(floor(metres * 0.6) + seed) - 0.5;
    float fineGrain = hash12(floor(metres * 4.0) + seed + 19.0) - 0.5;
    roof *= 1.0 + broadGrain * 0.19 * (1.0 - smoothstep(0.45, 1.3, footprint))
      + fineGrain * 0.10 * (1.0 - smoothstep(0.07, 0.22, footprint));
    out_FragColor = vec4(roof * shade * dark, 1.0);
    return;
  }
  if (style > 3.5) {
    out_FragColor = vec4(base * shade * dark, 1.0);
    return;
  }
  // x: window bays along the wall, y: floors above the ground (both whole numbers per wall).
  vec2 cell = v_facade.xy;
  vec2 f = fract(cell);
  vec2 id = floor(cell);
  float winW = 0.5, winH = 0.48, sill = 0.3;
  vec3 wall = base;
  if (style < 0.5) { winW = 0.42; winH = 0.45; sill = 0.32; }
  else if (style < 1.5) { winW = 0.55; winH = 0.5; }
  else if (style < 2.5) { winW = 0.9; winH = 0.74; sill = 0.13; wall = mix(base, vec3(0.5, 0.56, 0.62), 0.55); }
  else { winW = 0.82; winH = 0.16; sill = 0.7; }
  // Ground floor of apartment blocks and towers: tall shopfront glass.
  bool shop = style > 0.5 && style < 2.5 && id.y < 0.5;
  if (shop) { winW = 0.86; winH = 0.72; sill = 0.06; }
  // Far away a bay is a few pixels: fade to the average so the grid never shimmers.
  vec2 w = fwidth(cell);
  vec2 aa = max(0.5 * w, vec2(0.002));
  vec2 edge = vec2(winW * 0.5 - abs(f.x - 0.5), min(f.y - sill, sill + winH - f.y));
  float win = smoothstep(-aa.x, aa.x, edge.x) * smoothstep(-aa.y, aa.y, edge.y);
  if (id.y < -0.5) win = 0.0;
  float detail = clamp(1.6 - max(w.x, w.y) * 2.2, 0.0, 1.0);
  float r = hash12(id + vec2(seed * 7.13, seed * 1.37));
  vec3 sky = mix(vec3(0.13, 0.16, 0.2), vec3(0.45, 0.53, 0.62), clamp(0.25 + 0.6 * f.y + 0.2 * r, 0.0, 1.0));
  vec3 glass = sky * shade * dark;
  float occupancy = 0.1 + 0.24 * hash12(vec2(seed, 17.0));
  float lit = step(1.0 - (shop ? 0.34 : occupancy), r) * v_night;
  glass = mix(glass, vec3(1.0, 0.8, 0.52) * (0.65 + 0.45 * hash12(id.yx + seed)), lit);
  vec3 face = wall * shade * dark;
  face *= 1.0 - 0.1 * step(f.y, 0.05) * detail; // floor line
  float frame = 1.0 - smoothstep(0.025 - aa.y, 0.025 + aa.y, edge.y);
  vec3 near = mix(face, mix(glass, face * 0.57, frame), win);
  vec3 far = mix(face, sky * shade * dark, winW * winH * 0.85) + vec3(1.0, 0.8, 0.52) * occupancy * 0.45 * v_night * winW * winH;
  vec3 colour = mix(far, near, detail);
  colour *= mix(0.72, 1.0, clamp(cell.y * 1.4 + 0.3, 0.0, 1.0)); // darker at the foot of the wall
  out_FragColor = vec4(colour, 1.0);
}`;
const appearances = new Map();
function buildingAppearance(basemap) {
  if (!appearances.has(basemap)) {
    const night = basemap === "dark" ? "1.0" : basemap === "osm" ? "0.0" : null;
    const sun = "1.0 - smoothstep(-0.1, 0.03, dot(normalize(world), normalize(czm_sunPositionWC)))";
    appearances.set(basemap, new Cesium.Appearance({
      vertexShaderSource: night === null ? VERTEX_SHADER : VERTEX_SHADER.replace(sun, night),
      fragmentShaderSource: FRAGMENT_SHADER,
      renderState: Cesium.Appearance.getDefaultRenderState(false, false),
      translucent: false,
      closed: false,
    }));
  }
  return appearances.get(basemap);
}

// Point in polygon (even-odd) for a flat [lon, lat, lon, lat, ...] ring.
function inside(ring, lon, lat) {
  let hit = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i], yi = ring[i + 1], xj = ring[j], yj = ring[j + 1];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

export function insideFootprint(footprint, lon, lat) {
  return inside(footprint.ring, lon, lat) && !footprint.holes?.some((hole) => inside(hole, lon, lat));
}
const CITY_WALLS = ["#b7ad99", "#b0aa9c", "#a89f8d", "#a99078", "#8d6555", "#827c73", "#9a9691"];
const CITY_GLASS = ["#82949b", "#84929b", "#77858e", "#7e8b90"];
const PALETTE = ["#d9d4c7", "#cfc8b8", "#c4c9cf", "#e3ddd0", "#b9bfc6", "#d6cbb5", "#c9c2b5", "#aeb7c0"];
const HOUSE_WALLS = ["#b9ada0", "#c8b49d", "#bbb6ad", "#d3c6b1", "#aa8677", "#cec1aa"];
const HOUSE_ROOFS = ["#595650", "#777168", "#62534b", "#8b7464", "#575b60", "#756452"];

function tileOf(lon, lat) {
  const n = 2 ** Z;
  const x = Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
  const rad = (Math.min(85.05112878, Math.max(-85.05112878, lat)) * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return [x, Math.min(n - 1, Math.max(0, y))];
}

function toLonLat(x, y, px, py, extent) {
  const n = 2 ** Z;
  const lon = ((x + px / extent) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / extent)) / n))) * 180) / Math.PI;
  return [lon, lat];
}

function hash(n) {
  n = (n ^ 61) ^ (n >>> 16);
  n = (n + (n << 3)) | 0;
  n ^= n >>> 4;
  n = Math.imul(n, 0x27d4eb2d);
  return (n ^ (n >>> 15)) >>> 0;
}

function featureSeed(feature, x, y, extent) {
  const id = feature.properties.id ?? feature.id;
  if (typeof id === "string") {
    let seed = 0;
    for (const letter of id) seed = Math.imul(seed, 31) + letter.charCodeAt(0) | 0;
    return hash(seed);
  }
  if (Number.isSafeInteger(id) && id !== 0) return hash(id);
  const [px, py] = feature.rings[0] ?? [0, 0];
  return hash(Math.round(x * 4096 + px / extent * 4096) ^ Math.imul(Math.round(y * 4096 + py / extent * 4096), 8191));
}

// Split MVT rings into polygons: an outer ring (positive area in tile space) followed by its holes.
function polygons(rings) {
  const out = [];
  for (const ring of rings) {
    let area = 0;
    // Surveyor's formula in tile coordinates; the MVT spec makes exterior rings positive.
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) area += ring[j] * ring[i + 1] - ring[i] * ring[j + 1];
    if (area > 0 || !out.length) out.push([ring]);
    else out.at(-1).push(ring);
  }
  return out;
}

// Metres per tile unit, to estimate footprint area for buildings without a known height.
function unitMetres(lat, extent) {
  return (40075016.686 * Math.cos((lat * Math.PI) / 180)) / 2 ** Z / extent;
}

function ringArea(ring) {
  let area = 0;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) area += ring[j] * ring[i + 1] - ring[i] * ring[j + 1];
  return Math.abs(area) / 2;
}

function ownsOvertureFootprint(ring, extent) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    minX = Math.min(minX, ring[i]); maxX = Math.max(maxX, ring[i]);
    minY = Math.min(minY, ring[i + 1]); maxY = Math.max(maxY, ring[i + 1]);
  }
  if (maxX <= 0 || minX >= extent || maxY <= 0 || minY >= extent) return false;
  // Overture z14 tiles include a 64-unit buffer at extent 4096. A ring reaching its outer
  // limit may be clipped, and its midpoint no longer identifies the original footprint's tile.
  const buffer = extent / 64;
  if (minX <= -buffer || minY <= -buffer || maxX >= extent + buffer || maxY >= extent + buffer) return true;
  const x = (minX + maxX) / 2, y = (minY + maxY) / 2;
  return x >= 0 && x < extent && y >= 0 && y < extent;
}

// A plausible height for a footprint nobody has measured: floors when known, else by footprint size
// (sheds and houses low, large footprints taller), varied a little so blocks do not look cast in one mould.
function guessHeight(p, squareMetres, seed) {
  const jitter = (seed % 5) * 0.6;
  const type = p.class || p.subtype || p.building || "";
  if (/garage|shed|hut|carport|kiosk/i.test(type)) return 2.8 + jitter * 0.25;
  if (/house|detached|bungalow/i.test(type)) return (squareMetres < 100 ? 3.4 : 6.1) + jitter * 0.45;
  if (/warehouse|factory|hangar|industrial/i.test(type)) return 6 + Math.min(5, squareMetres / 600) + jitter * 0.5;
  if (squareMetres < 40) return 3 + jitter * 0.3;
  if (squareMetres < 150) return 5 + jitter;
  if (squareMetres < 600) return 8 + jitter * 1.5;
  if (squareMetres < 3000) return 12 + jitter * 2;
  return 15 + jitter * 2;
}

// The facade style for a footprint: its mapped type first (Overture class/subtype, OSM building=),
// then its height and size.
export function facadeStyle(type, height, squareMetres) {
  const kind = String(type ?? "").toLowerCase();
  if (/industrial|warehouse|factory|hangar|manufacture|storage|barn|shed|garage|farm_auxiliary|greenhouse/.test(kind)) return 3;
  if (/church|cathedral|chapel|mosque|temple|shrine|synagogue|monument|religious|statue|mausoleum|tomb|fortress/.test(kind)) return 4;
  const residential = /resid|house|apartment|dormitory|detached|terrace|bungalow|cabin|semi/.test(kind);
  if (height >= 45) return residential ? 1 : 2;
  if (/office|commercial|retail|hotel|bank/.test(kind) && height >= 18) return 2;
  if (!residential && squareMetres > 4000 && height < 16) return 3;
  if (height >= 9) return 1;
  return 0;
}

// Ground height on a coarse grid over the tile, interpolated per building: tens of thousands of
// footprints cost 81 terrain samples instead of one each.
async function groundGrid(viewer, x, y, preferLoaded = false) {
  const N = 8;
  const points = [];
  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) {
      const [lon, lat] = toLonLat(x, y, i / N, j / N, 1);
      points.push(Cesium.Cartographic.fromDegrees(lon, lat));
    }
  }
  const loaded = () => points.map(point => viewer.scene.globe.getHeight(point));
  const valid = height => Number.isFinite(height) && height > -500 && height < 9000;
  let h = preferLoaded ? loaded() : null;
  if (!h?.every(valid)) {
    // Street building tiles can use the terrain Cesium has already drawn. If some
    // is missing, give the terrain service a bounded head start before meshing.
    let timer;
    const sampled = await Promise.race([
      sampleGround(viewer, points).then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), preferLoaded ? 1800 : 6000); }),
    ]).finally(() => clearTimeout(timer));
    h = sampled ? points.map(point => point.height) : loaded();
  }
  h = h.map(height => valid(height) ? height : 0);
  return (u, v) => {
    const fx = Math.min(N - 1e-9, Math.max(0, u * N)), fy = Math.min(N - 1e-9, Math.max(0, v * N));
    const i = Math.floor(fx), j = Math.floor(fy), a = fx - i, b = fy - j;
    const at = (ii, jj) => h[jj * (N + 1) + ii];
    return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
  };
}

function cssColour(css, fallback) {
  try { return Cesium.Color.fromCssColorString(css) ?? fallback; } catch { return fallback; }
}

// OpenStreetMap roof shapes (Simple 3D Buildings) mapped to the few this mesh builds.
const ROOF_KIND = {
  dome: "dome", onion: "onion", round: "dome", half_dome: "dome",
  pyramidal: "pyramid", cone: "pyramid", crosspitched: "pyramid",
  gabled: "gabled", gambrel: "gabled", saltbox: "gabled", side_half_hipped: "gabled",
  hipped: "hipped", "half-hipped": "hipped", half_hipped: "hipped", mansard: "hipped",
  skillion: "skillion", lean_to: "skillion",
};
export const roofKind = (shape) => ROOF_KIND[String(shape ?? "").toLowerCase().replace(/\s+/g, "_")] ?? "flat";
const DOME_LEVELS = 6;
const M_LAT = 110540, M_LON = 111320;
const BUILDING_FIELDS = new Set(["id", "building_id", "has_parts", "@name", "@height_source", "@geometry_source",
  "class", "subtype", "building", "type", "height", "min_height", "num_floors", "min_floor", "render_height",
  "render_min_height", "roof_shape", "roof_height", "roof_direction", "roof_orientation", "roof_color",
  "roof_material", "facade_color", "facade_material", "colour", "hide_3d", "is_underground"]);
const MATERIAL_COLOURS = {
  brick: "#ad816f", stone: "#c4bbaa", concrete: "#aeada3", glass: "#879daa", metal: "#a4acaa",
  wood: "#9c846e", plaster: "#d6cbb7", slate: "#68686c", tile: "#916e60", copper: "#779480",
};

function validNumber(value) {
  if (value === "" || value == null || typeof value === "boolean") return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 && num <= 1500 ? num : null;
}

// Estimate roof structure only for simple low-rise homes. Mapped shapes and complex footprints
// keep their existing geometry, and an estimated roof fits under the same total building height.
function inferredHouseRoof(ring, area, height, type, tint) {
  if (ring.length < 8 || ring.length > 24 || area < 65 || area > 320 || height < 4 || height > 10) return null;
  const kind = String(type ?? "").toLowerCase();
  const generic = !kind || kind === "building" || kind === "yes" || kind === "unknown";
  if (!generic && !/^(residential|house|detached|semi_detached|single_family|bungalow|terrace)$/.test(kind)) return null;
  // Keep some generic footprints flat where there are no residential or roof tags.
  if (generic && (tint % 4 === 0 || area > 270 || height > 9)) return null;
  const frame = frameOf(ring);
  const [ux, uy] = frame.axis;
  const along = frame.local.map(([x, y]) => x * ux + y * uy);
  const across = frame.local.map(([x, y]) => y * ux - x * uy);
  const length = Math.max(...along) - Math.min(...along);
  const width = Math.max(...across) - Math.min(...across);
  const span = Math.min(length, width);
  const fill = area / (length * width);
  if (span < 5 || Math.max(length, width) > 3 * span || fill < 0.68) return null;
  return { kind: tint % 3 || fill < 0.9 ? "gabled" : "hipped",
    height: Math.min(span * 0.23, height * 0.34), inferred: true, frame };
}

/** A sampler over an Open Buildings height grid (256×256 decimetres over a z14 tile): metres at a lon/lat,
 * or 0 where the grid saw no building. The centre pixel first, then its 3×3 neighbourhood, since a
 * footprint's centroid can fall in a courtyard or on an edge pixel. */
export function heightSampler(grid, x, y) {
  const n = 2 ** Z;
  return (lon, lat) => {
    const s = Math.sin((lat * Math.PI) / 180);
    const px = Math.floor(((lon + 180) / 360 * n - x) * 256);
    const py = Math.floor(((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n - y) * 256);
    if (px < 0 || py < 0 || px > 255 || py > 255) return 0;
    const centre = grid[py * 256 + px];
    if (centre) return centre / 10;
    let best = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const qx = px + dx, qy = py + dy;
      if (qx >= 0 && qy >= 0 && qx < 256 && qy < 256) best = Math.max(best, grid[qy * 256 + qx]);
    }
    return best / 10;
  };
}

// OpenFreeMap encodes node, way and relation IDs as id * 10 + kind.
const OSM_KIND = { 1: "node", 2: "way", 3: "relation" };
function footprintRef(id) {
  if (!Number.isSafeInteger(id)) return null;
  const kind = OSM_KIND[id % 10];
  return kind ? `${kind}/${Math.trunc(id / 10)}` : null;
}

export async function buildingParts(x, y, layers, source, minArea, cancelled = () => false, heightAt = null, street = false) {
  const outlines = layers.building?.features ?? [];
  const details = layers.building_part?.features ?? [];
  const parents = new Map();
  for (const feature of outlines) if (feature.properties.has_parts === true || feature.properties.has_parts === "true") {
    parents.set(feature.properties.id, feature.properties);
  }
  const complete = new Set();
  const parts = [];
  const [, tileLat] = toLonLat(x, y, 0.5, 0.5, 1);
  async function append(features, extent, isPart) {
    const unit = unitMetres(tileLat, extent);
    let deadline = performance.now() + SLICE_MS;
    for (let index = 0; index < features.length; index++) {
      if (index % 64 === 0 && performance.now() >= deadline) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (cancelled()) return;
        deadline = performance.now() + SLICE_MS;
      }
      const feature = features[index];
      const p = feature.properties;
      if ([true, "true"].includes(p.hide_3d) || [true, "true"].includes(p.is_underground)) continue;
      if (!isPart && complete.has(p.id)) continue;
      const parent = isPart ? parents.get(p.building_id) : null;
      const type = p.class || p.subtype || p.building || p.type || parent?.class || parent?.subtype;
      const styleHint = /glass|mirror/.test(p.facade_material ?? "") ? 2 : null;
      const tint = featureSeed(feature, x, y, extent);
      const mapped = validNumber(source === "osm" ? p.render_height : p.height);
      const levels = validNumber(p.num_floors);
      const mappedBase = validNumber(source === "osm" ? p.render_min_height : p.min_height);
      const base = mappedBase ?? (street ? 0 : (validNumber(p.min_floor) ?? 0) * 3.2);
      const kind = roofKind(p.roof_shape);
      for (const [outer, ...inner] of polygons(feature.rings)) {
        if ((street || source === "overture") && !ownsOvertureFootprint(outer, extent)) continue;
        const area = ringArea(outer) * unit * unit;
        if (outer.length < 6 || area < (isPart ? Math.min(4, minArea) : minArea)) continue;
        const convert = (ring) => {
          const coords = [];
          for (let i = 0; i < ring.length; i += 2) {
            if (i > 0 && i === ring.length - 2 && ring[i] === ring[0] && ring[i + 1] === ring[1]) break;
            coords.push(...toLonLat(x, y, ring[i], ring[i + 1], extent));
          }
          return coords;
        };
        const ring = convert(outer);
        if (ring.length < 6) continue;
        const holes = inner.filter((hole) => hole.length >= 6 && ringArea(hole) * unit * unit >= 4).map(convert)
          .filter((hole) => hole.length >= 6);
        let cx = 0, cy = 0, west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
        for (let i = 0; i < ring.length; i += 2) {
          const lon = ring[i], lat = ring[i + 1];
          cx += lon; cy += lat; west = Math.min(west, lon); east = Math.max(east, lon);
          south = Math.min(south, lat); north = Math.max(north, lat);
        }
        cx /= ring.length / 2; cy /= ring.length / 2;
        const cosLat = Math.cos(cy * Math.PI / 180);
        const width = Math.min((east - west) * M_LON * cosLat, (north - south) * M_LAT);
        const roofHeight = kind === "flat" ? 0 : validNumber(p.roof_height) ??
          Math.min(kind === "dome" || kind === "onion" ? 20 : 9, width * (kind === "dome" || kind === "onion" ? 0.48 : 0.22));
        const floorHeight = /office|hotel|commercial/.test(type ?? "") ? 3.6 : 3.2;
        // Open Buildings' satellite estimate, where a whole building has neither a height nor floors.
        const estimated = !(mapped > 0) && !(levels > 0) && !isPart && heightAt ? heightAt(cx, cy) : 0;
        // OSM-derived Overture parts use the mapped roof elevation above ground as their height.
        const height = street ? mapped ?? 5 : Math.max(base + 0.5, mapped > 0 ? (mapped > base ? mapped : base + mapped) :
          estimated >= 2.5 ? Math.max(estimated, base + 2.5) :
          base + (levels > 0 ? levels * floorHeight : isPart ? Math.min(guessHeight({ class: type }, area, tint), 8) :
            guessHeight({ class: type }, area, tint)) + roofHeight);
        if (height <= base) continue;
        const roof = kind !== "flat" ? { kind, shape: p.roof_shape, height: roofHeight, direction: p.roof_direction,
          orientation: p.roof_orientation, directionIsRidge: source === "overture" }
          : !street && !p.roof_shape && !p.roof_material && !p["@name"] && !isPart && !base && !holes.length
            ? inferredHouseRoof(ring, area, height, type, tint) : null;
        parts.push({ ring, holes, west, south, east, north, uv: uvOf(x, y, cx, cy), height, base, floors: levels,
          id: p.id, parentId: p.building_id, tint, mappedPart: isPart,
          osmId: source === "osm" ? footprintRef(feature.id) : null,
          style: styleHint ?? facadeStyle([type, parent?.["@name"]].filter(Boolean).join(" "), height - base, area),
          name: p["@name"] || parent?.["@name"],
          measured: (street || source === "overture") && mapped > 0, heightSource: mapped > 0 ? p["@height_source"] : street ? null : levels > 0 ? "Floor count" : estimated >= 2.5 ? "Google Open Buildings 2.5D (satellite estimate)" : null,
          colour: p.colour || p.facade_color || MATERIAL_COLOURS[p.facade_material],
          roofColour: p.roof_color || MATERIAL_COLOURS[p.roof_material],
          roof,
        });
        if (isPart && base < 1 && p.building_id) complete.add(p.building_id);
      }
    }
  }
  if (!street) await append(details, layers.building_part?.extent ?? 4096, true);
  if (!cancelled()) await append(outlines, layers.building?.extent ?? 4096, false);
  return parts;
}

// Vertices and indices one part needs, so the whole tile fits in arrays sized once.
function partBudget(part, rings, kind, pitched) {
  const n = part.ring.length / 2;
  const surface = rings.reduce((total, ring) => total + ring.length / 2, 0);
  const wallEdges = pitched ? pitched.walls.reduce((sum, ring) => sum + ring.length, 0) : surface;
  let vertices = wallEdges * 4, indices = wallEdges * 6;
  const cap = () => { vertices += surface; indices += (surface + 2 * (rings.length - 1) - 2) * 3; };
  if (part.base > 0) cap();
  if (pitched) {
    for (const { points } of pitched.faces) { vertices += points.length; indices += (points.length - 2) * 3; }
    return { vertices, indices };
  }
  switch (kind) {
    case "dome": case "onion": vertices += n * DOME_LEVELS + 1; indices += (DOME_LEVELS - 1) * n * 6 + n * 3; break;
    case "pyramid": vertices += n * 3; indices += n * 3; break;
    default: cap(); // flat or skillion, including courtyards
  }
  return { vertices, indices };
}

// The footprint in local metres around its centre, and the long axis of its longest edge.
function frameOf(ring) {
  const n = ring.length / 2;
  let cx = 0, cy = 0;
  for (let i = 0; i < n; i++) { cx += ring[i * 2]; cy += ring[i * 2 + 1]; }
  cx /= n; cy /= n;
  const cosLat = Math.cos((cy * Math.PI) / 180);
  const local = [];
  for (let i = 0; i < n; i++) local.push([(ring[i * 2] - cx) * M_LON * cosLat, (ring[i * 2 + 1] - cy) * M_LAT]);
  let best = 0, axis = [1, 0];
  for (let i = 0; i < n; i++) {
    const [ax, ay] = local[i], [bx, by] = local[(i + 1) % n];
    const length = Math.hypot(bx - ax, by - ay);
    if (length > best) { best = length; axis = [(bx - ax) / length, (by - ay) / length]; }
  }
  const toLonLat = (x, y) => [cx + x / (M_LON * cosLat), cy + y / M_LAT];
  return { cx, cy, cosLat, local, axis, toLonLat };
}

// A compass direction in degrees, or a cardinal name ("NE"), as a unit vector (east, north).
function compass(value) {
  const names = { n: 0, nne: 22.5, ne: 45, ene: 67.5, e: 90, ese: 112.5, se: 135, sse: 157.5, s: 180, ssw: 202.5, sw: 225, wsw: 247.5, w: 270, wnw: 292.5, nw: 315, nnw: 337.5 };
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return null;
  const degrees = text in names ? names[text] : Number(text);
  if (!Number.isFinite(degrees)) return null;
  const r = (degrees * Math.PI) / 180;
  return [Math.sin(r), Math.cos(r)];
}

function triangulate(rings, cosLat) {
  const points = [], holes = [];
  for (const ring of rings) {
    if (points.length) holes.push(points.length);
    for (let i = 0; i < ring.length; i += 2) points.push(new Cesium.Cartesian2(ring[i] * cosLat, ring[i + 1]));
  }
  return { points, indices: Cesium.PolygonPipeline.triangulate(points, holes) };
}

function clipFace(points, distance) {
  const out = [];
  let a = points.at(-1), da = distance(a);
  for (const b of points) {
    const db = distance(b);
    if ((da > 1e-8) !== (db > 1e-8)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    if (db <= 1e-8) out.push(b);
    a = b; da = db;
  }
  return out;
}

// Clip sloping roof planes to the real polygon. A bounding rectangle would cover courtyards
// and spill past wings. Irregular hipped footprints use four planes, rather than a straight skeleton.
function pitchedRoof(rings, frame, roof) {
  const { cx, cy, cosLat } = frame;
  const bearing = compass(roof.direction);
  let [ux, uy] = bearing ? (roof.directionIsRidge ? bearing : [-bearing[1], bearing[0]]) : frame.axis;
  if (!bearing && String(roof.orientation).toLowerCase() === "across") [ux, uy] = [-uy, ux];
  const wx = -uy, wy = ux;
  let minU = Infinity, maxU = -Infinity, minW = Infinity, maxW = -Infinity;
  for (const [x, y] of frame.local) {
    const a = x * ux + y * uy, b = x * wx + y * wy;
    minU = Math.min(minU, a); maxU = Math.max(maxU, a); minW = Math.min(minW, b); maxW = Math.max(maxW, b);
  }
  const across = maxW - minW, along = maxU - minU;
  if (along < 0.1 || across < 0.1) return null;
  const localRings = rings.map((ring) => {
    const out = [];
    for (let i = 0; i < ring.length; i += 2) {
      const x = (ring[i] - cx) * M_LON * cosLat, y = (ring[i + 1] - cy) * M_LAT;
      out.push([x * ux + y * uy, x * wx + y * wy]);
    }
    return out;
  });
  const toLonLat = ([a, b]) => frame.toLonLat(ux * a + wx * b, uy * a + wy * b);
  const planes = [
    { h: ([, b]) => (b - minW) * 2 / across, normal: [-wx, -wy] },
    { h: ([, b]) => (maxW - b) * 2 / across, normal: [wx, wy] },
  ];
  if (roof.kind === "hipped") {
    const rise = Math.min(across, along) / 2;
    planes.push({ h: ([a]) => (a - minU) / rise, normal: [-ux, -uy] },
      { h: ([a]) => (maxU - a) / rise, normal: [ux, uy] });
  }
  const height = (point) => Math.max(0, Math.min(...planes.map(({ h }) => h(point))));
  const faces = [];
  const { indices } = triangulate(rings, cosLat);
  const points = localRings.flat();
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = [points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]];
    for (const plane of planes) {
      let face = triangle;
      for (const other of planes) {
        if (other !== plane && face.length >= 3) face = clipFace(face, (point) => plane.h(point) - other.h(point));
      }
      if (face.length >= 3) faces.push({ points: face, normal: plane.normal });
    }
  }
  if (!faces.length) return null;
  const walls = localRings.map((ring) => ring.flatMap((a, i) => {
    const b = ring[(i + 1) % ring.length], cuts = [];
    for (let p = 0; p < planes.length; p++) {
      for (let q = p + 1; q < planes.length; q++) {
        const da = planes[p].h(a) - planes[q].h(a), db = planes[p].h(b) - planes[q].h(b);
        if (da * db >= 0) continue;
        const t = da / (da - db);
        const cross = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
        if (Math.abs(planes[p].h(cross) - height(cross)) < 1e-6 && !cuts.some((cut) => Math.abs(cut[0] - t) < 1e-6)) cuts.push([t, cross]);
      }
    }
    return [a, ...cuts.sort(([a], [b]) => a - b).map(([, point]) => point)].map((point) => [...toLonLat(point), height(point)]);
  }));
  return { faces, walls, height, toLonLat };
}

/** One merged mesh for a tile's footprints: positions (double), colours (bytes) and indices. */
export async function meshOf(parts, groundAt, cancelled, terrainAt = null, street = false) {
  let vertexCount = 0, indexCount = 0;
  const plans = [];
  let deadline = performance.now() + SLICE_MS;
  for (const part of parts) {
    if (performance.now() >= deadline) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (cancelled()) return null;
      deadline = performance.now() + SLICE_MS;
    }
    const rings = part.holes?.length ? [part.ring, ...part.holes] : [part.ring];
    const height = Math.min(part.roof?.height ?? 0, Math.max(0, part.height - part.base - 0.5));
    let kind = height > 0.3 ? part.roof.kind : "flat";
    if (rings.length > 1 && ["dome", "onion", "pyramid"].includes(kind)) kind = "flat";
    const frame = kind === "flat" ? null : part.roof.frame ?? frameOf(part.ring);
    const pitched = kind === "gabled" || kind === "hipped" ? pitchedRoof(rings, frame, part.roof) : null;
    if (!pitched && (kind === "gabled" || kind === "hipped")) kind = "flat";
    plans.push({ rings, frame, pitched, kind, height: kind === "flat" ? 0 : height });
    const need = partBudget(part, rings, kind, pitched);
    vertexCount += need.vertices;
    indexCount += need.indices;
  }
  const positions = new Float64Array(vertexCount * 3);
  const colours = new Uint8Array(vertexCount * 4);
  // Per vertex: bays along the wall, floors above the ground, style * 1024 + seed, 1 on walls.
  const facades = new Float32Array(vertexCount * 4);
  const indices = vertexCount > 65535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
  const footprints = [];
  const scratch = new Cesium.Cartesian3();
  let v = 0, k = 0;
  // The colour stays unshaded; the baked light goes in alpha (0..1.3 → 0..255) for the shader.
  let style = 0;
  const put = (lon, lat, h, rgb, shade, bays = 0, floors = 0, wall = 0) => {
    Cesium.Cartesian3.fromDegrees(lon, lat, h, Cesium.Ellipsoid.WGS84, scratch);
    positions[v * 3] = scratch.x; positions[v * 3 + 1] = scratch.y; positions[v * 3 + 2] = scratch.z;
    colours[v * 4] = Math.min(255, rgb[0]); colours[v * 4 + 1] = Math.min(255, rgb[1]);
    colours[v * 4 + 2] = Math.min(255, rgb[2]); colours[v * 4 + 3] = Math.min(255, (shade / 1.3) * 255);
    facades[v * 4] = bays; facades[v * 4 + 1] = floors; facades[v * 4 + 2] = style; facades[v * 4 + 3] = wall;
    return v++;
  };
  const tri = (a, b, c) => { indices[k++] = a; indices[k++] = b; indices[k++] = c; };
  // Brightness of a roof face sloping down towards horizontal direction (dx, dy), steepness 0..1.
  const slopeShade = (dx, dy, steep) => 1.0 + 0.22 * steep * (dx * LIGHT[0] + dy * LIGHT[1]) / (Math.hypot(dx, dy) || 1);

  function flatRoof(rings, cosLat, heightAt, rgb, shade, surface = put) {
    const start = v;
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i += 2) surface(ring[i], ring[i + 1], heightAt(ring[i], ring[i + 1]), rgb, shade);
    }
    const { indices: triangles } = triangulate(rings, cosLat);
    for (let t = 0; t + 2 < triangles.length; t += 3) tri(start + triangles[t], start + triangles[t + 1], start + triangles[t + 2]);
  }

  deadline = performance.now() + SLICE_MS;
  for (let index = 0; index < parts.length; index++) {
    if (performance.now() >= deadline) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (cancelled()) return null;
      deadline = performance.now() + SLICE_MS;
    }
    const part = parts[index];
    const ring = part.ring; // [lon, lat, ...], closing point removed
    const n = ring.length / 2;
    const ground = groundAt(part.uv[0], part.uv[1]);
    const bottom = ground + part.base - (part.base ? 0 : 2); // sink 2 m so slopes never show a gap
    const roof = part.roof;
    const { rings, frame, kind, pitched, height: roofHeight } = plans[index];
    const eave = ground + part.height - roofHeight;
    const styleId = part.style ?? 0;
    const palette = styleId === 0 ? HOUSE_WALLS : street ? (styleId === 2 ? CITY_GLASS : CITY_WALLS) : PALETTE;
    const tint = Cesium.Color.fromCssColorString(palette[part.tint % palette.length]);
    const mapped = cssColour(part.colour, null);
    const colour = mapped && street ? Cesium.Color.lerp(mapped, tint, 0.38, new Cesium.Color()) : mapped ?? tint;
    const rgb = [colour.red * 255, colour.green * 255, colour.blue * 255];
    const roofColour = cssColour(part.roofColour, null) ??
      (styleId === 0 ? Cesium.Color.fromCssColorString(HOUSE_ROOFS[(part.tint >>> 8) % HOUSE_ROOFS.length]) : null);
    const roofRgb = roofColour ? [roofColour.red * 255, roofColour.green * 255, roofColour.blue * 255] : rgb;
    const cosLat = Math.cos((ring[1] * Math.PI) / 180);
    const putRoof = (lon, lat, h, rgb, shade) =>
      put(lon, lat, h, rgb, shade, (lon - ring[0]) * M_LON * cosLat, (lat - ring[1]) * M_LAT);
    style = styleId * 1024 + (part.tint % 512) + (roofColour ? 512 : 0);
    const spec = FACADES[styleId];
    // A whole number of floors from the ground to the eave, so the top floor is never cut.
    const wallHeight = Math.max(1, eave - ground - part.base);
    const floorHeight = wallHeight / Math.max(1, part.floors || Math.round(wallHeight / spec.floor));

    // A skillion roof slopes one way: each wall corner rises to the roof above it.
    let extra = () => 0;
    if (kind === "skillion") {
      const bearing = compass(roof.direction);
      const down = bearing && roof.directionIsRidge ? [-bearing[1], bearing[0]] : bearing ?? [-frame.axis[1], frame.axis[0]];
      let lo = Infinity, hi = -Infinity;
      const distance = (lon, lat) => -((lon - frame.cx) * M_LON * cosLat * down[0] + (lat - frame.cy) * M_LAT * down[1]);
      for (let i = 0; i < ring.length; i += 2) {
        const a = distance(ring[i], ring[i + 1]); lo = Math.min(lo, a); hi = Math.max(hi, a);
      }
      if (hi > lo) extra = (lon, lat) => Math.max(0, Math.min(1, (distance(lon, lat) - lo) / (hi - lo))) * roofHeight;
    }

    // Match the foundation to the terrain along the footprint. Keep the roof level and
    // leave elevated building parts at their mapped height above the building's ground.
    const baseAt = (lon, lat) => terrainAt && part.base === 0 ? Math.min(bottom, terrainAt(lon, lat) - 2) : bottom;
    const drawWall = (ax, ay, bx, by, ah, bh) => {
      const ex = (bx - ax) * cosLat, ey = by - ay, length = Math.hypot(ex, ey) || 1;
      const facing = Math.abs((ey * LIGHT[0] - ex * LIGHT[1]) / length); // |wall normal · light|
      // Directional lighting separates adjacent façades in the street basemap.
      const shade = street ? 0.47 + 0.48 * (0.5 + 0.5 * (ex * 0.866 - ey * 0.5) / length) : 0.62 + 0.3 * facing;
      const footShade = shade * 0.82;
      // A whole number of window bays on this wall (none on walls narrower than a bay).
      const metres = Math.hypot(ex * M_LON, ey * M_LAT);
      const bays = metres < spec.bay * 0.7 ? 0 : Math.max(1, Math.round(metres / spec.bay));
      const level = (h) => (h - ground - part.base) / floorHeight + (part.base > 0 ? 1 : 0);
      const aBase = baseAt(ax, ay), bBase = baseAt(bx, by);
      const a0 = put(ax, ay, aBase, rgb, footShade, 0, level(aBase), 1);
      const b0 = put(bx, by, bBase, rgb, footShade, bays, level(bBase), 1);
      const b1 = put(bx, by, eave + bh, rgb, shade, bays, level(eave + bh), 1);
      const a1 = put(ax, ay, eave + ah, rgb, shade, 0, level(eave + ah), 1);
      tri(a0, b0, b1);
      tri(a0, b1, a1);
    };
    if (pitched) {
      for (const wall of pitched.walls) for (let i = 0; i < wall.length; i++) {
        const [ax, ay, ah] = wall[i], [bx, by, bh] = wall[(i + 1) % wall.length];
        drawWall(ax, ay, bx, by, ah * roofHeight, bh * roofHeight);
      }
    } else {
      for (const wall of rings) for (let i = 0; i < wall.length; i += 2) {
        const j = (i + 2) % wall.length, ax = wall[i], ay = wall[i + 1], bx = wall[j], by = wall[j + 1];
        drawWall(ax, ay, bx, by, extra(ax, ay), extra(bx, by));
      }
    }
    if (part.base > 0) flatRoof(rings, cosLat, () => bottom, rgb, 0.56);

    if (kind === "dome" || kind === "onion") {
      // Rings shrinking towards the top; an onion bulges out before it narrows.
      const { local, toLonLat } = frame;
      const levels = [];
      for (let l = 0; l < DOME_LEVELS; l++) {
        const t = l / DOME_LEVELS;
        const angle = (t * Math.PI) / 2;
        const scale = kind === "onion" ? (1 - t) * (1 + 0.55 * Math.sin(t * Math.PI)) : Math.cos(angle);
        const lift = kind === "onion" ? roofHeight * (0.9 * t + 0.1 * Math.sin(t * Math.PI)) : roofHeight * Math.sin(angle);
        const row = [];
        for (let i = 0; i < n; i++) {
          const [x, y] = local[i];
          const [lon, lat] = toLonLat(x * scale, y * scale);
          row.push(putRoof(lon, lat, eave + lift, roofRgb, slopeShade(x, y, 1 - t) * (0.92 + 0.1 * t)));
        }
        levels.push(row);
      }
      for (let l = 0; l + 1 < levels.length; l++) {
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          tri(levels[l][i], levels[l][j], levels[l + 1][j]);
          tri(levels[l][i], levels[l + 1][j], levels[l + 1][i]);
        }
      }
      const top = putRoof(frame.cx, frame.cy, eave + roofHeight, roofRgb, 1.06);
      const last = levels.at(-1);
      for (let i = 0; i < n; i++) tri(last[i], last[(i + 1) % n], top);
    } else if (kind === "pyramid") {
      // One flat-shaded triangle per wall up to the apex.
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const [x0, y0] = frame.local[i], [x1, y1] = frame.local[j];
        const shade = slopeShade((x0 + x1) / 2, (y0 + y1) / 2, 0.8);
        tri(putRoof(ring[i * 2], ring[i * 2 + 1], eave, roofRgb, shade), putRoof(ring[j * 2], ring[j * 2 + 1], eave, roofRgb, shade),
          putRoof(frame.cx, frame.cy, eave + roofHeight, roofRgb, shade));
      }
    } else if (pitched) {
      for (const { points, normal } of pitched.faces) {
        const start = v;
        const shade = slopeShade(normal[0], normal[1], 0.9);
        for (const point of points) {
          const [lon, lat] = pitched.toLonLat(point);
          putRoof(lon, lat, eave + pitched.height(point) * roofHeight, roofRgb, shade);
        }
        for (let i = 1; i + 1 < points.length; i++) tri(start, start + i, start + i + 1);
      }
    } else {
      flatRoof(rings, cosLat, (lon, lat) => eave + extra(lon, lat), roofRgb, kind === "skillion" ? 1.0 : 1.04, putRoof);
    }
    footprints.push({ ring, holes: part.holes, west: part.west, south: part.south, east: part.east, north: part.north,
      name: part.name, height: part.height, measured: part.measured, heightSource: part.heightSource,
      mappedPart: part.mappedPart, roof: kind !== "flat" ? (roof.shape ?? kind) : null, roofInferred: roof?.inferred,
      facade: FACADES[styleId].name });
  }
  const used = positions.subarray(0, v * 3);
  const geometry = new Cesium.Geometry({
    attributes: {
      position: new Cesium.GeometryAttribute({ componentDatatype: Cesium.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: used }),
      buildingColor: new Cesium.GeometryAttribute({ componentDatatype: Cesium.ComponentDatatype.UNSIGNED_BYTE, componentsPerAttribute: 4,
        normalize: true, values: colours.subarray(0, v * 4) }),
      facade: new Cesium.GeometryAttribute({
        componentDatatype: Cesium.ComponentDatatype.FLOAT, componentsPerAttribute: 4, values: facades.subarray(0, v * 4),
      }),
    },
    indices: indices.subarray(0, k),
    primitiveType: Cesium.PrimitiveType.TRIANGLES,
    boundingSphere: Cesium.BoundingSphere.fromVertices(used),
  });
  return { geometry, footprints };
}

// Tile-relative (0..1) position of a point, for the ground grid.
function uvOf(x, y, lon, lat) {
  const n = 2 ** Z;
  const rad = (lat * Math.PI) / 180;
  const ty = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  return [((lon + 180) / 360) * n - x, ty - y];
}

// OpenStreetMap parts with roof shapes or colours (served by /buildings/landmarks) as mesh parts.
export function landmarkParts(x, y, list) {
  const parts = [];
  for (const item of list ?? []) {
    const points = (item.ring ?? []).filter((p) => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]));
    if (points.length < 3) continue;
    const ring = points.flat();
    let west = 180, south = 90, east = -180, north = -90, cx = 0, cy = 0;
    for (const [lon, lat] of points) {
      west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, lat); north = Math.max(north, lat);
      cx += lon; cy += lat;
    }
    cx /= points.length; cy /= points.length;
    const widthM = Math.min((east - west) * M_LON * Math.cos((cy * Math.PI) / 180), (north - south) * M_LAT);
    const kind = roofKind(item.roof_shape);
    // Without a mapped roof height: domes rise about half their width, pitched roofs about a third.
    const roofHeight = Number.isFinite(item.roof_height) ? item.roof_height
      : kind === "dome" || kind === "onion" ? widthM * 0.5 : kind === "flat" ? 0 : Math.min(12, widthM * 0.35);
    const base = Math.max(0, Number(item.min_height) || 0);
    const height = Math.max(base + roofHeight + 2, Number.isFinite(item.height) ? item.height : base + roofHeight + 9);
    // Domes, spires and onions are churches, mosques and monuments: plain walls. A mapped skyscraper
    // (Willis Tower's parts are mapped with heights) gets a facade like any other building.
    const glass = /glass|mirror/.test(String(item.material ?? "").toLowerCase());
    const style = kind === "dome" || kind === "onion" ? 4
      : glass ? 2 : facadeStyle(item.type, height, (east - west) * M_LON * Math.cos((cy * Math.PI) / 180) * (north - south) * M_LAT);
    parts.push({
      height, base, style, uv: uvOf(x, y, cx, cy), ring, west, south, east, north, tint: hash(item.id ?? parts.length),
      osmId: item.id == null ? null : `way/${item.id}`, mappedPart: item.part,
      colour: item.colour, roofColour: item.roof_colour, name: item.name, measured: Number.isFinite(item.height), landmark: true,
      roof: kind === "flat" ? null : { kind, shape: item.roof_shape, height: roofHeight, direction: item.roof_direction, orientation: item.roof_orientation },
    });
  }
  return parts;
}

// Drop footprints that a mapped landmark of about the same size already draws.
export function withoutCovered(parts, landmarks) {
  if (!landmarks.length) return parts;
  return parts.filter((part) => {
    const n = part.ring.length / 2;
    let cx = 0, cy = 0;
    for (let i = 0; i < n; i++) { cx += part.ring[i * 2]; cy += part.ring[i * 2 + 1]; }
    cx /= n; cy /= n;
    const size = (part.east - part.west) * (part.north - part.south);
    return !landmarks.some((mark) => cx >= mark.west && cx <= mark.east && cy >= mark.south && cy <= mark.north
      && inside(mark.ring, cx, cy) && (mark.east - mark.west) * (mark.north - mark.south) >= size * 0.4);
  });
}

export function createBuildings(earth, { tilesUrl, api = "/api/v1" }) {
  const { viewer, scene } = earth;
  const tiles = new Map(); // "x/y" → { primitive, status, used }
  const lighting = createLandmarkLighting(earth);
  const landmarkMeshes = createLandmarkMeshes(earth);
  const designed = createDesignedLandmarks(earth, api, lighting, invalidateFootprints);

  function invalidateFootprints([west, south, east, north]) {
    for (const entry of tiles.values()) {
      if (!entry.paint || entry.repaintTimer || entry.cancelled) continue;
      const area = entry.area;
      if (area.east < west || area.west > east || area.north < south || area.south > north) continue;
      entry.repaintTimer = setTimeout(() => {
        entry.repaintTimer = 0;
        if (!entry.cancelled) void entry.paint().catch((error) => console.warn("Building footprints could not be updated", error));
      }, 160);
    }
  }
  const KEEP = earth.budget?.buildingTiles ?? KEEP_DEFAULT;
  let template = null;
  // Off by default: over sharp satellite imagery the photo itself reads as 3D (buildings lean in it,
  // as comparable open globes do without a key). The switch turns on these generated buildings.
  let enabled = false;
  let busy = 0;
  let centreTile = [0, 0];
  // Following an aircraft above ~2 km: the ground streams past too fast for buildings to matter.
  const clearance = () => {
    const camera = viewer.camera.positionCartographic;
    const terrain = viewer.scene.globe.getHeight(camera);
    return camera.height - (Number.isFinite(terrain) ? terrain : 0);
  };
  const riding = () => Boolean(earth.air?.following && clearance() > 2000);
  const queue = [];
  let overtureDown = 0; // time until which Overture is skipped after it failed
  const localArchive = earth.config.local_building_archive;
  let street = earth.streetView && !localArchive;

  async function templateUrl() {
    if (template) return template;
    const tilejson = await getJSON(tilesUrl);
    template = tilejson.tiles[0];
    return template;
  }

  // Overture publishes footprints and parts in the same archive tile.
  async function readTile(x, y, signal, street) {
    if (!street && (localArchive || Date.now() > overtureDown)) {
      try {
        // The server may be reading a cold Overture partition; past 30 s fall back to OSM for this tile.
        const response = await fetch(`${api}/buildings/overture/14/${x}/${y}?render=1`,
          { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) });
        if (localArchive && response.status === 204) return { source: "overture", layers: {} };
        if (response.ok && response.status !== 204) {
          const layers = readLayers(new Uint8Array(await response.arrayBuffer()), ["building", "building_part"], 3, BUILDING_FIELDS);
          if (localArchive || layers.building?.features.length || layers.building_part?.features.length) return { source: "overture", layers };
        }
        if (localArchive) throw new Error(`Local building archive returned HTTP ${response.status}`);
        if (response.status >= 500) overtureDown = Date.now() + 60000;
      } catch (error) {
        if (localArchive || signal.aborted) throw error;
        console.warn("Overture buildings unavailable; using OpenStreetMap", error);
        overtureDown = Date.now() + 60000;
      }
    }
    const url = (await templateUrl()).replace("{z}", Z).replace("{x}", x).replace("{y}", y);
    const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return { source: "osm", layers: readLayers(new Uint8Array(await response.arrayBuffer()),
      ["building", "building_part"], 3, BUILDING_FIELDS) };
  }

  // Satellite height estimates for a tile where Open Buildings covers it (Africa, South and Southeast Asia,
  // Latin America); null elsewhere or on any failure, which only leaves the size-based guesses.
  let heightsDown = 0;
  function readHeights(x, y) {
    const [, lat] = toLonLat(x, y, 0.5, 0.5, 1);
    if (Date.now() < heightsDown || lat > 42 || lat < -56) return Promise.resolve(null);
    return fetch(`${api}/buildings/heights/14/${x}/${y}`, { signal: AbortSignal.timeout(60000) })
      .then(async (response) => {
        if (response.status >= 500) heightsDown = Date.now() + 120000;
        if (!response.ok || response.status === 204) return null;
        const grid = new Uint16Array(await response.arrayBuffer());
        return grid.length === 256 * 256 ? heightSampler(grid, x, y) : null;
      })
      .catch(() => null);
  }

  // Shaped and coloured OpenStreetMap buildings for a tile (domes, spires, pitched roofs); null when
  // Overpass is busy, which only costs the tile its flat-topped stand-ins.
  let landmarksDown = 0;
  function readLandmarks(x, y) {
    if (Date.now() < landmarksDown) return Promise.resolve(null);
    return fetch(`${api}/buildings/landmarks/14/${x}/${y}`, { signal: AbortSignal.timeout(90000) })
      .then((response) => {
        if (response.ok) return response.json();
        if (response.status >= 500) landmarksDown = Date.now() + 120000;
        return null;
      })
      .catch(() => null);
  }

  function show(entry, mesh, sourceName) {
    const old = entry.primitive;
    entry.footprints = mesh.footprints;
    entry.sourceName = sourceName;
    entry.primitive = scene.primitives.add(new Cesium.Primitive({
      geometryInstances: new Cesium.GeometryInstance({ geometry: mesh.geometry, id: { kind: "building", tile: entry } }),
      appearance: buildingAppearance(entry.street ? earth.basemapId : "satellite"),
      asynchronous: false,
      compressVertices: false,
      releaseGeometryInstances: true,
      shadows: Cesium.ShadowMode.DISABLED,
    }));
    entry.primitive.show = visible();
    if (old) scene.primitives.remove(old);
    entry.status = "ok";
    earth.governor?.burst(800);
  }

  async function build(key, x, y) {
    const entry = tiles.get(key);
    try {
      // Only the tiles around the view centre ask for landmark roofs.
      const near = Math.max(Math.abs(x - centreTile[0]), Math.abs(y - centreTile[1])) <= 1;
      const street = entry.street;
      const heightsAsk = street ? Promise.resolve(null) : readHeights(x, y);
      const streetGround = street ? groundGrid(viewer, x, y, true) : null;
      const { source, layers } = await readTile(x, y, entry.controller.signal, street);
      if (entry.cancelled) return;
      // Heights already on the server's disk arrive with the footprints; a cold read (several seconds) is
      // not waited for, and is ready the next time the tile loads.
      const heightAt = await Promise.race([heightsAsk, new Promise((resolve) => setTimeout(() => resolve(null), 1500))]);
      if (entry.cancelled) return;
      const landmarksAsk = !street && near && source === "osm" ? readLandmarks(x, y) : Promise.resolve(null);
      entry.source = source;
      // Very small footprints add thousands of triangles but little to the picture: drop sheds and
      // kiosks on tiles away from the view centre, and more of them when the camera is higher.
      const outer = Math.max(Math.abs(x - centreTile[0]), Math.abs(y - centreTile[1])) > 0;
      const minArea = street ? (outer ? 8 : 2) : (clearance() > 1500 ? 40 : 12) * (outer ? 2 : 1);
      const parts = await buildingParts(x, y, layers, source, minArea, () => entry.cancelled, heightAt, street);
      if (entry.cancelled) return;
      // Landmark roofs that arrive within 5 s go into the first build; later ones rebuild the tile once.
      const early = await Promise.race([landmarksAsk, new Promise((resolve) => setTimeout(() => resolve(undefined), 5000))]);
      if (entry.cancelled) return;
      const marks = early ? landmarkParts(x, y, early.parts) : [];
      const all = [...withoutCovered(parts, marks), ...marks];
      if (!all.length && early !== undefined && !hasLandmarkMesh(key)) {
        entry.status = "empty";
        return;
      }
      // Ground height under each building, from the terrain in use.
      const groundAt = await (streetGround ?? groundGrid(viewer, x, y));
      if (entry.cancelled) return;
      const terrainAt = (lon, lat) => groundAt(...uvOf(x, y, lon, lat));
      const modelled = await landmarkMeshes.attach(key, groundAt, (lon, lat) => uvOf(x, y, lon, lat), visible());
      if (entry.cancelled) return;
      const keep = (part) => !modelled || !overlapsLandmark(modelled, part);
      const sourceName = source === "overture" ? "Overture Maps (OSM, Microsoft, Google)" : "OpenStreetMap";
      const named = (count) => (count ? `${sourceName}; roofs from OpenStreetMap` : sourceName);
      entry.parts = all.filter(keep);
      entry.landmarks = marks.length;
      const [west, north] = toLonLat(x, y, 0, 0, 1);
      const [east, south] = toLonLat(x, y, 1, 1, 1);
      entry.area = { west, east, south, north };
      // Reuse prepared footprints when landmarks arrive or leave. Only swap the merged
      // geometry after its replacement is ready, so a slow download cannot blank a tile.
      let painted = null;
      let painting = false;
      let dirty = false;
      entry.paint = async () => {
        if (painting) { dirty = true; return; }
        painting = true;
        try {
          do {
            dirty = false;
            const parts = designed.filter(entry.parts, entry.area);
            if (painted && parts.length === painted.length && parts.every((part, i) => part === painted[i])) continue;
            const mesh = parts.length ? await meshOf(parts, groundAt, () => entry.cancelled, terrainAt, street) : null;
            if (entry.cancelled) return;
            if (dirty) continue;
            if (mesh) show(entry, mesh, named(entry.landmarks));
            else {
              if (entry.primitive) scene.primitives.remove(entry.primitive);
              entry.primitive = null;
              entry.status = "empty";
              scene.requestRender();
            }
            painted = parts;
          } while (dirty && !entry.cancelled);
        } finally {
          painting = false;
        }
      };
      await entry.paint();
      if (early === undefined) {
        landmarksAsk.then((late) => {
          const lateMarks = landmarkParts(x, y, late?.parts);
          if (!lateMarks.length || entry.cancelled || !tiles.has(key)) return;
          entry.parts = [...withoutCovered(parts, lateMarks), ...lateMarks].filter(keep);
          entry.landmarks = lateMarks.length;
          return entry.paint();
        }).catch((error) => console.warn("Landmark roofs could not be drawn", error));
      }
    } catch (error) {
      if (entry.cancelled) return;
      console.warn("Buildings tile failed", key, error);
      entry.status = "error";
      entry.retryAt = Date.now() + 20000;
    }
  }

  function pump() {
    while (busy < (street && earth.budget?.tier === "high" ? 3 : 2) && queue.length) {
      const { key, x, y } = queue.shift();
      const entry = tiles.get(key);
      if (!entry || entry.cancelled || entry.started) continue;
      entry.started = true;
      busy++;
      // Last resort: whatever stalls, a slot frees after 60 s and the tile is retried later.
      let freed = false;
      const free = () => { if (freed) return; freed = true; busy--; pump(); };
      const timer = setTimeout(() => {
        if (entry.status === "loading" && tiles.get(key) === entry) drop(key);
        free();
      }, 60000);
      build(key, x, y).finally(() => { clearTimeout(timer); free(); });
    }
  }

  function drop(key) {
    const entry = tiles.get(key);
    if (!entry) return;
    entry.cancelled = true;
    clearTimeout(entry.repaintTimer);
    entry.controller?.abort();
    landmarkMeshes.drop(key);
    if (entry.primitive) scene.primitives.remove(entry.primitive);
    tiles.delete(key);
  }

  function plan() {
    if (!enabled || earth.photoreal?.show || earth.cityMeshInView()) { designed.clear(); return; }
    const height = clearance();
    if (height > MAX_HEIGHT || riding()) { designed.clear(); return; }
    const { lon, lat } = earth.center();
    const [cx, cy] = tileOf(lon, lat);
    centreTile = [cx, cy];
    const pitch = Cesium.Math.toDegrees(viewer.camera.pitch);
    // 3×3 tiles around the centre; 5×5 only when looking down from low enough to see them all.
    const reach = height < 1500 || pitch > -30 || earth.lightDetail ? 1 : 2;
    designed.plan(cx, cy, reach, { lon, lat, height });
    const wanted = [];
    const world = 2 ** Z;
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
      if (cy + dy < 0 || cy + dy >= world) continue;
      wanted.push([((cx + dx) % world + world) % world, cy + dy, dx * dx + dy * dy]);
    }
    if (street && pitch > -38 && !earth.lightDetail) {
      // Use the visible midground when a low-angle view crosses a river or valley.
      // A square around the aim point can spend its entire budget on empty tiles.
      const { clientWidth, clientHeight } = scene.canvas;
      const near = new Set(wanted.map(([x, y]) => `${x}/${y}`));
      const camera = viewer.camera;
      for (const v of [0.46, 0.36, 0.6]) for (const u of [0.5, 0.27, 0.73]) {
        const ray = camera.getPickRay(new Cesium.Cartesian2(clientWidth * u, clientHeight * v));
        const hit = ray && earth.globe.pick(ray, scene);
        if (!hit || Cesium.Cartesian3.distance(camera.positionWC, hit) > 9000) continue;
        const place = earth.globe.ellipsoid.cartesianToCartographic(hit);
        const [x, y] = tileOf(Cesium.Math.toDegrees(place.longitude), Cesium.Math.toDegrees(place.latitude));
        const key = `${x}/${y}`;
        if (near.has(key)) continue;
        near.add(key);
        wanted.push([x, y, 4 + Math.abs(v - 0.55) * 10 + Math.abs(u - 0.5)]);
      }
    }
    wanted.sort((a, b) => a[2] - b[2]);
    const now = Date.now();
    queue.length = 0;
    const wantedKeys = new Set(wanted.map(([x, y]) => `${x}/${y}`));
    for (const [key, entry] of tiles) if (entry.status === "loading" && !wantedKeys.has(key)) drop(key);
    for (const [x, y] of wanted) {
      const key = `${x}/${y}`;
      const entry = tiles.get(key);
      // A tile queued earlier but not started yet goes back in the (rebuilt) queue, nearest first.
      if (entry && entry.status === "loading" && !entry.started) { entry.used = now; queue.push({ key, x, y }); continue; }
      if (entry && !(entry.status === "error" && now > entry.retryAt)) { entry.used = now; continue; }
      if (entry) drop(key);
      tiles.set(key, { status: "loading", used: now, controller: new AbortController(), street });
      queue.push({ key, x, y });
    }
    pump();
    if (tiles.size > KEEP) {
      const old = [...tiles.entries()].sort((a, b) => a[1].used - b[1].used).slice(0, tiles.size - KEEP);
      for (const [key] of old) drop(key);
    }
  }

  document.addEventListener("earth:basemap", () => {
    const next = earth.streetView && !localArchive;
    if (next === street) {
      if (street) for (const entry of tiles.values()) {
        if (entry.primitive) entry.primitive.appearance = buildingAppearance(earth.basemapId);
      }
      return;
    }
    street = next;
    queue.length = 0;
    for (const key of tiles.keys()) drop(key);
    plan();
  });
  viewer.camera.moveEnd.addEventListener(plan);
  earth.zoomSettled.addEventListener(plan);
  // Buildings fade out of the picture above ~8 km, where loaded tiles would show as square patches.
  let high = false;
  let wasRiding = false;
  const visible = () => enabled && !earth.photoreal?.show && !earth.cityMeshInView() && !high && !riding();
  function sync() {
    const show = visible();
    for (const entry of tiles.values()) if (entry.primitive) entry.primitive.show = show;
    landmarkMeshes.sync(show);
    if (!show) designed.clear();
  }
  viewer.camera.moveEnd.addEventListener(sync);
  viewer.camera.changed.addEventListener(() => {
    const height = clearance();
    if (high !== height > 6000) { high = height > 6000; sync(); }
    const ride = riding();
    if (ride !== wasRiding) { wasRiding = ride; sync(); }
    // Start a new tile ring when the camera settles. Keep the previous meshes during a pan.
  });
  viewer.camera.percentageChanged = 0.2;

  return {
    get enabled() { return enabled; },
    setEnabled(on) {
      enabled = on;
      sync();
      if (on) plan();
    },
    // Photoreal tiles carry their own buildings; hide these while they show.
    sync,
    get count() { return [...tiles.values()].filter((entry) => entry.status === "ok").length; },
    /** The building under a clicked point in a picked tile, with its footprint for address matching. */
    describe(tile, coordinates, pad = 0.00004) {
      const fallback = { properties: { title: "Building", Source: tile?.sourceName } };
      if (!tile?.footprints || !coordinates) return fallback;
      const [lon, lat] = coordinates;
      let best = null, bestArea = Infinity, bestContainsClick = false;
      for (const f of tile.footprints) {
        if (lon < f.west - pad || lon > f.east + pad || lat < f.south - pad || lat > f.north + pad) continue;
        if (f.holes?.some((hole) => inside(hole, lon, lat))) continue;
        const containsClick = inside(f.ring, lon, lat);
        const area = (f.east - f.west) * (f.north - f.south);
        if (!containsClick && !pad) continue;
        if ((containsClick && !bestContainsClick) || (containsClick === bestContainsClick && area < bestArea)) {
          best = f; bestArea = area; bestContainsClick = containsClick;
        }
      }
      if (!best) return fallback;
      return { footprint: best, properties: { title: typeof best.name === "string" && best.name ? best.name : "Building",
        "Height (m)": `${Math.round(best.height)}${best.measured ? "" : " (estimated)"}`,
        ...(best.heightSource ? { "Height source": best.heightSource } : {}),
        ...(best.mappedPart ? { Model: "Mapped building part" } : {}),
        ...(best.roof ? { Roof: String(best.roof).replace(/_/g, " ") + (best.roofInferred ? " (estimated)" : "") } : {}),
        ...(best.facade && best.facade !== "landmark" ? { Facade: `${best.facade} (generated)` } : {}), Source: tile.sourceName } };
    },
    onGround(coordinates) {
      if (!visible()) return null;
      const tile = tiles.get(tileOf(...coordinates).join("/"));
      if (!tile?.primitive?.show) return null;
      const description = this.describe(tile, coordinates, 0);
      return description.footprint ? description : null;
    },
    plan,
    tiles,
  };
}
