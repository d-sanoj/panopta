// Visuals a connected AI app programs itself. Its JavaScript runs in a worker (visual-sandbox.js) that has a canvas over
// the whole map and asks this module for anything else: rows, 3D geometry on the globe, ground heights, the pointer.
// Everything that comes back is checked here as data. Nothing from the code is ever run in the page.

import { Cesium } from "./scene.js";
import { apart, around, changed, contrast, darkPart, overTheEarth, partInView, standsOut, together, turning, under } from "./visual-check.js";

export const LIMITS = { code: 100000, start: 45000, quiet: 8000, first: 1500, visuals: 6, things: 200, vertices: 400000, lines: 20000, sprites: 20000, calls: 2000, logs: 60 };

const MOST = [540, 90, 1e9]; // degrees, degrees, meters
const PANELS = ".topbar > *, .ask, .connect-more, .statusbar, .workspace-focus, .bottom-row > *, body > aside, .panels > *, .toasts > *";

/** Numbers from the code, or an error that names what is wrong. */
export function checkMesh({ positions, triangles, colors, uv }, limits = LIMITS) {
  const count = positions.length / 3;
  if (!Number.isInteger(count) || count < 3) throw new Error("positions must be lon, lat, height for at least three corners.");
  if (count > limits.vertices || triangles.length > limits.vertices * 6) throw new Error(`A mesh has at most ${limits.vertices.toLocaleString("en-US")} corners.`);
  if (!triangles.length || triangles.length % 3) throw new Error("triangles must hold three corner numbers for each triangle.");
  for (let at = 0; at < positions.length; at++) {
    if (!Number.isFinite(positions[at])) throw new Error("positions holds something that is not a number.");
    if (Math.abs(positions[at]) > MOST[at % 3]) throw new Error(`Corner ${Math.floor(at / 3)} is not on or near the Earth. Give longitude, latitude and meters of height, in that order.`);
  }
  for (const one of triangles) if (one >= count) throw new Error(`triangles names corner ${one}, but there are ${count}, counted from 0.`);
  if (colors && colors.length !== count * 4) throw new Error("colors must hold red, green, blue and alpha, 0 to 255, for every corner.");
  if (uv && uv.length !== count * 2) throw new Error("uv must hold two numbers for every corner.");
  return count;
}

/** The triangles of a mesh whose corners are all solid, and those with a clear one, by the colors (RGBA bytes) of the corners. */
export function solidAndSoft(triangles, tints) {
  let soft = 0;
  const clear = new Uint8Array(triangles.length / 3);
  for (let at = 0; at < clear.length; at++) if (tints[triangles[at * 3] * 4 + 3] < 255 || tints[triangles[at * 3 + 1] * 4 + 3] < 255 || tints[triangles[at * 3 + 2] * 4 + 3] < 255) { clear[at] = 1; soft++; }
  if (!soft || soft === clear.length) return [{ clear: soft > 0, triangles }];
  const parts = [new Uint32Array((clear.length - soft) * 3), new Uint32Array(soft * 3)], filled = [0, 0];
  for (let at = 0; at < clear.length; at++) { const part = clear[at]; for (let corner = 0; corner < 3; corner++) parts[part][filled[part]++] = triangles[at * 3 + corner]; }
  return [{ clear: false, triangles: parts[0] }, { clear: true, triangles: parts[1] }];
}

const VS = `in vec3 position3DHigh;
in vec3 position3DLow;
in vec3 normal;
in vec4 color;
in vec2 st;
in float batchId;
out vec4 v_color;
out vec2 v_st;
out vec3 v_normal;
void main() {
  v_color = color;
  v_st = st;
  v_normal = czm_normal * normal;
  gl_Position = czm_modelViewProjectionRelativeToEye * czm_computePosition();
}`;
// The picture and the light go through a Cesium material, which looks after the texture and binds both.
const PICTURE = `czm_material czm_getMaterial(czm_materialInput given) {
  czm_material made = czm_getDefaultMaterial(given);
  vec4 color = texture(picture, given.st);
  made.diffuse = color.rgb;
  made.alpha = color.a;
  made.specular = lit;
  return made;
}`;
const FS = `in vec4 v_color;
in vec2 v_st;
in vec3 v_normal;
void main() {
  czm_materialInput given;
  given.st = v_st;
  czm_material made = czm_getMaterial(given);
  vec4 color = v_color * vec4(made.diffuse, made.alpha);
  if (color.a < 0.004) discard;
  float light = mix(1.0, 0.45 + 0.55 * abs(normalize(v_normal).z), made.specular);
  out_FragColor = vec4(color.rgb * light, color.a);
}`;

const pictureOf = (bitmap) => {
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  bitmap.close?.();
  return canvas;
};

/**
 * `rows(result)` gives { rows, items } of a result; `watch(items)` keeps them fresh and gives { spot(item), stop() };
 * `ask(name, args, signal)` answers "place", "border" and the finding tools. `onChange` hears about every visual that
 * appears or goes.
 */
const MOST_PLACES = 4000; // enough to frame a drawing; more would only take longer

/** The places of what a drawing read, spread evenly over all of it when it is much. */
export function placesIn(read) {
  const all = [];
  for (const { items, rows } of read) items.forEach((item, at) => {
    const geometry = item.feature?.geometry, grid = item.feature?.properties?._grid;
    if (grid && Number.isFinite(grid.west)) {
      // A field such as the wind has no place of its own: the box it covers, by its corners and middle lines.
      const { west, south, north } = grid, east = grid.east < west ? grid.east + 360 : grid.east;
      for (const x of [0, 0.5, 1]) for (const y of [0, 0.5, 1]) all.push([((west + (east - west) * x + 540) % 360) - 180, south + (north - south) * y]);
    } else if (geometry && geometry.type !== "Point" && geometry.coordinates) {
      const flat = geometry.coordinates.flat(Infinity), size = Array.isArray(flat) && deepest(geometry.coordinates) >= 3 ? 3 : 2, points = flat.length / size, step = Math.max(1, Math.floor(points / 24));
      for (let one = 0; one < points; one += step) all.push([flat[one * size], flat[one * size + 1]]);
      all.push([flat[(points - 1) * size], flat[(points - 1) * size + 1]]);
    } else if (rows[at]) all.push([rows[at].lon, rows[at].lat]);
  });
  const valid = all.filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat)), step = Math.ceil(valid.length / MOST_PLACES);
  return step > 1 ? valid.filter((_, at) => at % step === 0) : valid;
}
/** How many numbers one position of these coordinates has. */
const deepest = (list) => { while (Array.isArray(list[0])) list = list[0]; return list.length; };

export function createVisuals(earth, { url, rows, watch, ask, riding = () => "", ridden = () => false, fly = () => {}, onChange = () => {}, limits = LIMITS, makeWorker = (address) => new Worker(address, { name: "AI visual" }) }) {
  const { viewer, scene } = earth;
  const visuals = new Map();
  const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  let tiles = 0;

  const colorOf = (text, fallback = Cesium.Color.WHITE) => {
    if (text == null) return fallback;
    const color = Cesium.Color.fromCssColorString(String(text));
    if (!color) throw new Error(`"${text}" is not a CSS color.`);
    return color;
  };
  const spotOn = (lon, lat, height, what) => {
    if (![lon, lat, height].every(Number.isFinite)) throw new Error(`${what} has a longitude, latitude or height that is not a number.`);
    if ([lon, lat, height].some((value, at) => Math.abs(value) > MOST[at])) throw new Error(`${what} is not on or near the Earth. Give longitude, latitude and meters of height, in that order.`);
    return Cesium.Cartesian3.fromDegrees(lon, lat, height);
  };
  const within = (value, low, high, fallback) => (Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : fallback);
  const groundHeight = (lon, lat) => scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));

  // --- 3D geometry on the globe ----------------------------------------------------------------------

  function mesh(args) {
    const count = checkMesh(args, limits), { positions, triangles, colors, uv, lit, seeThrough } = args;
    const one = colorOf(args.color).toBytes(), points = new Float64Array(count * 3), tints = colors ? new Uint8Array(colors) : new Uint8Array(count * 4), spot = new Cesium.Cartesian3();
    for (let at = 0; at < count; at++) {
      Cesium.Cartesian3.fromDegrees(positions[at * 3], positions[at * 3 + 1], positions[at * 3 + 2], undefined, spot);
      Cesium.Cartesian3.pack(spot, points, at * 3);
      if (!colors) tints.set(one, at * 4);
    }
    const { ComponentDatatype: Type, GeometryAttribute: Attribute } = Cesium;
    let geometry = new Cesium.Geometry({ primitiveType: Cesium.PrimitiveType.TRIANGLES, indices: new Uint32Array(triangles), boundingSphere: Cesium.BoundingSphere.fromVertices(points),
      attributes: { position: new Attribute({ componentDatatype: Type.DOUBLE, componentsPerAttribute: 3, values: points }), color: new Attribute({ componentDatatype: Type.UNSIGNED_BYTE, componentsPerAttribute: 4, normalize: true, values: tints }),
        st: new Attribute({ componentDatatype: Type.FLOAT, componentsPerAttribute: 2, values: uv ?? new Float32Array(count * 2) }) } });
    geometry = Cesium.GeometryPipeline.computeNormal(geometry);
    // What is see-through hides nothing behind it. A mesh with some clear corners is therefore two: a solid one, and its soft
    // edge over that. In one piece the far side of a mountain would show through the near side.
    const seen = seeThrough || args.image, parts = seen ? [{ clear: true, triangles }] : solidAndSoft(triangles, tints);
    const made = parts.map((part) => {
      const { clear } = part, material = new Cesium.Material({ fabric: { uniforms: { picture: args.image ? pictureOf(args.image) : Cesium.Material.DefaultImageId, lit: lit ? 1 : 0 }, source: PICTURE } });
      const appearance = new Cesium.Appearance({ translucent: clear, closed: false, material, vertexShaderSource: VS, fragmentShaderSource: FS,
        renderState: { depthTest: { enabled: true }, depthMask: !clear, cull: { enabled: false }, ...(clear ? { blending: Cesium.BlendingState.ALPHA_BLEND } : {}) } });
      const piece = parts.length > 1 ? new Cesium.Geometry({ primitiveType: geometry.primitiveType, boundingSphere: geometry.boundingSphere, attributes: geometry.attributes, indices: part.triangles }) : geometry;
      return new Cesium.Primitive({ geometryInstances: new Cesium.GeometryInstance({ geometry: piece }), appearance, asynchronous: false, allowPicking: false, compressVertices: false });
    });
    if (made.length === 1) return made[0];
    const group = new Cesium.PrimitiveCollection();
    made.forEach((one) => group.add(one));
    return group;
  }

  function lines({ lines: all }) {
    if (all.length > limits.lines) throw new Error(`At most ${limits.lines.toLocaleString("en-US")} lines at once.`);
    const raised = new Cesium.PolylineCollection(), instances = [];
    if (!all.some((line) => line.points.length >= 6)) throw new Error("A line needs at least two points.");
    for (const line of all) {
      if (line.points.length < 6) continue; // a way with nothing in it, such as the past of something that just started
      const raisedLine = Number.isFinite(line.points[2]), points = raisedLine && line.points.every(Number.isFinite) ? overTheEarth(line.points) : line.points, color = colorOf(line.color), width = within(line.width, 1, 64, 3);
      const positions = [];
      for (let at = 0; at < points.length; at += 3) {
        const spot = spotOn(points[at], points[at + 1], raisedLine ? points[at + 2] : 0, "A line");
        if (!positions.length || !Cesium.Cartesian3.equalsEpsilon(spot, positions.at(-1), 0, 0.01)) positions.push(spot);
      }
      if (positions.length < 2) continue; // all of it is one spot
      const material = line.arrow ? Cesium.Material.fromType("PolylineArrow", { color }) : line.glow ? Cesium.Material.fromType("PolylineGlow", { color, glowPower: 0.22 }) : Cesium.Material.fromType("Color", { color });
      if (raisedLine) raised.add({ positions, width, material });
      else instances.push(new Cesium.GroundPolylinePrimitive({ asynchronous: true, allowPicking: false, geometryInstances: new Cesium.GeometryInstance({ geometry: new Cesium.GroundPolylineGeometry({ positions, width }) }), appearance: new Cesium.PolylineMaterialAppearance({ material }) }));
      if (instances.length > 500) throw new Error("At most 500 lines can lie on the ground at once. Give the others a height as the third number of each point.");
    }
    const group = new Cesium.PrimitiveCollection();
    group.add(raised);
    instances.forEach((one) => group.add(one));
    return group;
  }

  function sprites({ sprites: all, images }) {
    if (all.length > limits.sprites) throw new Error(`At most ${limits.sprites.toLocaleString("en-US")} sprites at once.`);
    const pictures = images.map((image) => { if (!image) throw new Error("Every sprite needs an image: an OffscreenCanvas from map.canvas()."); return pictureOf(image); });
    const made = new Cesium.BillboardCollection({ scene }), stamp = Math.random().toString(36).slice(2);
    made.marks = []; // the sprites that stand for a moving thing, each with its row's card
    for (const one of all) {
      const picture = pictures[one.image], onGround = !Number.isFinite(one.height);
      const sprite = made.add({ position: spotOn(one.lon, one.lat, onGround ? 0 : one.height, "A sprite"), rotation: -Cesium.Math.toRadians(within(one.rotate, -36000, 36000, 0)), scale: within(one.size, 1, 1024, picture.width) / picture.width,
        color: colorOf(one.color), heightReference: onGround ? Cesium.HeightReference.CLAMP_TO_GROUND : Cesium.HeightReference.NONE, ...(onGround ? { disableDepthTestDistance: 50000 } : {}) });
      sprite.setImage(`${stamp}-${one.image}`, picture);
      if (one.card) made.marks.push([sprite, one.card]);
    }
    return made;
  }

  function ground({ bbox, image, opacity }) {
    const [west, south, east, north] = bbox ?? [];
    if (![west, south, east, north].every(Number.isFinite) || south >= north || west === east || Math.abs(south) > 90 || Math.abs(north) > 90 || Math.abs(west) > 180 || Math.abs(east) > 180) throw new Error("bbox must be west, south, east, north in degrees.");
    if (!image) throw new Error("ground needs an image: an OffscreenCanvas from map.canvas().");
    return new Cesium.GroundPrimitive({ asynchronous: false, allowPicking: false, geometryInstances: new Cesium.GeometryInstance({ geometry: new Cesium.RectangleGeometry({ rectangle: Cesium.Rectangle.fromDegrees(west, south, east, north), vertexFormat: Cesium.EllipsoidSurfaceAppearance.VERTEX_FORMAT }) }),
      appearance: new Cesium.EllipsoidSurfaceAppearance({ aboveGround: false, material: new Cesium.Material({ translucent: true, fabric: { type: "Image", uniforms: { image: pictureOf(image), color: Cesium.Color.WHITE.withAlpha(within(opacity, 0, 1, 1)) } } }) }) });
  }
  /** A country, or any other GeoJSON area, on the ground itself, or as a block that stands up when it has a height. */
  function area({ geometry, color, height, base = 0 }) {
    const parts = geometry?.type === "Polygon" ? [geometry.coordinates] : geometry?.type === "MultiPolygon" ? geometry.coordinates : null;
    if (!parts?.length) throw new Error("area needs the geometry of an area, such as (await map.border(name)).geometry.");
    let corners = 0;
    const paint = colorOf(color), tall = Number.isFinite(height) && height > 0, instances = [];
    const ring = (points) => { corners += points.length; if (corners > limits.vertices) throw new Error("This area has too many corners."); return points.map(([lon, lat]) => spotOn(lon, lat, 0, "An area")); };
    for (const [outer, ...holes] of parts) {
      if (!(outer?.length >= 4)) continue;
      const polygonHierarchy = new Cesium.PolygonHierarchy(ring(outer), holes.filter((hole) => hole.length >= 4).map((hole) => new Cesium.PolygonHierarchy(ring(hole))));
      const vertexFormat = tall ? Cesium.PerInstanceColorAppearance.VERTEX_FORMAT : Cesium.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT;
      instances.push(new Cesium.GeometryInstance({ geometry: new Cesium.PolygonGeometry({ polygonHierarchy, vertexFormat, arcType: Cesium.ArcType.GEODESIC, ...(tall ? { height: within(base, -10000, MOST[2], 0), extrudedHeight: within(height, 1, 5e6, 1) } : {}) }),
        attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(paint) } }));
    }
    if (!instances.length) throw new Error("This area has no part with at least three corners.");
    const appearance = new Cesium.PerInstanceColorAppearance({ translucent: paint.alpha < 1, closed: false, flat: !tall });
    return tall ? new Cesium.Primitive({ geometryInstances: instances, appearance, asynchronous: true, allowPicking: false }) : new Cesium.GroundPrimitive({ geometryInstances: instances, appearance, asynchronous: true, allowPicking: false });
  }
  // The models and how to choose them load with the first drawing that wants one.
  const models = async (args, visual) => (await import("./visual-models.js")).createModels(args, (card) => itemBehind(visual, card));
  const KINDS = { mesh, lines, sprites, ground, area, models };
  const itemBehind = (visual, card) => { const cut = String(card).lastIndexOf(":"); return visual.read.get(String(card).slice(0, cut))?.items[Number(String(card).slice(cut + 1))] ?? null; };

  /** Heights above the sea over an area as a grid, rows from south to north. The floor of the sea is below 0. */
  async function terrain({ bbox, cells }) {
    const [west, south, east, north] = bbox ?? [], wide = east - west + (east < west ? 360 : 0);
    if (![west, south, east, north].every(Number.isFinite) || south >= north || !wide || Math.abs(south) > 90 || Math.abs(north) > 90) throw new Error("terrain needs bbox: west, south, east, north in degrees.");
    const most = Math.round(within(cells, 8, 128, 96)), squeeze = Math.max(0.05, Math.cos(((south + north) / 2) * (Math.PI / 180))), tall = (north - south) / (wide * squeeze);
    const width = Math.max(4, Math.round(most * Math.min(1, 1 / tall))), height = Math.max(4, Math.round(most * Math.min(1, tall))), points = [];
    // The outer rows and columns lie on the edges of the box, as sample, shade and relief read a grid.
    for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) points.push([west + (column / (width - 1)) * wide, south + (row / (height - 1)) * (north - south)]);
    const { heightsAboveSea } = await import("./above-sea.js");
    const values = await heightsAboveSea(points, (north - south) / height, { signal: AbortSignal.timeout(20000) }).catch(() => { throw new Error("The heights did not load. Ask for a smaller area, or try again in a moment."); });
    if (!values.some((one) => one != null)) throw new Error("There are no heights for this area.");
    return { west, south, east: west + wide, north, width, height, values, unit: "m" };
  }

  /** Geometry the globe cannot draw would stop its drawing for good. This stops only the visual it came from. */
  const guarded = (inner, broke) => ({
    marks: inner.marks, models: inner.models, show: true,
    update(state) { if (!inner || !this.show) return; try { inner.update(state); } catch (error) { const bad = inner; inner = null; setTimeout(() => { try { bad.destroy(); } catch { /* half made */ } broke(error); }, 0); } },
    isDestroyed: () => false,
    destroy() { inner?.destroy(); inner = null; },
  });

  // --- One visual ----------------------------------------------------------------------------------------

  // What already covers the map: Panopta's panels and the place names it writes. Words go where they can be read, and a
  // name that is there need not be written twice. Read a few times a second at most.
  let coverNow = null, coverAt = 0;
  function cover() {
    if (coverNow && performance.now() - coverAt < 150) return coverNow;
    coverAt = performance.now();
    const { clientWidth: width, clientHeight: height } = scene.canvas, free = { left: 8, top: 8, right: width - 8, bottom: height - 8 };
    const seen = (one) => one.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true;
    const boxOf = (one) => { const box = one.getBoundingClientRect(); return [box.left, box.top, box.right, box.bottom]; };
    const panels = [...document.querySelectorAll(PANELS)].filter(seen).map(boxOf).filter(([left, top, right, bottom]) => right - left > 20 && bottom - top > 12);
    for (const [, top, , bottom] of panels) {
      if (bottom < height * 0.15) free.top = Math.max(free.top, bottom + 6);
      else if (top > height * 0.85) free.bottom = Math.min(free.bottom, top - 6);
    }
    const names = [];
    for (const one of document.querySelectorAll(".globe-label.is-on")) { if (names.length >= 150) break; if (one.textContent) names.push({ name: one.textContent, box: boxOf(one) }); }
    return coverNow = { free, panels, names };
  }

  // --- Clicking what a visual shows ----------------------------------------------------------------------
  // A click on anything from the data opens its card, as on Panopta's own layers. The code may say what is where (touch);
  // without that, the rows it read are looked for at their own places.

  // The aircraft or satellite the person flies along with is a 3D model in the middle of the view. A mark for the same one
  // beside it looks like another, so a visual's own steps aside until they leave it.
  let along = "";
  function goneFrom(visual) {
    const now = `${riding()}|${visual.read.size}`;
    if (visual.gone?.now !== now) {
      const cards = new Set();
      if (riding()) for (const [result, { items }] of visual.read) items.forEach((item, at) => { if (ridden(item)) cards.add(`${result}:${at}`); });
      visual.gone = { now, cards };
    }
    return visual.gone.cards;
  }
  function stepAside(visual) {
    const gone = goneFrom(visual);
    for (const { marks, models: real } of visual.things.values()) {
      for (const [sprite, card] of marks ?? []) { const show = !gone.has(card); if (sprite.show !== show) sprite.show = show; }
      for (const { model, card } of real ?? []) model.show = !gone.has(card);
    }
  }

  let selected = null, picks = 0;
  const askPick = (visual, x, y) => new Promise((resolve) => {
    const id = ++picks, late = setTimeout(() => { visual.picking.delete(id); resolve({}); }, 250);
    visual.picking.set(id, (found) => { clearTimeout(late); resolve(found ?? {}); });
    visual.worker.postMessage({ type: "pick", id, x, y });
  });
  const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84), corner = new Cesium.Cartesian3(), clip = new Cesium.Cartesian4();
  function screenOf(lon, lat, height, view) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    Cesium.Cartesian3.fromDegrees(lon, lat, height || 0, undefined, corner);
    if (!occluder.isPointVisible(corner)) return null;
    Cesium.Matrix4.multiplyByVector(matrix, Cesium.Cartesian4.fromElements(corner.x, corner.y, corner.z, 1, clip), clip);
    return clip.w > 0 ? [((clip.x / clip.w) * 0.5 + 0.5) * view.width, (0.5 - (clip.y / clip.w) * 0.5) * view.height] : null;
  }
  const lineAway = ([ax, ay], [bx, by], x, y) => { const dx = bx - ax, dy = by - ay, t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(ax + dx * t - x, ay + dy * t - y); };
  const holds = (rings, lon, lat) => rings.reduce((inside, ring) => { for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [ax, ay] = ring[i], [bx, by] = ring[j]; if (ay > lat !== by > lat && lon < ((bx - ax) * (lat - ay)) / (by - ay) + ax) inside = !inside; } return inside; }, false);
  const CARD_ITSELF = /^(_|url$|photo|image|title$|subtitle$|live |youtube|media type|icao address|norad id|mmsi)/i; // these make the card fetch or play something

  /** What a visual shows at a spot of the screen. `exact` is a thing or a line, `broad` an area that other things may lie on. */
  async function pick(x, y) {
    const running = [...visuals.values()].filter((visual) => !visual.over).reverse(), view = running.length ? viewNow() : null;
    let broad = null;
    occluder.cameraPosition = viewer.camera.positionWC;
    const rowOf = (visual, result, at) => { const read = visual.read.get(result), item = read?.items[at]; return item ? { visual, card: `${result}:${at}`, item, spot: () => read.live?.spot(item) ?? read.rows[at] } : null; };
    const meant = (visual, told) => {
      if (told?.card) { const cut = told.card.lastIndexOf(":"); return rowOf(visual, told.card.slice(0, cut), Number(told.card.slice(cut + 1))); }
      const facts = told?.facts;
      if (!facts || typeof facts !== "object") return null;
      const details = Object.entries(facts.details ?? {}).filter(([key, value]) => !CARD_ITSELF.test(key) && ["string", "number", "boolean"].includes(typeof value)).slice(0, 30).map(([key, value]) => [key.slice(0, 60), typeof value === "string" ? value.slice(0, 300) : value]);
      const spot = [facts.lon, facts.lat].every(Number.isFinite) ? { lon: facts.lon, lat: facts.lat, height: 0 } : null;
      return { visual, facts: { title: String(facts.title ?? visual.title).slice(0, 120), ...(facts.subtitle ? { subtitle: String(facts.subtitle).slice(0, 200) } : {}), ...Object.fromEntries(details) }, spot: () => spot };
    };
    for (const visual of running) {
      const gone = goneFrom(visual), found = visual.framing ? await askPick(visual, x, y) : {};
      const exact = meant(visual, found.exact);
      if (exact) return { exact };
      broad ??= meant(visual, found.broad);
      if (found.chosen || (!found.ink && !visual.things.size)) continue;
      let best = null, ground = null, small = Infinity;
      for (const [result, { items, rows: drawn, live }] of visual.read) for (let at = 0; at < items.length; at++) {
        if (gone.size && gone.has(`${result}:${at}`)) continue;
        const shape = items[at].feature?.geometry;
        if (!shape || shape.type === "Point") {
          const now = live?.spot(items[at]) ?? drawn[at];
          for (const height of now.height > 100 ? [now.height, 0] : [now.height]) {
            const spot = screenOf(now.lon, now.lat, height, view), away = spot ? Math.hypot(spot[0] - x, spot[1] - y) : Infinity;
            if (away <= 16 && !(best?.away <= away)) best = { away, result, at };
          }
        } else if (shape.type.endsWith("LineString")) {
          for (const line of shape.type === "LineString" ? [shape.coordinates] : shape.coordinates) for (let i = 0, last = null; i < line.length; i++) {
            const spot = screenOf(line[i][0], line[i][1], 0, view), away = spot && last ? lineAway(last, spot, x, y) + 2 : Infinity; // a point on it is meant first
            if (away <= 9 && !(best?.away <= away)) best = { away, result, at };
            last = spot;
          }
        } else if (shape.type.endsWith("Polygon")) {
          ground ??= groundAt(x, y) ?? NaN;
          for (const part of shape.type === "Polygon" ? [shape.coordinates] : shape.coordinates) if (ground.lon != null && holds(part, ground.lon, ground.lat)) {
            const size = part[0].reduce((all, [lon]) => [Math.min(all[0], lon), Math.max(all[1], lon)], [540, -540]), wide = size[1] - size[0];
            if (wide < small) { small = wide; broad = rowOf(visual, result, at) ?? broad; }
          }
        }
      }
      if (best) return { exact: rowOf(visual, best.result, best.at) };
    }
    return { broad };
  }

  function groundAt(x, y) {
    const ray = viewer.camera.getPickRay(new Cesium.Cartesian2(x, y)), hit = ray && scene.globe.pick(ray, scene), spot = hit && Cesium.Cartographic.fromCartesian(hit);
    return spot ? { lon: Cesium.Math.toDegrees(spot.longitude), lat: Cesium.Math.toDegrees(spot.latitude) } : null;
  }

  const matrix = new Cesium.Matrix4();
  function viewNow() {
    const { camera } = viewer, { clientWidth: width, clientHeight: height } = scene.canvas, spot = camera.positionCartographic;
    Cesium.Matrix4.multiply(camera.frustum.projectionMatrix, camera.viewMatrix, matrix);
    return { matrix: Cesium.Matrix4.toArray(matrix), eye: [camera.positionWC.x, camera.positionWC.y, camera.positionWC.z], width, height, ratio: Math.min(2, devicePixelRatio || 1), focal: (camera.frustum.projectionMatrix[5] * height) / 2,
      lon: Cesium.Math.toDegrees(spot.longitude), lat: Cesium.Math.toDegrees(spot.latitude), altitude: spot.height, heading: Cesium.Math.toDegrees(camera.heading), pitch: Cesium.Math.toDegrees(camera.pitch), calm: calm(), selected, ...cover() };
  }

  /** Ask for a frame. One at a time: while the code is still drawing, the newest view waits, so slow code only lags. */
  function push(visual, measure = false) {
    if (!visual.framing || visual.over || document.hidden) return;
    if (visual.drawing) { visual.again = true; return; }
    visual.drawing = true;
    visual.worker.postMessage({ type: "frame", view: viewNow(), gone: [...goneFrom(visual)], time: (performance.now() - visual.started) / 1000, tiles, measure: measure || !visual.part }); // until it has shown something: much of it fades in
  }

  function stop(visual) {
    visual.over = true;
    visual.worker.terminate();
    for (const done of visual.measuring.values()) done(null);
    visual.inner.abort();
    clearInterval(visual.beat);
    clearInterval(visual.clock);
    clearInterval(visual.moving);
    for (const { live } of visual.followed.values()) live.stop();
    visual.canvas.remove();
    for (const one of visual.things.values()) scene.primitives.remove(one);
    visual.things.clear();
    scene.requestRender();
  }

  async function answer(visual, { name, args }) {
    if (++visual.calls > limits.calls && !["update", "heights"].includes(name)) throw new Error(`The code made more than ${limits.calls.toLocaleString("en-US")} calls.`);
    if (name === "rows") {
      const found = rows(args.result);
      visual.read.set(args.result, { items: found.items, rows: found.rows.map(({ lon, lat, height }) => ({ lon, lat, height })), live: null });
      found.rows.forEach((row, at) => { row.card = `${args.result}:${at}`; });
      if (args.live) {
        visual.followed.get(args.result)?.live.stop();
        visual.followed.set(args.result, { items: found.items, live: watch(found.items) });
        visual.read.get(args.result).live = visual.followed.get(args.result).live;
        const most = Math.max(...[...visual.followed.values()].map(({ items }) => items.length));
        clearInterval(visual.moving);
        visual.moving = setInterval(() => follow(visual), most > 1000 ? 250 : 80);
      }
      return found.rows;
    }
    if (name === "tool") return ask(String(args.name), args.args ?? {}, visual.inner.signal);
    if (name === "track") return ask(name, args, visual.inner.signal);
    if (name === "place" || name === "border") return ask(name, { name: String(args.name ?? "") }, visual.inner.signal);
    if (name === "heights") {
      if (!Array.isArray(args.points) || args.points.length > 5000) throw new Error("heights takes up to 5,000 [lon, lat] pairs.");
      return args.points.map(([lon, lat]) => groundHeight(lon, lat) ?? null);
    }
    if (name === "terrain") return terrain(args);
    if (name === "fly") {
      // The view is the person's. A drawing may turn it only as the answer to a press on something of its own.
      if (!(performance.now() - visual.pressed < 2500)) throw new Error("The view moves only when the person has just pressed something in this drawing.");
      const { lon, lat, height, heading, pitch, seconds } = args;
      if (![lon, lat].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lon) > 540) throw new Error("fly needs lon and lat in degrees.");
      await fly({ lon, lat, height: within(height, 200, 4e7, 1.5e6), heading: within(heading, -360, 360, 0), pitch: within(pitch, -90, 0, -90), duration: within(seconds, 0, 8, 2) });
      return true;
    }
    if (name === "add" || name === "update") {
      if (!Object.hasOwn(KINDS, args.kind)) throw new Error("There is no such thing to add.");
      if (name === "update" && !visual.things.has(args.id)) throw new Error("That was already removed.");
      if (name === "add" && visual.things.size >= limits.things) throw new Error(`A visual has at most ${limits.things} 3D things. Put more into each, or update them.`);
      const made = await KINDS[args.kind](args, visual), id = name === "add" ? ++visual.serial : args.id;
      if (visual.over || (name === "update" && !visual.things.has(id))) { made.destroy(); throw new Error("That was removed while it was loading."); }
      if (name === "update") scene.primitives.remove(visual.things.get(id));
      visual.things.set(id, scene.primitives.add(guarded(made, (error) => visual.fail(`The globe could not draw this map.${args.kind}: ${error.message}${args.kind === "lines" ? ". Points on opposite sides of the Earth need others in between." : ""}`))));
      if (args.kind === "sprites" || args.kind === "models") stepAside(visual);
      visual.kinds[args.kind] = (visual.kinds[args.kind] ?? 0) + (name === "add" ? 1 : 0);
      scene.requestRender();
      return id;
    }
    if (name === "take") { const there = visual.things.get(args.id); if (there) { scene.primitives.remove(there); visual.things.delete(args.id); scene.requestRender(); } return Boolean(there); }
    throw new Error(`There is no ${name}.`);
  }

  function follow(visual) {
    if (document.hidden) return;
    for (const [result, { items, live }] of visual.followed) {
      const spots = new Float64Array(items.length * 3).fill(NaN);
      items.forEach((item, at) => { const now = live.spot(item); if (Number.isFinite(now?.lon)) spots.set([now.lon, now.lat, now.height || 0], at * 3); });
      visual.worker.postMessage({ type: "moved", result, spots }, [spots.buffer]);
    }
    let turned = false;
    for (const { models: real } of visual.things.values()) for (const one of real ?? []) {
      const now = one.item && visual.read.get(one.card.slice(0, one.card.lastIndexOf(":")))?.live?.spot(one.item);
      if (Number.isFinite(now?.lon)) { one.go(now, now.heading); turned = true; }
    }
    if (turned) scene.requestRender();
    push(visual);
  }

  scene.postRender.addEventListener(() => {
    const now = visuals.size ? riding() : along;
    if (now !== along) { along = now; for (const visual of visuals.values()) stepAside(visual); scene.requestRender(); }
    for (const visual of visuals.values()) push(visual);
  });
  scene.globe.tileLoadProgressEvent.addEventListener((left) => { if (!left) { tiles++; for (const visual of visuals.values()) push(visual); } });
  document.addEventListener("visibilitychange", () => { for (const visual of visuals.values()) push(visual); });

  const at = new Cesium.Cartesian2();
  function point(what, event) {
    const listening = [...visuals.values()].filter((visual) => visual.listening.has(what));
    if (!listening.length) return;
    const box = scene.canvas.getBoundingClientRect();
    at.x = event.clientX - box.left;
    at.y = event.clientY - box.top;
    const ray = viewer.camera.getPickRay(at), hit = ray && scene.globe.pick(ray, scene), spot = hit && Cesium.Cartographic.fromCartesian(hit);
    for (const visual of listening) visual.worker.postMessage({ type: "pointer", what, at: { x: at.x, y: at.y, lon: spot ? Cesium.Math.toDegrees(spot.longitude) : null, lat: spot ? Cesium.Math.toDegrees(spot.latitude) : null } });
    listening.forEach((visual) => push(visual));
  }

  // --- Handles --------------------------------------------------------------------------------------------
  // A drawing may have something to drag or press: the bar of a timeline, the line between two dates, the button of a
  // step. While it is held the globe stays still.
  /** The bars and cards of the drawings, for the place names, which stand above the canvas and would run across them. */
  function covered() {
    const panels = [...visuals.values()].flatMap((visual) => visual.grips.filter((grip) => grip.covers).map((grip) => grip.box));
    if (JSON.stringify(panels) === JSON.stringify(earth.drawnPanels ?? [])) return;
    earth.drawnPanels = panels;
    earth.labels?.refresh();
  }

  const gripAt = (x, y) => {
    for (const visual of [...visuals.values()].reverse()) {
      const grip = visual.over ? null : visual.grips.findLast(({ box: [left, top, right, bottom] }) => x >= left && x <= right && y >= top && y <= bottom);
      if (grip) return { visual, grip };
    }
    return null;
  };
  let held = null, pointing = false;
  const spotOf = (event) => { const box = scene.canvas.getBoundingClientRect(); return [event.clientX - box.left, event.clientY - box.top]; };
  function tellHeld(phase, event) {
    const [x, y] = spotOf(event), ground = groundAt(x, y);
    held.visual.worker.postMessage({ type: "held", id: held.grip.id, at: { phase, x, y, lon: ground?.lon ?? null, lat: ground?.lat ?? null } });
  }
  function letGo(event) {
    if (!held) return;
    const still = Math.hypot(event.clientX - held.from[0], event.clientY - held.from[1]) < 5;
    held.visual.pressed = performance.now();
    if (!held.visual.over) { tellHeld("end", event); if (still && event.type === "pointerup") tellHeld("press", event); }
    held = null;
    scene.screenSpaceCameraController.enableInputs = true;
  }
  scene.canvas.addEventListener("pointerdown", (event) => {
    const found = event.button === 0 && visuals.size && gripAt(...spotOf(event));
    if (!found) return;
    event.preventDefault();
    event.stopImmediatePropagation(); // neither the globe nor what lies under the handle is meant
    held = { ...found, from: [event.clientX, event.clientY], told: 0 };
    scene.screenSpaceCameraController.enableInputs = false;
    tellHeld("start", event);
  }, true);
  addEventListener("pointermove", (event) => {
    if (held) {
      if (performance.now() - held.told > 25) { held.told = performance.now(); tellHeld("move", event); }
      return;
    }
    if (!visuals.size && !pointing) return;
    const over = event.target === scene.canvas && gripAt(...spotOf(event));
    if (over || pointing) { scene.canvas.style.cursor = over ? over.grip.cursor || "pointer" : ""; pointing = Boolean(over); }
  }, { passive: true });
  for (const ending of ["pointerup", "pointercancel"]) addEventListener(ending, letGo, true);

  let pressed = null, moved = 0;
  scene.canvas.addEventListener("pointerdown", (event) => { pressed = [event.clientX, event.clientY]; });
  scene.canvas.addEventListener("pointerup", (event) => { if (pressed && Math.hypot(event.clientX - pressed[0], event.clientY - pressed[1]) < 5) point("click", event); });
  scene.canvas.addEventListener("pointermove", (event) => { if (performance.now() - moved > 40) { moved = performance.now(); point("move", event); } }, { passive: true });

  /**
   * Run a piece of code as a visual. Resolves once the code has finished setting up, with what it drew; the visual then
   * goes on by itself until it is removed. Code that fails while setting up leaves nothing behind.
   */
  function run({ id, title, code, legend = [] }, { signal, instead = null } = {}) {
    if (typeof code !== "string" || !code.trim()) return Promise.reject(new Error("There is no code to run."));
    if (code.length > limits.code) return Promise.reject(new Error(`The code is too long. Keep it under ${limits.code.toLocaleString("en-US")} characters.`));
    const others = [...visuals.values()].filter((one) => !one.over && one.id !== instead);
    if (others.length >= limits.visuals) return Promise.reject(new Error(`${limits.visuals} visuals are running already. Remove or replace one: ${others.map((one) => one.id).join(", ")}.`));
    signal?.throwIfAborted();
    const canvas = Object.assign(document.createElement("canvas"), { className: "visual-canvas" });
    canvas.setAttribute("aria-hidden", "true"); // the list in the MCP card says in words what is drawn
    canvas.dataset.visual = id;
    document.body.append(canvas);
    const visual = { id, title: String(title || "Visual").slice(0, 120), code, legend, worker: makeWorker(url), canvas, inner: new AbortController(), things: new Map(), read: new Map(), picking: new Map(), measuring: new Map(), grips: [], pressed: -Infinity, kinds: {}, followed: new Map(), listening: new Set(),
      logs: [], calls: 0, serial: 0, started: performance.now(), heard: performance.now(), part: null, error: null, framing: false, drawing: false, reading: false, over: false,
      groups: legend.map(({ meaning, color, count = 1, rows: named = [] }) => ({ meaning: String(meaning), color, count, rows: named, image: swatch(color) })) };
    return new Promise((resolve, reject) => {
      let settled = false, first = 0;
      const settle = (done, value) => { if (settled) return; settled = true; clearTimeout(slow); clearTimeout(first); signal?.removeEventListener("abort", aborted); done(value); };
      const fail = (message) => {
        if (visual.over) return undefined;
        visual.error = message;
        if (!settled) { visuals.delete(id); stop(visual); covered(); return settle(reject, Object.assign(new Error(`${message}${visual.logs.length ? ` It had logged: ${visual.logs.slice(-5).join(" | ")}` : ""}`), { visual })); }
        // It was running: what it drew last would no longer be true, so it goes, and look_at_map says why.
        stop(visual);
        onChange({ removed: visual });
        return undefined;
      };
      visual.fail = fail;
      const aborted = () => { visuals.delete(id); stop(visual); covered(); settle(reject, signal.reason); };
      const slow = setTimeout(() => fail(`The code had not finished setting up after ${limits.start / 1000} seconds and was stopped.`), limits.start);
      signal?.addEventListener("abort", aborted, { once: true });
      const report = (value) => settle(resolve, { visual, value });
      let ticked = performance.now();
      visual.beat = setInterval(() => {
        // A hidden page's timers and workers may both sleep. And when the map itself was too busy to look (the globe
        // taking in a large picture on a slow computer), the worker's answers are still waiting to be read: not its silence.
        const now = performance.now(), late = now - ticked > 2000;
        ticked = now;
        if (document.hidden || late) { visual.heard = now; return; }
        // While the map reads the drawing back it waits for the graphics card, not for the app's code, so it gets longer.
        const quiet = visual.reading ? limits.start : limits.quiet;
        if (performance.now() - visual.heard > quiet) {
          fail(visual.reading ? `The browser did not finish showing the drawing for ${quiet / 1000} seconds and it was stopped. The computer's graphics are overloaded: draw less in each frame.`
            : `The code was busy for ${quiet / 1000} seconds without a pause and was stopped. Is there an endless loop?`);
          return;
        }
        visual.worker.postMessage({ type: "ping" });
      }, 1000);
      visual.worker.onerror = (event) => { event.preventDefault?.(); fail(event.message || "The code could not be started."); };
      visual.worker.onmessage = async ({ data }) => {
        if (visual.over) return;
        visual.heard = performance.now();
        visual.reading = data.type === "reading";
        if (data.type === "reading") return;
        if (data.type === "log") { if (visual.logs.length < limits.logs) visual.logs.push(data.text); }
        else if (data.type === "failed") fail(data.message);
        else if (data.type === "framing") {
          visual.framing = true;
          clearInterval(visual.clock);
          // Someone who asked for less motion gets the picture without the animation.
          if (data.fps && !calm()) visual.clock = setInterval(() => push(visual), 1000 / data.fps);
          push(visual);
        } else if (data.type === "redraw") push(visual);
        else if (data.type === "snapshot") { if (visual.shown) visual.shown(data.image); else data.image?.close(); }
        else if (data.type === "picked") { visual.picking.get(data.id)?.(data.found); visual.picking.delete(data.id); }
        else if (data.type === "paced") { visual.measuring.get(data.id)?.(data.ms); visual.measuring.delete(data.id); }
        else if (data.type === "measured") { visual.measuring.get(data.id)?.(data.found); visual.measuring.delete(data.id); }
        else if (data.type === "listening") visual.listening.add(data.what);
        else if (data.type === "drawn") {
          visual.drawing = false;
          if (data.part != null) visual.part = data.part;
          if (data.grips) { visual.grips = data.grips; covered(); }
          if (data.ask.length) { visual.worker.postMessage({ type: "heights", tiles, points: data.ask, heights: data.ask.map(([lon, lat]) => groundHeight(lon, lat) ?? null) }); visual.again = true; }
          if (visual.finished && data.part != null) report(visual.value);
          if (visual.again) { visual.again = false; push(visual); }
        } else if (data.type === "done") {
          visual.finished = true;
          visual.value = data.value;
          // Its first frame says whether anything can be seen. A hidden map draws none, so it is not waited for long.
          if (!visual.framing) { report(data.value); return; }
          first = setTimeout(() => report(data.value), limits.first);
          visual.part = null;
          push(visual, true);
        } else if (data.type === "call") {
          const reply = { type: "reply", id: data.id };
          try { reply.value = await answer(visual, data); } catch (error) { reply.error = error?.message ?? String(error); }
          if (!visual.over) visual.worker.postMessage(reply);
        }
      };
      visuals.set(id, visual);
      const own = canvas.transferControlToOffscreen();
      visual.worker.postMessage({ type: "run", code, canvas: own, view: viewNow() }, [own]);
    }).then((made) => { onChange({ added: made.visual }); return made; });
  }

  // --- Measuring ------------------------------------------------------------------------------------------

  let measures = 0;
  const frameOf = (visual, view) => ({ view, time: (performance.now() - visual.started) / 1000, tiles, gone: [...goneFrom(visual)] });
  const inkOf = (visual, view) => new Promise((resolve) => {
    if (!visual.framing) { resolve(null); return; }
    const late = setTimeout(() => { visual.shown = null; resolve(null); }, 2500);
    visual.shown = (image) => { clearTimeout(late); visual.shown = null; resolve(image); };
    visual.worker.postMessage({ type: "snapshot", ...frameOf(visual, view) });
  });

  /**
   * What drawings really show, without moving the person's map: how many things of each result are drawn, seen from all
   * around the Earth, which names found no room, how long a frame takes while the Earth turns, and whether the colors
   * stand out from the ground under them.
   */
  async function measure({ drawings, results }, { signal } = {}) {
    const named = (drawings ?? [...visuals.keys()]).map((id) => visuals.get(id)), asked = named.filter((one) => one && !one.over);
    // A drawing the map had to stop is not empty: it says why it stopped.
    const stopped = named.find((one) => one?.over && one.error);
    // One the person cleaned away while it was made is gone, not empty.
    if (!asked.length) return stopped ? { stopped: stopped.error, drawn: {}, labels: { asked: 0, hidden: [] } } : named.length && named.every((one) => !one) ? { removed: true, drawn: {}, labels: { asked: 0, hidden: [] } } : { blank: true, drawn: {}, labels: { asked: 0, hidden: [] } };
    for (let turn = 0; turn < 12 && asked.some((visual) => visual.drawing || visual.again); turn++) await new Promise((resolve) => setTimeout(resolve, 100));
    signal?.throwIfAborted();
    const view = viewNow(), projection = Cesium.Matrix4.toArray(viewer.camera.frustum.projectionMatrix), sides = around(view, projection), turns = document.hidden ? turning(view) : [];
    const told = await Promise.all(asked.map((visual) => new Promise((resolve) => {
      const id = ++measures, late = setTimeout(() => { visual.measuring.delete(id); resolve({ error: "It could not be measured in time." }); }, Math.min(limits.quiet - 1000, 7000));
      visual.measuring.set(id, (found) => { clearTimeout(late); resolve(found); });
      const frames = (views) => views.map((one) => frameOf(visual, one));
      visual.worker.postMessage({ type: "measure", id, now: frameOf(visual, view), around: frames(sides), turn: frames(turns), results });
    })));
    signal?.throwIfAborted();
    // One may have been stopped while it was measured, or beside others that still run: its reason is the news, not "empty".
    const halted = named.find((one) => one?.over && one.error);
    const all = together(told), solid = asked.flatMap((visual) => [...visual.things.values()]);
    const drawnAny = Object.values(all.drawn).some((one) => one.drawn);
    const run = document.hidden ? null : await twoSeconds(asked, solid, turning(view, 60), signal);
    const slowest = Math.max(run ? run.frame_ms : all.frame_ms, run?.globe_ms ?? 0, 1000 / 60);
    const seen = partInView(placesIn(asked.flatMap((visual) => [...visual.read.values()])), view);
    return { drawn: all.drawn, labels: all.labels, fps: Math.round(1000 / slowest), ...(seen == null ? {} : { in_view: +seen.toFixed(2) }), ...(all.error ? { error: all.error } : {}), ...(halted ? { stopped: halted.error } : {}),
      // A drawing that could not be measured in time, or was stopped, is not known to be empty.
      ...(!all.error && !halted && !solid.length && !all.part && !drawnAny ? { blank: true } : {}), ...(!solid.length && all.part === 0 && drawnAny ? { off_view: true } : {}),
      ...(document.hidden ? {} : await colorsOver(asked, view)) };
  }

  /**
   * Two seconds of the drawing as it really runs: at the pace of the screen, with its own movement going on, while the view
   * turns. The turn happens inside the drawings only and each is set right again within the same frame, so the person's map
   * stands still. Gives the slow frames (nine of ten were faster), in ms: `frame_ms` of the slowest drawing, `globe_ms` what
   * its 3D things add to the globe. A globe that is slow by itself is not the drawing's fault.
   */
  async function twoSeconds(asked, things, turns, signal) {
    const next = () => new Promise((resolve) => { const late = setTimeout(resolve, 250); requestAnimationFrame(() => { clearTimeout(late); resolve(); }); });
    const slow = (list) => { const sorted = [...list].sort((a, b) => a - b); return sorted[Math.floor(sorted.length * 0.9)] ?? 0; };
    const usual = (list) => { const sorted = [...list].sort((a, b) => a - b); return sorted[sorted.length >> 1] ?? 0; };
    const show = (on) => { for (const one of things) one.show = on; };
    const render = () => { const from = performance.now(); scene.requestRender(); scene.render(); scene.context._gl?.finish?.(); return performance.now() - from; };
    const times = new Map(asked.map((visual) => [visual, []])), whole = [], without = [], busy = new Set();
    if (things.length) render(); // whatever is new is made ready first, and that is not what a frame costs
    for (let at = 0, until = performance.now() + 2000; performance.now() < until && asked.some((visual) => !visual.over); at++) {
      await next();
      signal?.throwIfAborted();
      if (document.hidden) break;
      for (const visual of asked) {
        if (visual.over || busy.has(visual)) continue; // still at the last one, which its time will show
        busy.add(visual);
        const id = ++measures;
        visual.measuring.set(id, (ms) => { busy.delete(visual); if (Number.isFinite(ms)) times.get(visual).push(ms); });
        visual.worker.postMessage({ type: "pace", id, now: frameOf(visual, viewNow()), turned: frameOf(visual, turns[at % turns.length]) });
      }
      if (!things.length) continue;
      if (at % 4 === 3) { show(false); try { without.push(render()); } finally { show(true); } render(); } else whole.push(render());
    }
    scene.requestRender();
    const seen = [...times.values()].filter((list) => list.length);
    return { frame_ms: Math.max(0, ...seen.map(slow)), globe_ms: whole.length && without.length ? Math.max(0, slow(whole) - usual(without)) : 0 };
  }

  /** How far each color of the legends stands out from the map under the drawing, 1 to 21. */
  async function colorsOver(asked, view) {
    const sheet = () => Object.assign(document.createElement("canvas"), { width: 320, height: Math.max(1, Math.round((320 * view.height) / view.width)) });
    const inks = (await Promise.all(asked.map((visual) => inkOf(visual, view)))).filter(Boolean), map = sheet(), ink = sheet(), options = { willReadFrequently: true };
    const bytes = (canvas) => canvas.getContext("2d", options).getImageData(0, 0, canvas.width, canvas.height).data, things = asked.flatMap((visual) => [...visual.things.values()]).filter((one) => one.show);
    const look = () => { // a map at rest draws nothing unless asked, and its copy would be empty
      scene.requestRender();
      scene.render();
      map.getContext("2d", options).drawImage(scene.canvas, 0, 0, map.width, map.height);
      return bytes(map);
    };
    // The map once with its 3D things and once without: what differs is what they paint.
    const full = look();
    let ground = full;
    if (things.length) { for (const one of things) one.show = false; try { ground = look(); } finally { for (const one of things) one.show = true; scene.requestRender(); } }
    const solid = things.length ? changed(ground, full) : null;
    if (solid) { const sheet = ink.getContext("2d", options); sheet.putImageData(new ImageData(solid, ink.width, ink.height), 0, 0); }
    for (const image of inks) { ink.getContext("2d", options).drawImage(image, 0, 0, ink.width, ink.height); image.close(); }
    const painted = inks.length || solid ? bytes(ink) : null, below = under(ground, painted), dark = solid ? darkPart(solid) : null, out = [];
    for (const { color } of asked.flatMap((visual) => visual.legend)) {
      const paint = color && Cesium.Color.fromCssColorString(String(color));
      const bytes = paint?.toBytes().slice(0, 3);
      if (bytes) out.push({ color: String(color).slice(0, 40), ratio: Math.round(contrast(bytes, below) * 10) / 10, apart: Math.round(apart(bytes, below) * 100) / 100 });
    }
    const whole = painted && standsOut(ground, painted);
    return { contrast: out.slice(0, 24), ...(whole ? { painted: Math.round(whole * 10) / 10 } : {}), ...(dark != null ? { black: +dark.toFixed(2) } : {}) };
  }

  /**
   * The map as the person sees it, with every visual, as a JPEG. The app that wrote a visual cannot look at the screen, and
   * without this it cannot know that labels collide or that nothing stands out. Panels are plain plates: what is in them
   * is not needed.
   */
  async function picture({ width: most = 1280, signal } = {}) {
    if (document.hidden) throw new Error("The map's tab is in the background, so there is nothing to see. The person has to bring it to the front.");
    const running = () => [...visuals.values()].filter((visual) => visual.framing && !visual.over);
    for (let turn = 0; turn < 20 && (!scene.globe.tilesLoaded || running().some((visual) => visual.drawing || visual.again)); turn++) { signal?.throwIfAborted(); await new Promise((resolve) => setTimeout(resolve, 150)); }
    signal?.throwIfAborted();
    const view = viewNow(), scale = Math.min(1, most / view.width), sheet = Object.assign(document.createElement("canvas"), { width: Math.round(view.width * scale), height: Math.round(view.height * scale) }), ink = sheet.getContext("2d");
    const layers = await Promise.all(running().map((visual) => inkOf(visual, view)));
    scene.requestRender();
    scene.render(); // its drawing buffer is empty again after this task, so it is copied at once
    ink.drawImage(scene.canvas, 0, 0, sheet.width, sheet.height);
    for (const image of layers) if (image) { ink.drawImage(image, 0, 0, sheet.width, sheet.height); image.close(); }
    ink.scale(scale, scale);
    ink.textAlign = "center"; ink.textBaseline = "middle"; ink.lineJoin = "round"; ink.lineWidth = 3; ink.strokeStyle = "rgba(0,0,0,.7)"; ink.fillStyle = "#fff"; ink.font = "600 12px system-ui, sans-serif";
    for (const { name, box: [left, top, right, bottom] } of view.names) { ink.strokeText(name, (left + right) / 2, (top + bottom) / 2, right - left); ink.fillText(name, (left + right) / 2, (top + bottom) / 2, right - left); }
    ink.fillStyle = "rgba(20,22,26,.86)";
    for (const [left, top, right, bottom] of view.panels) { ink.beginPath(); ink.roundRect(left, top, right - left, bottom - top, 12); ink.fill(); }
    const blob = await new Promise((resolve) => sheet.toBlob(resolve, "image/jpeg", 0.82));
    if (!blob) throw new Error("The browser could not make a picture of the map.");
    return { blob, width: sheet.width, height: sheet.height };
  }

  const swatch = (color) => {
    if (!color || !CSS.supports("color", color)) return null;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><rect x="2" y="2" width="14" height="14" rx="4" fill="${color.replace(/[<>"&]/g, "")}" stroke="#fff"/></svg>`)}`;
  };

  function remove(id) {
    const visual = visuals.get(id);
    if (!visual) return false;
    visuals.delete(id);
    stop(visual);
    covered();
    onChange({ removed: visual });
    return true;
  }

  return {
    run, remove, picture, pick, measure,
    /** The row whose card is open, so a visual can make it stand out. */
    select(card) { if (selected === card) return; selected = card; for (const visual of visuals.values()) push(visual); },
    has: (id) => visuals.has(id),
    get: (id) => visuals.get(id) ?? null,
    /** Where the things a drawing was made from are, as [lon, lat], for a flight to it. Shapes and lines count to their ends. */
    places: (id) => placesIn([...(visuals.get(id)?.read.values() ?? [])]),
    /** Run one again that was taken off, for undo. */
    restore: (visual) => (visuals.has(visual.id) ? false : run(visual)),
    list: () => [...visuals.values()].map(({ id, title, error, part, kinds }) => ({ id, title, made_with: "run_code", ...(error ? { stopped: error } : { ...(part != null ? { canvas_covered: part && part < 0.001 ? "less than 0.1%" : `${+(part * 100).toFixed(1)}%` } : {}), ...(Object.keys(kinds).length ? { on_globe: { ...kinds } } : {}) }) })),
    clear() { const all = [...visuals.keys()]; all.forEach(remove); return all.length; },
    get size() { return visuals.size; },
  };
}
