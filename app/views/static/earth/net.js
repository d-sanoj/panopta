// One way to read JSON from this server or a tile host. It checks the status and that the body really
// is JSON before parsing, so a proxy's HTML error page or a plain-text 500 turns into a readable message
// ("The place search did not answer") instead of a browser parser error such as WebKit's
// "The string did not match the expected pattern".

export class HttpError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const FRIENDLY = {
  404: "Nothing was found for that.",
  429: "Too many requests just now. Try again in a moment.",
  502: "A data provider did not answer. Try again in a moment.",
  503: "A data provider is busy. Try again in a moment.",
  504: "A data provider took too long to answer. Try again in a moment.",
};

export async function getJSON(url, options = {}) {
  let response;
  try {
    response = await fetch(url, options);
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new HttpError("The server could not be reached. Check that it is running.", 0);
  }
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (!response.ok) {
    const detail = data?.detail;
    const message = typeof detail === "string" ? detail
      : Array.isArray(detail) ? detail.map((item) => item?.msg).filter(Boolean).join("; ")
      : FRIENDLY[response.status] ?? `The server answered ${response.status}.`;
    throw new HttpError(message, response.status);
  }
  if (data === null && text) throw new HttpError("The server sent something that is not data. Try again in a moment.", response.status);
  return data;
}

const RAD = Math.PI / 180;
export function distanceKm(a, b) {
  const dLat = (b.lat - a.lat) * RAD, dLon = (b.lon - a.lon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const usable = (hint) => hint && Number.isFinite(Number(hint.lat)) && Number.isFinite(Number(hint.lon))
  && Math.abs(hint.lat) <= 90 && Math.abs(hint.lon) <= 180 && !(Number(hint.lat) === 0 && Number(hint.lon) === 0);

export function isShortPlusCode(text) {
  return /^(?:[23456789CFGHJMPQRVWX]{2}){0,3}\+[23456789CFGHJMPQRVWX]{2,7}(?:\s|$)/i.test(String(text ?? "").trim());
}

export function addressQuery(text) {
  if (/^\d+\s+[NS]\s*[, ]\s*\d+\s+[EW]$/i.test(text.trim())) return false;
  return /^\d+[a-z]?(?:-\d+[a-z]?)?\s+.*\p{L}/iu.test(text.trim()) &&
    !/^\d+\s+(?:km|mi|miles?|flights?|aircraft|planes?|ships?|satellites?|earthquakes?|fastest|highest|nearest|largest|closest)\b/i.test(text.trim());
}

export function placeSearchUrl(api, text, near, { suggest = false } = {}) {
  const params = new URLSearchParams({ q: text.slice(0, 100) });
  if (suggest) params.set("suggest", "true");
  if (near) params.set("near", `${Number(near.lat).toFixed(4)},${Number(near.lon).toFixed(4)}`);
  return `${api}/places?${params}`;
}

// Where an address pin came from and how sure it is, for the line under the address:
// OpenStreetMap, exact; or US Census, estimated along the block.
export function addressSource(properties = {}) {
  const source = String(properties.Source ?? "").replace(/\s*\(.*\)$/, "");
  const pin = properties.Pin ? String(properties.Pin).toLowerCase() : "";
  return [source, pin].filter(Boolean).join(", ");
}

// Resolve a place name to { name, lat, lon }. Many places share a name ("Apple Park" is a suburb in South
// Africa and parks in five US states), so when the caller knows roughly where the place is (`hint`, e.g.
// coordinates a connected app knows for a landmark) the match nearest the hint wins, and the hint
// itself is used when no match lies within `within` km or the geocoders are down. Without a hint the
// geocoders' best match is taken.
export async function resolvePlace(api, name, hint = null, { within = 40 } = {}) {
  const text = String(name ?? "").trim();
  const coordinate = /^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/.exec(text);
  if (coordinate && Math.abs(+coordinate[1]) <= 90 && Math.abs(+coordinate[2]) <= 180) return { name: text, lat: +coordinate[1], lon: +coordinate[2] };
  const address = addressQuery(text);
  const near = !address && usable(hint) ? { lat: Number(hint.lat), lon: Number(hint.lon) } : null;
  if (text.length < 2) {
    if (near) return { name: text || "There", ...near };
    throw new Error("Which place?");
  }
  let features = [];
  try {
    // An address is never moved to the hint, but the geocoders still look near it first.
    const data = await getJSON(placeSearchUrl(api, text, near ?? (address && usable(hint) ? hint : null)));
    features = (Array.isArray(data) ? data : data?.features ?? []).filter((f) => f?.geometry?.type === "Point");
  } catch (error) {
    if (near && error.status !== 422) return { name: text, ...near, approximate: true };
    throw new Error(error.status === 404 ? `I could not find a place called “${text}”.` : error.message);
  }
  if (address && (features.length !== 1 || !features[0].properties?.["Locality verified"])) {
    throw new Error("I could not confirm one building. Add the city and postal code, or choose a search result.");
  }
  if (!near && features[0]?.properties?.missing_number) {
    throw new Error(`House number ${features[0].properties.missing_number} is not on the map there. Check the address, or name the street alone.`);
  }
  const found = features.map((f) => ({ name: f.properties?.title ?? text, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], kind: address ? "address" : f.properties?.Kind, subtitle: f.properties?.subtitle }));
  if (near) {
    const best = found[0];
    if (best && (best.kind === "coordinates" || distanceKm(best, near) <= within)) return best;
    return { name: text, ...near, approximate: true };
  }
  if (!found.length) throw new Error(`I could not find a place called “${text}”.`);
  return found[0];
}
