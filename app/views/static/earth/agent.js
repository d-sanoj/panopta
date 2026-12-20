// The assistant's loop, and its memory. A request goes to the model together with what is on the map. The model thinks,
// calls tools, reads what really came back and goes on, until it has an answer. This file carries messages and keeps
// them small enough; it never reads the request, and it never changes or refuses what the model decided to do.
//
// What is remembered between requests: the last few questions and answers, and the state of the map, where results and
// drawings keep their ids. That is all in this page and gone when it closes. The long tool results of one request are
// shortened as it goes on (oldest first), so a small local model has room to think in its 16,000 tokens.

import { getJSON } from "./net.js";
import { clip } from "./code-runner.js";

export const LIMITS = {
  // A small model gets more help: what fits the request is looked up for it, and before its answer counts it is shown
  // what it really did.
  local: { rounds: 12, conversation: 26000, result: 3200, turns: 4, ms: 240000, small: true },
  cloud: { rounds: 24, conversation: 240000, result: 12000, turns: 12, ms: 240000 },
};

const LONGEST_PAUSE = 150000;
const CHANGES = new Set(["show_results", "draw", "show_figure", "run_code", "move_camera", "follow", "set_layer", "use_capability", "remove"]);
const NOTHING_DONE = "I could not do this, and nothing on the map was changed. Please say it another way, or choose a stronger AI in Ask.";
const READS = new Set(["query_data", "read_rows", "run_code", "use_capability"]);
const pause = (ms, signal) => new Promise((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  signal?.addEventListener("abort", stop, { once: true });
});
const size = (message) => JSON.stringify(message).length;

/** A tool result cut to what matters later: its id, its counts and what it said, without the rows. */
export function shorten(result) {
  if (result === null || typeof result !== "object") return typeof result === "string" && result.length > 200 ? `${result.slice(0, 200)}…` : result;
  const out = {};
  for (const [key, value] of Object.entries(result)) {
    if (["rows", "fields", "layers", "actions", "controls", "first", "shortened", "more"].includes(key)) continue;
    if (value === null || typeof value !== "object") out[key] = typeof value === "string" && value.length > 160 ? `${value.slice(0, 160)}…` : value;
    else if (JSON.stringify(value).length < 400) out[key] = value;
  }
  return { ...out, earlier: "Shortened to save room. Call the tool again for the rest." };
}

/** Keep one request's messages within the model's room: the oldest tool results give way first, the newest stay whole. */
export function fitMessages(messages, most) {
  let total = messages.reduce((sum, message) => sum + size(message), 0);
  for (const [at, message] of messages.entries()) {
    if (total <= most || at >= messages.length - 3) break;
    if (message.role !== "tool" || message.short) continue;
    const before = size(message);
    Object.assign(message, { result: shorten(message.result), short: true });
    total += size(message) - before;
  }
  return messages;
}

/** The earlier questions and answers, as far back as there is room for. */
export function recall(turns, { turns: most, conversation }) {
  const out = [];
  let used = 0;
  for (const turn of turns.slice(-most).reverse()) {
    const pair = [{ role: "user", text: turn.text.slice(0, 1200) }, { role: "assistant", text: turn.answer.slice(0, 1600) }];
    used += pair.reduce((sum, message) => sum + size(message), 0);
    if (used > conversation / 4) break;
    out.unshift(...pair);
  }
  return out;
}

/** The search of a part, when the assistant switched the whole layer on in the same request and left all of it showing. */
export function leftWhole(calls) {
  const done = calls.filter((call) => (call.status ?? "done") === "done");
  const last = done.findLastIndex((call) => /^The whole layer is on/.test(call.result?.on_the_globe ?? ""));
  if (last < 0 || !done.some((call) => call.name === "set_layer" && call.args?.on && call.args.layer === done[last].result.layer)) return null;
  return done.slice(last + 1).some((call) => call.name === "show_results" || call.name === "draw" || (call.name === "set_layer" && call.args?.on === false)) ? null : done[last].result;
}

/** The calls that changed the map. "Already off" changed nothing. */
const changesOf = (calls) => calls.filter((call) => (call.status ?? "done") === "done" && CHANGES.has(call.name) && call.result?.changed !== false);

/** What was really done, put before a small model that says it has finished. */
export function factsCheck(text, calls) {
  const done = calls.filter((call) => (call.status ?? "done") === "done");
  const failed = calls.filter((call, at) => call.status === "failed" && !calls.slice(at + 1).some((later) => later.name === call.name && later.status === "done")).slice(-2);
  const changed = changesOf(calls), read = done.filter((call) => READS.has(call.name));
  const list = (calls) => calls.slice(0, 6).map((call) => call.label + (call.name === "set_layer" && call.args?.on ? " (all of it, everywhere in the world)" : "")).join("; ");
  const found = [...new Set(read.map((call) => call.result?.result).filter(Boolean))].slice(-3);
  return `[A check, not from the person. They asked: "${text}". Changed on the map: ${list(changed) || "nothing, so nothing is shown, marked or highlighted"}. Data read: ${list(read) || "none"}. `
    + (failed.length ? `Not done, because it failed: ${failed.map((call) => `${call.label} (${call.note})`).join("; ")}. ` : "")
    // With nothing changed or nothing done, "done" comes too easily. Whether there was anything to do is the question then.
    + (done.length && !changed.length && found.length ? `If they asked to see, show or mark something, that is still to do: call show_results or draw now with ${found.join(", ")}, without explaining. If they only asked a question and your answer has it, reply with the one word DONE.]`
      : done.length ? "If that is all the request needs, reply with the one word DONE. If something is missing or your answer says more than was done, call the tool it needs now, without explaining.]"
      : "So anything your answer says you did or know has not happened. Call the tool that does it now, without explaining. Only if they asked for nothing at all, as in a greeting, thanks or a question about you, reply with the one word CHAT.]");
}

/** What one call is doing, in a few plain words, for the list of steps. */
export function stepText(name, args = {}, titleOf = () => null) {
  const called = (id, row) => titleOf(id, row) ?? `${id}${row ? ` number ${row}` : ""}`;
  const places = (list) => [list].flat().filter(Boolean).map((area) => area?.place ?? (area?.result && called(area.result, area.item)) ?? (area?.view ? "the view" : area?.drawn ? "the drawn shape" : area?.pointer ? "the pointer" : area?.polygon || area?.lat != null ? "an area" : typeof area === "string" ? area : "")).filter(Boolean).slice(0, 3).join(", ");
  const said = {
    look_at_map: () => "Look at the map",
    find_capability: () => `Look for “${args.about ?? ""}”`,
    describe_layer: () => `Read what ${args.layer} holds`,
    query_data: () => `Search ${args.name ? `${args.layer} for ${args.name}` : args.layer}${places(args.areas) ? ` in ${places(args.areas)}` : ""}${args.rank?.by ? `, ${args.rank.order === "asc" ? "lowest" : "highest"} ${String(args.rank.by).replaceAll("_", " ")} first` : ""}`,
    read_rows: () => `Read more of ${called(args.result)}`,
    show_results: () => `Show ${[args.results].flat().map((id) => called(id)).join(" and ")} on the globe`,
    draw: () => `Draw ${args.title ?? ""}`,
    show_figure: () => `Make a figure: ${args.title ?? ""}`,
    run_code: () => `Run code: ${args.purpose ?? ""}`,
    move_camera: () => `Go to ${args.place ?? (args.result ? called(args.result, args.item) : args.motion?.replaceAll("_", " ") ?? `${args.lat}, ${args.lon}`)}`,
    follow: () => (args.stop ? "Stop following" : `Follow ${called(args.result, args.item ?? 1)}`),
    set_layer: () => `${args.on === false ? "Turn off" : args.on ? "Turn on" : "Change"} ${args.layer}`,
    use_capability: () => `Use ${String(args.name ?? "").replaceAll("_", " ")}`,
    remove: () => `Remove ${titleOf(args.what) ?? String(args.what ?? "").replaceAll("_", " ")}`,
  }[name];
  return (said ? said() : name).replace(/\s+/g, " ").trim().slice(0, 110);
}

/** `tools` is agent-tools.js, `state()` what is on the map. `provider()` names the AI the person chose, or null. */
export function createAgent({ api, tools, provider = () => null, locale = () => "en", post = null }) {
  const turns = []; // { text, answer }, oldest first
  const ask = post ?? ((body, signal) => getJSON(`${api}/assistant/turn`, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]), body: JSON.stringify(body) }));

  /**
   * Carry out one request. `onStep(pad)` hears of every change to the work so far. Returns the pad: { answer, rounds:
   * [{ thought, said, calls: [{ name, args, status, note }] }], usage, provider, timings }.
   */
  async function run(text, options = {}) {
    let pad;
    try { return await work(text, { ...options, onStart: (made) => { pad = made; } }); } catch (error) {
      // "Zoom to the first one" after a request that broke off still means what that request had put on the map.
      const done = (pad?.rounds ?? []).flatMap((round) => round.calls).filter((call) => call.status === "done").map((call) => call.label);
      turns.push({ text, answer: `${options.signal?.aborted ? "The person stopped this before it was finished." : `This was not finished: ${error.message}`}${done.length ? ` Done before that: ${done.slice(0, 8).join("; ")}.` : ""}` });
      throw error;
    }
  }

  async function nearest(text, signal) {
    try {
      const lines = await tools.closest(text.slice(0, 300), signal);
      return lines.length ? `[What Panopta has that is closest to these words, the closest first, as information. Some may not fit. A mark, line, arrow, circle, border or column is made with draw, by its type.]\n${lines.join("\n")}\n\n` : "";
    } catch (error) { if (signal?.aborted) throw error; return ""; }
  }

  async function work(text, { signal, onStep = () => {}, waiting = null, onStart }) {
    const started = performance.now(), chosen = provider(), limits = LIMITS[chosen === "local" ? "local" : "cloud"];
    const pad = { request: text, rounds: [], answer: null, ok: false, provider: null, usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0 }, timings: { model: 0, tools: 0, total: 0 } };
    onStart(pad);
    await tools.ready?.();
    signal?.throwIfAborted();
    const map = JSON.stringify(clip({ ...tools.state(), ...(waiting ? { waiting_for_your_yes_to: waiting } : {}) }, limits === LIMITS.local ? 3500 : 12000));
    const near = limits.small ? await nearest(text, signal) : "";
    const messages = [...recall(turns, limits), { role: "user", text: limits.small
      // A small model answers what it read last, so there the person's words come after everything else.
      ? `[The map now, as information. It lists only what is on; every other layer can be read too]\n${map}\n\n${near}[What the person says now]\n${text}`
      : `${text}\n\n[The map now, as information. It lists only what is on; every other layer can be read too]\n${map}` }];
    const failures = new Map(), said = [text, ...turns.slice(-2).map((turn) => turn.text)];
    let paused = 0, checks = 0, checkedAt = -1, answer = null;

    /** One reply, waiting out the pauses a provider asks for. */
    async function reach(body) {
      const at = performance.now();
      let reply;
      for (;;) {
        reply = await ask({ ...body, ...(chosen ? { provider: chosen } : {}) }, signal);
        signal?.throwIfAborted();
        if (!reply.wait) break;
        // Free keys allow a few requests a minute. That pause is not the model's time, and the person sees why.
        if (paused + reply.wait * 1000 > LONGEST_PAUSE) throw new Error(`${reply.note} It is still over that limit. Try again in a minute, or choose another AI in Ask.`);
        paused += reply.wait * 1000;
        pad.waiting = { note: reply.note, seconds: reply.wait };
        onStep(pad);
        await pause(reply.wait * 1000, signal);
        pad.waiting = null;
        onStep(pad);
      }
      pad.timings.model += Math.round(performance.now() - at);
      pad.provider = reply.provider;
      for (const key of Object.keys(pad.usage)) pad.usage[key] += reply.usage?.[key] ?? 0;
      return reply;
    }
    const think = (more) => reach({ messages: fitMessages(messages, limits.conversation).map(({ short: _, ...message }) => message), tools: more, locale: locale() });

    // A model busy with the rest easily says yes to moving the view: "show it" became a flight across the world. Asked
    // on its own, it reads the person's words well, so that is how it decides. A small model keeps its tools in the
    // question, because changing them would make it read its instructions again.
    let wish = null; // one request is judged once, however often the view is tried
    const wants = () => (wish ??= askWhetherToMove().catch((error) => { wish = null; throw error; }));
    async function askWhetherToMove() {
      const earlier = turns.at(-1)?.answer;
      const reply = await reach({ messages: [{ role: "user", text: `${earlier ? `You said: "${earlier.slice(-300)}"\n` : ""}The person wrote: "${text}"\nDid they ask for their view of the globe to move, as in going, flying, zooming, coming closer, turning or being taken somewhere? "Show", "show me", "mark", "draw", "find" and "where is" ask for something to appear on the globe while the view stays, so for those alone the answer is no. Use no tool. Answer with one word, yes or no.` }], tools: Boolean(limits.small), locale: "en" });
      return /^\W*yes/i.test(reply.text ?? "");
    }

    /** Whether the person asked to see only the part that was searched. Asked on its own, for the same reason. */
    async function onlyThat({ what, layer }) {
      const reply = await reach({ messages: [{ role: "user", text: `The person wrote: "${text}"\nWhich one did they ask to see on the globe?\n1. ${what}\n2. every one of ${layer} in the world\nUse no tool. Answer with the number only.` }], tools: true, locale: "en" });
      return /^\W*1/.test(reply.text ?? "");
    }

    /** Whether an answer says something was done to the map. Asked only where nothing was, so a claim is never passed on as true. */
    async function claims(answer) {
      const reply = await reach({ messages: [{ role: "user", text: `Someone wrote this reply: "${String(answer).slice(0, 600)}"\nDoes it say that something on the map was shown, marked, moved, removed, changed or put back? Use no tool. Answer with one word, yes or no.` }], tools: true, locale: "en" });
      return !/^\W*no\b/i.test(reply.text ?? "");
    }

    while (pad.answer == null) {
      // Out of time or tries: the model says what it has and what is missing, instead of being cut off.
      const last = pad.rounds.length >= limits.rounds || performance.now() - started - paused > limits.ms;
      if (last) messages.push({ role: "user", text: "[Time is up for this request. Answer now from what you have, and say plainly what is not done.]" });
      const reply = await think(!last);
      // A small model may write a call as words, which does nothing. Taken as the call it meant, it either works or says
      // what is missing.
      const written = limits.small && !last && !reply.calls?.length && tools.written?.(reply.text ?? "");
      if (written) Object.assign(reply, { text: "", calls: [{ id: `written${pad.rounds.length}`, given_id: false, ...written }] });
      if (!last && !reply.calls?.length && limits.small) {
        // Its answer stands once it has looked at what was really done and has nothing to add. Saying it will do
        // something is not doing it, so it is asked again a few times.
        const over = /^\W*(done|chat)\b/i.exec(reply.text ?? "")?.[1].toLowerCase(), every = pad.rounds.flatMap((round) => round.calls);
        // "Done" before anything was done or said is no answer.
        if (over && answer && (over === "chat" || every.some((call) => call.status === "done"))) {
          pad.answer = over === "done" && !changesOf(every).length && await claims(answer) ? NOTHING_DONE : answer;
          break;
        }
        if (checks < 3) {
          checks += 1;
          if (pad.rounds.length !== checkedAt || answer == null) { answer = over ? answer : reply.text?.replace(/\s*\b(DONE|CHAT)\b\W*$/, "") || null; checkedAt = pad.rounds.length; }
          const all = every, whole = leftWhole(all);
          messages.push({ role: "assistant", text: reply.text }, { role: "user", text: whole && await onlyThat(whole)
            ? `[A check, not from the person. They asked: "${text}". The globe shows everything in ${whole.layer}, and they asked to see only ${whole.what}. Call show_results now with ${whole.result}, without explaining.]`
            : factsCheck(text, all) });
          continue;
        }
        reply.text = !changesOf(every).length && (!answer || await claims(answer)) ? NOTHING_DONE : answer;
      }
      if (last || !reply.calls?.length) {
        pad.answer = (limits.small ? reply.text?.replace(/\s*\b(DONE|CHAT)\b\W*$/, "") : reply.text) || answer || "I worked on it but have no answer to give. Please ask again.";
        break;
      }
      const round = { thought: reply.thought, said: reply.text, calls: reply.calls.map((call) => ({ name: call.name, args: call.arguments, label: stepText(call.name, call.arguments, tools.titleOf), status: "waiting" })) };
      pad.rounds.push(round);
      messages.push({ role: "assistant", text: reply.text, calls: reply.calls, ...(reply.opaque ? { opaque: reply.opaque } : {}) });
      onStep(pad);
      const at = performance.now();
      for (const [index, call] of reply.calls.entries()) {
        const shown = round.calls[index];
        shown.status = "running";
        shown.label = stepText(call.name, call.arguments, tools.titleOf); // an earlier call of this round may have made what it names
        onStep(pad);
        let result;
        try {
          result = await tools.call(call.name, call.arguments, { signal, said, wants });
          shown.status = "done";
        } catch (error) {
          if (signal?.aborted) throw signal.reason;
          const same = `${call.name}${JSON.stringify(call.arguments)}`, times = (failures.get(same) ?? 0) + 1;
          failures.set(same, times);
          result = { failed: error.message, ...(error.logs?.length ? { logs: error.logs } : {}), ...(times > 1 ? { note: `This exact call has now failed ${times} times. It needs a different way.` } : {}) };
          shown.status = "failed";
          shown.note = error.message;
        }
        signal?.throwIfAborted();
        result = clip(result ?? { done: true }, limits.result);
        shown.result = result;
        messages.push({ role: "tool", id: call.id, given_id: call.given_id, name: call.name, result });
        onStep(pad);
      }
      pad.timings.tools += Math.round(performance.now() - at);
    }
    pad.ok = true;
    pad.timings.total = Math.round(performance.now() - started);
    turns.push({ text, answer: pad.answer });
    if (turns.length > 24) turns.shift();
    return pad;
  }

  return { run, turns, reset() { turns.length = 0; tools.reset(); },
    /** Something said or done outside this loop (by voice, or a connected app), so the next request knows of it. */
    remember(text, answer) { turns.push({ text, answer }); } };
}
