// Life-size vehicle models: which model draws an aircraft, helicopter, ship, aid to navigation or
// transit vehicle, and at what scale. The models and their type tables (static/models/fleet/) are the
// procedural fleet set from God's Eye View (MIT, see LICENSE-gods-eye-view.txt there); the resolvers
// below are adapted from its src/data/fleetModels.js.
//
// Every model is metres, glTF Y-up, nose toward its own -X, origin on the body axis (an aircraft's
// fuselage, a ship's waterline, a road or rail vehicle's road top), so a type's published length over
// the model's built length is its scale. The two JSON tables load once, on first use; each GLB loads
// when a vehicle first needs it and is then shared through the browser cache. If the set cannot load,
// callers fall back to the procedural models in models.js.

const BASE = "/static/models/fleet/";

// Longest and widest hulls afloat: a larger AIS value is a placeholder (511 m means "not set").
const MAX_HULL_LENGTH = 460;

const CLASS_MODELS = {
  light: "c172", turboprop: "at72", widebody: "b789", jumbo: "b744", helicopter: "generic_heli",
  fighter: "t38", bizjet: "c56x", regional: "crj9", narrowbody: "a320",
};

// A text vessel type (as our AIS sources label it) → a representative AIS ship-type code.
const TEXT_SHIP_TYPES = [
  [/tanker|lng|lpg|gas carrier/i, 80],
  [/cargo|container|bulk|carrier|freighter|ro-?ro/i, 70],
  [/passenger|ferry|cruise/i, 60],
  [/high.?speed/i, 40],
  [/fishing|trawler/i, 30],
  [/tug|towing/i, 52],
  [/pilot/i, 50],
  [/search|rescue|\bsar\b/i, 51],
  [/dredg/i, 33],
  [/military|naval|navy/i, 35],
  [/law|police|patrol|coast ?guard/i, 55],
  [/sail/i, 36],
  [/pleasure|yacht/i, 37],
];

// An aid to navigation is drawn as the buoy of the mark its type names.
const AID_MODELS = [
  [/cardinal\b.*\bn(orth)?$/i, "buoy_cardinal_north"],
  [/cardinal\b.*\be(ast)?$/i, "buoy_cardinal_east"],
  [/cardinal\b.*\bs(outh)?$/i, "buoy_cardinal_south"],
  [/cardinal\b.*\bw(est)?$/i, "buoy_cardinal_west"],
  [/isolated danger/i, "buoy_isolated_danger"],
  [/safe water/i, "buoy_safe_water"],
  [/port hand/i, "buoy_lateral_port"],
  [/starboard hand/i, "buoy_lateral_starboard"],
  [/special mark|lightship|light[- ]?vessel|lanby/i, "buoy_special"],
  [/^(beacon|light\b|leading light|racon|reference point|navigation aid|aid to navigation)/i, "buoy_special"],
];

let set = null;
let loading = null;

/** Load the catalog and type tables once. Resolves to the set, or null when they cannot load. */
export function loadFleetSet() {
  loading ??= (async () => {
    try {
      const [catalog, types] = await Promise.all(["catalog.json", "types.json"].map(async (name) => {
        const response = await fetch(BASE + name, { signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
        return response.json();
      }));
      if (!catalog || !types?.aircraft || !types?.vessels) throw new Error("fleet tables are incomplete");
      set = { catalog, types };
    } catch (error) {
      console.warn("Fleet models unavailable; using the built-in shapes", error);
      set = null;
    }
    return set;
  })();
  return loading;
}

/** The loaded set, or null before loadFleetSet() has finished (or when it failed). */
export const fleetSet = () => set;

function spec(name, length) {
  const model = set?.catalog?.[name];
  if (!model) return null;
  // Ground vehicles, balloons and masts are built at their real size.
  const scale = model.category === "other" || !(length > 0) || !(model.length > 0) ? 1 : length / model.length;
  return {
    model: name,
    url: BASE + model.file,
    category: model.category,
    scale,
    length: model.length * scale,
    clearance: (model.clearance ?? 0) * scale, // how far the model reaches below its origin
    elevation: set.types.transit?.elevation?.[name] ?? 0, // a monorail or gondola rides above its route
    // Models face their own -X; Cesium's glTF axis correction turns that into a half-turn from our
    // procedural models' nose, so the heading needs π added.
    headingOffset: Math.PI,
    key: `${name}@${scale.toFixed(3)}`,
  };
}

/**
 * The model for an aircraft of ICAO type `type`, ADS-B emitter category `category` and callsign: the
 * type's callsign rule (airport vehicles), else the type, else its shape class, else the category,
 * else the generic plane.
 */
export function aircraftSpec(type, category, callsign, kind) {
  if (!set) return null;
  const { types } = set;
  const t = String(type ?? "").trim().toUpperCase();
  const c = String(category ?? "").trim().toUpperCase();
  const rules = t && types.aircraft_callsign?.[t];
  if (rules && callsign) {
    const key = String(callsign).toUpperCase().replace(/\s+/g, "");
    const rule = rules.find((r) => r.prefixes.some((prefix) => key.startsWith(prefix.replace(/\s+/g, ""))));
    if (rule) return spec(rule.model, rule.length);
  }
  let entry = (t && (types.aircraft?.[t] ?? types.helicopters?.[t])) || null;
  if (!entry && kind && CLASS_MODELS[kind] && kind !== "narrowbody") {
    const name = CLASS_MODELS[kind];
    entry = [name, set.catalog[name]?.length];
  }
  entry ||= (/^[A-D][0-7]$/.test(c) && types.categories?.[c]) || types.default_aircraft;
  return spec(entry[0], entry[1]) ?? spec(types.default_aircraft[0], types.default_aircraft[1]);
}

/** An AIS ship type (a code, or a label like "Cargo") as its numeric code, else undefined. */
export function aisShipTypeCode(type) {
  const text = String(type ?? "").trim();
  if (!text) return undefined;
  if (/^\d+$/.test(text)) {
    const code = Number(text);
    return code > 0 && code < 100 ? code : undefined;
  }
  for (const [pattern, code] of TEXT_SHIP_TYPES) if (pattern.test(text)) return code;
  return undefined;
}

/** The buoy model of an aid to navigation's type label, else undefined. */
export function aidModel(type) {
  const text = String(type ?? "").trim();
  for (const [pattern, model] of AID_MODELS) if (pattern.test(text)) return model;
  return undefined;
}

/**
 * The model for a vessel: an aid to navigation as its buoy; otherwise the first rule that matches its
 * AIS type range, reported length, beam and name, drawn at its reported length (or the range's typical
 * length when the feed sends none).
 */
export function vesselSpec(type, length, beam, name) {
  if (!set) return null;
  const { types } = set;
  const aid = aidModel(type);
  if (aid || /aid to navigation|^aton\b/i.test(String(type ?? ""))) return spec(aid ?? "can_red", null);
  const code = aisShipTypeCode(type);
  const L = Number(length) > 0 && Number(length) <= MAX_HULL_LENGTH ? Number(length) : 0;
  const B = Number(beam) > 0 && Number(beam) <= 75 ? Number(beam) : 0;
  if (code !== undefined) {
    for (const group of types.vessels) {
      if (!(code >= group.types[0] && code <= group.types[1])) continue;
      const len = L > 0 ? L : group.typical_len ?? 0;
      for (const rule of group.rules) {
        if (rule.min_len && len < rule.min_len) continue;
        if (rule.max_len && len > rule.max_len) continue;
        if (rule.name_re) {
          try { if (!new RegExp(rule.name_re).test(name ?? "")) continue; } catch { continue; }
        }
        if (rule.max_bl && !(B > 0 && L > 0 && B / L <= rule.max_bl)) continue;
        const found = spec(rule.model, len > 0 ? len : null);
        if (found) return found;
      }
    }
  }
  return spec(types.default_vessel, L > 0 ? L : null);
}

/**
 * The model for a public transport vehicle from its rail category and mode, GTFS route type or mode
 * name ("bus", "tram", "subway", "rail", "ferry", ...).
 */
export function transitSpec({ railCategory, railMode, routeType, mode } = {}) {
  if (!set?.types?.transit) return null;
  const transit = set.types.transit;
  const rail = railCategory ? transit.rail?.[railCategory] : null;
  const routeKey = routeType === undefined || routeType === null || routeType === "" ? null : String(Number(routeType));
  const entry = (rail && (rail[railMode || "rail"] ?? rail.rail))
    || (railMode && transit.modes?.[railMode === "metro" || railMode === "tram" ? railMode : "rail"])
    || (routeKey && transit.route_types?.[routeKey])
    || (mode && transit.modes?.[String(mode).toLowerCase()])
    || transit.default;
  return entry ? spec(entry[0], entry[1]) : null;
}
