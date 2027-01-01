// Building blocks: Earth effects. Daylight, landscape, rising water, a slice of the planet, lightning, rain and snow. The
// names that begin with land come from blocks-ground.js.
{
  /** A block that is made from options alone: update changes some of them. */
  const alone = (name, make) => { const build = async (options = {}) => { if (options === null || typeof options !== "object" || Array.isArray(options)) throw new Error(`map.${name} takes its options in braces, such as map.${name}({ }).`); const { parts, more = {} } = await optioned(name, options, make); return handle(parts, { ...more, redo: (change) => build({ ...options, ...change }) }); }; block(name, build); };
  /** The same number between 0 and 1 for the same thing, so that nothing jumps from frame to frame. */
  const chance = (at) => { const x = Math.sin(at * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  /** Which way is up from a spot on the screen, as [x, y] in pixels for that many meters. Seen from straight above, height has no length, so it leans up the screen. */
  const upward = (spot, lon, lat, meters, least, most) => {
    const top = project(lon, lat, meters), dx = top.x - spot.x, dy = top.y - spot.y, long = Math.hypot(dx, dy);
    if (!(long < 1e5)) return [0, -least];
    if (long > most) return [dx / long * most, dy / long * most];
    return long < least ? [dx, dy - (least - long)] : [dx, dy];
  };

  // --- Day and night ---------------------------------------------------------------------------------------
  /** The spot with the sun straight overhead, right to about a hundredth of a degree (Astronomical Almanac, low precision). */
  const sunAt = (time) => {
    const days = time / 864e5 - 10957.5, g = (357.529 + 0.98560028 * days) * RAD, long = (280.459 + 0.98564736 * days + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD, tilt = (23.439 - 0.00000036 * days) * RAD;
    return { lon: wrap(Math.atan2(Math.cos(tilt) * Math.sin(long), Math.cos(long)) / RAD - (280.46061837 + 360.98564736629 * days)), lat: Math.asin(Math.sin(tilt) * Math.sin(long)) / RAD };
  };
  const momentFrom = (time) => {
    const at = time === "now" || time == null ? Date.now() : typeof time === "number" ? (Math.abs(time) > 1e11 ? time : time * 1000) : typeof time === "string" ? Date.parse(time) : Number(time);
    if (!Number.isFinite(at) || Math.abs(at) > 8e15) throw new Error(`time is "now" or a date such as "2026-06-21T18:00:00Z", not ${JSON.stringify(time)}.`);
    return at;
  };
  alone("daylight", async ({ time = "now", strength = 0.62, twilight = true } = {}) => {
    landNumber("strength", strength, 0, 0, 1);
    const wide = 1440, tall = 720, image = new OffscreenCanvas(wide, tall), ink = image.getContext("2d"), sheet = ink.createImageData(wide, tall);
    // How dark it is by the height of the sun: from sunset at once a little, then deeper until the last twilight 18 degrees below.
    const dark = Uint8ClampedArray.from({ length: 1025 }, (_, at) => { const below = -Math.asin(at / 1024 * 0.35 - 0.35) / RAD - 0.833; return 255 * strength * (twilight ? 0.3 * ease(below / 2.5) + 0.7 * ease(below / 17.2) : ease(below / 0.4)); });
    const picture = (now) => {
      const sun = sunAt(now), up = Math.sin(sun.lat * RAD), out = Math.cos(sun.lat * RAD), turned = Float64Array.from({ length: wide }, (_, x) => Math.cos(((x + 0.5) / wide * 360 - 180 - sun.lon) * RAD));
      for (let y = 0, at = 0; y < tall; y++) { const lat = (90 - (y + 0.5) / tall * 180) * RAD, high = Math.sin(lat) * up, side = Math.cos(lat) * out; for (let x = 0; x < wide; x++, at += 4) { sheet.data[at] = 4; sheet.data[at + 1] = 8; sheet.data[at + 2] = 24; sheet.data[at + 3] = dark[Math.round(clamp((high + side * turned[x] + 0.35) / 0.35) * 1024)]; } }
      ink.putImageData(sheet, 0, 0);
      return { bbox: [-180, -90, 180, 90], image };
    };
    const at = momentFrom(time), ground = await map.ground(picture(at)), parts = [];
    if (time === "now" || time == null) { // the line goes a quarter of a degree a minute
      let busy = null;
      const clock = setInterval(() => { busy = ground.update(picture(Date.now())); }, 60000);
      parts.push(async () => { clearInterval(clock); await busy; await ground.remove(); });
    } else parts.push(ground);
    const sun = sunAt(at);
    return { parts, more: { time: new Date(at).toISOString(), sun: { lon: +sun.lon.toFixed(2), lat: +sun.lat.toFixed(2) }, legend: [{ meaning: "night", color: "#04081c" }] } };
  });

  // --- Landscape -------------------------------------------------------------------------------------------
  rebuilt("landscape", async (what, { height_km: tall, value = "values", color = null, ramp = "heat", detail = 180, radius_km: radius } = {}) => {
    // Many places instead of a field: the mountain is then how many of them lie around each spot.
    const list = typeof what === "string" ? await map.rows(what) : what, spots = Array.isArray(list) && !list.some((one) => one?.grid) ? located(list) : [];
    if (Array.isArray(list) && !list.length) throw new Error("There are no rows to show. Give a grid, or the rows of a result.");
    const field = spots.length ? landField(spots, { radius: landNumber("radius_km", radius, null, 0.01, 5000) ?? landReach(spots) }) : list;
    if (spots.length) counted.set(field.values, spots);
    const { grid, rows, low, high } = await landGrid(field, spots.length ? "values" : value), span = eastOf(grid) - grid.west, round = span > 359, middle = clamp((grid.south + grid.north) / 2, -80, 80) * RAD;
    const wide = Math.max(span * Math.cos(middle), grid.north - grid.south) * 111, up = (landNumber("height_km", tall, null, 0.001, 5000) ?? clamp(wide * 0.12, 0.2, 900)) * 1000, tint = typeof color === "function" ? null : rampAt(color ?? ramp);
    landNumber("detail", detail, 0, 8, 300);
    const share = (one) => (one - low) / (high - low || 1), rim = (about) => (round ? 1 : ease(about.edge * 1.6)); // a field around the whole Earth has no edge
    const made = relief(grid, { detail, height: (one, about) => up * (0.015 + share(one) * rim(about)),
      color: (one, about) => { const [r, g, b, a = 255] = tint ? tint(share(one)) : rgbaOf(color(one, about)); return [r, g, b, a * rim(about) * (low === 0 ? ease(share(one) * 14) : 1)]; } }); // where there is nothing at all, the map stays clear
    // A mesh with any clear corner hides nothing behind it, so mountains would show through each other. The full part is
    // therefore one solid mesh, and only the soft edge another.
    const full = [], soft = [], solid = (corner) => made.colors[corner * 4 + 3] >= 250;
    for (let at = 0; at < made.triangles.length; at += 3) { const three = made.triangles.slice(at, at + 3); (three.every(solid) ? full : soft).push(...three); }
    const parts = await Promise.all([full.length ? map.mesh({ ...made, triangles: full, colors: made.colors.map((part, at) => (at % 4 === 3 ? 255 : part)) }) : null, soft.length ? map.mesh({ ...made, triangles: soft }) : null]);
    return { parts: [...parts, rows.length ? stand(rows) : null], more: { height_km: +(up / 1000).toFixed(2), low: landSpot(grid, low), high: landSpot(grid, high), ...(tint ? { legend: [0, 0.5, 1].map((part) => ({ meaning: numberText(+mix(low, high, part).toPrecision(3)), color: cssOf(tint(part)) })) } : {}) } };
  });

  // --- Rising water ----------------------------------------------------------------------------------------
  /** The box around an area, with a little of what lies beside it, so that its sea is in it. */
  const boxAround = (geometry) => {
    const points = landParts(geometry).flatMap(([ring]) => ring), first = points[0][0];
    let west = 0, east = 0, south = 90, north = -90;
    for (const [lon, lat] of points) { const x = wrap(lon - first); west = Math.min(west, x); east = Math.max(east, x); south = Math.min(south, lat); north = Math.max(north, lat); }
    const pad = Math.max(east - west, north - south) * 0.08 + 0.01;
    return [wrap(first + west - pad), Math.max(-89, south - pad), wrap(first + east + pad), Math.min(89, north + pad)];
  };
  /**
   * How high the sea must rise to reach each cell of a terrain: the lowest way there from the sea, over whatever lies
   * between. Low land behind higher land waits until that is under. The sea is what is not above 0 and goes on beyond the edge.
   */
  const reachedAt = (heights, width, height, connected) => {
    const sea = new Uint8Array(heights.length), rise = new Float32Array(heights.length).fill(1e6), beside = (at, visit) => { const x = at % width; if (x) visit(at - 1); if (x < width - 1) visit(at + 1); if (at >= width) visit(at - width); if (at < heights.length - width) visit(at + width); };
    const work = [], wet = (at) => { if (!sea[at] && heights[at] <= 0) { sea[at] = 1; work.push(at); } };
    for (let x = 0; x < width; x++) { wet(x); wet(heights.length - 1 - x); }
    for (let y = 0; y < height; y++) { wet(y * width); wet(y * width + width - 1); }
    while (work.length) beside(work.pop(), wet);
    if (!connected) { heights.forEach((one, at) => { rise[at] = Number.isNaN(one) ? 1e6 : sea[at] ? 0 : Math.max(0, one); }); return { sea, rise }; }
    // Always the lowest cell next, from a heap.
    const heap = [], put = (at) => { let i = heap.push(at) - 1; while (i) { const above = (i - 1) >> 1; if (rise[heap[above]] <= rise[at]) break; heap[i] = heap[above]; i = above; } heap[i] = at; };
    const take = () => { const top = heap[0], at = heap.pop(); if (heap.length) { let i = 0; for (;;) { let below = i * 2 + 1; if (below >= heap.length) break; if (below + 1 < heap.length && rise[heap[below + 1]] < rise[heap[below]]) below++; if (rise[heap[below]] >= rise[at]) break; heap[i] = heap[below]; i = below; } heap[i] = at; } return top; };
    sea.forEach((one, at) => { if (one) { rise[at] = 0; put(at); } });
    while (heap.length) { const from = take(); beside(from, (at) => { if (rise[at] < 1e6 || Number.isNaN(heights[at])) return; rise[at] = Math.max(rise[from], heights[at]); put(at); }); }
    return { sea, rise };
  };
  alone("water", async ({ level_m: level, inside = null, bbox = null, color = "#3f9fd6", animate = true, connected = true, detail = 128 } = {}) => {
    if (level == null) throw new Error('Say how many meters the water rises: map.water({ level_m: 4, inside: "Miami" }).');
    landNumber("level_m", level, 0, 0.01, 9000);
    if (inside == null && !bbox) throw new Error("Say where: inside is the name of a place or an area, bbox is [west, south, east, north].");
    if (bbox && !(bbox.length === 4 && bbox.every(Number.isFinite) && bbox[1] < bbox[3])) throw new Error("bbox is [west, south, east, north] in degrees.");
    const area = inside == null ? null : await areaFrom(inside), { grid } = await landGrid(await map.terrain({ bbox: bbox ?? boxAround(area.geometry), cells: Math.round(landNumber("detail", detail, 128, 16, 128)) }));
    const { width, height, values } = grid, wide = eastOf(grid) - grid.west, tall = grid.north - grid.south, { sea, rise } = reachedAt(Float32Array.from(values, (one) => one ?? NaN), width, height, connected);
    let cells = 0, land = 0, flooded = 0;
    for (let at = 0; at < values.length; at++) {
      const lat = grid.south + Math.floor(at / width) / (height - 1) * tall;
      if (sea[at] || values[at] == null || (area && !landHolds(area.geometry, wrap(grid.west + (at % width) / (width - 1) * wide), lat))) continue;
      const km2 = wide / (width - 1) * 111.32 * Math.cos(lat * RAD) * tall / (height - 1) * 111.13;
      land += km2;
      if (rise[at] <= level) { cells++; flooded += km2; }
    }
    const notes = ["Worked out from the height of the ground alone: sea walls, dikes, pumps, tides and waves are not known.", ...(connected && !sea.includes(1) ? ["No sea reaches this area, so nothing floods. connected: false fills all land lower than the level."] : [])];
    const more = { level_m: level, flooded_km2: +flooded.toPrecision(3), cells, share_of_land: land ? +(flooded / land).toFixed(3) : 0, note: notes.join(" "), legend: [{ meaning: `under water at +${level} m`, color: cssOf(rgbaOf(color)) }] };
    if (!cells) return { parts: [], more };
    // Read between the cells once; then every step of the rise only compares.
    const across = Math.round(wide >= tall ? 768 : Math.max(2, 768 * wide / tall)), down = Math.round(wide >= tall ? Math.max(2, 768 * tall / wide) : 768), needs = new Float32Array(across * down), dry = new Float32Array(across * down);
    for (let y = 0, at = 0; y < down; y++) for (let x = 0; x < across; x++, at++) {
      const u = x / (across - 1) * (width - 1), v = (1 - y / (down - 1)) * (height - 1), left = Math.min(width - 2, Math.floor(u)), low = Math.min(height - 2, Math.floor(v)), i = low * width + left, a = u - left, b = v - low;
      const read = (list) => (list[i] * (1 - a) + list[i + 1] * a) * (1 - b) + (list[i + width] * (1 - a) + list[i + width + 1] * a) * b;
      needs[at] = read(rise); dry[at] = 1 - read(sea);
    }
    const image = new OffscreenCanvas(across, down), ink = image.getContext("2d"), sheet = ink.createImageData(across, down), [r, g, b, a] = rgbaOf(color), box = { bbox: [wrap(grid.west), grid.south, wrap(grid.east) === -180 ? 180 : wrap(grid.east), grid.north], image };
    const form = (share) => {
      const now = level * share, wet = (at) => needs[at] <= now && dry[at] > 0.5;
      for (let y = 0, at = 0; y < down; y++) for (let x = 0; x < across; x++, at++) {
        if (!wet(at)) { sheet.data[at * 4 + 3] = 0; continue; }
        const shore = (x && !wet(at - 1)) || (x < across - 1 && !wet(at + 1)) || (y && !wet(at - across)) || (y < down - 1 && !wet(at + across)) ? 0.55 : 0, deep = clamp((now - needs[at]) / level);
        sheet.data[at * 4] = mix(r * (1 - deep * 0.25), 255, shore); sheet.data[at * 4 + 1] = mix(g * (1 - deep * 0.25), 255, shore); sheet.data[at * 4 + 2] = mix(b * (1 - deep * 0.1), 255, shore); sheet.data[at * 4 + 3] = a * (shore ? 0.9 : 0.55 + deep * 0.25);
      }
      ink.putImageData(sheet, 0, 0);
      if (area) { // cut along the border itself, not along cells
        ink.save(); ink.globalCompositeOperation = "destination-in"; ink.beginPath();
        for (const rings of landParts(area.geometry)) for (const ring of rings) { ring.forEach(([lon, lat], at) => ink[at ? "lineTo" : "moveTo"]((((lon - grid.west) % 360) + 360) % 360 / wide * across, (grid.north - lat) / tall * down)); ink.closePath(); }
        ink.fill("evenodd"); ink.restore();
      }
      return box;
    };
    const moves = animate && !view.calm, ground = await map.ground(form(moves ? 0.02 : 1));
    return { parts: [moves ? landGrow(ground, form, { seconds: 2.5, fps: 10 }) : ground], more };
  });

  // --- A slice of the planet -------------------------------------------------------------------------------
  // The globe hides whatever is under its surface, so the cut is drawn on the canvas: its opening on the surface is where may
  // be painted, and through it are seen those of the three walls that face the eye. All of them go through the middle of the
  // Earth, so together they fill the opening exactly, from every side and in true proportion.
  const SHELLS = [[6371, "#7a5a3d"], [6336, "#8f3a26"], [5711, "#ad432a"], [5000, "#bd4d2a"], [4250, "#ca5b2b"], [3480, "#e58c37"], [2700, "#eda144"], [1900, "#f3b455"], [1221.5, "#ffe2a0"], [650, "#fff1cc"]];
  const LAYERS = [["Crust", "5 to 70 km thick", 6350, 0.72], ["Mantle", "down to 2,890 km, hot rock", 4900, 0.5], ["Outer core", "2,890 to 5,150 km, liquid iron", 2350, 0.36], ["Inner core", "to 6,371 km, solid iron", 700, 0.25]];
  alone("slice", async ({ from, to, lat = 0, rows = null, depth = "depth_km", labels = true, color = "cool" } = {}) => {
    const start = landNumber("from", from, view.lon - 35, -360, 360), end = landNumber("to", to, start + 70, -360, 720), wide = (((end - start) % 360) + 360) % 360;
    landNumber("lat", lat, 0, -80, 80);
    if (wide < 5 || wide > 170) throw new Error(`From ${start} to ${end} is ${+wide.toFixed(1)} degrees eastwards. A slice is 5 to 170 degrees wide: give from as its western side.`);
    const pole = lat > 0 || (lat === 0 && view.lat >= 0) ? 90 : -90, meridian = (lon) => Array.from({ length: 49 }, (_, at) => [lon, mix(lat, pole, at / 48)]), west = meridian(start), east = meridian(start + wide), floor = path([west[0], east[0]], { step: 150 }).map(([lon, north]) => [lon, north]);
    const opening = { type: "Polygon", coordinates: [[...floor, ...east.slice(1), ...west.toReversed().slice(1)]] }, inner = [west[0], east[0], [start, pole]].map(unit).reduce((a, b) => a.map((part, at) => part + b[at]));
    const walls = [[west, 0], [east, 0.12], [floor, 0.26]].map(([arc, shade]) => {
      const points = arc.map(([lon, north]) => xyz(lon, north)), [a, b] = [points[0], points.at(-1)], plane = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], side = Math.sign(plane[0] * inner[0] + plane[1] * inner[1] + plane[2] * inner[2]);
      return { points, shade, plane: plane.map((part) => part * side / Math.hypot(...plane)) };
    });
    const within = ([x, y, z]) => walls.every(({ plane }) => plane[0] * x + plane[1] * y + plane[2] * z >= 0);
    const given = rows == null ? [] : located(await rowsFrom(rows)), deep = valueOf(depth), quakes = [];
    let without = 0;
    for (const row of given) { const km = deep(row); if (!Number.isFinite(km)) { without++; continue; } const spot = xyz(row.lon, row.lat); if (within(spot)) quakes.push({ row, km, spot: spot.map((part) => part * (1 - clamp(km, 0, EARTH_KM) / EARTH_KM)), mark: { x: 0, y: 0, radius: 5 } }); }
    if (given.length && without === given.length) throw new Error(`No row has a number in "${depth}". Say which field holds the depth in km: depth: "...".`);
    quakes.sort((a, b) => a.km - b.km);
    const shown = quakes.filter((_, at) => at % Math.ceil(quakes.length / 8000) === 0), deepest = quakes.at(-1)?.km || 1, tint = Array.isArray(color) ? rampAt(color) : rampAt([...rampOf(color)].reverse()), bands = Array.from({ length: 5 }, (_, at) => ({ ink: cssOf(tint(at / 4)), all: shown.filter((one) => Math.min(4, Math.floor(one.km / deepest * 5)) === at) }));
    const put = ([x, y, z], k = 1) => { const { matrix: m, width, height } = view, w = (m[3] * x + m[7] * y + m[11] * z) * k + m[15]; return w > 0 ? [(((m[0] * x + m[4] * y + m[8] * z) * k + m[12]) / w * 0.5 + 0.5) * width, (0.5 - ((m[1] * x + m[5] * y + m[9] * z) * k + m[13]) / w * 0.5) * height] : null; };
    const arrive = arriving();
    const painter = moving("things", ({ ctx, time, calm, selected }) => {
      const here = arrive(time, calm), { area, edge } = trace(opening), { eye } = view, middle = put([0, 0, 0]);
      ctx.globalAlpha = here;
      if (!middle || !opening.coordinates[0].some(([lon, north]) => project(lon, north, 0).front)) return here < 1;
      const facing = walls.filter(({ plane }) => plane[0] * eye[0] + plane[1] * eye[1] + plane[2] * eye[2] > 0);
      ctx.save(); ctx.clip(area);
      ctx.lineJoin = "round";
      for (const { points, shade } of facing) {
        const sector = (km) => { const shape = new Path2D(); shape.moveTo(...middle); for (const point of points) { const spot = put(point, km / EARTH_KM); if (spot) shape.lineTo(...spot); } shape.closePath(); return shape; };
        for (const [km, ink] of SHELLS) { const shape = sector(km); ctx.fillStyle = ink; ctx.fill(shape); if (km === 3480 || km === 1221.5 || km === 6336) { ctx.strokeStyle = "rgba(255, 240, 214, 0.45)"; ctx.lineWidth = 1; ctx.stroke(shape); } }
        if (shade) { ctx.fillStyle = `rgba(20, 6, 4, ${shade})`; ctx.fill(sector(6371)); }
      }
      for (const { ink, all } of bands) if (all.length) {
        ctx.beginPath();
        for (const { row, spot, mark } of all) { const at = put(spot); if (!at) continue; [mark.x, mark.y] = at; ctx.moveTo(at[0] + 2.5, at[1]); ctx.arc(at[0], at[1], 2.5, 0, Math.PI * 2); touch(row, mark); }
        ctx.strokeStyle = "rgba(10, 12, 16, 0.7)"; ctx.lineWidth = 2; ctx.stroke(); ctx.fillStyle = ink; ctx.fill();
      }
      const open = selected && shown.find(({ row }) => row.card === selected);
      if (open) { ctx.beginPath(); ctx.arc(open.mark.x, open.mark.y, 7, 0, Math.PI * 2); ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2; ctx.stroke(); }
      ctx.restore();
      ctx.strokeStyle = "rgba(255, 246, 230, 0.85)"; ctx.lineWidth = 1.5; ctx.stroke(edge);
      const wall = facing.find((one) => one === walls[1]) ?? facing[0];
      if (labels && wall) {
        // Words stand beside the cut, on the side with room, each with a line to its layer.
        const spots = LAYERS.map(([name, about, km, part]) => ({ spot: put(wall.points[Math.round(part * (wall.points.length - 1))], km / EARTH_KM), words: plate(ctx, [name, about]) })).filter((one) => one.spot), xs = opening.coordinates[0].filter(([lon, north]) => project(lon, north, 0).front).map(([lon, north]) => project(lon, north, 0).x), right = Math.max(...xs) + 28, most = Math.max(0, ...spots.map((one) => one.words.width)), fits = right + most < view.free.right, x = fits ? right : Math.min(...xs) - 28 - most;
        spots.sort((a, b) => a.spot[1] - b.spot[1]);
        let last = -Infinity;
        for (const one of spots) { one.y = last = Math.max(one.spot[1], last + one.words.height + 6); }
        spread(spots.map(({ y, words }) => ({ x, y, width: words.width, height: words.height, gap: 0, text: words.lines[0] }))).forEach((place, at) => {
          if (!place) return;
          const { spot, words } = spots[at];
          ctx.beginPath(); ctx.moveTo(...spot); ctx.lineTo(place.left + (place.left > spot[0] ? 0 : words.width), place.top + words.height / 2); ctx.strokeStyle = "rgba(255, 255, 255, 0.7)"; ctx.lineWidth = 1; ctx.stroke();
          ctx.beginPath(); ctx.arc(spot[0], spot[1], 2.5, 0, Math.PI * 2); ctx.fillStyle = "#ffffff"; ctx.fill();
          words.draw(ctx, place.left, place.top);
        });
      }
      return here < 1;
    }, { rows: shown.map((one) => one.row) });
    return { parts: [painter], more: { layers: LAYERS.map(([name, about]) => ({ name, about })), legend: [["Crust", 0], ["Mantle", 3], ["Outer core", 5], ["Inner core", 8]].map(([meaning, at]) => ({ meaning, color: SHELLS[at][1] })), ...landNotes({ inside: quakes.length, outside: given.length - without - quakes.length, without_depth: without, left_out: quakes.length - shown.length }) } };
  });

  // --- Lightning -------------------------------------------------------------------------------------------
  const FLASH = 0.45, GLOW = 6; // seconds a fork is seen, and until its spark has faded
  rebuilt("strikes", async (what, { minutes, seconds, color = "#6cc4f0" } = {}) => {
    const given = located(await rowsFrom(what));
    if (!given.length) throw new Error("None of these strikes has a place (lon and lat).");
    landNumber("minutes", minutes, 0, 0.01, 1e7); rgbaOf(color);
    let all = given.map((row) => ({ row, at: momentOf(row) })).filter((one) => Number.isFinite(one.at)).sort((a, b) => a.at - b.at);
    const timed = all.length > 0;
    if (!timed) all = given.map((row, at) => ({ row, at: at * 1000 }));
    const last = all.at(-1).at, first = minutes && timed ? Math.max(all[0].at, last - minutes * 60000) : all[0].at;
    all = all.filter((one) => one.at >= first);
    const takes = landNumber("seconds", seconds, clamp(6 + all.length / 15, 6, 30), 0.5, 600), when = Float32Array.from(all, (one) => (one.at - first) / (last - first || 1) * takes), places = landPlaces(all.map((one) => one.row)), marks = all.map(() => ({ x: 0, y: 0, radius: 6 })), round = all.length <= 4000;
    const sparks = [[0.8, "#ffffff", 3, 1], [2, "#fff1c4", 2.7, 0.95], [3.5, "#f8cd68", 2.4, 0.9], [GLOW, "#e7a53f", 2.1, 0.8], [Infinity, "#d08a35", 1.8, 0.7]];
    const wide = fade(color, 0.28), glow = map.canvas(96, 96, (ink) => { const light = ink.createRadialGradient(48, 48, 0, 48, 48, 48); light.addColorStop(0, "rgba(255, 255, 255, 0.9)"); light.addColorStop(0.25, fade(color, 0.5)); light.addColorStop(1, fade(color, 0)); ink.fillStyle = light; ink.fillRect(0, 0, 96, 96); });
    let begun = null;
    const fork = (ctx, at, age) => {
      const { row } = all[at], x = places.x[at], y = places.y[at], [dx, dy] = upward({ x, y }, row.lon, row.lat, 9000, 52, 150), strength = (1 - age / FLASH) * (age > 0.1 && age < 0.16 ? 0.35 : 1); // a second stroke follows the first, as in the sky
      const point = (k, off) => [x + dx * k - dy * off, y + dy * k + dx * off];
      ctx.globalAlpha = strength;
      ctx.drawImage(glow, x - 30, y - 30, 60, 60);
      const shape = new Path2D(), bends = Array.from({ length: 8 }, (_, k) => (k ? (chance(at * 9 + k) - 0.5) * 0.22 : 0));
      bends.forEach((off, k) => shape[k ? "lineTo" : "moveTo"](...point(k / 7, off)));
      const side = chance(at) < 0.5 ? -1 : 1, knee = 3 + Math.floor(chance(at + 0.5) * 3);
      shape.moveTo(...point(knee / 7, bends[knee])); shape.lineTo(...point(knee / 7 - 0.13, bends[knee] + side * 0.13)); shape.lineTo(...point(knee / 7 - 0.24, bends[knee] + side * 0.17));
      for (const [ink, thick] of [[wide, 8], [color, 3], ["#ffffff", 1.3]]) { ctx.strokeStyle = ink; ctx.lineWidth = thick; ctx.stroke(shape); }
    };
    const painter = moving("things", ({ ctx, time, calm, selected }) => {
      begun ??= time;
      const now = calm ? Infinity : time - begun, { x, y, front } = places;
      places.place();
      ctx.lineJoin = ctx.lineCap = "round";
      // In the order they happened, so those of one age lie together: one path for each age.
      let struck = 0, high = when.length;
      while (struck < high) { const middle = (struck + high) >> 1; if (when[middle] <= now) struck = middle + 1; else high = middle; }
      for (let at = struck - 1, band = 0; at >= 0; band++) {
        const [until, ink, size, strength] = sparks[band];
        ctx.beginPath();
        for (; at >= 0 && now - when[at] <= until; at--) if (front[at]) { if (round) { ctx.moveTo(x[at] + size, y[at]); ctx.arc(x[at], y[at], size, 0, Math.PI * 2); } else ctx.rect(x[at] - size, y[at] - size, size * 2, size * 2); marks[at].x = x[at]; marks[at].y = y[at]; touch(all[at].row, marks[at]); }
        ctx.globalAlpha = strength * 0.5; ctx.strokeStyle = "rgba(10, 12, 16, 0.9)"; ctx.lineWidth = 1; ctx.stroke();
        ctx.globalAlpha = strength; ctx.fillStyle = ink; ctx.fill();
      }
      let forks = 0;
      for (let at = struck - 1; at >= 0 && now - when[at] < FLASH && forks < 60; at--) if (front[at]) { fork(ctx, at, now - when[at]); forks++; }
      const open = selected ? all.findIndex(({ row }) => row.card === selected) : -1;
      if (open >= 0 && open < struck && front[open]) { ctx.globalAlpha = 1; ctx.beginPath(); ctx.arc(x[open], y[open], 8, 0, Math.PI * 2); ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2; ctx.stroke(); }
      return now < takes + GLOW;
    }, { rows: all.map((one) => one.row) });
    return { parts: [painter], more: { play: () => { begun = null; painter.wake(); }, strikes: all.length, seconds: +takes.toFixed(1), ...(timed ? { from: new Date(first).toISOString(), to: new Date(last).toISOString() } : { note: "These rows have no time, so they strike in the order given." }), legend: [{ meaning: "just struck", color: "#ffffff" }, { meaning: "earlier", color: "#d08a35" }], ...landNotes({ left_out: given.length - all.length }) } };
  });

  // --- Rain and snow ---------------------------------------------------------------------------------------
  /** The spot of the Earth under a point of the screen, or null for the sky. */
  const under = (x, y) => {
    const { matrix: m, eye, width, height } = view, u = x / width * 2 - 1, v = 1 - y / height * 2, a = [0, 4, 8].map((k) => m[k] - u * m[k + 3]), b = [0, 4, 8].map((k) => m[k + 1] - v * m[k + 3]);
    let way = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    if (way[0] * m[3] + way[1] * m[7] + way[2] * m[11] < 0) way = way.map((part) => -part);
    const c = eye.map((part, at) => part / RADII[at]), d = way.map((part, at) => part / RADII[at]), dd = d[0] ** 2 + d[1] ** 2 + d[2] ** 2, cd = c[0] * d[0] + c[1] * d[1] + c[2] * d[2], inside = cd * cd - dd * (c[0] ** 2 + c[1] ** 2 + c[2] ** 2 - 1), t = (-cd - Math.sqrt(inside)) / dd;
    if (!(inside >= 0) || t < 0) return null;
    const [px, py, pz] = c.map((part, at) => (part + d[at] * t) * RADII[at]);
    return [Math.atan2(py, px) / RAD, Math.atan2(pz, Math.hypot(px, py) * (1 - E2)) / RAD];
  };
  /** Amounts measured at places as a field: near each the mean of those around it, fading where none was measured. */
  const amountsAround = (spots, amount) => {
    const radius = landReach(spots), sums = landField(spots, { radius, weight: amount }), counts = landField(spots, { radius });
    return { ...counts, values: counts.values.map((count, at) => (count < 0.03 ? 0 : sums.values[at] / count * ease(count * 2))) };
  };
  const FALL = { rain: { words: /rain|precip/i, color: "#9bd8f5", ground: "#3d8fc4", slow: 0.95, fast: 0.45, fps: 40, room: 170 }, snow: { words: /snow|precip/i, color: "#ffffff", ground: "#dfeaf2", slow: 5, fast: 2.6, fps: 30, room: 330 } };
  rebuilt("weather", async (where, { kind = "rain", value, field = "values", color, strength = 1 } = {}) => {
    const look = FALL[Object.hasOwn(FALL, kind) ? kind : ""];
    if (!look) throw new Error(`kind is "rain" or "snow", not ${JSON.stringify(kind)}.`);
    landNumber("strength", strength, 0, 0.1, 3);
    const given = !Array.isArray(where) && (where?.values || where?.grid) ? null : await rowsFrom(where), ink = color ?? look.color;
    rgbaOf(ink);
    let grid, rows = [];
    if (!given || given.some((row) => row?.grid)) ({ grid, rows } = await landGrid(given ?? where, field));
    else {
      const numbers = [...new Set(given.slice(0, 50).flatMap((row) => Object.keys(row).filter((key) => typeof row[key] === "number" && !["lon", "lat", "height"].includes(key))))], amount = value ?? numbers.find((key) => look.words.test(key));
      if (amount == null) throw new Error(`Say which field holds the amount: value: "...".${numbers.length ? ` These rows have ${numbers.slice(0, 12).join(", ")}.` : ""}`);
      const read = valueOf(amount);
      rows = located(given).filter((row) => Number.isFinite(read(row)));
      if (!rows.length) throw new Error(`No row has a place and a number in "${typeof amount === "function" ? "value" : amount}".`);
      grid = amountsAround(rows, (row) => Math.max(0, read(row)));
    }
    const wet = Float64Array.from(grid.values.filter((one) => one > 0)).sort(), least = (wet.at(-1) ?? 0) * 0.02, high = wet[Math.floor((wet.length - 1) * 0.98)];
    if (!wet.length) return { parts: [rows.length ? stand(rows) : null], more: { note: `No ${kind} falls here: every amount is 0.` } };
    const share = (amount) => (amount > least ? Math.sqrt(clamp(amount / high)) : 0), [r, g, b] = rgbaOf(look.ground);
    const ground = await map.ground(shade(grid, (amount) => { const s = share(amount); return s ? [r, g, b, 105 * s * s] : null; }));
    // Drops are spread over the screen, not over the field: as many when the map is close as from far away. Each belongs to a
    // spot of the ground while it falls, and there must be weather at that spot.
    const drops = Array.from({ length: 1600 }, () => ({ lon: 0, lat: 0, share: 0, from: -1e6, takes: 0, seed: 0 }));
    let tries = 0, seen = "", count = 0;
    const falls = (x, y) => { const spot = under(x * (view.width + 80) - 40, y * (view.height + 80) - 20), s = spot ? share(sample(grid, spot[0], spot[1]) ?? 0) : 0; return s ? { spot, s, likely: 0.1 + 0.9 * s } : null; };
    /** How many drops the weather on the screen now has room for. */
    const room = () => { let sum = 0; for (let at = 1; at <= 300; at++) sum += falls(at * 0.7548777 % 1, at * 0.5698403 % 1)?.likely ?? 0; return Math.min(drops.length, Math.ceil(sum / 300 * view.width * view.height / look.room * strength)); };
    const settle = (drop, time, early) => {
      let found = null;
      for (let turn = 0; turn < 24 && !found; turn++) { found = falls(chance(++tries), chance(tries + 0.37)); if (found && chance(tries + 0.53) > found.likely) found = null; }
      drop.seed = chance(tries + 0.71);
      drop.share = found?.s ?? 0;
      drop.takes = found ? mix(look.slow, look.fast, found.s) * (0.85 + 0.3 * drop.seed) : 0.25;
      drop.from = time - (early ? chance(tries + 0.19) * drop.takes : 0);
      if (found) [drop.lon, drop.lat] = found.spot;
    };
    const painter = onCanvas("things", ({ ctx, width, height, time, calm }) => {
      const now = calm ? 0 : time, turned = view.matrix.join(), snow = kind === "snow", heavy = [new Path2D(), new Path2D(), new Path2D()], splash = new Path2D();
      if (turned !== seen) { seen = turned; count = room(); }
      for (let at = 0; at < count; at++) {
        const drop = drops[at];
        // One that has just landed falls again from the top; one that was not in use joins somewhere on its way.
        if (now - drop.from >= drop.takes || now < drop.from || (calm && !drop.share)) settle(drop, now, calm || now - drop.from > drop.takes + 0.5);
        if (!drop.share) continue;
        const spot = project(drop.lon, drop.lat);
        if (!spot.front || spot.x < -60 || spot.y < -60 || spot.x > width + 60 || spot.y > height + 160) { settle(drop, now, true); continue; } // the map moved on
        const [dx, dy] = upward(spot, drop.lon, drop.lat, 6000, 64, 130), done = clamp((now - drop.from) / drop.takes), k = 1 - done, path2d = heavy[Math.min(2, Math.floor(drop.share * 3))];
        if (snow) { const x = spot.x + dx * k + Math.sin(now * 1.3 + drop.seed * 40) * 5 * Math.min(1, k * 4), y = spot.y + dy * k, size = 1.1 + drop.seed * 1.3; path2d.moveTo(x + size, y); path2d.arc(x, y, size, 0, Math.PI * 2); }
        else {
          const tail = Math.min(1, k + 0.09 + 0.09 * drop.share);
          path2d.moveTo(spot.x + dx * k, spot.y + dy * k); path2d.lineTo(spot.x + dx * tail, spot.y + dy * tail);
          if (done > 0.86) { const size = (done - 0.86) * 28; splash.moveTo(spot.x + size, spot.y); splash.ellipse(spot.x, spot.y, size, size * 0.45, 0, 0, Math.PI * 2); }
        }
      }
      ctx.lineCap = "round";
      heavy.forEach((shape, at) => {
        if (snow) { ctx.fillStyle = fade(ink, 0.7 + at * 0.15); ctx.strokeStyle = "rgba(30, 44, 60, 0.35)"; ctx.lineWidth = 1; ctx.stroke(shape); ctx.fill(shape); }
        else { ctx.strokeStyle = fade(ink, 0.5 + at * 0.2); ctx.lineWidth = 1 + at * 0.35; ctx.stroke(shape); }
      });
      if (!snow) { ctx.strokeStyle = fade(ink, 0.45); ctx.lineWidth = 0.8; ctx.stroke(splash); }
    }, { fps: look.fps, rows });
    const top = landSpot(grid, wet.at(-1));
    return { parts: [ground, painter], more: { kind, most: { ...top, value: +top.value.toPrecision(3) }, legend: [{ meaning: `${kind}, more and faster where more falls`, color: cssOf(rgbaOf(ink)) }] } };
  });
}
