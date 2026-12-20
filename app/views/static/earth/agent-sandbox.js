// The sandbox the assistant's own JavaScript runs in: a Web Worker, so the code has no page, no cookies, no storage of
// the app and no way to touch the screen except through `panopta`, whose every call is a message to the page
// (code-runner.js) that the page carries out with the same checked tools the assistant calls itself. The server sends
// this file with a security policy that blocks every network request and import; the network functions are removed here
// as well, in case a browser ignores a worker's policy. The page ends the worker when the code runs too long.
// Loaded from /api/v1/assistant/sandbox.js (for its policy), never as a module of the page.

for (const name of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "indexedDB", "caches",
  "BroadcastChannel", "Worker", "SharedWorker", "WebTransport", "RTCPeerConnection", "navigator", "location", "close", "FontFace"]) {
  for (let scope = self; scope; scope = Object.getPrototypeOf(scope)) {
    try { delete scope[name]; } catch { /* not removable here */ }
    try { if (name in scope) Object.defineProperty(scope, name, { value: undefined, configurable: false }); } catch { /* fixed */ }
  }
}

const send = self.postMessage.bind(self);
const waiting = new Map();
let next = 0;

function call(name, args, transfer = []) {
  const id = ++next;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    send({ type: "call", id, name, args }, transfer);
  });
}

const own = {
  rows: (result, { start = 0, count = 5000 } = {}) => call("rows", { result, start, count }),
  canvas: (width = 256, height = 256) => new OffscreenCanvas(Math.min(2048, Math.max(1, width)), Math.min(2048, Math.max(1, height))),
  picture: async (canvas) => {
    const bytes = await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer();
    return call("picture", { bytes }, [bytes]);
  },
  log: (...words) => { send({ type: "log", text: words.map((word) => (typeof word === "string" ? word : JSON.stringify(word))).join(" ").slice(0, 1000) }); },
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(5000, Number(ms) || 0)))),
};
// Every other name is one of the assistant's tools. A name it does not have fails when called, and the code hears why.
const panopta = new Proxy(Object.freeze(own), {
  get: (target, name) => (typeof name !== "string" || name === "then" ? undefined : Object.hasOwn(target, name) ? target[name] : (args = {}) => call(name, args)),
  set: () => false,
});

const AsyncFunction = (async () => {}).constructor;

self.onmessage = async ({ data }) => {
  if (data?.type === "reply") {
    const pending = waiting.get(data.id);
    waiting.delete(data.id);
    if (!pending) return;
    if (data.error) pending.reject(new Error(data.error));
    else pending.resolve(data.value);
    return;
  }
  if (data?.type !== "run") return;
  try {
    const value = await new AsyncFunction("panopta", "console", `"use strict";\n${String(data.code)}`)(panopta, Object.freeze({ log: own.log, warn: own.log, error: own.log, info: own.log }));
    // Only plain data leaves: functions, cycles and the like become text.
    let plain;
    try { plain = value === undefined ? null : JSON.parse(JSON.stringify(value)); } catch { plain = String(value); }
    send({ type: "done", value: plain });
  } catch (error) {
    const line = /<anonymous>:(\d+):\d+/.exec(String(error?.stack ?? ""))?.[1];
    send({ type: "error", message: `${error?.name ?? "Error"}: ${error?.message ?? error}${line > 3 ? ` (line ${line - 3})` : ""}` });
  }
};
