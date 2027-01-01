// One draw call for thousands of short lines: aircraft comet tails, route bows and satellite trails.
// The CPU fills the vertex arrays at the pace the data needs; the GPU draws them relative to the eye
// (high/low split positions, so nothing wobbles close up) with depth testing, so the Earth hides
// what is behind it.

import { Cesium } from "./scene.js";

const VS = `
in vec3 positionHigh;
in vec3 positionLow;
in vec4 color;
out vec4 v_color;
void main() {
  v_color = color;
  gl_Position = czm_modelViewProjectionRelativeToEye * czm_translateRelativeToEye(positionHigh, positionLow);
}`;
const FS = `
in vec4 v_color;
void main() { out_FragColor = v_color; }`;
const LOCATIONS = { positionHigh: 0, positionLow: 1, color: 2 };

// Growable vertex store: push(x, y, z, r, g, b, a) with doubles in, high/low floats out.
export class LineBuffer {
  constructor(capacity = 4096) { this.grow(capacity); this.count = 0; }
  grow(capacity) {
    const old = this.high ? { high: this.high, low: this.low, color: this.color } : null;
    this.capacity = capacity;
    this.high = new Float32Array(capacity * 3);
    this.low = new Float32Array(capacity * 3);
    this.color = new Uint8Array(capacity * 4);
    if (old) { this.high.set(old.high); this.low.set(old.low); this.color.set(old.color); }
  }
  reset() { this.count = 0; }
  push(x, y, z, r, g, b, a) {
    if (this.count >= this.capacity) this.grow(this.capacity * 2);
    const i = this.count * 3, j = this.count * 4;
    const hx = Math.fround(x), hy = Math.fround(y), hz = Math.fround(z);
    this.high[i] = hx; this.high[i + 1] = hy; this.high[i + 2] = hz;
    this.low[i] = x - hx; this.low[i + 1] = y - hy; this.low[i + 2] = z - hz;
    this.color[j] = r; this.color[j + 1] = g; this.color[j + 2] = b; this.color[j + 3] = a;
    this.count++;
  }
  // A segment from a to b (Cartesian3-like {x,y,z}), each end with its own alpha.
  segment(a, b, rgb, alphaA, alphaB) {
    this.push(a.x, a.y, a.z, rgb[0], rgb[1], rgb[2], alphaA);
    this.push(b.x, b.y, b.z, rgb[0], rgb[1], rgb[2], alphaB);
  }
}

export class LinePrimitive {
  constructor({ radius = 4.5e7 } = {}) {
    this.show = true;
    this.buffer = new LineBuffer();
    this._dirty = false;
    this._bounds = new Cesium.BoundingSphere(Cesium.Cartesian3.ZERO, radius);
  }
  commit() { this._dirty = true; }
  /** How far from the Earth's centre the lines go, in metres: past that they are not drawn when the Earth is out of view. */
  reach(radius) { this._bounds.radius = radius; }
  update(frameState) {
    if (!this.show) return;
    const context = frameState.context;
    if (!this._program) {
      this._program = Cesium.ShaderProgram.fromCache({ context, vertexShaderSource: VS, fragmentShaderSource: FS, attributeLocations: LOCATIONS });
      this._renderState = Cesium.RenderState.fromCache({
        depthTest: { enabled: true }, depthMask: false, blending: Cesium.BlendingState.ALPHA_BLEND,
      });
    }
    if (this._dirty) { this._dirty = false; this._upload(context); }
    if (!this._command || !this.buffer.count) return;
    this._command.count = this.buffer.count;
    frameState.commandList.push(this._command);
  }
  _upload(context) {
    const { buffer } = this;
    if (!buffer.count) return;
    // Reuse the GPU buffers while they are big enough; make bigger ones when the data outgrows them.
    if (!this._array || this._capacity < buffer.capacity) {
      this._array?.destroy();
      const usage = Cesium.BufferUsage.DYNAMIC_DRAW;
      const make = (typedArray) => Cesium.Buffer.createVertexBuffer({ context, typedArray, usage });
      this._array = new Cesium.VertexArray({
        context,
        attributes: [
          { index: 0, vertexBuffer: make(buffer.high), componentsPerAttribute: 3, componentDatatype: Cesium.ComponentDatatype.FLOAT },
          { index: 1, vertexBuffer: make(buffer.low), componentsPerAttribute: 3, componentDatatype: Cesium.ComponentDatatype.FLOAT },
          { index: 2, vertexBuffer: make(buffer.color), componentsPerAttribute: 4, componentDatatype: Cesium.ComponentDatatype.UNSIGNED_BYTE, normalize: true },
        ],
      });
      this._capacity = buffer.capacity;
      this._command = new Cesium.DrawCommand({
        vertexArray: this._array, shaderProgram: this._program, renderState: this._renderState,
        primitiveType: Cesium.PrimitiveType.LINES, pass: Cesium.Pass.TRANSLUCENT, boundingVolume: this._bounds, owner: this,
      });
      return;
    }
    const n = buffer.count;
    this._array.getAttribute(0).vertexBuffer.copyFromArrayView(buffer.high.subarray(0, n * 3));
    this._array.getAttribute(1).vertexBuffer.copyFromArrayView(buffer.low.subarray(0, n * 3));
    this._array.getAttribute(2).vertexBuffer.copyFromArrayView(buffer.color.subarray(0, n * 4));
  }
  isDestroyed() { return false; }
  destroy() { this._array?.destroy(); this._program?.destroy(); return Cesium.destroyObject(this); }
}

export const rgbOf = (css) => {
  const c = Cesium.Color.fromCssColorString(css);
  return [Math.round(c.red * 255), Math.round(c.green * 255), Math.round(c.blue * 255)];
};
