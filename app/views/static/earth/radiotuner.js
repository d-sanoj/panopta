// A radio tuner for the Live radio layer: the stations in view laid out west to east on a dial, like
// frequencies. Drag the dial, scroll over it, or press [ and ] to tune; soft static plays between
// stations, and letting go opens the station under the needle (its card plays the stream). The dial
// follows the view, so flying somewhere new retunes it to that region's stations.
// The dial model (a virtual tape of ticks around a continuous coordinate, the needle snapping to the
// nearest station on release) and the synthesized tuning static follow MIT-licensed prior work (THIRD_PARTY_NOTICES.md). Placeholder look; the owner decides the design.

import { Cesium } from "./scene.js";

const LAYER = "live-radio";   // the Live radio layer: streams that play in the page
const LIMIT = 240;          // stations on one dial, nearest the view centre first
const STATIC_GAIN = 0.05;   // quiet: static is a cue, not a noise
const DEG = 180 / Math.PI;

/** The stations a dial shows: those in the rectangle (degrees), nearest the centre, then west to east. */
export function dialStations(features, rect, centre, limit = LIMIT) {
  const inside = [];
  for (const feature of features ?? []) {
    const c = feature?.geometry?.type === "Point" ? feature.geometry.coordinates : null;
    if (!c || !feature.properties?.["Live audio"]) continue;
    const [lon, lat] = c;
    if (rect) {
      const inLon = rect.west <= rect.east ? lon >= rect.west && lon <= rect.east : lon >= rect.west || lon <= rect.east;
      if (!inLon || lat < rect.south || lat > rect.north) continue;
    }
    const dLon = ((lon - centre.lon + 540) % 360) - 180;
    inside.push({ feature, lon, lat, d: Math.hypot(dLon * Math.cos(centre.lat / DEG), lat - centre.lat) });
  }
  inside.sort((a, b) => a.d - b.d);
  return inside.slice(0, limit).sort((a, b) => a.lon - b.lon || b.lat - a.lat).map((item) => item.feature);
}

/** Ticks of the visible stretch of tape around a continuous coordinate (0 … count-1). */
export function tapeTicks(coordinate, count, width, { pitch = 18, label = 5 } = {}) {
  if (!count) return { ticks: [], needle: width / 2 };
  const value = Math.min(count - 1, Math.max(0, coordinate));
  const needle = width / 2;
  const first = Math.max(0, Math.floor(value - needle / pitch) - 1);
  const last = Math.min(count - 1, Math.ceil(value + needle / pitch) + 1);
  const current = Math.round(value);
  const ticks = [];
  for (let index = first; index <= last; index += 1) {
    ticks.push({ index, x: needle + (index - value) * pitch, current: index === current,
      label: index === current || index % label === 0 ? String(index + 1).padStart(String(count).length, "0") : "" });
  }
  // A regular label right beside the current one would run into it.
  const at = ticks.find((tick) => tick.current)?.x;
  for (const tick of ticks) if (!tick.current && tick.label && Math.abs(tick.x - at) < pitch * 2.2) tick.label = "";
  return { ticks, needle };
}

export function createRadioTuner({ earth, layers }, { open: openStation }) {
  const { viewer } = earth;
  const box = document.createElement("section");
  box.className = "radio-tuner";
  box.hidden = true;
  box.setAttribute("aria-label", "Radio tuner");
  box.innerHTML = `<header><strong>Radio tuner</strong><span class="radio-count"></span>
      <button data-control="radio.close" type="button" class="icon-button box-close radio-close" aria-label="Close radio tuner">×</button></header>
    <div class="radio-readout" aria-live="polite"><b class="radio-name"></b><small class="radio-meta"></small></div>
    <div class="radio-dial" role="slider" tabindex="0" aria-label="Station dial" aria-valuemin="1">
      <canvas></canvas></div>
    <div class="radio-buttons">
      <button data-control="radio.previous" type="button" class="radio-prev" aria-label="Previous station ([)">◀</button>
      <button data-control="radio.listen" type="button" class="radio-play">Listen</button>
      <button data-control="radio.next" type="button" class="radio-next" aria-label="Next station (])">▶</button>
    </div>`;
  document.body.append(box);
  const dial = box.querySelector(".radio-dial");
  const canvas = dial.querySelector("canvas");
  const name = box.querySelector(".radio-name");
  const meta = box.querySelector(".radio-meta");
  const count = box.querySelector(".radio-count");

  let stations = [];
  let position = 0;       // continuous dial coordinate
  let tuned = -1;         // the station last opened
  let dragging = null;
  let dismissed = false;

  // --- Static: filtered white noise through Web Audio, only while tuning ---------------------------
  let audio = null;
  function staticOn(on) {
    if (on && !audio) {
      try {
        const context = new (window.AudioContext || window.webkitAudioContext)();
        const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        const filter = context.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.value = 2200;
        filter.Q.value = 0.6;
        const gain = context.createGain();
        gain.gain.value = 0;
        source.connect(filter).connect(gain).connect(context.destination);
        source.start();
        audio = { context, gain };
      } catch { return; }  // no Web Audio: tune silently
    }
    if (!audio) return;
    audio.context.resume?.().catch(() => {});
    audio.gain.gain.setTargetAtTime(on ? STATIC_GAIN : 0, audio.context.currentTime, 0.04);
  }

  // --- Drawing -------------------------------------------------------------------------------
  function draw() {
    const width = dial.clientWidth || 300, height = 46, ratio = devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio)) { canvas.width = Math.round(width * ratio); canvas.height = height * ratio; }
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const g = canvas.getContext("2d");
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, width, height);
    const { ticks, needle } = tapeTicks(position, stations.length, width);
    g.font = "10px ui-monospace, monospace";
    g.textAlign = "center";
    for (const tick of ticks) {
      const near = 1 - Math.min(1, Math.abs(tick.x - needle) / (width / 2));
      g.strokeStyle = `rgba(232, 164, 234, ${0.25 + 0.6 * near})`;
      g.lineWidth = tick.current ? 2 : 1;
      g.beginPath();
      g.moveTo(tick.x, tick.label ? 10 : 16);
      g.lineTo(tick.x, 30);
      g.stroke();
      if (tick.label) { g.fillStyle = `rgba(255, 255, 255, ${0.35 + 0.6 * near})`; g.fillText(tick.label, tick.x, 42); }
    }
    g.strokeStyle = "#ff5a4e";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(needle, 2);
    g.lineTo(needle, 34);
    g.stroke();
    readout();
  }

  function readout() {
    const index = Math.round(position);
    const feature = stations[index];
    count.textContent = stations.length ? `${index + 1} / ${stations.length}` : "";
    dial.setAttribute("aria-valuemax", String(stations.length || 1));
    dial.setAttribute("aria-valuenow", String(index + 1));
    if (!feature) {
      name.textContent = "No stations in view";
      meta.textContent = "Zoom out or fly somewhere else.";
      dial.setAttribute("aria-valuetext", "No stations");
      return;
    }
    const p = feature.properties;
    name.textContent = String(p.title ?? "Radio");
    meta.textContent = [String(p.subtitle ?? "").replace(/^Live radio · /, ""), p.Genre, p.Format].filter(Boolean).join(" · ");
    dial.setAttribute("aria-valuetext", name.textContent);
    box.classList.toggle("is-between", Math.abs(position - index) > 0.18);
  }

  // --- Tuning --------------------------------------------------------------------------------
  function tuneTo(index, { play = true } = {}) {
    if (!stations.length) return;
    position = Math.min(stations.length - 1, Math.max(0, index));
    staticOn(false);
    draw();
    if (play) listen();
  }

  function listen() {
    const index = Math.round(position);
    const feature = stations[index];
    const st = layers.state(LAYER);
    if (!feature || !st) return;
    tuned = index;
    openStation(st.layer, feature);
  }

  function refresh() {
    if (box.hidden) return;
    const keep = stations[tuned]?.properties?.["Live audio"] ?? stations[Math.round(position)]?.properties?.["Live audio"];
    const rect = viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid);
    const view = rect ? { west: rect.west * DEG, south: rect.south * DEG, east: rect.east * DEG, north: rect.north * DEG } : null;
    stations = dialStations(layers.features(LAYER), view, earth.center());
    // Stay on the station that is playing when the view moves under it.
    const again = keep ? stations.findIndex((f) => f.properties["Live audio"] === keep) : -1;
    position = again >= 0 ? again : Math.min(position, Math.max(0, stations.length - 1));
    if (again >= 0 && tuned >= 0) tuned = again;
    else if (again < 0) tuned = -1;
    draw();
  }

  const pitch = 18;
  dial.addEventListener("pointerdown", (event) => {
    if (!stations.length) return;
    dial.setPointerCapture(event.pointerId);
    dragging = { x: event.clientX, start: position };
    staticOn(true);
  });
  dial.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    position = Math.min(stations.length - 1, Math.max(0, dragging.start - (event.clientX - dragging.x) / pitch));
    draw();
  });
  const release = () => {
    if (!dragging) return;
    const moved = Math.abs(position - dragging.start) > 0.3;
    dragging = null;
    tuneTo(Math.round(position), { play: moved });
  };
  dial.addEventListener("pointerup", release);
  dial.addEventListener("pointercancel", release);
  let wheelTimer = 0;
  dial.addEventListener("wheel", (event) => {
    if (!stations.length) return;
    event.preventDefault();
    staticOn(true);
    position = Math.min(stations.length - 1, Math.max(0, position + (event.deltaY || event.deltaX) / 60));
    draw();
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => tuneTo(Math.round(position)), 350);
  }, { passive: false });
  dial.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 }[event.key];
    if (step) { event.preventDefault(); tuneTo(Math.round(position) + step); }
    else if (event.key === "Home") { event.preventDefault(); tuneTo(0); }
    else if (event.key === "End") { event.preventDefault(); tuneTo(stations.length - 1); }
  });
  box.querySelector(".radio-prev").addEventListener("click", () => step(-1));
  box.querySelector(".radio-next").addEventListener("click", () => step(1));
  box.querySelector(".radio-play").addEventListener("click", () => listen());
  box.querySelector(".radio-close").addEventListener("click", () => { dismissed = true; close(); });

  function step(delta) { tuneTo(Math.round(position) + delta); }

  // [ and ] tune from anywhere on the globe while the tuner is open.
  document.addEventListener("keydown", (event) => {
    if (box.hidden || event.target.closest?.("input, textarea, select, [contenteditable]")) return;
    if (event.key === "[") step(-1);
    else if (event.key === "]") step(1);
  });

  let timer = 0;
  const later = () => { clearTimeout(timer); timer = setTimeout(refresh, 400); };
  viewer.camera.moveEnd.addEventListener(later);
  document.addEventListener("earth:layerdata", (event) => { if (event.detail?.id === LAYER) { if (!dismissed) open(); else later(); } });
  addEventListener("resize", () => { if (!box.hidden) draw(); });

  function open() {
    if (layers.state(LAYER)?.status === "off" && !layers.features(LAYER).length) layers.setLayer(LAYER, true);
    dismissed = false;
    box.hidden = false;
    refresh();
  }
  function close() {
    box.hidden = true;
    staticOn(false);
  }
  // The tuner goes with the layer: turning the radio layer off closes it.
  document.addEventListener("earth:layeroff", (event) => { if (event.detail?.id === LAYER) close(); });

  return {
    open, close, step, tuneTo, refresh,
    toggle() { if (box.hidden) open(); else { dismissed = true; close(); } },
    get isOpen() { return !box.hidden; },
    get stations() { return stations; },
    get index() { return Math.round(position); },
    get tuned() { return tuned; },
  };
}
