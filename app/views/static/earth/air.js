// Aircraft at their real altitude: plane symbols turned to their track, moved forward between feed
// updates, and a flight view with a 3D aircraft (chase or cockpit camera,
// recorded flight path, and a telemetry panel).

import { ACCENT } from "./palette.js";
import { Cesium } from "./scene.js";
import * as icons from "./icons.js";
import { aircraftKind, modelUrl } from "./models.js";
import { aircraftSpec, loadFleetSet } from "./fleetset.js";
import { steadyLight } from "./modellight.js";
import { distanceKm, getJSON } from "./net.js";
import { frameTime, smoothRate } from "./motion.js";
import { detailRows, featureDetails, flightSummary } from "./feature-details.js";

export const AIR_LAYERS = new Set(["flights", "military-flights", "emergency-squawks", "sdr"]);
const KNOTS = 0.514444;
const FEET = 0.3048;
const R = 6371008.8;
const RAD = Math.PI / 180;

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
const lonLatOf = (v) => [Math.atan2(v[1], v[0]) / RAD, Math.atan2(v[2], Math.hypot(v[0], v[1])) / RAD];
// OpenSky's track keeps a waypoint at every turn of more than 2.5° or climb of 100 m, and at least one every
// 15 minutes in flight, so a straight cruise leaves minutes between fixes. Those gaps are joined: between
// two fixes the aircraft flew straight. Only a longer silence (it left receiver coverage) or a jump faster
// than any airliner breaks the line. Splitting at four minutes cut most cruising tracks into pieces.
export const TRACK_GAP_S = 18 * 60;
// Preserve actual fixes and real turns. A missing altitude takes the last one reported, so the fix still
// joins the line instead of opening a gap there.
export function flownLegs(rows, now) {
  const ordered = rows.filter((row) => Array.isArray(row) && row.length >= 4 &&
    row.slice(0, 3).every(Number.isFinite) && row[0] <= now &&
    Math.abs(row[1]) <= 180 && Math.abs(row[2]) <= 90)
    .sort((a, b) => a[0] - b[0]).slice(-1500);
  let height = ordered.find((row) => Number.isFinite(row[3]))?.[3] ?? 0;
  const legs = [];
  let leg = [];
  for (let row of ordered) {
    if (Number.isFinite(row[3])) height = row[3];
    else (row = row.slice())[3] = height;
    const last = leg.at(-1);
    if (last) {
      const elapsed = row[0] - last[0];
      if (elapsed < 1) continue;
      const distance = distanceKm({ lon: last[1], lat: last[2] }, { lon: row[1], lat: row[2] });
      if (elapsed > TRACK_GAP_S || distance > elapsed * 0.43 + 0.3) {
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

// The estimated route as [lon, lat, height, ...]: the great circle from the departure airport through the
// aircraft to the destination. It holds the aircraft's height and comes down only near the airports, over
// the first and last CLIMB_KM like a real climb and descent. Two legs sloping straight from sea level stayed
// so low for hundreds of kilometres that hills and plateaus hid stretches of them, breaking the line.
const CLIMB_KM = 220;
export function routeLine(from, here, to, height) {
  const out = [];
  const ease = (x) => Math.sin(Math.min(1, Math.max(0, x)) * Math.PI / 2);
  const leg = (a, b, airportFirst, first) => {
    const w = angle(a, b);
    const km = (w * R) / 1000;
    const steps = w < 1e-7 ? 1 : Math.max(2, Math.min(60, Math.ceil(km / 60)));
    const climb = Math.max(1e-3, Math.min(CLIMB_KM, km));
    for (let i = first ? 0 : 1; i <= steps; i++) {
      const f = i / steps;
      let v = b;
      if (w >= 1e-7 && i < steps) {
        const sa = Math.sin((1 - f) * w) / Math.sin(w), sb = Math.sin(f * w) / Math.sin(w);
        v = [a[0] * sa + b[0] * sb, a[1] * sa + b[1] * sb, a[2] * sa + b[2] * sb];
      } else if (i === 0) v = a;
      const fromAirport = (airportFirst ? f : 1 - f) * km;
      out.push(...lonLatOf(v), height * ease(fromAirport / climb));
    }
  };
  const u = unit(here[0], here[1]);
  leg(from, u, true, true);
  leg(u, to, false, false);
  return out;
}

export function fixIsBehind(fix, here, heading) {
  if (!Number.isFinite(heading)) return true;
  const east = (((fix[1] - here[0] + 540) % 360) - 180) * Math.cos(here[1] * RAD);
  const north = fix[2] - here[1];
  return east * Math.sin(heading * RAD) + north * Math.cos(heading * RAD) <= 0;
}

/**
 * The fixes of a leg that the aircraft has already passed, given where it is drawn (`here`). Those older than the
 * report it moves on from stay, whichever way it has turned since. Newer ones can lie ahead of it for a moment, and
 * so can recent ones when the report does not say when it was true (`since`).
 */
export function passedFixes(leg, here, plane) {
  let n = leg.length;
  while (n && leg[n - 1][0] >= plane.since && !fixIsBehind(leg[n - 1], here, plane.track)) n--;
  return n === leg.length ? leg : leg.slice(0, n);
}

/**
 * The recorded track with the aircraft's own reports (`reportedFix`) after it. A report without a time is filed under when
 * it was first seen. Where the track has a recent fix ahead of it, the report is the older of the two and would turn the
 * line back, so it is left out.
 */
export function joinReports(path, reports) {
  const older = (report) => report[5] < report[0] && path.some((fix) => fix[0] > report[5] && fix[0] <= report[0] &&
    !fixIsBehind(fix, [report[1], report[2]], report[4]));
  return [...path, ...reports.filter((report) => !older(report))];
}

/** Fixes as [lon, lat, height, ...] with points added on the great circle, so that long gaps do not cut into the Earth. */
export function trailLine(rows, spacing = 20) {
  const out = [];
  rows.forEach((row, i) => {
    const last = rows[i - 1];
    if (last) {
      const a = unit(last[1], last[2]), b = unit(row[1], row[2]), w = angle(a, b);
      const steps = Math.min(200, Math.ceil((w * R) / 1000 / spacing));
      for (let k = 1; k < steps; k++) {
        const f = k / steps, sa = Math.sin((1 - f) * w), sb = Math.sin(f * w);
        out.push(...lonLatOf(a.map((v, axis) => v * sa + b[axis] * sb)), last[3] + (row[3] - last[3]) * f);
      }
    }
    out.push(row[1], row[2], row[3]);
  });
  return out;
}

const UNTIMED_S = 120; // how old a report without a time may already be when it is first seen
const firstSeen = new WeakMap(); // features that do not say when their position was true (a local receiver's, for one)
/** An aircraft as reported. `at` is when it was there (at the earliest `since`); from then on it is moved along its course. */
export function planeFrom(feature, now = performance.now()) {
  const p = feature.properties;
  const [lon, lat] = feature.geometry.coordinates;
  const feet = Number(p["Barometric altitude (ft)"]);
  let route = null;
  if ([p._from_lon, p._from_lat, p._to_lon, p._to_lat].every(Number.isFinite)) {
    const from = unit(p._from_lon, p._from_lat), to = unit(p._to_lon, p._to_lat);
    const w = angle(from, to);
    if (w > 0.002) route = { from, to, w, km: (w * R) / 1000 };
  }
  if (!Number.isFinite(p._at) && !firstSeen.has(feature)) firstSeen.set(feature, Date.now() / 1000);
  const at = Number.isFinite(p._at) ? p._at : firstSeen.get(feature);
  return {
    route, at, since: Number.isFinite(p._at) ? at : at - UNTIMED_S,
    lon, lat,
    u: unit(lon, lat), // where it is on the unit sphere, for the cheap "can the camera see it" test
    alt: Number.isFinite(feet) ? Math.max(0, feet * FEET) : 0,
    onGround: p["Barometric altitude (ft)"] === "ground" || (Number.isFinite(feet) && feet <= 0),
    speed: (Number(p["Ground speed (kt)"]) || 0) * KNOTS,
    track: Number(p["Track (°)"]),
    vs: Number(p["Vertical rate (ft/min)"]),
    t0: now - Math.max(0, Date.now() / 1000 - at) * 1000,
  };
}

export const reportedFix = (plane) => [plane.at, plane.lon, plane.lat, plane.alt, plane.track, plane.since];

// A new report rarely lies exactly where the aircraft had been moved to. It glides from there to the new course over
// this long, wherever it is drawn: its symbol, its model and its line all ask here.
const EASE_MS = 2500;
const easeLeft = (plane, now) => {
  const x = plane.ease ? Math.min(1, Math.max(0, 1 - (now - plane.ease.at) / EASE_MS)) : 0;
  return x * x * (3 - 2 * x);
};
const turnOf = (degrees) => ((((degrees + 180) % 360) + 360) % 360) - 180;

/** Lets `plane` take over from `last`, an older report of the same aircraft, without a jump. */
export function easeFrom(last, plane, now) {
  const a = positionAt(last, now), b = positionAt(plane, now), dlon = turnOf(a[0] - b[0]), dlat = a[1] - b[1];
  if (Math.hypot(dlon * Math.cos(b[1] * RAD), dlat) * 111000 > 4000) return; // it was somewhere else: go there at once
  plane.ease = { at: now, dlon, dlat, dalt: a[2] - b[2], turn: turnOf(trackAt(last, now) - plane.track) || 0 };
}

/** Where the aircraft points at `now`, in degrees. */
export const trackAt = (plane, now) => (plane.ease ? plane.track + plane.ease.turn * easeLeft(plane, now) : plane.track);

export function positionAt(plane, now) {
  const seconds = Math.min(240, Math.max(0, (now - plane.t0) / 1000));
  let [lon, lat] = [plane.lon, plane.lat];
  if (plane.speed > 0 && Number.isFinite(plane.track)) [lon, lat] = travel(lon, lat, plane.track, plane.speed * seconds);
  const climb = Number.isFinite(plane.vs) ? ((plane.vs * FEET) / 60) * Math.min(seconds, 45) : 0;
  const k = easeLeft(plane, now);
  if (!k) return [lon, lat, Math.max(0, plane.alt + climb)];
  return [turnOf(lon + plane.ease.dlon * k), lat + plane.ease.dlat * k, Math.max(0, plane.alt + climb + plane.ease.dalt * k)];
}

const keyOf = (feature) => String(feature.properties["ICAO address"] ?? feature.properties.title ?? "");

const TYPE_LOOKUP_MS = 4000;
const TYPE_LOOKUP_BATCH = 40;
const TYPE_LOOKUP_RANGE_M = 1.5e6;

export function createAir(earth, layers, { api, say }) {
  const { viewer, scene } = earth;
  const byLayer = new Map(); // layerId → { collection, planes: Map key → { plane, billboard, feature } }
  let exaggeration = 1;
  let follow = null; // flight view state
  // The newest report of every aircraft, whichever feed or search brought it. Its symbol, a drawing of it, the
  // selection mark and flight view all move from this one, so they are always at the same place.
  const heard = new Map(); // key → plane
  function hear(feature, now = performance.now()) {
    const key = keyOf(feature), last = heard.get(key), plane = planeFrom(feature, now);
    if (last && plane.at <= last.at) return last;
    plane.route ??= last?.route ?? null;
    if (last) easeFrom(last, plane, frameTime());
    if (heard.size > 30000) for (const [old, { at }] of heard) if (plane.at - at > 600) heard.delete(old);
    heard.set(key, plane);
    for (const { planes, still } of byLayer.values()) { const item = !still && planes.get(key); if (item) item.plane = plane; }
    if (follow?.key === key) follow.update(feature, plane);
    return plane;
  }
  const governor = earth.governor;
  // --- Renderer for the aircraft layers --------------------------------------------------------
  layers.register({
    match: (layer) => AIR_LAYERS.has(layer.id),
    iconOnly: true,
    billboards: (st) => byLayer.get(st.layer.id)?.collection,
    render(st, features) {
      let entry = byLayer.get(st.layer.id);
      if (!entry) {
        entry = { collection: scene.primitives.add(new Cesium.BillboardCollection({ scene })), planes: new Map() };
        byLayer.set(st.layer.id, entry);
        entry.collection.show = !replaying;
      }
      entry.still = Boolean(st.pinned);
      const now = performance.now();
      const seen = new Set();
      const tint = st.layer.id === "flights" ? "#4fd1e8" : st.layer.color || "#4fd1e8";
      const redraw = (color) => (icons.hasGlyphs() ? icons.glyph("plane", color, 23) : icons.plane(color, 23));
      const image = redraw(tint);
      for (const feature of features) {
        if (feature.geometry?.type !== "Point") continue;
        const key = keyOf(feature);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const newest = hear(feature, now);
        // A pinned result describes a particular fix. Extrapolation could move it outside the search radius.
        const plane = st.pinned ? { ...planeFrom(feature, now), speed: 0, vs: 0 } : newest;
        const typed = learned.get(key);
        if (typed && !feature.properties.Type) Object.assign(feature.properties, typed);
        let item = entry.planes.get(key);
        if (!item) {
          const billboard = entry.collection.add({
            image, width: 23, height: 23,
            id: { layerId: st.layer.id, feature, kind: "aircraft", key },
            scaleByDistance: new Cesium.NearFarScalar(5e3, 1.1, 1.5e6, 0.36),
            // Out beyond the satellites the aircraft would only blanket the Earth.
            translucencyByDistance: new Cesium.NearFarScalar(3e7, 1, 4.5e7, 0),
            distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 4.5e7),
            disableDepthTestDistance: 2e5,
          });
          item = { billboard, plane, feature };
          entry.planes.set(key, item);
        } else if (item.billboard.image !== image.src) {
          item.billboard.image = image;
        }
        item.billboard._icon = { redraw, color: tint };
        item.plane = plane;
        item.feature = feature;
        item.billboard.show = follow?.key !== key || follow.layerId !== st.layer.id;
        item.billboard.id = { layerId: st.layer.id, feature, kind: "aircraft", key };
        place(item, now);
      }
      for (const [key, item] of entry.planes) {
        if (!seen.has(key)) { entry.collection.remove(item.billboard); entry.planes.delete(key); }
      }
      pace();
      governor.kick();
    },
    clear(st) {
      const entry = byLayer.get(st.layer.id);
      if (!entry) return;
      scene.primitives.remove(entry.collection);
      byLayer.delete(st.layer.id);
      if (follow && follow.layerId === st.layer.id) stopFollow();
      pace();
      moveAll(frameTime());
    },
  });

  const scratch = new Cesium.Cartesian3();
  const north = new Cesium.Cartesian3();
  function place(item, now) {
    const plane = item.plane;
    const [lon, lat, alt] = positionAt(plane, now);
    item.billboard.position = Cesium.Cartesian3.fromDegrees(lon, lat, alt * exaggeration, undefined, scratch);
    if (Number.isFinite(plane.track)) {
      const track = trackAt(plane, now);
      const sy = Math.sin(lat * RAD), cy = Math.cos(lat * RAD), sx = Math.sin(lon * RAD), cx = Math.cos(lon * RAD);
      north.x = -sy * cx; north.y = -sy * sx; north.z = cy;
      item.billboard.alignedAxis = north;
      // The reference plane points northeast before rotation.
      item.billboard.rotation = -track * RAD + (icons.hasGlyphs() ? Math.PI / 4 : 0);
    }
    item.lastPosition = true;
  }

  let selectedPath = [];
  let selectedTrackRequest = null;

  function clearSelectedPath() {
    selectedTrackRequest?.abort();
    selectedTrackRequest = null;
    for (const line of selectedPath) viewer.entities.remove(line);
    selectedPath = [];
    scene.requestRender();
  }

  function addSelectedPath(name, coordinates, livePositions) {
    selectedPath.push(viewer.entities.add({
      name, show: !replaying && !follow,
      polyline: {
        positions: livePositions ?? Cesium.Cartesian3.fromDegreesArrayHeights(coordinates),
        // A slim solid line: three pixels with a dark outline read heavier than the aircraft it follows.
        width: 2,
        material: Cesium.Color.fromCssColorString(ACCENT).withAlpha(0.92),
      },
    }));
    scene.requestRender();
  }

  // The airport-to-airport great circle as [lon, lat, height, ...], lifted into an arc whose top is `lift` of its
  // full height; null when the route is unknown.
  function routeArc(feature, lift = 1) {
    const { route } = planeFrom(feature);
    if (!route || route.w >= Math.PI - 1e-6) return null;
    const { from, to, w, km } = route;
    const steps = Math.max(12, Math.min(80, Math.ceil(km / 150)));
    const peak = 1000 * lift * Math.min(1600, 40 + 0.16 * km);
    const coordinates = [];
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const a = Math.sin((1 - f) * w), b = Math.sin(f * w);
      coordinates.push(...lonLatOf(from.map((v, axis) => v * a + to[axis] * b)), peak * Math.sin(Math.PI * f));
    }
    return coordinates;
  }

  // Thin routes for the flights a request found ("flights from the USA to India"), until its results close.
  const MAX_ROUTES = 120;
  const foundRoutes = new Cesium.CustomDataSource("found-flight-routes");
  void viewer.dataSources.add(foundRoutes);
  function clearRoutes() {
    if (!foundRoutes.entities.values.length) return;
    foundRoutes.entities.removeAll();
    scene.requestRender();
  }
  function showRoutes(features) {
    clearRoutes();
    const color = Cesium.Color.fromCssColorString(ACCENT).withAlpha(features.length > 25 ? 0.28 : 0.6);
    const drawn = new Set();
    for (const feature of features) {
      const pair = `${feature.properties._from_code}-${feature.properties._to_code}`;
      if (drawn.has(pair) || drawn.size >= MAX_ROUTES) continue;
      const coordinates = routeArc(feature, 0.02); // close to the ground, so the aircraft sit on their line
      if (!coordinates) continue;
      drawn.add(pair);
      foundRoutes.entities.add({ polyline: { positions: Cesium.Cartesian3.fromDegreesArrayHeights(coordinates), width: 1.5, material: color, arcType: Cesium.ArcType.NONE } });
    }
    updateSelectedPathVisibility();
    scene.requestRender();
  }
  document.addEventListener("earth:results", clearRoutes);

  /** `spot` says where a plane is that a connected app drew and no layer shows. */
  async function showSelectedPath(feature, layerId, spot = null) {
    clearSelectedPath();
    // The airports describe an estimate, not a track. Join two geodesic
    // legs at the actual moving symbol, including its displayed altitude.
    const p = feature.properties;
    const key = keyOf(feature);
    const planeNow = () => {
      const item = byLayer.get(layerId)?.planes.get(key), drawn = !item && spot?.();
      return item ? positionAt(item.plane, frameTime()) : drawn ? [drawn.lon, drawn.lat, (drawn.height || 0) / exaggeration] : null;
    };
    if (planeFrom(feature).route) {
      const from = unit(p._from_lon, p._from_lat);
      const to = unit(p._to_lon, p._to_lat);
      const positions = new Cesium.CallbackProperty(() => {
        const here = planeNow();
        if (!here) return [];
        return Cesium.Cartesian3.fromDegreesArrayHeights(routeLine(from, here, to, here[2] * exaggeration));
      }, false);
      addSelectedPath("Estimated flight route", null, positions);
      return;
    }
    // Without both airports, show the reported flight track if available.
    const hex = String(feature.properties["ICAO address"] ?? "").toLowerCase();
    if (!/^[0-9a-f]{6}$/.test(hex)) return;
    const request = new AbortController();
    selectedTrackRequest = request;
    try {
      const data = await getJSON(`${api}/aircraft/${hex}/track`, { signal: request.signal });
      if (selectedTrackRequest !== request) return;
      const now = Date.now() / 1000;
      const legs = flownLegs(data.path ?? [], now);
      legs.forEach((leg, index) => {
        const coordinates = leg.flatMap((row) => [row[1], row[2], row[3] * exaggeration]);
        const fix = leg.at(-1);
        // The newest fix can be up to 15 minutes old: carry the last leg on to the moving aircraft, so the
        // line meets it instead of stopping short. A fix the aircraft is not yet past is left as it is.
        if (index === legs.length - 1 && now - fix[0] <= TRACK_GAP_S) {
          const base = Cesium.Cartesian3.fromDegreesArrayHeights(coordinates);
          const positions = new Cesium.CallbackProperty(() => {
            const here = planeNow();
            if (!here) return base;
            const plane = byLayer.get(layerId)?.planes.get(key)?.plane ?? heard.get(key);
            const passed = plane ? passedFixes(leg, here, plane).length : base.length;
            return [...base.slice(0, passed), Cesium.Cartesian3.fromDegrees(here[0], here[1], here[2] * exaggeration)];
          }, false);
          if (base.length > 1 || planeNow()) addSelectedPath("Reported flight track", null, positions);
        } else if (leg.length > 1) {
          addSelectedPath("Reported flight track", coordinates);
        }
      });
    } catch { /* The icon still shows when the track feed is unavailable. */ }
  }

  function updateSelectedPathVisibility() {
    for (const line of selectedPath) line.show = !replaying && !follow;
    foundRoutes.show = !replaying && !follow;
  }

  // While the world clock replays recorded traffic (history.js), the live aircraft step aside.
  let replaying = false;
  function setReplaying(on) {
    replaying = on;
    updateSelectedPathVisibility();
    for (const entry of byLayer.values()) entry.collection.show = !on;
    scene.requestRender();
  }

  // The part of the globe the camera can see, as a cone around the point below it: past the horizon by a
  // margin for an aircraft's own height and a few minutes of flight (4.5°, at least 500 km, so nothing
  // within the 200 km where icons skip depth testing is ever left behind). Null for a hemispheric view.
  function visibleCone() {
    const c = viewer.camera.positionCartographic;
    const h = Math.max(1, c.height);
    const margin = 4.5;
    const limit = Math.acos(R / (R + h)) / RAD + margin;
    if (limit >= 100) return null;
    return { u: unit(c.longitude / RAD, c.latitude / RAD), cos: Math.cos(limit * RAD) };
  }

  // Far aircraft are moved a few times a second. Those near the camera are moved in every frame: seen from an aircraft
  // that is being followed, or close up, one that waited for its turn would jump, and its name with it.
  const NEAR = 1e5; // m
  let nearby = [];
  let quickest = 0; // pixels a second of the aircraft that crosses the screen fastest
  function moveAll(now) {
    nearby = [];
    quickest = 0;
    if (earth.cameraHeight() > 4e7 || replaying) return;
    // Only aircraft the camera can see are moved: the rest are below the horizon, and placing thousands of
    // them several times a second was most of the page's CPU time with the camera still.
    const seen = visibleCone();
    const { positionWC: eye, directionWC: ahead, frustum } = viewer.camera;
    const pixels = scene.canvas.clientHeight / (2 * Math.tan((frustum.fovy ?? 1) / 2));
    for (const entry of byLayer.values()) {
      for (const item of entry.planes.values()) {
        const u = item.plane.u;
        if (seen && u && u[0] * seen.u[0] + u[1] * seen.u[1] + u[2] * seen.u[2] < seen.cos && item.lastPosition) continue;
        place(item, now);
        const x = scratch.x - eye.x, y = scratch.y - eye.y, z = scratch.z - eye.z, distance = Math.hypot(x, y, z);
        if (distance > NEAR) continue;
        nearby.push(item);
        if (x * ahead.x + y * ahead.y + z * ahead.z > 0) quickest = Math.max(quickest, (item.plane.speed / Math.max(100, distance)) * pixels);
      }
    }
    pace();
  }

  // How often aircraft need to move to look smooth from here: a few times a second from orbit, more
  // up close, every frame while following one. The render governor draws at that pace.
  let interval = 250;
  function pace() {
    if (!byLayer.size && !follow) { governor.release("air"); return; }
    const height = earth.cameraHeight();
    const fps = follow ? 60 : smoothRate(quickest, height > 5e6 ? 3 : height > 1e6 ? 5 : height > 1.5e5 ? 10 : 24, earth.budget.tier === "low" ? 30 : 60);
    interval = 1000 / Math.min(fps, 30);
    governor.hold("air", fps);
  }
  viewer.camera.changed.addEventListener(pace);

  // --- Aircraft types -------------------------------------------------------------------------
  // Look up the nearest aircraft's missing type and registration within the server's budget.
  // The details card and Flight View reuse what was learned.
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
      const typed = { Type: found.type, ...(found.registration ? { Registration: found.registration } : {}), ...(found.version ? { _version: found.version } : {}) };
      learned.set(key, typed);
      for (const entry of byLayer.values()) {
        const item = entry.planes.get(key);
        if (!item) continue;
        Object.assign(item.feature.properties, typed);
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

  let lastMove = 0;
  scene.preUpdate.addEventListener(() => {
    if (!byLayer.size) return;
    const now = performance.now();
    if (now - lastMove >= interval - 4) { lastMove = now; moveAll(frameTime()); }
    else if (!replaying) for (const item of nearby) place(item, frameTime());
  });

  // --- Flight view -----------------------------------------------------------------------------
  const hud = document.createElement("section");
  hud.className = "flight-hud";
  hud.hidden = true;
  hud.setAttribute("aria-label", "Flight telemetry");
  hud.innerHTML = `
    <header><span class="kicker">Flight view</span>
      <div class="flight-hud-modes" role="group" aria-label="Camera">
        <button data-control="flight.view" type="button" data-mode="chase" aria-pressed="true">Chase</button>
        <button data-control="flight.view" type="button" data-mode="cockpit" aria-pressed="false">Cockpit</button>
        <button data-control="flight.view" type="button" data-mode="free" aria-pressed="false">Free</button>
      </div>
      <button data-control="flight.leave" type="button" class="icon-button box-close flight-hud-close" aria-label="Leave flight view">×</button></header>
    <h2 class="flight-hud-title"></h2>
    <dl class="props flight-summary"></dl>
    <details class="feature-disclosure flight-tracking"><summary data-control="flight.details">Tracking details</summary>
    <dl class="flight-hud-stats">
      <div><dt>Altitude</dt><dd data-k="alt"></dd></div>
      <div><dt>Ground speed</dt><dd data-k="gs"></dd></div>
      <div><dt>Vertical speed</dt><dd data-k="vs"></dd></div>
      <div><dt>Heading</dt><dd data-k="hdg"></dd></div>
    </dl>
    <figure class="flight-hud-chart"><figcaption>Altitude · reported fixes</figcaption>
      <svg viewBox="0 0 320 110" preserveAspectRatio="none" aria-hidden="true"></svg>
      <div class="flight-hud-axis"></div></figure></details>
    <details class="feature-disclosure flight-extra"><summary data-control="flight.details">More details</summary><div></div></details>
    <details class="feature-disclosure flight-registration"><summary data-control="flight.details">Registration details</summary><div></div></details>`;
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
    if (navDisplay.hidden) { navDisplay.style.left = ""; return; }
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
    // The tracked camera, model callbacks and reticle must sample one frame time.
    return positionAt(follow.plane, frameTime());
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
    const legs = follow.track ??= flownLegs(joinReports(follow.path ?? [], follow.live), now);
    const newest = passedFixes(legs.at(-1) ?? [], here, follow.plane);
    follow.lastTrailFix = newest.at(-1);
    const drawn = [...legs.slice(0, -1), newest].filter((leg) => leg.length > 1);
    const signature = `${follow.trackRevision}/${newest.length}/${exaggeration}`;
    if (signature === follow.trailSignature) return;
    follow.trailSignature = signature;
    // Lines made as entities are built in a worker: at every report the old one was gone before the new one was there.
    follow.recorded.removeAll();
    for (const leg of drawn) {
      follow.recorded.add({
        positions: lifted(trailLine(leg)), width: 2.5,
        material: Cesium.Material.fromType("Color", { color: trailColor.withAlpha(0.64) }),
      });
    }
  }
  const lifted = (line) => Cesium.Cartesian3.fromDegreesArrayHeights(line.map((value, i) => (i % 3 === 2 ? value * exaggeration : value)));

  // From the last fix it has passed to the tail of the aircraft, so that the line always ends at it.
  function livePositions() {
    const last = follow?.lastTrailFix;
    if (!last || Date.now() / 1000 - last[0] > TRACK_GAP_S) return [];
    const here = now3(), { plane } = follow;
    const [lon, lat] = Number.isFinite(plane.track) ? travel(here[0], here[1], trackAt(plane, frameTime()) + 180, 34) : here;
    if (last[0] >= plane.since && !fixIsBehind(last, [lon, lat], plane.track)) return []; // the tail is not past it yet
    return lifted(trailLine([last, [0, lon, lat, here[2]]]));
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
    follow.recorded.show = mode !== "cockpit";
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
      key, hex, layerId, feature, plane: hear(feature), path: null, live: [], recorded: scene.primitives.add(new Cesium.PolylineCollection()),
      track: null, trackRevision: 0, mode, engaged: false,
      update(next, plane) {
        follow.feature = next;
        follow.plane = plane;
        follow.live.push(reportedFix(plane));
        if (follow.live.length > 1500) follow.live.shift();
        follow.track = null;
        follow.trackRevision++;
        drawTrail();
      },
    };
    updateSelectedPathVisibility();
    earth.setFlightImagery(mode !== "free");
    follow.live.push(reportedFix(follow.plane));
    const position = new Cesium.CallbackPositionProperty(() => {
      const here = now3();
      return here ? Cesium.Cartesian3.fromDegrees(here[0], here[1], here[2] * exaggeration) : undefined;
    }, false);
    const fp = feature.properties ?? {};
    const kind = aircraftKind(fp.Type, fp.Category);
    let followFleet = aircraftSpec(fp.Type, fp.Category, fp.Callsign ?? fp.title, kind, fp._version);
    const orientation = new Cesium.CallbackProperty(() => {
      const here = now3();
      if (!here) return undefined;
      const vs = verticalSpeed() ?? 0;
      const pitch = Math.atan2((vs * FEET) / 60, Math.max(40, follow.plane.speed));
      const hpr = new Cesium.HeadingPitchRoll((Number.isFinite(follow.plane.track) ? trackAt(follow.plane, frameTime()) : 0) * RAD + (followFleet?.headingOffset ?? 0), pitch, 0);
      return Cesium.Transforms.headingPitchRollQuaternion(Cesium.Cartesian3.fromDegrees(here[0], here[1], here[2] * exaggeration), hpr);
    }, false);
    follow.entity = viewer.entities.add({
      position, orientation,
      model: { uri: followFleet?.url ?? modelUrl(kind), scale: followFleet?.scale ?? 1, minimumPixelSize: 72, maximumScale: 200, ...steadyLight() },
    });
    follow.recorded.show = mode !== "cockpit";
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
    void keepHearing(follow);
    follow.hearing = setInterval(keepHearing, 20000, follow);
    // Fly in close first, then lock on.
    const here = now3();
    const track = Number.isFinite(follow.plane.track) ? follow.plane.track : 0;
    const started = follow;
    if (!followFleet) void loadFleetSet().then(() => {
      if (follow !== started) return;
      followFleet = aircraftSpec(fp.Type, fp.Category, fp.Callsign ?? fp.title, kind, fp._version);
      if (!followFleet) return;
      started.entity.model.uri = followFleet.url;
      started.entity.model.scale = followFleet.scale;
      scene.requestRender();
    });
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(here[0], here[1], here[2] * exaggeration), 30), {
      offset: new Cesium.HeadingPitchRange(track * RAD, -12 * RAD, 600),
      duration: 2.4,
      complete: () => { if (follow === started && !started.engaged) setMode(started.mode, false); },
      cancel: () => { if (follow === started && !started.engaged) setMode(started.mode, false); },
    });
    document.dispatchEvent(new CustomEvent("earth:follow", { detail: { key, layerId } }));
  }

  /** New reports of the followed aircraft while no layer brings them: it was drawn by a connected app, or is a found result. */
  async function keepHearing(ride) {
    const entry = byLayer.get(ride.layerId);
    if (follow !== ride || document.hidden || (entry && !entry.still && entry.planes.has(ride.key))) return;
    try {
      const { lon, lat } = ride.plane; // whole degrees, so that the server can answer from what it has
      const found = await getJSON(`${api}/capabilities/query_layer`, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(19000),
        body: JSON.stringify({ layer: ride.layerId, ids: [ride.hex], raw: true, map_selection: true, lat: Math.round(lat), lon: Math.round(lon) }) });
      const next = found.features?.[0];
      if (follow === ride && next?.geometry?.type === "Point") hear(next);
    } catch { /* it goes on along its course until the next try */ }
  }

  function stopFollow({ quiet = false } = {}) {
    if (!follow) return;
    const { layerId, key } = follow;
    const flying = !follow.engaged;
    clearInterval(follow.hearing);
    viewer.trackedEntity = undefined;
    scene.screenSpaceCameraController.enableInputs = true;
    viewer.entities.remove(follow.entity);
    viewer.entities.remove(follow.trail);
    scene.primitives.remove(follow.recorded);
    const item = byLayer.get(layerId)?.planes.get(key);
    if (item) item.billboard.show = true;
    follow = null;
    updateSelectedPathVisibility();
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
      const track = Number.isFinite(follow.plane.track) ? trackAt(follow.plane, frameTime()) : 0;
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
    showSelectedPath,
    clearSelectedPath,
    showRoutes,
    stop: stopFollow,
    get following() { return follow ? { key: follow.key, layerId: follow.layerId, mode: follow.mode } : null; },
    setMode,
    setExaggeration(value) { exaggeration = value; },
    setReplaying,
    get replaying() { return replaying; },
    // The ring follows the drawn icon. Other callers may need a fresh position
    // even for off-screen aircraft skipped by moveAll.
    /** Where an aircraft that is not drawn is now, from its last report: { lon, lat, height } at any later moment. */
    reckon(feature) {
      const key = keyOf(feature), plane = hear(feature);
      return () => { const [lon, lat, height] = follow?.key === key ? now3() : positionAt(heard.get(key) ?? plane, frameTime()); return { lon, lat, height }; };
    },
    positionOf(key, drawSelection = false, layerId) {
      if (follow?.key === key) {
        const here = now3();
        if (here) return Cesium.Cartesian3.fromDegrees(here[0], here[1], here[2] * exaggeration);
      }
      for (const entry of byLayer.values()) {
        const item = entry.planes.get(key);
        if (!item) continue;
        if (layerId && entry !== byLayer.get(layerId)) continue;
        if (drawSelection) {
          place(item, frameTime());
          return item.billboard.position;
        }
        const [lon, lat, alt] = positionAt(item.plane, frameTime());
        return Cesium.Cartesian3.fromDegrees(lon, lat, alt * exaggeration);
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
        const [lon, lat, alt] = positionAt(plane, frameTime());
        const climb = ((Number.isFinite(plane.vs) ? plane.vs : 0) * FEET) / 60;
        return { lon, lat, alt, track: Number.isFinite(plane.track) ? trackAt(plane, frameTime()) : 0, speed: plane.speed,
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
