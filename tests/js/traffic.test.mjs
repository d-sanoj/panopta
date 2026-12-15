import assert from "node:assert/strict";
import test from "node:test";
import { isTrafficDeadEnd } from "../../app/views/static/earth/traffic.js";

test("traffic trips only start or finish at a single local road's mapped endpoint", () => {
  const road = { cls: "service", startKey: "home", endKey: "junction", startLocal: true, endLocal: true };
  const through = { cls: "minor", startKey: "junction", endKey: "seam", startLocal: true, endLocal: false };
  const highway = { cls: "motorway", startKey: "ramp", startLocal: true };
  const nodes = new Map([
    ["home", [{ line: road }]], ["junction", [{ line: road }, { line: through }]],
    ["seam", [{ line: through }]], ["ramp", [{ line: highway }]],
  ]);
  assert.equal(isTrafficDeadEnd(nodes, road, true), true);
  assert.equal(isTrafficDeadEnd(nodes, road, false), false);
  assert.equal(isTrafficDeadEnd(nodes, through, false), false);
  assert.equal(isTrafficDeadEnd(nodes, highway, true), false);
});
