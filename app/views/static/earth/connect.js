// The MCP pill beside the search. Pressed, it offers two things: copy the prompt that connects an MCP client on this
// computer (Claude Code, for example) to this map, and replace that prompt. Once a client has used it, the chat with it
// opens (ask.js), and the pill folds and opens that instead: it shows what is asked, done, drawn and answered, and ends
// the connection. Nothing is shared before the pill is pressed.

import { createAsk } from "./ask.js";
import { setBusy } from "./busy.js";
import { control } from "./controls.js";
import { t, tf } from "./i18n.js";
import { createLiquid } from "./liquid.js";
import { connectPrompt, createLiveLink } from "./live.js";
import { clip, stepText } from "./map-tools.js";
import { say } from "./ui.js";

const MARK = { waiting: "·", running: "…", done: "✓", failed: "✗" };
const REFRESH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 12a8 8 0 1 1-2.34-5.66L20 8.7"/><path d="m20 3.6v5.1h-5.1"/></svg>';
const ARROW = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9.5 6 6 6-6"/></svg>';
const LEAVE_MS = 160; // the words fade first; the liquid takes longer
const MOST_RESULT = 24000;
const KEPT = "panopta.live"; // in sessionStorage, from the moment this tab reloads until it is back

/** `tools`, `visuals`, `globe` and `placemarks` are map-control.js's. */
export function createConnect({ tools, visuals, globe, placemarks, flyToPoints }, { api, earth }) {
  const button = document.querySelector("#connect-button");
  const panel = document.querySelector("#connect");
  const make = (tag, className = "", textContent = "") => Object.assign(document.createElement(tag), { className, textContent });
  const press = (id, className, text, run) => {
    const node = control(id, make("button", className, t(text)));
    node.type = "button";
    node.addEventListener("click", run);
    return node;
  };
  const named = (node, name) => { node.title = t(name); node.setAttribute("aria-label", node.title); return node; };

  // The drop: copy and refresh.
  const copy = press("connect.copy", "connect-copy", "", () => { void copyPrompt(); });
  copy.append(make("span", "", t("Copy prompt")), make("span", "", t("Copied"))); // one over the other, so its width never changes
  const read = named(press("connect.read", "connect-read", "", () => { void unfold(!reading); }), "Show the prompt");
  read.innerHTML = ARROW;
  const line = make("span", "connect-line");
  const renew = named(press("connect.renew", "connect-renew", "", () => { void newPrompt(); }), "Get a new prompt");
  renew.innerHTML = REFRESH;
  const drop = make("div", "connect-drop");
  drop.append(copy, read, line, renew);

  // The card under it, which is only there when it has something to show.
  const problem = make("p", "connect-problem");
  const text = make("pre", "connect-prompt"); // folded away until the arrow is pressed, or the browser does not let the page copy it
  text.tabIndex = 0;
  text.dataset.noI18n = "";
  // For a chat without a terminal. Once added, every new chat in the Claude app has Panopta's tools.
  const addon = make("div", "connect-addon");
  const get = control("connect.addon", make("a", "connect-link", t("Add Panopta to the Claude app")));
  Object.assign(get, { href: `${api}/connect/panopta.mcpb`, download: "panopta.mcpb" });
  const how = make("p", "connect-how", t("Open the downloaded file and press Install. Every new chat then has Panopta."));
  how.hidden = true;
  get.addEventListener("click", () => { how.hidden = false; });
  addon.append(get, how);
  const clearPins = press("connect.clear-pins", "button is-quiet clear-place-marks", "Clear all pins", placemarks.clear);
  clearPins.hidden = true;
  const talk = press("connect.chat", "connect-link", "Show the last conversation", () => { close(); ask.open(); });
  const saveJob = named(press("connect.save-job", "connect-link connect-save", "Save this job", () => { void keepJob(); }), "Save everything of this job to a file: the question, plan, queries, code and answer");
  saveJob.hidden = true;
  const more = make("div", "connect-more");
  more.append(problem, text, addon, talk);
  const fit = () => {
    talk.hidden = ask.empty || ask.shown;
    more.hidden = !problem.textContent && text.hidden && talk.hidden && (clearPins.hidden || state === "connected");
  };
  placemarks.onChange((count) => { clearPins.hidden = count === 0; fit(); });

  const note = make("p", "connect-note sr-only");
  const spoken = make("p", "connect-spoken sr-only");
  for (const node of [note, spoken]) node.setAttribute("aria-live", "polite");
  panel.append(drop, more);
  document.body.append(note, spoken); // heard whether the drop or the chat is open
  const ask = createAsk({ button, send: (typed) => live.ask(typed), disconnect() {
    live.close();
    end(t("The MCP client can no longer control this map."));
  }, async stop() {
    try { await live.halt(); } finally { for (const one of requests) one.abort(); }
  } });
  ask.extras.append(saveJob);
  ask.onChange(() => {
    if (state === "connected") button.setAttribute("aria-expanded", String(ask.shown));
    fit();
  });

  // --- The prompt and the connection ---------------------------------------------------------------
  // idle: nothing shared. ready: a prompt is waiting to be used. connected: a client has used it. ended: a new one is
  // needed, which either button makes.
  let state = "idle", making = null, expiry = 0, back = 0, reading = false;

  function show(next, said, wrong = "") {
    state = next;
    note.textContent = said;
    problem.textContent = wrong;
    copy.classList.remove("is-copied");
    const on = next === "connected";
    button.classList.toggle("is-connected", on);
    button.setAttribute("aria-controls", on ? "ask" : "connect");
    (on ? ask.extras : more).append(clearPins);
    fold();
  }

  function fold() {
    text.hidden = addon.hidden = !reading || state !== "ready";
    read.setAttribute("aria-expanded", String(!text.hidden));
    fit();
  }

  /** Shows the prompt itself, or folds it away. One that no longer works is not worth reading: it is replaced first. */
  async function unfold(wanted) {
    reading = wanted;
    if (wanted && state !== "ready") await newPrompt();
    fold();
  }

  function end(said, wrong = "") {
    clearTimeout(expiry);
    for (const one of requests) one.abort();
    const was = state === "connected";
    show("ended", said, wrong);
    if (!was) return;
    ask.connected(false, wrong);
    button.setAttribute("aria-expanded", "false"); // the chat may stay open to read, but the pill now offers a new prompt
  }

  function newPrompt() {
    return making ??= (async () => {
      renew.classList.add("is-busy");
      try {
        const { code, code_seconds: seconds } = await live.open();
        text.textContent = connectPrompt(code, location.origin);
        const minutes = Math.round(seconds / 60);
        copy.title = `${tf("Paste this prompt into your MCP client. It works once, within {minutes} minutes.", { minutes })} ${t("The client can then control this map until you disconnect it or close this tab.")}`;
        show("ready", copy.title);
        clearTimeout(expiry);
        expiry = setTimeout(() => {
          if (state !== "ready") return;
          live.close();
          end(t("This prompt has expired."));
        }, seconds * 1000);
      } catch (error) {
        end("", error.message);
      } finally {
        making = null;
        renew.classList.remove("is-busy");
      }
    })();
  }

  /** A prompt that was used or has expired is replaced first, so what is copied always works. */
  async function copyPrompt() {
    if (making || state !== "ready") await newPrompt();
    if (state !== "ready") return;
    try {
      await navigator.clipboard.writeText(text.textContent);
      copy.classList.add("is-copied");
      liquid.bump();
      clearTimeout(back);
      back = setTimeout(() => copy.classList.remove("is-copied"), 2000);
    } catch {
      problem.textContent = t("The browser blocked copying. The prompt is selected: copy it with the keyboard.");
      void unfold(true);
      getSelection()?.selectAllChildren(text);
    }
  }

  // The steps of the app's job stand among what it does, so the person sees what it understood and how far it is.
  let heard = 0, skipping = false; // after a reload, the steps of before are told once more
  function showJob({ news = [] }) {
    if (news.length && news.at(-1)[0] < heard) heard = 0; // a server that restarted counts from one again
    for (const [number, said] of news) {
      if (number <= heard) continue;
      heard = number;
      if (!skipping) paintStep(ask.addStep("is-job"), { status: "done", label: said });
    }
    skipping = saveJob.hidden = false;
  }
  async function keepJob() {
    try {
      const job = await live.job(), link = make("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(job, null, 1)], { type: "application/json" }));
      link.download = `panopta-${job.job}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    } catch (error) { say(error.message); }
  }

  const live = createLiveLink({ api, carryOut, onJob: showJob, onTalk(talk) { skipping = false; ask.hear(talk); }, onEnd: (said) => end("", t(said)), onConnected(on) {
    if (on) {
      clearTimeout(expiry);
      close();
      show("connected", t("An MCP client is connected and can control this map."));
      ask.connected(true);
      const free = document.activeElement === document.body || panel.contains(document.activeElement) || document.activeElement === button;
      if (!folded) ask.open({ focus: free });
      folded = false;
      button.setAttribute("aria-expanded", String(ask.shown));
    } else if (state === "connected") {
      live.close();
      end(t("The MCP client can no longer control this map."));
    }
  } });
  // A tab that goes away tells the server at once. If it only reloads, it finds the key of its connection again and goes
  // on with it; if it closes, the server gives the connection up after a moment. The key is written down only for that
  // moment, so a copy of this tab never has it. A tab the browser only puts away for later (persisted) keeps everything.
  let folded = false;
  addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    const on = state === "connected", key = live.leave();
    if (!on || !key) return;
    try { sessionStorage.setItem(KEPT, JSON.stringify({ key, folded: !ask.shown })); } catch { /* storage blocked: the connection ends */ }
  });
  /** Go on with the connection this tab had before it was reloaded. To be called once the map can be worked. */
  async function resume() {
    let kept = null;
    try {
      kept = JSON.parse(sessionStorage.getItem(KEPT));
      sessionStorage.removeItem(KEPT);
    } catch { /* storage blocked, or not ours */ }
    if (!kept?.key || state !== "idle") return;
    folded = Boolean(kept.folded);
    skipping = true;
    if (await live.back(kept.key)) return;
    folded = skipping = false;
    say(t("The MCP connection to this map was lost."));
  }

  // --- What the app does -----------------------------------------------------------------------------
  const requests = new Set(); // the AbortControllers of the commands under way: several specialists may work at once

  function paintStep(row, call) {
    row.dataset.status = call.status;
    row.title = call.note ?? "";
    row.textContent = `${MARK[call.status]} ${call.label}`;
    row.parentElement.scrollTop = row.parentElement.scrollHeight;
  }

  /** Tool calls from the connected app, as the server passed them on, each carried out where the person can see it. */
  async function carryOut({ calls: asked = [] }) {
    if (!asked.length) return { ok: true, state: await tools.look() };
    const mine = new AbortController();
    requests.add(mine);
    setBusy("connected app", true);
    const calls = asked.map(({ tool, arguments: args }) => ({ name: tool, args, label: stepText(tool, args, tools.titleOf), status: "waiting" }));
    const rows = calls.map((call) => { const row = ask.addStep(); paintStep(row, call); return row; });
    try {
      for (const [at, call] of calls.entries()) {
        call.status = "running";
        call.label = stepText(call.name, call.args, tools.titleOf); // an earlier call of this command may have made what it names
        paintStep(rows[at], call);
        try {
          call.result = await tools.call(call.name, call.args, { signal: mine.signal, upload: (blob) => live.upload(blob) });
          const profiles = tools.profilesOf(call.result);
          if (Object.keys(profiles).length) call.profiles = profiles;
          call.status = "done";
        } catch (error) {
          Object.assign(call, { status: "failed", note: error.message });
          if (mine.signal.aborted) { paintStep(rows[at], call); throw error; }
        }
        paintStep(rows[at], call);
        mine.signal.throwIfAborted();
      }
      return { ok: calls.every((call) => call.status === "done"), calls: calls.map((call) => ({ tool: call.name, ok: call.status === "done",
        ...(call.status === "done" ? { result: clip(call.result ?? { done: true }, MOST_RESULT), ...(call.profiles ? { profiles: call.profiles } : {}) } : { error: call.note }) })), state: await tools.look() };
    } catch (error) {
      const stopped = mine.signal.aborted;
      return { ok: false, code: stopped ? "cancelled" : "failed", note: stopped ? "The person at the map stopped this." : error.message, state: await tools.look() };
    } finally {
      globe.settle();
      requests.delete(mine);
      setBusy("connected app", requests.size > 0);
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
    // The view goes to a drawing by itself only once, when none of it is seen. This is the way back to it later.
    const there = visuals.places(added.id).length ? [press("connect.drawing-fly", "connect-link", "Fly there", () => { void flyToPoints(visuals.places(added.id)); }), " "] : [];
    details.append(summary, list, ...there, press("connect.drawing-remove", "connect-link", "Remove from the map", () => visuals.remove(added.id)));
    lists.set(added.id, details);
    ask.addDrawing(details);
    spoken.textContent = `${t("Drawn on the map")}: ${added.title}. ${added.groups.slice(0, 8).map((group) => (group.count > 1 ? `${group.meaning}, ${group.count}` : group.meaning)).join(". ")}`;
  }

  // --- The panel ---------------------------------------------------------------------------------------
  let shown = false, leaving = 0, drawIn = 0;
  function open() {
    if (shown) return;
    shown = true;
    clearTimeout(leaving);
    clearTimeout(drawIn);
    panel.classList.remove("is-leaving");
    reading = false;
    fold();
    panel.hidden = false;
    liquid.set(true, drop);
    button.setAttribute("aria-expanded", "true");
    if (state === "idle" || state === "ended") void newPrompt();
  }
  /** Hiding the panel does not end the connection: the app goes on working while the person looks at the map. */
  function close() {
    if (!shown) return;
    shown = false;
    panel.classList.add("is-leaving");
    drawIn = setTimeout(() => liquid.set(false, drop), 50); // the words are gone before the liquid is
    leaving = setTimeout(() => { panel.hidden = true; }, LEAVE_MS);
    button.setAttribute("aria-expanded", "false");
  }
  const liquid = createLiquid(button);
  show("idle", "");
  for (const near of ["pointerenter", "focus"]) button.addEventListener(near, liquid.warm, { once: true });
  // The liquid follows the words: in every language, the drop is as wide as what it holds.
  new ResizeObserver(() => { if (shown) liquid.set(true, drop); }).observe(drop);
  button.addEventListener("click", () => {
    if (state === "connected") { if (ask.shown) ask.close(); else ask.open(); } else if (shown) close(); else open();
  });
  document.addEventListener("pointerdown", (event) => { if (!button.contains(event.target) && !panel.contains(event.target)) close(); }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || !shown) return;
    if (panel.contains(document.activeElement)) button.focus();
    close();
  });

  return { open, close, resume, listDrawing, carryOut, ask, get prompt() { return text.textContent; }, get state() { return state; } };
}
