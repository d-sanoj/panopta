// Where a layer is, for whoever does not know. A layer that can only be read near the ground (bus routes,
// street photos), or that covers one state or city, used to draw nothing from far away. Now its places are
// marked on the globe by name, its area is outlined, and picking either one flies there.
//
// The marks come from the server's overview of the layer (services/overviews.py). They give way to the layer
// itself as soon as the view is close enough for it to load.

import { placeLabels } from "./label-places.js";
import { surfaceLines } from "./farside.js";
import { heightFor } from "./layermodel.js";
import { tf } from "./i18n.js";
import * as icons from "./icons.js";
import { getJSON } from "./net.js";
import { ACCENT } from "./palette.js";
import { Cesium } from "./scene.js";

const EARTH_AROUND = 40075016.686;
const FONT = '600 12px Inter, "SF Pro Text", system-ui, sans-serif';
const MARK = 22;
const FRESH_MS = 3600e3;
const MOST_MARKS = 400;

/** What is written at a mark: the place, then its reading, or how many things it stands for. */
export function labelOf({ name, value, count }) {
  return value ? `${name} · ${value}` : count > 1 ? `${name} · ${count.toLocaleString()}` : name;
}

/** The mark closest to a point on the ground, by the shortest way round. */
export function nearestSpot(spots, { lat, lon }) {
  const rad = Math.PI / 180;
  const near = (spot) => Math.sin(lat * rad) * Math.sin(spot.lat * rad)
    + Math.cos(lat * rad) * Math.cos(spot.lat * rad) * Math.cos((spot.lon - lon) * rad);
  return spots.reduce((best, spot) => (!best || near(spot) > near(best) ? spot : best), null);
}

/** One mark for each place, however many layers have it: [{ name, lat, lon, text, owners: [state] }]. */
export function mergeMarks(entries) {
  const marks = new Map();
  for (const { st, spots } of entries) {
    for (const spot of spots) {
      const held = marks.get(spot.name);
      if (held) { held.owners.push(st); held.text = spot.name; } // two layers' numbers would not say which is whose
      else marks.set(spot.name, { ...spot, text: labelOf(spot), owners: [st] });
    }
  }
  return [...marks.values()].slice(0, MOST_MARKS);
}

/** The middle of an area and how wide it is (m). A country is measured by its largest part, not by its far islands. */
export function frameOf({ bbox, lines }, photo) {
  let box = bbox;
  if (!photo && lines.length) {
    const boxes = lines.map((line) => {
      const lons = line.map(([lon]) => lon), lats = line.map(([, lat]) => lat);
      return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
    });
    box = boxes.reduce((best, one) => ((one[2] - one[0]) * (one[3] - one[1]) > (best[2] - best[0]) * (best[3] - best[1]) ? one : best));
  }
  const [west, south, east, north] = box;
  const lat = (south + north) / 2, metres = EARTH_AROUND / 360;
  return { box, lat, lon: (west + east) / 2, width: Math.max((east - west) * Math.cos((lat * Math.PI) / 180), north - south) * metres };
}

export function createWhereabouts(earth, { api, layers, say, extras = () => [] }) {
  const { viewer, scene } = earth;
  const known = new Map(); // layer id → { at, area, spots } once the server has answered, or { at, pending }
  const icon = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
  // The names are page text, like the globe's own place names, so they are as sharp as the rest of the screen.
  const words = Object.assign(document.createElement("div"), { className: "globe-labels" });
  words.setAttribute("aria-hidden", "true"); // the layer's row has "Show me" for whoever cannot see the globe
  document.body.append(words);
  const outlines = new Map(); // layer id → primitive
  const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, viewer.camera.positionWC);
  const measure = document.createElement("canvas").getContext("2d");
  measure.font = FONT;
  const seen = new Cesium.Matrix4(), at = new Cesium.Cartesian2();
  let boxesNow = []; // where the marks and names are now: [left, top, right, bottom, mark]
  let marks = [], drawn = "", dirty = true, told = new Set();

  const active = () => [...layers.active(), ...extras()];
  const idOf = (st) => st.overviewOf ?? st.layer.id;
  // Too far away for the layer to show anything itself.
  const tooFar = (st) => (st.layer.far_empty ? layers.closeness() < st.layer.min_zoom - 1 : st.status === "zoom");
  // Clusters show where such a layer is, and split on the way in (layers.js). Marks are for when their list did not come.
  const clustered = (st) => Boolean(st.layer.clusters && !st.far?.failed);
  const wanted = ({ layer }) => Boolean(layer.place || layer.far_empty || (layer.mode === "data" && layer.local && layer.min_zoom > 0));

  async function learn(st) {
    const id = idOf(st), held = known.get(id);
    if (held?.pending || (held && Date.now() - held.at < (held.failed ? 30000 : FRESH_MS))) return;
    known.set(id, { ...held, at: Date.now(), pending: true });
    try {
      const { area, spots } = await getJSON(`${api}/layers/${id}/overview`);
      known.set(id, { at: Date.now(), spots, area: area && { ...area, ...frameOf(area, st.layer.mode === "tiles") } });
    } catch {
      known.set(id, { ...held, at: Date.now(), pending: false, failed: true }); // the next look around asks again
    }
    update();
    layers.changed();
  }

  // --- Drawing ---------------------------------------------------------------------------------------
  function update() {
    const on = active();
    for (const st of on) if (!clustered(st) && wanted(st)) void learn(st);
    const far = on.filter((st) => !clustered(st) && known.get(idOf(st))?.spots?.length && tooFar(st));
    const areas = on.filter((st) => !clustered(st) && known.get(idOf(st))?.area && (st.layer.mode === "tiles" || tooFar(st)));
    for (const st of on) {
      const spots = clustered(st) ? st.far?.points : known.get(idOf(st))?.spots;
      if (st.places !== spots?.length) st.places = spots?.length;
    }
    const next = JSON.stringify([far.map((st) => [st.layer.id, known.get(idOf(st)).at]), areas.map((st) => st.layer.id), icons.hasGlyphs()]);
    if (next === drawn) return;
    drawn = next;
    rebuild(far, areas);
    for (const id of [...told]) if (!on.some((st) => st.layer.id === id)) told.delete(id);
    const fresh = [...new Set([...far, ...areas.filter((st) => away(st))])].filter((st) => !told.has(st.layer.id));
    for (const st of fresh) told.add(st.layer.id);
    if (fresh.length === 1) {
      const name = fresh[0].layer.name;
      say(far.includes(fresh[0]) ? tf("Marked on the globe: the places of {layer}. Pick one to go there.", { layer: name })
        : tf("Outlined on the globe: {layer}. Press Show me to go there.", { layer: name }));
    }
  }

  function rebuild(far, areas) {
    icon.removeAll();
    words.replaceChildren();
    marks = mergeMarks(far.map((st) => ({ st, spots: known.get(idOf(st)).spots }))).map((mark) => ({ ...mark, go: () => goTo(mark.owners, mark) }));
    // One area, one outline and one name, though several layers may cover it (Norway has nine).
    const places = new Map();
    for (const st of areas) {
      const { area } = known.get(idOf(st));
      const held = places.get(area.name);
      if (held) held.owners.push(st);
      else places.set(area.name, { ...area, text: area.name, area: true, owners: [st], go: () => goToArea(area) });
    }
    for (const name of [...outlines.keys()]) if (!places.has(name)) { scene.primitives.remove(outlines.get(name)); outlines.delete(name); }
    const color = Cesium.Color.fromCssColorString(ACCENT);
    for (const [name, place] of places) {
      if (!outlines.has(name)) {
        outlines.set(name, scene.primitives.add(surfaceLines(place.lines.map((line) => ({
          positions: Cesium.Cartesian3.fromDegreesArray(line.flat()), width: 2.2, color, id: { kind: "whereabouts", go: place.go },
        })))));
      }
      place.outline = outlines.get(name);
      marks.unshift(place);
    }
    for (const mark of marks) {
      const [st] = mark.owners, id = { kind: "whereabouts", go: mark.go };
      mark.position = Cesium.Cartesian3.fromDegrees(mark.lon, mark.lat, 0);
      const image = icons.glyph(st.layer.glyph ?? layers.glyphOf(st.layer.id) ?? "pin", mark.area ? ACCENT : st.layer.color || ACCENT, MARK);
      mark.icon = icon.add({ position: mark.position, image, width: image.width / 2, height: image.height / 2, id, disableDepthTestDistance: Infinity });
      mark.node = Object.assign(document.createElement("div"), { className: `globe-label ${mark.area ? "is-area" : "is-spot"}`, textContent: mark.text });
      mark.wide = Math.ceil(measure.measureText(mark.text).width * (mark.area ? 13 / 12 : 1));
      words.append(mark.node);
    }
    dirty = true;
    if (!marks.length) { boxesNow = []; earth.markBoxes = []; earth.labels?.refresh(); }
    scene.requestRender();
  }

  /** How many pixels wide something of `metres` looks from here. */
  function pixels(position, metres) {
    const distance = Math.max(1, Cesium.Cartesian3.distance(viewer.camera.positionWC, position));
    return metres / ((distance * 2 * Math.tan((viewer.camera.frustum.fovy ?? 1) / 2)) / scene.canvas.clientHeight);
  }

  // Marks on the far side of the globe hide, and names move aside so that none covers another.
  function arrange() {
    occluder.cameraPosition = viewer.camera.positionWC;
    const { clientWidth: width, clientHeight: height } = scene.canvas;
    const boxes = [], owners = [], used = [];
    for (const mark of marks) {
      const size = mark.area ? pixels(mark.position, mark.width) : 0;
      // Inside the area its outline is only a line somewhere behind the window.
      if (mark.outline) mark.outline.show = size > 12 && size < width * 3;
      const point = occluder.isPointVisible(mark.position) ? Cesium.SceneTransforms.worldToWindowCoordinates(scene, mark.position, at) : null;
      const here = Boolean(point && point.x > 0 && point.y > 0 && point.x < width && point.y < height);
      mark.icon.show = here && (!mark.area || size < 24);
      mark.named = false;
      if (!here || (mark.area && size > width * 0.7)) continue;
      boxes.push({ x: point.x, y: point.y, radius: mark.icon.show ? MARK / 2 + 1 : 0, width: mark.wide + 6, height: 17 });
      owners.push(mark);
    }
    placeLabels(boxes).forEach((spot, index) => {
      const mark = owners[index], { x, y } = boxes[index], half = MARK / 2;
      if (mark.icon.show) used.push([x - half, y - half, x + half, y + half, mark]);
      if (!spot) return;
      const [h, v] = spot, gap = mark.icon.show ? half + 5 : 0, tall = 15;
      // Whole pixels, or the text is resampled and looks soft.
      const left = Math.round(h > 0 ? x + gap : h < 0 ? x - gap - mark.wide : x - mark.wide / 2);
      const top = Math.round(v > 0 ? y + gap : v < 0 ? y - gap - tall : y - tall / 2);
      mark.node.style.transform = `translate(${left}px, ${top}px)`;
      mark.named = true;
      used.push([left - 3, top - 2, left + mark.wide + 3, top + tall + 2, mark]);
    });
    for (const mark of marks) mark.node.classList.toggle("is-on", mark.named);
    boxesNow = used;
    earth.markBoxes = used; // the globe's own place names keep clear of these (labels.js)
    earth.labels?.refresh();
  }

  scene.preRender.addEventListener(() => {
    if (!marks.length) return;
    if (!dirty && Cesium.Matrix4.equalsEpsilon(viewer.camera.viewMatrix, seen, 1e-9)) return;
    dirty = false;
    Cesium.Matrix4.clone(viewer.camera.viewMatrix, seen);
    arrange();
  });

  // --- Going there -----------------------------------------------------------------------------------
  function goTo(owners, { lat, lon }) {
    const zoom = Math.max(...owners.map((st) => st.layer.min_zoom));
    void earth.flyTo({ lat, lon, range: heightFor(zoom) / Math.sin(Math.PI / 3), pitch: -60, duration: 2 });
  }

  function goToArea({ box }) {
    const [west, south, east, north] = box, pad = Math.max(0.004, (north - south) * 0.08);
    earth.leaveStreetView?.();
    viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(Math.max(-180, west - pad), Math.max(-85, south - pad),
      Math.min(180, east + pad), Math.min(85, north + pad)), duration: 2 });
  }

  /** Whether a layer that is on has nothing to show in this view, though it does elsewhere. */
  function away(st) {
    if (clustered(st)) return Boolean(st.far?.points && st.status === "zoom");
    const held = known.get(idOf(st));
    if (!held) return false;
    if (held.spots?.length && tooFar(st)) return true;
    if (!held.area || st.layer.mode !== "tiles") return false;
    const position = Cesium.Cartesian3.fromDegrees(held.area.lon, held.area.lat);
    if (pixels(position, held.area.width) < 90) return true;
    const here = earth.center(), [west, south, east, north] = held.area.box;
    const inside = here.lon >= west && here.lon <= east && here.lat >= south && here.lat <= north;
    return !inside && !earth.sees(held.area);
  }

  function show(id) {
    const st = active().find((one) => one.layer.id === id);
    if (st && clustered(st) && st.far?.points) {
      const spots = st.far.points.map(({ geometry: { coordinates: [lon, lat] } }) => ({ lat, lon }));
      goTo([st], nearestSpot(spots, earth.center()));
      return true;
    }
    const held = st && known.get(idOf(st));
    if (!held) return false;
    if (held.spots?.length) { goTo([st], nearestSpot(held.spots, earth.center())); return true; }
    if (held.area) { goToArea(held.area); return true; }
    return false;
  }

  let looking = 0;
  const look = () => { clearTimeout(looking); looking = setTimeout(() => {
    const before = states();
    update();
    if (states() !== before || before !== lastStates) { lastStates = states(); layers.changed(); }
  }, 120); };
  // The lists show a "Show me" button for what is out of view, so they are told when that changes.
  const states = () => layers.active().map((st) => (away(st) ? "1" : "0")).join("");
  let lastStates = "";
  viewer.camera.moveEnd.addEventListener(look);
  earth.zoomSettled?.addEventListener(look);
  layers.onChange(update);
  layers.away = (id) => { const st = layers.state(id); return Boolean(st?.selected && away(st)); };
  layers.showMe = show;

  /** The mark whose name is at a point of the window, so a name can be pressed as well as its symbol. */
  function markAt({ x, y }) {
    const hit = boxesNow.find(([left, top, right, bottom]) => x >= left && x <= right && y >= top && y <= bottom);
    return hit ? { kind: "whereabouts", go: hit[4].go } : null;
  }

  return { update, show, markAt, away: layers.away, get marks() { return marks; } };
}
