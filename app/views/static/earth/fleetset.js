// Which life-size 3D model stands for a vehicle, and at what size. Two files say it all: catalog.json has the
// models (file, name, built size) and types.json which types, categories and sizes each one stands for.
// Everything here is a lookup: the tables are turned round once when the files arrive, and each answer is built once per size.

const FOLDER = "/static/models/fleet/";
const PATIENCE = 15000; // ms for each file
const RETRY_AFTER = 60000; // ms: many callers ask again on every look round, and must not hammer a server that is down

const LONGEST_SHIP = 460; // m: the Seawise Giant, the longest ever built, measured 458
const WIDEST_SHIP = 75; // m: wider than nearly every hull afloat, so more is a placeholder or a typing error
const MOST_SPECS = 4000; // reported ship lengths are free numbers, so the memory of answers needs an end

// The models' nose is on the glTF's +Z, which Cesium turns to its own +X: east at heading 0. Headings count from north.
const FROM_NORTH = -Math.PI / 2;

let set = null;
let loading = null;
let failedAt = -Infinity;
let specs = new Map(); // model → wanted length → spec
let specCount = 0;

const row = (table, key) => (table && key != null && Object.hasOwn(table, key) ? table[key] : undefined);
const code = (value) => String(value ?? "").trim().toUpperCase();

async function readTable(name) {
  const reply = await fetch(FOLDER + name, { signal: AbortSignal.timeout(PATIENCE) });
  if (!reply.ok) throw new Error(`${name} answered ${reply.status}`);
  const table = await reply.json();
  if (!table || typeof table !== "object" || Array.isArray(table)) throw new Error(`${name} is not a table`);
  return table;
}

const words = (text) => String(text ?? "").split(" ").filter(Boolean);

/** Type code → [model, real length or 0 where the model has it], from the codes in each model's row: B738 B737:33.6. */
function compileAircraft(models) {
  const byCode = new Map();
  for (const [model, codes] of Object.entries(models ?? {})) for (const entry of words(codes)) {
    const [type, length] = entry.split(":");
    byCode.set(type, [model, Number(length) || 0]);
  }
  return byCode;
}

/** GTFS route type → model, and mode name → model. Route types are written "3 700 703-705". */
function compileTransit(models) {
  const routes = new Map(), modes = new Map();
  for (const [model, is] of Object.entries(models ?? {})) {
    for (const span of words(is.routes)) {
      const [first, last = first] = span.split("-").map(Number);
      for (let at = first; at <= last; at++) routes.set(at, model);
    }
    for (const mode of words(is.modes)) modes.set(mode, model);
  }
  return { routes, modes };
}

/** The vessel groups by AIS code 0..99, each choice with its name pattern compiled. */
function compileVessels(groups) {
  const byCode = Array.from({ length: 100 }, () => []);
  for (const { codes: [first, last], usual = 0, choose } of groups ?? []) {
    const rules = [];
    for (const rule of choose ?? []) {
      let name = null;
      // A choice whose pattern cannot be read is left out: without its condition it would take every ship.
      if (rule.named) {
        try { name = new RegExp(rule.named, "i"); }
        catch { console.warn("fleet models: unreadable name rule", rule.named); continue; }
      }
      rules.push({ model: rule.model, name, least: rule.from ?? 0, most: rule.to ?? Infinity, slim: rule.slim ?? Infinity });
    }
    for (let at = Math.max(0, first); at <= Math.min(99, last); at++) byCode[at].push({ usual, rules });
  }
  return byCode;
}

/** Loads the model list and the type tables once. Resolves to the set, or null when they cannot be had for now. */
export function loadFleetSet() {
  if (set) return Promise.resolve(set);
  if (loading) return loading;
  if (performance.now() - failedAt < RETRY_AFTER) return Promise.resolve(null);
  loading = Promise.all([readTable("catalog.json"), readTable("types.json")]).then(([catalog, types]) => {
    specs = new Map();
    specCount = 0;
    const { about, ...transit } = types.transit ?? {}; // what the table says about itself is for people
    set = { catalog, types, aircraft: compileAircraft(types.aircraft), vessels: compileVessels(types.vessels), transit: compileTransit(transit),
      ground: (types.ground ?? []).map(({ model, callsigns }) => ({ model, callsigns: words(callsigns) })) };
    return set;
  }).catch((error) => {
    failedAt = performance.now();
    console.warn("The 3D model set could not load; simple shapes stand in.", error);
    return null;
  }).finally(() => { loading = null; });
  return loading;
}

/** The loaded set, or null. */
export const fleetSet = () => set;

/** A catalog model at a wanted length in metres; without one, as it was built. Null for a model that is not there. */
function specFor(model, wanted) {
  const length = wanted > 0 ? wanted : 0;
  let sizes = specs.get(model);
  const known = sizes?.get(length);
  if (known) return known;
  const entry = row(set.catalog, model);
  if (!entry) return null;
  const sized = length > 0 && entry.length > 0, scale = sized ? length / entry.length : 1;
  const spec = {
    model, label: entry.label, url: FOLDER + entry.file, category: entry.file.split("/")[0], scale, length: sized ? length : entry.length ?? 0,
    elevation: row(set.types.raised, model) ?? 0, headingOffset: FROM_NORTH, key: `${model}@${scale.toFixed(3)}`,
  };
  if (specCount >= MOST_SPECS) { specs = new Map(); specCount = 0; sizes = undefined; }
  if (!sizes) specs.set(model, sizes = new Map());
  sizes.set(length, spec);
  specCount++;
  return spec;
}

// --- Aircraft ------------------------------------------------------------------------------------

// Categories that name the thing itself: gliders, balloons, ultralights, drones, helicopters and what drives on the ground.
// They say more than a class guessed from them ("light" for a glider). A1 to A6 are only weights.
const TELLING = /^(A7|[BC][1-7])$/;

/**
 * The model for an aircraft from its ICAO type, ADS-B emitter category, callsign and rough shape class. `version` is the
 * model of that very aircraft, where the server knows which jet of a shared type code it is (jet_versions.py).
 */
export function aircraftSpec(type, category, callsign, kind, version) {
  if (!set) return null;
  const { types } = set, icao = code(type);
  // Airport vehicles all share one type; what they are is in the callsign ("FIRE12").
  if (icao === "ZVEH") {
    const sign = code(callsign), known = set.ground.find(({ callsigns }) => callsigns.some((start) => sign.startsWith(start)));
    if (known) return specFor(known.model);
  }
  if (version) { const own = specFor(version); if (own?.category === "aircraft") return own; }
  const exact = set.aircraft.get(icao), sent = code(category), byCategory = row(types.categories, sent);
  return (exact && specFor(...exact)) ?? specFor((TELLING.test(sent) ? byCategory : null) ?? row(types.classes, kind) ?? byCategory)
    ?? specFor(types.otherwise.aircraft);
}

// --- Vessels -------------------------------------------------------------------------------------

// Label patterns to a code of the ship and cargo type table in ITU-R M.1371. The first that fits wins, so the narrow
// ones stand before the wide ones: "high-speed ferry" before "ferry", "port tender" before "cargo".
const SHIP_LABELS = [
  [/wing.?in.?ground|\bwig\b/, 20], [/rescue|\bsar\b|lifeboat/, 51], [/law enforce|police|coast ?guard|customs|border/, 55],
  [/pilot/, 50], [/pollution|spill/, 54], [/medical|hospital|ambulance/, 58], [/\btender\b/, 53], [/\btug(boat|s)?\b/, 52],
  [/\btow(ing|boat)?\b.*(large|exceed)/, 32], [/\btow(ing|boat)?\b|push(er| ?boat)/, 31], [/dredg|underwater op/, 33], [/\bdiv(e|er|ing)\b/, 34],
  [/militar|naval|\bnavy\b|warship/, 35], [/fishing|trawl/, 30], [/sail/, 36], [/pleasure|yacht|recreation|leisure/, 37],
  [/high.?speed|\bhsc\b|hydrofoil|hovercraft/, 40], [/tanker|\bl[np]g\b/, 80], [/passenger|cruise|ferry|ro.?pax/, 60],
  [/cargo|container|bulk|freight|reefer|\bro.?ro\b|carrier|barge/, 70], [/\bother\b|offshore|supply|support|research|survey/, 90],
];

// Aids to navigation (the M.1371 table of AtoN types): which mark a label means. A beacon and a floating mark of the same
// meaning share a model. Marks of a preferred channel go by the hand they are kept on, as lateral marks do.
const AID_LABELS = [
  [/cardinal\W*(mark\W*)?n(orth)?\b|north(ern)? cardinal/, "cardinal-north"],
  [/cardinal\W*(mark\W*)?e(ast)?\b|east(ern)? cardinal/, "cardinal-east"],
  [/cardinal\W*(mark\W*)?s(outh)?\b|south(ern)? cardinal/, "cardinal-south"],
  [/cardinal\W*(mark\W*)?w(est)?\b|west(ern)? cardinal/, "cardinal-west"],
  [/\bport.?hand\b/, "lateral-port"], [/\bstarboard.?hand\b/, "lateral-starboard"],
  // A fresh wreck is a danger of its own, with water to pass on every side.
  [/isolated danger|emergency wreck|wreck mark/, "isolated-danger"],
  // Light vessels and the large buoys that took their place mark the landfall, as safe-water marks do.
  [/safe.?water|light.?(vessel|ship|float)|\blanby\b/, "safe-water"],
  // Lights, racons and fixed structures say where they are, not on which side to pass: the mark without a side.
  [/special.?mark|\bracon\b|reference point|fixed structure|leading light|lighthouse|^lights?$|\blights?\W+with/, "special"],
];
const ANY_AID = /\baids?\b.*navigation|navigation(al)? aid|\ba(to|2)ns?\b|\bbuoys?\b(?!.?tender)|\bbeacons?\b/;

const labels = new Map(); // label → { ship, aid, isAid }: a feed has a few dozen labels for thousands of vessels
function readLabel(type) {
  const label = String(type ?? "");
  let read = labels.get(label);
  if (read) return read;
  const text = label.trim().toLowerCase();
  if (/^\d+$/.test(text)) {
    const number = Number(text);
    read = { ship: number >= 1 && number <= 99 ? number : undefined, aid: undefined, isAid: false };
  } else {
    const aid = AID_LABELS.find(([pattern]) => pattern.test(text))?.[1], isAid = Boolean(aid) || ANY_AID.test(text);
    read = { ship: isAid ? undefined : SHIP_LABELS.find(([pattern]) => pattern.test(text))?.[1], aid, isAid };
  }
  if (labels.size >= 500) labels.clear();
  labels.set(label, read);
  return read;
}

/** An AIS ship type 1..99 from a number, digits or a text label (then a representative code); else undefined. */
export const shipCodeOf = (type) => readLabel(type).ship;

/** The buoy model for the label of an AIS aid to navigation; undefined when the label names no known mark. */
export const aidModel = (type) => readLabel(type).aid;

const measure = (value, most) => { const metres = Number(value); return metres > 0 && metres <= most ? metres : undefined; };

/** The model for a vessel or an aid to navigation from its AIS type, size in metres and name. */
export function vesselSpec(type, length, beam, name) {
  if (!set) return null;
  const { ship, aid, isAid } = readLabel(type);
  const { otherwise } = set.types;
  if (isAid) return specFor(aid) ?? specFor(otherwise.aid);
  const long = measure(length, LONGEST_SHIP), wide = measure(beam, WIDEST_SHIP);
  const slimness = long && wide ? wide / long : Infinity;
  // Code 0 is "not available" in AIS: what the tables say about that holds for a vessel without a type too.
  for (const { usual, rules } of set.vessels[ship ?? 0]) {
    const size = long ?? usual;
    for (const rule of rules) {
      if (size < rule.least || size > rule.most || (rule.slim < Infinity && !(slimness <= rule.slim))) continue;
      if (rule.name && !rule.name.test(name ?? "")) continue;
      const spec = specFor(rule.model, long);
      if (spec) return spec;
    }
  }
  return specFor(otherwise.vessel, long);
}

// --- Public transport ----------------------------------------------------------------------------

const modeName = (value) => (value == null ? null : String(value).trim().toLowerCase().replace(/[\s-]+/g, "_"));

/** The model for a train, tram, bus, ferry or lift, from the most exact thing its source says about it. */
export function transitSpec({ railCategory, railMode, routeType, mode } = {}) {
  if (!set) return null;
  const { routes, modes } = set.transit, onRails = modeName(railMode), byCategory = row(set.types.rail, railCategory);
  const route = routeType == null || routeType === "" ? NaN : Number(routeType);
  // A rail category says what kind of train it is; a metro or tram of any category is still a metro or tram.
  return specFor((byCategory && onRails !== "metro" && onRails !== "tram" ? byCategory : null) ?? modes.get(onRails)
    // Extended GTFS types come in hundreds: one that is not listed is still a coach, a bus or a tram.
    ?? routes.get(route) ?? (route >= 100 ? routes.get(Math.floor(route / 100) * 100) : undefined)
    ?? modes.get(modeName(mode)) ?? set.types.otherwise.transit);
}
