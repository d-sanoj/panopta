// A photo of one particular aircraft (by its ICAO address) from Planespotters.net's public photo API.
//
// Asked from the visitor's browser, not this server: Planespotters refuses server requests whose
// User-Agent names no contact, and asks that each thumbnail be shown with its photographer credited and
// linked to the photo's page. Only images on Planespotters' own image host and links to its own pages
// are accepted, so nothing else is ever shown or linked. Pure apart from `photoFor`'s one request.
// The checks follow God's Eye View's src/data/planespottersPhoto.js (MIT).
import { getJSON } from "./net.js";

export const PHOTOS_API = "https://api.planespotters.net/pub/photos/hex/";
const IMAGE_HOST = "plnspttrs.net";
const PAGE_HOST = "www.planespotters.net";

function httpsOn(value, ok) {
  try {
    const url = new URL(String(value));
    return url.protocol === "https:" && ok(url.hostname.toLowerCase()) ? url.href : null;
  } catch {
    return null;
  }
}

const imageUrl = (value) => httpsOn(value, (host) => host === IMAGE_HOST || host.endsWith(`.${IMAGE_HOST}`));
const pageUrl = (value) => httpsOn(value, (host) => host === PAGE_HOST);
const size = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null);

/** The first usable photo in a Planespotters answer: { src, width, height, photographer, link }, or null. */
export function readPhoto(payload) {
  for (const photo of Array.isArray(payload?.photos) ? payload.photos : []) {
    const link = pageUrl(photo?.link);
    if (!link) continue;
    for (const thumb of [photo.thumbnail_large, photo.thumbnail]) {
      const src = imageUrl(thumb?.src);
      if (!src) continue;
      const credit = typeof photo.photographer === "string" ? photo.photographer.trim().slice(0, 80) : "";
      return { src, width: size(thumb.size?.width), height: size(thumb.size?.height), photographer: credit, link };
    }
  }
  return null;
}

const remembered = new Map();

/** The photo of the aircraft with ICAO address `hex`, or null when Planespotters has none. Throws when it cannot be asked. */
export async function photoFor(hex) {
  const id = String(hex ?? "").toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(id)) return null;
  if (remembered.has(id)) return remembered.get(id);
  const photo = readPhoto(await getJSON(PHOTOS_API + id, { credentials: "omit", signal: AbortSignal.timeout(10000) }));
  remembered.set(id, photo);
  if (remembered.size > 300) remembered.delete(remembered.keys().next().value);
  return photo;
}
