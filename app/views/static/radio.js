// In-page radio player: one shared audio element for every station the app plays (a station
// picked on the map or tuned in the Radio tool), and a small play/pause button on the globe.
// Hovering the button names the station; with the radio layer on, its location is also
// highlighted on the map.

const NOW = "radio-now";
const empty = { type: "FeatureCollection", features: [] };

let hlsScript;
function loadHls() {
  hlsScript ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL("./vendor/hls-1.7.4.light.min.js", import.meta.url).href;
    script.onload = () => resolve(window.Hls);
    script.onerror = () => { script.remove(); hlsScript = undefined; reject(new Error("Player unavailable")); };
    document.head.append(script);
  });
  return hlsScript;
}

export function mountRadio(map, globe) {
  const data = globe.dataLayers;
  const viewer = document.querySelector(".viewer");
  const audio = new Audio();
  audio.preload = "none";
  let station = null; // { title, place, stream, coordinates }
  let hls;
  let state = "idle"; // idle | connecting | playing | paused | failed
  let hovering = false;
  let cardLabel = () => {}; // keeps the open station card's Play/Pause button in step

  // --- Mini player ---------------------------------------------------------------------------
  const wrap = document.createElement("div");
  wrap.className = "radio-mini";
  wrap.hidden = true;
  const button = document.createElement("button");
  button.type = "button";
  const tip = document.createElement("div");
  tip.className = "radio-tip";
  tip.setAttribute("role", "status");
  const tipState = document.createElement("span");
  tipState.className = "radio-tip-state";
  const tipTitle = document.createElement("strong");
  const tipPlace = document.createElement("span");
  tip.append(tipState, tipTitle, tipPlace);
  wrap.append(tip, button);
  viewer.append(wrap);

  const ICONS = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>',
    pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z" fill="currentColor"/></svg>',
  };
  const LABELS = { connecting: "Connecting…", playing: "Now playing", paused: "Paused", failed: "Couldn't start this station", idle: "" };

  function render() {
    wrap.hidden = !station;
    if (!station) return;
    const live = state === "playing" || state === "connecting";
    button.innerHTML = live ? ICONS.pause : ICONS.play;
    button.setAttribute("aria-label", `${live ? "Pause" : "Play"} ${station.title}`);
    wrap.dataset.state = state;
    tipState.textContent = LABELS[state];
    tipTitle.textContent = station.title;
    tipPlace.textContent = station.place || "";
    tipPlace.hidden = !station.place;
    highlight();
    cardLabel();
  }

  // --- Location highlight (only while the radio layer is on) ----------------------------------
  map.addSource(NOW, { type: "geojson", data: empty });
  map.addLayer({ id: `${NOW}-halo`, source: NOW, type: "circle",
    paint: { "circle-radius": 9, "circle-color": "#ff9df5", "circle-opacity": 0, "circle-blur": 0.6,
      "circle-pitch-alignment": "map" } });
  map.addLayer({ id: `${NOW}-ring`, source: NOW, type: "circle",
    paint: { "circle-radius": 9, "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": "#ffd6fb",
      "circle-stroke-width": 1.5, "circle-stroke-opacity": 0.85 } });
  let pulse = 0;
  function highlight() {
    const show = Boolean(station?.coordinates) && data.isActive("radio");
    map.getSource(NOW)?.setData(show ? { type: "FeatureCollection", features: [
      { type: "Feature", geometry: { type: "Point", coordinates: station.coordinates }, properties: {} }] } : empty);
    cancelAnimationFrame(pulse);
    if (!show) return;
    if (!hovering) {
      map.setPaintProperty(`${NOW}-ring`, "circle-radius", 9);
      map.setPaintProperty(`${NOW}-ring`, "circle-stroke-width", 1.5);
      map.setPaintProperty(`${NOW}-ring`, "circle-stroke-opacity", 0.85);
      map.setPaintProperty(`${NOW}-halo`, "circle-opacity", 0);
      return;
    }
    const start = performance.now();
    const frame = (now) => {
      const t = ((now - start) / 1400) % 1;
      map.setPaintProperty(`${NOW}-ring`, "circle-radius", 10 + 16 * t);
      map.setPaintProperty(`${NOW}-ring`, "circle-stroke-opacity", 0.95 * (1 - t));
      map.setPaintProperty(`${NOW}-ring`, "circle-stroke-width", 2.2);
      map.setPaintProperty(`${NOW}-halo`, "circle-opacity", 0.55);
      map.setPaintProperty(`${NOW}-halo`, "circle-radius", 12);
      pulse = requestAnimationFrame(frame);
    };
    pulse = requestAnimationFrame(frame);
  }
  const hover = (on) => { hovering = on; wrap.classList.toggle("open", on); highlight(); };
  wrap.addEventListener("pointerenter", () => hover(true));
  wrap.addEventListener("pointerleave", () => hover(false));
  button.addEventListener("focus", () => hover(true));
  button.addEventListener("blur", () => hover(false));
  document.addEventListener("globe:statechange", highlight);

  // --- Playback ------------------------------------------------------------------------------
  function detach() {
    hls?.destroy();
    hls = undefined;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  }
  const failed = () => { state = "failed"; render(); };
  audio.addEventListener("playing", () => { state = "playing"; render(); });
  audio.addEventListener("waiting", () => { if (state === "playing") { state = "connecting"; render(); } });
  audio.addEventListener("pause", () => { if (state === "playing") { state = "paused"; render(); } });
  audio.addEventListener("error", () => { if (audio.getAttribute("src")) failed(); });

  async function play(next) {
    if (next) {
      detach();
      station = next;
      state = "connecting";
      render();
      try {
        if (/\.m3u8(\?|$)/i.test(next.stream) && !audio.canPlayType("application/vnd.apple.mpegurl")) {
          const Hls = await loadHls();
          if (station !== next) return;
          hls = new Hls();
          hls.on(Hls.Events.ERROR, (_, error) => { if (error.fatal) failed(); });
          hls.loadSource(next.stream);
          hls.attachMedia(audio);
        } else {
          audio.src = next.stream;
        }
        await audio.play();
      } catch {
        if (station === next) failed();
      }
      return;
    }
    if (!station) return;
    if (state === "failed") return play(station);
    state = "connecting";
    render();
    // A paused live stream would resume from stale buffer; reconnect to hear it live.
    play(station);
  }

  function pause() {
    if (!station) return;
    state = "paused";
    detach();
    render();
  }

  button.addEventListener("click", () => (state === "playing" || state === "connecting" ? pause() : play()));

  function fromFeature(feature) {
    const { title, subtitle, Stream: stream } = feature.properties ?? {};
    if (!/^https?:\/\//.test(stream ?? "")) return null;
    return { title: title || "Radio station", place: subtitle || "", stream,
      coordinates: feature.geometry?.type === "Point" ? feature.geometry.coordinates.slice(0, 2) : null };
  }

  // Picking a station on the map plays it here instead of opening the stream in a new tab.
  document.addEventListener("globe:featurepicked", ({ detail }) => {
    if (detail.layer.id !== "radio") return;
    const next = fromFeature(detail.feature);
    if (!next) return;
    for (const term of detail.details.querySelectorAll("dt")) {
      if (term.textContent === "Stream") { term.nextElementSibling?.remove(); term.remove(); }
    }
    const same = () => station?.stream === next.stream;
    const control = document.createElement("button");
    control.type = "button";
    const label = () => { control.textContent = same() && (state === "playing" || state === "connecting") ? "Pause" : "Play"; };
    control.addEventListener("click", () => {
      if (same() && (state === "playing" || state === "connecting")) pause();
      else if (same()) play();
      else play(next);
    });
    cardLabel = () => { if (control.isConnected) label(); };
    detail.actions.append(control);
    if (!same() || state !== "playing") play(next);
    label();
  });

  globe.radio = {
    play: (feature) => { const next = fromFeature(feature); if (next) play(next); return Boolean(next); },
    pause,
    get station() { return station; },
    get state() { return state; },
  };
  render();
}
