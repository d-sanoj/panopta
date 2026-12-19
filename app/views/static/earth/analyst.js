// Analyst queries: questions answered from the features already loaded in the browser, with no model and
// no new fetch. "How many flights over Texas?", "the strongest earthquake near Tokyo", "which airline has
// the most flights here", "average speed of ships in view", and follow-ups on the last answer ("which of
// those is fastest"). Pure: plain GeoJSON features in, rows and numbers out, so it can be tested alone.
// The engine/surface split, scope kinds, field checks and follow-up memory follow MIT-licensed prior work (THIRD_PARTY_NOTICES.md); the field model fits Panopta's display-named properties.

const EARTH_KM = 6371;
const RAD = Math.PI / 180;

/** Great-circle distance in km. */
export function distanceKm(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * RAD, dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** A representative point [lon, lat] of any feature (the first vertex for lines and areas). */
export function pointOf(feature) {
  let c = feature?.geometry?.coordinates;
  while (Array.isArray(c) && Array.isArray(c[0])) c = c[0];
  return Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) ? [c[0], c[1]] : null;
}

/** A number from a property value: 41000, "41,000", "3.2 km", "M 5.4". Null when it holds none. */
export function numberOf(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const m = /-?\d[\d,]*(?:\.\d+)?|-?\.\d+/.exec(value.replace(/(\d),(?=\d{3}\b)/g, "$1"));
  return m ? Number(m[0].replace(/,/g, "")) : null;
}

// Everyday words for fields, matched against normalised property names ("Altitude (ft)" → "altitude").
const FIELD_WORDS = {
  altitude: ["altitude", "height", "alt", "elevation", "flight level"],
  speed: ["speed", "ground speed", "velocity", "knots"],
  magnitude: ["magnitude", "mag", "strength", "size"],
  depth: ["depth"],
  heading: ["heading", "course", "track", "direction"],
  airline: ["airline", "operator", "carrier", "company"],
  country: ["country", "flag", "nation"],
  type: ["type", "kind", "category", "aircraft type", "ship type", "vessel type"],
  power: ["power", "frp", "radiative power", "intensity"],
  destination: ["destination", "bound for", "headed to", "going to", "to", "arrival"],
  origin: ["origin", "from", "departure", "departing"],
  name: ["name", "title", "call sign", "callsign"],
};
const norm = (text) => String(text ?? "").toLowerCase().replace(/\s*\(.*?\)\s*/g, " ").replace(/[^a-z0-9]+/g, " ").trim();

/** The property names features carry, with whether each is mostly numeric. */
export function fieldsOf(features, sample = 400, derived = {}) {
  const seen = new Map();
  for (const key of Object.keys(derived)) seen.set(key, { key, numeric: 0, total: 1 });
  const step = Math.max(1, Math.floor((features?.length ?? 0) / sample));
  for (let i = 0; i < (features?.length ?? 0); i += step) {
    for (const [key, value] of Object.entries(features[i].properties ?? {})) {
      if (key.startsWith("_") || value === null || value === undefined || value === "") continue;
      const entry = seen.get(key) ?? { key, numeric: 0, total: 0 };
      entry.total += 1;
      if (typeof value === "number" || (typeof value === "string" && /^\s*-?[\d,.]+\s*[a-z%°]*\s*$/i.test(value) && numberOf(value) !== null)) entry.numeric += 1;
      seen.set(key, entry);
    }
  }
  return [...seen.values()].map((e) => ({ key: e.key, numeric: e.numeric / e.total > 0.6 }));
}

/** The property a spoken field name means, or null: "altitude" → "Altitude (ft)", "name" → "title". */
/** A field's name as code writes it: "Depth (km)" → depth_km. The assistant's code reads items by these names. */
export function codeName(key) {
  return String(key).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "") || String(key);
}

export function resolveField(name, fields) {
  const wanted = norm(name);
  if (!wanted) return null;
  if (["name", "title", "call sign", "callsign"].includes(wanted) && fields.some((f) => f.key === "title")) return "title";
  const exact = fields.find((f) => norm(f.key) === wanted) ?? fields.find((f) => codeName(f.key) === codeName(name));
  if (exact) return exact.key;
  // Accept a shortened field with the original unit only when it identifies one column.
  const suffix = "_" + codeName(name).replace(/_(knots?|kts)$/, "_kt");
  const suffixes = fields.filter((f) => codeName(f.key).endsWith(suffix));
  if (suffixes.length === 1) return suffixes[0].key;
  for (const [canon, words] of Object.entries(FIELD_WORDS)) {
    if (!words.includes(wanted) && canon !== wanted) continue;
    const has = (key, word) => new RegExp(`(^| )${word}( |$)`).test(norm(key));
    const hit = fields.find((f) => norm(f.key) === canon) ?? fields.find((f) => words.some((w) => norm(f.key) === w))
      ?? fields.find((f) => words.some((w) => has(f.key, w))) ?? fields.find((f) => has(f.key, canon));
    if (hit) return hit.key;
  }
  return fields.find((f) => new RegExp(`(^| )${wanted}( |$)`).test(norm(f.key)))?.key ?? null;
}

const OPS = {
  "=": (a, b) => (typeof b === "number" ? a === b : String(a ?? "").toLowerCase() === String(b).toLowerCase()),
  "!=": (a, b) => !OPS["="](a, b),
  ">": (a, b) => a !== null && a > b,
  ">=": (a, b) => a !== null && a >= b,
  "<": (a, b) => a !== null && a < b,
  "<=": (a, b) => a !== null && a <= b,
  contains: (a, b) => String(a ?? "").toLowerCase().includes(String(b).toLowerCase()),
  starts: (a, b) => String(a ?? "").toLowerCase().startsWith(String(b).toLowerCase()),
};
export const OPERATORS = Object.keys(OPS);

// Some models place a single condition next to the aggregate. Never silently count the unfiltered feed.
export function analystFilters({ filters = [], field, op, value }) {
  if (!Array.isArray(filters)) throw new Error("Use a list of filters.");
  const rules = op == null && value == null ? filters : [...filters, { field, op, value }];
  for (const rule of rules) {
    if (!rule?.field || !OPERATORS.includes(rule.op) || rule.value == null) throw new Error("Each filter needs field, op and value.");
    if (["<", "<=", ">", ">="].includes(rule.op) && numberOf(rule.value) == null) throw new Error("Use a numeric threshold.");
  }
  return rules;
}

const textOf = (feature) => Object.entries(feature.properties ?? {})
  .filter(([key, value]) => !key.startsWith("_") && (typeof value === "string" || typeof value === "number"))
  .map(([, value]) => String(value)).join(" ").toLowerCase();

/**
 * Run one query. `spec`:
 *   filters   [{ field, op, value }]       field names are resolved like resolveField; op in OPERATORS
 *   match     words every feature must contain somewhere
 *   scope     { kind: "anywhere" } | { kind: "view", test(lon, lat) } | { kind: "region", name, test(lon, lat) }
 *             | { kind: "radius", lat, lon, km, name }
 *   aggregate { op: "count" | "max" | "min" | "avg" | "sum", field }
 *   groupBy   a field: counts per value, most first ("which airline has the most")
 *   sort      { field | "distance", order: "desc" | "asc" }
 *   limit     rows to return (default 25, at most 500)
 *   derived   { "Field name": (feature) => value } extra fields computed per feature (airline from a call sign)
 * Returns { total, rows, aggregate, groups, fields: { used, missing } } or throws with a readable message.
 */
export function runQuery(features, spec = {}) {
  const derived = spec.derived ?? {};
  const fields = fieldsOf(features, 400, derived);
  const read = (feature, key) => (derived[key] ? derived[key](feature) : key === "title" ? feature.properties?.title : feature.properties?.[key]);
  const missing = [];
  const field = (name) => {
    const key = resolveField(name, fields);
    if (!key) missing.push(String(name));
    return key;
  };
  const filters = (spec.filters ?? []).map((f) => {
    const op = OPS[f.op] ? f.op : "=";
    const key = field(f.field);
    const numericField = fields.find((x) => x.key === key)?.numeric;
    const numeric = ["<", "<=", ">", ">="].includes(op) || (typeof f.value === "number" && op !== "contains" && op !== "starts")
      || ((op === "=" || op === "!=") && numericField && /^\s*-?[\d,.]+\s*$/.test(String(f.value)));
    return key && { key, op, numeric, value: numeric ? numberOf(f.value) : f.value };
  });
  if (missing.length) throw new Error(`These features have no ${missing.join(" or ")}. They carry: ${fields.map((f) => f.key).slice(0, 12).join(", ")}.`);
  const words = String(spec.match ?? "").toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  const scope = spec.scope ?? { kind: "anywhere" };
  const centre = scope.kind === "radius" ? scope : spec.from ?? null;

  const rows = [];
  for (const feature of features ?? []) {
    const point = pointOf(feature);
    let distance = null;
    if (centre && point) distance = distanceKm(centre.lat, centre.lon, point[1], point[0]);
    if (scope.kind === "radius" && (distance === null || distance > scope.km)) continue;
    if ((scope.kind === "view" || scope.kind === "region") && (!point || !scope.test(point[0], point[1]))) continue;
    if (words.length) { const text = textOf(feature); if (!words.every((w) => text.includes(w))) continue; }
    let ok = true;
    for (const f of filters) {
      const raw = read(feature, f.key);
      if (!OPS[f.op](f.numeric ? numberOf(raw) : raw, f.value)) { ok = false; break; }
    }
    if (ok) rows.push({ feature, distanceKm: distance === null ? null : Math.round(distance * 10) / 10 });
  }

  const valueOf = (row, key) => numberOf(read(row.feature, key));
  let aggregate = null;
  if (spec.aggregate && spec.aggregate.op !== "count") {
    const key = field(spec.aggregate.field);
    if (!key) throw new Error(`These features have no ${spec.aggregate.field}.`);
    const values = rows.map((row) => ({ row, v: valueOf(row, key) })).filter((x) => x.v !== null);
    const bearing = /\b(?:wind direction|wind from|wave direction|swell direction|current direction)\b/i.test(key);
    const measurement = bearing || /\((?:°[CF]|℃|℉|K|kt|m\/s|km\/h|µSv\/h)\)$/i.test(key) ||
      /\b(?:temperature|dew point|humidity|pressure|wave height|water level|gage height|cloud cover|precipitation|visibility|salinity|aqi|aqhi|pm2[._ ]?5|pm10|dose rate|electron content|speed|carbon intensity)\b/i.test(key);
    const op = spec.aggregate.op === "sum" && measurement ? "avg" : spec.aggregate.op;
    if (!values.length) aggregate = { op, field: key, value: null, count: 0 };
    else if (op === "max" || op === "min") {
      const best = values.reduce((a, b) => ((op === "max" ? b.v > a.v : b.v < a.v) ? b : a));
      aggregate = { op, field: key, value: best.v, feature: best.row.feature, count: values.length };
    } else {
      let value;
      if (bearing) {
        const east = values.reduce((total, { v }) => total + Math.sin(v * RAD), 0);
        const north = values.reduce((total, { v }) => total + Math.cos(v * RAD), 0);
        value = Math.hypot(east, north) <= values.length * 1e-6 ? null : (Math.atan2(east, north) / RAD + 360) % 360;
      } else {
        const sum = values.reduce((total, x) => total + x.v, 0);
        value = op === "sum" ? sum : sum / values.length;
      }
      aggregate = { op, field: key, value, count: values.length };
    }
  } else if (spec.aggregate) aggregate = { op: "count", value: rows.length };

  let groups = null;
  if (spec.groupBy) {
    const key = field(spec.groupBy);
    if (!key) throw new Error(`These features have no ${spec.groupBy}.`);
    const counts = new Map();
    for (const row of rows) {
      const value = String(read(row.feature, key) ?? "").trim();
      if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    groups = { field: key, items: [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)) };
  }

  if (spec.sort) {
    const desc = spec.sort.order !== "asc";
    const key = spec.sort.field === "distance" ? null : field(spec.sort.field);
    if (spec.sort.field !== "distance" && !key) throw new Error(`These features have no ${spec.sort.field}.`);
    const v = (row) => (key ? valueOf(row, key) : row.distanceKm);
    rows.sort((a, b) => {
      const x = v(a), y = v(b);
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      return desc ? y - x : x - y;
    });
  }
  const limit = Math.max(1, Math.min(500, Number(spec.limit) || 25));
  return { total: rows.length, rows: rows.slice(0, limit), all: rows, aggregate, groups,
    fields: { used: filters.map((f) => f.key), available: fields.map((f) => f.key) } };
}

/** One sentence for an answer: "412 Live flights in Texas. Highest Altitude (ft): UAL1 at 41,000." */
export function describe(result, { noun = "features", where = "" } = {}) {
  const fmt = (v) => (Math.abs(v) >= 100 ? Math.round(v).toLocaleString() : (Math.round(v * 100) / 100).toLocaleString());
  const place = where ? ` ${where}` : "";
  if (!result.total) return `No ${noun}${place} match.`;
  const one = result.total === 1 ? noun.replace(/ies$/, "y").replace(/(?<!s)s$/, "") : noun;
  const parts = [`${result.total.toLocaleString()} ${one}${place}.`];
  const a = result.aggregate;
  if (a && a.op !== "count") {
    const word = { max: "Highest", min: "Lowest", avg: "Average", sum: "Total" }[a.op];
    const label = a.field.replace(/\s*\((.*?)\)/, " ($1)");
    if (a.value === null) parts.push(a.count ? `The readings have no prevailing ${label.toLowerCase()}.` : `None of them reports ${label.toLowerCase()}.`);
    else if (a.feature) parts.push(`${word} ${label.toLowerCase()}: ${a.feature.properties?.title ?? "one"} at ${fmt(a.value)}.`);
    else parts.push(`${word} ${label.toLowerCase()}: ${fmt(a.value)} (from ${a.count.toLocaleString()}).`);
  }
  if (result.groups?.items.length) {
    const top = result.groups.items.slice(0, 3).map((g) => `${g.value} (${g.count})`).join(", ");
    parts.push(`Most by ${result.groups.field.toLowerCase()}: ${top}.`);
  }
  return parts.join(" ");
}

/** An engine that remembers its last result, so "which of those…" re-queries it. */
export function createAnalyst() {
  let last = null;
  return {
    query(features, spec) {
      const source = spec.followUp ? last?.all.map((row) => row.feature) : features;
      if (spec.followUp && !source) throw new Error("There is no earlier answer to narrow down. Ask the full question.");
      const result = runQuery(source, spec);
      last = result;
      return result;
    },
    reset() { last = null; },
    get last() { return last; },
  };
}
