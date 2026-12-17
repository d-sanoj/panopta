// Direct calibration of a selected camera's viewshed in 3D: drag handles on the camera itself instead of
// sliders. A cyan ring turns the heading, a magenta ring tilts the pitch, red/green/blue arrows move the
// camera east, north and up (when a source puts it a little off, or the mast height is wrong), the
// yellow handle at the far edge sets the range and the two white handles at its corners set the field
// of view. Values are saved per camera with the viewshed's own aim.
// The drag math (ray to axis closest point, ray to plane with a grazing guard, ring angles) is adapted
// from MIT-licensed prior work (THIRD_PARTY_NOTICES.md). Placeholder look; the owner decides the design.

import { TO_HORIZON } from "./farside.js";
import { Cesium } from "./scene.js";

const GRAZING = 0.08;      // reject plane hits when the view ray is almost parallel to the plane
const PARALLEL = 1e-6;
const PREFIX = "cctv-gizmo-";
const DEG = 180 / Math.PI;

const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale = (a, s) => ({ x: a.x * s, y: a.y * s, z: a.z * s });

/** Metres along an axis (unit direction) of the point closest to a ray (unit direction); null when parallel. */
export function closestParamOnAxis(rayOrigin, rayDir, axisOrigin, axisDir) {
  const b = dot(rayDir, axisDir);
  const denom = 1 - b * b;
  if (Math.abs(denom) < PARALLEL) return null;
  const w = sub(rayOrigin, axisOrigin);
  return (dot(axisDir, w) - b * dot(rayDir, w)) / denom;
}

/** Where a ray meets a plane, or null for grazing rays and hits behind the ray's origin. */
export function rayPlaneIntersect(rayOrigin, rayDir, planeOrigin, planeNormal) {
  const denom = dot(rayDir, planeNormal);
  if (Math.abs(denom) < GRAZING) return null;
  const s = dot(sub(planeOrigin, rayOrigin), planeNormal) / denom;
  return s < 0 ? null : add(rayOrigin, scale(rayDir, s));
}

/** Angle (radians, atan2) of a point around a centre in the plane of two unit vectors. */
export function ringAngle(point, centre, a, b) {
  const v = sub(point, centre);
  return Math.atan2(dot(v, b), dot(v, a));
}

/** Compass bearing (0–360) of an east/north offset. */
export const bearingOf = (east, north) => ((Math.atan2(east, north) * DEG) + 360) % 360;

/** The smallest signed difference between two compass bearings, in degrees (−180, 180]. */
export function bearingDelta(from, to) {
  let d = (to - from) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

export function createCctvGizmo(earth, viewshed, { onChange } = {}) {
  const { viewer, scene } = earth;
  const source = new Cesium.CustomDataSource("cctv-gizmo");
  viewer.dataSources.add(source);
  let active = false;
  let drag = null;
  let hover = null;

  // Local east/north/up axes at the apex, as world vectors.
  function frame() {
    const state = viewshed.current;
    if (!state?.apex) return null;
    const m = Cesium.Transforms.eastNorthUpToFixedFrame(state.apex);
    const col = (i) => Cesium.Cartesian3.normalize(Cesium.Matrix4.getColumn(m, i, new Cesium.Cartesian4()), new Cesium.Cartesian3());
    const v = (c) => ({ x: c.x, y: c.y, z: c.z });
    return { apex: v(state.apex), east: v(col(0)), north: v(col(1)), up: v(col(2)), aim: state.aim };
  }
  const toC3 = (p) => new Cesium.Cartesian3(p.x, p.y, p.z);
  const along = (f, east, north, up) => add(f.apex, add(scale(f.east, east), add(scale(f.north, north), scale(f.up, up))));

  // Handle sizes follow the camera's range, so the gizmo reads at street and city scale.
  const sizeOf = (aim) => Cesium.Math.clamp(aim.range * 0.12, 6, 60);

  function draw() {
    source.entities.removeAll();
    const f = active ? frame() : null;
    if (!f) { earth.governor.kick(); return; }
    const { aim } = f;
    const r = sizeOf(aim);
    const h = (aim.heading * Math.PI) / 180, p = (aim.pitch * Math.PI) / 180;
    const fwdH = { e: Math.sin(h), n: Math.cos(h) };
    const lit = (id, color) => (hover === id || drag?.id === id ? Cesium.Color.WHITE : Cesium.Color.fromCssColorString(color));
    const line = (id, positions, color, width = 4) => source.entities.add({ id: PREFIX + id + "-" + Math.random().toString(36).slice(2, 7), name: id,
      polyline: { positions: positions.map(toC3), width, arcType: Cesium.ArcType.NONE,
        material: new Cesium.PolylineOutlineMaterialProperty({ color: lit(id, color), outlineColor: Cesium.Color.BLACK.withAlpha(0.6), outlineWidth: 1 }),
        depthFailMaterial: new Cesium.ColorMaterialProperty(lit(id, color).withAlpha(0.45)) } });
    const knob = (id, position, color, size = 14) => source.entities.add({ id: PREFIX + id, name: id, position: toC3(position),
      point: { pixelSize: size, color: lit(id, color), outlineColor: Cesium.Color.BLACK.withAlpha(0.7), outlineWidth: 2,
        disableDepthTestDistance: TO_HORIZON } });

    // Heading ring in the horizontal plane, pitch ring in the vertical plane of the view.
    const ring = (fn) => Array.from({ length: 73 }, (_, i) => fn((i / 72) * Math.PI * 2));
    line("heading", ring((a) => along(f, Math.sin(a) * r, Math.cos(a) * r, 0)), "#35d8ff");
    line("pitch", ring((a) => along(f, fwdH.e * Math.cos(a) * r * 0.8, fwdH.n * Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8)), "#ff5fd0");
    knob("heading", along(f, fwdH.e * r, fwdH.n * r, 0), "#35d8ff");
    knob("pitch", along(f, fwdH.e * Math.cos(p) * r * 0.8, fwdH.n * Math.cos(p) * r * 0.8, Math.sin(p) * r * 0.8), "#ff5fd0");
    // Move arrows.
    const arrow = r * 1.6;
    line("east", [f.apex, along(f, arrow, 0, 0)], "#ff5252", 3);
    line("north", [f.apex, along(f, 0, arrow, 0)], "#52ff7a", 3);
    line("up", [f.apex, along(f, 0, 0, arrow)], "#5b8cff", 3);
    knob("east", along(f, arrow, 0, 0), "#ff5252", 12);
    knob("north", along(f, 0, arrow, 0), "#52ff7a", 12);
    knob("up", along(f, 0, 0, arrow), "#5b8cff", 12);
    // Range and field-of-view handles on the far edge, at the apex's height.
    const at = (bearing, distance) => along(f, Math.sin((bearing * Math.PI) / 180) * distance, Math.cos((bearing * Math.PI) / 180) * distance, -aim.mast);
    knob("range", at(aim.heading, aim.range), "#ffd23f", 15);
    knob("fov-left", at(aim.heading - aim.fov / 2, aim.range), "#ffffff", 12);
    knob("fov-right", at(aim.heading + aim.fov / 2, aim.range), "#ffffff", 12);
    earth.governor.burst(400);
  }

  const partOf = (picked) => {
    const id = picked?.id?.id;
    return typeof id === "string" && id.startsWith(PREFIX) ? picked.id.name : null;
  };

  // What a drag of one part to a pointer ray means for the aim.
  function patchFor(part, ray, start) {
    const f = start.frame;
    const o = { x: ray.origin.x, y: ray.origin.y, z: ray.origin.z };
    const d = { x: ray.direction.x, y: ray.direction.y, z: ray.direction.z };
    const aim = start.aim;
    if (part === "heading" || part === "range" || part.startsWith("fov")) {
      // Horizontal plane through the apex (heading) or through the ground under it (range, FOV).
      const level = part === "heading" ? f.apex : add(f.apex, scale(f.up, -aim.mast));
      const hit = rayPlaneIntersect(o, d, level, f.up);
      if (!hit) return null;
      const v = sub(hit, level);
      const east = dot(v, f.east), north = dot(v, f.north);
      const bearing = bearingOf(east, north);
      if (part === "heading") return { heading: Math.round(bearing) % 360 };
      if (part === "range") return { range: Math.round(Cesium.Math.clamp(Math.hypot(east, north), 20, start.maxRange)) };
      return { fov: Math.round(Cesium.Math.clamp(Math.abs(bearingDelta(aim.heading, bearing)) * 2, 5, 150)) };
    }
    if (part === "pitch") {
      const h = (aim.heading * Math.PI) / 180;
      const fwd = add(scale(f.east, Math.sin(h)), scale(f.north, Math.cos(h)));
      const right = add(scale(f.east, Math.cos(h)), scale(f.north, -Math.sin(h)));
      const hit = rayPlaneIntersect(o, d, f.apex, right);
      if (!hit) return null;
      return { pitch: Math.round(Cesium.Math.clamp(ringAngle(hit, f.apex, fwd, f.up) * DEG, -60, 45)) };
    }
    const axis = { east: f.east, north: f.north, up: f.up }[part];
    if (!axis) return null;
    const t = closestParamOnAxis(o, d, f.apex, axis);
    if (t === null) return null;
    if (start.t === undefined) start.t = t;
    const delta = t - start.t;
    if (part === "up") return { mast: Math.round(Cesium.Math.clamp(aim.mast + delta, 1, 400) * 10) / 10 };
    const key = part === "east" ? "offsetEast" : "offsetNorth";
    return { [key]: Math.round(Cesium.Math.clamp((aim[key] ?? 0) + delta, -900, 900) * 10) / 10 };
  }

  const handler = new Cesium.ScreenSpaceEventHandler(scene.canvas);
  const controller = scene.screenSpaceCameraController;
  handler.setInputAction((event) => {
    if (!active) return;
    const part = partOf(scene.pick(event.position, 12, 12));
    if (!part) return;
    const f = frame();
    if (!f) return;
    drag = { id: part, frame: f, aim: { ...f.aim }, maxRange: viewshed.current.layer.id === "alertca-cameras" ? 30000 : 3000 };
    controller.enableInputs = false;
    document.body.classList.add("is-gizmo-drag");
    draw();
  }, Cesium.ScreenSpaceEventType.LEFT_DOWN);
  let pending = 0;
  handler.setInputAction((event) => {
    if (!active) return;
    if (drag) {
      const ray = viewer.camera.getPickRay(event.endPosition);
      const patch = ray && patchFor(drag.id, ray, drag);
      if (!patch) return;
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => { viewshed.setAim(patch); onChange?.(patch); });
      return;
    }
    // Hover highlight, throttled to the frame rate by Cesium's own move events.
    const part = partOf(scene.pick(event.endPosition, 10, 10));
    // The globe's own camera takes a press before this handler sees it, so camera input is switched
    // off while the pointer is over a handle: a drag then moves the handle, never the view.
    if (part !== hover) { hover = part; controller.enableInputs = !part; scene.canvas.style.cursor = part ? "grab" : ""; draw(); }
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
  handler.setInputAction(() => {
    if (!drag) return;
    drag = null;
    controller.enableInputs = !hover;
    document.body.classList.remove("is-gizmo-drag");
    draw();
  }, Cesium.ScreenSpaceEventType.LEFT_UP);

  // The viewshed redraws after every aim change and selection; follow it.
  viewshed.onDraw = () => { if (active) draw(); };

  function setActive(on) {
    active = Boolean(on) && Boolean(viewshed.current);
    if (!active) { drag = null; hover = null; controller.enableInputs = true; scene.canvas.style.cursor = ""; }
    draw();
    return active;
  }

  return {
    setActive,
    get active() { return active; },
    get parts() { return source.entities.values.map((e) => e.name); },
    /** Screen position of a part's knob, for tests and keyboard focus. */
    screenOf(part) {
      const entity = source.entities.getById(PREFIX + part);
      const position = entity?.position?.getValue(viewer.clock.currentTime);
      return position ? Cesium.SceneTransforms.worldToWindowCoordinates(scene, position) : null;
    },
  };
}
