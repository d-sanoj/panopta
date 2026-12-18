// The new sidebar lists every layer by topic. Drawing style and opacity expand beneath the layer row. It sits where the classic rail and drawer were and can be
// switched back to them at any time (ui.js loads this module only when it is used). The tools that
// are not about layers (directions, 3D, time, Director, keys) open the classic drawer beside it.

import * as icons from "./icons.js";
import { hasArchiveDate } from "./layermodel.js";
import { CATEGORIES, PICK_FROM, placeLayers } from "./sidebar-topics.js";

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

const TOOLS = [
  { id: "navigate", name: "Directions", glyph: "compass" },
  { id: "globe", name: "3D", glyph: "globe" },
  { id: "imagery", name: "Time", glyph: "clock" },
];
// The "More" menu: every classic panel that is not a layer group.
const MORE = [
  ["active", "On the map and Smart layers"], ["context", "View context"], ["library", "Data Library"],
  ["workflows", "Analysis workflows"], ["director", "Director"], ["stories", "Stories"], ["keys", "API keys"],
];

export function createSidebar({ layers, ui }) {
  document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: new URL("./sidebar.css", import.meta.url).href }));
  const usable = (st) => st && st.layer.mode !== "reference";
  const topics = placeLayers(layers.catalog).map((topic) => {
    // What can be turned on comes first; entries that only describe a source or need a key follow.
    const groups = topic.groups.map(({ heading, ids }) => ({ heading, ids: [...ids].sort((a, b) => usable(layers.state(b)) - usable(layers.state(a))) }));
    const members = groups.flatMap((group) => group.ids);
    return { ...topic, groups, members, available: members.filter((id) => usable(layers.state(id))) };
  });
  const controls = (ui.tools ?? []).map((tool) => ({ ...tool, id: `tool-${tool.id}`, category: CATEGORIES.findIndex(([name]) => name === tool.category) }));
  let query = "";
  let expanded = null; // topic id with its layers listed
  let focus = null; // layer row whose settings are open
  let infoRow = null;
  let infoTimer = 0;
  let menuOpen = false;

  const icon = (glyph, color, size = 18) => icons.glyphSvg(glyph, color, size) ?? el("span", { class: "side-a-dot", style: `background:${color}`, "aria-hidden": "true" });
  const onIn = (topic) => topic.available.filter((id) => layers.state(id).selected);

  // --- Skeleton ---------------------------------------------------------------------------------
  const search = el("input", { "data-control": "layers.search", type: "search", class: "side-a-search", placeholder: `Search ${layers.catalog.filter((l) => l.mode !== "reference").length} layers and topics`,
    "aria-label": "Search layers and topics", oninput: () => { query = search.value.trim().toLowerCase(); focus = null; closeInfo(); paintOnMap(); paintBody(); } });
  const onMap = el("div", { class: "side-a-on", "aria-label": "On the map" });
  const jumps = el("nav", { class: "side-a-jumps", "aria-label": "Categories" });
  const body = el("div", { class: "side-a-body" });
  const menu = el("div", { class: "side-a-menu", hidden: true, role: "menu" });
  const tools = el("nav", { class: "side-a-tools", "aria-label": "Tools" },
    ...TOOLS.map((tool) => el("button", { "data-control": "panel.tool", type: "button", class: "side-a-tool", "data-glyph": tool.glyph, onclick: () => ui.toggle(tool.id) }, el("span", { class: "side-a-tool-icon" }), tool.name)),
    el("button", { "data-control": "sidebar.more", type: "button", class: "side-a-tool", "data-glyph": "nodes", "aria-haspopup": "menu", onclick: () => { menuOpen = !menuOpen; paintMenu(); } }, el("span", { class: "side-a-tool-icon" }), "More"));
  const root = el("aside", { class: "side-a", "aria-label": "Layers" },
    el("div", { class: "side-a-head" }, search,
      el("button", { "data-control": "app.layout", type: "button", class: "icon-button side-a-switch", title: "Switch to the classic sidebar", "aria-label": "Switch to the classic sidebar", onclick: () => ui.setLayout("classic") }, "⇆")),
    onMap, jumps, body, tools, menu);
  document.body.append(root);

  // --- On the map: one chip per layer that is on ----------------------------------------------
  function countText(st) {
    if (st.status === "loading") return "loading…";
    if (st.status === "zoom") return "zoom in";
    if (st.status === "error") return "error";
    return st.count == null ? "on" : (st.shown ?? st.count).toLocaleString();
  }

  function paintOnMap() {
    if (focus && !layers.state(focus.id)?.selected) focus = null;
    const active = layers.active();
    onMap.hidden = !active.length;
    onMap.replaceChildren(...active.map((st) => el("span", { class: `side-a-chip${focus?.id === st.layer.id ? " is-focus" : ""}${st.status === "error" ? " is-error" : ""}` },
      el("button", { "data-control": "layers.chip-settings", type: "button", class: "side-a-chip-main", title: `${st.layer.name}: choose how it is drawn`, onclick: () => openFromChip(st.layer.id) },
        icon(layers.glyphOf(st.layer.id), st.layer.color || "#7be5fb", 15), el("span", {}, st.layer.name), el("small", {}, countText(st))),
      el("button", { "data-control": "layers.chip-off", type: "button", class: "side-a-chip-x", "aria-label": `Turn off ${st.layer.name}`, onclick: () => layers.setLayer(st.layer.id, false) }, "✕"))));
  }

  const info = el("div", { id: "side-a-layer-info", class: "side-a-layer-info", role: "region", hidden: true,
    onpointerenter: () => clearTimeout(infoTimer), onpointerleave: hideInfoSoon });
  document.body.append(info);

  function closeInfo() {
    clearTimeout(infoTimer);
    if (infoRow) {
      infoRow.setAttribute("aria-expanded", "false");
      repaintSoon();
    }
    infoRow = null;
    info.hidden = true;
  }

  function hideInfoSoon() {
    clearTimeout(infoTimer);
    infoTimer = setTimeout(() => {
      if (!info.contains(document.activeElement)) closeInfo();
    }, 160);
  }

  function showInfo(button, st) {
    clearTimeout(infoTimer);
    if (infoRow === button) return;
    closeInfo();
    infoRow = button;
    button.setAttribute("aria-expanded", "true");
    info.setAttribute("aria-label", button.getAttribute("aria-label"));
    info.replaceChildren(...layerInfo(st).filter(Boolean));
    info.hidden = false;
    const anchor = button.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = info;
    const fitsBeside = anchor.right + width + 8 <= window.innerWidth;
    info.style.left = `${fitsBeside ? anchor.right + 4 : Math.max(8, anchor.right - width)}px`;
    const top = fitsBeside ? anchor.top : anchor.bottom + 4;
    info.style.top = `${top + height <= window.innerHeight - 8 ? top : Math.max(8, fitsBeside ? window.innerHeight - height - 8 : anchor.top - height - 4)}px`;
  }

  body.addEventListener("scroll", closeInfo, { passive: true });
  window.addEventListener("resize", closeInfo);
  document.addEventListener("pointerdown", (event) => {
    if (infoRow && !info.contains(event.target) && !infoRow.contains(event.target)) closeInfo();
  });
  document.addEventListener("focusin", (event) => {
    if (infoRow && event.target !== infoRow && !info.contains(event.target)) closeInfo();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !infoRow) return;
    const trigger = infoRow;
    if (info.contains(document.activeElement)) trigger.focus({ preventScroll: true });
    closeInfo();
  });

  function layerInfo({ layer, error, note }) {
    const coverage = [layer.coverage, layer.access].filter(Boolean).join(" · ");
    const sources = (layer.sources ?? []).flatMap((source, index) => [index ? " · " : "",
      el("a", { href: source.url, target: "_blank", rel: "noopener noreferrer" }, source.name)]);
    return [
      layer.description ? el("p", {}, layer.description) : null,
      coverage ? el("p", { class: "side-a-meta" }, coverage) : null,
      sources.length ? el("p", { class: "side-a-meta" }, ...sources) : null,
      error || note ? el("p", { class: error ? "layer-error" : "side-a-meta" }, error || note) : null,
    ];
  }

  function toggleSettings(id, row) {
    focus = focus?.row === row ? null : { id, row };
    closeInfo();
    paintOnMap();
    paintBody(true);
  }

  function openFromChip(id) {
    const topic = topics.find(item => item.members.includes(id));
    if (!topic) return;
    query = search.value = "";
    expanded = topic.id;
    const row = `${topic.id}/${id}`;
    toggleSettings(id, row);
    if (focus) body.querySelector(`[data-focus="${CSS.escape(row + "/settings")}"]`)?.scrollIntoView({ block: "center" });
  }

  function layerSettings(st, row) {
    const { layer } = st;
    const options = layers.styleOptions(layer.id);
    const current = layers.styleOf(layer.id);
    const opacity = Math.round(layers.opacityOf(layer.id) * 100);
    const style = options.length ? el("label", { class: "side-a-field" }, el("span", {}, "Draw as"),
      el("select", { "data-control": "layers.style", onchange: (event) => layers.setStyle(layer.id, event.target.value) },
        ...options.map((option) => el("option", { value: option.id, selected: option.id === current },
          `${option.id === "icon" && st.renderer ? "Live symbols" : option.name}${option.best ? " (best)" : ""}`)))) : null;
    return el("div", { class: "side-a-card side-a-panel", id: `settings-${row}`, "aria-label": `Settings for ${layer.name}` },
      el("p", { class: "side-a-meta" }, [countText(st), st.error || st.note || layer.coverage].filter(Boolean).join(" · ")),
      ...[style, hasArchiveDate(layer) ? el("label", { class: "side-a-field" }, el("span", {}, "Date (UTC)"),
        el("input", { "data-control": "layers.archive-date", type: "date", value: layers.archiveDay ?? "", max: new Date().toISOString().slice(0, 10), "aria-label": "Archive date (UTC)",
          onchange: (event) => layers.setArchiveDay(event.target.value || null) })) : null, legend(layer.id)].filter(Boolean),
      el("label", { class: "side-a-field" }, el("span", {}, "Opacity"),
        el("input", { "data-control": "layers.opacity", type: "range", min: 10, max: 100, step: 5, value: opacity, "aria-label": `Opacity of ${layer.name}`,
          onchange: (event) => layers.setOpacity(layer.id, Number(event.target.value) / 100) })),
      el("details", { class: "side-a-about" }, el("summary", { "data-control": "layers.about" }, "About this layer"),
        ...layerInfo(st)),
      el("div", { class: "side-a-actions" },
        el("button", { "data-control": "layers.remove", type: "button", class: "button is-quiet", onclick: () => layers.setLayer(layer.id, false) }, "Remove from the map")));
  }

  // A layer that mixes kinds (fuel, hazard, crime, ...) shows which colour and icon is which.
  function legend(id) {
    const kinds = layers.kindsOf(id);
    if (kinds.length < 2) return null;
    return el("ul", { class: "side-a-legend", "aria-label": "Legend" },
      ...kinds.slice(0, 12).map((kind) => el("li", {}, icon(kind.glyph, kind.color, 16),
        el("span", {}, kind.label), el("small", {}, kind.count.toLocaleString()))));
  }

  // --- Categories and topics --------------------------------------------------------------------
  // One icon per category, all in view at once, to jump down the list.
  function paintJumps() {
    jumps.replaceChildren(...CATEGORIES.map(([name, glyph], index) => el("button", { "data-control": "sidebar.jump", type: "button", class: "side-a-jump", title: name, "aria-label": name,
      onclick: () => { const part = sectionAt(index); if (part) body.scrollTop = part.offsetTop; } }, icon(glyph, "currentColor", 16))));
    markJump();
  }

  const sectionAt = (index) => body.querySelector(`[data-category="${index}"]`);

  // Light up the category being read.
  function markJump() {
    jumps.hidden = Boolean(query);
    if (query) return;
    const parts = [...body.querySelectorAll("[data-category]")];
    const atEnd = body.scrollTop > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 2;
    const current = atEnd ? parts.at(-1) : parts.findLast((part) => part.offsetTop <= body.scrollTop + 4);
    [...jumps.children].forEach((button, index) => {
      if (index === Number(current?.dataset.category)) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    });
  }
  body.addEventListener("scroll", markJump, { passive: true });

  function showTopic(topic, open) {
    expanded = open ? topic.id : null;
    focus = null;
    paintOnMap();
    closeInfo();
    paintBody();
    if (!open) return;
    const row = body.querySelector(`[data-topic="${topic.id}"]`);
    const bounds = body.getBoundingClientRect();
    const rowBounds = row?.getBoundingClientRect();
    // The category's name stays at the top of the list, so the row goes below it.
    const heading = row?.closest("section")?.querySelector("h3")?.offsetHeight ?? 0;
    if (rowBounds && rowBounds.bottom > bounds.bottom) body.scrollTop += rowBounds.top - bounds.top - heading;
  }

  function setTopic(topic, on) {
    layers.setLayers(topic.available, on);
    if (on) showTopic(topic, true);
    else paintBody();
  }

  function memberRow(id, topicId = "search") {
    const st = layers.state(id);
    const { layer } = st;
    const reference = !usable(st);
    const color = layer.color || "#7be5fb";
    const row = `${topicId}/${id}`;
    const infoLabel = `About ${layer.name}`;
    const settingsOpen = st.selected && focus?.row === row;
    return el("li", { class: `side-a-member${st.selected ? " is-on" : ""}${reference ? " is-reference" : ""}` },
      el("label", { class: "side-a-member-main", title: layer.description ?? "" },
        el("input", { "data-control": "layers.toggle", type: "checkbox", checked: st.selected, disabled: reference, "data-focus": row, onchange: (event) => layers.setLayer(id, event.target.checked) }),
        icon(layers.glyphOf(id), color, 15), el("span", {}, layer.name)),
      el("small", { title: st.error || layer.access || "" }, reference ? (/add [A-Z0-9_]+ to \.env/.test(layer.access ?? "") ? "needs key" : "info") : st.selected ? countText(st) : ""),
      st.selected ? el("button", { "data-control": "layers.settings", type: "button", class: "side-a-member-settings", "aria-label": `Settings for ${layer.name}`,
        "aria-expanded": String(settingsOpen), "aria-controls": settingsOpen ? `settings-${row}` : null, "data-focus": `${row}/settings`,
        onclick: () => toggleSettings(id, row) }, settingsOpen ? "⌄" : "›") : null,
      el("button", { "data-control": "layers.info", type: "button", class: "side-a-info", "aria-label": infoLabel,
        "aria-expanded": "false", "aria-controls": info.id, "data-focus": `${row}/info`,
        onpointerenter: (event) => { if (event.pointerType === "mouse") showInfo(event.currentTarget, st); },
        onpointerleave: hideInfoSoon,
        onfocus: (event) => { if (event.currentTarget.matches(":focus-visible")) showInfo(event.currentTarget, st); },
        onclick: (event) => {
          showInfo(event.currentTarget, st);
          if (event.detail === 0) info.querySelector("a")?.focus({ preventScroll: true });
        } }, "i"),
      settingsOpen ? layerSettings(st, row) : null);
  }

  // A control that is not a layer: the same row, opening onto its own settings.
  function toolRow(tool) {
    const open = expanded === tool.id;
    const on = tool.on?.() ?? false;
    return el("li", { class: `side-a-topic${on ? " is-on" : ""}`, "data-topic": tool.id },
      el("button", { "data-control": "sidebar.tool-open", type: "button", class: "side-a-topic-main", "aria-expanded": String(open), "data-focus": `${tool.id}/open`,
        onclick: () => { if (!open) tool.opened?.(); showTopic(tool, !open); } },
        icon(tool.glyph, "#ebe8e1", 20), el("span", { class: "side-a-topic-text" }, el("span", {}, tool.name)),
        el("span", { class: "side-a-chevron", "aria-hidden": "true" }, open ? "⌄" : "›")),
      tool.set ? el("label", { class: "switch side-a-topic-switch", title: tool.name }, el("input", { "data-control": "sidebar.tool-switch", type: "checkbox", checked: on,
        "data-focus": `${tool.id}/toggle`, "aria-label": tool.name, onchange: (event) => tool.set(event.target.checked) })) : null,
      open ? el("div", { class: "side-a-topic-menu side-a-panel" }, tool.node) : null);
  }

  function topicRow(topic) {
    const on = onIn(topic);
    const color = layers.state(topic.members[0])?.layer.color || "#7be5fb";
    const total = topic.available.length;
    const detail = on.length ? `${on.length} of ${total} on` : total || "info";
    const pickFrom = PICK_FROM.has(topic.id);
    const toggle = el("input", { "data-control": "sidebar.topic-switch", type: "checkbox", checked: on.length > 0,
      disabled: !total, "data-focus": `${topic.id}/toggle`, "aria-label": `Show ${topic.name}`, onchange: (event) => setTopic(topic, event.target.checked) });
    toggle.indeterminate = on.length > 0 && on.length < total;
    const open = expanded === topic.id;
    return el("li", { class: `side-a-topic${on.length ? " is-on" : ""}`, "data-topic": topic.id },
      el("button", { "data-control": "sidebar.topic-open", type: "button", class: "side-a-topic-main", "aria-expanded": String(open), "data-focus": `${topic.id}/open`, onclick: () => showTopic(topic, !open) },
        icon(topic.glyph, color, 20), el("span", { class: "side-a-topic-text" }, el("span", {}, topic.name), el("small", { title: `${total} to turn on` }, detail)),
        el("span", { class: "side-a-chevron", "aria-hidden": "true" }, open ? "⌄" : "›")),
      pickFrom ? null : el("label", { class: "switch side-a-topic-switch", title: toggle.checked ? `Turn off all ${topic.name}` : `Show all ${topic.name}` }, toggle),
      open ? el("div", { class: "side-a-topic-menu" },
        el("div", { class: "side-a-topic-actions" },
          on.length < total && !pickFrom ? el("button", { "data-control": "sidebar.topic-all-on", type: "button", class: "link", "data-focus": `${topic.id}/on`,
            onclick: () => setTopic(topic, true) }, "Turn all on") : null,
          on.length ? el("button", { "data-control": "sidebar.topic-all-off", type: "button", class: "link", "data-focus": `${topic.id}/off`,
            onclick: () => setTopic(topic, false) }, "Turn all off") : null),
        ...topic.groups.flatMap(({ heading, ids }) => [heading ? el("h4", { class: "side-a-group" }, heading) : "",
          el("ul", { class: "side-a-members", "aria-label": `${heading || topic.name} layers` }, ...ids.map((id) => memberRow(id, topic.id)))])) : null);
  }

  function searchResults() {
    const words = query.split(/\s+/).filter(Boolean);
    const hit = (text) => words.every((word) => text.includes(word));
    const topicHits = topics.filter((topic) => hit(`${topic.name} ${topic.members.map((id) => layers.state(id).layer.name).join(" ")}`.toLowerCase()));
    const layerHits = layers.states.filter((st) => hit(`${st.layer.name} ${st.layer.description ?? ""} ${st.layer.category}`.toLowerCase()))
      .sort((a, b) => Number(usable(b)) - Number(usable(a)));
    const shown = layerHits.slice(0, 40);
    const toolHits = controls.filter((tool) => hit(tool.name.toLowerCase()));
    return el("div", {},
      toolHits.length || topicHits.length ? el("ul", { class: "side-a-topics" }, ...toolHits.map(toolRow), ...topicHits.map(topicRow)) : null,
      layerHits.length ? el("h3", { class: "side-a-sub" }, "Layers") : null,
      layerHits.length ? el("ul", { class: "side-a-members" }, ...shown.map((st) => memberRow(st.layer.id))) : null,
      layerHits.length > shown.length ? el("p", { class: "drawer-note" }, `${layerHits.length - shown.length} more match. Add a word to narrow them down.`) : null,
      toolHits.length || topicHits.length || layerHits.length ? null : el("p", { class: "drawer-note" }, "Nothing matches. Try another word."));
  }

  function paintBody(force = false) {
    if (infoRow) return;
    const scroll = body.scrollTop;
    const active = document.activeElement;
    const inside = body.contains(active);
    // A slider or list being used in a control's panel is left alone; the next change repaints.
    if (!force && inside && active.closest(".side-a-panel") && (active.tagName === "SELECT" || active.type === "range" || active.type === "date")) return;
    const focusKey = inside ? active.dataset.focus : null;
    if (query) body.replaceChildren(searchResults());
    else body.replaceChildren(...CATEGORIES.map(([name], index) => {
      const inside = topics.filter((topic) => topic.category === index);
      const on = inside.reduce((sum, topic) => sum + onIn(topic).length, 0);
      const total = inside.reduce((sum, topic) => sum + topic.available.length, 0);
      return inside.length ? el("section", { "data-category": index, "aria-label": name },
        el("h3", { class: "side-a-sub" }, name, el("small", {}, on ? `${on} of ${total} on` : `${total} layers`)),
        el("ul", { class: "side-a-topics" }, ...inside.map(topicRow), ...controls.filter((tool) => tool.category === index).map(toolRow))) : "";
    }));
    if (focusKey) {
      const next = body.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`);
      next?.focus({ preventScroll: true });
    } else if (inside && active.isConnected) active.focus({ preventScroll: true });
    body.scrollTop = scroll;
    markJump();
  }

  function paintMenu() {
    menu.hidden = !menuOpen;
    if (!menuOpen) return;
    menu.replaceChildren(...MORE.map(([id, name]) => el("button", { "data-control": "sidebar.menu-item", type: "button", role: "menuitem", class: "side-a-menu-item", onclick: () => { menuOpen = false; paintMenu(); ui.toggle(id); } }, name)),
      el("hr"),
      el("button", { "data-control": "app.layout", type: "button", role: "menuitem", class: "side-a-menu-item", onclick: () => ui.setLayout("classic") }, "Switch to the classic sidebar"));
  }
  document.addEventListener("pointerdown", (event) => {
    if (menuOpen && !menu.contains(event.target) && !event.target.closest?.(".side-a-tool")) { menuOpen = false; paintMenu(); }
  });

  function paintToolIcons() {
    for (const button of tools.querySelectorAll(".side-a-tool")) {
      const holder = button.querySelector(".side-a-tool-icon");
      if (!holder.firstChild) { const svg = icons.glyphSvg(button.dataset.glyph, "#ebe8e1", 16); if (svg) holder.append(svg); }
    }
  }

  function paintAll() {
    paintOnMap();
    paintJumps();
    paintBody();
    paintToolIcons();
  }

  // Layers change often (every refresh); repaint at most a few times a second, and never the field
  // being used, so a dragged slider or an open menu is not rebuilt under the pointer.
  let timer = 0;
  let pressing = false;
  function repaintSoon() {
    if (root.hidden) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (pressing) return;
      paintOnMap();
      paintBody();
    }, 150);
  }
  // Keep the pressed control in the DOM until the browser delivers its click.
  body.addEventListener("pointerdown", () => { pressing = true; });
  function releasePress() {
    if (!pressing) return;
    pressing = false;
    repaintSoon();
  }
  window.addEventListener("pointerup", releasePress);
  window.addEventListener("pointercancel", releasePress);
  window.addEventListener("blur", releasePress);
  layers.onChange(repaintSoon);
  for (const tool of controls) tool.onChange?.(repaintSoon);

  paintAll();
  // The icons come in once their shapes have loaded; until then rows show a coloured dot.
  layers.glyphs().then(() => { if (!root.hidden) paintAll(); });

  return {
    show() { root.hidden = false; paintAll(); },
    hide() { closeInfo(); root.hidden = true; menuOpen = false; paintMenu(); },
    focus: openFromChip,
    get node() { return root; },
  };
}
