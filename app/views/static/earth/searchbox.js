// The one search box in the top bar. It finds places, layers to switch, aircraft by call sign and coordinates as you
// type (basic.js and the server's /basic/search), and offers the places you went to lately when it is empty. No model
// reads the text. A house number needs an explicit, full address lookup even after suggestions have finished.

import { getJSON, isShortPlusCode, placeSearchUrl, addressQuery, addressSource } from "./net.js";
import { control } from "./controls.js";
import { ADDRESS_NOTES, createBasic, STATUS } from "./basic.js";

const RECENT_KEY = "panopta.recentPlaces";
const MAX_RECENT = 5;

// Simple line icons, 24 units square.
const ICONS = {
  place: "M12 21s-7-6.1-7-11a7 7 0 0 1 14 0c0 4.9-7 11-7 11z M12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  view: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18",
  layer: "M12 3l9 5-9 5-9-5 9-5z M3 12.5l9 5 9-5 M3 17l9 5 9-5",
  aircraft: "M21 15.5v-2l-7.5-4.5V4a1.5 1.5 0 0 0-3 0v5L3 13.5v2l7.5-2.3V18l-2 1.5V21l3.5-1 3.5 1v-1.5l-2-1.5v-4.8z",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M16 16l4.5 4.5",
  recent: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3.5 2",
};

function lineIcon(name, size = 18) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor",
    "stroke-width": 1.7, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(key, value);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name] ?? ICONS.place);
  svg.append(path);
  return svg;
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
  let visit = (place, flight) => earth.flyTo(flight);
  let rows = [], active = -1, timer = 0, controller = null;
  let arrowed = false; // arrowed: the marked row was picked with the arrow keys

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
    visit({ name: place.title, subtitle: place.sub, lat, lon, kind: place.address ? "address" : place.what }, { lon, lat, range: place.address ? 220 : Math.max(600, 40075016 / 2 ** zoom * 1.4), pitch: place.address ? -72 : zoom > 13 ? -35 : -55, heading: zoom > 13 ? 20 : 0 });
  }

  const viewRow = (view) => ({ kind: "view", title: view.name, hint: "View", run: () => flyToView(view) });
  const placeRow = (place, icon) => ({ kind: "place", icon, title: place.title, sub: place.sub, hint: icon ? "" : "Place", run: () => flyToPlace(place) });
  const views = () => [...(earth.config.cities ?? []), ...(earth.config.viewpoints ?? [])].filter((view) => view.name);

  const basic = createBasic({
    // A short Plus code means a spot near the view, so it is looked up from there.
    lookUp: async (text, { submitted, signal }) => {
      if (!isShortPlusCode(text)) {
        const params = new URLSearchParams({ q: text.slice(0, 100), submitted });
        const { lat, lon } = earth.center();
        // An address without a city is looked for near the view first.
        if (submitted) params.set("near", `${lat.toFixed(4)},${lon.toFixed(4)}`);
        return getJSON(`${api}/basic/search?${params}`, { signal });
      }
      const data = await getJSON(placeSearchUrl(api, text, earth.center(), { suggest: !submitted }), { signal });
      const places = Array.isArray(data) ? data : data.features ?? [];
      return { places, exact: places.length === 1 ? 0 : null };
    },
    layerOf: (id) => layers.state(id), setLayer: (id, on) => layers.setLayer(id, on), flyToPlace });

  /** The aircraft in the air with this call sign, registration or address, as a row. */
  function aircraftRow(q) {
    const plane = q.length >= 3 ? air.findByCallSign(q) : null;
    return plane && { kind: "aircraft", title: plane.feature.properties.title, sub: "Flight view", hint: "Aircraft", run: () => air.follow(plane.layerId, plane.feature, "chase") };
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
    close();
    input.blur();
    input.value = "";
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
      { heading: "Go to", rows: views().slice(0, recent.length ? 3 : 6).map(viewRow) }], { note: STATUS, ready: false });
  }

  // A house number needs the submitted geocoder query. Never treat the first result in
  // another town as a confirmed address.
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
      // The view is where the person most likely means: the geocoders look there first.
      const data = await getJSON(placeSearchUrl(api, q, earth.center()), { signal: mine.signal });
      if (mine.signal.aborted || input.value.trim() !== q) return;
      const matches = (Array.isArray(data) ? data : data.features ?? []).filter(f =>
        f.geometry?.type === "Point" && f.properties?.["House number"] && f.properties.Street);
      const choices = matches.map(({ properties: p, geometry }) => placeRow({
        title: p.title, sub: [p.subtitle, addressSource(p)].filter(Boolean).join(" · "), lon: geometry.coordinates[0], lat: geometry.coordinates[1], zoom: 18, address: true,
      }));
      if (choices.length === 1 && matches[0].properties["Locality verified"]) {
        choose(choices[0]);
        say("Located " + choices[0].title + " · " + choices[0].sub);
        return;
      }
      offered = q;
      show([{ rows: choices }], { ready: false, note: choices.length ? ADDRESS_NOTES.found : addressMiss });
    } catch (error) {
      if (!mine.signal.aborted) show([], { note: error.status === 404 ? addressMiss : error.message });
    }
  }
  const addressMiss = "No matching house number. Check the street, city and postal code, or try coordinates.";

  // The server says what the text names, and Enter acts only on one exact match or the row chosen.
  async function searchFor(q, submitted = false) {
    controller?.abort();
    const mine = controller = new AbortController();
    if (submitted) show([{ rows }], { note: "Searching…" });
    const found = await basic.search(q, { submitted, signal: mine.signal }).catch(() => null);
    if (!found || controller !== mine || mine.signal.aborted || input.value.trim() !== q) return;
    const finish = (row) => ({ ...row, run: () => say(row.run()) });
    const plane = aircraftRow(q);
    if (submitted && (plane || found.pick)) { choose(plane ?? finish(found.pick)); return; }
    offered = submitted ? q : null;
    show([{ rows: [...(plane ? [plane] : []), ...found.rows.map(finish)] }], { note: (!plane && found.note) || STATUS, ready: submitted });
  }
  let offered = null; // the text whose choices are on screen after Enter, so a second Enter takes the marked one

  input.addEventListener("input", () => {
    clearTimeout(timer);
    controller?.abort();
    const q = input.value.trim();
    offered = null;
    arrowed = false;
    if (addressQuery(q)) {
      show([], { note: "Add a city or postal code, then press Enter to find the building." });
      return;
    }
    if (!q) { showStart(); return; }
    show([], { ready: false });
    if (q.length >= 2) timer = setTimeout(() => searchFor(q), 200);
  });
  input.addEventListener("focus", () => { if (input.value.trim()) input.dispatchEvent(new Event("input")); else showStart(); });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const q = input.value.trim();
    if (!q && active < 0) return;
    if (addressQuery(q)) {
      if (offered === q && active >= 0 && arrowed) choose(rows[active]);
      else void addressLookup(q);
      return;
    }
    clearTimeout(timer);
    if (active >= 0 && rows[active] && (offered === q || arrowed || !q)) choose(rows[active]);
    else if (q.length >= 2) void searchFor(q, true);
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
    const chord = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k";
    if (chord || (event.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName))) { event.preventDefault(); input.focus(); }
  });
  document.addEventListener("pointerdown", (event) => { if (!form.contains(event.target)) close(); });

  return {
    /** `visit(place, flight)` marks a chosen place and goes there; `flight` is the view for one without a shape. */
    onPlace(go) { visit = go; },
    basic,
  };
}
