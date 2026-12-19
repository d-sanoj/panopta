// Runs the assistant's AI-written JavaScript in the sandbox (agent-sandbox.js, a Web Worker) and carries out
// the calls it makes to `app` with the page's own functions: the Operator for controls, the State Reader, the
// actions and the place search. Each run gets a fresh worker, ended when the code takes too long.

/** The code in a model reply, or null when the reply is the answer itself. A reply cut off mid-block still
 * yields its code: running it fails, and the error goes back to the model. */
export function extractCode(reply) {
  const text = String(reply ?? "").trim();
  const fenced = /```[ \t]*(?:js|javascript|ts)?[ \t]*\r?\n([\s\S]*?)(?:```|$)/i.exec(text);
  if (fenced && fenced[1].trim()) return { code: fenced[1].trim(), text: text.slice(0, fenced.index).trim() };
  return { code: null, text };
}

/** A returned value as text for the model, at most `limit` characters: long lists keep their first items. */
export function clip(value, limit = 3500) {
  if (typeof value === "string") return value.length > limit ? `${value.slice(0, limit)}… (cut)` : value;
  let text = JSON.stringify(value ?? null);
  if (text.length <= limit) return text;
  if (Array.isArray(value)) {
    let keep = value.length;
    while (keep > 1 && JSON.stringify(value.slice(0, keep)).length > limit - 60) keep = Math.floor(keep * 0.7);
    return `${JSON.stringify(value.slice(0, keep)).slice(0, limit - 60)} … (first ${keep} of ${value.length})`;
  }
  text = text.slice(0, limit);
  return `${text}… (cut)`;
}

// What crosses back into the sandbox: plain data only, and not too much of it.
function plain(value) {
  if (value === undefined) return null;
  try { return JSON.parse(JSON.stringify(value)); } catch { return String(value); }
}

/**
 * `handlers` carry out the sandbox's calls: { state(), use(id, value), do(name, args), features(layer, limit),
 * place(name) }, each async. `onCall(call)` hears every call as it starts and ends.
 * run(code) → { ok, value | error, calls, ms }.
 */
export function createRunner({ url, handlers, timeout = 25000, onCall = () => {}, makeWorker = (src) => new Worker(src) }) {
  async function run(code, { limit = timeout, signal } = {}) {
    const started = performance.now(), calls = [];
    let worker;
    try { worker = makeWorker(url); } catch (error) { return { ok: false, error: `The sandbox did not start: ${error.message}`, calls, ms: 0 }; }
    return new Promise((resolve) => {
      const controller = new AbortController();
      let over = false;
      let pending = Promise.resolve();
      const finish = (outcome) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        controller.abort();
        worker.terminate();
        resolve({ ...outcome, calls, ms: Math.round(performance.now() - started) });
      };
      const timer = setTimeout(() => finish({ ok: false, error: `The code ran longer than ${limit / 1000} s and was stopped.` }), limit);
      signal?.addEventListener("abort", () => finish({ ok: false, error: "Stopped." }), { once: true });
      worker.onerror = (event) => { event.preventDefault?.(); finish({ ok: false, error: `The sandbox failed: ${event.message ?? "unknown error"}` }); };
      worker.onmessage = async ({ data }) => {
        if (over) return;
        if (data?.type === "done") {
          await pending;
          return finish({ ok: true, value: data.value });
        }
        if (data?.type === "error") return finish({ ok: false, error: data.message });
        if (data?.type !== "call") return;
        if (calls.length >= 48) return finish({ ok: false, error: "This script reached the 48-call limit." });
        const entry = { name: data.name, args: data.args, status: "running" };
        calls.push(entry);
        onCall(entry, calls);
        const at = performance.now();
        try {
          const handler = Object.hasOwn(handlers, data.name) ? handlers[data.name] : null;
          if (!handler) throw new Error(`app.${data.name} does not exist.`);
          const args = Array.isArray(data.args) ? data.args : [];
          // Serialize workspace mutations, including scripts that forgot to await a call.
          const task = data.name === "data" ? pending.then(() => {
            controller.signal.throwIfAborted();
            return handler(args[0], controller.signal);
          }) : handler(...args);
          pending = Promise.allSettled([pending, task]);
          const value = plain(await task);
          if (value?.receipt) entry.receipt = true;
          Object.assign(entry, { status: value?.ok === false ? "failed" : "done", note: value?.note ?? (typeof value === "string" ? value : undefined) });
          // The fields a layer's items carry, so the next message can name them for the AI.
          if (Array.isArray(value) && value[0] && typeof value[0] === "object") Object.assign(entry, { count: value.length, fields: Object.keys(value[0]) });
          if (!over) worker.postMessage({ type: "reply", id: data.id, value });
        } catch (error) {
          Object.assign(entry, { status: "failed", note: error.message });
          if (!over) worker.postMessage({ type: "reply", id: data.id, error: error.message || String(error) });
        }
        entry.ms = Math.round(performance.now() - at);
        onCall(entry, calls);
      };
      worker.postMessage({ type: "run", code });
    });
  }
  return { run, handlers };
}
