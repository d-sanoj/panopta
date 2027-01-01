// Which model a buoy or beacon gets from its shape and colour.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { markModel } from "../../app/views/static/earth/seamarks.js";
import { siteModel } from "../../app/views/static/earth/sitemodels.js";
import { siteOf } from "../../app/views/static/earth/sites.js";
import { fileURLToPath } from "node:url";

const lateral = (colour, shape, side, more) => markModel({ family: "lateral", colour, shape, side, ...more });
const special = (colour, shape, more) => markModel({ family: "special_purpose", colour, shape, ...more });

test("red and green go by what is seen, on either side of the channel", () => {
  assert.deepEqual([lateral("red", "can", "port"), lateral("green", "conical", "starboard")], ["red-can", "green-cone"]);
  assert.deepEqual([lateral("green", "can", "port"), lateral("red", "conical", "starboard")], ["green-can", "red-cone"], "as in the Americas");
  assert.deepEqual([lateral("red", "pillar", "port"), lateral("red", "pillar", "starboard")], ["lateral-port", "red-pillar-cone"]);
  assert.deepEqual([lateral("green", "pillar", "port"), lateral("green", "pillar", "preferred_channel_starboard")], ["green-pillar-can", "lateral-starboard"]);
  assert.deepEqual([lateral("red", "can", "port", { top: true }), lateral("green", "conical", "starboard", { top: true })], ["red-can-cylinder", "green-cone-topmark"]);
  assert.deepEqual([lateral("red", "", "port"), lateral("red", "", "port", { beacon: true })], ["lateral-port", "red-stake"]);
});

test("cardinal, danger, safe-water and special marks", () => {
  for (const side of ["north", "east", "south", "west"]) assert.equal(markModel({ family: "cardinal", side, shape: "spar" }), `cardinal-${side}`);
  assert.deepEqual([markModel({ family: "isolated_danger" }), markModel({ family: "safe_water" })], ["isolated-danger", "safe-water"]);
  assert.deepEqual([special("yellow", "spherical"), special("yellow", "spherical", { top: true }), special("yellow", "barrel"), special("yellow", "pillar"), special("yellow", "pole", { beacon: true })],
    ["yellow-sphere", "yellow-sphere-x", "yellow-barrel", "special", "yellow-stake-x"]);
});

test("a click goes near enough to see it", () => {
  assert.ok(siteOf({ id: "navigation-marks", category: "Oceans & nature" }, { properties: {} }).range < 300);
});

test("a look without a model keeps the icon", () => {
  for (const found of [markModel(undefined), markModel({ family: "cardinal", side: "" }), special("orange", "spherical"), special("black", "pile"), lateral("", "perch", "port"), lateral("red", "constructor", "port")]) assert.equal(found, null);
  assert.equal(siteModel("navigation-marks", {}), null);
});

test("every look has its file, floats at any height and is drawn from close by", () => {
  for (const colour of ["red", "green", "yellow"]) for (const shape of ["can", "conical", "spherical", "spar", "barrel", "pillar", "stake", "pile"]) for (const top of [false, true]) for (const family of ["lateral", "special_purpose"]) {
    const spec = siteModel("navigation-marks", { _mark: { family, colour, shape, top, side: "port" } });
    if (!spec) continue;
    assert.ok(existsSync(fileURLToPath(spec.url)), spec.url);
    assert.ok(spec.afloat && spec.inland && spec.range <= 3000);
  }
});
