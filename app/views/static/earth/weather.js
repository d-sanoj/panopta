// Weather in motion on the 3D globe.
//
// Timeline: steps the nowCOAST layers (radar, lightning, infrared) back through the last three hours
// in 10-minute frames and loops them. Each new frame is laid over the old one, so it never flashes.
//
// Wind: streaks drifting with GFS or IFS 10 m wind (/wind-global, one 1° grid for the world,
// refreshed hourly). They are drawn as one batch of lines a little above the ground, hidden behind the
// Earth, colored from calm blue to storm red, and move the same distance on screen at every zoom.

import { Cesium } from "./scene.js";
import { LinePrimitive } from "./sky.js";
import { getJSON } from "./net.js";
import { BANDS, placeImagery } from "./layermodel.js";

const STEP_MIN = 10;
const HISTORY_MIN = 180;
const TRAIL = 9; // points kept per streak
const MAX_AGE = 110; // frames before a streak respawns
const RAD = Math.PI / 180;
const R = 6371000;

const el = (tag, { "data-control": id, ...props } = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  if (id) node.dataset.control = id;
  for (const child of children) if (child != null) node.append(child);
  return node;
};

function speedRgb(speed) {
  if (speed < 3) return [126, 200, 255];
  if (speed < 7) return [131, 232, 190];
  if (speed < 12) return [236, 238, 140];
  if (speed < 18) return [255, 187, 92];
  return [255, 106, 86];
}

export function createWeather(earth, { api, layers, say }) {
  const { viewer, scene } = earth;
  const camera = viewer.camera;
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const listeners = new Set();
  const notify = () => listeners.forEach((fn) => fn());

  // --- Timeline ----------------------------------------------------------------------------------
  let offset = 0;
  let playTimer = null;
  const play = el("button", { "data-control": "weather.radar-play", type: "button", className: "weather-play", textContent: "▶", title: "Play the last three hours" });
  const slider = el("input", { "data-control": "weather.radar-time", type: "range", min: String(-HISTORY_MIN), max: "0", step: String(STEP_MIN), value: "0" });
  slider.setAttribute("aria-label", "Weather time");
  const label = el("output", { className: "weather-time", textContent: "LIVE" });
  const bar = el("div", { className: "weather-timeline", hidden: true }, play, slider, label);
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Weather timeline");
  document.body.append(bar);

  function frameTime(minutes) {
    // Snap to the step so frames cache well; nowCOAST returns the nearest frame it has.
    const step = STEP_MIN * 60000;
    return new Date(Math.floor((Date.now() + minutes * 60000) / step) * step);
  }

  function setOffset(minutes) {
    offset = Math.max(-HISTORY_MIN, Math.min(0, minutes));
    slider.value = String(offset);
    if (offset >= 0) {
      label.textContent = "LIVE";
      layers.setTileTime(null);
    } else {
      const time = frameTime(offset);
      label.textContent = `${time.toISOString().slice(11, 16)}Z · ${-offset} min ago`;
      layers.setTileTime(`${time.toISOString().slice(0, 19)}Z`);
    }
    notify();
  }

  function pause() {
    clearInterval(playTimer);
    playTimer = null;
    play.textContent = "▶";
    play.title = "Play the last three hours";
    notify();
  }

  function start() {
    if (!layers.timedLayers().length) layers.setLayer("rain-radar", true);
    if (offset >= 0) setOffset(-HISTORY_MIN);
    play.textContent = "❚❚";
    play.title = "Pause";
    clearInterval(playTimer);
    // Frames need a moment to arrive; 1.4 s each keeps the loop readable.
    playTimer = setInterval(() => setOffset(offset + STEP_MIN > 0 ? -HISTORY_MIN : offset + STEP_MIN), 1400);
    notify();
  }

  // With the world clock attached, the radar slider moves the clock (and so the sky and satellites too);
  // the radar loop stays a radar-only replay of the last three hours.
  let worldClock = null;
  play.addEventListener("click", () => (playTimer ? pause() : start()));
  slider.addEventListener("input", () => {
    pause();
    if (worldClock) worldClock.seek(Date.now() + Number(slider.value) * 60000);
    else setOffset(Number(slider.value));
  });
  // The clock moved: show the radar frame nearest its time (frames exist for the last three hours).
  function followClock(minutes) {
    if (playTimer) pause();
    if (!layers.timedLayers().length) { offset = Math.max(-HISTORY_MIN, Math.min(0, minutes)); slider.value = String(offset); return; }
    setOffset(minutes);
  }

  function syncTimeline() {
    const timed = layers.timedLayers();
    if (!timed.length && !bar.hidden) { pause(); setOffset(0); }
    bar.hidden = !timed.length;
    if (timed.length) bar.title = `Timeline for ${timed.map((layer) => layer.name).join(", ")}`;
  }
  layers.onChange(syncTimeline);

  // --- Wind --------------------------------------------------------------------------------------
  const lines = scene.primitives.add(new LinePrimitive({ radius: 7e6 }));
  let field = null;
  let fetching = null;
  let model = "gfs";
  let colorField = "none";
  let imagery = null;
  let imageryRevision = 0;
  const forecasts = new Map();
  const models = { gfs: "NOAA GFS", ifs: "ECMWF IFS" };
  const fields = {
    speed: { lo: 0, hi: 35, unit: "m/s" },
    temperature: { lo: -25, hi: 40, unit: "°C" },
    pressure: { lo: 975, hi: 1040, unit: "hPa" },
  };
  let windOn = false;
  let particles = [];
  let last = 0;
  let refreshTimer = 0;

  async function loadField() {
    if (!windOn || document.hidden) return;
    const selectedModel = model;
    const overlay = ["temperature", "pressure"].includes(colorField) ? colorField : "none";
    const key = `${selectedModel}:${overlay}`;
    const retained = forecasts.get(key);
    if (retained && Date.now() - retained.time < 3600_000) {
      field = retained.data;
      drawField();
      notify();
      return;
    }
    if (fetching?.key === key) return;
    fetching?.controller.abort();
    const request = { key, controller: new AbortController() };
    fetching = request;
    notify();
    try {
      const data = await getJSON(`${api}/wind-global?model=${selectedModel}&overlay=${overlay}`, { signal: request.controller.signal });
      if (fetching !== request || !windOn) return;
      forecasts.set(key, { time: Date.now(), data });
      field = data;
      drawField();
      say(`Global wind from ${models[model]}, valid ${data.valid.slice(11, 16)} UTC.`);
    } catch (error) {
      if (error.name !== "AbortError" && windOn && fetching === request) say(`${models[model]} wind is unavailable right now.`);
    } finally {
      if (fetching === request) fetching = null;
      notify();
    }
  }

  // Bilinear (u, v) in m/s anywhere; the grid wraps in longitude.
  function sample(lon, lat) {
    const { nx, ny, lo1, la1, dx, dy, u, v } = field;
    const fx = ((((lon - lo1) % 360) + 360) % 360) / dx;
    const fy = (la1 - lat) / dy;
    if (!(fy >= 0 && fy <= ny - 1)) return null;
    const x0 = Math.floor(fx) % nx, x1 = (x0 + 1) % nx;
    const y0 = Math.min(ny - 2, Math.floor(fy));
    const tx = fx - Math.floor(fx), ty = fy - y0;
    const mix = (values) => {
      const top = values[y0 * nx + x0] * (1 - tx) + values[y0 * nx + x1] * tx;
      const bottom = values[(y0 + 1) * nx + x0] * (1 - tx) + values[(y0 + 1) * nx + x1] * tx;
      return top * (1 - ty) + bottom * ty;
    };
    return [mix(u), mix(v)];
  }

  async function drawField() {
    const revision = ++imageryRevision;
    if (imagery) earth.viewer.imageryLayers.remove(imagery, true);
    imagery = null;
    const scale = fields[colorField];
    if (!windOn || !field || !scale) return;
    const { nx, ny, lo1, dx, scalar, u, v } = field;
    const speed = colorField === "speed";
    if (!speed && (!scalar || field.overlay !== colorField)) return;
    const canvas = document.createElement("canvas");
    canvas.width = nx;
    canvas.height = ny;
    const context = canvas.getContext("2d");
    const pixels = context.createImageData(nx, ny);
    const start = ((Math.round((-180 - lo1) / dx) % nx) + nx) % nx;
    // Blue, green, then orange. Each pixel comes from one forecast grid cell.
    const stops = [[44, 104, 234], [72, 192, 149], [248, 125, 49]];
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const i = y * nx + (x + start) % nx;
        const value = speed ? Math.hypot(u[i], v[i]) : scalar[i];
        const fraction = Cesium.Math.clamp((value - scale.lo) / (scale.hi - scale.lo), 0, 1) * 2;
        const left = Math.min(1, Math.floor(fraction));
        const offset = 4 * (y * nx + x);
        for (let channel = 0; channel < 3; channel++) {
          pixels.data[offset + channel] = Cesium.Math.lerp(stops[left][channel], stops[left + 1][channel], fraction - left);
        }
        pixels.data[offset + 3] = 255;
      }
    }
    context.putImageData(pixels, 0, 0);
    try {
      const provider = await Cesium.SingleTileImageryProvider.fromUrl(canvas.toDataURL(), {
        credit: new Cesium.Credit(field.source),
      });
      if (revision !== imageryRevision) return;
      // The colour field sits over the map and the data overlays, under the streaks drawn above them.
      imagery = placeImagery(earth.viewer.imageryLayers, new Cesium.ImageryLayer(provider), BANDS.field);
      imagery.alpha = 0.46;
      scene.requestRender();
    } catch {
      if (revision === imageryRevision) say("The forecast field could not be drawn.");
    }
  }

  // The streaks live on the screen, not in a fixed area: each frame, a streak that has left the view
  // (off the edge, or round the back of the Earth) moves to a random point on the visible ground with
  // its trail already drawn. Rotating or panning onto new ground shows wind already flowing, never a
  // reset, and the count stays the same at every zoom. The field is loaded once (refreshed hourly).
  const scratch = new Cesium.Cartesian3();
  const ellipsoid = scene.globe.ellipsoid;
  const screenPoint = new Cesium.Cartesian2();
  const carto = new Cesium.Cartographic();
  const cam = { x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: 0, rx: 0, ry: 0, rz: 0, ux: 0, uy: 0, uz: 0, tanH: 1, tanV: 1, altitude: 1000, step: 0 };

  // Camera basis and per-frame scales, read once a frame.
  function measure() {
    const p = camera.positionWC, d = camera.directionWC, r = camera.rightWC, u = camera.upWC;
    const f = camera.frustum;
    cam.x = p.x; cam.y = p.y; cam.z = p.z;
    cam.dx = d.x; cam.dy = d.y; cam.dz = d.z;
    cam.rx = r.x; cam.ry = r.y; cam.rz = r.z;
    cam.ux = u.x; cam.uy = u.y; cam.uz = u.z;
    const fovy = f.fovy ?? f.fov ?? 1;
    cam.tanV = Math.tan(fovy / 2) * 1.04;
    cam.tanH = cam.tanV * (f.aspectRatio ?? innerWidth / innerHeight);
    const height = earth.cameraHeight();
    // Streaks sit above the ground so hills don't hide them; higher when seen from farther away.
    cam.altitude = Math.min(9000, Math.max(300, height * 0.004));
    // Arc (radians) one m/s moves per frame: the same distance on screen at any zoom.
    cam.step = (0.22 * Math.min(height, 1.2e7)) / 1000 / R;
  }

  // In front of the camera, inside the frustum, and on the side of the Earth facing it.
  function visible(x, y, z) {
    const vx = x - cam.x, vy = y - cam.y, vz = z - cam.z;
    const depth = vx * cam.dx + vy * cam.dy + vz * cam.dz;
    if (depth <= 0) return false;
    if (Math.abs(vx * cam.rx + vy * cam.ry + vz * cam.rz) > depth * cam.tanH) return false;
    if (Math.abs(vx * cam.ux + vy * cam.uy + vz * cam.uz) > depth * cam.tanV) return false;
    return x * cam.x + y * cam.y + z * cam.z > x * x + y * y + z * z; // not behind the horizon
  }

  const count = () => Math.round(Math.min(8000, Math.max(2500, 5200 * (innerWidth * innerHeight) / (1440 * 900))));

  // A random point of visible ground (a few tries; space around a small globe misses).
  function pickGround(p) {
    const canvas = scene.canvas;
    for (let tries = 0; tries < 6; tries++) {
      screenPoint.x = Math.random() * canvas.clientWidth;
      screenPoint.y = Math.random() * canvas.clientHeight;
      const hit = camera.pickEllipsoid(screenPoint, ellipsoid, scratch);
      if (!hit) continue;
      ellipsoid.cartesianToCartographic(hit, carto);
      p.lon = carto.longitude / RAD;
      p.lat = carto.latitude / RAD;
      return true;
    }
    return false;
  }

  // Place a streak with its whole trail laid out behind it (traced backwards through the wind).
  // `born` fades it in (a natural birth); otherwise it shows at full strength straight away.
  function spawn(p, born) {
    p.trail = p.trail ?? new Float64Array(TRAIL * 3);
    p.dead = !pickGround(p);
    if (p.dead) return;
    const head = { lon: p.lon, lat: p.lat };
    const t = p.trail;
    let n = 0;
    for (; n < TRAIL; n++) {
      const c = Cesium.Cartesian3.fromDegrees(p.lon, p.lat, cam.altitude, ellipsoid, scratch);
      t[3 * n] = c.x; t[3 * n + 1] = c.y; t[3 * n + 2] = c.z;
      const wind = sample(p.lon, p.lat);
      if (!wind) { n++; break; }
      advance(p, -wind[0] * cam.step, -wind[1] * cam.step);
    }
    p.n = n;
    p.lon = head.lon; p.lat = head.lat;
    p.age = born ? 0 : 14 + Math.floor(Math.random() * (MAX_AGE - 40));
  }

  function push(p) {
    const c = Cesium.Cartesian3.fromDegrees(p.lon, p.lat, cam.altitude, ellipsoid, scratch);
    p.trail.copyWithin(3, 0, (TRAIL - 1) * 3);
    p.trail[0] = c.x; p.trail[1] = c.y; p.trail[2] = c.z;
    p.n = Math.min(TRAIL, p.n + 1);
  }

  // Move a point east and north by arcs (radians) on the sphere; true length at every latitude.
  function advance(p, east, north) {
    const l = p.lon * RAD, q = p.lat * RAD;
    const cl = Math.cos(l), sl = Math.sin(l), cq = Math.cos(q), sq = Math.sin(q);
    let x = cq * cl - east * sl - north * sq * cl;
    let y = cq * sl + east * cl - north * sq * sl;
    let z = sq + north * cq;
    const len = Math.hypot(x, y, z);
    x /= len; y /= len; z /= len;
    p.lon = Math.atan2(y, x) / RAD;
    p.lat = Math.asin(Math.max(-1, Math.min(1, z))) / RAD;
  }

  function step() {
    if (!windOn || !field) return;
    const now = performance.now();
    if (now - last < 30) return; // ~30 updates a second is plenty
    last = now;
    measure();
    const wanted = count();
    while (particles.length < wanted) { const p = {}; spawn(p, false); particles.push(p); }
    particles.length = wanted;
    const slow = reduceMotion.matches ? 0.35 : 1;
    const buffer = lines.buffer;
    buffer.reset();
    for (const p of particles) {
      if (p.dead) { spawn(p, false); if (p.dead) continue; }
      const wind = sample(p.lon, p.lat);
      if (!wind || ++p.age > MAX_AGE) { spawn(p, true); continue; }
      const [u, v] = wind;
      advance(p, u * cam.step * slow, v * cam.step * slow);
      push(p);
      const t = p.trail;
      // Left the view: reappear somewhere on screen, already flowing.
      if (!visible(t[0], t[1], t[2])) { spawn(p, false); if (p.dead) continue; }
      const rgb = speedRgb(Math.hypot(u, v));
      // Fade in at birth and out near the end of life; the tail fades along its length.
      const life = Math.min(1, p.age / 12, (MAX_AGE - p.age) / 20);
      for (let i = 0; i < p.n - 1; i++) {
        const a0 = Math.round(255 * life * (1 - i / (TRAIL - 1)));
        const a1 = Math.round(255 * life * (1 - (i + 1) / (TRAIL - 1)));
        buffer.push(t[3 * i], t[3 * i + 1], t[3 * i + 2], rgb[0], rgb[1], rgb[2], a0);
        buffer.push(t[3 * i + 3], t[3 * i + 4], t[3 * i + 5], rgb[0], rgb[1], rgb[2], a1);
      }
    }
    lines.commit();
  }
  scene.preRender.addEventListener(step);

  function setWind(on) {
    if (on === windOn) return;
    windOn = on;
    lines.show = on;
    if (on) {
      loadField();
      refreshTimer = setInterval(loadField, 600_000); // picks up the hourly model run
      earth.governor.hold("wind", 30);
      if (reduceMotion.matches) say("Animated wind is on. Your system asks for reduced motion, so it runs slowly.");
    } else {
      clearInterval(refreshTimer);
      fetching?.controller.abort();
      drawField();
      earth.governor.release("wind");
      lines.buffer.reset();
      lines.commit();
      particles = [];
      scene.requestRender();
    }
    const url = new URL(location.href);
    if (on) url.searchParams.set("wind", "1"); else url.searchParams.delete("wind");
    history.replaceState(history.state, "", url.href.replace(/%2C/gi, ",").replace(/%3A/gi, ":"));
    notify();
  }

  // --- Drawer panel ------------------------------------------------------------------------------
  const windInput = el("input", { "data-control": "weather.wind", type: "checkbox" });
  windInput.addEventListener("change", () => setWind(windInput.checked));
  const windHint = el("small", {});
  const modelSelect = el("select", { "data-control": "weather.wind-model", className: "filter" });
  modelSelect.setAttribute("aria-label", "Wind forecast model");
  for (const [id, name] of Object.entries(models)) modelSelect.add(new Option(name, id));
  const fieldSelect = el("select", { "data-control": "weather.wind-colour", className: "filter" });
  fieldSelect.setAttribute("aria-label", "Wind colour field");
  for (const [id, name] of [["none", "No colour field"], ["speed", "Wind speed"], ["temperature", "Temperature"], ["pressure", "Pressure"]]) {
    fieldSelect.add(new Option(name, id));
  }
  function windSettings() {
    fetching?.controller.abort();
    fetching = null;
    model = modelSelect.value;
    colorField = fieldSelect.value;
    field = null;
    drawField();
    if (windOn) loadField(); else notify();
  }
  modelSelect.addEventListener("change", windSettings);
  fieldSelect.addEventListener("change", windSettings);
  const reading = el("p", { className: "drawer-note" });
  const loopButton = el("button", { "data-control": "weather.loop", type: "button", className: "button is-quiet" });
  loopButton.addEventListener("click", () => (playTimer ? pause() : start()));
  const panel = el("div", { className: "motion-box" },
    el("h3", { className: "drawer-sub", textContent: "Motion" }),
    el("label", { className: "switch" }, windInput, el("span", { textContent: "Animated wind" }), windHint),
    modelSelect, fieldSelect, reading, loopButton);
  function paintPanel() {
    windInput.checked = windOn;
    windHint.textContent = windOn && field ? `${models[model]} 10 m wind, valid ${field.valid.slice(11, 16)} UTC · press W` : "Streaks drift with the 10 m wind worldwide · press W";
    const center = earth.center();
    const vector = windOn && field && sample(center.lon, center.lat);
    const colours = fields[colorField];
    reading.textContent = vector ? `Map center ${Math.hypot(...vector).toFixed(1)} m/s${colours ? ` · Colour scale ${colours.lo}–${colours.hi} ${colours.unit}` : ""}`
      : fetching ? `Loading ${models[model]}…` : "";
    loopButton.textContent = playTimer ? "❚❚ Pause the radar loop" : "▶ Loop the last 3 hours of radar";
  }
  listeners.add(paintPanel);
  camera.moveEnd.addEventListener(paintPanel);
  document.addEventListener("visibilitychange", loadField);
  paintPanel();

  // W is bound in shortcuts.js.
  if (new URLSearchParams(location.search).get("wind") === "1") setWind(true);

  return {
    panel,
    get wind() { return windOn; },
    get playing() { return Boolean(playTimer); },
    get offset() { return offset; },
    setWind,
    setOffset,
    followClock,
    useClock(clock) { worldClock = clock; },
    play: start,
    pause,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
