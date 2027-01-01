import { test } from "node:test";
import assert from "node:assert/strict";
import { summary } from "../../app/views/static/earth/refresh.js";

const rows = (...states) => states.map((state) => ({ state }));

test("the bar fills as the sources are done, however they went", () => {
  assert.equal(summary("running", rows("updated", "failed", "now", "waiting")).share, 0.5);
  assert.equal(summary("waiting", rows("waiting", "waiting")).share, 0);
  assert.equal(summary("running", []).share, 0);
});

test("the end says whether anything is still old", () => {
  assert.match(summary("done", rows("updated", "recent", "same")).text, /up to date/);
  const some = summary("done", rows("updated", "failed", "failed"));
  assert.equal(some.count, 2);
  assert.match(some.text, /\{count\} could not be reached/);
  assert.match(summary("cancelled", rows("updated", "kept")).text, /Stopped/);
  assert.match(summary("lost", rows("kept")).text, /server could not be reached/);
  assert.match(summary("failed", rows("kept")).text, /could not finish/);
});
