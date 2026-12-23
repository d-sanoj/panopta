// "Can I fly a drone here?" for a point in the US, from /api/v1/drone-airspace/check (FAA public data):
// the rules that apply, most restrictive first, and a one-line verdict. Opened with U (the view centre)
// or from a Drone airspace card (the point that was clicked). Placeholder look; the owner decides.

import { TO_HORIZON } from "./farside.js";
import { Cesium } from "./scene.js";
import { getJSON } from "./net.js";

const VERDICT = {
  no: "Not without authorization",
  caution: "Allowed with conditions",
  ok: "Generally allowed",
  unknown: "No FAA data for this point",
};

export function createDroneCheck({ earth }, { api = "/api/v1" } = {}) {
  const { viewer } = earth;
  const box = document.createElement("section");
  box.className = "drone-check";
  box.hidden = true;
  box.setAttribute("aria-label", "Drone check");
  box.innerHTML = `<header><strong>Can I fly a drone here?</strong>
    <button data-control="drone.close" type="button" class="icon-button box-close" aria-label="Close drone check">×</button></header>
    <p class="drone-verdict" role="status"></p><ul class="drone-rules"></ul><p class="drone-note"></p>`;
  // In the right-hand column, under the details card (panels.css).
  (document.querySelector("#panels") ?? document.body).append(box);
  const verdict = box.querySelector(".drone-verdict");
  const list = box.querySelector(".drone-rules");
  const note = box.querySelector(".drone-note");
  box.querySelector("button").addEventListener("click", () => close());
  const marker = viewer.entities.add({ show: false, position: Cesium.Cartesian3.ZERO,
    point: { pixelSize: 11, color: Cesium.Color.WHITE, outlineColor: Cesium.Color.fromCssColorString("#ffb020"), outlineWidth: 3,
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: TO_HORIZON } });
  let request = null;
  let lastClick = null;

  // Remember where the globe was last clicked, so a card's check uses that point, not a polygon's middle.
  new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas).setInputAction((event) => {
    const hit = viewer.camera.pickEllipsoid(event.position);
    if (hit) lastClick = Cesium.Cartographic.fromCartesian(hit);
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  function viewCentre() {
    const canvas = viewer.scene.canvas;
    const hit = viewer.camera.pickEllipsoid(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2));
    return hit ? Cesium.Cartographic.fromCartesian(hit) : null;
  }

  async function checkAt(where) {
    const place = where === "click" ? lastClick ?? viewCentre() : where ?? viewCentre();
    box.hidden = false;
    list.innerHTML = "";
    note.textContent = "";
    if (!place) {
      verdict.textContent = "Point the view at the ground first.";
      return;
    }
    const lat = Cesium.Math.toDegrees(place.latitude), lon = Cesium.Math.toDegrees(place.longitude);
    marker.position = Cesium.Cartesian3.fromDegrees(lon, lat);
    marker.show = true;
    verdict.textContent = `Checking ${lat.toFixed(4)}, ${lon.toFixed(4)}…`;
    verdict.dataset.level = "";
    request?.abort();
    request = new AbortController();
    try {
      const data = await getJSON(`${api}/drone-airspace/check?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`, { signal: request.signal });
      verdict.textContent = `${VERDICT[data.verdict] ?? data.verdict} · ${lat.toFixed(4)}, ${lon.toFixed(4)}`;
      verdict.dataset.level = data.verdict;
      list.innerHTML = data.rules.map((rule) => `<li data-level="${rule.level}"><strong>${escape(rule.title)}</strong>
        <span>${escape(rule.detail)}</span></li>`).join("");
      note.textContent = data.note + (data.unavailable?.length ? ` Not checked (FAA service down): ${data.unavailable.join(", ")}.` : "");
    } catch (error) {
      if (error.name === "AbortError") return;
      verdict.textContent = error.message || "The FAA drone services did not answer.";
    }
  }

  function close() {
    request?.abort();
    marker.show = false;
    box.hidden = true;
  }

  return { checkAt, close, get isOpen() { return !box.hidden; }, toggle() { return box.hidden ? checkAt() : close(); } };
}

function escape(text) {
  return String(text ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}
