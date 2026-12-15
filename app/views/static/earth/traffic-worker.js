// Builds the roads of one z14 vector tile for the traffic simulation, entirely off the main thread.
//
// In:  {id, x, y, z, roadsUrl, demUrl (the z13 elevation tile holding this one), flowUrl?}
// Out: {id, roads: [{cls, oneway, coords, pos, cum, startKey, endKey}], flow: [{level, closed, coords}]}
//   coords  Float64Array lon, lat, ...           (degrees)
//   pos     Float64Array x, y, z, ...            (Earth-fixed metres, on the ground + LIFT)
//   cum     Float64Array distance along the road (km) at each vertex
//
// Roads come from the OpenMapTiles "transportation" layer (OpenFreeMap). Tunnels are left out (cars
// would drive through hillsides) and so are paths, tracks, rail and ferries. Heights come from the
// z13 Terrarium elevation tile the globe itself draws from (usually already in the HTTP cache). With a
// TomTom key, the live flow tile for the area gives each road segment its current relative speed.

import { readLayer } from "../city-mvt.js";

const DRIVABLE = new Set(["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service", "busway"]);
const DEM_ZOOM = 13;
const LIFT = 7; // metres above the ground, so the car never sinks into the drawn terrain
const A = 6378137, E2 = 6.69437999014e-3; // WGS84
const RAD = Math.PI / 180;

async function bytes(url) {
  const response = await fetch(url, { mode: "cors", credentials: "omit" });
  if (response.status === 404 || response.status === 204) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

// --- Elevation -------------------------------------------------------------------------------------
const canvas = new OffscreenCanvas(256, 256);
const ctx = canvas.getContext("2d", { willReadFrequently: true });
const dems = new Map(); // url → Promise<Float32Array | null>; four road tiles share one
function dem(url) {
  if (dems.has(url)) return dems.get(url);
  const promise = (async () => {
    try {
      const response = await fetch(url, { mode: "cors", credentials: "omit" });
      if (!response.ok) return null;
      const bitmap = await createImageBitmap(await response.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
      ctx.clearRect(0, 0, 256, 256);
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      const rgba = ctx.getImageData(0, 0, 256, 256).data;
      const h = new Float32Array(256 * 256);
      for (let i = 0, p = 0; i < h.length; i++, p += 4) h[i] = Math.max(0, rgba[p] * 256 + rgba[p + 1] + rgba[p + 2] / 256 - 32768);
      return h;
    } catch { return null; }
  })();
  dems.set(url, promise);
  if (dems.size > 24) dems.delete(dems.keys().next().value);
  return promise;
}

// --- Geometry -----------------------------------------------------------------------------------------
const nodeKey = (lon, lat) => `${Math.round(lon * 1e5)},${Math.round(lat * 1e5)}`;

function distanceKm(lon1, lat1, lon2, lat2) {
  const x = (lon2 - lon1) * RAD * Math.cos(((lat1 + lat2) / 2) * RAD);
  return Math.hypot(x, (lat2 - lat1) * RAD) * 6371;
}

// Earth-fixed position of a point (the same geodetic formula Cesium uses).
function ecef(lon, lat, h, out, i) {
  const l = lon * RAD, p = lat * RAD, sp = Math.sin(p), cp = Math.cos(p);
  const n = A / Math.sqrt(1 - E2 * sp * sp);
  out[i] = (n + h) * cp * Math.cos(l);
  out[i + 1] = (n + h) * cp * Math.sin(l);
  out[i + 2] = (n * (1 - E2) + h) * sp;
}

self.onmessage = async ({ data: { id, x, y, z, roadsUrl, demUrl, flowUrl } }) => {
  try {
    const sub = (url, zz, xx, yy) => url.replace("{z}", zz).replace("{x}", xx).replace("{y}", yy);
    const shift = z - DEM_ZOOM;
    const [roadBytes, heights, flowBytes] = await Promise.all([
      bytes(sub(roadsUrl, z, x, y)),
      demUrl ? dem(demUrl) : null,
      flowUrl ? flowTile(flowUrl, x, y, z) : null,
    ]);

    // Height at a point inside this tile: bilinear in the z13 tile's pixels.
    const n13 = 2 ** DEM_ZOOM;
    const ox = (x >> shift) / n13, oy = (y >> shift) / n13;
    const heightAt = (mx, my) => {
      if (!heights) return 0;
      const px = Math.min(255, Math.max(0, (mx - ox) * n13 * 256 - 0.5));
      const py = Math.min(255, Math.max(0, (my - oy) * n13 * 256 - 0.5));
      const x0 = Math.floor(px), y0 = Math.floor(py), x1 = Math.min(255, x0 + 1), y1 = Math.min(255, y0 + 1);
      const tx = px - x0, ty = py - y0;
      const top = heights[y0 * 256 + x0] * (1 - tx) + heights[y0 * 256 + x1] * tx;
      const bottom = heights[y1 * 256 + x0] * (1 - tx) + heights[y1 * 256 + x1] * tx;
      return top * (1 - ty) + bottom * ty;
    };

    const roads = [];
    const transfer = [];
    if (roadBytes) {
      const layer = readLayer(roadBytes, "transportation", 2);
      const n = 2 ** z, extent = layer.extent;
      const interior = new Set();
      const endpoints = new Map();
      const endpointCounts = new Map();
      const vertexKey = (part, i) => part[i] + "," + part[i + 1];
      const inside = (part, i) => {
        const px = part[i], py = part[i + 1];
        // A clipped or buffered tile edge is not a real end of a street.
        return px > 16 && py > 16 && px < extent - 16 && py < extent - 16;
      };
      for (const feature of layer.features) {
        const props = feature.properties;
        if (!DRIVABLE.has(props.class) || props.brunnel === "tunnel") continue;
        for (const part of feature.rings) {
          const count = part.length / 2;
          if (count < 2) continue;
          const end = part.length - 2;
          const startVertex = vertexKey(part, 0), endVertex = vertexKey(part, end);
          for (const key of [startVertex, endVertex]) endpointCounts.set(key, (endpointCounts.get(key) ?? 0) + 1);
          for (let i = 2; i < end; i += 2) interior.add(vertexKey(part, i));
          const coords = new Float64Array(part.length);
          const pos = new Float64Array(count * 3);
          const cum = new Float64Array(count);
          for (let i = 0; i < count; i++) {
            const mx = (x + part[2 * i] / extent) / n;
            const my = (y + part[2 * i + 1] / extent) / n;
            const lon = mx * 360 - 180;
            const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) / RAD;
            coords[2 * i] = lon; coords[2 * i + 1] = lat;
            ecef(lon, lat, heightAt(mx, my) + LIFT, pos, 3 * i);
            if (i) cum[i] = cum[i - 1] + distanceKm(coords[2 * i - 2], coords[2 * i - 1], lon, lat);
          }
          if (cum[count - 1] < 0.02) continue;
          const half = cum[count - 1] / 2;
          let m = 1;
          while (m < count - 1 && cum[m] < half) m++;
          const road = { cls: props.class, oneway: Number(props.oneway) || 0, coords, pos, cum, midLon: coords[2 * m], midLat: coords[2 * m + 1],
            startKey: nodeKey(coords[0], coords[1]), endKey: nodeKey(coords[end], coords[end + 1]),
            startLocal: inside(part, 0), endLocal: inside(part, end) };
          endpoints.set(road, [startVertex, endVertex]);
          roads.push(road);
          transfer.push(coords.buffer, pos.buffer, cum.buffer);
        }
      }
      // Short connectors and streets joining the middle of another line still make a junction.
      for (const [road, [start, end]] of endpoints) {
        road.startLocal &&= endpointCounts.get(start) === 1 && !interior.has(start);
        road.endLocal &&= endpointCounts.get(end) === 1 && !interior.has(end);
      }
    }

    const flow = [];
    if (flowBytes) {
      // Only flow segments near this road tile (TomTom's tile covers 16 of ours).
      const n = 2 ** z, pad = 0.15;
      const lonOf = (v) => (v / n) * 360 - 180;
      const latOf = (v) => Math.atan(Math.sinh(Math.PI * (1 - (2 * v) / n))) / RAD;
      const west = lonOf(x - pad), east = lonOf(x + 1 + pad), north = latOf(y - pad), south = latOf(y + 1 + pad);
      const layer = readLayer(flowBytes.bytes, "Traffic flow", 2);
      const fn = 2 ** FLOW_ZOOM;
      for (const feature of layer.features) {
        const level = Number(feature.properties.traffic_level);
        const closed = Boolean(feature.properties.road_closure);
        if (!Number.isFinite(level) && !closed) continue;
        for (const part of feature.rings) {
          const coords = new Float64Array(part.length);
          let near = false;
          for (let i = 0; i < part.length; i += 2) {
            const lon = ((flowBytes.fx + part[i] / layer.extent) / fn) * 360 - 180;
            const lat = latOf(((flowBytes.fy + part[i + 1] / layer.extent) / fn) * n);
            coords[i] = lon; coords[i + 1] = lat;
            if (lon >= west && lon <= east && lat >= south && lat <= north) near = true;
          }
          if (near) flow.push({ level: Number.isFinite(level) ? level : 0, closed, coords });
        }
      }
    }
    self.postMessage({ id, roads, flow }, transfer);
  } catch (error) {
    self.postMessage({ id, error: String(error && error.message || error) });
  }
};

// Live flow at z12 (one TomTom tile covers 16 road tiles), kept two minutes, TomTom's own refresh.
const FLOW_ZOOM = 12;
const flowCache = new Map(); // "x/y" → {at, promise}
function flowTile(flowUrl, x, y, z) {
  const shift = z - FLOW_ZOOM;
  const fx = x >> shift, fy = y >> shift;
  const key = `${fx}/${fy}`;
  const hit = flowCache.get(key);
  if (hit && Date.now() - hit.at < 120_000) return hit.promise;
  const url = new URL(flowUrl.replace("{z}", FLOW_ZOOM).replace("{x}", fx).replace("{y}", fy), self.location.origin).href;
  const promise = bytes(url).then((b) => b && { bytes: b, fx, fy }).catch(() => null);
  flowCache.set(key, { at: Date.now(), promise });
  if (flowCache.size > 64) flowCache.delete(flowCache.keys().next().value);
  return promise;
}
