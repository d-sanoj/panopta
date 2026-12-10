// Moving clouds: the whole planet's cloud tops every 10 minutes, drawn as a layer above the globe.
//
// The server (/weather/clouds) merges five geostationary satellites (GOES-West, GOES-East, Meteosat,
// Meteosat over the Indian Ocean, Himawari; 10-15 minute scans) over NOAA's hourly global infrared
// mosaic into one grey image per 10 minutes, and keys out clear sky: white is thick cold cloud, black
// is clear. Here each frame is the transparency of a white layer 12 km above the ground, so clouds float
// over the real map (with their own shading on the night side) instead of a grey wash flattening it.
//
// Time: the frame nearest the weather timeline (or the world clock) is shown, and every change of frame
// is a blend from the previous one over about a second, so playing the last three hours shows the
// clouds drifting and storms turning rather than a slideshow. Close to the ground the layer fades out
// (its pixels are ~10 km wide); the layer's tiles below stay available as a flat fallback.

import { Cesium } from "./scene.js";
import { getJSON } from "./net.js";

const LAYER_ID = "clouds";
const SHELL_M = 12000;
const LIST_REFRESH_MS = 5 * 60000;
const BLEND_MS = 1100;
const FADE_FROM = 140e3, FADE_TO = 450e3; // camera heights (m) between which the layer fades in

const FABRIC_SOURCE = `
uniform sampler2D image;
uniform sampler2D previous;
uniform float blend;
uniform float opacity;
czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  vec2 st = materialInput.st;
  float cover = mix(texture(previous, st).r, texture(image, st).r, blend);
  // Thick tops bright white; thin cloud a little grey-blue so it reads as haze, not paint.
  material.diffuse = mix(vec3(0.78, 0.82, 0.88), vec3(1.0), cover);
  material.alpha = smoothstep(0.02, 0.9, cover) * opacity;
  material.specular = 0.0;
  return material;
}`;

export function createClouds(earth, { api, layers, weather, say = () => {} }) {
  const { viewer, scene } = earth;
  let st = null; // the clouds layer's state while it is on
  let listing = null;
  let listTimer = 0;
  let primitive = null;
  let material = null;
  const images = new Map(); // frame key → HTMLImageElement (loaded)
  const loading = new Map(); // frame key → Promise
  let shownKey = null;
  let blendStart = 0;
  let wanted = null;
  let failures = 0;

  function build() {
    material = new Cesium.Material({
      fabric: {
        type: "PanoptaClouds",
        uniforms: { image: Cesium.Material.DefaultImageId, previous: Cesium.Material.DefaultImageId, blend: 1, opacity: 0 },
        source: FABRIC_SOURCE,
      },
      translucent: true,
    });
    primitive = scene.primitives.add(new Cesium.Primitive({
      geometryInstances: new Cesium.GeometryInstance({
        geometry: new Cesium.RectangleGeometry({
          rectangle: Cesium.Rectangle.fromDegrees(-180, -90, 180, 90),
          height: SHELL_M,
          granularity: Cesium.Math.toRadians(1),
          vertexFormat: Cesium.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat,
        }),
      }),
      appearance: new Cesium.MaterialAppearance({
        material,
        translucent: true,
        flat: false,
        faceForward: false,
        closed: false,
        materialSupport: Cesium.MaterialAppearance.MaterialSupport.TEXTURED,
      }),
      asynchronous: true,
      shadows: Cesium.ShadowMode.DISABLED,
    }));
    primitive.show = false;
  }

  function report(status, error = null) {
    if (!st) return;
    st.status = status;
    st.error = error;
    st.note = listing?.attribution ?? st.note;
    st.notify?.();
  }

  async function refreshList() {
    clearTimeout(listTimer);
    if (!st) return;
    try {
      listing = await getJSON(`${api}/weather/clouds`);
      failures = 0;
      st.count = new Set(listing.frames.map((frame) => frame.key)).size;
      report("ok");
      choose();
      // Warm the newest frames first, then the rest of the history, one at a time.
      warm([...listing.frames].reverse());
    } catch (error) {
      failures++;
      report("error", error.message);
      // Without the moving layer, the flat infrared tiles still show the clouds.
      if (!listing && failures >= 2) { say("Moving clouds are unavailable right now; showing the flat infrared map."); layers.releaseRaster(LAYER_ID); return; }
    }
    listTimer = setTimeout(refreshList, failures ? 60000 : LIST_REFRESH_MS);
  }

  function load(frame) {
    if (images.has(frame.key)) return Promise.resolve(images.get(frame.key));
    if (loading.has(frame.key)) return loading.get(frame.key);
    const promise = new Promise((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.decoding = "async";
      image.onload = () => { images.set(frame.key, image); loading.delete(frame.key); resolve(image); };
      image.onerror = () => { loading.delete(frame.key); reject(new Error(`Cloud frame ${frame.time} failed`)); };
      image.src = `${api}/weather/clouds/${frame.key}.jpg`;
    });
    loading.set(frame.key, promise);
    return promise;
  }

  // Newest first, three at a time (the server builds a frame from up to ~30 satellite tiles once).
  async function warm(frames) {
    const queue = [...new Map(frames.map((frame) => [frame.key, frame])).values()];
    const worker = async () => {
      while (queue.length) {
        if (!st || listing?.frames.at(-1)?.key !== frames[0]?.key) return; // a newer list took over
        const frame = queue.shift();
        try { await load(frame); } catch { /* the frame is retried when it is wanted */ }
        choose();
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    // Keep memory bounded: frames that left the list go.
    const keys = new Set(listing?.frames.map((frame) => frame.key));
    for (const key of images.keys()) if (!keys.has(key)) images.delete(key);
  }

  // The time the clouds should show: the weather timeline's offset (which also follows the world clock).
  function targetTime() {
    const minutes = weather?.offset ?? 0;
    return Date.now() + minutes * 60000;
  }

  function frameAt(ms) {
    const frames = listing?.frames ?? [];
    let best = frames[0] ?? null;
    for (const frame of frames) if (Date.parse(frame.time) <= ms) best = frame;
    return weather?.offset ? best : frames.at(-1) ?? null;
  }

  function choose() {
    if (!st || !listing) return;
    let frame = frameAt(targetTime());
    if (!frame) return;
    wanted = frame;
    if (frame.key === shownKey) return;
    let image = images.get(frame.key);
    if (!image) {
      load(frame).then(() => wanted?.key === frame.key && choose()).catch(() => {});
      // Meanwhile show the loaded frame nearest in time, so playing never shows an empty sky.
      const target = Date.parse(frame.time);
      let nearest = null;
      for (const other of listing.frames) {
        if (images.has(other.key) && (!nearest || Math.abs(Date.parse(other.time) - target) < Math.abs(Date.parse(nearest.time) - target))) nearest = other;
      }
      if (!nearest || nearest.key === shownKey) return;
      image = images.get(nearest.key);
      frame = nearest;
    }
    if (!primitive) build();
    const current = shownKey ? images.get(shownKey) : null;
    material.uniforms.previous = current ?? image;
    material.uniforms.image = image;
    material.uniforms.blend = current ? 0 : 1;
    blendStart = performance.now();
    shownKey = frame.key;
    st.frameTime = frame.time;
    scene.requestRender();
  }

  // Per frame: the blend between frames and the fade with height.
  scene.preRender.addEventListener(() => {
    if (!primitive || !material) return;
    const on = Boolean(st) && Boolean(shownKey);
    const height = earth.cameraHeight();
    const fade = Math.min(1, Math.max(0, (height - FADE_FROM) / (FADE_TO - FADE_FROM)));
    const opacity = on ? fade * (st?.layer.opacity ? Math.max(0.75, st.layer.opacity) : 0.92) : 0;
    primitive.show = opacity > 0.01;
    material.uniforms.opacity = opacity;
    if (material.uniforms.blend < 1) {
      material.uniforms.blend = Math.min(1, (performance.now() - blendStart) / BLEND_MS);
      scene.requestRender();
    }
  });

  weather?.onChange(() => choose());

  layers.overrideRaster(LAYER_ID, {
    show(state, { notify }) {
      st = state;
      st.notify = notify;
      report("loading");
      refreshList();
      if (primitive) primitive.show = Boolean(shownKey);
      return true;
    },
    hide() {
      clearTimeout(listTimer);
      st = null;
      shownKey = null;
      wanted = null;
      if (primitive) primitive.show = false;
      scene.requestRender();
    },
  });

  return {
    get on() { return Boolean(st); },
    get frames() { return listing?.frames ?? []; },
    get shown() { return shownKey ? listing?.frames.find((frame) => frame.key === shownKey) ?? null : null; },
    get loaded() { return images.size; },
    get distinct() { return new Set(listing?.frames.map((frame) => frame.key)).size; },
    refresh: refreshList,
  };
}
