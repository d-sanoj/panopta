import { Cesium } from "./scene.js";

const EYE_HEIGHT = 1.75;
const WALK_SPEED = 4;
export const STREET_PITCH_MIN = -65;
export const STREET_PITCH_MAX = 85;
const controls = ["enableRotate", "enableTilt", "enableTranslate", "enableZoom", "enableLook", "enableCollisionDetection"];
const directions = new Map([
  ["w", "forward"], ["arrowup", "forward"], ["s", "back"], ["arrowdown", "back"],
  ["a", "left"], ["arrowleft", "left"], ["d", "right"], ["arrowright", "right"],
]);

export function createStreetCamera(earth, { blocked, onChange }) {
  const { camera, canvas, globe, screenSpaceCameraController: controller, postUpdate } = earth.scene;
  const ellipsoid = globe.ellipsoid;
  const position = new Cesium.Cartesian3();
  const frame = new Cesium.Matrix4();
  const offset = new Cesium.Cartesian3();
  const next = new Cesium.Cartographic();
  const destination = new Cesium.Cartesian3();
  const inputs = new Map();
  let saved, ground, heading, pitch, drag;
  let animation = 0, lastTime = 0, removeUpdate, removeTerrain;

  function apply() {
    ellipsoid.cartographicToCartesian(ground, position);
    Cesium.Cartesian3.multiplyByScalar(ellipsoid.geodeticSurfaceNormal(position, offset), EYE_HEIGHT, offset);
    Cesium.Cartesian3.add(position, offset, destination);
    camera.setView({ destination, orientation: { heading, pitch, roll: 0 } });
    earth.scene.requestRender();
  }

  function setPitch(degrees) {
    if (!saved) return;
    pitch = Cesium.Math.toRadians(Cesium.Math.clamp(degrees, STREET_PITCH_MIN, STREET_PITCH_MAX));
    apply();
    onChange();
  }

  function move(forward, right, distance) {
    const length = Math.hypot(forward, right);
    if (!length) return;
    const sin = Math.sin(heading), cos = Math.cos(heading);
    const step = distance / length;
    Cesium.Transforms.eastNorthUpToFixedFrame(position, ellipsoid, frame);
    Cesium.Cartesian3.fromElements((forward * sin + right * cos) * step, (forward * cos - right * sin) * step, 0, offset);
    Cesium.Matrix4.multiplyByPoint(frame, offset, offset);
    ellipsoid.cartesianToCartographic(offset, next);
    if (blocked?.(next) && !blocked(ground)) return;
    const height = globe.getHeight(next) ?? ground.height;
    Cesium.Cartographic.clone(next, ground);
    ground.height = height;
    apply();
  }

  function tick(time) {
    animation = 0;
    if (!inputs.size || !saved) return;
    const elapsed = Math.min((time - lastTime) / 1000, 0.05);
    lastTime = time;
    const held = new Set(inputs.values());
    move(Number(held.has("forward")) - Number(held.has("back")),
      Number(held.has("right")) - Number(held.has("left")), WALK_SPEED * elapsed);
    animation = requestAnimationFrame(tick);
  }

  function hold(key, direction) {
    inputs.set(key, direction);
    if (!animation) {
      lastTime = performance.now();
      animation = requestAnimationFrame(tick);
    }
  }

  function stopMovement() {
    inputs.clear();
    cancelAnimationFrame(animation);
    animation = 0;
    drag = null;
  }

  function stop(restore = false) {
    if (!saved) return;
    const previous = saved;
    saved = null;
    stopMovement();
    removeUpdate();
    removeTerrain();
    controls.forEach((key, index) => { controller[key] = previous.controls[index]; });
    canvas.classList.remove("street-camera");
    if (restore) camera.setView(previous.view);
    earth.scene.requestRender();
    onChange();
  }

  function start(target) {
    if (!target || !controller.enableInputs || !Cesium.Matrix4.equals(camera.transform, Cesium.Matrix4.IDENTITY)) return false;
    camera.cancelFlight();
    saved = {
      controls: controls.map((key) => controller[key]),
      view: { destination: Cesium.Cartesian3.clone(camera.positionWC), orientation: { heading: camera.heading, pitch: camera.pitch, roll: camera.roll } },
    };
    ground = ellipsoid.cartesianToCartographic(target);
    // If the centre lands on a loaded building, look for open ground around its footprint.
    if (blocked?.(ground)) {
      Cesium.Transforms.eastNorthUpToFixedFrame(target, ellipsoid, frame);
      search: for (const radius of [6, 12, 24, 48, 96]) {
        for (let i = 0; i < 8; i++) {
          const angle = i * Math.PI / 4;
          Cesium.Cartesian3.fromElements(radius * Math.cos(angle), radius * Math.sin(angle), 0, offset);
          Cesium.Matrix4.multiplyByPoint(frame, offset, offset);
          ellipsoid.cartesianToCartographic(offset, next);
          if (blocked(next)) continue;
          Cesium.Cartographic.clone(next, ground);
          break search;
        }
      }
    }
    ground.height = globe.getHeight(ground) ?? ground.height;
    heading = camera.heading;
    pitch = 0;
    controls.forEach((key) => { controller[key] = false; });
    canvas.classList.add("street-camera");
    apply();
    // Release the controls if another camera mode takes over.
    removeUpdate = postUpdate.addEventListener(() => {
      if (!controller.enableInputs || !Cesium.Matrix4.equals(camera.transform, Cesium.Matrix4.IDENTITY)
        || Cesium.Cartesian3.distanceSquared(camera.positionWC, destination) > 0.0025
        || Math.abs(camera.pitch - pitch) > 0.001
        || Math.abs(Cesium.Math.negativePiToPi(camera.heading - heading)) > 0.001) {
        stop();
      }
    });
    removeTerrain = globe.tileLoadProgressEvent.addEventListener((remaining) => {
      if (remaining) return;
      const height = globe.getHeight(ground);
      if (height === undefined || Math.abs(height - ground.height) <= 0.05) return;
      ground.height = height;
      apply();
    });
    onChange();
    return true;
  }

  document.addEventListener("keydown", (event) => {
    if (!saved || event.metaKey || event.ctrlKey || event.altKey
      || event.target.closest?.("input, textarea, select, [contenteditable]")) return;
    const key = event.key.toLowerCase();
    const direction = directions.get(key);
    if (!direction) return;
    event.preventDefault();
    event.stopPropagation();
    hold(key, direction);
  }, true);
  document.addEventListener("keyup", (event) => inputs.delete(event.key.toLowerCase()), true);
  window.addEventListener("blur", stopMovement);

  canvas.addEventListener("pointerdown", (event) => {
    if (!saved || event.button !== 0 || drag) return;
    canvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  canvas.addEventListener("pointermove", (event) => {
    if (event.pointerId !== drag?.id) return;
    heading = Cesium.Math.zeroToTwoPi(heading + Cesium.Math.toRadians((drag.x - event.clientX) * 0.24));
    setPitch(Cesium.Math.toDegrees(pitch) + (event.clientY - drag.y) * 0.24);
    drag.x = event.clientX;
    drag.y = event.clientY;
  });
  canvas.addEventListener("lostpointercapture", (event) => {
    if (event.pointerId === drag?.id) drag = null;
  });

  function bindButton(button, direction) {
    let pressedAt;
    const step = () => move(Number(direction === "forward") - Number(direction === "back"),
      Number(direction === "right") - Number(direction === "left"), 1);
    button.addEventListener("pointerdown", (event) => {
      if (!saved || event.button !== 0) return;
      button.setPointerCapture(event.pointerId);
      pressedAt = performance.now();
      hold(button, direction);
    });
    button.addEventListener("pointerup", () => {
      if (inputs.delete(button) && performance.now() - pressedAt < 100) step();
    });
    button.addEventListener("lostpointercapture", () => inputs.delete(button));
    button.addEventListener("click", (event) => {
      if (!saved || event.detail) return;
      step();
    });
  }

  return { start, stop, setPitch, bindButton, get active() { return Boolean(saved); },
    get pitch() { return Cesium.Math.toDegrees(pitch); } };
}
