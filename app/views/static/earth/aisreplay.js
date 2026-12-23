// Ship replay from a NOAA AccessAIS extract: drop the CSV or GeoParquet (or the zip AccessAIS sends) on
// the globe and its vessels sail again, each with a fading wake of its last minutes.
//
// AccessAIS data is weeks to years old, beyond the world clock's two days, so the replay keeps its own
// clock: play, pause, speed and a scrubber in a small bar. The server reads the file (Parquet needs
// pyarrow) and returns one fix every 30 s per vessel; positions in between are interpolated here.

import { Cesium } from "./scene.js";
import { LinePrimitive } from "./sky.js";
import { control } from "./controls.js";

export const SHIP_FILES = /\.(csv|parquet|geoparquet|zip)$/i;
const MAX_GAP_S = 20 * 60; // a longer silence is not bridged (the ship was out of receiver range)
// Height of ships and wakes (m): above the terrain model's noise in harbours, invisible from above.
const WAKE_HEIGHT = 20;
const WAKE_S = 15 * 60;
const SPEEDS = [60, 300, 900, 3600];
const TYPE_RGB = {
  Cargo: [120, 200, 120], Tanker: [235, 110, 90], Passenger: [90, 170, 255], Fishing: [250, 200, 90],
  Tug: [200, 150, 255], "Pleasure craft": [255, 140, 200], Sailing: [255, 255, 255], "High-speed craft": [120, 240, 240],
};
const OTHER_RGB = [190, 200, 210];

sheet();
function sheet() {
  if (typeof document === "undefined") return;
  document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: new URL("./aisreplay.css", import.meta.url).href }));
}

/** [lon, lat, knots, course, index] of a track at t (seconds after the file's start), or null. */
export function shipAt(points, t) {
  if (!points.length || t < points[0][0] || t > points.at(-1)[0] + 60) return null;
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] <= t) lo = mid; else hi = mid;
  }
  const a = points[lo], b = points[hi];
  if (t >= b[0]) return [b[1], b[2], b[3], b[4], hi];
  if (b[0] - a[0] > MAX_GAP_S) return t - a[0] <= 60 ? [a[1], a[2], a[3], a[4], lo] : null;
  const f = (t - a[0]) / Math.max(1, b[0] - a[0]);
  return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3], a[4], lo];
}

export function createAisReplay(earth, { api = "/api/v1", say = () => {} } = {}) {
  const { scene, viewer } = earth;
  const points = scene.primitives.add(new Cesium.PointPrimitiveCollection());
  const wakes = scene.primitives.add(new LinePrimitive({ radius: 9e6 }));
  const scratchA = new Cesium.Cartesian3(), scratchB = new Cesium.Cartesian3();
  let data = null;
  let t = 0, playing = false, speed = SPEEDS[1], lastFrame = 0, lastDrawn = -1;
  let bar = null, slider = null, clockText = null, playButton = null;

  async function load(file) {
    say(`Reading ${file.name}…`);
    let response;
    try {
      response = await fetch(`${api}/ships/replay`, { method: "POST", body: file,
        headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name).slice(0, 200) } });
    } catch {
      say("The server could not be reached to read that file.");
      return false;
    }
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) { say(answer.detail || "That file could not be replayed."); return false; }
    if (!answer.vessels?.length) { say("That file has no vessel positions."); return false; }
    data = answer;
    t = 0;
    playing = true;
    lastFrame = performance.now();
    showBar();
    fly();
    const extra = answer.dropped ? ` (${answer.dropped.toLocaleString()} more left out to keep the replay fast)` : "";
    say(`${answer.vessels.length.toLocaleString()} vessels, ${new Date(answer.start * 1000).toUTCString().slice(5, 22)} to ${new Date(answer.end * 1000).toUTCString().slice(5, 22)} UTC${extra}.`);
    return true;
  }

  function fly() {
    let west = 180, south = 90, east = -180, north = -90;
    for (const vessel of data.vessels) for (const p of vessel.points) {
      west = Math.min(west, p[1]); east = Math.max(east, p[1]); south = Math.min(south, p[2]); north = Math.max(north, p[2]);
    }
    const pad = Math.max(0.02, (east - west) * 0.1, (north - south) * 0.1);
    viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(west - pad, south - pad, east + pad, north + pad), duration: 1.6 });
  }

  function draw() {
    points.removeAll();
    wakes.buffer.reset();
    if (!data) { wakes.commit(); return; }
    for (const vessel of data.vessels) {
      const head = shipAt(vessel.points, t);
      if (!head) continue;
      const rgb = TYPE_RGB[vessel.type] ?? OTHER_RGB;
      const position = Cesium.Cartesian3.fromDegrees(head[0], head[1], WAKE_HEIGHT);
      // Terrain models put ports, rivers and coasts a few metres above sea level: without this the
      // ground would hide ships in exactly the places replays are about. Past 200 km the globe hides them.
      points.add({ position, pixelSize: 7, disableDepthTestDistance: 200000, color: Cesium.Color.fromBytes(rgb[0], rgb[1], rgb[2], 255),
        outlineColor: Cesium.Color.BLACK.withAlpha(0.7), outlineWidth: 1, id: { kind: "ais-replay", vessel, at: head } });
      Cesium.Cartesian3.clone(position, scratchA);
      let previousAge = 0;
      for (let i = head[4]; i >= 0; i--) {
        const p = vessel.points[i];
        const age = t - p[0];
        if (age > WAKE_S || age < 0) break;
        if (i < head[4] && vessel.points[i + 1][0] - p[0] > MAX_GAP_S) break;
        Cesium.Cartesian3.fromDegrees(p[1], p[2], WAKE_HEIGHT, undefined, scratchB);
        wakes.buffer.segment(scratchA, scratchB, rgb, 220 * (1 - previousAge / WAKE_S), 220 * (1 - age / WAKE_S));
        Cesium.Cartesian3.clone(scratchB, scratchA);
        previousAge = age;
      }
    }
    wakes.commit();
    scene.requestRender();
  }

  scene.preRender.addEventListener(() => {
    if (!data) return;
    const now = performance.now();
    if (playing) {
      t += ((now - lastFrame) / 1000) * speed;
      if (t >= data.end - data.start) { t = data.end - data.start; playing = false; paint(); }
    }
    lastFrame = now;
    if (Math.abs(t - lastDrawn) < 1) return;
    lastDrawn = t;
    draw();
    paint();
    if (playing) scene.requestRender();
  });

  function paint() {
    if (!bar || !data) return;
    slider.max = String(data.end - data.start);
    slider.value = String(Math.round(t));
    clockText.textContent = `${new Date((data.start + t) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
    playButton.textContent = playing ? "Pause" : "Play";
  }

  function showBar() {
    if (bar) { paint(); return; }
    const button = (id, text, onclick, label) => Object.assign(control(id, document.createElement("button")), { type: "button", textContent: text, onclick, ariaLabel: label ?? text });
    playButton = button("ships.replay-play", "Pause", () => { playing = !playing; lastFrame = performance.now(); paint(); scene.requestRender(); }, "Play or pause the ship replay");
    const pace = control("ships.replay-speed", document.createElement("select"));
    pace.ariaLabel = "Replay speed";
    for (const value of SPEEDS) pace.append(new Option(`${value / 60} min/s`, String(value), value === speed, value === speed));
    pace.onchange = () => { speed = Number(pace.value); };
    slider = Object.assign(control("ships.replay-time", document.createElement("input")), { type: "range", min: "0", step: "1", ariaLabel: "Replay time" });
    slider.oninput = () => { t = Number(slider.value); lastDrawn = -1; scene.requestRender(); };
    clockText = Object.assign(document.createElement("output"), { className: "ais-clock" });
    const title = Object.assign(document.createElement("strong"), { textContent: "Ship replay" });
    bar = Object.assign(document.createElement("div"), { className: "ais-player", role: "group", ariaLabel: "NOAA AIS ship replay" });
    bar.append(title, playButton, pace, slider, clockText, Object.assign(button("ships.replay-close", "×", () => api_.close(), "Close the ship replay"), { className: "icon-button box-close" }));
    document.body.append(bar);
    paint();
  }

  const api_ = {
    load,
    get active() { return Boolean(data); },
    get vessels() { return data?.vessels.length ?? 0; },
    get shown() { return points.length; },
    get time() { return data ? data.start + t : null; },
    seek(seconds) { if (data) { t = Math.max(0, Math.min(data.end - data.start, seconds)); lastDrawn = -1; scene.requestRender(); } },
    close() {
      data = null;
      playing = false;
      bar?.remove();
      bar = null;
      draw();
    },
  };
  return api_;
}
