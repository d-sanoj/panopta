// The 3D Earth: CesiumJS with real terrain, satellite imagery, sunlight, atmosphere and optional
// photorealistic 3D cities.
//
//   Terrain      Cesium World Terrain with a Cesium ion token, otherwise AWS Terrain Tiles (keyless,
//                pre-built, fast; see terrain.js), with Re:Earth Terrain as the fallback.
//   Imagery      Esri World Imagery by default (keyless), plus Sentinel-2 cloudless, OpenStreetMap and
//                NASA Blue Marble as alternatives. The imagery time machine adds dated layers on top.
//   3D cities    Google Photorealistic 3D Tiles through this server's proxy (GOOGLE_MAPS_API_KEY), or
//                through Cesium ion (CESIUM_ION_TOKEN); Cesium OSM Buildings with an ion token.

import * as Cesium from "../vendor/cesium/index.js";
import { TerrariumTerrainProvider, terrariumReachable } from "./terrain.js";
import { createFrameMonitor, deviceBudget, retryingResource } from "./robust.js";

const BUDGET = deviceBudget();

export { Cesium };

// Ground heights for a list of Cartographics, filled in place. "Most detailed" needs tile availability,
// which the keyless Terrarium terrain does not publish (it throws), so fall back to a fixed level, then
// to whatever terrain the globe has loaded. Never leaves a height unset.
// Real ground lies between the Dead Sea shore and Everest (sea floor is not modelled by the terrain).
// Anything outside comes from a tile that failed to decode (a blank Terrarium tile reads as tens of
// kilometres below sea level) and must not be trusted.
const plausible = (height) => Number.isFinite(height) && height > -500 && height < 9000;

export async function sampleGround(viewer, points, level = 13) {
  const clean = () => { for (const point of points) if (!plausible(point.height)) point.height = undefined; };
  const done = () => points.every((point) => plausible(point.height));
  try { await Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, points); if (done()) return points; } catch { /* next */ }
  clean();
  try { await Cesium.sampleTerrain(viewer.terrainProvider, level, points); if (done()) return points; } catch { /* next */ }
  clean();
  for (const point of points) {
    if (plausible(point.height)) continue;
    const loaded = viewer.scene.globe.getHeight(point);
    point.height = plausible(loaded) ? loaded : 0;
  }
  return points;
}

/** Ground height (metres above the ellipsoid) at a point: the loaded globe when it has the tile, else
 * the terrain service, else 0. Bounded in time so a slow terrain host never stalls a camera move. */
export async function groundHeight(viewer, lon, lat, wait = 2500) {
  const spot = Cesium.Cartographic.fromDegrees(lon, lat);
  const loaded = viewer.scene.globe.getHeight(spot);
  if (plausible(loaded)) return loaded;
  const sampled = sampleGround(viewer, [spot]).then(([point]) => point.height);
  const height = await Promise.race([sampled, new Promise((resolve) => setTimeout(() => resolve(null), wait))]);
  return plausible(height) ? height : 0;
}

const REEARTH_TERRAIN = "https://terrain.reearth.land/cesium-mesh/ellipsoid";

export const BASEMAPS = {
  esri: {
    name: "Satellite (seamless)",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    // Esri's tile info lists levels 0-23: Vantor (Maxar) metro imagery reaches ~7.5-30 cm a pixel in many
    // cities, where cars and rooftop units are sharp at 70 m. Capping at 19 stretched 60 cm pixels up to 16x
    // close up. Deeper than an area's real imagery, Esri answers its "no data" tile, discarded below.
    maximumLevel: 23,
    credit: "Esri, Maxar, Earthstar Geographics",
    // Past the deepest imagery an area has, Esri answers with a grey "Map data not yet available" tile
    // (always the same image). Tiles matching it are dropped, so the sharpest real level stays on screen.
    missingTile: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/19/0/0",
    // Esri stitches different satellites and seasons at different zooms, so a view mixing near and far
    // tiles shows rectangular patches that jump as tiles change level. Far and mid-distance tiles come
    // from one cloudless Sentinel-2 mosaic instead; Esri's sharp imagery takes over close up.
    far: "sentinel",
    nearFromLevel: 12,
  },
  esriraw: {
    name: "Esri only",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    // Esri's tile info lists levels 0-23: Vantor (Maxar) metro imagery reaches ~7.5-30 cm a pixel in many
    // cities, where cars and rooftop units are sharp at 70 m. Capping at 19 stretched 60 cm pixels up to 16x
    // close up. Deeper than an area's real imagery, Esri answers its "no data" tile, discarded below.
    maximumLevel: 23,
    credit: "Esri, Maxar, Earthstar Geographics",
    missingTile: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/19/0/0",
  },
  sentinel: {
    name: "Sentinel-2 cloudless",
    url: "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2023_3857/default/g/{z}/{y}/{x}.jpg",
    maximumLevel: 15,
    credit: "Sentinel-2 cloudless 2023 by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2023)",
  },
  osm: {
    name: "OpenStreetMap",
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    maximumLevel: 19,
    credit: "© OpenStreetMap contributors",
  },
  dark: {
    name: "Dark",
    url: "https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png",
    maximumLevel: 19,
    credit: "© OpenStreetMap contributors © CARTO",
  },
  bluemarble: {
    name: "NASA Blue Marble",
    url: "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg",
    maximumLevel: 8,
    credit: "NASA Blue Marble, NASA Earth Observatory",
  },
};

export function imageryProvider(spec) {
  const pixels = [];
  for (const x of [16, 64, 128, 192, 240]) for (const y of [16, 128, 240]) pixels.push(new Cesium.Cartesian2(x, y));
  return new Cesium.UrlTemplateImageryProvider({
    // Failed tiles are asked again with back-off (429s, 5xx, dropped connections) instead of leaving holes.
    url: typeof spec.url === "string" ? retryingResource(spec.url) : spec.url,
    maximumLevel: spec.maximumLevel,
    credit: new Cesium.Credit(spec.credit),
    tileDiscardPolicy: spec.missingTile
      ? new Cesium.DiscardMissingTileImagePolicy({ missingImageUrl: spec.missingTile, pixelsToCheck: pixels, disableCheckIfAllPixelsAreTransparent: true })
      : undefined,
  });
}

// The layers a basemap is drawn with, bottom first. A blended basemap draws the sharp imagery at every
// level, with the far mosaic over it up to `nearFromLevel - 1`. Both choices matter:
// - The sharp layer at every level means a close tile that is still loading shows its own (blurrier)
//   parent from the same source. When the sharp layer started at level 12, a loading tile showed the far
//   mosaic instead, whose colours differ (Lake Michigan is navy in Sentinel-2, teal in Esri), so zooming
//   through ~20 km flashed a patchwork of rectangles; before that it showed the bare globe.
// - The far mosaic on top far out hides Esri's mid-level patchwork of different satellites and seasons.
function basemapLayers(spec) {
  if (!spec.far) return [new Cesium.ImageryLayer(imageryProvider(spec))];
  return [
    new Cesium.ImageryLayer(imageryProvider(spec)),
    new Cesium.ImageryLayer(imageryProvider(BASEMAPS[spec.far]), { maximumTerrainLevel: spec.nearFromLevel - 1 }),
  ];
}

export async function createScene(container, config) {
  // Tile servers here speak HTTP/2, so many requests can share a connection: let more run at once.
  Cesium.RequestScheduler.maximumRequests = 120;
  Cesium.RequestScheduler.maximumRequestsPerServer = 36;
  if (config.cesium_ion_token) Cesium.Ion.defaultAccessToken = config.cesium_ion_token;
  else Cesium.Ion.defaultAccessToken = "";

  const viewer = new Cesium.Viewer(container, {
    baseLayer: false,
    animation: false,
    timeline: false,
    baseLayerPicker: false,
    geocoder: false,
    homeButton: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    fullscreenButton: false,
    infoBox: false,
    selectionIndicator: false,
    creditContainer: document.querySelector("#credits"),
    // Speed: no multisampling (FXAA instead), no order-independent translucency, and draw a frame only
    // when something changed: the camera moved, tiles arrived, or a layer asked (see the render governor).
    msaaSamples: 1,
    // The 2D button only tilts the camera; the scene never changes mode, so primitives need not keep
    // a second, flat-map copy of every vertex.
    scene3DOnly: true,
    useBrowserRecommendedResolution: false,
    orderIndependentTranslucency: false,
    requestRenderMode: true,
    maximumRenderTimeChange: Number.POSITIVE_INFINITY,
    targetFrameRate: 60,
    contextOptions: { webgl: { alpha: false, antialias: false, powerPreference: "high-performance", preserveDrawingBuffer: false } },
  });
  let baseLayers = basemapLayers(BASEMAPS.esri);
  baseLayers.forEach((layer, i) => viewer.imageryLayers.add(layer, i));
  viewer.clock.shouldAnimate = true;
  viewer.clock.currentTime = Cesium.JulianDate.now();
  viewer.clock.clockStep = Cesium.ClockStep.SYSTEM_CLOCK;

  const scene = viewer.scene;
  const globe = scene.globe;
  // Look: sunlight on the globe, a dynamic atmosphere, soft fog, HDR and a touch of bloom on lights.
  globe.enableLighting = true;
  globe.dynamicAtmosphereLighting = true;
  globe.dynamicAtmosphereLightingFromSun = true;
  globe.showGroundAtmosphere = true;
  globe.depthTestAgainstTerrain = true;
  globe.maximumScreenSpaceError = 2;
  // Tiles kept ready to draw after they leave the screen: coming back to them is instant (~60 ms).
  // Phones and small-memory devices keep fewer.
  globe.tileCacheSize = BUDGET.globeTiles;
  // Siblings off: preloading every off-screen neighbour roughly doubled the requests for a new view and
  // made the visible tiles wait behind them. Look-ahead below is aimed where the camera is going instead.
  globe.preloadSiblings = false;
  globe.preloadAncestors = true;
  globe.loadingDescendantLimit = 30;
  // More tile work per frame (Cesium's default is 5 ms) and more meshes built in parallel.
  if (globe._surface && "_loadQueueTimeSlice" in globe._surface) globe._surface._loadQueueTimeSlice = 20;
  Cesium.TerrainData.maximumAsynchronousTasks = 16;
  globe.baseColor = Cesium.Color.fromCssColorString("#0b1520");
  globe.atmosphereLightIntensity = 11;
  scene.highDynamicRange = false;
  scene.fog.enabled = true;
  scene.fog.density = 1.2e-4;
  scene.fog.minimumBrightness = 0.08;
  scene.skyAtmosphere.show = true;
  scene.light = new Cesium.SunLight();
  scene.postProcessStages.fxaa.enabled = true;
  const bloom = scene.postProcessStages.bloom;
  bloom.enabled = false;
  bloom.uniforms.glowOnly = false;
  bloom.uniforms.contrast = 119;
  bloom.uniforms.brightness = -0.25;
  bloom.uniforms.delta = 0.9;
  bloom.uniforms.sigma = 2.6;
  bloom.uniforms.stepSize = 1.2;
  const controller = scene.screenSpaceCameraController;
  controller.minimumZoomDistance = 20;
  // Far enough out that the Earth is a dot and every satellite out to geostationary orbit is in view.
  controller.maximumZoomDistance = 6e8;
  controller.enableCollisionDetection = true;
  controller.inertiaSpin = 0.86;
  controller.inertiaTranslate = 0.86;
  controller.inertiaZoom = 0.7;
  scene.camera.frustum.far = 2e9;
  // Device pixels, capped: a Retina screen at full 2x costs four times the pixels of 1x for little gain on a
  // moving globe, so 1.5x is the default (the Globe panel can raise it).
  viewer.resolutionScale = Math.min(1.5, window.devicePixelRatio || 1) / (window.devicePixelRatio || 1);
  // Hide Cesium's own credit lightbox styling; credits show in the status bar.
  viewer.cesiumWidget.creditContainer.classList.add("earth-credits");

  // Terrain: Cesium World Terrain with a token; otherwise AWS Terrain Tiles (pre-built, ~0.2 s a tile),
  // then Re:Earth (on-demand meshes, slow on a cache miss), flat if nothing answers.
  let terrainName = "Flat (no terrain service reachable)";
  try {
    if (config.cesium_ion_token) {
      viewer.terrainProvider = await Cesium.createWorldTerrainAsync({ requestVertexNormals: true, requestWaterMask: true });
      terrainName = "Cesium World Terrain";
    } else if (await terrariumReachable()) {
      viewer.terrainProvider = new TerrariumTerrainProvider({
        credit: '<a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">AWS Terrain Tiles</a> · SRTM, GMTED, NED, ETOPO1',
      });
      terrainName = "AWS Terrain Tiles";
    } else {
      viewer.terrainProvider = await Cesium.CesiumTerrainProvider.fromUrl(REEARTH_TERRAIN, {
        requestVertexNormals: true,
        requestWaterMask: true,
        credit: new Cesium.Credit('<a href="https://terrain.reearth.land/" target="_blank" rel="noopener">Re:Earth Terrain</a> · Mapterhorn · EGM2008', true),
      });
      terrainName = "Re:Earth Terrain";
    }
  } catch (error) {
    console.warn("Terrain unavailable, using a flat globe:", error);
  }

  let cityRequest = 0;
  let photoRequest = 0;
  let pendingPhoto;
  const earth = {
    viewer, scene, globe, config, terrainName,
    basemapId: "esri",
    photoreal: null, // Cesium3DTileset when on
    cityMesh: null,
    cityMeshId: "",
    osmBuildings: null,
    setBasemap(id) {
      const spec = BASEMAPS[id];
      if (!spec) return;
      const layers = viewer.imageryLayers;
      const next = basemapLayers(spec);
      next.forEach((layer, i) => layers.add(layer, i));
      for (const layer of baseLayers) layers.remove(layer, true);
      baseLayers = next;
      earth.basemapId = id;
    },
    setBloom(on) { bloom.enabled = on; },
    // Sunlight shows day and night from orbit; close to the ground it would hide the imagery at night,
    // so below ~300 km it turns off unless "night shading close up" is on.
    lighting: true,
    nightClose: false,
    setLighting(on) { earth.lighting = on; applyLighting(); },
    setNightClose(on) { earth.nightClose = on; applyLighting(); },
    // Which photoreal source this server can offer: "google" (proxied key), "ion" (Cesium ion), or null.
    photorealSource: config.photorealistic === "google" ? "google" : config.cesium_ion_token ? "ion" : null,
    async setPhotoreal(on) {
      const request = ++photoRequest;
      if (!on) {
        if (earth.photoreal) earth.photoreal.show = false;
        globe.show = true;
        return false;
      }
      if (!earth.photorealSource) return false;
      cityRequest++;
      if (!earth.photoreal) {
        // Streaming as God's Eye View does it: Cesium loads a fly-to's destination while the camera is
        // still in the air, sharpens the centre of the screen first and settles for less detail far away,
        // with a cache big enough that coming back to a place is instant.
        const lowMemory = BUDGET.tier !== "high";
        const streaming = {
          preloadFlightDestinations: true,
          foveatedScreenSpaceError: true,
          foveatedConeSize: 0.35,
          foveatedTimeDelay: 0.15,
          dynamicScreenSpaceError: true,
          maximumScreenSpaceError: 8,
          cacheBytes: BUDGET.photorealMB * 1024 * 1024,
          maximumCacheOverflowBytes: (lowMemory ? 128 : 1024) * 1024 * 1024,
          showCreditsOnScreen: true,
        };
        pendingPhoto ??= (async () => {
          const tileset = config.google_browser_key
            ? await Cesium.createGooglePhotorealistic3DTileset({ key: config.google_browser_key, onlyUsingWithGoogleGeocoder: true }, streaming)
            : earth.photorealSource === "google"
              ? await Cesium.Cesium3DTileset.fromUrl(new URL("/v1/3dtiles/root.json", location.href).href, streaming)
              : await Cesium.createGooglePhotorealistic3DTileset({ onlyUsingWithGoogleGeocoder: true }, streaming);
          tileset.show = false;
          earth.photoreal = scene.primitives.add(tileset);
        })().finally(() => { pendingPhoto = null; });
        await pendingPhoto;
      }
      if (request !== photoRequest) return Boolean(earth.photoreal?.show);
      await earth.setCityMesh("");
      if (request !== photoRequest) return Boolean(earth.photoreal?.show);
      earth.photoreal.show = true;
      // The tiles carry their own ground, so the terrain globe would only z-fight underneath.
      globe.show = false;
      return true;
    },
    async setCityMesh(id, { fly = false } = {}) {
      const request = ++cityRequest;
      const entry = config.city_meshes?.find((item) => item.id === id);
      if (!entry) {
        if (earth.cityMesh) scene.primitives.remove(earth.cityMesh);
        earth.cityMesh = null;
        earth.cityMeshId = "";
        scene.requestRender();
        return false;
      }
      photoRequest++;
      if (earth.cityMeshId !== id) {
        const tileset = await Cesium.Cesium3DTileset.fromUrl(entry.tileset, {
          credit: new Cesium.Credit(`<a href="${entry.terms}" target="_blank" rel="noopener">${entry.attribution}</a>`, true),
          preloadFlightDestinations: true,
          // These aerial textures already contain lighting. Relighting them at night obscures the buildings.
          lightColor: new Cesium.Cartesian3(1, 1, 1),
          maximumScreenSpaceError: 4,
          cacheBytes: BUDGET.cityMeshMB * 1024 * 1024,
          maximumCacheOverflowBytes: (BUDGET.cityMeshMB / 3) * 1024 * 1024,
        });
        if (request !== cityRequest) { tileset.destroy(); return false; }
        await earth.setPhotoreal(false);
        if (request !== cityRequest) { tileset.destroy(); return false; }
        if (earth.cityMesh) scene.primitives.remove(earth.cityMesh);
        earth.cityMesh = scene.primitives.add(tileset);
        earth.cityMeshId = id;
      }
      if (fly) earth.flyTo({ lon: entry.longitude, lat: entry.latitude, range: entry.range_m, heading: entry.bearing, pitch: -36 });
      scene.requestRender();
      return true;
    },
    cityMeshInView() {
      const entry = config.city_meshes?.find((item) => item.id === earth.cityMeshId);
      if (!entry) return false;
      const { lat, lon } = earth.center();
      return Math.abs(lat - entry.latitude) < 0.32 && Math.abs(lon - entry.longitude) < 0.38;
    },
    async setOsmBuildings(on) {
      if (!config.cesium_ion_token) return false;
      if (on && !earth.osmBuildings) {
        earth.osmBuildings = await Cesium.createOsmBuildingsAsync();
        scene.primitives.add(earth.osmBuildings);
      }
      if (earth.osmBuildings) earth.osmBuildings.show = on;
      return on;
    },
    // Camera center on the ground (or the point below the screen center), as lon/lat degrees.
    center() {
      const canvas = scene.canvas;
      const ray = viewer.camera.getPickRay(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2));
      const hit = ray && globe.pick(ray, scene);
      const point = hit ? Cesium.Cartographic.fromCartesian(hit) : viewer.camera.positionCartographic;
      return { lon: Cesium.Math.toDegrees(point.longitude), lat: Cesium.Math.toDegrees(point.latitude) };
    },
    cameraHeight() { return viewer.camera.positionCartographic.height; },
    // Rough equivalent of a web-map zoom level from the camera height, for layers that are tuned to zooms.
    zoom() {
      const height = Math.max(1, viewer.camera.positionCartographic.height);
      return Math.max(0, Math.min(22, Math.log2(40075016.686 / (height * 1.2)) - 1));
    },
    async flyTo({ lon, lat, height = 15000, heading = 0, pitch = -45, duration = 2.2, range }) {
      if (range) {
        // Aim at the ground, not sea level: in a high city (Hyderabad is ~500 m up) a short range
        // measured from sea level would put the camera inside the terrain.
        const ground = range < 2e5 ? await groundHeight(viewer, lon, lat) : 0;
        viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(lon, lat, ground), 10), {
          offset: new Cesium.HeadingPitchRange(Cesium.Math.toRadians(heading), Cesium.Math.toRadians(pitch), range),
          duration,
        });
        return;
      }
      viewer.camera.flyTo({
        destination: Cesium.Cartesian3.fromDegrees(lon, lat, height),
        orientation: { heading: Cesium.Math.toRadians(heading), pitch: Cesium.Math.toRadians(pitch), roll: 0 },
        duration,
      });
    },
  };
  function applyLighting() {
    const on = earth.lighting && (earth.nightClose || viewer.camera.positionCartographic.height > 3e5);
    if (globe.enableLighting !== on) {
      globe.enableLighting = on;
      globe.dynamicAtmosphereLighting = on;
    }
  }
  viewer.camera.changed.addEventListener(applyLighting);
  applyLighting();
  earth.governor = createGovernor(viewer);
  earth.budget = BUDGET;
  earth.frames = createFrameMonitor(earth);
  earth.prefetch = createPrefetch(earth);
  return earth;
}


// --- Render governor ----------------------------------------------------------------------------
// The scene draws only on request. Cesium requests a frame itself for camera moves and arriving tiles;
// moving data asks here for a pace: each holder names the frames per second it needs (aircraft a few
// per second from afar, 30 up close, every frame while following one). The loop runs at the highest
// pace any holder asks for, and stops entirely when the tab is hidden.
function createGovernor(viewer) {
  const holders = new Map(); // owner → fps
  let timer = null, rate = 0, raf = 0, burstTimer = 0;
  const scene = viewer.scene;
  function schedule() {
    const want = document.hidden ? 0 : Math.max(0, ...holders.values());
    if (want === rate) return;
    rate = want;
    clearInterval(timer); timer = null;
    cancelAnimationFrame(raf); raf = 0;
    if (!rate) return;
    if (rate >= 60) {
      const loop = () => { scene.requestRender(); raf = requestAnimationFrame(loop); };
      raf = requestAnimationFrame(loop);
    } else {
      timer = setInterval(() => scene.requestRender(), 1000 / rate);
    }
  }
  document.addEventListener("visibilitychange", schedule);
  return {
    hold(owner, fps) { if (fps > 0) holders.set(owner, fps); else holders.delete(owner); schedule(); },
    release(owner) { holders.delete(owner); schedule(); },
    get rate() { return rate; },
    kick() { scene.requestRender(); },
    // Draw at 30 fps for a moment: after a click, a drag on a slider, or anything loading in.
    burst(ms = 1200) {
      holders.set("burst", 30);
      schedule();
      clearTimeout(burstTimer);
      burstTimer = setTimeout(() => { holders.delete("burst"); schedule(); }, ms);
    },
  };
}


// --- Look-ahead ---------------------------------------------------------------------------------
// Tiles for where the camera is about to be: the destination of a fly-to the moment it starts, the view
// a zoom is easing towards, and one step closer once the view has settled. A grid of sight lines from
// that future camera finds the ground it will see and how far away each part is, which gives the tile
// level Cesium will draw there. Terrain and imagery for those tiles load together, ahead of Cesium
// (which only asks for a tile's imagery after its terrain has arrived): terrain into the decoded cache,
// imagery into the browser's HTTP cache.
function createPrefetch(earth) {
  const { viewer, globe, scene } = earth;
  const camera = viewer.camera;
  const ellipsoid = Cesium.Ellipsoid.WGS84;
  const ghost = new Cesium.Camera(scene);
  const seen = new Set();
  const R = 6371000;
  const COLS = 10, ROWS = 8;

  // Roughly the tile level Cesium draws for ground this far from the camera.
  const levelFor = (distance) => Math.max(1, Math.min(18, Math.round(Math.log2((Math.PI * R) / Math.max(30, distance)) + 1.3)));

  // Only plain {z}/{x}/{y} tile URLs; WMS overlays (bbox templates, servers without CORS) are left to Cesium.
  const warmable = (provider) => provider instanceof Cesium.UrlTemplateImageryProvider && typeof provider.url === "string"
    && provider.url.includes("{z}") && !/\{(?![zxy]\})[^}]*\}/.test(provider.url);

  function warmImagery(lon, lat, level) {
    const layers = viewer.imageryLayers;
    for (let i = 0; i < layers.length; i++) {
      const layer = layers.get(i);
      if (!layer.show || level < (layer._minimumTerrainLevel ?? 0) || level > (layer._maximumTerrainLevel ?? 99)) continue;
      const provider = layer.imageryProvider;
      if (!warmable(provider)) continue;
      const z = Math.min(level + 1, provider.maximumLevel ?? 19);
      const n = 2 ** z;
      const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
      const cx = Math.floor(((lon + 180) / 360) * n);
      const cy = Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = ((cx + dx) % n + n) % n, y = cy + dy;
        if (y < 0 || y >= n) continue;
        const url = provider.url.replace("{z}", z).replace("{x}", x).replace("{y}", y);
        if (seen.has(url)) continue;
        seen.add(url);
        if (seen.size > 6000) seen.clear();
        fetch(url, { mode: "cors", credentials: "omit", priority: "high" }).then((r) => r.blob()).catch(() => {});
      }
    }
  }
  function warmPoint(lon, lat, level) {
    const levels = level > 2 ? [level - 1, level] : [level];
    viewer.terrainProvider.warm?.(lon, lat, levels, 1);
    for (const l of levels) warmImagery(lon, lat, l);
  }

  // Warm everything a camera at `position` looking (heading, pitch) will see.
  function warmView(position, heading, pitch) {
    if (!globe.show || !position) return;
    ghost.frustum = camera.frustum.clone();
    ghost.setView({ destination: position, orientation: { heading, pitch, roll: 0 } });
    const w = scene.canvas.clientWidth, h = scene.canvas.clientHeight;
    const pt = new Cesium.Cartesian2();
    // Nearest ground first: that is what the eye is on, and what Cesium wants sharpest.
    const hits = [];
    for (let r = ROWS - 1; r >= 0; r--) for (let c = 0; c < COLS; c++) {
      pt.x = ((c + 0.5) / COLS) * w;
      pt.y = ((r + 0.5) / ROWS) * h;
      const ray = ghost.getPickRay(pt);
      const hit = ray && Cesium.IntersectionTests.rayEllipsoid(ray, ellipsoid);
      if (!hit) continue;
      const point = Cesium.Ray.getPoint(ray, hit.start);
      const carto = ellipsoid.cartesianToCartographic(point);
      if (carto) hits.push([hit.start, carto]);
    }
    hits.sort((a, b) => a[0] - b[0]);
    for (const [distance, carto] of hits) warmPoint(Cesium.Math.toDegrees(carto.longitude), Cesium.Math.toDegrees(carto.latitude), levelFor(distance));
  }
  // A point and height (no orientation): looking straight down.
  function prefetch(lon, lat, height) {
    warmView(Cesium.Cartesian3.fromDegrees(lon, lat, height), 0, -Math.PI / 2);
  }

  // Fly-tos: warm the destination view as the flight starts.
  const flyTo = camera.flyTo.bind(camera);
  camera.flyTo = (options) => {
    try {
      let d = options && options.destination;
      if (d instanceof Cesium.Rectangle) d = camera.getRectangleCameraCoordinates(d);
      const o = options.orientation || {};
      let heading = o.heading ?? camera.heading, pitch = o.pitch ?? -Math.PI / 2;
      if (o.direction && o.up) { heading = camera.heading; pitch = -Math.PI / 2; }
      warmView(d, heading, pitch);
    } catch { /* never block a flight */ }
    return flyTo(options);
  };
  const flyToSphere = camera.flyToBoundingSphere.bind(camera);
  camera.flyToBoundingSphere = (sphere, options = {}) => {
    try {
      const off = options.offset || new Cesium.HeadingPitchRange(camera.heading, -Math.PI / 4, sphere.radius * 3);
      const range = off.range || sphere.radius * 3;
      const enu = Cesium.Transforms.eastNorthUpToFixedFrame(sphere.center);
      // Camera sits `range` back from the centre, opposite its looking direction.
      const ch = Math.cos(off.pitch), local = new Cesium.Cartesian3(-Math.sin(off.heading) * ch * range, -Math.cos(off.heading) * ch * range, -Math.sin(off.pitch) * range);
      warmView(Cesium.Matrix4.multiplyByPoint(enu, local, new Cesium.Cartesian3()), off.heading, off.pitch);
    } catch { /* never block a flight */ }
    return flyToSphere(sphere, options);
  };

  // --- The area around the view ------------------------------------------------------------------
  // Once the view has settled, the ground around it loads in the background out to AREA_KM, finest
  // near the centre and coarser outwards, as the globe itself draws distance: at each level down,
  // a square of tiles a few tiles across, so every level doubles the radius. Panning, turning and
  // zooming nearby then draw from the cache. Requests are low priority, a few at a time, and stop the
  // moment the camera moves again (it restarts around wherever the camera settles next).
  const AREA_KM = 100;
  const RING = 3; // terrain tiles each side of the centre at each level
  const PARALLEL = 24;
  const done = new Set();
  let queue = [], active = 0, generation = 0;
  const merc = (lon, lat, z) => {
    const n = 2 ** z, s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
    return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
  };
  function pump() {
    while (active < PARALLEL && queue.length) {
      const url = queue.shift();
      if (done.has(url)) continue;
      done.add(url);
      if (done.size > 30000) done.clear();
      active++;
      const gen = generation;
      fetch(url, { mode: "cors", credentials: "omit", priority: "low" })
        .then((r) => r.blob())
        .catch(() => { if (gen === generation) done.delete(url); })
        .finally(() => { active--; if (gen === generation) pump(); });
    }
  }
  function warmArea(lon, lat, height) {
    const terrain = viewer.terrainProvider;
    const urls = [];
    const top = levelFor(Math.max(height, 200));
    const kmPerTile = (z) => (40075 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;
    for (let level = top; level >= 2; level--) {
      // Terrain: Web Mercator zoom = level (capped where the data stops; finer levels reuse it).
      if (terrain.urlFor && level <= terrain.maximumLevel) {
        const [cx, cy] = merc(lon, lat, level).map(Math.floor);
        const n = 2 ** level;
        const ring = [];
        for (let dy = -RING; dy <= RING; dy++) for (let dx = -RING; dx <= RING; dx++) {
          const y = cy + dy;
          if (y >= 0 && y < n) ring.push([Math.max(Math.abs(dx), Math.abs(dy)), terrain.urlFor(level, ((cx + dx) % n + n) % n, y)]);
        }
        ring.sort((a, b) => a[0] - b[0]).forEach(([, u]) => urls.push(u));
      }
      // Imagery: the layer that draws at this level, one zoom finer, over the same ground.
      const layers = viewer.imageryLayers;
      for (let i = 0; i < layers.length; i++) {
        const layer = layers.get(i);
        if (!layer.show || level < (layer._minimumTerrainLevel ?? 0) || level > (layer._maximumTerrainLevel ?? 99)) continue;
        const provider = layer.imageryProvider;
        if (!warmable(provider)) continue;
        const z = Math.min(level + 1, provider.maximumLevel ?? 19);
        const [cx, cy] = merc(lon, lat, z).map(Math.floor);
        const n = 2 ** z, r = RING * 2;
        const ring = [];
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
          const y = cy + dy;
          if (y >= 0 && y < n) ring.push([Math.max(Math.abs(dx), Math.abs(dy)), provider.url.replace("{z}", z).replace("{x}", ((cx + dx) % n + n) % n).replace("{y}", y)]);
        }
        ring.sort((a, b) => a[0] - b[0]).forEach(([, u]) => urls.push(u));
      }
      if (kmPerTile(level) * RING >= AREA_KM) break;
    }
    generation++;
    queue = urls.filter((u) => !done.has(u) && !seen.has(u));
    pump();
  }
  function stopArea() {
    // Drop what hasn't started; requests already under way finish into the cache.
    generation++;
    queue = [];
  }

  // Settled: warm the view one zoom step closer (the next zoom in), then the area around it.
  let idleTimer = 0;
  const settle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!globe.tilesLoaded) return settle();
      if (!globe.show || earth.cameraHeight() > 2e7 || !Cesium.Matrix4.equals(camera.transform, Cesium.Matrix4.IDENTITY)) return;
      const canvas = scene.canvas;
      const ray = camera.getPickRay(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2));
      const target = ray && globe.pick(ray, scene);
      if (!target) return;
      const closer = Cesium.Cartesian3.lerp(camera.positionWC, target, 0.7, new Cesium.Cartesian3());
      warmView(closer, camera.heading, camera.pitch);
      const c = Cesium.Cartographic.fromCartesian(target);
      warmArea(Cesium.Math.toDegrees(c.longitude), Cesium.Math.toDegrees(c.latitude), Cesium.Cartesian3.distance(camera.positionWC, target));
    }, 350);
  };
  camera.moveEnd.addEventListener(settle);
  camera.moveStart.addEventListener(stopArea);

  // Exposed for the benchmark and the status line: how many area tiles are still waiting.
  const areaPending = () => queue.length + active;

  return { prefetch, warmView, areaPending };
}
