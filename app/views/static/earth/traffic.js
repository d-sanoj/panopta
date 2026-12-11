// Simulated traffic on the 3D globe: vehicles driving every road around the view.
//
// All the heavy work runs in a small pool of workers (traffic-worker.js): each reads a z14 road tile,
// sets every road on the ground from the elevation tile the globe itself uses, and returns ready
// Earth-fixed positions, distances along each road and junction keys. The main thread only moves cars
// along those arrays, about 30 times a second, so zooming and tilting never wait on traffic.
//
// Without live data, how many vehicles a road carries and how fast they go come from its class and the
// local time of day (rush hours are slower). With a TomTom key, each road takes the relative speed of
// the nearest TomTom live-flow segment, refreshed every two minutes. Cars turn at junctions and keep
// to one-way streets. They are billboards from one fixed pool, shown or hidden, never re-created.
//
// Close to the ground the nearest vehicles (MAX_MODELS at most) also get small 3D bodies: cars, vans,
// buses, box lorries and articulated lorries in random colours, from boxmodels.js. Their models are pooled
// per kind and handed from car to car as the camera moves, so a few dozen draw calls cover the street.

import { Cesium } from "./scene.js";
import { terrariumUrl } from "./terrain.js";
import { getJSON } from "./net.js";
import { modelUrl, VEHICLES, vehicleColour, vehicleKind } from "./boxmodels.js";

const ZOOM = 14;
const DEM_ZOOM = 13;
const MAX_HEIGHT = 30000; // camera height (m) above which roads are too small to simulate
const MAX_RING = 3; // road tiles each way from the centre (7 × 7 at most, ~17 km across)
const FREE_FLOW = { motorway: 110, trunk: 90, primary: 70, secondary: 55, tertiary: 45, minor: 30, service: 15, busway: 35 };
const PER_KM = { motorway: 40, trunk: 30, primary: 24, secondary: 16, tertiary: 12, minor: 5, service: 2, busway: 3 };
const SENSITIVITY = { motorway: 0.75, trunk: 0.7, primary: 0.6, secondary: 0.5, tertiary: 0.4, minor: 0.25, service: 0.1, busway: 0.3 };
const COLORS = { slow: Cesium.Color.fromCssColorString("#ff5a5a"), busy: Cesium.Color.fromCssColorString("#ffd166"), free: Cesium.Color.fromCssColorString("#5ee08a") };
const RAD = Math.PI / 180;
const MODEL_HEIGHT = 3000; // camera height (m) below which the nearest vehicles are drawn as 3D models
const MAX_MODELS = 150;
const MODEL_MS = 400; // how often the nearest vehicles are chosen again
const LIFT = 7; // the road line rides this far above the ground it was built on (traffic-worker LIFT)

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

export function createTraffic(earth, { config, say }) {
  const { viewer, scene } = earth;
  const camera = viewer.camera;
  const flowUrl = config.traffic_flow_tiles_url || null;
  let roadsUrl = null;

  // --- Worker pool --------------------------------------------------------------------------------
  const pool = Array.from({ length: Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 2)) },
    () => new Worker(new URL("./traffic-worker.js", import.meta.url), { type: "module" }));
  const pending = new Map();
  let seq = 0;
  for (const worker of pool) {
    worker.onmessage = ({ data }) => {
      const job = pending.get(data.id);
      if (!job) return;
      pending.delete(data.id);
      if (data.error) job.reject(new Error(data.error)); else job.resolve(data);
    };
  }
  const decode = (x, y) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    const shift = ZOOM - DEM_ZOOM;
    pool[id % pool.length].postMessage({ id, x, y, z: ZOOM, roadsUrl, flowUrl, demUrl: terrariumUrl(DEM_ZOOM, x >> shift, y >> shift) });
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
    // A URL, not the canvas: Cesium keys its texture atlas by URL, so every car shares one image
    // (a canvas object is packed into the atlas again for each billboard).
    return c.toDataURL();
  })();
  const EYE = new Cesium.Cartesian3(0, 0, -25);
  const NEAR_FAR = new Cesium.NearFarScalar(300, 0.42, 25000, 0.14);
  const tiles = new Map(); // "x/y" → roads (or a promise while loading)
  const scratch = new Cesium.Cartesian3();
  const spare = []; // pooled billboards not in use
  let on = false;
  let max = 3000;
  let speedUp = 5;
  let lines = [];
  let cars = [];
  let cdf = new Float64Array(0);
  let load = 0.5;
  let status = "Off.";
  let live = 0;
  let last = 0;
  let flowTimer = 0;
  const listeners = new Set();
  const notify = () => listeners.forEach((fn) => fn());

  function billboard() {
    const b = spare.pop() ?? points.add({ position: Cesium.Cartesian3.ZERO, image: dot, eyeOffset: EYE, scaleByDistance: NEAR_FAR });
    b.show = true;
    return b;
  }
  function release(b) { b.show = false; spare.push(b); }

  // --- 3D bodies for the nearest vehicles ---------------------------------------------------------
  const pools = new Map(); // kind → idle models
  const making = new Map(); // kind → models being loaded
  let modelled = new Set();
  let lastChoice = 0;
  const sphere = new Cesium.BoundingSphere(new Cesium.Cartesian3(), 12);
  const fwd = new Cesium.Cartesian3(), up = new Cesium.Cartesian3(), left = new Cesium.Cartesian3(), at = new Cesium.Cartesian3();

  function makeModel(kind) {
    if ((making.get(kind) ?? 0) >= 8) return;
    making.set(kind, (making.get(kind) ?? 0) + 1);
    Cesium.Model.fromGltfAsync({
      url: modelUrl(kind, VEHICLES[kind]), upAxis: Cesium.Axis.Z, forwardAxis: Cesium.Axis.X,
      minimumPixelSize: 9, maximumScale: 12, colorBlendMode: Cesium.ColorBlendMode.HIGHLIGHT,
      shadows: Cesium.ShadowMode.DISABLED, show: false,
    }).then((model) => {
      if (!pools.has(kind)) pools.set(kind, []);
      if (on) { pools.get(kind).push(scene.primitives.add(model)); scene.requestRender(); } else model.destroy();
    }).catch(() => { /* the dot stays: a model is decoration */ })
      .finally(() => making.set(kind, making.get(kind) - 1));
  }

  function unmodel(car) {
    if (!car.model) return;
    car.model.show = false;
    pools.get(car.kind)?.push(car.model);
    car.model = null;
    car.point.show = true; // drop() hides it again when the car itself goes
  }

  /** Point a car's model along its road, on the ground. */
  function orient(car) {
    const { pos } = car.line;
    const a = 3 * car.seg, b = a + 3, sign = car.forward ? 1 : -1;
    fwd.x = (pos[b] - pos[a]) * sign; fwd.y = (pos[b + 1] - pos[a + 1]) * sign; fwd.z = (pos[b + 2] - pos[a + 2]) * sign;
    const p = car.point.position;
    Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(p, up);
    Cesium.Cartesian3.cross(up, fwd, left);
    if (Cesium.Cartesian3.magnitudeSquared(left) < 1e-12) return;
    Cesium.Cartesian3.normalize(left, left);
    Cesium.Cartesian3.cross(left, up, fwd);
    Cesium.Cartesian3.add(p, Cesium.Cartesian3.multiplyByScalar(up, -(car.sink ?? LIFT - 1), at), at);
    // Each car its own matrix: a model keeps the matrix it is given, so a shared one would stack them all.
    const m = (car.matrix ??= new Cesium.Matrix4());
    m[0] = fwd.x; m[1] = fwd.y; m[2] = fwd.z; m[3] = 0;
    m[4] = left.x; m[5] = left.y; m[6] = left.z; m[7] = 0;
    m[8] = up.x; m[9] = up.y; m[10] = up.z; m[11] = 0;
    m[12] = at.x; m[13] = at.y; m[14] = at.z; m[15] = 1;
    car.model.modelMatrix = m;
  }

  // The drawn ground is finer than the elevation tile the roads were built on, so a fixed drop would bury
  // some bodies: each one is set on the globe's own surface where it is, measured as it is chosen.
  const spot = new Cesium.Cartographic();
  function settle(car) {
    Cesium.Ellipsoid.WGS84.cartesianToCartographic(car.point.position, spot);
    const ground = scene.globe.getHeight(spot);
    car.sink = ground === undefined ? LIFT - 1 : Math.max(-3, Math.min(LIFT + 6, spot.height - ground - 0.2));
  }

  /** Give the nearest vehicles a 3D body (and hide their dot); the rest keep their dot. */
  function chooseModelled(now) {
    lastChoice = now;
    const height = earth.cameraHeight();
    const next = new Set();
    if (height < MODEL_HEIGHT) {
      const eye = camera.positionWC, range = Math.max(900, height * 5) ** 2;
      // Only vehicles in view: the nearest by distance are often below and behind the camera.
      const view = camera.frustum.computeCullingVolume(camera.positionWC, camera.directionWC, camera.upWC);
      const near = [];
      for (const car of cars) {
        const d = Cesium.Cartesian3.distanceSquared(car.point.position, eye);
        if (d >= range) continue;
        Cesium.Cartesian3.clone(car.point.position, sphere.center);
        if (view.computeVisibility(sphere) !== Cesium.Intersect.OUTSIDE) near.push([d, car]);
      }
      near.sort((x, y) => x[0] - y[0]);
      for (let i = 0; i < near.length && i < MAX_MODELS; i++) next.add(near[i][1]);
    }
    for (const car of modelled) if (!next.has(car)) unmodel(car);
    for (const car of next) {
      if (car.model) { settle(car); continue; }
      const model = pools.get(car.kind)?.pop();
      if (!model) { makeModel(car.kind); continue; }
      car.model = model;
      settle(car);
      model.color = car.colour;
      orient(car);
      model.show = true;
      car.point.show = false;
    }
    modelled = new Set([...next].filter((car) => car.model));
  }

  function drop(car) {
    unmodel(car);
    release(car.point);
  }

  // --- Roads ------------------------------------------------------------------------------------
  async function tileUrl() {
    if (roadsUrl) return roadsUrl;
    const tilejson = await getJSON(config.street_tiles_url);
    roadsUrl = tilejson.tiles[0];
    return roadsUrl;
  }

  async function loadTile(x, y) {
    const { roads, flow } = await decode(x, y);
    for (const road of roads) {
      road.length = road.cum[road.cum.length - 1];
      road.level = null;
      road.closed = false;
    }
    matchFlow(roads, flow);
    return roads;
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
      const lon = line.midLon, lat = line.midLat;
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

  // Position at `km` along a road, written into `out`. Cars remember their segment, so this is O(1)
  // per frame (a car only ever moves a little way along).
  function positionAt(car, out) {
    const { cum, pos } = car.line;
    let i = Math.min(car.seg ?? 0, cum.length - 2);
    while (i > 0 && cum[i] > car.at) i--;
    while (i < cum.length - 2 && cum[i + 1] < car.at) i++;
    car.seg = i;
    const span = cum[i + 1] - cum[i];
    const t = span ? Math.min(1, Math.max(0, (car.at - cum[i]) / span)) : 0;
    const a = 3 * i, b = a + 3;
    out.x = pos[a] + (pos[b] - pos[a]) * t;
    out.y = pos[a + 1] + (pos[b + 1] - pos[a + 1]) * t;
    out.z = pos[a + 2] + (pos[b + 2] - pos[a + 2]) * t;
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
    // Out to about two camera heights; beyond that cars are specks.
    const r = Math.max(1, Math.min(MAX_RING, Math.ceil((height * 2) / 1000 / tileKm)));
    const list = [];
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = Math.floor(fx) + dx, y = Math.floor(fy) + dy;
      if (y >= 0 && y < n) list.push({ x: ((x % n) + n) % n, y, d: Math.hypot(dx, dy) });
    }
    return list.sort((a, b) => a.d - b.d);
  }

  let generation = 0;
  let keys = new Set();
  let rebuildTimer = 0;
  // Rebuilds come at most twice a second while tiles stream in.
  function scheduleRebuild() {
    if (rebuildTimer) return;
    rebuildTimer = setTimeout(() => { rebuildTimer = 0; if (on) rebuild(); }, 500);
  }

  async function refreshTiles() {
    if (!on) return;
    const gen = ++generation;
    const want = wantedTiles();
    if (!want) {
      status = "Zoom in to a city or town (below about 30 km) and traffic starts on its own.";
      for (const car of cars) drop(car);
      cars = []; lines = [];
      notify(); scene.requestRender();
      return;
    }
    await tileUrl();
    if (gen !== generation) return;
    keys = new Set(want.map((t) => `${t.x}/${t.y}`));
    // Keep a few dozen tiles beyond the view so turning back costs nothing.
    if (tiles.size > keys.size + 40) for (const key of [...tiles.keys()]) if (!keys.has(key) && tiles.size > keys.size + 24) tiles.delete(key);
    const missing = want.filter((t) => !tiles.has(`${t.x}/${t.y}`));
    if (!missing.length) { rebuild(); return; }
    status = `Loading roads… (${keys.size - missing.length}/${keys.size} tiles)`;
    notify();
    if (missing.length < keys.size) rebuild(); // the loaded part starts at once
    await Promise.all(missing.map(async (t) => {
      const key = `${t.x}/${t.y}`;
      const job = loadTile(t.x, t.y).catch(() => []);
      tiles.set(key, job);
      tiles.set(key, await job);
      // A tile a later view also wants still counts: rebuild for whatever view is current.
      if (on && keys.has(key)) scheduleRebuild();
    }));
    if (gen === generation && on) { clearTimeout(rebuildTimer); rebuildTimer = 0; rebuild(); }
  }

  // TomTom refreshes every two minutes: re-read the flow for the loaded tiles onto the same roads.
  async function refreshFlow() {
    if (!on) return;
    await Promise.all([...tiles.entries()].map(async ([key, roads]) => {
      if (!Array.isArray(roads) || !roads.length) return;
      const [x, y] = key.split("/").map(Number);
      try { matchFlow(roads, (await decode(x, y)).flow); } catch { /* keep the last speeds */ }
    }));
    if (on && lines.length) rebuild();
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
  function setSpeed(car) {
    const kmh = roadSpeed(car.line);
    car.speed = kmh * car.jitter;
    car.point.color = colorFor(kmh / FREE_FLOW[car.line.cls]);
  }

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
    const options = nodes.get(car.forward ? car.line.endKey : car.line.startKey);
    if (!options) return false;
    let total = 0;
    for (const o of options) if (o.line !== car.line && !o.line.closed && (o.atStart ? o.line.oneway !== -1 : o.line.oneway !== 1)) total += PER_KM[o.line.cls];
    if (!total) return false;
    // Busier roads take more of the traffic.
    let r = Math.random() * total, next = null;
    for (const o of options) {
      if (o.line === car.line || o.line.closed || (o.atStart ? o.line.oneway === -1 : o.line.oneway === 1)) continue;
      next = o;
      if ((r -= PER_KM[o.line.cls]) <= 0) break;
    }
    car.line = next.line;
    car.forward = next.atStart;
    car.at = next.atStart ? Math.min(over, next.line.length) : Math.max(0, next.line.length - over);
    car.seg = next.atStart ? 0 : next.line.cum.length - 2;
    setSpeed(car);
    return true;
  }

  function place(car, anywhere) {
    const line = pick();
    car.line = line;
    car.forward = line.oneway === 1 ? true : line.oneway === -1 ? false : Math.random() < 0.5;
    car.at = anywhere ? Math.random() * line.length : car.forward ? 0 : line.length;
    car.seg = car.forward && !anywhere ? 0 : line.cum.length - 2;
    car.jitter = 0.85 + Math.random() * 0.3;
    if (!car.kind) {
      car.kind = vehicleKind(line.cls);
      car.colour = Cesium.Color.fromCssColorString(vehicleColour(car.kind));
    }
    setSpeed(car);
  }

  // Junctions: every road end, so a car reaching one turns onto a connecting road.
  let nodes = new Map();
  function rebuild() {
    lines = [];
    for (const key of keys) { const roads = tiles.get(key); if (Array.isArray(roads)) for (const line of roads) lines.push(line); }
    nodes = new Map();
    for (const line of lines) {
      let a = nodes.get(line.startKey); if (!a) nodes.set(line.startKey, (a = [])); a.push({ line, atStart: true });
      let b = nodes.get(line.endKey); if (!b) nodes.set(line.endKey, (b = [])); b.push({ line, atStart: false });
    }
    // Most vehicles go where you are looking: weight falls off past about one camera height.
    const { lon: clon, lat: clat } = earth.center();
    const near = Math.max(0.8, earth.cameraHeight() / 1000);
    const hour = localHour();
    load = demand(hour);
    live = 0;
    cdf = new Float64Array(lines.length);
    let total = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.level !== null) live++;
      line.near = 1 / (1 + (distanceKm(clon, clat, line.midLon, line.midLat) / near) ** 2);
      total += line.closed ? 0 : line.near * line.length * PER_KM[line.cls] * (0.15 + load) * (line.level === null ? 1 : 1 + 1.5 * (1 - line.level));
      cdf[i] = total;
    }
    if (!total) {
      for (const car of cars) drop(car);
      cars = []; status = lines.length ? "No drivable roads here." : status; notify(); return;
    }
    for (let i = 0; i < cdf.length; i++) cdf[i] /= total;
    const count = Math.max(1, Math.min(max, Math.round(total * 4)));
    // Cars already driving keep going (new tiles or new live speeds never make them jump); only
    // cars on roads that left the area go, and new ones fill up to the count.
    const present = new Set(lines);
    const kept = [];
    for (const car of cars) {
      if (present.has(car.line) && kept.length < count) { setSpeed(car); kept.push(car); } else drop(car);
    }
    cars = kept;
    while (cars.length < count) {
      const car = { point: billboard() };
      place(car, true);
      car.point.position = positionAt(car, scratch);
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
    if (now - last < 30) return; // ~30 moves a second: smooth, and half the work at 60 fps
    const hours = (Math.min(100, now - last) / 3.6e6) * speedUp;
    last = now;
    for (const car of cars) {
      car.at += (car.forward ? 1 : -1) * car.speed * hours;
      // Junctions far outside the view would draw cars off into nowhere: those respawn instead.
      if ((car.at > car.line.length || car.at < 0) && !(car.line.near > 0.02 && turn(car))) place(car, false);
      car.point.position = positionAt(car, scratch);
      if (car.model) orient(car);
    }
    if (now - lastChoice > MODEL_MS) chooseModelled(now);
  }
  scene.preRender.addEventListener(step);

  // --- Control ------------------------------------------------------------------------------------
  let settleTimer = 0;
  const onSettle = () => { clearTimeout(settleTimer); settleTimer = setTimeout(refreshTiles, 300); };

  function set(value) {
    if (value === on) return;
    on = value;
    if (on) {
      earth.governor.hold("traffic", 30);
      camera.moveEnd.addEventListener(onSettle);
      if (flowUrl) flowTimer = setInterval(refreshFlow, 120000);
      refreshTiles();
    } else {
      generation++;
      earth.governor.release("traffic");
      camera.moveEnd.removeEventListener(onSettle);
      clearInterval(flowTimer);
      clearTimeout(rebuildTimer); rebuildTimer = 0;
      for (const car of cars) drop(car);
      // Free the 3D bodies' GPU memory while traffic is off.
      for (const pool of pools.values()) for (const model of pool) scene.primitives.remove(model);
      pools.clear();
      modelled = new Set();
      cars = []; lines = [];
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
    // Vehicles drawn as 3D bodies now, by kind (the rest are dots).
    get modelled() { const out = {}; for (const car of modelled) out[car.kind] = (out[car.kind] ?? 0) + 1; return out; },
    set,
    get status() { return status; },
    get max() { return max; },
    get speedUp() { return speedUp; },
    get live() { return Boolean(flowUrl); },
    setMax(value) { max = Math.max(100, Math.min(6000, value)); if (on && lines.length) rebuild(); },
    setSpeed(value) { speedUp = Math.max(1, Math.min(120, value)); notify(); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  return api;
}
