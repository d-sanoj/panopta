// Geometry for things drawn like the real thing: runway strips and their markings, sleepers along a track,
// lines laid densely enough to follow the ground. Pure functions on [lon, lat] points; nothing here touches
// Cesium or the page, so it is tested on its own.

const R = 6371008.8;
const RAD = Math.PI / 180;

/** Metres per degree of longitude and latitude at a latitude. */
export function metresPerDegree(lat) {
  return { x: R * RAD * Math.cos(lat * RAD), y: R * RAD };
}

/** Great-circle distance in metres. */
export function distance([lon1, lat1], [lon2, lat2]) {
  const dLat = (lat2 - lat1) * RAD, dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Heading in degrees clockwise from north, from a to b (flat approximation; fine over a runway's length). */
export function heading(a, b) {
  const m = metresPerDegree((a[1] + b[1]) / 2);
  const deg = Math.atan2((b[0] - a[0]) * m.x, (b[1] - a[1]) * m.y) / RAD;
  return (deg + 360) % 360;
}

/** A point moved `along` metres towards `deg` and `across` metres to its right. */
export function offset([lon, lat], deg, along, across = 0) {
  const m = metresPerDegree(lat);
  const h = deg * RAD;
  const east = Math.sin(h) * along + Math.cos(h) * across;
  const north = Math.cos(h) * along - Math.sin(h) * across;
  return [lon + east / m.x, lat + north / m.y];
}

/** The line moved `across` metres to its right (negative: left), each point along the bisector of its two
 *  neighbouring segments, so parallel rails keep their spacing round curves. */
export function parallel(line, across) {
  if (!Array.isArray(line) || line.length < 2) return line ?? [];
  return line.map((point, i) => {
    const before = line[Math.max(0, i - 1)], after = line[Math.min(line.length - 1, i + 1)];
    return offset(point, heading(before, after), 0, across);
  });
}

/** The line with extra points so no step is longer than `step` metres, so it can follow the terrain. */
export function densify(line, step) {
  if (!Array.isArray(line) || line.length < 2) return line ?? [];
  const out = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const pieces = Math.max(1, Math.ceil(distance(a, b) / step));
    for (let k = 1; k <= pieces; k++) {
      const t = k / pieces;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/** Points every `spacing` metres along a line, each with its heading: where sleepers or piers go. */
export function along(line, spacing, limit = Infinity, start = spacing / 2) {
  const out = [];
  let carry = start;
  for (let i = 1; i < line.length && out.length < limit; i++) {
    const a = line[i - 1], b = line[i];
    const length = distance(a, b);
    if (length <= 0) continue;
    const deg = heading(a, b);
    let at = carry;
    while (at <= length && out.length < limit) {
      const t = at / length;
      out.push({ at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], heading: deg, index: i - 1, t });
      at += spacing;
    }
    carry = at - length;
  }
  return out;
}

/** Heights along a bridge: a straight run between its two ends, so it stands over the valley. */
export function bridgeHeights(heights) {
  const n = heights.length;
  if (n < 2) return heights.slice();
  const first = heights[0], last = heights[n - 1];
  return heights.map((_, i) => first + (last - first) * (i / (n - 1)));
}

/** A rectangle of `width` metres around the segment a→b, as a closed ring. */
export function stripRing(a, b, width) {
  const deg = heading(a, b);
  const half = width / 2;
  const ring = [offset(a, deg, 0, -half), offset(b, deg, 0, -half), offset(b, deg, 0, half), offset(a, deg, 0, half)];
  return [...ring, ring[0]];
}

/** Whether a runway surface is paved, so it gets painted markings. */
export const paved = (surface) => ["asphalt", "concrete", "unknown", undefined, null, ""].includes(surface);

/**
 * Painted markings for a paved runway from end a to end b, `width` metres wide, as short white bars
 * [from, to, barWidth]: threshold "piano keys", the centre line dashes, aiming points and side stripes,
 * scaled down sensibly for narrow strips. ICAO Annex 14 sizes.
 */
export function runwayMarks(a, b, width) {
  const length = distance(a, b);
  if (!(length > 200) || !(width >= 10)) return [];
  const deg = heading(a, b);
  const back = (deg + 180) % 360;
  const marks = [];
  const bar = (from, dir, startAlong, endAlong, across, barWidth) =>
    marks.push([offset(from, dir, startAlong, across), offset(from, dir, endAlong, across), barWidth]);
  // Threshold keys: 30 m long, as many 1.8 m stripes as the width allows, 6 m in from each end.
  const keys = width >= 45 ? 12 : width >= 30 ? 8 : width >= 23 ? 6 : 4;
  const spread = Math.min(width - 6, keys * 3.6);
  for (const [end, dir] of [[a, deg], [b, back]]) {
    for (let k = 0; k < keys; k++) {
      const across = -spread / 2 + (spread * (k + 0.5)) / keys;
      if (Math.abs(across) < 1.6) continue; // the centre line runs between the two middle keys
      bar(end, dir, 6, 36, across, 1.8);
    }
    // Aiming point: two broad bars 400 m in (less on short runways).
    if (length > 1200) {
      const at = Math.min(400, length / 4);
      for (const side of [-1, 1]) bar(end, dir, at, at + 45, side * Math.min(width / 2 - 4, 9), Math.min(10, width / 5));
    }
  }
  // Centre line: 30 m dashes with 20 m gaps, from behind the threshold keys and designators.
  const clear = 36 + 30;
  for (let s = clear; s + 30 <= length - clear; s += 50) bar(a, deg, s, s + 30, 0, Math.max(0.45, Math.min(0.9, width / 50)));
  // Side stripes along both edges.
  for (const side of [-1, 1]) bar(a, deg, 0, length, side * (width / 2 - 1), 0.9);
  return marks;
}

/** Where a runway's numbers go: just inside each threshold, read from the approach. */
export function designators(a, b, ends) {
  const [first, second] = String(ends ?? "").split("|");
  const deg = heading(a, b);
  const out = [];
  if (first) out.push({ at: offset(a, deg, 52), text: first, heading: deg });
  if (second) out.push({ at: offset(b, (deg + 180) % 360, 52), text: second, heading: (deg + 180) % 360 });
  return out;
}

/** The lines of a line feature's geometry. */
export function linesOf(geometry) {
  if (geometry?.type === "LineString") return [geometry.coordinates];
  if (geometry?.type === "MultiLineString") return geometry.coordinates;
  return [];
}

/** The outer rings of an area feature's geometry. */
export function ringsOf(geometry) {
  if (geometry?.type === "Polygon") return geometry.coordinates.slice(0, 1);
  if (geometry?.type === "MultiPolygon") return geometry.coordinates.map((polygon) => polygon[0]);
  return [];
}

/** The nearest distance in metres from a point to any vertex of the lines (cheap; lines are densified). */
export function nearestVertex(lines, point) {
  let best = Infinity;
  for (const line of lines) for (const p of line) best = Math.min(best, distance(p, point));
  return best;
}

const SUBSTANCE_COLORS = {
  gas: "#f5c542", natural_gas: "#f5c542", oil: "#9b6a3c", crude_oil: "#9b6a3c", fuel: "#d07a3a", water: "#3fa9f5",
  sewage: "#8a7a5a", wastewater: "#8a7a5a", rainwater: "#6bb6d6", heat: "#ff6b6b", hot_water: "#ff6b6b", steam: "#ff9a8a",
  hydrogen: "#9ad0ff", carbon_dioxide: "#b9b9b9",
};
export const SURFACE_COLORS = {
  asphalt: "#3d4046", concrete: "#7b7d80", unknown: "#4a4d52", grass: "#5f8f4e", gravel: "#9c8f78", dirt: "#8a6d4f",
  sand: "#cdb98a", snow: "#e9eef2", water: "#2f7fbf", metal: "#6f7680",
};

/**
 * How a line is drawn from further out: {color, width (pixels), dash (pixels, or 0), casing (color or null),
 * casingWidth}. Close up, rail and above-ground pipes also get real 3D bodies (see ways.js).
 */
export function lineStyle(properties = {}, layerColor = "#cccccc") {
  const draw = properties._draw;
  if (draw === "rail") {
    const kind = properties._kind;
    const minor = Boolean(properties._service) || ["industrial", "military", "test"].includes(properties._usage);
    if (properties._tunnel || kind === "subway") return { color: "#8e949c", width: 1, dash: 10, casing: null };
    if (kind === "tram") return { color: "#c67d74", width: 1, railStroke: true, alpha: 0.85, dash: 0, casing: null };
    if (kind === "construction") return { color: "#9aa0a6", width: 1, dash: 6, casing: null };
    const tracks = Number(properties._tracks) || 1;
    // A single stroke keeps parallel routes legible without alternating high-contrast bands.
    return { color: minor ? "#b8b0a2" : "#e1c69e", width: minor ? 0.85 : tracks > 1 ? 1.65 : 1.25,
      railStroke: true,
      dash: 0, casing: null, alpha: minor ? 0.65 : 0.88 };
  }
  if (draw === "bus") return { color: properties._tint || layerColor, width: 3.5, dash: 0, casing: "#ffffff", casingWidth: 6.5 };
  if (draw === "ferry") return { color: "#6fc3ff", width: 2.5, dash: 16, casing: null };
  if (draw === "pipeline") {
    const color = SUBSTANCE_COLORS[properties._substance] ?? layerColor;
    return properties._buried
      ? { color, width: 2.2, dash: 12, casing: null }
      : { color, width: 3, dash: 0, casing: "#1c1f24", casingWidth: 5 };
  }
  if (draw === "cable") return { color: properties._cable === "power" ? "#ff9f43" : "#c48cff", width: 1.6, dash: 8, casing: null };
  if (draw === "boundary") return properties._level === 1
    ? { color: "#f2e6b8", width: 2, dash: 0, casing: "#1b1d22", casingWidth: 3.5 }
    : { color: "#e7d9a8", width: 1.1, dash: 0, casing: null, alpha: 0.65 };
  if (draw === "taxiway") return { color: "#f2c94c", width: 1.5, dash: 0, casing: null };
  return { color: properties._tint || layerColor, width: 2.4, dash: 0, casing: null };
}

/** An airspace volume's floor and ceiling in metres above the ellipsoid, given the ground under it. */
export function airspaceBand(properties = {}, ground = 0) {
  const floor = Number(properties._floor) || 0;
  const ceiling = Number(properties._ceiling) || floor + 900;
  const low = properties._floor_agl ? ground + floor : Math.max(floor, ground);
  const high = properties._ceiling_agl ? ground + ceiling : ceiling;
  return { low, high: Math.max(high, low + 30) };
}
