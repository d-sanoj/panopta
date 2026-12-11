// Cyber Sonar: a sweep that turns around the middle of the screen every 5.2 seconds, with range
// rings, lighting up each tracked contact (aircraft, ships, quakes...) as the beam passes and
// letting it fade until the next pass. Pure theatre over the live data; it changes nothing else.
// Timing and sector maths follow MIT-licensed prior work (THIRD_PARTY_NOTICES.md). The look here is a
// placeholder: the owner decides the design.

import { Cesium } from "./scene.js";

export const SONAR_PERIOD_MS = 5200;
export const SONAR_DEFAULTS = Object.freeze({ rings: 6, range: 100, sector: 24, intensity: 70 });
const DRAW_INTERVAL_MS = 80;
const MAX_CONTACTS = 900;
const STORE = "panopta.sonar";

// The beam's bearing (degrees clockwise from screen-up) at a moment.
export const sonarAngle = (now) => (((now % SONAR_PERIOD_MS) + SONAR_PERIOD_MS) % SONAR_PERIOD_MS) / SONAR_PERIOD_MS * 360;

// Screen geometry for a width × height view: centre and the outer ring's radius.
export function sonarFrame(width, height, range = SONAR_DEFAULTS.range) {
  return { cx: width / 2, cy: height / 2, radius: (Math.min(width * 0.4, height * 0.52) * range) / 100 };
}

// How long ago (ms) the beam last crossed a point at (dx, dy) from the centre; the beam sweeps clockwise.
export function sinceSwept(dx, dy, now) {
  const bearing = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
  const behind = ((sonarAngle(now) - bearing) % 360 + 360) % 360;
  return (behind / 360) * SONAR_PERIOD_MS;
}

// Brightness of a contact: full as the beam crosses, fading to a floor by the next pass.
export function contactGlow(dx, dy, now, radius, intensity = SONAR_DEFAULTS.intensity) {
  if (dx * dx + dy * dy > radius * radius) return 0;
  const t = sinceSwept(dx, dy, now) / SONAR_PERIOD_MS;
  const floor = 0.12 * (1 - intensity / 100);
  return floor + (1 - floor) * Math.pow(1 - t, 2.2 + (100 - intensity) / 25);
}

const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export function createSonar(earth, layers) {
  const { viewer, scene } = earth;
  const canvas = document.createElement("canvas");
  canvas.className = "sonar-overlay";
  canvas.setAttribute("aria-hidden", "true");
  canvas.hidden = true;
  document.body.append(canvas);
  const context = canvas.getContext("2d");
  let settings = { ...SONAR_DEFAULTS };
  let on = false;
  let frame = 0;
  let last = 0;
  let contacts = [];
  const listeners = new Set();
  try { Object.assign(settings, JSON.parse(localStorage.getItem(STORE) || "{}").settings ?? {}); } catch { /* defaults */ }

  // Contacts: one Cartesian per point feature of the data layers that are on, at most MAX_CONTACTS,
  // spread evenly across layers. Rebuilt when layer data changes, not every frame.
  function collect() {
    const groups = layers.active().filter((st) => st.layer.mode === "data").map((st) => ({
      colour: st.layer.color ?? "#78dbc7",
      points: (st.features ?? []).filter((f) => f.geometry?.type === "Point"),
    })).filter((g) => g.points.length);
    const share = Math.max(30, Math.floor(MAX_CONTACTS / Math.max(1, groups.length)));
    contacts = groups.flatMap(({ colour, points }) => {
      const step = Math.max(1, Math.ceil(points.length / share));
      const picked = [];
      for (let i = 0; i < points.length && picked.length < share; i += step) {
        const [lon, lat, h = 0] = points[i].geometry.coordinates;
        if (Number.isFinite(lon) && Number.isFinite(lat)) picked.push({ colour, at: Cesium.Cartesian3.fromDegrees(lon, lat, h) });
      }
      return picked;
    }).slice(0, MAX_CONTACTS);
  }

  function resize() {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(innerWidth * ratio);
    canvas.height = Math.round(innerHeight * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  const occluder = () => new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, viewer.camera.positionWC);
  const screen = new Cesium.Cartesian2();

  function draw(now) {
    const width = innerWidth, height = innerHeight;
    const { cx, cy, radius } = sonarFrame(width, height, settings.range);
    const still = reducedMotion();
    context.clearRect(0, 0, width, height);
    // Rings and cross-hairs.
    context.lineWidth = 1;
    context.strokeStyle = "rgba(122, 215, 255, 0.28)";
    for (let i = 1; i <= settings.rings; i++) {
      context.beginPath();
      context.arc(cx, cy, (radius * i) / settings.rings, 0, Math.PI * 2);
      context.stroke();
    }
    context.beginPath();
    context.moveTo(cx - radius, cy); context.lineTo(cx + radius, cy);
    context.moveTo(cx, cy - radius); context.lineTo(cx, cy + radius);
    context.stroke();
    // The beam: a bright leading edge with a fading wedge behind it. Reduced motion: no sweep.
    const angle = still ? null : sonarAngle(now);
    if (angle !== null) {
      const lead = ((angle - 90) * Math.PI) / 180;
      const tail = lead - (settings.sector * Math.PI) / 180;
      const gradient = context.createConicGradient?.(tail, cx, cy);
      if (gradient) {
        const span = settings.sector / 360;
        gradient.addColorStop(0, "rgba(122, 215, 255, 0)");
        gradient.addColorStop(span, `rgba(122, 215, 255, ${0.08 + settings.intensity / 500})`);
        gradient.addColorStop(Math.min(1, span + 0.001), "rgba(122, 215, 255, 0)");
        context.fillStyle = gradient;
      } else context.fillStyle = "rgba(122, 215, 255, 0.12)";
      context.beginPath();
      context.moveTo(cx, cy);
      context.arc(cx, cy, radius, tail, lead);
      context.closePath();
      context.fill();
      context.strokeStyle = "rgba(160, 230, 255, 0.8)";
      context.beginPath();
      context.moveTo(cx, cy);
      context.lineTo(cx + Math.cos(lead) * radius, cy + Math.sin(lead) * radius);
      context.stroke();
    }
    // Contacts: blips that flare as the beam passes and fade until the next pass.
    const hidden = occluder();
    let lit = 0;
    for (const contact of contacts) {
      if (!hidden.isPointVisible(contact.at)) continue;
      const point = Cesium.SceneTransforms.worldToWindowCoordinates(scene, contact.at, screen);
      if (!point) continue;
      const glow = still ? 0.55 : contactGlow(point.x - cx, point.y - cy, now, radius, settings.intensity);
      if (glow <= 0.02) continue;
      if (glow > 0.6) lit += 1;
      context.globalAlpha = glow;
      context.fillStyle = contact.colour;
      context.beginPath();
      context.arc(point.x, point.y, 2 + 3 * glow, 0, Math.PI * 2);
      context.fill();
    }
    context.globalAlpha = 1;
    canvas.dataset.lit = String(lit);
    canvas.dataset.angle = angle === null ? "" : angle.toFixed(1);
  }

  function loop(now) {
    if (!on) return;
    frame = requestAnimationFrame(loop);
    if (now - last < DRAW_INTERVAL_MS) return;
    last = now;
    draw(now);
  }

  const refresh = () => { if (on) collect(); };
  addEventListener("earth:layerdata", refresh);
  addEventListener("earth:layeroff", refresh);
  addEventListener("resize", () => { if (on) resize(); });

  function persist() { try { localStorage.setItem(STORE, JSON.stringify({ on, settings })); } catch { /* private mode */ } }

  function set(next) {
    on = Boolean(next);
    canvas.hidden = !on;
    document.body.classList.toggle("sonar-on", on);
    cancelAnimationFrame(frame);
    if (on) { resize(); collect(); last = 0; frame = requestAnimationFrame(loop); }
    persist();
    for (const listener of listeners) listener(on);
    return on;
  }

  try { if (JSON.parse(localStorage.getItem(STORE) || "{}").on) set(true); } catch { /* off */ }

  return {
    set,
    toggle: () => set(!on),
    get on() { return on; },
    get settings() { return { ...settings }; },
    configure(changes = {}) {
      const clampTo = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
      settings = {
        rings: Math.round(clampTo(changes.rings ?? settings.rings, 2, 12, SONAR_DEFAULTS.rings)),
        range: clampTo(changes.range ?? settings.range, 30, 140, SONAR_DEFAULTS.range),
        sector: clampTo(changes.sector ?? settings.sector, 6, 90, SONAR_DEFAULTS.sector),
        intensity: clampTo(changes.intensity ?? settings.intensity, 0, 100, SONAR_DEFAULTS.intensity),
      };
      persist();
      return { ...settings };
    },
    onChange: (listener) => listeners.add(listener),
    get contacts() { return contacts.length; },
  };
}
