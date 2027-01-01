// The results box: what a search found ("wildfires in California", "flights from JFK to London"), as a
// scrollable list on the right. While it is open, the globe shows only those results; closing it (×)
// turns off the layers the search turned on, and shows the rest in full again. An exact request ("show me flight AI 102")
// also hides the other data layers meanwhile and brings them back on closing. Clicking a row flies there and opens
// its details; aircraft rows can also be followed.

import { Cesium } from "./scene.js";

const MAX_ROWS = 400; // rows drawn at once; the filter box narrows the rest

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.filter((child) => child != null));
  return node;
}

export function createResults(earth, { layers, air, select }) {
  const panel = el("section", { class: "results-panel", "aria-label": "Search results", hidden: true });
  document.querySelector("#panels").prepend(panel);
  let current = null; // { title, summary, items, layerIds, region }
  let outline = null; // the region drawn on the globe

  function clearOutline() {
    if (outline) { earth.viewer.dataSources.remove(outline, true); outline = null; }
  }

  // Draw the searched region's boundary as a thin line, so it is clear what "in California" covered.
  function drawOutline(region) {
    clearOutline();
    if (!region?.geometry) return;
    const polygons = region.geometry.type === "Polygon" ? [region.geometry.coordinates] : region.geometry.coordinates;
    const source = new Cesium.CustomDataSource("results-region");
    const material = Cesium.Color.fromCssColorString("#7be5fb").withAlpha(0.85);
    for (const polygon of polygons) {
      const ring = polygon[0]; // the outer edge
      if (!ring || ring.length < 3) continue;
      source.entities.add({ polyline: { positions: Cesium.Cartesian3.fromDegreesArray(ring.flat()), width: 2, material, clampToGround: true } });
    }
    outline = source;
    earth.viewer.dataSources.add(source);
  }

  function rowFor(item) {
    const go = () => {
      const { feature, layer, kind, key } = item;
      if (kind === "aircraft") {
        const now = air.positionOf(key);
        const carto = now && Cesium.Cartographic.fromCartesian(now);
        const [lon, lat] = carto ? [Cesium.Math.toDegrees(carto.longitude), Cesium.Math.toDegrees(carto.latitude)] : feature.geometry.coordinates;
        earth.flyTo({ lon, lat, range: 60000, pitch: -45, duration: 2 });
      } else if (feature.geometry?.type === "Point") {
        const [lon, lat] = feature.geometry.coordinates;
        earth.flyTo({ lon, lat, range: layer.category === "Cameras" ? 450 : 9000, pitch: -40, duration: 2 });
      } else if (item.bbox) {
        const [w, s, e, n] = item.bbox;
        earth.viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(w, s, e, n), duration: 2 });
      }
      select({ kind, layer, feature, key });
    };
    const follow = item.kind === "aircraft"
      ? el("button", { "data-control": "results.follow", type: "button", class: "results-follow", text: "Follow", title: "Follow this flight",
        onclick: (event) => { event.stopPropagation(); air.follow(item.layer.id, item.feature, "chase"); } })
      : null;
    return el("li", {},
      el("button", { "data-control": "results.open", type: "button", class: "results-row", onclick: go },
        el("span", { class: "results-title", text: item.title }),
        item.detail ? el("span", { class: "results-detail", text: item.detail }) : null,
        item.subtitle ? el("span", { class: "results-sub", text: item.subtitle }) : null),
      follow);
  }

  function paint(filterText = "") {
    if (!current) return;
    const words = filterText.toLowerCase().split(/\s+/).filter(Boolean);
    const items = words.length
      ? current.items.filter((item) => { const text = `${item.title} ${item.subtitle ?? ""} ${item.detail ?? ""}`.toLowerCase(); return words.every((w) => text.includes(w)); })
      : current.items;
    const list = panel.querySelector(".results-list");
    list.replaceChildren(...items.slice(0, MAX_ROWS).map(rowFor));
    if (items.length > MAX_ROWS) list.append(el("li", { class: "results-more", text: `${(items.length - MAX_ROWS).toLocaleString()} more. Type above to narrow the list.` }));
    if (!items.length) list.append(el("li", { class: "results-more", text: current.items.length ? "Nothing in the list matches." : current.empty ?? "Nothing found." }));
  }

  // Show results and filter the globe to them. `keep` per layer id decides what stays drawn.
  // `owned`: layers this search turned on itself; they go off again with its results.
  // `pins`: { layer id: [features, options for layers.pin] }, the only data on the globe until this closes.
  function show({ kicker = "Results", title, summary, items, filters = {}, specs = {}, region = null, empty, owned = [], pins = null }) {
    const keep = new Set(owned.filter((id) => current?.owned.includes(id)));
    // A new exact request after another one: the layers hidden then are still the ones to bring back.
    const hidden = pins ? new Set(current?.hidden ?? []) : null;
    const pinned = new Set(Object.keys(current?.pins ?? {}));
    if (pins) for (const st of layers.active()) if (st.layer.mode === "data" && !pinned.has(st.layer.id) && !current?.owned.includes(st.layer.id)) hidden.add(st.layer.id);
    close({ keepPanel: true, keep, restore: !pins });
    if (pins) {
      layers.setLayers([...hidden].filter((id) => !pins[id]), false);
      for (const [id, [features, options]] of Object.entries(pins)) layers.pin(id, features, options);
    }
    current = { title, summary, items, layerIds: Object.keys(pins ?? filters), region, empty, owned, pins, hidden: hidden && [...hidden] };
    document.dispatchEvent(new CustomEvent("earth:results", { detail: { exact: Boolean(pins) } }));
    for (const [id, keep] of Object.entries(filters)) layers.setFilter(id, keep, specs[id] ?? null);
    const search = el("input", { "data-control": "results.filter", type: "search", class: "results-filter", placeholder: `Filter ${items.length.toLocaleString()} results…`, "aria-label": "Filter the results",
      oninput: (event) => paint(event.target.value) });
    panel.replaceChildren(...[
      el("header", { class: "results-head" },
        el("p", { class: "kicker", text: kicker }),
        el("h2", { text: title }),
        el("button", { "data-control": "results.close", type: "button", class: "icon-button box-close", "aria-label": "Close results and show everything", title: "Close and show everything again", text: "×", onclick: () => close() }),
        summary ? el("p", { class: "results-summary", text: summary }) : null),
      items.length > 8 ? search : null,
      el("ul", { class: "results-list" })].filter(Boolean));
    panel.hidden = false;
    paint();
    drawOutline(region);
  }

  // `restore: false` leaves the layers an exact request hid off ("clear everything").
  function close({ keepPanel = false, keep = new Set(), restore = true } = {}) {
    const was = current;
    current = null;
    if (was?.pins) layers.setLayers(Object.keys(was.pins), false);
    else for (const id of was?.layerIds ?? []) layers.setFilter(id, null);
    for (const id of was?.owned ?? []) if (!keep.has(id)) layers.setLayer(id, false);
    if (restore && was?.hidden?.length) layers.setLayers(was.hidden, true);
    if (was?.pins) document.dispatchEvent(new CustomEvent("earth:results", { detail: { exact: false } }));
    clearOutline();
    if (!keepPanel) { panel.hidden = true; panel.replaceChildren(); }
  }

  // A layer turned off takes its results with it.
  document.addEventListener("earth:layeroff", (event) => {
    if (!current?.layerIds.includes(event.detail.id)) return;
    current.layerIds = current.layerIds.filter((id) => id !== event.detail.id);
    // "Turn all off" means all of it, so nothing comes back then.
    if (!current.layerIds.length) close({ restore: !event.detail.batch });
  });

  return { show, close, get open() { return Boolean(current); }, get current() { return current; } };
}
