// The user's own map files on the globe: GeoJSON, GPX, KML and KMZ. A file is read here in the browser and never
// uploaded, and whatever it is becomes a GeoJSON FeatureCollection.
//
// Files come from anywhere, so nothing in one is trusted. Only names, plain values, line colours and positions are
// taken over; links, icons, overlays, 3D models and HTML are left out, so a file cannot make the browser ask for
// anything. Every read is counted against a limit, and nested parts are walked with a list, not by recursion.

import { SHIP_FILES } from "./aisreplay.js";
import { control } from "./controls.js";
import { TO_HORIZON } from "./farside.js";
import { Cesium } from "./scene.js";

const ACCEPT = ".geojson,.json,.kml,.kmz,.gpx";
const MAX_FILES = 12;
const MAX_FILE_MB = 50;
const MB = 2 ** 20;
const MAX_UNPACKED = 120 * MB; // of a KMZ once unpacked
const MAX_POSITIONS = 250_000;
export const MAX_FEATURES = 20_000;
const MAX_VALUES = 24, MAX_KEY = 60, MAX_VALUE = 300; // what a card can show

// One hue after another, all light enough for a dark globe; neighbours in the list are far apart in hue.
const COLORS = ["#4fd1ff", "#ffb347", "#b8f25c", "#ff7ab8", "#ffe95c", "#9d8cff", "#4ff0b5", "#ff7f66"];

/** A problem with a file, in words for the person who chose it. */
export class ImportError extends Error {}

// Counts what is read of one file, so that a huge one stops early.
class Budget {
  positions = 0;
  features = 0;

  position() {
    if (++this.positions > MAX_POSITIONS) throw tooMany(MAX_POSITIONS, "positions");
  }

  feature() {
    if (++this.features > MAX_FEATURES) throw tooMany(MAX_FEATURES, "features");
  }
}
const tooMany = (most, what) => new ImportError(`That file has more than ${most.toLocaleString("en-US")} ${what}, the import limit.`);

// --- Which kind of file ------------------------------------------------------------------------------

const EXTENSIONS = { geojson: "geojson", json: "geojson", gpx: "gpx", kml: "kml", kmz: "kmz" };
const HEAD_BYTES = 4096; // the first element of a map file stands well within these

function decodeText(bytes) {
  const mark = bytes.length > 1 ? bytes[0] * 256 + bytes[1] : 0;
  return new TextDecoder(mark === 0xfffe ? "utf-16le" : mark === 0xfeff ? "utf-16be" : "utf-8").decode(bytes);
}

/** The name of the first element, past the declaration, comments and document type that may come before it. */
function rootName(text) {
  let at = 0;
  for (;;) {
    while (at < text.length && text.charCodeAt(at) <= 32) at++;
    const end = text.startsWith("<?", at) ? "?>" : text.startsWith("<!--", at) ? "-->" : text.startsWith("<!", at) ? ">" : null;
    if (!end) break;
    const close = text.indexOf(end, at + 2);
    if (close < 0) return null;
    at = close + end.length;
  }
  return /^<(?:[\w.-]{1,40}:)?([\w.-]{1,40})[\s/>]/.exec(text.slice(at, at + 90))?.[1] ?? null;
}

/** "geojson", "gpx", "kml", "kmz" or null, from the file's name or else its first bytes. */
export function detectFormat(name, headBytes) {
  const extension = /\.([a-z]+)\s*$/i.exec(name ?? "")?.[1].toLowerCase() ?? "";
  if (Object.hasOwn(EXTENSIONS, extension)) return EXTENSIONS[extension];
  if (!headBytes?.length) return null;
  const [a, b, c, d] = headBytes;
  if (a === 0x50 && b === 0x4b && c === 3 && d === 4) return "kmz";
  const text = decodeText(headBytes.subarray(0, HEAD_BYTES)).trimStart();
  if (text[0] === "{") return "geojson";
  const root = rootName(text);
  return root === "gpx" || root === "kml" ? root : null;
}

/** A file's name as it can be shown: one line, not too long, never empty. */
export function displayName(name) {
  const clean = String(name ?? "").replace(/\p{Cc}+/gu, "").trim();
  if (!clean) return "Imported file";
  // 57 and the ellipsis; a pair of surrogates is not cut in half.
  return clean.length > 60 ? `${clean.slice(0, 57).replace(/[\ud800-\udbff]$/, "")}…` : clean;
}

// --- KMZ: a zip archive around KML ---------------------------------------------------------------------
// The layout is PKWARE's APPNOTE.TXT, sections 4.3.7 (file header), 4.3.12 (central directory), 4.3.16 (its end).

const END_RECORD = 22, DIRECTORY_ENTRY = 46, FILE_HEADER = 30;
const unreadable = () => new ImportError("That file is not a real KMZ.");
const damaged = () => new ImportError("That KMZ is broken: its contents cannot be read.");

async function inflate(data, room) {
  const chunks = [];
  let size = 0;
  try {
    const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > room) { reader.cancel().catch(() => {}); break; }
      chunks.push(value);
    }
  } catch { throw damaged(); }
  if (size > room) throw new ImportError("That KMZ is too large once it is unpacked.");
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { whole.set(chunk, at); at += chunk.length; }
  return whole;
}

/** The KML documents of a zip archive, by path. What they unpack to is counted as it comes out: the sizes an archive
 *  states about itself prove nothing. */
export async function readZip(bytes, maxInflated = MAX_UNPACKED) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end record is the last thing in the file, except for a comment of up to 65,535 bytes.
  let end = bytes.length - END_RECORD;
  const earliest = Math.max(0, end - 0xffff);
  const isEnd = (at) => view.getUint32(at, true) === 0x06054b50 && at + END_RECORD + view.getUint16(at + 20, true) <= bytes.length;
  while (end >= earliest && !isEnd(end)) end--;
  if (end < earliest) throw unreadable();
  const count = view.getUint16(end + 10, true), size = view.getUint32(end + 12, true), start = view.getUint32(end + 16, true);
  // Fields filled with ones say that the real values stand in ZIP64 records.
  const zip64 = () => new ImportError("That KMZ uses a newer kind of zip that Panopta cannot open.");
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) throw zip64();
  if (start + size > end) throw unreadable();

  const documents = new Map();
  let room = maxInflated;
  for (let i = 0, at = start; i < count; i++) {
    if (at + DIRECTORY_ENTRY > end || view.getUint32(at, true) !== 0x02014b50) throw unreadable();
    const flags = view.getUint16(at + 8, true), method = view.getUint16(at + 10, true), packed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true), header = view.getUint32(at + 42, true);
    const path = decodeText(bytes.subarray(at + DIRECTORY_ENTRY, at + DIRECTORY_ENTRY + nameLength));
    at += DIRECTORY_ENTRY + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (!/\.kml$/i.test(path) || documents.has(path)) continue;
    if (flags & 1) throw new ImportError("That KMZ is locked with a password.");
    if (method !== 0 && method !== 8) throw new ImportError("That KMZ is packed in a way Panopta cannot open.");
    if (packed === 0xffffffff || header === 0xffffffff) throw zip64();
    if (header + FILE_HEADER > start || view.getUint32(header, true) !== 0x04034b50) throw damaged();
    const from = header + FILE_HEADER + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);
    if (from + packed > start) throw damaged();
    const data = bytes.subarray(from, from + packed);
    if (method === 0 && packed > room) throw new ImportError("That KMZ is too large once it is unpacked.");
    const content = method === 0 ? data : await inflate(data, room);
    room -= content.length;
    documents.set(path, content);
  }
  return documents;
}

/** The document a KMZ opens with: doc.kml, else the one that lies least deep. */
function mainDocument(documents) {
  let best = null, depth = Infinity;
  for (const [path, bytes] of documents) {
    const level = path.toLowerCase() === "doc.kml" ? -1 : path.split("/").length;
    if (level < depth) { depth = level; best = bytes; }
  }
  if (!best) throw new ImportError("There is no KML inside that KMZ.");
  return best;
}

// --- Geometry and properties, the same for every format --------------------------------------------------

const isPosition = (lon, lat) => Math.abs(lon) <= 180 && Math.abs(lat) <= 90; // false for NaN

/** A ring of a polygon, closed; null when fewer than three corners are left. */
function closeRing(line) {
  const first = line[0], last = line.at(-1);
  const closed = line.length > 1 && first[0] === last[0] && first[1] === last[1];
  if (line.length < (closed ? 4 : 3)) return null;
  return closed ? line : [...line, [...first]];
}

const asLine = (line) => (line.length > 1 ? line : null);

/** A polygon from its rings, the outer one first; null without an outer ring. Holes that fell apart are left out. */
function asPolygon([outer, ...holes]) {
  const ring = outer && closeRing(outer);
  return ring && [ring, ...holes.map(closeRing).filter(Boolean)];
}

/** One geometry for what a feature holds: null for nothing, a collection for several. */
const combine = (shapes) => (shapes.length > 1 ? { type: "GeometryCollection", geometries: shapes } : shapes[0] ?? null);

// Cesium gives colours, widths and markers of these names a meaning, and fails on values it cannot read.
const STYLE_VALUES = {
  stroke: isHexColor, fill: isHexColor, "stroke-width": Number.isFinite, "stroke-opacity": Number.isFinite, "fill-opacity": Number.isFinite,
  "marker-color": () => false, "marker-size": () => false, "marker-symbol": () => false, // drawn as dots; a symbol would load a picture
};
function isHexColor(value) { return typeof value === "string" && /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value); }
// Names that Cesium's own property list answers to, and names beginning with "_", which this module keeps for itself.
const TAKEN = /^(?:_.*|propertyNames|isConstant|definitionChanged|getValue|merge|equals|(?:has|add|remove)Property)$/s;

/** The plain values of [key, value] pairs, as many and as long as a card can show. */
function plainValues(pairs) {
  const values = {};
  let count = 0;
  for (const [name, value] of pairs) {
    const type = typeof value;
    if ((type !== "string" && type !== "number" && type !== "boolean") || value === "" || TAKEN.test(name)) continue;
    if (Object.hasOwn(STYLE_VALUES, name) && !STYLE_VALUES[name](value)) continue;
    values[name.slice(0, MAX_KEY)] = type === "string" ? value.slice(0, MAX_VALUE) : value;
    if (++count === MAX_VALUES) break;
  }
  return values;
}

const titleOf = (text, otherwise) => String(text ?? "").trim().slice(0, MAX_VALUE) || otherwise;
const collection = (features) => ({ type: "FeatureCollection", features });

// --- GeoJSON (RFC 7946) ------------------------------------------------------------------------------------

const list = (value) => (Array.isArray(value) ? value : []);

/** The usable positions of a GeoJSON list, without heights. */
function readLine(coordinates, budget) {
  const line = [];
  for (const position of list(coordinates)) {
    budget.position();
    const lon = position?.[0], lat = position?.[1];
    if (typeof lon === "number" && typeof lat === "number" && isPosition(lon, lat)) line.push([lon, lat]);
  }
  return line;
}

const readRings = (coordinates, budget) => asPolygon(list(coordinates).map((ring) => readLine(ring, budget)));
const some = (parts) => (parts.length ? parts : null);

// For each type, its coordinates cleaned, or null when nothing of them can be drawn.
const SHAPES = {
  Point: (coordinates, budget) => readLine([coordinates], budget)[0] ?? null,
  MultiPoint: (coordinates, budget) => some(readLine(coordinates, budget)),
  LineString: (coordinates, budget) => asLine(readLine(coordinates, budget)),
  MultiLineString: (coordinates, budget) =>
    some(list(coordinates).map((line) => asLine(readLine(line, budget))).filter(Boolean)),
  Polygon: readRings,
  MultiPolygon: (coordinates, budget) => some(list(coordinates).map((rings) => readRings(rings, budget)).filter(Boolean)),
};

function cleanGeometry(geometry, budget) {
  const shapes = [], waiting = [geometry];
  while (waiting.length) {
    const next = waiting.pop();
    if (next?.type === "GeometryCollection") {
      const inner = list(next.geometries); // last one first, so that they come off in order
      for (let i = inner.length - 1; i >= 0; i--) waiting.push(inner[i]);
    } else if (Object.hasOwn(SHAPES, next?.type ?? "")) {
      const coordinates = SHAPES[next.type](next.coordinates, budget);
      if (coordinates) shapes.push({ type: next.type, coordinates });
    }
  }
  return combine(shapes);
}

/** A GeoJSON text as a clean FeatureCollection. */
export function readGeoJson(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new ImportError("That file cannot be read as JSON."); }
  const type = data?.type;
  let features;
  if (type === "FeatureCollection") {
    features = data.features;
    if (!Array.isArray(features)) throw new ImportError("That GeoJSON has no features list.");
  } else if (type === "Feature") features = [data];
  else if (type === "GeometryCollection" || Object.hasOwn(SHAPES, type ?? "")) features = [{ geometry: data }];
  else throw new ImportError("That JSON file holds no GeoJSON.");

  const budget = new Budget(), kept = [];
  for (const feature of features) {
    budget.feature();
    const geometry = cleanGeometry(feature?.geometry, budget);
    if (!geometry) continue;
    const given = feature.properties && typeof feature.properties === "object" ? feature.properties : {};
    const properties = plainValues(Object.entries(given));
    const names = [given.title, given.name, given.Name, given.NAME];
    properties.title = titleOf(names.find((name) => typeof name === "string" && name.trim()), "Feature");
    kept.push({ type: "Feature", properties, geometry });
  }
  return collection(kept);
}

// --- XML: GPX and KML -----------------------------------------------------------------------------------------
// Elements are matched by their local name, because files use all kinds of prefixes and namespace versions.

function parseXml(text, format) {
  // Neither format needs entities of its own; a file that defines some can make a small text unfold into a vast one.
  const tree = text.includes("<!ENTITY") ? null : new DOMParser().parseFromString(text, "application/xml");
  if (!tree?.documentElement || tree.getElementsByTagNameNS("*", "parsererror").length) {
    throw new ImportError(`That ${format.toUpperCase()} file is not valid XML.`);
  }
  return tree;
}

function* childrenOf(element, name) {
  for (let child = element?.firstElementChild; child; child = child.nextElementSibling) {
    if (!name || child.localName === name) yield child;
  }
}
const childOf = (element, name) => childrenOf(element, name).next().value ?? null;

/** The text that stands directly in an element. Not `textContent`: with elements packed into one another by the
 *  thousand, that would read the same text again at every step down. */
function ownText(element) {
  let text = "";
  for (let node = element?.firstChild; node; node = node.nextSibling) if (node.nodeType === 3 || node.nodeType === 4) text += node.data;
  return text.trim();
}
const textOf = (element, name) => ownText(childOf(element, name));
const numberOf = (text) => (text?.trim() ? Number(text) : NaN); // Number("") is 0, which is a place

/** GPX: waypoints, routes and tracks. */
export function readGpx(text) {
  const root = parseXml(text, "gpx").documentElement;
  if (root.localName !== "gpx") throw new ImportError("That GPX file has no <gpx> document.");
  const budget = new Budget(), features = [];
  const place = (element) => {
    budget.position();
    const lon = numberOf(element.getAttribute("lon")), lat = numberOf(element.getAttribute("lat"));
    return isPosition(lon, lat) ? [lon, lat] : null;
  };
  const lineOf = (element, name) => {
    const line = [];
    for (const child of childrenOf(element, name)) { const at = place(child); if (at) line.push(at); }
    return asLine(line);
  };
  const add = (element, Kind, type, coordinates) => {
    if (!coordinates) return;
    features.push({ type: "Feature", properties: { title: titleOf(textOf(element, "name"), Kind), Kind }, geometry: { type, coordinates } });
  };
  for (const element of childrenOf(root)) {
    const kind = element.localName;
    if (kind !== "wpt" && kind !== "rte" && kind !== "trk") continue;
    budget.feature();
    if (kind === "wpt") add(element, "Waypoint", "Point", place(element));
    else if (kind === "rte") add(element, "Route", "LineString", lineOf(element, "rtept"));
    else {
      const segments = [];
      for (const segment of childrenOf(element, "trkseg")) { const line = lineOf(segment, "trkpt"); if (line) segments.push(line); }
      add(element, "Track", "MultiLineString", some(segments));
    }
  }
  return collection(features);
}

/** The positions of a KML <coordinates>: "lon,lat,height" tuples with space between them. Some writers also put a
 *  space after the comma, so a comma always goes on with the tuple. */
function readTuples(text, budget) {
  const line = [], tuple = [NaN, NaN];
  let part = -1, joined = false;
  const keep = () => { if (part >= 0 && isPosition(tuple[0], tuple[1])) line.push([tuple[0], tuple[1]]); };
  for (const [word] of text.matchAll(/[^\s,]+|,/g)) {
    if (word === ",") { if (part >= 0) { joined = true; part++; } continue; }
    if (!joined) {
      keep();
      budget.position();
      part = 0;
      tuple[0] = tuple[1] = NaN;
    }
    if (part < 2) tuple[part] = Number(word);
    joined = false;
  }
  keep();
  return line;
}

/** The line through a gx:Track, whose <gx:coord> values are "lon lat height". */
function readTrack(element, budget) {
  const line = [];
  for (const child of childrenOf(element, "coord")) {
    budget.position();
    const [lon, lat] = ownText(child).split(/\s+/, 2).map(numberOf);
    if (isPosition(lon, lat)) line.push([lon, lat]);
  }
  return asLine(line);
}

const coordinatesOf = (element, budget) => readTuples(textOf(element, "coordinates"), budget);

function kmlRings(element, budget) {
  const rings = [coordinatesOf(childOf(childOf(element, "outerBoundaryIs"), "LinearRing"), budget)];
  for (const inner of childrenOf(element, "innerBoundaryIs")) {
    for (const ring of childrenOf(inner, "LinearRing")) rings.push(coordinatesOf(ring, budget));
  }
  return asPolygon(rings);
}

const KML_SHAPES = {
  Point: ["Point", (element, budget) => coordinatesOf(element, budget)[0]],
  LineString: ["LineString", (element, budget) => asLine(coordinatesOf(element, budget))],
  LinearRing: ["LineString", (element, budget) => closeRing(coordinatesOf(element, budget))],
  Polygon: ["Polygon", kmlRings],
  Track: ["LineString", readTrack],
};

function readKmlShape(placemark, budget) {
  const shapes = [], waiting = [placemark];
  while (waiting.length) {
    const element = waiting.pop(), kind = element.localName;
    if (element === placemark || kind === "MultiGeometry" || kind === "MultiTrack") {
      const inner = [...childrenOf(element)];
      for (let i = inner.length - 1; i >= 0; i--) waiting.push(inner[i]);
    } else if (Object.hasOwn(KML_SHAPES, kind)) {
      const [type, read] = KML_SHAPES[kind], coordinates = read(element, budget);
      if (coordinates) shapes.push({ type, coordinates });
    }
  }
  return combine(shapes);
}

/** KML writes colours as opacity, blue, green, red. */
function kmlColor(text) {
  const found = /^#?[\da-f]{2}([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(text);
  return found && `#${found[3]}${found[2]}${found[1]}`.toLowerCase();
}

/** Finds the line and fill colours of a placemark: its own, or else those of the document's style it names. */
function kmlStyles(tree) {
  const byId = new Map();
  for (const name of ["Style", "StyleMap"]) {
    for (const element of tree.getElementsByTagNameNS("*", name)) {
      const id = element.getAttribute("id");
      if (id && !byId.has(id)) byId.set(id, element);
    }
  }
  const styleAt = (address) => byId.get(address.replace(/^#/, "")); // an address in another file finds nothing
  const styleIn = (element) => childOf(element, "Style") ?? childOf(element, "StyleMap");
  function colorsOf(style) {
    // A style map names the style for the normal look, which may be another map. A few steps are enough, and end a loop.
    for (let step = 0; style?.localName === "StyleMap" && step < 4; step++) {
      let normal = null;
      for (const pair of childrenOf(style, "Pair")) if (textOf(pair, "key") === "normal") { normal = pair; break; }
      style = styleIn(normal) ?? styleAt(textOf(normal, "styleUrl"));
    }
    return { stroke: kmlColor(textOf(childOf(style, "LineStyle"), "color")), fill: kmlColor(textOf(childOf(style, "PolyStyle"), "color")) };
  }
  const shared = new Map(); // address of a style → its colours, worked out once
  return (placemark) => {
    const own = colorsOf(styleIn(placemark)), address = textOf(placemark, "styleUrl");
    if (!shared.has(address)) shared.set(address, colorsOf(styleAt(address)));
    const common = shared.get(address);
    return { _stroke: own.stroke ?? common.stroke, _fill: own.fill ?? common.fill };
  };
}

function* kmlValues(placemark) {
  for (const child of childrenOf(placemark)) {
    if (!/^ExtendedData$/.test(child.localName)) continue; // a pattern: in quotes it would be listed as a text to translate
    for (const data of childrenOf(child, "Data")) yield [(data.getAttribute("name") ?? "").trim(), textOf(data, "value")];
  }
}

/** KML: every placemark, in whatever folders it lies. */
export function readKml(text) {
  const tree = parseXml(text, "kml");
  if (tree.documentElement.localName !== "kml") throw new ImportError("That KML file has no <kml> document.");
  const budget = new Budget(), features = [], colors = kmlStyles(tree);
  for (const placemark of tree.getElementsByTagNameNS("*", "Placemark")) {
    budget.feature();
    const geometry = readKmlShape(placemark, budget);
    if (!geometry) continue;
    const properties = { ...plainValues(kmlValues(placemark)), title: titleOf(textOf(placemark, "name"), "Placemark"), ...colors(placemark) };
    features.push({ type: "Feature", properties, geometry });
  }
  return collection(features);
}

// --- A file as a whole ------------------------------------------------------------------------------------------

const READERS = {
  geojson: (bytes) => readGeoJson(decodeText(bytes)),
  gpx: (bytes) => readGpx(decodeText(bytes)),
  kml: (bytes) => readKml(decodeText(bytes)),
  kmz: async (bytes) => readKml(decodeText(mainDocument(await readZip(bytes)))),
};

async function readFile(file) {
  if (!file?.size) throw new ImportError("That file is empty.");
  if (file.size > MAX_FILE_MB * MB) throw new ImportError(`That file is larger than ${MAX_FILE_MB} MB.`);
  let format = detectFormat(file.name), geojson;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    format ??= detectFormat("", bytes);
    if (!format) throw new ImportError("That kind of file cannot be opened. Use GeoJSON, KML, KMZ or GPX.");
    geojson = await READERS[format](bytes);
  } catch (error) {
    if (error instanceof ImportError) throw error;
    console.warn(error);
    throw new ImportError(`That ${format ? `${format.toUpperCase()} ` : ""}file could not be read.`);
  }
  if (!geojson.features.length) throw new ImportError("That file holds no places, lines or areas.");
  return { name: displayName(file.name), format, geojson };
}

/** The box {west, south, east, north} around everything in a FeatureCollection, or null when it is empty. */
export function boundsOf(geojson) {
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  const waiting = geojson.features.map((feature) => feature.geometry);
  while (waiting.length) {
    const part = waiting.pop();
    if (!part) continue;
    if (!Array.isArray(part)) { // a geometry; what it holds comes next
      if (part.geometries) for (const inner of part.geometries) waiting.push(inner);
      else waiting.push(part.coordinates);
    } else if (typeof part[0] === "number") {
      if (part[0] < west) west = part[0];
      if (part[0] > east) east = part[0];
      if (part[1] < south) south = part[1];
      if (part[1] > north) north = part[1];
    } else for (const inner of part) waiting.push(inner);
  }
  return west <= east ? { west, south, east, north } : null;
}

// --- On the globe ---------------------------------------------------------------------------------------------------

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
