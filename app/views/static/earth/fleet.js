// Ships near the camera become 3D models chosen by AIS ship type (cargo, container, tanker, passenger,
// tug, fishing, sailboat), scaled to their reported length and turned to their heading. Their icons hide
// while a model stands in and come back when the ship leaves the nearest set. Aircraft do the same in air.js.

import { Cesium } from "./scene.js";
import { SHIP_LENGTH, modelUrl, shipKind } from "./models.js";
import { VESSEL_LAYERS } from "./bridge.js";

const RANGE = 40000; // metres from the camera
const MAX_MODELS_DEFAULT = 30;
const MAX_HEIGHT = 80000; // camera height above which no models load

function headingOf(p) {
  for (const field of ["Heading (°)", "Course (°)"]) {
    const value = Number(p[field]);
    if (p[field] != null && p[field] !== "" && Number.isFinite(value) && value >= 0 && value < 360) return value;
  }
  return 0;
}

export function createShipFleet(earth, layers) {
  const { viewer, scene } = earth;
  const slots = []; // { model, kind, key, billboard }
  const MAX_MODELS = earth.budget?.shipModels ?? MAX_MODELS_DEFAULT;
  let last = 0;
  let busy = false;

  function release(slot) {
    if (slot.billboard && !slot.billboard.isDestroyed?.()) slot.billboard.show = true;
    slot.key = null;
    slot.billboard = null;
    if (slot.model) slot.model.show = false;
  }

  async function update() {
    busy = true;
    try {
      const camera = viewer.camera.positionWC;
      const near = [];
      if (earth.cameraHeight() < MAX_HEIGHT) {
        for (const st of layers.active()) {
          if (!VESSEL_LAYERS.has(st.layer.id) || !st.billboards) continue;
          for (let i = 0; i < st.billboards.length; i++) {
            const billboard = st.billboards.get(i);
            const feature = billboard.id?.feature;
            if (!feature || billboard.id?.marker || feature.geometry?.type !== "Point") continue;
            const d = Cesium.Cartesian3.distance(camera, billboard.position);
            if (d < RANGE) near.push({ d, billboard, feature, key: `${st.layer.id}:${feature.properties?.MMSI ?? feature.properties?.title}` });
          }
        }
      }
      near.sort((a, b) => a.d - b.d);
      const wanted = new Map(near.slice(0, MAX_MODELS).map((entry) => [entry.key, entry]));
      for (const slot of slots) if (slot.key && !wanted.has(slot.key)) release(slot);

      for (const [key, { billboard, feature }] of wanted) {
        const p = feature.properties ?? {};
        const kind = shipKind(p["Ship type"] ?? p["Vessel type"], p["Length (m)"]);
        let slot = slots.find((entry) => entry.key === key);
        if (slot && slot.kind !== kind) { release(slot); slot = null; }
        if (!slot) {
          slot = slots.find((entry) => !entry.key && entry.kind === kind && entry.model);
          if (!slot) {
            const spare = slots.length >= MAX_MODELS ? slots.find((entry) => !entry.key && entry.model) : null;
            if (slots.length >= MAX_MODELS && !spare) continue;
            if (spare) { scene.primitives.remove(spare.model); slots.splice(slots.indexOf(spare), 1); }
            try {
              const model = await Cesium.Model.fromGltfAsync({ url: modelUrl(kind), minimumPixelSize: 22, maximumScale: 400, show: false });
              slot = { model: scene.primitives.add(model), kind, key: null, billboard: null };
              slots.push(slot);
            } catch (error) {
              console.warn("Ship model failed", kind, error);
              continue;
            }
          }
        }
        // A newer layer refresh may have replaced the icon; always hide the current one.
        if (slot.billboard && slot.billboard !== billboard && !slot.billboard.isDestroyed?.()) slot.billboard.show = true;
        slot.key = key;
        slot.billboard = billboard;
        billboard.show = false;
        const [lon, lat] = feature.geometry.coordinates;
        const length = Number(p["Length (m)"]);
        const scale = Number.isFinite(length) && length > 3 ? Math.min(2.2, Math.max(0.25, length / SHIP_LENGTH[kind])) : 1;
        const hpr = new Cesium.HeadingPitchRoll(Cesium.Math.toRadians(headingOf(p)), 0, 0);
        // Terrain puts the sea at the geoid, which can be tens of metres off the ellipsoid: float on it.
        const sea = scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
        const waterline = Number.isFinite(sea) && Math.abs(sea) < 120 ? sea : 0;
        slot.model.modelMatrix = Cesium.Transforms.headingPitchRollToFixedFrame(Cesium.Cartesian3.fromDegrees(lon, lat, waterline), hpr);
        slot.model.scale = scale;
        slot.model.id = billboard.id;
        slot.model.show = true;
      }
      scene.requestRender();
    } finally {
      busy = false;
    }
  }

  scene.preUpdate.addEventListener(() => {
    const now = performance.now();
    if (busy || now - last < 600) return;
    last = now;
    if (!slots.some((slot) => slot.key) && earth.cameraHeight() >= MAX_HEIGHT) return;
    update();
  });
  // A vessel layer turned off: put everything back.
  layers.onChange(() => { for (const slot of slots) if (slot.key && !layers.active().some((st) => slot.key.startsWith(`${st.layer.id}:`))) release(slot); });

  return { get count() { return slots.filter((slot) => slot.key).length; }, slots };
}
