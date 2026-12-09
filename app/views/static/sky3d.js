// 3D sky: aircraft, their route arcs and satellites drawn at altitude above the globe.
//
// Aircraft, their routes and tails, airport glows and satellite glints are drawn on the GPU by
// skygl.js, which moves and projects them in its shaders. This module turns layer data into that
// renderer's input and keeps a light canvas overlay for the few things drawn per object on the CPU:
// the selected object's marker and route, true-size satellites, space view and orbit shells.
// Aircraft move along their reported track (or route) between refreshes; satellites move between
// two SGP4 predictions sent by the server.

import { createSkyRenderer } from "./skygl.js";

const R = 6371008.8; // meters, the radius MapLibre's globe uses
const RAD = Math.PI / 180;
const EARTH_CIRCUMFERENCE = 40075016.686; // meters at the equator, as MapLibre's Mercator uses
const FEET = 0.3048;
const KNOTS = 0.514444;
const CLIMB_KM = 250; // distance over which an airliner climbs to (or descends from) cruise
const AIRCRAFT_LAYERS = new Set(["flights", "military-flights", "emergency-squawks"]);
const ARC_REBUILD_MS = 2000;
const STORE = "panopta.sky.v2";
// A satellite smaller than a pixel still covers part of one; it is drawn as a 1-pixel speck whose
// opacity is that fraction, but never fainter than this so it can be found and clicked.
const SPECK_FLOOR = 0.18;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

// Unit vector for a longitude/latitude, in MapLibre's globe axes: x east at lon 90, y north, z at lon 0.
function unit(lon, lat) {
  const cl = Math.cos(lat * RAD);
  return [Math.sin(lon * RAD) * cl, Math.sin(lat * RAD), Math.cos(lon * RAD) * cl];
}

function toLonLat([x, y, z]) {
  return [Math.atan2(x, z) / RAD, Math.atan2(y, Math.hypot(x, z)) / RAD];
}

function arcKm([lon1, lat1], [lon2, lat2]) {
  const a = Math.sin(((lat2 - lat1) * RAD) / 2) ** 2
    + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lon2 - lon1) * RAD) / 2) ** 2;
  return (2 * R * Math.asin(Math.min(1, Math.sqrt(a)))) / 1000;
}

// Spherical interpolation; f outside 0..1 extrapolates along the same great circle.
function slerp(a, b, f) {
  const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  const omega = Math.acos(dot);
  if (omega < 1e-9) return a;
  const s = Math.sin(omega);
  const wa = Math.sin((1 - f) * omega) / s;
  const wb = Math.sin(f * omega) / s;
  return [a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb];
}

// Point reached from lon/lat going `meters` along `bearing` degrees.
function travel(lon, lat, bearing, meters) {
  const d = meters / R;
  const p1 = lat * RAD;
  const b = bearing * RAD;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [((l2 / RAD + 540) % 360) - 180, p2 / RAD];
}

const easeOut = (x) => 1 - (1 - x) ** 2;

// Samples [lon, lat, altitudeMeters] along the great circle from `a` to `b`.
// `height(distanceKmFromA, totalKm)` gives the altitude at each sample.
function samples(a, b, height) {
  const total = arcKm(a, b);
  const steps = Math.max(4, Math.min(64, Math.ceil(total / 80)));
  const ua = unit(...a);
  const ub = unit(...b);
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const [lon, lat] = toLonLat(slerp(ua, ub, f));
    out.push([lon, lat, height(f * total, total)]);
  }
  return out;
}

function invert(m) {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  const k = 1 / det;
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * k, (a02 * b10 - a01 * b11 - a03 * b09) * k,
    (a31 * b05 - a32 * b04 + a33 * b03) * k, (a22 * b04 - a21 * b05 - a23 * b03) * k,
    (a12 * b08 - a10 * b11 - a13 * b07) * k, (a00 * b11 - a02 * b08 + a03 * b07) * k,
    (a32 * b02 - a30 * b05 - a33 * b01) * k, (a20 * b05 - a22 * b02 + a23 * b01) * k,
    (a10 * b10 - a11 * b08 + a13 * b06) * k, (a01 * b08 - a00 * b10 - a03 * b06) * k,
    (a30 * b04 - a31 * b02 + a33 * b00) * k, (a21 * b02 - a20 * b04 - a23 * b00) * k,
    (a11 * b07 - a10 * b09 - a12 * b06) * k, (a00 * b09 - a01 * b07 + a02 * b06) * k,
    (a31 * b01 - a30 * b03 - a32 * b00) * k, (a20 * b03 - a21 * b01 + a22 * b00) * k,
  ];
}

// Orbit regimes for satellite colors in the motion-graphics look.
function regimeColor(km) {
  if (km < 2000) return "#8fe3ff"; // low Earth orbit
  if (km < 35000) return "#ffd36b"; // medium (navigation)
  if (km < 36600) return "#c9a0ff"; // geostationary belt
  return "#ff8fd1"; // high and elliptical
}

const SHELLS = [
  { km: 550, label: "LEO · Starlink shell 550 km" },
  { km: 20200, label: "MEO · GPS/Galileo 20,200 km" },
  { km: 35786, label: "GEO · 35,786 km" },
];

export function mountSky(map, globe) {
  const data = globe.dataLayers;
  const viewer = document.querySelector(".viewer");
  const toggle = document.querySelector("#sky-3d");
  const scaleSelect = document.querySelector("#sky-scale");
  const saved = JSON.parse(localStorage.getItem(STORE) || "{}");
  let enabled = saved.enabled !== false;
  let airScale = Number(saved.scale) || 1;
  let satTrue = saved.satSize !== "marker";
  // "motion": a motion-graphics look (tall glowing bows, flowing light, glowing hubs);
  // "true": every height and size to the globe's real scale.
  let look = saved.look === "true" ? "true" : "motion";
  const lookSelect = document.querySelector("#sky-look");
  const satSelect = document.querySelector("#sky-sat-size");
  if (satSelect) { satSelect.value = satTrue ? "true" : "marker"; satSelect.disabled = false; }
  if (toggle) { toggle.checked = enabled; toggle.disabled = false; }
  if (scaleSelect) { scaleSelect.value = String(airScale); scaleSelect.disabled = false; }

  const canvas = el("canvas", null, "sky-canvas");
  canvas.setAttribute("aria-hidden", "true");
  const wind = viewer.querySelector(".wind-canvas") ?? viewer.querySelector("#detection");
  if (wind) wind.before(canvas); else viewer.append(canvas);
  const context = canvas.getContext("2d");

  // --- Objects ---------------------------------------------------------------------------------
  const layers = new Map(); // id -> { color, objects }
  let selected = null; // { layerId, key } of the picked feature
  let selectedRoute = null; // { key, origin:[lon,lat], destination:[lon,lat] } from the route panel
  const dimmed = new Map(); // MapLibre layer id -> original paint values

  const keyOf = (feature) => {
    const p = feature.properties;
    return String(p["ICAO address"] ?? p["NORAD ID"] ?? p.title ?? "");
  };

  function layerColor(id) {
    return data.layers.find((layer) => layer.id === id)?.color ?? "#7be5fb";
  }

  function build(id, features) {
    const now = performance.now();
    const objects = [];
    for (const feature of features ?? []) {
      if (feature.geometry?.type !== "Point") continue;
      const p = feature.properties;
      const [lon, lat] = feature.geometry.coordinates;
      const feet = Number(p["Barometric altitude (ft)"]);
      const km = Number(p["Altitude (km)"]);
      if (Number.isFinite(km)) {
        const object = { feature, kind: "space", lon, lat, alt: km * 1000, key: keyOf(feature), size: Number(p._size_m) || 0 };
        if (Number.isFinite(p._next_lon) && Number.isFinite(p._time)) {
          object.start = unit(lon, lat);
          object.end = unit(p._next_lon, p._next_lat);
          object.endAlt = p._next_alt_km * 1000;
          object.t0 = p._time * 1000;
          object.span = p._next_seconds * 1000;
        }
        objects.push(object);
      } else if (AIRCRAFT_LAYERS.has(id) || Number.isFinite(feet)) {
        const object = { feature, kind: "air", lon, lat, alt: Number.isFinite(feet) ? Math.max(0, feet * FEET) : 0,
          speed: (Number(p["Ground speed (kt)"]) || 0) * KNOTS, track: Number(p["Track (°)"]), t0: now, key: keyOf(feature) };
        if (Number.isFinite(p._from_lon) && Number.isFinite(p._to_lon)) {
          object.origin = [p._from_lon, p._from_lat];
          object.destination = [p._to_lon, p._to_lat];
        }
        objects.push(object);
      }
    }
    return objects;
  }

  function isSkyLayer(id, features) {
    return AIRCRAFT_LAYERS.has(id) || (features ?? []).some((f) => Number.isFinite(Number(f.properties?.["Altitude (km)"])));
  }

  // Ground symbols stay as faint shadows under the raised objects (and as a fallback click target).
  function dimGround(id, dim) {
    const pairs = [[`data-${id}-dot`, ["circle-opacity", "circle-stroke-opacity"]], [`data-${id}-heading`, ["icon-opacity"]]];
    for (const [layerId, props] of pairs) {
      if (!map.getLayer(layerId)) continue;
      for (const prop of props) {
        const key = `${layerId}|${prop}`;
        if (dim) {
          if (!dimmed.has(key)) dimmed.set(key, map.getPaintProperty(layerId, prop) ?? 1);
          // Aircraft keep a faint ground shadow; satellites none, since a ground dot would overstate their size.
          map.setPaintProperty(layerId, prop, AIRCRAFT_LAYERS.has(id) ? 0.16 : 0);
        } else if (dimmed.has(key)) {
          map.setPaintProperty(layerId, prop, dimmed.get(key));
          dimmed.delete(key);
        }
      }
    }
  }

  document.addEventListener("globe:layerdata", (event) => {
    const { id, features } = event.detail;
    if (!isSkyLayer(id, features)) return;
    layers.set(id, { color: layerColor(id), objects: build(id, features) });
    arcsBuiltAt = 0;
    dimGround(id, enabled);
    syncGpu();
    wake();
  });
  document.addEventListener("globe:statechange", () => {
    for (const id of [...layers.keys()]) {
      if (!data.isActive(id)) { layers.delete(id); arcsBuiltAt = 0; }
    }
    syncGpu();
    wake();
  });
  document.addEventListener("globe:featurepicked", (event) => {
    const { layer, feature } = event.detail;
    selected = layers.has(layer.id) ? { layerId: layer.id, key: keyOf(feature) } : null;
    arcsBuiltAt = 0;
    wake();
  });
  document.addEventListener("globe:route-selected", (event) => {
    selectedRoute = event.detail;
    arcsBuiltAt = 0;
    syncGpu();
    wake();
  });
  document.querySelector("#close-feature")?.addEventListener("click", () => { selected = null; wake(); });
  document.addEventListener("globe:escape", () => { selected = null; wake(); });

  // --- Motion ----------------------------------------------------------------------------------
  function position(object, now, wall) {
    if (object.kind === "space") {
      if (!object.start) return [object.lon, object.lat, object.alt];
      const f = Math.max(-1, Math.min(4, (wall - object.t0) / object.span));
      const [lon, lat] = toLonLat(slerp(object.start, object.end, f));
      return [lon, lat, object.alt + (object.endAlt - object.alt) * f];
    }
    const seconds = Math.min(180, (now - object.t0) / 1000);
    if (!object.speed || !Number.isFinite(object.track) || seconds <= 0) return [object.lon, object.lat, object.alt];
    const [lon, lat] = travel(object.lon, object.lat, object.track, object.speed * seconds);
    return [lon, lat, object.alt];
  }

  // Route arc through the aircraft: climbs from the origin, holds the aircraft's altitude, descends
  // to the destination. Altitudes are true meters here; the height scale is applied when drawing.
  function routeArcs(origin, here, destination, altitude) {
    const flown = samples(origin, here.slice(0, 2), (d, total) => altitude * easeOut(Math.min(1, d / Math.max(1, Math.min(CLIMB_KM, total)))));
    const ahead = samples(here.slice(0, 2), destination, (d, total) => altitude * easeOut(Math.min(1, (total - d) / Math.max(1, Math.min(CLIMB_KM, total)))));
    return { flown, ahead };
  }

  // Motion-graphics bow: peak height grows with route length, like broadcast flight maps.
  const bowPeak = (totalKm) => 1000 * Math.min(1600, 40 + 0.16 * totalKm);
  function bowArcs(origin, here, destination) {
    const flownKm = arcKm(origin, here);
    const aheadKm = arcKm(here, destination);
    const total = Math.max(1, flownKm + aheadKm);
    const peak = bowPeak(total);
    const flown = samples(origin, here.slice(0, 2), (d) => peak * Math.sin(Math.PI * Math.min(1, d / total)));
    const ahead = samples(here.slice(0, 2), destination, (d) => peak * Math.sin(Math.PI * Math.min(1, (flownKm + d) / total)));
    return { flown, ahead };
  }
  // Height of a routed aircraft on its bow, so the glint rides the line.
  function bowHeight(object, lon, lat) {
    const flownKm = arcKm(object.route.origin, [lon, lat]);
    const total = Math.max(1, flownKm + arcKm([lon, lat], object.route.destination));
    return bowPeak(total) * Math.sin(Math.PI * Math.min(1, flownKm / total));
  }

  let arcs = []; // { flown, ahead, selected, origin, destination }
  let arcsBuiltAt = 0;
  function rebuildArcs(now, wall) {
    arcs = [];
    for (const [id, layer] of layers) {
      for (const object of layer.objects) {
        const isSelected = selected?.layerId === id && selected.key === object.key;
        const route = isSelected && selectedRoute?.key === object.key && selectedRoute.origin && selectedRoute.destination
          ? selectedRoute : object.origin ? { origin: object.origin, destination: object.destination } : null;
        object.route = route && object.kind === "air" ? route : null;
        if (!object.route || (gpuReady && !isSelected)) continue;
        const here = drawnPosition(object, now, wall);
        const shape = look === "motion" ? bowArcs(route.origin, here, route.destination)
          : routeArcs(route.origin, here, route.destination, object.alt);
        arcs.push({ ...shape, selected: isSelected, origin: route.origin, destination: route.destination });
      }
    }
    arcsBuiltAt = now;
  }

  // --- Projection ------------------------------------------------------------------------------
  let camera = null; // { main, fallback, t, eye }
  map.addLayer({
    id: "sky-camera",
    type: "custom",
    renderingMode: "3d",
    render(_gl, args) {
      const d = args.defaultProjectionData;
      const t = d.projectionTransition ?? 0;
      let eye = null;
      if (t > 0) {
        const inverse = invert(d.mainMatrix);
        if (inverse) {
          const v = [0, 0, -1, 1];
          const w = inverse[3] * v[0] + inverse[7] * v[1] + inverse[11] * v[2] + inverse[15];
          eye = [0, 1, 2].map((i) => (inverse[i] * v[0] + inverse[i + 4] * v[1] + inverse[i + 8] * v[2] + inverse[i + 12]) / w);
        }
      }
      camera = { main: d.mainMatrix, fallback: d.fallbackMatrix, t, eye };
      drawNow();
    },
  });
  const gpu = createSkyRenderer(map);
  let gpuReady = true;
  try {
    map.addLayer(gpu.layer);
  } catch (error) {
    // No WebGL 2 or a shader the driver rejects: the canvas below draws everything instead.
    console.warn("GPU sky renderer unavailable, using canvas", error);
    gpuReady = false;
    if (map.getLayer(gpu.layer.id)) map.removeLayer(gpu.layer.id);
  }

  // Satellites go to the GPU except in space view (scaled scene) and at true size (pixel-accurate disks).
  const gpuSatellites = () => gpuReady && space <= 1 && !(look === "true" && satTrue);
  const gpuAircraft = () => gpuReady;
  // Sends every object to the GPU renderer. Runs when data, the look, the filter or the view mode changes.
  function syncGpu() {
    if (!gpuReady) return;
    const filter = globe.featureFilter?.() ?? null;
    const aircraft = [];
    const satellites = [];
    const withSatellites = gpuSatellites();
    for (const [id, layer] of layers) {
      for (const object of layer.objects) {
        if (filter && !filter(object.feature)) continue;
        const isSelected = selected?.layerId === id && selected.key === object.key;
        if (object.kind === "air") {
          const route = isSelected && selectedRoute?.key === object.key && selectedRoute.origin && selectedRoute.destination
            ? selectedRoute : object.origin ? { origin: object.origin, destination: object.destination } : null;
          object.gpuRoute = route;
          aircraft.push({ lon: object.lon, lat: object.lat, alt: object.alt, speed: object.speed, track: object.track, t0: object.t0,
            origin: route?.origin, destination: route?.destination, color: layer.color, selected: isSelected });
        } else if (withSatellites) {
          const p = object.feature.properties;
          satellites.push({ lon: object.lon, lat: object.lat, alt: object.alt, size: object.size,
            start: object.start ? [object.lon, object.lat] : null, end: object.start ? [p._next_lon, p._next_lat] : null,
            t0: object.t0, span: object.span, endAlt: object.endAlt,
            color: look === "motion" ? regimeColor(object.alt / 1000) : layer.color });
        }
      }
    }
    gpu.setData(aircraft, satellites, { look, airScale, enabled, satellites: withSatellites });
  }
  for (const id of ["#filter-text", "#filter-altitude", "#filter-speed"]) {
    document.querySelector(id)?.addEventListener("input", () => syncGpu());
  }

  // Where an object is drawn now, matching the GPU for aircraft and GPU-drawn satellites.
  function drawnPosition(object, now, wall) {
    if (object.kind === "air" && gpuReady) return gpu.aircraftNow({ ...object, origin: object.gpuRoute?.origin, destination: object.gpuRoute?.destination });
    return position(object, now, wall);
  }

  let width = 0;
  let height = 0;
  const out = [0, 0];
  // Projects to CSS pixels in `out`; returns false when off the visible side or behind the camera.
  // Space view: zooming out past the map's limit shrinks the whole scene about the Earth's center.
  // Scaling everything by 1/space with the camera fixed is the same picture as a camera `space`
  // times farther away, so the map's own camera matrix keeps working.
  let space = 1;

  // Globe-space point (Earth radii) to CSS pixels in `out`.
  function projectXYZ(x, y, z, occlude = true) {
    const { main, eye } = camera;
    x /= space; y /= space; z /= space;
    if (occlude && eye) {
      // Hidden when the line of sight from the camera passes through the Earth first.
      const dx = x - eye[0], dy = y - eye[1], dz = z - eye[2];
      const a = dx * dx + dy * dy + dz * dz;
      const b = 2 * (eye[0] * dx + eye[1] * dy + eye[2] * dz);
      const c = eye[0] ** 2 + eye[1] ** 2 + eye[2] ** 2 - (0.9995 / space) ** 2;
      const disc = b * b - 4 * a * c;
      if (disc > 0) {
        const hit = (-b - Math.sqrt(disc)) / (2 * a);
        if (hit > 0 && hit < 1) return false;
      }
    }
    const cx = main[0] * x + main[4] * y + main[8] * z + main[12];
    const cy = main[1] * x + main[5] * y + main[9] * z + main[13];
    const cw = main[3] * x + main[7] * y + main[11] * z + main[15];
    if (cw <= 0) return false;
    out[0] = ((cx / cw + 1) / 2) * width;
    out[1] = ((1 - cy / cw) / 2) * height;
    return out[0] > -width && out[0] < 2 * width && out[1] > -height && out[1] < 2 * height;
  }

  // Projects to CSS pixels in `out`; returns false when off the visible side or behind the camera.
  function project(lon, lat, alt) {
    const { fallback, t } = camera;
    const s = 1 + alt / R;
    const cl = Math.cos(lat * RAD);
    const x = Math.sin(lon * RAD) * cl * s, y = Math.sin(lat * RAD) * s, z = Math.cos(lon * RAD) * cl * s;
    if (t >= 1) return projectXYZ(x, y, z);
    let cx = 0, cy = 0, cw = 0;
    if (t > 0) {
      if (!projectXYZ(x, y, z)) return false;
      const { main } = camera;
      cx = main[0] * x + main[4] * y + main[8] * z + main[12];
      cy = main[1] * x + main[5] * y + main[9] * z + main[13];
      cw = main[3] * x + main[7] * y + main[11] * z + main[15];
    }
    const mx = (lon + 180) / 360;
    const my = (180 - Math.log(Math.tan(Math.PI / 4 + (Math.max(-85.05, Math.min(85.05, lat)) * RAD) / 2)) / RAD) / 360;
    // The flat (Mercator) matrix takes height in Mercator units: meters over the circumference at this latitude.
    const mz = alt / (EARTH_CIRCUMFERENCE * Math.max(0.01, Math.cos(lat * RAD)));
    const m = fallback;
    const fx = m[0] * mx + m[4] * my + m[8] * mz + m[12];
    const fy = m[1] * mx + m[5] * my + m[9] * mz + m[13];
    const fw = m[3] * mx + m[7] * my + m[11] * mz + m[15];
    cx = fx + (cx - fx) * t;
    cy = fy + (cy - fy) * t;
    cw = fw + (cw - fw) * t;
    if (cw <= 0) return false;
    out[0] = ((cx / cw + 1) / 2) * width;
    out[1] = ((1 - cy / cw) / 2) * height;
    return out[0] > -width && out[0] < 2 * width && out[1] > -height && out[1] < 2 * height;
  }

  function strokeSamples(path, points, scale) {
    let drawing = false;
    let lastX = 0;
    for (const [lon, lat, alt] of points) {
      if (!project(lon, lat, alt * scale)) { drawing = false; continue; }
      const [x, y] = out;
      if (drawing && Math.abs(x - lastX) < width * 0.6) path.lineTo(x, y);
      else path.moveTo(x, y);
      drawing = true;
      lastX = x;
    }
  }

  // --- Space view and orbit shells -----------------------------------------------------
  const SPACE_MAX = 40;
  const length = (v) => Math.hypot(v[0], v[1], v[2]);
  const scale3 = (v, k) => [v[0] * k, v[1] * k, v[2] * k];
  const normalize = (v) => scale3(v, 1 / (length(v) || 1));
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  // The camera's position in unscaled globe space (Earth radii).
  const worldEye = () => scale3(camera.eye, space);

  // Shrinks the map's own canvas (the globe image) to match the scaled scene.
  function applySpaceTransform() {
    const targets = [map.getCanvas(), viewer.querySelector(".wind-canvas")].filter(Boolean);
    if (space <= 1.0001 || !camera?.eye || camera.t < 1 || !projectXYZ(0, 0, 0, false)) {
      for (const target of targets) target.style.transform = "";
      return;
    }
    const d0 = length(camera.eye);
    const k = Math.tan(Math.asin(Math.min(1, 1 / (space * d0)))) / Math.tan(Math.asin(Math.min(1, 1 / d0)));
    for (const target of targets) {
      target.style.transformOrigin = `${out[0]}px ${out[1]}px`;
      target.style.transform = `scale(${k})`;
    }
  }

  function setSpace(value) {
    const entering = space <= 1 && value > 1;
    space = Math.max(1, Math.min(SPACE_MAX, value));
    if (entering) {
      document.dispatchEvent(new CustomEvent("globe:toast", { detail: {
        message: "Space view: keep zooming out to see every orbit.", seconds: 5 } }));
    }
    applySpaceTransform();
    if (entering || space <= 1) syncGpu();
    map.triggerRepaint();
    wake();
  }

  const atMinZoom = () => map.getZoom() <= map.getMinZoom() + 0.001;
  map.getContainer().addEventListener("wheel", (event) => {
    if (!enabled || !(space > 1 || (atMinZoom() && event.deltaY > 0))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    setSpace(space * Math.exp(Math.max(-60, Math.min(60, event.deltaY)) * 0.004));
  }, { capture: true, passive: false });
  document.querySelector("#zoom-out")?.addEventListener("click", (event) => {
    if (!enabled || !atMinZoom()) return;
    event.stopImmediatePropagation();
    setSpace(space * 1.8);
  }, { capture: true });
  document.querySelector("#zoom-in")?.addEventListener("click", (event) => {
    if (space <= 1) return;
    event.stopImmediatePropagation();
    setSpace(space / 1.8 < 1.05 ? 1 : space / 1.8);
  }, { capture: true });
  document.querySelector("#home-view")?.addEventListener("click", () => setSpace(1), { capture: true });

  // Silhouettes of the main orbit shells: where a sphere at that altitude meets the sky.
  function drawShells() {
    const eye = worldEye();
    const distance = length(eye);
    const side = normalize(Math.abs(eye[1]) < distance * 0.99 ? cross(eye, [0, 1, 0]) : cross(eye, [1, 0, 0]));
    const up = normalize(cross(eye, side));
    context.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    for (const shell of SHELLS) {
      const r = 1 + (shell.km * 1000) / R;
      if (distance <= r * 1.01) continue;
      const center = scale3(eye, (r * r) / (distance * distance));
      const rho = r * Math.sqrt(1 - (r * r) / (distance * distance));
      const ring = new Path2D();
      let top = null;
      for (let i = 0; i <= 120; i++) {
        const angle = (i / 120) * Math.PI * 2;
        const point = [0, 1, 2].map((axis) => center[axis] + rho * (Math.cos(angle) * side[axis] + Math.sin(angle) * up[axis]));
        if (!projectXYZ(point[0], point[1], point[2], false)) continue;
        if (i === 0) ring.moveTo(out[0], out[1]); else ring.lineTo(out[0], out[1]);
        if (!top || out[1] < top[1]) top = [out[0], out[1]];
      }
      const color = regimeColor(shell.km);
      context.globalCompositeOperation = "lighter";
      context.strokeStyle = color;
      context.globalAlpha = 0.4;
      context.lineWidth = 0.35;
      context.setLineDash([2, 5]);
      context.stroke(ring);
      context.setLineDash([]);
      context.globalCompositeOperation = "source-over";
      const globeCenter = projectXYZ(0, 0, 0, false) ? [out[0], out[1]] : null;
      const ringPixels = top && globeCenter ? Math.hypot(top[0] - globeCenter[0], top[1] - globeCenter[1]) : 0;
      if (top && top[1] > 14 && ringPixels > 70) {
        context.globalAlpha = 0.75;
        context.fillStyle = color;
        context.textAlign = "center";
        context.fillText(shell.label, top[0], top[1] - 5);
      }
      context.globalAlpha = 1;
    }
  }

  // --- Motion-graphics trails --------------------------------------------------------------------
  const SAT_TAIL_SECONDS = 240;
  // Points behind an object, newest first, each [lon, lat, drawnAltitude].
  function tailPoints(object, lon, lat, alt, zoom, wall) {
    const points = [[lon, lat, alt]];
    if (object.kind === "space") {
      if (!object.start) return points;
      const f = (wall - object.t0) / object.span;
      for (let k = 1; k <= 3; k++) {
        const fk = f - (k * SAT_TAIL_SECONDS * 1000) / 3 / object.span;
        const [plon, plat] = toLonLat(slerp(object.start, object.end, fk));
        points.push([plon, plat, object.alt + (object.endAlt - object.alt) * fk]);
      }
      return points;
    }
    const tailKm = Math.max(3, Math.min(900, 900 / 2 ** (zoom - 2)));
    if (object.route) {
      const back = arcKm([lon, lat], object.route.origin);
      if (back < 1) return points;
      const here = unit(lon, lat);
      const origin = unit(...object.route.origin);
      for (let k = 1; k <= 3; k++) {
        const [plon, plat] = toLonLat(slerp(here, origin, Math.min(1, (tailKm * k) / 3 / back)));
        points.push([plon, plat, bowHeight(object, plon, plat)]);
      }
    } else if (Number.isFinite(object.track)) {
      for (let k = 1; k <= 3; k++) {
        const [plon, plat] = travel(lon, lat, object.track + 180, (tailKm * 1000 * k) / 3);
        points.push([plon, plat, alt]);
      }
    }
    return points;
  }

  // Adds the tail's three segments to bands[0] (brightest, at the head) .. bands[2] (faintest).
  function addTail(bands, points) {
    let previous = null;
    for (let k = 0; k < points.length; k++) {
      const [plon, plat, palt] = points[k];
      const current = project(plon, plat, palt) ? [out[0], out[1]] : null;
      if (previous && current && Math.abs(current[0] - previous[0]) < width * 0.5) {
        bands[k - 1].moveTo(previous[0], previous[1]);
        bands[k - 1].lineTo(current[0], current[1]);
      }
      previous = current;
    }
  }

  // Pre-rendered glow sprites. Style 0: hot white core in a colored halo; 1: soft colored bloom.
  const sprites = new Map();
  function sprite(color, style) {
    const key = `${color}|${style}`;
    if (sprites.has(key)) return sprites.get(key);
    const size = 64;
    const image = document.createElement("canvas");
    image.width = image.height = size;
    const g = image.getContext("2d");
    const gradient = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    if (style === 0) {
      gradient.addColorStop(0, "rgba(255,255,255,1)");
      gradient.addColorStop(0.08, "rgba(255,255,255,0.9)");
      gradient.addColorStop(0.22, color);
      gradient.addColorStop(0.5, "rgba(0,0,0,0.0)");
      gradient.addColorStop(1, "rgba(0,0,0,0)");
    } else {
      gradient.addColorStop(0, "rgba(255,246,220,0.9)");
      gradient.addColorStop(0.18, color);
      gradient.addColorStop(1, "rgba(0,0,0,0)");
    }
    g.fillStyle = gradient;
    g.fillRect(0, 0, size, size);
    sprites.set(key, image);
    return image;
  }

  // --- Drawing ---------------------------------------------------------------------------------
  let hits = []; // [x, y, layerId, feature] from the last frame, for picking
  let drewThisFrame = false;

  function drawNow() {
    drewThisFrame = true;
    const ratio = devicePixelRatio || 1;
    const view = map.getCanvas();
    width = view.clientWidth;
    height = view.clientHeight;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    hits = [];
    if (!enabled || !camera) return;
    applySpaceTransform();

    const now = performance.now();
    const wall = Date.now();
    if (now - arcsBuiltAt > ARC_REBUILD_MS) rebuildArcs(now, wall);
    const filter = globe.featureFilter?.() ?? null;
    const zoom = map.getZoom();
    context.globalCompositeOperation = "lighter";
    context.lineCap = "round";
    context.lineJoin = "round";

    const motion = look === "motion";
    const arcScale = motion ? 1 : airScale;
    const picked = { flown: new Path2D(), ahead: new Path2D() };
    if (motion) {
      // Flown leg in three bands that brighten toward the aircraft; light flows along the leg ahead.
      const bands = [new Path2D(), new Path2D(), new Path2D()];
      const ahead = new Path2D();
      const hubs = new Map();
      for (const arc of arcs) {
        if (arc.selected) {
          strokeSamples(picked.flown, arc.flown, 1);
          strokeSamples(picked.ahead, arc.ahead, 1);
        } else {
          const n = arc.flown.length;
          for (let band = 0; band < 3; band++) {
            const from = Math.floor((band * (n - 1)) / 3);
            const to = Math.floor(((band + 1) * (n - 1)) / 3);
            strokeSamples(bands[band], arc.flown.slice(from, to + 1), 1);
          }
          strokeSamples(ahead, arc.ahead, 1);
        }
        for (const end of [arc.origin, arc.destination]) {
          const key = `${end[0].toFixed(3)},${end[1].toFixed(3)}`;
          const hub = hubs.get(key);
          if (hub) hub.count++; else hubs.set(key, { lon: end[0], lat: end[1], count: 1 });
        }
      }
      const fade = arcs.length > 2500 ? 0.7 : 1;
      context.setLineDash([]);
      context.lineWidth = 2.2;
      context.strokeStyle = `rgba(255, 170, 60, ${0.035 * fade})`;
      for (const band of bands) context.stroke(band);
      context.lineWidth = 0.55;
      [0.06, 0.16, 0.4].forEach((alpha, band) => {
        context.strokeStyle = `rgba(255, 214, 140, ${alpha * fade})`;
        context.stroke(bands[band]);
      });
      context.strokeStyle = `rgba(255, 226, 170, ${0.06 * fade})`;
      context.lineWidth = 0.5;
      context.stroke(ahead);
      context.setLineDash([1.2, 11]);
      context.lineDashOffset = -((now * 0.012) % 12.2);
      context.strokeStyle = `rgba(255, 240, 200, ${0.6 * fade})`;
      context.lineWidth = 1;
      context.stroke(ahead);
      context.setLineDash([]);
      context.lineDashOffset = 0;
      // Airports glow like city lights, brighter for busier hubs.
      for (const hub of hubs.values()) {
        if (!project(hub.lon, hub.lat, 0)) continue;
        const size = 3 + 2.2 * Math.log2(hub.count + 1);
        context.globalAlpha = 0.7;
        context.drawImage(sprite("#ffc768", 1), out[0] - size / 2, out[1] - size / 2, size, size);
      }
      context.globalAlpha = 1;
    } else {
      const flown = new Path2D();
      const ahead = new Path2D();
      for (const arc of arcs) {
        strokeSamples(arc.selected ? picked.flown : flown, arc.flown, arcScale);
        strokeSamples(arc.selected ? picked.ahead : ahead, arc.ahead, arcScale);
      }
      const fade = arcs.length > 2000 ? 0.75 : 1;
      context.setLineDash([]);
      context.strokeStyle = `rgba(255, 176, 64, ${0.07 * fade})`;
      context.lineWidth = 1.6;
      context.stroke(flown);
      context.strokeStyle = `rgba(255, 206, 120, ${0.5 * fade})`;
      context.lineWidth = 0.5;
      context.stroke(flown);
      context.setLineDash([3, 4]);
      context.strokeStyle = `rgba(255, 226, 170, ${0.2 * fade})`;
      context.lineWidth = 0.45;
      context.stroke(ahead);
    }
    context.setLineDash([]);
    context.strokeStyle = "rgba(255, 190, 92, 0.35)";
    context.lineWidth = 4;
    context.stroke(picked.flown);
    context.strokeStyle = "rgba(255, 214, 140, 1)";
    context.lineWidth = 1.4;
    context.stroke(picked.flown);
    context.setLineDash([5, 5]);
    context.lineDashOffset = motion ? -((now * 0.02) % 10) : 0;
    context.strokeStyle = "rgba(159, 232, 255, 0.95)";
    context.lineWidth = 1.2;
    context.stroke(picked.ahead);
    context.setLineDash([]);
    context.lineDashOffset = 0;

    // Objects at altitude, with a tether to the ground when close enough to read heights.
    context.globalCompositeOperation = "source-over";
    const tethers = new Path2D();
    let marker = null;
    const specks = []; // [x, y, alpha, color]
    const glints = []; // [x, y, size, color, kind]
    const trails = []; // [color, bands]
    let orbitRing = null; // [color, points] for a selected satellite
    for (const [id, layer] of layers) {
      const shapes = new Path2D();
      const trailBands = [new Path2D(), new Path2D(), new Path2D()];
      trails.push([layer.objects[0]?.kind === "space" ? layer.color : "#ffbf5e", trailBands]);
      for (const object of layer.objects) {
        if (filter && !filter(object.feature)) continue;
        if ((object.kind === "air" && gpuAircraft()) || (object.kind !== "air" && gpuSatellites())) {
          // Drawn by the GPU; here only the selection ring.
          if (selected?.layerId === id && selected.key === object.key) {
            const [slon, slat, salt] = drawnPosition(object, now, wall);
            if (project(slon, slat, salt)) marker = [out[0], out[1]];
          }
          continue;
        }
        const [lon, lat, trueAlt] = position(object, now, wall);
        const alt = object.kind !== "air" ? trueAlt
          : motion ? (object.route ? bowHeight(object, lon, lat) : trueAlt * 25) : trueAlt * airScale;
        if (!project(lon, lat, alt)) continue;
        const x = out[0];
        const y = out[1];
        if (x < -20 || y < -20 || x > width + 20 || y > height + 20) continue;
        hits.push([x, y, id, object.feature]);
        const isSelected = selected?.layerId === id && selected.key === object.key;
        if (isSelected) marker = [x, y];
        if ((!motion && zoom >= 4 && object.kind === "air" && alt > 0) || isSelected) {
          if (project(lon, lat, 0)) { tethers.moveTo(x, y); tethers.lineTo(out[0], out[1]); }
        }
        if (motion) {
          // A glint (white core, colored halo) leading a comet tail along the path just traveled.
          if (object.kind === "air") addTail(trailBands, tailPoints(object, lon, lat, alt, zoom, wall));
          if (isSelected && object.kind === "space" && object.start) {
            // Full orbit through the satellite's current motion, as a glowing ring.
            const omega = Math.acos(Math.max(-1, Math.min(1, object.start[0] * object.end[0] + object.start[1] * object.end[1] + object.start[2] * object.end[2])));
            if (omega > 1e-6) {
              const f0 = (wall - object.t0) / object.span;
              const ring = [];
              for (let i = 0; i <= 128; i++) {
                const [rlon, rlat] = toLonLat(slerp(object.start, object.end, f0 + ((i / 128) * 2 * Math.PI) / omega));
                ring.push([rlon, rlat, alt]);
              }
              orbitRing = [layer.color, ring];
            }
          }
          if (object.kind === "air") {
            glints.push([x, y, zoom < 3 ? 4.5 : zoom < 5 ? 6.5 : 10, object.route ? "#ffc56b" : layer.color, "air", 1]);
          } else {
            // Satellites sparkle softly in their orbit regime's color, sized by physical size.
            object.phase ??= Math.random() * Math.PI * 2;
            const sparkle = 0.65 + 0.35 * Math.sin(now * 0.004 + object.phase);
            // In space view the glints shrink with the scene so the Earth is not buried under them.
            const size = Math.max(1.2, ((zoom < 3 ? 3 : 4.5) + Math.min(4, Math.log2(1 + (object.size || 1)))) / Math.sqrt(space));
            glints.push([x, y, size, regimeColor(trueAlt / 1000), "space", sparkle]);
          }
        } else if (object.kind === "air" && Number.isFinite(object.track)) {
          // Screen heading from a point a little way along the track at the same altitude.
          const [lon2, lat2] = travel(lon, lat, object.track, 20000 / 2 ** Math.max(0, zoom - 3));
          let angle = 0;
          if (project(lon2, lat2, alt)) angle = Math.atan2(out[1] - y, out[0] - x);
          const size = zoom < 3 ? 3.2 : zoom < 6 ? 4.2 : 5.5;
          const c = Math.cos(angle), s = Math.sin(angle);
          shapes.moveTo(x + c * size * 1.4, y + s * size * 1.4);
          shapes.lineTo(x - c * size + s * size * 0.8, y - s * size - c * size * 0.8);
          shapes.lineTo(x - c * size * 0.4, y - s * size * 0.4);
          shapes.lineTo(x - c * size - s * size * 0.8, y - s * size + c * size * 0.8);
          shapes.closePath();
        } else if (object.kind === "space" && satTrue && object.size) {
          // True size: measure how many pixels a kilometer covers at the satellite itself.
          let pixelsPerMeter = 0;
          for (const bearing of [90, 0]) {
            const [lon2, lat2] = travel(lon, lat, bearing, 1000);
            if (project(lon2, lat2, alt)) pixelsPerMeter = Math.max(pixelsPerMeter, Math.hypot(out[0] - x, out[1] - y) / 1000);
          }
          const radius = (object.size * pixelsPerMeter) / 2;
          if (radius >= 0.5) {
            shapes.moveTo(x + radius, y);
            shapes.arc(x, y, radius, 0, Math.PI * 2);
          } else {
            specks.push([x, y, Math.max(SPECK_FLOOR, Math.min(1, Math.PI * radius * radius)), layer.color]);
          }
        } else {
          const size = object.kind === "space" ? (zoom < 3 ? 1.6 : 2.4) : 2.4;
          shapes.rect(x - size / 2, y - size / 2, size, size);
        }
      }
      context.fillStyle = layer.color;
      context.fill(shapes);
    }
    for (const [x, y, alpha, color] of specks) {
      context.globalAlpha = alpha;
      context.fillStyle = color;
      context.fillRect(x - 0.5, y - 0.5, 1, 1);
    }
    context.globalAlpha = 1;
    if (motion) {
      context.globalCompositeOperation = "lighter";
      // Comet tails: three segments fading away from the head.
      for (const [color, bands] of trails) {
        context.strokeStyle = color;
        [[0.55, 1.1], [0.25, 0.9], [0.09, 0.7]].forEach(([alpha, lineWidth], band) => {
          context.globalAlpha = alpha;
          context.lineWidth = lineWidth;
          context.stroke(bands[band]);
        });
      }
      if (orbitRing) {
        const ring = new Path2D();
        strokeSamples(ring, orbitRing[1], 1);
        context.strokeStyle = orbitRing[0];
        context.globalAlpha = 0.18;
        context.lineWidth = 5;
        context.stroke(ring);
        context.globalAlpha = 0.75;
        context.lineWidth = 1.1;
        context.stroke(ring);
      }
      // Heads. Dense views would add up to solid white, so each glint dims as their number grows,
      // but aircraft stay bright enough to pick out from the route lines.
      const counts = { air: 0, space: 0 };
      for (const glint of glints) counts[glint[4]]++;
      const alpha = { air: Math.max(0.55, Math.min(1, 3000 / Math.max(1, counts.air))), space: Math.max(0.3, Math.min(1, 2500 / Math.max(1, counts.space))) };
      for (const [x, y, size, color, kind, sparkle] of glints) {
        context.globalAlpha = alpha[kind] * sparkle;
        context.drawImage(sprite(color, 0), x - size / 2, y - size / 2, size, size);
      }
      context.globalCompositeOperation = "source-over";
      context.globalAlpha = 1;
    }
    if (camera.t >= 1 && camera.eye) {
      const hasSatellites = [...layers.values()].some((layer) => layer.objects[0]?.kind === "space");
      if (hasSatellites && (zoom < 3 || space > 1)) drawShells();
    }
    context.strokeStyle = "rgba(220, 240, 255, 0.28)";
    context.lineWidth = 0.7;
    context.stroke(tethers);
    if (marker) {
      context.strokeStyle = "#7be5fb";
      context.lineWidth = 2;
      context.beginPath();
      context.arc(marker[0], marker[1], 11, 0, Math.PI * 2);
      context.stroke();
    }
  }

  // Keep objects moving while the map itself is idle.
  let frame = null;
  let lastIdleDraw = 0;
  function loop(time) {
    frame = null;
    if (!enabled || !layers.size) return;
    // Motion is slow at globe scale, so idle repaints run at 20 fps there and 30 fps closer in.
    const interval = map.getZoom() < 4 ? 50 : 33;
    if (!drewThisFrame && time - lastIdleDraw > interval && camera) {
      lastIdleDraw = time;
      map.triggerRepaint();
    }
    drewThisFrame = false;
    frame = requestAnimationFrame(loop);
  }
  function wake() {
    if (!frame) frame = requestAnimationFrame(loop);
    map.triggerRepaint();
  }

  // --- Picking ---------------------------------------------------------------------------------
  data.pickers?.push((point) => {
    if (!enabled || !camera) return null;
    let best = null;
    let bestDistance = 81; // 9 px
    for (const hit of hits) {
      const distance = (hit[0] - point.x) ** 2 + (hit[1] - point.y) ** 2;
      if (distance < bestDistance) { bestDistance = distance; best = hit; }
    }
    // Objects drawn by the GPU are projected only when someone clicks.
    const now = performance.now();
    const wall = Date.now();
    const filter = globe.featureFilter?.() ?? null;
    const onGpu = gpuSatellites();
    for (const [id, layer] of layers) {
      for (const object of layer.objects) {
        if (object.kind === "air" ? !gpuReady : !onGpu) continue;
        if (filter && !filter(object.feature)) continue;
        const [lon, lat, alt] = drawnPosition(object, now, wall);
        if (!project(lon, lat, object.kind === "air" ? alt : alt)) continue;
        const distance = (out[0] - point.x) ** 2 + (out[1] - point.y) ** 2;
        if (distance < bestDistance) { bestDistance = distance; best = [out[0], out[1], id, object.feature]; }
      }
    }
    return best ? { layerId: best[2], feature: best[3] } : null;
  });

  // --- Controls --------------------------------------------------------------------------------
  function save() {
    localStorage.setItem(STORE, JSON.stringify({ enabled, scale: airScale, satSize: satTrue ? "true" : "marker", look }));
  }
  function setEnabled(on) {
    enabled = on;
    if (toggle) toggle.checked = on;
    for (const id of layers.keys()) dimGround(id, on);
    for (const name of ["route-flown", "route-flown-glow"]) {
      if (map.getLayer(name)) map.setLayoutProperty(name, "visibility", on ? "none" : "visible");
    }
    if (map.getLayer("track-route")) map.setFilter("track-route", ["==", ["geometry-type"], on ? "Hidden" : "LineString"]);
    save();
    if (!on) context.clearRect(0, 0, canvas.width, canvas.height);
    if (gpuReady) gpu.setState({ enabled: on });
    wake();
  }
  toggle?.addEventListener("change", () => setEnabled(toggle.checked));
  function syncLook() {
    if (lookSelect) { lookSelect.value = look; lookSelect.disabled = false; }
    for (const control of [satSelect, scaleSelect]) {
      const row = control?.closest("label");
      if (row) row.hidden = look === "motion";
    }
  }
  lookSelect?.addEventListener("change", () => {
    look = lookSelect.value === "true" ? "true" : "motion";
    arcsBuiltAt = 0;
    syncLook();
    save();
    syncGpu();
    wake();
  });
  syncLook();
  satSelect?.addEventListener("change", () => {
    satTrue = satSelect.value !== "marker";
    save();
    syncGpu();
    wake();
  });
  scaleSelect?.addEventListener("change", () => {
    airScale = Number(scaleSelect.value) || 1;
    save();
    if (gpuReady) gpu.setState({ airScale });
    wake();
  });
  setEnabled(enabled);

  return { setEnabled, get enabled() { return enabled; } };
}
