// Boot the 3D Earth: scene, data layers, aircraft, satellites, buildings, time machine, director, UI,
// and clicking on things.

import { Cesium, createScene } from "./scene.js";
import { createLayers } from "./layers.js";
import { createAir } from "./air.js";
import { createSpace } from "./space.js";
import { createInfo } from "./info.js";
import { createBuildings } from "./buildings.js";
import { createOptics } from "./optics.js";
import { createTimeMachine } from "./timemachine.js";
import { createDirector } from "./director.js";
import { createUI, say } from "./ui.js";
import { createAssistant } from "./assistant.js";
import { createResults } from "./results.js";
import { createViewshed } from "./viewshed.js";
import { createNavigation } from "./nav.js";
import { createWeather } from "./weather.js";
import { createTraffic } from "./traffic.js";
import { createSky, SKY_LAYER } from "./planets.js";
import { airlinerUrlOnce } from "./models.js";
import * as icons from "./icons.js";

const api = document.body.dataset.api || "/api/v1";

// A link can open on a place: `?c=lat,lon,zoom,bearing,pitch` (web-map zoom, degrees; pitch 0 looks
// straight down) or `?city=new-york` (the cities in /api/v1/globe).
function linkedView(config) {
  const params = new URLSearchParams(location.search);
  const city = params.get("city") && config.cities?.find((item) => item.id === params.get("city"));
  let lat, lon, zoom, bearing = 0, pitch = 0;
  if (city) [lat, lon, zoom, bearing, pitch] = [city.latitude, city.longitude, 14, city.bearing ?? 0, 55];
  else if (params.get("c")) [lat, lon, zoom = 10, bearing = 0, pitch = 0] = params.get("c").split(",").map(Number);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90) return null;
  // Camera height that shows about as much ground as that web-map zoom does on a typical screen.
  const range = Math.min(2.5e7, Math.max(150, (3.2e7 * Math.cos((lat * Math.PI) / 180)) / 2 ** (Number.isFinite(zoom) ? zoom : 10)));
  const tilt = Math.min(80, Math.max(0, Number.isFinite(pitch) ? pitch : 0)) * (Math.PI / 180);
  const heading = (Number.isFinite(bearing) ? bearing : 0) * (Math.PI / 180);
  // Look at the point from `range` away, tilted back from straight down.
  return { target: Cesium.Cartesian3.fromDegrees(lon, lat, 0), offset: new Cesium.HeadingPitchRange(heading, -(Math.PI / 2 - tilt), range) };
}
const splash = document.querySelector("#splash");
const step = (text) => { const node = splash?.querySelector(".splash-step"); if (node) node.textContent = text; };

// Everything the first view needs starts loading at once, in parallel, while the splash shows: the
// settings, the layer catalog, the video player, and the 3D airliner (built off the main thread's
// critical path). The splash stays up until the first tiles and data have been drawn.
function warm() {
  const catalog = fetch(`${api}/layers`).then((response) => response.json());
  const idle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 200));
  idle(() => { try { airlinerUrlOnce(); } catch { /* built again on first use */ } });
  const hls = document.createElement("link");
  Object.assign(hls, { rel: "preload", as: "script", href: "/static/vendor/hls-1.7.4.light.min.js" });
  document.head.append(hls);
  return { catalog };
}

async function boot() {
  step("Reading the globe settings…");
  const warming = warm();
  const config = await (await fetch(`${api}/globe`)).json();
  step("Starting the 3D engine…");
  const earth = await createScene(document.querySelector("#viewer"), config);
  const { viewer, scene } = earth;
  // Anything the user does on the page may change what is drawn: draw at full pace for a moment.
  for (const type of ["pointerdown", "pointerup", "click", "input", "change", "keyup"]) {
    document.addEventListener(type, () => earth.governor.burst(type === "input" ? 600 : 1400), { capture: true, passive: true });
  }
  scene.canvas.addEventListener("pointermove", (event) => { if (event.buttons) earth.governor.burst(400); }, { passive: true });
  // Cesium's own double-click tracks entities; this app has its own follow modes.
  viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);

  const home = config.home ?? { longitude: 7, latitude: 24 };
  const linked = linkedView(config);
  if (linked) {
    viewer.camera.lookAt(linked.target, linked.offset);
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY); // free the camera again
  } else viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(home.longitude, home.latitude, 2.2e7) });

  step("Loading the data layers…");
  const layers = createLayers(earth, { api, say });
  const air = createAir(earth, layers, { api, say });
  const space = createSpace(earth, layers, { api });
  const info = createInfo({ api });
  const viewshed = createViewshed(earth, { api });
  const buildings = createBuildings(earth, { tilesUrl: config.street_tiles_url });
  const nav = createNavigation(earth, { api, say });
  const optics = createOptics(earth);
  const timemachine = createTimeMachine(earth, { api, say });
  const weather = createWeather(earth, { api, layers, say });
  const sky = createSky(earth, { api, say });
  const traffic = createTraffic(earth, { config, say });
  let ui;
  const director = createDirector(earth, {
    say,
    getScene: () => ({ layers: layers.active().map((st) => st.layer.id), timemachine: timemachine.snapshot(), ...ui.snapshot() }),
    setScene: async (data) => {
      if (Array.isArray(data.layers)) {
        const wanted = new Set(data.layers);
        for (const st of layers.states) if (st.selected !== wanted.has(st.layer.id)) layers.setLayer(st.layer.id, wanted.has(st.layer.id));
      }
      await ui.restore(data);
      await timemachine.restore(data.timemachine);
    },
  });
  ui = createUI({ earth, layers, air, space, buildings, optics, timemachine, director, nav, api, weather, traffic, sky });
  const results = createResults(earth, { layers, air, select: (target) => select(target) });
  const assistant = createAssistant({ earth, layers, air, space, optics, timemachine, director, buildings, ui, nav, info, viewshed, weather, traffic, sky, results, select: (target) => select(target) }, { api, say });
  await layers.load(warming.catalog);

  // --- Selection ----------------------------------------------------------------------------------
  let ring = null;
  let ringIn = null; // a ring drawn in a layer's icon collection: { collection, billboard, target }
  function clearRing() {
    if (ring) viewer.entities.remove(ring);
    ring = null;
    if (ringIn && !ringIn.collection.isDestroyed()) ringIn.collection.remove(ringIn.billboard);
    ringIn = null;
  }

  // The selection ring. For an icon on a layer it is drawn in the icon's own collection, at the icon's
  // position with the same ground clamping, so the two move together while terrain refines (two
  // separately clamped markers settle at different moments and drift apart while zooming).
  function ringAt(target) {
    clearRing();
    if (target.kind !== "aircraft" && target.kind !== "satellite" && target.layer?.id) {
      const icon = layers.iconOf(target.layer.id, target.feature);
      if (icon) {
        const billboard = icon.collection.add({
          position: icon.billboard.position, image: icons.ring("#ffffff"), width: 44, height: 44,
          heightReference: icon.billboard.heightReference, disableDepthTestDistance: Number.POSITIVE_INFINITY,
          id: { layerId: target.layer.id, feature: icon.billboard.id.feature, marker: true },
        });
        billboard.liftedTo = icon.billboard.liftedTo;
        ringIn = { collection: icon.collection, billboard, target };
        return;
      }
    }
    let position;
    if (target.kind === "aircraft") position = new Cesium.CallbackPositionProperty(() => air.positionOf(target.key), false);
    else if (target.kind === "satellite") position = new Cesium.CallbackPositionProperty(() => space.positionOf(target.feature), false);
    else if (target.kind === "sky") position = new Cesium.CallbackPositionProperty(() => sky.positionOf(target.feature.sky), false);
    else if (target.feature.geometry?.type === "Point") {
      const [lon, lat] = target.feature.geometry.coordinates;
      position = Cesium.Cartesian3.fromDegrees(lon, lat);
    }
    if (!position) return;
    ring = viewer.entities.add({
      position,
      billboard: {
        image: icons.ring("#ffffff"), width: 44, height: 44, scale: 1, disableDepthTestDistance: Number.POSITIVE_INFINITY,
        heightReference: ["aircraft", "satellite", "sky"].includes(target.kind) ? Cesium.HeightReference.NONE : Cesium.HeightReference.CLAMP_TO_GROUND,
      },
    });
  }
  // A layer redrawn from new data rebuilds its icons: put the ring back on the selected one.
  for (const type of ["earth:layerdata", "earth:layerfilter"]) {
    document.addEventListener(type, (event) => {
      if (ringIn && ringIn.target.layer.id === event.detail.id && ringIn.collection.isDestroyed()) { const { target } = ringIn; ringIn = null; ringAt(target); }
    });
  }

  function flyToFeature(feature, layer) {
    const g = feature.geometry;
    if (!g) return;
    if (g.type === "Point") {
      const [lon, lat] = g.coordinates;
      const camera = layer.category === "Cameras";
      earth.flyTo({ lon, lat, range: camera ? 450 : 2500, pitch: camera ? -22 : -40, heading: earth.viewer.camera.heading * 180 / Math.PI });
      return;
    }
    const flat = JSON.stringify(g.coordinates).match(/-?\d+(\.\d+)?(e-?\d+)?/g).map(Number);
    const lons = flat.filter((_, i) => i % 2 === 0); const lats = flat.filter((_, i) => i % 2 === 1);
    viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)), duration: 2 });
  }

  function actionsFor(target) {
    const { kind, layer, feature } = target;
    if (kind === "aircraft") {
      return [
        { label: "✈ Flight view", primary: true, run: () => air.follow(layer.id, feature, "chase") },
        { label: "Cockpit", run: () => air.follow(layer.id, feature, "cockpit") },
      ];
    }
    if (kind === "sky") return [{ label: "Look at it", primary: true, run: () => sky.lookAt(feature.sky) }];
    if (kind === "satellite") {
      return [
        { label: "Orbit", primary: true, run: () => space.showOrbit(feature) },
        { label: "Ride along", run: () => space.ride(feature) },
      ];
    }
    if (kind === "building") return [];
    return [{ label: layer.category === "Cameras" ? "Fly to the camera" : "Fly here", primary: true, run: () => flyToFeature(feature, layer) }];
  }

  function resolve(picked) {
    if (!Cesium.defined(picked)) return null;
    let id = picked.id;
    if (id instanceof Cesium.Entity) id = id.pick;
    if (!id || id.kind === "drawing") return null;
    if (id.kind === "building") {
      return { kind: "building", feature: { properties: id.properties, geometry: null },
        layer: { id: "buildings", name: "OpenStreetMap building", color: "#d9d4c7", sources: [{ name: "OpenStreetMap", url: "https://www.openstreetmap.org/copyright" }] } };
    }
    if (id.kind === "sky") return id.feature ? { kind: "sky", layer: SKY_LAYER, feature: id.feature, key: id.key } : null;
    const st = id.layerId && layers.state(id.layerId);
    if (!st || !id.feature) return null;
    return { kind: id.kind ?? "feature", layer: st.layer, feature: id.feature, key: id.key };
  }

  function select(target) {
    space.clearOrbit();
    viewshed.clear();
    const isCamera = target.layer.category === "Cameras" && target.feature.geometry?.type === "Point";
    const extra = isCamera ? viewshed.show(target.feature, target.layer) : null;
    // The 2D/3D button pivots about a selected camera, so tilting shows the ground it covers.
    nav.focus = isCamera ? () => {
      const [lon, lat] = target.feature.geometry.coordinates;
      const height = scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat)) ?? 0;
      return Cesium.Cartesian3.fromDegrees(lon, lat, height);
    } : null;
    info.show({ layer: target.layer, feature: target.feature, actions: actionsFor(target), extra });
    ringAt(target);
    if (target.kind === "satellite") space.showOrbit(target.feature);
  }

  const handler = new Cesium.ScreenSpaceEventHandler(scene.canvas);
  handler.setInputAction((click) => {
    if (document.body.classList.contains("is-drawing")) return;
    // A forgiving 15-pixel pick box: aircraft and satellites are small and moving.
    const target = resolve(scene.pick(click.position, 15, 15));
    if (!target) return;
    // In flight view, clicking another aircraft hops straight into its flight view.
    const following = air.following;
    if (following && target.kind === "aircraft") {
      if (target.key !== following.key) air.follow(target.layer.id, target.feature, following.mode === "free" ? "chase" : following.mode);
      return;
    }
    select(target);
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  // Pointer cursor over anything clickable. Picking draws an extra frame, so it waits until the pointer
  // rests for a moment and never runs while dragging the globe.
  let hoverTimer = 0, hoverAt = null, dragging = false;
  scene.canvas.addEventListener("pointerdown", () => { dragging = true; clearTimeout(hoverTimer); });
  window.addEventListener("pointerup", () => { dragging = false; });
  handler.setInputAction((move) => {
    if (dragging) return;
    hoverAt = move.endPosition;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      const target = document.body.classList.contains("is-drawing") ? null : resolve(scene.pick(hoverAt, 11, 11));
      scene.canvas.style.cursor = target ? "pointer" : "";
    }, 90);
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

  document.addEventListener("earth:deselect", () => { clearRing(); space.clearOrbit(); viewshed.clear(); nav.focus = null; });
  document.addEventListener("earth:layeroff", (event) => {
    if (info.current?.layerId === event.detail.id) info.close();
  });

  // --- Opening view -------------------------------------------------------------------------------
  // The splash lifts once the first view's tiles are in (8 s at most) and the first layers have drawn or
  // 1.5 s has passed, whichever is first: a slow feed should not hold the whole globe back.
  const finish = () => { splash?.classList.add("is-done"); setTimeout(() => splash?.remove(), 700); earth.governor.burst(1500); };
  let settled = false;
  earth.governor.hold("boot", 30);
  step("Drawing the first view…");
  const dataReady = Promise.race([
    Promise.all(layers.active().filter((st) => st.layer.mode === "data").map((st) => new Promise((resolve) => {
      const check = () => (st.status !== "loading" ? resolve() : setTimeout(check, 120));
      check();
    }))),
    new Promise((resolve) => setTimeout(resolve, 1500)), // data that is slower fills in on the live globe
  ]);
  const tilesReady = new Promise((resolve) => {
    const remove = scene.globe.tileLoadProgressEvent.addEventListener((queued) => { if (queued === 0) { remove(); resolve(); } });
  });
  Promise.race([Promise.all([dataReady, tilesReady]), new Promise((resolve) => setTimeout(resolve, 8000))]).then(() => {
    if (settled) return;
    settled = true;
    earth.governor.release("boot");
    finish();
  });

  const untouched = earth.cameraHeight() > 2e7;
  if (!(await director.fromHash()) && untouched) {
    viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(home.longitude, home.latitude, 1.6e7), duration: 2.4 });
  }

  // Handy from the browser console while developing.
  window.earth = { earth, layers, air, space, info, viewshed, select, buildings, optics, timemachine, director, ui, assistant, nav, weather, traffic, sky, results, Cesium };
}

boot().catch((error) => {
  console.error(error);
  step(`The globe could not start: ${error.message}`);
  splash?.classList.add("is-error");
});
