// The area that holds a set of points, as [west, south, east, north] in degrees. Pure, so it can be tested.

/**
 * The smallest box around `points` ([lon, lat]). It may cross the date line, in which case west is greater than
 * east: quakes at Fiji and Tonga frame the Pacific, not the whole world. `least` is its smallest side, so a single
 * point (or several in one spot) still leaves room around it.
 */
export function boundsOf(points, least = 0.4) {
  const valid = points.filter((p) => p && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (!valid.length) return null;
  const lons = valid.map(([lon]) => ((lon + 540) % 360) - 180).sort((a, b) => a - b);
  // The widest empty stretch of longitude is what the box leaves out.
  let gap = lons[0] + 360 - lons.at(-1), west = lons[0], east = lons.at(-1);
  for (let i = 1; i < lons.length; i++) {
    if (lons[i] - lons[i - 1] > gap) { gap = lons[i] - lons[i - 1]; west = lons[i]; east = lons[i - 1]; }
  }
  let south = Math.min(...valid.map((p) => p[1])), north = Math.max(...valid.map((p) => p[1]));
  const width = west <= east ? east - west : east + 360 - west;
  if (width < least) { west -= (least - width) / 2; east += (least - width) / 2; }
  if (north - south < least) { const add = (least - (north - south)) / 2; south -= add; north += add; }
  const wrap = (lon) => (lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon);
  return [wrap(west), Math.max(-89, south), wrap(east), Math.min(89, north)];
}

/** The box with `share` of its size added on every side; a box wider than the globe becomes the whole globe. */
export function padded([west, south, east, north], share = 0.15) {
  const width = west <= east ? east - west : east + 360 - west;
  const dx = width * share, dy = (north - south) * share;
  if (width + 2 * dx >= 359) return [-180, Math.max(-89, south - dy), 180, Math.min(89, north + dy)];
  const wrap = (lon) => (lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon);
  return [wrap(west - dx), Math.max(-89, south - dy), wrap(east + dx), Math.min(89, north + dy)];
}

/**
 * The box to frame so that `box` lands in the free part of the screen, between panels that cover the shares `left`
 * and `right` of its width. `aspect` is the screen's width over its height. Very wide boxes are left as they are:
 * the whole globe cannot be moved aside.
 */
export function framed(box, { left = 0, right = 0, aspect = 1.6 } = {}) {
  const free = 1 - left - right;
  if (free >= 0.98 || free < 0.15) return box;
  const [west, south, east, north] = box;
  const width = west <= east ? east - west : east + 360 - west;
  const squeeze = Math.max(0.2, Math.cos(((south + north) / 2) * (Math.PI / 180)));
  const span = Math.max(width / free, ((north - south) * aspect) / squeeze);
  if (span > 150) return box;
  const start = west + width / 2 - span * (left + free / 2);
  const wrap = (lon) => (lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon);
  return [wrap(start), south, wrap(start + span), north];
}
