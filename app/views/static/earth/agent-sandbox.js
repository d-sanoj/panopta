// The sandbox the assistant's AI-written JavaScript runs in: a Web Worker, so the code has no page, no
// cookies, no storage of the app and no way to touch the screen except through `app`, whose every call is
// a message to the page (agent-runner.js) that the page carries out with the app's own checks. The server
// sends this file with a security policy that blocks every network request and import; the network
// functions are removed here as well, in case a browser ignores a worker's policy. The page ends the worker
// when the code runs too long.
// Loaded from /api/v1/assistant/sandbox.js (for its policy), never as a module of the page.

for (const name of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "indexedDB", "caches",
  "BroadcastChannel", "Worker", "SharedWorker", "WebTransport", "RTCPeerConnection", "navigator", "location", "close"]) {
  for (let scope = self; scope; scope = Object.getPrototypeOf(scope)) {
    try { delete scope[name]; } catch { /* not removable here */ }
    try { if (name in scope) Object.defineProperty(scope, name, { value: undefined, configurable: false }); } catch { /* fixed */ }
  }
}

const send = self.postMessage.bind(self);
const waiting = new Map();
let next = 0;

function call(name, args) {
  const id = ++next;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    send({ type: "call", id, name, args });
  });
}

const helpers = Object.freeze({
  data: (options) => call("data", [options]),
  // Each proximity step uses the preceding selection, never the place that seeded the first query.
  nearby: async (steps) => {
    if (!Array.isArray(steps) || steps.length < 2 || steps.length > 5) throw new Error("Use two to five nearby steps.");
    let result;
    for (const step of steps) {
      if (!step.layer || !["query", "mark", "isolate", "highlight"].includes(step.action ?? "query")) throw new Error("Choose a data layer and a query or drawing action.");
      const options = { ...step, combined: true };
      if (result) {
        delete options.near;
        delete options.lat;
        delete options.lon;
        options.around = result.group;
        if (!options.sort) Object.assign(options, { sort: "distance_km", order: "asc" });
      }
      result = await call("data", [options]);
      if (!result.ok || !result.items?.length) break;
    }
    return result;
  },
  state: () => call("state", []),
  use: (id, value) => call("use", value === undefined ? [id] : [id, value]),
  do: (name, args = {}) => call("do", [name, args]),
  features: (layer, limit = 300) => call("features", [layer, limit]),
  place: (name) => call("place", [name]),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(5000, Number(ms) || 0)))),
});
// Every other name is one of the app's actions or controls, as the AI writes it: app.fly_to_place({place:
// "Paris"}), app.fly_to_place("Paris") or app.time.speed(60) (the control time.speed). The page works out
// which; a name the app does not have fails when called, and the error goes back to the AI.
const named = (path) => new Proxy(function () {}, {
  get: (_, key) => (typeof key !== "string" || key === "then" ? undefined : named([...path, key])),
  apply: (_, __, args) => call("do", [path.join("."), args.length > 1 ? args : args[0] ?? {}]),
});
const app = new Proxy(helpers, {
  get: (target, name) => (typeof name !== "string" || name === "then" ? undefined
    : Object.hasOwn(target, name) ? target[name] : named([name])),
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
    const value = await new AsyncFunction("app", String(data.code))(app);
    // Only plain data leaves: functions, cycles and the like become text.
    let plain;
    try { plain = value === undefined ? null : JSON.parse(JSON.stringify(value)); } catch { plain = String(value); }
    send({ type: "done", value: plain });
  } catch (error) {
    send({ type: "error", message: `${error?.name ?? "Error"}: ${error?.message ?? error}` });
  }
};
