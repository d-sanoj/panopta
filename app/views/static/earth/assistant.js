// The globe assistant. Type, or talk: hold Space anywhere on the globe to speak (push to talk), or turn
// on the mic for a hands-free conversation. The server's model (OpenAI or Gemini) turns each request
// into actions this app runs, as many as a request needs and in order: fly, route, follow a flight or
// a satellite, open a camera, turn layers on, compare imagery, change the look. Replies are spoken.
// It remembers the last few exchanges, so "now zoom out" or "follow the other one" work.

import { Cesium } from "./scene.js";
import { AIR_LAYERS } from "./air.js";

const RAD = Math.PI / 180;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createAssistant(app, { api, say }) {
  const { earth, layers, air, space, optics, timemachine, director, buildings, ui, nav, info, viewshed, weather, traffic, select } = app;
  const button = document.querySelector("#ask-button");
  const bar = document.querySelector("#ask");
  const form = bar.querySelector("form");
  const input = bar.querySelector("input");
  const mic = bar.querySelector(".ask-mic");
  const output = bar.querySelector(".ask-reply");
  const hint = Object.assign(document.createElement("p"), { className: "ask-hint", textContent: "Hold Space to talk · 🎙 for a hands-free conversation · Esc to close" });
  bar.append(hint);
  const orb = Object.assign(document.createElement("div"), { className: "voice-orb", hidden: true });
  orb.setAttribute("aria-live", "polite");
  document.body.append(orb);
  let provider = null;
  const history = [];

  fetch(`${api}/assistant`).then((response) => response.json()).then((data) => {
    provider = data.provider;
    button.title = provider ? `Ask the globe (${data.model}) · Ctrl+K · hold Space to talk` : "Ask the globe: needs OPENAI_API_KEY or GEMINI_API_KEY";
  }).catch(() => {});

  function openBar() {
    bar.hidden = false;
    input.focus();
    if (!provider) output.textContent = "The assistant needs OPENAI_API_KEY or GEMINI_API_KEY in .env (see API keys).";
  }
  button.addEventListener("click", () => (bar.hidden ? openBar() : (bar.hidden = true)));

  // --- Helpers the actions use -----------------------------------------------------------------
  async function findPlace(name) {
    const response = await fetch(`${api}/places?q=${encodeURIComponent(name)}`);
    const data = await response.json();
    const feature = (Array.isArray(data) ? data : data.features ?? [])[0];
    if (!feature) throw new Error(`I could not find ${name}.`);
    const [lon, lat] = feature.geometry.coordinates;
    return { lon, lat };
  }
  async function flyToPlace(name, view) {
    const { lon, lat } = await findPlace(name);
    const range = view === "street" ? 700 : view === "overview" ? 6e5 : 6000;
    earth.flyTo({ lon, lat, range, pitch: view === "overview" ? -70 : -35, duration: 3 });
    return { lon, lat };
  }

  const kindOf = (st, feature) => (AIR_LAYERS.has(st.layer.id) ? "aircraft"
    : Number.isFinite(Number(feature.properties?.["Altitude (km)"])) ? "satellite" : "feature");
  const keyOf = (feature) => String(feature.properties["ICAO address"] ?? feature.properties.title ?? "");

  function search(query, filter = () => true) {
    const words = String(query).toLowerCase().split(/\s+/).filter((word) => word.length > 1);
    let best = null;
    for (const st of layers.active()) {
      if (!filter(st)) continue;
      for (const feature of st.features ?? []) {
        const title = String(feature.properties?.title ?? "").toLowerCase();
        if (!title) continue;
        const text = `${title} ${String(feature.properties?.subtitle ?? "").toLowerCase()} ${st.layer.name.toLowerCase()}`;
        const hits = words.filter((word) => text.includes(word)).length;
        if (!hits) continue;
        const score = hits * 10 + (title === String(query).toLowerCase() ? 50 : 0) + (title.startsWith(words[0] ?? "") ? 5 : 0);
        if (!best || score > best.score) best = { score, st, feature };
      }
    }
    return best && best.score >= Math.min(words.length, 2) * 10 ? best : null;
  }

  function open(found) {
    const { st, feature } = found;
    const kind = kindOf(st, feature);
    select({ kind, layer: st.layer, feature, key: keyOf(feature) });
    if (kind === "feature" && feature.geometry?.type === "Point") {
      const [lon, lat] = feature.geometry.coordinates;
      earth.flyTo({ lon, lat, range: st.layer.category === "Cameras" ? 450 : 4000, pitch: st.layer.category === "Cameras" ? -22 : -40, duration: 2.5 });
    }
    return kind;
  }

  async function waitForLayers(ids, ms = 12000) {
    const until = performance.now() + ms;
    while (performance.now() < until) {
      if (ids.every((id) => { const st = layers.state(id); return !st?.selected || ["ok", "stale", "error", "zoom"].includes(st.status); })) return;
      await wait(250);
    }
  }

  const ACTIONS = {
    fly_to_place: ({ place, view }) => flyToPlace(place, view),
    fly_to_coordinates: ({ lat, lon, altitude_m }) => earth.flyTo({ lon, lat, height: altitude_m || 5000, pitch: -50 }),
    camera: ({ action }) => {
      const { lon, lat } = earth.center();
      const height = earth.cameraHeight();
      if (action === "zoom_in") nav.zoomIn();
      else if (action === "zoom_out") nav.zoomOut();
      else if (action === "whole_earth") nav.wholeEarth();
      else if (action === "all_satellites") {
        if (!layers.active().some((st) => st.layer.id === "satellites" || st.layer.id.startsWith("sat-"))) layers.setLayer("sat-active", true);
        nav.wholeSky();
      } else if (action === "north_up") nav.northUp();
      else if (action === "top_down") earth.viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(lon, lat, Math.max(800, height)), duration: 1.5 });
      else if (action === "tilt_3d") earth.flyTo({ lon, lat, range: Math.max(1500, Math.min(height * 1.6, 4e6)), pitch: -32, heading: earth.viewer.camera.heading / RAD, duration: 1.8 });
      else if (action === "orbit") director.orbit();
      else if (action === "stop") { director.stop?.(); nav.stopDrive(); }
    },
    set_layers: async ({ on = [], off = [] }) => {
      for (const id of off) layers.setLayer(id, false);
      const turned = on.filter((id) => layers.setLayer(id, true));
      if (turned.length) await waitForLayers(turned, 6000);
    },
    navigate: async ({ from, to, mode = "car", drive }, said = "") => {
      // Models sometimes drop the start; take it from the request itself ("from X to Y") when they do.
      const named = /\bfrom\s+(.+?)\s+to\s+(.+?)(?:[.?!]|\s+(?:and|then|by|in)\b|$)/i.exec(said);
      if (!from && named) { from = named[1]; to = to || named[2]; }
      ui.toggle("navigate");
      nav.setRoute(from, to);
      const result = await nav.navigate(from ?? "", to, mode);
      if (result && drive) setTimeout(() => nav.startDrive(), 2600);
      return result ? `${result.mode === "flight" ? "Flight" : "Route"} ${Math.round(result.distance_km)} km, about ${result.duration_min} minutes.` : null;
    },
    follow_flight: ({ call_sign, view }) => {
      const found = air.findByCallSign(call_sign) ?? (() => {
        const hit = search(call_sign, (st) => AIR_LAYERS.has(st.layer.id));
        return hit ? { layerId: hit.st.layer.id, feature: hit.feature } : null;
      })();
      if (!found) throw new Error(`${call_sign} is not among the aircraft loaded here. Turn on Aircraft and fly near it.`);
      air.follow(found.layerId, found.feature, view === "cockpit" ? "cockpit" : "chase");
    },
    flight_view: ({ mode }) => {
      if (!air.following) throw new Error("No flight is being followed.");
      if (mode === "leave") air.stop(); else air.setMode(mode);
    },
    follow_satellite: async ({ name }) => {
      const isSat = (st) => st.layer.id === "satellites" || st.layer.id === "iss" || st.layer.id.startsWith("sat-");
      let hit = search(name, isSat);
      if (!hit) {
        const id = /\biss\b|space station|zarya/i.test(name) ? "iss" : /starlink/i.test(name) ? "sat-starlink" : "sat-active";
        layers.setLayer(id, true);
        await waitForLayers([id]);
        hit = search(name, isSat);
      }
      if (!hit) throw new Error(`I could not find a satellite called ${name}.`);
      open(hit);
      await wait(400);
      space.ride(hit.feature);
    },
    select_feature: ({ query }) => {
      const hit = search(query);
      if (!hit) throw new Error(`Nothing called “${query}” is loaded. Turn its layer on first.`);
      open(hit);
      return String(hit.feature.properties.title);
    },
    show_nearest_camera: async ({ place }) => {
      if (place) { await flyToPlace(place, "city"); await wait(3400); }
      const cameraLayers = layers.active().filter((st) => st.layer.category === "Cameras" && st.features?.length);
      if (!cameraLayers.length) throw new Error("Turn on a camera layer for this area first.");
      const { lon, lat } = earth.center();
      let best = null;
      for (const st of cameraLayers) {
        for (const feature of st.features) {
          if (feature.geometry?.type !== "Point") continue;
          const [x, y] = feature.geometry.coordinates;
          const d = (x - lon) ** 2 * Math.cos(lat * RAD) ** 2 + (y - lat) ** 2;
          if (!best || d < best.d) best = { d, st, feature };
        }
      }
      if (!best) throw new Error("No camera is loaded near here.");
      open(best);
      return String(best.feature.properties.title);
    },
    set_basemap: ({ id }) => { earth.setBasemap(id); ui.paint(); },
    set_optics: ({ mode }) => { optics.set(mode); ui.paint(); },
    set_lighting: async ({ sunlight, night_close, hour_offset }) => {
      if (typeof sunlight === "boolean") earth.setLighting(sunlight);
      if (typeof night_close === "boolean") earth.setNightClose(night_close);
      if (typeof hour_offset === "number") await ui.restore({ sunOffset: Math.max(-12, Math.min(12, hour_offset)) });
      ui.paint();
    },
    weather_motion: ({ wind, loop }) => {
      if (typeof wind === "boolean") weather.setWind(wind);
      if (loop === "play") weather.play();
      else if (loop === "pause") weather.pause();
      else if (loop === "live") { weather.pause(); weather.setOffset(0); }
      ui.paint();
    },
    traffic_simulation: ({ on, speed }) => {
      if (speed) traffic.setSpeed(speed);
      traffic.set(on);
      if (on && earth.cameraHeight() > 30000) say("Traffic starts when you zoom in to a city.");
      ui.paint();
    },
    set_buildings: ({ on }) => { buildings.setEnabled(on); ui.paint(); },
    toggle_photoreal: async ({ on }) => {
      const ok = await earth.setPhotoreal(on);
      buildings.sync();
      if (on && !ok) throw new Error("Photoreal 3D needs GOOGLE_MAPS_API_KEY or CESIUM_ION_TOKEN.");
    },
    compare_imagery: ({ before_year, after_year }) => { timemachine.compareYears(before_year, after_year); ui.toggle("imagery"); },
    newest_imagery: () => timemachine.findScenes(),
    director: ({ action }) => {
      if (action === "add_shot") director.addShot();
      else if (action === "play_tour") { if (!director.shotCount) throw new Error("The tour has no shots yet."); director.play(); }
      else if (action === "clear_drawings") director.clearDrawings();
      else if (action === "save_scene") director.copyLink();
    },
    open_panel: ({ panel }) => (panel === "none" ? ui.close() : ui.toggle(panel)),
    clear: () => {
      nav.clearRoute();
      air.stop();
      info.close();
      viewshed.clear();
      document.dispatchEvent(new CustomEvent("earth:deselect"));
    },
  };

  // What to say when the model acted without words.
  function describe({ name, args = {} }) {
    const layerName = (id) => layers.state(id)?.layer.name ?? id;
    switch (name) {
      case "fly_to_place": return `Flying to ${args.place}.`;
      case "fly_to_coordinates": return "Flying there.";
      case "camera": return ({ zoom_in: "Zooming in.", zoom_out: "Zooming out.", whole_earth: "Here is the whole Earth.",
        all_satellites: "Zooming out past geostationary orbit so you can see every satellite.", north_up: "North is up.",
        top_down: "Looking straight down.", tilt_3d: "Tilting to a 3D view.", orbit: "Orbiting the view.", stop: "Stopped." })[args.action] ?? "Moving the camera.";
      case "set_layers": return [args.on?.length ? `Showing ${args.on.map(layerName).join(", ")}.` : "", args.off?.length ? `Hid ${args.off.map(layerName).join(", ")}.` : ""].join(" ").trim();
      case "follow_flight": return `Following ${args.call_sign}${args.view === "cockpit" ? " from the cockpit" : ""}.`;
      case "flight_view": return args.mode === "leave" ? "Left the flight view." : `${args.mode} view.`;
      case "follow_satellite": return `Riding along with ${args.name}.`;
      case "select_feature": return `Opening ${args.query}.`;
      case "show_nearest_camera": return "Opening the nearest live camera.";
      case "set_basemap": return "Changed the base imagery.";
      case "weather_motion": return [typeof args.wind === "boolean" ? (args.wind ? "Animated wind on." : "Animated wind off.") : "",
        args.loop === "play" ? "Looping the last three hours." : args.loop === "pause" ? "Paused the loop." : args.loop === "live" ? "Back to live weather." : ""].join(" ").trim();
      case "traffic_simulation": return args.on ? "Traffic simulation on." : "Traffic simulation off.";
      case "set_optics": return args.mode === "off" ? "Normal view." : `${args.mode.toUpperCase()} mode.`;
      case "compare_imagery": return `Comparing ${args.before_year} with ${args.after_year}. Drag the divider.`;
      case "navigate": return "";
      default: return `${name.replace(/_/g, " ")}.`;
    }
  }

  function context() {
    const camera = earth.viewer.camera.positionCartographic;
    const centre = earth.center();
    const following = air.following;
    const current = info.current;
    return {
      camera: { lat: +Cesium.Math.toDegrees(camera.latitude).toFixed(3), lon: +Cesium.Math.toDegrees(camera.longitude).toFixed(3), altitude_m: Math.round(camera.height) },
      view_centre: { lat: +centre.lat.toFixed(3), lon: +centre.lon.toFixed(3) },
      layers_on: layers.active().map((st) => ({ id: st.layer.id, count: st.count ?? null, status: st.status })),
      following_flight: following ? String(air.findByKey?.(following.key)?.properties?.title ?? following.key) : null,
      selected: current ? String(current.feature?.properties?.title ?? "") : null,
      utc: new Date().toISOString().slice(0, 16),
    };
  }

  // --- Asking ----------------------------------------------------------------------------------
  let busy = false;
  async function ask(text) {
    text = text.trim();
    if (!text || busy) return;
    busy = true;
    output.textContent = "Thinking…";
    showOrb(`“${text}”`, true);
    bar.classList.add("is-busy");
    try {
      const response = await fetch(`${api}/assistant`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, context: context(), history: history.slice(-8) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
      const notes = [], problems = [];
      for (const action of data.actions ?? []) {
        try {
          const note = await ACTIONS[action.name]?.(action.args ?? {}, text);
          if (typeof note === "string") notes.push(note);
        } catch (error) { problems.push(error.message); console.warn(action, error); }
      }
      const reply = [data.reply, ...problems, ...(data.reply ? [] : notes)].filter(Boolean).join(" ")
        || (data.actions?.length ? data.actions.map(describe).filter(Boolean).join(" ") || "Done." : "I could not turn that into an action.");
      output.textContent = reply;
      history.push({ role: "user", text }, { role: "assistant", text: `${reply} [did: ${(data.actions ?? []).map((a) => `${a.name}${JSON.stringify(a.args ?? {})}`).join("; ")}]` });
      if (history.length > 16) history.splice(0, history.length - 16);
      showOrb(reply, false);
      if (voiceUsed) await speak(reply);
      setTimeout(() => { if (!listening) orb.hidden = true; }, 4500);
    } catch (error) {
      output.textContent = error.message;
      showOrb(error.message, false);
      setTimeout(() => { if (!listening) orb.hidden = true; }, 4500);
    } finally {
      bar.classList.remove("is-busy");
      busy = false;
    }
  }

  form.addEventListener("submit", (event) => { event.preventDefault(); voiceUsed = false; ask(input.value); input.select(); });

  function showOrb(text, thinking) {
    orb.hidden = false;
    orb.textContent = text;
    orb.classList.toggle("is-thinking", thinking);
  }

  // --- Speaking --------------------------------------------------------------------------------
  let voice = null;
  function pickVoice() {
    const voices = window.speechSynthesis?.getVoices() ?? [];
    const lang = (navigator.language || "en-US").slice(0, 2);
    voice = voices.find((v) => /Samantha|Google US English|Daniel|Karen|Serena|Aria|Jenny/i.test(v.name) && v.lang.startsWith(lang))
      ?? voices.find((v) => v.lang.startsWith(lang) && v.localService) ?? voices.find((v) => v.lang.startsWith(lang)) ?? null;
  }
  window.speechSynthesis?.addEventListener?.("voiceschanged", pickVoice);
  pickVoice();
  function speak(text) {
    if (!window.speechSynthesis) return Promise.resolve();
    speechSynthesis.cancel();
    return new Promise((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text.replace(/\[.*?\]/g, ""));
      if (voice) utterance.voice = voice;
      utterance.rate = 1.06;
      utterance.onend = utterance.onerror = () => resolve();
      pauseRecognition();
      speechSynthesis.speak(utterance);
    }).finally(resumeRecognition);
  }

  // --- Listening -------------------------------------------------------------------------------
  // The browser's speech recognition (Chrome and Safari send audio to their own speech service).
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null, listening = false, conversation = false, pushing = false, voiceUsed = false, paused = false;
  if (!Recognition) { mic.hidden = true; hint.textContent = "Voice needs Chrome, Edge or Safari · Esc to close"; }

  function start({ continuous }) {
    if (!Recognition || listening) return;
    recognition = new Recognition();
    recognition.lang = navigator.language || "en-US";
    recognition.interimResults = true;
    recognition.continuous = continuous;
    recognition.maxAlternatives = 1;
    let finalText = "";
    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) {
          finalText += ` ${result[0].transcript}`;
          if (conversation) { const said = finalText.trim(); finalText = ""; voiceUsed = true; input.value = said; askOrStop(said); }
        } else interim += result[0].transcript;
      }
      const live = `${finalText} ${interim}`.trim();
      if (live) { input.value = live; showOrb(live, false); }
    };
    recognition.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      output.textContent = event.error === "not-allowed" ? "Microphone access was blocked. Allow it in the address bar to talk to the globe." : `Voice input stopped (${event.error}).`;
      conversation = false;
    };
    recognition.onend = () => {
      listening = false;
      mic.classList.toggle("is-on", conversation);
      // Push to talk: send what was said when Space is released.
      const said = finalText.trim();
      if (!conversation && said) { voiceUsed = true; ask(said); }
      else if (!busy) setTimeout(() => { if (!listening) orb.hidden = true; }, 1500);
      // Hands-free: keep listening (recognition stops itself after a silence).
      if (conversation && !paused) setTimeout(() => start({ continuous: true }), 150);
    };
    recognition.start();
    listening = true;
    mic.classList.add("is-on");
    showOrb(conversation ? "Listening… (say “stop listening” to end)" : "Listening… release Space to send", false);
  }
  function stop() { try { recognition?.stop(); } catch { /* already stopped */ } }
  function pauseRecognition() { if (conversation && listening) { paused = true; try { recognition.abort(); } catch { /* ignore */ } } }
  function resumeRecognition() { if (conversation && paused) { paused = false; setTimeout(() => start({ continuous: true }), 250); } }

  mic.addEventListener("click", () => {
    if (conversation) { conversation = false; stop(); mic.classList.remove("is-on"); orb.hidden = true; return; }
    conversation = true;
    voiceUsed = true;
    start({ continuous: true });
  });

  const typing = () => ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !bar.hidden) { bar.hidden = true; if (conversation) mic.click(); }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); openBar(); }
    if (event.code === "Space" && !event.repeat && !typing() && !conversation && Recognition) {
      event.preventDefault();
      pushing = true;
      speechSynthesis?.cancel();
      start({ continuous: true });
    }
  });
  document.addEventListener("keyup", (event) => {
    if (event.code === "Space" && pushing) { pushing = false; event.preventDefault(); stop(); }
  });

  // Saying "stop listening" ends a hands-free conversation without a round trip.
  function askOrStop(text) {
    if (conversation && /^(stop|stop listening|that's all|thanks,? that's all)\.?$/i.test(text.trim())) { mic.click(); return; }
    return ask(text);
  }

  return { ask: askOrStop, open: openBar, actions: ACTIONS };
}
