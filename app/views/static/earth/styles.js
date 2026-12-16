// Draws a point layer as a summary of its markers: clusters with counts, hexagons by count or by
// average value, or a heat map. The binning is in stylemodel.js; the heat map is painted in a worker
// so a big layer never stalls the globe. Summaries are rebuilt only when the data changes or the view
// settles somewhere that needs other cells, never while the camera moves.

import { Cesium } from "./scene.js";
import * as icons from "./icons.js";
import { glyphFor, featureKind, hasKinds } from "./glyphmap.js";
import { kindColor } from "./palette.js";
import { FAR_LIFT, LIFT_BELOW, cellSize, clusterGrid, countLabel, heatImage, hexbin, hexCorners, normalize, rampAt, rampStops, valueOf } from "./stylemodel.js";
import { pointTint } from "./layermodel.js";

// The colour of the kinds a cluster has too few of to show one by one.
const OTHER = "#64748b";
// Cells with this many points or fewer show their icons instead of a bubble.
const SMALL_CELL = 4;

const WORLD = { west: -180, south: -85, east: 180, north: 85 };
// Close enough to the ground that only the part in view is binned (and painted, for heat).
const REGIONAL = 3.5e6;
const MAX_HEXES = 5000;

export function createStyler(earth, { place, unplace, settle }) {
  const { viewer, scene } = earth;
  let worker = null, workerFailed = false, jobs = 0;
  const waiting = new Map(); // job id -> resolve

  function heat(points, rect, width, height, stops, scale) {
    // A worker keeps the splatting off the main thread; without one (old browsers) it runs here.
    if (!worker && !workerFailed) {
      try {
        worker = new Worker(new URL("./style-worker.js", import.meta.url), { type: "module" });
        worker.onmessage = ({ data }) => { waiting.get(data.id)?.(data.blob ?? data.rgba); waiting.delete(data.id); };
        worker.onerror = () => { workerFailed = true; worker?.terminate(); worker = null; for (const resolve of waiting.values()) resolve(null); waiting.clear(); };
      } catch { workerFailed = true; }
    }
    if (!worker) return Promise.resolve(heatImage(points, rect, width, height, stops, undefined, scale));
    const flat = new Float32Array(points.length * 3);
    for (let i = 0; i < points.length; i++) {
      flat[i * 3] = points[i][0]; flat[i * 3 + 1] = points[i][1]; flat[i * 3 + 2] = points[i][2];
    }
    const id = ++jobs;
    return new Promise((resolve) => {
      waiting.set(id, resolve);
      worker.postMessage({ id, flat, rect, width, height, stops, scale }, [flat.buffer]);
    });
  }

  function viewRect(pad = 0.5) {
    if (earth.cameraHeight() > REGIONAL) return { ...WORLD };
    const rect = viewer.camera.computeViewRectangle();
    if (!rect) return { ...WORLD };
    const deg = Cesium.Math.toDegrees;
    let west = deg(rect.west), east = deg(rect.east);
    if (east < west) { west = -180; east = 180; } // the view crosses the date line: take the whole band
    const south = deg(rect.south), north = deg(rect.north);
    const dx = (east - west) * pad, dy = (north - south) * pad;
    return { west: Math.max(-180, west - dx), east: Math.min(180, east + dx), south: Math.max(-85, south - dy), north: Math.min(85, north + dy) };
  }
  const inside = (rect, lon, lat) => lon >= rect.west && lon <= rect.east && lat >= rect.south && lat <= rect.north;
  const covers = (outer, inner) => outer && inner.west >= outer.west && inner.east <= outer.east && inner.south >= outer.south && inner.north <= outer.north;

  // A heat picture lives at a blob address; it is let go with its layer so the memory comes back.
  function release(layer) {
    unplace(layer);
    if (layer.panoptaUrl) setTimeout(() => URL.revokeObjectURL(layer.panoptaUrl), 1000);
  }

  function clear(st) {
    const agg = st.agg;
    if (!agg) return;
    agg.token = null;
    if (agg.billboards) scene.primitives.remove(agg.billboards);
    if (agg.ground) scene.groundPrimitives.remove(agg.ground);
    if (agg.pending) scene.groundPrimitives.remove(agg.pending);
    if (agg.imagery) release(agg.imagery);
    st.agg = null;
    scene.requestRender();
  }

  /** Draws `points` (features) of a layer in an aggregate style. */
  function render(st, points, style, plan, valueKey) {
    const tint = st.layer.color || "#7be5fb";
    const rows = points.map((feature) => {
      const [lon, lat] = feature.geometry.coordinates;
      return [lon, lat, valueOf(feature, valueKey)];
    });
    const agg = st.agg && st.agg.style === style ? st.agg : (clear(st), st.agg = { style });
    agg.rows = rows;
    agg.points = points;
    agg.plan = plan;
    agg.tint = tint;
    agg.covered = null;
    agg.rect = null;
    agg.size = null;
    draw(st);
  }

  function draw(st) {
    const agg = st.agg;
    if (!agg) return;
    const height = earth.cameraHeight();
    const view = viewRect(0);
    if (agg.style === "heat") return drawHeat(st, agg, view);
    // Clusters use bigger cells than hexagons: a bubble needs room around it to be read, and fewer,
    // fuller bubbles read better than a field of twos and threes.
    const size = cellSize(height) * (agg.style === "cluster" ? 2 : 0.8);
    // The same cells over the same ground: nothing to rebuild.
    const lifted = agg.style === "cluster" && height > LIFT_BELOW;
    if (agg.size === size && agg.lifted === lifted && (covers(agg.covered, view) || agg.covered?.world)) return;
    agg.lifted = lifted;
    const covered = viewRect(0.6);
    const world = height > REGIONAL;
    const keep = [];
    for (let i = 0; i < agg.rows.length; i++) if (world || inside(covered, agg.rows[i][0], agg.rows[i][1])) keep.push(i);
    agg.size = size;
    agg.covered = world ? { world: true } : covered;
    if (agg.style === "cluster") drawClusters(st, agg, keep, size);
    else drawHexes(st, agg, keep, size);
  }

  function drawClusters(st, agg, keep, size) {
    if (agg.billboards) scene.primitives.remove(agg.billboards);
    agg.billboards = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
    const subset = keep.map((i) => agg.rows[i]);
    const opacity = st.opacity ?? 1;
    const layerGlyph = glyphFor(st.layer);
    const kinds = hasKinds(st.layer.id);
    // Close in, depth testing is off and settle() puts markers on the terrain; from afar they are lifted clear of it.
    const height = earth.cameraHeight() > LIFT_BELOW ? FAR_LIFT : 0;
    const kindOf = (feature) => featureKind(st.layer.id, feature.properties, feature.geometry.coordinates[1]);
    for (const cell of clusterGrid(subset, size)) {
      // A bubble saying 2 or 3 tells less than the icons would, and a cell has room for a few of them.
      if (cell.count <= SMALL_CELL) {
        for (const index of cell.indices) {
          const feature = agg.points[keep[index]];
          const [lon, lat] = feature.geometry.coordinates;
          const kind = kindOf(feature);
          const color = pointTint(feature.properties, kindColor(kind?.glyph, agg.tint));
          const image = icons.glyph(kind?.glyph ?? layerGlyph, color, 22);
          agg.billboards.add({
            position: Cesium.Cartesian3.fromDegrees(lon, lat, height), image, width: image.width / 2, height: image.height / 2,
            color: Cesium.Color.WHITE.withAlpha(opacity), id: { layerId: st.layer.id, feature },
            scaleByDistance: new Cesium.NearFarScalar(2e3, 1.1, 2e7, 0.45), disableDepthTestDistance: 3e5,
          });
        }
        continue;
      }
      const diameter = Math.round(26 + Math.min(18, Math.log2(cell.count) * 2.6));
      // A cluster of mixed kinds shows its mix as arcs on the ring, so a field of wind farms reads as
      // wind, and a city's mix of solar, gas and hydro shows, before the cluster is opened.
      let ring = agg.tint;
      if (kinds) {
        const tally = new Map();
        for (const index of cell.indices) {
          const glyph = kindOf(agg.points[keep[index]])?.glyph;
          tally.set(glyph, (tally.get(glyph) ?? 0) + 1);
        }
        ring = kindMix(tally, cell.count, agg.tint);
      }
      const image = icons.bubble(countLabel(cell.count), ring, diameter);
      agg.billboards.add({
        position: Cesium.Cartesian3.fromDegrees(cell.lon, cell.lat, height), image, width: diameter, height: diameter,
        color: Cesium.Color.WHITE.withAlpha(opacity), disableDepthTestDistance: 3e5,
        id: { kind: "cluster", layerId: st.layer.id, at: [cell.lon, cell.lat], count: cell.count, west: cell.west, south: cell.south, east: cell.east, north: cell.north },
      });
    }
    settle(st);
    scene.requestRender();
  }

  function drawHexes(st, agg, keep, size) {
    let bins = hexbin(keep.map((i) => agg.rows[i]), size);
    // Too many cells for one batch: use bigger ones (each step quarters the count, roughly).
    while (bins.length > MAX_HEXES) { size *= 2; bins = hexbin(keep.map((i) => agg.rows[i]), size); agg.size = size; }
    const byValue = agg.style === "hexvalue" && agg.plan;
    const stops = rampStops(byValue ? agg.plan.ramp : "heat", agg.tint);
    const counts = byValue ? [] : bins.map((bin) => bin.count).sort((a, b) => a - b);
    const top = counts[Math.floor(counts.length * 0.97)] || 1;
    const opacity = 0.62 * (st.opacity ?? 1);
    const instances = [];
    for (const bin of bins) {
      if (byValue && !bin.valued) continue;
      const mean = byValue ? bin.sum / bin.valued : null;
      const t = byValue ? normalize(mean, agg.plan.low, agg.plan.high) : Math.log1p(bin.count) / Math.log1p(top);
      const corners = hexCorners(bin, size);
      const color = Cesium.Color.fromBytes(...rampAt(stops, 0.12 + t * 0.88), Math.round(255 * opacity));
      const lons = corners.map((c) => c[0]), lats = corners.map((c) => c[1]);
      instances.push(new Cesium.GeometryInstance({
        geometry: new Cesium.PolygonGeometry({ polygonHierarchy: new Cesium.PolygonHierarchy(Cesium.Cartesian3.fromDegreesArray(corners.flat())) }),
        attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(color) },
        id: { kind: "cluster", layerId: st.layer.id, count: bin.count, mean, samples: byValue ? bin.valued : bin.count,
          west: Math.min(...lons), east: Math.max(...lons), south: Math.min(...lats), north: Math.max(...lats) },
      }));
    }
    if (agg.pending) scene.groundPrimitives.remove(agg.pending);
    if (!instances.length) {
      if (agg.ground) { scene.groundPrimitives.remove(agg.ground); agg.ground = null; }
      scene.requestRender();
      return;
    }
    // The new cells are built off the main thread; the old ones stay until they are ready, so a zoom
    // never flashes an empty map.
    const next = scene.groundPrimitives.add(new Cesium.GroundPrimitive({
      geometryInstances: instances, classificationType: Cesium.ClassificationType.BOTH, asynchronous: true,
      appearance: new Cesium.PerInstanceColorAppearance({ flat: true, translucent: true }),
    }));
    agg.pending = next;
    const swap = () => {
      if (agg.pending !== next) { remove(); return; }
      if (!next.ready) { scene.requestRender(); return; }
      remove();
      if (agg.ground) scene.groundPrimitives.remove(agg.ground);
      agg.ground = next;
      agg.pending = null;
      scene.requestRender();
    };
    const remove = scene.postRender.addEventListener(swap);
    scene.requestRender();
  }

  async function drawHeat(st, agg, view) {
    const rect = viewRect(0.35);
    if (agg.imagery && (agg.rect?.world ? earth.cameraHeight() > REGIONAL : covers(agg.rect, view))) return;
    const world = earth.cameraHeight() > REGIONAL;
    const area = world ? WORLD : rect;
    const width = world ? 1024 : 768;
    const aspect = (area.north - area.south) / Math.max(1e-6, area.east - area.west);
    const height = Math.max(64, Math.min(1024, Math.round(width * aspect * (world ? 1 : 1.15))));
    const plan = agg.plan;
    const scale = plan?.average ? { low: plan.low, high: plan.high } : null;
    const rows = agg.rows.filter(([lon, lat, value]) => (!scale || value !== null) && inside(area, lon, lat))
      .map(([lon, lat, value]) => [lon, lat, scale ? value : 1]);
    const token = {};
    agg.token = token;
    const picture = await heat(rows, area, width, height, rampStops(scale ? plan.ramp : "heat", agg.tint), scale);
    if (st.agg !== agg || agg.token !== token || !picture) return;
    // The worker usually hands back an encoded PNG. Raw pixels (no OffscreenCanvas) go through a canvas
    // that Cesium takes as it is, so nothing is encoded on the main thread either way.
    let url;
    if (picture instanceof Blob) url = URL.createObjectURL(picture);
    else {
      const node = document.createElement("canvas");
      node.width = width; node.height = height;
      node.getContext("2d").putImageData(new ImageData(picture, width, height), 0, 0);
      url = await new Promise((resolve) => node.toBlob((blob) => resolve(blob && URL.createObjectURL(blob)), "image/png"));
      if (!url || st.agg !== agg || agg.token !== token) return;
    }
    const provider = new Cesium.SingleTileImageryProvider({
      url, tileWidth: width, tileHeight: height,
      rectangle: Cesium.Rectangle.fromDegrees(area.west, area.south, area.east, area.north),
    });
    const layer = new Cesium.ImageryLayer(provider, { alpha: st.opacity ?? 0.9 });
    layer.panoptaUrl = url;
    const old = agg.imagery;
    agg.imagery = place(st, layer);
    agg.rect = world ? { world: true } : area;
    // The new picture fades in over the old one, then the old goes.
    if (old) setTimeout(() => { release(old); scene.requestRender(); }, 600);
    scene.requestRender();
  }

  return {
    render, clear,
    /** Rebuilds what the new view needs; called when the camera settles. */
    refresh(states) { for (const st of states) if (st.selected && st.agg) draw(st); },
    setOpacity(st, alpha) {
      if (st.agg?.imagery) { st.agg.imagery.alpha = alpha; scene.requestRender(); return true; }
      return false;
    },
  };
}


// The three commonest kinds of a cluster with their shares in eighths, and the rest together in grey.
// Rounding keeps the number of distinct bubble pictures small, so they cache well.
function kindMix(tally, count, fallback) {
  const top = [...tally].sort((a, b) => b[1] - a[1]);
  const parts = [];
  let left = 8;
  for (const [glyph, n] of top.slice(0, 3)) {
    const eighths = Math.min(left, Math.max(1, Math.round((n / count) * 8)));
    if (!eighths) break;
    parts.push([kindColor(glyph, fallback), eighths]);
    left -= eighths;
  }
  if (left > 0) parts.push([top.length > 3 ? OTHER : parts.at(-1)[0], left]);
  return parts.map(([color, eighths]) => [color, eighths / 8]);
}
