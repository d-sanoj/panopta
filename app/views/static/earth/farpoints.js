// Every position of a layer that is only read near the view (services/positions.py), so that it can be drawn
// from far away as the same clusters every other layer has, and nothing jumps when the layer itself loads.
//
// These points know where they are and nothing else. As soon as the layer has answered for the ground near
// the view, its own things take the place of the points they stand for, and the rest stay around them.

const NOTHING = Object.freeze({});
const SAME = 2e-4; // degrees (about 20 m): both lists come from one source, and differ only by rounding
const ROW = 1e7; // more squares than there are from pole to pole
const KM_PER_DEGREE = 111.32;

/** The server's list as points a layer can draw. `far` marks them: there is no card to open for one. */
export function unpack({ at, scale }) {
  const points = new Array(at.length >> 1);
  for (let i = 0; i < points.length; i++) {
    points[i] = { type: "Feature", far: true, geometry: { type: "Point", coordinates: [at[2 * i + 1] / scale, at[2 * i] / scale] }, properties: NOTHING };
  }
  return points;
}

/**
 * The far points that nothing loaded stands in for. `loaded` are the layer's own features, read around `from`
 * ({ lon, lat }), and `reach` says how far around it they go: { km } or { box: [east, north] } in degrees. Without either,
 * a point goes when something loaded is at its place.
 */
export function remaining(points, loaded, from, { km = null, box = null } = {}) {
  if (!loaded?.length) return points;
  if (from && (km || box)) {
    const north = box ? box[1] : km / KM_PER_DEGREE;
    const east = box ? box[0] : km / (KM_PER_DEGREE * Math.max(0.05, Math.cos((from.lat * Math.PI) / 180)));
    return points.filter(({ geometry: { coordinates: [lon, lat] } }) => {
      const away = Math.abs(((lon - from.lon + 540) % 360) - 180);
      return Math.abs(lat - from.lat) > north || away > east;
    });
  }
  const taken = new Set();
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const { geometry } of loaded) {
    if (geometry?.type !== "Point") continue;
    const [lon, lat] = geometry.coordinates;
    west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, lat); north = Math.max(north, lat);
    taken.add(Math.round((lon + 180) / SAME) * ROW + Math.round((lat + 90) / SAME));
  }
  return points.filter(({ geometry: { coordinates: [lon, lat] } }) => {
    if (lon < west - SAME || lon > east + SAME || lat < south - SAME || lat > north + SAME) return true;
    const at = Math.round((lon + 180) / SAME) * ROW + Math.round((lat + 90) / SAME);
    for (let x = -ROW; x <= ROW; x += ROW) for (let y = -1; y <= 1; y++) if (taken.has(at + x + y)) return false;
    return true;
  });
}
