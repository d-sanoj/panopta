// Camera viewsheds: when a camera is selected, draw what it sees. A glowing frustum runs from the
// camera's mast to the edge of its view, and the ground it covers is outlined (its video or snapshot
// plays in the info panel). Cameras that report a heading,
// field of view and range use them; for the rest you aim it yourself, and the aim is remembered.

import { Cesium } from "./scene.js";

const AIM_STORE = "panopta.earth.aim";
const COMPASS = { north: 0, northeast: 45, east: 90, southeast: 135, south: 180, southwest: 225, west: 270, northwest: 315 };

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

function loadAims() { try { return JSON.parse(localStorage.getItem(AIM_STORE) || "{}"); } catch { return {}; } }

// Default view geometry from what the source reports.
function geometryOf(feature, layer) {
  const p = feature.properties;
  let heading = Number(p["Heading (°)"]);
  let known = Number.isFinite(heading);
  if (!known && typeof p.Facing === "string") {
    const word = p.Facing.toLowerCase().replace(/[^a-z]/g, "").replace(/bound$/, "");
    if (word in COMPASS) { heading = COMPASS[word]; known = true; }
  }
  const mountain = layer.id === "alertca-cameras" || layer.id === "volcano-cameras";
  return {
    heading: known ? heading : 0,
    known,
    fov: Number(p["Field of view (°)"]) || (mountain ? 50 : 62),
    range: Number(p["Range (m)"]) || (mountain ? 9000 : 220),
    mast: mountain ? 25 : 9,
  };
}

export function createViewshed(earth, { api }) {
  const { viewer, scene } = earth;
  const source = new Cesium.CustomDataSource("viewshed");
  viewer.dataSources.add(source);
  let current = null; // { key, feature, layer, aim, ground, media, timer }
  let looking = null;

  const keyOf = (feature, layer) => `${layer.id}|${feature.properties.title ?? feature.geometry.coordinates.join(",")}`;

  // Wedge vertices (lon, lat) from the camera out to `range`, across the field of view.
  function wedge(lon, lat, aim, steps = 12) {
    const near = Math.max(4, aim.range * 0.06);
    const metersPerLat = 111320;
    const metersPerLon = 111320 * Math.cos((lat * Math.PI) / 180);
    const at = (bearing, distance) => {
      const rad = (bearing * Math.PI) / 180;
      return [lon + (Math.sin(rad) * distance) / metersPerLon, lat + (Math.cos(rad) * distance) / metersPerLat];
    };
    const farArc = [];
    const nearArc = [];
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const bearing = aim.heading - aim.fov / 2 + f * aim.fov;
      farArc.push({ ll: at(bearing, aim.range), st: [f, 1] });
      nearArc.push({ ll: at(bearing, near), st: [f, 0] });
    }
    // Polygon ring: near arc left→right, then far arc right→left.
    return [...nearArc, ...farArc.reverse()];
  }

  // Terrain heights for the wedge. "Most detailed" needs tile availability, which this app's keyless
  // terrain does not publish, so fall back to a fixed level, then to whatever terrain is loaded.
  async function groundHeights(samples) {
    try { await Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, samples); if (samples.every((c) => Number.isFinite(c.height))) return; } catch { /* next */ }
    try { await Cesium.sampleTerrain(viewer.terrainProvider, 13, samples); if (samples.every((c) => Number.isFinite(c.height))) return; } catch { /* next */ }
    for (const c of samples) if (!Number.isFinite(c.height)) c.height = scene.globe.getHeight(c) ?? 0;
  }

  async function draw() {
    if (!current) return;
    const { feature, aim } = current;
    const [lon, lat] = feature.geometry.coordinates;
    const ring = wedge(lon, lat, aim);
    const samples = [Cesium.Cartographic.fromDegrees(lon, lat), ...ring.map((v) => Cesium.Cartographic.fromDegrees(...v.ll))];
    await groundHeights(samples);
    if (!current || current.aim !== aim) return;
    const ground = (c) => (Number.isFinite(c.height) ? c.height : 0);
    const apex = Cesium.Cartesian3.fromDegrees(lon, lat, ground(samples[0]) + aim.mast);
    current.apex = apex;
    const positions = ring.map((v, i) => Cesium.Cartesian3.fromDegrees(v.ll[0], v.ll[1], ground(samples[i + 1]) + 1.2));
    const tint = Cesium.Color.fromCssColorString(current.layer.color || "#7be5fb");

    source.entities.removeAll();
    // The picture on the ground (or a translucent footprint until a picture arrives). Drawn without a
    // depth test: from high up, looking straight down, Cesium shows coarser terrain that can rise above
    // the footprint's finely sampled heights and hide it, so it would only appear in close 3D views.
    current.wedge = { positions, tint };
    drawFootprint();
    // Frustum: the mast, both side edges, and the far edge.
    const glow = new Cesium.PolylineGlowMaterialProperty({ color: tint, glowPower: 0.25 });
    const far = positions.slice(positions.length / 2);
    source.entities.add({ polyline: { positions: [apex, positions[0]], width: 3, material: glow, arcType: Cesium.ArcType.NONE } });
    source.entities.add({ polyline: { positions: [apex, positions[positions.length / 2 - 1]], width: 3, material: glow, arcType: Cesium.ArcType.NONE } });
    source.entities.add({ polyline: { positions: [apex, far[0]], width: 2, material: glow, arcType: Cesium.ArcType.NONE } });
    source.entities.add({ polyline: { positions: [apex, far.at(-1)], width: 2, material: glow, arcType: Cesium.ArcType.NONE } });
    source.entities.add({ polyline: { positions: far, width: 2.5, material: glow } });
    source.entities.add({
      position: apex,
      point: { pixelSize: 9, color: tint, outlineColor: Cesium.Color.WHITE, outlineWidth: 2, disableDepthTestDistance: Number.POSITIVE_INFINITY },
      polyline: { positions: [apex, Cesium.Cartesian3.fromDegrees(lon, lat, ground(samples[0]))], width: 1.5, material: tint.withAlpha(0.6) },
    });
  }

  let footprint = null; // the outline of the covered ground
  function removeFootprint() {
    if (footprint) { scene.primitives.remove(footprint); footprint = null; }
  }
  // The covered ground as an outline (the picture itself plays in the info panel). Drawn without a
  // depth test so coarse terrain seen from high up cannot hide it: visible in 2D and in 3D.
  function drawFootprint() {
    removeFootprint();
    if (!current?.wedge) return;
    const { positions, tint } = current.wedge;
    footprint = scene.primitives.add(new Cesium.Primitive({
      geometryInstances: new Cesium.GeometryInstance({
        geometry: new Cesium.PolylineGeometry({ positions: [...positions, positions[0]], width: 2.5, arcType: Cesium.ArcType.NONE }),
      }),
      appearance: new Cesium.PolylineMaterialAppearance({
        material: Cesium.Material.fromType("Color", { color: tint.withAlpha(0.95) }),
        renderState: { depthTest: { enabled: false }, depthMask: false },
      }),
      asynchronous: false,
    }));
    earth.governor.burst(600);
  }

  function saveAim() {
    if (!current) return;
    const aims = loadAims();
    aims[current.key] = { heading: current.aim.heading, fov: current.aim.fov, range: current.aim.range };
    try { localStorage.setItem(AIM_STORE, JSON.stringify(aims)); } catch { /* private mode */ }
  }

  function setAim(change) {
    if (!current) return;
    current.aim = { ...current.aim, ...change };
    saveAim();
    clearTimeout(current.redraw);
    current.redraw = setTimeout(draw, 60);
    if (looking) lookThrough();
  }

  // Put the viewer's camera on the mast, looking where the camera looks.
  function lookThrough() {
    if (!current?.apex) return;
    looking = current.key;
    const { aim } = current;
    const pitch = -Math.atan2(aim.mast + 2, Math.max(20, aim.range * 0.45));
    viewer.camera.flyTo({
      destination: current.apex,
      orientation: { heading: Cesium.Math.toRadians(aim.heading), pitch, roll: 0 },
      duration: 1.6,
    });
  }

  function controls() {
    const { aim, known } = current;
    const output = (text) => el("output", {}, text);
    const slider = (label, key, min, max, step, unit) => {
      const out = output(`${Math.round(aim[key])}${unit}`);
      return el("label", { class: "range" }, el("span", {}, label), out,
        el("input", { type: "range", min, max, step, value: aim[key], "aria-label": label,
          oninput: (event) => { const value = Number(event.target.value); out.textContent = `${Math.round(value)}${unit}`; setAim({ [key]: value }); } }));
    };
    return el("div", { class: "viewshed-controls" },
      el("p", { class: "drawer-note" }, known ? "Viewshed from the direction this source reports. Adjust it if the picture disagrees."
        : "This source doesn't say which way the camera points: turn the heading until the ground picture matches the video."),
      slider("Heading", "heading", 0, 359, 1, "°"),
      slider("Field of view", "fov", 10, 120, 1, "°"),
      slider("Range", "range", 40, current.layer.id === "alertca-cameras" ? 30000 : 2000, 10, " m"),
      el("div", { class: "actions" },
        el("button", { type: "button", class: "button is-primary", onclick: lookThrough }, "👁 Look through"),
        el("button", { type: "button", class: "button", onclick: () => {
          const [lon, lat] = current.feature.geometry.coordinates;
          earth.flyTo({ lon, lat, range: Math.max(300, current.aim.range * 1.6), heading: current.aim.heading - 150, pitch: -38 });
        } }, "🗺 Coverage in 3D")));
  }

  function show(feature, layer) {
    clear();
    if (feature.geometry?.type !== "Point") return null;
    const key = keyOf(feature, layer);
    const base = geometryOf(feature, layer);
    const saved = loadAims()[key];
    current = { key, feature, layer, known: base.known || Boolean(saved), aim: { ...base, ...(saved ?? {}) } };
    draw();
    return controls();
  }

  function clear() {
    earth.governor.release("viewshed");
    if (current) clearTimeout(current.redraw);
    current = null;
    looking = null;
    removeFootprint();
    source.entities.removeAll();
  }

  return { show, clear, lookThrough, get current() { return current; } };
}
