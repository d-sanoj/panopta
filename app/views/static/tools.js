// Map tools: draw, measure, import, scene director, recent imagery, walk/cycle routes,
// radio tuner, simulated traffic and camera viewsheds. One tool panel is open at a time.

const empty = { type: "FeatureCollection", features: [] };
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const COLORS = ["#7be5fb", "#ffd166", "#ff6b81", "#8ff0a4", "#c792ea", "#ffffff"];
const DRAWINGS_KEY = "panopta.drawings";
const SCENES_KEY = "panopta.scenes";

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, onClick, pressed) {
  const node = el("button", label);
  node.type = "button";
  if (pressed !== undefined) node.setAttribute("aria-pressed", String(pressed));
  node.addEventListener("click", onClick);
  return node;
}

function row(...children) {
  const node = el("div", null, "row");
  node.append(...children.filter(Boolean));
  return node;
}

function readStore(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the session keeps working without saving.
  }
}

function distanceKm([lon1, lat1], [lon2, lat2]) {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
}

function pathKm(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distanceKm(points[i - 1], points[i]);
  return total;
}

// Spherical polygon area in km² (ring of [lon, lat]).
function areaKm2(ring) {
  if (ring.length < 3) return 0;
  const rad = Math.PI / 180;
  const radius = 6371.0088;
  let total = 0;
  for (let i = 0; i < ring.length; i++) {
    const [lon1, lat1] = ring[i];
    const [lon2, lat2] = ring[(i + 1) % ring.length];
    total += (lon2 - lon1) * rad * (2 + Math.sin(lat1 * rad) + Math.sin(lat2 * rad));
  }
  return Math.abs((total * radius * radius) / 2);
}

function formatKm(km) {
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km < 10 ? km.toFixed(2) : km.toFixed(1)} km`;
}

function formatArea(km2) {
  if (km2 < 1) return `${Math.round(km2 * 1e6).toLocaleString()} m²`;
  return `${km2 < 100 ? km2.toFixed(2) : Math.round(km2).toLocaleString()} km²`;
}

function boundsOf(coordinates, bounds = [Infinity, Infinity, -Infinity, -Infinity]) {
  if (typeof coordinates[0] === "number") {
    bounds[0] = Math.min(bounds[0], coordinates[0]);
    bounds[1] = Math.min(bounds[1], coordinates[1]);
    bounds[2] = Math.max(bounds[2], coordinates[0]);
    bounds[3] = Math.max(bounds[3], coordinates[1]);
  } else for (const item of coordinates) boundsOf(item, bounds);
  return bounds;
}

function collectionBounds(collection) {
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const feature of collection.features) if (feature.geometry) boundsOf(feature.geometry.coordinates ?? [], bounds);
  return Number.isFinite(bounds[0]) ? [[bounds[0], bounds[1]], [bounds[2], bounds[3]]] : null;
}

function download(name, text, type = "application/json") {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function pickFile(accept) {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null));
    input.click();
  });
}

// --- GPX and KML to GeoJSON ----------------------------------------------------------------------
function childText(node, name) {
  return node.getElementsByTagName(name)[0]?.textContent?.trim() ?? "";
}

function gpxToGeoJSON(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  const features = [];
  const toPoint = (node) => [Number(node.getAttribute("lon")), Number(node.getAttribute("lat"))];
  for (const point of doc.getElementsByTagName("wpt")) {
    features.push({ type: "Feature", geometry: { type: "Point", coordinates: toPoint(point) },
      properties: { title: childText(point, "name") || "Waypoint", subtitle: childText(point, "desc") } });
  }
  for (const track of doc.getElementsByTagName("trk")) {
    const lines = [...track.getElementsByTagName("trkseg")].map((segment) => [...segment.getElementsByTagName("trkpt")].map(toPoint));
    features.push({ type: "Feature", geometry: { type: "MultiLineString", coordinates: lines.filter((line) => line.length > 1) },
      properties: { title: childText(track, "name") || "Track" } });
  }
  for (const route of doc.getElementsByTagName("rte")) {
    features.push({ type: "Feature", geometry: { type: "LineString", coordinates: [...route.getElementsByTagName("rtept")].map(toPoint) },
      properties: { title: childText(route, "name") || "Route" } });
  }
  return { type: "FeatureCollection", features };
}

function kmlCoordinates(text) {
  return text.trim().split(/\s+/).map((tuple) => tuple.split(",").slice(0, 2).map(Number)).filter((pair) => pair.length === 2 && pair.every(Number.isFinite));
}

function kmlToGeoJSON(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  const features = [];
  for (const mark of doc.getElementsByTagName("Placemark")) {
    const properties = { title: childText(mark, "name") || "Placemark", subtitle: childText(mark, "description").replace(/<[^>]+>/g, " ").slice(0, 200) };
    const geometries = [];
    for (const point of mark.getElementsByTagName("Point")) geometries.push({ type: "Point", coordinates: kmlCoordinates(childText(point, "coordinates"))[0] });
    for (const line of mark.getElementsByTagName("LineString")) geometries.push({ type: "LineString", coordinates: kmlCoordinates(childText(line, "coordinates")) });
    for (const line of mark.getElementsByTagName("gx:Track")) {
      const coordinates = [...line.getElementsByTagName("gx:coord")].map((node) => node.textContent.trim().split(/\s+/).slice(0, 2).map(Number));
      geometries.push({ type: "LineString", coordinates });
    }
    for (const polygon of mark.getElementsByTagName("Polygon")) {
      const outer = polygon.getElementsByTagName("outerBoundaryIs")[0];
      const inner = [...polygon.getElementsByTagName("innerBoundaryIs")];
      const ring = (node) => kmlCoordinates(childText(node, "coordinates"));
      if (outer) geometries.push({ type: "Polygon", coordinates: [ring(outer), ...inner.map(ring)] });
    }
    for (const geometry of geometries) if (geometry.coordinates?.length) features.push({ type: "Feature", geometry, properties });
  }
  return { type: "FeatureCollection", features };
}

function parseImport(name, text) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".gpx")) return gpxToGeoJSON(text);
  if (lower.endsWith(".kml")) return kmlToGeoJSON(text);
  const parsed = JSON.parse(text);
  if (parsed.type === "FeatureCollection") return parsed;
  if (parsed.type === "Feature") return { type: "FeatureCollection", features: [parsed] };
  if (parsed.type && parsed.coordinates) return { type: "FeatureCollection", features: [{ type: "Feature", geometry: parsed, properties: {} }] };
  throw new Error("Not GeoJSON");
}

export function mountTools(map, globe) {
  const data = globe.dataLayers;
  const api = data.apiBase;
  const viewer = document.querySelector(".viewer");
  const panel = document.querySelector("#tool-panel");
  const body = document.querySelector("#tool-body");
  const title = document.querySelector("#tool-title");
  const toolButtons = [...document.querySelectorAll("[data-tool]")];
  const say = (message, seconds = 3.5) => document.dispatchEvent(new CustomEvent("globe:toast", { detail: { message, seconds } }));
  let active = null;
  let cleanup = null;

  function open(name, heading, render) {
    close();
    active = name;
    title.textContent = heading;
    body.replaceChildren();
    panel.hidden = false;
    for (const item of toolButtons) item.setAttribute("aria-pressed", String(item.dataset.tool === name));
    cleanup = render() ?? null;
  }

  function close() {
    const done = cleanup;
    cleanup = null;
    active = null;
    panel.hidden = true;
    for (const item of toolButtons) item.setAttribute("aria-pressed", "false");
    map.getCanvas().style.cursor = "";
    done?.();
  }

  document.querySelector("#tool-close").addEventListener("click", close);
  document.addEventListener("globe:escape", () => { if (active) close(); });

  // Clicks while a drawing tool is active go to the tool, not to feature cards.
  let clickHandler = null;
  function captureClicks(handler) {
    clickHandler = handler;
    map.getCanvas().style.cursor = "crosshair";
    map.doubleClickZoom.disable();
    return () => {
      clickHandler = null;
      map.getCanvas().style.cursor = "";
      map.doubleClickZoom.enable();
    };
  }
  map.on("click", (event) => {
    if (!clickHandler) return;
    event.preventDefault();
    event.originalEvent?.stopImmediatePropagation?.();
    clickHandler(event);
  });
  map.on("dblclick", (event) => {
    if (!clickHandler) return;
    event.preventDefault();
    clickHandler({ ...event, finish: true });
  });
  window.__globeToolActive = () => Boolean(clickHandler);

  // --- Shared sources -------------------------------------------------------------------------
  function addGeoLayers(id, { color = "#7be5fb", dataDriven = false, labels = false } = {}) {
    map.addSource(id, { type: "geojson", data: empty });
    const paint = (key) => (dataDriven ? ["coalesce", ["get", key], color] : color);
    map.addLayer({ id: `${id}-fill`, type: "fill", source: id, filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": paint("color"), "fill-opacity": 0.22 } });
    map.addLayer({ id: `${id}-line`, type: "line", source: id, filter: ["!=", ["geometry-type"], "Point"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": paint("color"), "line-width": 2.4 } });
    map.addLayer({ id: `${id}-point`, type: "circle", source: id, filter: ["==", ["geometry-type"], "Point"],
      paint: { "circle-color": paint("color"), "circle-radius": 5.5, "circle-stroke-color": "#07131f", "circle-stroke-width": 1.5 } });
    if (labels) {
      map.addLayer({ id: `${id}-label`, type: "symbol", source: id,
        layout: { "text-field": ["coalesce", ["get", "name"], ["get", "title"], ""], "text-size": 12, "text-offset": [0, 1.1], "text-anchor": "top",
          "symbol-placement": "point" },
        paint: { "text-color": "#f4fbff", "text-halo-color": "#07131f", "text-halo-width": 1.5 } });
    }
  }

  // --- Draw -----------------------------------------------------------------------------------
  addGeoLayers("drawings", { dataDriven: true, labels: true });
  addGeoLayers("sketch", { color: "#ffffff" });
  map.setPaintProperty("sketch-line", "line-dasharray", [2, 1.5]);
  let drawings = readStore(DRAWINGS_KEY, empty);
  if (drawings?.type !== "FeatureCollection") drawings = { ...empty, features: [] };
  const syncDrawings = () => {
    map.getSource("drawings").setData(drawings);
    writeStore(DRAWINGS_KEY, drawings);
  };
  syncDrawings();

  function sketch(points, closed) {
    const features = points.map((coordinates) => ({ type: "Feature", geometry: { type: "Point", coordinates }, properties: {} }));
    if (points.length > 1) {
      features.push({ type: "Feature", properties: {},
        geometry: closed && points.length > 2
          ? { type: "Polygon", coordinates: [[...points, points[0]]] }
          : { type: "LineString", coordinates: points } });
    }
    map.getSource("sketch").setData({ type: "FeatureCollection", features });
  }

  function openDraw() {
    open("draw", "Draw", () => {
      let kind = "area";
      let color = COLORS[0];
      let points = [];
      const status = el("p", null, "hint");
      const kinds = ["area", "line", "pin"].map((value) => button(value[0].toUpperCase() + value.slice(1), () => {
        kind = value;
        points = [];
        sketch(points);
        for (const item of kinds) item.setAttribute("aria-pressed", String(item.textContent.toLowerCase() === value));
        hint();
      }, value === kind));
      const swatches = COLORS.map((value) => {
        const swatch = button("", () => {
          color = value;
          for (const item of swatches) item.setAttribute("aria-pressed", String(item === swatch));
        }, value === color);
        swatch.className = "swatch";
        swatch.style.background = value;
        swatch.setAttribute("aria-label", `Color ${value}`);
        return swatch;
      });
      const list = el("ol");
      const hint = () => {
        status.textContent = kind === "pin" ? "Click the map to drop a pin."
          : `Click to add points. Double-click or press Finish to close the ${kind}. ${points.length ? `${points.length} points.` : ""}`;
      };
      const finish = () => {
        const minimum = kind === "area" ? 3 : kind === "line" ? 2 : 1;
        if (points.length < minimum) return;
        const name = prompt("Name this drawing", `${kind[0].toUpperCase()}${kind.slice(1)} ${drawings.features.length + 1}`);
        const geometry = kind === "area" ? { type: "Polygon", coordinates: [[...points, points[0]]] }
          : kind === "line" ? { type: "LineString", coordinates: points } : { type: "Point", coordinates: points[0] };
        const measure = kind === "area" ? formatArea(areaKm2(points)) : kind === "line" ? formatKm(pathKm(points)) : null;
        drawings.features.push({ type: "Feature", geometry,
          properties: { id: crypto.randomUUID?.() ?? String(Date.now()), name: name || kind, color, kind, measure } });
        points = [];
        sketch(points);
        syncDrawings();
        renderList();
        hint();
      };
      const renderList = () => {
        list.replaceChildren();
        for (const feature of drawings.features) {
          const item = el("li");
          const label = button(`${feature.properties.name}${feature.properties.measure ? ` · ${feature.properties.measure}` : ""}`, () => {
            const bounds = collectionBounds({ features: [feature] });
            if (bounds) map.fitBounds(bounds, { padding: 80, maxZoom: 16, duration: reduceMotion.matches ? 0 : 900 });
          });
          label.className = "linkish";
          label.style.color = feature.properties.color;
          const tools = el("span", null, "item-tools");
          tools.append(
            button("Rename", () => {
              const name = prompt("Rename drawing", feature.properties.name);
              if (name) { feature.properties.name = name; syncDrawings(); renderList(); }
            }),
            button("Delete", () => {
              drawings.features = drawings.features.filter((other) => other !== feature);
              syncDrawings();
              renderList();
            }),
          );
          item.append(label, tools);
          list.append(item);
        }
        if (!drawings.features.length) list.append(el("li", "No drawings yet. They are saved in this browser."));
      };
      body.append(row(...kinds), row(...swatches), status,
        row(button("Finish", finish), button("Undo point", () => { points.pop(); sketch(points, kind === "area"); hint(); }),
          button("Export GeoJSON", () => download("drawings.geojson", JSON.stringify(drawings, null, 2), "application/geo+json"))),
        list);
      renderList();
      hint();
      const release = captureClicks((event) => {
        if (event.finish) return finish();
        points.push([event.lngLat.lng, event.lngLat.lat]);
        if (kind === "pin") return finish();
        sketch(points, kind === "area");
        hint();
      });
      return () => { release(); sketch([]); };
    });
  }

  // --- Measure --------------------------------------------------------------------------------
  function openMeasure() {
    open("measure", "Measure", () => {
      let points = [];
      const distance = el("p", "0 m", "stat");
      const area = el("p", null, "hint");
      const update = () => {
        sketch(points, points.length > 2);
        distance.textContent = formatKm(pathKm(points));
        area.textContent = points.length > 2 ? `Enclosed area ${formatArea(areaKm2(points))} · perimeter ${formatKm(pathKm([...points, points[0]]))}` : "Add three or more points for an area.";
      };
      body.append(el("p", "Click points on the map. Distances follow the curve of the Earth.", "hint"), distance, area,
        row(button("Undo", () => { points.pop(); update(); }), button("Clear", () => { points = []; update(); })));
      update();
      const release = captureClicks((event) => {
        if (event.finish) return;
        points.push([event.lngLat.lng, event.lngLat.lat]);
        update();
      });
      return () => { release(); sketch([]); };
    });
  }

  // --- Import ---------------------------------------------------------------------------------
  const imports = [];
  function openImport() {
    open("import", "Import", () => {
      const list = el("ul");
      const renderList = () => {
        list.replaceChildren();
        for (const entry of imports) {
          const item = el("li");
          const label = button(`${entry.name} · ${entry.count} features`, () => entry.bounds && map.fitBounds(entry.bounds, { padding: 60, maxZoom: 15 }));
          label.className = "linkish";
          const tools = el("span", null, "item-tools");
          tools.append(button("Remove", () => {
            for (const suffix of ["fill", "line", "point", "label"]) if (map.getLayer(`${entry.id}-${suffix}`)) map.removeLayer(`${entry.id}-${suffix}`);
            map.removeSource(entry.id);
            imports.splice(imports.indexOf(entry), 1);
            renderList();
          }));
          item.append(label, tools);
          list.append(item);
        }
        if (!imports.length) list.append(el("li", "Nothing imported yet."));
      };
      const choose = async () => {
        const file = await pickFile(".geojson,.json,.gpx,.kml,application/geo+json,application/gpx+xml,application/vnd.google-earth.kml+xml");
        if (!file) return;
        if (file.size > 25_000_000) return say("That file is over 25 MB. Try a smaller extract.");
        try {
          const collection = parseImport(file.name, await file.text());
          if (!collection.features.length) return say("No features found in that file.");
          const id = `import-${Date.now()}`;
          addGeoLayers(id, { color: COLORS[imports.length % COLORS.length], labels: true });
          map.getSource(id).setData(collection);
          const bounds = collectionBounds(collection);
          imports.push({ id, name: file.name, count: collection.features.length, bounds });
          if (bounds) map.fitBounds(bounds, { padding: 60, maxZoom: 15, duration: reduceMotion.matches ? 0 : 1000 });
          renderList();
        } catch {
          say("Could not read that file. Use GeoJSON, GPX or KML.");
        }
      };
      body.append(el("p", "GeoJSON, GPX and KML files are read in your browser and never uploaded.", "hint"), row(button("Choose file…", choose)), list);
      renderList();
    });
  }

  // Drop files anywhere on the globe to import them.
  viewer.addEventListener("dragover", (event) => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); });
  viewer.addEventListener("drop", async (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    event.preventDefault();
    if (active !== "import") openImport();
    try {
      const collection = parseImport(file.name, await file.text());
      const id = `import-${Date.now()}`;
      addGeoLayers(id, { color: COLORS[imports.length % COLORS.length], labels: true });
      map.getSource(id).setData(collection);
      const bounds = collectionBounds(collection);
      imports.push({ id, name: file.name, count: collection.features.length, bounds });
      if (bounds) map.fitBounds(bounds, { padding: 60, maxZoom: 15 });
      openImport();
    } catch {
      say("Could not read that file. Use GeoJSON, GPX or KML.");
    }
  });

  // --- Scene director -------------------------------------------------------------------------
  let scenes = readStore(SCENES_KEY, []);
  if (!Array.isArray(scenes)) scenes = [];
  let playing = false;

  function camera() {
    const { lng, lat } = map.getCenter();
    return { center: [Number(lng.toFixed(5)), Number(lat.toFixed(5))], zoom: Number(map.getZoom().toFixed(2)),
      bearing: Number(map.getBearing().toFixed(1)), pitch: Number(map.getPitch().toFixed(1)) };
  }

  async function playScenes(onStep) {
    if (playing || scenes.length < 1) return;
    playing = true;
    for (let index = 0; index < scenes.length && playing; index++) {
      const shot = scenes[index];
      onStep?.(index);
      await new Promise((resolve) => {
        map.once("moveend", resolve);
        if (reduceMotion.matches) map.jumpTo(shot);
        else map.flyTo({ ...shot, duration: (shot.seconds ?? 4) * 1000, essential: true });
      });
      if (shot.hold) await new Promise((resolve) => setTimeout(resolve, shot.hold * 1000));
    }
    playing = false;
    onStep?.(-1);
  }

  function openScenes() {
    open("scenes", "Scene director", () => {
      const list = el("ol");
      const save = () => writeStore(SCENES_KEY, scenes);
      const renderList = (current = -1) => {
        list.replaceChildren();
        scenes.forEach((shot, index) => {
          const item = el("li");
          const label = button(`${shot.name || `Shot ${index + 1}`} · z${shot.zoom} · ${shot.seconds ?? 4}s`, () => map.flyTo({ ...shot, duration: 1200 }));
          label.className = "linkish";
          if (index === current) label.style.color = "var(--accent)";
          const tools = el("span", null, "item-tools");
          tools.append(
            button("↑", () => { if (index) { [scenes[index - 1], scenes[index]] = [scenes[index], scenes[index - 1]]; save(); renderList(); } }),
            button("Time", () => {
              const seconds = Number(prompt("Seconds to fly to this shot", shot.seconds ?? 4));
              if (seconds > 0 && seconds <= 60) { shot.seconds = seconds; save(); renderList(); }
            }),
            button("Update", () => { Object.assign(shot, camera()); save(); renderList(); }),
            button("×", () => { scenes.splice(index, 1); save(); renderList(); }),
          );
          item.append(label, tools);
          list.append(item);
        });
        if (!scenes.length) list.append(el("li", "Frame a view, then add it as a shot."));
      };
      const importScenes = async () => {
        const file = await pickFile(".json,application/json");
        if (!file) return;
        try {
          const parsed = JSON.parse(await file.text());
          const shots = (Array.isArray(parsed) ? parsed : parsed.shots ?? []).filter((shot) =>
            Array.isArray(shot.center) && shot.center.length === 2 && shot.center.every(Number.isFinite) && Number.isFinite(shot.zoom));
          if (!shots.length) return say("No camera shots in that file.");
          scenes = shots.map(({ name, center, zoom, bearing = 0, pitch = 0, seconds = 4, hold = 0 }) => ({ name, center, zoom, bearing, pitch, seconds, hold }));
          save();
          renderList();
        } catch {
          say("That is not a scene file.");
        }
      };
      body.append(
        el("p", "Add shots from the current camera, then play them as one flight. Saved in this browser.", "hint"),
        row(button("Add shot", () => {
          scenes.push({ ...camera(), name: `Shot ${scenes.length + 1}`, seconds: 4 });
          save();
          renderList();
        }), button("Play", () => playScenes(renderList)), button("Stop", () => { playing = false; map.stop(); })),
        list,
        row(button("Export", () => download("scenes.json", JSON.stringify({ version: 1, shots: scenes }, null, 2))),
          button("Import", importScenes), button("Clear all", () => { if (confirm("Remove all shots?")) { scenes = []; save(); renderList(); } })),
      );
      renderList();
    });
  }

  // --- Recent imagery -------------------------------------------------------------------------
  let imageryScene = null;
  function removeImagery() {
    if (map.getLayer("recent-imagery")) map.removeLayer("recent-imagery");
    if (map.getSource("recent-imagery")) map.removeSource("recent-imagery");
    imageryScene = null;
  }

  function showScene(scene, opacity) {
    removeImagery();
    map.addSource("recent-imagery", { type: "image", url: scene.preview, coordinates: scene.corners });
    const beforeId = map.getStyle().layers.find((layer) => layer.id.startsWith("data-") || layer.id === "street-road-names")?.id;
    map.addLayer({ id: "recent-imagery", type: "raster", source: "recent-imagery", paint: { "raster-opacity": opacity, "raster-fade-duration": 0 } }, beforeId);
    imageryScene = scene;
  }

  function openImagery() {
    open("imagery", "Recent imagery", () => {
      const list = el("ol");
      const opacity = el("input");
      Object.assign(opacity, { type: "range", min: "0.1", max: "1", step: "0.05", value: "0.9" });
      opacity.setAttribute("aria-label", "Imagery opacity");
      opacity.addEventListener("input", () => map.getLayer("recent-imagery") && map.setPaintProperty("recent-imagery", "raster-opacity", Number(opacity.value)));
      const status = el("p", null, "hint");
      const search = async () => {
        const { lat, lng } = map.getCenter().wrap();
        status.textContent = "Searching Sentinel-2 scenes from the last 45 days…";
        list.replaceChildren();
        try {
          const response = await fetch(`${api}/imagery/recent?lat=${lat.toFixed(3)}&lon=${lng.toFixed(3)}`);
          if (!response.ok) throw new Error();
          const result = await response.json();
          if (!result.scenes.length) {
            status.textContent = "No scene under 40% cloud in the last 45 days here.";
            return;
          }
          status.textContent = `${result.scenes.length} scenes. Each preview is a low-resolution true-color image of one 110 km tile. ${result.source}.`;
          result.scenes.forEach((scene, index) => {
            const item = el("li");
            const label = button(`${scene.datetime.slice(0, 10)} · ${Math.round(scene.cloud_cover ?? 0)}% cloud${(scene.nodata ?? 0) > 40 ? " · partial" : ""}`, () => {
              showScene(scene, Number(opacity.value));
              for (const other of list.querySelectorAll("button.linkish")) other.style.color = "";
              label.style.color = "var(--accent)";
            });
            label.className = "linkish";
            const link = el("a", "STAC");
            link.href = scene.url;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            const tools = el("span", null, "item-tools");
            tools.append(link);
            item.append(label, tools);
            list.append(item);
            if (index === 0) label.click();
          });
        } catch {
          status.textContent = "Earth Search is unavailable right now.";
        }
      };
      body.append(el("p", "Drapes the newest low-cloud Sentinel-2 scene over the map center. Zoom to about 9–11 first.", "hint"),
        row(button("Search here", search), button("Remove", removeImagery)), el("label", "Opacity"), opacity, status, list);
      if (imageryScene) status.textContent = `Showing ${imageryScene.datetime.slice(0, 10)}.`;
    });
  }

  // --- Walk / cycle routes --------------------------------------------------------------------
  map.addSource("tool-route", { type: "geojson", data: empty });
  map.addLayer({ id: "tool-route-casing", type: "line", source: "tool-route", layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#07131f", "line-width": 7, "line-opacity": 0.8 } });
  map.addLayer({ id: "tool-route", type: "line", source: "tool-route", layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["match", ["get", "profile"], "foot", "#8ff0a4", "bike", "#ffd166", "#7be5fb"], "line-width": 4 } });
  let flyAlong = null;

  function stopFlyAlong() {
    if (flyAlong) cancelAnimationFrame(flyAlong);
    flyAlong = null;
  }

  function startFlyAlong(coordinates, minutes) {
    stopFlyAlong();
    const total = pathKm(coordinates);
    if (!total) return;
    const duration = Math.min(90, Math.max(12, total * 4)) * 1000;
    const cumulative = [0];
    for (let i = 1; i < coordinates.length; i++) cumulative.push(cumulative[i - 1] + distanceKm(coordinates[i - 1], coordinates[i]));
    const started = performance.now();
    const position = (km) => {
      let index = cumulative.findIndex((value) => value >= km);
      if (index <= 0) index = 1;
      const span = cumulative[index] - cumulative[index - 1] || 1;
      const t = (km - cumulative[index - 1]) / span;
      const [a, b] = [coordinates[index - 1], coordinates[index]];
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    };
    const frame = (now) => {
      const progress = Math.min(1, (now - started) / duration);
      const here = position(progress * total);
      const ahead = position(Math.min(total, progress * total + total * 0.02));
      const bearing = (Math.atan2(ahead[0] - here[0], ahead[1] - here[1]) * 180) / Math.PI;
      map.jumpTo({ center: here, bearing, pitch: 62, zoom: Math.max(map.getZoom(), 15.5) });
      if (progress < 1) flyAlong = requestAnimationFrame(frame);
      else flyAlong = null;
    };
    say(`Flying along ${formatKm(total)} (${minutes} min on the ground). Press Stop to end.`);
    flyAlong = requestAnimationFrame(frame);
  }

  function openWalk() {
    open("walk", "Walk and bike routes", () => {
      let profile = "foot";
      let start = null;
      let route = null;
      const status = el("p", "Click a start point on the map.", "hint");
      const steps = el("ol");
      const profiles = [["foot", "Walk"], ["bike", "Bike"], ["car", "Drive"]].map(([value, label]) => button(label, () => {
        profile = value;
        for (const item of profiles) item.setAttribute("aria-pressed", String(item === profiles.find((p) => p.dataset.profile === value)));
        if (route) request(route.start, route.end);
      }, value === profile));
      profiles.forEach((item, index) => { item.dataset.profile = ["foot", "bike", "car"][index]; });
      const summary = el("p", null, "stat");
      const request = async (from, to) => {
        status.textContent = "Finding a route…";
        steps.replaceChildren();
        summary.textContent = "";
        const params = new URLSearchParams({ start_lat: from[1].toFixed(5), start_lon: from[0].toFixed(5), end_lat: to[1].toFixed(5), end_lon: to[0].toFixed(5) });
        try {
          const response = await fetch(`${api}/routes/${profile}?${params}`);
          const result = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(result.detail || "Routing is unavailable right now.");
          route = { start: from, end: to, result };
          map.getSource("tool-route").setData({ type: "Feature", geometry: result.geometry, properties: { profile } });
          summary.textContent = `${formatKm(result.distance_km)} · ${result.duration_min} min`;
          status.textContent = `${result.source}. Click the map to start a new route.`;
          for (const step of result.steps) {
            const item = el("li");
            const label = button(`${step.text}${step.distance_m ? ` · ${formatKm(step.distance_m / 1000)}` : ""}`, () => {
              if (step.location) map.flyTo({ center: step.location, zoom: Math.max(map.getZoom(), 16), duration: reduceMotion.matches ? 0 : 900 });
            });
            label.className = "linkish";
            item.append(label);
            steps.append(item);
          }
        } catch (error) {
          status.textContent = error.message;
        }
      };
      body.append(row(...profiles), status, summary,
        row(button("Fly along", () => route && startFlyAlong(route.result.geometry.coordinates, route.result.duration_min)),
          button("Stop", () => { stopFlyAlong(); map.easeTo({ pitch: 0, duration: 600 }); }),
          button("Clear", () => { route = null; start = null; map.getSource("tool-route").setData(empty); steps.replaceChildren(); summary.textContent = ""; sketch([]); status.textContent = "Click a start point on the map."; })),
        steps);
      const release = captureClicks((event) => {
        if (event.finish) return;
        const here = [event.lngLat.lng, event.lngLat.lat];
        if (!start) {
          start = here;
          sketch([here]);
          status.textContent = "Now click the destination.";
          return;
        }
        sketch([start, here]);
        request(start, here);
        start = null;
      });
      return () => { release(); stopFlyAlong(); sketch([]); };
    });
  }

  // --- Radio tuner ----------------------------------------------------------------------------
  // Plays through the shared in-page player (radio.js), so the globe's mini player controls it too.
  let tunedIndex = -1;

  function openRadio() {
    open("radio", "Radio tuner", () => {
      const status = el("p", null, "hint");
      const station = el("p", "—", "stat");
      const dial = el("input");
      dial.type = "range";
      dial.setAttribute("aria-label", "Tune across stations from west to east");
      const ready = () => {
        const stations = data.features("radio")
          .filter((feature) => feature.geometry?.type === "Point" && /^https?:/.test(feature.properties.Stream ?? ""))
          .sort((a, b) => a.geometry.coordinates[0] - b.geometry.coordinates[0]);
        if (!stations.length) {
          status.textContent = "Loading stations…";
          return false;
        }
        Object.assign(dial, { min: "0", max: String(stations.length - 1), step: "1" });
        dial.value = String(Math.max(0, tunedIndex));
        status.textContent = `${stations.length} stations, west to east. Streams are run by the stations; some will not play.`;
        let timer;
        const tune = (index, play) => {
          const feature = stations[index];
          tunedIndex = index;
          station.textContent = `${feature.properties.title} · ${feature.properties.subtitle ?? ""}`;
          map.easeTo({ center: feature.geometry.coordinates, zoom: Math.max(3, Math.min(map.getZoom(), 6)), duration: reduceMotion.matches ? 0 : 700 });
          clearTimeout(timer);
          if (play) timer = setTimeout(() => globe.radio.play(feature), 350);
        };
        dial.oninput = () => tune(Number(dial.value), true);
        if (tunedIndex >= 0) station.textContent = stations[tunedIndex]?.properties.title ?? "—";
        return true;
      };
      body.append(el("p", "Turn the dial to hop between geolocated internet radio stations. They play right here; use the round button on the globe to pause.", "hint"), dial, station,
        row(button("Stop", () => globe.radio.pause()),
          button("Random", () => { dial.value = String(Math.floor(Math.random() * (Number(dial.max) + 1))); dial.dispatchEvent(new Event("input")); })),
        status);
      if (!data.isActive("radio")) data.setLayer("radio", true);
      if (!ready()) {
        const wait = (event) => { if (event.detail.id === "radio" && ready()) document.removeEventListener("globe:layerdata", wait); };
        document.addEventListener("globe:layerdata", wait);
        return () => document.removeEventListener("globe:layerdata", wait);
      }
    });
  }

  document.addEventListener("globe:command", (event) => {
    const { command, say: reply } = event.detail;
    if (/^(radio|tune|play radio)\b/.test(command)) {
      openRadio();
      reply("Radio tuner open. Move the dial to tune.");
    }
  });

  // --- Simulated traffic ----------------------------------------------------------------------
  // Vehicles move along every drawn road. Without live data, how many there are and how fast they
  // go come from the road's class and the local time of day (rush hours are slower). With a TomTom
  // key, each road takes its speed from TomTom's live flow (relative speed of the nearest segment).
  const FREE_FLOW = { motorway: 110, trunk: 90, primary: 70, secondary: 55, tertiary: 45, minor: 30, service: 15, busway: 35 };
  const PER_KM = { motorway: 40, trunk: 30, primary: 24, secondary: 16, tertiary: 12, minor: 5, service: 2, busway: 3 };
  const SENSITIVITY = { motorway: 0.75, trunk: 0.7, primary: 0.6, secondary: 0.5, tertiary: 0.4, minor: 0.25, service: 0.1, busway: 0.3 };
  const FLOW_SOURCE = "traffic-flow";
  const FLOW_LAYER = "Traffic flow";
  const flowUrl = globe.config?.traffic_flow_tiles_url;
  const SPEED_COLORS = ["#ff5a5a", "#ffd166", "#5ee08a"];
  map.addSource("sim-traffic", { type: "geojson", data: empty });
  map.addLayer({ id: "sim-traffic", type: "circle", source: "sim-traffic",
    paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 1.4, 14, 2.6, 17, 5], "circle-color": ["get", "color"],
      "circle-stroke-color": "#07131f", "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 11, 0, 14, 0.6] } });
  let traffic = null;

  /** Local hour at the map center from its longitude (solar time; close enough for traffic). */
  const localHour = (date = new Date()) => {
    const lon = map.getCenter().wrap().lng;
    return ((date.getUTCHours() + date.getUTCMinutes() / 60 + lon / 15) % 24 + 24) % 24;
  };
  /** Share of peak traffic on the road at an hour: quiet at night, peaks around 08:00 and 17:30. */
  function demand(hour) {
    const bump = (center, width) => Math.exp(-((hour - center) ** 2) / (2 * width * width));
    const day = hour > 6 && hour < 22 ? 0.45 : 0;
    return Math.min(1, 0.08 + day * Math.sin(Math.PI * (hour - 6) / 16) + 0.5 * bump(8, 1.1) + 0.55 * bump(17.5, 1.4));
  }

  function roadLines() {
    const layers = ["street-main-roads", "street-local-roads"].filter((id) => map.getLayer(id));
    if (!layers.length) return [];
    const lines = [];
    const seen = new Set();
    for (const feature of map.queryRenderedFeatures({ layers })) {
      const cls = feature.properties.class;
      if (!(cls in FREE_FLOW)) continue; // no cars on paths, tracks, rail or ferries
      const geometry = feature.geometry;
      const parts = geometry.type === "LineString" ? [geometry.coordinates] : geometry.type === "MultiLineString" ? geometry.coordinates : [];
      for (const coordinates of parts) {
        const key = `${coordinates[0]}|${coordinates.at(-1)}`;
        if (seen.has(key)) continue; // tiles repeat a road at their edges
        seen.add(key);
        const cumulative = [0];
        for (let i = 1; i < coordinates.length; i++) cumulative.push(cumulative[i - 1] + distanceKm(coordinates[i - 1], coordinates[i]));
        const length = cumulative.at(-1);
        if (length < 0.02) continue;
        const oneway = Number(feature.properties.oneway) || 0;
        lines.push({ coordinates, cumulative, length, cls, oneway, level: null, closed: false });
      }
    }
    return lines;
  }

  // --- Live flow (TomTom) ---
  function ensureFlowSource() {
    if (!flowUrl || map.getSource(FLOW_SOURCE)) return;
    map.addSource(FLOW_SOURCE, { type: "vector", tiles: [location.origin + flowUrl], minzoom: 0, maxzoom: 22 });
    // Invisible: it only keeps the flow tiles loaded so the simulator can read them.
    map.addLayer({ id: "traffic-flow-probe", type: "line", source: FLOW_SOURCE, "source-layer": FLOW_LAYER,
      paint: { "line-opacity": 0, "line-width": 1 } }, "sim-traffic");
  }
  function removeFlowSource() {
    if (map.getLayer("traffic-flow-probe")) map.removeLayer("traffic-flow-probe");
    if (map.getSource(FLOW_SOURCE)) map.removeSource(FLOW_SOURCE);
  }
  /** Give each road the relative speed of the nearest TomTom segment (within about 40 m). */
  function applyFlow(lines) {
    if (!map.getSource(FLOW_SOURCE)) return 0;
    const cell = 0.001;
    const grid = new Map();
    for (const feature of map.querySourceFeatures(FLOW_SOURCE, { sourceLayer: FLOW_LAYER })) {
      const level = Number(feature.properties.traffic_level);
      const closed = Boolean(feature.properties.road_closure);
      if (!Number.isFinite(level) && !closed) continue;
      const geometry = feature.geometry;
      const parts = geometry.type === "LineString" ? [geometry.coordinates] : geometry.type === "MultiLineString" ? geometry.coordinates : [];
      for (const coordinates of parts) {
        for (let i = 0; i < coordinates.length; i++) {
          const points = [coordinates[i]];
          if (i) points.push([(coordinates[i][0] + coordinates[i - 1][0]) / 2, (coordinates[i][1] + coordinates[i - 1][1]) / 2]);
          for (const point of points) {
            const key = `${Math.floor(point[0] / cell)},${Math.floor(point[1] / cell)}`;
            if (!grid.has(key)) grid.set(key, []);
            grid.get(key).push({ point, level: Number.isFinite(level) ? level : 0, closed });
          }
        }
      }
    }
    if (!grid.size) return 0;
    let matched = 0;
    for (const line of lines) {
      const middle = positionOn(line, line.length / 2);
      const gx = Math.floor(middle[0] / cell);
      const gy = Math.floor(middle[1] / cell);
      let best = null;
      let bestKm = 0.04;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const candidate of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
          const km = distanceKm(middle, candidate.point);
          if (km < bestKm) { bestKm = km; best = candidate; }
        }
      }
      line.level = best ? best.level : null;
      line.closed = best ? best.closed : false;
      if (best) matched++;
    }
    return matched;
  }

  function positionOn(line, km) {
    const { coordinates, cumulative } = line;
    let low = 0;
    let high = cumulative.length - 1;
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (cumulative[mid] <= km) low = mid; else high = mid;
    }
    const step = cumulative[high] - cumulative[low];
    const t = step ? Math.min(1, Math.max(0, (km - cumulative[low]) / step)) : 0;
    const [a, b] = [coordinates[low], coordinates[high]];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }

  /** Current speed on a road in km/h, and whether it comes from live data. */
  function roadSpeed(line, load) {
    const free = FREE_FLOW[line.cls];
    if (line.closed) return { kmh: 0, live: true };
    if (line.level !== null) return { kmh: free * Math.max(0.04, line.level), live: true };
    return { kmh: free * (1 - 0.7 * SENSITIVITY[line.cls] * load ** 2), live: false };
  }
  const speedColor = (ratio) => SPEED_COLORS[ratio >= 0.75 ? 2 : ratio >= 0.4 ? 1 : 0];

  function startTraffic({ max, speedUp }) {
    stopTraffic({ keepFlow: true });
    const lines = roadLines();
    if (!lines.length) return null;
    if (flowUrl) ensureFlowSource();
    const live = flowUrl ? applyFlow(lines) : 0;
    const hour = localHour();
    const load = demand(hour);
    // How many vehicles each road gets: by class, by time of day, and (with live data) more where it is slow.
    const weights = lines.map((line) => {
      if (line.closed) return 0;
      const jam = line.level === null ? 1 : 1 + 1.5 * (1 - line.level);
      return line.length * PER_KM[line.cls] * (0.15 + load) * jam;
    });
    const wanted = Math.round(weights.reduce((sum, weight) => sum + weight, 0));
    const count = Math.max(1, Math.min(max, wanted));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    const cdf = [];
    weights.reduce((sum, weight, index) => (cdf[index] = sum + weight / total), 0);
    const pick = () => {
      const r = Math.random();
      let low = 0;
      let high = cdf.length - 1;
      while (low < high) { const mid = (low + high) >> 1; if (cdf[mid] < r) low = mid + 1; else high = mid; }
      return lines[low];
    };
    const place = (car, line, anywhere) => {
      car.line = line;
      car.forward = line.oneway === 1 ? true : line.oneway === -1 ? false : Math.random() < 0.5;
      car.at = anywhere ? Math.random() * line.length : car.forward ? 0 : line.length;
      car.jitter = 0.85 + Math.random() * 0.3;
      const { kmh } = roadSpeed(line, load);
      car.speed = kmh * car.jitter;
      car.color = speedColor(kmh / FREE_FLOW[line.cls]);
    };
    const cars = Array.from({ length: count }, () => { const car = {}; place(car, pick(), true); return car; });
    let last = performance.now();
    let drawn = 0;
    const frame = (now) => {
      traffic.frame = requestAnimationFrame(frame);
      if (now - drawn < 33) return; // about 30 frames a second is plenty
      drawn = now;
      const hours = Math.min(0.1, (now - last) / 1000) / 3600;
      last = now;
      const features = [];
      for (const car of cars) {
        car.at += (car.forward ? 1 : -1) * car.speed * hours * traffic.speedUp;
        if (car.at > car.line.length || car.at < 0) place(car, pick(), false);
        features.push({ type: "Feature", geometry: { type: "Point", coordinates: positionOn(car.line, car.at) }, properties: { color: car.color } });
      }
      map.getSource("sim-traffic").setData({ type: "FeatureCollection", features });
    };
    traffic = { frame: requestAnimationFrame(frame), speedUp, cars, lines, place, load };
    // Live flow tiles may still be loading, and TomTom updates every couple of minutes: re-read them.
    if (flowUrl) {
      const refresh = () => {
        if (!traffic) return;
        traffic.live = applyFlow(lines);
        for (const car of cars) {
          const { kmh } = roadSpeed(car.line, load);
          car.speed = kmh * car.jitter;
          car.color = speedColor(kmh / FREE_FLOW[car.line.cls]);
        }
        traffic.onUpdate?.();
      };
      traffic.retry = setTimeout(refresh, 2500);
      traffic.timer = setInterval(refresh, 120000);
    }
    traffic.live = live;
    return { count, wanted, hour, load, roads: lines.length };
  }

  function stopTraffic({ keepFlow = false } = {}) {
    if (!keepFlow) removeFlowSource();
    if (traffic) {
      cancelAnimationFrame(traffic.frame);
      clearTimeout(traffic.retry);
      clearInterval(traffic.timer);
    }
    traffic = null;
    map.getSource("sim-traffic").setData(empty);
  }

  function openTraffic() {
    open("traffic", "Traffic simulation", () => {
      const status = el("p", null, "hint");
      status.setAttribute("role", "status");
      const density = el("input");
      Object.assign(density, { type: "range", min: "200", max: "4000", step: "100", value: "1500" });
      density.setAttribute("aria-label", "Most vehicles to draw");
      const pace = el("select");
      for (const [value, label] of [["1", "Real time"], ["5", "5× faster"], ["15", "15× faster"], ["60", "60× faster"]]) {
        const option = el("option", label);
        option.value = value;
        pace.append(option);
      }
      pace.value = "5";
      pace.setAttribute("aria-label", "Simulation speed");
      const legend = el("p", null, "hint traffic-legend");
      legend.innerHTML = '<span style="color:#5ee08a">●</span> free flow <span style="color:#ffd166">●</span> slow <span style="color:#ff5a5a">●</span> jammed';
      let info = null;
      const describe = () => {
        if (!traffic || !info) return;
        const time = `${String(Math.floor(info.hour)).padStart(2, "0")}:${String(Math.floor((info.hour % 1) * 60)).padStart(2, "0")}`;
        const source = !flowUrl
          ? `Speeds are simulated from road type and the local time (${time}, ${Math.round(info.load * 100)}% of peak traffic). Add TOMTOM_API_KEY to .env for live speeds.`
          : traffic.live
            ? `Speeds on ${traffic.live} of ${info.roads} roads come from TomTom live flow (refreshed every 2 minutes); the rest are simulated for ${time} local time.`
            : `Waiting for TomTom live flow… speeds are simulated for ${time} local time until it loads.`;
        const capped = info.wanted > info.count ? ` (capped from ${info.wanted.toLocaleString()})` : "";
        status.textContent = `${info.count.toLocaleString()} vehicles${capped} on ${info.roads.toLocaleString()} roads. ${source} Vehicle positions are made up.`;
      };
      const run = () => {
        if (map.getZoom() < 11) {
          stopTraffic();
          status.textContent = "Zoom in to city level (11+) so roads are drawn; the simulation starts on its own.";
          return;
        }
        info = startTraffic({ max: Number(density.value), speedUp: Number(pace.value) });
        if (!info) {
          status.textContent = "Waiting for the street map to draw roads…";
          map.once("idle", () => { if (!traffic && active === "traffic") run(); });
          return;
        }
        traffic.onUpdate = describe;
        describe();
      };
      density.addEventListener("change", () => traffic && run());
      pace.addEventListener("change", () => { if (traffic) traffic.speedUp = Number(pace.value); });
      body.append(el("p", flowUrl
          ? "Vehicles drive every road in view at TomTom's live speeds; how many there are follows road type and the local time."
          : "Vehicles drive every road in view. Density and speed follow road type and the local time of day, with slower rush hours.", "hint"),
        el("label", "Most vehicles"), density, el("label", "Speed"), pace,
        row(button("Start", run), button("Stop", () => stopTraffic())), legend, status);
      run();
      let pending;
      const onMove = () => { clearTimeout(pending); pending = setTimeout(() => { if (traffic || map.getZoom() >= 11) run(); }, 400); };
      map.on("moveend", onMove);
      // Closing the panel leaves the vehicles running; Stop clears them.
      return () => { clearTimeout(pending); map.off("moveend", onMove); };
    });
  }

  // --- Camera viewsheds -----------------------------------------------------------------------
  map.addSource("viewsheds", { type: "geojson", data: empty });
  map.addLayer({ id: "viewsheds-fill", type: "fill", source: "viewsheds", paint: { "fill-color": "#ffd166", "fill-opacity": 0.16 } });
  map.addLayer({ id: "viewsheds-line", type: "line", source: "viewsheds", paint: { "line-color": "#ffd166", "line-width": 1, "line-opacity": 0.7 } });
  let viewshedsOn = false;

  function cone([lon, lat], heading, fov, range) {
    const points = [[lon, lat]];
    const steps = 12;
    const metersPerDegLat = 111_320;
    const metersPerDegLon = 111_320 * Math.cos((lat * Math.PI) / 180);
    for (let i = 0; i <= steps; i++) {
      const angle = ((heading - fov / 2 + (fov * i) / steps) * Math.PI) / 180;
      points.push([lon + (Math.sin(angle) * range) / metersPerDegLon, lat + (Math.cos(angle) * range) / metersPerDegLat]);
    }
    points.push([lon, lat]);
    return { type: "Polygon", coordinates: [points] };
  }

  function drawViewsheds() {
    if (!viewshedsOn) return map.getSource("viewsheds").setData(empty);
    const features = [];
    for (const { layer, features: items } of data.loaded()) {
      if (layer.category !== "Cameras") continue;
      for (const feature of items) {
        const heading = Number(feature.properties["Heading (°)"]);
        if (feature.geometry?.type !== "Point" || !Number.isFinite(heading)) continue;
        const fov = Number(feature.properties["Field of view (°)"]) || 60;
        const range = Number(feature.properties["Range (m)"]) || 150;
        features.push({ type: "Feature", geometry: cone(feature.geometry.coordinates, heading, Math.min(170, fov), Math.min(2000, range)), properties: {} });
      }
    }
    map.getSource("viewsheds").setData({ type: "FeatureCollection", features });
    return features.length;
  }

  function openViewsheds() {
    open("viewsheds", "Camera viewsheds", () => {
      const status = el("p", null, "hint");
      viewshedStatus = status;
      const toggle = button(viewshedsOn ? "Hide cones" : "Show cones", () => {
        viewshedsOn = !viewshedsOn;
        toggle.textContent = viewshedsOn ? "Hide cones" : "Show cones";
        toggle.setAttribute("aria-pressed", String(viewshedsOn));
        update();
      }, viewshedsOn);
      const update = () => {
        const count = drawViewsheds();
        status.textContent = viewshedsOn
          ? count ? `${count} camera cones from published or estimated headings. Missing range or field of view uses 150 m and 60°.`
            : "No camera with a heading is loaded. Turn on Tallinn, Caltrans or the world camera pack."
          : "Cones are hidden.";
      };
      body.append(el("p", "Draws what each camera can see, from its heading, field of view and range.", "hint"), row(toggle,
        button("Load camera packs", () => { for (const id of ["tallinn-cameras", "caltrans-cameras", "world-cameras"]) data.setLayer(id, true); })), status);
      if (!viewshedsOn) toggle.click();
      else update();
    });
  }
  let viewshedStatus = null;
  document.addEventListener("globe:layerdata", () => {
    if (!viewshedsOn) return;
    const count = drawViewsheds();
    if (active === "viewsheds" && viewshedStatus && count) {
      viewshedStatus.textContent = `${count} camera cones from published or estimated headings. Missing range or field of view uses 150 m and 60°.`;
    }
  });

  // --- Provider status ------------------------------------------------------------------------
  function openStatus() {
    open("status", "Provider status", () => {
      const summary = el("p", "Loading…", "hint");
      const list = el("ul");
      const load = async () => {
        try {
          const result = await (await fetch(`${api}/status`)).json();
          const { ok, stale, error, unused } = result.counts;
          summary.textContent = `${ok} answering · ${stale} serving cached data · ${error} failing · ${unused} not used since the server started.`;
          list.replaceChildren();
          const order = { error: 0, stale: 1, ok: 2 };
          for (const layer of result.layers.filter((item) => item.state !== "unused").sort((a, b) => order[a.state] - order[b.state])) {
            const item = el("li");
            const mark = layer.state === "ok" ? "●" : layer.state === "stale" ? "◐" : "✕";
            const color = layer.state === "ok" ? "#8ff0a4" : layer.state === "stale" ? "#ffd166" : "#ff6b81";
            const icon = el("span", `${mark} `);
            icon.style.color = color;
            const detail = layer.state === "error" ? layer.error : `${(layer.count ?? 0).toLocaleString()} features · ${layer.ms} ms`;
            item.append(icon, document.createTextNode(`${layer.name} · ${layer.sources.join(", ")} · ${detail}`));
            list.append(item);
          }
          if (!list.children.length) list.append(el("li", "Turn on some layers to see how their providers respond."));
        } catch {
          summary.textContent = "Status is unavailable.";
        }
      };
      body.append(summary, row(button("Refresh", load)), list);
      load();
      const timer = setInterval(load, 15000);
      return () => clearInterval(timer);
    });
  }

  // --- Agent annotations (from the MCP server or the HTTP API) --------------------------------
  map.addSource("annotations", { type: "geojson", data: empty });
  map.addLayer({ id: "annotations-halo", type: "circle", source: "annotations",
    paint: { "circle-radius": 13, "circle-color": ["get", "color"], "circle-opacity": 0.22 } });
  map.addLayer({ id: "annotations", type: "circle", source: "annotations",
    paint: { "circle-radius": 6, "circle-color": ["get", "color"], "circle-stroke-color": "#ffffff", "circle-stroke-width": 1.6 } });
  map.addLayer({ id: "annotations-label", type: "symbol", source: "annotations",
    layout: { "text-field": ["get", "label"], "text-size": 13, "text-offset": [0, 1.3], "text-anchor": "top", "text-allow-overlap": true },
    paint: { "text-color": "#ffffff", "text-halo-color": "#3a0f33", "text-halo-width": 1.8 } });
  const pins = new Map();
  let lastPin = 0;
  let clearedAt = 0;
  const firstLoad = { done: false };

  function drawPins() {
    map.getSource("annotations").setData({ type: "FeatureCollection", features: [...pins.values()].map((pin) => ({
      type: "Feature", geometry: { type: "Point", coordinates: [pin.lon, pin.lat] },
      properties: { label: pin.label, color: pin.color, id: pin.id } })) });
  }

  async function pollPins() {
    try {
      const result = await (await fetch(`${api}/annotations?since=${lastPin}`)).json();
      if (result.cleared > clearedAt) {
        clearedAt = result.cleared;
        pins.clear();
      }
      for (const pin of result.annotations) {
        pins.set(pin.id, pin);
        lastPin = Math.max(lastPin, pin.id);
        // Fly only for pins that arrive while the page is open, not for the backlog on load.
        // A hidden page remembers the newest one and flies when it is shown again.
        if (pin.fly && firstLoad.done) {
          if (document.hidden) pendingFly = pin;
          else flyToPin(pin);
        }
      }
      firstLoad.done = true;
      if (result.annotations.length || !pins.size) drawPins();
      if (active === "annotations") renderPins?.();
    } catch {
      // The board is optional; try again on the next tick.
    }
  }
  let pendingFly = null;
  function flyToPin(pin) {
    map.flyTo({ center: [pin.lon, pin.lat], zoom: pin.zoom, duration: reduceMotion.matches ? 0 : 2500 });
    say(`${pin.author === "mcp" ? "Agent" : "New"} pin: ${pin.label}${pin.note ? ` · ${pin.note}` : ""}`, 6);
  }
  pollPins();
  setInterval(pollPins, 4000);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || !pendingFly) return;
    flyToPin(pendingFly);
    pendingFly = null;
  });

  map.on("click", "annotations", (event) => {
    const pin = pins.get(event.features[0]?.properties.id);
    if (pin) say(`${pin.label}${pin.note ? ` · ${pin.note}` : ""} · by ${pin.author}`, 6);
  });

  let renderPins = null;
  function openAnnotations() {
    open("annotations", "Agent pins", () => {
      const list = el("ol");
      renderPins = () => {
        list.replaceChildren();
        for (const pin of [...pins.values()].reverse()) {
          const item = el("li");
          const label = button(`${pin.label}${pin.note ? ` · ${pin.note}` : ""}`, () => map.flyTo({ center: [pin.lon, pin.lat], zoom: pin.zoom, duration: 1400 }));
          label.className = "linkish";
          label.style.color = pin.color;
          item.append(label, document.createTextNode(` · ${pin.author}`));
          list.append(item);
        }
        if (!pins.size) list.append(el("li", "No pins yet."));
      };
      body.append(el("p", "Pins posted by an agent through the MCP server (uv run python -m app.mcp_server) or by POST /api/v1/annotations. Every open globe shows them.", "hint"),
        row(button("Clear board", async () => {
          const response = await fetch(`${api}/annotations`, { method: "DELETE" });
          if (!response.ok) say("Clearing needs the annotations token.");
          pollPins();
        })), list);
      renderPins();
      return () => { renderPins = null; };
    });
  }

  // --- Wire buttons ---------------------------------------------------------------------------
  const openers = { draw: openDraw, measure: openMeasure, import: openImport, scenes: openScenes, imagery: openImagery,
    walk: openWalk, radio: openRadio, traffic: openTraffic, viewsheds: openViewsheds, status: openStatus, annotations: openAnnotations };
  for (const item of toolButtons) {
    item.disabled = false;
    item.setAttribute("aria-pressed", "false");
    item.addEventListener("click", () => (active === item.dataset.tool ? close() : openers[item.dataset.tool]()));
  }

  document.addEventListener("globe:command", (event) => {
    const { command, say: reply } = event.detail;
    const match = command.match(/^(?:open |start )?(draw|measure|import|scenes?|scene director|imagery|recent imagery|walk|bike|cycle|traffic sim|simulated traffic|viewsheds?)$/);
    if (!match) return;
    const word = match[1];
    const name = word.startsWith("scene") ? "scenes" : word.includes("imagery") ? "imagery" : ["walk", "bike", "cycle"].includes(word) ? "walk"
      : word.includes("traffic") ? "traffic" : word.startsWith("viewshed") ? "viewsheds" : word;
    openers[name]();
    reply(`${title.textContent} open.`);
  });

  return { open: (name) => openers[name]?.(), close, playScenes };
}
