// Regional terrain masks, plus shoreline-accurate animated shading on the globe.
import { readLayers } from "../city-mvt.js";
import { getJSON } from "./net.js";
const OPEN_WATER = Uint8Array.of(255);
const DRY_LAND = Uint8Array.of(0);
const MASK_SIZE = 64;
const DEGREES = 180 / Math.PI;

export function decodeWaterMask(buffer) {
  const [width, height] = new Uint32Array(buffer, 0, 2);
  const rows = new Uint32Array(buffer, 8, height + 1);
  const edges = new Uint16Array(buffer, 8 + 4 * rows.length);
  if (!width || !height || rows[height] !== edges.length) throw new Error("Invalid water mask");
  const xOf = (longitude) => (longitude * DEGREES + 180) * width / 360;
  const yOf = (latitude) => (90 - latitude * DEGREES) * height / 180;

  function edgeAfter(row, column) {
    let lo = rows[row], hi = rows[row + 1];
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (edges[mid] <= column) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  return ({ west, east, south, north }) => {
    const x0 = xOf(west), x1 = xOf(east), y0 = yOf(north), y1 = yOf(south);
    const left = Math.max(0, Math.min(width - 1, Math.floor(x0)));
    const right = Math.max(left, Math.min(width - 1, Math.ceil(x1) - 1));
    const top = Math.max(0, Math.min(height - 1, Math.floor(y0)));
    const bottom = Math.max(top, Math.min(height - 1, Math.ceil(y1) - 1));
    let uniform;
    for (let row = top; row <= bottom; row++) {
      const next = edgeAfter(row, left);
      const water = (next - rows[row]) & 1;
      uniform ??= water;
      if (water !== uniform || (next < rows[row + 1] && edges[next] <= right)) {
        uniform = undefined;
        break;
      }
    }
    // An explicit dry mask prevents Cesium from inheriting a coarser coastal mask.
    if (uniform !== undefined) return uniform ? OPEN_WATER : DRY_LAND;

    const mask = new Uint8Array(MASK_SIZE * MASK_SIZE);
    const sx = (x1 - x0) / MASK_SIZE, sy = (y1 - y0) / MASK_SIZE;
    let wet = 0;
    for (let y = 0; y < MASK_SIZE; y++) {
      const row = Math.min(bottom, Math.max(top, Math.floor(y0 + (y + 0.5) * sy)));
      let next = edgeAfter(row, left);
      const end = rows[row + 1];
      for (let x = 0; x < MASK_SIZE; x++) {
        const column = Math.floor(x0 + (x + 0.5) * sx);
        while (next < end && edges[next] <= column) next++;
        const water = (next - rows[row]) & 1;
        wet += water;
        mask[y * MASK_SIZE + x] = water * 255;
      }
    }
    return wet === 0 ? DRY_LAND : wet === mask.length ? OPEN_WATER : mask;
  };
}

let loading;
export function loadWaterMasks() {
  loading ??= fetch(new URL("./data/water-mask.bin.gz", import.meta.url), { signal: AbortSignal.timeout(2000) })
    .then(async (response) => {
      if (!response.ok) throw new Error("Water mask is unavailable");
      const bytes = response.body.pipeThrough(new DecompressionStream("gzip"));
      return decodeWaterMask(await new Response(bytes).arrayBuffer());
    })
    .catch(() => { loading = undefined; return undefined; });
  return loading;
}

const DETAIL_HEIGHT = 4500;
const VECTOR_ZOOM = 14;
const WORLD = 2 ** VECTOR_ZOOM;
const ATLAS_TILES = 3;
const WATER_TAGS = new Set(["class"]);
const WATER_SHADER = `
czm_material czm_getMaterial(czm_materialInput materialInput)
{
    czm_material m = czm_getDefaultMaterial(materialInput);
    m.alpha = 0.0;
    if (waveStrength == 0.0) return m;

    float mask = 0.0;
    vec3 world = (czm_inverseView * vec4(-materialInput.positionToEyeEC, 1.0)).xyz;
    vec3 normal = normalize(world * czm_ellipsoidInverseRadii * czm_ellipsoidInverseRadii);
    vec2 geo = vec2(atan(normal.y, normal.x), asin(clamp(normal.z, -1.0, 1.0)));
    if (useShorelines > 0.5) {
        float lat = clamp(geo.y, -1.4844, 1.4844);
        vec2 tile = vec2(0.5 + geo.x / czm_twoPi,
            0.5 - log(tan(czm_piOverFour + lat * 0.5)) / czm_twoPi) * 16384.0;
        vec2 offset = vec2(mod(tile.x - atlasOrigin.x, 16384.0), tile.y - atlasOrigin.y);
        if (offset.x < 3.0 && offset.y >= 0.0 && offset.y < 3.0) {
            vec2 uv = vec2(offset.x, 3.0 - offset.y) / 3.0;
            mask = smoothstep(0.30, 0.92, texture(shorelineMask, uv).r);
        }
    } else {
        #ifdef HAS_WATER_MASK
            mask = materialInput.waterMask;
        #endif
    }
    if (mask < 0.01) return m;

    // Subtle ripples blend with the existing satellite colour, without a bright specular sheet.
    vec2 p = geo * 6371000.0;
    float ripple = sin(dot(p, vec2(0.13, 0.26)) + waveTime * 1.1);
    float detail = sin(dot(p, vec2(-0.33, 0.09)) - waveTime * 1.6);
    float swell = sin(dot(p, vec2(0.033, -0.068)) + waveTime * 0.48);
    float light = 0.5 + 0.22 * ripple + 0.13 * detail + 0.12 * swell;
    m.diffuse = vec3(0.080, 0.14, 0.17) + light * vec3(0.20, 0.23, 0.22);
    float distanceFade = 1.0 - smoothstep(3000.0, 120000.0, length(materialInput.positionToEyeEC));
    m.alpha = mask * distanceFade * waveStrength * (0.20 + light * 0.80);
    return m;
}
`;

function mapTile(lon, lat) {
  const r = Math.max(-85.05112878, Math.min(85.05112878, lat)) / DEGREES;
  return [Math.floor((lon + 180) / 360 * WORLD), Math.floor((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * WORLD)];
}

export function drawShorelineTile(context, layer, left, top, size) {
  if (!layer?.features.length) return;
  context.save();
  context.beginPath();
  context.rect(left, top, size, size);
  context.clip();
  const scale = size / layer.extent;
  for (const { rings, properties } of layer.features) {
    if (properties.class === "swimming_pool") continue;
    context.beginPath();
    for (const ring of rings) {
      context.moveTo(left + ring[0] * scale, top + ring[1] * scale);
      for (let i = 2; i < ring.length; i += 2) context.lineTo(left + ring[i] * scale, top + ring[i + 1] * scale);
      context.closePath();
    }
    context.fill("evenodd");
  }
  context.restore();
}

export function animateWater(earth, Cesium) {
  const { scene, globe, governor, budget, viewer, config } = earth;
  globe.showWaterEffect = false;
  const size = budget.tier === "low" ? 256 : 512;
  const atlasSize = size * ATLAS_TILES;
  const canvas = new OffscreenCanvas(atlasSize, atlasSize);
  const ctx = canvas.getContext("2d");
  const tiling = new Cesium.WebMercatorTilingScheme();
  const origin = new Cesium.Cartesian2();
  const material = new Cesium.Material({ fabric: {
    type: "PanoptaSurfaceRipples",
    uniforms: { shorelineMask: Cesium.Material.DefaultImageId, atlasOrigin: origin, useShorelines: 1, waveTime: 0, waveStrength: 0 },
    source: WATER_SHADER,
  } });
  globe.material = material;
  const uniforms = material.uniforms;
  const started = performance.now();
  const cache = new Map();
  let pending, tileJson, key, atlasReady = false, texture;
  let nearby = false, terrainReady = false;
  earth.terrainReady.then(() => { terrainReady = true; scene.requestRender(); });

  function detailView() {
    if (!terrainReady || !globe.show || earth.seafloor) return false;
    const camera = scene.camera.positionCartographic;
    return camera.height < DETAIL_HEIGHT ||
      (camera.height < DETAIL_HEIGHT + 9000 && camera.height - (globe.getHeight(camera) ?? 0) < DETAIL_HEIGHT);
  }

  async function waterPolygons(x, y, signal) {
    const tileKey = `${x}/${y}`;
    if (cache.has(tileKey)) return cache.get(tileKey);
    tileJson ??= getJSON(config.street_tiles_url, { signal: AbortSignal.timeout(4000) })
      .catch((error) => { tileJson = undefined; throw error; });
    const template = (await tileJson).tiles[0];
    const url = template.replace("{z}", VECTOR_ZOOM).replace("{x}", x).replace("{y}", y);
    const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) });
    if (!response.ok) throw new Error("Water tile unavailable");
    const layer = readLayers(new Uint8Array(await response.arrayBuffer()), ["water"], 3, WATER_TAGS).water;
    if (signal.aborted) return undefined;
    cache.set(tileKey, layer);
    if (cache.size > 36) cache.delete(cache.keys().next().value);
    return layer;
  }

  async function plan(force = false) {
    if (!detailView()) return;
    const { lon, lat } = earth.center();
    const [x, y] = mapTile(lon, lat);
    const left = x - 1;
    const top = Math.max(0, Math.min(WORLD - ATLAS_TILES, y - 1));
    const nextKey = `${left}/${top}`;
    if (!force && key === nextKey) return;
    key = nextKey;
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const { signal } = controller;
    const ocean = await loadWaterMasks();
    if (signal.aborted) return;
    const jobs = [];
    for (let row = 0; row < ATLAS_TILES; row++) {
      for (let col = 0; col < ATLAS_TILES; col++) {
        const tx = (left + col + WORLD) % WORLD, ty = top + row;
        const rectangle = tiling.tileXYToRectangle(tx, ty, VECTOR_ZOOM);
        const margin = 0.0003;
        const openOcean = ocean?.({
          west: rectangle.west - margin, east: rectangle.east + margin,
          south: rectangle.south - margin, north: rectangle.north + margin,
        }) === OPEN_WATER;
        const data = openOcean ? Promise.resolve(true) : waterPolygons(tx, ty, signal).catch(() => undefined);
        jobs.push(data.then((layer) => ({ layer, col, row })));
      }
    }
    const tiles = await Promise.all(jobs);
    if (signal.aborted || !detailView()) return;
    ctx.fillStyle = "black";
    ctx.fillRect(0, 0, atlasSize, atlasSize);
    ctx.fillStyle = "white";
    let atlasWet = false;
    for (const { layer, col, row } of tiles) {
      if (layer === true) ctx.fillRect(col * size, row * size, size, size);
      else drawShorelineTile(ctx, layer, col * size, row * size, size);
      atlasWet ||= layer === true || Boolean(layer?.features.some((feature) => feature.properties.class !== "swimming_pool"));
    }
    if (atlasWet) {
      if (!texture) {
        texture = new Cesium.Texture({ context: scene.context, source: canvas });
        uniforms.shorelineMask = texture;
      } else texture.copyFrom({ source: canvas });
    }
    origin.x = (left + WORLD) % WORLD;
    origin.y = top;
    atlasReady = atlasWet;
    scene.requestRender();
  }

  scene.preRender.addEventListener(() => {
    const close = detailView();
    if (close !== nearby) {
      nearby = close;
      if (close) void plan(true);
      else { pending?.abort(); atlasReady = false; }
    }
    const height = scene.camera.positionCartographic.height;
    const nativeWet = !close && globe._surface?._tilesToRender?.some((tile) => tile.data?.waterMaskTexture);
    const visible = globe.show && !earth.seafloor && height < 120000 && (close ? atlasReady : nativeWet);
    uniforms.useShorelines = close ? 1 : 0;
    uniforms.waveStrength = visible ? (close ? 0.22 : 0.095) : 0;
    if (visible) uniforms.waveTime = ((performance.now() - started) / 1000) % 300;
    governor.hold("water", visible ? (height < 70000 && budget.tier !== "low" ? 18 : 10) : 0);
  });
  viewer.camera.moveEnd.addEventListener(() => void plan());
  earth.zoomSettled.addEventListener(() => void plan());
}
