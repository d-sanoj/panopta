// Camera viewsheds: when a camera is selected, draw what it sees. A glowing frustum runs from the
// camera's mast to the edge of its view, and the ground it covers is painted with its live video (HLS)
// or its latest snapshot, stretched over the footprint like a projector. Cameras that report a heading,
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

  function proxied(url) {
    const next = new URL(`${api}/media/image`, location.origin);
    next.searchParams.set("url", url);
    next.searchParams.set("_t", String(Math.floor(Date.now() / 15000)));
    return next.href;
  }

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

  async function draw() {
    if (!current) return;
    const { feature, aim } = current;
    const [lon, lat] = feature.geometry.coordinates;
    const ring = wedge(lon, lat, aim);
    const samples = [Cesium.Cartographic.fromDegrees(lon, lat), ...ring.map((v) => Cesium.Cartographic.fromDegrees(...v.ll))];
    try { await Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, samples); } catch { /* flat */ }
    if (!current || current.aim !== aim) return;
    const ground = (c) => (Number.isFinite(c.height) ? c.height : 0);
    const apex = Cesium.Cartesian3.fromDegrees(lon, lat, ground(samples[0]) + aim.mast);
    current.apex = apex;
    const positions = ring.map((v, i) => Cesium.Cartesian3.fromDegrees(v.ll[0], v.ll[1], ground(samples[i + 1]) + 1.2));
    const tint = Cesium.Color.fromCssColorString(current.layer.color || "#7be5fb");

    source.entities.removeAll();
    // The picture on the ground (or a translucent footprint until a picture arrives).
    current.footprint = source.entities.add({
      polygon: {
        hierarchy: new Cesium.PolygonHierarchy(positions),
        perPositionHeight: true,
        textureCoordinates: new Cesium.PolygonHierarchy(ring.map((v) => new Cesium.Cartesian2(...v.st))),
        material: current.material ?? tint.withAlpha(0.18),
      },
    });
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

  function setMaterial(image, isVideo = false) {
    if (!current) return;
    current.material = new Cesium.ImageMaterialProperty({ image, transparent: false, color: Cesium.Color.WHITE.withAlpha(0.94) });
    current.isVideo = isVideo;
    if (current.footprint) current.footprint.polygon.material = current.material;
    // Live video on the ground needs a new frame drawn for every video frame; a still needs one.
    if (isVideo) earth.governor.hold("viewshed", 30); else earth.governor.burst(800);
  }

  // Snapshots: load through this server (CORS), refresh every 15 s unless live video takes over.
  function snapshot(url) {
    const load = () => {
      if (!current || current.isVideo) return;
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.onload = () => { if (current && !current.isVideo && current.photo === url) setMaterial(image); };
      image.src = proxied(url);
    };
    current.photo = url;
    load();
    current.timer = setInterval(load, 15000);
  }

  // Live video: the info panel's <video> element, once it has frames.
  document.addEventListener("earth:media", (event) => {
    const { feature, element } = event.detail;
    if (!current || current.feature !== feature || !(element instanceof HTMLVideoElement)) return;
    const use = () => { if (current?.feature === feature) setMaterial(element, true); };
    if (element.readyState >= 2) use(); else element.addEventListener("loadeddata", use, { once: true });
  });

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
        } }, "Overview")));
  }

  function show(feature, layer) {
    clear();
    if (feature.geometry?.type !== "Point") return null;
    const key = keyOf(feature, layer);
    const base = geometryOf(feature, layer);
    const saved = loadAims()[key];
    current = { key, feature, layer, known: base.known || Boolean(saved), aim: { ...base, ...(saved ?? {}) } };
    if (feature.properties.photo) snapshot(feature.properties.photo);
    draw();
    return controls();
  }

  function clear() {
    earth.governor.release("viewshed");
    if (current) { clearInterval(current.timer); clearTimeout(current.redraw); }
    current = null;
    looking = null;
    source.entities.removeAll();
  }

  return { show, clear, lookThrough, get current() { return current; } };
}
