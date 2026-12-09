// The app shell: a left icon rail opens one drawer at a time (layer groups, globe, imagery time
// machine, director, keys); a search box flies to places, aircraft and layers; a status bar shows
// where the camera is; toasts report what happened.

import { Cesium, BASEMAPS } from "./scene.js";
import { GROUPS } from "./layers.js";
import { OPTICS } from "./optics.js";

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
  active: "◈", navigate: "➤", globe: "◐", imagery: "⧗", director: "✎", keys: "⚿",
};

export function createUI(app) {
  const { earth, layers, air, buildings, optics, timemachine, director, nav, api, weather, traffic, sky } = app;
  const rail = document.querySelector("#rail");
  const drawer = document.querySelector("#drawer");
  const drawerTitle = drawer.querySelector(".drawer-title");
  const drawerBody = drawer.querySelector(".drawer-body");
  let open = null;

  // --- Rail ------------------------------------------------------------------------------------
  const sections = [
    { id: "active", name: "On the map", icon: ICONS.active, render: renderActive },
    ...GROUPS.map((group) => ({ id: group.id, name: group.name, icon: group.icon, render: () => renderGroup(group) })),
    { id: "sep" },
    { id: "navigate", name: "Directions", icon: ICONS.navigate, render: () => nav.panel },
    { id: "globe", name: "Globe & 3D", icon: ICONS.globe, render: renderGlobe },
    { id: "imagery", name: "Imagery time machine", icon: ICONS.imagery, render: () => { timemachine.open(); return timemachine.panel; } },
    { id: "director", name: "Director", icon: ICONS.director, render: () => director.panel },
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
    const label = {
      loading: "loading…", updating: st.count?.toLocaleString() ?? "…", zoom: "zoom in", error: "error", stale: `${st.count?.toLocaleString() ?? 0} · old`,
      ok: st.count === null ? "on" : st.count.toLocaleString(),
    }[st.status] ?? "";
    return el("span", { class: `chip is-${st.status}`, title: st.error || st.note || "" }, label);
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

  function renderGroup(group) {
    const states = layers.inGroup(group.id).map((layer) => layers.state(layer.id));
    const usable = states.filter((st) => st.layer.mode !== "reference");
    const reference = states.filter((st) => st.layer.mode === "reference");
    const onCount = usable.filter((st) => st.selected).length;
    // Weather and Transport carry their animations above the layer list.
    const motion = group.id === "weather" ? weather?.panel : group.id === "ground" ? traffic?.panel : group.id === "air" ? sky?.panel : null;
    return el("div", {},
      motion,
      el("div", { class: "drawer-tools" },
        el("span", { class: "drawer-count" }, `${onCount} of ${usable.length} on`),
        onCount ? el("button", { type: "button", class: "link", onclick: () => { for (const st of usable) layers.setLayer(st.layer.id, false); } }, "Turn all off") : null),
      el("ul", { class: "layers" }, ...usable.map(row)),
      reference.length ? el("details", { class: "reference" }, el("summary", {}, `More sources (${reference.length}): keys, licences and plans`),
        el("ul", { class: "layers" }, ...reference.map(row))) : null);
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
      filter,
      active.length ? null : el("p", { class: "drawer-note" }, "Nothing is on. Pick a group on the left, or search above."),
      list,
      active.length ? el("button", { type: "button", class: "button is-quiet", onclick: () => { for (const st of active) layers.setLayer(st.layer.id, false); } }, "Turn everything off") : null);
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
    const sunOffset = el("input", { type: "range", min: -12, max: 12, step: 0.25, value: prefs.sunOffset ?? 0, "aria-label": "Sun time offset in hours",
      oninput: (event) => { prefs.sunOffset = Number(event.target.value); applySun(); savePrefs(); sunLabel.textContent = sunText(); } });
    const sunLabel = el("output", {}, sunText());
    return el("div", { class: "globe-settings" },
      el("h3", { class: "drawer-sub" }, "Basemap"),
      el("div", { class: "segmented", role: "radiogroup" }, ...Object.entries(BASEMAPS).map(([id, spec]) => el("button", {
        type: "button", role: "radio", "aria-checked": String(earth.basemapId === id), class: earth.basemapId === id ? "is-on" : "",
        onclick: () => { earth.setBasemap(id); prefs.basemap = id; savePrefs(); paint(); } }, spec.name))),
      el("h3", { class: "drawer-sub" }, "3D"),
      el("p", { class: "drawer-note" }, `Terrain: ${earth.terrainName}`),
      switchRow("OpenStreetMap buildings everywhere", buildings.enabled, (on) => { buildings.setEnabled(on); prefs.buildings = on; savePrefs(); }, { hint: "Keyless · extruded from OSM heights" }),
      switchRow("Cesium OSM Buildings", Boolean(earth.osmBuildings?.show), async (on) => { await earth.setOsmBuildings(on); if (on) buildings.setEnabled(false); paint(); },
        { disabled: !ion, hint: ion ? "Cesium ion" : "Needs CESIUM_ION_TOKEN" }),
      switchRow("Photorealistic 3D cities", Boolean(earth.photoreal?.show), async (on) => {
        try { const ok = await earth.setPhotoreal(on); buildings.sync(); if (on && !ok) say("Photoreal 3D needs GOOGLE_MAPS_API_KEY or CESIUM_ION_TOKEN."); }
        catch (error) { say(`Photoreal 3D failed: ${error.message}`); }
        prefs.photoreal = on; savePrefs(); paint();
      }, { disabled: !earth.photorealSource, hint: earth.photorealSource === "google" ? "Google Map Tiles API" : earth.photorealSource === "ion" ? "Google via Cesium ion" : "Needs GOOGLE_MAPS_API_KEY or CESIUM_ION_TOKEN" }),
      el("h3", { class: "drawer-sub" }, "Light"),
      switchRow("Sunlight and night side", earth.lighting, (on) => { earth.setLighting(on); prefs.lighting = on; savePrefs(); }, { hint: "From orbit; imagery stays bright below 300 km" }),
      switchRow("Night shading close up", earth.nightClose, (on) => { earth.setNightClose(on); prefs.nightClose = on; savePrefs(); }),
      el("label", { class: "range" }, el("span", {}, "Sun time "), sunLabel, sunOffset),
      switchRow("Bloom on bright lights", earth.scene.postProcessStages.bloom.enabled, (on) => { earth.setBloom(on); prefs.bloom = on; savePrefs(); }),
      el("h3", { class: "drawer-sub" }, "Optics"),
      el("div", { class: "segmented", role: "radiogroup" }, ...Object.entries(OPTICS).map(([id, name]) => el("button", {
        type: "button", role: "radio", "aria-checked": String(optics.mode === id), class: optics.mode === id ? "is-on" : "",
        onclick: () => { optics.set(id); paint(); } }, name))),
      el("h3", { class: "drawer-sub" }, "Aircraft"),
      el("label", { class: "range" }, el("span", {}, "Altitude exaggeration "), el("output", {}, `${prefs.exaggeration ?? 1}×`),
        el("input", { type: "range", min: 1, max: 10, step: 1, value: prefs.exaggeration ?? 1, "aria-label": "Aircraft altitude exaggeration",
          oninput: (event) => { prefs.exaggeration = Number(event.target.value); air.setExaggeration(prefs.exaggeration); event.target.previousElementSibling.textContent = `${prefs.exaggeration}×`; savePrefs(); } })),
      el("h3", { class: "drawer-sub" }, "Quality"),
      el("div", { class: "segmented", role: "radiogroup" }, ...[["Fast", 0.75], ["Balanced", 1], ["Sharp", Math.min(2, devicePixelRatio || 1)]].map(([name, value]) => el("button", {
        type: "button", role: "radio", "aria-checked": String(earth.viewer.resolutionScale === value), class: earth.viewer.resolutionScale === value ? "is-on" : "",
        onclick: () => { earth.viewer.resolutionScale = value; prefs.resolution = value; savePrefs(); paint(); } }, name))));
  }

  function sunText() {
    const offset = prefs.sunOffset ?? 0;
    return offset ? `${offset > 0 ? "+" : ""}${offset} h` : "now";
  }

  function applySun() {
    const offset = (prefs.sunOffset ?? 0) * 3600;
    earth.viewer.clock.currentTime = Cesium.JulianDate.addSeconds(Cesium.JulianDate.now(), offset, new Cesium.JulianDate());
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
        el("p", { class: "drawer-note" }, `${set} of ${keys.length} keys set. Everything else runs keyless. Add a key to .env in the project folder, then restart the server.`),
        ...groups.map((group) => el("section", {},
          el("h3", { class: "drawer-sub" }, group),
          el("ul", { class: "key-list" }, ...keys.filter((key) => key.group === group).map((key) => el("li", { class: key.configured ? "is-set" : "" },
            el("div", { class: "key-head" },
              el("span", { class: "key-state", "aria-label": key.configured ? "Set" : "Not set" }, key.configured ? "●" : "○"),
              el("code", { class: "key-env", title: "Copy the variable name", onclick: () => { navigator.clipboard?.writeText(`${key.env}=`); say(`Copied ${key.env}=`); } }, key.env),
              el("span", { class: `tier tier-${key.tier.split(" ")[0].toLowerCase()}` }, key.tier)),
            el("p", {}, key.unlocks),
            el("p", { class: "key-foot" }, key.provider, " · ", el("a", { href: key.signup, target: "_blank", rel: "noopener noreferrer" }, "Get a key ↗"))))))));
    };
    draw();
    if (!keys) fetch(`${api}/keys`).then((response) => response.json()).then((data) => { keys = data; draw(); }).catch(() => box.replaceChildren(el("p", {}, "Could not read the key list.")));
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
        const response = await fetch(`${api}/places?q=${encodeURIComponent(q)}`, { signal: searchController.signal });
        if (!response.ok) return;
        const data = await response.json();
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
  const clock = document.querySelector("#status-clock");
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
  setInterval(() => {
    clock.textContent = `${new Date().toISOString().slice(11, 19)} UTC`;
    if (prefs.sunOffset) applySun();
  }, 1000);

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

  let paintTimer;
  layers.onChange(() => {
    refreshBadges();
    if (open && !["director", "imagery", "globe", "keys", "navigate"].includes(open)) {
      clearTimeout(paintTimer);
      // Repaint the open drawer, but never while the user is typing in it.
      paintTimer = setTimeout(() => { if (!drawer.contains(document.activeElement) || document.activeElement.type === "checkbox") paint(); }, 120);
    }
  });

  // --- Restore preferences ---------------------------------------------------------------------
  if (prefs.basemap && prefs.basemap !== earth.basemapId) earth.setBasemap(prefs.basemap);
  if (prefs.lighting === false) earth.setLighting(false);
  if (prefs.nightClose) earth.setNightClose(true);
  if (prefs.bloom) earth.setBloom(true);
  if (prefs.buildings === false) buildings.setEnabled(false);
  if (prefs.exaggeration) air.setExaggeration(prefs.exaggeration);
  if (prefs.resolution) earth.viewer.resolutionScale = prefs.resolution;
  if (prefs.photoreal && earth.photorealSource) earth.setPhotoreal(true).then(() => buildings.sync()).catch(() => {});
  applySun();
  refreshBadges();

  return {
    toggle, close, paint, refreshBadges,
    show(id) { if (open !== id) toggle(id); }, // open a panel, never close it
    prefs,
    // Scene files: the shell's share of the state.
    snapshot: () => ({ basemap: earth.basemapId, optics: optics.mode, photoreal: Boolean(earth.photoreal?.show), sunOffset: prefs.sunOffset ?? 0 }),
    async restore(data) {
      if (data.basemap) earth.setBasemap(data.basemap);
      if (data.optics) optics.set(data.optics);
      if (typeof data.sunOffset === "number") { prefs.sunOffset = data.sunOffset; applySun(); }
      if (data.photoreal && earth.photorealSource) { await earth.setPhotoreal(true); buildings.sync(); }
      paint();
    },
  };
}
