// Your own map files on the globe: GeoJSON, GPX, KML and KMZ, picked or dropped onto the window.
//
// Files are read in this browser and never uploaded. Everything becomes GeoJSON first, so one drawing path
// serves every format, and nothing in a file can make the app fetch anything: KML network links, remote
// icons, overlays, models and descriptions are dropped, and only names and plain values are kept. Size
// limits stop a huge or hostile file before it can freeze the page (50 MB, 250,000 positions, 20,000
// features, and a KMZ may not unpack past 120 MB).
//
// The limits, format sniffing, zip reader and GPX reading are adapted from MIT-licensed prior work (THIRD_PARTY_NOTICES.md); the KML reader is Panopta's own.

import { TO_HORIZON } from "./farside.js";
import { Cesium } from "./scene.js";
import { SHIP_FILES } from "./aisreplay.js";
import { control } from "./controls.js";

export const ACCEPT = ".geojson,.json,.kml,.kmz,.gpx";
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_INFLATED = 120 * 1024 * 1024;
export const MAX_FILES = 12;
export const MAX_POSITIONS = 250_000;
export const MAX_FEATURES = 20_000;
const COLORS = ["#ff9f43", "#5ad1ff", "#c38bff", "#ffd166", "#6ee7a8", "#ff6b9a", "#9fb4ff", "#f4a261"];

export class ImportError extends Error {}

/** 'geojson' | 'kml' | 'kmz' | 'gpx' | null, from the name first and the first bytes second. */
export function detectFormat(name, head) {
  const ext = /\.([a-z0-9]+)$/i.exec(String(name || ""))?.[1]?.toLowerCase();
  if (ext === "geojson") return "geojson";
  if (ext === "kml" || ext === "kmz" || ext === "gpx") return ext;
  if (!head?.length) return ext === "json" ? "geojson" : null;
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) return "kmz";
  const text = new TextDecoder().decode(head.subarray(0, 1024)).replace(/^﻿/, "").trimStart();
  if (text.startsWith("{")) return "geojson";
  if (text.startsWith("<")) {
    if (/<kml[\s>]/i.test(text)) return "kml";
    if (/<gpx[\s>]/i.test(text)) return "gpx";
  }
  return ext === "json" ? "geojson" : null;
}

export function displayName(name) {
  const clean = String(name || "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!clean) return "Imported file";
  return clean.length > 60 ? `${clean.slice(0, 57)}…` : clean;
}

// --- Zip (KMZ) -----------------------------------------------------------------------------------

async function inflateRaw(bytes, maxBytes) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) throw new ImportError("That KMZ unpacks to more than the import limit.");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error instanceof ImportError ? error : new ImportError("That KMZ is damaged and could not be unpacked.");
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}

/** Entries of a zip archive (stored or deflated; no encryption, no ZIP64) as path → bytes. */
export async function readZip(bytes, maxInflated = MAX_INFLATED) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fail = (message = "That KMZ is not a readable zip archive.") => { throw new ImportError(message); };
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) fail();
  const count = view.getUint16(eocd + 10, true);
  const dirSize = view.getUint32(eocd + 12, true);
  let at = view.getUint32(eocd + 16, true);
  if (count === 0xffff || at === 0xffffffff || at + dirSize > eocd) fail("That KMZ uses a zip format this import does not read.");
  const entries = new Map();
  const names = new TextDecoder();
  let inflated = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) fail();
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const compressed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = names.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    if (flags & 0x1) fail("That KMZ is encrypted.");
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) fail();
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + compressed > bytes.length) fail();
    // Only KML documents are read; images and models inside the archive are not used.
    if (!/\.kml$/i.test(name)) continue;
    const data = bytes.subarray(start, start + compressed);
    let contents;
    if (method === 0) contents = data;
    else if (method === 8) contents = await inflateRaw(data, maxInflated - inflated);
    else fail("That KMZ uses a compression method this import does not read.");
    inflated += contents.length;
    if (inflated > maxInflated) fail("That KMZ unpacks to more than the import limit.");
    entries.set(name, contents);
  }
  return entries;
}

function mainKml(entries) {
  if (entries.has("doc.kml")) return "doc.kml";
  return [...entries.keys()].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))[0] ?? null;
}

// --- XML -----------------------------------------------------------------------------------------

function decodeXml(bytes) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  return new TextDecoder(encoding).decode(bytes);
}

function parseXml(text, what) {
  const doc = new DOMParser().parseFromString(String(text).replace(/^﻿/, ""), "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new ImportError(`That ${what} file is not valid XML.`);
  return doc;
}

const children = (el, name) => [...(el?.children ?? [])].filter((child) => child.localName === name);
const childText = (el, name) => children(el, name)[0]?.textContent?.trim() ?? "";
const descendants = (el, name) => [...el.getElementsByTagName("*")].filter((child) => child.localName === name);

// Counts positions as they are read and stops past the limits.
function budget() {
  let positions = 0;
  let features = 0;
  return {
    point(lon, lat) {
      if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
      if (++positions > MAX_POSITIONS) throw new ImportError(`That file has more than ${MAX_POSITIONS.toLocaleString()} positions, the import limit.`);
      return [lon, lat];
    },
    feature() {
      if (++features > MAX_FEATURES) throw new ImportError(`That file has more than ${MAX_FEATURES.toLocaleString()} features, the import limit.`);
    },
    get positions() { return positions; },
  };
}

/** GPX waypoints become points, routes lines, and each track a MultiLineString (one line per segment). */
export function gpxToGeoJson(doc) {
  const root = doc.documentElement;
  if (root?.localName !== "gpx") throw new ImportError("That GPX file has no <gpx> document.");
  const limit = budget();
  const features = [];
  const at = (el) => limit.point(Number(el.getAttribute("lon")), Number(el.getAttribute("lat")));
  const add = (name, geometry, kind) => { limit.feature(); features.push({ type: "Feature", properties: { title: name || kind, Kind: kind }, geometry }); };
  for (const wpt of children(root, "wpt")) {
    const point = at(wpt);
    if (point) add(childText(wpt, "name"), { type: "Point", coordinates: point }, "Waypoint");
  }
  for (const rte of children(root, "rte")) {
    const line = children(rte, "rtept").map(at).filter(Boolean);
    if (line.length >= 2) add(childText(rte, "name"), { type: "LineString", coordinates: line }, "Route");
  }
  for (const trk of children(root, "trk")) {
    const lines = children(trk, "trkseg").map((seg) => children(seg, "trkpt").map(at).filter(Boolean)).filter((line) => line.length >= 2);
    if (lines.length) add(childText(trk, "name"), { type: "MultiLineString", coordinates: lines }, "Track");
  }
  return { type: "FeatureCollection", features };
}

// KML colours are aabbggrr hex.
function kmlColor(value) {
  const hex = String(value ?? "").trim().replace(/^#/, "");
  if (!/^[0-9a-f]{8}$/i.test(hex)) return null;
  return `#${hex.slice(6, 8)}${hex.slice(4, 6)}${hex.slice(2, 4)}`;
}

/** KML (already parsed) to GeoJSON: Placemarks with points, lines, polygons, multi-geometries and tracks. */
export function kmlToGeoJson(doc) {
  if (doc.documentElement?.localName !== "kml") throw new ImportError("That KML file has no <kml> document.");
  const limit = budget();
  const styles = new Map();
  for (const style of descendants(doc, "Style")) {
    const id = style.getAttribute("id");
    if (!id) continue;
    const line = children(style, "LineStyle")[0];
    const poly = children(style, "PolyStyle")[0];
    styles.set(`#${id}`, { stroke: kmlColor(childText(line, "color")), fill: kmlColor(childText(poly, "color")) });
  }
  for (const map of descendants(doc, "StyleMap")) {
    const id = map.getAttribute("id");
    const normal = children(map, "Pair").find((pair) => childText(pair, "key") === "normal");
    if (id && normal) styles.set(`#${id}`, styles.get(childText(normal, "styleUrl")) ?? {});
  }
  const coords = (el) => {
    const out = [];
    for (const tuple of (childText(el, "coordinates") || "").split(/\s+/)) {
      if (!tuple) continue;
      const [lon, lat] = tuple.split(",").map(Number);
      const point = limit.point(lon, lat);
      if (point) out.push(point);
    }
    return out;
  };
  function geometryOf(el) {
    switch (el.localName) {
      case "Point": { const c = coords(el); return c.length ? { type: "Point", coordinates: c[0] } : null; }
      case "LineString": { const c = coords(el); return c.length >= 2 ? { type: "LineString", coordinates: c } : null; }
      case "Polygon": {
        const outer = children(el, "outerBoundaryIs").flatMap((b) => children(b, "LinearRing")).map(coords);
        const inner = children(el, "innerBoundaryIs").flatMap((b) => children(b, "LinearRing")).map(coords);
        const rings = [...outer, ...inner].filter((ring) => ring.length >= 4);
        return rings.length ? { type: "Polygon", coordinates: rings } : null;
      }
      case "Track": {
        // A recorded path (gx:Track) draws as its vertices, not as a timed animation.
        const line = children(el, "coord").map((c) => { const [lon, lat] = c.textContent.trim().split(/\s+/).map(Number); return limit.point(lon, lat); }).filter(Boolean);
        return line.length >= 2 ? { type: "LineString", coordinates: line } : null;
      }
      case "MultiGeometry": case "MultiTrack": {
        const parts = [...el.children].map(geometryOf).filter(Boolean);
        return parts.length ? { type: "GeometryCollection", geometries: parts } : null;
      }
      default: return null;
    }
  }
  const features = [];
  for (const placemark of descendants(doc, "Placemark")) {
    const geometryEl = [...placemark.children].find((child) => ["Point", "LineString", "Polygon", "MultiGeometry", "Track", "MultiTrack"].includes(child.localName));
    const geometry = geometryEl && geometryOf(geometryEl);
    if (!geometry) continue;
    limit.feature();
    const style = styles.get(childText(placemark, "styleUrl")) ?? {};
    const own = children(placemark, "Style")[0];
    const properties = { title: childText(placemark, "name") || "Placemark" };
    // Plain values from ExtendedData (no HTML descriptions: they are never rendered).
    for (const data of descendants(placemark, "Data")) {
      const key = data.getAttribute("name");
      const value = childText(data, "value");
      if (key && value && Object.keys(properties).length < 24) properties[key.slice(0, 60)] = value.slice(0, 300);
    }
    properties._stroke = kmlColor(childText(children(own, "LineStyle")[0], "color")) ?? style.stroke ?? null;
    properties._fill = kmlColor(childText(children(own, "PolyStyle")[0], "color")) ?? style.fill ?? null;
    features.push({ type: "Feature", properties, geometry });
  }
  return { type: "FeatureCollection", features };
}

/** Check GeoJSON text and count its positions against the limits. */
export function readGeoJson(text) {
  let value;
  try { value = JSON.parse(text); } catch { throw new ImportError("That file is not valid JSON."); }
  const types = new Set(["FeatureCollection", "Feature", "Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon", "GeometryCollection"]);
  if (!value || typeof value !== "object" || !types.has(value.type)) throw new ImportError("That JSON file is not GeoJSON.");
  const features = value.type === "FeatureCollection" ? value.features : value.type === "Feature" ? [value] : [{ type: "Feature", properties: {}, geometry: value }];
  if (!Array.isArray(features)) throw new ImportError("That GeoJSON has no features list.");
  if (features.length > MAX_FEATURES) throw new ImportError(`That file has more than ${MAX_FEATURES.toLocaleString()} features, the import limit.`);
  const limit = budget();
  const clean = (coords) => {
    if (typeof coords?.[0] === "number") return limit.point(coords[0], coords[1]);
    return Array.isArray(coords) ? coords.map(clean).filter(Boolean) : null;
  };
  const geometry = (g) => {
    if (!g || !types.has(g.type)) return null;
    if (g.type === "GeometryCollection") return { type: g.type, geometries: (g.geometries ?? []).map(geometry).filter(Boolean) };
    const coordinates = clean(g.coordinates);
    return coordinates && (typeof coordinates[0] === "number" || coordinates.length) ? { type: g.type, coordinates } : null;
  };
  const out = [];
  for (const feature of features) {
    const g = geometry(feature?.geometry);
    if (!g) continue;
    const properties = {};
    for (const [key, value_] of Object.entries(feature.properties ?? {})) {
      if (value_ == null || typeof value_ === "object" || Object.keys(properties).length >= 24) continue;
      properties[String(key).slice(0, 60)] = typeof value_ === "string" ? value_.slice(0, 300) : value_;
    }
    properties.title ??= properties.name ?? properties.Name ?? properties.NAME ?? "Feature";
    out.push({ type: "Feature", properties, geometry: g });
  }
  return { type: "FeatureCollection", features: out };
}

/** Read one file into { name, format, geojson }. */
export async function readFile(file) {
  if (!file || !Number.isFinite(file.size)) throw new ImportError("Nothing to import.");
  if (file.size > MAX_BYTES) throw new ImportError(`That file is larger than ${MAX_BYTES / 1024 / 1024} MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const format = detectFormat(file.name, bytes.subarray(0, 1024));
  if (!format) throw new ImportError("Only GeoJSON, KML, KMZ and GPX files can be imported.");
  let geojson;
  try {
    if (format === "geojson") geojson = readGeoJson(new TextDecoder().decode(bytes));
    else if (format === "gpx") geojson = gpxToGeoJson(parseXml(decodeXml(bytes), "GPX"));
    else {
      let text;
      if (format === "kmz") {
        const entries = await readZip(bytes);
        const main = mainKml(entries);
        if (!main) throw new ImportError("That KMZ holds no KML document.");
        text = decodeXml(entries.get(main));
      } else text = decodeXml(bytes);
      geojson = kmlToGeoJson(parseXml(text, "KML"));
    }
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError(`That ${format.toUpperCase()} file could not be read.`);
  }
  if (!geojson.features.length) throw new ImportError("That file has nothing to draw.");
  return { name: displayName(file.name), format, geojson };
}

// --- Drawing -------------------------------------------------------------------------------------

function flatPoints(geometry, out = []) {
  if (!geometry) return out;
  if (geometry.type === "GeometryCollection") { for (const g of geometry.geometries) flatPoints(g, out); return out; }
  const walk = (c) => { if (typeof c[0] === "number") out.push(c); else for (const x of c) walk(x); };
  walk(geometry.coordinates);
  return out;
}

export function boundsOf(geojson) {
  let west = 180, south = 90, east = -180, north = -90;
  for (const feature of geojson.features) {
    for (const [lon, lat] of flatPoints(feature.geometry)) {
      west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, lat); north = Math.max(north, lat);
    }
  }
  return west <= east ? { west, south, east, north } : null;
}

/**
 * The import manager: reads files, draws each as its own Cesium data source, and lists them.
 * onChange listeners hear about every add, toggle and removal; say(text) reports problems.
 */
export function createGeoImport(earth, { say = () => {}, ships = null } = {}) {
  const { viewer } = earth;
  const files = [];
  const listeners = new Set();
  let serial = 0;
  const notify = () => { for (const listener of listeners) listener(); };

  async function draw(entry) {
    const color = Cesium.Color.fromCssColorString(entry.color);
    const source = await Cesium.GeoJsonDataSource.load(entry.geojson, {
      clampToGround: true, stroke: color, fill: color.withAlpha(0.22), strokeWidth: 3, markerColor: color,
    });
    const layer = { id: `import-${entry.id}`, name: entry.name, category: "Your files", color: entry.color,
      description: `${entry.format.toUpperCase()} file you imported. It stays in this browser.`, sources: [] };
    for (const entity of source.entities.values) {
      const properties = {};
      for (const name of entity.properties?.propertyNames ?? []) {
        if (name.startsWith("_")) continue;
        properties[name] = entity.properties[name]?.getValue?.();
      }
      const feature = { type: "Feature", properties: { title: properties.title ?? entry.name, ...properties }, geometry: null };
      const stroke = entity.properties?._stroke?.getValue?.();
      const fill = entity.properties?._fill?.getValue?.();
      if (entity.polyline && stroke) entity.polyline.material = Cesium.Color.fromCssColorString(stroke);
      if (entity.polygon && fill) entity.polygon.material = Cesium.Color.fromCssColorString(fill).withAlpha(0.35);
      if (entity.billboard) {
        // Small round markers, drawn on top, rather than the default pin images.
        entity.billboard = undefined;
        entity.point = new Cesium.PointGraphics({ pixelSize: 9, color, outlineColor: Cesium.Color.fromCssColorString("#06141c"), outlineWidth: 2,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: TO_HORIZON });
      }
      entity.pick = { kind: "imported", layer, feature };
    }
    await viewer.dataSources.add(source);
    entry.source = source;
    viewer.scene.requestRender();
  }

  async function add(fileList) {
    const picked = [...fileList];
    const room = MAX_FILES - files.length;
    if (!room) { say(`At most ${MAX_FILES} files can be on the globe; remove one first.`); return []; }
    if (picked.length > room) say(`Only the first ${room} of those files were imported (limit ${MAX_FILES}).`);
    const added = [];
    for (const file of picked.slice(0, room)) {
      // AIS extracts (CSV, Parquet, or the zip AccessAIS sends) go to the ship replay, read on the server.
      if (ships && SHIP_FILES.test(file.name)) { await ships.load(file); continue; }
      try {
        const read = await readFile(file);
        const entry = { id: ++serial, ...read, color: COLORS[(serial - 1) % COLORS.length], shown: true, count: read.geojson.features.length };
        await draw(entry);
        files.push(entry);
        added.push(entry);
        notify();
      } catch (error) {
        say(`${displayName(file.name)}: ${error instanceof ImportError ? error.message : "could not be imported."}`);
        if (!(error instanceof ImportError)) console.warn(error);
      }
    }
    if (added.length) fly(added.at(-1).id);
    return added;
  }

  function fly(id) {
    const entry = files.find((item) => item.id === id);
    const box = entry && boundsOf(entry.geojson);
    if (!box) return;
    const pad = Math.max(0.01, (box.east - box.west) * 0.15, (box.north - box.south) * 0.15);
    viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(box.west - pad, box.south - pad, box.east + pad, box.north + pad), duration: 1.6 });
  }

  function toggle(id) {
    const entry = files.find((item) => item.id === id);
    if (!entry?.source) return;
    entry.shown = !entry.shown;
    entry.source.show = entry.shown;
    viewer.scene.requestRender();
    notify();
  }

  function remove(id) {
    const index = files.findIndex((item) => item.id === id);
    if (index < 0) return;
    const [entry] = files.splice(index, 1);
    if (entry.source) viewer.dataSources.remove(entry.source, true);
    viewer.scene.requestRender();
    notify();
  }

  // Drop files anywhere on the window.
  const isFileDrag = (event) => [...(event.dataTransfer?.types ?? [])].includes("Files");
  window.addEventListener("dragover", (event) => { if (isFileDrag(event)) { event.preventDefault(); document.body.classList.add("is-dropping"); } });
  window.addEventListener("dragleave", (event) => { if (!event.relatedTarget) document.body.classList.remove("is-dropping"); });
  window.addEventListener("drop", (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    document.body.classList.remove("is-dropping");
    add(event.dataTransfer.files);
  });

  // A file picker that is not tied to any panel, for the I shortcut and a connected app.
  const picker = Object.assign(control("import.file", document.createElement("input")), { type: "file", accept: ACCEPT, multiple: true, hidden: true });
  picker.addEventListener("change", () => { const chosen = [...picker.files]; picker.value = ""; if (chosen.length) add(chosen); });
  document.body.append(picker);

  return {
    add, fly, toggle, remove, pick: () => picker.click(),
    get files() { return files.map(({ id, name, format, color, shown, count }) => ({ id, name, format, color, shown, count })); },
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
