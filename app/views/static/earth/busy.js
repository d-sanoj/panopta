// One quiet sign that something is loading: the Panopta mark in the corner curls while any reason is open, and
// stands still otherwise. A reason is a short key ("connected app", "layers", "awareness"); each part of the page opens
// and closes its own. Quick answers (a cached layer, an instant reply) never show it, and a run of loads one after
// another shows as one, so the mark does not flicker.

const STILL = new URL("./panopta.svg", import.meta.url).href;
const MOVING = new URL("./panopta-loading.svg", import.meta.url).href;
const SHOW_AFTER_MS = 150;
const HIDE_AFTER_MS = 250;

const open = new Set();
const marks = new Set();
let shown = false;
let timer = 0;

function settle() {
  clearTimeout(timer);
  const want = open.size > 0;
  if (want === shown) return;
  timer = setTimeout(() => {
    shown = want;
    // The moving mark is only loaded and drawn while shown; the still one costs nothing. People who ask for less
    // motion keep the still mark.
    const calm = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    for (const mark of marks) mark.src = shown && !calm ? MOVING : STILL;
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
  img.src = shown ? MOVING : STILL;
}

/** For checks: the reasons open now. */
export const busyReasons = () => [...open];
