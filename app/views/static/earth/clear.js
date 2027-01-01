// Clean map, the × among the map controls: takes everything off the map in one press, and can put it back.

import { control } from "./controls.js";
import { t } from "./i18n.js";
import { say } from "./ui.js";

export function createClear({ control: app, layers, nav, info, timemachine, workspace }) {
  const { visuals, globe, placemarks } = app;
  const button = control("map.clear", document.createElement("button"));
  button.type = "button";
  button.className = "nav-button clear-button";
  button.title = "Clean map: take everything off it";
  button.setAttribute("aria-label", "Clean map");
  button.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="m5.5 5.5 13 13m0-13-13 13"/></svg>';
  const row = document.querySelector(".nav-controls"), focus = row.querySelector(".workspace-focus");
  if (focus) focus.before(button); else row.append(button);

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
  return { clear, button };
}
