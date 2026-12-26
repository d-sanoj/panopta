// The hidden page that makes the workers of a connected app's queries in a browser process of their own
// (isolated-worker.js is the map's end). It only passes messages between the map and each worker, and says twice a
// second that it is still there. The worker's script is always Panopta's query sandbox; a message cannot choose another.

const SANDBOX = "/api/v1/live/query-sandbox.js";
// The map of this same Panopta under the other name of this computer: same scheme and port, never another local app.
const MAPS = new Set(["127.0.0.1", "localhost"].map((host) => `${location.protocol}//${host}${location.port ? `:${location.port}` : ""}`));

addEventListener("message", (event) => {
  const [port] = event.ports;
  if (event.source !== parent || !MAPS.has(event.origin) || event.data?.panopta !== "start" || !port) return;
  const worker = new Worker(SANDBOX, { name: "AI query" });
  const beat = setInterval(() => port.postMessage({ panopta: "alive" }), 500);
  const stop = () => { clearInterval(beat); worker.terminate(); port.close(); };
  port.onmessage = ({ data }) => { if (data?.panopta === "stop") stop(); else worker.postMessage(data); };
  worker.onmessage = ({ data }) => port.postMessage(data);
  worker.onerror = (error) => { error.preventDefault(); port.postMessage({ panopta: "error", message: error.message || "The query could not be started." }); };
});

parent.postMessage("panopta-query-host", "*"); // only a greeting: the map checks that it came from this page
