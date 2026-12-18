// First-run missions: after the first view is drawn, a new visitor gets one compact choice of where to
// start, each a set of keyless layers and a camera move, or a story, or exploring alone.
//
// Show policy, after MIT-licensed prior work (THIRD_PARTY_NOTICES.md):
//   - a share link (a place, layers, a mesh or a #story/#tour) never shows it: its author chose the view;
//   - ?welcome=0 suppresses it and ?welcome=1 replays it, over everything else;
//   - "Don't show this again" is the only durable suppression (localStorage);
//   - any other close (a mission, Explore, Esc, ×) hides it for this browser session only;
//   - storage that throws (private modes) fails open: the card shows rather than silently never.
// The missions themselves and the look are Panopta's; the look is a placeholder the owner decides.

export const HIDE_KEY = "panopta.firstRun.hide";
export const SEEN_KEY = "panopta.firstRun.seen";

export const MISSIONS = [
  { id: "planet", icon: "◉", title: "Planet right now", text: "Earthquakes, active fires, storms and volcano alerts across the globe.",
    layers: ["earthquakes", "active-fires", "cyclones", "volcano-alerts"], view: { lon: 20, lat: 15, height: 2.2e7 } },
  { id: "sky", icon: "✈", title: "Live sky", text: "Every aircraft broadcasting a position, with military flights picked out.",
    layers: ["flights", "military-flights"], view: { lon: 8, lat: 49, height: 2.6e6 } },
  { id: "orbit", icon: "☄", title: "In orbit", text: "Space stations and the next rocket launches, seen from orbit.",
    layers: ["sat-stations", "launches"], view: { lon: -40, lat: 20, height: 3.2e7 } },
  { id: "story", icon: "▶", title: "Watch a story", text: "A one-minute guided tour of the Pacific Ring of Fire.", story: "ring-of-fire" },
];

const read = (store, key) => { try { return store()?.getItem(key) ?? null; } catch { return null; } };
const write = (store, key, value) => { try { store()?.setItem(key, value); } catch { /* storage refused */ } };
const local = () => globalThis.localStorage;
const session = () => globalThis.sessionStorage;

/** Whether to show the launcher for this page load. Pure apart from storage reads; tested on its own. */
export function shouldShow({ search = location.search, hash = location.hash, localStore = local, sessionStore = session } = {}) {
  const params = new URLSearchParams(search);
  if (params.get("welcome") === "1") return true;
  if (params.get("welcome") === "0") return false;
  const shared = ["c", "city", "layers", "mesh"].some((key) => params.has(key)) || hash.length > 1;
  if (shared) return false;
  if (read(localStore, HIDE_KEY) === "1") return false;
  return read(sessionStore, SEEN_KEY) !== "1";
}

export function createFirstRun({ earth, layers, storyPlayer, Cesium }, { say = () => {} } = {}) {
  const box = document.createElement("section");
  box.className = "first-run";
  box.hidden = true;
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", "Where to start");
  box.innerHTML = `<header><strong>Where to start</strong><button data-control="welcome.close" type="button" class="icon-button" aria-label="Close">×</button></header>
    <p class="first-run-lead">Panopta is a live globe of public data. Pick a starting point, or explore on your own.</p>
    <div class="first-run-missions">${MISSIONS.map((mission) => `<button data-control="welcome.mission" type="button" data-mission="${mission.id}">
      <span class="first-run-icon" aria-hidden="true">${mission.icon}</span><strong>${mission.title}</strong><span>${mission.text}</span></button>`).join("")}
    </div>
    <footer><label><input data-control="welcome.hide" type="checkbox" class="first-run-hide"> Don't show this again</label>
    <button data-control="welcome.explore" type="button" class="first-run-explore">Explore on my own</button></footer>`;
  document.body.append(box);
  const hide = box.querySelector(".first-run-hide");

  function close() {
    if (box.hidden) return;
    box.hidden = true;
    write(session, SEEN_KEY, "1");
    if (hide.checked) write(local, HIDE_KEY, "1");
    document.removeEventListener("keydown", onKey, true);
  }

  function onKey(event) {
    if (event.key === "Escape") { event.stopPropagation(); close(); }
  }

  function start(id) {
    const mission = MISSIONS.find((entry) => entry.id === id);
    close();
    if (!mission) return;
    if (mission.story) { storyPlayer.open(mission.story); return; }
    for (const layerId of mission.layers) layers.setLayer(layerId, true);
    const { lon, lat, height } = mission.view;
    earth.viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(lon, lat, height), duration: 2.6 });
    say(`${mission.title}: ${mission.layers.length} layers on. Turn them off from On the map (F).`);
  }

  box.addEventListener("click", (event) => {
    const mission = event.target.closest("[data-mission]");
    if (mission) return start(mission.dataset.mission);
    if (event.target.closest(".first-run-explore, header button")) close();
  });

  function open() {
    box.hidden = false;
    document.addEventListener("keydown", onKey, true);
    box.querySelector("[data-mission]")?.focus();
  }

  return { open, close, start, maybeOpen: () => { if (shouldShow()) open(); }, get isOpen() { return !box.hidden; } };
}
