// Building footprints to one mesh per map tile: reads vector tile features, works out heights, roofs and
// facades, and writes the vertices. No Cesium and no page access here, so building-worker.js can run it
// away from the main thread (and Node can test it).

import clipping from "../vendor/polygon-clipping/index.mjs";
import { triangulate } from "./triangulate.js";

export const Z = 14;
const RADIANS = Math.PI / 180;
const M_LAT = 110540, M_LON = 111320;
export const GRID = 8; // ground heights per tile side, less one
export const DETAIL_GRID = 48;
export const PLACE_WIDTH = 256; // buildings to a row of the table that holds how far each has moved
export const MOST_PARTS = PLACE_WIDTH * 256; // the row and column each fit one byte
const FOUNDATION = 8; // m of wall below the ground
const SLICE_MS = 6; // yield during dense tiles, so a worker can notice that a tile is no longer wanted

// Simple fixed light for the baked shading: walls facing it are brighter, roofs brightest, wall feet
// a little darker (a cheap contact shadow). Every building is one matte charcoal (see buildings.js): only this light
// tells one face from the next.
const LIGHT = (() => { const a = (220 * Math.PI) / 180; return [Math.sin(a), Math.cos(a)]; })();

// The kind of building, for its card.
export const FACADES = [
  { name: "house" },
  { name: "apartments" },
  { name: "glass tower" },
  { name: "industrial" },
  { name: "landmark" },
];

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

export function tileOf(lon, lat) {
  const n = 2 ** Z;
  const x = Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
  const rad = (Math.min(85.05112878, Math.max(-85.05112878, lat)) * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return [x, Math.min(n - 1, Math.max(0, y))];
}

export function toLonLat(x, y, px, py, extent) {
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

const SATELLITE = "Google Open Buildings 2.5D (satellite estimate)";
const NEARBY = "Estimated from similar buildings nearby";
const sizeClass = (squareMetres) => (squareMetres < 60 ? 0 : squareMetres < 150 ? 1 : squareMetres < 400 ? 2 : squareMetres < 1500 ? 3 : 4);

/**
 * Better heights for the buildings that came without one. First Open Buildings' satellite estimate over the
 * footprint (`grid`, see heightSampler), where it covers the tile. Then, where enough buildings of the same size in
 * this tile have a measured height and they are most of that size, their middle height. Else the guess by type and
 * size. Run again when the satellite grid arrives later: it starts over from what was mapped.
 */
export function estimateHeights(parts, x, y, grid = null) {
  const satellite = grid ? footprintHeight(grid, x, y) : null;
  const known = [[], [], [], [], []], all = [0, 0, 0, 0, 0];
  for (const part of parts) {
    if (part.mappedPart || part.landmark) continue;
    const { guess } = part;
    if (guess) {
      const seen = satellite?.(part) ?? 0;
      Object.assign(part, seen >= 2.5
        ? { height: Math.max(part.base + 2.5, seen), heightSource: SATELLITE, estimate: true }
        : { height: part.base + guessHeight({ class: guess.type }, guess.area, part.tint) + guess.roofHeight, heightSource: null, estimate: false });
    }
    const size = sizeClass(guess?.area ?? partArea(part));
    all[size]++;
    if (!guess || part.estimate) known[size].push(part.height - part.base);
  }
  const middle = known.map((heights, size) => {
    if (heights.length < 8 || heights.length < all[size] * 0.5) return null;
    heights.sort((a, b) => a - b);
    return heights[heights.length >> 1];
  });
  for (const part of parts) {
    if (!part.guess || part.estimate) continue;
    const typical = middle[sizeClass(part.guess.area)];
    if (typical == null) continue;
    // Not all one height: a street of equal blocks reads as a single slab.
    part.height = part.base + Math.max(2.5, typical * (0.88 + 0.06 * (part.tint % 5)));
    part.heightSource = NEARBY;
  }
  return parts;
}

function partArea(part) {
  const lonMetres = M_LON * Math.cos(part.ring[1] * RADIANS);
  let area = 0;
  for (let i = 0, j = part.ring.length - 2; i < part.ring.length; j = i, i += 2) {
    area += part.ring[j] * part.ring[i + 1] - part.ring[i] * part.ring[j + 1];
  }
  return Math.abs(area) / 2 * lonMetres * M_LAT;
}

/** Height over a footprint from an Open Buildings grid: the upper quarter of the cells inside it, else its centre. */
export function footprintHeight(grid, x, y) {
  const n = 2 ** Z, centre = heightSampler(grid, x, y);
  const column = (lon) => ((lon + 180) / 360 * n - x) * 256;
  const row = (lat) => { const s = Math.sin(lat * RADIANS); return ((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n - y) * 256; };
  return (part) => {
    const left = Math.max(0, Math.floor(column(part.west))), right = Math.min(255, Math.floor(column(part.east)));
    const top = Math.max(0, Math.floor(row(part.north))), bottom = Math.min(255, Math.floor(row(part.south)));
    const heights = [];
    for (let py = top; py <= bottom && heights.length < 400; py++) for (let px = left; px <= right; px++) {
      const value = grid[py * 256 + px];
      if (!value) continue;
      const lon = (x + (px + 0.5) / 256) / n * 360 - 180;
      const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + (py + 0.5) / 256) / n))) / RADIANS;
      if (insideFootprint(part, lon, lat)) heights.push(value / 10);
    }
    if (heights.length < 2) return centre((part.west + part.east) / 2, (part.south + part.north) / 2);
    heights.sort((a, b) => a - b);
    return heights[Math.floor(heights.length * 0.75)];
  };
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
const ECCENTRICITY = 0.0066943799901413165;
export const BUILDING_FIELDS = new Set(["id", "building_id", "has_parts", "@name", "@height_source", "@geometry_source",
  "class", "subtype", "building", "type", "height", "min_height", "num_floors", "min_floor", "render_height",
  "render_min_height", "roof_shape", "roof_height", "roof_direction", "roof_orientation",
  "roof_material", "facade_material", "hide_3d", "is_underground"]);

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

/**
 * Footprints as mesh parts, with the heights they were mapped with: a measured height, else floors. The others get a
 * first guess and `guess`, for estimateHeights to do better.
 */
export async function buildingParts(x, y, layers, source, minArea, cancelled = () => false) {
  const osm = source === "osm";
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
      const drawn = validNumber(osm ? p.render_height : p.height);
      const levels = validNumber(p.num_floors);
      const mappedBase = validNumber(osm ? p.render_min_height : p.min_height);
      if (osm && drawn === 0) continue;
      // OpenMapTiles writes 5 m for every building nobody gave a height: that is not a measurement.
      const mapped = osm && drawn === 5 && !mappedBase ? null : drawn;
      const base = mappedBase ?? (osm ? 0 : (validNumber(p.min_floor) ?? 0) * 3.2);
      const kind = roofKind(p.roof_shape);
      for (const [outer, ...inner] of polygons(feature.rings)) {
        if (!ownsOvertureFootprint(outer, extent)) continue;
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
        const known = mapped > 0 || levels > 0;
        // OSM-derived Overture parts use the mapped roof elevation above ground as their height.
        const height = Math.max(base + 0.5, mapped > 0 ? (mapped > base ? mapped : base + mapped) :
          base + (levels > 0 ? levels * floorHeight : isPart ? Math.min(guessHeight({ class: type }, area, tint), 8) :
            guessHeight({ class: type }, area, tint)) + roofHeight);
        if (height <= base) continue;
        // A pitched roof is only guessed over a known height: an estimate may still change by several floors.
        const roof = kind !== "flat" ? { kind, shape: p.roof_shape, height: roofHeight, direction: p.roof_direction,
          orientation: p.roof_orientation, directionIsRidge: source === "overture" }
          : !osm && known && !p.roof_shape && !p.roof_material && !p["@name"] && !isPart && !base && !holes.length
            ? inferredHouseRoof(ring, area, height, type, tint) : null;
        parts.push({ ring, holes, west, south, east, north, uv: uvOf(x, y, cx, cy), height, base,
          id: p.id, parentId: p.building_id, tint, mappedPart: isPart,
          osmId: osm ? footprintRef(feature.id) : null,
          style: styleHint ?? facadeStyle([type, parent?.["@name"]].filter(Boolean).join(" "), height - base, area),
          name: p["@name"] || parent?.["@name"],
          measured: mapped > 0, heightSource: mapped > 0 ? p["@height_source"] ?? "OpenStreetMap" : levels > 0 ? "Floor count" : null,
          guess: known || isPart ? null : { type, area, roofHeight },
          roof,
        });
        if (isPart && base < 1 && p.building_id) complete.add(p.building_id);
      }
    }
  }
  if (!osm) await append(details, layers.building_part?.extent ?? 4096, true);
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

const BEVEL_ROOFS_PER_TILE = 64;
const BEVEL_REACH = 650;
const BEVEL_WIDTH = 0.45;

// Inset a simple convex roof. Keep the outer footprint where the walls meet the ground.
function insetRoof(ring) {
  const { local, toLonLat } = frameOf(ring);
  const edges = local.map(([x, y], i) => {
    const [bx, by] = local[(i + 1) % local.length];
    const length = Math.hypot(bx - x, by - y);
    return { dx: (bx - x) / length, dy: (by - y) / length, length };
  });
  const turn = (a, b) => a.dx * b.dy - a.dy * b.dx;
  const winding = Math.sign(turn(edges[0], edges[1]));
  const inset = [];
  for (let i = 0; i < local.length; i++) {
    const a = edges[(i + local.length - 1) % local.length], b = edges[i];
    const bisector = 1 + a.dx * b.dx + a.dy * b.dy;
    if (b.length < 4 || winding * turn(a, b) < 0.2 || bisector < 0.3) return null;
    const [x, y] = local[i], offset = winding * BEVEL_WIDTH / bisector;
    const px = x - (a.dy + b.dy) * offset, py = y + (a.dx + b.dx) * offset;
    if (edges.some(({ dx, dy }, j) => {
      const [ex, ey] = local[j];
      return winding * (dx * (py - ey) - dy * (px - ex)) < BEVEL_WIDTH - 0.001;
    })) return null;
    inset.push(...toLonLat(px, py));
  }
  return inset;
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
  const indices = triangulate(rings, cosLat);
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

// The box around the vertices, as a sphere: close enough for culling a whole tile.
function sphereAround(values) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < values.length; i++) {
    const axis = i % 3;
    if (values[i] < low[axis]) low[axis] = values[i];
    if (values[i] > high[axis]) high[axis] = values[i];
  }
  const center = low.map((value, axis) => (value + high[axis]) / 2);
  return { center, radius: Math.hypot(...center.map((value, axis) => high[axis] - value)) };
}

// Use the uphill edge and the ground under the interior. Sampling the centre
// alone lets narrow or irregular footprints disappear into the higher side.
export function footprintGround(part, centre, terrainAt) {
  if (!terrainAt) return centre;
  let highest = centre;
  groundPoints(part, (lon, lat) => {
    const height = terrainAt(lon, lat);
    if (Number.isFinite(height)) highest = Math.max(highest, height);
  });
  // Elevated parts retain their clearance. Ground-level walls extend down to grade.
  // Leave room for interpolation between terrain samples. The solid
  // foundation fills this gap while the entire façade remains above grade.
  return Math.max(centre, highest - part.base) + 0.6;
}

// The places along a footprint's edge and inside it whose ground it must clear.
function groundPoints(part, sample) {
  const ring = part.ring;
  const spacing = 16;
  const lonMetres = M_LON * Math.cos(ring[1] * RADIANS);
  for (let i = 0; i < ring.length; i += 2) {
    const next = (i + 2) % ring.length;
    const dx = ring[next] - ring[i], dy = ring[next + 1] - ring[i + 1];
    const steps = Math.min(20, Math.max(1, Math.ceil(Math.hypot(dx * lonMetres, dy * M_LAT) / spacing)));
    for (let j = 0; j < steps; j++) sample(ring[i] + dx * j / steps, ring[i + 1] + dy * j / steps);
  }
  const width = part.east - part.west, depth = part.north - part.south;
  const cols = Math.min(12, Math.max(1, Math.ceil(width * lonMetres / spacing)));
  const rows = Math.min(12, Math.max(1, Math.ceil(depth * M_LAT / spacing)));
  for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
    const lon = part.west + width * (col + 0.5) / cols;
    const lat = part.south + depth * (row + 0.5) / rows;
    if (insideFootprint(part, lon, lat)) sample(lon, lat);
  }
}

/**
 * Where each building's ground is read, so that the page can work out what it stands on in the same frame as the
 * terrain changes, without asking the worker. `points` holds u and v over the tile in 65535ths, the centre first;
 * building i owns points ends[i - 1] to ends[i]. `bases` is how high a part starts, `leaders` the first part of the
 * same building (its parts share one ground), or -1.
 */
export function footingsOf(parts, x, y) {
  const parents = new Set(parts.map(part => part.parentId).filter(id => id != null));
  const leaders = new Int32Array(parts.length).fill(-1), first = new Map();
  const ends = new Uint32Array(parts.length), bases = new Float32Array(parts.length);
  let points = new Uint16Array(parts.length * 16), used = 0;
  const put = (u, v) => {
    if (used + 2 > points.length) { const more = new Uint16Array(points.length * 2); more.set(points); points = more; }
    points[used++] = Math.round(Math.min(1, Math.max(0, u)) * 65535);
    points[used++] = Math.round(Math.min(1, Math.max(0, v)) * 65535);
  };
  parts.forEach((part, i) => {
    put(...part.uv);
    groundPoints(part, (lon, lat) => put(...uvOf(x, y, lon, lat)));
    ends[i] = used / 2;
    bases[i] = part.base;
    const parent = part.parentId ?? (parents.has(part.id) ? part.id : null);
    if (parent == null) return;
    if (first.has(parent)) leaders[i] = first.get(parent);
    else first.set(parent, i);
  });
  return { points: points.slice(0, used), ends, bases, leaders };
}

/** What each building stands on, from footingsOf and a square grid of ground heights over the tile. */
export function groundsOn({ points, ends, bases, leaders }, heights) {
  const at = gridSampler(heights), grounds = new Float32Array(ends.length);
  let start = 0;
  for (let i = 0; i < ends.length; i++) {
    const centre = at(points[start * 2] / 65535, points[start * 2 + 1] / 65535);
    let highest = centre;
    for (let k = start + 1; k < ends[i]; k++) highest = Math.max(highest, at(points[k * 2] / 65535, points[k * 2 + 1] / 65535));
    grounds[i] = Math.max(centre, highest - bases[i]) + 0.6;
    start = ends[i];
  }
  // The parts of one building share the highest ground of them all.
  for (let i = 0; i < ends.length; i++) if (leaders[i] >= 0) grounds[leaders[i]] = Math.max(grounds[leaders[i]], grounds[i]);
  for (let i = 0; i < ends.length; i++) if (leaders[i] >= 0) grounds[i] = grounds[leaders[i]];
  return grounds;
}

/** The ground each building stands on, in the order of `parts`. The parts of one building share theirs. */
export async function groundsOf(parts, groundAt, terrainAt, cancelled = () => false) {
  const parents = new Set(parts.map(part => part.parentId).filter(id => id != null));
  const parentOf = part => part.parentId ?? (parents.has(part.id) ? part.id : null);
  const grounds = new Float64Array(parts.length), shared = new Map();
  let deadline = performance.now() + SLICE_MS;
  for (let i = 0; i < parts.length; i++) {
    if (performance.now() >= deadline) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (cancelled()) return null;
      deadline = performance.now() + SLICE_MS;
    }
    grounds[i] = footprintGround(parts[i], groundAt(...parts[i].uv), terrainAt);
    const parent = parentOf(parts[i]);
    if (parent != null) shared.set(parent, Math.max(grounds[i], shared.get(parent) ?? -Infinity));
  }
  return grounds.map((ground, i) => shared.get(parentOf(parts[i])) ?? ground);
}

/**
 * One merged mesh for a tile's footprints: positions (double) and indices, and four bytes for every vertex: which
 * building it belongs to (column and row, PLACE_WIDTH to a row) and its baked light (0..1.3 as 0..255). `grounds` is
 * what each building stands on, so the page can move it with the ground without another mesh.
 */
export async function meshOf(parts, groundAt, cancelled, terrainAt = null, street = false, bevelAt = null) {
  parts = parts.slice(0, MOST_PARTS);
  const grounds = await groundsOf(parts, groundAt, terrainAt, cancelled);
  if (!grounds) return null;
  let vertexCount = 0, indexCount = 0;
  const plans = [];
  const parents = new Set(parts.map(part => part.parentId).filter(id => id != null));
  const lonScale = bevelAt ? M_LON * Math.cos(bevelAt.lat * RADIANS) : 0;
  const beveled = bevelAt && new Set(parts
    .filter(part => part.ring.length === 8 && !part.roof && !part.holes?.length && !part.base &&
      !part.mappedPart && part.parentId == null && !parents.has(part.id) && part.height >= 4)
    .map(part => ({ part, distance: Math.hypot(
      (((part.west + part.east) / 2 - bevelAt.lon + 540) % 360 - 180) * lonScale, ((part.south + part.north) / 2 - bevelAt.lat) * M_LAT) }))
    .filter(({ distance }) => distance < BEVEL_REACH)
    .sort((a, b) => a.distance - b.distance).slice(0, BEVEL_ROOFS_PER_TILE).map(({ part }) => part));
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
    const inset = beveled?.has(part) ? insetRoof(part.ring) : null;
    plans.push({ rings, frame, pitched, kind, height: kind === "flat" ? 0 : height, inset });
    const need = partBudget(part, rings, kind, pitched);
    vertexCount += need.vertices;
    indexCount += need.indices + (inset ? inset.length * 3 : 0);
  }
  const positions = new Float64Array(vertexCount * 3);
  const facts = new Uint8Array(vertexCount * 4);
  const indices = vertexCount > 65535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
  const footprints = [];
  let v = 0, k = 0, building = 0;
  const put = (lon, lat, h, shade) => {
    // WGS84 longitude, latitude and height to Earth-fixed metres.
    const a = lon * RADIANS, b = lat * RADIANS, sin = Math.sin(b), cos = Math.cos(b);
    const normal = 6378137 / Math.sqrt(1 - ECCENTRICITY * sin * sin);
    positions[v * 3] = (normal + h) * cos * Math.cos(a);
    positions[v * 3 + 1] = (normal + h) * cos * Math.sin(a);
    positions[v * 3 + 2] = (normal * (1 - ECCENTRICITY) + h) * sin;
    facts[v * 4] = building % PLACE_WIDTH; facts[v * 4 + 1] = Math.floor(building / PLACE_WIDTH);
    facts[v * 4 + 2] = Math.min(255, (shade / 1.3) * 255);
    return v++;
  };
  const tri = (a, b, c) => { indices[k++] = a; indices[k++] = b; indices[k++] = c; };
  // Brightness of a roof face sloping down towards horizontal direction (dx, dy), steepness 0..1.
  const slopeShade = (dx, dy, steep) => 1.0 + 0.22 * steep * (dx * LIGHT[0] + dy * LIGHT[1]) / (Math.hypot(dx, dy) || 1);

  function flatRoof(rings, cosLat, heightAt, shade) {
    const start = v;
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i += 2) put(ring[i], ring[i + 1], heightAt(ring[i], ring[i + 1]), shade);
    }
    const triangles = triangulate(rings, cosLat);
    for (let t = 0; t + 2 < triangles.length; t += 3) tri(start + triangles[t], start + triangles[t + 1], start + triangles[t + 2]);
  }

  deadline = performance.now() + SLICE_MS;
  for (let index = 0; index < parts.length; index++) {
    if (performance.now() >= deadline) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (cancelled()) return null;
      deadline = performance.now() + SLICE_MS;
    }
    building = index;
    const part = parts[index];
    const ring = part.ring; // [lon, lat, ...], closing point removed
    const n = ring.length / 2;
    const plan = plans[index];
    const ground = grounds[index];
    // Deep enough that slopes, and rougher terrain drawn for a moment, never show a gap under the walls.
    const bottom = ground + part.base - (part.base ? 0 : FOUNDATION);
    const roof = part.roof;
    const { rings, frame, kind, pitched, height: roofHeight, inset } = plan;
    const eave = ground + part.height - roofHeight;
    const cosLat = Math.cos((ring[1] * Math.PI) / 180);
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
    const baseAt = (lon, lat) => terrainAt && part.base === 0 ? Math.min(bottom, terrainAt(lon, lat) - FOUNDATION) : bottom;
    const wallTop = inset ? [] : null;
    const wallHeight = eave - (inset ? BEVEL_WIDTH : 0);
    const drawWall = (ax, ay, bx, by, ah, bh) => {
      const ex = (bx - ax) * cosLat, ey = by - ay, length = Math.hypot(ex, ey) || 1;
      const facing = Math.abs((ey * LIGHT[0] - ex * LIGHT[1]) / length); // |wall normal · light|
      // Directional lighting separates adjacent façades in the street basemap.
      const shade = street ? 0.47 + 0.48 * (0.5 + 0.5 * (ex * 0.866 - ey * 0.5) / length) : 0.62 + 0.3 * facing;
      // Walls darken towards the street, not towards the foot of the foundation, which is out of sight.
      const footShade = shade * (part.base ? 0.82 : Math.max(0.3, 0.82 - (0.18 * (FOUNDATION - 2)) / Math.max(3, wallHeight - ground + 2)));
      const aBase = baseAt(ax, ay), bBase = baseAt(bx, by);
      const a0 = put(ax, ay, aBase, footShade);
      const b0 = put(bx, by, bBase, footShade);
      const b1 = put(bx, by, wallHeight + bh, shade);
      const a1 = put(ax, ay, wallHeight + ah, shade);
      tri(a0, b0, b1);
      tri(a0, b1, a1);
      if (wallTop) wallTop.push(a1, b1);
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
    if (part.base > 0) flatRoof(rings, cosLat, () => bottom, 0.56);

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
          row.push(put(lon, lat, eave + lift, slopeShade(x, y, 1 - t) * (0.92 + 0.1 * t)));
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
      const top = put(frame.cx, frame.cy, eave + roofHeight, 1.06);
      const last = levels.at(-1);
      for (let i = 0; i < n; i++) tri(last[i], last[(i + 1) % n], top);
    } else if (kind === "pyramid") {
      // One flat-shaded triangle per wall up to the apex.
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const [x0, y0] = frame.local[i], [x1, y1] = frame.local[j];
        const shade = slopeShade((x0 + x1) / 2, (y0 + y1) / 2, 0.8);
        tri(put(ring[i * 2], ring[i * 2 + 1], eave, shade), put(ring[j * 2], ring[j * 2 + 1], eave, shade),
          put(frame.cx, frame.cy, eave + roofHeight, shade));
      }
    } else if (pitched) {
      for (const { points, normal } of pitched.faces) {
        const start = v;
        const shade = slopeShade(normal[0], normal[1], 0.9);
        for (const point of points) {
          const [lon, lat] = pitched.toLonLat(point);
          put(lon, lat, eave + pitched.height(point) * roofHeight, shade);
        }
        for (let i = 1; i + 1 < points.length; i++) tri(start, start + i, start + i + 1);
      }
    } else if (inset) {
      const top = v;
      flatRoof([inset], cosLat, () => eave, 1.04);
      for (let i = 0; i < n; i++) {
        const a = wallTop[i * 2], b = wallTop[i * 2 + 1], next = top + (i + 1) % n;
        tri(a, b, next);
        tri(a, next, top + i);
      }
    } else {
      flatRoof(rings, cosLat, (lon, lat) => eave + extra(lon, lat), kind === "skillion" ? 1.0 : 1.04);
    }
    footprints.push({ ring, holes: part.holes, west: part.west, south: part.south, east: part.east, north: part.north,
      name: part.name, height: part.height, measured: part.measured, heightSource: part.heightSource,
      mappedPart: part.mappedPart, roof: kind !== "flat" ? (roof.shape ?? kind) : null, roofInferred: roof?.inferred,
      facade: FACADES[part.style ?? 0].name });
  }
  const used = positions.subarray(0, v * 3);
  const geometry = {
    attributes: { position: { values: used }, buildingFacts: { values: facts.subarray(0, v * 4) } },
    indices: indices.subarray(0, k),
    boundingSphere: sphereAround(used),
  };
  return { geometry, footprints, grounds };
}

// Tile-relative (0..1) position of a point, for the ground grid.
export function uvOf(x, y, lon, lat) {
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
      name: item.name, measured: Number.isFinite(item.height), landmark: true,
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

/** Heights of a 9×9 grid over a tile as a function of the place in it (0 to 1 each way). */
export function gridSampler(heights) {
  const N = Math.sqrt(heights.length) - 1;
  return (u, v) => {
    const fx = Math.min(N - 1e-9, Math.max(0, u * N)), fy = Math.min(N - 1e-9, Math.max(0, v * N));
    const i = Math.floor(fx), j = Math.floor(fy), a = fx - i, b = fy - j;
    const at = (ii, jj) => heights[jj * (N + 1) + ii];
    return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
  };
}

// --- Which plain footprints a landmark model replaces -----------------------------------------------

export function intersects([west, south, east, north], area) {
  return area.west <= east && area.east >= west && area.south <= north && area.north >= south;
}

function matchesOsm(site, part) {
  return site.osm.includes(part.osmId) || site.osm.includes(part.id) || site.osm.includes(part.parentId);
}

export function replacesFootprint(site, part) {
  if (!intersects(site.bounds, part)) return false;
  if (matchesOsm(site, part)) return true;
  const [west, south, east, north] = site.bounds;
  const area = (part.east - part.west) * (part.north - part.south);
  if (area <= 0) return false;
  const overlap = (Math.min(east, part.east) - Math.max(west, part.west)) *
    (Math.min(north, part.north) - Math.max(south, part.south));
  if (overlap < area * 0.82) return false;
  if (part.name && part.name.toLowerCase() === site.name.toLowerCase()) return true;

  // Overture IDs do not always link back to OSM. A geometry match must also
  // contain the placement or belong to a building part well inside its bounds.
  if (!["building", "stadium", "tower"].includes(site.type)) return false;
  const [lon, lat] = site.anchor;
  if (!site.osm.length) {
    // The catalog has neither a footprint nor an OSM ID for some placements.
    // Only replace a geometry match that actually contains the anchor.
    const siteArea = (east - west) * (north - south);
    return overlap >= area * 0.95 && area >= siteArea * 0.25 &&
      part.ring && insideFootprint(part, lon, lat);
  }
  if (part.mappedPart) return overlap >= area * 0.96 && (part.base > 0 || part.height <= site.height * 1.15);
  return lon >= part.west && lon <= part.east && lat >= part.south && lat <= part.north &&
    area >= (east - west) * (north - south) * 0.13;
}

function ringPairs(ring) {
  const pairs = [];
  for (let i = 0; i < ring.length; i += 2) pairs.push([ring[i], ring[i + 1]]);
  return pairs;
}

export function subtractLandmarkFootprints(part, sites, x, y) {
  const masks = [];
  for (const site of sites) {
    if (!intersects(site.bounds, part)) continue;
    if (matchesOsm(site, part) || (!site.footprint && replacesFootprint(site, part))) return [];
    if (site.footprint) masks.push(site.footprint);
  }
  if (!masks.length) return [part];

  const areaOf = ([outer, ...holes]) => ringArea(outer) - holes.reduce((area, hole) => area + ringArea(hole), 0);
  const polygon = [part.ring, ...(part.holes ?? [])];
  const originalArea = areaOf(polygon);
  if (originalArea <= 0) return [part];
  let pieces;
  try {
    pieces = clipping.difference(polygon.map(ringPairs), ...masks).map(rings => rings.map(ring => ring.slice(0, -1).flat()));
  } catch {
    // Malformed provider geometries leave the rest of the building tile usable.
    return [part];
  }
  const remainingArea = pieces.reduce((area, piece) => area + areaOf(piece), 0);
  if (remainingArea >= originalArea * 0.999) return [part];
  if (remainingArea <= originalArea * 0.04) return [];

  // Tiny strips are rounding differences between source footprints and vector tiles.
  const minArea = Math.min(originalArea * 0.04, 12 / (M_LAT * M_LON * Math.cos(part.south * Math.PI / 180)));
  return pieces.filter(piece => areaOf(piece) > minArea).map(([ring, ...holes]) => {
    let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
    for (let i = 0; i < ring.length; i += 2) {
      west = Math.min(west, ring[i]); east = Math.max(east, ring[i]);
      south = Math.min(south, ring[i + 1]); north = Math.max(north, ring[i + 1]);
    }
    return { ...part, ring, holes, west, south, east, north, uv: uvOf(x, y, (west + east) / 2, (south + north) / 2) };
  });
}

export function overlapsLandmark(site, part) {
  const cosLat = Math.cos(site.lat * Math.PI / 180);
  const east = ((part.west + part.east) / 2 - site.lon) * 111320 * cosLat;
  const north = ((part.south + part.north) / 2 - site.lat) * 110540;
  const distance = Math.hypot(east, north);
  if (distance > site.radius) return false;
  const width = (part.east - part.west) * 111320 * cosLat;
  const depth = (part.north - part.south) * 110540;
  return part.id === site.id || part.parentId === site.id ||
    (distance < 20 && (part.name === site.name || (width > 125 && width < 195 && depth > 125 && depth < 195)));
}

// --- Footprints on their way from the worker --------------------------------------------------------
// Thousands of small objects take the page longer to receive than to use: coordinates travel as one array
// and the rest as text, unpacked only when a building is clicked.

export function packFootprints(footprints) {
  const rings = footprints.flatMap((item) => [item.ring, ...(item.holes ?? [])]);
  const points = new Float64Array(rings.reduce((sum, ring) => sum + ring.length, 0));
  let at = 0;
  for (const ring of rings) { points.set(ring, at); at += ring.length; }
  const text = JSON.stringify(footprints.map(({ ring, holes, west, south, east, north, ...rest }) =>
    [ring.length, (holes ?? []).map((hole) => hole.length), rest]));
  return { points, text };
}

export function unpackFootprints({ points, text }) {
  let at = 0;
  const take = (length) => Array.from(points.subarray(at, at += length));
  return JSON.parse(text).map(([length, holes, rest]) => {
    const ring = take(length);
    let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
    for (let i = 0; i < ring.length; i += 2) {
      west = Math.min(west, ring[i]); east = Math.max(east, ring[i]);
      south = Math.min(south, ring[i + 1]); north = Math.max(north, ring[i + 1]);
    }
    return { ...rest, ring, holes: holes.map(take), west, south, east, north };
  });
}
