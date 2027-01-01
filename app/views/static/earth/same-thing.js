// Finds a selected thing again in newer data. A refresh brings new objects for the same bus, train, ship or balloon,
// usually at another place, and the selection mark has to go along with the right one. Plain functions, no Cesium.

import { distanceKm } from "./net.js";

// What a source calls one single thing. With one of these nothing has to be guessed.
const IDS = ["ICAO address", "NORAD ID", "MMSI", "Vehicle ID", "_vehicle", "_observation_id", "_event_id", "Platform ID"];
const MOVES = /^(Track|Course|Heading|Speed|Ground speed) \(/;
const FAR_KM = 200; // the only thing of its name may have come this far since the last answer (a hidden tab refreshes late)
const NEAR_KM = 25; // one of several of the same name, such as the trains of one line

/** What names this very thing in every answer, or null when its source gives no such name. */
export function identityOf(feature) {
  const p = feature?.properties ?? {};
  for (const name of IDS) if (p[name] !== undefined && p[name] !== null && p[name] !== "") return `${name}:${p[name]}`;
  return feature?.id !== undefined && feature.id !== null && feature.id !== "" ? `id:${feature.id}` : null;
}

const spotOf = (feature) => (feature?.geometry?.type === "Point" ? feature.geometry.coordinates : null);

/** The very same thing at the very same place. */
export function sameSpot(a, b) {
  if (a === b) return true;
  const here = a?.geometry?.coordinates, there = b?.geometry?.coordinates;
  return a?.properties?.title === b?.properties?.title && here?.[0] === there?.[0] && here?.[1] === there?.[1] && identityOf(a) === identityOf(b);
}

/** `feature` as it is in `features` now, or null when it is no longer there. */
export function findAgain(feature, features) {
  if (!feature || !features?.length) return null;
  if (features.includes(feature)) return feature;
  const id = identityOf(feature), title = feature.properties?.title, from = spotOf(feature);
  const alike = features.filter((other) => (id ? identityOf(other) === id : title && other.properties?.title === title && !identityOf(other)));
  const still = alike.find((other) => sameSpot(feature, other));
  if (still || !alike.length) return still ?? null;
  if (!from) return alike.length === 1 ? alike[0] : null;
  let nearest = null, least = Infinity;
  for (const other of alike) {
    const to = spotOf(other);
    const km = to ? distanceKm({ lon: from[0], lat: from[1] }, { lon: to[0], lat: to[1] }) : Infinity;
    if (km < least) { least = km; nearest = other; }
  }
  if (id) return nearest;
  if (alike.length === 1) return least <= FAR_KM ? nearest : null;
  // Several of one name: only what moves can be the same thing at another place. Another warning or quake is another one.
  return least <= NEAR_KM && Object.keys(feature.properties).some((name) => MOVES.test(name)) ? nearest : null;
}
