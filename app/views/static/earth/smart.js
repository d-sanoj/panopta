// Smart layers: turn the right live layers on and off as the camera climbs and descends.
//
// The camera height falls in one of seven bands (globe .. district). Each managed layer has a role per
// band: "on" (start it or keep it), "keep" (keep it if Smart layers started it, start nothing) or
// nothing (retire it if Smart layers started it). Each band ranks its layers; a cap and a rough memory
// budget drop the tail. A layer you turn on or off yourself is yours for the session: Smart layers never
// touches it again. Regional sources (AIS, road cameras, transit) start only when the view looks at their
// coverage, and a layer that failed waits 15 s, 60 s, then 5 min before it is tried again.
//
// The band ladder, roles, priorities, budget and retry rules are adapted from God's Eye View's
// src/smartLayers/policy.js and src/data/viewBands.js (MIT), mapped onto Panopta's own layer ids.

import { getJSON } from "./net.js";

// Band boundary heights in metres: globe/continental, continental/country, ... city/district.
export const BOUNDS_M = [7_000_000, 2_400_000, 800_000, 120_000, 45_000, 8_000];
export const BAND_NAMES = ["Globe", "Continental", "Country", "Regional", "Metro", "City", "District"];
export const HYSTERESIS = 0.12;
const SETTLE_MS = 1300;
const LONG_DWELL_MS = 2600;
const RETRY_MS = [15_000, 60_000];
const RETRY_LAST_MS = 300_000;
const LIGHT_FLOOR_MB = 12;
export const MAX_AUTO = { desktop: 10, constrained: 6 };
export const BUDGET_MB = { desktop: 300, constrained: 130 };
const STORAGE_KEY = "panopta:smart-layers";

export function bandFor(height) {
  if (!Number.isFinite(height)) return null;
  const band = BOUNDS_M.findIndex((bound) => height >= bound);
  return band === -1 ? BOUNDS_M.length : band;
}

// The band after a height reading, with hysteresis around each bound so a view near one does not flap.
export function nextBand(current, height) {
  if (!Number.isFinite(height)) return current ?? null;
  if (current == null) return bandFor(height);
  let band = current;
  while (band < BOUNDS_M.length && height < BOUNDS_M[band] * (1 - HYSTERESIS)) band += 1;
  while (band > 0 && height > BOUNDS_M[band - 1] * (1 + HYSTERESIS)) band -= 1;
  return band;
}

// Coverage boxes [west, south, east, north] of regional sources, with a little slack.
const BOX = {
  "baltic-ais": [[9, 53, 31, 66.5]],
  "norway-ships": [[-2, 56, 35, 82]],
  "wa-ferries": [[-124, 46.8, -121.8, 49.2]],
  "fire-perimeters": [[-125, 24, -66, 50], [-170, 51, -129, 72], [-161, 18.5, -154, 22.5]],
  "rain-radar": [[-130, 20, -60, 55]],
  "london-cameras": [[-0.6, 51.25, 0.35, 51.75]],
  "singapore-cameras": [[103.55, 1.15, 104.1, 1.5]],
  "hong-kong-cameras": [[113.8, 22.15, 114.45, 22.6]],
  "nsw-cameras": [[140.9, -37.6, 153.7, -28.1]],
  "finland-cameras": [[19, 59.6, 31.6, 70.1]],
  "norway-cameras": [[4.5, 57.9, 13, 65], [10, 64, 31.2, 71.2]],
  "washington-cameras": [[-124.8, 45.5, -116.9, 49.0]],
  "drivebc-cameras": [[-139.1, 48.2, -114, 60]],
  "calgary-cameras": [[-114.35, 50.84, -113.85, 51.21]],
  "toronto-cameras": [[-79.65, 43.58, -79.1, 43.86]],
  "delaware-cameras": [[-75.8, 38.45, -75.03, 39.84]],
  "austin-cameras": [[-98.0, 30.05, -97.5, 30.55]],
  "caltrans-cameras": [[-124.5, 32.5, -114.1, 42.0]],
  "tallinn-cameras": [[24.55, 59.35, 24.95, 59.5]],
  "king-county-cameras": [[-122.55, 47.08, -121.05, 47.78]],
  "maryland-cameras": [[-79.5, 37.9, -75.0, 39.75]],
  "texas-cameras": [[-106.7, 25.8, -93.5, 36.5]],
  "catalonia-cameras": [[0.15, 40.5, 3.35, 42.9]],
  "iceland-cameras": [[-24.6, 63.3, -13.4, 66.6]],
  "nz-cameras": [[166.3, -47.4, 178.6, -34.3]],
  "finland-traffic": [[19, 59.6, 31.6, 70.1]],
  "london-roadworks": [[-0.6, 51.25, 0.35, 51.75]],
  autobahn: [[5.8, 47.2, 15.1, 55.1]],
  "california-traffic": [[-124.5, 32.5, -114.1, 42.0]],
};
const CAMERA_LAYERS = Object.keys(BOX).filter((id) => id.endsWith("-cameras"));
const ROAD_LAYERS = ["finland-traffic", "london-roadworks", "autobahn", "california-traffic"];
const AIS_LAYERS = ["baltic-ais", "norway-ships", "wa-ferries"];

const inBox = (lat, lon, [west, south, east, north], slack = 0.5) =>
  lat >= south - slack && lat <= north + slack && lon >= west - slack && lon <= east + slack;

// Policies by Panopta layer id. A "group" entry stands for several regional layers; the planner turns
// on the members whose coverage the view looks at. Costs are rough heap megabytes, for the budget only.
const ON = "on", KEEP = "keep", __ = null;
export const POLICY = {
  flights: { cost: 12, roles: [ON, ON, ON, ON, ON, ON, ON] },
  "military-flights": { cost: 9, roles: [ON, ON, ON, ON, ON, ON, ON] },
  ais: { cost: 20, group: AIS_LAYERS, roles: [__, ON, ON, ON, ON, ON, ON] },
  satellites: { cost: 12, roles: [ON, ON, KEEP, __, __, __, __] },
  "cyclone-forecasts": { cost: 7, roles: [ON, ON, ON, KEEP, __, __, __] },
  earthquakes: { cost: 5, roles: [__, ON, ON, KEEP, __, __, __] },
  "rain-radar": { cost: 10, roles: [__, __, ON, ON, KEEP, __, __] },
  lightning: { cost: 5, roles: [__, ON, ON, KEEP, __, __, __] },
  "active-fires": { cost: 28, roles: [ON, ON, ON, ON, ON, KEEP, KEEP] },
  "fire-perimeters": { cost: 10, roles: [__, ON, ON, ON, ON, ON, ON] },
  transit: { cost: 3, roles: [__, __, __, KEEP, ON, ON, ON] },
  rail: { cost: 8, roles: [__, __, __, ON, ON, ON, ON] },
  cameras: { cost: 40, group: CAMERA_LAYERS, dwell: "long", constrained: false, roles: [__, __, __, __, __, KEEP, ON] },
  bikeshare: { cost: 5, roles: [__, __, __, __, __, __, ON] },
  roads: { cost: 10, group: ROAD_LAYERS, roles: [__, __, __, __, __, __, ON] },
};

export const PRIORITY = [
  ["flights", "military-flights", "satellites", "cyclone-forecasts", "active-fires"],
  ["flights", "military-flights", "ais", "satellites", "cyclone-forecasts", "earthquakes", "active-fires", "fire-perimeters", "lightning"],
  ["flights", "military-flights", "ais", "earthquakes", "cyclone-forecasts", "rain-radar", "active-fires", "fire-perimeters", "lightning", "satellites"],
  ["flights", "military-flights", "ais", "active-fires", "fire-perimeters", "rain-radar", "rail", "lightning", "earthquakes", "cyclone-forecasts", "transit"],
  ["flights", "military-flights", "ais", "fire-perimeters", "active-fires", "rail", "rain-radar", "transit"],
  ["flights", "military-flights", "ais", "transit", "rail", "active-fires", "fire-perimeters", "cameras"],
  ["flights", "military-flights", "ais", "roads", "transit", "rail", "cameras", "bikeshare", "active-fires", "fire-perimeters"],
];

// The layer ids a policy entry stands for at a point: itself, or the covered members of its group.
export function membersAt(key, lookAt) {
  const policy = POLICY[key];
  const ids = policy?.group ?? [key];
  if (!lookAt) return policy?.group ? [] : ids;
  return ids.filter((id) => !BOX[id] || BOX[id].some((box) => inBox(lookAt.lat, lookAt.lon, box)));
}

/**
 * One Smart layers evaluation, without side effects. Every set holds layer ids, not policy keys.
 * coverage(key, lookAt) may refine membersAt (transit uses the registered feed list).
 * Returns { enable, retire, deferred, skipped } as layer ids.
 */
export function plan({ band, lookAt = null, profile = "desktop", auto = new Set(), enabled = new Set(), lockedOn = new Set(),
  lockedOff = new Set(), hydrated = new Set(), coolingDown = new Set(), protectedIds = new Set(), available = null,
  includeLongDwell = false, coverage = membersAt }) {
  const priority = PRIORITY[band];
  if (!priority) return { enable: [], retire: [], deferred: [], skipped: [] };
  const maxAuto = MAX_AUTO[profile] ?? MAX_AUTO.desktop;
  const budget = BUDGET_MB[profile] ?? BUDGET_MB.desktop;
  let spent = 0;
  for (const id of hydrated) spent += POLICY[id]?.cost ?? Object.values(POLICY).find((p) => p.group?.includes(id))?.cost ?? 5;
  const kept = new Set();
  const enable = [];
  const deferred = [];
  const skipped = [];
  let owned = [...auto].filter((id) => protectedIds.has(id)).length;

  for (const key of priority) {
    const policy = POLICY[key];
    const role = policy?.roles[band];
    if (!role) continue;
    const ids = coverage(key, lookAt).filter((id) => !available || available.has(id));
    if (!ids.length) { skipped.push({ id: key, reason: "coverage" }); continue; }
    if (profile === "constrained" && policy.constrained === false) { skipped.push({ id: key, reason: "profile" }); continue; }
    for (const id of ids) {
      if (auto.has(id)) {
        if (!protectedIds.has(id)) {
          if (owned >= maxAuto) { skipped.push({ id, reason: "cap" }); continue; }
          owned += 1;
        }
        kept.add(id);
        continue;
      }
      if (role !== ON) continue;
      if (lockedOff.has(id)) { skipped.push({ id, reason: "locked-off" }); continue; }
      if (lockedOn.has(id) || enabled.has(id)) { skipped.push({ id, reason: "already-on" }); continue; }
      if (coolingDown.has(id)) { skipped.push({ id, reason: "cooldown" }); continue; }
      if (owned >= maxAuto) { skipped.push({ id, reason: "cap" }); continue; }
      const warm = hydrated.has(id);
      if (!warm && policy.cost > LIGHT_FLOOR_MB && spent + policy.cost > budget) { skipped.push({ id, reason: "budget" }); continue; }
      owned += 1;
      if (!warm) spent += policy.cost;
      if (policy.dwell === "long" && !includeLongDwell) deferred.push(id);
      else enable.push(id);
    }
  }
  const retire = [];
  for (const id of auto) {
    if (kept.has(id)) continue;
    if (protectedIds.has(id)) { skipped.push({ id, reason: "selected" }); continue; }
    retire.push(id);
  }
  return { enable, retire, deferred, skipped };
}

export function profileOf(env = globalThis) {
  if (env.matchMedia?.("(pointer: coarse) and (hover: none)")?.matches) return "constrained";
  const memory = env.navigator?.deviceMemory;
  return typeof memory === "number" && memory <= 4 ? "constrained" : "desktop";
}

/**
 * The controller: watches the camera, runs the planner when the view settles, and applies the result
 * through the layer engine. protectedIds() names layers that must not be retired (the one being
 * followed or inspected).
 */
export function createSmartLayers(earth, layers, { api, protectedIds = () => new Set() } = {}) {
  const { viewer } = earth;
  const auto = new Set(); // layers Smart layers turned on and still owns
  const lockedOn = new Set();
  const lockedOff = new Set();
  const hydrated = new Set();
  const failures = new Map(); // id → { count, until }
  const listeners = new Set();
  let enabled = readEnabled();
  let band = null;
  let applying = false;
  let settleTimer = 0;
  let dwellTimer = 0;
  let transitFeeds = null;
  const expected = new Map(); // id → selected state Smart layers last left it in

  function readEnabled() {
    try { return localStorage.getItem(STORAGE_KEY) === "1"; } catch { return false; }
  }

  function writeEnabled(on) {
    try { localStorage.setItem(STORAGE_KEY, on ? "1" : "0"); } catch { /* private mode */ }
  }

  const notify = () => { for (const listener of listeners) listener(); };

  getJSON(`${api}/transit/sources`).then((feeds) => { transitFeeds = Array.isArray(feeds) ? feeds : []; }).catch(() => { transitFeeds = []; });

  function coverage(key, lookAt) {
    if (key === "transit") {
      if (!lookAt || !transitFeeds) return [];
      const near = transitFeeds.some((feed) => {
        const dLat = (feed.lat - lookAt.lat) * 111;
        const dLon = (feed.lon - lookAt.lon) * 111 * Math.cos((lookAt.lat * Math.PI) / 180);
        return Math.hypot(dLat, dLon) <= (feed.radius ?? 50) + 40;
      });
      return near ? ["transit"] : [];
    }
    return membersAt(key, lookAt);
  }

  const available = () => new Set(layers.states.filter((st) => st.layer.mode !== "reference").map((st) => st.layer.id));

  function height() {
    const cartographic = viewer.camera.positionCartographic;
    return cartographic ? cartographic.height : NaN;
  }

  function lookAt() {
    try {
      const { lat, lon } = earth.center();
      return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
    } catch {
      return null;
    }
  }

  function coolingDown(now = Date.now()) {
    return new Set([...failures].filter(([, entry]) => entry.until > now).map(([id]) => id));
  }

  function set(id, on) {
    applying = true;
    try {
      if (layers.setLayer(id, on)) {
        expected.set(id, on);
        if (on) { auto.add(id); hydrated.add(id); } else auto.delete(id);
      }
    } finally {
      applying = false;
    }
  }

  function evaluate({ longDwell = false } = {}) {
    if (!enabled) return;
    band = nextBand(band, height());
    if (band == null) return;
    const selected = new Set(layers.active().map((st) => st.layer.id));
    const result = plan({
      band, lookAt: lookAt(), profile: profileOf(), auto, enabled: selected, lockedOn, lockedOff, hydrated,
      coolingDown: coolingDown(), protectedIds: protectedIds(), available: available(), includeLongDwell: longDwell, coverage,
    });
    for (const id of result.retire) set(id, false);
    for (const id of result.enable) set(id, true);
    clearTimeout(dwellTimer);
    if (result.deferred.length) dwellTimer = setTimeout(() => evaluate({ longDwell: true }), LONG_DWELL_MS - SETTLE_MS);
    notify();
  }

  function schedule() {
    clearTimeout(settleTimer);
    clearTimeout(dwellTimer);
    if (enabled) settleTimer = setTimeout(evaluate, SETTLE_MS);
  }

  viewer.camera.moveEnd.addEventListener(schedule);

  // Anything that changes a managed layer outside Smart layers (the drawer, the assistant, a link) makes
  // that choice the person's: lock it so Smart layers leaves it alone for the rest of the session.
  layers.onChange(() => {
    if (applying) return;
    let changed = false;
    for (const st of layers.states) {
      const id = st.layer.id;
      if (auto.has(id)) {
        if (!st.selected) { auto.delete(id); lockedOff.add(id); lockedOn.delete(id); changed = true; }
        else if (st.status === "error") {
          // A failed start: give it back and wait before trying again.
          const entry = failures.get(id) ?? { count: 0, until: 0 };
          entry.count += 1;
          entry.until = Date.now() + (RETRY_MS[entry.count - 1] ?? RETRY_LAST_MS);
          failures.set(id, entry);
          set(id, false);
          changed = true;
        } else if (st.status === "ok") failures.delete(id);
        continue;
      }
      if (expected.has(id) && expected.get(id) !== st.selected) {
        expected.delete(id);
        (st.selected ? lockedOn : lockedOff).add(id);
        (st.selected ? lockedOff : lockedOn).delete(id);
        changed = true;
      } else if (st.selected && !expected.has(id) && isManaged(id) && !lockedOn.has(id)) {
        lockedOn.add(id);
        lockedOff.delete(id);
        changed = true;
      }
    }
    if (changed) notify();
  });

  function isManaged(id) {
    return Object.entries(POLICY).some(([key, policy]) => key === id || policy.group?.includes(id));
  }

  return {
    get enabled() { return enabled; },
    get band() { return band; },
    get bandName() { return band == null ? "" : BAND_NAMES[band]; },
    owns: (id) => auto.has(id),
    get owned() { return [...auto]; },
    setEnabled(on) {
      enabled = Boolean(on);
      writeEnabled(enabled);
      if (enabled) {
        band = null;
        evaluate();
      } else {
        clearTimeout(settleTimer);
        clearTimeout(dwellTimer);
        for (const id of [...auto]) set(id, false);
      }
      notify();
    },
    // Keep an automatic layer on for the session, as if the person had turned it on.
    pin(id) {
      if (!auto.delete(id)) return;
      lockedOn.add(id);
      lockedOff.delete(id);
      expected.delete(id);
      notify();
    },
    evaluate,
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    debug: () => ({ band, auto: [...auto], lockedOn: [...lockedOn], lockedOff: [...lockedOff], cooling: [...coolingDown()] }),
  };
}
