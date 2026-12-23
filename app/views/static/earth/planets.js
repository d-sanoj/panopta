// The Moon and the planets where they really are. Positions come from the server's /sky (Astronomy
// Engine, about an arcminute from NASA JPL), as vectors in the true equator of date for a ten-minute
// step and one hour later. Every frame they are moved to the globe's clock time and turned into
// Earth-fixed coordinates with the sidereal rotation, so they rise, set and wander exactly as in the
// real sky (and follow the clock when the sun time is shifted). Distances are real: the Moon is a
// textured, sunlit sphere about 384,000 km out (so it shows its true phase); planets are dots at their
// true distance, sized by brightness, with names. Click one for its distance, brightness and constellation.

import { Cesium } from "./scene.js";
import { getJSON } from "./net.js";
import { onLocaleChange, t } from "./i18n.js";
import { control } from "./controls.js";

// Body names drawn on the globe (canvas labels are outside the page's text, so they are translated here).
const NAMES = { sun: "Sun", moon: "Moon", mercury: "Mercury", venus: "Venus", mars: "Mars",
  jupiter: "Jupiter", saturn: "Saturn", uranus: "Uranus", neptune: "Neptune" };
const nameOf = (body) => t(NAMES[body.id] ?? body.name);

const COLORS = { sun: "#ffd26a", moon: "#e8e6df", mercury: "#c9beb2", venus: "#f6e7bd", mars: "#ff7f50", jupiter: "#f0d2a6",
  saturn: "#f2dc94", uranus: "#a8eef2", neptune: "#7f9cff" };
export const SKY_LAYER = { id: "sky", name: "Sun, Moon and planets", category: "Flights & space", color: "#ffd26a",
  sources: [{ name: "Astronomy Engine (Don Cross, MIT)", url: "https://github.com/cosinekitty/astronomy" }] };

function dot(color, size) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size * 2;
  const g = canvas.getContext("2d");
  const r = size;
  const glow = g.createRadialGradient(r, r, 0, r, r, r);
  glow.addColorStop(0, "#ffffff");
  glow.addColorStop(0.28, color);
  glow.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, size * 2, size * 2);
  return canvas;
}

export function createSky(earth, { api, say }) {
  const { viewer, scene } = earth;
  let on = false;       // off until the person (or a connected app) asks for it; nothing is fetched before then
  let data = null;      // the last /sky answer
  let stepTime = null;  // its JulianDate
  let loading = null;
  const listeners = new Set();
  const notify = () => listeners.forEach((fn) => fn());

  const billboards = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
  const labels = scene.primitives.add(new Cesium.LabelCollection({ scene }));
  const items = new Map(); // id → { body, billboard, label, fixed: Cartesian3 }

  // The Moon's sphere is Cesium's own: textured, lit by the Sun (so it shows its true phase) and turned
  // with the IAU orientation; its position agrees with this ephemeris to under a tenth of a degree.
  if (!scene.moon) scene.moon = new Cesium.Moon();

  // Seeing the planets needs a far plane out past Neptune (Cesium's log depth keeps the near view sharp).
  const nearFar = viewer.camera.frustum.far;

  async function load(time) {
    const iso = Cesium.JulianDate.toIso8601(time, 0);
    data = await getJSON(`${api}/sky?time=${encodeURIComponent(iso)}`);
    stepTime = Cesium.JulianDate.fromIso8601(data.time);
    build();
    notify();
  }

  function featureOf(body) {
    const p = {
      title: body.name,
      subtitle: body.id === "moon" ? `${Math.round(body.lit_fraction * 100)}% lit · ${body.constellation}` : `In ${body.constellation}`,
      "Distance": body.distance_au > 0.1 ? `${body.distance_au.toFixed(3)} AU (${(body.distance_km / 1e6).toFixed(1)} million km)` : `${body.distance_km.toLocaleString()} km`,
      "Light travel time": `${(body.distance_km / 299792.458 / 60).toFixed(body.distance_au > 0.1 ? 1 : 3)} min`,
      "Right ascension": `${Math.floor(body.ra_hours)}h ${Math.round((body.ra_hours % 1) * 60)}m`,
      "Declination": `${body.dec_degrees.toFixed(2)}°`,
      "Constellation": body.constellation,
    };
    if (body.magnitude != null) p["Brightness (magnitude)"] = body.magnitude;
    if (body.lit_fraction != null) p["Lit fraction"] = `${Math.round(body.lit_fraction * 100)}%`;
    if (body.elongation_degrees != null) p["Angle from the Sun"] = `${body.elongation_degrees}°`;
    if (body.phase_degrees != null) p["Phase angle"] = `${body.phase_degrees}° (0 new, 180 full)`;
    p["Radius"] = `${Math.round(body.radius_km).toLocaleString()} km`;
    p["Position"] = `${data.source}, ${data.time.slice(0, 16).replace("T", " ")} UTC`;
    return { type: "Feature", geometry: null, properties: p, sky: body.id };
  }

  function build() {
    billboards.removeAll();
    labels.removeAll();
    items.clear();
    for (const body of data.bodies) {
      const feature = featureOf(body);
      const id = { kind: "sky", layerId: "sky", feature, key: body.id };
      const color = COLORS[body.id] ?? "#ffffff";
      const size = body.id === "sun" ? 0 : body.id === "moon" ? 5 : Math.round(Math.max(5, Math.min(15, 11 - (body.magnitude ?? 6) * 1.1)));
      const billboard = size ? billboards.add({ image: dot(color, size), width: size * 2, height: size * 2, id,
        // The Moon's dot gives way to the real sphere once it is more than a few pixels across.
        distanceDisplayCondition: body.id === "moon" ? new Cesium.DistanceDisplayCondition(6e7, Number.MAX_VALUE) : undefined }) : null;
      const label = labels.add({
        text: nameOf(body), font: "600 12px Avenir Next, system-ui, sans-serif", fillColor: Cesium.Color.fromCssColorString(color),
        outlineColor: Cesium.Color.fromCssColorString("#03080d"), outlineWidth: 3, style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cesium.Cartesian2(0, body.id === "moon" ? -22 : -16), id,
        // Close to the ground the names stay off the map; they appear once you look up or zoom out.
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(body.id === "moon" ? 2e5 : 0, Number.MAX_VALUE),
      });
      items.set(body.id, { body, billboard, label, fixed: new Cesium.Cartesian3() });
    }
    place(viewer.clock.currentTime);
  }
  onLocaleChange(() => {
    for (const item of items.values()) item.label.text = nameOf(item.body);
    viewer.scene.requestRender();
  });

  const teme = new Cesium.Matrix3();
  const scratch = new Cesium.Cartesian3();
  function place(time) {
    if (!data) return;
    if (!Cesium.Transforms.computeTemeToPseudoFixedMatrix(time, teme)) return;
    const hours = Cesium.JulianDate.secondsDifference(time, stepTime) / 3600;
    for (const item of items.values()) {
      const a = item.body.position, b = item.body.position_1h;
      Cesium.Cartesian3.fromElements(a[0] + (b[0] - a[0]) * hours, a[1] + (b[1] - a[1]) * hours, a[2] + (b[2] - a[2]) * hours, scratch);
      Cesium.Matrix3.multiplyByVector(teme, scratch, item.fixed);
      if (item.billboard) item.billboard.position = item.fixed;
      item.label.position = item.fixed;
    }
  }

  const stale = (time) => !stepTime || Math.abs(Cesium.JulianDate.secondsDifference(time, stepTime)) > 900;
  const refresh = (time) => (loading ??= load(time).catch((error) => console.warn("sky", error)).finally(() => { loading = null; }));

  // Keep up with the clock: move every frame, fetch a new step every ten minutes of clock time.
  scene.preRender.addEventListener((_, time) => {
    if (!on) return;
    if (stale(time)) {
      refresh(time);
      if (!data) return;
    }
    place(time);
  });

  /** Positions for the clock's time, fetched if the sky was off until now ("show me Mars"). */
  async function ready() {
    const time = viewer.clock.currentTime;
    if (stale(time)) await refresh(time);
    if (!data) throw new Error("Planet positions could not be loaded. Try again in a moment.");
    place(time);
  }

  function set(value) {
    on = Boolean(value);
    billboards.show = scene.moon.show = on;
    labels.show = on && earth.placeNames;
    viewer.camera.frustum.far = on ? 1e13 : nearFar;
    scene.requestRender();
    notify();
  }

  // Point the camera at a body: the Moon up close, a planet straight ahead from just off the Earth.
  function lookAt(id) {
    const item = items.get(String(id).toLowerCase());
    if (!item) throw new Error(`I do not know where ${id} is.`);
    if (!on) set(true);
    const dir = Cesium.Cartesian3.normalize(item.fixed, new Cesium.Cartesian3());
    if (item.body.id === "moon") {
      // From halfway between the Earth and the Sun, as seen from the Moon: the sunlit face shows
      // (from the Earth alone a new moon is a black disc), with the Earth off to one side.
      const toEarth = Cesium.Cartesian3.normalize(Cesium.Cartesian3.negate(item.fixed, new Cesium.Cartesian3()), new Cesium.Cartesian3());
      const sun = items.get("sun").fixed;
      const toSun = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(sun, item.fixed, new Cesium.Cartesian3()), new Cesium.Cartesian3());
      const side = Cesium.Cartesian3.normalize(Cesium.Cartesian3.add(toEarth, toSun, new Cesium.Cartesian3()), new Cesium.Cartesian3());
      const from = Cesium.Cartesian3.add(item.fixed, Cesium.Cartesian3.multiplyByScalar(side, 1.2e7, new Cesium.Cartesian3()), new Cesium.Cartesian3());
      const look = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(item.fixed, from, new Cesium.Cartesian3()), new Cesium.Cartesian3());
      viewer.camera.flyTo({ destination: from, orientation: { direction: look, up: Cesium.Cartesian3.UNIT_Z }, duration: 3.5 });
    } else {
      const side = Cesium.Cartesian3.normalize(Cesium.Cartesian3.cross(dir, Cesium.Cartesian3.UNIT_Z, new Cesium.Cartesian3()), new Cesium.Cartesian3());
      const from = Cesium.Cartesian3.add(Cesium.Cartesian3.multiplyByScalar(dir, 1.5e7, new Cesium.Cartesian3()), Cesium.Cartesian3.multiplyByScalar(side, 2.2e7, new Cesium.Cartesian3()), new Cesium.Cartesian3());
      viewer.camera.flyTo({ destination: from, orientation: { direction: dir, up: Cesium.Cartesian3.UNIT_Z }, duration: 3 });
    }
    return item.body;
  }

  // Panel switch (Air & space).
  const input = Object.assign(control("sky.planets", document.createElement("input")), { type: "checkbox", checked: on });
  input.addEventListener("change", () => set(input.checked));
  const hint = Object.assign(document.createElement("small"), { className: "switch-hint" });
  const label = document.createElement("label");
  label.className = "switch";
  label.append(input, Object.assign(document.createElement("span"), { textContent: "Sun, Moon and planets" }), hint);
  const panel = document.createElement("div");
  panel.className = "motion-box";
  panel.append(Object.assign(document.createElement("h3"), { className: "drawer-sub", textContent: "Sky" }), label);
  listeners.add(() => {
    input.checked = on;
    const moonBody = data?.bodies.find((b) => b.id === "moon");
    hint.textContent = moonBody ? `True positions now · Moon ${Math.round(moonBody.lit_fraction * 100)}% lit · zoom out (✦) to see them` : "True positions from Astronomy Engine";
  });

  document.addEventListener("earth:labels", () => { labels.show = on && earth.placeNames; });
  set(on);
  return { panel, set, ready, lookAt, featureOf, get on() { return on; }, get data() { return data; }, onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    positionOf: (id) => items.get(id)?.fixed ?? null };
}
