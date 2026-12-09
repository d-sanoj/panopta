// Google Photorealistic 3D Tiles over the map, when the server has a key for them.
//
// With GOOGLE_MAPS_API_KEY the tiles come through this server (/v1/3dtiles/...), which adds the key.
// With only CESIUM_ION_TOKEN they come through Cesium ion (asset 2275207). three.js and
// 3d-tiles-renderer draw them into MapLibre's own WebGL context, using MapLibre's camera matrix for
// the picture and a matching perspective camera to choose which tiles to load.

const CIRCUMFERENCE = 40075016.686;
const MIN_ZOOM = 11;
const ION_ASSET = "2275207";
const STORAGE = "panopta.photoreal";
const WGS84_A = 6378137;
const WGS84_E2 = 6.69437999014e-3;

function multiply(a, b) {
  const out = new Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

// Earth-centred coordinates of a point on the WGS84 ellipsoid.
function ecef(lon, lat, height = 0) {
  const l = (lon * Math.PI) / 180, p = (lat * Math.PI) / 180;
  const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * Math.sin(p) ** 2);
  return [(n + height) * Math.cos(p) * Math.cos(l), (n + height) * Math.cos(p) * Math.sin(l), (n * (1 - WGS84_E2) + height) * Math.sin(p)];
}

export function mountPhotoreal(map, globe, config) {
  const mode = config.photorealistic;
  const toggle = document.querySelector("#photoreal");
  const row = toggle?.closest("label");
  const credit = document.querySelector("#photoreal-credit");
  if (!mode || !toggle) return null;
  row.hidden = false;
  toggle.disabled = false;

  let enabled = localStorage.getItem(STORAGE) === "1";
  let layerAdded = false;
  let loading = null;
  let lib = null;
  let renderer, scene, tiles, drawCamera, lodCamera;
  let warnedZoom = false;
  let creditAt = 0;

  // Download three.js and the tile renderer once; the opening screen calls this when the user had it on.
  async function load() {
    if (!loading) {
      const url = new URL("./vendor/tiles3d.mjs", import.meta.url);
      loading = import(url.href).then((module) => { lib = module; return module; });
    }
    return loading;
  }

  function setupScene(gl) {
    renderer = new lib.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    renderer.autoClear = false;
    scene = new lib.Scene();
    drawCamera = new lib.Camera();
    drawCamera.matrixAutoUpdate = false;
    drawCamera.matrixWorldAutoUpdate = false;
    lodCamera = new lib.PerspectiveCamera(37, 1, 1, 2e7);
    tiles = mode === "google" ? new lib.TilesRenderer(new URL("/v1/3dtiles/root.json", location.href).href) : new lib.TilesRenderer();
    if (mode === "cesium") {
      tiles.registerPlugin(new lib.CesiumIonAuthPlugin({ apiToken: config.cesium_ion_token, assetId: ION_ASSET, autoRefreshToken: true }));
    }
    const draco = new lib.DRACOLoader();
    draco.setDecoderPath(new URL("./vendor/draco/", import.meta.url).href);
    tiles.registerPlugin(new lib.GLTFExtensionsPlugin({ dracoLoader: draco }));
    tiles.registerPlugin(new lib.TileCompressionPlugin());
    tiles.registerPlugin(new lib.UnloadTilesPlugin());
    tiles.registerPlugin(new lib.TilesFadePlugin());
    tiles.errorTarget = 12;
    tiles.setCamera(lodCamera);
    tiles.group.matrixAutoUpdate = false;
    scene.add(tiles.group);
    const repaint = () => map.triggerRepaint();
    for (const type of ["load-model", "tiles-load-end", "load-tile-set"]) tiles.addEventListener(type, repaint);
    tiles.addEventListener("load-error", (event) => {
      console.warn("Photorealistic 3D tiles:", event.error);
      if (!tiles.root) {
        document.dispatchEvent(new CustomEvent("globe:toast", { detail: { message: "Google 3D tiles did not load. Check the key has the Map Tiles API enabled.", seconds: 5 } }));
      }
    });
  }

  const layer = {
    id: "photoreal-3d",
    type: "custom",
    renderingMode: "3d",
    onAdd(_map, gl) { setupScene(gl); },
    onRemove() { tiles?.dispose(); renderer?.dispose(); },
    render(gl, args) {
      const d = args.defaultProjectionData;
      if (!enabled || !tiles || !d?.fallbackMatrix) return;
      if (map.getZoom() < MIN_ZOOM || (d.projectionTransition ?? 0) > 0.01) return;
      const center = map.getCenter();
      const lat = center.lat, lon = center.lng;
      // Local frame at the view centre: x east, y north, z up, in meters.
      const s = 1 / (CIRCUMFERENCE * Math.cos((lat * Math.PI) / 180));
      const sinLat = Math.sin((lat * Math.PI) / 180);
      const ox = (lon + 180) / 360;
      const oy = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
      const toMercator = [s, 0, 0, 0, 0, -s, 0, 0, 0, 0, s, 0, ox, oy, 0, 1];
      const viewProjection = multiply(d.fallbackMatrix, toMercator);
      drawCamera.projectionMatrix.fromArray(viewProjection);
      drawCamera.projectionMatrixInverse.copy(drawCamera.projectionMatrix).invert();
      drawCamera.matrixWorld.identity();
      drawCamera.matrixWorldInverse.identity();

      // Earth-centred → local frame.
      const l = (lon * Math.PI) / 180, p = (lat * Math.PI) / 180;
      const e = [-Math.sin(l), Math.cos(l), 0];
      const nn = [-Math.sin(p) * Math.cos(l), -Math.sin(p) * Math.sin(l), Math.cos(p)];
      const u = [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
      const o = ecef(lon, lat, 0);
      const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      tiles.group.matrix.set(
        e[0], e[1], e[2], -dot(e, o),
        nn[0], nn[1], nn[2], -dot(nn, o),
        u[0], u[1], u[2], -dot(u, o),
        0, 0, 0, 1,
      );
      tiles.group.matrixWorld.copy(tiles.group.matrix);

      // A real perspective camera at the eye, for choosing tile detail.
      const inverse = drawCamera.projectionMatrixInverse.elements;
      const w = -inverse[11] + inverse[15];
      const eye = [(-inverse[8] + inverse[12]) / w, (-inverse[9] + inverse[13]) / w, (-inverse[10] + inverse[14]) / w];
      const ground = map.getTerrain() ? map.queryTerrainElevation(center) ?? 0 : 0;
      const bearing = (map.getBearing() * Math.PI) / 180;
      const canvas = map.getCanvas();
      lodCamera.fov = map.getVerticalFieldOfView?.() ?? 36.87;
      lodCamera.aspect = canvas.width / Math.max(1, canvas.height);
      lodCamera.updateProjectionMatrix();
      lodCamera.position.set(eye[0], eye[1], eye[2]);
      lodCamera.up.set(Math.sin(bearing), Math.cos(bearing), 0);
      lodCamera.lookAt(0, 0, ground);
      lodCamera.updateMatrixWorld(true);
      tiles.setResolution(lodCamera, canvas.width, canvas.height);
      tiles.update();

      renderer.resetState();
      // The tiles carry their own ground and buildings, so they draw over the map's terrain.
      gl.clear(gl.DEPTH_BUFFER_BIT);
      renderer.render(scene, drawCamera);
      renderer.resetState();
      if (tiles.loadProgress < 1) map.triggerRepaint();
      const now = performance.now();
      if (credit && now - creditAt > 2000) {
        creditAt = now;
        const names = [...new Set(tiles.getAttributions().map((item) => item.value).filter(Boolean))];
        credit.textContent = ["Google", ...names].join(" · ");
      }
    },
  };

  async function apply() {
    toggle.checked = enabled;
    if (credit) credit.hidden = !enabled;
    document.dispatchEvent(new CustomEvent("photoreal:change", { detail: { on: enabled } }));
    if (!enabled) { map.triggerRepaint(); return; }
    await load();
    if (!layerAdded) {
      layerAdded = true;
      map.addLayer(layer, map.getLayer("street-road-names") ? "street-road-names" : undefined);
    }
    if (map.getZoom() < MIN_ZOOM && !warnedZoom) {
      warnedZoom = true;
      document.dispatchEvent(new CustomEvent("globe:toast", { detail: { message: "Photorealistic 3D on. Zoom in to a city to see it.", seconds: 3 } }));
    }
    map.triggerRepaint();
  }

  toggle.addEventListener("change", () => {
    enabled = toggle.checked;
    try { localStorage.setItem(STORAGE, enabled ? "1" : "0"); } catch { /* private mode */ }
    apply().catch((error) => {
      console.error(error);
      enabled = false;
      toggle.checked = false;
    });
  });
  if (enabled) apply().catch((error) => console.error(error));

  return { get enabled() { return enabled; }, load };
}
