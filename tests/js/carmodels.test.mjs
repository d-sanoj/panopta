// The detailed vehicles of the traffic simulation, read from the real files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VEHICLES } from "../../app/views/static/earth/boxmodels.js";
import { DETAILED, loadDetailed, readMesh } from "../../app/views/static/earth/carmodels.js";

const bytes = (file) => new Uint8Array(readFileSync(new URL(`../../app/views/static/models/fleet/${file}`, import.meta.url))).buffer;

test("every kind of vehicle has a detailed model that stands on the road, faces forward and takes paint", () => {
  assert.deepEqual(Object.keys(DETAILED).sort(), Object.keys(VEHICLES).sort());
  const lengths = { car: 4.6, van: 5.7, pickup: 5.7, truck: 8.4, semi: 17, bus: 12 };
  for (const [kind, { file, paint }] of Object.entries(DETAILED)) {
    const { positions, normals, colors, indices, length } = readMesh(bytes(file), paint), count = positions.length / 3;
    assert.ok(Math.abs(length - lengths[kind]) < 0.15, `${kind} ${length}`);
    assert.ok(indices.length / 3 < 2600 && Math.max(...indices) < count, kind);
    let low = Infinity, painted = 0;
    for (let i = 0; i < count; i++) {
      low = Math.min(low, positions[i * 3 + 2]);
      if (colors[i * 4 + 3]) painted++;
      assert.ok(Math.abs(Math.hypot(normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]) - 1) < 0.03, kind);
    }
    assert.ok(Math.abs(low) < 0.01, `${kind} stands at ${low}`);
    assert.ok(painted / count > 0.03 && painted / count < 0.6, `${kind}: ${painted} of ${count} painted`);
    for (let t = 0; t < indices.length; t += 3) { // the renderer leaves out faces seen from behind
      const [a, b, c] = [0, 1, 2].map((k) => indices[t + k] * 3), u = [0, 1, 2].map((k) => positions[b + k] - positions[a + k]), v = [0, 1, 2].map((k) => positions[c + k] - positions[a + k]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      assert.ok(n[0] * normals[a] + n[1] * normals[a + 1] + n[2] * normals[a + 2] > -1e-6, `${kind} triangle ${t / 3}`);
    }
  }
});

test("a car's headlamps are at its front and its tail lamps behind", () => {
  const { positions, colors } = readMesh(bytes(DETAILED.car.file), DETAILED.car.paint);
  const mean = (is) => { let sum = 0, count = 0; for (let i = 0; i < colors.length / 4; i++) if (is(colors[i * 4], colors[i * 4 + 1], colors[i * 4 + 3])) { sum += positions[i * 3]; count++; } return sum / count; };
  assert.ok(mean((r, g, a) => !a && r > 230 && g > 230) > 1.8);
  assert.ok(mean((r, g, a) => !a && r > 150 && r < 190 && g < 60) < -1.8);
});

test("a file that cannot be had leaves the simple shape", async (t) => {
  const { fetch } = globalThis, { warn } = console;
  t.after(() => { globalThis.fetch = fetch; console.warn = warn; });
  let warned = 0;
  console.warn = () => { warned++; };
  globalThis.fetch = async (url) => (url.endsWith("van.glb") ? { ok: false, status: 503 } : url.endsWith("car.glb") ? { ok: true, arrayBuffer: async () => new ArrayBuffer(64) }
    : { ok: true, arrayBuffer: async () => bytes(url.split("/fleet/")[1]) });
  assert.deepEqual([...(await loadDetailed()).keys()].sort(), ["bus", "pickup", "semi", "truck"]);
  assert.equal(warned, 2);
});
