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
// high. A click finds its building by footprint.
//
// Procedural facades: no free source has photographs of every wall, so the walls are generated, the way
// game engines and OSM renderers (Streets GL, OSM2World) do it. Each footprint gets a facade style from
// its type, height and size (house, apartment block, glass tower, industrial shed); every wall gets a
// whole number of window bays and floors, so windows never cut at a corner; the fragment shader draws
// floor lines, window glass with a sky reflection, shopfronts on the ground floor and, after sunset,
// randomly lit windows. Far away the pattern fades to its average colour, so it never shimmers.
// With a Cesium ion token, Cesium OSM Buildings (scene.js) or Google photoreal tiles replace this.

// What loads is every tile the camera sees, out to where a house is a pixel or two. They download side by
// side, building-worker.js makes the meshes away from this thread, and the tiles of a view appear together.

import { Cesium, sampleGround } from "./scene.js";
import { getJSON } from "./net.js";
import { streetBytes } from "./street-tiles.js";
import { createDesignedLandmarks } from "./designed-landmarks.js";
import { createLandmarkLighting } from "./landmark-lighting.js";
import { createLandmarkMeshes } from "./landmark-meshes.js";
import { DETAIL_GRID, GRID, Z, gridSampler, insideFootprint, tileOf, toLonLat, unpackFootprints, uvOf } from "./building-mesh.js";

export { buildingParts, facadeStyle, heightSampler, insideFootprint, landmarkParts, meshOf, roofKind, withoutCovered } from "./building-mesh.js";

const LOWEST_LAND = -440; // m
const MAX_HEIGHT = 6000; // camera height (m) above which ordinary buildings are hidden
const CLOSE_DETAIL_HEIGHT = 3500;
const LANDMARK_VIEW_HEIGHT = MAX_HEIGHT + 900;
const LANDMARK_BATCH_WAIT = 250;
const KEEP_DEFAULT = 16; // tiles kept in memory (the device budget may lower it)
// How far buildings are drawn (m from the camera) and the most tiles one view may ask for.
const REACH = { low: 3500, medium: 6500, high: 10000 };
const MOST = { low: 9, medium: 16, high: 30 };
const SPARE = { low: 0, medium: 4, high: 10 }; // tiles just outside the view, made ready for the next pan
const PAN_GRACE_MS = 1800; // finish recently visible tiles while the camera turns back
const HOLD_MS = 1800; // the longest a ready tile waits for the rest of its view
const DRAWN_GROUND_GRID = 96;
const VERTICES_A_FRAME = 380000; // sent to the graphics card per frame, so a dense city does not stall one

const VERTEX_SHADER = `
in vec3 position; // metres from the tile's centre, along the Earth-fixed axes
in vec4 buildingColor;
in vec4 facade;
out vec4 v_color;
out vec4 v_facade;
out float v_night;
void main() {
  v_color = buildingColor;
  v_facade = facade;
  // Night where the sun is below this point's horizon: windows light up.
  vec3 world = (czm_model * vec4(position, 1.0)).xyz;
  v_night = 1.0 - smoothstep(-0.1, 0.03, dot(normalize(world), normalize(czm_sunPositionWC)));
  gl_Position = czm_modelViewProjection * vec4(position, 1.0);
}`;
const FRAGMENT_SHADER = `
uniform vec4 u_pickColor; // used only by the picking pass Cesium derives from this shader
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
  // The façade starts at floor level. The section that meets the
  // downhill terrain is a solid foundation with no windows.
  if (v_facade.y < 0.0) {
    out_FragColor = vec4(base * shade * dark * 0.64, 1.0);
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
  float occupancy = 0.16 + 0.24 * hash12(vec2(seed, 17.0));
  float lit = step(1.0 - (shop ? 0.34 : occupancy), r) * v_night;
  glass = mix(glass, vec3(1.0, 0.8, 0.52) * (0.65 + 0.45 * hash12(id.yx + seed)), lit);
  vec3 face = wall * shade * dark;
  face *= 1.0 - 0.1 * step(f.y, 0.05) * detail; // floor line
  float frame = 1.0 - smoothstep(0.025 - aa.y, 0.025 + aa.y, edge.y);
  vec3 near = mix(face, mix(glass, face * 0.57, frame), win);
  float windowCoverage = winW * winH * step(0.01, w.x);
  vec3 far = mix(face, sky * shade * dark, windowCoverage * 0.65)
    + vec3(1.0, 0.8, 0.52) * occupancy * 1.45 * v_night * windowCoverage;
  vec3 colour = mix(far, near, detail);
  colour *= mix(0.72, 1.0, clamp(cell.y * 1.4 + 0.3, 0.0, 1.0)); // darker at the foot of the wall
  out_FragColor = vec4(colour, 1.0);
}`;
const appearances = new Map();
function buildingAppearance(basemap) {
  if (!appearances.has(basemap)) {
    const night = basemap === "dark" ? "1.0" : basemap === "osm" ? "0.0" : null;
    const sun = "1.0 - smoothstep(-0.1, 0.03, dot(normalize(world), normalize(czm_sunPositionWC)))";
    appearances.set(basemap, {
      vertexShaderSource: night === null ? VERTEX_SHADER : VERTEX_SHADER.replace(sun, night),
      fragmentShaderSource: FRAGMENT_SHADER,
    });
  }
  return appearances.get(basemap);
}

const LOCATIONS = { position: 0, buildingColor: 1, facade: 2 };

// One tile's mesh as one draw call. The worker's arrays go to the graphics card as they are: Cesium's own
// Primitive would go over every vertex again on this thread, which stalled the page for each dense tile.
class BuildingMesh {
  constructor(mesh, id, appearance) {
    Object.assign(this, { mesh, id, appearance, show: true });
    this.modelMatrix = Cesium.Matrix4.fromTranslation(Cesium.Cartesian3.fromArray(mesh.center));
    this.boundingSphere = new Cesium.BoundingSphere(Cesium.Cartesian3.fromArray(mesh.center), mesh.radius);
  }
  get ready() { return Boolean(this._command); }
  update(frameState) {
    const { context, passes } = frameState;
    if (!this._command) this._upload(context); // also while hidden, so that showing a whole view is instant
    if (!this.show || !(passes.render || passes.pick)) return;
    if (this._drawnAs !== this.appearance) this._shade(context);
    frameState.commandList.push(this._command);
  }
  _upload(context) {
    const { positions, colours, facades, indices } = this.mesh;
    const usage = Cesium.BufferUsage.STATIC_DRAW, { ComponentDatatype: type } = Cesium;
    const attribute = (index, typedArray, componentsPerAttribute, componentDatatype, normalize = false) => ({ index,
      vertexBuffer: Cesium.Buffer.createVertexBuffer({ context, typedArray, usage }), componentsPerAttribute, componentDatatype, normalize });
    this._pickId = context.createPickId({ primitive: this, id: this.id });
    this._command = new Cesium.DrawCommand({
      vertexArray: new Cesium.VertexArray({
        context,
        attributes: [attribute(0, positions, 3, type.FLOAT), attribute(1, colours, 4, type.UNSIGNED_BYTE, true), attribute(2, facades, 4, type.FLOAT)],
        indexBuffer: Cesium.Buffer.createIndexBuffer({ context, typedArray: indices, usage,
          indexDatatype: indices.BYTES_PER_ELEMENT === 4 ? Cesium.IndexDatatype.UNSIGNED_INT : Cesium.IndexDatatype.UNSIGNED_SHORT }),
      }),
      renderState: Cesium.RenderState.fromCache({ depthTest: { enabled: true } }),
      uniformMap: { u_pickColor: () => this._pickId.color },
      pickId: "u_pickColor",
      primitiveType: Cesium.PrimitiveType.TRIANGLES, pass: Cesium.Pass.OPAQUE,
      modelMatrix: this.modelMatrix, boundingVolume: this.boundingSphere, owner: this,
    });
    this.mesh = null; // the graphics card has it now
  }
  _shade(context) {
    const old = this._command.shaderProgram;
    this._command.shaderProgram = Cesium.ShaderProgram.fromCache({ context, ...this.appearance, attributeLocations: LOCATIONS });
    old?.destroy();
    this._drawnAs = this.appearance;
  }
  isDestroyed() { return false; }
  destroy() {
    this._command?.vertexArray.destroy();
    this._command?.shaderProgram?.destroy();
    this._pickId?.destroy();
    return Cesium.destroyObject(this);
  }
}

// Share one terrain grid across the buildings in a tile. A denser grid near the camera
// resolves smaller terrain bumps without requesting terrain for each footprint.
const gridPlaces = (x, y, size = GRID) => {
  const places = [];
  for (let j = 0; j <= size; j++) for (let i = 0; i <= size; i++) places.push(toLonLat(x, y, i / size, j / size, 1));
  return places;
};
const validHeight = (height) => Number.isFinite(height) && height > -500 && height < 9000;

async function groundGrid(viewer, x, y, street, detail) {
  const terrain = viewer.terrainProvider;
  const within = (work, ms) => {
    let timer;
    return Promise.race([work, new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); })])
      .catch(() => null).finally(() => clearTimeout(timer));
  };
  let heights = null;
  // Read straight from the elevation tiles where they are ours. Asking the globe tests a ray for every point,
  // on this thread, which adds up over a view of thirty tiles.
  if (terrain.heightsAt) {
    const places = gridPlaces(x, y, detail ? GRID : DETAIL_GRID);
    heights = await within(terrain.heightsAt(places, detail ? 12 : 14), 4000);
  }
  if (!heights) {
    const points = gridPlaces(x, y).map(([lon, lat]) => Cesium.Cartographic.fromDegrees(lon, lat));
    const sampled = await within(street ? Cesium.sampleTerrain(terrain, 12, points) : sampleGround(viewer, points), street ? 1800 : 6000);
    heights = points.map((point) => (sampled && validHeight(point.height) ? point.height : viewer.scene.globe.getHeight(point)));
  }
  return Float64Array.from(heights, (height) => (validHeight(height) ? height : 0));
}

// Use the heightmap meshes Cesium has actually drawn. Interpolating a regular heightmap
// avoids the ray-versus-triangles work of calling Globe.getHeight for every sample.
function drawnGround(globe, entry) {
  const area = entry.area;
  const drawn = (globe._surface?._tilesToRender ?? []).filter(tile => {
    const { west, south, east, north } = tile.rectangle;
    return Cesium.Math.toDegrees(east) >= area.west && Cesium.Math.toDegrees(west) <= area.east &&
      Cesium.Math.toDegrees(north) >= area.south && Cesium.Math.toDegrees(south) <= area.north;
  });
  // Use loaded parent terrain around the edge of the view so an offscreen grid
  // point beside a drawn tile still has a terrain height.
  const ready = tile => tile.data?.renderedMesh && tile.data.terrainData instanceof Cesium.HeightmapTerrainData;
  const sources = drawn.filter(tile => tile.level >= Z - 2 && tile.data?.vertexArray && ready(tile));
  if (!sources.length) return null;
  const parents = new Set();
  for (const tile of sources) {
    for (let parent = tile.parent; parent && parent.level >= Z - 2; parent = parent.parent) {
      if (ready(parent)) parents.add(parent);
    }
  }
  sources.sort((a, b) => b.level - a.level);
  sources.push(...[...parents].sort((a, b) => b.level - a.level));
  const meshes = sources.map(tile => tile.data.renderedMesh);
  if (entry.groundMeshes?.count === meshes.length && meshes.every(mesh => entry.groundMeshes.seen.has(mesh))) return null;
  entry.groundMeshes = { count: meshes.length, seen: new WeakSet(meshes) };

  const size = entry.detail ? GRID : DRAWN_GROUND_GRID;
  const before = gridSampler(entry.ground);
  const original = gridSampler(entry.originalGround);
  const heights = new Float64Array((size + 1) ** 2);
  const west = Cesium.Math.toRadians(area.west), east = Cesium.Math.toRadians(area.east);
  let change = 0;
  for (let j = 0; j <= size; j++) {
    const v = j / size;
    const [, lat] = toLonLat(entry.x, entry.y, 0, v, 1);
    const latitude = Cesium.Math.toRadians(lat);
    const row = sources.filter(({ rectangle }) => latitude >= rectangle.south && latitude <= rectangle.north);
    for (let i = 0; i <= size; i++) {
      const u = i / size, longitude = west + (east - west) * u;
      const source = row.find(({ rectangle }) => longitude >= rectangle.west && longitude <= rectangle.east);
      const height = source?.data.terrainData.interpolateHeight(source.rectangle, longitude, latitude);
      const next = validHeight(height) ? height : original(u, v);
      change = Math.max(change, Math.abs(next - before(u, v)));
      heights[j * (size + 1) + i] = next;
    }
  }
  return change > 0.5 ? heights : null;
}

// --- Workers -----------------------------------------------------------------------------------------

let pool = null;
const jobs = new Map();
let nextJob = 0;

function workers() {
  if (pool) return pool;
  const size = Math.min(3, Math.max(1, Math.floor((navigator.hardwareConcurrency || 4) / 3)));
  pool = Array.from({ length: size }, start);
  return pool;
}

function start() {
  const worker = { port: new Worker(new URL("./building-worker.js", import.meta.url), { type: "module" }), busy: 0 };
  worker.port.onmessage = ({ data }) => {
    const job = jobs.get(data.id);
    jobs.delete(data.id);
    worker.busy--;
    if (data.error) job?.reject(new Error(data.error));
    else job?.resolve(data);
  };
  // A worker that stops takes its tiles with it: fail them, so they are asked for again, and start another.
  worker.port.onerror = (event) => {
    event.preventDefault?.();
    worker.port.terminate();
    worker.gone = true;
    for (const [id, job] of jobs) if (job.worker === worker) { jobs.delete(id); job.reject(new Error("The building worker stopped.")); }
    pool = pool.map((other) => (other === worker ? start() : other));
  };
  return worker;
}

function ask(worker, message, transfer = []) {
  if (worker.gone) return Promise.reject(new Error("The building worker stopped."));
  worker.busy++;
  return new Promise((resolve, reject) => {
    const id = ++nextJob;
    jobs.set(id, { resolve, reject, worker });
    worker.port.postMessage({ id, ...message }, transfer);
  });
}

/** One tile of buildings. Its footprints are unpacked on first use: only a click needs them. */
class Tile {
  constructor(fields) { Object.assign(this, { status: "loading", held: false, packed: null, controller: new AbortController() }, fields); }
  get footprints() {
    if (this.packed && !this.unpacked) this.unpacked = unpackFootprints(this.packed);
    return this.unpacked ?? null;
  }
  set packedFootprints(value) { this.packed = value; this.unpacked = null; }
}

/**
 * The z14 tiles along lines over the ground, nearest first: [{x, y, distance}]. Each line is a column of the
 * picture, as [from, to] in metres east and north of the eye.
 */
export function tilesAlong(eye, lines, most) {
  const cos = Math.max(0.05, Math.cos(eye.lat * Math.PI / 180));
  const step = Math.min(500, 1200 * cos * 0.4);
  const found = new Map();
  for (const [from, to] of lines) {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const steps = Math.max(1, Math.ceil(length / step));
    for (let i = 0; i <= steps; i++) {
      const east = from[0] + (to[0] - from[0]) * i / steps, north = from[1] + (to[1] - from[1]) * i / steps;
      const lon = ((eye.lon + east / (111320 * cos) + 540) % 360 + 360) % 360 - 180;
      const [x, y] = tileOf(lon, eye.lat + north / 110540);
      const distance = Math.hypot(east, north), key = `${x}/${y}`;
      if (distance < (found.get(key)?.distance ?? Infinity)) found.set(key, { x, y, distance });
    }
  }
  return [...found.values()].sort((a, b) => a.distance - b.distance).slice(0, most);
}

export function createBuildings(earth, { tilesUrl, api = "/api/v1" }) {
  const { viewer, scene } = earth;
  const tiles = new Map(); // "x/y" → Tile
  const lighting = createLandmarkLighting(earth);
  const landmarkMeshes = createLandmarkMeshes(earth);
  const designed = createDesignedLandmarks(earth, api, lighting, {
    footprintsChanged: invalidateFootprints,
    canShow: key => !visible() || readyToShow(key),
  });

  function readyToShow(key) {
    const tile = tiles.get(key);
    return !wantedKeys.has(key) || (!tile?.held && tile?.status !== "loading");
  }

  function invalidateFootprints(keys) {
    for (const key of keys) {
      const entry = tiles.get(key);
      if (!entry?.worker || entry.cancelled) continue;
      entry.maskDirty = true;
      if (entry.repaintTimer) continue;
      entry.repaintTimer = setTimeout(() => {
        entry.repaintTimer = 0;
        if (!entry.cancelled && entry.status !== "loading") void repaint(entry);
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
  // Height above the ground. Just after a flight the terrain under the camera can still be one huge coarse
  // triangle, kilometres below the real surface, so ground deeper than the Dead Sea shore is not believed.
  const clearance = () => {
    const camera = viewer.camera.positionCartographic;
    const terrain = viewer.scene.globe.getHeight(camera);
    return camera.height - (Number.isFinite(terrain) ? Math.max(terrain, LOWEST_LAND) : 0);
  };
  const flying = () => Boolean(earth.air?.following);
  // The photoreal tiles and the national city meshes carry their own buildings.
  const allowed = () => enabled && !earth.photoreal?.show && !earth.cityMeshInView();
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

  // The raw tile, decoded in the worker. Overture publishes footprints and parts in the same archive tile.
  async function readTile(x, y, signal, street, skipOverture = false) {
    if (!street && !skipOverture && (localArchive || Date.now() > overtureDown)) {
      try {
        // The server may be reading a cold Overture partition; past 30 s fall back to OSM for this tile.
        const response = await fetch(`${api}/buildings/overture/14/${x}/${y}?render=1`,
          { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) });
        if (localArchive && response.status === 204) return { source: "overture", bytes: null };
        if (response.ok && response.status !== 204) return { source: "overture", bytes: await response.arrayBuffer() };
        if (localArchive) throw new Error(`Local building archive returned HTTP ${response.status}`);
        if (response.status >= 500) overtureDown = Date.now() + 60000;
      } catch (error) {
        if (localArchive || signal.aborted) throw error;
        console.warn("Overture buildings unavailable; using OpenStreetMap", error);
        overtureDown = Date.now() + 60000;
      }
    }
    const url = (await templateUrl()).replace("{z}", Z).replace("{x}", x).replace("{y}", y);
    // The download is shared with the painted streets, so it goes on; only this tile stops waiting for it.
    const dropped = new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    const bytes = await Promise.race([streetBytes(url), dropped]);
    return { source: "osm", bytes: bytes.slice().buffer };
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
        const grid = await response.arrayBuffer();
        return grid.byteLength === 256 * 256 * 2 ? grid : null;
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

  // --- Putting meshes on the globe ---

  const arrived = []; // [entry, mesh], waiting for a frame
  let frame = 0;

  function place(entry, mesh) {
    const old = entry.primitive;
    entry.packedFootprints = mesh?.footprints ?? null;
    entry.primitive = mesh && scene.primitives.add(new BuildingMesh(mesh, { kind: "building", tile: entry },
      buildingAppearance(entry.street ? earth.basemapId : "satellite")));
    // A tile new to the view waits, ready but unseen, until the others are ready too.
    if (!old && entry.status === "loading" && wantedKeys.has(entry.key)) entry.held = true;
    if (entry.primitive) entry.primitive.show = visible() && !entry.held;
    if (old) scene.primitives.remove(old);
    entry.status = mesh ? "ok" : "empty";
  }

  function nextFrame() {
    frame = 0;
    let vertices = 0;
    while (arrived.length && vertices < VERTICES_A_FRAME) {
      const [entry, mesh, done] = arrived.shift();
      if (!entry.cancelled) { place(entry, mesh); vertices += (mesh?.positions.length ?? 0) / 3; }
      done();
    }
    scene.requestRender();
    if (arrived.length) frame = requestAnimationFrame(nextFrame);
  }

  function show(entry, mesh) {
    return new Promise((done) => {
      arrived.push([entry, mesh, done]);
      // A hidden page gets no frames, and has nobody to keep smooth.
      frame ||= document.hidden ? setTimeout(nextFrame, 0) : requestAnimationFrame(nextFrame);
    });
  }

  let wantedKeys = new Set();
  let holdTimer = 0;
  let landmarkWaitUntil = 0;
  const waiting = () => [...wantedKeys].some((key) => tiles.get(key)?.status === "loading");

  function reveal() {
    clearTimeout(holdTimer);
    holdTimer = 0;
    if (!waiting() && designed.loadingIn(wantedKeys) &&
      [...wantedKeys].some(key => tiles.get(key)?.held)) {
      const now = performance.now();
      landmarkWaitUntil ||= now + LANDMARK_BATCH_WAIT;
      if (now < landmarkWaitUntil) {
        holdTimer = setTimeout(reveal, landmarkWaitUntil - now);
        return;
      }
    }
    landmarkWaitUntil = 0;
    let some = false;
    for (const entry of tiles.values()) if (entry.held) {
      entry.held = false;
      some = true;
      if (entry.primitive) entry.primitive.show = visible();
    }
    const localChanged = landmarkMeshes.sync(key => visible() && readyToShow(key));
    if (designed.syncVisibility() || localChanged || some) scene.requestRender();
    // Whatever was slower than that comes in one more group, not one at a time.
    if (waiting()) holdTimer = setTimeout(reveal, HOLD_MS);
    else spares();
  }

  // Around the part of the view close to the camera, get the next tiles ready before a pan asks for them.
  let around = [];
  function spares() {
    if (flying() || earth.lightDetail || !allowed() || queue.length) return;
    for (const { x, y, detail } of around) {
      if (tiles.size >= KEEP) break;
      const key = `${x}/${y}`;
      if (tiles.has(key)) continue;
      tiles.set(key, new Tile({ key, x, y, street, detail, used: Date.now() - 1000 }));
      queue.push({ key });
    }
    around = [];
    pump();
  }

  // The smallest footprint (m²) worth drawing, by distance: sheds add thousands of triangles and little else.
  const minAreaOf = (detail, street) => (street ? [2, 16, 60] : clearance() > 1500 ? [40, 80, 120] : [12, 24, 60])[detail];

  async function build(entry) {
    const { key, x, y, street, detail } = entry;
    const refresh = entry.status !== "loading"; // finer detail for a tile on screen, which stays until that is ready
    try {
      const near = Math.max(Math.abs(x - centreTile[0]), Math.abs(y - centreTile[1])) <= 1;
      const heightsAsk = street ? null : readHeights(x, y);
      const groundAsk = groundGrid(viewer, x, y, street, detail);
      let { source, bytes } = await readTile(x, y, entry.controller.signal, street);
      if (entry.cancelled) return;
      // Heights already on the server's disk arrive with the footprints; a cold read (several seconds) is
      // not waited for, and is ready the next time the tile loads.
      const heights = heightsAsk && await Promise.race([heightsAsk, new Promise((resolve) => setTimeout(() => resolve(null), 1500))]);
      const ground = await groundAsk;
      if (entry.cancelled) return;
      const [west, north] = toLonLat(x, y, 0, 0, 1), [east, south] = toLonLat(x, y, 1, 1, 1);
      entry.area = { west, east, south, north };
      entry.ground = ground;
      entry.originalGround = ground;
      entry.groundMeshes = null;
      const landmark = refresh ? entry.landmark
        : await landmarkMeshes.attach(key, gridSampler(ground), (lon, lat) => uvOf(x, y, lon, lat), visible() && readyToShow(key));
      if (entry.cancelled) return;
      entry.landmark = landmark;
      entry.worker = entry.worker?.gone ? null : entry.worker;
      entry.worker ??= workers().reduce((best, worker) => (worker.busy < best.busy ? worker : best));
      const job = () => ({ kind: "build", key, x, y, source, bytes, heights: heights?.slice(0) ?? null, ground, street,
        minArea: minAreaOf(detail, street), sites: designed.sitesIn(entry.key), landmark });
      entry.maskDirty = false;
      let made = await ask(entry.worker, job(), bytes ? [bytes] : []);
      if (made.empty && source === "overture" && !localArchive && !entry.cancelled) {
        ({ source, bytes } = await readTile(x, y, entry.controller.signal, street, true));
        if (entry.cancelled) return;
        made = await ask(entry.worker, job(), [bytes]);
      }
      if (entry.cancelled) return;
      entry.source = source;
      nameSource(entry, made);
      await show(entry, made.mesh);
      if (entry.maskDirty) void repaint(entry);
      if (scene.globe.tilesLoaded) scheduleGroundCheck();
      // Domes and spires come from a slow service: the tile is drawn again when they are in.
      if (!street && near && source === "osm" && !entry.cancelled) {
        void readLandmarks(x, y).then((found) => { if (found?.parts?.length && !entry.cancelled) return repaint(entry, { marks: found.parts }); })
          .catch((error) => console.warn("Landmark roofs could not be drawn", error));
      }
      return true;
    } catch (error) {
      if (entry.cancelled) return;
      console.warn("Buildings tile failed", key, error);
      if (refresh) return; // the coarser tile is still there
      entry.status = "error";
      entry.retryAt = Date.now() + 8000;
      setTimeout(() => { if (tiles.get(key) === entry) plan(); }, 8200);
    } finally {
      entry.refining = false;
    }
  }

  function nameSource(entry, { marks }) {
    const name = entry.source === "overture" ? "Overture Maps (OSM, Microsoft, Google)" : "OpenStreetMap";
    entry.sourceName = marks ? `${name}; roofs from OpenStreetMap` : name;
  }

  // The same tile again after a landmark model arrived or left, or finer terrain. One at a time per tile.
  async function repaint(entry, change = {}) {
    entry.change = { ...entry.change, ...change };
    if (entry.painting) return;
    entry.painting = true;
    try {
      while (entry.change && !entry.cancelled) {
        const next = entry.change;
        entry.change = null;
        entry.maskDirty = false;
        const made = await ask(entry.worker, { kind: "paint", key: entry.key, ...next, sites: designed.sitesIn(entry.key) });
        if (made.same || made.cancelled || entry.cancelled) continue;
        nameSource(entry, made);
        await show(entry, made.mesh);
      }
    } catch (error) {
      if (!entry.cancelled) console.warn("Building footprints could not be updated", error);
    } finally {
      entry.painting = false;
    }
  }

  function pump() {
    const most = street && earth.budget?.tier === "high" && !earth.lightDetail ? 6 : 3;
    while (busy < most && queue.length) {
      const { key, detail } = queue.shift();
      const entry = tiles.get(key);
      if (!entry || entry.cancelled || (detail == null ? entry.started : entry.refining)) continue;
      const priorDetail = entry.detail;
      if (detail != null) Object.assign(entry, { detail, refining: true });
      entry.started = true;
      busy++;
      // Last resort: whatever stalls, a slot frees after 60 s and the tile is retried later.
      let freed = false;
      const free = () => {
        if (freed) return;
        freed = true;
        busy--;
        if (!waiting()) reveal();
        pump();
      };
      const timer = setTimeout(() => {
        if (entry.status === "loading" && tiles.get(entry.key) === entry) drop(entry.key);
        free();
      }, 60000);
      build(entry).then((ready) => {
        if (detail != null && !ready) entry.detail = priorDetail;
      }).finally(() => { clearTimeout(timer); free(); });
    }
  }

  function drop(key) {
    const entry = tiles.get(key);
    if (!entry) return;
    entry.cancelled = true;
    clearTimeout(entry.repaintTimer);
    entry.controller?.abort();
    if (entry.worker && !entry.worker.gone) entry.worker.port.postMessage({ kind: "drop", key });
    landmarkMeshes.drop(key);
    if (entry.primitive) scene.primitives.remove(entry.primitive);
    tiles.delete(key);
  }

  // Where buildings matter most from an aircraft. The middle of the picture is often near the horizon, so
  // this is the point towards it that is close enough to make out single buildings.
  function groundAhead(height) {
    const eye = viewer.camera.positionCartographic;
    const lon = Cesium.Math.toDegrees(eye.longitude), lat = Cesium.Math.toDegrees(eye.latitude);
    const aim = earth.center();
    const cos = Math.max(0.05, Math.cos(eye.latitude));
    const dx = (((aim.lon - lon + 540) % 360) - 180) * 111320 * cos, dy = (aim.lat - lat) * 110540;
    const t = Math.min(1, Math.max(1200, height * 2) / Math.max(1, Math.hypot(dx, dy)));
    return { lon: lon + dx * t / (111320 * cos), lat: lat + dy * t / 110540 };
  }

  // Every tile on screen: a line over the ground for each column of the picture, from its foot to the horizon
  // or the limit. Level ground at the height below the camera is close enough for tiles 1 to 2 km wide.
  function tilesInView(height) {
    const { camera } = viewer, tier = earth.budget?.tier ?? "medium";
    // While frames are slow, one step less: fewer far tiles, but no empty band behind the near ones.
    const size = earth.lightDetail && tier === "high" ? "medium" : earth.lightDetail ? "low" : tier;
    const eye = camera.positionCartographic, lat = Cesium.Math.toDegrees(eye.latitude), lon = Cesium.Math.toDegrees(eye.longitude);
    const ground = eye.height - height, { x: a, z: b } = Cesium.Ellipsoid.WGS84.radii;
    const level = new Cesium.Ellipsoid(a + ground, a + ground, b + ground);
    const limit = Math.max(REACH[size], height * 2.2);
    const { clientWidth: width, clientHeight: tall } = scene.canvas;
    const cos = Math.max(0.05, Math.cos(eye.latitude));
    const local = (point) => {
      const place = level.cartesianToCartographic(point);
      return [((Cesium.Math.toDegrees(place.longitude) - lon + 540) % 360 - 180) * 111320 * cos, (Cesium.Math.toDegrees(place.latitude) - lat) * 110540];
    };
    const lines = [];
    for (let column = 0; column <= 14; column++) {
      const u = -0.06 + column * 1.12 / 14;
      let first = null, last = null;
      for (const v of [1.05, 0.85, 0.7, 0.55, 0.42, 0.3, 0.2, 0.1, 0]) {
        const ray = camera.getPickRay(new Cesium.Cartesian2(width * u, tall * v));
        const hit = ray && Cesium.IntersectionTests.rayEllipsoid(ray, level);
        if (!hit) break;
        last = local(Cesium.Ray.getPoint(ray, hit.start > 0 ? hit.start : hit.stop));
        first ??= last;
        if (Math.hypot(...last) > limit) break;
      }
      if (!first || Math.hypot(...first) > limit) continue;
      const far = Math.hypot(...last);
      // Above the last row that met the ground the column runs on towards the horizon.
      const reach = far > limit ? limit / far : 1;
      lines.push([first, last.map((value) => value * reach)]);
    }
    return tilesAlong({ lon, lat }, lines, MOST[size]);
  }

  let settledPlan = 0;
  let plannedHeight = 0;
  function plan({ moving = false } = {}) {
    if (!allowed()) { designed.clear(); return; }
    const height = clearance();
    plannedHeight = height;
    const air = flying();
    if (air) {
      const eye = viewer.camera.positionCartographic;
      designed.flyover(Cesium.Math.toDegrees(eye.longitude), Cesium.Math.toDegrees(eye.latitude), height);
    }
    const { lon, lat } = air ? groundAhead(height) : earth.center();
    if (!air) {
      if (height > LANDMARK_VIEW_HEIGHT) designed.clear();
      else if (!moving) designed.plan({ lon, lat, height });
    }
    if (height > MAX_HEIGHT) return;
    const [cx, cy] = tileOf(lon, lat);
    centreTile = [cx, cy];
    const wanted = tilesInView(height);
    if (!wanted.length) wanted.push({ x: cx, y: cy, distance: 0 });
    const now = Date.now();
    queue.length = 0;
    wantedKeys = new Set(wanted.map(({ x, y }) => `${x}/${y}`));
    for (const [key, entry] of tiles) {
      if (wantedKeys.has(key)) continue;
      if (entry.status === "loading" && (!entry.started || now - entry.used > PAN_GRACE_MS)) drop(key);
    }
    const finer = [];
    for (const { x, y, distance } of wanted) {
      const key = `${x}/${y}`;
      const detail = height <= CLOSE_DETAIL_HEIGHT && distance < 2600 ? 0 : distance < 5200 ? 1 : 2;
      const entry = tiles.get(key);
      if (entry) entry.used = now;
      // A tile queued earlier but not started yet goes back in the (rebuilt) queue, nearest first.
      if (entry?.status === "loading") { if (!entry.started) { entry.detail = detail; queue.push({ key }); } continue; }
      if (entry && !(entry.status === "error" && now > entry.retryAt)) {
        if (detail < entry.detail && entry.status === "ok" && !entry.refining && !moving) finer.push([entry, detail]);
        continue;
      }
      if (entry) drop(key);
      tiles.set(key, new Tile({ key, x, y, street, detail, used: now }));
      queue.push({ key });
    }
    // Small buildings come in as a far tile gets close; the tile on screen stays until they are ready.
    for (const [entry, detail] of finer) queue.push({ key: entry.key, detail });
    const world = 2 ** Z, spare = new Map();
    if (!moving && !air && height <= CLOSE_DETAIL_HEIGHT) for (const { x, y, distance } of wanted) if (distance < 2600) {
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        const sx = (x + dx + world) % world, sy = y + dy, key = `${sx}/${sy}`;
        if (sy >= 0 && sy < world && !wantedKeys.has(key) && !spare.has(key)) spare.set(key, { x: sx, y: sy, detail: 0 });
      }
    }
    around = [...spare.values()].slice(0, SPARE[earth.budget?.tier ?? "medium"]);
    if (tiles.size > KEEP) {
      const old = [...tiles.entries()].filter(([key]) => !wantedKeys.has(key))
        .sort((a, b) => a[1].used - b[1].used).slice(0, tiles.size - KEEP);
      for (const [key] of old) drop(key);
    }
    pump();
    if (!waiting()) reveal();
    else holdTimer ||= setTimeout(reveal, HOLD_MS);
  }

  // The terrain on screen can differ from what a tile was built on (national lidar, another provider): once
  // it has settled, put near tiles that stand visibly off it on the drawn ground. One tile at a time.
  let groundTimer = 0;
  function scheduleGroundCheck() {
    groundTimer ||= setTimeout(() => checkGround(), 150);
  }
  function checkGround(keys = [...wantedKeys]) {
    groundTimer = 0;
    const key = keys.shift();
    if (!key || !visible() || flying()) return;
    groundTimer = setTimeout(() => checkGround(keys), earth.lightDetail ? 125 : 75);
    const entry = tiles.get(key);
    if (entry?.status !== "ok" || !entry.ground || entry.painting || entry.refining) return;
    if (viewer.terrainProvider.heightsAt) {
      const heights = drawnGround(scene.globe, entry);
      if (heights) {
        entry.ground = heights;
        void repaint(entry, { ground: heights });
      }
      return;
    }
    if (!street || entry.detail) return;
    const current = gridSampler(entry.ground);
    const comparison = 4;
    const corrections = gridPlaces(entry.x, entry.y, comparison).map(([lon, lat], i) => {
      const height = viewer.scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
      return validHeight(height) ? height - current((i % (comparison + 1)) / comparison, Math.floor(i / (comparison + 1)) / comparison) : 0;
    });
    if (corrections.every(delta => Math.abs(delta) <= 1.5)) return;
    // Keep the finer elevation samples while adjusting to the terrain actually drawn.
    const adjust = gridSampler(corrections);
    const width = Math.sqrt(entry.ground.length), size = width - 1;
    const now = Float64Array.from(entry.ground, (height, i) => height + adjust((i % width) / size, Math.floor(i / width) / size));
    entry.ground = now;
    void repaint(entry, { ground: now });
  }
  scene.globe.tileLoadProgressEvent.addEventListener((left) => {
    clearTimeout(groundTimer);
    groundTimer = 0;
    if (left) return;
    scheduleGroundCheck();
    // The last plan may have been made over coarse terrain, with the wrong idea of how high the camera is.
    if (allowed() && !flying() && Math.abs(clearance() - plannedHeight) > 40) { sync(); plan(); }
  });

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
  function planWhenSettled() {
    clearTimeout(planTimer);
    planTimer = 0;
    clearTimeout(settledPlan);
    settledPlan = setTimeout(() => { settledPlan = 0; plan(); }, 90);
  }
  viewer.camera.moveEnd.addEventListener(planWhenSettled);
  earth.zoomSettled.addEventListener(planWhenSettled);
  // Leave ordinary buildings out above the city view. Landmarks have their own wider range.
  let high = false;
  let planTimer = 0;
  const visible = () => allowed() && !high;
  function sync() {
    // Read again here: "changed" skips small moves, and the ground itself moves as finer terrain loads.
    high = clearance() > MAX_HEIGHT;
    const show = visible();
    for (const entry of tiles.values()) if (entry.primitive) entry.primitive.show = show && !entry.held;
    if (landmarkMeshes.sync(key => show && readyToShow(key))) scene.requestRender();
    if (!allowed() || (!flying() && clearance() > LANDMARK_VIEW_HEIGHT)) designed.clear();
    else if (designed.syncVisibility()) scene.requestRender();
  }
  viewer.camera.moveEnd.addEventListener(sync);
  viewer.camera.changed.addEventListener(() => {
    const height = clearance();
    if (high !== (height > MAX_HEIGHT)) sync();
    // Ask for the tiles ahead while the camera still moves, so they are there when it stops.
    if (height > MAX_HEIGHT || planTimer || settledPlan || earth.lightDetail || !allowed()) return;
    planTimer = setTimeout(() => { planTimer = 0; plan({ moving: true }); }, 320);
  });
  viewer.camera.percentageChanged = 0.2;
  // A followed aircraft never lets the camera rest, so moveEnd does not come: keep planning on a clock.
  let air = false, light = false;
  setInterval(() => {
    if (document.hidden) return;
    if (light && !earth.lightDetail) plan(); // frames are quick again: bring the far tiles back
    light = Boolean(earth.lightDetail);
    const now = flying();
    if (now || air) { sync(); plan(); }
    air = now;
  }, 1500);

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
        if (f.holes?.some((hole) => insideFootprint({ ring: hole }, lon, lat))) continue;
        const containsClick = insideFootprint({ ring: f.ring }, lon, lat);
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
