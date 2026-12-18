// The assistant's agents: the Director (the AI writes code, nothing decides before it), the runner that carries
// the sandbox's calls out, the Operator and the State Reader. The sandbox itself runs in a real browser: smoke
// check agent_sandbox_is_sealed.
import assert from "node:assert/strict";
import test from "node:test";
import { createDirector } from "../../app/views/static/earth/agent-director.js";
import { clip, createRunner, extractCode } from "../../app/views/static/earth/agent-runner.js";
import { pickOption, pickNode, wantedState } from "../../app/views/static/earth/agent-operator.js";
import { cameraMoved, diff } from "../../app/views/static/earth/agent-state.js";
import { codeName, resolveField } from "../../app/views/static/earth/analyst.js";

test("layer fields have one code-style name the AI's code and the analyst both accept", () => {
  assert.equal(codeName("Depth (km)"), "depth_km");
  assert.equal(codeName("Barometric altitude (ft)"), "barometric_altitude_ft");
  assert.equal(resolveField("depth_km", [{ key: "Magnitude" }, { key: "Depth (km)" }]), "Depth (km)");
});

test("code is read from a reply, even one cut off", () => {
  assert.deepEqual(extractCode("```js\nawait app.use('a', true);\nreturn 'ok';\n```"), { code: "await app.use('a', true);\nreturn 'ok';", text: "" });
  assert.equal(extractCode("Sure:\n```javascript\nreturn 1\n```").code, "return 1");
  assert.equal(extractCode("```js\nawait app.camera({action:").code, "await app.camera({action:");
  assert.deepEqual(extractCode("Hello there."), { code: null, text: "Hello there." });
});

test("long results are cut to their first items", () => {
  const many = Array.from({ length: 500 }, (_, at) => ({ title: `quake ${at}`, depth_km: at }));
  const text = clip(many, 800);
  assert.ok(text.length <= 800 && text.includes("quake 0") && /first \d+ of 500/.test(text));
  assert.equal(clip("short"), "short");
});

// A fake sandbox: runs the code with an `app` that messages the runner, as the real worker does.
function fakeWorker() {
  const worker = { posted: [], terminate() { worker.ended = true; } };
  worker.postMessage = async (message) => {
    if (message.type === "reply") return worker.pending.get(message.id)?.(message);
    if (message.type !== "run") return;
    worker.pending = new Map();
    let next = 0;
    const call = (name, args) => new Promise((resolve, reject) => {
      const id = ++next;
      worker.pending.set(id, (reply) => (reply.error ? reject(new Error(reply.error)) : resolve(reply.value)));
      worker.onmessage({ data: { type: "call", id, name, args } });
    });
    const app = { use: (id, value) => call("use", [id, value]), do: (name, args) => call("do", [name, args]), forever: () => new Promise(() => {}) };
    try {
      const value = await new (async () => {}).constructor("app", message.code)(app);
      worker.onmessage({ data: { type: "done", value } });
    } catch (error) { worker.onmessage({ data: { type: "error", message: error.message } }); }
  };
  return worker;
}

test("the runner carries out the code's calls and reports each one", async () => {
  const used = [];
  const runner = createRunner({ url: "x", makeWorker: fakeWorker, handlers: {
    use: async (id, value) => { used.push([id, value]); return { ok: true, note: "It is on." }; },
    do: async (name) => { throw new Error(`app.${name} does not exist.`); },
  } });
  const done = await runner.run("await app.use('globe.seafloor', true); return 'Sea floor on.';");
  assert.equal(done.ok, true);
  assert.equal(done.value, "Sea floor on.");
  assert.deepEqual(used, [["globe.seafloor", true]]);
  assert.deepEqual(done.calls.map((call) => [call.name, call.status]), [["use", "done"]]);
  const failed = await runner.run("await app.do('time.warp', {}); return 'never';");
  assert.equal(failed.ok, false);
  assert.match(failed.error, /time\.warp does not exist/);
  const slow = await createRunner({ url: "x", makeWorker: fakeWorker, handlers: {}, timeout: 50 }).run("await app.forever();");
  assert.match(slow.error, /stopped/);
});

test("the Director: the AI's code runs, data and errors go back to it, and its sentence is the answer", async () => {
  const asked = [];
  const replies = [
    "```js\nreturn {count: 3};\n```",
    "```js\nawait app.oops();\n```",
    "```js\nreturn 'Three earthquakes.';\n```",
  ];
  const results = [{ ok: true, value: { count: 3 }, calls: [{ name: "features", args: ["earthquakes"], status: "done", count: 3, fields: ["title", "depth_km"] }], ms: 5 },
    { ok: false, error: "TypeError: app.oops is not a function", calls: [], ms: 1 }, { ok: true, value: "Three earthquakes.", calls: [], ms: 1 }];
  const director = createDirector({
    think: async (turn) => { asked.push(structuredClone(turn)); return { reply: replies.shift(), usage: { input_tokens: 10, output_tokens: 5, cost_usd: 0 } }; },
    runner: { run: async () => results.shift() },
  });
  const pad = await director.run("hw many quakes");
  assert.equal(pad.answer, "Three earthquakes.");
  assert.equal(pad.rounds.length, 3);
  assert.equal(pad.usage.input_tokens, 30);
  assert.match(asked[1].steps[0].result, /\{"count":3\}\nLayer earthquakes: 3 items with fields title, depth_km/);
  assert.match(asked[2].steps[1].result, /^Error: TypeError: app\.oops is not a function/);
  assert.equal(asked[2].final, false);
});

test("the Director answers in plain words when the AI does, and gives up after its last round", async () => {
  const plain = await createDirector({ think: async () => ({ reply: "Hello! Ask me anything about the globe." }), runner: { run: async () => assert.fail("no code to run") } }).run("hi");
  assert.equal(plain.answer, "Hello! Ask me anything about the globe.");
  const finals = [];
  const stuck = await createDirector({ rounds: 3, think: async (turn) => { finals.push(turn.final); return { reply: "```js\nreturn {more: true};\n```" }; },
    runner: { run: async () => ({ ok: true, value: { more: true }, calls: [], ms: 1 }) } }).run("loop");
  assert.deepEqual(finals, [false, false, true]);
  assert.match(stuck.answer, /could not finish/);
});

test("the Director does not take a sentence from code whose call failed, and says what failed when out of rounds", async () => {
  const failed = { name: "do", args: ["show_on_map", { what: "hyderabad" }], status: "failed", note: "I have no data called “hyderabad”." };
  const asked = [];
  const replies = ["```js\nawait app.show_on_map({what: 'hyderabad'});\nreturn 'Hyderabad shown on the map.';\n```",
    "```js\nawait app.fly_to_place({place: 'Hyderabad, Pakistan'});\nreturn 'Flying to Hyderabad, Pakistan.';\n```"];
  const results = [{ ok: true, value: "Hyderabad shown on the map.", calls: [failed], ms: 1 },
    { ok: true, value: "Flying to Hyderabad, Pakistan.", calls: [{ name: "do", args: ["fly_to_place"], status: "done" }], ms: 1 }];
  const pad = await createDirector({ think: async (turn) => { asked.push(structuredClone(turn)); return { reply: replies.shift() }; },
    runner: { run: async () => results.shift() } }).run("show me hyderabad");
  assert.equal(pad.answer, "Flying to Hyderabad, Pakistan.");
  assert.match(asked[1].steps[0].result, /^Hyderabad shown on the map\.\nBut these calls went like this:\napp\.do\("show_on_map".*failed: I have no data called “hyderabad”\./s);
  const out = await createDirector({ rounds: 2, think: async () => ({ reply: "```js\nawait app.show_on_map({}); return 'Done.';\n```" }),
    runner: { run: async () => ({ ok: true, value: "Done.", calls: [failed], ms: 1 }) } }).run("show me hyderabad");
  assert.equal(out.answer, "I have no data called “hyderabad”.");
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
