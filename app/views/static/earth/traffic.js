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
// one-way carriageways, by travel direction). How cars drive is in traffic-sim.js, and how map lines
// become a road network is in road-graph.js.
//
// Every vehicle is a tiny 3D model (car, van, box lorry, articulated lorry or bus, in a random colour,
// from boxmodels.js), all drawn life-size by vehicles3d.js in one instanced draw per kind.

import { Cesium } from "./scene.js";
import { terrariumUrl } from "./terrain.js";
import { serveStreetTiles, streetTileSource } from "./street-tiles.js";
import { getJSON } from "./net.js";
import { joinTiles, leaveTile, linkTile } from "./road-graph.js";
import { drivesOnLeft, FREE_FLOW, isDeadEnd, isEdge, PER_KM, TrafficSim } from "./traffic-sim.js";
import { vehicleColour, vehicleKind } from "./boxmodels.js";
import { VehicleInstances } from "./vehicles3d.js";

const ZOOM = 14;
const DEM_ZOOM = 13;
const MAX_HEIGHT = 30000; // camera height (m) above which roads are too small to simulate
const MAX_RING = 3; // road tiles each way from the centre (7 × 7 at most, ~17 km across)
const RAD = Math.PI / 180;
const SETTLE_PER_STEP = 120; // vehicles set on the drawn ground per step, in turn
const SPAWN_HEADWAY = 3; // simulated seconds between departures from one road end
const LENGTH = { car: 4.6, van: 5.7, pickup: 5.7, truck: 8.4, semi: 17, bus: 12 }; // m, to keep cars apart
const LIFT = 7; // the road line rides this far above the ground it was built on (traffic-worker LIFT)

const SETTLE_RANGE = 40; // m a vehicle may sit from its tile's offset: sunken freeways and embankments the elevation tile smooths
// The offset between an elevation tile and the drawn ground can only be the geoid (-106 to +85 m) plus the
// lift and the tile's own error. Ground read from terrain still coarse at that spot (a low-detail tile is a
// chord through the Earth, kilometres low) falls outside, and is not learned.
const DROP_RANGE = [-120, 160];

/** A road tile's offset from its elevation tile to the drawn ground: the median of its last 31 drops. Ground
 *  that is still coarse while terrain loads gives outliers; the median keeps them from moving every car. */
export function learnDrop(tile, drop) {
  const drops = (tile.drops ??= []);
  drops.push(drop);
  if (drops.length > 31) drops.shift();
  const sorted = [...drops].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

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
    serveStreetTiles(worker);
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
  const tiles = new Map(); // "x/y" → {key, x, y, roads, seams} (or a promise while loading)
  const sim = new TrafficSim();
  let on = false;
  let max = 3000;
  let speedUp = 5;
  let lines = [];
  let entries = []; // road ends where cars come in: {line, atStart}
  let entryIndex = 0;
  let shares = new Float64Array(); // running total of the traffic each road carries
  let freshRoads = true; // no car has been put on these roads yet
  let simulatedSeconds = 0;
  let targetCount = 0;
  let load = 0.5;
  let status = "Off.";
  let live = 0;
  let last = 0;
  let flowTimer = 0;
  const listeners = new Set();
  const notify = () => listeners.forEach((fn) => fn());

  // --- Drawing ------------------------------------------------------------------------------------
  const fwd = new Cesium.Cartesian3(), up = new Cesium.Cartesian3(), at = new Cesium.Cartesian3();

  // The road line rides LIFT above the elevation tile it was built on, but the drawn ground can differ from
  // that tile: it is finer, and some terrain (Cesium World Terrain, Re:Earth) measures heights from the
  // ellipsoid rather than sea level, tens of metres apart (about 27 m in Dallas, 60 to 100 m in India).
  // Each road tile learns its own offset from the drops its vehicles measure (the median of recent ones),
  // and each vehicle is set on the globe's surface where it is, within a few metres of that offset, a few
  // vehicles per step in turn. A vehicle keeps the drop it was given until its turn comes round again.
  const spot = new Cesium.Cartographic();
  let settleNext = 0;
  function settle(car) {
    if (car.line.hidden) return;
    const tile = car.line.tile;
    Cesium.Ellipsoid.WGS84.cartesianToCartographic(car.pos, spot);
    const ground = scene.globe.getHeight(spot);
    if (ground === undefined) { car.sink = tile?.drop ?? LIFT - 1; return; }
    const drop = spot.height - ground - 0.2;
    if (drop < DROP_RANGE[0] || drop > DROP_RANGE[1]) { car.sink = tile?.drop ?? LIFT - 1; return; }
    if (tile) tile.drop = learnDrop(tile, drop);
    const centre = tile?.drop ?? LIFT - 1;
    car.sink = Math.max(centre - SETTLE_RANGE, Math.min(centre + SETTLE_RANGE, drop));
  }

  /** Write every vehicle into the instanced renderer: on its road, facing along it, on the ground. */
  function draw() {
    const { cars } = sim;
    if (!cars.length) { vehicles.begin(Cesium.Cartesian3.ZERO, 1); vehicles.commit(); return; }
    for (let n = 0; n < SETTLE_PER_STEP && n < cars.length; n++) settle(cars[settleNext++ % cars.length]);
    void vehicles.loadDetails();
    vehicles.begin(cars[0].pos, 60000, camera.positionWC);
    for (const car of cars) {
      if (car.line.hidden) continue; // in a tunnel
      const { heading } = car;
      Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(car.pos, up);
      // Level with the ground: drop the climb, keep the heading.
      const climb = heading.x * up.x + heading.y * up.y + heading.z * up.z;
      fwd.x = heading.x - up.x * climb; fwd.y = heading.y - up.y * climb; fwd.z = heading.z - up.z * climb;
      const length = Math.hypot(fwd.x, fwd.y, fwd.z);
      if (length < 1e-9) { fwd.x = up.y; fwd.y = -up.x; fwd.z = 0; } else { fwd.x /= length; fwd.y /= length; fwd.z /= length; }
      const sink = car.sink ?? LIFT - 1;
      // Offset the model from the road centre to its lane.
      const side = car.side;
      at.x = car.pos.x - up.x * sink + (fwd.y * up.z - fwd.z * up.y) * side;
      at.y = car.pos.y - up.y * sink + (fwd.z * up.x - fwd.x * up.z) * side;
      at.z = car.pos.z - up.z * sink + (fwd.x * up.y - fwd.y * up.x) * side;
      vehicles.add(car.kind, at, fwd, up, car.colour[0], car.colour[1], car.colour[2], car.size);
    }
    vehicles.commit();
    scene.requestRender();
  }

  // --- Roads ------------------------------------------------------------------------------------
  async function tileUrl() {
    if (roadsUrl) return roadsUrl;
    ({ template: roadsUrl } = await streetTileSource(config.street_tiles_url));
    return roadsUrl;
  }

  async function loadTile(x, y) {
    const { roads, nodes, flow } = await decode(x, y);
    const tile = { key: `${x}/${y}`, x, y, ...linkTile(roads, nodes) };
    for (const road of roads) {
      road.length = road.cum[road.cum.length - 1];
      road.tile = tile;
      road.level = null;
      road.closed = false;
    }
    matchFlow(roads, flow);
    matchSensors(roads, sensors);
    return tile;
  }

  const SIDES = [["w", -1, 0], ["e", 1, 0], ["n", 0, -1], ["s", 0, 1]];
  /** Connect a tile that has just loaded to the loaded tiles around it. */
  function join(tile) {
    const world = 2 ** ZOOM;
    for (const [side, dx, dy] of SIDES) {
      const beside = tiles.get(`${(tile.x + dx + world) % world}/${tile.y + dy}`);
      if (beside?.roads) joinTiles(tile, beside, side);
    }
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
    for (const { roads } of tiles.values()) if (roads) for (const line of roads) {
      west = Math.min(west, line.midLon); east = Math.max(east, line.midLon);
      south = Math.min(south, line.midLat); north = Math.max(north, line.midLat);
    }
    if (!Number.isFinite(west)) return null;
    const pad = 0.01;
    return [west - pad, south - pad, east + pad, north + pad].map((v) => v.toFixed(4));
  }
  function rematch() {
    for (const { roads } of tiles.values()) if (roads) matchSensors(roads, sensors);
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

  function clear() {
    sim.retain(() => false);
    lines = []; entries = []; targetCount = 0; freshRoads = true;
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
      clear();
      draw(); notify();
      return;
    }
    await tileUrl();
    if (gen !== generation) return;
    keys = new Set(want.map((t) => `${t.x}/${t.y}`));
    // Keep a few dozen tiles beyond the view so turning back costs nothing.
    if (tiles.size > keys.size + 40) for (const key of [...tiles.keys()]) {
      if (keys.has(key) || tiles.size <= keys.size + 24) continue;
      const tile = tiles.get(key);
      tiles.delete(key);
      if (!tile.roads) continue;
      leaveTile(tile);
      sim.retain((car) => car.line.tile !== tile);
    }
    const missing = want.filter((t) => !tiles.has(`${t.x}/${t.y}`));
    if (!missing.length) { rebuild(); return; }
    status = `Loading roads… (${keys.size - missing.length}/${keys.size} tiles)`;
    notify();
    if (missing.length < keys.size) rebuild(); // the loaded part starts at once
    await Promise.all(missing.map(async (t) => {
      const key = `${t.x}/${t.y}`;
      const job = loadTile(t.x, t.y).catch(() => null);
      tiles.set(key, job);
      const tile = await job;
      if (tiles.get(key) !== job) return; // let go while it loaded
      if (!tile) { tiles.delete(key); return; } // asked for again when the camera next stops
      tiles.set(key, tile);
      join(tile);
      // A tile a later view also wants still counts: rebuild for whatever view is current.
      if (on && keys.has(key)) scheduleRebuild();
    }));
    if (gen === generation && on) { clearTimeout(rebuildTimer); rebuildTimer = 0; rebuild(); refreshSensors(); }
  }

  // TomTom refreshes every two minutes: re-read the flow for the loaded tiles onto the same roads.
  async function refreshFlow() {
    if (!on) return;
    await Promise.all([...tiles.values()].map(async ({ x, y, roads }) => {
      if (!roads?.length) return;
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
  // --- Where cars come from ---------------------------------------------------------------------------
  // They set off from dead-end streets and drive in where the loaded roads end. Roads out of sight are topped
  // up directly, which is what keeps the expressways busy. Only when a place has just come into view with
  // nothing on its roads are cars put where they can be seen, and then all together.
  const bounds = new Cesium.BoundingSphere(undefined, 20);
  let view = null;
  const seen = (x, y, z) => {
    bounds.center.x = x; bounds.center.y = y; bounds.center.z = z;
    return view.computeVisibility(bounds) !== Cesium.Intersect.OUTSIDE;
  };
  const look = () => { view = camera.frustum.computeCullingVolume(camera.positionWC, camera.directionWC, camera.upWC); };

  function newCar(line, forward, at, grown) {
    const kind = vehicleKind(line.cls);
    const color = Cesium.Color.fromCssColorString(vehicleColour(kind));
    const car = sim.add(line, forward, at, { kind, colour: [color.red, color.green, color.blue], length: LENGTH[kind] ?? 5 }, { grown });
    if (car) settle(car);
    return car;
  }

  /** One more car at the end of a road, or null when every end tried has just sent one. */
  function enter() {
    for (let i = Math.min(entries.length, 16); i > 0; i--) {
      const { line, atStart } = entries[entryIndex++ % entries.length];
      const lastDeparture = atStart ? "lastStartDeparture" : "lastEndDeparture";
      if (simulatedSeconds - (line[lastDeparture] ?? -Infinity) < SPAWN_HEADWAY) continue;
      const inset = 0.011;
      const car = newCar(line, atStart, atStart ? inset : line.length - inset, 0);
      if (!car) continue;
      line[lastDeparture] = simulatedSeconds;
      return car;
    }
    return null;
  }

  /** One more car somewhere along the roads, the busy ones more often; only out of sight unless `anywhere`. */
  function place(anywhere) {
    const total = shares.at(-1);
    if (!total) return null;
    const want = Math.random() * total;
    let low = 0, high = shares.length - 1;
    while (low < high) { const middle = (low + high) >> 1; if (shares[middle] < want) low = middle + 1; else high = middle; }
    const line = lines[low], along = Math.random() * line.length;
    if (!anywhere) {
      const p = 3 * Math.floor(Math.random() * line.cum.length);
      // Seen from here, the whole road should be out of the picture: its ends and one corner stand for it.
      for (const q of [0, p, line.pos.length - 3]) if (seen(line.pos[q], line.pos[q + 1], line.pos[q + 2])) return null;
    }
    return newCar(line, line.oneway ? line.oneway !== -1 : Math.random() < 0.5, along, anywhere ? 0.01 : 1);
  }

  function rebuild({ keepCars = false } = {}) {
    lines = [];
    for (const key of keys) { const tile = tiles.get(key); if (tile?.roads) for (const line of tile.roads) lines.push(line); }
    // Most vehicles go where you are looking: weight falls off past about one camera height.
    const { lon: clon, lat: clat } = earth.center();
    const near = Math.max(0.8, earth.cameraHeight() / 1000);
    const hour = localHour();
    load = sim.load = demand(hour);
    sim.left = drivesOnLeft(clon, clat);
    live = 0;
    measured = 0;
    entries = [];
    shares = new Float64Array(lines.length);
    let total = 0;
    const weightOf = (line) => 1 / (1 + (distanceKm(clon, clat, line.midLon, line.midLat) / near) ** 2);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.level !== null) live++;
      if (line.sensor) measured++;
      if (!line.closed && !line.hidden) {
        total += weightOf(line) * line.length * PER_KM[line.cls] * (0.15 + load) * (line.level === null ? 1 : 1 + 1.5 * (1 - line.level));
        for (const atStart of [true, false]) {
          if (line.oneway === (atStart ? -1 : 1)) continue;
          if (isDeadEnd(line, atStart) || (isEdge(line, atStart) && PER_KM[line.cls] > 2)) entries.push({ line, atStart });
        }
      }
      shares[i] = total;
    }
    targetCount = Math.min(max, Math.round(total * 4));
    // Cars left behind by a move of the camera make room for cars here, once they are out of sight.
    look();
    if (!keepCars) sim.retain((car) => (keys.has(car.line.tile.key) && weightOf(car.line) > 0.08) || seen(car.pos.x, car.pos.y, car.pos.z));
    if (freshRoads || sim.cars.length < targetCount * 0.3) {
      for (let tries = targetCount * 2; tries > 0 && sim.cars.length < targetCount; tries--) place(true);
      freshRoads = !sim.cars.length;
    }
    draw();
    if (!entries.length && !sim.cars.length) {
      if (lines.length) status = "No roads for cars in this view.";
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

  let sinceLook = 0;
  function step() {
    if (!on || (!sim.cars.length && !targetCount)) return;
    const now = performance.now();
    if (now - last < 30) return; // ~30 moves a second: smooth, and half the work at 60 fps
    const real = Math.min(100, now - last) / 1000;
    simulatedSeconds += real * speedUp;
    last = now;
    sim.step(real * speedUp, real);
    if (sim.cars.length < targetCount) {
      if (++sinceLook > 10) { sinceLook = 0; look(); }
      // Mostly out of sight along the roads; a few from street ends, which may be in view.
      for (let i = 0; i < 12 && sim.cars.length < targetCount; i++) place(false);
      if (sim.cars.length < targetCount) enter();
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
      clear();
      draw();
      status = "Off.";
      scene.requestRender();
    }
    notify();
  }

  // --- Drawer panel ------------------------------------------------------------------------------
  const el = (tag, { "data-control": id, ...props } = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    if (id) node.dataset.control = id;
    for (const child of children) if (child != null) node.append(child);
    return node;
  };
  const input = el("input", { "data-control": "traffic.on", type: "checkbox" });
  input.addEventListener("change", () => set(input.checked));
  const density = el("input", { "data-control": "traffic.density", type: "range", min: "200", max: "6000", step: "100", value: String(max) });
  density.setAttribute("aria-label", "Most vehicles to draw");
  density.addEventListener("change", () => api.setMax(Number(density.value)));
  const pace = el("select", { "data-control": "traffic.speed" });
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
    get cars() { return sim.cars; },
    set,
    get status() { return status; },
    get max() { return max; },
    get speedUp() { return speedUp; },
    get live() { return Boolean(flowUrl); },
    // Roads driving at a speed an NDW sensor measured in the last minute (Netherlands only).
    get measured() { return measured; },
    setMax(value) { max = Math.max(100, Math.min(6000, value)); if (on && lines.length) rebuild({ keepCars: true }); },
    setSpeed(value) { speedUp = Math.max(1, Math.min(120, value)); notify(); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  return api;
}
