// Regular buildings use OpenStreetMap footprints from the same OpenFreeMap tiles as the street map.
// The worker extrudes them onto Cesium terrain, with separate models for designed landmarks.
// Each tile is one mesh, with solid wall and roof colours and directional shading baked into its vertices.
// The worker builds the geometry, and a click finds a building by its footprint.
// With a Cesium ion token, Cesium OSM Buildings (scene.js) or Google photoreal tiles replace this.

// What loads is every tile the camera sees, out to where a house is a pixel or two. They download side by
// side, building-worker.js makes the meshes away from this thread, and the tiles of a view appear together.

import { Cesium, sampleGround } from "./scene.js";
import { streetBytes, streetTileSource } from "./street-tiles.js";
import { createDesignedLandmarks } from "./designed-landmarks.js";
import { createLandmarkLighting } from "./landmark-lighting.js";
import { createLandmarkMeshes } from "./landmark-meshes.js";
import { DETAIL_GRID, GRID, Z, gridSampler, insideFootprint, tileOf, toLonLat, unpackFootprints, uvOf } from "./building-mesh.js";

export { buildingParts, facadeStyle, heightSampler, insideFootprint, landmarkParts, meshOf, roofKind, withoutCovered } from "./building-mesh.js";

const LOWEST_LAND = -440; // m
const MAX_HEIGHT = 6000; // camera height (m) above which ordinary buildings are hidden
const CLOSE_DETAIL_HEIGHT = 3500;
const BEVEL_VIEW_HEIGHT = 475;
const LANDMARK_VIEW_HEIGHT = MAX_HEIGHT + 900;
const LANDMARK_BATCH_WAIT = 250;
const KEEP_DEFAULT = 16; // tiles kept in memory (the device budget may lower it)
// How far buildings are drawn (m from the camera) and the most tiles one view may ask for.
const REACH = { low: 3500, medium: 6500, high: 10000 };
const MOST = { low: 9, medium: 16, high: 30 };
const SPARE = { low: 0, medium: 4, high: 10 }; // tiles just outside the view, made ready for the next pan
const PAN_GRACE_MS = 1800; // finish recently visible tiles while the camera turns back
const HOLD_MS = 650; // reveal groups without making nearby buildings wait for the farthest tile
const DRAWN_GROUND_GRID = 96;
const UPLOAD_BYTES_MOVING = 768 * 1024;
const UPLOAD_BYTES_SETTLED = 2 * 1024 ** 2;

const VERTEX_SHADER = `
in vec3 position; // metres from the tile's centre, along the Earth-fixed axes
in vec4 buildingColor;
out vec4 v_color;
out float v_night;
void main() {
  v_color = buildingColor;
  // Darken buildings where the sun is below the horizon.
  vec3 world = (czm_model * vec4(position, 1.0)).xyz;
  v_night = 1.0 - smoothstep(-0.1, 0.03, dot(normalize(world), normalize(czm_sunPositionWC)));
  gl_Position = czm_modelViewProjection * vec4(position, 1.0);
}`;
const FRAGMENT_SHADER = `
uniform vec4 u_pickColor; // used only by the picking pass Cesium derives from this shader
in vec4 v_color;
in float v_night;
void main() {
  float shade = v_color.a * 1.3;
  float dark = 1.0 - 0.40 * v_night;
  out_FragColor = vec4(v_color.rgb * shade * dark, 1.0);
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

const LOCATIONS = { position: 0, buildingColor: 1 };

// One tile's mesh as one draw call. The worker's arrays go to the graphics card as they are: Cesium's own
// Primitive would go over every vertex again on this thread, which stalled the page for each dense tile.
class BuildingMesh {
  constructor(mesh, id, appearance, uploadBudget, onUploaded) {
    Object.assign(this, { mesh, id, appearance, uploadBudget, onUploaded, show: false });
    this.modelMatrix = Cesium.Matrix4.fromTranslation(Cesium.Cartesian3.fromArray(mesh.center));
    this.boundingSphere = new Cesium.BoundingSphere(Cesium.Cartesian3.fromArray(mesh.center), mesh.radius);
  }
  get ready() { return Boolean(this._command); }
  update(frameState) {
    const { context, passes } = frameState;
    if (!this._command && passes.render) this._upload(frameState);
    if (!this._command || !this.show || !(passes.render || passes.pick)) return;
    if (this._drawnAs !== this.appearance) this._shade(context);
    frameState.commandList.push(this._command);
  }
  _upload(frameState) {
    const { context } = frameState;
    const budget = this.uploadBudget(frameState);
    if (budget.left <= 0) return;
    const { positions, colours, indices } = this.mesh;
    const usage = Cesium.BufferUsage.STATIC_DRAW, { ComponentDatatype: type } = Cesium;
    const indexDatatype = indices.BYTES_PER_ELEMENT === 4 ? Cesium.IndexDatatype.UNSIGNED_INT : Cesium.IndexDatatype.UNSIGNED_SHORT;
    this.uploads ??= [positions, colours, indices].map(data => ({ data, offset: 0 }));
    let index = 0;
    for (const upload of this.uploads) {
      const { data } = upload;
      if (upload.offset < data.length) {
        const stride = data.BYTES_PER_ELEMENT;
        const end = Math.min(data.length, upload.offset + Math.floor(budget.left / stride));
        if (end === upload.offset) return;
        if (!upload.buffer) {
          const options = { context, sizeInBytes: data.byteLength, usage };
          upload.buffer = index === 2
            ? Cesium.Buffer.createIndexBuffer({ ...options, indexDatatype })
            : Cesium.Buffer.createVertexBuffer(options);
        }
        upload.buffer.copyFromArrayView(data.subarray(upload.offset, end), upload.offset * stride);
        budget.left -= (end - upload.offset) * stride;
        upload.offset = end;
        if (end < data.length) return;
      }
      index++;
    }
    const [p, c, i] = this.uploads;
    this._pickId = context.createPickId({ primitive: this, id: this.id });
    this._command = new Cesium.DrawCommand({
      vertexArray: new Cesium.VertexArray({
        context,
        attributes: [
          { index: 0, vertexBuffer: p.buffer, componentsPerAttribute: 3, componentDatatype: type.FLOAT },
          { index: 1, vertexBuffer: c.buffer, componentsPerAttribute: 4, componentDatatype: type.UNSIGNED_BYTE, normalize: true },
        ],
        indexBuffer: i.buffer,
      }),
      renderState: Cesium.RenderState.fromCache({ depthTest: { enabled: true } }),
      uniformMap: { u_pickColor: () => this._pickId.color },
      pickId: "u_pickColor",
      primitiveType: Cesium.PrimitiveType.TRIANGLES, pass: Cesium.Pass.OPAQUE,
      modelMatrix: this.modelMatrix, boundingVolume: this.boundingSphere, owner: this,
    });
    this.uploads = null;
    this.mesh = null;
    this._shade(context);
    const onUploaded = this.onUploaded;
    this.onUploaded = null;
    queueMicrotask(onUploaded);
  }
  _shade(context) {
    const old = this._command.shaderProgram;
    this._command.shaderProgram = Cesium.ShaderProgram.fromCache({ context, ...this.appearance, attributeLocations: LOCATIONS });
    old?.destroy();
    this._drawnAs = this.appearance;
  }
  isDestroyed() { return false; }
  destroy() {
    for (const upload of this.uploads ?? []) upload.buffer?.destroy();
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

export function meshHeight(globe, tile, point, longitude, latitude) {
  // At shared edges Cesium can hit the vertical skirt hiding the seam
  // between tiles. Move slightly inside the chosen tile and reject any
  // remaining skirt hit outside the surface mesh's elevation range.
  const { west, south, east, north } = tile.rectangle;
  const inset = Math.min(0.25 / 6378137, (east - west) / 4, (north - south) / 4);
  point.longitude = Math.max(west + inset, Math.min(east - inset, longitude));
  point.latitude = Math.max(south + inset, Math.min(north - inset, latitude));
  const height = globe.getHeight(point);
  const { minimumHeight, maximumHeight } = tile.data.renderedMesh;
  if (height < minimumHeight - 0.5 || height > maximumHeight + 0.5) return undefined;
  return height;
}

// Zooming out replaces local terrain with coarser parents. Keep the best
// measurement at each grid point, including when a different corner refines.
export function refineHeight(levels, index, level, previous, measured, placed = false) {
  if (level <= levels[index] || !validHeight(measured)) return previous;
  const refined = levels[index] !== 0;
  levels[index] = level;
  // A first measurement just outside the old viewport should not lower
  // an existing house for sub-metre noise. Its foundation extends 2 m.
  if (placed && previous > measured && previous - measured <= 1.25) return previous;
  return refined && Math.abs(measured - previous) <= 0.5 ? previous : measured;
}

// Use the terrain meshes Cesium has actually drawn. Interpolating a regular heightmap
// avoids the ray-versus-triangles work of calling Globe.getHeight for every sample.
async function drawnGround(globe, entry) {
  const area = entry.area;
  const drawn = (globe._surface?._tilesToRender ?? []).filter(tile => {
    const { west, south, east, north } = tile.rectangle;
    return Cesium.Math.toDegrees(east) >= area.west && Cesium.Math.toDegrees(west) <= area.east &&
      Cesium.Math.toDegrees(north) >= area.south && Cesium.Math.toDegrees(south) <= area.north;
  });
  // Use loaded parent terrain around the edge of the view so an offscreen grid
  // point beside a drawn tile still has a terrain height.
  const ready = tile => tile.data?.renderedMesh && tile.data.terrainData;
  const heightmap = tile => tile.data.terrainData instanceof Cesium.HeightmapTerrainData;
  const sources = drawn.filter(tile => tile.level >= Z - 2 && tile.data?.vertexArray && ready(tile));
  if (!sources.length) return null;
  const parents = new Set();
  for (const tile of sources) {
    // Globe.getHeight follows the loaded mesh hierarchy itself. Only heightmaps
    // need explicit parent interpolation beyond the visible edge.
    if (!heightmap(tile)) continue;
    for (let parent = tile.parent; parent && parent.level >= Z - 2; parent = parent.parent) {
      if (ready(parent) && heightmap(parent)) parents.add(parent);
    }
  }
  sources.sort((a, b) => b.level - a.level);
  sources.push(...[...parents].sort((a, b) => b.level - a.level));
  const meshes = sources.map(tile => tile.data.renderedMesh);
  if (entry.groundMeshes?.count === meshes.length && meshes.every(mesh => entry.groundMeshes.seen.has(mesh))) return null;
  const revision = { count: meshes.length, seen: new WeakSet(meshes) };
  entry.groundMeshes = revision;
  let deadline = performance.now() + 4;

  const size = entry.detail ? GRID : DRAWN_GROUND_GRID;
  const before = gridSampler(entry.ground);
  const provider = globe.terrainProvider;
  const levels = entry.sampleProvider === provider && entry.sampleLevels?.length === (size + 1) ** 2
    ? entry.sampleLevels.slice() : new Uint8Array((size + 1) ** 2);
  const point = new Cesium.Cartographic();
  const heights = new Float64Array((size + 1) ** 2);
  const west = Cesium.Math.toRadians(area.west), east = Cesium.Math.toRadians(area.east);
  let change = 0;
  for (let j = 0; j <= size; j++) {
    // Ray tests on dense quantized meshes can take several frames. Give the
    // camera time to move and abandon work superseded by a newer terrain pass.
    if (performance.now() >= deadline) {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (entry.cancelled || entry.groundMeshes !== revision ||
          sources.some((tile, i) => tile.data?.renderedMesh !== meshes[i])) return null;
      deadline = performance.now() + 4;
    }
    const v = j / size;
    const [, lat] = toLonLat(entry.x, entry.y, 0, v, 1);
    const latitude = Cesium.Math.toRadians(lat);
    const row = sources.filter(({ rectangle }) => latitude >= rectangle.south && latitude <= rectangle.north);
    for (let i = 0; i <= size; i++) {
      const u = i / size, longitude = west + (east - west) * u;
      const source = row.find(({ rectangle }) => longitude >= rectangle.west && longitude <= rectangle.east);
      // Quantized terrain can vary by several metres between nearby houses.
      // Sample the actual surface inside drawn tiles, never extrapolate a
      // correction from distant points or reset offscreen foundations.
      const previous = before(u, v);
      const index = j * (size + 1) + i;
      let height;
      if (source && source.level > levels[index]) {
        if (heightmap(source)) height = source.data.terrainData.interpolateHeight(source.rectangle, longitude, latitude);
        else height = meshHeight(globe, source, point, longitude, latitude);
      }
      const next = source ? refineHeight(levels, index, source.level, previous, height, !!entry.primitive) : previous;
      change = Math.max(change, Math.abs(next - previous));
      heights[index] = next;
    }
  }
  if (globe.terrainProvider !== provider) return null;
  entry.sampleProvider = provider;
  entry.sampleLevels = levels;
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
    canRefine: () => !movingCamera && !earth.lightDetail,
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
  // Off by default: over sharp satellite imagery the photo itself reads as 3D (buildings lean in it,
  // as comparable open globes do without a key). The switch turns on these generated buildings.
  let enabled = false;
  let busy = 0;
  // Height above the ground. Just after a flight the terrain under the camera can still be one huge coarse
  // triangle, kilometres below the real surface, so ground deeper than the Dead Sea shore is not believed.
  const clearance = () => {
    const camera = viewer.camera.positionCartographic;
    const terrain = viewer.scene.globe.getHeight(camera);
    return camera.height - (Number.isFinite(terrain) ? Math.max(terrain, LOWEST_LAND) : 0);
  };
  const flying = () => Boolean(earth.air?.following);
  // The photoreal tiles and the national city meshes carry their own buildings.
  // Where one of those did not load, these stand in for it, whatever the switch says, until it draws something.
  const allowed = () => !earth.photoreal?.show && (earth.standInHere() || (enabled && !earth.cityMeshInView()));
  const queue = [];
  // An explicitly configured offline archive remains available.
  const localArchive = earth.config.local_building_archive;
  const street = !localArchive;
  let credited = false;

  async function readTile(x, y, signal) {
    if (localArchive) {
      const response = await fetch(`${api}/buildings/overture/14/${x}/${y}?render=1`,
        { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) });
      if (!response.ok) throw new Error(`Local building archive returned HTTP ${response.status}`);
      return { source: "overture", bytes: response.status === 204 ? null : await response.arrayBuffer() };
    }
    const { urlOf } = await streetTileSource(tilesUrl);
    const url = urlOf({ x, y, z: Z });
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

  // --- Putting meshes on the globe ---

  // All tiles share one upload allowance. A dense tile can span several frames,
  // and the previous mesh stays visible until its replacement is ready.
  let movingCamera = false;
  const gpuUpload = { frame: -1, left: 0 };
  function uploadBudget(frameState) {
    if (gpuUpload.frame !== frameState.frameNumber) {
      gpuUpload.frame = frameState.frameNumber;
      gpuUpload.left = movingCamera || earth.lightDetail ? UPLOAD_BYTES_MOVING : UPLOAD_BYTES_SETTLED;
      frameState.afterRender.push(() => true);
    }
    return gpuUpload;
  }

  function place(entry, footprints, primitive) {
    const old = entry.primitive;
    entry.packedFootprints = footprints;
    entry.primitive = primitive;
    if (!old && entry.status === "loading" && wantedKeys.has(entry.key)) entry.held = true;
    if (primitive) primitive.show = visible() && !entry.held;
    if (old) scene.primitives.remove(old);
    entry.status = primitive ? "ok" : "empty";
    scene.requestRender();
  }

  function show(entry, mesh) {
    if (!mesh) {
      place(entry, null, null);
      return Promise.resolve();
    }
    const { footprints } = mesh;
    return new Promise((done) => {
      const primitive = new BuildingMesh(mesh, { kind: "building", tile: entry },
        buildingAppearance(earth.streetView ? earth.basemapId : "satellite"), uploadBudget, () => {
          if (entry.uploading?.primitive !== primitive) return;
          entry.uploading = null;
          place(entry, footprints, primitive);
          done();
        });
      entry.uploading = { primitive, done };
      scene.primitives.add(primitive);
      scene.requestRender();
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

  const terrainReady = Promise.race([earth.terrainReady, new Promise(resolve => setTimeout(resolve, 4000))]);
  // Share a bounded wait across the first close-up batch. Footprints and
  // elevation requests run concurrently while the globe fills in the view.
  let pendingSurface;
  function closeSurface() {
    if (pendingSurface) return pendingSurface;
    pendingSurface = new Promise(resolve => {
      const finish = () => { clearTimeout(timer); remove(); resolve(); };
      const timer = setTimeout(finish, 3500);
      const remove = scene.postRender.addEventListener(() => {
        const drawn = scene.globe._surface?._tilesToRender;
        if (drawn?.some(tile => tile.data?.vertexArray && tile.level >= Z - 2 &&
          (tile.level >= 17 || scene.globe.tilesLoaded))) finish();
      });
      scene.requestRender();
    }).finally(() => { pendingSurface = null; });
    return pendingSurface;
  }
  async function build(entry, bevelAt) {
    const { key, x, y, street, detail } = entry;
    const refresh = entry.status !== "loading"; // finer detail for a tile on screen, which stays until that is ready
    try {
      const surface = !detail && wantedKeys.has(key) ? terrainReady.then(closeSurface) : null;
      const heightsAsk = street ? null : readHeights(x, y);
      // Start fetching footprints immediately, but avoid sampling the temporary
      // flat ellipsoid while the configured terrain provider is connecting.
      const groundAsk = terrainReady.then(() => entry.cancelled ? null : groundGrid(viewer, x, y, street, detail));
      const { source, bytes } = await readTile(x, y, entry.controller.signal);
      if (entry.cancelled) return;
      // Heights already on the server's disk arrive with the footprints; a cold read (several seconds) is
      // not waited for, and is ready the next time the tile loads.
      const heights = heightsAsk && await Promise.race([heightsAsk, new Promise((resolve) => setTimeout(() => resolve(null), 1500))]);
      let ground = await groundAsk;
      if (surface) await surface;
      if (entry.cancelled) return;
      const [west, north] = toLonLat(x, y, 0, 0, 1), [east, south] = toLonLat(x, y, 1, 1, 1);
      entry.area = { west, east, south, north };
      entry.ground = ground;
      entry.sampleLevels = null;
      entry.groundMeshes = null;
      if (!detail) {
        ground = await drawnGround(scene.globe, entry) ?? ground;
        if (entry.cancelled) return;
        entry.ground = ground;
      }
      const landmark = refresh ? entry.landmark
        : await landmarkMeshes.attach(key, gridSampler(ground), (lon, lat) => uvOf(x, y, lon, lat), visible() && readyToShow(key));
      if (entry.cancelled) return;
      entry.landmark = landmark;
      entry.worker = entry.worker?.gone ? null : entry.worker;
      entry.worker ??= workers().reduce((best, worker) => (worker.busy < best.busy ? worker : best));
      const job = () => ({ kind: "build", key, x, y, source, bytes, heights: heights?.slice(0) ?? null, ground, street,
        minArea: minAreaOf(detail, street), bevelAt, sites: designed.sitesIn(entry.key), landmark });
      entry.maskDirty = false;
      const made = await ask(entry.worker, job(), bytes ? [bytes] : []);
      if (entry.cancelled) return;
      entry.bevelAt = bevelAt;
      entry.source = source;
      nameSource(entry, made);
      await show(entry, made.mesh);
      if (entry.maskDirty || entry.change) void repaint(entry);
      if (scene.globe.tilesLoaded) scheduleGroundCheck();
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
      if (!entry.cancelled && entry.change && entry.status !== "error") void repaint(entry);
    }
  }

  function nameSource(entry, { marks }) {
    if (!credited && entry.source === "osm") {
      credited = true;
      viewer.creditDisplay?.addStaticCredit?.(new Cesium.Credit(
        'Buildings: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>, OpenFreeMap',
      ));
    }
    const name = entry.source === "overture" ? "Overture Maps (OSM, Microsoft, Google)" : "OpenStreetMap";
    entry.sourceName = marks ? `${name}; roofs from OpenStreetMap` : name;
  }

  // The same tile again after a landmark model arrived or left, or finer terrain. One at a time per tile.
  async function repaint(entry, change = {}) {
    entry.change = { ...entry.change, ...change };
    if (entry.painting || entry.refining || entry.status === "loading") return;
    entry.painting = true;
    try {
      while (entry.change && !entry.cancelled) {
        const next = entry.change;
        entry.change = null;
        entry.maskDirty = false;
        const made = await ask(entry.worker, { kind: "paint", key: entry.key, ...next, sites: designed.sitesIn(entry.key) });
        if (made.cancelled || entry.cancelled) continue;
        if (Object.hasOwn(next, "bevelAt")) entry.bevelAt = next.bevelAt;
        if (made.same) continue;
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
    const most = movingCamera ? 2 : street && earth.budget?.tier === "high" && !earth.lightDetail ? 6 : 3;
    while (busy < most && queue.length) {
      const { key, detail, bevelAt } = queue.shift();
      const entry = tiles.get(key);
      if (!entry || entry.cancelled || (detail == null ? entry.started : entry.refining || entry.painting)) continue;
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
      build(entry, bevelAt).then((ready) => {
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
    if (entry.uploading) {
      scene.primitives.remove(entry.uploading.primitive);
      entry.uploading.done();
      entry.uploading = null;
    }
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
    const bevelCenter = !air && !moving && earth.budget?.tier !== "low" && !earth.lightDetail &&
      height <= BEVEL_VIEW_HEIGHT ? { lon, lat } : null;
    const lonScale = Math.cos(Cesium.Math.toRadians(lat));
    for (const { x, y, distance } of wanted) {
      const key = `${x}/${y}`;
      const bevelAt = distance < 900 ? bevelCenter : null;
      const detail = height <= CLOSE_DETAIL_HEIGHT && distance < 2600 ? 0 : distance < 5200 ? 1 : 2;
      const entry = tiles.get(key);
      if (entry) entry.used = now;
      // A tile queued earlier but not started yet goes back in the (rebuilt) queue, nearest first.
      if (entry?.status === "loading") { if (!entry.started) { entry.detail = detail; queue.push({ key, bevelAt }); } continue; }
      if (entry && !(entry.status === "error" && now > entry.retryAt)) {
        if (entry.status === "ok" && !entry.refining && !entry.painting && !moving) {
          if (bevelAt && entry.detail === 0) {
            const prior = entry.bevelAt;
            // Keep the cached geometry for small pans. Recenter the bevels on a settled, larger move.
            if (!prior || Math.hypot(((lon - prior.lon + 540) % 360 - 180) * lonScale, lat - prior.lat) > 0.0045) void repaint(entry, { bevelAt });
          } else if (detail < entry.detail) finer.push({ key, detail, bevelAt });
        }
        continue;
      }
      if (entry) drop(key);
      tiles.set(key, new Tile({ key, x, y, street, detail, used: now }));
      queue.push({ key, bevelAt });
    }
    // Small buildings come in as a far tile gets close; the tile on screen stays until they are ready.
    queue.push(...finer);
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
  async function checkGround(keys = [...wantedKeys]) {
    groundTimer = 0;
    const key = keys.shift();
    if (!key || !visible() || flying()) return;
    if (movingCamera) { scheduleGroundCheck(); return; }
    groundTimer = setTimeout(() => checkGround(keys), earth.lightDetail ? 125 : 75);
    const entry = tiles.get(key);
    if (entry?.status !== "ok" || !entry.ground || entry.painting || entry.refining) return;
    if (entry.detail && !viewer.terrainProvider.heightsAt) return;
    const heights = await drawnGround(scene.globe, entry);
    if (heights && !entry.cancelled) {
      entry.ground = heights;
      void repaint(entry, { ground: heights });
    }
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
    const appearance = buildingAppearance(earth.streetView ? earth.basemapId : "satellite");
    for (const entry of tiles.values()) {
      if (entry.primitive) entry.primitive.appearance = appearance;
      if (entry.uploading) entry.uploading.primitive.appearance = appearance;
    }
  });
  viewer.camera.moveStart.addEventListener(() => { movingCamera = true; });
  function planWhenSettled() {
    movingCamera = false;
    clearTimeout(planTimer);
    planTimer = 0;
    clearTimeout(settledPlan);
    settledPlan = setTimeout(() => { settledPlan = 0; plan(); scheduleGroundCheck(); }, 90);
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
    /** Shown here, by the switch or in place of a 3D model that did not load. */
    get active() { return allowed(); },
    setEnabled(on) {
      enabled = on;
      if (!on) earth.hideStandIns();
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
