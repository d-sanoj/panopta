// 3D buildings everywhere, with no key. The first source is Overture Maps (served and cached by our
// server), which merges OpenStreetMap with Microsoft and Google open building footprints, so cities
// where OpenStreetMap alone is sparse (much of India and Africa) still fill in. When Overture cannot be
// reached, OpenStreetMap footprints from the OpenFreeMap vector tiles (z14) stand in. Buildings are
// extruded on the terrain, loaded around the camera when it is low enough to see buildings, and
// dropped when the camera moves away.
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
import { readLayer } from "../city-mvt.js";
import { getJSON } from "./net.js";

const Z = 14;
const MAX_HEIGHT = 3500; // camera height (m) above which no buildings load
const KEEP_DEFAULT = 16; // tiles kept in memory (the device budget may lower it)
const SLICE = 1200; // footprints meshed per slice, so building a dense tile never stalls a frame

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
  v_night = smoothstep(0.03, -0.1, dot(normalize(world), normalize(czm_sunPositionWC)));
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
  float dark = 1.0 - 0.62 * v_night;
  float style = floor(v_facade.z / 1024.0 + 0.001);
  float seed = mod(v_facade.z, 512.0);
  if (v_facade.w < 0.5) {
    // Flat roofs of blocks, towers and sheds are tar, gravel or concrete, not the wall colour (a mapped
    // roof:colour arrives with style bit 512 set and is kept).
    bool mappedRoof = mod(v_facade.z, 1024.0) >= 512.0;
    vec3 roof = style > 0.5 && style < 3.5 && !mappedRoof ? mix(base, vec3(0.47, 0.47, 0.45), 0.6) : base;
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
  float win = step(abs(f.x - 0.5), winW * 0.5) * step(sill, f.y) * step(f.y, sill + winH);
  if (id.y < -0.5) win = 0.0;
  // Far away a bay is a few pixels: fade to the average so the grid never shimmers.
  vec2 w = fwidth(cell);
  float detail = clamp(1.6 - max(w.x, w.y) * 2.2, 0.0, 1.0);
  float r = hash12(id + vec2(seed * 7.13, seed * 1.37));
  vec3 sky = mix(vec3(0.13, 0.16, 0.2), vec3(0.45, 0.53, 0.62), clamp(0.25 + 0.6 * f.y + 0.2 * r, 0.0, 1.0));
  vec3 glass = sky * shade * dark;
  float lit = step(shop ? 0.35 : 0.6, r) * v_night;
  glass = mix(glass, vec3(1.0, 0.8, 0.52) * (0.65 + 0.45 * hash12(id.yx + seed)), lit);
  vec3 face = wall * shade * dark;
  face *= 1.0 - 0.1 * step(f.y, 0.05) * detail; // floor line
  vec3 near = mix(face, glass, win);
  vec3 far = mix(face, sky * shade * dark, winW * winH * 0.85) + vec3(1.0, 0.8, 0.52) * 0.18 * v_night * winW * winH;
  vec3 colour = mix(far, near, detail);
  colour *= mix(0.72, 1.0, clamp(cell.y * 1.4 + 0.3, 0.0, 1.0)); // darker at the foot of the wall
  out_FragColor = vec4(colour, 1.0);
}`;
let appearance = null;
const buildingAppearance = () => appearance ??= new Cesium.Appearance({
  vertexShaderSource: VERTEX_SHADER,
  fragmentShaderSource: FRAGMENT_SHADER,
  renderState: Cesium.Appearance.getDefaultRenderState(false, false),
  translucent: false,
  closed: false,
});

// Point in polygon (even-odd) for a flat [lon, lat, lon, lat, ...] ring.
function inside(ring, lon, lat) {
  let hit = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i], yi = ring[i + 1], xj = ring[j], yj = ring[j + 1];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
const PALETTE = ["#d9d4c7", "#cfc8b8", "#c4c9cf", "#e3ddd0", "#b9bfc6", "#d6cbb5", "#c9c2b5", "#aeb7c0"];

function tileOf(lon, lat) {
  const n = 2 ** Z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const rad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return [x, y];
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

// A plausible height for a footprint nobody has measured: floors when known, else by footprint size
// (sheds and houses low, large footprints taller), varied a little so blocks do not look cast in one mould.
function guessHeight(p, squareMetres, seed) {
  const floors = Number(p.num_floors);
  if (floors > 0) return floors * 3.2;
  const jitter = (seed % 5) * 0.6;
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
  if (/church|cathedral|chapel|mosque|temple|shrine|synagogue|monument|religious/.test(kind)) return 4;
  const residential = /resid|house|apartment|dormitory|detached|terrace|bungalow|cabin|semi/.test(kind);
  if (height >= 45) return residential ? 1 : 2;
  if (/office|commercial|retail|hotel|bank/.test(kind) && height >= 18) return 2;
  if (!residential && squareMetres > 4000 && height < 16) return 3;
  if (height >= 9) return 1;
  return 0;
}

// Ground height on a coarse grid over the tile, interpolated per building: tens of thousands of
// footprints cost 81 terrain samples instead of one each.
async function groundGrid(viewer, x, y) {
  const N = 8;
  const points = [];
  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) {
      const [lon, lat] = toLonLat(x, y, i / N, j / N, 1);
      points.push(Cesium.Cartographic.fromDegrees(lon, lat));
    }
  }
  // A terrain request that never answers must not hold a build slot: after 6 s use whatever heights
  // the loaded globe has (0 where it has none; the walls sink 2 m, and the tile is rebuilt later).
  const sampled = await Promise.race([sampleGround(viewer, points).then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 6000))]);
  if (!sampled) {
    for (const point of points) {
      const loaded = viewer.scene.globe.getHeight(point);
      point.height = Number.isFinite(loaded) && loaded > -500 && loaded < 9000 ? loaded : 0;
    }
  }
  const h = points.map((point) => (Number.isFinite(point.height) ? point.height : 0));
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

// Vertices and indices one part needs, so the whole tile fits in arrays sized once.
function partBudget(part) {
  const n = part.ring.length / 2;
  let vertices = n * 4, indices = n * 6;
  switch (part.roof?.kind) {
    case "dome": case "onion": vertices += n * DOME_LEVELS + 1; indices += (DOME_LEVELS - 1) * n * 6 + n * 3; break;
    case "pyramid": vertices += n * 3; indices += n * 3; break;
    case "gabled": case "hipped": vertices += 14; indices += 18; break;
    default: vertices += n; indices += (n - 2) * 3; // flat or skillion: the footprint itself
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
  const degrees = text in names ? names[text] : Number(text);
  if (!Number.isFinite(degrees)) return null;
  const r = (degrees * Math.PI) / 180;
  return [Math.sin(r), Math.cos(r)];
}

/** One merged mesh for a tile's footprints: positions (double), colours (bytes) and indices. */
export async function meshOf(parts, groundAt, cancelled) {
  let vertexCount = 0, indexCount = 0;
  for (const part of parts) {
    const need = partBudget(part);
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
  const tri = (a, b, c) => { if (k + 3 <= indices.length) { indices[k++] = a; indices[k++] = b; indices[k++] = c; } };
  // Brightness of a roof face sloping down towards horizontal direction (dx, dy), steepness 0..1.
  const slopeShade = (dx, dy, steep) => 1.0 + 0.22 * steep * (dx * LIGHT[0] + dy * LIGHT[1]) / (Math.hypot(dx, dy) || 1);

  function flatRoof(ring, n, cosLat, heightAt, rgb, shade) {
    const flat = [];
    for (let i = 0; i < n; i++) flat.push(new Cesium.Cartesian2(ring[i * 2] * cosLat, ring[i * 2 + 1]));
    const start = v;
    for (let i = 0; i < n; i++) put(ring[i * 2], ring[i * 2 + 1], heightAt(i), rgb, shade);
    const triangles = Cesium.PolygonPipeline.triangulate(flat) ?? [];
    for (let t = 0; t + 2 < triangles.length; t += 3) tri(start + triangles[t], start + triangles[t + 1], start + triangles[t + 2]);
  }

  for (let index = 0; index < parts.length; index++) {
    if (index && index % SLICE === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (cancelled()) return null;
    }
    const part = parts[index];
    const ring = part.ring; // [lon, lat, ...], closing point removed
    const n = ring.length / 2;
    const ground = groundAt(part.uv[0], part.uv[1]);
    const bottom = ground + part.base - (part.base ? 0 : 2); // sink 2 m so slopes never show a gap
    const roof = part.roof;
    const roofHeight = roof ? Math.min(roof.height, Math.max(0, part.height - part.base - 0.5)) : 0;
    const eave = ground + part.height - roofHeight;
    const colour = cssColour(part.colour, null) ?? Cesium.Color.fromCssColorString(PALETTE[part.tint % PALETTE.length]);
    const rgb = [colour.red * 255, colour.green * 255, colour.blue * 255];
    const roofColour = cssColour(part.roofColour, null);
    const roofRgb = roofColour ? [roofColour.red * 255, roofColour.green * 255, roofColour.blue * 255] : rgb;
    const cosLat = Math.cos((ring[1] * Math.PI) / 180);
    const frame = roof ? frameOf(ring) : null;
    const styleId = part.style ?? 0;
    style = styleId * 1024 + (part.tint % 512) + (part.roofColour ? 512 : 0);
    const spec = FACADES[styleId];
    // A whole number of floors from the ground to the eave, so the top floor is never cut.
    const wallHeight = Math.max(1, eave - ground);
    const floorHeight = wallHeight / Math.max(1, Math.round(wallHeight / spec.floor));

    // A skillion roof slopes one way: each wall corner rises to the roof above it.
    let extra = () => 0;
    if (roof?.kind === "skillion" && roofHeight > 0) {
      const down = compass(roof.direction) ?? [-frame.axis[1], frame.axis[0]];
      let lo = Infinity, hi = -Infinity;
      const along = frame.local.map(([x, y]) => -(x * down[0] + y * down[1]));
      for (const a of along) { lo = Math.min(lo, a); hi = Math.max(hi, a); }
      extra = (i) => (hi > lo ? ((along[i] - lo) / (hi - lo)) * roofHeight : 0);
    }

    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = ring[i * 2], ay = ring[i * 2 + 1], bx = ring[j * 2], by = ring[j * 2 + 1];
      const ex = (bx - ax) * cosLat, ey = by - ay, length = Math.hypot(ex, ey) || 1;
      const facing = Math.abs((ey * LIGHT[0] - ex * LIGHT[1]) / length); // |wall normal · light|
      const shade = 0.62 + 0.3 * facing;
      // A whole number of window bays on this wall (none on walls narrower than a bay).
      const metres = Math.hypot(ex * M_LON, ey * M_LAT);
      const bays = metres < spec.bay * 0.7 ? 0 : Math.max(1, Math.round(metres / spec.bay));
      const level = (h) => (h - ground) / floorHeight;
      const a0 = put(ax, ay, bottom, rgb, shade * 0.82, 0, level(bottom), 1), b0 = put(bx, by, bottom, rgb, shade * 0.82, bays, level(bottom), 1);
      const b1 = put(bx, by, eave + extra(j), rgb, shade, bays, level(eave + extra(j)), 1);
      const a1 = put(ax, ay, eave + extra(i), rgb, shade, 0, level(eave + extra(i)), 1);
      tri(a0, b0, b1);
      tri(a0, b1, a1);
    }

    const kind = roofHeight > 0.3 ? roof.kind : "flat";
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
          row.push(put(lon, lat, eave + lift, roofRgb, slopeShade(x, y, 1 - t) * (0.92 + 0.1 * t)));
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
      const top = put(frame.cx, frame.cy, eave + roofHeight, roofRgb, 1.06);
      const last = levels.at(-1);
      for (let i = 0; i < n; i++) tri(last[i], last[(i + 1) % n], top);
    } else if (kind === "pyramid") {
      // One flat-shaded triangle per wall up to the apex.
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const [x0, y0] = frame.local[i], [x1, y1] = frame.local[j];
        const shade = slopeShade((x0 + x1) / 2, (y0 + y1) / 2, 0.8);
        tri(put(ring[i * 2], ring[i * 2 + 1], eave, roofRgb, shade), put(ring[j * 2], ring[j * 2 + 1], eave, roofRgb, shade),
          put(frame.cx, frame.cy, eave + roofHeight, roofRgb, shade));
      }
    } else if (kind === "gabled" || kind === "hipped") {
      // Fitted to the footprint's bounding rectangle along its longest edge (most pitched roofs sit on
      // rectangles); roof:orientation=across turns the ridge the other way.
      let [ux, uy] = frame.axis;
      if (String(roof.orientation ?? "").toLowerCase() === "across") [ux, uy] = [-uy, ux];
      const wx = -uy, wy = ux;
      let minU = Infinity, maxU = -Infinity, minW = Infinity, maxW = -Infinity;
      for (const [x, y] of frame.local) {
        const a = x * ux + y * uy, b = x * wx + y * wy;
        minU = Math.min(minU, a); maxU = Math.max(maxU, a); minW = Math.min(minW, b); maxW = Math.max(maxW, b);
      }
      const mu = (minU + maxU) / 2, mw = (minW + maxW) / 2, L = (maxU - minU) / 2, W = (maxW - minW) / 2;
      const at = (a, b) => frame.toLonLat((mu + a) * ux + (mw + b) * wx, (mu + a) * uy + (mw + b) * wy);
      const inset = kind === "hipped" ? Math.min(W, L) : 0;
      const corner = (a, b, h, shade) => { const [lon, lat] = at(a, b); return put(lon, lat, h, roofRgb, shade); };
      const ridge = eave + roofHeight;
      for (const side of [-1, 1]) {
        const shade = slopeShade(side * wx, side * wy, 0.9);
        const e0 = corner(-L, side * W, eave, shade), e1 = corner(L, side * W, eave, shade);
        const r1 = corner(L - inset, 0, ridge, shade), r0 = corner(-L + inset, 0, ridge, shade);
        tri(e0, e1, r1);
        tri(e0, r1, r0);
      }
      for (const end of [-1, 1]) {
        // Gabled: a wall-coloured triangle closes each end. Hipped: a sloped roof triangle.
        const shade = kind === "gabled" ? 0.85 : slopeShade(end * ux, end * uy, 0.9);
        const colourOfEnd = kind === "gabled" ? rgb : roofRgb;
        const p0 = at(end * L, -W), p1 = at(end * L, W), r = at(end * (L - inset), 0);
        tri(put(p0[0], p0[1], eave, colourOfEnd, shade), put(p1[0], p1[1], eave, colourOfEnd, shade), put(r[0], r[1], ridge, colourOfEnd, shade));
      }
    } else {
      // Flat roofs, and skillion roofs as one sloped face over the footprint.
      flatRoof(ring, n, cosLat, (i) => eave + extra(i), roofColour ? roofRgb : rgb, kind === "skillion" ? 1.0 : 1.04);
    }
    footprints.push({ ring, west: part.west, south: part.south, east: part.east, north: part.north,
      name: part.name, height: part.height, measured: part.measured, roof: kind !== "flat" ? (roof.shape ?? kind) : null,
      facade: FACADES[styleId].name });
  }
  const used = positions.subarray(0, v * 3);
  const geometry = new Cesium.Geometry({
    attributes: {
      position: new Cesium.GeometryAttribute({ componentDatatype: Cesium.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: used }),
      buildingColor: new Cesium.GeometryAttribute({ componentDatatype: Cesium.ComponentDatatype.UNSIGNED_BYTE, componentsPerAttribute: 4,
        normalize: true, values: colours.subarray(0, v * 4) }),
      facade: new Cesium.GeometryAttribute({ componentDatatype: Cesium.ComponentDatatype.FLOAT, componentsPerAttribute: 4,
        values: facades.subarray(0, v * 4) }),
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
  const KEEP = earth.budget?.buildingTiles ?? KEEP_DEFAULT;
  let template = null;
  // Off by default: over sharp satellite imagery the photo itself reads as 3D (buildings lean in it,
  // as in God's Eye View's keyless mode). The switch turns on these generated buildings.
  let enabled = false;
  let busy = 0;
  let centreTile = [0, 0];
  // Following an aircraft above ~2 km: the ground streams past too fast for buildings to matter.
  const riding = () => (earth.air?.following && earth.cameraHeight() > 2000) || false;
  const queue = [];
  let overtureDown = 0; // time until which Overture is skipped after it failed

  async function templateUrl() {
    if (template) return template;
    const tilejson = await getJSON(tilesUrl);
    template = tilejson.tiles[0];
    return template;
  }

  // Overture first; OpenStreetMap when our server cannot reach it. Returns { source, extent, features }.
  async function readTile(x, y) {
    if (Date.now() > overtureDown) {
      try {
        // The server may be reading a cold Overture partition; past 30 s fall back to OSM for this tile.
        const response = await fetch(`${api}/buildings/overture/14/${x}/${y}`, { signal: AbortSignal.timeout(30000) });
        if (response.status === 204) return { source: "overture", extent: 4096, features: [] };
        if (response.ok) return { source: "overture", ...readLayer(new Uint8Array(await response.arrayBuffer()), "building") };
        if (response.status >= 500) overtureDown = Date.now() + 60000;
      } catch (error) {
        console.warn("Overture buildings unavailable; using OpenStreetMap", error);
        overtureDown = Date.now() + 60000;
      }
    }
    const url = (await templateUrl()).replace("{z}", Z).replace("{x}", x).replace("{y}", y);
    const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return { source: "osm", ...readLayer(new Uint8Array(await response.arrayBuffer()), "building") };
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
      appearance: buildingAppearance(),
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
      const landmarksAsk = near ? readLandmarks(x, y) : Promise.resolve(null);
      const { source, extent, features } = await readTile(x, y);
      if (entry.cancelled) return;
      entry.source = source;
      const [, tileLat] = toLonLat(x, y, 0.5, 0.5, 1);
      const unit = unitMetres(tileLat, extent);
      // Very small footprints add thousands of triangles but little to the picture: drop sheds and
      // kiosks on tiles away from the view centre, and more of them when the camera is higher.
      const outer = Math.max(Math.abs(x - centreTile[0]), Math.abs(y - centreTile[1])) > 0;
      const minArea = (earth.cameraHeight() > 1500 ? 40 : 12) * (outer ? 2 : 1);
      const parts = [];
      for (const feature of features) {
        const p = feature.properties;
        if (p.hide_3d === true || p.hide_3d === "true" || p.is_underground === true || p.is_underground === "true") continue;
        let height, base;
        if (source === "osm") {
          height = Math.max(3, Number(p.render_height) || 0);
          base = Math.min(height - 1, Math.max(0, Number(p.render_min_height) || 0));
        }
        for (const rings of polygons(feature.rings)) {
          const outer = rings[0];
          if (outer.length < 6) continue;
          const squareMetres = ringArea(outer) * unit * unit;
          if (squareMetres < minArea) continue;
          let partHeight = height, partBase = base;
          if (source === "overture") {
            partHeight = Math.max(2.5, Number(p.height) || guessHeight(p, squareMetres, hash(parts.length + x * 7 + y)));
            partBase = Math.min(partHeight - 1, Math.max(0, Number(p.min_height) || 0));
          }
          let cx = 0, cy = 0;
          for (let i = 0; i < outer.length; i += 2) { cx += outer[i]; cy += outer[i + 1]; }
          cx /= outer.length / 2; cy /= outer.length / 2;
          // Outer ring only (courtyards are filled: far fewer triangles), in lon/lat, without the
          // repeated closing point.
          const lonlat = [];
          let west = 180, south = 90, east = -180, north = -90;
          const count = outer[0] === outer.at(-2) && outer[1] === outer.at(-1) ? outer.length - 2 : outer.length;
          for (let i = 0; i < count; i += 2) {
            const [lon, lat] = toLonLat(x, y, outer[i], outer[i + 1], extent);
            lonlat.push(lon, lat);
            west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, lat); north = Math.max(north, lat);
          }
          if (lonlat.length < 6) continue;
          parts.push({
            height: partHeight, base: partBase, uv: [cx / extent, cy / extent], ring: lonlat, west, south, east, north,
            tint: hash(feature.id ?? parts.length),
            style: facadeStyle(p.class || p.subtype || p.building || p.type, partHeight, squareMetres),
            colour: p.colour || p.facade_color || p.roof_color,
            name: p["@name"] || p.names,
            measured: source === "osm" ? Boolean(p.render_height) : Boolean(p.height || p.num_floors),
          });
        }
      }
      // Landmark roofs that arrive within 5 s go into the first build; later ones rebuild the tile once.
      const early = await Promise.race([landmarksAsk, new Promise((resolve) => setTimeout(() => resolve(undefined), 5000))]);
      if (entry.cancelled) return;
      const marks = early ? landmarkParts(x, y, early.parts) : [];
      const all = [...withoutCovered(parts, marks), ...marks];
      if (!all.length && early !== undefined) { entry.status = "empty"; return; }
      // Ground height under each building, from the terrain in use.
      const groundAt = await groundGrid(viewer, x, y);
      if (entry.cancelled) return;
      const sourceName = source === "overture" ? "Overture Maps (OSM, Microsoft, Google)" : "OpenStreetMap";
      const named = (count) => (count ? `${sourceName}; roofs from OpenStreetMap` : sourceName);
      if (all.length) {
        const mesh = await meshOf(all, groundAt, () => entry.cancelled);
        if (!mesh || entry.cancelled) return;
        show(entry, mesh, named(marks.length));
        entry.landmarks = marks.length;
      } else entry.status = "empty";
      if (early === undefined) {
        landmarksAsk.then(async (late) => {
          const lateMarks = landmarkParts(x, y, late?.parts);
          if (!lateMarks.length || entry.cancelled || !tiles.has(key)) return;
          const mesh = await meshOf([...withoutCovered(parts, lateMarks), ...lateMarks], groundAt, () => entry.cancelled);
          if (!mesh || entry.cancelled || !tiles.has(key)) return;
          show(entry, mesh, named(lateMarks.length));
          entry.landmarks = lateMarks.length;
        });
      }
    } catch (error) {
      console.warn("Buildings tile failed", key, error);
      entry.status = "error";
      entry.retryAt = Date.now() + 20000;
    }
  }

  function pump() {
    while (busy < 2 && queue.length) {
      const { key, x, y } = queue.shift();
      const entry = tiles.get(key);
      if (!entry || entry.cancelled || entry.started) continue;
      entry.started = true;
      busy++;
      // Last resort: whatever stalls, a slot frees after 60 s and the tile is retried later.
      let freed = false;
      const free = () => { if (freed) return; freed = true; busy--; pump(); };
      const timer = setTimeout(() => {
        if (entry.status === "loading") { entry.cancelled = true; tiles.delete(key); }
        free();
      }, 60000);
      build(key, x, y).finally(() => { clearTimeout(timer); free(); });
    }
  }

  function drop(key) {
    const entry = tiles.get(key);
    if (!entry) return;
    entry.cancelled = true;
    if (entry.primitive) scene.primitives.remove(entry.primitive);
    tiles.delete(key);
  }

  function plan() {
    if (!enabled) return;
    const height = earth.cameraHeight();
    if (height > MAX_HEIGHT || riding()) return;
    const { lon, lat } = earth.center();
    const [cx, cy] = tileOf(lon, lat);
    centreTile = [cx, cy];
    const pitch = Cesium.Math.toDegrees(viewer.camera.pitch);
    // 3×3 tiles around the centre; 5×5 only when looking down from low enough to see them all.
    const reach = height < 1500 || pitch > -30 || earth.lightDetail ? 1 : 2;
    const wanted = [];
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) wanted.push([cx + dx, cy + dy, dx * dx + dy * dy]);
    wanted.sort((a, b) => a[2] - b[2]);
    const now = Date.now();
    queue.length = 0;
    for (const [x, y] of wanted) {
      const key = `${x}/${y}`;
      const entry = tiles.get(key);
      // A tile queued earlier but not started yet goes back in the (rebuilt) queue, nearest first.
      if (entry && entry.status === "loading" && !entry.started) { entry.used = now; queue.push({ key, x, y }); continue; }
      if (entry && !(entry.status === "error" && now > entry.retryAt)) { entry.used = now; continue; }
      if (entry) drop(key);
      tiles.set(key, { status: "loading", used: now });
      queue.push({ key, x, y });
    }
    pump();
    if (tiles.size > KEEP) {
      const old = [...tiles.entries()].sort((a, b) => a[1].used - b[1].used).slice(0, tiles.size - KEEP);
      for (const [key] of old) drop(key);
    }
  }

  viewer.camera.moveEnd.addEventListener(plan);
  // Buildings fade out of the picture above ~8 km, where loaded tiles would show as square patches.
  let high = false;
  let wasRiding = false;
  const visible = () => enabled && !earth.photoreal?.show && !earth.cityMeshInView() && !high && !riding();
  function sync() { for (const entry of tiles.values()) if (entry.primitive) entry.primitive.show = visible(); }
  viewer.camera.moveEnd.addEventListener(sync);
  viewer.camera.changed.addEventListener(() => {
    const height = earth.cameraHeight();
    if (high !== height > 6000) { high = height > 6000; sync(); }
    const ride = riding();
    if (ride !== wasRiding) { wasRiding = ride; sync(); }
    if (height < MAX_HEIGHT) plan();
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
    /** The building under a clicked point (Cartesian3) in a picked tile, as feature properties. */
    describe(tile, position) {
      if (!tile?.footprints || !position) return { title: "Building", Source: tile?.sourceName ?? "" };
      const spot = Cesium.Cartographic.fromCartesian(position);
      const lon = Cesium.Math.toDegrees(spot.longitude), lat = Cesium.Math.toDegrees(spot.latitude);
      const pad = 0.00004; // ~4 m: a click on a wall lands just outside its footprint
      let best = null, bestArea = Infinity;
      for (const f of tile.footprints) {
        if (lon < f.west - pad || lon > f.east + pad || lat < f.south - pad || lat > f.north + pad) continue;
        const area = (f.east - f.west) * (f.north - f.south);
        if ((inside(f.ring, lon, lat) || !best) && area < bestArea) { best = f; bestArea = area; }
      }
      if (!best) return { title: "Building", Source: tile.sourceName };
      return { title: typeof best.name === "string" && best.name ? best.name : "Building",
        "Height (m)": `${Math.round(best.height)}${best.measured ? "" : " (estimated)"}`,
        ...(best.roof ? { Roof: String(best.roof).replace(/_/g, " ") } : {}),
        ...(best.facade && best.facade !== "landmark" ? { Facade: `${best.facade} (generated)` } : {}), Source: tile.sourceName };
    },
    plan,
    tiles,
  };
}
