// The Stories player: guided tours of the live globe, played like a video.
//
// A story is a list of chapters. Each chapter says where the camera goes, which layers show, how long it
// lasts, whether the camera turns slowly around what it looks at, and (optionally) what the world clock
// does. Every moment of a story is a function of its time, so the scrubber can seek anywhere, links open
// at the exact second (#play=<story>&t=<seconds>), and leaving puts back the camera, layers, clock and
// visual style the person had before.
//
// Stories here are Panopta's own, built on its keyless live layers, so what they show is what the feeds
// say now; the captions describe what to look for, not a fixed picture. The person's own story (the
// Stories panel) plays through the same player. The idea of a story browser with pins and a scrub-able
// player follows MIT-licensed prior work (THIRD_PARTY_NOTICES.md); none of its content is used.

import { TO_HORIZON } from "./farside.js";
import { Cesium } from "./scene.js";

export const SHIPPED = [
  {
    id: "north-atlantic", title: "Across the North Atlantic", place: [-30, 52],
    summary: "Follow the evening wave of flights from Europe to North America along the oceanic tracks.",
    chapters: [
      { title: "London's evening departures", layers: ["flights"], duration: 12, orbit: 1.2,
        camera: { lon: -0.45, lat: 51.2, height: 90000, heading: 0, pitch: -40 },
        caption: "Heathrow and Gatwick send long-haul flights west every few minutes. Each icon is a live ADS-B position." },
      { title: "Coasting out over Ireland", layers: ["flights"], duration: 12,
        camera: { lon: -9, lat: 50.5, height: 1_100_000, heading: 300, pitch: -55 },
        caption: "West of Ireland, radar coverage ends. Aircraft join organised oceanic tracks whose positions change daily with the jet stream." },
      { title: "The middle of the ocean", layers: ["flights"], duration: 14,
        camera: { lon: -34, lat: 50, height: 3_000_000, heading: 0, pitch: -75 },
        caption: "Lines of aircraft a few dozen kilometres apart, all at similar heights. Satellite ADS-B is what makes them visible here." },
      { title: "Arrival into New York", layers: ["flights"], duration: 12, orbit: 1.5,
        camera: { lon: -73.95, lat: 40.35, height: 110000, heading: 20, pitch: -38 },
        caption: "Flights from Europe descend into JFK and Newark, merging with domestic traffic." },
    ],
  },
  {
    id: "ring-of-fire", title: "The Ring of Fire", place: [-170, 10],
    summary: "Earthquakes of the last week and volcano alerts around the Pacific rim.",
    chapters: [
      { title: "The whole Pacific", layers: ["earthquakes", "volcano-alerts"], duration: 12, orbit: 0.6,
        camera: { lon: -170, lat: 8, height: 19_000_000, heading: 0, pitch: -90 },
        caption: "Most of the world's earthquakes happen where the Pacific plate meets its neighbours. Dots are magnitude 2.5+ from the past seven days." },
      { title: "Japan", layers: ["earthquakes"], duration: 12,
        camera: { lon: 140.5, lat: 32.5, height: 2_200_000, heading: 0, pitch: -55 },
        caption: "Four plates meet under Japan; small quakes are recorded here nearly every day." },
      { title: "Indonesia", layers: ["earthquakes"], duration: 11,
        camera: { lon: 118, lat: -10, height: 3_200_000, heading: 0, pitch: -60 },
        caption: "The Sunda arc bends around Indonesia, home to more active volcanoes than any other country." },
      { title: "The Andes", layers: ["earthquakes"], duration: 12, orbit: 0.8,
        camera: { lon: -71, lat: -34, height: 3_000_000, heading: 20, pitch: -50 },
        caption: "The Nazca plate dives under South America, building the Andes and some of the largest quakes on record." },
      { title: "Alaska and the Aleutians", layers: ["earthquakes", "volcano-alerts"], duration: 12,
        camera: { lon: -163, lat: 47, height: 2_800_000, heading: 0, pitch: -55 },
        caption: "The northern arc of the ring, watched by the Alaska Volcano Observatory. Volcano markers show the current alert level." },
    ],
  },
  {
    id: "crowded-sky", title: "A crowded sky", place: [-100, 40],
    summary: "Thousands of Starlink satellites, the space stations, and a day of orbits in sixteen seconds.",
    chapters: [
      { title: "Every Starlink satellite", layers: ["sat-starlink"], duration: 14, orbit: 3,
        camera: { lon: -40, lat: 20, height: 42_000_000, heading: 0, pitch: -90 },
        caption: "Each dot is one satellite, placed by SGP4 from CelesTrak's current elements. They fly in shells about 550 km up." },
      { title: "Looking up from the ground", layers: ["sat-starlink"], duration: 13,
        camera: { lon: -100, lat: 36, height: 2_600_000, heading: 0, pitch: -18 },
        caption: "Seen from low over North America, the shells form bands across the sky." },
      { title: "The space stations", layers: ["sat-stations"], duration: 12, orbit: 2,
        camera: { lon: 60, lat: 0, height: 14_000_000, heading: 0, pitch: -90 },
        caption: "The ISS and China's Tiangong circle the Earth about every 90 minutes, with crew aboard." },
      { title: "A day of orbits", layers: ["sat-stations"], duration: 16, clock: { offsetHours: 0, rate: 3600 },
        camera: { lon: 20, lat: 10, height: 30_000_000, heading: 0, pitch: -90 },
        caption: "The world clock runs at an hour per second: watch day and night sweep across the planet while the stations orbit." },
    ],
  },
  {
    id: "fire-season", title: "Where the world is burning", place: [22, -8],
    summary: "Satellite fire detections on every continent: farmland, savanna and wildfire.",
    chapters: [
      { title: "The whole planet", layers: ["active-fires"], duration: 12, orbit: 0.8,
        camera: { lon: 20, lat: 5, height: 17_000_000, heading: 0, pitch: -90 },
        caption: "Every hot spot seen by NASA's VIIRS and MODIS sensors in the last day. Most are planned burns on farms and grassland." },
      { title: "Africa's savanna", layers: ["active-fires"], duration: 12,
        camera: { lon: 22, lat: -14, height: 3_400_000, heading: 0, pitch: -60 },
        caption: "Central and southern Africa have the most fires on Earth, set each dry season to clear grass and fields." },
      { title: "Western North America", layers: ["active-fires", "fire-perimeters"], duration: 13, orbit: 1,
        camera: { lon: -120, lat: 33, height: 1_700_000, heading: 0, pitch: -50 },
        caption: "Large wildfires carry mapped perimeters from the US interagency fire centre when they are burning." },
      { title: "Australia", layers: ["active-fires"], duration: 11,
        camera: { lon: 134, lat: -30, height: 4_200_000, heading: 0, pitch: -65 },
        caption: "Northern Australia burns in the dry season; the south in summer." },
      { title: "The Amazon", layers: ["active-fires"], duration: 12,
        camera: { lon: -58, lat: -14, height: 3_000_000, heading: 0, pitch: -55 },
        caption: "Fires at the forest edge often follow land clearing. Detections are densest from August to October." },
    ],
  },
  {
    id: "weather-watch", title: "Storm watch", place: [-95, 30],
    summary: "Rain radar, lightning and tropical cyclone forecasts in one sweep.",
    chapters: [
      { title: "Storms around the world", layers: ["cyclone-forecasts", "lightning"], duration: 12, orbit: 0.6,
        camera: { lon: -40, lat: 15, height: 18_000_000, heading: 0, pitch: -90 },
        caption: "Lightning strikes from the last minutes and the forecast tracks of any active tropical cyclones." },
      { title: "Radar over the United States", layers: ["rain-radar", "lightning"], duration: 13,
        camera: { lon: -95, lat: 31, height: 4_400_000, heading: 0, pitch: -60 },
        caption: "NOAA's radar mosaic shows where rain is falling now; the Weather panel can replay the last three hours." },
      { title: "The western Pacific", layers: ["cyclone-forecasts", "cyclones"], duration: 12,
        camera: { lon: 135, lat: 10, height: 6_500_000, heading: 0, pitch: -65 },
        caption: "The busiest typhoon basin on Earth. Forecast cones appear here when a storm is active." },
      { title: "Lightning over Europe", layers: ["lightning"], duration: 11, orbit: 1,
        camera: { lon: 10, lat: 42, height: 2_800_000, heading: 0, pitch: -55 },
        caption: "Strikes detected by the Blitzortung volunteer network, which is densest over Europe." },
    ],
  },
  {
    id: "gnss-trouble", title: "Where GPS goes wrong", place: [22, 57],
    summary: "Regions where aircraft report degraded satellite navigation, from public ADS-B data.",
    chapters: [
      { title: "The Baltic", layers: ["gnss-interference", "flights"], duration: 13,
        camera: { lon: 22, lat: 54, height: 1_600_000, heading: 0, pitch: -60 },
        caption: "Cells shaded by the share of aircraft reporting low navigation accuracy yesterday. Interference here has been common since 2023; the data alone does not say who causes it." },
      { title: "The eastern Mediterranean", layers: ["gnss-interference", "flights"], duration: 12,
        camera: { lon: 34, lat: 30.5, height: 1_300_000, heading: 0, pitch: -60 },
        caption: "Aircraft over the Levant often report degraded positions near conflict areas." },
      { title: "The Black Sea", layers: ["gnss-interference", "flights"], duration: 12, orbit: 1,
        camera: { lon: 34, lat: 41, height: 1_600_000, heading: 0, pitch: -55 },
        caption: "Shading reflects what aircraft broadcast; areas with few flights show little even when interference is present." },
    ],
  },
];

const FLY_S = 3;

/** Where a story time (seconds) falls: { index, elapsed } in seconds. */
export function chapterAt(story, seconds) {
  let start = 0;
  for (const [index, chapter] of story.chapters.entries()) {
    if (seconds < start + chapter.duration || index === story.chapters.length - 1) {
      return { index, elapsed: Math.max(0, Math.min(chapter.duration, seconds - start)), start };
    }
    start += chapter.duration;
  }
  return { index: 0, elapsed: 0, start: 0 };
}

export const durationOf = (story) => story.chapters.reduce((sum, chapter) => sum + chapter.duration, 0);
const clockText = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function createStoryPlayer(app, { say = () => {} } = {}) {
  const { earth, layers, clock, optics, director } = app;
  const { viewer, scene } = earth;
  const camera = viewer.camera;
  const make = (tag, { "data-control": id, ...props } = {}, ...kids) => { const node = Object.assign(document.createElement(tag), props); if (id) node.dataset.control = id; node.append(...kids.filter(Boolean)); return node; };

  let story = null;
  let time = 0;          // seconds into the story
  let playing = false;
  let chapterIndex = -1;
  let orbitTarget = null;
  let saved = null;
  let last = 0;
  let flying = false;

  // --- Player UI (placeholder look in Panopta's current style; the owner decides the design) ------
  const title = make("strong", { className: "player-title" });
  const chapterLabel = make("span", { className: "player-chapter" });
  const prev = make("button", { "data-control": "story.previous", type: "button", className: "player-button", title: "Previous chapter (←)", ariaLabel: "Previous chapter" }, "⏮");
  const playButton = make("button", { "data-control": "story.play", type: "button", className: "player-button is-main", title: "Play (Space)", ariaLabel: "Play" }, "▶");
  const next = make("button", { "data-control": "story.next", type: "button", className: "player-button", title: "Next chapter (→)", ariaLabel: "Next chapter" }, "⏭");
  const scrub = make("input", { "data-control": "story.time", type: "range", min: "0", max: "100", step: "0.1", value: "0", className: "player-scrub", ariaLabel: "Story time" });
  const ticks = make("div", { className: "player-ticks", ariaHidden: "true" });
  const track = make("div", { className: "player-track" }, scrub, ticks);
  const timeLabel = make("output", { className: "player-time" });
  const shareButton = make("button", { "data-control": "story.share", type: "button", className: "player-button", title: "Copy a link to this moment" }, "Share");
  const closeButton = make("button", { "data-control": "story.close", type: "button", className: "icon-button", title: "Leave the story (Esc)", ariaLabel: "Leave the story" }, "×");
  const bar = make("div", { className: "player-bar", hidden: true },
    make("div", { className: "player-head" }, title, chapterLabel, shareButton, closeButton),
    make("div", { className: "player-row" }, prev, playButton, next, track, timeLabel));
  bar.setAttribute("role", "region");
  bar.setAttribute("aria-label", "Story player");
  const caption = make("aside", { className: "player-caption", hidden: true });
  caption.setAttribute("aria-live", "polite");
  document.body.append(caption, bar);

  prev.addEventListener("click", () => step(-1));
  next.addEventListener("click", () => step(1));
  playButton.addEventListener("click", () => (playing ? pause() : play()));
  scrub.addEventListener("input", () => seek((Number(scrub.value) / 100) * durationOf(story), { scrubbing: true }));
  scrub.addEventListener("change", () => seek((Number(scrub.value) / 100) * durationOf(story)));
  shareButton.addEventListener("click", share);
  closeButton.addEventListener("click", () => close());

  // --- Saving and restoring the person's globe ----------------------------------------------------
  function remember() {
    const c = camera.positionCartographic;
    saved = {
      camera: { destination: Cesium.Cartesian3.fromRadians(c.longitude, c.latitude, c.height), orientation: { heading: camera.heading, pitch: camera.pitch, roll: camera.roll } },
      layers: layers.active().map((st) => st.layer.id),
      clock: clock.live ? null : { time: clock.now(), playing: clock.playing, rate: clock.rate },
      optics: optics?.mode,
    };
  }

  function restore() {
    if (!saved) return;
    const wanted = new Set(saved.layers);
    for (const st of layers.states) if (st.selected !== wanted.has(st.layer.id)) layers.setLayer(st.layer.id, wanted.has(st.layer.id));
    if (saved.clock) { clock.seek(saved.clock.time); if (saved.clock.playing) clock.play(saved.clock.rate); } else clock.goLive();
    if (saved.optics && optics?.mode !== saved.optics) optics.set(saved.optics);
    camera.flyTo({ ...saved.camera, duration: 1.6 });
    saved = null;
  }

  // --- Chapters ---------------------------------------------------------------------------------
  const storyLayers = () => new Set(story.chapters.flatMap((chapter) => chapter.layers ?? []));

  function applyLayers(chapter) {
    if (chapter.scene) return; // the person's own chapters restore their whole scene
    const want = new Set(chapter.layers ?? []);
    for (const id of storyLayers()) layers.setLayer(id, want.has(id));
  }

  function applyClock(chapter) {
    if (chapter.scene) return;
    if (chapter.clock) {
      clock.seek(Date.now() + (chapter.clock.offsetHours ?? 0) * 3600_000);
      if (chapter.clock.rate && playing) clock.play(chapter.clock.rate);
    } else if (!clock.live) clock.goLive();
  }

  function releaseOrbit() {
    if (orbitTarget) camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    orbitTarget = null;
  }

  // The ground point the chapter's camera looks at, for turning around it.
  function targetOf(view) {
    const position = Cesium.Cartesian3.fromDegrees(view.lon, view.lat, view.height);
    const heading = Cesium.Math.toRadians(view.heading), pitch = Cesium.Math.toRadians(view.pitch);
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(position);
    const local = new Cesium.Cartesian3(Math.sin(heading) * Math.cos(pitch), Math.cos(heading) * Math.cos(pitch), Math.sin(pitch));
    const direction = Cesium.Matrix4.multiplyByPointAsVector(enu, local, new Cesium.Cartesian3());
    Cesium.Cartesian3.normalize(direction, direction);
    const hit = Cesium.IntersectionTests.rayEllipsoid(new Cesium.Ray(position, direction), Cesium.Ellipsoid.WGS84);
    if (!hit) return null;
    const point = Cesium.Ray.getPoint(new Cesium.Ray(position, direction), hit.start);
    return { point, range: Cesium.Cartesian3.distance(position, point), pitch };
  }

  // Put the camera where the chapter has it `elapsed` seconds in (after the fly-in, turning if it orbits).
  function placeCamera(chapter, elapsed) {
    const view = chapter.camera ?? chapter.scene?.camera;
    if (!view) return;
    const turn = chapter.orbit ? Cesium.Math.toRadians(chapter.orbit * Math.max(0, elapsed - FLY_S)) : 0;
    if (chapter.orbit) {
      const target = targetOf(view);
      if (target) {
        orbitTarget = target;
        camera.lookAt(target.point, new Cesium.HeadingPitchRange(Cesium.Math.toRadians(view.heading) + turn, target.pitch, target.range));
        return;
      }
    }
    releaseOrbit();
    camera.setView({ destination: Cesium.Cartesian3.fromDegrees(view.lon, view.lat, view.height),
      orientation: { heading: Cesium.Math.toRadians(view.heading), pitch: Cesium.Math.toRadians(view.pitch), roll: 0 } });
  }

  async function enterChapter(index, elapsed, { fly }) {
    const chapter = story.chapters[index];
    chapterIndex = index;
    releaseOrbit();
    if (chapter.scene) {
      // The person's own chapter: its saved scene (layers, drawings, camera), flown to by the director.
      flying = true;
      try { await director.restore(structuredClone(chapter.scene)); } catch (error) { say(`This chapter could not open: ${error.message}`); }
      flying = false;
    } else {
      applyLayers(chapter);
      applyClock(chapter);
      const view = chapter.camera;
      if (fly && elapsed < 0.5) {
        flying = true;
        camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(view.lon, view.lat, view.height),
          orientation: { heading: Cesium.Math.toRadians(view.heading), pitch: Cesium.Math.toRadians(view.pitch), roll: 0 },
          duration: Math.min(FLY_S, chapter.duration / 2), easingFunction: Cesium.EasingFunction.QUADRATIC_IN_OUT,
          complete: () => { flying = false; }, cancel: () => { flying = false; } });
      } else placeCamera(chapter, elapsed);
    }
    paintCaption(chapter, index);
  }

  function paintCaption(chapter, index) {
    const sources = new Map();
    for (const id of chapter.layers ?? []) {
      const layer = layers.state(id)?.layer;
      for (const source of layer?.sources ?? []) sources.set(source.name, source.url);
    }
    const credit = sources.size ? make("p", { className: "player-sources" }, "Data: ",
      ...[...sources].flatMap(([name, url], i) => [i ? ", " : "", make("a", { href: url, target: "_blank", rel: "noopener", textContent: name })])) : null;
    caption.replaceChildren(make("p", { className: "kicker" }, `Chapter ${index + 1} of ${story.chapters.length}`),
      make("h3", {}, chapter.title), chapter.caption ? make("p", {}, chapter.caption) : null, credit);
    caption.hidden = false;
    chapterLabel.textContent = `${index + 1}/${story.chapters.length} · ${chapter.title}`;
  }

  function paint() {
    if (!story) return;
    const total = durationOf(story);
    if (document.activeElement !== scrub) scrub.value = String(total ? (time / total) * 100 : 0);
    timeLabel.textContent = `${clockText(time)} / ${clockText(total)}`;
    playButton.textContent = playing ? "❚❚" : "▶";
    playButton.ariaLabel = playButton.title = playing ? "Pause (Space)" : "Play (Space)";
    prev.disabled = chapterIndex <= 0 && time < 1;
    next.disabled = chapterIndex >= story.chapters.length - 1;
  }

  // --- Playback ---------------------------------------------------------------------------------
  // Driven by animation frames, with a timer as a fallback when the tab draws no frames (hidden or
  // throttled), so story time never stalls.
  let lastFrame = 0;
  function frame(now) {
    lastFrame = performance.now();
    advance(now);
    requestAnimationFrame(frame);
  }
  setInterval(() => { if (performance.now() - lastFrame > 200) advance(performance.now()); }, 100);

  function advance(now) {
    if (!story) { last = 0; return; }
    const dt = last ? Math.min(0.25, (now - last) / 1000) : 0;
    last = now;
    if (playing) {
      time = Math.min(durationOf(story), time + dt);
      const at = chapterAt(story, time);
      if (at.index !== chapterIndex) enterChapter(at.index, at.elapsed, { fly: true });
      else if (!flying && story.chapters[at.index].orbit && !story.chapters[at.index].scene) placeCamera(story.chapters[at.index], at.elapsed);
      if (time >= durationOf(story)) { pause(); say("End of the story. Press × to go back to your globe."); }
      scene.requestRender();
      paint();
    }
  }

  function play() {
    if (!story) return;
    if (time >= durationOf(story) - 0.05) { time = 0; chapterIndex = -1; }
    playing = true;
    last = 0;
    const at = chapterAt(story, time);
    if (at.index !== chapterIndex) enterChapter(at.index, at.elapsed, { fly: true });
    else {
      const chapter = story.chapters[at.index];
      if (chapter.clock?.rate && !chapter.scene) clock.play(chapter.clock.rate);
    }
    document.body.classList.add("is-story-playing");
    paint();
  }

  function pause() {
    playing = false;
    releaseOrbit(); // paused, the camera is the person's to move
    if (clock.playing) clock.pause();
    document.body.classList.remove("is-story-playing");
    paint();
  }

  function seek(seconds, { scrubbing = false } = {}) {
    if (!story) return;
    time = Math.max(0, Math.min(durationOf(story), seconds));
    const at = chapterAt(story, time);
    const chapter = story.chapters[at.index];
    if (at.index !== chapterIndex) enterChapter(at.index, at.elapsed, { fly: false });
    else if (!chapter.scene) placeCamera(chapter, at.elapsed);
    if (!playing && !scrubbing) releaseOrbit();
    scene.requestRender();
    paint();
  }

  function step(direction) {
    if (!story) return;
    const at = chapterAt(story, time);
    // Back within the first two seconds of a chapter goes to the previous one; otherwise to its start.
    const target = direction < 0 && at.elapsed > 2 ? at.index : Math.max(0, Math.min(story.chapters.length - 1, at.index + direction));
    const start = story.chapters.slice(0, target).reduce((sum, chapter) => sum + chapter.duration, 0);
    time = start;
    chapterIndex = -1;
    enterChapter(target, 0, { fly: true });
    paint();
  }

  /** Play a story (a shipped id or a story object) from `at` seconds. */
  function open(which, at = 0, { autoplay = true } = {}) {
    const next_ = typeof which === "string" ? SHIPPED.find((item) => item.id === which) : which;
    if (!next_?.chapters?.length) { say("That story could not be found."); return false; }
    if (!story) {
      remember();
      // A story shows only its own layers; the person's come back when it closes.
      for (const id of saved.layers) layers.setLayer(id, false);
    } else {
      pause();
      for (const id of storyLayers()) layers.setLayer(id, false);
    }
    story = next_;
    chapterIndex = -1;
    time = 0;
    title.textContent = story.title;
    ticks.replaceChildren(...story.chapters.slice(1).map((_, i) => {
      const start = story.chapters.slice(0, i + 1).reduce((sum, chapter) => sum + chapter.duration, 0);
      return make("span", { style: `left:${(start / durationOf(story)) * 100}%` });
    }));
    shareButton.hidden = !SHIPPED.includes(story);
    bar.hidden = false;
    document.body.classList.add("has-story");
    pins.show = labels.show = false;
    seek(at);
    if (autoplay) play(); else enterChapter(chapterAt(story, time).index, chapterAt(story, time).elapsed, { fly: true });
    return true;
  }

  function close() {
    if (!story) return;
    pause();
    releaseOrbit();
    story = null;
    chapterIndex = -1;
    bar.hidden = true;
    caption.hidden = true;
    document.body.classList.remove("has-story", "is-story-playing");
    restore();
    if (history.replaceState && /play=/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
  }

  async function share() {
    if (!story || !SHIPPED.includes(story)) return;
    const url = `${location.origin}${location.pathname}#play=${story.id}&t=${Math.floor(time)}`;
    try { await navigator.clipboard.writeText(url); say("Link to this moment of the story copied."); }
    catch { window.prompt("Copy this link:", url); }
  }

  function fromHash() {
    const hash = new URLSearchParams(location.hash.slice(1));
    const id = hash.get("play");
    if (!id) return false;
    const seconds = Number(hash.get("t")) || 0;
    return open(id, Math.max(0, seconds));
  }

  // Keys while a story is open: Space plays and pauses, ← → change chapter, Esc leaves.
  document.addEventListener("keydown", (event) => {
    if (!story || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.closest?.("input:not([type=range]), textarea, select, [contenteditable]")) return;
    const handled = { " ": () => (playing ? pause() : play()), ArrowLeft: () => step(-1), ArrowRight: () => step(1), Escape: () => close() }[event.key];
    if (!handled) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    handled();
  }, true);

  // Leaving by moving the camera while playing pauses (the person took over).
  const canvas = scene.canvas;
  canvas.addEventListener("pointerdown", () => { if (story && playing) pause(); });
  canvas.addEventListener("wheel", () => { if (story && playing) pause(); }, { passive: true });

  // --- Explore: a pin per shipped story while the Stories panel is open ----------------------------
  const pins = scene.primitives.add(new Cesium.PointPrimitiveCollection());
  const labels = scene.primitives.add(new Cesium.LabelCollection());
  for (const item of SHIPPED) {
    const position = Cesium.Cartesian3.fromDegrees(item.place[0], item.place[1], 20000);
    pins.add({ position, pixelSize: 11, color: Cesium.Color.fromCssColorString("#ffd166"), outlineColor: Cesium.Color.fromCssColorString("#06141c"),
      outlineWidth: 2, disableDepthTestDistance: TO_HORIZON, id: { kind: "story", story: item.id } });
    labels.add({ position, text: item.title, font: "600 12px system-ui, sans-serif", fillColor: Cesium.Color.WHITE,
      outlineColor: Cesium.Color.fromCssColorString("#03080d"), outlineWidth: 3, style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      pixelOffset: new Cesium.Cartesian2(0, -16), disableDepthTestDistance: TO_HORIZON, id: { kind: "story", story: item.id } });
  }
  pins.show = labels.show = false;
  const handler = new Cesium.ScreenSpaceEventHandler(canvas);
  handler.setInputAction((click) => {
    if (!pins.show) return;
    const picked = scene.pick(click.position, 12, 12);
    if (picked?.id?.kind === "story") open(picked.id.story);
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  function showPins(on) {
    const show = on && !story;
    if (pins.show === show) return;
    pins.show = labels.show = show;
    scene.requestRender();
  }

  /** The list of stories for the Stories panel. `own` is the person's story, if it has chapters. */
  function browser(own) {
    const row = (item, action) => make("li", { className: "story-row" },
      make("button", { "data-control": "story.start", type: "button", className: "story-play", ariaLabel: `Play ${item.title}`, onclick: action }, "▶"),
      make("div", {}, make("strong", {}, item.title),
        make("p", {}, `${item.summary ?? ""}${item.summary ? " · " : ""}${clockText(durationOf(item))}, ${item.chapters.length} chapters`)));
    const list = make("ul", { className: "story-list" }, ...SHIPPED.map((item) => row(item, () => open(item.id))));
    if (own?.chapters?.length) {
      const mine = { title: own.title || "Your story", summary: "Your chapters", chapters: own.chapters.map((chapter) => ({ ...chapter, duration: chapter.duration ?? 8 })) };
      list.prepend(row(mine, () => open(mine)));
    }
    return make("section", { className: "story-browser" }, make("h3", { className: "drawer-sub" }, "Watch"),
      make("p", { className: "drawer-note" }, "Guided tours of the live globe. Yellow pins mark them on the map while this panel is open."), list);
  }

  requestAnimationFrame(frame);
  return { open, close, play, pause, seek, step, fromHash, browser, showPins,
    get story() { return story; }, get time() { return time; }, get playing() { return playing; }, get chapter() { return chapterIndex; } };
}
