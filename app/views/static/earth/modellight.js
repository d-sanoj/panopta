// The light on the vehicles of the map. Cesium lights a model with the sun and the colour of the sky, which after sunset
// leaves a white aircraft dark blue on a map that is not dark itself. These are signs of where something is, so they
// keep one white light at every hour: strongest from above, so that wings, hull and tail still show their shape.

import { Cesium } from "./scene.js";

const LIGHT = `void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
  vec3 up = normalize(czm_viewRotation * normalize(fsInput.attributes.positionWC));
  float sky = 0.5 + 0.5 * dot(material.normalEC, up);
  float eye = max(dot(material.normalEC, normalize(-fsInput.attributes.positionEC)), 0.0);
  material.diffuse *= (0.48 + 0.4 * sky + 0.12 * eye);
}`;

let shader = null;

/** What a model needs, among its other options, to stand in this light. One shader serves them all. */
export const steadyLight = () => ({
  customShader: (shader ??= new Cesium.CustomShader({ lightingModel: Cesium.LightingModel.UNLIT, fragmentShaderText: LIGHT })),
  environmentMapOptions: { enabled: false }, // no picture of the sky is worked out for it either
});
