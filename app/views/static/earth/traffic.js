// Simulated traffic on the 3D globe: vehicles driving every road around the view.
//
// Roads come from OpenStreetMap vector tiles (z14, read in traffic-worker.js) and are set on the terrain
// once per tile. Without live data, how many vehicles a road carries and how fast they go come from
// its class and the local time of day (rush hours are slower). With a TomTom key, each road takes the
// relative speed of the nearest TomTom live-flow segment, refreshed every two minutes.
//
// Vehicles are billboards in one collection, moved at 30 frames a second by the render governor.

import { Cesium } from "./scene.js";

const ZOOM = 14;
const MAX_HEIGHT = 30000; // camera height (m) above which roads are too small to simulate
const FREE_FLOW = { motorway: 110, trunk: 90, primary: 70, secondary: 55, tertiary: 45, minor: 30, service: 15, busway: 35 };
const PER_KM = { motorway: 40, trunk: 30, primary: 24, secondary: 16, tertiary: 12, minor: 5, service: 2, busway: 3 };
const SENSITIVITY = { motorway: 0.75, trunk: 0.7, primary: 0.6, secondary: 0.5, tertiary: 0.4, minor: 0.25, service: 0.1, busway: 0.3 };
const COLORS = { slow: Cesium.Color.fromCssColorString("#ff5a5a"), busy: Cesium.Color.fromCssColorString("#ffd166"), free: Cesium.Color.fromCssColorString("#5ee08a") };
const RAD = Math.PI / 180;

/** Share of peak traffic at a local hour: quiet at night, peaks around 08:00 and 17:30. */
export function demand(hour) {
  const bump = (center, width) => Math.exp(-((hour - center) ** 2) / (2 * width * width));
  const day = hour > 6 && hour < 22 ? 0.45 : 0;
  return Math.min(1, 0.08 + day * Math.sin((Math.PI * (hour - 6)) / 16) + 0.5 * bump(8, 1.1) + 0.55 * bump(17.5, 1.4));
}

function distanceKm(lon1, lat1, lon2, lat2) {
  const x = (lon2 - lon1) * RAD * Math.cos(((lat1 + lat2) / 2) * RAD);
  const y = (lat2 - lat1) * RAD;
  return Math.hypot(x, y) * 6371;
}

// Roads meeting at a junction share the exact vertex in a tile; ~1 m keys join them.
const nodeKey = (lon, lat) => `${Math.round(lon * 1e5)},${Math.round(lat * 1e5)}`;

export function createTraffic(earth, { config, say }) {
  const { viewer, scene, globe } = earth;
  const camera = viewer.camera;
  const flowUrl = config.traffic_flow_tiles_url || null;
  let roadsUrl = null;
  const worker = new Worker(new URL("./traffic-worker.js", import.meta.url), { type: "module" });
  const pending = new Map();
  let seq = 0;
  worker.onmessage = ({ data }) => {
    const job = pending.get(data.id);
    if (!job) return;
    pending.delete(data.id);
    if (data.error) job.reject(new Error(data.error)); else job.resolve(data);
  };
  const decode = (x, y) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, x, y, z: ZOOM, roadsUrl, flowUrl });
  });

  // Billboards rather than points: a billboard can be pulled toward the eye, so the ground (sampled a
  // little coarser than it is drawn) never cuts a car in half, while buildings still hide it.
  const points = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
  const dot = (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 32;
    const g = c.getContext("2d");
    g.beginPath(); g.arc(16, 16, 12, 0, Math.PI * 2);
    g.fillStyle = "#fff"; g.fill();
    g.lineWidth = 4; g.strokeStyle = "rgba(7, 19, 31, 0.9)"; g.stroke();
    return c;
  })();
  const EYE = new Cesium.Cartesian3(0, 0, -25);
  const NEAR_FAR = new Cesium.NearFarScalar(300, 0.42, 25000, 0.14);
  const tiles = new Map(); // "x/y" → roads set on the terrain
  const scratch = new Cesium.Cartesian3();
  let on = false;
  let max = 3000;
  let speedUp = 5;
  let lines = [];
  let cars = [];
  let cdf = [];
  let load = 0.5;
  let status = "Off.";
  let live = 0;
  let last = 0;
  let flowTimer = 0;
  const listeners = new Set();
  const notify = () => listeners.forEach((fn) => fn());

  // --- Roads ------------------------------------------------------------------------------------
  async function tileUrl() {
    if (roadsUrl) return roadsUrl;
    const tilejson = await fetch(config.street_tiles_url).then((r) => r.json());
    roadsUrl = tilejson.tiles[0];
    return roadsUrl;
  }

  // Roads of one tile, set on the terrain: Cartesian positions and distances along each line.
  async function loadTile(x, y) {
    const { roads, flow } = await decode(x, y);
    const out = [];
    const cartos = [];
    for (const road of roads) {
      const c = road.coords;
      const n = c.length / 2;
      const cum = new Float64Array(n);
      for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + distanceKm(c[2 * i - 2], c[2 * i - 1], c[2 * i], c[2 * i + 1]);
      if (cum[n - 1] < 0.02) continue;
      const first = cartos.length;
      for (let i = 0; i < n; i++) cartos.push(Cesium.Cartographic.fromDegrees(c[2 * i], c[2 * i + 1]));
      out.push({ cls: road.cls, oneway: road.oneway, coords: c, cum, length: cum[n - 1], first, n, level: null, closed: false,
        startKey: nodeKey(c[0], c[1]), endKey: nodeKey(c[2 * n - 2], c[2 * n - 1]) });
    }
    // Ground heights from the terrain (finest level the terrain has); the globe's own tiles may not be
    // loaded yet for roads at the edge of the view.
    if (cartos.length && globe.show) {
      try {
        await Cesium.sampleTerrain(viewer.terrainProvider, Math.min(13, viewer.terrainProvider.maximumLevel ?? 13), cartos);
      } catch { /* flat if terrain fails */ }
    }
    for (const line of out) {
      const pos = new Float64Array(line.n * 3);
      for (let i = 0; i < line.n; i++) {
        const k = cartos[line.first + i];
        const p = Cesium.Cartesian3.fromRadians(k.longitude, k.latitude, (Number.isFinite(k.height) ? k.height : 0) + 7);
        pos[3 * i] = p.x; pos[3 * i + 1] = p.y; pos[3 * i + 2] = p.z;
      }
      line.pos = pos;
    }
    matchFlow(out, flow);
    return out;
  }

  /** Give each road the relative speed of the nearest TomTom segment (within about 40 m). */
  function matchFlow(roads, flow) {
    if (!flow?.length) return;
    const cell = 0.001;
    const grid = new Map();
    for (const f of flow) {
      const c = f.coords;
      for (let i = 0; i < c.length; i += 2) {
        const pts = [[c[i], c[i + 1]]];
        if (i) pts.push([(c[i] + c[i - 2]) / 2, (c[i + 1] + c[i - 1]) / 2]);
        for (const [lon, lat] of pts) {
          const key = `${Math.floor(lon / cell)},${Math.floor(lat / cell)}`;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push({ lon, lat, level: f.level, closed: f.closed });
        }
      }
    }
    for (const line of roads) {
      const [lon, lat] = lonLatAt(line, line.length / 2);
      const gx = Math.floor(lon / cell), gy = Math.floor(lat / cell);
      let best = null, bestKm = 0.04;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const cand of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
          const km = distanceKm(lon, lat, cand.lon, cand.lat);
          if (km < bestKm) { bestKm = km; best = cand; }
        }
      }
      line.level = best ? best.level : null;
      line.closed = best ? best.closed : false;
    }
  }

  function segmentAt(line, km) {
    const cum = line.cum;
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= km) lo = mid; else hi = mid; }
    const step = cum[hi] - cum[lo];
    return [lo, hi, step ? Math.min(1, Math.max(0, (km - cum[lo]) / step)) : 0];
  }
  function lonLatAt(line, km) {
    const [a, b, t] = segmentAt(line, km);
    const c = line.coords;
    return [c[2 * a] + (c[2 * b] - c[2 * a]) * t, c[2 * a + 1] + (c[2 * b + 1] - c[2 * a + 1]) * t];
  }
  function positionAt(line, km, out) {
    const [a, b, t] = segmentAt(line, km);
    const p = line.pos;
    out.x = p[3 * a] + (p[3 * b] - p[3 * a]) * t;
    out.y = p[3 * a + 1] + (p[3 * b + 1] - p[3 * a + 1]) * t;
    out.z = p[3 * a + 2] + (p[3 * b + 2] - p[3 * a + 2]) * t;
    return out;
  }

  // --- Which tiles --------------------------------------------------------------------------------
  function wantedTiles() {
    const height = earth.cameraHeight();
    if (height > MAX_HEIGHT) return null;
    const { lon, lat } = earth.center();
    const n = 2 ** ZOOM;
    const s = Math.sin(Math.max(-85, Math.min(85, lat)) * RAD);
    const fx = ((lon + 180) / 360) * n, fy = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
    const tileKm = (40075 * Math.cos(lat * RAD)) / n;
    // Out to about three camera heights (a tilted view reaches far), at most 4 tiles each way.
    const r = Math.max(1, Math.min(4, Math.ceil((height * 3) / 1000 / tileKm)));
    const list = [];
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = Math.floor(fx) + dx, y = Math.floor(fy) + dy;
      if (y >= 0 && y < n) list.push({ x: ((x % n) + n) % n, y, d: Math.hypot(dx, dy) });
    }
    return list.sort((a, b) => a.d - b.d);
  }

  let refreshing = false, again = false;
  async function refreshTiles() {
    if (!on) return;
    if (refreshing) { again = true; return; }
    refreshing = true;
    try {
      const want = wantedTiles();
      if (!want) {
        status = "Zoom in to a city or town (below about 30 km) and traffic starts on its own.";
        cars = []; points.removeAll(); notify();
        return;
      }
      await tileUrl();
      const keys = new Set(want.map((t) => `${t.x}/${t.y}`));
      for (const key of [...tiles.keys()]) if (!keys.has(key) && tiles.size > keys.size + 12) tiles.delete(key);
      const missing = want.filter((t) => !tiles.has(`${t.x}/${t.y}`));
      if (missing.length) { status = `Loading roads… (${keys.size - missing.length}/${keys.size} tiles)`; notify(); }
      // A few at a time, nearest first; the simulation restarts as tiles arrive.
      for (let i = 0; i < missing.length; i += 6) {
        const batch = missing.slice(i, i + 6);
        await Promise.all(batch.map(async (t) => {
          try { tiles.set(`${t.x}/${t.y}`, await loadTile(t.x, t.y)); } catch { tiles.set(`${t.x}/${t.y}`, []); }
        }));
        if (!on) return;
        rebuild(keys);
      }
      rebuild(keys);
    } finally {
      refreshing = false;
      if (again) { again = false; refreshTiles(); }
    }
  }

  // TomTom refreshes every two minutes: re-read the flow for the loaded tiles onto the same roads.
  async function refreshFlow() {
    if (!on) return;
    await Promise.all([...tiles.entries()].map(async ([key, roads]) => {
      if (!roads.length) return;
      const [x, y] = key.split("/").map(Number);
      try { matchFlow(roads, (await decode(x, y)).flow); } catch { /* keep the last speeds */ }
    }));
    if (on && lines.length) rebuild(new Set(tiles.keys()));
  }

  // --- Simulation ---------------------------------------------------------------------------------
  function localHour() {
    const { lon } = earth.center();
    const now = new Date();
    return (((now.getUTCHours() + now.getUTCMinutes() / 60 + lon / 15) % 24) + 24) % 24;
  }
  function roadSpeed(line) {
    const free = FREE_FLOW[line.cls];
    if (line.closed) return 0;
    if (line.level !== null) return free * Math.max(0.04, line.level);
    return free * (1 - 0.7 * SENSITIVITY[line.cls] * load ** 2);
  }
  const colorFor = (ratio) => (ratio >= 0.75 ? COLORS.free : ratio >= 0.4 ? COLORS.busy : COLORS.slow);

  function pick() {
    const r = Math.random();
    let lo = 0, hi = cdf.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] < r) lo = mid + 1; else hi = mid; }
    return lines[lo];
  }
  /** At the end of a road, carry on along a road joined there (not back the way it came, and only
   *  with the one-way direction); false at a dead end or the edge of the loaded area. */
  function turn(car) {
    const over = car.forward ? car.at - car.line.length : -car.at;
    const key = car.forward ? car.line.endKey : car.line.startKey;
    const options = (nodes.get(key) ?? []).filter(({ line, atStart }) => line !== car.line && !line.closed
      && (atStart ? line.oneway !== -1 : line.oneway !== 1));
    if (!options.length) return false;
    // Busier roads take more of the traffic.
    const weight = ({ line }) => PER_KM[line.cls];
    let r = Math.random() * options.reduce((sum, o) => sum + weight(o), 0);
    const next = options.find((o) => (r -= weight(o)) <= 0) ?? options[0];
    car.line = next.line;
    car.forward = next.atStart;
    car.at = next.atStart ? Math.min(over, next.line.length) : Math.max(0, next.line.length - over);
    const kmh = roadSpeed(next.line);
    car.speed = kmh * car.jitter;
    car.point.color = colorFor(kmh / FREE_FLOW[next.line.cls]);
    return true;
  }

  function place(car, anywhere) {
    const line = pick();
    car.line = line;
    car.forward = line.oneway === 1 ? true : line.oneway === -1 ? false : Math.random() < 0.5;
    car.at = anywhere ? Math.random() * line.length : car.forward ? 0 : line.length;
    car.jitter = 0.85 + Math.random() * 0.3;
    const kmh = roadSpeed(line);
    car.speed = kmh * car.jitter;
    car.point.color = colorFor(kmh / FREE_FLOW[line.cls]);
  }

  // Junctions: every road end, so a car reaching one turns onto a connecting road.
  let nodes = new Map();
  function rebuild(keys) {
    lines = [];
    for (const key of keys) for (const line of tiles.get(key) ?? []) lines.push(line);
    nodes = new Map();
    const join = (key, line, atStart) => { if (!nodes.has(key)) nodes.set(key, []); nodes.get(key).push({ line, atStart }); };
    for (const line of lines) { join(line.startKey, line, true); join(line.endKey, line, false); }
    // Most vehicles go where you are looking: weight falls off past about one camera height.
    const { lon: clon, lat: clat } = earth.center();
    const near = Math.max(0.8, earth.cameraHeight() / 1000);
    for (const line of lines) {
      const [lon, lat] = lonLatAt(line, line.length / 2);
      line.near = 1 / (1 + (distanceKm(clon, clat, lon, lat) / near) ** 2);
    }
    const hour = localHour();
    load = demand(hour);
    live = lines.filter((l) => l.level !== null).length;
    const weights = lines.map((line) => (line.closed ? 0 : line.near * line.length * PER_KM[line.cls] * (0.15 + load) * (line.level === null ? 1 : 1 + 1.5 * (1 - line.level))));
    const total = weights.reduce((a, b) => a + b, 0);
    if (!total) { points.removeAll(); cars = []; status = "No drivable roads here."; notify(); return; }
    cdf = [];
    weights.reduce((sum, w, i) => (cdf[i] = sum + w / total), 0);
    const count = Math.max(1, Math.min(max, Math.round(total * 4)));
    // Cars already driving keep going (new tiles or new live speeds never make them jump); only
    // cars on roads that left the area go, and new ones fill up to the count.
    const present = new Set(lines);
    const kept = [];
    for (const car of cars) {
      if (present.has(car.line) && kept.length < count) {
        const kmh = roadSpeed(car.line);
        car.speed = kmh * car.jitter;
        car.point.color = colorFor(kmh / FREE_FLOW[car.line.cls]);
        kept.push(car);
      } else points.remove(car.point);
    }
    cars = kept;
    while (cars.length < count) {
      const car = { point: points.add({ position: Cesium.Cartesian3.ZERO, image: dot, eyeOffset: EYE, scaleByDistance: NEAR_FAR }) };
      place(car, true);
      car.point.position = positionAt(car.line, car.at, scratch);
      cars.push(car);
    }
    const time = `${String(Math.floor(hour)).padStart(2, "0")}:${String(Math.floor((hour % 1) * 60)).padStart(2, "0")}`;
    status = flowUrl
      ? live ? `${count.toLocaleString()} vehicles on ${lines.length.toLocaleString()} roads. Live TomTom speeds on ${live.toLocaleString()} of them, refreshed every 2 minutes; the rest are simulated for ${time} local time.`
        : `${count.toLocaleString()} vehicles. Waiting for TomTom live flow… speeds are simulated for ${time} local time until it loads.`
      : `${count.toLocaleString()} vehicles on ${lines.length.toLocaleString()} roads. Speeds are simulated from road type and the local time (${time}, ${Math.round(load * 100)}% of peak). Add TOMTOM_API_KEY for live speeds.`;
    notify();
    last = performance.now();
    scene.requestRender();
  }

  function step() {
    if (!on || !cars.length) return;
    const now = performance.now();
    const hours = (Math.min(100, now - last) / 3.6e6) * speedUp;
    last = now;
    for (const car of cars) {
      car.at += (car.forward ? 1 : -1) * car.speed * hours;
      // Junctions far outside the view would draw cars off into nowhere: those respawn instead.
      if ((car.at > car.line.length || car.at < 0) && !(car.line.near > 0.02 && turn(car))) place(car, false);
      car.point.position = positionAt(car.line, car.at, scratch);
    }
  }
  scene.preRender.addEventListener(step);

  // --- Control ------------------------------------------------------------------------------------
  let settleTimer = 0;
  const onSettle = () => { clearTimeout(settleTimer); settleTimer = setTimeout(refreshTiles, 250); };

  function set(value) {
    if (value === on) return;
    on = value;
    if (on) {
      earth.governor.hold("traffic", 30);
      camera.moveEnd.addEventListener(onSettle);
      if (flowUrl) flowTimer = setInterval(refreshFlow, 120000);
      refreshTiles();
    } else {
      earth.governor.release("traffic");
      camera.moveEnd.removeEventListener(onSettle);
      clearInterval(flowTimer);
      points.removeAll();
      cars = [];
      status = "Off.";
      scene.requestRender();
    }
    notify();
  }

  // --- Drawer panel ------------------------------------------------------------------------------
  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    for (const child of children) if (child != null) node.append(child);
    return node;
  };
  const input = el("input", { type: "checkbox" });
  input.addEventListener("change", () => set(input.checked));
  const density = el("input", { type: "range", min: "200", max: "6000", step: "100", value: String(max) });
  density.setAttribute("aria-label", "Most vehicles to draw");
  density.addEventListener("change", () => api.setMax(Number(density.value)));
  const pace = el("select", {});
  pace.setAttribute("aria-label", "Simulation speed");
  for (const [value, text] of [["1", "Real time"], ["5", "5× faster"], ["15", "15× faster"], ["60", "60× faster"]]) pace.append(el("option", { value, textContent: text }));
  pace.value = String(speedUp);
  pace.addEventListener("change", () => api.setSpeed(Number(pace.value)));
  const statusLine = el("p", { className: "drawer-note" });
  statusLine.setAttribute("role", "status");
  const controls = el("div", { className: "traffic-controls" },
    el("label", {}, el("span", { textContent: "Vehicles" }), density),
    el("label", {}, el("span", { textContent: "Speed" }), pace));
  const legend = el("p", { className: "traffic-legend" },
    el("i", { className: "is-free" }), "free flow ", el("i", { className: "is-busy" }), "busy ", el("i", { className: "is-slow" }), "slow or jammed");
  const panel = el("div", { className: "motion-box" },
    el("h3", { className: "drawer-sub", textContent: "Simulation" }),
    el("label", { className: "switch" }, input, el("span", { textContent: "Traffic simulation" }),
      el("small", { textContent: flowUrl ? "Vehicles on every road; TomTom live speeds" : "Vehicles on every road, by road type and local time" })),
    controls, legend, statusLine);
  const paintPanel = () => {
    input.checked = on;
    controls.hidden = legend.hidden = statusLine.hidden = !on;
    statusLine.textContent = status;
  };
  listeners.add(paintPanel);
  paintPanel();

  const api = {
    panel,
    get on() { return on; },
    set,
    get status() { return status; },
    get max() { return max; },
    get speedUp() { return speedUp; },
    get live() { return Boolean(flowUrl); },
    setMax(value) { max = Math.max(100, Math.min(6000, value)); if (on && lines.length) rebuild(new Set(tiles.keys())); },
    setSpeed(value) { speedUp = Math.max(1, Math.min(120, value)); notify(); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  return api;
}
