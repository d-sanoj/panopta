// Fixed and drifting things near the camera as 3D models: wind turbines, power stations, dams, data centres, dishes,
// buoys, ocean gliders, icebergs, shipwrecks, weather balloons, gliders, rockets waiting on their pads, and in the
// street chargers, fuel stations, masts, cameras, bikes and measuring stations. Sizes come from the layer's own data
// where it has them.
//
// Every one is an illustration of its kind, not a survey of that very plant or dam, so where the real buildings
// are drawn the model gives way to them up close. The turbine and the solar field are built here in code, because
// thin blades that turn and hundreds of equal panels come out sharper that way; the others are files in
// static/models/sites/ (credits in static/models/CREDITS.md).

import { box, cylinder, modelUrl, shape } from "./boxmodels.js";
import { Cesium } from "./scene.js";
import { createModelPool } from "./fleet.js";
import { steadyLight } from "./modellight.js";
import { markModel } from "./seamarks.js";

const FILES = new URL("../models/", import.meta.url).href;
const DAY = 86400e3;
const LAUNCH_DAYS = 45; // a rocket stands on its pad this long before its launch
const NAUTICAL_MILE = 1852;
const ICE_ABOVE_SEA = 45; // metres of a big tabular iceberg that stand out of the water

const number = (value) => (value === null || value === undefined || value === "" ? NaN : Number(value));
const between = (low, value, high) => Math.min(high, Math.max(low, value));

// --- Shapes built in code (x forward, y left, z up, metres) ---------------------------------------

/** A closed skin over `rings` (each the same number of points), with smooth shading. */
export function loft(rings) {
  const sides = rings[0].length, positions = rings.flat(2), normals = new Array(positions.length).fill(0), indices = [];
  for (let r = 0; r + 1 < rings.length; r++) for (let i = 0; i < sides; i++) {
    const a = r * sides + i, b = r * sides + (i + 1) % sides, c = a + sides, d = b + sides;
    indices.push(a, b, d, a, d, c);
  }
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.slice(i, i + 3).map((n) => n * 3), P = positions;
    const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    for (const at of [a, b, c]) for (let k = 0; k < 3; k++) normals[at + k] += n[k];
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    for (let k = 0; k < 3; k++) normals[i + k] /= length;
  }
  return { positions, normals, indices };
}

const circle = (radius, z, sides = 24) => Array.from({ length: sides }, (_, i) => {
  const a = (i / sides) * 2 * Math.PI;
  return [radius * Math.cos(a), radius * Math.sin(a), z];
});

/** The same shape turned about the x axis by `angle` (radians) and moved by `at`. */
function turned({ positions, normals, indices }, angle, at = [0, 0, 0]) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const turn = (list, move) => { const out = []; for (let i = 0; i < list.length; i += 3) out.push(list[i] + move[0], list[i + 1] * c - list[i + 2] * s + move[1], list[i + 1] * s + list[i + 2] * c + move[2]); return out; };
  return { positions: turn(positions, at), normals: turn(normals, [0, 0, 0]), indices };
}

export const HUB = 100, ROTOR = 120; // the size the turbine is built at; each one is stretched to its own
const WHITE = "#eef1f3", STEEL = "#c3c9ce";
// Radius along the blade, its chord, thickness and twist (radians): round at the root, thin at the tip.
const BLADE = [[1.4, 2.2, 2.2, 0], [4, 2.4, 2.1, 0.1], [12, 4.3, 1.1, 0.24], [24, 3.3, 0.7, 0.14], [40, 2.2, 0.42, 0.07], [54, 1.3, 0.24, 0.03], [59, 0.7, 0.13, 0], [60, 0.08, 0.05, 0]];

/** The turbine: a tower one metre tall (stretched to the hub height), its nacelle, and the rotor, each moving on its own. */
export function turbineParts() {
  const blade = loft(BLADE.map(([radius, chord, thick, twist]) => Array.from({ length: 10 }, (_, i) => {
    const a = (i / 10) * 2 * Math.PI, y = (chord / 2) * Math.cos(a) - (radius > 5 ? chord * 0.18 : 0), x = (thick / 2) * Math.sin(a);
    return [x * Math.cos(twist) - y * Math.sin(twist), x * Math.sin(twist) + y * Math.cos(twist), radius];
  }).reverse())); // counter-clockwise, so that its faces point out
  const nacelle = loft([[-9.05, 0.02, 0.02], [-9, 1.3, 1.4], [-8.4, 1.8, 1.9], [2.6, 2.0, 2.1], [3.6, 1.6, 1.6], [3.7, 0.02, 0.02]].map(([x, wide, high]) => Array.from({ length: 16 }, (_, i) => {
    const a = (i / 16) * 2 * Math.PI, round = (value) => Math.sign(value) * Math.abs(value) ** 0.45;
    return [x, wide * round(Math.cos(a)), 0.4 + high * round(Math.sin(a))]; // a rounded box
  })));
  const nose = loft([[-1.7, 1.75], [0.4, 1.7], [1.5, 1.2], [2.1, 0.5], [2.2, 0.02]].map(([x, radius]) => circle(radius, 0, 16).map(([y, z]) => [x, y, z])));
  return [
    shape(loft([circle(2.6, 0), circle(2.2, 0.5), circle(1.6, 1)]), WHITE, { rough: 0.55, node: 0 }),
    shape(nacelle, WHITE, { rough: 0.5, node: 1 }),
    box([3.4, 2.2, 0.5], [-5.5, 0, 2.5], STEEL, { node: 1 }), // the cooler on its back
    cylinder(0.25, 0.7, [-6, 0, 3.1], "#d92626", "z", 8, { node: 1, emissive: 0.7 }),
    shape(nose, WHITE, { rough: 0.5, node: 2 }),
    ...[0, 1, 2].map((i) => shape(turned(blade, (i * 2 * Math.PI) / 3), WHITE, { rough: 0.45, node: 2 })),
  ];
}
const TURBINE_NODES = [
  { name: "tower", scale: [1, 1, HUB] }, { name: "nacelle", translation: [0, 0, HUB] }, { name: "rotor", translation: [5.4, 0, HUB] },
];

export const FIELDS = { small: 110, medium: 220, large: 360 }; // metres on a side

/** A solar field `side` metres square: rows of tables along x, leaning towards -y. */
export function solarParts(side) {
  const lean = (25 * Math.PI) / 180, table = 21, gap = 1.2, pitch = 7.5, parts = [];
  const across = Math.floor(side / (table + gap)), rows = Math.floor(side / pitch);
  const slab = (width, depth, thick) => loft([[-thick / 2], [thick / 2]].map(([z]) => [[-width / 2, -depth / 2, z], [width / 2, -depth / 2, z], [width / 2, depth / 2, z], [-width / 2, depth / 2, z]]));
  const lid = (width, depth, z, face = 1) => ({ positions: [-width / 2, -depth / 2, z, width / 2, -depth / 2, z, width / 2, depth / 2, z, -width / 2, depth / 2, z],
    normals: [0, 0, face, 0, 0, face, 0, 0, face, 0, 0, face], indices: face > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2] });
  const frame = [slab(table, 4, 0.12), lid(table, 4, 0.06), lid(table, 4, -0.06, -1)], glass = [-1.02, 1.02].flatMap((y) => Array.from({ length: 5 }, (_, i) => turned(lid(table / 5 - 0.18, 1.86, 0.09), 0, [(i - 2) * (table / 5), y, 0])));
  for (let row = 0; row < rows; row++) for (let column = 0; column < across; column++) {
    const at = [(column - (across - 1) / 2) * (table + gap), (row - (rows - 1) / 2) * pitch, 1.9];
    for (const side of frame) parts.push(shape(turned(side, lean, at), "#aeb6bd", { metal: 0.5, rough: 0.5 }));
    for (const pane of glass) parts.push(shape(turned(pane, lean, at), "#16305f", { metal: 0.35, rough: 0.22 }));
    for (const x of [-7, 7]) parts.push(box([0.2, 0.2, 1.9], [at[0] + x, at[1], 0.95], "#8b9299"));
  }
  parts.push(box([6, 3, 2.8], [side / 2 + 6, 0, 1.4], "#d9dde0"), box([2, 2.4, 2.2], [side / 2 + 6, 5, 1.1], "#7f8a83"));
  return parts;
}

// --- Which model, and how large --------------------------------------------------------------------

const Y_UP = { upAxis: "Y", forwardAxis: "X" }, NOSE_Z = { upAxis: "Y", forwardAxis: "Z" }, Z_UP = { upAxis: "Z", forwardAxis: "X" };
const file = (kind, folder = "sites") => ({ kind, url: `${FILES}${folder}/${kind}.glb`, file: `${folder}/${kind}`, axes: Y_UP });
/** How far away a thing `metres` across is worth its model: far enough to see it arrive, not when it is a speck. */
const reach = (metres) => between(9000, metres * 75, 45000);
const small = (kind, more) => ({ ...file(kind), range: 9000, pixels: 56, ...more }); // a few metres: held at a readable size
// What stands in a street or a field, one beside the other: only from close by, so that far off the icons stay as they are.
const STREET = 900, FIELD = 2500;
const street = (kind, more) => ({ ...file(kind), range: STREET, pixels: 34, ...more });
const field = (kind, more) => ({ ...file(kind), range: FIELD, pixels: 44, ...more });
/** A bearing from north, in degrees, as the turn of a model whose nose is east at 0. */
const bearing = (degrees) => (Number.isFinite(degrees) ? ((degrees - 90) * Math.PI) / 180 : 0);

// The kinds of the Open Glider Network, which stand first in a title, before the registration, and the model of each.
const SOARING = [[/^Glider/, "glider"], [/^Paraglider|^Parachute/, "paraglider"], [/^Hang glider/, "hang-glider"], [/^Tow plane/, "piper-super-cub"],
  [/^Drop plane/, "cessna-208"], [/^Helicopter/, "generic-helicopter", "helicopters"], [/^Powered aircraft/, "cessna-172"], [/^Jet/, "citationjet-cj4"],
  [/^Balloon/, "hot-air-balloon"], [/^Airship/, "blimp"], [/^Drone/, "small-drone"]];

// Rockets with a model of their own, by the name of the launch vehicle.
const ROCKETS = [[/^Falcon Heavy/, "falcon-heavy"], [/^Falcon 9/, "falcon-9"], [/^Starship/, "starship"], [/^Electron|^HASTE/, "electron"], [/^New Glenn/, "new-glenn"],
  [/^Vulcan/, "vulcan"], [/^SLS\b|^Space Launch System/, "sls"], [/^Ariane 6/, "ariane-6"], [/^Soyuz/, "soyuz"], [/^Long March 5(?!\d)/, "long-march-5"],
  [/^H3\b/, "h3"], [/^LVM-?3|^Launch Vehicle Mark|^GSLV Mk ?(III|3)/, "lvm3"], [/^PSLV/, "pslv"]];

const CAMERAS = ["alertca-cameras", "alpr", "austin-cameras", "calgary-cameras", "caltrans-cameras", "catalonia-cameras", "delaware-cameras",
  "drivebc-cameras", "estonia-road-cameras", "finland-cameras", "fl511-cameras", "geonet-volcano-cameras", "hong-kong-cameras", "houston-cameras",
  "iceland-cameras", "king-county-cameras", "london-cameras", "maryland-cameras", "norway-cameras", "nps-webcams", "nsw-cameras", "nyc-cameras",
  "nz-cameras", "polar-cameras", "queensland-cameras", "singapore-cameras", "spain-cameras", "texas-cameras", "toronto-cameras", "usgs-cameras",
  "volcano-cameras", "washington-cameras", "windy-webcams", "world-cameras"];
const CRATER = 10000; // kg: the falls that left craters are all among the pieces heavier than this

// Layers whose every point is the same thing: what it is, and from how far it is worth its model.
const PLAIN = new Map([
  ...CAMERAS.map((id) => [id, (p) => street("camera-pole", { heading: bearing(number(p["Heading (°)"] ?? p.Direction)) })]),
  ["ev-chargers", () => street("ev-charger")], ["france-fuel", () => street("fuel-station")], ["bikeshare", () => street("shared-bike")],
  ["scooters", (p) => street(/bicycle|bike/i.test(p.Type ?? "") ? "shared-bike" : "shared-scooter")],
  ["cell-towers", () => field("cell-tower")], ["satnogs", () => field("ground-station-dish")], ["sky-cameras", () => field("observatory-dome")],
  ...["weather-stations", "climate-stations", "metar"].map((id) => [id, () => field("weather-station")]),
  ...["air-quality", "air-sensors", "purpleair"].map((id) => [id, () => street("air-quality-sensor")]),
  ["earthscope-seismic-stations", () => field("seismic-station")],
  ...["tides", "global-tide-gauges"].map((id) => [id, () => field("tide-gauge")]),
  ...["river-gauges", "german-rivers", "canada-river-gauges", "river-forecasts"].map((id) => [id, () => field("river-gauge")]),
  ["ports", () => ({ ...file("port-crane"), range: 9000 })],
  ["gdp-ocean-drifters", () => small("ocean-drifter-buoy", { afloat: true })], ["whale-buoys", (p) => small(/^glider$/i.test(p.Platform ?? "") ? "sea-glider" : "whale-listening-buoy", { afloat: true })],
]);

function turbine(hub, rotor) {
  return { kind: "wind-turbine", url: () => modelUrl("wind-turbine", turbineParts, TURBINE_NODES), axes: Z_UP, hub, rotor, range: 14000, heading: Math.PI };
}

function plant(p, lat) {
  const fuel = String(p.Fuel ?? ""), megawatts = number(p["Capacity (MW)"]), size = megawatts > 0 ? megawatts : 50;
  const grown = (kind, metres, typical, low, high) => {
    const scale = between(low, Math.cbrt(size / typical), high);
    return { ...file(kind), scale, range: reach(metres * scale), yields: metres * scale };
  };
  if (fuel === "Nuclear") return grown("nuclear-plant", 600, 1500, 0.7, 1.3);
  if (/^(Gas|Coal|Oil|Biomass|Waste|Geothermal|Cogeneration|Petcoke)$/.test(fuel)) return grown("thermal-plant", 420, 600, 0.3, 1.3);
  if (fuel === "Hydro") return grown("dam", 300, 300, 0.25, 2.5);
  if (fuel === "Wind") return turbine(HUB, ROTOR);
  if (fuel === "Solar") {
    const field = size < 5 ? "small" : size < 40 ? "medium" : "large";
    // Panels look to the equator.
    return { kind: `solar-${field}`, url: () => modelUrl(`solar-${field}`, () => solarParts(FIELDS[field])), axes: Z_UP, range: reach(FIELDS[field]), heading: lat < 0 ? Math.PI : 0 };
  }
  if (/^Storage$/.test(fuel)) return { ...file("battery-storage"), scale: between(1, Math.cbrt(size / 10), 3), range: FIELD, pixels: 34 };
  return null; // waves and "other" keep their icon: no honest picture of them
}

/**
 * The model of one thing on a layer, or null when it keeps its icon: { kind, url, axes, range (m from the camera),
 * scale or stretch [x, y, z], heading and roll (radians), lift (m), afloat, inland (may float above sea level), flies, pixels (least size on screen), real (that very type of thing), yields (m across,
 * when real buildings may stand there), hub and rotor (m) }. `now` is the time in ms.
 */
export function siteModel(layerId, p = {}, lat = 0, now = Date.now()) {
  const plain = PLAIN.get(layerId);
  if (plain) return plain(p);
  switch (layerId) {
    case "wind-turbines": {
      const hub = number(p["Hub height (m)"]), rotor = number(p["Rotor diameter (m)"]);
      if (!(hub > 5) || hub > 300) return null;
      return turbine(hub, rotor > 3 && rotor < 2 * hub ? rotor : hub * 1.1);
    }
    case "power-plants": return plant(p, lat);
    case "dams": {
      const height = number(p["Height (m)"]), scale = between(0.06, (height > 0 ? height : 25) / 102, 3);
      return { ...file("dam"), scale, range: reach(300 * scale), yields: 300 * scale };
    }
    case "datacenters": return { ...file("datacenter"), scale: 0.45, range: 9000, yields: 117 };
    case "deep-space-network": return { ...file("dsn-70m", "space"), range: 30000, real: true };
    case "buoys": return small("weather-buoy", { afloat: true });
    // A harbour is full of them, on lakes and rivers high above the sea as well.
    case "navigation-marks": {
      const kind = markModel(p._mark);
      return kind && { ...file(kind, "fleet/buoys"), axes: NOSE_Z, afloat: true, inland: true, range: FIELD, pixels: 40 };
    }
    case "ocean-gliders": return small("sea-glider", { afloat: true });
    case "argo-floats": return small("argo-float", { afloat: true });
    case "icebergs": {
      const length = number(p["Length (nmi)"]) * NAUTICAL_MILE, width = number(p["Width (nmi)"]) * NAUTICAL_MILE;
      if (!(length > 0) || !(width > 0)) return null;
      return { ...file("iceberg"), afloat: true, stretch: [length / 1000, width / 977.5, ICE_ABOVE_SEA / 750.8], range: Math.max(40000, length * 5) };
    }
    // Listing and half under, as a wreck shows on the surface of the map; the depth is in its card.
    case "shipwrecks": case "wikidata-wrecks": return { ...file("shipwreck"), afloat: true, range: 9000, pixels: 40, lift: -11, roll: 0.24 };
    case "osm-power-network": return /substation/i.test(p.title ?? "") ? field("substation") : null;
    case "meteorites": return number(p["Mass (kg)"]) >= CRATER ? { ...file("meteorite-crater"), range: FIELD, pixels: 44 } : null;
    case "close-approaches": return file("asteroid"); // for its card: on the map its path is drawn
    case "gliders": {
      const [, kind, folder = "aircraft"] = SOARING.find(([pattern]) => pattern.test(p.title ?? "")) ?? [];
      return kind ? { ...file(kind, `fleet/${folder}`), axes: NOSE_Z, range: 20000, pixels: 56, flies: true, heading: bearing(number(p["Track (°)"])) } : null;
    }
    case "sondes": return small("weather-balloon", { range: 20000, pixels: 64, lift: 12, flies: true });
    case "launches": {
      const wait = Date.parse(p["Launch time (UTC)"]) - now;
      if (!(wait > -3600e3 && wait < LAUNCH_DAYS * DAY) || /success|failure/i.test(p.Status ?? "")) return null;
      const own = ROCKETS.find(([pattern]) => pattern.test(p.Rocket ?? ""))?.[1];
      return { ...(own ? { ...file(own, "sites/rockets"), real: true } : file("launch-rocket")), range: 20000, pixels: 48 };
    }
    default: return null;
  }
}

/** The layers whose points stand on the map as models. */
export const SITE_LAYERS = new Set([...PLAIN.keys(), "osm-power-network", "meteorites", "gliders", "wind-turbines", "power-plants", "dams", "datacenters", "deep-space-network", "buoys", "navigation-marks", "ocean-gliders",
  "argo-floats", "icebergs", "shipwrecks", "wikidata-wrecks", "sondes", "launches"]);

/** What Cesium needs to load a model of `spec`. */
export function loading(spec) {
  return { url: typeof spec.url === "function" ? spec.url() : spec.url, upAxis: Cesium.Axis[spec.axes.upAxis], forwardAxis: Cesium.Axis[spec.axes.forwardAxis],
    minimumPixelSize: spec.pixels ?? 0, maximumScale: 600, showCreditsOnScreen: true };
}

// --- On the map -------------------------------------------------------------------------------------

const SPIN_RANGE = 6000; // turbines turn when the camera is this close
const TIP_SPEED = 70; // metres a second at the blade tips, about what large turbines keep to

/** `realBuildings` tells whether the map draws the true buildings here (see `yields`). */
export function createSiteModels(earth, layers, { realBuildings = () => false } = {}) {
  const { scene } = earth;
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const matrix = new Cesium.Matrix4(), turn = new Cesium.Matrix3(), at = new Cesium.Cartesian3(), size = new Cesium.Cartesian3();

  // Stretch the tower to the hub's height and put the nacelle and the rotor on top of it.
  function poseTurbine({ model, spec }, angle) {
    const k = spec.rotor / ROTOR, set = (name, x, z, rotation, sx, sz) => {
      const node = model.getNode(name);
      if (node) node.matrix = Cesium.Matrix4.fromTranslationQuaternionRotationScale(Cesium.Cartesian3.fromElements(x, 0, z, at),
        Cesium.Quaternion.fromRotationMatrix(rotation), Cesium.Cartesian3.fromElements(sx, sx, sz, size), matrix);
    };
    if (angle === undefined) {
      set("tower", 0, 0, Cesium.Matrix3.IDENTITY, k, spec.hub);
      set("nacelle", 0, spec.hub, Cesium.Matrix3.IDENTITY, k, k);
    }
    set("rotor", 5.4 * k, spec.hub, Cesium.Matrix3.fromRotationX(angle ?? 0.35, turn), k, k);
  }

  const pool = createModelPool(earth, layers, {
    name: "site", layerIds: SITE_LAYERS, range: 160000, max: earth.budget?.siteModels ?? 24, maxHeight: 200000,
    // Where a layer shows averages, a lone point is a disc of its own.
    collections: (st) => [layers.iconsOf(st.layer.id), st.agg?.current],
    // Thousands of street things lie within the far range: skip them before anything is worked out about them.
    within: (id) => PLAIN.get(id)?.({}).range ?? Infinity,
    // Launches from one pad share its rocket.
    keyOf: (p, feature, id) => `${id === "launches" ? "" : p.title}@${feature.geometry.coordinates.slice(0, 2)}`,
    resolve(p, key, feature, id) {
      const spec = siteModel(id, p, feature.geometry.coordinates[1]);
      return spec && { fleet: null, kind: spec.kind, spec, range: spec.range, url: spec.url, load: () => ({ ...loading(spec), ...(spec.flies ? steadyLight() : {}) }) };
    },
    place(p, lon, lat, { spec, billboard }) {
      let base = scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
      // The sea lies within about 110 m of the ellipsoid; deeper than that is rough terrain still loading.
      if (!Number.isFinite(base) || (spec.afloat && (base < -110 || (base > 110 && !spec.inland)))) base = 0;
      // A balloon is drawn at its altitude when the layer puts its mark there.
      if (spec.flies) base = Math.max(base, Cesium.Cartographic.fromCartesian(billboard.position)?.height ?? base);
      return { height: base + (spec.lift ?? 0), heading: spec.heading ?? 0, roll: spec.roll ?? 0, scale: spec.scale ?? 1, stretch: spec.stretch };
    },
    // Close to the true buildings the illustration steps aside.
    near: ({ spec }) => (spec.yields && realBuildings() ? Math.max(1200, spec.yields * 3) : 0),
    settled(slots) {
      const turning = !still.matches && slots.some((slot) => slot.key && slot.spec?.rotor && slot.distance < SPIN_RANGE);
      if (turning) earth.governor.hold("turbines", 24); else earth.governor.release("turbines");
    },
  });

  scene.preRender.addEventListener(() => {
    const seconds = performance.now() / 1000;
    for (const slot of pool.slots) {
      if (!slot.key || !slot.spec?.rotor || !slot.model.ready) continue;
      if (slot.posed !== slot.spec) { poseTurbine(slot); slot.posed = slot.spec; }
      // Each starts at its own angle, so a wind farm does not turn in step.
      if (!still.matches && slot.distance < SPIN_RANGE) poseTurbine(slot, seconds * (TIP_SPEED / (slot.spec.rotor / 2)) + (slot.phase ??= Math.random() * 6.3));
    }
  });
  return pool;
}
