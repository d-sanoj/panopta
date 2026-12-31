// Smart layers: live layers turn on and off by themselves as the camera climbs and descends, so that the view always
// has what can be read at its height and nothing that cannot. Every layer is described once, below: where it starts,
// where it may stay, and what it costs. `plan` turns that into a decision and is pure; the controller at the end
// carries it out. A layer the person switched, in whatever way, is theirs and is left alone.

import { distanceKm, getJSON } from "./net.js";

// --- Bands of camera height ----------------------------------------------------------------------

export const BAND_NAMES = ["Globe", "Continental", "Country", "Regional", "Metro", "City", "District"];
const GLOBE = 0, CONTINENTAL = 1, COUNTRY = 2, REGIONAL = 3, METRO = 4, CITY = 5, DISTRICT = 6;

// The lowest camera height of each band, in metres. Looking down with a 60° lens the view is about 1.15 times as wide as the
// camera is high, so these are views some 9,000, 3,500, 1,000, 170, 40 and 8 km wide.
const FLOORS = [8_000_000, 3_000_000, 850_000, 150_000, 35_000, 7_000];
// A band is left only when the camera is this far past its edge, as a share of the edge: about one turn of the wheel.
const MARGIN = 0.15;

/** The band of a camera height in metres, or null when it is not a number. */
export function bandFor(height) {
  if (!Number.isFinite(height)) return null;
  const at = FLOORS.findIndex((floor) => height >= floor);
  return at < 0 ? DISTRICT : at;
}

/** The band after a move: the current one for as long as the camera is within its edges and their margin. */
export function nextBand(current, height) {
  if (current == null || !Number.isFinite(height)) return current ?? bandFor(height);
  const floor = FLOORS[current] ?? 0, ceiling = FLOORS[current - 1] ?? Infinity;
  return height >= floor * (1 - MARGIN) && height < ceiling * (1 + MARGIN) ? current : bandFor(height);
}

// --- Where regional sources reach ----------------------------------------------------------------

// Boxes [west, south, east, north] round the public outlines of the places, rounded outwards. A place whose single box would
// take in a neighbour's cities (Norway, California, Texas, British Columbia, New South Wales) is made of several.
const USA_MAINLAND = [-125, 24.4, -66.9, 49.4];
const CALIFORNIA = [[-124.5, 38, -119.9, 42.1], [-123.6, 35, -116, 38.5], [-121.2, 32.5, -114.1, 35.2]];
const LONDON = [[-0.6, 51.2, 0.4, 51.8]];
const FINLAND = [[20.5, 59.7, 31.6, 70.1]];

export const COVERAGE = {
  // Ships are heard from the shore, so these are waters and not countries. The box of the Norwegian coast is as wide as the country is.
  "baltic-ais": [[16.5, 56.5, 30.5, 66]],
  "norway-ships": [[2.5, 57, 32, 72]],
  "wa-ferries": [[-123.3, 47.1, -122.2, 48.8]],
  "finland-traffic": FINLAND,
  "london-roadworks": LONDON,
  autobahn: [[5.8, 47.2, 15.1, 55.1]],
  "california-traffic": CALIFORNIA,
  "london-cameras": LONDON,
  "singapore-cameras": [[103.6, 1.1, 104.1, 1.5]],
  "hong-kong-cameras": [[113.8, 22.1, 114.5, 22.6]],
  "nsw-cameras": [[140.9, -36.2, 153.7, -28.1], [147.9, -37.6, 150.4, -36]],
  "finland-cameras": FINLAND,
  "norway-cameras": [[4.5, 57.9, 12.5, 63], [8, 62.5, 14.6, 65.5], [11.5, 65, 18.2, 68.6], [14, 68, 31.2, 71.3]],
  "washington-cameras": [[-124.8, 45.5, -116.9, 49.1]],
  "drivebc-cameras": [[-139.1, 53.5, -119.9, 60.1], [-133.5, 49.9, -115.4, 53.8], [-129, 48.2, -114, 49.9]],
  "calgary-cameras": [[-114.4, 50.8, -113.8, 51.3]],
  "toronto-cameras": [[-79.7, 43.5, -79.1, 43.9]],
  "delaware-cameras": [[-75.8, 38.4, -75, 39.9]],
  "austin-cameras": [[-98, 30, -97.5, 30.6]],
  "caltrans-cameras": CALIFORNIA,
  "king-county-cameras": [[-122.6, 47, -121, 47.8]],
  "maryland-cameras": [[-79.5, 37.9, -75, 39.8]],
  "texas-cameras": [[-106.7, 28.9, -103, 32.1], [-103.1, 25.8, -93.5, 34], [-103.1, 34, -99.9, 36.6]],
  "catalonia-cameras": [[0.1, 40.5, 3.4, 42.9]],
  "iceland-cameras": [[-24.6, 63.3, -13.4, 66.6]],
  "nz-cameras": [[166.4, -47.4, 178.6, -34.3]],
  "rain-radar": [USA_MAINLAND],
  "fire-perimeters": [USA_MAINLAND, [-180, 51, -129.9, 71.5], [-160.3, 18.9, -154.7, 22.3]],
};
const SLACK = 0.5; // degrees: a view beside a place still shows some of it

function covered(id, at) {
  const boxes = COVERAGE[id];
  if (!boxes) return true;
  if (!Number.isFinite(at?.lat) || !Number.isFinite(at?.lon)) return false;
  return boxes.some(([west, south, east, north]) => at.lat >= south - SLACK && at.lat <= north + SLACK
    // Degrees east of the box's west side, so that a box and a view on both sides of the date line still meet.
    && (((at.lon - west + SLACK) % 360) + 360) % 360 <= east - west + 2 * SLACK);
}

// --- The layers ----------------------------------------------------------------------------------

const EVERYWHERE = [GLOBE, DISTRICT];
// In the order they matter: what is above comes on first and is the last to give way.
// `start` and `stay` are the farthest and the nearest band; `mb` is a rough cost of having it on: about 3 kB for each
// thing drawn (its text, symbol and place), or the pictures of a full screen for tiles. `look` asks for a longer look first.
const CATALOG = [
  { key: "flights", start: EVERYWHERE, mb: 40 }, // some 12,000 aircraft
  { key: "military-flights", start: EVERYWHERE, mb: 2 },
  { key: "ais", start: [CONTINENTAL, DISTRICT], mb: 10, members: ["baltic-ais", "norway-ships", "wa-ferries"] },
  { key: "roads", start: [DISTRICT, DISTRICT], mb: 5, members: ["finland-traffic", "london-roadworks", "autobahn", "california-traffic"] },
  { key: "transit", start: [METRO, DISTRICT], stay: [REGIONAL, DISTRICT], mb: 10 },
  { key: "rail", start: [REGIONAL, DISTRICT], mb: 8 },
  { key: "cyclone-forecasts", start: [GLOBE, COUNTRY], stay: [GLOBE, REGIONAL], mb: 3 },
  { key: "satellites", start: [GLOBE, CONTINENTAL], stay: [GLOBE, COUNTRY], mb: 2 },
  { key: "rain-radar", start: [COUNTRY, REGIONAL], stay: [COUNTRY, METRO], mb: 25 },
  { key: "earthquakes", start: [CONTINENTAL, COUNTRY], stay: [CONTINENTAL, REGIONAL], mb: 2 },
  { key: "lightning", start: [CONTINENTAL, COUNTRY], stay: [CONTINENTAL, REGIONAL], mb: 25 },
  { key: "active-fires", start: [GLOBE, METRO], stay: EVERYWHERE, mb: 45 }, // up to some 15,000 detections a day
  { key: "fire-perimeters", start: [CONTINENTAL, DISTRICT], mb: 30 }, // few, but with long outlines
  { key: "bikeshare", start: [DISTRICT, DISTRICT], mb: 5 },
  { key: "cameras", start: [DISTRICT, DISTRICT], stay: [CITY, DISTRICT], mb: 10, look: true, desktop: true,
    members: Object.keys(COVERAGE).filter((id) => id.endsWith("-cameras")) },
];
const ENTRIES = new Map(CATALOG.map((entry) => [entry.key, entry]));
const COST = new Map(CATALOG.flatMap((entry) => (entry.members ?? [entry.key]).map((id) => [id, entry.mb])));
const OTHER_COST = 8; // MB for a layer that is not in the list: a few thousand things
const LIGHT = 12; // MB: always fits, or one heavy layer would keep out everything small
const LIMITS = { desktop: { layers: 10, mb: 300 }, constrained: { layers: 6, mb: 130 } };

const within = ([far, near], band) => band >= far && band <= near;
const costOf = (id) => COST.get(id) ?? OTHER_COST;

/** The layer ids behind an entry that reach the point looked at: a group's members, or the layer itself. */
export function membersAt(key, lookAt) {
  const entry = ENTRIES.get(key);
  return entry ? (entry.members ?? [key]).filter((id) => covered(id, lookAt)) : [];
}

const NONE = new Set();

/**
 * What to turn on and off for a band and the point looked at. Sets of layer ids: `enabled` are on, `auto` those of them that
 * Smart layers started, `lockedOff` the person's own, `coolingDown` failed lately, `protectedIds` in use (followed, or open in the
 * card), `hydrated` hold their data already. `available(id)` is false for a layer that has nothing to show here.
 * Gives { enable, retire, deferred, skipped: [{ id, reason }] }; `deferred` waits for `includeLongDwell`.
 */
export function plan({ band, lookAt = null, enabled = NONE, auto = NONE, lockedOff = NONE, coolingDown = NONE, protectedIds = NONE,
  hydrated = NONE, profile = "desktop", includeLongDwell = false, available = () => true }) {
  const result = { enable: [], retire: [], deferred: [], skipped: [] };
  if (!BAND_NAMES[band]) return result;
  const limits = LIMITS[profile] ?? LIMITS.desktop;
  const skip = (id, reason) => { result.skipped.push({ id, reason }); };

  // What wants to be here, best first. The started ones that may not stay are turned off, unless somebody is using them.
  const wanted = [], staying = new Set();
  for (const entry of CATALOG) {
    const starts = within(entry.start, band);
    if (!starts && !within(entry.stay ?? entry.start, band)) continue;
    if (entry.desktop && profile === "constrained") { if (starts) skip(entry.key, "profile"); continue; }
    const members = membersAt(entry.key, lookAt).filter(available);
    if (!members.length && starts) skip(entry.key, "coverage");
    for (const id of members) {
      if (auto.has(id)) staying.add(id);
      if (starts || auto.has(id)) wanted.push({ id, entry });
    }
  }
  let count = 0;
  for (const id of auto) {
    if (protectedIds.has(id)) { count++; skip(id, "selected"); }
    else if (!staying.has(id)) result.retire.push(id);
  }

  // Loaded data costs nothing more, but it does take its part of the budget; what is turned off now gives its part back.
  let used = 0;
  for (const id of hydrated) if (!result.retire.includes(id)) used += costOf(id);
  for (const { id, entry } of wanted) {
    if (auto.has(id)) {
      if (protectedIds.has(id)) continue;
      if (count < limits.layers) { count++; skip(id, "already-on"); }
      else { result.retire.push(id); skip(id, "cap"); if (hydrated.has(id)) used -= costOf(id); }
      continue;
    }
    if (enabled.has(id)) { skip(id, "already-on"); continue; }
    if (lockedOff.has(id)) { skip(id, "locked-off"); continue; }
    if (coolingDown.has(id)) { skip(id, "cooldown"); continue; }
    if (entry.look && !includeLongDwell) { result.deferred.push(id); continue; }
    if (count >= limits.layers) { skip(id, "cap"); continue; }
    const more = hydrated.has(id) ? 0 : entry.mb;
    if (more > LIGHT && used + more > limits.mb) { skip(id, "budget"); continue; }
    used += more;
    count++;
    result.enable.push(id);
  }
  return result;
}

/** "constrained" for a touch-only screen, a computer with little memory or a connection that saves data; else "desktop". */
export function profileOf(env = globalThis) {
  const touchOnly = env.matchMedia?.("(pointer: coarse) and (hover: none)")?.matches;
  return touchOnly || env.navigator?.deviceMemory <= 4 || env.navigator?.connection?.saveData ? "constrained" : "desktop";
}

// --- The controller ------------------------------------------------------------------------------

const SETTLED = 1300; // ms after the camera stops: longer than the pause between two turns of the wheel
const LONG_LOOK = 1300; // ms more, for what is only worth loading for somebody who stays
const COOLING = [15_000, 60_000, 300_000]; // ms to wait after the first, second and every later failure in a row
const FEEDS_RETRY = 60_000;

/** Runs the plan on the globe. Off at every visit. `protectedIds()` gives the layers in use just now. */
export function createSmartLayers(earth, layers, { api = "/api/v1", protectedIds = () => NONE } = {}) {
  // An earlier version kept the switch between visits; the globe now always opens with nothing on.
  try { localStorage.removeItem("panopta:smart-layers"); } catch { /* No storage in this window. */ }
  const { camera } = earth.viewer;
  const listeners = new Set();
  const owned = new Map(); // id → whether its data has arrived since it was turned on
  const theirs = new Set(); // switched by the person: not touched again in this visit
  const failures = new Map(); // id → { count, until }
  const seen = new Set(layers.active().map((st) => st.layer.id)); // what was on at the last look, to notice a switch
  let enabled = false, acting = false, moving = false, looked = false; // looked: the longer look has passed
  let band = null, timer = 0, retry = 0, last = null;
  let feeds = null, asking = false, askAfter = 0; // the registered transit feeds

  const notify = () => { for (const listener of listeners) listener(); };
  const isOn = (id) => layers.state(id)?.selected === true;

  function turn(ids, on) {
    if (!ids.length) return;
    acting = true;
    try { layers.setLayers(ids, on); } finally { acting = false; }
    for (const id of ids) if (isOn(id)) seen.add(id); else seen.delete(id);
  }

  function claim(id) {
    theirs.add(id);
    return owned.delete(id);
  }

  // Every change of any layer passes here. A switch that was not ours is the person's, whichever button, key, link or app it came by.
  function watch() {
    if (acting) return;
    let changed = false, failed = false;
    for (const st of layers.states) {
      const { id, mode } = st.layer;
      if (st.selected !== seen.has(id)) {
        if (st.selected) seen.add(id); else seen.delete(id);
        if (claim(id)) changed = true;
      } else if (owned.has(id)) {
        // Narrowed down to what somebody asked for: they are using it.
        if (st.pinned || st.filter) { claim(id); changed = true; }
        else if (st.status === "error") failed ||= mode === "tiles" || !owned.get(id);
        // A tile layer says "ok" before its first picture, so that proves nothing.
        else if ((st.status === "ok" || st.status === "stale") && mode !== "tiles") { owned.set(id, true); failures.delete(id); }
      }
    }
    if (changed) notify();
    // Not in here: the layer is still in the middle of saying that it failed.
    if (failed) setTimeout(dropFailed, 0);
  }

  function dropFailed() {
    if (!enabled) return;
    const down = [];
    for (const [id, arrived] of owned) {
      const st = layers.state(id);
      if (st?.status !== "error" || (arrived && st.layer.mode !== "tiles")) continue;
      const count = (failures.get(id)?.count ?? 0) + 1;
      failures.set(id, { count, until: Date.now() + COOLING[Math.min(count, COOLING.length) - 1] });
      down.push(id);
    }
    if (!down.length) return;
    for (const id of down) owned.delete(id);
    turn(down, false);
    notify();
    planRetry();
  }

  function planRetry() {
    clearTimeout(retry);
    const now = Date.now();
    let next = Infinity;
    for (const { until } of failures.values()) if (until > now) next = Math.min(next, until);
    if (next < Infinity) retry = setTimeout(() => { if (!moving) evaluate(); planRetry(); }, next - now + 50);
  }

  async function loadFeeds() {
    if (feeds || asking || Date.now() < askAfter) return;
    asking = true;
    try {
      const rows = await getJSON(`${api}/transit/sources`, { signal: AbortSignal.timeout(15_000) });
      if (!Array.isArray(rows)) throw new Error("not a list");
      feeds = rows.filter((row) => Number.isFinite(row?.lat) && Number.isFinite(row.lon) && row.radius > 0);
    } catch (error) {
      askAfter = Date.now() + FEEDS_RETRY;
      console.warn("smart layers: the transit feeds could not be listed", error);
    } finally { asking = false; }
    if (feeds && !moving) evaluate();
  }

  /** Looks at the view once and carries out the plan, which it returns; null when there is nothing to do. */
  function evaluate(includeLongDwell = looked) {
    if (!enabled || globalThis.document?.hidden) return null;
    const before = band;
    band = nextBand(band, earth.cameraHeight());
    if (band === null) return null;
    const lookAt = earth.center();
    if (band >= REGIONAL) void loadFeeds();
    const on = new Set(), hydrated = new Set(), coolingDown = new Set(), now = Date.now();
    for (const st of layers.states) {
      if (st.selected) on.add(st.layer.id);
      if (st.features) hydrated.add(st.layer.id);
    }
    for (const [id, { until }] of failures) if (until > now) coolingDown.add(id);
    const available = (id) => {
      const layer = layers.state(id)?.layer;
      if (!layer || layer.mode === "reference") return false;
      return id !== "transit" || Boolean(feeds?.some((feed) => distanceKm(feed, lookAt) <= feed.radius));
    };
    last = plan({ band, lookAt, enabled: on, auto: new Set(owned.keys()), lockedOff: theirs, coolingDown, protectedIds: protectedIds(),
      hydrated, profile: profileOf(), includeLongDwell, available });
    for (const id of last.retire) owned.delete(id);
    turn(last.retire, false);
    turn(last.enable, true);
    for (const id of last.enable) if (isOn(id)) owned.set(id, false);
    if (band !== before || last.retire.length || last.enable.length) notify();
    return last;
  }

  function lookLonger() {
    clearTimeout(timer);
    timer = setTimeout(() => { looked = true; evaluate(); }, LONG_LOOK);
  }
  function settle() {
    moving = false;
    looked = false;
    clearTimeout(timer);
    if (enabled) timer = setTimeout(() => { evaluate(); lookLonger(); }, SETTLED);
  }
  camera.moveStart.addEventListener(() => { moving = true; clearTimeout(timer); });
  camera.moveEnd.addEventListener(settle);
  earth.zoomSettled?.addEventListener(settle);
  // A hidden tab starts nothing; it catches up when it is looked at again.
  globalThis.document?.addEventListener?.("visibilitychange", () => { if (!document.hidden) settle(); });
  layers.onChange(watch);

  function setEnabled(value) {
    if (enabled === Boolean(value)) return;
    enabled = Boolean(value);
    clearTimeout(timer);
    clearTimeout(retry);
    if (enabled) {
      moving = false;
      looked = false;
      evaluate();
      lookLonger();
    } else {
      const ours = [...owned.keys()];
      owned.clear();
      failures.clear();
      band = null;
      last = null;
      turn(ours, false);
    }
    notify();
  }

  /** Keeps a layer that is on: from now on it is the person's. */
  function pin(id) {
    if (!isOn(id)) return false;
    claim(id);
    notify();
    return true;
  }

  return {
    get enabled() { return enabled; },
    get band() { return band; },
    get bandName() { return BAND_NAMES[band] ?? ""; },
    get owned() { return [...owned.keys()]; },
    owns: (id) => owned.has(id),
    setEnabled, pin, evaluate,
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    /** The state behind the decisions, for a look from the console. */
    debug: () => ({ enabled, band, bandName: BAND_NAMES[band] ?? "", owned: Object.fromEntries(owned), theirs: [...theirs],
      cooling: Object.fromEntries(failures), feeds: feeds?.length ?? null, profile: profileOf(), plan: last }),
  };
}
