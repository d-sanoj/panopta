import { Popup } from "./vendor/maplibre-gl.mjs";

const collection = { type: "FeatureCollection", features: [] };
const featureCard = document.querySelector("#feature-card");

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function webUrl(value) {
  try {
    // Absolute links, or paths on this server (the app's own image proxies).
    const parsed = typeof value === "string" && value.startsWith("/api/v1/") ? new URL(value, location.origin) : new URL(value);
    return ["https:", "http:"].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

function sourceLink(name, url) {
  const address = webUrl(url);
  if (!address) return null;
  const link = element("a", name);
  link.href = address;
  link.rel = "noopener noreferrer";
  link.target = "_blank";
  return link;
}

async function readData(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

// The weather timeline sets this to show nowCOAST frames from the past; null means live.
let tileTime = null;

function rasterTiles(layer) {
  const day = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const timeBucket = Math.floor(Date.now() / (layer.refresh * 1000));
  return layer.tiles.map((template) => {
    // Server-proxied tiles are given as paths; MapLibre needs absolute URLs.
    const tile = (template.startsWith("/") ? location.origin + template : template).replace("{imagery-date}", day);
    if (!tile.includes("nowcoast.noaa.gov")) return tile;
    return tileTime ? `${tile}&TIME=${encodeURIComponent(tileTime)}` : `${tile}&_refresh=${timeBucket}`;
  });
}

// Dense global line networks draw hairline-thin so the globe stays readable.
const LIVE = ["to-boolean", ["get", "Live HLS"]];
const LIVE_COLOR = "#ff5a6e";
const THIN_LINES = new Set(["submarine-cables"]);
const THIN_WIDTH = ["interpolate", ["linear"], ["zoom"], 1, 0.4, 6, 0.8, 10, 1.2];

function overlayIds(layer) {
  const key = `data-${layer.id}`;
  return layer.mode === "tiles"
    ? [key]
    : [`${key}-area`, `${key}-line`, `${key}-dot`, `${key}-heading`];
}

// Moving things that report a course (aircraft, vessels, trains) draw as arrows turned to it.
const HEADING = ["to-number", ["coalesce", ["get", "Track (°)"], ["get", "Course (°)"], -1], -1];
const HAS_HEADING = ["all", ["==", ["geometry-type"], "Point"], [">=", HEADING, 0], ["<", HEADING, 360]];

function ensureArrow(map) {
  if (map.hasImage("heading-arrow")) return;
  const size = 32;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.beginPath();
  context.moveTo(16, 2);
  context.lineTo(28, 29);
  context.lineTo(16, 22);
  context.lineTo(4, 29);
  context.closePath();
  context.fill();
  map.addImage("heading-arrow", context.getImageData(0, 0, size, size), { sdf: true, pixelRatio: 2 });
}

function addOverlay(map, layer) {
  const key = `data-${layer.id}`;
  const ids = overlayIds(layer);
  if (layer.mode === "tiles") {
    map.addSource(key, { type: "raster", tiles: rasterTiles(layer), tileSize: layer.tile_size, maxzoom: layer.max_zoom });
    map.addLayer({
      id: ids[0], source: key, type: "raster", minzoom: layer.min_zoom,
      paint: { "raster-opacity": layer.opacity, "raster-fade-duration": 0 },
    });
    return;
  }

  map.addSource(key, { type: "geojson", data: collection, maxzoom: 15 });
  const color = layer.color;
  map.addLayer({
    id: ids[0], source: key, type: "fill", filter: ["==", ["geometry-type"], "Polygon"],
    paint: { "fill-color": ["coalesce", ["get", "_color"], color], "fill-opacity": 0.23 },
  });
  map.addLayer({
    id: ids[1], source: key, type: "line", filter: ["!=", ["geometry-type"], "Point"],
    paint: { "line-color": ["coalesce", ["get", "_color"], color], "line-width": THIN_LINES.has(layer.id) ? THIN_WIDTH : 1.35, "line-opacity": 0.87 },
  });
  map.addLayer({
    id: ids[2], source: key, type: "circle", filter: ["all", ["==", ["geometry-type"], "Point"], ["!", HAS_HEADING]],
    paint: {
      // Cameras that stream live video stand out in red and sit on top of stills-only cameras.
      "circle-color": ["case", LIVE, LIVE_COLOR, ["coalesce", ["get", "_color"], color]], "circle-opacity": 0.89,
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, ["case", LIVE, 4, 3], 6, ["case", LIVE, 6, 5], 14, ["case", LIVE, 8, 6]],
      "circle-stroke-color": ["case", LIVE, "#ffe1e5", "#07131f"], "circle-stroke-width": 1,
    },
    layout: { "circle-sort-key": ["case", LIVE, 1, 0] },
  });
  ensureArrow(map);
  map.addLayer({
    id: ids[3], source: key, type: "symbol", filter: HAS_HEADING,
    layout: {
      "icon-image": "heading-arrow", "icon-rotate": HEADING, "icon-rotation-alignment": "map",
      "icon-allow-overlap": true, "icon-ignore-placement": true,
      "icon-size": ["interpolate", ["linear"], ["zoom"], 1, 0.55, 6, 0.8, 14, 1.05],
    },
    paint: { "icon-color": color, "icon-halo-color": "#07131f", "icon-halo-width": 1.2 },
  });
}

function layerNote(state) {
  if (!state.selected) return state.layer.coverage;
  return state.message || state.layer.coverage;
}

function addPhoto(target, url, description) {
  const address = webUrl(url);
  if (!address) return;
  const photo = element("img");
  photo.src = address;
  photo.alt = description;
  photo.loading = "lazy";
  photo.referrerPolicy = "no-referrer";
  photo.addEventListener("error", () => photo.remove());
  target.append(photo);
}

function addDetails(target, fields) {
  const list = element("dl");
  for (const [key, value] of Object.entries(fields)) {
    // Keys starting with "_" carry data for drawing (route coordinates), not for reading.
    if (value === undefined || value === null || value === "" || key.startsWith("_")) continue;
    const dt = element("dt", key);
    const dd = element("dd");
    dd.append(sourceLink("Open", value) ?? document.createTextNode(String(value)));
    list.append(dt, dd);
  }
  if (list.childElementCount) target.append(list);
}

let hlsScript;

function loadHls() {
  hlsScript ??= new Promise((resolve, reject) => {
    const script = element("script");
    script.src = new URL("./vendor/hls-1.7.4.light.min.js", import.meta.url).href;
    script.onload = () => resolve(window.Hls);
    script.onerror = () => {
      script.remove();
      hlsScript = undefined;
      reject(new Error("Video player unavailable"));
    };
    document.head.append(script);
  });
  return hlsScript;
}

// Features that carry something to watch or hear: an HLS stream, a YouTube video, a provider's player page or a radio stream.
const hasVideo = (feature) => Boolean(feature.properties?.["Live HLS"] || feature.properties?.YouTube || feature.properties?.["Live embed"]);
const hasMedia = (feature) => hasVideo(feature) || Boolean(feature.properties?.["Live audio"]);
// Cameras, TV channels and radio stations open straight into the player; other layers (the ISS) get a card with a Watch button.
const PLAYER_CATEGORIES = new Set(["News", "Live TV & radio"]);
const opensPlayer = (layer, feature) => feature.geometry?.type === "Point"
  && (layer.category === "Cameras" || (PLAYER_CATEGORIES.has(layer.category) && hasMedia(feature)));
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function showCamera(map, feature, layer) {
  const { title, subtitle, photo, "Live HLS": stream, "Capture time": capture, YouTube: youtube, "Live embed": embed, "Live audio": audio } = feature.properties;
  const card = element("section", null, "camera-preview");
  const heading = element("h2", title || layer.name);
  heading.id = "camera-preview-title";
  card.setAttribute("aria-labelledby", heading.id);
  const format = element("p", null, "camera-format");
  const viewport = element("div", null, "camera-media");
  const message = element("p", null, "camera-message");
  message.setAttribute("role", "status");
  viewport.append(message);
  const footer = element("footer");
  const source = layer.sources[0];
  const credit = source && sourceLink(source.name, source.url);
  if (credit) footer.append(credit);
  const timestamp = capture && new Date(capture);
  if (timestamp && Number.isFinite(timestamp.getTime())) {
    const time = element("time", timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZoneName: "short" }));
    time.dateTime = timestamp.toISOString();
    time.title = "Snapshot capture time";
    footer.append(time);
  }
  card.append(format, heading);
  if (subtitle) card.append(element("p", subtitle, "camera-subtitle"));
  card.append(viewport, footer);

  const popup = new Popup({
    className: "camera-popup", maxWidth: "none", locationOccludedOpacity: 0,
    padding: { top: 12, right: 50, bottom: 12, left: 12 },
  });
  let player;
  let video;
  function stopVideo() {
    player?.destroy();
    player = undefined;
    if (!video) return;
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
    video = undefined;
  }

  function showSnapshot(address, unavailable = "This camera has no inline feed.") {
    format.textContent = address ? "Camera snapshot" : "Public camera";
    message.textContent = address ? "Loading snapshot…" : unavailable;
    message.hidden = false;
    if (!address) return;
    const image = element("img");
    image.alt = `Camera view from ${title || layer.name}`;
    image.referrerPolicy = "no-referrer";
    image.addEventListener("load", () => { message.hidden = true; }, { once: true });
    image.addEventListener("error", () => {
      image.remove();
      message.textContent = "Snapshot is currently unavailable.";
    }, { once: true });
    viewport.append(image);
    image.src = address;
  }

  const imageUrl = webUrl(photo);
  const streamUrl = webUrl(stream);
  const audioUrl = webUrl(audio);
  const embedUrl = YOUTUBE_ID.test(youtube ?? "")
    ? `https://www.youtube-nocookie.com/embed/${youtube}?autoplay=1&mute=1&playsinline=1`
    : webUrl(embed);
  function playEmbed() {
    format.textContent = youtube ? "Live on YouTube" : "Live player";
    message.textContent = "Loading player…";
    const frame = element("iframe");
    frame.src = embedUrl;
    frame.title = `Live video: ${title || layer.name}`;
    frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    frame.addEventListener("load", () => { message.hidden = true; }, { once: true });
    viewport.append(frame);
  }
  // Radio: the station's logo (if any) above a plain audio player. It starts with sound, since the click opened it.
  async function playAudio() {
    format.textContent = "Live radio";
    message.textContent = "Connecting to station…";
    viewport.classList.add("is-audio");
    if (imageUrl) {
      const logo = element("img", null, "station-logo");
      logo.alt = "";
      logo.referrerPolicy = "no-referrer";
      logo.addEventListener("error", () => logo.remove(), { once: true });
      logo.src = imageUrl;
      viewport.append(logo);
    }
    video = element("audio");
    video.controls = true;
    video.autoplay = true;
    video.setAttribute("aria-label", `Live radio: ${title || layer.name}`);
    viewport.append(video);
    const failed = () => {
      if (!video || !popup.isOpen()) return;
      message.textContent = "This station is not answering right now.";
      message.hidden = false;
    };
    video.addEventListener("playing", () => { message.hidden = true; }, { once: true });
    video.addEventListener("error", failed, { once: true });
    if (!/\.m3u8(\?|$)/i.test(audioUrl)) {
      video.src = audioUrl;
      video.play().catch(() => { message.textContent = "Press play to listen."; });
      return;
    }
    try {
      const Hls = await loadHls();
      if (!popup.isOpen() || !video) return;
      if (Hls?.isSupported()) {
        player = new Hls();
        player.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) failed(); });
        player.loadSource(audioUrl);
        player.attachMedia(video);
      } else {
        video.src = audioUrl;
      }
    } catch {
      failed();
    }
  }
  async function playStream() {
    format.textContent = layer.category === "Cameras" ? "Live video" : "Live TV";
    message.textContent = layer.category === "Cameras" ? "Connecting to camera…" : "Connecting to channel…";
    video = element("video");
    video.controls = true;
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("aria-label", `Live video from ${title || layer.name}`);
    viewport.append(video);
    const failed = () => {
      if (!video || !popup.isOpen()) return;
      stopVideo();
      if (layer.category !== "Cameras" && !imageUrl) {
        message.textContent = "This channel is not streaming right now. It may be off the air or blocked in your country.";
        message.hidden = false;
        return;
      }
      showSnapshot(imageUrl, "Live video is currently unavailable.");
    };
    video.addEventListener("loadeddata", () => { message.hidden = true; }, { once: true });
    video.addEventListener("error", failed, { once: true });
    try {
      if (video.canPlayType("application/vnd.apple.mpegurl") && "ManagedMediaSource" in window) {
        video.src = streamUrl;
        return;
      }
      const Hls = await loadHls();
      if (!popup.isOpen() || !video) return;
      if (Hls?.isSupported()) {
        player = new Hls();
        player.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) failed(); });
        player.loadSource(streamUrl);
        player.attachMedia(video);
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = streamUrl;
      } else {
        failed();
      }
    } catch {
      failed();
    }
  }

  const onEscape = (event) => {
    if (event.key === "Escape") popup.remove();
  };
  const narrow = matchMedia("(max-width: 760px)");
  function placeMobilePreview() {
    const node = popup.getElement();
    if (!narrow.matches) {
      node.style.visibility = "";
      return;
    }
    const { clientWidth, clientHeight } = map.getContainer();
    const { x, y } = map.project(popup.getLngLat());
    const below = y < clientHeight / 2;
    node.dataset.below = String(below);
    const width = card.parentElement.offsetWidth;
    const left = Math.min(Math.max(x - width / 2, 8), clientWidth - width - 8);
    node.style.setProperty("--camera-left", `${left}px`);
    node.style.setProperty("--camera-top", `${y}px`);
    node.style.setProperty("--camera-tether", `${x - left}px`);
    node.style.setProperty("--camera-room", `${Math.max(0, (below ? clientHeight - y : y) - 30)}px`);
    node.style.visibility = x < 0 || x > clientWidth || y < 0 || y > clientHeight ? "hidden" : "";
  }
  popup.once("close", () => {
    stopVideo();
    document.removeEventListener("keydown", onEscape);
    map.off("move", placeMobilePreview);
    map.off("resize", placeMobilePreview);
  });
  popup.setLngLat(feature.geometry.coordinates).setDOMContent(card).addTo(map);
  popup.getElement().querySelector(".maplibregl-popup-close-button").setAttribute("aria-label", "Close camera preview");
  map.on("move", placeMobilePreview);
  map.on("resize", placeMobilePreview);
  placeMobilePreview();
  document.addEventListener("keydown", onEscape);
  if (streamUrl) playStream();
  else if (audioUrl) playAudio();
  else if (embedUrl) playEmbed();
  else showSnapshot(imageUrl);
  return popup;
}

export function mountDataLayers(map, catalogUrl) {
  const api = catalogUrl.slice(0, catalogUrl.lastIndexOf("/"));
  const list = document.querySelector("#data-list");
  const summary = document.querySelector("#active-layers");
  const credits = document.querySelector("#data-credit");
  const consolePanel = document.querySelector("#data-console");
  const search = document.querySelector("#source-filter");
  const layersTab = document.querySelector("#map-layers-tab");
  const sourcesTab = document.querySelector("#sources-tab");
  const states = new Map();
  const groupOpen = new Map([["Flights & space", true], ["Hazards", true]]);
  let catalogMode = false;
  let ready = false;
  let picked = 0;
  let activeCamera;

  if (matchMedia("(max-width: 760px)").matches) consolePanel.open = false;
  document.querySelector("#close-feature").addEventListener("click", () => {
    picked++;
    featureCard.hidden = true;
  });

  function update(state, message, error = false) {
    state.message = message;
    state.error = error;
    if (state.status) {
      state.status.textContent = layerNote(state);
      state.status.dataset.state = error ? "error" : "ok";
    }
  }

  function schedule(state, seconds = state.layer.refresh) {
    clearTimeout(state.timer);
    if (state.selected) state.timer = setTimeout(() => refresh(state), seconds * 1000);
  }

  async function refresh(state) {
    if (!state.selected) return;
    clearTimeout(state.timer);
    const { layer } = state;
    const source = map.getSource(`data-${layer.id}`);
    if (!source) return;
    if (layer.mode === "tiles") {
      if (map.getZoom() < layer.min_zoom) update(state, `Zoom in to level ${layer.min_zoom}.`);
      else if (!state.error) update(state, layer.coverage);
      if (state.lastRefresh && state.lastRefresh < Date.now() - (layer.refresh - 1) * 1000
          && layer.tiles.some((url) => url.includes("nowcoast.noaa.gov") || url.includes("{imagery-date}"))) {
        source.setTiles(rasterTiles(layer));
        state.error = false;
      }
      state.lastRefresh = Date.now();
      schedule(state);
      return;
    }

    const query = new URLSearchParams();
    if (layer.local) {
      if (map.getZoom() < layer.min_zoom) {
        state.request?.abort();
        source.setData(collection);
        update(state, `Zoom in to level ${layer.min_zoom} to load nearby records.`);
        return;
      }
      const center = map.getCenter().wrap();
      query.set("lat", Math.max(-85, Math.min(85, center.lat)).toFixed(3));
      query.set("lon", center.lng.toFixed(3));
    }
    state.request?.abort();
    const request = new AbortController();
    state.request = request;
    const position = query.toString() ? `?${query}` : "";
    try {
      const data = await readData(`${api}/layers/${layer.id}/features${position}`, { signal: request.signal });
      if (!state.selected || state.request !== request) return;
      source.setData({ type: "FeatureCollection", features: data.features });
      state.lastData = true;
      state.attempted = true;
      state.data = data.features;
      state.fetchedAt = data.fetched_at;
      document.dispatchEvent(new CustomEvent("globe:layerdata", { detail: { id: layer.id, features: data.features } }));
      const timestamp = new Date(data.fetched_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const count = `${data.features.length.toLocaleString()} ${data.features.length === 1 ? "feature" : "features"}`;
      update(state, `${count} · ${data.stale ? "cached" : "fetched"} ${timestamp}${data.note ? ` · ${data.note}` : ""}`, data.stale);
    } catch (error) {
      if (request.signal.aborted) return;
      state.attempted = true;
      if (layer.local) source.setData(collection);
      update(state, state.lastData ? "Refresh failed. Try the layer again shortly." : "Source unavailable. Retrying.", true);
    } finally {
      if (state.request === request && !request.signal.aborted) {
        state.request = null;
        schedule(state);
      }
    }
  }

  function setSelected(state, enabled) {
    if (state.selected === enabled) return;
    const { layer } = state;
    state.selected = enabled;
    state.error = false;
    update(state, enabled ? "Loading source…" : "");
    if (enabled) {
      state.lastData = false;
      addOverlay(map, layer);
      refresh(state);
    } else {
      clearTimeout(state.timer);
      state.request?.abort();
      state.data = null;
      for (const name of overlayIds(layer)) map.removeLayer(name);
      map.removeSource(`data-${layer.id}`);
      if (activeCamera?.layerId === layer.id) activeCamera.popup.remove();
      if (!featureCard.hidden && featureCard.dataset.layer === layer.id) {
        picked++;
        featureCard.hidden = true;
      }
    }
    const active = [...states.values()].filter((entry) => entry.selected);
    summary.textContent = active.length ? `${active.length} on` : "";
    const providers = new Map(active.flatMap(({ layer: item }) => item.sources.map((source) => [source.name, source.url])));
    credits.replaceChildren();
    for (const [name, url] of providers) {
      const link = sourceLink(name, url);
      if (link) credits.append(link);
    }
    credits.hidden = !providers.size;
    moveToTop();
    syncUrl();
  }

  function syncUrl() {
    if (!states.size || !ready) return;
    const url = new URL(location.href);
    const ids = [...states.values()].filter((entry) => entry.selected).map((entry) => entry.layer.id);
    if (ids.length) url.searchParams.set("layers", ids.join(","));
    else url.searchParams.set("layers", "");
    history.replaceState(history.state, "", url.href.replace(/%2C/gi, ",").replace(/%3A/gi, ":"));
    document.dispatchEvent(new CustomEvent("globe:statechange"));
  }

  function drawCatalog() {
    const query = search.value.trim().toLowerCase();
    const groups = new Map();
    for (const state of states.values()) {
      const { layer } = state;
      if (!catalogMode && layer.mode === "reference") continue;
      if (query && ![layer.name, layer.category, layer.coverage, ...layer.sources.map((source) => source.name)]
        .join(" ").toLowerCase().includes(query)) continue;
      if (!groups.has(layer.category)) groups.set(layer.category, []);
      groups.get(layer.category).push(state);
    }
    list.replaceChildren();
    if (!groups.size) list.append(element("p", "No matching sources."));
    for (const [name, entries] of groups) {
      const section = element("details", "", "data-group");
      section.open = Boolean(query) || Boolean(groupOpen.get(name));
      section.addEventListener("toggle", () => {
        if (!search.value.trim()) groupOpen.set(name, section.open);
      });
      section.append(element("summary", `${name} · ${entries.length}`));
      for (const state of entries) {
        const { layer } = state;
        if (catalogMode) {
          const card = element("div", "", "source-card");
          card.append(element("h3", layer.name),
            element("p", `${layer.mode === "reference" ? "Reference" : "Map layer"} · ${layer.access} · ${layer.coverage}`),
            element("p", layer.description));
          for (const source of layer.sources) {
            const link = sourceLink(source.name, source.url);
            if (link) card.append(link);
          }
          section.append(card);
        } else {
          const row = element("div", "", "layer-row");
          const label = element("label");
          const input = element("input");
          input.type = "checkbox";
          input.checked = state.selected;
          input.style.setProperty("--layer-color", layer.color);
          input.addEventListener("change", () => setSelected(state, input.checked));
          label.append(input, document.createTextNode(layer.name));
          state.status = element("p", layerNote(state), "layer-note");
          state.status.dataset.state = state.error ? "error" : "ok";
          row.append(label, state.status);
          section.append(row);
        }
      }
      list.append(section);
    }
  }

  function switchCatalog(showCatalog) {
    catalogMode = showCatalog;
    layersTab.setAttribute("aria-pressed", String(!catalogMode));
    sourcesTab.setAttribute("aria-pressed", String(catalogMode));
    search.placeholder = catalogMode ? "Search all sources" : "Filter layers";
    if (states.size) drawCatalog();
  }

  search.addEventListener("input", () => { if (states.size) drawCatalog(); });
  layersTab.addEventListener("click", () => switchCatalog(false));
  sourcesTab.addEventListener("click", () => switchCatalog(true));

  map.on("moveend", () => {
    for (const state of states.values()) {
      if (state.selected && (state.layer.local || state.layer.min_zoom > 0 && state.layer.mode === "tiles")) {
        clearTimeout(state.timer);
        state.timer = setTimeout(() => refresh(state), 180);
      }
    }
  });

  map.on("error", (event) => {
    const layerId = event.sourceId?.startsWith("data-") ? event.sourceId.slice(5) : "";
    const state = states.get(layerId);
    if (state?.selected) update(state, "Some tiles are unavailable from the provider.", true);
  });

  readData(catalogUrl).then((layers) => {
    for (const layer of layers) states.set(layer.id, { layer, selected: false, message: "" });
    const requested = new URLSearchParams(location.search).get("layers");
    const initial = (requested ?? "earthquakes").split(",").filter(Boolean).slice(0, 12);
    drawCatalog();
    for (const id of initial) {
      const state = states.get(id);
      if (state && state.layer.mode !== "reference") setSelected(state, true);
    }
    if (initial.length) drawCatalog();
    ready = true;
    document.dispatchEvent(new CustomEvent("globe:catalogready"));
  }).catch(() => {
    list.replaceChildren(element("p", "Data catalog unavailable. Reload to try again."));
  });

  const form = document.querySelector("#place-search");
  const placeInput = document.querySelector("#place-query");
  const places = document.querySelector("#place-results");
  let placeRequest;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const term = placeInput.value.trim();
    if (term.length < 2) return;
    placeRequest?.abort();
    const controller = new AbortController();
    placeRequest = controller;
    places.hidden = false;
    places.replaceChildren(element("p", "Searching Photon…"));
    try {
      const results = await readData(`${api}/places?q=${encodeURIComponent(term)}`, { signal: controller.signal });
      if (placeRequest !== controller) return;
      places.replaceChildren();
      if (!results.length) places.append(element("p", "No matching places."));
      for (const hit of results) {
        if (hit.geometry.type !== "Point") continue;
        const button = element("button", [hit.properties.title, hit.properties.subtitle].filter(Boolean).join(" · "));
        button.type = "button";
        button.addEventListener("click", () => {
          places.hidden = true;
          const options = { center: hit.geometry.coordinates, zoom: 12, pitch: 0 };
          if (matchMedia("(prefers-reduced-motion: reduce)").matches) map.jumpTo(options);
          else map.flyTo({ ...options, duration: 1400 });
        });
        places.append(button);
      }
    } catch {
      if (!controller.signal.aborted) places.replaceChildren(element("p", "Place search unavailable. Try again."));
    }
  });

  const routeButton = document.querySelector("#start-route");
  const routeClear = document.querySelector("#clear-route");
  const routeStatus = document.querySelector("#route-status");
  let routeStart;
  let routeRequest;
  let routeMode = false;

  function endSelection(message = "") {
    routeMode = false;
    routeStart = null;
    routeButton.setAttribute("aria-pressed", "false");
    routeStatus.textContent = message;
  }

  routeButton.addEventListener("click", () => {
    routeRequest?.abort();
    if (routeMode) {
      endSelection();
    } else {
      routeMode = true;
      routeStart = null;
      routeButton.setAttribute("aria-pressed", "true");
      routeStatus.textContent = "Click a start point.";
    }
  });
  routeClear.addEventListener("click", () => {
    routeRequest?.abort();
    map.getSource("public-route")?.setData(collection);
    routeClear.hidden = true;
    endSelection();
  });

  async function drawRoute(start, end) {
    routeRequest?.abort();
    const controller = new AbortController();
    routeRequest = controller;
    endSelection("Finding a route…");
    const params = new URLSearchParams({
      start_lat: start.lat.toFixed(5), start_lon: start.lng.toFixed(5),
      end_lat: end.lat.toFixed(5), end_lon: end.lng.toFixed(5),
    });
    try {
      const payload = await readData(`${api}/directions?${params}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!payload.features.length) {
        routeStatus.textContent = "No route found.";
        return;
      }
      if (!map.getSource("public-route")) {
        map.addSource("public-route", { type: "geojson", data: collection });
        map.addLayer({ id: "public-route", type: "line", source: "public-route",
          paint: { "line-color": "#7be5fb", "line-width": 5, "line-opacity": 0.88 } });
      }
      map.getSource("public-route").setData({ type: "FeatureCollection", features: payload.features });
      const route = payload.features[0].properties;
      routeStatus.textContent = `${route["Distance (km)"]} km · ${route["Duration (min)"]} min · OSRM`;
      routeClear.hidden = false;
    } catch (error) {
      if (!controller.signal.aborted) routeStatus.textContent = error.message === "HTTP 422"
        ? "Choose two points within 600 km." : "Routing service unavailable.";
    }
  }

  function moveToTop() {
    const active = [...states.values()].filter((state) => state.selected);
    for (const mode of ["tiles", "data"]) {
      for (const state of active.filter(({ layer }) => layer.mode === mode)) {
        for (const id of overlayIds(state.layer)) map.moveLayer(id);
      }
    }
    if (map.getLayer("public-route")) map.moveLayer("public-route");
  }

  const controller = {
    moveToTop,
    // Extra hit tests run before the map's own layers (the 3D sky draws objects off the ground).
    pickers: [],
    apiBase: api,
    get layers() { return [...states.values()].map((entry) => entry.layer); },
    isActive: (id) => Boolean(states.get(id)?.selected),
    activeIds: () => [...states.values()].filter((entry) => entry.selected).map((entry) => entry.layer.id),
    /** Resolves once every layer that is on has answered (or failed) its first request. */
    firstData() {
      return new Promise((resolve) => {
        const check = () => {
          const waiting = [...states.values()].filter((entry) => entry.selected && entry.layer.mode !== "tiles" && !entry.attempted
            && !(entry.layer.local && map.getZoom() < entry.layer.min_zoom));
          if (ready && !waiting.length) resolve();
          else setTimeout(check, 150);
        };
        check();
      });
    },
    features: (id) => states.get(id)?.data ?? [],
    loaded: () => [...states.values()].filter((entry) => entry.selected && entry.data?.length)
      .map((entry) => ({ layer: entry.layer, features: entry.data })),
    layer: (id) => states.get(id)?.layer,
    setLayer(id, enabled) {
      const state = states.get(id);
      if (!state || state.layer.mode === "reference") return false;
      setSelected(state, enabled);
      drawCatalog();
      return true;
    },
    refreshLayer(id) {
      const state = states.get(id);
      if (state?.selected) refresh(state);
    },
    timedLayers: () => [...states.values()].filter((entry) => entry.selected && entry.layer.mode === "tiles"
      && entry.layer.tiles.some((url) => url.includes("nowcoast.noaa.gov"))).map((entry) => entry.layer),
    setTileTime(iso) {
      tileTime = iso;
      for (const layer of controller.timedLayers()) map.getSource(`data-${layer.id}`)?.setTiles(rasterTiles(layer));
    },
    whenReady: (callback) => (ready ? callback() : document.addEventListener("globe:catalogready", callback, { once: true })),
    openFeature(layerId, feature) {
      const state = states.get(layerId);
      if (!state) return;
      if (opensPlayer(state.layer, feature)) {
        picked++;
        featureCard.hidden = true;
        activeCamera?.popup.remove();
        const popup = showCamera(map, feature, state.layer);
        activeCamera = { popup, layerId };
        popup.once("close", () => { activeCamera = undefined; });
        return;
      }
      activeCamera?.popup.remove();
      showCard(state, feature);
    },
    closeCard() {
      picked++;
      featureCard.hidden = true;
    },

    pick(point) {
      if (routeMode) {
        activeCamera?.popup.remove();
        const target = map.unproject(point).wrap();
        if (!routeStart) {
          routeStart = target;
          routeStatus.textContent = "Click the destination.";
        } else {
          drawRoute(routeStart, target);
        }
        return true;
      }
      for (const picker of controller.pickers) {
        const found = picker(point);
        if (found && states.get(found.layerId)?.selected) {
          controller.openFeature(found.layerId, found.feature);
          return true;
        }
      }
      const layers = [...states.values()].filter((state) => state.selected && state.layer.mode === "data")
        .flatMap(({ layer }) => overlayIds(layer));
      if (!layers.length) return false;
      const hits = map.queryRenderedFeatures([[point.x - 4, point.y - 4], [point.x + 4, point.y + 4]], { layers });
      // Several cameras can share one spot; open the one with live video when there is one.
      const hit = hits.find(hasMedia) ?? hits[0];
      if (!hit) return false;
      const layerId = hit.source.slice(5);
      const state = states.get(layerId);
      if (!state) return false;
      if (opensPlayer(state.layer, hit)) {
        picked++;
        featureCard.hidden = true;
        activeCamera?.popup.remove();
        const popup = showCamera(map, hit, state.layer);
        activeCamera = { popup, layerId };
        popup.once("close", () => { activeCamera = undefined; });
        return true;
      }
      activeCamera?.popup.remove();
      showCard(state, hit);
      return true;
    },
  };

  function showCard(state, hit) {
      const layerId = state.layer.id;
      const { title, subtitle, url, photo, ...fields } = hit.properties;
      const sequence = ++picked;
      featureCard.dataset.layer = layerId;
      document.querySelector("#feature-title").textContent = title;
      document.querySelector("#feature-subtitle").textContent = subtitle;
      document.querySelector("#feature-layer").textContent = state.layer.name;
      const details = document.querySelector("#feature-details");
      const links = document.querySelector("#feature-links");
      details.replaceChildren();
      links.replaceChildren();
      addPhoto(details, photo, `Public image for ${title}`);
      addDetails(details, fields);
      for (const [name, address] of [["Open record", url], ...state.layer.sources.map((source) => [source.name, source.url])]) {
        const link = sourceLink(name, address);
        if (link) links.append(link);
      }
      featureCard.hidden = false;
      if (["flights", "military-flights", "emergency-squawks", "sdr"].includes(layerId) && fields["ICAO address"]) {
        readData(`${api}/aircraft/${encodeURIComponent(fields["ICAO address"])}`).then((data) => {
          if (sequence !== picked) return;
          addPhoto(details, data.photo, data.photo_by ? `Aircraft photo by ${data.photo_by}` : "Aircraft photo");
          addDetails(details, data.details);
          const credit = sourceLink(data.photo_by ? `Photo: ${data.photo_by}` : "Photo source", data.photo_url);
          if (credit) links.append(credit);
        }).catch(() => {});
      }
      const actions = document.querySelector("#feature-actions");
      actions.replaceChildren();
      if (hasVideo(hit) && hit.geometry.type === "Point") {
        const watch = element("button", "Watch live");
        watch.type = "button";
        watch.addEventListener("click", () => {
          activeCamera?.popup.remove();
          const popup = showCamera(map, hit, state.layer);
          activeCamera = { popup, layerId };
          popup.once("close", () => { activeCamera = undefined; });
        });
        actions.append(watch);
      }
      document.dispatchEvent(new CustomEvent("globe:featurepicked", {
        detail: { layer: state.layer, feature: hit, actions, details, links, isCurrent: () => sequence === picked },
      }));
  }

  return controller;
}
