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

const RAD = Math.PI / 180, EARTH = 6371000;

/** The largest empty rectangles of a screen, as { x, y, w, h }: the places between the panels, each as wide and tall
 * as it can be. `panels` are { left, top, right, bottom } in pixels. */
export function clearings(width, height, panels, margin = 20) {
  let free = [{ left: 0, top: 0, right: width, bottom: height }];
  for (const panel of panels) {
    free = free.flatMap((room) => {
      const p = { left: panel.left - margin, top: panel.top - margin, right: panel.right + margin, bottom: panel.bottom + margin };
      if (p.left >= room.right || p.right <= room.left || p.top >= room.bottom || p.bottom <= room.top) return [room];
      return [{ ...room, right: p.left }, { ...room, left: p.right }, { ...room, bottom: p.top }, { ...room, top: p.bottom }];
    }).filter((room) => room.right - room.left >= 160 && room.bottom - room.top >= 160);
    free = free.filter((room, at) => !free.some((other, i) => i !== at && other.left <= room.left && other.top <= room.top
      && other.right >= room.right && other.bottom >= room.bottom && (i < at || other.right - other.left > room.right - room.left || other.bottom - other.top > room.bottom - room.top)));
  }
  return free.map((room) => ({ x: room.left, y: room.top, w: room.right - room.left, h: room.bottom - room.top }));
}

/** The points along the edge of a box, for framing the whole of it. */
export function edgeOf([west, south, east, north]) {
  const span = west <= east ? east - west : east + 360 - west;
  return [0, 0.25, 0.5, 0.75, 1].flatMap((x) => [0, 0.5, 1].map((y) => [west + span * x, south + (north - south) * y]));
}

/**
 * Where a camera looking straight down, north up, sees these points ([lon, lat]) between the panels:
 * { lon, lat, height }, from the clearing that lets it come closest. Places too far apart for any one clearing
 * (India and Japan beside an open panel) get the view that keeps the most of them clear of the panels. Null when
 * they go round the globe. `focal` is the distance to the picture plane in pixels.
 */
export function viewOf(points, { width, height, focal, panels = [] }) {
  const box = boundsOf(points, 0);
  if (!box) return null;
  const [west, south, east, north] = box, span = west <= east ? east - west : east + 360 - west;
  if (span > 170) return null;
  const every = Math.max(1, Math.floor(points.length / 240));
  const reach = points.filter((p) => p && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  const spots = [...["lon", "lat"].flatMap((_, axis) => { const order = [...reach].sort((a, b) => a[axis] - b[axis]); return [order[0], order.at(-1)]; }), ...reach.filter((_, at) => at % every === 0)]
    .map(([lon, lat]) => [lon * RAD, lat * RAD, Math.sin(lat * RAD), Math.cos(lat * RAD)]);
  const place = (camera, up, [lon, , sin, cos]) => {
    const turn = Math.cos(lon - camera.lon), sinC = Math.sin(camera.lat), cosC = Math.cos(camera.lat);
    const facing = sinC * sin + cosC * cos * turn;
    if (facing < EARTH / (EARTH + up) + 0.02) return null; // a little inside the horizon, where things are still readable
    const scale = focal * EARTH / (up + EARTH * (1 - facing));
    return [width / 2 + scale * cos * Math.sin(lon - camera.lon), height / 2 - scale * (cosC * sin - sinC * cos * turn)];
  };
  const extent = (camera, up) => {
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const spot of spots) {
      const at = place(camera, up, spot);
      if (!at) return null;
      left = Math.min(left, at[0]); right = Math.max(right, at[0]); top = Math.min(top, at[1]); bottom = Math.max(bottom, at[1]);
    }
    return { left, right, top, bottom };
  };
  const middle = { lon: (west + span / 2) * RAD, lat: ((south + north) / 2) * RAD };
  let best = null;
  for (const room of clearings(width, height, panels)) {
    for (let up = 800; up < 3.2e7 && (!best || up < best.up); up *= 1.06) {
      const camera = { ...middle };
      let fits = null;
      for (let turn = 0; turn < 60; turn++) {
        fits = extent(camera, up);
        if (!fits) break;
        const dx = (fits.left + fits.right) / 2 - (room.x + room.w / 2), dy = (fits.top + fits.bottom) / 2 - (room.y + room.h / 2);
        if (Math.abs(dx) + Math.abs(dy) < 2) break;
        camera.lon += (0.8 * dx * up) / (focal * EARTH * Math.max(0.2, Math.cos(camera.lat)));
        camera.lat = Math.max(-1.5, Math.min(1.5, camera.lat - (0.8 * dy * up) / (focal * EARTH)));
      }
      if (!fits || fits.left < room.x - 2 || fits.right > room.x + room.w + 2 || fits.top < room.y - 2 || fits.bottom > room.y + room.h + 2) continue;
      best = { ...camera, up, clear: 1 };
      break;
    }
  }
  const hidden = ([x, y]) => x < 8 || x > width - 8 || y < 8 || y > height - 8 || panels.some((p) => x > p.left - 6 && x < p.right + 6 && y > p.top - 6 && y < p.bottom + 6);
  if (!best) {
    for (let up = 4e6; up < 2.6e7; up *= 1.15) {
      for (let dLon = -50; dLon <= 50; dLon += 5) {
        for (let dLat = -40; dLat <= 40; dLat += 5) {
          const camera = { lon: middle.lon + dLon * RAD, lat: Math.max(-1.4, Math.min(1.4, middle.lat + dLat * RAD)) };
          let shown = 0;
          for (const spot of spots) { const at = place(camera, up, spot); if (at && !hidden(at)) shown++; }
          const clear = shown / spots.length;
          // A tenth of the points more is worth half as far away again.
          const score = clear - 0.25 * Math.log(up / 4e6) / Math.log(6.5) * 0.9;
          if (!best || score > best.score) best = { ...camera, up, clear, score };
        }
      }
    }
  }
  return { lon: ((best.lon / RAD + 540) % 360) - 180, lat: best.lat / RAD, height: best.up, clear: best.clear };
}

/** How many of these points, of 1, are seen well from above. At the rim of the globe a thing is in view, but only its edge. */
function seenFromAbove(points, { lon, lat, height }) {
  const rim = EARTH / (EARTH + height), sin = Math.sin(lat * RAD), cos = Math.cos(lat * RAD);
  const well = points.filter(([x, y]) => (sin * Math.sin(y * RAD) + cos * Math.cos(y * RAD) * Math.cos((x - lon) * RAD) - rim) / (1 - rim) > 0.4);
  return well.length / Math.max(1, points.length);
}

/**
 * The view that shows the most of these points. Things all over the world have no middle worth looking at (halfway between
 * Japan and Chile is empty sea), so when no view holds them all, it is the side of the Earth where the most of them are.
 */
export function bestView(points, screen) {
  const whole = viewOf(points, screen);
  const valid = points.filter((p) => p && Number.isFinite(p[0]) && Number.isFinite(p[1])), well = whole ? seenFromAbove(valid, whole) : 0;
  if (whole?.clear >= 0.9 && well >= 0.5) return whole;
  const every = Math.max(1, Math.floor(valid.length / 300));
  const spots = valid.filter((_, at) => at % every === 0).map((point) => {
    const lon = point[0] * RAD, lat = point[1] * RAD;
    return { point, way: [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)] };
  });
  if (!spots.length) return whole;
  const cos = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], NEAR = Math.cos(48 * RAD);
  let most = [], close = -Infinity, middle = null;
  for (const { way } of spots) {
    const near = spots.filter((one) => cos(one.way, way) > NEAR), sum = near.reduce((all, one) => all + cos(one.way, way), 0) / near.length;
    if (near.length > most.length || (near.length === most.length && sum > close)) { most = near; close = sum; middle = way; }
  }
  const crowd = viewOf(most.map(({ point }) => point), screen) ?? { lon: Math.atan2(middle[1], middle[0]) / RAD, lat: Math.asin(middle[2]) / RAD, height: 1.2e7, clear: 0.9 };
  const clear = (crowd.clear * most.length) / spots.length;
  return !whole || clear > whole.clear * (well < 0.5 ? well : 1) + 0.05 ? { ...crowd, clear } : whole;
}
