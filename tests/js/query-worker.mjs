// The query sandbox in a real worker thread, for tests of the page's side: messages are copied as in a browser, and
// terminate() really ends code that hangs. What a browser's worker has and Node's lacks is stood in for.
import { Worker } from "node:worker_threads";
import { script } from "./sandbox.mjs";

const SHIM = `const { parentPort } = require("node:worker_threads");
globalThis.self = globalThis;
globalThis.postMessage = (message) => parentPort.postMessage(message);
const heard = [];
globalThis.addEventListener = (type, listener) => { if (type === "message") parentPort.on("message", (data) => listener({ data, stopImmediatePropagation() {}, preventDefault() {} })); else if (type === "unhandledrejection") process.on("unhandledRejection", (reason) => listener({ reason, preventDefault() {} })); };\n`;
let running = 0;
/** How many workers have not ended yet. */
export const workers = { get running() { return running; } };

export function makeWorker() {
  const thread = new Worker(SHIM + script("query"), { eval: true });
  running++;
  thread.on("exit", () => running--);
  const worker = { onmessage: null, onerror: null, postMessage: (message) => thread.postMessage(message), terminate: () => thread.terminate() };
  thread.on("message", (data) => worker.onmessage?.({ data }));
  thread.on("error", (error) => worker.onerror?.({ message: error.message, preventDefault() {} }));
  return worker;
}
