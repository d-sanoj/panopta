// Draws the count and average views of a point layer as nested bubbles (the grid and sizes are in
// stylemodel.js). Bubbles are camera-facing discs sized in metres, so zooming scales them on the GPU
// with no rebuild. When the view passes to the next step of the grid, each bubble splits into its
// own children, which glide out from it, or children glide back and merge into their parent. Only
// the bubbles around the view are made, and only when the step or the covered area changes.

import { Cesium } from "./scene.js";
import {
  BUBBLE, FAR_LIFT, LIFT_BELOW, bubbleLevel, bubbleParent, bubbleRadius, bubbleStep, bubbleTone, bubbleTree, countLabel,
  latOfTileY, rampAt, rampStops, squareMeters, tileX, tileY,
} from "./stylemodel.js";

const REDUCED_MOTION = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const DURATION = REDUCED_MOTION ? 0 : 420; // ms for a split or a merge
const MAX_BUBBLES = 6000; // the biggest in and around the view; the rest are too small to see
const MAX_ANIMATED = 2500; // with more bubbles than this on screen, a step changes at once instead of gliding
const MAX_LABELS = 250;
const LABEL_FROM = 15; // radius in pixels from which a bubble shows its count or average
const REGIONAL = 3.5e6; // camera height above which every bubble of the step is made
const CHECK_MS = 180; // how often a moving camera is checked for a new step or uncovered ground

// The disc: a soft glow outside, a lighter rim and a slightly translucent body, in white so each
// bubble tints it with its own colour. One texture for every bubble keeps the atlas tiny.
const DISC_ID = "panopta-bubble-disc";
const DISC = 128, BODY = 46; // texture size and the body's radius within it
const SPAN = DISC / (2 * BODY); // texture width per body diameter
let disc = null;
function discImage() {
  if (disc) return disc;
  const node = document.createElement("canvas");
  node.width = node.height = DISC;
  const g = node.getContext("2d"), c = DISC / 2;
  const glow = g.createRadialGradient(c, c, BODY - 6, c, c, c);
  glow.addColorStop(0, "rgba(255,255,255,0.42)");
  glow.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, DISC, DISC);
  g.globalCompositeOperation = "destination-out";
  g.beginPath(); g.arc(c, c, BODY, 0, Math.PI * 2); g.fill();
  g.globalCompositeOperation = "source-over";
  g.fillStyle = "rgba(214,214,214,0.82)";
  g.beginPath(); g.arc(c, c, BODY, 0, Math.PI * 2); g.fill();
  g.lineWidth = 3;
  g.strokeStyle = "rgba(255,255,255,0.95)";
  g.beginPath(); g.arc(c, c, BODY - 1.5, 0, Math.PI * 2); g.stroke();
  return (disc = node);
}

const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const lerp = (a, b, t) => a + (b - a) * t;

export function createBubbles(earth, { viewRect }) {
  const { viewer, scene } = earth;
  const live = new Set(); // aggregates drawn as bubbles
  const scratchCarto = new Cesium.Cartographic();
  const scratchPosition = new Cesium.Cartesian3();
  const scratchColor = new Cesium.Color();
  let lastCheck = 0;

  // Ground metres per pixel at the middle of the screen, and the latitude there (roughly).
  function cameraScale() {
    const camera = viewer.camera, carto = camera.positionCartographic;
    const slant = Math.max(0.35, Math.sin(-camera.pitch));
    const distance = Math.max(1, carto.height) / slant;
    const fovy = camera.frustum.fovy ?? 1;
    const pixels = Math.max(1, scene.canvas.clientHeight || scene.canvas.height);
    return { metersPerPixel: (distance * 2 * Math.tan(fovy / 2)) / pixels, lat: Cesium.Math.toDegrees(carto.latitude), height: carto.height };
  }

  // The squares (0..1 Web Mercator) worth making bubbles for: everything from high up, else the view and a margin.
  function coverage(height, pad) {
    if (height > REGIONAL) return { world: true };
    const rect = viewRect(pad);
    if (rect.west <= -180 && rect.east >= 180 && rect.south <= -85 && rect.north >= 85) return { world: true };
    return { x0: tileX(rect.west), x1: tileX(rect.east), y0: tileY(rect.north), y1: tileY(rect.south) };
  }
  const covers = (outer, inner) => outer.world || (!inner.world && inner.x0 >= outer.x0 && inner.x1 <= outer.x1 && inner.y0 >= outer.y0 && inner.y1 <= outer.y1);

  function colourOf(agg, cell, lv) {
    return rampAt(agg.stops, bubbleTone(cell, lv.ref, agg.average ? agg.plan : null));
  }

  // One bubble's look and place: lon, lat, height, diameter (m, with the glow), colour, label radius.
  function shape(agg, cell, lv, lifted) {
    const lon = cell.x * 360 - 180, lat = latOfTileY(cell.y);
    const radius = bubbleRadius(cell.weight, lv.ref);
    const diameter = 2 * (radius / BUBBLE.target) * squareMeters(lv.level, lat) * SPAN;
    let height = FAR_LIFT;
    if (!lifted) {
      Cesium.Cartographic.fromDegrees(lon, lat, 0, scratchCarto);
      height = scene.globe.getHeight(scratchCarto) ?? 0;
    }
    return { lon, lat, height, diameter, color: colourOf(agg, cell, lv), radius };
  }

  // What a click on a bubble opens: the point itself, or the cluster card that flies to its points.
  function idOf(agg, cell) {
    const layerId = agg.st.layer.id;
    if (cell.n === 1) return { layerId, feature: agg.points[cell.first] };
    return {
      kind: "cluster", layerId, count: cell.n, mean: agg.average ? cell.mean : null, samples: agg.average ? cell.m : cell.n,
      at: [cell.x * 360 - 180, latOfTileY(cell.y)],
      west: cell.x0 * 360 - 180, east: cell.x1 * 360 - 180, south: latOfTileY(cell.y1), north: latOfTileY(cell.y0),
    };
  }

  function place(billboard, lon, lat, height, diameter, rgb, alpha) {
    billboard.position = Cesium.Cartesian3.fromDegrees(lon, lat, height, undefined, scratchPosition);
    billboard.width = diameter; billboard.height = diameter;
    scratchColor.red = rgb[0] / 255; scratchColor.green = rgb[1] / 255; scratchColor.blue = rgb[2] / 255; scratchColor.alpha = alpha;
    billboard.color = scratchColor;
  }

  function labelText(agg, cell) {
    if (!agg.average) return countLabel(cell.n);
    const plan = agg.plan, decimals = Math.min(plan?.decimals ?? 1, Math.abs(cell.mean) >= 100 ? 0 : 2);
    const value = cell.mean.toFixed(decimals);
    const unit = plan?.unit ?? "";
    return unit === "°C" || unit === "°F" ? `${value}°` : unit && unit.length <= 2 ? `${value}${unit}` : value;
  }

  function addLabels(agg) {
    agg.labels.removeAll();
    const opacity = agg.st.opacity ?? 1;
    let made = 0;
    for (const item of agg.shown) {
      if (item.radius < LABEL_FROM) continue; // shown is biggest first, but radii have a floor, so keep scanning
      const [r, g, b] = item.end.color;
      const light = (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.55;
      agg.labels.add({
        position: Cesium.Cartesian3.fromDegrees(item.end.lon, item.end.lat, item.end.height),
        text: labelText(agg, item.cell),
        font: `650 ${item.radius >= 24 ? 14 : 12}px Avenir Next, system-ui, sans-serif`,
        fillColor: (light ? Cesium.Color.fromBytes(6, 14, 24) : Cesium.Color.WHITE).withAlpha(0.95 * opacity),
        horizontalOrigin: Cesium.HorizontalOrigin.CENTER, verticalOrigin: Cesium.VerticalOrigin.CENTER,
        eyeOffset: new Cesium.Cartesian3(0, 0, -item.end.diameter * 0.12),
        disableDepthTestDistance: 3e5, id: item.billboard.id,
      });
      if (++made >= MAX_LABELS) break;
    }
  }

  /**
   * Makes the bubbles of step `level` around the view. With `animate`, after a change of step, they
   * split out of, or merge into, the bubbles that were there.
   */
  function build(agg, level, animate) {
    const { height } = cameraScale();
    const lifted = height > LIFT_BELOW;
    const cover = coverage(height, 0.6);
    const lv = bubbleLevel(agg.tree, level, cover);
    const before = agg.shown, beforeLevel = agg.level;
    finish(agg);
    // The bubbles on screen move to the spare collection and leave through the animation; the spare's
    // old contents go, and it becomes the collection for the new step.
    const spare = agg.leaving;
    agg.leaving = agg.current; agg.current = spare;
    agg.current.removeAll();
    agg.labels.removeAll();
    const opacity = agg.st.opacity ?? 1;
    const disc = discImage();
    const shown = [];
    for (const cell of lv.cells) {
      const end = shape(agg, cell, lv, lifted);
      const billboard = agg.current.add({ sizeInMeters: true, disableDepthTestDistance: 3e5, id: idOf(agg, cell) });
      billboard.setImage(DISC_ID, disc);
      shown.push({ cell, billboard, end, radius: end.radius });
      if (shown.length >= MAX_BUBBLES) break;
    }
    agg.shown = shown; agg.level = level; agg.cover = cover; agg.lifted = lifted;

    const motion = animate && DURATION && before?.length && beforeLevel !== level && shown.length + before.length <= MAX_ANIMATED;
    if (!motion) {
      agg.leaving.removeAll();
      for (const item of shown) place(item.billboard, item.end.lon, item.end.lat, item.end.height, item.end.diameter, item.end.color, opacity);
      addLabels(agg);
      scene.requestRender();
      return;
    }
    // Pair every moving bubble with where it comes from (a split) or goes to (a merge).
    const split = level > beforeLevel;
    const coarse = split ? bubbleLevel(agg.tree, beforeLevel, cover) : lv;
    const fineLevel = split ? level : beforeLevel;
    const at = new Map(); // coarse square → its bubble's place, from the bubbles that were (split) or will be (merge)
    for (const item of split ? before : shown) at.set(item.cell.ix * coarse.size + item.cell.iy, item.end);
    const moves = [];
    for (const item of split ? shown : before) {
      const parent = bubbleParent(item.cell, fineLevel, coarse);
      const home = parent && (at.get(parent.ix * coarse.size + parent.iy) ?? shape(agg, parent, coarse, lifted));
      const share = parent ? Math.sqrt(item.cell.weight / parent.weight) : 1;
      moves.push({ item, home, share });
    }
    agg.motion = { split, moves, before, t0: performance.now(), opacity };
    step(agg, agg.motion.t0);
  }

  // One frame of a split or merge. Children travel between their parent's place (sharing its area)
  // and their own; parents fade out early in a split and fade in late in a merge.
  function step(agg, now) {
    const motion = agg.motion;
    const t = clamp01((now - motion.t0) / DURATION), e = ease(t);
    const { split, opacity } = motion;
    const away = split ? clamp01(1 - e * 2.2) : clamp01((e - 0.55) / 0.45); // the parents' alpha
    const kids = split ? clamp01(0.25 + e * 1.5) : clamp01(1 - (e - 0.55) / 0.45);
    const out = split ? e : 1 - e; // 0 = inside the parent, 1 = in its own place
    for (const { item, home, share } of motion.moves) {
      const end = item.end;
      if (!home) { place(item.billboard, end.lon, end.lat, end.height, end.diameter, end.color, kids * opacity); continue; }
      const color = [lerp(home.color[0], end.color[0], out), lerp(home.color[1], end.color[1], out), lerp(home.color[2], end.color[2], out)];
      place(item.billboard, lerp(home.lon, end.lon, out), lerp(home.lat, end.lat, out), lerp(home.height, end.height, out),
        lerp(home.diameter * share, end.diameter, out), color, kids * opacity);
    }
    for (const item of split ? motion.before : agg.shown) {
      const end = item.end;
      place(item.billboard, end.lon, end.lat, end.height, end.diameter, end.color, away * opacity);
    }
    if (t >= 1) finish(agg);
    scene.requestRender();
  }

  // Ends a split or merge at once: only the new step's bubbles remain, in place, with their labels.
  function finish(agg) {
    const motion = agg.motion;
    if (!motion) return;
    agg.motion = null;
    agg.leaving.removeAll();
    for (const item of agg.shown) place(item.billboard, item.end.lon, item.end.lat, item.end.height, item.end.diameter, item.end.color, motion.opacity);
    addLabels(agg);
  }

  // Every frame: move any split or merge on. While the camera moves (a few times a second), take the
  // next step when the zoom asks for it and make bubbles for ground that has come into view.
  scene.preRender.addEventListener(() => {
    if (!live.size) return;
    const now = performance.now();
    for (const agg of live) if (agg.motion) step(agg, now);
    if (now - lastCheck < CHECK_MS) return;
    lastCheck = now;
    const { metersPerPixel, lat, height } = cameraScale();
    for (const agg of live) {
      const level = bubbleStep(metersPerPixel, lat, agg.level);
      if (level !== agg.level) { build(agg, level, true); continue; }
      if ((height > LIFT_BELOW) !== agg.lifted) { build(agg, level, false); continue; }
      if (!agg.cover.world && !covers(agg.cover, coverage(height, 0))) build(agg, level, false);
    }
  });

  return {
    /** Starts drawing an aggregate (rows, points, plan, tint, style already set) as bubbles. */
    start(st, agg) {
      agg.bubbles = true;
      agg.st = st;
      agg.average = agg.style === "hexvalue";
      agg.tree = bubbleTree(agg.rows, agg.average);
      agg.stops = rampStops(agg.average ? agg.plan.ramp : "heat", agg.tint);
      agg.current = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
      agg.leaving = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
      agg.labels = scene.primitives.add(new Cesium.LabelCollection({ scene }));
      agg.shown = []; agg.level = 0; agg.motion = null;
      live.add(agg);
      const { metersPerPixel, lat } = cameraScale();
      build(agg, bubbleStep(metersPerPixel, lat), false);
    },
    /** The camera settled: catch up with its step, cover the view, and seat close bubbles on the terrain. */
    settle(agg) {
      if (!live.has(agg)) return;
      const { metersPerPixel, lat, height } = cameraScale();
      const level = bubbleStep(metersPerPixel, lat, agg.level);
      if (level !== agg.level) return build(agg, level, true);
      if ((height > LIFT_BELOW) !== agg.lifted || !covers(agg.cover, coverage(height, 0))) return build(agg, level, false);
      if (agg.lifted || agg.motion) return;
      // Terrain loads after the bubbles are made: lift any that were placed on ground not yet there.
      let moved = 0;
      for (const item of agg.shown) {
        Cesium.Cartographic.fromDegrees(item.end.lon, item.end.lat, 0, scratchCarto);
        const ground = scene.globe.getHeight(scratchCarto);
        if (ground === undefined || Math.abs(ground - item.end.height) < 1) continue;
        item.end.height = ground;
        item.billboard.position = Cesium.Cartesian3.fromDegrees(item.end.lon, item.end.lat, ground, undefined, scratchPosition);
        moved++;
      }
      if (moved) { addLabels(agg); scene.requestRender(); }
    },
    stop(agg) {
      if (!agg.bubbles) return;
      live.delete(agg);
      agg.motion = null;
      for (const collection of [agg.current, agg.leaving, agg.labels]) if (collection) scene.primitives.remove(collection);
      agg.current = agg.leaving = agg.labels = null;
      agg.shown = [];
      scene.requestRender();
    },
  };
}
