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
  return { tris, tri, quad, body, plate };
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
