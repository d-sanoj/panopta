// 3D buildings everywhere, with no key: OpenStreetMap building footprints and heights from the
// OpenFreeMap vector tiles (z14), extruded on the terrain. One Cesium primitive per tile, loaded around
// the camera when it is low enough to see buildings, and dropped when the camera moves away.
// With a Cesium ion token, Cesium OSM Buildings (scene.js) or Google photoreal tiles replace this.

import { Cesium } from "./scene.js";
import { readLayer } from "../city-mvt.js";

const Z = 14;
const MAX_HEIGHT = 5000; // camera height (m) above which no buildings load
const KEEP = 48; // tiles kept in memory
const PALETTE = ["#d9d4c7", "#cfc8b8", "#c4c9cf", "#e3ddd0", "#b9bfc6", "#d6cbb5", "#c9c2b5", "#aeb7c0"];

function tileOf(lon, lat) {
  const n = 2 ** Z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const rad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return [x, y];
}

function toLonLat(x, y, px, py, extent) {
  const n = 2 ** Z;
  const lon = ((x + px / extent) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / extent)) / n))) * 180) / Math.PI;
  return [lon, lat];
}

function hash(n) {
  n = (n ^ 61) ^ (n >>> 16);
  n = (n + (n << 3)) | 0;
  n ^= n >>> 4;
  n = Math.imul(n, 0x27d4eb2d);
  return (n ^ (n >>> 15)) >>> 0;
}

// Split MVT rings into polygons: an outer ring (positive area in tile space) followed by its holes.
function polygons(rings) {
  const out = [];
  for (const ring of rings) {
    let area = 0;
    // Surveyor's formula in tile coordinates; the MVT spec makes exterior rings positive.
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) area += ring[j] * ring[i + 1] - ring[i] * ring[j + 1];
    if (area > 0 || !out.length) out.push([ring]);
    else out.at(-1).push(ring);
  }
  return out;
}

export function createBuildings(earth, { tilesUrl }) {
  const { viewer, scene } = earth;
  const tiles = new Map(); // "x/y" → { primitive, status, used }
  let template = null;
  let enabled = true;
  let busy = 0;
  const queue = [];

  async function templateUrl() {
    if (template) return template;
    const tilejson = await (await fetch(tilesUrl)).json();
    template = tilejson.tiles[0];
    return template;
  }

  async function build(key, x, y) {
    const entry = tiles.get(key);
    try {
      const url = (await templateUrl()).replace("{z}", Z).replace("{x}", x).replace("{y}", y);
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { extent, features } = readLayer(new Uint8Array(await response.arrayBuffer()), "building");
      if (entry.cancelled) return;
      const parts = [];
      for (const feature of features) {
        const p = feature.properties;
        if (p.hide_3d === true || p.hide_3d === "true") continue;
        const height = Math.max(3, Number(p.render_height) || 0);
        const base = Math.min(height - 1, Math.max(0, Number(p.render_min_height) || 0));
        for (const rings of polygons(feature.rings)) {
          const outer = rings[0];
          if (outer.length < 6) continue;
          let cx = 0, cy = 0;
          for (let i = 0; i < outer.length; i += 2) { cx += outer[i]; cy += outer[i + 1]; }
          cx /= outer.length / 2; cy /= outer.length / 2;
          const toPositions = (ring) => {
            const flat = [];
            for (let i = 0; i < ring.length; i += 2) flat.push(...toLonLat(x, y, ring[i], ring[i + 1], extent));
            return Cesium.Cartesian3.fromDegreesArray(flat);
          };
          parts.push({
            id: feature.id, height, base, center: toLonLat(x, y, cx, cy, extent),
            hierarchy: new Cesium.PolygonHierarchy(toPositions(outer), rings.slice(1).map((hole) => new Cesium.PolygonHierarchy(toPositions(hole)))),
            colour: p.colour,
          });
        }
      }
      if (!parts.length) { entry.status = "empty"; return; }
      // Ground height under each building, from the terrain in use.
      const ground = parts.map((part) => Cesium.Cartographic.fromDegrees(part.center[0], part.center[1]));
      try { await Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, ground); } catch { /* flat */ }
      if (entry.cancelled) return;
      const instances = parts.map((part, index) => {
        const g = Number.isFinite(ground[index].height) ? ground[index].height : 0;
        let css = part.colour && /^#|^rgb|^[a-z]+$/i.test(part.colour) ? part.colour : PALETTE[hash(part.id ?? index) % PALETTE.length];
        let colour;
        try { colour = Cesium.Color.fromCssColorString(css) ?? Cesium.Color.LIGHTGRAY; } catch { colour = Cesium.Color.LIGHTGRAY; }
        return new Cesium.GeometryInstance({
          geometry: new Cesium.PolygonGeometry({
            polygonHierarchy: part.hierarchy,
            height: g + part.base - (part.base ? 0 : 2), // sink 2 m so slopes never show a gap under the walls
            extrudedHeight: g + part.height,
            vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT,
          }),
          attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(colour) },
          id: { kind: "building", properties: { title: "Building", "Height (m)": Math.round(part.height), "OSM id": part.id } },
        });
      });
      entry.primitive = scene.primitives.add(new Cesium.Primitive({
        geometryInstances: instances,
        appearance: new Cesium.PerInstanceColorAppearance({ translucent: false, closed: true }),
        asynchronous: true,
        releaseGeometryInstances: true,
        shadows: Cesium.ShadowMode.ENABLED,
      }));
      entry.primitive.show = visible();
      entry.status = "ok";
      // The geometry builds on worker threads over the next frames: keep drawing until it appears.
      earth.governor?.burst(2500);
    } catch (error) {
      console.warn("Buildings tile failed", key, error);
      entry.status = "error";
      entry.retryAt = Date.now() + 20000;
    }
  }

  function pump() {
    while (busy < 6 && queue.length) {
      const { key, x, y } = queue.shift();
      const entry = tiles.get(key);
      if (!entry || entry.cancelled) continue;
      busy++;
      build(key, x, y).finally(() => { busy--; pump(); });
    }
  }

  function drop(key) {
    const entry = tiles.get(key);
    if (!entry) return;
    entry.cancelled = true;
    if (entry.primitive) scene.primitives.remove(entry.primitive);
    tiles.delete(key);
  }

  function plan() {
    if (!enabled) return;
    const height = earth.cameraHeight();
    if (height > MAX_HEIGHT) return;
    const { lon, lat } = earth.center();
    const [cx, cy] = tileOf(lon, lat);
    const pitch = Cesium.Math.toDegrees(viewer.camera.pitch);
    const reach = height < 700 ? 1 : height < 2500 && pitch < -35 ? 2 : 3;
    const wanted = [];
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) wanted.push([cx + dx, cy + dy, dx * dx + dy * dy]);
    wanted.sort((a, b) => a[2] - b[2]);
    const now = Date.now();
    queue.length = 0;
    for (const [x, y] of wanted) {
      const key = `${x}/${y}`;
      const entry = tiles.get(key);
      if (entry && !(entry.status === "error" && now > entry.retryAt)) { entry.used = now; continue; }
      if (entry) drop(key);
      tiles.set(key, { status: "loading", used: now });
      queue.push({ key, x, y });
    }
    pump();
    if (tiles.size > KEEP) {
      const old = [...tiles.entries()].sort((a, b) => a[1].used - b[1].used).slice(0, tiles.size - KEEP);
      for (const [key] of old) drop(key);
    }
  }

  viewer.camera.moveEnd.addEventListener(plan);
  // Buildings fade out of the picture above ~8 km, where loaded tiles would show as square patches.
  let high = false;
  const visible = () => enabled && !earth.photoreal?.show && !high;
  function sync() { for (const entry of tiles.values()) if (entry.primitive) entry.primitive.show = visible(); }
  viewer.camera.changed.addEventListener(() => {
    const height = earth.cameraHeight();
    if (high !== height > 8000) { high = height > 8000; sync(); }
    if (height < MAX_HEIGHT) plan();
  });
  viewer.camera.percentageChanged = 0.2;

  return {
    get enabled() { return enabled; },
    setEnabled(on) {
      enabled = on;
      sync();
      if (on) plan();
    },
    // Photoreal tiles carry their own buildings; hide these while they show.
    sync,
    get count() { return [...tiles.values()].filter((entry) => entry.status === "ok").length; },
    plan,
    tiles,
  };
}
