// What a connected MCP client can do on this map: the named actions, the results and drawings it makes, and the tools
// (map-tools.js) that use them. No model runs here and nothing reads a request: the app thinks, this carries out its
// calls. connect.js is the panel where the person allows it.

import { Cesium } from "./scene.js";
import { AIR_LAYERS } from "./air.js";
import { bestView, boundsOf, edgeOf, padded } from "./bounds.js";
import { getJSON, isShortPlusCode, resolvePlace } from "./net.js";
import { createPlacemarks, meansLastMark } from "./placemark.js";
import { flyWithOutline } from "./highlight.js";
import { framing } from "./sites.js";
import { t, tf } from "./i18n.js";
import { satellitePasses } from "./workflows.js";
import { createWorkspace } from "./workspace.js";
import { createGlobeResults } from "./globe-results.js";
import { createVisuals } from "./visuals.js";
import { createMapTools } from "./map-tools.js";
import { createOperator } from "./control-operator.js";
import { createDispatcher } from "./dispatch.js";

const RAD = Math.PI / 180;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SATELLITE_GROUPS = ["sat-stations", "sat-imaging", "sat-weather", "sat-gnss", "sat-telecom", "sat-starlink", "sat-active", "satellites"];

/** `onDrawing({ added, removed })` hears of every drawing, for the list in the panel. */
export function createMapControl(app, { api, say, onDrawing = () => {} }) {
  const { earth, layers, air, space, optics, timemachine, scenes, buildings, ui, nav, info, weather, traffic, results, select, highlights } = app;
  const workspace = createWorkspace(app, showMatches);
  const placemarks = createPlacemarks(earth, highlights);

  // --- Helpers the actions use -----------------------------------------------------------------
  // `hint` is the app's own idea of where the place is ({ lat, lon }); see resolvePlace.
  const hintOf = (lat, lon) => (lat != null && lon != null && Number.isFinite(Number(lat)) && Number.isFinite(Number(lon)) ? { lat: Number(lat), lon: Number(lon) } : null);
  const findPlace = (name, hint) => resolvePlace(api, name, hint ?? (isShortPlusCode(name) ? earth.center() : null));
  // "Hyderabad (City, PK)": the place found, with what it is and where, so the app and the person can see which
  // of several places with that name it went to.
  const placeWithWhere = (found) => {
    const where = String(found.subtitle ?? "").split("·").map((part) => part.trim())
      .filter((part) => part && !/wikidata|openstreetmap|nominatim|photon|population/i.test(part)).slice(0, 2).join(", ");
    return where ? `${found.name} (${where})` : found.name;
  };
  /** Marks a place and asks for its true shape, which lights up when it comes. Coordinates are only a spot. */
  function markPlace(place) {
    const entry = placemarks.mark(place);
    if (!entry || place.outline || place.kind === "coordinates") return { entry, asked: Promise.resolve(place.outline ?? null) };
    const query = new URLSearchParams({ kind: place.kind === "address" ? "building" : "place", lat: place.lat.toFixed(5), lon: place.lon.toFixed(5),
      name: String(place.name ?? "").slice(0, 100), what: String(place.kind ?? "").slice(0, 40) });
    const asked = getJSON(`${api}/outline?${query}`).then((found) => {
      if (!found?.geometry) return null;
      placemarks.outline(entry, found);
      return found;
    }).catch(() => null); // the pin and its ring stay
    return { entry, asked };
  }
  const lens = () => ({ fov: earth.viewer.camera.frustum.fovy, aspect: earth.viewer.canvas.clientWidth / Math.max(1, earth.viewer.canvas.clientHeight) });
  /** A place chosen in the search box: marked, and framed as large as it is. `flight` is the view for one without a shape. */
  function visitPlace(place, flight) {
    const { entry, asked } = markPlace(place);
    if (!entry) { earth.flyTo(flight); return; }
    void flyWithOutline(earth, asked, (outline) => (outline ? framing(outline.view, { ...lens(), least: 220 }) : flight), { still: () => placemarks.last() === entry });
  }
  // Flying to a place marks it too; "there" (or "it") is the place marked last.
  async function flyToPlace(name, view, hint) {
    const last = placemarks.last();
    const place = meansLastMark(name) && last ? last : await findPlace(name, hint);
    const { asked } = markPlace(place);
    // A name such as Texas is a whole state: with its border known in time, that is what is shown.
    const shape = !view && await Promise.race([asked, wait(800)]);
    const city = place.kind === "city" || place.kind === "country" || place.kind === "state";
    // A whole country or state is seen from high up, not from above the field at its middle.
    const range = place.kind === "address" ? 220 : view === "street" ? 700 : place.kind === "country" ? 2.6e6 : place.kind === "state" ? 8e5 : view === "overview" ? 6e5 : view === "city" && city ? 12000 : view === "city" ? 2500 : 6000;
    earth.flyTo({ ...(shape ? framing(shape.view, { ...lens(), least: 220 }) : { lon: place.lon, lat: place.lat, range, pitch: view === "overview" ? -70 : -35 }),
      duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1.15 });
    return place;
  }

  const kindOf = (st, feature) => (AIR_LAYERS.has(st.layer.id) ? "aircraft"
    : Number.isFinite(Number(feature.properties?.["Altitude (km)"])) ? "satellite" : "feature");
  const keyOf = (feature) => String(feature.properties["ICAO address"] ?? feature.properties.title ?? "");

  function search(query, filter = () => true) {
    const words = String(query).toLowerCase().split(/\s+/).filter((word) => word.length > 1);
    let best = null;
    for (const st of layers.active()) {
      if (!filter(st)) continue;
      for (const feature of st.features ?? []) {
        const title = String(feature.properties?.title ?? "").toLowerCase();
        if (!title) continue;
        const text = `${title} ${String(feature.properties?.subtitle ?? "").toLowerCase()} ${st.layer.name.toLowerCase()}`;
        const hits = words.filter((word) => text.includes(word)).length;
        if (!hits) continue;
        const score = hits * 10 + (title === String(query).toLowerCase() ? 50 : 0) + (title.startsWith(words[0] ?? "") ? 5 : 0);
        if (!best || score > best.score) best = { score, st, feature };
      }
    }
    return best && best.score >= Math.min(words.length, 2) * 10 ? best : null;
  }

  function open(found) {
    const { st, feature } = found;
    const kind = kindOf(st, feature);
    select({ kind, layer: st.layer, feature, key: keyOf(feature) });
    if (kind === "feature" && feature.geometry?.type === "Point") {
      const [lon, lat] = feature.geometry.coordinates;
      const camera = st.layer.category === "Cameras";
      earth.flyTo({ lon, lat, range: camera ? 450 : 4000, pitch: camera ? -22 : -40, duration: 2.5 });
    }
    return kind;
  }
  // --- Scoped searches ("wildfires in California", "flights from JFK to London") ----------------
  const regions = new Map();
  // A named region's outline. Checked against the app's hint (a region far from where the app
  // thinks the place is shares only its name); when the outline is wrong or missing, a box around the
  // resolved point stands in, sized for a landmark, a city or a wider area.
  async function regionOf(name, hint) {
    const key = name.trim().toLowerCase();
    if (!regions.has(key)) {
      regions.set(key, getJSON(`${api}/regions?q=${encodeURIComponent(name)}`).catch((error) => {
        throw new Error(error.status === 404 ? `I could not find a region called ${name}.` : error.message);
      }));
    }
    let region = null;
    try { region = await regions.get(key); } catch { regions.delete(key); }
    const near = hint && Number.isFinite(hint.lat) && Number.isFinite(hint.lon) ? hint : null;
    if (region && near) {
      const [w, s0, e, n] = region.bbox;
      const inside = near.lon >= w - 0.3 && near.lon <= e + 0.3 && near.lat >= s0 - 0.3 && near.lat <= n + 0.3;
      if (!inside) region = null;
    }
    if (region) return region;
    const place = await findPlace(name, near);
    const half = ["country"].includes(place.kind) ? 4 : ["state"].includes(place.kind) ? 2 : ["city", "town"].includes(place.kind) ? 0.25 : 0.08;
    const dLon = half / Math.max(0.2, Math.cos(place.lat * RAD));
    return { name: place.name, label: place.name, kind: place.kind ?? "place", geometry: null,
      bbox: [place.lon - dLon, place.lat - half, place.lon + dLon, place.lat + half] };
  }

  // Is the point inside the region? Bounding box first, then the outline (outer rings minus holes).
  function insideRing(ring, x, y) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function regionTest(region) {
    const [w, s, e, n] = region.bbox;
    const polygons = !region.geometry ? null : region.geometry.type === "Polygon" ? [region.geometry.coordinates] : region.geometry.coordinates;
    return (x, y) => {
      if (y < s || y > n || (w <= e ? x < w || x > e : x < w && x > e)) return false;
      return !polygons || polygons.some((rings) => insideRing(rings[0], x, y) && !rings.slice(1).some((hole) => insideRing(hole, x, y)));
    };
  }

  // One representative point per feature: the point itself, or the middle of a shape's extent.
  function pointOf(feature) {
    const g = feature.geometry;
    if (!g) return null;
    if (g.type === "Point") return g.coordinates;
    let w = 180, s = 90, e = -180, n = -90;
    const walk = (c) => { if (typeof c[0] === "number") { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); } else c.forEach(walk); };
    walk(g.coordinates);
    return w <= e ? [(w + e) / 2, (s + n) / 2] : null;
  }
  function extentOf(feature) {
    const g = feature.geometry;
    if (!g || g.type === "Point") return null;
    let w = 180, s = 90, e = -180, n = -90;
    const walk = (c) => { if (typeof c[0] === "number") { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); } else c.forEach(walk); };
    walk(g.coordinates);
    return [w, s, e, n];
  }

  // The number that ranks a layer's features (biggest first) and the short facts shown in each row.
  const RANK = ["Magnitude", "Incident acreage", "Fire radiative power (MW)", "Acres", "Severity", "Population", "Wave height (m)", "Wind speed (kt)", "AQI", "PM2.5 (µg/m³)"];
  const SHORT = {
    "Magnitude": (v) => `M ${v}`,
    "Incident acreage": (v) => `${Math.round(v).toLocaleString()} acres`,
    "Fire radiative power (MW)": (v) => `${Math.round(v).toLocaleString()} MW fire`,
    "Acres": (v) => `${Math.round(v).toLocaleString()} acres`,
  };
  const rankOf = (feature) => { for (const key of RANK) { const v = Number(feature.properties?.[key]); if (Number.isFinite(v)) return v; } return null; };
  function factsOf(feature) {
    const p = feature.properties ?? {};
    const picked = RANK.filter((key) => p[key] != null && p[key] !== "").map((key) => (SHORT[key] ?? ((v) => `${key.replace(/ \(.*\)$/, "")} ${v}`))(p[key]));
    for (const [key, value] of Object.entries(p)) {
      if (picked.length >= 2) break;
      if (key.startsWith("_") || ["title", "subtitle", "url", "photo", "video", "image", "stream"].includes(key) || RANK.includes(key)) continue;
      const text = String(value ?? "");
      if (text && text.length < 36 && !/^https?:/.test(text)) picked.push(`${key} ${text}`);
    }
    return picked.slice(0, 2).join(" · ");
  }
  const textOf = (feature) => Object.entries(feature.properties ?? {}).filter(([key]) => !key.startsWith("_")).map(([, value]) => String(value ?? "")).join(" ").toLowerCase();

  // What covers the globe now: the sidebar, the connect panel, the cards on the right and the bars. A box that covers
  // most of the screen is left out, because nothing fits beside it.
  function covered() {
    const { left, top, width, height } = earth.scene.canvas.getBoundingClientRect();
    return [...document.querySelectorAll(".topbar, .statusbar, .connect-more, .ask, .side-a, .drawer, .panels > *")].map((node) => node.getBoundingClientRect())
      .filter((box) => box.width && box.height && (box.width < width * 0.6 || box.height < height * 0.15))
      .map((box) => ({ left: box.left - left, top: box.top - top, right: box.right - left, bottom: box.bottom - top }));
  }
  /** Show these points between the panels. Resolves when the camera gets there, or when something else takes it over. */
  function flyToPoints(points) {
    const { clientWidth: width, clientHeight: height } = earth.scene.canvas;
    const view = bestView(points, { width, height, focal: Math.max(width, height) / 2 / Math.tan((earth.viewer.camera.frustum.fov || 1) / 2), panels: covered() });
    return new Promise((resolve) => {
      earth.viewer.camera.flyTo({ destination: view ? Cesium.Cartesian3.fromDegrees(view.lon, view.lat, view.height) : Cesium.Rectangle.fromDegrees(...padded(boundsOf(points), 0.1)),
        complete: resolve, cancel: resolve, duration: document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 2.5 }); // a hidden tab draws no frames to fly in
    });
  }
  const flyToBox = (box, pad = 0.15) => flyToPoints(edgeOf(padded(box, pad)));

  async function searchSnapshot(st, region) {
    if (!region && st.features && !st.filter && !results.current?.pins?.[st.layer.id]) {
      return { features: st.features, fetched_at: st.fetchedAt, stale: st.status === "stale", note: st.note };
    }
    const [west, south, east, north] = region?.bbox ?? [];
    const place = region ? { lat: (north + south) / 2, lon: (west + east) / 2 } : earth.center();
    const params = new URLSearchParams();
    if (st.layer.local) { params.set("lat", place.lat); params.set("lon", place.lon); }
    if (st.layer.id === "meteor-archive" && layers.archiveDay) params.set("day", layers.archiveDay);
    return getJSON(api + "/layers/" + st.layer.id + "/features?" + params, { signal: AbortSignal.timeout(15000) });
  }

  async function findFeatures({ layer: id, region: regionName, match, minimum, region_lat, region_lon }) {
    const st = layers.state(id);
    if (!st || st.layer.mode === "reference") throw new Error(`There is no layer called ${id}.`);
    if (st.layer.mode !== "data") throw new Error(`${st.layer.name} is an image layer, so it cannot be searched or listed. It is on now.`);
    const region = regionName ? await regionOf(regionName, hintOf(region_lat, region_lon)) : null;
    const snapshot = await searchSnapshot(st, region);
    const inside = region ? regionTest(region) : null;
    const words = String(match ?? "").toLowerCase().split(/\s+/).filter((word) => word.length > 1);
    const floor = Number.isFinite(Number(minimum)) ? Number(minimum) : null;
    const keep = (feature) => {
      if (inside) { const p = pointOf(feature); if (!p || !inside(p[0], p[1])) return false; }
      if (words.length) { const text = textOf(feature); if (!words.every((word) => text.includes(word))) return false; }
      if (floor != null) { const v = rankOf(feature); if (v == null || v < floor) return false; }
      return true;
    };
    const found = snapshot.features.filter(keep);
    found.sort((a, b) => (rankOf(b) ?? -Infinity) - (rankOf(a) ?? -Infinity));
    const kind = (feature) => kindOf(st, feature);
    const items = found.map((feature) => ({
      feature, layer: st.layer, kind: kind(feature), key: keyOf(feature), bbox: extentOf(feature),
      title: String(feature.properties?.title ?? st.layer.name), subtitle: feature.properties?.subtitle ? String(feature.properties.subtitle) : "", detail: factsOf(feature),
    }));
    // Many features with one generic name ("Satellite fire detection"): lead each row with its key fact.
    const counts = new Map();
    for (const item of items) counts.set(item.title, (counts.get(item.title) ?? 0) + 1);
    for (const item of items) {
      if (items.length > 3 && counts.get(item.title) / items.length > 0.6 && item.detail) {
        const [first, ...rest] = item.detail.split(" · ");
        item.subtitle = [item.title, item.subtitle].filter(Boolean).join(" · ");
        item.title = first;
        item.detail = rest.join(" · ");
      }
    }
    const scope = [match && `matching “${match}”`, floor != null && `${RANK.find((key) => found[0]?.properties?.[key] != null)?.replace(/ \(.*\)$/, "").toLowerCase() ?? "value"} ${floor}+`, region && `in ${region.name}`].filter(Boolean).join(" ");
    const title = `${st.layer.name}${scope ? ` ${scope}` : ""}`;
    results.show({
      kicker: "Search results", title, region, items,
      summary: found.length ? `${found.length.toLocaleString()} found. Only these are shown on the globe; × clears the search.` : null,
      empty: `No ${st.layer.name.toLowerCase()} ${scope} right now.`,
      pins: found.length ? { [id]: [found, { keep, fetchedAt: snapshot.fetched_at, stale: snapshot.stale,
        spec: { match: match ?? null, minimum: floor, region: regionName ?? null, region_lat, region_lon } }] } : null,
    });
    if (region) flyToBox(region.bbox);
    else if (found.length) { const box = boundsOf(found.map(pointOf).filter(Boolean)); if (box) flyToBox(box, 0.25); }
    const noun = st.layer.name.toLowerCase();
    return found.length ? `Found ${found.length.toLocaleString()} ${noun} ${scope}.`.replace(/\s+\./, ".") : `There are no ${noun} ${scope} right now.`.replace(/\s+\./, ".");
  }

  // --- Exact requests ("flights from the USA to India", "earthquakes in Chile") ---
  // The server looks through its own data (services/finder.py) and answers only the matches. They are the only
  // data on the globe until the results close, and the camera always goes there.
  let lastFound = null; // the server's scratchpad entry, so "only the Air India ones" narrows the same list
  const filled = (value) => { const trimmed = String(value ?? "").trim(); return trimmed || undefined; };

  function rowOf(st, feature) {
    const p = feature.properties ?? {};
    const row = { feature, layer: st.layer, kind: kindOf(st, feature), key: keyOf(feature), bbox: extentOf(feature), title: String(p.title ?? st.layer.name).trim(),
      subtitle: p.subtitle ? String(p.subtitle) : "", detail: factsOf(feature) };
    if (row.kind === "aircraft") {
      const feet = Number(p["Barometric altitude (ft)"]), knots = Number(p["Ground speed (kt)"]);
      const city = (label) => String(label).split(" · ")[1] ?? label;
      row.title ||= row.key;
      row.detail = p._from_code && p._to_code ? `${p._from_code} → ${p._to_code}` : "route unknown";
      row.subtitle = [p.From && p.To ? `${city(p.From)} → ${city(p.To)}` : p.subtitle,
        p["Barometric altitude (ft)"] === "ground" ? "on the ground" : Number.isFinite(feet) ? `${Math.round(feet).toLocaleString()} ft` : "",
        Number.isFinite(knots) ? `${Math.round(knots)} kt` : ""].filter(Boolean).join(" · ");
    } else if (p["Live HLS"]) {
      row.detail = "Live";
      row.subtitle = [p.Country, p.Categories, p.Languages].filter(Boolean).join(" · ");
    }
    return row;
  }

  // Exact results are pinned snapshots. Nothing is activated until the query has succeeded.
  function showMatches(group) {
    const { layer, items, fields, ranked_by: rank, options, stale, fetched_at } = group;
    const st = layers.state(layer);
    const rows = items.map((item) => {
      const properties = Object.fromEntries(Object.entries(fields).filter(([key]) =>
        !["lat", "lon"].includes(key) && Object.hasOwn(item, key)).map(([key, original]) => [original, item[key]]));
      if (layer === "earthquakes" && item.observation_id) properties._observation = "shake";
      const geometry = item.geometry ?? (Number.isFinite(item.lon) && Number.isFinite(item.lat)
        ? { type: "Point", coordinates: [item.lon, item.lat] } : null);
      if (!geometry) throw new Error("No geometry available to mark these results.");
      const row = rowOf(st, { type: "Feature", properties, geometry });
      const metric = rank === "ground_speed_kt" ? item[rank] + " kt"
        : rank && rank !== "distance_km" && item[rank] != null ? fields[rank] + " " + item[rank] : null;
      const distance = item.distance_km == null ? null : item.distance_km.toFixed(1) + " km";
      row.detail = [metric, distance].filter(Boolean).join(" · ") || row.detail;
      return row;
    });
    const scope = group.areas?.length ? " in " + group.areas.map((area) => area.name.split(",")[0] + (area.error ? " (not searched)" : "")).join(" and ") : group.region ? " in " + group.region : options.near ? " within " + (options.radius_km ?? 50) + " km of " + options.near
      : options.radius_km && options.lat != null ? " within " + options.radius_km + " km of " + options.lat.toFixed(3) + ", " + options.lon.toFixed(3) : "";
    const title = st.layer.name + scope;
    const timestamp = fetched_at ? new Date(fetched_at).toUTCString() : "";
    const ranking = rank === "distance_km" ? "Distance" : fields[rank];
    const count = rows.length < group.matched && !rank ? rows.length + " of " + group.matched : rows.length;
    const note = "Showing " + count + " " + st.layer.name.toLowerCase() + scope
      + (group.partial_coverage ? ". Local coverage may be partial" : "")
      + (stale ? " (cached, stale)" : "") + ". " + rows.slice(0, 5).map((r) => r.title + (r.detail ? " · " + r.detail : "")).join(", ");
    lastFound = null;
    info.close();
    results.show({ title, items: rows, summary: [count + " shown", ranking, stale ? "Stale snapshot" : "", timestamp].filter(Boolean).join(" · "),
      pins: { [layer]: [rows.map((r) => r.feature), { fetchedAt: fetched_at, stale, note: group.note }] } });
    const pinned = results.current.pins;
    const box = boundsOf(rows.map((r) => pointOf(r.feature)));
    if (box) flyToBox(box, 0.25);
    return { note, close: () => { if (results.current?.pins === pinned) results.close(); } };
  }

  // The plan runner's result sets: these rows are the only data on the globe until the results close. The newest
  // set is listed first, so "the second one" is the second row on screen.
  function showSets(sets, { move = true, reload = () => null } = {}) {
    const rows = [], pins = {};
    const frame = [];
    for (const set of [...sets].reverse()) {
      const { result } = set, rank = result.ranked_by;
      // An area is framed as it was asked about, also when nothing was found there. One that spans much of the globe
      // (a country with islands in three oceans) is framed by what it holds.
      for (const group of set.groups ?? []) {
        for (const [w, s, e, n] of group.frame ?? []) if (!group.keys.size || (e - w + (w > e ? 360 : 0)) < 75) frame.push(...edgeOf([w, s, e, n]));
      }
      for (const item of set.items) {
        const st = layers.state(item.layer);
        const row = rowOf(st, item.feature);
        const metric = rank && rank !== "distance_km" && item[rank] != null ? `${result.fields[rank]} ${item[rank].toLocaleString()}` : null;
        row.detail = [metric, item.distance_km == null ? null : `${item.distance_km.toFixed(1)} km`].filter(Boolean).join(" · ") || row.detail;
        rows.push(row);
        const pinned = pins[item.layer] ??= [[], { fetchedAt: result.fetched_at, stale: result.stale, note: result.note ?? "" }];
        if (!pinned[0].includes(item.feature)) pinned[0].push(item.feature);
      }
    }
    for (const [id, [features, options]] of Object.entries(pins)) options.reload = reload(id, features);
    const [set] = sets.slice(-1);
    const stamp = set.result.fetched_at ? new Date(set.result.fetched_at).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "";
    const part = set.result.matched > set.items.length ? `${set.items.length.toLocaleString()} of ${set.result.matched.toLocaleString()}` : set.items.length.toLocaleString();
    lastFound = null;
    info.close();
    const areas = (set.groups ?? []).length > 1 ? set.groups.map((group) => `${group.name.split(",")[0]} ${group.error ? "not searched" : group.keys.size.toLocaleString()}`).join(" · ") : set.result.region;
    results.show({ title: sets.map((one) => one.name).reverse().join(" + "), items: rows, pins,
      summary: [`${part} shown`, areas, set.result.coverage?.complete === false ? "Partial coverage" : "", stamp].filter(Boolean).join(" · ") });
    const mine = results.current.pins;
    const points = move ? [...frame, ...rows.map((row) => pointOf(row.feature))].filter(Boolean) : [];
    // One thing alone still gets some room around it.
    const tight = points.length && boundsOf(points, 0.4);
    const arrived = points.length ? (tight[3] - tight[1] <= 0.41 ? flyToBox(tight, 0.25) : flyToPoints(points)) : null;
    return { pins: mine, arrived, close: () => { if (results.current?.pins === mine) results.close(); } };
  }

  async function showOnMap(args = {}) {
    const { what, name, match, region, near, from, to, airline, refine, view } = args;
    const number = (value) => (value != null && value !== "" && Number.isFinite(Number(value)) ? Number(value) : undefined);
    const centre = earth.center();
    const plan = { what: filled(what), name: filled(name), match: filled(match), region: filled(region), near: filled(near), from: filled(from), to: filled(to),
      airline: filled(airline), minimum: number(args.minimum), radius_km: number(args.radius_km), lat: centre?.lat, lon: centre?.lon };
    if (refine) {
      if (!lastFound) throw new Error("There are no results to narrow down. Ask for what you want to see first.");
      plan.within = lastFound;
    }
    const hint = hintOf(args.lat, args.lon);
    if (plan.near) {
      const place = /^(here|me|this area|the view|view|my view)$/i.test(plan.near) ? { ...centre, name: "the map center" } : await findPlace(plan.near, hint);
      Object.assign(plan, { near: place.name, near_lat: place.lat, near_lon: place.lon });
    }
    const look = (body) => getJSON(`${api}/live/find`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
    let found = await look(plan);
    if (found.status === "unknown_region") {
      // No outline by that name: a box around the place the map's own search finds stands in.
      try { found = await look({ ...plan, region_box: (await regionOf(plan.region, hint)).bbox }); } catch { /* keep the first answer */ }
    }
    if (found.status !== "ok") {
      if (found.status === "expired") lastFound = null;
      if (found.status === "none" && !refine && results.current?.pins) results.close();
      return { ok: false, status: found.status, count: 0, note: found.note };
    }
    lastFound = found.result_id;
    info.close();
    const items = [], pins = {};
    const spec = { match: found.count === 1 ? found.layers[0].features[0].properties.title : plan.match ?? plan.name ?? null, minimum: plan.minimum ?? null,
      region: plan.region ?? null, region_lat: null, region_lon: null };
    for (const group of found.layers) {
      const st = layers.state(group.id);
      if (!st) continue;
      const moving = AIR_LAYERS.has(group.id) && new Set(group.features.map(keyOf));
      pins[group.id] = [group.features, { spec, note: group.note ?? "", fetchedAt: group.fetched_at ?? null, stale: group.stale ?? false,
        keep: moving ? (feature) => moving.has(keyOf(feature)) : null }];
      for (const feature of group.features) items.push({ st, feature, row: rowOf(st, feature) });
    }
    if (!items.length) throw new Error("The layer for those results is not available.");
    results.show({
      kicker: found.kind === "aircraft" ? "Flights" : "Search results",
      title: found.title, region: found.region?.geometry ? found.region : null, items: items.map(({ row }) => row), pins,
      summary: `${found.note} Only ${found.count === 1 ? "this is" : "these are"} on the globe; × brings your layers back.`,
    });
    const sources = [...new Map(found.layers.flatMap((group) => layers.state(group.id)?.layer.sources?.slice(0, 2) ?? []).map((source) => [source.name ?? source, source])).values()].slice(0, 4);
    const receipt = { status: "ok", count: found.count, titles: items.slice(0, 8).map(({ row }) => [row.title, row.detail].filter(Boolean).join(" · ")),
      fetched_at: found.layers[0].fetched_at, sources };
    if (found.count === 1) {
      const [{ st, feature, row }] = items;
      if (row.kind === "aircraft") {
        air.follow(st.layer.id, feature, view === "cockpit" ? "cockpit" : "chase");
        return { ...receipt, note: `Following ${row.title}${row.detail === "route unknown" ? "" : `, ${row.detail}`}.` };
      }
      open({ st, feature });
      if (!feature.geometry || feature.geometry.type !== "Point") { if (row.bbox) flyToBox(row.bbox, 0.4); }
      return { ...receipt, note: feature.properties["Live HLS"] ? [`Opening ${row.title}, live from ${feature.properties.Country}.`, found.caveat].filter(Boolean).join(" ") : found.note };
    }
    const points = items.flatMap(({ feature }) => {
      const p = feature.properties;
      const ends = Number.isFinite(p._from_lon) && (from || to) ? [[p._from_lon, p._from_lat], [p._to_lon, p._to_lat]] : [];
      return [pointOf(feature), ...ends];
    });
    const box = boundsOf(points);
    if (box) flyToBox(box);
    if (from || to) air.showRoutes(items.map(({ feature }) => feature));
    return { ...receipt, note: found.note };
  }
  // Recent satellite imagery of a place (or the view): search, drape the best pick, list the rest.
  async function recentImagery({ place, max_cloud, detail, lat, lon }) {
    let box = null;
    if (place) {
      const region = await regionOf(place, hintOf(lat, lon));
      let [w, s0, e, n] = region.bbox;
      // A whole country is too big for 10 m scenes: search a 200 km square at its centre.
      if (e - w > 3.5 || n - s0 > 3.5) {
        const lon = (w + e) / 2, lat = (s0 + n) / 2, dLat = 0.9, dLon = 0.9 / Math.max(0.2, Math.cos(lat * RAD));
        [w, s0, e, n] = [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
      }
      box = [w, s0, e, n];
      flyToBox(box, 0.05);
    }
    ui.show("imagery");
    const recent = timemachine.recent;
    if (Number.isFinite(Number(max_cloud))) recent.cloud = [10, 20, 50].find((v) => v >= Number(max_cloud)) ?? 100;
    if (["10", "30", "250"].includes(String(detail))) recent.detail = String(detail);
    const data = await timemachine.searchRecent(box ?? timemachine.viewBox());
    // Honour the filters for the pick too.
    const fits = (item) => (recent.detail === "all" || String(item.resolution_m) === recent.detail) && (recent.cloud >= 100 || (item.cloud != null && item.cloud <= recent.cloud));
    const pick = fits(data.pick ?? {}) ? data.pick : data.results.find(fits);
    if (pick && pick !== data.pick) timemachine.showRecent(pick.id);
    if (!pick) return `No recent image of ${place ?? "this view"} matches that.`;
    const when = new Date(`${pick.day}T12:00:00Z`).toLocaleDateString(undefined, { month: "long", day: "numeric" });
    const count = data.results.filter((item) => item.product !== "viirs").length;
    return `Showing ${pick.sensor} from ${when}${pick.cloud != null ? ` with ${pick.cloud}% cloud` : ""}, at ${pick.resolution_m} m. ${count} sharper passes in the last 30 days are listed in the Imagery panel.`;
  }

  // Keep observations separate from map actions. Only request the feed the user asked for.
  let lastPlace = null;
  async function weatherHere({ place, lat, lon, show = true }) {
    const hint = hintOf(lat, lon);
    const view = { ...earth.center(), name: "the map center" };
    let found = hint ? { ...hint, name: "this location" } : view;
    if (place && !meansLastMark(place) && !/^here$/i.test(place)) found = await findPlace(place, hint);
    else if (!hint && !/^here$/i.test(place ?? "")) found = lastPlace ?? placemarks.last() ?? view;
    if (Math.abs(found.lat) > 85) throw new Error("The weather layer only covers locations between 85°S and 85°N.");
    lastPlace = found;
    const layer = layers.state("weather").layer;
    const query = new URLSearchParams({ lat: found.lat, lon: found.lon });
    const snapshot = await getJSON(`${api}/layers/weather/features?${query}`);
    const sample = snapshot.features?.[0];
    if (!sample || !Object.entries(sample.properties).some(([key, value]) => /temperature|wind speed|precipitation|cloud cover/i.test(key) && value != null)) {
      throw new Error(`Weather for ${found.name} is unavailable right now.`);
    }
    const samplePoint = pointOf(sample);
    const data = featureFacts(sample, layer, snapshot.fetched_at, snapshot.stale);
    const values = Object.entries(data.fields).filter(([key, value]) => value != null && /temperature|wind speed|precipitation|cloud cover/i.test(key))
      .map(([key, value]) => `${value} ${/temperature/i.test(key) ? "°C" : /wind/i.test(key) ? "km/h wind" : /precipitation/i.test(key) ? "mm precipitation" : "% cloud cover"}`);
    const note = `${snapshot.stale ? "Last available" : "Current"} modeled weather ${found.approximate ? "near the approximate location of" : "for"} ${found.name}: ${values.join(", ")}. ${sample.properties.subtitle ?? ""} · Open-Meteo`;
    if (show) {
      const feature = { ...sample, properties: { ...sample.properties, title: `Weather for ${found.name}` } };
      placemarks.mark({ ...found, name: `Weather for ${found.name}` });
      select({ kind: "feature", layer, feature, key: keyOf(feature) });
      void earth.flyTo({ lon: samplePoint?.[0] ?? found.lon, lat: samplePoint?.[1] ?? found.lat, range: 28000, pitch: -65, duration: 1.15 });
    }
    return { note, place: found, ...data, observation_at: sample.properties.subtitle?.replace(" UTC", "Z") };
  }

  function featureFacts(feature, layer, fetchedAt, stale) {
    const properties = feature?.properties ?? {};
    return {
      title: String(properties.title ?? "").slice(0, 160),
      layer: layer?.id,
      fields: Object.fromEntries(Object.entries(properties).filter(([key]) => !key.startsWith("_") && !["title", "url"].includes(key))
        .slice(0, 22).map(([key, value]) => [key.slice(0, 100), typeof value === "string" ? value.slice(0, 160) : value])),
      point: feature?.geometry ? pointOf(feature) : null,
      fetched_at: fetchedAt ?? null,
      stale: Boolean(stale),
      sources: layer?.sources?.slice(0, 3) ?? [],
    };
  }
  const ACTIONS = {
    weather_here: weatherHere,
    satellite_pass: async ({ satellite, norad, place, lat, lon, visible = false, show = true }) => {
      const name = String(satellite ?? "").trim();
      const aliases = { iss: 25544, "international space station": 25544, hubble: 20580, tiangong: 48274 };
      const match = name && search(name, (st) => st.layer.id === "iss" || st.layer.id.startsWith("sat-") || st.layer.id === "satellites");
      const id = Number(norad ?? (name ? aliases[name.toLowerCase()] ?? match?.feature.properties["NORAD ID"] : 25544));
      if (!Number.isInteger(id) || id < 1 || id > 999999) throw new Error("Choose a satellite by NORAD ID or turn on its layer so I can find it by name.");
      const observer = place ? await findPlace(place, hintOf(lat, lon)) : { ...(hintOf(lat, lon) ?? earth.center()), name: "the map center" };
      if (Math.abs(observer.lat) > 85) throw new Error("This pass service covers locations between 85°S and 85°N.");
      const data = await satellitePasses(api, observer, id);
      const pass = data.passes.find((entry) => !visible || entry.visible);
      if (show) {
        placemarks.mark(observer);
        void earth.flyTo({ lon: observer.lon, lat: observer.lat, range: 45000, pitch: -65, duration: 1.15 });
      }
      const at = pass ? new Date(pass.peak).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "";
      const note = pass
        ? `The next ${visible ? "potentially visible " : ""}${data.name} pass over ${observer.name} peaks at ${at}, ${pass.peak_elevation}° above the horizon toward ${pass.peak_direction}. ${pass.visible ? "It can be seen with the naked eye if the sky is clear." : "It cannot be seen with the naked eye: the sky is too bright or the satellite is in shadow."}`
        : `No ${visible ? "potentially visible " : ""}${data.name} passes over ${observer.name} in the next 48 hours.`;
      return { note, pass: pass ?? null, satellite: data.name, norad: id, observer, criteria: data.note,
        sources: [{ name: "CelesTrak orbital elements", url: "https://celestrak.org/NORAD/elements/" }] };
    },
    fly_to_place: async ({ place, view, lat, lon }) => {
      lastPlace = await flyToPlace(place, view, hintOf(lat, lon));
      return { note: tf("Flying to {place}.", { place: placeWithWhere(lastPlace) }), place: lastPlace };
    },
    clear_marks: () => { placemarks.clear(); return t("Marks cleared."); },
    population_near: async ({ place, lat, lon, radius_km }) => {
      const found = place ? await findPlace(place, hintOf(lat, lon)) : { ...earth.center(), name: "the map center" };
      const radius = Math.max(0.1, Math.min(100, Number(radius_km) || 5));
      const radii = [...new Set([1, radius].filter((r) => r <= radius))];
      const data = await getJSON(`${api}/population?lat=${found.lat}&lon=${found.lon}${radii.map((r) => `&radius_km=${r}`).join("")}`);
      const rings = data.rings.map((ring) => `${Math.round(ring.people).toLocaleString()} within ${ring.radius_km} km`).join(", ");
      const cover = data.land_cover ? ` The ground there is ${data.land_cover.name.toLowerCase()} (ESA WorldCover).` : "";
      return `About ${rings} of ${found.name} (WorldPop ${data.year}).${cover}`;
    },
    camera: ({ action }) => {
      const { lon, lat } = earth.center();
      const height = earth.cameraHeight();
      if (action === "zoom_in") nav.zoomIn();
      else if (action === "zoom_out") nav.zoomOut();
      else if (action === "whole_earth") nav.wholeEarth();
      else if (action === "all_satellites") {
        if (!layers.active().some((st) => st.layer.id === "satellites" || st.layer.id.startsWith("sat-"))) {
          for (const id of SATELLITE_GROUPS) layers.setLayer(id, true);
        }
        nav.wholeSky();
      } else if (action === "north_up") nav.northUp();
      else if (action === "top_down") earth.viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(lon, lat, Math.max(800, height)), duration: 1.5 });
      else if (action === "tilt_3d") earth.flyTo({ lon, lat, range: Math.max(1500, Math.min(height * 1.6, 4e6)), pitch: -32, heading: earth.viewer.camera.heading / RAD, duration: 1.8 });
      else if (action === "orbit") scenes.orbit();
      else if (action === "stop") { scenes.stop(); nav.stopDrive(); }
    },
    navigate: async ({ from, to, mode = "car", drive, from_lat, from_lon, to_lat, to_lon }) => {
      ui.show("navigate");
      nav.setRoute(from, to);
      const result = await nav.navigate(from ?? "", to, mode, { from: hintOf(from_lat, from_lon), to: hintOf(to_lat, to_lon) });
      if (result && drive) setTimeout(() => nav.startDrive(), 2600);
      if (!result) throw new Error("The requested route could not be calculated.");
      lastPlace = result.to;
      const minutes = Math.round(result.duration_min);
      const time = minutes < 90 ? `${minutes} minutes` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
      return { ...result, note: `${result.mode === "flight" ? "Flight" : "Route"} ${Math.round(result.distance_km).toLocaleString()} km, about ${time}.` };
    },
    show_on_map: (args) => showOnMap(args),
    flight_view: ({ mode }) => {
      if (!air.following) throw new Error("No flight is being followed.");
      if (mode === "leave") air.stop(); else air.setMode(mode);
    },
    show_nearest_camera: async ({ place, lat: hintLat, lon: hintLon }) => {
      const hint = hintOf(hintLat, hintLon);
      if (place || hint) { await flyToPlace(place ?? "", "city", hint); await wait(3400); }
      const cameraLayers = layers.active().filter((st) => st.layer.category === "Cameras" && st.features?.length);
      if (!cameraLayers.length) throw new Error("Turn on a camera layer for this area first.");
      const { lon, lat } = earth.center();
      let best = null;
      for (const st of cameraLayers) {
        for (const feature of st.features) {
          if (feature.geometry?.type !== "Point") continue;
          const [x, y] = feature.geometry.coordinates;
          const d = (x - lon) ** 2 * Math.cos(lat * RAD) ** 2 + (y - lat) ** 2;
          if (!best || d < best.d) best = { d, st, feature };
        }
      }
      if (!best) throw new Error("No camera is loaded near here.");
      open(best);
      return String(best.feature.properties.title);
    },
    set_basemap: ({ id }) => { earth.setBasemap(id); ui.paint(); },
    set_optics: ({ mode }) => { optics.set(mode); ui.paint(); },
    set_lighting: async ({ sunlight, night_close, hour_offset }) => {
      if (typeof night_close === "boolean") earth.setNightClose(night_close);
      // Moving the sun shows only with the shading on, which is off by default.
      if (typeof sunlight === "boolean") earth.setLighting(sunlight);
      else if (typeof hour_offset === "number") earth.setLighting(true);
      if (typeof hour_offset === "number") await ui.restore({ sunOffset: Math.max(-12, Math.min(12, hour_offset)) });
      ui.paint();
    },
    weather_motion: ({ wind, loop }) => {
      if (typeof wind === "boolean") weather.setWind(wind);
      if (loop === "play") weather.play();
      else if (loop === "pause") weather.pause();
      else if (loop === "live") { weather.pause(); weather.setOffset(0); }
      ui.paint();
    },
    traffic_simulation: ({ on, speed }) => {
      if (speed) traffic.setSpeed(speed);
      traffic.set(on);
      if (on && earth.cameraHeight() > 30000) say("Traffic starts when you zoom in to a city.");
      ui.paint();
    },
    set_buildings: ({ on }) => { buildings.setEnabled(on); ui.paint(); },
    toggle_photoreal: async ({ on }) => {
      const ok = await earth.setPhotoreal(on);
      buildings.sync();
      // No key for photoreal tiles: the keyless OpenStreetMap buildings stand in rather than failing.
      if (on && !ok && earth.photorealSource) return "Photoreal 3D is not answering right now. Showing OpenStreetMap 3D buildings instead.";
      if (on && !ok) {
        buildings.setEnabled(true);
        ui.paint();
        return "Showing OpenStreetMap 3D buildings. Photoreal 3D (the full textured city) needs GOOGLE_MAPS_API_KEY or CESIUM_ION_TOKEN in .env.";
      }
    },
    compare_imagery: async ({ before_year, after_year }) => { await timemachine.compareYears(before_year, after_year); ui.show("imagery"); },
    newest_imagery: () => recentImagery({}),
    recent_imagery: (args) => recentImagery(args),
    open_panel: ({ panel }) => {
      if (panel === "none") ui.close();
      else if (ui.panels.includes(panel)) ui.show(panel);
      else if (!ui.sidebar?.openCategory(panel)) throw new Error(`There is no panel called “${panel}”.`);
    },
  };

  // Where the user is pointing, for "what's this?" and "fly there": the ground under the mouse and the
  // feature there, kept from the last time the pointer rested on the globe.
  let pointer = null;
  let pointerTimer = 0;
  earth.scene.canvas.addEventListener("pointermove", (event) => {
    clearTimeout(pointerTimer);
    pointerTimer = setTimeout(() => {
      const rect = earth.scene.canvas.getBoundingClientRect();
      const at = new Cesium.Cartesian2(event.clientX - rect.left, event.clientY - rect.top);
      const ray = earth.viewer.camera.getPickRay(at);
      const ground = ray && earth.scene.globe.pick(ray, earth.scene);
      if (!ground) return;
      const spot = Cesium.Cartographic.fromCartesian(ground);
      const picked = earth.scene.pick(at);
      const feature = picked?.id?.feature ?? picked?.id?.properties ? (picked.id.feature ?? { properties: picked.id.properties }) : null;
      pointer = {
        lat: +Cesium.Math.toDegrees(spot.latitude).toFixed(4), lon: +Cesium.Math.toDegrees(spot.longitude).toFixed(4),
        feature: feature ? String(feature.properties?.title ?? "").slice(0, 120) || null : null,
        layer: picked?.id?.layerId ?? picked?.id?.kind ?? null,
        at: Date.now(),
      };
    }, 120);
  }, { passive: true });
  /** What the map shows now, for the app's first look. */
  function context() {
    const camera = earth.viewer.camera.positionCartographic;
    const centre = earth.center();
    const following = air.following;
    return {
      camera: { altitude_m: Math.round(camera.height) },
      view_centre: { lat: +centre.lat.toFixed(3), lon: +centre.lon.toFixed(3) },
      basemap: earth.basemapId,
      layers_on: layers.active().slice(0, 32).map((st) => ({ id: st.layer.id, count: st.count ?? null, status: st.status })),
      route: nav.routeSummary,
      last_place: lastPlace,
      following_flight: following ? String(air.findByKey?.(following.key)?.properties?.title ?? following.key) : null,
      utc: new Date().toISOString().slice(0, 16),
      // Only a recent pointer means "here": after a minute it is just where the mouse was left.
      pointer: pointerSpot(),
    };
  }
  const pointerSpot = () => (pointer && Date.now() - pointer.at < 60000 ? { lat: pointer.lat, lon: pointer.lon, feature: pointer.feature, layer: pointer.layer } : null);

  let clockParts = {};
  // Where a control's area usually lives, so the Operator opens the right panel first.
  const PANEL_OF = { route: "navigate", street: "navigate", imagery: "imagery", keys: "keys",
    library: "library", layers: "active", context: "context" };
  const TOOL_AREA = { traffic: "traffic", wind: "weather", watchlists: "space", "street-view": "streetview", receiver: "sdr" };
  const operator = createOperator({
    openers: () => [
      ...ui.panels.map((panel) => ({
        name: `panel:${panel}`,
        likely: (id) => id.startsWith(`${panel}.`) || PANEL_OF[id.split(".")[0]] === panel,
        async open() {
          const was = ui.panel;
          ui.show(panel);
          return () => { if (was) ui.show(was); else ui.close(); };
        },
      })),
      // The sidebar, and the simulations and players that open inside it.
      ...["layers", ...ui.tools.map((tool) => tool.id)].map((place) => ({
        name: `sidebar:${place}`,
        likely: (id) => (place === "layers" ? id.startsWith("sidebar.") : id.startsWith(`${TOOL_AREA[place]}.`)),
        async open() {
          const was = ui.panel;
          const undo = place === "layers" ? ui.sidebar?.open() : ui.sidebar?.openTool(place);
          return () => { undo?.(); if (was) ui.show(was); };
        },
      })),
      ...(clockParts.clockUI ? [{
        name: "timeline",
        likely: (id) => id.startsWith("time."),
        async open() {
          const bar = clockParts.clockUI.bar, wasHidden = bar.hidden;
          clockParts.clockUI.open();
          return () => { if (wasHidden) bar.hidden = true; };
        },
      }] : []),
    ],
  });  let specs = null;
  // The tools as the server describes them to the app, with the named actions and the layers of each whole subject.
  const toolSpecs = () => (specs ??= getJSON(`${api}/live/tools`, { signal: AbortSignal.timeout(8000) }).catch((error) => { specs = null; throw error; }));
  const dispatcher = createDispatcher({ actions: ACTIONS, operator, specs: async () => (await toolSpecs()).actions });

  // globe-results.js keeps exact results; visuals.js runs the code an app writes to show them.
  const globe = createGlobeResults({ api, earth, layers, air, space, info, results, workspace, showSets, frame: (points) => flyToPoints(points) });
  const visuals = createVisuals(earth, { url: `${api}/live/sandbox.js`, onChange: onDrawing, rows: (id) => tools.rowsOf(id), watch: globe.watch, riding: globe.riding, ridden: globe.ridden, fly: (to) => { workspace.journal({ name: "the camera move", what: "camera", remove: earth.keepView() }); return earth.flyTo(to); }, ask: (...asked) => tools.answerCode(...asked) });
  const tools = createMapTools({ api, specs: toolSpecs, flyToPoints, timemachine, globe, visuals, layers, workspace, earth, results, context, pointer: pointerSpot, dispatcher });

  /** Re-run a saved search (from a shared link) without moving the camera the link already placed. */
  async function restoreFilter({ id, match, minimum, region, region_lat, region_lon }) {
    const camera = earth.viewer.camera;
    const view = { destination: camera.positionWC.clone(), orientation: { heading: camera.heading, pitch: camera.pitch, roll: camera.roll } };
    await findFeatures({ layer: id, match, minimum, region, region_lat, region_lon });
    camera.cancelFlight?.();
    camera.setView(view);
  }

  async function openSelection(key) {
    workspace.openSnapshot(await getJSON(`${api}/selections/${key}`, { signal: AbortSignal.timeout(12000) }));
  }

  return { actions: ACTIONS, tools, visuals, globe, placemarks, visitPlace, workspace, restoreFilter, openSelection, flyToPoints,
    /** Actions from parts of the page that are made later (military context, drone check, clock). */
    extend: (more) => Object.assign(ACTIONS, more),
    /** The clock and its timeline, made later too. */
    attach: (parts) => { clockParts = { ...clockParts, ...parts }; } };
}
