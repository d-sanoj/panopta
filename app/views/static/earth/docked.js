// The ships docked at a space station, on the station's card: on the map they are at the very same point.
import { control } from "./controls.js";
import { detailSection } from "./feature-details.js";

/** An open section with a button for each ship (`_docked`, see feeds/orbits.py), or null. `open({ norad, title })` shows its card. */
export function dockedShips(feature, open) {
  const ships = feature.properties?._docked;
  if (!Array.isArray(ships) || !ships.length) return null;
  const row = document.createElement("div");
  row.className = "actions";
  for (const ship of ships) {
    const button = control("card.action", document.createElement("button"));
    Object.assign(button, { type: "button", className: "button", textContent: ship.title });
    button.addEventListener("click", () => open(ship));
    row.append(button);
  }
  const section = detailSection("Docked here", row);
  section.open = true;
  return section;
}
