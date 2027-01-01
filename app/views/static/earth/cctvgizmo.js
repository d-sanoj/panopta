// Handles in the 3D scene that aim the selected camera's view cone (viewshed.js): two rings turn and tilt it, three
// arrows move the camera, and knobs on the ground set how far and how wide it sees.
//
// All dragging is worked out in metres east, north and up of the camera, in the frame it had when the drag began. What a
// drag changes is added to the aim it began with, so nothing jumps to the pointer.

import { TO_HORIZON } from "./farside.js";
import { Cesium } from "./scene.js";

// --- Pure geometry on {x, y, z} --------------------------------------------------------------------

const DEG = 180 / Math.PI;
const ORIGIN = { x: 0, y: 0, z: 0 }, EAST = { x: 1, y: 0, z: 0 }, NORTH = { x: 0, y: 1, z: 0 }, UP = { x: 0, y: 0, z: 1 };
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const minus = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// Under one degree between a ray and a plane or an axis, the pointer's next pixel would mean metres upon metres.
const GRAZING = Math.sin(1 / DEG);

/** Metres along an axis to the spot nearest to the ray; null when the two run side by side. */
export function placeAlong(rayOrigin, rayDir, axisOrigin, axisDir) {
  const between = minus(rayOrigin, axisOrigin);
  const rr = dot(rayDir, rayDir), ra = dot(rayDir, axisDir), aa = dot(axisDir, axisDir);
  const apart = rr * aa - ra * ra; // the squared sine of their angle, times both lengths
  if (!(apart > GRAZING * GRAZING * rr * aa)) return null;
  return ((rr * dot(between, axisDir) - ra * dot(between, rayDir)) / apart) * Math.sqrt(aa);
}

/** Where a ray meets a plane; null when it only grazes the plane or the plane lies behind it. */
export function meetPlane(rayOrigin, rayDir, planeOrigin, planeNormal) {
  const towards = dot(rayDir, planeNormal);
  if (!(Math.abs(towards) > GRAZING * Math.sqrt(dot(rayDir, rayDir) * dot(planeNormal, planeNormal)))) return null;
  const way = dot(minus(planeOrigin, rayOrigin), planeNormal) / towards;
  if (way < 0) return null;
  return { x: rayOrigin.x + rayDir.x * way, y: rayOrigin.y + rayDir.y * way, z: rayOrigin.z + rayDir.z * way };
}

/** The angle of a point round a ring, in radians from the direction `a` towards `b`. */
export function ringAngle(point, centre, a, b) {
  const out = minus(point, centre);
  return Math.atan2(dot(out, b), dot(out, a));
}

/** The compass bearing (0 to 360) of a way east and north. */
export const bearingOf = (east, north) => (Math.atan2(east, north) * DEG + 360) % 360;

/** The shorter turn from one bearing to another, over -180 up to 180. */
export function turnBetween(from, to) {
  const turn = (((to - from) % 360) + 360) % 360;
  return turn > 180 ? turn - 360 : turn;
}

// --- What a drag means -------------------------------------------------------------------------------

const AXES = { east: EAST, north: NORTH, up: UP };
const TURNS = new Set(["heading", "pitch", "fov-left", "fov-right"]); // read in degrees; the others in metres
const forward = (heading) => ({ x: Math.sin(heading / DEG), y: Math.cos(heading / DEG), z: 0 });

/** Where on its scale the pointer's ray holds a handle: degrees or metres. The camera stands at 0, 0, 0. Null when the
 *  ray does not say. */
export function readHandle(part, rayOrigin, rayDir, aim) {
  if (AXES[part]) return placeAlong(rayOrigin, rayDir, ORIGIN, AXES[part]);
  if (part === "pitch") {
    const ahead = forward(aim.heading), side = { x: ahead.y, y: -ahead.x, z: 0 };
    const at = meetPlane(rayOrigin, rayDir, ORIGIN, side);
    return at && ringAngle(at, ORIGIN, ahead, UP) * DEG;
  }
  const at = meetPlane(rayOrigin, rayDir, part === "heading" ? ORIGIN : { x: 0, y: 0, z: -aim.mast }, UP);
  return at && (part === "range" ? Math.hypot(at.x, at.y) : bearingOf(at.x, at.y));
}

const tenth = (value) => Math.round(value * 10) / 10;
const FARTHEST = 3000, FARTHEST_MOUNTAIN = 30000; // metres; ALERTCalifornia's cameras look across whole valleys
const OFFSET = 900; // metres the camera may be moved from where its source puts it

/** The change to an aim after a handle went `moved` degrees or metres along its scale. */
export function aimPatch(part, aim, moved, layerId) {
  switch (part) {
    case "heading": return { heading: ((Math.round(aim.heading + moved) % 360) + 360) % 360 };
    case "pitch": return { pitch: clamp(Math.round(aim.pitch + moved), -60, 45) };
    case "range": return { range: clamp(Math.round(aim.range + moved), 20, layerId === "alertca-cameras" ? FARTHEST_MOUNTAIN : FARTHEST) };
    // The view stays symmetrical round the heading, so one side moving a degree opens it by two.
    case "fov-left": return { fov: clamp(Math.round(aim.fov - 2 * moved), 5, 150) };
    case "fov-right": return { fov: clamp(Math.round(aim.fov + 2 * moved), 5, 150) };
    case "up": return { mast: clamp(tenth(aim.mast + moved), 1, 400) };
    case "east": return { offsetEast: clamp(tenth((aim.offsetEast ?? 0) + moved), -OFFSET, OFFSET) };
    case "north": return { offsetNorth: clamp(tenth((aim.offsetNorth ?? 0) + moved), -OFFSET, OFFSET) };
    default: return {};
  }
}

// --- The handles in the scene --------------------------------------------------------------------------

const DARK = "#06141c";
const STEPS = 64; // corners of a ring
const LEVEL_RING = 1, UPRIGHT_RING = 0.8, ARROW_FROM = 0.15, ARROW_GRIP = 1.12, ARROW_TO = 1.35; // in gizmo sizes
const LINE_REACH = 9, KNOB_REACH = 14, FINGER = 1.8; // pixels from a handle that still hold it; a finger needs more
const gizmoSize = (range) => clamp(range / 8, 6, 60);

const ring = (radius, corner) => Array.from({ length: STEPS + 1 }, (_, i) => {
  const angle = ((i % STEPS) / STEPS) * 2 * Math.PI;
  return corner(radius * Math.cos(angle), radius * Math.sin(angle));
});
const arrow = (axis) => [ARROW_FROM, ARROW_GRIP, ARROW_TO].map((far) => [axis.x * far, axis.y * far, axis.z * far]);

// Lines are given once, in gizmo sizes round the camera; moving them only changes a matrix. The upright ring is drawn
// facing east and turned to the heading.
const LINES = [
  { part: "heading", color: "#35d8ff", points: ring(LEVEL_RING, (a, b) => [a, b, 0]) },
  { part: "pitch", color: "#ff5fd0", points: ring(UPRIGHT_RING, (a, b) => [a, 0, b]) },
  { part: "east", color: "#ff5252", points: arrow(EAST) },
  { part: "north", color: "#52ff7a", points: arrow(NORTH) },
  { part: "up", color: "#5b8cff", points: arrow(UP) },
];
const KNOBS = [
  { part: "range", color: "#ffd23f", size: 15, side: 0 },
  { part: "fov-left", color: "#ffffff", size: 13, side: -0.5 },
  { part: "fov-right", color: "#ffffff", size: 13, side: 0.5 },
];

/** Pixels from a point to a chain of screen points; NaN marks a point that is behind the eye. */
function pixelsTo(chain, x, y) {
  let nearest = Infinity;
  for (let i = 0; i < chain.length; i += 2) {
    const ax = chain[i], ay = chain[i + 1];
    let toX = x - ax, toY = y - ay;
    if (i + 2 < chain.length) {
      const bx = chain[i + 2] - ax, by = chain[i + 3] - ay, along = bx * bx + by * by;
      const share = along > 0 ? clamp((toX * bx + toY * by) / along, 0, 1) : 0;
      toX -= bx * share; toY -= by * share;
    }
    const far = toX * toX + toY * toY;
    if (far < nearest) nearest = far; // never true for NaN
  }
  return Math.sqrt(nearest);
}

export function createCctvGizmo(earth, viewshed, { onChange } = {}) {
  const { scene } = earth, { canvas } = scene;
  const { Cartesian2, Cartesian3, Color, Matrix3, Matrix4 } = Cesium;
  const controller = scene.screenSpaceCameraController;

  let handles = null; // what is drawn, while the gizmo is on
  let base = null;    // where the camera stood when the cone was last drawn, and the aim of that drawing
  let hovered = null, drag = null, frame = 0, tookInput = false, listening = null;
  const level = new Matrix4(), upright = new Matrix4(); // size and place of the lines, shared by all of them
  const spot = new Cartesian3(), pixel = new Cartesian2(), nudge = new Cartesian3(), turn = new Matrix3();

  // --- Drawing ---

  // Drawn over the ground and over each other in order: the dark rim first, then the coloured line.
  function lineOf(corners, width, css, isArrow) {
    const kind = isArrow ? Cesium.Material.PolylineArrowType : Cesium.Material.ColorType;
    const points = isArrow ? [corners[0], corners.at(-1)] : corners; // an arrow's head is measured along one straight piece
    return new Cesium.Primitive({
      geometryInstances: new Cesium.GeometryInstance({ geometry: new Cesium.PolylineGeometry({
        positions: points.map(([x, y, z]) => new Cartesian3(x, y, z)), width, arcType: Cesium.ArcType.NONE,
        vertexFormat: Cesium.PolylineMaterialAppearance.VERTEX_FORMAT,
      }) }),
      appearance: new Cesium.PolylineMaterialAppearance({
        material: Cesium.Material.fromType(kind, { color: Color.fromCssColorString(css) }),
        renderState: { depthTest: { enabled: false }, depthMask: false },
      }),
      asynchronous: false, allowPicking: false,
    });
  }

  function build() {
    const group = scene.primitives.add(new Cesium.PrimitiveCollection());
    const list = LINES.map(({ part, color, points }) => {
      const isArrow = Boolean(AXES[part]), modelMatrix = part === "pitch" ? upright : level;
      const rim = group.add(lineOf(points, isArrow ? 20 : 6, DARK, isArrow));
      const line = group.add(lineOf(points, isArrow ? 15 : 3.5, color, isArrow));
      rim.modelMatrix = line.modelMatrix = modelMatrix;
      return { part, reach: LINE_REACH, matrix: modelMatrix, places: points.map(([x, y, z]) => new Cartesian3(x, y, z)),
        screen: new Float64Array(points.length * 2), color: Color.fromCssColorString(color), drawn: [part, part],
        paint: (shade) => { line.appearance.material.uniforms.color = shade; } };
    });
    const points = group.add(new Cesium.PointPrimitiveCollection());
    for (const { part, color, size, side } of KNOBS) {
      const shade = Color.fromCssColorString(color);
      const point = points.add({ pixelSize: size, color: shade, outlineColor: Color.fromCssColorString(DARK), outlineWidth: 2,
        disableDepthTestDistance: TO_HORIZON });
      list.push({ part, side, point, reach: KNOB_REACH, matrix: null, places: [new Cartesian3()], screen: new Float64Array(2), color: shade,
        drawn: [part], paint: (next) => { point.color = next; } });
    }
    return { group, list };
  }

  const ready = () => Boolean(base && base.of === viewshed.current);

  // The camera's own frame (east, north, up) for the aim as it is now. The cone follows a change only a moment later,
  // once the terrain under it has been read; until then the way it moved is added here.
  function standNow() {
    const { aim } = viewshed.current, was = base.aim;
    nudge.x = (aim.offsetEast ?? 0) - (was.offsetEast ?? 0);
    nudge.y = (aim.offsetNorth ?? 0) - (was.offsetNorth ?? 0);
    nudge.z = aim.mast - was.mast;
    return Matrix4.multiplyByTranslation(base.frame, nudge, new Matrix4());
  }

  function place() {
    if (!handles) return;
    handles.group.show = ready();
    if (handles.group.show) {
      const { aim } = viewshed.current, stand = standNow();
      Matrix4.multiplyByUniformScale(stand, gizmoSize(aim.range), level);
      Matrix4.multiplyByMatrix3(level, Matrix3.fromRotationZ((90 - aim.heading) / DEG, turn), upright);
      for (const { side, point, places } of handles.list) {
        if (!point) continue;
        const bearing = (aim.heading + side * aim.fov) / DEG;
        nudge.x = Math.sin(bearing) * aim.range; nudge.y = Math.cos(bearing) * aim.range; nudge.z = -aim.mast;
        point.position = Matrix4.multiplyByPoint(stand, nudge, places[0]);
      }
    }
    earth.governor.kick();
  }

  viewshed.onDraw = () => {
    const { current } = viewshed;
    if (!current?.apex) return;
    base = { of: current, aim: current.aim, frame: Cesium.Transforms.eastNorthUpToFixedFrame(current.apex) };
    place();
  };

  // --- Finding the handle under the pointer ---

  function project() {
    for (const { matrix, places, screen } of handles.list) {
      for (let i = 0; i < places.length; i++) {
        const world = matrix ? Matrix4.multiplyByPoint(matrix, places[i], spot) : places[i];
        const at = Cesium.SceneTransforms.worldToWindowCoordinates(scene, world, pixel);
        screen[i * 2] = at ? at.x : NaN;
        screen[i * 2 + 1] = at ? at.y : NaN;
      }
    }
  }

  function handleAt(x, y, wider = 1) {
    if (!handles?.group.show) return null;
    project();
    let best = null, least = 1;
    for (const handle of handles.list) {
      const share = pixelsTo(handle.screen, x, y) / (handle.reach * wider);
      if (share < least) { least = share; best = handle; }
    }
    return best;
  }

  /** Where in the window a handle can be held. On a ring that is the lowest place clear of the other handles: the near
   *  side, where a move along the ring turns it most. */
  function screenOf(part) {
    const handle = handles?.group.show && handles.list.find((one) => one.part === part);
    if (!handle) return null;
    project();
    const { screen } = handle, at = (i) => (Number.isNaN(screen[i]) ? null : { x: screen[i], y: screen[i + 1] });
    if (screen.length <= 6) return at(AXES[part] ? 2 : 0); // an arrow is held near its head
    let best = null, clearest = -1;
    for (let i = 0; i < screen.length; i += 2) {
      const x = screen[i], y = screen[i + 1];
      if (!(x > 0 && y > 0 && x < canvas.clientWidth && y < canvas.clientHeight)) continue;
      let room = 2 * LINE_REACH; // more than this is no better
      for (const other of handles.list) if (other !== handle) room = Math.min(room, pixelsTo(other.screen, x, y));
      if (room > clearest || (room === clearest && y > best.y)) { clearest = room; best = { x, y }; }
    }
    return best;
  }

  // --- Pointer ---

  // The globe's camera takes a press before anything else can, so its input is off while a handle is held or could be.
  // Only what was switched off here is switched on again.
  function takeInput(on) {
    if (on === tookInput || (on && !controller.enableInputs)) return;
    controller.enableInputs = !on;
    tookInput = on;
  }

  function hover(handle) {
    // The globe's own hover check may still clear the canvas's cursor a moment later; it then takes its parent's.
    for (const node of [canvas, canvas.parentElement]) if (node && (handle || hovered)) node.style.cursor = handle ? "grab" : "";
    takeInput(Boolean(handle));
    if (handle === hovered) return;
    hovered?.paint(hovered.color);
    handle?.paint(Color.WHITE);
    hovered = handle;
    earth.governor.kick();
  }

  const spotOf = (event) => {
    const box = canvas.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };

  function step() {
    frame = 0;
    if (!drag || !viewshed.current) return;
    pixel.x = drag.at[0]; pixel.y = drag.at[1];
    const ray = scene.camera.getPickRay(pixel);
    if (!ray) return;
    const origin = Matrix4.multiplyByPoint(drag.inward, ray.origin, new Cartesian3());
    const direction = Matrix4.multiplyByPointAsVector(drag.inward, ray.direction, new Cartesian3());
    const { part, aim } = drag, now = readHandle(part, origin, direction, aim);
    if (now === null) return;
    // Added up move by move, so a turn through south, or a ring pulled round more than once, does not leap back.
    if (drag.last !== null) drag.moved += TURNS.has(part) ? turnBetween(drag.last, now) : now - drag.last;
    drag.last = now;
    const patch = aimPatch(part, aim, drag.moved, viewshed.current.layer?.id);
    const [key] = Object.keys(patch);
    if (viewshed.current.aim[key] === patch[key]) return;
    viewshed.setAim(patch);
    onChange?.(patch);
    place();
  }

  function press(event) {
    if (drag || event.button !== 0 || !event.isPrimary || !ready()) return;
    const at = spotOf(event), handle = handleAt(...at, event.pointerType === "touch" ? FINGER : 1);
    if (!handle) return;
    event.preventDefault();
    event.stopImmediatePropagation(); // neither the globe nor what lies under the handle is meant
    hover(handle);
    drag = { part: handle.part, id: event.pointerId, at, last: null, moved: 0, aim: viewshed.current.aim,
      inward: Matrix4.inverseTransformation(standNow(), new Matrix4()) };
    document.body.classList.add("is-gizmo-drag");
    try { canvas.setPointerCapture(event.pointerId); } catch { /* the pointer is already gone */ }
    step(); // where the handle was taken
  }

  function move(event) {
    if (drag) {
      if (event.pointerId !== drag.id) return;
      event.stopImmediatePropagation();
      if (!event.buttons) { release(event); return; } // let go outside the window
      drag.at = spotOf(event);
      frame ||= requestAnimationFrame(step);
      return;
    }
    if (event.buttons) return; // the globe itself is being dragged
    const handle = handleAt(...spotOf(event));
    hover(handle);
    if (handle) event.stopImmediatePropagation();
  }

  function release(event) {
    if (!drag || (event && event.pointerId !== drag.id)) return;
    if (frame) { cancelAnimationFrame(frame); step(); } // the last move still counts
    drag = null;
    document.body.classList.remove("is-gizmo-drag");
    hover(event?.type === "pointerup" && event.pointerType !== "touch" ? handleAt(...spotOf(event)) : null);
  }

  function listen() {
    listening = new AbortController();
    const how = { signal: listening.signal, capture: true };
    canvas.addEventListener("pointerdown", press, how);
    canvas.addEventListener("pointermove", move, how);
    canvas.addEventListener("pointerleave", () => { if (!drag) hover(null); }, how);
    canvas.addEventListener("lostpointercapture", release, how);
    for (const ending of ["pointerup", "pointercancel"]) window.addEventListener(ending, release, how);
  }

  function setActive(on) {
    if (on && !handles) {
      if (!viewshed.current) return false;
      handles = build();
      listen();
      place();
      earth.governor.burst(400); // new lines are ready to show one frame after they are first drawn
    } else if (!on && handles) {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      listening.abort();
      drag = null;
      document.body.classList.remove("is-gizmo-drag");
      hover(null);
      scene.primitives.remove(handles.group);
      handles = null;
      earth.governor.kick();
    }
    return Boolean(handles);
  }

  return {
    setActive, screenOf,
    get active() { return Boolean(handles); },
    get parts() { return handles?.group.show ? handles.list.flatMap((handle) => handle.drawn) : []; },
  };
}
