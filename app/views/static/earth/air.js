// Aircraft at their real altitude: plane symbols turned to their track, moved forward between feed
// updates, 3D airliners for the ones near the camera, and a flight view (chase or cockpit camera,
// recorded flight path, and a telemetry panel).

import { Cesium } from "./scene.js";
import * as icons from "./icons.js";
import { aircraftKind, modelUrl } from "./models.js";
import { aircraftSpec, loadFleetSet } from "./fleetset.js";
import { LinePrimitive, rgbOf } from "./sky.js";
import { distanceKm, getJSON } from "./net.js";
import { detailRows, featureDetails, flightSummary } from "./feature-details.js";

export const AIR_LAYERS = new Set(["flights", "military-flights", "emergency-squawks", "sdr"]);
const KNOTS = 0.514444;
const FEET = 0.3048;
const R = 6371008.8;
const RAD = Math.PI / 180;
const MODEL_RANGE = 90000; // meters from the camera within which aircraft become 3D models
const MAX_MODELS_DEFAULT = 40;

export function travel(lon, lat, bearing, meters) {
  // Most moves between reports are a few kilometres: under 25 km a flat step is within ~150 m of the sphere and five
  // times cheaper than the great circle, which matters with thousands of aircraft moved several times a second.
  if (meters < 25000 && Math.abs(lat) < 80) {
    const b = bearing * RAD;
    const y = lat + ((meters * Math.cos(b)) / R) / RAD;
    // East-west scale at the middle of the step, not its start: that keeps it right at high latitudes too.
    const x = lon + ((meters * Math.sin(b)) / (R * Math.cos(((lat + y) / 2) * RAD))) / RAD;
    return [((x + 540) % 360) - 180, y];
  }
  const d = meters / R, p1 = lat * RAD, b = bearing * RAD;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [((l2 / RAD + 540) % 360) - 180, p2 / RAD];
}

const unit = (lon, lat) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)];
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
function slerp(a, b, w, f) {
  if (w < 1e-9) return a;
  const s = Math.sin(w), wa = Math.sin((1 - f) * w) / s, wb = Math.sin(f * w) / s;
  return [a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb];
}
const lonLatOf = (v) => [Math.atan2(v[1], v[0]) / RAD, Math.atan2(v[2], Math.hypot(v[0], v[1])) / RAD];
// Height of a route bow at its middle, in meters: higher for longer flights (the overview look).
const bowPeak = (km) => 1000 * Math.min(1600, 40 + 0.16 * km);
// 0 when zoomed out (aircraft ride on lifted route bows, heights exaggerated), 1 from about 16 km up
// close (real positions and heights), eased in between.
function nearness(zoom) {
  const x = Math.max(0, Math.min(1, (zoom - 7.5) / 2.5));
  return x * x * (3 - 2 * x);
}

// Preserve actual fixes and real turns. Missing reports and implausible jumps break the line.
export function flownLegs(rows, now) {
  const ordered = rows.filter((row) => Array.isArray(row) && row.length >= 4 &&
    row.slice(0, 4).every(Number.isFinite) && row[0] <= now &&
    Math.abs(row[1]) <= 180 && Math.abs(row[2]) <= 90)
    .sort((a, b) => a[0] - b[0]).slice(-1500);
  const legs = [];
  let leg = [];
  for (const row of ordered) {
    const last = leg.at(-1);
    if (last) {
      const elapsed = row[0] - last[0];
      if (elapsed < 1) continue;
      const distance = distanceKm({ lon: last[1], lat: last[2] }, { lon: row[1], lat: row[2] });
      if (elapsed > 240 || distance > elapsed * 0.43 + 0.3) {
        if (leg.length > 1) legs.push(leg);
        leg = [];
      } else if (distance < 0.015 && Math.abs(last[3] - row[3]) < 10) {
        // A stationary refresh is the new time for the same point.
        leg[leg.length - 1] = row;
        continue;
      }
    }
    leg.push(row);
  }
  if (leg.length) legs.push(leg);
  return legs.slice(-12);
}

export function fixIsBehind(fix, here, heading) {
  if (!Number.isFinite(heading)) return true;
  const east = (((fix[1] - here[0] + 540) % 360) - 180) * Math.cos(here[1] * RAD);
  const north = fix[2] - here[1];
  return east * Math.sin(heading * RAD) + north * Math.cos(heading * RAD) <= 0;
}

function planeFrom(feature, now = performance.now()) {
  const p = feature.properties;
  const [lon, lat] = feature.geometry.coordinates;
  const feet = Number(p["Barometric altitude (ft)"]);
  let route = null;
  if ([p._from_lon, p._from_lat, p._to_lon, p._to_lat].every(Number.isFinite)) {
    const from = unit(p._from_lon, p._from_lat), to = unit(p._to_lon, p._to_lat);
    const w = angle(from, to);
    if (w > 0.002) route = { from, to, w, km: (w * R) / 1000 };
  }
  return {
    route,
    lon, lat,
    u: unit(lon, lat), // where it is on the unit sphere, for the cheap "can the camera see it" test
    alt: Number.isFinite(feet) ? Math.max(0, feet * FEET) : 0,
    onGround: p["Barometric altitude (ft)"] === "ground" || (Number.isFinite(feet) && feet <= 0),
    speed: (Number(p["Ground speed (kt)"]) || 0) * KNOTS,
    track: Number(p["Track (°)"]),
    vs: Number(p["Vertical rate (ft/min)"]),
    t0: now,
  };
}

function reportedFix(plane, properties) {
  const age = Number(properties["Seconds since position"]);
  const seconds = Number.isFinite(age) && age > 0 ? age : 0;
  return [Date.now() / 1000 - seconds, plane.lon, plane.lat, plane.alt, plane.track];
}

function positionAt(plane, now) {
  const seconds = Math.min(240, Math.max(0, (now - plane.t0) / 1000));
  let [lon, lat] = [plane.lon, plane.lat];
  if (plane.speed > 0 && Number.isFinite(plane.track)) [lon, lat] = travel(lon, lat, plane.track, plane.speed * seconds);
  const climb = Number.isFinite(plane.vs) ? ((plane.vs * FEET) / 60) * Math.min(seconds, 45) : 0;
  return [lon, lat, Math.max(0, plane.alt + climb)];
}

const keyOf = (feature) => String(feature.properties["ICAO address"] ?? feature.properties.title ?? "");

// The map symbol of an aircraft: a helicopter for rotorcraft (by type or emitter category), else a plane.
const symbolOf = (p) => (aircraftKind(p.Type, p.Category) === "helicopter" ? "helicopter" : "plane");
const TYPE_LOOKUP_MS = 4000;
const TYPE_LOOKUP_BATCH = 40;
const TYPE_LOOKUP_RANGE_M = 1.5e6;

export function createAir(earth, layers, { api, say }) {
  const { viewer, scene } = earth;
  const byLayer = new Map(); // layerId → { collection, planes: Map key → { plane, billboard, feature } }
  const models = []; // pool of { model, key }
  loadFleetSet(); // the life-size type models; until they load, the built-in shapes stand in
  let exaggeration = 1;
  let follow = null; // flight view state
  const governor = earth.governor;
  const MAX_MODELS = earth.budget?.aircraftModels ?? MAX_MODELS_DEFAULT;
  // Lifted-view extras: faint route bows (rebuilt with the data) and comet tails (every move).
  const bows = scene.primitives.add(new LinePrimitive({ radius: 9e6 }));
  const tails = scene.primitives.add(new LinePrimitive({ radius: 9e6 }));
  let bowsNear = -1, bowsDirty = true;

  // --- Renderer for the aircraft layers --------------------------------------------------------
  layers.register({
    match: (layer) => AIR_LAYERS.has(layer.id),
    billboards: (st) => byLayer.get(st.layer.id)?.collection,
    render(st, features) {
      let entry = byLayer.get(st.layer.id);
      if (!entry) {
        entry = { collection: scene.primitives.add(new Cesium.BillboardCollection({ scene })), planes: new Map(), color: st.layer.color };
        byLayer.set(st.layer.id, entry);
        entry.collection.show = !replaying;
      }
      const now = performance.now();
      const seen = new Set();
      const tint = st.layer.id === "military-flights" ? "#ffb85c" : st.layer.id === "emergency-squawks" ? "#ff5a6e" : "#7be5fb";
      for (const feature of features) {
        if (feature.geometry?.type !== "Point") continue;
        const key = keyOf(feature);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const plane = planeFrom(feature, now);
        const typed = learned.get(key);
        if (typed && !feature.properties.Type) Object.assign(feature.properties, typed);
        const symbol = symbolOf(feature.properties);
        let item = entry.planes.get(key);
        if (!item) {
          const billboard = entry.collection.add({
            image: icons[symbol](plane.onGround ? "#9fb3c2" : tint, 28), width: 28, height: 28,
            scale: 0.85,
            id: { layerId: st.layer.id, feature, kind: "aircraft", key },
            scaleByDistance: new Cesium.NearFarScalar(5e3, 1.1, 1.5e6, 0.36),
            // Out beyond the satellites the aircraft would only blanket the Earth.
            distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 4.5e7),
            disableDepthTestDistance: 2e5,
          });
          item = { billboard, plane, feature, symbol, tint };
          entry.planes.set(key, item);
        }
        if (item.symbol !== symbol || item.grounded !== plane.onGround) {
          item.billboard.image = icons[symbol](plane.onGround ? "#9fb3c2" : tint, 28);
          item.symbol = symbol;
          item.grounded = plane.onGround;
        }
        item.tint = tint;
        item.plane = plane;
        item.feature = feature;
        item.rgb = entry.rgb ??= rgbOf(tint);
        item.billboard.id = { layerId: st.layer.id, feature, kind: "aircraft", key };
        place(item, now);
        if (follow?.key === key) follow.update(feature);
      }
      for (const [key, item] of entry.planes) {
        if (!seen.has(key)) { entry.collection.remove(item.billboard); entry.planes.delete(key); }
      }
      bowsDirty = true;
      pace();
      governor.kick();
    },
    clear(st) {
      const entry = byLayer.get(st.layer.id);
      if (!entry) return;
      scene.primitives.remove(entry.collection);
      byLayer.delete(st.layer.id);
      if (follow && follow.layerId === st.layer.id) stopFollow();
      bowsDirty = true;
      pace();
      moveAll(performance.now());
    },
  });

  const scratch = new Cesium.Cartesian3();
  const north = new Cesium.Cartesian3();
  const tailA = new Cesium.Cartesian3(), tailB = new Cesium.Cartesian3();
  let view = { near: 1, tailKm: 3 };

  // Where an aircraft is drawn: its real position up close; on its lifted route bow (or at 25x height
  // without a known route) from afar; blended in between.
  function shown(plane, lon, lat, alt, near, onRoute = true) {
    const real = alt * exaggeration;
    if (near >= 1 || plane.onGround) return [lon, lat, real];
    let bow = [lon, lat, alt * 25];
    const route = onRoute ? plane.route : null;
    if (route) {
      const here = unit(lon, lat);
      const a = angle(route.from, here), b = angle(here, route.to);
      const f = a + b > 0 ? a / (a + b) : 0;
      bow = [...lonLatOf(slerp(route.from, route.to, route.w, f)), bowPeak(route.km) * Math.sin(Math.PI * f)];
      plane.f = f;
    }
    if (near <= 0) return bow;
    return [bow[0] + (lon - bow[0]) * near, bow[1] + (lat - bow[1]) * near, bow[2] + (real - bow[2]) * near];
  }

  function place(item, now) {
    const plane = item.plane;
    const [lon, lat, alt] = positionAt(plane, now);
    const [x, y, h] = shown(plane, lon, lat, alt, view.near);
    const position = Cesium.Cartesian3.fromDegrees(x, y, h, undefined, scratch);
    item.billboard.position = position;
    if (Number.isFinite(plane.track)) {
      const sy = Math.sin(y * RAD), cy = Math.cos(y * RAD), sx = Math.sin(x * RAD), cx = Math.cos(x * RAD);
      north.x = -sy * cx; north.y = -sy * sx; north.z = cy;
      item.billboard.alignedAxis = north;
      item.billboard.rotation = -plane.track * RAD;
    }
    item.lastPosition = [lon, lat, alt];
    // Comet tail: three fading segments behind the aircraft (along its bow from afar, its track up close).
    if (!item.billboard.show || plane.onGround || plane.speed < 30) return;
    const buffer = tails.buffer;
    const rgb = item.rgb;
    let previous = Cesium.Cartesian3.clone(position, tailA);
    for (let k = 1; k <= 3; k++) {
      const back = (view.tailKm * 1000 * k) / 3;
      let point;
      if (plane.route && view.near < 0.5) {
        const f = Math.max(0, (plane.f ?? 0) - back / 1000 / plane.route.km);
        const [bx, by] = lonLatOf(slerp(plane.route.from, plane.route.to, plane.route.w, f));
        point = Cesium.Cartesian3.fromDegrees(bx, by, bowPeak(plane.route.km) * Math.sin(Math.PI * f), undefined, tailB);
      } else if (Number.isFinite(plane.track)) {
        const [bx, by] = travel(lon, lat, plane.track + 180, back);
        const [sx2, sy2, sh2] = shown(plane, bx, by, alt, view.near, false);
        point = Cesium.Cartesian3.fromDegrees(sx2, sy2, sh2, undefined, tailB);
      } else return;
      buffer.segment(previous, point, rgb, Math.round(200 * (1 - (k - 1) / 3)), Math.round(200 * (1 - k / 3)));
      previous = Cesium.Cartesian3.clone(point, tailA);
    }
  }

  // Faint bows from origin to destination for every aircraft with a known route, in the overview only.
  function buildBows() {
    const buffer = bows.buffer;
    buffer.reset();
    let total = 0;
    for (const entry of byLayer.values()) for (const item of entry.planes.values()) if (item.plane.route && !item.plane.onGround) total++;
    // A filtered handful of flights ("flights from JFK to London") keeps bright paths at every zoom;
    // the full fleet draws faint bows in the overview only.
    const focused = layers.filtered().some((st) => AIR_LAYERS.has(st.layer.id)) && total <= 150;
    const fade = focused ? 1 : Math.max(0, 1 - 2 * view.near);
    bowsNear = view.near;
    bowsDirty = false;
    if (fade > 0) {
      const alpha = focused ? 235 : Math.round(255 * fade * Math.max(0.05, Math.min(0.32, 160 / Math.max(1, total))));
      const a = new Cesium.Cartesian3(), b = new Cesium.Cartesian3();
      for (const entry of byLayer.values()) {
        for (const item of entry.planes.values()) {
          const route = item.plane.route;
          if (!route || item.plane.onGround) continue;
          const steps = Math.max(6, Math.min(40, Math.round(route.km / 150)));
          let [lx, ly] = lonLatOf(route.from);
          Cesium.Cartesian3.fromDegrees(lx, ly, 0, undefined, a);
          for (let i = 1; i <= steps; i++) {
            const f = i / steps;
            [lx, ly] = lonLatOf(slerp(route.from, route.to, route.w, f));
            Cesium.Cartesian3.fromDegrees(lx, ly, bowPeak(route.km) * Math.sin(Math.PI * f), undefined, b);
            buffer.segment(a, b, item.rgb, alpha, alpha);
            Cesium.Cartesian3.clone(b, a);
          }
        }
      }
    }
    bows.commit();
  }

  // While the world clock replays recorded traffic (history.js), the live aircraft step aside.
  let replaying = false;
  function setReplaying(on) {
    replaying = on;
    for (const entry of byLayer.values()) entry.collection.show = !on;
    for (const slot of models) if (on) slot.model.show = false;
    tails.show = bows.show = !on;
    scene.requestRender();
  }

  // The part of the globe the camera can see, as a cone around the point below it: past the horizon by a
  // margin for an aircraft's own height and a few minutes of flight (4.5°, at least 500 km, so nothing
  // within the 200 km where icons skip depth testing is ever left behind), and wider while aircraft ride on
  // lifted route bows. Null when the camera sees the whole hemisphere anyway.
  function visibleCone() {
    const c = viewer.camera.positionCartographic;
    const h = Math.max(1, c.height);
    const margin = 4.5 + (view.near < 1 ? 30 * (1 - view.near) : 0);
    const limit = Math.acos(R / (R + h)) / RAD + margin;
    if (limit >= 100) return null;
    return { u: unit(c.longitude / RAD, c.latitude / RAD), cos: Math.cos(limit * RAD) };
  }

  function moveAll(now) {
    const zoom = earth.zoom();
    const far = earth.cameraHeight() > 4e7;
    tails.show = !far && !replaying;
    bows.show = tails.show && !follow;
    if (far || replaying) return;
    view = { near: nearness(zoom), tailKm: Math.max(3, Math.min(900, 900 / 2 ** (zoom - 2))) };
    tails.buffer.reset();
    // Only aircraft the camera can see are moved: the rest are below the horizon, and placing thousands of
    // them several times a second was most of the page's CPU time with the camera still.
    const seen = visibleCone();
    for (const entry of byLayer.values()) {
      for (const item of entry.planes.values()) {
        const u = item.plane.u;
        if (seen && u && u[0] * seen.u[0] + u[1] * seen.u[1] + u[2] * seen.u[2] < seen.cos && item.lastPosition) continue;
        place(item, now);
      }
    }
    tails.commit();
    if (!follow && (bowsDirty || Math.abs(view.near - bowsNear) > 0.04)) buildBows();
  }

  // How often aircraft need to move to look smooth from here: a few times a second from orbit, more
  // up close, every frame while following one. The render governor draws at that pace.
  let interval = 250;
  function pace() {
    if (!byLayer.size) { governor.release("air"); return; }
    const height = earth.cameraHeight();
    const fps = follow ? 60 : height > 5e6 ? 3 : height > 1e6 ? 5 : height > 1.5e5 ? 10 : 24;
    interval = 1000 / Math.min(fps, 30);
    governor.hold("air", fps);
  }
  viewer.camera.changed.addEventListener(pace);

  // --- Aircraft types -------------------------------------------------------------------------
  // The worldwide snapshot names no type, so most aircraft would draw as a generic plane. Every few
  // seconds the untyped aircraft nearest the camera are looked up (the server remembers answers and
  // spends a small adsbdb budget on the rest); a found type changes the model and, for a helicopter,
  // the symbol. The server also puts remembered types into later snapshots, for every visitor.
  const learned = new Map(); // key → { Type, Registration }
  const asked = new Set();
  let typeTimer = null;
  async function lookUpTypes() {
    if (!byLayer.size || document.hidden || earth.cameraHeight() > 6e6) return;
    const camera = viewer.camera.positionWC;
    const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, camera);
    const wanted = [];
    for (const entry of byLayer.values()) {
      for (const [key, item] of entry.planes) {
        if (asked.has(key) || item.feature?.properties?.Type || !/^[0-9a-f]{6}$/.test(key) || !item.lastPosition) continue;
        const position = item.billboard.position;
        const d = Cesium.Cartesian3.distance(camera, position);
        if (d > TYPE_LOOKUP_RANGE_M || !occluder.isPointVisible(position)) continue;
        wanted.push([key, d]);
      }
    }
    if (!wanted.length) return;
    wanted.sort((a, b) => a[1] - b[1]);
    const batch = wanted.slice(0, TYPE_LOOKUP_BATCH).map(([key]) => key);
    let answer;
    try {
      answer = await getJSON(`${api}/aircraft/types?hex=${batch.join(",")}`, { signal: AbortSignal.timeout(20000) });
    } catch {
      return; // asked again next round
    }
    for (const key of batch) {
      const found = answer?.[key];
      if (found === undefined) continue;
      asked.add(key); // answered, found or not; an address the budget left out answers null too
      if (!found?.type) continue;
      const typed = { Type: found.type, ...(found.registration ? { Registration: found.registration } : {}) };
      learned.set(key, typed);
      for (const entry of byLayer.values()) {
        const item = entry.planes.get(key);
        if (!item) continue;
        Object.assign(item.feature.properties, typed);
        const symbol = symbolOf(item.feature.properties);
        if (symbol !== item.symbol) {
          item.symbol = symbol;
          item.billboard.image = icons[symbol](item.plane.onGround ? "#9fb3c2" : item.tint, 28);
        }
        const slot = models.find((s) => s.key === key);
        if (slot) { slot.model.show = false; slot.key = null; slot.item = null; } // redrawn with its type next pass
      }
    }
    if (asked.size > 50_000) asked.clear();
    if (learned.size > 20_000) learned.clear();
  }
  function scheduleTypes() {
    clearTimeout(typeTimer);
    typeTimer = setTimeout(async () => { await lookUpTypes().catch(() => {}); scheduleTypes(); }, TYPE_LOOKUP_MS);
  }
  scheduleTypes();

  // Move the aircraft at the governor's pace; nearby ones become 3D models.
  let lastMove = 0, lastModels = 0;
  scene.preUpdate.addEventListener(() => {
    if (!byLayer.size) return;
    const now = performance.now();
    if (now - lastMove >= interval - 4) { lastMove = now; moveAll(now); }
    if (now - lastModels > 400) { lastModels = now; updateModels(now); }
  });

  async function updateModels(now) {
    const camera = viewer.camera.positionWC;
    const height = viewer.camera.positionCartographic.height;
    const near = [];
    if (height < 250000 && view.near >= 1) {
      for (const entry of byLayer.values()) {
        for (const [key, item] of entry.planes) {
          if (follow?.key === key || !item.lastPosition) continue;
          const d = Cesium.Cartesian3.distance(camera, item.billboard.position);
          if (d < MODEL_RANGE) near.push({ key, item, d });
        }
      }
    }
    near.sort((a, b) => a.d - b.d);
    const wanted = new Map(near.slice(0, MAX_MODELS).map((entry) => [entry.key, entry.item]));
    // Show symbols again for planes that dropped out of the model set.
    for (const slot of models) {
      if (slot.key && !wanted.has(slot.key)) {
        if (slot.item) slot.item.billboard.show = true;
        slot.key = null; slot.item = null; slot.model.show = false;
      }
    }
    for (const [key, item] of wanted) {
      const p = item.feature?.properties ?? {};
      // A life-size model of the aircraft's type when the fleet set is loaded, else a built-in shape.
      const shape = aircraftKind(p.Type, p.Category);
      const fleet = aircraftSpec(p.Type, p.Category, p.Callsign ?? p.title, shape);
      const kind = fleet ? fleet.key : shape;
      let slot = models.find((entry) => entry.key === key);
      if (slot && slot.kind !== kind) { slot.model.show = false; slot.key = null; slot.item = null; slot = null; }
      if (!slot) {
        slot = models.find((entry) => !entry.key && entry.model && entry.kind === kind);
        if (!slot) {
          // Reuse a free slot of another shape when the pool is full.
          let spare = models.length >= MAX_MODELS ? models.find((entry) => !entry.key && entry.model && !entry.loading) : null;
          if (models.length >= MAX_MODELS && !spare) continue;
          if (spare) { scene.primitives.remove(spare.model); models.splice(models.indexOf(spare), 1); }
          slot = { model: null, key: null, item: null, kind, loading: true };
          models.push(slot);
          try {
            slot.model = scene.primitives.add(await Cesium.Model.fromGltfAsync({
              url: fleet ? fleet.url : modelUrl(kind), scale: fleet?.scale ?? 1,
              minimumPixelSize: shape === "light" || shape === "helicopter" ? 26 : 34, maximumScale: 600, show: false,
              silhouetteColor: Cesium.Color.fromCssColorString("#7be5fb").withAlpha(0.5), silhouetteSize: 0,
            }));
          } catch (error) {
            console.warn("Aircraft model failed", kind, error);
            models.splice(models.indexOf(slot), 1);
            continue;
          }
          slot.loading = false;
          slot.fleet = fleet;
        }
        slot.key = key;
        slot.item = item;
      }
      slot.model.show = true;
      slot.model.id = item.billboard.id;
      item.billboard.show = false;
      // A spotlight tints the hidden icon; carry it onto the model (green when lit, faint when dimmed).
      const spot = item.billboard._spotBase ? (item.billboard.color.alpha < 1 ? "dim" : "lit") : "none";
      if (slot.spot !== spot) {
        slot.spot = spot;
        slot.model.color = spot === "dim" ? Cesium.Color.WHITE.withAlpha(0.3) : spot === "lit" ? item.billboard.color : Cesium.Color.WHITE;
        slot.model.colorBlendMode = Cesium.ColorBlendMode.MIX;
        slot.model.colorBlendAmount = spot === "lit" ? 0.55 : 0;
      }
      orient(slot.model, item.plane, now, slot.fleet);
    }
  }

  function orient(model, plane, now, fleet) {
    const [lon, lat, alt] = positionAt(plane, now);
    // Taxiing aircraft report no altitude: stand them on the airport's ground, not at sea level.
    let height = alt * exaggeration;
    if (plane.onGround || alt < 1) {
      const ground = scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
      // A fleet model's origin is its fuselage axis: stand it on its wheels.
      if (Number.isFinite(ground)) height = Math.max(height, ground + (fleet?.clearance ?? 0));
    }
    const position = Cesium.Cartesian3.fromDegrees(lon, lat, height);
    const pitch = Math.atan2(((Number.isFinite(plane.vs) ? plane.vs : 0) * FEET) / 60, Math.max(40, plane.speed));
    const hpr = new Cesium.HeadingPitchRoll((Number.isFinite(plane.track) ? plane.track : 0) * RAD + (fleet?.headingOffset ?? 0), pitch, 0);
    model.modelMatrix = Cesium.Transforms.headingPitchRollToFixedFrame(position, hpr);
  }
  // Models move every frame so they never step.
  scene.preRender.addEventListener(() => {
    const now = performance.now();
    for (const slot of models) if (slot.key && slot.item && slot.model) orient(slot.model, slot.item.plane, now, slot.fleet);
  });

  // --- Flight view -----------------------------------------------------------------------------
  const hud = document.createElement("section");
  hud.className = "flight-hud";
  hud.hidden = true;
  hud.setAttribute("aria-label", "Flight telemetry");
  hud.innerHTML = `
    <header><span class="kicker">Flight view</span>
      <div class="flight-hud-modes" role="group" aria-label="Camera">
        <button type="button" data-mode="chase" aria-pressed="true">Chase</button>
        <button type="button" data-mode="cockpit" aria-pressed="false">Cockpit</button>
        <button type="button" data-mode="free" aria-pressed="false">Free</button>
      </div>
      <button type="button" class="icon-button flight-hud-close" aria-label="Leave flight view">×</button></header>
    <h2 class="flight-hud-title"></h2>
    <dl class="props flight-summary"></dl>
    <details class="feature-disclosure flight-tracking"><summary>Tracking details</summary>
    <dl class="flight-hud-stats">
      <div><dt>Altitude</dt><dd data-k="alt"></dd></div>
      <div><dt>Ground speed</dt><dd data-k="gs"></dd></div>
      <div><dt>Vertical speed</dt><dd data-k="vs"></dd></div>
      <div><dt>Heading</dt><dd data-k="hdg"></dd></div>
    </dl>
    <figure class="flight-hud-chart"><figcaption>Altitude · reported fixes</figcaption>
      <svg viewBox="0 0 320 110" preserveAspectRatio="none" aria-hidden="true"></svg>
      <div class="flight-hud-axis"></div></figure></details>
    <details class="feature-disclosure flight-extra"><summary>More details</summary><div></div></details>
    <details class="feature-disclosure flight-registration"><summary>Registration details</summary><div></div></details>`;
  document.querySelector("#panels").append(hud);
  hud.querySelector(".flight-hud-close").addEventListener("click", () => stopFollow());
  for (const button of hud.querySelectorAll("[data-mode]")) button.addEventListener("click", () => setMode(button.dataset.mode));
  const tracking = hud.querySelector(".flight-tracking");
  const extraDetails = hud.querySelector(".flight-extra");
  const registration = hud.querySelector(".flight-registration");
  const summary = hud.querySelector(".flight-summary");
  const summaryRows = detailRows(flightSummary({}));
  summary.replaceChildren(...summaryRows.children);
  const summaryValues = summary.querySelectorAll("dd");
  tracking.addEventListener("toggle", () => { if (tracking.open) renderHud(); });
  registration.addEventListener("toggle", () => { if (registration.open) void loadRegistration(); });

  const instruments = document.createElement("div");
  instruments.className = "cockpit-instruments";
  instruments.hidden = true;
  instruments.setAttribute("role", "group");
  instruments.setAttribute("aria-label", "Cockpit instruments");
  instruments.innerHTML = `<div class="cockpit-heading"><span>GROUND TRACK</span><output></output></div>
    <div class="cockpit-tape cockpit-speed"><span>GROUND SPEED</span><output></output></div>
    <div class="cockpit-horizon"><div class="cockpit-horizon-lines"></div><div class="cockpit-reticle"></div></div>
    <div class="cockpit-tape cockpit-altitude"><span>ALTITUDE</span><output></output></div>
    <div class="cockpit-detail"></div>`;
  document.body.append(instruments);
  // The moving map and briefing sit in a corner so the windscreen stays clear.
  const navDisplay = document.createElement("div");
  navDisplay.className = "cockpit-nd";
  navDisplay.hidden = true;
  navDisplay.innerHTML = `<canvas class="cockpit-map" width="440" height="300" role="img" aria-label="Moving map, track up"></canvas>
    <div class="cockpit-brief" aria-live="polite"></div>`;
  document.body.append(navDisplay);
  const mapCanvas = navDisplay.querySelector(".cockpit-map");
  // Sit just right of the rail and zoom buttons, whatever their size.
  function placeNavDisplay() {
    if (navDisplay.hidden || innerWidth <= 720) { navDisplay.style.left = ""; return; }
    const edge = Math.max(...[...document.querySelectorAll('#rail, [role="group"][aria-label="Zoom"]')]
      .map((node) => node.getBoundingClientRect()).filter((box) => box.width && box.bottom > innerHeight / 2).map((box) => box.right), 0);
    navDisplay.style.left = `${Math.round(edge + 12)}px`;
  }
  addEventListener("resize", placeNavDisplay);
  const briefBox = navDisplay.querySelector(".cockpit-brief");
  let briefFor = null;

  // --- Weather briefing: winds aloft at this altitude, and the nearest airport reports --------------
  async function loadBriefing() {
    if (!follow || instruments.hidden) return;
    const here = now3();
    if (!here) return;
    const token = briefFor = {};
    const to = follow.plane.route?.to ? lonLatOf(follow.plane.route.to) : null;
    const query = new URLSearchParams({ lat: here[1].toFixed(3), lon: here[0].toFixed(3), altitude_ft: Math.max(0, Math.round(here[2] / FEET)) });
    if (Number.isFinite(follow.plane.track)) query.set("track", String(Math.round(follow.plane.track) % 360));
    if (to) { query.set("dest_lat", to[1].toFixed(3)); query.set("dest_lon", to[0].toFixed(3)); }
    briefBox.textContent = "Loading weather briefing…";
    try {
      const data = await getJSON(`${api}/flight/briefing?${query}`, { signal: AbortSignal.timeout(20000) });
      if (briefFor !== token) return;
      const lines = [];
      const a = data.aloft;
      if (a) {
        const wind = `${String(a.from_deg).padStart(3, "0")}°/${a.speed_kt} kt`;
        const component = a.headwind_kt == null ? "" : a.headwind_kt >= 0 ? ` · headwind ${a.headwind_kt} kt` : ` · tailwind ${-a.headwind_kt} kt`;
        lines.push(`ALOFT ${a.level_hpa} hPa: wind ${wind}${component} · ${Math.round(a.temperature_c)} °C (model)`);
      }
      if (data.here) lines.push(`${data.here.category ? `${data.here.category} ` : ""}${data.here.raw}${data.here.distance_km > 5 ? ` (${data.here.distance_km} km away)` : ""}`);
      if (data.destination && data.destination.station !== data.here?.station) lines.push(`DEST ${data.destination.category ? `${data.destination.category} ` : ""}${data.destination.raw}`);
      for (const note of data.notes ?? []) lines.push(note);
      briefBox.replaceChildren(...lines.map((line) => Object.assign(document.createElement("p"), { textContent: line })));
    } catch (error) {
      if (briefFor === token) briefBox.textContent = `Weather briefing unavailable: ${error.message}`;
    }
  }
  setInterval(loadBriefing, 5 * 60_000);

  // --- Moving map: track up, own aircraft low in the frame, traffic within range ---------------------
  function drawMap(here) {
    const ctx = mapCanvas.getContext("2d");
    const w = mapCanvas.width, h = mapCanvas.height;
    const ox = w / 2, oy = h * 0.78;
    const track = Number.isFinite(follow.plane.track) ? follow.plane.track : 0;
    const speedKt = follow.plane.speed / KNOTS;
    // Range: about eight minutes ahead, in steps a pilot would pick.
    const range = [5, 10, 20, 40, 80, 160].find((nm) => nm >= speedKt * 8 / 60) ?? 160;
    const scale = (oy - 14) / range; // pixels per nautical mile
    const cosLat = Math.cos(here[1] * RAD), turn = track * RAD; // rotate the track onto screen up
    const project = (lon, lat) => {
      let dlon = lon - here[0];
      if (dlon > 180) dlon -= 360; else if (dlon < -180) dlon += 360;
      const x = dlon * 60 * cosLat, y = (lat - here[1]) * 60;
      return [ox + (x * Math.cos(turn) - y * Math.sin(turn)) * scale, oy - (x * Math.sin(turn) + y * Math.cos(turn)) * scale];
    };
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#03140fd9";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "#6effd655";
    ctx.fillStyle = "#a9ffed";
    ctx.font = "10px ui-monospace, Menlo, monospace";
    ctx.lineWidth = 1;
    for (const ring of [0.5, 1]) {
      ctx.beginPath();
      ctx.arc(ox, oy, range * ring * scale, Math.PI, 2 * Math.PI);
      ctx.stroke();
      ctx.fillText(`${range * ring} NM`, ox + 4, oy - range * ring * scale + 11);
    }
    // Compass marks on the outer ring, rotated so the track is up.
    for (let deg = 0; deg < 360; deg += 30) {
      const a = (deg - track) * RAD;
      const r = range * scale;
      const x = ox + Math.sin(a) * r, y = oy - Math.cos(a) * r;
      if (y > oy) continue;
      ctx.fillText(deg === 0 ? "N" : deg === 90 ? "E" : deg === 180 ? "S" : deg === 270 ? "W" : String(deg / 10).padStart(2, "0"), x - 5, y + 4);
    }
    ctx.fillText(`TRK ${String(Math.round(track) % 360).padStart(3, "0")}°`, 8, 14);
    // Where it has been.
    const trail = trailPoints();
    if (trail.length > 1) {
      ctx.strokeStyle = "#a9ffed88";
      ctx.beginPath();
      trail.forEach((row, i) => { const [x, y] = project(row[1], row[2]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.stroke();
    }
    // Where it is going.
    const to = follow.plane.route?.to ? lonLatOf(follow.plane.route.to) : null;
    if (to) {
      const [x, y] = project(to[0], to[1]);
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = "#ff6bd6";
      ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(x, y); ctx.stroke();
      ctx.setLineDash([]);
      const remain = Math.round(angle(unit(here[0], here[1]), follow.plane.route.to) * R / 1852);
      ctx.fillStyle = "#ff6bd6";
      ctx.fillText(`DEST ${remain.toLocaleString()} NM`, w - 118, 14);
    }
    // Traffic: chevrons pointing along each aircraft's own track, with relative altitude in hundreds of feet.
    const t = performance.now();
    for (const entry of byLayer.values()) for (const [key, item] of entry.planes) {
      if (key === follow.key) continue;
      const [lon, lat, alt] = positionAt(item.plane, t);
      const [x, y] = project(lon, lat);
      if (x < 0 || x > w || y < 0 || y > h) continue;
      const relative = Math.round((alt - here[2]) / FEET / 100);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(((item.plane.track ?? 0) - track) * RAD);
      ctx.fillStyle = Math.abs(relative) <= 20 ? "#ffd166" : "#8fd3ff";
      ctx.beginPath(); ctx.moveTo(0, -6); ctx.lineTo(4, 5); ctx.lineTo(-4, 5); ctx.closePath(); ctx.fill();
      ctx.restore();
      ctx.fillStyle = Math.abs(relative) <= 20 ? "#ffd166" : "#8fd3ff";
      if (!item.plane.onGround) ctx.fillText(`${relative >= 0 ? "+" : "−"}${String(Math.abs(relative)).padStart(2, "0")}`, x + 6, y + 3);
    }
    // Own aircraft.
    ctx.fillStyle = "#ffffff";
    ctx.beginPath(); ctx.moveTo(ox, oy - 9); ctx.lineTo(ox + 7, oy + 7); ctx.lineTo(ox, oy + 3); ctx.lineTo(ox - 7, oy + 7); ctx.closePath(); ctx.fill();
  }
  const [trackReadout, speedReadout, altitudeReadout] = instruments.querySelectorAll("output");
  const instrumentDetail = instruments.querySelector(".cockpit-detail");

  function now3() {
    if (!follow) return null;
    const t = performance.now();
    const [lon, lat, alt] = positionAt(follow.plane, t);
    const c = follow.correction;
    if (!c) return [lon, lat, alt];
    const k = Math.max(0, 1 - (t - c.at) / 2500);
    return [lon + c.dlon * k, lat + c.dlat * k, alt + c.dalt * k];
  }

  function verticalSpeed() {
    if (Number.isFinite(follow.plane.vs)) return follow.plane.vs;
    const path = follow.path ?? [];
    if (path.length < 2) return null;
    const [a, b] = path.slice(-2);
    return b[0] > a[0] ? ((b[3] - a[3]) / FEET) / ((b[0] - a[0]) / 60) : null;
  }

  function trailPoints() {
    const list = [...(follow.path ?? [])];
    const last = list.at(-1)?.[0] ?? 0;
    for (const sample of follow.live) if (sample[0] > last + 2) list.push(sample);
    const here = now3();
    if (here) list.push([Date.now() / 1000, here[0], here[1], here[2], follow.plane.track]);
    return list;
  }

  function renderHud() {
    if (!follow) return;
    const here = now3();
    const p = follow.feature.properties;
    flightSummary(p, here, follow.plane.speed).forEach(([, value], index) => {
      const field = summaryValues[index];
      if (field.textContent !== value) field.textContent = value;
    });
    const vs = verticalSpeed();
    if (tracking.open) {
      const set = (k, html) => { hud.querySelector(`[data-k="${k}"]`).innerHTML = html; };
      set("alt", follow.plane.onGround ? "Ground" : `${Math.round(here[2] / FEET).toLocaleString()}<small>ft</small>`);
      set("gs", `${Math.round(follow.plane.speed / KNOTS)}<small>kt</small>`);
      const node = hud.querySelector('[data-k="vs"]');
      node.className = vs > 150 ? "is-up" : vs < -150 ? "is-down" : "";
      set("vs", vs === null ? "—" : `${vs > 0 ? "+" : ""}${Math.round(vs).toLocaleString()}<small>ft/min</small>`);
      set("hdg", Number.isFinite(follow.plane.track) ? `${Math.round(follow.plane.track)}<small>°</small>` : "—");
    }
    if (!instruments.hidden) {
      const track = Number.isFinite(follow.plane.track) ? String(Math.round(follow.plane.track) % 360).padStart(3, "0") : "—";
      trackReadout.textContent = `${track}°`;
      speedReadout.textContent = `${Math.round(follow.plane.speed / KNOTS)} kt`;
      altitudeReadout.textContent = follow.plane.onGround ? "Ground" : `${Math.round(here[2] / FEET).toLocaleString()} ft`;
      const pitch = Math.atan2((vs ?? 0) * FEET / 60, Math.max(40, follow.plane.speed)) / RAD;
      instruments.style.setProperty("--cockpit-pitch", `${Cesium.Math.clamp(pitch * 4, -55, 55)}px`);
      const to = follow.plane.route?.to;
      const remain = to ? Math.round(angle(unit(here[0], here[1]), to) * R / 1000) : null;
      const vertical = vs == null ? "Vertical speed unavailable" : `${Math.round(vs).toLocaleString()} ft/min`;
      instrumentDetail.textContent = `${vertical}${remain == null ? "" : ` · ${remain.toLocaleString()} km to destination`}`;
      drawMap(here);
    }
    if (!tracking.open) return;
    const svg = hud.querySelector(".flight-hud-chart svg");
    const axis = hud.querySelector(".flight-hud-axis");
    const list = trailPoints();
    if (list.length < 2) { svg.innerHTML = ""; axis.textContent = "Loading the flight's history…"; return; }
    const t0 = list[0][0], t1 = list.at(-1)[0];
    const top = Math.max(10000, ...list.map((row) => row[3] / FEET)) * 1.08;
    const x = (t) => ((t - t0) / Math.max(1, t1 - t0)) * 320;
    const y = (m) => 104 - ((m / FEET) / top) * 98;
    const line = list.map((row, i) => `${i ? "L" : "M"}${x(row[0]).toFixed(1)},${y(row[3]).toFixed(1)}`).join("");
    const grid = [0.25, 0.5, 0.75].map((f) => `<line x1="0" x2="320" y1="${(104 - f * 98).toFixed(1)}" y2="${(104 - f * 98).toFixed(1)}"/>`).join("");
    svg.innerHTML = `<g class="grid">${grid}</g><path class="area" d="${line}L320,104L0,104Z"/><path class="line" d="${line}"/>`
      + `<circle cx="${x(t1).toFixed(1)}" cy="${y(list.at(-1)[3]).toFixed(1)}" r="3.5"/>`;
    const clock = (t) => new Date(t * 1000).toISOString().slice(11, 16);
    axis.innerHTML = `<span>${clock(t0)}</span><span>${clock(t0 + (t1 - t0) / 2)}</span><span>${clock(t1)} UTC</span>`;
  }

  const trailColor = Cesium.Color.fromCssColorString("#84dbe9");
  function drawTrail() {
    if (!follow) return;
    const now = Date.now() / 1000;
    const here = now3();
    const legs = follow.track ??= flownLegs([...(follow.path ?? []), ...follow.live], now);
    const newest = (legs.at(-1) ?? []).slice();
    // A corrected live position can land behind a recently reported fix.
    while (newest.length && now - newest.at(-1)[0] < 120 &&
           !fixIsBehind(newest.at(-1), here, follow.plane.track)) newest.pop();
    follow.lastTrailFix = newest.at(-1);
    const drawn = [...legs.slice(0, -1), newest].filter((leg) => leg.length > 1);
    const signature = `${follow.trackRevision}/${newest.length}/${exaggeration}`;
    if (signature === follow.trailSignature) return;
    follow.trailSignature = signature;
    for (const entity of follow.recordedTrails) viewer.entities.remove(entity);
    follow.recordedTrails = drawn.map((leg) => viewer.entities.add({
      show: follow.mode !== "cockpit",
      polyline: {
        positions: Cesium.Cartesian3.fromDegreesArrayHeights(leg.flatMap((row) => [row[1], row[2], row[3] * exaggeration])),
        width: 2.5,
        material: trailColor.withAlpha(0.64),
        arcType: Cesium.ArcType.GEODESIC,
      },
    }));
  }

  const liveLine = [new Cesium.Cartesian3(), new Cesium.Cartesian3()];
  function livePositions() {
    const last = follow?.lastTrailFix;
    if (!last || Date.now() / 1000 - last[0] > 120) return [];
    const here = now3();
    const track = follow.plane.track;
    if (!Number.isFinite(track) || !fixIsBehind(last, here, track)) return [];
    const [lon, lat] = travel(here[0], here[1], track + 180, 34);
    if (!fixIsBehind(last, [lon, lat], track)) return [];
    Cesium.Cartesian3.fromDegrees(last[1], last[2], last[3] * exaggeration, undefined, liveLine[0]);
    Cesium.Cartesian3.fromDegrees(lon, lat, here[2] * exaggeration, undefined, liveLine[1]);
    return liveLine;
  }

  async function loadPath(ride) {
    try {
      const data = await getJSON(`${api}/aircraft/${ride.hex}/track`);
      if (follow !== ride) return;
      ride.path = flownLegs(data.path ?? [], Date.now() / 1000).flat();
      ride.track = null;
      ride.trackRevision++;
      drawTrail();
      renderHud();
    } catch { /* live samples still draw */ }
  }

  async function loadRegistration() {
    const ride = follow;
    if (!ride || ride.registryRequested) return;
    ride.registryRequested = true;
    const data = await getJSON(`${api}/aircraft/${ride.hex}`).catch(() => null);
    if (follow !== ride) return;
    const entries = [...new Map([...featureDetails(ride.feature.properties, { aircraft: true }).registration,
      ...Object.entries(data?.details ?? {})])];
    if (entries.length) registration.lastElementChild.replaceChildren(detailRows(entries));
    else registration.lastElementChild.textContent = "Registration data unavailable";
  }

  function setMode(mode, cancelFlight = true) {
    if (!follow) return;
    const wasFlying = !follow.engaged;
    follow.engaged = true;
    if (wasFlying && cancelFlight) viewer.camera.cancelFlight();
    follow.mode = mode;
    earth.setFlightImagery(mode !== "free");
    const entering = instruments.hidden && mode === "cockpit";
    instruments.hidden = mode !== "cockpit";
    navDisplay.hidden = mode !== "cockpit";
    placeNavDisplay();
    follow.entity.show = mode !== "cockpit";
    follow.trail.show = mode !== "cockpit";
    for (const entity of follow.recordedTrails) entity.show = mode !== "cockpit";
    if (entering) loadBriefing();
    for (const button of hud.querySelectorAll("[data-mode]")) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    const controller = scene.screenSpaceCameraController;
    controller.enableInputs = mode !== "cockpit";
    if (mode === "chase") {
      const track = Number.isFinite(follow.plane.track) ? follow.plane.track : 0;
      follow.entity.viewFrom = new Cesium.Cartesian3(-Math.sin(track * RAD) * 420, -Math.cos(track * RAD) * 420, 120);
      viewer.trackedEntity = undefined;
      viewer.trackedEntity = follow.entity;
    } else {
      viewer.trackedEntity = undefined;
      if (mode === "free") viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    }
    renderHud();
  }

  function startFollow(layerId, feature, mode = "chase") {
    const hex = String(feature.properties["ICAO address"] ?? "").toLowerCase();
    if (!/^[0-9a-f]{6}$/.test(hex)) { say("This aircraft has no ICAO address, so its flight cannot be followed."); return; }
    stopFollow({ quiet: true });
    const key = keyOf(feature);
    const p = feature.properties;
    follow = {
      key, hex, layerId, feature, plane: planeFrom(feature), path: null, live: [], recordedTrails: [],
      track: null, trackRevision: 0, correction: null, mode, engaged: false,
      update(next) {
        const t = performance.now();
        const before = now3();
        follow.feature = next;
        follow.plane = planeFrom(next, t);
        const after = positionAt(follow.plane, t);
        const jump = Math.hypot((before[0] - after[0]) * Math.cos(after[1] * RAD), before[1] - after[1]) * 111000;
        follow.correction = jump < 4000 ? { at: t, dlon: before[0] - after[0], dlat: before[1] - after[1], dalt: before[2] - after[2] } : null;
        follow.live.push(reportedFix(follow.plane, next.properties));
        if (follow.live.length > 1500) follow.live.shift();
        follow.track = null;
        follow.trackRevision++;
        drawTrail();
      },
    };
    earth.setFlightImagery(mode !== "free");
    bows.show = false;
    follow.live.push(reportedFix(follow.plane, p));
    const position = new Cesium.CallbackPositionProperty(() => {
      const here = now3();
      return here ? Cesium.Cartesian3.fromDegrees(here[0], here[1], here[2] * exaggeration) : undefined;
    }, false);
    const fp = feature.properties ?? {};
    const followFleet = aircraftSpec(fp.Type, fp.Category, fp.Callsign ?? fp.title, aircraftKind(fp.Type, fp.Category));
    const orientation = new Cesium.CallbackProperty(() => {
      const here = now3();
      if (!here) return undefined;
      const vs = verticalSpeed() ?? 0;
      const pitch = Math.atan2((vs * FEET) / 60, Math.max(40, follow.plane.speed));
      const hpr = new Cesium.HeadingPitchRoll((Number.isFinite(follow.plane.track) ? follow.plane.track : 0) * RAD + (followFleet?.headingOffset ?? 0), pitch, 0);
      return Cesium.Transforms.headingPitchRollQuaternion(Cesium.Cartesian3.fromDegrees(here[0], here[1], here[2] * exaggeration), hpr);
    }, false);
    follow.entity = viewer.entities.add({
      position, orientation,
      model: { uri: followFleet?.url ?? modelUrl(aircraftKind(fp.Type, fp.Category)), scale: followFleet?.scale ?? 1, minimumPixelSize: 72, maximumScale: 200, silhouetteColor: Cesium.Color.fromCssColorString("#5fd8ff"), silhouetteSize: 1.2 },
    });
    follow.entity.pick = { layerId, feature, kind: "aircraft", key };
    follow.trail = viewer.entities.add({
      show: mode !== "cockpit",
      polyline: {
        positions: new Cesium.CallbackProperty(livePositions, false),
        width: 2.5,
        material: trailColor.withAlpha(0.80),
        arcType: Cesium.ArcType.NONE,
      },
    });
    // Hide the moving symbol of the followed plane; the model replaces it.
    const entry = byLayer.get(layerId);
    const item = entry?.planes.get(key);
    if (item) item.billboard.show = false;
    hud.querySelector(".flight-hud-title").textContent = String(p.title ?? hex.toUpperCase()).trim();
    const groups = featureDetails(p, { aircraft: true, coordinates: feature.geometry.coordinates });
    extraDetails.hidden = !groups.extra.length;
    extraDetails.lastElementChild.replaceChildren(detailRows(groups.extra));
    registration.lastElementChild.replaceChildren(groups.registration.length ? detailRows(groups.registration) : "Loading registration…");
    for (const group of [tracking, extraDetails, registration]) group.open = false;
    hud.hidden = false;
    document.body.classList.add("is-following");
    pace();
    drawTrail();
    renderHud();
    loadPath(follow);
    // Fly in close first, then lock on.
    const here = now3();
    const track = Number.isFinite(follow.plane.track) ? follow.plane.track : 0;
    const started = follow;
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(here[0], here[1], here[2] * exaggeration), 30), {
      offset: new Cesium.HeadingPitchRange(track * RAD, -12 * RAD, 600),
      duration: 2.4,
      complete: () => { if (follow === started && !started.engaged) setMode(started.mode, false); },
      cancel: () => { if (follow === started && !started.engaged) setMode(started.mode, false); },
    });
    document.dispatchEvent(new CustomEvent("earth:follow", { detail: { key, layerId } }));
  }

  function stopFollow({ quiet = false } = {}) {
    if (!follow) return;
    const { layerId, key } = follow;
    const flying = !follow.engaged;
    viewer.trackedEntity = undefined;
    scene.screenSpaceCameraController.enableInputs = true;
    viewer.entities.remove(follow.entity);
    viewer.entities.remove(follow.trail);
    for (const entity of follow.recordedTrails) viewer.entities.remove(entity);
    const item = byLayer.get(layerId)?.planes.get(key);
    if (item) item.billboard.show = true;
    follow = null;
    earth.setFlightImagery(false);
    briefFor = null;
    if (flying) viewer.camera.cancelFlight();
    pace();
    hud.hidden = true;
    instruments.hidden = true;
    navDisplay.hidden = true;
    document.body.classList.remove("is-following");
    if (!quiet) viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    document.dispatchEvent(new CustomEvent("earth:follow", { detail: null }));
  }

  // Cockpit camera and the panel's refresh.
  let hudAt = 0, trailAt = 0;
  scene.preRender.addEventListener(() => {
    if (!follow) return;
    const t = performance.now();
    if (t - trailAt > 1000) { trailAt = t; drawTrail(); }
    if (t - hudAt > 500) { hudAt = t; renderHud(); }
    if (follow.mode === "cockpit" && follow.engaged) {
      const here = now3();
      const track = Number.isFinite(follow.plane.track) ? follow.plane.track : 0;
      const [lon, lat] = travel(here[0], here[1], track, 26);
      const vs = verticalSpeed() ?? 0;
      let altitude = here[2] * exaggeration + 2.2;
      if (altitude < 5000) {
        const sample = Cesium.Cartographic.fromDegrees(lon, lat);
        let floor = earth.globe.getHeight(sample);
        if (earth.photoreal?.show || earth.cityMeshInView()) {
          const key = `${lon.toFixed(3)},${lat.toFixed(3)}`;
          if (follow.floor?.key !== key || t - follow.floor.time > 1200) {
            let meshHeight;
            if (scene.sampleHeightSupported) {
              try { meshHeight = scene.sampleHeight(sample, [follow.entity]); } catch { /* Terrain still supplies the floor. */ }
            }
            follow.floor = { key, time: t, height: meshHeight };
          }
          floor = Math.max(floor ?? -Infinity, follow.floor.height ?? -Infinity);
        }
        if (Number.isFinite(floor)) altitude = Math.max(altitude, floor + 12);
        else if (follow.plane.onGround) return;
      }
      viewer.camera.setView({
        destination: Cesium.Cartesian3.fromDegrees(lon, lat, altitude),
        orientation: { heading: track * RAD, pitch: Math.atan2((vs * FEET) / 60, Math.max(40, follow.plane.speed)) - 4 * RAD, roll: 0 },
      });
    }
    if (follow.engaged && follow.mode !== "free" && follow.plane.speed > 30 &&
        Number.isFinite(follow.plane.track) && t >= (follow.nextMapWarm ?? 0)) {
      follow.nextMapWarm = t + 4500;
      const camera = viewer.camera;
      const spot = camera.positionCartographic;
      const [lon, lat] = travel(spot.longitude / RAD, spot.latitude / RAD, follow.plane.track, follow.plane.speed * 15);
      const ahead = Cesium.Cartesian3.fromDegrees(lon, lat, spot.height);
      earth.prefetch.warmView(ahead, camera.heading, camera.pitch, { flight: true });
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && follow) stopFollow();
  });

  return {
    follow: startFollow,
    stop: stopFollow,
    get following() { return follow ? { key: follow.key, layerId: follow.layerId, mode: follow.mode } : null; },
    setMode,
    setExaggeration(value) { exaggeration = value; },
    setReplaying,
    get replaying() { return replaying; },
    // Where an aircraft is drawn now, for markers that sit on it.
    // Computed fresh each frame from the same motion as the drawn aircraft (the followed one included,
    // with its smoothing), so a ring on it never lags or wobbles.
    positionOf(key) {
      if (follow?.key === key) {
        const here = now3();
        if (here) return Cesium.Cartesian3.fromDegrees(here[0], here[1], here[2] * exaggeration);
      }
      for (const entry of byLayer.values()) {
        const item = entry.planes.get(key);
        if (!item) continue;
        const [lon, lat, alt] = positionAt(item.plane, performance.now());
        const [x, y, h] = shown(item.plane, lon, lat, alt, view.near);
        return Cesium.Cartesian3.fromDegrees(x, y, h);
      }
      return null;
    },
    // An aircraft's live state for the card's cockpit view: real position and height (not the lifted
    // far-view drawing), heading, climb angle and speed; null when it is not on the live map.
    flightOf(key) {
      for (const entry of byLayer.values()) {
        const item = entry.planes.get(key);
        if (!item) continue;
        const plane = item.plane;
        const [lon, lat, alt] = positionAt(plane, performance.now());
        const climb = ((Number.isFinite(plane.vs) ? plane.vs : 0) * FEET) / 60;
        return { lon, lat, alt, track: Number.isFinite(plane.track) ? plane.track : 0, speed: plane.speed,
                 pitch: Math.atan2(climb, Math.max(40, plane.speed)), onGround: plane.onGround };
      }
      return null;
    },
    findByKey(key) {
      for (const entry of byLayer.values()) { const item = entry.planes.get(key); if (item) return item.feature; }
      return null;
    },
    findByCallSign(text) {
      const wanted = text.trim().toUpperCase();
      for (const [layerId, entry] of byLayer) {
        for (const item of entry.planes.values()) {
          const p = item.feature.properties;
          if (String(p.title ?? "").trim().toUpperCase() === wanted || String(p.Registration ?? "").toUpperCase() === wanted
            || String(p["ICAO address"] ?? "").toUpperCase() === wanted) return { layerId, feature: item.feature };
        }
      }
      return null;
    },
  };
}
