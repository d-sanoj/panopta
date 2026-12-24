// Every single-key shortcut in one place, and the "?" panel that lists them.
//
// Keys go to the page only when no text field has focus and no Cmd, Ctrl or Alt is held (those chords
// belong to the browser; Ctrl/Cmd+K goes to the search box). Shift is not a chord, except Shift+N.
// The key set follows MIT-licensed prior work (THIRD_PARTY_NOTICES.md): number keys for visual
// styles, H, D, O, V, F, C, P and N/Shift+N; Panopta adds its own (T, G, W, I, `, ?).

import { Cesium } from "./scene.js";
import { membersAt } from "./smart.js";
import { control } from "./controls.js";

const STYLE_KEYS = { 1: "off", 2: "flir", 3: "nvg", 4: "crt", 5: "mono" };

/** The help sheet's rows: [keys, what they do], grouped. Keys handled elsewhere are listed too. */
export const SHORTCUTS = [
  ["General", [
    ["?", "Show or hide this list"],
    ["/  ·  Ctrl K  ·  ⌘ K", "Search places, flights, layers or coordinates"],
    ["Esc", "Close a panel; stop following, riding or touring"],
  ]],
  ["Camera", [
    ["N", "North up"],
    ["Shift N", "Lock north up (press again to release)"],
    ["T", "Tilt between 2D and 3D"],
    ["O", "Orbit the point at the centre (press again to stop)"],
    ["G", "Whole Earth"],
    ["+  −", "Zoom in and out"],
  ]],
  ["Layers and panels", [
    ["F", "Open or close the On the map panel"],
    ["C", "Traffic cameras for this area on or off"],
    ["W", "Wind particles on or off"],
    ["I", "Import a GeoJSON, GPX, KML or KMZ file"],
    ["L", "World clock: move the time of day, satellites and radar"],
    ["M", "Military context: aircraft, vessels and bases within 250 km"],
    ["U", "Can I fly a drone at the view centre? (US, FAA data)"],
    ["R", "Radio tuner: the stations in view on a dial ([ and ] to tune)"],
    ["S", "Sonar sweep over the tracked contacts"],
    ["P", "Copy the latitude and longitude under the pointer"],
  ]],
  ["Display", [
    ["1 – 5", "Visual style: normal, thermal, night vision, CRT, black and white"],
    ["V", "Clean view: hide every panel and bar"],
    ["H", "Camera telemetry"],
    ["D", "Labels on map features"],
    ["`", "Frame rate"],
  ]],
];

/** Which action a key event asks for, or null. Pure, so it can be tested without a page. */
export function actionFor(event) {
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  const key = event.key;
  if (key === "?") return "help";
  if (key === "`" || event.code === "Backquote") return "fps";
  if (STYLE_KEYS[key]) return `style:${STYLE_KEYS[key]}`;
  if (key === "+" || key === "=") return "zoomIn";
  if (key === "-" || key === "_") return "zoomOut";
  switch (key.toLowerCase()) {
    case "n": return event.shiftKey ? "northLock" : "north";
    case "t": return "tilt";
    case "o": return "orbit";
    case "g": return "wholeEarth";
    case "f": return "layers";
    case "c": return "cameras";
    case "w": return "wind";
    case "i": return "import";
    case "l": return "clock";
    case "m": return "awareness";
    case "u": return "droneCheck";
    case "r": return "radio";
    case "s": return "sonar";
    case "p": return "copyPoint";
    case "v": return "clean";
    case "h": return "hud";
    case "d": return "detection";
    default: return null;
  }
}

const isTyping = (target) => Boolean(target?.closest?.("input, textarea, select, [contenteditable], [contenteditable=true]"));

export function createShortcuts(app, { say = () => {} } = {}) {
  const { earth, layers, nav, scenes, weather, tactical, optics, ui, imports, clockUI, awareness, droneCheck, radioTuner, sonar } = app;
  const { viewer, scene } = earth;
  const camera = viewer.camera;
  let pointer = null;
  let northLocked = false;
  let orbiting = false;

  // --- Help sheet -----------------------------------------------------------------------------
  const sheet = document.createElement("div");
  sheet.className = "shortcut-sheet";
  sheet.hidden = true;
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "false");
  sheet.setAttribute("aria-label", "Keyboard shortcuts");
  const card = document.createElement("div");
  card.className = "shortcut-card";
  const head = document.createElement("header");
  const title = document.createElement("h2");
  title.textContent = "Keyboard shortcuts";
  const closeButton = control("shortcuts.close", document.createElement("button"));
  closeButton.type = "button";
  closeButton.className = "icon-button box-close";
  closeButton.setAttribute("aria-label", "Close shortcuts");
  closeButton.textContent = "×";
  closeButton.addEventListener("click", () => help(false));
  head.append(title, closeButton);
  const grid = document.createElement("div");
  grid.className = "shortcut-grid";
  for (const [group, rows] of SHORTCUTS) {
    const section = document.createElement("section");
    const h3 = document.createElement("h3");
    h3.textContent = group;
    const list = document.createElement("dl");
    for (const [keys, text] of rows) {
      const dt = document.createElement("dt");
      for (const part of keys.split(/\s{2}·\s{2}/)) {
        if (dt.childNodes.length) dt.append(" or ");
        for (const k of part.split(/\s+(?=\S)/)) {
          // Words such as "Hold" and the dash in "1 – 5" are plain text; everything else is a key.
          if (k === "Hold" || k === "–") { dt.append(` ${k} `); continue; }
          const kbd = document.createElement("kbd"); kbd.textContent = k; dt.append(kbd);
        }
      }
      const dd = document.createElement("dd");
      dd.textContent = text;
      list.append(dt, dd);
    }
    section.append(h3, list);
    grid.append(section);
  }
  const foot = document.createElement("p");
  foot.className = "shortcut-foot";
  foot.textContent = "Shortcuts are paused while you type in a box.";
  card.append(head, grid, foot);
  sheet.append(card);
  sheet.addEventListener("click", (event) => { if (event.target === sheet) help(false); });
  document.body.append(sheet);

  // Opened with "?". The owner took the status-bar button away; focus returns to the map when it closes.
  function help(show = sheet.hidden) {
    sheet.hidden = !show;
    if (show) closeButton.focus({ preventScroll: true });
    else if (sheet.contains(document.activeElement)) document.activeElement.blur();
  }

  // --- Actions --------------------------------------------------------------------------------
  function lookAt() {
    const canvas = scene.canvas;
    const centre = camera.pickEllipsoid(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2));
    if (!centre) return null;
    const c = Cesium.Cartographic.fromCartesian(centre);
    return { lat: Cesium.Math.toDegrees(c.latitude), lon: Cesium.Math.toDegrees(c.longitude) };
  }

  function toggleCameras() {
    const on = layers.active().map((st) => st.layer.id).filter((id) => /-cameras$|^alpr$|webcams$/.test(id));
    if (on.length) {
      for (const id of on) layers.setLayer(id, false);
      say(`Cameras off (${on.length} layer${on.length === 1 ? "" : "s"}).`);
      return;
    }
    const known = new Set((layers.catalog ?? []).map((layer) => layer.id));
    const near = membersAt("cameras", lookAt()).filter((id) => !known.size || known.has(id));
    const ids = near.length ? near : ["world-cameras"];
    for (const id of ids) layers.setLayer(id, true);
    say(near.length ? `Cameras on: ${ids.length} source${ids.length === 1 ? "" : "s"} for this area.` : "No local camera feed here; showing world webcams.");
  }

  async function copyPoint() {
    const at = pointer && (scene.pickPositionSupported ? scene.pickPosition(pointer) : null) || (pointer && camera.pickEllipsoid(pointer));
    if (!at) { say("Point at the globe, then press P."); return; }
    const c = Cesium.Cartographic.fromCartesian(at);
    const text = `${Cesium.Math.toDegrees(c.latitude).toFixed(5)}, ${Cesium.Math.toDegrees(c.longitude).toFixed(5)}`;
    try { await navigator.clipboard.writeText(text); say(`Copied ${text}`); } catch { say(`${text} (the browser blocked the clipboard)`); }
  }

  function setNorthLock(on) {
    northLocked = on;
    document.body.classList.toggle("is-north-locked", on);
    if (on) nav.northUp();
    say(on ? "North locked: the map keeps north up. Shift N to release." : "North lock released.");
  }
  // While locked, any turn is put back to north after the camera settles (dragging still pans).
  camera.moveEnd.addEventListener(() => {
    if (!northLocked || Math.abs(Cesium.Math.negativePiToPi(camera.heading)) < 0.003) return;
    camera.setView({ orientation: { heading: 0, pitch: camera.pitch, roll: 0 } });
  });

  function toggleOrbit() {
    if (orbiting || document.body.classList.contains("is-touring")) { scenes.stop(); orbiting = false; return; }
    orbiting = true;
    scenes.orbit();
  }

  const focusButton = control("app.clean", document.createElement("button"));
  focusButton.type = "button";
  focusButton.className = "workspace-focus nav-button";
  focusButton.title = "Clean view (V)";
  focusButton.setAttribute("aria-label", focusButton.title);
  focusButton.setAttribute("aria-pressed", "false");
  focusButton.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/></svg>';
  focusButton.addEventListener("click", () => setClean());
  // With the other view buttons. In clean view those are hidden, so it stands alone in the corner and brings them back.
  const placeFocus = (alone) => { const row = document.querySelector(".nav-controls"); if (alone || !row) document.body.append(focusButton); else row.append(focusButton); };
  placeFocus(false);

  function setClean(on = !document.body.classList.contains("is-clean")) {
    document.body.classList.toggle("is-clean", on);
    const held = document.activeElement === focusButton;
    placeFocus(on);
    if (held) focusButton.focus(); // moving it lets go of it
    focusButton.setAttribute("aria-pressed", String(on));
    if (on) say("Clean view. Press V to bring the panels back.", { ttl: 2400 });
  }

  function style(mode) {
    optics.set(mode);
    ui.paint?.();
  }

  const run = {
    help: () => help(),
    north: () => nav.northUp(),
    northLock: () => setNorthLock(!northLocked),
    tilt: () => nav.toggle3D?.(),
    orbit: toggleOrbit,
    wholeEarth: () => nav.wholeEarth(),
    zoomIn: () => nav.zoomIn(),
    zoomOut: () => nav.zoomOut(),
    layers: () => ui.toggle("active"),
    cameras: toggleCameras,
    wind: () => weather.setWind(!weather.wind),
    import: () => imports?.pick?.(),
    clock: () => clockUI?.open(),
    awareness: () => awareness?.toggle(),
    droneCheck: () => droneCheck?.toggle(),
    radio: () => radioTuner?.toggle(),
    sonar: () => say(sonar?.toggle() ? "Sonar on." : "Sonar off."),
    copyPoint,
    clean: () => setClean(),
    hud: () => tactical.change({ hud: !tactical.settings.hud }),
    detection: () => tactical.change({ detection: !tactical.settings.detection }),
    fps: () => tactical.change({ fps: !tactical.settings.fps }),
  };

  scene.canvas.addEventListener("pointermove", (event) => {
    const rect = scene.canvas.getBoundingClientRect();
    pointer = new Cesium.Cartesian2(event.clientX - rect.left, event.clientY - rect.top);
  });
  scene.canvas.addEventListener("pointerleave", () => { pointer = null; });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!sheet.hidden) { help(false); event.stopPropagation(); return; }
      if (document.body.classList.contains("is-clean")) setClean(false);
      return;
    }
    if (isTyping(event.target)) return;
    const action = actionFor(event);
    if (!action) return;
    // A held key repeats only for zooming.
    if (event.repeat && action !== "zoomIn" && action !== "zoomOut") return;
    event.preventDefault();
    if (action.startsWith("style:")) style(action.slice(6));
    else run[action]?.();
  }, true);

  return { help, setClean, setNorthLock, get northLocked() { return northLocked; }, actionFor, sheet };
}
