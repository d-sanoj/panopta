// Tactical display: camera telemetry along the top, feature brackets over what the camera sees, and a
// frame-rate readout in the status bar (the ` key).
//
// Brackets follow a budget rather than a fixed count. The density setting (five stops, 25% by default)
// and the camera height pick how many labelled brackets and how many plain boxes to draw, scaled to the
// screen size. The budget is shared between the layers on screen by a weight that changes with height
// (satellites matter from orbit, transit and cameras close up), and any share a layer cannot use flows to
// the others. Brackets fade away from the middle of the screen (the "keyhole"), aircraft less so.
// The budgets, weights and keyhole are adapted from God's Eye View's src/data/detectionPolicy.js (MIT).

import { Cesium } from "./scene.js";
import { AIR_LAYERS } from "./air.js";
import { BAND_NAMES, bandFor } from "./smart.js";

const STORE = "panopta.display.tactical";
const VERSION = 2;
export const DENSITY_STOPS = [0, 25, 50, 75, 100];
export const DENSITY_NAMES = ["Minimal", "Sparse", "Balanced", "Dense", "All"];
const MAX_CANDIDATES = 4000;

// Labelled brackets per view band (district first) and density stop, for a 1440×1000 screen.
const LABELS = [
  [9, 25, 48, 74, 140], [8, 22, 42, 66, 112], [7, 20, 38, 60, 84], [7, 19, 36, 56, 78],
  [6, 17, 34, 52, 74], [5, 13, 26, 38, 68], [4, 11, 22, 30, 64],
];
// All brackets, labelled or not.
const BOXES = [
  [9, 70, 160, 260, 420], [8, 66, 150, 245, 330], [7, 62, 140, 230, 240], [7, 60, 135, 215, 215],
  [6, 56, 125, 195, 200], [5, 40, 88, 140, 168], [4, 22, 50, 84, 160],
];
// Heights (m) the tables above are anchored at, district to globe, on a log scale.
const ANCHORS = [3_000, 20_000, 75_000, 350_000, 1_400_000, 4_500_000, 12_000_000].map(Math.log10);

// How much each kind of layer deserves at each anchor height (district first).
const WEIGHTS = {
  air: [1.0, 1.0, 1.2, 1.4, 1.35, 0.78, 0.7],
  military: [1.4, 1.4, 1.5, 1.6, 1.55, 1.2, 0.9],
  ships: [0.8, 0.9, 1.1, 1.3, 1.2, 0.8, 0.6],
  fires: [0.5, 0.7, 1.0, 1.3, 1.45, 1.4, 1.1],
  earthquakes: [0.3, 0.4, 0.7, 1.1, 1.4, 1.6, 1.7],
  launches: [1.2, 1.2, 1.3, 1.4, 1.5, 1.6, 1.6],
  satellites: [0.1, 0.1, 0.2, 0.4, 1.0, 1.87, 1.9],
  transit: [1.5, 1.3, 0.8, 0.25, 0.05, 0.05, 0.05],
  rail: [1.2, 1.3, 1.3, 1.0, 0.5, 0.15, 0.05],
  cameras: [1.5, 1.1, 0.5, 0.15, 0.05, 0.05, 0.05],
  bikeshare: [1.2, 0.7, 0.2, 0.05, 0.05, 0.05, 0.05],
  alpr: [1.4, 1.1, 0.5, 0.15, 0.05, 0.05, 0.05],
  roads: [1.6, 0.9, 0.3, 0.1, 0.05, 0.05, 0.05],
};

export function kindOf(layer) {
  const id = layer.id;
  if (id === "military-flights") return "military";
  if (AIR_LAYERS.has(id)) return "air";
  if (id === "satellites" || id === "iss" || id.startsWith("sat-")) return "satellites";
  if (["baltic-ais", "norway-ships", "wa-ferries"].includes(id)) return "ships";
  if (id === "active-fires") return "fires";
  if (id === "earthquakes" || id === "emsc-quakes") return "earthquakes";
  if (id === "launches") return "launches";
  if (id === "transit") return "transit";
  if (id === "rail") return "rail";
  if (id === "bikeshare" || id === "scooters") return "bikeshare";
  if (id === "alpr") return "alpr";
  if (["finland-traffic", "california-traffic", "london-roadworks", "autobahn"].includes(id)) return "roads";
  if (layer.category === "Cameras") return "cameras";
  return null;
}

// Interpolate a district→globe table row at a height, on a log scale.
function along(values, height) {
  const h = Math.log10(Math.max(1, Number.isFinite(height) ? height : 12_000_000));
  const last = ANCHORS.length - 1;
  if (h <= ANCHORS[0]) return values[0];
  if (h >= ANCHORS[last]) return values[last];
  for (let i = 0; i < last; i++) {
    if (h <= ANCHORS[i + 1]) {
      const t = (h - ANCHORS[i]) / (ANCHORS[i + 1] - ANCHORS[i]);
      return values[i] + (values[i + 1] - values[i]) * t;
    }
  }
  return values[last];
}

export function canonicalDensity(value) {
  const pct = Math.max(0, Math.min(100, Number.isFinite(Number(value)) ? Number(value) : 25));
  return DENSITY_STOPS.reduce((best, stop) => (Math.abs(stop - pct) < Math.abs(best - pct) ? stop : best), 0);
}

const areaFactor = (width, height) => Math.max(0.4, Math.min(1.5, (width * height) / 1_440_000));

export function budgetsFor(height, density, width = 1440, screenHeight = 1000) {
  const stop = DENSITY_STOPS.indexOf(canonicalDensity(density));
  const factor = areaFactor(width, screenHeight);
  const labels = Math.max(1, Math.round(along(LABELS.map((row) => row[stop]), height) * factor));
  const boxes = Math.max(labels, Math.round(along(BOXES.map((row) => row[stop]), height) * factor));
  return { labels, boxes };
}

// Above about 15,000 km, everything but satellites gives way: the view is of orbits, not the ground.
function deepSpace(height) {
  if (height <= 15_000_000) return 1;
  if (height >= 25_000_000) return 0;
  const t = Math.log(height / 15_000_000) / Math.log(25 / 15);
  return 1 - t * t * (3 - 2 * t);
}

export function weightFor(kind, height) {
  const base = kind && WEIGHTS[kind] ? along(WEIGHTS[kind], height) : 1;
  return kind === "satellites" ? base + 0.4 * (1 - deepSpace(height)) : base * deepSpace(height);
}

/**
 * Share `budget` among groups of candidates (each sorted best first) in proportion to their weights;
 * a group that cannot use its share passes the rest on. Returns the picked candidates.
 */
export function allocate(groups, budget) {
  const live = groups.filter((group) => group.items.length && group.weight > 0);
  const taken = new Map(live.map((group) => [group, 0]));
  let left = budget;
  while (left > 0) {
    const open = live.filter((group) => taken.get(group) < group.items.length);
    if (!open.length) break;
    const total = open.reduce((sum, group) => sum + group.weight, 0);
    let given = 0;
    for (const group of open) {
      const share = Math.max(1, Math.floor((left * group.weight) / total));
      const room = group.items.length - taken.get(group);
      const add = Math.min(share, room, left - given);
      if (add <= 0) continue;
      taken.set(group, taken.get(group) + add);
      given += add;
    }
    if (!given) break;
    left -= given;
  }
  return live.flatMap((group) => group.items.slice(0, taken.get(group)));
}

// Opacity across the screen: full in the middle, fading towards the edges.
export function keyholeAlpha(x, y, width, height, kind) {
  const r = Math.hypot(x - width / 2, y - height / 2) / (0.5 * Math.min(width, height));
  const outside = 0.18;
  let alpha = 1;
  if (r > 0.55) {
    const t = Math.min(1, (r - 0.55) / 0.6);
    alpha = 1 - (1 - outside) * t * t * (3 - 2 * t);
  }
  return kind === "air" || kind === "military" ? Math.max(0.35, alpha) : alpha;
}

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
  const band = document.createElement("output");
  const contacts = document.createElement("output");
  const clock = document.createElement("time");
  overlay.append(coordinates, heading, band, contacts, clock);
  const fps = document.createElement("span");
  fps.id = "status-fps";
  fps.hidden = true;
  fps.title = "Frames drawn per second (` to hide). The globe draws only when something changes, so a still view reads low.";
  document.querySelector(".statusbar")?.insertBefore(fps, document.querySelector("#status-clock"));
  document.body.append(canvas, overlay);
  const context = canvas.getContext("2d");

  let state = { hud: false, detection: false, density: 25, fps: false };
  try {
    const stored = JSON.parse(localStorage.getItem(STORE));
    if (stored) {
      state = { hud: stored.hud === true, detection: stored.detection === true, fps: stored.fps === true,
        // Version 1 stored a label count (4–80), not a density stop: start those at the default.
        density: stored.version === VERSION ? canonicalDensity(stored.density) : 25 };
    }
  } catch { /* Use defaults in private sessions. */ }

  let lastDraw = 0;
  let lastHud = 0;
  let drawn = { labels: 0, boxes: 0 };
  let dirty = true;
  const lastView = new Cesium.Matrix4();
  layers.onChange(() => { dirty = true; });

  function updateHud() {
    if (!state.hud || viewer.isDestroyed()) return;
    const center = earth.center();
    const degrees = Math.round(Cesium.Math.toDegrees(viewer.camera.heading)) % 360;
    const height = Math.max(0, earth.cameraHeight());
    coordinates.value = `${center.lat.toFixed(3)}°, ${center.lon.toFixed(3)}° · ${Math.round(height).toLocaleString()} m`;
    heading.value = `HDG ${String(degrees).padStart(3, "0")}°`;
    band.value = (BAND_NAMES[bandFor(height)] ?? "").toUpperCase();
    contacts.value = state.detection ? `${drawn.boxes} TRACKS` : "";
    contacts.hidden = !state.detection;
    clock.textContent = `${new Date().toISOString().slice(11, 19)} UTC`;
  }

  function styleChanged() {
    canvas.hidden = !state.detection;
    overlay.hidden = !state.hud;
    fps.hidden = !state.fps;
    if (state.detection) { dirty = true; scene.requestRender(); }
    else if (context) context.clearRect(0, 0, canvas.width, canvas.height);
    updateHud();
  }

  function change(values) {
    state = { ...state, ...values };
    if ("density" in values) state.density = canonicalDensity(values.density);
    try { localStorage.setItem(STORE, JSON.stringify({ ...state, version: VERSION })); } catch { /* Presentation still updates. */ }
    styleChanged();
  }

  // Ground features do not move, so their positions are computed once per feature.
  const fixed = new WeakMap();
  const toward = new Cesium.Cartesian3();
  const screen = new Cesium.Cartesian2();
  const cartographic = new Cesium.Cartographic();

  function positionOf(st, feature, kind) {
    const properties = feature.properties;
    if (kind === "air" || kind === "military") {
      const live = air.positionOf(String(properties["ICAO address"] ?? properties.title ?? ""));
      if (live) return live;
    }
    if (kind === "satellites" && Number(properties["Altitude (km)"]) > 0) {
      const live = space.positionOf(feature);
      if (live) return live;
    }
    let position = fixed.get(feature);
    if (!position) {
      const [lon, lat] = feature.geometry.coordinates;
      position = Cesium.Cartesian3.fromDegrees(lon, lat, 25);
      fixed.set(feature, position);
    }
    return position;
  }

  function collect(width, height) {
    const bounds = viewer.camera.computeViewRectangle(earth.globe.ellipsoid);
    const occluder = new Cesium.EllipsoidalOccluder(earth.globe.ellipsoid, viewer.camera.positionWC);
    const cameraHeight = earth.cameraHeight();
    const groups = [];
    let total = 0;
    for (const st of layers.active()) {
      if (!st.features?.length) continue;
      const kind = kindOf(st.layer);
      const group = { id: st.layer.id, kind, weight: weightFor(kind, cameraHeight), items: [] };
      if (group.weight <= 0) continue;
      for (const feature of st.features) {
        if (feature.geometry?.type !== "Point" || (st.filter && !st.filter(feature))) continue;
        const [lon, lat] = feature.geometry.coordinates;
        if (kind !== "satellites" && bounds && !Cesium.Rectangle.contains(bounds, Cesium.Cartographic.fromDegrees(lon, lat, 0, cartographic))) continue;
        const position = positionOf(st, feature, kind);
        Cesium.Cartesian3.subtract(position, viewer.camera.positionWC, toward);
        if (Cesium.Cartesian3.dot(toward, viewer.camera.directionWC) <= 0 || !occluder.isPointVisible(position)) continue;
        const projected = Cesium.SceneTransforms.worldToWindowCoordinates(scene, position, screen);
        if (!projected || projected.x < 85 || projected.y < 85 || projected.x > width - 110 || projected.y > height - 50) continue;
        const title = String(feature.properties.title ?? "");
        group.items.push({ x: projected.x, y: projected.y, kind, text: title.length > 27 ? `${title.slice(0, 26)}…` : title,
          color: st.layer.color, distance: Math.hypot(projected.x - width / 2, projected.y - height / 2) });
        if (++total >= MAX_CANDIDATES) break;
      }
      group.items.sort((a, b) => a.distance - b.distance);
      groups.push(group);
      if (total >= MAX_CANDIDATES) break;
    }
    return groups;
  }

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
    const groups = collect(width, height);
    const budget = budgetsFor(earth.cameraHeight(), state.density, width, height);
    const labelled = allocate(groups, budget.labels);
    const chosen = new Set(labelled);
    const rest = groups.map((group) => ({ ...group, items: group.items.filter((item) => !chosen.has(item)) }));
    const plain = allocate(rest, Math.max(0, budget.boxes - labelled.length));

    context.font = "11px ui-monospace, monospace";
    const occupied = [];
    let labels = 0;
    let boxes = 0;
    for (const contact of labelled.sort((a, b) => a.distance - b.distance)) {
      const labelWidth = context.measureText(contact.text).width + 8;
      const box = { left: contact.x - 13, right: contact.x + 15 + labelWidth, top: contact.y - 13, bottom: contact.y + 13 };
      if (box.right > width - 14 || occupied.some((other) => box.left < other.right && box.right > other.left
          && box.top < other.bottom && box.bottom > other.top)) {
        plain.push(contact);
        continue;
      }
      occupied.push(box);
      context.globalAlpha = keyholeAlpha(contact.x, contact.y, width, height, contact.kind);
      context.strokeStyle = contact.color || "#86efe2";
      context.fillStyle = "#07151be0";
      context.fillRect(contact.x + 12, contact.y - 10, labelWidth, 16);
      context.strokeRect(contact.x - 10, contact.y - 10, 20, 20);
      context.fillStyle = contact.color || "#86efe2";
      context.fillText(contact.text, contact.x + 16, contact.y + 2);
      labels += 1;
      boxes += 1;
    }
    // Plain boxes, smaller, where nothing labelled already sits.
    for (const contact of plain) {
      if (occupied.some((other) => contact.x > other.left && contact.x < other.right && contact.y > other.top && contact.y < other.bottom)) continue;
      context.globalAlpha = 0.8 * keyholeAlpha(contact.x, contact.y, width, height, contact.kind);
      context.strokeStyle = contact.color || "#86efe2";
      context.strokeRect(contact.x - 6, contact.y - 6, 12, 12);
      boxes += 1;
    }
    context.globalAlpha = 1;
    drawn = { labels, boxes };
    canvas.dataset.contacts = String(labels);
    canvas.dataset.boxes = String(boxes);
  }

  // Draw at most about six times a second while the view moves, and once a second when it is still
  // (aircraft and satellites keep moving), not every frame.
  let frames = 0;
  scene.postRender.addEventListener(() => {
    frames += 1;
    const now = performance.now();
    if (state.hud && now - lastHud > 500) { lastHud = now; updateHud(); }
    if (!state.detection) return;
    const moved = !Cesium.Matrix4.equalsEpsilon(viewer.camera.viewMatrix, lastView, 1e-9);
    if ((moved || dirty) ? now - lastDraw > 160 : now - lastDraw > 1000) {
      Cesium.Matrix4.clone(viewer.camera.viewMatrix, lastView);
      dirty = false;
      lastDraw = now;
      drawContacts();
      updateHud();
    }
  });
  let fpsStarted = performance.now();
  setInterval(() => {
    if (document.hidden) return;
    updateHud();
    const now = performance.now();
    if (state.fps) fps.textContent = `FPS ${Math.round((frames * 1000) / Math.max(1, now - fpsStarted))}`;
    frames = 0;
    fpsStarted = now;
    // Moving aircraft and satellites need a fresh draw even when the globe itself is idle.
    if (state.detection && now - lastDraw > 1000) scene.requestRender();
  }, 1000);
  document.addEventListener("keydown", (event) => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey ||
        event.target.closest?.("input, textarea, select, [contenteditable]")) return;
    if (event.key === "`" || event.code === "Backquote") { event.preventDefault(); change({ fps: !state.fps }); return; }
    switch (event.key.toLowerCase()) {
      case "h": change({ hud: !state.hud }); break;
      case "d": change({ detection: !state.detection }); break;
    }
  });
  styleChanged();
  return { get settings() { return state; }, change, get drawn() { return drawn; } };
}
