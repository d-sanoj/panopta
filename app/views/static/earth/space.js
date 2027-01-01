// Satellites at their real altitude, moving between the server's predicted positions, coloured by
// orbit regime; the selected one gets its orbit drawn in space and its ground track on the Earth.

import { Cesium } from "./scene.js";
import * as icons from "./icons.js";
import { LinePrimitive } from "./sky.js";
import { getJSON } from "./net.js";
import { frameDate, frameTime, smoothRate } from "./motion.js";
import { orbitPath } from "./orbit-path.js";
import { detailRows, detailSection, featureDetails } from "./feature-details.js";
import { viewStrips, stripOutlines } from "./swath.js";
import { modelUrl, SATELLITES } from "./boxmodels.js";
import { spacecraftModel } from "./spacecraft.js";
import { holdOffset, LET_GO_BEYOND, MAX_DISTANCE, MODEL_WITHIN, modelPixels, zoomedDistance } from "./reach.js";

const RAD = Math.PI / 180;

const unit = (lon, lat) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)];
function slerp(a, b, f) {
  const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  const w = Math.acos(dot);
  if (w < 1e-9) return a;
  const s = Math.sin(w), wa = Math.sin((1 - f) * w) / s, wb = Math.sin(f * w) / s;
  return [a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb];
}
const toLonLat = (v) => [Math.atan2(v[1], v[0]) / RAD, Math.atan2(v[2], Math.hypot(v[0], v[1])) / RAD];

// Low orbit cyan, medium (navigation) green, geostationary amber, beyond violet.
export function regimeColor(km) {
  return km < 2000 ? "#7be5fb" : km < 30000 ? "#8ff0a4" : km < 40000 ? "#ffc56b" : "#c79bff";
}

export function createSpace(earth, layers, { api, say = () => {} }) {
  const { viewer, scene } = earth;
  const byLayer = new Map();
  // The world clock's time when it is not now (null: live). Positions then come from the server's
  // SGP4 at that time (/satellites/positions) instead of the live snapshot.
  let worldTime = null;
  let worldStarted = 0;
  let worldRate = 0;
  const clockNow = () => (worldTime == null ? frameDate() : worldTime + (frameTime() - worldStarted) * worldRate);
  let orbit = null;
  let orbitRequest = null;
  let riding = null;
  const orbitalPanel = document.createElement("section");
  orbitalPanel.className = "flight-hud";
  orbitalPanel.hidden = true;
  orbitalPanel.innerHTML = `<header><p class="kicker">Orbital view</p>
    <button data-control="orbit.leave" type="button" class="icon-button box-close" aria-label="Leave orbital view">×</button></header>
    <h2 class="flight-hud-title"></h2>
    <div class="actions"><button data-control="orbit.view" type="button" class="button" data-view="orbit">Orbit</button>
    <button data-control="orbit.view" type="button" class="button" data-view="ground">Look down</button></div>`;
  document.querySelector("#panels").append(orbitalPanel);
  const orbitalReadout = document.createElement("p");
  orbitalReadout.className = "flight-hud-route";
  const orbitalTracking = detailSection("Tracking details", orbitalReadout);
  const orbitalExtra = detailSection("More details", detailRows([]));
  const orbitalRegistration = detailSection("Registration details", detailRows([]));
  orbitalPanel.append(orbitalTracking, orbitalExtra, orbitalRegistration);
  // Only the selection has a line to its ground point.
  const stems = scene.primitives.add(new LinePrimitive({ radius: 6e7 }));
  const lightStem = [235, 248, 255];
  const darkStem = [44, 50, 68];
  const governor = earth.governor;
  let quickest = 0; // pixels a second of the satellite that crosses the screen fastest
  function pace() {
    if (!byLayer.size) { governor.release("space"); return; }
    const height = earth.cameraHeight();
    governor.hold("space", smoothRate(quickest, height > 1e7 ? 2 : height > 2e6 ? 5 : 12, earth.budget.tier === "low" ? 30 : 60));
  }
  viewer.camera.changed.addEventListener(pace);

  const satelliteOwners = new Map();
  // A docked ship and its station stand at one point, where their icons and names would cover each other. The station's
  // stays, and its card leads to the ships.
  const atStation = (item) => { const at = item.feature.properties._docked_at; return at != null && satelliteOwners.has(String(at)); };
  function syncVisibility() {
    // Prefer the ISS and named classes when the overview feed carries the same NORAD object.
    const priority = (id) => id === "iss" ? 0 : id === "satellites" ? 2 : 1;
    const ordered = [...byLayer].sort(([a], [b]) => priority(a) - priority(b) || a.localeCompare(b));
    satelliteOwners.clear();
    for (const [layerId, entry] of ordered) {
      for (const item of entry.items) {
        const id = item.feature.properties["NORAD ID"];
        const key = id == null ? null : String(id);
        item.duplicate = key !== null && satelliteOwners.has(key);
        if (key !== null && !item.duplicate) satelliteOwners.set(key, { item, layerId });
      }
    }
    for (const [, entry] of ordered) {
      for (const item of entry.items) item.billboard.show = !item.duplicate && !item.docked && !atStation(item) && !(shownSat?.model && shownSat.item === item);
    }
  }

  layers.register({
    iconOnly: true,
    match: (_layer, features) => features.some((feature) => Number.isFinite(Number(feature.properties?.["Altitude (km)"]))),
    billboards: (st) => byLayer.get(st.layer.id)?.collection,
    render(st, features) {
      let entry = byLayer.get(st.layer.id);
      if (entry) scene.primitives.remove(entry.collection);
      entry = { collection: scene.primitives.add(new Cesium.BillboardCollection({ scene })), items: [], byFeature: new Map(), byNorad: new Map() };
      byLayer.set(st.layer.id, entry);
      const tint = st.layer.id === "satellites" ? "#e599f7" : st.layer.id === "iss" ? "#e2e8f0" : st.layer.color || "#e599f7";
      const redraw = (color) => (icons.hasGlyphs() ? icons.glyph("satellite", color, 24) : icons.satellite(color, 24));
      const image = redraw(tint);
      for (const feature of features) {
        if (feature.geometry?.type !== "Point") continue;
        const p = feature.properties;
        const item = { feature, norad: p["NORAD ID"] ?? null, ...track(feature) };
        item.now = [item.lon, item.lat, item.alt];
        const big = p["NORAD ID"] === 25544 || st.layer.id === "iss";
        item.billboard = entry.collection.add({
          image, width: 24, height: 24,
          scale: big ? 1.3 : 1,
          id: { layerId: st.layer.id, feature, kind: "satellite" },
          // Shrink with distance so that, zoomed out to the whole sky, thousands of them don't bury the Earth.
          scaleByDistance: big ? new Cesium.NearFarScalar(1e5, 1.4, 1.5e8, 0.6) : new Cesium.NearFarScalar(1e5, 1, 1.2e8, 0.40),
          translucencyByDistance: features.length > 3000 ? new Cesium.NearFarScalar(3e7, 1, 1.5e8, 0.55) : undefined,
        });
        item.billboard._icon = { redraw, color: tint };
        entry.items.push(item);
        entry.byFeature.set(feature, item);
        if (p["NORAD ID"] != null) entry.byNorad.set(p["NORAD ID"], item);
      }
      syncVisibility();
      moveAll();
      pace();
      if (worldTime != null) fetchAt(st.layer.id, entry);
    },
    clear(st) {
      const entry = byLayer.get(st.layer.id);
      if (entry) scene.primitives.remove(entry.collection);
      byLayer.delete(st.layer.id);
      syncVisibility();
      moveAll();
      pace();
    },
  });

  const scratch = new Cesium.Cartesian3(), foot = new Cesium.Cartesian3();
  const ground = new Cesium.Cartographic();
  const horizon = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84);
  const screenFoot = new Cesium.Cartesian2();
  const subpoint = document.createElement("span");
  subpoint.className = "satellite-subpoint";
  subpoint.setAttribute("aria-hidden", "true");
  viewer.container.append(subpoint);
  // Project the line endpoint with the final ride camera. The marker stays
  // whole even when the terrain cuts across its screen-space footprint.
  scene.postRender.addEventListener(() => {
    if (!stems.show) return;
    horizon.cameraPosition = viewer.camera.positionWC;
    const surface = ground.height < 0
      ? Cesium.Cartesian3.fromRadians(ground.longitude, ground.latitude, 0, undefined, scratch) : foot;
    const point = horizon.isPointVisible(surface) &&
      Cesium.SceneTransforms.worldToWindowCoordinates(scene, foot, screenFoot);
    const ridingOffscreen = riding && (!point || point.y > scene.canvas.clientHeight - 88);
    subpoint.classList.toggle("is-below", Boolean(ridingOffscreen));
    const visible = Boolean(point || ridingOffscreen);
    if (subpoint.hidden === visible) subpoint.hidden = !visible;
    if (!visible) return;
    // A close orbit looks toward the horizon. Point down the altitude line
    // above the navigation dock instead of inventing a surface location.
    const x = ridingOffscreen ? scene.canvas.clientWidth / 2 : point.x;
    const y = ridingOffscreen ? scene.canvas.clientHeight - 88 : point.y;
    subpoint.style.transform = `translate3d(${x}px,${y}px,0) translate(-50%,-50%)`;
  });

  function markAltitude(position) {
    stems.show = Boolean(position);
    if (!position) {
      subpoint.hidden = true;
      return;
    }
    Cesium.Cartographic.fromCartesian(position, undefined, ground);
    ground.height = scene.globe.getHeight(ground) ?? 0;
    stems.reach(Math.max(6e7, Cesium.Cartesian3.magnitude(position))); // the James Webb telescope is 1.7 million km away
    Cesium.Cartesian3.fromRadians(ground.longitude, ground.latitude, ground.height, undefined, foot);
    stems.buffer.reset();
    stems.buffer.segment(foot, position, earth.basemapId === "osm" ? darkStem : lightStem, 115, 115);
    stems.commit();
  }
  markAltitude(null);

  const spotAt = new Cesium.Cartographic();
  // The satellite whose orbit is drawn stands on that line, not on the simpler path of all the others.
  const lineOf = (item) => (course && item.norad !== null && item.norad === course.norad ? course.path : null);
  function at(item, wall, out, line = lineOf(item)) {
    if (line?.at(wall, out)) {
      Cesium.Cartographic.fromCartesian(out, undefined, spotAt);
      return { lon: spotAt.longitude / RAD, lat: spotAt.latitude / RAD, alt: spotAt.height, position: out };
    }
    const { lon, lat, alt } = along(item, wall);
    return { lon, lat, alt, position: Cesium.Cartesian3.fromDegrees(lon, lat, alt, undefined, out) };
  }
  function along(item, wall) {
    let lon = item.lon, lat = item.lat, alt = item.alt;
    if (item.start) {
      // Past the server's two predictions the path is extrapolated along the same great circle.
      const f = Math.max(-8, Math.min(6, (wall - item.t0) / item.span));
      [lon, lat] = toLonLat(slerp(item.start, item.end, f));
      alt = item.alt + (item.endAlt - item.alt) * Math.max(-1, Math.min(1, f));
    }
    return { lon, lat, alt };
  }
  function track(feature) {
    const p = feature.properties, [lon, lat] = feature.geometry.coordinates, item = { lon, lat, alt: Number(p["Altitude (km)"]) * 1000 };
    if (Number.isFinite(p._next_lon) && Number.isFinite(p._time)) Object.assign(item, { start: unit(lon, lat), end: unit(p._next_lon, p._next_lat), endAlt: p._next_alt_km * 1000, t0: p._time * 1000, span: p._next_seconds * 1000 });
    return item;
  }

  // Ask the server where every satellite of a layer is at the world time, and move the items there.
  const inFlight = new Map();
  async function fetchAt(layerId, entry) {
    if (inFlight.get(layerId)) { inFlight.set(layerId, "again"); return; }
    inFlight.set(layerId, true);
    try {
      const t = clockNow() / 1000;
      const params = new URLSearchParams({ layer: layerId, t: t.toFixed(1), ahead: "60" });
      if (!/^sat-/.test(layerId)) params.set("ids", [...entry.byNorad.keys()].slice(0, 2000).join(","));
      const data = await getJSON(`${api}/satellites/positions?${params}`);
      if (byLayer.get(layerId) !== entry) return;
      data.ids.forEach((id, i) => {
        const item = entry.byNorad.get(id);
        if (!item) return;
        const [lon, lat, alt] = data.now.slice(i * 3, i * 3 + 3);
        const [nlon, nlat, nalt] = data.next.slice(i * 3, i * 3 + 3);
        Object.assign(item, { lon, lat, alt: alt * 1000, start: unit(lon, lat), end: unit(nlon, nlat), endAlt: nalt * 1000,
          t0: data.time * 1000, span: data.ahead * 1000 });
      });
      moveAll();
      scene.requestRender();
    } catch (error) {
      console.warn("Satellite positions at the world time failed", layerId, error);
    } finally {
      const again = inFlight.get(layerId) === "again";
      inFlight.delete(layerId);
      if (again && worldTime != null) fetchAt(layerId, entry);
    }
  }

  /** Follow the world clock: `time` in ms (null for live) running at `rate` world ms per real ms. */
  function atTime(time, rate = 0) {
    const wasShifted = worldTime != null;
    worldTime = time;
    worldStarted = frameTime();
    worldRate = rate;
    if (riding) riding.position = null;
    if (time == null) {
      // Back to now: the next live refresh replaces these, and until then positions run from now.
      if (wasShifted) for (const [layerId, entry] of byLayer) { worldTime = Date.now(); fetchAt(layerId, entry); worldTime = null; }
      moveAll();
      return;
    }
    for (const [layerId, entry] of byLayer) fetchAt(layerId, entry);
    moveAll();
  }

  function move(item, wall) {
    const here = at(item, wall, scratch);
    item.billboard.position = here.position;
    item.now[0] = here.lon;
    item.now[1] = here.lat;
    item.now[2] = here.alt;
  }
  // Far satellites are moved eleven times a second, which nobody sees. The near ones are moved in every frame: riding
  // along, the camera moves in every frame too, and one that waited for its turn would jump 700 metres back and forth.
  const NEAR = 1.2e6, SPEED = 7600; // m, m/s
  let nearby = [];
  function moveAll() {
    const wall = clockNow(), { positionWC: eye, directionWC: ahead, frustum } = viewer.camera;
    const pixels = scene.canvas.clientHeight / (2 * Math.tan((frustum.fovy ?? 1) / 2));
    nearby = [];
    let closest = Infinity;
    for (const entry of byLayer.values()) {
      for (const item of entry.items) {
        if (item.duplicate) continue;
        move(item, wall);
        const x = scratch.x - eye.x, y = scratch.y - eye.y, z = scratch.z - eye.z, distance = Math.hypot(x, y, z);
        if (distance > NEAR) continue;
        nearby.push(item);
        if (distance < closest && x * ahead.x + y * ahead.y + z * ahead.z > 0) closest = distance;
      }
    }
    const was = quickest;
    quickest = (SPEED / closest) * pixels;
    if (was !== quickest) pace();
  }

  let last = 0;
  scene.preUpdate.addEventListener(() => {
    if (!byLayer.size) return;
    const t = performance.now();
    if (t - last >= 90) { last = t; moveAll(); return; }
    const wall = clockNow();
    for (const item of nearby) move(item, wall);
  });

  // What is docked to the ridden station (its modules and visiting craft have entries of their own) is part of the
  // model: their icons and names would lie on top of it.
  const DOCKED = 3000; // m
  let docked = [];
  function hideDocked() {
    const now = riding?.position && shownSat?.model?.ready
      ? nearby.filter((item) => item !== riding.item && Cesium.Cartesian3.distance(item.billboard.position, riding.position) < DOCKED) : [];
    if (now.length === docked.length && now.every((item, i) => item === docked[i])) return;
    for (const item of docked) item.docked = false;
    for (const item of now) item.docked = true;
    docked = now;
    syncVisibility();
  }

  // The orbit in space on show: { norad, feature, path, points }.
  let course = null;
  let renewAt = 0; // when a new stretch of it may be asked for
  let renewing = false;

  async function showOrbit(feature) {
    endOrbit(); // its model stays: the orbit may be asked for while riding along
    await loadOrbit(feature);
  }
  function dropOrbit() {
    if (ringLines) scene.primitives.remove(ringLines);
    if (ringMarks) scene.primitives.remove(ringMarks);
    ringLines = ringMarks = course = lastSwath = null;
    if (orbit) viewer.dataSources.remove(orbit, true);
    orbit = null;
  }
  // The samples cover one round. Before the satellite comes to their end, or when the world clock goes past them, the
  // next ones take their place; until they are there the old line stays.
  async function renewOrbit() {
    renewing = true;
    renewAt = performance.now() + 10000;
    try {
      if (!await loadOrbit(course.feature, true)) renewAt = performance.now() + 60000;
    } finally {
      renewing = false;
    }
  }

  /** Draws the orbit of `feature`; true when it did. With `again` it is on show already, and a failure is not told. */
  async function loadOrbit(feature, again = false) {
    const norad = feature.properties["NORAD ID"];
    const name = feature.properties.title || "this satellite";
    if (!norad) {
      say(`The orbit of ${name} can't be drawn: the feed gives no catalog number for it.`);
      return false;
    }
    const request = new AbortController();
    orbitRequest = request;
    try {
      // From the world clock's time when it is not now, so the track and swath match where the satellite is.
      const at = worldTime == null ? "" : `?t=${Math.floor(clockNow() / 1000)}`;
      const data = await getJSON(`${api}/satellites/${norad}/orbit${at}`, { signal: request.signal });
      if (orbitRequest !== request) return false;
      const km = Number(feature.properties["Altitude (km)"]) || 400;
      const lines = data.geometry?.type === "MultiLineString" ? data.geometry.coordinates : [data.geometry?.coordinates ?? []];
      if (!(Array.isArray(data.ring) && data.ring.length > 2) && !lines.some((line) => line?.length > 1)) {
        if (!again) say(`No orbit came back for ${name}. Its orbital elements may be missing or out of date.`);
        return false;
      }
      dropOrbit();
      const color = Cesium.Color.fromCssColorString(regimeColor(km));
      orbit = new Cesium.CustomDataSource("orbit");
      // The orbit in space: a closed ring at the satellite's real height all round, baked with the Earth's
      // rotation frozen at ring_epoch and turned with the Earth from then on, so the satellite stays on it.
      // (A ground track lifted to one height never closes: the Earth turns ~24° under a low orbit.)
      if (Array.isArray(data.ring) && data.ring.length > 2) {
        ringLines = scene.primitives.add(new Cesium.PolylineCollection());
        ringMarks = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
        const path = orbitPath(data.ring, Number(data.ring_epoch) * 1000, Number(data.ring_seconds));
        const ringPositions = path ? path.line(clockNow(), Array.from({ length: 400 }, () => new Cesium.Cartesian3()), viewer.camera.positionWC)
          : Cesium.Cartesian3.fromDegreesArrayHeights(data.ring.flat());
        if (path) course = { norad, feature, path, points: ringPositions };
        ringLines.add({
          positions: ringPositions,
          width: 2.5,
          material: Cesium.Material.fromType("PolylineGlow", { color, glowPower: 0.25 }),
        });
        if (path) for (let k = 0; k < 8; k++) ringMarks.add({ image: icons.travelMark(regimeColor(km), 10), width: 10, height: 10, color: Cesium.Color.WHITE.withAlpha(0.85) });
        else addChevrons(ringMarks, ringPositions, 8, regimeColor(km), 0.85, 10);
        ringEpoch = Number(data.ring_epoch) * 1000;
        turnRing();
      }
      for (const line of lines) {
        if (line.length < 2) continue;
        orbit.entities.add({ polyline: {
          positions: Cesium.Cartesian3.fromDegreesArray(line.flatMap(([lon, lat]) => [lon, lat])),
          width: 1.5, clampToGround: true,
          material: new Cesium.PolylineDashMaterialProperty({ color: color.withAlpha(0.7), dashLength: 18 }),
        } });
      }
      drawSwath(orbit, data, color);
      const tracks = orbit;
      await viewer.dataSources.add(tracks);
      if (orbit !== tracks) viewer.dataSources.remove(tracks, true);
      return orbit === tracks;
    } catch (error) {
      // The satellite still shows; say why its orbit is missing instead of leaving the user guessing.
      if (error?.name === "AbortError" || orbitRequest !== request) return false;
      if (!again) say(`The orbit of ${name} could not load. ${error?.message ?? ""}`.trim());
      return false;
    }
  }

  // An imaging satellite's sensor on the ground along that orbit: its swath (solid) and reach (faint).
  function drawSwath(source, data, color) {
    if (!data.sensor || !Array.isArray(data.track) || data.track.length < 3) return;
    const heights = data.track.map((point) => point[2]).sort((a, b) => a - b);
    const bands = viewStrips(data.sensor, heights[heights.length >> 1]);
    const add = (band, alpha, outline) => {
      for (const ring of stripOutlines(data.track, band)) {
        source.entities.add({ polygon: {
          hierarchy: Cesium.Cartesian3.fromDegreesArray(ring.flat()),
          material: color.withAlpha(alpha), arcType: Cesium.ArcType.GEODESIC,
          classificationType: Cesium.ClassificationType.BOTH,
        } });
        source.entities.add({ polyline: {
          positions: Cesium.Cartesian3.fromDegreesArray(ring.flat()), width: outline, clampToGround: true,
          material: color.withAlpha(Math.min(0.9, alpha * 3)),
        } });
      }
    };
    for (const band of bands.reach) add(band, 0.1, 1);
    for (const band of bands.swath) add(band, 0.26, 1.5);
    lastSwath = { sensor: data.sensor, bands };
  }
  let lastSwath = null;

  // Direction of travel on a ring: small arrowheads pointing the way the satellite goes (the samples run
  // forward in time; checked against SGP4 for prograde, polar and sun-synchronous orbits). They are screen
  // sized billboards turned along the ring, so they stay small and crisp from a whole-sky view down to a
  // close orbit, where arrows drawn into the scene at a share of the ring grew to hundreds of kilometres.
  function addChevrons(marks, positions, count, css, alpha = 0.85, size = 10) {
    const n = positions.length;
    if (n < 8) return;
    const image = icons.travelMark(css, size);
    const color = Cesium.Color.WHITE.withAlpha(alpha);
    for (let k = 0; k < count; k++) {
      const i = Math.max(1, Math.min(n - 2, Math.round(((k + 0.5) / count) * (n - 1))));
      const forward = Cesium.Cartesian3.subtract(positions[i + 1], positions[i - 1], new Cesium.Cartesian3());
      if (Cesium.Cartesian3.magnitude(forward) === 0) continue;
      Cesium.Cartesian3.normalize(forward, forward);
      marks.add({ position: positions[i], image, width: size, height: size, color }).forward = forward;
    }
  }

  // The Earth turns under the ring: an inertially fixed point moves west in Earth-fixed coordinates.
  const EARTH_RATE = 7.2921159e-5; // rad/s
  let ringLines = null;
  let ringMarks = null;
  let ringEpoch = 0;
  function turnRing() {
    if (classRings) {
      const angle = -EARTH_RATE * ((clockNow() - classRings.epoch) / 1000);
      classRings.lines.modelMatrix = Cesium.Matrix4.fromRotationTranslation(Cesium.Matrix3.fromRotationZ(angle));
      classRings.marks.modelMatrix = Cesium.Matrix4.clone(classRings.lines.modelMatrix);
      // The selected satellite has its own, exact line.
      const own = course && classRings.byNorad.get(course.norad);
      if (own !== classRings.own) { if (classRings.own) classRings.own.show = true; if (own) own.show = false; classRings.own = own; }
    }
    if (course) {
      const now = clockNow(), { path, points } = course, eye = viewer.camera.positionWC;
      ringLines.get(0).positions = path.line(now, points, eye);
      for (let k = 0; k < ringMarks.length; k++) {
        const mark = ringMarks.get(k);
        path.mark((k + 0.5) / ringMarks.length, now, markSpot, mark.forward ??= new Cesium.Cartesian3(), eye);
        mark.position = markSpot;
      }
      if (!renewing && Math.abs(path.phase(now)) > 0.35 && performance.now() > renewAt) void renewOrbit();
      return;
    }
    if (!ringLines) return;
    const angle = -EARTH_RATE * ((clockNow() - ringEpoch) / 1000);
    ringLines.modelMatrix = Cesium.Matrix4.fromRotationTranslation(Cesium.Matrix3.fromRotationZ(angle));
    if (ringMarks) ringMarks.modelMatrix = Cesium.Matrix4.clone(ringLines.modelMatrix);
  }

  // Turns the arrowheads along their line as the camera sees it. Cesium's own aligned axis leaves out perspective, so up
  // close, on a line that runs away from the camera, they pointed sideways.
  const markSpot = new Cesium.Cartesian3(), eyeSpot = new Cesium.Cartesian3(), eyeWay = new Cesium.Cartesian3(), markView = new Cesium.Matrix4();
  function aimMarks(marks) {
    if (!marks) return;
    Cesium.Matrix4.multiply(viewer.camera.viewMatrix, marks.modelMatrix, markView);
    for (let k = 0; k < marks.length; k++) {
      const mark = marks.get(k);
      if (!mark.forward) continue;
      Cesium.Matrix4.multiplyByPoint(markView, mark.position, eyeSpot);
      if (eyeSpot.z > -1) continue; // behind the camera
      Cesium.Matrix4.multiplyByPointAsVector(markView, mark.forward, eyeWay);
      mark.rotation = Math.atan2(eyeWay.x * eyeSpot.z - eyeSpot.x * eyeWay.z, eyeSpot.y * eyeWay.z - eyeWay.y * eyeSpot.z);
    }
  }

  // Every orbit of a class at once (all GPS, all weather satellites...): the shape of the constellation,
  // its planes, inclinations and heights, coloured by height like the satellites, with direction chevrons.
  let classRings = null; // { layerId, lines, epoch, total, shown }
  let classRequest = null;
  async function showClassRings(layerId) {
    clearClassRings();
    const request = { layerId, controller: new AbortController() };
    classRequest = request;
    const at = worldTime == null ? "" : `&t=${Math.floor(clockNow() / 1000)}`;
    const data = await getJSON(`${api}/satellites/rings?layer=${encodeURIComponent(layerId)}${at}`, { signal: request.controller.signal });
    if (classRequest !== request) return null;
    const lines = scene.primitives.add(new Cesium.PolylineCollection());
    const marks = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
    const many = data.rings.length > 80, byNorad = new Map();
    for (const ring of data.rings) {
      const css = regimeColor(ring.alt_km);
      const color = Cesium.Color.fromCssColorString(css);
      const positions = Cesium.Cartesian3.fromDegreesArrayHeights(ring.points);
      byNorad.set(ring.id, lines.add({ positions, width: 1, material: Cesium.Material.fromType("Color", { color: color.withAlpha(many ? 0.28 : 0.5) }) }));
      addChevrons(marks, positions, many ? 1 : 3, css, many ? 0.5 : 0.75, 8);
    }
    classRings = { layerId, lines, marks, byNorad, epoch: Number(data.epoch) * 1000, total: data.total, shown: data.rings.length };
    turnRing();
    scene.requestRender();
    return { total: data.total, shown: data.rings.length };
  }
  function clearClassRings() {
    classRequest?.controller.abort();
    classRequest = null;
    if (classRings) { scene.primitives.remove(classRings.lines); scene.primitives.remove(classRings.marks); }
    classRings = null;
    scene.requestRender();
  }

  // The satellite being ridden as a 3D model of itself or of its kind (spacecraft.js), held at a minimum size on screen,
  // facing along its path with its Earth-facing side down. The models are made once per kind and kept.
  const satModels = new Map(); // file or kind → model
  const plainModels = new WeakSet(); // the simple ones, which look poor when large
  let shownSat = null; // { item, model }
  const satFrame = new Cesium.Matrix4();
  const sf = new Cesium.Cartesian3(), su = new Cesium.Cartesian3(), sl = new Cesium.Cartesian3(), ahead = new Cesium.Cartesian3();

  async function showSatelliteModel(feature) {
    hideSatelliteModel();
    const current = find(feature);
    if (!current) return;
    const p = feature.properties;
    const { kind, file, url } = spacecraftModel(p.title, current.layerId, p["Size (m)"]);
    const key = file ?? kind;
    const token = {};
    shownSat = { feature, item: current.item, model: null, token };
    let model = satModels.get(key);
    if (!model) {
      const common = { forwardAxis: Cesium.Axis.X, shadows: Cesium.ShadowMode.DISABLED, show: false };
      const boxes = async () => {
        const simple = await Cesium.Model.fromGltfAsync({ ...common, url: modelUrl(`sat-${kind}`, SATELLITES[kind]), upAxis: Cesium.Axis.Z, minimumPixelSize: 54 });
        plainModels.add(simple);
        return simple;
      };
      try {
        // A detailed model is worth seeing large. If its file does not load, the simple one of its kind stands in.
        model = await (url ? Cesium.Model.fromGltfAsync({ ...common, url, upAxis: Cesium.Axis.Y, minimumPixelSize: 150, showCreditsOnScreen: true })
          .catch((error) => { console.warn("satellite model could not load", file, error); return boxes(); }) : boxes());
      } catch {
        return; // the icon stays
      }
      if (satModels.has(key)) model.destroy(); else satModels.set(key, scene.primitives.add(model));
      model = satModels.get(key);
    }
    if (shownSat?.token !== token) return;
    shownSat.model = model;
    shownSat.kind = kind;
    shownSat.file = file;
    placeSatellite();
    scene.requestRender();
  }

  function placeSatellite() {
    if (!shownSat?.model) return;
    // A layer refresh builds new items: follow the satellite's current one, and keep its icon hidden.
    const current = find(shownSat.feature);
    if (current) shownSat.item = current.item;
    // On the icon exactly, facing along the path.
    const wall = clockNow();
    const tracked = riding?.item === shownSat.item ? riding.position : null;
    const here = tracked ?? shownSat.item.billboard?.position ?? at(shownSat.item, wall, new Cesium.Cartesian3()).position;
    const now = at(shownSat.item, wall, new Cesium.Cartesian3()).position;
    Cesium.Cartesian3.clone(at(shownSat.item, wall + 2000, ahead).position, ahead);
    Cesium.Cartesian3.subtract(ahead, now, sf);
    Cesium.Cartesian3.normalize(here, su);
    Cesium.Cartesian3.cross(su, sf, sl);
    if (Cesium.Cartesian3.magnitudeSquared(sl) < 1e-12) Cesium.Cartesian3.cross(su, Cesium.Cartesian3.UNIT_Z, sl);
    Cesium.Cartesian3.normalize(sl, sl);
    Cesium.Cartesian3.cross(sl, su, sf);
    const m = Cesium.Matrix4.clone(satFrame, new Cesium.Matrix4()); // a model keeps the matrix it is given
    m[0] = sf.x; m[1] = sf.y; m[2] = sf.z; m[3] = 0;
    m[4] = sl.x; m[5] = sl.y; m[6] = sl.z; m[7] = 0;
    m[8] = su.x; m[9] = su.y; m[10] = su.z; m[11] = 0;
    m[12] = here.x; m[13] = here.y; m[14] = here.z; m[15] = 1;
    const { model } = shownSat;
    model.modelMatrix = m;
    // Far out it is an icon again, small on its orbit; coming closer the model grows out of it.
    const distance = Cesium.Cartesian3.distance(viewer.camera.positionWC, here);
    model.show = distance < MODEL_WITHIN;
    model.minimumPixelSize = modelPixels(distance, plainModels.has(model) ? 54 : 150);
    if (shownSat.item.billboard) shownSat.item.billboard.show = !(model.show && model.ready); // the icon until the model is there
  }

  function hideSatelliteModel() {
    if (shownSat?.model) shownSat.model.show = false;
    const current = shownSat && find(shownSat.feature);
    if (current) current.item.billboard.show = !atStation(current.item);
    shownSat = null;
  }

  function endOrbit() {
    dropOrbit();
    orbitRequest?.abort();
    orbitRequest = null;
  }
  function clearOrbit() {
    // Holding on ends with the selection; a ride somebody asked for goes on until they leave it.
    if (riding?.held) stopRide();
    else if (!riding) hideSatelliteModel();
    endOrbit();
  }

  function find(feature) {
    const id = feature.properties["NORAD ID"];
    if (id != null) return satelliteOwners.get(String(id)) ?? null;
    for (const [layerId, entry] of byLayer) {
      const item = entry.byFeature.get(feature);
      if (item?.now) return { item, layerId };
    }
    return null;
  }

  function stopRide() {
    if (!riding) return;
    riding = null;
    markAltitude(null);
    hideSatelliteModel();
    orbitalPanel.hidden = true;
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    governor.release("orbital-view");
  }
  earth.letGo = stopRide;

  /** One zoom step while the camera moves with a satellite: from just outside its model to the whole of its orbit and the
   * Earth as a dot. Says "let go" when a camera that only held on to it has gone far enough out to be free again. */
  function zoomRide(logScale) {
    const { camera } = viewer, distance = Cesium.Cartesian3.magnitude(camera.position);
    if (!riding || !distance || Cesium.Matrix4.equals(camera.transform, Cesium.Matrix4.IDENTITY)) return null;
    // A small satellite is drawn larger than it is until the camera is near, and its bounds are those of what is drawn.
    // They shrink on the way in, so the nearest point is only reached at its true size.
    const drawn = shownSat?.model?.show && shownSat.model.ready ? shownSat.model.boundingSphere.radius : 0;
    const nearest = riding.mode === "ground" ? 200 : drawn ? Math.max(1, drawn * 2.2) : 2000;
    const scale = zoomedDistance(distance, logScale, { nearest, farthest: MAX_DISTANCE }) / distance;
    Cesium.Cartesian3.multiplyByScalar(camera.position, scale, camera.position);
    if (riding.slide) Cesium.Cartesian3.multiplyByScalar(riding.slide.by, scale, riding.slide.by);
    scene.requestRender();
    if (!riding.held || logScale <= 0 || distance * scale < LET_GO_BEYOND) return null;
    stopRide();
    return "let go";
  }

  function cameraMode(mode) {
    if (!riding) return;
    riding.mode = mode;
    riding.resetView = true;
    for (const button of orbitalPanel.querySelectorAll("[data-view]")) button.setAttribute("aria-pressed", String(button.dataset.view === mode));
  }

  const rideTarget = new Cesium.Cartesian3();
  const rideOffset = new Cesium.Cartesian3();
  const rideLocation = new Cesium.Cartographic();
  const ridePitch = new Cesium.HeadingPitchRange();
  const BLEND_MS = 1800;
  const blendLeft = (since) => {
    const fraction = Math.min(1, since / BLEND_MS);
    return 1 - fraction * fraction * (3 - 2 * fraction);
  };
  const SLIDE_MS = 700;
  const toLocal = new Cesium.Matrix4(), frameAt = new Cesium.Matrix4();
  /** Starts holding on without a jump: the camera slides across until the satellite is in the middle. */
  function holdFrom(target, now) {
    const { camera } = viewer;
    Cesium.Matrix4.inverseTransformation(Cesium.Transforms.eastNorthUpToFixedFrame(target, undefined, frameAt), toLocal);
    const from = Cesium.Matrix4.multiplyByPoint(toLocal, camera.positionWC, new Cesium.Cartesian3());
    // The satellite's up is not quite that of the place the camera is over, so the view also levels itself on the way.
    const direction = Cesium.Matrix4.multiplyByPointAsVector(toLocal, camera.directionWC, new Cesium.Cartesian3());
    const up = Cesium.Matrix4.multiplyByPointAsVector(toLocal, camera.upWC, new Cesium.Cartesian3());
    const { x, y, z } = holdOffset(direction, up, Cesium.Cartesian3.magnitude(from));
    const to = new Cesium.Cartesian3(x, y, z);
    camera.lookAt(target, to);
    riding.slide = { by: Cesium.Cartesian3.subtract(from, to, new Cesium.Cartesian3()), direction, up, left: 0, since: now };
  }
  const slid = new Cesium.Cartesian3();
  function slide(now) {
    const { camera } = viewer, { by, direction, up, since } = riding.slide, part = Math.min(1, (now - since) / SLIDE_MS);
    riding.slide.left = 1 - part * part * (3 - 2 * part);
    Cesium.Cartesian3.add(camera.position, Cesium.Cartesian3.multiplyByScalar(by, riding.slide.left, slid), camera.position);
    const ahead = Cesium.Cartesian3.normalize(Cesium.Cartesian3.lerp(camera.direction, direction, riding.slide.left, camera.direction), camera.direction);
    Cesium.Cartesian3.lerp(camera.up, up, riding.slide.left, camera.up);
    Cesium.Cartesian3.normalize(Cesium.Cartesian3.cross(ahead, camera.up, camera.right), camera.right);
    Cesium.Cartesian3.cross(camera.right, ahead, camera.up);
    if (part === 1) riding.slide = null;
  }

  let lastReading = 0;
  scene.preRender.addEventListener(() => {
    const now = performance.now();
    if (!riding) return;
    const current = find(riding.feature);
    if (!current) { stopRide(); return; }
    const { item } = current;
    // Only the ridden satellite needs a fresh position every frame.
    const wall = clockNow(), line = lineOf(item), fresh = item !== riding.item || item.start !== riding.track.start;
    at(item, wall, rideTarget);
    if (!riding.position) {
      riding.position = Cesium.Cartesian3.clone(rideTarget);
      riding.correctedAt = -Infinity;
    } else if (line !== riding.line || (fresh && !line)) {
      // Another way of telling where it is takes over without a jump. Both are asked about this very moment: the last
      // frame's place is a frame old, 130 metres or more behind. New data does not move what stands on its own line.
      Cesium.Cartesian3.multiplyByScalar(riding.correction, blendLeft(now - riding.correctedAt), riding.correction);
      at(riding.track, wall, rideOffset, riding.line);
      Cesium.Cartesian3.add(riding.correction, rideOffset, riding.correction);
      Cesium.Cartesian3.subtract(riding.correction, rideTarget, riding.correction);
      riding.correctedAt = now;
    }
    if (fresh) riding.track = { ...item }; // a copy: the world clock moves items in place
    riding.item = item;
    riding.line = line;
    Cesium.Cartesian3.multiplyByScalar(riding.correction, blendLeft(now - riding.correctedAt), rideOffset);
    Cesium.Cartesian3.add(rideTarget, rideOffset, riding.position);
    markAltitude(riding.position);
    Cesium.Cartographic.fromCartesian(riding.position, undefined, rideLocation);
    const altitude = rideLocation.height;
    const down = riding.mode === "ground";
    const target = down ? Cesium.Cartesian3.fromRadians(rideLocation.longitude, rideLocation.latitude, 0, undefined, rideTarget)
      : riding.position;
    // Apply presets once. Cesium keeps drag, pinch and wheel changes in the
    // local frame, so move its origin without resetting the user's offset.
    riding.target = target;
    if (riding.resetView) {
      ridePitch.pitch = down ? -Math.PI / 2 : -25 * RAD;
      ridePitch.range = down ? Math.max(2000, altitude) : Cesium.Math.clamp(altitude * 0.065, 2500, 1e6);
      viewer.camera.lookAt(target, ridePitch);
      riding.resetView = false;
      riding.slide = null;
    } else if (riding.taking) {
      riding.taking = false;
      holdFrom(target, now);
    } else {
      Cesium.Cartesian3.clone(viewer.camera.position, rideOffset);
      if (riding.slide) Cesium.Cartesian3.subtract(rideOffset, Cesium.Cartesian3.multiplyByScalar(riding.slide.by, riding.slide.left, slid), rideOffset);
      viewer.camera.lookAt(target, rideOffset);
    }
    if (riding.slide) slide(now);
    if (orbitalTracking.open && now - lastReading > 400) {
      lastReading = now;
      orbitalReadout.textContent =
        `${Math.round(altitude / 1000).toLocaleString()} km altitude · Subpoint ${(rideLocation.latitude / RAD).toFixed(2)}°, ${(rideLocation.longitude / RAD).toFixed(2)}°`;
    }
  });
  scene.preRender.addEventListener(() => {
    if (shownSat?.model) placeSatellite();
    if (docked.length || riding) hideDocked();
    turnRing(); // the camera has its place by now: the orbit is drawn for it
    aimMarks(ringMarks);
    aimMarks(classRings?.marks);
  });
  orbitalPanel.querySelector("[aria-label]").addEventListener("click", stopRide);
  for (const button of orbitalPanel.querySelectorAll("[data-view]")) button.addEventListener("click", () => cameraMode(button.dataset.view));
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") stopRide(); });
  document.addEventListener("earth:follow", ({ detail }) => { if (detail) stopRide(); });
  document.addEventListener("earth:layeroff", ({ detail }) => {
    if (detail.id === riding?.layerId) stopRide();
    if (detail.id === classRequest?.layerId || detail.id === classRings?.layerId) clearClassRings();
  });

  return {
    atTime,
    get worldTime() { return worldTime; },
    get swath() { return lastSwath; },
    showOrbit,
    clearOrbit,
    get selectedModel() { return shownSat?.model ? { kind: shownSat.kind, file: shownSat.file, shown: shownSat.model.show } : null; },
    showClassRings,
    clearClassRings,
    get classRings() { return classRings && { layerId: classRings.layerId, total: classRings.total, shown: classRings.shown }; },
    stopRide,
    zoomRide,
    /** Keeps the camera with a satellite somebody zooms in on, as the view stands, and shows its model. */
    hold(feature) {
      if (riding) return;
      const current = find(feature);
      if (!current) return;
      riding = { feature, layerId: current.layerId, correction: new Cesium.Cartesian3(), mode: "orbit", held: true, taking: true };
      void showSatelliteModel(feature);
      viewer.camera.cancelFlight();
      governor.hold("orbital-view", earth.budget.tier === "low" ? 30 : 60);
    },
    markAltitude(position) { if (!riding) markAltitude(position); },
    get rideAnchor() { return riding?.target; },
    get riding() { return riding ? { norad: riding.feature.properties["NORAD ID"] ?? null, title: riding.feature.properties.title, layerId: riding.layerId } : null; },
    /** Where a satellite that is not drawn is now: { lon, lat, height } at any later moment. */
    reckon(feature) { const item = track(feature); return () => { const { lon, lat, alt } = along(item, clockNow()); return { lon, lat, height: alt }; }; },
    positionOf(feature, drawSelection = false) {
      const current = find(feature);
      if (!current) return null;
      const { item } = current;
      const tracked = riding?.item === item ? riding.position : null;
      // Advance only the selected icon between fleet updates, including while
      // its ride model is loading or unavailable.
      if (drawSelection && item.billboard.show) {
        item.billboard.position = tracked ?? at(item, clockNow(), scratch).position;
      }
      return tracked ?? item.billboard.position;
    },
    ride(feature) {
      const current = find(feature);
      if (!current) return;
      riding = { feature, layerId: current.layerId, correction: new Cesium.Cartesian3() };
      void showSatelliteModel(feature);
      viewer.camera.cancelFlight();
      orbitalPanel.querySelector("h2").textContent = feature.properties.title || "Satellite";
      const groups = featureDetails(feature.properties, { registered: true });
      orbitalExtra.hidden = !groups.extra.length;
      orbitalExtra.lastElementChild.replaceWith(detailRows(groups.extra));
      orbitalRegistration.hidden = !groups.registration.length;
      orbitalRegistration.lastElementChild.replaceWith(detailRows(groups.registration));
      orbitalTracking.open = orbitalExtra.open = orbitalRegistration.open = false;
      orbitalPanel.hidden = false;
      cameraMode("orbit");
      governor.hold("orbital-view", earth.budget.tier === "low" ? 30 : 60);
    },
  };
}
