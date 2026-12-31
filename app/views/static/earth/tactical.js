// Tactical display: brackets with names on what is in view, and a line of camera telemetry. The screen has room for only
// so many names, so this decides how many there are from this height, how they are shared between the kinds of things in
// view, and how visible each one is. All of that is pure and stands first; createTacticalDisplay draws it.

import { AIR_LAYERS } from "./air.js";
import { VESSEL_LAYERS } from "./bridge.js";
import { Cesium } from "./scene.js";
import { BAND_NAMES, bandFor } from "./smart.js";

const STORE = "panopta.display.tactical";
const VERSION = 2;
const MAX_CANDIDATES = 4000; // things looked at for one drawing: it is redone six times a second while the view moves

export const DENSITY_STOPS = [0, 25, 50, 75, 100];
export const DENSITY_NAMES = ["Minimal", "Sparse", "Balanced", "Dense", "All"];
const USUAL_DENSITY = 25;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const smoothstep = (from, to, value) => { const t = clamp((value - from) / (to - from), 0, 1); return t * t * (3 - 2 * t); };

/** The density stop nearest to a value; the usual one when it is not a number. */
export function canonicalDensity(value) {
  const number = value === null || value === "" ? NaN : Number(value);
  if (!Number.isFinite(number)) return USUAL_DENSITY;
  return DENSITY_STOPS.reduce((best, stop) => (Math.abs(stop - number) < Math.abs(best - number) ? stop : best));
}

// --- How many --------------------------------------------------------------------------------------

// At "All" on a 1440 x 1000 window near the ground: names (some 100 x 26 px with their bracket) may cover a quarter of the
// screen, and there is one bracket for every 60 x 60 px. From orbit things crowd together on the Earth's disc, a part of it.
const SCREEN = 1440 * 1000;
const MOST = { labels: [140, 64], boxes: [420, 160] }; // [near the ground, from orbit]
const LEAST = { labels: 0.04, boxes: 0.02 }; // the share that "Minimal" keeps
const CURVE = 1.4; // above 1, so that the first stops stay calm and most of the growth is at the end
const GROUND = 3.3, ORBIT = 7; // log10 of 2 km and of 10,000 km

/** How many labelled brackets and how many brackets in all to draw from a camera height (m) at a density (0 to 100). */
export function budgetsFor(height, density, width = 1440, screenHeight = 1000) {
  const far = Number.isFinite(height) ? smoothstep(GROUND, ORBIT, Math.log10(Math.max(1, height))) : 0;
  const room = clamp((width * screenHeight) / SCREEN || 1, 0.35, 2);
  const grown = (Number.isFinite(density) ? clamp(density, 0, 100) / 100 : USUAL_DENSITY / 100) ** CURVE;
  // Between the two ends the number falls by an equal share, not an equal count, for each step outwards.
  const count = ([near, orbit], least) => near * (orbit / near) ** far * room * (least + (1 - least) * grown);
  const labels = Math.max(1, Math.round(count(MOST.labels, LEAST.labels)));
  return { labels, boxes: Math.max(labels, Math.round(count(MOST.boxes, LEAST.boxes))) };
}

// --- What matters ----------------------------------------------------------------------------------

const KIND_OF_ID = new Map(Object.entries({
  fires: ["active-fires", "canada-active-fires", "nsw-fires", "fire-perimeters"],
  earthquakes: ["earthquakes", "emsc-quakes", "japan-quakes", "nz-quakes"],
  satellites: ["satellites", "iss"], launches: ["launches"], transit: ["transit"], rail: ["rail"], bikeshare: ["bikeshare", "scooters"], alpr: ["alpr"],
  roads: ["finland-traffic", "london-roadworks", "autobahn", "california-traffic", "ndw-speeds"],
}).flatMap(([kind, ids]) => ids.map((id) => [id, kind])));

/** The kind of thing a layer shows, or null for one without a rule of its own. */
export function kindOf(layer) {
  const id = layer?.id ?? "";
  if (id === "military-flights") return "military";
  if (AIR_LAYERS.has(id)) return "air";
  if (VESSEL_LAYERS.has(id)) return "ships";
  if (id.startsWith("sat-")) return "satellites";
  return KIND_OF_ID.get(id) ?? (layer?.category === "Cameras" ? "cameras" : null);
}

// Where each kind reads best: the camera height in metres, how many powers of ten to either side it still does, how much it
// matters there, and what it keeps far from there.
const READS_BEST = {
  bikeshare: [1500, 0.6, 0.8, 0.05], alpr: [2000, 0.6, 0.8, 0.05], cameras: [3000, 0.7, 1, 0.08], transit: [3000, 0.8, 1.2, 0.08],
  roads: [6000, 0.8, 0.9, 0.08], rail: [25_000, 0.9, 1, 0.15], ships: [150_000, 1.1, 1.1, 0.3], air: [300_000, 1.3, 1.3, 0.4],
  military: [400_000, 1.4, 1.6, 0.5], fires: [1_500_000, 0.9, 1, 0.15], earthquakes: [4_000_000, 0.9, 1, 0.2], launches: [5_000_000, 0.9, 1, 0.2],
  satellites: [20_000_000, 0.9, 1.6, 0.1],
};
// Beyond these heights the Earth is a small disc among the satellites, and nothing on it can be pointed at.
const FADE_FROM = 15_000_000, FADE_TO = 25_000_000;

/** How much a kind of thing matters at a camera height, about 0 to 1.6: a bell curve over the logarithm of the height. */
export function weightFor(kind, height) {
  const bell = Object.hasOwn(READS_BEST, kind ?? "") ? READS_BEST[kind] : null;
  if (!Number.isFinite(height)) return 1;
  const orbiting = kind === "satellites", seen = orbiting ? 1 : 1 - smoothstep(FADE_FROM, FADE_TO, height);
  if (!bell) return seen;
  const [best, reach, peak, floor] = bell;
  // Satellites are at their best from there on outwards.
  const away = orbiting && height >= best ? 0 : Math.log10(Math.max(1, height) / best) / reach;
  return seen * (floor + (peak - floor) * Math.exp(-0.5 * away * away));
}

/**
 * Picks at most `budget` items from groups of { weight, items (best first) }, in proportion to the weights. What a group cannot use
 * goes to the others, and every group with a claim gets one when there is enough for all. Gives the picked items, group by group.
 *
 * A level rises: at level v a group holds weight × v, but at least one and at most all it has. The sum is a chain of straight lines
 * that bend where a group passes one or runs out, so the level that spends the budget is found by walking those bends once.
 */
export function allocate(groups, budget) {
  const claims = groups.filter((group) => group.weight > 0 && group.items.length);
  const slots = Math.max(0, Math.floor(budget) || 0);
  if (claims.reduce((sum, { items }) => sum + items.length, 0) <= slots) return claims.flatMap(({ items }) => items);
  if (claims.length >= slots) { // one each for the heaviest
    const chosen = new Set([...claims].sort((a, b) => b.weight - a.weight).slice(0, slots));
    return claims.filter((group) => chosen.has(group)).map(({ items }) => items[0]);
  }
  const bends = claims.flatMap(({ weight, items }) => [[1 / weight, weight], [items.length / weight, -weight]]).sort((a, b) => a[0] - b[0]);
  let level = 0, held = claims.length, slope = 0;
  for (const [at, change] of bends) {
    const reached = held + slope * (at - level);
    if (reached >= slots) break;
    held = reached;
    level = at;
    slope += change;
  }
  if (slope > 0) level += (slots - held) / slope;
  // Whole numbers: each its share rounded down, and what is left over to those that lost most by it.
  const shares = claims.map(({ weight, items }) => {
    const exact = clamp(weight * level, 1, items.length), whole = Math.floor(exact + 1e-9);
    return { items, whole, lost: exact - whole };
  });
  let left = slots - shares.reduce((sum, { whole }) => sum + whole, 0);
  for (const share of [...shares].sort((a, b) => b.lost - a.lost)) {
    if (left <= 0) break;
    if (share.whole < share.items.length) { share.whole++; left--; }
  }
  return shares.flatMap(({ items, whole }) => items.slice(0, whole));
}

// --- How visible -----------------------------------------------------------------------------------

const CLEAR = 0.3; // the part of the way to the edge that stays fully clear
const EDGE = 0.22, MOVING_EDGE = 0.6; // aircraft cross the whole screen, so they must be seen coming

/** Opacity of a bracket: 1 in the middle of the screen, falling smoothly in an oval towards a faint edge. */
export function cockpitFade(x, y, width, height, kind) {
  const out = Math.hypot((2 * x) / width - 1, (2 * y) / height - 1);
  const edge = kind === "air" || kind === "military" ? MOVING_EDGE : EDGE;
  return 1 - (1 - edge) * smoothstep(CLEAR, 1, out);
}

// --- The display -----------------------------------------------------------------------------------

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
      context.globalAlpha = cockpitFade(contact.x, contact.y, width, height, contact.kind);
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
      context.globalAlpha = 0.8 * cockpitFade(contact.x, contact.y, width, height, contact.kind);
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
  // H, D and ` are bound in shortcuts.js.
  styleChanged();
  return { get settings() { return state; }, change, get drawn() { return drawn; } };
}
