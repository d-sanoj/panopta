// The one search box in the top bar. It finds places, views, layers, aircraft and coordinates as you type,
// offers the places you went to lately when it is empty, and can hand what you typed to the assistant.
// ranked(), readsAsRequest() and readPoint() are pure, so they are tested without a page.

import { needsModel, parseCommand } from "./commands.js";
import { getJSON, isShortPlusCode, placeSearchUrl } from "./net.js";
import { control } from "./controls.js";

const RECENT_KEY = "panopta.recentPlaces";
const MAX_RECENT = 5;
const MAX_ROWS = 8;
const addressQuery = (text) => /^\d+[a-z]?\s+.*[a-z]/i.test(text);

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

/** Whether the words ask for something to be done or answered, rather than name a thing to find. */
export function readsAsRequest(text, catalog = []) {
  const said = text.trim();
  if (/[?？]\s*$/.test(said)) return true;
  const words = said.split(/\s+/);
  if (words.length < 2 || readPoint(said)) return false;
  // "airports", "london cameras": naming layers is a search, and the layer's own row does it.
  const plan = parseCommand(said, catalog, []);
  if (plan.complete && plan.steps.some((step) => step.name !== "set_layers")) return true;
  if (words.length < 3) return /^(show|hide|follow|zoom|fly|compare|rewind)$/i.test(words[0]) || plan.unparsed.some(needsModel);
  return /^(show|hide|follow|find|compare|play|turn|fly|go|take|zoom|rewind|what|what's|how|where|where's|why|who|which|is|are|can|list|count)$/i.test(words[0])
    || plan.unparsed.some(needsModel);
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
  let ask = null; // set by the assistant once it is ready
  let rows = [], active = -1, timer = 0, controller = null;
  let searching = false, runWhenReady = false;

  // --- What each kind of row does -------------------------------------------------------------
  // Continents fly out to a whole-region view; cities to a low oblique 3D view along their bearing.
  function flyToView(view) {
    const lon = view.longitude ?? view.lon, lat = view.latitude ?? view.lat;
    if (view.id) earth.flyTo({ lon, lat, range: 2200, pitch: -28, heading: view.bearing ?? 0, duration: 3 });
    else earth.flyTo({ lon, lat, height: 7.5e6, pitch: -90, duration: 2.5 });
  }

  function flyToPlace(place) {
    const recent = [place, ...readRecent().filter((other) => other.title !== place.title || other.sub !== place.sub)].slice(0, MAX_RECENT);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch { /* storage blocked */ }
    const { lon, lat, zoom } = place;
    earth.flyTo({ lon, lat, range: Math.max(600, 40075016 / 2 ** zoom * 1.4), pitch: zoom > 13 ? -35 : -55, heading: zoom > 13 ? 20 : 0 });
  }

  const viewRow = (view) => ({ kind: "view", title: view.name, hint: "View", run: () => flyToView(view) });
  const placeRow = (place, icon) => ({ kind: "place", icon, title: place.title, sub: place.sub, hint: icon ? "" : "Place", run: () => flyToPlace(place) });
  const askRow = (text) => ({ kind: "ask", title: text, hint: "Ask", run: () => { input.value = ""; ask(text); } });
  const views = () => [...(earth.config.cities ?? []), ...(earth.config.viewpoints ?? [])].filter((view) => view.name);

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
    clearTimeout(timer);
    controller?.abort();
    close();
    input.blur();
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
    show([{ heading: "Recent", rows: recent.map((place) => placeRow(place, "recent")) },
      { heading: "Go to", rows: views().slice(0, recent.length ? 3 : 6).map(viewRow) }], { ready: false });
  }

  function showFound(q, places = [], submitted = false) {
    const found = ranked([...localRows(q), ...places], q).slice(0, MAX_ROWS);
    const request = readsAsRequest(q, layers.catalog);
    // For a name, Ask waits until the places are in: rows must not move under the pointer.
    const address = addressQuery(q);
    const question = ask && !address && (request || !searching) ? [askRow(q)] : [];
    const first = question.length && request;
    const note = searching ? "Searching…" : found.length || q.length < 3 ? ""
      : address ? (submitted ? "No exact address found." : "Press Enter to look up this address.")
      : "No place, layer or flight has that name.";
    show([{ rows: first ? [...question, ...found] : [...found, ...question] }], { note });
  }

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
    showFound(q, places, submitted);
    if (runWhenReady && rows.length) choose(rows[0]);
    runWhenReady = false;
  }

  input.addEventListener("input", () => {
    clearTimeout(timer);
    controller?.abort();
    runWhenReady = false;
    const q = input.value.trim();
    searching = q.length >= 3 && !readPoint(q);
    if (!q) { showStart(); return; }
    showFound(q);
    if (searching) timer = setTimeout(() => searchPlaces(q), 260);
  });
  input.addEventListener("focus", () => { if (input.value.trim()) input.dispatchEvent(new Event("input")); else showStart(); });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const row = rows[Math.max(0, active)];
    const q = input.value.trim();
    if (!q && active < 0) return;
    const request = readsAsRequest(q, layers.catalog);
    const lookUp = addressQuery(q) || (!request && (searching || !row || row.kind === "ask"));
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
    if (event.key === "Escape") { close(); input.blur(); }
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
    onAsk(handler) { ask = handler; },
    /** What is typed now, taken out of the box (the Ask button sends it along). */
    take() { const text = input.value.trim(); input.value = ""; close(); return text; },
  };
}
