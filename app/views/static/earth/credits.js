// The Data credits box, behind the "i" at the top right: everyone whose data, models and code Panopta uses, with the terms.
// The list comes from the server (app/services/credits.py). Above it stands what Cesium itself says is on the map now.

import { control } from "./controls.js";
import { getJSON } from "./net.js";

// The sections that are not a group of layers.
const TITLES = {
  base: "Globe, buildings and search", library: "Data Library", transit: "Live transit", bundled: "Bundled data and tools",
  keys: "Services with your own key", special: "Non-commercial and special terms", models: "Spacecraft and site models", software: "Software",
};
const titled = (section) => TITLES[section.name] ?? section.name;

const words = (parts) => parts.map((part) => part.text).join("");

/** The sections with only the rows that hold every word looked for; a section without any is left out. */
export function matching(sections, text) {
  const wanted = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!wanted.length) return sections;
  return sections.map((section) => ({ ...section, rows: section.rows.filter((row) => {
    const said = `${words(row.who)} ${row.use} ${words(row.terms)} ${titled(section)}`.toLowerCase();
    return wanted.every((word) => said.includes(word));
  }) })).filter((section) => section.rows.length);
}

function linked(parts) {
  return parts.map(({ text, url }) => {
    if (!/^https?:\/\//.test(url ?? "")) return document.createTextNode(text);
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = text;
    return link;
  });
}

function drawn(section, open) {
  const box = document.createElement("details"), head = control("app.credits-section", document.createElement("summary"));
  const title = document.createElement("b"), count = document.createElement("span");
  title.textContent = titled(section);
  count.textContent = section.rows.length;
  head.append(title, count);
  box.append(head);
  // The rows are made when their section opens: there are about a thousand.
  const fill = () => {
    if (box.children.length > 1) return;
    const list = document.createElement("ul");
    list.dataset.noI18n = "";
    list.append(...section.rows.map((row) => {
      const item = document.createElement("li"), who = document.createElement("b"), use = document.createElement("span"), terms = document.createElement("i");
      who.append(...linked(row.who));
      use.textContent = row.use;
      terms.append(...linked(row.terms));
      item.append(...[who, use, terms].filter((part) => part.textContent));
      return item;
    }));
    box.append(list);
  };
  box.addEventListener("toggle", () => { if (box.open) fill(); });
  if (open) { fill(); box.open = true; }
  return box;
}

export function createCredits({ api, scene }) {
  const box = document.querySelector("#credits-box"), button = document.querySelector(".credits-button");
  const list = box.querySelector(".credits-list"), find = box.querySelector("input"), now = box.querySelector(".credits-now");
  let sections = null;

  function paint(note = "") {
    const looking = find.value.trim();
    const found = matching(sections ?? [], looking);
    now.hidden = Boolean(looking);
    list.replaceChildren(...found.map((section) => drawn(section, Boolean(looking))));
    if (!found.length) {
      const line = document.createElement("p");
      line.textContent = note || "Nothing here has that name.";
      list.append(line);
    }
  }

  async function open() {
    if (!box.open) box.showModal();
    scene.requestRender(); // Cesium writes its part when it draws a frame
    if (sections) return;
    paint("Loading…");
    try {
      sections = await getJSON(`${api}/credits`);
      paint();
    } catch (error) {
      console.warn("data credits not loaded", error);
      paint("The list could not be loaded. Close this box and open it again.");
    }
  }

  button.addEventListener("click", () => { void open(); });
  box.querySelector(".box-close").addEventListener("click", () => box.close());
  box.addEventListener("click", (event) => { if (event.target === box) box.close(); }); // beside the box
  box.addEventListener("keydown", (event) => event.stopPropagation()); // the map's shortcuts wait
  box.addEventListener("close", () => button.focus());
  find.addEventListener("input", () => { if (sections) paint(); });
  return { open, box };
}
