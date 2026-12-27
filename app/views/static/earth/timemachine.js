// Imagery time machine: put dated satellite imagery on the globe and compare two dates with a swipe.
//
//   Esri Wayback        every archived release of Esri World Imagery since 2014 (sub-metre in cities), keyless
//   Sentinel-2 yearly   EOX cloudless mosaics 2018–2025, 10 m (2018+ are CC BY-NC-SA 4.0: non-commercial)
//   NASA HLS            Harmonized Landsat Sentinel-2, 30 m, one image per pass day (NASA GIBS), keyless
//   NASA VIIRS          daily true colour of the whole planet, 250 m (NASA GIBS), keyless
//   Recent imagery      every capture of the view in the last 30 days, newest first: Sentinel-2 at 10 m
//                       (rendered by this server from the scenes' COGs), NASA HLS Sentinel-2/Landsat at 30 m
//                       and VIIRS at 250 m, with cloud cover and coverage; a best pick; A/B compare
//
// Compare mode shows one source/date on the left and another on the right of a draggable divider.

import { Cesium } from "./scene.js";
import { getJSON } from "./net.js";
import { BANDS, placeImagery } from "./layermodel.js";

const GIBS = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best";
const day = (offset) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

export const SOURCES = {
  wayback: { name: "Esri Wayback (high resolution)", kind: "release" },
  s2year: { name: "Sentinel-2 yearly mosaic (10 m)", kind: "year" },
  hls: { name: "NASA HLS daily (30 m)", kind: "date" },
  viirs: { name: "NASA VIIRS daily (250 m)", kind: "date" },
  recent: { name: "Recent imagery (last 30 days)", kind: "recent" },
  // Added at run time when the server has the key:
  // planet: Planet monthly basemaps (PLANET_API_KEY); sh-*: Sentinel Hub renderings (SENTINEL_HUB_CLIENT_ID/SECRET)
};
const SH_NAMES = { truecolor: "true colour", falsecolor: "false colour (vegetation red)", burn: "burn scars (SWIR)", ndvi: "NDVI vegetation", radar: "Sentinel-1 radar (through cloud)" };

const YEARS = [2025, 2024, 2023, 2022, 2021, 2020, 2019, 2018];

export function createTimeMachine(earth, { api, say }) {
  const { viewer, scene } = earth;
  let releases = [];
  let mosaics = [];
  // Recent imagery search: the area searched, its results (newest first) and the filters.
  const recent = { bbox: null, results: [], best: null, before: null, notes: [], cloud: 100, detail: "all", sort: "newest", busy: false, error: null };
  const recentById = (id) => recent.results.find((item) => item.id === id);
  let providersLoaded = false;
  const sides = {
    before: { source: "wayback", value: null, layer: null },
    after: { source: "wayback", value: null, layer: null },
  };
  let compare = false;
  let active = false;

  // --- Providers -------------------------------------------------------------------------------
  function provider(side) {
    const { source, value } = side;
    if (source === "wayback") {
      const release = releases.find((item) => String(item.id) === String(value)) ?? releases[0];
      if (!release) return null;
      return new Cesium.UrlTemplateImageryProvider({ url: release.url, maximumLevel: 19, credit: new Cesium.Credit(`Esri World Imagery Wayback ${release.date}`) });
    }
    if (source === "s2year") {
      const year = value ?? YEARS[0];
      return new Cesium.UrlTemplateImageryProvider({
        url: `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-${year}_3857/default/g/{z}/{y}/{x}.jpg`,
        maximumLevel: 15,
        credit: new Cesium.Credit(`Sentinel-2 cloudless ${year} by EOX IT Services GmbH (contains modified Copernicus Sentinel data ${year})`),
      });
    }
    if (source === "hls") {
      const date = value ?? day(5);
      return new Cesium.UrlTemplateImageryProvider({
        url: `${GIBS}/HLS_S30_Nadir_BRDF_Adjusted_Reflectance/default/${date}/GoogleMapsCompatible_Level12/{z}/{y}/{x}.png`,
        maximumLevel: 12, credit: new Cesium.Credit(`NASA HLS ${date} (NASA GIBS)`),
      });
    }
    if (source === "viirs") {
      const date = value ?? day(1);
      return new Cesium.UrlTemplateImageryProvider({
        url: `${GIBS}/VIIRS_SNPP_CorrectedReflectance_TrueColor/default/${date}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`,
        maximumLevel: 9, credit: new Cesium.Credit(`NASA VIIRS ${date} (NASA GIBS)`),
      });
    }
    if (source === "planet") {
      const mosaic = mosaics.find((item) => item.name === value) ?? mosaics[0];
      if (!mosaic) return null;
      return new Cesium.UrlTemplateImageryProvider({ url: `${location.origin}${api}/tiles/planet/${mosaic.name}/{z}/{x}/{y}.png`, maximumLevel: 18,
        credit: new Cesium.Credit(`Planet Labs PBC basemap ${mosaic.date.slice(0, 7)}`) });
    }
    if (source.startsWith("sh-")) {
      const date = value ?? day(1);
      return new Cesium.UrlTemplateImageryProvider({ url: `${location.origin}${api}/tiles/sentinelhub/${source.slice(3)}/${date}/{z}/{x}/{y}.png`,
        minimumLevel: 0, maximumLevel: 16, credit: new Cesium.Credit(`Copernicus Sentinel data ${date.slice(0, 4)}, Sentinel Hub (CDSE)`) });
    }
    if (source === "recent") {
      const item = recentById(value) ?? recentById(recent.best);
      if (!item) return null;
      const url = item.tiles.startsWith("/") ? `${location.origin}${item.tiles}` : item.tiles;
      const [w, s0, e, n] = item.bounds ?? recent.bbox;
      return new Cesium.UrlTemplateImageryProvider({
        url, minimumLevel: item.min_zoom, maximumLevel: item.max_zoom,
        rectangle: Cesium.Rectangle.fromDegrees(Math.max(-180, w), Math.max(-85, s0), Math.min(180, e), Math.min(85, n)),
        credit: new Cesium.Credit(item.credit),
      });
    }
    return null;
  }

  async function place(sideName) {
    const side = sides[sideName];
    if (side.layer) viewer.imageryLayers.remove(side.layer, true);
    side.layer = null;
    if (!active || (sideName === "before" && !compare)) return;
    let made;
    try { made = await Promise.resolve(provider(side)); } catch { made = null; }
    if (!made) return;
    // Dated imagery sits just above the basemap, below data overlays.
    side.layer = placeImagery(viewer.imageryLayers, new Cesium.ImageryLayer(made), BANDS.dated);
    side.layer.splitDirection = compare ? (sideName === "before" ? Cesium.SplitDirection.LEFT : Cesium.SplitDirection.RIGHT) : Cesium.SplitDirection.NONE;
    made.errorEvent?.addEventListener((error) => { error.retry = false; });
  }

  // The outline of what the shown recent image(s) cover.
  let outline = null;
  function drawFootprints() {
    if (outline) { viewer.dataSources.remove(outline, true); outline = null; }
    if (!active) return;
    const shown = ["after", ...(compare ? ["before"] : [])].map((name) => sides[name]).filter((side) => side.source === "recent").map((side) => recentById(side.value ?? recent.best)).filter(Boolean);
    if (!shown.length) return;
    outline = new Cesium.CustomDataSource("recent-footprints");
    const material = Cesium.Color.fromCssColorString("#ffd166").withAlpha(0.35);
    for (const item of shown) {
      for (const polygon of item.footprint?.coordinates ?? []) {
        const ring = polygon[0];
        if (ring?.length > 2) outline.entities.add({ polyline: { positions: Cesium.Cartesian3.fromDegreesArray(ring.flat()), width: 1, material, clampToGround: true } });
      }
    }
    viewer.dataSources.add(outline);
  }

  // --- Swipe divider ---------------------------------------------------------------------------
  const divider = el("div", { class: "swipe", hidden: true, role: "separator", "aria-label": "Drag to compare", "aria-orientation": "vertical" },
    el("span", { class: "swipe-label is-left" }), el("span", { class: "swipe-handle" }, "⟷"), el("span", { class: "swipe-label is-right" }));
  document.querySelector("#viewer").append(divider);
  function setSplit(fraction) {
    scene.splitPosition = Math.max(0.02, Math.min(0.98, fraction));
    divider.style.left = `${scene.splitPosition * 100}%`;
  }
  divider.addEventListener("pointerdown", (event) => {
    divider.setPointerCapture(event.pointerId);
    const rect = viewer.container.getBoundingClientRect();
    const move = (e) => setSplit((e.clientX - rect.left) / rect.width);
    const up = () => { divider.removeEventListener("pointermove", move); divider.removeEventListener("pointerup", up); };
    divider.addEventListener("pointermove", move);
    divider.addEventListener("pointerup", up);
  });
  setSplit(0.5);

  function labelFor(side) {
    const { source, value } = side;
    if (source === "wayback") return (releases.find((item) => String(item.id) === String(value)) ?? releases[0])?.date ?? "Wayback";
    if (source === "s2year") return `Sentinel-2 ${value ?? YEARS[0]}`;
    if (source === "planet") return `Planet ${(mosaics.find((item) => item.name === value) ?? mosaics[0])?.date.slice(0, 7) ?? ""}`;
    if (source.startsWith("sh-")) return `${SH_NAMES[source.slice(3)] ?? "Sentinel"} ${value ?? day(1)}`;
    if (source === "hls") return `HLS ${value ?? day(5)}`;
    if (source === "viirs") return `VIIRS ${value ?? day(1)}`;
    if (source === "recent") { const item = recentById(value ?? recent.best); return item ? `${item.sensor} ${item.day}` : "Recent"; }
    return "";
  }

  function refreshDivider() {
    divider.hidden = !(active && compare);
    divider.querySelector(".is-left").textContent = labelFor(sides.before);
    divider.querySelector(".is-right").textContent = labelFor(sides.after);
  }

  async function apply() {
    await Promise.all([place("before"), place("after")]);
    drawFootprints();
    refreshDivider();
    render();
  }

  // --- Data ------------------------------------------------------------------------------------
  async function loadProviders() {
    if (providersLoaded) return;
    providersLoaded = true;
    try {
      const data = await getJSON(`${api}/imagery/providers`);
      mosaics = data.planet ?? [];
      if (mosaics.length) SOURCES.planet = { name: "Planet monthly basemap (4.8 m)", kind: "mosaic" };
      if (data.sentinelhub) for (const mode of data.sentinelhub_modes) SOURCES[`sh-${mode}`] = { name: `Sentinel Hub ${SH_NAMES[mode] ?? mode} (10 m)`, kind: "date" };
    } catch { /* keyless sources only */ }
  }

  async function loadReleases() {
    await loadProviders();
    if (releases.length) return;
    try {
      releases = (await getJSON(`${api}/imagery/wayback`)) ?? [];
    } catch { /* keep empty */ }
    if (releases.length) {
      sides.after.value ??= releases[0].id;
      // A default "before" about five years back.
      const target = `${Number(releases[0].date.slice(0, 4)) - 5}`;
      sides.before.value ??= (releases.find((item) => item.date.startsWith(target)) ?? releases.at(-1)).id;
    }
  }

  // The area to search: what the camera sees (a central 200 km square when it sees too much).
  function viewBox() {
    const rect = viewer.camera.computeViewRectangle();
    const { lon, lat } = earth.center();
    if (rect) {
      const box = [rect.west, rect.south, rect.east, rect.north].map((v) => Cesium.Math.toDegrees(v));
      if (box[0] < box[2] && box[2] - box[0] <= 18 && box[3] - box[1] <= 18) return box;
    }
    const dLat = 0.9, dLon = 0.9 / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
    return [lon - dLon, Math.max(-85, lat - dLat), lon + dLon, Math.min(85, lat + dLat)];
  }

  // Search recent imagery over an area (the view by default) and show the best pick.
  async function searchRecent(bbox = viewBox(), { show = true } = {}) {
    recent.busy = true; recent.error = null;
    render();
    try {
      const box = bbox.map((v) => v.toFixed(3)).join(",");
      const data = await getJSON(`${api}/imagery/latest?bbox=${box}`);
      Object.assign(recent, { bbox: data.bbox, results: data.results, best: data.best, before: data.before ?? null, notes: data.notes ?? [] });
      if (show && data.best) { sides.after = { source: "recent", value: data.best, layer: sides.after.layer }; active = true; }
      return { ...data, pick: recentById(data.best) };
    } catch (error) {
      recent.error = error.message;
      throw error;
    } finally {
      recent.busy = false;
      if (show) await apply(); else render();
    }
  }

  async function findScenes() {
    say?.("Looking for the newest clear satellite image here…");
    try {
      const { pick } = await searchRecent();
      say?.(pick ? `Newest clear image: ${pick.sensor}, ${pick.day}${pick.cloud != null ? `, ${pick.cloud}% cloud` : ""} (${pick.resolution_m} m).` : "No recent image covers this view.");
    } catch (error) {
      say?.(`Imagery search failed: ${error.message}`);
    }
  }

  // Before/after in one step: the start pick on the right, the clearest earlier pass like it on the left.
  async function compareRecent(beforeId = recent.before, afterId = recent.best) {
    if (!recent.results.length) await searchRecent(undefined, { show: false });
    beforeId ??= recent.before; afterId ??= recent.best;
    if (!beforeId || !afterId) { say?.("There is no earlier clear image here to compare with."); return false; }
    sides.after = { source: "recent", value: afterId, layer: sides.after.layer };
    sides.before = { source: "recent", value: beforeId, layer: sides.before.layer };
    active = true; compare = true;
    await apply();
    return true;
  }

  // One bar per day of the search window: how clear that day's clearest pass was (taller = clearer),
  // so the good days stand out at a glance. Click a bar to show that day's clearest image.
  function dayStrip() {
    const byDay = new Map();
    for (const item of recent.results) {
      if (item.product === "viirs" || item.coverage < 50) continue;
      const known = byDay.get(item.day);
      const cloud = item.cloud ?? 100;
      if (!known || cloud < (known.cloud ?? 100) || (cloud === (known.cloud ?? 100) && item.resolution_m < known.resolution_m)) byDay.set(item.day, item);
    }
    const days = [];
    const today = new Date();
    for (let back = 29; back >= 0; back--) {
      const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - back));
      days.push(d.toISOString().slice(0, 10));
    }
    const shown = sides.after.source === "recent" && active ? sides.after.value ?? recent.best : null;
    const bars = days.map((key) => {
      const item = byDay.get(key);
      const clear = item ? Math.max(0.08, 1 - (item.cloud ?? 100) / 100) : 0;
      const colour = !item ? "transparent" : (item.cloud ?? 100) <= 10 ? "var(--accent, #7ae5ff)" : (item.cloud ?? 100) <= 40 ? "#9fb3c2" : "#56626d";
      const bar = el("button", { "data-control": "imagery.day", 
        type: "button", class: "day-bar", disabled: !item,
        title: item ? `${key}: ${item.sensor}, ${item.cloud ?? "?"}% cloud, ${item.resolution_m} m` : `${key}: no pass`,
        "aria-label": item ? `${key}, ${item.cloud ?? "unknown"} percent cloud` : `${key}, no pass`,
        onclick: () => item && showRecent(item.id, "after"),
      });
      Object.assign(bar.style, { flex: "1 1 0", minWidth: "0", height: "34px", padding: "0", border: "0", background: "none",
        display: "flex", alignItems: "flex-end", cursor: item ? "pointer" : "default",
        outline: item && item.id === shown ? "1px solid var(--accent, #7ae5ff)" : "none", outlineOffset: "1px" });
      const fill = el("span", {});
      Object.assign(fill.style, { display: "block", width: "100%", height: `${Math.round(clear * 100)}%`, background: colour, borderRadius: "2px 2px 0 0",
        boxShadow: item && item.id === recent.best ? "0 0 0 1px #fff inset" : "none" });
      bar.append(fill);
      return bar;
    });
    const strip = el("div", { class: "day-strip", role: "group", "aria-label": "Clearest pass per day, last 30 days" }, ...bars);
    Object.assign(strip.style, { display: "flex", gap: "2px", alignItems: "flex-end", margin: "8px 0 2px", borderBottom: "1px solid var(--line, #2a3640)" });
    const scale = el("div", { class: "drawer-fine" }, el("span", {}, new Date(`${days[0]}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric" })),
      el("span", {}, "taller = clearer"), el("span", {}, "today"));
    Object.assign(scale.style, { display: "flex", justifyContent: "space-between", margin: "0 0 6px" });
    return [strip, scale];
  }

  function startHere() {
    const best = recentById(recent.best);
    if (!best) return null;
    const before = recentById(recent.before);
    const when = (item) => new Date(`${item.day}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    return el("div", { class: "drawer-note start-here" },
      el("strong", {}, "Start here: "),
      `${best.sensor}, ${when(best)}${best.cloud != null ? `, ${best.cloud}% cloud` : ""}, ${best.resolution_m} m. `,
      el("button", { "data-control": "imagery.show-best", type: "button", class: "chip", onclick: () => showRecent(best.id, "after") }, "Show"),
      " ",
      before ? el("button", { "data-control": "imagery.compare-best", type: "button", class: "chip", title: `${before.sensor}, ${when(before)}${before.cloud != null ? `, ${before.cloud}% cloud` : ""}`, onclick: () => compareRecent() },
        `Compare with ${when(before)}`) : null);
  }

  function showRecent(id, sideName = "after") {
    sides[sideName] = { source: "recent", value: id, layer: sides[sideName].layer };
    active = true;
    if (sideName === "before") compare = true;
    apply();
  }

  // --- Panel -----------------------------------------------------------------------------------
  const panel = el("div", { class: "tm" });

  function valuePicker(sideName) {
    const side = sides[sideName];
    const kind = SOURCES[side.source].kind;
    const onchange = (event) => { side.value = event.target.value; apply(); };
    if (kind === "release") {
      return el("select", { "data-control": "imagery.date", onchange, "aria-label": `${sideName} date` },
        ...releases.map((item) => el("option", { value: item.id, selected: String(item.id) === String(side.value ?? releases[0]?.id) }, item.date)));
    }
    if (kind === "year") {
      return el("select", { "data-control": "imagery.date", onchange, "aria-label": `${sideName} year` },
        ...YEARS.map((year) => el("option", { value: year, selected: String(year) === String(side.value ?? YEARS[0]) }, String(year))));
    }
    if (kind === "mosaic") {
      return el("select", { "data-control": "imagery.date", onchange, "aria-label": `${sideName} month` },
        ...mosaics.map((item) => el("option", { value: item.name, selected: item.name === (side.value ?? mosaics[0]?.name) }, item.date.slice(0, 7))));
    }
    if (kind === "date") {
      const fallback = side.source === "hls" ? day(5) : day(1);
      const input = el("input", { "data-control": "imagery.date", type: "date", value: side.value ?? fallback, max: day(0), min: side.source === "hls" ? "2015-11-28" : side.source === "sh-radar" ? "2014-10-03" : side.source.startsWith("sh-") ? "2015-07-01" : "2012-01-19", onchange, "aria-label": `${sideName} day` });
      const step = (delta) => () => {
        const next = new Date(`${input.value}T00:00:00Z`);
        next.setUTCDate(next.getUTCDate() + delta);
        side.value = next.toISOString().slice(0, 10);
        apply();
      };
      return el("span", { class: "tm-date" }, el("button", { "data-control": "imagery.day-step", type: "button", class: "chip", onclick: step(-1), "aria-label": "Previous day" }, "‹"), input,
        el("button", { "data-control": "imagery.day-step", type: "button", class: "chip", onclick: step(1), "aria-label": "Next day" }, "›"));
    }
    if (kind === "recent") {
      if (!recent.results.length) return el("button", { "data-control": "imagery.search", type: "button", class: "button", onclick: findScenes }, "Search this view");
      return el("select", { "data-control": "imagery.scene", onchange, "aria-label": `${sideName} image` },
        ...recent.results.map((item) => el("option", { value: item.id, selected: item.id === (side.value ?? recent.best) },
          `${item.day} · ${item.sensor} · ${item.resolution_m} m${item.cloud != null ? ` · ${item.cloud}% cloud` : ""}`)));
    }
    return null;
  }

  function sideRow(sideName, title) {
    const side = sides[sideName];
    return el("fieldset", { class: "tm-side" },
      el("legend", {}, title),
      el("select", { "data-control": "imagery.source", 
        "aria-label": `${title} source`,
        onchange: (event) => { side.source = event.target.value; side.value = null; if (side.source === "recent" && !recent.results.length) findScenes(); else apply(); },
      }, ...Object.entries(SOURCES).map(([id, source]) => el("option", { value: id, selected: id === side.source }, source.name))),
      valuePicker(sideName));
  }

  const CLOUDS = [[100, "Any"], [50, "≤50%"], [20, "≤20%"], [10, "≤10%"]];
  const DETAILS = [["all", "All"], ["10", "10 m"], ["30", "30 m"], ["250", "250 m"]];
  function thumbOf(item) {
    if (item.thumbnail) return item.thumbnail;
    // NASA tiles have no preview: use the one map tile at the area's centre.
    const [w, s0, e, n] = recent.bbox;
    const lon = (w + e) / 2, lat = (s0 + n) / 2;
    const z = Math.max(0, Math.min(item.max_zoom, Math.floor(Math.log2(360 / Math.max(0.01, e - w))) + 1));
    const x = Math.floor(((lon + 180) / 360) * 2 ** z);
    const y = Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z);
    return item.tiles.replace("{z}", z).replace("{x}", x).replace("{y}", y);
  }
  function recentSection() {
    const shownId = (name) => (sides[name].source === "recent" && (active && (name === "after" || compare)) ? sides[name].value ?? recent.best : null);
    const visible = recent.results.filter((item) => (recent.detail === "all" || String(item.resolution_m) === recent.detail)
      && (recent.cloud >= 100 || (item.cloud != null && item.cloud <= recent.cloud) || (item.cloud == null && item.product === "viirs" && recent.cloud >= 100)));
    if (recent.sort === "clearest") visible.sort((a, b) => (a.cloud ?? 101) - (b.cloud ?? 101) || a.resolution_m - b.resolution_m || b.day.localeCompare(a.day));
    const chips = (id, options, value, set) => el("div", { class: "segmented recent-chips" }, ...options.map(([v, label]) =>
      el("button", { "data-control": id, type: "button", class: String(v) === String(value) ? "is-on" : "", onclick: () => { set(v); render(); } }, label)));
    const card = (item) => {
      const a = shownId("before") === item.id, b = shownId("after") === item.id;
      return el("li", { class: `recent-card${b ? " is-shown" : ""}${a ? " is-before" : ""}${item.id === recent.best ? " is-best" : ""}` },
        el("button", { "data-control": "imagery.show-scene", type: "button", class: "recent-pick", onclick: () => showRecent(item.id, "after"), title: "Show on the globe" },
          el("img", { src: thumbOf(item), alt: "", loading: "lazy", onerror: (event) => { event.target.style.visibility = "hidden"; } }),
          el("span", { class: "recent-day" }, new Date(`${item.day}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric" })),
          el("span", { class: "recent-meta" }, `${item.sensor} · ${item.resolution_m} m`),
          el("span", { class: "recent-meta" }, [item.cloud != null ? `${item.cloud}% cloud` : "daily mosaic", item.coverage < 100 ? `${item.coverage}% of view` : null].filter(Boolean).join(" · ")),
          item.id === recent.best ? el("span", { class: "recent-badge" }, "Start here") : item.id === recent.before ? el("span", { class: "recent-badge" }, "Before") : null),
        el("button", { "data-control": "imagery.compare-scene", type: "button", class: "recent-ab", title: "Compare: put this on the left of the swipe", onclick: () => showRecent(item.id, "before") }, a ? "A ✓" : "A"));
    };
    return el("section", { class: "recent" },
      el("div", { class: "recent-head" },
        el("h3", {}, "Recent imagery"),
        el("button", { "data-control": "imagery.search", type: "button", class: "button is-primary", onclick: () => findScenes(), disabled: recent.busy }, recent.busy ? "Searching…" : recent.results.length ? "Search this view again" : "Search this view")),
      el("p", { class: "drawer-fine" }, "Every satellite pass over the view in the last 30 days. Click one to drape it; A puts it on the left of a before/after swipe."),
      ...(recent.results.length ? dayStrip() : []),
      recent.results.length ? startHere() : null,
      recent.results.length ? chips("imagery.sort", [["newest", "Newest"], ["clearest", "Clearest"]], recent.sort, (v) => { recent.sort = v; }) : null,
      recent.results.length ? chips("imagery.cloud", CLOUDS, recent.cloud, (v) => { recent.cloud = v; }) : null,
      recent.results.length ? chips("imagery.detail", DETAILS, recent.detail, (v) => { recent.detail = v; }) : null,
      recent.error ? el("p", { class: "drawer-note" }, recent.error) : null,
      ...recent.notes.map((note) => el("p", { class: "drawer-fine" }, note)),
      recent.results.length ? el("ul", { class: "recent-list" }, ...visible.map(card)) : null,
      recent.results.length && !visible.length ? el("p", { class: "drawer-fine" }, "Nothing matches these filters.") : null);
  }

  function render() {
    panel.replaceChildren(...[
      recentSection(),
      el("p", { class: "drawer-note" }, "Dated satellite imagery over the terrain. Compare two dates with the swipe divider."),
      el("label", { class: "switch" },
        el("input", { "data-control": "imagery.on", type: "checkbox", checked: active, onchange: async (event) => { active = event.target.checked; if (active) await loadReleases(); apply(); } }),
        el("span", {}, "Show dated imagery")),
      el("label", { class: "switch" },
        el("input", { "data-control": "imagery.compare", type: "checkbox", checked: compare, onchange: async (event) => { compare = event.target.checked; if (compare) { active = true; await loadReleases(); } apply(); } }),
        el("span", {}, "Before / after swipe")),
      compare ? sideRow("before", "Before (left)") : null,
      sideRow("after", compare ? "After (right)" : "Imagery"),
      el("div", { class: "actions" },
        el("button", { "data-control": "imagery.clear", type: "button", class: "button", onclick: () => { active = false; compare = false; apply(); } }, "Clear")),
      el("p", { class: "drawer-fine" },
        "Wayback: Esri, Maxar, Earthstar Geographics. Sentinel-2 mosaics: EOX (2018+ non-commercial). HLS and VIIRS: NASA GIBS. Recent Sentinel-2: Copernicus (ESA) via Element 84 Earth Search and AWS Open Data."),
    ].filter(Boolean));
  }
  render();

  return {
    panel,
    async open() { await loadReleases(); render(); },
    findScenes,
    searchRecent,
    showRecent,
    compareRecent,
    get recent() { return recent; },
    viewBox,
    /** Take the dated imagery off the globe. Gives the way back, or null when there was none. */
    clear() {
      if (!active) return null;
      const was = compare;
      active = false; compare = false;
      void apply();
      return () => { active = true; compare = was; void apply(); };
    },
    async compareYears(before, after) {
      await loadReleases();
      const pick = (year) => (releases.find((item) => item.date.startsWith(String(year))) ?? releases.at(-1))?.id;
      sides.before = { source: "wayback", value: pick(before), layer: sides.before.layer };
      sides.after = { source: "wayback", value: pick(after), layer: sides.after.layer };
      active = true; compare = true;
      await apply();
    },
    // Scene files store and restore the time machine.
    snapshot() { return { active, compare, split: scene.splitPosition, before: { source: sides.before.source, value: sides.before.value }, after: { source: sides.after.source, value: sides.after.value } }; },
    async restore(state) {
      if (!state) return;
      await loadReleases();
      Object.assign(sides.before, state.before); Object.assign(sides.after, state.after);
      for (const side of [sides.before, sides.after]) if (!SOURCES[side.source]) { side.source = "wayback"; side.value = null; } // retired sources
      active = Boolean(state.active); compare = Boolean(state.compare);
      if (state.split) setSplit(state.split);
      await apply();
    },
  };
}
