// Finds every place the browser code makes a control (button, input, select, textarea or the summary
// of a disclosure) and the catalog id it is tagged with. Used by tests/js/controls.test.mjs and by
// scripts/controls_report.mjs, so both read the code the same way.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EARTH = path.join(ROOT, "app/views/static/earth");
const PAGE = path.join(ROOT, "app/views/templates/earth.html");

// The ways the code makes a control. `button("` is the helper in stories.js, which takes the id first.
const SITE = /\b(?:el|make|element)\("(?:button|input|select|textarea|summary)"|document\.createElement\("(?:button|input|select|textarea|summary)"\)|<(button|input|select|textarea|summary)\b|(?<![\w.])button\("/g;
const ID = String.raw`"[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+"|[A-Za-z_$][\w$]*`;
// What may stand right after a site: the id as the first attribute, or (stories.js) the first argument.
const AFTER = new RegExp(String.raw`^[^,]*,\s*\{\s*"data-control":\s*(${ID})|^button\((${ID}),`);
// What may stand right before it: control(id, ...) around the call.
const BEFORE = new RegExp(String.raw`\bcontrol\((${ID}),\s*$`);
// Ids written out in full anywhere: as a tag, or handed to a helper that tags with it.
const LITERAL = /(?:"data-control":\s*|data-control=|\bcontrol\(|\b(?:switchRow|chips|toggle|button|field)\()"([a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+)"/g;

export function sourceFiles() {
  return [...fs.readdirSync(EARTH).filter((name) => name.endsWith(".js")).sort().map((name) => path.join(EARTH, name)), PAGE];
}

/** Every control site in `files`: { file, line, tag, id } with id null when it is untagged. */
export function controlSites(files = sourceFiles()) {
  const sites = [];
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    const name = path.relative(ROOT, file);
    for (const match of src.matchAll(SITE)) {
      if (match[0] === 'button("' && !file.endsWith("stories.js")) continue;
      const at = match.index;
      const line = src.slice(0, at).split("\n").length;
      let id = null;
      if (match[1]) {
        const tag = src.slice(at, src.indexOf(">", at));
        id = /\bdata-control="([^"]+)"/.exec(tag)?.[1] ?? null;
      } else {
        const lineStart = src.lastIndexOf("\n", at) + 1;
        const after = AFTER.exec(src.slice(at, at + 400));
        const before = BEFORE.exec(src.slice(lineStart, at));
        id = (after?.[1] ?? after?.[2] ?? before?.[1] ?? null);
      }
      sites.push({ file: name, line, code: match[0], id: id && id.startsWith('"') ? id.slice(1, -1) : id, literal: Boolean(id?.startsWith('"') || match[1]) });
    }
  }
  return sites;
}

/** Every id written out in full in `files`. */
export function literalIds(files = sourceFiles()) {
  const ids = new Set();
  for (const file of files) for (const match of fs.readFileSync(file, "utf8").matchAll(LITERAL)) ids.add(match[1]);
  return ids;
}

/** The names of the assistant's actions: its own (assistant.js) and those main.js adds. */
export function assistantActions() {
  const names = new Set();
  const read = (name) => fs.readFileSync(path.join(EARTH, name), "utf8");
  const blocks = [/const ACTIONS = \{\n([\s\S]*?)\n {2}\};/.exec(read("assistant.js"))?.[1], /assistant\.extend\(\{\n([\s\S]*?)\n {2}\}\);/.exec(read("main.js"))?.[1]];
  for (const block of blocks) for (const match of (block ?? "").matchAll(/^ {4}([a-z_]+):/gm)) names.add(match[1]);
  return names;
}
