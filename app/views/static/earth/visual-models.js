// The real thing up close, for a visual that asks for it: the aircraft, ship or satellite of a row as its 3D model, at
// its place and height, turned the way it goes. Loaded only when a drawing uses it.

import { Cesium } from "./scene.js";
import { aircraftSpec, loadFleetSet, transitSpec, vesselSpec } from "./fleetset.js";
import { satelliteUrlOnce } from "./models.js";
import { spacecraftModel } from "./spacecraft.js";

const MOST = 60, SEEN = 56; // pixels a model has at least when it should be seen from anywhere

const first = (item, ...names) => { for (const name of names) if (item?.[name] != null && item[name] !== "") return item[name]; return undefined; };

/** Which model a row is: from its own fields, unless the code says what it is. */
export function specOf(item, kind = null) {
  const is = kind ?? (item?.norad_id != null ? "satellite" : item?.icao_address != null || item?.registration != null ? "aircraft" : item?.mmsi != null || /vessel|ship|ais|ferr/i.test(item?.layer ?? "") ? "ship" : /transit|bus|tram|train|rail/i.test(item?.layer ?? "") ? "vehicle" : "aircraft");
  if (is === "satellite") {
    const { url } = spacecraftModel(first(item, "title", "name"), item?.layer ?? "", first(item, "size_m"));
    return url ? { url, scale: 1, headingOffset: 0, load: { upAxis: Cesium.Axis.Y, forwardAxis: Cesium.Axis.X, showCreditsOnScreen: true } } : { url: satelliteUrlOnce(), scale: 1, headingOffset: 0 };
  }
  if (is === "ship") return vesselSpec(first(item, "ship_type", "vessel_type", "type"), first(item, "length_m", "length"), first(item, "beam_m", "beam"), item?.title);
  if (is === "vehicle") return transitSpec({ mode: first(item, "mode", "type") });
  if (is === "helicopter") return aircraftSpec(null, null, null, "helicopter");
  return aircraftSpec(first(item, "type", "aircraft_type"), first(item, "category", "emitter_category"), item?.title);
}

// Lit from the eye, so that a dark hull is seen at night too: a drawing is there to be read.
let light = null;
const lighting = () => (light ??= new Cesium.CustomShader({ lightingModel: Cesium.LightingModel.UNLIT, fragmentShaderText: `void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
  float lit = 0.5 + 0.5 * max(dot(normalize(fsInput.attributes.normalEC), normalize(vec3(0.25, 0.5, 0.85))), 0.0);
  material.diffuse = mix(material.diffuse, vec3(0.86), 0.38) * lit;
}` }));

const pose = new Cesium.HeadingPitchRoll();
const frame = (lon, lat, height, heading, pitch) => Cesium.Transforms.headingPitchRollToFixedFrame(Cesium.Cartesian3.fromDegrees(lon, lat, height), Cesium.HeadingPitchRoll.fromDegrees(heading, pitch, 0, pose));

/** `models` as the sandbox asks for them; `itemOf(card)` is the row behind each. Gives a collection whose `models` can be moved. */
export async function createModels({ models: wanted }, itemOf) {
  if (!wanted?.length) throw new Error("model needs at least one row.");
  if (wanted.length > MOST) throw new Error(`At most ${MOST} models at once: they are the real thing up close. Draw the others as sprites.`);
  await loadFleetSet();
  const group = new Cesium.PrimitiveCollection();
  group.models = [];
  await Promise.all(wanted.map(async ({ card, lon, lat, height = 0, heading = 0, pitch = 0, size = "seen", kind = null }) => {
    if (![lon, lat, height].every(Number.isFinite) || Math.abs(lon) > 540 || Math.abs(lat) > 90 || Math.abs(height) > 1e9) throw new Error("A model has a longitude, latitude or height that is not on or near the Earth.");
    const item = itemOf(card), spec = specOf(item, kind);
    if (!spec) throw new Error("The 3D models could not be loaded. Draw a shape of your own instead.");
    const turned = (Number.isFinite(heading) ? heading : 0) + Cesium.Math.toDegrees(spec.headingOffset ?? 0), tilt = Number.isFinite(pitch) ? pitch : 0;
    const model = await Cesium.Model.fromGltfAsync({ ...spec.load, url: spec.url, scale: spec.scale, minimumPixelSize: size === "true" ? 0 : SEEN, modelMatrix: frame(lon, lat, height, turned, tilt), allowPicking: false, customShader: lighting(), shadows: Cesium.ShadowMode.DISABLED });
    if (group.isDestroyed()) { model.destroy(); return; }
    group.add(model);
    group.models.push({ model, card, item, go(spot, way) { Cesium.Matrix4.clone(frame(spot.lon, spot.lat, spot.height || 0, Number.isFinite(way) ? way + Cesium.Math.toDegrees(spec.headingOffset ?? 0) : turned, tilt), model.modelMatrix); } });
  }));
  return group;
}
