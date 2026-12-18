// Browser SDR: decode aircraft from your own RTL-SDR USB dongle, with no software but the browser.
// WebUSB (desktop Chrome or Edge) opens the dongle through the vendored @jtarrio/webrtlsdr driver
// (Apache-2.0), tunes it to 1090 MHz at 2 Msps, and streams raw samples to sdr.worker.js, which
// decodes ADS-B (adsb.js). Nothing leaves the browser. Feature modelled on MIT-licensed prior work (THIRD_PARTY_NOTICES.md).
// Panopta's other path, a decoder you already run (SDR_AIRCRAFT_URL), is unchanged.
import { TO_HORIZON } from "./farside.js";
import { Cesium } from "./scene.js";
import { CENTER_FREQUENCY, SAMPLE_RATE, hexToBytes, synthesize } from "./adsb.js";

const BLOCK_SAMPLES = 128 * 1024; // about 65 ms of radio per USB read
const GAINS = [["auto", "Automatic gain"], ["20", "20 dB"], ["30", "30 dB"], ["40", "40 dB"], ["49.6", "49.6 dB (most)"]];
// Reference messages from "The 1090 MHz Riddle" (Junzi Sun): one ident, an even/odd position pair, one velocity.
const TEST_FRAMES = ["8D4840D6202CC371C32CE0576098", "8D40621D58C382D690C8AC2863A7", "8D40621D58C386435CC412692AD6", "8D485020994409940838175B284F"];

const el = (tag, { "data-control": id, ...props } = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  if (id) node.dataset.control = id;
  for (const child of children) if (child != null) node.append(child);
  return node;
};

// A WebUSB or driver error as a sentence someone can act on.
export function explainUsbError(error) {
  const text = String(error?.message ?? error);
  if (error?.name === "NotFoundError" || /No device selected|No device was selected/i.test(text)) return "No dongle was chosen.";
  if (error?.name === "SecurityError") return "The browser blocked USB access on this page (WebUSB needs https or localhost).";
  if (/Unable to claim|claimInterface|InvalidStateError|Access denied|in use/i.test(text) || error?.name === "NetworkError")
    return "The dongle is busy. Close other SDR programs (dump1090, SDR#, GQRX). On Windows, install the WinUSB driver with Zadig; on Linux, unload the dvb_usb_rtl28xxu module.";
  if (/transfer|stall|disconnected/i.test(text)) return "The dongle stopped answering (unplugged, or the USB port is short of power).";
  return `The dongle could not be used: ${text.slice(0, 160)}`;
}

export function createSdr(earth, { say = () => {} } = {}) {
  const scene = earth.viewer.scene;
  const points = scene.primitives.add(new Cesium.PointPrimitiveCollection());
  const labels = scene.primitives.add(new Cesium.LabelCollection());
  let worker = null;
  let radio = null;
  let running = false;
  let receiver = null;
  let gain = "auto";
  let last = { tracks: [], frames: 0, samples: 0, messages: 0 };
  let status = navigator.usb ? "Plug in an RTL-SDR dongle (RTL2832U) with a 1090 MHz antenna." : "Needs desktop Chrome or Edge: this browser has no WebUSB.";
  const listeners = new Set();

  function ensureWorker() {
    if (worker) return worker;
    worker = new Worker(new URL("./sdr.worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => { if (data.kind === "tracks") { last = data; draw(); paint(); } };
    worker.onerror = (event) => { status = `The decoder stopped: ${event.message ?? "worker error"}`; paint(); };
    return worker;
  }

  function draw() {
    points.removeAll();
    labels.removeAll();
    for (const t of last.tracks) {
      if (!t.position) continue;
      const height = Number.isFinite(t.altitude) ? Math.max(0, t.altitude * 0.3048) : 0;
      const position = Cesium.Cartesian3.fromDegrees(t.position.lon, t.position.lat, height);
      points.add({ position, pixelSize: 9, color: Cesium.Color.fromCssColorString("#ffd166"), outlineColor: Cesium.Color.BLACK, outlineWidth: 1.5,
        id: { kind: "sdr", icao: t.icao } });
      labels.add({ position, text: t.callsign || t.icao, font: "12px sans-serif", fillColor: Cesium.Color.WHITE, showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString("#000a"), pixelOffset: new Cesium.Cartesian2(10, -10),
        style: Cesium.LabelStyle.FILL, disableDepthTestDistance: TO_HORIZON });
    }
    scene.requestRender();
  }

  async function connect() {
    if (running) return;
    if (!navigator.usb) { status = "Needs desktop Chrome or Edge: this browser has no WebUSB."; paint(); return; }
    status = "Choose the dongle in the browser's USB prompt…";
    paint();
    try {
      const { RTL2832U_Provider } = await import("../vendor/webrtlsdr/rtlsdr.js");
      radio = await new RTL2832U_Provider().get();
      await radio.setSampleRate(SAMPLE_RATE);
      await radio.setCenterFrequency(CENTER_FREQUENCY);
      await radio.setGain(gain === "auto" ? null : Number(gain));
      await radio.resetBuffer();
    } catch (error) {
      status = explainUsbError(error);
      await radio?.close().catch(() => {});
      radio = null;
      paint();
      return;
    }
    ensureWorker().postMessage({ kind: "reset", receiver });
    running = true;
    status = "Listening on 1090 MHz.";
    paint();
    say("Your radio is listening for aircraft on 1090 MHz.");
    while (running) {
      try {
        const block = await radio.readSamples(BLOCK_SAMPLES);
        worker.postMessage({ kind: "samples", buffer: block.data }, [block.data]);
      } catch (error) {
        if (running) { status = explainUsbError(error); running = false; }
      }
    }
    await radio?.close().catch(() => {});
    radio = null;
    paint();
  }

  function disconnect() {
    if (!running) return;
    running = false;
    status = "Stopped.";
    paint();
  }

  // Feeds known messages through the same demodulator and decoder, so the pipeline can be checked
  // without a dongle.
  function selfTest() {
    const w = ensureWorker();
    const iq = synthesize(TEST_FRAMES.map(hexToBytes));
    w.postMessage({ kind: "reset", receiver: null });
    w.postMessage({ kind: "samples", buffer: iq.buffer }, [iq.buffer]);
    w.postMessage({ kind: "report" });
    status = "Self-test: decoded reference messages (no dongle used).";
    paint();
  }

  function setReceiverHere() {
    const { lat, lon } = earth.center();
    receiver = { lat, lon };
    ensureWorker().postMessage({ kind: "receiver", receiver });
    status = `Receiver set to ${lat.toFixed(3)}, ${lon.toFixed(3)}: single position messages now decode too.`;
    paint();
  }

  function clear() {
    worker?.postMessage({ kind: "reset", receiver });
    last = { tracks: [], frames: 0, samples: 0, messages: 0 };
    draw();
    paint();
  }

  // --- Drawer panel (placeholder look: the owner decides the design) ---------------------------------
  const note = el("p", { className: "drawer-note" });
  const counts = el("p", { className: "drawer-note" });
  const list = el("ul", { className: "drawer-note sdr-tracks" });
  const gainSelect = el("select", { "data-control": "receiver.gain", "aria-label": "Receiver gain" }, ...GAINS.map(([value, label]) => el("option", { value, textContent: label })));
  gainSelect.addEventListener("change", async () => {
    gain = gainSelect.value;
    if (radio) await radio.setGain(gain === "auto" ? null : Number(gain)).catch((error) => { status = explainUsbError(error); paint(); });
  });
  const connectButton = el("button", { "data-control": "receiver.connect", type: "button", className: "button is-quiet" });
  connectButton.addEventListener("click", () => (running ? disconnect() : connect()));
  const testButton = el("button", { "data-control": "receiver.test", type: "button", className: "button is-quiet", textContent: "Test the decoder" });
  testButton.addEventListener("click", selfTest);
  const hereButton = el("button", { "data-control": "receiver.here", type: "button", className: "button is-quiet", textContent: "I'm at the map center" });
  hereButton.addEventListener("click", setReceiverHere);
  const panel = el("div", { className: "motion-box sdr-box" },
    el("h3", { className: "drawer-sub", textContent: "Your radio (USB)" }),
    note, gainSelect, connectButton, hereButton, testButton, counts, list);

  function paint() {
    note.textContent = status;
    connectButton.textContent = running ? "■ Stop listening" : "● Listen with my dongle";
    connectButton.disabled = !navigator.usb;
    const placed = last.tracks.filter((t) => t.position).length;
    counts.textContent = last.samples || last.tracks.length
      ? `${last.tracks.length} aircraft heard, ${placed} placed · ${last.frames.toLocaleString()} messages` : "";
    list.replaceChildren(...last.tracks.slice(0, 8).map((t) => el("li", {
      textContent: `${t.callsign || t.icao}${Number.isFinite(t.altitude) ? ` · ${t.altitude.toLocaleString()} ft` : ""}${Number.isFinite(t.speed) ? ` · ${t.speed} kt` : ""}`,
    })));
    for (const listener of listeners) listener();
  }
  paint();

  return {
    panel,
    connect, disconnect, selfTest, setReceiverHere, clear,
    get running() { return running; },
    get supported() { return Boolean(navigator.usb); },
    get status() { return status; },
    get tracks() { return last.tracks; },
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
