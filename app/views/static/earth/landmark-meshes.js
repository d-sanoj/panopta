import { Cesium } from "./scene.js";

// These reconstructed models are local, with measured placement and two offline-simplified meshes.
const LANDMARKS = {
  "11743/6906": { file: "taj", name: "Taj Mahal", lon: 78.042090, lat: 27.175020, heading: 180,
    width: 105, height: 73, modelWidth: 1.9028, modelHeight: 1.4561, bottom: -0.7483,
    source: "Mint reconstruction (CC0)", url: "https://mint.gg/free-3d-models/taj-mahal",
    id: "b8313fde-ded1-46f8-9ed6-50198107bfe2", radius: 82 },
  "4822/6161": { file: "liberty", name: "Statue of Liberty", lon: -74.04455, lat: 40.68925, heading: 135,
    width: 27.7, height: 93, modelWidth: 27.7, modelHeight: 92.996, bottom: 0,
    source: "Innerscene reconstruction (CC0)", url: "https://www.innerscene.com/tools/library/3d-parts/statue-of-liberty-on-its-pedestal-c8a7318f",
    id: "901ab1bd-6c20-4da2-b411-e1141adcfa9c", radius: 21 },
};

export const hasLandmarkMesh = (key) => Object.hasOwn(LANDMARKS, key);

function offsetMetres(site, lon, lat) {
  const east = (lon - site.lon) * 111320 * Math.cos(site.lat * Math.PI / 180);
  return Math.hypot(east, (lat - site.lat) * 110540);
}

export function overlapsLandmark(site, part) {
  const here = offsetMetres(site, (part.west + part.east) / 2, (part.south + part.north) / 2);
  if (here > site.radius) return false;
  if (part.id === site.id || part.parentId === site.id) {
    return site.file === "taj" || (part.east - part.west < 0.0005 && part.north - part.south < 0.00046);
  }
  return part.name === site.name && here < 24;
}

export function createLandmarkMeshes(earth) {
  const { viewer, scene } = earth;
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

  async function load(record, detail) {
    const { site, ground } = record;
    const model = await Cesium.Model.fromGltfAsync({
      url: `/static/models/landmarks/${site.file}-${detail}.glb`, modelMatrix: makeMatrix(site, ground),
      upAxis: Cesium.Axis.Z, forwardAxis: Cesium.Axis.X, shadows: Cesium.ShadowMode.DISABLED,
      enableVerticalExaggeration: false, incrementallyLoadTextures: false,
      id: { kind: "building", lod: detail, coordinates: [site.lon, site.lat], properties: { title: site.name, Source: site.source, url: site.url,
        "Height (m)": String(site.height), Model: "Landmark reconstruction" } },
    });
    if (record.cancelled) { model.destroy(); return false; }
    model.show = record.visible;
    const previous = record.model;
    scene.primitives.add(model);
    record.model = model;
    record.detail = detail;
    if (detail === "mid" && !previous) model.readyEvent.addEventListener(() => sync(record.visible));
    if (previous) {
      // Leave the coarse model visible until the close-up model is ready for a frame.
      record.previous = previous;
      model.readyEvent.addEventListener(() => {
        if (record.previous === previous) { scene.primitives.remove(previous); record.previous = null; }
      });
    }
    scene.requestRender();
    return true;
  }

  async function attach(key, groundAt, uvOf, visible) {
    const site = LANDMARKS[key];
    if (!site) return null;
    let ground = groundAt(...uvOf(site.lon, site.lat));
    if (site.file === "taj") {
      // The broad marble platform sits above the local grade; the underlying elevation includes a raised river bank.
      const corners = [-1, 1].flatMap((x) => [-1, 1].map((y) => groundAt(...uvOf(site.lon + x * 0.00048, site.lat + y * 0.00043))));
      ground = Math.max(ground, ...corners) + 2.5;
    }
    const record = { site, ground, visible, model: null, previous: null, detail: "mid", loading: true };
    attached.set(key, record);
    try { return await load(record, "mid") ? site : null; }
    catch (error) {
      console.warn(`${site.name} model unavailable`, error);
      if (attached.get(key) === record) attached.delete(key);
      return null;
    } finally { record.loading = false; }
  }

  function sync(visible) {
    for (const record of attached.values()) {
      record.visible = visible;
      if (record.model) record.model.show = visible;
      if (record.previous) record.previous.show = visible;
      if (!visible || record.loading || !record.model?.ready) continue;
      const camera = viewer.camera.positionCartographic;
      const { site } = record;
      const distance = Math.hypot(offsetMetres(site, Cesium.Math.toDegrees(camera.longitude), Cesium.Math.toDegrees(camera.latitude)),
        camera.height - record.ground - site.height * 0.5);
      const desired = distance < 500 ? "near" : distance > 720 ? "mid" : record.detail;
      if (desired === record.detail || (record.retryAt ?? 0) > Date.now()) continue;
      record.loading = true;
      load(record, desired).catch(() => { record.retryAt = Date.now() + 30000; })
        .finally(() => { record.loading = false; });
    }
  }

  function drop(key) {
    const record = attached.get(key);
    if (!record) return;
    record.cancelled = true;
    if (record.model) scene.primitives.remove(record.model);
    if (record.previous) scene.primitives.remove(record.previous);
    attached.delete(key);
  }

  return { attach, sync, drop };
}
