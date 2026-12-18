// A selected camera has an estimated coverage outline and a 3D plane that shares the card's media.

import { TO_HORIZON } from "./farside.js";
import { Cesium, sampleGround } from "./scene.js";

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
  let heading = p["Heading (°)"];
  let known = heading != null && heading !== "" && Number.isFinite(Number(heading));
  if (!known && typeof p.Facing === "string") {
    const word = p.Facing.toLowerCase().replace(/[^a-z]/g, "").replace(/bound$/, "");
    if (word in COMPASS) { heading = COMPASS[word]; known = true; }
  }
  const mountain = layer.id === "alertca-cameras" || layer.id === "volcano-cameras";
  return {
    heading: known ? Number(heading) : 0,
    known,
    fov: Number(p["Field of view (°)"]) || (mountain ? 50 : 62),
    range: Number(p["Range (m)"]) || (mountain ? 9000 : 220),
    mast: mountain ? 25 : 9,
    pitch: -8,
    // Metres the camera really is from where the source puts it, set with the 3D gizmo.
    offsetEast: 0,
    offsetNorth: 0,
  };
}

export function createViewshed(earth) {
  const { viewer, scene } = earth;
  const source = new Cesium.CustomDataSource("viewshed");
  viewer.dataSources.add(source);
  let current = null;
  let looking = null;
  let projection = null;
  let tether = null;
  let stopVideoFrames = null;

  // The camera's position after any calibration offset.
  function origin(state) {
    const [lon, lat] = state.feature.geometry.coordinates;
    const { offsetEast = 0, offsetNorth = 0 } = state.aim;
    return [lon + offsetEast / (111320 * Math.cos((lat * Math.PI) / 180)), lat + offsetNorth / 111320];
  }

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

  // Terrain heights for the wedge.
  async function groundHeights(samples) {
    await sampleGround(viewer, samples);
  }

  async function draw() {
    if (!current) return;
    const { aim } = current;
    const [lon, lat] = origin(current);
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
    projection = null;
    tether = null;
    current.wedge = { positions, tint };
    drawFootprint();
    drawProjection();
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
      point: { pixelSize: 9, color: tint, outlineColor: Cesium.Color.WHITE, outlineWidth: 2, disableDepthTestDistance: TO_HORIZON },
      polyline: { positions: [apex, Cesium.Cartesian3.fromDegrees(lon, lat, ground(samples[0]))], width: 1.5, material: tint.withAlpha(0.6) },
    });
    api.onDraw?.();
  }

  let footprint = null; // the outline of the covered ground
  function removeFootprint() {
    if (footprint) { scene.primitives.remove(footprint); footprint = null; }
  }
  // The covered ground as an outline (the picture itself plays in the info panel). Drawn without a
  // depth test so coarse terrain seen from high up cannot hide it: visible in 2D and in 3D.
  function drawFootprint() {
    removeFootprint();
    if (!current?.wedge || !current.coverage) return;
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

  function drawProjection() {
    if (projection) source.entities.remove(projection);
    if (tether) source.entities.remove(tether);
    projection = null;
    tether = null;
    stopVideoFrames?.();
    stopVideoFrames = null;
    const state = current;
    if (!state?.project || !state.media || !state.apex) {
      earth.governor.kick();
      return;
    }
    const { aim, media, apex } = state;
    const { Cartesian2, Cartesian3, Matrix3, Matrix4, Transforms, Quaternion } = Cesium;
    const heading = Cesium.Math.toRadians(aim.heading);
    const pitch = Cesium.Math.toRadians(aim.pitch);
    const forward = new Cartesian3(Math.sin(heading) * Math.cos(pitch), Math.cos(heading) * Math.cos(pitch), Math.sin(pitch));
    const right = new Cartesian3(Math.cos(heading), -Math.sin(heading), 0);
    const up = Cartesian3.cross(right, forward, new Cartesian3());
    const frame = Transforms.eastNorthUpToFixedFrame(apex);
    const axis = (local) => Matrix4.multiplyByPointAsVector(frame, local, new Cartesian3());
    const worldRight = axis(right);
    const worldUp = axis(up);
    const normal = Cartesian3.negate(axis(forward), new Cartesian3());
    const facing = (x, z) => Quaternion.fromRotationMatrix(Matrix3.fromColumnMajorArray([
      ...Cartesian3.pack(x, []), ...Cartesian3.pack(worldUp, []), ...Cartesian3.pack(z, []),
    ]));
    const front = facing(worldRight, normal);
    const reverse = facing(Cartesian3.negate(worldRight, new Cartesian3()), Cartesian3.negate(normal, new Cartesian3()));
    const distance = Cesium.Math.clamp(aim.range * 0.18, 12, 100);
    const aspect = (media.videoWidth || media.naturalWidth) / (media.videoHeight || media.naturalHeight) || 16 / 9;
    const width = Cesium.Math.clamp(distance * Math.tan(Cesium.Math.toRadians(aim.fov / 2)) * 2, 8, 72);
    const height = width / Cesium.Math.clamp(aspect, 0.5, 3);
    // Put the monitor above the mast so the full picture remains readable from the ground.
    const offset = Cartesian3.multiplyByScalar(forward, distance, new Cartesian3());
    offset.z = Math.max(offset.z, height / 2 + 3);
    const position = Matrix4.multiplyByPoint(frame, offset, new Cartesian3());
    const eye = new Cartesian3();
    projection = source.entities.add({
      position,
      // Keep the frame readable from either side without rotating the plane toward the viewer.
      orientation: new Cesium.CallbackProperty(() =>
        Cartesian3.dot(Cartesian3.subtract(viewer.camera.positionWC, position, eye), normal) >= 0 ? front : reverse, false),
      plane: {
        plane: new Cesium.Plane(Cartesian3.UNIT_Z, 0),
        dimensions: new Cartesian2(width, height),
        material: new Cesium.ImageMaterialProperty({ image: media }),
        outline: true,
        outlineColor: state.wedge.tint,
      },
    });
    const bottom = Cartesian3.subtract(position, Cartesian3.multiplyByScalar(worldUp, height / 2, new Cartesian3()), new Cartesian3());
    tether = source.entities.add({ polyline: {
      positions: [apex, bottom], width: 2, arcType: Cesium.ArcType.NONE,
      material: new Cesium.PolylineGlowMaterialProperty({ color: state.wedge.tint, glowPower: 0.28 }),
    } });
    earth.governor.kick();
    if (!(media instanceof HTMLVideoElement)) return;

    function playback() {
      if (media.paused || media.ended) earth.governor.release("camera-video");
      else earth.governor.hold("camera-video", 20);
    }
    const events = ["playing", "pause", "ended", "waiting"];
    for (const name of events) media.addEventListener(name, playback);
    playback();
    stopVideoFrames = () => {
      for (const name of events) media.removeEventListener(name, playback);
      earth.governor.release("camera-video");
    };
  }

  document.addEventListener("earth:media", ({ detail }) => {
    if (current?.feature !== detail.feature) return;
    current.media = detail.element;
    current.mediaStatus.textContent = detail.element ? "" : "The feed is unavailable for 3D projection.";
    drawProjection();
  });

  function saveAim() {
    if (!current) return;
    const aims = loadAims();
    const { heading, fov, range, pitch, mast, offsetEast, offsetNorth } = current.aim;
    aims[current.key] = { heading, fov, range, pitch, mast, offsetEast, offsetNorth };
    try { localStorage.setItem(AIM_STORE, JSON.stringify(aims)); } catch { /* private mode */ }
  }

  function setAim(change) {
    if (!current) return;
    current.aim = { ...current.aim, ...change };
    saveAim();
    syncControls();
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
    sliders = [];
    const slider = (label, key, min, max, step, unit) => {
      const out = output(`${Math.round(aim[key])}${unit}`);
      const input = el("input", { "data-control": "camera-aim.adjust", type: "range", min, max, step, value: aim[key], "aria-label": label,
        oninput: (event) => { const value = Number(event.target.value); out.textContent = `${Math.round(value)}${unit}`; setAim({ [key]: value }); } });
      sliders.push({ key, input, out, unit });
      return el("label", { class: "range" }, el("span", {}, label), out, input);
    };
    const adjust = el("button", { "data-control": "camera-aim.handles", type: "button", class: "button", "aria-pressed": "false", onclick: () => {
      const on = api.gizmo?.setActive(!api.gizmo.active);
      adjust.setAttribute("aria-pressed", String(Boolean(on)));
      adjust.classList.toggle("is-on", Boolean(on));
      if (on) {
        const [lon, lat] = origin(current);
        earth.flyTo({ lon, lat, range: Math.max(120, current.aim.range * 0.9), heading: current.aim.heading - 140, pitch: -32 });
      }
    } }, "✥ Adjust in 3D");
    const toggle = (id, label, key, refresh) => el("label", { class: "camera-toggle" },
      el("span", {}, label),
      el("input", { "data-control": id, type: "checkbox", checked: current[key],
        onchange: (event) => { current[key] = event.target.checked; refresh(); earth.governor.kick(); } }));
    return el("div", { class: "viewshed-controls" },
      el("p", { class: "drawer-note" }, known ? "Viewshed from the direction this source reports. Adjust it if the picture disagrees."
        : "Estimated coverage. Adjust the heading to match the camera’s view."),
      toggle("camera-aim.project", "Project feed in 3D", "project", drawProjection),
      toggle("camera-aim.outline", "Coverage outline", "coverage", drawFootprint),
      current.mediaStatus,
      slider("Heading", "heading", 0, 359, 1, "°"),
      slider("Projection pitch", "pitch", -40, 25, 1, "°"),
      slider("Field of view", "fov", 10, 120, 1, "°"),
      slider("Range", "range", 40, current.layer.id === "alertca-cameras" ? 30000 : 2000, 10, " m"),
      el("div", { class: "actions" },
        adjust,
        el("button", { "data-control": "camera-aim.reset", type: "button", class: "button", onclick: () => {
          setAim(geometryOf(current.feature, current.layer));
          const aims = loadAims();
          delete aims[current.key];
          try { localStorage.setItem(AIM_STORE, JSON.stringify(aims)); } catch { /* private mode */ }
        } }, "Reset")),
      el("p", { class: "drawer-note gizmo-note" }, "In 3D: drag the cyan ring to turn, the pink ring to tilt, the arrows to move the camera or raise the mast, the yellow knob for range and the white knobs for the field of view."),
      el("div", { class: "actions" },
        el("button", { "data-control": "camera-aim.look-through", type: "button", class: "button is-primary", onclick: lookThrough }, "👁 Look through"),
        el("button", { "data-control": "camera-aim.view", type: "button", class: "button", onclick: () => {
          const [lon, lat] = current.feature.geometry.coordinates;
          earth.flyTo({ lon, lat, range: Math.max(300, current.aim.range * 1.6), heading: current.aim.heading - 150, pitch: -38 });
        } }, "🗺 Coverage in 3D")));
  }

  // Sliders follow changes made with the 3D gizmo.
  let sliders = [];
  function syncControls() {
    for (const { key, input, out, unit } of sliders) {
      const value = current?.aim[key];
      if (!Number.isFinite(value) || Number(input.value) === value) continue;
      input.value = value;
      out.textContent = `${Math.round(value)}${unit}`;
    }
  }

  function show(feature, layer) {
    clear();
    if (feature.geometry?.type !== "Point") return null;
    const key = keyOf(feature, layer);
    const base = geometryOf(feature, layer);
    const saved = loadAims()[key];
    const mediaStatus = el("p", { class: "drawer-note", role: "status" });
    if (!feature.properties.photo && !feature.properties["Live HLS"]) mediaStatus.textContent = "This source has no projectable feed.";
    current = { key, feature, layer, known: base.known || Boolean(saved), project: true, coverage: true,
      aim: { ...base, ...(saved ?? {}) }, mediaStatus };
    draw();
    return controls();
  }

  function clear() {
    api.gizmo?.setActive(false);
    sliders = [];
    earth.governor.release("viewshed");
    stopVideoFrames?.();
    stopVideoFrames = null;
    if (current) clearTimeout(current.redraw);
    current = null;
    looking = null;
    projection = null;
    tether = null;
    removeFootprint();
    source.entities.removeAll();
  }

  const api = { show, clear, lookThrough, setAim, gizmo: null, onDraw: null,
    get current() { return current; }, get projection() { return projection; } };
  return api;
}
