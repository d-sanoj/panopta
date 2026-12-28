// The "3D model" section of an info card: the same model the globe draws for a satellite, a power station,
// a buoy and so on, turning slowly, with who made it and on what terms. It is loaded only when opened, in the
// one small scene that modelview.js keeps for every card.

import { modelUrl, SATELLITES } from "./boxmodels.js";
import { hideModel, showModel } from "./modelview.js";
import { getJSON } from "./net.js";
import { Cesium } from "./scene.js";
import { siteModel } from "./sitemodels.js";
import { spacecraftModel } from "./spacecraft.js";

const CREDITS = new URL("../models/credits.json", import.meta.url).href; // written by scripts/model_credits.py
const BUILT_HERE = { "wind-turbine": "Wind turbine", "solar-small": "Solar field", "solar-medium": "Solar field", "solar-large": "Solar field",
  starlink: "Starlink", oneweb: "OneWeb" };

/**
 * The model for a card, or null when this thing has none: { url, file (its key in credits.json, null when built
 * here in code), title, real (that very type, not an illustration of its kind), upAxis, stretch }.
 */
export function cardModel(feature, layerId) {
  const p = feature?.properties ?? {};
  if (p["NORAD ID"] !== null && p["NORAD ID"] !== undefined) {
    const { kind, file, url, real } = spacecraftModel(p.title, layerId, p["Size (m)"]);
    return url ? { url, file: `space/${file}`, title: null, real, upAxis: "Y" }
      : { url: () => modelUrl(`sat-${kind}`, SATELLITES[kind]), file: null, title: BUILT_HERE[kind] ?? null, real: false, upAxis: "Z" };
  }
  const spec = siteModel(layerId, p, feature?.geometry?.coordinates?.[1] ?? 0);
  if (!spec) return null;
  // A real iceberg is a thousand times wider than it is high: at that shape a card would show an empty line.
  const stretch = layerId === "icebergs" ? [1, spec.stretch[1] / spec.stretch[0], 0.22] : null;
  return { url: spec.url, file: spec.file ?? null, title: BUILT_HERE[spec.kind] ?? null, real: Boolean(spec.real), upAxis: spec.axes.upAxis, stretch };
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

/** The section's content for `spec` (cardModel): { node, setOpen, stop }. */
export function modelCard(spec) {
  const node = el("div", null, "aircraft-hero"), stage = el("div", null, "aircraft-hero-stage");
  const box = el("div", null, "aircraft-hero-model"), status = el("p", "Loading the model…", "aircraft-hero-status");
  const label = el("p", spec.title, "aircraft-hero-label"), credit = el("p", null, "aircraft-hero-credit");
  label.hidden = !spec.title;
  stage.append(status, box, label);
  node.append(stage, credit);
  let open = false;

  function describe(made) {
    const parts = [el("span", spec.real ? "The same type of craft" : "An illustration of its kind")];
    if (made) {
      label.textContent = made.title;
      label.hidden = false;
      const author = el("a", made.author), terms = made.license_url ? el("a", made.license) : el("span", made.license);
      author.href = made.source;
      if (made.license_url) terms.href = made.license_url;
      for (const link of [author, terms]) if (link.href) { link.target = "_blank"; link.rel = "noopener noreferrer"; }
      parts.push(author, terms);
    } else if (!spec.file) parts.push(el("span", "Drawn by Panopta"));
    credit.replaceChildren(...parts.flatMap((part, i) => (i ? [" · ", part] : [part])));
  }

  function setOpen(next) {
    if (open === next) return;
    open = next;
    if (!open) { hideModel(); return; }
    describe(null);
    if (spec.file) getJSON(CREDITS).then((all) => describe(all?.[spec.file] ?? null), () => {});
    status.hidden = false;
    status.textContent = "Loading the model…";
    showModel(box, { url: typeof spec.url === "function" ? spec.url() : spec.url, stretch: spec.stretch,
      upAxis: Cesium.Axis[spec.upAxis], forwardAxis: Cesium.Axis.X }, { onState: (state) => {
      if (!open) return;
      status.hidden = state === "ready";
      if (state === "failed") status.textContent = "The model could not be drawn here.";
    } });
  }
  return { node, setOpen, stop: () => setOpen(false) };
}
