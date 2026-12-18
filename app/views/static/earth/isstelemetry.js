// Live ISS telemetry from NASA's ISSLive feed, relayed by the server (/api/v1/iss/telemetry): solar
// array and radiator joints, the Ku-band dish, Canadarm2 and a few cabin readings, refreshed every 5 s.
// Off unless the server sets ISS_TELEMETRY_ENABLED=1 (the feed publishes no terms of use); the panel
// says so instead of showing empty rows.

import { getJSON } from "./net.js";

const POLL_MS = 5000;
const STATUS_TEXT = {
  live: "Live: the station has signal",
  "no-signal": "Loss of signal: values are the last received",
  connecting: "Connecting to the feed…",
  reconnecting: "Reconnecting to the feed…",
};

export const ISS_NORAD = 25544;

export function createIssTelemetry({ api = "/api/v1" } = {}, { say } = {}) {
  const box = document.createElement("section");
  box.className = "iss-telemetry";
  box.hidden = true;
  box.setAttribute("aria-label", "ISS telemetry");
  box.innerHTML = `<header><strong>ISS telemetry</strong><span class="iss-status" role="status"></span>
    <button data-control="iss.close" type="button" class="icon-button" aria-label="Close ISS telemetry">×</button></header>
    <div class="iss-body"></div><p class="iss-note">NASA ISSLive, relayed by this server. Joint angles in degrees.</p>`;
  // In the right-hand column, under the details card (panels.css).
  (document.querySelector("#panels") ?? document.body).append(box);
  const status = box.querySelector(".iss-status");
  const body = box.querySelector(".iss-body");
  box.querySelector("button").addEventListener("click", () => close());
  let timer = null;
  let request = null;

  function render(data) {
    if (!data.configured) {
      status.textContent = "Off on this server";
      body.innerHTML = `<p>The ISS telemetry relay is off. NASA's ISSLive feed publishes no terms of use, so the
        server contacts it only when its operator sets <code>ISS_TELEMETRY_ENABLED=1</code> in <code>.env</code>.</p>`;
      stop();
      return;
    }
    status.textContent = STATUS_TEXT[data.status] ?? data.status;
    status.dataset.state = data.status;
    const groups = Object.entries(data.groups ?? {});
    if (!groups.length) {
      body.innerHTML = `<p>${data.error ? `The feed is not answering (${escape(data.error)}); retrying.` : "Waiting for the first values…"}</p>`;
      return;
    }
    body.innerHTML = groups.map(([group, rows]) => `<h4>${escape(group)}</h4><dl>${rows.map((row) =>
      `<dt>${escape(row.label)}</dt><dd>${format(row)}</dd>`).join("")}</dl>`).join("");
  }

  function format(row) {
    if (row.id === "Z1000013") return row.value ? "Yes" : "No";
    const digits = row.unit === "%" || row.unit === "mmHg" ? 0 : 1;
    return `${row.value.toFixed(digits)}${row.unit === "°" ? "°" : row.unit ? ` ${escape(row.unit)}` : ""}`;
  }

  async function poll() {
    request?.abort();
    request = new AbortController();
    try {
      render(await getJSON(`${api}/iss/telemetry`, { signal: request.signal }));
    } catch (error) {
      if (error.name === "AbortError") return;
      status.textContent = "Unavailable";
      body.innerHTML = `<p>${escape(error.message || "The telemetry relay did not answer.")}</p>`;
    }
  }

  function stop() {
    clearInterval(timer);
    timer = null;
  }

  function open() {
    box.hidden = false;
    status.textContent = "Connecting…";
    body.innerHTML = "";
    stop();
    poll();
    timer = setInterval(() => { if (!document.hidden) poll(); }, POLL_MS);
  }

  function close() {
    stop();
    request?.abort();
    box.hidden = true;
  }

  return { open, close, get open_() { return !box.hidden; } };
}

function escape(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}
