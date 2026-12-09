// Weather motion: a 3-hour timeline for nowCOAST radar, lightning and infrared layers,
// and animated wind particles over the whole globe from NOAA GFS 10 m wind.

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const STEP_MIN = 10;
const HISTORY_MIN = 180;
const PARTICLES = 2500;
const PARTICLES_GLOBE = 6000;
const MAX_AGE = 90;
const PIXELS_PER_MS = 0.09; // on-screen drift per frame for each m/s of wind

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function speedColor(speed) {
  if (speed < 3) return "rgba(126, 200, 255, 0.85)";
  if (speed < 7) return "rgba(131, 232, 190, 0.88)";
  if (speed < 12) return "rgba(236, 238, 140, 0.9)";
  if (speed < 18) return "rgba(255, 187, 92, 0.92)";
  return "rgba(255, 106, 86, 0.95)";
}

export function mountWeather(map, globe) {
  const data = globe.dataLayers;
  const api = data.apiBase;
  const viewer = document.querySelector(".viewer");
  const say = (message, seconds = 3) => document.dispatchEvent(new CustomEvent("globe:toast", { detail: { message, seconds } }));

  // --- Timeline --------------------------------------------------------------------------------
  const bar = el("div", null, "weather-timeline");
  bar.hidden = true;
  const play = el("button", "▶");
  play.type = "button";
  play.setAttribute("aria-label", "Play the last three hours");
  const slider = el("input");
  Object.assign(slider, { type: "range", min: String(-HISTORY_MIN), max: "0", step: String(STEP_MIN), value: "0" });
  slider.setAttribute("aria-label", "Weather time");
  const label = el("output", "LIVE");
  bar.append(play, slider, label);
  viewer.append(bar);
  let playTimer = null;

  function frameTime(offset) {
    // Snap to the step so tiles cache well; nowCOAST returns the nearest available frame.
    const step = STEP_MIN * 60000;
    return new Date(Math.floor((Date.now() + offset * 60000) / step) * step);
  }

  function setOffset(offset) {
    slider.value = String(offset);
    if (offset >= 0) {
      label.textContent = "LIVE";
      data.setTileTime(null);
      globe.dayNight?.at();
    } else {
      const time = frameTime(offset);
      label.textContent = `${time.toISOString().slice(11, 16)}Z · ${-offset} min ago`;
      data.setTileTime(time.toISOString().slice(0, 19) + "Z");
      globe.dayNight?.at(time);
    }
  }

  function stop() {
    clearInterval(playTimer);
    playTimer = null;
    play.textContent = "▶";
    play.setAttribute("aria-label", "Play the last three hours");
  }

  function start() {
    if (Number(slider.value) >= 0) setOffset(-HISTORY_MIN);
    play.textContent = "❚❚";
    play.setAttribute("aria-label", "Pause");
    playTimer = setInterval(() => {
      const next = Number(slider.value) + STEP_MIN;
      if (next > 0) setOffset(-HISTORY_MIN);
      else setOffset(next);
    }, 1100);
  }

  play.addEventListener("click", () => (playTimer ? stop() : start()));
  slider.addEventListener("input", () => {
    stop();
    setOffset(Number(slider.value));
  });

  function syncTimeline() {
    const layers = data.timedLayers();
    const show = layers.length > 0;
    if (!show && !bar.hidden) {
      stop();
      setOffset(0);
    }
    bar.hidden = !show;
    if (show) bar.title = `Timeline for ${layers.map((layer) => layer.name).join(", ")}`;
  }
  document.addEventListener("globe:statechange", syncTimeline);
  data.whenReady(syncTimeline);

  // --- Wind particles ------------------------------------------------------------------------
  const toggle = document.querySelector("#wind-particles");
  const canvas = el("canvas", null, "wind-canvas");
  canvas.hidden = true;
  canvas.setAttribute("aria-hidden", "true");
  viewer.querySelector("#detection")?.before(canvas);
  if (!canvas.isConnected) viewer.append(canvas);
  const context = canvas.getContext("2d");
  let field = null;
  let particles = [];
  let running = false;
  let frame = null;
  let fetching = null;
  let loadedAt = 0;

  // One global grid (NOAA GFS 1°) serves every view; it is refreshed hourly.
  async function loadField() {
    if (fetching || (field && Date.now() - loadedAt < 3600_000)) return;
    fetching = (async () => {
      try {
        const response = await fetch(`${api}/wind-global`);
        if (!response.ok) throw new Error();
        field = await response.json();
        loadedAt = Date.now();
        particles = [];
        if (running) say(`Global wind from NOAA GFS, valid ${field.valid.slice(11, 16)} UTC.`, 3);
      } catch {
        if (running) say("Wind data is unavailable right now.");
      } finally {
        fetching = null;
      }
    })();
  }

  // Bilinear sample of (u, v) in m/s at any coordinate; the grid wraps in longitude.
  function sample(lon, lat) {
    if (!field) return null;
    const { nx, ny, lo1, la1, dx, dy, u, v } = field;
    const fx = ((((lon - lo1) % 360) + 360) % 360) / dx;
    const fy = (la1 - lat) / dy;
    if (!(fy >= 0 && fy <= ny - 1)) return null;
    const x0 = Math.floor(fx) % nx;
    const x1 = (x0 + 1) % nx;
    const y0 = Math.min(ny - 2, Math.floor(fy));
    const tx = fx - Math.floor(fx);
    const ty = fy - y0;
    const mix = (values) => {
      const top = values[y0 * nx + x0] * (1 - tx) + values[y0 * nx + x1] * tx;
      const bottom = values[(y0 + 1) * nx + x0] * (1 - tx) + values[(y0 + 1) * nx + x1] * tx;
      return top * (1 - ty) + bottom * ty;
    };
    return [mix(u), mix(v)];
  }

  const RAD = Math.PI / 180;
  function angularDistance(lon1, lat1, lon2, lat2) {
    const cos = Math.sin(lat1 * RAD) * Math.sin(lat2 * RAD) + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.cos((lon2 - lon1) * RAD);
    return Math.acos(Math.max(-1, Math.min(1, cos))) / RAD;
  }

  // On the zoomed-out globe only the hemisphere facing the camera is visible.
  function visibleCap() {
    const zoom = map.getZoom();
    return zoom < 5 ? 82 : null;
  }

  function spawn() {
    const cap = visibleCap();
    const center = map.getCenter();
    let lon;
    let lat;
    if (cap) {
      // Uniform on the sphere, kept to the visible side.
      for (let tries = 0; tries < 30; tries++) {
        lon = Math.random() * 360 - 180;
        lat = Math.asin(Math.random() * 2 - 1) / RAD;
        if (angularDistance(center.lng, center.lat, lon, lat) < cap) break;
      }
    } else {
      const bounds = map.getBounds();
      lon = bounds.getWest() + Math.random() * (bounds.getEast() - bounds.getWest());
      lat = bounds.getSouth() + Math.random() * (bounds.getNorth() - bounds.getSouth());
    }
    return { lon, lat, age: Math.floor(Math.random() * MAX_AGE) };
  }

  function particleCount() {
    return map.getZoom() < 5 ? PARTICLES_GLOBE : PARTICLES;
  }

  function resize() {
    const ratio = devicePixelRatio || 1;
    const { clientWidth: width, clientHeight: height } = map.getCanvas();
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { width, height };
  }

  // Move a point east and north by the given arcs (radians) on the unit sphere. Working in 3D keeps
  // the step the same true length at every latitude, poles included.
  function advance(lon, lat, east, north) {
    const l = lon * RAD;
    const p = lat * RAD;
    const cl = Math.cos(l), sl = Math.sin(l), cp = Math.cos(p), sp = Math.sin(p);
    let x = cp * cl - east * sl - north * sp * cl;
    let y = cp * sl + east * cl - north * sp * sl;
    let z = sp + north * cp;
    const length = Math.hypot(x, y, z);
    x /= length; y /= length; z /= length;
    return { lon: Math.atan2(y, x) / RAD, lat: Math.asin(Math.max(-1, Math.min(1, z))) / RAD };
  }

  function step() {
    frame = null;
    if (!running) return;
    const { width, height } = resize();
    // Fade the previous frame to leave short trails.
    context.globalCompositeOperation = "destination-in";
    context.fillStyle = "rgba(0, 0, 0, 0.9)";
    context.fillRect(0, 0, width, height);
    context.globalCompositeOperation = "source-over";
    if (field) {
      if (particles.length !== particleCount()) particles = Array.from({ length: particleCount() }, spawn);
      // Move the same number of screen pixels per m/s everywhere: measure how many pixels one degree
      // of arc covers at the view center (the globe is drawn larger when centered near a pole).
      const cap = visibleCap();
      const center = map.getCenter();
      const delta = Math.min(5, 10 / 2 ** map.getZoom());
      const towardEquator = center.lat > 0 ? -delta : delta;
      const a = map.project(center);
      const b = map.project([center.lng, center.lat + towardEquator]);
      const pixelsPerDegree = Math.max(1e-6, Math.hypot(b.x - a.x, b.y - a.y) / delta);
      const scale = (PIXELS_PER_MS / pixelsPerDegree) * RAD; // radians of arc per m/s
      context.lineWidth = map.getZoom() < 4 ? 1.1 : 1.4;
      for (const particle of particles) {
        const wind = sample(particle.lon, particle.lat);
        const hidden = cap && angularDistance(center.lng, center.lat, particle.lon, particle.lat) > cap;
        if (!wind || hidden || particle.age++ > MAX_AGE) {
          Object.assign(particle, spawn(), { age: 0 });
          continue;
        }
        const [u, v] = wind;
        const speed = Math.hypot(u, v);
        const from = map.project([particle.lon, particle.lat]);
        Object.assign(particle, advance(particle.lon, particle.lat, u * scale, v * scale));
        const to = map.project([particle.lon, particle.lat]);
        if (from.x < 0 || from.y < 0 || from.x > width || from.y > height) continue;
        if (Math.abs(to.x - from.x) > 40 || Math.abs(to.y - from.y) > 40) continue;
        context.strokeStyle = speedColor(speed);
        context.beginPath();
        context.moveTo(from.x, from.y);
        context.lineTo(to.x, to.y);
        context.stroke();
      }
    }
    frame = requestAnimationFrame(step);
  }

  function setWind(on) {
    running = on;
    toggle.checked = on;
    canvas.hidden = !on;
    const url = new URL(location.href);
    if (on) url.searchParams.set("wind", "1");
    else url.searchParams.delete("wind");
    history.replaceState(history.state, "", url.href.replace(/%2C/gi, ",").replace(/%3A/gi, ":"));
    if (on) {
      loadField();
      if (reduceMotion.matches) say("Animated wind is on. Your system asks for reduced motion, so it runs slowly.", 4);
      frame ??= requestAnimationFrame(step);
    } else {
      cancelAnimationFrame(frame);
      frame = null;
      context.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  toggle.disabled = false;
  toggle.addEventListener("change", () => setWind(toggle.checked));
  // Clear trails while the camera moves so streaks do not smear across the screen.
  map.on("move", () => { if (running) context.clearRect(0, 0, canvas.width, canvas.height); });
  // A new view gets a fresh spread of particles.
  map.on("moveend", () => { if (running) { particles = []; loadField(); } });
  document.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.closest?.("input, textarea, select, [contenteditable]")) return;
    if (event.key === "w" || event.key === "W") setWind(!running);
  });
  document.addEventListener("globe:command", (event) => {
    const { command, say: reply } = event.detail;
    const wind = command.match(/^(?:animated )?wind (?:particles|animation|flow)(?: (on|off))?$/);
    if (wind) {
      setWind(wind[1] ? wind[1] === "on" : !running);
      reply(running ? "Animated wind on." : "Animated wind off.");
    }
    const timeline = command.match(/^(?:play|loop) (?:radar|weather|timeline)$/);
    if (timeline) {
      if (!data.timedLayers().length) data.setLayer("rain-radar", true);
      setTimeout(start, 300);
      reply("Playing the last three hours.");
    }
  });
  if (new URLSearchParams(location.search).get("wind") === "1") setWind(true);

  return { setWind, setOffset, play: start, pause: stop };
}
