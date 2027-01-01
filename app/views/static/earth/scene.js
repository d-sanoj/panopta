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
import { createFrameMonitor, deviceBudget, farMosaicAlpha, isFlatGray, retryingResource, soonest } from "./robust.js";
import { NATIONAL_HEIGHT, meshCovers, modelHealth } from "./coverage.js";
import { followHorizon } from "./farside.js";
import { streetProvider } from "./street-map.js";
import { streetReliefProvider } from "./street-relief.js";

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

/** Ground height (metres above the ellipsoid) at a point, for aiming a camera: { height, exact }. `height` comes soon:
 * the loaded globe's when it has the tile, else the detailed terrain within `wait` ms, else whichever of a wide, coarse
 * tile and the detailed one arrives first, and 0 only when neither does within `most` ms. `exact` is the detailed
 * height when it arrives, or null. */
export function groundHeight(viewer, lon, lat, wait = 260, most = 2500) {
  const at = () => Cesium.Cartographic.fromDegrees(lon, lat);
  const loaded = viewer.scene.globe.getHeight(at());
  const sample = async (level) => {
    try {
      const [{ height }] = await Cesium.sampleTerrain(viewer.terrainProvider, level, [at()]);
      return plausible(height) ? height : null;
    } catch { return null; }
  };
  const exact = sample(13);
  return { exact, height: plausible(loaded) ? Promise.resolve(loaded) : soonest(exact, () => sample(8), wait, most) };
}

const REEARTH_TERRAIN = "https://terrain.reearth.land/cesium-mesh/ellipsoid";

// A north-west cartographic light for terrain meshes that carry their own smooth normals (Cesium World
// Terrain, Re:Earth). The keyless heightmaps have none and use the street-relief.js layer instead.
function streetReliefMaterial() {
  return new Cesium.Material({
    fabric: {
      uniforms: { strength: 0.82 },
      source: `
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          czm_material m = czm_getDefaultMaterial(materialInput);
          vec3 world = czm_viewerPositionWC - czm_inverseViewRotation * materialInput.positionToEyeEC;
          vec3 up = normalize(vec3(world.xy, world.z * 1.0067395));
          vec3 east = normalize(vec3(-up.y, up.x, 1e-8));
          vec3 north = cross(up, east);
          vec3 normal = czm_inverseViewRotation * m.normal;
          normal *= dot(normal, up) < 0.0 ? -1.0 : 1.0;
          float exposure = dot(normal, (north - east) * 0.70710678);
          float shade = smoothstep(0.025, 0.82, abs(exposure)) * strength;
          m.diffuse = exposure < 0.0 ? vec3(0.048, 0.044, 0.039) : vec3(0.86, 0.83, 0.76);
          m.alpha = shade * (exposure < 0.0 ? 0.71 : 0.30);
          return m;
        }`,
    },
  });
}

const streetTiles = {
  street: true,
  credit: '<a href="https://openfreemap.org/">OpenFreeMap</a> © <a href="https://openmaptiles.org/">OpenMapTiles</a> · ' +
    '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>',
};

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
    // Camera heights (m) between which the far mosaic fades out over Esri (see basemapLayers).
    fade: [15000, 60000],
    dropFlat: true,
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
    dropFlat: true,
  },
  sentinel: {
    name: "Sentinel-2 cloudless",
    url: "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2023_3857/default/g/{z}/{y}/{x}.jpg",
    maximumLevel: 15,
    dropFlat: true,
    credit: "Sentinel-2 cloudless 2023 by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2023)",
  },
  osm: { ...streetTiles, name: "Positron Day", theme: "light" },
  dark: { ...streetTiles, name: "Positron Night", theme: "dark" },
  bluemarble: {
    name: "NASA Blue Marble",
    url: "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg",
    maximumLevel: 8,
    credit: "NASA Blue Marble, NASA Earth Observatory",
  },
};

const probe = typeof document !== "undefined" ? document.createElement("canvas") : null;

function flatGrayImage(image) {
  if (!probe || !image?.width) return false;
  try {
    probe.width = probe.height = 12;
    const context = probe.getContext("2d", { willReadFrequently: true });
    context.drawImage(image, 0, 0, 12, 12);
    return isFlatGray(context.getImageData(0, 0, 12, 12).data);
  } catch {
    return false; // an unreadable image is kept
  }
}

// Cesium's tile discard policy interface: the provider's "missing tile" check, then the flat-grey check.
class ImageryCheck {
  constructor(missing, dropFlat) { this.missing = missing; this.dropFlat = dropFlat; }
  isReady() { return true; }
  shouldDiscardImage(image) {
    return (this.missing?.isReady() && this.missing.shouldDiscardImage(image)) || (this.dropFlat && flatGrayImage(image));
  }
}

// Place names are drawn as text over the globe by labels.js (picture-tile names blurred in tilted views).
// Basemaps that already print their own names: the overlay would double them.
export const isStreetBasemap = (id) => Boolean(BASEMAPS[id]?.street);

export function imageryProvider(spec) {
  const pixels = [];
  for (const x of [16, 64, 128, 192, 240]) for (const y of [16, 128, 240]) pixels.push(new Cesium.Cartesian2(x, y));
  const missing = spec.missingTile
    ? new Cesium.DiscardMissingTileImagePolicy({ missingImageUrl: spec.missingTile, pixelsToCheck: pixels, disableCheckIfAllPixelsAreTransparent: true })
    : null;
  return new Cesium.UrlTemplateImageryProvider({
    // Failed tiles are asked again with back-off (429s, 5xx, dropped connections) instead of leaving holes.
    url: typeof spec.url === "string" ? retryingResource(spec.url) : spec.url,
    maximumLevel: spec.maximumLevel,
    credit: new Cesium.Credit(spec.credit),
    tileDiscardPolicy: missing || spec.dropFlat ? new ImageryCheck(missing, spec.dropFlat) : undefined,
  });
}


// The layers a basemap is drawn with, bottom first. A blended basemap draws the sharp imagery at every
// level with the far mosaic over it, and the mosaic fades out by camera height (farMosaicAlpha), not by
// tile level. Cutting it at a tile level split a tilted view into rectangles of two sources whose colours
// differ (Lake Michigan is navy in Sentinel-2, teal in Esri), and the rectangles jumped as tiles changed
// level; a fade by height keeps one look across the whole view and blends the change in.
function basemapLayers(spec, config) {
  if (spec.street) {
    const layer = Cesium.ImageryLayer.fromProviderAsync(streetProvider(config.street_tiles_url, spec.credit, spec.theme, BUDGET.tier === "low"));
    layer.errorEvent.addEventListener((error) => console.warn("Street tiles unavailable", error));
    return [layer];
  }
  if (!spec.far) return [new Cesium.ImageryLayer(imageryProvider(spec))];
  return [
    new Cesium.ImageryLayer(imageryProvider(spec)),
    Object.assign(new Cesium.ImageryLayer(imageryProvider(BASEMAPS[spec.far])), { fade: spec.fade }),
  ];
}

export async function createScene(container, config) {
  let activeBasemap = "dark";
  let placeNames = true;
  try {
    const prefs = JSON.parse(localStorage.getItem("panopta.earth.prefs") || "{}");
    if (Object.hasOwn(BASEMAPS, prefs.defaultBasemap)) activeBasemap = prefs.defaultBasemap;
    placeNames = prefs.placeNames !== false;
  } catch { /* Use the default if browser storage is unavailable. */ }
  Cesium.RequestScheduler.maximumRequests = 48;
  Cesium.RequestScheduler.maximumRequestsPerServer = 12;
  if (config.cesium_ion_token) Cesium.Ion.defaultAccessToken = config.cesium_ion_token;
  else Cesium.Ion.defaultAccessToken = "";

  const viewer = new Cesium.Viewer(container, {
    baseLayer: false,
    skyBox: false,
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
    creditViewport: document.querySelector("#credits"), // its longer list too: both stand in the Data credits box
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
  // Cesium ships these small local tiles. They cover the Earth before any network provider has data.
  const preview = viewer.imageryLayers.addImageryProvider(new Cesium.UrlTemplateImageryProvider({
    url: "/static/vendor/cesium/Assets/Textures/NaturalEarthII/{z}/{x}/{reverseY}.jpg",
    tilingScheme: new Cesium.GeographicTilingScheme(), maximumLevel: 2,
    credit: new Cesium.Credit("Natural Earth raster imagery"),
  }));
  // Local coastlines stay under the street tiles as the camera moves.
  const streetOverviews = Object.fromEntries([["osm", "street-overview.png"], ["dark", "street-overview-dark.png"]].map(([id, file]) => {
    const layer = new Cesium.ImageryLayer(new Cesium.SingleTileImageryProvider({
      url: `/static/earth/${file}`, tileWidth: 2048, tileHeight: 1024,
      credit: new Cesium.Credit("Natural Earth"),
    }), { show: false });
    viewer.imageryLayers.add(layer);
    return [id, layer];
  }));
  let streetView = isStreetBasemap(activeBasemap);
  let baseLayers = basemapLayers(BASEMAPS[activeBasemap], config);
  const overviewCount = 1 + Object.keys(streetOverviews).length;
  baseLayers.forEach((layer, i) => viewer.imageryLayers.add(layer, i + overviewCount));
  function replaceBaseLayers(spec) {
    const layers = viewer.imageryLayers;
    const next = basemapLayers(spec, config);
    next.forEach((layer, i) => layers.add(layer, i + overviewCount));
    for (const layer of baseLayers) layers.remove(layer, true);
    baseLayers = next;
  }
  let reliefMaterial, reliefLayer, reliefSeafloor = false;
  // Street maps show the shape of the land: from the mesh when it has smooth normals, else from a layer
  // of shaded elevation tiles between the streets and the data.
  function applyStreetRelief() {
    const surface = viewer.scene.globe;
    const meshNormals = Boolean(viewer.terrainProvider.hasVertexNormals);
    const strength = activeBasemap === "dark" ? 0.88 : 0.63;
    if (streetView && meshNormals) {
      reliefMaterial ??= streetReliefMaterial();
      reliefMaterial.uniforms.strength = strength;
    }
    surface.material = streetView && meshNormals ? reliefMaterial : undefined;
    const layered = streetView && !meshNormals;
    const seafloor = Boolean(viewer.terrainProvider.seafloor);
    if (reliefLayer && layered && seafloor !== reliefSeafloor) {
      viewer.imageryLayers.remove(reliefLayer, true);
      reliefLayer = null;
    }
    if (layered && !reliefLayer) {
      reliefLayer = new Cesium.ImageryLayer(streetReliefProvider({ seafloor, lowMemory: BUDGET.tier === "low" }));
      reliefSeafloor = seafloor;
      viewer.imageryLayers.add(reliefLayer, overviewCount + baseLayers.length);
    }
    if (!reliefLayer) return;
    reliefLayer.show = layered;
    reliefLayer.alpha = strength;
  }
  viewer.scene.globe.terrainProviderChanged.addEventListener(applyStreetRelief);
  function applyBasemapPresentation(id) {
    preview.show = !streetView;
    for (const [theme, overview] of Object.entries(streetOverviews)) overview.show = theme === id;
    const attribution = document.querySelector("#map-attribution");
    attribution?.toggleAttribute("hidden", !streetView);
    const surface = viewer.scene.globe;
    surface.showGroundAtmosphere = !streetView;
    // Street tiles are painted here in milliseconds, so wait for a whole view and swap it in together.
    // Photo tiles are downloads: there, showing a coarser level first is better than waiting.
    surface.loadingDescendantLimit = streetView ? 1000 : BUDGET.tier === "low" ? 18 : 28;
    applyStreetRelief();
    surface.baseColor = Cesium.Color.fromCssColorString(id === "osm" ? "#c2c8ca" : id === "dark" ? "#656767" : "#0b1520");
  }
  applyBasemapPresentation(activeBasemap);
  let flightView = false;
  let cruiseMosaic = false;
  // The far mosaic fades with camera height; fully faded it is hidden, so its tiles stop loading.
  const updateBasemap = () => {
    const height = viewer.scene.camera.positionCartographic.height;
    const [near, far] = baseLayers;
    if (!far) return;
    // A low-angle cruise sees many Esri zoom levels at once, often from different surveys.
    // Keep one mosaic from the foreground to the horizon and let its parent tiles fill in.
    cruiseMosaic = flightView && height >= (cruiseMosaic ? 2500 : 3500);
    const alpha = cruiseMosaic ? 1 : farMosaicAlpha(height, far.fade);
    far.alpha = alpha;
    far.show = alpha > 0.01;
    near.show = !cruiseMosaic;
  };
  updateBasemap();
  viewer.scene.preRender.addEventListener(updateBasemap);
  viewer.clock.shouldAnimate = true;
  viewer.clock.currentTime = Cesium.JulianDate.now();
  viewer.clock.clockStep = Cesium.ClockStep.SYSTEM_CLOCK;

  const scene = viewer.scene;
  const globe = scene.globe;
  // Native pinch, drag and fly-to can refine sooner once their camera stops.
  scene.cameraEventWaitTime = 180;
  followHorizon(scene, Cesium.Ellipsoid.WGS84.radii);
  const firstMap = new Promise((resolve) => {
    let timer;
    const done = () => { clearTimeout(timer); remove(); resolve(); };
    const remove = scene.postRender.addEventListener(() => {
      if (globe._surface?._tilesToRender?.some((tile) =>
        tile.data?.imagery?.some((item) => item.readyImagery?.imageryLayer === (streetOverviews[activeBasemap] ?? preview)))) done();
    });
    timer = setTimeout(done, 750);
  });
  // Look: an evenly lit globe (day and night shading is a switch, off by default), soft fog, HDR and a touch
  // of bloom on lights.
  globe.enableLighting = false;
  globe.dynamicAtmosphereLighting = false;
  globe.dynamicAtmosphereLightingFromSun = true;
  globe.depthTestAgainstTerrain = true;
  // Water is drawn still: Cesium's animated wave effect needs a frame every tick near any coast.
  globe.showWaterEffect = false;
  const lowDetail = BUDGET.tier === "low";
  const settledError = lowDetail ? 3 : 2;
  function updateGlobeDetail() {
    // Cesium selects imagery from the terrain tiles it draws. From orbit, a lower error keeps
    // coastlines sharp. Keep the same error curve through motion and rest so
    // every overlay can reuse its parent tiles until the children are available.
    const height = scene.camera.positionCartographic.height;
    const orbit = Cesium.Math.clamp((height - 2e6) / 3e6, 0, 1);
    const orbitError = lowDetail ? 1.5 : 1;
    const imageryDetail = Cesium.Math.lerp(settledError, orbitError, orbit);
    // Keep street detail stable through moveStart and moveEnd to avoid replacing sharp tiles twice.
    const error = streetView ? settledError : imageryDetail;
    if (globe.maximumScreenSpaceError === error) return;
    globe.maximumScreenSpaceError = error;
    scene.requestRender();
  }
  updateGlobeDetail();
  scene.preRender.addEventListener(updateGlobeDetail);
  // Tiles kept ready to draw after they leave the screen: coming back to them is instant (~60 ms).
  // Phones and small-memory devices keep fewer.
  globe.tileCacheSize = BUDGET.globeTiles;
  // Siblings off: preloading every off-screen neighbour roughly doubled the requests for a new view and
  // made the visible tiles wait behind them. Look-ahead below is aimed where the camera is going instead.
  globe.preloadSiblings = false;
  globe.preloadAncestors = true;
  // Budget tile work in short slices so it does not crowd out a moving camera.
  if (globe._surface && "_loadQueueTimeSlice" in globe._surface) globe._surface._loadQueueTimeSlice = 6;
  Cesium.TerrainData.maximumAsynchronousTasks = 8;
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
  scene.moon = undefined; // Cesium brings its own; Panopta draws no other bodies
  scene.camera.frustum.far = 2.6e9; // from the farthest view of the Earth to the James Webb telescope behind it
  // Device pixels, capped: a Retina screen at full 2x costs four times the pixels of 1x for little gain on a
  // moving globe, so 1.5x is the default (the Globe panel can raise it).
  viewer.resolutionScale = Math.min(1.5, window.devicePixelRatio || 1) / (window.devicePixelRatio || 1);
  // Terrain: Cesium World Terrain with a token; otherwise AWS Terrain Tiles (pre-built, ~0.2 s a tile),
  // then Re:Earth (on-demand meshes, slow on a cache miss), flat if nothing answers. The Globe panel can
  // choose Re:Earth first (earth.preferReearth).
  let terrainName = config.cesium_ion_token ? "Connecting to Cesium World Terrain" : "AWS Terrain Tiles";
  const reearthTerrain = () => Cesium.CesiumTerrainProvider.fromUrl(REEARTH_TERRAIN, {
    requestVertexNormals: true, requestWaterMask: false,
    credit: new Cesium.Credit('<a href="https://terrain.reearth.land/" target="_blank" rel="noopener">Re:Earth Terrain</a> · Mapterhorn · EGM2008', true),
  });
  const setupTerrain = async () => {
    try {
      let terrain;
      if (earth.preferReearth) {
        try {
          terrain = await reearthTerrain();
          terrainName = "Re:Earth Terrain (chosen)";
        } catch (error) {
          console.warn("Re:Earth terrain unavailable, using the automatic choice:", error);
        }
      }
      if (terrain) {
        // chosen above
      } else if (config.cesium_ion_token) {
        terrain = await Cesium.createWorldTerrainAsync({ requestVertexNormals: true, requestWaterMask: false });
        terrainName = "Cesium World Terrain";
      } else if (await terrariumReachable(1800)) {
        terrain = new TerrariumTerrainProvider({ credit: TERRARIUM_CREDIT, seafloor: earth.seafloor });
        terrainName = "AWS Terrain Tiles, with 1 m lidar in the US (USGS 3DEP) and New Zealand (LINZ)";
      } else {
        terrain = await reearthTerrain();
        terrainName = "Re:Earth Terrain";
      }
      await firstMap;
      if (!viewer.isDestroyed()) viewer.terrainProvider = terrain;
    } catch (error) {
      terrainName = "Flat globe";
      console.warn("Terrain unavailable, using a flat globe:", error);
    } finally {
      scene.requestRender();
      document.dispatchEvent(new Event("earth:terrainready"));
    }
  };

  const TERRARIUM_CREDIT = '<a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">AWS Terrain Tiles</a> · SRTM, GMTED, NED, ETOPO1'
    + ' · lidar: <a href="https://www.usgs.gov/3d-elevation-program" target="_blank" rel="noopener">USGS 3DEP</a>,'
    + ' <a href="https://www.linz.govt.nz/products-services/data/types-linz-data/elevation-data" target="_blank" rel="noopener">LINZ (CC BY 4.0)</a>';
  let cityRequest = 0;
  let nationalPending = null;
  // The 3D models that did not load: id → { entry, at, picked, hidden }. Generated buildings stand in for them
  // (see buildings.js) until they do. Without an entry the model covers the whole world.
  const unavailable = new Map();
  const PHOTOREAL = "photoreal", OSM_BUILDINGS = "osm-buildings";
  function modelFailed(id, entry, picked, error) {
    console.warn("3D model unavailable", id, error?.message || error?.statusCode || String(error));
    const before = unavailable.get(id);
    unavailable.set(id, { entry, picked, at: Date.now(), hidden: before?.hidden ?? false });
    earth.onModelFallback?.(id, entry, !before);
  }
  function dropCityMesh() {
    if (earth.cityMesh) scene.primitives.remove(earth.cityMesh);
    earth.cityMesh = null;
    earth.cityMeshId = "";
    earth.cityMeshAuto = false;
    scene.requestRender();
  }
  viewer.camera.moveEnd.addEventListener(() => earth.followNationalBuildings());
  let photoRequest = 0;
  let pendingPhoto;
  const earth = {
    viewer, scene, globe, config, firstMap,
    get terrainName() { return terrainName; },
    // The sea floor in 3D: the Terrarium tiles carry ocean depths (from ETOPO1) that the normal
    // view flattens to the sea surface. Works with every terrain choice by switching to those tiles.
    seafloor: false,
    // Re:Earth Terrain (Mapterhorn meshes with smooth normals) in place of the automatic choice.
    preferReearth: false,
    async setReearthTerrain(on) {
      earth.preferReearth = Boolean(on);
      if (earth.seafloor) return earth.preferReearth; // the sea floor keeps its own tiles until it is switched off
      await setupTerrain();
      return terrainName.startsWith("Re:Earth") === earth.preferReearth;
    },
    async setSeafloor(on) {
      earth.seafloor = Boolean(on);
      if (on) {
        await firstMap;
        viewer.terrainProvider = new TerrariumTerrainProvider({ credit: TERRARIUM_CREDIT, seafloor: true });
        terrainName = "AWS Terrain Tiles with the sea floor";
        scene.requestRender();
        return true;
      }
      await setupTerrain();
      return false;
    },
    get basemapLayers() { return baseLayers; },
    get streetReliefLayer() { return reliefLayer?.show ? reliefLayer : null; },
    get basemapId() { return activeBasemap; },
    get streetView() { return streetView; },
    setFlightImagery(on) {
      if (flightView === on) return;
      flightView = on;
      updateBasemap();
      updateGlobeDetail();
      scene.requestRender();
    },
    photoreal: null, // Cesium3DTileset when on
    cityMesh: null,
    cityMeshId: "",
    osmBuildings: null,
    setBasemap(id) {
      const spec = BASEMAPS[id];
      if (!spec || earth.basemapId === id) return;
      replaceBaseLayers(spec);
      activeBasemap = id;
      streetView = isStreetBasemap(id);
      applyBasemapPresentation(id);
      updateBasemap();
      updateGlobeDetail();
      applyLighting();
      scene.requestRender();
      document.dispatchEvent(new Event("earth:basemap"));
    },
    // Text labels on the globe and in the sky (on by default).
    get placeNames() { return placeNames; },
    setPlaceNames(on) {
      if (placeNames === Boolean(on)) return;
      placeNames = Boolean(on);
      document.dispatchEvent(new Event("earth:labels"));
      scene.requestRender();
    },
    setBloom(on) { bloom.enabled = on; },
    // Sunlight shows day and night from orbit; close to the ground it would hide the imagery at night,
    // so below ~300 km it turns off unless "night shading close up" is on.
    lighting: false,
    nightClose: false,
    setLighting(on) { earth.lighting = on; applyLighting(); },
    // Night close up is part of the same shading, so asking for it turns the shading on.
    setNightClose(on) { earth.nightClose = on; if (on) earth.lighting = true; applyLighting(); },
    // Which photoreal source this server can offer: "google" (proxied key), "ion" (Cesium ion), or null.
    photorealSource: config.photorealistic === "google" ? "google" : config.cesium_ion_token ? "ion" : null,
    /** Whether generated buildings stand in for a model that did not load where the camera looks. */
    standInHere() {
      for (const { entry, hidden } of unavailable.values()) {
        if (!hidden && (entry ? meshCovers(entry, earth.center()) : !earth.cityMeshInView())) return true;
      }
      return false;
    },
    hideStandIns() { for (const one of unavailable.values()) one.hidden = true; },
    // What the person chose, loaded or not: a model that is down for now stays chosen, and is tried again.
    get pickedCity() {
      if (earth.cityMeshId && !earth.cityMeshAuto) return earth.cityMeshId;
      return [...unavailable].find(([, one]) => one.picked && one.entry)?.[0] ?? "";
    },
    get wantsPhotoreal() { return Boolean(earth.photoreal?.show) || unavailable.has(PHOTOREAL); },
    get wantsOsmBuildings() { return Boolean(earth.osmBuildings?.show) || unavailable.has(OSM_BUILDINGS); },
    async setPhotoreal(on) {
      const request = ++photoRequest;
      unavailable.delete(PHOTOREAL);
      if (!on) {
        if (earth.photoreal) earth.photoreal.show = false;
        globe.show = true;
        return false;
      }
      if (!earth.photorealSource) return false;
      cityRequest++;
      if (!earth.photoreal) {
        // Streaming ahead: Cesium loads a fly-to's destination while the camera is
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
          const tileset = await inTime(config.google_browser_key
            ? Cesium.createGooglePhotorealistic3DTileset({ key: config.google_browser_key, onlyUsingWithGoogleGeocoder: true }, streaming)
            : earth.photorealSource === "google"
              ? Cesium.Cesium3DTileset.fromUrl(new URL("/v1/3dtiles/root.json", location.href).href, streaming)
              : Cesium.createGooglePhotorealistic3DTileset({ onlyUsingWithGoogleGeocoder: true }, streaming));
          tileset.show = false;
          earth.photoreal = scene.primitives.add(tileset);
          drawWhileLoading(earth, tileset);
          giveUpWhenFailing(scene, tileset, () => {
            if (earth.photoreal !== tileset) return;
            scene.primitives.remove(tileset);
            earth.photoreal = null;
            globe.show = true;
            modelFailed(PHOTOREAL, null, true, "its tiles do not load");
          });
        })().finally(() => { pendingPhoto = null; });
        try {
          await pendingPhoto;
        } catch (error) {
          if (request === photoRequest) modelFailed(PHOTOREAL, null, true, error);
          return false;
        }
      }
      if (request !== photoRequest) return Boolean(earth.photoreal?.show);
      await earth.setCityMesh("");
      if (request !== photoRequest) return Boolean(earth.photoreal?.show);
      earth.photoreal.show = true;
      // The tiles carry their own ground, so the terrain globe would only z-fight underneath.
      globe.show = false;
      return true;
    },
    /** Show one city or national model. False when it did not load: the generated buildings stand in for it. */
    async setCityMesh(id, { fly = false, auto = false, retry = false } = {}) {
      const request = ++cityRequest;
      if (!auto) earth.cityMeshAuto = false;
      if (!auto && !retry) for (const [key, one] of unavailable) if (one.picked || key === id) unavailable.delete(key);
      const entry = config.city_meshes?.find((item) => item.id === id);
      if (!entry) {
        dropCityMesh();
        return false;
      }
      const flyThere = () => { if (fly) earth.flyTo({ lon: entry.longitude, lat: entry.latitude, range: entry.range_m, heading: entry.bearing, pitch: -36 }); };
      photoRequest++;
      if (earth.cityMeshId !== id) {
        let tileset;
        try {
          tileset = await inTime(Cesium.Cesium3DTileset.fromUrl(entry.tileset, {
            credit: new Cesium.Credit(`<a href="${entry.terms}" target="_blank" rel="noopener">${entry.attribution}</a>`, true),
            preloadFlightDestinations: true,
            // Aerial textures already contain lighting: relighting them at night obscures the buildings. Plain
            // building models (3DBAG, swisstopo) have no texture and need the sun to show their shape.
            ...(entry.lit ? {} : { lightColor: new Cesium.Cartesian3(1, 1, 1) }),
            maximumScreenSpaceError: 4,
            cacheBytes: BUDGET.cityMeshMB * 1024 * 1024,
            maximumCacheOverflowBytes: (BUDGET.cityMeshMB / 3) * 1024 * 1024,
          }));
        } catch (error) {
          if (request !== cityRequest) return false;
          dropCityMesh();
          modelFailed(id, entry, !auto, error);
          flyThere();
          return false;
        }
        if (request !== cityRequest) { tileset.destroy(); return false; }
        if (earth.photoreal?.show) await earth.setPhotoreal(false);
        if (request !== cityRequest) { tileset.destroy(); return false; }
        if (earth.cityMesh) scene.primitives.remove(earth.cityMesh);
        earth.cityMesh = scene.primitives.add(tileset);
        drawWhileLoading(earth, tileset);
        giveUpWhenFailing(scene, tileset, () => {
          if (earth.cityMesh !== tileset) return;
          const picked = !earth.cityMeshAuto;
          dropCityMesh();
          modelFailed(id, entry, picked, "its tiles do not load");
        }, () => {
          // Back after a failure: only now do the buildings that stood in for it leave.
          if (earth.cityMesh === tileset && unavailable.delete(id)) earth.onCityMeshChange?.();
        });
        earth.cityMeshId = id;
      }
      earth.cityMeshAuto = auto;
      flyThere();
      scene.requestRender();
      return true;
    },
    cityMeshInView() {
      const entry = config.city_meshes?.find((item) => item.id === earth.cityMeshId);
      if (!entry) return false;
      return meshCovers(entry, earth.center());
    },
    // Official national building models (PLATEAU, 3DBAG, swisstopo) load by themselves when the camera comes
    // down inside their country, and go again when it leaves, unless the person picked a city mesh themselves.
    nationalBuildings: true,
    followNationalBuildings() {
      if (!earth.nationalBuildings) for (const [key, one] of unavailable) if (!one.picked) unavailable.delete(key);
      if (earth.photoreal?.show || (earth.cityMeshId && !earth.cityMeshAuto)) return;
      const height = earth.cameraHeight();
      const where = height < NATIONAL_HEIGHT ? earth.center() : null;
      // A chosen city that was down is tried again, now and then, while the camera is there.
      const due = (one) => Date.now() - one.at > RETRY_MODEL_MS;
      const again = where && [...unavailable].find(([, one]) => one.picked && one.entry && due(one) && meshCovers(one.entry, where));
      if (again) {
        again[1].at = Date.now();
        earth.setCityMesh(again[0], { retry: true }).then(() => earth.onCityMeshChange?.());
        return;
      }
      const entry = earth.nationalBuildings && where
        ? config.city_meshes?.find((item) => item.area && meshCovers(item, where)) : null;
      const want = entry?.id ?? "";
      // Hysteresis: keep a loaded country until the camera is well above the load height.
      if (!want && earth.cityMeshAuto && height < NATIONAL_HEIGHT * 1.5 && earth.cityMeshInView()) return;
      if (want === earth.cityMeshId || want === nationalPending) return;
      if (unavailable.has(want) && !due(unavailable.get(want))) return;
      nationalPending = want;
      earth.setCityMesh(want, { auto: true }).then(() => earth.onCityMeshChange?.()).catch(() => {})
        .finally(() => { if (nationalPending === want) nationalPending = null; });
    },
    async setOsmBuildings(on) {
      if (!config.cesium_ion_token) return false;
      unavailable.delete(OSM_BUILDINGS);
      if (on && !earth.osmBuildings) {
        try {
          const tileset = earth.osmBuildings = scene.primitives.add(await inTime(Cesium.createOsmBuildingsAsync()));
          drawWhileLoading(earth, tileset);
          giveUpWhenFailing(scene, tileset, () => {
            scene.primitives.remove(tileset);
            earth.osmBuildings = null;
            modelFailed(OSM_BUILDINGS, null, true, "its tiles do not load");
          });
        } catch (error) {
          modelFailed(OSM_BUILDINGS, null, true, error);
          return false;
        }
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
    /** Where the camera is now, as a function that puts it back. */
    keepView() {
      const { camera } = viewer, destination = camera.positionWC.clone(), orientation = { heading: camera.heading, pitch: camera.pitch, roll: camera.roll };
      return () => { camera.cancelFlight(); camera.setView({ destination, orientation }); };
    },
    /** Whether a spot is on this side of the globe, inside the window and not behind a panel. */
    sees({ lon, lat, height = 0 }) {
      const position = Cesium.Cartesian3.fromDegrees(lon, lat, height);
      if (!new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, viewer.camera.positionWC).isPointVisible(position)) return false;
      const at = Cesium.SceneTransforms.worldToWindowCoordinates(scene, position);
      if (!at || at.x < 0 || at.y < 0 || at.x > scene.canvas.clientWidth || at.y > scene.canvas.clientHeight) return false;
      const box = scene.canvas.getBoundingClientRect(), top = document.elementFromPoint(at.x + box.left, at.y + box.top);
      return !top?.closest("#connect, #drawer, .sidebar, .results, .card");
    },
    // Rough equivalent of a web-map zoom level from the camera height, for layers that are tuned to zooms.
    zoom() {
      const height = Math.max(1, viewer.camera.positionCartographic.height);
      return Math.max(0, Math.min(22, Math.log2(40075016.686 / (height * 1.2)) - 1));
    },
    async flyTo({ lon, lat, height = 15000, heading = 0, pitch = -45, duration = 1.35, range }) {
      // Asked before the ground is measured: by the time that is done, what wanted to fly may be long over.
      if (earth.staying) return;
      earth.leaveStreetView?.();
      earth.letGo?.(); // of a satellite the camera rides along with
      const request = ++navigationRequest;
      // True when the camera gets there, false when something else takes it over first.
      let ended;
      earth.arrival = new Promise((resolve) => { ended = resolve; });
      const complete = () => ended(true), cancel = () => ended(false);
      if (range) {
        // Aim at the ground, not sea level: in a high city (Hyderabad is ~500 m up) a short range
        // measured from sea level would put the camera inside the terrain.
        earth.prefetch.prefetch(lon, lat, range);
        const measured = range < 2e5 ? groundHeight(viewer, lon, lat, range < 470 ? 450 : 260) : null;
        const ground = measured ? await measured.height : 0;
        if (request !== navigationRequest) return cancel();
        const aim = (height, seconds, done) => viewer.camera.flyToBoundingSphere(
          new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(lon, lat, height), 10), {
            offset: new Cesium.HeadingPitchRange(Cesium.Math.toRadians(heading), Cesium.Math.toRadians(pitch), range),
            duration: seconds, complete: done, cancel,
          });
        aim(ground, duration, async () => {
          complete();
          // A coarse height can be a hill away. The place is put back in the middle once the real one is known,
          // unless the person has moved the map since.
          const stood = viewer.camera.positionWC.clone();
          const exact = await measured?.exact ?? viewer.scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
          if (request !== navigationRequest || earth.staying || !plausible(exact) || Math.abs(exact - ground) < Math.max(4, range * 0.03)) return;
          if (Cesium.Cartesian3.distance(stood, viewer.camera.positionWC) < 0.5) aim(exact, 0.6);
        });
        return;
      }
      viewer.camera.flyTo({
        destination: Cesium.Cartesian3.fromDegrees(lon, lat, height),
        orientation: { heading: Cesium.Math.toRadians(heading), pitch: Cesium.Math.toRadians(pitch), roll: 0 },
        duration, complete, cancel,
      });
    },
  };
  let navigationRequest = 0;
  function applyLighting() {
    const on = !streetView && earth.lighting && (earth.nightClose || viewer.camera.positionCartographic.height > 3e5);
    if (globe.enableLighting !== on) {
      globe.enableLighting = on;
      globe.dynamicAtmosphereLighting = on;
    }
  }
  viewer.camera.changed.addEventListener(applyLighting);
  applyLighting();
  earth.governor = createGovernor(viewer);
  let settling = 0;
  let readyFrames = 0;
  const mapSettled = new Cesium.Event();
  const stopRefining = () => {
    if (!settling) return;
    clearTimeout(settling);
    settling = 0;
    earth.governor.release("map-refinement");
  };
  earth.refineMap = () => {
    updateGlobeDetail();
    scene.requestRender();
    if (settling) return;
    readyFrames = 0;
    earth.governor.hold("map-refinement", 30);
    settling = setTimeout(stopRefining, 6000);
  };
  earth.waitForMap = (ms) => new Promise((resolve) => {
    const finish = (ready) => { clearTimeout(timer); remove(); resolve(ready); };
    const remove = mapSettled.addEventListener(() => finish(true));
    const timer = setTimeout(() => finish(false), ms);
    readyFrames = 0;
    earth.refineMap();
  });
  firstMap.then(earth.refineMap);
  scene.camera.moveStart.addEventListener(stopRefining);
  scene.camera.moveEnd.addEventListener(earth.refineMap);
  scene.postRender.addEventListener(() => {
    if (!settling) return;
    // Cached views may stay at zero queued tiles and never emit a progress event.
    readyFrames = globe.tilesLoaded ? readyFrames + 1 : 0;
    if (readyFrames >= 3) {
      stopRefining();
      mapSettled.raiseEvent();
    }
  });
  earth.budget = BUDGET;
  earth.zoomSettled = new Cesium.Event();
  earth.frames = createFrameMonitor(earth);
  // Raised as a flight starts, with where it ends and how long it takes, so layers can get that view ready.
  earth.flightPlanned = new Cesium.Event();
  earth.prefetch = createPrefetch(earth);
  earth.terrainReady = setupTerrain();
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


const LOAD_MODEL_MS = 30000; // a server that takes the request and never answers counts as down
const RETRY_MODEL_MS = 120000;

/** A tileset that is still on its way, given up after LOAD_MODEL_MS. One that arrives later is thrown away. */
async function inTime(loading) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("no answer in time")), LOAD_MODEL_MS); });
  try {
    return await Promise.race([loading, late]);
  } catch (error) {
    loading.then((tileset) => tileset.destroy(), () => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Call `giveUp` once when a tileset's own tiles keep failing, and `drawn` when its first building arrives. */
function giveUpWhenFailing(scene, tileset, giveUp, drawn) {
  const health = modelHealth();
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    setTimeout(giveUp); // not from inside the tileset's own update
  };
  let started = false;
  tileset.tileLoad.addEventListener((tile) => {
    const hasShape = tile.content?.trianglesLength > 0 || tile.content?.pointsLength > 0;
    health.loaded(hasShape);
    if (!hasShape || started) return;
    started = true;
    drawn?.();
  });
  tileset.tileFailed.addEventListener(() => {
    if (health.failed()) end();
    else scene.requestRender(); // the tileset reports that nothing is left to load only while drawing
  });
  tileset.loadProgress.addEventListener((pending, processing) => { if (!pending && !processing && health.finished()) end(); });
}

// Downloaded building tiles are unpacked a few per frame, and Cesium does not ask for those frames itself: on a
// still camera a city would stay half built. Draw until none wait, or until the number stops moving.
function drawWhileLoading(earth, tileset) {
  const STUCK_MS = 10000;
  let timer = 0;
  const release = () => { clearTimeout(timer); earth.governor.release(tileset); };
  tileset.loadProgress.addEventListener((_pending, processing) => {
    release();
    if (!processing || tileset.isDestroyed()) return;
    earth.governor.hold(tileset, 30);
    timer = setTimeout(release, STUCK_MS);
  });
}


// A small destination preview shares the browser's cache with Cesium. Data overlays and labels
// stay on Cesium's visible-tile scheduler, so they never compete for speculative requests.
function createPrefetch(earth) {
  const { viewer, scene, globe } = earth;
  const camera = viewer.camera;
  const ellipsoid = Cesium.Ellipsoid.WGS84;
  const ghost = new Cesium.Camera(scene);
  const point = new Cesium.Cartesian2();
  const requested = new Set();
  const PARALLEL = 4;
  const LIMIT = 12;
  let controller = new AbortController();
  let queue = [], active = 0, focus = "";
  let completion, complete;
  let usingSphere = false;

  function mapPoint(lon, lat, level) {
    const n = 2 ** level, s = Math.sin(Cesium.Math.toRadians(Math.max(-85, Math.min(85, lat))));
    return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
  }

  function pump() {
    while (!document.hidden && active < PARALLEL && queue.length) {
      const url = queue.shift();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(3200)]);
      active++;
      fetch(url, { mode: "cors", credentials: "omit", priority: "low", signal })
        .then(async (response) => {
          if (!response.ok) return;
          await response.blob();
          requested.add(url);
          if (requested.size > 600) requested.delete(requested.values().next().value);
        })
        .catch(() => {})
        .finally(() => { active--; pump(); });
    }
    if (!active && !queue.length) complete?.();
  }

  function prioritize(lon, lat, distance, context = [], { terrain = false, flight = false } = {}) {
    if (!globe.show || document.hidden) return;
    const [near, far] = earth.basemapLayers;
    const layer = far && (!near.show || (!flight && distance >= far.fade[1])) ? far : near;
    const provider = layer?.imageryProvider;
    if (!(provider instanceof Cesium.UrlTemplateImageryProvider) || !provider.url.includes("{z}")) return;
    const scale = 2 * Math.tan((camera.frustum.fovy || 1) / 2);
    const cos = Math.max(0.08, Math.cos(Cesium.Math.toRadians(lat)));
    const world = 40075016.686 * cos;
    const pixel = Math.max(1, distance) * scale / Math.max(400, scene.canvas.height);
    const target = Math.max(0, Math.min(provider.maximumLevel ?? 20, Math.round(Math.log2(world / (pixel * 256)))));
    const [cx, cy] = mapPoint(lon, lat, Math.max(0, target - 2)).map(Math.floor);
    const street = earth.streetView;
    const key = (street ? "street/" : "") + provider.url + ":" + target + "/" + cx + "/" + cy + (flight ? "/flight" : "");
    if (street) {
      if (focus === key) return;
      focus = key;
      controller.abort();
      complete?.();
      queue = [];
      // Terrain tiles sit one level above the imagery drawn on them, and the relief shading reads the same files.
      const points = [{ lon, lat }, ...context];
      provider.warmSource?.(points, target + 1);
      return Promise.allSettled(points.map((p) => viewer.terrainProvider.warm?.(p.lon, p.lat, [Math.max(0, Math.min(13, target - 1))], 0)));
    }
    if (focus === key) return completion;
    focus = key;
    controller.abort();
    complete?.();
    controller = new AbortController();
    const urls = new Set();
    function add(lng, latitude, z, dx = 0, dy = 0) {
      const n = 2 ** z;
      const [px, py] = mapPoint(lng, latitude, z).map(Math.floor);
      const x = ((px + dx) % n + n) % n, y = py + dy;
      if (y < 0 || y >= n) return;
      const url = provider.url.replace("{z}", z).replace("{x}", x).replace("{y}", y);
      if (!requested.has(url) && urls.size < LIMIT) urls.add(url);
    }
    add(lon, lat, Math.max(0, target - 3));
    if (flight) {
      // Warm coarser ground toward the horizon first. The visible tile scheduler still owns detail.
      for (const p of context) {
        const levels = Math.max(0, Math.round(Math.log2(p.distance / distance)));
        add(p.lon, p.lat, Math.max(0, target - levels - 1));
      }
    }
    const nearer = Math.max(0, target - 1);
    add(lon, lat, target);
    for (const [dx, dy] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]]) add(lon, lat, nearer, dx, dy);
    if (!flight) for (const p of context) add(p.lon, p.lat, target);
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) add(lon, lat, target, dx, dy);
    queue = [...urls];
    completion = new Promise((resolve) => { complete = resolve; });
    pump();
    const providerTerrain = viewer.terrainProvider;
    return terrain && providerTerrain.warm
      ? Promise.all([completion, providerTerrain.warm(lon, lat, [target - 2, target - 1], 0)])
      : completion;
  }

  function warmView(position, heading, pitch, options) {
    if (!position || !globe.show) return;
    ghost.frustum = camera.frustum.clone();
    ghost.setView({ destination: position, orientation: { heading, pitch, roll: 0 } });
    const { clientWidth: width, clientHeight: height } = scene.canvas;
    const hits = [];
    const samples = [[0.5, 0.54], [0.3, 0.62], [0.7, 0.62], [0.5, 0.73]];
    if (options?.flight) samples.push([0.5, 0.38], [0.25, 0.46], [0.75, 0.46]);
    for (const [u, v] of samples) {
      point.x = width * u;
      point.y = height * v;
      const ray = ghost.getPickRay(point);
      const hit = ray && Cesium.IntersectionTests.rayEllipsoid(ray, ellipsoid);
      if (!hit) continue;
      const ground = ellipsoid.cartesianToCartographic(Cesium.Ray.getPoint(ray, hit.start));
      if (ground) hits.push({ lon: Cesium.Math.toDegrees(ground.longitude), lat: Cesium.Math.toDegrees(ground.latitude), distance: hit.start });
    }
    if (hits.length) return prioritize(hits[0].lon, hits[0].lat, hits[0].distance, hits.slice(1), options);
  }

  const flyTo = camera.flyTo.bind(camera);
  // While something works that would fly somewhere only to show what it made, and nobody asked to go there, the view stays.
  earth.staying = 0;
  earth.stay = async (work) => { earth.staying++; try { return await work(); } finally { earth.staying--; } };
  camera.flyTo = (options) => {
    if (earth.staying) return void options.complete?.();
    if (!usingSphere) {
      try {
        const destination = options.destination;
        const position = destination instanceof Cesium.Rectangle ? camera.getRectangleCameraCoordinates(destination) : destination;
        const o = options.orientation ?? {};
        warmView(position, o.heading ?? camera.heading, o.pitch ?? -Math.PI / 2);
        earth.flightPlanned.raiseEvent({ destination, orientation: o.direction ? o
          : { heading: o.heading ?? camera.heading, pitch: o.pitch ?? -Math.PI / 2, roll: 0 } }, options.duration);
      } catch { /* The preview must not delay a camera move. */ }
    }
    return flyTo(options);
  };
  const flyToSphere = camera.flyToBoundingSphere.bind(camera);
  camera.flyToBoundingSphere = (sphere, options = {}) => {
    if (earth.staying) return void options.complete?.();
    try {
      const position = Cesium.Cartographic.fromCartesian(sphere.center);
      prioritize(Cesium.Math.toDegrees(position.longitude), Cesium.Math.toDegrees(position.latitude),
        options.offset?.range || Math.max(100, sphere.radius * 3));
      if (options.offset) earth.flightPlanned.raiseEvent({ sphere, offset: options.offset }, options.duration);
    } catch { /* The preview must not delay a camera move. */ }
    usingSphere = true;
    try { return flyToSphere(sphere, options); }
    finally { usingSphere = false; }
  };

  return { prefetch: prioritize, warmView, areaPending: () => queue.length + active };
}
