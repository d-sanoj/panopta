// Keeps things on the far side of the planet from showing through it.
//
// Some markers and lines are drawn even where a hill or a building is in front of them, so that they can always
// be found. The globe itself is in front of everything on its far side, so that permission has to end at the
// horizon: a point of the surface is in sight exactly while it is nearer than the horizon is.

import { Cesium } from "./scene.js";

/** For `disableDepthTestDistance`: shown through hills and buildings, up to the horizon. (Cesium then takes the
 *  scene's own distance, which followHorizon keeps at the horizon. Infinity would show through the planet.) */
export const TO_HORIZON = 0;

// An eye near or below sea level (the Dead Sea, Death Valley) has no horizon to measure; this much is always near.
const ALWAYS_NEAR = 2e4;

/** Metres from the eye to the horizon of a smooth globe; `eye` and `radii` are {x, y, z} in metres. */
export function horizonDistance(eye, radii) {
  const reach = (eye.x / radii.x) ** 2 + (eye.y / radii.y) ** 2 + (eye.z / radii.z) ** 2 - 1;
  return Math.max(ALWAYS_NEAR, radii.x * Math.sqrt(Math.max(0, reach)));
}

export function followHorizon(scene, radii) {
  const update = () => { scene.minimumDisableDepthTestDistance = horizonDistance(scene.camera.positionWC, radii); };
  update();
  scene.preUpdate.addEventListener(update);
}

// Cesium's own shader for coloured lines, with the way from the eye to the line passed on.
const passEye = (source) => source
  .replace(/void main\(\)(?![\s\S]*void main\(\))/, "out vec3 v_fromEye;\nvoid main()")
  .replace("v_color = color;", "v_color = color;\n    v_fromEye = p.xyz;");
const FS = `
in vec4 v_color;
in vec3 v_fromEye;
void main() {
  vec3 eye = czm_viewerPositionWC * czm_ellipsoidInverseRadii;
  vec3 way = v_fromEye * czm_ellipsoidInverseRadii;
  if (dot(way, way) > max(dot(eye, eye) - 1.0, 1e-5)) discard; // past the horizon
  out_FragColor = czm_gammaCorrect(v_color);
}`;

/** Many coloured lines in one draw, at sea level. Where a hill rises over one it still shows, but the far side
 *  of the planet does not. `lines`: [{positions, width, color, id}]. */
export function surfaceLines(lines) {
  const appearance = new Cesium.PolylineColorAppearance({ translucent: true });
  return new Cesium.Primitive({
    geometryInstances: lines.map(({ positions, width, color, id }) => new Cesium.GeometryInstance({
      id,
      geometry: new Cesium.PolylineGeometry({ positions, width, arcType: Cesium.ArcType.GEODESIC, vertexFormat: Cesium.PolylineColorAppearance.VERTEX_FORMAT }),
      attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(color), depthFailColor: Cesium.ColorGeometryInstanceAttribute.fromColor(color) },
    })),
    appearance,
    depthFailAppearance: new Cesium.PolylineColorAppearance({ translucent: true, vertexShaderSource: passEye(appearance.vertexShaderSource), fragmentShaderSource: FS }),
  });
}

/** The direction of north at a position, used to turn a billboard to a compass heading. */
export function northAt(position) {
  const frame = Cesium.Transforms.eastNorthUpToFixedFrame(position);
  return Cesium.Cartesian3.normalize(new Cesium.Cartesian3(frame[4], frame[5], frame[6]), new Cesium.Cartesian3());
}
