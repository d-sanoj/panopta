// Marked places and the distance between them, from the command bar:
//   "dallas and new york", "mark paris, berlin and rome"  → a labelled pin on each, view framed on all
//   "distance", "how far"                                  → great-circle links between the pins, in order
//   "distance from dallas to new york"                     → both at once
//   "clear pins"                                           → remove them

import { Marker } from "./vendor/maplibre-gl.mjs";

const EARTH_KM = 6371.0088;
const JET_KMH = 850;
const SOURCE = "pins-link";
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

const rad = (deg) => (deg * Math.PI) / 180;

function unit([lon, lat]) {
  return [Math.cos(rad(lat)) * Math.cos(rad(lon)), Math.cos(rad(lat)) * Math.sin(rad(lon)), Math.sin(rad(lat))];
}

export function greatCircleKm(a, b) {
  const p = unit(a), q = unit(b);
  const cross = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  return EARTH_KM * Math.atan2(Math.hypot(...cross), p[0] * q[0] + p[1] * q[1] + p[2] * q[2]);
}

// Points along the great circle, longitudes unwrapped so the line never jumps across the map.
function arc(a, b, steps = 96) {
  const p = unit(a), q = unit(b);
  const omega = Math.acos(Math.max(-1, Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])));
  const points = [];
  let previous = null;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    let v;
    if (omega < 1e-9) v = p;
    else {
      const s = Math.sin(omega);
      const wa = Math.sin((1 - t) * omega) / s, wb = Math.sin(t * omega) / s;
      v = [p[0] * wa + q[0] * wb, p[1] * wa + q[1] * wb, p[2] * wa + q[2] * wb];
    }
    let lon = (Math.atan2(v[1], v[0]) * 180) / Math.PI;
    const lat = (Math.atan2(v[2], Math.hypot(v[0], v[1])) * 180) / Math.PI;
    if (previous !== null) while (lon - previous > 180) lon -= 360;
    if (previous !== null) while (lon - previous < -180) lon += 360;
    previous = lon;
    points.push([lon, lat]);
  }
  return points;
}

export function formatDistance(km) {
  const miles = km / 1.609344;
  const n = (value) => Math.round(value).toLocaleString();
  return km < 10 ? `${km.toFixed(1)} km (${miles.toFixed(1)} mi)` : `${n(km)} km (${n(miles)} mi)`;
}

function flightTime(km) {
  const hours = km / JET_KMH + 0.5; // cruise plus climb, approach and taxi
  const h = Math.floor(hours), m = Math.round((hours - h) * 60);
  return h ? `${h} h ${String(m).padStart(2, "0")} min` : `${m} min`;
}

function element(className, text) {
  const node = document.createElement("div");
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Splits "dallas and new york", "paris, berlin & rome", "tokyo vs osaka" into place names. */
export function splitPlaces(text) {
  return text.split(/\s*(?:,|;|&|\band\b|\bvs\.?|\bversus\b|\bto\b|\bfrom\b)\s*/i).map((part) => part.trim()).filter(Boolean);
}

export function mountPins(map, { api, fly }) {
  const pins = []; // { name, lngLat, marker }
  let labels = [];
  let linked = false;

  map.addSource(SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({
    id: `${SOURCE}-glow`, type: "line", source: SOURCE,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#ffcf6b", "line-width": 9, "line-opacity": 0.22, "line-blur": 6 },
  });
  map.addLayer({
    id: SOURCE, type: "line", source: SOURCE,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#ffd88a", "line-width": 2.4, "line-dasharray": [2, 1.4] },
  });

  async function lookup(name) {
    const response = await fetch(`${api}/places?q=${encodeURIComponent(name)}`);
    const results = await response.json().catch(() => []);
    const hit = Array.isArray(results) ? results.find((item) => item.geometry?.type === "Point") : null;
    if (!hit) return null;
    return { name: hit.properties.title || name, lngLat: hit.geometry.coordinates };
  }

  function keepOnTop() {
    for (const id of [`${SOURCE}-glow`, SOURCE]) if (map.getLayer(id)) map.moveLayer(id);
  }

  function redrawPins() {
    pins.forEach((pin, index) => {
      pin.marker.getElement().querySelector(".pin-letter").textContent = LETTERS[index] ?? "•";
    });
  }

  function addPin({ name, lngLat }) {
    const node = element("place-pin");
    node.append(element("pin-letter"), element("pin-name", name.split(",")[0]));
    node.title = name;
    const marker = new Marker({ element: node, anchor: "bottom" }).setLngLat(lngLat).addTo(map);
    pins.push({ name, lngLat, marker });
    redrawPins();
  }

  function frame(points) {
    if (points.length === 1) { fly({ center: points[0], zoom: Math.max(map.getZoom(), 9), pitch: 0 }); return; }
    // Unwrap longitudes around the first point so a Pacific crossing frames the short way.
    const base = points[0][0];
    const lons = points.map(([lon]) => { let l = lon; while (l - base > 180) l -= 360; while (l - base < -180) l += 360; return l; });
    const lats = points.map(([, lat]) => lat);
    const span = Math.max(Math.max(...lons) - Math.min(...lons), Math.max(...lats) - Math.min(...lats));
    if (span > 120) {
      // Far apart: show the whole globe around the midpoint instead of a stretched box.
      const mid = arc(points[0], points[points.length - 1], 2)[1];
      fly({ center: mid, zoom: 1.4, pitch: 0, bearing: 0 });
      return;
    }
    const pad = Math.min(120, Math.max(60, window.innerWidth / 10));
    map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]],
      { padding: { top: pad, bottom: pad, left: pad + 220, right: pad + 240 }, maxZoom: 9, pitch: 0, bearing: 0, duration: 2200 });
  }

  function clearLinks() {
    for (const marker of labels) marker.remove();
    labels = [];
    map.getSource(SOURCE)?.setData({ type: "FeatureCollection", features: [] });
    linked = false;
  }

  function link() {
    clearLinks();
    if (pins.length < 2) return null;
    const features = [];
    const legs = [];
    for (let i = 1; i < pins.length; i++) {
      const a = pins[i - 1].lngLat, b = pins[i].lngLat;
      const km = greatCircleKm(a, b);
      const line = arc(a, b);
      features.push({ type: "Feature", geometry: { type: "LineString", coordinates: line }, properties: { km } });
      const middle = line[Math.floor(line.length / 2)];
      const tag = element("distance-tag", formatDistance(km));
      labels.push(new Marker({ element: tag }).setLngLat(middle).addTo(map));
      legs.push({ from: pins[i - 1].name.split(",")[0], to: pins[i].name.split(",")[0], km });
    }
    map.getSource(SOURCE).setData({ type: "FeatureCollection", features });
    keepOnTop();
    linked = true;
    return legs;
  }

  function describe(legs) {
    const total = legs.reduce((sum, leg) => sum + leg.km, 0);
    if (legs.length === 1) {
      const [leg] = legs;
      return `${leg.from} → ${leg.to}: ${formatDistance(leg.km)} in a straight line over the Earth's curve · about ${flightTime(leg.km)} by jet.`;
    }
    return `${legs.map((leg) => `${leg.from} → ${leg.to} ${formatDistance(leg.km)}`).join(" · ")} · total ${formatDistance(total)}.`;
  }

  /** Mark places by name. `append` keeps the pins already on the map. Returns a sentence for the user. */
  async function mark(names, { append = false } = {}) {
    if (!append) clear();
    const found = await Promise.all(names.slice(0, 12).map((name) => lookup(name).catch(() => null)));
    const missing = names.filter((_, index) => !found[index]);
    for (const place of found) if (place) addPin(place);
    if (!pins.length) return `No place found for ${names.map((name) => `"${name}"`).join(", ")}.`;
    if (linked) link();
    frame(pins.map((pin) => pin.lngLat));
    const shown = found.filter(Boolean).map((place) => place.name.split(",")[0]);
    const note = missing.length ? ` Not found: ${missing.join(", ")}.` : "";
    const hint = pins.length >= 2 && !linked ? ' Say "distance" to link them.' : "";
    return `Marked ${shown.join(", ")}.${note}${hint}`;
  }

  async function distance(names = []) {
    if (names.length >= 2) await mark(names);
    else if (names.length === 1) await mark(names, { append: true });
    if (pins.length < 2) return 'Mark two places first, for example "dallas and new york", then say "distance".';
    const legs = link();
    frame(pins.map((pin) => pin.lngLat));
    return describe(legs);
  }

  function clear() {
    clearLinks();
    for (const pin of pins) pin.marker.remove();
    pins.length = 0;
  }

  return { mark, distance, clear, lookup, get count() { return pins.length; } };
}
