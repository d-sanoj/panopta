// Building blocks for what moves: wind, routes, trails, amounts between places, quake waves and storms. The first part
// holds the helpers they share with blocks-height.js; their names begin with mv so that no other file meets them by chance.

const MV_DARK = "rgba(8, 10, 14, 0.42)", MV_YELLOW = RAMPS.kinds[0], MV_WHITE = "#f3f2ee";
let mvGrips = 0; // two waves on one map each have a clock of their own to press

/**
 * The view as something that puts spots on the screen without making garbage, for the thousands of points of a frame.
 * `put(x, y, z)` takes metres from the centre of the Earth and `at(lon, lat, height)` a place. Both leave x and y in the
 * lens and say whether the spot is on this side of the Earth.
 */
function mvLens() {
  const { matrix: m, eye, width, height } = view, cx = eye[0] / RADII[0], cy = eye[1] / RADII[1], cz = eye[2] / RADII[2], far = cx * cx + cy * cy + cz * cz - 1;
  const lens = { x: 0, y: 0, ahead: false, width, height,
    put(x, y, z) {
      const w = m[3] * x + m[7] * y + m[11] * z + m[15];
      lens.ahead = w > 0;
      if (!lens.ahead) return false;
      lens.x = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w * 0.5 + 0.5) * width;
      lens.y = (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w * 0.5) * height;
      const tx = x / RADII[0] - cx, ty = y / RADII[1] - cy, tz = z / RADII[2] - cz, down = -(tx * cx + ty * cy + tz * cz);
      return !(far >= 0 && down > far * 1.000001 && down * down > far * (tx * tx + ty * ty + tz * tz));
    },
    at(lon, lat, up = 0) {
      const sin = Math.sin(lat * RAD), cos = Math.cos(lat * RAD), n = RADII[0] / Math.sqrt(1 - E2 * sin * sin);
      return lens.put((n + up) * cos * Math.cos(lon * RAD), (n + up) * cos * Math.sin(lon * RAD), (n * (1 - E2) + up) * sin);
    },
    inside: (room = 0) => lens.x >= -room && lens.y >= -room && lens.x <= width + room && lens.y <= height + room,
  };
  return lens;
}
/** Spots around a middle for a lens: (radians from north, km, metres of height). True on the round Earth, also over a pole. */
function mvAround(lens, { lon, lat }) {
  const a = lat * RAD, o = lon * RAD, sa = Math.sin(a), ca = Math.cos(a), so = Math.sin(o), co = Math.cos(o), [A, B, C] = RADII.map((one) => one * one);
  return (angle, km, up = 0) => {
    const d = km / EARTH_KM, s = Math.sin(d), c = Math.cos(d), e = Math.sin(angle) * s, n = Math.cos(angle) * s;
    const x = ca * co * c - so * e - sa * co * n, y = ca * so * c + co * e - sa * so * n, z = sa * c + ca * n, long = Math.sqrt(A * x * x + B * y * y + C * z * z);
    return lens.put(x * (A / long + up), y * (B / long + up), z * (C / long + up));
  };
}
/** A circle on the ground as a path, broken where it goes behind the Earth. */
function mvRing(lens, spot, km, corners = 120) {
  const to = mvAround(lens, spot), ring = new Path2D();
  for (let at = 0, on = false; at <= corners; at++) { const front = to(at / corners * 2 * Math.PI, km); if (front) { if (on) ring.lineTo(lens.x, lens.y); else ring.moveTo(lens.x, lens.y); } on = front; }
  return ring;
}
/** Says whether the map stands as it did the last time it was asked, so that what was worked out for it can be used again. */
function mvStill() {
  let last = null;
  return () => { const before = last; last = view; return Boolean(before) && before.width === view.width && before.height === view.height && before.matrix.every((one, at) => one === view.matrix[at]); };
}
/** The one the person flies along with has no mark of its own. */
const mvGone = (row) => gone.length > 0 && gone.some(([lon, lat]) => lon === row.lon && lat === row.lat);
/** Points as metres from the centre of the Earth, one after another. */
function mvSpots(points) { const out = new Float64Array(points.length * 3); points.forEach(([lon, lat, height], at) => out.set(xyz(lon, lat, height ?? 0), at * 3)); return out; }
/** A way with a point about every `step` km where its own lie farther apart, over the round Earth. */
function mvWay(points, step = 150) {
  const out = [points[0]];
  for (let at = 1; at < points.length; at++) { if (apart(points[at - 1], points[at]) * EARTH_KM > step * 1.3) out.push(...path([points[at - 1], points[at]], { step }).slice(1)); else out.push(points[at]); }
  return out;
}
/** A line with a dark edge, so that it reads on a light map too, and a soft glow if wanted. */
function mvLine(ctx, shape, color, width, { strength = 1, glow = 0 } = {}) {
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  if (glow) { ctx.strokeStyle = fade(color, 0.18 * glow * strength); ctx.lineWidth = width * 3.6 + 2; ctx.stroke(shape); }
  ctx.strokeStyle = fade(MV_DARK, strength); ctx.lineWidth = width + 1.6; ctx.stroke(shape);
  ctx.strokeStyle = fade(color, strength); ctx.lineWidth = width; ctx.stroke(shape);
}
function mvDot(ctx, x, y, radius, color, { glow = 0, strength = 1 } = {}) {
  if (glow) { ctx.fillStyle = fade(color, 0.22 * strength); ctx.beginPath(); ctx.arc(x, y, radius + glow, 0, 2 * Math.PI); ctx.fill(); }
  ctx.beginPath(); ctx.arc(x, y, radius, 0, 2 * Math.PI); ctx.fillStyle = fade(color, strength); ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = fade(MV_DARK, strength); ctx.stroke();
}
/** A color nearly white, for what glows. */
const mvPale = (color) => { const [r, g, b] = rgbaOf(color); return cssOf([mix(r, 255, 0.72), mix(g, 255, 0.72), mix(b, 255, 0.72)]); };
/** An option that has to be a number, or an error that says what to give. */
function mvNumber(name, value, low, high, example) {
  if (value == null) return null;
  if (typeof value !== "number" || !(value >= low && value <= high)) throw new Error(`${name} must be a number from ${low} to ${high.toLocaleString("en-US")}, such as ${example}.`);
  return value;
}
/** Do something for each of a list, a few at a time. */
async function mvEach(list, many, work) { let next = 0; await Promise.all(Array.from({ length: Math.min(many, list.length) }, async () => { while (next < list.length) { const at = next++; await work(list[at], at); } })); }
/**
 * The color of each row: a CSS color, a function of the row, or a ramp (its name or a list) read by `value`. With `group`
 * (a field or a function) each kind has its own. Gives { of(row, at), legend }.
 */
function mvColors(rows, { color, group, value }, plain) {
  if (typeof color === "function") return { of: (row, at) => color(row, at) ?? plain, legend: [] };
  if (group != null) {
    const kindOf = typeof group === "function" ? group : (row) => row[group], names = rows.map((row, at) => String(kindOf(row, at) ?? "Not known")), kinds = kindsOf(names, color == null || typeof color === "string" && !(color in RAMPS) ? "kinds" : color);
    return { of: (row, at) => kinds.get(String(kindOf(row, at) ?? "Not known")), legend: [...kinds].slice(0, 12).map(([meaning, one]) => ({ meaning, color: one })) };
  }
  if (value != null && (Array.isArray(color) || color in RAMPS)) {
    const numberOf = valueOf(value), share = scaleOf(rows.map(numberOf)), at = rampAt(color);
    // Few steps, so that lines of one color can be drawn together.
    return { of: (row, index) => cssOf(at(Math.round(share(numberOf(row, index)) * 12) / 12)), legend: [0, 0.5, 1].map((one) => ({ meaning: numberText(mix(share.low, share.high, one)), color: cssOf(at(one)) })) };
  }
  const one = Array.isArray(color) ? color[0] : color in RAMPS ? RAMPS[color][3] : color ?? plain;
  rgbaOf(one); // a wrong color is told at once
  return { of: () => one, legend: [] };
}
/** Both ends of each row: { row, a, b }, each end { lon, lat, name }. Names are looked up once. `missing` counts rows without two known ends. */
async function mvEnds(rows, { from, to }) {
  const names = new Map();
  const endOf = (side, option) => {
    const field = typeof option === "string" && rows.some((row) => row[option] != null);
    return (row) => {
      const said = typeof option === "function" ? option(row) : field ? row[option] : option ?? (Number.isFinite(row[`${side}_lon`]) ? { lon: row[`${side}_lon`], lat: row[`${side}_lat`] } : row[side]);
      const name = row[`${side}_city`] ?? row[`${side}_code`] ?? row[`${side}_country`];
      if (typeof said === "string" && said.trim()) { names.set(said, null); return said; }
      const [lon, lat] = Array.isArray(said) ? said : [said?.lon, said?.lat];
      return Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 ? { lon, lat, name: said.name ?? said.title ?? name } : null;
    };
  };
  const a = endOf("from", from), b = endOf("to", to), pairs = rows.map((row) => ({ row, a: a(row), b: b(row) }));
  if (names.size > 300) throw new Error(`These rows name ${names.size} different places, and at most 300 can be looked up. Give from_lon, from_lat, to_lon and to_lat in the rows.`);
  let wrong = null;
  await mvEach([...names.keys()], 6, async (name) => { try { const { lon, lat } = await map.place(name); names.set(name, { lon, lat, name }); } catch (error) { wrong = error; } });
  const spot = (one) => (typeof one === "string" ? names.get(one) : one);
  const ends = pairs.map(({ row, a, b }) => ({ row, a: spot(a), b: spot(b) })).filter(({ a, b }) => a && b && kmApart(a, b) > 0.01);
  if (!ends.length) throw new Error(`None of these rows has two ends.${wrong ? ` ${wrong.message}` : ""} Give from and to as names, fields or functions, or rows with from_lon, from_lat, to_lon and to_lat.`);
  return { ends, missing: rows.length - ends.length };
}

/** What a row is by the ids it carries. A satellite that code placed itself carries its number as satellite_number. */
const mvKind = (row) => (row.norad_id != null || row.satellite_number != null ? "satellite" : row.mmsi != null || row.imo != null || /ship|vessel/.test(row.layer ?? "") ? "ship" : "aircraft");
const mvCourse = (row) => { for (const key of ["track", "course", "heading", "track_deg", "course_deg", "heading_deg"]) if (typeof row[key] === "number" && Number.isFinite(row[key])) return row[key]; return NaN; };
/** The compass heading from one place toward another. */
const mvBearing = (a, b) => { const p = a.lat * RAD, q = b.lat * RAD, d = (b.lon - a.lon) * RAD; return (Math.atan2(Math.sin(d) * Math.cos(q), Math.cos(p) * Math.sin(q) - Math.sin(p) * Math.cos(q) * Math.cos(d)) / RAD + 360) % 360; };
const MV_SHAPES = {
  aircraft: [[0, -1], [0.1, -0.78], [0.12, -0.3], [0.95, 0.24], [0.95, 0.4], [0.12, 0.16], [0.08, 0.66], [0.36, 0.88], [0.36, 1], [0, 0.9]],
  ship: [[0, -1], [0.22, -0.62], [0.28, -0.1], [0.27, 0.82], [0.2, 0.95], [0, 0.95]],
  satellite: [[0, -0.34], [0.2, -0.34], [0.2, -0.12], [1, -0.12], [1, 0.12], [0.2, 0.12], [0.2, 0.34], [0, 0.34]],
};
const mvDrawn = new Map();
/** The silhouette of an aircraft, ship or satellite, pointing up in the middle of a square, with a soft trail behind it. Drawn once for each look. */
function mvCraft(kind, color, size, tail = 0) {
  const key = `${kind}|${color}|${size}|${tail}`;
  if (mvDrawn.has(key)) return mvDrawn.get(key);
  const half = Math.ceil(size / 2 + tail + 4), image = map.canvas(half * 4, half * 4, (ctx) => {
    ctx.scale(2, 2); ctx.translate(half, half);
    if (tail) {
      const soft = ctx.createLinearGradient(0, 0, 0, size / 2 + tail);
      soft.addColorStop(0, fade(color, 0.75)); soft.addColorStop(1, fade(color, 0));
      ctx.fillStyle = soft; ctx.beginPath(); ctx.moveTo(-size * 0.09, 0); ctx.lineTo(size * 0.09, 0); ctx.lineTo(0.3, size / 2 + tail); ctx.lineTo(-0.3, size / 2 + tail); ctx.closePath(); ctx.fill();
    }
    const right = MV_SHAPES[kind], all = [...right, ...right.map(([x, y]) => [-x, y]).reverse()];
    ctx.beginPath(); all.forEach(([x, y], at) => (at ? ctx.lineTo(x * size / 2, y * size / 2) : ctx.moveTo(x * size / 2, y * size / 2))); ctx.closePath();
    ctx.lineJoin = "round"; ctx.lineWidth = 2; ctx.strokeStyle = "rgba(8, 10, 14, 0.7)"; ctx.stroke(); ctx.fillStyle = color; ctx.fill();
  });
  const made = { image, half };
  if (mvDrawn.size > 200) mvDrawn.clear();
  mvDrawn.set(key, made);
  return made;
}
/** Put a silhouette on the screen, turned by `angle`. */
function mvStamp(ctx, { image, half }, x, y, angle) {
  const { ratio } = view, cos = Math.cos(angle) * ratio, sin = Math.sin(angle) * ratio;
  ctx.setTransform(cos, sin, -sin, cos, x * ratio, y * ratio);
  ctx.drawImage(image, -half, -half, half * 2, half * 2);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
}
/** How far something that points up has to turn on the screen to point along a compass heading. Leaves the lens at the place itself. */
function mvTurn(lens, lon, lat, up, heading) {
  const reach = Math.min(0.3, Math.max(1e-4, view.altitude / 6e7)), a = heading * RAD;
  lens.at(lon + reach * Math.sin(a) / Math.max(0.05, Math.cos(lat * RAD)), lat + reach * Math.cos(a), up);
  const { x, y } = lens;
  lens.at(lon, lat, up);
  return Math.atan2(x - lens.x, lens.y - y);
}

// --- Wind and other flows --------------------------------------------------------------------------------

/** Turns a spot of the screen into { lon, lat } on the Earth, or null beside it. */
function mvGround() {
  const { matrix: m, eye, width, height } = view, [a, b, c] = RADII;
  return (x, y) => {
    // Both planes that hold the eye and this spot, one upright and one level: where they cross is the way out of the eye.
    const h = x / width * 2 - 1, v = 1 - y / height * 2, px = m[0] - h * m[3], py = m[4] - h * m[7], pz = m[8] - h * m[11], qx = m[1] - v * m[3], qy = m[5] - v * m[7], qz = m[9] - v * m[11];
    let dx = py * qz - pz * qy, dy = pz * qx - px * qz, dz = px * qy - py * qx;
    if (m[3] * dx + m[7] * dy + m[11] * dz < 0) { dx = -dx; dy = -dy; dz = -dz; }
    const ex = eye[0] / a, ey = eye[1] / b, ez = eye[2] / c, gx = dx / a, gy = dy / b, gz = dz / c, A = gx * gx + gy * gy + gz * gz, B = ex * gx + ey * gy + ez * gz, C = ex * ex + ey * ey + ez * ez - 1, root = B * B - A * C;
    if (!(root >= 0) || !(A > 0)) return null;
    const t = (-B - Math.sqrt(root)) / A;
    if (!(t > 0)) return null;
    const X = eye[0] + dx * t, Y = eye[1] + dy * t, Z = eye[2] + dz * t;
    return { lon: Math.atan2(Y, X) / RAD, lat: Math.atan2(Z / (1 - E2), Math.hypot(X, Y)) / RAD };
  };
}

rebuilt("flow", async (what, { speed = "true", count, ramp = ["#4a9fb5", "#9cd8d6", "#f4fbfa"], width = 1.5, life = 2.8 } = {}) => {
  const own = what?.u ? { grid: what } : (await rowsFrom(what)).find((one) => one?.grid?.u || one?.u), grid = own?.grid ?? own;
  if (!grid?.u || !grid.v) throw new Error("map.flow needs a grid with u and v, in metres a second to the east and to the north. The wind row of weather_field has one: (await map.rows(id)).find((row) => row.grid?.u).");
  checkGrid({ ...grid, values: grid.values ?? grid.u });
  standField(grid);
  if (grid.u.length !== grid.width * grid.height || grid.v.length !== grid.u.length) throw new Error("u and v must hold one number for every cell of the grid.");
  if (!["true", "even"].includes(speed) && !(Number(speed) > 0 && Number(speed) <= 20)) throw new Error('speed is "true" (fast air moves faster), "even", or a number such as 2 for twice as quick.');
  mvNumber("count", count, 1, 6000, 1200); mvNumber("width", width, 0.3, 12, 1.5); mvNumber("life", life, 0.5, 20, 2.8);
  const { west, south, width: columns, height: lines, u: U, v: V } = grid, wide = eastOf(grid) - west, tall = grid.north - south, cell = wide / (columns - 1), round = wide + cell >= 359.99, color = rampAt(ramp);
  const known = []; for (let at = 0, step = Math.max(1, Math.floor(U.length / 5000)); at < U.length; at += step) if (U[at] != null && V[at] != null) known.push(Math.hypot(U[at], V[at]));
  if (!known.length) throw new Error("Every cell of this grid is unknown, so nothing can flow.");
  known.sort((a, b) => a - b);
  const fast = Math.max(0.01, known[Math.floor((known.length - 1) * 0.95)]), even = speed === "even", quick = 58 * (Number(speed) || 1);
  // What moves at a spot, left in `u` and `v`. Read this way, it makes no garbage: it is asked some ten thousand times a second.
  let u = 0, v = 0;
  const read = (lon, lat) => {
    const x = ((((lon - west) % 360) + 360) % 360) / cell, y = (lat - south) / tall * (lines - 1);
    if (y < 0 || y > lines - 1 || (!round && x > columns - 1)) return false;
    const left = Math.min(columns - 1, Math.floor(x)), right = left + 1 < columns ? left + 1 : round ? 0 : left, low = Math.min(lines - 2, Math.floor(y)), s = x - left, t = y - low;
    let all = 0; u = 0; v = 0;
    for (let corner = 0; corner < 4; corner++) {
      const at = (low + (corner >> 1)) * columns + (corner & 1 ? right : left), part = (corner & 1 ? s : 1 - s) * (corner >> 1 ? t : 1 - t), east = U[at], north = V[at];
      if (part && east != null && north != null) { u += east * part; v += north * part; all += part; }
    }
    if (all <= 0.5) return false;
    u /= all; v /= all;
    return true;
  };
  const edgeAt = (lon, lat) => { const x = ((((lon - west) % 360) + 360) % 360) / wide, y = (lat - south) / tall; return clamp(Math.min(round ? 1 : Math.min(x, 1 - x), tall > 170 ? 1 : Math.min(y, 1 - y)) * 9); };

  // Each particle's whole way is worked out when it appears; a frame only shows a piece of it. That is cheap, does not
  // depend on how many frames are drawn, and gives the finished picture for someone who asked for less motion.
  const STEPS = 24, TAIL = 0.42, TONES = 7, POWERS = 3;
  let size = 0, ways, lengths, births, tones, paces, edges, serial = 0, lastView = null;
  const make = (many) => { size = many; ways = new Float64Array(many * (STEPS + 1) * 3); lengths = new Uint8Array(many); births = new Float64Array(many).fill(NaN); tones = new Uint8Array(many); paces = new Float64Array(many); edges = new Float32Array(many); };
  function appear(one, time, ground, pace) {
    // Spots that fill the screen evenly however many there have been.
    const n = ++serial, spot = ground((n * 0.7548776662466927) % 1 * view.width, (n * 0.5698402909980532) % 1 * view.height);
    births[one] = time; lengths[one] = 0; paces[one] = pace;
    if (!spot || !read(spot.lon, spot.lat)) return;
    let { lon, lat } = spot, at = one * (STEPS + 1) * 3, made = 0;
    tones[one] = Math.min(TONES - 1, Math.floor(Math.hypot(u, v) / fast * TONES)); edges[one] = edgeAt(lon, lat);
    for (let step = 0; step <= STEPS; step++, at += 3) {
      const sin = Math.sin(lat * RAD), cos = Math.cos(lat * RAD), n = RADII[0] / Math.sqrt(1 - E2 * sin * sin);
      ways[at] = n * cos * Math.cos(lon * RAD); ways[at + 1] = n * cos * Math.sin(lon * RAD); ways[at + 2] = n * (1 - E2) * sin;
      made = step;
      if (!read(lon, lat) || Math.abs(lat) > 89.4) break;
      const go = pace * life / STEPS / 111320 * (even ? 0.6 * fast / Math.max(1e-6, Math.hypot(u, v)) : 1);
      lat += v * go; lon += u * go / Math.max(0.01, cos);
    }
    lengths[one] = made;
  }
  const arrive = arriving(0.6), sx = new Float64Array(STEPS + 3), sy = new Float64Array(STEPS + 3);
  const painter = onCanvas("flow", ({ ctx, time, calm, width: across, height: down }) => {
    const wanted = Math.round(count ?? clamp(across * down / 820, 260, 2400));
    if (wanted !== size) make(wanted);
    const lens = mvLens(), ground = mvGround(), middle = ground(across / 2, down / 2), far = middle ? Math.hypot(...xyz(middle.lon, middle.lat).map((one, at) => one - view.eye[at])) : view.altitude, scale = view.focal / Math.max(100, far), pace = quick / (fast * scale);
    const shift = lastView ? Math.hypot(wrap(view.lon - lastView.lon) * Math.cos(view.lat * RAD), view.lat - lastView.lat) * 111320 * scale : Infinity, moved = shift > 60 || Math.abs(Math.log(view.altitude / lastView.altitude)) > 0.15 || Math.abs(view.heading - lastView.heading) > 4 || view.width !== lastView.width;
    if (moved) lastView = view;
    const fresh = !Number.isFinite(births[0]), shown = arrive(time, calm), tails = Array.from({ length: TONES * POWERS * 3 }, () => null), under = Array.from({ length: POWERS }, () => new Path2D());
    for (let one = 0; one < size; one++) {
      const phase = (one * 0.618034) % 1;
      let age = calm ? 0.45 + 0.4 * phase : (time - births[one]) / life;
      if (fresh) { appear(one, time - phase * life, ground, pace); age = calm ? age : phase; }
      else if (!calm && (age >= 1 || age < 0)) { appear(one, age < 2 && age > 0 ? births[one] + life : time - phase * life, ground, pace); age = clamp((time - births[one]) / life, 0, 0.999); }
      else if (moved && (!lengths[one] || paces[one] > pace * 1.7 || paces[one] < pace * 0.6)) { appear(one, time - phase * 0.4 * life, ground, pace); if (!calm) age = phase * 0.4; }
      const made = lengths[one];
      if (made < 2) continue;
      const end = made / STEPS, base = one * (STEPS + 1) * 3, head = calm ? age * made : age * STEPS;
      if (head > made) continue;
      const power = (calm ? 0.9 : Math.sin(Math.PI * clamp(age / end))) * edges[one] * shown;
      if (power < 0.06) continue;
      const from = Math.max(0, head - TAIL * STEPS);
      let points = 0, whole = true;
      for (let at = from; ; at = Math.min(head, Math.floor(at) + 1)) {
        const low = Math.min(made - 1, Math.floor(at)), part = at - low, p = base + low * 3;
        if (!lens.put(ways[p] + (ways[p + 3] - ways[p]) * part, ways[p + 1] + (ways[p + 4] - ways[p + 1]) * part, ways[p + 2] + (ways[p + 5] - ways[p + 2]) * part)) { whole = false; break; }
        sx[points] = lens.x; sy[points++] = lens.y;
        if (at >= head) break;
      }
      if (!whole || !lens.inside(60)) { if (moved) appear(one, time - phase * 0.4 * life, ground, pace); continue; }
      if (points < 2) continue;
      // Three strokes of growing width, each starting nearer to the head, make a tail that tapers.
      const strong = Math.min(POWERS - 1, Math.floor(power * POWERS));
      for (let layer = 0; layer < 3; layer++) {
        const start = Math.min(points - 2, Math.floor(points * (layer === 0 ? 0 : layer === 1 ? 0.4 : 0.74))), key = (tones[one] * POWERS + strong) * 3 + layer, tail = tails[key] ??= new Path2D();
        tail.moveTo(sx[start], sy[start]);
        for (let at = start + 1; at < points; at++) tail.lineTo(sx[at], sy[at]);
        if (layer === 1) { under[strong].moveTo(sx[start], sy[start]); for (let at = start + 1; at < points; at++) under[strong].lineTo(sx[at], sy[at]); }
      }
    }
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    under.forEach((shape, at) => { ctx.strokeStyle = fade(MV_DARK, 0.85 * (at + 1) / POWERS); ctx.lineWidth = width + 1.4; ctx.stroke(shape); });
    tails.forEach((shape, key) => {
      if (!shape) return;
      const layer = key % 3, strong = Math.floor(key / 3) % POWERS, tone = Math.floor(key / 3 / POWERS);
      ctx.strokeStyle = cssOf(color((tone + 0.5) / TONES), [0.3, 0.5, 0.95][layer] * (strong + 1) / POWERS); ctx.lineWidth = width * [0.55, 0.85, 1.2][layer]; ctx.stroke(shape);
    });
  }, { fps: 30, rows: own.card ? [own] : null });
  return { parts: [painter], more: { legend: [0.15, 0.5, 1].map((share) => ({ meaning: `${numberText(+(fast * share).toFixed(1))} m/s`, color: cssOf(color(share)) })), fastest_m_s: +known.at(-1).toFixed(1) } };
});

// --- Routes ----------------------------------------------------------------------------------------------

rebuilt("routes", async (what, { from, to, value, color, height, live, group, strength } = {}) => {
  const MOST = 1500, rows = await rowsFrom(what), crafts = live == null ? [] : typeof live === "string" ? await map.rows(live, { live: true }) : Array.isArray(live) ? live : null;
  if (!crafts) throw new Error('live takes the moving rows themselves, such as await map.rows("r2", { live: true }), or the id of their result.');
  const parted = rows.some((row) => typeof row.part === "string"), strongOf = typeof strength === "function" ? (row) => clamp(finite(strength(row)) || 0) : strength != null ? valueOf(strength, 1) : (row) => (parted && !/^direct/i.test(row.part ?? "") ? 0 : 1);
  // The way of each row: its own line, or the shortest way between its two ends.
  const lined = from == null && to == null ? rows.filter((row) => /LineString$/.test(row.geometry?.type ?? "")) : [], others = lined.length ? rows.filter((row) => !lined.includes(row)).filter((row) => row.from_lon != null || row.from != null) : rows;
  const { ends: pairs, missing } = others.length ? await mvEnds(others, { from, to }) : { ends: [], missing: 0 };
  const endOf = (row, side, spot) => ({ name: spot?.name ?? row[`${side}_city`] ?? row[`${side}_code`], code: row[`${side}_code`], lon: spot?.lon ?? row[`${side}_lon`], lat: spot?.lat ?? row[`${side}_lat`] });
  const numberOf = valueOf(value), share = scaleOf(rows.map(numberOf)), paint = mvColors(rows, { color, group, value }, MV_YELLOW), quietPaint = color == null && group == null ? MV_WHITE : null, tall = height == null ? null : valueOf(height, 0);
  const all = [...lined.flatMap((row) => (row.geometry.type === "LineString" ? [row.geometry.coordinates] : row.geometry.coordinates).filter((line) => line?.length > 1).map((line) => ({ row, line, a: endOf(row, "from"), b: endOf(row, "to") }))), ...pairs.map(({ row, a, b }) => ({ row, line: [[a.lon, a.lat], [b.lon, b.lat]], a: endOf(row, "from", a), b: endOf(row, "to", b) }))];
  if (!all.length) throw new Error("None of these rows has a way to draw: a line, or two ends.");
  for (const one of all) { one.strong = strongOf(one.row); one.weight = share(numberOf(one.row)); }
  all.sort((a, b) => b.strong - a.strong || b.weight - a.weight);
  const near = all.slice(0, MOST), rest = all.slice(MOST, MOST + 18000), detail = Math.min(72, Math.max(16, Math.floor(48000 / near.length)));
  /** The way as evenly spaced points at their height. With moving things on it, it lies where aircraft fly, so that they are on it. */
  const raised = ({ row, line, strong }, count, step) => {
    const every = Math.max(1, Math.floor(line.length / count / 2)), way = mvWay((every > 1 ? line.filter((_, at) => at % every === 0 || at === line.length - 1) : line).map(([lon, lat, up]) => [lon, lat, up ?? 0]), step), km = along(way, 1).km, own = tall == null && way.some((spot) => spot[2] > 0);
    const top = tall ? tall(row) || 0 : crafts.length ? (crafts.some((one) => mvKind(one) !== "ship") ? 11000 : 0) : Math.min(7e5, km * 110) * (strong < 0.5 ? 0.55 : 1);
    return Array.from({ length: count }, (_, at) => { const t = at / (count - 1), spot = along(way, t); return [spot.lon, spot.lat, own ? spot.height : top * (tall || !crafts.length ? Math.sin(Math.PI * t) : Math.min(1, t * km / 200, (1 - t) * km / 200))]; });
  };
  near.forEach((one) => {
    const quiet = one.strong < 0.5;
    Object.assign(one, { spots: mvSpots(raised(one, detail)), quiet, tint: quiet && quietPaint ? quietPaint : paint.of(one.row), width: quiet ? 1 : value != null ? 1.4 + Math.round(one.weight * 6) * 0.6 : near.length > 300 ? 1.6 : 2.6, shape: null });
  });
  near.reverse(); // the strongest are drawn last, on top
  const places = new Map();
  for (const { a, b, quiet } of near) for (const end of [a, b]) if (Number.isFinite(end.lon) && Number.isFinite(end.lat)) {
    const key = `${end.lon.toFixed(2)},${end.lat.toFixed(2)}`, there = places.get(key) ?? places.set(key, { ...end, routes: 0, quiet: true }).get(key);
    there.routes++; there.quiet &&= quiet;
  }
  const still = mvStill(), grow = arriving(0.7), batches = new Map();
  let grown = 0;
  const paths = moving("path", ({ ctx, time, calm, touch, selected }) => {
    const now = grow(time, calm);
    if (!still() || now !== grown || !batches.size) {
      grown = now;
      batches.clear();
      const lens = mvLens(), last = Math.max(1, Math.round((detail - 1) * now));
      for (const one of near) {
        const shape = one.shape = new Path2D(), { spots } = one;
        for (let at = 0, on = false; at <= last; at++) { const front = lens.put(spots[at * 3], spots[at * 3 + 1], spots[at * 3 + 2]); if (front) { if (on) shape.lineTo(lens.x, lens.y); else shape.moveTo(lens.x, lens.y); } on = front; }
        const key = `${one.quiet}|${one.tint}|${one.width}`;
        (batches.get(key) ?? batches.set(key, { ...one, shape: new Path2D() }).get(key)).shape.addPath(shape);
      }
    }
    for (const { shape, tint, width, quiet } of batches.values()) mvLine(ctx, shape, tint, width, quiet ? { strength: HALF } : { glow: near.length > 300 ? 0.5 : 1 });
    for (const one of near) { touch(one.row, one.shape, Math.max(8, one.width)); if (selected && one.row.card === selected) mvLine(ctx, one.shape, "#ffffff", one.width + 1.2, { glow: 1.4 }); }
    const lens = mvLens();
    for (const end of places.values()) {
      if (!lens.at(end.lon, end.lat) || !lens.inside(10)) continue;
      const radius = end.quiet ? 1.8 : 3;
      mvDot(ctx, lens.x, lens.y, radius, MV_WHITE, { strength: end.quiet ? 0.7 : 1 });
      touch({ title: end.name ?? "End of a route", ...(end.code && end.code !== end.name ? { subtitle: end.code } : {}), lon: end.lon, lat: end.lat, details: { "Routes shown": end.routes } }, { x: lens.x, y: lens.y, radius });
    }
    return now < 1;
  }, { fps: 40, rows: rest.map((one) => one.row) });
  const parts = [paths];
  // Past what the eye can tell apart, the weaker ones are thin lines on the globe itself, which cost no frame anything.
  if (rest.length) parts.push(await map.lines(rest.map((one) => ({ points: raised(one, Math.round(clamp(kmApart({ lon: one.line[0][0], lat: one.line[0][1] }, { lon: one.line.at(-1)[0], lat: one.line.at(-1)[1] }) / 500, 6, 30)), 500), color: fade(quietPaint ?? paint.of(one.row), 0.16), width: 1 }))));
  if (crafts.length) {
    const crowd = crafts.length > 400, swarm = crafts.length > 1200, kinds = crafts.map(mvKind), before = new Map();
    const quiets = crafts.map((row) => parted && typeof row.part === "string" && !/^direct/i.test(row.part)), courses = crafts.map(mvCourse); // a move changes only where it is
    // Each craft's place and the way it heads, in metres from the centre of the Earth, worked out again only when it
    // moves: a frame of 25,000 aircraft then only puts points on the screen.
    const known = new Float64Array(crafts.length * 4).fill(NaN), spots = new Float64Array(crafts.length * 6);
    parts.push(onCanvas("things", ({ ctx, touch, selected }) => {
      const lens = mvLens(), darts = [new Path2D(), new Path2D()], ahead = Math.min(0.3, Math.max(1e-4, view.altitude / 6e7)) * RAD * RADII[0]; // as far as mvTurn looks
      for (let index = 0; index < crafts.length; index++) {
        const row = crafts[index], kind = kinds[index];
        if (!Number.isFinite(row.lon) || !Number.isFinite(row.lat) || mvGone(row)) continue;
        const up = kind === "ship" ? 0 : row.height || 0, quiet = quiets[index];
        let course = courses[index];
        if (!Number.isFinite(course)) { // from where it was before, and until it has moved toward where it goes
          const was = before.get(row) ?? before.set(row, { lon: row.lon, lat: row.lat, course: Number.isFinite(row.to_lon) && Number.isFinite(row.to_lat) ? mvBearing(row, { lon: row.to_lon, lat: row.to_lat }) : NaN }).get(row);
          if (was.lon !== row.lon || was.lat !== row.lat) { was.course = mvBearing(was, row); was.lon = row.lon; was.lat = row.lat; }
          course = was.course;
        }
        const heading = Number.isFinite(course) ? course : 0, at = index * 4, spot = index * 6;
        if (known[at] !== row.lon || known[at + 1] !== row.lat || known[at + 2] !== up || known[at + 3] !== heading) {
          known[at] = row.lon; known[at + 1] = row.lat; known[at + 2] = up; known[at + 3] = heading;
          const [x, y, z] = xyz(row.lon, row.lat, up), lon = row.lon * RAD, lat = row.lat * RAD, a = heading * RAD;
          const east = Math.sin(a), north = Math.cos(a), sinLat = Math.sin(lat);
          spots.set([x, y, z, -east * Math.sin(lon) - north * sinLat * Math.cos(lon), east * Math.cos(lon) - north * sinLat * Math.sin(lon), north * Math.cos(lat)], spot);
        }
        if (!lens.put(spots[spot], spots[spot + 1], spots[spot + 2]) || !lens.inside(20)) continue;
        const atX = lens.x, atY = lens.y; // its nose points at a spot a little way along its course
        lens.put(spots[spot] + spots[spot + 3] * ahead, spots[spot + 1] + spots[spot + 4] * ahead, spots[spot + 2] + spots[spot + 5] * ahead);
        const angle = Math.atan2(lens.x - atX, atY - lens.y);
        lens.x = atX; lens.y = atY;
        const { x, y } = lens, chosen = selected && row.card === selected, size = (quiet ? (crowd ? 9 : 13) : crowd ? 13 : 26) + (chosen ? 6 : 0);
        if (chosen) mvDot(ctx, x, y, size * 0.7, fade(MV_YELLOW, 0.35));
        if (swarm && !chosen) { // so many that only a dart can be told apart, and all are painted in two strokes
          const sin = Math.sin(angle) * 4, cos = Math.cos(angle) * 4, dart = darts[quiet ? 0 : 1];
          dart.moveTo(x + sin, y - cos); dart.lineTo(x - sin + cos * 0.6, y + cos + sin * 0.6); dart.lineTo(x - sin * 0.5, y + cos * 0.5); dart.lineTo(x - sin - cos * 0.6, y + cos - sin * 0.6); dart.closePath();
        } else mvStamp(ctx, mvCraft(kind, quiet ? "#c9ced3" : "#ffffff", size, Number.isFinite(course) && kind !== "satellite" ? (quiet ? 8 : crowd ? 12 : 26) : 0), x, y, angle);
        touch(row, { x, y, radius: size / 2 });
      }
      if (swarm) darts.forEach((dart, at) => { ctx.strokeStyle = MV_DARK; ctx.lineWidth = 1; ctx.stroke(dart); ctx.fillStyle = at ? "#ffffff" : "#c9ced3"; ctx.fill(dart); });
    }));
  }
  const legend = paint.legend.length ? paint.legend : parted ? [{ meaning: "Direct", color: paint.of(rows[0]) }, { meaning: "With a stop", color: quietPaint ?? paint.of(rows[0]) }] : [];
  return { parts, more: { legend, shown: new Set([...near, ...rest].map((one) => one.row)).size, left_out: missing + Math.max(0, all.length - near.length - rest.length), places: [...places.values()].sort((a, b) => b.routes - a.routes).slice(0, 20).map(({ name, routes }) => ({ name, routes })) } };
});

// --- Trails ----------------------------------------------------------------------------------------------

const mvSpeed = (row) => { for (const key of Object.keys(row)) { const value = row[key]; if (typeof value !== "number" || !/^(ground_)?speed|_speed|^sog/.test(key) || /wind|vertical|climb/.test(key) || !(value >= 0)) continue; return value * (/km_?h/.test(key) ? 1 : /m_s$/.test(key) ? 3.6 : 1.852); } return NaN; };

rebuilt("trails", async (what, { hours, minutes, most = 60, color, width = 3 } = {}) => {
  mvNumber("hours", hours, 0.01, 240, 6); mvNumber("minutes", minutes, 1, 14400, 30); mvNumber("most", most, 0, 300, 60); mvNumber("width", width, 0.5, 20, 3);
  const span = hours ?? (minutes == null ? 6 : minutes / 60), rows = located(typeof what === "string" ? await map.rows(what, { live: true }) : await rowsFrom(what));
  if (!rows.length) throw new Error("None of these rows has a place, so there is no trail to draw.");
  const paint = mvColors(rows, { color }, MV_YELLOW), POINTS = 90, radius = rows.length > 2000 ? 1.5 : rows.length > 300 ? 2 : 3;
  // The past of each: spots one after another, and the metres gone up to each. New ones are added as it moves.
  const all = rows.map((row, at) => ({ row, tint: paint.of(row, at), spots: null, gone: null, count: 0, reach: Math.max(500, (mvSpeed(row) || Infinity) * 1000 * span), mark: Number.isFinite(mvCourse(row)) ? 16 + 24 * Math.min(1, (mvSpeed(row) || 0) / 900) : 0, recorded: false, began: null }));
  const add = (one, [x, y, z]) => {
    if (!one.spots) { one.spots = new Float64Array(8 * 3); one.gone = new Float64Array(8); }
    const last = one.count - 1, step = one.count ? Math.hypot(x - one.spots[last * 3], y - one.spots[last * 3 + 1], z - one.spots[last * 3 + 2]) : 0;
    if (one.count && step < 25) return;
    if (one.count >= one.gone.length) {
      if (one.count >= 400) { one.spots.copyWithin(0, 100 * 3); one.gone.copyWithin(0, 100); one.count -= 100; }
      else { const spots = new Float64Array(one.count * 6), run = new Float64Array(one.count * 2); spots.set(one.spots); run.set(one.gone); one.spots = spots; one.gone = run; }
    }
    one.spots[one.count * 3] = x; one.spots[one.count * 3 + 1] = y; one.spots[one.count * 3 + 2] = z;
    one.gone[one.count] = one.count ? one.gone[one.count - 1] + step : 0;
    one.count++;
  };
  let over = false, now = 0;
  const painter = moving("path", ({ ctx, time, calm, touch, selected }) => {
    now = time;
    const lens = mvLens(), looks = new Map();
    let coming = false;
    for (const one of all) {
      const { row } = one;
      if (mvGone(row)) continue;
      const up = mvKind(row) === "ship" ? 0 : row.height || 0;
      if (one.recorded || all.length <= 6000) add(one, xyz(row.lon, row.lat, up));
      if (!lens.at(row.lon, row.lat, up) || !lens.inside(300)) continue;
      const look = looks.get(one.tint) ?? looks.set(one.tint, { tails: [new Path2D(), new Path2D(), new Path2D(), new Path2D()], heads: new Path2D() }).get(one.tint), { x, y } = lens;
      if (one.count > 1) {
        const share = one.began == null || calm ? 1 : ease((time - one.began) / 0.8), end = one.gone[one.count - 1], long = Math.min(one.reach, end - one.gone[0]) * share;
        if (share < 1) coming = true;
        const whole = row.card === selected && selected ? new Path2D() : null;
        // Four strokes over each other, each wider and nearer to the head than the last: bright in front, gone at the end.
        look.tails.forEach((tail) => tail.moveTo(x, y));
        whole?.moveTo(x, y);
        for (let at = one.count - 1; at >= 0; at--) {
          const back = end - one.gone[at], cut = back > long && at < one.count - 1 ? (long - (end - one.gone[at + 1])) / (one.gone[at] - one.gone[at + 1]) * -1 : 1, p = at * 3, q = back > long && at < one.count - 1 ? p + 3 : p;
          if (!lens.put(mix(one.spots[q], one.spots[p], cut), mix(one.spots[q + 1], one.spots[p + 1], cut), mix(one.spots[q + 2], one.spots[p + 2], cut))) break;
          const part = Math.min(back, long) / (long || 1);
          for (let layer = 0; layer < 4; layer++) if (part <= [1, 0.62, 0.34, 0.14][layer] || at === one.count - 2) look.tails[layer].lineTo(lens.x, lens.y);
          whole?.lineTo(lens.x, lens.y);
          if (back > long) break;
        }
        if (whole) mvLine(ctx, whole, "#ffffff", width, { glow: 1, strength: 0.8 });
      }
      // Without a recorded track, a short straight line points back along its heading, longer for a faster one, until it has gone that far itself.
      if (!one.recorded && one.mark && !(one.count > 1 && lens.put(one.spots[0], one.spots[1], one.spots[2]) && Math.hypot(lens.x - x, lens.y - y) > one.mark)) {
        const angle = mvTurn(lens, row.lon, row.lat, up, mvCourse(row)), bx = -Math.sin(angle) * one.mark, by = Math.cos(angle) * one.mark;
        look.tails.forEach((tail, layer) => { const part = [1, 0.62, 0.34, 0.14][layer]; tail.moveTo(x, y); tail.lineTo(x + bx * part, y + by * part); });
      }
      look.heads.moveTo(x + radius, y); look.heads.arc(x, y, radius, 0, 2 * Math.PI);
      if (row.card === selected && selected) mvDot(ctx, x, y, radius + 4, "#ffffff", { glow: 5 });
      touch(row, { x, y, radius: radius + 3 });
    }
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    for (const [tint, { tails, heads }] of looks) {
      ctx.strokeStyle = fade(MV_DARK, 0.5); ctx.lineWidth = width * 0.7 + 1.4; ctx.stroke(tails[1]);
      tails.forEach((tail, layer) => { ctx.strokeStyle = fade(tint, [0.3, 0.38, 0.5, 0.8][layer]); ctx.lineWidth = width * [0.35, 0.55, 0.8, 1][layer]; ctx.stroke(tail); });
      if (all.length <= 2000) { ctx.strokeStyle = fade(tint, 0.28); ctx.lineWidth = 7; ctx.stroke(heads); }
      ctx.fillStyle = mvPale(tint); ctx.fill(heads); ctx.strokeStyle = MV_DARK; ctx.lineWidth = 1; ctx.stroke(heads);
    }
    return coming;
  }, { fps: 30 });

  // The recorded past comes in while the heads are already there. A few at a time, so that no source is asked too much.
  let found = 0;
  const asked = all.filter(({ row }) => /^[0-9a-f]{6}$/i.test(row.icao_address ?? "") || row.mmsi != null).slice(0, most);
  const reading = mvEach(asked, 4, async (one) => {
    if (over) return;
    let been = [];
    try { ({ been } = await map.track(one.row)); } catch { return; } // one without a track still has its head
    been = (been ?? []).filter((spot) => Number.isFinite(spot?.[0]) && Number.isFinite(spot[1]));
    if (over || been.length < 2) return;
    const way = mvWay(been), later = one.count ? Array.from(one.spots.subarray(0, one.count * 3)) : [], step = Math.max(1, way.length / POINTS);
    Object.assign(one, { spots: null, gone: null, count: 0, recorded: true, began: now });
    for (let at = 0; at < way.length - 1; at += step) add(one, xyz(...way[Math.floor(at)]));
    add(one, xyz(...way.at(-1)));
    if (later.length > 3) for (let at = 0; at < later.length; at += 3) add(one, later.slice(at, at + 3));
    found++;
    painter.wake();
  });
  let late;
  await Promise.race([reading, new Promise((resolve) => { late = setTimeout(resolve, 5000); })]);
  clearTimeout(late);
  const lost = rows.length - found, pointing = all.some((one) => !one.recorded && one.mark);
  const note = lost ? `The flown track is not known for ${found ? `${lost.toLocaleString("en-US")} of these ${rows.length.toLocaleString("en-US")}` : "any of these"}. ${pointing ? "The short line behind each of them only shows its heading and speed now, not where it has been." : "They have no heading either, so only a dot shows where each is."}` : null;
  return { parts: [painter, () => { over = true; }], more: { ...(note ? { note } : {}), with_track: found, growing_from_now: rows.length - found, about: `Up to ${numberText(span)} hours back, by the speed each has now. Those without a recorded track grow one from now on.` } };
});

// --- Amounts between places ------------------------------------------------------------------------------

rebuilt("ribbons", async (what, { from, to, width, value, color, animate = true, group, widest = 22 } = {}) => {
  mvNumber("widest", widest, 2, 80, 22);
  const MOST = 300, amount = valueOf(value ?? width, 1), rows = await rowsFrom(what), { ends, missing } = await mvEnds(rows, { from, to });
  const good = ends.map((one) => ({ ...one, amount: amount(one.row) })).filter((one) => one.amount > 0).sort((a, b) => b.amount - a.amount);
  if (!good.length) throw new Error("No row has an amount above 0. Say which number is the width, such as { width: \"tonnes\" }.");
  const ribbons = good.slice(0, MOST), top = ribbons[0].amount, paint = color != null || group != null ? mvColors(rows, { color, group, value: value ?? width }, MV_YELLOW) : null, COUNT = 49;
  const key = (a, b) => `${a.lon.toFixed(1)},${a.lat.toFixed(1)},${b.lon.toFixed(1)},${b.lat.toFixed(1)}`, there = new Set(ribbons.map(({ a, b }) => key(a, b))), total = good.reduce((sum, one) => sum + one.amount, 0);
  ribbons.forEach((one, at) => {
    const way = path([[one.a.lon, one.a.lat], [one.b.lon, one.b.lat]], { step: 100 }), km = along(way, 1).km, high = Math.min(6e5, km * 100);
    one.spots = mvSpots(Array.from({ length: COUNT }, (_, at) => { const t = at / (COUNT - 1), spot = along(way, t); return [spot.lon, spot.lat, high * Math.sin(Math.PI * t)]; }));
    one.wide = Math.max(1.4, one.amount / top * widest); one.tint = paint ? paint.of(one.row) : RAMPS.kinds[at % RAMPS.kinds.length];
    one.aside = there.has(key(one.b, one.a)) ? one.wide / 2 + 2 : 0; // the way there and the way back lie beside each other
  });
  const still = mvStill(), grow = arriving(0.8), flowing = animate !== false, xs = new Float64Array(COUNT), ys = new Float64Array(COUNT), fronts = new Uint8Array(COUNT);
  let grown = 0;
  const painter = moving("path", ({ ctx, time, calm, touch, selected }) => {
    const now = grow(time, calm);
    if (!still() || now !== grown || !ribbons[0].body) {
      grown = now;
      const lens = mvLens(), last = Math.max(2, Math.round((COUNT - 1) * now));
      for (const one of ribbons) {
        for (let at = 0; at <= last; at++) { fronts[at] = lens.put(one.spots[at * 3], one.spots[at * 3 + 1], one.spots[at * 3 + 2]) ? 1 : 0; xs[at] = lens.x; ys[at] = lens.y; }
        const body = one.body = new Path2D(), middle = one.middle = new Path2D();
        for (let start = 0; start <= last; start++) {
          if (!fronts[start]) continue;
          let end = start;
          while (end < last && fronts[end + 1]) end++;
          if (end > start) {
            const left = [], right = [];
            for (let at = start; at <= end; at++) {
              const a = Math.max(start, at - 1), b = Math.min(end, at + 1), dx = xs[b] - xs[a], dy = ys[b] - ys[a], long = Math.hypot(dx, dy) || 1, nx = -dy / long, ny = dx / long, t = at / (COUNT - 1);
              const half = one.wide / 2 * (1 - 0.62 * t), off = one.aside * Math.sin(Math.PI * t), x = xs[at] + nx * off, y = ys[at] + ny * off;
              left.push(x + nx * half, y + ny * half); right.push(x - nx * half, y - ny * half);
              if (at === start) middle.moveTo(x, y); else middle.lineTo(x, y);
            }
            body.moveTo(left[0], left[1]);
            for (let at = 2; at < left.length; at += 2) body.lineTo(left[at], left[at + 1]);
            for (let at = right.length - 2; at >= 0; at -= 2) body.lineTo(right[at], right[at + 1]);
            body.closePath();
          }
          start = end;
        }
      }
    }
    ctx.lineJoin = "round";
    for (const one of ribbons) {
      const chosen = selected && one.row.card === selected;
      ctx.strokeStyle = fade(MV_DARK, 0.8); ctx.lineWidth = 2.6; ctx.stroke(one.body);
      ctx.fillStyle = fade(one.tint, chosen ? 0.85 : 0.56); ctx.fill(one.body);
      ctx.strokeStyle = chosen ? "#ffffff" : fade(one.tint, 0.95); ctx.lineWidth = chosen ? 1.8 : 1; ctx.stroke(one.body);
      touch(one.row, one.middle, Math.max(8, one.wide * 0.8));
    }
    if (flowing) {
      ctx.lineCap = "round"; ctx.setLineDash([7, 25]); ctx.lineDashOffset = calm ? 0 : -((time * 26) % 32);
      for (const one of ribbons) if (one.wide > 2.5) { ctx.strokeStyle = fade(mvPale(one.tint), 0.85); ctx.lineWidth = Math.min(3.2, Math.max(1.2, one.wide * 0.17)); ctx.stroke(one.middle); }
      ctx.setLineDash([]);
    }
    const lens = mvLens(), drawn = new Set();
    for (const { a, b } of ribbons) for (const [end, size] of [[a, 3.6], [b, 2.8]]) {
      const at = `${end.lon},${end.lat}`;
      if (drawn.has(at)) continue;
      drawn.add(at);
      if (lens.at(end.lon, end.lat) && lens.inside(10)) mvDot(ctx, lens.x, lens.y, size, MV_WHITE);
    }
    return now < 1 || (flowing && !calm);
  }, { fps: 30 });
  return { parts: [painter], more: { legend: paint?.legend ?? [], total, most: ribbons.slice(0, 10).map(({ a, b, amount: one }) => ({ from: a.name ?? null, to: b.name ?? null, amount: one, share: +(one / total).toFixed(3) })), left_out: missing + ends.length - ribbons.length } };
});

// --- Quake waves -----------------------------------------------------------------------------------------

// Seconds until the first P and S wave of a quake arrive, worked out from the iasp91 model of the Earth's inside: one line
// for each depth, one number for each distance. Past 98 degrees the wave runs along the edge of the core.
const MV_DEGREES = [0, 0.5, 1, 2, 3, 5, 8, 12, 16, 20, 25, 30, 40, 50, 60, 70, 80, 90, 98, 180], MV_DEPTHS = [0, 35, 100, 300, 650];
const MV_WAVES = {
  P: { color: "#57b3d9", times: [[0, 9.6, 19.2, 35.2, 49, 76.4, 117.4, 172.3, 226, 274, 325, 370, 456, 536, 608, 673, 731, 781, 818, 1182], [5.8, 10.6, 17.6, 31.4, 45.1, 72.5, 113.5, 168.5, 222, 270, 320, 365, 451, 530, 603, 668, 726, 776, 812, 1176],
    [13.8, 15.8, 20.4, 32.5, 45.4, 72, 113.3, 167.5, 219, 264, 314, 359, 444, 524, 596, 660, 718, 768, 805, 1169], [38, 38.6, 40.3, 46.7, 55.7, 77.4, 113, 162.2, 208, 251, 297, 341, 426, 504, 575, 639, 696, 746, 782, 1146], [75, 75.3, 76, 78.8, 83.2, 96, 120.4, 158.8, 195, 231, 276, 319, 401, 477, 546, 608, 664, 712, 746, 1110]] },
  S: { color: "#ef6547", times: [[0, 16.5, 33.1, 62, 86.8, 136, 210, 308, 405, 500, 591, 670, 823, 968, 1103, 1225, 1337, 1435, 1506, 2186], [10, 18.3, 31, 55.8, 80.6, 129.8, 203.7, 302, 399, 493, 583, 662, 815, 959, 1093, 1216, 1328, 1426, 1496, 2176],
    [24.5, 27.9, 36.1, 57.8, 81.1, 127.3, 202.8, 300, 396, 485, 572, 650, 803, 948, 1081, 1203, 1315, 1412, 1483, 2163], [68.4, 69.5, 72.7, 84.3, 100.5, 140, 205.9, 296, 381, 458, 539, 617, 769, 912, 1044, 1165, 1275, 1372, 1441, 2121], [136.6, 137, 138.3, 143.4, 151.6, 174.8, 219.8, 290, 354, 413, 497, 574, 723, 862, 991, 1109, 1216, 1311, 1379, 2059]] },
};
/** When a wave of a quake at this depth arrives: at(km) in seconds, and reach(seconds) in km, NaN before it is up at the ground. */
function mvArrivals(wave, depth) {
  const deep = clamp(depth, 0, 650), low = Math.max(0, MV_DEPTHS.findLastIndex((one) => one <= deep)), high = Math.min(MV_DEPTHS.length - 1, low + 1), t = high > low ? (deep - MV_DEPTHS[low]) / (MV_DEPTHS[high] - MV_DEPTHS[low]) : 0, { times } = MV_WAVES[wave], line = times[low].map((one, at) => mix(one, times[high][at], t));
  const read = (value, xs, ys) => { const at = Math.max(0, Math.min(xs.length - 2, xs.findLastIndex((one) => one <= value))); return ys[at] + (ys[at + 1] - ys[at]) * clamp((value - xs[at]) / (xs[at + 1] - xs[at])); };
  return { at: (km) => read(km / EARTH_KM / RAD, MV_DEGREES, line), reach: (seconds) => (seconds < line[0] ? NaN : read(seconds, line, MV_DEGREES) * RAD * EARTH_KM) };
}
const mvSpan = (seconds) => (seconds < 90 ? `${Math.round(seconds)} s` : `${Math.floor(Math.round(seconds) / 60)} min ${String(Math.round(seconds) % 60).padStart(2, "0")} s`);

rebuilt("wave", async (what, { speeds = ["P", "S"], radius_km: far, seconds = 12, towns, loop = false } = {}) => {
  const [quake] = located(await rowsFrom(what));
  if (!quake) throw new Error("map.wave needs a quake with lon and lat.");
  const waves = [...new Set((Array.isArray(speeds) ? speeds : String(speeds).split(/[^A-Za-z]+/)).map((one) => String(one).toUpperCase()).filter((one) => one in MV_WAVES))].sort();
  if (!waves.length) throw new Error('speeds names the waves to show: ["P", "S"], ["P"] or ["S"]. Their speeds are the real ones for the depth of the quake.');
  mvNumber("radius_km", far, 20, 20000, 800); mvNumber("seconds", seconds, 2, 120, 12);
  const said = finite(quake.depth_km ?? quake.depth), depth = Number.isFinite(said) ? said : 10, size = finite(quake.magnitude ?? quake.mag), radius = far ?? Math.round(clamp(Number.isFinite(size) ? 60 * 2 ** (size - 3) : 800, 150, 4000));
  const arrivals = waves.map((name) => ({ name, ...MV_WAVES[name], ...mvArrivals(name, depth) })), shaking = arrivals.at(-1), total = shaking.at(radius);
  let places = [];
  if (Array.isArray(towns) && towns.some((one) => typeof one === "string")) await mvEach(towns.slice(0, 60), 6, async (one) => { try { places.push(typeof one === "string" ? { title: one, ...await map.place(one) } : one); } catch { /* a town nobody knows is left out */ } });
  else if (towns != null) places = located(await rowsFrom(towns));
  const reached = places.map((row) => { const spot = Array.isArray(row) ? { lon: row[0], lat: row[1] } : row, km = kmApart(quake, spot); return { row, lon: spot.lon, lat: spot.lat, name: row.title ?? row.name ?? row.city ?? null, km, when: Object.fromEntries(arrivals.map((one) => [one.name, one.at(km)])) }; }).filter((one) => Number.isFinite(one.km)).sort((a, b) => a.km - b.km);
  const near = reached.filter((one) => one.km <= radius), drawn = near.slice(0, 3000);
  const clockId = `wave clock ${++mvGrips}`;
  let began = null, words = null;
  const again = () => { began = null; painter.wake(); };
  const painter = moving("path", ({ ctx, time, calm, touch, spread, grip }) => {
    began ??= time;
    const run = calm ? Infinity : time - began, turn = loop && !calm ? run % (seconds + 2) : run, clock = Math.min(1, turn / seconds) * total, lens = mvLens();
    for (const wave of arrivals) for (let echo = 4; echo >= 0; echo--) {
      const reach = wave.reach(clock - echo * total * 0.013);
      if (!(reach > 1) || reach > radius * 1.02) continue;
      const ring = mvRing(lens, quake, Math.min(20000, reach)), strength = (1 - 0.55 * reach / radius) * (1 - echo * 0.2);
      if (!echo) mvLine(ctx, ring, wave.color, wave.name === "S" ? 2.8 : 1.8, { strength, glow: 1.6 });
      else { ctx.strokeStyle = fade(wave.color, strength * 0.42); ctx.lineWidth = 1.4; ctx.stroke(ring); }
    }
    const labels = [], hits = shaking.name;
    for (const town of drawn) {
      if (!lens.at(town.lon, town.lat) || !lens.inside(20)) continue;
      const since = clock - town.when[hits], lit = since >= 0, { x, y } = lens, flash = lit && !calm ? clamp(1 - since / total / 0.09) : 0;
      if (flash) { ctx.strokeStyle = fade(shaking.color, flash); ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 5 + 14 * (1 - flash), 0, 2 * Math.PI); ctx.stroke(); }
      mvDot(ctx, x, y, lit ? 4 : 2.8, lit ? shaking.color : waves[0] === "P" && clock >= town.when.P ? MV_WAVES.P.color : MV_WHITE, { glow: lit ? 5 : 0 });
      const told = town.row.card ? town.row : { title: town.name ?? "A place", subtitle: `${numberText(Math.round(town.km))} km from the quake`, lon: town.lon, lat: town.lat, details: Object.fromEntries(arrivals.map((one) => [`${one.name} wave after`, mvSpan(town.when[one.name])])) };
      touch(told, { x, y, radius: 6 });
      if (town.name && labels.length < 14) labels.push({ x, y, lit, told, made: town.words ??= plate(ctx, [town.name, `${hits} wave after ${mvSpan(town.when[hits])}`], { size: 12 }) });
    }
    if (lens.at(quake.lon, quake.lat) && lens.inside(20)) {
      const { x, y } = lens, text = `${mvSpan(clock)} after`;
      mvDot(ctx, x, y, 5, MV_YELLOW, { glow: 6 });
      touch(quake.card ? quake : { title: quake.title ?? "The quake", lon: quake.lon, lat: quake.lat, details: { "Depth (km)": depth } }, { x, y, radius: 9 });
      if (words?.text !== text) words = { text, made: plate(ctx, text, { size: 15 }) };
      const { width, height } = words.made, [clockAt, ...at] = spread([{ x, y, width, height, gap: 16, text }, ...labels.map((one) => ({ x: one.x, y: one.y, width: one.made.width, height: one.made.height, gap: 9, text: one.made.lines[0] }))]);
      if (clockAt) { words.made.draw(ctx, clockAt.left, clockAt.top, { edge: fade(MV_YELLOW, 0.7) }); grip(clockId, { ...clockAt, width, height }, ({ phase }) => { if (phase === "press") again(); }, "pointer"); }
      at.forEach((spot, index) => { if (!spot) return; const one = labels[index]; one.made.draw(ctx, spot.left, spot.top, { strength: one.lit ? 1 : 0.82 }); touch(one.told, { ...spot, width: one.made.width, height: one.made.height }); });
    }
    return !calm && (loop || run < seconds);
  }, { fps: 40, rows: [quake, ...near.slice(3000).map((one) => one.row)].filter((one) => one.card) });
  return { parts: [painter], more: { legend: arrivals.map(({ name, color }) => ({ meaning: `${name} wave`, color })), radius_km: radius, lasts_s: Math.round(total), depth_km: depth, ...(Number.isFinite(said) ? {} : { note: "Its depth is not known, so 10 km was taken." }), left_out: reached.length - near.length,
    arrivals: near.slice(0, 40).map(({ name, km, when }) => ({ name, km: Math.round(km), ...Object.fromEntries(Object.entries(when).map(([wave, at]) => [`${wave.toLowerCase()}_after_s`, Math.round(at)])) })), replay: again } };
});

// --- Storms ----------------------------------------------------------------------------------------------

const MV_STORMS = [[34, "Depression, under 34 kt", "#8ecae6"], [64, "Storm, 34 to 63 kt", "#5fb49c"], [96, "Hurricane or typhoon, 64 to 95 kt", "#f2c14d"], [137, "Major, 96 to 136 kt", "#ea8a2f"], [Infinity, "Extreme, 137 kt and more", "#d9412f"]];
const MV_WIND = /wind(?!.*(dir|deg|from|gust))/;
const mvStrength = (kt) => (Number.isFinite(kt) ? MV_STORMS.find(([below]) => kt < below)[2] : "#c9ced3");
/** The winds of a row of a track in knots: from the field, its unit read from its name, or by what the storm was called there. */
function mvWinds(rows, wind) {
  const key = typeof wind === "string" ? wind : wind == null ? Object.keys(rows.find((row) => Object.keys(row).some((one) => MV_WIND.test(one) && finite(row[one]) > 0)) ?? {}).find((one) => MV_WIND.test(one)) : null, unit = /km_?h|kph/.test(key ?? "") ? 1 / 1.852 : /mph/.test(key ?? "") ? 0.868976 : /m_s$|mps/.test(key ?? "") ? 1.943844 : 1;
  if (typeof wind === "string" && !rows.some((row) => row[wind] != null)) throw new Error(`No row of the track has a field "${wind}". They have: ${Object.keys(rows[0]).slice(0, 12).join(", ")}.`);
  return rows.map((row) => { const said = typeof wind === "function" ? finite(wind(row)) : finite(row[key]) * unit, stage = String(row.stage ?? ""); return Number.isFinite(said) ? said : /super/i.test(stage) ? 135 : /hurricane|typhoon/i.test(stage) ? 80 : /severe/i.test(stage) ? 55 : /storm/i.test(stage) ? 45 : /depress/i.test(stage) ? 28 : NaN; });
}

rebuilt("storm", async (what, { wind, forecast, loop = false, size_km: size, seconds = 10 } = {}) => {
  mvNumber("seconds", seconds, 2, 120, 10); if (typeof size === "number") mvNumber("size_km", size, 10, 3000, 400);
  let rows = located(await rowsFrom(what));
  if (!rows.length) throw new Error("map.storm needs the places of the storm, each a row with lon and lat, such as the track of the disaster tool.");
  const timed = rows.every((row) => Number.isFinite(momentOf(row)));
  if (timed) rows = [...rows].sort((a, b) => momentOf(a) - momentOf(b));
  if (rows.length > 2000) throw new Error("This is more than one storm's track. Give the rows of one storm, at most 2,000.");
  const strong = mvWinds(rows, wind), reach = valueOf(size), current = Date.now(), coming = rows.map((row) => Boolean(typeof forecast === "function" ? forecast(row) : forecast != null ? row[forecast] === true || /^(yes|true|forecast)$/i.test(row[forecast]) : row.forecast != null ? row.forecast === true || /^(yes|true|forecast)$/i.test(row.forecast) : timed && momentOf(row) > current));
  const last = rows.length - 1, seen = Math.max(0, coming.findLastIndex((one) => !one)), when = rows.map((row, at) => (timed && last && momentOf(rows[last]) > momentOf(rows[0]) ? (momentOf(row) - momentOf(rows[0])) / (momentOf(rows[last]) - momentOf(rows[0])) : at / Math.max(1, last)));
  // A storm that is there now goes on turning when its journey has been shown. One that is over stands still.
  const alive = coming.some(Boolean) || (timed && current - momentOf(rows[seen]) < 36 * 36e5), kmOf = (at, kt) => { const own = reach(rows[at]); return clamp(Number.isFinite(own) && own > 0 ? own : 180 + 2.2 * (Number.isFinite(kt) ? kt : 60), 10, 3000); };
  const at = (share) => {
    let low = 0;
    while (low < last - 1 && when[low + 1] <= share) low++;
    const high = Math.min(last, low + 1), t = high > low ? clamp((share - when[low]) / (when[high] - when[low] || 1)) : 0, a = rows[low], b = rows[high], kt = Number.isFinite(strong[low]) && Number.isFinite(strong[high]) ? mix(strong[low], strong[high], t) : strong[t < 0.5 ? low : high];
    return { lon: wrap(a.lon + wrap(b.lon - a.lon) * t), lat: mix(a.lat, b.lat, t), kt, km: mix(kmOf(low, kt), kmOf(high, kt), t), ahead: low >= seen && high > seen && t > 0, time: timed ? mix(momentOf(a), momentOf(b), t) : NaN };
  };
  const ways = rows.slice(1).map((row, at) => ({ spots: mvSpots(mvWay([[rows[at].lon, rows[at].lat], [row.lon, row.lat]])), ahead: coming[at + 1], tint: mvStrength(strong[at + 1]) }));
  const clockId = `storm clock ${++mvGrips}`, clockText = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
  let began = null;
  const again = () => { began = null; painter.wake(); };
  /** The storm itself: soft arms that wind inward, against the clock in the north and with it in the south. */
  function body(ctx, lens, now, time, strength) {
    if (!lens.at(now.lon, now.lat) || !lens.inside(400)) return null;
    const { x, y } = lens, to = mvAround(lens, now), side = now.lat < 0 ? -1 : 1, tint = mvStrength(now.kt), pale = rgbaOf(tint).map((one, at) => (at < 3 ? mix(one, 255, 0.78) : one)), scale = view.focal / Math.max(1, Math.hypot(...xyz(now.lon, now.lat).map((one, at) => one - view.eye[at])));
    const km = Math.max(now.km, 15 / scale / 1000), wide = km * 1000 * scale, spin = -side * time * (0.5 + (Number.isFinite(now.kt) ? now.kt : 50) / 110), STEPS = 22, ARMS = 5, xs = [], ys = [];
    const soft = ctx.createRadialGradient(x, y, 0, x, y, wide);
    for (const [stop, alpha] of [[0, 0.62], [0.28, 0.4], [0.65, 0.13], [1, 0]]) soft.addColorStop(stop, cssOf(pale, alpha * strength));
    const disc = mvRing(lens, now, km, 48);
    ctx.fillStyle = soft; ctx.fill(disc);
    const layers = [1, 0.58, 0.26].map(() => new Path2D());
    for (let arm = 0; arm < ARMS; arm++) {
      let whole = true;
      for (let step = 0; step <= STEPS; step++) { const u = step / STEPS; whole &&= to(spin + arm / ARMS * 2 * Math.PI + side * 3.3 * Math.sqrt(u), km * (0.09 + 0.9 * u)); xs[step] = lens.x; ys[step] = lens.y; }
      if (!whole) continue; // half of it is over the horizon
      layers.forEach((layer, which) => {
        const left = [];
        for (let pass = 0; pass < 2; pass++) for (let one = 0; one <= STEPS; one++) {
          const step = pass ? STEPS - one : one, a = Math.max(0, step - 1), b = Math.min(STEPS, step + 1), dx = xs[b] - xs[a], dy = ys[b] - ys[a], long = Math.hypot(dx, dy) || 1, half = wide * 0.11 * [1, 0.58, 0.26][which] * Math.sin(Math.PI * Math.min(1, 0.22 + 0.78 * step / STEPS)) * (pass ? -1 : 1);
          left.push([xs[step] - dy / long * half, ys[step] + dx / long * half]);
        }
        left.forEach(([px, py], one) => (one ? layer.lineTo(px, py) : layer.moveTo(px, py)));
        layer.closePath();
      });
    }
    ctx.lineJoin = "round"; ctx.strokeStyle = fade(MV_DARK, 0.5 * strength); ctx.lineWidth = 2; ctx.stroke(layers[0]); // so that white arms are seen on a light map
    layers.forEach((layer, which) => { ctx.fillStyle = cssOf(pale, [0.2, 0.34, 0.6][which] * strength); ctx.fill(layer); });
    if (now.ahead) ctx.setLineDash([5, 5]);
    ctx.strokeStyle = fade(tint, 0.75 * strength); ctx.lineWidth = 1.3; ctx.stroke(disc);
    ctx.setLineDash([]);
    if (now.kt >= 64) mvDot(ctx, x, y, Math.max(1.6, wide * 0.045), "#14171c", { strength });
    return { x, y, wide };
  }
  const painter = moving("flow", ({ ctx, time, calm, touch, spread, grip, selected }) => {
    began ??= time;
    const run = calm || !last ? Infinity : time - began, turn = loop && !calm && last ? run % (seconds + 1.5) : run, playing = turn < seconds, share = playing ? turn / seconds : loop && last && !calm ? 1 : when[seen], now = playing || share === 1 ? at(share) : { ...at(when[seen]), ahead: false }, lens = mvLens();
    ways.forEach(({ spots, ahead, tint }, index) => {
      const line = new Path2D();
      for (let one = 0, on = false; one < spots.length; one += 3) { const front = lens.put(spots[one], spots[one + 1], spots[one + 2]); if (front) { if (on) line.lineTo(lens.x, lens.y); else line.moveTo(lens.x, lens.y); } on = front; }
      const passed = when[index + 1] <= share || (!playing && !ahead);
      if (ahead) { ctx.setLineDash([3, 7]); mvLine(ctx, line, tint, 2, { strength: 0.8 }); ctx.setLineDash([]); } else mvLine(ctx, line, tint, passed ? 3 : 1.6, { strength: passed ? 1 : HALF, glow: passed ? 0.8 : 0 });
    });
    rows.forEach((row, index) => {
      if (!lens.at(row.lon, row.lat) || !lens.inside(10)) return;
      const { x, y } = lens, tint = mvStrength(strong[index]), chosen = selected && row.card === selected;
      if (coming[index]) { ctx.beginPath(); ctx.arc(x, y, 3, 0, 2 * Math.PI); ctx.fillStyle = "rgba(16, 18, 22, 0.8)"; ctx.fill(); ctx.strokeStyle = tint; ctx.lineWidth = 1.4; ctx.stroke(); }
      else mvDot(ctx, x, y, chosen ? 5 : 2.6, tint, { glow: chosen ? 6 : 0 });
      touch(row.card ? row : { title: row.title ?? "Place of the storm", lon: row.lon, lat: row.lat, details: { ...(Number.isFinite(strong[index]) ? { "Wind (kt)": Math.round(strong[index]) } : {}), Forecast: coming[index] ? "yes" : "no" } }, { x, y, radius: 5 });
    });
    const settled = playing || loop || calm ? 1 : ease((run - seconds) / 0.5), there = body(ctx, lens, now, calm ? 0 : time, (now.ahead ? 0.55 : 1) * settled);
    if (there) {
      const made = plate(ctx, [Number.isFinite(now.time) ? `${clockText.format(now.time)} UTC` : null, Number.isFinite(now.kt) ? `${Math.round(now.kt)} kt winds` : null, now.ahead ? "Forecast" : null], { size: 12 });
      if (made.lines.length) {
        const [spot] = spread([{ x: there.x, y: there.y, width: made.width, height: made.height, gap: Math.min(90, there.wide * 0.8) + 8, text: made.lines[0] }]);
        if (spot) { made.draw(ctx, spot.left, spot.top, { edge: fade(mvStrength(now.kt), 0.7) }); if (last) grip(clockId, { ...spot, width: made.width, height: made.height }, ({ phase }) => { if (phase === "press") again(); }, "pointer"); }
      }
    }
    return !calm && (alive || loop || run < seconds + 0.5);
  }, { fps: 30 });
  const reachedMost = strong.reduce((most, one) => (one > most ? one : most), -Infinity), kinds = new Set(strong.map(mvStrength));
  return { parts: [painter], more: { legend: MV_STORMS.filter(([, , color]) => kinds.has(color)).map(([, meaning, color]) => ({ meaning, color })), strongest_kt: Number.isFinite(reachedMost) ? Math.round(reachedMost) : null, known_places: coming.filter((one) => !one).length, forecast_places: coming.filter(Boolean).length, replay: again,
    ...(size == null ? { note: "How wide it is drawn is an estimate from its winds." } : {}) } };
});
