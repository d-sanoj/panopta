import { Cesium } from "./scene.js";
import { attachSphereDisplay } from "./sphere-display.js";

// This catalog model has a local copy for Panopta's animated Sphere display.
const SITE = {
  name: "Sphere", lon: -115.162067, lat: 36.121244, heading: 180,
  width: 160, height: 112, modelWidth: 160, modelHeight: 112, bottom: 0,
  source: "Alex Wohlbruck, Landmarks (CC0)", url: "https://github.com/alexwohlbruck/landmarks/blob/main/catalog/models/lv-sphere.json",
  id: "way/976405284", radius: 87,
};

export const hasLandmarkMesh = (key) => key === "2950/6426";

export function overlapsLandmark(site, part) {
  const cosLat = Math.cos(site.lat * Math.PI / 180);
  const east = ((part.west + part.east) / 2 - site.lon) * 111320 * cosLat;
  const north = ((part.south + part.north) / 2 - site.lat) * 110540;
  const distance = Math.hypot(east, north);
  if (distance > site.radius) return false;
  const width = (part.east - part.west) * 111320 * cosLat;
  const depth = (part.north - part.south) * 110540;
  return part.id === site.id || part.parentId === site.id ||
    (distance < 20 && (part.name === site.name || (width > 125 && width < 195 && depth > 125 && depth < 195)));
}

export function createLandmarkMeshes(earth) {
  const { scene } = earth;
  const attached = new Map();

  function makeMatrix(site, ground) {
    const bearing = Cesium.Math.toRadians(site.heading), east = Math.sin(bearing), north = Math.cos(bearing);
    const scale = site.width / site.modelWidth, rise = site.height / site.modelHeight;
    const position = Cesium.Cartesian3.fromDegrees(site.lon, site.lat, ground - site.bottom * rise);
    // This maps the source's +Y up and +Z front axes into the local east, north and up frame.
    const axes = new Cesium.Matrix3(-north * scale, 0, east * scale, east * scale, 0, north * scale, 0, rise, 0);
    return Cesium.Matrix4.multiplyTransformation(Cesium.Transforms.eastNorthUpToFixedFrame(position),
      Cesium.Matrix4.fromRotationTranslation(axes), new Cesium.Matrix4());
  }

  async function attach(key, groundAt, uvOf, visible) {
    if (!hasLandmarkMesh(key)) return null;
    const site = SITE;
    const ground = groundAt(...uvOf(site.lon, site.lat));
    const record = { visible };
    attached.set(key, record);
    try {
      const model = await Cesium.Model.fromGltfAsync({
        url: "/static/models/landmarks/sphere-mid.glb", modelMatrix: makeMatrix(site, ground),
        upAxis: Cesium.Axis.Z, forwardAxis: Cesium.Axis.X, shadows: Cesium.ShadowMode.DISABLED,
        enableVerticalExaggeration: false, incrementallyLoadTextures: false,
        id: { kind: "building", lod: "mid", coordinates: [site.lon, site.lat],
          properties: { title: site.name, Source: site.source, url: site.url,
            "Height (m)": String(site.height), Model: "Designed landmark" } },
      });
      if (record.cancelled) { model.destroy(); return null; }
      model.show = record.visible;
      record.removeDisplay = attachSphereDisplay(earth, model, site, ground, height => {
        model.modelMatrix = makeMatrix(site, height);
      });
      scene.primitives.add(model);
      record.model = model;
      scene.requestRender();
      return site;
    } catch (error) {
      console.warn(`${site.name} model unavailable`, error);
      if (attached.get(key) === record) attached.delete(key);
      return null;
    }
  }

  function sync(visible) {
    for (const record of attached.values()) {
      record.visible = visible;
      if (record.model) record.model.show = visible;
    }
  }

  function drop(key) {
    const record = attached.get(key);
    if (!record) return;
    record.cancelled = true;
    record.removeDisplay?.();
    if (record.model) scene.primitives.remove(record.model);
    attached.delete(key);
  }

  return { attach, sync, drop };
}
