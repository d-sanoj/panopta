// OVATION is a probability grid. The curtains illustrate the forecast, not
// observed light levels. Their footprint stays fixed while the light varies.
import { Cesium } from "./scene.js";

const source = `
czm_material czm_getMaterial(czm_materialInput inputData) {
  czm_material m = czm_getDefaultMaterial(inputData);
  float h = inputData.st.t;
  float x = inputData.st.s * 6.2831853;
  float fold = x + 0.21 * sin(3.0*x + phase) + 0.13 * sin(5.0*x - phase*0.67) + 0.22*h;
  float rays = 0.62 + 0.24*cos(9.0*fold) + 0.14*cos(23.0*fold + phase);
  float edge = smoothstep(0.0, 0.15, h) * pow(1.0-h, 1.6);
  float glow = edge * (0.44 + 0.56*rays) * (0.85 + 0.15*sin(x+phase));
  m.diffuse = mix(vec3(0.13,1.0,0.53),vec3(0.76,0.30,0.95),smoothstep(0.25,0.84,h));
  m.alpha = opacity * glow;
  return m;
}`;

export function curtains(earth, rows, alpha) {
  const { scene, governor } = earth;
  const groups = [[], [], [], []];
  for (const [lon, lat, probability] of rows) {
    if (!(probability >= 15) || Math.abs(lat) >= 90) continue;
    const band = Math.min(3, Math.floor(probability / 25));
    const positions = [];
    // Each strip spans one two-degree sample. Shared ends meet at the
    // sample latitude, without drawing across missing forecast cells.
    for (let i = 0; i <= 8; i++) {
      const x = lon - 1 + i / 4;
      const y = lat + 0.23 * Math.sin(i * Math.PI / 8) * Math.sin(x * 1.4 + lat);
      positions.push(Cesium.Cartesian3.fromDegrees(x, y, 145000 + probability * 1300));
    }
    groups[band].push(new Cesium.GeometryInstance({
      geometry: new Cesium.WallGeometry({ positions, minimumHeights: positions.map(() => 95000),
        vertexFormat: Cesium.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat }),
    }));
  }
  const batch = scene.primitives.add(new Cesium.PrimitiveCollection());
  const materials = [];
  groups.forEach((instances, band) => {
    if (!instances.length) return;
    const material = new Cesium.Material({ fabric: { type: "ForecastCurtain", source,
      uniforms: { phase: 0, opacity: alpha * (0.32 + band * 0.21) } }, translucent: true });
    materials.push(material);
    batch.add(new Cesium.Primitive({ geometryInstances: instances,
      appearance: new Cesium.MaterialAppearance({ material, flat: true, faceForward: true,
        materialSupport: Cesium.MaterialAppearance.MaterialSupport.TEXTURED }) }));
  });
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  function pace() {
    if (motion.matches || !materials.length) governor.release(batch);
    else governor.hold(batch, earth.budget.tier === "low" ? 6 : 12);
  }
  pace();
  motion.addEventListener("change", pace);
  const remove = scene.preRender.addEventListener(() => {
    if (!motion.matches) for (const material of materials) material.uniforms.phase = performance.now() * 0.00055;
  });
  return () => {
    remove();
    motion.removeEventListener("change", pace);
    governor.release(batch);
    scene.primitives.remove(batch);
  };
}
