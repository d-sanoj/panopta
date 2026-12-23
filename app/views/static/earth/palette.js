/** The logo's yellow, the one the interface uses; --accent in earth.css is the same. */
export const ACCENT = "#f4c14b";

// Colours for layers and for the kinds inside a layer. Each topic has its own family of hues (hazards
// warm, weather blue, nature green, air and space cyan and violet, ...), and the layers of a topic take
// turns through it, so two layers on at once rarely share a colour. The hues keep apart for the common
// kinds of colour blindness, and every icon has a dark halo, so they read on dark, light and satellite
// maps alike. Yellow is kept for the few things that are yellow (sunlight, solar power, news).

const FAMILIES = {
  "Hazards": ["#f2542d", "#e69f00", "#d94d8c", "#ff8a3d", "#e0567a", "#c47a3a", "#ff8787", "#f4a261"],
  "Weather": ["#56b4e9", "#3d8fe0", "#8fd3ff", "#6c7cf0", "#4fc3c8"],
  "Oceans & nature": ["#1db58a", "#5ccb5f", "#3fa7a0", "#9bd34a", "#2ec4b6"],
  "Flights & space": ["#4fd1e8", "#a78bfa", "#7c83fd", "#e2e8f0", "#c084fc", "#38bdf8"],
  "Transport": ["#14b8a6", "#5b8def", "#22d3ee", "#818cf8", "#34d399"],
  "Infrastructure": ["#b07cff", "#f59e0b", "#94a3b8", "#a3e635", "#f472b6"],
  "Cameras": ["#f472b6", "#fb7185", "#e879f9"],
  "Society": ["#fb923c", "#f43f5e", "#a78bfa", "#2dd4bf"],
  "News": ["#facc15", "#fdba74"],
  "Live radio & streams": ["#e879f9", "#f0abfc", "#c084fc"],
  "Street-level imagery": ["#38bdf8"],
  "Maps & imagery": ["#94a3b8"],
};
// Data Library layers are filed by family; they take the colours of the matching topic.
const LIBRARY = {
  events: "Hazards", environment: "Oceans & nature", infrastructure: "Infrastructure", cameras: "Cameras",
  movement: "Transport", weather: "Weather", imagery: "Maps & imagery",
};

// Layers people tend to turn on together get fixed colours that stay far apart, so earthquakes and
// disaster alerts, say, never come out the same red. The other layers of a topic take turns through
// what is left of its family.
export const PINNED = {
  "active-fires": "#f03e3e", earthquakes: "#e69f00", gdacs: "#d94d8c", "nws-alerts": "#faa2c1",
  "volcano-alerts": "#ff8787", cyclones: "#a78bfa", tsunami: "#2ec4b6", conflicts: "#c92a2a",
  flights: "#4fd1e8", satellites: "#e599f7", iss: "#e2e8f0", launches: "#f783ac",
  weather: "#56b4e9", lightning: "#ffe066", "power-plants": "#f472b6", "ship-transits": "#5b8def",
};

/** Gives every catalog layer its colour: a pinned one, or the next free one of its topic's family. */
export function assignColors(catalog) {
  const pinned = new Set(Object.values(PINNED));
  const used = new Map();
  for (const layer of catalog) {
    if (PINNED[layer.id]) {
      layer.color = PINNED[layer.id];
      continue;
    }
    const family = FAMILIES[layer.library_family ? LIBRARY[layer.library_family] : layer.category];
    if (!family) continue;
    const free = family.filter((color) => !pinned.has(color));
    const pool = free.length ? free : family;
    const turn = used.get(family) ?? 0;
    used.set(family, turn + 1);
    layer.color = pool[turn % pool.length];
  }
  return catalog;
}

// The kinds inside a layer, by their icon. One icon means one kind wherever it is used (a car is a
// vehicle crime or a road incident, both blue), so a legend reads the same across layers.
export const KIND_COLORS = {
  // Power by fuel, in the colours energy maps usually use.
  solar: "#ffd23f", turbine: "#8fd3ff", drop: "#3d8fe0", nuclear: "#b07cff", fire: "#ff8a3d",
  oil: "#c08552", coal: "#9aa3ad", geothermal: "#e0567a", leaf: "#5ccb5f", waste: "#a3a84a",
  // Hazards.
  tsunami: "#2ec4b6", quake: "#e69f00", cyclone: "#a78bfa", "cyclone-south": "#a78bfa", volcano: "#d6336c",
  flood: "#3d8fe0", drought: "#d4a373", landslide: "#b97a56", storm: "#6c7cf0", iceberg: "#bfe9ff",
  fog: "#9aa3ad", snow: "#e2e8f0", thermo: "#fb7185", industrial: "#94a3b8", aid: "#f472b6", wind: "#8fd3ff",
  // Crime.
  fist: "#f2542d", moneybag: "#e69f00", "house-break": "#a78bfa", car: "#3d8fe0", megaphone: "#f472b6",
  pill: "#2ec4b6", cart: "#facc15", bicycle: "#5ccb5f", knife: "#e0567a", crowd: "#fb923c", handbag: "#c084fc",
  // Roads.
  jam: "#f2542d", cone: "#ff8a3d", closure: "#e0567a", barrier: "#facc15", alert: "#e69f00",
  // Stops and vehicles.
  ship: "#3d8fe0", metro: "#a78bfa", tram: "#2ec4b6", train: "#fb923c", scooter: "#2ec4b6",
  // Space weather and pilot reports.
  "sun-flare": "#ff8a3d", cme: "#e879f9", geomag: "#5ccb5f", turbulence: "#fb923c", icing: "#8fd3ff",
  // Current weather.
  rain: "#3d8fe0", cloud: "#9aa3ad", weather: "#8fd3ff", sun: "#ffd23f",
};

/** The colour of a kind's icon, or the layer's own colour when the kind has none. */
export const kindColor = (glyph, fallback) => (glyph && KIND_COLORS[glyph]) || fallback;
