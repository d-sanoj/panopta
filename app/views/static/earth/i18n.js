// Interface languages. Every module writes its interface in English; this translates the page by
// exact English text (text nodes, aria-label, title, placeholder), including interface that modules
// build later, using the tables in i18n/<locale>.json (scripts/extract_strings.py lists the strings,
// scripts/translate_strings.py fills them). Anything without a translation stays English. Feature
// data (names, readings) is never in the tables, so it is left as the source wrote it.

import { getJSON } from "./net.js";
import { control } from "./controls.js";

export const LOCALES = [
  { id: "en", name: "English" },
  { id: "es", name: "Español" },
  { id: "fr", name: "Français" },
  { id: "de", name: "Deutsch" },
  { id: "hi", name: "हिन्दी" },
  { id: "ja", name: "日本語" },
  { id: "zh-CN", name: "简体中文" },
  { id: "ar", name: "العربية", dir: "rtl" },
  { id: "he", name: "עברית", dir: "rtl" },
  { id: "it", name: "Italiano" },
  { id: "pt", name: "Português" },
  { id: "ru", name: "Русский" },
  { id: "sv", name: "Svenska" },
  { id: "uk", name: "Українська" },
  { id: "zh-Hant", name: "繁體中文" },
];
const ATTRIBUTES = ["aria-label", "title", "placeholder"];
const STORE = "panopta.locale";
const base = new URL("./i18n/", import.meta.url);

let locale = "en";
let table = new Map();
const original = new WeakMap(); // node → its English text; attributes keyed "attr:name"
const listeners = new Set();
let observer = null;

const squash = (text) => text.replace(/\s+/g, " ").trim();

/** The interface language that suits this browser, if it is one we ship. */
function preferred() {
  try {
    const saved = localStorage.getItem(STORE);
    if (saved && LOCALES.some((entry) => entry.id === saved)) return saved;
  } catch { /* storage blocked */ }
  for (const language of navigator.languages || [navigator.language]) {
    const exact = LOCALES.find((entry) => entry.id.toLowerCase() === String(language).toLowerCase());
    if (exact) return exact.id;
    const near = LOCALES.find((entry) => entry.id.split("-")[0] === String(language).split("-")[0]);
    if (near) return near.id;
  }
  return "en";
}

/** Translate one English string (for text a module builds outside the DOM, such as toasts). */
export function t(text) {
  if (locale === "en" || typeof text !== "string") return text;
  return table.get(squash(text)) ?? text;
}

/** Translate a template with named slots, then fill them: tf("Flying to {place}.", { place }). */
export function tf(template, values = {}) {
  return t(template).replace(/\{(\w+)\}/g, (match, name) => (name in values ? String(values[name]) : match));
}

export function currentLocale() { return locale; }
export function languageName(id = locale) { return LOCALES.find((entry) => entry.id === id)?.name ?? "English"; }
export function onLocaleChange(listener) { listeners.add(listener); return () => listeners.delete(listener); }

function translateText(node) {
  const english = original.has(node) ? original.get(node) : node.nodeValue;
  const key = squash(english);
  if (!key || !/[A-Za-z]/.test(key)) return;
  const translated = locale === "en" ? null : table.get(key);
  if (translated) {
    if (!original.has(node)) original.set(node, english);
    const lead = english.match(/^\s*/)[0], trail = english.match(/\s*$/)[0];
    const next = lead + translated + trail;
    if (node.nodeValue !== next) node.nodeValue = next;
  } else if (original.has(node)) {
    // A module replaced the text with new English, or the language went back to English.
    if (locale === "en" && node.nodeValue !== original.get(node)) node.nodeValue = original.get(node);
    original.delete(node);
  }
}

function translateAttributes(element) {
  let saved = original.get(element);
  for (const name of ATTRIBUTES) {
    if (!element.hasAttribute(name)) continue;
    const current = element.getAttribute(name);
    const english = saved?.[name] && current === saved[name].shown ? saved[name].english : current;
    const translated = locale === "en" ? null : table.get(squash(english));
    const shown = translated ?? english;
    if (translated) {
      saved ??= {};
      saved[name] = { english, shown };
      original.set(element, saved);
    } else if (saved?.[name]) {
      delete saved[name];
    }
    if (current !== shown) element.setAttribute(name, shown);
  }
}

function skip(node) {
  const element = node.nodeType === 1 ? node : node.parentElement;
  return !element || element.closest("[data-no-i18n], script, style, textarea, code, pre, .cesium-widget-credits");
}

function translateTree(root) {
  if (!root || skip(root)) return;
  if (root.nodeType === 3) { translateText(root); return; }
  if (root.nodeType !== 1) return;
  translateAttributes(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.nodeType === 1 && node.matches("[data-no-i18n], script, style, textarea, code, pre") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 3) translateText(node);
    else translateAttributes(node);
  }
}

function watch() {
  observer?.disconnect();
  if (locale === "en") return;
  observer = new MutationObserver((records) => {
    observer.disconnect(); // our own edits must not trigger another round
    for (const record of records) {
      if (record.type === "childList") record.addedNodes.forEach(translateTree);
      else if (record.type === "characterData") { original.delete(record.target); translateTree(record.target); }
      else if (record.type === "attributes") translateTree(record.target);
    }
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });
}

/** Switch the interface language (and remember it). Unknown or unreachable tables fall back to English. */
export async function setLocale(id) {
  const entry = LOCALES.find((item) => item.id === id) ?? LOCALES[0];
  let next = new Map();
  if (entry.id !== "en") {
    try {
      const data = await getJSON(new URL(`${entry.id}.json`, base).href);
      next = new Map(Object.entries(data.strings ?? {}));
    } catch (error) {
      console.warn("Interface language unavailable, staying in English", entry.id, error);
      return locale;
    }
  }
  locale = entry.id;
  table = next;
  try { localStorage.setItem(STORE, locale); } catch { /* storage blocked */ }
  document.documentElement.lang = locale;
  document.documentElement.dir = entry.dir ?? "ltr";
  translateTree(document.body);
  document.title = "Panopta";
  watch();
  for (const listener of listeners) listener(locale);
  return locale;
}

/** Start with the saved or browser language. */
export function startI18n() {
  const id = preferred();
  return id === "en" ? Promise.resolve("en") : setLocale(id);
}

/** A compact language picker for the top bar. */
export function localePicker() {
  const select = control("app.language", document.createElement("select"));
  select.className = "locale-picker";
  select.setAttribute("aria-label", "Language of the menus");
  select.dataset.noI18n = "";
  for (const entry of LOCALES) select.append(new Option(entry.name, entry.id, false, entry.id === locale));
  select.addEventListener("change", async () => { select.value = await setLocale(select.value); });
  onLocaleChange((id) => { select.value = id; });
  return select;
}
