// Procedural 3D models, built in code and handed to Cesium as binary glTF (no downloaded assets).
// Model space follows Cesium's convention after the glTF Y-up conversion: +X forward, +Z up.

function geometry() {
  const tris = []; // x,y,z (meters: x right, y forward, z up), r,g,b
  const tri = (a, b, c, color) => { for (const p of [a, b, c]) tris.push(...p, ...color); };
  const quad = (a, b, c, d, color) => { tri(a, b, c, color); tri(a, c, d, color); };
  const body = (rings, color, x0 = 0, z0 = 0, sides = 16) => {
    for (let i = 0; i < rings.length - 1; i++) {
      const [y1, r1, h1] = rings[i], [y2, r2, h2] = rings[i + 1];
      for (let k = 0; k < sides; k++) {
        const a1 = (k / sides) * Math.PI * 2, a2 = ((k + 1) / sides) * Math.PI * 2;
        const p = (y, r, h, a) => [x0 + Math.cos(a) * r, y, z0 + h + Math.sin(a) * r];
        quad(p(y1, r1, h1, a1), p(y1, r1, h1, a2), p(y2, r2, h2, a2), p(y2, r2, h2, a1), color);
      }
    }
  };
  const plate = (outline, z, t, color) => {
    const top = outline.map(([x, y]) => [x, y, z + t / 2]), bottom = outline.map(([x, y]) => [x, y, z - t / 2]);
    for (let i = 1; i < outline.length - 1; i++) { tri(top[0], top[i], top[i + 1], color); tri(bottom[0], bottom[i + 1], bottom[i], color); }
    for (let i = 0; i < outline.length; i++) {
      const j = (i + 1) % outline.length;
      quad(top[i], bottom[i], bottom[j], top[j], color);
    }
  };
  // Axis-aligned box centred on (cx, cy, cz) with half-sizes (sx, sy, sz).
  const box = (cx, cy, cz, sx, sy, sz, color) => {
    const v = (x, y, z) => [cx + x * sx, cy + y * sy, cz + z * sz];
    quad(v(-1, -1, 1), v(1, -1, 1), v(1, 1, 1), v(-1, 1, 1), color);
    quad(v(-1, -1, -1), v(-1, 1, -1), v(1, 1, -1), v(1, -1, -1), color);
    quad(v(-1, -1, -1), v(1, -1, -1), v(1, -1, 1), v(-1, -1, 1), color);
    quad(v(-1, 1, -1), v(-1, 1, 1), v(1, 1, 1), v(1, 1, -1), color);
    quad(v(1, -1, -1), v(1, 1, -1), v(1, 1, 1), v(1, -1, 1), color);
    quad(v(-1, -1, -1), v(-1, -1, 1), v(-1, 1, 1), v(-1, 1, -1), color);
  };
  // A vertical plate (fin, sail, mast) in the forward/up plane at sideways offset x0. The outline is
  // [forward, up] pairs and must be convex.
  const fin = (outline, x0, t, color) => {
    const start = tris.length;
    plate(outline, x0, t, color);
    for (let i = start; i < tris.length; i += 6) {
      const x = tris[i], y = tris[i + 1], z = tris[i + 2];
      tris[i] = z; tris[i + 1] = x; tris[i + 2] = y;
    }
  };
  return { tris, tri, quad, body, plate, box, fin };
}

const WHITE = [0.94, 0.95, 0.97], GREY = [0.66, 0.69, 0.73], DARK = [0.22, 0.24, 0.28], GLASS = [0.08, 0.12, 0.18];
const mirror = (outline, side) => (side > 0 ? outline : [...outline].reverse()).map(([x, y]) => [x * side, y]);

/**
 * A jet or turboprop from a few dimensions (metres). Nose at +y.
 * engines: "wing2" | "wing4" | "rear" | "prop2" | "nose-prop" | "none"
 */
function plane({ length, radius, span, sweep = 0.35, chord, wingZ = -0.6 * radius, engines = "wing2", tTail = false,
  livery = [0.36, 0.86, 1], tail = 0.3, fuselage = WHITE }) {
  const { tris, body, plate, fin } = geometry();
  const L = length / 2, r = radius;
  body([[L, 0.05 * r, 0.15 * r], [L - 0.6 * r, 0.55 * r, 0.08 * r], [L - 1.6 * r, 0.95 * r, 0], [L - 2.5 * r, r, 0],
    [-L + 4 * r, r, 0], [-L + 1.6 * r, 0.6 * r, 0.3 * r], [-L, 0.1 * r, 0.6 * r]], fuselage);
  body([[L - 1.1 * r, 0.72 * r, 0.32 * r], [L - 1.7 * r, 0.86 * r, 0.28 * r]], GLASS, 0, 0, 16);
  const root = chord, tip = chord * 0.35, y0 = length * 0.12, back = span * sweep;
  for (const side of [1, -1]) {
    plate(mirror([[r * 0.8, y0], [span, y0 - back], [span, y0 - back - tip], [r * 0.8, y0 - root]], side), wingZ, Math.max(0.12, r * 0.18), GREY);
    // Tailplane: on top of the fin for T-tails.
    const ts = span * tail, ty = -L + 2.4 * r, tz = tTail ? r * 3.4 : r * 0.35;
    plate(mirror([[r * 0.4, ty + r * 0.4], [ts, ty - ts * sweep], [ts, ty - ts * sweep - root * 0.3], [r * 0.4, ty - root * 0.45]], side), tz, Math.max(0.1, r * 0.12), GREY);
    if (engines === "wing2" || engines === "wing4") {
      const spots = engines === "wing4" ? [0.33, 0.62] : [0.36];
      for (const f of spots) {
        const ex = span * f, ey = y0 - back * f + r * 0.9, er = r * 0.42;
        body([[ey + er * 2.2, er * 0.82, 0], [ey + er * 1.8, er, 0], [ey - er * 1.6, er * 0.92, 0], [ey - er * 2.4, er * 0.5, 0]], DARK, ex * side, wingZ - er * 1.05, 12);
      }
    } else if (engines === "rear") {
      const er = r * 0.42;
      body([[-L + 6 * r, er * 0.8, 0], [-L + 5.6 * r, er, 0], [-L + 3.4 * r, er * 0.9, 0], [-L + 2.9 * r, er * 0.5, 0]], DARK, (r + er * 1.25) * side, r * 0.25, 12);
    } else if (engines === "prop2") {
      const ex = span * 0.32, ey = y0 - back * 0.32, er = r * 0.38;
      body([[ey + er * 3, er * 0.5, 0], [ey + er * 2.4, er, 0], [ey - er * 2.5, er * 0.8, 0], [ey - er * 3.5, er * 0.3, 0]], DARK, ex * side, wingZ, 10);
      // A blurred propeller disc.
      body([[ey + er * 3.05, er * 3.4, 0], [ey + er * 2.95, er * 3.4, 0]], [0.55, 0.58, 0.62], ex * side, wingZ, 14);
    }
  }
  if (engines === "nose-prop") body([[L + 0.08, r * 2.6, 0], [L, r * 2.6, 0]], [0.55, 0.58, 0.62], 0, 0, 14);
  const finHeight = tTail ? r * 3.4 : r * 3.3;
  fin([[-L + 5.2 * r, r * 0.8], [-L + 1.2 * r, finHeight + r * 0.3], [-L + 0.2 * r, finHeight + r * 0.3], [-L + 0.6 * r, r * 0.7]], 0, Math.max(0.1, r * 0.14), livery);
  return tris;
}

/** A helicopter about 15 m long with a main and a tail rotor. */
export function helicopter({ livery = [0.95, 0.42, 0.2] } = {}) {
  const { tris, body, plate, fin, box } = geometry();
  body([[3.4, 0.1, 0.4], [3.0, 0.9, 0.2], [1.6, 1.25, 0.2], [-1.2, 1.2, 0.25], [-2.4, 0.75, 0.55], [-3, 0.35, 0.75]], livery);
  body([[2.9, 0.72, 0.55], [2.2, 1.0, 0.5]], GLASS, 0, 0, 14);
  body([[-2.8, 0.38, 0.75], [-8.4, 0.16, 0.95]], livery, 0, 0, 10);
  fin([[-7.6, 0.8], [-8.6, 2.6], [-9.1, 2.6], [-8.8, 0.8]], 0, 0.12, livery);
  body([[-8.6, 1.3, 1.1], [-8.7, 1.3, 1.1]], [0.55, 0.58, 0.62], 0.25, 0, 12); // tail rotor disc (approx.)
  box(0, 0.2, 1.55, 0.35, 0.6, 0.25, DARK); // mast
  body([[0.25, 0.1, 1.85], [0.15, 6.4, 1.85]], [0.5, 0.53, 0.57], 0, 0, 20); // main rotor disc
  for (const side of [1, -1]) plate(mirror([[0.9, 1.2], [1.0, 1.2], [1.0, -1.6], [0.9, -1.6]], side), -1.35, 0.1, DARK); // skids
  return tris;
}

/** A twin-tail fighter about 18 m long with a cropped delta wing. */
export function fighter() {
  const { tris, body, plate, fin } = geometry();
  const COLOR = [0.5, 0.55, 0.6];
  body([[9, 0.05, 0.2], [7, 0.55, 0.1], [4, 0.95, 0], [-6, 1.0, 0], [-8.6, 0.75, 0], [-9, 0.6, 0]], COLOR);
  body([[5.6, 0.45, 0.75], [3.2, 0.55, 0.7]], GLASS, 0, 0, 14);
  for (const side of [1, -1]) {
    plate(mirror([[0.9, 3.5], [6.5, -3.5], [6.5, -5.2], [0.9, -5.5]], side), -0.1, 0.18, COLOR);
    plate(mirror([[0.9, -6.2], [3.6, -8.2], [3.6, -9], [0.9, -9]], side), 0, 0.12, COLOR);
    fin([[-5.2, 0.6], [-7.8, 3.6], [-8.8, 3.6], [-8.4, 0.6]], 1.35 * side, 0.12, COLOR);
  }
  return tris;
}

// --- Ships (metres, bow at +y, waterline at z = 0) ---------------------------------------------

function hull(add, length, beam, freeboard, color, bow = 0.16) {
  const L = length / 2, B = beam / 2;
  // Two convex pieces: the parallel body and the pointed bow.
  add.plate([[-B, -L], [B, -L], [B, L - length * bow], [-B, L - length * bow]], freeboard / 2 - 1, freeboard + 2, color);
  add.plate([[-B, L - length * bow], [B, L - length * bow], [0, L]], freeboard / 2 - 1, freeboard + 2, color);
}

const SHIP = {
  cargo: () => {
    const g = geometry();
    hull(g, 120, 20, 8, [0.2, 0.26, 0.38]);
    for (let i = 0; i < 4; i++) g.box(0, 34 - i * 20, 9, 7.5, 7, 1.2, [0.55, 0.36, 0.22]); // hatch covers
    g.box(0, -48, 15, 9, 7, 7, WHITE); // accommodation aft
    g.box(0, -50, 23.5, 3, 2, 1.5, DARK);
    for (const side of [1, -1]) g.box(4 * side, 22, 16, 0.4, 0.4, 8, [0.85, 0.7, 0.2]); // cranes
    return g.tris;
  },
  container: () => {
    const g = geometry();
    hull(g, 200, 32, 10, [0.12, 0.14, 0.2]);
    const colors = [[0.75, 0.2, 0.2], [0.2, 0.45, 0.75], [0.85, 0.6, 0.18], [0.25, 0.6, 0.35], [0.6, 0.62, 0.66]];
    let n = 0;
    for (let i = 0; i < 9; i++) for (let j = 0; j < 3; j++) g.box((j - 1) * 9.5, 70 - i * 15, 13 + (i % 3) * 0.6, 4.6, 6.8, 3 + (i % 2), colors[n++ % colors.length]);
    g.box(0, -78, 22, 13, 6, 12, WHITE);
    return g.tris;
  },
  tanker: () => {
    const g = geometry();
    hull(g, 180, 32, 9, [0.5, 0.12, 0.1], 0.12);
    g.box(0, 5, 9.6, 14, 75, 0.6, [0.3, 0.35, 0.3]); // deck
    g.box(0, 10, 11.2, 1.2, 65, 1, [0.7, 0.72, 0.74]); // pipe rack
    g.box(0, -78, 17, 13, 6, 8, WHITE);
    g.box(0, -82, 27, 2.5, 2, 2.5, DARK);
    return g.tris;
  },
  passenger: () => {
    const g = geometry();
    hull(g, 110, 20, 6, WHITE, 0.2);
    for (let k = 0; k < 4; k++) g.box(0, -4 - k * 2, 9 + k * 3, 9.4 - k * 1.2, 40 - k * 6, 1.5, k % 2 ? WHITE : [0.75, 0.82, 0.9]);
    g.box(0, -10, 23, 2.2, 3, 3, [0.15, 0.35, 0.65]); // funnel
    return g.tris;
  },
  tug: () => {
    const g = geometry();
    hull(g, 28, 9, 3, [0.15, 0.2, 0.3], 0.25);
    g.box(0, 3, 5.5, 3, 4, 2.5, [0.95, 0.55, 0.15]);
    g.box(0, 3.5, 8.8, 2.2, 2.5, 0.8, GLASS);
    g.box(0, -2, 9, 0.6, 0.6, 3, DARK);
    return g.tris;
  },
  fishing: () => {
    const g = geometry();
    hull(g, 24, 7, 3, [0.65, 0.18, 0.15], 0.22);
    g.box(0, 3, 5, 2.6, 3, 2, WHITE);
    g.box(0, -6, 9, 0.2, 0.2, 6, DARK);
    g.fin([[-6, 3], [-11, 11], [-11.4, 11], [-6.4, 3]], 0, 0.1, DARK); // boom
    return g.tris;
  },
  sailboat: () => {
    const g = geometry();
    hull(g, 12, 3.8, 1.3, WHITE, 0.3);
    g.box(0, 0.5, 15, 0.12, 0.12, 13, GREY);
    g.fin([[0.4, 2.4], [0.4, 27], [-4.8, 2.4]], 0, 0.06, [0.97, 0.97, 0.94]);
    g.fin([[0.9, 3.5], [5.6, 1.8], [0.9, 24]], 0, 0.05, [0.92, 0.93, 0.95]);
    return g.tris;
  },
};

/** Model length in metres of each ship shape, for scaling to a vessel's reported length. */
export const SHIP_LENGTH = { cargo: 120, container: 200, tanker: 180, passenger: 110, tug: 28, fishing: 24, sailboat: 12 };

const AIRCRAFT = {
  narrowbody: () => airliner(),
  widebody: () => plane({ length: 64, radius: 3, span: 30, chord: 10, engines: "wing2", livery: [0.2, 0.45, 0.85] }),
  jumbo: () => plane({ length: 70, radius: 3.3, span: 32, chord: 11, engines: "wing4", livery: [0.85, 0.25, 0.25] }),
  regional: () => plane({ length: 32, radius: 1.5, span: 14, chord: 4.2, engines: "rear", tTail: true, livery: [0.3, 0.7, 0.5] }),
  bizjet: () => plane({ length: 18, radius: 0.95, span: 9, chord: 2.8, engines: "rear", tTail: true, livery: [0.6, 0.62, 0.68] }),
  turboprop: () => plane({ length: 25, radius: 1.3, span: 14, sweep: 0.05, chord: 2.6, wingZ: 1.1, engines: "prop2", tTail: true, livery: [0.95, 0.6, 0.15] }),
  light: () => plane({ length: 8, radius: 0.6, span: 5.5, sweep: 0, chord: 1.5, wingZ: 0.65, engines: "nose-prop", tail: 0.4, livery: [0.85, 0.2, 0.2] }),
  helicopter: () => helicopter(),
  fighter: () => fighter(),
};

const urls = new Map();
/** A blob URL for a fleet model, built once per kind. */
export function modelUrl(kind) {
  if (!urls.has(kind)) {
    const build = AIRCRAFT[kind] ?? SHIP[kind] ?? AIRCRAFT.narrowbody;
    urls.set(kind, toGlb(build()));
  }
  return urls.get(kind);
}

// ICAO type designators (doc 8643) grouped by shape. Prefix rules cover families.
const WIDE = /^(A30|A31|A33|A34|A35|A38|B76|B77|B78|IL96|MD11|DC10|L101|C17$|C5$|C5M$|K35R|KC10|A400|AN12|AN22)/;
const JUMBO = /^(B74|A34[2-6]|A38|IL96|AN124|AN225|C5$|C5M$)/;
const REGIONAL = /^(CRJ|E1[3-9]|E14|E17|E19|E75|E29|ERJ|F70|F100|RJ|B46|SU95|ARJ|MRJ)/;
const TURBOPROP = /^(AT[4-7]|DH8|DHC|SF34|SB20|JS3|JS4|B190|BE20|BE30|BE35|BE9|PC12|PC6|C208|C130|C30J|L410|D228|SW4|E120|AN26|AN32|Y12|MA60|F50|P180|TBM|KODI|BE99|C212|CN35|C295)/;
const BIZJET = /^(C25|C50|C51|C52|C55|C56|C65|C68|C75|CL30|CL35|CL60|GL|G1|G2|G3|G4|G5|G6|G7|GLEX|GLF|LJ|FA|F2TH|F900|E50|E55|E54|H25|PRM|HDJT|PC24|SF50|BE40|EA50)/;
const LIGHT = /^(C1[5-9]|C17[0-9]|C18|C20|C21|PA|SR2|DA4|DA2|M20|BE3[3-6]|BE5|BE7|P28|DR4|TB|AA5|RV|J3|CUB|ULAC|GLID|ZZZZ)/;
const HELI = /^(H|EC|AS3|AS5|AS6|B06|B07|B212|B412|B429|B505|R22|R44|R66|S76|S92|A109|A119|A139|A169|A189|AW|MI|KA|UH|NH90|EH10|CH|AH|MH)/;
const FIGHTER = /^(F1[4-8]|F22|F35|FA18|EUFI|RFAL|GRIF|SU2|SU3|SU5|MIG|J10|J20|JF17|TOR|HAWK|T38|M346|L39|A10|AV8|MIR2|F2|F5|F4|F16|F15)/;

/** Fleet shape for an aircraft from its ICAO type and ADS-B emitter category. */
export function aircraftKind(type, category) {
  const t = String(type ?? "").toUpperCase().trim();
  const c = String(category ?? "").toUpperCase().trim();
  if (c === "A7" || (t && HELI.test(t) && !/^(H25|HDJT|HA4)/.test(t))) return "helicopter";
  if (t && FIGHTER.test(t)) return "fighter";
  if (t && JUMBO.test(t)) return "jumbo";
  if (t && WIDE.test(t)) return "widebody";
  if (t && REGIONAL.test(t)) return "regional";
  if (t && TURBOPROP.test(t)) return "turboprop";
  if (t && BIZJET.test(t)) return "bizjet";
  if (t && LIGHT.test(t)) return "light";
  if (c === "A1") return "light";
  if (c === "A2") return "bizjet";
  if (c === "A5") return "widebody";
  if (c === "A6") return "fighter";
  if (c === "B1" || c === "B4") return "light";
  return "narrowbody";
}

/** Fleet shape for a vessel from its AIS ship type label (see feeds/geo.ais_ship_type) and length. */
export function shipKind(type, length) {
  const t = String(type ?? "").toLowerCase();
  const metres = Number(length);
  if (/sailing|pleasure/.test(t)) return Number.isFinite(metres) && metres > 30 ? "passenger" : "sailboat";
  if (/fishing/.test(t)) return "fishing";
  if (/tug|towing|pilot|tender|rescue|law|dredg|diving|anti-pollution|medical|military/.test(t)) return "tug";
  if (/passenger|high-speed/.test(t)) return "passenger";
  if (/tanker/.test(t)) return "tanker";
  if (/cargo/.test(t)) return Number.isFinite(metres) && metres > 220 ? "container" : "cargo";
  if (Number.isFinite(metres)) return metres < 20 ? "sailboat" : metres < 45 ? "tug" : metres > 220 ? "container" : "cargo";
  return "cargo";
}

/** A twin-engine airliner, about 50 m long. */
export function airliner({ livery = [0.36, 0.86, 1] } = {}) {
  const { tris, body, plate } = geometry();
  const WHITE = [0.94, 0.95, 0.97], GREY = [0.66, 0.69, 0.73], DARK = [0.22, 0.24, 0.28], GLASS = [0.08, 0.12, 0.18];
  body([[24.5, 0.05, 0.35], [23.4, 1.0, 0.2], [21.5, 1.85, 0.05], [18, 2.05, 0], [-15, 2.05, 0], [-20, 1.55, 0.5], [-24, 0.65, 1.25], [-25.6, 0.12, 1.55]], WHITE);
  // Cockpit windows: a dark band near the nose.
  body([[22.6, 1.42, 0.62], [21.4, 1.72, 0.55]], GLASS, 0, 0, 16);
  for (const side of [1, -1]) {
    const wing = [[1.6 * side, 4], [17.8 * side, -7.5], [17.8 * side, -9.3], [1.6 * side, -4.6]];
    plate(side > 0 ? wing : [...wing].reverse(), -0.9, 0.5, GREY);
    plate([[17.6 * side, -7.4], [18.2 * side, -7.6], [18.6 * side, -9.9], [17.9 * side, -9.7]], 0.3, 0.2, livery);
    const tail = [[0.8 * side, -19.6], [7.2 * side, -23.9], [7.2 * side, -25.1], [0.8 * side, -24.1]];
    plate(side > 0 ? tail : [...tail].reverse(), 1.15, 0.3, GREY);
    body([[3.9, 0.95, 0], [3.1, 1.3, 0], [-0.9, 1.2, 0], [-1.9, 0.62, 0]], DARK, 6.3 * side, -2.15, 12);
  }
  // Fin in the yz plane: build flat, then turn x → z.
  const start = tris.length;
  plate([[-17.5, 2], [-24.5, 10.6], [-26.9, 10.6], [-25.7, 1.4]], 0, 0.35, livery);
  for (let i = start; i < tris.length; i += 6) {
    const x = tris[i], y = tris[i + 1], z = tris[i + 2];
    tris[i] = z; tris[i + 1] = x; tris[i + 2] = y;
  }
  return tris;
}

/** A small satellite: a gold bus with two solar wings. */
export function satelliteModel() {
  const { tris, quad, plate } = geometry();
  const GOLD = [0.86, 0.68, 0.3], PANEL = [0.12, 0.2, 0.42];
  const box = (sx, sy, sz, color) => {
    const v = (x, y, z) => [x * sx, y * sy, z * sz];
    quad(v(-1, -1, 1), v(1, -1, 1), v(1, 1, 1), v(-1, 1, 1), color);
    quad(v(-1, -1, -1), v(-1, 1, -1), v(1, 1, -1), v(1, -1, -1), color);
    quad(v(-1, -1, -1), v(1, -1, -1), v(1, -1, 1), v(-1, -1, 1), color);
    quad(v(-1, 1, -1), v(-1, 1, 1), v(1, 1, 1), v(1, 1, -1), color);
    quad(v(1, -1, -1), v(1, 1, -1), v(1, 1, 1), v(1, -1, 1), color);
    quad(v(-1, -1, -1), v(-1, -1, 1), v(-1, 1, 1), v(-1, 1, -1), color);
  };
  box(1.2, 1.2, 1.4, GOLD);
  plate([[1.4, -1], [7, -1], [7, 1], [1.4, 1]], 0, 0.08, PANEL);
  plate([[-1.4, -1], [-1.4, 1], [-7, 1], [-7, -1]], 0, 0.08, PANEL);
  return tris;
}

/** Packs triangles (x right, y forward, z up) into a GLB that Cesium shows facing +X, up +Z. */
export function toGlb(tris) {
  const count = tris.length / 6;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    const x = tris[i * 6], y = tris[i * 6 + 1], z = tris[i * 6 + 2];
    // glTF is Y-up and Cesium turns it to Z-up as (gx, -gz, gy); we want forward=+X, up=+Z, left=+Y,
    // so glTF = (forward, up, right) = (y, z, x).
    const g = [y, z, x];
    positions.set(g, i * 3);
    colors.set([tris[i * 6 + 3], tris[i * 6 + 4], tris[i * 6 + 5]], i * 3);
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], g[k]); max[k] = Math.max(max[k], g[k]); }
  }
  // Flat normals per triangle.
  for (let t = 0; t < count; t += 3) {
    const a = positions.subarray(t * 3, t * 3 + 3), b = positions.subarray(t * 3 + 3, t * 3 + 6), c = positions.subarray(t * 3 + 6, t * 3 + 9);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(...n) || 1;
    n = n.map((value) => value / length);
    for (let k = 0; k < 3; k++) normals.set(n, (t + k) * 3);
  }
  const bin = new Uint8Array(positions.byteLength * 3);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(normals.buffer), positions.byteLength);
  bin.set(new Uint8Array(colors.buffer), positions.byteLength * 2);
  const view = (offset) => ({ buffer: 0, byteOffset: offset, byteLength: positions.byteLength, target: 34962 });
  const json = {
    asset: { version: "2.0", generator: "Panopta procedural models" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, material: 0, mode: 4 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0.35, roughnessFactor: 0.45 }, doubleSided: true }],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [view(0), view(positions.byteLength), view(positions.byteLength * 2)],
    accessors: [
      { bufferView: 0, componentType: 5126, count, type: "VEC3", min, max },
      { bufferView: 1, componentType: 5126, count, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count, type: "VEC3" },
    ],
  };
  let text = JSON.stringify(json);
  while (text.length % 4) text += " ";
  const jsonBytes = new TextEncoder().encode(text);
  const total = 12 + 8 + jsonBytes.length + 8 + bin.byteLength;
  const out = new ArrayBuffer(total);
  const dv = new DataView(out);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(out, 20, jsonBytes.length).set(jsonBytes);
  const binStart = 20 + jsonBytes.length;
  dv.setUint32(binStart, bin.byteLength, true);
  dv.setUint32(binStart + 4, 0x004e4942, true);
  new Uint8Array(out, binStart + 8).set(bin);
  return URL.createObjectURL(new Blob([out], { type: "model/gltf-binary" }));
}

let airlinerUrl = null;
export function airlinerUrlOnce() {
  airlinerUrl ??= toGlb(airliner());
  return airlinerUrl;
}

let satelliteUrl = null;
export function satelliteUrlOnce() {
  satelliteUrl ??= toGlb(satelliteModel());
  return satelliteUrl;
}
