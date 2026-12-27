// Query code runs in a worker made by a hidden page under the other name of this computer, so that code which fills the
// memory ends that page's process and not the map. The browser is stood in for: a frame, its page and its workers.
import test from "node:test";
import assert from "node:assert/strict";
import { isolatedWorkers, STOPPED_OUTSIDE } from "../../app/views/static/earth/isolated-worker.js";

performance.real?.(); // these tests wait for real timers (see setup.mjs)

function browser({ answers = true } = {}) {
  const listeners = new Set(), made = [], frames = [];
  const page = {
    addEventListener: (type, listener) => listeners.add(listener),
    removeEventListener: (type, listener) => listeners.delete(listener),
    document: { hidden: false, body: { append(frame) { frames.push(frame); if (answers) setTimeout(() => { for (const listener of [...listeners]) listener({ source: frame.contentWindow, origin: "http://localhost:4173", data: "panopta-query-host" }); }); } },
      createElement: () => { const frame = { setAttribute() {}, remove() { frame.removed = true; }, contentWindow: { postMessage(message, origin, [port]) { frame.started = { message, origin, port }; } } }; return frame; } },
    Worker: class { constructor(address, options) { this.address = address; this.options = options; this.sent = []; made.push(this); } postMessage(message) { this.sent.push(message); } terminate() { this.ended = true; } },
  };
  Object.assign(globalThis, page);
  return { made, frames };
}
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

test("on a name that has no twin the worker is made in the page, as before", () => {
  const { made, frames } = browser();
  const worker = isolatedWorkers({ page: "http://192.168.1.5:4173/" })("/api/v1/live/query-sandbox.js");
  assert.equal(made.length, 1);
  assert.equal(frames.length, 0);
  assert.equal(worker.address, "/api/v1/live/query-sandbox.js");
});

test("on 127.0.0.1 the worker is made by the hidden page on localhost, and messages go both ways", async () => {
  const { made, frames } = browser();
  const worker = isolatedWorkers({ page: "http://127.0.0.1:4173/", host: "/api/v1/live/query-host.html" })("/api/v1/live/query-sandbox.js");
  const heard = [];
  worker.onmessage = ({ data }) => heard.push(data);
  worker.postMessage({ type: "run", code: "return 1" }); // sent before the hidden page answered: kept until then
  await tick(5);
  assert.equal(frames[0].src, "http://localhost:4173/api/v1/live/query-host.html");
  assert.equal(made.length, 0);
  const { message, origin, port } = frames[0].started;
  assert.deepEqual([message, origin], [{ panopta: "start" }, "http://localhost:4173"]);
  const got = [];
  port.onmessage = ({ data }) => got.push(data);
  port.postMessage({ panopta: "alive" });
  port.postMessage({ type: "done", value: 1 });
  await tick(20);
  assert.deepEqual(got, [{ type: "run", code: "return 1" }]);
  assert.deepEqual(heard, [{ type: "done", value: 1 }]); // the heartbeat is not passed on
  worker.terminate();
  await tick(20);
  assert.deepEqual(got.at(-1), { panopta: "stop" });
  port.close();
});

test("a hidden page that falls silent is reported as out of memory, and one that never answers falls back to the page", async () => {
  browser();
  const worker = isolatedWorkers({ page: "http://127.0.0.1:4173/" })("/sandbox.js");
  const failed = [];
  worker.onerror = (error) => failed.push(error.message);
  await tick(4300);
  assert.deepEqual(failed, [STOPPED_OUTSIDE]);
  const { made } = browser({ answers: false });
  const late = isolatedWorkers({ page: "http://127.0.0.1:4173/", wait: 30 })("/sandbox.js");
  late.postMessage({ type: "run" });
  await tick(60);
  assert.equal(made.length, 1);
  assert.deepEqual(made[0].sent, [{ type: "run" }]);
  late.terminate();
  assert.ok(made[0].ended);
});
