// What the search box can do: find a place by name, and switch one named layer on or off. The server reads the text
// (services/basic.py) and answers with places, layers or a notice; this file can only offer those two things. It is
// given four functions and nothing else, so no text can reach a tool, a filter or a script.

import { addressSource } from "./net.js";

export const STATUS = "Places, flights and layer switches";

export const PRESS_ENTER = "Press Enter to look it up.";
export const ADDRESS_NOTES = {
  found: "Confirm the city and street before flying.",
  missing: "That house number is not on the map. These are the closest matches for the street.",
};

export const isHouse = (feature) => Boolean(feature.properties?.["House number"] && "Locality verified" in feature.properties);

/** What a layer is really doing, in a few words: the switch and its data are two different things. */
export function layerState(st) {
  if (!st) return "Unavailable";
  if (!st.selected) return "Off";
  return { loading: "On · loading", updating: "On · updating", error: `On · not loading${st.error ? `: ${st.error}` : ""}`, stale: "On · last available data", zoom: "On · zoom in to see it" }[st.status] ?? "On";
}

/**
 * `lookUp(text, { submitted, signal })` asks the server; `layerOf(id)` reads one layer's state; `setLayer(id, on)`
 * works one switch; `flyToPlace(place)` moves the camera to one found place.
 * search() → { rows, note, pick }: rows to choose from, what to say, and the row Enter may use without a choice.
 */
export function createBasic({ lookUp, layerOf, setLayer, flyToPlace }) {
  const switchRow = (id, want = null) => {
    const st = layerOf(id);
    if (!st) return null;
    const on = want ?? !st.selected;
    return { kind: "layer", title: st.layer.name, sub: layerState(st), hint: on ? "Turn on" : "Turn off", run() {
      const was = layerOf(id).selected;
      if (setLayer(id, on) === false) return `${st.layer.name} is not available.`;
      // The switch is what changed. Whether the data arrives is shown by the layer itself.
      return was === on ? `${st.layer.name} was already switched ${on ? "on" : "off"}.` : `${st.layer.name} switched ${on ? "on" : "off"}.`;
    } };
  };
  const placeRow = (feature) => {
    const { title, subtitle, Zoom, Kind } = feature.properties;
    const [lon, lat] = feature.geometry.coordinates;
    // A house that was looked up says where its pin comes from, gets a pin and is not kept among the recent places.
    const address = isHouse(feature);
    const sub = address ? [subtitle, addressSource(feature.properties)].filter(Boolean).join(" · ") : subtitle;
    return { kind: "place", title, sub, hint: "Place", run: () => {
      flyToPlace({ title, sub, lon, lat, zoom: Number(Zoom) || 12, address, what: Kind });
      return address ? `Located ${title} · ${sub}` : `Going to ${title}.`;
    } };
  };

  return {
    async search(text, { submitted = false, signal } = {}) {
      let found;
      try {
        found = await lookUp(text, { submitted, signal });
      } catch (error) {
        if (error.name === "AbortError") throw error;
        return { rows: [], note: `The search failed: ${error.message}`, pick: null };
      }
      if (found.switch) {
        const row = switchRow(found.switch.layer, found.switch.on);
        return row ? { rows: [row], note: "", pick: row } : { rows: [], note: "That layer is not available.", pick: null };
      }
      const places = (found.places ?? []).filter((feature) => feature?.geometry?.type === "Point").map(placeRow);
      const switches = (found.layers ?? []).map((id) => switchRow(id)).filter(Boolean);
      const pick = Number.isInteger(found.exact) ? places[found.exact] ?? null : null;
      const rows = pick || places.length > switches.length ? [...places, ...switches] : [...switches, ...places];
      // While typing, only one quick service is asked: that it is down or knows nothing is no answer yet.
      const answer = rows.length ? ADDRESS_NOTES[found.address] ?? "Choose one of these." : "No place or layer has that name.";
      const note = found.notice ?? (submitted ? found.failed ?? (pick ? null : answer) : rows.length ? null : PRESS_ENTER) ?? "";
      return { rows, note, pick };
    },
  };
}
