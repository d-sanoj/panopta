// The detailed road vehicles of the traffic simulation: Panopta's own models, read from their files into the flat
// arrays that vehicles3d.js draws by the thousand. These six files are quantized but not compressed further, so a few
// lines read them; Cesium's own reader gives a whole Model for each, far too much for a street full of cars.

const FOLDER = new URL("../models/fleet/", import.meta.url).href;
const PATIENCE = 20000; // ms for each file

/** Kind of vehicle → its file and the colour of its bodywork there, which gives way to each vehicle's own paint. */
export const DETAILED = {
  car: { file: "road/car.glb", paint: "#ed4042" }, van: { file: "road/van.glb", paint: "#f5f8fa" },
  pickup: { file: "road/pickup-truck.glb", paint: "#16b7b0" }, truck: { file: "road/box-truck.glb", paint: "#ff762a" },
  semi: { file: "road/articulated-truck.glb", paint: "#0d60ac" }, bus: { file: "transit/city-bus.glb", paint: "#16b7b0" },
};

const ARRAYS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const PARTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const FULL = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }; // what a normalized whole number is divided by
const toScreen = (value) => Math.round(255 * (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055));

/**
 * One mesh out of a GLB: { positions, normals, colors, indices, length }, turned to x forward, y left, z up in metres.
 * Colours come as the screen takes them; alpha is 255 where the bodywork is, which the renderer gives its own paint.
 */
export function readMesh(buffer, paint) {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error("not a GLB file");
  const jsonBytes = view.getUint32(12, true), gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonBytes))), start = 28 + jsonBytes;
  if (gltf.extensionsRequired?.some((name) => !/^KHR_mesh_quantization$/.test(name))) throw new Error(`needs ${gltf.extensionsRequired}`);
  const node = gltf.nodes.find((one) => one.mesh !== undefined), { attributes, indices } = gltf.meshes[node.mesh].primitives[0];
  const read = (at) => {
    const { bufferView, byteOffset = 0, componentType, count, type, normalized } = gltf.accessors[at], from = gltf.bufferViews[bufferView];
    const Kind = ARRAYS[componentType], parts = PARTS[type], step = (from.byteStride ?? parts * Kind.BYTES_PER_ELEMENT) / Kind.BYTES_PER_ELEMENT;
    const offset = start + (from.byteOffset ?? 0) + byteOffset, raw = new Kind(buffer, offset, step * (count - 1) + parts), out = new Float64Array(count * parts);
    for (let i = 0; i < count; i++) for (let k = 0; k < parts; k++) out[i * parts + k] = normalized ? raw[i * step + k] / FULL[componentType] : raw[i * step + k];
    return { out, count, parts };
  };
  const at = read(attributes.POSITION), facing = read(attributes.NORMAL), tint = read(attributes.COLOR_0);
  const { scale = [1, 1, 1], translation = [0, 0, 0] } = node, body = [1, 3, 5].map((i) => parseInt(paint.slice(i, i + 2), 16));
  const positions = new Float32Array(at.count * 3), normals = new Float32Array(at.count * 3), colors = new Uint8Array(at.count * 4);
  let front = -Infinity, back = Infinity;
  for (let i = 0; i < at.count; i++) {
    // The files have the nose on +Z, the left side on +X and the roof on +Y.
    for (const [to, from] of [[0, 2], [1, 0], [2, 1]]) {
      positions[i * 3 + to] = at.out[i * 3 + from] * scale[from] + translation[from];
      normals[i * 3 + to] = facing.out[i * 3 + from];
    }
    front = Math.max(front, positions[i * 3]); back = Math.min(back, positions[i * 3]);
    const seen = [0, 1, 2].map((k) => toScreen(tint.out[i * tint.parts + k])), painted = seen.every((value, k) => Math.abs(value - body[k]) <= 4);
    colors.set(painted ? [242, 242, 242, 255] : [...seen, 0], i * 4);
  }
  return { positions, normals, colors, indices: Uint16Array.from(read(indices).out), length: front - back };
}

/** Every detailed vehicle that could be had: kind → mesh. One that fails is left out, and its simple shape stays. */
export async function loadDetailed() {
  const meshes = await Promise.all(Object.entries(DETAILED).map(async ([kind, { file, paint }]) => {
    try {
      const reply = await fetch(FOLDER + file, { signal: AbortSignal.timeout(PATIENCE) });
      if (!reply.ok) throw new Error(`answered ${reply.status}`);
      return [kind, readMesh(await reply.arrayBuffer(), paint)];
    } catch (error) {
      console.warn(`The detailed ${kind} could not load; a simple shape stands in.`, error);
      return null;
    }
  }));
  return new Map(meshes.filter(Boolean));
}
