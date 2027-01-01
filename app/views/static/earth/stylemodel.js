// How a point layer can be drawn and which way suits it best: the drawing styles, each layer's
// recommended order, reading a value off a feature, colour ramps, and the binning behind clusters,
// hexagons and heat maps. Pure functions with no Cesium, so the style worker and the node tests can
// load them; styles.js does the drawing.

export const STYLE_NAMES = {
  icon: "Icon markers",
  size: "Size by value",
  label: "Value chips",
  fade: "Fade by age",
  ring: "Ground rings",
  pulse: "Pulse on newest",
  column: "Columns by value",
  altitude: "Height stems",
  cluster: "Clusters with counts",
  hexcount: "Bubbles by count",
  hexvalue: "Bubbles by average value",
  heat: "Heat map",
  hex3d: "3D hexagons by count",
  aurora: "Animated forecast curtains",
};
// Styles that replace the markers with a summary of many of them.
export const AGGREGATE = new Set(["cluster", "hexcount", "hexvalue", "heat", "hex3d", "aurora"]);
// Styles that need a number on each feature.
const NEEDS_VALUE = new Set(["size", "ring", "column", "altitude", "hexvalue", "aurora"]);
// Views from the design that are drawn the same way here: a heading arrow is the icon style (moving
// things already turn to their course), and a smooth surface is the heat map.
const ALIAS = { heading: "icon", surface: "heat", trail: "icon", track: "icon", cone: "icon" };

// A plan with hexvalue summarizes a measurement. The optional field pins its feed key when the display label differs.
// A view that is not a point style here (areas, lines, image overlays, a timeline) is how the layer
// already draws, so it is left out of the menu.
export const PLANS = {
  "acartia": [["heat","cluster","fade"],null,"",0,1,0,"seq"],
  "active-fires": [["heat","hexcount","fade","icon"],"Fire power","MW",1,300,0,"heat"],
  "africa-crops": [["raster"],null,"",0,1,0,"green"],
  "africa-water": [["raster"],null,"",0,1,0,"water"],
  "air-quality": [["label","hexvalue","icon"],"Us Aqi","",10,180,0,"aq"],
  "air-sensors": [["hexvalue","surface","icon"],"PM2.5","µg/m³",2,90,0,"aq"],
  "airport-delays": [["label","pulse","icon"],"Delay","min",15,180,0,"heat"],
  "airports": [["icon","cluster","size"],"Size","",1,2,0,"seq"],
  "alertca-cameras": [["cone","cluster","icon"],null,"",0,1,0,"seq"],
  "alpr": [["cone","cluster","heat"],null,"",0,1,0,"seq"],
  "ancient-places": [["icon","cluster"],null,"",0,1,0,"seq"],
  "aquatic-invasive-reports": [["hexcount","heat","icon"],null,"",0,1,0,"seq"],
  "argo-floats": [["icon","trail","cluster"],null,"",0,1,0,"seq"],
  "atmospheric-co2": [["label","hexvalue","icon"],"CO₂","ppm",425,428,1,"seq","Latest monthly mean (ppm)"],
  "aurora": [["aurora","surface","hexvalue","heat"],"Probability","%",5,90,0,"aurora"],
  "austin-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "autobahn": [["icon","pulse","label"],"Delay","min",5,60,0,"heat"],
  "avalanche-danger": [["fill","label"],"Danger","",1,5,0,"heat"],
  "baltic-ais": [["heading","trail","heat"],"Speed","kt",0,25,0,"speed"],
  "belgian-rail": [["icon","label"],"Delay","min",0,25,0,"heat"],
  "bikeshare": [["size","label","icon"],"Bikes free","",0,30,0,"seq"],
  "bird-migration-live": [["icon"],null,"",0,1,0,"seq"],
  "bird-song": [["hexcount","icon","cluster"],null,"",0,1,0,"green"],
  "birds": [["cluster","label","icon"],"Count","birds",1,60,0,"seq"],
  "british-bedrock": [["raster"],null,"",0,1,0,"seq"],
  "british-stations": [["cluster","icon"],null,"",0,1,0,"seq"],
  "buoys": [["hexvalue","label","icon"],"Wave height","m",0.3,6,1,"water","Significant wave height (m)"],
  "california-traffic": [["icon","cluster"],null,"",0,1,0,"seq"],
  "caltrans-cameras": [["cone","cluster","icon"],null,"",0,1,0,"seq"],
  "canada-active-fires": [["size","icon","ring"],"Fire size","ha",1,50000,0,"heat"],
  "canada-alerts": [["fill","outline","label"],"Severity","",1,4,0,"heat"],
  "canada-aqhi": [["label","hexvalue","icon"],"AQHI","",1,10,0,"aq"],
  "canada-river-gauges": [["cluster","icon"],null,"",0,1,0,"seq"],
  "catalonia-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "cell-towers": [["hexcount","cluster","ring"],"Range","m",200,3000,0,"seq"],
  "climate-stations": [["hexcount","cluster","icon"],null,"",0,1,0,"seq"],
  "close-approaches": [["track","label","timeline"],"Diameter","km",0,2,2,"seq"],
  "clouds": [["raster","timeline"],null,"",0,1,0,"seq"],
  "commons-photos": [["cluster","icon"],null,"",0,1,0,"seq"],
  "commons-ships": [["cluster","icon"],null,"",0,1,0,"seq"],
  "conflicts": [["heat","hexcount","fade"],null,"",0,1,0,"heat"],
  "conflicts-live": [["icon","fade","cluster"],null,"",0,1,0,"heat"],
  "copernicus-ems": [["icon","pulse"],null,"",0,1,0,"seq"],
  "coral-bleaching": [["raster","fill"],"Alert level","",0,5,0,"heat"],
  "country-population": [["fill","outline"],"Population","people",0,1500000000,0,"heat"],
  "cyclone-forecasts": [["track","outline","timeline"],"Wind","kt",35,140,0,"heat"],
  "cyclones": [["icon","ring","label"],"Wind","kt",35,140,0,"heat"],
  "dams": [["icon","cluster"],null,"",0,1,0,"seq"],
  "datacenters": [["cluster","hexcount","icon"],null,"",0,1,0,"seq"],
  "deep-space-network": [["icon"],null,"",0,1,0,"seq"],
  "denmark-ais-archive": [["icon"],null,"",0,1,0,"seq"],
  "drone-airspace": [["icon","ring"],"No-fly radius","nmi",3,3,0,"seq"],
  "earth-night-lights": [["raster"],null,"",0,1,0,"seq"],
  "earth-photos": [["icon","label"],null,"",0,1,0,"seq"],
  "earth-search": [["outline","label"],"Cloud cover","%",0,100,0,"seq"],
  "earthquakes": [["size","pulse","fade","hexcount","icon"],"Magnitude","M",2.5,7.2,1,"heat"],
  "earthscope-seismic-stations": [["icon","cluster","hexcount"],null,"",0,1,0,"seq"],
  "ember-electricity": [["column","icon"],"Generation","TWh",5,900,0,"seq"],
  "emergency-squawks": [["pulse","heading","label"],null,"",0,1,0,"seq"],
  "emsc-quakes": [["size","pulse","icon"],"Magnitude","M",1.5,6.5,1,"heat"],
  "ercot": [["label","column"],"Demand","GW",40,85,1,"heat"],
  "estonia-road-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "europe-power": [["column","label","icon"],"Renewable share","%",10,95,0,"green"],
  "europe-warnings": [["fill","label","outline"],"Level","",1,4,0,"heat"],
  "ev-chargers": [["cluster","icon","size"],"Plugs","",1,20,0,"seq"],
  "finland-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "finland-traffic": [["label","icon","hexvalue"],"Speed","km/h",20,110,0,"speed"],
  "finnish-port-calls": [["icon","label"],"Visits","",1,20,0,"seq"],
  "fire-perimeters": [["outline","fill","label"],"Contained","%",0,100,0,"green"],
  "fireballs": [["size","icon","fade"],"Energy","kt",0.1,20,1,"heat"],
  "fishing-vessels": [["raster","heat"],"Effort","hours",0,1,0,"heat"],
  "flights": [["heading","heat","altitude"],"Altitude","ft",0,40000,0,"sky"],
  "food-security": [["fill","outline"],"IPC phase","",1,5,0,"heat"],
  "forest-cover-loss": [["raster","timeline"],"Year","",2001,2024,0,"seq"],
  "france-fuel": [["hexvalue","label","icon"],"Diesel","€/L",1.55,1.95,2,"aq"],
  "french-rail-stations": [["cluster","icon"],null,"",0,1,0,"seq"],
  "g-airmets": [["outline","fill","extrude"],null,"",0,1,0,"seq"],
  "gbif-occurrences": [["hexcount","heat","cluster"],null,"",0,1,0,"seq"],
  "gdacs": [["icon","pulse","ring"],"Alert level","",1,3,0,"heat"],
  "gdelt": [["heat","hexcount","cluster"],null,"",0,1,0,"heat"],
  "gdp-ocean-drifters": [["trail","icon","hexvalue"],"Sea temperature","°C",-1,29,1,"temp"],
  "geonet-volcano-cameras": [["cone","cluster","icon"],null,"",0,1,0,"seq"],
  "german-rivers": [["icon","hexvalue","column","label"],"Water level","cm",40,600,0,"water"],
  "germany-warnings": [["fill","outline","label"],"Level","",1,4,0,"heat"],
  "gibs": [["raster","timeline"],null,"",0,1,0,"seq"],
  "gliders": [["heading","altitude","trail"],"Climb","m/s",-3,5,1,"temp"],
  "global-tide-gauges": [["icon","cluster","label"],null,"",0,1,0,"seq"],
  "global-volcanoes": [["icon","cluster","hexcount"],null,"",0,1,0,"seq"],
  "glofas-floods": [["raster","fill"],null,"",0,1,0,"water"],
  "gnss-interference": [["hexvalue","heat","fill"],"Bad accuracy","%",0,60,0,"heat"],
  "goes-lightning": [["fade","heat","pulse","hexcount"],"Optical energy","fJ",10,900,0,"heat"],
  "google-news": [["icon","label"],null,"",0,1,0,"seq"],
  "gps-traces": [["heat","hexcount","trail"],null,"",0,1,0,"seq"],
  "gravitational-waves": [["icon","label"],null,"",0,1,0,"seq"],
  "hawaii-coastal-currents": [["particles","raster"],"Current","cm/s",0,80,0,"water"],
  "historical-tsunamis": [["hexcount","heat","size"],"Max water height","m",0.5,30,1,"seq"],
  "hong-kong-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "houston-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "hydrothermal-vents": [["icon","hexcount","cluster"],"Depth","m",500,4000,0,"water"],
  "icebergs": [["trail","size","icon"],"Length","nmi",10,60,0,"seq"],
  "iceland-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "india-earthquake-reports": [["icon"],null,"",0,1,0,"seq"],
  "india-live-darshan": [["icon"],null,"",0,1,0,"seq"],
  "installations": [["icon","cluster"],null,"",0,1,0,"seq"],
  "internet-censorship": [["size","label","icon"],"Blocked or anomalous","%",1,30,0,"heat"],
  "internet-outages": [["pulse","icon","size"],"Level","",1,3,0,"heat"],
  "ionosphere": [["surface","hexvalue","raster"],"Electron content","TECU",0,80,0,"aurora"],
  "ireland-warnings": [["fill","label"],"Level","",1,3,0,"heat"],
  "iss": [["track","altitude","label"],"Altitude","km",400,430,0,"sky"],
  "japan-quakes": [["size","ring","icon"],"Shindo","",1,7,0,"heat"],
  "jtwc": [["icon","ring","label"],"Wind","kt",30,150,0,"heat"],
  "kartaview": [["cone","cluster"],null,"",0,1,0,"seq"],
  "king-county-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "landslides": [["hexcount","heat","icon"],null,"",0,1,0,"seq"],
  "languages": [["hexcount","cluster","icon"],null,"",0,1,0,"seq"],
  "launches": [["icon","label"],null,"",0,1,0,"seq"],
  "lightning": [["raster","timeline"],"Density","",0,1,0,"heat"],
  "live-radio": [["cluster","icon"],null,"",0,1,0,"seq"],
  "london-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "london-roadworks": [["icon","cluster","heat"],"Severity","",1,4,0,"heat"],
  "magnetic-observatories": [["icon","label"],null,"",0,1,0,"seq"],
  "magnetic-poles": [["icon","trail"],null,"",0,1,0,"seq"],
  "marine-forecast": [["particles","hexvalue","label"],"Wave height","m",0,8,1,"water"],
  "marine-life": [["hexcount","heat","cluster"],null,"",0,1,0,"seq"],
  "maritime-zones": [["raster","outline"],null,"",0,1,0,"seq"],
  "maryland-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "metar": [["hexvalue","label","icon"],"Wind","kt",0,35,0,"seq","Wind (kt)"],
  "meteor-archive": [["altitude","lines","timeline"],"Start height","km",70,130,0,"sky"],
  "meteor-showers": [["icon","label","size"],"Rate","per hour",2,120,0,"seq"],
  "meteorites": [["size","hexcount","icon"],"Mass","kg",1,600,0,"seq"],
  "meteors": [["altitude","lines","heat"],"Start height","km",70,130,0,"sky"],
  "military-flights": [["heading","track","label"],null,"",0,1,0,"seq"],
  "nasa-isslive": [["track","altitude","label"],"Altitude","km",400,430,0,"sky"],
  "natural-events": [["icon","cluster","pulse"],null,"",0,1,0,"seq"],
  "ndw-speeds": [["hexvalue","icon","heat"],"Speed","km/h",10,120,0,"speed"],
  "neutrinos": [["icon","ring","pulse"],"Error radius","°",0.5,5,1,"seq"],
  "neutron-monitors": [["label","icon"],"Change from 24-hour mean","%",-5,5,1,"temp"],
  "night-radiance": [["raster","timeline"],null,"",0,1,0,"seq"],
  "night-sky": [["hexvalue","surface","icon"],"Faintest star magnitude","mag",1,7,1,"sky"],
  "norway-ships": [["heading","trail","heat"],"Speed","kt",0,25,0,"speed"],
  "nps-webcams": [["cluster","icon"],null,"",0,1,0,"seq"],
  "nsw-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "nsw-fires": [["icon","ring","pulse"],"Fire area","ha",1,9000,0,"heat"],
  "nws-alerts": [["fill","outline","label"],"Severity","",1,4,0,"heat"],
  "nz-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "nz-quakes": [["size","ring","icon"],"Magnitude","M",2,6,1,"heat"],
  "nz-volcanoes": [["icon","label"],"Alert level","",0,5,0,"heat"],
  "ocean-audio": [["icon"],null,"",0,1,0,"seq"],
  "ocean-floor": [["raster"],null,"",0,1,0,"water"],
  "ocean-gliders": [["trail","icon"],null,"",0,1,0,"seq"],
  "ocean-live": [["icon"],null,"",0,1,0,"seq"],
  "orbital-fireballs": [["size","icon","fade"],"Duration","s",0.2,4,1,"heat"],
  "osm-power-network": [["lines","flow"],"Voltage","kV",11,765,0,"heat"],
  "overture": [["cluster","icon","hexcount"],null,"",0,1,0,"seq"],
  "panoramax": [["cone","cluster"],null,"",0,1,0,"seq"],
  "parks-live": [["icon"],null,"",0,1,0,"seq"],
  "pilot-reports": [["icon","fade","cluster"],"Intensity","",1,5,0,"heat"],
  "polar-cameras": [["icon"],null,"",0,1,0,"seq"],
  "ports": [["size","cluster","icon"],"Harbor size","",1,4,0,"seq"],
  "ports-live": [["icon"],null,"",0,1,0,"seq"],
  "power-plants": [["size","cluster","hexcount","icon"],"Capacity","MW",10,3000,0,"seq"],
  "purpleair": [["hexvalue","surface","icon"],"PM2.5","µg/m³",2,90,0,"aq"],
  "radiation": [["hexvalue","size","icon"],"Approximate dose rate","µSv/h",0.05,0.6,2,"aq","Approx. dose (µSv/h)"],
  "radio": [["cluster","hexcount"],null,"",0,1,0,"seq"],
  "radio-spots": [["arcs","heat","lines"],"Signal","dB",-30,10,0,"heat"],
  "rail": [["heading","trail","label"],"Speed","km/h",0,200,0,"speed"],
  "rain-radar": [["raster","timeline"],"Reflectivity","dBZ",5,65,0,"temp"],
  "reliefweb": [["icon","size"],"Affected","k people",1,900,0,"seq"],
  "restricted-airspace": [["outline","extrude","fill"],null,"",0,1,0,"seq"],
  "ripe-atlas": [["hexcount","heat","cluster"],null,"",0,1,0,"seq"],
  "river-forecasts": [["icon","label","column"],"Stage","ft",2,30,1,"water"],
  "river-gauges": [["icon","hexvalue","cluster"],"Gage height","ft",1,25,1,"water"],
  "rivers-and-lakes": [["lines","fill"],null,"",0,1,0,"water"],
  "roman-empire": [["raster"],null,"",0,1,0,"seq"],
  "route-collectors": [["size","icon","label"],"Peers","",10,900,0,"seq"],
  "satellite-floods": [["raster","timeline"],null,"",0,1,0,"water"],
  "satellites": [["altitude","heading","icon"],"Altitude","km",300,36000,0,"sky"],
  "satnogs": [["cluster","hexcount","icon"],null,"",0,1,0,"seq"],
  "scooters": [["heat","hexcount","cluster"],null,"",0,1,0,"seq"],
  "sdr": [["heading","altitude","label"],"Altitude","ft",0,40000,0,"sky"],
  "sea-ice": [["raster","timeline"],"Concentration","%",0,100,0,"water"],
  "navigation-marks": [["icon","cluster"],null,"",0,1,0,"seq"],
  "sea-marks": [["raster"],null,"",0,1,0,"seq"],
  "sea-temperature": [["raster","timeline"],"Temperature","°C",-2,32,0,"temp"],
  "settlement-extent": [["raster"],null,"",0,1,0,"seq"],
  "ship-transits": [["raster","heat"],"Transits","",0,1,0,"seq"],
  "shipwrecks": [["cluster","hexcount","heat"],null,"",0,1,0,"seq"],
  "sigmets": [["outline","extrude","fill"],null,"",0,1,0,"seq"],
  "singapore-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "ski-pistes": [["raster"],null,"",0,1,0,"seq"],
  "sky-cameras": [["icon"],null,"",0,1,0,"seq"],
  "smoke-plumes": [["fill","outline"],"Density","",1,3,0,"seq"],
  "solar-eclipses": [["track","outline","timeline"],null,"",0,1,0,"seq"],
  "solar-measurements": [["label","hexvalue","icon"],"Proton speed","km/s",300,700,0,"heat"],
  "solar-radio-absorption": [["surface","hexvalue"],"Modeled frequency","MHz",1,20,0,"heat"],
  "solar-storms": [["icon","size","label"],"Class","",1,5,0,"heat"],
  "sondes": [["altitude","track","label"],"Altitude","m",0,35000,0,"sky"],
  "space-broadcasts": [["icon"],null,"",0,1,0,"seq"],
  "spain-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "submarine-cables": [["lines","flow","arcs"],null,"",0,1,0,"seq"],
  "surface-water-satellite": [["raster"],null,"",0,1,0,"water"],
  "tectonic-plate-boundaries": [["lines","flow"],null,"",0,1,0,"seq"],
  "tempo-no2": [["raster","timeline"],"NO₂","",0,1,0,"heat"],
  "texas-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "tides": [["label","hexvalue","column","icon"],"Water level","m",-0.5,2.5,2,"water"],
  "tor-relays": [["hexcount","cluster","heat"],null,"",0,1,0,"seq"],
  "transit": [["heading","trail","label"],null,"",0,1,0,"seq"],
  "tsunami": [["pulse","ring","icon"],"Magnitude","M",6,8.5,1,"heat"],
  "uk-carbon": [["column","hexvalue","label"],"Carbon intensity","gCO₂/kWh",20,350,0,"aq"],
  "uk-crime": [["hexcount","heat","icon"],null,"",0,1,0,"heat"],
  "uk-floods": [["icon","pulse","label"],"Level","",1,4,0,"heat"],
  "us-drought": [["fill","outline"],"Category","D",0,4,0,"heat"],
  "us-grid": [["column","size","label"],"Demand","GW",1,90,1,"heat"],
  "us-protected-forest-areas": [["raster","outline"],null,"",0,1,0,"green"],
  "usgs-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "usgs-magnetic-observatories": [["icon","label"],null,"",0,1,0,"seq"],
  "volcanic-so2": [["raster","timeline"],"SO₂","DU",0,10,1,"heat"],
  "volcano-alerts": [["icon","pulse","label"],"Alert level","",1,4,0,"heat"],
  "volcano-cameras": [["cone","cluster","icon"],null,"",0,1,0,"seq"],
  "wa-ferries": [["heading","track","label"],null,"",0,1,0,"seq"],
  "washington-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "water-quality-samples": [["hexcount","cluster"],null,"",0,1,0,"seq"],
  "weather": [["hexvalue","label","icon"],"Temperature","°C",-5,32,0,"temp"],
  "weather-stations": [["icon","cluster"],null,"",0,1,0,"seq"],
  "whale-buoys": [["icon","label"],null,"",0,1,0,"seq"],
  "wikidata-wrecks": [["cluster","icon"],null,"",0,1,0,"seq"],
  "wikipedia": [["icon","cluster","label"],null,"",0,1,0,"seq"],
  "wildlife": [["cluster","hexcount","icon"],null,"",0,1,0,"seq"],
  "wildlife-live": [["icon"],null,"",0,1,0,"seq"],
  "wind-turbines": [["icon","cluster","column"],"Hub height","m",60,160,0,"seq"],
  "windy-webcams": [["cluster","icon"],null,"",0,1,0,"seq"],
  "world-cameras": [["cluster","icon","cone"],null,"",0,1,0,"seq"],
  "world-news": [["cluster","heat"],null,"",0,1,0,"seq"],
  "world-radar": [["raster","timeline"],"Reflectivity","dBZ",5,65,0,"temp"],
  "worldcover": [["raster"],null,"",0,1,0,"green"],
  "worldpop": [["raster","column"],"People","per 100 m",0,500,0,"seq"],
  "youtube-live": [["cluster","icon"],null,"",0,1,0,"seq"],};

export const RAMPS = {
  aq: ["#3ecf6e", "#f5e14a", "#ff9a3d", "#e8455b", "#9b4dca"],
  speed: ["#e8455b", "#ff9a3d", "#f5e14a", "#3ecf6e"],
  temp: ["#3b6fd8", "#5fc8e8", "#f5e14a", "#ff7a3d", "#e8455b"],
  water: ["#bfe6ff", "#3ba4e8", "#1f5fbf", "#1b2f8a"],
  aurora: ["#0f4a38", "#1fae6b", "#7cf2a0", "#f0ffc0"],
  sky: ["#f5c542", "#d0873d", "#5468b8", "#2a3f9e"],
  green: ["#8c6d62", "#d7b44a", "#8fd16a", "#2fb36b"],
  heat: ["#40347c", "#8160b3", "#ca5380", "#ed7556", "#ffc266"],
};

export const hexToRgb = (css) => {
  const value = String(css || "#7be5fb").replace("#", "");
  const full = value.length === 3 ? [...value].map((c) => c + c).join("") : value.slice(0, 6);
  const n = parseInt(full, 16);
  return Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : [123, 229, 251];
};
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

/** The colour stops for a layer: its plan's ramp, or one built from the layer's own colour. */
export function rampStops(name, tint) {
  if (RAMPS[name]) return RAMPS[name].map(hexToRgb);
  const own = hexToRgb(tint);
  return [mix([16, 40, 58], own, 0.35), own, mix(own, [255, 255, 255], 0.7)];
}

/** [r, g, b] at t (0..1) along a list of stops. */
export function rampAt(stops, t) {
  const x = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  return mix(stops[i], stops[i + 1], x - i);
}

export const cssOf = ([r, g, b]) => `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;

/** The plan for a layer, or null when the sheet has none. */
export function planFor(layerId) {
  const row = PLANS[layerId];
  if (!row) return null;
  const [views, label, unit, low, high, decimals, ramp, field = label] = row;
  return { views, label, field, unit, low, high, decimals, ramp, average: views.includes("hexvalue") };
}

/**
 * The property that holds a plan's value: the key that starts with its label ("Magnitude" finds
 * "Magnitude" or "Magnitude (M)"), else the first key that contains it.
 */
export function valueKey(properties, label, strict = false) {
  if (!properties || !label) return null;
  const want = label.toLowerCase();
  const keys = Object.keys(properties).filter((key) => numericReading(properties[key]) !== null);
  return keys.find((key) => key.toLowerCase() === want)
    ?? keys.find((key) => key.toLowerCase().startsWith(want))
    ?? keys.find((key) => key.toLowerCase().includes(want))
    ?? (strict ? null : keys.find((key) => want.split(/\s+/).some((word) => word.length > 3 && key.toLowerCase().includes(word))))
    ?? null;
}

/** Finds the value key on the first features that carry it (feeds leave some fields out). */
export function findValueKey(features, label, strict = false) {
  if (!label) return null;
  for (let i = 0; i < (strict ? features.length : Math.min(features.length, 40)); i++) {
    const key = valueKey(features[i]?.properties, label, strict);
    if (key) return key;
  }
  return null;
}

export function valueOf(feature, key) {
  return key ? numericReading(feature?.properties?.[key]) : null;
}

function numericReading(raw) {
  if (typeof raw !== "number" && (typeof raw !== "string" || !raw.trim())) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/** 0..1 for a value between low and high; a range over two orders of magnitude is read on a log scale. */
export function normalize(value, low, high) {
  if (!Number.isFinite(value)) return 0;
  if (!(high > low)) return 0.5;
  if (low > 0 && high / low >= 100) {
    return Math.max(0, Math.min(1, Math.log(Math.max(value, low) / low) / Math.log(high / low)));
  }
  return Math.max(0, Math.min(1, (value - low) / (high - low)));
}

/**
 * The styles offered for a point layer, best first: its plan's views that work here, then the general
 * ones (icon, clusters, hexagons, heat). With no plan the order follows how many points there are.
 * `hasValue` drops the styles that need a number when the features carry none; `specialist` (aircraft,
 * satellites) keeps only the summaries, since their own symbols are the icon style.
 */
/** Above this many points a plan's marker view gives way to its summary view. */
export const DENSE = 400;

/**
 * Markers that are not clamped to the ground sit this high (metres) when seen from afar. At sea level
 * they were drawn under the hills of the loaded terrain and came out cut off in patches; this is above
 * nearly all land, and from that far away the lift moves them by less than a pixel.
 */
export const FAR_LIFT = 4500;
/** Below this camera height (metres) markers sit on the terrain itself. */
export const LIFT_BELOW = 3e5;

export function stylesFor(layerId, { count = 0, hasValue = false, specialist = false } = {}) {
  const plan = planFor(layerId);
  let order = plan ? plan.views.map((view) => ALIAS[view] ?? view) : count > 2000 ? ["cluster", "hexcount", "heat", "icon"]
    : count > 300 ? ["cluster", "icon", "heat", "hexcount"] : ["icon", "cluster", "label"];
  if (plan?.average) order = order.filter((view) => view !== "cluster" && view !== "hexcount");
  // A plan's first view suits a typical day of that layer. When far more points arrive, single markers
  // bury the map, so the plan's own summary view (or clusters) goes first.
  if (plan && count > DENSE && !specialist && !AGGREGATE.has(order[0])) {
    const summary = order.find((view) => AGGREGATE.has(view) && (!NEEDS_VALUE.has(view) || hasValue)) ?? (plan.average ? "icon" : "cluster");
    order = [summary, ...order];
  }
  order = [...order, "icon", ...(plan?.average ? [] : ["cluster", "hexcount", "heat"])];
  const seen = new Set();
  const out = [];
  for (const id of order) {
    if (seen.has(id) || !STYLE_NAMES[id]) continue;
    if (NEEDS_VALUE.has(id) && !hasValue) continue;
    if (specialist && id !== "icon" && !AGGREGATE.has(id)) continue;
    if (id === "hexvalue" && !plan?.label) continue;
    if (id === "heat" && plan?.average && !hasValue) continue;
    seen.add(id);
    out.push(id);
    if (id === "hexcount" || id === "hexvalue") out.push("hex3d");
  }
  return out;
}

// --- Binning in Web Mercator space, so hexagons and cells keep their shape at any latitude --------
const RAD = Math.PI / 180;
const MAX_LAT = 85;
export const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * RAD) / 2)) / RAD;
export const latOfY = (y) => (2 * Math.atan(Math.exp(y * RAD)) - Math.PI / 2) / RAD;

// Keep the kernel and density scale tied to the loaded data, so panning
// and zooming never move a hotspot or recolour a sparse neighbourhood.
export function heatBounds(rows) {
  let west = 180, east = -180, south = 90, north = -90;
  for (const [lon, lat] of rows) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    west = Math.min(west, lon); east = Math.max(east, lon);
    south = Math.min(south, lat); north = Math.max(north, lat);
  }
  if (west > east) return null;
  const pad = Math.max(0.01, Math.max(east - west, north - south) / 32);
  return { west: Math.max(-180, west - pad), east: Math.min(180, east + pad),
    south: Math.max(-90, south - pad), north: Math.min(90, north + pad) };
}

// Size hexagons from the data extent, never the camera. Quantize the
// resolution to avoid changing the grid with every small feed update.
export function hexResolution(rows) {
  const extent = heatBounds(rows);
  if (!extent) return 1;
  const span = Math.max(extent.east - extent.west, extent.north - extent.south);
  if (span <= 0.021) return 0.125; // A single location has no extent to scale from.
  return 2 ** Math.round(Math.log2(Math.max(1 / 256, Math.min(2, span / 96))));
}

/** Cell size in degrees for clusters and hexagons at a camera height: about 60 pixels on screen. */
export function cellSize(cameraHeight) {
  const degrees = Math.max(1e3, cameraHeight) * 4.2e-7;
  // Snapped to powers of two so small zooms reuse the same cells instead of rebuilding.
  return 2 ** Math.round(Math.log2(Math.min(24, Math.max(0.002, degrees))));
}

/**
 * Points ([lon, lat, value?]) binned into pointy-top hexagons `size` degrees across.
 * Returns [{ lon, lat, count, sum, valued, q, r }].
 */
export function hexbin(points, size) {
  const h = size / Math.sqrt(3); // circumradius
  const bins = new Map();
  for (let i = 0; i < points.length; i++) {
    const [lon, lat, value] = points[i];
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > MAX_LAT) continue;
    const x = lon, y = mercY(lat);
    // Axial coordinates, then cube rounding to the nearest hexagon.
    const qf = (Math.sqrt(3) / 3 * x - y / 3) / h;
    const rf = (2 / 3 * y) / h;
    let q = Math.round(qf), r = Math.round(rf);
    const s = Math.round(-qf - rf);
    const dq = Math.abs(q - qf), dr = Math.abs(r - rf), ds = Math.abs(s + qf + rf);
    if (dq > dr && dq > ds) q = -r - s;
    else if (dr > ds) r = -q - s;
    const key = `${q},${r}`;
    let bin = bins.get(key);
    if (!bin) {
      const cx = h * Math.sqrt(3) * (q + r / 2), cy = h * 1.5 * r;
      bin = { lon: cx, lat: latOfY(cy), cy, count: 0, sum: 0, valued: 0, q, r, west: lon, east: lon, south: lat, north: lat };
      bins.set(key, bin);
    }
    // Clicking the cell should frame its actual readings, including a
    // single point sitting at the edge of the hexagon.
    bin.west = Math.min(bin.west, lon);
    bin.east = Math.max(bin.east, lon);
    bin.south = Math.min(bin.south, lat);
    bin.north = Math.max(bin.north, lat);
    bin.count += 1;
    if (Number.isFinite(value)) { bin.sum += value; bin.valued += 1; }
  }
  return [...bins.values()];
}

// --- Nested bubbles: the count and average views ---------------------------------------------
// One fixed grid of Web Mercator squares for the whole world, the same squares as map tiles: each
// step down splits a square into exactly four. Every square with data is one bubble at the average
// position of its own points, so zooming in breaks a bubble into its own children (never a new,
// unrelated grid) and the bubbles stay where the data is. Nothing here depends on the camera or on
// what was loaded, so the same data always gives the same bubbles.

export const BUBBLE = {
  target: 56, // pixels across a square when its step is chosen
  maxLevel: 20, // squares about 38 m across at the equator
  fill: 0.47, // the biggest bubble's radius, as a share of its square
  dot: 7, // the most pixels one point may add to a radius (sqrt scale), so lone points stay dots
  min: 2.2, // the smallest radius in pixels
  close: 0.85, // two bubbles nearer than this share of their radii together become one
  lean: 0.15, // steps change a little late, so numbers are never drawn too small to read
  loose: 4, // near the ground, a cluster of this many points or fewer shows its icons instead
};
const EARTH_CIRCUMFERENCE = 40075016.686;
const EARTH_RADIUS = EARTH_CIRCUMFERENCE / (2 * Math.PI);
/** Web Mercator position from 0 to 1, west to east and north to south. */
export const tileX = (lon) => (lon + 180) / 360;
export const tileY = (lat) => {
  const l = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * RAD;
  return (1 - Math.log(Math.tan(Math.PI / 4 + l / 2)) / Math.PI) / 2;
};
export const latOfTileY = (y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / RAD;
/** Ground width in metres of a square at `level` at latitude `lat`. */
export const squareMeters = (level, lat) => (EARTH_CIRCUMFERENCE * Math.cos(lat * RAD)) / 2 ** level;

// Interleaves the low 16 bits of v with zeros, for Morton (Z-order) keys.
function spread(v) {
  v &= 0xffff;
  v = (v | (v << 8)) & 0x00ff00ff;
  v = (v | (v << 4)) & 0x0f0f0f0f;
  v = (v | (v << 2)) & 0x33333333;
  return (v | (v << 1)) & 0x55555555;
}

/**
 * The points ([lon, lat, value?]) a layer's bubbles are built from, packed and sorted once along a
 * Z-order curve through the finest squares. In that order the points of any square, at any step, sit
 * next to each other, so a step is binned in one pass with no lookups. `average` layers size their
 * bubbles by readings and colour them by the mean.
 */
export function bubbleTree(rows, average = false) {
  const n = rows.length, top = 2 ** BUBBLE.maxLevel;
  const xs = new Float64Array(n), ys = new Float64Array(n), vs = new Float64Array(n);
  const index = new Int32Array(n), gx = new Int32Array(n), gy = new Int32Array(n);
  const hi = new Uint32Array(n), lo = new Uint32Array(n);
  let k = 0;
  for (let i = 0; i < n; i++) {
    const [lon, lat, value] = rows[i];
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > MAX_LAT) continue;
    const x = tileX(Math.max(-180, Math.min(180, lon))), y = tileY(lat);
    const ix = Math.min(top - 1, Math.floor(x * top)), iy = Math.min(top - 1, Math.floor(y * top));
    xs[k] = x; ys[k] = y; gx[k] = ix; gy[k] = iy;
    vs[k] = value === null || value === undefined || value === "" ? NaN : Number(value);
    lo[k] = (spread(ix) | (spread(iy) << 1)) >>> 0;
    hi[k] = spread(ix >>> 16) | (spread(iy >>> 16) << 1);
    index[k++] = i;
  }
  // A stable radix sort on the 40-bit keys: four passes, no comparisons.
  let order = new Uint32Array(k), spare = new Uint32Array(k);
  for (let i = 0; i < k; i++) order[i] = i;
  const tally = new Uint32Array(2048);
  for (const [digits, shift, bits] of [[lo, 0, 11], [lo, 11, 11], [lo, 22, 10], [hi, 0, 8]]) {
    const mask = (1 << bits) - 1;
    tally.fill(0);
    for (let i = 0; i < k; i++) tally[(digits[order[i]] >>> shift) & mask]++;
    for (let d = 0, sum = 0; d <= mask; d++) { const c = tally[d]; tally[d] = sum; sum += c; }
    for (let i = 0; i < k; i++) { const p = order[i]; spare[tally[(digits[p] >>> shift) & mask]++] = p; }
    [order, spare] = [spare, order];
  }
  return { xs, ys, vs, index, gx, gy, order, length: k, average, levels: [], refs: [], joined: [] };
}

/**
 * The bubbles at one step, for the squares that touch `cover` ({ x0, x1, y0, y1 } from 0 to 1, or
 * nothing for the world): { level, size, cells (biggest first), map (key → cell), ref }. A cell has its
 * square (ix, iy), its points (n, at start..end in the tree's order), its readings (m), their mean, low and high, its centroid (x, y),
 * the box around its points (x0..y1), its weight (n, or m for averages) and `first`, the row of its
 * first point. `ref` is the 97th percentile weight over the whole world, the weight that gets the
 * biggest bubble, so panning never resizes anything. One pass over the points; the world's steps are kept.
 */
export function bubbleLevel(tree, level, cover = null) {
  const world = !cover || cover.world;
  if (world && tree.levels[level]) return tree.levels[level];
  const size = 2 ** level, shift = BUBBLE.maxLevel - level;
  const { xs, ys, vs, index, gx, gy, order, average } = tree;
  let sx0 = 0, sx1 = size - 1, sy0 = 0, sy1 = size - 1;
  if (!world) {
    sx0 = Math.floor(cover.x0 * size); sx1 = Math.floor(cover.x1 * size);
    sy0 = Math.floor(cover.y0 * size); sy1 = Math.floor(cover.y1 * size);
  }
  const weights = tree.refs[level] === undefined ? [] : null;
  const cells = [], map = new Map();
  const n = tree.length;
  for (let i = 0; i < n;) {
    const p = order[i], ix = gx[p] >> shift, iy = gy[p] >> shift;
    let j = i + 1;
    while (j < n && gx[order[j]] >> shift === ix && gy[order[j]] >> shift === iy) j++;
    if (ix >= sx0 && ix <= sx1 && iy >= sy0 && iy <= sy1) {
      let x = 0, y = 0, x0 = 1, x1 = 0, y0 = 1, y1 = 0, m = 0, sum = 0, low = Infinity, high = -Infinity;
      for (let r = i; r < j; r++) {
        const q = order[r], qx = xs[q], qy = ys[q], v = vs[q];
        x += qx; y += qy;
        if (qx < x0) x0 = qx; if (qx > x1) x1 = qx; if (qy < y0) y0 = qy; if (qy > y1) y1 = qy;
        if (v === v) { m++; sum += v; if (v < low) low = v; if (v > high) high = v; }
      }
      const count = j - i, weight = average ? m : count;
      if (weight) {
        const cell = { ix, iy, start: i, end: j, n: count, m, x: x / count, y: y / count, sum, low, high, x0, x1, y0, y1, first: index[p], mean: m ? sum / m : null, weight };
        cells.push(cell);
        map.set(ix * size + iy, cell);
      }
      if (weights && weight) weights.push(weight);
    } else if (weights) {
      let weight = j - i;
      if (average) { weight = 0; for (let r = i; r < j; r++) if (vs[order[r]] === vs[order[r]]) weight++; }
      if (weight) weights.push(weight);
    }
    i = j;
  }
  if (weights) {
    const sorted = Uint32Array.from(weights).sort();
    tree.refs[level] = Math.max(1, sorted.length ? sorted[Math.floor((sorted.length - 1) * 0.97)] : 1);
  }
  cells.sort((a, b) => b.weight - a.weight);
  const result = { level, size, cells, map, ref: tree.refs[level] };
  if (world) tree.levels[level] = result;
  return result;
}

/** Metres on the ground for one design pixel of a bubble at `level`: the same everywhere on the globe. */
export const bubbleMeters = (level) => squareMeters(level, 0) / BUBBLE.target;

/**
 * A step with every pair of bubbles that would touch joined into one, so their numbers have room. The
 * squares alone cannot promise that: points can sit on both sides of an edge, and squares narrow
 * towards the poles. Distances are measured on the globe, never on the screen, so turning the globe
 * changes nothing. `radiusOf(cell)` is a bubble's radius in design pixels. A joined cell keeps the
 * square of its biggest member, lists its runs of points in `parts`, and stands in the map for each
 * square it took in. Its box may pass 0 or 1 where it crosses the date line.
 */
export function bubbleJoin(lv, radiusOf) {
  const reach = (bubbleMeters(lv.level) * BUBBLE.close) / EARTH_RADIUS; // per pixel, on a globe of radius 1
  const seat = (item) => {
    const lat = latOfTileY(item.cell.y) * RAD, lon = item.cell.x * 2 * Math.PI, c = Math.cos(lat);
    item.p = [c * Math.cos(lon), c * Math.sin(lon), Math.sin(lat)];
    item.r = radiusOf(item.cell) * reach;
  };
  let items = lv.cells.map((cell) => {
    const item = { cell: { ...cell, parts: [[cell.start, cell.end]] }, keys: [cell.ix * lv.size + cell.iy] };
    seat(item);
    return item;
  });
  const hash = (a, b, c) => (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) | 0;
  // A bubble that takes another in moves and grows, and may then touch a third: a few passes settle it.
  for (let pass = 0; pass < 8; pass++) {
    const wide = 2 * items.reduce((most, item) => Math.max(most, item.r), 1e-9);
    const boxes = new Map(), kept = [];
    let joined = false;
    for (const item of items) {
      const [a, b, c] = item.p.map((v) => Math.floor(v / wide));
      let host = null, nearest = Infinity;
      for (let i = a - 1; i <= a + 1; i++) for (let j = b - 1; j <= b + 1; j++) for (let k = c - 1; k <= c + 1; k++) {
        for (const other of boxes.get(hash(i, j, k)) ?? []) {
          const d = Math.hypot(other.p[0] - item.p[0], other.p[1] - item.p[1], other.p[2] - item.p[2]);
          if (d < other.r + item.r && d < nearest) { host = other; nearest = d; }
        }
      }
      if (host) { absorb(host, item); seat(host); joined = true; continue; }
      kept.push(item);
      const key = hash(a, b, c);
      if (boxes.has(key)) boxes.get(key).push(item); else boxes.set(key, [item]);
    }
    items = kept.sort((a, b) => b.cell.weight - a.cell.weight);
    if (!joined) break;
  }
  const map = new Map();
  for (const { cell, keys } of items) for (const key of keys) map.set(key, cell);
  return { ...lv, cells: items.map((item) => item.cell), map };
}

function absorb(host, item) {
  const to = host.cell, from = item.cell, n = to.n + from.n;
  const turn = from.x - to.x > 0.5 ? -1 : from.x - to.x < -0.5 ? 1 : 0; // the short way round, over the date line
  const x = (to.x * to.n + (from.x + turn) * from.n) / n;
  to.y = (to.y * to.n + from.y * from.n) / n;
  const wrap = x < 0 ? 1 : x >= 1 ? -1 : 0;
  to.x = x + wrap;
  to.x0 = Math.min(to.x0, from.x0 + turn) + wrap; to.x1 = Math.max(to.x1, from.x1 + turn) + wrap;
  to.y0 = Math.min(to.y0, from.y0); to.y1 = Math.max(to.y1, from.y1);
  to.n = n; to.m += from.m; to.sum += from.sum; to.weight += from.weight;
  to.mean = to.m ? to.sum / to.m : null;
  to.low = Math.min(to.low, from.low); to.high = Math.max(to.high, from.high);
  to.parts.push(...from.parts);
  host.keys.push(...item.keys);
}

/**
 * Seats for the bubbles of several layers, which know nothing of each other and often want the same
 * place. `items` are { lon, lat, r } with r in metres. The biggest stay where they are; a smaller one
 * moves beside the bubble it would cover, or, where there is no room, becomes a dot of radius `dot` on that
 * bubble's rim (`tight`). Measured on the globe, so the camera plays no part.
 */
export function bubbleSeats(items, dot) {
  const seats = new Array(items.length), boxes = new Map();
  const order = items.map((_, i) => i).sort((a, b) => items[b].r - items[a].r);
  const wide = Math.max(1e-9, (2 * BUBBLE.close * (items[order[0]]?.r ?? 0)) / EARTH_RADIUS);
  const hash = (a, b, c) => (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) | 0;
  const unit = (v) => { const l = Math.hypot(...v); return [v[0] / l, v[1] / l, v[2] / l]; };
  // The seated bubble that one at `p` would cover most, or null.
  const clash = (p, r) => {
    const [a, b, c] = p.map((v) => Math.floor(v / wide));
    let worst = null, most = 1e-12;
    for (let i = a - 1; i <= a + 1; i++) for (let j = b - 1; j <= b + 1; j++) for (let k = c - 1; k <= c + 1; k++) {
      for (const other of boxes.get(hash(i, j, k)) ?? []) {
        const over = BUBBLE.close * (r + other.r) - Math.hypot(other.p[0] - p[0], other.p[1] - p[1], other.p[2] - p[2]);
        if (over > most) { most = over; worst = other; }
      }
    }
    return worst;
  };
  for (const i of order) {
    const { lon, lat } = items[i], r = items[i].r / EARTH_RADIUS;
    const la = lat * RAD, lo = lon * RAD;
    let p = [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)], size = r, tight = false;
    const host = clash(p, r);
    if (host) {
      const h = host.p;
      const east = unit(Math.hypot(h[0], h[1]) < 1e-9 ? [1, 0, 0] : [-h[1], h[0], 0]);
      const north = [h[1] * east[2] - h[2] * east[1], h[2] * east[0] - h[0] * east[2], h[0] * east[1] - h[1] * east[0]];
      const de = p[0] * east[0] + p[1] * east[1] + p[2] * east[2], dn = p[0] * north[0] + p[1] * north[1] + p[2] * north[2];
      const toward = Math.hypot(de, dn) < host.r * 0.05 ? Math.PI / 4 : Math.atan2(dn, de);
      const beside = (angle, reach) => unit(h.map((v, n) => v + reach * (Math.cos(angle) * east[n] + Math.sin(angle) * north[n])));
      const reach = BUBBLE.close * (r + host.r) * 1.02;
      let seat = null;
      for (let turn = 0; !seat && turn <= 6; turn++) for (const way of turn && turn < 6 ? [turn, -turn] : [turn]) {
        const at = beside(toward + (way * Math.PI) / 6, reach);
        if (!clash(at, r)) { seat = at; break; }
      }
      tight = !seat;
      p = seat ?? beside(toward, host.r * 0.95);
      if (tight) size = Math.min(r, dot / EARTH_RADIUS);
    }
    seats[i] = { lon: host ? Math.atan2(p[1], p[0]) / RAD : lon, lat: host ? Math.asin(Math.max(-1, Math.min(1, p[2]))) / RAD : lat, moved: !!host, tight };
    if (tight) continue; // a dot may share a rim with others
    const key = hash(...p.map((v) => Math.floor(v / wide)));
    const one = { p, r: size };
    if (boxes.has(key)) boxes.get(key).push(one); else boxes.set(key, [one]);
  }
  return seats;
}

/** The cell at a coarser step that holds `cell` (from step `level`). */
export function bubbleParent(cell, level, coarse) {
  const shift = level - coarse.level;
  return coarse.map.get((cell.ix >> shift) * coarse.size + (cell.iy >> shift));
}

/** The points of a cell as cells of their own, for a cluster small enough to show its icons. */
export function bubblePoints(tree, cell) {
  const points = [];
  for (const [start, end] of cell.parts ?? [[cell.start, cell.end]]) for (let i = start; i < end; i++) {
    const p = tree.order[i], x = tree.xs[p], y = tree.ys[p];
    points.push({ ix: cell.ix, iy: cell.iy, start: i, end: i + 1, n: 1, x, y, x0: x, x1: x, y0: y, y1: y, first: tree.index[p], weight: 1 });
  }
  return points;
}

/**
 * A bubble's radius in pixels at the size its step was chosen for: area grows with the weight, the
 * biggest fill most of their square, and a lone point stays a small dot however sparse the layer.
 * `least` is the smallest radius allowed.
 */
export function bubbleRadius(weight, ref, least = BUBBLE.min) {
  const most = BUBBLE.fill * BUBBLE.target;
  const perPoint = Math.min(most / Math.sqrt(ref), BUBBLE.dot);
  return Math.max(least, Math.min(most, perPoint * Math.sqrt(weight)));
}

/** The smallest radius in pixels that leaves room for a cluster's count. */
export const countRadius = (text) => 8 + 2.5 * text.length;

/** The kind at least half of a cluster's points share, from a tally of kinds, or null when it is mixed. */
export function mainKind(tally, count) {
  for (const [kind, n] of tally) if (n * 2 >= count) return kind ?? null;
  return null;
}

/**
 * The step whose squares come out about BUBBLE.target pixels across at the equator, given the ground
 * metres per pixel. Only the zoom counts, never the latitude: turning the globe towards a pole must not
 * regroup the bubbles. It changes only once the view is well past the next step, so a camera resting
 * between two steps does not flicker.
 */
export function bubbleStep(metersPerPixel, current = 0) {
  const exact = Math.log2(EARTH_CIRCUMFERENCE / (BUBBLE.target * Math.max(1e-3, metersPerPixel))) - BUBBLE.lean;
  if (!Number.isFinite(exact)) return current || 1;
  let level = current || Math.round(exact);
  if (Math.abs(exact - level) > 0.62) level = Math.round(exact);
  return Math.max(1, Math.min(BUBBLE.maxLevel, level));
}

/** 0..1 along the colour ramp: counts on a log scale against the step's big cells, averages on the plan's range. */
export function bubbleTone(cell, ref, plan) {
  if (plan?.average) return 0.12 + 0.88 * normalize(cell.mean, plan.low, plan.high);
  return 0.1 + 0.9 * Math.min(1, Math.log1p(cell.n) / Math.log1p(Math.max(12, ref * 1.4)));
}

/** The six corners of a hexagon from hexbin, as [lon, lat] pairs. */
export function hexCorners(bin, size) {
  const h = size / Math.sqrt(3);
  const corners = [];
  for (let k = 0; k < 6; k++) {
    const angle = (60 * k - 30) * RAD;
    corners.push([bin.lon + h * Math.cos(angle) * 0.96, latOfY(bin.cy + h * Math.sin(angle) * 0.96)]);
  }
  return corners;
}

/**
 * Points grouped on a square grid `size` degrees wide. Each cluster sits at its points' average and
 * lists their indices, so a cluster of one is drawn as the point itself.
 */
export function clusterGrid(points, size) {
  const cells = new Map();
  for (let i = 0; i < points.length; i++) {
    const [lon, lat] = points[i];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const key = `${Math.floor(lon / size)},${Math.floor(mercY(lat) / size)}`;
    let cell = cells.get(key);
    if (!cell) cells.set(key, cell = { lon: 0, lat: 0, count: 0, indices: [], west: lon, east: lon, south: lat, north: lat });
    cell.lon += lon; cell.lat += lat; cell.count += 1; cell.indices.push(i);
    if (lon < cell.west) cell.west = lon; if (lon > cell.east) cell.east = lon;
    if (lat < cell.south) cell.south = lat; if (lat > cell.north) cell.north = lat;
  }
  for (const cell of cells.values()) { cell.lon /= cell.count; cell.lat /= cell.count; }
  // Two neighbouring cells whose points sit near their shared edge would draw two bubbles on top of
  // each other. The smaller one joins the bigger instead, so bubbles always have room to be read.
  const out = [];
  const near = size * 0.8;
  for (const cell of [...cells.values()].sort((a, b) => b.count - a.count)) {
    const y = mercY(cell.lat);
    const host = out.find((kept) => Math.abs(kept.lon - cell.lon) < near && Math.abs(mercY(kept.lat) - y) < near);
    if (!host) { out.push(cell); continue; }
    const total = host.count + cell.count;
    host.lon = (host.lon * host.count + cell.lon * cell.count) / total;
    host.lat = (host.lat * host.count + cell.lat * cell.count) / total;
    host.count = total;
    host.indices.push(...cell.indices);
    host.west = Math.min(host.west, cell.west); host.east = Math.max(host.east, cell.east);
    host.south = Math.min(host.south, cell.south); host.north = Math.max(host.north, cell.north);
  }
  return out;
}

/** A count as a bubble shows it: 7, 42, 1.2k, 35k. Few distinct labels keep the icon cache small. */
export function countLabel(count) {
  if (count < 100) return String(count);
  if (count < 1000) return `${Math.floor(count / 10) * 10}+`;
  if (count < 10000) return `${(Math.floor(count / 100) / 10).toFixed(1)}k`;
  return `${Math.floor(count / 1000)}k`;
}

/** The newest time on a feature, from its time-like properties, in milliseconds (or null). */
const TIME_KEY = /time|date|updated|detected|observed|reported|issued|onset|start|acquired|last seen/i;
export function timeOf(properties) {
  if (!properties) return null;
  for (const key of Object.keys(properties)) {
    if (!TIME_KEY.test(key)) continue;
    const raw = properties[key];
    const ms = typeof raw === "number" ? (raw > 1e12 ? raw : raw > 1e9 ? raw * 1000 : NaN) : Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/**
 * A heat map image: points ([lon, lat, weight]) inside `rect` ({ west, south, east, north }, degrees,
 * equirectangular like a single Cesium tile) splatted with a soft kernel and coloured along `stops`.
 * Returns RGBA bytes, width * height * 4. Runs in the style worker.
 */
export function heatImage(points, rect, width, height, stops, radius = Math.max(4, Math.round(width / 70)), scale = null) {
  const coverage = scale ? new Float32Array(width * height) : null;
  const grid = new Float32Array(width * height);
  const sx = width / (rect.east - rect.west), sy = height / (rect.north - rect.south);
  const kernel = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const d2 = (dx * dx + dy * dy) / (radius * radius);
      if (d2 < 1) kernel.push(dx, dy, (1 - d2) * (1 - d2));
    }
  }
  for (const [lon, lat, weight = 1] of points) {
    const px = Math.round((lon - rect.west) * sx), py = Math.round((rect.north - lat) * sy);
    if (px < -radius || py < -radius || px >= width + radius || py >= height + radius) continue;
    if (coverage && !Number.isFinite(weight)) continue;
    const w = coverage ? weight : (Number.isFinite(weight) && weight > 0 ? weight : 1);
    for (let k = 0; k < kernel.length; k += 3) {
      const x = px + kernel[k], y = py + kernel[k + 1];
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const index = y * width + x;
      grid[index] += kernel[k + 2] * w;
      if (coverage) coverage[index] += kernel[k + 2];
    }
  }
  // Scale to a high percentile, not the maximum, so one hot spot does not wash everything else out.
  const filled = [];
  if (!coverage) for (let i = 0; i < grid.length; i += 7) if (grid[i] > 0) filled.push(grid[i]);
  filled.sort((a, b) => a - b);
  const top = filled.length ? filled[Math.min(filled.length - 1, Math.floor(filled.length * 0.985))] || 1 : 1;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < grid.length; i++) {
    const v = grid[i];
    if (coverage ? coverage[i] <= 0 : v <= 0) continue;
    const t = coverage ? normalize(v / coverage[i], scale.low, scale.high) : Math.min(1, Math.sqrt(v / top));
    const [r, g, b] = rampAt(stops, t);
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = Math.round(255 * 0.68 * (coverage ? Math.sqrt(Math.min(1, coverage[i])) : t));
  }
  return rgba;
}

/** Blend in log space so equal wheel travel gives equal progress at any map scale. */
export function detailWeight(height, threshold) {
  const t = Math.min(1, Math.max(0, Math.log2(2 * threshold / Math.max(1, height))));
  return t * t * (3 - 2 * t);
}
