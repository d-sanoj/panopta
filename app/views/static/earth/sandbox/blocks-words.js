// Building blocks: words and numbers. labels, chart, rings, clusters, model, tour. The helpers named time... are in
// blocks-time.js.

/** What to write for a row: a field, a function or, for a number, its short form. */
const wordsOf = (what, name) => {
  if (what == null || what === false) return () => "";
  if (typeof what !== "string" && typeof what !== "function") throw new Error(`${name} is the name of a field or a function that gives the words for a row.`);
  return (row, at) => { const one = typeof what === "function" ? what(row, at) : row[what]; return one == null ? "" : typeof one === "number" ? numberText(one) : String(one).trim(); };
};
/** Words cut to a width, with an ellipsis. The font has to be set already. */
const wordsCut = (ctx, text, width) => { if (ctx.measureText(text).width <= width) return text; let end = text.length; while (end > 1 && ctx.measureText(`${text.slice(0, end)}…`).width > width) end--; return `${text.slice(0, end).trimEnd()}…`; };

/**
 * Places for plates that stay where they are while the map turns. Each plate keeps the side of its spot it has, for as
 * long as it fits there, and glides when it has to change. Plates keep off Panopta's panels and place names, off each
 * other, and off those of other blocks. `centre` tries the spot itself first; `order` says which sides are tried first.
 */
function wordsPlaces({ order = [0, 1, 2, 3, 4, 5, 6, 7], centre = false, steps = [0, 18, 42, 74] } = {}) {
  const kept = new Map(), tries = [...(centre ? [-1] : []), ...steps.flatMap((_, ring) => order.map((side) => ring * 8 + side))];
  let turn = 0;
  const boxAt = ({ x, y, width, height, gap = 10 }, side) => (side < 0 ? [x - width / 2, y - height / 2] : around(x, y, width, height, gap + steps[side >> 3])[side & 7]);
  const nowhere = (box) => box.fill(-1e6);
  return {
    moving: false,
    /** Items, the most important first: { key, x, y, width, height, gap, text }. Gives { left, top, show, away } or null for each; at most `most` get a place. */
    lay(items, { dt, calm }, most = Infinity) {
      const { free, panels, names } = view, mine = new Set([...kept.values()].map((one) => one.box)), taken = [...panels.filter((one) => !mine.has(one)), ...names.map((one) => one.box)], pins = items.slice(0, most === Infinity ? items.length : most).map(({ x, y }) => [x - 4, y - 4, x + 4, y + 4]);
      let placed = 0;
      turn++;
      this.moving = false;
      const inside = ({ x, y }) => x >= free.left && x <= free.right && y >= free.top && y <= free.bottom;
      const place = (item, at, sides) => {
        for (const side of sides) {
          const [left, top] = boxAt(item, side), right = left + item.width, bottom = top + item.height, over = (box) => left < box[2] + 4 && right > box[0] - 4 && top < box[3] + 3 && bottom > box[1] - 3;
          if (left < free.left || top < free.top || right > free.right || bottom > free.bottom || taken.some(over) || (!centre && pins.some((pin, i) => i !== at && over(pin)))) continue;
          taken.push([left, top, right, bottom]);
          placed++;
          return { side, spot: [left, top] };
        }
        return null;
      };
      // Those that can stay do so first, so that one that has to move looks for free room instead of pushing the others on.
      const stays = items.map((item, at) => { const side = kept.get(item.key)?.side; return side != null && at < most && inside(item) ? place(item, at, [side]) : null; });
      const found = items.map((item, at) => {
        const before = kept.get(item.key), { x, y, width, height } = item, asked = inside(item) && (stays[at] || placed < most), { side, spot } = stays[at] ?? (asked ? place(item, at, tries) : null) ?? { side: null, spot: null };
        if (asked) { labels.asked++; if (side === null && labels.hidden.length < 20) labels.hidden.push(String(item.text ?? "").slice(0, 60)); }
        if (counting) return side === null ? null : { left: spot[0], top: spot[1], show: 1, away: side >= 8 }; // being measured from elsewhere must not move anything
        const one = before ?? { box: timeBox(), show: 0, dx: null, dy: 0, side: null };
        if (!before) kept.set(item.key, one);
        one.turn = turn;
        if (side === null) nowhere(one.box); else { one.box[0] = spot[0]; one.box[1] = spot[1]; one.box[2] = spot[0] + width; one.box[3] = spot[1] + height; if (!panels.includes(one.box)) panels.push(one.box); }
        const passed = Math.min(0.1, dt || 0), pull = calm ? 1 : 1 - Math.exp(-passed * 13), goal = side === null ? 0 : 1;
        if (side !== null) {
          const dx = spot[0] - x, dy = spot[1] - y;
          if (one.dx === null || one.show < 0.05) { one.dx = dx; one.dy = dy; } else { one.dx += (dx - one.dx) * pull; one.dy += (dy - one.dy) * pull; if (Math.hypot(dx - one.dx, dy - one.dy) > 0.4) this.moving = true; else { one.dx = dx; one.dy = dy; } }
        }
        one.side = side;
        one.show = calm ? goal : clamp(one.show + Math.sign(goal - one.show) * passed / 0.2);
        if (one.show !== goal) this.moving = true;
        return one.show > 0 && one.dx !== null ? { left: x + one.dx, top: y + one.dy, show: one.show, away: side === null ? false : side >= 8 } : null;
      });
      if (!counting) for (const [key, one] of kept) if (one.turn !== turn) { nowhere(one.box); kept.delete(key); }
      return found;
    },
  };
}
/** A thin line from a spot to the nearest edge of the plate that stands off from it. */
function wordsLeader(ctx, { x, y }, { left, top, show }, width, height) {
  ctx.globalAlpha = show; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(clamp(x, left + 6, left + width - 6), clamp(y, top, top + height));
  ctx.lineWidth = 3; ctx.strokeStyle = "rgba(8, 12, 16, 0.4)"; ctx.stroke(); ctx.lineWidth = 1.1; ctx.strokeStyle = "rgba(255, 255, 255, 0.8)"; ctx.stroke(); ctx.globalAlpha = 1;
}
const wordsMost = (most, high) => Math.round(timeWithin("most", most, 1, high));
const wordsPin = (ctx, x, y, color, chosen) => { ctx.beginPath(); ctx.arc(x, y, 3.6, 0, Math.PI * 2); ctx.lineWidth = 3; ctx.strokeStyle = "rgba(8, 12, 16, 0.55)"; ctx.stroke(); ctx.fillStyle = color; ctx.fill(); ctx.lineWidth = chosen ? 2.4 : 1.2; ctx.strokeStyle = "#ffffff"; ctx.stroke(); };
/** Rows with the highest number first; those without one last, in their own order. */
const wordsFirst = (rows, by) => { if (by == null) return rows; const read = valueOf(by), numbers = new Map(rows.map((row, at) => [row, read(row, at)])); return [...rows].sort((a, b) => (Number.isFinite(numbers.get(b)) ? numbers.get(b) : -Infinity) - (Number.isFinite(numbers.get(a)) ? numbers.get(a) : -Infinity) || 0); };

// --- Names ----------------------------------------------------------------------------------------------------
rebuilt("labels", async (what, { most = 8, text = "title", sub = null, color, by = null, size = 13 } = {}) => {
  const given = await rowsFrom(what), many = wordsMost(most, 60), write = wordsOf(text, "text"), below = wordsOf(sub, "sub");
  timeWithin("size", size, 9, 32);
  if (typeof by === "string" && !given.some((row) => Number.isFinite(finite(row[by])))) throw new Error(`No row has a number in "${by}", so there is no telling which names matter most.`);
  const named = wordsFirst(located(given), by).map((row, at) => ({ row, text: write(row, at), sub: below(row, at) })).filter((one) => one.text);
  if (!named.length) throw new Error(`No row has a place and words to write${typeof text === "string" ? ` in "${text}"` : ""}. Name the field in text.`);
  const rows = named.map((one) => one.row), tints = timeColors(rows, color), spots = timeSpots(rows), places = wordsPlaces(), plates = new Map(), shown = named.slice(0, many).map((one) => one.text);
  const painter = timeMoving("words", (frame) => {
    const { ctx, touch, selected } = frame, seen = spots.see(0), items = [], there = new Map();
    for (const { name, box } of view.names) { const key = name.toLowerCase(); there.set(key, [...(there.get(key) ?? []), box]); }
    // Some more than asked for, so that one without room gives its turn to the next.
    for (let at = 0; at < seen && items.length < many * 2; at++) {
      const one = spots.list[at], x = spots.x[one], y = spots.y[one], own = named[one];
      const written = there.get(own.text.toLowerCase())?.some((box) => x > box[0] - 70 && x < box[2] + 70 && y > box[1] - 50 && y < box[3] + 50);
      if (written && !own.sub) { wordsPin(ctx, x, y, tints.of(one), own.row.card === selected); touch(own.row, { x, y, radius: 8 }); continue; }
      const words = written ? [own.sub] : [own.text, own.sub], key = `${one}|${written ? 1 : 0}`; // the name is there: only what it lacks is added
      if (!plates.has(key)) { if (plates.size > 2000) plates.clear(); plates.set(key, plate(ctx, words, { size })); }
      items.push({ key: one, x, y, width: plates.get(key).width, height: plates.get(key).height, text: own.text, plate: plates.get(key) });
    }
    const found = places.lay(items, frame, many), names = [];
    found.forEach((box, at) => { if (box?.away) wordsLeader(ctx, items[at], box, items[at].width, items[at].height); });
    found.forEach((box, at) => {
      if (!box) return;
      const { key, x, y, width, height, plate: words } = items[at], { row, text: name } = named[key], tint = tints.of(key), chosen = selected && row.card === selected;
      ctx.globalAlpha = box.show; wordsPin(ctx, x, y, tint, chosen); ctx.globalAlpha = 1;
      words.draw(ctx, box.left, box.top, { strength: box.show, edge: chosen ? "#ffffff" : color == null ? "rgba(255, 255, 255, 0.14)" : fade(tint, 0.7) });
      touch(row, { x, y, radius: 8 }); touch(row, { left: box.left, top: box.top, width, height });
      names.push(name);
    });
    if (!counting) shown.splice(0, shown.length, ...names);
    return places.moving;
  }, { fps: 60 });
  return { parts: [painter], more: { shown, legend: tints.legend, left_out: given.length - named.length } };
});

// --- Small charts ------------------------------------------------------------------------------------------------
{
  const listOf = (value) => { if (typeof value === "string" && value.trim().startsWith("[")) { try { value = JSON.parse(value); } catch { return null; } } return Array.isArray(value) || ArrayBuffer.isView(value) ? Array.from(value, (one) => finite(one !== null && typeof one === "object" ? one.value : one)) : null; };
  /** At most 48 values, each the mean of those it stands for. */
  const fewer = (values) => { if (values.length <= 48) return values; return Array.from({ length: 48 }, (_, at) => { const part = values.slice(Math.floor(at * values.length / 48), Math.floor((at + 1) * values.length / 48)).filter(Number.isFinite); return part.length ? part.reduce((a, b) => a + b, 0) / part.length : NaN; }); };

  rebuilt("chart", async (what, { bars = null, line = null, unit: unitText = "", size = 124, most = 6, names = null, name = "title", color = RAMPS.kinds[0], by = null } = {}) => {
    const given = await rowsFrom(what), many = wordsMost(most, 24), title = wordsOf(name, "name");
    timeWithin("size", size, 70, 320);
    rgbaOf(color);
    if (bars != null && line != null) throw new Error("A chart has bars or a line, not both. Choose the one that fits: bars for amounts, a line for something measured all the time.");
    let from = bars ?? line;
    if (from == null || from === true) { from = Object.keys(given[0]).find((key) => (listOf(given[0][key])?.filter(Number.isFinite).length ?? 0) > 1); if (!from) throw new Error(`Say what to draw: bars or line is a field that holds a list of numbers, a list of field names, or a function. The fields: ${Object.keys(given[0]).slice(0, 25).join(", ")}.`); }
    const read = typeof from === "function" ? (row, at) => listOf(from(row, at)) : Array.isArray(from) ? (row) => from.map((key) => finite(row[key])) : (row) => listOf(row[from]);
    const charts = wordsFirst(located(given), by).map((row, at) => { const all = read(row, at) ?? []; return { row, title: title(row, at), all, values: fewer(all), last: all.findLast(Number.isFinite) }; }).filter((one) => one.values.filter(Number.isFinite).length > (line ? 1 : 0));
    if (!charts.length) throw new Error("No row has numbers for a chart there.");
    const every = charts.flatMap((one) => one.values).filter(Number.isFinite), least = every.reduce((a, b) => Math.min(a, b), Infinity), top = every.reduce((a, b) => Math.max(a, b), -Infinity);
    // Bars start at nothing, or their length would lie. A line may start near its lowest value.
    const room = (top - least) * 0.08, low = line ? least - room : Math.min(0, least), high = Math.max(line ? top + room : Math.max(0, top), low + 1e-9), rows = charts.map((one) => one.row), spots = timeSpots(rows), places = wordsPlaces({ order: [1, 4, 6, 0, 3, 5, 7, 2] }), arrive = arriving(0.5);
    const width = size, plot = Math.round(size * 0.34), height = plot + 33, labelsOf = Array.isArray(names) ? names : Array.isArray(from) ? from.map((key) => key.replaceAll("_", " ")) : null;
    const painter = timeMoving("words", (frame) => {
      const { ctx, touch, selected, time, calm } = frame, grown = arrive(time, calm), seen = spots.see(0), items = [];
      for (let at = 0; at < seen && items.length < many; at++) { const one = spots.list[at]; items.push({ key: one, x: spots.x[one], y: spots.y[one], width, height, gap: 12, text: charts[one].title }); }
      const found = places.lay(items, frame, many);
      found.forEach((box, at) => { if (box) wordsLeader(ctx, items[at], box, width, height); });
      found.forEach((box, at) => {
        const { key, x, y } = items[at], { row, title: words, all, values, last } = charts[key], chosen = selected && row.card === selected;
        wordsPin(ctx, x, y, "#ffffff", chosen); touch(row, { x, y, radius: 8 });
        if (!box) return;
        const { left, top: over } = box, inner = width - 20, base = over + height - 9, up = (value) => (value - low) / (high - low) * plot, value = `${numberText(last)}${unitText ? `${/^[%°]/.test(unitText) ? "" : " "}${unitText}` : ""}`;
        ctx.save();
        ctx.globalAlpha = box.show;
        ctx.beginPath(); ctx.roundRect(left, over, width, height, 8); ctx.fillStyle = TIME_PLATE; ctx.fill(); ctx.lineWidth = 1; ctx.strokeStyle = chosen ? "#ffffff" : "rgba(255, 255, 255, 0.14)"; ctx.stroke();
        ctx.textBaseline = "middle"; ctx.textAlign = "right"; ctx.font = `700 12px ${LETTERS}`; ctx.fillStyle = color; ctx.fillText(value, left + width - 10, over + 13);
        const free = inner - ctx.measureText(value).width - 8;
        ctx.textAlign = "left"; ctx.font = `600 12px ${LETTERS}`; ctx.fillStyle = "#ffffff"; if (free > 14 && words) ctx.fillText(wordsCut(ctx, words, free), left + 10, over + 13);
        const step = inner / values.length, zero = base - up(clamp(0, low, high));
        if (line) {
          ctx.beginPath();
          let open = false, endX = 0, endY = 0;
          values.forEach((one, i) => { if (!Number.isFinite(one)) { open = false; return; } endX = left + 10 + (values.length > 1 ? i / (values.length - 1) : 0.5) * inner; endY = base - up(mix(low, one, grown)); if (open) ctx.lineTo(endX, endY); else ctx.moveTo(endX, endY); open = true; });
          ctx.lineWidth = 1.7; ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.strokeStyle = "rgba(214, 221, 228, 0.9)"; ctx.stroke();
          ctx.beginPath(); ctx.arc(endX, endY, 2.8, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
        } else {
          const end = values.findLastIndex(Number.isFinite);
          for (const now of [false, true]) {
            ctx.beginPath();
            values.forEach((one, i) => { if (!Number.isFinite(one) || (i === end) !== now) return; const tall = (base - up(one) - zero) * grown; ctx.rect(left + 10 + i * step, tall < 0 ? zero + Math.min(-1, tall) : zero, Math.max(1, step - (step > 4 ? 2 : 0.6)), Math.max(1, Math.abs(tall))); });
            ctx.fillStyle = now ? color : "rgba(172, 183, 194, 0.82)"; ctx.fill();
          }
        }
        ctx.lineWidth = 1; ctx.strokeStyle = "rgba(255, 255, 255, 0.2)"; ctx.beginPath(); ctx.moveTo(left + 10, line ? base + 0.5 : zero + 0.5); ctx.lineTo(left + width - 10, line ? base + 0.5 : zero + 0.5); ctx.stroke();
        ctx.restore();
        touch(typeof row.card === "string" ? row : { title: words, lon: row.lon, lat: row.lat, details: Object.fromEntries(all.slice(-24).map((one, i) => { const place = Math.max(0, all.length - 24) + i; return [labelsOf?.[place] ?? String(place + 1), Number.isFinite(one) ? one : "unknown"]; })) }, { left, top: over, width, height });
      });
      return grown < 1 || places.moving;
    }, { fps: 60 });
    return { parts: [painter], more: { low: least, high: top, shown: Math.min(many, charts.length), left_out: given.length - Math.min(many, charts.length) } };
  });
}

// --- Parts of a whole ----------------------------------------------------------------------------------------------
rebuilt("rings", async (what, { parts, names = null, colors = "kinds", size = 23, most = 12, by = null } = {}) => {
  const given = await rowsFrom(what), many = wordsMost(most, 60);
  if (parts == null || !["string", "function", "object"].includes(typeof parts)) throw new Error(`parts says what each ring is made of: a field that holds an object or a list of numbers, a list of field names, or a function. The fields: ${Object.keys(given[0]).slice(0, 25).join(", ")}.`);
  const nameOf = (key, at) => String((Array.isArray(names) ? names[at] : names?.[key]) ?? (typeof key === "number" ? `Part ${key + 1}` : `${key.charAt(0).toUpperCase()}${key.slice(1).replaceAll("_", " ")}`));
  const read = (row, at) => {
    const own = Array.isArray(parts) ? Object.fromEntries(parts.map((key) => [key, row[key]])) : typeof parts === "function" ? parts(row, at) : row[parts];
    const list = Array.isArray(own) ? own.map((one, i) => (one !== null && typeof one === "object" ? [String(one.name ?? one.title ?? i + 1), one.value] : [nameOf(i, i), one])) : Object.entries(own ?? {}).map(([key, value], i) => [nameOf(key, i), value]);
    return list.map(([key, value]) => [key, finite(value)]).filter(([, value]) => value > 0);
  };
  const wholes = located(given).map((row, at) => { const own = read(row, at); return { row, own, total: own.reduce((sum, [, value]) => sum + value, 0) }; }).filter((one) => one.total > 0);
  if (!wholes.length) throw new Error("No row has a place and parts above zero.");
  const tally = new Map();
  for (const { own, total } of wholes) for (const [key, value] of own) tally.set(key, (tally.get(key) ?? 0) + value / total);
  // The same part has the same color in every ring. What is left after the five largest is one quiet part.
  const order = [...tally.keys()].sort((a, b) => tally.get(b) - tally.get(a)), own = colors !== null && typeof colors === "object" && !Array.isArray(colors) ? colors : null, room = own ? order.filter((key) => own[key]).length : rampOf(colors).length, main = own ? order.filter((key) => own[key]) : order.slice(0, order.length <= room + 1 && order.length > room ? room : Math.max(1, room)), few = new Map(main.map((key, at) => [key, own ? own[key] : rampOf(colors)[at]]));
  few.forEach((tint) => rgbaOf(tint));
  const sizeOf = valueOf(size), sizes = wholes.map(({ row }, at) => sizeOf(row, at)), share = scaleOf(sizes, { scale: "sqrt", low: 0 }), listed = wordsFirst(wholes.map((one, at) => ({ ...one, radius: typeof size === "number" ? timeWithin("size", size, 10, 90) : mix(15, 36, share(sizes[at])) })), by == null ? (one) => one.total : typeof by === "function" ? (one) => by(one.row) : (one) => one.row[by]);
  for (const one of listed) {
    const parted = main.map((key) => [key, one.own.find(([name]) => name === key)?.[1] ?? 0]).filter(([, value]) => value), rest = one.total - parted.reduce((sum, [, value]) => sum + value, 0);
    one.arcs = [...parted.map(([key, value]) => ({ key, share: value / one.total, color: few.get(key) })), ...(rest > one.total * 1e-9 ? [{ key: "other", share: rest / one.total, color: TIME_QUIET }] : [])];
    one.big = one.own.reduce((a, b) => (b[1] > a[1] ? b : a));
  }
  const spots = timeSpots(listed.map((one) => one.row)), places = wordsPlaces({ centre: true, steps: [8, 30, 58] }), arrive = arriving(0.6);
  const painter = timeMoving("words", (frame) => {
    const { ctx, touch, selected, time, calm } = frame, grown = arrive(time, calm), seen = spots.see(0), items = [];
    ctx.font = `600 11px ${LETTERS}`;
    for (let at = 0; at < seen && items.length < many; at++) {
      const one = spots.list[at], { radius, big, total } = listed[one], words = wordsCut(ctx, big[0], 110);
      items.push({ key: one, x: spots.x[one], y: spots.y[one], width: Math.max(radius * 2 + 4, Math.ceil(ctx.measureText(words).width) + 12), height: radius * 2 + 24, gap: 6, text: big[0], words, part: big[1] / total });
    }
    const found = places.lay(items, frame, many);
    found.forEach((box, at) => { if (box && Math.hypot(box.left + items[at].width / 2 - items[at].x, box.top + items[at].height / 2 - items[at].y) > listed[items[at].key].radius) { wordsLeader(ctx, items[at], box, items[at].width, items[at].height); wordsPin(ctx, items[at].x, items[at].y, "#ffffff", false); } });
    found.forEach((box, at) => {
      if (!box) return;
      const { key, width, words, part } = items[at], { row, radius, arcs } = listed[key], x = box.left + width / 2, y = box.top + radius + 2, thick = radius * 0.36, middle = radius - thick / 2 - 1;
      ctx.globalAlpha = box.show;
      ctx.beginPath(); ctx.arc(x, y, radius + 2, 0, Math.PI * 2); ctx.fillStyle = TIME_PLATE; ctx.fill();
      if (selected && row.card === selected) { ctx.lineWidth = 2; ctx.strokeStyle = "#ffffff"; ctx.stroke(); }
      let angle = -Math.PI / 2;
      ctx.lineWidth = thick; ctx.lineCap = "butt";
      for (const { share: arc, color } of arcs) { const turn = arc * Math.PI * 2 * grown, gap = arcs.length > 1 ? Math.min(0.045, turn / 4) : 0; ctx.beginPath(); ctx.arc(x, y, middle, angle + gap / 2, angle + turn - gap / 2); ctx.strokeStyle = color; ctx.stroke(); angle += turn; }
      ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#ffffff";
      if (radius >= 17) { ctx.font = `700 ${Math.round(clamp(radius * 0.46, 10, 18))}px ${LETTERS}`; ctx.fillText(`${Math.round(part * 100)}%`, x, y + 0.5); }
      ctx.font = `600 11px ${LETTERS}`;
      const wide = ctx.measureText(words).width + 12, under = y + radius + 4;
      ctx.beginPath(); ctx.roundRect(x - wide / 2, under, wide, 17, 6); ctx.fillStyle = TIME_PLATE; ctx.fill(); ctx.fillStyle = "#ffffff"; ctx.fillText(words, x, under + 9);
      ctx.globalAlpha = 1;
      touch(typeof row.card === "string" ? row : { title: row.title ?? row.name ?? words, lon: row.lon, lat: row.lat, details: Object.fromEntries(arcs.map((one) => [one.key, `${Math.round(one.share * 100)}%`])) }, { x, y, radius: radius + 2 });
    });
    return grown < 1 || places.moving;
  }, { fps: 60 });
  const others = listed.some((one) => one.arcs.at(-1).key === "other");
  return { parts: [painter], more: { legend: [...[...few].map(([meaning, color]) => ({ meaning, color })), ...(others ? [{ meaning: "other", color: TIME_QUIET }] : [])], shown: Math.min(many, listed.length), left_out: given.length - Math.min(many, listed.length) } };
});

// --- One number far away, every item close up --------------------------------------------------------------------
{
  const FINEST = 100, COARSEST = 1700000, APART = 52; // metres, metres, pixels
  /**
   * The rows as a tree: near ones make a group, near groups a larger one, each step twice as wide. Neighbours are found
   * with a grid through the round Earth itself, so no pole and no date line gets in the way. Made once; a frame only opens it.
   */
  function treeOf(rows, kinds) {
    let nodes = rows.map((row, at) => { const [x, y, z] = xyz(row.lon, row.lat, Math.max(0, row.height || 0)); return { x, y, z, count: 1, row: at, kids: null, wide: 0, radius: 0, tally: kinds ? { [kinds[at]]: 1 } : null }; });
    for (let radius = FINEST; radius <= COARSEST * 1.01 && nodes.length > 1; radius *= 2) {
      const count = nodes.length, size = 1 << Math.ceil(Math.log2(count * 2)), heads = new Int32Array(size).fill(-1), next = new Int32Array(count), used = new Uint8Array(count), out = [];
      // The three parts of a cell's place in the list are worked out once a thing, so that its 27 neighbours cost next to nothing.
      const { floor, imul } = Math, mask = size - 1, X = 73856093, Y = 19349663, Z = 83492791;
      nodes.forEach((one, at) => { const key = (imul(floor(one.x / radius), X) ^ imul(floor(one.y / radius), Y) ^ imul(floor(one.z / radius), Z)) & mask; next[at] = heads[key]; heads[key] = at; });
      for (let at = 0; at < count; at++) {
        if (used[at]) continue;
        used[at] = 1;
        const one = nodes[at], cx = imul(floor(one.x / radius), X), cy = imul(floor(one.y / radius), Y), cz = imul(floor(one.z / radius), Z);
        let kids = null;
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
          // Those already in a group leave the list on the way, or a crowded place would be walked through again and again.
          const key = ((cx + imul(i, X)) ^ (cy + imul(j, Y)) ^ (cz + imul(k, Z))) & mask;
          for (let other = heads[key], before = -1; other >= 0; other = next[other]) {
            if (!used[other]) {
              const there = nodes[other], dx = there.x - one.x, dy = there.y - one.y, dz = there.z - one.z;
              if (dx * dx + dy * dy + dz * dz > radius * radius) { before = other; continue; }
              used[other] = 1;
              (kids ??= [one]).push(there);
            }
            if (before < 0) heads[key] = next[other]; else next[before] = next[other];
          }
        }
        if (!kids) { out.push(one); continue; }
        let x = 0, y = 0, z = 0, sum = 0, away = 0;
        const tally = kinds ? {} : null;
        for (const kid of kids) { x += kid.x * kid.count; y += kid.y * kid.count; z += kid.z * kid.count; away += Math.hypot(kid.x, kid.y, kid.z) * kid.count; sum += kid.count; if (tally) for (const kind in kid.tally) tally[kind] = (tally[kind] ?? 0) + kid.tally[kind]; }
        const lift = away / sum / (Math.hypot(x, y, z) || 1); // the middle of far places lies inside the Earth, so it is raised to their own height again
        x *= lift; y *= lift; z *= lift;
        out.push({ x, y, z, count: sum, row: -1, kids, wide: kids.reduce((most, kid) => Math.max(most, Math.hypot(kid.x - x, kid.y - y, kid.z - z) + kid.wide), 0), radius, tally });
      }
      nodes = out;
    }
    return nodes;
  }
  const dark = (color) => { const [r, g, b] = rgbaOf(color); return r * 0.3 + g * 0.59 + b * 0.11 < 140; };

  rebuilt("clusters", async (what, { color, size = 4.2, name = "title" } = {}) => {
    const given = await rowsFrom(what), rows = located(given), title = wordsOf(name, "name");
    if (!rows.length) throw new Error("clusters needs rows with lon and lat.");
    timeWithin("size", size, 1.5, 24);
    const tints = timeColors(rows, color), several = tints.list.length > 1, index = new Map(tints.list.map((one, at) => [one, at])), kinds = several ? rows.map((_, at) => index.get(tints.of(at)) ?? 0) : null;
    let roots, from = performance.now(), took = 0, made = null, stale = false;
    const grow = () => { from = performance.now(); roots = treeOf(rows, kinds); took = performance.now() - from; stale = false; };
    grow();
    let shown = new Map(); // a group or a row that is drawn → where it stands and where it comes from
    const open = new Set(), places = wordsPlaces(), plates = new Map(), spots = timeSpots(rows);
    const mostOf = (tally) => { let best = 0, most = -1; for (const kind in tally) if (tally[kind] > most) { most = tally[kind]; best = kind; } return best; };
    const painter = timeMoving("things", (frame) => {
      const { ctx, touch, selected, dt, calm, time } = frame, { matrix: m, eye, width, height, focal } = view, [a, b, c] = RADII, ex = eye[0] / a, ey = eye[1] / b, ez = eye[2] / c, far = ex * ex + ey * ey + ez * ez - 1;
      spots.see(20);
      stale ||= spots.moved;
      made ??= time;
      let fresh = false;
      if (stale && !counting && time - made > Math.max(2, took / 25)) { grow(); made = time; fresh = true; open.clear(); } // things that move are grouped anew now and then
      const next = new Map(), spot = { x: 0, y: 0, deep: 0, off: 0 }, horizon = Math.sqrt(Math.max(0, far)) * a * 1.1;
      const see = (px, py, pz) => { // also for what is behind the Earth: a group there may reach into view
        const w = m[3] * px + m[7] * py + m[11] * pz + m[15], tx = px / a - ex, ty = py / b - ey, tz = pz / c - ez, on = -(tx * ex + ty * ey + tz * ez);
        spot.x = ((m[0] * px + m[4] * py + m[8] * pz + m[12]) / w * 0.5 + 0.5) * width; spot.y = (0.5 - (m[1] * px + m[5] * py + m[9] * pz + m[13]) / w * 0.5) * height; spot.deep = w; spot.off = Math.hypot(px - eye[0], py - eye[1], pz - eye[2]);
        return w > 0 && !(far >= 0 && on > far * 1.000001 && on * on / (tx * tx + ty * ty + tz * tz) > far);
      };
      // An open group stays open a little longer than it would open anew, so nothing flickers at the border between the two.
      const visit = (one, parent, fan) => {
        const front = see(one.x, one.y, one.z), { x, y, deep, off } = spot;
        if (!one.kids && !front) return;
        if (off - one.wide > horizon || deep < -one.wide) return; // all of it is past the horizon, or behind the camera
        // Nothing of a group is farther from its middle on the screen than this. Close to the map the middle can be far outside while the camera stands among its things.
        if (deep > one.wide) { const part = one.wide / (deep - one.wide), wideX = part * (focal + Math.abs(x - width / 2)) + 40, wideY = part * (focal + Math.abs(y - height / 2)) + 40; if (x < -wideX || y < -wideY || x > width + wideX || y > height + wideY) return; }
        if (one.kids) {
          const ease = open.has(one) ? 0.86 : 1, wide = one.wide * focal / off, near = Math.max(off - one.wide, view.altitude / 2), apart = one.radius / 2 * focal / near > APART * ease || (one.count <= 60 && wide > (one.count < 4 ? 6 : 10) * Math.sqrt(one.count) * ease);
          if (apart || !front) {
            if (!counting) open.add(one);
            const came = front ? { x, y } : parent, same = one.radius <= FINEST * 1.01 && one.count <= 60 && wide < 5 * Math.sqrt(one.count);
            one.kids.forEach((kid, at) => visit(kid, came, same ? { x, y, at } : null)); // many at one address are fanned out
            return;
          }
          if (!counting) open.delete(one);
        }
        const live = one.row >= 0 && !fan && spots.scale[one.row] ? { x: spots.x[one.row], y: spots.y[one.row] } : null, turn = fan ? fan.at * 2.39996 : 0, ring = fan ? 8 * Math.sqrt(fan.at + 0.5) : 0;
        next.set(one, { x: fan ? fan.x + Math.cos(turn) * ring : live?.x ?? x, y: fan ? fan.y + Math.sin(turn) * ring : live?.y ?? y, parent });
      };
      if (gone.length) spots.scale.fill(0);
      for (const one of roots) visit(one, null, null);

      // Parts come out of their group, and go back into it, within a quarter of a second.
      let moves = false;
      const homes = new Map();
      if (!counting) {
        const passed = clamp(dt || 0, 0, 0.1) / 0.26, note = (node, at) => { if (node.kids) for (const kid of node.kids) { homes.set(kid, at); if (kid.count > 1 && homes.size < 5000) note(kid, at); } };
        if (!fresh && !calm) for (const [node, at] of next) if (node.kids && !shown.has(node)) note(node, at);
        for (const [node, at] of next) {
          const before = shown.get(node);
          at.home = before && !before.leaving ? before.home : at.parent ? { x: at.parent.x - at.x, y: at.parent.y - at.y } : null;
          at.t = calm || fresh ? 1 : before ? clamp((before.leaving ? 0 : before.t) + passed) : 0;
          if (at.t < 1) moves = true;
        }
        if (!calm && !fresh) for (const [node, before] of shown) if (!next.has(node)) {
          const home = homes.get(node), t = (before.leaving ? before.t : 1) - passed;
          if (home && t > 0) { next.set(node, { x: before.x, y: before.y, home: { x: home.x - before.x, y: home.y - before.y }, t, leaving: true }); moves = true; }
        }
        shown = next;
      } else for (const at of next.values()) at.t = 1;

      const singles = new Map(), groups = [], leaves = [];
      for (const [node, at] of next) {
        const t = ease(at.t), back = at.home ? 1 - t : 0, x = at.x + (back && at.home.x * back), y = at.y + (back && at.home.y * back);
        if (node.count === 1) { const kind = several ? kinds[node.row] : 0; (singles.get(kind) ?? singles.set(kind, []).get(kind)).push(x, y); if (!at.leaving) { touch(rows[node.row], { x, y, radius: size + 3 }); leaves.push({ node, x, y }); } }
        else groups.push({ node, x, y, t, leaving: at.leaving, radius: 11 + 3.4 * Math.log10(node.count) + (node.count > 999 ? 2 : 0) });
      }
      for (const [kind, list] of singles) {
        const path = new Path2D(), tint = tints.list[kind];
        for (let at = 0; at < list.length; at += 2) timeDot(path, list[at], list[at + 1], size);
        if (list.length < 1200) { ctx.lineWidth = 6; ctx.strokeStyle = fade(tint, 0.18); ctx.stroke(path); }
        ctx.lineWidth = 1.8; ctx.strokeStyle = "rgba(8, 12, 16, 0.55)"; ctx.stroke(path); ctx.fillStyle = tint; ctx.fill(path);
      }
      const chosen = selected && leaves.find((one) => rows[one.node.row].card === selected);
      if (chosen) { ctx.lineWidth = 2; ctx.strokeStyle = "#ffffff"; ctx.beginPath(); ctx.arc(chosen.x, chosen.y, size + 3.5, 0, Math.PI * 2); ctx.stroke(); }
      groups.sort((p, q) => q.node.count - p.node.count);
      const taken = [];
      for (const one of groups) one.clear = !one.leaving && !taken.some((other) => Math.hypot(other.x - one.x, other.y - one.y) < other.radius + one.radius + 2) && Boolean(taken.push(one));
      for (const { node, x, y, t, radius, clear, leaving } of groups.reverse().sort((p, q) => p.clear - q.clear)) { // one that a larger one would cover keeps a dot, drops its number and lies below
        const tint = tints.list[several ? mostOf(node.tally) : 0], show = leaving ? t : Math.max(0.25, t), round = clear ? radius : Math.min(radius, 7);
        ctx.globalAlpha = show;
        ctx.beginPath(); ctx.arc(x, y, round + 4.5, 0, Math.PI * 2); ctx.fillStyle = fade(tint, 0.24); ctx.fill();
        ctx.beginPath(); ctx.arc(x, y, round, 0, Math.PI * 2); ctx.lineWidth = 2; ctx.strokeStyle = "rgba(8, 12, 16, 0.5)"; ctx.stroke(); ctx.fillStyle = tint; ctx.fill();
        if (clear) { ctx.globalAlpha = clamp(t * 2 - 1); ctx.fillStyle = dark(tint) ? "#ffffff" : "#16181b"; ctx.font = `700 12px ${LETTERS}`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(numberText(node.count), x, y + 0.5); }
        ctx.globalAlpha = 1;
        const flatOut = Math.hypot(node.x, node.y);
        if (!leaving) touch({ title: `${node.count.toLocaleString("en-US")} here`, subtitle: "Come closer to see each one", lon: Math.atan2(node.y, node.x) / RAD, lat: Math.atan2(node.z, flatOut * (1 - E2)) / RAD, details: several ? Object.fromEntries(Object.entries(node.tally).map(([kind, count]) => [tints.legend[kind]?.meaning ?? `Kind ${Number(kind) + 1}`, count])) : { Count: node.count } }, { x, y, radius: round + 4 });
      }
      // Few enough to read: each gets its name.
      const near = name && !groups.length && leaves.length <= 12 ? leaves.map(({ node, x, y }) => { const text = title(rows[node.row], node.row); if (text && !plates.has(node.row)) plates.set(node.row, plate(ctx, [text], { size: 12 })); return { key: node.row, x, y, text, plate: plates.get(node.row) }; }).filter((one) => one.text).map((one) => ({ ...one, width: one.plate.width, height: one.plate.height })) : [];
      places.lay(near, frame).forEach((box, at) => { if (!box) return; if (box.away) wordsLeader(ctx, near[at], box, near[at].width, near[at].height); near[at].plate.draw(ctx, box.left, box.top, { strength: box.show }); touch(rows[near[at].key], { left: box.left, top: box.top, width: near[at].width, height: near[at].height }); });
      return moves || places.moving;
    }, { fps: 60, rows });
    return { parts: [painter], more: { total: rows.length, legend: tints.legend, left_out: given.length - rows.length } };
  });
}

// --- The real thing as a 3D model ------------------------------------------------------------------------------------
{
  const KINDS = ["aircraft", "helicopter", "ship", "satellite", "vehicle"], models = thing("models", async (spec) => ({ args: { models: spec.models ?? Object.values(spec) }, transfer: [] }));
  const kindOf = (row) => {
    // A satellite that code put somewhere of its own keeps its number as satellite_number, so that the globe does not move it.
    if (row.norad_id != null || row.satellite_number != null) return "satellite";
    if (row.icao_address != null || row.registration != null) return "aircraft";
    if (row.mmsi != null) return "ship";
    const layer = String(row.layer ?? "");
    return /satellite/i.test(layer) ? "satellite" : /vessel|ship|ais|ferr/i.test(layer) ? "ship" : /transit|bus|tram|train|rail/i.test(layer) ? "vehicle" : /aircraft|flight|plane/i.test(layer) ? "aircraft" : null;
  };
  const headingOf = (row) => { for (const key of ["heading", "true_heading", "track", "course", "true_track"]) { const value = finite(row[key]); if (value >= 0 && value <= 360) return value; } return null; };

  rebuilt("model", async (what, { size = "seen", kind = null, most = 20, name = "title" } = {}) => {
    if (size !== "seen" && size !== "true") throw new Error('size is "seen", large enough to see from anywhere, or "true", its real size.');
    if (kind != null && !KINDS.includes(kind)) throw new Error(`kind is ${KINDS.join(", ")}, not "${kind}".`);
    const given = await rowsFrom(what), title = wordsOf(name, "name"), rows = located(given).slice(0, wordsMost(most, 100)), unknown = rows.find((row) => !kind && !kindOf(row));
    if (!rows.length) throw new Error("model needs rows with lon and lat.");
    if (unknown) throw new Error(`There is no telling what "${unknown.title ?? "a row"}" is. Give kind: ${KINDS.join(", ")}.`);
    const specs = rows.map((row) => ({ card: row.card ?? null, lon: row.lon, lat: row.lat, height: Number.isFinite(row.height) ? row.height : 0, heading: headingOf(row), pitch: Number.isFinite(row.pitch) ? row.pitch : 0, size, kind: kind ?? kindOf(row) }));
    const placed = await models({ models: specs });
    // The page moves each model by its card. The names follow the same live places, read once more as rows that move.
    const live = [...rows], ids = [...new Set(rows.map((row) => /^(.+):\d+$/.exec(row.card ?? "")?.[1]).filter(Boolean))];
    for (const id of ids) try { const moved = new Map((await map.rows(id, { live: true })).map((row) => [row.card, row])); live.forEach((row, at) => { if (moved.has(row.card)) live[at] = moved.get(row.card); }); } catch { /* the names stay where the rows were */ }
    const spots = timeSpots(live), places = wordsPlaces(), plates = new Map();
    const painter = timeMoving("words", (frame) => {
      const { ctx, touch, selected } = frame, seen = spots.see(20), items = [];
      for (let at = 0; at < seen; at++) {
        const one = spots.list[at], x = spots.x[one], y = spots.y[one], text = title(rows[one], one), reach = size === "seen" ? 26 : clamp(spots.scale[one] * (specs[one].kind === "ship" ? 120 : 30), 12, 160);
        touch(rows[one], { x, y, radius: reach });
        if (!text) continue;
        if (!plates.has(one)) plates.set(one, plate(ctx, [text], { size: 12 }));
        items.push({ key: one, x, y, gap: Math.min(reach, 60) + 4, text, width: plates.get(one).width, height: plates.get(one).height });
      }
      places.lay(items, frame).forEach((box, at) => {
        if (!box) return;
        const { key, width, height } = items[at];
        if (box.away) wordsLeader(ctx, items[at], box, width, height);
        plates.get(key).draw(ctx, box.left, box.top, { strength: box.show, edge: selected && rows[key].card === selected ? "#ffffff" : null });
        touch(rows[key], { left: box.left, top: box.top, width, height });
      });
      return places.moving;
    }, { fps: 60, rows });
    return { parts: [painter, placed], more: { shown: rows.length, left_out: given.length - rows.length } };
  });
}

// --- The answer told in steps ------------------------------------------------------------------------------------------
{
  /** Where to look from so that all of these places are in view: their middle, and a height that holds the farthest one. */
  const viewOf = (spots) => {
    let x = 0, y = 0, z = 0;
    for (const spot of spots) { const one = unit([spot.lon, spot.lat]); x += one[0]; y += one[1]; z += one[2]; }
    const middle = { lon: Math.atan2(y, x) / RAD, lat: Math.atan2(z, Math.hypot(x, y)) / RAD }, reach = spots.reduce((most, spot) => Math.max(most, kmApart(middle, spot)), 0);
    return { ...middle, height_km: clamp(reach * 2.7, 12, 22000) };
  };
  const cornersOf = (geometry) => { const out = []; const see = (part) => { if (typeof part[0] === "number") out.push({ lon: part[0], lat: part[1] }); else part.forEach(see); }; see(geometry.coordinates); return out.length > 400 ? out.filter((_, at) => at % Math.ceil(out.length / 400) === 0) : out; };
  const readStep = async (step, at) => {
    if (step === null || typeof step !== "object") throw new Error(`Step ${at + 1} of the tour is not an object such as { lon, lat, height_km, title, text }.`);
    const { title, text, heading = 0, pitch = -90 } = step;
    if (!title && !text) throw new Error(`Step ${at + 1} of the tour needs a title or a text.`);
    let spot;
    if (Number.isFinite(step.lon) && Number.isFinite(step.lat)) spot = { lon: step.lon, lat: step.lat, height_km: 800 };
    else if (step.rows != null) { const rows = await rowsFrom(step.rows), spots = rows.flatMap((row) => (Number.isFinite(row.lon) && Number.isFinite(row.lat) ? [row] : row.geometry?.coordinates ? cornersOf(row.geometry) : [])); if (!spots.length) throw new Error(`The rows of step ${at + 1} have no place.`); spot = viewOf(spots); }
    else if (typeof step.place === "string") { try { spot = viewOf(cornersOf((await map.border(step.place)).geometry)); } catch { spot = { ...await map.place(step.place), height_km: 60 }; } }
    else if (step.place != null) spot = { ...await spotFrom(step.place), height_km: 800 };
    else throw new Error(`Step ${at + 1} of the tour has no place. Give lon and lat, place, or rows.`);
    if (step.height_km != null) spot.height_km = timeWithin("height_km", step.height_km, 0.05, 60000);
    return { lon: wrap(spot.lon), lat: timeWithin("lat", spot.lat, -90, 90), height: spot.height_km * 1000, heading: timeWithin("heading", heading, -360, 360), pitch: timeWithin("pitch", pitch, -90, 0), title: String(title ?? ""), text: String(text ?? "") };
  };
  /** Text in lines no wider than a width, at most `most` of them. */
  const linesOf = (ctx, text, width, most) => {
    const lines = [];
    let line = "";
    for (const word of text.split(/\s+/).filter(Boolean)) { const longer = line ? `${line} ${word}` : word; if (ctx.measureText(longer).width <= width || !line) line = longer; else { lines.push(line); line = word; } }
    if (line) lines.push(line);
    if (lines.length > most) lines.splice(most - 1, lines.length, `${lines[most - 1]} …`);
    return lines.map((one) => wordsCut(ctx, one, width));
  };

  rebuilt("tour", async (what, { color = RAMPS.kinds[0] } = {}) => {
    if (!Array.isArray(what) || !what.length || what.length > 30) throw new Error("tour takes a list of 1 to 30 steps: [{ lon, lat, height_km, title, text }].");
    rgbaOf(color);
    const steps = await Promise.all(what.map(readStep)), ways = steps.slice(1).flatMap((one, at) => (kmApart(one, steps[at]) > 1 ? timeWays(path([[steps[at].lon, steps[at].lat], [one.lon, one.lat]], { step: 120 })) : [])), id = `tour-${++timeSerial}`, room = timeRoom(440, 96);
    let at = 0, begun = false, laid = null;
    // The camera is the person's: it moves only here, after a press. The page refuses anything else, and then the words still turn.
    const go = async (to) => {
      const before = steps[at];
      at = clamp(to, 0, steps.length - 1);
      const { lon, lat, height, heading, pitch } = steps[at], seconds = view.calm ? 0 : clamp(1.2 + kmApart(before, steps[at]) / 5000, 1.2, 3.2);
      begun = true;
      map.redraw(); // the words turn at once, not when the flight is over
      try { await call("fly", { lon, lat, height, heading, pitch, seconds }); } catch { /* the map stays where the person has it */ }
    };
    const stops = onCanvas("things", ({ ctx, project, grip }) => {
      const all = new Path2D();
      for (const way of ways) timeTrace(way, { edge: all });
      ctx.lineCap = "round"; ctx.lineWidth = 3.4; ctx.strokeStyle = "rgba(8, 12, 16, 0.35)"; ctx.stroke(all); ctx.lineWidth = 1.4; ctx.strokeStyle = fade(color, 0.6); ctx.stroke(all);
      ctx.font = `700 12px ${LETTERS}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      steps.map((_, one) => one).sort((a, b) => (a === at) - (b === at)).forEach((one) => { // the step that is told now lies on top
        const spot = project(steps[one].lon, steps[one].lat), now = one === at, [left, top, right, bottom] = room.box;
        if (!spot.visible || (spot.x > left - 12 && spot.x < right + 12 && spot.y > top - 12 && spot.y < bottom + 12)) return;
        ctx.beginPath(); ctx.arc(spot.x, spot.y, now ? 12 : 10, 0, Math.PI * 2); ctx.lineWidth = 3; ctx.strokeStyle = "rgba(8, 12, 16, 0.5)"; ctx.stroke(); ctx.fillStyle = now ? color : "#46525e"; ctx.fill(); ctx.lineWidth = 1.2; ctx.strokeStyle = "rgba(255, 255, 255, 0.85)"; ctx.stroke();
        ctx.fillStyle = now ? (rgbaOf(color)[1] > 130 ? "#16181b" : "#ffffff") : "#ffffff"; ctx.fillText(String(one + 1), spot.x, spot.y + 0.5);
        grip(`${id}-${one}`, { left: spot.x - 13, top: spot.y - 13, width: 26, height: 26 }, ({ phase }) => (phase === "press" ? go(one) : null), "pointer");
      });
    });
    const card = onCanvas("words", ({ ctx, grip }) => {
      const [left, , right, bottom] = room.box, width = right - left, { title, text } = steps[at];
      if (laid?.at !== at || laid.width !== width) {
        ctx.font = `700 14px ${LETTERS}`;
        const head = title ? linesOf(ctx, title, width - 28, 2) : [];
        ctx.font = `500 13px ${LETTERS}`;
        laid = { at, width, head, body: text ? linesOf(ctx, text, width - 28, 5) : [] };
        laid.height = room.height = 58 + laid.head.length * 19 + laid.body.length * 18;
        map.redraw(); // what stands above it finds its new place
      }
      const { height } = laid, top = bottom - height, foot = bottom - 23;
      ctx.beginPath(); ctx.roundRect(left, top, width, height, 12); ctx.fillStyle = "rgba(16, 18, 22, 0.9)"; ctx.fill(); ctx.lineWidth = 1; ctx.strokeStyle = "rgba(255, 255, 255, 0.12)"; ctx.stroke();
      ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.font = `700 14px ${LETTERS}`; ctx.fillStyle = "#ffffff";
      let y = top + 21;
      for (const line of laid.head) { ctx.fillText(line, left + 14, y); y += 19; }
      ctx.font = `500 13px ${LETTERS}`; ctx.fillStyle = "rgba(255, 255, 255, 0.82)";
      for (const line of laid.body) { ctx.fillText(line, left + 14, y); y += 18; }
      ctx.font = `600 12px ${LETTERS}`; ctx.fillStyle = "rgba(255, 255, 255, 0.6)"; ctx.fillText(`${at + 1} of ${steps.length}`, left + 14, foot);
      const button = (name, x, wide, can, press, draw) => {
        ctx.globalAlpha = can ? 1 : 0.3; ctx.beginPath(); ctx.roundRect(x, foot - 15, wide, 30, 15); ctx.fillStyle = name === "next" ? color : "rgba(255, 255, 255, 0.13)"; ctx.fill(); draw(x + wide / 2, name === "next" && rgbaOf(color)[1] > 130 ? "#16181b" : "#ffffff"); ctx.globalAlpha = 1;
        if (can) grip(`${id}-${name}`, { left: x - 2, top: foot - 18, width: wide + 4, height: 36 }, ({ phase }) => (phase === "press" ? press() : null), "pointer");
      };
      const arrow = (side) => (x, ink) => { ctx.beginPath(); ctx.moveTo(x - side * 2.5, foot - 5); ctx.lineTo(x + side * 2.5, foot); ctx.lineTo(x - side * 2.5, foot + 5); ctx.lineWidth = 2; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = ink; ctx.stroke(); };
      // The first press goes to the first step itself: until then the map is where the person left it.
      if (!begun) button("next", right - 82, 70, true, () => go(0), (x, ink) => { ctx.font = `700 13px ${LETTERS}`; ctx.textAlign = "center"; ctx.fillStyle = ink; ctx.fillText("Show", x, foot + 0.5); });
      else if (steps.length > 1) { button("back", right - 90, 36, at > 0, () => go(at - 1), arrow(-1)); button("next", right - 48, 36, at < steps.length - 1, () => go(at + 1), arrow(1)); }
    });
    return { parts: [room, stops, card], more: { steps: steps.length } };
  });
}
