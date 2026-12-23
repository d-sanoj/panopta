// Reuse the icons already drawn by each renderer. Never request data or create Cesium primitives for names.
import { Cesium } from "./scene.js";

export function featureTitle(feature) {
  const p = feature?.properties;
  return String(p?.title || p?.name || p?.callsign || p?.["ICAO address"] || p?.["NORAD ID"] || p?.MMSI || "").trim().slice(0, 80);
}

export function labelLimit(width, height, altitude) {
  // Release space for labels gradually instead of adding a row of names at once.
  const travel = Math.min(1, Math.max(0, Math.log2(Math.max(1, altitude) / 20000) / 9));
  const density = 36000 + 79000 * travel * travel * (3 - 2 * travel);
  return Math.min(24, Math.max(2, Math.floor(width * height / density)));
}

export function createFeatureLabels(earth, layers, selection, places) {
  const { scene, viewer } = earth;
  const horizon = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, viewer.camera.positionWC);
  const screen = new Cesium.Cartesian2();
  const sight = new Cesium.Cartesian3();
  const pool = [], anchors = [];
  let active = layers.active(), next = 0, lastRing, used = 0;
  layers.onChange(() => { active = layers.active(); next = 0; });

  function draw() {
    const ring = selection();
    if (!active.length && !ring && !used) return;
    const now = performance.now();
    if (now < next && lastRing === ring) {
      // Only reproject the small visible pool between collision passes.
      // This keeps every caption attached during wheel zooms and camera pans.
      horizon.cameraPosition = viewer.camera.positionWC;
      for (let i = 0; i < used; i++) {
        const icon = anchors[i];
        const pos = icon._clampedPosition ?? icon.position;
        const point = icon.show && horizon.isPointVisible(pos) &&
          Cesium.SceneTransforms.worldToWindowCoordinates(scene, pos, screen);
        if (point) positionLabel(pool[i], point.x, point.y, icon === ring?.billboard, icon);
        else pool[i].hidden = true;
      }
      return;
    }
    next = now + 80;
    lastRing = ring;
    used = 0;
    if (earth.placeNames) place(ring);
    anchors.length = used;
    for (let i = used; i < pool.length; i++) if (!pool[i].hidden) pool[i].hidden = true;
  }

  function positionLabel(node, x, y, selected, icon) {
    // Follow the marker through an aggregate fade without easing its screen position.
    const alpha = selected ? 1 : icon.color.alpha;
    if (node.markerAlpha !== alpha) {
      node.markerAlpha = alpha;
      node.style.opacity = String(alpha);
    }
    node.style.transform = `translate(${x}px, ${y - (selected ? 56 : 44)}px) translateX(-50%)`;
  }

  function place(ring) {
    const width = scene.canvas.clientWidth, height = scene.canvas.clientHeight;
    const camera = viewer.camera;
    horizon.cameraPosition = camera.positionWC;
    const limit = labelLimit(width, height, camera.positionCartographic.height);
    const boxes = [];
    for (const panel of document.querySelectorAll(".topbar,#camera-readout,.workspace-dock,.side-a,.statusbar,.nav-controls,#drawer,#connect,#panels > :not([hidden]),.side-a-menu")) {
      const b = panel.getBoundingClientRect();
      if (b.width) boxes.push([b.left, b.top, b.right, b.bottom]);
    }
    const names = [...places.boxes, ...(earth.bubbleNumbers ?? [])]; // place names and the counts on bubbles
    const seen = new Set();
    function add(icon, selected) {
      if (!icon?.show || !icon.id?.feature || !icon.scale || icon.color.alpha < 0.2) return;
      const pos = icon._clampedPosition ?? icon.position;
      const range = icon.distanceDisplayCondition;
      if (range) {
        const distance = Cesium.Cartesian3.distanceSquared(camera.positionWC, pos);
        if (distance < range.near ** 2 || distance > range.far ** 2) return;
      }
      if (Cesium.Cartesian3.dot(Cesium.Cartesian3.subtract(pos, camera.positionWC, sight), camera.directionWC) <= 0 ||
          !horizon.isPointVisible(pos)) return;
      const point = Cesium.SceneTransforms.worldToWindowCoordinates(scene, pos, screen);
      if (!point || point.y < 58 || point.y > height || point.x < 0 || point.x > width) return;
      const text = featureTitle(icon.id.feature);
      if (!text || seen.has(text)) return;
      const x = point.x, y = point.y;
      const half = Math.min(96, 14 + text.length * 5);
      if (x < half || x + half > width) return;
      const overlaps = ([l, t, r, b]) => x + half > l && x - half < r && y - 17 > t && y - 57 < b;
      if (boxes.some(overlaps) || (!selected && names.some(overlaps))) return;
      seen.add(text);
      boxes.push([x - half - 12, y - 70, x + half + 12, y + 12]);
      anchors[used] = icon;
      let node = pool[used++];
      if (!node) {
        node = document.createElement("span");
        places.container.append(node);
        pool.push(node);
      }
      if (node.hidden) node.hidden = false;
      if (node.textContent !== text) node.textContent = text;
      if (!node.className) node.className = "feature-label";
      node.classList.toggle("is-selected", selected);
      positionLabel(node, x, y, selected, icon);
    }
    if (ring && layers.state(ring.target.layer.id)?.selected) add(ring.billboard, true);
    // Interleave layers so a large constellation cannot take every label slot.
    const groups = [];
    for (const st of active) {
      const icons = layers.iconsOf(st.layer.id);
      // Keep native near-camera titles and value chips, which already sit above these points.
      const nativeReach = st.labels?.show && st.labels.length ? st.labels.get(0).distanceDisplayCondition?.far : 0;
      if (icons?.show && icons.length && camera.positionCartographic.height > nativeReach) groups.push(icons);
    }
    const rounds = Math.floor(800 / Math.max(1, groups.length));
    for (let i = 0; i < rounds && groups.length; i++) {
      for (let j = groups.length - 1; j >= 0; j--) {
        const icons = groups[j];
        if (i >= icons.length) { groups.splice(j, 1); continue; }
        add(icons.get(Math.floor(i * Math.max(1, icons.length / rounds))), false);
        if (used >= limit) return;
      }
    }
  }
  scene.postRender.addEventListener(draw);
}
