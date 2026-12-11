// The boot sequence: the named stages between opening the page and the first view, shown on the
// splash and timed. It only reports. The look is the splash's own (the owner's design): it can style
// #splash[data-stage], #splash[data-slow] and the --boot-progress custom property (0 to 1), and the
// splash carries role="progressbar"-style aria values for screen readers.
//
// A stage that runs long says why (usually the network), so a slow start never looks like a hang;
// a stage that fails says which part failed and what to try.

export const BOOT_STAGES = Object.freeze([
  { id: "settings", text: "Reading the globe settings…", slow: "Still waiting for this server's settings: is it busy or restarting?" },
  { id: "engine", text: "Starting the 3D engine…", slow: "The 3D engine is taking a while: the graphics driver may be busy." },
  { id: "layers", text: "Loading the data layers…", slow: "Still loading the layer list…" },
  { id: "view", text: "Drawing the first view…", slow: "The map tiles are slow to arrive: the globe opens anyway in a moment." },
  { id: "ready", text: "Finishing terrain, imagery and models…", slow: "Still finishing: the globe opens in a moment." },
]);

const FAILURES = {
  settings: "Panopta could not read its settings from this server. Check that it is running, then reload.",
  engine: "The 3D engine could not start. This browser may have WebGL turned off, or the graphics driver failed.",
  layers: "The data layers could not be set up. Reload to try again.",
  view: "The first view could not be drawn. Reload to try again.",
  ready: "The globe could not finish loading. Reload to try again.",
};

export function createBootSequence(splash, { slowMs = 6000, now = () => performance.now() } = {}) {
  const text = () => splash?.querySelector(".splash-step");
  const started = now();
  const timings = {};
  let current = null;
  let since = started;
  let slowTimer = null;

  function show(message) {
    const node = text();
    if (node) node.textContent = message;
  }

  function close() {
    if (!current) return;
    timings[current.id] = Math.round(now() - since);
    clearTimeout(slowTimer);
  }

  function stage(id) {
    const index = BOOT_STAGES.findIndex((s) => s.id === id);
    if (index < 0) throw new Error(`Unknown boot stage ${id}`);
    close();
    current = BOOT_STAGES[index];
    since = now();
    show(current.text);
    if (splash) {
      splash.dataset.stage = id;
      delete splash.dataset.slow;
      splash.style.setProperty("--boot-progress", String(index / BOOT_STAGES.length));
      splash.setAttribute("aria-valuemin", "0");
      splash.setAttribute("aria-valuemax", String(BOOT_STAGES.length));
      splash.setAttribute("aria-valuenow", String(index));
      splash.setAttribute("aria-valuetext", current.text);
    }
    slowTimer = setTimeout(() => {
      if (current?.id !== id) return;
      show(current.slow);
      if (splash) splash.dataset.slow = "";
    }, slowMs);
  }

  function done() {
    close();
    timings.total = Math.round(now() - started);
    current = null;
    if (splash) {
      splash.dataset.stage = "done";
      splash.style.setProperty("--boot-progress", "1");
      splash.setAttribute("aria-valuenow", String(BOOT_STAGES.length));
    }
    return timings;
  }

  function fail(error) {
    const id = current?.id;
    close();
    clearTimeout(slowTimer);
    const reason = String(error?.message ?? error ?? "").trim();
    show(`${FAILURES[id] ?? "The globe could not start."}${reason ? ` (${reason})` : ""}`);
    if (splash) { splash.classList.add("is-error"); splash.dataset.stage = `failed-${id ?? "start"}`; }
    return id;
  }

  return {
    stage, done, fail,
    get current() { return current?.id ?? null; },
    get timings() { return { ...timings }; },
  };
}
