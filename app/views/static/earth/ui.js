// The app shell: a left icon rail opens one drawer at a time (layer groups, globe, imagery time
// machine, director, keys); a search box flies to places, aircraft and layers; a status bar shows
// where the camera is; toasts report what happened.

import { hasArchiveDate } from "./layermodel.js";
import { DENSITY_NAMES, DENSITY_STOPS } from "./tactical.js";
import { Cesium, BASEMAPS, isStreetBasemap } from "./scene.js";
import { GROUPS } from "./layers.js";
import { OPTICS } from "./optics.js";
import { distanceKm, getJSON, isShortPlusCode, placeSearchUrl } from "./net.js";
import { createWorkflows } from "./workflows.js";

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

// --- Toasts ------------------------------------------------------------------------------------
const toastBox = document.querySelector("#toasts");
export function say(message, { ttl = 4200 } = {}) {
  if (!message) return;
  const node = el("p", { class: "toast", role: "status" }, message);
  toastBox.append(node);
  while (toastBox.children.length > 3) toastBox.firstElementChild.remove();
  setTimeout(() => { node.classList.add("is-out"); setTimeout(() => node.remove(), 400); }, ttl);
}

const ICONS = {
  active: "◈", navigate: "➤", globe: "◐", imagery: "⧗", director: "✎", keys: "⚿", library: "▤", context: "⌖",
};

export function createUI(app) {
  const { earth, layers, air, buildings, optics, timemachine, director, nav, api, weather, traffic, sky, sdr, inspect, stories, tactical, smart, imports, clock: worldClock } = app;
  const rail = document.querySelector("#rail");
  const drawer = document.querySelector("#drawer");
  const drawerTitle = drawer.querySelector(".drawer-title");
  const drawerBody = drawer.querySelector(".drawer-body");
  document.querySelector("#share-view").addEventListener("click", director.copyLink);
  let open = null;
  const workflows = createWorkflows({ api, earth, layers, inspect });

  // --- Rail ------------------------------------------------------------------------------------
  const sections = [
    { id: "active", name: "On the map", icon: ICONS.active, render: renderActive },
    { id: "context", name: "View context", icon: ICONS.context, render: renderContext },
    ...GROUPS.map((group) => ({ id: group.id, name: group.name, icon: group.icon, render: () => renderGroup(group) })),
    { id: "sep" },
    { id: "navigate", name: "Directions", icon: ICONS.navigate, render: () => nav.panel },
    { id: "globe", name: "Globe & 3D", icon: ICONS.globe, render: renderGlobe },
    { id: "imagery", name: "Imagery time machine", icon: ICONS.imagery, render: () => { timemachine.open(); return timemachine.panel; } },
    { id: "library", name: "Data Library", icon: ICONS.library, render: renderLibrary },
    { id: "workflows", name: "Analysis workflows", icon: "≡", render: workflows.open },
    { id: "director", name: "Director", icon: ICONS.director, render: () => director.panel },
    { id: "stories", name: "Stories", icon: "▱", render: () => stories.panel },
    { id: "keys", name: "API keys", icon: ICONS.keys, render: renderKeys },
  ];

  for (const section of sections) {
    if (section.id === "sep") { rail.append(el("hr")); continue; }
    const badge = el("span", { class: "rail-badge", hidden: true });
    const button = el("button", { type: "button", class: "rail-button", "data-id": section.id, "aria-label": section.name, title: section.name, "aria-expanded": "false",
      onclick: () => toggle(section.id) }, el("span", { class: "rail-icon", "aria-hidden": "true" }, section.icon), badge);
    section.button = button;
    section.badge = badge;
    rail.append(button);
  }

  function toggle(id) {
    if (open === id) { close(); return; }
    open = id;
    for (const section of sections) section.button?.setAttribute("aria-expanded", String(section.id === id));
    const section = sections.find((item) => item.id === id);
    drawerTitle.textContent = section.name;
    drawer.hidden = false;
    document.body.classList.add("has-drawer");
    paint();
  }

  function close() {
    open = null;
    drawer.hidden = true;
    document.body.classList.remove("has-drawer");
    for (const section of sections) section.button?.setAttribute("aria-expanded", "false");
  }
  drawer.querySelector(".drawer-close").addEventListener("click", close);

  function paint() {
    if (!open) return;
    const section = sections.find((item) => item.id === open);
    const scroll = drawerBody.scrollTop;
    const node = section.render();
    if (node && drawerBody.firstElementChild !== node) drawerBody.replaceChildren(node);
    drawerBody.scrollTop = scroll;
  }

  // --- Layer rows ------------------------------------------------------------------------------
  function chip(st) {
    const { layer } = st;
    if (layer.mode === "reference") {
      const needsKey = /add ([A-Z0-9_]+) to \.env/.exec(layer.access ?? "");
      if (needsKey) return el("button", { type: "button", class: "chip is-key", title: `Add ${needsKey[1]} to .env`, onclick: () => toggle("keys") }, "needs key");
      return el("span", { class: "chip is-muted", title: layer.access }, /not built/.test(layer.access) ? "planned" : "info");
    }
    if (!st.selected) return null;
    // A layer Smart layers turned on says so; clicking the chip keeps it on for the session.
    const auto = smart?.owns(layer.id) ? el("button", { type: "button", class: "chip is-auto", title: "Turned on by Smart layers for this view. Click to keep it on.",
      onclick: () => smart.pin(layer.id) }, "auto") : null;
    const label = {
      loading: "loading…", updating: st.count?.toLocaleString() ?? "…", zoom: "zoom in", error: "error", stale: `${st.count?.toLocaleString() ?? 0} · old`,
      ok: st.count === null ? "on" : st.count.toLocaleString(),
    }[st.status] ?? "";
    const status = el("span", { class: `chip is-${st.status}`, title: st.error || st.note || "" }, label);
    return auto ? el("span", { class: "chips" }, auto, status) : status;
  }

  // Your own files: an Import button, a row per file (show or hide, fly to, remove), and a drop hint.
  function importBox() {
    if (!imports) return null;
    const picker = el("input", { type: "file", accept: ".geojson,.json,.kml,.kmz,.gpx,.csv,.parquet,.zip", multiple: true, hidden: true,
      onchange: () => { const chosen = [...picker.files]; picker.value = ""; if (chosen.length) imports.add(chosen); } });
    const rows = imports.files.map((file) => el("li", { class: `layer${file.shown ? " is-on" : ""}`, style: `--tint:${file.color}` },
      el("label", { class: "layer-main" },
        el("input", { type: "checkbox", checked: file.shown, onchange: () => imports.toggle(file.id), "aria-label": `Show ${file.name}` }),
        el("span", { class: "layer-swatch", "aria-hidden": "true" }), el("span", { class: "layer-name", title: file.name }, file.name)),
      el("span", { class: "chips" },
        el("button", { type: "button", class: "chip", title: "Fly to this file", onclick: () => imports.fly(file.id) }, `${file.count.toLocaleString()} · go`),
        el("button", { type: "button", class: "chip", title: "Remove from the globe", "aria-label": `Remove ${file.name}`, onclick: () => imports.remove(file.id) }, "×"))));
    return el("div", { class: "import-box" },
      el("div", { class: "drawer-tools" },
        el("span", {}, "Your files"),
        el("button", { type: "button", class: "button is-quiet", onclick: () => picker.click() }, "Import…")),
      picker,
      rows.length ? el("ul", { class: "layers" }, ...rows)
        : el("p", { class: "drawer-note" }, "GeoJSON, GPX, KML or KMZ. Pick a file or drop it on the globe; it stays in this browser. A NOAA AccessAIS extract (CSV, Parquet or its zip) plays as a ship replay, read by this server."));
  }

  function smartSwitch() {
    if (!smart) return null;
    const input = el("input", { type: "checkbox", checked: smart.enabled, onchange: (event) => smart.setEnabled(event.target.checked) });
    const owned = smart.owned.length;
    return el("div", { class: "smart-switch" },
      el("label", { class: "layer-main" }, input, el("span", { class: "layer-name" }, "Smart layers")),
      el("p", { class: "drawer-note" }, smart.enabled
        ? `Turns live layers on and off as you zoom. ${smart.bandName ? `${smart.bandName} view` : ""}${owned ? ` · ${owned} on automatically` : ""}. A layer you switch yourself stays as you left it.`
        : "Turn live layers on and off as you zoom: flights and satellites from space, radar and rail over a region, transit and cameras over a city."));
  }

  function row(st) {
    const { layer } = st;
    const reference = layer.mode === "reference";
    const input = el("input", { type: "checkbox", checked: st.selected, disabled: reference, "aria-describedby": `d-${layer.id}`,
      onchange: (event) => { layers.setLayer(layer.id, event.target.checked); } });
    return el("li", { class: `layer${st.selected ? " is-on" : ""}${reference ? " is-reference" : ""}`, style: `--tint:${layer.color || "#7be5fb"}` },
      el("label", { class: "layer-main" }, input, el("span", { class: "layer-swatch", "aria-hidden": "true" }), el("span", { class: "layer-name" }, layer.name)),
      chip(st),
      el("details", { class: "layer-more" }, el("summary", { "aria-label": `About ${layer.name}` }, "i"),
        el("div", { class: "layer-about", id: `d-${layer.id}` },
          el("p", {}, layer.description),
          el("p", { class: "layer-meta" }, `${layer.coverage ?? ""}${layer.access ? ` · ${layer.access}` : ""}`),
          el("p", { class: "layer-sources" }, ...(layer.sources ?? []).flatMap((source, index) => [index ? " · " : "", el("a", { href: source.url, target: "_blank", rel: "noopener noreferrer" }, source.name)])),
          st.error ? el("p", { class: "layer-error" }, st.error) : null)));
  }

  const watchSource = el("select", { "aria-label": "Space watch source" },
    ...[["scout", "NASA Scout · unconfirmed objects"], ["sentry", "NASA Sentry · impact monitoring"],
      ["esa", "ESA NEOCC · impact monitoring"], ["decays", "CelesTrak · orbital decays"]]
      .map(([value, name]) => el("option", { value }, name)));
  const watchContent = el("div", { "aria-live": "polite" });
  let watchRequest;
  let watchLoaded;
  const watchPanel = el("details", { class: "reference" }, el("summary", {}, "Near-Earth watchlists"),
    watchSource, watchContent);
  async function loadSpaceWatch() {
    const source = watchSource.value;
    if (!watchPanel.open || source === watchLoaded) return;
    watchRequest?.abort();
    const controller = new AbortController();
    watchRequest = controller;
    watchContent.replaceChildren(el("p", { class: "drawer-note" }, "Loading watchlist…"));
    try {
      const data = await getJSON(`${api}/space/watch/${source}`, { signal: controller.signal });
      if (watchRequest !== controller) return;
      watchLoaded = source;
      watchContent.replaceChildren(el("div", {},
        el("p", { class: "drawer-note" }, data.note),
        el("ul", { class: "layers" }, ...data.rows.map((row) => el("li", { class: "layer" },
          el("a", { href: row.url, target: "_blank", rel: "noopener noreferrer" }, row.name),
          el("span", { class: "layer-meta" }, row.detail)))),
        data.rows.length ? null : el("p", { class: "drawer-note" }, "No entries from this source."),
        el("a", { href: data.url, target: "_blank", rel: "noopener noreferrer" }, data.title)));
    } catch (error) {
      if (watchRequest === controller && error.name !== "AbortError") {
        watchContent.replaceChildren(el("p", { class: "layer-error" }, error.message));
      }
    }
  }
  watchPanel.addEventListener("toggle", loadSpaceWatch);
  watchSource.addEventListener("change", () => { watchLoaded = null; void loadSpaceWatch(); });

  function renderGroup(group) {
    const states = layers.inGroup(group.id).map((layer) => layers.state(layer.id));
    const usable = states.filter((st) => st.layer.mode !== "reference");
    const reference = states.filter((st) => st.layer.mode === "reference");
    const onCount = usable.filter((st) => st.selected).length;
    // Weather and Transport carry their animations above the layer list.
    const motion = group.id === "weather" ? weather?.panel : group.id === "ground" ? traffic?.panel : group.id === "air" ? sky?.panel : null;
    return el("div", {},
      motion,
      group.id === "cameras" ? streetViewControls() : null,
      group.id === "air" ? sdr?.panel : null,
      group.id === "air" ? watchPanel : null,
      usable.some((st) => st.selected && hasArchiveDate(st.layer)) ? el("label", { class: "drawer-tools" },
        el("span", {}, "Archive date (UTC)"),
        el("input", { type: "date", value: layers.archiveDay ?? "", max: new Date().toISOString().slice(0, 10),
          "aria-label": "Archive date (UTC)", onchange: (event) => layers.setArchiveDay(event.target.value || null) })) : null,
      el("div", { class: "drawer-tools" },
        el("span", { class: "drawer-count" }, `${onCount} of ${usable.length} on`),
        onCount < usable.length ? el("button", { type: "button", class: "link",
          onclick: () => { layers.setLayers(usable.map((st) => st.layer.id), true); paint(); } }, "Turn all on") : null,
        onCount ? el("button", { type: "button", class: "link",
          onclick: () => { layers.setLayers(usable.map((st) => st.layer.id), false); paint(); } }, "Turn all off") : null),
      el("ul", { class: "layers" }, ...usable.map(row)),
      reference.length ? el("details", { class: "reference" }, el("summary", {}, `More sources (${reference.length}): keys, licences and plans`),
        el("ul", { class: "layers" }, ...reference.map(row))) : null);
  }

  // Street View costs nothing here: keyless it is a Google Maps link; with GOOGLE_STREET_VIEW_EMBED_KEY it
  // opens in the info panel through the free Maps Embed API, after you allow Google (it sees your address
  // and sets its own cookies). With GOOGLE_MAPS_API_KEY the server first finds the nearest panorama
  // through Google's free metadata lookup, so the view lands on a real street.
  const GOOGLE_CONSENT = "panopta.consent.google";
  function streetViewControls() {
    const key = earth.config.street_view_browser_key;
    const note = el("p", { class: "drawer-note" });
    const here = () => {
      const { lat, lon } = earth.center();
      const heading = Math.round(Cesium.Math.toDegrees(earth.viewer.camera.heading));
      return { lat, lon, heading: heading > 180 ? heading - 360 : heading };
    };
    const mapsLink = ({ lat, lon, heading }, pano) => `https://www.google.com/maps/@?${new URLSearchParams({ api: "1", map_action: "pano",
      heading: String((heading + 360) % 360), ...(pano ? { pano } : { viewpoint: `${lat.toFixed(6)},${lon.toFixed(6)}` }) })}`;
    async function open() {
      const view = here();
      note.textContent = "Looking for the nearest panorama…";
      let found = null;
      try {
        found = await getJSON(`${api}/streetview/nearest?lat=${view.lat.toFixed(6)}&lon=${view.lon.toFixed(6)}`);
      } catch (error) {
        // 503: no server key, so open at the point and let Google pick. 404: nothing nearby.
        if (error.status === 404) { note.textContent = error.message; return; }
        if (error.status !== 503) { note.textContent = `${error.message} Opening at the map center instead.`; }
      }
      const params = new URLSearchParams({ key, heading: String(view.heading),
        ...(found ? { pano: found.pano_id } : { location: `${view.lat.toFixed(6)},${view.lon.toFixed(6)}` }) });
      const point = found ? [found.lon, found.lat] : [view.lon, view.lat];
      inspect({ id: "google-street-view", name: "Google Street View", color: "#7be5fb",
        sources: [{ name: "Google Street View", url: "https://www.google.com/streetview/" }] }, {
        geometry: { type: "Point", coordinates: point },
        properties: { title: "Google Street View", subtitle: found ? `${found.distance_m} m from the map center` : "Panorama near the map center",
          "Media type": "Street-level panorama", "Captured": found?.date ?? null, "Imagery": found?.copyright ?? null,
          "Live embed": `https://www.google.com/maps/embed/v1/streetview?${params}`, url: found?.link ?? mapsLink(view) },
      });
      if (!note.textContent.endsWith("instead.")) note.textContent = "";
    }
    const consentRow = el("div", { class: "drawer-tools street-view-actions", hidden: true },
      el("button", { type: "button", class: "button", onclick: () => { localStorage.setItem(GOOGLE_CONSENT, "1"); consentRow.hidden = true; open(); } }, "Allow Google and open"),
      el("button", { type: "button", class: "link", onclick: () => { consentRow.hidden = true; note.textContent = ""; } }, "Not now"));
    const start = () => {
      if (localStorage.getItem(GOOGLE_CONSENT) === "1") return open();
      note.textContent = "Street View loads from Google, which sees your IP address and may set cookies.";
      consentRow.hidden = false;
    };
    return el("div", {},
      el("div", { class: "drawer-tools street-view-actions" },
        key ? el("button", { type: "button", class: "button", onclick: start }, "Open Street View here")
          : el("a", { class: "button", href: "#", onclick: (event) => { event.currentTarget.href = mapsLink(here()); },
            target: "_blank", rel: "noopener noreferrer" }, "Street View here (Google Maps) ↗"),
        key ? null : el("button", { type: "button", class: "link", onclick: () => toggle("keys") }, "Show it inside Panopta")),
      consentRow, note);
  }

  function renderActive() {
    const active = layers.active();
    const filter = el("input", { type: "search", class: "filter", placeholder: `Find a layer (${layers.catalog.filter((l) => l.mode !== "reference").length})`, "aria-label": "Find a layer",
      oninput: () => {
        const q = filter.value.trim().toLowerCase();
        list.replaceChildren(...(q ? layers.states.filter((st) => st.layer.mode !== "reference" && `${st.layer.name} ${st.layer.description} ${st.layer.category}`.toLowerCase().includes(q)).slice(0, 40) : active).map(row));
      } });
    const list = el("ul", { class: "layers" }, ...active.map(row));
    return el("div", {},
      smartSwitch(),
      importBox(),
      filter,
      active.length ? null : el("p", { class: "drawer-note" }, "Nothing is on. Pick a group on the left, or search above."),
      list,
      active.length ? el("button", { type: "button", class: "button is-quiet", onclick: () => { layers.setLayers(active.map((st) => st.layer.id), false); paint(); } }, "Turn everything off") : null);
  }

  let libraryQuery = "";
  let libraryFamily = "";
  function renderLibrary() {
    const entries = layers.states.filter(({ layer }) => layer.library_family);
    const families = [...new Set(entries.map(({ layer }) => layer.library_family))].sort();
    const search = el("input", { type: "search", class: "filter", placeholder: "Find a map or data source", "aria-label": "Search the data library" });
    search.value = libraryQuery;
    const family = el("select", { "aria-label": "Data library category", class: "filter" },
      el("option", { value: "" }, "All categories"), ...families.map((name) =>
        el("option", { value: name }, name[0].toUpperCase() + name.slice(1))));
    family.value = libraryFamily;
    const count = el("p", { class: "drawer-count", role: "status" });
    const list = el("ul", { class: "layers" });
    function updateList() {
      const query = libraryQuery.trim().toLowerCase();
      const matches = entries.filter(({ layer }) => (!libraryFamily || layer.library_family === libraryFamily)
        && [layer.name, layer.coverage, layer.access, ...layer.sources.map(({ name }) => name)]
          .some((value) => value.toLowerCase().includes(query)));
      count.textContent = `${matches.length} source${matches.length === 1 ? "" : "s"}`;
      list.replaceChildren(...matches.map((state) => {
        const { layer } = state;
        const item = row(state);
        if (layer.bbox) {
          const fly = () => earth.viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(...layer.bbox), duration: 1.8 });
          item.querySelector(".layer-about").append(el("button", { type: "button", class: "button", onclick: fly }, "Fly to coverage"));
        }
        if (layer.access === "Operator opt-in required") {
          item.querySelector(".layer-about").append(el("p", { class: "layer-meta" },
            `Review the provider terms, then add ${layer.id.slice(8)} to MAP_LIBRARY_OPT_IN.`));
        }
        return item;
      }));
    }
    search.addEventListener("input", () => { libraryQuery = search.value; updateList(); });
    family.addEventListener("change", () => { libraryFamily = family.value; updateList(); });
    updateList();
    return el("div", {}, search, family, count, list);
  }

  const lastCounts = new Map();
  document.addEventListener("earth:layerdata", ({ detail }) => {
    const state = layers.state(detail.id);
    if (!state.layer.local && state.status === "ok") lastCounts.set(detail.id, state.features.length);
  });
  earth.viewer.camera.moveEnd.addEventListener(() => { if (open === "context") paint(); });

  function renderContext() {
    const center = earth.center();
    const bounds = earth.viewer.camera.computeViewRectangle(earth.scene.globe.ellipsoid);
    const position = new Cesium.Cartographic();
    const nearby = [];
    const summaries = layers.active().map((state) => {
      if (!state.features) return el("li", {}, el("span", {}, state.layer.name), chip(state));
      let inBounds = 0;
      let nearest = null;
      for (const feature of state.features) {
        if (feature.geometry?.type !== "Point" || (state.filter && !state.filter(feature))) continue;
        const [lon, lat] = feature.geometry.coordinates;
        Cesium.Cartographic.fromDegrees(lon, lat, 0, position);
        if (!bounds || !Cesium.Rectangle.contains(bounds, position)) continue;
        inBounds++;
        const distance = distanceKm(center, { lon, lat });
        if (!nearest || distance < nearest.distance) nearest = { distance, layer: state.layer, feature };
      }
      if (nearest) nearby.push(nearest);
      const text = bounds ? `${inBounds.toLocaleString()} points in bounds` : "View bounds unavailable";
      return el("li", {}, el("span", {}, state.layer.name),
        el("small", {}, `${text} · ${(state.shown ?? state.count).toLocaleString()} loaded${state.status === "stale" ? " · cached" : ""}`));
    });
    const prior = [...lastCounts].filter(([id]) => !layers.state(id)?.selected).slice(-6).reverse();
    return el("section", { class: "viewport-context" },
      el("p", { class: "drawer-note" }, `${center.lat.toFixed(3)}°, ${center.lon.toFixed(3)}°`),
      el("h3", {}, "Active layers"),
      summaries.length ? el("ul", {}, ...summaries) : el("p", { class: "drawer-note" }, "Turn on a data layer to inspect the current view."),
      nearby.length ? el("section", {},
        el("h3", {}, "Nearest in view"),
        el("ul", {}, ...nearby.sort((a, b) => a.distance - b.distance).slice(0, 8).map(({ distance, layer, feature }) =>
          el("li", {}, el("button", { class: "link", type: "button", onclick: () => inspect(layer, feature) }, feature.properties.title),
            el("small", {}, `${layer.name} · ${distance < 10 ? distance.toFixed(1) : Math.round(distance)} km from center`))))) : null,
      prior.length ? el("section", {}, el("h3", {}, "Last loaded"),
        el("ul", {}, ...prior.map(([id, count]) =>
          el("li", {}, el("span", {}, layers.state(id).layer.name), el("small", {}, `${count.toLocaleString()} records`))))) : null);
  }

  // --- Globe drawer ----------------------------------------------------------------------------
  const prefs = JSON.parse(localStorage.getItem("panopta.earth.prefs") || "{}");
  const savePrefs = () => localStorage.setItem("panopta.earth.prefs", JSON.stringify(prefs));

  function switchRow(label, checked, onchange, { disabled = false, hint } = {}) {
    return el("label", { class: `switch${disabled ? " is-disabled" : ""}` },
      el("input", { type: "checkbox", checked, disabled, onchange: (event) => onchange(event.target.checked) }),
      el("span", {}, label), hint ? el("small", {}, hint) : null);
  }

  function renderGlobe() {
    const ion = Boolean(earth.config.cesium_ion_token);
    // Daylight follows the world clock; this moves it by up to half a day (the timeline goes further).
    const sunOffset = el("input", { type: "range", min: -12, max: 12, step: 0.25, value: Math.max(-12, Math.min(12, Math.round((worldClock?.offset ?? 0) / 900000) / 4)),
      "aria-label": "Time offset in hours",
      oninput: (event) => { worldClock?.seek(Date.now() + Number(event.target.value) * 3600000); sunLabel.textContent = sunText(); } });
    const sunLabel = el("output", {}, sunText());
    const cityMesh = el("select", { class: "filter", "aria-label": "Public 3D city",
      onchange: async (event) => {
        const select = event.target;
        const id = select.value;
        select.disabled = true;
        try {
          await earth.setCityMesh(id, { fly: Boolean(id) });
          if (id) { prefs.photoreal = false; savePrefs(); }
          const url = new URL(location.href);
          if (id) url.searchParams.set("mesh", id);
          else url.searchParams.delete("mesh");
          history.replaceState(history.state, "", url);
        } catch {
          say("The public city mesh is temporarily unavailable.");
        } finally {
          buildings.sync();
          paint();
        }
      } }, el("option", { value: "" }, "Public 3D cities"), ...(earth.config.city_meshes ?? []).map((city) =>
      el("option", { value: city.id }, city.name)));
    cityMesh.value = earth.cityMeshId;
    return el("div", { class: "globe-settings" },
      el("h3", { class: "drawer-sub" }, "Basemap"),
      el("div", { class: "segmented", role: "radiogroup" }, ...Object.entries(BASEMAPS).map(([id, spec]) => el("button", {
        type: "button", role: "radio", "aria-checked": String(earth.basemapId === id), class: earth.basemapId === id ? "is-on" : "",
        onclick: () => setBasemap(id) }, spec.name))),
      switchRow("Place names", earth.placeNames, (on) => { earth.setPlaceNames(on); prefs.placeNames = on; savePrefs(); },
        { hint: "Countries, cities and neighbourhoods by zoom (Overture Maps)" }),
      el("h3", { class: "drawer-sub" }, "3D"),
      el("p", { class: "drawer-note" }, `Terrain: ${earth.terrainName}`),
      cityMesh,
      switchRow("Sea floor in 3D", earth.seafloor, async (on) => { await earth.setSeafloor(on); prefs.seafloor = on; savePrefs(); paint(); },
        { hint: "Keyless · ocean depths as relief (Terrain Tiles bathymetry, from ETOPO1). Pair with the Ocean floor (GEBCO) layer" }),
      switchRow("Official national buildings", earth.nationalBuildings, (on) => {
        earth.nationalBuildings = on; prefs.nationalBuildings = on; savePrefs();
        if (!on && earth.cityMeshAuto) earth.setCityMesh("").then(() => buildings.sync());
        else earth.followNationalBuildings();
      }, { hint: "Keyless · surveyed models load by themselves in Japan (PLATEAU), the Netherlands (3DBAG) and Switzerland (swisstopo)" }),
      switchRow("3D buildings everywhere", buildings.enabled, (on) => { buildings.setEnabled(on); prefs.buildings = on; savePrefs(); },
        { hint: "Keyless · mapped roofs, courtyards and building parts with generated facades" }),
      switchRow("Cesium OSM Buildings", Boolean(earth.osmBuildings?.show), async (on) => { await earth.setOsmBuildings(on); if (on) buildings.setEnabled(false); paint(); },
        { disabled: !ion, hint: ion ? "Cesium ion" : "Needs CESIUM_ION_TOKEN" }),
      switchRow("Photorealistic 3D cities", Boolean(earth.photoreal?.show), async (on) => {
        try { const ok = await earth.setPhotoreal(on); buildings.sync(); if (on && !ok) say("Photoreal 3D needs GOOGLE_MAPS_API_KEY or CESIUM_ION_TOKEN."); }
        catch (error) { say(`Photoreal 3D failed: ${error.message}`); }
        prefs.photoreal = Boolean(earth.photoreal?.show); savePrefs();
        if (prefs.photoreal && new URL(location.href).searchParams.has("mesh")) {
          const url = new URL(location.href);
          url.searchParams.delete("mesh");
          history.replaceState(history.state, "", url);
        }
        paint();
      }, { disabled: !earth.photorealSource, hint: earth.photorealSource === "google" ? "Google Map Tiles API" : earth.photorealSource === "ion" ? "Google via Cesium ion" : "Needs GOOGLE_MAPS_API_KEY or CESIUM_ION_TOKEN" }),
      el("h3", { class: "drawer-sub" }, "Light"),
      switchRow("Sunlight and night side", earth.lighting, (on) => { earth.setLighting(on); prefs.lighting = on; savePrefs(); }, { hint: "From orbit; imagery stays bright below 300 km" }),
      switchRow("Night shading close up", earth.nightClose, (on) => { earth.setNightClose(on); prefs.nightClose = on; savePrefs(); }),
      el("label", { class: "range" }, el("span", {}, "Time "), sunLabel, sunOffset),
      switchRow("Bloom on bright lights", earth.scene.postProcessStages.bloom.enabled, (on) => { earth.setBloom(on); prefs.bloom = on; savePrefs(); }),
      el("h3", { class: "drawer-sub" }, "Optics"),
      el("div", { class: "segmented", role: "radiogroup" }, ...Object.entries(OPTICS).map(([id, name]) => el("button", {
        type: "button", role: "radio", "aria-checked": String(optics.mode === id), class: optics.mode === id ? "is-on" : "",
        onclick: () => { optics.set(id); paint(); } }, name))),
      el("h3", { class: "drawer-sub" }, "Map overlays"),
      switchRow("Camera telemetry", tactical.settings.hud, (on) => tactical.change({ hud: on }), { hint: "H shortcut" }),
      switchRow("Feature brackets", tactical.settings.detection, (on) => tactical.change({ detection: on }),
        { hint: "Labels from enabled map feeds · D shortcut" }),
      el("p", { class: "drawer-note" }, "Bracket density"),
      el("div", { class: "segmented", role: "radiogroup", "aria-label": "Bracket density" }, ...DENSITY_STOPS.map((stop, index) => el("button", {
        type: "button", role: "radio", "aria-checked": String(tactical.settings.density === stop), class: tactical.settings.density === stop ? "is-on" : "",
        title: `${stop}%`, onclick: () => { tactical.change({ density: stop }); paint(); } }, DENSITY_NAMES[index]))),
      switchRow("Frame rate", tactical.settings.fps, (on) => tactical.change({ fps: on }), { hint: "` shortcut" }),
      el("h3", { class: "drawer-sub" }, "Aircraft"),
      el("label", { class: "range" }, el("span", {}, "Altitude exaggeration "), el("output", {}, `${prefs.exaggeration ?? 1}×`),
        el("input", { type: "range", min: 1, max: 10, step: 1, value: prefs.exaggeration ?? 1, "aria-label": "Aircraft altitude exaggeration",
          oninput: (event) => { prefs.exaggeration = Number(event.target.value); air.setExaggeration(prefs.exaggeration); event.target.previousElementSibling.textContent = `${prefs.exaggeration}×`; savePrefs(); } })),
      el("h3", { class: "drawer-sub" }, "Quality"),
      el("div", { class: "segmented", role: "radiogroup" }, ...[["Fast", 0.75], ["Balanced", 1], ["Sharp", Math.min(2, devicePixelRatio || 1)]].map(([name, value]) => el("button", {
        type: "button", role: "radio", "aria-checked": String(earth.viewer.resolutionScale === value), class: earth.viewer.resolutionScale === value ? "is-on" : "",
        onclick: () => { earth.viewer.resolutionScale = value; earth.frames?.rebase(); prefs.resolution = value; savePrefs(); paint(); } }, name))));
  }

  function sunText() {
    const offset = Math.round((worldClock?.offset ?? 0) / 900000) / 4;
    return offset ? `${offset > 0 ? "+" : ""}${offset} h` : "now";
  }

  // An old scene file's sun offset moves the world clock instead.
  function applySun(hours) {
    if (hours) worldClock?.seek(Date.now() + hours * 3600000);
  }

  // --- Keys drawer -----------------------------------------------------------------------------
  let keys = null;
  function renderKeys() {
    const box = el("div", { class: "keys" });
    const draw = () => {
      if (!keys) { box.replaceChildren(el("p", { class: "drawer-note" }, "Reading which keys are set…")); return; }
      const set = keys.filter((key) => key.configured).length;
      const groups = [...new Set(keys.map((key) => key.group))];
      box.replaceChildren(
        el("p", { class: "drawer-note" }, `${set} of ${keys.length} keys set. Everything else runs keyless. ${keys[0]?.editable ? "Paste a key below to test it and save it to .env on this computer, then restart the server." : "Add a key to .env in the project folder, then restart the server."}`),
        ...groups.map((group) => el("section", {},
          el("h3", { class: "drawer-sub" }, group),
          el("ul", { class: "key-list" }, ...keys.filter((key) => key.group === group).map((key) => el("li", { class: key.configured ? "is-set" : "" },
            el("div", { class: "key-head" },
              el("span", { class: "key-state", "aria-label": key.configured ? "Set" : "Not set" }, key.configured ? "●" : "○"),
              el("code", { class: "key-env", title: "Copy the variable name", onclick: () => { navigator.clipboard?.writeText(`${key.env}=`); say(`Copied ${key.env}=`); } }, key.env),
              el("span", { class: `tier tier-${key.tier.split(" ")[0].toLowerCase()}` }, key.tier)),
            el("p", {}, key.unlocks),
            el("p", { class: "key-foot" }, key.provider, " · ", el("a", { href: key.signup, target: "_blank", rel: "noopener noreferrer" }, "Get a key ↗")),
            key.editable ? keyEditor(key) : null))))));
    };
    // Paste, test with the provider, save to .env. Only offered when the server says this is its own machine.
    const keyEditor = (key) => {
      const input = el("input", { type: "password", class: "key-input", placeholder: key.configured ? "Saved. Paste a new value to replace it" : "Paste the key",
        autocomplete: "off", spellcheck: "false", "aria-label": `Value for ${key.env}` });
      const status = el("span", { class: "key-status", role: "status" });
      const send = async (method, path, value) => getJSON(`${api}/keys/${key.env}${path}`, {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value }) });
      const run = (button, work) => async () => {
        button.disabled = true;
        status.textContent = "…";
        status.className = "key-status";
        try { await work(); } catch (error) { status.textContent = error.message || "That did not work."; status.className = "key-status is-bad"; }
        finally { button.disabled = false; }
      };
      const test = el("button", { type: "button", class: "button" }, "Test");
      test.onclick = run(test, async () => {
        const result = await send("POST", "/test", input.value.trim());
        status.textContent = result.message;
        status.className = `key-status ${result.ok === true ? "is-good" : result.ok === false ? "is-bad" : ""}`;
      });
      const save = el("button", { type: "button", class: "button is-primary" }, "Save");
      save.onclick = run(save, async () => {
        if (!input.value.trim()) throw new Error("Paste the key first.");
        const result = await send("PUT", "", input.value.trim());
        input.value = "";
        key.configured = result.configured;
        status.textContent = result.message;
        status.className = "key-status is-good";
      });
      const remove = key.configured ? el("button", { type: "button", class: "button is-quiet" }, "Remove") : null;
      if (remove) remove.onclick = run(remove, async () => {
        const result = await send("PUT", "", "");
        key.configured = result.configured;
        status.textContent = "Removed from .env. Restart the server to apply.";
      });
      return el("div", { class: "key-edit" }, input, el("div", { class: "key-actions" }, test, save, remove, status));
    };
    draw();
    if (!keys) getJSON(`${api}/keys`).then((data) => { keys = data; draw(); }).catch(() => box.replaceChildren(el("p", {}, "Could not read the key list.")));
    return box;
  }

  // --- Search ----------------------------------------------------------------------------------
  const form = document.querySelector("#search");
  const input = form.querySelector("input");
  const results = document.querySelector("#search-results");
  let searchTimer;
  let searchController;

  function choose(item) {
    results.hidden = true;
    input.blur();
    item.run();
  }

  function renderResults(items) {
    results.replaceChildren(...items.slice(0, 9).map((item, index) => el("li", {},
      el("button", { type: "button", class: index === 0 ? "is-first" : "", onclick: () => choose(item) },
        el("span", { class: "result-kind" }, item.kind), el("span", { class: "result-title" }, item.title), item.sub ? el("small", {}, item.sub) : null))));
    results.hidden = !items.length;
    results._items = items;
  }

  function localMatches(q) {
    const out = [];
    const lower = q.toLowerCase();
    const coords = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (coords) {
      const lat = Number(coords[1]); const lon = Number(coords[2]);
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) out.push({ kind: "Point", title: `${lat}, ${lon}`, run: () => earth.flyTo({ lon, lat, height: 4000, pitch: -50 }) });
    }
    const plane = q.length >= 3 ? air.findByCallSign(q) : null;
    if (plane) out.push({ kind: "Aircraft", title: plane.feature.properties.title, sub: "Flight view", run: () => air.follow(plane.layerId, plane.feature, "chase") });
    for (const layer of layers.catalog) {
      if (layer.mode === "reference" || !layer.name.toLowerCase().includes(lower)) continue;
      const st = layers.state(layer.id);
      out.push({ kind: "Layer", title: layer.name, sub: st.selected ? "on · turn off" : "turn on", run: () => { layers.setLayer(layer.id, !st.selected); say(`${layer.name} ${st.selected ? "on" : "off"}.`); } });
      if (out.length > 5) break;
    }
    for (const view of [...(earth.config.cities ?? []), ...(earth.config.viewpoints ?? [])]) {
      if (String(view.name ?? "").toLowerCase().includes(lower)) out.push({ kind: "View", title: view.name, run: () => flyToView(view) });
    }
    return out;
  }

  input.addEventListener("input", () => {
    clearTimeout(searchTimer);
    const q = input.value.trim();
    if (!q) { results.hidden = true; return; }
    const local = localMatches(q);
    renderResults(local);
    if (q.length < 3) return;
    searchTimer = setTimeout(async () => {
      searchController?.abort();
      searchController = new AbortController();
      try {
        const reference = isShortPlusCode(q) ? earth.center() : null;
        const data = await getJSON(placeSearchUrl(api, q, reference), { signal: searchController.signal }).catch((error) => {
          if (error.name === "AbortError") throw error;
          return []; // no place matched: the layer and call-sign results still show
        });
        const places = (Array.isArray(data) ? data : data.features ?? []).map((feature) => ({
          kind: "Place", title: feature.properties.title, sub: feature.properties.subtitle,
          run: () => {
            const [lon, lat] = feature.geometry.coordinates;
            const zoom = Number(feature.properties.Zoom) || 12;
            earth.flyTo({ lon, lat, range: Math.max(600, 40075016 / 2 ** zoom * 1.4), pitch: zoom > 13 ? -35 : -55, heading: zoom > 13 ? 20 : 0 });
          },
        }));
        if (input.value.trim() === q) renderResults([...localMatches(q), ...places]);
      } catch { /* aborted */ }
    }, 260);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const items = results._items ?? [];
    if (items.length) choose(items[0]);
  });
  input.addEventListener("keydown", (event) => { if (event.key === "Escape") { results.hidden = true; input.blur(); } });
  document.addEventListener("keydown", (event) => {
    if (event.key === "/" && document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") { event.preventDefault(); input.focus(); }
  });
  document.addEventListener("pointerdown", (event) => { if (!form.contains(event.target) && !results.contains(event.target)) results.hidden = true; });

  // Continents fly out to a whole-region view; cities to a low oblique 3D view along their bearing.
  function flyToView(view) {
    const lon = view.longitude ?? view.lon;
    const lat = view.latitude ?? view.lat;
    if (view.id) earth.flyTo({ lon, lat, range: 2200, pitch: -28, heading: view.bearing ?? 0, duration: 3 });
    else earth.flyTo({ lon, lat, height: 7.5e6, pitch: -90, duration: 2.5 });
  }


  // --- Status bar ------------------------------------------------------------------------------
  const status = document.querySelector("#status-camera");
  const layerCount = document.querySelector("#status-layers");
  function updateStatus() {
    const c = earth.viewer.camera.positionCartographic;
    const lat = Cesium.Math.toDegrees(c.latitude); const lon = Cesium.Math.toDegrees(c.longitude);
    const h = c.height;
    status.textContent = `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(4)}°${lon >= 0 ? "E" : "W"} · ${h > 10000 ? `${(h / 1000).toFixed(h > 1e5 ? 0 : 1)} km` : `${Math.round(h)} m`} · hdg ${Math.round(Cesium.Math.toDegrees(earth.viewer.camera.heading))}°`;
  }
  earth.viewer.camera.changed.addEventListener(updateStatus);
  earth.viewer.camera.percentageChanged = 0.01;
  updateStatus();
  // The status-bar clock is drawn by clock.js (it shows the world time when that is not now).

  function refreshBadges() {
    const active = layers.active();
    layerCount.textContent = `${active.length} layer${active.length === 1 ? "" : "s"} on`;
    for (const section of sections) {
      if (!section.badge) continue;
      const group = GROUPS.find((item) => item.id === section.id);
      const count = section.id === "active" ? active.length : group ? active.filter((st) => group.categories.includes(st.layer.category)).length : 0;
      section.badge.hidden = !count;
      section.badge.textContent = String(count);
      const busy = group ? active.some((st) => group.categories.includes(st.layer.category) && (st.status === "loading" || st.status === "error")) : false;
      section.button.classList.toggle("is-busy", busy);
    }
  }

  // --- Spotlight pill --------------------------------------------------------------------------
  // While a spotlight is on, a pill under the search bar says what is lit and clears it.
  const spot = el("div", { class: "spotlight-pill", role: "status", hidden: true });
  document.body.append(spot);
  let spotShown = "";
  function paintSpot() {
    const current = layers.spotlight;
    const text = current ? `Spotlight · ${current.label || current.match || "matches"} · ${current.count.toLocaleString()}` : "";
    if (text === spotShown) return;
    spotShown = text;
    spot.hidden = !current;
    spot.replaceChildren(...(current ? [el("span", {}, text),
      el("button", { type: "button", class: "icon-button", "aria-label": "Clear spotlight", onclick: () => layers.setSpotlight(null) }, "×")] : []));
  }
  document.addEventListener("earth:spotlight", paintSpot);

  let paintTimer;
  imports?.onChange(() => { if (open === "active") paint(); });
  smart?.onChange(() => { if (open === "active" && (!drawer.contains(document.activeElement) || document.activeElement.type === "checkbox")) paint(); });
  layers.onChange(() => {
    refreshBadges();
    paintSpot();
    if (open && !["director", "imagery", "globe", "keys", "navigate"].includes(open)) {
      clearTimeout(paintTimer);
      // Repaint the open drawer, but never while the user is typing in it.
      paintTimer = setTimeout(() => { if (!drawer.contains(document.activeElement) || document.activeElement.type === "checkbox") paint(); }, 120);
    }
  });

  // --- Restore preferences ---------------------------------------------------------------------
  if (prefs.lighting === false) earth.setLighting(false);
  if (prefs.placeNames === false) earth.setPlaceNames(false);
  if (prefs.nightClose) earth.setNightClose(true);
  if (prefs.bloom) earth.setBloom(true);
  if (prefs.nationalBuildings === false) earth.nationalBuildings = false;
  if (prefs.seafloor) earth.setSeafloor(true).catch(() => {});
  const linkedBuildings = new URLSearchParams(location.search).get("buildings");
  if (linkedBuildings === "1" || (linkedBuildings !== "0" && prefs.buildings === true)) buildings.setEnabled(true);
  delete prefs.vegetation; // 3D trees were removed; forget the old switch
  if (prefs.exaggeration) air.setExaggeration(prefs.exaggeration);
  if (prefs.resolution) { earth.viewer.resolutionScale = prefs.resolution; earth.frames?.rebase(); }
  if (prefs.photoreal && earth.photorealSource && !isStreetBasemap(earth.basemapId)) earth.setPhotoreal(true).then(() => buildings.sync()).catch(() => {});
  delete prefs.sunOffset; // the world clock replaced the saved sun offset; every visit starts live
  refreshBadges();
  document.addEventListener("earth:terrainready", () => { if (open === "globe") paint(); });

  // --- Layout: the new sidebar or the classic rail ---------------------------------------------
  // The new sidebar is the default; the classic rail stays one click away, and each is remembered.
  // The new one's code loads only when it is first shown.
  let sidebar = null;
  // The switch sits in the top bar so it is in view whichever sidebar is showing; it names the other one.
  const layoutToggle = document.querySelector("#layout-toggle");
  layoutToggle?.addEventListener("click", () => setLayout(document.body.classList.contains("layout-new") ? "classic" : "new"));
  async function setLayout(mode) {
    const isNew = mode !== "classic";
    prefs.sidebar = isNew ? "new" : "classic";
    savePrefs();
    document.body.classList.toggle("layout-new", isNew);
    if (layoutToggle) {
      layoutToggle.textContent = isNew ? "Classic sidebar" : "New sidebar";
      layoutToggle.setAttribute("aria-label", isNew ? "Switch to the classic sidebar" : "Switch to the new sidebar");
      layoutToggle.setAttribute("aria-pressed", String(isNew));
    }
    if (isNew) {
      // A layer group's drawer belongs to the classic rail; the new sidebar lists layers itself.
      if (open === "active" || GROUPS.some((group) => group.id === open)) close();
      sidebar ??= import("./sidebar.js").then(({ createSidebar }) => createSidebar({ earth, layers, ui: shell }))
        .catch((error) => { say(`The new sidebar could not load, so the classic one is shown. ${error.message}`); sidebar = null; setLayout("classic"); return null; });
      (await sidebar)?.show();
    } else {
      (await sidebar)?.hide();
    }
    earth.scene.requestRender();
  }
  const linkedLayout = new URLSearchParams(location.search).get("sidebar");
  void setLayout(linkedLayout === "classic" || linkedLayout === "new" ? linkedLayout : prefs.sidebar ?? "new");

  function setBasemap(id, remember = true) {
    earth.setBasemap(id);
    if (remember) prefs.defaultBasemap = earth.basemapId;
    if (isStreetBasemap(id) && (prefs.photoreal || earth.photoreal?.show)) {
      prefs.photoreal = false;
      void earth.setPhotoreal(false).then(() => buildings.sync());
    }
    savePrefs();
    paint();
  }

  const shell = {
    setLayout, setBasemap,
    get layout() { return document.body.classList.contains("layout-new") ? "new" : "classic"; },
    toggle, close, paint, refreshBadges,
    show(id) { if (open !== id) toggle(id); }, // open a panel, never close it
    enableDefaultBuildings() {
      if (linkedBuildings === "0" || prefs.buildings === false || buildings.enabled ||
          earth.photoreal?.show || earth.osmBuildings?.show || earth.cityMeshInView()) return;
      buildings.setEnabled(true);
      if (open === "globe") paint();
    },
    prefs,
    // Scene files: the shell's share of the state.
    snapshot: () => ({ basemap: earth.basemapId, optics: optics.mode, photoreal: Boolean(earth.photoreal?.show),
      cityMesh: earth.cityMeshAuto ? "" : earth.cityMeshId, worldTime: worldClock && !worldClock.live ? Math.round(worldClock.now()) : null }),
    async restore(data) {
      if (data.basemap) earth.setBasemap(data.basemap);
      if (data.optics) optics.set(data.optics);
      if (Number.isFinite(data.worldTime)) worldClock?.seek(data.worldTime);
      else if (typeof data.sunOffset === "number") applySun(data.sunOffset);
      try {
        if (data.cityMesh && earth.config.city_meshes?.some((entry) => entry.id === data.cityMesh)) {
          await earth.setCityMesh(data.cityMesh);
        } else {
          if (data.cityMesh === "") await earth.setCityMesh("");
          if (typeof data.photoreal === "boolean") await earth.setPhotoreal(data.photoreal);
        }
      } catch { say("The scene's 3D tiles are temporarily unavailable."); }
      buildings.sync();
      paint();
    },
  };
  return shell;
}
