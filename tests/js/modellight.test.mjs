// The vehicles of the map keep one light, day and night, and the followed one has no outline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { steadyLight } from "../../app/views/static/earth/modellight.js";

const source = (name) => readFileSync(new URL(`../../app/views/static/earth/${name}`, import.meta.url), "utf8");

test("all vehicles share one light, which asks neither the sun nor the sky", () => {
  const first = steadyLight();
  assert.equal(steadyLight().customShader, first.customShader);
  assert.deepEqual(first.environmentMapOptions, { enabled: false });
  assert.doesNotMatch(source("modellight.js"), /czm_(sun|light|atmosphere)/);
  for (const name of ["air.js", "fleet.js", "sitemodels.js"]) assert.match(source(name), /\.\.\.\(?.*steadyLight\(\)/, name);
});

test("the followed aircraft has no outline", () => assert.doesNotMatch(source("air.js"), /silhouette/));
