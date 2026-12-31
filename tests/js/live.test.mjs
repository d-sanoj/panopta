import assert from "node:assert/strict";
import test from "node:test";
import { connectPrompt, createLiveLink, onlyLooks, shrink } from "../../app/views/static/earth/live.js";

// A scripted server for the page's side of pairing (services/live.py). Each path answers from its own list of
// replies: { status, json }, or "down" for a network failure. /live/next waits, like the real long poll, once its
// replies run out, until the page gives up on it.
function server(script) {
  const sent = [];
  globalThis.fetch = async (url, options = {}) => {
    const path = new URL(url, "http://x").pathname.replace("/api/v1", "");
    const body = options.body ? JSON.parse(options.body) : null;
    sent.push({ path, body });
    const reply = (script[path] ?? []).shift();
    if (reply === undefined) {
      if (path !== "/live/next") return new Response("{}", { status: 200 });
      return new Promise((_, reject) => options.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    }
    if (reply === "down") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(reply.json ?? {}), { status: reply.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return sent;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
async function until(check) {
  for (let i = 0; i < 200; i++) { if (check()) return; await settle(); }
  throw new Error("it never happened");
}

function link(extra = {}) {
  const heard = { ends: [], connected: [], ran: [], pauses: [] };
  const live = createLiveLink({
    api: "/api/v1",
    carryOut: async (command) => { heard.ran.push(command); return extra.carryOut ? extra.carryOut(command) : { ok: true, did: command.calls.length }; },
    onEnd: (said) => heard.ends.push(said),
    onConnected: (on) => heard.connected.push(on),
    pause: async (ms) => { heard.pauses.push(ms); },
  });
  return { live, heard };
}

const opened = () => ({ "/live/open": [{ json: { session: "s1", code: "ABCD-EFGH", code_seconds: 300 } }] }); // fresh each time: replies are used up
const command = (id, calls = [{ tool: "look_at_map", arguments: {} }]) => ({ json: { command: { request_id: id, calls }, connected: true } });

test("the prompt names the tool and the code, in English for the model", () => {
  const prompt = connectPrompt("ABCD-EFGH", "http://127.0.0.1:4173");
  assert.match(prompt, /connect_globe with code ABCD-EFGH/);
  assert.match(prompt, /control_globe/);
  // An app without the tools gets a whole command, for this page's own address, with the code in the body and not the address.
  const command = prompt.split("\n").at(-1);
  assert.match(command, /^curl .*"http:\/\/127\.0\.0\.1:4173\/api\/v1\/live\/connect\?terminal=true"/);
  assert.deepEqual(JSON.parse(command.match(/-d '(.*)'$/)[1]), { code: "ABCD-EFGH" });
});

test("a command is carried out once and its result reported for its request", async () => {
  const sent = server({ ...opened(), "/live/next": [{ json: { command: null, connected: true } }, command("r1"), { status: 410, json: { detail: "Sharing has ended." } }] });
  const { live, heard } = link();
  assert.equal((await live.open()).code, "ABCD-EFGH");
  await until(() => heard.ends.length);
  assert.deepEqual(heard.connected, [true]);
  assert.equal(heard.ran.length, 1);
  const [report] = sent.filter((one) => one.path === "/live/report");
  assert.deepEqual(report.body, { session: "s1", request_id: "r1", result: { ok: true, did: 1 } });
  assert.deepEqual(heard.ends, ["The MCP connection to this map was lost."]);
  assert.equal(live.on, false);
});

test("a command that throws is reported as failed, not dropped", async () => {
  const sent = server({ ...opened(), "/live/next": [command("r2"), { status: 410 }] });
  const { live, heard } = link({ carryOut: () => { throw new Error("No such layer"); } });
  await live.open();
  await until(() => heard.ends.length);
  const report = sent.find((one) => one.path === "/live/report");
  assert.deepEqual(report.body.result, { ok: false, code: "failed", note: "No such layer" });
});

test("a report that does not arrive is sent again, and the command is not run again", async () => {
  const sent = server({ ...opened(), "/live/next": [command("r3")], "/live/report": ["down", { status: 503 }, { json: { ok: true } }] });
  const { live, heard } = link();
  await live.open();
  await until(() => sent.filter((one) => one.path === "/live/report").length === 3);
  live.close();
  assert.equal(sent.filter((one) => one.path === "/live/report").length, 3);
  assert.equal(heard.ran.length, 1);
  assert.deepEqual(heard.pauses.slice(0, 2), [500, 1000]);
});

test("a report the server refuses as too large is cut to what each call did", async () => {
  const result = { ok: false, calls: [{ tool: "draw", ok: true, result: { huge: "x".repeat(10) } }, { tool: "follow", ok: false, error: "No such flight" }], state: { big: true } };
  const sent = server({ ...opened(), "/live/next": [command("r4"), { status: 410 }], "/live/report": [{ status: 422, json: { detail: "The report is too large." } }, { json: { ok: true } }] });
  const { live, heard } = link({ carryOut: () => result });
  await live.open();
  await until(() => heard.ends.length);
  const reports = sent.filter((one) => one.path === "/live/report");
  assert.equal(reports.length, 2);
  assert.deepEqual(reports[1].body.result, shrink(result));
  assert.deepEqual(reports[1].body.result.calls, [{ tool: "draw", ok: true }, { tool: "follow", ok: false, error: "No such flight" }]);
  assert.match(reports[1].body.result.note, /too large/);
});

test("a report for a map that stopped sharing is not retried", async () => {
  const sent = server({ ...opened(), "/live/next": [command("r5"), { status: 410 }], "/live/report": [{ status: 410 }] });
  const { live, heard } = link();
  await live.open();
  await until(() => heard.ends.length);
  assert.equal(sent.filter((one) => one.path === "/live/report").length, 1);
});

test("a server that stays away ends the link after a few tries, waiting longer each time", async () => {
  server({ ...opened(), "/live/next": ["down", "down", "down", "down", "down", "down"] });
  const { live, heard } = link();
  await live.open();
  await until(() => heard.ends.length);
  assert.deepEqual(heard.pauses, [1000, 2000, 3000, 4000, 5000]);
  assert.deepEqual(heard.ends, ["The MCP connection to this map was lost."]);
});

test("an app that leaves is heard, and stopping closes the session on the server", async () => {
  const sent = server({ ...opened(), "/live/next": [{ json: { command: null, connected: true } }, { json: { command: null, connected: false } }] });
  const { live, heard } = link();
  await live.open();
  await until(() => heard.connected.length === 2);
  assert.deepEqual(heard.connected, [true, false]);
  assert.equal(live.close(), true);
  assert.equal(live.close(), false);
  await settle();
  assert.deepEqual(sent.filter((one) => one.path === "/live/close").map((one) => one.body), [{ session: "s1" }]);
  assert.deepEqual(heard.ends, [], "stopping on purpose is not a lost connection");
});

test("sharing again closes the earlier session first", async () => {
  const sent = server({ "/live/open": [{ json: { session: "s1", code: "AAAA-AAAA", code_seconds: 300 } }, { json: { session: "s2", code: "BBBB-BBBB", code_seconds: 300 } }] });
  const { live } = link();
  await live.open();
  assert.equal((await live.open()).code, "BBBB-BBBB");
  await settle();
  assert.deepEqual(sent.filter((one) => one.path === "/live/close").map((one) => one.body), [{ session: "s1" }]);
  live.close();
});

test("shrink keeps only small, plain parts", () => {
  assert.deepEqual(shrink(null), { ok: false, note: shrink(null).note });
  assert.deepEqual(shrink({ ok: true, code: "cancelled", calls: [{ tool: "x", ok: true, error: "e".repeat(1000), result: 1 }] }).calls[0].error.length, 300);
});

test("specialists look at the same time, and what changes the map waits its turn", async () => {
  const looks = (id) => command(id, [{ tool: "query_data", arguments: {} }]), draws = (id) => command(id, [{ tool: "query_data", arguments: {} }, { tool: "run_code", arguments: {} }]);
  assert.deepEqual([onlyLooks(looks("a").json.command), onlyLooks(draws("a").json.command), onlyLooks({ calls: [] })], [true, false, true]);
  const sent = server({ ...opened(), "/live/next": [draws("w1"), draws("w2"), looks("l1"), looks("l2"), looks("l3"), looks("l4")] });
  const open = new Map(), { live, heard } = link({ carryOut: ({ request_id: id }) => new Promise((done) => open.set(id, () => { open.delete(id); done({ ok: true }); })) });
  await live.open();
  await until(() => open.size === 4);
  assert.deepEqual([...open.keys()].sort(), ["l1", "l2", "l3", "w1"], "one change and three looks");
  open.get("l2")();
  await until(() => open.has("l4"));
  assert.ok(!open.has("w2"));
  open.get("w1")();
  await until(() => open.has("w2"));
  for (const finish of [...open.values()]) finish();
  await until(() => sent.filter((one) => one.path === "/live/report").length === 6);
  assert.equal(heard.ran.length, 6);
  live.close();
});

test("a new prompt names the page's last sharing, so its job goes on", async () => {
  const sent = server({ "/live/open": [{ json: { session: "s1", code: "ABCD-EFGH", code_seconds: 300 } }, { json: { session: "s2", code: "JKLM-NPQR", code_seconds: 300 } }],
    "/live/next": [{ status: 410 }, { status: 410 }], "/live/close": [{ json: { closed: true } }] });
  const { live, heard } = link();
  await live.open();
  await until(() => heard.ends.length); // the connection is lost, and with it the session
  await live.open();
  assert.deepEqual(sent.filter((one) => one.path === "/live/open").map((one) => one.body), [{}, { before: "s1" }]);
  await until(() => heard.ends.length > 1);
});

// --- The conversation -------------------------------------------------------------------------------------------

const talking = (version, messages = [], state = "listening") => ({ json: { command: null, connected: true, talk: { version, state, messages } } });

test("what is said reaches the page once, and it says how far it has heard", async () => {
  const said = [], sent = server({ ...opened(), "/live/next": [talking(2, [{ id: 1 }]), talking(3, [{ id: 2 }])] });
  const live = createLiveLink({ api: "/api/v1", carryOut: async () => ({ ok: true }), onEnd() {}, onTalk: (talk) => said.push(talk) });
  await live.open();
  await until(() => sent.filter(({ path }) => path === "/live/next").length === 3);
  assert.deepEqual(sent.filter(({ path }) => path === "/live/next").map(({ body }) => body.heard), [0, 2, 3]);
  assert.deepEqual(said.map(({ whole, messages }) => [whole, messages[0].id]), [[true, 1], [false, 2]]);
  await live.ask("hello");
  assert.deepEqual(sent.at(-1), { path: "/live/ask", body: { session: "s1", text: "hello" } });
  live.close();
  await assert.rejects(live.ask("hello"), /has ended/);
});

test("Stop drops the commands that still wait for their turn", async () => {
  const change = [{ tool: "move_camera", arguments: {} }];
  const sent = server({ ...opened(), "/live/next": [command("r1", change), command("r2", change)] });
  let finish;
  const { live, heard } = link({ carryOut: () => new Promise((resolve) => { finish = () => resolve({ ok: true }); }) });
  await live.open();
  await until(() => sent.filter(({ path }) => path === "/live/next").length === 3 && heard.ran.length === 1);
  await live.halt();
  finish();
  await settle();
  assert.equal(heard.ran.length, 1);
  assert.equal(sent.some(({ path }) => path === "/live/halt"), true);
  live.close();
});

test("a page that reloads goes on with its connection, if the server still has it", async () => {
  const sent = server({ ...opened(), "/live/back": [{ json: { session: "s1" } }, { status: 410, json: { detail: "Sharing has ended." } }] });
  const { live } = link();
  await live.open();
  const key = live.leave();
  assert.equal(key, "s1");
  assert.equal(live.on, false);
  assert.deepEqual(sent.find(({ path }) => path === "/live/close").body, { session: "s1", coming_back: true });
  const { live: next, heard } = link();
  assert.equal(await next.back(key), true);
  assert.deepEqual(heard.connected, [true]);
  next.close();
  assert.equal(await next.back(key), false);
  assert.equal(next.leave(), null);
});
