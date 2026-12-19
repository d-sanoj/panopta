// Director mode: mark up the globe and film it.
//
//   Draw      pins with labels, paths, areas and distance measurements, clamped to the ground
//   Tour      record camera shots, then play them back as a smooth flight with holds between shots
//   Scenes    save everything (camera, layers, basemap, imagery dates, drawings, tour) to a file or a
//             link, and open it again later or on another machine

import { TO_HORIZON } from "./farside.js";
import { Cesium } from "./scene.js";

const STORE = "panopta.earth.director";
const COLORS = ["#ffcf6b", "#7be5fb", "#ff6b8b", "#8bff9a", "#c59bff", "#ffffff"];

import { createPackSession, listPacks } from "./packs.js";

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

function distanceText(meters) {
  return meters >= 1000 ? `${(meters / 1000).toFixed(meters >= 1e5 ? 0 : 2)} km` : `${Math.round(meters)} m`;
}

function geodesicLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = Cesium.Cartographic.fromDegrees(...points[i - 1]);
    const b = Cesium.Cartographic.fromDegrees(...points[i]);
    total += new Cesium.EllipsoidGeodesic(a, b).surfaceDistance;
  }
  return total;
}

export function createDirector(earth, { say, getScene, setScene }) {
  const { viewer, scene } = earth;
  const source = new Cesium.CustomDataSource("director");
  viewer.dataSources.add(source);
  let drawings = [];
  let shots = [];
  let tool = null; // "pin" | "path" | "area" | "measure"
  let colour = COLORS[0];
  let draft = null;
  let playing = null;
  let focusLast = false; // put the cursor in the new drawing's label field
  const packs = createPackSession(earth, { say });
  let packList = null; // bundled and local packs from the server, fetched when the panel first draws

  // --- Drawing ---------------------------------------------------------------------------------
  function groundPoint(position) {
    const picked = scene.pickPositionSupported ? scene.pickPosition(position) : null;
    const point = picked ?? viewer.camera.pickEllipsoid(position, scene.globe.ellipsoid);
    if (!point) return null;
    const c = Cesium.Cartographic.fromCartesian(point);
    return [Cesium.Math.toDegrees(c.longitude), Cesium.Math.toDegrees(c.latitude)];
  }

  function draw(item) {
    const color = Cesium.Color.fromCssColorString(item.color);
    const positions = Cesium.Cartesian3.fromDegreesArray(item.points.flat());
    const entities = [];
    const pick = { kind: "drawing", id: item.id };
    if (item.type === "pin") {
      entities.push(source.entities.add({
        position: positions[0],
        point: { pixelSize: 11, color, outlineColor: Cesium.Color.BLACK, outlineWidth: 2, heightReference: Cesium.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: TO_HORIZON },
        label: item.label ? {
          text: item.label, font: "600 14px Avenir Next, system-ui, sans-serif", fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK, outlineWidth: 3, style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cesium.Cartesian2(0, -20), heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: TO_HORIZON, showBackground: true, distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 1.5e6),
          backgroundColor: Cesium.Color.fromCssColorString("#07131f").withAlpha(0.75),
        } : undefined,
      }));
    } else if (item.type === "area") {
      entities.push(source.entities.add({
        polygon: { hierarchy: positions, material: color.withAlpha(0.25), classificationType: Cesium.ClassificationType.BOTH },
        polyline: { positions: [...positions, positions[0]], width: 2.5, material: color, clampToGround: true },
      }));
    } else {
      entities.push(source.entities.add({
        polyline: {
          positions, width: item.type === "measure" ? 3 : 4, clampToGround: true,
          material: item.type === "measure" ? new Cesium.PolylineDashMaterialProperty({ color, dashLength: 14 }) : new Cesium.PolylineGlowMaterialProperty({ color, glowPower: 0.2 }),
        },
      }));
    }
    if (item.type !== "pin" && (item.label || item.type === "measure")) {
      const end = positions.at(-1);
      entities.push(source.entities.add({
        position: end,
        label: {
          text: item.type === "measure" ? `${item.label ? `${item.label} · ` : ""}${distanceText(geodesicLength(item.points))}` : item.label,
          font: "600 13px Avenir Next, system-ui, sans-serif", fillColor: Cesium.Color.WHITE, showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString("#07131f").withAlpha(0.8), pixelOffset: new Cesium.Cartesian2(0, -16),
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: TO_HORIZON,
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 1.5e6),
        },
      }));
    }
    for (const entity of entities) entity.pick = pick;
    item.entities = entities;
  }

  function redraw() {
    source.entities.removeAll();
    for (const item of drawings) draw(item);
    save();
    render();
  }

  function finish() {
    if (!draft) return;
    // A double-click to finish also lands as clicks: drop points on top of the one before.
    draft.points = draft.points.filter((p, i, all) => i === 0 || Math.hypot(p[0] - all[i - 1][0], p[1] - all[i - 1][1]) > 1e-7);
    const need = draft.type === "area" ? 3 : draft.type === "pin" ? 1 : 2;
    if (draft.points.length >= need) {
      drawings.push({ id: crypto.randomUUID(), type: draft.type, points: draft.points, color: colour, label: "" });
      focusLast = draft.type !== "measure";
    }
    if (draft.preview) source.entities.remove(draft.preview);
    draft = null;
    redraw();
  }

  const handler = new Cesium.ScreenSpaceEventHandler(scene.canvas);
  handler.setInputAction((click) => {
    if (!tool) return;
    const point = groundPoint(click.position);
    if (!point) return;
    draft ??= { type: tool, points: [] };
    draft.points.push(point);
    if (tool === "pin") { finish(); return; }
    if (!draft.preview) {
      draft.preview = source.entities.add({
        polyline: {
          positions: new Cesium.CallbackProperty(() => Cesium.Cartesian3.fromDegreesArray((draft ? [...draft.points, ...(draft.hover ? [draft.hover] : [])] : []).flat()), false),
          width: 2.5, clampToGround: true, material: Cesium.Color.fromCssColorString(colour).withAlpha(0.8),
        },
      });
    }
    if (tool === "measure") say?.(`Distance: ${distanceText(geodesicLength(draft.points))} · double-click to finish`);
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
  handler.setInputAction((move) => {
    if (!tool || !draft) return;
    draft.hover = groundPoint(move.endPosition);
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
  handler.setInputAction(() => { if (tool) finish(); }, Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
  handler.setInputAction(() => { if (tool) finish(); }, Cesium.ScreenSpaceEventType.RIGHT_CLICK);

  function setTool(next) {
    if (draft) finish();
    tool = tool === next ? null : next;
    document.body.classList.toggle("is-drawing", Boolean(tool));
    if (tool) say?.({ pin: "Click to drop a pin.", path: "Click to add points; double-click to finish.", area: "Click the corners; double-click to finish.", measure: "Click points to measure; double-click to finish." }[tool]);
    render();
  }

  // --- Camera tour -----------------------------------------------------------------------------
  function shot() {
    const camera = viewer.camera;
    const c = camera.positionCartographic;
    return {
      lon: Cesium.Math.toDegrees(c.longitude), lat: Cesium.Math.toDegrees(c.latitude), height: c.height,
      heading: Cesium.Math.toDegrees(camera.heading), pitch: Cesium.Math.toDegrees(camera.pitch), roll: Cesium.Math.toDegrees(camera.roll),
      duration: 4, hold: 1.5,
      ...(packs.active.length ? { packIds: packs.active } : {}),
    };
  }

  function goTo(item, duration) {
    // A shot shows exactly its packs: they load during the flight, and the previous shot's go.
    if (packs.declared.length) packs.show(item.packIds ?? []);
    return new Promise((resolve) => {
      viewer.camera.flyTo({
        destination: Cesium.Cartesian3.fromDegrees(item.lon, item.lat, item.height),
        orientation: { heading: Cesium.Math.toRadians(item.heading), pitch: Cesium.Math.toRadians(item.pitch), roll: Cesium.Math.toRadians(item.roll ?? 0) },
        duration, easingFunction: Cesium.EasingFunction.QUADRATIC_IN_OUT,
        complete: resolve, cancel: resolve,
      });
    });
  }

  async function play(loop = false) {
    if (!shots.length) { say?.("Add a shot first: frame the view and press “Add shot”."); return; }
    const token = {};
    playing = token;
    document.body.classList.add("is-touring");
    render();
    do {
      for (const [index, item] of shots.entries()) {
        if (playing !== token) break;
        await goTo(item, index === 0 ? 2 : item.duration);
        if (playing !== token) break;
        await new Promise((resolve) => setTimeout(resolve, item.hold * 1000));
      }
    } while (loop && playing === token);
    if (playing === token) stop();
  }

  // Orbit the point at the centre of the screen: a slow cinematic turn.
  function orbit() {
    const canvas = scene.canvas;
    const target = scene.pickPosition(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2))
      ?? viewer.camera.pickEllipsoid(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2));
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
    render();
  }

  function stop() {
    playing = null;
    viewer.camera.cancelFlight();
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    document.body.classList.remove("is-touring");
    render();
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { if (playing) stop(); if (tool) setTool(tool); }
  });

  // --- Scenes ----------------------------------------------------------------------------------
  function snapshot() {
    return {
      app: "panopta", version: 1, saved: new Date().toISOString(),
      camera: shot(),
      drawings: drawings.map(({ entities, ...rest }) => rest),
      shots,
      ...(packs.declared.length ? { packs: packs.declared, anchors: packs.anchors } : {}),
      ...getScene(),
    };
  }

  async function restore(data) {
    if (!data || !["panopta", "tbd-earth"].includes(data.app)) throw new Error("Not a scene file from this app.");
    drawings = (data.drawings ?? []).filter((item) => Array.isArray(item.points));
    shots = data.shots ?? [];
    if (data.packs?.length) packs.declare(data.packs, data.anchors ?? [], shots);
    else packs.clear();
    redraw();
    await setScene(data);
    if (data.camera) await goTo(data.camera, 2.5);
  }

  function download() {
    const blob = new Blob([JSON.stringify(snapshot(), null, 2)], { type: "application/json" });
    const a = el("a", { href: URL.createObjectURL(blob), download: `scene-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function upload() {
    const input = el("input", { "data-control": "director.file", type: "file", accept: "application/json,.json" });
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      try { await restore(JSON.parse(await file.text())); say?.(`Opened ${file.name}.`); }
      catch (error) { say?.(`Could not open the scene: ${error.message}`); }
    });
    input.click();
  }

  async function copyLink() {
    const data = snapshot();
    const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(data)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const url = `${location.origin}${location.pathname}#scene=${encoded}`;
    if (url.length > 60000) { say?.("This scene is too big for a link; use Save file instead."); return; }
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

  function save() {
    try { localStorage.setItem(STORE, JSON.stringify({ drawings: drawings.map(({ entities, ...rest }) => rest), shots })); } catch { /* private mode */ }
  }

  function load() {
    try {
      const data = JSON.parse(localStorage.getItem(STORE) || "{}");
      drawings = (data.drawings ?? []).filter((item) => Array.isArray(item.points));
      shots = data.shots ?? [];
    } catch { /* ignore */ }
    redraw();
  }

  // Open a pack from the server: its packs, anchors and tour become the current scene's.
  async function openPack(id) {
    const manifest = packList?.packs.find((p) => p.id === id) ?? await getPack(id);
    packs.declare(manifest.packs, manifest.anchors ?? [], manifest.shots ?? []);
    shots = (manifest.shots ?? []).map((item) => ({ ...item }));
    save();
    render();
    say?.(manifest.summary ?? manifest.title);
    if (shots.length) await play(false);
    else packs.show(manifest.packs.map((p) => p.id));
  }
  const getPack = async (id) => { const list = await listPacks(); return list.packs.find((p) => p.id === id) ?? Promise.reject(new Error("There is no pack with that id.")); };

  // --- Panel -----------------------------------------------------------------------------------
  const panel = el("div", { class: "director" });

  function render() {
    const toolButton = (id, label, icon) => el("button", { "data-control": "draw.tool", type: "button", class: `tool${tool === id ? " is-on" : ""}`, "aria-pressed": String(tool === id), onclick: () => setTool(id) },
      el("span", { class: "tool-icon", "aria-hidden": "true" }, icon), label);
    panel.replaceChildren(...[
      el("h3", { class: "drawer-sub" }, "Draw"),
      el("div", { class: "tools" }, toolButton("pin", "Pin", "⌖"), toolButton("path", "Path", "〰"), toolButton("area", "Area", "▱"), toolButton("measure", "Measure", "↔")),
      el("div", { class: "swatches", role: "radiogroup", "aria-label": "Colour" },
        ...COLORS.map((c) => el("button", { "data-control": "draw.colour", type: "button", class: `swatch${c === colour ? " is-on" : ""}`, style: `--c:${c}`, "aria-label": c, "aria-checked": String(c === colour), role: "radio", onclick: () => { colour = c; render(); } }))),
      drawings.length ? el("ul", { class: "drawn" }, ...drawings.map((item) => el("li", {},
        el("span", { class: "dot", style: `--c:${item.color}` }),
        el("input", { "data-control": "draw.label", type: "text", class: "label-input", value: item.label, maxlength: 80,
          placeholder: item.type === "measure" ? distanceText(geodesicLength(item.points)) : `${{ pin: "Pin", path: "Path", area: "Area" }[item.type]} label`,
          "aria-label": "Label", onchange: (event) => { item.label = event.target.value.trim(); redraw(); } }),
        el("button", { "data-control": "draw.fly", type: "button", class: "icon-button", "aria-label": "Fly to", title: "Fly to", onclick: () => {
          const lons = item.points.map((p) => p[0]); const lats = item.points.map((p) => p[1]);
          viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(Math.min(...lons) - 0.01, Math.min(...lats) - 0.01, Math.max(...lons) + 0.01, Math.max(...lats) + 0.01), duration: 1.6 });
        } }, "⌖"),
        el("button", { "data-control": "draw.delete", type: "button", class: "icon-button", "aria-label": "Delete", onclick: () => { drawings = drawings.filter((other) => other !== item); redraw(); } }, "×")))) : null,
      drawings.length ? el("button", { "data-control": "draw.clear", type: "button", class: "button is-quiet", onclick: (event) => {
        if (event.currentTarget.dataset.armed) { drawings = []; redraw(); return; }
        event.currentTarget.dataset.armed = "1"; event.currentTarget.textContent = "Click again to remove every drawing";
      } }, "Clear drawings") : null,

      el("h3", { class: "drawer-sub" }, "Camera tour"),
      el("p", { class: "drawer-note" }, "Frame a view, add it as a shot, repeat. Play flies through the shots in order."),
      el("div", { class: "actions" },
        el("button", { "data-control": "tour.add-shot", type: "button", class: "button", onclick: () => { shots.push(shot()); save(); render(); } }, "+ Add shot"),
        playing ? el("button", { "data-control": "tour.stop", type: "button", class: "button is-primary", onclick: stop }, "■ Stop")
          : el("button", { "data-control": "tour.play", type: "button", class: "button is-primary", onclick: () => play(false) }, "▶ Play"),
        el("button", { "data-control": "tour.orbit", type: "button", class: "button", onclick: () => (playing ? stop() : orbit()) }, "⟳ Orbit here")),
      shots.length ? el("ol", { class: "shots" }, ...shots.map((item, index) => el("li", {},
        el("button", { "data-control": "tour.go-to-shot", type: "button", class: "link", onclick: () => goTo(item, 1.5) }, `Shot ${index + 1}`),
        el("label", {}, "fly ", el("input", { "data-control": "tour.shot-fly", type: "number", min: 1, max: 30, step: 0.5, value: item.duration, onchange: (e) => { item.duration = Number(e.target.value) || 4; save(); } }), " s"),
        el("label", {}, "hold ", el("input", { "data-control": "tour.shot-hold", type: "number", min: 0, max: 30, step: 0.5, value: item.hold, onchange: (e) => { item.hold = Number(e.target.value) || 0; save(); } }), " s"),
        el("button", { "data-control": "tour.shot-delete", type: "button", class: "icon-button", "aria-label": `Delete shot ${index + 1}`, onclick: () => { shots.splice(index, 1); save(); render(); } }, "×")))) : null,

      el("h3", { class: "drawer-sub" }, "Data packs"),
      el("p", { class: "drawer-note" }, "Ready-made data for a tour: points, an image laid on the ground, or a clip. Each shot shows the packs that were on when it was added."),
      packList ? (packList.packs.length ? el("ul", { class: "packs" }, ...packList.packs.map((manifest) => el("li", {},
        el("button", { "data-control": "packs.open", type: "button", class: "link", onclick: () => openPack(manifest.id).catch((error) => say?.(error.message)) }, manifest.title),
        el("span", { class: "drawer-note" }, ` ${manifest.packs.length} pack${manifest.packs.length === 1 ? "" : "s"}${manifest.origin === "local" ? " · yours" : ""}`)))) : el("p", { class: "drawer-note" }, "No packs on this server."))
        : el("p", { class: "drawer-note" }, "Loading packs…"),
      packs.declared.length ? el("div", { class: "actions" },
        ...packs.declared.map((pack) => el("label", { class: "check" }, el("input", { "data-control": "packs.toggle", type: "checkbox", checked: packs.active.includes(pack.id),
          onchange: (event) => { const next = event.target.checked ? [...packs.active, pack.id] : packs.active.filter((id) => id !== pack.id); packs.show(next).then(render); } }), ` ${pack.title ?? pack.id}`)),
        el("button", { "data-control": "packs.clear", type: "button", class: "button is-quiet", onclick: () => { packs.clear(); shots.forEach((item) => delete item.packIds); save(); render(); } }, "Remove packs")) : null,

      el("h3", { class: "drawer-sub" }, "Scene"),
      el("p", { class: "drawer-note" }, "Camera, layers, basemap, imagery dates, drawings and the tour, in one file or link."),
      el("div", { class: "actions" },
        el("button", { "data-control": "director.save", type: "button", class: "button", onclick: download }, "Save file"),
        el("button", { "data-control": "director.open", type: "button", class: "button", onclick: upload }, "Open file"),
        el("button", { "data-control": "director.copy-link", type: "button", class: "button", onclick: copyLink }, "Copy link")),
    ].filter(Boolean));
    if (focusLast) { focusLast = false; panel.querySelector(".drawn li:last-child .label-input")?.focus(); }
  }

  load();
  listPacks().then((list) => { packList = list; render(); }).catch(() => { packList = { packs: [] }; render(); });
  return {
    packs, openPack,
    panel, setTool, play, stop, orbit, fromHash, snapshot, restore, copyLink, download,
    addShot: () => { shots.push(shot()); save(); render(); },
    clearDrawings: () => { drawings = []; redraw(); },
    /** The last area the person drew, as [lon, lat] points, or null. */
    get drawnArea() { return drawings.findLast((item) => item.type === "area" && item.points.length >= 3)?.points ?? null; },
    get shotCount() { return shots.length; },
  };
}
