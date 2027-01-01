import { Cesium } from "./scene.js";

const DISPLAY = "sphere-display";
const ANIMATION_RANGE = 1600;
const SPILL_RADIUS = 156;

function displayTexture(filename) {
  return {
    type: Cesium.UniformType.SAMPLER_2D,
    value: new Cesium.TextureUniform({ url: `/static/models/landmarks/${filename}` }),
  };
}

function groundGlow(scene, center) {
  if (!Cesium.GroundPrimitive.supportsMaterials(scene)) return null;
  const material = new Cesium.Material({
    fabric: {
      uniforms: { strength: 0.6 },
      source: `
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          czm_material m = czm_getDefaultMaterial(materialInput);
          float r = length(materialInput.st - vec2(0.5)) * 2.0;
          float spill = smoothstep(0.39, 0.53, r) * (1.0 - smoothstep(0.54, 0.99, r));
          m.diffuse = mix(vec3(0.19, 0.52, 0.95), vec3(0.93, 0.48, 0.20), strength * 0.34);
          m.alpha = spill * (0.24 + strength * 0.25);
          return m;
        }
      `,
    },
  });
  return scene.groundPrimitives.add(new Cesium.GroundPrimitive({
    geometryInstances: new Cesium.GeometryInstance({ geometry: new Cesium.CircleGeometry({
      center, radius: SPILL_RADIUS, vertexFormat: Cesium.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat,
    }) }),
    appearance: new Cesium.MaterialAppearance({
      material, materialSupport: Cesium.MaterialAppearance.MaterialSupport.TEXTURED, flat: true,
    }),
    classificationType: Cesium.ClassificationType.TERRAIN,
    allowPicking: false,
    show: false,
  }));
}

// Two small satellite textures animate on the existing shell. Only the nearby,
// visible landmark asks the globe to keep rendering.
export function attachSphereDisplay(earth, model, site, ground, placeOnGround) {
  const { scene, viewer: { camera } } = earth;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const facing = new Cesium.Cartesian3(-0.55, 0.22, 0.8);
  const shader = new Cesium.CustomShader({
    uniforms: {
      u_face: { type: Cesium.UniformType.VEC3, value: facing },
      u_seconds: { type: Cesium.UniformType.FLOAT, value: 0 },
      u_earth: displayTexture("sphere-earth.jpg"),
      u_clouds: displayTexture("sphere-clouds.jpg"),
    },
    fragmentShaderText: `
      void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
        vec3 p = fsInput.attributes.positionMC;
        if (p.y <= 6.0) return;

        vec3 n = normalize(p - vec3(0.0, 33.5, 0.0));
        // Tilt the planet's axis while leaving the actual LED shell in place.
        vec3 g = vec3(n.x * 0.94 - n.y * 0.342, n.x * 0.342 + n.y * 0.94, n.z);
        float u = atan(g.x, g.z) / czm_twoPi + 0.47;
        float v = clamp(0.5 + asin(clamp(g.y, -1.0, 1.0)) / czm_pi, 0.002, 0.998);
        vec3 surface = texture(u_earth, vec2(u - fract(u_seconds / 19.0), v)).rgb;
        // The NOAA preview composites the cloud mask over white.
        float clouds = 1.0 - texture(u_clouds, vec2(u - fract(u_seconds / 15.0) + 0.09, v)).r;
        float cover = smoothstep(0.025, 0.21, clouds) * 0.82;
        vec3 oceanFill = vec3(0.008, 0.036, 0.13);
        vec3 albedo = mix(czm_srgbToLinear(surface) * 1.18 + oceanFill, vec3(0.88, 0.94, 1.0), cover);

        vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), u_face));
        float sweep = 1.35 * sin(u_seconds * czm_twoPi / 14.0 - 1.1);
        vec3 sun = normalize(cos(sweep) * u_face + sin(sweep) * right + vec3(0.0, 0.22, 0.0));
        float solar = dot(n, sun);
        float day = smoothstep(-0.18, 0.8, solar);
        float dawn = (1.0 - smoothstep(0.0, 0.27, abs(solar + 0.015))) * 0.68;
        vec3 color = albedo * mix(vec3(0.2, 0.33, 0.62), vec3(1.08, 1.07, 1.0), day);
        color += vec3(0.72, 0.23, 0.045) * dawn * (0.58 + 0.42 * cover);
        float rim = pow(1.0 - clamp(dot(n, u_face), 0.0, 1.0), 3.4);
        color += rim * mix(vec3(0.05, 0.24, 0.74), vec3(0.32, 0.65, 1.0), day) * 0.79;

        float band = asin(clamp(n.y, -1.0, 1.0)) * 126.0;
        float scanlines = sin(band) * (1.0 - smoothstep(0.25, 1.8, fwidth(band)));
        material.diffuse = vec3(0.0);
        material.specular = vec3(0.0);
        material.emissive = color * (0.98 + 0.02 * scanlines);
      }
    `,
  });
  model.customShader = shader;

  const center = Cesium.Cartesian3.fromDegrees(site.lon, site.lat, ground + 40);
  const bounds = new Cesium.BoundingSphere(center, 85);
  const anchor = Cesium.Cartographic.fromDegrees(site.lon, site.lat);
  const glow = groundGlow(scene, Cesium.Cartographic.toCartesian(anchor));
  const cosLat = Math.cos(anchor.latitude);
  let nextGroundCheck = 0;
  let active = false;
  let visible = false;
  let seconds = 0;
  let previousFrame = 0;

  function syncVisibility() {
    let nearby = model.ready && model.show && !document.hidden &&
      Cesium.Cartesian3.distanceSquared(camera.positionWC, center) < ANIMATION_RANGE ** 2;
    if (nearby) {
      const view = camera.frustum.computeCullingVolume(camera.positionWC, camera.directionWC, camera.upWC);
      nearby = view.computeVisibility(bounds) !== Cesium.Intersect.OUTSIDE;
    }
    const animate = nearby && !reducedMotion.matches;
    if (animate !== active) {
      active = animate;
      previousFrame = performance.now();
      if (active) earth.governor.hold(DISPLAY, 24);
      else earth.governor.release(DISPLAY);
    }
    if (visible !== nearby) {
      visible = nearby;
      if (glow) glow.show = visible;
      scene.requestRender();
    }
  }

  const update = () => {
    // This runs before the next visibility poll when the buildings toggle changes.
    if (!model.show) {
      if (visible) syncVisibility();
      return;
    }
    const now = performance.now();
    // The landmark can load before the street view's terrain tiles finish refining.
    if (now >= nextGroundCheck) {
      nextGroundCheck = now + 300;
      const height = scene.globe.getHeight(anchor);
      if (Number.isFinite(height) && Math.abs(height - ground) > 2) {
        ground = height;
        placeOnGround(height);
        Cesium.Cartesian3.fromDegrees(site.lon, site.lat, height + 40, undefined, center);
        Cesium.Cartesian3.clone(center, bounds.center);
        scene.requestRender();
      }
      syncVisibility();
    }
    if (!visible) return;
    const eye = camera.positionCartographic;
    const east = (eye.longitude - anchor.longitude) * 6378137 * cosLat;
    const south = (anchor.latitude - eye.latitude) * 6378137;
    const distance = Math.hypot(east, south);
    if (distance > 1) {
      Cesium.Cartesian3.fromElements(east, Math.min(distance * 4, Math.max(-0.2 * distance, eye.height - ground - 33.5)), south, facing);
      Cesium.Cartesian3.normalize(facing, facing);
      shader.setUniform("u_face", facing);
    }
    if (!active || reducedMotion.matches) return;
    seconds += Math.max(0, Math.min(100, now - previousFrame)) / 1000;
    previousFrame = now;
    shader.setUniform("u_seconds", seconds);
    if (glow) glow.appearance.material.uniforms.strength = 0.5 + 0.5 * Math.cos(seconds * 2 * Math.PI / 14);
  };
  const removeUpdate = scene.preRender.addEventListener(update);
  const removeReady = model.readyEvent.addEventListener(syncVisibility);
  reducedMotion.addEventListener("change", syncVisibility);
  document.addEventListener("visibilitychange", syncVisibility);
  return () => {
    earth.governor.release(DISPLAY);
    removeUpdate();
    removeReady();
    reducedMotion.removeEventListener("change", syncVisibility);
    document.removeEventListener("visibilitychange", syncVisibility);
    if (glow) scene.groundPrimitives.remove(glow);
    model.customShader = undefined;
    shader.destroy();
  };
}
