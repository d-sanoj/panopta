// Where the globe opens when the address names no view: Earth turned to face the visitor.
// It opens at once on a guess from the browser's time zone (no prompt, nothing sent anywhere), then asks the
// browser for its location and, if the answer comes before the visitor has moved the camera, turns the globe
// there. The answer is kept in this browser only, so later visits open on it straight away.

// The pill rows' fixed places (sidebar.css): the top row ends 54 px down and the foot row starts 51 px up. The whole
// globe sits between them with 10 px clear of each, so this is the band it may fill.
export const PILL_BANDS = { top: 64, bottom: 61, side: 20 };

/**
 * Camera height at which the whole globe just fills the room between the pill rows, for this window's size. The
 * globe's edge is the tangent from the eye: at distance d its half-angle is asin(R / d), and that angle spans the
 * wanted number of pixels through the vertical field of view.
 * @param {{ fovy: number }} frustum
 * @param {number} radius metres
 * @param {{ width: number, height: number }} view the canvas in CSS pixels
 */
export function openingHeight({ fovy }, radius, { width, height }, bands = PILL_BANDS) {
  const across = Math.max(120, Math.min(height - bands.top - bands.bottom, width - 2 * bands.side));
  const tangent = Math.tan(fovy / 2) * (across / height);
  return radius * (Math.hypot(1, 1 / tangent) - 1);
}

/** The same height for a live viewer, from its canvas. */
export function wholeGlobeHeight(Cesium, viewer) {
  const canvas = viewer.scene.canvas;
  return openingHeight(viewer.camera.frustum, Cesium.Ellipsoid.WGS84.maximumRadius,
    { width: canvas.clientWidth || innerWidth, height: canvas.clientHeight || innerHeight });
}

const SAVED_KEY = "panopta.start-place";
const SAVED_FOR_MS = 30 * 24 * 3600 * 1000;
// Past these latitudes the opening view would show mostly ice and the globe's edge.
const MAX_LAT = 55;

const clampLat = (lat) => Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
const wrapLon = (lon) => (lon >= -180 && lon < 180 ? lon : ((((lon + 180) % 360) + 360) % 360) - 180);

/**
 * The best opening centre without asking: a remembered location if it is recent, else the longitude the time
 * zone implies (15 degrees an hour) at the home latitude.
 * @param {{ offsetMinutes: number, saved?: {lon:number, lat:number, at:number}|null, home: {longitude:number, latitude:number}, now?: number }} input
 *   offsetMinutes is Date#getTimezoneOffset(): minutes to add to local time to get UTC (west is positive).
 */
export function guessStart({ offsetMinutes, saved = null, home, now = Date.now() }) {
  if (saved && Number.isFinite(saved.lon) && Number.isFinite(saved.lat) && now - (saved.at ?? 0) < SAVED_FOR_MS) {
    return { lon: wrapLon(saved.lon), lat: clampLat(saved.lat), source: "saved" };
  }
  if (Number.isFinite(offsetMinutes)) {
    return { lon: wrapLon((-offsetMinutes / 60) * 15), lat: clampLat(home.latitude), source: "timezone" };
  }
  return { lon: wrapLon(home.longitude), lat: clampLat(home.latitude), source: "home" };
}

/** A browser fix turned into an opening centre (clamped so the globe still fills the view). */
export function startFromFix(coords) {
  return { lon: wrapLon(coords.longitude), lat: clampLat(coords.latitude), source: "browser" };
}

function readSaved(storage) {
  try { return JSON.parse(storage?.getItem(SAVED_KEY) ?? "null"); } catch { return null; }
}

/**
 * Open the globe facing the visitor.
 * @param {{ Cesium: any, viewer: any, home: {longitude:number, latitude:number}, geolocation?: Geolocation, storage?: Storage }} deps
 */
export function openFacingVisitor({ Cesium, viewer, home, geolocation = globalThis.navigator?.geolocation, storage = globalThis.localStorage }) {
  const height = wholeGlobeHeight(Cesium, viewer);
  const start = guessStart({ offsetMinutes: new Date().getTimezoneOffset(), saved: readSaved(storage), home });
  viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(start.lon, start.lat, height) });
  if (!geolocation?.getCurrentPosition) return start;
  const opened = Cesium.Cartesian3.clone(viewer.camera.positionWC);
  geolocation.getCurrentPosition((fix) => {
    const place = startFromFix(fix.coords);
    try { storage?.setItem(SAVED_KEY, JSON.stringify({ lon: place.lon, lat: place.lat, at: Date.now() })); } catch { /* private mode */ }
    // Once the visitor has moved the globe, the view is theirs: never pull it back.
    if (Cesium.Cartesian3.distance(opened, viewer.camera.positionWC) > 1) return;
    viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(place.lon, place.lat, height), duration: 1.6 });
  }, () => { /* refused or unavailable: the time-zone guess stands */ },
  { enableHighAccuracy: false, timeout: 10000, maximumAge: 3600 * 1000 });
  return start;
}
