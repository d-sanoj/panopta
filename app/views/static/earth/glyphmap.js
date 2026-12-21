// Which Minimal icon stands for a layer, and for one feature when a layer mixes kinds (a disaster feed
// that carries quakes, floods and fires; power plants by fuel). Pure data and rules, no Cesium, so the
// node tests can check every layer in the catalog. The shapes themselves are in minimal-glyphs.json.

// Layer id -> icon name, from the icon sheet. Families of layers that share an icon (satellite groups,
// TV genres, regional camera networks) are matched by the rules below instead of being listed.
export const LAYER_GLYPHS = {
  "airfields": "windsock", "runways": "plane", "osm-airfields": "plane", "us-airspace": "no-drone", "openaip-airspace": "no-drone", "railway-map": "train", "osm-railways": "train", "us-rail-network": "train", "railway-speeds": "speed", "railway-electrification": "bolt", "railway-signals": "stop", "railway-gauges": "train", "bus-routes": "stop", "osm-bus-routes": "stop", "transitland-routes": "stop", "ferry-routes": "ship", "pipelines": "pump", "osm-cables": "nodes", "official-boundaries": "index", "hiking-routes": "compass", "cycling-routes": "bicycle", "mtb-routes": "bicycle", "riding-routes": "compass", "skating-routes": "compass", "winter-routes": "snow", "cycling-map": "bicycle", "topo-map": "compass", "shipping-density": "ship",
    "acartia": "whale", "active-fires": "fire", "africa-crops": "leaf", "africa-water": "drop",
  "air-quality": "air", "air-sensors": "particles", "airport-delays": "clock", "airports": "plane",
  "ais": "ship", "alertca-cameras": "camera", "alpr": "camera", "ancient-places": "temple",
  "animal-tracking": "paw", "aprs": "radio-set", "aquatic-invasive-reports": "mussel", "argo-floats": "float",
  "atmospheric-co2": "molecule", "aurora": "aurora", "austin-cameras": "camera", "autobahn": "alert",
  "avalanche-danger": "snow", "baltic-ais": "ship", "belgian-rail": "train-clock", "bikeshare": "bicycle",
  "bird-migration-live": "broadcast", "bird-song": "bird", "birds": "bird", "british-bedrock": "globe",
  "british-stations": "stop", "buoys": "buoy", "california-traffic": "cone", "caltrans-cameras": "camera",
  "canada-active-fires": "fire", "canada-alerts": "alert", "canada-aqhi": "index", "canada-river-gauges": "gauge",
  "carbon-worldwide": "smoke", "catalonia-cameras": "camera", "cell-towers": "tower", "climate-stations": "thermo",
  "close-approaches": "meteor-orbit", "clouds": "cloud", "commons-photos": "photo", "commons-ships": "ship",
  "conflicts": "swords", "conflicts-live": "burst", "copernicus-ems": "assess", "coral-bleaching": "fish",
  "cyclone-forecasts": "cyclone", "cyclones": "cyclone", "dams": "dam", "datacenters": "server",
  "deep-space-network": "broadcast", "delhi-transit": "stop", "denmark-ais-archive": "broadcast", "drone-airspace": "no-drone",
  "earth-night-lights": "stars", "earth-photos": "photo", "earth-search": "photo", "earthquakes": "quake",
  "earthscope-seismic-stations": "seismo", "ecmwf-wind": "wind", "ember-electricity": "chart", "emergency-squawks": "siren",
  "emsc-quakes": "quake", "england-highways": "car", "ercot": "pylon", "esri-imagery": "photo",
  "estonia-road-cameras": "camera", "europe-grid": "pylon", "europe-power": "pie", "europe-warnings": "alert",
  "ev-chargers": "plug", "finland-cameras": "camera", "finland-traffic": "speed", "finnish-port-calls": "ship",
  "fire-perimeters": "fire", "fireballs": "meteor", "fishing-vessels": "fish", "flights": "plane",
  "flood-hazard-100y": "flood", "food-security": "aid", "forest-cover-loss": "tree", "france-fuel": "pump",
  "french-rail-stations": "train", "g-airmets": "icing", "gbif-occurrences": "tree", "gdacs": "alert",
  "gdelt": "news", "gdp-ocean-drifters": "drifter", "geonet-volcano-cameras": "camera", "german-rivers": "gauge",
  "germany-warnings": "alert", "gfs-wind": "wind", "gibs": "photo", "gliders": "glider",
  "global-tide-gauges": "tide", "global-volcanoes": "volcano-dormant", "glofas-floods": "flood", "glofas-floods-later": "flood",
  "glofas-points": "gauge-forecast", "gnss-interference": "radio-block", "goes-lightning": "bolt", "google-news": "pin-news",
  "gps-traces": "trace", "gravitational-waves": "trace", "hawaii-coastal-currents": "drifter", "historical-tsunamis": "tsunami-origin",
  "home-seismometers": "seismo", "hong-kong-cameras": "camera", "houston-cameras": "camera", "hydrothermal-vents": "bubble",
  "icebergs": "iceberg", "iceland-cameras": "camera", "india-earthquake-reports": "broadcast", "india-live-darshan": "broadcast",
  "installations": "shield", "internet-censorship": "radio-block", "internet-outages": "outage", "ionosphere": "globe",
  "ireland-warnings": "alert", "iss": "satellite", "japan-quakes": "quake", "jtwc": "cyclone-alert",
  "kartaview": "photo", "king-county-cameras": "camera", "landslides": "landslide", "languages": "speech",
  "launches": "rocket", "library-amsterdam-traffic-cameras": "camera", "library-eia-power-plants": "plant", "library-epa-superfund-sites": "hazmat",
  "library-epa-toxic-release-facilities": "smoke", "library-epc-england-wales": "home-energy", "library-gdacs-disaster-alerts": "alert", "library-gvp-holocene-volcanoes": "volcano-dormant",
  "library-imf-portwatch-chokepoints": "strait", "library-imf-portwatch-disruptions": "crane", "library-noaa-tide-stations": "tide", "library-ntad-national-bridges": "bridge",
  "library-wri-global-power-plants": "plant", "lightning": "bolt", "live-radio": "radio-set", "london-cameras": "camera",
  "london-roadworks": "barrier", "magnetic-observatories": "magnet", "magnetic-poles": "compass", "marine-forecast": "tide",
  "marine-life": "fish", "maritime-zones": "strait", "maryland-cameras": "camera", "metar": "windsock",
  "meteor-archive": "meteor", "meteor-showers": "radiant", "meteorites": "meteorite", "meteors": "meteor",
  "military-flights": "plane", "moon": "moon", "nasa-isslive": "satellite", "natural-events": "event",
  "ndw-speeds": "speed", "neutrinos": "neutrino", "neutron-monitors": "radiation", "news-tv": "tv",
  "night-radiance": "stars", "night-sky": "stars", "norway-ships": "ship", "nps-webcams": "camera",
  "nsw-cameras": "camera", "nsw-fires": "fire", "nws-alerts": "alert", "nz-cameras": "camera",
  "nz-quakes": "quake", "nz-volcanoes": "volcano", "ocean-audio": "broadcast", "ocean-floor": "drop",
  "ocean-gliders": "glider", "ocean-live": "broadcast", "open-sky": "plane", "orbital-fireballs": "meteor-orbit",
  "osm-power-network": "pylon", "osm-routing": "compass", "overture": "globe", "panoramax": "photo",
  "parks-live": "broadcast", "pilot-reports": "bubble", "polar-cameras": "camera", "ports": "crane",
  "ports-live": "broadcast", "power-plants": "plant", "purpleair": "sensor", "radiation": "radiation",
  "radio": "broadcast", "radio-spots": "broadcast", "rail": "train", "rain-radar": "rain",
  "reearth": "globe", "reliefweb": "aid", "restricted-airspace": "no-drone", "ripe-atlas": "probe",
  "river-forecasts": "gauge-forecast", "river-gauges": "gauge", "rivers-and-lakes": "drop", "road-traffic": "jam",
  "roman-empire": "temple", "route-collectors": "nodes", "sat-debris": "burst", "satellite-floods": "flood",
  "satellites": "satellite", "satnogs": "dish", "scooters": "scooter", "sdr": "plane",
  "sea-ice": "iceberg", "sea-marks": "buoy", "sea-temperature": "thermo", "settlement-extent": "crowd",
  "ship-transits": "ship", "shipwrecks": "wreck", "sigmets": "turbulence", "singapore-cameras": "camera",
  "ski-pistes": "snow", "sky-cameras": "broadcast", "smoke-plumes": "smoke", "solar-eclipses": "sun",
  "solar-measurements": "solar-wind", "solar-radio-absorption": "radio-block", "solar-storms": "sun-flare", "sondes": "balloon",
  "space-broadcasts": "broadcast", "spain-cameras": "camera", "submarine-cables": "nodes", "surface-water-satellite": "drop",
  "tallinn-cameras": "camera", "tectonic-plate-boundaries": "quake", "tempo-no2": "smoke", "texas-cameras": "camera",
  "tides": "tide", "tor-relays": "onion", "transit": "tram", "tsunami": "tsunami",
  "uk-carbon": "smoke", "uk-crime": "siren", "uk-floods": "flood", "us-drought": "drought",
  "us-grid": "pylon", "us-protected-forest-areas": "tree", "usgs-cameras": "camera", "usgs-magnetic-observatories": "magnet",
  "volcanic-so2": "volcano", "volcano-alerts": "volcano", "volcano-cameras": "camera", "wa-ferries": "ship",
  "washington-cameras": "camera", "water-quality-samples": "flask", "weather": "weather", "weather-stations": "weather",
  "whale-buoys": "whale", "wikidata-wrecks": "wreck", "wikipedia": "wiki", "wildlife": "paw",
  "wildlife-live": "broadcast", "wind-turbines": "turbine", "windy-webcams": "camera", "world-cameras": "camera",
  "world-news": "globe", "world-radar": "rain", "worldcover": "leaf", "worldpop": "crowd",
  "youtube-live": "camera",
};

const RULES = [
  [/^sat-debris$/, "burst"], [/^sat-/, "satellite"], [/^tv-/, "tv"], [/^ghostmaps-/, "swords"],
  [/-cameras$/, "camera"], [/-wind$/, "wind"], [/^glofas-/, "flood"],
];

// A layer the sheet does not cover yet still gets an icon that says what kind of thing it is.
const BY_CATEGORY = {
  "Flights & space": "satellite", Hazards: "alert", Transport: "car", Cameras: "camera", Weather: "weather",
  "Oceans & nature": "drop", "Maps & imagery": "globe", "Street-level imagery": "photo", News: "news",
  Infrastructure: "pylon", "Live TV & radio": "broadcast", Society: "crowd",
};
const BY_FAMILY = { imagery: "photo", environment: "leaf", infrastructure: "nodes", cameras: "camera", events: "event", movement: "speed", weather: "weather" };

export function glyphFor(layer) {
  if (!layer) return "globe";
  const known = LAYER_GLYPHS[layer.id];
  if (known) return known;
  for (const [pattern, name] of RULES) if (pattern.test(layer.id)) return name;
  return BY_FAMILY[layer.library_family] ?? BY_CATEGORY[layer.category] ?? "globe";
}

// --- Sub-types ---------------------------------------------------------------------------------
// Each list is tried in order and the first match wins, so the more specific words come first
// ("lane closure" before "closure", "tropical cyclone" before "storm").
const HAZARD = [
  [/tsunami/, "tsunami", "Tsunami"], [/earthquake|\bquake|seismic/, "quake", "Earthquake"], [/cyclone|hurricane|typhoon|tropical/, "cyclone", "Tropical cyclone"],
  [/volcan|eruption/, "volcano", "Volcano"], [/wild ?fire|bush ?fire|forest fire|\bfires?\b/, "fire", "Wildfire"], [/flood/, "flood", "Flood"],
  [/drought/, "drought", "Drought"], [/landslide|mudslide|mass movement/, "landslide", "Landslide"], [/severe storm|storm|tornado|thunder/, "storm", "Storm"],
  [/sea and lake ice|iceberg|\bice\b/, "iceberg", "Ice"], [/dust|haze|smoke/, "fog", "Dust or smoke"], [/snow|blizzard|winter/, "snow", "Snow"],
  [/temperature|heat ?wave|cold wave|extreme heat/, "thermo", "Heat or cold"], [/industrial|explosion|chemical|technological/, "industrial", "Industrial"],
  [/humanitarian|epidemic|conflict|refugee|famine/, "aid", "Humanitarian"], [/\bwind/, "wind", "Wind"],
];
const FUEL = [
  [/nuclear/, "nuclear", "Nuclear"], [/coal|lignite/, "coal", "Coal"], [/solar|photovoltaic/, "solar", "Solar"], [/wind/, "turbine", "Wind"],
  [/hydro|water|tidal|wave/, "drop", "Hydro"], [/geotherm/, "geothermal", "Geothermal"], [/biomass|biofuel|biogas|wood/, "leaf", "Biomass"],
  [/waste/, "waste", "Waste"], [/\boil\b|petroleum|diesel|petcoke/, "oil", "Oil"], [/gas/, "fire", "Gas"],
];
const CRIME = [
  [/violen|sexual/, "fist", "Violence"], [/robbery/, "moneybag", "Robbery"], [/burglary/, "house-break", "Burglary"], [/vehicle/, "car", "Vehicle crime"],
  [/anti-social|antisocial/, "megaphone", "Anti-social behaviour"], [/drug/, "pill", "Drugs"], [/shoplifting/, "cart", "Shoplifting"], [/bicycle/, "bicycle", "Bicycle theft"],
  [/criminal damage|arson/, "fire", "Damage and arson"], [/weapon/, "knife", "Weapons"], [/public order/, "crowd", "Public order"], [/theft/, "handbag", "Theft"],
];
const ROAD = [
  [/\bjam|stau|congestion|queue|slow traffic/, "jam", "Traffic jam"], [/lane/, "cone", "Lane closure"], [/clos|sperrung|blocked/, "closure", "Road closed"],
  [/roadwork|works|baustelle|construction|maintenance/, "barrier", "Roadworks"], [/incident|accident|unfall|collision|crash|breakdown/, "car", "Incident"],
  [/hazard|warning|gefahr|danger/, "alert", "Hazard"],
];
const STOP = [[/ferry|pier/, "ship", "Ferry"], [/metro|underground|subway/, "metro", "Metro"], [/tram|light rail/, "tram", "Tram"], [/rail|station|train/, "train", "Rail"]];
const VEHICLE = [[/scooter/, "scooter", "Scooter"], [/bike|bicycle|cycle/, "bicycle", "Bike"]];
const SPACE_WEATHER = [[/flare/, "sun-flare", "Solar flare"], [/coronal|\bcme\b/, "cme", "Coronal mass ejection"], [/geomagnetic|storm/, "geomag", "Geomagnetic storm"]];
const PILOT = [[/turb/, "turbulence", "Turbulence"], [/\bic(e|ing)\b/, "icing", "Icing"]];

export const SUBTYPE_SETS = {
  gdacs: HAZARD, "natural-events": HAZARD, "copernicus-ems": HAZARD,
  "library-gdacs-disaster-alerts": HAZARD, "library-nasa-eonet-events": HAZARD,
  "power-plants": FUEL, "library-eia-power-plants": FUEL, "library-wri-global-power-plants": FUEL,
  "uk-crime": CRIME, autobahn: ROAD, "london-roadworks": ROAD, "california-traffic": ROAD,
  "british-stations": STOP, scooters: VEHICLE, "solar-storms": SPACE_WEATHER, "pilot-reports": PILOT,
};
// Storm layers turn their spiral the other way south of the equator.
const HEMISPHERE = new Set(["cyclones", "jtwc", "gdacs", "cyclone-forecasts"]);
// The words a feed puts its kind in. Titles and subtitles come first because most feeds use them.
const TEXT_KEYS = ["title", "subtitle", "Fuel", "Primary fuel", "Type", "Category", "Event", "Event type", "Kind", "Stop type", "Hazard"];

function textOf(properties) {
  let text = "";
  for (const key of TEXT_KEYS) if (properties[key] != null) text += ` ${properties[key]}`;
  return text.toLowerCase();
}

function currentWeather(properties) {
  const number = (prefix) => {
    const key = Object.keys(properties).find((name) => name.startsWith(prefix));
    const value = Number(key ? properties[key] : NaN);
    return Number.isFinite(value) ? value : null;
  };
  const rain = number("Precipitation"), cloud = number("Cloud Cover"), temperature = number("Temperature");
  if (rain === null && cloud === null) return null;
  if (rain > 0) return temperature !== null && temperature <= 0 ? "snow" : "rain";
  if (cloud >= 80) return "cloud";
  return cloud >= 25 ? "weather" : "sun";
}

const WEATHER_LABELS = { rain: "Rain", snow: "Snow", cloud: "Cloudy", weather: "Partly cloudy", sun: "Clear" };

/**
 * The kind of one feature, for layers that mix kinds (fuel, hazard, crime, ...): its icon and its
 * name, or null when the layer's own icon is right for it. Its colour comes from palette.js.
 */
export function featureKind(layerId, properties = {}, latitude = 0) {
  let glyph = null, label = null;
  if (layerId === "weather") {
    glyph = currentWeather(properties);
    label = glyph && WEATHER_LABELS[glyph];
  } else {
    const rules = SUBTYPE_SETS[layerId];
    if (rules) {
      const text = textOf(properties);
      const rule = rules.find(([pattern]) => pattern.test(text));
      if (rule) [, glyph, label] = rule;
    }
  }
  if (HEMISPHERE.has(layerId) && latitude < 0 && (glyph ?? LAYER_GLYPHS[layerId]) === "cyclone") glyph = "cyclone-south";
  return glyph ? { glyph, label: label ?? null } : null;
}

/** Whether a layer mixes kinds that get their own icons and colours. */
export const hasKinds = (layerId) => layerId === "weather" || Boolean(SUBTYPE_SETS[layerId]);

/** The icon for one feature, or null when the layer's own icon is right for it. */
export function featureGlyph(layerId, properties = {}, latitude = 0) {
  return featureKind(layerId, properties, latitude)?.glyph ?? null;
}
