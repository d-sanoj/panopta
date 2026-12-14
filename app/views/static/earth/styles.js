// Draws a point layer as a summary of its markers: clusters with counts, hexagons by count or by
// average value, or a heat map. The binning is in stylemodel.js; the heat map is painted in a worker
// so a big layer never stalls the globe. Summaries are rebuilt only when the data changes or the view
// settles somewhere that needs other cells, never while the camera moves.

import { Cesium } from "./scene.js";
import * as icons from "./icons.js";
import { glyphFor, featureGlyph } from "./glyphmap.js";
import { cellSize, clusterGrid, countLabel, heatImage, hexbin, hexCorners, normalize, rampAt, rampStops } from "./stylemodel.js";
import { pointTint } from "./layermodel.js";

const WORLD = { west: -180, south: -85, east: 180, north: 85 };
// Close enough to the ground that only the part in view is binned (and painted, for heat).
const REGIONAL = 3.5e6;
const MAX_HEXES = 5000;

export function createStyler(earth, { place, unplace }) {
  const { viewer, scene } = earth;
  let worker = null, workerFailed = false, jobs = 0;
  const waiting = new Map(); // job id -> resolve

  function heat(points, rect, width, height, stops) {
    // A worker keeps the splatting off the main thread; without one (old browsers) it runs here.
    if (!worker && !workerFailed) {
      try {
        worker = new Worker(new URL("./style-worker.js", import.meta.url), { type: "module" });
        worker.onmessage = ({ data }) => { waiting.get(data.id)?.(data.rgba); waiting.delete(data.id); };
        worker.onerror = () => { workerFailed = true; worker?.terminate(); worker = null; for (const resolve of waiting.values()) resolve(null); waiting.clear(); };
      } catch { workerFailed = true; }
    }
    if (!worker) return Promise.resolve(heatImage(points, rect, width, height, stops));
    const flat = new Float32Array(points.length * 3);
    for (let i = 0; i < points.length; i++) {
      flat[i * 3] = points[i][0]; flat[i * 3 + 1] = points[i][1]; flat[i * 3 + 2] = points[i][2] ?? 1;
    }
    const id = ++jobs;
    return new Promise((resolve) => {
      waiting.set(id, resolve);
      worker.postMessage({ id, flat, rect, width, height, stops }, [flat.buffer]);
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

  function clear(st) {
    const agg = st.agg;
    if (!agg) return;
    agg.token = null;
    if (agg.billboards) scene.primitives.remove(agg.billboards);
    if (agg.ground) scene.groundPrimitives.remove(agg.ground);
    if (agg.pending) scene.groundPrimitives.remove(agg.pending);
    if (agg.imagery) unplace(agg.imagery);
    st.agg = null;
    scene.requestRender();
  }

  /** Draws `points` (features) of a layer in an aggregate style. */
  function render(st, points, style, plan, valueKey) {
    const tint = st.layer.color || "#7be5fb";
    const rows = points.map((feature) => {
      const [lon, lat] = feature.geometry.coordinates;
      const value = valueKey ? Number(feature.properties?.[valueKey]) : NaN;
      return [lon, lat, Number.isFinite(value) ? value : undefined];
    });
    const agg = st.agg && st.agg.style === style ? st.agg : (clear(st), st.agg = { style });
    agg.rows = rows;
    agg.points = points;
    agg.plan = plan;
    agg.tint = tint;
    agg.covered = null;
    agg.size = null;
    draw(st);
  }

  function draw(st) {
    const agg = st.agg;
    if (!agg) return;
    const height = earth.cameraHeight();
    const view = viewRect(0);
    if (agg.style === "heat") return drawHeat(st, agg, view);
    const size = cellSize(height) * (agg.style === "cluster" ? 1 : 0.8);
    // The same cells over the same ground: nothing to rebuild.
    if (agg.size === size && (covers(agg.covered, view) || agg.covered?.world)) return;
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
    for (const cell of clusterGrid(subset, size)) {
      if (cell.count === 1) {
        const feature = agg.points[keep[cell.indices[0]]];
        const [lon, lat] = feature.geometry.coordinates;
        const color = pointTint(feature.properties, agg.tint);
        const image = icons.glyph(featureGlyph(st.layer.id, feature.properties, lat) ?? layerGlyph, color, 22);
        agg.billboards.add({
          position: Cesium.Cartesian3.fromDegrees(lon, lat, 0), image, width: image.width / 2, height: image.height / 2,
          color: Cesium.Color.WHITE.withAlpha(opacity), id: { layerId: st.layer.id, feature },
          scaleByDistance: new Cesium.NearFarScalar(2e3, 1.1, 2e7, 0.45), disableDepthTestDistance: 3e5,
        });
        continue;
      }
      const diameter = Math.round(26 + Math.min(18, Math.log2(cell.count) * 2.6));
      const image = icons.bubble(countLabel(cell.count), agg.tint, diameter);
      agg.billboards.add({
        position: Cesium.Cartesian3.fromDegrees(cell.lon, cell.lat, 0), image, width: diameter, height: diameter,
        color: Cesium.Color.WHITE.withAlpha(opacity), disableDepthTestDistance: 3e5,
        id: { kind: "cluster", layerId: st.layer.id, count: cell.count, west: cell.west, south: cell.south, east: cell.east, north: cell.north },
      });
    }
    scene.requestRender();
  }

  function drawHexes(st, agg, keep, size) {
    let bins = hexbin(keep.map((i) => agg.rows[i]), size);
    // Too many cells for one batch: use bigger ones (each step quarters the count, roughly).
    while (bins.length > MAX_HEXES) { size *= 2; bins = hexbin(keep.map((i) => agg.rows[i]), size); agg.size = size; }
    const byValue = agg.style === "hexvalue" && agg.plan;
    const stops = rampStops(byValue ? agg.plan.ramp : "heat", agg.tint);
    const counts = bins.map((bin) => bin.count).sort((a, b) => a - b);
    const top = counts[Math.floor(counts.length * 0.97)] || 1;
    const opacity = 0.62 * (st.opacity ?? 1);
    const instances = [];
    for (const bin of bins) {
      let t;
      if (byValue) {
        if (!bin.valued) continue;
        t = normalize(bin.sum / bin.valued, agg.plan.low, agg.plan.high);
      } else t = Math.log1p(bin.count) / Math.log1p(top);
      const corners = hexCorners(bin, size);
      const color = Cesium.Color.fromBytes(...rampAt(stops, 0.12 + t * 0.88), Math.round(255 * opacity));
      const lons = corners.map((c) => c[0]), lats = corners.map((c) => c[1]);
      instances.push(new Cesium.GeometryInstance({
        geometry: new Cesium.PolygonGeometry({ polygonHierarchy: new Cesium.PolygonHierarchy(Cesium.Cartesian3.fromDegreesArray(corners.flat())) }),
        attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(color) },
        id: { kind: "cluster", layerId: st.layer.id, count: bin.count, mean: bin.valued ? bin.sum / bin.valued : null,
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
    const rows = agg.rows.filter(([lon, lat]) => inside(area, lon, lat))
      .map(([lon, lat, value]) => [lon, lat, plan && Number.isFinite(value) ? 0.25 + normalize(value, plan.low, plan.high) : 1]);
    const token = {};
    agg.token = token;
    const rgba = await heat(rows, area, width, height, rampStops(plan?.ramp === "seq" || !plan ? "heat" : plan.ramp, agg.tint));
    if (st.agg !== agg || agg.token !== token || !rgba) return;
    const node = document.createElement("canvas");
    node.width = width; node.height = height;
    node.getContext("2d").putImageData(new ImageData(rgba, width, height), 0, 0);
    const provider = new Cesium.SingleTileImageryProvider({
      url: node.toDataURL("image/png"), tileWidth: width, tileHeight: height,
      rectangle: Cesium.Rectangle.fromDegrees(area.west, area.south, area.east, area.north),
    });
    const layer = new Cesium.ImageryLayer(provider, { alpha: st.opacity ?? 0.9 });
    const old = agg.imagery;
    agg.imagery = place(st, layer);
    agg.rect = world ? { world: true } : area;
    // The new picture fades in over the old one, then the old goes.
    if (old) setTimeout(() => { unplace(old); scene.requestRender(); }, 600);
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

