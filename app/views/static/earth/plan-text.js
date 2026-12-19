// What the assistant says about a search, written from the result itself. Every number here was counted or measured
// by code; the model never writes one. Pure functions, tested in tests/js/plan.test.mjs.

const number = (value) => Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 });
const UNIT = /\s*\(([^()]+)\)\s*$/;
// How a comparison reads for a measurement.
const WORDS = { ">": "above", ">=": "at least", "<": "below", "<=": "at most", "=": "is", "!=": "is not", contains: "contains" };

/** "Barometric altitude (ft)" → { name: "barometric altitude", unit: "ft" } */
export function labelOf(key) {
  const unit = UNIT.exec(key)?.[1] ?? "";
  const name = key.replace(UNIT, "");
  return { name: /^[A-Z]{2}/.test(name) ? name : name[0].toLowerCase() + name.slice(1), unit };
}

export function measured(key, value) {
  const { unit } = labelOf(key);
  if (typeof value !== "number") return String(value);
  return unit ? `${number(value)}${/^[%°]/.test(unit) ? "" : " "}${unit}` : number(value);
}

const areaName = (name) => String(name).replace(/, United States of America$/, "");

/** The area searched, in words: " in Texas, United States of America", " within 150 km of Dallas". */
export function placeText(scope, result) {
  const km = (value) => `${number(value)} km`;
  switch (scope?.kind) {
    case "region": return ` in ${areaName(result.region ?? scope.name)}`;
    case "around": return ` in or within ${km(scope.radius_km)} of ${areaName(result.region ?? scope.name)}`;
    case "near": case "near_here": case "near_pointer": case "near_results":
      return scope.radius_km ? ` within ${km(scope.radius_km)} of ${scope.label ?? scope.name}${scope.assumed ? " (you gave no distance, so I used that)" : ""}` : ` near ${scope.label ?? scope.name}`;
    case "view": return " in the current view";
    case "drawn": return " inside the shape you drew";
    case "results": return ` among the ${number(scope.count)} found before`;
    case "world": return " worldwide";
    default: return "";
  }
}

export function limitsText(result) {
  const parts = (result.applied_filters ?? []).map(({ field, op, value }) => {
    const key = result.fields?.[field] ?? field;
    return `${labelOf(key).name} ${WORDS[op] ?? op} ${measured(key, value)}`;
  });
  const { since, until } = result.time_window ?? {};
  if (since && until) {
    const hours = (Date.parse(until) - Date.parse(since)) / 36e5;
    const span = hours >= 48 && Math.abs(hours / 24 - Math.round(hours / 24)) < 0.02 ? `${Math.round(hours / 24)} days` : hours >= 1 ? `${number(Math.round(hours * 10) / 10)} hours` : `${Math.round(hours * 60)} minutes`;
    parts.push(Math.abs(Date.parse(until) - Date.now()) < 6e5 ? `in the last ${span}` : `between ${clock(since)} and ${clock(until)}`);
  }
  return parts.length ? `, ${parts.join(", ")}` : "";
}

export const clock = (time) => `${new Date(time).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).replace(",", "")} UTC`;

export function ageText(seconds) {
  if (!Number.isFinite(seconds)) return "";
  if (seconds < 5) return "just now";
  if (seconds < 90) return `${Math.round(seconds)} s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
  return seconds < 172800 ? `${Math.round(seconds / 3600)} h ago` : `${Math.round(seconds / 86400)} days ago`;
}

/** Where the data came from, how much of the area it covers and how old it is. */
export function coverageText(result) {
  const cover = result.coverage ?? {};
  const checked = `Checked ${number(result.examined)} records from ${ageText(cover.age_seconds)}${cover.stale ? ", the last good reading" : ""}.`;
  return [checked, cover.reason].filter(Boolean).join(" ");
}

const plural = (name, count) => (count === 1 ? name.replace(/([^s])s$/, "$1") : name);

/** One line about the result rows: "AAL12 (512 kt), DAL8 (498 kt)". */
export function rowsText(result, items, most = 5) {
  const key = result.ranked_by === "distance_km" ? "distance (km)" : result.fields?.[result.ranked_by];
  const rows = items.slice(0, most).map((item, at) => {
    const value = result.ranked_by ? item[result.ranked_by] : null;
    return `${items.length > 1 ? `${at + 1}. ` : ""}${item.title ?? "Unnamed"}${value == null ? "" : ` (${measured(key, value)})`}`;
  });
  return rows.join(", ") + (items.length > most ? ` and ${number(items.length - most)} more` : "");
}

/** The answer to one finished search. `drawn` is how many results are on the globe, or null for a read. */
/** What lies at sea just off the place asked about. It is not in the answer, but someone asking about Japan should know. */
export function offCoastText(name, result) {
  const { matched = 0, within_km: km, first } = result.off_coast ?? {};
  if (!matched) return "";
  const what = name.toLowerCase(), key = result.fields?.[result.ranked_by] ?? result.ranked_by, place = areaName(result.region);
  return `Not counted: ${number(matched)} at sea within ${km} km of ${place}${first ? `, with ${labelOf(key).name} ${matched === 1 ? "" : result.order === "asc" ? "down to " : "up to "}${measured(key, first.value)} (${first.title})` : ""}. Ask for ${what} within ${km} km of ${place} to include ${matched === 1 ? "it" : "them"}.`;
}

export function searchText({ name, scope, result, items, drawn = null }) {
  const what = /^[A-Z][a-z]/.test(name) ? name[0].toLowerCase() + name.slice(1) : name;
  const where = placeText(scope, result), limits = limitsText(result);
  const cover = result.coverage ?? {};
  if (!result.matched) {
    return [cover.complete === false ? `I found no ${what}${where}${limits}, but that does not mean there are none.`
      : `There are no ${what}${where}${limits}${result.time_window ? "" : " right now"}.`, offCoastText(name, result), coverageText(result)].filter(Boolean).join(" ");
  }
  const said = [];
  if (result.ranked_by && result.limited) {
    const key = result.ranked_by === "distance_km" ? "Distance" : result.fields[result.ranked_by] ?? result.ranked_by;
    const by = labelOf(key).name, low = result.order === "asc";
    const end = result.ranked_by === "distance_km" ? (low ? "nearest" : "farthest") : `${low ? "lowest" : "highest"} ${by}`;
    const count = number(result.matched);
    said.push(items.length === 1
      ? `The ${end} of ${count} ${plural(what, result.matched)}${where}${limits}: ${rowsText(result, items)}.`
      : `${drawn == null ? "The" : "Showing the"} ${number(items.length)} with the ${end.replace(/^(nearest|farthest)$/, (word) => `${word === "nearest" ? "shortest" : "longest"} distance`)}, of ${count} ${plural(what, result.matched)}${where}${limits}: ${rowsText(result, items, 10)}.`);
    if (result.without_measurement) said.push(`${number(result.without_measurement)} more ${result.without_measurement === 1 ? "does" : "do"} not report it, so ${result.without_measurement === 1 ? "it was" : "they were"} not ranked.`);
  } else if (drawn != null) {
    said.push(`Showing ${drawn < result.matched ? `${number(drawn)} of ` : ""}${number(result.matched)} ${plural(what, result.matched)}${where}${limits}.`);
    if (result.matched <= 3) said.push(`${rowsText(result, items)}.`);
  } else {
    said.push(`There ${result.matched === 1 ? "is" : "are"} ${number(result.matched)} ${plural(what, result.matched)}${where}${limits}.`);
  }
  if (result.groups) {
    const groups = Object.entries(result.groups);
    said.push(`By ${labelOf(result.fields?.[result.group_by] ?? result.group_by ?? "group").name.replaceAll("_", " ")}: ${groups.slice(0, 8).map(([key, count]) => `${key} ${number(count)}`).join(", ")}${result.group_count > 8 ? `, and ${number(result.group_count - 8)} other groups` : ""}.`);
  }
  if (result.stats?.count) {
    const { field, minimum, maximum, mean, count } = result.stats;
    const key = result.fields?.[field] ?? field;
    said.push(`${labelOf(key).name[0].toUpperCase()}${labelOf(key).name.slice(1)}: average ${measured(key, Math.round(mean * 100) / 100)}, from ${measured(key, minimum)} to ${measured(key, maximum)} (${number(count)} reported it).`);
  }
  said.push(offCoastText(name, result), coverageText(result));
  return said.filter(Boolean).join(" ");
}

/** One thing's own facts, in the order its source gives them. */
export function factsText(item, fields, most = 10) {
  const hidden = new Set(["title", "subtitle", "url", "lat", "lon", "source_layer", "observation_id", "image", "photo", "thumbnail"]);
  const rows = Object.entries(item).filter(([key, value]) => !hidden.has(key) && value != null && value !== "" && typeof value !== "object" && !/^https?:/.test(String(value)))
    .slice(0, most).map(([key, value]) => `${labelOf(fields?.[key] ?? key).name} ${measured(fields?.[key] ?? key, value)}`);
  return `${item.title ?? "This one"}: ${rows.join(", ") || "its source gives no further facts"}.`;
}

/** Whether every number in a rephrased answer is one the checked answer had. */
export function sameNumbers(said, checked) {
  const read = (text) => (String(text).match(/\d+(?:[.,\u202f\u00a0 ]\d{3})*(?:[.,]\d+)?/g) ?? []).map((value) => value.replace(/[.,\u202f\u00a0 ]/g, ""));
  const known = new Set(read(checked));
  return read(said).every((value) => known.has(value));
}
