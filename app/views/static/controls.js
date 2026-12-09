// Share links, keyboard shortcuts, first-run missions, the keyless command bar, OSM place
// results, north-up, a frame-rate meter and toasts.
import { OPTICS_ORDER } from "./optics.js";
import { mountPins, splitPlaces } from "./pins.js";

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const empty = { type: "FeatureCollection", features: [] };

export function toast(message, seconds = 3.2) {
  const node = document.querySelector("#toast");
  if (!node) return;
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { node.hidden = true; }, seconds * 1000);
}
document.addEventListener("globe:toast", (event) => {
  const detail = event.detail;
  if (typeof detail === "string") toast(detail);
  else if (detail?.message) toast(detail.message, detail.seconds);
});

const MISSIONS = {
  space: { layers: ["sat-stations", "sat-gnss", "sat-starlink", "launches"], view: "home", hud: true },
  air: { layers: ["flights", "military-flights", "emergency-squawks"], view: "home", hud: true },
  environment: { layers: ["active-fires", "earthquakes", "natural-events", "cyclones", "cyclone-forecasts", "clouds"], view: "home" },
  infrastructure: { layers: ["submarine-cables", "datacenters", "dams"], view: "home" },
  cameras: { layers: ["london-cameras", "caltrans-cameras"], view: { center: [-0.118, 51.509], zoom: 10.5 } },
  explore: { layers: [], view: "home" },
};

const OPTIC_WORDS = [
  [/\b(night ?vision|nvg?|night)\b/, "nv"], [/\b(thermal|flir|ironbow|heat)\b/, "flir"], [/\bcrt\b/, "crt"],
  [/\bnoir\b/, "noir"], [/\b(normal|eo|daylight|regular|color)\b/, "normal"],
];
const BASEMAP_WORDS = [[/\besri\b|\bsatellite\b/, "esri"], [/\bosm\b|openstreetmap|street map/, "osm"],
  [/blue ?marble|\bnasa\b/, "bluemarble"], [/\boutline\b/, "outline"]];

function fly(map, options) {
  if (reduceMotion.matches) map.jumpTo(options);
  else map.flyTo({ ...options, duration: 1600, essential: true });
}

function cameraParam(map) {
  const { lng, lat } = map.getCenter().wrap();
  return [lat.toFixed(5), lng.toFixed(5), map.getZoom().toFixed(2), map.getBearing().toFixed(1), map.getPitch().toFixed(1)].join(",");
}

export function mountControls(map, globe) {
  const { dataLayers, optics } = globe;
  const api = dataLayers.apiBase;
  const commandForm = document.querySelector("#command-bar");
  const commandInput = document.querySelector("#command-input");
  const commandOutput = document.querySelector("#command-output");
  const missions = document.querySelector("#missions");
  const fpsOutput = document.querySelector("#fps");

  // Share links: the URL always carries the camera; layers, optics and tracking add their own params.
  const params = new URLSearchParams(location.search);
  const initialCamera = params.get("c")?.split(",").map(Number);
  if (initialCamera?.length >= 3 && initialCamera.every(Number.isFinite) && !params.get("city")) {
    const [lat, lon, zoom, bearing = 0, pitch = 0] = initialCamera;
    map.jumpTo({ center: [lon, lat], zoom, bearing, pitch });
  }
  let urlTimer;
  function syncCamera() {
    clearTimeout(urlTimer);
    urlTimer = setTimeout(() => {
      const url = new URL(location.href);
      url.searchParams.set("c", cameraParam(map));
      url.searchParams.delete("city");
      if (globe.basemap === "esri") url.searchParams.delete("map");
      else url.searchParams.set("map", globe.basemap);
      history.replaceState(history.state, "", url.href.replace(/%2C/gi, ",").replace(/%3A/gi, ":"));
    }, 250);
  }
  map.on("moveend", syncCamera);
  document.addEventListener("globe:statechange", syncCamera);

  async function copyShareLink() {
    const url = new URL(location.href);
    url.searchParams.set("c", cameraParam(map));
    try {
      await navigator.clipboard.writeText(url.href);
      toast("Share link copied. It opens this camera, style, layers and tracked target.");
    } catch {
      window.prompt("Copy this share link:", url.href);
    }
  }
  document.querySelector("#share-link").addEventListener("click", copyShareLink);

  function northUp() {
    map.easeTo({ bearing: 0, duration: reduceMotion.matches ? 0 : 500 });
  }
  document.querySelector("#north-up").addEventListener("click", northUp);
  map.on("rotate", () => {
    document.querySelector("#north-up").style.rotate = `${-map.getBearing()}deg`;
  });

  // Missions
  function runMission(name) {
    const mission = MISSIONS[name];
    if (!mission) return;
    localStorage.setItem("panopta.missions.seen", "1");
    dataLayers.whenReady(() => {
      for (const id of dataLayers.activeIds()) dataLayers.setLayer(id, false);
      for (const id of mission.layers) dataLayers.setLayer(id, true);
    });
    if (mission.view === "home") globe.world();
    else fly(map, { ...mission.view, pitch: 0, bearing: 0 });
    optics.setHud(Boolean(mission.hud));
    if (name !== "explore") toast(`Mission: ${name}. ${mission.layers.length} layers on.`);
  }
  missions.addEventListener("close", () => {
    if (missions.returnValue) runMission(missions.returnValue);
  });
  document.querySelector("#open-missions").addEventListener("click", () => {
    missions.returnValue = "";
    missions.showModal();
  });
  const fresh = !params.has("layers") && !params.has("city") && !params.has("c");
  if (fresh && !localStorage.getItem("panopta.missions.seen")) {
    missions.returnValue = "";
    missions.showModal();
  }

  // Marked places and distances ("dallas and new york", then "distance")
  const pins = mountPins(map, { api, fly: (options) => fly(map, options) });

  // OSM place results (from "find hospitals")
  map.addSource("osm-places", { type: "geojson", data: empty });
  map.addLayer({
    id: "osm-places", type: "circle", source: "osm-places",
    paint: { "circle-color": "#ffe066", "circle-radius": 6, "circle-stroke-color": "#1b1b1b", "circle-stroke-width": 1.5 },
  });
  map.addLayer({
    id: "osm-places-label", type: "symbol", source: "osm-places",
    layout: { "text-field": ["to-string", ["get", "rank"]], "text-size": 10, "text-allow-overlap": true },
    paint: { "text-color": "#1b1b1b" },
  });
  map.on("click", "osm-places", (event) => {
    const feature = event.features?.[0];
    if (!feature) return;
    const { title, url } = feature.properties;
    toast(`${feature.properties.rank}. ${title}${url ? " · OpenStreetMap" : ""}`, 5);
  });

  async function findPlaces(kind) {
    const { lat, lng } = map.getCenter().wrap();
    say(`Searching OpenStreetMap for ${kind}…`);
    const response = await fetch(`${api}/osm-places?${new URLSearchParams({ q: kind, lat: lat.toFixed(3), lon: lng.toFixed(3) })}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return say(data.detail || "OpenStreetMap search is unavailable.");
    data.features.forEach((feature, index) => { feature.properties.rank = index + 1; });
    map.getSource("osm-places").setData({ type: "FeatureCollection", features: data.features });
    say(`${data.features.length} ${kind} results around the map center. Say "clear places" to remove them.`);
  }

  async function goTo(query) {
    say(`Looking up ${query}…`);
    const response = await fetch(`${api}/places?q=${encodeURIComponent(query)}`);
    const results = await response.json().catch(() => []);
    const hit = Array.isArray(results) ? results.find((item) => item.geometry.type === "Point") : null;
    if (!hit) return say(`No place found for "${query}".`);
    const zoom = Number(hit.properties.Zoom) || 11;
    fly(map, { center: hit.geometry.coordinates, zoom, pitch: 0 });
    say(`Flying to ${hit.properties.title}.`);
  }

  function matchLayers(text) {
    const words = text.toLowerCase().replace(/\b(the|layer|layers|turn|show|hide|on|off|enable|disable|me|please)\b/g, " ").trim();
    if (!words) return [];
    const aliases = { planes: "flights", aircraft: "flights", flights: "flights", military: "military-flights",
      quakes: "earthquakes", earthquakes: "earthquakes", fires: "active-fires", ships: "baltic-ais", vessels: "baltic-ais",
      satellites: "sat-stations", starlink: "sat-starlink", gps: "sat-gnss", launches: "launches", trains: "rail",
      radar: "rain-radar", clouds: "clouds", lightning: "lightning", wind: "gfs-wind", cables: "submarine-cables",
      buses: "transit", transit: "transit", bikes: "bikeshare", news: "gdelt", conflicts: "conflicts", radio: "radio",
      storms: "cyclones", hurricanes: "cyclone-forecasts", jamming: "gnss-interference", alpr: "alpr", datacenters: "datacenters" };
    const ids = new Set();
    for (const [word, id] of Object.entries(aliases)) if (new RegExp(`\\b${word}\\b`).test(words)) ids.add(id);
    if (!ids.size) {
      for (const layer of dataLayers.layers) {
        if (layer.mode === "reference") continue;
        const name = layer.name.toLowerCase();
        if (name.includes(words) || words.includes(name) || layer.id === words.replace(/\s+/g, "-")) ids.add(layer.id);
      }
    }
    return [...ids];
  }

  function say(message) {
    commandOutput.textContent = message;
    clearTimeout(say.timer);
    say.timer = setTimeout(() => { commandOutput.textContent = ""; }, 7000);
  }

  const HELP = "Try: go to Tokyo · dallas and new york · distance · 40.7,-74 · night vision · thermal · hud on · flights on · fires off · clear layers · "
    + "switch to osm · find hospitals · track UAL123 · passes iss · what's on · north up · reset · share";

  async function run(raw) {
    const text = raw.trim();
    const command = text.toLowerCase().replace(/^>\s*/, "");
    if (!command) return;
    if (/^(help|\?)$/.test(command)) return say(HELP);
    if (/^(reset|home)$/.test(command)) {
      globe.home(); return say(`Home: ${globe.config?.home?.name ?? "the globe"}.`);
    }
    if (/^(globe( view)?|zoom out( to (a )?globe( view)?)?|world( view)?)$/.test(command)) {
      globe.world(); return say("Back to the full globe.");
    }
    if (/^north( up)?$/.test(command)) { northUp(); return say("North up."); }
    if (/^(share|copy link|share link)$/.test(command)) return copyShareLink();
    if (/^(tilt|oblique)$/.test(command)) { map.easeTo({ pitch: map.getPitch() > 20 ? 0 : 50 }); return say("Tilt toggled."); }
    if (/^(clear|clear layers|all off|layers off)$/.test(command)) {
      for (const id of dataLayers.activeIds()) dataLayers.setLayer(id, false);
      return say("All data layers off.");
    }
    if (/^(clear|remove) (places|results|pins|marks|markers|cities|distance|distances)$/.test(command)) {
      map.getSource("osm-places").setData(empty);
      pins.clear();
      return say("Marked places and results cleared.");
    }
    // "distance", "how far is dallas from new york", "distance between paris and rome"
    const distance = command.match(/^(?:what(?:'s| is)\s+)?(?:the\s+)?(?:distance|how far(?: is it)?|measure distance)\b\s*(.*?)\??$/);
    if (distance) {
      const rest = distance[1].replace(/^(?:between|from|of|is)\s+/, "").trim();
      const names = /^(?:them|these|those|it|the (?:pins|places|cities|marks))?$/.test(rest) ? [] : splitPlaces(rest);
      say("Measuring…");
      return say(await pins.distance(names));
    }
    if (/what('?s| is) (on|turned on|active)|active layers/.test(command)) {
      const names = dataLayers.activeIds().map((id) => dataLayers.layer(id)?.name).filter(Boolean);
      return say(names.length ? `On: ${names.join(", ")}.` : "No data layers are on.");
    }
    if (/^(hud|heads.?up)( (on|off))?$/.test(command)) {
      const on = command.endsWith("off") ? false : command.endsWith("on") ? true : !optics.hud;
      optics.setHud(on); return say(`HUD ${on ? "on" : "off"}.`);
    }
    if (/^(detection|detect|boxes)( (on|off))?$/.test(command)) {
      document.dispatchEvent(new CustomEvent("globe:detection", { detail: command.endsWith("off") ? false : command.endsWith("on") ? true : undefined }));
      return say("Detection toggled.");
    }
    if (/^(switch to |basemap |use )/.test(command) || BASEMAP_WORDS.some(([pattern]) => pattern.test(command) && command.split(" ").length <= 3)) {
      const match = BASEMAP_WORDS.find(([pattern]) => pattern.test(command));
      if (match) { globe.setBasemap(match[1]); return say(`Basemap: ${match[1]}.`); }
    }
    const optic = OPTIC_WORDS.find(([pattern]) => pattern.test(command));
    if (optic && command.split(" ").length <= 4 && !/\b(go|fly|take)\b/.test(command)) {
      optics.setMode(optic[1]); return say(`Optics: ${optic[1].toUpperCase()}.`);
    }
    const find = command.match(/^(?:find|show|where are)?\s*(?:the\s+)?(?:nearest\s+)?(.+?)\s*(?:near (?:me|here)|around here|nearby|in view)?$/);
    if (/^(find|where are)\b|near (me|here)|nearby/.test(command) && find) return findPlaces(find[1]);
    if (/^(track|follow|cockpit|chase|passes|pass|orbit)\b/.test(command)) {
      document.dispatchEvent(new CustomEvent("globe:command", { detail: { command, say } }));
      return;
    }
    if (/^(?:animated )?wind (?:particles|animation|flow)\b|^(?:play|loop) (?:radar|weather|timeline)$/.test(command)) {
      document.dispatchEvent(new CustomEvent("globe:command", { detail: { command, say } }));
      return;
    }
    if (/^(?:open |start )?(draw|measure|import|scenes?|scene director|imagery|recent imagery|walk|bike|cycle|traffic sim|simulated traffic|viewsheds?)$/.test(command)) {
      document.dispatchEvent(new CustomEvent("globe:command", { detail: { command, say } }));
      return;
    }
    if (/^(radio|tune|play radio)\b/.test(command)) {
      document.dispatchEvent(new CustomEvent("globe:command", { detail: { command, say } }));
      return;
    }
    const toggle = command.match(/^(?:turn |switch )?(on|off|show|hide|enable|disable)\s+(.+)$/) || command.match(/^(.+?)\s+(on|off)$/);
    if (toggle) {
      const [first, second] = toggle.slice(1);
      const verb = ["on", "off", "show", "hide", "enable", "disable"].includes(first) ? first : second;
      const subject = verb === first ? second : first;
      const ids = matchLayers(subject);
      if (ids.length) {
        const enabled = ["on", "show", "enable"].includes(verb);
        for (const id of ids) dataLayers.setLayer(id, enabled);
        return say(`${ids.map((id) => dataLayers.layer(id)?.name).join(", ")} ${enabled ? "on" : "off"}.`);
      }
    }
    // "mark dallas and new york", "pin tokyo", "add chicago" (keeps the pins already there)
    const marking = command.match(/^(mark|pin|plot|compare|locate|show me|show|add)\s+(.+)$/);
    if (marking) {
      say("Marking…");
      return say(await pins.mark(splitPlaces(marking[2]), { append: marking[1] === "add" }));
    }
    const destination = command.match(/^(?:go|fly|take me|zoom|jump)(?: to| into)?\s+(.+)$/);
    // A bare list ("dallas and new york", "paris, rome") marks each place, unless the whole text is
    // itself one place's name (Trinidad and Tobago) or coordinates.
    if (!destination && /\s(?:and|&|vs\.?|versus)\s|[a-z],\s*[a-z]/.test(command) && !/^[-+\d.]/.test(command)) {
      const names = splitPlaces(command);
      if (names.length >= 2) {
        const whole = await pins.lookup(command).catch(() => null);
        if (!whole || !whole.name.toLowerCase().startsWith(command)) {
          say("Marking…");
          return say(await pins.mark(names));
        }
      }
    }
    return goTo(destination ? text.replace(/^>?\s*\S+(\s+(to|into|me to))?\s+/i, "") : text);
  }

  commandInput.disabled = false;
  commandForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = commandInput.value;
    commandInput.select();
    run(value).catch(() => say("That command failed. Type help for examples."));
  });

  // Frame-rate meter
  let frames = 0;
  let last = performance.now();
  let fpsFrame;
  function countFrame(now) {
    frames++;
    if (now - last >= 500) {
      fpsOutput.textContent = `${Math.round((frames * 1000) / (now - last))} FPS`;
      frames = 0;
      last = now;
    }
    fpsFrame = requestAnimationFrame(countFrame);
  }
  function toggleFps() {
    fpsOutput.hidden = !fpsOutput.hidden;
    cancelAnimationFrame(fpsFrame);
    if (!fpsOutput.hidden) {
      frames = 0;
      last = performance.now();
      fpsFrame = requestAnimationFrame(countFrame);
    }
  }

  // Keyboard shortcuts (ignored while typing)
  document.addEventListener("keydown", (event) => {
    const target = event.target;
    const typing = target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
    if (event.key === "Escape") {
      if (typing) { target.blur(); return; }
      dataLayers.closeCard();
      document.dispatchEvent(new CustomEvent("globe:escape"));
      return;
    }
    if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
    const index = Number.parseInt(event.key, 10);
    if (index >= 1 && index <= OPTICS_ORDER.length) {
      optics.setMode(OPTICS_ORDER[index - 1]);
      toast(`Optics: ${OPTICS_ORDER[index - 1].toUpperCase()}`, 1.4);
    } else if (event.key === "h" || event.key === "H") {
      optics.toggleHud();
    } else if (event.key === "d" || event.key === "D") {
      document.dispatchEvent(new CustomEvent("globe:detection"));
    } else if (event.key === "`") {
      toggleFps();
    } else if (event.key === "/") {
      event.preventDefault();
      commandInput.focus();
      commandInput.select();
    } else if (event.key === "n" || event.key === "N") {
      northUp();
    } else if (event.key === "t" || event.key === "T") {
      document.dispatchEvent(new CustomEvent("globe:track-selected"));
    }
  });

  return { run, toast, fly: (options) => fly(map, options) };
}
