// The State Reader, one of the assistant's agents: it says what is on screen now, and nothing else.
//
// Its snapshot has two parts. The app part is the camera, the clock, the open panel, the layers that are
// on and what is selected, followed or listed. The control part reads every element named in the control
// catalog (data-control, see controls.js) that is visible: its value, whether it is switched on and its
// label. Because every control is named, a new control is read with no change here. The Checker compares
// two snapshots to tell whether a step really changed anything.

const RAD = 180 / Math.PI;

/** Whether an element is drawn: in the document, not inside [hidden] or a closed <details>, with a box. */
export function isShown(node) {
  if (!node?.isConnected || node.closest?.("[hidden]")) return false;
  const details = node.parentElement?.closest?.("details:not([open])");
  if (details && !node.closest("summary")) return false;
  return node.getClientRects?.().length > 0;
}

/** One element's state: a value for fields and lists, on or off for switches, and its label. */
export function stateOf(node) {
  const tag = node.tagName;
  const label = (node.getAttribute("aria-label") || node.title || node.textContent || "").trim().replace(/\s+/g, " ").slice(0, 60);
  const state = { label };
  if (tag === "INPUT" && (node.type === "checkbox" || node.type === "radio")) state.on = node.checked;
  else if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") {
    state.value = node.type === "password" ? (node.value ? "(set)" : "") : node.value;
    if (tag === "SELECT") state.text = node.selectedOptions?.[0]?.textContent?.trim() ?? "";
  } else {
    const pressed = node.getAttribute("aria-pressed") ?? node.getAttribute("aria-checked");
    if (pressed === "true" || pressed === "false") state.on = pressed === "true";
    else if (node.classList?.contains("is-on")) state.on = true;
    const expanded = node.getAttribute("aria-expanded");
    if (expanded === "true" || expanded === "false") state.open = expanded === "true";
    if (tag === "DETAILS") state.open = node.open;
  }
  if (node.disabled) state.disabled = true;
  return state;
}

/** Every visible named control: { id: [state, ...] }, one state per element in page order. */
export function readControls(root = document) {
  const out = {};
  for (const node of root.querySelectorAll("[data-control]")) {
    if (!isShown(node)) continue;
    (out[node.dataset.control] ??= []).push(stateOf(node));
  }
  return out;
}

/** What differs between two snapshots, as short paths: "camera", "clock.offset", "controls.globe.labels". */
export function diff(before, after) {
  const changed = [];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
    if (key === "controls" || key === "at") continue;
    const a = before?.[key], b = after?.[key];
    if (a && b && typeof a === "object" && !Array.isArray(a) && key !== "camera") {
      for (const inner of new Set([...Object.keys(a), ...Object.keys(b)])) if (!same(a[inner], b[inner])) changed.push(`${key}.${inner}`);
    } else if (key === "camera") {
      if (cameraMoved(a, b)) changed.push("camera");
    } else if (!same(a, b)) changed.push(key);
  }
  const ca = before?.controls ?? {}, cb = after?.controls ?? {};
  for (const id of new Set([...Object.keys(ca), ...Object.keys(cb)])) if (!same(ca[id], cb[id])) changed.push(`controls.${id}`);
  return changed;
}

/** Camera moves smaller than a few metres or a degree are noise (a settling flight, rounding). */
export function cameraMoved(a, b) {
  if (!a || !b) return a !== b;
  const metres = Math.hypot((a.lat - b.lat) * 111000, (a.lon - b.lon) * 111000 * Math.cos(a.lat / RAD), a.height - b.height);
  const turn = (x, y) => Math.abs(((x - y + 540) % 360) - 180);
  return metres > Math.max(3, a.height * 0.01) || turn(a.heading, b.heading) > 1 || Math.abs(a.pitch - b.pitch) > 1;
}

/** The State Reader for the running app. `read()` is cheap: a few getters and one pass over named controls. */
export function createStateReader(app) {
  const { earth, layers, air, info, results, nav, clock } = app;
  return {
    read() {
      const camera = earth.viewer.camera;
      const at = camera.positionCartographic;
      const open = document.querySelector('.rail-button[aria-expanded="true"]')?.dataset.id ?? null;
      return {
        at: Date.now(),
        camera: { lat: +(at.latitude * RAD).toFixed(5), lon: +(at.longitude * RAD).toFixed(5), height: Math.round(at.height),
          heading: Math.round(camera.heading * RAD), pitch: Math.round(camera.pitch * RAD) },
        clock: clock ? { playing: clock.playing, rate: clock.rate, offset_min: Math.round(clock.offset / 60000) } : null,
        app: {
          panel: open,
          layout: document.body.classList.contains("layout-new") ? "new" : "classic",
          basemap: earth.basemapId ?? null,
          labels: earth.placeNames ?? null,
          following: air?.following ? String(air.following.key) : null,
          selected: info?.current ? String(info.current.feature?.properties?.title ?? info.current.layerId ?? "") : null,
          results: results?.current ? String(results.current.title ?? "") : null,
          route: nav?.routeSummary ? true : false,
        },
        layers: layers.active().map((st) => st.layer.id).sort(),
        controls: readControls(document),
      };
    },
  };
}
