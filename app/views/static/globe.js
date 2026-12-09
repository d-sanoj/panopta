import { Map } from "./vendor/maplibre-gl.mjs";
import { createSplash, mapSettled, warm } from "./splash.js";
const splash = createSplash();
const streetModule = new URL("./street.js", import.meta.url);
streetModule.search = new URL(import.meta.url).search;
const { attachStreetDetail, BUILDING_ZOOM, STREET_ZOOM, TERRAIN_ZOOM } = await import(streetModule.href);
const dataModule = new URL("./data-layers.js", import.meta.url);
dataModule.search = streetModule.search;
const { mountDataLayers } = await import(dataModule.href);
const opticsModule = new URL("./optics.js", import.meta.url);
opticsModule.search = streetModule.search;
const { mountOptics } = await import(opticsModule.href);
const controlsModule = new URL("./controls.js", import.meta.url);
controlsModule.search = streetModule.search;
const { mountControls } = await import(controlsModule.href);
const trackingModule = new URL("./tracking.js", import.meta.url);
trackingModule.search = streetModule.search;
const { mountTracking } = await import(trackingModule.href);
const weatherModule = new URL("./weather.js", import.meta.url);
weatherModule.search = streetModule.search;
const { mountWeather } = await import(weatherModule.href);
const skyModule = new URL("./sky3d.js", import.meta.url);
skyModule.search = streetModule.search;
const { mountSky } = await import(skyModule.href);
const dayNightModule = new URL("./daynight.js", import.meta.url);
dayNightModule.search = streetModule.search;
const { mountDayNight } = await import(dayNightModule.href);
const radioModule = new URL("./radio.js", import.meta.url);
radioModule.search = streetModule.search;
const { mountRadio } = await import(radioModule.href);
const toolsModule = new URL("./tools.js", import.meta.url);
toolsModule.search = streetModule.search;
const { mountTools } = await import(toolsModule.href);
const photorealModule = new URL("./photoreal.js", import.meta.url);
photorealModule.search = streetModule.search;
const { mountPhotoreal } = await import(photorealModule.href);

const CITY_ZOOM = 16.35;
const TILT_PITCH = 58;

const status = document.querySelector("#status");
const container = document.querySelector("#map");
const countryPanel = document.querySelector("#country");
const coordinateOutput = document.querySelector("#coordinates");

async function readJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (HTTP ${response.status})`);
  return response.json();
}

function coordinateGrid() {
  const lines = [];
  for (let longitude = -180; longitude < 180; longitude += 30) {
    lines.push(Array.from({ length: 35 }, (_, index) => [longitude, -85 + index * 5]));
  }
  for (let latitude = -60; latitude <= 60; latitude += 30) {
    lines.push(Array.from({ length: 73 }, (_, index) => [-180 + index * 5, latitude]));
  }
  return {
    type: "Feature",
    geometry: { type: "MultiLineString", coordinates: lines },
    properties: {},
  };
}

function countryOpacity(outline) {
  return ["case", ["boolean", ["feature-state", "selected"], false], outline ? 1 : 0.48, outline ? 1 : 0.035];
}

function globeStyle(countries, imageryTileUrl) {
  return {
    version: 8,
    projection: { type: "globe" },
    sky: {
      "sky-color": "#162535",
      "horizon-color": "#669ee4",
      "fog-color": "#1b354b",
      "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 0.78, 4, 0],
      "fog-ground-blend": 0,
    },
    sources: {
      imagery: {
        type: "raster",
        tiles: [`${location.origin}${imageryTileUrl}`],
        tileSize: 512,
        maxzoom: 3,
      },
      esri: {
        type: "raster", tileSize: 256, maxzoom: 19,
        tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
      },
      osm: { type: "raster", tileSize: 256, maxzoom: 19, tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"] },
      countries: { type: "geojson", data: countries },
      graticule: { type: "geojson", data: coordinateGrid() },
    },
    layers: [
      { id: "ocean", type: "background", paint: { "background-color": "#081723" } },
      {
        id: "imagery", type: "raster", source: "imagery", layout: { visibility: "none" },
        paint: {
          "raster-brightness-min": 0.035,
          "raster-brightness-max": 0.88,
          "raster-saturation": -0.18,
          "raster-contrast": 0.08,
          "raster-fade-duration": 0,
        },
      },
      { id: "basemap-esri", type: "raster", source: "esri", layout: { visibility: "visible" }, paint: { "raster-fade-duration": 0 } },
      {
        id: "basemap-osm", type: "raster", source: "osm", layout: { visibility: "none" },
        paint: { "raster-fade-duration": 0, "raster-saturation": -0.25, "raster-brightness-max": 0.92 },
      },
      {
        id: "countries", type: "fill", source: "countries",
        paint: {
          "fill-antialias": true,
          "fill-opacity": countryOpacity(false),
          "fill-color": [
            "case", ["boolean", ["feature-state", "selected"], false], "#5aa997",
            ["match", ["get", "region"],
              "Africa", "#39736d",
              "Europe", "#408178",
              "Asia", "#336e69",
              "Americas", "#22484c",
              "Oceania", "#447d70",
              "#406d76"],
          ],
        },
      },
      {
        id: "graticule", type: "line", source: "graticule",
        paint: { "line-color": "#84b8c0", "line-opacity": 0.31, "line-width": 0.65 },
      },
      {
        id: "borders", type: "line", source: "countries",
        paint: {
          "line-color": [
            "case", ["boolean", ["feature-state", "selected"], false], "#c6ffef", "#90bbaf",
          ],
          "line-opacity": 0.43,
          "line-width": ["interpolate", ["linear"], ["zoom"], 0, 0.45, 6, 1.15],
        },
      },
    ],
  };
}

function homeZoom() {
  return Math.log2(Math.min(container.clientWidth, container.clientHeight) / 185);
}

// Home is the country you are in, judged only from coarse hints: a country code a CDN in front of the
// server may pass on, else the browser's time zone, else its language region. No location request.
async function homeCountry(config) {
  try {
    const table = await readJson(new URL("./home-countries.json", import.meta.url));
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const zone = table.zones[timeZone];
    let code = config.country_hint || zone?.[0];
    if (!code) {
      try { code = new Intl.Locale(navigator.language).maximize().region; } catch { /* unknown language tag */ }
    }
    const country = table.countries[code];
    if (country) {
      const [name, west, south, east, north] = country;
      return { name, longitude: (west + east) / 2, latitude: (south + north) / 2, bounds: [[west, south], [east, north]] };
    }
    if (zone && zone[0] === code) return { name: timeZone.split("/").pop().replaceAll("_", " "), longitude: zone[1], latitude: zone[2], zoom: 5 };
  } catch {
    // Fall back to the world view.
  }
  return undefined;
}

// Camera for a viewpoint: countries are fitted to the screen, other viewpoints use a fixed zoom.
function viewpointCamera(map, viewpoint, world) {
  if (viewpoint.bounds) {
    const camera = map.cameraForBounds(viewpoint.bounds, { padding: 48, maxZoom: 5.5 });
    if (camera) return { center: camera.center, zoom: Math.max(camera.zoom, homeZoom()), pitch: 0, bearing: 0 };
  }
  const zoom = viewpoint.zoom ?? (viewpoint === world ? 0 : 0.75) + homeZoom();
  return { center: [viewpoint.longitude, viewpoint.latitude], zoom, pitch: 0, bearing: 0 };
}

function formatCoordinate(value, positive, negative) {
  return `${Math.abs(value).toFixed(2)}° ${value < 0 ? negative : positive}`;
}

function wireControls(map, config) {
  const dataLayers = mountDataLayers(map, document.querySelector(".workspace").dataset.catalogUrl);
  const optics = mountOptics(map, container.parentElement);
  const canvas = map.getCanvas();
  const homeButton = document.querySelector("#home-view");
  const zoomIn = document.querySelector("#zoom-in");
  const zoomOut = document.querySelector("#zoom-out");
  const zoomReadout = document.querySelector("#zoom-level");
  const imagery = document.querySelector("#imagery-mode");
  const outline = document.querySelector("#outline-mode");
  const basemapButtons = [...document.querySelectorAll("[data-basemap]")];
  let basemap = "esri"; // the default: sharp satellite imagery at every zoom
  const tilt = document.querySelector("#tilt");
  const streetStatus = document.querySelector("#street-status");
  const streetCredit = document.querySelector("#street-credit");
  const terrainCredit = document.querySelector("#terrain-credit");
  const imageryCredit = document.querySelector("#imagery-credit");
  const attribution = document.querySelector("#attribution");
  const displayControls = [document.querySelector("#graticule"), document.querySelector("#borders")];
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let selectedCountry;
  let streetState = "idle";
  let setStreetSurface;
  // 3D mode: tilted camera, terrain relief and extruded buildings wherever you zoom. Off is a flat map.
  let mode3d = localStorage.getItem("panopta.3d") !== "0";
  let photorealOn = false; // Google photorealistic tiles drawn (photoreal.js)

  function updateStreetStatus() {
    const atStreetZoom = map.getZoom() >= STREET_ZOOM;
    const showingStreets = atStreetZoom && streetState === "ready";
    container.parentElement.classList.toggle("street-view", showingStreets);
    for (const control of displayControls) control.disabled = showingStreets;
    streetCredit.hidden = !atStreetZoom;
    // Terrain relief and imagery are always on at street zoom.
    const naturalSurface = showingStreets;
    terrainCredit.hidden = !naturalSurface;
    setStreetSurface?.(naturalSurface, mode3d);
    applyBuildings();
    imageryCredit.hidden = basemap === "outline" || (showingStreets && basemap === "bluemarble");
    placeBasemap(showingStreets);
    attribution.hidden = showingStreets;
    streetStatus.hidden = !atStreetZoom || showingStreets;
    if (!streetStatus.hidden) {
      const message = streetState === "unavailable"
        ? "Street tiles unavailable. Showing the world basemap."
        : "Loading street detail…";
      if (streetStatus.textContent !== message) streetStatus.textContent = message;
    }
  }

  function loadStreetDetail() {
    if (streetState !== "idle") return;
    streetState = "loading";
    setStreetSurface = attachStreetDetail(map, config, (state) => {
      streetState = state;
      updateStreetStatus();
    });
    dataLayers.moveToTop();
  }

  function clearCountry(restoreFocus = false) {
    if (selectedCountry === undefined) return;
    map.removeFeatureState({ source: "countries", id: selectedCountry });
    selectedCountry = undefined;
    countryPanel.hidden = true;
    if (restoreFocus) canvas.focus();
  }

  function showCountry(event) {
    // A map tool that takes clicks (draw, measure, routes) owns them while it is open.
    if (window.__globeToolActive?.()) return;
    if (dataLayers.pick(event.point)) {
      clearCountry();
      return;
    }
    if (map.getZoom() >= STREET_ZOOM && streetState === "ready") return;
    const [feature] = map.queryRenderedFeatures(event.point, { layers: ["countries"] });
    clearCountry();
    if (!feature) return;

    selectedCountry = feature.id;
    map.setFeatureState({ source: "countries", id: selectedCountry }, { selected: true });
    document.querySelector("#country-name").textContent = feature.properties.name;
    document.querySelector("#country-region").textContent = feature.properties.subregion;
    countryPanel.hidden = false;
    showCountryFacts(feature.properties.name, selectedCountry);
  }

  // World Bank facts (population, GDP, life expectancy…) under the country name.
  const factsList = document.querySelector("#country-facts");
  async function showCountryFacts(name, id) {
    factsList.replaceChildren();
    factsList.hidden = true;
    try {
      const response = await fetch(`/api/v1/countries/facts?name=${encodeURIComponent(name)}`);
      if (!response.ok || selectedCountry !== id) return;
      const data = await response.json();
      if (selectedCountry !== id) return;
      const rows = [["Capital", data.capital], ["Income group", data.income],
        ...data.facts.map((fact) => [fact.label, `${fact.value} (${fact.year})`])];
      for (const [label, value] of rows) {
        if (!value) continue;
        const term = document.createElement("dt");
        term.textContent = label;
        const detail = document.createElement("dd");
        detail.textContent = value;
        factsList.append(term, detail);
      }
      const link = document.createElement("a");
      link.href = data.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "World Bank data";
      const source = document.createElement("dd");
      source.className = "country-source";
      source.append(link);
      factsList.append(source);
      factsList.hidden = false;
    } catch {
      // Facts are extra; the name and region are already shown.
    }
  }

  function updateCoordinates() {
    const { lng, lat } = map.getCenter().wrap();
    coordinateOutput.textContent =
      `${formatCoordinate(lat, "N", "S")}  /  ${formatCoordinate(lng, "E", "W")}`;
    const zoom = map.getZoom();
    zoomReadout.textContent = zoom.toFixed(2);
    zoomIn.disabled = zoom >= map.getMaxZoom();
    zoomOut.disabled = false; // past the map's limit, zooming out continues into space view
    const tiltLabel = mode3d ? "3D view on (turn off for a flat map)" : "3D view off (turn on for tilt, terrain and buildings)";
    tilt.title = tiltLabel;
    tilt.setAttribute("aria-label", tiltLabel);
    tilt.setAttribute("aria-pressed", String(mode3d));
    if (zoom >= STREET_ZOOM) {
      loadStreetDetail();
      clearCountry();
    }
    updateStreetStatus();
  }

  function focusView(viewpoint) {
    clearCountry();
    const options = viewpointCamera(map, viewpoint, config.world);
    if (reduceMotion.matches) map.jumpTo(options);
    else map.flyTo({ ...options, duration: 1000 });
  }

  function focusCity(city, immediate = false) {
    clearCountry();
    loadStreetDetail();
    const options = {
      center: [city.longitude, city.latitude],
      zoom: CITY_ZOOM,
      pitch: mode3d ? TILT_PITCH : 0,
      bearing: city.bearing,
    };
    if (immediate || reduceMotion.matches) map.jumpTo(options);
    else map.flyTo({ ...options, duration: 1900 });
  }


  const basemapCredits = {
    bluemarble: ["NASA Blue Marble", "https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography-bathymetry/"],
    esri: ["Esri, Maxar, Earthstar Geographics", "https://www.esri.com/en-us/legal/terms/full-master-agreement"],
    osm: ["© OpenStreetMap contributors", "https://www.openstreetmap.org/copyright"],
    outline: ["Natural Earth", "https://www.naturalearthdata.com/"],
  };

  // At street zoom, Esri imagery sits under the vector roads and labels (hybrid); OSM under labels only.
  function placeBasemap(showingStreets) {
    for (const id of ["basemap-esri", "basemap-osm"]) {
      if (!map.getLayer(id)) continue;
      const anchor = showingStreets ? (id === "basemap-esri" ? "street-local-roads" : "street-road-names") : "countries";
      if (map.getLayer(anchor)) map.moveLayer(id, anchor);
    }
  }

  function setBasemap(kind) {
    basemap = kind in basemapCredits ? kind : "esri";
    for (const button of basemapButtons) button.setAttribute("aria-pressed", String(button.dataset.basemap === basemap));
    const useOutline = basemap === "outline";
    map.setLayoutProperty("imagery", "visibility", basemap === "bluemarble" ? "visible" : "none");
    map.setLayoutProperty("basemap-esri", "visibility", basemap === "esri" ? "visible" : "none");
    map.setLayoutProperty("basemap-osm", "visibility", basemap === "osm" ? "visible" : "none");
    map.setPaintProperty("countries", "fill-opacity", countryOpacity(useOutline));
    map.setPaintProperty("borders", "line-opacity", useOutline ? 0.65 : basemap === "osm" ? 0.2 : 0.43);
    const [creditText, creditUrl] = basemapCredits[basemap];
    imageryCredit.textContent = creditText;
    imageryCredit.href = creditUrl;
    updateStreetStatus();
    document.dispatchEvent(new CustomEvent("globe:statechange"));
  }

  for (const button of basemapButtons) {
    button.disabled = false;
    button.addEventListener("click", () => setBasemap(button.dataset.basemap));
  }

  for (const id of ["graticule", "borders"]) {
    const checkbox = document.querySelector(`#${id}`);
    checkbox.addEventListener("change", () => {
      map.setLayoutProperty(id, "visibility", checkbox.checked ? "visible" : "none");
    });
  }

  homeButton.disabled = false;
  homeButton.addEventListener("click", () => focusView(config.home));
  zoomIn.addEventListener("click", () => map.zoomIn({ duration: reduceMotion.matches ? 0 : 250 }));
  zoomOut.addEventListener("click", () => map.zoomOut({ duration: reduceMotion.matches ? 0 : 250 }));
  tilt.disabled = false;
  tilt.addEventListener("click", () => set3d(!mode3d));
  document.querySelector("#close-country").addEventListener("click", () => clearCountry(true));
  canvas.setAttribute("aria-label", "World globe. Use the arrow keys to move and plus or minus to zoom.");
  map.on("click", showCountry);
  map.on("mouseenter", "countries", () => {
    if (map.getZoom() < STREET_ZOOM) canvas.style.cursor = "pointer";
  });
  map.on("mouseleave", "countries", () => { canvas.style.cursor = ""; });
  map.on("move", updateCoordinates);
  document.addEventListener("city:status", () => applyBuildings());
  document.addEventListener("photoreal:change", (event) => { photorealOn = event.detail.on; applyBuildings(); });
  // Zooming never moves, tilts or turns the camera by itself: wheel, trackpad and pinch zoom stay on the
  // screen center, and pinching does not rotate. Tilt with right-drag (or Ctrl-drag) or the 3D button.
  // (enable() ignores its options while a handler is already on, so switch each off first.)
  map.scrollZoom.disable();
  map.scrollZoom.enable({ around: "center" });
  map.touchZoomRotate.disable();
  map.touchZoomRotate.enable({ around: "center" });
  map.touchZoomRotate.disableRotation();

  function applyBuildings() {
    // Flat mode shows building footprints at every zoom instead of extruded blocks.
    // The textured city replaces the plain extrusions unless it failed to start.
    const city = setStreetSurface?.city;
    // Google's photorealistic tiles bring their own buildings, so both kinds hide under them.
    const textured = Boolean(city && !city.failed);
    city?.setVisible(mode3d && !photorealOn);
    if (map.getLayer("street-buildings-3d")) map.setLayoutProperty("street-buildings-3d", "visibility", mode3d && !textured && !photorealOn ? "visible" : "none");
    if (map.getLayer("street-building-footprints")) map.setLayerZoomRange("street-building-footprints", 13, mode3d ? BUILDING_ZOOM : 24);
  }

  function set3d(on) {
    mode3d = on;
    try { localStorage.setItem("panopta.3d", on ? "1" : "0"); } catch { /* private mode */ }
    updateStreetStatus();
    updateCoordinates();
    // Change the view where you are; never fly somewhere else.
    const zoom = map.getZoom();
    if (on) {
      map.setMaxPitch(85);
      if (zoom >= TERRAIN_ZOOM) map.easeTo({ pitch: TILT_PITCH, duration: reduceMotion.matches ? 0 : 500 });
    } else {
      if (map.getPitch() < 0.5) map.setMaxPitch(0);
      else {
        map.easeTo({ pitch: 0, duration: reduceMotion.matches ? 0 : 500 });
        map.once("moveend", () => { if (!mode3d) map.setMaxPitch(0); });
      }
    }
    document.dispatchEvent(new CustomEvent("globe:toast", { detail: {
      message: on ? (zoom >= TERRAIN_ZOOM ? "3D on." : "3D on. Zoom in, then right-drag to tilt and see terrain and buildings.") : "3D off. Flat map.", seconds: 2.5 } }));
  }
  if (!mode3d) map.setMaxPitch(0);

  attribution.href = config.map_attribution_url;
  attribution.textContent = config.map_attribution;
  updateCoordinates();

  const initialCity = new URLSearchParams(location.search).get("city");
  const city = config.cities.find(({ id }) => id === initialCity);
  if (city) focusCity(city, true);
  const initialBasemap = new URLSearchParams(location.search).get("map");
  setBasemap(initialBasemap || "esri");

  return {
    dataLayers,
    optics,
    config,
    get basemap() { return basemap; },
    setBasemap,
    focusCity,
    home: () => focusView(config.home),
    world: () => focusView(config.world),
    cityById: (id) => config.cities.find((item) => item.id === id),
    get city() { return setStreetSurface?.city ?? null; },
  };
}

try {
  const settings = (async () => {
    const config = await readJson(document.querySelector(".workspace").dataset.configUrl);
    const [countries, home] = await Promise.all([readJson(config.countries_url), homeCountry(config)]);
    return { config, countries, home };
  })();
  splash.track("Reading settings and country borders", settings, 60);
  const { config, countries, home } = await settings;
  config.world = config.home;
  if (home) config.home = home;
  const map = new Map({
    container,
    style: globeStyle(countries, config.imagery_tile_url),
    center: [config.home.longitude, config.home.latitude],
    zoom: homeZoom(),
    ...(config.home.bounds ? { bounds: config.home.bounds, fitBoundsOptions: { padding: 48, maxZoom: 5.5 } } : {}),
    minZoom: 0,
    maxZoom: 20,
    maxPitch: 68,
    attributionControl: false,
    canvasContextAttributes: { antialias: true },
  });

  map.once("load", () => {
    const globe = wireControls(map, config);
    mountControls(map, globe);
    mountTracking(map, globe);
    mountWeather(map, globe);
    mountSky(map, globe);
    mountDayNight(map, globe);
    mountRadio(map, globe);
    globe.config = config;
    mountTools(map, globe);
    globe.photoreal = mountPhotoreal(map, globe, config);
    status.hidden = true;

    // Everything heavy loads behind the opening screen, so the globe opens complete and smooth.
    splash.track("Loading satellite imagery and terrain", () => mapSettled(map), 15);
    splash.track("Fetching live data", () => globe.dataLayers.firstData(), 20);
    const assets = new URL("./", import.meta.url);
    splash.track("Preparing the 3D city and sky engines", () => warm(
      ["city.js", "city-worker.js", "city-mvt.js", "vendor/earcut.mjs", "skygl.js"].map((file) => new URL(file, assets).href)), 10);
    if (globe.photoreal?.enabled) {
      splash.track("Loading Google photorealistic 3D", () => Promise.all([
        globe.photoreal.load(),
        warm(["vendor/draco/draco_decoder.wasm", "vendor/draco/draco_wasm_wrapper.js"].map((file) => new URL(file, assets).href)),
      ]), 15);
    }
    // Opening at street level (a shared link): wait for the buildings in view too.
    requestAnimationFrame(() => {
      if (map.getZoom() >= BUILDING_ZOOM) {
        splash.track("Building the 3D city", () => mapSettled(map).then(() => globe.city?.settled()), 15);
      }
      splash.finish();
    });
  });
  map.on("error", (event) => {
    console.error(event.error);
    if (!status.hidden) status.textContent = "The globe could not load. Reload the page to try again.";
  });
} catch (error) {
  console.error(error);
  status.textContent = "The globe could not load. Try reloading in a browser with WebGL enabled.";
  splash.fail("The globe could not load. Try reloading in a browser with WebGL enabled.");
}
