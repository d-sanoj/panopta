// Weather in motion on the 3D globe.
//
// Timeline: steps the nowCOAST layers (radar, lightning, infrared) back through the last three hours
// in 10-minute frames and loops them. Each new frame is laid over the old one, so it never flashes.
//
// Wind: thousands of streaks drifting with NOAA GFS 10 m wind (/wind-global, one 1° grid for the world,
// refreshed hourly). They are drawn as one batch of lines a little above the ground, hidden behind the
// Earth, colored from calm blue to storm red, and move the same distance on screen at every zoom.

import { Cesium } from "./scene.js";
import { LinePrimitive } from "./sky.js";

const STEP_MIN = 10;
const HISTORY_MIN = 180;
const TRAIL = 9; // points kept per streak
const MAX_AGE = 110; // frames before a streak respawns
const RAD = Math.PI / 180;
const R = 6371000;

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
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
  const play = el("button", { type: "button", className: "weather-play", textContent: "▶", title: "Play the last three hours" });
  const slider = el("input", { type: "range", min: String(-HISTORY_MIN), max: "0", step: String(STEP_MIN), value: "0" });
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

  play.addEventListener("click", () => (playTimer ? pause() : start()));
  slider.addEventListener("input", () => { pause(); setOffset(Number(slider.value)); });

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
  let loadedAt = 0;
  let fetching = null;
  let windOn = false;
  let particles = [];
  let last = 0;

  async function loadField() {
    if (fetching || (field && Date.now() - loadedAt < 3600_000)) return;
    fetching = (async () => {
      try {
        const response = await fetch(`${api}/wind-global`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        field = await response.json();
        loadedAt = Date.now();
        particles = [];
        if (windOn) say(`Global wind from NOAA GFS, valid ${field.valid.slice(11, 16)} UTC.`);
      } catch {
        if (windOn) say("Wind data is unavailable right now.");
      } finally {
        fetching = null;
        notify();
      }
    })();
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

  // Where streaks live: the visible rectangle, or (zoomed out) the hemisphere facing the camera.
  let view = null;
  function measureView() {
    const height = earth.cameraHeight();
    const { lon, lat } = earth.center();
    const rect = height < 6e6 ? camera.computeViewRectangle(scene.globe.ellipsoid) : null;
    // Streaks sit above the ground so hills don't hide them; higher when seen from farther away.
    const altitude = Math.min(9000, Math.max(300, height * 0.004));
    // Arc (radians) one m/s moves per frame: about 0.09 px on screen at any zoom.
    const reach = Math.min(height, 1.2e7);
    view = { lon, lat, rect, altitude, step: (0.2 * 1.1 * reach) / 1000 / R, count: Math.round(height > 6e6 ? 6000 : 3500 * (innerWidth * innerHeight) / (1440 * 900) + 1000) };
  }

  function spawn(p) {
    let lon, lat;
    const rect = view.rect;
    if (rect) {
      const west = rect.west / RAD, east = rect.east / RAD + (rect.east < rect.west ? 360 : 0);
      lon = west + Math.random() * (east - west);
      lat = rect.south / RAD + Math.random() * ((rect.north - rect.south) / RAD);
    } else {
      for (let tries = 0; tries < 30; tries++) {
        lon = Math.random() * 360 - 180;
        lat = Math.asin(Math.random() * 2 - 1) / RAD;
        const cos = Math.sin(lat * RAD) * Math.sin(view.lat * RAD) + Math.cos(lat * RAD) * Math.cos(view.lat * RAD) * Math.cos((lon - view.lon) * RAD);
        if (cos > 0.15) break;
      }
    }
    p.lon = ((lon + 540) % 360) - 180;
    p.lat = lat;
    p.age = Math.floor(Math.random() * MAX_AGE);
    p.n = 0;
    p.trail = p.trail ?? new Float64Array(TRAIL * 3);
    push(p);
  }

  const scratch = new Cesium.Cartesian3();
  function push(p) {
    const c = Cesium.Cartesian3.fromDegrees(p.lon, p.lat, view.altitude, undefined, scratch);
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
    if (!view) measureView();
    if (particles.length !== view.count) {
      particles = Array.from({ length: view.count }, () => { const p = {}; spawn(p); return p; });
    }
    const slow = reduceMotion.matches ? 0.35 : 1;
    const buffer = lines.buffer;
    buffer.reset();
    const b = view.rect;
    for (const p of particles) {
      const wind = sample(p.lon, p.lat);
      if (!wind || p.age++ > MAX_AGE) { spawn(p); p.age = 0; continue; }
      const [u, v] = wind;
      advance(p, u * view.step * slow, v * view.step * slow);
      if (b && (p.lat * RAD < b.south - 0.02 || p.lat * RAD > b.north + 0.02)) { spawn(p); p.age = 0; continue; }
      push(p);
      const rgb = speedRgb(Math.hypot(u, v));
      // Fade in at birth and out near the end of life; the tail fades along its length.
      const life = Math.min(1, p.age / 12, (MAX_AGE - p.age) / 20);
      const t = p.trail;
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

  // A new view gets a fresh spread; during the move the old streaks keep flowing.
  const onMoveEnd = () => { if (!windOn) return; measureView(); particles = []; loadField(); };

  function setWind(on) {
    if (on === windOn) return;
    windOn = on;
    lines.show = on;
    if (on) {
      measureView();
      loadField();
      camera.moveEnd.addEventListener(onMoveEnd);
      earth.governor.hold("wind", 30);
      if (reduceMotion.matches) say("Animated wind is on. Your system asks for reduced motion, so it runs slowly.");
    } else {
      camera.moveEnd.removeEventListener(onMoveEnd);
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
  const windInput = el("input", { type: "checkbox" });
  windInput.addEventListener("change", () => setWind(windInput.checked));
  const windHint = el("small", {});
  const loopButton = el("button", { type: "button", className: "button is-quiet" });
  loopButton.addEventListener("click", () => (playTimer ? pause() : start()));
  const panel = el("div", { className: "motion-box" },
    el("h3", { className: "drawer-sub", textContent: "Motion" }),
    el("label", { className: "switch" }, windInput, el("span", { textContent: "Animated wind" }), windHint),
    loopButton);
  function paintPanel() {
    windInput.checked = windOn;
    windHint.textContent = windOn && field ? `NOAA GFS 10 m wind, valid ${field.valid.slice(11, 16)} UTC · press W` : "Streaks drift with the 10 m wind worldwide · press W";
    loopButton.textContent = playTimer ? "❚❚ Pause the radar loop" : "▶ Loop the last 3 hours of radar";
  }
  listeners.add(paintPanel);
  paintPanel();

  document.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.closest?.("input, textarea, select, [contenteditable]")) return;
    if (event.key === "w" || event.key === "W") setWind(!windOn);
  });
  if (new URLSearchParams(location.search).get("wind") === "1") setWind(true);

  return {
    panel,
    get wind() { return windOn; },
    get playing() { return Boolean(playTimer); },
    get offset() { return offset; },
    setWind,
    setOffset,
    play: start,
    pause,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
