import { control } from "./controls.js";

// The dock changes which panel is visible without discarding a selection or rebuilding a conversation.
const entries = [
  ["layers", "Layers", "M2 7l10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5"],
  ["inspect", "Inspect", "M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5 M8 12a4 4 0 1 0 8 0a4 4 0 1 0-8 0"],
  ["imagery", "Time", "M21 12a9 9 0 1 1-9-9a9 9 0 0 1 9 9 M12 6v6l4 2"],
  ["navigate", "Routes", "M5 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6H16a3 3 0 0 1 0 6H8a3 3 0 0 0 0 6h10m0 0-3-3m3 3-3 3"],
  ["tools", "Tools", "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"],
  ["globe", "Settings", "M4 6h16M4 12h16M4 18h16M8 3v6m8 0v6m-6 0v6"],
];

export function createDock(ui, root, menu, refreshLayers) {
  const body = document.body;
  const dock = document.createElement("nav");
  dock.className = "workspace-dock";
  dock.setAttribute("aria-label", "Workspace");
  const drawer = document.querySelector("#drawer");
  const info = document.querySelector(".info-panel");
  const panels = document.querySelector("#panels");
  const extra = ".flight-hud, .awareness-panel, .drone-check, .iss-telemetry";
  const hasDetails = () => !info.hidden || Boolean(panels.querySelector(":is(" + extra + "):not([hidden])"));
  let pane = "layers", inspect = false;
  const active = () => body.classList.contains("layout-new");

  // The inspector occupies its own slot. Changing tools never rebuilds the layer list or closes Ask.
  function paint() {
    const enteringLayers = pane === "layers" && body.dataset.pane !== "layers";
    body.dataset.pane = pane;
    body.classList.toggle("has-inspector", inspect);
    if (enteringLayers) refreshLayers();
    menu.hidden = pane !== "tools";
    for (const button of dock.children) {
      const id = button.dataset.tab;
      button.setAttribute("aria-expanded", String(id === pane || (id === "inspect" && inspect)));
    }
  }

  function open(id) {
    if (id === "inspect" && hasDetails()) {
      inspect = !inspect;
      paint();
      return;
    }
    if (!drawer.hidden) ui.close();
    if (id === "layers" || id === "tools" || !id) {
      pane = id;
      paint();
    } else ui.show(id === "inspect" ? "context" : id);
  }
  for (const [id, name, path] of entries) {
    const button = control("panel.tool", document.createElement("button"));
    if (id === "tools") {
      control("sidebar.more", button);
      button.setAttribute("aria-haspopup", "menu");
    }
    button.type = "button";
    button.dataset.tab = id;
    button.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + path + '"/></svg>';
    button.append(name);
    button.addEventListener("click", () => open(body.dataset.pane === id ? "" : id));
    dock.append(button);
  }
  // On wide screens the dock and the map controls share one thin row at the foot of the map. Elsewhere the row
  // adds no box of its own (display: contents), so both keep their places.
  const row = document.createElement("div");
  row.className = "bottom-row";
  // The coordinate pills lead the row, so the dock follows them at the same spacing however wide they read.
  const readout = document.querySelector("#camera-readout");
  if (readout) row.append(readout);
  row.append(dock);
  const mapControls = document.querySelector(".nav-controls");
  if (mapControls) row.append(mapControls);
  const mapCredit = document.querySelector("#map-attribution");
  if (mapCredit) row.append(mapCredit);
  body.append(row, menu);
  // The top bar ends 8 px before the clock group, whose width follows its text.
  const status = document.querySelector(".statusbar");
  if (status && "ResizeObserver" in window) {
    const measure = () => body.style.setProperty("--top-end", `${Math.round(innerWidth - status.getBoundingClientRect().left + 8)}px`);
    new ResizeObserver(measure).observe(status);
    addEventListener("resize", measure);
    measure();
  }
  const extras = [...document.querySelectorAll(".topbar > :is(#share-view,.top-link,.locale-picker)")];
  // Follow keyboard shortcuts, map picks and programmatic selections as well as dock clicks.
  const observer = new MutationObserver((changes) => {
    if (!active()) return;
    for (const { target } of changes) {
      if (target === drawer) {
        if (!drawer.hidden) {
          const id = document.querySelector('.rail-button[aria-expanded="true"]')?.dataset.id;
          pane = id === "context" ? "inspect" : id || "drawer";
        } else if (!["layers", "tools"].includes(pane)) pane = "";
      } else if (target === info || (target.parentElement === panels && target.matches(extra))) {
        if (!target.hidden) {
          if (pane === "inspect") { ui.close(); pane = "layers"; }
          inspect = true;
        } else if (!hasDetails()) inspect = false;
      } else continue;
      paint();
    }
  });
  observer.observe(drawer, { attributes: true, attributeFilter: ["hidden"] });
  observer.observe(panels, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
  document.addEventListener("pointerdown", ({ target }) => {
    if (!menu.hidden && !menu.contains(target) && !dock.contains(target)) open("");
  });
  document.addEventListener("keydown", (event) => {
    if (!active() || event.key !== "Escape" || event.defaultPrevented) return;
    if (!menu.hidden) open("");
  });
  root.querySelector(".side-close").onclick = () => open("");
  return {
    open,
    show() {
      menu.append(...extras);
      inspect = hasDetails();
      pane = drawer.hidden ? "layers" : "drawer";
      paint();
    },
    hide() {
      document.querySelector(".topbar").append(...extras);
      menu.hidden = true;
      delete body.dataset.pane;
      body.classList.remove("has-inspector");
    },
    count(n) { dock.firstChild.dataset.count = n || ""; },
  };
}
