// Tiny 3D models built in code from coloured boxes and low-sided cylinders: road vehicles for the traffic
// simulation and one model per kind of satellite. Each is a few dozen triangles, a few kilobytes, made
// once per kind and shared by every vehicle or satellite of that kind.
//
// Two forms: buildMesh gives flat arrays for the instanced traffic renderer (vehicles3d.js: one draw per
// kind for thousands of vehicles); buildGltf gives a glTF for a single Cesium Model (the selected
// satellite). Axes are Cesium's own (x forward, y left, z up, metres), so no axis correction applies.
// PAINT parts take each vehicle's own colour; everything else (glass, tyres, trailers) keeps its own.

const GLASS = "#1b2733", TYRE = "#16181b", PAINT = "#f2f2f2", CHROME = "#9aa3ab", LAMP = "#ffe9a8";
const PANEL = "#1f3d7a", GOLD = "#d8a93b", FOIL = "#c9ccd2", BODY = "#e4e6ea", DARK = "#30343a";

const box = (size, at, color, finish = {}) => ({ kind: "box", size, at, color, ...finish });
/** A shape given as triangles: { positions, normals, indices } (sitemodels.js makes blades and towers this way). */
export const shape = (mesh, color, finish = {}) => ({ kind: "mesh", ...mesh, color, ...finish });
const cylinder = (radius, length, at, color, axis = "x", sides = 10, finish = {}) => ({ kind: "cyl", radius, length, at, color, axis, sides, ...finish });
export { box, cylinder };

function wheels(length, width, radius, axles) {
  const parts = [];
  for (const x of axles) for (const side of [1, -1]) parts.push(cylinder(radius, 0.3, [x, side * (width / 2 - 0.12), radius], TYRE, "y", 6)); // six sides: a wheel is a few pixels
  return parts;
}

/** Road vehicles, life size. `paint` parts take the vehicle's colour. */
export const VEHICLES = {
  car: [
    box([4.4, 1.78, 0.72], [0, 0, 0.62], PAINT),
    box([2.3, 1.62, 0.56], [-0.25, 0, 1.24], GLASS),
    box([2.1, 1.66, 0.08], [-0.25, 0, 1.54], PAINT),
    box([0.06, 1.4, 0.16], [2.2, 0, 0.78], LAMP, { emissive: 0.6 }),
    ...wheels(4.4, 1.78, 0.33, [1.35, -1.35]),
  ],
  van: [
    box([5.0, 1.95, 1.55], [-0.2, 0, 1.1], PAINT),
    box([0.9, 1.85, 0.75], [2.35, 0, 0.72], PAINT),
    box([0.75, 1.8, 0.6], [2.05, 0, 1.45], GLASS),
    ...wheels(5, 1.95, 0.36, [1.75, -1.6]),
  ],
  pickup: [
    box([5.5, 1.95, 0.75], [0, 0, 0.75], PAINT),
    box([1.7, 1.75, 0.62], [0.35, 0, 1.42], GLASS),
    box([1.5, 1.8, 0.08], [0.3, 0, 1.76], PAINT),
    box([1.9, 1.6, 0.05], [-1.65, 0, 1.14], DARK), // the open bed
    ...wheels(5.5, 1.95, 0.4, [1.75, -1.75]),
  ],
  truck: [ // a rigid box lorry
    box([2.0, 2.3, 2.3], [2.6, 0, 1.55], PAINT),
    box([0.08, 2.0, 0.85], [3.62, 0, 1.95], GLASS),
    box([5.3, 2.45, 2.7], [-1.1, 0, 2.05], "#d9dde2"),
    box([7.4, 0.5, 0.3], [0, 0, 0.55], DARK),
    ...wheels(7.4, 2.4, 0.5, [2.7, -1.8, -3.0]),
  ],
  semi: [ // an articulated transport lorry: tractor and box trailer
    box([2.4, 2.45, 2.6], [6.8, 0, 1.75], PAINT),
    box([0.08, 2.2, 0.9], [8.02, 0, 2.35], GLASS),
    box([0.7, 2.3, 0.5], [7.7, 0, 0.75], CHROME),
    box([12.6, 2.55, 2.9], [-1.0, 0, 2.45], "#e7e9ec"),
    box([15.5, 0.6, 0.35], [0.6, 0, 0.75], DARK),
    ...wheels(16, 2.5, 0.52, [7.0, 5.4, 4.2, -5.0, -6.2, -7.4]),
  ],
  bus: [
    box([11.8, 2.5, 2.6], [0, 0, 1.75], PAINT),
    box([11.0, 2.54, 0.85], [-0.2, 0, 2.15], GLASS),
    box([0.08, 2.3, 1.3], [5.92, 0, 1.95], GLASS),
    ...wheels(11.8, 2.5, 0.5, [3.9, -3.3]),
  ],
};

/** Which vehicle a road carries, at random: mostly cars, lorries on main roads, buses on bus lanes. */
export function vehicleKind(roadClass, random = Math.random()) {
  if (roadClass === "busway") return random < 0.85 ? "bus" : "car";
  const heavy = roadClass === "motorway" || roadClass === "trunk" ? 2.2 : roadClass === "primary" || roadClass === "secondary" ? 1 : 0.35;
  if (random < 0.05 * heavy) return "semi";
  if (random < 0.11 * heavy) return "truck";
  if (random < 0.11 * heavy + 0.1) return "van";
  if (random < 0.11 * heavy + 0.1 + 0.025) return "bus";
  if (random < 0.11 * heavy + 0.1 + 0.025 + 0.09) return "pickup";
  return "car";
}

// Body colours in roughly the share they have on real roads: white, black, grey and silver most.
const CAR_COLOURS = [["#f4f4f2", 24], ["#1c1d20", 20], ["#7d8288", 16], ["#c4c8cc", 12], ["#1f3f8f", 9], ["#a3201f", 9],
  ["#2f5d3a", 3], ["#c89a2c", 2], ["#e06a1b", 2], ["#5a3a7a", 1], ["#4fa3c7", 2]];
const FLEET_COLOURS = { truck: ["#f4f4f2", "#c62828", "#1565c0", "#2e7d32", "#f9a825", "#37474f"],
  semi: ["#f4f4f2", "#b71c1c", "#0d47a1", "#1b5e20", "#ff8f00", "#263238", "#6a1b9a"],
  bus: ["#d32f2f", "#1976d2", "#f9a825", "#2e7d32", "#f4f4f2"], van: ["#f4f4f2", "#f4f4f2", "#9e9e9e", "#1565c0", "#c62828", "#212121"] };

/** A random paint colour (CSS) for a vehicle of `kind`. */
export function vehicleColour(kind, random = Math.random()) {
  const fleet = FLEET_COLOURS[kind];
  if (fleet) return fleet[Math.min(fleet.length - 1, Math.floor(random * fleet.length))];
  const total = CAR_COLOURS.reduce((sum, [, weight]) => sum + weight, 0);
  let r = random * total;
  for (const [colour, weight] of CAR_COLOURS) if ((r -= weight) < 0) return colour;
  return CAR_COLOURS[0][0];
}

const wing = (span, chord, at, color = PANEL) => box([chord, span, 0.06], at, color, { metal: 0.3, rough: 0.35 });

/** One model per kind of satellite, about life size (the view enlarges it to a minimum on-screen size). */
export const SATELLITES = {
  starlink: [ // a flat chassis, antenna tiles facing Earth, and one long wing of panels on each side
    box([4.1, 2.7, 0.22], [0, 0, 0], BODY, { metal: 0.3, rough: 0.45 }),
    box([3.9, 2.5, 0.06], [0, 0, 0.14], FOIL, { metal: 0.8, rough: 0.3 }),
    ...[-1.45, -0.48, 0.48, 1.45].flatMap((x) => [-0.62, 0.62].map((y) => box([0.86, 1.1, 0.07], [x, y, -0.14], DARK, { rough: 0.5 }))),
    ...[1, -1].flatMap((side) => [
      cylinder(0.08, 1.2, [0, side * 1.9, 0], CHROME, "y", 8, { metal: 0.8, rough: 0.3 }),
      box([3.9, 12.3, 0.04], [0, side * 8.6, 0], CHROME, { metal: 0.6, rough: 0.4 }),
      ...Array.from({ length: 12 }, (_, i) => box([3.7, 0.94, 0.07], [0, side * (2.97 + i * 1.024), 0], PANEL, { metal: 0.3, rough: 0.35 })),
    ]),
  ],
  oneweb: [
    box([1.0, 1.0, 1.2], [0, 0, 0], FOIL, { metal: 0.8, rough: 0.3 }),
    wing(2.6, 0.9, [0, 1.9, 0]), wing(2.6, 0.9, [0, -1.9, 0]),
    cylinder(0.25, 0.3, [0, 0, -0.75], DARK, "z", 8),
  ],
  gnss: [ // GPS, Galileo, GLONASS, BeiDou: a box, two wings, an antenna panel facing Earth
    box([1.8, 1.8, 1.8], [0, 0, 0], GOLD, { metal: 0.9, rough: 0.35 }),
    wing(5.2, 1.6, [0, 3.6, 0]), wing(5.2, 1.6, [0, -3.6, 0]),
    box([1.3, 1.3, 0.25], [0, 0, -1.05], BODY),
  ],
  telecom: [ // a geostationary relay: big body, long wings, dishes
    box([2.4, 2.4, 3.0], [0, 0, 0], GOLD, { metal: 0.9, rough: 0.35 }),
    wing(10, 2.2, [0, 6.4, 0]), wing(10, 2.2, [0, -6.4, 0]),
    cylinder(1.3, 0.2, [1.5, 0, 0.6], BODY, "x", 14), cylinder(1.0, 0.2, [-1.4, 0, 0.6], BODY, "x", 14),
  ],
  weather: [ // one wing and an instrument looking down
    box([2.2, 2.0, 2.6], [0, 0, 0], FOIL, { metal: 0.8, rough: 0.3 }),
    wing(6.5, 2.4, [0, 4.4, 0.3]),
    cylinder(0.55, 1.0, [0.4, 0, -1.7], DARK, "z", 10),
  ],
  imaging: [ // an Earth-imaging telescope satellite
    cylinder(0.9, 3.2, [0, 0, 0], FOIL, "z", 12, { metal: 0.8, rough: 0.3 }),
    cylinder(0.6, 0.4, [0, 0, -1.8], DARK, "z", 12),
    wing(3.4, 1.5, [0, 2.6, 0.6]), wing(3.4, 1.5, [0, -2.6, 0.6]),
  ],
  station: [ // a crewed station: truss, modules and array pairs
    box([0.9, 30, 0.9], [0, 0, 0], BODY),
    cylinder(2.1, 18, [0, 0, -2.4], BODY, "x", 12),
    cylinder(2.1, 8, [3, 0, -2.4], BODY, "y", 12),
    wing(16, 5, [0, 11, 0.8], GOLD), wing(16, 5, [0, -11, 0.8], GOLD),
    wing(16, 5, [0, 11, -0.8], GOLD), wing(16, 5, [0, -11, -0.8], GOLD),
  ],
  cubesat: [
    box([0.34, 0.1, 0.1], [0, 0, 0], FOIL, { metal: 0.7, rough: 0.35 }),
    wing(0.3, 0.3, [0, 0.21, 0]), wing(0.3, 0.3, [0, -0.21, 0]),
  ],
  rocket: [ // a spent upper stage
    cylinder(1.6, 9, [0, 0, 0], "#dfe2e5", "x", 12),
    cylinder(1.1, 1.4, [-5.1, 0, 0], DARK, "x", 10),
  ],
  debris: [
    box([1.2, 0.5, 0.15], [0, 0, 0], FOIL, { metal: 0.8, rough: 0.5 }),
    box([0.5, 0.9, 0.12], [0.5, 0.4, 0.1], DARK),
  ],
  generic: [
    box([1.6, 1.6, 1.6], [0, 0, 0], FOIL, { metal: 0.8, rough: 0.3 }),
    wing(4.2, 1.4, [0, 3.0, 0]), wing(4.2, 1.4, [0, -3.0, 0]),
  ],
};

/** Which satellite model suits an object, from its name, catalogue class layer and size (m) if known. */
export function satelliteKind(name = "", layerId = "", sizeMeters = null) {
  const n = String(name).toUpperCase();
  if (/\bR\/B\b|ROCKET BODY|\bCZ-|FALCON 9|DELTA|ATLAS|ARIANE|BREEZE|CENTAUR\b|FREGAT/.test(n)) return "rocket";
  if (/\bDEB\b|DEBRIS|FRAGMENT|COOLANT|\bDEB\)/.test(n) || layerId === "sat-debris") return "debris";
  if (/STARLINK|STARSH\b/.test(n) || layerId === "sat-starlink") return "starlink";
  if (/ONEWEB/.test(n)) return "oneweb";
  if (/\bISS\b(?! OBJECT)|ZARYA|SPACE STATION|TIANGONG|\bCSS\b|TIANHE|WENTIAN|MENGTIAN/.test(n) || layerId === "sat-stations") return "station";
  if (/NAVSTAR|\bGPS\b|GALILEO|GSAT0|GLONASS|COSMOS \d+ \(\d{3}K?\)|BEIDOU|\bQZS|IRNSS|NAVIC/.test(n) || layerId === "sat-gnss") return "gnss";
  if (/GOES|NOAA|METEOSAT|\bMSG\b|HIMAWARI|FENGYUN|\bFY-|METOP|ELEKTRO|INSAT-3D|GK-2A|SUOMI|JPSS/.test(n) || layerId === "sat-weather") return "weather";
  if (/SENTINEL|LANDSAT|WORLDVIEW|PLEIADES|SPOT \d|GAOFEN|SKYSAT|CARTOSAT|KOMPSAT|ICEYE|CAPELLA|TERRA\b|AQUA\b/.test(n) || layerId === "sat-imaging") return "imaging";
  if (/CUBESAT|FLOCK|LEMUR|DOVE|\bSPIRE\b/.test(n) || (Number(sizeMeters) > 0 && Number(sizeMeters) < 0.5)) return "cubesat";
  if (/INTELSAT|SES|EUTELSAT|ASTRA|INMARSAT|VIASAT|TELSTAR|ECHOSTAR|DIRECTV|ARABSAT|TURKSAT|CHINASAT|APSTAR|JCSAT|HISPASAT|THURAYA|IRIDIUM|GLOBALSTAR|ORBCOMM|O3B/.test(n) || layerId === "sat-telecom") return "telecom";
  return "generic";
}

// --- glTF ---------------------------------------------------------------------------------------

function hexToLinear(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => ((c / 255) <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
}

function boxGeometry({ size: [lx, ly, lz], at: [cx, cy, cz] }, out) {
  const faces = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  for (const n of faces) {
    const base = out.positions.length / 3;
    // Two in-face axes, ordered so the triangles wind counter-clockwise seen from outside.
    const u = n[0] ? [0, 1, 0] : [1, 0, 0];
    const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = [0, 1, 2].map((k) => (n[k] + su * u[k] + sv * v[k]) / 2);
      out.positions.push(cx + p[0] * lx, cy + p[1] * ly, cz + p[2] * lz);
      out.normals.push(...n);
    }
    out.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

function cylinderGeometry({ radius, length, at, axis, sides }, out) {
  // Build along x, then swap axes: x→axis.
  const map = axis === "y" ? ([x, y, z]) => [y, x, z] : axis === "z" ? ([x, y, z]) => [z, y, x] : (p) => p;
  const emit = (p, n) => {
    const q = map(p), m = map(n);
    out.positions.push(at[0] + q[0], at[1] + q[1], at[2] + q[2]);
    out.normals.push(...m);
  };
  const flip = axis === "y" || axis === "z"; // a swap of two axes mirrors: keep faces pointing out
  const tri = (a, b, c) => (flip ? out.indices.push(a, c, b) : out.indices.push(a, b, c));
  const h = length / 2;
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
    const base = out.positions.length / 3;
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
    emit([-h, radius * c0, radius * s0], [0, c0, s0]); emit([h, radius * c0, radius * s0], [0, c0, s0]);
    emit([h, radius * c1, radius * s1], [0, c1, s1]); emit([-h, radius * c1, radius * s1], [0, c1, s1]);
    tri(base, base + 3, base + 2); tri(base, base + 2, base + 1);
    for (const [x, nx] of [[h, 1], [-h, -1]]) { // the end caps
      const cap = out.positions.length / 3;
      emit([x, 0, 0], [nx, 0, 0]); emit([x, radius * c0, radius * s0], [nx, 0, 0]); emit([x, radius * c1, radius * s1], [nx, 0, 0]);
      nx > 0 ? tri(cap, cap + 1, cap + 2) : tri(cap, cap + 2, cap + 1);
    }
  }
}

function meshGeometry({ positions, normals, indices }, out) {
  const base = out.positions.length / 3;
  for (const value of positions) out.positions.push(value);
  for (const value of normals) out.normals.push(value);
  for (const index of indices) out.indices.push(base + index);
}
const GEOMETRY = { box: boxGeometry, cyl: cylinderGeometry, mesh: meshGeometry };

function base64(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return typeof btoa === "function" ? btoa(text) : Buffer.from(bytes).toString("base64");
}

/**
 * One merged mesh of `parts` for instanced drawing: positions and normals (Float32, xyz), colours (sRGB
 * bytes, rgba, with alpha 255 marking PAINT parts that take the instance colour), Uint16 indices, and the
 * model's length along x (metres), which sets how far it must grow to stay visible from afar.
 */
export function buildMesh(parts) {
  const out = { positions: [], normals: [], indices: [] };
  const colors = [];
  for (const part of parts) {
    const before = out.positions.length / 3;
    GEOMETRY[part.kind](part, out);
    const n = parseInt(part.color.slice(1), 16);
    const rgba = [(n >> 16) & 255, (n >> 8) & 255, n & 255, part.color === PAINT ? 255 : 0];
    for (let i = before; i < out.positions.length / 3; i++) colors.push(...rgba);
  }
  let minX = Infinity, maxX = -Infinity;
  for (let i = 0; i < out.positions.length; i += 3) { minX = Math.min(minX, out.positions[i]); maxX = Math.max(maxX, out.positions[i]); }
  return {
    positions: new Float32Array(out.positions), normals: new Float32Array(out.normals),
    colors: new Uint8Array(colors), indices: new Uint16Array(out.indices), length: maxX - minX,
  };
}

/**
 * A self-contained glTF 2.0 (JSON, buffer inline) of `parts`, one primitive per colour and finish. `nodes` names
 * the pieces that move on their own ({ name, translation, scale }); a part says which one it is on (`node`, an index).
 */
export function buildGltf(parts, nodes = [{}]) {
  const groups = new Map();
  for (const part of parts) {
    const key = `${part.node ?? 0}|${part.color}|${part.metal ?? 0}|${part.rough ?? 0.7}|${part.emissive ?? 0}`;
    if (!groups.has(key)) groups.set(key, { part, positions: [], normals: [], indices: [] });
    const group = groups.get(key);
    GEOMETRY[part.kind](part, group);
  }
  const chunks = [], bufferViews = [], accessors = [], materials = [], meshes = nodes.map(() => ({ primitives: [] }));
  let offset = 0;
  const view = (typed, target) => {
    const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
    const pad = (4 - (bytes.length % 4)) % 4;
    chunks.push(bytes, new Uint8Array(pad));
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target });
    offset += bytes.length + pad;
    return bufferViews.length - 1;
  };
  for (const { part, positions, normals, indices } of groups.values()) {
    const pos = new Float32Array(positions), nor = new Float32Array(normals);
    const idx = positions.length / 3 > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], pos[i + k]); max[k] = Math.max(max[k], pos[i + k]); }
    accessors.push({ bufferView: view(pos, 34962), componentType: 5126, count: pos.length / 3, type: "VEC3", min, max });
    accessors.push({ bufferView: view(nor, 34962), componentType: 5126, count: nor.length / 3, type: "VEC3" });
    accessors.push({ bufferView: view(idx, 34963), componentType: idx instanceof Uint32Array ? 5125 : 5123, count: idx.length, type: "SCALAR" });
    const colour = hexToLinear(part.color);
    materials.push({
      pbrMetallicRoughness: { baseColorFactor: [...colour, 1], metallicFactor: part.metal ?? 0, roughnessFactor: part.rough ?? 0.7 },
      ...(part.emissive ? { emissiveFactor: colour.map((c) => c * part.emissive) } : {}),
    });
    meshes[part.node ?? 0].primitives.push({ attributes: { POSITION: accessors.length - 3, NORMAL: accessors.length - 2 }, indices: accessors.length - 1, material: materials.length - 1 });
  }
  const buffer = new Uint8Array(offset);
  let at = 0;
  for (const chunk of chunks) { buffer.set(chunk, at); at += chunk.length; }
  return {
    asset: { version: "2.0", generator: "Panopta boxmodels" },
    scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes: nodes.map((node, i) => ({ ...node, mesh: i })), meshes,
    materials, accessors, bufferViews,
    buffers: [{ byteLength: buffer.length, uri: `data:application/octet-stream;base64,${base64(buffer)}` }],
  };
}

const urls = new Map();
/** A data URL of the glTF for `parts` (or a function that makes them), made once per name: the URL lets Cesium share it. */
export function modelUrl(name, parts, nodes) {
  if (!urls.has(name)) urls.set(name, `data:model/gltf+json;base64,${base64(new TextEncoder().encode(JSON.stringify(buildGltf(typeof parts === "function" ? parts() : parts, nodes))))}`);
  return urls.get(name);
}
