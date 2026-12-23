// One quiet sign that something is loading: the Panopta mark in the corner curls while any reason is open, and
// stands still otherwise. A reason is a short key ("connected app", "layers", "awareness"); each part of the page opens
// and closes its own. Quick answers (a cached layer, an instant reply) never show it, and a run of loads one after
// another shows as one, so the mark does not flicker.

const STILL = new URL("./panopta.svg", import.meta.url).href;
const MOVING = new URL("./panopta-loading.svg", import.meta.url).href;
const SHOW_AFTER_MS = 150;
const HIDE_AFTER_MS = 250;
const CURL_MS = 1800; // one round of the moving mark (scripts/build_loading_logo.py), which starts and ends as the still one

const open = new Set();
const marks = new Set();
let shown = false;
let timer = 0;
let turned = 0; // when the moving mark last started
let ending = 0;
let moving = null; // the run on screen, or on its way
let drawing = null; // the moving mark's file, read once

/** A browser keeps one clock for every showing of an image address, so each run gets a copy of its own: it starts still. */
async function curl() {
  clearTimeout(ending);
  if (moving) return; // still finishing its last round
  const run = moving = {};
  drawing ??= fetch(MOVING).then((answer) => (answer.ok ? answer.blob() : null)).catch(() => null);
  const copy = await drawing;
  if (!copy) drawing = null; // asked for again next time
  if (moving !== run) return;
  if (!copy || !shown) { moving = null; return; }
  run.src = URL.createObjectURL(copy);
  turned = performance.now();
  for (const mark of marks) {
    mark.addEventListener("load", () => { turned = performance.now(); }, { once: true });
    mark.src = run.src;
    mark.toggleAttribute("data-curling", true);
  }
}

/** The round is finished first: cut short, the mark would jump from half curled to still. */
function rest() {
  clearTimeout(ending);
  if (!moving?.src) return; // it has not started, and will not
  const left = CURL_MS - (performance.now() - turned) % CURL_MS;
  ending = setTimeout(() => {
    for (const mark of marks) { mark.src = STILL; mark.toggleAttribute("data-curling", false); }
    URL.revokeObjectURL(moving.src);
    moving = null;
  }, left);
}

function settle() {
  clearTimeout(timer);
  const want = open.size > 0;
  if (want === shown) return;
  timer = setTimeout(() => {
    shown = want;
    // The moving mark is only drawn while shown; the still one costs nothing. People who ask for less motion keep the
    // still mark.
    const calm = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (shown && !calm) curl(); else rest();
    document.documentElement.toggleAttribute("data-busy", shown);
  }, want ? SHOW_AFTER_MS : HIDE_AFTER_MS);
}

/** Open (on = true) or close a reason for the mark to move. */
export function setBusy(key, on) {
  if (on ? open.has(key) : !open.has(key)) return;
  if (on) open.add(key); else open.delete(key);
  settle();
}

/** Keep a reason open while a promise runs; returns what it returns. */
export async function busyWhile(key, work) {
  setBusy(key, true);
  try { return await work; } finally { setBusy(key, false); }
}

/** An <img> that shows the mark: still now, moving while something loads. */
export function showBusyOn(img) {
  if (!img) return;
  marks.add(img);
  img.src = moving?.src ?? STILL;
  img.toggleAttribute("data-curling", Boolean(moving?.src));
}

/** For checks: the reasons open now. */
export const busyReasons = () => [...open];
