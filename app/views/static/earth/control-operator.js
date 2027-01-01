// The Operator uses one control by its catalog name for a connected app, the way a person would, and nothing
// else. It presses buttons, sets switches, picks from lists and fills in fields, then says what the control
// shows afterwards.
//
// A control that is not on screen is first revealed: the Operator opens the panel or the timeline it
// lives in, and remembers where it found it for next time. It refuses controls the catalog leaves to
// the person (files on their computer, secrets), and those marked confirm (they delete or cost money).

import { BY_ID } from "./control-catalog.js";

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

// Two frames, so a panel that was just opened has painted; a hidden page draws no frames, so a short timer
// stands in for them.
const frame = () => new Promise((resolve) => {
  const timer = setTimeout(resolve, 60);
  requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
});
const fold = (text) => String(text ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/×/g, "x").trim();

/** Words that describe an element: its label, title, text, value and the row it sits in. */
export function describeNode(node) {
  const row = node.closest?.("li, tr, .row, .layer-row, label, [role='row']");
  return fold([node.getAttribute?.("aria-label"), node.title, node.textContent, node.value, node.dataset?.id, node.dataset?.mode,
    row && row !== node ? row.textContent : ""].filter(Boolean).join(" ").replace(/\s+/g, " "));
}

/** Pick the element meant: the only one, or the one whose words contain `where`. Exact labels win. */
export function pickNode(nodes, where) {
  if (!nodes.length) return { node: null };
  if (where == null || where === "") return nodes.length === 1 ? { node: nodes[0] } : { node: null, choices: nodes };
  const wanted = fold(where);
  const exact = nodes.filter((node) => fold(stateOf(node).label) === wanted || fold(node.value) === wanted);
  if (exact.length === 1) return { node: exact[0] };
  const loose = nodes.filter((node) => describeNode(node).includes(wanted));
  if (loose.length === 1) return { node: loose[0] };
  return { node: null, choices: loose.length ? loose : nodes };
}

/** The option of a select list meant by `value`: its value or its text exactly; for a bare number among numeric
 *  options ("60" among playback rates), the nearest; otherwise the first whose text contains it. */
export function pickOption(select, value) {
  const wanted = fold(value);
  const options = [...select.options];
  const exact = options.find((option) => fold(option.value) === wanted || fold(option.textContent) === wanted);
  if (exact) return exact;
  const number = Number(wanted.replace(/x$/, ""));
  if (wanted && Number.isFinite(number) && number > 0 && options.length && options.every((option) => Number(option.value) > 0)) {
    return options.reduce((best, option) => (Math.abs(Math.log(Number(option.value) / number)) < Math.abs(Math.log(Number(best.value) / number)) ? option : best));
  }
  return options.find((option) => fold(option.textContent).includes(wanted) || (wanted.length > 1 && fold(option.value).includes(wanted))) ?? null;
}

/** "on", "off", true, false or nothing (flip it) as the state wanted. */
export function wantedState(value, current) {
  if (value === true || value === false) return value;
  const word = fold(value);
  if (["on", "show", "yes", "true", "enable", "open"].includes(word)) return true;
  if (["off", "hide", "no", "false", "disable", "close"].includes(word)) return false;
  return !current;
}

function setField(node, value) {
  // A framework-free page reads the property, and listens for input and change, as with typing.
  node.value = String(value);
  node.dispatchEvent(new Event("input", { bubbles: true }));
  node.dispatchEvent(new Event("change", { bubbles: true }));
}

/** The Operator. `openers` are the places a control can live: [{ name, open() → undo, likely?(id) }]. A place
 *  that says a control is likely there is tried first ("time.speed" in the timeline). */
export function createOperator({ openers = () => [] } = {}) {
  const home = new Map(); // control id → opener name where it was last found

  const shown = (id) => [...document.querySelectorAll(`[data-control="${CSS.escape(id)}"]`)].filter(isShown);

  // Open the panel or bar that holds a control. A closed <details> around it is opened in place.
  async function reveal(id) {
    for (const node of document.querySelectorAll(`[data-control="${CSS.escape(id)}"]`)) {
      const details = node.isConnected && !node.closest("[hidden]") ? node.parentElement?.closest("details:not([open])") : null;
      if (details) { details.open = true; await frame(); if (shown(id).length) return details.querySelector("summary")?.textContent?.trim() ?? "a section"; }
    }
    const places = openers();
    const rank = (place) => (place.name === home.get(id) ? 0 : place.likely?.(id) ? 1 : 2);
    for (const place of [...places].sort((a, b) => rank(a) - rank(b))) {
      const undo = await place.open();
      await frame();
      if (shown(id).length) { home.set(id, place.name); return place.name; }
      await undo?.();
    }
    return null;
  }

  /**
   * Use one control. step: { control, value?, where?, when? }.
   *  value      what to set: on/off for a switch, an option, a number or text.
   *  where      which of several elements with this name (a layer's name, a button's label).
   *  when       press only if the element's label contains this ("Pause" means it is playing now).
   * Returns { ok, note, label, before, after, revealed } or { ok: false, needsConfirm } for a confirm control.
   */
  async function operate(step) {
    const entry = BY_ID.get(step.control);
    if (!entry) throw new Error(`There is no control called “${step.control}”.`);
    if (entry.self) throw new Error("That control belongs to the connection itself.");
    if (entry.user) throw new Error(`That one is yours to do: ${entry.user}.`);
    if (entry.confirm) return { ok: false, needsConfirm: true, note: `${entry.does}: only the person at the map can do this. Ask them to press it.` };

    let nodes = shown(step.control);
    let revealed = null;
    if (!nodes.length) {
      revealed = await reveal(step.control);
      nodes = shown(step.control);
    }
    if (!nodes.length) throw new Error(`“${entry.does}” is not available right now.`);
    // A choice made of buttons (a segmented control): the value names the button.
    const pickBy = entry.input === "choose" && nodes[0].tagName !== "SELECT" ? step.where ?? step.value : step.where;
    const { node, choices } = pickNode(nodes, pickBy);
    if (!node) {
      const names = [...new Set(choices.map((item) => stateOf(item).label).filter(Boolean))].slice(0, 6);
      throw new Error(`Which one? ${names.join(", ")}.`);
    }
    if (node.disabled) throw new Error(`“${entry.does}” is switched off for now.`);
    const before = stateOf(node);
    let note = step.label ? `${step.label}.` : entry.does, already = false;

    switch (entry.input) {
      case "toggle": {
        const want = wantedState(step.value, before.on);
        if (before.on === want) { note = step.already ?? `${step.label ?? entry.does}: already ${want ? "on" : "off"}.`; already = true; }
        else node.click();
        break;
      }
      case "choose": {
        if (node.tagName === "SELECT") {
          const option = pickOption(node, step.value);
          if (!option) throw new Error(`“${step.value}” is not one of the choices: ${[...node.options].map((o) => o.textContent.trim()).slice(0, 8).join(", ")}.`);
          if (node.value !== option.value) setField(node, option.value);
          else already = true;
          note = `${step.label ?? entry.does}: ${option.textContent.trim()}.`;
        } else {
          if (before.on !== true) node.click();
          else already = true;
          note = `${step.label ?? entry.does}: ${before.label}.`;
        }
        break;
      }
      case "range":
      case "number": {
        const number = Number(step.value);
        if (!Number.isFinite(number)) throw new Error(`“${entry.does}” needs a number.`);
        const min = node.min === "" ? -Infinity : Number(node.min), max = node.max === "" ? Infinity : Number(node.max);
        setField(node, Math.min(max, Math.max(min, number)));
        break;
      }
      case "date":
      case "text":
        if (step.value == null) throw new Error(`“${entry.does}” needs something to type.`);
        setField(node, step.value);
        break;
      default: // press
        if (step.when && !fold(before.label).includes(fold(step.when))) { note = step.already ?? `${step.label ?? entry.does}: already done.`; already = true; break; }
        node.click();
    }
    await frame();
    return { ok: true, note, already, label: before.label, before, after: node.isConnected ? stateOf(node) : null, revealed, input: entry.input };
  }

  return { operate, reveal, shown };
}
