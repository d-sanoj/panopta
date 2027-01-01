// Place names over the globe as real text, like a web map: countries and seas from orbit, then regions,
// cities, towns and neighbourhoods closer in. Names baked into picture tiles blur when a tilted 3D view
// stretches them and when the globe renders below the screen's pixel density; HTML text is drawn by the
// browser at full sharpness whatever the globe's render scale.
//
// Overture provides the broad place hierarchy. Nearby OpenFreeMap tiles add neighbourhoods
// and street details from OpenStreetMap. Each update picks the tiles
// under a few points of the screen, at a zoom set by how far each point is from the camera, so a tilted view
// gets detail near the camera and only big names towards the horizon. Labels are placed most important
// first and skipped where they would overlap one already placed. Work happens only when the camera or the
// set of names changes, and at most MAX_SHOWN names are on screen.
import { Cesium } from "./scene.js";
import { getJSON } from "./net.js";
import { streetLabelRows } from "./street-map.js";
import { currentLocale, onLocaleChange } from "./i18n.js";

const MAX_SHOWN = 92;
const LEFT_EDGE = 76; // the tool rail: names never slide under it
const NEAR_BIAS = 160; // rank given up per doubling of distance, so a tilted view labels the ground in front
const PER_TILE = 60; // each tile's best names compete; a global cut would starve the tiles near the camera
const MAX_CANDIDATES = 900;
const MAX_TILES = 24;
const MAX_LOCAL_TILES = 9;
const MAX_STREETS = 34;
const MAX_ADDRESSES = 20;
const REACH = { street: 12000, facility: 5200, poi: 1700, address: 360, park: 22000, water: 28000, airport: 35000 };
const VIEW_SAMPLES = [0.5, 0.3, 0.7, 0.1, 0.9];
const TILE_MS = 250; // the shortest gap between tile choices while the camera moves
const PAD = 8; // px kept clear around each name
const KIND_RANK = { country: 900, dependency: 760, region: 700, locality: 400, borough: 300, localadmin: 260,
  macrocounty: 240, county: 220, macrohood: 160, neighborhood: 120, microhood: 80, street: 55,
  water: 72, park: 68, airport: 100, facility: 42, poi: 23, address: 5 };
const UPPER = new Set(["country", "dependency", "region", "macrocounty"]);
const ATTRIBUTION = "Map labels: © OpenStreetMap contributors, OpenFreeMap, Overture Maps Foundation";

/** The map tile (x, y) holding lon/lat at zoom z (Web Mercator, as the label tiles are cut). */
export function tileOf(lon, lat, z) {
  const n = 2 ** z;
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180;
  const x = Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
  const y = Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(clamped) + 1 / Math.cos(clamped)) / Math.PI) / 2) * n)));
  return [x, y];
}

/** The label zoom for ground `meters` from the camera: about two tiles across the view there. */
export function zoomFor(meters) {
  return Math.max(0, Math.min(12, Math.round(Math.log2(4e7 / (1.3 * Math.max(1, meters))))));
}

/** How strongly a name claims space: big kinds first, then Overture's prominence (0-100). */
export function rankOf(kind, prominence) {
  return (KIND_RANK[kind] ?? 0) + (kind === "locality" ? 3 * (prominence || 0) : prominence || 0);
}

/** The label's text size class: big cities read larger, small places smaller. */
export function sizeOf(kind, prominence) {
  if (kind === "country") return "xl";
  if (kind === "locality") return prominence >= 80 ? "xl" : prominence >= 55 ? "l" : prominence >= 25 ? "m" : "s";
  if (kind === "region" || kind === "dependency" || kind === "borough") return "m";
  return "s";
}

// The CSS font of each label class (labels.css), for measuring text without the page.
const FAMILY = 'Inter, "SF Pro Text", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
export function fontOf(kind, size) {
  if (kind === "address") return { font: `500 9px ${FAMILY}`, spacing: 0 };
  if (kind === "water") return { font: `italic 500 11px ${FAMILY}`, spacing: 0 };
  if (kind in REACH) return { font: `500 11px ${FAMILY}`, spacing: 0 };
  if (kind === "country") return { font: `600 13px ${FAMILY}`, spacing: 0.14 * 13 };
  if (kind === "region" || kind === "dependency" || kind === "macrocounty") return { font: `600 11px ${FAMILY}`, spacing: 0.12 * 11 };
  if (kind === "macrohood" || kind === "neighborhood" || kind === "microhood") return { font: `500 11px ${FAMILY}`, spacing: 0.04 * 11 };
  const px = { xl: 15, l: 14, m: 13, s: 11.5 }[size] ?? 12;
  return { font: `${px >= 14 ? 600 : 500} ${px}px ${FAMILY}`, spacing: 0 };
}

export function createLabels(earth) {
  const { viewer, scene } = earth;
  const ellipsoid = Cesium.Ellipsoid.WGS84;
  const occluder = new Cesium.EllipsoidalOccluder(ellipsoid, viewer.camera.positionWC);
  const screen = new Cesium.Cartesian2(), roadStart = new Cesium.Cartesian2(), roadEnd = new Cesium.Cartesian2(), probe = new Cesium.Cartesian2(), lastView = new Cesium.Matrix4();
  const layer = document.createElement("div");
  layer.className = "globe-labels";
  layer.setAttribute("aria-hidden", "true"); // names are decoration here; search and a connected app read places
  document.body.append(layer);
  document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: new URL("./labels.css", import.meta.url).href }));

  const measure = document.createElement("canvas").getContext("2d");
  const broadTiles = new Map();
  const detailTiles = new Map();
  const cacheOf = (key) => key.startsWith("osm/") ? detailTiles : broadTiles;
  let wanted = [];
  let candidates = [];
  let dirty = true;
  let lastTiles = 0;
  let credited = false;
  let shown = true;
  let size = [0, 0];
  const elevations = new Map();
  const cartographic = new Cesium.Cartographic();
  const ray = new Cesium.Ray();

  const visible = () => earth.placeNamesVisible ?? earth.placeNames ?? true;
  // Names follow the interface language (Germany, Allemagne, Alemania), falling back to the local name.
  let language = (currentLocale() || "en").split("-")[0].toLowerCase();
  onLocaleChange?.(() => {
    language = (currentLocale() || "en").split("-")[0].toLowerCase();
    broadTiles.clear();
    detailTiles.clear();
    for (const c of candidates) c.node?.remove();
    candidates = [];
    wanted = [];
    chooseTiles();
  });

  function chooseTiles() {
    lastTiles = performance.now();
    const canvas = scene.canvas;
    const keys = new Set();
    const local = new Set();
    const camera = viewer.camera;
    const localView = camera.positionCartographic.height < 8000;
    for (const fy of VIEW_SAMPLES) {
      for (const fx of VIEW_SAMPLES) {
        probe.x = canvas.clientWidth * fx;
        probe.y = canvas.clientHeight * fy;
        const point = (localView && scene.globe.pick(camera.getPickRay(probe, ray), scene))
          || camera.pickEllipsoid(probe, ellipsoid);
        if (!point) continue;
        const where = ellipsoid.cartesianToCartographic(point);
        const distance = Cesium.Cartesian3.distance(viewer.camera.positionWC, point);
        const lon = Cesium.Math.toDegrees(where.longitude), lat = Cesium.Math.toDegrees(where.latitude);
        const z = zoomFor(distance);
        const [x, y] = tileOf(lon, lat, z);
        if (keys.size < MAX_TILES) keys.add(`${z}/${x}/${y}`);
        if (distance < 35000 && local.size < MAX_LOCAL_TILES) {
          const detail = distance < 7600 ? 14 : distance < 14000 ? 13 : 12;
          const [sx, sy] = tileOf(lon, lat, detail);
          local.add(`osm/${detail}/${sx}/${sy}`);
        }
      }
    }
    if (!keys.size) keys.add("0/0/0");
    const next = [...keys, ...local];
    if (next.join() !== wanted.join()) {
      wanted = next;
      for (const key of wanted) load(key);
      rebuild();
    }
  }

  async function load(key) {
    const tiles = cacheOf(key);
    const known = tiles.get(key);
    if (Array.isArray(known)) {
      tiles.delete(key);
      tiles.set(key, known);
      return;
    }
    if (known === "loading" || (known?.failedAt && performance.now() - known.failedAt < 60000)) return;
    tiles.set(key, "loading");
    const lang = language;
    try {
      let rows;
      if (key.startsWith("osm/")) {
        const [z, x, y] = key.slice(4).split("/").map(Number);
        rows = await streetLabelRows(earth.config.street_tiles_url, { z, x, y }, lang);
      } else {
        rows = await getJSON(`/api/v1/labels/${key}?lang=${encodeURIComponent(lang)}`);
      }
      if (language !== lang) return;
      tiles.set(key, Array.isArray(rows) ? rows : []);
      if (!credited) {
        credited = true;
        viewer.creditDisplay?.addStaticCredit?.(new Cesium.Credit(ATTRIBUTION));
      }
    } catch {
      if (language !== lang) return;
      tiles.set(key, { failedAt: performance.now() }); // tried again after a minute; the globe works without names
    }
    if (tiles.size > (tiles === detailTiles ? 32 : 200)) {
      for (const old of tiles.keys()) { if (!wanted.includes(old)) { tiles.delete(old); break; } }
    }
    if (wanted.includes(key)) rebuild();
  }

  // The candidates: every wanted tile's names, the same place met at two zooms once, best first.
  function rebuild() {
    const seen = new Map();
    const streets = new Map();
    for (const key of wanted) {
      const rows = cacheOf(key).get(key);
      if (!Array.isArray(rows)) continue;
      for (const [lon, lat, name, kind, prominence, ax, ay, bx, by] of key.startsWith("osm/") ? rows : rows.slice(0, PER_TILE)) {
        if (kind === "street") {
          const id = `${key}|${name}|${lon}|${lat}`;
          streets.set(id, { id, lon, lat, name, kind, prominence, rank: rankOf(kind, prominence), ends: [ax, ay, bx, by] });
          continue;
        }
        const grid = kind === "address" ? 20000 : kind in REACH ? 350 : 4;
        const id = `${name}|${Math.round(lat * grid)}|${Math.round(lon * grid)}`;
        const rank = rankOf(kind, prominence);
        if ((seen.get(id)?.rank ?? -1) >= rank) continue;
        seen.set(id, { id, lon, lat, name, kind, prominence, rank });
      }
    }
    const old = new Map(candidates.map((c) => [c.id, c]));
    const names = [...seen.values()];
    candidates = names.filter(c => !(c.kind in REACH)).sort((a, b) => b.rank - a.rank).slice(0, MAX_CANDIDATES)
      .concat(names.filter(c => c.kind in REACH), [...streets.values()]).map((c) => old.get(c.id) ?? c);
    const keep = new Set(candidates.map((c) => c.id));
    for (const [id, c] of old) if (!keep.has(id)) c.node?.remove();
    for (const c of candidates) {
      if (c.position) continue;
      c.position = Cesium.Cartesian3.fromDegrees(c.lon, c.lat, 0);
      if (c.ends) {
        const [ax, ay, bx, by] = c.ends;
        c.start = Cesium.Cartesian3.fromDegrees(ax, ay, 0);
        c.end = Cesium.Cartesian3.fromDegrees(bx, by, 0);
      }
    }
    dirty = true;
    scene.requestRender();
  }

  // Labels in the close view use the loaded surface. Share elevation samples between nearby anchors.
  function heightAt(lon, lat) {
    const key = `${Math.round(lon * 550)}|${Math.round(lat * 550)}`;
    if (!elevations.has(key)) {
      if (elevations.size >= 1536) elevations.delete(elevations.keys().next().value);
      elevations.set(key, scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat, 0, cartographic)) ?? 0);
    }
    return elevations.get(key);
  }

  function lift(c) {
    const height = heightAt(c.lon, c.lat);
    if (height === (c.height ?? 0)) return;
    Cesium.Cartesian3.fromDegrees(c.lon, c.lat, height, ellipsoid, c.position);
    if (c.ends) {
      const [ax, ay, bx, by] = c.ends;
      Cesium.Cartesian3.fromDegrees(ax, ay, height, ellipsoid, c.start);
      Cesium.Cartesian3.fromDegrees(bx, by, height, ellipsoid, c.end);
    }
    c.height = height;
  }

  // Measure only labels whose anchors fit the view, without causing page layout.
  function measureLabel(c) {
    if (c.w) return;
    c.size = sizeOf(c.kind, c.prominence);
    c.text = UPPER.has(c.kind) ? c.name.toUpperCase() : c.name;
    const { font, spacing } = fontOf(c.kind, c.size);
    measure.font = font;
    c.w = Math.ceil(measure.measureText(c.text).width + spacing * c.text.length);
    c.h = Math.ceil(parseFloat(font.match(/(\d+(?:\.\d+)?)px/)[1]) * 1.15);
  }

  let placedBoxes = [];
  function place() {
    const width = scene.canvas.clientWidth, height = scene.canvas.clientHeight;
    const eye = viewer.camera.positionWC;
    occluder.cameraPosition = eye;
    // Order this view's names by rank, less for each doubling of distance beyond the nearest: in a tilted
    // view the far towns would otherwise take every slot and leave the ground in front unlabelled.
    let nearest = Infinity;
    const close = viewer.camera.positionCartographic.height < 8000;
    for (const c of candidates) {
      let distance = Cesium.Cartesian3.distance(eye, c.position);
      const reach = REACH[c.kind] ?? Infinity;
      if (close && distance < Math.min(reach + 1700, 4200)) {
        lift(c);
        distance = Cesium.Cartesian3.distance(eye, c.position);
      }
      c.seen = distance < reach && occluder.isPointVisible(c.position);
      if (!c.seen) continue;
      c.distance = distance;
      if (distance < nearest) nearest = distance;
    }
    for (const c of candidates) if (c.seen) c.score = c.rank - NEAR_BIAS * Math.log2(c.distance / nearest);
    const order = candidates.filter((c) => c.seen).sort((a, b) => b.score - a.score);
    for (const c of candidates) if (!c.seen && c.on) { c.node.classList.remove("is-on"); c.on = false; }
    const boxes = [];
    const numbers = [...(earth.bubbleNumbers ?? []), ...(earth.markBoxes ?? []), ...(earth.drawnPanels ?? [])]; // counts on cluster bubbles, a layer's marked places and the bars and cards of a drawing; a name across one makes both unreadable
    placedBoxes = boxes;
    const namedStreets = new Set();
    const namedFeatures = new Map();
    let addresses = 0;
    const pad = close ? 4 : PAD;
    // Keep every street-map label's box on the globe disc if the horizon is
    // visible. Testing the anchor alone lets long names hang out into space.
    const horizon = earth.streetView && viewer.camera.positionCartographic.height > 250000;
    const fitsGlobe = box => {
      if (!horizon) return true;
      for (const x of [box[0], box[2]]) for (const y of [box[1], box[3]]) {
        probe.x = x; probe.y = y;
        if (!viewer.camera.pickEllipsoid(probe, ellipsoid)) return false;
      }
      return true;
    };
    for (const c of order) {
      let on = false;
      if (boxes.length < MAX_SHOWN && (!c.start || (namedStreets.size < MAX_STREETS && !namedStreets.has(c.name)))
          && (c.kind !== "address" || addresses < MAX_ADDRESSES)) {
        const p = Cesium.SceneTransforms.worldToWindowCoordinates(scene, c.position, screen);
        if (p && p.x > LEFT_EDGE && p.x < width && p.y > 44 && p.y < height - 24) {
          measureLabel(c);
          // Whole pixels: text at a fractional offset is resampled and looks soft.
          const left = Math.round(p.x - c.w / 2), top = Math.round(p.y - c.h / 2);
          let angle = 0, halfWidth = c.w / 2, halfHeight = c.h / 2;
          let fitsStreet = true;
          if (c.start) {
            const a = Cesium.SceneTransforms.worldToWindowCoordinates(scene, c.start, roadStart);
            const b = Cesium.SceneTransforms.worldToWindowCoordinates(scene, c.end, roadEnd);
            const dx = b && a ? b.x - a.x : 0, dy = b && a ? b.y - a.y : 0;
            fitsStreet = Math.hypot(dx, dy) >= c.w + pad;
            angle = dx >= 0 ? Math.atan2(dy, dx) : Math.atan2(-dy, -dx);
            const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
            halfWidth = (c.w * cos + c.h * sin) / 2;
            halfHeight = (c.h * cos + c.w * sin) / 2;
          }
          const cx = left + c.w / 2, cy = top + c.h / 2;
          const name = c.kind === "water" ? c.name.toLowerCase().replace(/^river /, "") : c.name.toLowerCase();
          const nearbyNames = namedFeatures.get(name);
          const repeat = nearbyNames?.some(([x, y]) => c.kind === "water" || (cx - x) ** 2 + (cy - y) ** 2 < 110 ** 2);
          const box = [cx - halfWidth - pad, cy - halfHeight - pad, cx + halfWidth + pad, cy + halfHeight + pad];
          if (!repeat && fitsStreet && box[0] > LEFT_EDGE && box[1] > 44 && box[2] < width && box[3] < height - 24 && fitsGlobe(box)
              && !numbers.some((b) => box[0] + pad < b[2] && box[2] - pad > b[0] && box[1] + pad < b[3] && box[3] - pad > b[1])
              && !boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) {
            boxes.push(box);
            if (nearbyNames) nearbyNames.push([cx, cy]);
            else namedFeatures.set(name, [[cx, cy]]);
            if (c.start) namedStreets.add(c.name);
            if (c.kind === "address") addresses++;
            on = true;
            if (!c.node) {
              c.node = document.createElement("div");
              c.node.className = `globe-label is-${c.kind} is-${c.size}`;
              c.node.textContent = c.text;
              layer.append(c.node);
            }
            if (left !== c.left || top !== c.top || angle !== c.angle) {
              c.node.style.transform = `translate(${left}px, ${top}px)${angle ? ` rotate(${angle}rad)` : ""}`;
              c.angle = angle;
              c.left = left;
              c.top = top;
            }
          }
        }
      }
      if (on !== Boolean(c.on) && c.node) {
        c.node.classList.toggle("is-on", on);
        c.on = on;
      }
    }
  }

  scene.postRender.addEventListener(() => {
    const show = visible();
    if (show !== shown) {
      shown = show;
      layer.hidden = !show;
      dirty = true;
    }
    if (!show) return;
    const moved = !Cesium.Matrix4.equalsEpsilon(viewer.camera.viewMatrix, lastView, 1e-9)
      || scene.canvas.clientWidth !== size[0] || scene.canvas.clientHeight !== size[1];
    if (moved) {
      Cesium.Matrix4.clone(viewer.camera.viewMatrix, lastView);
      size = [scene.canvas.clientWidth, scene.canvas.clientHeight];
      if (performance.now() - lastTiles > TILE_MS) chooseTiles();
    }
    if (moved || dirty) {
      dirty = false;
      place();
    }
  });
  scene.globe.tileLoadProgressEvent.addEventListener((remaining) => {
    if (remaining === 0 && visible() && viewer.camera.positionCartographic.height < 8000) {
      if (performance.now() - lastTiles > TILE_MS) chooseTiles();
      elevations.clear();
      dirty = true;
      scene.requestRender();
    }
  });
  // The last tile choice while moving may be up to TILE_MS old: choose again where the camera stops.
  const refreshView = () => { if (visible()) { chooseTiles(); scene.requestRender(); } };
  viewer.camera.moveEnd.addEventListener(refreshView);
  earth.zoomSettled.addEventListener(refreshView);
  document.addEventListener("earth:labels", refreshView);

  return {
    container: layer,
    get boxes() { return placedBoxes; },
    get ready() { return !visible() || wanted.some((key) => tiles.has(key) && tiles.get(key) !== "loading"); },
    get count() { return candidates.filter((c) => c.on).length; },
    shownNames: () => candidates.filter((c) => c.on).map((c) => c.name),
    refresh: () => { dirty = true; scene.requestRender(); },
  };
}
