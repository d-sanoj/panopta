// The info panel for whatever is selected: title, live media (camera video or snapshot, TV, radio),
// actions for its kind, and every property the source reports.

import { getJSON } from "./net.js";

const HIDDEN = new Set(["title", "subtitle", "photo", "Live HLS", "YouTube", "Live embed", "Live audio", "url", "Capture time", "Position time"]);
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

export function createInfo({ api }) {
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
  function details(feature) {
    const list = el("dl", null, "props");
    for (const [key, value] of Object.entries(feature.properties)) {
      if (key.startsWith("_") || HIDDEN.has(key) || value === null || value === undefined || value === "") continue;
      const dt = el("dt", key);
      const dd = el("dd");
      const link = typeof value === "string" && /^https?:\/\//.test(value) ? webUrl(value) : null;
      if (link) {
        const a = el("a", "Open ↗");
        a.href = link; a.target = "_blank"; a.rel = "noopener noreferrer";
        dd.append(a);
      } else dd.textContent = typeof value === "number" ? value.toLocaleString() : String(value);
      list.append(dt, dd);
    }
    return list;
  }

  /** Show a feature. `actions` is a list of { label, run, primary } for its kind. */
  function show({ layer, feature, actions = [], extra }) {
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
    if (p.subtitle) head.append(el("p", p.subtitle, "info-sub"));
    const body = el("div", null, "info-body");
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
    body.append(details(feature));
    const link = webUrl(p.url);
    const footer = el("footer", null, "info-foot");
    if (link) { const a = el("a", "Source page ↗"); a.href = link; a.target = "_blank"; a.rel = "noopener noreferrer"; footer.append(a); }
    const source = layer.sources?.[0];
    if (source) { const a = el("a", source.name); a.href = source.url; a.target = "_blank"; a.rel = "noopener noreferrer"; footer.append(a); }
    panel.replaceChildren(head, body, footer);
    panel.hidden = false;
    // Aircraft: registry details and a photo, when the server finds them.
    const hex = p["ICAO address"];
    if (hex && /^[0-9a-f]{6}$/i.test(hex)) {
      getJSON(`${api}/aircraft/${hex}`).catch(() => null).then((data) => {
        if (!data || current?.feature !== feature) return;
        if (data.photo) {
          const figure = el("figure", null, "aircraft-photo");
          const image = el("img");
          image.src = data.photo; image.alt = "Aircraft photo"; image.referrerPolicy = "no-referrer";
          figure.append(image);
          if (data.photo_by) figure.append(el("figcaption", `Photo: ${data.photo_by}`));
          body.prepend(figure);
        }
        const more = Object.entries(data.details ?? {});
        if (more.length) {
          const list = body.querySelector(".props");
          for (const [key, value] of more) list.prepend(el("dt", key), el("dd", String(value)));
        }
      }).catch(() => {});
    }
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden && !document.body.classList.contains("is-following")) close();
  });

  return { show, close, get current() { return current; } };
}
