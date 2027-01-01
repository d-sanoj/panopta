// Building blocks: ground. Heat, contours, columns, raised areas, spotlight and nearest zones. The first part (land...) is
// also used by blocks-earth.js.

/** The next round number at or above a value: 1, 2 or 5 times a power of ten. */
function landRound(value) { const ten = 10 ** Math.floor(Math.log10(value)), part = value / ten; return +((part <= 1.0001 ? 1 : part <= 2.0001 ? 2 : part <= 5.0001 ? 5 : 10) * ten).toPrecision(1); }
const landName = (row) => String(row.title ?? row.name ?? "Unnamed");
/** A number the code gave, or its default. Anything that is not a number inside the limits is said, not guessed. */
function landNumber(name, value, fallback, low, high) {
  if (value == null) return fallback;
  if (typeof value !== "number" || !(value >= low && value <= high)) throw new Error(`${name} is a number from ${low} to ${high.toLocaleString("en-US")}, not ${JSON.stringify(value) ?? value}.`);
  return value;
}

/** A field given as a grid, as rows whose first with a grid is meant, or as a result id: { grid, rows, low, high }. Its values become numbers or null. */
async function landGrid(what, name = "values") {
  const rows = typeof what === "string" ? await map.rows(what) : Array.isArray(what) ? what : [], row = rows.find((one) => one?.grid) ?? (what?.grid ? what : null), grid = row?.grid ?? what;
  if (!row && rows.length) throw new Error("These rows have no field in them. Give a grid, or make one of points with map.density(rows, { radius_km }).");
  checkGrid(grid);
  standField(grid);
  if (!(grid.north > grid.south) || ![grid.west, grid.south, grid.east, grid.north].every(Number.isFinite)) throw new Error("A grid needs west, south, east and north in degrees, with its rows from south to north.");
  const raw = name === "speed" && !grid.speed && grid.u && grid.v ? Array.from(grid.u, (u, at) => (u == null || grid.v[at] == null ? null : Math.hypot(u, grid.v[at]))) : grid[name];
  if (raw?.length !== grid.width * grid.height) throw new Error(`This grid has no "${name}". It has: ${Object.keys(grid).filter((key) => grid[key]?.length === grid.width * grid.height).join(", ")}.`);
  let low = Infinity, high = -Infinity;
  const values = Array.from(raw, (value) => { const number = finite(value); if (!Number.isFinite(number)) return null; if (number < low) low = number; if (number > high) high = number; return number; });
  if (low > high) throw new Error("This grid holds no numbers.");
  return { grid: { west: grid.west, south: grid.south, east: grid.east, north: grid.north, width: grid.width, height: grid.height, values }, rows: row?.card ? [row] : [], low, high };
}
/** The place in a grid where its value is this. */
function landSpot(grid, value) {
  const { west, south, north, width, height, values } = grid, at = values.indexOf(value);
  return { lon: wrap(west + (at % width) / (width - 1) * (eastOf(grid) - west)), lat: south + Math.floor(at / width) / (height - 1) * (north - south), value };
}

/** How far a set of places reaches, in km across, leaving out the last few that lie far off. */
function landSpan(spots) {
  const all = spots.map((one) => unit([one.lon, one.lat])), sum = [0, 1, 2].map((part) => all.reduce((total, one) => total + one[part], 0) / all.length), long = Math.hypot(...sum);
  if (long < 0.05) return 20000;
  const far = Float64Array.from(all, (one) => Math.acos(clamp((one[0] * sum[0] + one[1] * sum[1] + one[2] * sum[2]) / long, -1, 1))).sort();
  return Math.min(20000, 2 * EARTH_KM * far[Math.floor((far.length - 1) * 0.95)]);
}
/** A radius that suits how close these places lie together: the usual way from one of them to its nearest few. */
function landReach(spots) {
  const span = landSpan(spots);
  if (!(span > 0)) return 50;
  const others = spots.filter((_, at) => at % Math.ceil(spots.length / 4000) === 0).map((one) => unit([one.lon, one.lat])), asked = others.filter((_, at) => at % Math.ceil(others.length / 150) === 0);
  const few = Math.min(others.length - 1, Math.max(2, Math.round(spots.length ** 0.4 * others.length / spots.length)));
  const near = Float64Array.from(asked, (a) => Float64Array.from(others, (b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).sort()[few] * EARTH_KM).sort();
  return clamp(near[near.length >> 1], span / 120, span / 12);
}
/**
 * The field of many places, quick for any number of them: those much closer together than the radius count as one.
 * The radius grows when the picture could not show it over so wide an area. Gives the grid, with radius_km.
 */
function landField(spots, { radius, weight = null, bbox = null }) {
  let west = 0, east = 0, south = 90, north = -90;
  for (const { lon, lat } of spots) { const x = wrap(lon - spots[0].lon); west = Math.min(west, x); east = Math.max(east, x); south = Math.min(south, lat); north = Math.max(north, lat); }
  if (bbox) { [west, south, east, north] = bbox; if (east <= west) east += 360; }
  const narrow = Math.max(0.1, Math.cos(Math.min(89, Math.max(Math.abs(south), Math.abs(north))) * RAD)), extent = Math.min(360, Math.max(east - west, north - south)) * 111, far = Math.max(radius, extent / 450);
  let points = spots;
  if (spots.length > 400) {
    const cells = new Map(), step = far * 0.7 / 111;
    for (const one of spots) {
      const heavy = weight ? weight(one) : 1, row = Math.floor(one.lat / step), wide = step / Math.max(0.01, Math.cos(row * step * RAD)), key = `${row},${Math.floor(one.lon / wide)}`, cell = cells.get(key);
      if (!(heavy > 0)) continue;
      if (cell) { cell.weight += heavy; cell.lon += (one.lon - cell.lon) * heavy / cell.weight; cell.lat += (one.lat - cell.lat) * heavy / cell.weight; } else cells.set(key, { lon: one.lon, lat: one.lat, weight: heavy });
    }
    points = [...cells.values()];
    weight = (one) => one.weight;
  }
  return { ...density(points, { radius_km: far, weight, bbox, cells: Math.round(clamp((bbox ? extent : Math.min(39960, extent + 8 * far / narrow)) / far * 3, 96, 600)) }), radius_km: far };
}
/** The heights of the ground at some places, 0 where nobody knows yet. */
async function landHeights(spots) { try { return (await map.heights(spots.map((one) => [one.lon, one.lat]))).map((one) => one ?? 0); } catch { return spots.map(() => 0); } }

/**
 * Areas given by name, as rows, as GeoJSON or as a result id, each once with the rows that mean it: { areas, missing, left_out }.
 * `amount(row)` is added up for each; the areas with most come first.
 */
async function landAreas(what, amount = () => 1, most = 150) {
  const list = typeof what === "string" ? (/^r\d+$/i.test(what) ? await map.rows(what) : [what]) : what?.type === "FeatureCollection" ? what.features : Array.isArray(what) ? what : what ? [what] : [];
  if (!list.length) throw new Error('There are no areas to show. Give names such as ["India", "Japan"], or rows with a geometry.');
  const groups = new Map();
  for (const given of list) {
    const one = given?.type === "Feature" ? { ...given.properties, geometry: given.geometry } : given, shape = /Polygon$/.test(one?.geometry?.type ?? one?.type ?? ""), key = shape ? one : typeof one === "string" ? one : one?.name ?? one?.country ?? one?.title ?? one, value = amount(one);
    const group = groups.get(key) ?? groups.set(key, { one, rows: [], amount: NaN }).get(key);
    group.rows.push(one);
    if (Number.isFinite(value)) group.amount = (group.amount || 0) + value;
  }
  const wanted = [...groups.values()].sort((a, b) => (b.amount || 0) - (a.amount || 0) || b.rows.length - a.rows.length), found = [], missing = [];
  let next = 0, wrong = null;
  const look = async () => { while (next < Math.min(most, wanted.length)) { const at = next++, { one, rows, amount: total } = wanted[at]; try { const area = await areaFrom(one); if (!/Polygon$/.test(area?.geometry?.type ?? "")) throw new Error(`${area?.name ?? "This place"} has no border.`); found[at] = { ...area, name: area.name ?? landName(one), rows, amount: total }; } catch (error) { wrong ??= error; missing.push(typeof one === "string" ? one : landName(one ?? {})); } } };
  await Promise.all(Array.from({ length: 6 }, look));
  const areas = found.filter(Boolean);
  if (!areas.length) throw wrong;
  // One region out of eight names is not a drawing of the eight: titles of quakes or fires are not names of regions.
  if (missing.length >= 3 && missing.length > areas.length) throw new Error(`Only ${areas.length} of ${areas.length + missing.length} names are regions. Not found: ${missing.slice(0, 5).join("; ")}. Give the names of countries, states or cities, and count or add up what lies in each first, such as [{ name: "Japan", value: 2 }].`);
  return { areas, missing, left_out: Math.max(0, wanted.length - most) };
}
/** The polygons of an area, each a list of rings, and whether a spot is inside. */
const landParts = (geometry) => (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates);
const landHolds = (geometry, lon, lat) => landParts(geometry).some((rings) => rings.reduce((inside, ring) => { for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [ax, ay] = ring[i], [bx, by] = ring[j]; if (ay > lat !== by > lat && lon < (bx - ax) * (lat - ay) / (by - ay) + ax) inside = !inside; } return inside; }, false));
/** What a click on something made of several rows opens: the card of the only one, or the facts. */
const landTold = (rows, facts) => (rows.length === 1 && rows[0]?.card ? rows[0] : facts);
/** Only what is worth saying: leaves out empty notes. */
const landNotes = (notes) => Object.fromEntries(Object.entries(notes).filter(([, value]) => value && value.length !== 0));

/**
 * Many places on the screen at once, without making anything new in a frame: x, y and front of each, as project gives them.
 * Worked out again only when the view has moved. `heights` in meters; without them they lie on the ground.
 */
function landPlaces(spots, heights = null) {
  const count = spots.length, points = new Float64Array(count * 3), x = new Float32Array(count), y = new Float32Array(count), front = new Uint8Array(count);
  spots.forEach((one, at) => points.set(xyz(one.lon, one.lat, heights?.[at] ?? 0), at * 3));
  let seen = "";
  return { x, y, front, place() {
    const { matrix: m, eye, width, height } = view, near = !heights && view.altitude < 400000, now = `${m.join()},${width},${height}`;
    if (now === seen && !near) return;
    seen = now;
    const a = eye[0] / RADII[0], b = eye[1] / RADII[1], c = eye[2] / RADII[2], far = a * a + b * b + c * c - 1;
    for (let at = 0; at < count; at++) {
      let px = points[at * 3], py = points[at * 3 + 1], pz = points[at * 3 + 2];
      for (let turn = 0; turn < 2; turn++) {
        const w = m[3] * px + m[7] * py + m[11] * pz + m[15], u = px / RADII[0] - a, v = py / RADII[1] - b, q = pz / RADII[2] - c, along = -(u * a + v * b + q * c);
        x[at] = ((m[0] * px + m[4] * py + m[8] * pz + m[12]) / w * 0.5 + 0.5) * width;
        y[at] = (0.5 - (m[1] * px + m[5] * py + m[9] * pz + m[13]) / w * 0.5) * height;
        front[at] = w > 0 && !(far >= 0 && along > far * 1.000001 && along * along / (u * u + v * v + q * q) > far) ? 1 : 0;
        if (!near || turn || !front[at] || x[at] < -50 || y[at] < -50 || x[at] > width + 50 || y[at] > height + 50) break;
        const up = groundAt(spots[at].lon, spots[at].lat); // close by, the height of the ground is seen
        if (!up) break;
        [px, py, pz] = xyz(spots[at].lon, spots[at].lat, up);
      }
    }
  } };
}

/** Let a 3D thing grow to its full form once: `form(share)` is what changes, share from 0 to 1. Goes on by itself; remove() ends it. */
function landGrow(thing, form, { seconds = 0.5, fps = 20 } = {}) {
  let over = false;
  const growing = (async () => {
    const from = performance.now();
    for (let share = 0; share < 1;) {
      await new Promise((resolve) => setTimeout(resolve, 1000 / fps));
      if (over) return;
      share = Math.min(1, (performance.now() - from) / 1000 / seconds);
      await thing.update(form(ease(share)));
    }
  })();
  return { remove: async () => { over = true; await growing; await thing.remove(); } };
}

{
  const YELLOW = RAMPS.kinds[0];

  // --- Heat ------------------------------------------------------------------------------------------------
  rebuilt("heat", async (what, { radius_km: radius, value, ramp = "heat", strength = 0.85, bbox = null } = {}) => {
    const spots = located(await rowsFrom(what)), number = value == null ? null : valueOf(value), weight = number && ((row) => Math.max(0, number(row) || 0)), color = rampAt(ramp);
    if (!spots.length) throw new Error("None of these rows has a place (lon and lat), so there is no heat to show.");
    if (weight && !spots.some((row) => weight(row) > 0)) throw new Error(`No row has a number above 0 in "${typeof value === "function" ? "value" : value}".`);
    if (bbox && !(bbox.length === 4 && bbox.every(Number.isFinite) && bbox[1] < bbox[3])) throw new Error("bbox is [west, south, east, north] in degrees.");
    landNumber("strength", strength, 0, 0, 1);
    const grid = landField(spots, { radius: landNumber("radius_km", radius, null, 0.01, 5000) ?? landReach(spots), weight, bbox }), { most } = grid;
    if (!(most > 0)) throw new Error("None of these rows lies in that bbox.");
    // As a logarithm: a spot with a twentieth of the most is still a third of the way up, so a few hot spots do not hide the rest.
    const soft = bbox && bbox[2] - bbox[0] !== 360, share = (amount) => Math.log1p(24 * amount / most) / Math.log1p(24);
    const picture = shade(grid, (amount, { edge }) => { const s = share(amount); if (s < 0.05) return null; const [r, g, b, a] = color(s); return [r, g, b, a * strength * ease((s - 0.05) / 0.35) * (soft ? ease(edge * 2) : 1)]; }, { size: 768 });
    const top = landSpot(grid, most), says = value == null ? `about ${numberText(Math.max(1, Math.round(most)))} close together` : numberText(most);
    return { parts: [await map.ground(picture), stand(spots)], more: { grid, radius_km: +grid.radius_km.toFixed(2), most: top, legend: [{ meaning: "few", color: cssOf(color(0.25)) }, { meaning: "more", color: cssOf(color(0.6)) }, { meaning: `most, ${says}`, color: cssOf(color(1)) }] } };
  });

  // --- Contours --------------------------------------------------------------------------------------------
  // The sides of a cell a line runs between, by which corners are higher: 0 below, 1 right, 2 above, 3 left.
  const SIDES = [[], [3, 0], [0, 1], [3, 1], [1, 2], null, [0, 2], [3, 2], [2, 3], [0, 2], null, [1, 2], [3, 1], [0, 1], [3, 0], []];
  /** The lines where a grid has one value, joined, as [column, row] points. Unknown cells leave a gap. */
  const linesAt = ({ width, height }, values, level) => {
    const links = new Map(), link = (a, b) => { (links.get(a) ?? links.set(a, []).get(a)).push(b); (links.get(b) ?? links.set(b, []).get(b)).push(a); };
    for (let row = 0; row < height - 1; row++) for (let column = 0; column < width - 1; column++) {
      const i = row * width + column, a = values[i], b = values[i + 1], c = values[i + width + 1], d = values[i + width], form = (a >= level ? 1 : 0) | (b >= level ? 2 : 0) | (c >= level ? 4 : 0) | (d >= level ? 8 : 0);
      if (form === 0 || form === 15 || Number.isNaN(a + b + c + d)) continue;
      const side = [2 * i, 2 * (i + 1) + 1, 2 * (i + width), 2 * i + 1];
      if (SIDES[form]) { link(side[SIDES[form][0]], side[SIDES[form][1]]); continue; }
      // Two high corners across from each other: the middle says whether they are one ridge.
      if (((a + b + c + d) / 4 >= level) === (form === 5)) { link(side[0], side[1]); link(side[2], side[3]); } else { link(side[3], side[0]); link(side[1], side[2]); }
    }
    const spot = (edge) => { const i = edge >> 1, up = edge & 1, a = values[i], t = (level - a) / (values[i + (up ? width : 1)] - a); return [i % width + (up ? 0 : t), Math.floor(i / width) + (up ? t : 0)]; };
    const lines = [], follow = (from) => {
      const line = [spot(from)];
      for (let at = from; links.get(at)?.length;) { const to = links.get(at).pop(), back = links.get(to); back.splice(back.indexOf(at), 1); line.push(spot(to)); at = to; }
      lines.push(line);
    };
    for (const [edge, to] of links) if (to.length === 1) follow(edge); // open lines from an end, then the rings
    for (const [edge, to] of links) if (to.length) follow(edge);
    return lines.filter((line) => line.some(([x, y]) => Math.abs(x - line[0][0]) + Math.abs(y - line[0][1]) > 1e-6)); // a level that only a top reaches is a point
  };
  /** Corners cut twice, so that a line over a coarse grid bends instead of breaking. */
  const rounded = (line) => {
    const closed = line.length > 3 && Math.hypot(line[0][0] - line.at(-1)[0], line[0][1] - line.at(-1)[1]) < 1e-9;
    for (let turn = 0; turn < 2 && line.length > 2; turn++) {
      const next = closed ? [] : [line[0]];
      for (let at = 0; at + 1 < line.length; at++) { const [ax, ay] = line[at], [bx, by] = line[at + 1]; next.push([ax * 0.75 + bx * 0.25, ay * 0.75 + by * 0.25], [ax * 0.25 + bx * 0.75, ay * 0.25 + by * 0.75]); }
      next.push(closed ? next[0] : line.at(-1));
      line = next;
    }
    return line;
  };
  /** A line without the points that lie within `slack` of the way between their neighbours. */
  const thinned = (line, slack) => {
    const keep = new Uint8Array(line.length), work = [[0, line.length - 1]];
    keep[0] = keep[line.length - 1] = 1;
    while (work.length) {
      const [from, to] = work.pop(), [ax, ay] = line[from], dx = line[to][0] - ax, dy = line[to][1] - ay, long = Math.hypot(dx, dy);
      let far = slack, best = 0;
      for (let at = from + 1; at < to; at++) { const x = line[at][0] - ax, y = line[at][1] - ay, off = long > 1e-9 ? Math.abs(x * dy - y * dx) / long : Math.hypot(x, y); if (off > far) { far = off; best = at; } }
      if (best) { keep[best] = 1; work.push([from, best], [best, to]); }
    }
    return line.filter((_, at) => keep[at]);
  };
  /** Which levels to draw: [{ level, strong }], every fifth stronger. */
  const levelsOf = (low, high, every, levels) => {
    if (levels) {
      if (!Array.isArray(levels) || !levels.length || levels.length > 100 || !levels.every(Number.isFinite)) throw new Error("levels is a list of 1 to 100 numbers.");
      return [...new Set(levels)].sort((a, b) => a - b).map((level, at) => ({ level, strong: levels.length < 5 || at % 5 === 0 }));
    }
    const step = every ?? (landRound((high - low) / 12) || 1), first = Math.ceil(low / step), last = Math.floor(high / step);
    if (last - first >= 200) throw new Error(`every: ${step} would make ${last - first + 1} lines from ${numberText(low)} to ${numberText(high)}. Try every: ${landRound((high - low) / 12)}.`);
    const all = Array.from({ length: Math.max(0, last - first + 1) }, (_, at) => ({ level: +((first + at) * step).toPrecision(12), strong: (first + at) % 5 === 0 }));
    return all.some((one) => one.strong) ? all : all.map((one) => ({ ...one, strong: true }));
  };
  rebuilt("contours", async (what, { every, levels, value = "values", ramp, width = WIDTHS.thin, labels = true, unit: measure = "" } = {}) => {
    const { grid, rows, low, high } = await landGrid(what, value), split = low < 0 && high > 0, color = rampAt(ramp ?? (split ? "split" : "heat"));
    if (typeof measure !== "string") throw new Error('unit is a word, such as "hPa".');
    landNumber("every", every, 0, 1e-9, 1e12); landNumber("width", width, 0, 0.25, 12);
    const wanted = levelsOf(low, high, every, levels), numbers = Float64Array.from(grid.values, (one) => one ?? NaN), coarse = Math.max(grid.width, grid.height) <= 240;
    let drawn = wanted.map((one) => ({ ...one, lines: linesAt(grid, numbers, one.level).map((line) => (coarse ? rounded(line) : line)) })).filter((one) => one.lines.length);
    if (!drawn.length) throw new Error(`No line crosses this field: its values go from ${numberText(low)} to ${numberText(high)}. ${levels ? "Give levels between them." : "Give a smaller every."}`);
    // Every frame walks these points, so a very detailed field is drawn a little simpler.
    for (let slack = 0.03, total = Infinity; total > 14000 && slack < 4; slack *= 2) {
      total = 0;
      drawn = drawn.map((one) => ({ ...one, lines: one.lines.map((line) => thinned(line, slack)).filter((line) => slack < 0.2 || line.length > 4) }));
      for (const { lines } of drawn) for (const line of lines) total += line.length;
    }
    const dLon = (eastOf(grid) - grid.west) / (grid.width - 1), dLat = (grid.north - grid.south) / (grid.height - 1), most = Math.max(Math.abs(low), Math.abs(high));
    const share = split && (ramp ?? "split") === "split" ? (level) => 0.5 + level / most / 2 : (level) => (level - low) / (high - low || 1), name = (level) => `${numberText(level)}${measure ? ` ${measure}` : ""}`;
    const drawings = drawn.filter((one) => one.lines.length).map(({ level, strong, lines }) => {
      const coordinates = lines.map((line) => line.map(([x, y]) => [grid.west + x * dLon, grid.south + y * dLat])).sort((a, b) => b.length - a.length);
      // Where its number may stand: some spots along its longest lines, each with a neighbour that says how it lies there.
      const spots = strong && labels ? coordinates.slice(0, 6).flatMap((line) => [0.5, 0.2, 0.8, 0.35, 0.65].map((part) => { const at = Math.max(1, Math.min(line.length - 2, Math.round(part * line.length))); return line.length > 5 ? { at: line[at], before: line[at - 1], after: line[at + 1] } : null; })).filter(Boolean) : [];
      return { level, strong, spots, shape: { type: "MultiLineString", coordinates }, ink: cssOf(color(share(level))), told: { title: name(level), ...(rows[0] ? { subtitle: landName(rows[0]) } : {}), lon: wrap(coordinates[0][0][0]), lat: coordinates[0][0][1] } };
    });
    const arrive = arriving();
    const number = (ctx, { spots, ink, level }, taken) => {
      const text = name(level), wide = ctx.measureText(text).width + 8;
      let put = 0;
      for (const { at, before, after } of spots) {
        const spot = project(at[0], at[1], 0);
        if (!spot.visible) continue;
        const a = project(before[0], before[1], 0), b = project(after[0], after[1], 0), turn = Math.atan2(b.y - a.y, b.x - a.x), flat = Math.abs(turn) > Math.PI / 2 ? turn + Math.PI : turn, halfWide = Math.abs(Math.cos(flat)) * wide / 2 + 6, halfTall = Math.abs(Math.sin(flat)) * wide / 2 + 9, box = [spot.x - halfWide, spot.y - halfTall, spot.x + halfWide, spot.y + halfTall];
        if (taken.some((one) => box[0] < one[2] && box[2] > one[0] && box[1] < one[3] && box[3] > one[1])) continue;
        taken.push([box[0] - 60, box[1] - 30, box[2] + 60, box[3] + 30]);
        ctx.save(); ctx.translate(spot.x, spot.y); ctx.rotate(flat);
        ctx.strokeText(text, 0, 0); ctx.fillStyle = ink; ctx.fillText(text, 0, 0);
        ctx.restore();
        if (++put === 2) return;
      }
    };
    const painter = moving("path", ({ ctx, time, calm }) => {
      const here = arrive(time, calm);
      ctx.globalAlpha = here; ctx.lineJoin = ctx.lineCap = "round";
      for (const one of drawings) {
        const { edge } = trace(one.shape), wide = one.strong ? width * 2 : width;
        // A thin dark line underneath keeps a pale one readable on a light map.
        ctx.strokeStyle = "rgba(10, 12, 16, 0.4)"; ctx.lineWidth = wide + 1.5; ctx.stroke(edge);
        ctx.strokeStyle = one.ink; ctx.lineWidth = wide; ctx.stroke(edge);
        touch(one.told, edge, 12);
      }
      if (labels) {
        const taken = [...view.panels, ...view.names.map((one) => one.box)];
        ctx.font = `600 12px ${LETTERS}`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineWidth = 4; ctx.strokeStyle = "rgba(10, 12, 16, 0.85)";
        for (const one of drawings) if (one.spots.length) number(ctx, one, taken);
      }
      return here < 1;
    }, { rows });
    return { parts: [painter], more: { levels: drawings.map((one) => one.level), low: landSpot(grid, low), high: landSpot(grid, high), legend: drawings.filter((one) => one.strong).map((one) => ({ meaning: name(one.level), color: one.ink })) } };
  });

  // --- Columns ---------------------------------------------------------------------------------------------
  // Hexagons cannot be laid over a ball in one sheet, so they lie on the twenty faces of an icosahedron, turned so that its
  // twelve corners, where a cell has only five neighbours, are all at sea. Ways along a face are arcs, so the cells keep
  // nearly the same size everywhere, over the poles and the date line too.
  const ARC = Math.atan(2), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const normal = (a) => { const long = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / long, a[1] / long, a[2] / long]; };
  const lonLat = ([x, y, z]) => [Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD];
  let faces = null;
  const facesOf = () => {
    if (faces) return faces;
    const half = [[10.5362, 64.7], [-5.24539, 2.300882], [58.157706, 10.447378], [122.3, 39.1], [-143.47849, 50.103201], [-67.13233, 23.717925]].map(unit), corners = [...half, ...half.map((one) => one.map((part) => -part))], close = (a, b) => dot(corners[a], corners[b]) > 0.4;
    faces = [];
    for (let a = 0; a < 12; a++) for (let b = a + 1; b < 12; b++) for (let c = b + 1; c < 12; c++) if (close(a, b) && close(b, c) && close(a, c)) {
      const [p, q, r] = [a, b, c].map((at) => corners[at]), size = dot(p, cross(q, r));
      faces.push({ ids: [a, b, c], corners: [p, q, r], middle: normal([0, 1, 2].map((part) => p[part] + q[part] + r[part])), parts: [cross(q, r), cross(r, p), cross(p, q)].map((one) => one.map((part) => part / size)) });
    }
    return faces;
  };
  /** The spot of a face at three shares that add up to 1. */
  const onFace = ({ corners }, shares) => { const s = shares.map((one) => Math.sin(one * ARC)); return normal([0, 1, 2].map((part) => corners[0][part] * s[0] + corners[1][part] * s[1] + corners[2][part] * s[2])); };
  /** The hexagon a spot is in, with `count` of them along each side of a face: { key, face, steps }. The key names it by the corners it lies between, so one on the edge of two faces is the same from both. */
  const cellOf = (spot, count) => {
    let face = null, best = -2;
    for (const one of facesOf()) { const near = dot(one.middle, spot); if (near > best) { best = near; face = one; } }
    const parts = face.parts.map((one) => Math.max(0, dot(one, spot)));
    let size = 0.88; // onFace turned around: the size at which the three arcs add up to a whole side
    for (let turn = 0; turn < 5; turn++) { let sum = -ARC, slope = 0; for (const one of parts) { const s = Math.min(0.999, size * one); sum += Math.asin(s); slope += one / Math.sqrt(1 - s * s); } size -= sum / slope; }
    const exact = parts.map((one) => Math.asin(Math.min(1, size * one)) / ARC * count), steps = exact.map(Math.round), off = exact.map((one, at) => Math.abs(one - steps[at])), most = off.indexOf(Math.max(...off));
    steps[most] = count - steps[(most + 1) % 3] - steps[(most + 2) % 3];
    return { face, steps, key: steps.flatMap((one, at) => (one ? [`${face.ids[at]}:${one}`] : [])).sort().join() };
  };
  const CORNERS = [[2, -1, -1], [1, 1, -2], [-1, 2, -1], [-2, 1, 1], [-1, -1, 2], [1, -2, 1]];
  /** The six corners of a hexagon as [lon, lat], drawn in a little so that towers stand apart. */
  const hexagon = ({ face, steps }, count, gap = 0.92) => CORNERS.map((corner) => lonLat(onFace(face, steps.map((one, at) => (one + corner[at] / 3 * gap) / count))));

  const HOW = { total: "in all", mean: "on average", most: "at most" };
  rebuilt("columns", async (what, { cell_km: asked, value = "count", how = "total", ramp = "heat", height_km: tall } = {}) => {
    const rows = located(await rowsFrom(what)), counted = value === "count", number = counted ? () => 1 : valueOf(value), color = rampAt(ramp);
    if (!rows.length) throw new Error("None of these rows has a place (lon and lat), so there is nothing to count.");
    if (!Object.hasOwn(HOW, how)) throw new Error(`how is ${Object.keys(HOW).join(", ")}, not "${how}".`);
    const span = landSpan(rows);
    let size = landNumber("cell_km", asked, null, 0.05, 3500) ?? (span > 0 ? landRound(clamp(span / 40, 0.2, 500)) : 50), cells, count;
    for (;; size *= 1.5) { // so many towers that they could not be told apart are too many: wider ones
      count = Math.max(2, Math.round(ARC * EARTH_KM / size));
      cells = new Map();
      for (const row of rows) { const amount = number(row); if (!Number.isFinite(amount)) continue; const cell = cellOf(unit([row.lon, row.lat]), count), one = cells.get(cell.key) ?? cells.set(cell.key, { ...cell, rows: [], amounts: [] }).get(cell.key); one.rows.push(row); one.amounts.push(amount); }
      if (cells.size <= 6000) break;
    }
    const all = [...cells.values()];
    if (!all.length) throw new Error(`No row has a number in "${typeof value === "function" ? "value" : value}".`);
    for (const one of all) { const sum = one.amounts.reduce((a, b) => a + b, 0); one.amount = how === "mean" ? sum / one.amounts.length : how === "most" ? one.amounts.reduce((a, b) => Math.max(a, b)) : sum; [one.lon, one.lat] = lonLat(onFace(one.face, one.steps.map((step) => step / count))); one.ring = hexagon(one, count); }
    all.sort((a, b) => b.amount - a.amount);
    const share = scaleOf(all.map((one) => one.amount)), high = (landNumber("height_km", tall, null, 0.001, 5000) ?? clamp(Math.max(span, size * 6) * 0.13, 0.2, 700)) * 1000, ground = await landHeights(all);
    const tops = all.map((one, at) => ground[at] + high * (0.015 + 0.985 * share(one.amount))), label = counted ? "Things here" : typeof value === "string" ? value.replaceAll("_", " ") : "Value";
    const triangles = [], colors = [];
    all.forEach((one, at) => {
      const first = at * 30, tint = color(Math.sqrt(share(one.amount))), paint = (strength) => colors.push(tint[0] * strength, tint[1] * strength, tint[2] * strength, 255);
      for (let k = 0; k < 6; k++) paint(1);
      for (let k = 1; k < 5; k++) triangles.push(first, first + k, first + k + 1);
      // Each side has corners of its own, so that its edges stay sharp in the light; darker towards the ground.
      for (let k = 0; k < 6; k++) { const side = first + 6 + k * 4; paint(0.42); paint(0.42); paint(0.8); paint(0.8); triangles.push(side, side + 1, side + 2, side, side + 2, side + 3); }
    });
    const form = (grown) => {
      const positions = new Float64Array(all.length * 90);
      all.forEach(({ ring }, at) => {
        const low = Math.min(0, ground[at]), top = mix(low, tops[at], grown);
        ring.forEach(([lon, lat], k) => { const [east, north] = ring[(k + 1) % 6], from = at * 90; positions.set([lon, lat, top], from + k * 3); positions.set([lon, lat, low, east, north, low, east, north, top, lon, lat, top], from + 18 + k * 12); });
      });
      return { positions };
    };
    const grows = !view.calm && all.length <= 1500, mesh = await map.mesh({ ...form(grows ? 0.02 : 1), triangles, colors, lit: true });
    for (const one of all) {
      const largest = one.rows.map((row, at) => [row, one.amounts[at]]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([row, amount]) => (counted ? landName(row) : `${landName(row)} (${numberText(amount)})`));
      one.told = landTold(one.rows, { title: counted ? `${numberText(one.amount)} here` : `${numberText(one.amount)} ${HOW[how]}`, lon: one.lon, lat: one.lat, details: { [label]: counted ? one.amount : +one.amount.toPrecision(6), ...(counted ? {} : { "Things here": one.rows.length }), [counted ? "Among them" : "Biggest"]: largest.join(", ") } });
    }
    const foot = landPlaces(all, ground), head = landPlaces(all, tops), shapes = all.map(() => ({ left: 0, top: 0, width: 0, height: 0 })), chosen = new Map(all.flatMap((one) => one.rows.map((row) => [row.card, one])));
    const shown = all.flatMap((one) => one.rows), painter = onCanvas("things", ({ ctx, width, height, selected }) => {
      foot.place(); head.place();
      const wide = view.focal / view.altitude * size * 450;
      for (let at = all.length - 1; at >= 0; at--) {
        if (!head.front[at] || head.x[at] < 0 || head.y[at] < 0 || head.x[at] > width || head.y[at] > height) continue;
        const half = clamp(wide, 4, 60), shape = shapes[at], x = foot.front[at] ? foot.x[at] : head.x[at], y = foot.front[at] ? foot.y[at] : head.y[at];
        shape.left = Math.min(x, head.x[at]) - half; shape.top = Math.min(y, head.y[at]) - half; shape.width = Math.abs(x - head.x[at]) + half * 2; shape.height = Math.abs(y - head.y[at]) + half * 2;
        touch(all[at].told, shape);
      }
      const one = selected && chosen.get(selected);
      if (one) { const top = tops[all.indexOf(one)], { edge } = trace([...one.ring, one.ring[0]].map(([lon, lat]) => [lon, lat, top])); ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2; ctx.stroke(edge); }
    }, { rows: shown });
    const most = all.slice(0, 5).map(({ lon, lat, amount, rows: inside }) => ({ lon: +lon.toFixed(3), lat: +lat.toFixed(3), value: amount, count: inside.length }));
    return { parts: [grows ? landGrow(mesh, form) : mesh, painter], more: { cells: all.length, cell_km: +size.toFixed(2), most, legend: [0.1, 0.5, 1].map((part) => ({ meaning: numberText(+(share.high * part).toPrecision(2)), color: cssOf(color(Math.sqrt(part))) })),
      ...landNotes({ left_out: rows.length - shown.length, note: asked && size > asked ? `cell_km ${asked} would make more than 6,000 towers, so they are ${Math.round(size)} km wide.` : "" }) } };
  });

  // --- Raised areas ----------------------------------------------------------------------------------------
  /** A ring at one height, without corners nobody sees and with more along long straight borders, which would dip into the block. */
  const raisedRing = (ring, height, least) => {
    const out = [[ring[0][0], ring[0][1], height]];
    for (let at = 1; at < ring.length; at++) {
      const [lon, lat] = ring[at], km = apart(out.at(-1), ring[at]) * EARTH_KM;
      if (km < least && at < ring.length - 1) continue;
      if (km > 80) for (const one of path([out.at(-1), ring[at]], { step: 80 }).slice(1, -1)) out.push([one[0], one[1], height]);
      out.push([lon, lat, height]);
    }
    return out;
  };
  rebuilt("raise", async (what, { value, ramp = "heat", height_km: tall, color: one = null } = {}) => {
    const number = valueOf(value ?? "value"), color = rampAt(one ?? ramp);
    // Rows that only name their country are counted: "value" was not asked for and none has it.
    let counts = value == null;
    const read = (row) => { const amount = typeof row === "object" ? number(row) : NaN; if (Number.isFinite(amount)) counts = false; return amount; };
    const found = await landAreas(what, read);
    if (counts) for (const area of found.areas) area.amount = area.rows.length;
    const areas = found.areas.filter((area) => Number.isFinite(area.amount)), empty = found.areas.filter((area) => !Number.isFinite(area.amount)).map((area) => area.name);
    if (!areas.length) throw new Error(`None of these areas has a number in "${typeof value === "function" ? "value" : value}".`);
    const corners = areas.flatMap(({ geometry }) => landParts(geometry).flatMap(([ring]) => ring.filter((_, at) => at % Math.ceil(ring.length / 12) === 0).map(([lon, lat]) => ({ lon, lat })))), span = landSpan(corners);
    const share = scaleOf(areas.map((area) => area.amount)), high = (landNumber("height_km", tall, null, 0.001, 5000) ?? clamp(span * 0.09, 0.1, 500)) * 1000, ground = await landHeights(areas), least = Math.min(4, span / 800), lines = [];
    areas.forEach((area, at) => {
      area.share = share(area.amount);
      area.top = Math.max(1, ground[at] + high * (0.02 + 0.98 * area.share));
      const wide = landParts(area.geometry).map((rings) => rings.map((ring) => raisedRing(ring, area.top, least)).filter((ring) => ring.length > 3)).filter((rings) => rings.length);
      area.lid = { type: "MultiPolygon", coordinates: wide.length ? wide : landParts(area.geometry) };
      for (const rings of wide) for (const ring of rings) lines.push({ points: ring.map(([lon, lat, height]) => [lon, lat, height + Math.max(2, high * 0.002)]), color: "rgba(255, 255, 255, 0.55)", width: 1 });
      area.told = landTold(area.rows, { title: area.name, lon: area.lon, lat: area.lat, details: { [counts ? "Things here" : typeof value === "string" ? value.replaceAll("_", " ") : "Value"]: area.amount } });
    });
    const things = await Promise.all([...areas.map((area) => map.area({ geometry: area.geometry, color: cssOf(color(Math.sqrt(area.share))), height: area.top, base: 0 })), lines.length ? map.lines(lines.slice(0, 15000)) : null]);
    const painter = onCanvas("area", ({ ctx, selected }) => {
      for (const area of areas.toReversed()) {
        const { area: inside, edge } = trace(area.lid);
        touch(area.told, inside);
        if (selected && area.rows.some((row) => row.card === selected)) { ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2; ctx.stroke(edge); }
      }
    }, { rows: areas.flatMap((area) => area.rows).filter((row) => row?.card) });
    return { parts: [...things, painter], more: { areas: areas.map(({ name, amount }) => ({ name, value: amount })), legend: [0, 0.5, 1].map((part) => ({ meaning: numberText(+mix(share.low, share.high, part).toPrecision(3)), color: cssOf(color(Math.sqrt(part))) })), ...landNotes({ missing: found.missing, without_number: empty, left_out: found.left_out }) } };
  });

  // --- Spotlight -------------------------------------------------------------------------------------------
  /** The Earth as it lies on the screen, without the sky: its horizon, cut off behind the eye. */
  const earthOnScreen = () => {
    const { matrix: m, eye, width, height } = view, shape = new Path2D(), c = eye.map((part, at) => part / RADII[at]), far = Math.hypot(...c);
    if (far <= 1) { shape.rect(0, 0, width, height); return shape; }
    const n = c.map((part) => part / far), low = 1 / far, wide = Math.sqrt(1 - low * low), a = normal(cross(n, Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), b = cross(n, a);
    const ring = Array.from({ length: 180 }, (_, at) => { const t = at * Math.PI / 90, [x, y, z] = n.map((part, k) => (part * low + (a[k] * Math.cos(t) + b[k] * Math.sin(t)) * wide) * RADII[k]); return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[3] * x + m[7] * y + m[11] * z + m[15]]; });
    const near = Math.max(...ring.map((one) => one[2])) * 0.002;
    let first = true;
    const put = ([x, y, w]) => { shape[first ? "moveTo" : "lineTo"]((x / w * 0.5 + 0.5) * width, (0.5 - y / w * 0.5) * height); first = false; };
    ring.forEach((one, at) => { const next = ring[(at + 1) % ring.length]; if (one[2] >= near) put(one); if (one[2] >= near !== next[2] >= near) { const t = (near - one[2]) / (next[2] - one[2]); put(one.map((part, k) => mix(part, next[k], t))); } });
    shape.closePath();
    return shape;
  };
  rebuilt("spotlight", async (what, { color = YELLOW, dim = 0.45, fill = fade(color, FAINT), edge: rim = color } = {}) => {
    landNumber("dim", dim, 0, 0, 1);
    for (const one of [color, fill, rim]) if (one) rgbaOf(one); // a color that is none is said now, not in a frame
    const { areas, missing, left_out } = await landAreas(what), arrive = arriving();
    for (const area of areas) area.told = landTold(area.rows, { title: area.name, lon: area.lon, lat: area.lat });
    const painter = moving("field", ({ ctx, width, height, time, calm, selected }) => {
      const here = arrive(time, calm), shapes = areas.map((area) => trace(area.geometry)), earth = earthOnScreen();
      ctx.lineJoin = "round";
      ctx.save();
      // Everything but the areas: each one cuts itself out of where may be drawn, so areas that touch share one glow around them.
      for (const { area } of shapes) { const rest = new Path2D(); rest.addPath(earth); rest.addPath(area); ctx.clip(rest, "evenodd"); }
      if (dim) { ctx.fillStyle = `rgba(5, 8, 13, ${dim * here})`; ctx.fillRect(0, 0, width, height); }
      if (rim) for (const [wide, strength] of [[18, 0.07], [11, 0.1], [6, 0.16], [3, 0.25]]) { ctx.strokeStyle = fade(rim, strength * here); ctx.lineWidth = wide; for (const { edge } of shapes) ctx.stroke(edge); }
      ctx.restore();
      ctx.globalAlpha = here;
      shapes.forEach(({ area, edge }, at) => {
        if (fill) { ctx.fillStyle = fill; ctx.fill(area, "evenodd"); }
        const open = selected && areas[at].rows.some((row) => row.card === selected);
        if (rim || open) { ctx.strokeStyle = open ? "#ffffff" : rim; ctx.lineWidth = open ? 2.5 : 1.5; ctx.stroke(edge); }
        touch(areas[at].told, area);
      });
      return here < 1;
    }, { rows: areas.flatMap((area) => area.rows).filter((row) => row?.card) });
    return { parts: [painter], more: { areas: areas.map(({ name, lon, lat }) => ({ name, lon, lat })), ...landNotes({ missing, left_out }) } };
  });

  // --- Nearest zones ---------------------------------------------------------------------------------------
  // The zone of a place is what is left of a circle around it once the half of the Earth nearer to each neighbour is cut
  // off. Halves of the Earth are planes through its middle, so this is exact, with no seam at the date line or a pole.
  const chord2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  /** What of a shape (points on the ball, each with the neighbour its next side belongs to) lies on the side `plane` points to. */
  const cutOff = (shape, plane, by) => {
    const out = [];
    for (let at = 0; at < shape.length; at++) {
      const a = shape[at], b = shape[(at + 1) % shape.length], p = dot(a.v, plane), q = dot(b.v, plane);
      if (p >= 0) out.push(a);
      if (p >= 0 !== q >= 0) { const t = p / (p - q); out.push({ v: normal([0, 1, 2].map((k) => a.v[k] * (1 - t) + b.v[k] * t)), by: p >= 0 ? by : a.by }); }
    }
    return out;
  };
  /** Points on the ball as a closed ring of [lon, lat], bent along the Earth where they lie far apart. */
  const ringFrom = (shape) => {
    const out = [];
    for (let at = 0; at < shape.length; at++) {
      const a = shape[at].v, b = shape[(at + 1) % shape.length].v, steps = Math.min(90, Math.max(1, Math.ceil(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 0.035)));
      for (let k = 0; k < steps; k++) out.push(lonLat(normal([0, 1, 2].map((part) => mix(a[part], b[part], k / steps)))));
    }
    out.push(out[0]);
    return out;
  };
  /** The size of a shape on the ball in km2, as triangles from one point. */
  const sizeOf = (from, shape) => Math.abs(shape.reduce((sum, { v: a }, at) => { const b = shape[(at + 1) % shape.length].v; return sum + 2 * Math.atan2(dot(from, cross(a, b)), 1 + dot(from, a) + dot(a, b) + dot(b, from)); }, 0)) * EARTH_KM ** 2;
  const MOST_ZONES = 1500;
  rebuilt("nearest", async (what, { inside = null, km, colors = "kinds" } = {}) => {
    const given = located(await rowsFrom(what)), border = inside == null ? null : await areaFrom(inside), palette = rampOf(colors);
    palette.forEach(rgbaOf);
    if (!given.length) throw new Error("None of these places has lon and lat.");
    const same = new Map(); // places at one spot have one zone
    for (const row of given) { const key = `${row.lon.toFixed(5)},${row.lat.toFixed(5)}`; (same.get(key) ?? same.set(key, []).get(key)).push(row); }
    let sites = [...same.values()].map((rows) => ({ rows, lon: rows[0].lon, lat: rows[0].lat, v: unit([rows[0].lon, rows[0].lat]) }));
    const many = sites.length;
    if (many > MOST_ZONES) {
      const first = [], rest = [];
      for (const one of sites) { if (first.length === MOST_ZONES) break; (!border || landHolds(border.geometry, one.lon, one.lat) ? first : rest).push(one); }
      sites = [...first, ...rest].slice(0, MOST_ZONES);
    }
    const order = Uint32Array.from(sites, (_, at) => at), chord = new Float64Array(sites.length);
    const neighbours = (site) => { sites.forEach(({ v }, at) => { chord[at] = chord2(v, site.v); }); return Uint32Array.from(order).sort((a, b) => chord[a] - chord[b]).subarray(1); };
    const asked = landNumber("km", km, null, 0.01, 9900), near = sites.map(neighbours), gap = Math.max(0, ...sites.map((one, at) => (near[at].length ? kmApart(one, sites[near[at][0]]) : 0)));
    // Without a border and a distance, a zone reaches as far as the loneliest place needs to meet its neighbour.
    const reach = asked ?? (border ? 9900 : clamp(gap || 500, 1, 9900));
    const rings = border ? landParts(border.geometry).flatMap(([ring]) => { const least = Math.max(0.5, Math.min(8, landSpan(ring.map(([lon, lat]) => ({ lon, lat }))) / 400)), kept = raisedRing(ring, 0, least).slice(0, -1); return kept.length > 2 ? [kept.map((one) => ({ v: unit(one), by: -1 }))] : []; }).sort((a, b) => b.length - a.length).slice(0, 60) : null;
    sites.forEach((site, at) => {
      let zone = circle(site, reach, 64).slice(0, -1).map((one) => ({ v: unit(one), by: -1 }));
      for (const other of near[at]) {
        // A place more than twice as far as the farthest corner cannot take anything any more.
        let far = 0;
        for (const { v } of zone) far = Math.max(far, chord2(v, site.v));
        if (chord2(site.v, sites[other].v) > 4 * far) break;
        zone = cutOff(zone, [0, 1, 2].map((part) => site.v[part] - sites[other].v[part]), other);
        if (!zone.length) break;
      }
      site.zone = zone;
      site.beside = new Set(zone.map((one) => one.by).filter((by) => by >= 0));
      if (!rings) { site.pieces = zone.length > 2 ? [zone] : []; return; }
      // No corner of the border near it (they are at most 80 km apart): the zone is all inside or all outside.
      const far = (Math.sqrt(zone.reduce((all, { v }) => Math.max(all, chord2(v, site.v)), 0)) + 40 / EARTH_KM) ** 2, crossed = rings.filter((ring) => ring.some(({ v }) => chord2(v, site.v) < far));
      if (!crossed.length) { site.pieces = zone.length > 2 && landHolds(border.geometry, site.lon, site.lat) ? [zone] : []; return; }
      const sides = zone.map(({ v }, k) => { const plane = cross(v, zone[(k + 1) % zone.length].v); return dot(plane, site.v) < 0 ? plane.map((part) => -part) : plane; });
      site.pieces = crossed.map((ring) => sides.reduce((shape, plane) => (shape.length ? cutOff(shape, plane, -1) : shape), ring)).filter((shape) => shape.length > 2);
    });
    const zones = sites.filter((site) => site.pieces.length);
    if (!zones.length) throw new Error(`None of these places is the closest to anything inside ${border?.name ?? "that border"}${asked ? ` within ${asked} km` : ""}.`);
    // Neighbours differ in color: those with most neighbours choose first, and take the color least used so far.
    const used = palette.map(() => 0);
    for (const site of [...zones].sort((a, b) => b.beside.size - a.beside.size)) {
      const around = new Map(); for (const one of site.beside) { const color = sites[one].color; if (color != null) around.set(color, (around.get(color) ?? 0) + 1); }
      site.color = palette.map((_, at) => at).sort((a, b) => (around.get(a) ?? 0) - (around.get(b) ?? 0) || used[a] - used[b])[0];
      used[site.color]++;
    }
    for (const site of zones) {
      site.shape = { type: "Polygon", coordinates: [ringFrom(site.zone)] };
      site.touched = border ? { type: "MultiPolygon", coordinates: site.pieces.map((one) => [ringFrom(one)]) } : site.shape;
      site.km2 = site.pieces.reduce((sum, one) => sum + sizeOf(site.v, one), 0);
      site.told = landTold(site.rows, { title: landName(site.rows[0]), subtitle: "The closest one to every spot in this zone", lon: site.lon, lat: site.lat, details: { "Zone (km2)": Math.round(site.km2) } });
    }
    const sheets = palette.map((color, at) => ({ color: fade(color, HALF), shape: { type: "MultiPolygon", coordinates: zones.filter((site) => site.color === at).map((site) => site.shape.coordinates) } })).filter((one) => one.shape.coordinates.length);
    const arrive = arriving(), dots = landPlaces(zones), marks = zones.map(() => ({ x: 0, y: 0, radius: 7 }));
    const painter = moving("area", ({ ctx, time, calm, selected }) => {
      const here = arrive(time, calm), edges = border ? trace(border.geometry) : null;
      ctx.globalAlpha = here; ctx.lineJoin = "round";
      ctx.save();
      if (edges) ctx.clip(edges.area, "evenodd");
      for (const { color, shape } of sheets) { const { area, edge } = trace(shape); ctx.fillStyle = color; ctx.fill(area); ctx.strokeStyle = "rgba(255, 255, 255, 0.75)"; ctx.lineWidth = 1; ctx.stroke(edge); }
      for (const site of zones) {
        const { area } = trace(site.touched);
        touch(site.told, area);
        if (selected && site.rows.some((row) => row.card === selected)) { ctx.fillStyle = fade(palette[site.color], HALF); ctx.fill(area); ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2.5; ctx.stroke(trace(site.shape).edge); }
      }
      ctx.restore();
      if (edges) { ctx.strokeStyle = "rgba(255, 255, 255, 0.9)"; ctx.lineWidth = 1.5; ctx.stroke(edges.edge); }
      dots.place();
      ctx.beginPath();
      zones.forEach((site, at) => {
        if (!dots.front[at]) return;
        const mark = marks[at], small = zones.length > 300 ? 1.5 : 3;
        mark.x = dots.x[at]; mark.y = dots.y[at];
        ctx.moveTo(mark.x + small, mark.y); ctx.arc(mark.x, mark.y, small, 0, Math.PI * 2);
        touch(site.told, mark);
      });
      ctx.strokeStyle = "rgba(10, 12, 16, 0.8)"; ctx.lineWidth = 2.5; ctx.stroke(); ctx.fillStyle = "#ffffff"; ctx.fill();
      return here < 1;
    }, { rows: zones.flatMap((site) => site.rows) });
    const largest = [...zones].sort((a, b) => b.km2 - a.km2);
    return { parts: [painter], more: { zones: largest.slice(0, 200).map((site) => ({ name: landName(site.rows[0]), lon: site.lon, lat: site.lat, km2: Math.round(site.km2) })), ...landNotes({ left_out: many - sites.length, without_zone: sites.length - zones.length, note: many > sites.length ? `Zones are worked out among ${MOST_ZONES} of the ${many} places, those inside the border first. Give fewer places for exact ones.` : "" }) } };
  });
}
