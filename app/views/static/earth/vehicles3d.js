// Thousands of tiny 3D vehicles in a handful of draw calls: one instanced draw per kind of vehicle (car,
// van, lorry, articulated lorry, bus). The mesh of each kind sits on the GPU once; per vehicle the CPU
// writes only where it is, which way it faces, which way is up and its paint (12 floats), and the GPU
// places, turns and lights every copy. A vehicle far from the eye grows just enough to stay a few pixels
// long, so from a few kilometres up the streets still read as moving traffic instead of vanishing.
//
// Offsets are relative to a centre near the vehicles (float32 holds them to millimetres there); the draw
// command's model matrix carries the centre in double precision, so nothing wobbles close up.

import { Cesium } from "./scene.js";
import { buildMesh, VEHICLES } from "./boxmodels.js";

export const STRIDE = 12; // floats per vehicle: offset xyz, forward xyz, up xyz, colour rgb
const MIN_PIXELS = 8; // the shortest a vehicle may look on screen, in pixels
const MAX_SCALE = 160; // and the most it may grow to get there

const VS = `
in vec3 position;
in vec3 normal;
in vec4 color;
in vec3 iOffset;
in vec3 iForward;
in vec3 iUp;
in vec3 iColor;
uniform float u_pixelFactor;
uniform float u_length;
out vec3 v_normalEC;
out vec3 v_color;
void main() {
  vec3 left = cross(iUp, iForward);
  float distance = length((czm_modelView * vec4(iOffset, 1.0)).xyz);
  float scale = clamp(${MIN_PIXELS.toFixed(1)} * distance * u_pixelFactor / u_length, 1.0, ${MAX_SCALE.toFixed(1)});
  vec3 local = iOffset + (iForward * position.x + left * position.y + iUp * position.z) * scale;
  v_normalEC = czm_normal * (iForward * normal.x + left * normal.y + iUp * normal.z);
  v_color = color.a > 0.5 ? color.rgb * iColor : color.rgb;
  gl_Position = czm_modelViewProjection * vec4(local, 1.0);
}`;
const FS = `
in vec3 v_normalEC;
in vec3 v_color;
void main() {
  vec3 n = normalize(v_normalEC);
  float sun = max(dot(n, czm_lightDirectionEC), 0.0);
  float sky = 0.5 + 0.5 * n.y; // a little light from above the eye, so the night side keeps its shape
  out_FragColor = vec4(v_color * (0.38 + 0.5 * sun + 0.22 * sky), 1.0);
}`;
const LOCATIONS = { position: 0, normal: 1, color: 2, iOffset: 3, iForward: 4, iUp: 5, iColor: 6 };

export class VehicleInstances {
  constructor() {
    this.show = true;
    this.kinds = new Map(); // kind → { mesh, data: Float32Array, count, capacity, array, command }
    for (const kind of Object.keys(VEHICLES)) this.kinds.set(kind, { mesh: buildMesh(VEHICLES[kind]), data: new Float32Array(256 * STRIDE), count: 0, capacity: 0 });
    this.center = new Cesium.Cartesian3();
    this._matrix = new Cesium.Matrix4();
    this._bounds = new Cesium.BoundingSphere(new Cesium.Cartesian3(), 1);
    this._pixelFactor = 0.001;
    this._dirty = false;
  }

  /** Start a new frame of vehicles around `center` (Earth-fixed metres) that reach out to `radius` m. */
  begin(center, radius) {
    Cesium.Cartesian3.clone(center, this.center);
    Cesium.Cartesian3.clone(center, this._bounds.center);
    this._bounds.radius = radius;
    Cesium.Matrix4.fromTranslation(center, this._matrix);
    for (const kind of this.kinds.values()) kind.count = 0;
  }

  /** Add one vehicle: Earth-fixed position, unit forward and up, colour (0–1 rgb), and size (0–1, as it comes or goes). */
  add(kind, position, forward, up, r, g, b, size = 1) {
    const k = this.kinds.get(kind);
    if (k.count * STRIDE >= k.data.length) { const grown = new Float32Array(k.data.length * 2); grown.set(k.data); k.data = grown; }
    const d = k.data, i = k.count++ * STRIDE;
    d[i] = position.x - this.center.x; d[i + 1] = position.y - this.center.y; d[i + 2] = position.z - this.center.z;
    d[i + 3] = forward.x * size; d[i + 4] = forward.y * size; d[i + 5] = forward.z * size;
    d[i + 6] = up.x * size; d[i + 7] = up.y * size; d[i + 8] = up.z * size;
    d[i + 9] = r; d[i + 10] = g; d[i + 11] = b;
  }

  /** How many times its real size the shader draws a vehicle this far away, up to `most`. */
  grownAt(kind, distance, most) {
    return Math.min(most, Math.max(1, MIN_PIXELS * distance * this._pixelFactor / this.kinds.get(kind).mesh.length));
  }

  commit() { this._dirty = true; }

  /** How many vehicles of each kind are drawn. */
  counts() {
    const out = {};
    for (const [name, kind] of this.kinds) if (kind.count) out[name] = kind.count;
    return out;
  }

  update(frameState) {
    if (!this.show) return;
    const { context } = frameState;
    if (!this._program) {
      this._program = Cesium.ShaderProgram.fromCache({ context, vertexShaderSource: VS, fragmentShaderSource: FS, attributeLocations: LOCATIONS });
      this._renderState = Cesium.RenderState.fromCache({ depthTest: { enabled: true }, depthMask: true, cull: { enabled: true, face: Cesium.CullFace.BACK } });
    }
    // Metres per pixel at one metre from the eye: the shader's yardstick for "a few pixels long".
    const frustum = frameState.camera.frustum;
    this._pixelFactor = (2 * Math.tan((frustum.fovy ?? 1) / 2)) / Math.max(1, context.drawingBufferHeight);
    const dirty = this._dirty;
    this._dirty = false;
    for (const kind of this.kinds.values()) {
      if (dirty) this._upload(context, kind);
      if (!kind.command || !kind.count) continue;
      kind.command.instanceCount = kind.count;
      frameState.commandList.push(kind.command);
    }
  }

  _upload(context, kind) {
    if (!kind.count) return;
    if (!kind.array || kind.capacity * STRIDE < kind.data.length) {
      kind.array?.destroy();
      const { mesh } = kind;
      const make = (typedArray, usage = Cesium.BufferUsage.STATIC_DRAW) => Cesium.Buffer.createVertexBuffer({ context, typedArray, usage });
      const instances = make(kind.data, Cesium.BufferUsage.DYNAMIC_DRAW);
      const each = (index, offset) => ({ index, vertexBuffer: instances, componentsPerAttribute: 3, componentDatatype: Cesium.ComponentDatatype.FLOAT,
        offsetInBytes: offset * 4, strideInBytes: STRIDE * 4, instanceDivisor: 1 });
      kind.array = new Cesium.VertexArray({
        context,
        attributes: [
          { index: 0, vertexBuffer: make(mesh.positions), componentsPerAttribute: 3, componentDatatype: Cesium.ComponentDatatype.FLOAT },
          { index: 1, vertexBuffer: make(mesh.normals), componentsPerAttribute: 3, componentDatatype: Cesium.ComponentDatatype.FLOAT },
          { index: 2, vertexBuffer: make(mesh.colors), componentsPerAttribute: 4, componentDatatype: Cesium.ComponentDatatype.UNSIGNED_BYTE, normalize: true },
          each(3, 0), each(4, 3), each(5, 6), each(6, 9),
        ],
        indexBuffer: Cesium.Buffer.createIndexBuffer({ context, typedArray: mesh.indices, usage: Cesium.BufferUsage.STATIC_DRAW, indexDatatype: Cesium.IndexDatatype.UNSIGNED_SHORT }),
      });
      kind.instances = instances;
      kind.capacity = kind.data.length / STRIDE;
      const length = mesh.length;
      kind.command = new Cesium.DrawCommand({
        vertexArray: kind.array, shaderProgram: this._program, renderState: this._renderState,
        primitiveType: Cesium.PrimitiveType.TRIANGLES, pass: Cesium.Pass.OPAQUE, owner: this,
        modelMatrix: this._matrix, boundingVolume: this._bounds,
        uniformMap: { u_pixelFactor: () => this._pixelFactor, u_length: () => length },
      });
      return;
    }
    kind.instances.copyFromArrayView(kind.data.subarray(0, kind.count * STRIDE));
  }

  isDestroyed() { return false; }
  destroy() {
    for (const kind of this.kinds.values()) kind.array?.destroy();
    return Cesium.destroyObject(this);
  }
}
