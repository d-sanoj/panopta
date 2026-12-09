// Optics modes (night vision, thermal, CRT) and a tactical HUD over the globe.
// Filters apply to the map canvas only, so popups, cards and the HUD stay legible.

const MODES = {
  normal: "Electro-optical",
  nv: "Night vision",
  flir: "Thermal · ironbow",
  crt: "CRT monitor",
  noir: "Noir",
};
export const OPTICS_ORDER = ["normal", "nv", "flir", "crt", "noir"];
const EARTH_CIRCUMFERENCE = 40075016.686;
const TAPE_STEP = 15;

function formatLatLon(value, positive, negative, digits = 4) {
  return `${Math.abs(value).toFixed(digits)}°${value < 0 ? negative : positive}`;
}

function formatAltitude(meters) {
  if (!Number.isFinite(meters)) return "—";
  if (meters >= 10000) return `${Math.round(meters / 1000).toLocaleString("en-US")} km`;
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
  return `${Math.round(meters).toLocaleString("en-US")} m`;
}

// Approximate camera altitude from zoom, latitude and the vertical field of view.
function cameraAltitude(map) {
  const { lat } = map.getCenter();
  const zoom = map.getZoom();
  const metersPerPixel = (EARTH_CIRCUMFERENCE * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
  const fov = map.transform?.fov ?? 36.87;
  const halfHeight = map.getCanvas().clientHeight / 2;
  return (halfHeight / Math.tan((fov * Math.PI) / 360)) * metersPerPixel;
}

function compassPoint(degrees) {
  const names = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return names[Math.round((((degrees % 360) + 360) % 360) / 45) % 8];
}

function buildTape(tape) {
  const fragment = document.createDocumentFragment();
  for (let degrees = -360; degrees <= 720; degrees += TAPE_STEP) {
    const tick = document.createElement("span");
    const heading = ((degrees % 360) + 360) % 360;
    tick.className = heading % 45 === 0 ? "tick major" : "tick";
    tick.textContent = heading % 45 === 0 ? compassPoint(heading) : String(heading).padStart(3, "0");
    fragment.append(tick);
  }
  tape.append(fragment);
}

export function mountOptics(map, viewer) {
  const buttons = [...document.querySelectorAll("[data-optics]")];
  const hudToggle = document.querySelector("#hud-toggle");
  const hud = document.querySelector("#hud");
  const field = (name) => hud.querySelector(`[data-hud="${name}"]`);
  const fields = {
    mode: field("mode"),
    clock: field("clock"),
    lat: field("lat"),
    lon: field("lon"),
    alt: field("alt"),
    heading: field("heading"),
    pitch: field("pitch"),
    zoom: field("zoom"),
    layers: field("layers"),
  };
  const tape = hud.querySelector(".hud-tape-strip");
  const layerCount = document.querySelector("#active-layers");
  buildTape(tape);
  let clockTimer;
  let frame;

  function syncUrl() {
    const url = new URL(location.href);
    const mode = viewer.dataset.optics;
    if (mode === "normal") url.searchParams.delete("optics");
    else url.searchParams.set("optics", mode);
    if (hudToggle.checked) url.searchParams.set("hud", "1");
    else url.searchParams.delete("hud");
    history.replaceState(history.state, "", url.href.replace(/%2C/gi, ",").replace(/%3A/gi, ":"));
    document.dispatchEvent(new CustomEvent("globe:statechange"));
  }

  function renderCamera() {
    frame = undefined;
    if (hud.hidden) return;
    const { lng, lat } = map.getCenter().wrap();
    const bearing = ((map.getBearing() % 360) + 360) % 360;
    fields.lat.textContent = formatLatLon(lat, "N", "S");
    fields.lon.textContent = formatLatLon(lng, "E", "W");
    fields.alt.textContent = `≈ ${formatAltitude(cameraAltitude(map))}`;
    fields.heading.textContent = `${String(Math.round(bearing) % 360).padStart(3, "0")}° ${compassPoint(bearing)}`;
    fields.pitch.textContent = `${Math.round(map.getPitch())}°`;
    fields.zoom.textContent = map.getZoom().toFixed(2);
    const active = Number.parseInt(layerCount?.textContent ?? "", 10);
    fields.layers.textContent = Number.isFinite(active) ? String(active) : "0";
    // Each tick is one tape step wide; center the current heading under the marker.
    const tickWidth = tape.firstElementChild?.offsetWidth ?? 0;
    const offset = ((bearing + 360) / TAPE_STEP) * tickWidth + tickWidth / 2;
    tape.style.translate = `${-offset}px 0`;
  }

  function scheduleCamera() {
    frame ??= requestAnimationFrame(renderCamera);
  }

  function tickClock() {
    const now = new Date();
    fields.clock.textContent = `${now.toISOString().slice(0, 10)} ${now.toISOString().slice(11, 19)}Z`;
  }

  function setMode(mode, { updateUrl = true } = {}) {
    if (!(mode in MODES)) mode = "normal";
    viewer.dataset.optics = mode;
    for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.optics === mode));
    fields.mode.textContent = MODES[mode].toUpperCase();
    if (updateUrl) syncUrl();
  }

  function setHud(on, { updateUrl = true } = {}) {
    hudToggle.checked = on;
    hud.hidden = !on;
    viewer.classList.toggle("hud-on", on);
    clearInterval(clockTimer);
    if (on) {
      tickClock();
      clockTimer = setInterval(tickClock, 1000);
      scheduleCamera();
    }
    if (updateUrl) syncUrl();
  }

  for (const button of buttons) {
    button.disabled = false;
    button.addEventListener("click", () => setMode(button.dataset.optics));
  }
  hudToggle.disabled = false;
  hudToggle.addEventListener("change", () => setHud(hudToggle.checked));
  map.on("move", scheduleCamera);
  map.on("resize", scheduleCamera);
  if (layerCount) new MutationObserver(scheduleCamera).observe(layerCount, { childList: true, characterData: true, subtree: true });

  const params = new URLSearchParams(location.search);
  setMode(params.get("optics") ?? "normal", { updateUrl: false });
  setHud(params.get("hud") === "1", { updateUrl: false });

  return {
    get mode() { return viewer.dataset.optics; },
    get hud() { return hudToggle.checked; },
    setMode,
    setHud,
    toggleHud: () => setHud(!hudToggle.checked),
  };
}
