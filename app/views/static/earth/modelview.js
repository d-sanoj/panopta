// The info card's small live views, in one small Cesium scene of its own:
// - "model": a vehicle's own model turning slowly, the same life-size fleet model the globe draws for that
//   aircraft type (fleetset.js), with no globe, sky or imagery, lit from above, on a transparent background;
// - "cockpit": the view ahead from the aircraft's live position, height and heading over satellite imagery,
//   without moving the main camera.
//
// One scene serves every card and both views: a browser keeps only a handful of WebGL contexts and drops the
// oldest (the globe's) when there are too many. It is made on first use, moved into whichever card shows
// it, draws at most 30 times a second and only while it is on screen, and is destroyed (its GPU memory
// freed) when no card has shown it for a while. The idea follows MIT-licensed card previews (THIRD_PARTY_NOTICES.md)
// (src/render/cesium/cardPreviews.js) and cockpit view (FlightCockpitView.vue), MIT; the code is Panopta's.
import { BASEMAPS, Cesium, imageryProvider } from "./scene.js";

const TURN_SECONDS = 24; // one whole turn
const PITCH = Cesium.Math.toRadians(-18);
const FRAME_MS = 1000 / 30;
const IDLE_DESTROY_MS = 30000;
// Where the model stands: any fixed point works with the globe hidden; the equator keeps east-north-up simple.
const ORIGIN = Cesium.Cartesian3.fromDegrees(0, 0, 0);
const SKY = Cesium.Color.fromCssColorString("#0b1520");

let widget = null;
let model = null;
let shownUrl = null;
let shownScale = null;
let started = 0;
let frame = 0;
let lastDraw = 0;
let host = null;
let failed = false;
let loadToken = 0;
let mode = "model";
let flight = null; // the cockpit's () => { lon, lat, alt, track, pitch } | null
let onFlight = null;
let lastReadout = 0;
let idleTimer = 0;

function makeWidget() {
  const canvasHost = document.createElement("div");
  canvasHost.className = "model-view-canvas";
  try {
    widget = new Cesium.CesiumWidget(canvasHost, {
      skyBox: false,
      baseLayer: false, // the cockpit's imagery is added the first time it is shown
      scene3DOnly: true,
      useDefaultRenderLoop: false,
      requestRenderMode: false,
      msaaSamples: 2,
      contextOptions: { webgl: { alpha: true, preserveDrawingBuffer: false, powerPreference: "low-power" } },
    });
  } catch (error) {
    console.warn("Card view unavailable", error);
    failed = true;
    return null;
  }
  const { scene } = widget;
  if (scene.sun) scene.sun.show = false;
  if (scene.moon) scene.moon.show = false;
  scene.highDynamicRange = false;
  scene.light = new Cesium.DirectionalLight({ direction: new Cesium.Cartesian3(0.3, 0.4, -0.85), intensity: 3.2 });
  // The cockpit only needs a coarse, small globe: few tiles, few kept, none preloaded.
  scene.globe.maximumScreenSpaceError = 4;
  scene.globe.tileCacheSize = 40;
  scene.globe.preloadSiblings = false;
  scene.globe.preloadAncestors = false;
  scene.globe.showGroundAtmosphere = false;
  scene.globe.enableLighting = false;
  // Its credits line is hidden by earth.css (.cesium-widget-credits); the card credits the model set and imagery.
  setMode("model");
  return widget;
}

function setMode(next) {
  mode = next;
  const { scene } = widget;
  const cockpit = next === "cockpit";
  scene.globe.show = cockpit;
  scene.skyAtmosphere.show = cockpit;
  scene.fog.enabled = cockpit;
  scene.backgroundColor = cockpit ? SKY : Cesium.Color.TRANSPARENT;
  if (model) model.show = !cockpit;
  if (cockpit && !scene.imageryLayers.length) scene.imageryLayers.addImageryProvider(imageryProvider(BASEMAPS.esriraw));
}

function draw(now) {
  frame = 0;
  if (!widget || !host?.isConnected || document.hidden) return;
  frame = requestAnimationFrame(draw);
  if (now - lastDraw < FRAME_MS) return;
  lastDraw = now;
  if (mode === "model" && model?.ready) {
    const sphere = model.boundingSphere;
    const heading = ((now - started) / 1000 / TURN_SECONDS) * Math.PI * 2 + Math.PI * 0.75;
    widget.camera.lookAt(sphere.center, new Cesium.HeadingPitchRange(heading, PITCH, Math.max(4, sphere.radius * 2.1)));
  } else if (mode === "cockpit") {
    const f = flight?.();
    if (f) {
      widget.camera.setView({
        destination: Cesium.Cartesian3.fromDegrees(f.lon, f.lat, Math.max(f.alt, 0) + 4),
        orientation: { heading: Cesium.Math.toRadians(f.track || 0), pitch: (f.pitch || 0) - Cesium.Math.toRadians(f.onGround ? 2 : 6), roll: 0 },
      });
    }
    if (onFlight && now - lastReadout > 500) { lastReadout = now; onFlight(f ?? null); }
  }
  widget.resize();
  widget.render();
}

function attach(container) {
  clearTimeout(idleTimer);
  if (!widget && !makeWidget()) return false;
  host = container;
  container.append(widget.container);
  widget.resize(); // made off-page, it has no size until it is in the card
  return true;
}

function run() {
  if (!frame) frame = requestAnimationFrame(draw);
}

/**
 * Show `fleet` (an aircraftSpec result: { url, scale, headingOffset }, or a file with its own upAxis, forwardAxis
 * and stretch) turning inside `container`.
 * Calls onState("loading" | "ready" | "failed").
 */
export async function showModel(container, fleet, { onState = () => {} } = {}) {
  if (failed || !fleet?.url || !attach(container)) { onState("failed"); return; }
  setMode("model");
  flight = onFlight = null;
  const size = String([fleet.scale, fleet.stretch]);
  if (shownUrl !== fleet.url || shownScale !== size) {
    const token = ++loadToken;
    onState("loading");
    if (model) { widget.scene.primitives.remove(model); model = null; }
    shownUrl = fleet.url;
    shownScale = size;
    try {
      const hpr = new Cesium.HeadingPitchRoll(fleet.headingOffset ?? 0, 0, 0);
      const stands = Cesium.Transforms.headingPitchRollToFixedFrame(ORIGIN, hpr);
      if (fleet.stretch) Cesium.Matrix4.multiplyByScale(stands, Cesium.Cartesian3.fromElements(...fleet.stretch), stands);
      const loaded = await Cesium.Model.fromGltfAsync({
        url: fleet.url,
        scale: fleet.scale ?? 1,
        ...(fleet.upAxis === undefined ? {} : { upAxis: fleet.upAxis, forwardAxis: fleet.forwardAxis }),
        modelMatrix: stands,
        imageBasedLighting: new Cesium.ImageBasedLighting({ imageBasedLightingFactor: new Cesium.Cartesian2(1, 1) }),
      });
      if (token !== loadToken || !widget) { loaded.destroy(); return; }
      model = widget.scene.primitives.add(loaded);
      model.show = mode === "model";
      await new Promise((resolve, reject) => {
        if (model.ready) { resolve(); return; }
        const done = model.readyEvent.addEventListener(() => { done(); resolve(); });
        const broke = model.errorEvent.addEventListener((error) => { broke(); reject(error); });
        // A model only finishes loading while its scene renders.
        const pump = () => { if (widget && !model?.ready && token === loadToken) { widget.resize(); widget.render(); requestAnimationFrame(pump); } };
        pump();
      });
      if (token !== loadToken) return;
    } catch (error) {
      console.warn("Model view could not load", fleet.url, error);
      shownUrl = null;
      onState("failed");
      return;
    }
    started = performance.now();
  }
  onState("ready");
  run();
}

/**
 * Show the view ahead from an aircraft inside `container`. `getFlight` answers its live
 * { lon, lat, alt (m), track (°), pitch (rad), onGround } or null when it is no longer tracked;
 * `onReadout` receives that about twice a second for the card's instruments.
 */
export function showCockpit(container, getFlight, { onState = () => {}, onReadout = null } = {}) {
  if (failed || !attach(container)) { onState("failed"); return; }
  setMode("cockpit");
  flight = getFlight;
  onFlight = onReadout;
  lastReadout = 0;
  onState(getFlight() ? "ready" : "lost");
  run();
}

/** Stop drawing (the card closed or switched to another view); the scene is freed if nothing shows it soon. */
export function hideModel() {
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  host = null;
  flight = onFlight = null;
  widget?.container.remove();
  clearTimeout(idleTimer);
  idleTimer = setTimeout(destroy, IDLE_DESTROY_MS);
}

function destroy() {
  if (!widget || host) return;
  loadToken++;
  try { widget.destroy(); } catch { /* already gone with its context */ }
  widget = model = null;
  shownUrl = shownScale = null;
}
