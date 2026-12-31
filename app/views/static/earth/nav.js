// Getting around: smooth zoom toward the pointer for mouse wheels, trackpad scrolling and pinching
// (Chrome sends a pinch as ctrl+wheel, Safari as gesture events); zoom buttons; a view out past the
// geostationary belt where the Earth is a dot; and routes from place to place (driving, cycling,
// walking on OpenStreetMap roads, or a great-circle flight for anything farther).

import { TO_HORIZON } from "./farside.js";
import { Cesium, isStreetBasemap } from "./scene.js";
import { getJSON, resolvePlace } from "./net.js";
import { FLIGHT_REACH, HOLD_WITHIN, MAX_DISTANCE, zoomedDistance } from "./reach.js";
import { wholeGlobeHeight } from "./startview.js";
import { createStreetCamera, STREET_PITCH_MIN, STREET_PITCH_MAX } from "./street-camera.js";

const RAD = Math.PI / 180;
const MIN_HEIGHT = 20;
const ORBIT_TILT_MAX = 85;
// How far from the pointer something selected that moves is still what the zoom goes to, in pixels. A satellite crosses
// the screen while the wheel turns, so it gets more room than an aircraft.
const AIM = { aircraft: 24, satellite: 90 };
const AIM_KEPT = 2000; // ms: the next turn of the wheel goes on towards the same thing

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

export function createNavigation(earth, { api, say, space, onTilt, onBasemap, onLabels, streetBlocked }) {
  const { viewer, scene } = earth;
  const camera = viewer.camera;
  const canvas = scene.canvas;
  const controller = scene.screenSpaceCameraController;
  // The wheel is handled here (smooth, proportional, toward the pointer); touch pinch and right-drag stay Cesium's.
  controller.zoomEventTypes = [Cesium.CameraEventType.RIGHT_DRAG, Cesium.CameraEventType.PINCH];

  // --- Zoom ------------------------------------------------------------------------------------
  let pending = 0; // natural log of the distance scale still to apply
  let anchor = null;
  let zoomTarget, selected; // selected(): { kind, position, hold } of an aircraft or satellite, or null
  let aimed = false, aimedAt = -Infinity, byButton = false;
  const selectedScreen = new Cesium.Cartesian2();
  let zoomingOnModel = false;
  let raf = 0;
  const scratchDir = new Cesium.Cartesian3();

  function groundAt(point) {
    if (!point) return null;
    if (!scene.globe.show && scene.pickPositionSupported) {
      const hit = scene.pickPosition(point);
      if (hit) return hit;
    }
    const ray = camera.getPickRay(point);
    return ray ? scene.globe.pick(ray, scene) : null;
  }

  function modelAt(point) {
    const picked = scene.pick(point, 1, 1);
    if (picked?.id?.kind !== "building" || !(picked.primitive instanceof Cesium.Model)) return null;
    const bounds = picked.primitive.boundingSphere;
    if (scene.pickPositionSupported) {
      const surface = scene.pickPosition(point);
      if (surface && Cesium.Cartesian3.distance(surface, bounds.center) <= bounds.radius + 1) return surface;
    }
    const ray = camera.getPickRay(point);
    const hit = ray && Cesium.IntersectionTests.raySphere(ray, bounds);
    return hit && hit.start > 0 ? Cesium.Ray.getPoint(ray, hit.start) : null;
  }

  /** Whether this zoom is meant for the selected aircraft or satellite: the pointer is at it, the zoom buttons were used
   * while it is in view, or the last turn of the wheel went there. */
  function meansSelection(thing) {
    if (!thing) return false;
    const projected = Cesium.SceneTransforms.worldToWindowCoordinates(scene, thing.position, selectedScreen);
    if (!projected || !new Cesium.EllipsoidalOccluder(scene.globe.ellipsoid, camera.positionWC).isPointVisible(thing.position)) return false;
    if (performance.now() - aimedAt < AIM_KEPT) return true;
    if (byButton) return projected.x >= 0 && projected.y >= 0 && projected.x <= canvas.clientWidth && projected.y <= canvas.clientHeight;
    return Cesium.Cartesian2.distanceSquared(anchor, projected) <= (AIM[thing.kind] ?? 24) ** 2;
  }

  function zoomBy(logScale) {
    // Riding along with a satellite, or holding on to one: space.js moves the camera with it and knows its size.
    if (space.riding) {
      if (space.zoomRide(logScale) === "let go") { aimed = true; aimedAt = performance.now(); }
      return;
    }
    // Locked on something else (flight view, a route drive): move closer to or farther from it.
    if (!Cesium.Matrix4.equals(camera.transform, Cesium.Matrix4.IDENTITY)) {
      const distance = Cesium.Cartesian3.magnitude(camera.position);
      camera.zoomIn(distance - zoomedDistance(distance, logScale, FLIGHT_REACH));
      return;
    }
    const position = camera.positionWC;
    // Keep the zoom anchor fixed throughout the gesture. A wheel over a landmark
    // should stop at its visible surface instead of flying through to the ground.
    const height = camera.positionCartographic.height;
    // What moves is the exception: its place is read again at every step. A satellite covers 7.6 km each second, so
    // the place it had when the wheel began to turn is soon empty space.
    const thing = selected?.() ?? null;
    if (aimed && !thing) { aimed = false; zoomTarget = undefined; }
    if (zoomTarget === undefined && !aimed) {
      aimed = meansSelection(thing);
      // Catalog models are only loaded near the ground, even on high terrain.
      const model = !aimed && logScale < 0 && height < 15000 ? modelAt(anchor) : null;
      zoomingOnModel = Boolean(model);
      zoomTarget = aimed ? undefined : model ?? groundAt(anchor);
    }
    if (aimed) aimedAt = performance.now();
    const target = aimed ? thing.position : zoomTarget;
    if (target) {
      const distance = Cesium.Cartesian3.distance(position, target);
      let next = distance * Math.exp(logScale);
      // Never closer than the minimum height, never past the far limit.
      const stopDistance = zoomingOnModel ? 8 : MIN_HEIGHT * 1.5;
      next = Math.max(Math.min(next, distance + (MAX_DISTANCE - Cesium.Cartesian3.magnitude(position))), Math.min(distance, stopDistance));
      Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(target, position, scratchDir), scratchDir);
      camera.move(scratchDir, distance - next);
      if (aimed && logScale < 0 && next < HOLD_WITHIN) thing.hold?.();
    } else {
      // Off the globe (or zoomed far out): along the line to the Earth's centre.
      const radius = Cesium.Cartesian3.magnitude(position);
      const surface = radius - height;
      const next = Math.max(MIN_HEIGHT, Math.min(MAX_DISTANCE - surface, height * Math.exp(logScale)));
      Cesium.Cartesian3.normalize(Cesium.Cartesian3.negate(position, scratchDir), scratchDir);
      camera.move(scratchDir, height - next);
    }
  }

  // Integrate the remaining distance in real time. Cap large wheel bursts so
  // a single delayed frame cannot skip an entire level of map detail.
  let lastZoomFrame = 0;
  function frame(now) {
    raf = 0;
    const elapsed = lastZoomFrame ? Math.min(40, now - lastZoomFrame) : 1000 / 60;
    lastZoomFrame = now;
    const amount = pending * -Math.expm1(-elapsed / 34);
    const step = Math.abs(pending) < 0.002 ? pending : Math.max(-0.32, Math.min(0.32, amount));
    pending -= step;
    if (step) zoomBy(step);
    if (pending) {
      scene.requestRender();
      raf = requestAnimationFrame(frame);
    } else {
      lastZoomFrame = 0;
      clearTimeout(lookTimer);
      lookTimer = 0;
      earth.refineMap();
      earth.zoomSettled.raiseEvent();
    }
  }
  function queue(logScale, point, button = false) {
    if (street.active) return;
    pending += logScale;
    pending = Math.max(-4, Math.min(4, pending));
    if (!raf || !anchor || Cesium.Cartesian2.distanceSquared(anchor, point) > 9) {
      anchor = point;
      byButton = button;
      zoomTarget = undefined;
      aimed = false;
      zoomingOnModel = false;
    }
    if (!raf) raf = requestAnimationFrame(frame);
    lookAhead();
  }
  // Zooming in: start loading the ground under the pointer at the height the zoom will end at, while
  // the camera is still easing there.
  let lookTimer = 0;
  function lookAhead() {
    if (pending >= 0 || lookTimer || !earth.prefetch) return;
    lookTimer = setTimeout(() => {
      lookTimer = 0;
      if (pending >= 0 || zoomingOnModel || aimed || !Cesium.Matrix4.equals(camera.transform, Cesium.Matrix4.IDENTITY)) return;
      const hit = zoomTarget === undefined ? groundAt(anchor) : zoomTarget;
      if (!hit) return;
      // Where the camera ends up: the same line towards the anchor, shortened by the pending zoom.
      const end = Cesium.Cartesian3.lerp(hit, camera.positionWC, Math.exp(pending), new Cesium.Cartesian3());
      earth.prefetch.warmView(end, camera.heading, camera.pitch);
    }, 60);
  }

  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const unit = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? 400 : 1;
    // Browsers without twist events still expose horizontal two-finger scrolling.
    if (!event.ctrlKey && Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      rotateGesture(event.deltaX * unit * 0.18);
      return;
    }
    const delta = event.deltaY * unit;
    // A pinch (ctrlKey) moves in small, precise steps; a wheel notch is about 100.
    const scale = event.ctrlKey ? 0.011 : 0.0024;
    const rect = canvas.getBoundingClientRect();
    queue(delta * scale, new Cesium.Cartesian2(event.clientX - rect.left, event.clientY - rect.top));
  }, { passive: false, capture: true });

  // Safari reports cumulative twist and scale together. Apply only their
  // increments so a twist doesn't reset an in-progress pinch.
  function rotateGesture(degrees) {
    if (!Number.isFinite(degrees) || !degrees) return;
    const view = orbitAnchor(true);
    if (!view) return;
    // Rotate about the surface normal at the focus point. Reusing camera.pitch
    // at the target progressively flattens the view at orbital distances.
    if (!view.ride) camera.lookAtTransform(Cesium.Transforms.eastNorthUpToFixedFrame(view.target));
    camera.rotate(Cesium.Cartesian3.UNIT_Z, degrees * RAD);
    if (!view.ride) camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    scene.requestRender();
  }
  let gestureScale = 1, gestureAngle = 0;
  canvas.addEventListener("gesturestart", (event) => {
    event.preventDefault();
    gestureScale = event.scale || 1;
    gestureAngle = event.rotation || 0;
  });
  canvas.addEventListener("gesturechange", (event) => {
    event.preventDefault();
    if (Number.isFinite(event.rotation)) {
      rotateGesture(event.rotation - gestureAngle);
      gestureAngle = event.rotation;
    }
    if (event.scale > 0 && event.scale !== gestureScale) {
      const rect = canvas.getBoundingClientRect();
      queue(-Math.log(event.scale / gestureScale) * 1.4, new Cesium.Cartesian2(event.clientX - rect.left, event.clientY - rect.top));
      gestureScale = event.scale;
    }
  });
  canvas.addEventListener("gestureend", (event) => event.preventDefault());

  const center = () => new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2);
  const zoomStep = 0.9;
  function zoomIn() { queue(-zoomStep, center(), true); }
  function zoomOut() { queue(zoomStep, center(), true); }
  function warmFirstZoom() {
    const hit = groundAt(center());
    if (!hit) return;
    const end = Cesium.Cartesian3.lerp(hit, camera.positionWC, Math.exp(-zoomStep), new Cesium.Cartesian3());
    return earth.prefetch.warmView(end, camera.heading, camera.pitch, { terrain: true });
  }

  // Far out, past the geostationary belt: every satellite in one view.
  function wholeSky() {
    space.stopRide();
    street.stop();
    const { lon } = earth.center();
    camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(lon, 8, 1.6e8), orientation: { heading: 0, pitch: -90 * RAD, roll: 0 }, duration: 2.8 });
  }
  function wholeEarth() {
    space.stopRide();
    street.stop();
    const { lon, lat } = earth.center();
    // The same view the globe opens on: the whole Earth between the pill rows, sized for this window.
    camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(lon, Math.max(-60, Math.min(60, lat)), wholeGlobeHeight(Cesium, earth.viewer)),
      orientation: { heading: 0, pitch: -90 * RAD, roll: 0 }, duration: 2.2 });
  }
  function northUp() {
    if (space.rideAnchor) {
      const view = orbitAnchor();
      if (view) orbitFrom(view, -view.heading, 0);
      return;
    }
    street.stop(true);
    const target = groundAt(center());
    if (!target) { camera.setView({ orientation: { heading: 0, pitch: camera.pitch, roll: 0 } }); return; }
    const distance = Cesium.Cartesian3.distance(camera.positionWC, target);
    camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 1), { offset: new Cesium.HeadingPitchRange(0, camera.pitch, distance), duration: 0.8 });
  }

  // Reframe around the selected camera or the screen centre without changing the zoom distance.
  let focus = null; // () => Cartesian3 of the selected thing, set by the app
  const flat = () => camera.pitch < -75 * RAD;
  function stopZoom() {
    cancelAnimationFrame(raf);
    raf = 0;
    lastZoomFrame = 0;
    pending = 0;
    clearTimeout(lookTimer);
    lookTimer = 0;
  }
  function setViewMode(mode) {
    street.stop(true);
    stopZoom();
    if (space.rideAnchor) {
      const view = orbitAnchor();
      if (view) orbitFrom(view, 0, (mode === "3D" ? -25 : -89.9) * RAD - view.pitch);
      return;
    }
    const target = focus?.() ?? groundAt(center());
    const distance = target ? Cesium.Cartesian3.distance(camera.positionWC, target) : camera.positionCartographic.height;
    // Keep enough downward angle to see the ground while exposing building sides.
    const far = Cesium.Math.clamp((distance - 500) / 4500, 0, 1);
    const pitch = (mode === "3D" ? Cesium.Math.lerp(-26, -22, far) : -89.9) * RAD;
    if (mode === "3D") onTilt?.();
    if (!target) {
      camera.flyTo({ destination: camera.positionWC, orientation: { heading: camera.heading, pitch, roll: 0 }, duration: 0.55 });
      return;
    }
    camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 1), {
      offset: new Cesium.HeadingPitchRange(camera.heading, pitch, Math.max(MIN_HEIGHT * 1.5, distance)), duration: 0.55,
    });
  }
  function toggle3D() { setViewMode(flat() ? "3D" : "2D"); }

  function orbitAnchor(keepZoom = false) {
    if (street.active || !controller.enableInputs || drive) return null;
    if (space.rideAnchor) {
      const { x, y, z } = camera.position;
      return { ride: true, heading: Math.atan2(-x, -y), pitch: -Math.atan2(z, Math.hypot(x, y)),
        range: Cesium.Cartesian3.magnitude(camera.position) };
    }
    if (!Cesium.Matrix4.equals(camera.transform, Cesium.Matrix4.IDENTITY)) return null;
    camera.cancelFlight();
    const point = center();
    const target = groundAt(point) ?? camera.pickEllipsoid(point, scene.globe.ellipsoid);
    if (!target) return null;
    if (!keepZoom) stopZoom();
    return { target, heading: camera.heading, pitch: camera.pitch,
      range: Cesium.Cartesian3.distance(camera.positionWC, target) };
  }

  function orbitFrom(view, yaw, tilt) {
    const pitch = Cesium.Math.clamp(view.pitch + tilt, -89.9 * RAD, (ORBIT_TILT_MAX - 90) * RAD);
    if (view.ride && !space.rideAnchor) return;
    camera.lookAt(view.ride ? space.rideAnchor : view.target, new Cesium.HeadingPitchRange(view.heading + yaw, pitch, view.range));
    if (!view.ride) camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    scene.requestRender();
  }

  // Zoom control on the map.
  const compass = el("button", { "data-control": "view.north-up", type: "button", class: "nav-button nav-compass", title: "North up", "aria-label": "Turn north up", onclick: northUp },
    el("span", { "aria-hidden": "true" }, "➤"));
  const topDown = el("button", { "data-control": "view.top-down", type: "button", class: "nav-button nav-view", title: "Look straight down (2D)",
    onclick: () => setViewMode("2D") }, "2D");
  const tilted = el("button", { "data-control": "view.tilt-3d", type: "button", class: "nav-button nav-view nav-3d", title: "Tilt to 3D (around the selected camera, if any)",
    onclick: () => setViewMode("3D") }, "3D");
  const tiltButton = el("button", { "data-control": "view.tilt-panel", type: "button", class: "nav-button nav-view nav-tilt",
    "aria-controls": "nav-tilt-panel", "aria-expanded": "false" }, "Tilt");
  const slider = el("input", { "data-control": "view.tilt-angle", type: "range", min: 0, max: ORBIT_TILT_MAX, step: 1, id: "nav-tilt-angle" });
  const tiltLabel = el("label", { for: slider.id }, "Camera tilt");
  const angle = el("output", { for: slider.id, "aria-hidden": "true" });
  const minLabel = el("span"), maxLabel = el("span");
  const street = createStreetCamera(earth, { blocked: streetBlocked, onChange: syncTilt });
  earth.leaveStreetView = () => street.stop();
  const walk = el("div", { class: "nav-walk" });
  for (const [direction, label, symbol] of [
    ["left", "Move left", "←"], ["forward", "Move forward", "↑"], ["back", "Move backward", "↓"], ["right", "Move right", "→"],
  ]) {
    const button = el("button", { "data-control": "street.move", type: "button", class: "button", "aria-label": label }, symbol);
    street.bindButton(button, direction);
    walk.append(button);
  }
  const movement = el("div", { hidden: true }, el("p", {}, "Drag the map to look around. Move with WASD or the arrows."), walk);
  const streetButton = el("button", { "data-control": "street.toggle", type: "button", class: "button nav-street-button", "aria-pressed": "false", onclick: () => {
    if (street.active) { street.stop(true); return; }
    const view = orbitAnchor();
    if (!view || !street.start(view.target)) {
      say("Center the map on a place to enter Street level.");
      return;
    }
    onTilt?.();
    earth.refineMap();
  } }, "Street level");
  const tiltPanel = el("div", { class: "nav-tilt-panel", id: "nav-tilt-panel", hidden: true },
    el("div", { class: "nav-tilt-row" }, tiltLabel, angle), slider,
    el("div", { class: "nav-tilt-row nav-tilt-scale" }, minLabel, maxLabel), streetButton, movement);

  let tiltAnchor;
  function syncTilt() {
    if (tiltPanel.hidden) return;
    const walking = street.active;
    const degrees = walking ? street.pitch : 90 + camera.pitch / RAD;
    slider.min = walking ? STREET_PITCH_MIN : 0;
    slider.max = walking ? STREET_PITCH_MAX : ORBIT_TILT_MAX;
    if (!tiltAnchor || walking) slider.value = Math.round(degrees);
    const value = Number(slider.value);
    angle.value = `${value}°`;
    slider.setAttribute("aria-valuetext", walking && value ? `${Math.abs(value)} degrees ${value > 0 ? "up" : "down"}` : `${value} degrees`);
    tiltLabel.textContent = walking ? "Look up or down" : "Camera tilt";
    minLabel.textContent = walking ? "Down" : "Overhead";
    maxLabel.textContent = walking ? "Up" : "Low angle";
    streetButton.setAttribute("aria-pressed", String(walking));
    movement.hidden = !walking;
  }
  function showTilt(show) {
    tiltPanel.hidden = !show;
    tiltButton.setAttribute("aria-expanded", String(show));
    tiltAnchor = null;
    syncTilt();
  }
  tiltButton.addEventListener("click", () => showTilt(tiltPanel.hidden));
  slider.addEventListener("input", () => {
    if (street.active) { street.setPitch(Number(slider.value)); return; }
    tiltAnchor ??= orbitAnchor();
    if (!tiltAnchor) { syncTilt(); return; }
    const degrees = Number(slider.value);
    orbitFrom(tiltAnchor, 0, (degrees - 90) * RAD - tiltAnchor.pitch);
    if (degrees >= 15) onTilt?.();
    syncTilt();
  });
  slider.addEventListener("change", () => {
    tiltAnchor = null;
    if (!street.active) earth.refineMap();
    syncTilt();
  });
  slider.addEventListener("pointercancel", () => { tiltAnchor = null; syncTilt(); });
  document.addEventListener("pointerdown", (event) => {
    if (!street.active && !tiltPanel.hidden && !tiltPanel.contains(event.target) && !tiltButton.contains(event.target)) showTilt(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || (tiltPanel.hidden && !street.active)) return;
    const focusInside = tiltPanel.contains(document.activeElement);
    street.stop(true);
    showTilt(false);
    if (focusInside) tiltButton.focus();
    event.stopPropagation();
  }, true);
  const orbit = el("button", { "data-control": "view.orbit", type: "button", class: "nav-button nav-orbit", title: "Drag to rotate and tilt the view",
    "aria-label": "Orbit view" }, "⤾");
  let orbitDrag = null, orbitMoved = false;
  orbit.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    orbitMoved = false;
    const view = orbitAnchor();
    if (!view) return;
    orbitDrag = { ...view, x: event.clientX, y: event.clientY };
    orbit.setPointerCapture(event.pointerId);
  });
  orbit.addEventListener("pointermove", (event) => {
    if (!orbitDrag) return;
    const dx = event.clientX - orbitDrag.x, dy = event.clientY - orbitDrag.y;
    if (!orbitMoved && Math.hypot(dx, dy) < 3) return;
    orbitMoved = true;
    orbitFrom(orbitDrag, dx * 0.45 * RAD, dy * 0.30 * RAD);
  });
  orbit.addEventListener("lostpointercapture", () => {
    orbitDrag = null;
    if (orbitMoved) earth.refineMap();
  });
  orbit.addEventListener("click", () => {
    if (orbitMoved) { orbitMoved = false; return; }
    const view = orbitAnchor();
    if (view) orbitFrom(view, 20 * RAD, 0);
  });
  orbit.addEventListener("keydown", (event) => {
    const delta = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[event.key];
    if (!delta) return;
    event.preventDefault();
    const view = orbitAnchor();
    if (view) orbitFrom(view, delta[0] * RAD, delta[1] * RAD);
  });
  let imageryBasemap = "esri";
  let streetBasemap = "dark";
  const map = el("button", { "data-control": "view.street-map", type: "button", class: "nav-button nav-view nav-map", title: "Switch between the street map and imagery",
    "aria-label": "Standard map", onclick: () => {
      onBasemap(isStreetBasemap(earth.basemapId) ? imageryBasemap : streetBasemap);
    } }, "Map");
  const labels = el("button", { "data-control": "view.labels", type: "button", class: "nav-button nav-view nav-labels", title: "Show or hide globe labels",
    "aria-label": "Map labels", "aria-pressed": String(earth.placeNames), onclick: () => onLabels(!earth.placeNames) }, "Labels");
  document.addEventListener("earth:labels", () => labels.setAttribute("aria-pressed", String(earth.placeNames)));
  // The Earth as it fills the view, and small as it looks from beyond the satellites.
  const circle = (radius) => {
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg"), shape = document.createElementNS(icon.namespaceURI, "circle");
    for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", width: 20, height: 20, fill: "none", stroke: "currentColor", "stroke-width": 1.7, "aria-hidden": "true" })) icon.setAttribute(key, value);
    for (const [key, value] of Object.entries({ cx: 12, cy: 12, r: radius })) shape.setAttribute(key, value);
    icon.append(shape);
    return icon;
  };
  const controls = el("div", { class: "nav-controls", role: "group", "aria-label": "Map controls" },
    compass, topDown, tilted, tiltButton, map, labels, orbit,
    el("button", { "data-control": "view.zoom-in", type: "button", class: "nav-button", title: "Zoom in", "aria-label": "Zoom in", onclick: zoomIn }, "+"),
    el("button", { "data-control": "view.zoom-out", type: "button", class: "nav-button", title: "Zoom out", "aria-label": "Zoom out", onclick: zoomOut }, "−"),
    el("button", { "data-control": "view.whole-earth", type: "button", class: "nav-button", title: "Whole Earth", "aria-label": "Whole Earth", onclick: wholeEarth }, circle(7.5)),
    el("button", { "data-control": "view.all-satellites", type: "button", class: "nav-button", title: "Out past the satellites: see every orbit at once", "aria-label": "Zoom out to see all satellites", onclick: wholeSky }, circle(3.5)), tiltPanel);
  // Keep the captions and accessible names alongside the compact icons.
  for (const [button, path] of [
    [tiltButton, "M3 18h18L18 6H6z M5 13h14 M12 6v12"],
    [labels, "M3 4h9l9 9-8 8-10-10z M8 8h.01"],
  ]) {
    button.setAttribute("aria-label", button.getAttribute("aria-label") || "Camera tilt");
    button.title = button.title || "Camera tilt";
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    const shape = document.createElementNS(icon.namespaceURI, "path");
    shape.setAttribute("d", path);
    icon.append(shape);
    button.replaceChildren(el("span", {}, button.textContent), icon);
  }
  document.body.append(controls);
  function updateControls() {
    compass.firstChild.style.transform = `rotate(${-90 - camera.heading / RAD}deg)`;
    const isFlat = flat();
    topDown.setAttribute("aria-pressed", String(isFlat));
    tilted.setAttribute("aria-pressed", String(!isFlat));
    const street = isStreetBasemap(earth.basemapId);
    if (street) streetBasemap = earth.basemapId;
    else imageryBasemap = earth.basemapId;
    map.setAttribute("aria-pressed", String(street));
    syncTilt();
  }
  updateControls();
  camera.changed.addEventListener(updateControls);
  camera.moveEnd.addEventListener(updateControls);
  document.addEventListener("earth:basemap", updateControls);
  camera.percentageChanged = Math.min(camera.percentageChanged, 0.01);

  // --- Routes ----------------------------------------------------------------------------------
  let route = null; // { source, data, from, to }
  let drive = null;

  async function geocode(text, hint) {
    const value = String(text ?? "").trim();
    if (!value || /^(here|my view|current view|this place|the view)$/i.test(value)) {
      if (!value && hint) return resolvePlace(api, "", hint);
      const { lon, lat } = earth.center();
      return { name: "The view centre", lat, lon };
    }
    return resolvePlace(api, value, hint);
  }

  const km = (a, b) => {
    const p1 = a.lat * RAD, p2 = b.lat * RAD, dl = (b.lon - a.lon) * RAD;
    return 6371 * Math.acos(Math.min(1, Math.sin(p1) * Math.sin(p2) + Math.cos(p1) * Math.cos(p2) * Math.cos(dl)));
  };

  /** Takes the route away. The answer draws it again without moving the camera; null when there was none. */
  function clearRoute() {
    const had = route;
    stopDrive();
    if (route?.source) viewer.dataSources.remove(route.source, true);
    route = null;
    paintSteps();
    return had && (() => drawRoute(had.from, had.to, had.data, had.mode, false));
  }

  function drawRoute(from, to, data, mode, go = true) {
    clearRoute();
    const source = new Cesium.CustomDataSource("route");
    const coordinates = data.geometry.coordinates;
    const flight = mode === "flight";
    const positions = flight
      ? coordinates.map(([lon, lat], i) => Cesium.Cartesian3.fromDegrees(lon, lat, 1000 * Math.min(1600, 40 + 0.16 * data.distance_km) * Math.sin(Math.PI * i / (coordinates.length - 1))))
      : Cesium.Cartesian3.fromDegreesArray(coordinates.flat());
    source.entities.add({
      polyline: {
        positions, width: flight ? 5 : 8, clampToGround: !flight, arcType: flight ? Cesium.ArcType.NONE : Cesium.ArcType.GEODESIC,
        material: new Cesium.PolylineGlowMaterialProperty({ glowPower: 0.25, taperPower: 1, color: Cesium.Color.fromCssColorString("#5fd8ff") }),
      },
    });
    for (const [point, label, colour] of [[from, "A", "#8ff0a4"], [to, "B", "#ff8a8a"]]) {
      source.entities.add({
        position: Cesium.Cartesian3.fromDegrees(point.lon, point.lat),
        point: { pixelSize: 14, color: Cesium.Color.fromCssColorString(colour), outlineColor: Cesium.Color.fromCssColorString("#03080d"), outlineWidth: 3, heightReference: Cesium.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: TO_HORIZON },
        label: {
          text: `${label} · ${point.name}`, font: "600 13px Avenir Next, system-ui, sans-serif", fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.fromCssColorString("#03080d"), outlineWidth: 3, style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cesium.Cartesian2(0, -22), heightReference: Cesium.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: TO_HORIZON,
        },
      });
    }
    viewer.dataSources.add(source);
    route = { source, data, from, to, mode, positions: coordinates };
    if (!go) { scene.requestRender(); paintSteps(); return; }
    const lons = coordinates.map((c) => c[0]), lats = coordinates.map((c) => c[1]);
    const pad = Math.max(0.004, (Math.max(...lats) - Math.min(...lats)) * 0.15);
    // Leave room on the left for the open panel so both ends of the route stay in sight.
    const panelShare = document.body.classList.contains("has-drawer") ? 0.75 : 0;
    const west = Math.min(...lons) - pad - (Math.max(...lons) - Math.min(...lons)) * panelShare;
    camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(west, Math.min(...lats) - pad, Math.max(...lons) + pad, Math.max(...lats) + pad), duration: 2.2 });
    earth.governor.burst(2500);
    paintSteps();
  }

  function greatCircle(from, to, n = 96) {
    const u = (p) => [Math.cos(p.lat * RAD) * Math.cos(p.lon * RAD), Math.cos(p.lat * RAD) * Math.sin(p.lon * RAD), Math.sin(p.lat * RAD)];
    const a = u(from), b = u(to);
    const w = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
    const out = [];
    for (let i = 0; i <= n; i++) {
      const f = i / n, s = Math.sin(w) || 1;
      const v = [0, 1, 2].map((k) => (Math.sin((1 - f) * w) * a[k] + Math.sin(f * w) * b[k]) / s);
      out.push([Math.atan2(v[1], v[0]) / RAD, Math.atan2(v[2], Math.hypot(v[0], v[1])) / RAD]);
    }
    return out;
  }

  async function navigate(fromText, toText, mode = "car", hints = {}) {
    status.textContent = "Finding the way…";
    try {
      const [from, to] = await Promise.all([geocode(fromText, hints.from), geocode(toText, hints.to)]);
      const distance = km(from, to);
      // Straight-line limits per mode, as the server's tools.ROUTE_LIMITS_KM: past them a flight arc says more.
      const limits = { car: 2500, bike: 600, foot: 150 };
      let effective = mode;
      if (mode !== "flight" && distance > limits[mode] * 0.9) effective = distance > limits.car * 0.9 ? "flight" : "car";
      let data;
      if (effective === "flight") {
        data = { geometry: { type: "LineString", coordinates: greatCircle(from, to) }, distance_km: Math.round(distance), duration_min: Math.round((distance / 820) * 60 + 30), steps: [], source: "Great-circle route" };
      } else {
        const query = `start_lat=${from.lat}&start_lon=${from.lon}&end_lat=${to.lat}&end_lon=${to.lon}`;
        data = await getJSON(`${api}/routes/${effective}?${query}`);
      }
      drawRoute(from, to, data, effective);
      const hours = data.duration_min >= 90 ? `${Math.floor(data.duration_min / 60)} h ${data.duration_min % 60} min` : `${data.duration_min} min`;
      const label = { car: "Drive", bike: "Cycle", foot: "Walk", flight: "Flight" }[effective];
      status.textContent = `${label}: ${Number(data.distance_km).toLocaleString()} km · about ${hours}${effective !== mode ? " (too far for the chosen mode)" : ""}.`;
      return routeSummary();
    } catch (error) {
      status.textContent = error.message;
      say(error.message);
      return null;
    }
  }

  function routeSummary() {
    if (!route) return null;
    const { from, to, data, mode } = route;
    return { from, to, mode, distance_km: data.distance_km, duration_min: data.duration_min, source: data.source };
  }

  // Fly the camera along the route like a drone over the road (or a plane along the arc).
  function startDrive() {
    if (!route) return;
    street.stop();
    stopDrive();
    const coords = route.positions;
    const flight = route.mode === "flight";
    const lengths = [0];
    for (let i = 1; i < coords.length; i++) lengths.push(lengths[i - 1] + km({ lon: coords[i - 1][0], lat: coords[i - 1][1] }, { lon: coords[i][0], lat: coords[i][1] }));
    const total = lengths.at(-1);
    const seconds = Math.max(25, Math.min(120, total * (flight ? 0.02 : 4)));
    const start = performance.now();
    const height = flight ? 9000 : 180;
    drive = { listener: null };
    earth.governor.hold("drive", 60);
    drive.listener = scene.preRender.addEventListener(() => {
      const t = Math.min(1, (performance.now() - start) / (seconds * 1000));
      const along = t * total;
      let i = lengths.findIndex((value) => value >= along);
      i = Math.max(1, i);
      const f = (along - lengths[i - 1]) / Math.max(1e-9, lengths[i] - lengths[i - 1]);
      const [lon0, lat0] = coords[i - 1], [lon1, lat1] = coords[i];
      const lon = lon0 + (lon1 - lon0) * f, lat = lat0 + (lat1 - lat0) * f;
      // Look ahead about a kilometre (or 80 km for a flight) for a steady heading.
      const ahead = coords[Math.min(coords.length - 1, lengths.findIndex((value) => value >= along + (flight ? 80 : 0.8)) === -1 ? coords.length - 1 : lengths.findIndex((value) => value >= along + (flight ? 80 : 0.8)))];
      const heading = Math.atan2((ahead[0] - lon) * Math.cos(lat * RAD), ahead[1] - lat);
      const arc = flight ? 1000 * Math.min(1600, 40 + 0.16 * total) * Math.sin(Math.PI * t) : 0;
      camera.lookAt(Cesium.Cartesian3.fromDegrees(lon, lat, arc), new Cesium.HeadingPitchRange(heading, (flight ? -25 : -28) * RAD, flight ? 60000 : height * 3.2));
      if (t >= 1) stopDrive();
    });
    paintSteps();
  }
  function stopDrive() {
    if (!drive) return;
    drive.listener?.();
    drive = null;
    earth.governor.release("drive");
    camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    paintSteps();
  }
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && drive) stopDrive(); });

  // --- Panel -----------------------------------------------------------------------------------
  const fromInput = el("input", { "data-control": "route.from", type: "search", placeholder: "From: a place, lat,lon, or blank for the view centre", maxlength: 120, "aria-label": "From" });
  const toInput = el("input", { "data-control": "route.to", type: "search", placeholder: "To: a place or lat,lon", maxlength: 120, "aria-label": "To", required: true });
  const modes = [["car", "Drive"], ["bike", "Cycle"], ["foot", "Walk"], ["flight", "Fly"]];
  let mode = "car";
  const modeGroup = el("div", { class: "segmented", role: "radiogroup", "aria-label": "Travel mode" },
    ...modes.map(([id, name]) => el("button", { "data-control": "route.mode", type: "button", role: "radio", "aria-checked": String(id === mode), class: id === mode ? "is-on" : "", "data-mode": id,
      onclick: () => { mode = id; for (const node of modeGroup.children) { const on = node.dataset.mode === id; node.classList.toggle("is-on", on); node.setAttribute("aria-checked", String(on)); } } }, name)));
  const status = el("p", { class: "nav-status", "aria-live": "polite" });
  const steps = el("ol", { class: "nav-steps" });
  const actions = el("div", { class: "nav-actions" });
  const form = el("form", { class: "nav-form", onsubmit: (event) => { event.preventDefault(); navigate(fromInput.value, toInput.value, mode); } },
    el("label", { class: "nav-field" }, el("span", { class: "nav-pin is-a" }, "A"), fromInput),
    el("button", { "data-control": "route.swap", type: "button", class: "nav-swap icon-button", title: "Swap", "aria-label": "Swap from and to", onclick: () => { [fromInput.value, toInput.value] = [toInput.value, fromInput.value]; } }, "⇅"),
    el("label", { class: "nav-field" }, el("span", { class: "nav-pin is-b" }, "B"), toInput),
    modeGroup,
    el("button", { "data-control": "route.show", type: "submit", class: "button is-primary" }, "Show the route"));
  const panel = el("div", { class: "nav-panel" }, form, status, actions, steps);

  function paintSteps() {
    actions.replaceChildren(...(route ? [
      el("button", { "data-control": "route.drive", type: "button", class: "button is-primary", onclick: () => (drive ? stopDrive() : startDrive()) }, drive ? "■ Stop" : route.mode === "flight" ? "✈ Fly the route" : "▶ Drive the route"),
      el("button", { "data-control": "route.clear", type: "button", class: "button", onclick: () => { clearRoute(); status.textContent = ""; } }, "Clear"),
    ] : []));
    const list = route?.data.steps ?? [];
    steps.replaceChildren(...list.slice(0, 80).map((item) => el("li", {},
      el("button", { "data-control": "route.step", type: "button", onclick: () => item.location && earth.flyTo({ lon: item.location[0], lat: item.location[1], range: 600, pitch: -45, heading: camera.heading / RAD }) },
        el("span", {}, item.text), el("small", {}, item.distance_m >= 1000 ? `${(item.distance_m / 1000).toFixed(1)} km` : `${item.distance_m} m`)))));
  }

  return {
    get routeSummary() { return routeSummary(); },
    set selected(provider) { selected = provider; },
    set focus(provider) { focus = provider; },
    panel, navigate, clearRoute, startDrive, stopDrive, zoomIn, zoomOut, warmFirstZoom, zoomBy: (factor) => queue(Math.log(factor), center()), wholeSky, wholeEarth, northUp, toggle3D,
    setRoute(from, to) { fromInput.value = from ?? ""; toInput.value = to ?? ""; },
  };
}
