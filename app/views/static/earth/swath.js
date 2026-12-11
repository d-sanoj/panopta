// Where an imaging satellite's sensor sees the ground: its swath (the strip its standard mode images)
// and its reach (as far to either side as it can point), as bands across its ground track.
//
// Pure: no Cesium, no page. On a sphere. A band is a signed cross-track distance in km, positive to the
// right of the direction of flight. The geometry is adapted from MIT-licensed prior work (THIRD_PARTY_NOTICES.md):
// ground range from an off-nadir angle, off-nadir from an incidence angle, and radar bands.

const R_KM = 6371.0088;
const rad = (deg) => (deg * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
/** A radar strip wider than this times its published width is where it can be placed, not one swath. */
export const RADAR_SWATH_SPREAD = 1.5;

/** Ground distance (km) from the track to where a line of sight `offNadir` degrees from straight down lands. */
export function groundRangeKm(altitudeKm, offNadir) {
  if (!(altitudeKm > 0) || !Number.isFinite(offNadir)) return null;
  const eta = rad(offNadir);
  const sine = ((R_KM + altitudeKm) / R_KM) * Math.sin(eta);
  if (Math.abs(sine) > 1) return null;
  return R_KM * (Math.asin(sine) - eta);
}

/** Off-nadir angle (degrees) that meets the ground at `incidence` degrees from the local vertical. */
export function offNadirForIncidence(altitudeKm, incidence) {
  if (!(altitudeKm > 0) || !Number.isFinite(incidence)) return null;
  return deg(Math.asin((R_KM / (R_KM + altitudeKm)) * Math.sin(rad(incidence))));
}

const incidenceRangeKm = (altitudeKm, incidence) => {
  const eta = offNadirForIncidence(altitudeKm, incidence);
  return eta == null ? null : groundRangeKm(altitudeKm, eta);
};
const sideBand = (side, near, far) => (side === "left" ? { fromKm: -far, toKm: -near } : { fromKm: near, toKm: far });

function radarBand(side, altitudeKm, range) {
  if (!Array.isArray(range) || range.length !== 2) return null;
  const near = incidenceRangeKm(altitudeKm, range[0]);
  const far = incidenceRangeKm(altitudeKm, range[1]);
  return near == null || far == null || far <= near ? null : sideBand(side, near, far);
}

/**
 * The bands a sensor covers at an altitude: { swath: Band[], reach: Band[] }.
 * A strip or agile imager: the swath centred under the track, the reach as far as it points either side.
 * A side-looking radar: the swath between its standard mode's incidence angles on the side it usually
 * looks, the reach over its whole incidence range on each side it can look. Geostationary: nothing.
 */
export function swathBands(sensor, altitudeKm) {
  const none = { swath: [], reach: [] };
  if (!sensor) return none;
  const mode = sensor.imagingMode ?? (sensor.type !== "SAR" ? "continuous_pushbroom" : null);
  if (mode === "continuous_pushbroom" || mode === "tasked_agile") {
    const width = sensor.swathKm;
    const reach = groundRangeKm(altitudeKm, sensor.maxOffNadirDeg);
    return {
      swath: width > 0 ? [{ fromKm: -width / 2, toKm: width / 2 }] : [],
      reach: reach > 0 ? [{ fromKm: -reach, toKm: reach }] : [],
    };
  }
  if (mode !== "side_looking_sar" || !sensor.lookSide || !Array.isArray(sensor.incidenceDeg)) return none;
  const sides = sensor.lookSide === "both" ? ["right", "left"] : [sensor.lookSide];
  const swathSide = sensor.lookSide === "both" ? sensor.usualLookSide ?? null : sensor.lookSide;
  const band = swathSide && sensor.standardIncidenceDeg ? radarBand(swathSide, altitudeKm, sensor.standardIncidenceDeg) : null;
  const swath = band && sensor.swathKm > 0 && band.toKm - band.fromKm <= RADAR_SWATH_SPREAD * sensor.swathKm ? [band] : [];
  return { swath, reach: sides.map((side) => radarBand(side, altitudeKm, sensor.incidenceDeg)).filter(Boolean) };
}

/** Initial great-circle bearing from [lon, lat] to [lon, lat], degrees clockwise from north. */
export function bearing([lon1, lat1], [lon2, lat2]) {
  const p1 = rad(lat1), p2 = rad(lat2), dl = rad(lon2 - lon1);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** The point `km` from [lon, lat] along `bearingDeg`. */
export function destination([lon, lat], bearingDeg, km) {
  const d = km / R_KM, b = rad(bearingDeg), p1 = rad(lat), l1 = rad(lon);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [((deg(l2) + 540) % 360) - 180, deg(p2)];
}

/**
 * A band along a track as ground polygons, split where it crosses the antimeridian or the track has a gap.
 * `track` is [[lon, lat, altKm, seconds], ...]; returns arrays of [lon, lat] rings (closed).
 */
export function bandPolygons(track, band, { stepSeconds = 30 } = {}) {
  const left = [], right = [];
  const rings = [];
  const flush = () => {
    if (left.length >= 2) rings.push([...left, ...right.reverse(), left[0]]);
    left.length = 0; right.length = 0;
  };
  for (let i = 0; i < track.length; i++) {
    const here = track[i];
    const ahead = track[Math.min(track.length - 1, i + 1)];
    const behind = track[Math.max(0, i - 1)];
    const course = i < track.length - 1 ? bearing(here, ahead) : bearing(behind, here);
    const a = destination(here, course + 90, band.fromKm);
    const b = destination(here, course + 90, band.toKm);
    const previous = left.at(-1);
    const gap = i > 0 && here[3] - track[i - 1][3] > stepSeconds * 4;
    if (previous && (gap || Math.abs(a[0] - previous[0]) > 180 || Math.abs(b[0] - right.at(-1)[0]) > 180)) flush();
    left.push(a);
    right.push(b);
  }
  flush();
  return rings;
}
