import { tileOf, replacesFootprint } from "./building-mesh.js";
import { Cesium } from "./scene.js";
import { getJSON } from "./net.js";

export { replacesFootprint };

const MAX_LOADS = 3;
const AXES = () => Cesium.Matrix4.fromRotationTranslation(Cesium.Matrix3.fromRotationX(Math.PI / 2));

function metres(lon, lat, [x, y]) {
  const dx = (((x - lon + 540) % 360) - 180) * 111320 * Math.cos(lat * Math.PI / 180);
  return Math.hypot(dx, (y - lat) * 110540);
}


const CITY_ANGLE = 0.005; // ~6 pixels on a typical laptop
const CITY_RANGE = 14000;
const FLIGHT_RANGE = 60000;
const FLIGHT_ANGLE = 0.006; // radians: about 7 pixels on a laptop screen

/**
 * The landmarks worth drawing from an aircraft, the largest in the picture first. `eye` is { lon, lat, height }
 * above the ground and `forward` the [east, north] part of the view direction. `kept` (a landmark is already
 * drawn) lowers the bar, so one at the limit does not come and go.
 */
export function landmarksFromAir(catalog, eye, forward, kept = () => false) {
  const found = [];
  for (const site of catalog) {
    const [lon, lat] = site.anchor;
    const across = metres(eye.lon, eye.lat, site.anchor);
    if (across > FLIGHT_RANGE) continue;
    const distance = Math.max(1, Math.hypot(across, eye.height - (site.height || 0) / 2));
    const [west, south, east, north] = site.bounds;
    const size = Math.max(site.height || 0, metres(west, lat, [east, lat]), metres(lon, south, [lon, north]));
    const angle = size / distance * (kept(site.id) ? 1.4 : 1);
    if (angle < FLIGHT_ANGLE) continue;
    const ahead = (((lon - eye.lon + 540) % 360) - 180) * Math.cos(lat * Math.PI / 180) * forward[0] + (lat - eye.lat) * forward[1];
    if (ahead < 0 && across > 3000) continue; // behind the aircraft
    found.push({ site, distance, angle });
  }
  return found.sort((a, b) => b.angle - a.angle);
}

export function landmarksInCity(catalog, aim, eye, kept = () => false) {
  const found = [];
  for (const site of catalog) {
    const across = metres(eye.lon, eye.lat, site.anchor);
    const fromAim = metres(aim.lon, aim.lat, site.anchor);
    const retained = kept(site.id);
    const reach = Math.min(CITY_RANGE, Math.max(1000, aim.height * 2.4));
    if (fromAim > reach * (retained ? 1.35 : 1) && across > 1800) continue;
    const [west, south, east, north] = site.bounds;
    const [lon, lat] = site.anchor;
    const size = Math.max(site.height || 0, metres(west, lat, [east, lat]), metres(lon, south, [lon, north]));
    const distance = Math.max(1, Math.hypot(across, aim.height - (site.height || 0) / 2));
    const angle = size / distance * (retained ? 1.3 : 1);
    if (angle >= CITY_ANGLE) found.push({ site, angle, distance });
  }
  return found.sort((a, b) => b.angle - a.angle);
}

export function createDesignedLandmarks(earth, api, lighting, {
  footprintsChanged,
  canShow,
  canRefine = () => !earth.lightDetail,
  // The ground the generated buildings stand on at a place, or undefined: models stand on the same.
  groundAt = () => undefined,
}) {
  const { scene, viewer } = earth;
  const axes = AXES();
  const lowBudget = earth.budget?.tier === "low";
  const countLimit = lowBudget ? 24 : 56;
  const byteLimit = (lowBudget ? 6 : 14) * 1024 ** 2;
  const records = new Map();
  const failures = new Map();
  const catalogs = new Map();
  const knownSites = new Set();
  const footprintsByTile = new Map();
  let catalogKey = "";
  let catalog = [];
  let lookup = null;
  let active = false;
  let busy = 0;
  let queue = [];
  let currentView = null;
  let retryTimer = 0;
  let groundTimer = 0;

  // The ground drawn there, with the buildings; else the finest terrain loaded there.
  const heightAt = (lon, lat) => groundAt(lon, lat) ?? scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
  function groundFor(site, fallback) {
    const [lon, lat] = site.anchor;
    const height = heightAt(lon, lat);
    if (site.id !== "agra-taj-mahal") return Number.isFinite(height) ? height : fallback;
    // The rigid marble platform spans the riverbank. An anchor-only sample can
    // leave part of the platform buried as the terrain mesh refines.
    const ground = Number.isFinite(height) ? [height] : [];
    for (const dx of [-0.00048, 0.00048]) for (const dy of [-0.00043, 0.00043]) {
      const corner = heightAt(lon + dx, lat + dy);
      if (Number.isFinite(corner)) ground.push(corner);
    }
    return ground.length ? Math.max(...ground) : fallback;
  }

  function matrixFor(site, ground) {
    const [lon, lat] = site.anchor;
    const world = Cesium.Cartesian3.fromDegrees(lon, lat, ground + site.elevation);
    return Cesium.Matrix4.multiplyTransformation(Cesium.Transforms.eastNorthUpToFixedFrame(world), axes, new Cesium.Matrix4());
  }

  function settle(rows) {
    if (!active) return;
    let changed = false;
    for (const row of rows.splice(0, 4)) {
      if (!row.current || !isCurrent(row)) continue;
      const height = groundFor(row.site, row.ground);
      if (Math.abs(height - row.ground) < 1) continue;
      row.ground = height;
      row.current.modelMatrix = matrixFor(row.site, height);
      changed = true;
    }
    if (changed) scene.requestRender();
    if (rows.length) groundTimer = setTimeout(() => settle(rows), 40);
  }
  // In the frame the buildings of this tile move: up at once, down in a few frames, like them.
  let easing = 0;
  function keepToGround(tile) {
    let later = false;
    for (const row of records.values()) {
      if (!row.current || (tile && row.tile !== tile)) continue;
      const target = groundFor(row.site, row.ground);
      if (Math.abs(target - row.ground) < 0.02) continue;
      row.ground = target > row.ground || !row.current.show ? target : Math.max(target, row.ground - Math.max(0.15, (row.ground - target) * 0.2));
      row.current.modelMatrix = matrixFor(row.site, row.ground);
      later ||= row.ground > target;
    }
    if (later && !easing) easing = requestAnimationFrame(() => { easing = 0; keepToGround(); });
    scene.requestRender();
  }
  scene.globe.tileLoadProgressEvent.addEventListener((remaining) => {
    clearTimeout(groundTimer);
    if (!remaining && active) groundTimer = setTimeout(() => settle([...records.values()]), 180);
  });

  function syncVisibility() {
    let changed = false;
    for (const row of records.values()) {
      if (!row.current) continue;
      const show = canShow(row.tile);
      if (row.current.show === show) continue;
      row.current.show = show;
      changed = true;
    }
    return changed;
  }

  function loadingIn(keys) {
    return [...records.values()].some(row => keys.has(row.tile) && row.controller && !row.current);
  }

  function drop(row) {
    records.delete(row.site.id);
    row.controller?.abort();
    if (row.incoming) scene.primitives.remove(row.incoming);
    if (row.current) scene.primitives.remove(row.current);
  }

  function isCurrent(row) {
    return active && records.get(row.site.id) === row;
  }

  function rememberFailure(key) {
    failures.set(key, Date.now() + 30000);
    if (failures.size > 96) failures.delete(failures.keys().next().value);
    scheduleRetry();
  }

  function scheduleRetry() {
    if (retryTimer || !active) return;
    const now = Date.now();
    const next = Math.min(...[...failures.values()].filter(until => until > now));
    if (Number.isFinite(next)) retryTimer = setTimeout(() => {
      retryTimer = 0;
      select();
      scheduleRetry();
    }, next - now);
  }

  async function load(row, tier) {
    const { site } = row;
    const { sha256 } = site.lods[tier];
    const path = `${api}/buildings/designed/model/${site.id}/${sha256}/${tier}.glb`;
    const signal = AbortSignal.any([row.controller.signal, AbortSignal.timeout(12000)]);
    const response = await fetch(path, { signal });
    if (!response.ok) throw new Error(`Landmark model returned HTTP ${response.status}.`);
    const gltf = new Uint8Array(await response.arrayBuffer());
    if (!isCurrent(row) || row.desired !== tier) return;
    const mode = response.headers.get("X-Landmark-Lighting");
    row.ground = groundFor(site, row.ground);
    const model = await Cesium.Model.fromGltfAsync({
      // Cesium keys embedded buffers by the base resource, even when model bytes
      // are supplied directly. Give each asset and LOD its own cache identity.
      gltf, basePath: new URL(path, location.href).href,
      modelMatrix: matrixFor(site, row.ground), customShader: lighting(mode),
      upAxis: Cesium.Axis.Z, forwardAxis: Cesium.Axis.X, shadows: Cesium.ShadowMode.DISABLED,
      enableVerticalExaggeration: false, incrementallyLoadTextures: false,
      id: { kind: "building", landmarkId: site.id, lod: tier, coordinates: site.anchor,
        properties: { title: site.name, Source: `Landmarks · ${site.authors.join(", ")} (CC0)`,
          url: `https://landmarks.barrelman.dev/#${site.id}`, Model: "Designed landmark", "Height (m)": site.height } },
    });
    if (!isCurrent(row) || row.desired !== tier) { model.destroy(); return; }
    row.incoming = model;
    model.show = false;
    await new Promise((resolve, reject) => {
      const finish = (error) => {
        removeError();
        removeReady();
        signal.removeEventListener("abort", abort);
        if (row.incoming === model) row.incoming = null;
        if (error) {
          if (!model.isDestroyed()) scene.primitives.remove(model);
          reject(error);
        } else resolve();
      };
      const abort = () => finish(signal.reason);
      const removeError = model.errorEvent.addEventListener(finish);
      const removeReady = model.readyEvent.addEventListener(() => {
        if (!isCurrent(row) || row.desired !== tier) {
          scene.primitives.remove(model);
          finish();
          return;
        }
        model.show = canShow(row.tile);
        if (row.current) scene.primitives.remove(row.current);
        row.current = model;
        row.tier = tier;
        row.desired = row.target;
        if (row.desired !== tier) queue.push(row);
        finish();
        scene.requestRender();
      });
      scene.primitives.add(model);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      else scene.requestRender();
    });
  }

  function pump() {
    if (!active) return;
    const refining = canRefine();
    while (busy < (lowBudget || !refining ? 1 : MAX_LOADS) && queue.length) {
      const next = refining ? 0 : queue.findIndex(row => row.desired === "low");
      if (next < 0) break;
      const [row] = queue.splice(next, 1);
      const tier = row.desired;
      if (!isCurrent(row) || row.controller || row.incoming || row.tier === tier) continue;
      const key = `${row.site.id}/${tier}`;
      if ((failures.get(key) ?? 0) > Date.now()) continue;
      row.controller = new AbortController();
      busy++;
      load(row, tier).catch(() => {
        if (isCurrent(row) && !row.controller.signal.aborted) rememberFailure(key);
      }).finally(() => {
        row.controller = null;
        busy--;
        if (isCurrent(row) && !row.incoming && row.desired !== tier) queue.push(row);
        pump();
      });
    }
  }

  function select() {
    if (!currentView || !active) return;
    const { lon, lat, height, flying } = currentView;
    // A view being prepared for a flight is seen from where the flight ends, not from where the camera is.
    const live = viewer.camera.positionCartographic;
    const camera = currentView.eye ?? { height: live.height };
    const eyeLon = currentView.eye?.lon ?? Cesium.Math.toDegrees(live.longitude);
    const eyeLat = currentView.eye?.lat ?? Cesium.Math.toDegrees(live.latitude);
    const heading = viewer.camera.heading;
    const candidates = flying
      ? landmarksFromAir(catalog, { lon: eyeLon, lat: eyeLat, height }, [Math.sin(heading), Math.cos(heading)], (id) => records.has(id))
      : landmarksInCity(catalog, currentView, { lon: eyeLon, lat: eyeLat }, (id) => Boolean(records.get(id)?.current));
    const selected = new Set();
    const closeEnough = (site, ground, range) =>
      Math.hypot(metres(eyeLon, eyeLat, site.anchor), camera.height - ground - site.height / 2) < range;
    // Reserve detail slots already in use so small changes in ranking do not
    // fetch a low model and then the same detail model again on the next pan.
    const retainedDetail = new Set(candidates.filter(({ site }) => {
      const row = records.get(site.id);
      return row?.target === "detail" && closeEnough(site, row.ground, 560);
    }).map(({ site }) => site.id));
    let bytes = 0, details = retainedDetail.size;
    queue = [];
    for (const { site } of candidates) {
      if (selected.size >= countLimit) break;
      const low = site.lods.low;
      const detail = site.lods.detail;
      const cached = records.get(site.id);
      const ground = cached?.ground ?? camera.height - height;
      const retained = retainedDetail.has(site.id);
      const detailFits = detail && (retained || (details < (lowBudget ? 2 : 5) && closeEnough(site, ground, 390))) &&
        bytes + detail.bytes + (cached?.tier === "low" ? low.bytes : 0) <= byteLimit;
      const tier = detailFits && (failures.get(`${site.id}/detail`) ?? 0) <= Date.now() ? "detail" : "low";
      if (bytes + site.lods[tier].bytes > byteLimit) continue;
      bytes += site.lods[tier].bytes;
      if (tier === "detail" && !retained) details++;
      const row = cached ?? { site, ground, tile: tileOf(...site.anchor).join("/") };
      selected.add(site.id);
      records.set(site.id, row);
      // Load the low mesh first and keep it until the detail mesh can draw.
      row.desired = row.current ? tier : "low";
      row.target = tier;
      if (row.tier !== row.desired) queue.push(row);
    }
    for (const [id, row] of records) if (!selected.has(id)) drop(row);
    pump();
  }

  // A regional catalog covers a whole skyline and remains valid while panning nearby.
  const plan = view => follow(regionKey(view.lon, view.lat), view);

  // From an aircraft: everything large enough to make out, over a much wider area.
  function regionKey(lon, lat) {
    const n = 2 ** 8, rad = lat * Math.PI / 180;
    const x = Math.floor((lon + 180) / 360 * n) % n;
    const y = Math.max(0, Math.min(n - 1, Math.floor((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2 * n)));
    return `8/${x}/${y}`;
  }

  function flyover(lon, lat, height) {
    follow(regionKey(lon, lat), { lon, lat, height, flying: true });
  }

  function follow(key, view) {
    active = true;
    currentView = view;
    if (catalogKey === key) {
      lookup?.controller.abort();
      lookup = null;
      select();
      scheduleRetry();
      return;
    }
    const cached = catalogs.get(key);
    if (cached) {
      lookup?.controller.abort();
      lookup = null;
      catalogs.delete(key);
      catalogs.set(key, cached);
      catalogKey = key;
      catalog = cached;
      select();
      scheduleRetry();
      return;
    }
    select();
    if (lookup?.key === key) return;
    lookup?.controller.abort();
    const controller = new AbortController();
    const job = { key, controller };
    lookup = job;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(7000)]);
    getJSON(`${api}/buildings/designed/${key}`, { signal }).then((value) => {
      if (!active || lookup !== job || !Array.isArray(value)) return;
      catalogKey = key;
      catalog = value;
      catalogs.set(key, value);
      if (catalogs.size > 4) catalogs.delete(catalogs.keys().next().value);
      const affectedTiles = new Set();
      for (const site of value) {
        if (knownSites.has(site.id)) continue;
        knownSites.add(site.id);
        const { id, osm, bounds, name, type, anchor, height, footprint } = site;
        const [west, south, east, north] = bounds;
        const [x0, y0] = tileOf(west, north);
        const [x1, y1] = tileOf(east, south);
        const reserved = { id, osm, bounds, name, type, anchor, height, footprint };
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
          const tile = `${x}/${y}`;
          if (!footprintsByTile.has(tile)) footprintsByTile.set(tile, []);
          footprintsByTile.get(tile).push(reserved);
          affectedTiles.add(tile);
        }
      }
      footprintsChanged(affectedTiles);
      select();
    }).catch(() => { /* The normal building tiles remain available. */ }).finally(() => {
      if (lookup === job) lookup = null;
    });
  }

  function clear() {
    active = false;
    currentView = null;
    lookup?.controller.abort();
    lookup = null;
    clearTimeout(groundTimer);
    clearTimeout(retryTimer);
    retryTimer = 0;
    queue = [];
    for (const row of records.values()) drop(row);
  }

  // Keep the footprint reserved while its model loads or is too small to draw.
  const sitesIn = key => footprintsByTile.get(key) ?? [];

  return { plan, flyover, clear, sitesIn, syncVisibility, loadingIn, keepToGround };
}
