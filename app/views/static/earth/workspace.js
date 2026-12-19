// The assistant owns only its result sets and graphics. A read never opens or repaints a feed.
import { createPlans } from "./workspace-plans.js";
import { Cesium } from "./scene.js";
import { getJSON, resolvePlace } from "./net.js";

const MAX_GROUPS = 12;
const isPoint = (row) => Number.isFinite(row.lon) && Number.isFinite(row.lat);
const fail = (note) => ({ ok: false, receipt: true, note });
const receipt = (note) => ({ ok: true, receipt: true, note });
const identities = { norad_id: "NORAD ID", icao_address: "ICAO address", mmsi: "MMSI", observation_id: "_observation_id" };

export function identity(row) {
  for (const [field, key] of Object.entries(identities)) {
    if (row[field] != null && String(row[field]).trim()) return { key, value: String(row[field]).toLowerCase() };
  }
  return null;
}

export function describe(layer) {
  const { id, name, description, access, mode, coverage, local, refresh, bbox, sources } = layer;
  const actions = mode === "data" ? ["find", "query", "mark", "highlight", "isolate", "buffer", "fly", "watch", "compare", "view"]
    : mode === "tiles" ? ["view"] : [];
  if (["flights", "military-flights", "satellites", "iss"].includes(id) || id?.startsWith("sat-")) actions.push("follow");
  if (id === "earthquakes") actions.push("contours");
  if (id === "meteor-archive") actions.push("day");
  return { id, name, description, access, mode, coverage, local, refresh, bbox, sources, actions };
}

export function compareSets(left, right, field) {
  const keys = (rows) => {
    const values = rows.map((row) => field ? row[field] : identity(row)?.value);
    if (values.some((v) => v == null || v === "")) throw new Error("Choose a shared, nonempty comparison field.");
    return new Set(values.map(String));
  };
  const a = keys(left), b = keys(right);
  return { leftOnly: [...a].filter((key) => !b.has(key)), rightOnly: [...b].filter((key) => !a.has(key)),
    common: [...a].filter((key) => b.has(key)) };
}

export function createWorkspace({ earth, layers, air, space }, api, notify = () => {}, showMatches) {
  const plans = createPlans(() => localStorage);
  const viewer = earth.viewer;
  const groups = new Map(), edits = [], watches = new Map();
  let focus = null;
  const state = () => ({ focus, groups: [...groups].map(([name, group]) => ({
    name, layer: group.layer, count: group.items.length, matched: group.matched, first: group.items[0]?.title,
    stale: group.stale, fetched_at: group.fetched_at, watch: watches.get(name)?.status,
  })), overlays: edits.map((edit) => edit.name) });

  function undo() {
    const edit = edits.pop();
    if (!edit) return fail("No assistant graphic or filter to undo.");
    edit.remove();
    viewer.scene.requestRender();
    return receipt("Restored the previous view of " + edit.name + ".");
  }

  function clear() {
    for (const watch of watches.values()) watch.controller.abort();
    watches.clear();
    while (edits.length) undo();
    groups.clear();
    focus = null;
    return receipt("Cleared assistant groups, watches and graphics.");
  }

  function view({ layer, visible, opacity, style }) {
    const st = layers.state(layer);
    if (!st || st.layer.mode === "reference") return fail("This layer has no map renderer.");
    const styles = layers.styleOptions(layer);
    if (visible != null && typeof visible !== "boolean") return fail("Use true or false for visible.");
    if (opacity != null && (!Number.isFinite(opacity) || opacity < 0.1 || opacity > 1)) return fail("Opacity must be 0.1 to 1.");
    if (style && !styles.some((choice) => choice.id === style)) return fail("Load the layer first and choose one of " + styles.map((s) => s.id).join(", "));
    if (visible != null) layers.setLayer(layer, visible);
    if (opacity != null) layers.setOpacity(layer, opacity);
    if (style) layers.setStyle(layer, style);
    const result = { visible: st.selected, status: st.status, opacity: layers.opacityOf(layer), style: layers.styleOf(layer), styles };
    if (visible == null && opacity == null && !style) return result;
    return { ...result, ...receipt(layer + (st.selected ? " enabled" : " disabled") + " · " + st.status
      + " · opacity " + result.opacity + (result.style ? " · " + result.style : "")) };
  }

  function groupFor(name) {
    const group = groups.get(name);
    if (!group) throw new Error("Query a layer first or choose an existing group.");
    return group;
  }

  async function query(options, signal, source = groups) {
    const { layer, near, around, ...body } = options;
    const info = layers.state(layer)?.layer;
    if (!info || info.mode !== "data") throw new Error(info?.access || "Choose a data layer from the catalog.");
    if (near && around) throw new Error("Choose either a place or a group for proximity.");
    if (near) {
      const { lat, lon } = await resolvePlace(api, near);
      Object.assign(body, { lat, lon });
      body.radius_km ??= 50;
    } else if (around) {
      const points = source.get(around)?.items;
      if (!points) throw new Error("Query the referenced group first.");
      if (!points.every(isPoint) || points.length > 20) throw new Error("Choose up to 20 point results for a proximity join.");
      body.centers = points.map((row) => [row.lon, row.lat]);
      body.radius_km ??= 50;
    } else if (info.local && !body.region && !body.bbox && body.lat == null && body.lon == null) {
      const { lat, lon } = earth.center();
      Object.assign(body, { lat, lon });
    }
    signal.throwIfAborted();
    const result = await getJSON(api + "/layers/" + encodeURIComponent(layer) + "/query", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
    });
    return { layer, ...result };
  }

  // Only explicit watches run timers. They reuse the same feed cache and pause in hidden tabs.
  function watch(name, group, interval) {
    if (!watches.has(name) && watches.size >= 3) return fail("Stop a watch first. Three can run at once.");
    const seconds = Math.max(30, layers.state(group.layer).layer.refresh, Number(interval) || 0);
    if (!Number.isFinite(seconds) || seconds > 86400) return fail("Use an interval of at most one day.");
    watches.get(name)?.controller.abort();
    const controller = new AbortController(), { signal } = controller;
    const job = { controller, status: "Waiting for the next update." };
    watches.set(name, job);
    let timer;
    const tick = async () => {
      if (!document.hidden) {
        try {
          const next = await query(group.options, signal);
          if (signal.aborted) return;
          job.status = (next.stale ? "Stale. " : "") + group.matched + " → " + next.matched + " matches at " + next.fetched_at;
          if (!next.stale && group.matched !== next.matched && job.last !== next.matched) notify(name + " · " + job.status);
          job.last = next.matched;
          if (next.items.length && !next.stale) Object.assign(group, next);
          else job.status += ". Kept previous selection.";
        } catch (error) { job.status = error.message; }
      }
      if (!signal.aborted) timer = setTimeout(tick, seconds * 1000);
    };
    timer = setTimeout(tick, seconds * 1000);
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    return receipt("Watching " + name + " every " + seconds + " seconds while visible. Graphics stay at their original time.");
  }

  async function draw(name, rows, options, signal, geometry = null) {
    const color = Cesium.Color.fromCssColorString(options.color ?? "#ffbc62");
    if (!color || !color.alpha) throw new Error("Use a visible CSS color.");
    const features = geometry?.features ?? rows.map((row) => ({
      type: "Feature", properties: { title: row.title },
      geometry: isPoint(row) ? { type: "Point", coordinates: [row.lon, row.lat] } : row.geometry,
    }));
    if (!features.length || features.some((f) => !f.geometry)) throw new Error("No drawable geometry was returned.");
    const source = options.buffer_km ? new Cesium.CustomDataSource() : await Cesium.GeoJsonDataSource.load({ type: "FeatureCollection", features }, {
      clampToGround: true, stroke: color, fill: color.withAlpha(0.22), markerColor: color,
      markerSize: Math.max(14, Math.min(64, Number(options.size) || 32)), strokeWidth: 3,
    });
    if (options.buffer_km) {
      const meters = options.buffer_km * 1000;
      for (const row of rows) source.entities.add({
        position: Cesium.Cartesian3.fromDegrees(row.lon, row.lat),
        ellipse: { semiMajorAxis: meters, semiMinorAxis: meters, material: color.withAlpha(0.22) },
      });
    }
    const entities = source.entities.values;
    if (!entities.length) throw new Error("No map entities were created.");
    for (const entity of entities) {
      if (entity.billboard) entity.billboard.disableDepthTestDistance = 50000;
      if (options.labels && entity.position) entity.label = { text: String(entity.properties?.title?.getValue() ?? name).slice(0, 80),
        font: "14px sans-serif", pixelOffset: new Cesium.Cartesian2(0, -44), showBackground: true,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND };
    }
    signal.throwIfAborted();
    source.name = "Assistant · " + name;
    await viewer.dataSources.add(source);
    const remove = () => viewer.dataSources.remove(source, true);
    if (signal.aborted || !viewer.dataSources.contains(source)) {
      remove();
      throw new Error("Drawing cancelled.");
    }
    viewer.scene.requestRender();
    return { remove, count: entities.length };
  }

  // Match the renderer’s own feature identity, never a callsign prefix. Reapply on every feed redraw.
  async function track(action, name, layer, key, title, signal) {
    const st = layers.state(layer);
    const opened = !st.selected;
    let changed = false;
    try {
      if (opened) layers.setLayer(layer, true);
      if (st.selected && !st.features && st.status === "loading") {
        await new Promise((resolve) => {
          const stop = layers.onChange(() => { if (!st.selected || st.features || st.status !== "loading") finish(); });
          const finish = () => { stop(); signal.removeEventListener("abort", finish); resolve(); };
          signal.addEventListener("abort", finish, { once: true });
        });
      }
      signal.throwIfAborted();
      const exact = (feature) => String(feature.properties[key.key] ?? "").toLowerCase() === key.value;
      const hits = (st.features ?? []).filter(exact);
      if (hits.length !== 1 || !["ok", "updating"].includes(st.status)) return fail("No unique current track for " + key.value + ".");
      if (action === "follow") {
        if (key.key === "NORAD ID") {
          if (!space.positionOf(hits[0])) return fail("The orbit is unavailable.");
          space.ride(hits[0]);
        } else {
          air.follow(layer, hits[0], "chase");
          if (air.following?.key?.toLowerCase() !== key.value) return fail("The aircraft track is unavailable.");
        }
      } else if (action === "isolate") {
        const previous = st.filter, spec = st.filterSpec;
        layers.setFilter(layer, exact);
        edits.push({ name, remove() {
          if (st.filter !== exact) return;
          if (opened) layers.setLayer(layer, false);
          else layers.setFilter(layer, previous, spec);
        } });
      } else {
        const previous = layers.spotlight;
        const count = layers.setSpotlight({ exact: key, layers: [layer], label: title });
        if (!count) return fail("The track has no visible icon. Choose icon style or clear other filters.");
        edits.push({ name, remove() {
          if (layers.spotlight?.exact !== key) return;
          if (!layers.setSpotlight(previous) && previous) layers.setSpotlight(null);
          if (opened) layers.setLayer(layer, false);
        } });
      }
      changed = true;
      const verb = { follow: "Following", highlight: "Highlighted", isolate: "Isolated" };
      return receipt(verb[action] + " " + title + " (" + key.key + " " + key.value + ") on " + layer + ".");
    } finally {
      if (!changed && opened && st.selected) layers.setLayer(layer, false);
    }
  }

  async function apply(action, name, group, options, signal) {
    const { layer, items } = group;
    const rows = options.index == null ? items : [items[options.index]];
    const first = rows[0];
    if (!first) return fail("That result index is unavailable.");
    if (rows.length > 100) return fail("Narrow the selection or choose an index before adding graphics to more than 100 results.");
    const label = name === layer ? layer : name + " (" + layer + ")";
    if (action === "buffer" && (!rows.every(isPoint) || !Number.isFinite(options.buffer_km) || options.buffer_km <= 0 || options.buffer_km > 2000)) {
      return fail("A distance buffer needs points and buffer_km between 0 and 2000.");
    }
    if (["follow", "contours", "fly"].includes(action) && rows.length !== 1) return fail("Choose one target with index or limit:1.");
    const age = group.stale ? " Cached data is stale." : "";
    if (action === "fly") {
      if (!isPoint(first)) return fail("Choose a point target.");
      const height = Math.min(2e7, Math.max(1000, Number(options.height) || 60000));
      earth.leaveStreetView?.();
      const done = await new Promise((resolve) => {
        const cancel = () => viewer.camera.cancelFlight();
        signal.addEventListener("abort", cancel, { once: true });
        const finish = (ok) => { signal.removeEventListener("abort", cancel); resolve(ok); };
        viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(first.lon, first.lat, height),
          duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1.3,
          complete: () => finish(true), cancel: () => finish(false) });
      });
      return done ? receipt("Flew to " + first.title + " at " + first.lat + ", " + first.lon + "." + age) : fail("Flight interrupted.");
    }
    if (action !== "follow" && edits.length >= 16) return fail("Clear or undo an overlay first. The limit is 16.");
    const key = identity(first);
    const moving = key && ["NORAD ID", "ICAO address"].includes(key.key);
    if (action === "follow" && !moving) return fail("Following needs a satellite or aircraft identifier.");
    if (moving && rows.length === 1 && (action === "follow" || action === "isolate"
        || (action === "highlight" && !options.color && !options.labels && !options.size))) {
      return track(action, name, layer, key, first.title, signal);
    }
    let geometry;
    if (action === "contours") {
      if (layer !== "earthquakes" || !first.observation_id) return fail("Choose a USGS event with an observation ID.");
      const data = await getJSON(api + "/observations/shake/" + encodeURIComponent(first.observation_id), { signal });
      geometry = data.geometry;
      if (!geometry?.features?.length) return fail(data.note || "No intensity contours available.");
    }
    const graphic = await draw(name, rows, options, signal, geometry);
    const st = layers.state(layer);
    const previous = st.filter, spec = st.filterSpec;
    // Isolate in this layer alone. The selected snapshot stays visible in our own data source.
    const hide = () => false;
    if ((action === "isolate" || (action === "mark" && options.scoped)) && st.selected) layers.setFilter(layer, hide);
    edits.push({ name, remove() {
      graphic.remove();
      if (st.filter === hide) layers.setFilter(layer, previous, spec);
    } });
    const verb = { mark: "Marked", highlight: "Highlighted", isolate: "Isolated", buffer: "Drew " + options.buffer_km + " km buffers around" };
    const detail = geometry ? "USGS shaking contours for " + first.observation_id
      : verb[action] + " " + (rows.length > 1 ? rows.length + " results in " + label + ", starting with " : "") + first.title + (first.magnitude != null ? " M" + first.magnitude : "");
    return receipt(detail + (geometry ? " (" + graphic.count + " map entities)" : "")
      + (rows.length < group.matched ? " (" + rows.length + " of " + group.matched + " matches)" : "") + "." + age);
  }

  async function run(input, signal) {
    signal.throwIfAborted();
    const { action = "query", combined, group, color, size, label, labels = label, height, index, interval, other, field, buffer_km, ...options } = input;
    const name = group ?? options.layer ?? focus;
    if (index != null && (!Number.isInteger(index) || index < 0)) return fail("Use a zero-based result index.");
    if (action === "plans") return { plans: plans.list() };
    if (action === "save") {
      plans.save(options.plan, name, groups);
      return receipt("Saved the query workflow “" + options.plan + "” in this browser.");
    }
    if (action === "forget") {
      plans.remove(options.plan);
      return receipt("Removed the saved workflow “" + options.plan + "”.");
    }
    if (action === "replay") {
      focus = await plans.replay(options.plan, groups, watches, MAX_GROUPS, query, signal);
      return run({ action: "query", group: focus }, signal);
    }
    if (action === "view") return view(options);
    if (action === "status") {
      const { layers: rows, counts } = await getJSON(api + "/status", { signal });
      return { counts, layers: rows.filter((r) => options.layer ? r.id === options.layer : ["stale", "error"].includes(r.state)).slice(0, 40) };
    }
    if (action === "list") return state();
    if (action === "clear") return clear();
    if (action === "undo") return undo();
    if (action === "catalog") {
      const term = String(options.search ?? "").toLowerCase();
      const matches = layers.catalog.filter((l) => [l.id, l.name, l.category].some((s) => s.toLowerCase().includes(term)));
      return { count: matches.length, layers: matches.slice(Number(options.offset) || 0, (Number(options.offset) || 0) + 40).map(describe) };
    }
    if (typeof name !== "string" || !name.trim() || name.length > 64) return fail("Choose a layer or a named group.");
    if (action === "stop") {
      if (!watches.has(name)) return fail("That group has no watch.");
      watches.get(name).controller.abort();
      watches.delete(name);
      return receipt("Stopped watching " + name + ".");
    }
    if (action === "compare") return compareSets(groupFor(name).items, groupFor(other).items, field);
    if (action === "watch") return watch(name, groupFor(name), interval);
    if (!["find", "query", "mark", "highlight", "isolate", "buffer", "fly", "follow", "contours"].includes(action)) return fail("Unknown data action " + action);
    let result;
    const saved = groups.get(name);
    // Models sometimes repeat a title from the last result as a place. Keep the original coordinates and ID.
    const sameTarget = saved && saved.layer === options.layer && saved?.items.length === 1 && ["fly", "follow", "contours"].includes(action)
      && (Object.keys(options).length === 1 || (options.near === saved.items[0].title && !options.filters));
    if (sameTarget) {
      result = saved;
    } else if (options.layer) {
      if (!groups.has(name) && groups.size >= MAX_GROUPS) return fail("Clear the workspace first. It holds 12 groups.");
      if (watches.has(name)) return fail("Stop watching that group before replacing it.");
      if (["find", "mark"].includes(action) && !options.sort && options.limit == null
          && (options.region || options.bbox || options.near || options.radius_km) && !combined && !color && !labels && !size && index == null) {
        options.map_selection = true;
      }
      result = await query(options, signal);
      signal.throwIfAborted();
      if (!result.items.length) return { ...result, ok: action === "query", receipt: true, note: "No matches in this snapshot" + (result.region ? " in " + result.region : "") + ". " + result.note };
      result.options = options;
    } else {
      if (Object.keys(options).length) return fail("Include a layer to change the query.");
      result = groupFor(name);
    }
    const scoped = options.near || options.radius_km || options.region || options.bbox || options.filters?.length || options.sort;
    const exact = action === "find" || (action === "mark" && scoped && !combined && !color && !labels && !size && index == null);
    let outcome;
    if (exact) {
      if (edits.length >= 16) return fail("Clear or undo an overlay first. The limit is 16.");
      const shown = showMatches(result);
      outcome = receipt(shown.note);
      edits.push({ name, remove: shown.close });
    } else if (action === "query") outcome = { ok: true };
    else outcome = await apply(action, name, result, { color, size, labels, height, index,
      buffer_km: action === "buffer" ? buffer_km : null, scoped }, signal);
    signal.throwIfAborted();
    if (outcome.ok) {
      groups.set(name, result);
      focus = name;
    }
    const { items, ...summary } = result;
    const preview = items.slice(0, 100);
    return { ...summary, group: name, preview_count: preview.length, items: preview.map(({ geometry, ...row }) => row), ...outcome };
  }

  function openSnapshot(snapshot) {
    const name = snapshot.layer;
    if (groups.has(name) || groups.size >= MAX_GROUPS || edits.length >= 16) throw new Error("Clear the workspace before opening this selection.");
    const shown = showMatches(snapshot);
    snapshot.options = { ...snapshot.options, layer: name, map_selection: true };
    groups.set(name, snapshot);
    focus = name;
    edits.push({ name, remove: shown.close });
  }

  // --- One list of changes, shared with the plan runner, so "undo" always means the latest one -------------
  // what: "results" | "graphic" | "follow" | "camera" | "layer". Camera moves in a row count as one.
  function journal(edit) {
    if (edit.what === "camera" && edits.at(-1)?.what === "camera") edit.remove = edits.pop().remove;
    edits.push(edit);
    if (edits.length > 40) edits.splice(edits.findIndex((old) => old.what === "camera" || old.what === "layer"), 1);
  }

  function undoLast() {
    // A change the person has since undone by hand says so, and the one before it is taken back instead.
    while (edits.length) {
      const edit = edits.pop();
      if (edit.remove() === false) continue;
      viewer.scene.requestRender();
      return edit.name;
    }
    return null;
  }

  // Forget the latest change of a kind without reversing it: "stop following" has already ended it.
  function forget(what) {
    const at = edits.findLastIndex((edit) => edit.what === what);
    if (at >= 0) edits.splice(at, 1);
  }

  // Remove everything drawn here. The camera and the layers switched on as asked stay as they are.
  function clearAll() {
    const mine = edits.filter((edit) => !["camera", "layer"].includes(edit.what));
    edits.length = 0;
    for (const edit of mine.reverse()) edit.remove({ still: true });
    clear();
    return mine.length;
  }

  return { run, state, clear, openSnapshot, draw, journal, undoLast, forget, clearAll };
}
