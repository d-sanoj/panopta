// Nearby forests use one opaque, non-pickable primitive per terrain tile. There are no tree entities,
// image textures, shadows, or animation frames to keep alive.
import { Cesium } from "./scene.js";

const ZOOM = 16;
const WORLD = 2 ** ZOOM;
const GRID = 64;
const RANGE = 1100;
const RAD = Math.PI / 180;

function random(seed) {
  seed = Math.imul(seed ^ (seed >>> 16), 0x45d9f3b);
  seed = Math.imul(seed ^ (seed >>> 16), 0x45d9f3b);
  return ((seed ^ (seed >>> 16)) >>> 0) / 2 ** 32;
}

/** At most one tree per block, sampled only from cells with canopy. */
export function treeSamples(grid, tileX, tileY, step) {
  const points = [];
  const salt = Math.imul(tileX, 73856093) ^ Math.imul(tileY, 19349663);
  for (let y = 0; y < GRID; y += step) {
    for (let x = 0; x < GRID; x += step) {
      let best = -1, bestScore = -1;
      for (let row = y; row < Math.min(y + step, GRID); row++) {
        for (let col = x; col < Math.min(x + step, GRID); col++) {
          const i = row * GRID + col;
          if (grid[i] < 3) continue;
          const score = grid[i] * 0.20 + random(i ^ salt);
          if (score > bestScore) { best = i; bestScore = score; }
        }
      }
      if (best < 0) continue;
      const seed = best ^ salt;
      const u = (best % GRID + 0.5) / GRID;
      const v = (Math.floor(best / GRID) + 0.5) / GRID;
      points.push({ u, v, height: grid[best], seed });
    }
  }
  return points;
}

export function crownSamples(bytes, tileX, tileY, limit) {
  const points = [];
  const salt = Math.imul(tileX, 73856093) ^ Math.imul(tileY, 19349663);
  for (let i = 0; i + 2 < bytes.length; i += 3) {
    const col = bytes[i], row = bytes[i + 1], height = bytes[i + 2];
    points.push({ u: (col + 0.5) / 256, v: (row + 0.5) / 256, height, seed: (row * 256 + col) ^ salt });
  }
  if (points.length <= limit) return points;
  points.sort((a, b) => random(b.seed) - random(a.seed));
  return points.slice(0, limit);
}

function treeShape(conifer) {
  const faces = [];
  const ring = (n, z, radius, twist) => Array.from({ length: n }, (_, i) => {
    const angle = i * 2 * Math.PI / n + twist;
    return [Math.cos(angle) * radius, Math.sin(angle) * radius, z];
  });
  function shell(n, tiers, wood = false) {
    const rings = tiers.map(([z, radius, twist = 0]) => ring(n, z, radius, twist));
    for (let level = 1; level < rings.length; level++) {
      const last = rings[level - 1], next = rings[level];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const shade = 0.73 + 0.18 * Math.cos((i + 0.5) * 2 * Math.PI / n + 0.9) + level * 0.06;
        faces.push({ vertices: [last[i], last[j], next[i]], wood, shade });
        if (tiers[level][1]) faces.push({ vertices: [last[j], next[j], next[i]], wood, shade });
      }
    }
  }
  shell(3, [[-0.08, 0.019], [0.52, 0.014]], true);
  if (conifer) {
    shell(5, [[0.24, 0.035], [0.34, 0.21], [0.80, 0]]);
    shell(5, [[0.47, 0.025], [0.54, 0.16], [1, 0]]);
  } else {
    shell(6, [[0.32, 0.055], [0.52, 0.28], [0.77, 0.24, 0.15], [0.94, 0.13, 0.10], [1, 0]]);
  }
  return faces;
}
const SHAPES = [treeShape(false), treeShape(true)];
const COLORS = [[73, 112, 52], [50, 87, 62]];
const BARK = [87, 70, 48];

let appearance;
function treeAppearance() {
  return appearance ??= new Cesium.Appearance({
    vertexShaderSource: `
      in vec3 position3DHigh;
      in vec3 position3DLow;
      in vec4 treeColor;
      in float batchId;
      out vec3 v_treeColor;
      void main() {
        vec3 up = normalize(position3DHigh + position3DLow);
        float day = smoothstep(-0.10, 0.03, dot(up, normalize(czm_sunPositionWC)));
        v_treeColor = treeColor.rgb * mix(0.56, 1.0, day);
        gl_Position = czm_modelViewProjectionRelativeToEye * czm_computePosition();
      }`,
    fragmentShaderSource: `
      in vec3 v_treeColor;
      void main() { out_FragColor = vec4(v_treeColor, 1.0); }`,
    renderState: Cesium.Appearance.getDefaultRenderState(false, true),
    translucent: false,
    closed: true,
  });
}

function tileAt(lon, lat) {
  const r = Math.max(-85.05112878, Math.min(85.05112878, lat)) * RAD;
  const x = (lon + 180) / 360 * WORLD;
  const y = (1 - Math.asinh(Math.tan(r)) / Math.PI) * WORLD / 2;
  return [((x % WORLD) + WORLD) % WORLD, Math.max(0, Math.min(WORLD - 1e-6, y))];
}

async function treeMesh(globe, entry, points) {
  const capacity = points.length * Math.max(...SHAPES.map((shape) => shape.length)) * 3;
  const xyz = new Float64Array(capacity * 3), rgb = new Uint8Array(capacity * 4);
  const root = new Cesium.Cartesian3();
  const point = new Cesium.Cartographic();
  let vertex = 0;
  let missingGround = false;
  for (let i = 0; i < points.length; i++) {
    // Yield between chunks so camera input does not wait for a whole forest tile.
    if (i && i % 80 === 0) await new Promise((resolve) => requestAnimationFrame(resolve));
    if (entry.controller.signal.aborted) return null;
    const { u, v, height, seed } = points[i];
    point.longitude = ((entry.x + u) / WORLD * 2 - 1) * Math.PI;
    point.latitude = Math.atan(Math.sinh(Math.PI * (1 - 2 * (entry.y + v) / WORLD)));
    const ground = globe.getHeight(point);
    if (!Number.isFinite(ground)) { missingGround = true; continue; }
    const sinLon = Math.sin(point.longitude), cosLon = Math.cos(point.longitude);
    const sinLat = Math.sin(point.latitude), cosLat = Math.cos(point.latitude);
    const variant = Number(random(seed + 3) < (Math.abs(point.latitude) > 43 * RAD ? 0.70 : 0.18));
    const spin = random(seed + 4) * 2 * Math.PI;
    const c = Math.cos(spin), s = Math.sin(spin);
    const wide = 0.83 + random(seed + 5) * 0.36;
    const size = Math.min(55, height * (0.93 + random(seed + 6) * 0.22));
    const tint = 0.87 + random(seed + 7) * 0.28;
    point.height = ground;
    globe.ellipsoid.cartographicToCartesian(point, root);
    for (const { vertices, wood, shade } of SHAPES[variant]) {
      const color = wood ? BARK : COLORS[variant];
      for (const [x, y, z] of vertices) {
        const east = (x * c - y * s) * size * wide;
        const north = (y * c + x * s) * size * wide;
        const up = z * size;
        const rho = up * cosLat - north * sinLat;
        xyz[vertex * 3] = root.x + rho * cosLon - east * sinLon;
        xyz[vertex * 3 + 1] = root.y + rho * sinLon + east * cosLon;
        xyz[vertex * 3 + 2] = root.z + up * sinLat + north * cosLat;
        rgb[vertex * 4] = color[0] * shade * tint;
        rgb[vertex * 4 + 1] = color[1] * shade * tint;
        rgb[vertex * 4 + 2] = color[2] * shade * tint;
        rgb[vertex * 4 + 3] = 255;
        vertex++;
      }
    }
  }
  if (!vertex) return { missingGround };
  const positions = xyz.subarray(0, vertex * 3);
  return { missingGround, geometry: new Cesium.Geometry({
    attributes: {
      position: new Cesium.GeometryAttribute({
        componentDatatype: Cesium.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: positions,
      }),
      treeColor: new Cesium.GeometryAttribute({
        componentDatatype: Cesium.ComponentDatatype.UNSIGNED_BYTE, componentsPerAttribute: 4,
        normalize: true, values: rgb.subarray(0, vertex * 4),
      }),
    },
    primitiveType: Cesium.PrimitiveType.TRIANGLES,
    boundingSphere: Cesium.BoundingSphere.fromVertices(positions),
  }) };
}

export function createVegetation(earth, { api }) {
  const { scene, viewer, globe } = earth;
  const group = scene.primitives.add(new Cesium.PrimitiveCollection());
  const tiles = new Map();
  const tiling = new Cesium.WebMercatorTilingScheme();
  const step = { low: 6, medium: 4, high: 3 }[earth.budget.tier];
  const crownLimit = { low: 400, medium: 750, high: 1200 }[earth.budget.tier];
  let enabled = true, ready = false, active = 0, timer = 0;

  function visible() {
    if (!enabled || !ready || !globe.show) return false;
    const camera = viewer.camera.positionCartographic;
    if (camera.height > 1e4) return false;
    const aboveGround = camera.height - (globe.getHeight(camera) ?? 0);
    return aboveGround < (group.show ? RANGE + 200 : RANGE) && !earth.cityMeshInView();
  }

  function drop(key, entry) {
    entry.controller.abort();
    if (entry.primitive) group.remove(entry.primitive);
    tiles.delete(key);
  }

  async function build(entry) {
    active++;
    const detail = entry.detail;
    try {
      if (!entry.points || entry.pointsDetail !== detail) {
        const signal = AbortSignal.any([entry.controller.signal, AbortSignal.timeout(8000)]);
        const response = await fetch(`${api}/vegetation/${entry.x}/${entry.y}${detail ? "?detail=true" : ""}`, { signal });
        if (!response.ok) throw new Error("Canopy tile unavailable");
        const bytes = response.status === 204 ? new Uint8Array(0) : new Uint8Array(await response.arrayBuffer());
        if (entry.controller.signal.aborted || detail !== entry.detail) return;
        entry.points = response.headers.get("X-Canopy-Format") === "crowns" ? crownSamples(bytes, entry.x, entry.y, crownLimit)
          : bytes.length === GRID * GRID ? treeSamples(bytes, entry.x, entry.y, detail ? Math.max(2, step - 1) : step) : [];
        entry.pointsDetail = detail;
      }
      if (entry.controller.signal.aborted) return;
      if (!entry.points.length) {
        if (entry.primitive) group.remove(entry.primitive);
        entry.primitive = null;
        scene.requestRender();
        return;
      }
      const mesh = await treeMesh(globe, entry, entry.points);
      if (!mesh || entry.controller.signal.aborted || detail !== entry.detail) return;
      entry.retryGround = mesh.missingGround || !globe.tilesLoaded;
      if (!mesh.geometry) return;
      const old = entry.primitive;
      entry.primitive = group.add(new Cesium.Primitive({
        geometryInstances: new Cesium.GeometryInstance({ geometry: mesh.geometry }),
        appearance: treeAppearance(), asynchronous: false, allowPicking: false, compressVertices: false,
        shadows: Cesium.ShadowMode.DISABLED,
      }));
      if (old) group.remove(old);
      scene.requestRender();
    } catch {
      if (!entry.controller.signal.aborted) entry.retryAt = performance.now() + 15000;
    } finally {
      active--;
      entry.running = false;
      pump();
    }
  }

  function pump() {
    if (!group.show) return;
    for (const entry of tiles.values()) {
      if (active >= 2) return;
      if (!entry.pending || entry.running) continue;
      entry.running = true;
      entry.pending = false;
      void build(entry);
    }
  }

  function syncVisibility() {
    const show = visible();
    if (group.show === show) return;
    group.show = show;
    if (show) queue();
    else for (const [key, entry] of tiles) drop(key, entry);
  }

  function plan() {
    timer = 0;
    syncVisibility();
    if (!group.show) return;
    const { lon, lat } = earth.center();
    const [fx, fy] = tileAt(lon, lat);
    const cx = Math.floor(fx), cy = Math.floor(fy);
    const camera = viewer.camera.positionCartographic;
    const close = camera.height - (globe.getHeight(camera) ?? 0) < 450;
    const view = viewer.camera.computeViewRectangle(globe.ellipsoid);
    const wanted = new Map();
    const offsets = [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]];
    const distance = ([dx, dy]) => (cx + dx + 0.5 - fx) ** 2 + (cy + dy + 0.5 - fy) ** 2;
    for (const [dx, dy] of offsets.sort((a, b) => distance(a) - distance(b))) {
      const x = (cx + dx + WORLD) % WORLD, y = cy + dy;
      if (y < 0 || y >= WORLD) continue;
      if (view && (dx || dy) && !Cesium.Rectangle.intersection(view, tiling.tileXYToRectangle(x, y, ZOOM))) continue;
      wanted.set(`${x}/${y}`, { x, y, detail: close && wanted.size < (earth.budget.tier === "low" ? 1 : 3) });
    }
    for (const [key, entry] of tiles) if (!wanted.has(key)) drop(key, entry);
    for (const [key, coord] of wanted) {
      const entry = tiles.get(key);
      if (!entry) tiles.set(key, { ...coord, controller: new AbortController(), pending: true });
      else if (entry.detail !== coord.detail || (entry.retryAt && performance.now() >= entry.retryAt)) {
        entry.detail = coord.detail;
        entry.retryAt = 0;
        entry.pending = true;
      }
    }
    pump();
  }

  function queue() {
    if (!timer) timer = setTimeout(plan, 120);
  }
  function refineGround() {
    if (!group.show) return;
    for (const entry of tiles.values()) {
      if (!entry.retryGround || entry.running) continue;
      entry.retryGround = false;
      entry.pending = true;
    }
    pump();
  }

  group.show = false;
  viewer.camera.moveEnd.addEventListener(queue);
  earth.zoomSettled.addEventListener(queue);
  scene.postRender.addEventListener(syncVisibility);
  globe.tileLoadProgressEvent.addEventListener((remaining) => { if (!remaining) refineGround(); });
  globe.terrainProviderChanged.addEventListener(() => {
    for (const [key, entry] of tiles) drop(key, entry);
    queue();
  });
  earth.terrainReady.then(() => { ready = true; queue(); });
  return {
    get enabled() { return enabled; },
    get renderedTiles() {
      return [...tiles.values()].filter((entry) => entry.primitive?.ready).length;
    },
    setEnabled(on) { enabled = on; syncVisibility(); scene.requestRender(); },
  };
}
