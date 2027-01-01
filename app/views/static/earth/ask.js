// The chat with the connected MCP client, beside the map: what the person types goes to the client, which is waiting for
// it (services/talk.py), and its steps, drawings and answers show here. Panopta has no model of its own and answers
// nothing itself. The panel folds into the MCP pill and opens out of it again; folding it ends nothing.

import { control } from "./controls.js";
import { t, tf } from "./i18n.js";

const STATES = { off: "Not connected", arriving: "Connected", listening: "Listening", working: "Working", away: "Not listening" };
const HINTS = {
  off: "Press MCP and paste the prompt again to go on.",
  arriving: "Your MCP client is getting ready to listen.",
  away: "Your MCP client has stopped listening. Any message to it there starts it again.",
};
const MARKS = { waiting: "Not read yet", stopped: "Stopped", unanswered: "No answer came back here. It may be in your MCP client.", lost: "Not delivered. Send it again." };
const icon = (path) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const FOLD = icon('<path d="M6 12h12"/>'), SEND = icon('<path d="M12 19V5.5m-6 6 6-6 6 6"/>');
const STOP = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="3"/></svg>';
const MOST_TALL = 132; // the text field grows to about six lines
const MOST_STEPS = 40;

/** What an answer's plain text means: paragraphs and lists of lines, each a run of { text, bold, code }. Only these are
 * understood, and everything else, HTML and links too, stays the text it is: the words come from outside. */
export function readAnswer(text) {
  const blocks = [];
  let open = null;
  for (const raw of String(text).replaceAll("\r", "").split("\n")) {
    const line = raw.trim();
    if (!line) { open = null; continue; }
    const [, bullet, item] = line.match(/^(?:([-*•]|\d{1,3}[.)])\s+)(.+)$/) ?? [];
    const [, heading] = line.match(/^#{1,6}\s+(.+)$/) ?? [];
    const kind = !item ? "p" : /\d/.test(bullet) ? "ol" : "ul";
    if (!open || open.kind !== kind || heading || open.heading) blocks.push(open = { kind, lines: [], ...(kind === "ol" ? { start: parseInt(bullet, 10) } : {}), ...(heading ? { heading: true } : {}) });
    open.lines.push(heading ? [{ text: heading.replaceAll("**", ""), bold: true }] : runs(item ?? line));
  }
  return blocks;
}

function runs(line) {
  return line.split(/(\*\*[^*]+\*\*|`[^`]+`)/).filter(Boolean).map((part) => (
    /^\*\*[^*]+\*\*$/.test(part) ? { text: part.slice(2, -2), bold: true }
      : /^`[^`]+`$/.test(part) ? { text: part.slice(1, -1), code: true } : { text: part }));
}

const make = (tag, className = "", textContent = "") => Object.assign(document.createElement(tag), { className, textContent });

function written(text) {
  const box = make("div", "ask-answer");
  const words = (into, line) => { for (const { text: said, bold, code } of line) into.append(bold ? make("strong", "", said) : code ? make("code", "", said) : said); };
  for (const { kind, lines, start } of readAnswer(text)) {
    const block = make(kind);
    if (start > 1) block.start = start;
    lines.forEach((line, at) => {
      if (kind !== "p") { const row = make("li"); words(row, line); block.append(row); return; }
      if (at) block.append(make("br"));
      words(block, line);
    });
    box.append(block);
  }
  return box;
}

/** `button` is the MCP pill's. `send(text)`, `stop()` and `disconnect()` are what the person can do; the first two may fail. */
export function createAsk({ button, send, stop, disconnect }) {
  const press = (id, className, name, inside, run) => {
    const node = control(id, make("button", className));
    node.type = "button";
    if (inside) { node.innerHTML = inside; node.title = t(name); node.setAttribute("aria-label", node.title); } else node.textContent = t(name);
    node.addEventListener("click", run);
    return node;
  };
  const panel = Object.assign(make("section", "ask"), { id: "ask", hidden: true });
  panel.setAttribute("aria-label", t("Chat with your MCP client"));
  const head = make("header", "ask-head"), status = make("span", "ask-state");
  status.setAttribute("aria-live", "polite");
  const leave = press("connect.stop", "ask-leave", "Disconnect", "", disconnect);
  leave.title = t("Disconnect the MCP client");
  leave.setAttribute("aria-label", leave.title);
  const fold = press("ask.fold", "icon-button box-close ask-fold", "Put the chat into the MCP button", FOLD, () => { close(); button.focus({ preventScroll: true }); });
  head.append(status, leave, fold);

  const thread = make("div", "ask-thread");
  thread.setAttribute("role", "log");
  thread.tabIndex = 0;
  thread.setAttribute("aria-label", t("Conversation"));
  const intro = make("p", "ask-intro", t("Type here what you want to see. Your MCP client does it on the map, and answers here."));
  thread.append(intro);
  const extras = make("div", "ask-extras");
  const hint = make("p", "ask-hint");
  hint.setAttribute("aria-live", "polite");

  const form = make("form", "ask-form");
  const field = control("ask.text", make("textarea", "ask-text"));
  Object.assign(field, { rows: 1, maxLength: 4000, placeholder: t("Ask for anything on the map") });
  field.setAttribute("aria-label", t("Message to your MCP client"));
  field.dir = "auto";
  const halt = press("ask.stop", "ask-stop", "Stop", STOP, () => { void attempt(stop); });
  const go = press("ask.send", "ask-send", "Send", SEND, () => {});
  go.type = "submit";
  form.append(field, halt, go);
  panel.append(head, thread, extras, hint, form);
  document.body.append(panel);

  let state = "off", problem = "", shown = false, unread = 0, sending = false, moving = null;

  function paint() {
    panel.dataset.state = state;
    status.textContent = t(STATES[state]);
    hint.textContent = problem || t(HINTS[state] ?? "");
    hint.classList.toggle("is-problem", Boolean(problem));
    halt.hidden = state !== "working";
    leave.hidden = state === "off";
    go.disabled = sending || state === "off" || !field.value.trim();
    intro.hidden = thread.children.length > 1;
    button.parentElement.toggleAttribute("data-unread", unread > 0);
  }

  function grow() {
    field.style.height = "auto";
    field.style.height = `${Math.min(MOST_TALL, field.scrollHeight)}px`;
  }

  async function attempt(run) {
    problem = "";
    try { await run(); } catch (error) { problem = error.message; }
    paint();
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = field.value.trim();
    if (!text || sending || state === "off") return;
    sending = true;
    void attempt(async () => {
      try {
        await send(text);
        if (field.value.trim() === text) field.value = ""; // what was typed meanwhile stays
        grow();
      } finally { sending = false; }
    });
    paint();
  });
  field.addEventListener("input", () => { grow(); paint(); });
  field.addEventListener("keydown", (event) => {
    // Enter also ends a word being composed in Japanese or Chinese, which is not sending.
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
  });
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    close();
    button.focus({ preventScroll: true });
  });

  // --- What was said and done ------------------------------------------------------------------------------
  const messages = new Map(); // its number and time, since a server that restarted counts from one again -> its element
  let work = null; // the steps and drawings of what the client is doing now

  /** Follow the end of the conversation, unless the person has scrolled up to read. */
  function following(change) {
    const near = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 60;
    change();
    paint();
    if (near) thread.scrollTop = thread.scrollHeight;
  }
  /** Questions still in line stay at the end; what is done and said for an earlier one goes before them. */
  const place = (node) => thread.insertBefore(node, thread.querySelector('.ask-said[data-state="waiting"]'));

  function finish() {
    if (work?.steps) work.steps.open = false;
    work = null;
  }

  function hear({ state: now, messages: said = [], whole = false }) {
    following(() => {
      state = now;
      const keyOf = ({ id, at }) => `${id} ${at}`, told = new Set(said.map(keyOf));
      if (whole) for (const [key, node] of messages) {
        if (told.has(key) || !["waiting", "given"].includes(node.dataset.state)) continue;
        node.dataset.state = "lost"; // the server no longer has it
        node.lastChild.textContent = t(MARKS.lost);
      }
      for (const one of said) {
        const { who, text, state: mark, at } = one, key = keyOf(one);
        let node = messages.get(key);
        if (!node) {
          node = who === "person" ? make("div", "ask-said") : written(text);
          node.dataset.noI18n = "";
          node.dir = "auto";
          if (who === "person") node.append(make("p", "", text), make("small"));
          else {
            finish();
            if (!shown && at > performance.timeOrigin) unread++; // after a reload, the old ones come again
          }
          messages.set(key, node);
          if (mark === "waiting") thread.append(node); else place(node);
        }
        if (who !== "person") continue;
        if (mark === "given" && node.dataset.state !== "given") {
          finish();
          node.dataset.state = mark;
          place(node);
        }
        node.dataset.state = mark;
        node.lastChild.textContent = t(MARKS[mark] ?? "");
      }
    });
  }

  function current() {
    if (!work) {
      const box = make("div", "ask-work"), steps = make("details", "ask-steps"), summary = control("ask.steps", make("summary"));
      const list = make("ol", "connect-steps"), drawings = make("div", "connect-drawings");
      list.dataset.noI18n = "";
      Object.assign(steps, { hidden: true, open: true });
      steps.append(summary, list);
      box.append(steps, drawings);
      place(box);
      work = { box, steps, summary, list, drawings, count: 0 };
    }
    return work;
  }

  /** A row for a step the client takes. The caller writes in it. */
  function addStep(className = "") {
    const row = make("li", className);
    following(() => {
      const { steps, summary, list } = current();
      steps.hidden = false;
      list.append(row);
      work.count++;
      while (list.children.length > MOST_STEPS) list.firstChild.remove();
      summary.textContent = tf("Steps: {count}", { count: work.count });
    });
    return row;
  }

  // --- Opening and folding ---------------------------------------------------------------------------------
  const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** Where the panel is when it is inside the pill. */
  function inside() {
    const pill = button.getBoundingClientRect(), box = panel.getBoundingClientRect();
    if (!pill.width || !box.width) return "none";
    const x = pill.left + pill.width / 2 - box.left - box.width / 2, y = pill.top + pill.height / 2 - box.top - box.height / 2;
    return `translate(${x}px, ${y}px) scale(${pill.width / box.width}, ${pill.height / box.height})`;
  }

  function open({ focus = true } = {}) {
    if (!shown) {
      moving?.cancel();
      shown = true;
      unread = 0;
      panel.hidden = false;
      paint();
      grow();
      thread.scrollTop = thread.scrollHeight;
      moving = panel.animate(calm() ? [{ opacity: 0 }, { opacity: 1 }] : [{ transform: inside(), opacity: 0 }, { opacity: 1, offset: 0.45 }, { transform: "none", opacity: 1 }],
        { duration: calm() ? 120 : 380, easing: "cubic-bezier(0.2, 0.9, 0.25, 1)" });
      changed();
    }
    if (focus) field.focus({ preventScroll: true });
  }

  function close() {
    if (!shown) return;
    moving?.cancel();
    shown = false;
    const run = moving = panel.animate(calm() ? [{ opacity: 1 }, { opacity: 0 }] : [{ transform: "none", opacity: 1 }, { opacity: 0.9, offset: 0.6 }, { transform: inside(), opacity: 0 }],
      { duration: calm() ? 100 : 260, easing: "cubic-bezier(0.5, 0, 0.8, 0.4)" });
    run.onfinish = () => {
      if (moving !== run) return;
      panel.hidden = true;
      if (!calm()) button.animate([{ transform: "scale(1)" }, { transform: "scale(1.07)" }, { transform: "scale(1)" }], { duration: 260, easing: "ease-out" }); // the pill swallows it
    };
    changed();
  }

  let changed = () => {};
  paint();
  return {
    open, close, hear, addStep, extras,
    /** Where the lists of what was drawn go: with the steps that drew it. */
    addDrawing(node) { following(() => current().drawings.append(node)); },
    /** The connection came or went. `said` is why, when something is wrong. */
    connected(on, said = "") {
      state = on ? "arriving" : "off";
      problem = said;
      if (!on) finish();
      paint();
    },
    onChange(run) { changed = run; },
    get shown() { return shown; },
    get empty() { return thread.children.length < 2; },
    get state() { return state; },
  };
}
