// Data layer engine: reads the server's layer catalog, turns layers on and off, keeps them fresh,
// and draws them in Cesium. Raster layers become imagery layers; feature layers become billboards,
// ground-clamped lines and areas. Specialists (aircraft, satellites) register their own renderers.

import { remaining, unpack } from "./farpoints.js";
import { northAt, surfaceLines, TO_HORIZON } from "./farside.js";
import { reliefProvider } from "./relief.js";
import { Cesium } from "./scene.js";
import * as icons from "./icons.js";
import { BANDS, buildGrid, featureSignature, hasArchiveDate, headingOf, heightFor, indicesInView, isGeographic, isTimed, nextTileChange, placeImagery, pointTint, rankOf, tileUrl as buildTileUrl } from "./layermodel.js";
import { tf } from "./i18n.js";
import { getJSON } from "./net.js";
import { createWatch, firstZoom, photoProvider, watchProvider } from "./photo-tiles.js";
import { featureKind, glyphFor } from "./glyphmap.js";
import { assignColors, kindColor } from "./palette.js";
import { sameSpot } from "./same-thing.js";
import { AGGREGATE, FAR_LIFT, LIFT_BELOW, STYLE_NAMES, findValueKey, normalize, planFor, rampAt, rampStops, stylesFor, timeOf, valueOf } from "./stylemodel.js";
import { createStyler } from "./styles.js";

const CAMERA_CATEGORY = "Cameras";
const MAX_LABELS = 300;
// The "Value chips" style labels far more points, each at a longer reach.
const MAX_VALUE_LABELS = 2000;
const ICON_SIZE = 22;
// Each layer's chosen style and opacity, kept between visits.
const LOOK_KEY = "panopta.earth.look";
const REDUCED_MOTION = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function readLook() {
  try {
    const saved = JSON.parse(localStorage.getItem(LOOK_KEY) || "{}");
    return { styles: saved.styles ?? {}, opacity: saved.opacity ?? {} };
  } catch { return { styles: {}, opacity: {} }; }
}

// Metres for a height value in its plan's unit (feet for aircraft, kilometres for balloons and meteors).
function metres(value, unit) {
  if (!Number.isFinite(value)) return 0;
  if (/^ft$/i.test(unit)) return value * 0.3048;
  if (/^km$/i.test(unit)) return value * 1000;
  return value;
}

function valueText(value, plan) {
  const number = value.toLocaleString(undefined, { maximumFractionDigits: plan?.decimals ?? 1, minimumFractionDigits: plan?.decimals ?? 0 });
  return plan?.unit ? `${number} ${plan.unit}` : number;
}

function color(css, alpha = 1) {
  return Cesium.Color.fromCssColorString(css || "#7be5fb").withAlpha(alpha);
}

const isLive = (feature) => Boolean(feature.properties?.["Live HLS"] || feature.properties?.YouTube || feature.properties?.["Live embed"]);

export function createLayers(earth, { api, say }) {
  const { viewer, scene } = earth;
  const states = new Map(); // id → state
  const renderers = []; // { match(layer, features) → bool, render(state, features), clear(state) }
  const listeners = new Set();
  let catalog = [];
  const look = readLook();
  const saveLook = () => { try { localStorage.setItem(LOOK_KEY, JSON.stringify(look)); } catch { /* storage blocked */ } };
  const styler = createStyler(earth, {
    place: (st, layer) => placeImagery(viewer.imageryLayers, layer, BANDS.overlay, rankFor(st.layer)),
    unplace: (layer) => { if (viewer.imageryLayers.contains(layer)) viewer.imageryLayers.remove(layer, true); },
    settle: (st) => liftNearView(st),
  });

  // The Minimal icon shapes load once, the first time a point layer draws or the sidebar asks; layers
  // drawn before they arrive (with dots) are redrawn with their icons.
  let glyphsLoading = null;
  function loadGlyphs() {
    glyphsLoading ??= getJSON(new URL("./minimal-glyphs.json", import.meta.url).href)
      .then((data) => {
        icons.setGlyphs(data);
        for (const st of states.values()) {
          if (st.selected && st.features && (!st.renderer || st.renderer.iconOnly)) {
            st.signature = null;
            drawFeatures(st, st.features);
          } else if (st.selected) paintFar(st);
        }
        scene.requestRender();
        notify();
      })
      .catch(() => { /* the dots stay; nothing else depends on the shapes */ });
    return glyphsLoading;
  }

  // Pulsing rings animate at a gentle pace, only while a layer uses the style and nothing else moves.
  const pulsing = new Set();
  let pulseTimer = 0;
  function pulseTick() {
    if (!pulsing.size) { clearInterval(pulseTimer); pulseTimer = 0; return; }
    const phase = (performance.now() % 1800) / 1800;
    for (const collection of pulsing) {
      for (let i = 0; i < collection.length; i++) {
        const billboard = collection.get(i);
        billboard.scale = 0.5 + phase * 2.1;
        billboard.color = billboard.color.withAlpha((1 - phase) * 0.9, billboard.color);
      }
    }
    scene.requestRender();
  }
  function startPulse(collection) {
    if (REDUCED_MOTION) return;
    pulsing.add(collection);
    if (!pulseTimer) pulseTimer = setInterval(pulseTick, 70);
  }

  let batching = false;
  const notify = () => { if (!batching) for (const listener of listeners) listener(); };

  function state(id) { return states.get(id); }

  // --- Raster layers ---------------------------------------------------------------------------
  // nowCOAST layers can show a past frame (the weather timeline); null is the latest.
  let tileTime = null;
  let archiveDay = null;
  const tileUrl = (layer, template) => buildTileUrl(layer, template, { tileTime, archiveDay, origin: location.origin,
    daysBack: states.get(layer.id)?.daysBack ?? 0 });
  // Each overlay keeps the place its catalog position gives it, whatever order layers are turned on in
  // and however often they refresh, so radar never ends up under the sea marks it was over a minute ago.
  const rankFor = (layer) => rankOf(catalog.indexOf(layer), catalog.length);

  // How close the view is, counted from the ground below and not from sea level: over La Paz, at 3,600 m, a
  // layer that needs a street view could otherwise never be reached.
  function closeness() {
    const { height, longitude, latitude } = viewer.camera.positionCartographic;
    if (height > 20000) return earth.zoom();
    const ground = scene.globe.getHeight(new Cesium.Cartographic(longitude, latitude)) ?? 0;
    return earth.zoom() + Math.log2(height / Math.max(1, height - Math.max(0, ground)));
  }

  // A tile set that is blank from far away fades in as it gets something to show. Everything else is drawn
  // at every zoom.
  const zoomRasters = new Set();
  function rasterOpacity(st, zoom) {
    const t = Math.max(0, Math.min(1, (zoom - st.layer.min_zoom + 2) / 2));
    st.imagery.alpha = (st.layer.opacity ?? 0.85) * (look.opacity[st.layer.id] ?? 1) * t * t * (3 - 2 * t);
  }
  scene.preRender.addEventListener(() => {
    if (!zoomRasters.size) return;
    const zoom = closeness();
    for (const st of zoomRasters) rasterOpacity(st, zoom);
  });
  // A module can provide its own renderer, with plain tiles as fallback.
  const rasterOverrides = new Map(); // layer id → { show(st, tools) → bool, hide(st) }
  function showRaster(st, { crossfade = false } = {}) {
    const { layer } = st;
    const override = rasterOverrides.get(layer.id);
    if (override) {
      if (st.overridden || override.show(st, { notify })) {
        if (st.imagery) hideRaster(st);
        st.overridden = true;
        return;
      }
    }
    const url = tileUrl(layer, layer.tiles[0]);
    // The same URL means the same tiles: a timer tick on a fixed overlay keeps what is already loaded.
    if (st.imagery && st.imageryUrl === url) return;
    // A new frame is laid over the old one, which goes once the new tiles have had time to arrive:
    // the timeline never flashes empty ground between frames.
    if (crossfade && st.imagery) {
      const old = st.imagery;
      st.imagery = null;
      // Each outgoing frame has its own timer, so quick timeline steps never strand an old frame.
      (st.fading ??= new Set()).add(old);
      setTimeout(() => dropFaded(st, old), 1500);
    } else hideRaster(st);
    const provider = new Cesium.UrlTemplateImageryProvider({
      url,
      tileWidth: layer.tile_size || 256,
      tileHeight: layer.tile_size || 256,
      maximumLevel: layer.max_zoom ?? 18,
      minimumLevel: firstZoom(layer),
      rectangle: layer.bbox ? Cesium.Rectangle.fromDegrees(...layer.bbox) : undefined,
      tilingScheme: isGeographic(layer.tiles[0]) ? new Cesium.GeographicTilingScheme() : undefined,
      credit: new Cesium.Credit(layer.sources.map((source) => source.name).join(", ")),
    });
    provider.errorEvent.addEventListener((error) => { error.retry = false; });
    if (layer.encoding === "terrarium") reliefProvider(provider, layer.tile_size || 256);
    if (layer.photo) photoProvider(provider, layer);
    st.unwatch?.();
    // A source that was down stays marked so until a picture arrives.
    if (!st.down) { st.status = "ok"; st.error = null; }
    const watch = createWatch({ onChange: (now) => {
      if (st.watch !== watch || !st.selected) return;
      clearTimeout(st.retryTimer);
      // A daily map is published some days late, and the delay varies: look further back before giving up.
      if (now === "empty" && !archiveDay && /\{(archive|imagery)-date\}/.test(layer.tiles[0]) && (st.daysBack ?? 0) < 12) {
        st.daysBack = (st.daysBack ?? 0) + 2;
        showRaster(st);
        return;
      }
      const down = now === "down", first = !st.down;
      st.down = down;
      st.status = down ? "error" : "ok";
      st.error = down ? "This source is not answering right now. Panopta keeps trying." : null;
      if (down && first) say(tf("Not answering right now: {layer}. Panopta keeps trying.", { layer: layer.name }));
      // Asking again means a new provider: Cesium does not repeat a tile that failed.
      if (down) st.retryTimer = setTimeout(() => { if (st.watch === watch && st.selected) { st.imageryUrl = null; showRaster(st); } }, 60000);
      notify();
    } });
    st.watch = watch;
    st.unwatch = watchProvider(provider, watch, {
      // The globe draws only when asked. A picture is unpacked after its request has ended, and then takes a few
      // frames to reach the ground, so without this it could wait unseen until the next move of the camera.
      onPicture: () => earth.governor.burst(600),
    });
    st.imagery = placeImagery(viewer.imageryLayers, new Cesium.ImageryLayer(provider), BANDS.overlay, rankFor(layer));
    st.imageryUrl = url;
    st.imagery.alpha = (layer.opacity ?? 0.85) * (look.opacity[layer.id] ?? 1);
    if (layer.far_empty) {
      st.imagery.minimumTerrainLevel = Math.max(0, layer.min_zoom - 2);
      zoomRasters.add(st);
      rasterOpacity(st, closeness());
    }
    st.count = null;
  }

  function dropFaded(st, old) {
    if (!st.fading?.delete(old)) return;
    if (viewer.imageryLayers.contains(old)) viewer.imageryLayers.remove(old, true);
    scene.requestRender();
  }

  function hideRaster(st) {
    zoomRasters.delete(st);
    clearTimeout(st.retryTimer);
    st.unwatch?.();
    st.watch = null;
    if (!st.selected) st.down = false;
    for (const old of st.fading ?? []) dropFaded(st, old);
    if (st.overridden) { rasterOverrides.get(st.layer.id)?.hide(st); st.overridden = false; }
    if (st.imagery) viewer.imageryLayers.remove(st.imagery, true);
    st.imagery = null;
    st.imageryUrl = null;
  }

  // --- Feature layers --------------------------------------------------------------------------
  function clearDrawing(st) {
    st.signature = null;
    st.grid = null;
    if (st.renderer) st.renderer.clear(st);
    st.renderer = null;
    if (st.billboards) { scene.primitives.remove(st.billboards); st.billboards = null; }
    if (st.labels) { scene.primitives.remove(st.labels); st.labels = null; }
    if (st.source) { viewer.dataSources.remove(st.source, true); st.source = null; }
    if (st.ground) { scene.groundPrimitives.remove(st.ground); st.ground = null; }
    if (st.surface) { scene.primitives.remove(st.surface); st.surface = null; }
    if (st.extras) {
      pulsing.delete(st.extras.halos);
      scene.primitives.remove(st.extras.halos);
      scene.primitives.remove(st.extras.lines);
      st.extras = null;
    }
  }

  // --- Styles ----------------------------------------------------------------------------------
  // How a layer's points are drawn: the style picked for it, else the first its plan recommends.
  function lookOf(st, points, specialist) {
    const plan = planFor(st.layer.id);
    const key = plan?.label ? findValueKey(points, plan.field, plan.average) : null;
    let options = points.length ? specialist?.iconOnly ? ["icon"]
      : stylesFor(st.layer.id, { count: points.length, hasValue: Boolean(key), specialist: Boolean(specialist) }) : [];
    // A layer that comes in as clusters stays clusters, unless another style was picked for it.
    if (st.layer.clusters === "all" && !st.filter && !st.pinned) options = ["cluster", ...options.filter((name) => name !== "cluster")];
    st.styleOptions = options;
    const wanted = look.styles[st.layer.id];
    const migrate = plan?.average && AGGREGATE.has(wanted) && !options.includes(wanted);
    const migrated = migrate ? "hexvalue" : wanted;
    const style = options.includes(migrated) ? migrated : options[0] ?? "icon";
    return { style, plan, key, best: options[0] ?? "icon" };
  }

  function collectionsOf(st) {
    const own = st.billboards ? [st.billboards] : [];
    const extra = st.renderer?.billboards?.(st);
    return extra ? [...own, extra] : own;
  }

  /** The things a layer really holds icons for, or its features when it draws lines, areas or summaries. */
  function held(id) {
    const st = states.get(id);
    if (!st?.selected) return [];
    const features = st.filter ? (st.features ?? []).filter(st.filter) : st.features ?? [];
    const icons = [];
    for (const collection of st.agg ? [] : collectionsOf(st)) for (let i = 0; i < collection.length; i++) if (collection.get(i).id?.feature) icons.push(collection.get(i).id.feature);
    return icons.length ? [...icons, ...features.filter((feature) => feature.geometry?.type !== "Point")] : features;
  }

  document.addEventListener("earth:labels", () => {
    for (const st of states.values()) {
      if (st.labels) st.labels.show = earth.placeNames;
    }
  });

  function drawFeatures(st, features) {
    draw(st, features);
    paintFar(st);
  }

  // --- Clusters from far away ------------------------------------------------------------------
  // A layer that is only read near the view shows where all its things are as clusters (farpoints.js). They
  // are drawn on their own (`st.far`), so they can stay around whatever the layer itself has loaded.
  async function loadFar(st) {
    const far = st.far ??= { layer: st.layer, selected: true, at: 0, version: 0 };
    if (far.pending || Date.now() - far.at < (far.fresh ?? 0) * 1000) return;
    clearTimeout(far.timer);
    far.pending = true;
    try {
      const body = await getJSON(`${api}/layers/${st.layer.id}/positions`);
      if (st.far !== far) return;
      Object.assign(far, { points: unpack(body), km: body.km, box: body.box, visible: body.visible ?? 0, fresh: body.fresh, at: Date.now(), version: far.version + 1, failed: false });
    } catch {
      if (st.far !== far) return;
      far.failed = !far.points; // the last positions are better than none
      far.timer = setTimeout(() => loadFar(st), 60000);
    } finally { far.pending = false; }
    paintFar(st);
    if (st.status === "zoom") lookAgain(st);
    notify();
  }

  // Seen from afar, things that move are asked for again when their positions are no longer good.
  function lookAgain(st) {
    clearTimeout(st.timer);
    if (st.far?.points) st.timer = setTimeout(() => refresh(st), Math.max(60, Math.min(st.far.fresh, 86400)) * 1000);
  }

  const isMerged = (st) => st.layer.clusters === "all" && st.style === "cluster" && !st.filter && !st.pinned;

  function paintFar(st) {
    const { far } = st;
    if (!far) return;
    const away = st.status === "zoom";
    // A runway is a speck from 200 km up: the clusters give way once what they stand for can be seen.
    const loaded = away || closeness() < (far.visible ?? 0) ? null : st.features;
    if (st.pinned || (st.filter && !away)) { styler.clear(far); far.key = null; return; }
    far.opacity = look.opacity[st.layer.id] ?? 1;
    const key = [far.version, loaded ? st.signature ?? st.fetchedAt : "", loaded ? `${st.fetchedFrom?.lon},${st.fetchedFrom?.lat}` : "", st.style, far.opacity, icons.hasGlyphs()].join("|");
    if (far.key === key && far.agg) return;
    far.key = key;
    if (!icons.hasGlyphs()) void loadGlyphs();
    const rest = remaining(far.points ?? [], loaded, st.fetchedFrom, far);
    const points = loaded && isMerged(st) ? [...loaded.filter((feature) => feature.geometry?.type === "Point"), ...rest] : rest;
    if (points.length) styler.render(far, points, "cluster", null, null);
    else styler.clear(far);
  }

  function clearFar(st) {
    if (!st.far) return;
    clearTimeout(st.far.timer);
    styler.clear(st.far);
    st.far = null;
  }

  /** Everything that is drawn as a summary: the layers, and the clusters around them. */
  const summaries = () => [...states.values()].flatMap((st) => (st.far ? [st, st.far] : [st]));

  function draw(st, features) {
    const { layer } = st;
    // A filter (set by a search such as "wildfires in California") draws only the features it keeps.
    if (st.filter) features = features.filter(st.filter);
    st.shown = st.filter ? features.length : null;
    const specialist = renderers.find((renderer) => renderer.match(layer, features));
    const points = [], shapes = [];
    for (const feature of features) {
      if (feature.geometry?.type === "Point") points.push(feature);
      else if (feature.geometry) shapes.push(feature);
    }
    const view = lookOf(st, points, specialist);
    st.style = view.style;
    const opacity = look.opacity[layer.id] ?? 1;
    // A refresh that brought the same features back changes nothing on screen: skip the rebuild.
    // The fingerprint covers every property and both ends of each shape, so a changed magnitude, status
    // or colour redraws. It is taken after the filter, so changing a search redraws too, and it notes
    // the style, the opacity and whether the icons had loaded.
    const aggregate = AGGREGATE.has(view.style) && points.length;
    // Specialist renderers own their refresh logic, so avoid hashing their entire feed twice.
    const signature = specialist && !aggregate ? null : `${featureSignature(features)}|${view.style}|${opacity}|${icons.hasGlyphs()}`;
    if (isMerged(st)) {
      // Drawn together with the rest of the layer's positions, by paintFar.
      clearDrawing(st);
      if (st.agg) styler.clear(st);
      st.signature = signature;
      return;
    }
    if (aggregate) {
      // A summary (clusters, hexagons, heat) stands in for the markers, the specialist's ones too.
      if (st.renderer) { st.renderer.clear(st); st.renderer = null; }
      if (st.signature === signature && st.agg) return;
      st.signature = signature;
      clearDrawing(st);
      st.signature = signature;
      st.opacity = opacity;
      styler.render(st, points, view.style, view.plan, view.key);
      if (shapes.length) drawShapes(st, shapes, opacity);
      return;
    }
    if (st.agg) styler.clear(st);
    if (specialist) {
      if (specialist.iconOnly && points.length && !icons.hasGlyphs()) void loadGlyphs();
      if (st.renderer && st.renderer !== specialist) clearDrawing(st);
      st.renderer = specialist;
      st.signature = null;
      specialist.render(st, features);
      return;
    }
    if (st.signature === signature && (st.billboards || st.source || st.ground || st.surface)) return;
    clearDrawing(st);
    st.signature = signature;
    if (points.length && !icons.hasGlyphs()) void loadGlyphs();
    const isCamera = layer.category === CAMERA_CATEGORY || layer.category === "Street-level imagery";
    const tint = layer.color || "#7be5fb";
    const { style, plan, key } = view;
    const layerGlyph = glyphFor(layer);
    const stops = plan ? rampStops(plan.ramp, tint) : null;
    const share = (feature) => (key && plan ? normalize(valueOf(feature, key), plan.low, plan.high) : 0.5);
    // Fade by age runs from the oldest feature (faint) to the newest (full).
    let oldest = Infinity, newest = -Infinity;
    if (style === "fade" || style === "pulse") {
      for (const feature of points) {
        const time = timeOf(feature.properties);
        if (time !== null) { oldest = Math.min(oldest, time); newest = Math.max(newest, time); }
      }
    }
    const age = (feature) => {
      const time = timeOf(feature.properties);
      return time === null || !(newest > oldest) ? 1 : (time - oldest) / (newest - oldest);
    };
    // Ground-clamped billboards cost a terrain query each; very large layers float at sea level instead.
    // Height stems put each marker at its own height, so those never clamp.
    const clamp = points.length <= 1500 && style !== "altitude";
    const extrasWanted = ["ring", "pulse", "column", "altitude"].includes(style);
    if (extrasWanted && points.length) {
      st.extras = {
        halos: scene.primitives.add(new Cesium.BillboardCollection({ scene })),
        lines: scene.primitives.add(new Cesium.PolylineCollection()),
      };
    }
    // Pulse marks the newest few dozen events; more rings at once would read as noise.
    const pulseFrom = style === "pulse" && newest > oldest ? newest - Math.max(3600e3, (newest - oldest) * 0.08) : Infinity;

    if (points.length) {
      st.billboards = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
      // Height stems already sit at their own height: never lift those onto the terrain.
      st.clamped = clamp || style === "altitude";
      for (const feature of points) {
        const [lon, lat] = feature.geometry.coordinates;
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        const t = share(feature);
        const lift = style === "altitude" ? metres(Number(feature.properties?.[key]), plan?.unit) : 0;
        // Unclamped markers start clear of the terrain (FAR_LIFT); liftNearView sets them on it up close.
        const position = Cesium.Cartesian3.fromDegrees(lon, lat, lift || (clamp ? 0 : FAR_LIFT));
        const heading = headingOf(feature.properties);
        let image, redraw, scale = 1, rotation = 0, alignedAxis = Cesium.Cartesian3.ZERO;
        const kind = isCamera ? null : featureKind(layer.id, feature.properties, lat);
        const color = pointTint(feature.properties, kindColor(kind?.glyph, tint));
        if (isCamera) {
          redraw = (other) => icons.camera(other, isLive(feature));
          scale = 0.95;
        } else if (heading !== null) {
          redraw = (other) => icons.arrow(other);
          rotation = -Cesium.Math.toRadians(heading);
          alignedAxis = northAt(position);
        } else {
          redraw = (other) => icons.glyph(kind?.glyph ?? layerGlyph, other, ICON_SIZE);
        }
        image = redraw(color);
        if (style === "size") scale *= 0.65 + 1.15 * t;
        const alpha = opacity * (style === "fade" ? 0.25 + 0.75 * age(feature) : 1);
        const heightReference = clamp ? Cesium.HeightReference.CLAMP_TO_GROUND : Cesium.HeightReference.NONE;
        const billboard = st.billboards.add({
          position, image, width: image.width / 2, height: image.height / 2, scale, rotation, alignedAxis,
          color: alpha < 1 ? Cesium.Color.WHITE.withAlpha(alpha) : undefined,
          id: { layerId: layer.id, feature },
          heightReference,
          // Cameras stay visible from any distance; everything shrinks gently with distance.
          scaleByDistance: isCamera ? new Cesium.NearFarScalar(2e3, 1.15, 1.2e7, 0.45) : new Cesium.NearFarScalar(2e3, 1.1, 2e7, 0.35),
          disableDepthTestDistance: isCamera ? TO_HORIZON : clamp ? 6e3 : 3e5,
        });
        billboard._icon = { redraw, color }; // for a group's own colour
        if (!st.extras) continue;
        const shade = stops ? Cesium.Color.fromBytes(...rampAt(stops, t), 255) : Cesium.Color.fromCssColorString(color);
        if (style === "ring" || (style === "pulse" && (timeOf(feature.properties) ?? -Infinity) >= pulseFrom)) {
          st.extras.halos.add({
            position, image: icons.halo(color), width: 40, height: 40, heightReference,
            scale: style === "ring" ? 0.6 + 2.2 * t : 1, color: Cesium.Color.WHITE.withAlpha(0.85 * opacity),
            scaleByDistance: new Cesium.NearFarScalar(2e3, 1.1, 2e7, 0.4), disableDepthTestDistance: clamp ? 6e3 : 3e5,
          });
        } else if ((style === "column" && (!plan?.average || valueOf(feature, key) !== null)) || (style === "altitude" && lift > 0)) {
          const top = style === "column" ? 8e3 + 2.4e5 * t : lift;
          st.extras.lines.add({
            positions: [Cesium.Cartesian3.fromDegrees(lon, lat, 0), Cesium.Cartesian3.fromDegrees(lon, lat, top)],
            width: style === "column" ? 4 : 1.2, material: Cesium.Material.fromType("Color", { color: shade.withAlpha((style === "column" ? 0.9 : 0.55) * opacity) }),
          });
        }
      }
      if (style === "pulse" && st.extras?.halos.length) startPulse(st.extras.halos);
      // Icons at sea level are lifted onto the terrain near the view; a grid finds the ones in view fast.
      if (!st.clamped) {
        const positions = new Array(st.billboards.length);
        for (let i = 0; i < st.billboards.length; i++) positions[i] = st.billboards.get(i).id?.feature?.geometry?.coordinates;
        st.grid = buildGrid(positions, 1);
        liftSoon();
      }
      // Names near the camera for small layers; the "Value chips" style shows each value from further out.
      const chips = style === "label";
      if (points.length <= (chips ? MAX_VALUE_LABELS : MAX_LABELS)) {
        st.labels = scene.primitives.add(new Cesium.LabelCollection({ scene }));
        st.labels.show = earth.placeNames;
        for (const feature of points) {
          const [lon, lat] = feature.geometry.coordinates;
          const value = chips ? valueOf(feature, key) : null;
          const title = Number.isFinite(value) ? valueText(value, plan) : String(feature.properties.title ?? "").trim();
          if (!title || !Number.isFinite(lon)) continue;
          st.labels.add({
            position: Cesium.Cartesian3.fromDegrees(lon, lat, clamp ? 0 : FAR_LIFT),
            text: title.length > 34 ? `${title.slice(0, 33)}…` : title,
            font: "500 12px Avenir Next, system-ui, sans-serif",
            fillColor: Cesium.Color.WHITE,
            outlineColor: Cesium.Color.fromCssColorString("#03080d"),
            outlineWidth: 3,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE,
            pixelOffset: new Cesium.Cartesian2(0, -18),
            heightReference: clamp ? Cesium.HeightReference.CLAMP_TO_GROUND : Cesium.HeightReference.NONE,
            translucencyByDistance: new Cesium.NearFarScalar(chips ? 1.5e6 : 36000, 1, chips ? 2.5e6 : 60000, 0),
            distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, chips ? 2.5e6 : 60000),
            disableDepthTestDistance: 6e3,
            id: { layerId: layer.id, feature },
          });
        }
      }
    }

    if (shapes.length) drawShapes(st, shapes, opacity);
  }

  function drawShapes(st, shapes, opacity = 1) {
    const { layer } = st;
    const tint = layer.color || "#7be5fb";
    {
      // Draping lines and areas over terrain is costly; big layers draw on the ellipsoid instead.
      const drape = shapes.length <= 400;
      st.source = new Cesium.CustomDataSource(layer.id);
      viewer.dataSources.add(st.source);
      const stroke = color(tint, (layer.id === "submarine-cables" ? 0.75 : 0.95) * opacity);
      const fill = color(tint, 0.22 * opacity);
      // Submarine cables crowd together where they land, so they get a hairline.
      const width = layer.id === "submarine-cables" ? 1 : 2.4;
      const ring = (coordinates) => Cesium.Cartesian3.fromDegreesArray(coordinates.flatMap(([lon, lat]) => [lon, lat]));
      // A feature may carry its own colour (`_tint`, e.g. a drone ceiling); the rest use the layer's.
      const tints = new Map();
      const own = (feature, alpha) => {
        const css = feature.properties?._tint;
        if (!css) return alpha === 0.95 ? stroke : fill;
        const key = `${css}|${alpha}`;
        if (!tints.has(key)) tints.set(key, color(css, alpha * opacity));
        return tints.get(key);
      };
      // Many areas (a drone ceiling grid, thousands of parcels) go into one batched ground primitive:
      // entities on the ellipsoid would sit under the terrain, and thousands of draped entities are slow.
      const areas = drape ? [] : shapes.filter((feature) => /Polygon$/.test(feature.geometry.type));
      if (areas.length) {
        const instances = [];
        for (const feature of areas) {
          const g = feature.geometry;
          const alpha = (feature.properties?._fill ?? 0.3) * opacity;
          const css = Cesium.Color.fromCssColorString(feature.properties?._tint || tint || "#7be5fb").withAlpha(alpha);
          for (const polygon of g.type === "Polygon" ? [g.coordinates] : g.coordinates) {
            if (!polygon[0] || polygon[0].length < 4) continue;
            instances.push(new Cesium.GeometryInstance({
              geometry: new Cesium.PolygonGeometry({
                polygonHierarchy: new Cesium.PolygonHierarchy(ring(polygon[0]), polygon.slice(1).map((hole) => new Cesium.PolygonHierarchy(ring(hole)))),
              }),
              attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(css) },
              id: { layerId: layer.id, feature },
            }));
          }
        }
        if (instances.length) {
          st.ground = scene.groundPrimitives.add(new Cesium.GroundPrimitive({
            geometryInstances: instances, classificationType: Cesium.ClassificationType.BOTH,
            appearance: new Cesium.PerInstanceColorAppearance({ flat: true, translucent: true }),
          }));
        }
      }
      const surface = []; // lines too many to drape
      for (const feature of shapes) {
        const g = feature.geometry;
        if (areas.length && /Polygon$/.test(g.type)) continue;
        const lines = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
        const polygons = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
        for (const line of lines) {
          if (line.length < 2) continue;
          const material = own(feature, 0.95);
          if (!drape) {
            surface.push({ positions: ring(line), width, color: material, id: { layerId: layer.id, feature } });
            continue;
          }
          const entity = st.source.entities.add({ polyline: { positions: ring(line), width, material, clampToGround: true } });
          entity.pick = { layerId: layer.id, feature };
        }
        for (const polygon of polygons) {
          if (!polygon[0] || polygon[0].length < 3) continue;
          const entity = st.source.entities.add({
            polygon: {
              hierarchy: new Cesium.PolygonHierarchy(ring(polygon[0]), polygon.slice(1).map((hole) => new Cesium.PolygonHierarchy(ring(hole)))),
              material: own(feature, feature.properties?._fill ?? 0.22),
              ...(drape ? { classificationType: Cesium.ClassificationType.BOTH } : { height: 0 }),
            },
          });
          entity.pick = { layerId: layer.id, feature };
          const outline = st.source.entities.add({
            polyline: { positions: ring(polygon[0]), width: 1.6, material: own(feature, 0.95), clampToGround: drape },
          });
          outline.pick = entity.pick;
        }
      }
      if (surface.length) st.surface = scene.primitives.add(surfaceLines(surface));
    }
  }

  // Big point layers are not ground-clamped (each clamp is a terrain query), so their icons start at sea
  // level: under hills, and seen from above they drift away from the spot they mark. Close to the
  // ground, set the icons near the view on the terrain height Cesium already has loaded (cheap).
  const scratchCarto = new Cesium.Cartographic();
  function liftNearView(only = null) {
    if (earth.cameraHeight() > LIFT_BELOW) return;
    const rect = viewer.camera.computeViewRectangle();
    if (!rect) return;
    const pad = 0.01;
    const view = {
      west: Cesium.Math.toDegrees(rect.west), south: Cesium.Math.toDegrees(rect.south),
      east: Cesium.Math.toDegrees(rect.east), north: Cesium.Math.toDegrees(rect.north),
    };
    let lifted = 0;
    for (const st of only ? [only] : summaries()) {
      if (st.selected && st.agg?.bubbles) { styler.refresh([st]); continue; } // bubbles seat themselves
      const collection = st.billboards ? (st.clamped ? null : st.billboards) : st.agg?.billboards;
      if (!st.selected || !collection) continue;
      const indices = st.billboards && st.grid ? indicesInView(st.grid, view, Cesium.Math.toDegrees(pad)) : null;
      const count = indices ? indices.length : collection.length;
      for (let k = 0; k < count; k++) {
        const i = indices ? indices[k] : k;
        if (i >= collection.length) continue;
        const billboard = collection.get(i);
        const [lon, lat] = billboard.id?.at ?? billboard.id?.feature?.geometry?.coordinates ?? [];
        if (!Number.isFinite(lon)) continue;
        const x = Cesium.Math.toRadians(lon), y = Cesium.Math.toRadians(lat);
        if (x < rect.west - pad || x > rect.east + pad || y < rect.south - pad || y > rect.north + pad) continue;
        Cesium.Cartographic.fromRadians(x, y, 0, scratchCarto);
        // Where the terrain has not loaded yet the ground is taken as sea level, which up close (depth
        // testing off) still draws the marker in the right place.
        const height = scene.globe.getHeight(scratchCarto) ?? 0;
        if (billboard.liftedTo !== undefined && Math.abs(billboard.liftedTo - height) < 1) continue;
        billboard.liftedTo = height;
        billboard.position = Cesium.Cartesian3.fromRadians(x, y, height);
        lifted += 1;
      }
    }
    if (lifted) scene.requestRender();
  }
  // The icons a layer is drawn with now: its own, its clusters', or a specialist renderer's.
  function iconsOf(id) {
    const st = states.get(id);
    return st?.billboards ?? st?.agg?.billboards ?? st?.agg?.icons ?? st?.renderer?.billboards?.(st) ?? st?.far?.agg?.icons ?? null;
  }
  // The same, with the discs of a grouped layer: from afar a point with no neighbours is a disc of its own.
  function drawnAs(id) {
    return [iconsOf(id), states.get(id)?.agg?.current].filter(Boolean);
  }
  let liftTimer = 0;
  const liftSoon = () => { clearTimeout(liftTimer); liftTimer = setTimeout(() => liftNearView(), 120); };
  viewer.camera.moveEnd.addEventListener(liftSoon);
  scene.globe.tileLoadProgressEvent.addEventListener((queued) => { if (queued === 0) liftSoon(); });

  // --- Fetching --------------------------------------------------------------------------------
  function position() {
    const { lon, lat } = earth.center();
    return { lon: Math.max(-180, Math.min(180, lon)), lat: Math.max(-85, Math.min(85, lat)) };
  }

  const pendingLayers = new Set();
  const waitingForZoom = new Set();
  // Start work during a zoom, but only for enabled feeds crossing their detail threshold.
  // Use the group queue so a single zoom cannot launch every waiting feed at once.
  viewer.camera.changed?.addEventListener(() => {
    if (!waitingForZoom.size) return;
    const zoom = closeness();
    for (const st of waitingForZoom) {
      if (zoom < st.layer.min_zoom) continue;
      waitingForZoom.delete(st);
      pendingLayers.add(st);
    }
    loadPendingLayers();
  });
  let loadingLayers = 0;
  function loadPendingLayers() {
    // Large camera and satellite groups show all checkmarks immediately and stream in their data.
    while (loadingLayers < 5 && pendingLayers.size) {
      const st = pendingLayers.values().next().value;
      pendingLayers.delete(st);
      loadingLayers++;
      void refresh(st).finally(() => { loadingLayers--; loadPendingLayers(); });
    }
  }

  async function refresh(st) {
    clearTimeout(st.timer);
    if (!st.selected || st.pinned || pendingLayers.has(st)) return;
    const { layer } = st;
    if (layer.mode === "tiles") {
      showRaster(st);
      notify();
      // Wake when the URL can next change (the next refresh period, or the next imagery day), not on a
      // fixed beat that would rebuild unchanged overlays.
      st.timer = setTimeout(() => refresh(st), nextTileChange(layer));
      return;
    }
    if (layer.mode !== "data") return;
    if (layer.clusters) void loadFar(st);
    if (layer.local && layer.min_zoom > 0 && closeness() < layer.min_zoom) {
      st.controller?.abort();
      st.controller = null;
      waitingForZoom.add(st);
      st.status = "zoom";
      if (st.far?.points) {
        // The clusters stand for everything again, and what was loaded here among them.
        clearDrawing(st);
        styler.clear(st);
        st.features = null;
        st.count = null;
        paintFar(st);
        lookAgain(st);
      }
      notify();
      return;
    }
    waitingForZoom.delete(st);
    st.controller?.abort();
    let retryAfter = null;
    const controller = new AbortController();
    st.controller = controller;
    const here = layer.local ? position() : null;
    st.requestFrom = here;
    st.status = st.features ? "updating" : "loading";
    notify();
    try {
      const params = new URLSearchParams();
      if (here) {
        params.set("lat", here.lat.toFixed(4));
        params.set("lon", here.lon.toFixed(4));
      }
      if (layer.id === "meteor-archive" && archiveDay) params.set("day", archiveDay);
      const query = params.size ? `?${params}` : "";
      const snapshot = await getJSON(`${api}/layers/${layer.id}/features${query}`, { signal: controller.signal });
      if (!st.selected || st.controller !== controller) return;
      retryAfter = snapshot.retry_after ?? null;
      st.features = snapshot.features ?? [];
      st.note = snapshot.note ?? snapshot.attribution ?? "";
      st.fetchedAt = snapshot.fetched_at;
      st.fetchedFrom = here;
      st.count = st.features.length;
      st.status = snapshot.stale ? "stale" : "ok";
      st.error = null;
      drawFeatures(st, st.features);
      earth.governor.burst(800);
      document.dispatchEvent(new CustomEvent("earth:layerdata", { detail: { id: layer.id, layer, features: st.features } }));
    } catch (error) {
      if (error.name === "AbortError" || !st.selected || st.controller !== controller) return;
      st.status = "error";
      st.error = error.message;
    } finally {
      if (st.controller === controller) st.controller = null;
      notify();
    }
    // Browsers run a timer longer than about 24.8 days at once, so a monthly layer (power plants) would
    // reload in a loop. A day is the longest wait anyone keeps a tab open for anyway.
    // A partial answer (a slow source still filling in) says when the rest will be ready.
    const wait = retryAfter ? Math.min(retryAfter, layer.refresh) : layer.refresh;
    st.timer = setTimeout(() => refresh(st), Math.min(Math.max(15, wait), 86400) * 1000);
  }

  function setLayer(id, on, queue = false) {
    const st = states.get(id);
    if (!st || st.layer.mode === "reference") return false;
    if (st.selected === on) return true;
    st.selected = on;
    if (on && queue && st.layer.mode === "data") {
      st.status = "loading";
      pendingLayers.add(st);
    } else if (on) refresh(st);
    else {
      waitingForZoom.delete(st);
      pendingLayers.delete(st);
      clearTimeout(st.timer);
      st.controller?.abort();
      hideRaster(st);
      clearDrawing(st);
      styler.clear(st);
      clearFar(st);
      st.features = null;
      st.count = null;
      st.filter = null;
      st.filterSpec = null;
      st.pinned = false;
      st.shown = null;
      st.status = "off";
      document.dispatchEvent(new CustomEvent("earth:layeroff", { detail: { id, batch: batching } }));
      if (!batching) scene.requestRender();
    }
    notify();
    return true;
  }

  // Show exactly these features of a layer, without loading the rest of it: what a request such as "show me flight AI 102"
  // found. They stay as they are until the layer is turned off, except with `keep`, where the layer goes on
  // refreshing and shows only the features `keep` accepts (aircraft move).
  // `reload(signal)` brings the same features up to date, for things that move; the feed itself is not read.
  function pin(id, features, { keep = null, spec = null, fetchedAt = null, stale = false, note = "", reload = null } = {}) {
    const st = states.get(id);
    if (!st || st.layer.mode !== "data") return false;
    waitingForZoom.delete(st);
    pendingLayers.delete(st);
    clearTimeout(st.timer);
    st.controller?.abort();
    st.controller = null;
    Object.assign(st, { selected: true, pinned: !keep, filter: keep, filterSpec: spec, features, count: features.length,
      status: stale ? "stale" : "ok", error: null, note, fetchedAt, fetchedFrom: st.layer.local ? position() : null });
    drawFeatures(st, features);
    document.dispatchEvent(new CustomEvent("earth:layerdata", { detail: { id, layer: st.layer, features } }));
    document.dispatchEvent(new CustomEvent("earth:layerfilter", { detail: { id, filtered: true } }));
    if (keep) st.timer = setTimeout(() => refresh(st), Math.max(15, st.layer.refresh) * 1000);
    if (reload) st.timer = setTimeout(() => renew(st, reload), Math.max(15, st.layer.refresh) * 1000);
    notify();
    scene.requestRender();
    return true;
  }

  async function renew(st, reload) {
    if (!st.pinned || !st.selected) return;
    const controller = st.controller = new AbortController();
    try {
      if (!document.hidden) {
        const next = await reload(controller.signal);
        if (!st.pinned || !st.selected || st.controller !== controller) return;
        Object.assign(st, { features: next.features, fetchedAt: next.fetched_at, status: next.stale ? "stale" : "ok", error: null });
        drawFeatures(st, st.features);
        earth.governor.burst(800);
        notify();
      }
    } catch (error) {
      if (error.name === "AbortError" || !st.pinned || !st.selected || st.controller !== controller) return;
      st.status = "stale"; // the last positions stay, marked as old
      notify();
    }
    if (st.controller === controller) {
      st.controller = null;
      st.timer = setTimeout(() => renew(st, reload), Math.max(15, st.layer.refresh) * 1000);
    }
  }

  function setLayers(ids, on) {
    batching = true;
    try { for (const id of ids) setLayer(id, on, true); }
    finally { batching = false; }
    if (!on) scene.requestRender();
    loadPendingLayers();
    notify();
  }

  // Local layers follow the camera: refetch when the view settles somewhere new.
  let followTimer = 0;
  function followView() {
    clearTimeout(followTimer);
    followTimer = setTimeout(() => {
      const here = position();
      for (const st of states.values()) {
        if (!st.selected || st.pinned || !st.layer.local || st.layer.mode !== "data") continue;
        if (st.layer.min_zoom > 0 && closeness() < st.layer.min_zoom) {
          if (st.status !== "zoom") refresh(st);
          continue;
        }
        // The wheel and camera can settle separately while the same request is still in flight.
        const from = st.controller ? st.requestFrom : st.fetchedFrom;
        const threshold = st.layer.follow ?? (st.layer.library_family ? 0.025 : 0.15);
        const lon = from ? ((here.lon - from.lon + 540) % 360) - 180 : 0;
        const moved = !from || Math.hypot(here.lat - from.lat, lon * Math.cos((here.lat * Math.PI) / 180)) > threshold;
        if (moved || st.status === "zoom") refresh(st);
      }
    }, 50);
  }
  viewer.camera.moveEnd.addEventListener(followView);
  earth.zoomSettled?.addEventListener(followView);

  // Summaries follow the view: new cells or a new heat picture once the camera settles.
  let styleTimer = 0;
  viewer.camera.moveEnd.addEventListener(() => {
    clearTimeout(styleTimer);
    styleTimer = setTimeout(() => {
      for (const st of states.values()) if (st.far?.visible) paintFar(st);
      styler.refresh(summaries());
    }, 60);
  });

  function setStyle(id, style) {
    const st = states.get(id);
    if (!st || !STYLE_NAMES[style]) return;
    look.styles[id] = style;
    saveLook();
    if (st.features) drawFeatures(st, st.features);
    else paintFar(st);
    notify();
    scene.requestRender();
  }

  function setOpacity(id, alpha) {
    const st = states.get(id);
    if (!st) return;
    const value = Math.max(0.1, Math.min(1, Number(alpha) || 1));
    if (value === 1) delete look.opacity[id]; else look.opacity[id] = value;
    saveLook();
    if (st.imagery) st.imagery.alpha = (st.layer.opacity ?? 0.85) * value;
    // A heat picture takes the new opacity in place; markers and shapes are redrawn with it.
    else if (!styler.setOpacity(st, value) && st.features) drawFeatures(st, st.features);
    else paintFar(st);
    scene.requestRender();
    notify();
  }

  async function load(prefetched) {
    catalog = assignColors(await (prefetched ?? getJSON(`${api}/layers`)));
    for (const layer of catalog) {
      states.set(layer.id, { layer, selected: false, status: "off", features: null, count: null });
    }
    // The globe opens clean: no layers until you turn one on or ask for something. A link can still
    // name layers (?layers=flights,earthquakes).
    const fromUrl = new URLSearchParams(location.search).get("layers");
    const initial = fromUrl !== null ? fromUrl.split(",").filter(Boolean) : [];
    setLayers(initial, true);
    return catalog;
  }

  return {
    load,
    setLayer,
    setLayers,
    pin,
    state,
    refresh: (id) => { const st = states.get(id); return st ? refresh(st) : undefined; },
    get catalog() { return catalog; },
    get states() { return [...states.values()]; },
    active: () => [...states.values()].filter((st) => st.selected),
    features: (id) => states.get(id)?.features ?? [],
    // Draw only the features `keep(feature)` accepts (null shows them all again). Applies to every
    // refresh until it is cleared or the layer is turned off.
    setFilter(id, keep, spec = null) {
      const st = states.get(id);
      if (!st) return;
      st.filter = keep ?? null;
      // A plain description of the filter, so a shared link can rebuild it (functions do not serialize).
      st.filterSpec = keep ? spec : null;
      if (!keep) st.shown = null;
      if (st.features) drawFeatures(st, st.features);
      else paintFar(st);
      notify();
      document.dispatchEvent(new CustomEvent("earth:layerfilter", { detail: { id, filtered: Boolean(keep) } }));
      scene.requestRender();
    },
    filtered: () => [...states.values()].filter((st) => st.selected && (st.filter || st.pinned)),
    // The icon drawn for a feature (and its collection), so a marker can share its exact placement.
    iconsOf,
    drawnAs,
    iconOf(layerId, feature) {
      for (const collection of drawnAs(layerId)) for (let i = 0; i < collection.length; i++) {
        const billboard = collection.get(i), other = billboard.id?.feature;
        if (other && sameSpot(feature, other)) return billboard;
      }
      return null;
    },
    register(renderer) { renderers.push(renderer); },
    // Drawing styles for the sidebar: the choices for a layer (best first), the one in use, and opacity.
    styleOptions(id) {
      const plan = planFor(id);
      const measure = plan?.label?.toLowerCase();
      return (states.get(id)?.styleOptions ?? []).map((style, index) => ({
        id: style, best: index === 0,
        name: style === "hex3d" && plan?.average ? `3D hexagons · average ${measure}`
          : style === "hexvalue" ? `Average ${measure}`
          : style === "heat" ? (plan?.average ? `Average ${measure} heat map` : "Density heat map") : STYLE_NAMES[style],
      }));
    },
    styleOf: (id) => states.get(id)?.style ?? null,
    setStyle,
    opacityOf: (id) => look.opacity[id] ?? 1,
    setOpacity,
    glyphs: loadGlyphs,
    glyphOf: (id) => glyphFor(states.get(id)?.layer),
    /** The kinds in a layer's current features, commonest first, for its legend. */
    kindsOf(id) {
      const st = states.get(id);
      if (!st?.features) return [];
      const tally = new Map();
      for (const feature of st.features) {
        if (feature.geometry?.type !== "Point") continue;
        const kind = featureKind(id, feature.properties, feature.geometry.coordinates[1]);
        const key = kind?.label ?? "Other";
        const row = tally.get(key) ?? { label: key, glyph: kind?.glyph ?? glyphFor(st.layer), color: kindColor(kind?.glyph, st.layer.color), count: 0 };
        row.count += 1;
        tally.set(key, row);
      }
      return [...tally.values()].sort((a, b) => b.count - a.count);
    },
    // A cluster or hexagon was clicked: fly in until it splits.
    zoomToCluster(target) {
      earth.letGo?.();
      if (target.alone) {
        // One place seen from afar: go near enough for the layer to load, or just across to it when already near.
        const [lon, lat] = target.at, near = heightFor(states.get(target.layerId)?.layer.min_zoom ?? 10);
        void earth.flyTo({ lat, lon, range: Math.min(near, earth.cameraHeight()) / Math.sin(Math.PI / 3), pitch: -60, duration: 1.6 });
        return;
      }
      if (target.mean != null) {
        const plan = planFor(target.layerId);
        const value = target.mean.toLocaleString(undefined, { maximumFractionDigits: plan.decimals });
        const samples = target.samples.toLocaleString();
        say(`Average ${plan.label.toLowerCase()} ${value}${plan.unit ? ` ${plan.unit}` : ""} from ${samples} ${target.samples === 1 ? "reading" : "readings"}.`);
      }
      if (target.hexSize) {
        const lon = (target.west + target.east) / 2, lat = (target.south + target.north) / 2;
        const extent = Math.max((target.east - target.west) * Math.cos(Cesium.Math.toRadians(lat)), target.north - target.south);
        const range = Math.min(280000, target.hexSize * 240000, Math.max(1200, extent * 195000));
        const ground = scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat)) ?? 0;
        viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(lon, lat, ground + range),
          orientation: { heading: viewer.camera.heading, pitch: -Math.PI / 2, roll: 0 }, duration: 1.1 });
        return;
      }
      const overDateLine = target.west > target.east;
      const pad = Math.max(0.02, (target.east - target.west + (overDateLine ? 360 : 0)) * 0.4, (target.north - target.south) * 0.4);
      const west = overDateLine ? target.west - pad : Math.max(-180, target.west - pad);
      const east = overDateLine ? target.east + pad : Math.min(180, target.east + pad);
      const rect = Cesium.Rectangle.fromDegrees(west, Math.max(-89, target.south - pad), east, Math.min(89, target.north + pad));
      viewer.camera.flyTo({ destination: rect, duration: 1.1 });
    },
    overrideRaster(id, handler) { rasterOverrides.set(id, handler); },
    /** Fall back to the plain tiles of a layer whose override gave up. */
    releaseRaster(id) {
      const st = states.get(id);
      if (!st?.overridden) return;
      rasterOverrides.get(id)?.hide(st);
      st.overridden = false;
      rasterOverrides.delete(id);
      if (st.selected) showRaster(st);
      notify();
    },
    closeness,
    /** Tell everything that lists the layers that something about them changed. */
    changed: notify,
    // Colours of the groups a connected app was asked to paint, and what is really drawn, by identity.
    held,
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    timedLayers: () => [...states.values()].filter((st) => st.selected && isTimed(st.layer)).map((st) => st.layer),
    get archiveDay() { return archiveDay; },
    setArchiveDay(day) {
      if (day === archiveDay) return;
      archiveDay = day;
      for (const st of states.values()) {
        if (st.selected && hasArchiveDate(st.layer)) void refresh(st);
      }
      scene.requestRender();
    },
    get tileTime() { return tileTime; },
    setTileTime(iso) {
      if (iso === tileTime) return;
      tileTime = iso;
      for (const st of states.values()) if (st.selected && isTimed(st.layer)) showRaster(st, { crossfade: true });
      scene.requestRender();
    },
    // Raw layer list for one drawer group.
  };
}
