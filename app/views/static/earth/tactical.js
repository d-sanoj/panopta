import { Cesium } from "./scene.js";
import { AIR_LAYERS } from "./air.js";

const STORE = "panopta.display.tactical";

export function createTacticalDisplay({ earth, layers, air, space }) {
  const { scene, viewer } = earth;
  const canvas = document.createElement("canvas");
  canvas.className = "detection-overlay";
  canvas.hidden = true;
  canvas.setAttribute("aria-hidden", "true");
  const overlay = document.createElement("div");
  overlay.className = "tactical-overlay";
  overlay.hidden = true;
  overlay.setAttribute("aria-label", "Tactical camera telemetry");
  const coordinates = document.createElement("output");
  const heading = document.createElement("output");
  const clock = document.createElement("time");
  overlay.append(coordinates, heading, clock);
  document.body.append(canvas, overlay);
  const context = canvas.getContext("2d");
  let state = { hud: false, detection: false, density: 24 };
  try {
    const stored = JSON.parse(localStorage.getItem(STORE));
    if (stored) state = { hud: stored.hud === true, detection: stored.detection === true,
      density: Math.max(4, Math.min(80, Number(stored.density) || 24)) };
  } catch { /* Use defaults in private sessions. */ }
  let frame = 0;
  let lastHud = 0;

  function updateHud() {
    if (!state.hud || viewer.isDestroyed()) return;
    const center = earth.center();
    const degrees = Math.round(Cesium.Math.toDegrees(viewer.camera.heading)) % 360;
    const height = Math.max(0, earth.cameraHeight());
    coordinates.value = `${center.lat.toFixed(3)}°, ${center.lon.toFixed(3)}° · ${Math.round(height).toLocaleString()} m`;
    heading.value = `HDG ${String(degrees).padStart(3, "0")}°`;
    clock.textContent = `${new Date().toISOString().slice(11, 19)} UTC`;
  }

  function styleChanged() {
    canvas.hidden = !state.detection;
    overlay.hidden = !state.hud;
    if (state.detection) scene.requestRender();
    updateHud();
  }

  function change(values) {
    state = { ...state, ...values };
    try { localStorage.setItem(STORE, JSON.stringify(state)); } catch { /* Presentation still updates. */ }
    styleChanged();
  }

  const point = new Cesium.Cartesian3();
  const toward = new Cesium.Cartesian3();
  const screen = new Cesium.Cartesian2();
  const cartographic = new Cesium.Cartographic();
  function drawContacts() {
    if (!context || !state.detection) return;
    const width = scene.canvas.clientWidth;
    const height = scene.canvas.clientHeight;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
    }
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, width, height);
    const bounds = viewer.camera.computeViewRectangle(earth.globe.ellipsoid);
    const candidates = [];
    const occluder = new Cesium.EllipsoidalOccluder(earth.globe.ellipsoid, viewer.camera.positionWC);
    for (const layer of layers.active()) {
      if (!layer.features) continue;
      for (const feature of layer.features) {
        if (feature.geometry?.type !== "Point" || (layer.filter && !layer.filter(feature))) continue;
        const [lon, lat] = feature.geometry.coordinates;
        if (bounds && !Cesium.Rectangle.contains(bounds, Cesium.Cartographic.fromDegrees(lon, lat, 0, cartographic))) continue;
        const properties = feature.properties;
        const altitude = Number(properties["Altitude (km)"]);
        const position = (AIR_LAYERS.has(layer.layer.id) && air.positionOf(String(properties["ICAO address"] ?? properties.title ?? "")))
          || (altitude > 0 && space.positionOf(feature))
          || Cesium.Cartesian3.fromDegrees(lon, lat, 25, undefined, point);
        Cesium.Cartesian3.subtract(position, viewer.camera.positionWC, toward);
        if (Cesium.Cartesian3.dot(toward, viewer.camera.directionWC) <= 0 || !occluder.isPointVisible(position)) continue;
        const projected = Cesium.SceneTransforms.worldToWindowCoordinates(scene, position, screen);
        if (!projected || projected.x < 85 || projected.y < 85 || projected.x > width - 110 || projected.y > height - 50) continue;
        const title = String(properties.title ?? "");
        candidates.push({ x: projected.x, y: projected.y, text: title.length > 27 ? `${title.slice(0, 26)}…` : title,
          color: layer.layer.color, distance: Math.abs(projected.x - width / 2) + Math.abs(projected.y - height / 2) });
        if (candidates.length === 1200) break;
      }
      if (candidates.length === 1200) break;
    }
    context.font = "11px ui-monospace, monospace";
    const occupied = [];
    let drawn = 0;
    for (const contact of candidates.sort((a, b) => a.distance - b.distance)) {
      const labelWidth = context.measureText(contact.text).width + 8;
      const box = { left: contact.x - 13, right: contact.x + 15 + labelWidth, top: contact.y - 13, bottom: contact.y + 13 };
      if (box.right > width - 14 || occupied.some((other) => box.left < other.right && box.right > other.left
          && box.top < other.bottom && box.bottom > other.top)) continue;
      occupied.push(box);
      context.strokeStyle = contact.color || "#86efe2";
      context.fillStyle = "#07151be0";
      context.fillRect(contact.x + 12, contact.y - 10, labelWidth, 16);
      context.strokeRect(contact.x - 10, contact.y - 10, 20, 20);
      context.fillStyle = contact.color || "#86efe2";
      context.fillText(contact.text, contact.x + 16, contact.y + 2);
      if (++drawn === state.density) break;
    }
    canvas.dataset.contacts = String(drawn);
  }

  scene.postRender.addEventListener(() => {
    const now = performance.now();
    if (state.hud && now - lastHud > 500) { lastHud = now; updateHud(); }
    if (state.detection && now - frame > 160) { frame = now; drawContacts(); }
  });
  setInterval(() => { if (!document.hidden) updateHud(); }, 1000);
  document.addEventListener("keydown", (event) => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey ||
        event.target.closest?.("input, textarea, select, [contenteditable]")) return;
    switch (event.key.toLowerCase()) {
      case "h": change({ hud: !state.hud }); break;
      case "d": change({ detection: !state.detection }); break;
    }
  });
  styleChanged();
  return { get settings() { return state; }, change };
}
