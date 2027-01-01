// Ways drawn like the real thing. The general layer engine flattens every line to a coloured stroke; layers
// whose features carry a `_draw` hint come here instead:
//
//   rail       a fine continuous stroke from afar; close up a raised ballast bed with
//              sleepers and two steel rails following the ground, bridges standing on piers, tunnels dashed.
//   runway     a strip at its true width coloured by surface, with threshold keys, centre line, aiming points,
//              side stripes and the runway numbers; taxiways with a yellow centre line; aprons as paved areas.
//   bus, stop  the operator's colour on a white casing, with the stops as dots.
//   ferry, pipeline, cable, boundary   dashed, cased or plain strokes in their own colours; above-ground
//              pipes become tubes close up.
//   airspace   translucent volumes between floor and ceiling.
//
// Lines lie on the ground (ground polylines), so they follow hills and are hidden by them. The close-up 3D
// parts are built only for what is near the camera, and rebuilt when the camera settles somewhere else.

import { Cesium } from "./scene.js";
import { railBoxes } from "./railboxes.js";
import * as icons from "./icons.js";
import {
  SURFACE_COLORS, airspaceBand, along, bridgeHeights, densify, designators, distance, heading, lineStyle, linesOf,
  nearestVertex, parallel, paved, ringsOf, runwayMarks,
} from "./waygeom.js";

const NEAR_HEIGHT = 2500; // camera height (m) under which tracks and tubes get their 3D bodies
const NEAR_METRES = 2500; // how far from the camera they are built
const SLEEPER_METRES = 350; // sleepers are only worth drawing this close
const MAX_SLEEPERS = 14000;
const MARK_HEIGHT = 40000; // runway paint shows under this camera height

export const wantsWays = (features) => (features ?? []).some((feature) => typeof feature?.properties?._draw === "string");

// The first clamped line starts Cesium's shared geometry workers. During the splash,
// prepare a few invisible segments without loading any feed or waiting on the result.
function warmGroundLines(scene, railAppearance) {
  if (!Cesium.GroundPolylinePrimitive.isSupported(scene)) return;
  void Cesium.GroundPolylinePrimitive.initializeTerrainHeights().catch(() => {});
  if ((navigator.hardwareConcurrency ?? 1) < 6 || navigator.deviceMemory <= 4 || navigator.connection?.saveData) return;
  const positions = Cesium.Cartesian3.fromDegreesArray([0, 0, 0.001, 0]);
  const warm = scene.groundPrimitives.add(new Cesium.GroundPolylinePrimitive({
    geometryInstances: Array.from({ length: 4 }, () => new Cesium.GeometryInstance({
      geometry: new Cesium.GroundPolylineGeometry({ positions, width: 1 }),
      attributes: {
        show: new Cesium.ShowGeometryInstanceAttribute(false),
        color: Cesium.ColorGeometryInstanceAttribute.fromColor(Cesium.Color.WHITE),
      },
    })),
    allowPicking: false,
    appearance: railAppearance(lineStyle({ _draw: "rail" })),
  }));
  function release() {
    clearTimeout(timeout);
    off();
    if (!scene.isDestroyed()) scene.groundPrimitives.remove(warm);
  }
  const off = scene.postRender.addEventListener(() => { if (warm.ready) release(); });
  const timeout = setTimeout(release, 4000);
}

export function createWays(earth, layers) {
  const { viewer } = earth;
  const { scene } = viewer;
  const byLayer = new Map(); // layer id → { layer, features, minZoom, coarse: [], far: [], near: [], nearKey }
  const colors = new Map();
  const colorOf = (css, alpha = 1) => {
    const key = `${css}|${alpha}`;
    if (!colors.has(key)) colors.set(key, Cesium.Color.fromCssColorString(css).withAlpha(alpha));
    return colors.get(key);
  };
  const flat = (line) => Cesium.Cartesian3.fromDegreesArray(line.flatMap(([lon, lat]) => [lon, lat]));
  const pickOf = (layer, feature) => ({ layerId: layer.id, feature });

  // --- Ground strokes, batched by look ------------------------------------------------------------------
  // Ground polylines quantize their geometry width to integer pixels. Use a
  // three-pixel envelope and shade only the road-scale fraction inside it.
  // This keeps picks usable without rebuilding the geometry on every zoom.
  function railAppearance(style, minZoom = 0) {
    return new Cesium.PolylineMaterialAppearance({
      material: new Cesium.Material({ fabric: {
        type: "PanoptaRailStroke",
        uniforms: { ink: colorOf(style.color, style.alpha), strokeWidth: style.width, overviewHeight: 40075016.686 / (2.4 * 2 ** minZoom) },
        source: `
          czm_material czm_getMaterial(czm_materialInput inputData) {
            czm_material result = czm_getDefaultMaterial(inputData);
            float scale = mix(1.0, 0.48, smoothstep(1000.0, 8000.0, czm_eyeHeight));
            float width = strokeWidth * scale;
            float offsetPx = abs(inputData.st.t - 0.5) * 3.0;
            float coverage = clamp(0.5 + width * 0.5 - offsetPx, 0.0, min(width, 1.0));
            result.diffuse = ink.rgb;
            float overview = smoothstep(overviewHeight, overviewHeight * 3.0, czm_eyeHeight);
            result.alpha = ink.a * coverage * (1.0 - overview);
            return result;
          }`,
      }}),
    });
  }

  warmGroundLines(scene, railAppearance);

  function strokes(entry, items) {
    // items: { line, style: {color, width, dash, alpha}, pick }
    const groups = new Map();
    for (const item of items) {
      const { color, width, dash = 0, alpha = 1 } = item.style;
      const key = item.style.railStroke ? `rail|${width}|${color}|${alpha}` : dash ? `d|${color}|${dash}|${alpha}` : "solid";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    for (const [key, group] of groups) {
      const instances = group.map(({ line, style, pick }) => new Cesium.GeometryInstance({
        geometry: new Cesium.GroundPolylineGeometry({ positions: flat(line), width: style.railStroke ? 3 : style.width }),
        attributes: key === "solid" ? { color: Cesium.ColorGeometryInstanceAttribute.fromColor(colorOf(style.color, style.alpha ?? 1)) } : undefined,
        id: pick,
      }));
      const first = group[0].style;
      const appearance = first.railStroke ? railAppearance(first, entry.minZoom) : key === "solid"
        ? new Cesium.PolylineColorAppearance()
        : new Cesium.PolylineMaterialAppearance({
          material: Cesium.Material.fromType("PolylineDash", {
            color: colorOf(first.color, first.alpha ?? 1), gapColor: Cesium.Color.TRANSPARENT, dashLength: first.dash,
          }),
        });
      entry.far.push(scene.groundPrimitives.add(new Cesium.GroundPolylinePrimitive({ geometryInstances: instances, appearance, asynchronous: true })));
    }
  }

  // Lines that may be long and many (borders): drawn on the ellipsoid, still seen through hills.
  function surfaceStrokes(entry, items) {
    if (!items.length) return;
    const collection = scene.primitives.add(new Cesium.PolylineCollection());
    for (const { line, style, pick } of items) {
      collection.add({ positions: flat(line), width: style.width, material: Cesium.Material.fromType("Color", { color: colorOf(style.color, style.alpha ?? 1) }), id: pick });
    }
    entry.far.push(collection);
  }

  // Flat areas and bars on the ground (runway strips and paint, aprons), one batch per call.
  function groundAreas(entry, items) {
    // items: { ring?: [[lon,lat]...], corridor?: {line, width}, color, pick }
    const instances = [];
    for (const item of items) {
      const geometry = item.corridor
        ? new Cesium.CorridorGeometry({ positions: flat(item.corridor.line), width: item.corridor.width, cornerType: Cesium.CornerType.MITERED })
        : new Cesium.PolygonGeometry({ polygonHierarchy: new Cesium.PolygonHierarchy(flat(item.ring)) });
      instances.push(new Cesium.GeometryInstance({
        geometry, id: item.pick, attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(item.color) },
      }));
    }
    if (!instances.length) return;
    entry.far.push(scene.groundPrimitives.add(new Cesium.GroundPrimitive({
      geometryInstances: instances, classificationType: Cesium.ClassificationType.BOTH, asynchronous: true,
      appearance: new Cesium.PerInstanceColorAppearance({ flat: true, translucent: false }),
    })));
  }

  // --- Building a layer's far view ----------------------------------------------------------------------
  function buildFar(entry) {
    const { layer, features } = entry;
    const lineItems = [], casingItems = [], surfaceItems = [], areaItems = [], paintItems = [], volumes = [];
    const stops = [];
    const labels = [];
    const closeEnough = earth.cameraHeight() < MARK_HEIGHT;
    for (const feature of features) {
      const p = feature.properties ?? {};
      const draw = p._draw;
      const pick = pickOf(layer, feature);
      if (draw === "stop" || draw === "aerodrome") {
        const [lon, lat] = feature.geometry?.coordinates ?? [];
        if (Number.isFinite(lon)) stops.push({ lon, lat, css: draw === "stop" ? (p._tint || layer.color || "#ffb84d") : "#ffffff", pick, draw });
        continue;
      }
      if (draw === "runway" || draw === "taxiway") {
        const surface = p._surface || (draw === "taxiway" ? "asphalt" : "asphalt");
        const width = Number(p._width) || (draw === "taxiway" ? 18 : 30);
        const color = colorOf(SURFACE_COLORS[surface] ?? SURFACE_COLORS.unknown, p._estimated ? 0.75 : 1);
        for (const line of linesOf(feature.geometry)) {
          if (line.length < 2) continue;
          areaItems.push({ corridor: { line, width }, color, pick });
          if (draw === "taxiway") {
            lineItems.push({ line, style: lineStyle(p, layer.color), pick });
            continue;
          }
          if (surface === "water") {
            lineItems.push({ line, style: { color: "#bfe6ff", width: 1.5, dash: 10 }, pick });
            continue;
          }
          if (!closeEnough || !paved(surface) || p._estimated) continue;
          const a = line[0], b = line[line.length - 1];
          for (const [from, to, barWidth] of runwayMarks(a, b, width)) {
            paintItems.push({ corridor: { line: [from, to], width: barWidth }, color: colorOf("#f4f6f8", 0.95), pick });
          }
          for (const mark of designators(a, b, p._ends)) labels.push({ ...mark, pick });
        }
        continue;
      }
      if (draw === "apron" || draw === "helipad") {
        for (const ring of ringsOf(feature.geometry)) {
          if (ring.length >= 4) areaItems.push({ ring, color: colorOf(draw === "helipad" ? "#5a5e66" : "#4b4f56"), pick });
        }
        continue;
      }
      if (draw === "airspace") {
        volumes.push(feature);
        continue;
      }
      const style = lineStyle(p, layer.color);
      for (const line of [...linesOf(feature.geometry), ...ringsOf(feature.geometry)]) {
        if (line.length < 2) continue;
        if (draw === "boundary") {
          if (style.casing) surfaceItems.push({ line, style: { color: style.casing, width: style.casingWidth, alpha: 0.7 }, pick });
          surfaceItems.push({ line, style, pick });
          continue;
        }
        if (style.casing) casingItems.push({ line, style: { color: style.casing, width: style.casingWidth, alpha: draw === "bus" ? 0.85 : 1 }, pick });
        lineItems.push({ line, style, pick });
      }
    }
    if (areaItems.length) groundAreas(entry, areaItems);
    if (paintItems.length) groundAreas(entry, paintItems);
    if (casingItems.length) strokes(entry, casingItems);
    if (lineItems.length) strokes(entry, lineItems);
    surfaceStrokes(entry, surfaceItems);
    if (volumes.length) airspace(entry, volumes);
    if (stops.length) stopDots(entry, stops);
    if (labels.length) runwayNumbers(entry, labels);
    entry.markedClose = closeEnough;
  }

  function stopDots(entry, stops) {
    const collection = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
    for (const stop of stops) {
      const aerodrome = stop.draw === "aerodrome";
      collection.add({
        position: Cesium.Cartesian3.fromDegrees(stop.lon, stop.lat), image: aerodrome ? icons.ring(stop.css, 44) : icons.dot(stop.css, 16),
        width: aerodrome ? 18 : 9, height: aerodrome ? 18 : 9, heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, aerodrome ? 2e5 : 9000),
        disableDepthTestDistance: 3000, id: stop.pick,
      });
    }
    entry.far.push(collection);
    entry.icons = collection;
  }

  function runwayNumbers(entry, labels) {
    const collection = scene.primitives.add(new Cesium.LabelCollection({ scene }));
    for (const { at, text, pick } of labels) {
      collection.add({
        position: Cesium.Cartesian3.fromDegrees(at[0], at[1]), text, font: "700 15px Avenir Next, system-ui, sans-serif",
        fillColor: Cesium.Color.WHITE, outlineColor: colorOf("#1a1c20"), outlineWidth: 3, style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND, distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 12000),
        disableDepthTestDistance: 2000, id: pick,
      });
    }
    entry.far.push(collection);
  }

  // --- Airspace volumes ----------------------------------------------------------------------------------
  const scratch = new Cesium.Cartographic();
  const groundAt = (lon, lat) => {
    scratch.longitude = Cesium.Math.toRadians(lon);
    scratch.latitude = Cesium.Math.toRadians(lat);
    scratch.height = 0;
    const height = scene.globe.getHeight(scratch);
    return Number.isFinite(height) ? height : 0;
  };

  function airspace(entry, features) {
    const fills = [], outlines = scene.primitives.add(new Cesium.PolylineCollection());
    for (const feature of features) {
      const p = feature.properties ?? {};
      const pick = pickOf(entry.layer, feature);
      const tint = p._tint || entry.layer.color || "#4c9dff";
      for (const ring of ringsOf(feature.geometry)) {
        if (ring.length < 4) continue;
        const [lon, lat] = ring.reduce(([x, y], [a, b]) => [x + a / ring.length, y + b / ring.length], [0, 0]);
        const { low, high } = airspaceBand(p, groundAt(lon, lat));
        fills.push(new Cesium.GeometryInstance({
          geometry: new Cesium.PolygonGeometry({ polygonHierarchy: new Cesium.PolygonHierarchy(flat(ring)), height: low, extrudedHeight: high, closeTop: true, closeBottom: true }),
          attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(colorOf(tint, 0.1)) }, id: pick,
        }));
        const material = Cesium.Material.fromType("Color", { color: colorOf(tint, 0.85) });
        for (const height of [low, high]) {
          outlines.add({ positions: Cesium.Cartesian3.fromDegreesArrayHeights(ring.flatMap(([x, y]) => [x, y, height])), width: 1.4, material, id: pick });
        }
      }
    }
    entry.far.push(outlines);
    if (fills.length) {
      entry.far.push(scene.primitives.add(new Cesium.Primitive({
        geometryInstances: fills, asynchronous: true,
        appearance: new Cesium.PerInstanceColorAppearance({ translucent: true, closed: true }),
      })));
    }
  }

  // --- Close-up 3D: track beds, rails, sleepers, bridges, tubes ---------------------------------------------
  // The bed starts 0.9 m down so it never floats over a dip the terrain sampling missed; its crest is 0.35 m up.
  const BALLAST = [[-2.6, 0], [2.6, 0], [1.7, 1.25], [-1.7, 1.25]];
  const BED_SINK = 0.9;
  const RAIL = [[-0.06, 0], [0.06, 0], [0.06, 0.17], [-0.06, 0.17]];
  const RAIL_FOOT = 0.52;
  // Rails are drawn 12 cm wide (real ones are 7 cm) so they still read from a hundred metres away.
  const DECK = [[-2.2, 0], [2.2, 0], [2.2, 0.95], [-2.2, 0.95]];
  const DECK_SINK = 0.6;
  const PIPE_LIFT = 0.4;
  const tube = (radius) => Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * Math.PI * 2;
    return [Math.cos(a) * radius, Math.sin(a) * radius + radius];
  });
  // Cesium centres a volume's cross-section across its line and stands it on the line, so each shape here is
  // drawn about x = 0 from y = 0 up, and the line itself is moved: sideways for a rail, up or down for height.
  const cart = (points) => points.map(([x, y]) => new Cesium.Cartesian2(x, y));

  // Index ranges [first, last] of a densified line whose points lie within `metres` of a place.
  function stretchesNear(line, place, metres) {
    const out = [];
    let start = -1;
    line.forEach((point, i) => {
      const inside = distance(point, place) <= metres;
      if (inside && start < 0) start = Math.max(0, i - 1);
      if (!inside && start >= 0) { out.push([start, i]); start = -1; }
    });
    if (start >= 0 && line.length - 1 > start) out.push([start, line.length - 1]);
    return out;
  }

  function nearView() {
    const camera = viewer.camera.positionCartographic;
    const here = [Cesium.Math.toDegrees(camera.longitude), Cesium.Math.toDegrees(camera.latitude)];
    const { lon, lat } = earth.center();
    return { here, center: [lon, lat], height: camera.height };
  }

  function buildNear(entry) {
    const view = nearView();
    const wanted = view.height < NEAR_HEIGHT;
    const picks = [];
    if (wanted) {
      entry.features.forEach((feature, index) => {
        const p = feature.properties ?? {};
        const solid = (p._draw === "rail" && !p._tunnel && p._kind !== "subway" && p._kind !== "construction")
          || (p._draw === "pipeline" && !p._buried);
        if (!solid) return;
        const lines = entry.coarse[index] ??= linesOf(feature.geometry).map((line) => densify(line, 400));
        const near = Math.min(nearestVertex(lines, view.here), nearestVertex(lines, view.center));
        if (near <= NEAR_METRES) picks.push({ index, near });
      });
    }
    // Rebuild only when the set of close features changes (or the terrain under them finished loading).
    const key = `${picks.map((pick) => pick.index).join(",")}|${Math.round(view.here[0] * 200)}|${Math.round(view.here[1] * 200)}`;
    if (key === entry.nearKey && !entry.nearDirty) return;
    entry.nearKey = key;
    entry.nearDirty = false;
    clearNear(entry);
    if (!picks.length) return;
    // Sort only on rebuild, so the nearest tracks receive sleepers first.
    picks.sort((a, b) => a.near - b.near);
    const beds = [], rails = [], decks = [], boxes = [], tubes = [];
    let sleepers = 0;
    let missingGround = false;
    const heightAt = (lon, lat) => {
      scratch.longitude = Cesium.Math.toRadians(lon);
      scratch.latitude = Cesium.Math.toRadians(lat);
      scratch.height = 0;
      const height = scene.globe.getHeight(scratch);
      if (!Number.isFinite(height)) missingGround = true;
      return Number.isFinite(height) ? height : 0;
    };
    for (const { index } of picks) {
      const feature = entry.features[index];
      const p = feature.properties ?? {};
      const pick = pickOf(entry.layer, feature);
      for (const raw of linesOf(feature.geometry)) {
        const line = densify(raw, 12);
        if (line.length < 2) continue;
        let heights = line.map(([lon, lat]) => heightAt(lon, lat));
        const bridge = Boolean(p._bridge);
        if (bridge) heights = bridgeHeights(heights);
        const lift = bridge ? 6 : 0;
        const at = (points, rise) => Cesium.Cartesian3.fromDegreesArrayHeights(points.flatMap(([lon, lat], i) => [lon, lat, heights[i] + lift + rise]));
        if (p._draw === "pipeline") {
          const radius = Math.max(0.15, Math.min(0.8, (Number(p._diameter) || 0.4) / 2));
          tubes.push({ positions: at(line, PIPE_LIFT), radius, color: colorOf(lineStyle(p).color), pick });
          continue;
        }
        const gauge = Number(p._gauge) || 1.435;
        if (bridge) decks.push({ positions: at(line, -DECK_SINK), pick });
        else beds.push({ positions: at(line, -BED_SINK), pick });
        for (const side of [-1, 1]) rails.push({ positions: at(parallel(line, side * (gauge / 2 + 0.036)), RAIL_FOOT), pick });
        if (bridge) {
          for (const pier of along(line, 30)) {
            const top = heights[pier.index] + (heights[pier.index + 1] - heights[pier.index]) * pier.t + 6 - 0.6;
            const base = heightAt(pier.at[0], pier.at[1]);
            if (top - base > 1) boxes.push({ at: pier.at, heading: pier.heading, size: [3.2, 1.4, top - base], z: base, color: colorOf("#8d8a84"), pick });
          }
        }
        // Sleepers every 0.65 m, concrete on main lines and timber elsewhere, only on the stretches within a
        // few hundred metres of the camera (a long line is cut to those stretches first, so the cap is spent
        // where they can be seen).
        const timber = Boolean(p._service) || p._kind === "narrow_gauge" || p._kind === "preserved" || p._kind === "tram";
        for (const [first, last] of stretchesNear(line, view.here, SLEEPER_METRES)) {
          const room = MAX_SLEEPERS - sleepers;
          if (room <= 0) break;
          for (const sleeper of along(line.slice(first, last + 1), 0.65, room)) {
            const i = first + sleeper.index;
            const ground = heights[i] + (heights[i + 1] - heights[i]) * sleeper.t + (bridge ? 6 : 0);
            boxes.push({ at: sleeper.at, heading: sleeper.heading, size: [gauge + 1.1, 0.26, 0.16], z: ground + 0.36, color: colorOf(timber ? "#4a3a2a" : "#a9a49b"), pick });
            sleepers += 1;
          }
        }
      }
    }
    const solid = (instances) => instances.length && entry.near.push(scene.primitives.add(new Cesium.Primitive({
      geometryInstances: instances, asynchronous: true,
      appearance: new Cesium.PerInstanceColorAppearance({ translucent: false, closed: true }),
    })));
    const volume = (positions, shape, color, pick) => new Cesium.GeometryInstance({
      geometry: new Cesium.PolylineVolumeGeometry({ polylinePositions: positions, shapePositions: cart(shape), cornerType: Cesium.CornerType.MITERED, vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT }),
      attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(color) }, id: pick,
    });
    solid([
      ...beds.map(({ positions, pick }) => volume(positions, BALLAST, colorOf("#5f5953"), pick)),
      ...decks.map(({ positions, pick }) => volume(positions, DECK, colorOf("#9a968f"), pick)),
      ...tubes.map(({ positions, radius, color, pick }) => volume(positions, tube(radius), color, pick)),
    ]);
    solid(rails.map(({ positions, pick }) => volume(positions, RAIL, colorOf("#e4e8ec"), pick)));
    if (boxes.length) {
      // clearNear replaces this array on a view change or layer removal.
      const batch = entry.near;
      railBoxes(boxes, () => entry.near !== batch).then((primitive) => {
        if (!primitive || entry.near !== batch) return;
        batch.push(scene.primitives.add(primitive));
        scene.requestRender();
      });
    }
    // Terrain not loaded yet under part of it: try again once the tiles arrive.
    entry.nearDirty = missingGround;
    earth.governor?.burst?.(1500);
    scene.requestRender();
  }

  function clearNear(entry) {
    for (const primitive of entry.near) scene.primitives.remove(primitive);
    entry.near = [];
  }

  function clearFar(entry) {
    for (const primitive of entry.far) {
      if (!scene.groundPrimitives.remove(primitive)) scene.primitives.remove(primitive);
    }
    entry.far = [];
    entry.icons = null;
  }

  function remove(id) {
    const entry = byLayer.get(id);
    if (!entry) return;
    clearFar(entry);
    clearNear(entry);
    byLayer.delete(id);
  }

  let settleTimer = 0;
  function settle() {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      const close = earth.cameraHeight() < MARK_HEIGHT;
      for (const entry of byLayer.values()) {
        // Runway paint appears and goes with distance; the rest of the far view does not change.
        if (entry.hasRunways && close !== entry.markedClose) {
          clearFar(entry);
          buildFar(entry);
        }
        if (entry.hasSolids) buildNear(entry);
      }
    }, 40);
  }
  // Start detailed geometry on the way in, instead of waiting for moveEnd.
  let wasNear = earth.cameraHeight() < NEAR_HEIGHT;
  scene.preRender.addEventListener(() => {
    if (!byLayer.size) return;
    const near = earth.cameraHeight() < NEAR_HEIGHT;
    if (near === wasNear) return;
    wasNear = near;
    settle();
  });
  viewer.camera.moveEnd.addEventListener(settle);
  earth.zoomSettled?.addEventListener(settle);
  scene.globe.tileLoadProgressEvent.addEventListener((queued) => {
    if (queued === 0 && [...byLayer.values()].some((entry) => entry.nearDirty)) settle();
  });

  layers.register({
    match: (_layer, features) => wantsWays(features),
    billboards: (st) => byLayer.get(st.layer.id)?.icons ?? null,
    render(st, features) {
      const { layer } = st;
      const previous = byLayer.get(layer.id)?.features;
      // Neighbouring views can have the same end tracks but different junctions in between.
      const minZoom = st.pinned ? 0 : layer.min_zoom || 0;
      if (byLayer.get(layer.id)?.minZoom === minZoom && (previous === features ||
        (previous?.length === features.length && features.every((feature, i) =>
          feature === previous[i] || JSON.stringify(feature) === JSON.stringify(previous[i]))))) return;
      remove(layer.id);
      const entry = {
        layer, features, minZoom, coarse: [], far: [], near: [], nearKey: "",
        hasRunways: features.some((feature) => feature.properties?._draw === "runway"),
        hasSolids: features.some((feature) => feature.properties?._draw === "rail" || (feature.properties?._draw === "pipeline" && !feature.properties?._buried)),
      };
      byLayer.set(layer.id, entry);
      buildFar(entry);
      if (entry.hasSolids) buildNear(entry);
      earth.governor?.burst?.(1500);
      scene.requestRender();
    },
    clear(st) {
      remove(st.layer.id);
      scene.requestRender();
    },
  });

  return { layersShown: () => [...byLayer.keys()], heading };
}
