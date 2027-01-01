// Where a city or national 3D model covers the ground, as plain functions (no Cesium), so the scene and
// the tests share them.

// National building models load below this camera height (metres) inside their country.
export const NATIONAL_HEIGHT = 25000;

/** Whether a lon/lat lies inside a ring of [lon, lat] points (even-odd rule). */
export function inRing(ring, lon, lat) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether a city mesh covers a lon/lat: its country outline when it has one, else ~35 km around its center. */
export function meshCovers(entry, { lon, lat }) {
  if (entry.area) return entry.area.some((ring) => inRing(ring, lon, lat));
  return Math.abs(lat - entry.latitude) < 0.32 && Math.abs(lon - entry.longitude) < 0.38;
}

/**
 * Whether a 3D model is failing: its server can answer for the model and then refuse its tiles. A gap in a model
 * that works also misses a few tiles, so one that has drawn something is given more chances.
 */
export function modelHealth({ never = 8, after = 30 } = {}) {
  let drawn = false, misses = 0;
  return {
    loaded(hasShape) { if (hasShape) { drawn = true; misses = 0; } },
    /** True when the model should be given up. */
    failed() { misses++; return misses >= (drawn ? after : never); },
    /** The same, once nothing more is on its way. */
    finished() { return !drawn && misses > 0; },
  };
}
