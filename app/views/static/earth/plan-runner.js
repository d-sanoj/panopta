// Carries out a checked plan (POST /assistant/plan) on the globe, one step at a time, and reports what each step
// really did. The model decided what was meant; this file never guesses. It keeps three things between requests:
// the result sets, in a stable order ("the second one"), the one thing in focus ("it"), and the last search
// ("do the same in Germany"). A search that fails clears the focus, so "it" never falls back to an older result.

import { Cesium } from "./scene.js";
import { getJSON, resolvePlace } from "./net.js";
import { boundsOf } from "./bounds.js";
import { codeName } from "./analyst.js";
import { clock, coverageText, factsText, searchText } from "./plan-text.js";

const MAX_SETS = 8;
const EARTH_KM = 6371;
const IDS = { icao_address: "ICAO address", norad_id: "NORAD ID", mmsi: "MMSI", observation_id: "_observation_id" };
const AIR = new Set(["flights", "military-flights", "emergency-squawks"]);

/** A step that could not be done. `ask` means the person has to choose. */
export class StepError extends Error {
  constructor(message, { ask = false, repair = false } = {}) { super(message); Object.assign(this, { ask, repair }); }
}

/** What makes a row itself: its source's own ID, or for sources without one its title and exact spot. */
export function rowKey(item) {
  for (const field of Object.keys(IDS)) if (item[field] != null && String(item[field]).trim()) return `${field}:${String(item[field]).toLowerCase()}`;
  return `${item.title}|${item.lon}|${item.lat}|${item.detected ?? item.time ?? ""}`;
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

/** The last search with only the named parts changed. A filter replaces the earlier one on the same field. */
export function changed(last, step) {
  const query = { ...last.query };
  for (const [key, value] of Object.entries(step.query ?? {})) {
    query[key] = key === "filters" ? [...(query.filters ?? []).filter((old) => !value.some((rule) => rule.field === old.field)), ...value] : value;
  }
  const layer = step.layer ?? last.layer;
  // Another subject has other fields, so an order or filter made for the old one does not carry over.
  if (layer !== last.layer) for (const key of ["sort", "order", "filters", "group_by", "measure"]) if (!(key in (step.query ?? {}))) delete query[key];
  return { layer, name: step.name ?? last.name, scope: step.scope ?? last.scope, query };
}

export function createPlanRunner({ api, earth, layers, air, space, info, results, workspace, showSets, act, use, script, drawnShape = () => null, pointer = () => null, unpin = () => {} }) {
  const viewer = earth.viewer;
  let sets = [];         // result sets, oldest first: { id, name, layer, items, result, scope, shown }
  let focus = null;      // { item, set } that "it" means
  let last = null;       // the last search that ran, for "the same in …"
  let lost = null;       // why there is nothing to point at, after a search that failed or found nothing
  let shown = null;      // what this module last put in the results panel
  let seen = null;       // the feature card at the end of the last request: a different one now was picked by the person
  let before = new Map(); // layer → its opacity and visibility before the assistant first changed it
  let serial = 0;

  // --- What is on screen -----------------------------------------------------------------------

  const view = () => {
    const { camera } = viewer;
    return { destination: camera.positionWC.clone(), orientation: { heading: camera.heading, pitch: camera.pitch, roll: camera.roll } };
  };
  // "Here" and "in view" mean where the camera is going, so wait for a flight of ours that is still under way.
  let arriving = Promise.resolve();
  const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  function remember(set) {
    set.id = `set-${++serial}`;
    sets = [...sets.filter((old) => old !== set), set].slice(-MAX_SETS);
    focus = set.items.length === 1 ? { item: set.items[0], set } : null;
    lost = null;
    return set;
  }

  // Results and cards can change outside the assistant: a closed panel, a search from the box, a clicked plane.
  function sync() {
    const now = results.current;
    if (shown && now?.pins !== shown.pins) {
      for (const set of sets) set.shown = false;
      shown = null;
    }
    if (now?.pins && !shown && now.items?.length) {
      const items = now.items.map((row) => itemsOf({ features: [row.feature] }, row.layer.id)[0]);
      const layer = items[0].layer;
      remember({ name: now.title, layer, items, scope: { kind: "results", count: items.length }, shown: true,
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
        lost = null;
      }
    }
  }
  const fieldsOf = (items) => Object.fromEntries(items.slice(0, 50).flatMap((item) => Object.keys(item.feature?.properties ?? {}).filter((key) => !key.startsWith("_")).map((key) => [codeName(key), key])));

  /** What the model needs to read "it", "those" and "the same": names and counts, never coordinates or outlines. */
  function context() {
    sync();
    const follow = air.following;
    const newest = sets.at(-1);
    return {
      groups: sets.slice(-4).map((set) => ({ name: set.name, count: set.items.length, matched: set.result.matched, on_globe: Boolean(set.shown),
        items: set === newest ? set.items.slice(0, 8).map((item) => item.title) : [] })),
      focus: lost ? null : focus ? `${focus.item.title}, ${layers.state(focus.item.layer)?.layer.name ?? focus.item.layer}` : null,
      ...(lost ? { groups: [], last_search_failed: lost } : {}),
      following: follow ? String(air.findByKey?.(follow.key)?.properties?.title ?? follow.key) : space.riding?.title ?? null,
      last_request: last ? { layer: last.layer, name: last.name, scope: plainScope(last.scope), query: last.query } : null,
      drawn: Boolean(drawnShape()),
      pointer: Boolean(pointer()),
    };
  }
  const plainScope = (scope) => scope && { kind: scope.kind, name: scope.name, radius_km: scope.radius_km };

  // --- Searching -------------------------------------------------------------------------------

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

  /** A scope as query parameters. Places are looked up here, once, so "the same area" later is the same area. */
  async function locate(scope, layer, signal) {
    if (["view", "near_here"].includes(scope.kind)) await arriving;
    const at = { ...scope }, here = earth.center();
    switch (scope.kind) {
      case "region": return [at, { region: scope.name }];
      case "around": return [at, { region: scope.name, around_km: scope.radius_km }];
      case "near": {
        const place = scope.lat != null ? { name: scope.label, lat: scope.lat, lon: scope.lon } : await resolvePlace(api, scope.name);
        Object.assign(at, { label: place.name, lat: place.lat, lon: place.lon });
        return [at, { lat: place.lat, lon: place.lon, ...(scope.radius_km ? { radius_km: scope.radius_km } : {}) }];
      }
      case "near_pointer": case "near_here": {
        const spot = scope.lat != null ? scope : scope.kind === "near_pointer" ? pointer() : here;
        if (!spot) throw new StepError("The pointer is not on the globe. Point at a spot, or name a place.", { ask: true });
        Object.assign(at, { lat: spot.lat, lon: spot.lon, label: scope.kind === "near_pointer" ? "the pointer" : "the middle of the view" });
        return [at, { lat: spot.lat, lon: spot.lon, radius_km: scope.radius_km }];
      }
      case "near_results": {
        const set = current();
        const points = set.items.filter((item) => Number.isFinite(item.lon));
        if (!points.length) throw new StepError("Those results have no single position to measure from.");
        if (points.length > 200) throw new StepError(`Measuring around results works for up to 200 of them, and there are ${points.length}. Narrow them first.`, { ask: true });
        Object.assign(at, { label: points.length === 1 ? `“${points[0].title}”` : `the ${points.length} ${set.name.toLowerCase()}` });
        return [at, { centers: points.map((item) => [item.lon, item.lat]), radius_km: scope.radius_km }];
      }
      case "results": {
        const set = current();
        if (set.layer !== layer) throw new StepError(`The last results are ${set.name.toLowerCase()}, so I cannot look for something else among them.`);
        at.count = set.items.length;
        if (set.result.result_id) return [at, { within: set.result.result_id }];
        const ids = set.items.map((item) => exactKey(item)?.value);
        if (ids.some((id) => !id)) throw new StepError("Those results cannot be searched again. Run the search again first.");
        return [at, { ids }];
      }
      case "same":
        if (!last) throw new StepError("There is no earlier area. Name a place.", { ask: true });
        return locate(last.scope, layer, signal);
      case "view": { const area = viewArea(); return [at, area]; }
      case "drawn": {
        const points = drawnShape();
        if (!points) throw new StepError("Draw an area on the globe first, then ask again.", { ask: true });
        return [at, { polygon: points.slice(0, 500) }];
      }
      default: return [at, {}];
    }
  }

  function current() {
    if (lost) throw new StepError(lost, { ask: true });
    if (!sets.length) throw new StepError("There are no results yet. Say what to look for first.", { ask: true });
    return sets.at(-1);
  }

  async function query(layer, body, signal) {
    try {
      return await getJSON(`${api}/layers/${encodeURIComponent(layer)}/query`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
    } catch (error) {
      if (error.status === 422 && /^(Unknown field|No numeric values|Use a number|I cannot convert)/.test(error.message)) throw new StepError(error.message, { repair: true });
      throw error;
    }
  }

  /** Run one search and keep what it found. Nothing on the globe changes here. */
  async function search({ layer, name, scope, query: wanted }, signal, { read = false } = {}) {
    const [at, area] = await locate(scope, layer, signal);
    // Local feeds are asked about a spot; without one the server would have nothing to ask for.
    if (!area.region && area.lat == null && !area.bbox && !area.polygon && !area.centers && !area.within) Object.assign(area, earth.center());
    const result = await query(layer, { ...wanted, ...area, raw: true, save: true, outline: !read, map_selection: !read || !wanted.limit }, signal);
    signal.throwIfAborted();
    result.group_by = wanted.group_by;
    const items = itemsOf(result, layer);
    last = { layer, name, scope: at, query: wanted, read };
    return { name, layer, scope: at, query: wanted, result, items, shown: false };
  }

  // --- Drawing results -------------------------------------------------------------------------

  /** Put these sets, and only these, on the globe. Checks that each layer holds exactly the rows it was given. */
  function render(list, { move = true } = {}) {
    const was = shown, camera = view();
    const panel = showSets(list, { move, reload });
    if (panel.arrived) arriving = panel.arrived;
    for (const [id, [features]] of Object.entries(panel.pins)) {
      const st = layers.state(id);
      if (!st?.selected || st.features?.length !== features.length) {
        panel.close();
        throw new StepError(`The globe did not take the ${st?.layer.name ?? id} results, so I took them off again.`);
      }
    }
    for (const set of sets) set.shown = list.includes(set);
    const mine = shown = { pins: panel.pins, sets: list };
    // A highlight whose thing just left the globe would go on naming something that is not there.
    const lit = layers.spotlight, gone = lit?.exact && !list.some((set) => set.items.some((item) => { const key = exactKey(item); return key?.key === lit.exact.key && key.value === lit.exact.value; }));
    if (gone) layers.setSpotlight(null);
    workspace.journal({ name: `showing ${list.map((set) => set.name).join(" and ")}`, what: "results", remove({ still: stay = false } = {}) {
      if (shown === mine) {
        if (was) bring(was);
        else { if (results.current?.pins === mine.pins) results.close(); shown = null; for (const set of sets) set.shown = false; }
      } else if (results.current?.pins !== mine.pins) return false; // closed by hand since: nothing to take back
      if (gone && !layers.spotlight) layers.setSpotlight(lit);
      if (move && !stay) viewer.camera.setView(camera);
    } });
    return mine;
  }

  /** Show an earlier set again, as the newest one: "those" are what is on the globe. */
  function bring(was) {
    was.pins = showSets(was.sets, { move: false, reload }).pins;
    shown = was;
    sets = [...sets.filter((set) => !was.sets.includes(set)), ...was.sets];
    for (const set of sets) set.shown = was.sets.includes(set);
    focus = null;
    lost = null;
    return true;
  }

  // Aircraft keep moving while their results are open. Only the rows found are asked for again: who is in the list
  // never changes, and one that drops out of the feed keeps its last position.
  const reload = (layer, features) => {
    const ids = features.map((feature) => feature.properties["ICAO address"]).filter(Boolean).map(String);
    if (!AIR.has(layer) || !ids.length || ids.length !== features.length) return null;
    let rows = features;
    return async (signal) => {
      const next = await getJSON(`${api}/layers/${layer}/query`, { method: "POST", headers: { "content-type": "application/json" }, signal,
        body: JSON.stringify({ ids, raw: true, map_selection: true, ...(layer === "flights" ? {} : earth.center()) }) });
      const fresh = new Map(next.features.map((feature) => [feature.properties["ICAO address"], feature]));
      rows = rows.map((feature) => fresh.get(feature.properties["ICAO address"]) ?? feature);
      return { features: rows, fetched_at: next.fetched_at, stale: next.stale };
    };
  };

  /** Make sure one thing is drawn, without switching its whole layer on. */
  function ensureDrawn(item, set) {
    const st = layers.state(item.layer), key = exactKey(item);
    const there = st?.selected && (st.features ?? []).some((feature) => (key ? String(feature.properties[key.key] ?? "").toLowerCase() === key.value : feature === item.feature)
      && (!st.filter || st.filter(feature)));
    if (!there) render([set?.items.length === 1 ? set : { ...(set ?? alone(item)), items: [item], name: item.title }], { move: false });
  }
  const alone = (item) => ({ name: item.title, layer: item.layer, items: [item], scope: { kind: "results", count: 1 }, result: { matched: 1, examined: 1, fields: fieldsOf([item]), coverage: {} } });

  // --- Which one --------------------------------------------------------------------------------

  async function pick(target, signal) {
    if (target.kind === "named") {
      const body = { name: target.name, raw: true, limit: 8, ...earth.center() };
      const result = await query(target.layer, body, signal);
      const items = itemsOf(result, target.layer);
      const layer = layers.state(target.layer)?.layer.name.toLowerCase() ?? target.layer;
      if (!items.length) {
        const like = result.name_match?.similar ?? [];
        lost = `I could not find ${target.name} in ${layer}.`;
        focus = null;
        throw new StepError(`${lost}${like.length ? ` Did you mean ${like.join(", ")}?` : ""} ${coverageText(result)}`, { ask: like.length > 0 });
      }
      if (items.length > 1) throw new StepError(`${result.matched} ${layer} match ${target.name}: ${items.slice(0, 5).map((item) => item.title + (exactKey(item) ? ` (${exactKey(item).value})` : "")).join(", ")}. Which one?`, { ask: true });
      const set = remember({ name: items[0].title, layer: target.layer, items, scope: { kind: "results", count: 1 }, result, shown: false });
      return { items, set };
    }
    if (target.kind === "those") { const set = current(); return { items: set.items, set }; }
    if (target.kind === "item") {
      const set = current();
      const item = set.items[target.number - 1];
      if (!item) throw new StepError(`There are only ${set.items.length} results, so there is no number ${target.number}.`, { ask: true });
      focus = { item, set };
      return { items: [item], set };
    }
    if (lost) throw new StepError(lost, { ask: true });
    if (!focus && air.following) {
      const set = [...sets].reverse().find((one) => one.items.some((item) => item.icao_address?.toLowerCase() === air.following.key.toLowerCase()));
      if (set) focus = { set, item: set.items.find((item) => item.icao_address?.toLowerCase() === air.following.key.toLowerCase()) };
    }
    if (!focus) throw new StepError(sets.length ? `Which of the ${sets.at(-1).items.length} do you mean? Give its number in the list.` : "Nothing is selected. Say which one you mean.", { ask: true });
    return { items: [focus.item], set: focus.set ?? null };
  }

  // Where a thing is now: aircraft and satellites have moved since they were found.
  function spot(item) {
    const st = layers.state(item.layer), key = exactKey(item);
    const live = key && st?.selected && (st.features ?? []).find((feature) => String(feature.properties[key.key] ?? "").toLowerCase() === key.value);
    const at = AIR.has(item.layer) ? air.positionOf(String(item.icao_address)) : live && item.norad_id != null ? space.positionOf(live) : null;
    if (!at) return { lon: live?.geometry?.coordinates?.[0] ?? item.lon, lat: live?.geometry?.coordinates?.[1] ?? item.lat, height: 0 };
    const spot = Cesium.Cartographic.fromCartesian(at);
    return { lon: Cesium.Math.toDegrees(spot.longitude), lat: Cesium.Math.toDegrees(spot.latitude), height: spot.height };
  }

  // --- One thing at a time ---------------------------------------------------------------------

  async function flyTo(items, signal) {
    const camera = view();
    const places = items.map((item) => ({ item, ...spot(item) })).filter((one) => Number.isFinite(one.lon));
    if (!places.length) throw new StepError("That has no position to fly to.");
    const one = places.length === 1 ? places[0] : null;
    if (air.following) air.stop({ quiet: false });
    space.stopRide();
    earth.leaveStreetView?.();
    let destination;
    if (one) {
      const range = one.item.norad_id != null ? one.height + 1.5e6 : AIR.has(one.item.layer) ? one.height + 45000 : 120000;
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
    if (!arrived) throw new StepError(`The flight to ${name} was interrupted.`);
    workspace.journal({ name: `the flight to ${name}`, what: "camera", remove: () => viewer.camera.setView(camera) });
    return `Flew to ${name}${one ? `, at ${one.lat.toFixed(2)}, ${one.lon.toFixed(2)}` : ""}.`;
  }

  function stopFollowing() {
    const was = air.following ? String(air.findByKey?.(air.following.key)?.properties?.title ?? air.following.key) : space.riding?.title ?? null;
    if (!was) return "Nothing was being followed.";
    air.stop();
    space.stopRide();
    if (air.following || space.riding) throw new StepError("Following did not stop.");
    workspace.forget("follow");
    return `Stopped following ${was}.`;
  }

  async function follow({ items: [item], set }, signal) {
    const key = exactKey(item);
    if (!key || !["ICAO address", "NORAD ID"].includes(key.key)) throw new StepError(`${item.title} does not move, or its source gives it no number to follow it by. I can fly to it instead.`);
    const camera = view();
    ensureDrawn(item, set);
    const find = () => (layers.state(item.layer).features ?? []).find((feature) => String(feature.properties[key.key] ?? "").toLowerCase() === key.value);
    signal.throwIfAborted();
    const feature = find();
    if (!feature) throw new StepError(`${item.title} is no longer in the live data.`);
    if (key.key === "NORAD ID") { if (space.positionOf(feature)) space.ride(feature); }
    else air.follow(item.layer, feature, "chase");
    const on = key.key === "NORAD ID" ? String(space.riding?.norad ?? "") === key.value : air.following?.key?.toLowerCase() === key.value;
    if (!on) throw new StepError(`${item.title} has no live position to follow.`);
    workspace.journal({ name: `following ${item.title}`, what: "follow", remove({ still: stay = false } = {}) { air.stop(); space.stopRide(); if (!stay) viewer.camera.setView(camera); } });
    return `Following ${item.title} (${key.key} ${key.value.toUpperCase()}).`;
  }

  async function point(step, { items, set }, signal) {
    const one = items.length === 1 ? items[0] : null;
    if (step.do === "highlight" && one && exactKey(one) && !step.color) {
      ensureDrawn(one, set);
      const previous = layers.spotlight, spec = { exact: exactKey(one), layers: [one.layer], label: one.title };
      // A spotlight from an earlier highlight may dim this one's layer; the new one replaces it.
      if (layers.setSpotlight(spec) === 1) {
        workspace.journal({ name: `the highlight on ${one.title}`, what: "graphic", remove() { if (layers.spotlight?.exact === spec.exact) layers.setSpotlight(previous ?? null); } });
        return `Highlighted ${one.title}.`;
      }
      layers.setSpotlight(previous ?? null);
    }
    if (items.length > 100) throw new StepError(`Marking works for up to 100 results, and there are ${items.length}. Narrow them or pick one.`, { ask: true });
    if (step.do === "circle" && !items.every((item) => Number.isFinite(item.lon))) throw new StepError("A circle needs results with a single position.");
    const name = one ? one.title : `${items.length} results`;
    const graphic = await workspace.draw(name, items.map((item) => ({ ...item, geometry: item.feature?.geometry })), {
      color: step.color, labels: step.do === "label", buffer_km: step.do === "circle" ? step.radius_km : null }, signal);
    const said = step.do === "circle" ? `a ${step.radius_km} km circle around ${name}` : step.do === "label" ? `a label on ${name}` : `a mark on ${name}`;
    workspace.journal({ name: said, what: "graphic", remove: graphic.remove });
    return `Drew ${said}.`;
  }

  async function shaking({ items }, signal) {
    const [quake] = items;
    if (items.length !== 1) throw new StepError("Pick one earthquake for its shaking outline.", { ask: true });
    if (quake.layer !== "earthquakes" || !quake.observation_id) throw new StepError("Shaking outlines exist for earthquakes in the USGS feed only.");
    const data = await getJSON(`${api}/observations/shake/${encodeURIComponent(quake.observation_id)}`, { signal });
    if (!data.geometry?.features?.length) {
      throw new StepError(`The USGS has published no shaking map for ${quake.title}${quake.magnitude != null ? ` (M${quake.magnitude})` : ""}, so there is no measured outline to draw, and I will not make one up. I can draw a circle of a distance you choose instead.`);
    }
    const graphic = await workspace.draw(quake.title, [quake], {}, signal, data.geometry);
    workspace.journal({ name: `the shaking outline of ${quake.title}`, what: "graphic", remove: graphic.remove });
    return `Drew the USGS shaking outlines for ${quake.title}.`;
  }

  async function nextPass({ items: [item] }, here) {
    if (item.norad_id == null) throw new StepError(`Passes can be worked out for satellites only, and ${item.title} is not one in this data.`);
    const done = await act("satellite_pass", { norad: item.norad_id, lat: here.lat, lon: here.lon, visible: true, show: false });
    return `${done.note} “Here” is the middle of the map, ${here.lat.toFixed(2)}, ${here.lon.toFixed(2)}.`;
  }

  // --- Layers ----------------------------------------------------------------------------------

  async function setLayer(step, signal) {
    const st = layers.state(step.layer);
    if (!st || st.layer.mode === "reference") throw new StepError(st?.layer.access || `${step.name} has nothing to draw.`);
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
      const wanted = Math.max(0.1, step.opacity);
      if (!st.selected) layers.setLayer(step.layer, true);
      layers.setOpacity(step.layer, wanted);
      if (Math.abs(layers.opacityOf(step.layer) - wanted) > 0.001) throw new StepError(`${step.name} did not take the new opacity.`);
      done(`the opacity of ${step.name}`);
      return `${step.name} is now at ${Math.round(wanted * 100)}% opacity${wanted > step.opacity ? ", the lowest there is" : ""}.`;
    }
    const on = step.set === "on";
    if (on === st.selected) return `${step.name} was already ${step.set}.`;
    layers.setLayer(step.layer, on);
    done(`${step.name} ${step.set}`);
    if (!on) return `Turned ${step.name} off.`;
    // "On" is only true once the source has answered.
    await settled(st, signal);
    if (st.status === "error") throw new StepError(`${step.name} is switched on, but its source did not answer: ${st.error}`);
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

  // --- Comparing -------------------------------------------------------------------------------

  async function compare(signal) {
    if (!last) throw new StepError("There is nothing to compare yet. Search for something first.", { ask: true });
    const now = Date.now(), { layer, name, scope, query: wanted } = last;
    const [, area] = await locate(scope, layer, signal);
    const { limit, sort, order, last_hours: hours, ...rest } = wanted;
    const ask = (from, to) => query(layer, { ...rest, ...area, limit: 1, time_field: "auto", since: new Date(from).toISOString(), until: new Date(to).toISOString() }, signal);
    const probe = await ask(now - (hours ?? 24) * 36e5, now);
    const oldest = Date.parse(probe.time_window.oldest ?? "");
    if (!Number.isFinite(oldest)) throw new StepError(`${name} carries no times, so there is no earlier window to compare with.`);
    const held = (now - oldest) / 36e5;
    const unavailable = hours && held < hours * 1.9 ? `The source reaches back only to ${clock(oldest)}, so the ${hours} hours before these cannot be looked up.` : "";
    const half = unavailable || !hours ? held / 2 : hours;
    const [late, early] = await Promise.all([ask(now - half * 36e5, now), ask(now - 2 * half * 36e5, now - half * 36e5)]);
    signal.throwIfAborted();
    const change = late.matched - early.matched;
    const span = (from, to) => `${clock(from)} to ${clock(to)}`;
    return [unavailable || (hours ? "" : `No time window was given, so I split what the source holds (since ${clock(oldest)}) in two.`),
      unavailable ? "Within what it holds:" : "",
      `${late.matched.toLocaleString("en-US")} ${name.toLowerCase()} from ${span(now - half * 36e5, now)}, against ${early.matched.toLocaleString("en-US")} from ${span(now - 2 * half * 36e5, now - half * 36e5)}:`,
      `${change === 0 ? "no change" : `${Math.abs(change).toLocaleString("en-US")} ${change > 0 ? "more" : "fewer"}`}.`,
      late.coverage.complete ? "" : late.coverage.reason].filter(Boolean).join(" ");
  }

  // --- The steps -------------------------------------------------------------------------------

  async function perform(step, { signal, here, text }) {
    switch (step.do) {
      case "show": case "read": case "again": {
        const read = step.do === "read" || Boolean(step.read) || (step.do === "again" && last?.read && Object.keys(step.query ?? {}).length + (step.scope ? 1 : 0) + (step.layer ? 1 : 0) > 0);
        const wanted = step.do === "again" ? changed(last, step) : step;
        let set;
        try {
          set = await search(wanted, signal, { read });
        } catch (error) {
          if (signal.aborted) throw error;
          lost = `The last search did not work, so there is nothing new to point at. Search again, or name what you mean.`;
          focus = null;
          throw error;
        }
        if (!set.items.length) {
          // The old results would look like the answer to the new question.
          if (!read && shown && !step.keep) {
            const was = shown;
            results.close();
            shown = null;
            for (const old of sets) old.shown = false;
            workspace.journal({ name: "the search that found nothing", what: "results", remove: ({ still: stay } = {}) => (shown || stay ? false : bring(was)) });
          }
          lost = `The last search found no ${wanted.name.toLowerCase()}, so there is nothing to point at.`;
          focus = null;
          return { note: searchText({ ...set, drawn: read ? null : 0 }), result: set.result, empty: true };
        }
        if (!read) {
          render([...(step.keep && shown ? shown.sets : []), set]);
          if (step.color) workspace.journal({ name: "color", what: "graphic", remove: (await workspace.draw(set.name, set.items, { color: step.color }, signal)).remove });
        }
        // "The fastest of them" picks one of the results. They stay the list that "the second one" counts in.
        const among = read && wanted.scope.kind === "results" && set.items.length === 1 ? sets.at(-1) : null;
        const one = among?.items.find((item) => rowKey(item) === rowKey(set.items[0]));
        if (one) { focus = { item: one, set: among }; lost = null; } else {
          remember(set);
          set.shown = !read;
        }
        return { note: searchText({ ...set, drawn: read ? null : set.items.length }), result: set.result };
      }
      case "compare": return { note: await compare(signal) };
      case "stop_following": return { note: stopFollowing() };
      case "undo": {
        const undone = workspace.undoLast();
        if (!undone) throw new StepError("There is nothing of mine left to undo.");
        return { note: `Undid ${undone}.` };
      }
      case "clear_marks": {
        const count = workspace.clearAll();
        sets = [];
        focus = shown = last = null;
        lost = null;
        return { note: count ? "Cleared what I had put on the globe. Your own layers and pins are as they were." : "I had nothing on the globe to clear." };
      }
      case "go": {
        const camera = view();
        const done = await act("fly_to_place", { place: step.place });
        const name = done.place?.name ?? step.place;
        const stop = () => viewer.camera.cancelFlight();
        signal.addEventListener("abort", stop, { once: true });
        const arrived = await earth.arrival;
        signal.removeEventListener("abort", stop);
        signal.throwIfAborted();
        // The pin goes with the flight that set it: undo takes both back, clearing the marks only the pin.
        workspace.journal({ name: `the flight to ${name}`, what: "graphic", remove: ({ still: stay } = {}) => {
          unpin(done.place);
          if (!stay) viewer.camera.setView(camera);
        } });
        if (arrived === false) throw new StepError(`The flight to ${name} was interrupted.`);
        return { ...done, note: String(done.note ?? "").replace(/^Flying to /, "Flew to ") };
      }
      case "layer": return { note: await setLayer(step, signal) };
      case "action": {
        const done = await act(step.name, step.args ?? {});
        // "Turn everything off" also ends the results it closed.
        if (step.name === "clear_layers") { focus = null; shown = null; for (const set of sets) set.shown = false; }
        return typeof done === "string" ? { note: done } : done;
      }
      case "control": return use(step.control, step.value);
      case "script": return script(text);
      case "say": return { note: step.text };
      case "ask": throw new StepError(step.text, { ask: true });
      default: {
        const picked = await pick(step.target, signal);
        if (step.do === "fly_to") return { note: await flyTo(picked.items, signal) };
        if (step.do === "details") return { note: picked.items.slice(0, 3).map((item) => factsText(item, picked.set?.result.fields ?? fieldsOf([item]))).join(" "), facts: true };
        if (step.do === "next_pass") return { note: await nextPass(picked, here) };
        if (step.do === "shaking_outline") return { note: await shaking(picked, signal) };
        if (step.do === "follow") {
          if (picked.items.length !== 1) throw new StepError(`Only one thing can be followed at a time. Which of the ${picked.items.length}?`, { ask: true });
          return { note: await follow(picked, signal) };
        }
        if (step.do === "isolate") {
          render([picked.items.length === picked.set?.items.length ? picked.set : { ...(picked.set ?? alone(picked.items[0])), items: picked.items, name: picked.items[0].title }], { move: false });
          return { note: `Showing only ${picked.items.length === 1 ? picked.items[0].title : `those ${picked.items.length}`}.` };
        }
        return { note: await point(step, picked, signal) };
      }
    }
  }

  const follows = (step) => Boolean(step.target && ["it", "item", "those"].includes(step.target.kind)) || ["again", "compare"].includes(step.do) || ["results", "near_results", "same"].includes(step.scope?.kind);

  /**
   * Run checked steps in order. onStep(index, { status, note }) hears each one. Returns
   * { done: [{ step, ok, note, … }], ok, repair }: `repair` is a message for the model when a step named something
   * the data does not have and nothing has been done yet.
   */
  async function run(steps, { signal, text = "", onStep = () => {} }) {
    const done = [];
    if (steps.some((step) => step.do === "next_pass")) await arriving;
    const here = earth.center();
    let broken = false;
    for (const [at, step] of steps.entries()) {
      signal.throwIfAborted();
      if (broken && follows(step)) {
        const note = "Not done, because it depended on the step before.";
        done.push({ step, ok: false, skipped: true, note });
        onStep(at, { status: "failed", note });
        continue;
      }
      onStep(at, { status: "running" });
      try {
        const value = await perform(step, { signal, here, text });
        signal.throwIfAborted();
        const ok = value?.ok !== false;
        done.push({ step, ok, note: value?.note ?? "", value, facts: value?.facts });
        if (!ok || value?.empty) broken = true;
        onStep(at, { status: ok ? "done" : "failed", note: value?.note });
      } catch (error) {
        if (signal.aborted) throw error;
        if (error.repair && !done.some((one) => one.ok)) { onStep(at, { status: "failed", note: error.message }); return { done, ok: false, repair: error.message }; }
        done.push({ step, ok: false, ask: Boolean(error.ask), note: error.message });
        onStep(at, { status: "failed", note: error.message });
        broken = true;
      }
    }
    seen = info.current?.feature ?? null;
    return { done, ok: done.every((one) => one.ok) };
  }

  return { run, context, get sets() { return sets; }, get focus() { return focus; }, get lastSearch() { return last; },
    reset() { sets = []; focus = last = shown = lost = null; before.clear(); } };
}
