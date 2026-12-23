// A connected MCP client's drawing layer: whatever it wants to show on the globe, in one place. Markers of any kind (built in,
// its own SVG, or a picture its code made), words, lines, arrows, borders, circles, columns and pictures on the ground.
//
// Marks must be readable by everyone on every base map, so that is done here and never left to whoever draws:
//  - every marker has a light and a dark outline, and is at least 28 pixels (16 among more than 80);
//  - words are white on a nearly black plate, and move aside rather than cover each other;
//  - colors come from a set that color-blind people can tell apart, and every group also gets a shape of its own;
//  - each drawing is written out as a list in the conversation, which works with a keyboard and a screen reader;
//  - nothing pulses when the person has asked for less motion.
// Drawing never moves the camera.

import { Cesium } from "./scene.js";

// Okabe and Ito's colors, in an order that keeps neighbours apart.
export const PALETTE = ["#e69f00", "#56b4e9", "#d55e00", "#009e73", "#f0e442", "#cc79a7", "#0072b2"];
// Dark to light and evenly spaced to the eye (viridis), for values.
const RAMP = [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]];
export const SHAPES = ["circle", "diamond", "triangle", "square", "star", "hexagon", "cross", "ring", "pin", "target"];
const SMALLEST = 28, LARGEST = 200, MOST_MARKERS = 5000, MOST_LABELS = 400, PULSE_MS = 9000;
const FONT = "600 14px system-ui, sans-serif";

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const number = (value) => (value !== "" && value != null && Number.isFinite(Number(value)) ? Number(value) : null);

/** Black or white, whichever is easier to read on this color. */
export function inkOn([r, g, b]) {
  const light = [r, g, b].map((value) => { const part = value / 255; return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * light[0] + 0.7152 * light[1] + 0.0722 * light[2] > 0.179 ? "#000000" : "#ffffff";
}

/** "M{magnitude} {title}" with a row's own values. A field the row lacks leaves nothing behind. */
export function fillLabel(text, row = {}) {
  return String(text ?? "").replace(/\{\s*([\w. ]+?)\s*\}/g, (_, name) => {
    const value = row[name] ?? row[name.toLowerCase().replaceAll(" ", "_")];
    if (value == null) return "";
    return typeof value === "number" ? (Number.isInteger(value) && Math.abs(value) < 10000 ? String(value) : value.toLocaleString("en-US", { maximumFractionDigits: 2 })) : String(value);
  }).replace(/[ \t]{2,}/g, " ").trim().slice(0, 160);
}

/** A value's place between the smallest and the largest, 0 to 1, as a function. All equal counts as the middle. */
export function scaleOf(values) {
  const real = values.map(number).filter((value) => value != null);
  const low = real.reduce((a, b) => Math.min(a, b), Infinity), high = real.reduce((a, b) => Math.max(a, b), -Infinity);
  return Object.assign((value) => (number(value) == null ? null : high > low ? (number(value) - low) / (high - low) : 0.5), { low, high, any: real.length > 0 });
}

/** A color on the value ramp, for 0 to 1. */
export function rampColor(at) {
  const spot = clamp(at, 0, 1) * (RAMP.length - 1), from = Math.min(RAMP.length - 2, Math.floor(spot)), part = spot - from;
  return `rgb(${RAMP[from].map((value, index) => Math.round(value + (RAMP[from + 1][index] - value) * part)).join(", ")})`;
}

/**
 * The model's own SVG, made safe to show. It is only ever used as an <img>, where a browser runs no script and loads
 * nothing from elsewhere; what such content would need is taken out as well, so nothing depends on that alone.
 */
export function cleanSvg(text) {
  const source = String(text ?? "").trim();
  if (source.length > 60000) throw new Error("That SVG is too long. Keep it under 60,000 characters.");
  if (!/^(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(source) || !/<\/svg>\s*$/i.test(source)) throw new Error("svg must be one complete <svg>…</svg>.");
  if (/<!(DOCTYPE|ENTITY)/i.test(source)) throw new Error("svg must not have a DOCTYPE or entities.");
  let svg = source.replace(/<(script|foreignObject|iframe|object|embed|audio|video|handler|listener)\b[\s\S]*?(<\/\1\s*>|\/>)/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(?:xlink:)?href\s*=\s*("(?!#|data:image\/(?:png|jpeg|webp))[^"]*"|'(?!#|data:image\/(?:png|jpeg|webp))[^']*')/gi, "")
    .replace(/@import[^;]*;?/gi, "").replace(/url\(\s*["']?(?!["']?#)[^)]*\)/gi, "none");
  if (!/\sxmlns\s*=/.test(svg.slice(0, svg.indexOf(">")))) svg = svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return svg;
}

/** Where a label may sit around its marker, in the order tried: [x sign, y sign]. Words alone sit on their own spot. */
const AROUND = [[1, 0], [-1, 0], [0, -1], [0, 1]], ALONE = [[0, 0], [0, -1], [0, 1], [1, 0], [-1, 0]];

/**
 * Give each label a place that covers no other label or marker. Boxes are in pixels: [{ x, y, radius, width, height }],
 * most important first. Returns [x sign, y sign] for each, or null where none is free and the label waits until there is room.
 */
export function placeLabels(boxes) {
  const taken = [], cells = new Map();
  const size = 160;
  const near = ([l, t, r, b]) => {
    const found = new Set();
    for (let x = Math.floor(l / size); x <= Math.floor(r / size); x++) for (let y = Math.floor(t / size); y <= Math.floor(b / size); y++) for (const at of cells.get(`${x},${y}`) ?? []) found.add(at);
    return found;
  };
  const add = (box, owner) => {
    const at = taken.push([box, owner]) - 1;
    for (let x = Math.floor(box[0] / size); x <= Math.floor(box[2] / size); x++) for (let y = Math.floor(box[1] / size); y <= Math.floor(box[3] / size); y++) {
      const key = `${x},${y}`;
      (cells.get(key) ?? cells.set(key, []).get(key)).push(at);
    }
  };
  const free = (box, owner) => ![...near(box)].some((at) => {
    const [[l, t, r, b], other] = taken[at];
    return other !== owner && box[0] < r && box[2] > l && box[1] < b && box[3] > t;
  });
  boxes.forEach((one, owner) => add([one.x - one.radius, one.y - one.radius, one.x + one.radius, one.y + one.radius], owner));
  return boxes.map((one, owner) => {
    for (const [h, v] of one.radius ? AROUND : ALONE) {
      const gap = one.radius ? one.radius + 4 : h ? one.width / 2 - 20 : 8;
      const left = h > 0 ? one.x + gap : h < 0 ? one.x - gap - one.width : one.x - one.width / 2;
      const top = v > 0 ? one.y + gap : v < 0 ? one.y - gap - one.height : one.y - one.height / 2;
      const box = [left, top, left + one.width, top + one.height];
      if (!free(box, owner)) continue;
      add(box, owner);
      return [h, v];
    }
    return null;
  });
}

// --- Symbols -------------------------------------------------------------------------------------

function trace(ctx, shape, r) {
  const corners = (points) => { points.forEach(([x, y], at) => (at ? ctx.lineTo(x * r, y * r) : ctx.moveTo(x * r, y * r))); ctx.closePath(); };
  const around = (count, turn = -Math.PI / 2, inner = null) => Array.from({ length: inner ? count * 2 : count }, (_, at) => {
    const angle = turn + (at * 2 * Math.PI) / (inner ? count * 2 : count), far = inner && at % 2 ? inner : 1;
    return [Math.cos(angle) * far, Math.sin(angle) * far];
  });
  ctx.beginPath();
  if (shape === "square") corners([[-0.86, -0.86], [0.86, -0.86], [0.86, 0.86], [-0.86, 0.86]]);
  else if (shape === "diamond") corners([[0, -1.05], [1.05, 0], [0, 1.05], [-1.05, 0]]);
  else if (shape === "triangle") corners([[0, -1.02], [1.02, 0.84], [-1.02, 0.84]]);
  else if (shape === "hexagon") corners(around(6));
  else if (shape === "star") corners(around(5, -Math.PI / 2, 0.46));
  else if (shape === "cross") corners([[-0.36, -1], [0.36, -1], [0.36, -0.36], [1, -0.36], [1, 0.36], [0.36, 0.36], [0.36, 1], [-0.36, 1], [-0.36, 0.36], [-1, 0.36], [-1, -0.36], [-0.36, -0.36]]);
  else if (shape === "pin") { ctx.arc(0, -0.3 * r, 0.7 * r, Math.PI * 0.85, Math.PI * 2.15); ctx.lineTo(0, 1.05 * r); ctx.closePath(); }
  else ctx.arc(0, 0, r, 0, 2 * Math.PI);
}

const loadImage = (source) => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error("That picture could not be drawn. Check that the SVG is complete and has a viewBox."));
  image.src = source;
});

/** A marker's picture at twice its size on screen, so it stays sharp: the symbol, then a light and a dark outline. */
async function symbol({ shape, color, size, svg, picture, text, filled = true }) {
  const edge = 4, box = size + edge * 2, canvas = document.createElement("canvas");
  canvas.width = canvas.height = box * 2;
  const ctx = canvas.getContext("2d");
  const inner = document.createElement("canvas");
  inner.width = inner.height = box * 2;
  const ink = inner.getContext("2d");
  ink.scale(2, 2);
  ink.translate(box / 2, box / 2);
  let rgb = [255, 255, 255];
  if (svg || picture) {
    const image = await loadImage(picture ?? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    const ratio = (image.naturalWidth || 1) / (image.naturalHeight || 1), width = ratio >= 1 ? size : size * ratio, height = ratio >= 1 ? size / ratio : size;
    ink.drawImage(image, -width / 2, -height / 2, width, height);
  } else {
    const paint = Cesium.Color.fromCssColorString(color);
    rgb = [paint.red, paint.green, paint.blue].map((value) => Math.round(value * 255));
    const r = size / 2 - 1;
    trace(ink, shape, r);
    ink.fillStyle = ink.strokeStyle = `rgb(${rgb.join(",")})`;
    if (shape === "ring" || shape === "target" || !filled) {
      ink.save();
      ink.clip();
      ink.lineWidth = Math.max(8, size * 0.26);
      ink.stroke();
      ink.restore();
      if (shape === "target") { ink.beginPath(); ink.arc(0, 0, r * 0.28, 0, 2 * Math.PI); ink.fill(); }
      rgb = null;
    } else ink.fill();
  }
  // The outline is the symbol's own silhouette, spread a little, so it fits any shape the model draws.
  const shade = (tone) => {
    const copy = document.createElement("canvas");
    copy.width = copy.height = box * 2;
    const c = copy.getContext("2d");
    c.drawImage(inner, 0, 0);
    c.globalCompositeOperation = "source-in";
    c.fillStyle = tone;
    c.fillRect(0, 0, copy.width, copy.height);
    return copy;
  };
  for (const [tone, reach] of [["#101418", 3.4], ["#ffffff", 2]]) {
    const copy = shade(tone);
    for (let step = 0; step < 16; step++) ctx.drawImage(copy, Math.cos((step * Math.PI) / 8) * reach * 2, Math.sin((step * Math.PI) / 8) * reach * 2);
  }
  ctx.drawImage(inner, 0, 0);
  if (text) {
    ctx.scale(2, 2);
    ctx.translate(box / 2, box / 2 + (shape === "triangle" ? size * 0.14 : shape === "pin" ? -size * 0.14 : 0));
    ctx.font = `700 ${Math.round(size * (text.length > 2 ? 0.34 : 0.46))}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "central";
    const fill = rgb ? inkOn(rgb) : "#ffffff";
    if (!rgb || svg || picture) { ctx.lineWidth = 4; ctx.strokeStyle = fill === "#ffffff" ? "#101418" : "#ffffff"; ctx.lineJoin = "round"; ctx.strokeText(text, 0, 0); }
    ctx.fillStyle = fill;
    ctx.fillText(text, 0, 0);
  }
  return canvas;
}

// --- The canvas ----------------------------------------------------------------------------------

/**
 * `live(item)` is where a moving thing is now (a Cartesian3, or null to keep the place it was found at). `onChange`
 * hears about every drawing that appears or goes, for the list in the conversation.
 */
export function createCanvas(earth, { live = () => null, moves = () => false, onChange = () => {} } = {}) {
  const { viewer, scene } = earth;
  const drawings = new Map();
  const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, viewer.camera.positionWC);
  const meter = document.createElement("canvas").getContext("2d");
  const at = new Cesium.Cartesian2(), seen = new Cesium.Matrix4();
  let serial = 0, dirty = false, last = 0;
  const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  const color = (text, fallback) => {
    if (!text) return fallback;
    const found = Cesium.Color.fromCssColorString(String(text));
    if (!found) throw new Error(`"${text}" is not a CSS color.`);
    return found.withAlpha(1).toCssHexString();
  };

  function place(mark) {
    const now = mark.item ? live(mark.item) : null;
    if (now) return Cesium.Cartesian3.clone(now, mark.position);
    if (mark.ground && mark.level == null) {
      const spot = Cesium.Cartographic.fromDegrees(mark.lon, mark.lat);
      const height = scene.globe.getHeight(spot);
      // Terrain arrives in steps; the mark settles on it, and shows through it, so a late tile never hides it.
      return Cesium.Cartesian3.fromDegrees(mark.lon, mark.lat, (height ?? 0) + 2, undefined, mark.position);
    }
    return Cesium.Cartesian3.fromDegrees(mark.lon, mark.lat, mark.level ?? mark.height ?? 0, undefined, mark.position);
  }

  /** Put every marker where its thing is, hide the far side of the globe, and find room for the words. */
  function refresh() {
    occluder.cameraPosition = viewer.camera.positionWC;
    const { clientWidth: width, clientHeight: height } = scene.canvas;
    const boxes = [], owners = [];
    for (const drawing of drawings.values()) {
      for (const mark of drawing.markers) {
        place(mark);
        if (mark.billboard) mark.billboard.position = mark.position;
        if (mark.ring) mark.ring.position = mark.position;
        if (mark.label) mark.label.position = mark.position;
        const point = occluder.isPointVisible(mark.position) ? Cesium.SceneTransforms.worldToWindowCoordinates(scene, mark.position, at) : null;
        mark.visible = Boolean(point);
        mark.onScreen = Boolean(point && point.x > 0 && point.y > 0 && point.x < width && point.y < height);
        if (mark.billboard) mark.billboard.show = mark.visible;
        if (mark.ring) mark.ring.show = mark.visible;
        if (!mark.label) continue;
        mark.label.show = false;
        if (!mark.onScreen) continue;
        boxes.push({ x: point.x, y: point.y, radius: mark.billboard ? mark.size / 2 + 2 : 0, width: mark.words.width, height: mark.words.height });
        owners.push(mark);
      }
    }
    placeLabels(boxes).forEach((spot, index) => {
      const mark = owners[index], { label } = mark;
      // Words that stand alone are the mark itself, so they show even in a crowd.
      const [h, v] = spot ?? [0, 0];
      label.show = Boolean(spot) || !mark.billboard;
      if (!label.show) return;
      const gap = mark.billboard ? mark.size / 2 + 8 : h ? mark.words.width / 2 - 18 : 10;
      label.horizontalOrigin = !h ? Cesium.HorizontalOrigin.CENTER : h > 0 ? Cesium.HorizontalOrigin.LEFT : Cesium.HorizontalOrigin.RIGHT;
      label.verticalOrigin = !v ? Cesium.VerticalOrigin.CENTER : v > 0 ? Cesium.VerticalOrigin.TOP : Cesium.VerticalOrigin.BOTTOM;
      label.pixelOffset = new Cesium.Cartesian2(h * gap, v * gap);
    });
  }

  function step() {
    if (!drawings.size) return;
    const now = performance.now();
    for (const drawing of drawings.values()) if (drawing.pulses.length) pulse(drawing, now);
    const moved = !Cesium.Matrix4.equalsEpsilon(viewer.camera.viewMatrix, seen, 1e-9);
    const moving = [...drawings.values()].some((drawing) => drawing.moving);
    if (!dirty && !moved && !(moving && now - last > 60) && now - last < 2000) return;
    dirty = false;
    last = now;
    Cesium.Matrix4.clone(viewer.camera.viewMatrix, seen);
    refresh();
  }
  scene.preRender.addEventListener(step);
  // Finer ground has arrived: marks standing on it settle to its height.
  scene.globe.tileLoadProgressEvent.addEventListener((waiting) => { if (!waiting && drawings.size) { dirty = true; scene.requestRender(); } });

  // A few rings that grow and fade, for a moment, to lead the eye. Then they rest as a plain ring.
  function pulse(drawing, now) {
    const part = ((now - drawing.started) % 1500) / 1500, over = now - drawing.started > PULSE_MS;
    for (const { ring } of drawing.pulses) {
      ring.scale = 0.5 * (over ? 1.35 : 1 + part * 1.3);
      ring.color = Cesium.Color.WHITE.withAlpha(over ? 0.9 : 1 - part);
    }
    if (over) { drawing.pulses = []; earth.governor?.release(drawing); }
  }

  /** One kind of mark over many things: each one's size, color, words and symbol, and what the list should say. */
  async function markers(spec, index, drawing) {
    const { things } = spec;
    if (!things?.length) throw new Error(`Mark ${index + 1} (${spec.meaning}) has nothing to stand on. Give a result, a place, or lat and lon.`);
    if (things.length > MOST_MARKERS) throw new Error(`Mark ${index + 1} would draw ${things.length.toLocaleString("en-US")} markers; the most is ${MOST_MARKERS.toLocaleString("en-US")}. Use fewer rows, or show_results.`);
    const words = spec.type === "text";
    const base = color(spec.color, PALETTE[index % PALETTE.length]);
    // A few marks are large enough for anyone to see and press. Hundreds of them that size would hide the map.
    const least = things.length > 80 ? 16 : SMALLEST;
    const size = clamp(number(spec.size) ?? (spec.number ? 34 : things.length > 80 ? 18 : 30), least, LARGEST);
    const shape = spec.shape && SHAPES.includes(spec.shape) ? spec.shape : spec.shape ? null : SHAPES[index % SHAPES.length];
    if (!shape) throw new Error(`"${spec.shape}" is not a built-in shape (${SHAPES.join(", ")}). Draw your own with svg.`);
    const values = (field) => things.map((thing) => thing.item?.[field]);
    const need = (field) => { if (!values(field).some((value) => value != null)) throw new Error(`No row has a value for ${field}. Fields: ${Object.keys(things[0].item ?? {}).join(", ") || "none, these are plain places"}.`); };
    for (const field of [spec.size_by, spec.color_by]) if (field) need(field);
    const sizes = spec.size_by ? scaleOf(values(spec.size_by)) : null;
    const numeric = spec.color_by && scaleOf(values(spec.color_by)).any && !values(spec.color_by).some((value) => value != null && number(value) == null);
    const colors = numeric ? scaleOf(values(spec.color_by)) : null;
    const counts = new Map();
    if (spec.color_by && !numeric) for (const value of values(spec.color_by)) counts.set(String(value ?? "not given"), (counts.get(String(value ?? "not given")) ?? 0) + 1);
    const kinds = [...counts].sort((a, b) => b[1] - a[1]).map(([name]) => name).slice(0, PALETTE.length);
    const svg = spec.svg ? cleanSvg(spec.svg) : null;
    const symbols = new Map();
    const look = (thing, order) => {
      const part = sizes && number(thing.item?.[spec.size_by]) != null ? sizes(thing.item[spec.size_by]) : null;
      const kind = kinds.length ? kinds.indexOf(String(thing.item?.[spec.color_by] ?? "not given")) : -1;
      return {
        // Area, not width, grows with the value, so twice the value looks twice as big. In steps, so symbols are shared.
        size: part == null ? size : Math.round(Math.sqrt(least ** 2 + part * (Math.max(64, size * 1.6) ** 2 - least ** 2)) / 2) * 2,
        color: colors ? (number(thing.item?.[spec.color_by]) == null ? "#9aa0a6" : rampColor(Math.round(colors(thing.item[spec.color_by]) * 20) / 20)) : kinds.length ? PALETTE[kind] ?? "#9aa0a6" : base,
        shape: kinds.length && !spec.shape ? SHAPES[kind] ?? "ring" : shape,
        text: spec.number ? String(order + 1) : "",
      };
    };
    const group = { index, type: spec.type, meaning: spec.meaning, count: things.length, rows: [] };
    for (const [order, thing] of things.entries()) {
      const one = look(thing, order);
      const mark = { drawing, item: thing.item ?? null, lon: thing.lon, lat: thing.lat, height: thing.height ?? 0, level: number(spec.height_m), ground: !thing.height, size: one.size, position: new Cesium.Cartesian3() };
      place(mark);
      const id = thing.item?.feature ? { layerId: thing.item.layer, feature: thing.item.feature } : undefined;
      if (!words) {
        const key = JSON.stringify([one.size, svg || spec.image ? 0 : one.color, one.shape, one.text, svg, spec.picture ?? 0, spec.filled !== false]);
        if (!symbols.has(key)) symbols.set(key, await symbol({ ...one, svg, picture: spec.image, filled: spec.filled !== false }));
        const image = symbols.get(key);
        if (spec.pulse && things.length <= 24) {
          const ringKey = `ring|${one.size}`;
          if (!symbols.has(ringKey)) symbols.set(ringKey, await symbol({ shape: "ring", color: "#ffffff", size: one.size }));
          const ring = drawing.billboards.add({ position: mark.position, scale: 0.675, disableDepthTestDistance: Number.POSITIVE_INFINITY, id });
          ring.setImage(`${drawing.id}|${ringKey}`, symbols.get(ringKey));
          mark.ring = ring;
          drawing.pulses.push({ ring });
        }
        mark.billboard = drawing.billboards.add({ position: mark.position, scale: 0.5, disableDepthTestDistance: Number.POSITIVE_INFINITY, id,
          color: Cesium.Color.WHITE.withAlpha(clamp(number(spec.opacity) ?? 1, 0.4, 1)) });
        mark.billboard.setImage(`${drawing.id}|${key}`, image);
        if (!group.image) group.image = image.toDataURL("image/png");
      }
      const said = fillLabel(spec.label, { number: order + 1, ...thing.item, title: thing.item?.title ?? thing.name });
      if (said && drawing.labels.length < MOST_LABELS) {
        const tall = words ? clamp(number(spec.size) ?? 16, 13, 48) : 14, font = words ? `700 ${tall}px system-ui, sans-serif` : FONT;
        meter.font = font;
        const lines = said.split("\n");
        mark.words = { width: Math.max(...lines.map((line) => meter.measureText(line).width)) + 16, height: lines.length * tall * 1.3 + 10 };
        mark.label = drawing.labels.add({ position: mark.position, text: said, font, fillColor: Cesium.Color.WHITE, style: Cesium.LabelStyle.FILL, showBackground: true, id,
          backgroundColor: Cesium.Color.fromCssColorString("#101418").withAlpha(0.9), backgroundPadding: new Cesium.Cartesian2(8, 5), disableDepthTestDistance: Number.POSITIVE_INFINITY, show: false });
      }
      if (moves(mark.item)) drawing.moving = true;
      drawing.markers.push(mark);
      if (group.rows.length < 24) group.rows.push({ text: said || mark.item?.title || thing.name || `${thing.lat.toFixed(2)}, ${thing.lon.toFixed(2)}`, number: spec.number ? order + 1 : null, lon: thing.lon, lat: thing.lat, item: mark.item });
    }
    group.scale = [spec.size_by && sizes.any ? `Size shows ${spec.size_by.replaceAll("_", " ")}, ${sizes.low} to ${sizes.high}.` : "",
      colors ? `Color shows ${spec.color_by.replaceAll("_", " ")}, from dark (${colors.low}) to light (${colors.high}).` : ""].filter(Boolean).join(" ");
    if (kinds.length) {
      group.kinds = await Promise.all(kinds.map(async (name, at) => ({ name, count: counts.get(name), image: (await symbol({ shape: spec.shape ?? SHAPES[at], color: PALETTE[at], size: 28, svg })).toDataURL("image/png") })));
      if (counts.size > kinds.length) group.scale = `${group.scale} Gray rings are the ${counts.size - kinds.length} other kinds.`.trim();
    }
    return group;
  }

  const degrees = (points) => points.map(({ lon, lat }) => Cesium.Cartesian3.fromDegrees(lon, lat));

  /** A curve that rises over the globe, highest in the middle, for flights and links between far places. */
  function arc(points) {
    const out = [];
    for (let at = 0; at < points.length - 1; at++) {
      const [a, b] = [points[at], points[at + 1]].map(({ lon, lat }) => Cesium.Cartographic.fromDegrees(lon, lat));
      const line = new Cesium.EllipsoidGeodesic(a, b), far = line.surfaceDistance, steps = clamp(Math.round(far / 50000), 16, 96);
      for (let step = out.length ? 1 : 0; step <= steps; step++) {
        const part = step / steps, spot = line.interpolateUsingFraction(part);
        out.push(Cesium.Cartesian3.fromRadians(spot.longitude, spot.latitude, Math.sin(part * Math.PI) * far * 0.18));
      }
    }
    return out;
  }

  function ground(spec, index, drawing) {
    const tone = Cesium.Color.fromCssColorString(color(spec.color, PALETTE[index % PALETTE.length]));
    const { entities } = drawing.source, width = clamp(number(spec.width) ?? 4, 2, 30);
    const fill = tone.withAlpha(clamp(number(spec.opacity) ?? (spec.filled === false ? 0 : 0.28), 0, 1));
    const group = { index, type: spec.type, meaning: spec.meaning, color: tone.toCssHexString(), count: 1, rows: [] };
    // A border in two tones shows on snow, sea and night alike.
    const edge = (positions, clampToGround = true) => {
      const material = spec.dashed ? new Cesium.PolylineDashMaterialProperty({ color: tone, gapColor: Cesium.Color.fromCssColorString("#101418").withAlpha(0.75), dashLength: 18 })
        : new Cesium.PolylineOutlineMaterialProperty({ color: tone, outlineColor: Cesium.Color.fromCssColorString("#101418"), outlineWidth: 2 });
      entities.add({ polyline: { positions, width: width + 3, clampToGround, material, arcType: Cesium.ArcType.GEODESIC } });
    };
    if (spec.type === "line" || spec.type === "arrow") {
      if (!(spec.points?.length >= 2)) throw new Error(`Mark ${index + 1} (${spec.meaning}): a ${spec.type} needs at least two points.`);
      const raised = spec.arc || spec.points.some((point) => point.height);
      const positions = spec.arc ? arc(spec.points) : raised ? spec.points.map(({ lon, lat, height = 0 }) => Cesium.Cartesian3.fromDegrees(lon, lat, height)) : degrees(spec.points);
      if (spec.type === "arrow") {
        for (const [extra, shade] of [[8, Cesium.Color.fromCssColorString("#101418")], [0, tone]]) {
          entities.add({ polyline: { positions, width: Math.max(14, width * 3) + extra, clampToGround: !raised, arcType: raised ? Cesium.ArcType.NONE : Cesium.ArcType.GEODESIC, material: new Cesium.PolylineArrowMaterialProperty(shade), zIndex: extra ? 0 : 1 } });
        }
      } else edge(positions, !raised);
      group.rows.push(...spec.points.filter((point) => point.name).map((point) => ({ text: point.name, lon: point.lon, lat: point.lat })));
    } else if (spec.type === "area") {
      const rings = spec.rings ?? (spec.points?.length >= 3 ? [[spec.points.map(({ lon, lat }) => [lon, lat])]] : null);
      if (!rings?.length) throw new Error(`Mark ${index + 1} (${spec.meaning}): an area needs a place with a border, or at least three points.`);
      for (const [outer, ...holes] of rings) {
        const line = (ring) => ring.map(([lon, lat]) => Cesium.Cartesian3.fromDegrees(lon, lat));
        if (fill.alpha) entities.add({ polygon: { hierarchy: new Cesium.PolygonHierarchy(line(outer), holes.map((hole) => new Cesium.PolygonHierarchy(line(hole)))), material: fill } });
        for (const ring of [outer, ...holes]) edge(line([...ring, ring[0]]));
      }
      group.count = 1;
    } else if (spec.type === "circle") {
      const far = number(spec.radius_km);
      if (!(far > 0 && far <= 10000)) throw new Error(`Mark ${index + 1} (${spec.meaning}): a circle needs radius_km, up to 10,000.`);
      if (!spec.things?.length) throw new Error(`Mark ${index + 1} (${spec.meaning}): a circle needs a center: a place, a result, or lat and lon.`);
      if (spec.things.length > 300) throw new Error(`Mark ${index + 1} would draw ${spec.things.length} circles; the most is 300.`);
      for (const thing of spec.things) {
        const spot = Cesium.Cartographic.fromDegrees(thing.lon, thing.lat), ring = [];
        for (let step = 0; step <= 96; step++) {
          const turn = (step * Math.PI) / 48, part = (far * 1000) / 6371008.8;
          const lat = Math.asin(Math.sin(spot.latitude) * Math.cos(part) + Math.cos(spot.latitude) * Math.sin(part) * Math.cos(turn));
          ring.push(Cesium.Cartesian3.fromRadians(spot.longitude + Math.atan2(Math.sin(turn) * Math.sin(part) * Math.cos(spot.latitude), Math.cos(part) - Math.sin(spot.latitude) * Math.sin(lat)), lat));
        }
        if (fill.alpha) entities.add({ polygon: { hierarchy: ring.slice(0, -1), material: fill } });
        edge(ring);
        group.rows.push({ text: thing.item?.title ?? thing.name ?? `${thing.lat.toFixed(2)}, ${thing.lon.toFixed(2)}`, lon: thing.lon, lat: thing.lat });
      }
      group.count = spec.things.length;
      group.scale = `Radius ${far.toLocaleString("en-US")} km.`;
    } else if (spec.type === "column") {
      if (!spec.things?.length) throw new Error(`Mark ${index + 1} (${spec.meaning}): a column needs a place to stand: a result, a place, or lat and lon.`);
      if (spec.things.length > 1000) throw new Error(`Mark ${index + 1} would draw ${spec.things.length} columns; the most is 1,000.`);
      const field = spec.height_by, scale = field ? scaleOf([0, ...spec.things.map((thing) => thing.item?.[field])]) : null;
      if (field && !spec.things.some((thing) => number(thing.item?.[field]) != null)) throw new Error(`No row has a number for ${field}.`);
      const shades = spec.color_by ? scaleOf(spec.things.map((thing) => thing.item?.[spec.color_by])) : null;
      // The tallest is about a third of the way across what the columns cover, so they can be compared at one glance.
      const box = Cesium.Rectangle.fromCartographicArray(spec.things.map((thing) => Cesium.Cartographic.fromDegrees(thing.lon, thing.lat)));
      const across = Cesium.Cartesian3.distance(Cesium.Cartesian3.fromRadians(box.west, box.south), Cesium.Cartesian3.fromRadians(box.east, box.north));
      const tall = number(spec.height_m) ?? clamp(across * 0.35, 20000, 1.5e6), thick = number(spec.radius_km) ?? clamp(tall / 25000, 0.5, 60);
      for (const thing of spec.things) {
        const value = field ? number(thing.item?.[field]) : null;
        if (field && value == null) continue;
        const length = Math.max(tall * 0.01, field ? scale(value) * tall : tall);
        const shade = shades?.any && number(thing.item?.[spec.color_by]) != null ? Cesium.Color.fromCssColorString(rampColor(shades(thing.item[spec.color_by]))) : tone;
        entities.add({ position: Cesium.Cartesian3.fromDegrees(thing.lon, thing.lat, length / 2), cylinder: { length, topRadius: thick * 1000, bottomRadius: thick * 1000, material: shade.withAlpha(clamp(number(spec.opacity) ?? 0.92, 0.3, 1)), outline: true, outlineColor: Cesium.Color.fromCssColorString("#101418"), numberOfVerticalLines: 6 } });
        if (group.rows.length < 24) group.rows.push({ text: `${thing.item?.title ?? thing.name ?? "Here"}${value == null ? "" : `: ${value.toLocaleString("en-US")}`}`, lon: thing.lon, lat: thing.lat, item: thing.item });
      }
      group.count = spec.things.length;
      group.scale = field ? `Height shows ${field.replaceAll("_", " ")}; the tallest is ${scale.high.toLocaleString("en-US")}.` : "";
    } else if (spec.type === "image") {
      const [w, s, e, n] = spec.bbox ?? [];
      if (![w, s, e, n].every(Number.isFinite) || s >= n || w === e) throw new Error(`Mark ${index + 1} (${spec.meaning}): an image needs bbox as west, south, east, north.`);
      const source = spec.image ?? (spec.svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleanSvg(spec.svg))}` : null);
      if (!source) throw new Error(`Mark ${index + 1} (${spec.meaning}): an image needs svg, or a picture made by run_code.`);
      entities.add({ rectangle: { coordinates: Cesium.Rectangle.fromDegrees(w, s, e, n), material: new Cesium.ImageMaterialProperty({ image: source, transparent: true, color: Cesium.Color.WHITE.withAlpha(clamp(number(spec.opacity) ?? 0.85, 0.1, 1)) }) } });
      group.image = source;
    }
    return group;
  }

  /** Where the middle of a ground mark is, so its label has a place to stand. */
  function middle(spec) {
    if (spec.things?.length) return spec.things[0];
    if (spec.center) return spec.center;
    if (spec.bbox) return { lon: (spec.bbox[0] + spec.bbox[2]) / 2, lat: (spec.bbox[1] + spec.bbox[3]) / 2 };
    const points = spec.points ?? [];
    if (!points.length) return null;
    if (spec.type === "area") return { lon: points.reduce((sum, one) => sum + one.lon, 0) / points.length, lat: points.reduce((sum, one) => sum + one.lat, 0) / points.length };
    if (points.length === 2) {
      const [a, b] = points.map(({ lon, lat }) => Cesium.Cartographic.fromDegrees(lon, lat));
      const line = new Cesium.EllipsoidGeodesic(a, b), spot = line.interpolateUsingFraction(0.5);
      return { lon: Cesium.Math.toDegrees(spot.longitude), lat: Cesium.Math.toDegrees(spot.latitude), height: spec.arc ? line.surfaceDistance * 0.18 : 0 };
    }
    return points[Math.floor(points.length / 2)];
  }

  function discard(drawing) {
    scene.primitives.remove(drawing.billboards);
    scene.primitives.remove(drawing.labels);
    viewer.dataSources.remove(drawing.source, true);
    earth.governor?.release(drawing);
    scene.requestRender();
  }

  /**
   * Draw a set of marks as one drawing. All of it or none: a mark that cannot be drawn leaves nothing behind.
   * Each mark's places are already worked out: `things` ({ lon, lat, height?, name?, item? }), `points`, `rings`, `bbox`.
   */
  async function draw(title, specs, { signal, id = null } = {}) {
    const drawing = { id: id ?? `d${++serial}`, title: String(title || "Drawing").slice(0, 120), markers: [], pulses: [], moving: false, groups: [],
      billboards: new Cesium.BillboardCollection({ scene }), labels: new Cesium.LabelCollection({ scene }), source: new Cesium.CustomDataSource("MCP client drawing") };
    try {
      for (const [index, spec] of specs.entries()) {
        signal?.throwIfAborted();
        if (spec.type === "marker" || spec.type === "text") {
          if (spec.type === "text" && !spec.label) throw new Error(`Mark ${index + 1}: a text mark needs its words in label.`);
          drawing.groups.push(await markers(spec, index, drawing));
          continue;
        }
        const group = ground(spec, index, drawing);
        drawing.groups.push(group);
        if (!spec.label) continue;
        const things = spec.type === "column" || spec.type === "circle" ? spec.things : [middle(spec)].filter(Boolean);
        if (things.length) await markers({ type: "text", label: spec.label, meaning: spec.meaning, things: things.slice(0, 60), size: 14 }, index, drawing);
      }
      signal?.throwIfAborted();
      await viewer.dataSources.add(drawing.source);
    } catch (error) {
      drawing.billboards.destroy();
      drawing.labels.destroy();
      viewer.dataSources.remove(drawing.source, true);
      throw error;
    }
    scene.primitives.add(drawing.billboards);
    scene.primitives.add(drawing.labels);
    drawings.set(drawing.id, drawing);
    drawing.started = performance.now();
    if (calm()) { for (const { ring } of drawing.pulses) ring.scale = 0.675; drawing.pulses = []; }
    if (drawing.pulses.length) earth.governor?.hold(drawing, 30);
    else if (drawing.moving) earth.governor?.hold(drawing, 4);
    dirty = true;
    refresh();
    scene.requestRender();
    onChange({ added: drawing });
    return drawing;
  }

  function remove(id) {
    const drawing = drawings.get(id);
    if (!drawing) return false;
    drawings.delete(id);
    discard(drawing);
    onChange({ removed: drawing });
    return true;
  }

  return {
    draw, remove, refresh,
    has: (id) => drawings.has(id),
    get: (id) => drawings.get(id) ?? null,
    /** Put back one that was taken off, for undo. */
    restore(drawing) {
      if (drawings.has(drawing.id)) return false;
      return draw(drawing.title, drawing.specs, { id: drawing.id }).then((made) => Object.assign(made, { specs: drawing.specs }));
    },
    list: () => [...drawings.values()].map((drawing) => ({ id: drawing.id, title: drawing.title, marks: drawing.groups.reduce((sum, group) => sum + group.count, 0) })),
    /** How many of a drawing's markers the person can see now. */
    inView: (drawing) => drawing.markers.filter((mark) => mark.onScreen).length,
    clear() { const all = [...drawings.keys()]; all.forEach(remove); return all.length; },
    get size() { return drawings.size; },
  };
}
