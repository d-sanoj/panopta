// Every layer in the sidebar, sorted into categories and topics. A topic gathers the layers that show one
// thing (aircraft from several feeds; every camera network), so the list stays readable however many
// sources there are. Nothing here touches the page.

// Each row: [name, icon, the short name the assistant opens it by (open_panel in premium.py)].
export const CATEGORIES = [["Moving now", "plane", "moving"], ["Hazards", "alert", "hazards"], ["Weather and air", "weather", "weather"], ["Space and sky", "moon", "space"], ["Oceans and nature", "paw", "nature"], ["Cameras and photos", "camera", "cameras"], ["Travel and transport", "car", "transport"], ["Power and networks", "bolt", "power"], ["News and people", "news", "news"], ["Maps and imagery", "globe", "maps"]];

// Each row: [id, name, icon, category index, layer ids]. A long topic gives its layers as [heading, ids]
// pairs instead.
export const TOPICS = [
  ["aircraft", "Aircraft", "plane", 0, ["flights", "military-flights", "emergency-squawks", "gliders", "sdr", "open-sky"]],
  ["ships", "Ships and ferries", "ship", 0, ["baltic-ais", "norway-ships", "wa-ferries", "finnish-port-calls", "ais", "commons-ships", "denmark-ais-archive"]],
  ["trains", "Trains, buses and bikes", "train", 0, ["rail", "belgian-rail", "transit", "bikeshare", "scooters", "delhi-transit"]],
  ["satellites", "Satellites and space stations", "satellite", 0, ["satellites", "iss", "sat-stations", "sat-imaging", "sat-weather", "sat-gnss", "sat-telecom", "sat-starlink", "sat-debris", "sat-active", "sat-classified", "satnogs", "nasa-isslive"]],
  ["quakes", "Earthquakes", "quake", 1, ["earthquakes", "emsc-quakes", "japan-quakes", "nz-quakes", "earthscope-seismic-stations", "home-seismometers", "tectonic-plate-boundaries", "india-earthquake-reports"]],
  ["volcanoes", "Volcanoes", "volcano", 1, ["global-volcanoes", "volcano-alerts", "nz-volcanoes", "volcanic-so2", "library-gvp-holocene-volcanoes"]],
  ["fires", "Fires and smoke", "fire", 1, ["active-fires", "canada-active-fires", "fire-perimeters", "nsw-fires", "smoke-plumes"]],
  ["storms", "Storms", "cyclone", 1, ["cyclones", "jtwc", "cyclone-forecasts"]],
  ["floods", "Floods, tsunamis and rivers", "flood", 1, ["tsunami", "historical-tsunamis", "uk-floods", "river-forecasts", "river-gauges", "canada-river-gauges", "german-rivers", "glofas-floods", "satellite-floods", "tides", "global-tide-gauges", "glofas-floods-later", "glofas-points", "flood-hazard-100y", "library-noaa-tide-stations"]],
  ["warnings", "Official warnings", "alert", 1, ["nws-alerts", "europe-warnings", "germany-warnings", "ireland-warnings", "canada-alerts", "gdacs", "natural-events", "copernicus-ems", "reliefweb", "avalanche-danger", "us-drought", "landslides", "library-nws-active-alerts", "library-gdacs-disaster-alerts", "library-nasa-eonet-events"]],
  ["pollution", "Polluted and toxic sites", "hazmat", 1, ["library-epa-superfund-sites", "library-epa-toxic-release-facilities"]],
  ["weather", "Weather now", "weather", 2, ["weather", "metar", "climate-stations", "sondes", "weather-stations"]],
  ["radar", "Rain, radar and lightning", "rain", 2, ["rain-radar", "world-radar", "lightning", "goes-lightning", "clouds"]],
  ["wind", "Wind and waves", "wind", 2, ["gfs-wind", "ecmwf-wind", "marine-forecast", "hawaii-coastal-currents"]],
  ["airq", "Air quality and radiation", "air", 2, ["air-quality", "air-sensors", "purpleair", "canada-aqhi", "atmospheric-co2", "tempo-no2", "radiation"]],
  ["spaceweather", "Space weather and aurora", "aurora", 3, ["aurora", "solar-storms", "solar-radio-absorption", "solar-measurements", "ionosphere", "magnetic-poles", "usgs-magnetic-observatories", "magnetic-observatories", "neutron-monitors"]],
  ["meteors", "Meteors and asteroids", "meteor", 3, ["meteors", "meteor-showers", "meteor-archive", "fireballs", "orbital-fireballs", "close-approaches", "meteorites"]],
  ["sky", "Moon, stars and launches", "moon", 3, ["moon", "solar-eclipses", "night-sky", "neutrinos", "gravitational-waves", "launches", "deep-space-network"]],
  ["oceans", "Ocean sensors", "drifter", 4, ["argo-floats", "gdp-ocean-drifters", "ocean-gliders", "buoys", "icebergs", "whale-buoys", "sea-temperature", "sea-ice", "coral-bleaching", "hydrothermal-vents"]],
  ["wildlife", "Wildlife", "paw", 4, ["wildlife", "birds", "acartia", "gbif-occurrences", "marine-life", "aquatic-invasive-reports", "animal-tracking", "bird-song", "bird-migration-live", "library-gbif-occurrence-density"]],
  ["land", "Land, water and forests", "tree", 4, ["forest-cover-loss", "us-protected-forest-areas", "worldcover", "africa-crops", "africa-water", "surface-water-satellite", "water-quality-samples", "rivers-and-lakes", "library-jrc-surface-water", "library-usgs-hydrography"]],
  ["cameras", "Live cameras", "camera", 5, [["Americas", ["washington-cameras", "caltrans-cameras", "austin-cameras", "houston-cameras", "texas-cameras", "maryland-cameras", "king-county-cameras", "drivebc-cameras", "calgary-cameras", "toronto-cameras", "delaware-cameras", "nyc-cameras", "fl511-cameras", "wi511-cameras", "ga511-cameras", "la511-cameras", "on511-cameras", "library-cctv-florida-fl511", "library-cctv-nyc-dot"]], ["Europe", ["london-cameras", "spain-cameras", "catalonia-cameras", "finland-cameras", "estonia-road-cameras", "tallinn-cameras", "iceland-cameras", "norway-cameras", "library-cctv-lithuania"]], ["Asia and Pacific", ["singapore-cameras", "hong-kong-cameras", "nsw-cameras", "queensland-cameras", "nz-cameras", "world-cameras"]], ["Nature, harbors and streams", ["alertca-cameras", "usgs-cameras", "volcano-cameras", "geonet-volcano-cameras", "parks-live", "nps-webcams", "wildlife-live", "ports-live", "polar-cameras", "sky-cameras", "windy-webcams", "youtube-live"]]]],
  ["streetphotos", "Street photos", "photo", 5, ["kartaview", "panoramax", "commons-photos"]],
  ["surveillance", "Plate readers", "shield", 5, ["alpr", "library-amsterdam-traffic-cameras"]],
  ["roads", "Roads, traffic and roadworks", "jam", 6, ["ndw-speeds", "finland-traffic", "california-traffic", "autobahn", "london-roadworks", "road-traffic", "england-highways", "gps-traces", "library-ntad-national-bridges"]],
  ["airports", "Airports, airfields and runways", "windsock", 6, ["airports", "airfields", "runways", "osm-airfields", "airport-delays"]],
  ["airspace", "Airspace and flight hazards", "no-drone", 6, ["us-airspace", "openaip-airspace", "drone-airspace", "restricted-airspace", "sigmets", "g-airmets", "pilot-reports", "gnss-interference"]],
  ["railways", "Railway maps and tracks", "train", 6, ["railway-map", "osm-railways", "us-rail-network", "railway-speeds", "railway-electrification", "railway-signals", "railway-gauges"]],
  ["busroutes", "Bus and ferry routes", "stop", 6, ["bus-routes", "osm-bus-routes", "transitland-routes", "ferry-routes"]],
  ["stations", "Stations and routes", "stop", 6, ["british-stations", "french-rail-stations", "osm-routing"]],
  ["outdoor", "Trails and outdoor maps", "compass", 6, ["hiking-routes", "cycling-routes", "mtb-routes", "riding-routes", "skating-routes", "winter-routes", "cycling-map", "topo-map"]],
  ["seamap", "Ports, wrecks and sea charts", "buoy", 6, ["shipping-density", "ports", "shipwrecks", "wikidata-wrecks", "maritime-zones", "sea-marks", "ocean-floor", "ship-transits", "fishing-vessels", "library-kartverket-nautical-charts", "library-kartverket-depth", "library-imf-portwatch-chokepoints", "library-imf-portwatch-disruptions"]],
  ["fuel", "Fuel and charging", "plug", 6, ["ev-chargers", "france-fuel"]],
  ["power", "Power", "pylon", 7, ["power-plants", "wind-turbines", "osm-power-network", "pipelines", "us-grid", "ercot", "europe-power", "uk-carbon", "ember-electricity", "carbon-worldwide", "europe-grid", "dams", "library-eia-power-plants", "library-wri-global-power-plants"]],
  ["internet", "Internet, phone and radio", "nodes", 7, ["submarine-cables", "osm-cables", "internet-outages", "internet-censorship", "ripe-atlas", "route-collectors", "tor-relays", "cell-towers", "datacenters", "radio-spots", "aprs"]],
  ["news", "World news", "pin-news", 8, ["world-news", "google-news", "gdelt"]],
  ["conflict", "Conflict and military", "swords", 8, ["conflicts", "conflicts-live", "ghostmaps-cip", "ghostmaps-cip-30d", "ghostmaps-border-crisis", "ghostmaps-iran-cip", "ghostmaps-iran-kinetic", "ghostmaps-yemen-flot", "installations"]],
  ["media", "Live radio and streams", "broadcast", 8, ["live-radio", "radio", "ocean-live", "ocean-audio", "space-broadcasts", "india-live-darshan"]],
  ["people", "People and places", "crowd", 8, ["official-boundaries", "wikipedia", "ancient-places", "languages", "uk-crime", "food-security", "worldpop", "settlement-extent", "roman-empire"]],
  ["imagery", "Satellite imagery", "photo", 9, ["gibs", "earth-night-lights", "night-radiance", "earth-search", "earth-photos", "library-nasa-black-marble"]],
  ["aerial", "Aerial photos", "plane", 9, [["United States", ["library-naip", "library-ak-statewide-imagery", "library-ar-statewide-imagery", "library-az-statewide-imagery", "library-ct-statewide-imagery", "library-dc-statewide-imagery", "library-de-statewide-imagery", "library-ia-statewide-imagery", "library-id-statewide-imagery", "library-il-statewide-imagery", "library-in-statewide-imagery", "library-ks-statewide-imagery", "library-ky-statewide-imagery", "library-ma-statewide-imagery", "library-md-statewide-imagery", "library-me-statewide-imagery", "library-mi-statewide-imagery", "library-ms-statewide-imagery", "library-mt-statewide-imagery", "library-nc-statewide-imagery", "library-nd-statewide-imagery", "library-nh-statewide-imagery", "library-nj-statewide-imagery", "library-ny-statewide-imagery", "library-oh-statewide-imagery", "library-or-statewide-imagery", "library-pa-statewide-imagery", "library-ri-statewide-imagery", "library-tx-statewide-imagery", "library-va-statewide-imagery", "library-vt-statewide-imagery", "library-wi-statewide-imagery", "library-wv-statewide-imagery"]], ["US cities and counties", ["library-bismarck-mandan-nd", "library-dakota-county-mn", "library-grand-forks-nd", "library-lake-county-in", "library-lawrence-ks", "library-lee-county-fl", "library-loudoun-county-va", "library-louisville-lojic-ky", "library-maris-ms", "library-mountain-village-co", "library-nctcog-tx", "library-new-orleans-rpc-la", "library-nwa-benton-washington-ar", "library-oakland-county-mi", "library-portland-metro-or", "library-union-county-oh"]], ["Europe", ["library-bayern-dop40", "library-nrw-dop", "library-ee-maa-amet-ortofoto", "library-ign-orthophotos-france", "library-pl-ortofotomapa", "library-pnoa-ma", "library-pt-dgt-ortos", "library-swisstopo-swissimage", "library-wallonie-ortho"]], ["Asia and Pacific", ["library-gsi-japan-photo", "library-nsw-imagery"]]]],
  ["maps", "Detailed maps", "compass", 9, ["esri-imagery", "overture", "library-bkg-topplus-open", "library-gsi-japan-map", "library-kartverket-topo", "library-kartverket-topo-grey", "library-kartverket-toporaster", "library-usgs-topo", "ski-pistes"]],
  ["terrain", "Terrain and geology", "landslide", 9, ["library-mapterhorn-terrain", "library-kartverket-hillshade", "library-kartverket-terrain-relief", "library-macrostrat-geology", "british-bedrock", "reearth"]],
  ["buildings", "Buildings and land records", "home-energy", 9, ["library-fema-usa-structures", "library-epc-england-wales", "library-kartverket-cadastre", "library-kartverket-admin-units"]],
];

// Layers here cover the ground beneath them, so turning on a whole topic would only show the top one.
export const PICK_FROM = new Set(["imagery", "aerial", "maps", "terrain"]);

const groupsOf = (members) => (Array.isArray(members[0]) ? members : [["", members]]);
const homeOf = (layer) => (layer.id.startsWith("sat-") ? "satellites" : layer.category === "Cameras" ? "cameras" : "other");

/**
 * The topics with the layers of `catalog` in them, each layer exactly once: {id, name, glyph, category,
 * groups: [{heading, ids}]}. A layer no topic names yet still shows, under "Everything else".
 */
export function placeLayers(catalog) {
  const left = new Map(catalog.map((layer) => [layer.id, layer]));
  const topics = [...TOPICS, ["other", "Everything else", "globe", CATEGORIES.length - 1, []]].map(([id, name, glyph, category, members]) => ({
    id, name, glyph, category, groups: groupsOf(members).map(([heading, ids]) => ({ heading, ids: ids.filter((member) => left.delete(member)) })),
  }));
  for (const layer of left.values()) {
    const { groups } = topics.find((topic) => topic.id === homeOf(layer));
    groups.at(-1).ids.push(layer.id);
  }
  for (const topic of topics) topic.groups = topic.groups.filter((group) => group.ids.length);
  return topics.filter((topic) => topic.groups.length);
}
