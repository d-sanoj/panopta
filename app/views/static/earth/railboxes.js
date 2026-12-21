// Bake repeated sleepers and piers into a mesh per track and material. Cesium still
// picks the original feature, without a transform and pick buffer for every tie.
import { Cesium as C } from "./scene.js";

let cube;

function mesh(boxes, start, end) {
  cube ??= C.BoxGeometry.createGeometry(C.BoxGeometry.fromDimensions({
    dimensions: new C.Cartesian3(1, 1, 1),
    vertexFormat: C.PerInstanceColorAppearance.VERTEX_FORMAT,
  }));
  const xyz = cube.attributes.position.values;
  const normals = cube.attributes.normal.values;
  const positions = new Float64Array((end - start) * xyz.length);
  const directions = new Float32Array(positions.length);
  const indices = new Uint16Array((end - start) * cube.indices.length);
  const center = new C.Cartesian3();
  const frame = new C.Matrix4();
  for (let i = start; i < end; i++) {
    const { at, z, size, heading } = boxes[i];
    C.Cartesian3.fromDegrees(at[0], at[1], z + size[2] / 2, undefined, center);
    C.Transforms.eastNorthUpToFixedFrame(center, undefined, frame);
    const angle = C.Math.toRadians(heading);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const base = (i - start) * xyz.length;
    // Rotate east and north clockwise around local up. Scale positions only.
    for (let axis = 0; axis < 3; axis++) {
      const x = frame[axis] * cos - frame[4 + axis] * sin;
      const y = frame[axis] * sin + frame[4 + axis] * cos;
      const up = frame[8 + axis];
      for (let j = 0; j < xyz.length; j += 3) {
        positions[base + j + axis] = frame[12 + axis] + x * size[0] * xyz[j]
          + y * size[1] * xyz[j + 1] + up * size[2] * xyz[j + 2];
        directions[base + j + axis] = x * normals[j] + y * normals[j + 1] + up * normals[j + 2];
      }
    }
    const offset = (i - start) * cube.indices.length;
    for (let j = 0; j < cube.indices.length; j++) indices[offset + j] = base / 3 + cube.indices[j];
  }
  return new C.GeometryInstance({
    id: boxes[start].pick,
    attributes: { color: C.ColorGeometryInstanceAttribute.fromColor(boxes[start].color) },
    geometry: new C.Geometry({
      attributes: {
        position: new C.GeometryAttribute({ componentDatatype: C.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: positions }),
        normal: new C.GeometryAttribute({ componentDatatype: C.ComponentDatatype.FLOAT, componentsPerAttribute: 3, values: directions }),
      },
      indices,
      primitiveType: C.PrimitiveType.TRIANGLES,
      boundingSphere: C.BoundingSphere.fromVertices(positions),
    }),
  });
}

export async function railBoxes(boxes, cancelled) {
  let deadline = performance.now() + 5;
  const instances = [];
  for (let start = 0; start < boxes.length;) {
    if (performance.now() >= deadline) {
      if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
      else await new Promise((resolve) => setTimeout(resolve, 0));
      if (cancelled()) return null;
      deadline = performance.now() + 5;
    }
    let end = start + 1;
    // 24 vertices per box, well within 16-bit indices even for long tracks.
    while (end < boxes.length && end - start < 1280 && boxes[end].pick === boxes[start].pick
      && boxes[end].color === boxes[start].color) end++;
    instances.push(mesh(boxes, start, end));
    start = end;
  }
  return new C.Primitive({
    geometryInstances: instances, asynchronous: true, compressVertices: false,
    appearance: new C.PerInstanceColorAppearance({ translucent: false, closed: true }),
  });
}
