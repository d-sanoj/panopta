// Opening screen: stays up while the heavy pieces load (map engine, imagery, 3D engines, first live
// data), shows what it is waiting for, then fades away to a globe that is already full.

const MAX_SECONDS = 25; // never hold the globe longer than this
const SKIP_AFTER = 5;

export function createSplash() {
  const root = document.querySelector("#splash");
  const bar = document.querySelector("#splash-progress");
  const step = document.querySelector("#splash-step");
  const skip = document.querySelector("#splash-skip");
  const tasks = [];
  let finished = false;
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const started = performance.now();

  function render() {
    if (!root || finished) return;
    const total = tasks.length || 1;
    const complete = tasks.filter((task) => task.done).length;
    if (bar) bar.style.width = `${Math.round((complete / total) * 100)}%`;
    const waiting = tasks.find((task) => !task.done);
    if (step) step.textContent = waiting ? `${waiting.label}…` : "Opening the globe…";
  }

  /** Track one piece of work. `seconds` caps how long the screen waits for it. */
  function track(label, work, seconds = 15) {
    const task = { label, done: false };
    tasks.push(task);
    render();
    const promise = Promise.race([
      Promise.resolve(typeof work === "function" ? work() : work),
      new Promise((resolve) => setTimeout(resolve, seconds * 1000)),
    ]).catch((error) => console.warn(`${label}:`, error)).finally(() => {
      task.done = true;
      render();
    });
    task.promise = promise;
    return promise;
  }

  function label(text) { if (step && !finished) step.textContent = text; }

  /** Hide the screen once every tracked task is done (or the time cap passes). */
  async function finish() {
    const limit = new Promise((resolve) => setTimeout(resolve, Math.max(0, MAX_SECONDS * 1000 - (performance.now() - started))));
    // Tasks may add more tasks while they run, so wait until the list stops growing.
    let seen = -1;
    while (seen !== tasks.length) {
      seen = tasks.length;
      await Promise.race([Promise.all(tasks.map((task) => task.promise)), limit]);
    }
    close();
  }

  function close() {
    if (finished) return;
    finished = true;
    if (bar) bar.style.width = "100%";
    if (step) step.textContent = "Ready";
    root?.classList.add("is-leaving");
    setTimeout(() => { if (root) root.hidden = true; }, 650);
    resolveDone();
  }

  function fail(message) {
    finished = true;
    if (step) step.textContent = message;
    root?.classList.add("is-error");
    if (skip) skip.hidden = true;
  }

  if (skip) {
    setTimeout(() => { if (!finished) skip.hidden = false; }, SKIP_AFTER * 1000);
    skip.addEventListener("click", close);
  }
  render();
  return { track, label, finish, close, fail, done };
}

/** Resolves on the map's first moment with every visible tile loaded. */
export function mapSettled(map) {
  return new Promise((resolve) => {
    if (map.loaded() && map.areTilesLoaded()) { resolve(); return; }
    map.once("idle", () => resolve());
  });
}

/** Warms the browser cache with files the app will need later (fetched now, used from cache then). */
export function warm(urls) {
  return Promise.all(urls.map((url) => fetch(url, { cache: "force-cache" }).then((response) => response.arrayBuffer()).catch(() => null)));
}
