// The page's side of the sandbox (agent-sandbox.js): starts a worker for one piece of the assistant's code, carries out
// the tool calls it asks for, and ends it when it finishes, fails, runs too long or is no longer wanted.

const LIMITS = { code: 24000, quiet: 10000, total: 90000, calls: 80, picture: 4_000_000, logs: 30 };

/** Any value cut down to what a message can carry, saying what was left out. */
export function clip(value, most = 6000) {
  const text = JSON.stringify(value ?? null);
  if (text.length <= most) return value ?? null;
  if (Array.isArray(value)) {
    const kept = [];
    let used = 2;
    for (const one of value) { const size = JSON.stringify(one ?? null).length + 1; if (used + size > most - 80) break; used += size; kept.push(one); }
    if (kept.length) return { first: kept, left_out: value.length - kept.length };
  }
  // A tool's answer keeps its form: its longest lists lose entries from the end, never the counts and ids around them.
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const kept = Object.fromEntries(Object.entries(value).map(([key, one]) => [key, Array.isArray(one) ? [...one] : one])), cut = {};
    const size = (key) => JSON.stringify(kept[key]).length;
    while (JSON.stringify(kept).length > most - 120) {
      const key = Object.keys(kept).filter((one) => Array.isArray(kept[one]) && kept[one].length > 1).sort((a, b) => size(b) - size(a))[0];
      if (!key) break;
      const gone = Math.ceil(kept[key].length / 8);
      kept[key].splice(-gone);
      cut[key] = (cut[key] ?? 0) + gone;
    }
    if (Object.keys(cut).length) kept.left_out_here = cut;
    if (JSON.stringify(kept).length <= most) return kept;
  }
  return { shortened: `${text.slice(0, most - 100)}…`, characters: text.length };
}

/** `call(name, args)` runs one of the assistant's tools; `rows` and `picture` serve the two helpers only code has. */
export function createCodeRunner({ url, call, rows, picture, limits = LIMITS, makeWorker = (address) => new Worker(address) }) {
  return function run(code, signal, about = {}) {
    if (typeof code !== "string" || !code.trim()) return Promise.reject(new Error("There is no code to run."));
    if (code.length > limits.code) return Promise.reject(new Error(`The code is too long. Keep it under ${limits.code.toLocaleString("en-US")} characters.`));
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const worker = makeWorker(url), logs = [];
      const inner = new AbortController();
      let calls = 0, open = 0, quiet = 0;
      const finish = (settle, value) => {
        clearTimeout(quiet);
        clearTimeout(total);
        signal?.removeEventListener("abort", stop);
        worker.terminate();
        inner.abort();
        settle(value);
      };
      const stop = () => finish(reject, signal.reason);
      const total = setTimeout(() => finish(reject, new Error(`The code took longer than ${limits.total / 1000} seconds and was stopped.`)), limits.total);
      // Time spent waiting for a tool is not the code's own: only an endless loop stays quiet with nothing under way.
      const listen = () => {
        clearTimeout(quiet);
        if (!open) quiet = setTimeout(() => finish(reject, new Error(`The code ran ${limits.quiet / 1000} seconds without finishing and was stopped. Is there an endless loop?`)), limits.quiet);
      };
      signal?.addEventListener("abort", stop, { once: true });
      worker.onerror = (event) => { event.preventDefault?.(); finish(reject, new Error(event.message || "The code could not be started.")); };
      worker.onmessage = async ({ data }) => {
        if (data?.type === "log") { if (logs.length < limits.logs) logs.push(data.text); return listen(); }
        if (data?.type === "done") return finish(resolve, { value: data.value, ...(logs.length ? { logs } : {}), calls });
        if (data?.type === "error") return finish(reject, Object.assign(new Error(data.message), { logs }));
        if (data?.type !== "call") return undefined;
        open++;
        clearTimeout(quiet);
        const reply = { type: "reply", id: data.id };
        try {
          if (++calls > limits.calls) throw new Error(`The code made more than ${limits.calls} calls. Do more with each one.`);
          if (data.name === "rows") reply.value = rows(data.args ?? {});
          else if (data.name === "picture") {
            if (!(data.args?.bytes?.byteLength <= limits.picture)) throw new Error("That picture is too large. Make it smaller than 2048 by 2048.");
            reply.value = picture(data.args.bytes);
          } else if (data.name === "run_code") throw new Error("Code cannot start other code.");
          else reply.value = await call(String(data.name), data.args ?? {}, inner.signal, about);
        } catch (error) {
          reply.error = error?.message ?? String(error);
        }
        open--;
        if (!inner.signal.aborted) { worker.postMessage(reply); listen(); }
        return undefined;
      };
      worker.postMessage({ type: "run", code });
      listen();
    });
  };
}
