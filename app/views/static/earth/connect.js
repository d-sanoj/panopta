// The star button beside the search: the prompt that lets an AI app on this computer (Claude Code, for example) work
// this map, ready to copy. Once the app has used it, the same panel says so, lists what the app does and draws, and
// stops it. Nothing is shared before the button is pressed.

import { setBusy } from "./busy.js";
import { control } from "./controls.js";
import { t, tf } from "./i18n.js";
import { connectPrompt, createLiveLink } from "./live.js";
import { clip, stepText } from "./map-tools.js";

const MARK = { waiting: "·", running: "…", done: "✓", failed: "✗" };
const MOST_STEPS = 40, MOST_RESULT = 24000;

/** `tools`, `canvas`, `globe` and `placemarks` are map-control.js's. */
export function createConnect({ tools, canvas, globe, placemarks }, { api, earth }) {
  const button = document.querySelector("#connect-button");
  const panel = document.querySelector("#connect");
  const body = panel.querySelector(".connect-body");
  const make = (tag, className = "", textContent = "") => Object.assign(document.createElement(tag), { className, textContent });
  const press = (id, className, text, run) => {
    const node = control(id, make("button", className, t(text)));
    node.type = "button";
    node.addEventListener("click", run);
    return node;
  };

  const note = make("p", "connect-note");
  note.setAttribute("aria-live", "polite");
  const text = make("pre", "connect-prompt");
  text.tabIndex = 0;
  text.dataset.noI18n = "";
  const copy = press("connect.copy", "button is-primary", "Copy prompt", copyPrompt);
  const renew = press("connect.renew", "button is-primary", "Get a new prompt", () => { void newPrompt(); });
  const stop = press("connect.stop", "button is-quiet", "Stop the connected AI app", () => { live.close(); end(t("The AI app can no longer control this map.")); });
  const clearPins = press("connect.clear-pins", "button is-quiet clear-place-marks", "Clear all pins", placemarks.clear);
  clearPins.hidden = true;
  placemarks.onChange((count) => { clearPins.hidden = count === 0; });
  const steps = make("ol", "connect-steps");
  steps.dataset.noI18n = "";
  const drawings = make("div", "connect-drawings");
  const spoken = make("p", "sr-only");
  spoken.setAttribute("aria-live", "polite");
  const actions = make("div", "connect-actions");
  actions.append(copy, renew, stop, clearPins);
  body.append(note, text, actions, steps, drawings, spoken);

  // --- The prompt and the connection ---------------------------------------------------------------
  // idle: nothing shared. ready: a prompt is waiting to be used. connected: an app has used it. ended: a new one is needed.
  let state = "idle", making = false, expiry = 0, back = 0;

  function show(next, said) {
    state = next;
    note.textContent = said;
    text.hidden = copy.hidden = next !== "ready";
    renew.hidden = next !== "ended";
    stop.hidden = next !== "connected";
    button.classList.toggle("is-connected", next === "connected");
  }

  function end(said) {
    clearTimeout(expiry);
    request?.abort();
    show("ended", said);
  }

  async function newPrompt() {
    if (making) return;
    making = renew.disabled = true;
    try {
      const { code, code_seconds: seconds } = await live.open();
      text.textContent = connectPrompt(code);
      copy.textContent = t("Copy prompt");
      const minutes = Math.round(seconds / 60);
      show("ready", `${tf("Paste this prompt into the other AI app. It works once, within {minutes} minutes.", { minutes })} ${t("The app can then control this map for half an hour.")}`);
      clearTimeout(expiry);
      expiry = setTimeout(() => {
        if (state !== "ready") return;
        live.close();
        end(t("This prompt has expired."));
      }, seconds * 1000);
    } catch (error) {
      end(error.message);
    } finally {
      making = renew.disabled = false;
    }
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(text.textContent);
      copy.textContent = t("Copied");
      clearTimeout(back);
      back = setTimeout(() => { copy.textContent = t("Copy prompt"); }, 2000);
    } catch {
      getSelection()?.selectAllChildren(text);
      note.textContent = t("The browser blocked copying. The prompt is selected: copy it with the keyboard.");
    }
  }

  const live = createLiveLink({ api, carryOut, onEnd: end, onConnected(on) {
    if (on) {
      clearTimeout(expiry);
      show("connected", t("An AI app is connected and can control this map."));
    } else if (state === "connected") {
      live.close();
      end(t("The AI app can no longer control this map."));
    }
  } });

  // --- What the app does -----------------------------------------------------------------------------
  let request = null; // the AbortController of the command under way

  function paintStep(row, call) {
    row.dataset.status = call.status;
    row.title = call.note ?? "";
    row.textContent = `${MARK[call.status]} ${call.label}`;
    body.scrollTop = body.scrollHeight;
  }

  /** Tool calls from the connected app, as the server passed them on, each carried out where the person can see it. */
  async function carryOut({ calls: asked = [] }) {
    if (!asked.length) return { ok: true, state: await tools.look() };
    const mine = request = new AbortController();
    setBusy("connected app", true);
    const calls = asked.map(({ tool, arguments: args }) => ({ name: tool, args, label: stepText(tool, args, tools.titleOf), status: "waiting" }));
    const rows = calls.map((call) => { const row = make("li"); steps.append(row); paintStep(row, call); return row; });
    while (steps.children.length > MOST_STEPS) steps.firstChild.remove();
    try {
      for (const [at, call] of calls.entries()) {
        call.status = "running";
        call.label = stepText(call.name, call.args, tools.titleOf); // an earlier call of this command may have made what it names
        paintStep(rows[at], call);
        try {
          call.result = await tools.call(call.name, call.args, { signal: mine.signal });
          call.status = "done";
        } catch (error) {
          Object.assign(call, { status: "failed", note: error.message });
          if (mine.signal.aborted) { paintStep(rows[at], call); throw error; }
        }
        paintStep(rows[at], call);
        mine.signal.throwIfAborted();
      }
      return { ok: calls.every((call) => call.status === "done"), calls: calls.map((call) => ({ tool: call.name, ok: call.status === "done",
        ...(call.status === "done" ? { result: clip(call.result ?? { done: true }, MOST_RESULT) } : { error: call.note }) })), state: await tools.look() };
    } catch (error) {
      const stopped = mine.signal.aborted;
      return { ok: false, code: stopped ? "cancelled" : "failed", note: stopped ? "The person at the map stopped this." : error.message, state: await tools.look() };
    } finally {
      globe.settle();
      if (request === mine) { request = null; setBusy("connected app", false); }
    }
  }

  // --- What was drawn ----------------------------------------------------------------------------------
  // Every drawing is also a list here: what each symbol means, how many there are, and the named things in it, which
  // the keyboard can reach. It goes when the drawing goes.
  const lists = new Map();
  function listDrawing({ added, removed }) {
    if (removed) { lists.get(removed.id)?.remove(); lists.delete(removed.id); return; }
    const details = Object.assign(make("details", "connect-drawing"), { open: added.groups.length <= 12 });
    details.dataset.noI18n = "";
    const summary = control("connect.drawing", make("summary", "", `${t("On the map")}: ${added.title}`));
    const list = make("ul");
    for (const group of added.groups.slice(0, 40)) {
      const row = make("li");
      const symbolOf = (image) => { if (image) row.append(Object.assign(make("img"), { src: image, alt: "", width: 18, height: 18 }), " "); };
      symbolOf(group.image);
      row.append([group.meaning, group.count > 1 ? `(${group.count.toLocaleString()})` : "", group.scale].filter(Boolean).join(" "));
      for (const kind of group.kinds ?? []) { row.append(make("br")); symbolOf(kind.image); row.append(`${kind.name}: ${kind.count.toLocaleString()}`); }
      const named = group.rows.filter((one) => one.text);
      if (named.length && named.length <= 12 && (named.length > 1 || named[0].text !== group.meaning)) {
        const inner = make("ul");
        for (const one of named) {
          const line = make("li");
          const go = control("connect.drawing-go", make("button", "connect-link", `${one.number ? `${one.number}. ` : ""}${one.text.replaceAll("\n", " · ")}`));
          Object.assign(go, { type: "button", title: t("Fly there") });
          go.addEventListener("click", () => { const spot = one.item ? globe.spot(one.item) : one; void earth.flyTo({ lon: spot.lon, lat: spot.lat, height: Math.max(400000, (spot.height ?? 0) * 2), pitch: -90 }); });
          line.append(go);
          inner.append(line);
        }
        row.append(inner);
      }
      list.append(row);
    }
    details.append(summary, list, press("connect.drawing-remove", "connect-link", "Remove from the map", () => canvas.remove(added.id)));
    lists.set(added.id, details);
    drawings.append(details);
    spoken.textContent = `${t("Drawn on the map")}: ${added.title}. ${added.groups.slice(0, 8).map((group) => `${group.meaning}, ${group.count}`).join(". ")}`;
  }

  // --- The panel ---------------------------------------------------------------------------------------
  function open() {
    panel.hidden = false;
    button.setAttribute("aria-expanded", "true");
    if (state === "idle" || state === "ended") void newPrompt();
  }
  /** Hiding the panel does not end the connection: the app goes on working while the person looks at the map. */
  function close() {
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
  }
  show("idle", "");
  button.addEventListener("click", () => (panel.hidden ? open() : close()));
  panel.querySelector(".connect-close").addEventListener("click", () => { close(); button.focus(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !event.defaultPrevented && !panel.hidden) close(); });

  return { open, close, listDrawing, carryOut, get prompt() { return text.textContent; }, get state() { return state; } };
}
