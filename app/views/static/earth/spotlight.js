// Spotlight: light up the features that match ("Delta flights", "tankers", "magnitude > 5") and dim the
// rest, without hiding anything. Unlike a search, every feature stays on the globe for context.
//
// A spotlight spec is { layer, match, field, op, value }: words a feature must contain, and optionally a
// comparison on one numeric property. Airline names in `match` become their ICAO call-sign prefixes
// ("delta" also matches DAL123). Modelled on MIT-licensed prior work (THIRD_PARTY_NOTICES.md), much smaller.

export const MATCH_COLOR = "#3bff7a";
export const DIM_ALPHA = 0.16;
export const MATCH_SCALE = 1.12;

// Airline name or IATA code → ICAO call-sign prefix.
const AIRLINES = {
  delta: "DAL", dl: "DAL", united: "UAL", ua: "UAL", american: "AAL", aa: "AAL", southwest: "SWA", wn: "SWA",
  jetblue: "JBU", b6: "JBU", alaska: "ASA", spirit: "NKS", frontier: "FFT", hawaiian: "HAL", "air canada": "ACA",
  westjet: "WJA", "british airways": "BAW", ba: "BAW", "virgin atlantic": "VIR", "air france": "AFR", klm: "KLM",
  lufthansa: "DLH", lh: "DLH", emirates: "UAE", ek: "UAE", qatar: "QTR", qr: "QTR", etihad: "ETD", turkish: "THY",
  singapore: "SIA", cathay: "CPA", qantas: "QFA", ryanair: "RYR", easyjet: "EZY", wizz: "WZZ", iberia: "IBE",
  "air india": "AIC", indigo: "IGO", "all nippon": "ANA", ana: "ANA", jal: "JAL", "japan airlines": "JAL",
  "korean air": "KAL", "china eastern": "CES", "china southern": "CSN", "air china": "CCA", fedex: "FDX", ups: "UPS",
  dhl: "DHK", atlas: "GTI", aeromexico: "AMX", latam: "LAN", avianca: "AVA", sas: "SAS", finnair: "FIN",
  "swiss": "SWR", austrian: "AUA", "tap": "TAP", aegean: "AEE", saudia: "SVA", "ethiopian": "ETH",
};

const OPS = { ">": (a, b) => a > b, ">=": (a, b) => a >= b, "<": (a, b) => a < b, "<=": (a, b) => a <= b, "=": (a, b) => a === b };

function textOf(feature) {
  const p = feature.properties ?? {};
  return Object.entries(p).filter(([key]) => key !== "photo" && !key.startsWith("_")).map(([, value]) => String(value ?? "")).join(" ").toLowerCase();
}

// The property whose name contains `field` ("magnitude" → "Magnitude"; "altitude" → "Barometric altitude (ft)").
function numberOf(feature, field) {
  const p = feature.properties ?? {};
  const want = field.toLowerCase();
  const key = Object.keys(p).find((name) => name.toLowerCase() === want) ?? Object.keys(p).find((name) => name.toLowerCase().includes(want));
  const value = key == null ? NaN : Number(p[key]);
  return Number.isFinite(value) ? value : null;
}

/** A predicate for a spotlight spec, or null when the spec asks for nothing. */
export function matcherFor({ exact = null, match = "", field = null, op = null, value = null } = {}) {
  if (exact) {
    const wanted = new Set(exact.values ?? [exact.value]);
    return (feature) => wanted.has(String(feature.properties?.[exact.key] ?? "").toLowerCase());
  }
  let text = String(match ?? "").toLowerCase().trim();
  const prefixes = [];
  // Longest airline names first, so "air canada" wins over "canada".
  for (const name of Object.keys(AIRLINES).sort((a, b) => b.length - a.length)) {
    const pattern = new RegExp(`\\b${name.replace(/ /g, "\\s+")}\\b`);
    if (name.length > 2 ? pattern.test(text) : text === name) {
      prefixes.push(AIRLINES[name]);
      text = text.replace(pattern, " ");
    }
  }
  // Words that only say what kind of thing it is ("flights", "all") do not narrow anything.
  const words = text.split(/[\s,]+/).filter((word) => word.length > 1 && !/^(all|the|flights?|planes?|aircraft|ships?|vessels?|features?)$/.test(word));
  const compare = field && OPS[op] && Number.isFinite(Number(value)) ? { field, test: OPS[op], value: Number(value) } : null;
  if (!prefixes.length && !words.length && !compare) return null;
  return (feature) => {
    if (prefixes.length) {
      const sign = String(feature.properties?.title ?? "").toUpperCase();
      if (!prefixes.some((prefix) => sign.startsWith(prefix) && /^\d/.test(sign.slice(prefix.length) || "0"))) return false;
    }
    if (words.length) {
      const haystack = textOf(feature);
      if (!words.every((word) => haystack.includes(word))) return false;
    }
    if (compare) {
      const number = numberOf(feature, compare.field);
      if (number == null || !compare.test(number, compare.value)) return false;
    }
    return true;
  };
}

/**
 * Read a typed spotlight command: "highlight Delta flights", "spotlight tankers", "highlight earthquakes
 * magnitude > 5", "clear spotlight". Returns { clear: true }, { match, field, op, value } or null.
 */
export function parseSpotlight(text) {
  const said = String(text ?? "").trim().toLowerCase().replace(/[.!?]+$/, "");
  if (/^(?:clear|remove|reset|stop|turn off|hide)\s+(?:the\s+)?(?:spotlight|highlights?)$|^(?:spotlight|highlights?)\s+off$|^unhighlight(?:\s+all)?$/.test(said)) return { clear: true };
  const found = /^(?:highlight|spotlight)\s+(.+)$/.exec(said);
  if (!found) return null;
  let rest = found[1].replace(/^(?:all|every)\s+/, "");
  let field = null, op = null, value = null;
  const comparison = /\b([a-z][a-z ]*?)\s*(>=|<=|>|<|=|above|over|below|under|at least|at most)\s*(-?\d+(?:\.\d+)?)\b/.exec(rest);
  if (comparison) {
    field = comparison[1].trim().split(" ").at(-1);
    op = { above: ">", over: ">", below: "<", under: "<", "at least": ">=", "at most": "<=" }[comparison[2]] ?? comparison[2];
    value = Number(comparison[3]);
    rest = rest.replace(comparison[0], " ").trim();
  }
  return { match: rest, field, op, value };
}
