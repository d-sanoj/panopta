// What carries out a checked request in the page: the dispatcher, the Operator and the State Reader.
import assert from "node:assert/strict";
import test from "node:test";
import { checkArguments, createDispatcher } from "../../app/views/static/earth/dispatch.js";
import { pickOption, pickNode, wantedState } from "../../app/views/static/earth/agent-operator.js";
import { cameraMoved, diff } from "../../app/views/static/earth/agent-state.js";
import { codeName } from "../../app/views/static/earth/globe-results.js";

test("layer fields have one code-style name", () => {
  assert.equal(codeName("Depth (km)"), "depth_km");
  assert.equal(codeName("Barometric altitude (ft)"), "barometric_altitude_ft");
});

test("the Operator picks the option and the element meant", () => {
  const select = { options: [["1", "Real time"], ["60", "1 min / s"], ["600", "10 min / s"], ["3600", "1 h / s"]].map(([value, textContent]) => ({ value, textContent })) };
  assert.equal(pickOption(select, "60").value, "60");
  assert.equal(pickOption(select, "60×").value, "60");
  assert.equal(pickOption(select, "100").value, "60", "the nearest rate");
  assert.equal(pickOption(select, "real time").value, "1");
  const languages = { options: [["en", "English"], ["hi", "हिन्दी"], ["fr", "Français"]].map(([value, textContent]) => ({ value, textContent })) };
  assert.equal(pickOption(languages, "francais").value, "fr", "accents do not matter");
  assert.equal(pickOption(languages, "klingon"), null);
  assert.equal(wantedState("off", true), false);
  assert.equal(wantedState(undefined, true), false, "nothing asked: flip it");
  assert.equal(wantedState(true, true), true);
  const node = (label, value = "") => ({ value, title: "", textContent: label, dataset: {}, getAttribute: (name) => (name === "aria-label" ? label : null), closest: () => null,
    tagName: "BUTTON", classList: { contains: () => false } });
  const fast = node("Fast"), sharp = node("Sharp");
  assert.equal(pickNode([fast, sharp], "sharp").node, sharp);
  assert.equal(pickNode([fast], undefined).node, fast);
  assert.equal(pickNode([fast, sharp], undefined).node, null, "two and none named: ask which");
});

test("the State Reader sees what changed", () => {
  const at = (labels) => ({ camera: { lat: 10, lon: 20, height: 5000, heading: 0, pitch: -90 }, app: { labels }, layers: [], controls: { "view.labels": [{ label: "Labels", on: labels }] } });
  assert.deepEqual(diff(at(true), at(false)), ["app.labels", "controls.view.labels"]);
  assert.ok(!cameraMoved({ lat: 10, lon: 20, height: 5000, heading: 0, pitch: -90 }, { lat: 10.00001, lon: 20, height: 5001, heading: 0.4, pitch: -90 }));
  assert.ok(cameraMoved({ lat: 10, lon: 20, height: 5000, heading: 0, pitch: -90 }, { lat: 10.1, lon: 20, height: 5000, heading: 0, pitch: -90 }));
});

const SPECS = { set_optics: { order: ["mode"], required: ["mode"], properties: { mode: { type: "string", enum: ["off", "nvg"] } } },
  navigate: { order: ["to", "from", "drive"], required: ["to"], properties: { to: { type: "string" }, from: { type: "string" }, drive: { type: "boolean" } } },
  population_near: { order: ["radius_km"], required: [], properties: { radius_km: { type: "number", minimum: 0.1, maximum: 100 } } } };

test("the dispatcher runs only a listed action with the arguments its list allows", async () => {
  const ran = [], results = [];
  const actions = { set_optics: (args) => { ran.push(args); return { note: "Night vision on." }; }, navigate: () => ran.push("navigate"), clear_everything: () => ran.push("private") };
  const { act } = createDispatcher({ actions, specs: async () => SPECS, operator: {}, onResult: (value) => results.push(value) });
  assert.deepEqual(await act("set_optics", { mode: "nvg" }), { note: "Night vision on." });
  assert.equal(results.length, 1);
  for (const [name, args, said] of [["clear_everything", {}, /no action called/], ["constructor", {}, /no action called/], ["__proto__", {}, /no action called/], ["population_near", {}, /no action called/],
    ["set_optics", {}, /needs mode/], ["set_optics", { mode: "x-ray" }, /not allowed; use one of off, nvg/], ["set_optics", { mode: "nvg", script: "alert(1)" }, /has no script/],
    ["navigate", { to: 4 }, /to must be a string/], ["navigate", { to: "Lyon", drive: "yes" }, /drive must be a boolean/], ["navigate", "Lyon", /named arguments/]]) {
    await assert.rejects(act(name, args), said, `${name} ${JSON.stringify(args)}`);
  }
  assert.deepEqual(ran, [{ mode: "nvg" }], "nothing refused was started");
  assert.throws(() => checkArguments("population_near", SPECS.population_near, { radius_km: 5000 }), /between 0.1 and 100/);
});

test("a control that needs a yes waits for the next request, and the yes covers only that control", async () => {
  const worked = [];
  const operator = { operate: async ({ control, confirmed }) => (confirmed ? (worked.push(control), { ok: true, note: "Done." }) : { needsConfirm: true, note: "Are you sure?" }) };
  const dispatcher = createDispatcher({ actions: {}, specs: async () => ({}), operator });
  dispatcher.begin();
  assert.equal((await dispatcher.use("app.reset")).needs, "yes");
  assert.equal((await dispatcher.use("app.reset")).needs, "yes", "not in the request that raised it");
  dispatcher.begin();
  assert.equal((await dispatcher.use("app.other")).needs, "yes");
  assert.equal((await dispatcher.use("app.reset")).ok, true);
  dispatcher.begin();
  dispatcher.begin();
  assert.equal((await dispatcher.use("app.other")).needs, "yes", "an old yes does not last");
  assert.deepEqual(worked, ["app.reset"]);
});
