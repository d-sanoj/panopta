// Building blocks for what lies above and below the ground: layers around the Earth, orbits, beams of light, depths, clouds
// between two heights, and what something can reach. The helpers that begin with mv are in blocks-movement.js.

/**
 * The limits in km between the natural groups of some heights: the wide ranges where almost nothing is, at most three of
 * them. Read on a scale of times higher, not km higher, or everything near the Earth would look like one spot.
 */
function hdGroups(heights) {
  const logs = heights.map((one) => Math.log(Math.max(0.01, one))), low = logs.reduce((a, b) => Math.min(a, b), Infinity), STEP = 0.05, bins = [], least = heights.length / 300, gaps = [];
  for (const one of logs) { const bin = Math.floor((one - low) / STEP); bins[bin] = (bins[bin] ?? 0) + 1; }
  let before = -1;
  for (let at = 0; at < bins.length; at++) if ((bins[at] ?? 0) > least) { if (before >= 0 && at - before > 6) gaps.push([before + 1, at]); before = at; }
  return gaps.sort((a, b) => b[1] - b[0] - a[1] + a[0]).slice(0, 3).map(([from, to]) => Math.exp(low + (from + to) / 2 * STEP)).sort((a, b) => a - b);
}
const hdKm = (km) => (km >= 1 ? `${Math.round(km).toLocaleString("en-US")} km` : `${Math.round(km * 1000)} m`);
/** How far from the point below it something at a height is seen at least `lowest` degrees above the horizon, in km along the ground. */
const hdReach = (height_km, lowest = 0) => EARTH_KM * Math.max(0, Math.acos(clamp(Math.cos(lowest * RAD) * EARTH_KM / (EARTH_KM + height_km))) - lowest * RAD);

// --- Layers around the Earth -------------------------------------------------------------------------------

rebuilt("shells", async (what, { colors = ["#f2c14d", "#57b3d9", "#e0634a", "#8fbf6a", "#a98bd0"], names, rows: more = null } = {}) => {
  const given = typeof what === "number" ? [what] : Array.isArray(what) && what.length && what.every((one) => typeof one === "number") ? what : null, rows = (given ? (more == null ? [] : await rowsFrom(more)) : await rowsFrom(more ?? what)).filter((row) => Number.isFinite(row.lon) && Number.isFinite(row.lat) && row.height > 0);
  if (given && !given.every((one) => one > 0 && one <= 1e6)) throw new Error("Heights are in km above the ground, such as [550, 20200, 35786].");
  if (!given && !rows.length) throw new Error("None of these rows has a height above the ground. Give satellites or aircraft, or heights in km such as [550, 20200, 35786].");
  if (given?.length > 8) throw new Error("At most 8 layers can be told apart. Give fewer heights.");
  const palette = rampOf(colors), limits = given ? null : hdGroups(rows.map((row) => row.height / 1000)), WORDS = [["All"], ["Near", "Far"], ["Near", "Middle", "Far"], ["Near", "Middle", "Far", "Farthest"]];
  const shells = given ? [...given].sort((a, b) => a - b).map((km) => ({ km, rows: [] })) : Array.from({ length: limits.length + 1 }, () => ({ km: 0, rows: [] }));
  for (const row of rows) {
    const km = row.height / 1000, at = given ? shells.reduce((best, one, index) => (Math.abs(Math.log(one.km / km)) < Math.abs(Math.log(shells[best].km / km)) ? index : best), 0) : limits.filter((limit) => km >= limit).length;
    shells[at].rows.push(row);
  }
  const kept = shells.filter((one) => given || one.rows.length);
  kept.forEach((one, at) => {
    if (!given) { const sorted = one.rows.map((row) => row.height / 1000).sort((a, b) => a - b); one.km = sorted[Math.floor(sorted.length / 2)]; }
    one.color = palette[at % palette.length]; one.name = (typeof names?.[at] === "string" ? names[at] : null) ?? (given ? null : WORDS[kept.length - 1][at]);
    one.words = [one.name ?? hdKm(one.km), [one.name ? hdKm(one.km) : null, one.rows.length ? `${one.rows.length.toLocaleString("en-US")} here` : null].filter(Boolean).join(", ")];
    one.radius = RADII[0] + one.km * 1000;
  });
  const arrive = arriving(0.5), tiny = rows.length > 3000 ? 1.5 : rows.length > 400 ? 2.2 : 3.4;
  /** The edge of a layer as the eye sees it: where a line of sight just grazes it. Null from inside the layer. */
  const rimOf = (lens, radius) => {
    const [ex, ey, ez] = view.eye, far = Math.hypot(ex, ey, ez);
    if (far <= radius * 1.001) return null;
    const n = [ex / far, ey / far, ez / far], side = Math.abs(n[2]) < 0.9 ? [-n[1], n[0], 0] : [0, -n[2], n[1]], long = Math.hypot(...side), a = side.map((one) => one / long), b = [n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]], near = radius * radius / far, wide = radius * Math.sqrt(1 - (radius / far) ** 2), rim = [];
    for (let at = 0; at < 120; at++) { const c = Math.cos(at / 60 * Math.PI) * wide, s = Math.sin(at / 60 * Math.PI) * wide; lens.put(n[0] * near + a[0] * c + b[0] * s, n[1] * near + a[1] * c + b[1] * s, n[2] * near + a[2] * c + b[2] * s); if (!lens.ahead) return null; rim.push([lens.x, lens.y]); }
    return rim;
  };
  const painter = moving("things", ({ ctx, time, calm, touch, spread, selected, view: seen }) => {
    const come = arrive(time, calm), lens = mvLens(), labels = [];
    for (const one of [...kept].reverse()) {
      const rim = rimOf(lens, one.radius);
      if (!rim) continue;
      const x = rim.reduce((sum, spot) => sum + spot[0], 0) / rim.length, y = rim.reduce((sum, spot) => sum + spot[1], 0) / rim.length, r = rim.reduce((most, spot) => Math.max(most, Math.hypot(spot[0] - x, spot[1] - y)), 1), edge = new Path2D();
      rim.forEach(([px, py], at) => (at ? edge.lineTo(px, py) : edge.moveTo(px, py))); edge.closePath();
      // Clear in the middle and denser toward the edge, as a thin ball of glass looks.
      const glass = ctx.createRadialGradient(x, y, r * 0.72, x, y, r);
      glass.addColorStop(0, fade(one.color, 0)); glass.addColorStop(0.75, fade(one.color, 0.07 * come)); glass.addColorStop(1, fade(one.color, 0.26 * come));
      ctx.fillStyle = glass; ctx.fill(edge); mvLine(ctx, edge, one.color, 1.3, { strength: 0.9 * come });
      // Its name stands at the upper right of the edge, or wherever the edge is on the screen.
      const { free } = seen, spot = rim.filter(([px, py]) => px > free.left + 20 && px < free.right - 20 && py > free.top + 20 && py < free.bottom - 20).reduce((best, at) => { const good = (at[0] - x) * 0.8 - (at[1] - y); return !best || good > best.good ? { x: at[0], y: at[1], good } : best; }, null);
      if (spot) labels.push({ ...spot, one });
    }
    for (const one of kept) {
      if (!one.rows.length) continue;
      const dots = new Path2D();
      for (const row of one.rows) {
        if (!lens.at(row.lon, row.lat, row.height) || !lens.inside(4) || mvGone(row)) continue;
        const { x, y } = lens;
        if (tiny < 3) dots.rect(x - tiny / 2, y - tiny / 2, tiny, tiny); else { dots.moveTo(x + tiny / 2, y); dots.arc(x, y, tiny / 2, 0, 2 * Math.PI); }
        touch(row, { x, y, radius: 4 });
        if (selected && row.card === selected) mvDot(ctx, x, y, 4.5, "#ffffff", { glow: 6 });
      }
      ctx.strokeStyle = fade(MV_DARK, come); ctx.lineWidth = 1.2; if (one.rows.length <= 3000) ctx.stroke(dots);
      ctx.fillStyle = fade(one.color, come); ctx.fill(dots);
    }
    const made = labels.reverse().map(({ x, y, one }) => ({ x, y, one, plate: one.plate ??= plate(ctx, one.words, { size: 13 }) }));
    spread(made.map(({ x, y, plate: { width, height, lines } }) => ({ x, y, width, height, gap: 10, text: lines[0] }))).forEach((spot, at) => { if (spot) made[at].plate.draw(ctx, spot.left, spot.top, { edge: fade(made[at].one.color, 0.8), strength: come }); });
    return come < 1;
  });
  return { parts: [painter], more: { legend: kept.map((one) => ({ meaning: [one.name, hdKm(one.km)].filter(Boolean).join(", "), color: one.color })), layers: kept.map(({ name, km, rows: own }) => ({ name, height_km: Math.round(km), count: own.length })) } };
});

// --- Orbits ------------------------------------------------------------------------------------------------

rebuilt("orbit", async (what, { loops = 1, live = true, color, width = 2.2 } = {}) => {
  mvNumber("loops", loops, 0.1, 16, 1); mvNumber("width", width, 0.5, 12, 2.2);
  const MOST = 24, rows = await rowsFrom(what), asked = rows.filter((row) => row.norad_id != null).slice(0, MOST);
  if (!asked.length) throw new Error("map.orbit needs satellites: rows with a norad_id, such as those of a satellite layer.");
  const paint = mvColors(asked, { color: color ?? "kinds", group: color == null ? (row) => row.card ?? row.norad_id : null }, MV_YELLOW), all = [];
  let wrong = null;
  await mvEach(asked, 4, async (row, at) => {
    let ahead = [];
    try { ({ ahead } = await map.track(row)); } catch (error) { wrong = error; }
    ahead = (ahead ?? []).filter((spot) => spot?.length > 2 && spot.every(Number.isFinite));
    if (ahead.length > 8) all.push({ row, at, ahead });
  });
  if (!all.length) throw new Error(`The orbit of ${asked.length > 1 ? "these satellites" : "this satellite"} could not be read.${wrong ? ` ${wrong.message}` : ""}`);
  all.sort((a, b) => a.at - b.at);
  const started = Date.now();
  /** Lay out the way of a satellite from its loop number `round` on. Every loop is the same one, with the Earth turned on beneath it. */
  const lay = (one, round) => {
    const { ahead, each } = one, count = Math.ceil(each * (loops + 1)) + 2, spots = [], ground = [];
    for (let at = 0; at < count; at++) { const loop = Math.floor(at / each), [lon, lat, height] = ahead[at - loop * each], east = lon - (round + loop) * one.shift; spots.push([east, lat, height]); ground.push([east, lat, 0]); }
    Object.assign(one, { round, spots: mvSpots(spots), ground: mvSpots(ground) });
  };
  for (const one of all) {
    const heights = one.ahead.map((spot) => spot[2]);
    Object.assign(one, { low: Math.min(...heights), high: Math.max(...heights), each: one.ahead.length - 1, tint: paint.of(one.row, one.at) });
    one.seconds = Math.min(86400, 2 * Math.PI * Math.sqrt((RADII[0] + (one.low + one.high) / 2) ** 3 / 3.986004418e14)); // its height gives the time of one loop
    // How far west the next loop lies: read from the loop itself, or near a pole, where that says little, from the turn of the Earth.
    const first = one.ahead[0], end = one.ahead.at(-1);
    one.shift = Math.max(Math.abs(first[1]), Math.abs(end[1])) < 65 ? wrap(first[0] - end[0]) : one.seconds * 360 / 86164;
    lay(one, 0);
  }
  const arrive = arriving(0.7), PIECES = 14;
  const painter = moving("path", ({ ctx, time, calm, touch, selected }) => {
    const come = arrive(time, calm), lens = mvLens();
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    for (const one of all) {
      const passed = live ? (Date.now() - started) / 1000 / one.seconds : 0;
      if (Math.floor(passed) !== one.round) lay(one, Math.floor(passed));
      const { spots, ground, each } = one, now = (passed - one.round) * each, chosen = selected && one.row.card === selected, whole = new Path2D(), below = new Path2D(), pieces = Array.from({ length: PIECES }, () => new Path2D()), steps = Math.ceil(each * loops), shown = steps * come;
      const put = (list, at) => { const low = Math.floor(at), t = at - low, p = low * 3; return lens.put(mix(list[p], list[p + 3], t), mix(list[p + 1], list[p + 4], t), mix(list[p + 2], list[p + 5], t)); };
      // It begins at the satellite and goes on from there: bright where it is, then fading along the way.
      for (let step = 0, on = false, down = false, x = 0, y = 0; step <= shown; step++) {
        const front = put(spots, now + step), piece = pieces[Math.min(PIECES - 1, Math.floor(step / steps * PIECES))];
        if (front && on) { piece.moveTo(x, y); piece.lineTo(lens.x, lens.y); whole.lineTo(lens.x, lens.y); } else if (front) whole.moveTo(lens.x, lens.y);
        on = front; x = lens.x; y = lens.y;
        const seen = put(ground, now + step);
        if (seen) { if (down) below.lineTo(lens.x, lens.y); else below.moveTo(lens.x, lens.y); }
        down = seen;
      }
      ctx.strokeStyle = fade(one.tint, 0.4); ctx.lineWidth = 1; ctx.setLineDash([2, 5]); ctx.stroke(below); ctx.setLineDash([]);
      ctx.strokeStyle = fade(MV_DARK, 0.7); ctx.lineWidth = width + 1.6; ctx.stroke(whole);
      pieces.forEach((piece, at) => { ctx.strokeStyle = fade(chosen ? "#ffffff" : one.tint, mix(1, 0.22, at / (PIECES - 1))); ctx.lineWidth = width; ctx.stroke(piece); });
      ctx.strokeStyle = fade(one.tint, 0.2); ctx.lineWidth = width * 4; ctx.stroke(pieces[0]);
      touch(one.row, whole, 8);
      if (mvGone(one.row)) continue;
      const front = put(spots, now), { x, y } = lens;
      if (!front) continue;
      if (put(ground, now)) { ctx.strokeStyle = fade(one.tint, HALF); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(lens.x, lens.y); ctx.stroke(); mvDot(ctx, lens.x, lens.y, 2, one.tint); }
      put(spots, now + 0.5);
      const angle = Math.atan2(lens.x - x, y - lens.y);
      mvDot(ctx, x, y, 7, fade(one.tint, 0.4), { glow: chosen ? 9 : 4 });
      mvStamp(ctx, mvCraft("satellite", "#ffffff", 24), x, y, angle);
      touch(one.row, { x, y, radius: 13 });
    }
    return come < 1 || live;
  }, { fps: 10 });
  return { parts: [painter], more: { legend: all.slice(0, 12).map((one) => ({ meaning: String(one.row.title ?? one.row.norad_id), color: one.tint })), left_out: rows.length - all.length,
    satellites: all.map((one) => ({ name: one.row.title ?? null, loop_minutes: Math.round(one.seconds / 60), lowest_km: Math.round(one.low / 1000), highest_km: Math.round(one.high / 1000) })) } };
});

// --- Beams of light ----------------------------------------------------------------------------------------

rebuilt("beams", async (what, { height, value, height_km: tallest, color = ["#f2c14d", "#ea8a2f"], width = 5, most = 60 } = {}) => {
  mvNumber("height_km", tallest, 0.01, 20000, 800); mvNumber("width", width, 1, 40, 5); mvNumber("most", most, 1, 500, 60);
  const rows = located(await rowsFrom(what)), said = height ?? value, numberOf = valueOf(said, 1);
  if (!rows.length) throw new Error("None of these rows has a place for a beam to stand on.");
  const strong = rows.map((row, at) => ({ row, amount: numberOf(row, at) })).filter((one) => one.amount > 0).sort((a, b) => b.amount - a.amount), beams = strong.slice(0, most);
  if (!beams.length) throw new Error(`No row has a number above 0${typeof said === "string" ? ` in "${said}"` : ""}, so no beam can rise. Say which field the height shows, such as { height: "population" }.`);
  // As tall as suits the area they stand in, so that a city and a continent both look right.
  const wide = beams.reduce((far, one) => Math.max(far, kmApart(beams[0].row, one.row)), 0), top = (tallest ?? clamp(wide * 0.22, 3, 1600)) * 1000, share = scaleOf(beams.map((one) => one.amount), { low: 0 }), plain = typeof color === "string" && !(color in RAMPS) ? color : null, ramp = typeof color === "function" ? null : rampAt(plain ? [plain, plain] : color);
  for (const one of beams) { one.up = top * Math.max(0.03, share(one.amount)); one.tint = typeof color === "function" ? color(one.row) ?? MV_YELLOW : cssOf(ramp(plain ? 0 : 1 - share(one.amount))); one.spots = null; }
  beams.reverse(); // the tallest in front
  const arrive = arriving(0.9), STEPS = 12;
  const painter = moving("things", ({ ctx, time, calm, touch, selected }) => {
    const come = arrive(time, calm), lens = mvLens();
    for (const one of beams) {
      const { row, up } = one, chosen = selected && row.card === selected, foot = row.height > 0 && row.height < 9000 ? row.height : groundAt(row.lon, row.lat);
      // The part over the horizon is seen even where its foot is not.
      let from = -1, x0 = 0, y0 = 0;
      for (let step = 0; step <= STEPS && from < 0; step++) if (lens.at(row.lon, row.lat, foot + up * come * step / STEPS)) { from = step; x0 = lens.x; y0 = lens.y; }
      if (from < 0 || !lens.at(row.lon, row.lat, foot + up * come)) continue;
      const x1 = lens.x, y1 = lens.y, long = Math.hypot(x1 - x0, y1 - y0);
      if (Math.max(x0, x1) < -40 || Math.min(x0, x1) > lens.width + 40 || Math.max(y0, y1) < -40 || Math.min(y0, y1) > lens.height + 40) continue;
      if (long > 1) {
        const nx = -(y1 - y0) / long, ny = (x1 - x0) / long, begin = 1 - from / STEPS;
        for (const [wideness, strength, tint] of [[2.4, 0.34, "#080a0e"], [3.6, 0.2, one.tint], [1.5, 0.5, one.tint], [0.55, 0.95, mvPale(one.tint)]]) {
          const light = ctx.createLinearGradient(x0, y0, x1, y1), half = width * wideness / 2 * (chosen ? 1.5 : 1);
          light.addColorStop(0, fade(tint, strength * (0.35 + 0.65 * begin))); light.addColorStop(0.35, fade(tint, strength * 0.72 * begin)); light.addColorStop(1, fade(tint, 0));
          ctx.fillStyle = light; ctx.beginPath(); ctx.moveTo(x0 - nx * half, y0 - ny * half); ctx.lineTo(x0 + nx * half, y0 + ny * half); ctx.lineTo(x1 + nx * half * 0.45, y1 + ny * half * 0.45); ctx.lineTo(x1 - nx * half * 0.45, y1 - ny * half * 0.45); ctx.closePath(); ctx.fill();
        }
        const middle = new Path2D(); middle.moveTo(x0, y0); middle.lineTo(x1, y1);
        touch(row, middle, Math.max(10, width * 2));
      }
      if (!from) { mvDot(ctx, x0, y0, width * 0.62, "#fffaf0", { glow: width * (chosen ? 2 : 1) }); touch(row, { x: x0, y: y0, radius: width + 3 }); }
    }
    return come < 1;
  }, { fps: 40 });
  const tallestFirst = [...beams].reverse();
  return { parts: [painter], more: { legend: [{ meaning: typeof said === "string" ? `Taller is more ${said.replaceAll("_", " ")}` : "Taller is more", color: tallestFirst[0].tint }], most: tallestFirst.slice(0, 10).map(({ row, amount }) => ({ title: row.title ?? row.name ?? null, value: amount })), left_out: rows.length - beams.length, height_km: +(top / 1000).toFixed(1) } };
});

// --- Below the ground --------------------------------------------------------------------------------------

/**
 * The line across an area along which depth changes most: { from, to, along(spot) } with km from its beginning. Where depth
 * has no direction, it follows the longest side of the area.
 */
function hdCut(spots) {
  // The middle as a mean of directions, so that the date line and a pole are places like any other.
  const sum = spots.reduce((all, one) => { const p = unit([one.lon, one.lat]); return all.map((part, at) => part + p[at]); }, [0, 0, 0]), middle = Math.hypot(...sum) > 1e-6 * spots.length ? { lon: Math.atan2(sum[1], sum[0]) / RAD, lat: Math.atan2(sum[2], Math.hypot(sum[0], sum[1])) / RAD } : spots[0];
  // Each spot in km east and north of the middle, true to distance and direction.
  const a = middle.lat * RAD, flatOf = ({ lon, lat }) => { const b = lat * RAD, d = (lon - middle.lon) * RAD, x = Math.cos(b) * Math.sin(d), y = Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(d), z = Math.sin(a) * Math.sin(b) + Math.cos(a) * Math.cos(b) * Math.cos(d), out = Math.hypot(x, y), far = Math.atan2(out, z) * EARTH_KM; return out < 1e-12 ? [0, 0] : [x / out * far, y / out * far]; };
  const places = spots.map((one) => [...flatOf(one), one.deep]), n = places.length, mean = [0, 1, 2].map((at) => places.reduce((all, one) => all + one[at], 0) / n);
  let xx = 0, yy = 0, xy = 0, xz = 0, yz = 0, zz = 0;
  for (const [x, y, z] of places) { const p = x - mean[0], q = y - mean[1], r = z - mean[2]; xx += p * p; yy += q * q; xy += p * q; xz += p * r; yz += q * r; zz += r * r; }
  const whole = xx * yy - xy * xy, gx = whole > 1e-6 * (xx + yy) ** 2 ? (xz * yy - yz * xy) / whole : 0, gy = whole > 1e-6 * (xx + yy) ** 2 ? (yz * xx - xz * xy) / whole : 0, told = zz ? (gx * xz + gy * yz) / zz : 0;
  let angle = told > 0.25 ? Math.atan2(gx, gy) : Math.PI / 2 - 0.5 * Math.atan2(2 * xy, xx - yy);
  if (Math.sin(angle) < 0) angle += Math.PI; // from west to east
  const s = Math.sin(angle), c = Math.cos(angle), offs = places.map(([x, y]) => (x - mean[0]) * s + (y - mean[1]) * c), low = offs.reduce((x, y) => Math.min(x, y), Infinity), high = offs.reduce((x, y) => Math.max(x, y), -Infinity), room = Math.max(5, (high - low) * 0.06), start = away(away(middle, 0, mean[1]), 90, mean[0]);
  return { from: away(start, angle / RAD, low - room), to: away(start, angle / RAD, high + room), km: high - low + 2 * room, offs: offs.map((one) => one - low + room), sorted_by: told > 0.25 ? "depth" : "length" };
}

rebuilt("below", async (what, { depth = "depth_km", scale, ramp = ["#fbe3a2", "#f2b04a", "#de6a35", "#a8321f", "#7a2340"], width = 460, height = 230, spots: marked = true } = {}) => {
  mvNumber("scale", scale, 0.01, 100, 1); mvNumber("width", width, 200, 1200, 460); mvNumber("height", height, 120, 700, 230);
  const rows = await rowsFrom(what), unitOf = typeof depth === "string" && /_m$/.test(depth) ? 0.001 : typeof depth === "string" && /_ft$/.test(depth) ? 0.0003048 : 1, numberOf = valueOf(depth);
  if (typeof depth === "string" && !rows.some((row) => row[depth] != null)) throw new Error(`No row has a field "${depth}". Say which one is the depth below the ground, such as { depth: "depth_km" }. They have: ${Object.keys(rows[0]).slice(0, 14).join(", ")}.`);
  const all = located(rows).map((row) => ({ row, lon: row.lon, lat: row.lat, deep: numberOf(row) * unitOf })).filter((one) => Number.isFinite(one.deep)).map((one) => ({ ...one, deep: Math.max(0, one.deep) }));
  if (!all.length) throw new Error("None of these rows has both a place and a depth.");
  const cut = hdCut(all), deepest = all.reduce((most, one) => Math.max(most, one.deep), 0) || 1, power = 10 ** Math.floor(Math.log10(deepest)), step = [0.2, 0.25, 0.5, 1, 2, 2.5].map((one) => one * power).find((one) => deepest / one <= 4.2) ?? power, floor = deepest * 1.07, darker = Array.isArray(ramp) ? rampAt(ramp) : rampAt([...rampOf(ramp)].reverse()), color = darker, TONES = 12;
  const bins = Array.from({ length: TONES }, () => []), dot = all.length > 4000 ? 1.8 : all.length > 600 ? 2.6 : 3.8, line = [cut.from, cut.to].map(({ lon, lat }) => [lon, lat, 0]), ground = path(line, { step: 40 }), middle = along(ground, 0.5);
  all.forEach((one, at) => { one.along = cut.offs[at] / cut.km; bins[Math.min(TONES - 1, Math.floor(one.deep / deepest * TONES))].push(one); });
  const words = (km) => (deepest < 1 ? `${Math.round(km * 1000)} m` : `${+km.toFixed(1)} km`), tick = Math.ceil(deepest / step), arrive = arriving(0.8);
  const holdId = `below the ground ${++mvGrips}`;
  let put = null, held = null; // where the person moved the picture to
  const painter = moving("things", ({ ctx, time, calm, touch, grip, selected, view: { free, panels, pitch } }) => {
    // Seen from above, a wall has no face: it comes in only as the view tilts, from 35 to 60 degrees off straight down.
    const come = arrive(time, calm), wall = ease((90 + pitch - 35) / 25), lens = mvLens(), chosen = selected ? all.find((one) => one.row.card === selected) : null;
    if (marked) bins.forEach((bin, tone) => {
      const dots = new Path2D();
      for (const one of bin) { if (!lens.at(one.lon, one.lat) || !lens.inside(4)) continue; const { x, y } = lens; if (dot < 3) dots.rect(x - dot / 2, y - dot / 2, dot, dot); else { dots.moveTo(x + dot * 0.75, y); dots.arc(x, y, dot * 0.75, 0, 2 * Math.PI); } touch(one.row, { x, y, radius: 5 }); }
      ctx.strokeStyle = MV_DARK; ctx.lineWidth = 1; if (all.length <= 4000) ctx.stroke(dots); ctx.fillStyle = cssOf(color((tone + 0.5) / TONES)); ctx.fill(dots);
    });
    // The picture belongs to an area on this side of the Earth.
    if (!lens.at(middle.lon, middle.lat)) return come < 1;
    const cx = lens.x, cy = lens.y, near = lens.inside(200), a = lens.at(line[0][0], line[0][1]) ? [lens.x, lens.y] : null, b = lens.at(line[1][0], line[1][1]) ? [lens.x, lens.y] : null;
    if (!near) return come < 1;
    const turned = a && b && a[0] > b[0], across = a && b ? Math.abs(b[0] - a[0]) : 0, w = Math.min(free.right - free.left - 20, lens.width * 0.3, clamp(across, width * 0.75, width * 1.5)), h = Math.min(free.bottom - free.top - 20, lens.height * 0.26, height), top = 34, side = 52, foot = 12;
    if (w < 110 || h < 76) return come < 1; // no room to read it
    // It hangs under its own line on the map. Where a panel of the map's is in the way, it goes above or beside it.
    const low = Math.max(cy, a?.[1] ?? cy, b?.[1] ?? cy) + 26, high = Math.min(cy, a?.[1] ?? cy, b?.[1] ?? cy) - 26 - h, spots = [[cx - w / 2, low], [cx - w / 2, high], [cx + across / 2 + 40, cy - h / 2], [cx - across / 2 - 40 - w, cy - h / 2], [free.right - w - 10, free.bottom - h - 10]].map(([x, y]) => [clamp(x, free.left, Math.max(free.left, free.right - w)), clamp(y, free.top, Math.max(free.top, free.bottom - h)), y]);
    const open = spots.find(([x, y, wanted]) => Math.abs(y - wanted) < 1 && !panels.some((one) => x < one[2] && x + w > one[0] && y < one[3] && y + h > one[1])) ?? spots.at(-1), left = clamp(put ? put[0] : open[0], free.left, Math.max(free.left, free.right - w)), up = clamp(put ? put[1] : open[1], free.top, Math.max(free.top, free.bottom - h));
    const x0 = left + side, x1 = left + w - 14, y0 = up + top, room = h - top - foot, fits = room / floor / ((x1 - x0) / cut.km), stretch = scale ?? (fits > 1 && fits < 1.3 ? 1 : fits), perKm = Math.min(room / floor, stretch * (x1 - x0) / cut.km) * come, shownStretch = perKm / come / ((x1 - x0) / cut.km);
    const xOf = (share) => mix(x0, x1, turned ? 1 - share : share), under = up < cy;
    ctx.save();
    // The cut on the map, tied to the upper corners of the picture.
    if (a && b) {
      const [from, to] = turned ? [b, a] : [a, b], flap = new Path2D(), edge = under ? up + h : up;
      flap.moveTo(from[0], from[1]); flap.lineTo(to[0], to[1]); flap.lineTo(x1, edge); flap.lineTo(x0, edge); flap.closePath();
      if (wall) { ctx.fillStyle = `rgba(16, 18, 22, ${0.34 * come * wall})`; ctx.fill(flap); } ctx.strokeStyle = `rgba(243, 242, 238, ${0.28 * come})`; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(from[0], from[1]); ctx.lineTo(x0, edge); ctx.moveTo(to[0], to[1]); ctx.lineTo(x1, edge); ctx.stroke();
    }
    mvLine(ctx, trace(ground).edge, MV_WHITE, 2, { strength: 0.95 * come });
    ctx.globalAlpha = come;
    cover(`${holdId} card`, [left, up, left + w, up + h]);
    ctx.beginPath(); ctx.roundRect(left, up, w, h, 9); ctx.fillStyle = "rgba(16, 18, 22, 0.9)"; ctx.fill(); ctx.strokeStyle = "rgba(243, 242, 238, 0.16)"; ctx.lineWidth = 1; ctx.stroke();
    const earth = ctx.createLinearGradient(0, y0, 0, y0 + room); earth.addColorStop(0, "rgba(120, 98, 76, 0.34)"); earth.addColorStop(1, "rgba(60, 34, 34, 0.12)"); ctx.fillStyle = earth; ctx.fillRect(x0, y0, x1 - x0, room);
    ctx.textBaseline = "middle"; ctx.textAlign = "right"; ctx.font = `500 11px ${LETTERS}`;
    const sparse = Math.max(1, Math.ceil(13 / Math.max(1, step * perKm / come))); // in a small picture not every line has room for its number
    for (let at = 1; at <= tick; at++) { const y = y0 + at * step * perKm; if (y > y0 + room + 1) break; ctx.strokeStyle = "rgba(243, 242, 238, 0.14)"; ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke(); if (at % sparse === 0) { ctx.fillStyle = "#aeb6bd"; ctx.fillText(words(at * step), x0 - 7, y); } }
    ctx.fillStyle = "#d7dbde"; ctx.fillText("Ground", x0 - 7, y0); ctx.strokeStyle = "#f3f2ee"; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y0); ctx.stroke();
    ctx.textAlign = "left"; ctx.fillStyle = "#ffffff"; ctx.font = `600 12px ${LETTERS}`; ctx.fillText("Below the ground", left + 12, up + 16); const titled = ctx.measureText("Below the ground").width;
    ctx.textAlign = "right"; ctx.fillStyle = "#aeb6bd"; ctx.font = `500 11px ${LETTERS}`; 
    const drawn = Math.abs(shownStretch - 1) > 0.05 ? `depth × ${numberText(+shownStretch.toPrecision(2))}` : "true to scale", facts = [`${hdKm(cut.km)} across, ${drawn}`, drawn].find((one) => ctx.measureText(one).width < w - titled - 34);
    if (facts) ctx.fillText(facts, x1, up + 16);
    const reach = (one) => [xOf(one.along), y0 + Math.min(room, one.deep * perKm)];
    if (all.length <= 400) bins.forEach((bin, tone) => { ctx.beginPath(); for (const one of bin) { const [x, y] = reach(one); ctx.moveTo(x, y0); ctx.lineTo(x, y); } ctx.strokeStyle = cssOf(color((tone + 0.5) / TONES), all.length > 120 ? 0.2 : HALF); ctx.lineWidth = 1; ctx.stroke(); });
    bins.forEach((bin, tone) => {
      const dots = new Path2D();
      for (const one of bin) { const [x, y] = reach(one); if (dot < 3) dots.rect(x - dot / 2, y - dot / 2, dot, dot); else { dots.moveTo(x + dot, y); dots.arc(x, y, dot, 0, 2 * Math.PI); } touch(one.row, { x, y, radius: 5 }); }
      ctx.fillStyle = cssOf(color((tone + 0.5) / TONES)); ctx.fill(dots);
    });
    if (chosen) { const [x, y] = reach(chosen); mvDot(ctx, x, y, 5, "#ffffff", { glow: 6 }); if (lens.at(chosen.lon, chosen.lat)) mvDot(ctx, lens.x, lens.y, 5, "#ffffff", { glow: 6 }); }
    ctx.restore();
    grip(holdId, { left, top: up, width: w, height: top - 8 }, ({ phase, x, y }) => { if (phase === "start") held = [x - left, y - up]; else if (phase === "move" && held) put = [x - held[0], y - held[1]]; else if (phase === "end") held = null; }, "move");
    return come < 1;
  }, { fps: 40 });
  const sorted = all.map((one) => one.deep).sort((p, q) => p - q);
  return { parts: [painter], more: { legend: [0, 0.5, 1].map((share) => ({ meaning: `${words(+(deepest * share).toPrecision(3))} deep`, color: cssOf(color(share)) })), deepest_km: +deepest.toFixed(2), middle_km: +sorted[Math.floor(sorted.length / 2)].toFixed(2), left_out: rows.length - all.length,
    about: `A cut through the ground along the white line on the map, ${Math.round(cut.km)} km long, laid ${cut.sorted_by === "depth" ? "the way depth changes most" : "along the area"}. Everything beside the line is drawn at its nearest point on it.` } };
});

// --- Smoke, ash and dust -----------------------------------------------------------------------------------

/**
 * Areas that lie together, as groups. One picture over areas far apart would be too coarse to show any of them: the ash of
 * two volcanoes on two sides of the Earth would be less than a cell each. At most 30 groups, by joining the nearest.
 */
function hdNear(geometries) {
  const one = geometries.map((geometry) => {
    let from = null, west = Infinity, east = -Infinity, south = 90, north = -90;
    for (const [lon, lat] of geometry.coordinates.flat(geometry.type === "Polygon" ? 1 : 2)) { from = from == null ? lon : from + wrap(lon - from); west = Math.min(west, from); east = Math.max(east, from); south = Math.min(south, lat); north = Math.max(north, lat); }
    return { geometry, lon: wrap((west + east) / 2), lat: (south + north) / 2, wide: Math.max(east - west, north - south, 0.01) * 111 };
  }).sort((a, b) => b.wide - a.wide);
  for (let reach = 1.5; ; reach *= 2) {
    const groups = [];
    for (const area of one) {
      const near = groups.filter((group) => group.some((other) => kmApart(area, other) < reach * (area.wide + other.wide)));
      if (near.length) { near[0].push(area, ...near.slice(1).flat()); for (const gone of near.slice(1)) groups.splice(groups.indexOf(gone), 1); } else groups.push([area]);
    }
    if (groups.length <= 30 || reach > 1e5) return groups.map((group) => group.map(({ geometry }) => geometry));
  }
}

/** Where an area is, as a grid from 0 outside to 1 inside, with an edge that fades. */
function hdMask(geometries, cells = 96) {
  const shapes = []; // the rings of each area by itself: a hole is cut out of its own area, never out of another that lies over it
  let start = null;
  for (const geometry of geometries) for (const part of geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates) { const rings = []; shapes.push(rings); for (const ring of part) {
    // Each ring goes on past the date line rather than jumping back, and all lie on the same turn of the Earth.
    let before = start ?? ring[0][0], out = [];
    for (const [lon, lat] of ring) { before += wrap(lon - before); start ??= before; out.push([before, lat]); }
    rings.push(out);
  } }
  const all = shapes.flat(2), [w, s, e, n] = all.reduce((box, [lon, lat]) => [Math.min(box[0], lon), Math.min(box[1], lat), Math.max(box[2], lon), Math.max(box[3], lat)], [Infinity, Infinity, -Infinity, -Infinity]), pad = Math.max(e - w, n - s) * 0.12 || 0.05;
  const west = w - pad, east = Math.min(west + 360, e + pad), south = Math.max(-89.9, s - pad), north = Math.min(89.9, n + pad), width = cells, height = cells;
  let values = new Float64Array(width * height);
  for (let row = 0; row < height; row++) {
    const lat = south + (row + 0.5) / height * (north - south);
    for (const rings of shapes) {
      const cuts = [];
      for (const ring of rings) for (let at = 0, last = ring.length - 1; at < ring.length; last = at++) { const [ax, ay] = ring[at], [bx, by] = ring[last]; if (ay > lat !== by > lat) cuts.push(ax + (lat - ay) / (by - ay) * (bx - ax)); }
      cuts.sort((x, y) => x - y);
      for (let at = 0; at + 1 < cuts.length; at += 2) for (let column = Math.max(0, Math.ceil((cuts[at] - west) / (east - west) * width - 0.5)); column < width && west + (column + 0.5) / width * (east - west) <= cuts[at + 1]; column++) values[row * width + column] = 1;
    }
  }
  if (!values.some(Boolean)) values[Math.floor(height / 2) * width + Math.floor(width / 2)] = 1; // thinner than a cell
  for (let pass = 0; pass < 3; pass++) for (const [step, line] of [[1, width], [width, 1]]) { // three plain means are as good as a round blur
    const next = new Float64Array(values.length), reach = 3;
    for (let one = 0; one < (step === 1 ? height : width); one++) for (let at = 0; at < width; at++) { let sum = 0; for (let by = -reach; by <= reach; by++) if (at + by >= 0 && at + by < width) sum += values[one * line + (at + by) * step]; next[one * line + at * step] = sum / (2 * reach + 1); }
    values = next;
  }
  return { west, south, east, north, width, height, values };
}

/** Places that lie within a few km of each other as one with their count: a soft cloud looks the same, and is made a hundred times quicker. */
function hdHeaps(spots, km) {
  const heaps = new Map(), step = km / 111.32;
  for (const { lon, lat } of spots) { const row = Math.round(lat / step), wide = step / Math.max(0.05, Math.cos(row * step * RAD)), key = `${row},${Math.round(lon / wide)}`, heap = heaps.get(key); if (heap) heap.count++; else heaps.set(key, { lon, lat, count: 1 }); }
  return [...heaps.values()];
}

rebuilt("cloud", async (what, { from_ft, to_ft, from_m, to_m, color = "#b7afa4", strength = 0.62, wind, radius_km: around = 60, label = true } = {}) => {
  mvNumber("strength", strength, 0.05, 1, 0.62); mvNumber("radius_km", around, 0.1, 3000, 60);
  const tint = rgbaOf(color), field = !Array.isArray(what) && what?.values ? what : null, rows = field ? [] : await Promise.all((await rowsFrom(typeof what === "string" && !/^r\d+$/.test(what) ? [what] : what)).map((one) => (typeof one === "string" ? areaFrom(one) : one)));
  const metres = (feet, plain, fallback) => { const said = feet ?? plain, read = valueOf(said, fallback), times = feet != null ? 0.3048 : 1; return (row) => { const one = read(row); return Number.isFinite(one) ? one * (said == null ? 1 : times) : fallback; }; }, lowOf = metres(from_ft, from_m, 0), highOf = metres(to_ft, to_m, 3000);
  // Everything between the same two heights is one cloud.
  const clouds = new Map(), put = (row, list) => { const low = lowOf(row), high = highOf(row), key = `${low}|${high}`; if (!(low >= -500 && high > low && high <= 1e5)) throw new Error(`A cloud lies between two heights, the upper one higher: from_ft and to_ft, or from_m and to_m. These were ${Math.round(low)} m and ${Math.round(high)} m.`); (clouds.get(key) ?? clouds.set(key, { low, high, areas: [], spots: [], grids: [], rows: [] }).get(key))[list].push(row); };
  if (field) put(field, "grids");
  for (const row of rows) { const shape = row?.geometry ?? row; if (/Polygon$/.test(shape?.type ?? "")) put(row, "areas"); else if (row?.grid) put(row, "grids"); else if (Number.isFinite(row?.lon) && Number.isFinite(row?.lat)) put(row, "spots"); }
  if (!clouds.size) throw new Error("map.cloud needs areas, places or a grid: rows with a geometry, rows with lon and lat, or { west, south, east, north, width, height, values }.");
  if (clouds.size > 30) throw new Error(`These rows lie between ${clouds.size} different pairs of heights, and at most 30 clouds can be drawn. Give one from_ft and to_ft for all.`);
  const parts = [], all = [], soft = (x, y) => 0.5 + 0.22 * Math.sin(x * 5.1 + 1.7 * Math.sin(y * 3.3)) + 0.17 * Math.sin(y * 7.7 + 2.1 * Math.sin(x * 4.2)) + 0.11 * Math.sin((x + y) * 13.7);
  for (const cloud of clouds.values()) {
    const masks = [...hdNear(cloud.areas.map((row) => row.geometry ?? row)).map((some) => hdMask(some)), ...(cloud.spots.length ? [density(hdHeaps(cloud.spots, around / 4), { radius_km: around, cells: 96, weight: (one) => one.count })] : []), ...cloud.grids.map((row) => { const grid = row.grid ?? row; checkGrid(grid); return grid; })];
    for (const mask of masks) {
      const top = mask.most ?? mask.values.reduce((most, one) => (one > most ? one : most), 0), value = (one) => clamp((one ?? 0) / (top || 1) * 1.15), wide = eastOf(mask) - mask.west, tall = mask.north - mask.south, SHEETS = 7, columns = Math.min(140, Math.max(24, Math.ceil(wide / 2.5))), lines = Math.min(72, Math.max(24, Math.ceil(tall / 2.5)));
      if (!top) continue;
      const image = shade(mask, (one, { edge }) => { const share = value(one) * Math.min(1, edge * 2); return share > 0.004 ? [255, 255, 255, 255 * share] : null; }, { size: 256 }).image, positions = [], uv = [], colors = [], triangles = [], each = 1 - (1 - strength) ** (1 / SHEETS * 1.6);
      for (let sheet = 0; sheet < SHEETS; sheet++) {
        const up = sheet / (SHEETS - 1), lift = mix(cloud.low, cloud.high, up), first = positions.length / 3, full = Math.sin(Math.PI * mix(0.2, 0.8, up)), swell = 1 + 0.07 * (1 - full), light = mix(0.66, 1.06, up);
        for (let y = 0; y <= lines; y++) for (let x = 0; x <= columns; x++) {
          const u = x / columns, v = y / lines, thick = soft(u * 1.3 + sheet * 0.61, v * 1.3 + sheet * 0.37);
          positions.push(mask.west + wide * u, mask.south + tall * v, lift + (cloud.high - cloud.low) / SHEETS * (thick - 0.5));
          uv.push(clamp(0.5 + (u - 0.5) * swell), clamp(0.5 + (v - 0.5) * swell));
          colors.push(Math.min(255, tint[0] * light), Math.min(255, tint[1] * light), Math.min(255, tint[2] * light), 255 * clamp(each * full * (0.45 + 1.1 * thick)));
          if (x < columns && y < lines) { const at = first + y * (columns + 1) + x; triangles.push(at, at + 1, at + columns + 2, at, at + columns + 2, at + columns + 1); }
        }
      }
      parts.push(await map.mesh({ positions, triangles, colors, uv, image, seeThrough: true }));
      all.push({ ...cloud, mask, value });
    }
  }
  if (!all.length) throw new Error("Every value of this grid is 0 or unknown, so there is no cloud to draw.");
  parts.push(stand(rows.filter((row) => row?.card)));

  const blowing = wind == null ? null : wind?.u?.length ? wind : typeof wind === "string" || Array.isArray(wind) || wind?.grid ? (await rowsFrom(wind)).find((row) => row.grid?.u)?.grid : Number.isFinite(wind?.u) && Number.isFinite(wind?.v) ? { still: wind } : null;
  if (wind != null && !blowing) throw new Error("wind is { u, v } in metres a second to the east and north, or the wind grid of weather_field.");
  if (blowing) {
    // Lighter wisps go through the cloud with the wind, much quicker than in truth, and thin out where it ends.
    const puff = map.canvas(64, 64, (ctx) => { const round = ctx.createRadialGradient(32, 32, 0, 32, 32, 32), pale = tint.map((one, at) => (at < 3 ? mix(one, 255, 0.2) : 255)); round.addColorStop(0, cssOf(pale, 0.55)); round.addColorStop(0.5, cssOf(pale, 0.2)); round.addColorStop(1, cssOf(pale, 0)); ctx.fillStyle = round; ctx.fillRect(0, 0, 64, 64); }), wisps = [];
    for (const one of all) for (let at = 0, tries = 0; at < 60 / Math.min(6, all.length) && tries < 2000; tries++) {
      const u = (tries * 0.754877) % 1, v = (tries * 0.56984) % 1, lon = one.mask.west + u * (eastOf(one.mask) - one.mask.west), lat = one.mask.south + v * (one.mask.north - one.mask.south);
      if (one.value(sample(one.mask, lon, lat)) < 0.35) continue;
      const blown = blowing.still ?? sample(blowing, lon, lat), long = Math.hypot(blown?.u ?? 0, blown?.v ?? 0) || 1, size = Math.max(eastOf(one.mask) - one.mask.west, one.mask.north - one.mask.south) * 111;
      if (blown?.u != null) wisps.push({ one, lon, lat, up: mix(one.low, one.high, 0.35 + 0.6 * ((at * 0.618) % 1)), phase: (at * 0.381966) % 1, heading: Math.atan2(blown.u, blown.v) / RAD, go: size * 0.35 * clamp(long / 15, 0.25, 1.6), size: size * 0.05 });
      at++;
    }
    parts.push(onCanvas("flow", ({ ctx, time, calm }) => {
      const lens = mvLens();
      for (const { one, lon, lat, up, phase, heading, go, size } of wisps) {
        const t = calm ? 0.5 : (time / 16 + phase) % 1, spot = away({ lon, lat }, heading, (t - 0.5) * go), inside = one.value(sample(one.mask, spot.lon, spot.lat)) * Math.sin(Math.PI * t);
        if (inside < 0.05 || !lens.at(spot.lon, spot.lat, up) || !lens.inside(200)) continue;
        const radius = Math.min(260, size * 1000 * project(spot.lon, spot.lat, up).pixelsPerMetre);
        ctx.globalAlpha = clamp(inside) * strength * 0.7; ctx.drawImage(puff, lens.x - radius, lens.y - radius, radius * 2, radius * 2);
      }
      ctx.globalAlpha = 1;
    }, { fps: 20 }));
  }
  const feet = from_ft != null || to_ft != null, tell = (up) => (feet ? `${(Math.round(up / 0.3048 / 100) * 100).toLocaleString("en-US")} ft` : `${Math.round(up).toLocaleString("en-US")} m`);
  const marks = all.slice(0, 12).map((one) => { const wide = eastOf(one.mask) - one.mask.west; return { lon: wrap(one.mask.west + wide * 0.93), lat: mix(one.mask.south, one.mask.north, 0.5), low: one.low, high: one.high }; });
  parts.push(onCanvas("area", ({ ctx, touch, spread }) => {
    for (const { areas, spots } of clouds.values()) {
      if (areas.length <= 400) for (const row of areas) if (row.card) touch(row, trace(row.geometry).area);
      if (spots.length <= 5000) for (const row of spots) { const at = project(row.lon, row.lat); if (at.visible && row.card) touch(row, { x: at.x, y: at.y, radius: 9 }); }
    }
    // The ash of one volcano is a speck from far away: a ring says where to look, and goes once the cloud itself can be seen.
    for (const { mask } of all) {
      const wide = eastOf(mask) - mask.west, lat = (mask.south + mask.north) / 2, at = project(wrap(mask.west + wide / 2), lat);
      const across = Math.max(wide * Math.cos(lat * RAD), mask.north - mask.south) * 111320 * at.pixelsPerMetre;
      if (!at.visible || !(across < 60)) continue;
      const ring = new Path2D(); ring.arc(at.x, at.y, Math.max(11, across / 2 + 5), 0, 7);
      ctx.lineWidth = 4; ctx.strokeStyle = "rgba(8, 12, 16, 0.6)"; ctx.stroke(ring); ctx.lineWidth = 2; ctx.strokeStyle = "#f2c14d"; ctx.stroke(ring);
    }
    if (!label) return;
    const lens = mvLens();
    for (const one of marks) {
      if (!lens.at(one.lon, one.lat, one.low)) continue;
      const x = lens.x, y = lens.y;
      if (!lens.at(one.lon, one.lat, one.high) || Math.hypot(lens.x - x, lens.y - y) < 26) continue; // seen from above, a height is no distance
      const upright = new Path2D(), ends = [[lens.x, lens.y, one.high], [x, y, one.low]]; upright.moveTo(x, y); upright.lineTo(lens.x, lens.y); mvLine(ctx, upright, MV_WHITE, 1, { strength: 0.8 });
      const made = ends.map(([, , up]) => plate(ctx, tell(up), { size: 12, pad: 5 }));
      spread(ends.map(([px, py, up], at) => ({ x: px, y: py, width: made[at].width, height: made[at].height, gap: 6, text: tell(up) }))).forEach((spot, at) => { if (spot) made[at].draw(ctx, spot.left, spot.top); });
    }
  }));
  return { parts, more: { legend: [{ meaning: all.length === 1 ? `${tell(all[0].low)} to ${tell(all[0].high)}` : "Cloud", color: cssOf(tint) }], clouds: all.length } };
});

// --- What something can reach --------------------------------------------------------------------------------

rebuilt("dome", async (what, { radius_km: radius, height_km: height, color, elevation_deg: lowest = 0, group } = {}) => {
  if (typeof radius === "number") mvNumber("radius_km", radius, 0.01, 10000, 240); if (typeof height === "number") mvNumber("height_km", height, 0.01, 50000, 15); mvNumber("elevation_deg", lowest, 0, 89, 10);
  const MOST = 250, list = typeof what === "string" && !/^r\d+$/.test(what) ? [await spotFrom(what)] : Array.isArray(what) && what.length >= 2 && what.length <= 3 && what.every((one) => typeof one === "number") ? [await spotFrom(what)] : await rowsFrom(what), rows = [];
  await mvEach(list.slice(0, 5000), 6, async (one, at) => { rows[at] = one && !Array.isArray(one) && typeof one === "object" ? one : await spotFrom(one); });
  const good = located(rows), space = good.filter((row) => row.norad_id != null || row.height > 1e5), ground = good.filter((row) => !space.includes(row)), far = valueOf(radius), tall = valueOf(height), paint = mvColors(good, { color, group }, MV_YELLOW);
  if (!good.length) throw new Error("map.dome needs places: a name, [lon, lat], or rows with lon and lat.");
  const domes = ground.slice(0, MOST).map((row, at) => { const up = tall(row, at), own = far(row, at), km = Number.isFinite(own) && own > 0 ? own : up > 0 ? hdReach(up, lowest) : NaN; return { row, km: Math.min(km, 10000), up: up > 0 ? up : Math.min(km, 10000), tint: paint.of(row, at) }; }).filter((one) => one.km > 0);
  if (ground.length && !domes.length && !space.length) throw new Error("Say how far it reaches: { radius_km: 240 }, a field that holds it, or height_km with elevation_deg for how far something at that height is seen.");
  const seers = space.slice(0, MOST).map((row, at) => ({ row, tint: paint.of(row, at), ring: null, at: null })), parts = [];
  if (domes.length) {
    const ROUND = domes.length > 60 ? 36 : 64, UP = domes.length > 60 ? 8 : 14, positions = [], colors = [], triangles = [], arcs = [];
    for (const { row, km, up, tint } of domes) {
      const [r, g, b] = rgbaOf(tint), first = positions.length / 3, foot = Math.max(0, row.height > 0 && row.height < 9000 ? row.height : 0), at = (turn, rise) => { const spot = away(row, turn, km * Math.cos(rise)); return [spot.lon, spot.lat, foot + 60 + up * 1000 * Math.sin(rise)]; };
      for (let level = 0; level <= UP; level++) for (let turn = 0; turn <= ROUND; turn++) {
        const rise = level / UP * Math.PI / 2;
        positions.push(...at(turn % ROUND * 360 / ROUND, rise)); colors.push(r, g, b, mix(74, 20, Math.sin(rise)));
        if (level < UP && turn < ROUND) { const corner = first + level * (ROUND + 1) + turn; triangles.push(corner, corner + 1, corner + ROUND + 2, corner, corner + ROUND + 2, corner + ROUND + 1); }
      }
      // Two thin arcs over the top show its shape without hiding what is under it.
      if (domes.length <= 60) for (const turn of [0, 90]) arcs.push({ color: fade(tint, 0.5), width: 1.2, points: Array.from({ length: 41 }, (_, one) => { const rise = one / 40 * Math.PI; return rise <= Math.PI / 2 ? at(turn, rise) : at(turn + 180, Math.PI - rise); }) });
    }
    parts.push(await map.mesh({ positions, triangles, colors, seeThrough: true }));
    if (arcs.length) parts.push(await map.lines(arcs));
  }
  const arrive = arriving(), corners = domes.length > 60 ? 48 : 96;
  parts.push(moving("area", ({ ctx, time, calm, touch, selected }) => {
    const come = arrive(time, calm), lens = mvLens();
    for (const { row, km, tint, up } of domes) {
      const ring = mvRing(lens, row, km, corners), chosen = selected && row.card === selected, told = row.card ? row : { title: row.title ?? row.name ?? "Reach", lon: row.lon, lat: row.lat, details: { "Reach (km)": Math.round(km), "Up to (km)": Math.round(up) } };
      mvLine(ctx, ring, tint, chosen ? 3 : 1.8, { strength: come, glow: 0.8 });
      touch(told, ring);
      if (lens.at(row.lon, row.lat, row.height > 0 && row.height < 9000 ? row.height : groundAt(row.lon, row.lat)) && lens.inside(10)) { mvDot(ctx, lens.x, lens.y, 3.2, MV_WHITE); touch(told, { x: lens.x, y: lens.y, radius: 6 }); }
    }
    for (const one of seers) {
      const { row, tint } = one, km = hdReach(row.height / 1000, lowest), spot = `${row.lon},${row.lat}`;
      if (!(km > 1) || mvGone(row)) continue;
      if (one.at !== spot) { one.at = spot; one.ring = circle(row, km, 96); }
      const { area, edge } = trace(one.ring), chosen = selected && row.card === selected;
      ctx.fillStyle = fade(tint, (seers.length > 30 ? 0.05 : 0.13) * come); ctx.fill(area); mvLine(ctx, edge, tint, chosen ? 2.8 : 1.5, { strength: come, glow: 0.7 });
      touch(row.card ? row : { title: row.title ?? "Satellite", lon: row.lon, lat: row.lat, details: { "Sees around it (km)": Math.round(km) } }, area);
      if (!lens.at(row.lon, row.lat, row.height)) continue;
      const { x, y } = lens, sides = new Path2D();
      // The two edges of what it sees that lie farthest apart on the screen.
      const seen = one.ring.map(([lon, lat]) => (lens.at(lon, lat) ? [lens.x, lens.y, Math.atan2(lens.y - y, lens.x - x)] : null)).filter(Boolean);
      if (seen.length > 8 && seers.length <= 60) {
        const mid = Math.atan2(seen.reduce((sum, at) => sum + Math.sin(at[2]), 0), seen.reduce((sum, at) => sum + Math.cos(at[2]), 0)), off = (at) => Math.atan2(Math.sin(at[2] - mid), Math.cos(at[2] - mid)), a = seen.reduce((best, at) => (off(at) < off(best) ? at : best)), b = seen.reduce((best, at) => (off(at) > off(best) ? at : best));
        if (off(b) - off(a) < Math.PI) { sides.moveTo(a[0], a[1]); sides.lineTo(x, y); sides.lineTo(b[0], b[1]); ctx.fillStyle = fade(tint, 0.07 * come); ctx.fill(sides); ctx.strokeStyle = fade(tint, 0.5 * come); ctx.lineWidth = 1; ctx.stroke(sides); }
      }
      mvStamp(ctx, mvCraft("satellite", "#ffffff", seers.length > 30 ? 12 : 20), x, y, 0);
      touch(row, { x, y, radius: 11 });
    }
    return come < 1;
  }));
  const shown = [...domes, ...seers.map(({ row }) => ({ row, km: hdReach(row.height / 1000, lowest) }))];
  return { parts, more: { legend: paint.legend, left_out: list.length - shown.length, reach: shown.slice(0, 20).map(({ row, km }) => ({ title: row.title ?? row.name ?? null, radius_km: Math.round(km) })) } };
});
