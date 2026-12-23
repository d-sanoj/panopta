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
import { TileGround, validHeight } from "./building-ground.js";
import { DETAIL_GRID, GRID, PLACE_WIDTH, Z, gridSampler, groundsOn, insideFootprint, tileOf, toLonLat, unpackFootprints, uvOf } from "./building-mesh.js";

export { refineHeight } from "./building-ground.js";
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
// New buildings wait until the ground on screen is within this many metres of its real height (by detail, near to far),
// so that they appear in their place instead of dropping there with the ground. After GROUND_WAIT_MS they come anyway.
const GROUND_TOLERANCE = [4, 8, 16];
const GROUND_WAIT_MS = 8000;
const GROUND_REST_MS = 700; // the globe also says it has loaded everything just before it asks for a new view's tiles
const HOLD_MS = 650; // reveal groups without making nearby buildings wait for the farthest tile
// The ground steps up at once when finer terrain arrives, and a building goes with it in the same frame: slower, it
// would stand in the ground meanwhile. Down it eases, because its foundation fills the gap.
const SINK_MS = 320;
const OVERTURE_WAIT_MS = 6000; // then the street map's own footprints, and Overture's when they come
const HEIGHT_READS = 3; // satellite height grids asked for at once: a first read takes the server 9 s or more
const FRESH_MESH_SHIFT = 6; // m a building may move before its tile gets walls that follow the new slope
const UPLOAD_BYTES_MOVING = 768 * 1024;
const UPLOAD_BYTES_SETTLED = 2 * 1024 ** 2;

const VERTEX_SHADER = `
in vec3 position; // metres from the tile's centre, along the Earth-fixed axes
in vec4 buildingFacts; // column and row of this building in u_shift, its baked light (0 to 255 for 0 to 1.3), nothing
uniform highp sampler2D u_shift; // metres moved up since the mesh was made: before and after the latest change
uniform vec2 u_shiftSize;
uniform float u_moved; // how far that change has come (0 to 1)
uniform vec3 u_up;
out float v_light;
out float v_night;
void main() {
  v_light = buildingFacts.z / 255.0 * 1.3;
  vec2 shift = texture(u_shift, (buildingFacts.xy + 0.5) / u_shiftSize).rg;
  vec3 standing = position + u_up * mix(shift.x, shift.y, u_moved);
  // Darken buildings where the sun is below the horizon.
  vec3 world = (czm_model * vec4(position, 1.0)).xyz;
  v_night = 1.0 - smoothstep(-0.1, 0.03, dot(normalize(world), normalize(czm_sunPositionWC)));
  gl_Position = czm_modelViewProjection * vec4(standing, 1.0);
}`;
const FRAGMENT_SHADER = `
uniform vec4 u_pickColor; // used only by the picking pass Cesium derives from this shader
in float v_light;
in float v_night;
// Every building one matte charcoal: the faces differ only by the light, so the city reads by its shapes.
const vec3 CHARCOAL = vec3(0.235, 0.243, 0.255);
void main() {
  float dark = 1.0 - 0.25 * v_night;
  out_FragColor = vec4(CHARCOAL * v_light * dark, 1.0);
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

const LOCATIONS = { position: 0, buildingFacts: 1 };

// One tile's mesh as one draw call. The worker's arrays go to the graphics card as they are: Cesium's own
// Primitive would go over every vertex again on this thread, which stalled the page for each dense tile.
class BuildingMesh {
  constructor(mesh, id, appearance, uploadBudget, onUploaded) {
    Object.assign(this, { mesh, id, appearance, uploadBudget, onUploaded, show: false });
    this.modelMatrix = Cesium.Matrix4.fromTranslation(Cesium.Cartesian3.fromArray(mesh.center));
    this.boundingSphere = new Cesium.BoundingSphere(Cesium.Cartesian3.fromArray(mesh.center), mesh.radius + 60); // room to move
    this.version = mesh.version;
    this.grounds = mesh.grounds; // what each building stood on when the mesh was made
    this.footing = mesh.footing; // where to read the ground of each (footingsOf)
    this.up = Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(this.boundingSphere.center);
    this.shiftSize = new Cesium.Cartesian2(PLACE_WIDTH, Math.max(1, Math.ceil(mesh.grounds.length / PLACE_WIDTH)));
    this.shift = new Float32Array(this.shiftSize.x * this.shiftSize.y * 2);
    this.moved = 1;
    this.movedAt = -Infinity;
    this.furthest = 0;
    this._newShift = true;
  }
  _progress() {
    const t = Math.min(1, (performance.now() - this.movedAt) / SINK_MS);
    this.moved = t * t * (3 - 2 * t);
    return t < 1;
  }
  /** The height of the ground building `i` is drawn on at this moment. */
  standing(i) {
    const from = this.shift[i * 2];
    return this.grounds[i] + from + (this.shift[i * 2 + 1] - from) * this.moved;
  }
  /** Stand on these heights from now on: at once where that is up (or asked), else on the way there. */
  moveTo(grounds, { atOnce = false } = {}) {
    this._progress();
    let furthest = 0, any = false;
    for (let i = 0; i < grounds.length; i++) {
      const now = this.standing(i) - this.grounds[i], next = grounds[i] - this.grounds[i];
      const later = !atOnce && next < now - 0.01;
      any ||= later;
      this.shift[i * 2] = later ? now : next;
      this.shift[i * 2 + 1] = next;
      furthest = Math.max(furthest, Math.abs(next));
    }
    this.furthest = furthest;
    this._newShift = true;
    this.movedAt = any && !atOnce ? performance.now() : -Infinity;
    this._progress();
  }
  _table(context) {
    const { x: width, y: height } = this.shiftSize, source = { width, height, arrayBufferView: this.shift };
    if (this._shiftTable) this._shiftTable.copyFrom({ source });
    else {
      const nearest = { minificationFilter: Cesium.TextureMinificationFilter.NEAREST, magnificationFilter: Cesium.TextureMagnificationFilter.NEAREST };
      this._shiftTable = new Cesium.Texture({ context, source, flipY: false, sampler: new Cesium.Sampler(nearest),
        pixelFormat: Cesium.PixelFormat.RG, pixelDatatype: Cesium.PixelDatatype.FLOAT });
    }
    this._newShift = false;
  }
  get ready() { return Boolean(this._command); }
  update(frameState) {
    const { context, passes } = frameState;
    if (!this._command && passes.render) this._upload(frameState);
    if (!this._command || !this.show || !(passes.render || passes.pick)) return;
    if (this._drawnAs !== this.appearance) this._shade(context);
    if (this._newShift) this._table(context);
    if (passes.render && this._progress()) frameState.afterRender.push(() => true);
    frameState.commandList.push(this._command);
  }
  _upload(frameState) {
    const { context } = frameState;
    const budget = this.uploadBudget(frameState);
    if (budget.left <= 0) return;
    const { positions, facts, indices } = this.mesh;
    const usage = Cesium.BufferUsage.STATIC_DRAW, { ComponentDatatype: type } = Cesium;
    const indexDatatype = indices.BYTES_PER_ELEMENT === 4 ? Cesium.IndexDatatype.UNSIGNED_INT : Cesium.IndexDatatype.UNSIGNED_SHORT;
    this.uploads ??= [positions, facts, indices].map(data => ({ data, offset: 0 }));
    for (const upload of this.uploads) {
      const { data } = upload;
      if (upload.offset < data.length) {
        const stride = data.BYTES_PER_ELEMENT;
        const end = Math.min(data.length, upload.offset + Math.floor(budget.left / stride));
        if (end === upload.offset) return;
        if (!upload.buffer) {
          const options = { context, sizeInBytes: data.byteLength, usage };
          upload.buffer = data === indices
            ? Cesium.Buffer.createIndexBuffer({ ...options, indexDatatype })
            : Cesium.Buffer.createVertexBuffer(options);
        }
        upload.buffer.copyFromArrayView(data.subarray(upload.offset, end), upload.offset * stride);
        budget.left -= (end - upload.offset) * stride;
        upload.offset = end;
        if (end < data.length) return;
      }
    }
    const [p, f, i] = this.uploads;
    this._pickId = context.createPickId({ primitive: this, id: this.id });
    this._command = new Cesium.DrawCommand({
      vertexArray: new Cesium.VertexArray({
        context,
        attributes: [
          { index: 0, vertexBuffer: p.buffer, componentsPerAttribute: 3, componentDatatype: type.FLOAT },
          { index: 1, vertexBuffer: f.buffer, componentsPerAttribute: 4, componentDatatype: type.UNSIGNED_BYTE },
        ],
        indexBuffer: i.buffer,
      }),
      renderState: Cesium.RenderState.fromCache({ depthTest: { enabled: true } }),
      uniformMap: { u_pickColor: () => this._pickId.color, u_shift: () => this._shiftTable, u_shiftSize: () => this.shiftSize,
        u_moved: () => this.moved, u_up: () => this.up },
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
    this._shiftTable?.destroy();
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

async function groundGrid(viewer, x, y, street, detail) {
  const terrain = viewer.terrainProvider;
  let measured = true;
  const within = (work, ms) => {
    let timer;
    return Promise.race([work, new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); })])
      .catch(() => null).finally(() => clearTimeout(timer));
  };
  let heights = null, size = detail ? GRID : DETAIL_GRID;
  // Read straight from the elevation tiles where they are ours. Asking the globe tests a ray for every point,
  // on this thread, which adds up over a view of thirty tiles.
  if (terrain.heightsAt) {
    const places = gridPlaces(x, y, size);
    heights = await within(terrain.heightsAt(places, detail ? 12 : 14), 4000);
  }
  if (!heights) {
    // Nine heights along a 2 km tile miss whole hills: buildings in San Francisco started 18 m too low.
    size = street ? DETAIL_GRID / 2 : GRID;
    const points = gridPlaces(x, y, size).map(([lon, lat]) => Cesium.Cartographic.fromDegrees(lon, lat));
    const sampled = await within(street ? Cesium.sampleTerrain(terrain, detail ? 13 : 14, points) : sampleGround(viewer, points), street ? 1800 : 6000);
    measured = Boolean(sampled);
    heights = points.map((point) => (sampled && validHeight(point.height) ? point.height : viewer.scene.globe.getHeight(point)));
  }
  // A gap takes the middle of what is known. Zero would put it far off: terrain heights count from the ellipsoid.
  const known = [...heights].filter(validHeight).sort((a, b) => a - b);
  const under = viewer.scene.globe.getHeight(viewer.camera.positionCartographic);
  const usual = known.length ? known[known.length >> 1] : validHeight(under) ? under : 0;
  // How fine these heights are, as a terrain level: 65 points over 180 degrees at level 0.
  const level = measured && known.length === heights.length ? 7 + Math.floor(Math.log2(size)) : 0;
  return { heights: Float64Array.from(heights, (height) => (validHeight(height) ? height : usual)), level };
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
    groundAt: (lon, lat) => groundAt(lon, lat),
    // During a flight only the place it goes to loads: then nothing on screen waits for it.
    canRefine: () => (!movingCamera || Boolean(preparing())) && !earth.lightDetail,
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
  const credited = new Set();

  // Overture first: about three times the street map's footprints in many cities (Microsoft's and Google's from
  // imagery besides OpenStreetMap's), with heights where they were measured. Where it fails or is slow, the street
  // map's own footprints, and Overture's tile in place of those once it comes (see build).
  let overtureDown = 0;
  function readOverture(x, y, signal) {
    if (!localArchive && Date.now() < overtureDown) return Promise.resolve(null);
    return fetch(`${api}/buildings/overture/14/${x}/${y}?render=1`,
      { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) }).then(async (response) => {
      if (response.status >= 500 && !localArchive) overtureDown = Date.now() + 60000;
      if (!response.ok) throw new Error(`Overture buildings returned HTTP ${response.status}`);
      return { source: "overture", bytes: response.status === 204 ? null : await response.arrayBuffer() };
    });
  }
  async function readTile(x, y, signal, entry) {
    if (localArchive) return readOverture(x, y, signal);
    const overture = readOverture(x, y, signal).catch((error) => {
      if (!signal.aborted) console.warn("Overture buildings unavailable here, using the street map's", error?.message ?? error);
      return null;
    });
    const later = new Promise((resolve) => setTimeout(() => resolve("late"), OVERTURE_WAIT_MS));
    const first = await Promise.race([overture, later]);
    if (first && first !== "late" && first.bytes?.byteLength) return first;
    if (first === "late") entry.overtureLate = overture;
    return readStreetTile(x, y, signal);
  }
  async function readStreetTile(x, y, signal) {
    const { urlOf } = await streetTileSource(tilesUrl);
    const url = urlOf({ x, y, z: Z });
    // The download is shared with the painted streets, so it goes on; only this tile stops waiting for it.
    const dropped = new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    const bytes = await Promise.race([streetBytes(url), dropped]);
    return { source: "osm", bytes: bytes.slice().buffer };
  }

  // Satellite height estimates for a tile where Open Buildings covers it (Africa, South and Southeast Asia,
  // Latin America); null elsewhere or on any failure, which only leaves the size-based guesses.
  // A few at a time: the browser opens only six connections to the server, and a first read takes it many seconds.
  let heightsDown = 0, heightReads = 0;
  const heightWaits = [];
  function readHeights(x, y) {
    const [, lat] = toLonLat(x, y, 0.5, 0.5, 1);
    if (Date.now() < heightsDown || lat > 42 || lat < -56) return Promise.resolve(null);
    const read = () => fetch(`${api}/buildings/heights/14/${x}/${y}`, { signal: AbortSignal.timeout(60000) })
      .then(async (response) => {
        if (response.status >= 500) heightsDown = Date.now() + 120000;
        if (!response.ok || response.status === 204) return null;
        const grid = await response.arrayBuffer();
        return grid.byteLength === 256 * 256 * 2 ? grid : null;
      })
      .catch(() => null);
;
    return new Promise((resolve) => {
      const start = () => {
        heightReads++;
        read().then(resolve, () => resolve(null)).finally(() => { heightReads--; heightWaits.shift()?.(); });
      };
      if (heightReads < HEIGHT_READS) start();
      else heightWaits.push(start);
    });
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
    if (!old && entry.status === "loading") {
      // A tile outside the view as it is planned now can still be on screen: the plan changes as a flight lands.
      if (wantedKeys.has(entry.key)) entry.held = true;
      else if (!grounded(entry)) {
        entry.held = groundHeld = true;
        holdTimer ||= setTimeout(reveal, 250);
      }
    }
    if (primitive) primitive.show = visible() && !entry.held;
    // The same buildings again (other roof edges, other walls) go on from where they stand.
    if (primitive && old?.version === primitive.version) primitive.moveTo(Float32Array.from(primitive.grounds, (_, i) => old.standing(i)), { atOnce: true });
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
          settle(entry); // the ground may have changed while this was made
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
    groundHeld = false;
    for (const entry of tiles.values()) if (entry.held) {
      if (!grounded(entry)) { groundHeld = true; continue; }
      entry.held = false;
      some = true;
      if (entry.primitive) entry.primitive.show = visible();
    }
    const localChanged = landmarkMeshes.sync(key => visible() && readyToShow(key));
    if (designed.syncVisibility() || localChanged || some) scene.requestRender();
    // Whatever was slower than that comes in one more group, not one at a time.
    if (waiting()) holdTimer = setTimeout(reveal, HOLD_MS);
    else if (groundHeld) holdTimer = setTimeout(reveal, 250); // followGround is quicker, when new terrain is drawn
    else spares();
  }

  let restingSince = null; // since when the camera and the globe's loading have been still, as far as was seen
  let groundHeld = false; // some buildings are ready and wait for their ground
  /** Whether the ground on screen under a tile is near enough to where its buildings will stand. */
  function grounded(entry) {
    const { under } = entry;
    if (!entry.primitive || !under) return true;
    entry.heldSince ??= performance.now();
    const late = performance.now() - entry.heldSince > GROUND_WAIT_MS;
    const read = under.read(scene.globe._surface?._tilesToRender ?? [], Cesium, { ms: 8 });
    if (under.changed) settle(entry);
    // Once the globe has all it wants for this view, the ground will not get any better.
    if (movingCamera || !scene.globe.tilesLoaded) restingSince = null;
    else restingSince ??= performance.now();
    const rested = restingSince != null && performance.now() - restingSince > GROUND_REST_MS;
    if (!late && !(read && (rested || under.rough(GROUND_TOLERANCE[entry.detail] ?? 16) < 0.03))) return false;
    entry.heldSince = null;
    return true;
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
  const minAreaOf = (detail, source) => (source === "osm" ? [2, 16, 60] : clearance() > 1500 ? [40, 80, 120] : [12, 24, 60])[detail];

  const terrainReady = Promise.race([earth.terrainReady, new Promise(resolve => setTimeout(resolve, 4000))]);
  // Share a bounded wait across the first close-up batch. Footprints and
  // elevation requests run concurrently while the globe fills in the view.
  async function build(entry, bevelAt) {
    const { key, x, y, street, detail } = entry;
    const refresh = entry.status !== "loading"; // finer detail for a tile on screen, which stays until that is ready
    try {
      const heightsAsk = entry.heightsAsk ??= readHeights(x, y);
      // Start fetching footprints immediately, but avoid sampling the temporary
      // flat ellipsoid while the configured terrain provider is connecting.
      const groundAsk = terrainReady.then(() => entry.cancelled ? null : groundGrid(viewer, x, y, street, detail));
      const { source, bytes } = entry.overture ?? await readTile(x, y, entry.controller.signal, entry);
      entry.overture = null;
      if (entry.cancelled) return;
      // Heights already on the server's disk arrive with the footprints; a cold read (several seconds) is
      // not waited for, and is ready the next time the tile loads.
      const heights = heightsAsk && await Promise.race([heightsAsk, new Promise((resolve) => setTimeout(() => resolve(null), 1500))]);
      const first = await groundAsk;
      if (entry.cancelled) return;
      const [west, north] = toLonLat(x, y, 0, 0, 1), [east, south] = toLonLat(x, y, 1, 1, 1);
      entry.area = { west, east, south, north };
      entry.under ??= new TileGround(entry.area, first.heights, first.level);
      entry.under.read(scene.globe._surface?._tilesToRender ?? [], Cesium, { placed: refresh, ms: 12 });
      entry.ground = entry.under.finest;
      const ground = entry.under.standing();
      const landmark = refresh ? entry.landmark
        : await landmarkMeshes.attach(key, gridSampler(ground), (lon, lat) => uvOf(x, y, lon, lat), visible() && readyToShow(key));
      if (entry.cancelled) return;
      entry.landmark = landmark;
      entry.worker = entry.worker?.gone ? null : entry.worker;
      entry.worker ??= workers().reduce((best, worker) => (worker.busy < best.busy ? worker : best));
      const job = () => ({ kind: "build", key, x, y, source, bytes, heights: heights?.slice(0) ?? null, ground, street,
        minArea: minAreaOf(detail, source), bevelAt, sites: designed.sitesIn(entry.key), landmark });
      entry.maskDirty = false;
      const made = await ask(entry.worker, job(), bytes ? [bytes] : []);
      if (entry.cancelled) return;
      entry.bevelAt = bevelAt;
      entry.source = source;
      nameSource(entry, made);
      await show(entry, made.mesh);
      // Heights that were not ready in time, and Overture's footprints after the street map's, replace these when they come.
      if (!heights && heightsAsk) heightsAsk.then((grid) => { if (grid && tiles.get(key) === entry) void repaint(entry, { heights: grid }); });
      const overture = entry.overtureLate;
      entry.overtureLate = null;
      overture?.then((tile) => {
        if (!tile?.bytes?.byteLength || tiles.get(key) !== entry || entry.cancelled) return;
        entry.overture = tile;
        queue.push({ key, detail: entry.detail });
        pump();
      });
      if (entry.maskDirty || entry.change) void repaint(entry);
      groundQueue.push(key); // whatever terrain there was no time to read above
      scene.requestRender();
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
    if (!credited.has(entry.source)) {
      credited.add(entry.source);
      viewer.creditDisplay?.addStaticCredit?.(new Cesium.Credit(entry.source === "osm"
        ? 'Buildings: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>, OpenFreeMap'
        : 'Buildings: <a href="https://overturemaps.org">Overture Maps Foundation</a>, © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'));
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
        const message = { kind: "paint", key: entry.key, ...next, sites: designed.sitesIn(entry.key) };
        if (next.heights) message.heights = next.heights.slice(0);
        const made = await ask(entry.worker, message);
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
  function tilesInView(height, camera = viewer.camera) {
    const tier = earth.budget?.tier ?? "medium";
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

  // --- Where a flight goes -----------------------------------------------------------------------------
  // A flight takes seconds. The tiles and landmarks of the view it ends in are fetched, built and sent to the
  // graphics card on the way, out of sight while the camera is high, so they are there the moment it arrives.
  let destination = null; // { since, until, tiles, keys, view }
  const ghost = new Cesium.Camera(scene);
  const preparing = () => (destination && Date.now() < destination.until ? destination : (destination = null));
  function prepare(place, seconds = 3) {
    if (!allowed() || flying()) return;
    ghost.frustum = viewer.camera.frustum.clone();
    let aim;
    if (place.sphere) {
      ghost.lookAt(place.sphere.center, place.offset);
      ghost.lookAtTransform(Cesium.Matrix4.IDENTITY);
      aim = Cesium.Cartographic.fromCartesian(place.sphere.center);
    } else {
      ghost.setView({ destination: place.destination, orientation: place.orientation });
      const { clientWidth: width, clientHeight: tall } = scene.canvas;
      const ray = ghost.getPickRay(new Cesium.Cartesian2(width / 2, tall / 2));
      const hit = ray && Cesium.IntersectionTests.rayEllipsoid(ray, Cesium.Ellipsoid.WGS84);
      aim = hit ? Cesium.Cartographic.fromCartesian(Cesium.Ray.getPoint(ray, hit.start)) : ghost.positionCartographic;
    }
    const eye = ghost.positionCartographic;
    const terrain = place.sphere ? aim.height : scene.globe.getHeight(eye);
    const height = eye.height - (Number.isFinite(terrain) ? Math.max(terrain, LOWEST_LAND) : 0);
    if (!(height > 0) || height > LANDMARK_VIEW_HEIGHT) { destination = null; return; }
    const lon = Cesium.Math.toDegrees(aim.longitude), lat = Cesium.Math.toDegrees(aim.latitude);
    const tiles = height > MAX_HEIGHT ? [] : tilesInView(height, ghost).map((tile) => ({ ...tile,
      ahead: height <= CLOSE_DETAIL_HEIGHT && tile.distance < 2600 ? 0 : tile.distance < 5200 ? 1 : 2 }));
    const now = Date.now();
    destination = { since: now, until: now + (seconds + 4) * 1000, tiles, keys: new Set(tiles.map(({ x, y }) => `${x}/${y}`)),
      view: { lon, lat, height, eye: { lon: Cesium.Math.toDegrees(eye.longitude), lat: Cesium.Math.toDegrees(eye.latitude), height: eye.height } } };
    plan({ moving: true });
  }
  earth.flightPlanned?.addEventListener(prepare);

  let settledPlan = 0;
  let plannedHeight = 0;
  function plan({ moving = false, approaching = false } = {}) {
    if (!allowed()) { designed.clear(); return; }
    const height = clearance();
    plannedHeight = height;
    const air = flying();
    const ahead = air ? null : preparing();
    const arrived = ahead?.arrived;
    if (air) {
      const eye = viewer.camera.positionCartographic;
      designed.flyover(Cesium.Math.toDegrees(eye.longitude), Cesium.Math.toDegrees(eye.latitude), height);
    }
    const { lon, lat } = air ? groundAhead(height) : earth.center();
    if (ahead) designed.plan(ahead.view);
    else if (!air) {
      if (height > LANDMARK_VIEW_HEIGHT) designed.clear();
      else if (!moving) designed.plan({ lon, lat, height });
    }
    // On approach warm only the centre of the view. Keep the buildings hidden
    // until their normal range, and leave destination and flight plans alone.
    const warm = approaching && !air && !ahead && height > MAX_HEIGHT && height < MAX_HEIGHT * 1.5;
    const own = warm ? tilesInView(height).slice(0, 4) : height > MAX_HEIGHT ? [] : tilesInView(height);
    if (height <= MAX_HEIGHT && !own.length) own.push({ x: tileOf(lon, lat)[0], y: tileOf(lon, lat)[1], distance: 0 });
    // The place the camera is going to comes first: it is what will be on screen.
    const wanted = ahead && !arrived ? [...ahead.tiles, ...own.filter(({ x, y }) => !ahead.keys.has(`${x}/${y}`))] : own;
    if (!wanted.length) return;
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
    for (const { x, y, distance, ahead: there } of wanted) {
      const key = `${x}/${y}`;
      const bevelAt = there === undefined && distance < 900 ? bevelCenter : null;
      const detail = there ?? (height <= CLOSE_DETAIL_HEIGHT && distance < 2600 ? 0 : distance < 5200 ? 1 : 2);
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

  // --- Keeping buildings on the ground that is drawn -----------------------------------------------------
  // Terrain gets finer as the camera comes closer, and each step moves the ground. The buildings move in the same
  // moment, also during a flight: only one height for each building goes to the graphics card, the mesh stays.

  let groundDrawn = []; // the terrain meshes of the last frame
  let groundKeys; // and the building tiles that were on screen
  let fresh = false; // new terrain was drawn since held buildings were last looked at
  let groundQueue = []; // tiles whose ground is to be read again, nearest first
  function followGround() {
    if (!visible()) return;
    const drawn = scene.globe._surface?._tilesToRender ?? [];
    if (groundKeys !== wantedKeys || drawn.length !== groundDrawn.length || drawn.some((tile, i) => tile.data?.renderedMesh !== groundDrawn[i])) {
      groundDrawn = drawn.map((tile) => tile.data?.renderedMesh);
      groundKeys = wantedKeys;
      groundQueue = [...wantedKeys];
      fresh = true;
      designed.keepToGround(); // models in tiles whose buildings are not there yet stand on the finest terrain loaded
    }
    const until = performance.now() + (movingCamera ? 4 : 6);
    while (groundQueue.length && performance.now() < until) {
      const entry = tiles.get(groundQueue[0]), { under } = entry ?? {};
      if (under && !under.read(drawn, Cesium, { placed: Boolean(entry.primitive), ms: until - performance.now() })) break;
      groundQueue.shift();
      if (under?.changed) settle(entry);
    }
    if (groundQueue.length) scene.requestRender();
    else if (groundHeld && fresh) { fresh = false; reveal(); }
  }
  scene.postRender.addEventListener(followGround);

  /** Move a tile's buildings, and its landmark models, to the ground as it is now. */
  function settle(entry) {
    if (entry.cancelled || !entry.under) return;
    entry.under.changed = false;
    if (entry.primitive?.footing) entry.primitive.moveTo(groundsOn(entry.primitive.footing, entry.under.standing()), { atOnce: !entry.primitive.show });
    designed.keepToGround(entry.key);
    scene.requestRender();
  }
  // The ground of the buildings under a place, as they stand on it now; undefined where no tile of them has it.
  function groundAt(lon, lat) {
    const [x, y] = tileOf(lon, lat), entry = tiles.get(`${x}/${y}`);
    return entry?.under && !entry.cancelled ? entry.under.heightAt(...uvOf(x, y, lon, lat)) : undefined;
  }

  // Walls follow the slope they were made on. Where the ground turned out quite different they are made again, out of
  // sight: the new mesh takes over where the old one stands.
  function freshWalls() {
    for (const key of wantedKeys) {
      const entry = tiles.get(key);
      if (entry?.status !== "ok" || entry.detail || !entry.under || !(entry.primitive?.furthest > FRESH_MESH_SHIFT)) continue;
      entry.primitive.furthest = 0;
      void repaint(entry, { fresh: true, ground: entry.under.standing() });
    }
  }
  scene.globe.terrainProviderChanged.addEventListener(() => { for (const entry of tiles.values()) entry.under?.forget(); });

  scene.globe.tileLoadProgressEvent.addEventListener((left) => {
    if (left) return;
    freshWalls();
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
  viewer.camera.moveStart.addEventListener(() => {
    movingCamera = true;
    if (destination?.arrived) destination = null; // the camera leaves the place it flew to
  });
  function planWhenSettled() {
    movingCamera = false;
    // Arrived: the view is the one prepared, whose middle is known exactly. Just after landing the middle of the
    // picture, read from terrain that is still coarse, can be kilometres off and would trade the landmarks for others.
    // Anything else that stopped the camera ends the preparation, and the view decides again.
    if (destination && !destination.arrived && Date.now() - destination.since > 400) {
      const { eye } = destination.view, here = viewer.camera.positionCartographic;
      const off = Math.hypot((Cesium.Math.toDegrees(here.longitude) - eye.lon) * 111320 * Math.cos(here.latitude),
        (Cesium.Math.toDegrees(here.latitude) - eye.lat) * 110540, here.height - eye.height);
      if (off < Math.max(30, destination.view.height * 0.05)) Object.assign(destination, { arrived: true, until: Infinity });
      else destination = null;
    }
    clearTimeout(planTimer);
    planTimer = 0;
    clearTimeout(settledPlan);
    settledPlan = setTimeout(() => { settledPlan = 0; plan(); freshWalls(); }, 90);
  }
  viewer.camera.moveEnd.addEventListener(planWhenSettled);
  earth.zoomSettled.addEventListener(planWhenSettled);
  // Leave ordinary buildings out above the city view. Landmarks have their own wider range.
  let high = false;
  let planTimer = 0;
  const visible = () => allowed() && !high;
  function sync() {
    // Read again here: "changed" skips small moves, and the ground itself moves as finer terrain loads.
    const was = high;
    high = clearance() > MAX_HEIGHT;
    // Back down to buildings from an earlier visit: the terrain may be rough again, so they wait for it like new ones.
    if (was && !high) {
      for (const entry of tiles.values()) if (entry.primitive && !entry.held && !grounded(entry)) entry.held = groundHeld = true;
      if (groundHeld) holdTimer ||= setTimeout(reveal, 250);
    }
    const show = visible();
    for (const entry of tiles.values()) if (entry.primitive) entry.primitive.show = show && !entry.held;
    if (landmarkMeshes.sync(key => show && readyToShow(key))) scene.requestRender();
    if (!allowed() || (!flying() && !preparing() && clearance() > LANDMARK_VIEW_HEIGHT)) designed.clear();
    else if (designed.syncVisibility()) scene.requestRender();
  }
  viewer.camera.moveEnd.addEventListener(sync);
  let previousHeight = Infinity;
  viewer.camera.changed.addEventListener(() => {
    const height = clearance();
    const approaching = height > MAX_HEIGHT && height < MAX_HEIGHT * 1.5 && height < previousHeight
      && earth.budget?.tier !== "low" && !navigator.connection?.saveData;
    previousHeight = height;
    if (high !== (height > MAX_HEIGHT)) sync();
    // Ask for the tiles ahead while the camera still moves, so they are there when it stops.
    if ((!approaching && height > MAX_HEIGHT) || planTimer || settledPlan || earth.lightDetail || !allowed()) return;
    planTimer = setTimeout(() => {
      planTimer = 0;
      if (!earth.lightDetail) plan({ moving: true, approaching });
    }, approaching ? 60 : 160);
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
