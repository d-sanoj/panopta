// The Control Finder against everyday requests. finder-sentences.json was used while writing the catalog's
// everyday words; finder-heldout.json was written afterwards and never tuned on, so it is the honest measure.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { hintsFor, keylessStep, rank, stem, switchDirection, tokens } from "../../app/views/static/earth/agent-finder.js";
import { ACTION_ENTRIES, BY_ACTION, BY_ID, actionsOf } from "../../app/views/static/earth/control-catalog.js";
import { assistantActions } from "../../scripts/control_sites.mjs";

const rows = (name) => JSON.parse(fs.readFileSync(new URL(`./data/${name}`, import.meta.url), "utf8"));
// A control and the action that does the same thing are the same answer.
const same = (id, want) => id === want
  || actionsOf(BY_ID.get(want) ?? {}).includes(id.replace(/^do\./, ""))
  || actionsOf(BY_ID.get(id) ?? {}).includes(want.replace(/^do\./, ""));

function measure(name) {
  let first = 0, top3 = 0, keyless = 0;
  const wrong = [];
  for (const [said, want] of rows(name)) {
    const ranked = rank(said, { limit: 10 });
    const at = ranked.findIndex(({ entry }) => same(entry.id, want));
    if (at === 0) first++;
    if (at >= 0 && at < 3) top3++;
    const step = keylessStep(said, ranked);
    if (step && same(step.control, want)) keyless++;
    else if (step) wrong.push(`${said} → ${step.control}`);
  }
  return { n: rows(name).length, first, top3, keyless, wrong };
}

test("stemming and words", () => {
  assert.equal(stem("buildings"), "build");
  assert.equal(stem("glowing"), "glow");
  assert.deepEqual(tokens("Show the 3 D Buildings!"), ["3d", "build"]);
  assert.equal(switchDirection("turn off the sea floor"), false);
  assert.equal(switchDirection("show frames per second"), true);
  assert.equal(switchDirection("frame rate"), undefined);
});

test("the Finder ranks the right control or action first for everyday requests", () => {
  const tuned = measure("finder-sentences.json");
  assert.ok(tuned.first / tuned.n >= 0.95 && tuned.top3 === tuned.n, JSON.stringify(tuned));
  const unseen = measure("finder-heldout.json");
  // Measured when written: 26 of 30 first, 29 of 30 in the top three.
  assert.ok(unseen.first / unseen.n >= 0.8 && unseen.top3 / unseen.n >= 0.9, JSON.stringify(unseen));
  // Acting with no model must never pick the wrong control: when unsure it leaves the task to the model.
  assert.deepEqual([...tuned.wrong, ...unseen.wrong], []);
  assert.ok(tuned.keyless + unseen.keyless >= 30);
});

test("a step with no model only for a clear press or switch", () => {
  assert.deepEqual(keylessStep("turn off the sea floor"), { kind: "control", control: "globe.seafloor", value: false, label: "turn off the sea floor", found: "finder" });
  assert.equal(keylessStep("what is the frame rate?"), null);
  assert.equal(keylessStep("set the camera angle to 30 degrees"), null);
  assert.equal(keylessStep("paste my api key"), null);
  assert.equal(keylessStep("hello there"), null);
});

test("hints for the model name a few controls and real tools", () => {
  const hints = hintsFor(rank("make the wind streaks coloured by temperature"));
  assert.ok(hints.controls.length <= 5 && hints.tools.length <= 3);
  assert.equal(hints.controls[0].id, "weather.wind-colour");
  assert.ok(hints.tools.every((name) => BY_ACTION.has(name)));
  assert.ok(!hintsFor(rank("api key")).controls.some((entry) => entry.id.startsWith("keys.") && BY_ID.get(entry.id).user));
});

test("every assistant action and model tool is in the catalog", () => {
  const META = new Set(["find_controls", "use_control"]);
  const actions = [...assistantActions()].filter((name) => !META.has(name));
  assert.deepEqual(actions.filter((name) => !BY_ACTION.has(name)), []);
  assert.deepEqual(ACTION_ENTRIES.map((entry) => entry.action).filter((name) => !actions.includes(name)), []);
  const premium = fs.readFileSync(new URL("../../app/services/feeds/premium.py", import.meta.url), "utf8");
  const tools = [.../^TOOLS = \[\n([\s\S]*?)\n\]/m.exec(premium)[1].matchAll(/^ {4}\("([a-z_]+)",/gm)].map((match) => match[1]);
  assert.ok(tools.length > 30);
  assert.deepEqual(tools.filter((name) => !assistantActions().has(name)), [], "a model tool the browser cannot run");
  assert.deepEqual(tools.filter((name) => !META.has(name) && !BY_ACTION.has(name)), []);
});
