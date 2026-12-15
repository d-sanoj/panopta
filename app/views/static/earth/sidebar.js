// The new sidebar: search first, then shelves of topics, with a card for each layer that is on where
// its drawing style and opacity are chosen. It sits where the classic rail and drawer were and can be
// switched back to them at any time (ui.js loads this module only when it is used). The tools that
// are not about layers (directions, 3D, time, Director, keys) open the classic drawer beside it.

import * as icons from "./icons.js";
import { POPULAR, SHELVES, TOPICS } from "./sidebar-topics.js";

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
  const topics = TOPICS.map(([id, name, glyph, shelf, members]) => {
    const extra = layers.catalog.filter((layer) =>
      (id === "satellites" && layer.id.startsWith("sat-")) ||
      (id === "cameras" && layer.category === "Cameras" && !layer.library_family &&
        !["alpr", "commons-photos", "mapillary"].includes(layer.id)));
    const ids = [...new Set([...members, ...extra.map((layer) => layer.id)])].filter((id) => layers.state(id));
    return { id, name, glyph, shelf, members: ids, available: ids.filter((id) => layers.state(id).layer.mode !== "reference") };
  }).filter((topic) => topic.members.length);
  let query = "";
  let shelf = null; // index into SHELVES, or null for the opening list
  let expanded = null; // topic id with its layers listed
  let focus = null; // layer id whose card is open
  let menuOpen = false;

  const icon = (glyph, color, size = 18) => icons.glyphSvg(glyph, color, size) ?? el("span", { class: "side-a-dot", style: `background:${color}`, "aria-hidden": "true" });
  const usable = (st) => st && st.layer.mode !== "reference";
  const onIn = (topic) => topic.available.filter((id) => layers.state(id).selected);

  // --- Skeleton ---------------------------------------------------------------------------------
  const search = el("input", { type: "search", class: "side-a-search", placeholder: `Search ${layers.catalog.filter((l) => l.mode !== "reference").length} layers and topics`,
    "aria-label": "Search layers and topics", oninput: () => { query = search.value.trim().toLowerCase(); paintBody(); } });
  const onMap = el("div", { class: "side-a-on", "aria-label": "On the map" });
  const card = el("section", { class: "side-a-card", hidden: true, "aria-live": "polite" });
  const shelves = el("div", { class: "side-a-shelves", role: "tablist", "aria-label": "Shelves" });
  const body = el("div", { class: "side-a-body" });
  const menu = el("div", { class: "side-a-menu", hidden: true, role: "menu" });
  const tools = el("nav", { class: "side-a-tools", "aria-label": "Tools" },
    ...TOOLS.map((tool) => el("button", { type: "button", class: "side-a-tool", "data-glyph": tool.glyph, onclick: () => ui.toggle(tool.id) }, el("span", { class: "side-a-tool-icon" }), tool.name)),
    el("button", { type: "button", class: "side-a-tool", "data-glyph": "nodes", "aria-haspopup": "menu", onclick: () => { menuOpen = !menuOpen; paintMenu(); } }, el("span", { class: "side-a-tool-icon" }), "More"));
  const root = el("aside", { class: "side-a", "aria-label": "Layers" },
    el("div", { class: "side-a-head" }, search,
      el("button", { type: "button", class: "icon-button side-a-switch", title: "Switch to the classic sidebar", "aria-label": "Switch to the classic sidebar", onclick: () => ui.setLayout("classic") }, "⇆")),
    onMap, card, shelves, body, tools, menu);
  document.body.append(root);

  // --- On the map: one chip per layer that is on ----------------------------------------------
  function countText(st) {
    if (st.status === "loading") return "loading…";
    if (st.status === "zoom") return "zoom in";
    if (st.status === "error") return "error";
    return st.count == null ? "on" : st.count.toLocaleString();
  }

  function paintOnMap() {
    const active = layers.active();
    onMap.hidden = !active.length;
    onMap.replaceChildren(...active.map((st) => el("span", { class: `side-a-chip${focus === st.layer.id ? " is-focus" : ""}${st.status === "error" ? " is-error" : ""}` },
      el("button", { type: "button", class: "side-a-chip-main", title: `${st.layer.name}: choose how it is drawn`, onclick: () => { focus = focus === st.layer.id ? null : st.layer.id; paintOnMap(); paintCard(); } },
        icon(layers.glyphOf(st.layer.id), st.layer.color || "#7be5fb", 15), el("span", {}, st.layer.name), el("small", {}, countText(st))),
      el("button", { type: "button", class: "side-a-chip-x", "aria-label": `Turn off ${st.layer.name}`, onclick: () => layers.setLayer(st.layer.id, false) }, "✕"))));
    if (focus && !layers.state(focus)?.selected) focus = null;
  }

  // --- The card for one layer that is on ------------------------------------------------------
  function paintCard() {
    const st = focus && layers.state(focus);
    card.hidden = !st;
    if (!st) { card.replaceChildren(); return; }
    const { layer } = st;
    const options = layers.styleOptions(layer.id);
    const current = layers.styleOf(layer.id);
    const opacity = Math.round(layers.opacityOf(layer.id) * 100);
    const style = options.length ? el("label", { class: "side-a-field" }, el("span", {}, "Draw as"),
      el("select", { onchange: (event) => layers.setStyle(layer.id, event.target.value) },
        ...options.map((option) => el("option", { value: option.id, selected: option.id === current },
          `${option.id === "icon" && st.renderer ? "Live symbols" : option.name}${option.best ? " (best)" : ""}`)))) : null;
    const sources = (layer.sources ?? []).flatMap((source, index) => [index ? " · " : "", el("a", { href: source.url, target: "_blank", rel: "noopener noreferrer" }, source.name)]);
    card.replaceChildren(
      el("header", { class: "side-a-card-head" }, icon(layers.glyphOf(layer.id), layer.color || "#7be5fb", 20),
        el("strong", {}, layer.name),
        el("button", { type: "button", class: "icon-button", "aria-label": "Close the card", onclick: () => { focus = null; paintOnMap(); paintCard(); } }, "×")),
      el("p", { class: "side-a-meta" }, [countText(st), st.error || st.note || layer.coverage].filter(Boolean).join(" · ")),
      ...[style, legend(layer.id)].filter(Boolean),
      el("label", { class: "side-a-field" }, el("span", {}, "Opacity"),
        el("input", { type: "range", min: 10, max: 100, step: 5, value: opacity, "aria-label": `Opacity of ${layer.name}`,
          onchange: (event) => layers.setOpacity(layer.id, Number(event.target.value) / 100) })),
      el("details", { class: "side-a-about" }, el("summary", {}, "About this layer"),
        el("p", {}, layer.description ?? ""), sources.length ? el("p", { class: "side-a-meta" }, ...sources) : null),
      el("div", { class: "side-a-actions" },
        el("button", { type: "button", class: "button is-quiet", onclick: () => layers.setLayer(layer.id, false) }, "Remove from the map")));
  }

  // A layer that mixes kinds (fuel, hazard, crime, ...) shows which colour and icon is which.
  function legend(id) {
    const kinds = layers.kindsOf(id);
    if (kinds.length < 2) return null;
    return el("ul", { class: "side-a-legend", "aria-label": "Legend" },
      ...kinds.slice(0, 12).map((kind) => el("li", {}, icon(kind.glyph, kind.color, 16),
        el("span", {}, kind.label), el("small", {}, kind.count.toLocaleString()))));
  }

  // --- Shelves and topics -----------------------------------------------------------------------
  function paintShelves() {
    shelves.hidden = Boolean(query);
    shelves.replaceChildren(...SHELVES.map(([name, glyph], index) => el("button", { type: "button", role: "tab", class: "side-a-pill", "aria-selected": String(shelf === index),
      onclick: () => { shelf = shelf === index ? null : index; expanded = null; paintShelves(); paintBody(); } }, icon(glyph, shelf === index ? "#181818" : "#ebe8e1", 14), name)));
  }

  function showTopic(topic, open) {
    expanded = open ? topic.id : null;
    paintBody();
    if (!open) return;
    const row = body.querySelector(`[data-topic="${topic.id}"]`);
    const bounds = body.getBoundingClientRect();
    const rowBounds = row?.getBoundingClientRect();
    if (rowBounds && rowBounds.bottom > bounds.bottom) body.scrollTop += rowBounds.top - bounds.top;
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
    return el("li", { class: `side-a-member${st.selected ? " is-on" : ""}${reference ? " is-reference" : ""}` },
      el("label", { class: "side-a-member-main", title: layer.description ?? "" },
        el("input", { type: "checkbox", checked: st.selected, disabled: reference, "data-focus": `${topicId}/${id}`, onchange: (event) => { layers.setLayer(id, event.target.checked); if (event.target.checked) focus = id; } }),
        icon(layers.glyphOf(id), color, 15), el("span", {}, layer.name)),
      el("small", { title: st.error || layer.access || "" }, reference ? (/add [A-Z0-9_]+ to \.env/.test(layer.access ?? "") ? "needs key" : "info") : st.selected ? countText(st) : ""));
  }

  function topicRow(topic) {
    const on = onIn(topic);
    const color = layers.state(topic.members[0])?.layer.color || "#7be5fb";
    const total = topic.available.length;
    const detail = on.length ? `${on.length} of ${total} on` : `${total} available`;
    const toggle = el("input", { type: "checkbox", checked: on.length > 0,
      disabled: !total, "data-focus": `${topic.id}/toggle`, "aria-label": `Show ${topic.name}`, onchange: (event) => setTopic(topic, event.target.checked) });
    toggle.indeterminate = on.length > 0 && on.length < total;
    const open = expanded === topic.id;
    return el("li", { class: `side-a-topic${on.length ? " is-on" : ""}`, "data-topic": topic.id },
      el("button", { type: "button", class: "side-a-topic-main", "aria-expanded": String(open), "data-focus": `${topic.id}/open`, onclick: () => showTopic(topic, !open) },
        icon(topic.glyph, color, 20), el("span", { class: "side-a-topic-text" }, el("span", {}, topic.name), el("small", {}, detail)),
        el("span", { class: "side-a-chevron", "aria-hidden": "true" }, open ? "⌄" : "›")),
      el("label", { class: "switch side-a-topic-switch", title: toggle.checked ? `Turn off all ${topic.name}` : `Show all ${topic.name}` }, toggle),
      open ? el("div", { class: "side-a-topic-menu" },
        el("div", { class: "side-a-topic-actions" },
          on.length < total ? el("button", { type: "button", class: "link", "data-focus": `${topic.id}/on`,
            onclick: () => setTopic(topic, true) }, "Turn all on") : null,
          on.length ? el("button", { type: "button", class: "link", "data-focus": `${topic.id}/off`,
            onclick: () => setTopic(topic, false) }, "Turn all off") : null),
        el("ul", { class: "side-a-members", "aria-label": `${topic.name} layers` }, ...topic.members.map((id) => memberRow(id, topic.id)))) : null);
  }

  function searchResults() {
    const words = query.split(/\s+/).filter(Boolean);
    const hit = (text) => words.every((word) => text.includes(word));
    const topicHits = topics.filter((topic) => hit(`${topic.name} ${topic.members.map((id) => layers.state(id).layer.name).join(" ")}`.toLowerCase()));
    const layerHits = layers.states.filter((st) => !st.layer.library_family && hit(`${st.layer.name} ${st.layer.description ?? ""} ${st.layer.category}`.toLowerCase()))
      .sort((a, b) => Number(usable(b)) - Number(usable(a))).slice(0, 30);
    return el("div", {},
      topicHits.length ? el("ul", { class: "side-a-topics" }, ...topicHits.map(topicRow)) : null,
      layerHits.length ? el("h3", { class: "side-a-sub" }, "Layers") : null,
      layerHits.length ? el("ul", { class: "side-a-members" }, ...layerHits.map((st) => memberRow(st.layer.id))) : null,
      topicHits.length || layerHits.length ? null : el("p", { class: "drawer-note" }, "Nothing matches. Try another word, or open the Data Library from More."));
  }

  function paintBody() {
    const scroll = body.scrollTop;
    const active = document.activeElement;
    const focusKey = body.contains(active) ? active.dataset.focus : null;
    if (query) body.replaceChildren(searchResults());
    else if (shelf !== null) body.replaceChildren(el("ul", { class: "side-a-topics" }, ...topics.filter((topic) => topic.shelf === shelf).map(topicRow)));
    else {
      const popular = POPULAR.map((id) => topics.find((topic) => topic.id === id)).filter(Boolean);
      body.replaceChildren(el("h3", { class: "side-a-sub" }, "Popular"), el("ul", { class: "side-a-topics" }, ...popular.map(topicRow)),
        el("p", { class: "drawer-note" }, "Pick a shelf above for everything else, or search."));
    }
    if (focusKey) {
      const next = body.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`);
      next?.focus({ preventScroll: true });
    }
    body.scrollTop = scroll;
    shelves.hidden = Boolean(query);
  }

  function paintMenu() {
    menu.hidden = !menuOpen;
    if (!menuOpen) return;
    menu.replaceChildren(...MORE.map(([id, name]) => el("button", { type: "button", role: "menuitem", class: "side-a-menu-item", onclick: () => { menuOpen = false; paintMenu(); ui.toggle(id); } }, name)),
      el("hr"),
      el("button", { type: "button", role: "menuitem", class: "side-a-menu-item", onclick: () => ui.setLayout("classic") }, "Switch to the classic sidebar"));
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
    paintCard();
    paintShelves();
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
      const active = document.activeElement;
      const busy = root.contains(active) && (active.tagName === "SELECT" || active.type === "range");
      paintOnMap();
      if (!busy) paintCard();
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
  // A layer turned on anywhere (search, the assistant, a shared link) gets the card.
  document.addEventListener("earth:layerdata", (event) => { if (!focus && !expanded && event.detail?.id) { focus = event.detail.id; paintOnMap(); paintCard(); } });

  paintAll();
  // The icons come in once their shapes have loaded; until then rows show a coloured dot.
  layers.glyphs().then(() => { if (!root.hidden) paintAll(); });

  return {
    show() { root.hidden = false; paintAll(); },
    hide() { root.hidden = true; menuOpen = false; paintMenu(); },
    focus(id) { focus = id; paintOnMap(); paintCard(); },
    get node() { return root; },
  };
}
