// The globe assistant. Type, or talk: hold Space anywhere on the globe to speak (push to talk), or turn
// on the mic for a hands-free conversation. The server's model (OpenAI or Gemini) turns each request
// into actions this app runs, as many as a request needs and in order: fly, route, follow a flight or
// a satellite, open a camera, turn layers on, compare imagery, change the look. Replies are spoken.
// It remembers the last few exchanges, so "now zoom out" or "follow the other one" work.

import { Cesium } from "./scene.js";
import { AIR_LAYERS } from "./air.js";
import { boundsOf, framed, padded } from "./bounds.js";
import { getJSON, isShortPlusCode, resolvePlace } from "./net.js";
import { createRealtimeVoice } from "./realtime.js";
import { parseSpotlight } from "./spotlight.js";
import { needsModel, parseCommand } from "./commands.js";
import { createPlacemarks, meansLastMark } from "./placemark.js";
import { createAnalyst, describe as describeAnswer, numberOf, resolveField } from "./analyst.js";
import { SHIPPED as STORIES } from "./storyplayer.js";
import { currentLocale, t, tf } from "./i18n.js";
import { lineIcon } from "./searchbox.js";
import { satellitePasses } from "./workflows.js";
import { control } from "./controls.js";
import { createDirector, fixedStep } from "./agent-director.js";
import { createOperator } from "./agent-operator.js";
import { createStateReader } from "./agent-state.js";
import { hintsFor, keylessStep, rank } from "./agent-finder.js";

const RAD = Math.PI / 180;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Offered in an empty conversation. Each works without an AI key; the last is a question for the model.
const EXAMPLES = ["Weather in Hyderabad", "Earthquakes near Tokyo", "Fly to Mount Everest", "Directions from Paris to Lyon"];
const QUESTION = "Which of these earthquakes is deepest?";
const SATELLITE_GROUPS = ["sat-stations", "sat-imaging", "sat-weather", "sat-gnss", "sat-telecom", "sat-starlink", "sat-active", "satellites"];

export function createAssistant(app, { api, say }) {
  const { earth, layers, air, space, optics, timemachine, director, buildings, ui, nav, info, viewshed, weather, traffic, sky, results, select } = app;
  const placemarks = createPlacemarks(earth);
  const button = document.querySelector("#ask-button");
  const bar = document.querySelector("#ask");
  const form = bar.querySelector("form");
  const input = bar.querySelector("input");
  const mic = bar.querySelector(".ask-mic");
  const output = bar.querySelector(".ask-reply"); // always the newest reply; earlier ones are kept above it
  const thread = bar.querySelector(".ask-thread");
  const opening = bar.querySelector(".ask-start");
  const fresh = bar.querySelector(".ask-new");
  const foot = bar.querySelector(".ask-foot");
  mic.append(lineIcon("mic"));
  bar.querySelector(".ask-send").append(lineIcon("send"));
  fresh.append(lineIcon("fresh"));
  const hint = Object.assign(document.createElement("p"), { className: "ask-hint", textContent: "Hold Space to talk" });
  foot.append(hint);
  const clearPins = Object.assign(control("assistant.clear-pins", document.createElement("button")), {
    type: "button", className: "button is-quiet clear-place-marks", textContent: t("Clear all pins"), hidden: true,
  });
  clearPins.addEventListener("click", placemarks.clear);
  placemarks.onChange((count) => { clearPins.hidden = count === 0; });
  foot.append(clearPins);
  const orb = Object.assign(document.createElement("div"), { className: "voice-orb", hidden: true });
  orb.setAttribute("aria-live", "polite");
  document.body.append(orb);
  let provider = null;
  const history = [];
  let local = { state: "disabled" }, clouds = {}, preferredCloud, poll = 0;
  const modelName = { local: "Local AI", openai: "OpenAI", gemini: "Gemini" };
  const preferenceKey = "panopta.assistant.provider";
  let preferred = null;
  try { preferred = localStorage.getItem(preferenceKey); } catch { /* private mode */ }
  const picker = control("assistant.model", document.createElement("select"));
  picker.className = "filter";
  picker.setAttribute("aria-label", "Assistant model provider");
  const modelStatus = document.createElement("span");
  modelStatus.setAttribute("aria-live", "polite");
  const retry = Object.assign(control("assistant.retry", document.createElement("button")), { type: "button", textContent: "Retry", className: "button", hidden: true });
  const modelRow = document.createElement("div");
  modelRow.className = "ask-provider";
  modelRow.hidden = true;
  modelRow.append(picker, modelStatus, retry);
  foot.prepend(modelRow);

  function updateProviderStatus() {
    modelRow.hidden = !provider;
    picker.value = provider ?? "";
    retry.hidden = provider !== "local" || local.state !== "error";
    if (provider === "local") {
      const progress = local.progress == null ? "" : ` ${local.progress}%`;
      modelStatus.textContent = ({
        idle: "Preparing…", starting: "Starting Ollama…", installing: `Installing Ollama…${progress}`,
        downloading: `Downloading model…${progress}`, ready: "Ready on this device", error: local.detail || "Local AI is unavailable.",
      })[local.state] ?? "";
    } else modelStatus.textContent = clouds[provider] ?? "";
    button.title = provider ? `Ask the globe (${modelName[provider]}) · Ctrl+K · hold Space to talk` : "Command the globe (Ctrl+K)";
  }

  function updateProviders(data) {
    local = data.local;
    clouds = data.cloud;
    preferredCloud = data.preferred_cloud;
    const choices = [...(local.state !== "disabled" ? ["local"] : []), ...Object.keys(clouds)];
    if (choices.join() !== Array.from(picker.options, (option) => option.value).join()) {
      picker.replaceChildren(...choices.map((name) => new Option(modelName[name], name)));
    }
    const next = choices.includes(preferred) ? preferred : choices.includes("local") ? "local" : preferredCloud ?? null;
    if (provider !== next) { provider = next; paintStart(); }
    updateProviderStatus();
    if (!bar.hidden) warm();
  }

  function pollLocal() {
    clearTimeout(poll);
    if (local.state === "disabled" || (bar.hidden && ["ready", "error"].includes(local.state))) return;
    poll = setTimeout(async () => {
      try { updateProviders(await getJSON(`${api}/assistant/providers`, { signal: AbortSignal.timeout(2500) })); }
      catch { /* Keep the last status through a brief dev-server restart. */ }
      pollLocal();
    }, ["ready", "error"].includes(local.state) ? 8000 : 2400);
  }

  async function prepareLocal(retrying = false) {
    if (local.state === "disabled") return;
    try {
      local = await getJSON(`${api}/assistant/local${retrying ? "?retry=true" : ""}`, { method: "POST", signal: AbortSignal.timeout(2500) });
    } catch (error) {
      local = { ...local, state: "error", detail: error.message };
    }
    updateProviderStatus();
    pollLocal();
  }

  picker.addEventListener("change", () => {
    provider = preferred = picker.value;
    try { localStorage.setItem(preferenceKey, provider); } catch { /* private mode */ }
    updateProviderStatus();
    if (provider === "local" && local.state === "idle") void prepareLocal();
  });
  retry.addEventListener("click", () => { void prepareLocal(true); });

  const providerReady = getJSON(`${api}/assistant/providers`, { signal: AbortSignal.timeout(2500) }).then((data) => {
    updateProviders(data);
    if (provider === "local") void prepareLocal();
  }).catch(async () => {
    // Keep older servers and callers using the original provider endpoint working.
    try {
      const data = await getJSON(`${api}/assistant`, { signal: AbortSignal.timeout(2500) });
      updateProviders({ local, cloud: data.provider ? { [data.provider]: data.model } : {}, preferred_cloud: data.provider });
    } catch { /* Keyless commands remain available. */ }
  });

  // --- The conversation ------------------------------------------------------------------------
  function paintStart() {
    const examples = document.createElement("div");
    examples.className = "ask-examples";
    for (const text of [...EXAMPLES, ...(provider ? [QUESTION] : [])]) {
      const chip = Object.assign(control("assistant.suggestion", document.createElement("button")), { type: "button", textContent: text });
      chip.addEventListener("click", () => { voiceUsed = false; ask(text); });
      examples.append(chip);
    }
    const lead = Object.assign(document.createElement("p"), { textContent: provider ? "Ask about what is on the globe, or say what to show." : "Say what to show." });
    opening.replaceChildren(lead, examples);
    if (!provider) opening.append(Object.assign(document.createElement("p"), { className: "ask-note",
      textContent: "Weather, routes and other map commands work without a model. API providers can be set under More, API keys." }));
  }
  paintStart();

  const follow = () => { thread.scrollTop = thread.scrollHeight; };
  new MutationObserver(follow).observe(output, { childList: true, characterData: true, subtree: true });

  function bubble(className, text) {
    const node = Object.assign(document.createElement("p"), { className, textContent: text });
    node.dataset.noI18n = "";
    return node;
  }
  // The newest reply becomes part of the record, then the new question goes under it.
  function beginTurn(text) {
    opening.hidden = true;
    fresh.hidden = false;
    if (output.textContent.trim()) output.before(bubble("ask-past", output.textContent));
    if (output.nextElementSibling?.classList.contains("ask-evidence")) output.before(output.nextElementSibling);
    output.before(bubble("ask-said", text));
    while (thread.querySelectorAll(".ask-said").length > 30) {
      thread.querySelector(".ask-said").remove();
      while (thread.querySelector(".ask-said, .ask-past, .ask-evidence")?.matches(".ask-past, .ask-evidence")) {
        thread.querySelector(".ask-past, .ask-evidence").remove();
      }
    }
    output.textContent = "…";
    follow();
  }
  fresh.addEventListener("click", () => {
    if (busy) return;
    history.length = 0;
    lastPlace = null;
    for (const node of thread.querySelectorAll(".ask-said, .ask-past, .ask-evidence")) node.remove();
    output.textContent = "";
    opening.hidden = false;
    fresh.hidden = true;
    input.focus();
  });

  function showBar(on) {
    bar.hidden = !on;
    document.body.classList.toggle("has-ask", on);
    button.setAttribute("aria-expanded", String(on));
    if (on) pollLocal();
  }
  function closeBar() {
    showBar(false);
    realtime.stop();
    if (conversation) mic.click();
  }
  bar.querySelector(".ask-close").addEventListener("click", closeBar);
  // The search box hands its words over, by its Ask row or the Ask button beside them.
  function take(text) {
    openBar();
    voiceUsed = false;
    ask(text);
  }
  ui.search?.onAsk(take);

  function openBar() {
    showBar(true);
    input.focus();
    warm();
  }
  button.addEventListener("click", () => {
    const typed = ui.search?.take();
    if (typed) take(typed);
    else if (bar.hidden) openBar();
    else closeBar();
  });

  // --- Helpers the actions use -----------------------------------------------------------------
  // `hint` is the model's own idea of where the place is ({ lat, lon }); see resolvePlace.
  const hintOf = (lat, lon) => (lat != null && lon != null && Number.isFinite(Number(lat)) && Number.isFinite(Number(lon)) ? { lat: Number(lat), lon: Number(lon) } : null);
  const findPlace = (name, hint) => resolvePlace(api, name, hint ?? (isShortPlusCode(name) ? earth.center() : null));
  // Flying to a place marks it too; "there" (or "it") is the place marked last.
  async function flyToPlace(name, view, hint) {
    const last = placemarks.last();
    const place = meansLastMark(name) && last ? last : await findPlace(name, hint);
    placemarks.mark(place);
    const city = place.kind === "city" || place.kind === "country" || place.kind === "state";
    // A whole country or state is seen from high up, not from above the field at its middle.
    const range = view === "street" ? 700 : place.kind === "country" ? 2.6e6 : place.kind === "state" ? 8e5 : view === "overview" ? 6e5 : view === "city" && city ? 12000 : view === "city" ? 2500 : 6000;
    earth.flyTo({ lon: place.lon, lat: place.lat, range, pitch: view === "overview" ? -70 : -35,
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
      // A TV channel stands for the city or state it broadcasts to, so it is seen from higher up.
      earth.flyTo({ lon, lat, range: camera ? 450 : feature.properties["Live HLS"] ? 25000 : 4000, pitch: camera ? -22 : -40, duration: 2.5 });
    }
    return kind;
  }

  async function waitForLayers(ids, ms = 12000) {
    const until = performance.now() + ms;
    while (performance.now() < until) {
      if (ids.every((id) => { const st = layers.state(id); return !st?.selected || ["ok", "stale", "error", "zoom"].includes(st.status); })) return;
      await wait(250);
    }
  }


  // --- Scoped searches ("wildfires in California", "flights from JFK to London") ----------------
  const regions = new Map();
  // A named region's outline. Checked against the model's hint (a region far from where the model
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

  // The shares of the screen's width covered by the sidebar and assistant, and by the cards on the right.
  function covered() {
    const { clientWidth: width, clientHeight: height } = earth.scene.canvas;
    const boxes = (selector) => [...document.querySelectorAll(selector)].map((node) => node.getBoundingClientRect()).filter((box) => box.width && box.height > height * 0.2 && box.width < width * 0.6);
    const left = Math.max(0, ...boxes(".ask, .side-a, .drawer").map((box) => box.right));
    const right = Math.max(0, ...boxes(".panels > *").map((box) => width - box.left));
    return { left: left / width, right: right / width, aspect: width / Math.max(1, height) };
  }
  function flyToBox(box, pad = 0.15) {
    const [w, s0, e, n] = framed(padded(box, pad), covered());
    earth.viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(w, s0, e, n),
      duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 2.5 });
  }

  async function findFeatures({ layer: id, region: regionName, match, minimum, region_lat, region_lon }) {
    const st = layers.state(id);
    if (!st || st.layer.mode === "reference") throw new Error(`There is no layer called ${id}.`);
    if (st.layer.mode !== "data") throw new Error(`${st.layer.name} is an image layer, so it cannot be searched or listed. It is on now.`);
    if (results.current?.pins) results.close(); // an exact request holds only part of a layer
    const region = regionName ? await regionOf(regionName, hintOf(region_lat, region_lon)) : null;
    const owned = st.selected && !(results.current?.owned ?? []).includes(id) ? [] : [id];
    // Layers fetched around the view centre need the camera there first.
    if (region && st.layer.local) {
      flyToBox(region.bbox);
      await wait(2900);
      if (st.selected) layers.refresh(id);
    }
    if (!st.selected) layers.setLayer(id, true);
    await waitForLayers([id], 15000);
    if (st.status === "error") throw new Error(`${st.layer.name} could not load: ${st.error}`);
    const inside = region ? regionTest(region) : null;
    const words = String(match ?? "").toLowerCase().split(/\s+/).filter((word) => word.length > 1);
    const floor = Number.isFinite(Number(minimum)) ? Number(minimum) : null;
    const keep = (feature) => {
      if (inside) { const p = pointOf(feature); if (!p || !inside(p[0], p[1])) return false; }
      if (words.length) { const text = textOf(feature); if (!words.every((word) => text.includes(word))) return false; }
      if (floor != null) { const v = rankOf(feature); if (v == null || v < floor) return false; }
      return true;
    };
    const found = (st.features ?? []).filter(keep);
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
      filters: { [id]: keep }, owned,
      specs: { [id]: { match: match ?? null, minimum: floor, region: regionName ?? null, region_lat: region_lat ?? null, region_lon: region_lon ?? null } },
    });
    if (region) flyToBox(region.bbox);
    else if (found.length) { const box = boundsOf(found.map(pointOf).filter(Boolean)); if (box) flyToBox(box, 0.25); }
    const noun = st.layer.name.toLowerCase();
    return found.length ? `Found ${found.length.toLocaleString()} ${noun} ${scope}.`.replace(/\s+\./, ".") : `There are no ${noun} ${scope} right now.`.replace(/\s+\./, ".");
  }

  // --- Analyst queries ("how many flights over Texas", "strongest earthquake near Tokyo") ----------
  // Answered from what the layers have already loaded (analyst.js); the rows open in the results list.
  const analyst = createAnalyst();
  async function analystQuery({ layers: ids = [], layer, region: regionName, region_lat, region_lon, near, near_lat, near_lon, radius_km,
    scope = null, filters = [], match, aggregate, field, group_by, sort_by, order, limit, follow_up = false }) {
    const wanted = [...new Set([...(Array.isArray(ids) ? ids : [ids]), ...(layer ? [layer] : [])].filter(Boolean))];
    const followUp = Boolean(follow_up) && analyst.last;
    const states = followUp ? [] : wanted.map((id) => {
      const st = layers.state(id);
      if (!st || st.layer.mode === "reference") throw new Error(`There is no layer called ${id}.`);
      if (st.layer.mode !== "data") throw new Error(`${st.layer.name} is an image layer, so it cannot be counted.`);
      return st;
    });
    if (!followUp && results.current?.pins) results.close(); // an exact request holds only part of a layer
    if (!followUp && !states.length) throw new Error("Which layer should I look at? For example flights, ships or earthquakes.");
    const region = regionName ? await regionOf(regionName, hintOf(region_lat, region_lon)) : null;
    const centre = near ? await findPlace(near, hintOf(near_lat, near_lon)) : null;
    // Layers fetched around the view need the camera over the area first.
    if (region && states.some((st) => st.layer.local)) { flyToBox(region.bbox); await wait(2900); }
    if (centre && states.some((st) => st.layer.local)) {
      earth.flyTo({ lon: centre.lon, lat: centre.lat, range: Math.max(20000, (Number(radius_km) || 50) * 2600), pitch: -60, duration: 2.5 });
      await wait(2900);
    }
    for (const st of states) { if (!st.selected) layers.setLayer(st.layer.id, true); else if (st.layer.local && (region || centre)) layers.refresh(st.layer.id); }
    await waitForLayers(states.map((st) => st.layer.id), 15000);
    for (const st of states) if (st.status === "error") throw new Error(`${st.layer.name} could not load: ${st.error}`);
    const owner = new Map();
    const features = [];
    for (const st of states) for (const feature of st.features ?? []) { owner.set(feature, st); features.push(feature); }
    let where = "";
    let area = { kind: "anywhere" };
    if (region) { area = { kind: "region", name: region.name, test: regionTest(region) }; where = `in ${region.name}`; }
    else if (centre) { const km = Math.max(1, Number(radius_km) || 50); area = { kind: "radius", lat: centre.lat, lon: centre.lon, km }; where = `within ${km} km of ${centre.name}`; }
    else if (scope === "view") {
      const rect = earth.viewer.camera.computeViewRectangle();
      if (rect) {
        const [w, s0, e, n] = [rect.west, rect.south, rect.east, rect.north].map((v) => v / RAD);
        area = { kind: "view", test: (x, y) => y >= s0 && y <= n && (w <= e ? x >= w && x <= e : x >= w || x <= e) };
        where = "in view";
      }
    }
    const sortBy = sort_by === "closest" || sort_by === "distance" ? "distance" : sort_by;
    // Fields the sources do not carry but people ask about: an aircraft's airline (from its call sign's
    // ICAO prefix) and its country of registration (first part of the card's subtitle).
    const aircraft = states.some((st) => AIR_LAYERS.has(st.layer.id)) || (followUp && analyst.last?.all.some((row) => owner.get(row.feature) && AIR_LAYERS.has(owner.get(row.feature).layer.id)));
    const derived = aircraft ? {
      Airline: (feature) => {
        const prefix = /^([A-Z]{3})\d/.exec(String(feature.properties?.title ?? ""))?.[1];
        return prefix ? AIRLINES.find((entry) => entry[1] === prefix)?.[2] ?? prefix : null;
      },
      "Registration country": (feature) => String(feature.properties?.subtitle ?? "").split(" · ")[0] || null,
    } : {};
    const result = analyst.query(features, {
      derived,
      followUp: Boolean(followUp), scope: followUp ? undefined : area, filters, match,
      from: centre ?? (sortBy === "distance" ? earth.center() : null),
      aggregate: aggregate ? { op: aggregate, field } : null,
      groupBy: group_by || null,
      sort: sortBy ? { field: sortBy, order: order ?? (sortBy === "distance" ? "asc" : "desc") } : null,
      limit: Number(limit) || 50,
    });
    for (const row of result.all) if (!owner.has(row.feature)) owner.set(row.feature, layers.states.find((st) => st.features?.includes(row.feature)));
    const names = [...new Set(result.all.map((row) => owner.get(row.feature)?.layer.name).filter(Boolean))];
    const noun = (names.length ? names.join(" and ") : states.map((st) => st.layer.name).join(" and ") || "features").toLowerCase();
    const answer = describeAnswer(result, { noun, where: followUp ? "" : where });
    const matched = new Set(result.all.map((row) => row.feature));
    const items = result.rows.map(({ feature, distanceKm }) => {
      const st = owner.get(feature);
      return { feature, layer: st.layer, kind: kindOf(st, feature), key: keyOf(feature), bbox: extentOf(feature),
        title: String(feature.properties?.title ?? st.layer.name), subtitle: distanceKm !== null ? `${distanceKm} km away` : String(feature.properties?.subtitle ?? ""),
        detail: factsOf(feature) };
    });
    const ownedIds = [...new Set(result.all.map((row) => owner.get(row.feature)?.layer.id).filter(Boolean))];
    results.show({ kicker: "Analysis", title: answer.split(". ")[0], region, items, summary: answer,
      empty: answer, owned: ownedIds,
      filters: Object.fromEntries(ownedIds.map((id) => [id, (feature) => matched.has(feature)])) });
    const pick = result.aggregate?.feature ?? (sortBy ? result.rows[0]?.feature : null);
    const point = pick ? pointOf(pick) : null;
    if (point) earth.flyTo({ lon: point[0], lat: point[1], range: 60000, pitch: -55, duration: 2.5 });
    else if (region) flyToBox(region.bbox);
    else if (sortBy && result.rows.length) {
      const top = result.rows[0];
      const p = pointOf(top.feature);
      if (p) earth.flyTo({ lon: p[0], lat: p[1], range: 60000, pitch: -55, duration: 2.5 });
    }
    const evidence = { count: result.all.length, layers: states.map((st) => ({
      id: st.layer.id, status: st.status, fetched_at: st.fetchedAt, sources: st.layer.sources?.slice(0, 2),
    })), rows: result.rows.slice(0, 4).map(({ feature, distanceKm }) => {
      const st = owner.get(feature);
      const { title, fields, point } = featureFacts(feature, st?.layer);
      return { title, fields: Object.fromEntries(Object.entries(fields).slice(0, 8)), point, distanceKm };
    }) };
    if (sortBy && !result.aggregate && result.rows[0]) {
      const { feature: top, distanceKm } = result.rows[0];
      const name = top.properties?.title ?? "one";
      if (sortBy === "distance") return { ...evidence, note: `${answer} Closest: ${name}${distanceKm !== null ? `, ${distanceKm} km away` : ""}.` };
      const key = resolveField(sortBy, result.fields.available.map((k) => ({ key: k })));
      const value = key ? numberOf(top.properties?.[key]) : null;
      const label = (key ?? sortBy).replace(/\s*\((.*?)\)/, " ($1)").toLowerCase();
      return `${answer} ${order === "asc" ? "Lowest" : "Highest"} ${label}: ${name}${value !== null ? ` at ${(Math.round(value * 10) / 10).toLocaleString()}` : ""}.`;
    }
    return { ...evidence, note: answer };
  }

  // --- Exact requests ("show me TV99", "live TV in Telangana", "flights from the USA to India") ---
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
    const look = (body) => getJSON(`${api}/assistant/find`, { method: "POST", headers: { "content-type": "application/json" },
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
      kicker: found.kind === "tv" ? "Live TV" : found.kind === "aircraft" ? "Flights" : "Search results",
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

  // The user's own receiver (SDR) is only known to this page, so a call sign is looked for there too.
  async function followFlight({ call_sign, view }) {
    const found = await showOnMap({ what: "flights", name: call_sign, view });
    if (found.ok !== false) return found;
    const wanted = String(call_sign ?? "").replace(/[\s-]/g, "").toUpperCase();
    const own = (layers.state("sdr")?.features ?? []).find((feature) => String(feature.properties?.title ?? "").trim().toUpperCase() === wanted);
    if (!own) return found;
    air.follow("sdr", own, view === "cockpit" ? "cockpit" : "chase");
    return `Following ${wanted}.`;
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

  function findMapLayers({ query }) {
    const words = String(query ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, 10) ?? [];
    const matches = [];
    for (const layer of layers.catalog) {
      if (layer.mode === "reference") continue;
      const name = `${layer.name} ${layer.id} ${layer.category}`.toLowerCase();
      const description = String(layer.description ?? "").toLowerCase();
      const score = words.reduce((total, word) => total + (name.includes(word) ? 3 : description.includes(word) ? 1 : 0), 0);
      if (words.length && !score) continue;
      matches.push({ layer, score });
    }
    return { matches: matches.sort((a, b) => b.score - a.score).slice(0, 12).map(({ layer }) => ({
      id: layer.id, name: layer.name, mode: layer.mode, coverage: layer.coverage, local: layer.local,
      sources: layer.sources?.slice(0, 2), status: layers.state(layer.id)?.status,
    })) };
  }

  const ACTIONS = {
    read_map_state: () => context(),
    // The model's way to every on-screen control: find one by what it does, then use it by id. The Operator
    // opens the panel the control lives in and refuses what the catalog leaves to the person.
    find_controls: ({ query }) => {
      const found = hintsFor(rank(String(query ?? ""), { limit: 16 }), { controls: 8, actions: 0 }).controls;
      const now = reader.read().controls;
      return { controls: found.map((entry) => ({ ...entry, ...(now[entry.id] ? { now: now[entry.id] } : {}) })),
        note: found.length ? `Found ${found.length} controls.` : "No control matches those words." };
    },
    use_control: async ({ control: id, value }) => {
      const result = await operator.operate({ control: String(id ?? ""), value: value === "" ? undefined : value });
      if (result.needsConfirm) return { ok: false, note: `${result.note} Ask the person before using it.` };
      return { ok: result.ok !== false, note: result.note, now: result.after, place: result.revealed ?? null };
    },
    find_map_layers: findMapLayers,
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
        ? `The next ${visible ? "potentially visible " : ""}${data.name} pass over ${observer.name} peaks at ${at}, ${pass.peak_elevation}° above the horizon toward ${pass.peak_direction}. ${pass.visible ? "Cloud cover can affect visibility." : ""}`.trim()
        : `No ${visible ? "potentially visible " : ""}${data.name} passes over ${observer.name} in the next 48 hours.`;
      return { note, pass: pass ?? null, satellite: data.name, norad: id, observer, criteria: data.note,
        sources: [{ name: "CelesTrak orbital elements", url: "https://celestrak.org/NORAD/elements/" }] };
    },
    read_layer_snapshot: async ({ layer: id, place, lat, lon, match, limit }) => {
      const layer = layers.state(id)?.layer;
      if (layer?.mode !== "data") throw new Error("Choose a data layer with records. Use find_map_layers to look up its ID.");
      const point = place ? await findPlace(place, hintOf(lat, lon)) : hintOf(lat, lon) ?? earth.center();
      const query = new URLSearchParams({ lat: Math.max(-85, Math.min(85, point.lat)), lon: point.lon,
        limit: Math.max(1, Math.min(4, Math.round(Number(limit) || 3))), match: String(match ?? "").slice(0, 100) });
      const snapshot = await getJSON(`${api}/layers/${encodeURIComponent(id)}/sample?${query}`);
      const { rows, note: feedNote, ...metadata } = snapshot;
      return { ...metadata, feed_note: feedNote, layer: layer.name,
        place: layer.local ? { name: point.name, lat: point.lat, lon: point.lon } : null,
        rows: rows.map((feature) => { const { title, fields, point } = featureFacts(feature, layer); return {
          title, fields: Object.fromEntries(Object.entries(fields).slice(0, 8)), point }; }),
        note: `${metadata.count.toLocaleString()} matching records in the ${metadata.stale ? "last available" : "current"} ${layer.name} snapshot.` };
    },
    resolve_map_place: async ({ place, lat, lon }) => {
      lastPlace = await findPlace(place, hintOf(lat, lon));
      return { place: lastPlace, note: `Located ${lastPlace.name}${lastPlace.approximate ? " approximately" : ""}.` };
    },
    fly_to_place: async ({ place, view, lat, lon }) => {
      lastPlace = await flyToPlace(place, view, hintOf(lat, lon));
      return { note: tf("Flying to {place}.", { place: lastPlace.name }), place: lastPlace };
    },
    // "Where is the Taj Mahal", "show me Paris": the place is marked and the camera goes there.
    mark_place: async ({ place, lat, lon }) => {
      let found;
      try { found = lastPlace = await flyToPlace(place, "city", hintOf(lat, lon)); } catch (error) {
        // Not a place anyone has mapped: it may be a TV channel ("show me Colors").
        const channel = await showOnMap({ what: "live_tv", name: place }).catch(() => null);
        if (channel?.status === "ok") return channel;
        throw error;
      }
      const where = String(found.subtitle ?? "").split("·").map((part) => part.trim()).filter((part) => part && !/wikidata|openstreetmap|nominatim|photon/i.test(part)).slice(0, 2).join(", ");
      return tf("Marked {place}.", { place: where ? `${found.name} (${where})` : found.name });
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
    fly_to_coordinates: ({ lat, lon, altitude_m }) => earth.flyTo({ lon, lat, height: altitude_m || 5000, pitch: -50 }),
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
      else if (action === "orbit") director.orbit();
      else if (action === "stop") { director.stop?.(); nav.stopDrive(); }
    },
    set_layers: async ({ on = [], off = [] }) => {
      // Asking for a layer that an exact request has narrowed or hidden ends that request.
      if (results.current?.pins && on.some((id) => results.current.pins[id] || results.current.hidden.includes(id))) results.close();
      for (const id of off) layers.setLayer(id, false);
      const turned = on.filter((id) => layers.setLayer(id, true));
      if (turned.length) await waitForLayers(turned, 6000);
    },
    navigate: async ({ from, to, mode = "car", drive, from_lat, from_lon, to_lat, to_lon }, said = "") => {
      // Models sometimes drop the start; take it from the request itself ("from X to Y") when they do.
      const named = /\bfrom\s+(.+?)\s+to\s+(.+?)(?:[.?!]|\s+(?:and|then|by|in)\b|$)/i.exec(said);
      if (!from && named) { from = named[1]; to = to || named[2]; }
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
    follow_flight: (args) => followFlight(args),
    find_features: (args) => findFeatures(args),
    analyst_query: (args) => analystQuery(args),
    spotlight: (args) => spotlight(args),
    clear_spotlight: () => { layers.setSpotlight(null); return "Spotlight cleared."; },
    clear_results: () => results.close(),
    show_sky_body: ({ body }) => {
      if (!sky.data) throw new Error("Planet positions are still loading.");
      const found = sky.lookAt(body);
      const feature = { type: "Feature", geometry: null, properties: {}, sky: found.id };
      const item = sky.data.bodies.find((b) => b.id === found.id);
      setTimeout(() => select({ kind: "sky", layer: { id: "sky", name: "Sun, Moon and planets", category: "Flights & space", color: "#ffd26a" }, feature: sky.featureOf(item), key: found.id }), 400);
      const far = item.distance_au > 0.1 ? `${item.distance_au.toFixed(2)} AU (${Math.round(item.distance_km / 1e6)} million km)` : `${item.distance_km.toLocaleString()} km`;
      return `${item.name} is ${far} away, in ${item.constellation}${item.magnitude != null ? `, magnitude ${item.magnitude}` : ""}${item.lit_fraction != null && item.id === "moon" ? `, ${Math.round(item.lit_fraction * 100)}% lit` : ""}.`;
    },
    flight_view: ({ mode }) => {
      if (!air.following) throw new Error("No flight is being followed.");
      if (mode === "leave") air.stop(); else air.setMode(mode);
    },
    follow_satellite: async ({ name }) => {
      const isSat = (st) => st.layer.id === "satellites" || st.layer.id === "iss" || st.layer.id.startsWith("sat-");
      let hit = search(name, isSat);
      if (!hit) {
        const candidates = /\biss\b|space station|zarya/i.test(name) ? ["iss"] : /starlink/i.test(name) ? ["sat-starlink"] : SATELLITE_GROUPS;
        const opened = candidates.filter((id) => !layers.state(id)?.selected && layers.setLayer(id, true));
        await waitForLayers(candidates);
        hit = search(name, isSat);
        for (const id of opened) if (id !== hit?.st.layer.id) layers.setLayer(id, false);
      }
      if (!hit) throw new Error(`I could not find a satellite called ${name}.`);
      open(hit);
      await wait(400);
      space.ride(hit.feature);
    },
    select_feature: async ({ query, layer }) => {
      if (layer && !layers.state(layer)?.selected) { layers.setLayer(layer, true); await waitForLayers([layer]); }
      const hit = search(query, (st) => !layer || st.layer.id === layer);
      if (!hit) throw new Error(`Nothing called “${query}” is loaded. Turn its layer on first.`);
      open(hit);
      return { note: String(hit.feature.properties.title), ...featureFacts(hit.feature, hit.st.layer, hit.st.fetchedAt, hit.st.status === "stale") };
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
      if (typeof sunlight === "boolean") earth.setLighting(sunlight);
      if (typeof night_close === "boolean") earth.setNightClose(night_close);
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
      if (on && !ok) {
        buildings.setEnabled(true);
        ui.paint();
        return "Showing OpenStreetMap 3D buildings. Photoreal 3D (the full textured city) needs GOOGLE_MAPS_API_KEY or CESIUM_ION_TOKEN in .env.";
      }
    },
    compare_imagery: ({ before_year, after_year }) => { timemachine.compareYears(before_year, after_year); ui.toggle("imagery"); },
    newest_imagery: () => recentImagery({}),
    recent_imagery: (args) => recentImagery(args),
    director: ({ action }) => {
      if (action === "add_shot") director.addShot();
      else if (action === "play_tour") { if (!director.shotCount) throw new Error("The tour has no shots yet."); director.play(); }
      else if (action === "clear_drawings") director.clearDrawings();
      else if (action === "save_scene") director.copyLink();
    },
    open_panel: ({ panel }) => (panel === "none" ? ui.close() : ui.toggle(panel)),
    clear: () => {
      results.close();
      nav.clearRoute();
      air.stop();
      info.close();
      viewshed.clear();
      document.dispatchEvent(new CustomEvent("earth:deselect"));
    },
  };

  // What to say when the model acted without words, in the interface language.
  function describe({ name, args = {} }) {
    const layerName = (id) => layers.state(id)?.layer.name ?? id;
    const list = (ids) => ids.map(layerName).join(", ");
    switch (name) {
      case "fly_to_place": return tf("Flying to {place}.", { place: args.place });
      case "mark_place": return tf("Marked {place}.", { place: args.place });
      case "clear_marks": return t("Marks cleared.");
      case "fly_to_coordinates": return t("Flying there.");
      case "camera": return t(({ zoom_in: "Zooming in.", zoom_out: "Zooming out.", whole_earth: "Here is the whole Earth.",
        all_satellites: "Zooming out past geostationary orbit so you can see every satellite.", north_up: "North is up.",
        top_down: "Looking straight down.", tilt_3d: "Tilting to a 3D view.", orbit: "Orbiting the view.", stop: "Stopped." })[args.action] ?? "Moving the camera.");
      case "set_layers": return [args.on?.length ? tf("Showing {layers}.", { layers: list(args.on) }) : "",
        args.off?.length ? tf("Hid {layers}.", { layers: list(args.off) }) : ""].join(" ").trim();
      case "follow_flight": return args.view === "cockpit" ? tf("Following {flight} from the cockpit.", { flight: args.call_sign }) : tf("Following {flight}.", { flight: args.call_sign });
      case "flight_view": return args.mode === "leave" ? t("Left the flight view.") : tf("{mode} view.", { mode: args.mode });
      case "follow_satellite": return tf("Riding along with {name}.", { name: args.name });
      case "select_feature": return tf("Opening {name}.", { name: args.query });
      case "show_nearest_camera": return t("Opening the nearest live camera.");
      case "set_basemap": return t("Changed the base imagery.");
      case "weather_motion": return [typeof args.wind === "boolean" ? t(args.wind ? "Animated wind on." : "Animated wind off.") : "",
        t(args.loop === "play" ? "Looping the last three hours." : args.loop === "pause" ? "Paused the loop." : args.loop === "live" ? "Back to live weather." : "")].join(" ").trim();
      case "traffic_simulation": return t(args.on ? "Traffic simulation on." : "Traffic simulation off.");
      case "set_optics": return args.mode === "off" ? t("Normal view.") : tf("{mode} mode.", { mode: args.mode.toUpperCase() });
      case "compare_imagery": return tf("Comparing {before} with {after}. Drag the divider.", { before: args.before_year, after: args.after_year });
      case "navigate": return "";
      case "clear_layers": return t("All layers off.");
      case "military_context": return t("Military context around here.");
      case "drone_check": return t("Checking drone rules here.");
      case "analyst_query": return t("Here is the answer.");
      case "sonar": return args?.on === false ? t("Sonar off.") : t("Sonar sweep on.");
      case "radio_tuner": return t("Radio tuner open: drag the dial or press [ and ].");
      case "play_story": return t("Playing the story.");
      case "world_clock": return args.live ? t("Back to live time.") : tf("Moved the clock {minutes} minutes.", { minutes: args.shift_minutes });
      default: return `${name.replace(/_/g, " ")}.`;
    }
  }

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

  function context() {
    const camera = earth.viewer.camera.positionCartographic;
    const centre = earth.center();
    const following = air.following;
    const current = info.current;
    return {
      camera: { lat: +Cesium.Math.toDegrees(camera.latitude).toFixed(3), lon: +Cesium.Math.toDegrees(camera.longitude).toFixed(3), altitude_m: Math.round(camera.height) },
      view_centre: { lat: +centre.lat.toFixed(3), lon: +centre.lon.toFixed(3) },
      basemap: earth.basemapId,
      layers_on: layers.active().slice(0, 32).map((st) => ({ id: st.layer.id, count: st.count ?? null, status: st.status, fetched_at: st.fetchedAt })),
      active_layer_count: layers.active().length,
      // What an exact request is showing, so "open the Telugu one" can name it.
      results: results.current?.pins ? { title: results.current.title, count: results.current.items.length, titles: results.current.items.slice(0, 12).map((item) => item.title) } : null,
      route: nav.routeSummary,
      last_place: lastPlace,
      selected_feature: current?.feature ? featureFacts(current.feature, layers.state(current.layerId)?.layer ?? current.layer,
        layers.state(current.layerId)?.fetchedAt, layers.state(current.layerId)?.status === "stale") : null,
      following_flight: following ? String(air.findByKey?.(following.key)?.properties?.title ?? following.key) : null,
      selected: current ? String(current.feature?.properties?.title ?? "") : null,
      utc: new Date().toISOString().slice(0, 16),
      locale: currentLocale(),
      // Only a recent pointer means "here": after a minute it is just where the mouse was left.
      pointer: pointer && Date.now() - pointer.at < 60000 ? { lat: pointer.lat, lon: pointer.lon, feature: pointer.feature, layer: pointer.layer } : null,
    };
  }

  // --- Cost meter: tokens and an estimated price for this browser session ----------------------
  const spent = (() => {
    try { return JSON.parse(sessionStorage.getItem("panopta.spend")) ?? { input: 0, output: 0, cost: 0, asks: 0 }; }
    catch { return { input: 0, output: 0, cost: 0, asks: 0 }; }
  })();
  const meterLine = document.createElement("p");
  meterLine.className = "ask-meter";
  meterLine.hidden = true;
  foot.append(meterLine);
  function meter(usage) {
    if (usage) {
      spent.input += usage.input_tokens || 0;
      spent.output += usage.output_tokens || 0;
      spent.cost += usage.cost_usd || 0;
      spent.asks += 1;
      try { sessionStorage.setItem("panopta.spend", JSON.stringify(spent)); } catch { /* private mode */ }
    }
    if (!spent.asks) return;
    const tokens = spent.input + spent.output;
    const price = spent.cost < 0.01 ? "under $0.01" : `about $${spent.cost.toFixed(2)}`;
    meterLine.textContent = tf("This session: {asks} questions, {tokens} tokens, {price}.", {
      asks: spent.asks, tokens: tokens.toLocaleString(), price });
    meterLine.title = `Input ${spent.input.toLocaleString()} · output ${spent.output.toLocaleString()} tokens (list-price estimate)`;
    meterLine.hidden = false;
  }
  meter();

  function showEvidence(values) {
    const entries = new Map();
    for (const value of values) {
      for (const item of [value, ...(Array.isArray(value?.layers) ? value.layers : [])]) {
        for (const source of item?.sources ?? []) {
          const name = typeof source === "string" ? source : source?.name;
          if (!name || entries.has(name) || entries.size >= 8) continue;
          const url = typeof source === "object" ? source?.url : null;
          entries.set(name, { url, at: item.observation_at ?? item.fetched_at, stale: item.stale || item.status === "stale" });
        }
      }
    }
    if (!entries.size) return;
    const details = document.createElement("details");
    details.className = "ask-evidence";
    const summary = control("assistant.sources", document.createElement("summary"));
    summary.textContent = "Sources";
    const list = document.createElement("ul");
    for (const [name, { url, at, stale }] of entries) {
      const row = document.createElement("li");
      if (/^https?:\/\//i.test(url ?? "")) {
        const link = document.createElement("a");
        Object.assign(link, { href: url, textContent: name, rel: "noopener noreferrer", target: "_blank" });
        row.append(link);
      } else row.textContent = name;
      const timestamp = at ? new Date(at) : null;
      const time = timestamp && Number.isFinite(timestamp.getTime()) ? timestamp.toISOString().slice(0, 16).replace("T", " ") + " UTC" : "";
      const details = [time, stale ? "Last available" : ""].filter(Boolean).join(" · ");
      if (details) row.append(` · ${details}`);
      list.append(row);
    }
    details.append(summary, list);
    output.after(details);
    follow();
  }

  // --- Asking ----------------------------------------------------------------------------------
  let busy = false;
  // "highlight Delta flights", "spotlight tankers", "clear spotlight": answered here, no model needed.
  function spotlightFrom(text) {
    const parsed = parseSpotlight(text);
    if (!parsed) return null;
    if (parsed.clear) { layers.setSpotlight(null); return "Spotlight cleared."; }
    return spotlight(parsed);
  }

  function spotlight({ match = "", field = null, op = null, value = null, layer = null }) {
    let words = String(match ?? "");
    const active = layers.active().filter((st) => st.layer.mode === "data");
    // A layer named in the words ("earthquakes", "military aircraft") narrows the spotlight to it.
    let ids = layer ? [layer] : [];
    if (!ids.length) {
      const named = active.filter((st) => words.toLowerCase().includes(st.layer.name.toLowerCase()) || words.toLowerCase().includes(st.layer.id));
      if (named.length) {
        ids = named.map((st) => st.layer.id);
        for (const st of named) words = words.replace(new RegExp(st.layer.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), " ").replace(st.layer.id, " ");
      }
    }
    if (!active.length) throw new Error("Turn a layer on first: the spotlight lights up what is already on the globe.");
    const count = layers.setSpotlight({ match: words.trim(), field, op, value, layers: ids, label: [match, field && `${field} ${op} ${value}`].filter(Boolean).join(" ") });
    if (count == null) throw new Error("Tell me what to highlight, for example “highlight Delta flights”.");
    return count ? `${count.toLocaleString()} highlighted; the rest are dimmed.` : "Nothing on the globe matches; everything is dimmed. Say “clear spotlight” to undo.";
  }

  // The keyless command bar (commands.js): a line made only of plain commands runs here, instantly and at
  // no cost, with or without a model. Without one, a line that is not a command is tried as a place.
  async function command(text, withEvidence = false) {
    const plan = parseCommand(text, layers.catalog ?? [], STORIES);
    if (!plan.complete) await providerReady;
    if (!plan.complete && provider) return null;
    if (!plan.complete) {
      if (plan.unparsed.some(needsModel) || plan.unparsed.length !== 1 || /[?？]/.test(text) || plan.unparsed[0].split(/\s+/).length > 5) {
        return t("Without an AI key I understand plain commands: places, layers (“show earthquakes”, “hide flights”), styles (“thermal”), camera (“north up”, “orbit”), “follow BAW123”, “rewind 3 hours”, “military context”, “can I fly a drone here”. Add OPENAI_API_KEY or GEMINI_API_KEY for questions.");
      }
      // A bare place name marks it and goes there.
      if (!plan.steps.some((step) => ["fly_to_place", "mark_place", "show_on_map"].includes(step.name))) plan.steps.unshift({ name: "mark_place", args: { place: plan.unparsed[0] } });
    }
    const notes = [], problems = [], evidence = [];
    for (const step of plan.steps) {
      try {
        const note = await ACTIONS[step.name]?.(step.args, text);
        notes.push(typeof note === "string" ? note : note?.note ?? describe(step));
        if (note && typeof note === "object") evidence.push(note);
      } catch (error) { problems.push(error.message); }
    }
    const reply = [...notes, ...problems].filter(Boolean).join(" ") || t("Done.");
    history.push({ role: "user", text }, { role: "assistant", text: `${reply} [did: ${plan.steps.map((a) => `${a.name}${JSON.stringify(a.args)}`).join("; ")}]` });
    if (history.length > 16) history.splice(0, history.length - 16);
    return withEvidence ? { reply, evidence } : reply;
  }

  // --- The agents --------------------------------------------------------------------------------
  // Each request goes to the Director (agent-director.js), which plans it as steps and has each one done by
  // the Operator (a named control), an action below, or the model agent, checking every step against the
  // screen (agent-state.js, agent-checker.js). The scratchpad of the last request is `lastRun`.
  let clockParts = {};
  const reader = createStateReader({ earth, layers, air, info, results, nav, get clock() { return clockParts.clock; } });
  const openPanel = () => document.querySelector('.rail-button[aria-expanded="true"]')?.dataset.id ?? null;
  // Where a control's area usually lives, so the Operator opens the right panel first.
  const PANEL_OF = { route: "navigate", street: "navigate", imagery: "imagery", stories: "stories", story: "stories", keys: "keys",
    library: "library", packs: "library", director: "director", tour: "director", draw: "director", layers: "active", context: "context" };
  const operator = createOperator({
    openers: () => [
      ...Array.from(document.querySelectorAll('[data-control="panel.open"]'), (rail) => ({
        name: `panel:${rail.dataset.id}`,
        likely: (id) => id.startsWith(`${rail.dataset.id}.`) || PANEL_OF[id.split(".")[0]] === rail.dataset.id,
        async open() {
          const was = openPanel();
          ui.show(rail.dataset.id);
          return () => { if (was) ui.show(was); else ui.close(); };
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
  });
  const asSteps = (steps) => steps.map((step) => ({ kind: "action", name: step.name, args: step.args, label: describe(step) }));
  // Fixed phrases, the spotlight and the keyless commands: everything that needs no model, for one clause.
  function resolve(clause) {
    const fixed = fixedStep(clause);
    if (fixed) return [fixed];
    if (parseSpotlight(clause)) return [{ kind: "local", label: clause, run: () => spotlightFrom(clause) }];
    const plan = parseCommand(clause, layers.catalog ?? [], STORIES);
    if (plan.complete && plan.steps.length) return asSteps(plan.steps);
    // The Control Finder: a plain press or switch whose control clearly matches the words.
    const found = keylessStep(clause);
    return found ? [found] : null;
  }
  // With no model to ask: a bare place name is marked and visited; anything else gets a hint.
  function fallback(text) {
    if (provider === "local" && local.state !== "ready") {
      if (local.state === "idle") void prepareLocal();
      return { say: local.state === "error" ? modelStatus.textContent : "Local AI is getting ready. You can still ask for weather, routes or satellite passes." };
    }
    const plan = parseCommand(text, layers.catalog ?? [], STORIES);
    if (plan.unparsed.some(needsModel) || plan.unparsed.length !== 1 || /[?？]/.test(text) || plan.unparsed[0].split(/\s+/).length > 5) {
      return { say: t("Without an AI key I understand plain commands: places, layers (“show earthquakes”, “hide flights”), styles (“thermal”), camera (“north up”, “orbit”), “follow BAW123”, “rewind 3 hours”, “military context”, “can I fly a drone here”. Add OPENAI_API_KEY or GEMINI_API_KEY for questions.") };
    }
    if (!plan.steps.some((step) => ["fly_to_place", "mark_place", "show_on_map"].includes(step.name))) plan.steps.unshift({ name: "mark_place", args: { place: plan.unparsed[0] } });
    return asSteps(plan.steps);
  }
  async function act(step, text) {
    if (step.kind === "local") return step.run();
    if (!Object.hasOwn(ACTIONS, step.name)) throw new Error("This map tool is unavailable.");
    const value = await ACTIONS[step.name](step.args ?? {}, text);
    if (typeof value === "string") return { note: value };
    return { ...(value ?? {}), note: value?.note ?? describe(step) };
  }
  const split = async (text) => (await getJSON(`${api}/assistant/plan`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(15000),
  })).tasks;
  const steps = document.createElement("ol");
  steps.className = "ask-steps";
  steps.dataset.noI18n = "";
  const MARK = { pending: "·", running: "…", done: "✓", unchanged: "–", failed: "✗", waiting: "?" };
  // The steps as they run: shown for a request of two or more steps, or when one did not simply work.
  function paintSteps(pad) {
    const show = pad.steps.length > 1 || pad.steps.some((step) => !["pending", "running", "done"].includes(step.status));
    steps.replaceChildren(...(show ? pad.steps.map((step) => {
      const row = document.createElement("li");
      row.dataset.status = step.status;
      row.title = step.why ?? "";
      row.textContent = `${MARK[step.status] ?? ""} ${step.label ?? step.name ?? step.control}`;
      return row;
    }) : []));
    if (show && steps.parentElement !== thread) output.after(steps);
    if (!show) steps.remove();
    follow();
  }
  const crew = createDirector({ reader, operate: operator.operate, resolve, split, act, ask: modelTurn, fallback, onChange: paintSteps });
  let lastRun = null;

  // Warm the local model when the assistant opens, so the first request does not wait ten seconds for it to
  // load and read its instructions. It stays loaded five minutes after use; warming again after four.
  let warmedAt = 0;
  function warm() {
    if (provider !== "local" || local.state !== "ready" || Date.now() - warmedAt < 240000) return;
    warmedAt = Date.now();
    getJSON(`${api}/assistant/local/warm`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ locale: currentLocale() }), signal: AbortSignal.timeout(30000) }).catch(() => { warmedAt = 0; });
  }

  async function ask(text) {
    text = text.trim();
    if (!text || busy) return;
    beginTurn(text);
    busy = true;
    picker.disabled = true;
    try {
      await providerReady;
      const model = Boolean(provider) && (provider !== "local" || local.state === "ready");
      showOrb(`“${text}”`, true);
      bar.classList.add("is-busy");
      const pad = lastRun = await crew.run(text, { model, local: provider === "local" });
      warmedAt = Date.now();
      const reply = pad.reply;
      output.textContent = reply;
      if (steps.isConnected) output.after(steps);
      showEvidence(pad.evidence);
      const did = pad.steps.filter((step) => step.status === "done").map((step) => step.kind === "action" ? `${step.name}${JSON.stringify(step.args ?? {})}` : step.control ?? step.kind);
      history.push({ role: "user", text }, { role: "assistant", text: `${reply}${did.length ? ` [did: ${did.join("; ")}]` : ""}` });
      if (history.length > 16) history.splice(0, history.length - 16);
      showOrb(reply, false);
      if (voiceUsed) await speak(reply);
      setTimeout(() => { if (!listening) orb.hidden = true; }, 4500);
    } catch (error) {
      output.textContent = error.message;
      showOrb(error.message, false);
      setTimeout(() => { if (!listening) orb.hidden = true; }, 4500);
    } finally {
      bar.classList.remove("is-busy");
      picker.disabled = false;
      busy = false;
    }
  }

  // The model agent, for one task nothing else understands: the server's model calls this app's actions,
  // as many as the task needs and in order, and answers from what they returned.
  async function modelTurn(text) {
    output.textContent = "Thinking…";
    const request = (path, body) => getJSON(`${api}${path}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(50000),
    });
    // The Control Finder's best matches go with the task, so the model picks among a few controls and tools.
    const hints = hintsFor(rank(text, { limit: 16 }));
    let data = await request("/assistant", { text, context: { ...context(), hints }, history: history.slice(-8), agent: true, ...(provider ? { provider } : {}) });
    const notes = [], problems = [];
    const prior = new Map();
    const deadline = performance.now() + 90000;
    const usage = { input_tokens: 0, output_tokens: 0, cost_usd: 0 };
    function accumulate(pass) {
      if (!pass.usage) return;
      for (const key of Object.keys(usage)) usage[key] += pass.usage[key] || 0;
    }
    accumulate(data);
    for (let round = 0; data.actions?.length && round < 4 && !data.limit_reached; round++) {
      const receipts = [];
      for (const action of data.actions.slice(0, 8)) {
        let receipt;
        const key = JSON.stringify(action);
        if (prior.has(key)) {
          receipt = { ...prior.get(key), already_executed: true };
        } else {
          try {
            if (!Object.hasOwn(ACTIONS, action.name) || !action.args || typeof action.args !== "object" || Array.isArray(action.args)) {
              throw new Error("This map tool or its arguments are unavailable.");
            }
            const value = await ACTIONS[action.name](action.args, text);
            const note = typeof value === "string" ? value : value?.note;
            const result = typeof value === "object" && value !== null ? value : {};
            receipt = { ...result, ok: result.ok ?? true, note: note ?? describe(action) };
            if (JSON.stringify(receipt).length > 8200) receipt = { ok: true, note: receipt.note?.slice(0, 1000), truncated: true };
            if (receipt.note) notes.push(receipt.note);
            if (action.name !== "read_map_state") prior.set(key, receipt);
          } catch (error) {
            receipt = { ok: false, error: String(error.message).slice(0, 500) };
            problems.push(receipt.error);
          }
        }
        receipts.push(receipt);
      }
      if (!data.continuation || performance.now() >= deadline || receipts.every((item) => item.already_executed)) {
        data = { reply: "", limit_reached: Boolean(data.continuation) };
        break;
      }
      try {
        data = await request("/assistant/continue", { token: data.continuation, results: receipts });
        accumulate(data);
      } catch (error) {
        problems.push(error.message);
        data = { reply: "" };
      }
    }
    meter(usage);
    // Model preambles cannot confirm an action. Prefer the final, grounded answer and fall back to receipts.
    const said = String(data.reply ?? "").replace(/\s*\[did:[\s\S]*$/, "").trim();
    const note = (said && !data.actions?.length && !data.limit_reached ? said :
      [...notes, ...problems, data.limit_reached ? "I reached the action limit for this request." : ""].filter(Boolean).join(" "))
      || "I could not complete that request.";
    return { note, evidence: [...prior.values()], ok: !problems.length || notes.length > 0 };
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    voiceUsed = false;
    // During a live voice session, typing joins that conversation.
    const text = input.value.trim();
    if (!text || busy) return;
    input.value = "";
    const before = output.textContent;
    if (realtime?.sendText(text)) {
      output.textContent = before;
      beginTurn(text);
      return;
    }
    ask(text);
  });

  // The orb says what is heard and answered while the panel is closed; the open panel shows it itself.
  function showOrb(text, thinking) {
    if (!bar.hidden && !listening) { orb.hidden = true; return; }
    orb.hidden = false;
    orb.textContent = text;
    orb.classList.toggle("is-thinking", thinking);
  }

  // --- Speaking --------------------------------------------------------------------------------
  let voice = null;
  function pickVoice() {
    const voices = window.speechSynthesis?.getVoices() ?? [];
    const lang = (navigator.language || "en-US").slice(0, 2);
    voice = voices.find((v) => /Samantha|Google US English|Daniel|Karen|Serena|Aria|Jenny/i.test(v.name) && v.lang.startsWith(lang))
      ?? voices.find((v) => v.lang.startsWith(lang) && v.localService) ?? voices.find((v) => v.lang.startsWith(lang)) ?? null;
  }
  window.speechSynthesis?.addEventListener?.("voiceschanged", pickVoice);
  pickVoice();
  function speak(text) {
    if (!window.speechSynthesis) return Promise.resolve();
    speechSynthesis.cancel();
    return new Promise((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text.replace(/\[.*?\]/g, ""));
      if (voice) utterance.voice = voice;
      utterance.rate = 1.06;
      utterance.onend = utterance.onerror = () => resolve();
      pauseRecognition();
      speechSynthesis.speak(utterance);
    }).finally(resumeRecognition);
  }

  // --- Listening -------------------------------------------------------------------------------
  // The browser's speech recognition (Chrome and Safari send audio to their own speech service).
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null, listening = false, conversation = false, pushing = false, voiceUsed = false, paused = false;
  if (!Recognition) { mic.hidden = true; hint.textContent = "Voice needs Chrome, Edge or Safari"; }

  function start({ continuous }) {
    if (!Recognition || listening) return;
    recognition = new Recognition();
    recognition.lang = navigator.language || "en-US";
    recognition.interimResults = true;
    recognition.continuous = continuous;
    recognition.maxAlternatives = 1;
    let finalText = "";
    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) {
          finalText += ` ${result[0].transcript}`;
          if (conversation) { const said = finalText.trim(); finalText = ""; voiceUsed = true; input.value = said; askOrStop(said); }
        } else interim += result[0].transcript;
      }
      const live = `${finalText} ${interim}`.trim();
      if (live) { input.value = live; showOrb(live, false); }
    };
    recognition.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      output.textContent = event.error === "not-allowed" ? "Microphone access was blocked. Allow it in the address bar to talk to the globe." : `Voice input stopped (${event.error}).`;
      conversation = false;
    };
    recognition.onend = () => {
      listening = false;
      mic.classList.toggle("is-on", conversation);
      // Push to talk: send what was said when Space is released.
      const said = finalText.trim();
      if (!conversation && said) { voiceUsed = true; ask(said); }
      else if (!busy) setTimeout(() => { if (!listening) orb.hidden = true; }, 1500);
      // Hands-free: keep listening (recognition stops itself after a silence).
      if (conversation && !paused) setTimeout(() => start({ continuous: true }), 150);
    };
    recognition.start();
    listening = true;
    mic.classList.add("is-on");
    showOrb(conversation ? "Listening… (say “stop listening” to end)" : "Listening… release Space to send", false);
  }
  function stop() { try { recognition?.stop(); } catch { /* already stopped */ } }
  function pauseRecognition() { if (conversation && listening) { paused = true; try { recognition.abort(); } catch { /* ignore */ } } }
  function resumeRecognition() { if (conversation && paused) { paused = false; setTimeout(() => start({ continuous: true }), 250); } }

  const realtime = createRealtimeVoice({ api, bar: foot, output, context, beforeStart: () => {
    conversation = false;
    pushing = false;
    voiceUsed = false;
    stop();
    speechSynthesis?.cancel();
    orb.hidden = true;
    mic.classList.remove("is-on");
  }, tools: ACTIONS });


  mic.addEventListener("click", () => {
    realtime.stop();
    if (conversation) { conversation = false; stop(); mic.classList.remove("is-on"); orb.hidden = true; return; }
    conversation = true;
    voiceUsed = true;
    start({ continuous: true });
  });

  const inControl = () => document.activeElement?.isContentEditable ||
    document.activeElement?.closest("input, textarea, select, button, summary, [role=button]");
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !bar.hidden) closeBar();
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); openBar(); }
    if (event.code === "Space" && !event.repeat && !event.defaultPrevented && !inControl() && !conversation && !realtime.active && Recognition) {
      event.preventDefault();
      pushing = true;
      speechSynthesis?.cancel();
      start({ continuous: true });
    }
  });
  document.addEventListener("keyup", (event) => {
    if (event.code === "Space" && pushing) { pushing = false; event.preventDefault(); stop(); }
  });

  // Saying "stop listening" ends a hands-free conversation without a round trip.
  function askOrStop(text) {
    if (conversation && /^(stop|stop listening|that's all|thanks,? that's all)\.?$/i.test(text.trim())) { mic.click(); return; }
    return ask(text);
  }

  /** Re-run a saved search (from a shared link) without moving the camera the link already placed. */
  async function restoreFilter({ id, match, minimum, region, region_lat, region_lon }) {
    const camera = earth.viewer.camera;
    const view = { destination: camera.positionWC.clone(), orientation: { heading: camera.heading, pitch: camera.pitch, roll: camera.roll } };
    await findFeatures({ layer: id, match, minimum, region, region_lat, region_lon });
    camera.cancelFlight?.();
    camera.setView(view);
  }

  /** Add actions the command bar and the model can call (military context, drone check, stories, clock). */
  const extend = (more) => Object.assign(ACTIONS, more);
  /** The clock and its timeline are made after the assistant; main.js hands them over for the agents. */
  const attach = (parts) => { clockParts = { ...clockParts, ...parts }; };
  return { ask: askOrStop, open: openBar, actions: ACTIONS, restoreFilter, extend, command, placemarks, attach,
    operate: (step) => operator.operate(step), read: () => reader.read(), get lastRun() { return lastRun; } };
}
