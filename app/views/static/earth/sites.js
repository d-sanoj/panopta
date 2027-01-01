// What stands at a dot on the map: how large it is on the ground, how near to go to see it, and whether its true
// outline can be asked for. A dot says where something is; from close by there would be only bare land under it.
// Numbers and tables only, so it can be tested without a globe.

import { boundsOf } from "./bounds.js";
import { VESSEL_LAYERS } from "./bridge.js";

const RAD = Math.PI / 180, EARTH = 6371000;
const NAUTICAL_MILE = 1852;

// Things with a shape of their own in OpenStreetMap or, for figures about a whole country, a border: the kinds of
// /api/v1/outline. `range` is how near to go while the outline is on its way.
const OUTLINED = {
  airport: { range: 6500, radius: 400, layers: ["airports", "airport-delays", "airfields"] },
  dam: { range: 2200, radius: 120, layers: ["dams"] },
  power: { range: 3000, radius: 200, layers: ["power-plants", "library-us-power-plants", "library-world-power-plants"] },
  datacenter: { range: 1100, radius: 80, layers: ["datacenters"] },
  military: { range: 5000, radius: 300, layers: ["installations"] },
  port: { range: 4500, radius: 300, layers: ["ports"] },
  station: { range: 1100, radius: 80, layers: ["british-stations", "french-rail-stations", "belgian-rail"] },
  launch: { range: 2600, radius: 150, layers: ["launches"] },
  historic: { range: 900, radius: 60, layers: ["ancient-places"] },
  country: { range: 2.4e6, radius: 0, layers: ["ember-electricity", "internet-censorship", "europe-power"] },
};
// Reported for an area and not for one spot: news from a town, a quake somewhere under it, a fire inside one satellite
// pixel. The mark is as wide as that, so that nobody takes the field in its middle for the place itself.
const WIDE = [
  { range: 60000, radius: 5000, layers: ["earthquakes", "emsc-quakes", "japan-quakes", "nz-quakes", "india-earthquake-reports", "historical-tsunamis"] },
  { range: 5000, radius: 500, layers: ["active-fires", "canada-active-fires"] },
  { range: 24000, radius: 2500, layers: ["gdelt", "conflicts", "google-news", "ghostmaps-cip", "ghostmaps-cip-30d", "ghostmaps-border-crisis", "ghostmaps-iran-cip", "ghostmaps-iran-kinetic"] },
  { range: 17000, radius: 2500, layers: ["global-volcanoes", "nz-volcanoes", "volcano-alerts", "library-smithsonian-volcanoes"] },
  { range: 130000, radius: 15000, layers: ["languages", "natural-events", "gdacs", "tsunami", "library-gdacs-alerts", "library-eonet-events", "library-shipping-chokepoints"] },
  { range: 350000, radius: 40000, layers: ["uk-carbon", "ercot", "marine-forecast"] },
];
/** Layers whose things move or fly: a mark on the ground would stay behind. */
const MOVING = new Set([...VESSEL_LAYERS, "transit", "rail", "gliders", "sondes", "iss", "nasa-isslive", "solar-storms", "earth-photos", "aurora"]);
/** Tiles that are a picture of numbers; /api/v1/density tells the number at a spot. */
export const DENSITY_LAYERS = new Set(["ship-transits", "shipping-density", "worldpop", "worldcover"]);

const SITES = new Map();
for (const [outline, { layers, ...site }] of Object.entries(OUTLINED)) for (const id of layers) SITES.set(id, { ...site, outline });
for (const { layers, ...site } of WIDE) for (const id of layers) SITES.set(id, site);
const PLAIN = { range: 2500, radius: 90 };

const MOVES = /^(Track|Course|Heading|Speed|Ground speed) \(/;
const number = (value) => { const found = Number.parseFloat(value); return Number.isFinite(found) && found > 0 ? found : null; };

/** { range, radius, wide?, outline? }: metres to stand off, metres of ground to mark (0 for none; `wide` for the other
 * axis of something longer than broad), and the kind of outline to ask for. */
export function siteOf(layer, feature) {
  const p = feature?.properties ?? {};
  if (layer?.drawn) return { ...PLAIN, radius: 0 }; // a connected app has drawn it its own way
  if (layer?.category === "Cameras") return { range: 450, radius: 0, pitch: -22 }; // its field of view is drawn
  if (layer?.id === "navigation-marks") return { range: 160, radius: 5 }; // two metres of buoy on open water
  if (MOVING.has(layer?.id) || Object.keys(p).some((key) => MOVES.test(key))) return { ...PLAIN, radius: 0 };
  if (layer?.id === "icebergs" && number(p["Length (nmi)"])) {
    const long = number(p["Length (nmi)"]) * NAUTICAL_MILE / 2, wide = (number(p["Width (nmi)"]) ?? number(p["Length (nmi)"])) * NAUTICAL_MILE / 2;
    return { range: long * 6, radius: long, wide };
  }
  // A burnt area is given as a number: a circle of that size shows how much land it is.
  const hectares = layer?.id === "nsw-fires" && /\bha\b/.test(p.Size ?? "") ? number(String(p.Size).replaceAll(",", "")) : null;
  if (hectares) { const radius = Math.max(60, Math.sqrt(hectares * 10000 / Math.PI)); return { range: Math.max(2500, radius * 6), radius }; }
  return SITES.get(layer?.id) ?? PLAIN;
}

/** The name to look for: some layers write a figure behind a country, after a colon, or a mission behind a rocket. */
export const siteName = (feature) => String(feature?.properties?.title ?? "").split(/:\s|\s\|\s/)[0].trim().slice(0, 100);

/** A ring of [lon, lat] around a spot, `long` metres from north to south and `wide` from east to west (half of each). */
export function circle(lon, lat, long, wide = long, points = 72) {
  const ring = [];
  for (let i = 0; i <= points; i++) {
    const turn = (i % points) / points * 2 * Math.PI, north = Math.cos(turn) * long / EARTH, east = Math.sin(turn) * wide / EARTH;
    const y = Math.max(-89.9, Math.min(89.9, lat + north / RAD));
    ring.push([lon + east / RAD / Math.max(0.01, Math.cos(y * RAD)), y]);
  }
  return ring;
}

/** The box around any GeoJSON geometry, [west, south, east, north]. */
export function boxOf(geometry) {
  const points = [];
  const walk = (part) => { if (typeof part?.[0] === "number") points.push(part); else part?.forEach?.(walk); };
  walk(geometry?.coordinates);
  return boundsOf(points, 0);
}

/** Where to look at a box from: { lon, lat, range, pitch }. Small things are seen at a slant, countries from above.
 * `fov` is the vertical field of view in radians, `least` how near it may go. */
export function framing([west, south, east, north], { fov = 1, aspect = 1.6, least = 400 } = {}) {
  const span = west <= east ? east - west : east + 360 - west;
  const lat = (south + north) / 2, middle = west + span / 2, lon = middle > 180 ? middle - 360 : middle;
  const tall = (north - south) * RAD * EARTH, broad = span * RAD * EARTH * Math.cos(lat * RAD);
  const half = Math.tan(fov / 2);
  const range = Math.min(2.2e7, Math.max(least, 1.35 * Math.max(tall / 2 / half, broad / 2 / (half * aspect))));
  return { lon, lat, range, pitch: range > 8e5 ? -89 : range > 60000 ? -65 : -45 };
}

/** Whether going to a view brings somebody nearer. Whoever stands that near already, with the thing in sight, is left where
 * they are: a click on a cable that crosses an ocean must not throw them out into space. */
export const bringsNearer = (distance, range, inSight) => !inSight || distance > range * 1.25;

/**
 * What a click on a heat map means. `rows` are its points as [lon, lat, value], `reach` how many degrees of latitude the
 * pointer covers. Null away from every point; else { nearest, count, box }: the row under the pointer, how many share
 * the spot, and the box around them.
 */
export function heatUnder(rows, lon, lat, reach) {
  const squeeze = Math.max(0.05, Math.cos(lat * RAD)), found = [];
  let nearest = -1, best = Infinity;
  for (let i = 0; i < rows.length; i++) {
    const dy = rows[i][1] - lat;
    if (dy > reach || dy < -reach) continue;
    const dx = (((rows[i][0] - lon + 540) % 360) - 180) * squeeze, away = Math.hypot(dx, dy);
    if (away > reach) continue;
    found.push(rows[i]);
    if (away < best) { best = away; nearest = i; }
  }
  return nearest < 0 ? null : { nearest, count: found.length, box: boundsOf(found, 0) };
}
