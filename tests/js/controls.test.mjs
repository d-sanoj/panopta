import { test } from "node:test";
import assert from "node:assert/strict";
import { AREAS, BY_ID, CONTROLS, INPUTS, actionsOf, coverage } from "../../app/views/static/earth/control-catalog.js";
import { assistantActions, controlSites, literalIds } from "../../scripts/control_sites.mjs";

const sites = controlSites();

test("every control in the code carries a catalog id", () => {
  const untagged = sites.filter((site) => !site.id).map((site) => `${site.file}:${site.line} ${site.code}`);
  assert.deepEqual(untagged, [], "Tag these with data-control (or control(id, ...)) and add them to control-catalog.js");
  assert.ok(sites.length > 200, `only ${sites.length} controls found: the scanner has stopped seeing them`);
});

test("every id in the code has a catalog entry, and every entry is used", () => {
  const used = literalIds();
  assert.deepEqual([...used].filter((id) => !BY_ID.has(id)).sort(), [], "Add these to control-catalog.js");
  assert.deepEqual(CONTROLS.map((entry) => entry.id).filter((id) => !used.has(id)).sort(), [], "Nothing in the app uses these entries");
});

test("catalog entries are complete and name real assistant actions", () => {
  const actions = assistantActions();
  assert.ok(actions.has("camera") && actions.has("world_clock"), "the action list could not be read");
  assert.equal(BY_ID.size, CONTROLS.length, "ids are unique");
  for (const entry of CONTROLS) {
    assert.match(entry.id, /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/, entry.id);
    assert.ok(entry.area in AREAS, `${entry.id}: unknown area ${entry.area}`);
    assert.ok(INPUTS.includes(entry.input), `${entry.id}: unknown input ${entry.input}`);
    assert.ok(entry.does?.length > 5, `${entry.id}: say what it does`);
    for (const name of actionsOf(entry)) assert.ok(actions.has(name), `${entry.id}: no assistant action ${name}`);
    if (entry.partly) assert.ok(actionsOf(entry).length, `${entry.id}: partly needs an action`);
    if (entry.user || entry.self) assert.equal(actionsOf(entry).length, 0, `${entry.id}: left to the person, so no action`);
    if (entry.input === "file" || entry.input === "secret") assert.ok(entry.user, `${entry.id}: files and secrets stay with the person`);
  }
});

test("coverage counts every target once", () => {
  const counts = coverage();
  const targets = CONTROLS.filter((entry) => !entry.self).length;
  assert.equal(counts.full + counts.partly + counts.missing + counts.user, targets);
  assert.equal(counts.rows.length, Object.keys(AREAS).length);
  const sample = coverage([
    { id: "a.one", area: "view", voice: "camera" },
    { id: "a.two", area: "view", voice: "camera", partly: "not all" },
    { id: "a.three", area: "view", voice: null },
    { id: "a.four", area: "app", voice: null, user: "yours" },
    { id: "a.five", area: "assistant", voice: null, self: true },
  ]);
  assert.deepEqual([sample.full, sample.partly, sample.missing, sample.user], [1, 1, 1, 1]);
});
