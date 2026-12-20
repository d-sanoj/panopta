import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspace, identity } from "../../app/views/static/earth/workspace.js";

test("identity ignores duplicate titles and preserves aircraft addresses", () => {
  assert.deepEqual(identity({ title: "Flight", icao_address: "00AB12" }), { key: "ICAO address", value: "00ab12" });
  assert.equal(identity({ title: "Flight" }), null);
});

test("undo takes back the latest change, clearing leaves the camera and the person's layers", () => {
  const calls = [];
  const ws = createWorkspace({ earth: { viewer: { scene: { requestRender() {} } } } }, () => ({ close: () => calls.push("snapshot closed") }));
  const edit = (name, what) => ws.journal({ name, what, remove: () => { calls.push(name); } });
  edit("a circle", "graphic"); edit("the flight", "camera"); edit("radar", "layer");
  assert.deepEqual(ws.state().changes, ["a circle", "the flight", "radar"]);
  assert.equal(ws.undoLast(), "radar");
  ws.openSnapshot({ layer: "ships", items: [] });
  assert.equal(ws.undoLast(), "ships");
  assert.equal(ws.clearAll(), 1);
  assert.deepEqual(calls, ["radar", "snapshot closed", "a circle"]);
  assert.equal(ws.undoLast(), null);
});

test("exact spotlight does not select substrings or a similarly titled track", async () => {
  const { matcherFor } = await import("../../app/views/static/earth/spotlight.js");
  const match = matcherFor({ exact: identity({ norad_id: 25544 }) });
  assert.ok(match({ properties: { "NORAD ID": 25544 } }));
  assert.ok(!match({ properties: { title: "25544", "NORAD ID": 255440 } }));
});
