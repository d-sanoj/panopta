// The one search box in the top bar. It finds places, views, layers, aircraft and coordinates as you type,
// offers the places you went to lately when it is empty, and can hand what you typed to the assistant. Without an AI
// it is basic search: places by name and one layer's switch (basic.js), and the rest of this file's rows are left out.
// Local names and coordinates take priority. Questions go to the configured assistant, while
// house numbers need an explicit, full address lookup even after suggestions have finished.

import { getJSON, isShortPlusCode, placeSearchUrl, addressQuery } from "./net.js";
import { control } from "./controls.js";
import { createBasic, STATUS } from "./basic.js";

const RECENT_KEY = "panopta.recentPlaces";
const MAX_RECENT = 5;
const MAX_ROWS = 8;
const unified = () => document.body.classList.contains("layout-new");
const basicOpen = () => unified() && document.body.classList.contains("has-ask");
const directRequest = (q) => q.length > 100 || /^(?:show me|please|what|where|how|which|why|when|can you|could you|highlight|compare|isolate|draw|mark|find the)\b/i.test(q);

// Simple line icons, 24 units square.
const ICONS = {
  place: "M12 21s-7-6.1-7-11a7 7 0 0 1 14 0c0 4.9-7 11-7 11z M12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  view: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18",
  layer: "M12 3l9 5-9 5-9-5 9-5z M3 12.5l9 5 9-5 M3 17l9 5 9-5",
  aircraft: "M21 15.5v-2l-7.5-4.5V4a1.5 1.5 0 0 0-3 0v5L3 13.5v2l7.5-2.3V18l-2 1.5V21l3.5-1 3.5 1v-1.5l-2-1.5v-4.8z",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M16 16l4.5 4.5",
  send: "M12 20V5 M5.5 11.5L12 5l6.5 6.5",
  mic: "M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3z M6 11.5a6 6 0 0 0 12 0 M12 17.5V21",
  fresh: "M12 5v14 M5 12h14",
  point: "M12 3v4 M12 17v4 M3 12h4 M17 12h4 M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  recent: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3.5 2",
  ask: "M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z",
};

export function lineIcon(name, size = 18) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor",
    "stroke-width": 1.7, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(key, value);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name] ?? ICONS.place);
  svg.append(path);
  return svg;
}

/** "27.98, 86.92" as { lat, lon }, or null. */
export function readPoint(text) {
  const found = /^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text);
  if (!found) return null;
  const lat = Number(found[1]), lon = Number(found[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

/** Whether a row is named by what was typed: coordinates, a flight's call sign, or a name that is the text or
 * starts with it. A search result that only contains the words somewhere ("Chile" for "quakes in chile") is not. */
export function named(row, query) {
  if (row.kind === "point" || row.kind === "aircraft") return true;
  const q = query.trim().toLowerCase(), name = String(row.title ?? "").toLowerCase();
  return Boolean(q) && (name === q || name.startsWith(q));
}

/** Best matches first: an exact name, then one starting with the words, then a later word that does. */
export function ranked(rows, query) {
  const q = query.trim().toLowerCase();
  const score = ({ kind, title }) => {
    if (kind === "point" || kind === "aircraft") return 5;
    const name = title.toLowerCase();
    return name === q ? 4 : name.startsWith(q) ? 3 : name.split(/[\s(·]+/).some((word) => word.startsWith(q)) ? 2 : 1;
  };
  // Of two equal matches a place comes before a layer: the box is a place search first.
  const weight = (row) => score(row) * 2 - (row.kind === "layer" ? 1 : 0);
  const seen = new Set();
  return rows.map((row, index) => [weight(row), index, row]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(([, , row]) => row)
    .filter((row) => { const key = `${row.kind === "layer"}|${row.title}|${row.sub ?? ""}`; return !seen.has(key) && seen.add(key); });
}

function readRecent() {
  try {
    const saved = JSON.parse(localStorage.getItem(RECENT_KEY));
    return Array.isArray(saved) ? saved.filter((place) => place?.title && Number.isFinite(place.lon) && Number.isFinite(place.lat)).slice(0, MAX_RECENT) : [];
  } catch { return []; }
}

export function createSearch({ earth, layers, air, say, api }) {
  const form = document.querySelector("#search");
  const input = form.querySelector("input");
  const list = document.querySelector("#search-results");
  form.prepend(lineIcon("search"));
  let markAddress;
  let ask = null, hasAI = () => false, refreshAI = () => {}; // set by the assistant; hasAI reads its real state
  let rows = [], active = -1, timer = 0, controller = null;
  let focusing = false;
  let searching = false, runWhenReady = false, arrowed = false; // arrowed: the marked row was picked with the arrow keys

  // --- What each kind of row does -------------------------------------------------------------
  // Continents fly out to a whole-region view; cities to a low oblique 3D view along their bearing.
  function flyToView(view) {
    const lon = view.longitude ?? view.lon, lat = view.latitude ?? view.lat;
    if (view.id) earth.flyTo({ lon, lat, range: 2200, pitch: -28, heading: view.bearing ?? 0, duration: 3 });
    else earth.flyTo({ lon, lat, height: 7.5e6, pitch: -90, duration: 2.5 });
  }

  function flyToPlace(place) {
    const recent = [place, ...readRecent().filter((other) => other.title !== place.title || other.sub !== place.sub)].slice(0, MAX_RECENT);
    try { if (!place.address) localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch { /* storage blocked */ }
    const { lon, lat, zoom } = place;
    if (place.address) markAddress?.({ name: place.title, subtitle: place.sub, lat, lon, kind: "address" });
    earth.flyTo({ lon, lat, range: place.address ? 220 : Math.max(600, 40075016 / 2 ** zoom * 1.4), pitch: place.address ? -72 : zoom > 13 ? -35 : -55, heading: zoom > 13 ? 20 : 0 });
  }

  const viewRow = (view) => ({ kind: "view", title: view.name, hint: "View", run: () => flyToView(view) });
  const placeRow = (place, icon) => ({ kind: "place", icon, title: place.title, sub: place.sub, hint: icon ? "" : "Place", run: () => flyToPlace(place) });
  const askRow = (text) => ({ kind: "ask", title: text, hint: "Ask", run: () => { input.value = ""; ask(text); } });
  const views = () => [...(earth.config.cities ?? []), ...(earth.config.viewpoints ?? [])].filter((view) => view.name);

  const basic = createBasic({
    lookUp: (text, { submitted, signal }) => getJSON(`${api}/basic/search?${new URLSearchParams({ q: text.slice(0, 100), submitted })}`, { signal }),
    layerOf: (id) => layers.state(id), setLayer: (id, on) => layers.setLayer(id, on), flyToPlace });

  function localRows(q) {
    const out = [], lower = q.toLowerCase();
    const point = readPoint(q);
    if (point) out.push({ kind: "point", title: `${point.lat}, ${point.lon}`, hint: "Point", run: () => earth.flyTo({ ...point, height: 4000, pitch: -50 }) });
    const plane = q.length >= 3 ? air.findByCallSign(q) : null;
    if (plane) out.push({ kind: "aircraft", title: plane.feature.properties.title, sub: "Flight view", hint: "Aircraft", run: () => air.follow(plane.layerId, plane.feature, "chase") });
    const found = layers.catalog.filter((layer) => layer.mode !== "reference" && layer.name.toLowerCase().includes(lower));
    out.push(...ranked(found.map((layer) => ({ kind: "layer", title: layer.name, layer })), q).slice(0, 4).map(({ layer }) => {
      const on = layers.state(layer.id).selected;
      return { kind: "layer", title: layer.name, hint: on ? "Turn off" : "Turn on",
        run: () => { layers.setLayer(layer.id, !on); say(`${layer.name} ${on ? "off" : "on"}.`); } };
    }));
    out.push(...views().filter((view) => view.name.toLowerCase().includes(lower)).map(viewRow));
    return out;
  }

  // --- The list -------------------------------------------------------------------------------
  const isOpen = () => !list.hidden;
  function close() {
    clearTimeout(timer);
    controller?.abort();
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    setActive(-1);
  }

  function setActive(index) {
    active = index;
    const options = [...list.querySelectorAll("button[role=option]")];
    options.forEach((option, i) => { option.classList.toggle("is-active", i === index); option.setAttribute("aria-selected", String(i === index)); });
    if (options[index]) { input.setAttribute("aria-activedescendant", options[index].id); options[index].scrollIntoView({ block: "nearest" }); }
    else input.removeAttribute("aria-activedescendant");
  }

  function choose(row) {
    runWhenReady = false;
    close();
    input.blur();
    if (unified()) input.value = "";
    row.run();
  }

  function make(tag, className, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...children.filter(Boolean));
    return node;
  }

  /** `groups`: [{ heading, rows }]. The first row is ready for Enter only when something was typed. */
  function show(groups, { note = "", ready = true } = {}) {
    const kept = isOpen() && active > 0 ? rows[active]?.title : null; // a row picked with the arrows stays picked
    rows = groups.flatMap((group) => group.rows);
    let index = 0;
    list.replaceChildren(...groups.filter((group) => group.rows.length).flatMap((group) => [
      group.heading ? make("li", "search-heading", group.heading) : null,
      ...group.rows.map((row) => {
        const button = control("search.result", make("button", `is-${row.kind}`, make("span", "search-icon", lineIcon(row.icon ?? row.kind)),
          make("span", "search-text", make("span", "search-title", row.title), row.sub ? make("small", "", row.sub) : null),
          row.hint ? make("span", "search-hint", row.hint) : null));
        Object.assign(button, { type: "button", id: `search-option-${index++}`, tabIndex: -1, onclick: () => choose(row) });
        button.setAttribute("role", "option");
        const item = make("li", "", button);
        item.setAttribute("role", "presentation");
        return item;
      })]).filter(Boolean), ...(note ? [make("li", "search-note", note)] : []));
    list.hidden = !rows.length && !note;
    input.setAttribute("aria-expanded", String(!list.hidden));
    const again = kept ? rows.findIndex((row) => row.title === kept) : -1;
    setActive(again >= 0 ? again : ready && rows.length ? 0 : -1);
  }

  function showStart() {
    const recent = readRecent();
    if (!hasAI()) {
      show([{ heading: "Recent", rows: recent.map((place) => placeRow(place, "recent")) }], { note: STATUS, ready: false });
      return;
    }
    show([{ heading: "Recent", rows: recent.map((place) => placeRow(place, "recent")) },
      { heading: "Go to", rows: views().slice(0, recent.length ? 3 : 6).map(viewRow) }], { ready: false });
  }

  function showFound(q, places = []) {
    const found = ranked([...localRows(q), ...places], q).slice(0, MAX_ROWS);
    // Ask waits until the places are in, so rows do not move under the pointer. Then it comes first unless a
    // row is named by what was typed: "Paris" flies, "quakes in chile" and "efiel tower" go to the assistant.
    const question = ask && !searching ? [askRow(q)] : [];
    const first = question.length && !found.some((row) => named(row, q));
    const note = searching ? "Searching…" : found.length || q.length < 3 ? ""
      : "No place, layer or flight has that name.";
    show([{ rows: first ? [...question, ...found] : [...found, ...question] }], { note });
  }

  // A house number needs the submitted geocoder query. Never send a miss to a model
  // or treat the first result in another town as a confirmed address.
  async function addressLookup(q) {
    clearTimeout(timer);
    controller?.abort();
    if (q.length > 100) {
      show([], { note: "Shorten the address to 100 characters. Leave out the apartment number." });
      return;
    }
    const mine = controller = new AbortController();
    show([], { note: "Checking the house number and street…" });
    try {
      const data = await getJSON(placeSearchUrl(api, q), { signal: mine.signal });
      if (mine.signal.aborted || input.value.trim() !== q) return;
      const matches = (Array.isArray(data) ? data : data.features ?? []).filter(f =>
        f.geometry?.type === "Point" && f.properties?.["House number"] && f.properties.Street);
      const choices = matches.map(({ properties: p, geometry }) => placeRow({
        title: p.title, sub: p.subtitle, lon: geometry.coordinates[0], lat: geometry.coordinates[1], zoom: 18, address: true,
      }));
      if (choices.length === 1 && matches[0].properties["Locality verified"]) {
        choose(choices[0]);
        say("Located " + choices[0].title + " · " + choices[0].sub);
        return;
      }
      offered = q;
      show([{ rows: choices }], { ready: false, note: choices.length ? "Confirm the city and street before flying." : addressMiss });
    } catch (error) {
      if (!mine.signal.aborted) show([], { note: error.status === 404 ? addressMiss : error.message });
    }
  }
  const addressMiss = "No matching house number. Check the street, city and postal code, or try coordinates.";

  async function searchPlaces(q, { submitted = false } = {}) {
    controller?.abort();
    const mine = controller = new AbortController();
    let places = [];
    try {
      const reference = isShortPlusCode(q) ? earth.center() : null;
      const data = await getJSON(placeSearchUrl(api, q, reference, { suggest: !submitted }), { signal: mine.signal });
      places = (Array.isArray(data) ? data : data.features ?? []).filter((feature) => feature?.geometry?.type === "Point").map((feature) => placeRow({
        title: feature.properties.title, sub: feature.properties.subtitle,
        lon: feature.geometry.coordinates[0], lat: feature.geometry.coordinates[1], zoom: Number(feature.properties.Zoom) || 12,
      }));
    } catch { /* no place matched, or the search is down: layers and call signs still show */ }
    if (controller !== mine || mine.signal.aborted || input.value.trim() !== q) return;
    searching = false;
    showFound(q, places);
    if (runWhenReady && rows.length) choose(rows[0]);
    runWhenReady = false;
  }

  // Basic search: the server says what the text names, and Enter acts only on one exact match or the row chosen.
  async function searchBasic(q, submitted = false) {
    controller?.abort();
    const mine = controller = new AbortController();
    if (submitted) show([{ rows }], { note: "Searching…" });
    const found = await basic.search(q, { submitted, signal: mine.signal }).catch(() => null);
    if (!found || controller !== mine || mine.signal.aborted || input.value.trim() !== q) return;
    const finish = (row) => ({ ...row, run: () => say(row.run()) });
    if (submitted && found.pick) { choose(finish(found.pick)); return; }
    offered = submitted ? q : null;
    show([{ rows: found.rows.map(finish) }], { note: [found.note, STATUS].filter(Boolean).join(" · "), ready: submitted });
  }
  let offered = null; // the text whose choices are on screen after Enter, so a second Enter takes the marked one

  input.addEventListener("input", () => {
    clearTimeout(timer);
    controller?.abort();
    runWhenReady = false;
    const q = input.value.trim();
    offered = null;
    arrowed = false;
    if (addressQuery(q)) {
      searching = false;
      show([], { note: "Add a city or postal code, then press Enter to find the building." });
      return;
    }
    if (hasAI() && directRequest(q)) {
      searching = false;
      show([{ rows: [askRow(q)] }]);
      return;
    }
    if (!q) { showStart(); return; }
    if (!hasAI()) {
      searching = false;
      show([], { ready: false });
      if (q.length >= 2) timer = setTimeout(() => searchBasic(q), 200);
      return;
    }
    searching = q.length >= 3 && !readPoint(q);
    showFound(q);
    if (searching) timer = setTimeout(() => searchPlaces(q), 260);
  });
  input.addEventListener("focus", () => { refreshAI(); });
  input.addEventListener("focus", () => { if (focusing) return; if (input.value.trim()) input.dispatchEvent(new Event("input")); else showStart(); });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const row = rows[Math.max(0, active)];
    const q = input.value.trim();
    if (!q && active < 0) return;
    if (addressQuery(q)) {
      if (offered === q && active >= 0 && arrowed) choose(rows[active]);
      else void addressLookup(q);
      return;
    }
    if (hasAI() && directRequest(q) && !arrowed) { choose(askRow(q)); return; }
    if (!hasAI() && basicOpen() && q && !arrowed) {
      clearTimeout(timer);
      close();
      ask?.(q);
      return;
    }
    if (!hasAI()) {
      clearTimeout(timer);
      if (active >= 0 && rows[active] && (offered === q || arrowed || !q)) choose(rows[active]);
      else if (q.length >= 2) void searchBasic(q, true);
      return;
    }
    // Enter with nothing picked waits for the full place search,
    // then takes the first row: a named match, or the assistant.
    const lookUp = searching || !row || (row.kind === "ask" && row.title !== q) || (row.kind !== "ask" && !named(row, q));
    if (q.length >= 3 && !readPoint(q) && lookUp && active <= 0) {
      clearTimeout(timer);
      runWhenReady = true;
      searching = true;
      showFound(q);
      searchPlaces(q, { submitted: true });
      return;
    }
    if (row) choose(row);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { if (isOpen()) event.preventDefault(); close(); input.blur(); }
    arrowed = (event.key === "ArrowDown" || event.key === "ArrowUp") && rows.length > 0 || (arrowed && event.key === "Enter");
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && rows.length) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive(active < 0 ? (step > 0 ? 0 : rows.length - 1) : (active + step + rows.length) % rows.length);
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) { event.preventDefault(); input.focus(); }
  });
  document.addEventListener("pointerdown", (event) => { if (!form.contains(event.target)) close(); });

  return {
    focusComposer() { focusing = true; input.focus(); focusing = false; close(); },
    onAsk(handler, { ready = () => false, refresh = () => {}, mark } = {}) {
      ask = handler;
      hasAI = ready;
      refreshAI = refresh;
      markAddress = mark;
    },
    basic,
    /** What is typed now, taken out of the box (the Ask button sends it along). */
    take() { const text = input.value.trim(); input.value = ""; close(); return text; },
  };
}
