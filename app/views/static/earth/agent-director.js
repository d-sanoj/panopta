// The Director: every assistant request goes to the AI, which writes JavaScript, has it run in the sandbox,
// reads what it returned and answers, or writes more code. Nothing in front of it decides anything: no phrase
// table, keyword command or word matching. Its helpers (the Operator for controls, the State Reader, the
// actions, the place search, the layers' data) are what the code calls through `app`.
//
// One request is a few rounds: model → code → run → result → model. A script that returns a sentence has
// finished the request and its sentence is the answer, unless a call it made failed: a sentence written before
// the results were in cannot say so. That round, like one that returns data or throws, goes back to the model. Every round goes in a scratchpad (`lastRun`): the code, what it returned, each call it made, and the
// milliseconds the model and the code took.

import { clip, extractCode } from "./agent-runner.js";

// What the code read from layers: how many items and their field names, so the next script uses the real names.
const fieldsRead = (calls) => [...new Map(calls.filter((call) => call.fields).map((call) => [call.args?.[0], call])).values()]
  .map((call) => `\nLayer ${call.args?.[0]}: ${call.count} items with fields ${call.fields.join(", ")}`).join("");
const summary = (calls) => calls.map((call) => `app.${call.name}(${clip(call.args ?? [], 120).replace(/^\[|\]$/g, "")}) ${call.status === "done" ? "worked" : `failed: ${call.note ?? ""}`}`).join("\n");

/**
 * think({ request, steps }) → { reply, provider, usage }: one model reply. runner.run(code) → { ok, value | error,
 * calls, ms }. onChange(pad) hears every change to the scratchpad.
 */
export function createDirector({ think, runner, onChange = () => {}, rounds = 5 }) {
  async function run(request, { signal } = {}) {
    const started = performance.now();
    const pad = { request, rounds: [], answer: null, ok: false, provider: null, usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0 },
      timings: { model: 0, code: 0, total: 0 } };
    const steps = [];
    const changed = () => onChange(pad);
    for (let round = 0; round < rounds && pad.answer == null; round++) {
      const at = performance.now();
      const reply = await think({ request, steps, final: round === rounds - 1, signal });
      signal?.throwIfAborted();
      pad.timings.model += Math.round(performance.now() - at);
      pad.provider = reply.provider ?? pad.provider;
      for (const key of ["input_tokens", "output_tokens", "cost_usd"]) pad.usage[key] += reply.usage?.[key] ?? 0;
      const { code, text } = extractCode(reply.reply);
      if (!code) {
        pad.answer = text || "I have nothing to add.";
        pad.ok = true;
        break;
      }
      const entry = { code, status: "running", calls: [] };
      pad.rounds.push(entry);
      changed();
      const result = await runner.run(code, { signal });
      signal?.throwIfAborted();
      pad.timings.code += result.ms;
      Object.assign(entry, { status: result.ok ? "done" : "failed", value: result.value, error: result.error, calls: result.calls, ms: result.ms });
      changed();
      const failed = result.calls.filter((call) => call.status === "failed");
      const receipts = result.calls.filter((call) => call.receipt);
      if (result.ok && receipts.length && (failed.length || typeof result.value === "string" || result.value == null || result.value?.receipt)) {
        pad.answer = result.calls.filter((call) => call.receipt || call.status === "failed").map((call) => call.note).join(" ");
        pad.ok = !failed.length;
        break;
      }
      if (result.ok && typeof result.value === "string" && result.value.trim() && !failed.length) {
        pad.answer = result.value.trim();
        pad.ok = true;
        break;
      }
      // Back to the model: what the code returned, or its error, with every call and whether it worked (so it
      // does not repeat the ones that did, and does not claim the ones that did not).
      const said = result.ok ? (result.value == null ? "nothing (null)" : clip(result.value)) : `Error: ${result.error}`;
      steps.push({ code, result: (failed.length || !result.ok) && result.calls.length
        ? `${said}\nBut ${failed.length ? "these calls" : "the calls before the error"} went like this:\n${summary(result.calls)}${fieldsRead(result.calls)}`
        : said + fieldsRead(result.calls) });
    }
    if (pad.answer == null) {
      // Out of rounds: say what did not work rather than leave the person guessing.
      const notes = [...new Set(pad.rounds.at(-1)?.calls?.filter((call) => call.status === "failed").map((call) => call.note).filter(Boolean) ?? [])];
      pad.answer = notes.length ? notes.join(" ") : "I could not finish that in a few tries. Try saying it another way.";
    }
    pad.timings.total = Math.round(performance.now() - started);
    changed();
    return pad;
  }
  return { run };
}
