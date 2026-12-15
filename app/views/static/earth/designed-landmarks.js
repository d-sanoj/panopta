import { Cesium } from "./scene.js";
import { getJSON } from "./net.js";

const MAX_LOADS = 3;
const AXES = () => Cesium.Matrix4.fromRotationTranslation(Cesium.Matrix3.fromRotationX(Math.PI / 2));

function intersects([west, south, east, north], area) {
  return area.west <= east && area.east >= west && area.south <= north && area.north >= south;
}

export function replacesFootprint(site, part) {
  if (!site.osm.length || !intersects(site.bounds, part)) return false;
  if (site.osm.includes(part.osmId) || site.osm.includes(part.id) || site.osm.includes(part.parentId)) return true;
  const [west, south, east, north] = site.bounds;
  const area = (part.east - part.west) * (part.north - part.south);
  if (area <= 0) return false;
  const overlap = (Math.min(east, part.east) - Math.max(west, part.west)) *
    (Math.min(north, part.north) - Math.max(south, part.south));
  if (overlap < area * 0.82) return false;
  if (part.name && part.name.toLowerCase() === site.name.toLowerCase()) return true;

  // Overture IDs do not always link back to OSM. A geometry match must also
  // contain the placement or belong to a building part well inside its bounds.
  if (!["building", "stadium", "tower"].includes(site.type)) return false;
  const [lon, lat] = site.anchor;
  if (part.mappedPart) return overlap >= area * 0.96 && (part.base > 0 || part.height <= site.height * 1.15);
  return lon >= part.west && lon <= part.east && lat >= part.south && lat <= part.north &&
    area >= (east - west) * (north - south) * 0.13;
}

function metres(lon, lat, [x, y]) {
  const dx = (((x - lon + 540) % 360) - 180) * 111320 * Math.cos(lat * Math.PI / 180);
  return Math.hypot(dx, (y - lat) * 110540);
}

export function createDesignedLandmarks(earth, api, lighting, replaced) {
  const { scene, viewer } = earth;
  const axes = AXES();
  const lowBudget = earth.budget?.tier === "low";
  const countLimit = lowBudget ? 24 : 56;
  const byteLimit = (lowBudget ? 6 : 14) * 1024 ** 2;
  const records = new Map();
  const failures = new Map();
  let catalogKey = "";
  let catalog = [];
  let lookup = null;
  let active = false;
  let busy = 0;
  let queue = [];
  let currentView = null;

  function groundFor(site, fallback) {
    const [lon, lat] = site.anchor;
    const height = scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
    if (site.id !== "agra-taj-mahal") return Number.isFinite(height) ? height : fallback;
    // The rigid marble platform spans the riverbank. An anchor-only sample can
    // leave part of the platform buried as the terrain mesh refines.
    const ground = Number.isFinite(height) ? [height] : [];
    for (const dx of [-0.00048, 0.00048]) for (const dy of [-0.00043, 0.00043]) {
      const corner = scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon + dx, lat + dy));
      if (Number.isFinite(corner)) ground.push(corner);
    }
    return ground.length ? Math.max(...ground) : fallback;
  }

  function matrixFor(site, ground) {
    const [lon, lat] = site.anchor;
    const world = Cesium.Cartesian3.fromDegrees(lon, lat, ground + site.elevation);
    return Cesium.Matrix4.multiplyTransformation(Cesium.Transforms.eastNorthUpToFixedFrame(world), axes, new Cesium.Matrix4());
  }

  function settle() {
    let changed = false;
    for (const row of records.values()) {
      if (!row.current) continue;
      const height = groundFor(row.site, row.ground);
      if (Math.abs(height - row.ground) < 1) continue;
      row.ground = height;
      row.current.modelMatrix = matrixFor(row.site, height);
      changed = true;
    }
    if (changed) scene.requestRender();
  }
  scene.globe.tileLoadProgressEvent.addEventListener((remaining) => { if (!remaining && active) settle(); });

  function drop(row) {
    records.delete(row.site.id);
    row.controller?.abort();
    if (row.incoming) scene.primitives.remove(row.incoming);
    if (row.current) {
      scene.primitives.remove(row.current);
      replaced(row.site.bounds);
    }
  }

  function isCurrent(row) {
    return active && records.get(row.site.id) === row;
  }

  function rememberFailure(key) {
    failures.set(key, Date.now() + 30000);
    if (failures.size > 96) failures.delete(failures.keys().next().value);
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
    const mode = response.headers.get("X-Landmark-Lighting") ?? "uplight";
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
    const removeError = model.errorEvent.addEventListener(() => {
      if (row.incoming !== model) return;
      row.incoming = null;
      rememberFailure(`${site.id}/${tier}`);
      scene.primitives.remove(model);
      pump();
    });
    model.readyEvent.addEventListener(() => {
      if (row.incoming !== model) return;
      removeError();
      if (row.current) scene.primitives.remove(row.current);
      else replaced(site.bounds);
      row.current = model;
      row.incoming = null;
      row.tier = tier;
      row.desired = row.target;
      if (row.desired !== tier) queue.push(row);
      settle();
      pump();
    });
    scene.primitives.add(model);
    scene.requestRender();
  }

  function pump() {
    if (!active) return;
    while (busy < MAX_LOADS && queue.length) {
      const row = queue.shift();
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
    const { lon, lat, height } = currentView;
    const camera = viewer.camera.positionCartographic;
    const eyeLon = Cesium.Math.toDegrees(camera.longitude), eyeLat = Cesium.Math.toDegrees(camera.latitude);
    const distanceLimit = Math.min(2900, Math.max(560, height * 1.65));
    const candidates = catalog.map((site) => ({ site, distance: metres(lon, lat, site.anchor) }))
      .filter(({ site, distance }) => distance <= distanceLimit + Math.min(400, site.height || 0))
      .sort((a, b) => a.distance - b.distance);
    const selected = new Set();
    let bytes = 0, details = 0;
    queue = [];
    for (const { site } of candidates) {
      if (selected.size >= countLimit) break;
      const low = site.lods.low;
      const detail = site.lods.detail;
      const ground = groundFor(site, camera.height - height);
      const distance = Math.hypot(metres(eyeLon, eyeLat, site.anchor), camera.height - ground - site.height / 2);
      const cached = records.get(site.id);
      const canRefine = detail && details < (lowBudget ? 2 : 5) && distance < (cached?.tier === "detail" ? 560 : 390) &&
        bytes + detail.bytes + (cached?.tier === "low" ? low.bytes : 0) <= byteLimit;
      const tier = canRefine && (failures.get(`${site.id}/detail`) ?? 0) <= Date.now() ? "detail" : "low";
      if (bytes + site.lods[tier].bytes > byteLimit) continue;
      bytes += site.lods[tier].bytes;
      if (tier === "detail") details++;
      const row = cached ?? { site, ground };
      selected.add(site.id);
      records.set(site.id, row);
      // Load the low mesh first and keep it until the detail mesh can draw.
      row.desired = row.current ? tier : "low";
      row.target = tier;
      if (row.tier !== row.desired) queue.push(row);
    }
    for (const [id, row] of records) if (!selected.has(id)) drop(row);
    settle();
    pump();
  }

  function plan(x, y, reach, view) {
    active = true;
    currentView = view;
    const key = `${x}/${y}/${reach}`;
    if (catalogKey === key) { select(); return; }
    select();
    if (lookup?.key === key) return;
    lookup?.controller.abort();
    const controller = new AbortController();
    const job = { key, controller };
    lookup = job;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(7000)]);
    getJSON(`${api}/buildings/designed/14/${x}/${y}?reach=${reach}`, { signal }).then((value) => {
      if (!active || lookup !== job || !Array.isArray(value)) return;
      catalogKey = key;
      catalog = value;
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
    queue = [];
    for (const row of records.values()) drop(row);
  }

  function filter(parts, area) {
    const sites = [...records.values()].filter((row) => row.current && intersects(row.site.bounds, area)).map((row) => row.site);
    return sites.length ? parts.filter((part) => !sites.some((site) => replacesFootprint(site, part))) : parts;
  }

  return { plan, clear, filter };
}
