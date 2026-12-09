// Reads the roads of one z14 vector tile off the main thread, for the traffic simulation.
//
// In:  {id, x, y, z, roadsUrl, flowUrl?}
// Out: {id, roads: [{cls, oneway, coords: Float64Array [lon, lat, ...]}], flow: [{level, closed, coords}]}
//
// Roads come from the OpenMapTiles "transportation" layer (OpenFreeMap). Tunnels are left out (cars
// would drive through hillsides) and so are paths, tracks, rail and ferries. With a TomTom key, the
// live flow tile for the same place gives each road segment its current relative speed.

import { readLayer } from "../city-mvt.js";

const DRIVABLE = new Set(["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service", "busway"]);

function toLonLat(parts, x, y, z, extent) {
  const n = 2 ** z;
  return parts.map((part) => {
    const out = new Float64Array(part.length);
    for (let i = 0; i < part.length; i += 2) {
      const mx = (x + part[i] / extent) / n;
      const my = (y + part[i + 1] / extent) / n;
      out[i] = mx * 360 - 180;
      out[i + 1] = (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI;
    }
    return out;
  });
}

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

async function bytes(url) {
  const response = await fetch(url);
  if (response.status === 404 || response.status === 204) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

self.onmessage = async ({ data: { id, x, y, z, roadsUrl, flowUrl } }) => {
  try {
    const sub = (url) => url.replace("{z}", z).replace("{x}", x).replace("{y}", y);
    const [roadBytes, flowBytes] = await Promise.all([
      bytes(sub(roadsUrl)),
      flowUrl ? flowTile(flowUrl, x, y, z) : null,
    ]);
    const roads = [];
    if (roadBytes) {
      const layer = readLayer(roadBytes, "transportation", 2);
      for (const feature of layer.features) {
        const p = feature.properties;
        if (!DRIVABLE.has(p.class) || p.brunnel === "tunnel" || p.ramp === 1 && p.class === "service") continue;
        for (const coords of toLonLat(feature.rings, x, y, z, layer.extent)) {
          if (coords.length >= 4) roads.push({ cls: p.class, oneway: Number(p.oneway) || 0, coords });
        }
      }
    }
    const flow = [];
    if (flowBytes) {
      // Only flow segments near this road tile (TomTom's tile covers 16 of ours).
      const n = 2 ** z, pad = 0.15;
      const lonOf = (v) => (v / n) * 360 - 180;
      const latOf = (v) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * v) / n))) * 180) / Math.PI;
      const west = lonOf(x - pad), east = lonOf(x + 1 + pad), north = latOf(y - pad), south = latOf(y + 1 + pad);
      const near = (c) => { for (let i = 0; i < c.length; i += 2) if (c[i] >= west && c[i] <= east && c[i + 1] >= south && c[i + 1] <= north) return true; return false; };
      const layer = readLayer(flowBytes.bytes, "Traffic flow", 2);
      for (const feature of layer.features) {
        const level = Number(feature.properties.traffic_level);
        const closed = Boolean(feature.properties.road_closure);
        if (!Number.isFinite(level) && !closed) continue;
        for (const coords of toLonLat(feature.rings, flowBytes.fx, flowBytes.fy, FLOW_ZOOM, layer.extent)) if (near(coords)) flow.push({ level: Number.isFinite(level) ? level : 0, closed, coords });
      }
    }
    self.postMessage({ id, roads, flow }, roads.map((r) => r.coords.buffer));
  } catch (error) {
    self.postMessage({ id, error: String(error && error.message || error) });
  }
};
