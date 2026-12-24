// Panopta's add-on for the Claude app. Claude talks to it over stdin and stdout; it passes each request to the Panopta
// running on this computer and nowhere else. No packages: only what Node has.
"use strict";
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { createInterface } = require("node:readline");

const { base, version, instructions, tools } = JSON.parse(readFileSync(join(__dirname, "panopta.json"), "utf8"));
const CLOSED = `Panopta is not open on this computer (nothing answers at ${base}). Ask the person to start Panopta and open the map at ${base}, then try again.`;
const KNOWN = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
let protocol = "2025-06-18";
const running = new Map(); // request id -> AbortController

const say = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

async function ask(message, limit) {
  const stop = new AbortController();
  running.set(message.id, stop);
  const timer = setTimeout(() => stop.abort(), limit);
  try {
    const response = await fetch(`${base}/mcp`, { method: "POST", signal: stop.signal, body: JSON.stringify(message),
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": protocol } });
    const answer = await response.json();
    if (answer.jsonrpc !== "2.0") throw new Error(typeof answer.detail === "string" ? answer.detail : `Panopta answered ${response.status}.`);
    return answer;
  } finally {
    clearTimeout(timer);
    running.delete(message.id);
  }
}

async function handle(message) {
  const { id, method, params } = message;
  if (id === undefined || id === null) {
    if (method === "notifications/cancelled") running.get(params?.requestId)?.abort("cancelled");
    return;
  }
  if (method === "initialize") {
    if (KNOWN.includes(params?.protocolVersion)) protocol = params.protocolVersion;
    say({ id, result: { protocolVersion: protocol, capabilities: { tools: {} }, serverInfo: { name: "panopta", title: "Panopta", version }, instructions } });
  } else if (method === "ping") {
    say({ id, result: {} });
  } else if (method === "tools/list") {
    // The running Panopta may be newer than this add-on, so its own list comes first.
    const answer = await ask(message, 3000).catch(() => null);
    say({ id, result: answer?.result ?? { tools } });
  } else if (method === "tools/call") {
    try {
      const answer = await ask(message, 130000);
      say(answer.error ? { id, error: answer.error } : { id, result: answer.result });
    } catch (error) {
      if (error === "cancelled") return; // the client no longer waits for this
      const text = error?.name === "AbortError" ? "Panopta took too long to answer. Try a smaller area, or again in a moment."
        : error?.cause || error instanceof SyntaxError ? CLOSED : error.message;
      say({ id, result: { isError: true, content: [{ type: "text", text }] } });
    }
  } else {
    say({ id, error: { code: -32601, message: `Panopta has no ${String(method).slice(0, 80)}.` } });
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { say({ id: null, error: { code: -32700, message: "That is not JSON." } }); return; }
  if (!message || typeof message !== "object" || Array.isArray(message)) { say({ id: null, error: { code: -32600, message: "One request at a time." } }); return; }
  handle(message).catch((error) => { if (message.id !== undefined) say({ id: message.id, error: { code: -32603, message: error.message } }); });
});
