// Building blocks: links and time. reach, links, timeline, swipe, front, cone. The helpers named time... also serve
// blocks-words.js.

const TIME_CASING = "rgba(8, 12, 16, 0.42)", TIME_PLATE = "rgba(16, 18, 22, 0.86)", TIME_QUIET = "#9aa3ad";

/** An option that has to be a number between two others, or an error that names it. */
function timeWithin(name, value, low, high) {
  if (typeof value !== "number" || !(value >= low && value <= high)) throw new Error(`${name} must be a number from ${low} to ${high}, not ${typeof value === "string" ? `"${value}"` : value}.`);
  return value;
}

/**
 * Thousands of places on the screen at once. project() makes several small lists for each place; this makes none, so a
 * frame stays light with 25,000 rows. After see(), `list` holds the numbers of the rows in view, in their own order.
 */
function timeSpots(rows) {
  const count = rows.length, points = new Float64Array(count * 3), read = new Float64Array(count * 3).fill(NaN), ground = new Float32Array(count), asked = new Uint8Array(count), x = new Float32Array(count), y = new Float32Array(count), scale = new Float32Array(count), list = new Int32Array(count);
  let sheet = -1;
  const spots = { x, y, scale, list, moved: false, see(margin = 0) {
    const { matrix: m, eye, width, height, focal, altitude } = view, low = altitude < 400000, [a, b, c] = RADII, ex = eye[0] / a, ey = eye[1] / b, ez = eye[2] / c, far = ex * ex + ey * ey + ez * ez - 1;
    let found = 0, room = 800; // looking up a height costs, so a long list gets its heights over a few frames
    spots.moved = false;
    if (sheet !== tiles) { sheet = tiles; asked.fill(0); }
    for (let at = 0; at < count; at++) {
      const row = rows[at], i = at * 3;
      if (row.lon !== read[i] || row.lat !== read[i + 1] || (row.height || 0) !== read[i + 2]) {
        if (!Number.isFinite(row.lon) || !Number.isFinite(row.lat)) continue;
        spots.moved ||= read[i] === read[i];
        read[i] = row.lon; read[i + 1] = row.lat; read[i + 2] = row.height || 0;
        points.set(xyz(row.lon, row.lat, Number.isFinite(row.height) ? row.height : 0), i);
      }
      const up = low && ground[at] ? 1 + ground[at] / 6371000 : 1, px = points[i] * up, py = points[i + 1] * up, pz = points[i + 2] * up;
      const tx = px / a - ex, ty = py / b - ey, tz = pz / c - ez, on = -(tx * ex + ty * ey + tz * ez);
      if (far >= 0 && on > far * 1.000001 && on * on / (tx * tx + ty * ty + tz * tz) > far) continue;
      const w = m[3] * px + m[7] * py + m[11] * pz + m[15];
      if (w <= 0) continue;
      const sx = ((m[0] * px + m[4] * py + m[8] * pz + m[12]) / w * 0.5 + 0.5) * width, sy = (0.5 - (m[1] * px + m[5] * py + m[9] * pz + m[13]) / w * 0.5) * height;
      if (sx < -margin || sy < -margin || sx > width + margin || sy > height + margin) continue;
      if (gone.length && gone.some(([lon, lat]) => lon === row.lon && lat === row.lat)) continue;
      if (low && !(row.height > 0) && asked[at] < 3 && room > 0) { room--; asked[at]++; ground[at] = groundAt(row.lon, row.lat); }
      x[at] = sx; y[at] = sy; scale[at] = focal / Math.hypot(px - eye[0], py - eye[1], pz - eye[2]);
      list[found++] = at;
    }
    return found;
  } };
  return spots;
}
/** Says of a spot whether it is the first in its small square of the screen. Thousands of dots on one another cost time and show nothing. */
function timeSieve() {
  let marks = new Uint32Array(0), turn = 0, wide = 1, cell = 3;
  return { next(size) { cell = size; wide = Math.ceil(view.width / cell) + 2; const all = wide * (Math.ceil(view.height / cell) + 2); if (marks.length < all) { marks = new Uint32Array(all); turn = 0; } turn++; },
    first(x, y) { const at = (Math.floor(y / cell) + 1) * wide + Math.floor(x / cell) + 1; if (!(at >= 0 && at < marks.length)) return true; if (marks[at] === turn) return false; marks[at] = turn; return true; } };
}
/** One round dot added to the path that is open. A tiny one is a square: nobody sees the difference, and it is much quicker. */
const timeDot = (ctx, x, y, radius) => { if (radius < 1.3) ctx.rect(x - radius, y - radius, radius * 2, radius * 2); else { ctx.moveTo(x + radius, y); ctx.arc(x, y, radius, 0, Math.PI * 2); } };

/** The parts of a line or an area as { points, closed }, with points in metres from the centre of the Earth, for timeTrace. */
function timeWays(shape) {
  const ways = [], add = (ring, closed, outer = true) => {
    const spots = ring.filter((one) => Number.isFinite(one?.[0]) && Number.isFinite(one?.[1]));
    if (spots.length < (closed ? 3 : 2)) return;
    if (closed) { // outer rings one way round and holes the other, so that many areas fill as one and holes stay open
      let twice = 0;
      for (let at = 0; at < spots.length; at++) { const [ax, ay] = spots[at], [bx, by] = spots[(at + 1) % spots.length]; twice += wrap(bx - ax) * (ay + by); }
      if (twice > 0 === outer) spots.reverse();
      if (spots[0][0] !== spots.at(-1)[0] || spots[0][1] !== spots.at(-1)[1]) spots.push(spots[0]);
    }
    const points = new Float64Array(spots.length * 3);
    spots.forEach(([lon, lat, height], at) => points.set(xyz(lon, lat, Number.isFinite(height) ? height : 0), at * 3));
    ways.push({ points, closed });
  };
  const { type, coordinates, geometries } = shape?.geometry ?? shape ?? {};
  if (Array.isArray(shape)) add(shape, false);
  else if (type === "LineString") add(coordinates, false);
  else if (type === "MultiLineString") coordinates.forEach((line) => add(line, false));
  else if (type === "Polygon") coordinates.forEach((ring, at) => add(ring, true, !at));
  else if (type === "MultiPolygon") coordinates.forEach((part) => part.forEach((ring, at) => add(ring, true, !at)));
  else if (type === "GeometryCollection") return geometries.flatMap(timeWays);
  return ways;
}
const timeRing = [];
/**
 * What trace() does, for hundreds of shapes in a frame: adds a way as it lies on the globe to the paths given. `share`
 * draws only its beginning, `lift` raises it by the height of the ground, `left` and `right` cut an area at two upright
 * lines. Says whether any of it is on this side of the Earth.
 */
function timeTrace({ points, closed }, { area = null, edge = null, lift = 0, share = 1, left = -Infinity, right = Infinity }) {
  const { matrix: m, eye, width, height } = view, [a, b, c] = RADII, grow = 1 + lift / 6371000, count = points.length / 3;
  const ex = eye[0] / a, ey = eye[1] / b, ez = eye[2] / c, far = Math.hypot(ex, ey, ez), nx = ex / far, ny = ey / far, nz = ez / far, limb = 1 / far, wide = Math.sqrt(Math.max(0, 1 - limb * limb));
  const reach = clamp(share) * (count - 1), whole = Math.min(count - 1, Math.floor(reach)), part = reach - whole, total = part > 0 ? whole + 2 : whole + 1, fill = closed && area;
  let some = false, shown = false, lastX = NaN, lastY = NaN, n = 0;
  for (let at = 0; at < total; at++) {
    const i = at * 3, back = part > 0 && at === total - 1 ? 1 - part : 0;
    let px = (points[i] - (back && (points[i] - points[i - 3]) * back)) * grow / a, py = (points[i + 1] - (back && (points[i + 1] - points[i - 2]) * back)) * grow / b, pz = (points[i + 2] - (back && (points[i + 2] - points[i - 1]) * back)) * grow / c;
    const up = px * nx + py * ny + pz * nz, qx = px - up * nx, qy = py - up * ny, qz = pz - up * nz, out = Math.hypot(qx, qy, qz), front = up >= limb || out > 1;
    if (!front) { if (!fill) { shown = false; continue; } const k = wide / (out || 1); px = qx * k + nx * limb; py = qy * k + ny * limb; pz = qz * k + nz * limb; }
    px *= a; py *= b; pz *= c;
    const w = m[3] * px + m[7] * py + m[11] * pz + m[15];
    if (w <= 0) { shown = false; continue; }
    const x = ((m[0] * px + m[4] * py + m[8] * pz + m[12]) / w * 0.5 + 0.5) * width, y = (0.5 - (m[1] * px + m[5] * py + m[9] * pz + m[13]) / w * 0.5) * height;
    if (Math.abs(x - lastX) < 0.6 && Math.abs(y - lastY) < 0.6 && at < total - 1 && front === shown) continue;
    if (fill) { timeRing[n++] = x; timeRing[n++] = y; }
    if (edge && front) { if (shown) edge.lineTo(x, y); else edge.moveTo(x, y); }
    some ||= front; shown = front; lastX = x; lastY = y;
  }
  if (!some || !fill || n < 6) return some;
  if (left === -Infinity && right === Infinity) { area.moveTo(timeRing[0], timeRing[1]); for (let at = 2; at < n; at += 2) area.lineTo(timeRing[at], timeRing[at + 1]); area.closePath(); return true; }
  // Beyond a cut the ring runs along the cut itself, which encloses nothing. It needs a corner where it crosses.
  for (let at = 0, x = timeRing[n - 2], y = timeRing[n - 1]; at < n; at += 2) {
    const nextX = timeRing[at], nextY = timeRing[at + 1];
    for (const cut of nextX > x ? [left, right] : [right, left]) if (Number.isFinite(cut) && (x < cut) !== (nextX < cut) && at) area.lineTo(cut, y + (nextY - y) * (cut - x) / (nextX - x));
    if (at) area.lineTo(clamp(nextX, left, right), nextY); else area.moveTo(clamp(nextX, left, right), nextY);
    x = nextX; y = nextY;
  }
  area.closePath();
  return true;
}

/** A color for each row: the same for all, from a function, by the kinds in a field, or along a ramp by the numbers in it. */
function timeColors(rows, color, { ramp = "heat", fallback = RAMPS.kinds[0] } = {}) {
  if (color == null || (typeof color === "string" && !rows.some((row) => row[color] != null))) {
    const one = color ?? fallback;
    try { rgbaOf(one); } catch { throw new Error(`color "${one}" is neither a CSS color nor a field of these rows. Their fields: ${Object.keys(rows[0] ?? {}).slice(0, 20).join(", ")}.`); }
    return { of: () => one, list: [one], legend: [] };
  }
  if (typeof color === "function") { const all = rows.map((row, at) => color(row, at) ?? fallback), list = [...new Set(all)]; list.forEach(rgbaOf); return { of: (at) => all[at], list, legend: [] }; }
  if (typeof color !== "string") throw new Error("color is a CSS color, the name of a field, or a function that gives a CSS color for a row.");
  const numbers = rows.map((row) => finite(row[color])), scale = scaleOf(numbers);
  if (rows.every((row, at) => row[color] == null || Number.isFinite(numbers[at])) && new Set(numbers).size > 5) {
    const tint = rampAt(ramp), list = Array.from({ length: 8 }, (_, at) => cssOf(tint(at / 7)));
    return { of: (at) => list[Math.round(scale(numbers[at]) * 7)], list, legend: timeLegend(ramp, scale, color.replaceAll("_", " ")) };
  }
  const tally = new Map();
  for (const row of rows) { const name = String(row[color] ?? "unknown"); tally.set(name, (tally.get(name) ?? 0) + 1); }
  const names = [...tally.keys()].sort((a, b) => tally.get(b) - tally.get(a)), few = kindsOf(names.slice(0, 5)), colorOf = (name) => few.get(name) ?? TIME_QUIET;
  return { of: (at) => colorOf(String(rows[at][color] ?? "unknown")), list: [...few.values(), ...(names.length > 5 ? [TIME_QUIET] : [])], legend: [...[...few].map(([meaning, tint]) => ({ meaning, color: tint })), ...(names.length > 5 ? [{ meaning: "others", color: TIME_QUIET }] : [])] };
}
const timeLegend = (ramp, { low, high }, what = "") => (Number.isFinite(low) && Number.isFinite(high) ? [0, 0.5, 1].map((share) => ({ meaning: `${numberText(mix(low, high, share))}${what ? ` ${what}` : ""}`, color: cssOf(rampAt(ramp)(share)) })) : []);

/** A box that names keep off, told among Panopta's panels. `own` says that a block put it there. */
const timeBox = () => Object.assign([-1e6, -1e6, -1e6, -1e6], { own: true });
const timeShelf = [];
/**
 * Room for a bar or a card at the bottom of the free part of the map. Those of several blocks stand above one another and
 * beside Panopta's panels, and names keep off them.
 */
let timeRooms = 0;
function timeRoom(most, height) {
  const one = { height, box: timeBox() }, id = `room-${++timeRooms}`;
  timeShelf.push(one);
  const painter = onCanvas("field", () => {
    const { left, right, bottom } = view.free;
    let low = bottom - 10, from = left + 4, to = right - 4;
    for (const other of timeShelf) { if (other === one) break; low -= other.height + 8; }
    for (const panel of view.panels) if (!panel.own && panel[3] > low - one.height && panel[1] < low && panel[2] > left && panel[0] < right) { if ((panel[0] + panel[2]) / 2 < (left + right) / 2) from = Math.max(from, panel[2] + 8); else to = Math.min(to, panel[0] - 8); }
    if (to - from < 220) { from = left + 4; to = right - 4; }
    const width = Math.max(120, Math.min(most, to - from)), start = Math.max(from, Math.min((left + right - width) / 2, to - width));
    one.box[0] = start; one.box[1] = low - one.height; one.box[2] = start + width; one.box[3] = low;
    if (!view.panels.includes(one.box)) view.panels.push(one.box);
    cover(id, one.box);
  });
  return { get box() { return one.box; }, set height(value) { one.height = value; }, remove() { timeShelf.splice(timeShelf.indexOf(one), 1); painter.remove(); } };
}

let timeSerial = 0;
/**
 * Something that plays from 0 to 1 and the bar that shows where it is. The block's painter asks share(frame) first in every
 * frame and says through `wake` how to start again. `words(share)` is the text at the end of the bar, `bars` a small
 * picture of how much happens when.
 */
function timePlayer({ seconds, loop = false, words, widest, bars = null, stops = 0 }) {
  const id = `time-${++timeSerial}`, room = timeRoom(560, 46), accent = RAMPS.kinds[0];
  let at = 0, last = null, playing = true, held = false, chosen = false, quiet = false, rest = 0, wide = 0, from = 0, to = 1;
  const player = { wake: () => {}, get moves() { return playing && !held && !quiet; },
    share({ time, calm }) {
      quiet = calm;
      if (calm && !chosen) return 1; // all of it at once, until the person takes the handle
      if (counting) return at;
      const passed = last === null ? 0 : clamp(time - last, 0, 0.25);
      last = time;
      if (playing && !held && !calm) {
        if (at < 1) at = Math.min(1, at + passed / seconds);
        else if (!loop) playing = false;
        else if ((rest += passed) > 1.6) { rest = 0; at = 0; }
      }
      return at;
    },
    remove() { room.remove(); painter.remove(); } };
  const painter = onCanvas("words", ({ ctx, grip, calm }) => {
    const [left, top, right, bottom] = room.box, middle = (top + bottom) / 2, now = calm && !chosen ? 1 : at;
    ctx.font = `600 13px ${LETTERS}`;
    wide ||= ctx.measureText(widest).width;
    from = left + (calm ? 18 : 52); to = right - wide - 28;
    ctx.fillStyle = TIME_PLATE; ctx.beginPath(); ctx.roundRect(left, top, right - left, bottom - top, 11); ctx.fill(); ctx.lineWidth = 1; ctx.strokeStyle = "rgba(255, 255, 255, 0.12)"; ctx.stroke();
    if (!calm) {
      const x = left + 26, run = playing && !(at === 1 && !loop);
      ctx.fillStyle = "rgba(255, 255, 255, 0.12)"; ctx.beginPath(); ctx.arc(x, middle, 14, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#ffffff"; ctx.beginPath();
      if (run) { ctx.rect(x - 4.5, middle - 5, 3, 10); ctx.rect(x + 1.5, middle - 5, 3, 10); } else { ctx.moveTo(x - 3.5, middle - 6); ctx.lineTo(x + 6, middle); ctx.lineTo(x - 3.5, middle + 6); ctx.closePath(); }
      ctx.fill();
      grip(`${id}-play`, { left: left + 6, top, width: 38, height: bottom - top }, ({ phase }) => { if (phase !== "press") return; chosen = true; playing = !run; if (playing && at === 1) at = 0; rest = 0; player.wake(); }, "pointer");
    }
    const line = bars ? middle + 9 : middle, x = mix(from, to, now), length = to - from;
    if (bars) for (const done of [false, true]) {
      ctx.fillStyle = done ? fade(accent, 0.8) : "rgba(255, 255, 255, 0.26)"; ctx.beginPath();
      bars.forEach((tall, one) => { if (tall && (one + 0.5) / bars.length <= now === done) { const high = Math.max(1.5, tall * 20); ctx.rect(from + one / bars.length * length + 0.5, line - 3 - high, Math.max(1, length / bars.length - 1), high); } });
      ctx.fill();
    }
    ctx.lineCap = "round"; ctx.lineWidth = 2.5;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.28)"; ctx.beginPath(); ctx.moveTo(from, line); ctx.lineTo(to, line); ctx.stroke();
    ctx.strokeStyle = accent; ctx.beginPath(); ctx.moveTo(from, line); ctx.lineTo(x, line); ctx.stroke();
    if (stops > 1 && stops <= 40) { ctx.fillStyle = TIME_QUIET; ctx.beginPath(); for (let one = 1; one < stops; one++) timeDot(ctx, mix(from, to, one / stops), line, 1.6); ctx.fill(); }
    ctx.fillStyle = "#ffffff"; ctx.strokeStyle = "rgba(8, 12, 16, 0.6)"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x, line, 6.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#ffffff"; ctx.textBaseline = "middle"; ctx.textAlign = "right"; ctx.fillText(words(now), right - 14, middle);
    grip(`${id}-line`, { left: from - 8, top, width: length + 16, height: bottom - top }, (told) => { chosen = true; held = told.phase === "start" || told.phase === "move"; if (Number.isFinite(told.x)) at = clamp((told.x - from) / (to - from || 1)); rest = 0; if (!held) player.wake(); }, "ew-resize");
  });
  return player;
}

const TIME_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], TIME_HOUR = 3600000;
/** A moment in words as exact as the span it lies in needs, always in UTC. */
function timeText(moment, span = 0) {
  const at = new Date(moment), day = at.getUTCDate(), month = TIME_MONTHS[at.getUTCMonth()], year = at.getUTCFullYear();
  if (!Number.isFinite(moment)) return "";
  return span > 1100 * 24 * TIME_HOUR ? `${month} ${year}` : span > 6 * 24 * TIME_HOUR ? `${day} ${month} ${year}` : `${day} ${month} ${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")} UTC`;
}
/** moving(), that also starts again by itself: what stood still may have to move once the map is turned. */
function timeMoving(layer, draw, options) {
  const painter = moving(layer, (frame) => { const more = draw(frame); if (more && !counting) painter.wake(); return more; }, options);
  return painter;
}
/** Something that comes in evenly from 0 to 1, for several painters of one block. */
const timeOnce = (seconds) => { let from = null; return ({ time, calm }) => { if (calm) return 1; from ??= time; return clamp((time - from) / seconds); }; };

// --- What lies near something ------------------------------------------------------------------------------
{
  const BINS = 64;
  const placesOf = async (what) => {
    if (typeof what === "string" && !/^[a-z]+\d+$/i.test(what)) return [await spotFrom(what)];
    if (Array.isArray(what) && typeof what[0] === "number") return [await spotFrom(what)];
    return Promise.all((await rowsFrom(what)).map((one) => (Array.isArray(one) ? spotFrom(one) : one)));
  };
  // When a ring that starts and ends softly passes a share of its way: ease() the other way round.
  const passes = (share) => 0.5 - Math.sin(Math.asin(1 - 2 * share) / 3);

  rebuilt("reach", async (what, { km = 100, find = null, color = RAMPS.kinds[0], count = true, grow = 1.6 } = {}) => {
    const all = await placesOf(what), centers = located(all).slice(0, 500);
    if (!centers.length) throw new Error("reach needs at least one place with lon and lat.");
    timeWithin("grow", grow, 0, 20);
    rgbaOf(color);
    const far = valueOf(km), reaches = centers.map((one, at) => timeWithin("km", far(one, at), 0.001, 20000));
    const known = find == null ? [] : located(Array.isArray(find) && !find.length ? [] : await rowsFrom(find));
    const cos = new Float64Array(centers.length), units = centers.map((one) => unit([one.lon, one.lat])), tallies = new Uint32Array(centers.length * (BINS + 1)), inside = [], when = [], near = [];
    reaches.forEach((one, at) => { cos[at] = Math.cos(Math.min(Math.PI, 2 * one / EARTH_KM)); });
    for (const row of known) {
      const [x, y, z] = unit([row.lon, row.lat]);
      let first = Infinity;
      for (let at = 0; at < centers.length; at++) {
        const u = units[at], dot = x * u[0] + y * u[1] + z * u[2];
        if (dot < cos[at] || (centers[at].card ? centers[at].card === row.card : centers[at] === row)) continue;
        const share = 2 * Math.asin(Math.min(1, Math.sqrt(Math.max(0, (1 - dot) / 2)))) * EARTH_KM / reaches[at];
        if (share < first) first = share;
        if (share <= 1) tallies[at * (BINS + 1) + Math.ceil(share * BINS)]++;
      }
      if (first <= 1) { inside.push(row); when.push(passes(first)); } else if (first < 2 && near.length < 4000) near.push(row);
    }
    for (let at = 0; at < centers.length; at++) for (let bin = 1; bin <= BINS; bin++) tallies[at * (BINS + 1) + bin] += tallies[at * (BINS + 1) + bin - 1];
    const found = centers.map((row, at) => ({ row, count: tallies[at * (BINS + 1) + BINS] }));

    // A ring needs only its middle and two directions there, so growing one is a few multiplications a corner.
    const corners = centers.length > 60 ? 48 : 96, turns = Array.from({ length: corners + 1 }, (_, at) => [Math.cos(at / corners * 2 * Math.PI), Math.sin(at / corners * 2 * Math.PI)]), way = { points: new Float64Array((corners + 1) * 3), closed: true };
    const sides = units.map(([x, y, z], at) => { const lon = centers[at].lon * RAD; return [[-Math.sin(lon), Math.cos(lon), 0], [-z * Math.cos(lon), -z * Math.sin(lon), Math.hypot(x, y)]]; });
    const ring = (at, share) => {
      const angle = Math.min(Math.PI, reaches[at] * share / EARTH_KM), sin = Math.sin(angle), up = Math.cos(angle), u = units[at], [east, north] = sides[at], { points } = way;
      turns.forEach(([c, s], corner) => {
        const x = u[0] * up + (east[0] * s + north[0] * c) * sin, y = u[1] * up + (east[1] * s + north[1] * c) * sin, z = u[2] * up + north[2] * c * sin, n = RADII[0] / Math.sqrt(1 - E2 * z * z);
        points[corner * 3] = n * x; points[corner * 3 + 1] = n * y; points[corner * 3 + 2] = n * (1 - E2) * z;
      });
      return way;
    };

    const play = timeOnce((grow || 0.001) * 1.2), total = Math.max(...reaches), shown = timeSpots(inside), rest = timeSpots(near), middles = timeSpots(centers), sieve = timeSieve();
    const rings = timeMoving("area", (frame) => {
      const { ctx } = frame, u = play(frame), share = ease(u * 1.2), area = new Path2D(), edge = new Path2D();
      if (share > 0) for (let at = 0; at < centers.length; at++) timeTrace(ring(at, share), { area: reaches[at] < 9000 ? area : null, edge, lift: centers.length > 60 ? 0 : groundAt(centers[at].lon, centers[at].lat) });
      ctx.lineJoin = "round";
      ctx.fillStyle = fade(color, 0.11); ctx.fill(area, "nonzero");
      ctx.lineWidth = 7; ctx.strokeStyle = fade(color, 0.13); ctx.stroke(edge);
      ctx.lineWidth = 3.4; ctx.strokeStyle = TIME_CASING; ctx.stroke(edge);
      ctx.lineWidth = 1.7; ctx.strokeStyle = color; ctx.setLineDash([8, 5]); ctx.stroke(edge);
      return u < 1;
    }, { fps: 60, rows: [...centers, ...inside].filter((row) => row.card) });
    const dots = onCanvas("things", (frame) => {
      const { ctx, touch, selected } = frame, u = play(frame) * 1.2, steps = Array.from({ length: 6 }, () => []);
      const quiet = rest.see(4);
      sieve.next(quiet > 1500 ? 5 : 3);
      ctx.beginPath();
      for (let at = 0; at < quiet; at++) { const one = rest.list[at]; if (sieve.first(rest.x[one], rest.y[one])) { timeDot(ctx, rest.x[one], rest.y[one], 1.8); touch(near[one], { x: rest.x[one], y: rest.y[one], radius: 4 }); } }
      ctx.lineWidth = 1; ctx.strokeStyle = "rgba(8, 12, 16, 0.4)"; ctx.stroke(); ctx.fillStyle = "rgba(214, 220, 226, 0.6)"; ctx.fill();
      const lit = shown.see(8);
      sieve.next(lit > 4000 ? 4 : 2);
      for (let at = 0; at < lit; at++) { const one = shown.list[at]; if (sieve.first(shown.x[one], shown.y[one])) steps[Math.round(clamp((u - when[one]) / 0.18) * 5)].push(one); }
      const size = lit > 1500 ? 2.4 : 3.4;
      steps.forEach((list, step) => {
        if (!list.length) return;
        const share = step / 5, radius = mix(1.8, size, share) + Math.sin(share * Math.PI) * 2.2, path = new Path2D(); // it swells once as the ring passes it
        for (const one of list) { timeDot(path, shown.x[one], shown.y[one], radius); touch(inside[one], { x: shown.x[one], y: shown.y[one], radius: radius + 3 }); }
        if (share && list.length < 1500) { ctx.lineWidth = 6; ctx.strokeStyle = fade(color, 0.2 * share); ctx.stroke(path); }
        ctx.lineWidth = 1.4; ctx.strokeStyle = TIME_CASING; ctx.stroke(path);
        ctx.fillStyle = share ? fade(color, mix(0.4, 1, share)) : "rgba(214, 220, 226, 0.5)"; ctx.fill(path);
        const chosen = list.find((one) => selected && inside[one].card === selected);
        if (chosen != null) { ctx.lineWidth = 2; ctx.strokeStyle = "#ffffff"; ctx.beginPath(); ctx.arc(shown.x[chosen], shown.y[chosen], radius + 3, 0, Math.PI * 2); ctx.stroke(); }
      });
      const seen = middles.see(10), path = new Path2D();
      for (let at = 0; at < seen; at++) { const one = middles.list[at]; timeDot(path, middles.x[one], middles.y[one], 4.2); touch(centers[one].card ? centers[one] : { title: centers[one].name ?? centers[one].title ?? "The middle", lon: centers[one].lon, lat: centers[one].lat, details: { "Reach (km)": reaches[one], ...(find == null ? {} : { Inside: found[one].count }) } }, { x: middles.x[one], y: middles.y[one], radius: 9 }); }
      ctx.lineWidth = 5; ctx.strokeStyle = "rgba(8, 12, 16, 0.6)"; ctx.stroke(path); ctx.lineWidth = 2.6; ctx.strokeStyle = color; ctx.stroke(path); ctx.fillStyle = "#ffffff"; ctx.fill(path);
    });
    // Only the fullest rings get their number: a few hundred plates would cover the map.
    const told = count === false ? [] : found.map((one, at) => ({ at, count: one.count })).sort((a, b) => b.count - a.count).slice(0, 12), noun = typeof count === "string" ? count : "inside", plates = new Map();
    const words = told.length && onCanvas("words", (frame) => {
      const { ctx, project, spread } = frame, share = ease(play(frame) * 1.2), seen = [];
      for (const { at } of told) {
        const now = tallies[at * (BINS + 1) + Math.floor(share * BINS + 1e-6)], lines = find == null ? [`${numberText(reaches[at])} km`] : [`${numberText(now)} ${noun}`, `within ${numberText(reaches[at])} km`], key = `${at}|${lines[0]}`;
        const top = away(centers[at], 0, reaches[at]), spot = [project(top.lon, top.lat), project(centers[at].lon, centers[at].lat)].find((one) => one.visible);
        if (!spot) continue;
        if (!plates.has(key)) { if (plates.size > 500) plates.clear(); plates.set(key, plate(ctx, lines)); }
        seen.push({ x: spot.x, y: spot.y, text: lines[0], plate: plates.get(key) });
      }
      // The plate stands on top of the ring, where it covers nothing that was counted.
      spread(seen.map((one) => ({ x: one.x - one.plate.width / 2 - 8, y: one.y - one.plate.height / 2 - 9, width: one.plate.width, height: one.plate.height, gap: 8, text: one.text }))).forEach((box, at) => { if (box) seen[at].plate.draw(ctx, box.left, box.top, { strength: clamp(share * 4) }); });
    });
    return { parts: [rings, dots, words], more: { found, total: inside.length, km: total, left_out: all.length - centers.length } };
  });
}

// --- What is connected ---------------------------------------------------------------------------------------
{
  const MOST = 5000;
  /** One end of every row: from a field, a pair of fields such as from_lon and from_lat, a function, or one place for all. */
  const endsFor = async (rows, say, side) => {
    const has = (field) => rows.some((row) => row[field] != null);
    const raw = typeof say === "function" ? say : say != null && typeof say !== "string" ? () => say : say == null ? (row) => (row[`${side}_lon`] != null ? [row[`${side}_lon`], row[`${side}_lat`], undefined, row[`${side}_code`]] : side === "from" ? row : null)
      : has(`${say}_lon`) ? (row) => [row[`${say}_lon`], row[`${say}_lat`]] : has(say) ? (row) => row[say] : () => say;
    const all = rows.map((row, at) => raw(row, at)), names = [...new Set(all.filter((one) => typeof one === "string" && one))], places = new Map();
    if (names.length > 150) throw new Error(`links would have to look up ${names.length} places by name; 150 is the most. Give ${side} as [lon, lat] instead.`);
    for (let at = 0; at < names.length; at += 8) await Promise.all(names.slice(at, at + 8).map(async (name) => { try { places.set(name, { ...await map.place(name), name }); } catch { /* counted as left out */ } }));
    return all.map((one) => { const spot = typeof one === "string" ? places.get(one) : Array.isArray(one) ? { lon: finite(one[0]), lat: finite(one[1]), name: one[3] } : one; return Number.isFinite(spot?.lon) && Number.isFinite(spot?.lat) && Math.abs(spot.lat) <= 90 ? { lon: spot.lon, lat: spot.lat, name: spot.name ?? spot.title } : null; });
  };

  rebuilt("links", async (what, { from, to, value, color = "#57b3d9", arc = 0.1, ramp = "heat" } = {}) => {
    const rows = await rowsFrom(what), size = valueOf(value), numbers = rows.map((row, at) => size(row, at));
    timeWithin("arc", arc, 0, 1);
    if (value != null && !numbers.some(Number.isFinite)) throw new Error(`No row has a number in value${typeof value === "string" ? ` "${value}"` : ""}. Their fields: ${Object.keys(rows[0]).slice(0, 25).join(", ")}.`);
    const lined = rows.map((row) => /LineString$/.test(row.geometry?.type ?? "") && from == null && to == null), plain = rows.some((_, at) => !lined[at]);
    const starts = plain ? await endsFor(rows, from, "from") : [], ends = plain ? await endsFor(rows, to, "to") : [];
    const usable = rows.map((_, at) => at).filter((at) => lined[at] || (starts[at] && ends[at] && kmApart(starts[at], ends[at]) > 0.05));
    if (!usable.length) throw new Error("No row has two places to connect. Give from and to: the names of fields, functions such as (row) => [row.to_lon, row.to_lat], or a place. Rows with a line as geometry need neither.");
    if (value != null) usable.sort((a, b) => (numbers[b] || 0) - (numbers[a] || 0));
    const kept = usable.slice(0, MOST), tints = timeColors(rows, color, { ramp, fallback: "#57b3d9" }), share = scaleOf(numbers, { scale: "sqrt", low: 0 }), many = kept.length > 600, nodes = new Map(), buckets = new Map();
    const node = ({ lon, lat, name }) => { const key = `${lon.toFixed(2)},${lat.toFixed(2)}`, one = nodes.get(key) ?? nodes.set(key, { lon, lat, name, links: 0 }).get(key); one.links++; one.name ??= name; };
    for (const at of kept) {
      const step = value == null ? 1 : 1 + Math.round(share(numbers[at]) * 3), key = `${step}|${tints.of(at)}`, bucket = buckets.get(key) ?? buckets.set(key, { width: value == null ? 1.5 : 0.6 + step * 1.05, color: tints.of(at), links: [] }).get(key);
      let ways;
      if (lined[at]) {
        ways = timeWays(rows[at].geometry);
        for (const line of rows[at].geometry.type === "LineString" ? [rows[at].geometry.coordinates] : rows[at].geometry.coordinates) for (const spot of [line[0], line.at(-1)]) if (Number.isFinite(spot?.[0])) node({ lon: spot[0], lat: spot[1] });
      } else {
        const km = kmApart(starts[at], ends[at]);
        ways = timeWays(path([starts[at], ends[at]], { step: Math.max(40, km / (many ? 14 : 44)), height: Math.min(900000, km * 1000 * arc) }));
        node(starts[at]); node(ends[at]);
      }
      if (ways.length) bucket.links.push({ row: rows[at], ways });
    }
    const hubs = [...nodes.values()].sort((a, b) => a.links - b.links), most = hubs.at(-1), spots = timeSpots(hubs), sieve = timeSieve(), bundles = [...buckets.values()].sort((a, b) => a.width - b.width), play = timeOnce(1.1);
    // Thousands of links are too many to ask one by one whether they were clicked: three spots on each answer instead.
    const marks = many ? bundles.flatMap(({ links }) => links.flatMap(({ row, ways: [{ points }] }) => [0.25, 0.5, 0.75].map((part) => { const i = Math.round(part * (points.length / 3 - 1)) * 3, flatOut = Math.hypot(points[i], points[i + 1]); return { row, lon: Math.atan2(points[i + 1], points[i]) / RAD, lat: Math.atan2(points[i + 2], flatOut * (1 - E2)) / RAD, height: Math.max(0, Math.hypot(flatOut, points[i + 2]) - 6371000) }; }))) : [], markSpots = timeSpots(marks);
    const lines = timeMoving("path", (frame) => {
      const { ctx, touch, selected } = frame, u = play(frame), grown = ease(u);
      let chosen = null;
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      const drawn = bundles.map(({ links, width, color: tint }) => {
        const all = new Path2D();
        for (const { row, ways } of links) {
          const own = many && row.card !== selected ? all : new Path2D();
          let some = false;
          for (const way of ways) some = timeTrace(way, { edge: own, share: grown }) || some;
          if (!some || own === all) continue;
          all.addPath(own);
          if (!many) touch(row, own, width + 8);
          if (selected && row.card === selected) chosen = { path: own, width };
        }
        return { all, width, tint };
      });
      if (!many) for (const { all, width, tint } of drawn) { ctx.lineWidth = width * 3 + 2; ctx.strokeStyle = fade(tint, 0.12); ctx.stroke(all); }
      for (const { all, width } of drawn) { ctx.lineWidth = width + 1.6; ctx.strokeStyle = many ? "rgba(8, 12, 16, 0.2)" : TIME_CASING; ctx.stroke(all); }
      for (const { all, width, tint } of drawn) { ctx.lineWidth = width; ctx.strokeStyle = fade(tint, many ? 0.62 : 0.9); ctx.stroke(all); }
      if (chosen) { ctx.lineWidth = chosen.width + 2.4; ctx.strokeStyle = "#ffffff"; ctx.stroke(chosen.path); }
      if (many) { const seen = markSpots.see(0); for (let at = 0; at < seen; at++) { const one = markSpots.list[at]; touch(marks[one].row, { x: markSpots.x[one], y: markSpots.y[one], radius: 9 }); } }
      return u < 1;
    }, { fps: 60, rows: kept.map((at) => rows[at]) });
    const dots = onCanvas("things", (frame) => {
      const { ctx, touch } = frame, seen = spots.see(6), strength = ease(play(frame) * 3), path = new Path2D(), halo = new Path2D();
      sieve.next(4);
      for (let at = seen - 1; at >= 0; at--) { // the best connected first, so that they are the ones that stay
        const one = spots.list[at], { name, links, lon, lat } = hubs[one], x = spots.x[one], y = spots.y[one], radius = 1.6 + 3.2 * Math.sqrt((links - 1) / Math.max(1, most.links - 1));
        if (!sieve.first(x, y)) continue;
        timeDot(path, x, y, radius);
        if (radius > 3) timeDot(halo, x, y, radius + 4);
        touch({ title: name || `${links} ${links === 1 ? "link" : "links"} end here`, lon, lat, details: { Links: links } }, { x, y, radius: radius + 2 });
      }
      ctx.globalAlpha = strength;
      ctx.fillStyle = "rgba(255, 255, 255, 0.16)"; ctx.fill(halo);
      ctx.lineWidth = 2; ctx.strokeStyle = "rgba(8, 12, 16, 0.55)"; ctx.stroke(path); ctx.fillStyle = "#ffffff"; ctx.fill(path);
    });
    return { parts: [lines, dots], more: { legend: tints.legend, most: { name: most.name ?? null, lon: most.lon, lat: most.lat, links: most.links }, drawn: kept.length, left_out: rows.length - kept.length } };
  });
}

// --- Events in the order they happened -----------------------------------------------------------------------
rebuilt("timeline", async (what, { field, seconds = 12, loop = true, keep = "fade", window_hours: hours, value, ramp = "heat", size, color } = {}) => {
  if (keep !== "fade" && keep !== "stay") throw new Error(`keep is "fade" or "stay", not "${keep}".`);
  if (!Number.isFinite(seconds)) throw new Error("seconds must be a number from 6 to 20.");
  if (hours != null) timeWithin("window_hours", hours, 0.001, 1e7);
  const given = await rowsFrom(what), years = yearsIn(given, field), rows = located(given).map((row) => ({ row, at: momentOf(row, field, years) })).filter((one) => Number.isFinite(one.at)).sort((a, b) => a.at - b.at);
  if (!rows.length) throw new Error(`No row has a place and a time${field ? ` in "${field}"` : ""}. Name the field that holds the time. The fields: ${Object.keys(given[0]).slice(0, 25).join(", ")}.`);
  const events = rows.map((one) => one.row), times = Float64Array.from(rows, (one) => one.at), first = times[0], last = times.at(-1), span = last - first, length = clamp(seconds, 6, 20), window = hours ? hours * TIME_HOUR : span * 0.14;
  const read = valueOf(value), numbers = events.map((row, at) => read(row, at)), weighed = value != null;
  if (weighed && !numbers.some(Number.isFinite)) throw new Error(`No row has a number in value${typeof value === "string" ? ` "${value}"` : ""}.`);
  const share = scaleOf(numbers, { scale: "sqrt", low: weighed ? numbers.reduce((least, one) => (one < least ? one : least), Infinity) : 0 }), biggest = size == null ? (weighed ? 9 : 4) : typeof size === "number" ? timeWithin("size", size, 1, 60) : 9;
  const sizes = size == null || typeof size === "number" ? numbers.map((one) => (weighed ? mix(2.4, biggest, share(one)) : biggest)) : (() => { const own = events.map(valueOf(size)), part = scaleOf(own, { scale: "sqrt" }); return own.map((one) => mix(2.4, biggest, part(one))); })();
  // The darkest end of a ramp is lost on a satellite picture, so events use the rest of it, from quiet to bright.
  const tint = rampAt(ramp), steps = Array.from({ length: 8 }, (_, at) => cssOf(tint(at / 7)));
  const tints = color != null || !weighed ? timeColors(events, color) : { of: (at) => steps[Math.round(share(numbers[at]) * 7)], list: steps, legend: [0, 0.5, 1].map((part) => ({ meaning: numberText(mix(share.low, share.high, part * part)), color: steps[Math.round(part * 7)] })) };
  const colorAt = new Map(tints.list.map((one, at) => [one, at])), kinds = Uint8Array.from(events, (_, at) => colorAt.get(tints.of(at)) ?? 0), LEVELS = 6, groups = Array.from({ length: LEVELS * tints.list.length }, () => []);
  const bars = new Array(56).fill(0);
  if (span) times.forEach((one) => { bars[Math.min(55, Math.floor((one - first) / span * 56))]++; });
  const top = Math.max(...bars), player = span ? timePlayer({ seconds: length, loop, bars: bars.map((one) => one && Math.max(0.06, Math.sqrt(one / top))), words: (at) => timeText(first + span * at, span), widest: timeText(Date.UTC(2028, 4, 28, 20, 48), span) }) : null;
  const spots = timeSpots(events), sieve = timeSieve(), arrive = arriving(), radii = new Float32Array(events.length);
  const painter = timeMoving("things", (frame) => {
    const { ctx, touch, selected, calm, time } = frame, at = player ? player.share(frame) : 1, now = first + span * at, all = calm && at === 1, seen = spots.see(12), perSecond = span / length || 1, sparks = [];
    sieve.next(events.length > 5000 ? 5 : 2);
    for (const group of groups) group.length = 0;
    for (let i = seen - 1; i >= 0; i--) { // from the newest back, so that where many lie together the newest is seen
      const one = spots.list[i], age = now - times[one];
      if (age < 0) continue;
      const fresh = keep === "stay" || all || !player ? 1 : clamp(1 - age / window), spark = all || !player ? 0 : clamp(1 - age / perSecond / 0.45);
      if (!fresh && hours) continue; // the window was asked for: outside it there is nothing
      if (!spark && !sieve.first(spots.x[one], spots.y[one])) continue;
      radii[one] = sizes[one] * mix(0.5, 1, fresh) * (1 + 0.5 * spark);
      groups[Math.round(fresh * (LEVELS - 1)) * tints.list.length + kinds[one]].push(one);
      if (spark && sparks.length < 250) sparks.push(one, spark);
      if (selected && events[one].card === selected) sparks.push(one, -1);
      touch(events[one], { x: spots.x[one], y: spots.y[one], radius: radii[one] });
    }
    ctx.globalAlpha = player ? 1 : arrive(time, calm);
    groups.forEach((group, at) => {
      if (!group.length) return;
      const level = Math.floor(at / tints.list.length) / (LEVELS - 1), path = new Path2D();
      for (let i = group.length - 1; i >= 0; i--) timeDot(path, spots.x[group[i]], spots.y[group[i]], radii[group[i]]);
      if (group.length < 3000 && level > 0.3) { ctx.lineWidth = 1.6; ctx.strokeStyle = `rgba(8, 12, 16, ${0.6 * level})`; ctx.stroke(path); }
      ctx.fillStyle = fade(tints.list[at % tints.list.length], hours ? 0.95 * Math.max(0.08, level) : mix(0.24, 0.92, level)); ctx.fill(path);
    });
    for (let i = 0; i < sparks.length; i += 2) { // what has just happened: one ring that opens and is gone
      const one = sparks[i], spark = sparks[i + 1], chosen = spark < 0;
      ctx.lineWidth = chosen ? 2 : 1.5; ctx.strokeStyle = chosen ? "#ffffff" : `rgba(255, 255, 255, ${0.85 * spark})`; ctx.beginPath(); ctx.arc(spots.x[one], spots.y[one], chosen ? radii[one] + 3 : sizes[one] + 3 + 11 * (1 - spark), 0, Math.PI * 2); ctx.stroke();
    }
    return player ? player.moves : arrive(time, calm) < 1;
  }, { fps: 40, rows: events });
  if (player) player.wake = painter.wake;
  return { parts: [painter, player], more: { first: new Date(first).toISOString(), last: new Date(last).toISOString(), shown: events.length, legend: tints.legend, left_out: given.length - events.length } };
});

// --- One place on two dates ------------------------------------------------------------------------------------
{
  /** What a side of the comparison is, with the rows and numbers in it. Pictures are made later, once both scales are known. */
  const readSide = async (what, name, value) => {
    if (typeof what === "function") return { draw: what, numbers: [] };
    if (typeof what === "string") what = await map.rows(what);
    if (what?.image && what.bbox) return { image: what.image, bbox: what.bbox, numbers: [] };
    const grid = !Array.isArray(what) && what?.values ? what : what?.grid ?? (Array.isArray(what) ? what.find((row) => row?.grid)?.grid : null);
    if (grid) { checkGrid(grid); standField(grid); return { grid, bbox: [grid.west, grid.south, grid.east, grid.north], numbers: grid.values.filter(Number.isFinite) }; }
    const rows = (Array.isArray(what) ? what : [what]).filter((row) => /Polygon$/.test((row?.geometry ?? row)?.type ?? ""));
    if (!rows.length) throw new Error(`The ${name} side of swipe is none of these: { image, bbox } from map.shade, a grid, rows with an area as geometry, or a function that draws on ctx.`);
    const read = valueOf(value), areas = rows.slice(0, 1500).map((row, at) => ({ row, ways: timeWays(row.geometry ?? row), value: read(row, at) }));
    let west = Infinity, south = 90, east = -Infinity, north = -90, middle = null;
    const see = (part) => { if (typeof part[0] !== "number") { part.forEach(see); return; } middle ??= part[0]; const lon = middle + wrap(part[0] - middle); west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, part[1]); north = Math.max(north, part[1]); };
    rows.forEach((row) => see((row.geometry ?? row).coordinates));
    return { areas, bbox: [west, south, east, north], numbers: areas.map((one) => one.value).filter(Number.isFinite) };
  };
  const checkBox = (box) => {
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) || box[1] >= box[3] || Math.abs(box[1]) > 90 || Math.abs(box[3]) > 90) throw new Error("bbox must be [west, south, east, north] in degrees.");
    const [west, south, east, north] = box;
    return { west, south, east: east <= west ? east + 360 : east, north };
  };

  /**
   * A picture laid on the round Earth pixel by pixel: the way back from the screen to the ground, worked out for every
   * eighth spot and evenly in between. Unlike small pieces side by side it shows no seams.
   */
  const warper = ({ image, box }) => {
    const wide = Math.min(2048, image.width), tall = Math.min(2048, image.height), copy = new OffscreenCanvas(wide, tall), from = copy.getContext("2d", { willReadFrequently: true });
    from.drawImage(image, 0, 0, wide, tall);
    const { data } = from.getImageData(0, 0, wide, tall), span = box.east - box.west, middle = (box.west + box.east) / 2, round = span > 359.9, paper = new OffscreenCanvas(2, 2), ink = paper.getContext("2d");
    let sheet = null, corners = new Float64Array(0);
    const spot = [0, 0];
    return (ctx, [left, top, right, bottom], step, lift) => {
      const columns = Math.ceil((right - left) / step), rows = Math.ceil((bottom - top) / step);
      if (columns < 1 || rows < 1) return;
      if (sheet?.width !== columns || sheet?.height !== rows) { sheet = ink.createImageData(columns, rows); paper.width = columns; paper.height = rows; } else sheet.data.fill(0);
      const out = sheet.data, { matrix: m, eye, width, height } = view, grow = 1 + lift / 6371000, [a, b, c] = RADII.map((one) => one * grow), ex = eye[0] / a, ey = eye[1] / b, ez = eye[2] / c, k = ex * ex + ey * ey + ez * ez - 1;
      const back = (column, row) => { // the ground under a spot of the screen: longitude from the middle of the picture, and latitude
        const nx = 2 * (left + (column + 0.5) * step) / width - 1, ny = 1 - 2 * (top + (row + 0.5) * step) / height;
        const ax = m[0] - nx * m[3], ay = m[4] - nx * m[7], az = m[8] - nx * m[11], bx = m[1] - ny * m[3], by = m[5] - ny * m[7], bz = m[9] - ny * m[11];
        let dx = ay * bz - az * by, dy = az * bx - ax * bz, dz = ax * by - ay * bx;
        const size = (dx * m[3] + dy * m[7] + dz * m[11] < 0 ? -1 : 1) / Math.hypot(dx, dy, dz);
        dx *= size / a; dy *= size / b; dz *= size / c;
        const p = dx * dx + dy * dy + dz * dz, q = ex * dx + ey * dy + ez * dz, room = q * q - p * k, t = room < 0 ? -1 : (-q - Math.sqrt(room)) / p;
        if (t <= 0) { spot[0] = spot[1] = NaN; return; }
        const x = (ex + t * dx) / a, y = (ey + t * dy) / b, z = (ez + t * dz) / c;
        spot[0] = wrap(Math.atan2(y, x) / RAD - middle); spot[1] = Math.atan2(z, Math.hypot(x, y)) / RAD;
      };
      const tallest = box.north - box.south, { north } = box;
      const put = (at, lon, lat) => { // the four pixels around the spot, each by how near it is; this runs for every pixel, so it calls nothing
        let u = lon / span + 0.5;
        if (round) u = u >= 1 ? u - 1 : u < 0 ? u + 1 : u;
        const v = (north - lat) / tallest;
        if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return;
        let x = u * wide - 0.5, y = v * tall - 0.5;
        if (x < 0) x = 0; else if (x > wide - 1) x = wide - 1;
        if (y < 0) y = 0; else if (y > tall - 1) y = tall - 1;
        const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = (y0 * wide + x0) * 4, right = x0 + 1 < wide ? i + 4 : i, low = y0 + 1 < tall ? wide * 4 : 0;
        const p = (1 - fx) * (1 - fy) * data[i + 3], q = fx * (1 - fy) * data[right + 3], r = (1 - fx) * fy * data[i + low + 3], s = fx * fy * data[right + low + 3], alpha = p + q + r + s;
        if (alpha < 1) return;
        out[at] = (data[i] * p + data[right] * q + data[i + low] * r + data[right + low] * s) / alpha;
        out[at + 1] = (data[i + 1] * p + data[right + 1] * q + data[i + low + 1] * r + data[right + low + 1] * s) / alpha;
        out[at + 2] = (data[i + 2] * p + data[right + 2] * q + data[i + low + 2] * r + data[right + low + 2] * s) / alpha;
        out[at + 3] = alpha;
      };
      const CELL = 8, across = Math.ceil(columns / CELL) + 1, down = Math.ceil(rows / CELL) + 1;
      if (corners.length < across * down * 2) corners = new Float64Array(across * down * 2);
      for (let row = 0, at = 0; row < down; row++) for (let column = 0; column < across; column++, at += 2) { back(column * CELL, row * CELL); corners[at] = spot[0]; corners[at + 1] = spot[1]; }
      for (let row = 0; row < down - 1; row++) for (let column = 0; column < across - 1; column++) {
        const at = (row * across + column) * 2, A = corners[at], B = corners[at + 2], C = corners[at + across * 2], D = corners[at + across * 2 + 2], la = corners[at + 1], lb = corners[at + 3], lc = corners[at + across * 2 + 1], ld = corners[at + across * 2 + 3];
        const whole = A === A && B === B && C === C && D === D && Math.max(A, B, C, D) - Math.min(A, B, C, D) < 6; // not at the Earth's edge, a pole or behind the picture
        if (whole && !round && (Math.min(A, B, C, D) > span / 2 || Math.max(A, B, C, D) < -span / 2 || Math.min(la, lb, lc, ld) > box.north || Math.max(la, lb, lc, ld) < box.south)) continue;
        for (let y = row * CELL, yEnd = Math.min(rows, y + CELL); y < yEnd; y++) for (let x = column * CELL, xEnd = Math.min(columns, x + CELL); x < xEnd; x++) {
          if (whole) { const u = x / CELL - column, v = y / CELL - row; put((y * columns + x) * 4, (A + (B - A) * u) * (1 - v) + (C + (D - C) * u) * v, (la + (lb - la) * u) * (1 - v) + (lc + (ld - lc) * u) * v); }
          else { back(x, y); if (spot[0] === spot[0]) put((y * columns + x) * 4, spot[0], spot[1]); }
        }
      }
      ink.putImageData(sheet, 0, 0);
      ctx.drawImage(paper, 0, 0, columns, rows, left, top, columns * step, rows * step);
    };
  };

  const build = (then, now, options = {}) => optioned("swipe", options, (given) => compare(then, now, given, options));
  const compare = async (then, now, given, options) => {
    const { bbox, names = ["Before", "After"], at = 0.5, value, ramp = "heat", color = "#57b3d9", opacity = 0.82, low, high } = given;
    if (!Array.isArray(names) || names.length !== 2 || names.some((one) => typeof one !== "string")) throw new Error('names holds two words, the first for the left side: ["1989", "2024"].');
    if (then == null || now == null) throw new Error("swipe needs two sides: map.swipe(then, now, { names }).");
    let line = timeWithin("at", at, 0, 1), left = 0, right = 1, chosen = null;
    timeWithin("opacity", opacity, 0, 1);
    const sides = [await readSide(then, "first", value), await readSide(now, "second", value)], scale = scaleOf(sides.flatMap((side) => [side.numbers.reduce((a, b) => Math.min(a, b), Infinity), side.numbers.reduce((a, b) => Math.max(a, b), -Infinity)]).filter(Number.isFinite), { low, high }), tint = rampAt(ramp);
    // Counts and densities start at nothing: where there is nothing the map stays as it is, on both sides.
    const counted = sides.flatMap((side) => (side.grid ? [side.numbers] : [])), most = counted.reduce((all, some) => some.reduce((a, b) => Math.max(a, b), all), 0), empty = counted.length && counted.every((some) => some.every((one) => !(one < 0)) && some.some((one) => one === 0)) ? most * 0.06 : 0;
    for (const side of sides) {
      if (side.grid) Object.assign(side, shade(side.grid, (number, { edge }) => { const [r, g, b] = tint(scale(number)); return [r, g, b, 255 * opacity * edge * (empty ? clamp(number / empty) : 1)]; }));
      if (side.image) side.warp = warper({ image: side.image, box: checkBox(side.bbox) });
    }
    const boxes = sides.filter((side) => side.bbox).map((side) => side.bbox), box = bbox ? checkBox(bbox) : boxes.length ? checkBox(boxes.reduce((all, one) => { const shift = 360 * Math.round((all[0] - one[0]) / 360), end = one[2] + (one[2] <= one[0] ? 360 : 0); return [Math.min(all[0], one[0] + shift), Math.min(all[1], one[1]), Math.max(all[2] + (all[2] <= all[0] ? 360 : 0), end + shift), Math.max(all[3], one[3])]; })) : null;
    /** Where the compared place lies on the screen now, inside the free part of the map, or null behind the Earth. */
    const place = () => {
      const { free, width, height } = view;
      if (!box) return [free.left, free.top, free.right, free.bottom];
      let west = Infinity, north = Infinity, east = -Infinity, south = -Infinity, hidden = 0;
      const lift = groundAt(wrap((box.west + box.east) / 2), (box.south + box.north) / 2);
      for (let i = 0; i <= 14; i++) for (let j = 0; j <= 14; j++) { const spot = project(mix(box.west, box.east, i / 14), mix(box.south, box.north, j / 14), lift); if (!spot.front) { hidden++; continue; } west = Math.min(west, spot.x); east = Math.max(east, spot.x); north = Math.min(north, spot.y); south = Math.max(south, spot.y); }
      if (hidden === 225) return null;
      const more = hidden ? (view.altitude < 1e6 ? 1e5 : Math.max(east - west, south - north) / 10) : 1; // part of it is past the horizon: the edge lies a little further out
      const found = [Math.max(free.left, 0, west - more), Math.max(0, north - more), Math.min(free.right, width, east + more), Math.min(height, south + more)];
      return found[2] - found[0] > 4 && found[3] - found[1] > 4 ? found : null;
    };
    let spot = null, seen = "";
    const picture = timeMoving("area", (frame) => {
      const { ctx, touch, width, height, selected } = frame, { matrix } = view, key = `${line},${matrix[0]},${matrix[4]},${matrix[8]},${matrix[12]},${matrix[13]},${matrix[14]},${width}`, still = key === seen;
      seen = key;
      spot = place();
      if (!spot) return !still; // one more frame once the map has come to rest, drawn finer
      [left, , right] = spot;
      const x = mix(left, right, line), lift = box ? groundAt(wrap((box.west + box.east) / 2), (box.south + box.north) / 2) : 0;
      chosen = null;
      sides.forEach((side, one) => {
        const from = one ? x : 0, to = one ? width : x;
        if (to <= from) return;
        ctx.save();
        ctx.beginPath(); ctx.rect(from, 0, to - from, height); ctx.clip();
        if (side.warp) side.warp(ctx, [Math.round(Math.max(from, spot[0])), Math.round(spot[1]), Math.round(Math.min(to, spot[2])), Math.round(spot[3])], still ? 1 : 2, lift);
        else if (side.draw) side.draw(frame);
        else for (const { row, ways, value: number } of side.areas) {
          const area = new Path2D(), edge = new Path2D(), paint = Number.isFinite(number) ? cssOf(tint(scale(number))) : color;
          let some = false;
          for (const way of ways) some = timeTrace(way, { area, edge, lift, left: from, right: to }) || some;
          if (!some) continue;
          ctx.fillStyle = fade(paint, opacity * 0.72); ctx.fill(area, "nonzero");
          ctx.lineWidth = 3; ctx.strokeStyle = TIME_CASING; ctx.stroke(edge); ctx.lineWidth = 1.4; ctx.strokeStyle = selected && row.card === selected ? "#ffffff" : paint; ctx.stroke(edge);
          if (row.card) touch(row, area);
        }
        ctx.restore();
      });
      return !still;
    }, { fps: 12, rows: sides.flatMap((side) => (side.areas ?? []).map((one) => one.row)).filter((row) => row.card) });
    const id = `swipe-${++timeSerial}`, plates = [];
    const divider = onCanvas("words", ({ ctx, grip }) => {
      if (!spot) return;
      const { free } = view, x = mix(left, right, line), top = Math.max(free.top, spot[1]), bottom = Math.min(free.bottom, spot[3]), middle = (top + bottom) / 2;
      if (bottom - top < 30) return;
      ctx.lineWidth = 4.5; ctx.strokeStyle = TIME_CASING; ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke(); ctx.lineWidth = 2; ctx.strokeStyle = "#ffffff"; ctx.stroke();
      ctx.fillStyle = "#ffffff"; ctx.strokeStyle = "rgba(8, 12, 16, 0.5)"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x, middle, 15, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.strokeStyle = "#16181b"; ctx.lineWidth = 2; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.beginPath();
      for (const side of [-1, 1]) { ctx.moveTo(x + side * 4, middle - 4); ctx.lineTo(x + side * 8, middle); ctx.lineTo(x + side * 4, middle + 4); }
      ctx.stroke();
      names.forEach((name, one) => { const words = plates[one] ??= plate(ctx, [name]); words.draw(ctx, one ? x + 10 : x - 10 - words.width, top + 10); });
      grip(id, { left: x - 16, top, width: 32, height: bottom - top }, (told) => { if (Number.isFinite(told.x)) line = clamp((told.x - left) / (right - left || 1)); }, "ew-resize");
    });
    const numeric = sides.some((side) => side.numbers.length);
    return handle([picture, divider], { legend: numeric ? timeLegend(ramp, scale) : [], redo: (change) => build(change.then ?? then, change.now ?? now, { ...options, ...change }) });
  };
  block("swipe", build);
}

// --- A fire or flood that grows ----------------------------------------------------------------------------------
{
  // From the oldest, dark and quiet, to the newest, which is where it burns now.
  const GROWING = ["#7d2a1c", "#b9441f", "#e78a2f", "#f8cd68"], ISO = /^\d{4}-\d{2}(-\d{2})?/;
  const boxOf = (geometry) => { let west = Infinity, south = 90, east = -Infinity, north = -90, first = null; const see = (part) => { if (typeof part[0] !== "number") { part.forEach(see); return; } first ??= part[0]; const lon = first + wrap(part[0] - first); west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, part[1]); north = Math.max(north, part[1]); }; see(geometry.coordinates); return [west, south, east, north]; };
  const meets = (a, b) => a[1] <= b[3] && b[1] <= a[3] && [0, 360, -360].some((turn) => a[0] <= b[2] + turn && b[0] + turn <= a[2]);

  rebuilt("front", async (what, { by, names, ramp = GROWING } = {}) => {
    const given = await rowsFrom(what), areas = given.filter((row) => /Polygon$/.test(row?.geometry?.type ?? "")).slice(0, 2000);
    if (names != null && typeof names !== "function" && !(Array.isArray(names) && names.every((one) => typeof one === "string"))) throw new Error('names is a list of words, one for each step, such as ["Monday", "Tuesday"].');
    if (!areas.length) throw new Error("front needs rows with an area as geometry, one or more for each step.");
    if (typeof by === "string" && !areas.some((row) => row[by] != null)) throw new Error(`No area has "${by}". Name the field that says which step it belongs to: ${Object.keys(areas[0]).slice(0, 25).join(", ")}.`);
    const timed = areas.map((row) => momentOf(row)), days = by == null && timed.every(Number.isFinite);
    const stepOf = (row, at) => { const one = by == null ? (days ? new Date(timed[at]).toISOString() : at + 1) : typeof by === "function" ? by(row, at) : row[by]; return typeof one === "string" && ISO.test(one) ? one.slice(0, 10) : one; };
    const steps = new Map();
    areas.forEach((row, at) => { const key = stepOf(row, at); if (key == null) return; (steps.get(key) ?? steps.set(key, []).get(key)).push(row); });
    if (!steps.size) throw new Error("by gave no step for any area.");
    const keys = [...steps.keys()].sort((a, b) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "en", { numeric: true }))), count = keys.length, tint = rampAt(ramp);
    const label = (key, at) => (typeof names === "function" ? String(names(key, at)) : names?.[at] != null ? String(names[at]) : typeof key === "string" && ISO.test(key) ? timeText(Date.parse(key), 1e10) : typeof key === "number" ? `${typeof by === "string" ? by[0].toUpperCase() + by.slice(1).replaceAll("_", " ") : "Step"} ${key}` : String(key));
    const earlier = [], waves = keys.map((key, at) => {
      const share = count === 1 ? 1 : at / (count - 1), color = tint(share), wave = { name: label(key, at), fill: cssOf(color, mix(0.72, 0.86, share)), bright: cssOf(color), parts: steps.get(key).map((row) => { const box = boxOf(row.geometry), middle = middleOf(row.geometry); return { row, box, ways: timeWays(row.geometry), lon: wrap(middle.lon ?? (box[0] + box[2]) / 2), lat: middle.lat ?? (box[1] + box[3]) / 2, alone: !earlier.some((one) => meets(one, box)) }; }) };
      earlier.push(...wave.parts.map((one) => one.box));
      return wave;
    });
    const longest = waves.reduce((most, { name }) => (name.length > most.length ? name : most), ""), seconds = clamp(count * 0.95, 2.4, 20), player = count > 2 ? timePlayer({ seconds, stops: count, words: (at) => waves[Math.min(count - 1, Math.floor(at * count))].name, widest: longest }) : null, once = timeOnce(count * 1.3);
    const painter = timeMoving("area", (frame) => {
      const { ctx, touch, project, selected } = frame, at = player ? player.share(frame) : once(frame), place = at * count, last = Math.min(count - 1, Math.floor(place)), grown = ease(at === 1 ? 1 : place - last);
      const drawn = waves.slice(0, last + 1).map((wave) => {
        const area = new Path2D(), edge = new Path2D();
        for (const part of wave.parts) {
          const own = new Path2D(), lift = groundAt(part.lon, part.lat);
          part.shown = false;
          for (const way of part.ways) part.shown = timeTrace(way, { area: own, edge, lift }) || part.shown;
          part.path = own;
          if (part.shown) area.addPath(own);
        }
        return { area, edge };
      });
      ctx.lineJoin = "round"; ctx.lineCap = "round";
      // The newest lies under the older ones, so that each step is seen as the ground it added.
      for (let step = last; step >= 0; step--) {
        const { area, edge } = drawn[step], { parts, fill, bright } = waves[step], newest = step === last;
        ctx.fillStyle = fill;
        if (!newest || grown >= 1) ctx.fill(area, "nonzero");
        else for (const part of parts) if (part.shown) { // it spreads out from the edge it had before, or from its middle where it is new
          const { box } = part, ends = [[box[0], box[1]], [box[2], box[3]], [box[0], box[3]], [box[2], box[1]]].map(([lon, lat]) => project(lon, lat)), size = Math.max(Math.hypot(ends[0].x - ends[1].x, ends[0].y - ends[1].y), Math.hypot(ends[2].x - ends[3].x, ends[2].y - ends[3].y)) || 1;
          ctx.save();
          ctx.clip(part.path, "nonzero");
          if (part.alone) { const middle = project(part.lon, part.lat); ctx.beginPath(); ctx.arc(middle.x, middle.y, size * grown, 0, Math.PI * 2); ctx.fill(); }
          else { const old = new Path2D(); for (let one = 0; one < last; one++) old.addPath(drawn[one].edge); ctx.strokeStyle = fill; ctx.lineWidth = Math.max(0.5, size * 1.6 * grown); ctx.stroke(old); }
          ctx.restore();
        }
        if (newest) { ctx.globalAlpha = grown; ctx.lineWidth = 6; ctx.strokeStyle = fade(bright, 0.2); ctx.stroke(edge); ctx.lineWidth = 3.4; ctx.strokeStyle = TIME_CASING; ctx.stroke(edge); }
        ctx.lineWidth = newest ? 1.8 : 1; ctx.strokeStyle = newest ? bright : fade(bright, 0.75); ctx.stroke(edge);
        ctx.globalAlpha = 1;
      }
      for (let step = last; step >= 0; step--) for (const { row, path: own, shown } of waves[step].parts) if (shown) { touch(row, own); if (selected && row.card === selected) { ctx.lineWidth = 2.4; ctx.strokeStyle = "#ffffff"; ctx.stroke(own); } }
      return player ? player.moves : at < 1;
    }, { fps: 40, rows: waves.flatMap((wave) => wave.parts.map((one) => one.row)) });
    if (player) player.wake = painter.wake;
    // With one or two steps there is no bar, so the step is named where it is.
    const words = !player && (by != null || names || days) && onCanvas("words", (frame) => {
      const { ctx, project, spread } = frame, at = once(frame), wave = waves[Math.min(count - 1, Math.floor(at * count))], spot = project(wave.parts[0].box[2], wave.parts[0].lat), words = plate(ctx, [wave.name]);
      if (!spot.front) return;
      const [box] = spread([{ x: spot.x, y: spot.y, width: words.width, height: words.height, text: wave.name }]);
      if (box) words.draw(ctx, box.left, box.top);
    });
    const told = waves.filter((_, at) => count <= 8 || at % Math.ceil(count / 7) === 0 || at === count - 1);
    return { parts: [painter, player, words], more: { steps: waves.map((wave) => wave.name), legend: told.map((wave) => ({ meaning: wave.name, color: wave.bright })), left_out: given.length - waves.reduce((sum, wave) => sum + wave.parts.length, 0) } };
  });
}

// --- What happened, and how sure the future is ----------------------------------------------------------------------
{
  // How far the centre of a hurricane usually is from its forecast, in km after so many hours: two of three storms stay
  // within it. These are the radii of the National Hurricane Center's cone for 2026 (nhc.noaa.gov/aboutcone.shtml), for the
  // Atlantic and for the eastern Pacific, used when the data gives none. Elsewhere the Atlantic's are the nearest there is.
  const USUAL = [[0, 0], [12, 46], [24, 72], [36, 91], [48, 115], [60, 143], [72, 176], [96, 248], [120, 370]];
  const PACIFIC = [[0, 0], [12, 46], [24, 69], [36, 89], [48, 104], [60, 122], [72, 144], [96, 196], [120, 256]];
  const kmAfter = (table, at) => { let i = 1; while (i < table.length - 1 && table[i][0] < at) i++; const [a, p] = table[i - 1], [b, q] = table[i]; return Math.max(0, p + (q - p) * (at - a) / (b - a || 1)); };
  const bearing = (a, b) => { const turn = (b.lon - a.lon) * RAD, p = a.lat * RAD, q = b.lat * RAD; return Math.atan2(Math.sin(turn) * Math.cos(q), Math.cos(p) * Math.sin(q) - Math.sin(p) * Math.cos(q) * Math.cos(turn)) / RAD; };
  const yes = (value) => value === true || value === 1 || /^(yes|true|forecast|predicted)/i.test(String(value ?? ""));

  /** The edge of all the circles along the way, `part` of their size. Corners that lie inside another circle are left out, so a bend makes no knot. */
  const coneOf = (centers, part = 1) => {
    const heading = centers.map((_, at) => bearing(centers[Math.max(0, at - 1)], centers[Math.min(centers.length - 1, at + 1)])), end = centers.at(-1), kept = (one) => centers.every((other) => kmApart(one, other) > other.km * part * 0.985);
    const side = (turn) => centers.map((one, at) => away(one, heading[at] + turn, one.km * part)).filter(kept), cap = Array.from({ length: 19 }, (_, at) => away(end, heading.at(-1) - 90 + at * 10, end.km * part)).filter(kept);
    return [...side(-90), ...cap, ...side(90).reverse()].map(({ lon, lat }) => [lon, lat]);
  };

  /** One storm read from its rows: where it was, where it is and the circles it may be in, hour by hour. */
  const storm = (rows, { hours, spread, isAhead }) => {
    const cones = rows.filter((row) => /Polygon$/.test(row.geometry?.type ?? "")), lines = rows.filter((row) => /LineString$/.test(row.geometry?.type ?? "")), points = located(rows.filter((row) => !cones.includes(row) && !lines.includes(row))).map((row) => ({ row, lon: row.lon, lat: row.lat, at: momentOf(row), ahead: isAhead(row) }));
    if (points.every((one) => Number.isFinite(one.at))) points.sort((a, b) => a.at - b.at);
    const been = points.filter((one) => !one.ahead), next = points.filter((one) => one.ahead), now = been.at(-1);
    const parts = (row) => (row.geometry.type === "LineString" ? [row.geometry.coordinates] : row.geometry.coordinates), past = lines.filter((row) => !isAhead(row)), future = lines.filter(isAhead);
    const start = now ?? (past.length ? { lon: parts(past.at(-1)).at(-1).at(-1)[0], lat: parts(past.at(-1)).at(-1).at(-1)[1] } : next[0]);
    let way = [...(now ? [now] : []), ...next];
    if (way.length < 2 && future.length) way = parts(future[0])[0].map(([lon, lat]) => ({ lon, lat }));
    const zero = way[0]?.at, dated = way.every((one) => Number.isFinite(one.at)) && way.at(-1)?.at > zero;
    way = way.map((one, at) => ({ ...one, hour: dated ? (one.at - zero) / TIME_HOUR : at / Math.max(1, way.length - 1) * hours }));
    const centers = [];
    for (let at = 0; at + 1 < way.length; at++) {
      const a = way[at], b = way[at + 1];
      if (b.hour <= a.hour) continue;
      const leg = path([a, b], { step: Math.max(5, kmApart(a, b) / Math.max(2, 72 / way.length)) });
      leg.forEach(([lon, lat], i) => { const hour = mix(a.hour, b.hour, i / (leg.length - 1)); if (hour <= hours + 1e-6 && (i || !centers.length)) centers.push({ lon, lat, hour, km: spread(hour, a, b) }); });
    }
    return { cones, been, next: way.filter((one) => one.ahead && one.hour <= hours + 1e-6), centers, start, dated: dated ? zero : null,
      solid: [...past.flatMap((row) => timeWays(row.geometry)), ...(been.length > 1 ? timeWays(path(been, { step: 40 })) : [])], lines: [...past, ...future], ahead: centers.length > 1 ? [] : future.flatMap((row) => timeWays(row.geometry)) };
  };

  rebuilt("cone", async (what, { hours = 72, spread_km: spread = null, forecast = null, color = "#e04a2f" } = {}) => {
    timeWithin("hours", hours, 1, 1000);
    rgbaOf(color);
    const extra = Array.isArray(forecast) ? forecast : [], rows = [...await rowsFrom(what), ...extra];
    const table = Array.isArray(spread) ? spread.map(([hour, km]) => [finite(hour), finite(km)]).sort((a, b) => a[0] - b[0]) : null;
    if (spread != null && !table && !["number", "function", "string"].includes(typeof spread)) throw new Error("spread_km is the km to each side at the end of hours, a list of [hour, km], a function of the hour, or a field of the forecast rows.");
    if (typeof spread === "number") timeWithin("spread_km", spread, 0, 5000);
    if (table && (table.length < 2 || !table.flat().every(Number.isFinite))) throw new Error("spread_km as a list needs at least two pairs of [hour, km].");
    const own = typeof spread === "string" ? valueOf(spread) : null, kmAt = (hour, a, b) => { const km = own ? mix(own(a.row ?? {}) || 0, own(b.row ?? {}) || 0, (hour - a.hour) / (b.hour - a.hour)) : table ? kmAfter(table, hour) : typeof spread === "function" ? finite(spread(hour)) : typeof spread === "number" ? spread * hour / hours : kmAfter(a.row?.lon < -100 ? PACIFIC : USUAL, hour); return Number.isFinite(km) ? clamp(km, 0, 5000) : 0; };
    const field = typeof forecast === "string" ? forecast : ["forecast", "part", "kind"].find((key) => rows.some((row) => yes(row[key]))), today = Date.now();
    const isAhead = typeof forecast === "function" ? (row) => Boolean(forecast(row)) : (row) => extra.includes(row) || (field ? yes(row[field]) : momentOf(row) > today);
    // Several storms in one result have lines of their own, each under the storm's name.
    const groups = new Map(), named = rows.some((row) => /LineString$/.test(row.geometry?.type ?? ""));
    for (const row of rows) { const key = named ? row.title ?? "" : ""; (groups.get(key) ?? groups.set(key, []).get(key)).push(row); }
    const storms = [...groups.values()].slice(0, 40).map((group) => storm(group, { hours, spread: kmAt, isAhead })).filter((one) => one.solid.length || one.centers.length > 1 || one.cones.length || one.been.length || one.ahead.length);
    if (!storms.length) throw new Error("cone needs the places of a track in order: rows with lon and lat, a line as geometry, or a cone as an area.");
    for (const one of storms) {
      const given = one.cones.flatMap((row) => timeWays(row.geometry));
      one.shape = (share) => (given.length ? { outer: given, inner: [] } : one.centers.length < 2 || !one.centers.at(-1).km ? { outer: [], inner: [] } : (() => { const some = one.centers.slice(0, Math.max(2, Math.ceil(one.centers.length * share))), ring = (part) => { const points = coneOf(some, part); return points.length > 2 ? timeWays({ type: "Polygon", coordinates: [points] }) : []; }; return { outer: ring(1), inner: ring(0.5) }; })());
      one.whole = one.shape(1);
      one.fades = given.length > 0;
      one.way = one.centers.length > 1 ? timeWays(one.centers.map(({ lon, lat }) => [lon, lat])) : one.ahead;
      one.days = Array.from({ length: Math.min(14, Math.floor((one.centers.at(-1)?.hour ?? 0) / 24)) }, (_, at) => { const hour = (at + 1) * 24, spot = one.centers.find((center) => center.hour >= hour - 0.01) ?? one.centers.at(-1), day = one.dated != null && new Date(one.dated + hour * TIME_HOUR); return { ...spot, text: day ? `${day.getUTCDate()} ${TIME_MONTHS[day.getUTCMonth()]}` : `+${hour} h` }; });
    }
    const play = timeOnce(1.5), seen = "#f3f2ee";
    const area = timeMoving("area", (frame) => {
      const { ctx, touch } = frame, u = play(frame), share = ease(u);
      ctx.lineJoin = "round";
      for (const one of storms) {
        const { outer, inner } = share < 1 && !one.fades ? one.shape(share) : one.whole, lift = one.start ? groundAt(one.start.lon, one.start.lat) : 0, whole = new Path2D(), edge = new Path2D(), core = new Path2D();
        for (const way of outer) timeTrace(way, { area: whole, edge, lift });
        for (const way of inner) timeTrace(way, { area: core, lift });
        ctx.globalAlpha = one.fades ? share : 1;
        ctx.fillStyle = fade(seen, 0.17); ctx.fill(whole, "nonzero"); ctx.fillStyle = fade(seen, 0.12); ctx.fill(core, "nonzero");
        ctx.lineWidth = 3; ctx.strokeStyle = "rgba(8, 12, 16, 0.34)"; ctx.stroke(edge); ctx.lineWidth = 1.2; ctx.strokeStyle = fade(seen, 0.72); ctx.stroke(edge);
        ctx.globalAlpha = 1;
        if (one.cones.length) touch(one.cones[0], whole); else if (outer.length) touch({ title: `Where it could be in ${Math.round(one.centers.at(-1).hour)} hours`, lon: one.centers.at(-1).lon, lat: one.centers.at(-1).lat, details: { "To each side at the end (km)": Math.round(one.centers.at(-1).km) } }, whole);
      }
      return u < 1;
    }, { fps: 60, rows: storms.flatMap((one) => [...one.cones, ...one.lines, ...one.been.map((spot) => spot.row), ...one.next.map((spot) => spot.row)]) });
    const track = onCanvas("path", (frame) => {
      const { ctx, touch, project, selected } = frame, share = ease(play(frame));
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      const dot = (row, spot, radius, fill, line) => { if (!spot.front) return; ctx.beginPath(); ctx.arc(spot.x, spot.y, radius, 0, Math.PI * 2); ctx.fillStyle = fill; ctx.fill(); ctx.lineWidth = 1.4; ctx.strokeStyle = selected && row?.card === selected ? "#ffffff" : line; ctx.stroke(); if (row?.card) touch(row, { x: spot.x, y: spot.y, radius: radius + 3 }); };
      for (const one of storms) {
        const lift = one.start ? groundAt(one.start.lon, one.start.lat) : 0, solid = new Path2D(), dashed = new Path2D();
        for (const way of one.solid) timeTrace(way, { edge: solid, lift });
        for (const way of one.way) timeTrace(way, { edge: dashed, lift, share });
        ctx.lineWidth = 3.6; ctx.strokeStyle = "rgba(8, 12, 16, 0.4)"; ctx.setLineDash([9, 8]); ctx.stroke(dashed); ctx.lineWidth = 1.9; ctx.strokeStyle = seen; ctx.stroke(dashed); ctx.setLineDash([]);
        ctx.lineWidth = 9; ctx.strokeStyle = fade(color, 0.16); ctx.stroke(solid); ctx.lineWidth = 5; ctx.strokeStyle = TIME_CASING; ctx.stroke(solid); ctx.lineWidth = 3; ctx.strokeStyle = color; ctx.stroke(solid);
        for (const { row, lon, lat } of one.been.slice(0, -1)) dot(row, project(lon, lat), 2.6, color, "rgba(8, 12, 16, 0.6)");
        for (const { row, lon, lat, hour } of one.next) if (hour <= (one.centers.at(-1)?.hour ?? 0) * share + 0.01) dot(row, project(lon, lat), 2.8, "rgba(20, 24, 30, 0.85)", seen);
        const end = one.start && project(one.start.lon, one.start.lat);
        if (end?.front) { ctx.beginPath(); ctx.arc(end.x, end.y, 13, 0, Math.PI * 2); ctx.fillStyle = fade(color, 0.24); ctx.fill(); dot(one.been.at(-1)?.row, end, 6, color, "#ffffff"); }
      }
    });
    const words = onCanvas("words", (frame) => {
      const { ctx, project, spread } = frame, share = ease(play(frame)), marks = [];
      for (const one of storms) for (const { lon, lat, hour, text } of one.days) { const spot = project(lon, lat); if (spot.front && hour <= one.centers.at(-1).hour * share + 0.01) marks.push({ ...spot, text }); }
      ctx.fillStyle = seen; ctx.strokeStyle = "rgba(8, 12, 16, 0.6)"; ctx.lineWidth = 1.5; ctx.beginPath(); for (const { x, y } of marks) timeDot(ctx, x, y, 3.6); ctx.stroke(); ctx.fill();
      const made = marks.map(({ text }) => plate(ctx, [text], { size: 12, pad: 6 }));
      spread(marks.map(({ x, y, text }, at) => ({ x, y, gap: 9, text, width: made[at].width, height: made[at].height }))).forEach((box, at) => { if (box) made[at].draw(ctx, box.left, box.top); });
    });
    const sure = storms.some((one) => one.fades), ahead = sure || storms.some((one) => one.whole.outer.length);
    return { parts: [area, track, words], more: { spread: sure ? "the cone in the data" : spread != null ? "as given" : "the usual error of hurricane forecasts", has_forecast: ahead, legend: [{ meaning: "What happened", color }, ...(ahead ? [{ meaning: "Where it could go", color: seen }] : [])] } };
  });
}
