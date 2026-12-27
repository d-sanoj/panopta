// The exact results of searches on the globe: which rows are drawn, where a thing is now, flying to it, following it,
// and taking any of it back. A set holds the rows of one query in a stable order, so "the second one" stays the second
// one. What is drawn is checked row by row against what was asked for. The map's tools (map-tools.js) decide
// what to do; nothing here reads a request.

import { Cesium } from "./scene.js";
import { getJSON } from "./net.js";
import { boundsOf } from "./bounds.js";

const MAX_SETS = 12;
const EARTH_KM = 6371;
const IDS = { icao_address: "ICAO address", norad_id: "NORAD ID", mmsi: "MMSI", observation_id: "_observation_id" };
const AIR = new Set(["flights", "military-flights", "emergency-squawks"]);

/** A field's name as code writes it: "Depth (km)" → depth_km. A connected app reads items by these names. */
export function codeName(key) {
  return String(key).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "") || String(key);
}

/** What makes a row itself: its source's own ID, or for sources without one its title and exact spot. */
export function rowKey(item) {
  for (const field of Object.keys(IDS)) if (item[field] != null && String(item[field]).trim()) return `${field}:${String(item[field]).toLowerCase()}`;
  return `${item.title}|${item.lon}|${item.lat}|${item.detected ?? item.time ?? ""}`;
}

/** Whether a thing reports that it is on its way: a ship's number, or both how fast and where to. */
export const moves = (item) => Number.isFinite(item.lon) && (item.mmsi != null || (["speed", "ground_speed"].some((word) => reports(item, word)) && ["track", "course", "heading"].some((word) => reports(item, word))));
const reports = (item, word) => Object.keys(item).some((name) => (name === word || name.startsWith(`${word}_`)) && Number.isFinite(item[name]));

/** The same thing in a newer reading of its layer: by its own number, or by a name that only it has. */
export function movingAgain(item, features) {
  const key = exactKey(item), same = features.filter(({ geometry, properties: p }) => geometry?.type === "Point" && (key ? String(p[key.key] ?? "").toLowerCase() === key.value : p.title === item.title));
  return key || same.length === 1 ? same[0] ?? null : null;
}

/** The exact property to match on the globe, for rows whose source gives them an ID. */
export function exactKey(item) {
  for (const [field, key] of Object.entries(IDS)) if (item[field] != null && String(item[field]).trim()) return { key, value: String(item[field]).toLowerCase() };
  return null;
}

/** Rows with code names from published features, keeping each feature for drawing. */
export function itemsOf(result, layer) {
  return (result.features ?? []).map((feature) => {
    const p = feature.properties ?? {};
    const item = {};
    for (const [key, value] of Object.entries(p)) if (!key.startsWith("_")) item[codeName(key)] = value;
    if (p._observation_id != null) item.observation_id = p._observation_id;
    if (feature.geometry?.type === "Point") [item.lon, item.lat] = feature.geometry.coordinates;
    if (feature.distance_km != null) item.distance_km = feature.distance_km;
    Object.defineProperties(item, { feature: { value: { type: "Feature", properties: p, geometry: feature.geometry }, enumerable: false },
      layer: { value: p["Source layer"] ?? layer, enumerable: false } });
    return item;
  });
}

const shortName = (name) => String(name ?? "").split(",")[0];
/** The groups of one result, in the order the areas were asked about, each with the exact rows it holds. */
export function groupsOf(result, items, name) {
  const rows = result.features ?? [];
  if (!result.areas) return [{ name, keys: new Set(items.map(rowKey)), matched: result.matched, result_id: result.result_id, whole: true }];
  return result.areas.map((area, at) => ({ name: area.name, keys: new Set(items.filter((_, row) => rows[row]?.areas?.includes(at)).map(rowKey)),
    matched: area.matched, error: area.error, frame: area.frame, result_id: area.result_id, kind: area.kind }));
}

export function createGlobeResults({ earth, layers, air, space, info, results, workspace, showSets, frame = null, api }) {
  const viewer = earth.viewer;
  let sets = [];          // result sets, oldest first: { name, layer, items, result, groups, shown }
  let focus = null;       // { item, set } the person picked last
  let shown = null;       // what this module last put in the results panel
  let seen = null;        // the feature card that was already there: a different one was picked by the person
  let before = new Map(); // layer → its opacity and visibility before a connected app first changed it

  const view = () => {
    const { camera } = viewer;
    return { destination: camera.positionWC.clone(), orientation: { heading: camera.heading, pitch: camera.pitch, roll: camera.roll } };
  };
  const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  function remember(set) {
    sets = [...sets.filter((old) => old !== set), set].slice(-MAX_SETS);
    focus = set.items.length === 1 ? { item: set.items[0], set } : null;
    return set;
  }

  // Results and cards can change by hand: a closed panel, a search from the box, a clicked plane.
  function sync() {
    const now = results.current;
    if (shown && now?.pins !== shown.pins) {
      for (const set of sets) set.shown = false;
      shown = null;
    }
    if (now?.pins && !shown && now.items?.length) {
      const items = now.items.map((row) => itemsOf({ features: [row.feature] }, row.layer.id)[0]);
      const layer = items[0].layer;
      remember({ name: now.title, layer, items, groups: [{ name: now.title, keys: new Set(items.map(rowKey)), matched: items.length, whole: true }], shown: true,
        result: { matched: items.length, examined: items.length, fields: fieldsOf(items), coverage: {} } });
      shown = { pins: now.pins, sets: [sets.at(-1)] };
    }
    const card = info.current;
    if (card?.feature?.properties && card.feature !== seen) {
      const [item] = itemsOf({ features: [card.feature] }, card.layerId ?? card.layer?.id);
      if (item.layer && layers.state(item.layer)) {
        const key = rowKey(item);
        const set = [...sets].reverse().find((one) => one.items.some((row) => rowKey(row) === key));
        focus = { item: set?.items.find((row) => rowKey(row) === key) ?? item, set: set ?? null };
      }
    }
  }
  const fieldsOf = (items) => Object.fromEntries(items.slice(0, 50).flatMap((item) => Object.keys(item.feature?.properties ?? {}).filter((key) => !key.startsWith("_")).map((key) => [codeName(key), key])));

  function viewArea() {
    const rectangle = viewer.camera.computeViewRectangle();
    const height = viewer.camera.positionCartographic.height / 1000;
    if (rectangle && Cesium.Math.toDegrees(rectangle.width) < 170) {
      const [w, s, e, n] = ["west", "south", "east", "north"].map((side) => +Cesium.Math.toDegrees(rectangle[side]).toFixed(5));
      return { bbox: [w, s, e, n] };
    }
    // The whole disc is in sight: what lies over the horizon is not in view.
    const { lat, lon } = earth.center();
    return { lat, lon, radius_km: Math.round(EARTH_KM * Math.acos(EARTH_KM / (EARTH_KM + height))) };
  }

  // --- Drawing results -------------------------------------------------------------------------

  /** Everything this module remembers, so undo brings back what was picked together with the picture. */
  const memory = () => ({ shown, sets, on: new Set(sets.filter((set) => set.shown)) });
  function recall(was) {
    ({ sets } = was);
    for (const set of sets) set.shown = was.on.has(set);
    focus = null;
    shown = was.shown;
    if (shown) shown.pins = showSets(shown.sets, { move: false, reload }).pins;
  }

  /** The rows of each group the globe does not hold, and the rows it holds that nobody asked for. A count alone would
   *  not notice that one country is there twice and the other not at all. */
  function missing(list, pins) {
    const wanted = new Map(), problems = [];
    for (const set of list) for (const item of set.items) (wanted.get(item.layer) ?? wanted.set(item.layer, new Map()).get(item.layer)).set(rowKey(item), item);
    for (const id of Object.keys(pins)) {
      const st = layers.state(id), name = st?.layer.name ?? id;
      const features = st?.selected ? layers.held?.(id) ?? st.features ?? [] : [];
      const there = new Set(itemsOf({ features }, id).map(rowKey));
      const asked = wanted.get(id) ?? new Map();
      for (const set of list.filter((one) => one.items.some((item) => item.layer === id))) for (const group of set.groups) {
        const lost = set.items.filter((item) => item.layer === id && group.keys.has(rowKey(item)) && !there.has(rowKey(item)));
        if (lost.length) problems.push(`${lost.length === group.keys.size ? "the" : `${lost.length} of the`} ${name.toLowerCase()} ${group.whole ? "results" : `in ${shortName(group.name)}`}`);
      }
      const extra = [...there].filter((key) => !asked.has(key)).length;
      if (extra) problems.push(`only the ${name.toLowerCase()} results (${extra} others are drawn too)`);
    }
    for (const id of wanted.keys()) if (!pins[id]) problems.push(`the ${layers.state(id)?.layer.name ?? id} results`);
    return problems;
  }

  const named = (was) => was.shown?.sets.map((set) => set.name).join(" and ") || null;

  /** Put these sets, and only these, on the globe, in one go. Checks that the globe holds exactly the rows it was given. */
  function render(list, { name = null, was = memory() } = {}) {
    const panel = showSets(list, { move: false, reload });
    const problems = missing(list, panel.pins);
    if (problems.length) {
      panel.close();
      recall(was);
      throw new Error(`The globe did not take ${problems.join(" and ")}, so I ${was.shown ? "put back what was there" : "took them off again"}.`);
    }
    for (const set of sets) set.shown = list.includes(set);
    for (const set of list) set.shown = true;
    const mine = shown = { pins: panel.pins, sets: list };
    workspace.journal({ name: name ?? `showing ${list.map((set) => set.name).join(" and ")}`, what: "results", back: named(was), remove() {
      if (shown === mine) {
        if (!was.shown && results.current?.pins === mine.pins) results.close();
        recall(was);
      } else if (results.current?.pins !== mine.pins) return false; // closed by hand since: nothing to take back
    } });
    return mine;
  }

  // One request names at most 5,000 things, so a longer list is asked for in parts.
  const inParts = (list, most = 5000) => Array.from({ length: Math.ceil(list.length / most) }, (_, part) => list.slice(part * most, (part + 1) * most));
  const askFor = (layer, ids, signal) => getJSON(`${api}/capabilities/query_layer`, { method: "POST", headers: { "content-type": "application/json" }, signal,
    body: JSON.stringify({ layer, ids, raw: true, map_selection: true, ...(layer === "flights" ? {} : earth.center()) }) });

  // Aircraft keep moving while their results are open. Only the rows found are asked for again: who is in the list
  // never changes, and one that drops out of the feed keeps its last position.
  const reload = (layer, features) => {
    const ids = features.map((feature) => feature.properties["ICAO address"]).filter(Boolean).map(String);
    if (!AIR.has(layer) || !ids.length || ids.length !== features.length) return null;
    let rows = features;
    return async (signal) => {
      const fresh = new Map();
      let next;
      for (const some of inParts(ids)) {
        next = await askFor(layer, some, signal);
        for (const feature of next.features) fresh.set(feature.properties["ICAO address"], feature);
      }
      rows = rows.map((feature) => fresh.get(feature.properties["ICAO address"]) ?? feature);
      return { features: rows, fetched_at: next.fetched_at, stale: next.stale };
    };
  };

  /** Make sure one thing is drawn, without switching its whole layer on. */
  function ensureDrawn(item, set) {
    const st = layers.state(item.layer), key = exactKey(item);
    const there = st?.selected && (st.features ?? []).some((feature) => (key ? String(feature.properties[key.key] ?? "").toLowerCase() === key.value : feature === item.feature)
      && (!st.filter || st.filter(feature)));
    if (!there) render([set?.items.length === 1 ? set : only(item, set)], {});
  }
  const only = (item, set) => ({ ...(set ?? alone(item)), items: [item], name: item.title, groups: [{ name: item.title, keys: new Set([rowKey(item)]), matched: 1, whole: true }] });
  const alone = (item) => ({ name: item.title, layer: item.layer, items: [item], groups: [{ name: item.title, keys: new Set([rowKey(item)]), matched: 1, whole: true }], result: { matched: 1, examined: 1, fields: fieldsOf([item]), coverage: {} } });

  // A drawing asks for thousands of things at once, so what a layer holds is listed once by its number, not searched for each.
  const listed = new WeakMap();
  function byKey(features, name) {
    let known = listed.get(features);
    if (known?.name !== name || known.size !== features.length) {
      known = { name, size: features.length, map: new Map() };
      for (const feature of features) { const value = String(feature.properties[name] ?? "").toLowerCase(); if (!known.map.has(value)) known.map.set(value, feature); }
      listed.set(features, known);
    }
    return known.map;
  }

  /** Where an aircraft or satellite is at any later moment, from its report. Null for anything else. */
  const movesAs = (item, feature) => (AIR.has(item.layer) ? air.reckon(feature) : item.norad_id != null ? space.reckon(feature) : null);

  // Where a thing is now: aircraft and satellites have moved since they were found.
  // Rows a query worked out have no feed to ask: a height the code gave them is where they are.
  const ownHeight = (item) => ((item.layer === "query" && item.feature?.geometry?.type === "Point" && item.feature.geometry.coordinates[2]) || 0);
  function spot(item) {
    const st = layers.state(item.layer), key = exactKey(item);
    const live = key && st?.selected && st.features ? byKey(st.features, key.key).get(key.value) : null;
    const at = AIR.has(item.layer) ? air.positionOf(String(item.icao_address)) : live && item.norad_id != null ? space.positionOf(live) : null;
    if (!at) {
      // Not drawn now: worked out from its last report, as for a drawing that follows it, so it is never put on the ground.
      const now = item.feature?.geometry?.type === "Point" && exactKey(item) ? movesAs(item, live || item.feature)?.() : null;
      if (Number.isFinite(now?.lon) && Number.isFinite(now.lat)) return { ...now, height: now.height || 0 };
      return { lon: live?.geometry?.coordinates?.[0] ?? item.lon, lat: live?.geometry?.coordinates?.[1] ?? item.lat, height: ownHeight(item) };
    }
    const spot = Cesium.Cartographic.fromCartesian(at);
    return { lon: Cesium.Math.toDegrees(spot.longitude), lat: Cesium.Math.toDegrees(spot.latitude), height: spot.height };
  }

  /** Keeps things that move up to date for a drawing of them, whether or not their layer is on. Between reports each goes
   *  on along its course. Who is in it never changes, and one that drops out of the feed keeps going from its last report. */
  function watch(items) {
    const course = new Map(), known = new Map(items.map((item) => [rowKey(item), item])), byLayer = new Map(), stop = new AbortController();
    const set = (item, feature) => course.set(rowKey(item), movesAs(item, feature) ?? (() => ({ lon: feature.geometry.coordinates[0], lat: feature.geometry.coordinates[1], height: 0 })));
    for (const item of items) {
      if (!exactKey(item) || item.feature?.geometry?.type !== "Point" || !(AIR.has(item.layer) || item.norad_id != null || item.mmsi != null)) continue;
      set(item, item.feature);
      (byLayer.get(item.layer) ?? byLayer.set(item.layer, []).get(item.layer)).push(item);
    }
    async function refresh() {
      if (document.hidden) return;
      for (const [layer, rows] of byLayer) for (const some of inParts(rows)) {
        try {
          const next = await askFor(layer, some.map((item) => String(exactKey(item).value)), AbortSignal.any([stop.signal, AbortSignal.timeout(30000)]));
          for (const row of itemsOf(next, layer)) { const item = known.get(rowKey(row)); if (item && row.feature.geometry?.type === "Point") set(item, row.feature); }
        } catch { if (stop.signal.aborted) return; /* its last course goes on until the next try */ }
      }
    }
    const timer = byLayer.size ? setInterval(refresh, 20000) : 0;
    return { spot: (item) => (course.has(rowKey(item)) ? course.get(rowKey(item))() : null), stop() { clearInterval(timer); stop.abort(); } };
  }

  /** Which of these the person flies or rides along with now: that one is a 3D model in the middle of the view. */
  const ridden = (item) => (air.following ? AIR.has(item.layer) && String(item.icao_address ?? "").toLowerCase() === air.following.key.toLowerCase()
    : space.riding?.norad != null && item.norad_id != null && Number(item.norad_id) === Number(space.riding.norad));
  const riding = () => (air.following ? `air ${air.following.key}` : space.riding?.norad != null ? `space ${space.riding.norad}` : "");

  // --- One thing at a time ---------------------------------------------------------------------

  async function flyTo(items, signal, height = 120000) {
    const camera = view();
    const places = items.map((item) => ({ item, ...spot(item) })).filter((one) => Number.isFinite(one.lon));
    if (!places.length) throw new Error("That has no position to fly to.");
    const one = places.length === 1 ? places[0] : null;
    if (air.following) air.stop({ quiet: false });
    space.stopRide();
    leave();
    earth.leaveStreetView?.();
    let destination = null;
    if (frame && !one) {
      // Several things are framed in the part of the window that no panel covers.
      await frame(places.map(({ lon, lat }) => [lon, lat]));
      signal.throwIfAborted();
      workspace.journal({ name: `the flight to all ${places.length}`, what: "camera", remove: () => viewer.camera.setView(camera) });
      return `Flew to all ${places.length}.`;
    }
    if (one) {
      const range = one.item.norad_id != null ? one.height + 1.5e6 : AIR.has(one.item.layer) ? one.height + 45000 : height;
      destination = Cesium.Cartesian3.fromDegrees(one.lon, one.lat, range);
    } else {
      const [w, s, e, n] = boundsOf(places.map(({ lon, lat }) => [lon, lat]));
      destination = Cesium.Rectangle.fromDegrees(w - 0.3, Math.max(-89, s - 0.3), e + 0.3, Math.min(89, n + 0.3));
    }
    const arrived = await new Promise((resolve) => {
      const cancel = () => viewer.camera.cancelFlight();
      signal.addEventListener("abort", cancel, { once: true });
      const done = (ok) => { signal.removeEventListener("abort", cancel); resolve(ok); };
      viewer.camera.flyTo({ destination, duration: still() ? 0 : 1.6, complete: () => done(true), cancel: () => done(false) });
    });
    signal.throwIfAborted();
    const name = one ? one.item.title : `all ${places.length}`;
    if (!arrived) throw new Error(`The flight to ${name} was interrupted.`);
    workspace.journal({ name: `the flight to ${name}`, what: "camera", remove: () => viewer.camera.setView(camera) });
    return `Flew to ${name}${one ? `, at ${one.lat.toFixed(2)}, ${one.lon.toFixed(2)}` : ""}.`;
  }

  // Ships, trains, balloons: whatever reports where it is and how it moves. The view goes along by as much as the thing
  // moved, so the person can still turn and zoom. Aircraft and satellites have views of their own.
  let along = null;
  function leave() { clearInterval(along?.timer); along = null; }
  async function goAlong(item, set, signal) {
    ensureDrawn(item, set);
    const find = () => movingAgain(item, layers.state(item.layer)?.features ?? []);
    if (!find()) throw new Error(`${item.title} is no longer in the live data.`);
    const camera = view();
    await flyTo([item], signal, 30000);
    let at = find()?.geometry.coordinates ?? [item.lon, item.lat];
    along = { title: item.title, timer: setInterval(() => {
      if (!layers.state(item.layer)?.selected) { leave(); return; } // taken off the map: nothing to go along with
      const now = find()?.geometry.coordinates;
      if (!now || (now[0] === at[0] && now[1] === at[1])) return;
      const eye = viewer.camera.positionCartographic, { heading, pitch, roll } = viewer.camera;
      const lon = Cesium.Math.toDegrees(eye.longitude) + now[0] - at[0], lat = Math.max(-89.9, Math.min(89.9, Cesium.Math.toDegrees(eye.latitude) + now[1] - at[1]));
      at = now;
      viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(lon, lat, eye.height), orientation: { heading, pitch, roll }, duration: still() ? 0 : 1.2 });
    }, 2000) };
    workspace.journal({ name: `following ${item.title}`, what: "follow", remove({ still: stay = false } = {}) { leave(); if (!stay) viewer.camera.setView(camera); } });
    return `Following ${item.title}. The view goes along each time its source reports a new position.`;
  }

  function stopFollowing() {
    if (along) { const { title } = along; leave(); workspace.forget("follow"); return `Stopped following ${title}.`; }
    const was = air.following ? String(air.findByKey?.(air.following.key)?.properties?.title ?? air.following.key) : space.riding?.title ?? null;
    if (!was) return "Nothing was being followed.";
    air.stop();
    space.stopRide();
    if (air.following || space.riding) throw new Error("Following did not stop.");
    workspace.forget("follow");
    return `Stopped following ${was}.`;
  }

  async function follow({ items: [item], set }, signal) {
    const key = exactKey(item);
    if (!key || !["ICAO address", "NORAD ID"].includes(key.key)) {
      if (moves(item)) return goAlong(item, set, signal);
      throw new Error(`${item.title} does not move, or its source does not say how. I can fly to it instead.`);
    }
    leave();
    const camera = view();
    ensureDrawn(item, set);
    const find = () => (layers.state(item.layer).features ?? []).find((feature) => String(feature.properties[key.key] ?? "").toLowerCase() === key.value);
    signal.throwIfAborted();
    const feature = find();
    if (!feature) throw new Error(`${item.title} is no longer in the live data.`);
    if (key.key === "NORAD ID") { if (space.positionOf(feature)) space.ride(feature); }
    else air.follow(item.layer, feature, "chase");
    const on = key.key === "NORAD ID" ? String(space.riding?.norad ?? "") === key.value : air.following?.key?.toLowerCase() === key.value;
    if (!on) throw new Error(`${item.title} has no live position to follow.`);
    workspace.journal({ name: `following ${item.title}`, what: "follow", remove({ still: stay = false } = {}) { air.stop(); space.stopRide(); if (!stay) viewer.camera.setView(camera); } });
    return `Following ${item.title} (${key.key} ${key.value.toUpperCase()}).`;
  }

  // --- Layers ----------------------------------------------------------------------------------

  async function setLayer(step, signal) {
    const st = layers.state(step.layer);
    if (!st || st.layer.mode === "reference") throw new Error(st?.layer.access || `${step.name} has nothing to draw.`);
    const now = { visible: st.selected, opacity: layers.opacityOf(step.layer) };
    const put = ({ visible, opacity }) => { if (layers.opacityOf(step.layer) !== opacity) layers.setOpacity(step.layer, opacity); if (st.selected !== visible) layers.setLayer(step.layer, visible); };
    const done = (what) => workspace.journal({ name: what, what: "layer", remove: () => put(now) });
    if (step.set === "restore") {
      const was = before.get(step.layer);
      if (!was) return `${step.name} is as it was: I have not changed it.`;
      // "Restore it" after changing how see-through a layer is means the look; the layer itself stays.
      const back = was.opacity === now.opacity ? was : { visible: now.visible, opacity: was.opacity };
      put(back);
      done(`putting ${step.name} back`);
      before.delete(step.layer);
      return `Put ${step.name} back: ${st.selected ? `on, at ${Math.round(layers.opacityOf(step.layer) * 100)}%` : "off"}.`;
    }
    if (!before.has(step.layer)) before.set(step.layer, now);
    if (step.set === "opacity") {
      // "Dim it" gives no number: half of what it is now, and the answer says so.
      const asked = step.opacity ?? now.opacity / 2, wanted = Math.max(0.1, asked);
      if (!st.selected) layers.setLayer(step.layer, true);
      layers.setOpacity(step.layer, wanted);
      if (Math.abs(layers.opacityOf(step.layer) - wanted) > 0.001) throw new Error(`${step.name} did not take the new opacity.`);
      done(`the opacity of ${step.name}`);
      return `${step.name} is now at ${Math.round(wanted * 100)}% opacity${wanted > asked ? ", the lowest there is" : ""}${step.opacity == null ? " (you gave no number, so I halved it)" : ""}.`;
    }
    const on = step.set === "on";
    if (on === st.selected) return `${step.name} was already ${step.set}.`;
    layers.setLayer(step.layer, on);
    done(`${step.name} ${step.set}`);
    if (!on) return `Turned ${step.name} off.`;
    // "On" is only true once the source has answered.
    await settled(st, signal);
    if (st.status === "error") throw new Error(`${step.name} is switched on, but its source did not answer: ${st.error}`);
    if (st.status === "zoom") return `Turned ${step.name} on. Zoom in closer to see it.`;
    return `Turned ${step.name} on${st.count != null ? `: ${st.count.toLocaleString("en-US")} on the globe` : ""}${st.status === "loading" ? ", still loading" : ""}.`;
  }

  const settled = (st, signal, most = 12000) => new Promise((resolve) => {
    const ready = () => !st.selected || !["loading", "idle", undefined, null].includes(st.status);
    if (ready()) return resolve();
    const finish = () => { stop(); clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
    const stop = layers.onChange(() => { if (ready()) finish(); });
    const timer = setTimeout(finish, most);
    signal.addEventListener("abort", finish, { once: true });
    return undefined;
  });

  return {
    viewArea, spot, watch, riding, ridden, flyTo,
    /** Whether the view goes along with something, which nothing but the person ends. */
    accompanies: () => Boolean(along || riding()),
    follow, stopFollowing, setLayer,
    /** What a query returned, as a set that can be shown, pointed at and measured from. Nothing on the globe changes. */
    keep: (result, layer, name, items = itemsOf(result, layer)) => ({ name, layer, result, items, shown: false, groups: groupsOf(result, items, name) }),
    /** Take sets off the globe. Those beside them stay. */
    hide(list) {
      sync();
      const there = shown?.sets.filter((set) => list.includes(set)) ?? [];
      if (!there.length) return 0;
      const was = memory(), rest = shown.sets.filter((set) => !list.includes(set));
      if (rest.length) render(rest, { was, name: "taking results off" });
      else {
        results.close();
        shown = null;
        for (const one of sets) one.shown = false;
        workspace.journal({ name: "taking the results off", what: "results", back: named(was), remove: ({ still: stay } = {}) => (shown || stay ? false : recall(was)) });
      }
      return there.length;
    },
    /** The sets on the globe now. */
    get shown() { sync(); return shown?.sets ?? []; },
    /** What the person clicked or picked last: { item, set }. */
    get focus() { sync(); return focus; },
    /** The card that is open now is not news: it was there when the last request ended. */
    settle() { seen = info.current?.feature ?? null; },
  };
}
