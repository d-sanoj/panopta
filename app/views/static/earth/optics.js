// Optical modes as full-screen post-process shaders: night vision, thermal (FLIR-style false colour),
// CRT monitor and black-and-white. One stage at a time.

import { Cesium } from "./scene.js";

const SHADERS = {
  nvg: `
    uniform sampler2D colorTexture; in vec2 v_textureCoordinates; uniform float time;
    float rand(vec2 co) { return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec3 c = texture(colorTexture, v_textureCoordinates).rgb;
      float l = dot(c, vec3(0.30, 0.59, 0.11));
      l = pow(clamp(l * 1.9 + 0.04, 0.0, 1.0), 0.8);
      float n = rand(v_textureCoordinates * 900.0 + time) * 0.12;
      vec2 d = v_textureCoordinates - 0.5;
      float vignette = smoothstep(0.75, 0.25, length(d * vec2(1.25, 1.0)));
      out_FragColor = vec4(vec3(0.18, 1.0, 0.32) * (l + n) * vignette, 1.0);
    }`,
  flir: `
    uniform sampler2D colorTexture; in vec2 v_textureCoordinates;
    vec3 ramp(float t) {
      vec3 a = vec3(0.02, 0.0, 0.08), b = vec3(0.45, 0.02, 0.55), c = vec3(0.95, 0.25, 0.05), d = vec3(1.0, 0.85, 0.1), e = vec3(1.0);
      if (t < 0.25) return mix(a, b, t / 0.25);
      if (t < 0.5) return mix(b, c, (t - 0.25) / 0.25);
      if (t < 0.78) return mix(c, d, (t - 0.5) / 0.28);
      return mix(d, e, (t - 0.78) / 0.22);
    }
    void main() {
      vec3 c = texture(colorTexture, v_textureCoordinates).rgb;
      float l = dot(c, vec3(0.30, 0.59, 0.11));
      out_FragColor = vec4(ramp(clamp(l * 1.25, 0.0, 1.0)), 1.0);
    }`,
  crt: `
    uniform sampler2D colorTexture; in vec2 v_textureCoordinates; uniform float time;
    void main() {
      vec2 uv = v_textureCoordinates;
      vec2 cc = uv - 0.5; uv = 0.5 + cc * (1.0 + dot(cc, cc) * 0.08);
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { out_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
      float r = texture(colorTexture, uv + vec2(0.0012, 0.0)).r;
      float g = texture(colorTexture, uv).g;
      float b = texture(colorTexture, uv - vec2(0.0012, 0.0)).b;
      float scan = 0.86 + 0.14 * sin(uv.y * czm_viewport.w * 1.6 + time * 3.0);
      out_FragColor = vec4(vec3(r, g, b) * scan * vec3(0.92, 1.04, 0.98), 1.0);
    }`,
  mono: `
    uniform sampler2D colorTexture; in vec2 v_textureCoordinates;
    void main() {
      vec3 c = texture(colorTexture, v_textureCoordinates).rgb;
      float l = dot(c, vec3(0.30, 0.59, 0.11));
      out_FragColor = vec4(vec3(smoothstep(0.02, 0.95, l)), 1.0);
    }`,
};

export const OPTICS = { off: "Normal", nvg: "Night vision", flir: "Thermal", crt: "CRT", mono: "Black & white" };

export function createOptics(earth) {
  const stages = earth.scene.postProcessStages;
  let stage = null;
  let mode = "off";
  const start = performance.now();
  return {
    get mode() { return mode; },
    set(next) {
      if (stage) { stages.remove(stage); stage = null; }
      mode = SHADERS[next] ? next : "off";
      document.body.dataset.optics = mode;
      if (mode === "off") return;
      stage = stages.add(new Cesium.PostProcessStage({
        fragmentShader: SHADERS[mode],
        uniforms: { time: () => (performance.now() - start) / 1000 },
      }));
    },
  };
}
