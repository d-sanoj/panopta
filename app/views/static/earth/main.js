// Boot the 3D Earth: scene, data layers, aircraft, satellites, buildings, time machine, scenes, UI,
// and clicking on things.

import { ACCENT } from "./palette.js";
import { TO_HORIZON } from "./farside.js";
import { Cesium, createScene, sampleGround } from "./scene.js";
import { createLayers } from "./layers.js";
import { setBusy, showBusyOn } from "./busy.js";
import { AIR_LAYERS, createAir } from "./air.js";
import { createBridge, VESSEL_LAYERS } from "./bridge.js";
import { createShipFleet, createTransitFleet } from "./fleet.js";
import { createSiteModels } from "./sitemodels.js";
import { createSmartLayers } from "./smart.js";
import { createGeoImport } from "./geoimport.js";
import { createAisReplay } from "./aisreplay.js";
import { createShortcuts } from "./shortcuts.js";
import { createClear } from "./clear.js";
import { createCredits } from "./credits.js";
import { createRefresh } from "./refresh.js";
import { createMapClock, createClockUI } from "./clock.js";
import { createHistory } from "./history.js";
import { dockedShips } from "./docked.js";
import { createIssTelemetry, ISS_NORAD } from "./isstelemetry.js";
import { createAwareness } from "./awareness.js";
import { createDroneCheck } from "./dronecheck.js";
import { createRadioTuner } from "./radiotuner.js";
import { createSonar } from "./sonar.js";
import { createSdr } from "./sdr.js";
import { createFeatureLabels } from "./feature-labels.js";
import { createLabels } from "./labels.js";
import { createBootSequence } from "./boot.js";
import { createCctvGizmo } from "./cctvgizmo.js";
import { createSpace } from "./space.js";
import { createHeights } from "./heights.js";
import { createWays } from "./ways.js";
import { createInfo } from "./info.js";
import { createBuildings, insideFootprint } from "./buildings.js";
import { createOptics } from "./optics.js";
import { openFacingVisitor } from "./startview.js";
import { createTimeMachine } from "./timemachine.js";
import { createScenes } from "./scenes.js";
import { createUI, say } from "./ui.js";
import { createConnect } from "./connect.js";
import { createMapControl } from "./map-control.js";
import { createResults } from "./results.js";
import { createViewshed } from "./viewshed.js";
import { createAnnotations } from "./annotations.js";
import { createTacticalDisplay } from "./tactical.js";
import { findAgain } from "./same-thing.js";
import { createHighlights, flyWithOutline } from "./highlight.js";
import { boxOf, bringsNearer, DENSITY_LAYERS, framing, heatUnder, siteName, siteOf } from "./sites.js";
import { createTransitTrail } from "./transit-trail.js";
import { createNavigation } from "./nav.js";
import { createWeather } from "./weather.js";
import { createClouds } from "./clouds.js";
import { createTraffic } from "./traffic.js";
import { createWhereabouts } from "./whereabouts.js";
import * as icons from "./icons.js";
import { distanceKm, getJSON } from "./net.js";
import { localePicker, startI18n, t, tf } from "./i18n.js";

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
  return { lon, lat, offset: new Cesium.HeadingPitchRange(heading, -(Math.PI / 2 - tilt), range) };
}
// The right-hand column's extra panels (panels.css); a sheet of its own beside the page's earth.css.
document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: new URL("./panels.css", import.meta.url).href }));
// An extra panel that opens below the details is scrolled into view, so it never opens unseen.
new MutationObserver((changes) => {
  for (const change of changes) {
    const panel = change.target;
    if (panel.parentElement?.id === "panels" && !panel.hidden && /awareness-panel|iss-telemetry|drone-check/.test(panel.className)) {
      requestAnimationFrame(() => panel.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    }
  }
}).observe(document.querySelector("#panels") ?? document.body, { subtree: true, attributes: true, attributeFilter: ["hidden"] });

// Interface language first, so the splash and panels appear in it; the picker sits in the top bar.
startI18n();
document.querySelector(".top-link")?.before(localePicker());
const splash = document.querySelector("#splash");
const bootSequence = createBootSequence(splash);

async function boot() {
  bootSequence.stage("settings");
  const catalog = getJSON(`${api}/layers`).catch((error) => {
    say(`The live layer catalog could not load. ${error.message}`);
    return [];
  });
  const config = await getJSON(`${api}/globe`);
  bootSequence.stage("engine");
  const earth = await createScene(document.querySelector("#viewer"), config);
  earth.labels = createLabels(earth);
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
  let openingTerrain = earth.terrainReady;
  if (linked) {
    const aim = (ground) => {
      viewer.camera.lookAt(Cesium.Cartesian3.fromDegrees(linked.lon, linked.lat, ground), linked.offset);
      viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      scene.requestRender();
    };
    aim(0);
    if (linked.offset.range < 2e5) {
      const openingInput = new AbortController();
      const interrupt = () => openingInput.abort();
      for (const event of ["pointerdown", "wheel", "keydown"]) {
        document.addEventListener(event, interrupt, { capture: true, passive: true, signal: openingInput.signal });
      }
      openingTerrain = earth.terrainReady.then(async () => {
        // The globe can still report the initial flat ellipsoid here. Sample
        // the configured provider to keep the opening camera above ground.
        const target = Cesium.Cartographic.fromDegrees(linked.lon, linked.lat);
        const sampled = await Promise.race([
          sampleGround(viewer, [target]),
          new Promise(resolve => setTimeout(() => resolve(null), 4000)),
        ]);
        const ground = sampled?.[0].height ?? scene.globe.getHeight(target) ?? 0;
        if (!Number.isFinite(ground) || ground < -500 || ground > 9000) return;
        // Terrain collision can move the opening camera on its own. Only user input takes over the view.
        if (Math.abs(ground) > 3 && !openingInput.signal.aborted) aim(ground);
      }).catch(() => {}).finally(interrupt);
    }
  } else openFacingVisitor({ Cesium, viewer, home });

  bootSequence.stage("layers");
  const layers = createLayers(earth, { api, say });
  // Load the shared marker shapes during the splash to avoid redrawing dots as icons.
  void layers.glyphs();
  const air = createAir(earth, layers, { api, say });
  earth.air = air; // the buildings plan differently while the camera rides with an aircraft
  const bridge = createBridge(earth, { layers, air });
  const space = createSpace(earth, layers, { api, say });
  // Meteor streaks and wind turbines are drawn at their real height, not flattened onto the ground.
  createHeights(earth, layers);
  // Rail, runways, bus routes, pipelines, cables and airspace drawn like the real thing (see ways.js).
  createWays(earth, layers);
  const clock = createMapClock();
  const tactical = createTacticalDisplay({ earth, layers, air, space });
  const transitTrail = createTransitTrail(earth, layers);
  const fleet = createShipFleet(earth, layers);
  const transitFleet = createTransitFleet(earth, layers);
  // The card's cockpit view asks the aircraft layer where an aircraft is now (air is created further down).
  const info = createInfo({ api, flightOf: (key) => air.flightOf(key),
    async showObservationMap(geometry) {
      const data = geometry.type === "FeatureCollection" ? geometry : { type: "Feature", geometry, properties: {} };
      const source = await Cesium.GeoJsonDataSource.load(data, {
        clampToGround: true, stroke: Cesium.Color.fromCssColorString(ACCENT), strokeWidth: 3,
      });
      await viewer.dataSources.add(source);
      scene.requestRender();
      return () => { viewer.dataSources.remove(source, true); scene.requestRender(); };
    },
  });
  const viewshed = createViewshed(earth);
  viewshed.gizmo = createCctvGizmo(earth, viewshed);
  const buildings = createBuildings(earth, { tilesUrl: config.street_tiles_url, api });
  const sites = createSiteModels(earth, layers, { realBuildings: () => buildings.active || Boolean(earth.photoreal?.show) || earth.cityMeshInView() });
  // A national building model loading or leaving by itself swaps the generated buildings out or back in.
  const swapBuildings = () => { buildings.sync(); buildings.plan(); };
  earth.onCityMeshChange = swapBuildings;
  earth.onModelFallback = (id, entry, first) => {
    swapBuildings();
    ui?.paint();
    if (!first) return;
    const name = entry?.name ?? (id === "photoreal" ? "Google Photorealistic 3D" : "Cesium OSM Buildings");
    say(tf("3D model not available right now: {name}. Showing OpenStreetMap 3D buildings instead.", { name }));
  };
  let ui;
  const nav = createNavigation(earth, { api, say, space, onTilt: () => ui?.enableDefaultBuildings(),
    onBasemap: (id) => ui?.setBasemap(id, false),
    onLabels: (on) => ui?.setMapLabels(on),
    streetBlocked: (point) => buildings.onGround([Cesium.Math.toDegrees(point.longitude), Cesium.Math.toDegrees(point.latitude)]),
  });
  const optics = createOptics(earth);
  const timemachine = createTimeMachine(earth, { api, say });
  const weather = createWeather(earth, { api, layers, say });
  const clouds = createClouds(earth, { api, layers, weather, say });
  const sdr = createSdr(earth, { say });
  const traffic = createTraffic(earth, { config, say });
  // Simulated traffic needs streets in view as well, so it is offered the same cities as the street layers.
  const trafficPlaces = { layer: { id: "traffic", name: "Traffic simulation", mode: "data", min_zoom: 11, glyph: "car", far_empty: true }, overviewOf: "osm-bus-routes" };
  const whereabouts = createWhereabouts(earth, { api, layers, say, extras: () => (traffic.on ? [trafficPlaces] : []) });
  traffic.onChange(() => whereabouts.update());
  const scenes = createScenes(earth, {
    say,
    getScene: () => ({
      layers: layers.active().map((st) => st.layer.id), timemachine: timemachine.snapshot(), ...ui.snapshot(),
      filters: layers.filtered().filter((st) => st.filterSpec).map((st) => ({ id: st.layer.id, ...st.filterSpec })),
      selection: selectionSpec(),
    }),
    setScene: async (data) => {
      if (Array.isArray(data.layers)) {
        const wanted = new Set(data.layers);
        for (const st of layers.states) if (st.selected !== wanted.has(st.layer.id)) layers.setLayer(st.layer.id, wanted.has(st.layer.id));
      }
      await ui.restore(data);
      await timemachine.restore(data.timemachine);
      // Searches and the selection need their layers' data, so they come back once it has loaded.
      for (const spec of Array.isArray(data.filters) ? data.filters.slice(0, 12) : []) {
        if (typeof spec?.id !== "string") continue;
        try { await control.restoreFilter(spec); } catch (error) { say(`A saved search could not be restored: ${error.message}`); }
      }
      if (data.selection) restoreSelection(data.selection).catch(() => say("The selected item in this link is no longer in the data."));
    },
  });
  const issTelemetry = createIssTelemetry({}, { say });
  // Smart layers never retire the layer you are following or have open in the info panel.
  const ships = createAisReplay(earth, { api, say });
  const imports = createGeoImport(earth, { say, ships });
  const smart = createSmartLayers(earth, layers, { api, protectedIds: () => new Set([air.following?.layerId, info.current?.layerId].filter(Boolean)) });
  ui = createUI({ earth, layers, air, space, buildings, optics, timemachine, scenes, nav, api, weather, traffic, sdr,
    tactical, smart, imports, clock,
    inspect: (layer, feature, { fly = false } = {}) => {
      const kind = AIR_LAYERS.has(layer.id) ? "aircraft"
        : layer.id.startsWith("sat-") || layer.id === "satellites" ? "satellite" : "feature";
      const key = String(feature.properties["ICAO address"] ?? feature.properties.title ?? "");
      const target = { layer, feature, kind, key };
      select(target);
      if (fly) goTo(target);
    } });
  const results = createResults(earth, { layers, air, select: (target) => select(target) });
  const highlights = createHighlights(earth);
  // What a connected MCP client can do here, and the MCP pill that lets one in.
  let connect = null;
  const control = createMapControl({ earth, highlights, layers, air, space, optics, timemachine, scenes, buildings, ui, nav, info, viewshed, weather, traffic, results, select: (target) => select(target) }, { api, say, onDrawing: (change) => connect.listDrawing(change) });
  connect = createConnect(control, { api, earth });
  ui.search.onPlace(control.visitPlace);
  await Promise.resolve(); // Let the splash expose the layer setup stage before switching to the map.
  bootSequence.stage("view");
  // The opening camera owns the visible-tile budget. Optional data and fleet models load when used.
  const layersLoaded = layers.load(catalog);
  const openingView = earth.firstMap.then(async () => {
    bootSequence.stage("ready");
    const deadline = performance.now() + 12000;
    const briefly = async (work, ms) => {
      let timer;
      try {
        return await Promise.race([work, new Promise((resolve) => { timer = setTimeout(() => resolve(false), ms); })]);
      } finally { clearTimeout(timer); }
    };
    const terrainReady = await briefly(openingTerrain.then(() => true), Math.max(0, deadline - performance.now()));
    if (terrainReady) {
      const loaded = await earth.waitForMap(Math.max(0, deadline - performance.now()));
      if (loaded && !document.hidden && earth.budget.tier !== "low" && !navigator.connection?.saveData
          && performance.now() < deadline - 100) {
        await briefly(Promise.resolve(nav.warmFirstZoom()), Math.min(800, Math.max(0, deadline - performance.now())));
      }
    }
    bootSequence.done();
    splash?.classList.add("is-done");
    setTimeout(() => splash?.remove(), 180);
  });
  await layersLoaded;
  ui.mountSidebar();
  void connect.resume();

  // --- Selection ----------------------------------------------------------------------------------
  // The selection ring copies the place of whatever it marks just before each frame, so it never settles
  // at another height than the icon inside it, however the terrain under them sharpens.
  let ring = null; // { collection, billboard, target, feature (the target as last reported), icon, from }
  // Zooming through an airborne symbol must use its altitude, not the
  // ground hundreds of kilometres behind it.
  nav.selected = () => ring?.placed && ["satellite", "aircraft"].includes(ring.target.kind)
    ? { kind: ring.target.kind, position: ring.billboard.position,
      hold: ring.target.kind === "satellite" ? () => space.hold(ring.target.feature) : null } : null;
  function clearRing() {
    if (ring?.target.kind === "satellite") space.markAltitude(null);
    if (ring) scene.primitives.remove(ring.collection);
    ring = null;
    paceRing();
  }
  // A layer keeps the map drawing while its aircraft or satellites move. One that only a connected app drew has no such
  // layer, and its ring would stand still until the map is drawn again for some other reason.
  function paceRing() {
    const moves = ring?.target.spot && ["aircraft", "satellite"].includes(ring.target.kind), height = moves ? earth.cameraHeight() : 0;
    if (moves) earth.governor.hold("selection", height > 5e6 ? 5 : height > 1e6 ? 10 : height > 1.5e5 ? 20 : 30);
    else earth.governor.release("selection");
  }
  viewer.camera.changed.addEventListener(() => { if (ring?.target.spot) paceRing(); });

  const ringGround = new Cesium.Cartographic(), ringSpot = new Cesium.Cartesian3();
  function ringPosition() {
    const { kind, key, layer } = ring.target;
    // Something a connected app drew may be in no layer that is on: the drawing knows where it is.
    const drawnAt = ring.target.spot && (kind === "aircraft" || kind === "satellite") ? ring.target.spot() : null;
    if (drawnAt) return Number.isFinite(drawnAt.lon) ? Cesium.Cartesian3.fromDegrees(drawnAt.lon, drawnAt.lat, drawnAt.height || 0, undefined, ringSpot) : null;
    if (kind === "aircraft") return air.positionOf(key, true, layer.id);
    if (kind === "satellite") return space.positionOf(ring.target.feature, true);
    // New data can bring the thing at another place, and any redraw (another zoom, too) replaces the layer's icons:
    // find both again, once per change.
    const from = layer?.id ? [layers.state(layer.id)?.features ?? null, ...layers.drawnAs(layer.id)] : [];
    if (from.length !== ring.from?.length || from.some((part, i) => part !== ring.from[i])
        || (ring.icon && !from.slice(1).some((icons) => icons.contains(ring.icon)))) {
      ring.from = from;
      const now = from.length ? findAgain(ring.feature, from[0]) : null;
      if (now) { ring.feature = now; if (ring.billboard.id) ring.billboard.id = { ...ring.billboard.id, feature: now }; }
      ring.icon = from.length ? layers.iconOf(layer.id, ring.feature) : null;
    }
    const { feature } = ring;
    if (ring.icon) return ring.icon._clampedPosition ?? ring.icon.position;
    if (ring.target.spot) { const now = ring.target.spot(); return now && Number.isFinite(now.lon) ? Cesium.Cartesian3.fromDegrees(now.lon, now.lat, now.height || 0, undefined, ringSpot) : null; }
    // No icon of its own (inside a cluster, or a heat map): the ground at its coordinates.
    if (feature.geometry?.type !== "Point") return null;
    Cesium.Cartographic.fromDegrees(...feature.geometry.coordinates.slice(0, 2), 0, ringGround);
    ringGround.height = scene.globe.getHeight(ringGround) ?? 0;
    return Cesium.Ellipsoid.WGS84.cartographicToCartesian(ringGround, ringSpot);
  }

  function placeRing() {
    if (!ring) return;
    const position = ringPosition();
    if (ring.target.kind === "satellite") space.markAltitude(position);
    ring.placed = Boolean(position);
    // Flying along with it, the person is at it: a mark around the model would only be in the way.
    ring.billboard.show = ring.placed && !(ring.target.kind === "aircraft" && air.following?.key === ring.target.key)
      && !(ring.target.kind === "satellite" && space.selectedModel?.shown && space.riding?.norad != null
        && space.riding.norad === ring.target.feature.properties["NORAD ID"]);
    if (position) ring.billboard.position = position;
    // Something inside a cluster or a heat map has no symbol to stand around: the mark brings a point of its own.
    const alone = ring.target.kind === "feature" && !ring.icon && !ring.target.spot;
    if (alone !== ring.alone) { ring.alone = alone; ring.billboard.image = icons.selection(alone); }
  }
  scene.preRender.addEventListener(placeRing);
  createFeatureLabels(earth, layers, () => ring, earth.labels);

  function ringAt(target) {
    clearRing();
    const collection = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
    const id = target.layer?.id && target.feature ? { layerId: target.layer.id, feature: target.feature, kind: target.kind, key: target.key } : undefined;
    ring = { collection, target, feature: target.feature, icon: null, from: undefined,
      billboard: collection.add({ image: icons.selection(), width: icons.SELECTION, height: icons.SELECTION, disableDepthTestDistance: TO_HORIZON, id }) };
    placeRing();
    paceRing();
    scene.requestRender();
  }

  /** A thing on a card as its layer last reported it: a bus has moved on since it was selected. */
  const latest = (feature) => (ring?.target.feature === feature && ring.feature) || feature;

  // --- The ground a selected thing stands on ------------------------------------------------------
  let lit = null; // { target, mark, asked: a promise of its outline, or null }
  function putOut() { lit?.controller.abort(); lit?.mark?.remove(); lit = null; }

  /** Marks the ground of a selected thing: its area or line, else a ring around the spot, and in place of that ring its
   * true outline once that is known. Things in the air and buildings have marks of their own. */
  function lightUp(target) {
    putOut();
    const { feature, layer, kind } = target, geometry = feature?.geometry;
    if (kind === "building" && target.footprint?.ring?.length > 6) {
      const pairs = (flat) => Array.from({ length: flat.length / 2 }, (_, i) => [flat[i * 2], flat[i * 2 + 1]]);
      const rings = [target.footprint.ring, ...(target.footprint.holes ?? [])].map(pairs).map((ring) => [...ring, ring[0]]);
      lit = { target, mark: highlights.area({ type: "Polygon", coordinates: rings }), asked: null, controller: new AbortController() };
      return;
    }
    if (kind !== "feature" || !geometry || layer.drawn) return;
    const now = lit = { target, mark: null, asked: null, controller: new AbortController() };
    if (geometry.type !== "Point") { now.mark = highlights.area(geometry); return; }
    const site = siteOf(layer, feature), [lon, lat] = geometry.coordinates;
    if (site.radius) now.mark = highlights.spot(lon, lat, site.radius, site.wide);
    if (!site.outline) return;
    const query = new URLSearchParams({ kind: site.outline, lat: lat.toFixed(5), lon: lon.toFixed(5), name: siteName(feature) });
    // The ring stays when there is no outline or its source does not answer: nothing to report.
    now.asked = getJSON(`${api}/outline?${query}`, { signal: now.controller.signal }).then((found) => {
      if (lit !== now || !found?.geometry) return null;
      now.mark?.remove();
      now.mark = highlights.area(found.geometry);
      return found;
    }).catch(() => null);
  }

  const lens = () => ({ fov: viewer.camera.frustum.fovy, aspect: scene.canvas.clientWidth / Math.max(1, scene.canvas.clientHeight) });
  /** The flight that shows a thing, with its outline when that is known. */
  function flightTo(feature, layer, outline = null) {
    const geometry = feature.geometry, heading = Cesium.Math.toDegrees(viewer.camera.heading), site = siteOf(layer, feature);
    if (outline) return { ...framing(outline.view, lens()), heading };
    if (geometry.type === "Point") {
      const [lon, lat] = geometry.coordinates;
      return { lon, lat, range: site.range, pitch: site.pitch ?? (site.range > 1e6 ? -89 : site.range > 40000 ? -60 : -40), heading };
    }
    const box = boxOf(geometry);
    return box && { ...framing(box, { ...lens(), least: DENSITY_LAYERS.has(layer.id) ? 9000 : 400 }), heading };
  }

  function flyToFeature(feature, layer) {
    if (!feature.geometry) return;
    const known = lit?.asked && lit.target.feature === feature ? lit.asked : Promise.resolve(null);
    const mine = lit;
    void flyWithOutline(earth, known, (outline) => flightTo(feature, layer, outline), { still: () => lit === mine });
  }

  /** Goes to what was clicked. Aircraft and satellites stay where they are seen, with their path and orbit around them. */
  function goTo(target) {
    const { kind, layer } = target, feature = latest(target.feature), { geometry } = feature ?? {};
    if (kind !== "feature" || !geometry || layer.drawn || air.following || ["iss", "nasa-isslive"].includes(layer.id)) return;
    // What is drawn in the air (a balloon, a thing on a mast) is looked at where it is and not on the ground below.
    const at = geometry.type === "Point" && ring?.placed ? ring.billboard.position : null;
    const place = at && Cesium.Cartographic.fromCartesian(at);
    const mine = lit, { camera } = viewer;
    const nearer = (flight) => {
      if (!flight) return null;
      const spot = at ?? Cesium.Cartesian3.fromDegrees(flight.lon, flight.lat);
      const shown = Cesium.SceneTransforms.worldToWindowCoordinates(scene, spot);
      const inSight = Boolean(shown) && shown.x > 0 && shown.y > 0 && shown.x < scene.canvas.clientWidth && shown.y < scene.canvas.clientHeight;
      return bringsNearer(Cesium.Cartesian3.distance(camera.positionWC, spot), flight.range, geometry.type !== "Point" || inSight) ? flight : null;
    };
    if (place && place.height - (scene.globe.getHeight(place) ?? 0) > 500) {
      const flight = nearer(flightTo(feature, layer));
      if (!flight || earth.staying) return;
      earth.letGo?.();
      camera.flyToBoundingSphere(new Cesium.BoundingSphere(at, 10), { duration: 1.35,
        offset: new Cesium.HeadingPitchRange(camera.heading, Cesium.Math.toRadians(-25), flight.range) });
      return;
    }
    void flyWithOutline(earth, mine?.asked ?? Promise.resolve(null), (outline, late) => (late ? (flight) => flight : nearer)(flightTo(feature, layer, outline)), { still: () => lit === mine });
  }

  // --- Clicks on a heat map -----------------------------------------------------------------------
  /** What a click means on a heat map drawn from things: the one thing under the pointer, or a spot to open up. */
  function heatAt(point) {
    const maps = layers.active().filter((st) => st.agg?.style === "heat" && st.agg.rows?.length && !st.agg.detail);
    if (!maps.length) return null;
    const ray = viewer.camera.getPickRay(point), spot = ray && mapCoordinates(scene.globe.pick(ray, scene));
    if (!spot) return null;
    const [lon, lat] = spot, distance = Cesium.Cartesian3.distance(viewer.camera.positionWC, Cesium.Cartesian3.fromDegrees(lon, lat));
    const reach = 18 * distance * 2 * Math.tan(lens().fov / 2) / scene.canvas.clientHeight / 111000; // 18 pixels, in degrees
    for (const st of maps.reverse()) {
      const hit = heatUnder(st.agg.rows, lon, lat, reach);
      if (!hit) continue;
      if (hit.count > 5) return { kind: "heat", hit, lon, lat, height: st.agg.detailHeight };
      return resolve({ id: { layerId: st.layer.id, feature: st.agg.points[hit.nearest] } });
    }
    return null;
  }

  /** Goes down into a crowded spot of a heat map, far enough for its things to show one by one. */
  function openHeat({ hit, lon, lat, height }) {
    const view = framing(hit.box, { ...lens(), least: 1500 });
    earth.flyTo({ lon, lat, range: Math.min(view.range, height * 0.8, earth.cameraHeight() * 0.5), pitch: -70, heading: Cesium.Math.toDegrees(viewer.camera.heading) });
  }

  /** A density map that comes as pictures: its source tells the number at the spot, shown on the cell it stands for. */
  async function densityAt(point, still) {
    const on = layers.active().filter((st) => DENSITY_LAYERS.has(st.layer.id) && (st.opacity ?? 1) > 0).at(-1);
    const spot = on && pickedCoordinates(point);
    if (!spot) return null;
    const [lon, lat] = spot;
    try {
      const { properties, cell } = await getJSON(`${api}/density/${on.layer.id}?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`);
      if (!properties || !cell || !still()) return null;
      const [west, south, east, north] = cell;
      return { kind: "feature", layer: on.layer, key: "", feature: { type: "Feature", properties,
        geometry: { type: "Polygon", coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] } } };
    } catch (error) {
      if (still()) say(error.message);
      return null;
    }
  }

  // Military context around the selected object, or around the view centre when nothing is selected.
  // The corner mark curls while a layer that was just switched on is still on its first load (refreshes of layers
  // already on the map do not count).
  showBusyOn(document.querySelector(".brand-mark"));
  layers.onChange(() => setBusy("layers", layers.states.some((st) => st.selected && st.status === "loading")));
  const awareness = createAwareness({ earth, onPick: (layerId, feature) => {
    const layer = layers.catalog.find((entry) => entry.id === layerId);
    if (!layer) return;
    const kind = AIR_LAYERS.has(layerId) ? "aircraft" : "feature";
    select({ layer, feature, kind, key: kind === "aircraft" ? String(feature.properties["ICAO address"] ?? "") : keyOfFeature(feature) });
    flyToFeature(feature, layer);
  } }, { say });

  function awarenessCentre(target) {
    return () => {
      const live = target ?? selected;
      const point = live?.feature?.geometry?.type === "Point" ? live.feature.geometry.coordinates : null;
      if (point) return { lon: point[0], lat: point[1], name: live.feature.properties?.title || "the selection" };
      const canvas = viewer.scene.canvas;
      const centre = viewer.camera.pickEllipsoid(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2));
      if (!centre) return null;
      const c = Cesium.Cartographic.fromCartesian(centre);
      return { lat: Cesium.Math.toDegrees(c.latitude), lon: Cesium.Math.toDegrees(c.longitude), name: "the view centre" };
    };
  }

  function toggleAwareness() {
    if (awareness.isOpen) return awareness.close();
    issTelemetry.close();
    awareness.open(awarenessCentre(selected));
  }

  const droneCheck = createDroneCheck({ earth });
  const sonar = createSonar(earth, layers);
  const radioTuner = createRadioTuner({ earth, layers }, { open: (layer, feature) => select({ layer, feature, kind: "feature", key: keyOfFeature(feature) }) });

  function actionsFor(target) {
    if (target.layer?.id === "drone-airspace") return [{ label: "Can I fly here?", primary: true, run: () => droneCheck.checkAt("click") }];
    const base = baseActionsFor(target);
    if (target.kind === "building" || target.feature?.geometry?.type !== "Point") return base;
    return [...base, { label: "Military context", run: () => { issTelemetry.close(); awareness.open(awarenessCentre(target)); } }];
  }

  function baseActionsFor(target) {
    const { kind, layer, feature } = target;
    if (kind === "aircraft") {
      return [
        // The cockpit view is the card's own Cockpit tab now; this one rides along on the main globe.
        { label: "✈ Flight view", primary: true, run: () => air.follow(layer.id, feature, "chase") },
      ];
    }
    if (VESSEL_LAYERS.has(layer.id)) return [
      { label: "Bridge view", primary: true, run: () => bridge.start(layer, feature) },
      { label: "Fly here", run: () => flyToFeature(latest(feature), layer) },
    ];
    if (kind === "satellite") {
      return [
        { label: "Orbit", primary: true, run: () => space.showOrbit(feature) },
        { label: "Ride along", run: () => {
          air.stop(); bridge.stop();
          // One a connected app drew may be in no layer that is on: it is drawn first.
          if (space.positionOf(feature) || !target.item) space.ride(feature);
          else control.globe.follow({ items: [target.item] }, AbortSignal.timeout(20000)).catch((error) => say(error.message));
        } },
        ...(feature.properties._docked_at ? [{ label: "Go to the station", run: () => restoreSelection({ layer: "sat-stations",
          key: String(feature.properties._docked_at), title: "" }).catch(() => say("The station is not on the map right now.")) }] : []),
        space.classRings?.layerId === layer.id
          ? { label: "Hide class orbits", run: () => space.clearClassRings() }
          : { label: `All ${layer.name ?? "class"} orbits`, run: async () => {
            try {
              const shown = await space.showClassRings(layer.id);
              if (shown) say(shown.shown < shown.total ? `Showing ${shown.shown} of ${shown.total} orbits, evenly spread.` : `Showing all ${shown.total} orbits.`);
            } catch (error) { if (error?.name !== "AbortError") say(`Class orbits are unavailable: ${error.message}`); }
          } },
        ...(Number(feature.properties["NORAD ID"]) === ISS_NORAD ? [{ label: "Live telemetry", run: () => { awareness.close(); issTelemetry.open(); } }] : []),
      ];
    }
    if (kind === "building") return [];
    return [{ label: layer.category === "Cameras" ? "Fly to the camera" : "Fly here", primary: true, run: () => flyToFeature(latest(feature), layer) }];
  }

  function buildingTarget({ properties, footprint, address }, coordinates, isLandmark = false) {
    const name = properties.title?.trim();
    const buildingName = !name || /^(?:building(?:\s*#?\s*\d+)?|#?\s*\d+)$/i.test(name) ? null : name;
    const coordinateText = coordinates && `${coordinates[1].toFixed(5)}, ${coordinates[0].toFixed(5)}`;
    const title = address || buildingName || coordinateText || "Building";
    return { kind: "building", addressPoint: address ? null : coordinates, footprint, isLandmark, buildingName,
      feature: { properties: { ...properties,
        title,
        Name: address ? buildingName : undefined,
        Address: address || coordinates ? undefined : "Street address unavailable",
        Coordinates: title === coordinateText ? undefined : coordinateText }, geometry: null },
      layer: { id: "buildings", name: "3D building", color: "#d9d4c7", sources: [{ name: "Overture Maps", url: "https://overturemaps.org/" }, { name: "OpenStreetMap", url: "https://www.openstreetmap.org/copyright" }] } };
  }

  function mapCoordinates(position) {
    const spot = position && Cesium.Cartographic.fromCartesian(position);
    return spot ? [Cesium.Math.toDegrees(spot.longitude), Cesium.Math.toDegrees(spot.latitude)] : null;
  }

  function pickedCoordinates(at) {
    const position = scene.pickPositionSupported && scene.pickPosition(at);
    const ray = !position && viewer.camera.getPickRay(at);
    return mapCoordinates(position || (ray && scene.globe.pick(ray, scene)));
  }

  function resolve(picked, at) {
    if (!Cesium.defined(picked)) return null;
    if (earth.osmBuildings && picked.tileset === earth.osmBuildings && typeof picked.getProperty === "function") {
      if (!at) return { kind: "building" };
      const number = picked.getProperty("addr:housenumber");
      const street = picked.getProperty("addr:street") || picked.getProperty("addr:place");
      return buildingTarget({ properties: { title: picked.getProperty("name") || "Building", Source: "OpenStreetMap" },
        address: number && street ? `${number} ${street}` : null }, pickedCoordinates(at));
    }
    let id = picked.id;
    if (id instanceof Cesium.Entity) id = id.pick;
    if (!id || id.kind === "drawing") return null;
    if (id.kind === "building") {
      if (!at) return { kind: "building" };
      const coordinates = id.coordinates ?? pickedCoordinates(at);
      // A building tile is one mesh: find the footprint under the click.
      const description = id.properties ? { properties: id.properties } : buildings.describe(id.tile, coordinates);
      return buildingTarget(description, coordinates, !!id.coordinates);
    }
    if (id.kind === "annotation") return id;
    if (id.kind === "imported") return { kind: "feature", layer: id.layer, feature: id.feature };
    if (id.kind === "cluster" || id.kind === "whereabouts") return id;
    const st = id.layerId && layers.state(id.layerId);
    if (!st || !id.feature) return null;
    return { kind: id.kind ?? "feature", layer: st.layer, feature: id.feature, key: id.key };
  }

  // What is selected, described well enough to find it again in fresh data: its layer, its stable key
  // (ICAO address, NORAD id, feature id or title) and where it was.
  let selected = null;
  const keyOfFeature = (feature) => {
    const p = feature?.properties ?? {};
    return String(p["ICAO address"] ?? p["NORAD ID"] ?? p.MMSI ?? feature?.id ?? p.id ?? p.title ?? "");
  };
  function selectionSpec() {
    if (!selected?.layer?.id || !selected.feature) return null;
    const { geometry } = latest(selected.feature), point = geometry?.type === "Point" ? geometry.coordinates.slice(0, 2) : null;
    return { layer: selected.layer.id, kind: selected.kind ?? "feature", key: keyOfFeature(selected.feature),
      title: String(selected.feature.properties?.title ?? "").slice(0, 120), point };
  }
  async function restoreSelection(spec) {
    if (typeof spec?.layer !== "string" || !spec.key) return;
    const st = layers.state(spec.layer);
    if (!st) return;
    if (!st.selected) layers.setLayer(spec.layer, true);
    // Wait (up to 20 s) for the layer's first data, then match by key, falling back to the nearest
    // feature with the same title (positions move between refreshes).
    for (let waited = 0; waited < 20000 && !(st.features?.length) && st.status !== "error"; waited += 250) await new Promise((r) => setTimeout(r, 250));
    const features = st.features ?? [];
    let feature = features.find((item) => keyOfFeature(item) === spec.key);
    if (!feature && spec.title) {
      const near = (item) => {
        const c = item.geometry?.type === "Point" ? item.geometry.coordinates : null;
        return c && spec.point ? Math.hypot(c[0] - spec.point[0], c[1] - spec.point[1]) : 0;
      };
      feature = features.filter((item) => String(item.properties?.title ?? "") === spec.title).sort((a, b) => near(a) - near(b))[0];
    }
    if (!feature) throw new Error("not found");
    const kind = AIR_LAYERS.has(spec.layer) ? "aircraft" : spec.layer.startsWith("sat-") || spec.layer === "satellites" ? "satellite" : "feature";
    select({ layer: st.layer, feature, kind, key: kind === "aircraft" ? String(feature.properties["ICAO address"] ?? "") : keyOfFeature(feature) });
  }

  const openDocked = ({ norad, title }) => restoreSelection({ layer: "sat-stations", key: String(norad), title })
    .catch(() => say(`${title} is not on the map right now.`));

  let addressLookup = null;
  async function showBuildingAddress(target) {
    const [lon, lat] = target.addressPoint;
    const controller = new AbortController();
    addressLookup = controller;
    const current = () => !controller.signal.aborted && selected === target && info.current?.feature === target.feature;
    const matches = [];
    await Promise.all(["photon", "overture"].map(async (source) => {
      const query = new URLSearchParams({ lat: lat.toFixed(5), lon: lon.toFixed(5), source });
      const found = await getJSON(`${api}/places/reverse?${query}`, { signal: controller.signal }).catch(() => []);
      if (!current() || !found?.length) return;
      matches.push(...found);
      renderBuildingAddress(target, matches);
    }));
    if (current() && !matches.length) {
      target.feature.properties.Address = "Street address unavailable";
      info.show({ layer: target.layer, feature: target.feature });
    }
  }

  function renderBuildingAddress(target, matches) {
    const [lon, lat] = target.addressPoint;
    const p = target.feature.properties;
    const ranked = matches.map(({ properties, geometry }) => {
      const coordinates = geometry.coordinates;
      const [candidateLon, candidateLat] = coordinates;
      return { properties, coordinates, distance: distanceKm({ lon, lat }, { lon: candidateLon, lat: candidateLat }) };
    }).sort((a, b) => a.distance - b.distance);
    const match = ranked.find(({ properties, coordinates }) => properties.address &&
      (target.footprint ? insideFootprint(target.footprint, ...coordinates) :
        target.isLandmark && target.buildingName && properties.name?.toLowerCase() === target.buildingName.toLowerCase()));
    const nearAddress = ranked.find(({ properties, distance }) => properties.address && distance <= 0.06);
    const nearby = ranked.find(({ properties }) => properties.street);
    const chosen = match?.properties ?? nearAddress?.properties ?? nearby?.properties;
    if (!chosen) return;
    const title = match ? chosen.address : `Near ${nearAddress ? chosen.address : chosen.street}`;
    const status = match ? undefined : nearAddress ? "Nearest mapped address" : "Nearby street";
    if (title === p.title && status === p.Address && chosen.subtitle === p.subtitle) return;
    Object.assign(p, { title, subtitle: chosen.subtitle, Address: status, Name: target.buildingName,
      Coordinates: `${lat.toFixed(5)}, ${lon.toFixed(5)}`, "Address data": chosen.source });
    info.show({ layer: target.layer, feature: target.feature });
  }

  function select(target) {
    addressLookup?.abort();
    selected = target;
    transitTrail.stop();
    if (target.layer.id === "transit" && target.feature.geometry?.type === "Point") transitTrail.start(target.feature);
    bridge.stop();
    space.stopRide();
    if (target.kind === "satellite") void space.showOrbit(target.feature);
    else space.clearOrbit();
    control.visuals.select(target.card ?? null);
    if (target.kind === "aircraft") void air.showSelectedPath(target.feature, target.layer.id, target.spot);
    else air.clearSelectedPath();
    viewshed.clear();
    const isCamera = target.layer.category === "Cameras" && target.feature.geometry?.type === "Point";
    const extra = isCamera ? viewshed.show(target.feature, target.layer) : dockedShips(target.feature, openDocked);
    // The 2D/3D button pivots about a selected camera, so tilting shows the ground it covers.
    nav.focus = isCamera ? () => {
      const [lon, lat] = target.feature.geometry.coordinates;
      const height = scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat)) ?? 0;
      return Cesium.Cartesian3.fromDegrees(lon, lat, height);
    } : null;
    info.show({ layer: target.layer, feature: target.feature, actions: actionsFor(target), extra });
    ringAt(target);
    lightUp(target);
    if (target.addressPoint) void showBuildingAddress(target);
  }

  /** Something a connected app drew, as the thing it stands for. Its card and actions are the ones it has anywhere else. */
  function drawnTarget(found) {
    if (!found) return null;
    if (found.facts) {
      const at = found.spot();
      return { kind: "feature", layer: { name: found.visual.title, category: "Drawing", color: "#f2c14d", drawn: true }, feature: { type: "Feature", geometry: at ? { type: "Point", coordinates: [at.lon, at.lat] } : null, properties: found.facts }, spot: at ? found.spot : null };
    }
    const { item, card, spot } = found, { feature } = item, point = feature?.geometry?.type === "Point", p = feature?.properties;
    if (!p) return null;
    const layer = layers.catalog.find((entry) => entry.id === item.layer) ?? { id: item.layer, name: found.visual.title, drawn: true };
    const kind = point && p["ICAO address"] && AIR_LAYERS.has(layer.id) ? "aircraft" : point && p["NORAD ID"] != null ? "satellite" : "feature";
    return { kind, layer, feature, card, item, key: kind === "aircraft" ? String(p["ICAO address"]) : keyOfFeature(feature), spot: point ? spot : null };
  }
  let clicks = 0;
  const handler = new Cesium.ScreenSpaceEventHandler(scene.canvas);
  handler.setInputAction(async (click) => {
    const mine = ++clicks, drawn = control.visuals.size ? await control.visuals.pick(click.position.x, click.position.y) : {};
    if (mine !== clicks) return; // clicked again meanwhile
    // A forgiving 15-pixel pick box: aircraft and satellites are small and moving.
    let target = drawnTarget(drawn.exact) ?? resolve(scene.pick(click.position, 15, 15), click.position) ?? whereabouts.markAt(click.position) ?? drawnTarget(drawn.broad);
    target ??= heatAt(click.position);
    if (!target && buildings.active) {
      // The imagery can show a mapped building before its mesh is visible.
      const ray = viewer.camera.getPickRay(click.position);
      const coordinates = ray && mapCoordinates(scene.globe.pick(ray, scene));
      const description = coordinates && buildings.onGround(coordinates);
      if (description) target = buildingTarget(description, coordinates);
    }
    target ??= await densityAt(click.position, () => mine === clicks);
    if (!target || mine !== clicks) return;
    if (target.kind === "heat") { openHeat(target); return; }
    // A cluster bubble or hexagon opens up: fly in until its markers separate.
    if (target.kind === "cluster") { layers.zoomToCluster(target); return; }
    if (target.kind === "whereabouts") { target.go(); return; }
    // In flight view, clicking another aircraft hops straight into its flight view.
    const following = air.following;
    if (following && target.kind === "aircraft") {
      if (target.key !== following.key) air.follow(target.layer.id, target.feature, following.mode === "free" ? "chase" : following.mode);
      return;
    }
    select(target);
    goTo(target);
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  // Pointer cursor over anything clickable. Picking draws an extra frame, so it waits until the pointer
  // rests for a moment and never runs while dragging the globe.
  let hoverTimer = 0, hoverAt = null, dragging = false;
  scene.canvas.addEventListener("pointerdown", () => { dragging = true; clearTimeout(hoverTimer); });
  window.addEventListener("pointerup", () => { dragging = false; });
  handler.setInputAction((move) => {
    if (dragging || scene.canvas.classList.contains("street-camera")) return;
    hoverAt = move.endPosition;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(async () => {
      const at = hoverAt, target = resolve(scene.pick(at, 11, 11)) ?? whereabouts.markAt(at) ?? heatAt(at) ?? (control.visuals.size ? Object.values(await control.visuals.pick(at.x, at.y)).find(Boolean) : null);
      if (at !== hoverAt) return;
      scene.canvas.style.cursor = target ? "pointer" : "";
    }, 90);
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

  document.addEventListener("earth:deselect", () => {
    addressLookup?.abort();
    selected = null; control.visuals.select(null); clearRing(); putOut(); space.clearOrbit(); air.clearSelectedPath(); viewshed.clear(); transitTrail.stop(); nav.focus = null;
  });
  document.addEventListener("earth:layeroff", (event) => {
    if (info.current?.layerId === event.detail.id) info.close();
  });

  // An action from a part made after the others.
  control.extend({
    world_clock: ({ live, shift_minutes = 0 }) => {
      if (live) { clock.goLive(); return t("Back to live time."); }
      clock.shift(shift_minutes * 60000);
      clockUI.open?.();
      return tf("Clock moved {direction} {amount}.", { direction: shift_minutes < 0 ? t("back") : t("ahead"),
        amount: Math.abs(shift_minutes) >= 60 ? `${+(Math.abs(shift_minutes) / 60).toFixed(1)} h` : `${Math.abs(shift_minutes)} min` });
    },
  });

  const selection = /^#selection=([a-zA-Z0-9_-]{32})$/.exec(location.hash);
  if (selection) openingView.then(() => control.openSelection(selection[1])).catch((error) => say(error.message));
  const restored = await scenes.fromHash();
  const mesh = new URLSearchParams(location.search).get("mesh");
  if (!restored && mesh && config.city_meshes?.some((entry) => entry.id === mesh)) {
    earth.setCityMesh(mesh, { fly: !linked }).then(() => { buildings.sync(); ui.paint(); })
      .catch(() => say("The public city mesh is temporarily unavailable."));
  }

  const annotations = createAnnotations(earth, { api, onRemove: (feature) => {
    if (info.current?.feature === feature) info.close();
  } });
  weather.useClock(clock);
  const flightHistory = createHistory(earth, clock, { api, air, say });
  const clockUI = createClockUI(earth, clock, { weather, space, history: flightHistory });
  control.attach({ clock, clockUI });
  const shortcuts = createShortcuts({ earth, layers, nav, scenes, weather, tactical, optics, ui, imports, clockUI, awareness: { toggle: toggleAwareness }, droneCheck, radioTuner, sonar }, { say });
  createClear({ control, layers, nav, info, timemachine, workspace: control.workspace });
  createRefresh({ api, layers });
  createCredits({ api, scene: earth.viewer.scene });
  // Handy from the browser console while developing.
  window.earth = { get ring() { return ring; }, earth, layers, whereabouts, air, bridge, space, history: flightHistory, info, viewshed, select, buildings, optics, timemachine, scenes, ui, control, connect, nav, weather, clouds, traffic, results, annotations, tactical, transitTrail, fleet, transitFleet, sites, smart, imports, ships, shortcuts, clock, clockUI, awareness, issTelemetry, droneCheck, radioTuner, sonar, sdr, boot: bootSequence, Cesium };
}

boot().catch((error) => {
  console.error(error);
  bootSequence.fail(error);
});
