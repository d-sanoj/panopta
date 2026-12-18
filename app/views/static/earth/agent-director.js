// The Director, the assistant's lead agent: it turns what was said into an ordered list of steps, hands
// each step to the agent that does it, and has the Checker confirm every step against the screen before
// the next one starts. It does no step itself.
//
//   said ──► Director ──► steps ──► Operator (a named control) or an action or the model agent
//                 │                    │
//                 │          State Reader before and after ──► Checker ──► retry once, or report
//                 └── scratchpad: the request, the tasks, every step's verdict and how long each agent took
//
// Planning, cheapest first:
//   1. The whole line is a fixed phrase ("pause", "labels off") or plain commands (commands.js): no model.
//   2. Split on commas, "then" and "and"; if every part is a fixed phrase or a plain command: no model.
//   3. Otherwise, with the local model, the Director asks it only to split the line into tasks (a short
//      prompt, about half a second warm on an M-series Mac), then plans each task as above and gives
//      what is left to the model agent, one task at a time. A cloud model takes the whole line in one go.
//   4. With no model at all, the keyless fallback (a bare place name is marked; otherwise a hint).
//
// The plan and the scratchpad are pure; the page parts come in through createDirector's arguments, so
// tests/js/agents.test.mjs drives it with fakes.

import { check as defaultCheck } from "./agent-checker.js";

// Fixed phrases for controls that have no action of their own. Each answers instantly, by name.
const toggle = (control, words, value) => ({ kind: "control", control, value, label: `${words} ${value ? "on" : "off"}` });
// "labels off", "turn the labels off", "turn off the labels", "hide labels": one pattern for each way round.
const switched = (names, value) => {
  const verb = value ? "(?:(?:turn|switch) on|show|enable)" : "(?:(?:turn|switch) off|hide|disable|remove)";
  const word = value ? "on" : "off";
  return new RegExp(`^(?:(?:turn|switch) )?(?:the )?${names} ${word}$|^${verb} (?:the )?${names}$`);
};
export const FIXED = [
  [/^pause(?: the)?(?: clock| time| playback| replay)?$|^stop the (?:clock|time|playback|replay)$/, () => ({ kind: "control", control: "time.play", when: "Pause", label: "Pause the clock", already: "The clock is already paused." })],
  [/^(?:play|resume|unpause|start)(?: the)?(?: clock| time| playback| replay)?$/, () => ({ kind: "control", control: "time.play", when: "Play", label: "Play the clock", already: "The clock is already playing." })],
  [/^(?:play |set |run )?(?:the )?(?:clock |time )?(?:speed |at )?(?:to )?(\d+)\s*(?:x|×|times)(?: speed| faster)?$/, (m) => ({ kind: "control", control: "time.speed", value: m[1], label: `Clock at ${m[1]}×` })],
  [/^(?:back to |go to |jump to )?(?:now|live|the present|real ?time)$/, () => ({ kind: "control", control: "time.live", label: "Back to now" })],
  [/^(?:hide|close) the (?:timeline|clock bar|time bar)$/, () => ({ kind: "control", control: "time.hide", label: "Hide the timeline" })],
  [switched("(?:place |map )?(?:labels|names|place names)", true), () => toggle("view.labels", "Labels", true)],
  [switched("(?:place |map )?(?:labels|names|place names)", false), () => toggle("view.labels", "Labels", false)],
  [/^no (?:map )?labels$/, () => toggle("view.labels", "Labels", false)],
  [/^(?:show |switch to |use )?(?:the )?(?:street map|road map|standard map|map view)$/, () => ({ kind: "control", control: "view.street-map", value: true, label: "Street map" })],
  [switched("(?:frame ?rate|fps)(?: counter)?", true), () => toggle("globe.frame-rate", "Frame rate", true)],
  [switched("(?:frame ?rate|fps)(?: counter)?", false), () => toggle("globe.frame-rate", "Frame rate", false)],
  [switched("(?:camera )?telemetry", true), () => toggle("globe.telemetry", "Telemetry", true)],
  [switched("(?:camera )?telemetry", false), () => toggle("globe.telemetry", "Telemetry", false)],
  [switched("(?:bloom|glow)", true), () => toggle("globe.bloom", "Glow", true)],
  [switched("(?:bloom|glow)", false), () => toggle("globe.bloom", "Glow", false)],
  [switched("(?:sea ?floor|ocean floor)", true), () => toggle("globe.seafloor", "Sea floor", true)],
  [switched("(?:sea ?floor|ocean floor)", false), () => toggle("globe.seafloor", "Sea floor", false)],
  [/^(?:go (?:down )?to |go )?street level$|^walk here$/, () => ({ kind: "control", control: "street.toggle", value: true, label: "Street level" })],
  [/^(?:leave|exit|come up from|back up from) street level$/, () => ({ kind: "control", control: "street.toggle", value: false, label: "Leave street level" })],
  [/^(?:render(?:ing)? |quality |graphics )?(fast|balanced|sharp)(?: quality| rendering| graphics)?$/, (m) => ({ kind: "control", control: "globe.quality", value: m[1], label: `${m[1][0].toUpperCase()}${m[1].slice(1)} rendering` })],
  [/^(?:share|copy)(?: a| the)? (?:link|view|this view|link to this view)$|^share this$/, () => ({ kind: "control", control: "app.share", label: "Copy a link to this view" })],
  [/^(?:switch to|use|show) (?:the )?(classic|new) (?:sidebar|layout)$/, (m) => ({ kind: "control", control: "app.layout", when: m[1] === "classic" ? "classic" : "new", label: `The ${m[1]} sidebar` })],
  [/^(?:show |open )?(?:the )?(?:keyboard )?shortcuts$/, () => ({ kind: "control", control: "shortcuts.open", label: "Keyboard shortcuts" })],
  [/^close (?:the )?(?:panel|drawer|sidebar panel)$/, () => ({ kind: "control", control: "panel.close", label: "Close the panel" })],
  [/^(?:switch|change|set)(?: the)?(?: interface| app)?(?: language)? to ([a-z\u00c0-\u024f\u0400-\u04ff\u0900-\u097f\u3040-\u30ff\u4e00-\u9fff ]+)$|^(?:in|speak) ([a-z]+) please$/, (m) => ({ kind: "control", control: "app.language", value: (m[1] ?? m[2]).trim(), label: `Language: ${(m[1] ?? m[2]).trim()}` })],
];

const FILLER = /^(?:please |can you |could you |would you |kindly |now |and |also |then )+|(?: please| right now| for me)+$/g;
export const tidy = (text) => String(text ?? "").toLowerCase().replace(/[.!?。！？]+$/u, "").replace(/\s+/g, " ").trim().replace(FILLER, "").trim();

/** The fixed step for a clause, or null. */
export function fixedStep(clause) {
  const words = tidy(clause);
  for (const [pattern, make] of FIXED) {
    const match = words.match(pattern);
    if (match) return make(match);
  }
  return null;
}

/** Split a line at commas, semicolons, "then", "after that" and "and", keeping each part's own words. */
export function splitClauses(text) {
  return String(text ?? "")
    .split(/\s*(?:[;,，、]\s*(?:and\s+|then\s+)?|\s+(?:and then|then|after that|and also|and)\s+)/i)
    .map((part) => part.trim()).filter(Boolean);
}

/** The scratchpad every agent writes to during one request. */
export function createScratchpad(text) {
  const started = performance.now();
  const pad = {
    text, tasks: [], steps: [], plan: null, reply: "", evidence: [],
    timings: { director: 0, split: 0, operator: 0, state: 0, checker: 0, model: 0, actions: 0, total: 0 },
    log: [],
    note(agent, what) { pad.log.push({ agent, what, ms: Math.round(performance.now() - started) }); },
    done() { pad.timings.total = Math.round(performance.now() - started); return pad; },
  };
  return pad;
}

const time = async (pad, agent, work) => {
  const start = performance.now();
  try { return await work(); } finally { pad.timings[agent] += Math.round(performance.now() - start); }
};

/**
 * The Director. Its collaborators:
 *   reader     { read() }: the State Reader.
 *   operate    (step) → result: the Operator.
 *   resolve    (clause) → [steps] | null: fixed phrases, then the keyless commands.
 *   split      async (text) → [tasks]: the model's split (local model only), or null when it is not available.
 *   act        async (step, text) → result: runs an action or a local step.
 *   ask        async (task) → { note, evidence }: the model agent, for a task nothing else understands.
 *   fallback   (text) → [steps] | { say }: what to do with no model at all.
 *   onChange   (pad) → void: called as steps start and finish, to show progress.
 *   settle     ms to wait before a second look when a step shows no change yet.
 */
export function createDirector({ reader, operate, resolve, split, act, ask, fallback, onChange = () => {}, check = defaultCheck, settle = 450, wait }) {
  const pause = wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let pending = null; // a step waiting for the person's yes

  async function plan(text, pad, { model, local }) {
    const whole = resolve(text);
    if (whole) { pad.plan = "fixed or plain commands"; pad.tasks = [text]; return whole; }
    const clauses = splitClauses(text);
    if (clauses.length > 1) {
      const parts = clauses.map((clause) => resolve(clause));
      if (parts.every(Boolean)) { pad.plan = "split by words"; pad.tasks = clauses; return parts.flat(); }
    }
    if (!model) {
      const fallen = fallback(text);
      pad.plan = "keyless fallback";
      pad.tasks = [text];
      return Array.isArray(fallen) ? fallen : [{ kind: "say", label: "Reply", note: fallen.say }];
    }
    // A cloud model plans a whole line well by itself; the local one gets one task at a time.
    let tasks = [text];
    if (local && clauses.length > 1) {
      pad.note("director", "asking the model to split the request");
      tasks = await time(pad, "split", () => split(text).catch(() => null)) ?? [text];
    }
    pad.tasks = tasks;
    pad.plan = tasks.length > 1 ? "split by the model" : "model agent";
    return tasks.flatMap((task) => (tasks.length > 1 ? resolve(task) : null) ?? [{ kind: "model", text: task, label: task }]);
  }

  async function runStep(step, text, pad) {
    if (step.kind === "say") return { result: { note: step.note }, verdict: { status: "done", why: "", changed: [] } };
    const before = await time(pad, "state", () => reader.read());
    let result;
    try {
      result = await (step.kind === "control" ? time(pad, "operator", () => operate(step))
        : step.kind === "model" ? time(pad, "model", () => ask(step.text))
        : time(pad, "actions", () => act(step, text)));
      result = typeof result === "string" ? { note: result } : result ?? {};
    } catch (error) {
      result = { error: String(error?.message ?? error) };
    }
    let after = await time(pad, "state", () => reader.read());
    let verdict = await time(pad, "checker", () => check(step, before, after, result));
    // Effects can land a moment later (a panel paints, a flight starts). Look again once; set a value once more.
    if (["unchanged", "failed"].includes(verdict.status) && !result.error) {
      await pause(settle);
      after = await time(pad, "state", () => reader.read());
      verdict = await time(pad, "checker", () => check(step, before, after, result));
      const settable = step.kind === "control" && ["toggle", "choose", "range", "number", "text", "date"].includes(result.input);
      if (verdict.status === "failed" && settable) {
        pad.note("checker", `retrying ${step.control}`);
        try { result = await time(pad, "operator", () => operate(step)); } catch (error) { result = { error: String(error?.message ?? error) }; }
        after = await time(pad, "state", () => reader.read());
        verdict = await time(pad, "checker", () => check(step, before, after, result));
        verdict.retried = true;
      }
    }
    return { result, verdict };
  }

  /** Run one request. options: { model: a model can be asked, local: it is the local one }. */
  async function run(text, options = {}) {
    const pad = createScratchpad(text);
    if (pending && /^(?:yes|yeah|yep|sure|ok(?:ay)?|go ahead|do it|confirm(?:ed)?)\b/i.test(text.trim())) {
      const step = { ...pending, confirmed: true };
      pending = null;
      pad.plan = "confirmed";
      pad.tasks = [step.label];
      pad.steps = [{ ...step, status: "running" }];
      return finish(pad, [step], text);
    }
    pending = null;
    const steps = await time(pad, "director", () => plan(text, pad, options));
    pad.note("director", `${steps.length} step${steps.length === 1 ? "" : "s"}: ${pad.plan}`);
    return finish(pad, steps, text);
  }

  async function finish(pad, steps, text) {
    pad.steps = steps.map((step) => ({ ...step, status: "pending" }));
    onChange(pad);
    const notes = [], problems = [];
    for (const [index, step] of steps.entries()) {
      const record = pad.steps[index];
      record.status = "running";
      onChange(pad);
      const { result, verdict } = await runStep(step, text, pad);
      Object.assign(record, { status: verdict.status, why: verdict.why, changed: verdict.changed, note: result.note ?? null, retried: verdict.retried ?? false });
      pad.note("checker", `${step.label ?? step.name ?? step.control}: ${verdict.status}`);
      if (result.evidence) pad.evidence.push(...result.evidence);
      else if (result && typeof result === "object" && step.kind === "action" && !result.error) pad.evidence.push(result);
      if (verdict.status === "waiting") { pending = step; notes.push(result.note); onChange(pad); break; }
      if (verdict.status === "failed") problems.push(result.error ?? `${record.label ?? "That"}: ${verdict.why}`);
      else if (result.note) notes.push(result.note);
      onChange(pad);
    }
    pad.reply = [...notes, ...problems].filter(Boolean).join(" ") || "Done.";
    return pad.done();
  }

  return { run, plan, get pending() { return pending; } };
}
