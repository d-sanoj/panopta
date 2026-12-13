// The info panel for whatever is selected: title, live media (camera video or snapshot, TV, radio),
// actions for its kind, and every property the source reports.

import { getJSON } from "./net.js";
import { detailRows, detailSection, featureDetails } from "./feature-details.js";
import { aircraftSpec, loadFleetSet } from "./fleetset.js";
import { aircraftKind } from "./models.js";
import { hideModel, showCockpit, showModel } from "./modelview.js";
import { photoFor } from "./planespotters.js";

// The aircraft card's styles live in their own sheet, loaded with this module.
const sheet = document.createElement("link");
sheet.rel = "stylesheet";
sheet.href = new URL("./aircraft-card.css", import.meta.url).href;
document.head.append(sheet);

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function webUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(String(value ?? ""), location.href);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch { return null; }
}

let hlsPromise;
function loadHls() {
  hlsPromise ??= new Promise((resolve, reject) => {
    const script = el("script");
    script.src = "/static/vendor/hls-1.7.4.light.min.js";
    script.onload = () => resolve(window.Hls);
    script.onerror = () => { hlsPromise = undefined; reject(new Error("Video player unavailable")); };
    document.head.append(script);
  });
  return hlsPromise;
}

export function createInfo({ api, flightOf = () => null }) {
  const panel = el("section", null, "info-panel");
  panel.hidden = true;
  panel.setAttribute("aria-live", "polite");
  document.querySelector("#panels").append(panel);
  let cleanup = [];
  let current = null;

  function close() {
    for (const stop of cleanup) stop();
    cleanup = [];
    panel.hidden = true;
    panel.replaceChildren();
    const was = current;
    current = null;
    if (was) document.dispatchEvent(new CustomEvent("earth:deselect", { detail: was }));
  }

  // --- Media -----------------------------------------------------------------------------------
  function media(feature, layer) {
    const p = feature.properties;
    const box = el("div", null, "media");
    const status = el("p", null, "media-status");
    box.append(status);
    const stream = webUrl(p["Live HLS"]);
    const embed = YOUTUBE_ID.test(p.YouTube ?? "")
      ? `https://www.youtube-nocookie.com/embed/${p.YouTube}?autoplay=1&mute=1&playsinline=1`
      : webUrl(p["Live embed"]);
    const audio = webUrl(p["Live audio"]);
    const photo = webUrl(p.photo);
    const isCamera = layer.category === "Cameras";
    const projectionSource = (element) => {
      if (isCamera && current?.feature === feature) {
        document.dispatchEvent(new CustomEvent("earth:media", { detail: { feature, element } }));
      }
    };
    let badge = null;

    function snapshot(message) {
      if (!photo) { status.textContent = message || "No picture from this source."; return; }
      badge = isCamera ? "Snapshot" : null;
      const image = el("img");
      image.alt = `View from ${p.title || layer.name}`;
      image.referrerPolicy = "no-referrer";
      let useRelay = isCamera;
      const refresh = () => {
        image.src = useRelay
          ? `${api}/media/image?url=${encodeURIComponent(photo)}&frame=${Math.floor(Date.now() / 15000)}`
          : photo;
      };
      image.addEventListener("load", () => {
        status.hidden = true;
        if (useRelay) projectionSource(image);
      });
      image.addEventListener("error", () => {
        projectionSource(null);
        if (useRelay) {
          useRelay = false;
          refresh();
          return;
        }
        status.hidden = false;
        status.textContent = "The picture is unavailable right now.";
      });
      box.append(image);
      refresh();
      // Camera stills refresh every 15 seconds while open.
      if (isCamera) {
        const timer = setInterval(() => {
          if (!document.hidden) { useRelay = true; refresh(); }
        }, 15000);
        cleanup.push(() => clearInterval(timer));
      }
    }

    async function video() {
      badge = "Live";
      status.textContent = isCamera ? "Connecting to the camera…" : "Connecting to the channel…";
      const node = el("video");
      Object.assign(node, { controls: true, autoplay: true, muted: true, playsInline: true });
      box.append(node);
      let player;
      let active = true;
      const failed = () => {
        if (!active) return;
        active = false;
        player?.destroy();
        node.pause();
        node.removeAttribute("src");
        node.load();
        node.remove();
        projectionSource(null);
        status.hidden = false;
        if (photo) { status.textContent = ""; snapshot(); } else status.textContent = "This stream is not playing right now.";
      };
      cleanup.push(() => {
        if (!active) return;
        active = false;
        player?.destroy();
        node.pause();
        node.removeAttribute("src");
        node.load();
      });
      node.crossOrigin = "anonymous";
      node.addEventListener("loadeddata", () => { status.hidden = true; projectionSource(node); }, { once: true });
      node.addEventListener("error", failed, { once: true });
      try {
        // hls.js wherever Media Source works: some Chromium builds answer "maybe" to native HLS and then
        // fail to parse it. Native playback is the fallback (iPhone Safari has no Media Source).
        const Hls = await loadHls().catch(() => null);
        if (!active) return;
        const relay = `${api}/media/hls?url=${encodeURIComponent(stream)}`;
        if (!Hls?.isSupported()) { node.src = relay; return; }
        player = new Hls({ lowLatencyMode: true });
        player.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) failed(); });
        // Through this server's relay: many camera hosts omit CORS on chunk lists, and the 3D view needs
        // same-origin frames to paint the video onto the ground.
        player.loadSource(relay);
        player.attachMedia(node);
      } catch { failed(); }
    }

    if (stream) video();
    else if (embed) {
      const panorama = p["Media type"] === "Street-level panorama";
      badge = panorama ? "Street View" : "Live";
      const frame = el("iframe");
      frame.src = embed;
      frame.title = panorama ? p.title : `Live video: ${p.title || layer.name}`;
      frame.allow = panorama ? "fullscreen" : "autoplay; encrypted-media; picture-in-picture; fullscreen";
      if (panorama) { frame.allowFullscreen = true; box.classList.add("street-view-media"); }
      frame.referrerPolicy = "strict-origin-when-cross-origin";
      frame.addEventListener("load", () => { status.hidden = true; }, { once: true });
      box.append(frame);
    } else if (audio) {
      badge = "Radio";
      box.classList.add("is-audio");
      if (photo) { const logo = el("img", null, "station-logo"); logo.alt = ""; logo.src = photo; box.append(logo); }
      const node = el("audio");
      Object.assign(node, { controls: true, autoplay: true });
      box.append(node);
      cleanup.push(() => { node.pause(); node.removeAttribute("src"); node.load(); });
      status.textContent = "Tuning in…";
      node.addEventListener("playing", () => { status.hidden = true; }, { once: true });
      (async () => {
        if (!/\.m3u8(\?|$)/i.test(audio)) { node.src = audio; node.play().catch(() => { status.textContent = "Press play to listen."; }); return; }
        try { const Hls = await loadHls(); const player = new Hls(); player.loadSource(audio); player.attachMedia(node); cleanup.push(() => player.destroy()); }
        catch { status.textContent = "This station is not answering."; }
      })();
    } else if (photo) snapshot();
    else return null;
    if (badge) {
      const tag = el("span", badge, `media-badge${badge === "Live" ? " is-live" : ""}`);
      box.append(tag);
    }
    const time = p["Capture time"] && new Date(p["Capture time"]);
    if (time && Number.isFinite(time.getTime())) box.append(el("time", time.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), "media-time"));
    return box;
  }

  // --- Panel -----------------------------------------------------------------------------------
  /** Show a feature. `actions` is a list of { label, run, primary } for its kind. */
  function show({ layer, feature, actions = [], extra }) {
    const openSections = current?.feature === feature
      ? new Set([...panel.querySelectorAll("details[open] > summary")].map((summary) => summary.textContent))
      : new Set();
    for (const stop of cleanup) stop();
    cleanup = [];
    current = { layerId: layer.id, feature };
    const p = feature.properties;
    const head = el("header", null, "info-head");
    const kicker = el("p", layer.name, "kicker");
    kicker.style.setProperty("--tint", layer.color || "#7be5fb");
    const title = el("h2", String(p.title ?? layer.name).trim());
    const close_ = el("button", "×", "icon-button");
    close_.type = "button";
    close_.setAttribute("aria-label", "Close");
    close_.addEventListener("click", close);
    head.append(kicker, title, close_);
    const hex = p["ICAO address"];
    const aircraft = typeof hex === "string" && /^[0-9a-f]{6}$/i.test(hex);
    if (p.subtitle && !aircraft) head.append(el("p", p.subtitle, "info-sub"));
    const body = el("div", null, "info-body");
    const groups = featureDetails(p, { aircraft, coordinates: feature.geometry?.coordinates,
      registered: p.MMSI != null || p["NORAD ID"] != null });
    if (groups.primary.length) body.append(detailRows(groups.primary));
    const player = media(feature, layer);
    if (player) body.append(player);
    if (actions.length) {
      const row = el("div", null, "actions");
      for (const action of actions) {
        const button = el("button", action.label, action.primary ? "button is-primary" : "button");
        button.type = "button";
        button.addEventListener("click", action.run);
        row.append(button);
      }
      body.append(row);
    }
    if (extra) body.append(extra);
    if (groups.tracking.length) body.append(detailSection("Tracking details", detailRows(groups.tracking)));
    if (groups.extra.length) body.append(detailSection("More details", detailRows(groups.extra)));
    const link = webUrl(p.url);
    const footer = el("footer", null, "info-foot");
    if (link) { const a = el("a", "Source page ↗"); a.href = link; a.target = "_blank"; a.rel = "noopener noreferrer"; footer.append(a); }
    const source = layer.sources?.[0];
    if (source) { const a = el("a", source.name); a.href = source.url; a.target = "_blank"; a.rel = "noopener noreferrer"; footer.append(a); }
    panel.replaceChildren(head, body, footer);
    panel.hidden = false;
    let registration;
    if (groups.registration.length) {
      registration = detailSection("Registration details", detailRows(groups.registration));
      body.append(registration);
    }
    if (aircraft) {
      const hero = aircraftHero(feature);
      const preview = detailSection("Aircraft preview", hero.node);
      body.insertBefore(preview, registration ?? null);
      cleanup.push(hero.stop);
      let photoRequested = false;
      preview.addEventListener("toggle", () => {
        hero.setExpanded(preview.open);
        if (preview.open && !photoRequested) {
          photoRequested = true;
          photoFor(hex).then((photo) => hero.photo(photo), () => hero.photo(undefined));
        }
      });
      getJSON(`${api}/aircraft/${hex}`).catch(() => null).then((data) => {
        if (current?.feature !== feature) return;
        hero.typed(data?.type_code);
        const entries = [...new Map([...groups.registration, ...Object.entries(data?.details ?? {})])];
        if (!entries.length) return;
        if (registration) registration.lastElementChild.replaceWith(detailRows(entries));
        else body.append(detailSection("Registration details", detailRows(entries)));
      }).catch(() => {});
    }
    for (const section of panel.querySelectorAll(".feature-disclosure")) {
      if (openSections.has(section.firstElementChild.textContent)) section.open = true;
    }
  }

  // --- Aircraft hero: photo and model -----------------------------------------------------------
  // Two views in one box. The photo is Planespotters' picture of this airframe (by its ICAO address), shown
  // credited and linked to its page as Planespotters asks. The model is the life-size fleet model of its
  // type (the one the globe draws), turning. The photo shows first when there is one, else the model.
  function aircraftHero(feature) {
    const p = feature.properties;
    const node = el("div", null, "aircraft-hero");
    const stage = el("div", null, "aircraft-hero-stage");
    const status = el("p", "Looking for a photo…", "aircraft-hero-status");
    const credit = el("p", null, "aircraft-hero-credit");
    const tabs = el("div", null, "aircraft-hero-tabs");
    tabs.setAttribute("role", "tablist");
    const photoTab = el("button", "Photo"), modelTab = el("button", "3D model"), cockpitTab = el("button", "Cockpit");
    for (const tab of [photoTab, modelTab, cockpitTab]) { tab.type = "button"; tab.setAttribute("role", "tab"); tabs.append(tab); }
    const hex = String(p["ICAO address"] ?? "").toLowerCase();
    const live = () => flightOf(hex);
    const modelBox = el("div", null, "aircraft-hero-model");
    const modelLabel = el("p", null, "aircraft-hero-label");
    stage.append(status, modelBox, modelLabel);
    node.append(stage, credit, tabs);
    let photo = null, typeCode = p.Type ?? null, view = null, stopped = false;

    function modelSpec() {
      return aircraftSpec(typeCode, p.Category, p.Callsign ?? p.title, aircraftKind(typeCode, p.Category));
    }
    let expanded = false;
    function select(next) {
      if (stopped) return;
      view = next;
      photoTab.setAttribute("aria-selected", String(next === "photo"));
      modelTab.setAttribute("aria-selected", String(next === "model"));
      cockpitTab.setAttribute("aria-selected", String(next === "cockpit"));
      stage.querySelector(".aircraft-hero-photo")?.toggleAttribute("hidden", next !== "photo");
      modelBox.hidden = modelLabel.hidden = next !== "model" && next !== "cockpit";
      credit.hidden = next !== "photo" || !photo;
      if (!expanded) return;
      if (next === "model") {
        const fleet = modelSpec();
        const kind = aircraftKind(typeCode, p.Category);
        modelLabel.textContent = typeCode ? `${typeCode} · ${fleet?.model ?? kind} model`
          : `${kind === "helicopter" ? "Helicopter" : "Type unknown"} · ${fleet?.model ?? kind} model`;
        status.hidden = false;
        status.textContent = "Loading the model…";
        showModel(modelBox, fleet, { onState: (state) => {
          if (stopped || view !== "model") return;
          status.hidden = state === "ready";
          if (state === "failed") status.textContent = "The model could not be drawn here.";
        } });
      } else if (next === "cockpit") {
        // The view ahead from this aircraft, in the card; the main camera stays where it is.
        modelLabel.textContent = "Cockpit · looking ahead";
        status.hidden = false;
        status.textContent = "Finding the aircraft…";
        showCockpit(modelBox, live, {
          onState: (state) => {
            if (stopped || view !== "cockpit") return;
            status.hidden = state === "ready";
            if (state === "lost") status.textContent = "This aircraft is not on the live map now, so there is no view from it.";
            if (state === "failed") status.textContent = "The cockpit view could not be drawn here.";
          },
          onReadout: (f) => {
            if (stopped || view !== "cockpit") return;
            status.hidden = Boolean(f);
            if (!f) { status.textContent = "Lost the aircraft: it left the live map."; return; }
            const feet = Math.round((f.alt / 0.3048) / 100) * 100;
            modelLabel.textContent = `${f.onGround ? "On the ground" : `${feet.toLocaleString()} ft`} · ${Math.round(f.speed / 0.514444)} kt · ${String(Math.round(f.track ?? 0)).padStart(3, "0")}°`;
          },
        });
      } else {
        hideModel();
        status.hidden = Boolean(photo); // without one, the status says why (still looking, none, or failed)
      }
    }
    photoTab.addEventListener("click", () => select("photo"));
    cockpitTab.addEventListener("click", () => select("cockpit"));
    modelTab.addEventListener("click", () => select("model"));
    modelTab.disabled = true;
    loadFleetSet().then((set) => { if (set && !stopped) modelTab.disabled = false; else if (!stopped) modelTab.title = "The model set could not load"; });

    // A type the registry names (when the feed named none) picks the model; a model already shown is redrawn.
    function typed(code) {
      if (stopped || typeCode || !code) return;
      typeCode = code;
      if (view === "model") select("model");
    }

    // `data` is the photo (planespotters.js), null when there is none, undefined when it could not be asked.
    function found(data) {
      if (stopped) return;
      if (data?.src && data.link) {
        const link = el("a", null, "aircraft-hero-photo");
        link.href = data.link; link.target = "_blank"; link.rel = "noopener noreferrer";
        link.title = "Open this photo on Planespotters.net";
        const image = el("img");
        image.alt = `Photo of ${p.Registration || p.title || "this aircraft"}`;
        image.referrerPolicy = "no-referrer";
        image.decoding = "async";
        image.addEventListener("error", () => { photo = null; link.remove(); credit.hidden = true; if (view === "photo") { status.hidden = false; status.textContent = "The photo could not be loaded."; } });
        image.src = data.src;
        link.append(image);
        stage.prepend(link);
        photo = data;
        credit.replaceChildren(document.createTextNode(data.photographer ? `Photo © ${data.photographer} · ` : "Photo · "));
        const source = el("a", "Planespotters.net");
        source.href = data.link; source.target = "_blank"; source.rel = "noopener noreferrer";
        credit.append(source);
        link.hidden = credit.hidden = view !== "photo";
        if (view === "photo") select("photo");
      } else {
        photo = null;
        status.textContent = data === null ? "No photo of this aircraft on Planespotters." : "Planespotters did not answer.";
        status.hidden = view !== "photo";
        // Without a photo the model is the better picture, once the set has loaded.
        loadFleetSet().then((set) => { if (!stopped && view === "photo") select(set ? "model" : "photo"); });
      }
    }
    select("photo");
    return { node, photo: found, typed,
      setExpanded(on) {
        expanded = on;
        if (on) select(view);
        else if (view !== "photo") hideModel();
      },
      stop() { stopped = true; hideModel(); },
    };
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden && !document.body.classList.contains("is-following")) close();
  });

  return { show, close, get current() { return current; } };
}
