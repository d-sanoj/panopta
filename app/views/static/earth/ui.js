// The app shell: the layers sidebar and the dock (sidebar.js, workspace-dock.js) open one drawer at a time
// (globe, imagery time machine, keys); a search box flies to places, aircraft and layers; pills at
// the foot of the map show where the camera is; toasts report what happened.

import { DENSITY_NAMES, DENSITY_STOPS } from "./tactical.js";
import { Cesium, BASEMAPS, isStreetBasemap } from "./scene.js";
import { OPTICS } from "./optics.js";
import { distanceKm, getJSON } from "./net.js";
import { createSearch } from "./searchbox.js";
import { createWorkflows } from "./workflows.js";
import { createSidebar } from "./sidebar.js";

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

export function createUI(app) {
  const { earth, layers, air, buildings, optics, timemachine, scenes, nav, api, weather, traffic, sky, sdr, inspect, tactical, smart, imports, clock: worldClock } = app;
  const drawer = document.querySelector("#drawer");
  const drawerTitle = drawer.querySelector(".drawer-title");
  const drawerBody = drawer.querySelector(".drawer-body");
  document.querySelector("#share-view").addEventListener("click", scenes.copyLink);
  let open = null;
  const workflows = createWorkflows({ api, earth, layers, inspect });

  // --- Drawer ----------------------------------------------------------------------------------
  const sections = [
    { id: "active", name: "On the map", render: renderActive },
    { id: "context", name: "View context", render: renderContext },
    { id: "navigate", name: "Directions", render: () => nav.panel },
    { id: "globe", name: "Globe & 3D", render: renderGlobe },
    { id: "imagery", name: "Imagery time machine", render: () => { timemachine.open(); return timemachine.panel; } },
    { id: "library", name: "Data Library", render: renderLibrary },
    { id: "workflows", name: "Analysis workflows", render: workflows.open },
    { id: "keys", name: "API keys", render: renderKeys },
  ];

  function toggle(id) {
    if (open === id) { close(); return; }
    const section = sections.find((item) => item.id === id);
    if (!section) return;
    open = id;
    drawer.dataset.panel = id; // set before the drawer shows: the dock reads it to light the right button
    drawerTitle.textContent = section.name;
    drawer.hidden = false;
    document.body.classList.add("has-drawer");
    paint();
  }

  function close() {
    open = null;
    delete drawer.dataset.panel;
    drawer.hidden = true;
    document.body.classList.remove("has-drawer");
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
      if (needsKey) return el("button", { "data-control": "layers.needs-key", type: "button", class: "chip is-key", title: `Add ${needsKey[1]} to .env`, onclick: () => toggle("keys") }, "needs key");
      return el("span", { class: "chip is-muted", title: layer.access }, /not built/.test(layer.access) ? "planned" : "info");
    }
    if (!st.selected) return null;
    // A layer Smart layers turned on says so; clicking the chip keeps it on for the session.
    const auto = smart?.owns(layer.id) ? el("button", { "data-control": "smart.keep", type: "button", class: "chip is-auto", title: "Turned on by Smart layers for this view. Click to keep it on.",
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
    const picker = el("input", { "data-control": "import.file", type: "file", accept: ".geojson,.json,.kml,.kmz,.gpx,.csv,.parquet,.zip", multiple: true, hidden: true,
      onchange: () => { const chosen = [...picker.files]; picker.value = ""; if (chosen.length) imports.add(chosen); } });
    const rows = imports.files.map((file) => el("li", { class: `layer${file.shown ? " is-on" : ""}`, style: `--tint:${file.color}` },
      el("label", { class: "layer-main" },
        el("input", { "data-control": "import.show", type: "checkbox", checked: file.shown, onchange: () => imports.toggle(file.id), "aria-label": `Show ${file.name}` }),
        el("span", { class: "layer-swatch", "aria-hidden": "true" }), el("span", { class: "layer-name", title: file.name }, file.name)),
      el("span", { class: "chips" },
        el("button", { "data-control": "import.fly", type: "button", class: "chip", title: "Fly to this file", onclick: () => imports.fly(file.id) }, `${file.count.toLocaleString()} · go`),
        el("button", { "data-control": "import.remove", type: "button", class: "chip", title: "Remove from the globe", "aria-label": `Remove ${file.name}`, onclick: () => imports.remove(file.id) }, "×"))));
    return el("div", { class: "import-box" },
      el("div", { class: "drawer-tools" },
        el("span", {}, "Your files"),
        el("button", { "data-control": "import.open", type: "button", class: "button is-quiet", onclick: () => picker.click() }, "Import…")),
      picker,
      rows.length ? el("ul", { class: "layers" }, ...rows)
        : el("p", { class: "drawer-note" }, "GeoJSON, GPX, KML or KMZ. Pick a file or drop it on the globe; it stays in this browser. A NOAA AccessAIS extract (CSV, Parquet or its zip) plays as a ship replay, read by this server."));
  }

  function smartSwitch() {
    if (!smart) return null;
    const input = el("input", { "data-control": "smart.toggle", type: "checkbox", checked: smart.enabled, onchange: (event) => smart.setEnabled(event.target.checked) });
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
    const input = el("input", { "data-control": "layers.toggle", type: "checkbox", checked: st.selected, disabled: reference, "aria-describedby": `d-${layer.id}`,
      onchange: (event) => { layers.setLayer(layer.id, event.target.checked); } });
    return el("li", { class: `layer${st.selected ? " is-on" : ""}${reference ? " is-reference" : ""}`, style: `--tint:${layer.color || "#7be5fb"}` },
      el("label", { class: "layer-main" }, input, el("span", { class: "layer-swatch", "aria-hidden": "true" }), el("span", { class: "layer-name" }, layer.name)),
      chip(st),
      el("details", { class: "layer-more" }, el("summary", { "data-control": "layers.about", "aria-label": `About ${layer.name}` }, "i"),
        el("div", { class: "layer-about", id: `d-${layer.id}` },
          el("p", {}, layer.description),
          el("p", { class: "layer-meta" }, `${layer.coverage ?? ""}${layer.access ? ` · ${layer.access}` : ""}`),
          el("p", { class: "layer-sources" }, ...(layer.sources ?? []).flatMap((source, index) => [index ? " · " : "", el("a", { href: source.url, target: "_blank", rel: "noopener noreferrer" }, source.name)])),
          st.error ? el("p", { class: "layer-error" }, st.error) : null)));
  }

  const watchSource = el("select", { "data-control": "space.watchlist-source", "aria-label": "Space watch source" },
    ...[["scout", "NASA Scout · unconfirmed objects"], ["sentry", "NASA Sentry · impact monitoring"],
      ["esa", "ESA NEOCC · impact monitoring"], ["decays", "CelesTrak · orbital decays"]]
      .map(([value, name]) => el("option", { value }, name)));
  const watchContent = el("div", { "aria-live": "polite" });
  let watchRequest;
  let watchLoaded;
  const watchPanel = el("details", { class: "reference" }, el("summary", { "data-control": "space.watchlists" }, "Near-Earth watchlists"),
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
      el("button", { "data-control": "streetview.consent", type: "button", class: "button", onclick: () => { localStorage.setItem(GOOGLE_CONSENT, "1"); consentRow.hidden = true; open(); } }, "Allow Google and open"),
      el("button", { "data-control": "streetview.not-now", type: "button", class: "link", onclick: () => { consentRow.hidden = true; note.textContent = ""; } }, "Not now"));
    const start = () => {
      if (localStorage.getItem(GOOGLE_CONSENT) === "1") return open();
      note.textContent = "Street View loads from Google, which sees your IP address and may set cookies.";
      consentRow.hidden = false;
    };
    return el("div", {},
      el("div", { class: "drawer-tools street-view-actions" },
        key ? el("button", { "data-control": "streetview.open", type: "button", class: "button", onclick: start }, "Open Street View here")
          : el("a", { class: "button", href: "#", onclick: (event) => { event.currentTarget.href = mapsLink(here()); },
            target: "_blank", rel: "noopener noreferrer" }, "Street View here (Google Maps) ↗"),
        key ? null : el("button", { "data-control": "streetview.add-key", type: "button", class: "link", onclick: () => toggle("keys") }, "Show it inside Panopta")),
      consentRow, note);
  }

  function renderActive() {
    const active = layers.active();
    const filter = el("input", { "data-control": "layers.search", type: "search", class: "filter", placeholder: `Find a layer (${layers.catalog.filter((l) => l.mode !== "reference").length})`, "aria-label": "Find a layer",
      oninput: () => {
        const q = filter.value.trim().toLowerCase();
        list.replaceChildren(...(q ? layers.states.filter((st) => st.layer.mode !== "reference" && `${st.layer.name} ${st.layer.description} ${st.layer.category}`.toLowerCase().includes(q)).slice(0, 40) : active).map(row));
      } });
    const list = el("ul", { class: "layers" }, ...active.map(row));
    return el("div", {},
      smartSwitch(),
      importBox(),
      filter,
      active.length ? null : el("p", { class: "drawer-note" }, "Nothing is on. Turn layers on in the Layers list, or search above."),
      list,
      active.length ? el("button", { "data-control": "layers.all-off", type: "button", class: "button is-quiet", onclick: () => { layers.setLayers(active.map((st) => st.layer.id), false); paint(); } }, "Turn everything off") : null);
  }

  let libraryQuery = "";
  let libraryFamily = "";
  function renderLibrary() {
    const entries = layers.states.filter(({ layer }) => layer.library_family);
    const families = [...new Set(entries.map(({ layer }) => layer.library_family))].sort();
    const search = el("input", { "data-control": "library.search", type: "search", class: "filter", placeholder: "Find a map or data source", "aria-label": "Search the data library" });
    search.value = libraryQuery;
    const family = el("select", { "data-control": "library.category", "aria-label": "Data library category", class: "filter" },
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
          item.querySelector(".layer-about").append(el("button", { "data-control": "library.fly-coverage", type: "button", class: "button", onclick: fly }, "Fly to coverage"));
        }
        if (layer.access === "Operator opt-in required") {
          item.querySelector(".layer-about").append(el("p", { class: "layer-meta" },
            `Review the provider terms, then add ${layer.id.slice(8)} to MAP_LIBRARY_OPT_IN, or set it to all.`));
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
          el("li", {}, el("button", { "data-control": "context.open", class: "link", type: "button", onclick: () => inspect(layer, feature) }, feature.properties.title),
            el("small", {}, `${layer.name} · ${distance < 10 ? distance.toFixed(1) : Math.round(distance)} km from center`))))) : null,
      prior.length ? el("section", {}, el("h3", {}, "Last loaded"),
        el("ul", {}, ...prior.map(([id, count]) =>
          el("li", {}, el("span", {}, layers.state(id).layer.name), el("small", {}, `${count.toLocaleString()} records`))))) : null);
  }

  // --- Globe drawer ----------------------------------------------------------------------------
  const prefs = JSON.parse(localStorage.getItem("panopta.earth.prefs") || "{}");
  const savePrefs = () => localStorage.setItem("panopta.earth.prefs", JSON.stringify(prefs));

  function switchRow(id, label, checked, onchange, { disabled = false, hint } = {}) {
    return el("label", { class: `switch${disabled ? " is-disabled" : ""}` },
      el("input", { "data-control": id, type: "checkbox", checked, disabled, onchange: (event) => onchange(event.target.checked) }),
      el("span", {}, label), hint ? el("small", {}, hint) : null);
  }

  function setMapLabels(on, refreshDrawer = true) {
    earth.setPlaceNames(on);
    prefs.placeNames = on;
    savePrefs();
    if (refreshDrawer && open === "globe") paint();
  }

  function renderGlobe() {
    const ion = Boolean(earth.config.cesium_ion_token);
    // Daylight follows the world clock; this moves it by up to half a day (the timeline goes further).
    const sunOffset = el("input", { "data-control": "globe.sun-time", type: "range", min: -12, max: 12, step: 0.25, value: Math.max(-12, Math.min(12, Math.round((worldClock?.offset ?? 0) / 900000) / 4)),
      "aria-label": "Time offset in hours",
      oninput: (event) => { worldClock?.seek(Date.now() + Number(event.target.value) * 3600000); sunLabel.textContent = sunText(); } });
    const sunLabel = el("output", {}, sunText());
    const cityMesh = el("select", { "data-control": "globe.city-mesh", class: "filter", "aria-label": "Public 3D city",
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
    cityMesh.value = earth.cityMeshId || earth.pickedCity;
    return el("div", { class: "globe-settings" },
      el("h3", { class: "drawer-sub" }, "Basemap"),
      el("div", { class: "segmented", role: "radiogroup" }, ...Object.entries(BASEMAPS).map(([id, spec]) => el("button", { "data-control": "globe.basemap", 
        type: "button", role: "radio", "aria-checked": String(earth.basemapId === id), class: earth.basemapId === id ? "is-on" : "",
        onclick: () => setBasemap(id) }, spec.name))),
      switchRow("globe.labels", "Map labels", earth.placeNames, (on) => setMapLabels(on, false),
        { hint: "Place names, map features and planets" }),
      el("h3", { class: "drawer-sub" }, "3D"),
      el("p", { class: "drawer-note" }, `Terrain: ${earth.terrainName}`),
      cityMesh,
      switchRow("globe.reearth", "Re:Earth terrain", earth.preferReearth, async (on) => {
        const ok = await earth.setReearthTerrain(on);
        if (!ok && on) say("Re:Earth terrain did not answer; the globe keeps its other terrain.");
        prefs.reearth = on; savePrefs(); paint();
      }, { hint: "Keyless · Re:Earth meshes (Mapterhorn, EGM2008) in place of the automatic terrain; slower the first time an area loads" }),
      switchRow("globe.seafloor", "Sea floor in 3D", earth.seafloor, async (on) => { await earth.setSeafloor(on); prefs.seafloor = on; savePrefs(); paint(); },
        { hint: "Keyless · ocean depths as relief (Terrain Tiles bathymetry, from ETOPO1). Pair with the Ocean floor (GEBCO) layer" }),
      switchRow("globe.national-buildings", "Official national buildings", earth.nationalBuildings, (on) => {
        earth.nationalBuildings = on; prefs.nationalBuildings = on; savePrefs();
        if (!on && earth.cityMeshAuto) earth.setCityMesh("").then(() => buildings.sync());
        else { earth.followNationalBuildings(); buildings.sync(); }
      }, { hint: "Keyless · surveyed models load by themselves in Japan (PLATEAU), the Netherlands (3DBAG) and Switzerland (swisstopo)" }),
      switchRow("globe.buildings", "3D buildings everywhere", buildings.enabled || buildings.active, (on) => { buildings.setEnabled(on); prefs.buildings = on; savePrefs(); },
        { hint: "Keyless · mapped roofs, courtyards and building parts with generated facades" }),
      switchRow("globe.osm-buildings", "Cesium OSM Buildings", earth.wantsOsmBuildings, async (on) => { const ok = await earth.setOsmBuildings(on); if (ok) buildings.setEnabled(false); else buildings.sync(); paint(); },
        { disabled: !ion, hint: ion ? "Cesium ion" : "Needs CESIUM_ION_TOKEN" }),
      switchRow("globe.photoreal", "Photorealistic 3D cities", earth.wantsPhotoreal, async (on) => {
        try { const ok = await earth.setPhotoreal(on); buildings.sync(); if (on && !ok && !earth.photorealSource) say("Photoreal 3D needs GOOGLE_MAPS_API_KEY or CESIUM_ION_TOKEN."); }
        catch (error) { say(`Photoreal 3D failed: ${error.message}`); }
        prefs.photoreal = earth.wantsPhotoreal; savePrefs();
        if (prefs.photoreal && new URL(location.href).searchParams.has("mesh")) {
          const url = new URL(location.href);
          url.searchParams.delete("mesh");
          history.replaceState(history.state, "", url);
        }
        paint();
      }, { disabled: !earth.photorealSource, hint: earth.photorealSource === "google" ? "Google Map Tiles API" : earth.photorealSource === "ion" ? "Google via Cesium ion" : "Needs GOOGLE_MAPS_API_KEY or CESIUM_ION_TOKEN" }),
      el("h3", { class: "drawer-sub" }, "Light"),
      switchRow("globe.sunlight", "Sunlight and night side", earth.lighting, (on) => { earth.setLighting(on); prefs.lighting = on; savePrefs(); }, { hint: "From orbit; imagery stays bright below 300 km" }),
      switchRow("globe.night-close", "Night shading close up", earth.nightClose, (on) => { earth.setNightClose(on); prefs.nightClose = on; prefs.lighting = earth.lighting; savePrefs(); paint(); }),
      el("label", { class: "range" }, el("span", {}, "Time "), sunLabel, sunOffset),
      switchRow("globe.bloom", "Bloom on bright lights", earth.scene.postProcessStages.bloom.enabled, (on) => { earth.setBloom(on); prefs.bloom = on; savePrefs(); }),
      el("h3", { class: "drawer-sub" }, "Optics"),
      el("div", { class: "segmented", role: "radiogroup" }, ...Object.entries(OPTICS).map(([id, name]) => el("button", { "data-control": "globe.optics", 
        type: "button", role: "radio", "aria-checked": String(optics.mode === id), class: optics.mode === id ? "is-on" : "",
        onclick: () => { optics.set(id); paint(); } }, name))),
      el("h3", { class: "drawer-sub" }, "Map overlays"),
      switchRow("globe.telemetry", "Camera telemetry", tactical.settings.hud, (on) => tactical.change({ hud: on }), { hint: "H shortcut" }),
      switchRow("globe.brackets", "Feature brackets", tactical.settings.detection, (on) => tactical.change({ detection: on }),
        { hint: "Labels from enabled map feeds · D shortcut" }),
      el("p", { class: "drawer-note" }, "Bracket density"),
      el("div", { class: "segmented", role: "radiogroup", "aria-label": "Bracket density" }, ...DENSITY_STOPS.map((stop, index) => el("button", { "data-control": "globe.bracket-density", 
        type: "button", role: "radio", "aria-checked": String(tactical.settings.density === stop), class: tactical.settings.density === stop ? "is-on" : "",
        title: `${stop}%`, onclick: () => { tactical.change({ density: stop }); paint(); } }, DENSITY_NAMES[index]))),
      switchRow("globe.frame-rate", "Frame rate", tactical.settings.fps, (on) => tactical.change({ fps: on }), { hint: "` shortcut" }),
      el("h3", { class: "drawer-sub" }, "Aircraft"),
      el("label", { class: "range" }, el("span", {}, "Altitude exaggeration "), el("output", {}, `${prefs.exaggeration ?? 1}×`),
        el("input", { "data-control": "globe.altitude-exaggeration", type: "range", min: 1, max: 10, step: 1, value: prefs.exaggeration ?? 1, "aria-label": "Aircraft altitude exaggeration",
          oninput: (event) => { prefs.exaggeration = Number(event.target.value); air.setExaggeration(prefs.exaggeration); event.target.previousElementSibling.textContent = `${prefs.exaggeration}×`; savePrefs(); } })),
      el("h3", { class: "drawer-sub" }, "Quality"),
      el("div", { class: "segmented", role: "radiogroup" }, ...[["Fast", 0.75], ["Balanced", 1], ["Sharp", Math.min(2, devicePixelRatio || 1)]].map(([name, value]) => el("button", { "data-control": "globe.quality", 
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
      const input = el("input", { "data-control": "keys.value", type: "password", class: "key-input", placeholder: key.configured ? "Saved. Paste a new value to replace it" : "Paste the key",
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
      const test = el("button", { "data-control": "keys.test", type: "button", class: "button" }, "Test");
      test.onclick = run(test, async () => {
        const result = await send("POST", "/test", input.value.trim());
        status.textContent = result.message;
        status.className = `key-status ${result.ok === true ? "is-good" : result.ok === false ? "is-bad" : ""}`;
      });
      const save = el("button", { "data-control": "keys.save", type: "button", class: "button is-primary" }, "Save");
      save.onclick = run(save, async () => {
        if (!input.value.trim()) throw new Error("Paste the key first.");
        const result = await send("PUT", "", input.value.trim());
        input.value = "";
        key.configured = result.configured;
        status.textContent = result.message;
        status.className = "key-status is-good";
      });
      const remove = key.configured ? el("button", { "data-control": "keys.remove", type: "button", class: "button is-quiet" }, "Remove") : null;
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

  const search = createSearch({ earth, layers, air, say, api });

  // --- Status bar ------------------------------------------------------------------------------
  // Where the camera is and where it looks are two pills at the foot of the map.
  const coordinates = el("span", { id: "camera-coordinates" });
  const looking = el("span", { id: "camera-heading" });
  const readout = el("div", { id: "camera-readout" }, coordinates, looking);
  const footRow = document.querySelector(".bottom-row");
  if (footRow) footRow.prepend(readout); else document.body.append(readout);
  function updateStatus() {
    const c = earth.viewer.camera.positionCartographic;
    const lat = Cesium.Math.toDegrees(c.latitude); const lon = Cesium.Math.toDegrees(c.longitude);
    const h = c.height;
    coordinates.textContent = `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? "N" : "S"}, ${Math.abs(lon).toFixed(4)}°${lon >= 0 ? "E" : "W"}`;
    looking.textContent = `${h > 10000 ? `${(h / 1000).toFixed(h > 1e5 ? 0 : 1)} km` : `${Math.round(h)} m`} · hdg ${Math.round(Cesium.Math.toDegrees(earth.viewer.camera.heading))}°`;
  }
  earth.viewer.camera.changed.addEventListener(updateStatus);
  earth.viewer.camera.percentageChanged = 0.01;
  updateStatus();
  // The status-bar clock is drawn by clock.js (it shows the world time when that is not now).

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
      el("button", { "data-control": "spotlight.clear", type: "button", class: "icon-button", "aria-label": "Clear spotlight", onclick: () => layers.setSpotlight(null) }, "×")] : []));
  }
  document.addEventListener("earth:spotlight", paintSpot);

  let paintTimer;
  imports?.onChange(() => { if (open === "active") paint(); });
  smart?.onChange(() => { if (open === "active" && (!drawer.contains(document.activeElement) || document.activeElement.type === "checkbox")) paint(); });
  layers.onChange(() => {
    paintSpot();
    if (open && !["imagery", "globe", "keys", "navigate"].includes(open)) {
      clearTimeout(paintTimer);
      // Repaint the open drawer, but never while the user is typing in it.
      paintTimer = setTimeout(() => { if (!drawer.contains(document.activeElement) || document.activeElement.type === "checkbox") paint(); }, 120);
    }
  });

  // --- Restore preferences ---------------------------------------------------------------------
  if (prefs.placeNames === false) earth.setPlaceNames(false);
  if (prefs.nightClose) earth.setNightClose(true);
  if (typeof prefs.lighting === "boolean") earth.setLighting(prefs.lighting); // the saved switch has the last word
  if (prefs.bloom) earth.setBloom(true);
  if (prefs.nationalBuildings === false) earth.nationalBuildings = false;
  if (prefs.reearth) earth.setReearthTerrain(true).catch(() => {});
  if (prefs.seafloor) earth.setSeafloor(true).catch(() => {});
  const linkedBuildings = new URLSearchParams(location.search).get("buildings");
  if (linkedBuildings === "1" || (linkedBuildings !== "0" && prefs.buildings === true)) buildings.setEnabled(true);
  delete prefs.vegetation; // 3D trees were removed; forget the old switch
  if (prefs.exaggeration) air.setExaggeration(prefs.exaggeration);
  if (prefs.resolution) { earth.viewer.resolutionScale = prefs.resolution; earth.frames?.rebase(); }
  if (prefs.photoreal && earth.photorealSource && !isStreetBasemap(earth.basemapId)) earth.setPhotoreal(true).then(() => buildings.sync()).catch(() => {});
  delete prefs.sidebar; // there was once a second, icon-only layout; forget which one was picked
  delete prefs.sunOffset; // the world clock replaced the saved sun offset; every visit starts live
  document.addEventListener("earth:terrainready", () => { if (open === "globe") paint(); });

  let sidebar = null;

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

  // Controls that are not layers (simulations, the sky, a radio), for the new sidebar to list in its
  // categories. `on` and `set` are there only when one switch says it all.
  const streetView = streetViewControls();
  const tools = [
    { id: "traffic", name: "Traffic simulation", glyph: "car", category: "Travel and transport", node: traffic?.panel,
      on: () => traffic.on, set: (on) => traffic.set(on), onChange: traffic?.onChange },
    { id: "wind", name: "Moving wind and radar loop", glyph: "wind", category: "Weather and air", node: weather?.panel,
      on: () => weather.wind, set: (on) => weather.setWind(on), onChange: weather?.onChange },
    { id: "planets", name: "Sun, Moon and planets", glyph: "sun", category: "Space and sky", node: sky?.panel,
      on: () => sky.on, set: (on) => sky.set(on), onChange: sky?.onChange },
    { id: "watchlists", name: "Near-Earth watchlists", glyph: "meteor-orbit", category: "Space and sky", node: watchPanel,
      opened: () => { watchPanel.open = true; } },
    { id: "street-view", name: "Google Street View", glyph: "photo", category: "Cameras and photos", node: streetView },
    { id: "receiver", name: "Your own aircraft receiver", glyph: "radio-set", category: "Moving now", node: sdr?.panel, onChange: sdr?.onChange },
  ].filter((tool) => tool.node);

  const shell = {
    tools,
    setBasemap, setMapLabels, search,
    toggle, close, paint,
    show(id) { if (open !== id) toggle(id); }, // open a panel, never close it
    get panel() { return open; },
    panels: sections.map(({ id }) => id),
    /** The layers sidebar and the dock. They list the catalog, so main.js calls this once it has loaded. */
    mountSidebar() { sidebar ??= createSidebar({ layers, smart, ui: shell }); return sidebar; },
    get sidebar() { return sidebar; },
    enableDefaultBuildings() {
      if (linkedBuildings === "0" || prefs.buildings === false || buildings.enabled ||
          earth.photoreal?.show || earth.osmBuildings?.show || earth.cityMeshInView()) return;
      buildings.setEnabled(true);
      if (open === "globe") paint();
    },
    prefs,
    // Scene files: the shell's share of the state.
    snapshot: () => ({ basemap: earth.basemapId, optics: optics.mode, photoreal: earth.wantsPhotoreal,
      cityMesh: earth.pickedCity, worldTime: worldClock && !worldClock.live ? Math.round(worldClock.now()) : null }),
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
