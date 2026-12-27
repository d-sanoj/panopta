// The Clean map pill, beside MCP: takes everything off the map in one press, and can put it back.

import { t } from "./i18n.js";
import { say } from "./ui.js";

export function createClear({ control, layers, nav, info, timemachine, workspace }) {
  const { visuals, globe, placemarks } = control;
  const pill = document.createElement("div");
  pill.className = "clear";
  pill.innerHTML = `<button type="button" class="connect-button clear-button" data-control="map.clear"></button>`;
  const button = pill.firstElementChild;
  button.textContent = t("Clean map");
  button.title = t("Take everything off the map");
  document.querySelector(".topbar .mcp").after(pill);

  function clear() {
    const on = layers.active().map((state) => state.layer.id), drawn = visuals.list().map(({ id }) => visuals.get(id)), found = globe.shown;
    const open = info.current, drawRoute = nav.clearRoute(), pins = placemarks.clear(), dated = timemachine.clear();
    visuals.clear();
    if (found.length) globe.hide(found);
    if (on.length) layers.setLayers(on, false);
    if (open) info.close();
    const taken = on.length || drawn.length || found.length || drawRoute || pins.length || dated;
    if (!taken) { say(t(open ? "Map cleaned." : "The map is already clean.")); return; }
    say(t("Map cleaned."), { ttl: 8000, action: { label: t("Undo"), run() {
      if (found.length) workspace.undoLast();
      if (on.length) layers.setLayers(on, true);
      drawRoute?.();
      dated?.();
      pins.forEach(placemarks.mark);
      // One the globe could not draw stays away; the others come back.
      for (const one of drawn) if (!one.error) visuals.restore(one).catch((error) => console.warn(`${one.title} could not be drawn again`, error));
    } } });
  }
  button.addEventListener("click", clear);
  return { clear, pill };
}
