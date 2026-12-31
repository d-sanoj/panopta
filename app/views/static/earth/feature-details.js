import { distanceKm } from "./net.js";
import { control } from "./controls.js";

const HIDDEN = new Set(["title", "subtitle", "photo", "Live HLS", "YouTube", "Live embed", "Live audio", "url", "Capture time", "Docked here"]);
const REGISTRATION = /^(?:icao address|mmsi|imo(?: number)?|norad id|registration|registered owner(?: country name)?|manufacturer|type|callsign|operator|country of registration|flag)$/i;
const TRACKING = /^(?:barometric |geometric )?(?:altitude|ground speed|vertical (?:speed|rate)|speed|track|heading|course|position(?: time)?|coordinates|bearing|distance|seconds since position|period|inclination|apogee|perigee|eccentricity)(?:$| \()/i;
const PRIMARY = /^(?:status|severity|magnitude|depth(?: \(km\))?|address|name|location|destination|next stop|docked at|part of|orbit|arrival|departure|advisory|temperature(?: \(.+\))?|wind speed(?: \(.+\))?|(?:event|observation) time(?: \(UTC\))?)$/i;

export function available(value) {
  return value !== null && value !== undefined && value !== "";
}

export function flightArrival(properties, coordinates, speed = Number(properties["Ground speed (kt)"]) * 0.514444, now = Date.now()) {
  const reported = properties["Estimated arrival"] ?? properties.Arrival ?? properties.ETA;
  if (available(reported)) return String(reported);
  const [lon, lat] = coordinates ?? [];
  const { _to_lon: toLon, _to_lat: toLat } = properties;
  if (properties["Barometric altitude (ft)"] === "ground" || speed < 55 ||
      ![lon, lat, toLon, toLat, speed].every(Number.isFinite)) return "Unavailable";
  const distance = distanceKm({ lon, lat }, { lon: toLon, lat: toLat });
  if (distance < 5 || distance > 15000) return "Unavailable";
  const arrival = new Date(now + distance * 1e6 / speed).toISOString();
  const day = arrival.slice(0, 10);
  return `Approx. ${arrival.slice(11, 16)} UTC${day !== new Date(now).toISOString().slice(0, 10) ? ` · ${day}` : ""}`;
}

export function flightSummary(properties, coordinates, speed) {
  return [
    ["Departure airport", properties.From || properties.Origin || properties._from_code || "Unknown"],
    ["Destination", properties.To || properties.Destination || properties._to_code || "Unknown"],
    ["Arrival", flightArrival(properties, coordinates, speed)],
  ];
}

export function featureDetails(properties, { aircraft = false, coordinates, registered = false, drawn = false } = {}) {
  const primary = aircraft ? flightSummary(properties, coordinates) : [];
  const tracking = [], registration = [], extra = [];
  for (const [key, value] of Object.entries(properties)) {
    if (!available(value) || key.startsWith("_") || HIDDEN.has(key)) continue;
    if (aircraft && /^(?:from|origin|to|destination|arrival|estimated arrival|eta)$/i.test(key)) continue;
    if ((aircraft || registered) && REGISTRATION.test(key)) registration.push([key, value]);
    else if (TRACKING.test(key)) tracking.push([key, value]);
    else if (!aircraft && PRIMARY.test(key) && primary.length < 4) primary.push([key, value]);
    else extra.push([key, value]);
  }
  // What a drawing stands for has its own fields, so none is known to be the main one: the first of them are shown at once.
  if (drawn) primary.push(...extra.splice(0, Math.max(0, 6 - primary.length)));
  return { primary, tracking, registration, extra };
}

export function detailRows(entries) {
  const list = document.createElement("dl");
  list.className = "props";
  for (const [name, value] of entries) {
    const label = document.createElement("dt");
    const field = document.createElement("dd");
    label.textContent = name;
    if (typeof value === "string" && /^https?:\/\//i.test(value)) {
      const link = document.createElement("a");
      link.href = value;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Open ↗";
      field.append(link);
    } else field.textContent = typeof value === "number" ? value.toLocaleString() : String(value);
    list.append(label, field);
  }
  return list;
}

export function detailSection(label, ...content) {
  const section = document.createElement("details");
  section.className = "feature-disclosure";
  const title = control("card.section", document.createElement("summary"));
  title.textContent = label;
  section.append(title, ...content);
  return section;
}
