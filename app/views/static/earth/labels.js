// Place names over the globe as real text, like a web map: countries and seas from orbit, then regions,
// cities, towns and neighbourhoods closer in. Names baked into picture tiles blur when a tilted 3D view
// stretches them and when the globe renders below the screen's pixel density; HTML text is drawn by the
// browser at full sharpness whatever the globe's render scale.
//
// The names are Overture Maps' divisions (served and cached by /api/v1/labels). Each update picks the tiles
// under a few points of the screen, at a zoom set by how far each point is from the camera, so a tilted view
// gets detail near the camera and only big names towards the horizon. Labels are placed most important
// first and skipped where they would overlap one already placed. Work happens only when the camera or the
// set of names changes, and at most MAX_SHOWN names are on screen.
import { Cesium } from "./scene.js";
import { getJSON } from "./net.js";
import { currentLocale, onLocaleChange } from "./i18n.js";

const MAX_SHOWN = 60;
const LEFT_EDGE = 76; // the tool rail: names never slide under it
const NEAR_BIAS = 160; // rank given up per doubling of distance, so a tilted view labels the ground in front
const PER_TILE = 60; // each tile's best names compete; a global cut would starve the tiles near the camera
const MAX_CANDIDATES = 900;
const MAX_TILES = 24;
const TILE_MS = 250; // the shortest gap between tile choices while the camera moves
const PAD = 8; // px kept clear around each name
const KIND_RANK = { country: 900, dependency: 760, region: 700, locality: 400, borough: 300, localadmin: 260,
  macrocounty: 240, county: 220, macrohood: 160, neighborhood: 120, microhood: 80 };
const UPPER = new Set(["country", "dependency", "region", "macrocounty"]);
const ATTRIBUTION = "Place names: © OpenStreetMap contributors, Overture Maps Foundation";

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
  const screen = new Cesium.Cartesian2(), probe = new Cesium.Cartesian2(), lastView = new Cesium.Matrix4();
  const layer = document.createElement("div");
  layer.className = "globe-labels";
  layer.setAttribute("aria-hidden", "true"); // names are decoration here; search and the assistant read places
  document.body.append(layer);
  document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: new URL("./labels.css", import.meta.url).href }));

  const measure = document.createElement("canvas").getContext("2d");
  const tiles = new Map(); // "z/x/y" -> labels | "loading" | { failedAt }
  let wanted = [];
  let candidates = [];
  let dirty = true;
  let lastTiles = 0;
  let credited = false;
  let shown = true;
  let size = [0, 0];

  const visible = () => earth.placeNamesVisible ?? earth.placeNames ?? true;
  // Names follow the interface language (Germany, Allemagne, Alemania), falling back to the local name.
  let language = (currentLocale() || "en").split("-")[0].toLowerCase();
  onLocaleChange?.(() => {
    language = (currentLocale() || "en").split("-")[0].toLowerCase();
    tiles.clear();
    for (const c of candidates) c.node?.remove();
    candidates = [];
    wanted = [];
    chooseTiles();
  });

  function chooseTiles() {
    lastTiles = performance.now();
    const canvas = scene.canvas;
    const keys = new Set();
    for (const fy of [0.12, 0.3, 0.5, 0.7, 0.92]) {
      for (const fx of [0.06, 0.28, 0.5, 0.72, 0.94]) {
        probe.x = canvas.clientWidth * fx;
        probe.y = canvas.clientHeight * fy;
        const point = viewer.camera.pickEllipsoid(probe, ellipsoid);
        if (!point) continue;
        const where = ellipsoid.cartesianToCartographic(point);
        const z = zoomFor(Cesium.Cartesian3.distance(viewer.camera.positionWC, point));
        const [x, y] = tileOf(Cesium.Math.toDegrees(where.longitude), Cesium.Math.toDegrees(where.latitude), z);
        keys.add(`${z}/${x}/${y}`);
        if (keys.size >= MAX_TILES) break;
      }
    }
    if (!keys.size) keys.add("0/0/0");
    const next = [...keys];
    if (next.join() !== wanted.join()) {
      wanted = next;
      for (const key of wanted) load(key);
      rebuild();
    }
  }

  async function load(key) {
    const known = tiles.get(key);
    if (known === "loading" || Array.isArray(known) || (known?.failedAt && performance.now() - known.failedAt < 60000)) return;
    tiles.set(key, "loading");
    try {
      const rows = await getJSON(`/api/v1/labels/${key}?lang=${encodeURIComponent(language)}`);
      tiles.set(key, Array.isArray(rows) ? rows : []);
      if (!credited) {
        credited = true;
        viewer.creditDisplay?.addStaticCredit?.(new Cesium.Credit(ATTRIBUTION));
      }
    } catch {
      tiles.set(key, { failedAt: performance.now() }); // tried again after a minute; the globe works without names
    }
    if (tiles.size > 300) {
      for (const old of tiles.keys()) { if (!wanted.includes(old)) { tiles.delete(old); break; } }
    }
    if (wanted.includes(key)) rebuild();
  }

  // The candidates: every wanted tile's names, the same place met at two zooms once, best first.
  function rebuild() {
    const seen = new Map();
    for (const key of wanted) {
      const rows = tiles.get(key);
      if (!Array.isArray(rows)) continue;
      for (const [lon, lat, name, kind, prominence] of rows.slice(0, PER_TILE)) {
        const id = `${name}|${Math.round(lat * 4)}|${Math.round(lon * 4)}`;
        const rank = rankOf(kind, prominence);
        if ((seen.get(id)?.rank ?? -1) >= rank) continue;
        seen.set(id, { id, lon, lat, name, kind, prominence, rank });
      }
    }
    const old = new Map(candidates.map((c) => [c.id, c]));
    candidates = [...seen.values()].sort((a, b) => b.rank - a.rank).slice(0, MAX_CANDIDATES)
      .map((c) => old.get(c.id) ?? c);
    const keep = new Set(candidates.map((c) => c.id));
    for (const [id, c] of old) if (!keep.has(id)) c.node?.remove();
    // Measure new names on a canvas (no page layout); a page element is made only once a name is shown.
    for (const c of candidates) {
      if (c.position) continue;
      c.size = sizeOf(c.kind, c.prominence);
      c.text = UPPER.has(c.kind) ? c.name.toUpperCase() : c.name;
      const { font, spacing } = fontOf(c.kind, c.size);
      measure.font = font;
      const metrics = measure.measureText(c.text);
      c.w = Math.ceil(metrics.width + spacing * c.text.length);
      c.h = Math.ceil(parseFloat(font.split(" ")[1]) * 1.15);
      c.position = Cesium.Cartesian3.fromDegrees(c.lon, c.lat, 0);
    }
    dirty = true;
    scene.requestRender();
  }

  function place() {
    const width = scene.canvas.clientWidth, height = scene.canvas.clientHeight;
    const eye = viewer.camera.positionWC;
    occluder.cameraPosition = eye;
    // Order this view's names by rank, less for each doubling of distance beyond the nearest: in a tilted
    // view the far towns would otherwise take every slot and leave the ground in front unlabelled.
    let nearest = Infinity;
    for (const c of candidates) {
      c.seen = occluder.isPointVisible(c.position);
      if (!c.seen) continue;
      c.distance = Cesium.Cartesian3.distance(eye, c.position);
      if (c.distance < nearest) nearest = c.distance;
    }
    for (const c of candidates) if (c.seen) c.score = c.rank - NEAR_BIAS * Math.log2(c.distance / nearest);
    const order = candidates.filter((c) => c.seen).sort((a, b) => b.score - a.score);
    for (const c of candidates) if (!c.seen && c.on) { c.node.classList.remove("is-on"); c.on = false; }
    const boxes = [];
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
      if (boxes.length < MAX_SHOWN) {
        const p = Cesium.SceneTransforms.worldToWindowCoordinates(scene, c.position, screen);
        if (p) {
          // Whole pixels: text at a fractional offset is resampled and looks soft.
          const left = Math.round(p.x - c.w / 2), top = Math.round(p.y - c.h / 2);
          const box = [left - PAD, top - PAD, left + c.w + PAD, top + c.h + PAD];
          if (box[0] > LEFT_EDGE && box[1] > 44 && box[2] < width && box[3] < height - 24 && fitsGlobe(box)
              && !boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) {
            boxes.push(box);
            on = true;
            if (!c.node) {
              c.node = document.createElement("div");
              c.node.className = `globe-label is-${c.kind} is-${c.size}`;
              c.node.textContent = c.text;
              layer.append(c.node);
            }
            if (left !== c.left || top !== c.top) {
              c.node.style.transform = `translate(${left}px, ${top}px)`;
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
  // The last tile choice while moving may be up to TILE_MS old: choose again where the camera stops.
  const refreshView = () => { if (visible()) { chooseTiles(); scene.requestRender(); } };
  viewer.camera.moveEnd.addEventListener(refreshView);
  earth.zoomSettled.addEventListener(refreshView);

  return {
    get ready() { return !visible() || wanted.some((key) => tiles.has(key) && tiles.get(key) !== "loading"); },
    get count() { return candidates.filter((c) => c.on).length; },
    shownNames: () => candidates.filter((c) => c.on).map((c) => c.name),
    refresh: () => { dirty = true; scene.requestRender(); },
  };
}
