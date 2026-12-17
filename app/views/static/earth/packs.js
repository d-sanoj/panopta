// Scene data packs: GeoJSON, PNG and media shipped with a Director scene. A scene declares its
// packs and each shot names the packs it shows; moving to a shot loads those and releases the rest.
// Every file is size- and SHA-256-checked before it is drawn, and a pack can only come from the
// server's pack folder (by manifest, never a free URL) or be written inline in the scene file.
// Adapted from MIT-licensed data packs (THIRD_PARTY_NOTICES.md); the bundled pack is Panopta's own.

import { TO_HORIZON } from "./farside.js";
import { getJSON } from "./net.js";
import { Cesium } from "./scene.js";

export const LIMITS = { packs: 8, bytes: 8 * 1024 * 1024, shotBytes: 32 * 1024 * 1024, features: 2000, positions: 50000, pixels: 4096, loadMs: 15000 };
const FORMATS = { geojson: ["application/geo+json", "application/json"], image: ["image/png"],
  media: ["video/mp4", "video/webm", "audio/mpeg", "audio/ogg", "audio/wav", "audio/webm"] };
const SLUG = /^[a-z0-9][a-z0-9-]{1,63}$/;
const SAFE_PATH = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;

// Problems with one pack declaration, in plain words (the server applies the same rules).
export function checkPack(pack, anchors = []) {
  if (!pack || typeof pack !== "object") return ["A pack must be an object."];
  const problems = [];
  if (!SLUG.test(String(pack.id ?? ""))) problems.push("id must be 2-64 lower-case letters, digits or hyphens.");
  if (pack.version !== 1) problems.push("version must be 1.");
  if (!FORMATS[pack.format]) problems.push("format must be geojson, image or media.");
  const source = pack.source;
  if (!source || !["bundled", "inline"].includes(source.adapter)) problems.push("source.adapter must be bundled or inline.");
  else if (source.adapter === "bundled") {
    if (!SAFE_PATH.test(String(source.path ?? "")) || String(source.path).split("/").includes("..")) problems.push("source.path must be a plain relative file name.");
    if (!SLUG.test(String(source.pack ?? ""))) problems.push("source.pack must name a bundled pack.");
  } else if (pack.format === "geojson" ? source.data?.type !== "FeatureCollection" : !/^data:(image\/png|video\/(mp4|webm)|audio\/(mpeg|ogg|wav|webm));base64,/.test(String(source.data ?? ""))) {
    problems.push("An inline source needs data: a FeatureCollection, or a base64 data: address of a PNG or media file.");
  }
  if (source?.byteLength !== undefined && !(Number.isInteger(source.byteLength) && source.byteLength > 0 && source.byteLength <= LIMITS.bytes)) problems.push("source.byteLength must be a whole number up to 8 MB.");
  if (source?.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(String(source.sha256))) problems.push("source.sha256 must be 64 lower-case hexadecimal characters.");
  const credit = pack.attribution;
  if (!credit?.text || !credit?.license) problems.push("attribution needs text and license.");
  else if (credit.url !== undefined && !/^https:\/\/[^\s/?#]+/.test(String(credit.url))) problems.push("attribution.url must be an https address.");
  const place = pack.placement;
  if (!place || typeof place !== "object") problems.push("placement is required.");
  else if (pack.format === "image") {
    const b = place.bounds;
    if (!(Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) && b[0] >= -180 && b[0] < b[2] && b[2] <= 180 && b[1] >= -90 && b[1] < b[3] && b[3] <= 90)) {
      problems.push("placement.bounds must be [west, south, east, north], increasing, not crossing the date line.");
    }
  } else if (pack.format === "media" && !anchors.some((a) => a.id === place.anchorId)) problems.push("placement.anchorId must name one of the scene's anchors.");
  return problems;
}

// Checks a scene's whole pack list; returns readable problems (empty when every pack is usable).
export function checkScenePacks(packs = [], anchors = [], shots = []) {
  if (!Array.isArray(packs)) return ["packs must be a list."];
  if (packs.length > LIMITS.packs) return [`A scene can declare at most ${LIMITS.packs} packs.`];
  const problems = packs.flatMap((pack) => checkPack(pack, anchors).map((p) => `${pack?.id ?? "?"}: ${p}`));
  const ids = packs.map((p) => p?.id);
  if (new Set(ids).size !== ids.length) problems.push("Pack ids must be unique.");
  for (const shot of shots) for (const id of shot.packIds ?? []) if (!ids.includes(id)) problems.push(`A shot names the pack ${id}, which is not declared.`);
  return problems;
}

async function sha256(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The bytes of a pack, checked against its declared size, hash and type.
export async function readPack(pack, signal) {
  const source = pack.source;
  let bytes, type;
  if (source.adapter === "inline") {
    if (pack.format === "geojson") {
      bytes = new TextEncoder().encode(JSON.stringify(source.data));
      type = "application/geo+json";
    } else {
      const [, mime, data] = /^data:([^;]+);base64,(.*)$/.exec(source.data);
      bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      type = mime;
    }
  } else {
    const response = await fetch(`/api/v1/packs/${encodeURIComponent(source.pack)}/${source.path.split("/").map(encodeURIComponent).join("/")}`,
      { signal, credentials: "omit", redirect: "error", cache: "no-store" });
    if (!response.ok) throw new Error(response.status === 404 ? "That pack file is not on this server." : `The pack file could not be read (${response.status}).`);
    type = (response.headers.get("content-type") ?? "").split(";")[0].trim();
    const length = Number(response.headers.get("content-length"));
    if (length > LIMITS.bytes) throw new Error("A pack file is larger than 8 MB.");
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  if (bytes.byteLength > LIMITS.bytes) throw new Error("A pack file is larger than 8 MB.");
  if (source.byteLength !== undefined && bytes.byteLength !== source.byteLength) throw new Error("A pack file is not the size its scene says.");
  if (source.sha256 && (await sha256(bytes)) !== source.sha256) throw new Error("A pack file does not match its checksum; it may have been changed.");
  if (!FORMATS[pack.format].includes(type)) throw new Error(`A ${pack.format} pack sent a ${type || "file of unknown type"}.`);
  return { bytes, type };
}

// GeoJSON: points, lines and polygons (with holes), capped in size. Properties never pick styles,
// icons or HTML; the title and a few plain fields show in the description.
function geojsonEntities(source, pack, bytes) {
  let data;
  try { data = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error("A GeoJSON pack is not valid JSON."); }
  if (data?.type !== "FeatureCollection" || !Array.isArray(data.features)) throw new Error("A GeoJSON pack must be a FeatureCollection.");
  if (data.features.length > LIMITS.features) throw new Error(`A GeoJSON pack can hold at most ${LIMITS.features} features.`);
  let positions = 0;
  const colour = Cesium.Color.fromCssColorString("#ff7a45");
  const ground = pack.placement?.altitudeReference !== "ellipsoid";
  const at = ([lon, lat, h = 0]) => Cesium.Cartesian3.fromDegrees(lon, lat, ground ? 0 : h);
  const text = (feature) => {
    const p = feature.properties ?? {};
    const rows = Object.entries(p).filter(([k, v]) => k !== "title" && k !== "url" && v !== null && typeof v !== "object").slice(0, 6);
    const div = document.createElement("div");
    for (const [k, v] of rows) { const line = document.createElement("p"); line.textContent = `${k}: ${k.startsWith("Time") && Number.isFinite(v) ? new Date(v).toISOString().replace("T", " ").slice(0, 16) + " UTC" : v}`; div.append(line); }
    return div.innerHTML;
  };
  for (const feature of data.features) {
    const g = feature?.geometry;
    if (!g) continue;
    const name = String(feature.properties?.title ?? pack.title ?? pack.id).slice(0, 120);
    const mag = Number(feature.properties?.Magnitude);
    if (g.type === "Point") {
      positions += 1;
      source.entities.add({ name, description: text(feature), position: at(g.coordinates),
        point: { pixelSize: Number.isFinite(mag) ? Math.max(5, mag * 3) : 8, color: colour.withAlpha(0.85), outlineColor: Cesium.Color.WHITE, outlineWidth: 1,
          heightReference: ground ? Cesium.HeightReference.CLAMP_TO_GROUND : Cesium.HeightReference.NONE, disableDepthTestDistance: TO_HORIZON } });
    } else if (g.type === "LineString") {
      positions += g.coordinates.length;
      source.entities.add({ name, description: text(feature), polyline: { positions: g.coordinates.map(at), width: 3, material: colour, clampToGround: ground } });
    } else if (g.type === "Polygon") {
      positions += g.coordinates.flat().length;
      const [outer, ...holes] = g.coordinates;
      source.entities.add({ name, description: text(feature), polygon: {
        hierarchy: new Cesium.PolygonHierarchy(outer.map(at), holes.map((ring) => new Cesium.PolygonHierarchy(ring.map(at)))),
        material: colour.withAlpha(0.3), outline: !ground, outlineColor: colour } });
    }
    if (positions > LIMITS.positions) throw new Error(`A GeoJSON pack can hold at most ${LIMITS.positions.toLocaleString()} positions.`);
  }
}

async function imageEntity(source, pack, bytes) {
  const blob = new Blob([bytes], { type: "image/png" });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Read the size from the PNG header before decoding, so a huge image is refused cheaply.
  if (bytes.byteLength < 24 || view.getUint32(0) !== 0x89504e47) throw new Error("An image pack is not a PNG.");
  const width = view.getUint32(16), height = view.getUint32(20);
  if (width > LIMITS.pixels || height > LIMITS.pixels) throw new Error(`An image pack can be at most ${LIMITS.pixels}×${LIMITS.pixels} pixels.`);
  const url = URL.createObjectURL(blob);
  const [w, s, e, n] = pack.placement.bounds;
  source.entities.add({ name: pack.title ?? pack.id, rectangle: {
    coordinates: Cesium.Rectangle.fromDegrees(w, s, e, n),
    material: new Cesium.ImageMaterialProperty({ image: url, transparent: true }),
    ...(pack.placement.altitudeReference === "ellipsoid" ? { height: pack.placement.height ?? 0 } : { classificationType: Cesium.ClassificationType.TERRAIN }),
  } });
  return () => URL.revokeObjectURL(url);
}

function mediaCard(card, pack, bytes, type, anchor, source) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const player = document.createElement(type.startsWith("video") ? "video" : "audio");
  player.controls = true;
  player.preload = "metadata";
  player.src = url; // never autoplays: the viewer presses play
  if (player.tagName === "VIDEO") player.playsInline = true;
  card.append(player);
  source.entities.add({ name: anchor.label ?? pack.title, position: Cesium.Cartesian3.fromDegrees(anchor.lon, anchor.lat, anchor.height ?? 0),
    point: { pixelSize: 10, color: Cesium.Color.fromCssColorString("#7ad7ff"), outlineColor: Cesium.Color.WHITE, outlineWidth: 2, disableDepthTestDistance: TO_HORIZON },
    label: { text: `▶ ${anchor.label ?? pack.title}`, font: "13px system-ui", pixelOffset: new Cesium.Cartesian2(0, -18), fillColor: Cesium.Color.WHITE, showBackground: true,
      backgroundColor: Cesium.Color.BLACK.withAlpha(0.6), disableDepthTestDistance: TO_HORIZON } });
  return () => { player.pause(); player.removeAttribute("src"); player.load(); URL.revokeObjectURL(url); };
}

// One live set of packs on the globe. show(ids) loads exactly those packs (releasing the others);
// a newer call cancels an older one still loading.
export function createPackSession(earth, { say } = {}) {
  const viewer = earth.viewer;
  const cards = document.createElement("aside");
  cards.className = "pack-cards";
  cards.setAttribute("aria-label", "Scene data credits");
  cards.hidden = true;
  document.body.append(cards);
  let declared = [], anchors = [], loaded = new Map(), run = null;

  function release(id) {
    const item = loaded.get(id);
    if (!item) return;
    loaded.delete(id);
    viewer.dataSources.remove(item.source, true);
    item.dispose?.();
    item.card.remove();
    cards.hidden = !loaded.size;
  }

  function card(pack) {
    const box = document.createElement("section");
    box.className = "pack-card";
    const title = document.createElement("strong");
    title.textContent = pack.title ?? pack.id;
    const credit = document.createElement(pack.attribution.url ? "a" : "span");
    credit.textContent = `${pack.attribution.text} · ${pack.attribution.license}`;
    if (pack.attribution.url) Object.assign(credit, { href: pack.attribution.url, target: "_blank", rel: "noopener noreferrer" });
    box.append(title, credit);
    return box;
  }

  async function loadOne(pack, signal) {
    const { bytes, type } = await readPack(pack, signal);
    signal.throwIfAborted();
    const source = new Cesium.CustomDataSource(`pack-${pack.id}`);
    const box = card(pack);
    let dispose = null;
    if (pack.format === "geojson") geojsonEntities(source, pack, bytes);
    else if (pack.format === "image") dispose = await imageEntity(source, pack, bytes);
    else dispose = mediaCard(box, pack, bytes, type, anchors.find((a) => a.id === pack.placement.anchorId), source);
    return { source, card: box, dispose, bytes: bytes.byteLength };
  }

  async function show(ids = []) {
    run?.abort();
    const controller = new AbortController();
    run = controller;
    const wanted = declared.filter((p) => ids.includes(p.id));
    for (const id of [...loaded.keys()]) if (!ids.includes(id)) release(id);
    const deadline = setTimeout(() => controller.abort(new Error("The scene's data took longer than 15 seconds to load.")), LIMITS.loadMs);
    let total = [...loaded.values()].reduce((sum, item) => sum + item.bytes, 0);
    try {
      for (const pack of wanted) {
        if (loaded.has(pack.id)) continue;
        const item = await loadOne(pack, controller.signal);
        if (run !== controller) { item.dispose?.(); return; }
        total += item.bytes;
        if (total > LIMITS.shotBytes) { item.dispose?.(); throw new Error("This shot's data is over 32 MB."); }
        await viewer.dataSources.add(item.source);
        loaded.set(pack.id, item);
        cards.append(item.card);
        cards.hidden = false;
      }
    } catch (error) {
      if (run === controller) {
        // A failed shot shows none of its packs rather than half of them.
        for (const pack of wanted) release(pack.id);
        say?.(`Scene data could not load: ${error?.message ?? error}`);
      }
    } finally {
      clearTimeout(deadline);
    }
  }

  return {
    // Declare a scene's packs (from its file or a bundled manifest). Throws with readable problems.
    declare(packs = [], sceneAnchors = [], shots = []) {
      const problems = checkScenePacks(packs, sceneAnchors, shots);
      if (problems.length) throw new Error(problems.slice(0, 3).join(" "));
      clear();
      declared = packs;
      anchors = sceneAnchors;
    },
    show,
    clear,
    get declared() { return declared; },
    get anchors() { return anchors; },
    get active() { return [...loaded.keys()]; },
  };

  function clear() {
    run?.abort();
    run = null;
    for (const id of [...loaded.keys()]) release(id);
    declared = [];
    anchors = [];
  }
}

export const listPacks = () => getJSON("/api/v1/packs");
