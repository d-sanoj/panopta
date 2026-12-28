// Draws the clusters, count and average views of a point layer as nested bubbles (the grid and sizes
// are in stylemodel.js). Bubbles are camera-facing discs sized in metres, so zooming scales them on the GPU
// with no rebuild. When the view passes to the next step of the grid, each bubble splits into its
// own children, which glide out from it, or children glide back and merge into their parent. Only
// the bubbles around the view are made, and only when the step or the covered area changes.
// Clusters take the layer's colour, always show their count, and leave single points as their icons.

import { Cesium } from "./scene.js";
import * as icons from "./icons.js";
import { featureKind, glyphFor, hasKinds } from "./glyphmap.js";
import { northAt } from "./farside.js";
import { headingOf, pointTint } from "./layermodel.js";
import { kindColor } from "./palette.js";
import {
  BUBBLE, FAR_LIFT, LIFT_BELOW, bubbleJoin, bubbleLevel, bubbleMeters, bubbleParent, bubblePoints, bubbleRadius, bubbleSeats, bubbleStep, bubbleTone, bubbleTree, countLabel,
  countRadius, hexToRgb, latOfTileY, mainKind, rampAt, rampStops, tileX, tileY,
} from "./stylemodel.js";

const REDUCED_MOTION = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const DURATION = REDUCED_MOTION ? 0 : 420; // ms for a split or a merge
const MAX_BUBBLES = 6000; // the biggest in and around the view; the rest are too small to see
const MAX_ANIMATED = 2500; // with more bubbles than this on screen, a step changes at once instead of gliding
const MAX_LABELS = 250;
const MAX_COUNTS = 2000; // clusters all show their count, so they get more labels
const LABEL_FROM = 15; // radius in pixels from which a bubble shows its count or average
const REGIONAL = 3.5e6; // camera height above which every bubble of the step is made
const WHOLE = 30000; // layers up to this many points join their bubbles for the whole world at once
const TIDY_MS = 70; // how often numbers are checked for room while the camera moves
const SHARP = 1.6; // numbers are painted this much larger than drawn, so they stay crisp when zoomed
const DOT = 5; // radius in pixels of a bubble that has no room beside another layer's
const ICON_ROOM = 8; // radius in pixels an icon needs
const CHECK_MS = 180; // how often a moving camera is checked for a new step or uncovered ground

// One disc picture for every bubble keeps the atlas tiny; each bubble tints it with its own colour.
const DISC_ID = "panopta-bubble-disc";
const DISC = 128;
let disc = null;
function discImage() {
  if (disc) return disc;
  const node = document.createElement("canvas");
  node.width = node.height = DISC;
  icons.drawDisc(node.getContext("2d"), DISC);
  return (disc = node);
}
// Cesium stops a billboard's width, but not its height, at 65,536, so a wider bubble sized in metres
// came out as an upright oval. Every bubble keeps this small size and grows by its scale instead.
const UNIT = 64;

const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const lerp = (a, b, t) => a + (b - a) * t;

export function createBubbles(earth, { viewRect }) {
  const { viewer, scene } = earth;
  const live = new Set(); // aggregates drawn as bubbles
  const scratchCarto = new Cesium.Cartographic();
  const scratchPosition = new Cesium.Cartesian3();
  const scratchColor = new Cesium.Color();
  const scratchFacing = new Cesium.Cartesian3(), scratchNormal = new Cesium.Cartesian3(), scratchWindow = new Cesium.Cartesian2();
  const lastView = new Cesium.Matrix4();
  let lastCheck = 0, lastTidy = 0, untidy = false, unseated = false;
  earth.bubbleNumbers = []; // the screen boxes of the numbers, which place names keep clear of (labels.js)

  // Ground metres per pixel at the middle of the screen (roughly), and the camera's height.
  function cameraScale() {
    const camera = viewer.camera, carto = camera.positionCartographic;
    const slant = Math.max(0.35, Math.sin(-camera.pitch));
    const distance = Math.max(1, carto.height) / slant;
    const fovy = camera.frustum.fovy ?? 1;
    const pixels = Math.max(1, scene.canvas.clientHeight || scene.canvas.height);
    return { metersPerPixel: (distance * 2 * Math.tan(fovy / 2)) / pixels, height: carto.height };
  }

  // The squares (0..1 Web Mercator) worth making bubbles for: everything from high up, else the view and a margin.
  function coverage(height, pad) {
    if (height > REGIONAL) return { world: true };
    const rect = viewRect(pad);
    if (rect.west <= -180 && rect.east >= 180 && rect.south <= -85 && rect.north >= 85) return { world: true };
    return { x0: tileX(rect.west), x1: tileX(rect.east), y0: tileY(rect.north), y1: tileY(rect.south) };
  }
  const covers = (outer, inner) => outer.world || (!inner.world && inner.x0 >= outer.x0 && inner.x1 <= outer.x1 && inner.y0 >= outer.y0 && inner.y1 <= outer.y1);

  const radiusIn = (agg, cell, ref) => bubbleRadius(cell.weight, ref, agg.cluster ? countRadius(countLabel(cell.n)) : undefined);

  // The bubbles of a step around the view, with those that would touch joined. All but the biggest layers
  // are joined for the whole world, so what is in view never decides which bubbles join.
  function levelOf(agg, level, cover) {
    const { tree } = agg;
    if (cover.world || tree.length <= WHOLE) {
      const lv = tree.joined[level] ??= bubbleJoin(bubbleLevel(tree, level), (cell) => radiusIn(agg, cell, tree.refs[level]));
      if (cover.world) return lv;
      const { size } = lv;
      const x0 = Math.floor(cover.x0 * size) / size, x1 = Math.ceil(cover.x1 * size) / size;
      const y0 = Math.floor(cover.y0 * size) / size, y1 = Math.ceil(cover.y1 * size) / size;
      return { ...lv, cells: lv.cells.filter((cell) => cell.x >= x0 && cell.x <= x1 && cell.y >= y0 && cell.y <= y1) };
    }
    const lv = bubbleLevel(tree, level, cover);
    return bubbleJoin(lv, (cell) => radiusIn(agg, cell, lv.ref));
  }

  // The kind of the point in one row (its fuel, hazard, ...), read once per row, or null.
  function kindAt(agg, row) {
    if (!agg.kinds) return null;
    if (agg.kinds[row] === undefined) {
      const { properties, geometry } = agg.points[row];
      agg.kinds[row] = featureKind(agg.st.layer.id, properties, geometry.coordinates[1]);
    }
    return agg.kinds[row];
  }

  // A cluster takes the colour of the kind most of its points share, so a field of wind farms reads as
  // wind before it is opened, or else the layer's own colour.
  function clusterColour(agg, cell) {
    if (!agg.kinds) return agg.rgb;
    if (!cell.rgb) {
      const tally = new Map(), { order, index } = agg.tree;
      for (const [start, end] of cell.parts ?? [[cell.start, cell.end]]) for (let i = start; i < end; i++) {
        const glyph = kindAt(agg, index[order[i]])?.glyph ?? null;
        tally.set(glyph, (tally.get(glyph) ?? 0) + 1);
      }
      cell.rgb = hexToRgb(kindColor(mainKind(tally, cell.n), agg.tint));
    }
    return cell.rgb;
  }

  function colourOf(agg, cell, lv) {
    if (agg.cluster) return clusterColour(agg, cell);
    return rampAt(agg.stops, bubbleTone(cell, lv.ref, agg.average ? agg.plan : null));
  }

  // One bubble's look and place: lon, lat, height, diameter (m, with the glow), colour, label radius.
  function shape(agg, cell, lv, lifted) {
    const lon = cell.x * 360 - 180, lat = latOfTileY(cell.y);
    const radius = radiusIn(agg, cell, lv.ref);
    const diameter = 2 * radius * bubbleMeters(lv.level) * icons.DISC_SPAN;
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
    const alone = cell.n === 1 && agg.points[cell.first];
    if (alone && !alone.far) return { layerId, feature: alone };
    return {
      kind: "cluster", layerId, count: cell.n, alone: Boolean(alone), mean: agg.average ? cell.mean : null, samples: agg.average ? cell.m : cell.n,
      at: [cell.x * 360 - 180, latOfTileY(cell.y)],
      // Over the date line, west comes out greater than east, as Cesium writes such a rectangle.
      west: (cell.x0 < 0 ? cell.x0 + 1 : cell.x0) * 360 - 180, east: (cell.x1 > 1 ? cell.x1 - 1 : cell.x1) * 360 - 180, south: latOfTileY(cell.y1), north: latOfTileY(cell.y0),
    };
  }

  function place(item, lon, lat, height, diameter, rgb, solid) {
    const { billboard, icon } = item, alpha = solid * (item.fade ?? 1);
    billboard.show = alpha > 0.02;
    billboard.position = Cesium.Cartesian3.fromDegrees(lon, lat, height, undefined, scratchPosition);
    if (icon) { billboard.color = Cesium.Color.WHITE.withAlpha(alpha, scratchColor); return; }
    billboard.scale = diameter / UNIT;
    scratchColor.red = rgb[0] / 255; scratchColor.green = rgb[1] / 255; scratchColor.blue = rgb[2] / 255; scratchColor.alpha = alpha;
    billboard.color = scratchColor;
  }

  // Seen from afar, a disc faces the camera while the globe curves away under it, so the globe cut slices
  // out of the big ones. There the depth test is off, and fadeOf hides what is behind the globe instead.
  const onTop = (lifted) => (lifted ? Number.POSITIVE_INFINITY : 3e5);

  function addBubble(agg, cell, lifted) {
    const billboard = agg.current.add({ sizeInMeters: true, width: UNIT, height: UNIT, disableDepthTestDistance: onTop(lifted), id: idOf(agg, cell) });
    billboard.setImage(DISC_ID, discImage());
    return billboard;
  }

  // A single point of a clustered layer: the same icon the marker view gives it.
  function addIcon(agg, cell, lifted) {
    const kind = kindAt(agg, cell.first), glyph = kind?.glyph ?? agg.glyph;
    const color = pointTint(agg.points[cell.first].properties, kindColor(kind?.glyph, agg.tint));
    // Things that move turn to their course, as in the marker view.
    const heading = agg.st.layer.clusters ? headingOf(agg.points[cell.first].properties) : null;
    const image = heading === null ? icons.glyph(glyph, color, 22) : icons.arrow(color);
    return agg.icons.add({
      ...(heading === null ? {} : { rotation: -Cesium.Math.toRadians(heading),
        alignedAxis: northAt(Cesium.Cartesian3.fromDegrees(cell.x * 360 - 180, latOfTileY(cell.y))) }),
      image, width: image.width / 2, height: image.height / 2, disableDepthTestDistance: onTop(lifted), id: idOf(agg, cell),
      scaleByDistance: new Cesium.NearFarScalar(2e3, 1.1, 2e7, 0.45),
    });
  }

  function labelText(agg, cell) {
    if (!agg.average) return countLabel(cell.n);
    const plan = agg.plan, decimals = Math.min(plan?.decimals ?? 1, Math.abs(cell.mean) >= 100 ? 0 : 2);
    const value = cell.mean.toFixed(decimals);
    const unit = plan?.unit ?? "";
    return unit === "°C" || unit === "°F" ? `${value}°` : unit && unit.length <= 2 ? `${value}${unit}` : value;
  }

  function clearLabels(agg) {
    for (const text of agg.labels) agg.current.remove(text);
    agg.labels = [];
  }

  // The numbers go in the bubbles' own collection, after them. In a collection of their own Cesium
  // would sort the two by distance, and at some zooms draw the discs over their numbers.
  function addLabels(agg) {
    clearLabels(agg);
    const opacity = agg.st.opacity ?? 1;
    let made = 0;
    for (const item of agg.shown) {
      item.label = null;
      if (item.icon || item.tight || (!agg.cluster && item.radius < LABEL_FROM)) continue; // shown is biggest first, but radii have a floor, so keep scanning
      const [r, g, b] = item.end.color;
      const light = (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.55;
      const image = icons.caption(labelText(agg, item.cell), light ? "#060e18" : "#ffffff", (item.radius >= 24 ? 14 : 12) * SHARP);
      // The number is sized on the ground like its disc, and shrunk to fit it, so it never hangs out.
      const width = image.width / 2, fit = Math.min(1, (1.76 * item.radius * SHARP) / width) / SHARP;
      item.text = { w: width * fit, h: (image.height / 2) * fit };
      agg.labels.push(item.label = agg.current.add({
        image, width, height: image.height / 2, sizeInMeters: true, scale: fit * bubbleMeters(agg.level), show: false,
        position: Cesium.Cartesian3.fromDegrees(item.end.lon, item.end.lat, item.end.height),
        // Just short of solid: Cesium draws solid pixels before see-through ones, so before the disc.
        color: Cesium.Color.WHITE.withAlpha(0.97 * opacity),
        eyeOffset: new Cesium.Cartesian3(0, 0, -item.end.diameter * 0.12),
        disableDepthTestDistance: onTop(agg.lifted), id: item.billboard.id,
      }));
      if (++made >= (agg.cluster ? MAX_COUNTS : MAX_LABELS)) break;
    }
    untidy = true;
  }

  // How squarely a bubble faces the camera: 1 from straight above, 0 on the edge of the globe.
  function facing(position, eye) {
    Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(eye, position, scratchFacing), scratchFacing);
    return Cesium.Cartesian3.dot(scratchFacing, Cesium.Cartesian3.normalize(position, scratchNormal));
  }

  // Bubbles of different layers in the same place: the smaller ones step aside (bubbleSeats).
  function seat() {
    const all = [];
    for (const agg of live) for (const item of agg.shown) if (!item.icon || agg.lifted) all.push({ agg, item });
    const seats = live.size > 1 ? bubbleSeats(all.map(({ agg, item }) => ({ lon: item.own.lon, lat: item.own.lat,
      r: (item.icon ? ICON_ROOM : item.radius) * bubbleMeters(agg.level) })), DOT * bubbleMeters(Math.max(...[...live].map((agg) => agg.level)))) : null;
    const changed = new Set();
    all.forEach(({ agg, item }, i) => {
      const { end, own } = item, { lon, lat, tight } = seats?.[i] ?? { lon: own.lon, lat: own.lat, tight: false };
      if (end.lon === lon && end.lat === lat && item.tight === tight) return;
      end.lon = lon; end.lat = lat; item.tight = tight;
      end.diameter = tight ? Math.min(own.diameter, 2 * DOT * bubbleMeters(agg.level) * icons.DISC_SPAN) : own.diameter;
      if (!agg.motion) { place(item, lon, lat, end.height, end.diameter, end.color, agg.st.opacity ?? 1); changed.add(agg); }
    });
    for (const agg of changed) addLabels(agg);
  }

  // From afar the globe's edge squeezes many bubbles into a thin rim, so they fade out as they near it.
  function fadeOf(position, lifted) {
    if (!lifted) return 1;
    const t = clamp01((facing(position, viewer.camera.positionWC) - 0.1) / 0.2);
    return t * t * (3 - 2 * t);
  }

  // Fades the bubbles at the edge of the globe and shows each number only where it has room, biggest
  // bubble first, over all layers together: two layers can have a bubble in the same place.
  function tidy() {
    const { camera } = viewer, eye = camera.positionWC;
    const canvas = scene.canvas, perMeter = canvas.clientHeight / (2 * Math.tan((camera.frustum.fovy ?? 1) / 2));
    const waiting = [];
    for (const agg of live) {
      if (agg.motion) continue;
      const opacity = agg.st.opacity ?? 1, metres = bubbleMeters(agg.level);
      for (const item of agg.shown) {
        const { billboard, end } = item, was = item.fade ?? 1, fade = fadeOf(billboard.position, agg.lifted);
        if (fade !== was && (Math.abs(fade - was) > 0.03 || fade === 0 || fade === 1)) {
          item.fade = fade;
          place(item, end.lon, end.lat, end.height, end.diameter, end.color, opacity);
        }
        if (item.icon || item.tight || fade < 0.5) { if (item.label) item.label.show = false; continue; }
        const at = Cesium.SceneTransforms.worldToWindowCoordinates(scene, billboard.position, scratchWindow);
        const size = (perMeter * metres) / Cesium.Cartesian3.distance(eye, billboard.position);
        const r = item.radius * size;
        if (!at || at.x < -r || at.y < -r || at.x > canvas.clientWidth + r || at.y > canvas.clientHeight + r) { if (item.label) item.label.show = false; continue; }
        waiting.push({ item, agg, x: at.x, y: at.y, r, size });
      }
    }
    waiting.sort((a, b) => b.item.radius - a.item.radius || b.item.cell.n - a.item.cell.n);
    const cell = 96, near = new Map(), boxes = [];
    for (const one of waiting) {
      const { item, x, y, size } = one, { label, text } = item;
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
      if (label) {
        // A number on show gives way a little later than a hidden one comes back, so none flickers.
        const slack = label.show ? 1.5 : -1;
        const w = (text.w * size) / 2, h = (text.h * size) / 2 * 0.75;
        let free = text.h * size > 8;
        for (let i = cx - 1; free && i <= cx + 1; i++) for (let j = cy - 1; free && j <= cy + 1; j++) for (const other of near.get(`${i},${j}`) ?? []) {
          const dx = Math.abs(other.x - x), dy = Math.abs(other.y - y);
          if ((other.w && dx < other.w + w - slack && dy < other.h + h - slack) 
              || Math.hypot(Math.max(0, dx - w), Math.max(0, dy - h)) < other.r * 0.6 - slack) { free = false; break; }
        }
        label.show = free;
        if (free) { one.w = w; one.h = h; boxes.push([x - w - 2, y - h - 2, x + w + 2, y + h + 2]); }
      }
      const key = `${cx},${cy}`;
      if (near.has(key)) near.get(key).push(one); else near.set(key, [one]);
    }
    const mark = boxes.map((box) => Math.round(box[0]) * 4096 + Math.round(box[1])).join();
    if (mark === earth.bubbleNumbers.mark) return;
    earth.bubbleNumbers = Object.assign(boxes, { mark });
    earth.labels?.refresh(); // the names were placed around the old numbers
  }

  /**
   * Makes the bubbles of step `level` around the view. With `animate`, after a change of step, they
   * split out of, or merge into, the bubbles that were there.
   */
  function build(agg, level, animate) {
    const { height } = cameraScale();
    const lifted = height > LIFT_BELOW;
    const cover = coverage(height, 0.6);
    const lv = levelOf(agg, level, cover);
    const before = agg.shown, beforeLevel = agg.level, beforeLoose = agg.loose;
    finish(agg);
    clearLabels(agg);
    // The bubbles on screen move to the spare collection and leave through the animation; the spare's
    // old contents go, and it becomes the collection for the new step.
    const spare = agg.leaving;
    agg.leaving = agg.current; agg.current = spare;
    agg.current.removeAll();
    if (agg.cluster) {
      [agg.icons, agg.leavingIcons] = [agg.leavingIcons, agg.icons];
      agg.icons.removeAll();
    }
    const opacity = agg.st.opacity ?? 1;
    // Clusters of this many points or fewer show their icons: only lone points from afar, a few up close.
    const loose = !agg.cluster ? 0 : lifted ? 1 : BUBBLE.loose;
    const shown = [];
    for (const cell of lv.cells) {
      if (shown.length >= MAX_BUBBLES) break;
      const icon = cell.n <= loose;
      for (const part of icon ? bubblePoints(agg.tree, cell) : [cell]) {
        const end = shape(agg, part, lv, lifted);
        Cesium.Cartesian3.fromDegrees(end.lon, end.lat, end.height, undefined, scratchPosition);
        shown.push({ cell: part, icon, billboard: icon ? addIcon(agg, part, lifted) : addBubble(agg, part, lifted), end, radius: end.radius,
          own: { lon: end.lon, lat: end.lat, diameter: end.diameter }, tight: false, fade: fadeOf(scratchPosition, lifted) });
      }
    }
    agg.shown = shown; agg.loose = loose; agg.level = level; agg.cover = cover; agg.lifted = lifted;
    unseated = true;

    const motion = animate && DURATION && before?.length && beforeLevel !== level && shown.length + before.length <= MAX_ANIMATED;
    if (!motion) {
      clearLeaving(agg);
      for (const item of shown) place(item, item.end.lon, item.end.lat, item.end.height, item.end.diameter, item.end.color, opacity);
      addLabels(agg);
      scene.requestRender();
      return;
    }
    // Pair every moving bubble with where it comes from (a split) or goes to (a merge).
    const split = level > beforeLevel;
    const coarse = split ? levelOf(agg, beforeLevel, cover) : lv;
    const fineLevel = split ? level : beforeLevel;
    const at = new Map(); // coarse square → its bubble's place, from the bubbles that were (split) or will be (merge)
    for (const item of split ? before : shown) at.set(item.cell.ix * coarse.size + item.cell.iy, item.end);
    const moves = [];
    for (const item of split ? shown : before) {
      const parent = bubbleParent(item.cell, fineLevel, coarse);
      const home = parent && (at.get(parent.ix * coarse.size + parent.iy) ?? shape(agg, parent, coarse, lifted));
      const share = parent ? Math.min(1, Math.sqrt(item.cell.weight / parent.weight)) : 1;
      // An icon that was an icon at the other step too neither moves nor fades.
      const stays = item.icon && parent && parent.n <= (split ? beforeLoose : loose);
      moves.push({ item, home, share, stays });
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
    for (const { item, home, share, stays } of motion.moves) {
      const end = item.end;
      if (stays) { place(item, end.lon, end.lat, end.height, end.diameter, end.color, opacity); continue; }
      if (!home) { place(item, end.lon, end.lat, end.height, end.diameter, end.color, kids * opacity); continue; }
      const color = [lerp(home.color[0], end.color[0], out), lerp(home.color[1], end.color[1], out), lerp(home.color[2], end.color[2], out)];
      const turn = end.lon - home.lon > 180 ? -360 : end.lon - home.lon < -180 ? 360 : 0; // the short way over the date line
      place(item, lerp(home.lon, end.lon + turn, out), lerp(home.lat, end.lat, out), lerp(home.height, end.height, out),
        lerp(home.diameter * share, end.diameter, out), color, kids * opacity);
    }
    for (const item of split ? motion.before : agg.shown) {
      const end = item.end;
      place(item, end.lon, end.lat, end.height, end.diameter, end.color, (item.icon ? 1 : away) * opacity);
    }
    if (t >= 1) finish(agg);
    scene.requestRender();
  }

  function clearLeaving(agg) {
    agg.leaving.removeAll();
    agg.leavingIcons?.removeAll();
  }

  // Ends a split or merge at once: only the new step's bubbles remain, in place, with their labels.
  function finish(agg) {
    const motion = agg.motion;
    if (!motion) return;
    agg.motion = null;
    clearLeaving(agg);
    for (const item of agg.shown) place(item, item.end.lon, item.end.lat, item.end.height, item.end.diameter, item.end.color, motion.opacity);
    addLabels(agg);
  }

  // Every frame: move any split or merge on. While the camera moves (a few times a second), take the
  // next step when the zoom asks for it and make bubbles for ground that has come into view.
  function follow(now) {
    if (now - lastCheck < CHECK_MS) return;
    lastCheck = now;
    const { metersPerPixel, height } = cameraScale();
    for (const agg of live) {
      const level = bubbleStep(metersPerPixel, agg.level);
      if (level !== agg.level) { build(agg, level, true); continue; }
      if ((height > LIFT_BELOW) !== agg.lifted) { build(agg, level, false); continue; }
      if (!agg.cover.world && !covers(agg.cover, coverage(height, 0))) build(agg, level, false);
    }
  }
  scene.preRender.addEventListener(() => {
    if (!live.size) return;
    const now = performance.now();
    for (const agg of live) if (agg.motion) step(agg, now);
    follow(now);
    if (unseated) { unseated = false; seat(); }
    if (!Cesium.Matrix4.equalsEpsilon(viewer.camera.viewMatrix, lastView, 1e-9)) {
      Cesium.Matrix4.clone(viewer.camera.viewMatrix, lastView);
      untidy = true;
    }
    if (untidy && now - lastTidy < TIDY_MS) scene.requestRender(); // the last move must not stay unchecked
    else if (untidy) { lastTidy = now; untidy = false; tidy(); }
  });

  return {
    /** Starts drawing an aggregate (rows, points, plan, tint, style already set) as bubbles. */
    start(st, agg) {
      agg.bubbles = true;
      agg.st = st;
      agg.average = agg.style === "hexvalue";
      agg.cluster = agg.style === "cluster";
      agg.tree = bubbleTree(agg.rows, agg.average);
      agg.stops = rampStops(agg.average ? agg.plan.ramp : "heat", agg.tint);
      agg.current = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
      agg.leaving = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
      if (agg.cluster) {
        agg.rgb = hexToRgb(agg.tint);
        agg.glyph = glyphFor(st.layer);
        agg.kinds = hasKinds(st.layer.id) ? new Array(agg.points.length) : null;
        agg.icons = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
        agg.leavingIcons = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
      }
      agg.shown = []; agg.labels = []; agg.level = 0; agg.loose = 0; agg.motion = null;
      const { metersPerPixel } = cameraScale();
      const [other] = live; // between two steps, take the one the other layers are on
      live.add(agg);
      build(agg, bubbleStep(metersPerPixel, other?.level), false);
    },
    /** The camera settled: catch up with its step, cover the view, and seat close bubbles on the terrain. */
    settle(agg) {
      if (!live.has(agg)) return;
      const { metersPerPixel, height } = cameraScale();
      const level = bubbleStep(metersPerPixel, agg.level);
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
      untidy = unseated = true;
      if (!live.size) earth.bubbleNumbers = [];
      agg.motion = null;
      for (const collection of [agg.current, agg.leaving, agg.icons, agg.leavingIcons]) if (collection) scene.primitives.remove(collection);
      agg.current = agg.leaving = agg.icons = agg.leavingIcons = null;
      agg.shown = []; agg.labels = [];
      scene.requestRender();
    },
  };
}
