// Scenes: the camera and the view (layers, basemap, imagery dates, searches, selection) as one object.
// Share links (`#scene=`), Stories chapters and the orbit key use it. Older scene links and story files
// may also carry drawings, tour shots and data packs; those are ignored.

import { Cesium } from "./scene.js";

export function createScenes(earth, { say, getScene, setScene }) {
  const { viewer, scene } = earth;
  let playing = null;

  function camera() {
    const cam = viewer.camera;
    const c = cam.positionCartographic;
    return {
      lon: Cesium.Math.toDegrees(c.longitude), lat: Cesium.Math.toDegrees(c.latitude), height: c.height,
      heading: Cesium.Math.toDegrees(cam.heading), pitch: Cesium.Math.toDegrees(cam.pitch), roll: Cesium.Math.toDegrees(cam.roll),
    };
  }

  function goTo(item, duration) {
    return new Promise((resolve) => {
      viewer.camera.flyTo({
        destination: Cesium.Cartesian3.fromDegrees(item.lon, item.lat, item.height),
        orientation: { heading: Cesium.Math.toRadians(item.heading), pitch: Cesium.Math.toRadians(item.pitch), roll: Cesium.Math.toRadians(item.roll ?? 0) },
        duration, easingFunction: Cesium.EasingFunction.QUADRATIC_IN_OUT,
        complete: resolve, cancel: resolve,
      });
    });
  }

  // Orbit the point at the centre of the screen: a slow cinematic turn.
  function orbit() {
    const canvas = scene.canvas;
    const centre = new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2);
    const target = scene.pickPosition(centre) ?? viewer.camera.pickEllipsoid(centre);
    if (!target) return;
    const token = {};
    playing = token;
    document.body.classList.add("is-touring");
    const range = Cesium.Cartesian3.distance(viewer.camera.positionWC, target);
    let heading = viewer.camera.heading;
    const pitch = Math.min(-0.25, viewer.camera.pitch);
    const tick = () => {
      if (playing !== token) return;
      heading += 0.0025;
      viewer.camera.lookAt(target, new Cesium.HeadingPitchRange(heading, pitch, range));
      requestAnimationFrame(tick);
    };
    tick();
  }

  function stop() {
    playing = null;
    viewer.camera.cancelFlight();
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    document.body.classList.remove("is-touring");
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && playing) stop();
  });

  function snapshot() {
    return { app: "panopta", version: 1, saved: new Date().toISOString(), camera: camera(), ...getScene() };
  }

  async function restore(data) {
    if (!data || !["panopta", "tbd-earth"].includes(data.app)) throw new Error("Not a scene file from this app.");
    await setScene(data);
    if (data.camera) await goTo(data.camera, 2.5);
  }

  async function copyLink() {
    const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(snapshot())))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const url = `${location.origin}${location.pathname}#scene=${encoded}`;
    if (url.length > 60000) { say?.("This scene is too big for a link."); return; }
    try { await navigator.clipboard.writeText(url); say?.("Link to this scene copied."); }
    catch { prompt("Copy this link:", url); }
  }

  async function fromHash() {
    const match = location.hash.match(/scene=([A-Za-z0-9_-]+)/);
    if (!match) return false;
    try {
      const json = decodeURIComponent(escape(atob(match[1].replace(/-/g, "+").replace(/_/g, "/"))));
      await restore(JSON.parse(json));
      return true;
    } catch { say?.("The scene in this link could not be read."); return false; }
  }

  return { snapshot, restore, copyLink, fromHash, orbit, stop };
}
