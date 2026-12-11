// Map symbols drawn on canvases once and reused by every billboard (Cesium caches by id).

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

/** A small pin with a letter, for marked places and Director notes. */
export function pin(letter, color = "#ffcf6b", size = 30) {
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
