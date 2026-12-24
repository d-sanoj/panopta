// Map symbols drawn on canvases once and reused by every billboard (Cesium caches by id).

import { ACCENT } from "./palette.js";

const cache = new Map();
const RATIO = 2;

function canvas(size) {
  const node = document.createElement("canvas");
  node.width = node.height = size * RATIO;
  const context = node.getContext("2d");
  context.scale(RATIO, RATIO);
  return [node, context];
}

// Cesium keys its texture atlas by an image's URL or `src`; a canvas has neither, so without a stable
// `src` every billboard would pack its own copy of the icon (thousands for aircraft or ships).
function remember(key, draw) {
  if (!cache.has(key)) {
    const node = draw();
    node.src = `panopta-icon:${key}`;
    cache.set(key, node);
  }
  return cache.get(key);
}

/** A glowing dot with a dark rim. */
export function dot(color, size = 14) {
  return remember(`dot|${color}|${size}`, () => {
    const [node, g] = canvas(size);
    const r = size / 2;
    const glow = g.createRadialGradient(r, r, 0, r, r, r);
    glow.addColorStop(0, `${color}ff`);
    glow.addColorStop(0.45, `${color}ee`);
    glow.addColorStop(0.62, `${color}55`);
    glow.addColorStop(1, `${color}00`);
    g.fillStyle = glow;
    g.fillRect(0, 0, size, size);
    g.beginPath();
    g.arc(r, r, r * 0.34, 0, Math.PI * 2);
    g.fillStyle = "#ffffff";
    g.globalAlpha = 0.85;
    g.fill();
    return node;
  });
}

/** Top view of a helicopter pointing up: a body and tail boom under a faint rotor disc and two blades. */
export function helicopter(color, size = 26) {
  return remember(`helicopter|${color}|${size}`, () => {
    const [node, g] = canvas(size);
    g.translate(size / 2, size / 2);
    g.scale(size / 32, size / 32);
    g.beginPath();
    g.arc(0, -2, 13.5, 0, Math.PI * 2);
    g.fillStyle = `${color}26`;
    g.fill();
    g.lineWidth = 0.8;
    g.strokeStyle = `${color}88`;
    g.stroke();
    g.beginPath();
    g.ellipse(0, -2, 4.2, 6.5, 0, 0, Math.PI * 2);   // cabin
    g.rect(-1, 3, 2, 11);                             // tail boom
    g.rect(-4, 12, 8, 1.8);                           // tail plane
    g.shadowColor = color;
    g.shadowBlur = 6;
    g.fillStyle = color;
    g.fill();
    g.shadowBlur = 0;
    g.lineWidth = 1.1;
    g.strokeStyle = "#04121a";
    g.stroke();
    g.beginPath();                                    // main rotor blades
    g.moveTo(-12, -11); g.lineTo(12, 7);
    g.moveTo(12, -11); g.lineTo(-12, 7);
    g.lineWidth = 1.6;
    g.strokeStyle = color;
    g.stroke();
    return node;
  });
}

/** Top view of an airliner pointing up (north before rotation). */
export function plane(color, size = 26) {
  return remember(`plane|${color}|${size}`, () => {
    const [node, g] = canvas(size);
    g.translate(size / 2, size / 2);
    g.scale(size / 32, size / 32);
    g.beginPath();
    g.moveTo(0, -15);
    g.bezierCurveTo(1.6, -14, 1.8, -10, 1.8, -6);
    g.lineTo(14, 2);
    g.lineTo(14, 4.5);
    g.lineTo(1.8, 0.5);
    g.lineTo(1.4, 9);
    g.lineTo(5.2, 12.4);
    g.lineTo(5.2, 14.4);
    g.lineTo(0, 12.8);
    g.lineTo(-5.2, 14.4);
    g.lineTo(-5.2, 12.4);
    g.lineTo(-1.4, 9);
    g.lineTo(-1.8, 0.5);
    g.lineTo(-14, 4.5);
    g.lineTo(-14, 2);
    g.lineTo(-1.8, -6);
    g.bezierCurveTo(-1.8, -10, -1.6, -14, 0, -15);
    g.closePath();
    g.shadowColor = color;
    g.shadowBlur = 6;
    g.fillStyle = color;
    g.fill();
    g.shadowBlur = 0;
    g.lineWidth = 1.1;
    g.strokeStyle = "#04121a";
    g.stroke();
    return node;
  });
}

/** A chevron for ships, trains and other things with a course. */
export function arrow(color, size = 18) {
  return remember(`arrow|${color}|${size}`, () => {
    const [node, g] = canvas(size);
    g.translate(size / 2, size / 2);
    g.scale(size / 20, size / 20);
    g.beginPath();
    g.moveTo(0, -8.5);
    g.lineTo(6, 7);
    g.lineTo(0, 3.6);
    g.lineTo(-6, 7);
    g.closePath();
    g.shadowColor = color;
    g.shadowBlur = 5;
    g.fillStyle = color;
    g.fill();
    g.shadowBlur = 0;
    g.lineWidth = 1.2;
    g.strokeStyle = "#04121a";
    g.stroke();
    return node;
  });
}

/** A slim arrowhead pointing up, for the direction of travel along an orbit; it keeps one small size on
 * screen at every zoom, where an arrow drawn into the scene grew huge up close. */
export function travelMark(color, size = 10) {
  return remember(`travel|${color}|${size}`, () => {
    const [node, g] = canvas(size);
    g.translate(size / 2, size / 2);
    g.scale(size / 10, size / 10);
    g.beginPath();
    g.moveTo(0, -4.6);
    g.lineTo(3.4, 4.2);
    g.lineTo(0, 2.2);
    g.lineTo(-3.4, 4.2);
    g.closePath();
    g.fillStyle = color;
    g.fill();
    return node;
  });
}

/** A camera pin: rounded square with a lens, red ring when it streams live video. */
export function camera(color, live = false, size = 22) {
  return remember(`camera|${color}|${live}|${size}`, () => {
    const [node, g] = canvas(size);
    const s = size;
    g.shadowColor = "#000a";
    g.shadowBlur = 4;
    g.fillStyle = "#07131d";
    g.strokeStyle = live ? "#ff4d6d" : color;
    g.lineWidth = 2;
    const r = 5;
    g.beginPath();
    g.roundRect(2, 3, s - 4, s - 6, r);
    g.fill();
    g.shadowBlur = 0;
    g.stroke();
    g.beginPath();
    g.arc(s / 2, s / 2, s * 0.2, 0, Math.PI * 2);
    g.fillStyle = live ? "#ff4d6d" : color;
    g.fill();
    g.beginPath();
    g.arc(s / 2, s / 2, s * 0.09, 0, Math.PI * 2);
    g.fillStyle = "#07131d";
    g.fill();
    return node;
  });
}

/** A ringed satellite glint. */
export function satellite(color, size = 12) {
  return remember(`sat|${color}|${size}`, () => {
    const [node, g] = canvas(size);
    const r = size / 2;
    g.fillStyle = color;
    g.shadowColor = color;
    g.shadowBlur = 5;
    g.fillRect(r - 1.6, r - 1.6, 3.2, 3.2);
    g.shadowBlur = 0;
    g.fillStyle = `${color}aa`;
    g.fillRect(r - 5, r - 0.8, 2.6, 1.6);
    g.fillRect(r + 2.4, r - 0.8, 2.6, 1.6);
    return node;
  });
}

/** A ring used to mark the selected object. */
export function ring(color = "#ffffff", size = 44) {
  return remember(`ring|${color}|${size}`, () => {
    const [node, g] = canvas(size);
    const r = size / 2;
    g.lineWidth = 2;
    g.strokeStyle = color;
    g.shadowColor = color;
    g.shadowBlur = 8;
    g.beginPath();
    g.arc(r, r, r - 5, 0, Math.PI * 2);
    g.stroke();
    // Corner ticks, like a targeting reticle.
    g.shadowBlur = 0;
    for (let k = 0; k < 4; k++) {
      g.save();
      g.translate(r, r);
      g.rotate((k * Math.PI) / 2);
      g.beginPath();
      g.moveTo(0, -(r - 1));
      g.lineTo(0, -(r - 9));
      g.stroke();
      g.restore();
    }
    return node;
  });
}

/**
 * What marks the selected object: a ring in the logo's yellow with a dark edge, so it reads on any map. `alone` puts a
 * point in it, for something that has no symbol of its own on the map now (inside a cluster or a heat map).
 */
export function selection(alone = false) {
  return remember(`selection|${alone}`, () => {
    const [node, g] = canvas(SELECTION);
    const middle = SELECTION / 2, round = (radius) => { g.beginPath(); g.arc(middle, middle, radius, 0, Math.PI * 2); };
    round(middle - 4);
    g.lineWidth = 5; g.strokeStyle = "rgba(3, 8, 13, 0.55)"; g.stroke();
    g.lineWidth = 2.4; g.strokeStyle = ACCENT; g.stroke();
    if (alone) {
      round(5.5); g.fillStyle = "rgba(3, 8, 13, 0.7)"; g.fill();
      round(4); g.fillStyle = ACCENT; g.fill();
    }
    return node;
  });
}
export const SELECTION = 40; // pixels across

/** A small pin with a letter, for marked places. */
export function pin(letter, color = ACCENT, size = 30) {
  return remember(`pin|${letter}|${color}|${size}`, () => {
    const [node, g] = canvas(size);
    const r = size * 0.36;
    g.shadowColor = "#000b";
    g.shadowBlur = 5;
    g.beginPath();
    g.arc(size / 2, r + 1, r, Math.PI, 0);
    g.lineTo(size / 2, size - 1);
    g.closePath();
    g.fillStyle = color;
    g.fill();
    g.shadowBlur = 0;
    g.fillStyle = "#07131d";
    g.font = `700 ${Math.round(size * 0.38)}px system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(letter, size / 2, r + 1);
    return node;
  });
}

// --- Minimal icons -------------------------------------------------------------------------------
// The shapes come from minimal-glyphs.json ({ name: [viewBox size, path, path, ...] }), loaded once when
// the first point layer draws. Until then the layers keep their dots, so nothing waits on the file.
let glyphData = null;
const glyphPaths = new Map();
const HALO = "#04121a";

export function setGlyphs(data) { glyphData = data && typeof data === "object" ? data : null; }
export const hasGlyphs = () => glyphData !== null;
export const glyphNames = () => (glyphData ? Object.keys(glyphData) : []);

function pathsOf(name) {
  let entry = glyphPaths.get(name);
  if (!entry) {
    const raw = glyphData?.[name] ?? glyphData?.globe;
    if (!raw) return null;
    entry = [raw[0], raw.slice(1).map((d) => new Path2D(d))];
    glyphPaths.set(name, entry);
  }
  return entry;
}

/** Draws a Minimal icon so its box is `size` pixels wide, centred on (cx, cy), with a dark halo. */
export function drawGlyph(g, name, color, cx, cy, size) {
  const entry = pathsOf(name);
  if (!entry) return false;
  const [box, paths] = entry;
  // The shape fills 26 of the 32 units so the halo is never clipped by the canvas edge.
  const k = (size * 26) / 32 / box;
  g.save();
  g.translate(cx - (size * 13) / 32, cy - (size * 13) / 32);
  g.scale(k, k);
  g.lineJoin = "round";
  g.lineWidth = (3.2 * box) / 24;
  g.strokeStyle = HALO;
  for (const path of paths) g.stroke(path);
  g.fillStyle = color;
  for (const path of paths) g.fill(path);
  g.restore();
  return true;
}

/** A Minimal icon as a billboard image, or the plain dot while the shapes are still loading. */
export function glyph(name, color, size = 22) {
  if (!glyphData) return dot(color, Math.round(size * 0.75));
  return remember(`glyph|${name}|${color}|${size}`, () => {
    const [node, g] = canvas(size);
    drawGlyph(g, name, color, size / 2, size / 2, size);
    return node;
  });
}

/** An SVG of a Minimal icon for the sidebar, or null before the shapes load. */
export function glyphSvg(name, color, size = 20) {
  const raw = glyphData?.[name] ?? glyphData?.globe;
  if (!raw) return null;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${raw[0]} ${raw[0]}`);
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", color);
  for (const d of raw.slice(1)) {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

/** A thin circle for the ring and pulse styles; scaled per marker, so one image serves them all. */
export function halo(color, size = 40) {
  return remember(`halo|${color}|${size}`, () => {
    const [node, g] = canvas(size);
    g.lineWidth = 2;
    g.strokeStyle = color;
    g.beginPath();
    g.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
    g.stroke();
    g.globalAlpha = 0.16;
    g.fillStyle = color;
    g.fill();
    return node;
  });
}

/** The width of a disc picture for each unit of its body, which leaves room for the glow. */
export const DISC_SPAN = 128 / 92;

/**
 * The disc every bubble and cluster is drawn with, in white so it can be tinted: a soft glow outside,
 * a lighter rim and a slightly translucent body.
 */
export function drawDisc(g, size) {
  const c = size / 2, body = c / DISC_SPAN, unit = size / 128;
  const glow = g.createRadialGradient(c, c, body - 6 * unit, c, c, c);
  glow.addColorStop(0, "rgba(255,255,255,0.42)");
  glow.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, size, size);
  g.globalCompositeOperation = "destination-out";
  g.beginPath(); g.arc(c, c, body, 0, Math.PI * 2); g.fill();
  g.globalCompositeOperation = "source-over";
  g.fillStyle = "rgba(214,214,214,0.82)";
  g.beginPath(); g.arc(c, c, body, 0, Math.PI * 2); g.fill();
  g.lineWidth = 3 * unit;
  g.strokeStyle = "rgba(255,255,255,0.95)";
  g.beginPath(); g.arc(c, c, body - 1.5 * unit, 0, Math.PI * 2); g.stroke();
}

/** A short text on its own, `size` pixels high, for the number on a bubble. */
export function caption(text, color, size) {
  return remember(`caption|${text}|${color}|${size}`, () => {
    const font = `650 ${size}px Avenir Next, system-ui, sans-serif`;
    const node = document.createElement("canvas"), g = node.getContext("2d");
    g.font = font;
    node.width = (Math.ceil(g.measureText(text).width) + 2) * RATIO; // this clears the context's settings
    node.height = Math.ceil(size * 1.4) * RATIO;
    g.scale(RATIO, RATIO);
    g.font = font;
    g.fillStyle = color;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(text, node.width / RATIO / 2, node.height / RATIO / 2 + 0.5);
    return node;
  });
}

/** A numbered cluster `size` pixels across (its glow reaches a little further), in one colour. */
export function bubble(text, color, size = 30) {
  return remember(`bubble|${text}|${color}|${size}`, () => {
    const full = Math.round(size * DISC_SPAN), c = full / 2;
    const [node, g] = canvas(full);
    drawDisc(g, full);
    // Multiply tints the white disc but also fills the empty corners: the second disc cuts them away.
    const [mask, m] = canvas(full);
    drawDisc(m, full);
    g.globalCompositeOperation = "multiply";
    g.fillStyle = color;
    g.fillRect(0, 0, full, full);
    g.globalCompositeOperation = "destination-in";
    g.drawImage(mask, 0, 0, full, full);
    g.globalCompositeOperation = "source-over";
    const [red, green, blue] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
    g.fillStyle = 0.299 * red + 0.587 * green + 0.114 * blue > 140 ? "#060e18" : "#ffffff";
    g.font = `650 ${Math.round(size * (text.length > 3 ? 0.32 : 0.4))}px Avenir Next, system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(text, c, c + 0.5);
    return node;
  });
}
