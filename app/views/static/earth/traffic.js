// Simulated traffic on the 3D globe: vehicles driving every road around the view.
//
// All the heavy work runs in a small pool of workers (traffic-worker.js): each reads a z14 road tile,
// sets every road on the ground from the elevation tile the globe itself uses, and returns ready
// Earth-fixed positions, distances along each road and junction keys. The main thread only moves cars
// along those arrays, about 30 times a second, so zooming and tilting never wait on traffic.
//
// Without live data, how many vehicles a road carries and how fast they go come from its class and the
// local time of day (rush hours are slower). With a TomTom key, each road takes the relative speed of
// the nearest TomTom live-flow segment, refreshed every two minutes. In the Netherlands, keyless, roads
// next to an NDW sensor drive at the speed it measured in the last minute (matched by distance and, on
// one-way carriageways, by travel direction). Cars turn at junctions and keep to one-way streets.
//
// Every vehicle is a tiny 3D model (car, van, box lorry, articulated lorry or bus, in a random colour,
// from boxmodels.js), all drawn by vehicles3d.js in one instanced draw per kind. From high up the models
// grow just enough to stay visible, so there are no dots at any height.

import { Cesium } from "./scene.js";
import { terrariumUrl } from "./terrain.js";
import { getJSON } from "./net.js";
import { vehicleColour, vehicleKind } from "./boxmodels.js";
import { VehicleInstances } from "./vehicles3d.js";

const ZOOM = 14;
const DEM_ZOOM = 13;
const MAX_HEIGHT = 30000; // camera height (m) above which roads are too small to simulate
const MAX_RING = 3; // road tiles each way from the centre (7 × 7 at most, ~17 km across)
const FREE_FLOW = { motorway: 110, trunk: 90, primary: 70, secondary: 55, tertiary: 45, minor: 30, service: 15, busway: 35 };
const PER_KM = { motorway: 40, trunk: 30, primary: 24, secondary: 16, tertiary: 12, minor: 5, service: 2, busway: 3 };
const SENSITIVITY = { motorway: 0.75, trunk: 0.7, primary: 0.6, secondary: 0.5, tertiary: 0.4, minor: 0.25, service: 0.1, busway: 0.3 };
const RAD = Math.PI / 180;
const SETTLE_PER_STEP = 120; // vehicles set on the drawn ground per step, in turn
const SPAWN_HEADWAY = 3; // simulated seconds between departures from one dead end
const LIFT = 7; // the road line rides this far above the ground it was built on (traffic-worker LIFT)

/** Share of peak traffic at a local hour: quiet at night, peaks around 08:00 and 17:30. */
export function demand(hour) {
  const bump = (center, width) => Math.exp(-((hour - center) ** 2) / (2 * width * width));
  const day = hour > 6 && hour < 22 ? 0.45 : 0;
  return Math.min(1, 0.08 + day * Math.sin((Math.PI * (hour - 6)) / 16) + 0.5 * bump(8, 1.1) + 0.55 * bump(17.5, 1.4));
}

/** Whether a [west, south, east, north] box touches the Netherlands (NDW's coverage). */
export function nearNetherlands(box) {
  const [w, s, e, n] = box.map(Number);
  return w < 7.3 && e > 3.3 && s < 53.6 && n > 50.7;
}

function bearingOf(line) {
  const c = line.coords, k = c.length - 2;
  const lat = ((c[1] + c[k + 1]) / 2) * RAD;
  const dx = (c[k] - c[0]) * Math.cos(lat), dy = c[k + 1] - c[1];
  return ((Math.atan2(dx, dy) / RAD) + 360) % 360;
}

/** Give roads near an NDW sensor (within 60 m of the road's middle or ends) the speed it measured, as a
 *  share of the road's free-flow speed. A one-way carriageway only takes a sensor facing its way, so the
 *  two sides of a motorway keep their own speeds. Roads that TomTom already gave a speed keep it. */
export function matchSensors(roads, sensors) {
  for (const line of roads) if (line.sensor) { line.sensor = null; line.level = null; }
  if (!sensors?.length) return 0;
  const cell = 0.002;
  const grid = new Map();
  for (const s of sensors) {
    const key = `${Math.floor(s[0] / cell)},${Math.floor(s[1] / cell)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(s);
  }
  let matched = 0;
  for (const line of roads) {
    if (line.level !== null && line.level !== undefined) continue;
    const free = FREE_FLOW[line.cls];
    if (!free || line.cls === "service" || line.cls === "minor") continue;
    const heading = line.oneway ? (bearingOf(line) + (line.oneway === -1 ? 180 : 0)) % 360 : null;
    const c = line.coords, k = c.length - 2;
    const probes = [[line.midLon, line.midLat], [c[0], c[1]], [c[k], c[k + 1]]];
    let best = null, bestKm = 0.06;
    for (const [lon, lat] of probes) {
      const gx = Math.floor(lon / cell), gy = Math.floor(lat / cell);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const s of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
          if (heading !== null && s[2] !== null && s[2] !== undefined) {
            const turn = Math.abs(((s[2] - heading + 540) % 360) - 180);
            if (turn > 70) continue;
          }
          const km = distanceKm(lon, lat, s[0], s[1]);
          if (km < bestKm) { bestKm = km; best = s; }
        }
      }
    }
    if (best) {
      line.level = Math.max(0.04, Math.min(1.3, best[3] / free));
      line.sensor = best;
      matched++;
    }
  }
  return matched;
}

function distanceKm(lon1, lat1, lon2, lat2) {
  const x = (lon2 - lon1) * RAD * Math.cos(((lat1 + lat2) / 2) * RAD);
  const y = (lat2 - lat1) * RAD;
  return Math.hypot(x, y) * 6371;
}

/** A single road must meet this node, and the endpoint must be inside its vector tile. */
export function isTrafficDeadEnd(nodes, line, atStart) {
  if (line.cls !== "minor" && line.cls !== "service") return false;
  const local = atStart ? line.startLocal : line.endLocal;
  const key = atStart ? line.startKey : line.endKey;
  return local === true && nodes.get(key)?.length === 1;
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

  const vehicles = scene.primitives.add(new VehicleInstances());
  const tiles = new Map(); // "x/y" → roads (or a promise while loading)
  let on = false;
  let max = 3000;
  let speedUp = 5;
  let lines = [];
  let cars = [];
  let spawnPoints = [];
  let spawnIndex = 0;
  let simulatedSeconds = 0;
  let targetCount = 0;
  let activeRoads = new Set();
  let load = 0.5;
  let status = "Off.";
  let live = 0;
  let last = 0;
  let flowTimer = 0;
  const listeners = new Set();
  const notify = () => listeners.forEach((fn) => fn());

  // --- Drawing ------------------------------------------------------------------------------------
  const fwd = new Cesium.Cartesian3(), up = new Cesium.Cartesian3(), at = new Cesium.Cartesian3();

  // The road line rides LIFT above the elevation tile it was built on, but the drawn ground is finer than
  // that tile: each vehicle is set on the globe's own surface where it is, a few vehicles per step in
  // turn, and keeps the drop it was given until its turn comes round again.
  const spot = new Cesium.Cartographic();
  let settleNext = 0;
  function settle(car) {
    Cesium.Ellipsoid.WGS84.cartesianToCartographic(car.pos, spot);
    const ground = scene.globe.getHeight(spot);
    car.sink = ground === undefined ? LIFT - 1 : Math.max(-3, Math.min(LIFT + 6, spot.height - ground - 0.2));
  }

  /** Write every vehicle into the instanced renderer: on its road, facing along it, on the ground. */
  function draw() {
    if (!cars.length) { vehicles.begin(Cesium.Cartesian3.ZERO, 1); vehicles.commit(); return; }
    for (let n = 0; n < SETTLE_PER_STEP && n < cars.length; n++) settle(cars[settleNext++ % cars.length]);
    vehicles.begin(cars[0].pos, 60000);
    for (const car of cars) {
      const { pos } = car.line;
      const a = 3 * car.seg, b = a + 3, sign = car.forward ? 1 : -1;
      Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(car.pos, up);
      fwd.x = (pos[b] - pos[a]) * sign; fwd.y = (pos[b + 1] - pos[a + 1]) * sign; fwd.z = (pos[b + 2] - pos[a + 2]) * sign;
      // Level with the ground: drop the climb, keep the heading.
      const climb = Cesium.Cartesian3.dot(fwd, up);
      fwd.x -= up.x * climb; fwd.y -= up.y * climb; fwd.z -= up.z * climb;
      const length = Math.hypot(fwd.x, fwd.y, fwd.z);
      if (length < 1e-9) { fwd.x = up.y; fwd.y = -up.x; fwd.z = 0; } else { fwd.x /= length; fwd.y /= length; fwd.z /= length; }
      const sink = car.sink ?? LIFT - 1;
      at.x = car.pos.x - up.x * sink; at.y = car.pos.y - up.y * sink; at.z = car.pos.z - up.z * sink;
      vehicles.add(car.kind, at, fwd, up, car.colour[0], car.colour[1], car.colour[2]);
    }
    vehicles.commit();
    scene.requestRender();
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
    matchSensors(roads, sensors);
    return roads;
  }

  // --- NDW sensors (Netherlands, keyless) -------------------------------------------------------------
  // [lon, lat, bearing, km/h, vehicles an hour] for the loaded area, refreshed every 90 s while it overlaps NL.
  let sensors = [];
  let sensorTimer = 0;
  let measured = 0;
  async function refreshSensors() {
    if (!on) return;
    const box = loadedBox();
    if (!box || !nearNetherlands(box)) { if (sensors.length) { sensors = []; rematch(); } return; }
    try {
      const data = await getJSON(`/api/v1/traffic/ndw?west=${box[0]}&south=${box[1]}&east=${box[2]}&north=${box[3]}`);
      sensors = Array.isArray(data.sensors) ? data.sensors : [];
    } catch {
      return; // keep the last minute's speeds; the simulation fills in meanwhile
    }
    rematch();
  }
  function loadedBox() {
    let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
    for (const roads of tiles.values()) if (Array.isArray(roads)) for (const line of roads) {
      west = Math.min(west, line.midLon); east = Math.max(east, line.midLon);
      south = Math.min(south, line.midLat); north = Math.max(north, line.midLat);
    }
    if (!Number.isFinite(west)) return null;
    const pad = 0.01;
    return [west - pad, south - pad, east + pad, north + pad].map((v) => v.toFixed(4));
  }
  function rematch() {
    for (const roads of tiles.values()) if (Array.isArray(roads)) matchSensors(roads, sensors);
    if (on && lines.length) rebuild();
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
      clearTimeout(rebuildTimer); rebuildTimer = 0;
      keys.clear();
      cars = []; lines = []; spawnPoints = []; targetCount = 0; activeRoads.clear();
      draw(); notify();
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
    if (gen === generation && on) { clearTimeout(rebuildTimer); rebuildTimer = 0; rebuild(); refreshSensors(); }
  }

  // TomTom refreshes every two minutes: re-read the flow for the loaded tiles onto the same roads.
  async function refreshFlow() {
    if (!on) return;
    await Promise.all([...tiles.entries()].map(async ([key, roads]) => {
      if (!Array.isArray(roads) || !roads.length) return;
      const [x, y] = key.split("/").map(Number);
      try { matchFlow(roads, (await decode(x, y)).flow); matchSensors(roads, sensors); } catch { /* keep the last speeds */ }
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
  function setSpeed(car) {
    car.speed = roadSpeed(car.line) * car.jitter;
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

  function spawn() {
    const attempts = Math.min(spawnPoints.length, 16);
    for (let i = 0; i < attempts; i++) {
      const { line, atStart } = spawnPoints[spawnIndex++ % spawnPoints.length];
      const lastDeparture = atStart ? "lastStartDeparture" : "lastEndDeparture";
      if (simulatedSeconds - (line[lastDeparture] ?? -Infinity) < SPAWN_HEADWAY) continue;
      line[lastDeparture] = simulatedSeconds;
      const kind = vehicleKind(line.cls);
      const color = Cesium.Color.fromCssColorString(vehicleColour(kind));
      const car = {
        line, forward: atStart, at: atStart ? 0 : line.length,
        seg: atStart ? 0 : line.cum.length - 2,
        jitter: 0.85 + Math.random() * 0.3, kind, colour: [color.red, color.green, color.blue],
        pos: new Cesium.Cartesian3(),
      };
      setSpeed(car);
      positionAt(car, car.pos);
      cars.push(car);
      return true;
    }
    return false;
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
    measured = 0;
    spawnPoints = [];
    let total = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.level !== null) live++;
      if (line.sensor) measured++;
      if (line.closed) continue;
      const weight = 1 / (1 + (distanceKm(clon, clat, line.midLon, line.midLat) / near) ** 2);
      total += weight * line.length * PER_KM[line.cls] * (0.15 + load) * (line.level === null ? 1 : 1 + 1.5 * (1 - line.level));
      if (line.oneway !== -1 && isTrafficDeadEnd(nodes, line, true)) spawnPoints.push({ line, atStart: true });
      if (line.oneway !== 1 && isTrafficDeadEnd(nodes, line, false)) spawnPoints.push({ line, atStart: false });
    }
    targetCount = Math.min(max, Math.round(total * 4));
    activeRoads = new Set(lines);
    // Keep visible cars on unloaded roads until they leave the view or rejoin the loaded network.
    const view = camera.frustum.computeCullingVolume(camera.positionWC, camera.directionWC, camera.upWC);
    const bounds = new Cesium.BoundingSphere(undefined, 20);
    cars = cars.filter((car) => {
      if (activeRoads.has(car.line)) { setSpeed(car); return true; }
      bounds.center = car.pos;
      return view.computeVisibility(bounds) !== Cesium.Intersect.OUTSIDE;
    });
    draw();
    if (!spawnPoints.length && !cars.length) {
      if (lines.length) status = "No mapped local-road dead ends in this view.";
      notify();
      return;
    }
    const time = `${String(Math.floor(hour)).padStart(2, "0")}:${String(Math.floor((hour % 1) * 60)).padStart(2, "0")}`;
    const ndwNote = measured ? ` Measured NDW speeds on ${measured.toLocaleString()} Dutch roads (last minute).` : "";
    status = (measured && !flowUrl)
      ? `Up to ${targetCount.toLocaleString()} vehicles on ${lines.length.toLocaleString()} roads.${ndwNote} The rest are simulated for ${time} local time.`
      : flowUrl
      ? live ? `Up to ${targetCount.toLocaleString()} vehicles on ${lines.length.toLocaleString()} roads. Live TomTom speeds on ${live.toLocaleString()} of them, refreshed every 2 minutes; the rest are simulated for ${time} local time.`
        : `Up to ${targetCount.toLocaleString()} vehicles. Waiting for TomTom live flow… speeds are simulated for ${time} local time until it loads.`
      : `Up to ${targetCount.toLocaleString()} vehicles on ${lines.length.toLocaleString()} roads. Speeds are simulated from road type and the local time (${time}, ${Math.round(load * 100)}% of peak). Add TOMTOM_API_KEY for live speeds.`;
    if (measured && flowUrl) status += ndwNote;
    notify();
    last = performance.now();
    scene.requestRender();
  }

  function step() {
    if (!on || (!cars.length && (!spawnPoints.length || !targetCount))) return;
    const now = performance.now();
    if (now - last < 30) return; // ~30 moves a second: smooth, and half the work at 60 fps
    const elapsed = Math.min(100, now - last) * speedUp;
    const hours = elapsed / 3.6e6;
    simulatedSeconds += elapsed / 1000;
    last = now;
    let kept = 0;
    for (const car of cars) {
      car.at += (car.forward ? 1 : -1) * car.speed * hours;
      if (car.at > car.line.length || car.at < 0) {
        if (activeRoads.has(car.line) && isTrafficDeadEnd(nodes, car.line, !car.forward)) continue;
        if (!turn(car)) {
          car.at = car.forward ? car.line.length : 0;
          // A blocked junction or a tile edge can turn a car back, but cannot end its trip.
          if (!car.line.oneway) car.forward = !car.forward;
        }
      }
      positionAt(car, car.pos);
      cars[kept++] = car;
    }
    cars.length = kept;
    for (let i = 0; i < 4 && cars.length < targetCount && spawnPoints.length; i++) {
      if (!spawn()) break;
    }
    draw();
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
      sensorTimer = setInterval(refreshSensors, 90000);
      refreshTiles();
    } else {
      generation++;
      earth.governor.release("traffic");
      camera.moveEnd.removeEventListener(onSettle);
      clearInterval(flowTimer);
      clearInterval(sensorTimer);
      sensors = [];
      clearTimeout(rebuildTimer); rebuildTimer = 0;
      cars = []; lines = []; spawnPoints = []; targetCount = 0; activeRoads.clear();
      draw();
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
  const panel = el("div", { className: "motion-box" },
    el("h3", { className: "drawer-sub", textContent: "Simulation" }),
    el("label", { className: "switch" }, input, el("span", { textContent: "Traffic simulation" }),
      el("small", { textContent: flowUrl ? "Vehicles on every road; TomTom live speeds" : "Vehicles on every road, by road type and local time" })),
    controls, statusLine);
  const paintPanel = () => {
    input.checked = on;
    controls.hidden = statusLine.hidden = !on;
    statusLine.textContent = status;
  };
  listeners.add(paintPanel);
  paintPanel();

  const api = {
    panel,
    get on() { return on; },
    // Vehicles drawn now, by kind: every one is a 3D model.
    get drawn() { return vehicles.counts(); },
    set,
    get status() { return status; },
    get max() { return max; },
    get speedUp() { return speedUp; },
    get live() { return Boolean(flowUrl); },
    // Roads driving at a speed an NDW sensor measured in the last minute (Netherlands only).
    get measured() { return measured; },
    setMax(value) { max = Math.max(100, Math.min(6000, value)); if (on && lines.length) rebuild(); },
    setSpeed(value) { speedUp = Math.max(1, Math.min(120, value)); notify(); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  return api;
}
