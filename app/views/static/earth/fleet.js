// Ships and public-transport vehicles near the camera become life-size 3D models (fleetset.js), turned
// to their heading. Their icons hide while a model stands in and come back when the vehicle leaves the
// nearest set. Aircraft do the same in air.js. One pool type serves both: it keeps at most `max` models,
// reuses a free model of the same shape, and only works while the camera is low enough to see them.

import { Cesium } from "./scene.js";
import { SHIP_LENGTH, modelUrl, shipKind } from "./models.js";
import { VESSEL_LAYERS } from "./bridge.js";
import { loadFleetSet, transitSpec, vesselSpec } from "./fleetset.js";

const TRANSIT_LAYERS = new Set(["transit", "rail"]);

function headingOf(p) {
  for (const field of ["Heading (°)", "Course (°)", "Track (°)"]) {
    const value = Number(p[field]);
    if (p[field] != null && p[field] !== "" && Number.isFinite(value) && value >= 0 && value < 360) return value;
  }
  return null;
}

function createModelPool(earth, layers, { name, layerIds, range, max, maxHeight, keyOf, resolve, place }) {
  const { viewer, scene } = earth;
  const slots = []; // { model, kind, fleet, key, billboard }
  let last = 0;
  let busy = false;
  let trailing = 0;

  function restoreIcon(slot) {
    if (!slot.billboard || slot.billboard.isDestroyed?.()) return;
    slot.billboard.show = true;
    slot.billboard.translucencyByDistance = slot.originalFade;
  }

  // Only touch the bounded pool of nearby models. Leave icon colours and
  // spotlight opacity alone, and never hide an icon before its mesh is ready.
  const iconFade = new Cesium.NearFarScalar(range * 0.65, 0, range, 1);
  scene.preRender.addEventListener(() => {
    for (const slot of slots) {
      if (!slot.key || !slot.model.ready || slot.billboard.isDestroyed?.()) continue;
      const distance = Cesium.Cartesian3.distance(viewer.camera.positionWC, slot.billboard.position);
      const alpha = Math.max(0, Math.min(1, (range - distance) / (range * 0.35)));
      if (slot.alpha === alpha) continue;
      slot.alpha = alpha;
      slot.model.color = Cesium.Color.WHITE.withAlpha(alpha);
      slot.billboard.translucencyByDistance = iconFade;
      slot.billboard.show = alpha < 1;
    }
  });

  function release(slot) {
    restoreIcon(slot);
    slot.key = null;
    slot.alpha = null;
    slot.billboard = null;
    if (slot.model) slot.model.show = false;
  }

  async function update() {
    busy = true;
    last = performance.now();
    const had = slots.some((slot) => slot.key);
    try {
      const camera = viewer.camera.positionWC;
      const near = [];
      if (earth.cameraHeight() < maxHeight) {
        for (const st of layers.active()) {
          if (!layerIds.has(st.layer.id) || !st.billboards) continue;
          for (let i = 0; i < st.billboards.length; i++) {
            const billboard = st.billboards.get(i);
            const feature = billboard.id?.feature;
            if (!feature || feature.geometry?.type !== "Point") continue;
            const d = Cesium.Cartesian3.distance(camera, billboard.position);
            if (d < range) near.push({ d, billboard, feature, key: `${st.layer.id}:${keyOf(feature.properties ?? {})}` });
          }
        }
      }
      if (near.length) void loadFleetSet();
      near.sort((a, b) => a.d - b.d);
      const wanted = new Map(near.slice(0, max).map((entry) => [entry.key, entry]));
      for (const slot of slots) if (slot.key && !wanted.has(slot.key)) release(slot);

      for (const [key, { billboard, feature }] of wanted) {
        const p = feature.properties ?? {};
        const { fleet, kind, url } = resolve(p, key);
        let slot = slots.find((entry) => entry.key === key);
        if (slot && slot.kind !== kind) { release(slot); slot = null; }
        if (!slot) {
          slot = slots.find((entry) => !entry.key && entry.kind === kind && entry.model);
          if (!slot) {
            const spare = slots.length >= max ? slots.find((entry) => !entry.key && entry.model) : null;
            if (slots.length >= max && !spare) continue;
            if (spare) { scene.primitives.remove(spare.model); slots.splice(slots.indexOf(spare), 1); }
            try {
              const model = await Cesium.Model.fromGltfAsync({ url, minimumPixelSize: 20, maximumScale: 400, show: false });
              slot = { model: scene.primitives.add(model), kind, fleet, key: null, billboard: null };
              slots.push(slot);
            } catch (error) {
              console.warn(`${name} model failed`, kind, error);
              continue;
            }
          }
        }
        if (slot.billboard !== billboard) {
          restoreIcon(slot);
          slot.billboard = billboard;
          slot.originalFade = billboard.translucencyByDistance;
          slot.alpha = null;
        }
        slot.key = key;
        const [lon, lat] = feature.geometry.coordinates;
        const { height, heading, scale } = place(p, lon, lat, slot);
        const hpr = new Cesium.HeadingPitchRoll(heading, 0, 0);
        slot.model.modelMatrix = Cesium.Transforms.headingPitchRollToFixedFrame(Cesium.Cartesian3.fromDegrees(lon, lat, height), hpr);
        slot.model.scale = scale;
        slot.model.id = billboard.id;
        slot.model.show = true;
      }
      // Only for a model that stands in or was just put away: a new frame runs this again, so asking for one with
      // nothing near would keep an empty sea drawing for ever.
      if (had || wanted.size) scene.requestRender();
    } finally {
      busy = false;
    }
  }

  const look = () => { if (slots.some((slot) => slot.key) || earth.cameraHeight() < maxHeight) update(); };
  scene.preUpdate.addEventListener(() => {
    if (busy || trailing) return;
    const wait = 600 - (performance.now() - last);
    if (wait <= 0) return look();
    // Too soon after the last look. This may be the last frame for a while, so look once more when the time is up.
    trailing = setTimeout(() => { trailing = 0; if (!busy) look(); }, wait);
  });
  // A layer turned off: put everything back.
  layers.onChange(() => { for (const slot of slots) if (slot.key && !layers.active().some((st) => slot.key.startsWith(`${st.layer.id}:`))) release(slot); });

  return { get count() { return slots.filter((slot) => slot.key).length; }, slots };
}

/** Ships and aids to navigation within 40 km (the device budget sets how many). */
export function createShipFleet(earth, layers) {
  const { scene } = earth;
  return createModelPool(earth, layers, {
    name: "Ship", layerIds: VESSEL_LAYERS, range: 40000, max: earth.budget?.shipModels ?? 30, maxHeight: 80000,
    keyOf: (p) => p.MMSI ?? p.title,
    resolve(p) {
      const type = p["Ship type"] ?? p["Vessel type"];
      const fleet = vesselSpec(type, p["Length (m)"], p["Beam (m)"] ?? p["Width (m)"], p.title ?? p.Name);
      const kind = fleet ? fleet.key : shipKind(type, p["Length (m)"]);
      return { fleet, kind, url: fleet ? fleet.url : modelUrl(kind) };
    },
    place(p, lon, lat, slot) {
      const length = Number(p["Length (m)"]);
      const scale = slot.fleet ? slot.fleet.scale
        : Number.isFinite(length) && length > 3 ? Math.min(2.2, Math.max(0.25, length / SHIP_LENGTH[slot.kind])) : 1;
      // Buoys have no heading; hulls turn to theirs (fleet models face the other way to ours).
      const course = headingOf(p) ?? 0;
      const heading = slot.fleet?.category === "buoys" ? 0 : Cesium.Math.toRadians(course) + (slot.fleet?.headingOffset ?? 0);
      // Terrain puts the sea at the geoid, which can be tens of metres off the ellipsoid: float on it.
      const sea = scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
      return { height: Number.isFinite(sea) && Math.abs(sea) < 120 ? sea : 0, heading, scale };
    },
  });
}

/**
 * Buses, trams and trains within 6 km. GTFS-Realtime positions carry no vehicle mode, so a transit
 * vehicle is a bus unless its source names a mode; the Rail layer's vehicles are trains.
 */
export function createTransitFleet(earth, layers) {
  const { scene } = earth;
  return createModelPool(earth, layers, {
    name: "Transit", layerIds: TRANSIT_LAYERS, range: 6000, max: earth.budget?.transitModels ?? 40, maxHeight: 12000,
    keyOf: (p) => p["Vehicle ID"] ?? p["Train number"] ?? p.title,
    resolve(p, key) {
      const rail = key.startsWith("rail:");
      const fleet = transitSpec(rail ? { railMode: "rail", railCategory: /amtrak|intercity|long/i.test(String(p.Operator ?? p.title ?? "")) ? "national" : undefined }
        : { mode: p.Mode ?? "bus" });
      return fleet ? { fleet, kind: fleet.key, url: fleet.url } : { fleet: null, kind: "bus-box", url: modelUrl("tug") };
    },
    place(p, lon, lat, slot) {
      const ground = scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
      const course = headingOf(p);
      return {
        height: (Number.isFinite(ground) ? ground : 0) + (slot.fleet?.elevation ?? 0),
        heading: course == null ? 0 : Cesium.Math.toRadians(course) + (slot.fleet?.headingOffset ?? 0),
        scale: slot.fleet?.scale ?? 0.2,
      };
    },
  });
}
