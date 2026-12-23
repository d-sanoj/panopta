// Military context: military aircraft, military vessels and mapped military installations within 250 km of
// the selected object (or the view centre), from /api/v1/awareness. A compass shows where each contact
// lies; the globe draws the range ring and marks the contacts; a row flies to its contact.
//
// The idea follows an MIT-licensed awareness layer (THIRD_PARTY_NOTICES.md): one fixed radius, one cohort per source, and a
// cohort whose feed cannot answer shown as unknown rather than zero. The look is a placeholder in the
// style of Panopta's other floating panels; the owner decides the design.

import { TO_HORIZON } from "./farside.js";
import { Cesium } from "./scene.js";
import { busyWhile } from "./busy.js";
import { getJSON } from "./net.js";

const REFRESH_MS = 30000;
const SHOWN_PER_COHORT = 6;
const COLORS = { "Military aircraft": "#ffbf47", "Military vessels": "#6fd3ff", "Military installations": "#d0a36a" };
const POINTS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

export const compassPoint = (bearing) => POINTS[Math.round((((bearing % 360) + 360) % 360) / 22.5) % 16];

/** A contact's place on the compass: centre (60, 60), radius 52 at the ring, by bearing and distance. */
export function compassXY(bearing, km, radiusKm, size = 52) {
  const r = Math.min(1, Math.sqrt(km / radiusKm)) * size;  // square root: near contacts keep room
  const a = (bearing * Math.PI) / 180;
  return [60 + r * Math.sin(a), 60 - r * Math.cos(a)];
}

export function createAwareness(app, { say = () => {}, api = "/api/v1" } = {}) {
  const { earth, onPick } = app;
  const { viewer } = earth;
  const box = document.createElement("section");
  box.className = "awareness-panel";
  box.hidden = true;
  box.setAttribute("aria-label", "Military context");
  box.innerHTML = `<header><strong>Military context</strong><span class="awareness-where"></span>
    <button data-control="military.close" type="button" class="icon-button box-close" aria-label="Close military context">×</button></header>
    <div class="awareness-top"><svg class="awareness-compass" viewBox="0 0 120 120" aria-hidden="true"></svg>
    <p class="awareness-summary" role="status"></p></div><div class="awareness-body"></div>
    <p class="awareness-note">Only what public feeds show: transponders that broadcast, AIS that is switched on, and
    community-mapped sites. Absence here is not absence on the ground.</p>`;
  // In the right-hand column, under the details card (panels.css).
  (document.querySelector("#panels") ?? document.body).append(box);
  const where = box.querySelector(".awareness-where");
  const compass = box.querySelector(".awareness-compass");
  const summary = box.querySelector(".awareness-summary");
  const body = box.querySelector(".awareness-body");
  box.querySelector("header button").addEventListener("click", () => close());
  body.addEventListener("click", (event) => {
    const row = event.target.closest("[data-index]");
    if (row) fly(contacts[Number(row.dataset.index)]);
  });

  const drawn = new Cesium.CustomDataSource("military-context");
  viewer.dataSources.add(drawn);
  let subject = null;   // () => { lat, lon, name } | null, re-read on each refresh so a moving aircraft is followed
  let timer = null;
  let request = null;
  let contacts = [];

  async function refresh() {
    const centre = subject?.();
    if (!centre) {
      summary.textContent = "Point the view at the ground, or select something, to look around it.";
      return;
    }
    where.textContent = ` · 250 km around ${centre.name}`;
    request?.abort();
    request = new AbortController();
    if (!contacts.length) summary.textContent = "Looking around…";
    try {
      const data = await busyWhile("awareness", getJSON(`${api}/awareness?lat=${centre.lat.toFixed(4)}&lon=${centre.lon.toFixed(4)}`,
        { signal: request.signal }));
      render(data, centre);
    } catch (error) {
      if (error.name === "AbortError") return;
      summary.textContent = error.message || "Military context is unavailable.";
    }
  }

  function render(data, centre) {
    contacts = [];
    const lines = [];
    const dots = [];
    const parts = [];
    for (const cohort of data.cohorts) {
      const color = COLORS[cohort.label] ?? "#ccc";
      if (cohort.count == null) {
        parts.push(`${cohort.label}: unknown`);
        lines.push(`<h4 style="--dot:${color}">${cohort.label} <span>unknown</span></h4><p class="awareness-reason">${escape(cohort.note)}</p>`);
        continue;
      }
      parts.push(`${cohort.count}${cohort.truncated ? "+" : ""} ${cohort.label.replace("Military ", "").toLowerCase()}`);
      const rows = cohort.items.slice(0, SHOWN_PER_COHORT).map((item) => {
        const index = contacts.push({ ...item, color }) - 1;
        return `<li><button data-control="military.item" type="button" data-index="${index}"><span class="awareness-arrow" style="transform:rotate(${item.bearing}deg)">▲</span>
          <span class="awareness-name">${escape(item.title || "Unnamed")}</span>
          <span class="awareness-range">${item.km < 10 ? item.km.toFixed(1) : Math.round(item.km)} km ${compassPoint(item.bearing)}</span></button></li>`;
      }).join("");
      for (const item of cohort.items) dots.push({ ...item, color });
      lines.push(`<h4 style="--dot:${color}">${cohort.label} <span>${cohort.count}${cohort.truncated ? "+" : ""}</span></h4>
        ${rows ? `<ul>${rows}</ul>` : `<p class="awareness-reason">None within 250 km.</p>`}
        ${cohort.note ? `<p class="awareness-reason">${escape(cohort.note)}</p>` : ""}`);
    }
    summary.textContent = parts.join(" · ");
    body.innerHTML = lines.join("");
    drawCompass(dots, data.radius_km);
    drawGlobe(dots, centre, data.radius_km);
  }

  function drawCompass(dots, radiusKm) {
    const ring = (r, dash) => `<circle cx="60" cy="60" r="${r}" fill="none" stroke="rgba(255,255,255,0.18)"${dash ? ' stroke-dasharray="2 3"' : ""}/>`;
    const marks = dots.map((d) => {
      const [x, y] = compassXY(d.bearing, d.km, radiusKm);
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.4" fill="${d.color}"/>`;
    }).join("");
    compass.innerHTML = `${ring(52)}${ring(26, true)}<line x1="60" y1="4" x2="60" y2="116" stroke="rgba(255,255,255,0.08)"/>
      <line x1="4" y1="60" x2="116" y2="60" stroke="rgba(255,255,255,0.08)"/><text x="60" y="11" text-anchor="middle">N</text>
      ${marks}<circle cx="60" cy="60" r="3" fill="#fff"/>`;
  }

  function drawGlobe(dots, centre, radiusKm) {
    drawn.entities.removeAll();
    drawn.entities.add({ polyline: {
      positions: ringPositions(centre, radiusKm), width: 2, clampToGround: true,
      material: new Cesium.PolylineDashMaterialProperty({ color: Cesium.Color.fromCssColorString("#ffbf47").withAlpha(0.8), dashLength: 20 }),
    } });
    for (const d of dots) {
      drawn.entities.add({
        position: Cesium.Cartesian3.fromDegrees(d.lon, d.lat),
        point: { pixelSize: 7, color: Cesium.Color.fromCssColorString(d.color), outlineColor: Cesium.Color.BLACK, outlineWidth: 1,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: TO_HORIZON },
      });
    }
  }

  function ringPositions(centre, radiusKm) {
    const out = [];
    const d = radiusKm / 6371.0088, p1 = (centre.lat * Math.PI) / 180, l1 = (centre.lon * Math.PI) / 180;
    for (let i = 0; i <= 120; i++) {
      const b = (i / 120) * 2 * Math.PI;
      const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
      const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
      out.push((l2 * 180) / Math.PI, (p2 * 180) / Math.PI);
    }
    return Cesium.Cartesian3.fromDegreesArray(out);
  }

  function fly(contact) {
    if (!contact) return;
    const feature = { type: "Feature", geometry: { type: "Point", coordinates: [contact.lon, contact.lat] }, properties: contact.properties };
    if (onPick) onPick(contact.layer, feature);
    else viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(contact.lon, contact.lat, 60000) });
  }

  /** Open around `centre` (a function returning { lat, lon, name }), or toggle off when already open. */
  function open(centre) {
    subject = centre;
    box.hidden = false;
    contacts = [];
    body.innerHTML = "";
    compass.innerHTML = "";
    clearInterval(timer);
    refresh();
    timer = setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
  }

  function close() {
    clearInterval(timer);
    timer = null;
    request?.abort();
    drawn.entities.removeAll();
    box.hidden = true;
  }

  return { open, close, refresh, get isOpen() { return !box.hidden; }, get contacts() { return contacts; } };
}

function escape(text) {
  return String(text ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}
