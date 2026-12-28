// The Refresh data pill, beside MCP: asks every source again, first for what is on the map, then for the lists kept on
// this computer (airports, cities, cameras...). A box at the side shows how far it is. Nothing else can be used until
// it is over or stopped.

import { control } from "./controls.js";
import { tf } from "./i18n.js";
import { getJSON } from "./net.js";

const LISTS = {
  datacenters: "Data centers", dams: "Hydropower dams", "world-cameras": "Oregon and Japan cameras",
  transit: "Bus and train feeds", "library-health": "Map library check", "shipping-density": "Shipping map",
  "designed-landmarks": "Landmark models", airports: "Airports", airfields: "Airfields and runways", cities: "Cities and towns",
  "named-landmarks": "Landmarks",
};
const WORDS = {
  waiting: "Waiting", now: "Updating…", updated: "Updated", same: "No change", recent: "Already new", failed: "Not reached", kept: "Not updated",
};
const OVER = new Set(["updated", "same", "recent", "failed", "kept"]);
const MAP_LIMIT_MS = 60000; // a layer that answers later still draws, without holding up the rest
const LOOK_EVERY_MS = 1000;
const PATIENCE = 6; // looks without an answer before the server counts as gone

/** What the box says below its title and how full its bar is, from the state of the run and its rows. */
export function summary(state, rows) {
  const over = rows.filter((row) => OVER.has(row.state)).length, failed = rows.filter((row) => row.state === "failed").length;
  const share = rows.length ? over / rows.length : 0;
  if (state === "running") return { text: "This takes a few minutes. The map can be used again when it is done.", share };
  if (state === "waiting") return { text: "Waiting for the automatic refresh to finish first.", share };
  if (state === "cancelled") return { text: "Stopped. What was already updated stays.", share };
  if (state === "lost") return { text: "Panopta's server could not be reached. The data you had is still in use.", share };
  if (state === "failed") return { text: "The refresh could not finish. The data you had is still in use.", share };
  if (failed) return { text: "Done. {count} could not be reached, so the data you had stays in use there.", count: failed, share: 1 };
  return { text: "Done. All data is up to date.", share: 1 };
}

export function createRefresh({ api, layers }) {
  const url = `${api}/data/refresh/run`;
  const pill = document.createElement("div");
  pill.className = "refresh";
  pill.innerHTML = '<button type="button" class="connect-button refresh-button" data-control="data.refresh" title="Get the newest data from every source"></button>';
  const button = pill.firstElementChild;
  button.textContent = "Refresh data";
  document.querySelector(".topbar .mcp").after(pill);

  const box = document.createElement("dialog");
  box.className = "refresh-box";
  box.tabIndex = -1;
  box.setAttribute("aria-labelledby", "refresh-title");
  box.innerHTML = '<h2 id="refresh-title"></h2><p role="status"></p><div class="refresh-bar"><i></i></div><ul></ul>'
    + '<button type="button" class="connect-button" data-control="data.refresh-close"></button>';
  box.firstElementChild.textContent = "Refresh data";
  document.body.append(box);
  const [says, bar, list, action] = [box.querySelector("p"), box.querySelector("i"), box.querySelector("ul"), box.querySelector("button")];

  let busy = false, stopping = false, onMap = null, timer = null, wake = null;

  function paint(state, steps, refused = "") {
    const rows = [...(onMap ? [{ name: "map", label: "What is on the map", state: onMap }] : []),
      ...steps.map((step) => ({ ...step, label: LISTS[step.name] ?? step.title }))];
    const { text, count, share } = summary(state, rows);
    const line = refused || (count ? tf(text, { count }) : text);
    if (says.dataset.line !== line) { says.dataset.line = line; says.textContent = line; } // heard once by a screen reader
    bar.style.width = `${Math.round(share * 100)}%`;
    while (list.children.length > rows.length) list.lastChild.remove();
    rows.forEach((row, i) => {
      const item = list.children[i] ?? list.appendChild(document.createElement("li"));
      const drawn = `${row.name}/${row.state}`;
      if (item.dataset.drawn === drawn) return;
      const name = document.createElement("b"), word = document.createElement("span");
      name.textContent = row.label;
      word.textContent = WORDS[row.state] ?? row.state;
      item.dataset.drawn = drawn;
      item.dataset.state = row.state;
      item.replaceChildren(name, word);
    });
    action.disabled = busy && stopping;
    const caption = !busy ? "Close" : stopping ? "Stopping…" : "Cancel";
    if (action.dataset.caption !== caption) { action.dataset.caption = caption; action.textContent = caption; }
    if (busy) control("data.refresh-stop", action); else control("data.refresh-close", action);
  }

  const active = () => layers.active().filter((state) => state.layer.mode === "data" && !state.pinned).map((state) => state.layer.id);
  const pause = () => new Promise((resolve) => { wake = resolve; timer = setTimeout(resolve, LOOK_EVERY_MS); });

  async function refreshMap(ids) {
    const late = new Promise((resolve) => setTimeout(resolve, MAP_LIMIT_MS));
    await Promise.race([Promise.allSettled(ids.map((id) => layers.refresh(id))), late]);
    const down = ids.filter((id) => layers.state(id)?.status === "error").length;
    return down === ids.length ? "failed" : "updated";
  }

  async function run() {
    if (busy) return;
    busy = true;
    stopping = false;
    const ids = active();
    onMap = ids.length ? "now" : null;
    let report = { state: "running", steps: Object.keys(LISTS).map((name) => ({ name, state: "waiting" })) }, missed = 0;
    paint("running", report.steps);
    if (!box.open) box.showModal();
    box.focus();
    const map = onMap && refreshMap(ids).then((state) => { onMap = state; if (busy) paint(report.state, report.steps); });
    let state = "lost", refused = "";
    try {
      report = await getJSON(url, { method: "POST" });
      while (report.busy) {
        paint(report.state, report.steps);
        await pause();
        try {
          report = await getJSON(url, stopping ? { method: "DELETE" } : {});
          missed = 0;
        } catch (error) {
          if (++missed >= PATIENCE) throw error;
        }
      }
      if (!stopping) await map;
      // A server that started again in the meantime knows of no run.
      state = report.state === "idle" ? "failed" : report.state;
    } catch (error) {
      console.warn("data refresh lost", error);
      if (error.status >= 400 && error.status < 500) refused = error.message; // it answered, and said why not
    }
    busy = false;
    if (onMap === "now") onMap = "kept";
    paint(state, report.steps.map((step) => ({ ...step, state: OVER.has(step.state) ? step.state : "kept" })), refused);
    action.focus();
    // Layers that show one of the new lists.
    if (report.steps.some((step) => step.state === "updated")) for (const id of active()) void layers.refresh(id);
  }

  button.addEventListener("click", () => { void run(); });
  action.addEventListener("click", () => {
    if (!busy) { box.close(); return; }
    stopping = true;
    action.disabled = true;
    action.dataset.caption = action.textContent = "Stopping…";
    clearTimeout(timer);
    wake?.();
  });
  box.addEventListener("cancel", (event) => { if (busy) event.preventDefault(); }); // Escape closes it only when it is over
  box.addEventListener("keydown", (event) => event.stopPropagation()); // the map's shortcuts wait too
  box.addEventListener("close", () => { if (busy) box.showModal(); else button.focus(); }); // browsers let a second Escape through
  return { run, button, box };
}
