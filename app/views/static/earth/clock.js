// The world clock: one time that everything time-aware on the globe follows.
//
// Live, it is now. Moved, it is another moment up to two days either way, paused or playing at real
// speed, a minute, ten minutes, an hour or a day per second. Daylight, the Sun, Moon and planets
// (Cesium's clock), satellites (SGP4 positions from the server at that time) and the weather radar
// follow it. Aircraft, ships and cameras are live feeds and stay at now; the timeline says so.
//
// The model of one clock with live / seek / play / rate follows MIT-licensed prior work (THIRD_PARTY_NOTICES.md);
// the timeline bar is Panopta's own (placeholder look; the owner decides the design).

import { Cesium } from "./scene.js";

export const RANGE_MS = 48 * 3600_000;
export const SPEEDS = [
  { id: "real", label: "Real time", rate: 1 },
  { id: "minute", label: "1 min / s", rate: 60 },
  { id: "ten", label: "10 min / s", rate: 600 },
  { id: "hour", label: "1 h / s", rate: 3600 },
  { id: "day", label: "1 day / s", rate: 86400 },
];
const LIVE_EDGE_MS = 5000;
const TICK_MS = 250;

/** The clock itself, with no page: testable on its own. `wall()` is the real time in ms. */
export function createWorldClock({ wall = () => Date.now(), perf = () => performance.now() } = {}) {
  let live = true;
  let base = wall();
  let started = perf();
  let rate = 1;
  let playing = false;
  const listeners = new Set();

  const clamp = (ms) => Math.max(wall() - RANGE_MS, Math.min(wall() + RANGE_MS, ms));
  const now = () => (live ? wall() : base + (playing ? (perf() - started) * rate : 0));
  const state = () => ({ live, playing, rate, time: now(), offset: now() - wall() });
  const emit = (kind) => { const s = state(); for (const listener of listeners) listener(s, kind); };

  const clock = {
    now,
    get live() { return live; },
    get playing() { return playing; },
    get rate() { return rate; },
    get offset() { return now() - wall(); },
    state,
    /** Move to `ms` (clamped to ±48 h). Within five seconds of now and not playing, that is live. */
    seek(ms) {
      const target = clamp(ms);
      if (!playing && Math.abs(target - wall()) < LIVE_EDGE_MS) { clock.goLive(); return; }
      live = false;
      base = target;
      started = perf();
      emit("seek");
    },
    shift(ms) { clock.seek(now() + ms); },
    goLive() {
      live = true;
      playing = false;
      rate = 1;
      emit("live");
    },
    play(nextRate = rate) {
      base = now();
      live = false;
      rate = nextRate;
      playing = true;
      started = perf();
      emit("play");
    },
    pause() {
      if (!playing) return;
      base = now();
      playing = false;
      emit("pause");
    },
    setRate(nextRate) {
      base = now();
      started = perf();
      rate = nextRate;
      emit("rate");
    },
    /** Called on a timer while playing: stops at the end of the range, and tells listeners the time. */
    tick() {
      if (!playing) return;
      const t = now();
      if (t >= wall() + RANGE_MS || t <= wall() - RANGE_MS) { base = clamp(t); playing = false; emit("pause"); return; }
      emit("tick");
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  return clock;
}

const pad = (n) => String(n).padStart(2, "0");

/** "−2 h 05 min", "+1 day 3 h", "now". */
export function offsetText(ms) {
  const minutes = Math.round(Math.abs(ms) / 60000);
  if (minutes < 1) return "now";
  const sign = ms < 0 ? "−" : "+";
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60), mins = minutes % 60;
  if (days) return `${sign}${days} day${days > 1 ? "s" : ""}${hours ? ` ${hours} h` : ""}`;
  if (hours) return `${sign}${hours} h ${pad(mins)} min`;
  return `${sign}${mins} min`;
}

/** Mean solar time at a longitude, "HH:MM", for a UTC time in ms. */
export function solarTime(ms, lon) {
  const minutes = ((ms / 60000 + lon * 4) % 1440 + 1440) % 1440;
  return `${pad(Math.floor(minutes / 60))}:${pad(Math.floor(minutes % 60))}`;
}

/**
 * Wire the clock to the globe and draw its timeline. `space` and `weather` follow it; `say` reports.
 * The timeline opens from the status-bar clock (or the L key) and closes with × or by going live.
 */
export function createClockUI(earth, clock, { weather, space, history } = {}) {
  const { viewer, scene } = earth;

  // Cesium's clock drives daylight, the Sun, Moon and planets.
  function syncCesium() {
    if (clock.live) {
      viewer.clock.clockStep = Cesium.ClockStep.SYSTEM_CLOCK;
      viewer.clock.shouldAnimate = true;
      viewer.clock.currentTime = Cesium.JulianDate.now();
    } else {
      viewer.clock.shouldAnimate = false;
      viewer.clock.currentTime = Cesium.JulianDate.fromDate(new Date(clock.now()));
    }
    scene.requestRender();
  }

  // --- Timeline bar -----------------------------------------------------------------------------
  const make = (tag, { "data-control": id, ...props } = {}, ...kids) => { const node = Object.assign(document.createElement(tag), props); if (id) node.dataset.control = id; node.append(...kids); return node; };
  const liveButton = make("button", { "data-control": "time.live", type: "button", className: "clock-live", title: "Back to now" }, "LIVE");
  const back = make("button", { "data-control": "time.hour-back", type: "button", className: "clock-step", title: "One hour back", ariaLabel: "One hour back" }, "−1 h");
  const playButton = make("button", { "data-control": "time.play", type: "button", className: "clock-play", title: "Play", ariaLabel: "Play" }, "▶");
  const fwd = make("button", { "data-control": "time.hour-forward", type: "button", className: "clock-step", title: "One hour forward", ariaLabel: "One hour forward" }, "+1 h");
  const speed = make("select", { "data-control": "time.speed", className: "clock-speed", title: "Playback speed", ariaLabel: "Playback speed" },
    ...SPEEDS.map((s) => new Option(s.label, String(s.rate))));
  const slider = make("input", { "data-control": "time.scrub", type: "range", min: String(-RANGE_MS / 60000), max: String(RANGE_MS / 60000), step: "5", value: "0",
    className: "clock-slider", ariaLabel: "World time, minutes from now" });
  const readout = make("output", { className: "clock-readout" });
  const shownTime = make("strong"), shownSun = make("span"), shownOffset = make("span", { className: "clock-offset" });
  readout.append(shownTime, shownSun, shownOffset);
  const note = make("p", { className: "clock-note" }, "Daylight, Sun, Moon, planets, satellites, clouds and the rain radar follow this time. In the past, aircraft replay from this server's recordings (48 h); ships and cameras stay live.");
  // Aircraft replay controls (history.js): trail length, one place's traffic only, and recording a place.
  const replayInfo = make("p", { className: "clock-note", hidden: !history });
  const trail = make("select", { "data-control": "time.trail", className: "clock-speed", title: "Trail length", ariaLabel: "Trail length" },
    ...(history?.trailChoices ?? []).map((minutes) => new Option(`${minutes} min trails`, String(minutes))));
  const nearButton = make("button", { "data-control": "time.through-here", type: "button", title: "Only aircraft that passed within 15 km of the map centre (an airport or a base)" }, "Only through here");
  const recordButton = make("button", { "data-control": "time.record", type: "button", title: "Record the traffic around the map centre every 30 s for 6 hours, even when nobody is looking" }, "Record traffic here");
  const watchList = make("div", { className: "clock-watches" });
  const close = make("button", { "data-control": "time.hide", type: "button", className: "icon-button box-close", title: "Hide the timeline", ariaLabel: "Hide the timeline" }, "×");
  const bar = make("div", { className: "clock-bar", hidden: true },
    readout, close, slider,
    make("div", { className: "clock-row" }, liveButton, back, playButton, fwd, speed),
    make("div", { className: "clock-row", hidden: !history }, trail, nearButton, recordButton, replayInfo), watchList, note);
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "World clock");
  document.body.append(bar);

  // The status-bar clock opens the timeline and shows the world time when it is not now.
  const status = document.querySelector("#status-clock");
  status?.setAttribute("role", "button");
  status?.setAttribute("tabindex", "0");
  status?.setAttribute("title", "World clock: change the time (L)");
  const open = (show = bar.hidden) => { bar.hidden = !show; document.body.classList.toggle("has-clock-bar", show); paint(); paintReplay?.(); paintWatches?.(); };
  status?.addEventListener("click", () => open());
  status?.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } });

  liveButton.addEventListener("click", () => clock.goLive());
  back.addEventListener("click", () => clock.shift(-3600_000));
  fwd.addEventListener("click", () => clock.shift(3600_000));
  playButton.addEventListener("click", () => (clock.playing ? clock.pause() : clock.play(Number(speed.value))));
  speed.addEventListener("change", () => clock.setRate(Number(speed.value)));
  slider.addEventListener("input", () => clock.seek(Date.now() + Number(slider.value) * 60000));
  close.addEventListener("click", () => open(false));

  function centre() {
    const canvas = scene.canvas;
    const spot = viewer.camera.pickEllipsoid(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2));
    if (!spot) return null;
    const c = Cesium.Cartographic.fromCartesian(spot);
    return { lat: Cesium.Math.toDegrees(c.latitude), lon: Cesium.Math.toDegrees(c.longitude) };
  }
  if (history) {
    trail.value = String(history.trailMinutes);
    trail.addEventListener("change", () => history.setTrail(Number(trail.value)));
    nearButton.addEventListener("click", () => {
      if (history.near) { history.setNear(null); return; }
      const here = centre();
      if (here) history.setNear({ ...here, radius: 15 });
    });
    recordButton.addEventListener("click", async () => {
      const here = centre();
      if (!here) return;
      try {
        await history.watch(here.lat, here.lon, `${here.lat.toFixed(3)}, ${here.lon.toFixed(3)}`);
        paintWatches();
      } catch (error) { replayInfo.textContent = error.message; }
    });
    history.onChange(() => paintReplay());
  }
  async function paintWatches() {
    if (!history || bar.hidden) return;
    try {
      const { watches } = await history.watches();
      watchList.replaceChildren(...watches.map((item) => {
        const stop = make("button", { "data-control": "time.record-stop", type: "button", title: `Stop recording ${item.name}` }, "×");
        stop.addEventListener("click", async () => { await history.unwatch(item.id); paintWatches(); });
        const hours = Math.max(0, item.remaining_s / 3600);
        return make("span", { className: "clock-watch" }, `● ${item.name} · ${item.fixes.toLocaleString()} fixes · ${hours.toFixed(1)} h left${item.error ? " · retrying" : ""} `, stop);
      }));
    } catch { watchList.textContent = ""; }
  }
  function paintReplay() {
    if (!history) return;
    replayInfo.textContent = history.active
      ? `Replaying ${history.shown} of ${history.recorded} recorded aircraft${history.near ? " through the map centre" : " in view"}`
      : "Move the clock back to replay recorded aircraft";
    nearButton.classList.toggle("is-on", Boolean(history.near));
    nearButton.textContent = history.near ? "Through here ✓" : "Only through here";
  }
  setInterval(() => { if (!bar.hidden) { paintReplay(); paintWatches(); } }, 5000);

  function lookLon() {
    const canvas = scene.canvas;
    const centre = viewer.camera.pickEllipsoid(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2));
    if (!centre) return null;
    return Cesium.Math.toDegrees(Cesium.Cartographic.fromCartesian(centre).longitude);
  }

  function paint() {
    const s = clock.state();
    const date = new Date(s.time);
    const utc = `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)} UTC`;
    const lon = lookLon();
    shownTime.textContent = utc;
    shownSun.textContent = lon == null ? "" : `solar ${solarTime(s.time, lon)} here`;
    shownOffset.textContent = s.live ? "" : offsetText(s.offset);
    if (document.activeElement !== slider) slider.value = String(Math.round(s.offset / 60000));
    liveButton.classList.toggle("is-on", s.live);
    playButton.textContent = s.playing ? "❚❚" : "▶";
    playButton.title = playButton.ariaLabel = s.playing ? "Pause" : "Play";
    speed.value = String(SPEEDS.find((entry) => entry.rate === s.rate)?.rate ?? 1);
    document.body.classList.toggle("is-time-shifted", !s.live);
    if (status) {
      status.textContent = s.live ? `${date.toISOString().slice(11, 19)} UTC` : `${utc.slice(5)} · ${offsetText(s.offset)}`;
      status.classList.toggle("is-shifted", !s.live);
    }
  }

  // Radar frames exist for the last three hours; the radar shows the nearest one it has.
  function syncWeather() {
    if (!weather) return;
    const minutes = Math.round(clock.offset / 60000);
    weather.followClock?.(clock.live ? 0 : minutes);
  }

  let satelliteTimer = null;
  clock.subscribe((s, kind) => {
    syncCesium();
    syncWeather();
    paint();
    if (space?.atTime && kind !== "tick") {
      clearTimeout(satelliteTimer);
      // Seeking settles first; while playing, positions are asked for about once a second.
      satelliteTimer = setTimeout(() => space.atTime(s.live ? null : clock.now(), s.playing ? s.rate : 0), 150);
    }
  });

  let lastSatellite = 0;
  setInterval(() => {
    clock.tick();
    if (clock.playing && space?.atTime && performance.now() - lastSatellite > 1000) {
      lastSatellite = performance.now();
      space.atTime(clock.now(), clock.rate);
    }
    if (!clock.playing) paint();
  }, TICK_MS);
  viewer.camera.moveEnd.addEventListener(paint);
  syncCesium();
  paint();

  return { open, paint, bar };
}
