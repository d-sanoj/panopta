import { Cesium } from "./scene.js";

export function createLandmarkLighting(earth) {
  const shaders = new Map();
  const isNight = () => earth.basemapId === "dark" || Boolean(earth.lighting && earth.nightClose);

  function shaderFor(mode = "uplight") {
    if (shaders.has(mode)) return shaders.get(mode);
    const flood = mode === "flood";
    const shader = new Cesium.CustomShader({
      uniforms: { u_night: { type: Cesium.UniformType.FLOAT, value: Number(isNight()) } },
      fragmentShaderText: `
        void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
          if (u_night < 0.5) {
            material.emissive *= 0.22;
            return;
          }
          vec3 base = material.diffuse;
          material.diffuse = base * 0.68;
          ${mode === "uplight" ? `
            float height = max(0.0, fsInput.attributes.positionMC.y);
            float falloff = 0.17 + 0.36 * exp(-height / 24.0);
            material.emissive += base * vec3(1.0, 0.78, 0.51) * falloff + vec3(0.022, 0.012, 0.004);
          ` : flood ? `
            // Cesium already interpolates glTF attributes into FragmentInput.
            material.emissive += base * vec3(1.0, 0.73, 0.46) * clamp(fsInput.attributes.floodlight, 0.0, 1.0) * 0.78;
          ` : ""}
        }`,
    });
    shaders.set(mode, shader);
    return shader;
  }

  let previous = isNight();
  earth.scene.preRender.addEventListener(() => {
    const night = isNight();
    if (night === previous) return;
    previous = night;
    for (const shader of shaders.values()) shader.setUniform("u_night", Number(night));
  });
  return shaderFor;
}
