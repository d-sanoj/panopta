import { Cesium } from "./scene.js";

const MAX_FIXES = 180;

export function createTransitTrail(earth, layers) {
  const { viewer, scene } = earth;
  const positions = [];
  let vehicle = null;
  let entity = null;
  let lastTime = null;

  function stop() {
    vehicle = null;
    lastTime = null;
    positions.length = 0;
    if (entity) {
      viewer.entities.remove(entity);
      entity = null;
      scene.requestRender();
    }
  }

  function append(feature) {
    const [lon, lat] = feature.geometry.coordinates;
    const time = Date.parse(feature.properties["Position time"] || "");
    if (Number.isFinite(time) && lastTime !== null && time <= lastTime) return;
    if (Number.isFinite(time)) lastTime = time;
    const fix = Cesium.Cartesian3.fromDegrees(lon, lat);
    if (positions.length && Cesium.Cartesian3.distance(fix, positions.at(-1)) < 3) return;
    positions.push(fix);
    if (positions.length > MAX_FIXES) positions.shift();
    entity.polyline.positions = positions.slice();
    scene.requestRender();
  }

  function start(feature) {
    stop();
    vehicle = feature.properties["Vehicle ID"];
    if (!vehicle) return;
    entity = viewer.entities.add({ polyline: { positions: [], width: 4, clampToGround: true,
      material: new Cesium.PolylineOutlineMaterialProperty({ color: Cesium.Color.fromCssColorString("#8fe3ad"),
        outlineColor: Cesium.Color.fromCssColorString("#10291b"), outlineWidth: 1 }) } });
    append(feature);
  }

  document.addEventListener("earth:layerdata", ({ detail }) => {
    if (detail.id !== "transit" || !vehicle) return;
    const feature = layers.features("transit").find((row) => row.properties["Vehicle ID"] === vehicle);
    if (feature?.geometry?.type === "Point") append(feature);
  });
  return { start, stop, get count() { return positions.length; } };
}
