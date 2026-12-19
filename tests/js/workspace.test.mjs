import test from "node:test";
import assert from "node:assert/strict";
import { compareSets, createWorkspace, describe, identity } from "../../app/views/static/earth/workspace.js";
import { createDirector } from "../../app/views/static/earth/agent-director.js";

test("identity ignores duplicate titles and preserves aircraft addresses", () => {
  assert.deepEqual(identity({ title: "Flight", icao_address: "00AB12" }), { key: "ICAO address", value: "00ab12" });
  assert.equal(identity({ title: "Flight" }), null);
  const rows = [1, 2, 3].map((norad_id) => ({ title: "Same", norad_id }));
  assert.deepEqual(compareSets(rows.slice(0, 2), rows.slice(1)), { leftOnly: ["1"], common: ["2"], rightOnly: ["3"] });
  assert.throws(() => compareSets(rows, [{}]), /comparison field/);
});

test("catalog does not expose tile templates or claim reference rows are queryable", () => {
  const entry = describe({ mode: "tiles", tiles: ["private"] });
  assert.equal(entry.tiles, undefined);
  assert.equal(entry.actions.includes("query"), false);
  assert.deepEqual(describe({ mode: "reference" }).actions, []);
});

test("a workspace reuses saved groups without refetching, handles empty reads and cancels cleanly", async (t) => {
  const layers = { state: (id) => ({ layer: { id, mode: "data", refresh: 60 } }) };
  const ws = createWorkspace({ earth: {}, layers }, "/api/v1");
  const controller = new AbortController();
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    return Response.json({ items: body.offset ? [] : [{ title: "ABC", lon: 1, lat: 2, mmsi: 5 }], matched: 1 });
  });
  const run = (args) => ws.run(args, controller.signal);
  await run({ layer: "ships", group: "A" });
  await run({ layer: "buoys", group: "B", around: "A", radius_km: 5 });
  assert.deepEqual(requests[1].centers, [[1, 2]]);
  assert.equal((await run({ group: "A" })).items[0].title, "ABC");
  assert.equal(requests.length, 2);
  assert.equal((await run({ layer: "ships", group: "A", action: "mark", offset: 500 })).ok, false);
  assert.equal(ws.state().focus, "A");
  assert.equal(ws.state().groups.length, 2);
  assert.equal((await run({ action: "watch" })).ok, true);
  ws.clear();
  assert.deepEqual(ws.state(), { focus: null, groups: [], overlays: [] });
  controller.abort();
  await assert.rejects(run({ layer: "ships" }), /aborted/);
});

test("actual workspace receipts take precedence over a scripted claim", async () => {
  for (const status of ["done", "failed"]) {
    const note = status === "done" ? "Marked ISS." : "No matching rows.";
    const director = createDirector({ think: async () => ({ reply: "```js\nreturn 'everything worked';\n```" }),
      runner: { run: async () => ({ ok: true, ms: 1, value: "everything worked", calls: [{ name: "data", receipt: true, status, note }] }) } });
    const result = await director.run("test");
    assert.equal(result.answer, note);
    assert.equal(result.ok, status === "done");
  }
});

test("saved reads preserve join order and commit only complete fresh results", async () => {
  const { createPlans } = await import("../../app/views/static/earth/workspace-plans.js");
  const storage = new Map();
  const plans = createPlans(() => ({ getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) }));
  const groups = new Map([["A", { options: { layer: "earthquakes" }, items: ["old"] }],
    ["B", { options: { layer: "airports", around: "A" }, items: ["old"] }]]);
  plans.save("areas", "B", groups);
  assert.deepEqual(plans.list(), ["areas"]);
  assert.equal([...storage.values()][0].includes("old"), false);
  const replay = (stale) => plans.replay("areas", groups, new Map(), 12, async (options, signal, stage) => {
    if (options.around) assert.deepEqual(stage.get("A").items, ["fresh"]);
    return { items: ["fresh"], stale: stale && options.layer === "airports" };
  }, new AbortController().signal);
  await assert.rejects(replay(true), /Existing groups kept/);
  assert.deepEqual(groups.get("A").items, ["old"]);
  assert.equal(await replay(false), "B");
  assert.deepEqual(groups.get("A").items, ["fresh"]);
  plans.remove("areas");
  assert.deepEqual(plans.list(), []);
});

test("exact spotlight does not select substrings or a similarly titled track", async () => {
  const { matcherFor } = await import("../../app/views/static/earth/spotlight.js");
  const match = matcherFor({ exact: identity({ norad_id: 25544 }) });
  assert.ok(match({ properties: { "NORAD ID": 25544 } }));
  assert.ok(!match({ properties: { title: "25544", "NORAD ID": 255440 } }));
});

test("a single top-level aircraft threshold is applied and a malformed filter is refused", async () => {
  const { analystFilters, runQuery } = await import("../../app/views/static/earth/analyst.js");
  const filters = analystFilters({ field: "altitude_ft", op: ">", value: 30000, aggregate: "count" });
  const rows = [100, 30000, 35000].map((height) => ({ properties: { "Barometric altitude (ft)": height } }));
  assert.equal(runQuery(rows, { filters }).all.length, 1);
  assert.throws(() => analystFilters({ field: "height", op: ">" }), /value/);
});
