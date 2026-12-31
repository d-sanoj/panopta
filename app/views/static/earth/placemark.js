// Places a connected app names and addresses found by the search, marked on the globe: a pin standing on the
// ground with the place's name beside it, visible through terrain and buildings. Asking about a place marks it where it is without moving
// the camera; flying to a place marks it too. "Fly there" afterwards goes to the latest mark. A place with a shape of its
// own (a country, a city, a park, a building) is lit up as that shape, and only its name stands in the middle.
import { Cesium } from "./scene.js";
import { control } from "./controls.js";

const MAX_MARKS = 8;

/** The words a mark shows: the place's name and, when the search gave one, what and where it is. */
export function markText(place) {
  const name = String(place?.name ?? "").trim() || "Marked place";
  const about = String(place?.subtitle ?? "").split("·").map((part) => part.trim())
    .filter((part) => part && !/^(wikidata|openstreetmap|osm|nominatim|photon|geonames)$/i.test(part)).slice(0, 2).join(" · ");
  return about ? `${name}\n${about}` : name;
}

/** Whether a fly-to request means "the place I just marked" rather than a place called that. */
export const meansLastMark = (place) => /^\s*(there|it|that|this|that place|this place|the mark|the marked place|the pin)\s*$/i.test(String(place ?? ""));

export function createPlacemarks(earth, highlights) {
  const { viewer, scene } = earth;
  const layer = document.createElement("div");
  layer.className = "place-mark-layer";
  document.body.append(layer);
  const marks = [];
  const listeners = new Set();
  const ellipsoid = Cesium.Ellipsoid.WGS84;
  const occluder = new Cesium.EllipsoidalOccluder(ellipsoid, viewer.camera.positionWC);
  const position = new Cesium.Cartesian3(), screen = new Cesium.Cartesian2();

  function notify() {
    for (const listener of listeners) listener(marks.length);
    scene.requestRender();
  }

  function remove(entry) {
    const index = marks.indexOf(entry);
    if (index < 0) return;
    marks.splice(index, 1);
    entry.node.remove();
    entry.ground?.remove();
    notify();
  }

  /** Gives a mark the outline of its place, `{ geometry, … }` as /api/v1/outline answers; a ring on the ground without one. */
  function outline(entry, found) {
    if (!marks.includes(entry)) return;
    entry.ground?.remove();
    entry.outline = found?.geometry ? found : null;
    entry.ground = entry.outline ? highlights?.area(entry.outline.geometry) : highlights?.spot(entry.lon, entry.lat, 45);
    if (layer.hidden) entry.ground?.show(false);
    entry.node.classList.toggle("is-area", Boolean(entry.outline));
    scene.requestRender();
  }

  function mark(place) {
    if (!Number.isFinite(place?.lat) || !Number.isFinite(place?.lon)) return null;
    const same = marks.find((m) => Math.abs(m.lat - place.lat) < 1e-4 && Math.abs(m.lon - place.lon) < 1e-4);
    if (same) remove(same);
    if (marks.length >= MAX_MARKS) remove(marks[0]);
    const node = document.createElement("div");
    node.className = "place-mark";
    node.hidden = true;
    const pin = document.createElement("span");
    pin.className = "place-mark-pin";
    pin.setAttribute("aria-hidden", "true");
    const label = document.createElement("div");
    label.className = "place-mark-label";
    const text = document.createElement("div");
    const [name, about] = markText(place).split("\n");
    const title = document.createElement("strong");
    title.textContent = name;
    text.append(title);
    if (about) {
      const detail = document.createElement("small");
      detail.textContent = about;
      text.append(detail);
    }
    const close = control("pins.remove", document.createElement("button"));
    close.type = "button";
    close.className = "place-mark-remove box-close";
    close.setAttribute("aria-label", `Remove pin for ${name}`);
    close.textContent = "×";
    label.append(text, close);
    node.append(pin, label);
    layer.append(node);
    layer.hidden = false;
    const { ground, ...known } = place; // one that is marked again brings its outline, not what was drawn of it
    const entry = { ...known, node, cartographic: Cesium.Cartographic.fromDegrees(place.lon, place.lat) };
    close.addEventListener("click", () => remove(entry));
    marks.push(entry);
    outline(entry, place.outline);
    notify();
    return entry;
  }

  /** Takes every pin away, and gives them so that they can be marked again. */
  function clear() {
    const had = marks.splice(0);
    for (const entry of had) entry.ground?.remove();
    layer.replaceChildren();
    notify();
    return had;
  }

  scene.postRender.addEventListener(() => {
    if (!marks.length) return;
    occluder.cameraPosition = viewer.camera.positionWC;
    const { clientWidth: width, clientHeight: height } = scene.canvas;
    for (const entry of marks) {
      const carto = entry.cartographic;
      carto.height = (scene.globe.getHeight(carto) ?? 0) + 2;
      ellipsoid.cartographicToCartesian(carto, position);
      const p = occluder.isPointVisible(position) && Cesium.SceneTransforms.worldToWindowCoordinates(scene, position, screen);
      const hidden = !p || p.x < 6 || p.x > width - 6 || p.y < 38 || p.y > height - 10;
      if (entry.node.hidden !== hidden) entry.node.hidden = hidden;
      if (hidden) continue;
      const x = Math.round(p.x), y = Math.round(p.y);
      if (x !== entry.x || y !== entry.y) {
        entry.node.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        entry.node.classList.toggle("is-left", x > width - 260);
        entry.x = x;
        entry.y = y;
      }
    }
  });

  function inView(place) {
    const position = Cesium.Cartesian3.fromDegrees(place.lon, place.lat);
    occluder.cameraPosition = viewer.camera.positionWC;
    if (!occluder.isPointVisible(position)) return false;
    const rectangle = viewer.camera.computeViewRectangle();
    return Boolean(rectangle && Cesium.Rectangle.contains(rectangle, Cesium.Cartographic.fromDegrees(place.lon, place.lat)));
  }

  // An exact request ("show me flight AI 102") shows nothing else: the pins step aside until its results close.
  document.addEventListener("earth:results", (event) => { layer.hidden = event.detail.exact; for (const entry of marks) entry.ground?.show(!layer.hidden); scene.requestRender(); });

  function unmark(place) {
    const entry = marks.find((m) => Math.abs(m.lat - place?.lat) < 1e-4 && Math.abs(m.lon - place?.lon) < 1e-4);
    if (entry) remove(entry);
  }

  return { mark, unmark, outline, clear, inView, onChange: (listener) => listeners.add(listener),
    last: () => marks.at(-1) ?? null, get count() { return marks.length; } };
}
