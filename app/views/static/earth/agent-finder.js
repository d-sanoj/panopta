// The Control Finder, one of the assistant's agents: for one task in words, which controls and actions in
// the catalog do it. It never acts.
//
// It ranks every catalog entry (control-catalog.js: the controls and the actions) by how well the task's
// words match the entry's own description, the everyday words listed for it and its area, with BM25 (the
// standard text-search score: rare words count more, repeated words less) plus a bonus for each everyday
// phrase the task contains. Light stemming lets "buildings" match "building" and "glowing" match "glow".
//
// The Director uses the ranking two ways. When one control clearly wins and the task is a plain press or
// switch ("turn on the sea floor", "show the frame rate"), it becomes a step at once, with no model. Otherwise
// the few best controls and actions go to the model agent as hints, with use_control and find_controls to act
// on them, so a small model chooses among five candidates instead of guessing among three hundred.
// Pure: no page, tested on its own with a list of everyday requests (tests/js/finder.test.mjs).

import { ACTION_ENTRIES, AREAS, CONTROLS } from "./control-catalog.js";

const STOP = new Set(("a an the to of in on at for and or with my me i you it its this that these those please can could would will " +
  "is are be do does make let lets want like just now some all any what which how where when from by up down into onto over " +
  "here there show turn switch set put get go see view open").split(" "));
// Words that only say which way a switch goes: they choose the value, not the control.
const ON_WORDS = new Set(["on", "show", "enable", "start", "open", "activate", "display", "add"]);
const OFF_WORDS = new Set(["off", "hide", "disable", "stop", "close", "remove", "deactivate", "no", "without"]);
const KEEP = new Set(["show", "open", "close", "stop", "start", "on", "off", "hide", "play", "pause"]);

/** Lower case, without accents, with a light English stem: "Buildings" → "build", "glowing" → "glow". */
export function stem(word) {
  let w = word;
  if (w.length > 5 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 4 && /(?:ches|shes|sses|xes)$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us")) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  if (w.length > 5 && /(?:er|ly)$/.test(w)) w = w.slice(0, -2);
  return w;
}

/** The words of a text that carry meaning, stemmed. `all` keeps the stop words (for phrases). */
export function tokens(text, all = false) {
  const words = String(text ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/3 ?d\b/g, "3d").replace(/2 ?d\b/g, "2d").match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.filter((word) => all || !STOP.has(word)).map(stem);
}

// One searchable document per entry: its description twice (it is written for this), its everyday words,
// its id's words and its area's name.
function documentOf(entry) {
  const id = entry.id.replace(/^do\./, "").split(/[.\-_]/).join(" ");
  return [entry.does, entry.does, ...(entry.say ?? []), id, AREAS[entry.area] ?? ""].join(" ");
}

/** An index over catalog entries, built once. */
export function createIndex(entries = [...CONTROLS.filter((entry) => !entry.self), ...ACTION_ENTRIES]) {
  const docs = entries.map((entry) => {
    const words = tokens(documentOf(entry));
    const counts = new Map();
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    const phrases = (entry.say ?? []).map((phrase) => tokens(phrase, true).join(" ")).filter((phrase) => phrase.includes(" "));
    const single = new Set((entry.say ?? []).map((phrase) => tokens(phrase, true)).filter((words) => words.length === 1).flat());
    return { entry, counts, length: words.length, phrases, single };
  });
  const df = new Map();
  for (const doc of docs) for (const word of doc.counts.keys()) df.set(word, (df.get(word) ?? 0) + 1);
  const average = docs.reduce((sum, doc) => sum + doc.length, 0) / docs.length;
  return { docs, df, average, n: docs.length };
}

let shared = null;
const index = () => (shared ??= createIndex());

/**
 * Catalog entries ranked for a task: [{ entry, score, matched }] best first. `matched` is the share of the
 * task's meaningful words the entry accounts for.
 */
export function rank(task, { limit = 8, within = index() } = {}) {
  const words = tokens(task);
  const meaningful = words.filter((word) => !ON_WORDS.has(word) && !OFF_WORDS.has(word));
  const all = ` ${tokens(task, true).join(" ")} `;
  const k1 = 1.2, b = 0.75;
  const scored = [];
  for (const doc of within.docs) {
    let score = 0;
    const hit = new Set();
    for (const word of new Set(words)) {
      const tf = doc.counts.get(word);
      if (!tf) continue;
      const idf = Math.log(1 + (within.n - within.df.get(word) + 0.5) / (within.df.get(word) + 0.5));
      score += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * doc.length / within.average));
      hit.add(word);
    }
    // An everyday phrase said whole is strong evidence ("make it night", "frames per second").
    for (const phrase of doc.phrases) {
      if (!all.includes(` ${phrase} `)) continue;
      score += 2 + phrase.split(" ").length;
      for (const word of phrase.split(" ")) hit.add(word);
    }
    for (const word of doc.single) if (all.includes(` ${word} `)) { score += 1.5; hit.add(word); }
    if (score > 0) scored.push({ entry: doc.entry, score, matched: meaningful.length ? meaningful.filter((word) => hit.has(word)).length / meaningful.length : 0 });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Which way a switch is meant to go, from the words: true, false, or undefined (flip it). */
export function switchDirection(task) {
  const words = tokens(task, true);
  const off = words.some((word) => OFF_WORDS.has(word)), on = words.some((word) => ON_WORDS.has(word));
  return off && !on ? false : on && !off ? true : undefined;
}

/**
 * A step for the task with no model, or null. Only when one control clearly wins, accounts for nearly every
 * meaningful word, and needs no value beyond on or off: a press or a switch. A question never qualifies.
 */
export function keylessStep(task, ranked = rank(task)) {
  if (/[?？]/.test(task) || !ranked.length) return null;
  const [top, next] = ranked;
  if (top.entry.input !== "press" && top.entry.input !== "toggle") return null;
  if (top.entry.user || top.entry.self) return null;
  if (top.score < 4 || top.matched < 0.75) return null;
  if (next && next.score > top.score * 0.7) return null;
  const words = tokens(task, true).filter((word) => !STOP.has(word) || KEEP.has(word));
  if (words.length > 7) return null;
  const value = top.entry.input === "toggle" ? switchDirection(task) : undefined;
  return { kind: "control", control: top.entry.id, ...(value === undefined ? {} : { value }), label: task, found: "finder" };
}

/** The hints the model agent gets for a task: the best controls and actions, by id. */
export function hintsFor(ranked, { controls = 5, actions = 3 } = {}) {
  const pick = (kind, count) => ranked.filter(({ entry }) => (entry.input === "action") === (kind === "action") && !entry.user).slice(0, count);
  return {
    controls: pick("control", controls).map(({ entry }) => ({ id: entry.id, input: entry.input, does: entry.does })),
    tools: pick("action", actions).map(({ entry }) => entry.action),
  };
}
