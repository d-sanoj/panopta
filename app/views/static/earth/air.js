// Aircraft at their real altitude: plane symbols turned to their track, moved forward between feed
// updates, 3D airliners for the ones near the camera, and a flight view (chase or cockpit camera,
// flown path as a glowing ribbon with a curtain to the ground, and a telemetry panel).

import { Cesium } from "./scene.js";
import * as icons from "./icons.js";
import { airlinerUrlOnce } from "./models.js";
import { LinePrimitive, rgbOf } from "./sky.js";

export const AIR_LAYERS = new Set(["flights", "military-flights", "emergency-squawks", "sdr"]);
const KNOTS = 0.514444;
const FEET = 0.3048;
const R = 6371008.8;
const RAD = Math.PI / 180;
const MODEL_RANGE = 90000; // meters from the camera within which aircraft become 3D models
const MAX_MODELS = 40;

function travel(lon, lat, bearing, meters) {
  const d = meters / R, p1 = lat * RAD, b = bearing * RAD;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [((l2 / RAD + 540) % 360) - 180, p2 / RAD];
}

const unit = (lon, lat) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)];
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
function slerp(a, b, w, f) {
  if (w < 1e-9) return a;
  const s = Math.sin(w), wa = Math.sin((1 - f) * w) / s, wb = Math.sin(f * w) / s;
  return [a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb];
}
const lonLatOf = (v) => [Math.atan2(v[1], v[0]) / RAD, Math.atan2(v[2], Math.hypot(v[0], v[1])) / RAD];
// Height of a route bow at its middle, in meters: higher for longer flights (the overview look).
const bowPeak = (km) => 1000 * Math.min(1600, 40 + 0.16 * km);
// 0 when zoomed out (aircraft ride on lifted route bows, heights exaggerated), 1 from about 16 km up
// close (real positions and heights), eased in between.
function nearness(zoom) {
  const x = Math.max(0, Math.min(1, (zoom - 7.5) / 2.5));
  return x * x * (3 - 2 * x);
}

function planeFrom(feature, now = performance.now()) {
  const p = feature.properties;
  const [lon, lat] = feature.geometry.coordinates;
  const feet = Number(p["Barometric altitude (ft)"]);
  let route = null;
  if ([p._from_lon, p._from_lat, p._to_lon, p._to_lat].every(Number.isFinite)) {
    const from = unit(p._from_lon, p._from_lat), to = unit(p._to_lon, p._to_lat);
    const w = angle(from, to);
    if (w > 0.002) route = { from, to, w, km: (w * R) / 1000 };
  }
  return {
    route,
    lon, lat,
    alt: Number.isFinite(feet) ? Math.max(0, feet * FEET) : 0,
    onGround: p["Barometric altitude (ft)"] === "ground" || (Number.isFinite(feet) && feet <= 0),
    speed: (Number(p["Ground speed (kt)"]) || 0) * KNOTS,
    track: Number(p["Track (°)"]),
    vs: Number(p["Vertical rate (ft/min)"]),
    t0: now,
  };
}

function positionAt(plane, now) {
  const seconds = Math.min(240, Math.max(0, (now - plane.t0) / 1000));
  let [lon, lat] = [plane.lon, plane.lat];
  if (plane.speed > 0 && Number.isFinite(plane.track)) [lon, lat] = travel(lon, lat, plane.track, plane.speed * seconds);
  const climb = Number.isFinite(plane.vs) ? ((plane.vs * FEET) / 60) * Math.min(seconds, 45) : 0;
  return [lon, lat, Math.max(0, plane.alt + climb)];
}

const keyOf = (feature) => String(feature.properties["ICAO address"] ?? feature.properties.title ?? "");

export function createAir(earth, layers, { api, say }) {
  const { viewer, scene } = earth;
  const byLayer = new Map(); // layerId → { collection, planes: Map key → { plane, billboard, feature } }
  const models = []; // pool of { model, key }
  let modelUrl = null;
  let exaggeration = 1;
  let follow = null; // flight view state
  const governor = earth.governor;
  // Lifted-view extras: faint route bows (rebuilt with the data) and comet tails (every move).
  const bows = scene.primitives.add(new LinePrimitive({ radius: 9e6 }));
  const tails = scene.primitives.add(new LinePrimitive({ radius: 9e6 }));
  let bowsNear = -1, bowsDirty = true;

  // --- Renderer for the aircraft layers --------------------------------------------------------
  layers.register({
    match: (layer) => AIR_LAYERS.has(layer.id),
    render(st, features) {
      let entry = byLayer.get(st.layer.id);
      if (!entry) {
        entry = { collection: scene.primitives.add(new Cesium.BillboardCollection({ scene })), planes: new Map(), color: st.layer.color };
        byLayer.set(st.layer.id, entry);
      }
      const now = performance.now();
      const seen = new Set();
      const tint = st.layer.id === "military-flights" ? "#ffb85c" : st.layer.id === "emergency-squawks" ? "#ff5a6e" : "#7be5fb";
      for (const feature of features) {
        if (feature.geometry?.type !== "Point") continue;
        const key = keyOf(feature);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const plane = planeFrom(feature, now);
        let item = entry.planes.get(key);
        if (!item) {
          const billboard = entry.collection.add({
            image: icons.plane(plane.onGround ? "#9fb3c2" : tint, 28), width: 28, height: 28,
            scale: 0.85,
            id: { layerId: st.layer.id, feature, kind: "aircraft", key },
            scaleByDistance: new Cesium.NearFarScalar(5e3, 1.1, 1.5e6, 0.36),
            // Out beyond the satellites the aircraft would only blanket the Earth.
            distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 4.5e7),
            disableDepthTestDistance: 2e5,
          });
          item = { billboard, plane, feature };
          entry.planes.set(key, item);
        }
        item.plane = plane;
        item.feature = feature;
        item.rgb = entry.rgb ??= rgbOf(tint);
        item.billboard.id = { layerId: st.layer.id, feature, kind: "aircraft", key };
        place(item, now);
        if (follow?.key === key) follow.update(feature);
      }
      for (const [key, item] of entry.planes) {
        if (!seen.has(key)) { entry.collection.remove(item.billboard); entry.planes.delete(key); }
      }
      bowsDirty = true;
      pace();
      governor.kick();
    },
    clear(st) {
      const entry = byLayer.get(st.layer.id);
      if (!entry) return;
      scene.primitives.remove(entry.collection);
      byLayer.delete(st.layer.id);
      if (follow && follow.layerId === st.layer.id) stopFollow();
      bowsDirty = true;
      pace();
      moveAll(performance.now());
    },
  });

  const scratch = new Cesium.Cartesian3();
  const north = new Cesium.Cartesian3();
  const tailA = new Cesium.Cartesian3(), tailB = new Cesium.Cartesian3();
  let view = { near: 1, tailKm: 3 };

  // Where an aircraft is drawn: its real position up close; on its lifted route bow (or at 25x height
  // without a known route) from afar; blended in between.
  function shown(plane, lon, lat, alt, near, onRoute = true) {
    const real = alt * exaggeration;
    if (near >= 1 || plane.onGround) return [lon, lat, real];
    let bow = [lon, lat, alt * 25];
    const route = onRoute ? plane.route : null;
    if (route) {
      const here = unit(lon, lat);
      const a = angle(route.from, here), b = angle(here, route.to);
      const f = a + b > 0 ? a / (a + b) : 0;
      bow = [...lonLatOf(slerp(route.from, route.to, route.w, f)), bowPeak(route.km) * Math.sin(Math.PI * f)];
      plane.f = f;
    }
    if (near <= 0) return bow;
    return [bow[0] + (lon - bow[0]) * near, bow[1] + (lat - bow[1]) * near, bow[2] + (real - bow[2]) * near];
  }

  function place(item, now) {
    const plane = item.plane;
    const [lon, lat, alt] = positionAt(plane, now);
    const [x, y, h] = shown(plane, lon, lat, alt, view.near);
    const position = Cesium.Cartesian3.fromDegrees(x, y, h, undefined, scratch);
    item.billboard.position = position;
    if (Number.isFinite(plane.track)) {
      const sy = Math.sin(y * RAD), cy = Math.cos(y * RAD), sx = Math.sin(x * RAD), cx = Math.cos(x * RAD);
      north.x = -sy * cx; north.y = -sy * sx; north.z = cy;
      item.billboard.alignedAxis = north;
      item.billboard.rotation = -plane.track * RAD;
    }
    item.lastPosition = [lon, lat, alt];
    // Comet tail: three fading segments behind the aircraft (along its bow from afar, its track up close).
    if (!item.billboard.show || plane.onGround || plane.speed < 30) return;
    const buffer = tails.buffer;
    const rgb = item.rgb;
    let previous = Cesium.Cartesian3.clone(position, tailA);
    for (let k = 1; k <= 3; k++) {
      const back = (view.tailKm * 1000 * k) / 3;
      let point;
      if (plane.route && view.near < 0.5) {
        const f = Math.max(0, (plane.f ?? 0) - back / 1000 / plane.route.km);
        const [bx, by] = lonLatOf(slerp(plane.route.from, plane.route.to, plane.route.w, f));
        point = Cesium.Cartesian3.fromDegrees(bx, by, bowPeak(plane.route.km) * Math.sin(Math.PI * f), undefined, tailB);
      } else if (Number.isFinite(plane.track)) {
        const [bx, by] = travel(lon, lat, plane.track + 180, back);
        const [sx2, sy2, sh2] = shown(plane, bx, by, alt, view.near, false);
        point = Cesium.Cartesian3.fromDegrees(sx2, sy2, sh2, undefined, tailB);
      } else return;
      buffer.segment(previous, point, rgb, Math.round(200 * (1 - (k - 1) / 3)), Math.round(200 * (1 - k / 3)));
      previous = Cesium.Cartesian3.clone(point, tailA);
    }
  }

  // Faint bows from origin to destination for every aircraft with a known route, in the overview only.
  function buildBows() {
    const buffer = bows.buffer;
    buffer.reset();
    let total = 0;
    for (const entry of byLayer.values()) for (const item of entry.planes.values()) if (item.plane.route && !item.plane.onGround) total++;
    // A filtered handful of flights ("flights from JFK to London") keeps bright paths at every zoom;
    // the full fleet draws faint bows in the overview only.
    const focused = layers.filtered().some((st) => AIR_LAYERS.has(st.layer.id)) && total <= 150;
    const fade = focused ? 1 : Math.max(0, 1 - 2 * view.near);
    bowsNear = view.near;
    bowsDirty = false;
    if (fade > 0) {
      const alpha = focused ? 235 : Math.round(255 * fade * Math.max(0.05, Math.min(0.32, 160 / Math.max(1, total))));
      const a = new Cesium.Cartesian3(), b = new Cesium.Cartesian3();
      for (const entry of byLayer.values()) {
        for (const item of entry.planes.values()) {
          const route = item.plane.route;
          if (!route || item.plane.onGround) continue;
          const steps = Math.max(6, Math.min(40, Math.round(route.km / 150)));
          let [lx, ly] = lonLatOf(route.from);
          Cesium.Cartesian3.fromDegrees(lx, ly, 0, undefined, a);
          for (let i = 1; i <= steps; i++) {
            const f = i / steps;
            [lx, ly] = lonLatOf(slerp(route.from, route.to, route.w, f));
            Cesium.Cartesian3.fromDegrees(lx, ly, bowPeak(route.km) * Math.sin(Math.PI * f), undefined, b);
            buffer.segment(a, b, item.rgb, alpha, alpha);
            Cesium.Cartesian3.clone(b, a);
          }
        }
      }
    }
    bows.commit();
  }

  function moveAll(now) {
    const zoom = earth.zoom();
    const far = earth.cameraHeight() > 4e7;
    tails.show = bows.show = !far;
    if (far) return;
    view = { near: nearness(zoom), tailKm: Math.max(3, Math.min(900, 900 / 2 ** (zoom - 2))) };
    tails.buffer.reset();
    for (const entry of byLayer.values()) for (const item of entry.planes.values()) place(item, now);
    tails.commit();
    if (bowsDirty || Math.abs(view.near - bowsNear) > 0.04) buildBows();
  }

  // How often aircraft need to move to look smooth from here: a few times a second from orbit, more
  // up close, every frame while following one. The render governor draws at that pace.
  let interval = 250;
  function pace() {
    if (!byLayer.size) { governor.release("air"); return; }
    const height = earth.cameraHeight();
    const fps = follow ? 60 : height > 5e6 ? 3 : height > 1e6 ? 5 : height > 1.5e5 ? 10 : 24;
    interval = 1000 / Math.min(fps, 30);
    governor.hold("air", fps);
  }
  viewer.camera.changed.addEventListener(pace);

  // Move the aircraft at the governor's pace; nearby ones become 3D models.
  let lastMove = 0, lastModels = 0;
  scene.preUpdate.addEventListener(() => {
    if (!byLayer.size) return;
    const now = performance.now();
    if (now - lastMove >= interval - 4) { lastMove = now; moveAll(now); }
    if (now - lastModels > 400) { lastModels = now; updateModels(now); }
  });

  async function updateModels(now) {
    const camera = viewer.camera.positionWC;
    const height = viewer.camera.positionCartographic.height;
    const near = [];
    if (height < 250000 && view.near >= 1) {
      for (const entry of byLayer.values()) {
        for (const [key, item] of entry.planes) {
          if (follow?.key === key || !item.lastPosition) continue;
          const d = Cesium.Cartesian3.distance(camera, item.billboard.position);
          if (d < MODEL_RANGE) near.push({ key, item, d });
        }
      }
    }
    near.sort((a, b) => a.d - b.d);
    const wanted = new Map(near.slice(0, MAX_MODELS).map((entry) => [entry.key, entry.item]));
    // Show symbols again for planes that dropped out of the model set.
    for (const slot of models) {
      if (slot.key && !wanted.has(slot.key)) {
        if (slot.item) slot.item.billboard.show = true;
        slot.key = null; slot.item = null; slot.model.show = false;
      }
    }
    modelUrl ??= airlinerUrlOnce();
    for (const [key, item] of wanted) {
      let slot = models.find((entry) => entry.key === key);
      if (!slot) {
        slot = models.find((entry) => !entry.key && entry.model);
        if (!slot) {
          if (models.length >= MAX_MODELS) continue;
          slot = { model: null, key: null, item: null, loading: true };
          models.push(slot);
          slot.model = scene.primitives.add(await Cesium.Model.fromGltfAsync({
            url: modelUrl, minimumPixelSize: 34, maximumScale: 600, show: false,
            silhouetteColor: Cesium.Color.fromCssColorString("#7be5fb").withAlpha(0.5), silhouetteSize: 0,
          }));
          slot.loading = false;
        }
        slot.key = key;
        slot.item = item;
      }
      slot.model.show = true;
      slot.model.id = item.billboard.id;
      item.billboard.show = false;
      orient(slot.model, item.plane, now);
    }
  }

  function orient(model, plane, now) {
    const [lon, lat, alt] = positionAt(plane, now);
    const position = Cesium.Cartesian3.fromDegrees(lon, lat, alt * exaggeration);
    const pitch = Math.atan2(((Number.isFinite(plane.vs) ? plane.vs : 0) * FEET) / 60, Math.max(40, plane.speed));
    const hpr = new Cesium.HeadingPitchRoll((Number.isFinite(plane.track) ? plane.track : 0) * RAD, pitch, 0);
    model.modelMatrix = Cesium.Transforms.headingPitchRollToFixedFrame(position, hpr);
  }
  // Models move every frame so they never step.
  scene.preRender.addEventListener(() => {
    const now = performance.now();
    for (const slot of models) if (slot.key && slot.item && slot.model) orient(slot.model, slot.item.plane, now);
  });

  // --- Flight view -----------------------------------------------------------------------------
  const hud = document.createElement("section");
  hud.className = "flight-hud";
  hud.hidden = true;
  hud.setAttribute("aria-label", "Flight telemetry");
  hud.innerHTML = `
    <header><span class="kicker">Flight view</span>
      <div class="flight-hud-modes" role="group" aria-label="Camera">
        <button type="button" data-mode="chase" aria-pressed="true">Chase</button>
        <button type="button" data-mode="cockpit" aria-pressed="false">Cockpit</button>
        <button type="button" data-mode="free" aria-pressed="false">Free</button>
      </div>
      <button type="button" class="icon-button flight-hud-close" aria-label="Leave flight view">×</button></header>
    <h2 class="flight-hud-title"></h2>
    <p class="flight-hud-route"></p>
    <dl class="flight-hud-stats">
      <div><dt>Altitude</dt><dd data-k="alt"></dd></div>
      <div><dt>Ground speed</dt><dd data-k="gs"></dd></div>
      <div><dt>Vertical speed</dt><dd data-k="vs"></dd></div>
      <div><dt>Heading</dt><dd data-k="hdg"></dd></div>
    </dl>
    <figure class="flight-hud-chart"><figcaption>Altitude · reported fixes</figcaption>
      <svg viewBox="0 0 320 110" preserveAspectRatio="none" aria-hidden="true"></svg>
      <div class="flight-hud-axis"></div></figure>`;
  document.querySelector("#panels").append(hud);
  hud.querySelector(".flight-hud-close").addEventListener("click", () => stopFollow());
  for (const button of hud.querySelectorAll("[data-mode]")) button.addEventListener("click", () => setMode(button.dataset.mode));

  function now3() {
    if (!follow) return null;
    const t = performance.now();
    const [lon, lat, alt] = positionAt(follow.plane, t);
    const c = follow.correction;
    if (!c) return [lon, lat, alt];
    const k = Math.max(0, 1 - (t - c.at) / 2500);
    return [lon + c.dlon * k, lat + c.dlat * k, alt + c.dalt * k];
  }

  function verticalSpeed() {
    if (Number.isFinite(follow.plane.vs)) return follow.plane.vs;
    const path = follow.path ?? [];
    if (path.length < 2) return null;
    const [a, b] = path.slice(-2);
    return b[0] > a[0] ? ((b[3] - a[3]) / FEET) / ((b[0] - a[0]) / 60) : null;
  }

  function trailPoints() {
    const list = [...(follow.path ?? [])];
    const last = list.at(-1)?.[0] ?? 0;
    for (const sample of follow.live) if (sample[0] > last + 2) list.push(sample);
    const here = now3();
    if (here) list.push([Date.now() / 1000, here[0], here[1], here[2], follow.plane.track]);
    return list;
  }

  function renderHud() {
    if (!follow) return;
    const here = now3();
    const set = (k, html) => { hud.querySelector(`[data-k="${k}"]`).innerHTML = html; };
    set("alt", follow.plane.onGround ? "Ground" : `${Math.round(here[2] / FEET).toLocaleString()}<small>ft</small>`);
    set("gs", `${Math.round(follow.plane.speed / KNOTS)}<small>kt</small>`);
    const vs = verticalSpeed();
    const node = hud.querySelector('[data-k="vs"]');
    node.className = vs > 150 ? "is-up" : vs < -150 ? "is-down" : "";
    set("vs", vs === null ? "—" : `${vs > 0 ? "+" : ""}${Math.round(vs).toLocaleString()}<small>ft/min</small>`);
    set("hdg", Number.isFinite(follow.plane.track) ? `${Math.round(follow.plane.track)}<small>°</small>` : "—");
    const svg = hud.querySelector("svg");
    const axis = hud.querySelector(".flight-hud-axis");
    const list = trailPoints();
    if (list.length < 2) { svg.innerHTML = ""; axis.textContent = "Loading the flight's history…"; return; }
    const t0 = list[0][0], t1 = list.at(-1)[0];
    const top = Math.max(10000, ...list.map((row) => row[3] / FEET)) * 1.08;
    const x = (t) => ((t - t0) / Math.max(1, t1 - t0)) * 320;
    const y = (m) => 104 - ((m / FEET) / top) * 98;
    const line = list.map((row, i) => `${i ? "L" : "M"}${x(row[0]).toFixed(1)},${y(row[3]).toFixed(1)}`).join("");
    const grid = [0.25, 0.5, 0.75].map((f) => `<line x1="0" x2="320" y1="${(104 - f * 98).toFixed(1)}" y2="${(104 - f * 98).toFixed(1)}"/>`).join("");
    svg.innerHTML = `<g class="grid">${grid}</g><path class="area" d="${line}L320,104L0,104Z"/><path class="line" d="${line}"/>`
      + `<circle cx="${x(t1).toFixed(1)}" cy="${y(list.at(-1)[3]).toFixed(1)}" r="3.5"/>`;
    const clock = (t) => new Date(t * 1000).toISOString().slice(11, 16);
    axis.innerHTML = `<span>${clock(t0)}</span><span>${clock(t0 + (t1 - t0) / 2)}</span><span>${clock(t1)} UTC</span>`;
  }

  function drawTrail() {
    if (!follow) return;
    const list = trailPoints();
    if (list.length < 2) return;
    // Long tracks: keep the last 1,500 points so the ribbon stays light.
    // The history is rebuilt once a second; its last point is the aircraft and moves every frame (livePositions).
    const points = list.slice(-1500);
    follow.trailPositions = Cesium.Cartesian3.fromDegreesArrayHeights(points.flatMap((row) => [row[1], row[2], row[3] * exaggeration]));
  }

  // The trail with its newest point exactly under the aircraft as drawn this frame, so the ribbon
  // stays attached to the tail instead of catching up once a second.
  function livePositions() {
    const list = follow?.trailPositions;
    if (!list?.length) return [];
    const here = now3();
    if (!here) return list;
    list[list.length - 1] = Cesium.Cartesian3.fromDegrees(here[0], here[1], here[2] * exaggeration, undefined, list[list.length - 1]);
    return list;
  }

  async function loadPath(hex) {
    try {
      const response = await fetch(`${api}/aircraft/${hex}/track`);
      if (!response.ok) return;
      const data = await response.json();
      if (!follow || follow.hex !== hex) return;
      follow.path = (data.path ?? []).filter((row) => Number.isFinite(row[1]) && Number.isFinite(row[2]));
      drawTrail();
      renderHud();
    } catch { /* live samples still draw */ }
  }

  function setMode(mode) {
    if (!follow) return;
    follow.mode = mode;
    for (const button of hud.querySelectorAll("[data-mode]")) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    const controller = scene.screenSpaceCameraController;
    controller.enableInputs = mode !== "cockpit";
    if (mode === "chase") {
      const track = Number.isFinite(follow.plane.track) ? follow.plane.track : 0;
      follow.entity.viewFrom = new Cesium.Cartesian3(-Math.sin(track * RAD) * 420, -Math.cos(track * RAD) * 420, 120);
      viewer.trackedEntity = undefined;
      viewer.trackedEntity = follow.entity;
    } else {
      viewer.trackedEntity = undefined;
      if (mode === "free") viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    }
  }

  function startFollow(layerId, feature, mode = "chase") {
    const hex = String(feature.properties["ICAO address"] ?? "").toLowerCase();
    if (!/^[0-9a-f]{6}$/.test(hex)) { say("This aircraft has no ICAO address, so its flight cannot be followed."); return; }
    stopFollow({ quiet: true });
    const key = keyOf(feature);
    const p = feature.properties;
    follow = {
      key, hex, layerId, feature, plane: planeFrom(feature), path: null, live: [], correction: null, mode,
      update(next) {
        const t = performance.now();
        const before = now3();
        follow.feature = next;
        follow.plane = planeFrom(next, t);
        const after = positionAt(follow.plane, t);
        const jump = Math.hypot((before[0] - after[0]) * Math.cos(after[1] * RAD), before[1] - after[1]) * 111000;
        follow.correction = jump < 4000 ? { at: t, dlon: before[0] - after[0], dlat: before[1] - after[1], dalt: before[2] - after[2] } : null;
        follow.live.push([Date.now() / 1000, follow.plane.lon, follow.plane.lat, follow.plane.alt, follow.plane.track]);
        if (follow.live.length > 3000) follow.live.shift();
      },
    };
    follow.live.push([Date.now() / 1000, follow.plane.lon, follow.plane.lat, follow.plane.alt, follow.plane.track]);
    const position = new Cesium.CallbackPositionProperty(() => {
      const here = now3();
      return here ? Cesium.Cartesian3.fromDegrees(here[0], here[1], here[2] * exaggeration) : undefined;
    }, false);
    const orientation = new Cesium.CallbackProperty(() => {
      const here = now3();
      if (!here) return undefined;
      const vs = verticalSpeed() ?? 0;
      const pitch = Math.atan2((vs * FEET) / 60, Math.max(40, follow.plane.speed));
      const hpr = new Cesium.HeadingPitchRoll((Number.isFinite(follow.plane.track) ? follow.plane.track : 0) * RAD, pitch, 0);
      return Cesium.Transforms.headingPitchRollQuaternion(Cesium.Cartesian3.fromDegrees(here[0], here[1], here[2] * exaggeration), hpr);
    }, false);
    follow.entity = viewer.entities.add({
      position, orientation,
      model: { uri: airlinerUrlOnce(), minimumPixelSize: 72, maximumScale: 200, silhouetteColor: Cesium.Color.fromCssColorString("#5fd8ff"), silhouetteSize: 1.2 },
    });
    follow.entity.pick = { layerId, feature, kind: "aircraft", key };
    follow.trail = viewer.entities.add({
      polyline: {
        positions: new Cesium.CallbackProperty(livePositions, false),
        width: 9,
        material: new Cesium.PolylineGlowMaterialProperty({ glowPower: 0.22, taperPower: 1, color: Cesium.Color.fromCssColorString("#5fd8ff") }),
        arcType: Cesium.ArcType.NONE,
      },
    });
    follow.curtain = viewer.entities.add({
      wall: {
        positions: new Cesium.CallbackProperty(livePositions, false),
        material: Cesium.Color.fromCssColorString("#5fd8ff").withAlpha(0.1),
        outline: false,
      },
    });
    // Hide the moving symbol of the followed plane; the model replaces it.
    const entry = byLayer.get(layerId);
    const item = entry?.planes.get(key);
    if (item) item.billboard.show = false;
    hud.querySelector(".flight-hud-title").textContent = String(p.title ?? hex.toUpperCase()).trim();
    const from = p._from_code || String(p.From ?? "").split(" · ")[0];
    const to = p._to_code || String(p.To ?? "").split(" · ")[0];
    // Feed text goes in as text, never as markup.
    const route = hud.querySelector(".flight-hud-route");
    const extra = [p.Type, p.Registration, ...(from && to ? [] : [p.subtitle])].filter(Boolean).join(" · ");
    const part = (tag, text) => { const node = document.createElement(tag); node.textContent = text; return node; };
    route.replaceChildren(...(from && to ? [part("b", from), part("span", " → "), part("b", to)] : []),
      ...(extra || !(from && to) ? [part("small", extra || "Route unknown")] : []));
    hud.hidden = false;
    document.body.classList.add("is-following");
    pace();
    drawTrail();
    renderHud();
    loadPath(hex);
    // Fly in close first, then lock on.
    const here = now3();
    const track = Number.isFinite(follow.plane.track) ? follow.plane.track : 0;
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(here[0], here[1], here[2] * exaggeration), 30), {
      offset: new Cesium.HeadingPitchRange(track * RAD, -12 * RAD, 600),
      duration: 2.4,
      complete: () => setMode(follow?.mode ?? mode),
    });
    document.dispatchEvent(new CustomEvent("earth:follow", { detail: { key, layerId } }));
  }

  function stopFollow({ quiet = false } = {}) {
    if (!follow) return;
    const { layerId, key } = follow;
    viewer.trackedEntity = undefined;
    scene.screenSpaceCameraController.enableInputs = true;
    viewer.entities.remove(follow.entity);
    viewer.entities.remove(follow.trail);
    viewer.entities.remove(follow.curtain);
    const item = byLayer.get(layerId)?.planes.get(key);
    if (item) item.billboard.show = true;
    follow = null;
    pace();
    hud.hidden = true;
    document.body.classList.remove("is-following");
    if (!quiet) viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    document.dispatchEvent(new CustomEvent("earth:follow", { detail: null }));
  }

  // Cockpit camera and the panel's refresh.
  let hudAt = 0, trailAt = 0;
  scene.preRender.addEventListener(() => {
    if (!follow) return;
    const t = performance.now();
    if (t - trailAt > 1000) { trailAt = t; drawTrail(); }
    if (t - hudAt > 500) { hudAt = t; renderHud(); }
    if (follow.mode === "cockpit") {
      const here = now3();
      const track = Number.isFinite(follow.plane.track) ? follow.plane.track : 0;
      const [lon, lat] = travel(here[0], here[1], track, 26);
      const vs = verticalSpeed() ?? 0;
      viewer.camera.setView({
        destination: Cesium.Cartesian3.fromDegrees(lon, lat, here[2] * exaggeration + 2.2),
        orientation: { heading: track * RAD, pitch: Math.atan2((vs * FEET) / 60, Math.max(40, follow.plane.speed)) - 4 * RAD, roll: 0 },
      });
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && follow) stopFollow();
  });

  return {
    follow: startFollow,
    stop: stopFollow,
    get following() { return follow ? { key: follow.key, layerId: follow.layerId, mode: follow.mode } : null; },
    setMode,
    setExaggeration(value) { exaggeration = value; },
    // Where an aircraft is drawn now, for markers that sit on it.
    // Computed fresh each frame from the same motion as the drawn aircraft (the followed one included,
    // with its smoothing), so a ring on it never lags or wobbles.
    positionOf(key) {
      if (follow?.key === key) {
        const here = now3();
        if (here) return Cesium.Cartesian3.fromDegrees(here[0], here[1], here[2] * exaggeration);
      }
      for (const entry of byLayer.values()) {
        const item = entry.planes.get(key);
        if (!item) continue;
        const [lon, lat, alt] = positionAt(item.plane, performance.now());
        const [x, y, h] = shown(item.plane, lon, lat, alt, view.near);
        return Cesium.Cartesian3.fromDegrees(x, y, h);
      }
      return null;
    },
    findByKey(key) {
      for (const entry of byLayer.values()) { const item = entry.planes.get(key); if (item) return item.feature; }
      return null;
    },
    findByCallSign(text) {
      const wanted = text.trim().toUpperCase();
      for (const [layerId, entry] of byLayer) {
        for (const item of entry.planes.values()) {
          const p = item.feature.properties;
          if (String(p.title ?? "").trim().toUpperCase() === wanted || String(p.Registration ?? "").toUpperCase() === wanted
            || String(p["ICAO address"] ?? "").toUpperCase() === wanted) return { layerId, feature: item.feature };
        }
      }
      return null;
    },
  };
}
