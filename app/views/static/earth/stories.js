import { control } from "./controls.js";
const STORE = "panopta.story.v1";
const MAX_CHAPTERS = 16;
const MAX_FILE_BYTES = 1_000_000;

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function button(id, text, action) {
  const node = control(id, element("button", text));
  node.type = "button";
  node.className = "button";
  node.addEventListener("click", action);
  return node;
}

function field(id, label, value, maxlength, update) {
  const row = element("label", label);
  const input = control(id, element("input"));
  input.className = "filter";
  input.maxLength = maxlength;
  input.value = value;
  input.addEventListener("change", () => update(input.value.trim()));
  row.append(input);
  return row;
}

function validate(story) {
  if (story?.app !== "panopta-story" || story.version !== 1 || typeof story.title !== "string"
      || !Array.isArray(story.chapters) || story.chapters.length > MAX_CHAPTERS) {
    throw new Error("Open a Panopta story file with up to 16 chapters.");
  }
  for (const chapter of story.chapters) {
    const scene = chapter?.scene;
    if (typeof chapter?.title !== "string" || typeof chapter.caption !== "string" || scene?.app !== "panopta"
        || !scene.camera || !["lon", "lat", "height", "heading", "pitch"].every((key) => Number.isFinite(scene.camera[key]))
        || Math.abs(scene.camera.lat) > 90 || Math.abs(scene.camera.lon) > 180 || scene.camera.height < 0
        || !Array.isArray(scene.shots) || !Array.isArray(scene.drawings) || !Array.isArray(scene.layers)
        || scene.drawings.some((item) => !item || !["pin", "area", "path", "measure"].includes(item.type)
          || !/^#[a-f\d]{6}$/i.test(item.color) || !Array.isArray(item.points) || item.points.length < (item.type === "pin" ? 1 : item.type === "area" ? 3 : 2)
          || item.points.some((p) => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) || Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90))
        || scene.shots.some((item) => !item || !["lon", "lat", "height", "heading", "pitch", "duration", "hold"].every((key) => Number.isFinite(item[key])))) {
      throw new Error("One of the story’s chapters has an invalid scene.");
    }
  }
  return story;
}

export function createStories({ director, say, player = null }) {
  const panel = element("section");
  panel.className = "viewport-context";
  const caption = element("aside");
  caption.className = "story-caption";
  caption.hidden = true;
  caption.setAttribute("aria-live", "polite");
  document.body.append(caption);
  let story = { app: "panopta-story", version: 1, title: "Untitled story", chapters: [] };
  let selected = 0;
  let loading = false;
  let autoplay = false;
  let timer;
  let pendingImport = null;
  try {
    const stored = JSON.parse(localStorage.getItem(STORE));
    if (stored) story = validate(stored);
  } catch { /* A missing or invalid saved draft leaves a fresh story. */ }

  function store() {
    try { localStorage.setItem(STORE, JSON.stringify(story)); }
    catch { say("Your browser’s story storage is full. Save the story as a file."); }
  }

  function stop() {
    autoplay = false;
    clearTimeout(timer);
    render();
  }

  async function openChapter(index) {
    if (loading || index < 0 || index >= story.chapters.length) return;
    clearTimeout(timer);
    selected = index;
    const chapter = story.chapters[selected];
    loading = true;
    render();
    try {
      await director.restore(structuredClone(chapter.scene));
      caption.replaceChildren(element("strong", chapter.title || `Chapter ${index + 1}`),
        ...(chapter.caption ? [element("p", chapter.caption)] : []),
        button("stories.hide-caption", "Hide caption", () => { caption.hidden = true; }));
      caption.hidden = false;
      if (autoplay && index < story.chapters.length - 1) {
        timer = setTimeout(() => openChapter(index + 1), 5500);
      } else {
        autoplay = false;
      }
    } catch (error) {
      autoplay = false;
      say(`Could not open this chapter. ${error.message}`);
    } finally {
      loading = false;
      render();
    }
  }

  function addChapter() {
    if (loading || story.chapters.length >= MAX_CHAPTERS) return;
    const next = { title: `Chapter ${story.chapters.length + 1}`, caption: "", scene: structuredClone(director.snapshot()) };
    const candidate = { ...story, chapters: [...story.chapters, next] };
    if (new Blob([JSON.stringify(candidate)]).size > MAX_FILE_BYTES) {
      say("This story is too large. Remove drawings or save the scenes individually.");
      return;
    }
    stop();
    story = candidate;
    selected = story.chapters.length - 1;
    store();
    render();
  }

  function download() {
    const blob = new Blob([JSON.stringify(story)], { type: "application/json" });
    if (blob.size > MAX_FILE_BYTES) { say("This story exceeds the 1 MB file limit."); return; }
    const anchor = element("a");
    anchor.href = URL.createObjectURL(blob);
    anchor.download = "panopta-story.json";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 2000);
  }

  function browseFile() {
    const input = control("stories.file", element("input"));
    input.type = "file";
    input.accept = ".json,application/json";
    input.addEventListener("change", async () => {
      const file = input.files[0];
      if (!file) return;
      try {
        if (file.size > MAX_FILE_BYTES) throw new Error("This story file exceeds 1 MB.");
        pendingImport = validate(JSON.parse(await file.text()));
        render();
      } catch (error) {
        say(`Could not open the story. ${error.message}`);
      }
    });
    input.click();
  }

  async function share() {
    const json = new TextEncoder().encode(JSON.stringify(story));
    if (json.length > 36_000) { say("Use Save story file for this large story."); return; }
    const payload = btoa(String.fromCharCode(...json)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const url = new URL(location.pathname, location.origin);
    url.hash = new URLSearchParams({ story: payload, chapter: String(selected + 1) }).toString();
    try {
      await navigator.clipboard.writeText(url.href);
      say("Link to this chapter copied.");
    } catch { window.prompt("Copy story link", url.href); }
  }

  async function fromHash() {
    const hash = new URLSearchParams(location.hash.slice(1));
    const payload = hash.get("story");
    if (!payload) return false;
    try {
      if (payload.length > 48_000) throw new Error("This story link exceeds the share limit.");
      const decoded = Uint8Array.from(atob(payload.replace(/-/g, "+").replace(/_/g, "/")), (byte) => byte.charCodeAt(0));
      story = validate(JSON.parse(new TextDecoder().decode(decoded)));
      const index = (Number(hash.get("chapter")) || 1) - 1;
      await openChapter(Math.max(0, Math.min(story.chapters.length - 1, Math.trunc(index))));
      return true;
    } catch (error) {
      say(`Could not open the story link. ${error.message}`);
      return false;
    }
  }

  function render() {
    const chapter = story.chapters[selected];
    const actions = element("div");
    actions.className = "actions";
    const add = button("stories.capture", "Capture chapter", addChapter);
    add.disabled = loading || story.chapters.length >= MAX_CHAPTERS;
    const open = button("stories.open-file", "Open story file", browseFile);
    open.disabled = loading;
    actions.append(add, open);
    if (chapter) actions.append(button("stories.save", "Save story file", download), button("stories.copy-link", "Copy chapter link", share));
    const nodes = [...(player ? [player.browser(story), element("h3", "Make your own")] : []),
      field("stories.title", "Story title", story.title, 100, (text) => { story.title = text || "Untitled story"; store(); }), actions];
    if (pendingImport) {
      nodes.push(element("p", `${pendingImport.title} · ${pendingImport.chapters.length} chapters`),
        button("stories.use-import", "Use imported story", () => {
          stop();
          story = pendingImport;
          pendingImport = null;
          selected = 0;
          store();
          render();
        }), button("stories.cancel-import", "Cancel import", () => { pendingImport = null; render(); }));
    }
    if (chapter) {
      nodes.push(element("h3", `Chapter ${selected + 1} of ${story.chapters.length}`),
        field("stories.chapter-title", "Chapter title", chapter.title, 100, (text) => { chapter.title = text; store(); }),
        field("stories.caption", "Caption", chapter.caption, 240, (text) => { chapter.caption = text; store(); }));
      const playback = element("div");
      playback.className = "actions";
      const previous = button("stories.previous", "Previous", () => openChapter(selected - 1));
      previous.disabled = loading || selected === 0;
      const play = button("stories.play", autoplay ? "Pause" : "Play story", () => {
        if (autoplay) stop();
        else { autoplay = true; openChapter(selected); }
      });
      play.disabled = loading && !autoplay;
      const next = button("stories.next", "Next", () => openChapter(selected + 1));
      next.disabled = loading || selected + 1 >= story.chapters.length;
      playback.append(previous, play, next);
      nodes.push(playback);
      const list = element("ol");
      for (const [index, entry] of story.chapters.entries()) {
        const row = element("li");
        const choose = button("stories.chapter", entry.title || `Chapter ${index + 1}`, () => { stop(); openChapter(index); });
        choose.disabled = loading;
        if (index === selected) choose.setAttribute("aria-current", "step");
        row.append(choose);
        list.append(row);
      }
      nodes.push(list);
    }
    panel.replaceChildren(...nodes);
  }

  render();
  // Story pins show on the globe while this panel is open.
  if (player) setInterval(() => player.showPins(panel.isConnected && !panel.closest("[hidden]")), 700);
  return { panel, fromHash, render };
}
