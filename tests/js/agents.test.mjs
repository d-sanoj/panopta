import assert from "node:assert/strict";
import test from "node:test";
import { BY_ID } from "../../app/views/static/earth/control-catalog.js";
import { createDirector, FIXED, fixedStep, splitClauses } from "../../app/views/static/earth/agent-director.js";
import { pickOption, pickNode, wantedState } from "../../app/views/static/earth/agent-operator.js";
import { check } from "../../app/views/static/earth/agent-checker.js";
import { cameraMoved, diff } from "../../app/views/static/earth/agent-state.js";

test("fixed phrases name real controls the assistant may use", () => {
  const cases = {
    "pause": ["time.play", { when: "Pause" }], "Please pause the clock.": ["time.play", { when: "Pause" }], "resume": ["time.play", { when: "Play" }],
    "labels off": ["view.labels", { value: false }], "show the place names": ["view.labels", { value: true }],
    "turn on the frame rate": ["globe.frame-rate", { value: true }], "play at 60x": ["time.speed", { value: "60" }],
    "back to now": ["time.live", {}], "go to street level": ["street.toggle", { value: true }], "sharp quality": ["globe.quality", { value: "sharp" }],
    "switch to Hindi": ["app.language", { value: "hindi" }], "switch to the classic sidebar": ["app.layout", { when: "classic" }],
    "share this view": ["app.share", {}], "close the panel": ["panel.close", {}],
  };
  for (const [said, [control, more]] of Object.entries(cases)) {
    const step = fixedStep(said);
    assert.equal(step?.control, control, said);
    for (const [key, value] of Object.entries(more)) assert.equal(step[key], value, `${said}: ${key}`);
  }
  // Words the keyless commands own are left to them: "stop" stops the camera, it does not pause the clock.
  for (const said of ["stop", "show earthquakes", "fly to Tokyo", "north up"]) assert.equal(fixedStep(said), null, said);
  for (const [, make] of FIXED) {
    const step = make(["", "60", "hindi"]);
    const entry = BY_ID.get(step.control);
    assert.ok(entry, step.control);
    assert.ok(!entry.user && !entry.self, step.control);
  }
});

test("a line splits at commas, then and and", () => {
  assert.deepEqual(splitClauses("pause the clock, turn on earthquakes and then fly to Tokyo"), ["pause the clock", "turn on earthquakes", "fly to Tokyo"]);
  assert.deepEqual(splitClauses("labels off; play at 60x"), ["labels off", "play at 60x"]);
  assert.deepEqual(splitClauses("show live TV in Telangana"), ["show live TV in Telangana"]);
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

test("the Checker believes the screen, not the step", () => {
  const at = (labels) => ({ camera: { lat: 10, lon: 20, height: 5000, heading: 0, pitch: -90 }, app: { labels }, layers: [], controls: { "view.labels": [{ label: "Labels", on: labels }] } });
  const toggle = { kind: "control", control: "view.labels", value: false };
  assert.equal(check(toggle, at(true), at(false), { input: "toggle", before: { on: true }, after: { on: false } }).status, "done");
  assert.equal(check(toggle, at(true), at(true), { input: "toggle", before: { on: true }, after: { on: true } }).status, "failed");
  assert.equal(check(toggle, at(false), at(false), { input: "toggle", already: true, note: "Labels: already off." }).status, "done");
  const press = { kind: "control", control: "app.share" };
  assert.equal(check(press, at(true), at(true), { input: "press", before: { label: "Share" }, after: { label: "Share" } }).status, "unchanged");
  assert.equal(check({ kind: "action", name: "set_layers" }, at(true), { ...at(true), layers: ["earthquakes"] }, { note: "On." }).status, "done");
  assert.equal(check({ kind: "action", name: "weather_here" }, at(true), at(true), { note: "22 °C" }).status, "done", "an answer may leave the screen alone");
  assert.equal(check({ kind: "action", name: "set_layers" }, at(true), at(true), { ok: false, note: "Unknown layer." }).status, "failed");
  assert.equal(check(press, at(true), at(true), { needsConfirm: true, note: "say yes" }).status, "waiting");
  assert.equal(check(press, at(true), at(true), { error: "Not here." }).status, "failed");
  assert.deepEqual(diff(at(true), at(false)), ["app.labels", "controls.view.labels"]);
  assert.ok(!cameraMoved({ lat: 10, lon: 20, height: 5000, heading: 0, pitch: -90 }, { lat: 10.00001, lon: 20, height: 5001, heading: 0.4, pitch: -90 }));
  assert.ok(cameraMoved({ lat: 10, lon: 20, height: 5000, heading: 0, pitch: -90 }, { lat: 10.1, lon: 20, height: 5000, heading: 0, pitch: -90 }));
});

// A fake app: a few switches and layers, with actions and controls that change them.
function fakeApp({ sticky = 0 } = {}) {
  const state = { labels: true, layers: [], playing: true, camera: { lat: 0, lon: 0, height: 1e7, heading: 0, pitch: -90 } };
  const calls = [];
  let stubborn = sticky;
  const read = () => ({ camera: { ...state.camera }, app: { labels: state.labels }, clock: { playing: state.playing }, layers: [...state.layers],
    controls: { "view.labels": [{ label: "Labels", on: state.labels }], "time.play": [{ label: state.playing ? "Pause" : "Play" }] } });
  const operate = async (step) => {
    calls.push(["operate", step.control, step.value ?? step.when ?? null, step.confirmed ?? false]);
    if (step.control === "app.share" && !step.confirmed) return { ok: false, needsConfirm: true, note: "Copy a link: say yes to go ahead." };
    if (step.control === "view.labels") {
      const before = { on: state.labels };
      if (stubborn-- > 0) return { ok: true, input: "toggle", before, after: { on: state.labels }, note: "Labels" };
      state.labels = step.value;
      return { ok: true, input: "toggle", before, after: { on: state.labels }, note: "Labels" };
    }
    if (step.control === "time.play") {
      const before = { label: state.playing ? "Pause" : "Play" };
      if (before.label.includes(step.when)) state.playing = !state.playing;
      return { ok: true, input: "press", before, after: { label: state.playing ? "Pause" : "Play" }, note: "Play or pause the clock" };
    }
    return { ok: true, input: "press", before: {}, after: { pressed: true }, note: step.control };
  };
  const act = async (step) => {
    calls.push(["act", step.name]);
    if (step.name === "set_layers") state.layers.push(...step.args.on);
    if (step.name === "fly_to_place") state.camera = { lat: 35.68, lon: 139.69, height: 6000, heading: 0, pitch: -50 };
    return { note: `${step.name} done` };
  };
  const COMMANDS = { "show earthquakes": [{ name: "set_layers", args: { on: ["earthquakes"] } }], "fly to tokyo": [{ name: "fly_to_place", args: { place: "Tokyo" } }],
    "show earthquakes and fly to tokyo": [{ name: "set_layers", args: { on: ["earthquakes"] } }, { name: "fly_to_place", args: { place: "Tokyo" } }] };
  const resolve = (clause) => {
    const fixed = fixedStep(clause);
    if (fixed) return [fixed];
    const steps = COMMANDS[clause.toLowerCase().trim()];
    return steps ? steps.map((step) => ({ kind: "action", ...step, label: step.name })) : null;
  };
  const asked = [], splits = [];
  const director = createDirector({
    reader: { read }, operate, act, resolve, wait: async () => {},
    split: async (text) => { splits.push(text); return text.split(/, | and /); },
    ask: async (task) => { asked.push(task); return { note: `answered ${task}` }; },
    fallback: (text) => ({ say: `no model for ${text}` }),
  });
  return { director, state, calls, asked, splits };
}

test("the Director plans cheapest first and checks every step against the screen", async () => {
  let app = fakeApp();
  let pad = await app.director.run("Show earthquakes and fly to Tokyo", { model: true, local: true });
  assert.equal(pad.plan, "fixed or plain commands");
  assert.deepEqual(pad.steps.map((step) => step.status), ["done", "done"]);
  assert.equal(app.splits.length + app.asked.length, 0, "no model for plain commands");

  app = fakeApp();
  pad = await app.director.run("pause, labels off and show earthquakes", { model: true, local: true });
  assert.equal(pad.plan, "split by words");
  assert.deepEqual(pad.steps.map((step) => [step.control ?? step.name, step.status]), [["time.play", "done"], ["view.labels", "done"], ["set_layers", "done"]]);
  assert.equal(app.state.playing, false);
  assert.equal(app.state.labels, false);

  // A part nothing else understands: the local model splits the line, and only that part goes to the model agent.
  app = fakeApp();
  pad = await app.director.run("labels off and show me live TV in Telangana", { model: true, local: true });
  assert.equal(pad.plan, "split by the model");
  assert.deepEqual(app.splits, ["labels off and show me live TV in Telangana"]);
  assert.deepEqual(app.asked, ["show me live TV in Telangana"]);
  assert.match(pad.reply, /answered show me live TV/);

  // A cloud model takes the whole line; with no model at all, the keyless fallback answers.
  app = fakeApp();
  await app.director.run("labels off and show me live TV in Telangana", { model: true, local: false });
  assert.deepEqual(app.asked, ["labels off and show me live TV in Telangana"]);
  assert.equal(app.splits.length, 0);
  app = fakeApp();
  pad = await app.director.run("what is the deepest quake", { model: false });
  assert.equal(pad.reply, "no model for what is the deepest quake");
  assert.equal(pad.timings.total >= 0 && typeof pad.timings.operator, "number");
});

test("a step the screen does not show is tried once more, then reported", async () => {
  let app = fakeApp({ sticky: 1 });
  let pad = await app.director.run("labels off", { model: false });
  assert.equal(pad.steps[0].status, "done");
  assert.equal(pad.steps[0].retried, true);
  assert.equal(app.calls.filter(([kind]) => kind === "operate").length, 2);
  app = fakeApp({ sticky: 5 });
  pad = await app.director.run("labels off", { model: false });
  assert.equal(pad.steps[0].status, "failed");
  assert.match(pad.reply, /still on/);
});

test("a control that needs the person's yes waits for it", async () => {
  const app = fakeApp();
  let pad = await app.director.run("share this view", { model: false });
  assert.equal(pad.steps[0].status, "waiting");
  assert.match(pad.reply, /say yes/);
  assert.equal(app.director.pending.control, "app.share");
  pad = await app.director.run("yes", { model: false });
  assert.equal(pad.plan, "confirmed");
  assert.deepEqual(app.calls.at(-1), ["operate", "app.share", null, true]);
  assert.equal(app.director.pending, null);
});
