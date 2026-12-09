// Tracking and inspection: follow a moving feature with a trail, chase view, nearby search,
// satellite orbits and passes, flight routes, layer filters, detection boxes and a viewport summary.

import { mountFlightView } from "./flight-view.js";

const empty = { type: "FeatureCollection", features: [] };
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const KEYS = ["ICAO address", "NORAD ID", "MMSI"];
const FLIGHT_LAYERS = new Set(["flights", "military-flights", "emergency-squawks", "sdr"]);
const NEARBY_RADII = [25, 100, 250, 1000];
const TRAIL_LIMIT = 240;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, onClick, pressed) {
  const node = el("button", label);
  node.type = "button";
  if (pressed !== undefined) node.setAttribute("aria-pressed", String(pressed));
  node.addEventListener("click", onClick);
  return node;
}

const SHORT_KEYS = { "ICAO address": "icao", "NORAD ID": "norad", MMSI: "mmsi" };

function identity(feature) {
  const props = feature.properties ?? {};
  for (const key of KEYS) if (props[key] !== undefined && props[key] !== null) return `${SHORT_KEYS[key]}-${props[key]}`;
  return `title-${String(props.title ?? "").trim()}`;
}

function matches(feature, key) {
  return identity(feature) === key;
}

function heading(props) {
  const value = Number(props["Track (°)"] ?? props["Course (°)"]);
  return Number.isFinite(value) ? value : null;
}

function distanceKm([lon1, lat1], [lon2, lat2]) {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
}

// Points along the great circle between two coordinates, for a route arc.
function greatCircle([lon1, lat1], [lon2, lat2], steps = 64) {
  const rad = Math.PI / 180;
  const [p1, l1, p2, l2] = [lat1 * rad, lon1 * rad, lat2 * rad, lon2 * rad];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2));
  if (!d) return [[lon1, lat1], [lon2, lat2]];
  const points = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const a = Math.sin((1 - f) * d) / Math.sin(d);
    const b = Math.sin(f * d) / Math.sin(d);
    const x = a * Math.cos(p1) * Math.cos(l1) + b * Math.cos(p2) * Math.cos(l2);
    const y = a * Math.cos(p1) * Math.sin(l1) + b * Math.cos(p2) * Math.sin(l2);
    const z = a * Math.sin(p1) + b * Math.sin(p2);
    points.push([Math.atan2(y, x) / rad, Math.atan2(z, Math.hypot(x, y)) / rad]);
  }
  // Keep the line continuous across the antimeridian.
  for (let i = 1; i < points.length; i++) {
    while (points[i][0] - points[i - 1][0] > 180) points[i][0] -= 360;
    while (points[i][0] - points[i - 1][0] < -180) points[i][0] += 360;
  }
  return points;
}

function shortTime(iso) {
  const date = new Date(iso);
  return date.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
}

export function mountTracking(map, globe) {
  const data = globe.dataLayers;
  const api = data.apiBase;
  const viewer = document.querySelector(".viewer");
  const say = (message, seconds = 4) => document.dispatchEvent(new CustomEvent("globe:toast", { detail: { message, seconds } }));
  // Aircraft get a real chase camera at their altitude, with a 3D model, flown path and flight panel.
  const flightView = mountFlightView(map, { api, say });
  const isFlight = (layerId) => FLIGHT_LAYERS.has(layerId);
  document.addEventListener("flightview:stop", () => {
    if (tracked?.chase) { tracked.chase = false; chaseButton.setAttribute("aria-pressed", "false"); refreshCardButtons(); }
  });

  // Sources for trail, orbit ring and route arc. They sit above the data overlays.
  map.addSource("track-trail", { type: "geojson", data: empty, lineMetrics: true });
  map.addSource("track-orbit", { type: "geojson", data: empty });
  map.addSource("track-route", { type: "geojson", data: empty });
  map.addSource("track-target", { type: "geojson", data: empty });
  map.addLayer({ id: "track-orbit", type: "line", source: "track-orbit",
    paint: { "line-color": "#ffd166", "line-width": 1.6, "line-dasharray": [2, 2], "line-opacity": 0.9 } });
  // Flight route: the leg flown fades in from the origin; the leg ahead is dashed to the destination.
  map.addSource("route-flown", { type: "geojson", data: empty, lineMetrics: true });
  map.addLayer({ id: "route-flown-glow", type: "line", source: "route-flown", layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-width": 7, "line-blur": 4, "line-gradient": ["interpolate", ["linear"], ["line-progress"],
      0, "rgba(255,190,92,0)", 1, "rgba(255,190,92,0.45)"] } });
  map.addLayer({ id: "route-flown", type: "line", source: "route-flown", layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-width": 2.6, "line-gradient": ["interpolate", ["linear"], ["line-progress"],
      0, "rgba(255,214,140,0.25)", 1, "rgba(255,190,92,1)"] } });
  map.addLayer({ id: "track-route", type: "line", source: "track-route", filter: ["==", ["geometry-type"], "LineString"],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#9fe8ff", "line-width": 2, "line-dasharray": [1.5, 2.2], "line-opacity": 0.9 } });
  map.addLayer({ id: "track-route-ends", type: "circle", source: "track-route", filter: ["==", ["geometry-type"], "Point"],
    paint: { "circle-color": ["match", ["get", "role"], "origin", "#ffbe5c", "#9fe8ff"], "circle-radius": 6,
      "circle-stroke-color": "#07131f", "circle-stroke-width": 2 } });
  map.addLayer({ id: "track-route-labels", type: "symbol", source: "track-route", filter: ["==", ["geometry-type"], "Point"],
    layout: { "text-field": ["format", ["get", "label"], { "font-scale": 1.05 }, "\n", {}, ["get", "place"], { "font-scale": 0.78 }],
      "text-size": 12, "text-offset": [0, 1.1], "text-anchor": "top", "text-allow-overlap": true },
    paint: { "text-color": "#ffffff", "text-halo-color": "#07131f", "text-halo-width": 1.6 } });
  map.addLayer({ id: "track-trail", type: "line", source: "track-trail",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-width": 3, "line-gradient": ["interpolate", ["linear"], ["line-progress"], 0, "rgba(123,229,251,0)", 1, "rgba(123,229,251,0.95)"] } });
  map.addLayer({ id: "track-target", type: "circle", source: "track-target",
    paint: { "circle-radius": 14, "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": "#7be5fb", "circle-stroke-width": 2 } });

  // --- Tracking ------------------------------------------------------------------------------
  let tracked = null; // { layerId, key, title, trail: [[lon, lat]], chase }
  let lastPicked = null; // { layer, feature }
  const badge = el("div", null, "track-badge");
  badge.hidden = true;
  const badgeLabel = el("span");
  const chaseButton = button("Chase", () => setChase(!tracked?.chase), false);
  badge.append(badgeLabel, chaseButton, button("Stop", () => stopTracking()));
  viewer.append(badge);

  function syncUrl() {
    const url = new URL(location.href);
    if (tracked) url.searchParams.set("track", `${tracked.layerId}:${tracked.key}`);
    else url.searchParams.delete("track");
    history.replaceState(history.state, "", url.href.replace(/%2C/gi, ",").replace(/%3A/gi, ":"));
    document.dispatchEvent(new CustomEvent("globe:statechange"));
  }

  function drawTrail() {
    const trail = tracked?.trail ?? [];
    map.getSource("track-trail").setData(trail.length > 1
      ? { type: "Feature", geometry: { type: "LineString", coordinates: trail }, properties: {} }
      : empty);
    const last = trail.at(-1);
    map.getSource("track-target").setData(last ? { type: "Feature", geometry: { type: "Point", coordinates: last }, properties: {} } : empty);
  }

  function follow(feature, { instant = false } = {}) {
    if (tracked?.chase && isFlight(tracked.layerId) && flightView.active) { flightView.update(feature); return; }
    const position = feature.geometry.coordinates;
    const options = { center: position };
    if (tracked.chase) {
      const course = heading(feature.properties);
      Object.assign(options, { pitch: 72, zoom: Math.max(map.getZoom(), 11) });
      if (course !== null) options.bearing = course;
    }
    if (instant || reduceMotion.matches) map.jumpTo(options);
    else map.easeTo({ ...options, duration: 1200 });
  }

  function startTracking(layerId, feature, { quiet = false } = {}) {
    if (feature.geometry?.type !== "Point") return say("Only point features can be tracked.");
    const key = identity(feature);
    tracked = { layerId, key, title: feature.properties.title, trail: [feature.geometry.coordinates], chase: false };
    badgeLabel.textContent = `Tracking ${feature.properties.title}`;
    chaseButton.setAttribute("aria-pressed", "false");
    badge.hidden = false;
    drawTrail();
    follow(feature);
    syncUrl();
    if (!quiet) say(`Tracking ${feature.properties.title}. The camera follows each update.`);
    refreshCardButtons();
  }

  function stopTracking() {
    if (!tracked) return;
    const wasFlightView = flightView.active;
    tracked = null;
    if (wasFlightView) flightView.stop();
    badge.hidden = true;
    drawTrail();
    map.easeTo({ pitch: Math.min(map.getPitch(), 45), duration: reduceMotion.matches ? 0 : 600 });
    syncUrl();
    refreshCardButtons();
  }

  function setChase(on) {
    if (!tracked) return;
    tracked.chase = on;
    chaseButton.setAttribute("aria-pressed", String(on));
    const current = data.features(tracked.layerId).find((item) => matches(item, tracked.key));
    if (isFlight(tracked.layerId)) {
      if (on && current && !flightView.start(current)) { tracked.chase = false; chaseButton.setAttribute("aria-pressed", "false"); }
      if (!on && flightView.active) flightView.stop();
      refreshCardButtons();
      return;
    }
    if (current) follow(current);
    if (!on) map.easeTo({ pitch: 0, bearing: 0, duration: reduceMotion.matches ? 0 : 800 });
    refreshCardButtons();
  }

  document.addEventListener("globe:layerdata", (event) => {
    const { id, features } = event.detail;
    if (pendingTrack && pendingTrack.layerId === id) {
      const found = features.find((item) => matches(item, pendingTrack.key));
      if (found) startTracking(id, found, { quiet: true });
      pendingTrack = null;
    }
    if (tracked?.layerId === id) {
      const current = features.find((item) => matches(item, tracked.key));
      if (!current) {
        say(`${tracked.title} is no longer in the feed.`);
        stopTracking();
      } else {
        const last = tracked.trail.at(-1);
        const position = current.geometry.coordinates;
        if (!last || last[0] !== position[0] || last[1] !== position[1]) {
          // Unwrap longitude so the trail stays continuous across the antimeridian.
          const unwrapped = [...position];
          if (last) while (unwrapped[0] - last[0] > 180) unwrapped[0] -= 360;
          if (last) while (unwrapped[0] - last[0] < -180) unwrapped[0] += 360;
          tracked.trail.push(unwrapped);
          if (tracked.trail.length > TRAIL_LIMIT) tracked.trail.shift();
        }
        drawTrail();
        follow(current);
      }
    }
    applyFilters();
    if (detectOn) scheduleDetection();
  });

  // Resume a tracked target from a share link once its layer delivers data.
  let pendingTrack = null;
  const trackParam = new URLSearchParams(location.search).get("track");
  if (trackParam && trackParam.includes(":")) {
    const split = trackParam.indexOf(":");
    pendingTrack = { layerId: trackParam.slice(0, split), key: trackParam.slice(split + 1) };
    data.whenReady(() => {
      if (!data.isActive(pendingTrack.layerId)) data.setLayer(pendingTrack.layerId, true);
      const found = data.features(pendingTrack.layerId).find((item) => matches(item, pendingTrack.key));
      if (found) {
        startTracking(pendingTrack.layerId, found, { quiet: true });
        pendingTrack = null;
      }
    });
  }

  // --- Feature card actions ------------------------------------------------------------------
  let card = null; // { layer, feature, actions, details, isCurrent }

  function panel(title) {
    const box = el("section", null, "feature-panel");
    box.append(el("h3", title));
    return box;
  }

  function replacePanel(name, node) {
    card?.details.querySelector(`[data-panel="${name}"]`)?.remove();
    if (!node) return;
    node.dataset.panel = name;
    card.details.prepend(node);
  }

  function refreshCardButtons() {
    if (!card || !card.isCurrent()) return;
    const { layer, feature, actions } = card;
    actions.replaceChildren();
    const isTracked = tracked && tracked.layerId === layer.id && matches(feature, tracked.key);
    if (feature.geometry?.type === "Point") {
      actions.append(button(isTracked ? "Stop tracking" : "Track", () => (isTracked ? stopTracking() : startTracking(layer.id, feature)), Boolean(isTracked)));
      if (isFlight(layer.id)) {
        // One click from the card to the cockpit-side view.
        actions.append(button(isTracked && tracked.chase ? "Leave flight view" : "Flight view", () => {
          if (isTracked && tracked.chase) return setChase(false);
          if (!isTracked) startTracking(layer.id, feature, { quiet: true });
          setChase(true);
        }, Boolean(isTracked && tracked.chase)));
      } else if (isTracked) actions.append(button("Chase view", () => setChase(!tracked.chase), tracked.chase));
      actions.append(button("Nearby", () => showNearby(feature, 100)));
    }
    const norad = feature.properties["NORAD ID"];
    if (norad) {
      actions.append(button("Orbit", () => showOrbit(norad, feature.properties.title)));
      actions.append(button("Passes here", () => showPasses(norad)));
    }
  }

  document.addEventListener("globe:featurepicked", (event) => {
    card = event.detail;
    lastPicked = { layer: card.layer, feature: card.feature };
    refreshCardButtons();
    // Selecting a flight draws where it came from and where it is going. The camera does not move.
    const callSign = String(card.feature.properties.title ?? "").trim();
    if (FLIGHT_LAYERS.has(card.layer.id) && /^[A-Z]{2,3}[0-9][A-Z0-9]{0,4}$/i.test(callSign)) {
      showRoute(callSign, card.layer.id, card.feature);
    } else clearRoute();
  });
  document.querySelector("#close-feature")?.addEventListener("click", () => clearRoute());

  document.addEventListener("globe:track-selected", () => {
    if (tracked) return stopTracking();
    if (!lastPicked) return say("Select a moving feature first, then press T.");
    startTracking(lastPicked.layer.id, lastPicked.feature);
  });

  function showNearby(feature, radius) {
    const self = identity(feature);
    const fresh = data.loaded().flatMap(({ features }) => features).find((item) => identity(item) === self);
    const origin = (fresh ?? feature).geometry.coordinates;
    const box = panel("Nearby");
    const select = el("select");
    for (const value of NEARBY_RADII) {
      const option = el("option", `${value.toLocaleString()} km`);
      option.value = value;
      option.selected = value === radius;
      select.append(option);
    }
    select.addEventListener("change", () => showNearby(feature, Number(select.value)));
    box.firstChild.append(select);
    const hits = [];
    for (const { layer, features } of data.loaded()) {
      for (const item of features) {
        if (item.geometry?.type !== "Point" || identity(item) === self) continue;
        const km = distanceKm(origin, item.geometry.coordinates);
        if (km > 0.001 && km <= radius) hits.push({ layer, item, km });
      }
    }
    hits.sort((a, b) => a.km - b.km);
    if (!hits.length) box.append(el("p", "Nothing from the loaded layers within this radius."));
    const list = el("ol");
    for (const { layer, item, km } of hits.slice(0, 25)) {
      const row = el("li");
      const link = button(item.properties.title || "Untitled", () => {
        map.easeTo({ center: item.geometry.coordinates, duration: reduceMotion.matches ? 0 : 900 });
        data.openFeature(layer.id, item);
      });
      link.className = "linkish";
      row.append(link, document.createTextNode(` · ${layer.name} · ${km < 10 ? km.toFixed(1) : Math.round(km)} km`));
      list.append(row);
    }
    if (hits.length) box.append(list);
    if (hits.length > 25) box.append(el("p", `${hits.length - 25} more not shown.`));
    replacePanel("nearby", box);
  }

  async function showOrbit(norad, name) {
    try {
      const response = await fetch(`${api}/satellites/${norad}/orbit`);
      if (!response.ok) throw new Error();
      const feature = await response.json();
      map.getSource("track-orbit").setData(feature);
      const period = feature.properties?.["Period (min)"];
      say(`${name}: one orbit${period ? ` (${period} min)` : ""} drawn ahead of its current position.`);
    } catch {
      say("Orbit data is unavailable for this satellite right now.");
    }
  }

  async function showPasses(norad) {
    const { lat, lng } = map.getCenter().wrap();
    const box = panel(`Passes over ${lat.toFixed(2)}, ${lng.toFixed(2)}`);
    box.append(el("p", "Computing the next 48 hours…"));
    replacePanel("passes", box);
    const expected = card;
    try {
      const response = await fetch(`${api}/satellites/${norad}/passes?lat=${lat.toFixed(3)}&lon=${lng.toFixed(3)}`);
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (card !== expected || !expected.isCurrent()) return;
      box.replaceChildren(el("h3", `Passes over ${lat.toFixed(2)}, ${lng.toFixed(2)} (map center)`));
      if (!result.passes.length) box.append(el("p", "No passes above 10° in the next 48 hours."));
      else {
        const table = el("table");
        const head = el("tr");
        for (const label of ["Rise", "Peak", "Set", ""]) head.append(el("th", label));
        table.append(head);
        for (const pass of result.passes) {
          const row = el("tr", null, pass.visible ? "visible-pass" : "");
          row.append(
            el("td", `${shortTime(pass.rise)} ${pass.rise_direction}`),
            el("td", `${pass.peak_elevation}° ${pass.peak_direction}`),
            el("td", `${new Date(pass.set).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ${pass.set_direction}`),
            el("td", pass.visible ? "visible" : ""),
          );
          table.append(row);
        }
        box.append(table, el("p", result.note));
      }
    } catch {
      box.replaceChildren(el("h3", "Passes"), el("p", "Pass predictions are unavailable right now."));
    }
  }

  let activeRoute = null; // { layerId, key, origin, destination }

  function announceRoute() {
    const detail = activeRoute?.origin && activeRoute?.destination ? {
      key: activeRoute.address, origin: [activeRoute.origin.lon, activeRoute.origin.lat],
      destination: [activeRoute.destination.lon, activeRoute.destination.lat],
    } : null;
    document.dispatchEvent(new CustomEvent("globe:route-selected", { detail }));
  }

  function clearRoute() {
    if (activeRoute) { activeRoute = null; announceRoute(); }
    map.getSource("track-route").setData(empty);
    map.getSource("route-flown").setData(empty);
  }

  function drawRoute(position) {
    if (!activeRoute) return;
    const { origin, destination } = activeRoute;
    const features = [];
    const ends = [];
    if (origin) ends.push({ ...origin, role: "origin" });
    if (destination) ends.push({ ...destination, role: "destination" });
    for (const airport of ends) {
      features.push({ type: "Feature", geometry: { type: "Point", coordinates: [airport.lon, airport.lat] },
        properties: { role: airport.role, label: airport.iata || airport.icao || airport.name || "",
          place: [airport.city, airport.country].filter(Boolean).join(", ") } });
    }
    if (destination) {
      const from = position ?? (origin ? [origin.lon, origin.lat] : null);
      if (from) features.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: greatCircle(from, [destination.lon, destination.lat]) } });
    }
    map.getSource("track-route").setData({ type: "FeatureCollection", features });
    const to = position ?? (destination ? [destination.lon, destination.lat] : null);
    map.getSource("route-flown").setData(origin && to
      ? { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: greatCircle([origin.lon, origin.lat], to) } }
      : empty);
  }

  // Keep the arcs attached to the aircraft as its position updates.
  document.addEventListener("globe:layerdata", (event) => {
    if (!activeRoute || event.detail.id !== activeRoute.layerId) return;
    const current = event.detail.features.find((item) => matches(item, activeRoute.key));
    if (current) drawRoute(current.geometry.coordinates);
  });

  async function showRoute(callSign, layerId, feature) {
    const expected = card;
    clearRoute();
    try {
      const response = await fetch(`${api}/flights/${encodeURIComponent(callSign)}/route`);
      if (card !== expected) return;
      if (response.status === 404) {
        const box = panel("Route");
        box.append(el("p", `No published route for ${callSign}.`));
        replacePanel("route", box);
        return;
      }
      if (!response.ok) throw new Error();
      const route = await response.json();
      if (card !== expected) return;
      const usable = (airport) => (airport && Number.isFinite(airport.lat) && Number.isFinite(airport.lon) ? airport : null);
      activeRoute = { layerId, key: identity(feature), address: String(feature.properties["ICAO address"] ?? feature.properties.title ?? ""),
        origin: usable(route.origin), destination: usable(route.destination) };
      announceRoute();
      drawRoute(feature.geometry?.type === "Point" ? feature.geometry.coordinates : null);
      if (!expected?.isCurrent()) return;
      const box = panel("Route");
      const describe = (airport) => [airport.iata || airport.icao, airport.name, airport.city, airport.country].filter(Boolean).join(" · ");
      const { origin, destination } = route;
      box.append(el("p", `${route.airline ? `${route.airline} · ` : ""}${callSign}`),
        el("p", `From ${describe(origin) || "unknown"}`), el("p", `To ${describe(destination) || "unknown"}`));
      if (activeRoute.origin && activeRoute.destination && feature.geometry?.type === "Point") {
        const flown = distanceKm([activeRoute.origin.lon, activeRoute.origin.lat], feature.geometry.coordinates);
        const left = distanceKm(feature.geometry.coordinates, [activeRoute.destination.lon, activeRoute.destination.lat]);
        box.append(el("p", `About ${Math.round(flown).toLocaleString()} km flown · ${Math.round(left).toLocaleString()} km to go`));
      }
      box.append(el("p", "Published schedule route (adsbdb). The aircraft may be flying a different leg."));
      replacePanel("route", box);
    } catch {
      say("Route lookup is unavailable right now.");
    }
  }

  // --- Commands: track X, chase, passes X, orbit X -------------------------------------------
  function findLoaded(term) {
    const needle = term.trim().toLowerCase();
    if (!needle) return null;
    let partial = null;
    for (const { layer, features } of data.loaded()) {
      for (const feature of features) {
        const title = String(feature.properties.title ?? "").trim().toLowerCase();
        const keys = KEYS.map((key) => String(feature.properties[key] ?? "").toLowerCase());
        if (title === needle || keys.includes(needle)) return { layer, feature };
        if (!partial && title.includes(needle)) partial = { layer, feature };
      }
    }
    return partial;
  }

  async function ensureSatellites() {
    if (data.activeIds().some((id) => id.startsWith("sat") || id === "satellites")) return;
    const id = data.layer("satellites") ? "satellites" : data.layers.find((layer) => layer.id.startsWith("sat-"))?.id;
    if (!id) return;
    data.setLayer(id, true);
    await new Promise((resolve) => {
      const done = (event) => { if (event.detail.id === id) { document.removeEventListener("globe:layerdata", done); resolve(); } };
      document.addEventListener("globe:layerdata", done);
      setTimeout(resolve, 15000);
    });
  }

  document.addEventListener("globe:command", async (event) => {
    const { command, say: reply } = event.detail;
    const [verb, ...rest] = command.split(/\s+/);
    const term = rest.join(" ").replace(/^(the|flight|satellite)\s+/, "");
    if (/^(radio|tune|play)$/.test(verb)) return;
    if (["chase", "cockpit"].includes(verb) && !term) {
      if (!tracked) return reply("Track something first, then say chase.");
      setChase(!tracked.chase);
      return reply(tracked.chase ? "Chase view on." : "Chase view off.");
    }
    if (["track", "follow", "chase", "cockpit"].includes(verb)) {
      if (!term || term === "off" || term === "stop") {
        stopTracking();
        return reply("Tracking stopped.");
      }
      const hit = findLoaded(term);
      if (!hit) return reply(`Nothing called "${term}" in the loaded layers. Turn on flights, ships or satellites first.`);
      startTracking(hit.layer.id, hit.feature);
      if (verb === "chase" || verb === "cockpit") setChase(true);
      data.openFeature(hit.layer.id, hit.feature);
      return reply(`Tracking ${hit.feature.properties.title}.`);
    }
    if (["passes", "pass", "orbit"].includes(verb)) {
      const name = term || "iss";
      let hit = findLoaded(name === "iss" ? "iss (zarya)" : name) || findLoaded(name);
      if (!hit) {
        reply("Loading satellites…");
        await ensureSatellites();
        hit = findLoaded(name === "iss" ? "iss (zarya)" : name) || findLoaded(name);
      }
      const norad = hit?.feature.properties["NORAD ID"];
      if (!norad) return reply(`No satellite called "${name}" in the loaded layers.`);
      data.openFeature(hit.layer.id, hit.feature);
      if (verb === "orbit") showOrbit(norad, hit.feature.properties.title);
      else setTimeout(() => showPasses(norad), 50);
      return reply(verb === "orbit" ? `Orbit of ${hit.feature.properties.title}.` : `Passes of ${hit.feature.properties.title} over the map center.`);
    }
  });

  document.addEventListener("globe:escape", () => {
    clearRoute();
    map.getSource("track-orbit").setData(empty);
  });

  // --- Filters -------------------------------------------------------------------------------
  const filterText = document.querySelector("#filter-text");
  const filterAltitude = document.querySelector("#filter-altitude");
  const filterSpeed = document.querySelector("#filter-speed");
  const filterSummary = document.querySelector("#filter-summary");
  for (const input of [filterText, filterAltitude, filterSpeed]) {
    input.disabled = false;
    input.addEventListener("input", () => applyFilters());
  }
  const ALTITUDE_FT = ["coalesce",
    ["to-number", ["get", "Barometric altitude (ft)"], -1],
    ["*", ["to-number", ["get", "Altitude (km)"], -1], 3280.84], -1];
  const SPEED_KT = ["coalesce", ["to-number", ["get", "Ground speed (kt)"], -1], ["to-number", ["get", "Speed (kt)"], -1], -1];

  const baseFilters = new Map();

  function filterState() {
    const text = filterText.value.trim().toLowerCase();
    const altitude = Number.parseFloat(filterAltitude.value);
    const speed = Number.parseFloat(filterSpeed.value);
    return { text, altitude: Number.isFinite(altitude) && altitude > 0 ? altitude : null, speed: Number.isFinite(speed) && speed > 0 ? speed : null };
  }

  function keeps(feature, { text, altitude, speed }) {
    const props = feature.properties ?? {};
    if (text && !`${props.title ?? ""} ${props.subtitle ?? ""}`.toLowerCase().includes(text)) return false;
    if (altitude !== null) {
      const feet = Number(props["Barometric altitude (ft)"]);
      const km = Number(props["Altitude (km)"]);
      const value = Number.isFinite(feet) ? feet : Number.isFinite(km) ? km * 3280.84 : -1;
      if (value < altitude) return false;
    }
    if (speed !== null) {
      const knots = Number(props["Ground speed (kt)"] ?? props["Speed (kt)"]);
      if (!(knots >= speed)) return false;
    }
    return true;
  }

  // The 3D sky asks for one predicate per frame so raised objects honor the same filter.
  globe.featureFilter = () => {
    const state = filterState();
    return state.text || state.altitude !== null || state.speed !== null ? (feature) => keeps(feature, state) : null;
  };

  function applyFilters() {
    const state = filterState();
    const active = state.text || state.altitude !== null || state.speed !== null;
    const conditions = ["all"];
    if (state.text) conditions.push(["in", state.text, ["downcase", ["concat", ["to-string", ["get", "title"]], " ", ["to-string", ["get", "subtitle"]]]]]);
    if (state.altitude !== null) conditions.push([">=", ALTITUDE_FT, state.altitude]);
    if (state.speed !== null) conditions.push([">=", SPEED_KT, state.speed]);
    let shown = 0;
    let total = 0;
    for (const id of data.activeIds()) {
      for (const suffix of ["dot", "heading"]) {
        const layerId = `data-${id}-${suffix}`;
        if (!map.getLayer(layerId)) continue;
        // Each overlay's own filter is constant per suffix, so remember it once.
        if (!baseFilters.has(suffix)) baseFilters.set(suffix, map.getFilter(layerId));
        const base = baseFilters.get(suffix);
        map.setFilter(layerId, active ? ["all", base, conditions] : base);
      }
      if (active) {
        for (const feature of data.features(id)) {
          if (feature.geometry?.type !== "Point") continue;
          total++;
          if (keeps(feature, state)) shown++;
        }
      }
    }
    filterSummary.textContent = active ? `${shown.toLocaleString()} of ${total.toLocaleString()} points match.` : "";
  }

  // --- Detection boxes -----------------------------------------------------------------------
  const canvas = document.querySelector("#detection");
  const context = canvas.getContext("2d");
  const detectToggle = document.querySelector("#detect-toggle");
  const density = document.querySelector("#detect-density");
  let detectOn = false;
  let detectFrame;
  detectToggle.disabled = false;
  density.disabled = false;

  function setDetection(on) {
    detectOn = on;
    detectToggle.checked = on;
    canvas.hidden = !on;
    const url = new URL(location.href);
    if (on) url.searchParams.set("detect", "1");
    else url.searchParams.delete("detect");
    history.replaceState(history.state, "", url.href.replace(/%2C/gi, ",").replace(/%3A/gi, ":"));
    if (on) scheduleDetection();
  }

  function scheduleDetection() {
    detectFrame ??= requestAnimationFrame(drawDetection);
  }

  function drawDetection() {
    detectFrame = undefined;
    if (!detectOn) return;
    const ratio = devicePixelRatio || 1;
    const { clientWidth: width, clientHeight: height } = map.getCanvas();
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const layers = data.activeIds().flatMap((id) => [`data-${id}-dot`, `data-${id}-heading`]).filter((id) => map.getLayer(id));
    if (!layers.length) return;
    const limit = Number(density.value) || 60;
    const seen = new Set();
    const center = [width / 2, height / 2];
    const hits = map.queryRenderedFeatures({ layers })
      .map((feature) => ({ feature, at: map.project(feature.geometry.coordinates) }))
      .filter(({ feature, at }) => {
        const key = `${feature.layer.id}|${feature.properties.title}|${at.x.toFixed(0)}|${at.y.toFixed(0)}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return at.x > 0 && at.y > 0 && at.x < width && at.y < height;
      })
      .sort((a, b) => Math.hypot(a.at.x - center[0], a.at.y - center[1]) - Math.hypot(b.at.x - center[0], b.at.y - center[1]))
      .slice(0, limit);
    context.lineWidth = 1.3;
    context.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    for (const { feature, at } of hits) {
      const color = feature.layer.paint?.["circle-color"] || feature.layer.paint?.["icon-color"] || "#7be5fb";
      const stroke = typeof color === "string" ? color : "#7be5fb";
      const size = 22;
      const [x, y] = [at.x - size / 2, at.y - size / 2];
      const corner = 6;
      context.strokeStyle = stroke;
      context.beginPath();
      for (const [cx, cy, dx, dy] of [[x, y, 1, 1], [x + size, y, -1, 1], [x, y + size, 1, -1], [x + size, y + size, -1, -1]]) {
        context.moveTo(cx + dx * corner, cy);
        context.lineTo(cx, cy);
        context.lineTo(cx, cy + dy * corner);
      }
      context.stroke();
      const layerName = data.layer(feature.layer.id.replace(/^data-/, "").replace(/-(dot|heading)$/, ""))?.name ?? "";
      const label = `${String(feature.properties.title ?? "").slice(0, 18)}${layerName ? ` · ${layerName.toUpperCase().slice(0, 14)}` : ""}`;
      const textWidth = context.measureText(label).width + 6;
      context.fillStyle = "rgba(4,12,18,.78)";
      context.fillRect(x, y - 13, textWidth, 12);
      context.fillStyle = stroke;
      context.fillText(label, x + 3, y - 4);
    }
  }

  detectToggle.addEventListener("change", () => setDetection(detectToggle.checked));
  density.addEventListener("input", scheduleDetection);
  document.addEventListener("globe:detection", (event) => setDetection(typeof event.detail === "boolean" ? event.detail : !detectOn));
  map.on("render", () => { if (detectOn) scheduleDetection(); });
  if (new URLSearchParams(location.search).get("detect") === "1") data.whenReady(() => setDetection(true));

  // --- Inspect: what is in view when nothing is selected (I key) -----------------------------
  const inspect = el("aside", null, "inspect-panel");
  inspect.hidden = true;
  viewer.append(inspect);

  function showInspect() {
    if (!inspect.hidden) {
      inspect.hidden = true;
      return;
    }
    const bounds = map.getBounds();
    const rows = [];
    for (const { layer, features } of data.loaded()) {
      let count = 0;
      for (const feature of features) {
        if (feature.geometry?.type === "Point" && bounds.contains(feature.geometry.coordinates)) count++;
      }
      if (count) rows.push([layer.name, count]);
    }
    rows.sort((a, b) => b[1] - a[1]);
    inspect.replaceChildren(el("h3", "In view"));
    if (!rows.length) inspect.append(el("p", "No loaded point features in view. Turn on a layer or zoom out."));
    else {
      const list = el("ul");
      for (const [name, count] of rows) {
        const row = el("li");
        row.append(el("span", name), el("strong", count.toLocaleString()));
        list.append(row);
      }
      inspect.append(list);
    }
    if (tracked) inspect.append(el("p", `Tracking ${tracked.title} · ${tracked.trail.length} positions in trail.`));
    inspect.append(el("p", "Press I again to close."));
    inspect.hidden = false;
  }

  document.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.closest?.("input, textarea, select, [contenteditable]")) return;
    if (event.key === "i" || event.key === "I") showInspect();
    if (event.key === "c" || event.key === "C") { if (tracked) setChase(!tracked.chase); }
  });
  document.addEventListener("globe:escape", () => { inspect.hidden = true; });

  return { startTracking, stopTracking, get tracked() { return tracked; }, setDetection, showInspect };
}
