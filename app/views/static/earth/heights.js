// Things that stand or fly at a real height above the ground: meteor streaks 80 to 120 km up, and wind
// turbines with their hub height and rotor size. The general layer engine flattens shapes onto the ground,
// which would lay a meteor's path along the surface, so these layers get this small renderer instead.
//
// It is deliberately light: one PolylineCollection and one BillboardCollection per layer, no entities, no
// per-frame callbacks. Heights above the terrain are read once from the tiles Cesium already holds.

import { Cesium } from "./scene.js";
import * as icons from "./icons.js";
import { pointTint } from "./layermodel.js";

// A shape counts as airborne when any of its points is at least this high (metres). Survey lines and
// building outlines that carry a small height stay with the ground renderer.
export const AIRBORNE_METRES = 1000;
const HUB = "Hub height (m)";
const ROTOR = "Rotor diameter (m)";

const lineParts = (geometry) => geometry?.type === "LineString" ? [geometry.coordinates]
  : geometry?.type === "MultiLineString" ? geometry.coordinates : [];

/** Whether a feature is a path through the air: a line with a third coordinate high above the ground. */
export function isAirborne(feature) {
  return lineParts(feature?.geometry).some((line) => Array.isArray(line)
    && line.some((point) => Array.isArray(point) && Number(point[2]) >= AIRBORNE_METRES));
}

/** A line's points as the flat [lon, lat, height, ...] list Cesium wants, skipping broken points.
 * Points without a height keep the height of the point before them (or sit on the ellipsoid). */
export function flatHeights(line) {
  const out = [];
  let last = 0;
  for (const point of line ?? []) {
    if (!Array.isArray(point)) continue;
    const [lon, lat] = point;
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90) continue;
    const height = Number(point[2]);
    if (Number.isFinite(height)) last = height;
    out.push(lon, lat, last);
  }
  return out;
}

/** A wind turbine's position and size, or null when the feature is not a turbine with a known hub height. */
export function towerOf(feature) {
  if (feature?.geometry?.type !== "Point") return null;
  const [lon, lat] = feature.geometry.coordinates ?? [];
  const hub = Number(feature.properties?.[HUB]);
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || !(hub > 0) || hub > 300) return null;
  const rotor = Number(feature.properties?.[ROTOR]);
  return { lon, lat, hub, rotor: rotor > 0 && rotor < 400 ? rotor : null };
}

/** Whether this renderer should draw a layer: any airborne path, or (for point layers) turbine towers. */
export function wantsLayer(features) {
  let towers = 0;
  for (const feature of features ?? []) {
    if (isAirborne(feature)) return true;
    if (towerOf(feature)) towers += 1;
  }
  return towers > 0 && towers === features.length;
}

export function createHeights(earth, layers) {
  const { scene } = earth.viewer;
  const byLayer = new Map(); // layer id → { lines, icons }
  const colors = new Map();
  const colorOf = (css, alpha) => {
    const key = `${css}|${alpha}`;
    if (!colors.has(key)) colors.set(key, Cesium.Color.fromCssColorString(css).withAlpha(alpha));
    return colors.get(key);
  };
  const scratch = new Cesium.Cartographic();
  // The ground under a point from the terrain already loaded; 0 (the ellipsoid) where none is loaded yet.
  const groundAt = (lon, lat) => {
    scratch.longitude = Cesium.Math.toRadians(lon);
    scratch.latitude = Cesium.Math.toRadians(lat);
    scratch.height = 0;
    const height = scene.globe.getHeight(scratch);
    return Number.isFinite(height) ? height : 0;
  };

  function remove(id) {
    const entry = byLayer.get(id);
    if (!entry) return;
    scene.primitives.remove(entry.lines);
    scene.primitives.remove(entry.icons);
    byLayer.delete(id);
  }

  layers.register({
    match: (_layer, features) => wantsLayer(features),
    billboards: (st) => byLayer.get(st.layer.id)?.icons,
    render(st, features) {
      const { layer } = st;
      remove(layer.id);
      const entry = {
        lines: scene.primitives.add(new Cesium.PolylineCollection()),
        icons: scene.primitives.add(new Cesium.BillboardCollection({ scene })),
      };
      byLayer.set(layer.id, entry);
      const fallback = layer.color || "#9ad8ff";
      for (const feature of features) {
        const pick = { layerId: layer.id, feature };
        const css = pointTint(feature.properties, fallback);
        const tower = towerOf(feature);
        if (tower) {
          // A mast from the ground to the hub, and a ring the size of the rotor at the hub.
          const base = groundAt(tower.lon, tower.lat);
          entry.lines.add({
            positions: Cesium.Cartesian3.fromDegreesArrayHeights([tower.lon, tower.lat, base, tower.lon, tower.lat, base + tower.hub]),
            width: 2, material: Cesium.Material.fromType("Color", { color: colorOf(css, 0.9) }), id: pick,
          });
          const size = tower.rotor ? Math.max(10, Math.min(28, tower.rotor / 5)) : 14;
          entry.icons.add({
            position: Cesium.Cartesian3.fromDegrees(tower.lon, tower.lat, base + tower.hub),
            image: icons.ring(css, 44), width: size, height: size, id: pick,
            scaleByDistance: new Cesium.NearFarScalar(500, 1.6, 6e4, 0.4),
            disableDepthTestDistance: 2e4,
          });
          continue;
        }
        const parts = lineParts(feature.geometry);
        const material = Cesium.Material.fromType("Color", { color: colorOf(css, 0.95) });
        for (const line of parts) {
          const flat = flatHeights(line);
          if (flat.length < 6) continue;
          entry.lines.add({ positions: Cesium.Cartesian3.fromDegreesArrayHeights(flat), width: 2.2, material, id: pick });
          // A dot where the streak ended (the last point the cameras saw).
          const end = flat.length - 3;
          entry.icons.add({
            position: Cesium.Cartesian3.fromDegrees(flat[end], flat[end + 1], flat[end + 2]),
            image: icons.dot(css, 16), width: 8, height: 8, id: pick,
            scaleByDistance: new Cesium.NearFarScalar(2e4, 1.4, 2e7, 0.5),
          });
        }
      }
      earth.viewer.scene.requestRender();
    },
    clear(st) {
      remove(st.layer.id);
      earth.viewer.scene.requestRender();
    },
  });

  return { layers: () => [...byLayer.keys()] };
}
