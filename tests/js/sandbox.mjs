// The real sandbox scripts, put together as the server does it, run with the browser's parts stood in for.
import { readFileSync } from "node:fs";
import vm from "node:vm";

const earth = new URL("../../app/views/static/earth/", import.meta.url), read = (name) => readFileSync(new URL(name, earth), "utf8");
export const script = (kind) => `(() => {\n${JSON.parse(read("sandbox/parts.json"))[kind].map(read).join("\n")}\n})();`;

/** A 2D context that remembers what was asked of it: `ink.calls` lists [method, ...arguments]. */
export function fakeInk(canvas = {}) {
  const calls = [], plain = { calls, canvas, createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }), getImageData: (x, y, width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: (sheet) => { canvas.sheet = sheet; }, measureText: (text) => ({ width: String(text).length * 7 }), createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }), createConicGradient: () => ({ addColorStop() {} }), createPattern: () => ({ setTransform() {} }),
    isPointInPath: () => false, isPointInStroke: () => false };
  return new Proxy(plain, { get: (target, name) => (name in target ? target[name] : typeof name === "string" && !/Style|Alpha|width|Width|font|Cap|Join|Blur|Color|filter|Align|Baseline|Operation|Offset|Smoothing|Quality/.test(name) ? (...args) => { calls.push([name, ...args]); } : undefined), set: (target, name, value) => { target[name] = value; return true; } });
}
class OffscreenCanvas {
  constructor(width, height) { Object.assign(this, { width, height }); }
  getContext() { return this.ink ??= fakeInk(this); }
}
class Path2D { constructor() { this.steps = []; } }
for (const name of ["moveTo", "lineTo", "closePath", "arc", "rect", "ellipse", "roundRect", "bezierCurveTo", "quadraticCurveTo", "addPath"]) Path2D.prototype[name] = function (...args) { this.steps.push([name, ...args]); };

/** A view straight down from `altitude` meters above a place, as visuals.js sends it. */
export function viewOver(lon = 0, lat = 0, altitude = 2e7, { width = 1200, height = 800, calm = false } = {}) {
  const RAD = Math.PI / 180, r = 6378137 + altitude, up = [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)], eye = up.map((one) => one * r);
  const right = [-Math.sin(lon * RAD), Math.cos(lon * RAD), 0], top = [up[1] * right[2] - up[2] * right[1], up[2] * right[0] - up[0] * right[2], up[0] * right[1] - up[1] * right[0]], f = 1 / Math.tan(30 * RAD), near = 1, far = 1e10, dot = (a) => -(a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2]);
  const look = [right, top, up].map((one) => [...one, dot(one)]), rows = [look[0].map((one) => one * f * height / width), look[1].map((one) => one * f), look[2].map((one, at) => one * -(far + near) / (far - near) - (at === 3 ? 2 * far * near / (far - near) : 0)), look[2].map((one) => -one)];
  return { matrix: [0, 1, 2, 3].flatMap((column) => rows.map((row) => row[column])), eye, width, height, ratio: 1, focal: (f * height) / 2, lon, lat, altitude, heading: 0, pitch: -90, calm, selected: null, free: { left: 8, top: 8, right: width - 8, bottom: height - 8 }, panels: [], names: [] };
}

/**
 * Run code in a sandbox. `answer(name, args)` stands in for the page. Resolves with { value, ink, calls, frame(time, view), measure(options), send, messages }:
 * what the code returned, the canvas, what the page was asked, and ways to go on with it. Rejects with the error it ended with.
 */
export function start(code, { kind = "draw", answer = () => null, view = viewOver(), lent = {}, extra = {}, hear = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    let listen, over = false;
    const messages = [], calls = [], canvas = new OffscreenCanvas(view?.width ?? 1, view?.height ?? 1);
    const post = (data) => listen({ stopImmediatePropagation() {}, data });
    const self = Object.create({ postMessage(message) {
      messages.push(message);
      if (message.type === "done") { over = true; resolve({ value: structuredClone(message.value), message, canvas, get ink() { return canvas.getContext("2d"); }, calls, messages, send: post,
        frame(time = 1, now = view) { canvas.getContext("2d").calls.length = 0; post({ type: "frame", view: now, time, tiles: 1 }); const wrong = messages.find((one) => one.type === "failed"); if (wrong) throw new Error(wrong.message); return canvas.getContext("2d").calls; },
        measure(options = {}) { const plain = (one, time) => ({ view: one, time, tiles: 1 }); post({ type: "measure", id: 1, now: plain(view, 1), around: [0, 90, 180, -90].map((lon) => plain(viewOver(lon, 0), 1)), turn: [plain(view, 1.1)], ...options }); return structuredClone(messages.findLast((one) => one.type === "measured").found); } }); }
      if (message.type === "failed" && !over) reject(new Error(message.message));
      if (message.type === "call") { calls.push([message.name, message.args]); Promise.resolve().then(() => answer(message.name, message.args)).then((value) => post({ type: "reply", id: message.id, value }), (error) => post({ type: "reply", id: message.id, error: error.message })); }
    } });
    self.addEventListener = (type, listener) => { if (type === "message") { listen = listener; hear(listener); } };
    const scope = vm.createContext({ self, OffscreenCanvas, Path2D, ImageBitmap: class {}, createImageBitmap: async (image) => ({ width: image.width, height: image.height }), setTimeout, clearTimeout, setInterval, clearInterval, performance, structuredClone, ...lent });
    vm.runInContext(script(kind), scope);
    post({ type: "run", code, canvas, view, ...extra });
  });
}
/** Only what the code returned. */
export const valueOf = async (code, options) => (await start(code, options)).value;
