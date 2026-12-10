// Flight history replay: move the world clock back and the recorded traffic flies again, each aircraft
// with a fading trail of where it has just been, so departures stream out of an airport or a base the
// way they did.
//
// The server records every position Panopta's live feeds receive, for 48 hours (flight_history.py), and
// "Record traffic here" polls a chosen place every 30 s. Here, while the clock is in the past, the tracks
// for the view (an hour around the clock time) are fetched, each aircraft is placed by interpolating
// between its recorded fixes, and its last minutes are drawn as a line that fades towards the tail.
// The live aircraft step aside meanwhile. Optional: only aircraft that passed within a few kilometres of
// a point (the map centre when chosen), to see one airfield's movements.

import { Cesium } from "./scene.js";
import { LinePrimitive } from "./sky.js";
import { getJSON } from "./net.js";

const WINDOW_BEFORE_S = 50 * 60;
const WINDOW_AFTER_S = 10 * 60;
const MAX_GAP_S = 6 * 60; // a longer gap between fixes is not bridged (the aircraft was not heard)
const TRAIL_CHOICES = [5, 15, 30, 60]; // minutes
const FEET = 0.3048;
const AIR_RGB = [122, 229, 255]; // bytes, as LinePrimitive takes them
const GROUND_RGB = [190, 190, 178];

function interpolate(points, t) {
  // points: [[t, lon, lat, alt_ft], ...] sorted by t; returns [lon, lat, altFt, index] or null.
  if (!points.length || t < points[0][0] || t > points.at(-1)[0] + 30) return null;
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] <= t) lo = mid; else hi = mid;
  }
  const a = points[lo], b = points[Math.min(hi, points.length - 1)];
  if (t >= b[0]) return t - b[0] <= 30 ? [b[1], b[2], b[3], hi] : null;
  if (b[0] - a[0] > MAX_GAP_S) return t - a[0] <= 30 ? [a[1], a[2], a[3], lo] : null;
  const f = (t - a[0]) / Math.max(1, b[0] - a[0]);
  let dLon = b[1] - a[1];
  if (dLon > 180) dLon -= 360; else if (dLon < -180) dLon += 360;
  const altA = a[3] ?? b[3] ?? 0, altB = b[3] ?? altA;
  return [a[1] + dLon * f, a[2] + (b[2] - a[2]) * f, altA + (altB - altA) * f, lo];
}

export function createHistory(earth, clock, { api, air, say = () => {} }) {
  const { viewer, scene } = earth;
  const points = scene.primitives.add(new Cesium.PointPrimitiveCollection());
  const trails = scene.primitives.add(new LinePrimitive({ radius: 9e6 }));
  const labels = scene.primitives.add(new Cesium.LabelCollection());
  let active = false;
  let data = null; // { start, end, bbox, aircraft: [...] }
  let fetching = null;
  let trailMinutes = 15;
  let near = null; // { lat, lon, radius, name }
  let lastDrawn = -1;
  const listeners = new Set();
  const notify = () => listeners.forEach((fn) => fn());

  function viewBox() {
    const rect = viewer.camera.computeViewRectangle();
    if (!rect || earth.cameraHeight() > 8e6) return [-180, -85, 180, 85];
    const d = Cesium.Math.toDegrees;
    // A little wider than the screen, so trails entering from the edge are there.
    const padLon = (d(rect.east) - d(rect.west)) * 0.15, padLat = (d(rect.north) - d(rect.south)) * 0.15;
    return [Math.max(-180, d(rect.west) - padLon), Math.max(-85, d(rect.south) - padLat),
      Math.min(180, d(rect.east) + padLon), Math.min(85, d(rect.north) + padLat)];
  }

  const covers = (box, inner) => box[0] <= inner[0] && box[1] <= inner[1] && box[2] >= inner[2] && box[3] >= inner[3];

  async function load(t, force = false) {
    const box = viewBox();
    if (!force && data && t >= data.start + 5 * 60 && t <= data.end - 2 * 60 && covers(data.bbox, box) && sameNear(data.near)) return;
    if (fetching) return;
    const start = Math.floor(t - WINDOW_BEFORE_S), end = Math.ceil(t + WINDOW_AFTER_S);
    const query = new URLSearchParams({ bbox: box.map((v) => v.toFixed(3)).join(","), start, end });
    if (near) { query.set("near", `${near.lat.toFixed(4)},${near.lon.toFixed(4)}`); query.set("radius_km", String(near.radius)); }
    fetching = getJSON(`${api}/flight-history?${query}`)
      .then((answer) => {
        data = { ...answer, bbox: box, near: near && { ...near } };
        lastDrawn = -1;
        notify();
      })
      .catch((error) => { say(`Flight history is unavailable: ${error.message}`); })
      .finally(() => { fetching = null; });
    await fetching;
  }
  const sameNear = (other) => (!near && !other) || (near && other && near.lat === other.lat && near.lon === other.lon && near.radius === other.radius);

  function draw(t) {
    if (!data) return;
    points.removeAll();
    labels.removeAll();
    trails.buffer.reset();
    const scratchA = new Cesium.Cartesian3(), scratchB = new Cesium.Cartesian3();
    const tail = trailMinutes * 60;
    const showLabels = earth.cameraHeight() < 400e3;
    let shown = 0;
    for (const craft of data.aircraft) {
      const head = interpolate(craft.points, t);
      if (!head) continue;
      shown++;
      const [lon, lat, altFt, index] = head;
      const ground = !altFt || altFt <= 0;
      const rgb = ground ? GROUND_RGB : AIR_RGB;
      const height = Math.max(0, (altFt ?? 0) * FEET);
      const position = Cesium.Cartesian3.fromDegrees(lon, lat, height);
      points.add({ position, pixelSize: ground ? 4 : 6, color: Cesium.Color.fromBytes(rgb[0], rgb[1], rgb[2], 255),
        outlineColor: Cesium.Color.BLACK.withAlpha(0.6), outlineWidth: 1, id: { kind: "history", craft } });
      if (showLabels && craft.call && !ground) {
        labels.add({ position, text: craft.call, font: "11px ui-monospace, monospace", fillColor: Cesium.Color.fromCssColorString("#cfeffa"),
          pixelOffset: new Cesium.Cartesian2(8, -8), showBackground: true, backgroundColor: Cesium.Color.BLACK.withAlpha(0.45),
          disableDepthTestDistance: 2e5 });
      }
      // Trail: back from the head through the recorded fixes, fading to nothing at trailMinutes.
      Cesium.Cartesian3.clone(position, scratchA);
      let previousAge = 0;
      for (let i = index; i >= 0; i--) {
        const p = craft.points[i];
        const age = t - p[0];
        if (age > tail) break;
        if (i < index && craft.points[i + 1][0] - p[0] > MAX_GAP_S) break;
        Cesium.Cartesian3.fromDegrees(p[1], p[2], Math.max(0, (p[3] ?? 0) * FEET), undefined, scratchB);
        trails.buffer.segment(scratchA, scratchB, rgb, 230 * (1 - previousAge / tail), 230 * (1 - age / tail));
        Cesium.Cartesian3.clone(scratchB, scratchA);
        previousAge = age;
      }
    }
    trails.commit();
    data.shown = shown;
    scene.requestRender();
  }

  function setActive(on) {
    if (active === on) return;
    active = on;
    air?.setReplaying(on);
    points.show = trails.show = labels.show = on;
    if (!on) { points.removeAll(); labels.removeAll(); trails.buffer.reset(); trails.commit(); data = null; }
    notify();
    scene.requestRender();
  }

  // The clock in the past (by more than a minute): replay; back to live: live aircraft again.
  function follow() {
    const t = clock.now() / 1000;
    const past = !clock.live && t < Date.now() / 1000 - 60;
    setActive(past);
    if (!past) return;
    load(t);
  }
  clock.subscribe(() => follow());
  viewer.camera.moveEnd.addEventListener(() => { if (active) load(clock.now() / 1000); });

  // Redraw as the clock moves (every frame while playing; the positions are interpolated).
  scene.preRender.addEventListener(() => {
    if (!active || !data) return;
    const t = clock.now() / 1000;
    if (Math.abs(t - lastDrawn) < 0.5) return;
    lastDrawn = t;
    draw(t);
    if (t > data.end - 2 * 60 || t < data.start + 5 * 60) load(t);
  });

  return {
    get active() { return active; },
    get shown() { return data?.shown ?? 0; },
    get recorded() { return data?.aircraft.length ?? 0; },
    get trailMinutes() { return trailMinutes; },
    trailChoices: TRAIL_CHOICES,
    setTrail(minutes) { trailMinutes = minutes; lastDrawn = -1; notify(); },
    get near() { return near; },
    /** Only aircraft that passed within radius_km of a point (null: everything in view). */
    setNear(point) { near = point; if (active) load(clock.now() / 1000, true); notify(); },
    async watches() { return getJSON(`${api}/flight-history/watches`); },
    async watch(lat, lon, name, hours = 6) {
      return getJSON(`${api}/flight-history/watches`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat, lon, name, hours }) });
    },
    async unwatch(id) { return getJSON(`${api}/flight-history/watches/${encodeURIComponent(id)}`, { method: "DELETE" }); },
    async coverage(box = viewBox()) {
      const end = Math.floor(Date.now() / 1000), start = end - 48 * 3600;
      return getJSON(`${api}/flight-history/coverage?bbox=${box.map((v) => v.toFixed(3)).join(",")}&start=${start}&end=${end}`);
    },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    refresh: () => active && load(clock.now() / 1000, true),
  };
}
