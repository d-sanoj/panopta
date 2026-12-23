import { test } from "node:test";
import assert from "node:assert/strict";
import { AREAS, BY_ID, CONTROLS, INPUTS, coverage } from "../../app/views/static/earth/control-catalog.js";
import { controlSites, literalIds } from "../../scripts/control_sites.mjs";

const sites = controlSites();

test("every control in the code carries a catalog id", () => {
  const untagged = sites.filter((site) => !site.id).map((site) => `${site.file}:${site.line} ${site.code}`);
  assert.deepEqual(untagged, [], "Tag these with data-control (or control(id, ...)) and add them to control-catalog.js");
  assert.ok(sites.length > 170, `only ${sites.length} controls found: the scanner has stopped seeing them`);
});

test("every id in the code has a catalog entry, and every entry is used", () => {
  const used = literalIds();
  assert.deepEqual([...used].filter((id) => !BY_ID.has(id)).sort(), [], "Add these to control-catalog.js");
  assert.deepEqual(CONTROLS.map((entry) => entry.id).filter((id) => !used.has(id)).sort(), [], "Nothing in the app uses these entries");
});

test("catalog entries are complete and leave files and secrets to the person", () => {
  assert.equal(BY_ID.size, CONTROLS.length, "ids are unique");
  for (const entry of CONTROLS) {
    assert.match(entry.id, /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/, entry.id);
    assert.ok(entry.area in AREAS, `${entry.id}: unknown area ${entry.area}`);
    assert.ok(INPUTS.includes(entry.input), `${entry.id}: unknown input ${entry.input}`);
    assert.ok(entry.does?.length > 5, `${entry.id}: say what it does`);
    if (entry.input === "file" || entry.input === "secret") assert.ok(entry.user, `${entry.id}: files and secrets stay with the person`);
  }
});

test("coverage counts every target once", () => {
  const counts = coverage();
  const targets = CONTROLS.filter((entry) => !entry.self).length;
  assert.equal(counts.full + counts.user, targets);
  assert.equal(counts.rows.length, Object.keys(AREAS).length);
  const sample = coverage([{ id: "a.one", area: "view" }, { id: "a.two", area: "view", confirm: true }, { id: "a.three", area: "app", user: "yours" }, { id: "a.four", area: "connect", self: true }]);
  assert.deepEqual([sample.full, sample.user], [1, 2]);
});
