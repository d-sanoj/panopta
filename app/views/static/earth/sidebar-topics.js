// The topics and shelves of the new sidebar. A topic gathers the layers that show one thing (aircraft
// from several feeds; every camera network), so the list stays short however many sources there are.
// Each row: [id, name, icon, shelf index, layer ids]. The first layer is the one the switch turns on.

export const SHELVES = [["Moving now", "plane"], ["Hazards", "alert"], ["Weather and air", "weather"], ["Space and sky", "moon"], ["Oceans and nature", "fish"], ["Roads and travel", "car"], ["Cameras", "camera"], ["Power and networks", "bolt"], ["News and people", "news"], ["Maps and imagery", "globe"]];

export const TOPICS = [
  ["aircraft", "Aircraft", "plane", 0, ["flights", "military-flights", "emergency-squawks", "gliders", "sdr", "open-sky"]],
  ["ships", "Ships and ferries", "ship", 0, ["baltic-ais", "norway-ships", "wa-ferries", "finnish-port-calls", "ais", "commons-ships", "denmark-ais-archive"]],
  ["trains", "Trains, buses and bikes", "train", 0, ["rail", "belgian-rail", "transit", "bikeshare", "scooters", "delhi-transit"]],
  ["satellites", "Satellites and the ISS", "satellite", 0, ["satellites", "iss", "sat-stations", "sat-imaging", "sat-weather", "sat-gnss", "sat-telecom", "sat-starlink", "sat-debris", "sat-active", "sat-classified", "satnogs", "nasa-isslive"]],
  ["quakes", "Earthquakes", "quake", 1, ["earthquakes", "emsc-quakes", "japan-quakes", "nz-quakes", "earthscope-seismic-stations", "home-seismometers", "tectonic-plate-boundaries", "india-earthquake-reports"]],
  ["volcanoes", "Volcanoes", "volcano", 1, ["global-volcanoes", "volcano-alerts", "nz-volcanoes", "volcanic-so2"]],
  ["fires", "Fires and smoke", "fire", 1, ["active-fires", "canada-active-fires", "fire-perimeters", "nsw-fires", "smoke-plumes"]],
  ["storms", "Storms", "cyclone", 1, ["cyclones", "jtwc", "cyclone-forecasts"]],
  ["floods", "Floods, tsunamis and rivers", "flood", 1, ["tsunami", "historical-tsunamis", "uk-floods", "river-forecasts", "river-gauges", "canada-river-gauges", "german-rivers", "glofas-floods", "satellite-floods", "tides", "global-tide-gauges"]],
  ["warnings", "Official warnings", "alert", 1, ["nws-alerts", "europe-warnings", "germany-warnings", "ireland-warnings", "canada-alerts", "gdacs", "natural-events", "copernicus-ems", "reliefweb", "avalanche-danger", "us-drought", "landslides"]],
  ["weather", "Weather now", "weather", 2, ["weather", "metar", "climate-stations", "sondes", "weather-stations"]],
  ["radar", "Rain, radar and lightning", "rain", 2, ["rain-radar", "world-radar", "lightning", "goes-lightning", "clouds"]],
  ["wind", "Wind and waves", "wind", 2, ["gfs-wind", "ecmwf-wind", "marine-forecast", "hawaii-coastal-currents"]],
  ["airq", "Air quality and radiation", "air", 2, ["air-quality", "air-sensors", "purpleair", "canada-aqhi", "atmospheric-co2", "tempo-no2", "radiation"]],
  ["airspace", "Airspace and flight hazards", "no-drone", 2, ["drone-airspace", "restricted-airspace", "sigmets", "g-airmets", "pilot-reports", "gnss-interference"]],
  ["spaceweather", "Space weather and aurora", "aurora", 3, ["aurora", "solar-storms", "solar-radio-absorption", "solar-measurements", "ionosphere", "magnetic-poles", "usgs-magnetic-observatories", "magnetic-observatories", "neutron-monitors"]],
  ["sky", "Sky, meteors and the Moon", "moon", 3, ["moon", "meteors", "meteor-showers", "meteor-archive", "fireballs", "orbital-fireballs", "close-approaches", "solar-eclipses", "meteorites", "night-sky", "neutrinos", "gravitational-waves", "launches", "deep-space-network"]],
  ["oceans", "Ocean sensors", "drifter", 4, ["argo-floats", "gdp-ocean-drifters", "ocean-gliders", "buoys", "icebergs", "whale-buoys", "sea-temperature", "sea-ice", "coral-bleaching", "hydrothermal-vents"]],
  ["wildlife", "Wildlife", "paw", 4, ["wildlife", "birds", "acartia", "gbif-occurrences", "marine-life", "aquatic-invasive-reports", "animal-tracking", "bird-song", "bird-migration-live"]],
  ["seamap", "Ports, wrecks and sea map", "buoy", 4, ["ports", "shipwrecks", "wikidata-wrecks", "maritime-zones", "sea-marks", "ocean-floor", "ship-transits", "fishing-vessels"]],
  ["land", "Land, water and forests", "tree", 4, ["forest-cover-loss", "us-protected-forest-areas", "worldcover", "africa-crops", "africa-water", "surface-water-satellite", "british-bedrock", "water-quality-samples", "rivers-and-lakes"]],
  ["roads", "Road traffic and roadworks", "jam", 5, ["ndw-speeds", "finland-traffic", "california-traffic", "autobahn", "london-roadworks", "road-traffic", "england-highways", "gps-traces"]],
  ["airports", "Airports and delays", "windsock", 5, ["airports", "airport-delays"]],
  ["stations", "Stations and stops", "stop", 5, ["british-stations", "french-rail-stations", "osm-routing"]],
  ["cameras", "Live cameras", "camera", 6, ["london-cameras", "singapore-cameras", "hong-kong-cameras", "nsw-cameras", "washington-cameras", "caltrans-cameras", "alertca-cameras", "austin-cameras", "houston-cameras", "texas-cameras", "maryland-cameras", "king-county-cameras", "world-cameras", "spain-cameras", "catalonia-cameras", "finland-cameras", "estonia-road-cameras", "tallinn-cameras", "iceland-cameras", "nz-cameras", "usgs-cameras", "volcano-cameras", "geonet-volcano-cameras", "nps-webcams", "windy-webcams", "youtube-live", "queensland-cameras", "drivebc-cameras", "calgary-cameras", "norway-cameras", "toronto-cameras", "delaware-cameras", "nyc-cameras", "fl511-cameras", "wi511-cameras", "ga511-cameras", "la511-cameras", "on511-cameras", "sky-cameras", "polar-cameras", "parks-live", "wildlife-live", "ports-live"]],
  ["streetphotos", "Street photos", "photo", 6, ["kartaview", "panoramax", "commons-photos"]],
  ["surveillance", "Plate readers and military sites", "shield", 6, ["alpr", "installations"]],
  ["power", "Power", "pylon", 7, ["power-plants", "wind-turbines", "osm-power-network", "us-grid", "ercot", "europe-power", "uk-carbon", "ember-electricity", "carbon-worldwide", "europe-grid", "dams"]],
  ["internet", "Internet, phone and radio", "nodes", 7, ["submarine-cables", "internet-outages", "internet-censorship", "ripe-atlas", "route-collectors", "tor-relays", "cell-towers", "datacenters", "radio-spots", "aprs"]],
  ["fuel", "Fuel and charging", "plug", 7, ["ev-chargers", "france-fuel"]],
  ["news", "News and conflict", "news", 8, ["world-news", "google-news", "gdelt", "conflicts", "conflicts-live", "ghostmaps-cip", "ghostmaps-cip-30d", "ghostmaps-border-crisis", "ghostmaps-iran-cip", "ghostmaps-iran-kinetic", "ghostmaps-yemen-flot"]],
  ["people", "People and places", "crowd", 8, ["wikipedia", "ancient-places", "languages", "uk-crime", "food-security", "worldpop", "settlement-extent", "roman-empire"]],
  ["media", "Live TV, radio and streams", "tv", 8, ["tv-parliament", "tv-general", "tv-business", "tv-weather", "tv-sports", "tv-music", "tv-culture", "tv-kids", "tv-religious", "tv-entertainment", "live-radio", "radio", "ocean-live", "ocean-audio", "space-broadcasts", "india-live-darshan"]],
  ["imagery", "Satellite imagery", "photo", 9, ["gibs", "earth-night-lights", "night-radiance", "earth-search", "earth-photos", "esri-imagery", "reearth", "overture", "ski-pistes"]],
];

// What a new visitor sees before choosing a shelf.
export const POPULAR = ["aircraft", "quakes", "fires", "radar", "cameras", "satellites"];
