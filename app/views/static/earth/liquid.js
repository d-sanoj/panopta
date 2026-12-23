// The liquid between the MCP pill and what drops out of it: one outline, worked out anew for every frame. Three bodies
// (the pill, the drop, and the neck that joins them) are blended the way surface tension blends real ones, so there is
// never a corner or a straight edge where they meet. Springs move them. It is drawn as a shape and not blurred into one,
// so it is sharp on any screen. liquid-worker.js runs it on a thread of its own, where a busy globe cannot hold it up.

const PILL = 42;       // the pill's height, in CSS pixels
const DROP = 22;       // half the open drop's height
const INSIDE = 21;     // where the drop waits, hidden in the pill
const SEED = 9;       // half its size there
const CELL = 2;        // how finely the outline is followed
const STEP = 1 / 480;  // how finely time is
export const SIZE = { width: 640, height: 150, top: 12 }; // the canvas; the pill's centre is at half its width

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const mix = (from, to, part) => from + (to - from) * part;
const ease = (value, from, to) => { const x = clamp((value - from) / (to - from), 0, 1); return x * x * (3 - 2 * x); };

/** Two distances joined with a round fillet about `k` wide where the bodies come near each other. */
function join(a, b, k) {
  const near = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - near * near * k / 4;
}

/** How far (x, y) is outside a bar with round ends. */
function bar(x, y, left, right, top, bottom) {
  const radius = Math.min(right - left, bottom - top) / 2;
  const dx = Math.max(left + radius - x, 0, x - right + radius), dy = Math.max(top + radius - y, 0, y - bottom + radius);
  return Math.hypot(dx, dy) - radius;
}

/** The moving parts. x is measured from the pill's centre, y from its top. `reach` is how far the open drop goes left and right. */
export function createBody({ width = 86, left = 96, right = 96, gap = 14 } = {}) {
  const part = (at) => ({ at, speed: 0 });
  return {
    width, reach: { left, right }, rest: PILL + gap + DROP, open: false,
    y: part(INSIDE), left: part(SEED), right: part(SEED), half: part(SEED), neck: part(SEED - 2), swell: part(0),
  };
}

function pull(part, target, pace, damping, dt) {
  part.speed += (pace * pace * (target - part.at) - 2 * damping * pace * part.speed) * dt;
  part.at += part.speed * dt;
}

/** Moves the body on by `seconds`. Returns whether anything is still moving. */
export function advance(body, seconds) {
  const { y, left, right, half, neck, swell, reach, rest } = body;
  for (let steps = Math.round(clamp(seconds, 0, 0.05) / STEP); steps > 0; steps--) {
    const fallen = (y.at - INSIDE) / (rest - INSIDE);
    const spread = (left.at + right.at - 2 * SEED) / (reach.left + reach.right - 2 * SEED);
    if (body.open) {
      // It falls first and spreads once it hangs free; the neck thins as it is stretched.
      const wide = ease(fallen, 0.5, 0.95), round = mix(SEED, 18, ease(fallen, 0, 0.45)), quick = mix(42, 19, ease(fallen, 0.45, 0.8));
      pull(y, rest, 15, 0.62, STEP);
      pull(left, mix(round, reach.left, wide), quick, 0.7, STEP);
      pull(right, mix(round, reach.right, wide), quick, 0.7, STEP);
      pull(half, mix(round, DROP, wide), quick, 0.7, STEP);
      pull(neck, mix(SEED - 2, 4.5, ease(fallen, 0.3, 0.9)), 16, 1, STEP);
    } else {
      // It gathers under the neck, and the narrower it is the harder the pill draws it in.
      const gathered = 1 - ease(spread, 0.04, 0.62);
      const size = mix(17, SEED, ease(rest - y.at, 14, rest - INSIDE));
      pull(left, size, 20, 0.92, STEP);
      pull(right, size, 20, 0.92, STEP);
      pull(half, mix(DROP - 2, size, gathered), 20, 0.9, STEP);
      pull(y, mix(rest, INSIDE, gathered), 17, 0.85, STEP);
      pull(neck, mix(6, SEED - 2, gathered), 18, 1, STEP);
      // The pill swallows it, and swells a little for a moment.
      if (y.at < PILL && y.speed < 0) swell.speed += -y.speed * 0.5 * STEP * 10;
    }
    pull(swell, 0, 24, 0.55, STEP);
  }
  const parts = [y, left, right, half, neck, swell];
  const still = parts.every((one) => Math.abs(one.speed) < 1.5) && (body.open
    ? Math.abs(y.at - rest) < 0.05 && Math.abs(left.at - reach.left) < 0.05 && Math.abs(right.at - reach.right) < 0.05
    : y.at < INSIDE + 1);
  if (still) settle(body);
  return !still;
}

/** Puts everything where it comes to rest. */
export function settle(body) {
  const { open, reach, rest } = body;
  const to = open ? { y: rest, left: reach.left, right: reach.right, half: DROP, neck: 4.5 } : { y: INSIDE, left: SEED, right: SEED, half: SEED, neck: SEED - 2 };
  for (const [name, at] of Object.entries({ ...to, swell: 0 })) Object.assign(body[name], { at, speed: 0 });
}

/** A small bob of the open drop, which keeps its size. */
export function nudge(body) {
  body.y.speed += 55;
}

/** How far a point is outside the liquid. */
function distance(body) {
  // Moving draws it long and thin; landing flattens it.
  const pace = body.open ? body.y.speed : Math.abs(body.y.speed);
  const stretch = clamp(Math.sign(pace) * Math.max(0, Math.abs(pace) - 60) * 0.008, -4, 4); // the small bob of nudge() does not
  const y = body.y.at, half = Math.max(6, body.half.at + stretch), thin = stretch * 0.5;
  const left = -Math.max(6, body.left.at - thin), right = Math.max(6, body.right.at - thin);
  const swell = Math.max(0, body.swell.at), wide = body.width / 2 + swell * 1.4;
  const from = Math.min(PILL - 4, y), to = Math.max(from, y - half + 4); // the neck's ends lie just inside the pill and the drop
  const gap = Math.max(0, y - half - PILL);
  const touching = clamp(Math.min(22 - gap, 22 + y + half - PILL), 1, 22), soft = clamp(gap + 2, 14, 24), neck = Math.max(2, body.neck.at);
  return (px, py) => {
    const pill = bar(px, py, -wide, wide, -swell * 0.5, PILL + swell);
    const drop = bar(px, py, left, right, y - half, y + half);
    const stem = Math.hypot(px, Math.max(from - py, 0, py - to)) - neck;
    return join(join(pill, drop, touching), stem, soft);
  };
}

/** The outline as closed loops of [x, y, x, y, ...], found by walking a fine grid for where the distance is zero. */
export function outline(body) {
  const far = distance(body);
  const x0 = -Math.max(body.width / 2, body.left.at) - 14, x1 = Math.max(body.width / 2, body.right.at) + 14;
  const y0 = -8, y1 = Math.max(PILL, body.y.at + body.half.at) + 16;
  const columns = Math.ceil((x1 - x0) / CELL) + 1, rows = Math.ceil((y1 - y0) / CELL) + 1;
  const field = new Float64Array(columns * rows);
  for (let row = 0, at = 0; row < rows; row++) for (let column = 0; column < columns; column++) field[at++] = far(x0 + column * CELL, y0 + row * CELL);
  // Each crossing lies on a grid edge, which two cells share: that is what links one cell's piece to the next.
  const next = new Map(), points = new Map();
  const cross = (a, b) => {
    const key = a * 2 + (b - a === 1 ? 0 : 1);
    if (!points.has(key)) {
      const part = field[a] / (field[a] - field[b]), column = a % columns, row = (a - column) / columns;
      points.set(key, b - a === 1 ? [x0 + (column + part) * CELL, y0 + row * CELL] : [x0 + column * CELL, y0 + (row + part) * CELL]);
    }
    return key;
  };
  for (let row = 0; row < rows - 1; row++) for (let column = 0; column < columns - 1; column++) {
    const a = row * columns + column, b = a + 1, d = a + columns, c = d + 1;
    const kind = (field[a] < 0 ? 1 : 0) | (field[b] < 0 ? 2 : 0) | (field[c] < 0 ? 4 : 0) | (field[d] < 0 ? 8 : 0);
    if (kind === 0 || kind === 15) continue;
    const top = () => cross(a, b), side = () => cross(b, c), foot = () => cross(d, c), edge = () => cross(a, d);
    // The liquid is always on the same hand, so the pieces run head to tail.
    const link = (from, to) => next.set(from(), to());
    if (kind === 1) link(edge, top); else if (kind === 2) link(top, side); else if (kind === 3) link(edge, side);
    else if (kind === 4) link(side, foot); else if (kind === 6) link(top, foot); else if (kind === 7) link(edge, foot);
    else if (kind === 8) link(foot, edge); else if (kind === 9) link(foot, top); else if (kind === 11) link(foot, side);
    else if (kind === 12) link(side, edge); else if (kind === 13) link(side, top); else if (kind === 14) link(top, edge);
    else if (kind === 5) { link(edge, top); link(side, foot); } else { link(top, side); link(foot, edge); }
  }
  const loops = [];
  while (next.size) {
    const loop = [];
    for (let key = next.keys().next().value; next.has(key);) { const to = next.get(key); next.delete(key); loop.push(...points.get(key)); key = to; }
    loops.push(loop);
  }
  return loops;
}

/** The outline as an SVG path on the canvas, for cutting the frost to the same shape. */
export function outlinePath(loops) {
  const at = (value, move) => Math.round((value + move) * 10) / 10;
  return loops.map((loop) => {
    let path = "";
    for (let i = 0; i < loop.length; i += 2) path += `${i ? "L" : "M"}${at(loop[i], SIZE.width / 2)} ${at(loop[i + 1], SIZE.top)}`;
    return `${path}Z`;
  }).join("");
}

/** Draws the glass on a canvas, and keeps drawing while it moves. `report` is told the outline of every frame, and null
 *  once the drop is back in the pill, which then looks after itself. Returns the function that tells it what to do. */
export function runLiquid(canvas, report = () => {}, frame = (run) => requestAnimationFrame(run)) {
  const pen = canvas.getContext("2d");
  const body = createBody();
  let ratio = 0, tint = "#0000", running = false, last = 0;

  const white = (part) => `rgba(255, 255, 255, ${part.toFixed(3)})`;
  /** The slanting shine of the other pills (--sheen in sidebar.css). */
  function shine(x, y, width, height, much) {
    const reach = (width + height) / 4, cx = x + width / 2, cy = y + height / 2;
    const light = pen.createLinearGradient(cx - reach, cy - reach, cx + reach, cy + reach);
    for (const [at, part] of [[0, 0.17], [0.38, 0.04], [0.55, 0], [1, 0.063]]) light.addColorStop(at, white(part * much));
    return light;
  }

  function wipe() {
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, canvas.width, canvas.height);
  }

  function draw() {
    wipe();
    const loops = outline(body), shape = new Path2D();
    for (const loop of loops) {
      for (let at = 0; at < loop.length; at += 2) shape.lineTo(loop[at], loop[at + 1]);
      shape.closePath();
    }
    report(outlinePath(loops));
    const low = Math.max(PILL, body.y.at + body.half.at), out = ease(low, PILL, PILL + 40); // how much of the drop is out
    const left = -Math.max(body.width / 2, body.left.at) - 14, width = Math.max(body.width / 2, body.right.at) + 14 - left;
    pen.setTransform(ratio, 0, 0, ratio, SIZE.width / 2 * ratio, SIZE.top * ratio);
    pen.save();
    pen.clip(shape);
    pen.fillStyle = tint;
    pen.fillRect(left, -10, width, low + 26);
    pen.fillStyle = shine(-body.width / 2, 0, body.width, PILL, 1);
    pen.fillRect(left, -10, width, PILL + 10);
    if (low > PILL) {
      pen.fillStyle = shine(-body.left.at, PILL, body.left.at + body.right.at, low - PILL, out);
      pen.fillRect(left, PILL, width, low - PILL + 16);
    }
    // Light gathers towards the edge, and catches on the edge itself. Closed, it looks as the pill's own style does.
    pen.lineJoin = "round";
    pen.strokeStyle = white(mix(0.004, 0.012, out));
    for (let wide = 3; wide <= 27; wide += 2) { pen.lineWidth = wide; pen.stroke(shape); }
    const rim = pen.createLinearGradient(0, 0, 0, low);
    rim.addColorStop(0, white(0.5));
    rim.addColorStop(Math.min(0.3, 14 / low), white(mix(0.22, 0.3, out)));
    rim.addColorStop(clamp((PILL + 14) / low, 0.4, 0.9), white(mix(0.22, 0.36, out)));
    rim.addColorStop(1, white(mix(0.24, 0.27, out)));
    pen.strokeStyle = rim;
    pen.lineWidth = 2.4;
    pen.stroke(shape);
    pen.restore();
  }

  /** The pill shows its own glass before this one goes, so there is never a moment without any. */
  function rest() {
    report(null);
    setTimeout(() => { if (!running && !body.open) wipe(); }, 40);
  }

  function run(now) {
    const moving = advance(body, last ? (now - last) / 1000 : 1 / 60);
    last = now;
    draw();
    running = moving;
    if (moving) frame(run); else if (!body.open) rest();
  }

  return ({ open, width, left, right, paint, density, still, bump }) => {
    if (density && density !== ratio) {
      ratio = density;
      canvas.width = Math.round(SIZE.width * ratio);
      canvas.height = Math.round(SIZE.height * ratio);
    }
    if (paint) tint = paint;
    if (width) body.width = width;
    if (left) body.reach = { left, right };
    if (open !== undefined) body.open = open;
    if (bump && !still) nudge(body);
    if (still) { settle(body); draw(); if (!body.open) rest(); return; }
    if (!running) { running = true; last = 0; frame(run); }
  };
}

/** Makes the glass round `pill`, which is its parent, liquid, and returns how to move it. The canvas is handed to a worker where the browser can do that. */
export function createLiquid(pill) {
  const home = pill.parentElement;
  const calm = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
  let tell = null, frost = null;

  // The canvas draws the light on the glass. What is behind the glass can only be blurred by an element, cut to the same outline.
  function shape(path) {
    if (!frost) {
      frost = document.createElement("div");
      frost.className = "connect-frost";
      home.prepend(frost);
    }
    if (path) frost.style.clipPath = `path("${path}")`;
    home.classList.toggle("is-liquid", path !== null);
  }

  function lay() {
    const canvas = document.createElement("canvas");
    canvas.className = "connect-liquid";
    canvas.setAttribute("aria-hidden", "true");
    pill.before(canvas);
    return canvas;
  }

  function start() {
    if (tell) return;
    const canvas = lay();
    const here = () => { tell = runLiquid(canvas, shape); };
    if (!canvas.transferControlToOffscreen || !globalThis.Worker) return void here();
    const worker = new Worker(new URL("./liquid-worker.js", import.meta.url), { type: "module" });
    const away = canvas.transferControlToOffscreen();
    let said = {};
    worker.postMessage({ canvas: away }, [away]);
    tell = (what) => { said = { ...said, ...what }; worker.postMessage(what); };
    worker.addEventListener("message", ({ data }) => shape(data));
    // A canvas that was given away cannot be taken back: if the worker did not start, a new one is drawn on here.
    worker.addEventListener("error", () => {
      worker.terminate();
      canvas.remove();
      tell = runLiquid(lay(), shape);
      tell(said);
    }, { once: true });
  }

  return {
    /** Makes it ready, so that the first press does not wait for the worker. */
    warm: start,
    /** `drop` is the element the open drop lies behind. */
    set(open, drop) {
      start();
      const middle = home.offsetWidth / 2, from = home.getBoundingClientRect().left + middle, box = drop.getBoundingClientRect();
      tell({
        open, still: Boolean(calm?.matches), width: home.offsetWidth, density: Math.max(1, devicePixelRatio), paint: getComputedStyle(home, "::before").backgroundColor,
        ...(box.width ? { left: from - box.left, right: box.right - from } : {}),
      });
    },
    bump() { tell?.({ bump: true, still: Boolean(calm?.matches) }); },
  };
}
