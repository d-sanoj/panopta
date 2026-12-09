// Imagery time machine: put dated satellite imagery on the globe and compare two dates with a swipe.
//
//   Esri Wayback        every archived release of Esri World Imagery since 2014 (sub-metre in cities), keyless
//   Sentinel-2 yearly   EOX cloudless mosaics 2018–2025, 10 m (2018+ are CC BY-NC-SA 4.0: non-commercial)
//   NASA HLS            Harmonized Landsat Sentinel-2, 30 m, one image per pass day (NASA GIBS), keyless
//   NASA VIIRS          daily true colour of the whole planet, 250 m (NASA GIBS), keyless
//   Latest scenes       the newest low-cloud Sentinel-2 L2A scenes over the camera (Element 84 Earth Search)
//
// Compare mode shows one source/date on the left and another on the right of a draggable divider.

import { Cesium } from "./scene.js";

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
  scene: { name: "Latest Sentinel-2 scene", kind: "scene" },
  // Added at run time when the server has the key:
  // planet: Planet monthly basemaps (PLANET_API_KEY); sh-*: Sentinel Hub renderings (SENTINEL_HUB_CLIENT_ID/SECRET)
};
const SH_NAMES = { truecolor: "true colour", falsecolor: "false colour (vegetation red)", burn: "burn scars (SWIR)", ndvi: "NDVI vegetation", radar: "Sentinel-1 radar (through cloud)" };

const YEARS = [2025, 2024, 2023, 2022, 2021, 2020, 2019, 2018];

export function createTimeMachine(earth, { api, say }) {
  const { viewer, scene } = earth;
  let releases = [];
  let scenes = [];
  let mosaics = [];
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
    if (source === "scene") {
      const item = scenes.find((candidate) => candidate.id === value) ?? scenes[0];
      if (!item) return null;
      const lons = item.corners.map((corner) => corner[0]);
      const lats = item.corners.map((corner) => corner[1]);
      return new Cesium.SingleTileImageryProvider({
        url: item.preview,
        rectangle: Cesium.Rectangle.fromDegrees(Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)),
        tileWidth: 343, tileHeight: 343,
        credit: new Cesium.Credit(`Copernicus Sentinel-2 ${item.datetime.slice(0, 10)} via Element 84 Earth Search`),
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
    side.layer = viewer.imageryLayers.addImageryProvider(made, 1);
    side.layer.splitDirection = compare ? (sideName === "before" ? Cesium.SplitDirection.LEFT : Cesium.SplitDirection.RIGHT) : Cesium.SplitDirection.NONE;
    made.errorEvent?.addEventListener((error) => { error.retry = false; });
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
    if (source === "scene") return (scenes.find((item) => item.id === value) ?? scenes[0])?.datetime?.slice(0, 10) ?? "Scene";
    return "";
  }

  function refreshDivider() {
    divider.hidden = !(active && compare);
    divider.querySelector(".is-left").textContent = labelFor(sides.before);
    divider.querySelector(".is-right").textContent = labelFor(sides.after);
  }

  async function apply() {
    await Promise.all([place("before"), place("after")]);
    refreshDivider();
    render();
  }

  // --- Data ------------------------------------------------------------------------------------
  async function loadProviders() {
    if (providersLoaded) return;
    providersLoaded = true;
    try {
      const data = await (await fetch(`${api}/imagery/providers`)).json();
      mosaics = data.planet ?? [];
      if (mosaics.length) SOURCES.planet = { name: "Planet monthly basemap (4.8 m)", kind: "mosaic" };
      if (data.sentinelhub) for (const mode of data.sentinelhub_modes) SOURCES[`sh-${mode}`] = { name: `Sentinel Hub ${SH_NAMES[mode] ?? mode} (10 m)`, kind: "date" };
    } catch { /* keyless sources only */ }
  }

  async function loadReleases() {
    await loadProviders();
    if (releases.length) return;
    try {
      const response = await fetch(`${api}/imagery/wayback`);
      if (response.ok) releases = await response.json();
    } catch { /* keep empty */ }
    if (releases.length) {
      sides.after.value ??= releases[0].id;
      // A default "before" about five years back.
      const target = `${Number(releases[0].date.slice(0, 4)) - 5}`;
      sides.before.value ??= (releases.find((item) => item.date.startsWith(target)) ?? releases.at(-1)).id;
    }
  }

  async function findScenes() {
    const { lon, lat } = earth.center();
    say?.("Looking for the newest clear Sentinel-2 scenes here…");
    try {
      const response = await fetch(`${api}/imagery/recent?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}`);
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || "No answer");
      scenes = (await response.json()).scenes ?? [];
      if (!scenes.length) { say?.("No low-cloud Sentinel-2 scenes here in the last 45 days."); return; }
      sides.after.source = "scene";
      sides.after.value = scenes[0].id;
      say?.(`Newest clear scene: ${scenes[0].datetime.slice(0, 10)} (${Math.round(scenes[0].cloud_cover)}% cloud).`);
      await apply();
    } catch (error) {
      say?.(`Sentinel-2 search failed: ${error.message}`);
    }
  }

  // --- Panel -----------------------------------------------------------------------------------
  const panel = el("div", { class: "tm" });

  function valuePicker(sideName) {
    const side = sides[sideName];
    const kind = SOURCES[side.source].kind;
    const onchange = (event) => { side.value = event.target.value; apply(); };
    if (kind === "release") {
      return el("select", { onchange, "aria-label": `${sideName} date` },
        ...releases.map((item) => el("option", { value: item.id, selected: String(item.id) === String(side.value ?? releases[0]?.id) }, item.date)));
    }
    if (kind === "year") {
      return el("select", { onchange, "aria-label": `${sideName} year` },
        ...YEARS.map((year) => el("option", { value: year, selected: String(year) === String(side.value ?? YEARS[0]) }, String(year))));
    }
    if (kind === "mosaic") {
      return el("select", { onchange, "aria-label": `${sideName} month` },
        ...mosaics.map((item) => el("option", { value: item.name, selected: item.name === (side.value ?? mosaics[0]?.name) }, item.date.slice(0, 7))));
    }
    if (kind === "date") {
      const fallback = side.source === "hls" ? day(5) : day(1);
      const input = el("input", { type: "date", value: side.value ?? fallback, max: day(0), min: side.source === "hls" ? "2015-11-28" : side.source === "sh-radar" ? "2014-10-03" : side.source.startsWith("sh-") ? "2015-07-01" : "2012-01-19", onchange, "aria-label": `${sideName} day` });
      const step = (delta) => () => {
        const next = new Date(`${input.value}T00:00:00Z`);
        next.setUTCDate(next.getUTCDate() + delta);
        side.value = next.toISOString().slice(0, 10);
        apply();
      };
      return el("span", { class: "tm-date" }, el("button", { type: "button", class: "chip", onclick: step(-1), "aria-label": "Previous day" }, "‹"), input,
        el("button", { type: "button", class: "chip", onclick: step(1), "aria-label": "Next day" }, "›"));
    }
    if (kind === "scene") {
      if (!scenes.length) return el("button", { type: "button", class: "button", onclick: findScenes }, "Find scenes here");
      return el("select", { onchange, "aria-label": `${sideName} scene` },
        ...scenes.map((item) => el("option", { value: item.id, selected: item.id === (side.value ?? scenes[0].id) },
          `${item.datetime.slice(0, 10)} · ${Math.round(item.cloud_cover ?? 0)}% cloud`)));
    }
    return null;
  }

  function sideRow(sideName, title) {
    const side = sides[sideName];
    return el("fieldset", { class: "tm-side" },
      el("legend", {}, title),
      el("select", {
        "aria-label": `${title} source`,
        onchange: (event) => { side.source = event.target.value; side.value = null; if (side.source === "scene" && !scenes.length) findScenes(); else apply(); },
      }, ...Object.entries(SOURCES).map(([id, source]) => el("option", { value: id, selected: id === side.source }, source.name))),
      valuePicker(sideName));
  }

  function render() {
    panel.replaceChildren(...[
      el("p", { class: "drawer-note" }, "Dated satellite imagery over the terrain. Compare two dates with the swipe divider."),
      el("label", { class: "switch" },
        el("input", { type: "checkbox", checked: active, onchange: async (event) => { active = event.target.checked; if (active) await loadReleases(); apply(); } }),
        el("span", {}, "Show dated imagery")),
      el("label", { class: "switch" },
        el("input", { type: "checkbox", checked: compare, onchange: async (event) => { compare = event.target.checked; if (compare) { active = true; await loadReleases(); } apply(); } }),
        el("span", {}, "Before / after swipe")),
      compare ? sideRow("before", "Before (left)") : null,
      sideRow("after", compare ? "After (right)" : "Imagery"),
      el("div", { class: "actions" },
        el("button", { type: "button", class: "button is-primary", onclick: findScenes }, "Newest clear image here"),
        el("button", { type: "button", class: "button", onclick: () => { active = false; compare = false; apply(); } }, "Clear")),
      el("p", { class: "drawer-fine" },
        "Wayback: Esri, Maxar, Earthstar Geographics. Sentinel-2 mosaics: EOX (2018+ non-commercial). HLS and VIIRS: NASA GIBS. Scenes: Copernicus Sentinel-2 via Element 84."),
    ].filter(Boolean));
  }
  render();

  return {
    panel,
    async open() { await loadReleases(); render(); },
    findScenes,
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
      active = Boolean(state.active); compare = Boolean(state.compare);
      if (state.split) setSplit(state.split);
      await apply();
    },
  };
}
