import { Cesium } from "./scene.js";
import { detailRows, detailSection, featureDetails } from "./feature-details.js";

export const VESSEL_LAYERS = new Set(["baltic-ais", "norway-ships", "wa-ferries"]);

function headingOf(properties) {
  for (const field of ["Heading (°)", "Course (°)"]) {
    const value = properties[field];
    if (value == null || value === "") continue;
    const heading = Number(value);
    if (Number.isFinite(heading) && heading >= 0 && heading < 360) return heading;
  }
  return null;
}

export function createBridge(earth, { layers, air }) {
  const { viewer, scene } = earth;
  const panel = document.createElement("section");
  panel.className = "flight-hud";
  panel.hidden = true;
  panel.innerHTML = `<header><p class="kicker">Vessel bridge</p>
    <button data-control="bridge.leave" type="button" class="icon-button box-close" aria-label="Leave bridge view">×</button></header>
    <h2 class="flight-hud-title"></h2><p class="flight-hud-route">Estimated bridge position from the last reported fix</p>
    <dl class="flight-hud-stats"><div><dt>Speed</dt><dd></dd></div><div><dt>Heading or course</dt><dd></dd></div></dl>`;
  document.querySelector("#panels").append(panel);
  const title = panel.querySelector("h2");
  const [speed, heading] = panel.querySelectorAll("dd");
  const tracking = detailSection("Tracking details", panel.querySelector(".flight-hud-stats"));
  const registration = detailSection("Registration details", detailRows([]));
  const extra = detailSection("More details", detailRows([]));
  panel.append(tracking, extra, registration);
  const offset = new Cesium.Cartesian3();
  const destination = new Cesium.Cartesian3();
  let selection = null;
  let lastRender = 0;

  function stop() {
    if (!selection) return;
    selection = null;
    panel.hidden = true;
    scene.screenSpaceCameraController.enableInputs = true;
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    earth.governor.release("bridge");
  }

  function update(feature) {
    const { properties } = feature;
    const [lon, lat] = feature.geometry.coordinates;
    const position = Cesium.Cartesian3.fromDegrees(lon, lat);
    selection.frame = Cesium.Transforms.eastNorthUpToFixedFrame(position);
    selection.heading = headingOf(properties);
    selection.course = headingOf({ "Course (°)": properties["Course (°)"] });
    const knots = properties["Speed (kt)"] ?? properties["Speed (kn)"];
    selection.speed = Number.isFinite(Number(knots)) && knots != null ? Math.max(0, Number(knots)) : null;
    selection.time = performance.now();
    const type = String(properties["Vessel type"] ?? properties.Type ?? "").toLowerCase();
    selection.height = /cargo|tanker|passenger/.test(type) ? 25 : 12;
    title.textContent = properties.title || "Vessel";
    panel.querySelector(".flight-hud-route").textContent = properties.Destination || properties.To || properties.subtitle || "";
    const details = featureDetails(properties, { registered: true });
    for (const [section, rows] of [[registration, details.registration], [extra, details.extra]]) {
      section.hidden = !rows.length;
      section.lastElementChild.replaceWith(detailRows(rows));
    }
    speed.textContent = selection.speed == null ? "—" : `${selection.speed.toFixed(1)} kt`;
    heading.textContent = selection.heading == null ? "—" : `${String(Math.round(selection.heading) % 360).padStart(3, "0")}°`;
  }

  function start(layer, feature) {
    if (!VESSEL_LAYERS.has(layer.id) || feature.geometry?.type !== "Point") return;
    const startingHeading = viewer.camera.heading;
    air.stop();
    viewer.camera.cancelFlight();
    selection = { layer, id: feature.properties.MMSI ?? feature.properties.title, startingHeading };
    tracking.open = registration.open = extra.open = false;
    update(feature);
    scene.screenSpaceCameraController.enableInputs = false;
    panel.hidden = false;
    earth.governor.hold("bridge", 24);
  }

  scene.preRender.addEventListener(() => {
    const now = performance.now();
    if (!selection || now - lastRender < 35) return;
    lastRender = now;
    const { speed, course, heading, frame, time, height, startingHeading } = selection;
    const looking = heading == null ? startingHeading : Cesium.Math.toRadians(heading);
    const track = course == null ? looking : Cesium.Math.toRadians(course);
    const distance = course == null ? 0 : (speed ?? 0) * 0.514444 * Math.min((now - time) / 1000, 45);
    offset.x = Math.sin(track) * distance;
    offset.y = Math.cos(track) * distance;
    offset.z = height;
    Cesium.Matrix4.multiplyByPoint(frame, offset, destination);
    viewer.camera.setView({ destination, orientation: { heading: looking, pitch: -0.035, roll: 0 } });
  });

  panel.querySelector("button").addEventListener("click", stop);
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") stop(); });
  document.addEventListener("earth:follow", ({ detail }) => { if (detail) stop(); });
  document.addEventListener("earth:layeroff", ({ detail }) => { if (detail.id === selection?.layer.id) stop(); });
  document.addEventListener("earth:layerdata", ({ detail }) => {
    if (detail.id !== selection?.layer.id) return;
    const latest = layers.features(detail.id).find((feature) => (feature.properties.MMSI ?? feature.properties.title) === selection.id);
    if (latest) update(latest);
  });
  return { start, stop, get active() { return selection !== null; } };
}
