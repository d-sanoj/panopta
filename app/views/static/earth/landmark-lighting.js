import { Cesium } from "./scene.js";

export function createLandmarkLighting(earth) {
  const shaders = new Map();
  const isNight = () => earth.basemapId === "dark" || Boolean(earth.lighting && earth.nightClose);

  function shaderFor(mode) {
    if (mode !== "flood" && mode !== "authored") return undefined;
    if (shaders.has(mode)) return shaders.get(mode);
    const flood = mode === "flood";
    const shader = new Cesium.CustomShader({
      uniforms: { u_night: { type: Cesium.UniformType.FLOAT, value: Number(isNight()) } },
      fragmentShaderText: `
        void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
          material.emissive *= mix(0.55, 1.0, u_night);
          ${flood ? `
            // The artist's mask controls which surfaces receive floodlighting.
            vec3 warm = vec3(1.0, 0.74, 0.40);
            float mask = clamp(fsInput.attributes.floodlight, 0.0, 1.0);
            material.emissive += material.diffuse * warm * mask * 0.78 * u_night;
          ` : ""}
        }`,
    });
    shaders.set(mode, shader);
    return shader;
  }

  let previous = isNight();
  earth.scene.preRender.addEventListener(() => {
    if (!shaders.size) return;
    const night = isNight();
    if (night === previous) return;
    previous = night;
    for (const shader of shaders.values()) shader.setUniform("u_night", Number(night));
  });
  return shaderFor;
}
