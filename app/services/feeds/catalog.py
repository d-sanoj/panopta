from functools import partial

from app.models.layers import Layer, Source
from app.services.feeds import aviation, cameras, countries, drones, ndw, expanded, extra, ghostmaps, hazards, live, media, more, optional, orbits, premium, surface, world
from app.services.feeds import aviation_hazards, disasters, heritage, lightning, networks, observations, open_earth, open_space, power, public_media, rail, seas, space_events
from app.services.feeds import gtfs_routes, iss_telemetry, noncommercial, seamarks, ways
from app.services import overture

DATA_LOADERS = {}
LAYERS = {}


# How finely a local layer's location is rounded before it becomes a cache key: 4 means quarter degrees,
# so views a few kilometres apart share one upstream answer. Layers not listed use 4 (20 for library layers).
LOCAL_PRECISION = {"transit": 2, "kartaview": 400, "panoramax": 25, "google-news": 25, "alpr": 20, "installations": 5,
                   "bikeshare": 10, "uk-crime": 100, "gps-traces": 50, "scooters": 20, "birds": 20, "ev-chargers": 20,
                   "cell-towers": 400, "purpleair": 10, "windy-webcams": 10, "tides": 4, "youtube-live": 4, "wikipedia": 50,
                   "commons-photos": 200}


def add(identifier, name, category, coverage, description, sources, *, loader=None, local=False,
        access="Keyless", refresh=300, color="#78dbc7", tiles=(), min_zoom=0, max_zoom=18,
        tile_size=256, opacity=0.8, bbox=None, precision=None, follow=None, place=None, far_empty=False,
        lag_days=2, photo=False, clusters=None):
    if identifier in LAYERS:
        raise ValueError(f"Layer {identifier} is registered twice.")
    layer = Layer(id=identifier, name=name, category=category,
        mode="data" if loader else "tiles" if tiles else "reference",
        coverage=coverage, description=description, sources=[Source(name=n, url=u) for n, u in sources],
        access=access, refresh=refresh, local=local, color=color, tiles=list(tiles), min_zoom=min_zoom,
        max_zoom=max_zoom, tile_size=tile_size, opacity=opacity, bbox=bbox, follow=follow, place=place, far_empty=far_empty,
        lag_days=lag_days, photo=photo, clusters=clusters)
    LAYERS[identifier] = layer
    if loader:
        DATA_LOADERS[identifier] = loader
    if precision is not None:
        LOCAL_PRECISION[identifier] = precision


def local_precision(identifier, library=False):
    return LOCAL_PRECISION.get(identifier, 20 if library else 4)


def ref(identifier, name, category, coverage, access, why, url, sources=None):
    add(identifier, name, category, coverage, why, sources or [(name, url)], access=access)


def keyed(identifier, name, category, coverage, description, sources, variable, key, *, paid=False, **options):
    """A layer that needs a key: live when the key is set, otherwise a reference entry saying which key to add."""
    kind = "Paid key" if paid else "Free key"
    if key:
        add(identifier, name, category, coverage, description, sources, access=f"{kind} ({variable})", **options)
    else:
        ref(identifier, name, category, coverage, f"{kind}: add {variable} to .env",
            f"{description} Get a {'paid' if paid else 'free'} key, add {variable} to .env and restart.", sources[0][1], sources)


add("flights", "All airborne aircraft", "Flights & space", "Worldwide, live near the map center",
    "Every airborne aircraft OpenSky tracks worldwide, with live community ADS-B positions around the map center. Coverage varies over oceans and remote areas.",
    [("OpenSky Network", "https://opensky-network.org/"), ("adsb.lol", "https://www.adsb.lol/"), ("adsb.fi", "https://adsb.fi/"), ("adsbdb", "https://www.adsbdb.com/"),
     ("Planespotters", "https://www.planespotters.net/")],
    loader=aviation.flights, local=True, refresh=30, min_zoom=0, color="#68e0ef")
add("satellites", "Brightest satellites", "Flights & space", "Global",
    "Only the stations and the roughly 160 objects bright enough to see with the naked eye, not every satellite. Altitude is in the object card.",
    [("CelesTrak", "https://celestrak.org/NORAD/documentation/gp-data-formats.php")],
    loader=aviation.satellites, refresh=15, color="#ab9afc")
add("iss", "International Space Station", "Flights & space", "Global",
    "ISS position with a link to NASA’s live video. See the catalog for NASA joint telemetry.",
    [("CelesTrak", "https://celestrak.org/"), ("NASA", "https://www.nasa.gov/international-space-station/")],
    loader=aviation.iss, refresh=25, color="#e6efff")

add("earthquakes", "Earthquakes worldwide (USGS)", "Hazards", "Global",
    "Magnitude 2.5 and above, past seven days.", [("USGS", "https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php")],
    loader=hazards.earthquakes, refresh=180, color="#ffd08a")
add("natural-events", "Natural events", "Hazards", "Global",
    "Open wildfire, volcano, storm and other event records curated by NASA.", [("NASA EONET", "https://eonet.gsfc.nasa.gov/docs/v3")],
    loader=hazards.natural_events, refresh=900, color="#ffa092")
add("fire-perimeters", "Wildfire perimeters", "Hazards", "United States",
    "Interagency fire boundaries with incident searches on InciWeb.",
    [("NIFC WFIGS", "https://data-nifc.opendata.arcgis.com/"), ("InciWeb", "https://inciweb.wildfire.gov/")],
    loader=hazards.fires, refresh=600, color="#ff9256")
add("cyclones", "Active cyclone advisories", "Hazards", "Atlantic and eastern/central Pacific",
    "Latest published storm centers from NHC and CPHC.", [("NOAA NHC", "https://www.nhc.noaa.gov/"), ("CPHC", "https://www.nhc.noaa.gov/?cpac")],
    loader=hazards.cyclones, refresh=300, color="#f686ab")
add("drone-airspace", "Drone airspace (US)", "Transport", "United States, around the view",
    "Where and how high a drone may fly: FAA LAANC grid ceilings (red 0 ft to green 400 ft), national security UAS "
    "restrictions, prohibited and restricted areas, recreational flyer sites and stadiums. Press U to check a point.",
    [("FAA UAS Data Delivery System", "https://udds-faa.opendata.arcgis.com/"), ("FAA B4UFLY", "https://www.faa.gov/uas/getting_started/b4ufly")],
    loader=drones.drone_airspace, local=True, min_zoom=8, refresh=3600, color="#ffb020")
add("restricted-airspace", "Restricted airspace", "Transport", "United States",
    "FAA prohibited and restricted special-use polygons. Informational map.", [("FAA Special Use Airspace", "https://adds-faa.opendata.arcgis.com/")],
    loader=hazards.airspace, refresh=21600, color="#ff9d94")

add("singapore-cameras", "Singapore road cameras", "Cameras", "Singapore",
    "LTA road snapshots with provider capture timestamps.", [("LTA / Data.gov.sg", "https://guide.data.gov.sg/developer-guide/api-overview")],
    loader=surface.singapore, refresh=90, color="#83e1bf")
add("usgs-cameras", "River cameras", "Cameras", "United States",
    "USGS water monitoring stills with latest image time.", [("USGS NIMS", "https://api.waterdata.usgs.gov/docs/nims/")],
    loader=surface.river_cameras, refresh=900, color="#71d9cd")
add("london-cameras", "London road cameras", "Cameras", "Greater London",
    "Public JamCam locations and available stills.", [("Powered by TfL Open Data", "https://tfl.gov.uk/info-for/open-data-users/")],
    loader=surface.london_cameras, refresh=300, color="#84e0a1")
add("washington-cameras", "Washington highway cameras", "Cameras", "Washington State, US",
    "Public camera locations and stills where the agency publishes an image URL.",
    [("WSDOT", "https://wsdot.com/travel/real-time/cameras")], loader=surface.washington_cameras, refresh=600, color="#9be3d4")
add("ndw-speeds", "Netherlands live road speeds", "Transport", "Netherlands motorways and main roads",
    "Speed and traffic volume measured in the last minute by about 30,000 NDW road sensors (loops and cameras), "
    "coloured green (80 km/h and over) to red (under 25). Traffic simulation uses them for its Dutch roads.",
    [("NDW · Nationaal Dataportaal Wegverkeer (open data)", "https://opendata.ndw.nu/")],
    loader=ndw.layer, local=True, min_zoom=8, refresh=90, color="#3ccf7a")
add("transit", "Transit vehicles", "Transport", "Cities and regions in 22 countries",
    "GTFS-Realtime vehicle reports from the nearest registered operator feeds. Each marker credits the operator.",
    [("GTFS-Realtime", "https://gtfs.org/documentation/realtime/"), ("Mobility Database", "https://mobilitydatabase.org/")],
    loader=surface.transit, local=True, clusters="beside", min_zoom=6, refresh=25, color="#f0c785")

add("weather", "Current weather", "Weather", "Worldwide point estimates",
    "Modeled temperature, rain, wind and cloud cover at the map center.", [("Open-Meteo", "https://open-meteo.com/en/docs")],
    loader=surface.weather, local=True, min_zoom=4, refresh=900, access="Free for eligible noncommercial use", color="#91c9fe")
add("air-quality", "Air quality", "Weather", "Worldwide point estimates",
    "Modeled PM2.5, PM10, US AQI and European AQI at the map center.", [("Open-Meteo CAMS", "https://open-meteo.com/en/docs/air-quality-api"),
    ("EEA AQI", "https://airindex.eea.europa.eu/AQI/")], loader=partial(surface.weather, field="air"), local=True,
    min_zoom=4, refresh=900, access="Free for eligible noncommercial use", color="#eebc79")
for model_id, name, parameter, url in (
    ("gfs-wind", "NOAA GFS wind", "gfs_seamless", "https://www.ncei.noaa.gov/products/weather-climate-models/global-forecast"),
    ("ecmwf-wind", "ECMWF IFS wind", "ecmwf_ifs025", "https://www.ecmwf.int/en/forecasts/datasets/open-data"),
):
    add(model_id, name, "Weather", "Regional vectors, worldwide",
        "Model-specific 10 m surface wind vectors around the map center, via Open-Meteo.",
        [(name, url), ("Open-Meteo", "https://open-meteo.com/en/docs")], loader=partial(surface.wind_grid, model=parameter),
        local=True, min_zoom=4, refresh=1800, access="Free for eligible noncommercial use", color="#89acef")


def wms(service, layer, style):
    return (f"https://nowcoast.noaa.gov/geoserver/observations/{service}/ows"
        f"?service=WMS&request=GetMap&version=1.1.1&layers={layer}&styles={style}&srs=EPSG:3857"
        "&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png&transparent=true")


add("rain-radar", "Rain radar", "Weather", "Contiguous US", "Latest MRMS radar reflectivity available from nowCOAST.",
    [("NOAA nowCOAST", "https://nowcoast.noaa.gov/")],
    tiles=[wms("weather_radar", "conus_base_reflectivity_mosaic", "weather_radar_base_reflectivity")],
    max_zoom=10, opacity=0.72, refresh=240)
add("lightning", "Lightning density", "Weather", "Americas and Pacific",
    "NOAA’s derived lightning-density product from Vaisala ground-network data.", [("NOAA nowCOAST", "https://nowcoast.noaa.gov/")],
    tiles=[wms("lightning_detection", "ldn_lightning_strike_density", "lightning_density")], refresh=600, max_zoom=9, opacity=0.7)
add("clouds", "Clouds (moving)", "Weather", "Whole world, every 10 minutes",
    "Cloud tops from five geostationary satellites (GOES-West, GOES-East, Meteosat, Meteosat IODC, Himawari) "
    "over NOAA's hourly global infrared mosaic, with clear sky made transparent, floating above the globe. "
    "Play the weather timeline to watch the last three hours move.",
    [("NOAA nowCOAST", "https://nowcoast.noaa.gov/"), ("NASA GIBS", "https://www.earthdata.nasa.gov/gibs"),
     ("EUMETSAT", "https://view.eumetsat.int/")],
    # The tiles are the flat fallback when the moving layer cannot load (clouds.js draws it otherwise).
    tiles=[wms("satellite", "global_longwave_imagery_mosaic", "reflectance")], refresh=3600, max_zoom=8, opacity=0.92)

add("aurora", "Aurora forecast", "Weather", "Global polar regions", "NOAA OVATION estimated aurora probability.",
    [("NOAA SWPC", "https://www.swpc.noaa.gov/products/aurora-30-minute-forecast")],
    loader=extra.aurora_with_kp, refresh=300, color="#9bffad")
add("buoys", "Buoy observations", "Oceans & nature", "US and partner reporting waters",
    "Wind, waves, and air temperature where available.", [("NOAA NDBC", "https://www.ndbc.noaa.gov/")],
    loader=surface.buoys, refresh=900, color="#80d3ff")
add("shipwrecks", "Heritage shipwrecks", "Oceans & nature", "European waters",
    "Published EMODnet wreck locations and depth metadata.", [("EMODnet", "https://emodnet.ec.europa.eu/en/human-activities")],
    loader=surface.shipwrecks, refresh=86400, color="#9cb6f5")
add("wildlife", "Recent wildlife sightings", "Oceans & nature", "Worldwide community coverage",
    "Recent public research-grade animal observations near the map center.",
    [("iNaturalist", "https://www.inaturalist.org/pages/api+reference")], loader=surface.wildlife,
    local=True, min_zoom=6, refresh=600, color="#b7e880")
add("radio", "Internet radio stations", "Oceans & nature", "Worldwide directory",
    "Geolocated public radio stations with station site and stream links.", [("Radio Browser", "https://www.radio-browser.info/")],
    loader=surface.radio, refresh=3600, color="#e8a4ea")

add("sea-marks", "Nautical marks", "Maps & imagery", "Worldwide where mapped",
    "OpenSeaMap marks such as lighthouses, buoys, beacons and harbour marks. Zoom in along a coast to see them.",
    [("Sea marks © OpenSeaMap contributors (CC BY-SA 2.0)", "https://www.openseamap.org/"),
     ("Data © OpenStreetMap contributors (ODbL)", "https://www.openstreetmap.org/copyright")],
    tiles=["https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png"], min_zoom=8, max_zoom=18, opacity=0.92, far_empty=True)
add("navigation-marks", "Buoys and beacons", "Oceans & nature", "Worldwide where mapped",
    "Each buoy and beacon of a harbour or coast with its colour, shape, topmark and light, in 3D from close by. Not for navigation.",
    [("OpenStreetMap contributors (ODbL)", "https://www.openstreetmap.org/copyright")], loader=seamarks.navigation_marks,
    local=True, min_zoom=10, precision=8, refresh=86400, color="#f4c14b")
add("ski-pistes", "Ski pistes", "Maps & imagery", "Worldwide where mapped",
    "Downhill and cross-country runs and lifts from OpenStreetMap. Zoom in on a ski area to see them.",
    [("Ski pistes © www.opensnowmap.org (CC BY-SA)", "https://www.opensnowmap.org/"),
     ("Data © OpenStreetMap contributors (ODbL)", "https://www.openstreetmap.org/copyright")],
    tiles=["https://tiles.opensnowmap.org/pistes/{z}/{x}/{y}.png"], min_zoom=9, max_zoom=18, opacity=0.95, far_empty=True)
add("gibs", "NASA daily true-color imagery", "Maps & imagery", "Global with cloud and acquisition gaps",
    "VIIRS NOAA-20 corrected reflectance from two days ago, which allows time for processing.",
    [("NASA GIBS", "https://www.earthdata.nasa.gov/data/projects/gibs")],
    tiles=["https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/{imagery-date}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpeg"],
    max_zoom=9, opacity=0.93, refresh=3600)

# Population, land cover, ocean floor and river floods: keyless map services rendered as tiles.
add("worldpop", "Population density", "Maps & imagery", "Worldwide, 100 m",
    "People per 100 m cell (WorldPop 2020, constrained to built areas). A connected MCP client can count the "
    "people near a place.", [("WorldPop (CC BY 4.0)", "https://www.worldpop.org/")],
    tiles=["/api/v1/tiles/worldpop/{z}/{x}/{y}.png"], max_zoom=14, opacity=0.75, refresh=86400)
add("worldcover", "Land cover", "Maps & imagery", "Worldwide land, 10 m",
    "ESA WorldCover 2021: trees, shrubs, grass, cropland, built-up, bare ground, snow, water, wetland, mangroves "
    "and moss. Zoom in to region level to see it.", [("ESA WorldCover 2021 (CC BY 4.0)", "https://esa-worldcover.org/"),
    ("AWS Open Data", "https://registry.opendata.aws/esa-worldcover-vito/")],
    tiles=["/api/v1/tiles/worldcover/{z}/{x}/{y}.png"], min_zoom=7, max_zoom=16, opacity=0.7, refresh=86400, far_empty=True)
add("ocean-floor", "Ocean floor (GEBCO)", "Oceans & nature", "World oceans",
    "GEBCO's latest global grid, colour-shaded by depth and height. Turn on \"Sea floor in 3D\" in the Globe panel "
    "to see the relief itself.", [("GEBCO Compilation Group, GEBCO Grid (public domain)", "https://www.gebco.net/")],
    tiles=["https://wms.gebco.net/mapserv?service=WMS&request=GetMap&version=1.3.0&layers=GEBCO_LATEST_2&styles="
           "&crs=EPSG:3857&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png"],
    max_zoom=11, opacity=0.9, refresh=86400)
for layer_id, name, wms_layer, description in (
    ("glofas-floods", "River flood forecast (days 1-3)", "sumAL41EGE",
     "Copernicus GloFAS: river reaches forecast to pass their 2, 5 or 20-year flood level in the next three days."),
    ("glofas-floods-later", "River flood forecast (days 4-10)", "sumAL42EGE",
     "Copernicus GloFAS: river reaches forecast to pass their 2, 5 or 20-year flood level four to ten days out."),
    ("glofas-points", "River forecast points", "reportingPoints",
     "Copernicus GloFAS reporting points, coloured by the highest flood alert in today's forecast."),
    ("flood-hazard-100y", "100-year flood zones", "FloodHazard100y",
     "Land GloFAS expects a 1-in-100-year river flood to cover, and how deep."),
):
    add(layer_id, name, "Hazards", "Worldwide rivers", description,
        [("Copernicus Emergency Management Service, GloFAS", "https://global-flood.emergency.copernicus.eu/")],
        tiles=["https://ows.globalfloods.eu/glofas-ows/ows.py?service=WMS&request=GetMap&version=1.3.0"
               f"&layers={wms_layer}&styles=&crs=EPSG:3857&bbox={{bbox-epsg-3857}}&width=256&height=256"
               "&format=image/png&transparent=true"], max_zoom=12, opacity=0.85, refresh=21600)
add("ship-transits", "US ship traffic (NOAA AIS)", "Oceans & nature", "US coasts and Great Lakes",
    "How many vessel transits each 100 m cell saw in 2025, from NOAA and BOEM's AIS records. To replay "
    "individual ships, request a CSV or GeoParquet extract from AccessAIS and drop it on the globe.",
    [("NOAA Office for Coastal Management, MarineCadastre (CC0)", "https://hub.marinecadastre.gov/pages/vesseltraffic"),
     ("AccessAIS", "https://coast.noaa.gov/accessais/")],
    tiles=["https://coast.noaa.gov/arcgis/rest/services/MarineCadastre/AISVesselTransitCounts2025/MapServer/tile/{z}/{y}/{x}"],
    max_zoom=15, opacity=0.85, refresh=86400)

# Reference entries are explicit links. A listed provider is not described as a running layer.
add("jtwc", "JTWC cyclone warnings", "Hazards", "Indian and Pacific basins",
    "Published cyclone and formation-alert centers.", [("JTWC", "https://www.metoc.navy.mil/jtwc/jtwc.html")],
    loader=expanded.jtwc, refresh=300, color="#f49fc2")
add("nasa-isslive", "ISS live telemetry", "Flights & space", "ISS",
    "The space station with NASA's live engineering telemetry in its card: solar array and radiator joints, the Ku-band dish, "
    "Canadarm2 and cabin readings, relayed by this server from one shared feed session. ISSLive publishes no terms of use; "
    "shown for personal, non-commercial use.",
    [("NASA ISSLive (no published terms)", "https://www.nasa.gov/international-space-station/"),
     ("CelesTrak", "https://celestrak.org/")], loader=iss_telemetry.telemetry_layer, refresh=15,
    access="No published terms; personal use", color="#e6efff")
ref("open-sky", "OpenSky Network", "Flights & space", "Worldwide receiver network", "Written license for operational use", "Provider terms govern live-product use.", "https://opensky-network.org/about/terms-of-use")
ref("queensland-cameras", "QLDTraffic cameras and incidents", "Cameras", "Queensland, Australia", "Provider access", "Official camera and incident GeoJSON documentation.", "https://www.data.qld.gov.au/dataset/131940-traffic-and-travel-information-geojson-api")
ref("delhi-transit", "Delhi live transit", "Transport", "Delhi, India", "Authorized key", "Registration and approval for live vehicle locations.", "https://otd.delhi.gov.in/documentation/")
ref("osm-routing", "OSRM directions", "Transport", "Worldwide where mapped", "Built in: directions",
    "Walk, bike and drive directions with turn-by-turn steps use FOSSGIS's fair-use OSRM server, cached on this server.",
    "https://routing.openstreetmap.de/")
ref("road-traffic", "TomTom traffic flow", "Transport", "Provider coverage", "Optional metered service", "Road congestion requires a separately configured traffic provider.", "https://developer.tomtom.com/traffic-api/documentation/product-information/introduction")
ref("esri-imagery", "Esri World Imagery", "Maps & imagery", "Global, detail varies", "Built in: basemap",
    "Choose it under Globe > Basemap: \"Satellite (seamless)\" blends it with Sentinel-2 far out, \"Esri only\" shows it alone. "
    "Credited \"Esri, Maxar, Earthstar Geographics\" in the status bar.",
    "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer")
add("earth-search", "Sentinel-2 scenes", "Maps & imagery", "Nearby scene footprints worldwide",
    "Recent scenes, cloud cover, and available previews.", [("Element 84 Earth Search", "https://earth-search.aws.element84.com/v1")],
    loader=expanded.scenes, local=True, min_zoom=6, refresh=1800, color="#d8bcfc")
add("overture", "Overture places", "Society", "Worldwide, near the map center",
    "Shops, restaurants, services and other places of interest from Overture Maps around the map center. Overture also "
    "supplies the footprints of the 3D buildings and the address lookup.",
    [("Overture Maps Foundation (CDLA Permissive 2.0, ODbL)", "https://docs.overturemaps.org/")], loader=overture.places_near,
    local=True, min_zoom=13, precision=50, refresh=7 * 86400, color="#ffa8a8")
ref("reearth", "Re:Earth Terrain", "Maps & imagery", "Global", "Built in: terrain choice",
    "Switch on \"Re:Earth terrain\" under Globe > 3D to use its meshes in place of the automatic terrain. It is also the "
    "fallback when AWS Terrain Tiles do not answer.", "https://terrain.reearth.land/")
add("kartaview", "KartaView street photos", "Street-level imagery", "Contributor coverage worldwide",
    "Nearby street-photo locations with links to the original viewer.", [("KartaView", "https://kartaview.org/terms")],
    loader=expanded.kartaview, local=True, min_zoom=11, refresh=1200, color="#f5c689")
add("panoramax", "Panoramax street photos", "Street-level imagery", "Federated coverage",
    "Public contributor photos near the center. Attribution and reuse vary by image.", [("Panoramax", "https://panoramax.fr/")],
    loader=expanded.street_photos, local=True, min_zoom=8, refresh=1200, color="#e8c892")
add("gdelt", "GDELT mapped news", "News", "Global media coverage",
    "Geocoded media reports with original article links.", [("GDELT", "https://www.gdeltproject.org/data.html")],
    loader=expanded.news, refresh=900, color="#dba7f2")
add("google-news", "Local headlines", "News", "Locality search worldwide",
    "Google News RSS headlines for the locality under the map center, with publisher links.", [("Google News", "https://news.google.com/"), ("Photon", "https://photon.komoot.io/")],
    loader=expanded.regional_headlines, local=True, min_zoom=6, refresh=600, color="#eab0f4")
add("wikidata-wrecks", "Wikidata shipwrecks", "Oceans & nature", "Global, uneven",
    "Wikidata coordinates with associated Wikimedia Commons photos where recorded.",
    [("Wikidata", "https://www.wikidata.org/wiki/Q852190"), ("Wikimedia Commons", "https://commons.wikimedia.org/")],
    loader=expanded.wikidata_wrecks, refresh=86400, color="#a1b7f6")
add("commons-ships", "Wikimedia ship photos", "Oceans & nature", "Worldwide, near the map center",
    "Geotagged Commons photos of ships and boats within 25 km of the map center. Each card names the photographer and the "
    "photo's own licence and links to its file page.",
    [("Wikimedia Commons (per-image licences)", "https://commons.wikimedia.org/wiki/Category:Ships")], loader=extra.commons_ships,
    local=True, min_zoom=8, refresh=86400, color="#74c0fc")
add("acartia", "Salish Sea wildlife", "Oceans & nature", "Salish Sea",
    "Public marine mammal reports, with originating provider and reduced coordinate precision.",
    [("Acartia", "https://acartia.io/")], loader=expanded.acartia, refresh=1800, color="#a3e5a1")
add("baltic-ais", "Baltic AIS vessels", "Oceans & nature", "Fintraffic receiver coverage",
    "Recent public AIS positions with MMSI, course and speed where present.",
    [("Fintraffic / Finnish Transport Infrastructure Agency", "https://www.digitraffic.fi/en/marine-traffic/")],
    loader=cameras.baltic_vessels, refresh=90, color="#86cdf1")
add("spain-cameras", "Spain road cameras", "Cameras", "Spain (not Catalonia or the Basque Country)",
    "Nearly 2,000 DGT motorway and national-road cameras with current stills, from DGT's DATEX II feed.",
    [("DGT · National Access Point (CC BY 4.0)", "https://nap.dgt.es/")],
    loader=cameras.spain_dgt, refresh=3600, color="#8fe0b4")
add("finland-cameras", "Finland road weather cameras", "Cameras", "Finland",
    "Public weather-camera station positions and the first available camera preset.",
    [("Fintraffic Digitraffic", "https://www.digitraffic.fi/en/road-traffic/")],
    loader=cameras.finland, refresh=600, color="#9ddbc0")

add("nsw-cameras", "New South Wales road cameras", "Cameras", "New South Wales, Australia",
    "State public road cameras from Live Traffic NSW.", [("Transport for NSW", "https://opendata.transport.nsw.gov.au/dataset/live-traffic-cameras")],
    loader=expanded.nsw_cameras, refresh=300, color="#82dacd")
add("hong-kong-cameras", "Hong Kong traffic snapshots", "Cameras", "Hong Kong",
    "Official geolocated road-camera stills.", [("Hong Kong Transport Department", "https://data.gov.hk/en-data/dataset/hk-td-tis_2-traffic-snapshot-images")],
    loader=expanded.hong_kong_cameras, refresh=300, color="#8ee9b6")
add("metar", "Airport weather reports", "Weather", "Worldwide stations near the map center",
    "Observed METAR reports and station conditions from NOAA Aviation Weather.", [("NOAA Aviation Weather Center", "https://aviationweather.gov/data/api/")],
    loader=expanded.aviation_weather, local=True, clusters="all", min_zoom=5, refresh=600, color="#8abfe9")

add("california-traffic", "California lane closures", "Transport", "California, United States",
    "Caltrans work zones and restrictions by district, with published start and end times.",
    [("Caltrans Lane Closure System", "https://cwwp2.dot.ca.gov/documentation/lcs/lcs.htm")],
    loader=expanded.california_traffic, refresh=600, color="#ffbc78")

add("river-gauges", "River gage heights", "Oceans & nature", "United States, regional view",
    "Latest provisional water-height measurements from USGS sensor stations.",
    [("USGS Water Data API", "https://api.waterdata.usgs.gov/docs/ogcapi")],
    loader=expanded.river_gauges, local=True, min_zoom=5, refresh=900, color="#83d5ff")

for camera_id, name, region, provider, url, loader in (
    ("drivebc-cameras", "DriveBC highway cameras", "British Columbia", "DriveBC / Government of British Columbia", "https://www.drivebc.ca/", cameras.drive_bc),
    ("calgary-cameras", "Calgary road cameras", "Calgary, Canada", "Open Calgary", "https://data.calgary.ca/Transportation-Transit/Traffic-Cameras/k7p9-kppz", cameras.calgary),
    ("norway-cameras", "Norway road cameras (some live video)", "Norway", "Norwegian Public Roads Administration", "https://www.vegvesen.no/trafikk", cameras.norway),
    ("toronto-cameras", "Toronto road cameras", "Toronto, Canada", "City of Toronto", "https://open.toronto.ca/dataset/traffic-cameras/", cameras.toronto),
    ("delaware-cameras", "Delaware road cameras (live video)", "Delaware, US", "DelDOT", "https://m.deldot.gov/DataFeeds/GetDataFeeds", cameras.delaware),
):
    add(camera_id, name, "Cameras", region, "Official geolocated public road-camera records.", [(provider, url)],
        loader=loader, refresh=600, color="#89e0be")

add("military-flights", "Military aircraft", "Flights & space", "Worldwide receiver network",
    "Aircraft flagged military in the adsb.lol database.", [("adsb.lol", "https://www.adsb.lol/")],
    loader=world.military, refresh=30, color="#ffbf47")
add("emergency-squawks", "Emergency squawks", "Flights & space", "Worldwide receiver network",
    "Aircraft broadcasting 7500, 7600 or 7700.", [("adsb.lol", "https://www.adsb.lol/")],
    loader=world.emergencies, refresh=30, color="#ff4d4d")
add("gnss-interference", "GNSS interference", "Flights & space", "Worldwide where aircraft report accuracy",
    "Daily share of aircraft reporting low navigation accuracy per H3 cell. Anomalies do not confirm jamming.",
    [("GPSJAM", "https://gpsjam.org/"), ("ADS-B Exchange", "https://www.adsbexchange.com/")],
    loader=world.gnss_interference, refresh=21600, color="#ff6b6b")
for class_id, (class_name, _groups) in orbits.CLASSES.items():
    add(class_id, class_name, "Flights & space", "Global",
        "Every working satellite that none of the other satellite layers lists: research, military, amateur, communication and more. Select one for its orbit and passes."
        if class_id == orbits.UNGROUPED else f"{class_name}: predicted (SGP4) positions from CelesTrak. Select one for its orbit and passes.",
        [("CelesTrak", "https://celestrak.org/NORAD/elements/"),
         *([("NASA JPL Horizons (TESS and James Webb)", "https://ssd-api.jpl.nasa.gov/doc/horizons.html")] if class_id == orbits.UNGROUPED else [])],
        loader=partial(orbits.satellite_class, layer_id=class_id), refresh=30 if class_id in ("sat-starlink", "sat-active") else 20,
        color={"sat-active": "#9fd8ff", "sat-stations": "#e6efff", "sat-imaging": "#7ff0c3", "sat-weather": "#8fc9ff", "sat-gnss": "#ffe27a",
               "sat-telecom": "#c99bff", "sat-starlink": "#b8c4d6", "sat-debris": "#ff8f8f"}[class_id])
add(orbits.CLASSIFIED, "Classified satellites (amateur-tracked)", "Flights & space", "Global",
    "Military and intelligence satellites missing from the public catalogues (USA, NROL, NOSS, Mentor...), placed from "
    "element sets that amateur visual observers keep. Only objects observed in the last 30 days; positions can be off by minutes.",
    [("Amateur Optical Tracking (SeeSat-L)", "https://www.mmccants.org/"), ("Mike McCants' element sets", "https://www.mmccants.org/tles/")],
    loader=partial(orbits.satellite_class, layer_id=orbits.CLASSIFIED), refresh=60, color="#ff9b5e")
add("launches", "Space missions", "Flights & space", "Global launch sites",
    "Upcoming orbital launches with rocket, mission, orbit and webcast where published.",
    [("The Space Devs Launch Library 2", "https://thespacedevs.com/llapi")], loader=world.launches, refresh=3600, color="#ff9fe0")
add("sdr", "My SDR receiver", "Flights & space", "Your local antenna",
    "Aircraft decoded by your own dump1090/readsb receiver. Set SDR_AIRCRAFT_URL to a private-network address.",
    [("readsb", "https://github.com/wiedehopf/readsb")], loader=world.sdr_receiver, refresh=10, color="#5cffd1", access="Your receiver")

add("active-fires", "Active fires", "Hazards", "Global, last 24 hours",
    "Satellite thermal detections from VIIRS (375 m) through the NASA FIRMS API." if premium.FIRMS_KEY else
    "Satellite thermal detections from MODIS, via NASA FIRMS' public CSV. Add FIRMS_MAP_KEY for sharper VIIRS detections.",
    [("NASA FIRMS", "https://firms.modaps.eosdis.nasa.gov/")], loader=premium.firms_viirs if premium.FIRMS_KEY else world.active_fires,
    access="Free key (FIRMS_MAP_KEY)" if premium.FIRMS_KEY else "Keyless", refresh=1800, color="#ff6a2b")
add("cyclone-forecasts", "Cyclone tracks and cones", "Hazards", "Atlantic and eastern/central Pacific",
    "NHC and CPHC forecast cones, forecast tracks and past tracks for active storms.",
    [("NOAA NHC", "https://www.nhc.noaa.gov/gis/")], loader=world.cyclone_forecasts, refresh=1800, color="#ff79b0")
add("conflicts", "Conflict events", "News", "Global media coverage",
    "GDELT event-file reports coded as assault, fighting or mass violence, last 3 hours.",
    [("GDELT", "https://www.gdeltproject.org/data.html")], loader=world.conflicts, refresh=900, color="#ff5f5f")

add("rail", "Rail", "Transport", "US, Canada, Finland and Ireland",
    "Live trains from Amtrak, Fintraffic (Finland), Irish Rail, Renfe (Spain), Entur (Norway), KTMB (Malaysia) and Queensland Rail.",
    [("Amtraker", "https://amtraker.com/"), ("Fintraffic", "https://www.digitraffic.fi/en/railway-traffic/"),
     ("Irish Rail", "https://api.irishrail.ie/realtime/"), ("Renfe", "https://data.renfe.com/"), ("Entur", "https://developer.entur.org/"),
     ("KTMB, data.gov.my", "https://developer.data.gov.my/realtime-api/gtfs-realtime"),
     ("Queensland Rail, Translink", "https://translink.com.au/about-translink/open-data")], loader=rail.rail, refresh=60, color="#ffd479")
add("bikeshare", "Bikeshare", "Transport", "Hundreds of cities worldwide",
    "Live dock and bike availability for the nearest bikeshare network.",
    [("CityBikes", "https://api.citybik.es/v2/")], loader=world.bikeshare, local=True, clusters="beside", min_zoom=10, refresh=120, color="#79e3ff")

add("datacenters", "Datacenters", "Infrastructure", "Global, uneven",
    "About 4,900 OpenStreetMap datacenters with operator where mapped.",
    [("OpenStreetMap contributors (ODbL)", "https://www.openstreetmap.org/copyright")], loader=world.datacenters,
    refresh=86400, color="#7aa7ff")
add("dams", "Dams", "Infrastructure", "Global, uneven",
    "About 4,900 notable dams: power dams, large ones, and those Wikipedia writes about.",
    [("OpenStreetMap contributors (ODbL)", "https://www.openstreetmap.org/copyright"),
     ("Wikidata (CC0)", "https://www.wikidata.org/")], loader=world.dams, refresh=86400, color="#64d0ff")
add("submarine-cables", "Submarine cables", "Infrastructure", "Global",
    "Submarine cable routes and landing points. Noncommercial license.",
    [("TeleGeography", "https://www.submarinecablemap.com/")], loader=world.submarine_cables, refresh=86400,
    color="#3fd7c5", access="Keyless · CC BY-NC-SA 3.0")
add("installations", "Mapped installations", "Infrastructure", "Worldwide where mapped",
    "OpenStreetMap military land use and military-tagged features around the view. Incomplete.",
    [("OpenStreetMap contributors (ODbL)", "https://www.openstreetmap.org/copyright")], loader=world.installations,
    local=True, min_zoom=7, refresh=86400, color="#d0a36a")
add("alpr", "Mapped ALPR cameras", "Cameras", "Where mapped in OpenStreetMap",
    "License-plate-reader locations and tags from OpenStreetMap (incl. DeFlock). No plate data.",
    [("OpenStreetMap contributors (ODbL)", "https://www.openstreetmap.org/copyright"), ("DeFlock", "https://deflock.me/")],
    loader=world.alpr, local=True, min_zoom=9, refresh=86400, color="#ff8a5c")

add("austin-cameras", "Austin traffic cameras", "Cameras", "Austin, Texas",
    "City of Austin intersection cameras with current screenshots.",
    [("City of Austin Open Data", "https://data.austintexas.gov/Transportation-and-Mobility/Traffic-Cameras/b4k4-adkb")],
    loader=world.austin_cameras, refresh=600, color="#8ee9b6")
add("caltrans-cameras", "Caltrans highway cameras (live video)", "Cameras", "California, United States",
    "Statewide highway cameras with stills, facing direction and live video where offered.",
    [("Caltrans CWWP2", "https://cwwp2.dot.ca.gov/documentation/cctv/cctv.htm")], loader=world.caltrans_cameras,
    refresh=900, color="#8ee9b6")
add("world-cameras", "Oregon and Tokyo cameras", "Cameras", "Oregon (US) and Tokyo rivers",
    "Oregon road cameras and live video of the rivers in Tokyo.",
    [("ODOT TripCheck", "https://www.tripcheck.com/"), ("Tokyo Metropolitan Government (CC BY 4.0)", "https://catalog.data.metro.tokyo.lg.jp/dataset/t000014d0000000028")],
    loader=world.world_cameras, refresh=86400, color="#8ee9b6")

ref("nyc-cameras", "New York City DOT cameras", "Cameras", "New York City", "Data-sharing agreement", "The provider offers a public viewer and a separate developer data-feed agreement.", "https://www.nyc.gov/html/dot/html/about/datafeeds.shtml")
ref("fl511-cameras", "Florida 511 cameras", "Cameras", "Florida, US", "Permission for redistribution", "Public viewing and third-party reuse have different terms.", "https://fl511.com/privacy#disclaimer")
add("king-county-cameras", "King County road cameras", "Cameras", "King County, Washington",
    "Active cameras from King County Road Services and participating cities.", [("King County Road Services", cameras.KING_COUNTY)],
    loader=cameras.king_county, refresh=600, color="#9be3d4")
add("estonia-road-cameras", "Estonia road weather cameras", "Cameras", "Estonia",
    "Road weather snapshots from the DATEX II gateway. Register with Tark Tee and add TARKTEE_API_KEY to .env.",
    [("Transpordiamet DATEX II", cameras.TARKTEE_DOCS)], loader=cameras.estonia if cameras.TARKTEE_KEY else None,
    access="Registered key (TARKTEE_API_KEY)", refresh=600, color="#9be3d4")
add("houston-cameras", "Houston TranStar cameras", "Cameras", "Greater Houston",
    "Enable CCTV_HOUSTON_ENABLED=1 after obtaining permission for external display.",
    [("Houston TranStar terms", cameras.HOUSTON_TERMS)], loader=cameras.houston if cameras.HOUSTON_ENABLED else None,
    access="Operator permission required", refresh=600, color="#9be3d4")


# Live public feeds without keys (app/services/feeds/live.py). -----------------------------------
add("maryland-cameras", "Maryland road cameras (live video)", "Cameras", "Maryland, US",
    "Maryland CHART highway cameras streaming live video.", [("Maryland CHART", "https://chart.maryland.gov/")],
    loader=live.maryland_cameras, refresh=600, color="#89e0be")
add("nws-alerts", "US weather alerts", "Hazards", "United States",
    "Active National Weather Service warnings, watches and advisories over their areas.",
    [("NOAA National Weather Service", "https://www.weather.gov/documentation/services-web-api")],
    loader=live.nws_alerts, refresh=180, color="#ff7a59")
add("gdacs", "Global disaster alerts", "Hazards", "Global",
    "Earthquakes, tropical cyclones, floods, volcanoes, droughts and wildfires with a GDACS impact level.",
    [("GDACS (UN / European Commission)", "https://www.gdacs.org/")], loader=live.gdacs, refresh=600, color="#ff6b6b")
add("tsunami", "Tsunami messages", "Hazards", "Pacific, Atlantic and Caribbean",
    "Latest warnings, advisories and information statements from the US Tsunami Warning Centers.",
    [("NOAA Tsunami Warning Centers", "https://www.tsunami.gov/")], loader=live.tsunami, refresh=300, color="#59c8ff")
add("volcano-alerts", "Volcano alerts", "Hazards", "United States",
    "US volcanoes at advisory, watch or warning level, with the aviation color code.",
    [("USGS Volcano Hazards Program", "https://volcanoes.usgs.gov/hans-public/")], loader=live.volcanoes, refresh=900, color="#ff9248")
add("sondes", "Weather balloons", "Weather", "Wherever volunteers receive them",
    "Radiosondes in flight: altitude, climb rate and drift, from SondeHub's volunteer receivers.",
    [("SondeHub", "https://sondehub.org/")], loader=live.sondes, refresh=60, color="#f5f0a8")
add("internet-outages", "Internet outages", "Infrastructure", "Global, by country",
    "Countries with automatic internet-connectivity outage signals in the last 6 hours.",
    [("IODA, Georgia Tech", "https://ioda.inetintel.cc.gatech.edu/")], loader=live.outages, refresh=600, color="#ff5ca8")
add("radiation", "Radiation readings", "Weather", "Worldwide where volunteers measure",
    "Latest Safecast Geiger-counter reading per device in the last day.",
    [("Safecast (CC0)", "https://safecast.org/data/")], loader=live.radiation, refresh=1800, color="#c6ff6b")
add("air-sensors", "Air quality sensors", "Weather", "Worldwide, densest in Europe",
    "Citizen PM2.5 and PM10 sensors, 5-minute averages.",
    [("Sensor.Community (ODbL)", "https://sensor.community/")], loader=live.air_sensors, refresh=300, color="#b0e57c")
add("norway-ships", "Norway AIS vessels", "Oceans & nature", "Norwegian coast",
    "Ships along the Norwegian coast reporting AIS in the last 30 minutes, with course and speed.",
    [("Norwegian Coastal Administration (NLOD)", "https://kystdatahuset.no/")], loader=live.norway_ships, refresh=90, color="#86cdf1")
add("airport-delays", "US airport delays", "Transport", "United States",
    "FAA ground stops, ground delays, arrival and departure delays and closures.",
    [("FAA NAS Status", "https://nasstatus.faa.gov/")], loader=live.airport_delays, refresh=300, color="#ffb347")

# 511 cameras: free developer keys. Each switches on when its key is in .env; until then it is listed as a reference.
for camera_id, (variable, base, region, name) in live.FIVE_ONE_ONE.items():
    if live.key_for(camera_id):
        add(camera_id, f"{name} cameras (live video)", "Cameras", region,
            f"{name} cameras with live video where published.", [(name, f"{base}/developers/doc")],
            loader=live.five_one_one(camera_id), refresh=900, access=f"Free key ({variable})", color="#89e0be")
    else:
        ref(camera_id, f"{name} cameras (live video)", "Cameras", region, f"Free key: add {variable} to .env",
            f"Live video for {region} cameras. Get a free developer key from {name}, add {variable} to .env and restart.",
            f"{base}/developers/doc")


# Optional layers: each needs a free account key and appears only when it is configured. ---------
if optional.MAPILLARY_TOKEN:
    add("mapillary", "Street-level images", "Cameras", "Worldwide where contributed",
        "Crowd-sourced Mapillary photos near the map center, with capture heading.",
        [("Mapillary", "https://www.mapillary.com/developer/api-documentation")],
        loader=optional.mapillary_images, local=True, min_zoom=13, refresh=3600,
        access="Free key (MAPILLARY_CLIENT_TOKEN)", color="#35af6d")
if optional.OPENAQ_KEY:
    add("openaq", "Air quality monitors", "Weather", "Worldwide stations",
        "Government and research air-quality monitoring locations from OpenAQ.",
        [("OpenAQ", "https://docs.openaq.org/")], loader=optional.openaq_stations, local=True, min_zoom=7,
        refresh=1800, access="Free key (OPENAQ_API_KEY)", color="#c4f27a")
if optional.TOMTOM_KEY:
    add("tomtom-flow", "Live traffic flow", "Transport", "Worldwide road network",
        "TomTom relative traffic flow. Tiles are proxied so the key stays on the server.",
        [("TomTom", "https://developer.tomtom.com/traffic-api/documentation/traffic-flow/raster-flow-tiles")],
        tiles=["/api/v1/tiles/tomtom-flow/{z}/{x}/{y}.png"], min_zoom=6, max_zoom=18, refresh=120, opacity=0.85,
        access="Free key (TOMTOM_API_KEY)")


# Live video and more cameras -------------------------------------------------------------------
LIVE = "Live radio & streams"
add("live-radio", "Live radio", LIVE, "About 20,000 stations worldwide",
    "Internet radio stations at their location; click one to listen in the page.",
    [("Radio Browser", "https://www.radio-browser.info/")], loader=media.live_radio, refresh=43200, color="#f5c96b")
add("alertca-cameras", "Wildfire cameras (California)", "Cameras", "California and Nevada",
    "ALERTCalifornia mountain-top fire cameras with their current heading; frames refresh every minute.",
    [("ALERTCalifornia, UC San Diego", "https://alertcalifornia.org/")], loader=media.alertcalifornia, refresh=600, color="#ffb35c")
add("volcano-cameras", "Volcano cameras", "Cameras", "Alaska, Hawaii, Cascades and more",
    "USGS and FAA cameras watching active volcanoes.",
    [("USGS Volcano Hazards Program", "https://volcview.wr.usgs.gov/ashcam-gui/")], loader=media.volcano_cameras, refresh=900, color="#ff7360")
keyed("youtube-live", "YouTube live streams", "Cameras", "Worldwide, near the map center",
    "Live YouTube streams geotagged near the map center: city cams, ports, airports, nature and news.",
    [("YouTube Data API", "https://developers.google.com/youtube/v3/docs/search/list")], "YOUTUBE_API_KEY", media.YOUTUBE_KEY,
    loader=media.youtube_live, local=True, min_zoom=5, refresh=1800, color="#ff4f5e")
keyed("nps-webcams", "National park webcams", "Cameras", "US national parks",
    "National Park Service webcams; some stream live.",
    [("National Park Service API", "https://www.nps.gov/subjects/developer/api-documentation.htm")], "NPS_API_KEY", media.NPS_KEY,
    loader=media.nps_webcams, refresh=3600, color="#9bd17a")
keyed("windy-webcams", "Windy webcams", "Cameras", "Worldwide, near the map center",
    "Webcams from the Windy network within 100 km of the map center, with live and timelapse players.",
    [("Windy Webcams API", "https://api.windy.com/webcams")], "WINDY_API_KEY", media.WINDY_KEY,
    loader=media.windy_webcams, local=True, min_zoom=6, refresh=600, color="#7cc8ff")


# Traffic sensors and disruptions ----------------------------------------------------------------
add("finland-traffic", "Finland road speeds", "Transport", "Finland",
    "About 500 road sensors with 5-minute average speed and vehicles per hour in each direction.",
    [("Fintraffic Digitraffic (CC BY 4.0)", "https://www.digitraffic.fi/en/road-traffic/")], loader=more.finland_tms, refresh=120, color="#5ee08a")
add("london-roadworks", "London road disruptions", "Transport", "London",
    "Road works, incidents and closures from Transport for London.",
    [("Transport for London", "https://api.tfl.gov.uk/")], loader=more.tfl_disruptions, refresh=300, color="#ff9f43")
ref("england-highways", "England motorway incidents", "Transport", "England's motorways and major A roads", "Free key: not built yet",
    "National Highways publishes closures and incidents (DATEX II) to registered developers; the format could not be checked without a key.",
    "https://developer.data.nationalhighways.co.uk/")

# GPS-type positions -----------------------------------------------------------------------------
add("scooters", "Shared scooters and bikes", "Transport", "About 1,000 systems worldwide, near the map center",
    "Available free-floating e-scooters and bikes from operators that publish GBFS open data (Lime, Voi, Dott, Bolt and more where open).",
    [("MobilityData GBFS catalog", "https://github.com/MobilityData/gbfs")], loader=more.gbfs_vehicles, local=True, clusters="beside", min_zoom=10, refresh=120, color="#ffb3f0")
add("gps-traces", "Public GPS traces", "Transport", "Worldwide, near the map center",
    "GPS tracks people uploaded to OpenStreetMap: where people actually walk, cycle and drive (historical).",
    [("OpenStreetMap contributors (ODbL)", "https://www.openstreetmap.org/traces")], loader=more.gps_traces, local=True, min_zoom=11, refresh=86400, color="#c3a6ff")
keyed("fishing-vessels", "Fishing activity", "Oceans & nature", "Worldwide oceans",
    "Apparent fishing effort over the last 30 days from Global Fishing Watch (AIS, 4Wings heatmap).",
    [("Global Fishing Watch", "https://globalfishingwatch.org/our-apis/")], "GFW_API_TOKEN", premium.GFW_TOKEN,
    tiles=["/api/v1/tiles/gfw/{z}/{x}/{y}.png"], max_zoom=12, refresh=21600, color="#ff7a3d", opacity=0.85)
keyed("conflicts-live", "Liveuamap conflict events", "News", "Worldwide, last 24 hours",
    "Conflict events Liveuamap has placed on its maps in the last day, beside GDELT's events. Metered key: at most one read "
    "every 5 minutes and LIVEUAMAP_DAILY_READS a day (default 300).",
    [("Liveuamap", "https://liveuamap.com/")], "LIVEUAMAP_API_KEY", premium.LIVEUAMAP_KEY, paid=True,
    loader=premium.liveuamap, refresh=300, color="#ff4d4f")
keyed("world-news", "World News API", "News", "Worldwide, near the map center",
    "Recent articles about places within 100 km of the camera, from thousands of outlets in many languages.",
    [("World News API", "https://worldnewsapi.com/docs/")], "WORLDNEWSAPI_KEY", premium.WORLDNEWS_KEY,
    loader=premium.world_news, local=True, min_zoom=5, refresh=1800, color="#f2a7d8")
ref("animal-tracking", "Tracked animals", "Oceans & nature", "Worldwide studies", "Free account: not built yet",
    "Movebank GPS-tagged animals. Most studies need an account and the study owner's permission.", "https://www.movebank.org/")

# Alerts and environment -------------------------------------------------------------------------
add("europe-warnings", "Europe weather warnings", "Hazards", "38 European countries",
    "Countries with Moderate or worse weather warnings from their national weather services.",
    [("Meteoalarm (EUMETNET)", "https://meteoalarm.org/")], loader=more.meteoalarm, refresh=1800, color="#ffc53d")
add("canada-alerts", "Canada weather alerts", "Hazards", "Canada",
    "Weather warnings, watches and advisories with their areas.",
    [("Environment and Climate Change Canada", "https://api.weather.gc.ca/")], loader=more.canada_alerts, refresh=900, color="#ff9f43")
add("uk-floods", "England flood warnings", "Hazards", "England",
    "Flood alerts and warnings currently in force.",
    [("Environment Agency (OGL)", "https://environment.data.gov.uk/flood-monitoring/doc/reference")], loader=more.uk_floods, refresh=900, color="#7ad3ff")
add("emsc-quakes", "Earthquakes (EMSC)", "Hazards", "Global, fastest in Europe",
    "Earthquakes in the last 24 hours from the European-Mediterranean Seismological Centre.",
    [("EMSC", "https://www.seismicportal.eu/")], loader=more.emsc_quakes, refresh=300, color="#ffc53d")
add("tides", "Tide gauges", "Weather", "US coasts and Great Lakes, near the map center",
    "Latest water level at the NOAA gauges nearest the map center.",
    [("NOAA Tides & Currents", "https://tidesandcurrents.noaa.gov/")], loader=more.tides, local=True, clusters="beside", min_zoom=4, refresh=600, color="#4dabf7")
keyed("purpleair", "PurpleAir sensors", "Weather", "Worldwide, near the map center",
    "Outdoor PurpleAir sensors with 10-minute PM2.5.", [("PurpleAir", "https://develop.purpleair.com/")],
    "PURPLEAIR_API_KEY", more.PURPLEAIR_KEY, loader=more.purpleair, local=True, min_zoom=7, refresh=600, color="#c084fc")
keyed("birds", "Bird sightings", "Oceans & nature", "Worldwide, near the map center",
    "Birds reported to eBird in the last 3 days within 25 km of the map center.", [("eBird", "https://documenter.getpostman.com/view/664302/S1ENwy59")],
    "EBIRD_API_KEY", more.EBIRD_KEY, loader=more.ebird, local=True, min_zoom=8, refresh=1800, color="#9be7a5")

# Power, internet and infrastructure ------------------------------------------------------------
add("uk-carbon", "GB grid carbon intensity", "Infrastructure", "Great Britain",
    "Forecast carbon intensity and generation mix of electricity in each region this half hour.",
    [("Carbon Intensity API (NESO)", "https://carbonintensity.org.uk/")], loader=more.uk_carbon, refresh=1800, color="#8fd16a")
add("ercot", "Texas grid demand", "Infrastructure", "Texas",
    "Live demand and available capacity on the ERCOT grid.", [("ERCOT", "https://www.ercot.com/gridmktinfo/dashboards")],
    loader=more.ercot, refresh=300, color="#ffc53d")
add("us-grid", "US grid demand", "Infrastructure", "United States",
    "Hourly electricity demand of US balancing authorities.", [("US EIA Grid Monitor", "https://www.eia.gov/opendata/")],
    loader=more.eia_demand, refresh=3600, color="#ffd43b",
    access="Free key (EIA_API_KEY)" if more.EIA_KEY else "Keyless (shared DEMO_KEY; add EIA_API_KEY for more)")
add("ripe-atlas", "Internet probes", "Infrastructure", "Global",
    "About 15,000 connected RIPE Atlas probes measuring the internet from homes and networks.",
    [("RIPE NCC", "https://atlas.ripe.net/")], loader=more.ripe_atlas, refresh=21600, color="#7aa7ff")
keyed("ev-chargers", "EV chargers", "Infrastructure", "Worldwide, near the map center",
    "Electric-vehicle charging locations within 25 km of the map center.", [("Open Charge Map", "https://openchargemap.org/site/develop/api")],
    "OPENCHARGEMAP_API_KEY", more.OCM_KEY, loader=more.charge_points, local=True, min_zoom=9, refresh=86400, color="#5ee08a")
keyed("cell-towers", "Cell towers", "Infrastructure", "Worldwide, near the map center",
    "Estimated positions of mobile network cells within about 1 km of the map center.", [("OpenCelliD", "https://opencellid.org/")],
    "OPENCELLID_API_KEY", more.OPENCELLID_KEY, loader=more.cell_towers, local=True, min_zoom=13, refresh=86400, color="#7ad3ff")
ref("europe-grid", "European grid generation", "Infrastructure", "Europe", "Free key: not built yet",
    "ENTSO-E publishes live generation and load for every European country to registered users (request a token by email).",
    "https://transparency.entsoe.eu/")

# Society and places -----------------------------------------------------------------------------
add("airports", "Large and medium airports", "Flights & space", "Worldwide",
    "Large and medium airports with codes and elevation.", [("OurAirports (public domain)", "https://ourairports.com/data/")],
    loader=more.airports, refresh=7 * 86400, color="#d0e4ee")
add("uk-crime", "Street crime", "Society", "England, Wales and Northern Ireland, near the map center",
    "Crimes reported within one mile of the map center in the latest published month.",
    [("data.police.uk (OGL)", "https://data.police.uk/docs/")], loader=more.uk_crime, local=True, min_zoom=12, refresh=86400, color="#ff9f43")
add("france-fuel", "France fuel prices", "Infrastructure", "France",
    "Live pump prices at about 10,000 French fuel stations.",
    [("Ministère de l'Économie (Licence Ouverte)", "https://www.prix-carburants.gouv.fr/rubrique/opendata/")],
    loader=more.france_fuel, refresh=1800, color="#ffd43b")
keyed("reliefweb", "Ongoing disasters (ReliefWeb)", "Hazards", "Worldwide",
    "Ongoing disasters tracked by UN OCHA, placed at the main affected country.", [("ReliefWeb", "https://apidoc.reliefweb.int/")],
    "RELIEFWEB_APPNAME", more.RELIEFWEB_APPNAME, loader=more.reliefweb, refresh=3600, color="#ff8a5c")


# More cameras, ferries, roads, rivers, warnings, radar and places ---------------------------------
add("texas-cameras", "Texas highway cameras", "Cameras", "Texas, statewide",
    "TxDOT cameras that are online in all 25 districts; the snapshot loads when you open a card.",
    [("Texas Department of Transportation", "https://its.txdot.gov/")], loader=extra.txdot_cameras, refresh=3600, color="#89e0be")
add("catalonia-cameras", "Catalonia road cameras", "Cameras", "Catalonia, Spain",
    "Servei Català de Trànsit road cameras.", [("Generalitat de Catalunya (open data)", "https://www.gencat.cat/transit/opendata/")],
    loader=extra.catalonia_cameras, refresh=86400, color="#89e0be")
add("iceland-cameras", "Iceland road cameras", "Cameras", "Iceland",
    "Road cameras on Iceland's national roads.", [("Vegagerðin", "https://www.vegagerdin.is/")],
    loader=extra.iceland_cameras, refresh=86400, color="#89e0be")
add("nz-cameras", "New Zealand highway cameras", "Cameras", "New Zealand",
    "NZ Transport Agency highway cameras that are online.", [("NZ Transport Agency Waka Kotahi", "https://www.journeys.nzta.govt.nz/traffic-cameras")],
    loader=extra.nz_cameras, refresh=3600, color="#89e0be")
add("wa-ferries", "Washington State ferries", "Transport", "Puget Sound, Washington",
    "Every Washington State Ferries vessel in service, with route, speed and heading.",
    [("WSDOT Ferries", "https://wsdot.wa.gov/ferries/api/vessels/rest/help")], loader=extra.wa_ferries, refresh=30, color="#86cdf1")
add("autobahn", "German motorway warnings", "Transport", "Germany's motorways",
    "Current jams, hazards and closures on every Autobahn; red means a delay of 15 minutes or more.",
    [("Autobahn GmbH des Bundes", "https://autobahn.api.bund.dev/")], loader=extra.autobahn, refresh=300, color="#ff9f43")
add("german-rivers", "German river levels", "Weather", "Germany's federal waterways",
    "About 600 live water-level gauges, colored low, normal or high.",
    [("WSV Pegelonline", "https://www.pegelonline.wsv.de/")], loader=extra.german_rivers, refresh=900, color="#4dabf7")
add("germany-warnings", "Germany weather warnings", "Hazards", "Germany, by district",
    "Deutscher Wetterdienst warnings for each district (light frost alerts left out).",
    [("Deutscher Wetterdienst", "https://www.dwd.de/")], loader=extra.dwd_warnings, refresh=900, color="#ff9f43")
add("ireland-warnings", "Ireland weather warnings", "Hazards", "Ireland",
    "Met Éireann weather warnings in force.", [("Met Éireann (CC BY 4.0)", "https://www.met.ie/about-us/specialised-services/open-data")],
    loader=extra.ireland_warnings, refresh=900, color="#ffd43b")
add("world-radar", "Rain radar (worldwide)", "Weather", "About 100 countries with weather radar",
    "Latest radar mosaic from national weather services, updated every 10 minutes.",
    [("RainViewer", "https://www.rainviewer.com/api.html")], tiles=["/api/v1/tiles/rainviewer/{z}/{x}/{y}.png"],
    max_zoom=7, refresh=300, opacity=0.75)
add("wikipedia", "Wikipedia nearby", "Society", "Worldwide, near the map center",
    "Wikipedia articles about places within 10 km of the map center, with a photo and a short summary.",
    [("Wikipedia (CC BY-SA)", "https://www.mediawiki.org/wiki/API:Geosearch")], loader=extra.wikipedia_nearby, local=True,
    min_zoom=9, refresh=86400, color="#e6e6e6")
add("commons-photos", "Photos nearby", "Cameras", "Worldwide, near the map center",
    "Geotagged Wikimedia Commons photos within 3 km of the map center.",
    [("Wikimedia Commons", "https://commons.wikimedia.org/")], loader=extra.commons_photos, local=True, min_zoom=12, refresh=86400, color="#f0c785")
add("power-plants", "Power plants", "Infrastructure", "Worldwide",
    "About 22,000 power plants of 10 MW and more, colored by fuel.",
    [("WRI Global Power Plant Database (CC BY 4.0)", "https://datasets.wri.org/dataset/globalpowerplantdatabase")],
    loader=extra.power_plants, refresh=30 * 86400, color="#ffd43b")


# S2 Underground GhostMaps: CC BY-NC-SA 4.0, so non-commercial use only; the access line says so on every layer.
for _id, _title, _pattern, _colour in ghostmaps.PRODUCTS:
    add(f"ghostmaps-{_id}", f"GhostMaps: {_title}", "News", "Regions S2 Underground covers",
        f"{_title} from S2 Underground's open-source intelligence maps, the newest edition in their public repository. "
        "Compiled from public reporting; positions and claims are theirs, not verified by Panopta.",
        [("S2 Underground GhostMaps", ghostmaps.REPO_URL), ("Licence: CC BY-NC-SA 4.0 (non-commercial)", ghostmaps.LICENCE_URL)],
        loader=partial(ghostmaps.load_product, _id), access="CC BY-NC-SA 4.0 · non-commercial use only",
        refresh=max(60, ghostmaps.poll_seconds()), color=_colour)


# Open data added in the duetedits round --------------------------------------------------------------------------
# Each loader lives in its own theme module; opt-in sources register as reference entries (with the switch to
# turn them on) until their environment variable is set, like the keyed layers above.
def switch(identifier, name, category, coverage, description, sources, variable, enabled, *, why, **options):
    """A keyless source that stays off unless the operator opts in, because of its terms or its format."""
    if enabled:
        add(identifier, name, category, coverage, description, sources, access=f"Keyless, opt-in ({variable}=1)", **options)
    else:
        ref(identifier, name, category, coverage, f"Opt-in: set {variable}=1 in .env",
            f"{description} {why} Set {variable}=1 in .env and restart to turn it on.", sources[0][1])


def wms_3857(base, layer, version="1.3.0"):
    axis = "crs" if version == "1.3.0" else "srs"
    return (f"{base}?service=WMS&request=GetMap&version={version}&layers={layer}&styles=&{axis}=EPSG:3857"
            "&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png&transparent=true")


AWC_SOURCE = ("NOAA Aviation Weather Center", aviation_hazards.AWC_DOCS)

# Air and space
add("sigmets", "SIGMETs and weather advisories", "Flights & space", "Worldwide (advisories over the US)",
    "Turbulence, icing, volcanic ash and thunderstorm areas that pilots are warned about, coloured by hazard, with their flight levels.",
    [AWC_SOURCE], loader=aviation_hazards.sigmets, refresh=300, color="#ffa94d")
add("g-airmets", "G-AIRMETs (US)", "Flights & space", "Contiguous United States",
    "Graphical AIRMETs in force now: turbulence, icing, low cloud, mountain obscuration and wind shear.",
    [AWC_SOURCE], loader=aviation_hazards.gairmets, refresh=600, color="#74c0fc")
switch("pilot-reports", "Pilot reports (PIREPs)", "Flights & space", "Mostly North America",
    "Turbulence and icing reported by pilots in the last two hours.", [AWC_SOURCE], "AWC_PIREPS_ENABLED",
    aviation_hazards.PIREPS_ENABLED, why="Its endpoint could not be checked live when this layer was built.",
    loader=aviation_hazards.pilot_reports, refresh=600, color="#ffe066")
add("gliders", "Gliders and paragliders", "Flights & space", "Worldwide, near the map center",
    "Gliders, tow planes, paragliders and other light aircraft from the Open Glider Network, which flight trackers often miss. "
    "Owners who opted out are hidden.", [("Open Glider Network (ODbL)", "https://www.glidernet.org/")],
    loader=aviation_hazards.gliders, local=True, clusters="all", min_zoom=5, refresh=60, color="#ffec99", precision=2)
add("fireballs", "Fireballs", "Flights & space", "Worldwide",
    "Bright meteors and bolides detected by US government sensors, with the energy each released.",
    [("NASA CNEOS", "https://cneos.jpl.nasa.gov/fireballs/")], loader=space_events.fireballs, refresh=6 * 3600, color="#ff922b")
add("meteors", "Meteor trajectories", "Flights & space", "Worldwide (where cameras are)",
    "Yesterday's meteors measured by the Global Meteor Network's cameras, drawn as streaks at their real height (80 to 120 km).",
    [("Global Meteor Network (CC BY 4.0)", "https://globalmeteornetwork.org/data/")], loader=space_events.meteors,
    refresh=6 * 3600, color="#9ad8ff")
add("satnogs", "Satellite ground stations", "Flights & space", "Worldwide",
    "Volunteer SatNOGS stations that listen to satellites, with the bands they cover.",
    [("SatNOGS Network (CC BY-SA 4.0)", "https://network.satnogs.org/")], loader=space_events.satnogs_stations,
    refresh=6 * 3600, color="#69db7c")
add("earth-photos", "Whole-Earth photos (DSCOVR)", "Flights & space", "The sunlit side of Earth",
    "Today's full-disk photos from NASA's EPIC camera, 1.5 million km away, pinned where the spacecraft looked straight down.",
    [("NASA EPIC", "https://epic.gsfc.nasa.gov/")], loader=space_events.earth_photos, refresh=3 * 3600, color="#91a7ff")
add("solar-storms", "Solar flares and storms", "Flights & space", "The Sun, drawn over the place it was overhead",
    "Solar flares, coronal mass ejections and geomagnetic storms of the last 30 days. Research data; NOAA SWPC is the official forecast.",
    [("NASA DONKI (CCMC)", "https://kauai.ccmc.gsfc.nasa.gov/DONKI/")], loader=space_events.solar_storms, refresh=1800, color="#e599f7")
add("neutrinos", "Neutrino alerts (IceCube)", "Flights & space", "The sky, drawn over the place it was overhead",
    "High-energy neutrinos caught in the ice under the South Pole, placed where their source in the sky was overhead when they arrived.",
    [("IceCube via NASA GCN", space_events.ICECUBE)], loader=space_events.neutrinos, refresh=1800, color="#ffd43b")
add("magnetic-poles", "Wandering magnetic poles", "Flights & space", "The Arctic and the Southern Ocean",
    "Where the north and south magnetic poles are, and the paths the World Magnetic Model 2025 gives them.",
    [("NOAA NCEI", "https://www.ncei.noaa.gov/products/wandering-geomagnetic-poles")], loader=space_events.magnetic_poles,
    refresh=30 * 86400, color="#ff8787")
switch("ionosphere", "Ionosphere electron content", "Flights & space", "Worldwide",
    "Total electron content of the ionosphere, which bends GPS and radio signals.", [("NOAA SWPC GloTEC", "https://www.swpc.noaa.gov/products/glotec")],
    "GLOTEC_ENABLED", space_events.GLOTEC_ENABLED, why="Its file format could only be read from the documentation when this layer was built.",
    loader=space_events.ionosphere, refresh=900, color="#ffd43b")

# Hazards
add("copernicus-ems", "Disaster damage mapping (Copernicus)", "Hazards", "Worldwide",
    "Every disaster the EU's rapid mapping service is working on, with links to its damage maps.",
    [("Copernicus Emergency Management Service", disasters.CEMS_SITE)], loader=disasters.copernicus_activations,
    refresh=1800, color="#ffa94d")
add("nsw-fires", "NSW bush fires", "Hazards", "New South Wales, Australia",
    "Every current bush and grass fire in New South Wales, with its warning level and fire area.",
    [("NSW Rural Fire Service (CC BY 4.0)", "https://www.rfs.nsw.gov.au/news-and-media/stay-up-to-date/feeds")],
    loader=disasters.nsw_fires, refresh=900, color="#ff6b3d")
add("avalanche-danger", "Avalanche danger", "Hazards", "Switzerland and US mountain ranges",
    "Today's avalanche danger level by forecast region, on the European five-step scale. Empty outside the winter season.",
    [("WSL Institute for Snow and Avalanche Research SLF (CC BY 4.0)", "https://www.slf.ch/en/services-and-products/slf-data-service/"),
     ("Avalanche.org", "https://avalanche.org/")], loader=disasters.avalanche_danger, refresh=3600, color="#ffe14d")
add("us-drought", "US drought", "Hazards", "United States",
    "This week's drought intensity, from abnormally dry (D0) to exceptional drought (D4).",
    [("US Drought Monitor (NDMC, USDA, NOAA)", "https://droughtmonitor.unl.edu/")], loader=disasters.us_drought,
    refresh=86400, color="#ffaa00")
add("japan-quakes", "Japan earthquakes", "Hazards", "Japan",
    "Earthquake reports from the Japan Meteorological Agency, with the strongest shaking (shindo) and any tsunami message.",
    [("P2PQuake (JMA data)", "https://www.p2pquake.net/develop/json_api_v2/")], loader=disasters.japan_quakes,
    refresh=120, color="#ffd43b")
add("nz-quakes", "New Zealand earthquakes", "Hazards", "New Zealand",
    "Felt earthquakes in New Zealand from GeoNet, with magnitude and felt intensity.",
    [("GeoNet (CC BY 3.0 NZ)", "https://api.geonet.org.nz/")], loader=disasters.nz_quakes, refresh=300, color="#ffa94d")
add("nz-volcanoes", "New Zealand volcano alerts", "Hazards", "New Zealand",
    "Volcanic alert levels and aviation colour codes for New Zealand's volcanoes.",
    [("GeoNet (CC BY 3.0 NZ)", "https://www.geonet.org.nz/volcano")], loader=disasters.nz_volcanoes, refresh=3600, color="#ff6b6b")
switch("smoke-plumes", "Smoke plumes", "Hazards", "North America",
    "Smoke over North America drawn by NOAA analysts from satellite images, light, medium or heavy.",
    [("NOAA Hazard Mapping System", "https://www.ospo.noaa.gov/products/land/hms.html")], "HMS_SMOKE_ENABLED", disasters.HMS_SMOKE_ENABLED,
    why="The daily files carry no stated licence and their folder could only be read from the documentation.",
    loader=disasters.smoke_plumes, refresh=3600, color="#adb5bd")

# Energy and networks
add("europe-power", "European power mix", "Infrastructure", "38 European countries",
    "Live electricity generation by source in each country, coloured by renewable share. Countries arrive two a minute after a restart.",
    [("Energy-Charts, Fraunhofer ISE (CC BY 4.0)", "https://api.energy-charts.info/")], loader=power.europe_power,
    refresh=65, color="#51cf66")
add("wind-turbines", "Wind turbines (US)", "Infrastructure", "United States, near the map center",
    "Every utility-scale wind turbine within about 60 km, drawn as a tower and rotor at its real hub height and size.",
    [("US Wind Turbine Database (USGS, LBNL, ACP)", "https://energy.usgs.gov/uswtdb/")], loader=power.wind_turbines,
    local=True, min_zoom=8, refresh=7 * 86400, color="#e7f5ff", bbox=(-180.0, 13.0, -64.0, 72.0))
add("radio-spots", "Amateur radio signals", "Infrastructure", "Worldwide",
    "Who heard whom in the last 10 minutes: digital amateur radio signals from sender to receiver, coloured by band.",
    [("PSKReporter", "https://pskreporter.info/")], loader=networks.radio_spots, refresh=600, color="#0ca678")
add("tor-relays", "Tor relays", "Infrastructure", "Worldwide",
    "Running Tor relays with a known location; exit relays in red.",
    [("Tor Project Onionoo (CC0)", "https://metrics.torproject.org/onionoo.html")], loader=networks.tor_relays,
    refresh=6 * 3600, color="#b197fc")
add("route-collectors", "Internet route collectors", "Infrastructure", "Worldwide",
    "RIPE NCC's collectors that record the internet's routing table at exchanges worldwide, with how many networks feed each.",
    [("RIPE NCC RIS via RIPEstat", "https://stat.ripe.net/docs/data_api")], loader=networks.route_collectors,
    refresh=3600, color="#4dabf7")

# Oceans
add("argo-floats", "Argo floats", "Oceans & nature", "World ocean",
    "Thousands of drifting robots that dive to 2,000 m and surface every ten days, at their latest position this week.",
    [("Argo GDAC (Ifremer)", "https://argo.ucsd.edu/data/")], loader=seas.argo, refresh=6 * 3600, color="#ffd43b")
add("coral-bleaching", "Coral bleaching alerts", "Oceans & nature", "Tropical seas",
    "NOAA Coral Reef Watch's daily 5 km bleaching alert areas, from no stress (clear) to alert level 2 (red).",
    [("NOAA Coral Reef Watch", "https://coralreefwatch.noaa.gov/product/5km/")],
    tiles=["https://pae-paha.pacioos.hawaii.edu/erddap/wms/dhw_5km/request?service=WMS&request=GetMap&version=1.1.1"
           "&layers=dhw_5km:CRW_BAA&styles=&srs=EPSG:4326&bbox={bbox-epsg-4326}&width=256&height=256&format=image/png&transparent=true"],
    max_zoom=7, refresh=86400, opacity=0.75)
add("marine-forecast", "Waves and currents", "Oceans & nature", "World ocean, near the map center",
    "Wave height and direction, swell, currents and sea temperature now, on a 1° grid around the map center.",
    [("Open-Meteo Marine (CC BY 4.0, non-commercial)", "https://open-meteo.com/en/docs/marine-weather-api")],
    loader=seas.marine_forecast, local=True, min_zoom=3, refresh=3600, color="#74c0fc", precision=1)
add("ocean-gliders", "Ocean gliders", "Oceans & nature", "Mostly US waters",
    "Underwater gliders now at sea, at their latest surfacing.",
    [("US IOOS Glider DAC", "https://gliders.ioos.us/")], loader=seas.ocean_gliders, refresh=3600, color="#3bc9db")
add("marine-life", "Marine species sightings", "Oceans & nature", "World ocean",
    "Recent marine species records shared with OBIS, the Ocean Biodiversity Information System.",
    [("OBIS", "https://obis.org/")], loader=seas.marine_life, refresh=6 * 3600, color="#63e6be")
add("ports", "World ports", "Oceans & nature", "Worldwide",
    "About 3,800 ports with their size, depths and the largest ship each can take.",
    [("NGA World Port Index (Pub. 150)", "https://msi.nga.mil/Publications/WPI")], loader=seas.world_ports,
    refresh=7 * 86400, color="#ffe066")
add("icebergs", "Antarctic icebergs", "Oceans & nature", "Southern Ocean",
    "Named giant icebergs drifting around Antarctica, some longer than 50 nautical miles.",
    [("US National Ice Center", "https://usicecenter.gov/Products/AntarcIcebergs")], loader=seas.icebergs,
    refresh=86400, color="#e3fafc")
add("meteorites", "Meteorite landings", "Oceans & nature", "Worldwide",
    "Meteorites seen falling, and finds of a kilogram or more, with their class and mass.",
    [("The Meteoritical Society via NASA", "https://data.nasa.gov/dataset/meteorite-landings"),
     ("Meteoritical Bulletin Database", "https://www.lpi.usra.edu/meteor/")], loader=heritage.meteorites,
    refresh=30 * 86400, color="#c0a080")

# Africa from space (Digital Earth Africa; datacube WMS)
DE_AFRICA = ("Digital Earth Africa", "https://www.digitalearthafrica.org/platform-resources/services")
AFRICA = (-26.0, -36.0, 64.0, 38.0)
add("africa-water", "Africa surface water", "Maps & imagery", "Africa",
    "How often each spot in Africa has been under water in 40 years of Landsat images, from never to always.",
    [DE_AFRICA], tiles=[wms_3857("https://ows.digitalearth.africa/wms", "wofs_ls_summary_alltime").replace("=256", "=512")], tile_size=512, photo=True,
    max_zoom=12, refresh=30 * 86400, opacity=0.8, bbox=AFRICA)
add("africa-crops", "Africa cropland", "Maps & imagery", "Africa",
    "Where crops are grown across Africa, mapped from satellite images.",
    [DE_AFRICA], tiles=[wms_3857("https://ows.digitalearth.africa/wms", "crop_mask").replace("=256", "=512")], tile_size=512, photo=True,
    max_zoom=12, refresh=30 * 86400, opacity=0.7, bbox=AFRICA)

# The human world
add("ancient-places", "Ancient places", "Society", "The Greek and Roman world, near the map center",
    "Cities, sanctuaries, forts and other places of the ancient world within 250 km of the map center.",
    [("Pleiades (CC BY 3.0)", "https://pleiades.stoa.org/")], loader=heritage.ancient_places, local=True,
    clusters="all", min_zoom=5, refresh=7 * 86400, color="#e9c46a", bbox=(-30.0, -10.0, 90.0, 65.0))
add("roman-empire", "Roman Empire map", "Maps & imagery", "The Roman world",
    "The Digital Atlas of the Roman Empire: roads, cities and forts with their Latin and Greek names.",
    [("Digital Atlas of the Roman Empire (CC BY 4.0, Johan Åhlfeldt)", "https://imperium.ahlfeldt.se/")],
    tiles=["https://dh.gu.se/tiles/imperium/{z}/{x}/{y}.png"], min_zoom=3, max_zoom=11, refresh=30 * 86400, opacity=0.9)
add("languages", "World languages", "Society", "Worldwide",
    "Where each of the world's languages is spoken, one point per language, coloured by macro-area.",
    [("Glottolog (CC BY 4.0)", "https://glottolog.org/")], loader=heritage.languages, refresh=30 * 86400, color="#74c0fc")
add("night-sky", "Night sky darkness", "Society", "Worldwide",
    "How many stars people could see from where they stood in 2025: a light-pollution map made by citizens.",
    [("Globe at Night (NOIRLab, CC BY 4.0)", "https://globeatnight.org/")], loader=heritage.night_sky,
    refresh=30 * 86400, color="#5c7cfa")

# Sources free for personal, non-commercial use or with no published terms (Panopta is run for one person's own use).
NONCOMMERCIAL = "Free for personal, non-commercial use"
add("gravitational-waves", "Gravitational-wave alerts", "Flights & space", "The sky, drawn where it was overhead",
    "Significant LIGO, Virgo and KAGRA alerts. A wave comes from the sky, so each event sits where its most likely sky position "
    "was straight overhead when it arrived. Click for the likely source (two black holes, neutron stars) and its false-alarm rate.",
    [("GraceDB public alerts (LIGO, Virgo, KAGRA)", "https://gracedb.ligo.org/superevents/public/")],
    loader=noncommercial.gravitational_waves, refresh=3600, color="#e599f7")
add("neutron-monitors", "Neutron monitors (cosmic rays)", "Flights & space", "Worldwide",
    "Hourly cosmic-ray counts from about 40 neutron monitors, coloured by the change against each station's last day: red when solar "
    "particles arrive, blue during a drop after a solar storm. NMDB data are free for non-commercial use; shown for personal use.",
    [("NMDB, the Neutron Monitor Database (non-commercial use)", "https://www.nmdb.eu/")],
    loader=noncommercial.neutron_monitors, refresh=1800, access=NONCOMMERCIAL, color="#ff8787")
add("magnetic-observatories", "Magnetic observatories", "Flights & space", "Worldwide",
    "About 140 INTERMAGNET observatories worldwide. Open one for the last day of its horizontal magnetic field, which swings during "
    "geomagnetic storms. INTERMAGNET data are CC BY-NC 4.0; shown for personal use.",
    [("INTERMAGNET (CC BY-NC 4.0)", "https://intermagnet.org/"), ("BGS Edinburgh INTERMAGNET node", "https://imag-data.bgs.ac.uk/GIN_V1")],
    loader=noncommercial.magnetic_observatories, refresh=7 * 86400, access=NONCOMMERCIAL, color="#9775fa")
add("bird-song", "Bird song detections", "Oceans & nature", "Worldwide",
    "Listening stations that heard birds in the last 24 hours, with each station's most heard species, identified by BirdNET. "
    "BirdWeather publishes no terms of use; shown for personal, non-commercial use.",
    [("BirdWeather (no published terms)", "https://app.birdweather.com/")],
    loader=noncommercial.bird_song, refresh=1800, access="No published terms; personal use", color="#8ce99a")
add("whale-buoys", "Whale-listening buoys", "Oceans & nature", "North American coasts",
    "Buoys and gliders that listen for whales, with the species their analysts confirmed in the last three days. Red marks "
    "North Atlantic right whales.",
    [("WHOI Robots4Whales", "https://robots4whales.whoi.edu/"), ("MARACOOS ERDDAP (CC0)", "https://erddap.maracoos.org/erddap/")],
    loader=noncommercial.whale_buoys, refresh=1800, color="#4dabf7")
add("hydrothermal-vents", "Hydrothermal vents", "Oceans & nature", "World ocean floor",
    "The 721 known hot springs on the ocean floor, with depth, temperature and tectonic setting. InterRidge lists the database "
    "as CC BY-NC-SA 4.0; a copy ships with Panopta for personal use.",
    [("InterRidge Vents Database 3.4 (Beaulieu and Szafrański 2020)", "https://doi.org/10.1594/PANGAEA.917894"),
     ("InterRidge vent fields", "https://vents-data.interridge.org/")],
    loader=noncommercial.hydrothermal_vents, refresh=30 * 86400, access=NONCOMMERCIAL, color="#ff6b6b")
add("food-security", "Food insecurity (IPC)", "Society", "Countries FEWS NET covers",
    "Current acute food insecurity by area on the IPC scale, from 1 (minimal) to 5 (famine), from FEWS NET's latest classification. "
    "Credited to FEWS NET as its policy asks; FEWS NET does not endorse this map.",
    [("Famine Early Warning Systems Network (FEWS NET)", "https://fews.net/")],
    loader=noncommercial.food_security, refresh=86400, access=NONCOMMERCIAL, color="#e67800")
add("country-population", "Population by country", "Society", "Countries and territories the World Bank counts",
    "How many people live in each country, colored by the count, with density, growth and the share living in towns.",
    [("World Bank, World Development Indicators (CC BY 4.0)", "https://data.worldbank.org/indicator/SP.POP.TOTL"),
     ("Natural Earth (public domain)", "https://www.naturalearthdata.com/")],
    loader=countries.population, refresh=86400, color="#f2c14d")
add("weather-stations", "Weather stations (Meteostat)", "Weather", "Around the map center",
    "Weather stations within 400 km of the map center. Open one for its last three days of hourly temperature, humidity and wind.",
    [("Meteostat (CC BY 4.0)", "https://meteostat.net/")],
    loader=noncommercial.weather_stations, local=True, clusters="all", min_zoom=4, precision=1, refresh=86400, color="#91c9fe")
add("internet-censorship", "Internet censorship tests", "Infrastructure", "Worldwide",
    "Per country, the share of last week's website tests by OONI Probe volunteers that showed signs of blocking. Red marks "
    "confirmed blocking. OONI data are CC BY-NC-SA 4.0; shown for personal use.",
    [("OONI, Open Observatory of Network Interference (CC BY-NC-SA 4.0)", "https://ooni.org/data/")],
    loader=noncommercial.internet_censorship, refresh=6 * 3600, access=NONCOMMERCIAL, color="#ff922b")


# Keyless public data. These layers stay idle until selected.
add("meteor-showers", "Meteor showers tonight", "Flights & space", "At the map center",
    "Annual showers with a radiant above the horizon during the next 24 hours of local darkness. Click a marker for UTC time, compass bearing, elevation and moonlight.",
    [("IAU Meteor Data Center", "https://iaumdc.astro.sk/downloads"), ("US Naval Observatory", "https://aa.usno.navy.mil/data/api"),
     ("IMO viewing calendar", "https://www.imo.net/calendar/")],
    loader=open_space.meteor_showers, local=True, precision=1, refresh=3600, color="#d3adff")
add("meteor-archive", "Meteor tracks · recent archive", "Flights & space", "Worldwide camera coverage",
    "Up to 250 observed 3D trajectories per day from the seven most recent GMN archive files. Each card gives the observing timestamp and shower when known.",
    [("Global Meteor Network (CC BY 4.0)", "https://globalmeteornetwork.org/data/")],
    loader=open_space.meteor_archive, refresh=21600, color="#9ddcff")
add("orbital-fireballs", "Fireballs seen from orbit", "Flights & space", "GOES satellite coverage",
    "Published bright-meteor detections from GOES lightning mappers, with time, estimated location, duration, and confidence where available.",
    [("NASA GOES GLM Bolides", open_space.BOLIDES),
     ("NASA All Sky fireball footage", "https://fireballs.ndc.nasa.gov/Site/Welcome.html")],
    loader=open_space.satellite_fireballs, refresh=21600, color="#ffa656")
add("close-approaches", "Asteroid close approaches · 3D", "Flights & space", "Near Earth",
    "Up to five close approaches in the next 30 days, rendered as 48-hour Earth-centered paths from JPL Horizons.",
    [("NASA JPL Close Approach Data", "https://ssd-api.jpl.nasa.gov/doc/cad.html"),
     ("NASA JPL Horizons", "https://ssd-api.jpl.nasa.gov/doc/horizons.html"),
     ("ESA Near-Earth Object Coordination Centre", "https://neo.ssa.esa.int/close-approaches")],
    loader=open_space.asteroid_flybys, refresh=21600, color="#ffbf80")
add("solar-eclipses", "Solar eclipse paths", "Flights & space", "Upcoming central eclipses worldwide",
    "NASA's centerline and visibility boundaries for upcoming total and annular eclipses. Select a path for its date and the full timing table.",
    [("NASA Eclipse Catalog", "https://eclipse.gsfc.nasa.gov/solar.html")],
    loader=open_space.eclipse_paths, refresh=86400, color="#f5d16d")
add("solar-measurements", "Solar wind and X-rays", "Flights & space", "Sun-facing side of Earth",
    "Latest NOAA GOES X-ray flux and upstream solar-wind measurements, displayed at the subsolar point for their measurement time.",
    [("NOAA Space Weather Prediction Center", "https://www.swpc.noaa.gov/products-and-data"),
     ("Helioviewer solar imagery", "https://helioviewer.org/")],
    loader=open_space.solar_measurements, refresh=300, color="#ffcc75")

add("global-volcanoes", "Global volcano catalog", "Hazards", "Worldwide",
    "Holocene volcanoes from the Smithsonian, with volcano type, elevation, and last known eruption year where available.",
    [("Smithsonian Global Volcanism Program (CC0)", open_earth.GVP_CREDIT)],
    loader=open_earth.volcanoes, refresh=86400, color="#ff855f")
add("landslides", "Historical landslides", "Hazards", "Worldwide, reports since 2007",
    "Reported landslides from NASA's Global Landslide Catalog and its Landslide Reporter. Locations and reporting coverage vary.",
    [("NASA Global Landslide Catalog and Landslide Reporter (COOLR)", "https://landslides.nasa.gov"),
     ("Kirschbaum et al. (2010)", "https://doi.org/10.1007/s11069-009-9401-4"),
     ("Stanley & Kirschbaum (2016)", "https://doi.org/10.1016/j.geomorph.2015.03.016")],
    loader=open_earth.landslides, local=True, clusters="all", min_zoom=4, precision=1, refresh=7 * 86400, color="#e4b189")
add("historical-tsunamis", "Historical tsunami origins", "Hazards", "Worldwide, since 1900",
    "Reported tsunami source locations and maximum water heights where known. Open an event for NOAA's coastal run-up records.",
    [("NOAA NCEI Global Historical Tsunami Database", "https://www.ngdc.noaa.gov/hazel/view/hazards/tsunami/event-data")],
    loader=open_earth.historical_tsunamis, refresh=86400, color="#6ca9ff")
add("global-tide-gauges", "Global sea-level gauges", "Oceans & nature", "International tide gauge network",
    "Research-quality UHSLC tide gauge stations. Select one to open its measured water-level archive.",
    [("University of Hawaii Sea Level Center and NOAA", "https://uhslc.soest.hawaii.edu/datainfo/")],
    loader=open_earth.world_tide_gauges, refresh=86400, color="#82d9fa")
add("climate-stations", "Historical weather stations", "Weather", "Worldwide, near map center",
    "NOAA GHCN daily observations, with links to download each nearby station's temperature, rain and snowfall records.",
    [("NOAA NCEI GHCN Daily", "https://www.ncei.noaa.gov/pub/data/ghcn/daily/")],
    loader=open_earth.weather_records, local=True, clusters="all", min_zoom=5, refresh=86400, color="#b8d8ea")
add("atmospheric-co2", "Atmospheric CO₂ · Mauna Loa", "Weather", "Mauna Loa, Hawaii",
    "NOAA's latest monthly mean and deseasonalized measurements, with a link to the complete historical CSV.",
    [("NOAA Global Monitoring Laboratory", "https://gml.noaa.gov/ccgg/trends/data.html")],
    loader=open_earth.atmospheric_co2, refresh=86400, color="#ffe28b")
add("gbif-occurrences", "Biodiversity records (GBIF)", "Oceans & nature", "Worldwide, near map center",
    "Nearby species observations and specimens from the last five years. Original occurrence records carry their own credit and license.",
    [("Global Biodiversity Information Facility", "https://techdocs.gbif.org/en/openapi/v1/occurrence")],
    loader=open_earth.gbif_occurrences, local=True, min_zoom=7, precision=2, refresh=21600, color="#a9df78")
add("british-stations", "Great Britain rail, metro and ferry stops", "Transport", "Great Britain",
    "National Public Transport Access Nodes for railway, metro, tram and ferry access.",
    [("UK Department for Transport (Open Government Licence)", "https://naptan.dft.gov.uk/")],
    loader=open_earth.british_stops, min_zoom=5, refresh=86400, color="#cbb9ff")


def gibs_overlay(identifier, title, category, product, level, description, *, date="{archive-date}", opacity=0.85, min_zoom=0, lag_days=2):
    times = f"{date}/" if date else ""
    add(identifier, title, category, "Global where available", description,
        [("NASA GIBS", "https://nasa-gibs.github.io/gibs-api-docs/access-basics/")],
        tiles=[f"https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/{product}/default/{times}"
               f"GoogleMapsCompatible_Level{level}/{{z}}/{{y}}/{{x}}.png"],
        max_zoom=level, min_zoom=min_zoom, opacity=opacity, refresh=3600, lag_days=lag_days)


gibs_overlay("earth-night-lights", "Earth at night · city lights", "Maps & imagery",
    "VIIRS_Black_Marble", 8, "Static NASA Black Marble 2016 nighttime lights composite.", date="2016-01-01", opacity=.96)
gibs_overlay("night-radiance", "Nighttime satellite radiance", "Maps & imagery",
    "VIIRS_NOAA20_DayNightBand", 7, "Daily nighttime radiance from NOAA-20. Moonlight and reflected light can also appear.")
gibs_overlay("volcanic-so2", "Volcanic sulfur dioxide", "Weather",
    "OMPS_NOAA20_SO2_Upper_Troposphere_and_Stratosphere", 6, "Satellite observations of sulfur dioxide in the upper troposphere and stratosphere.")
gibs_overlay("satellite-floods", "Flood water · satellite observations", "Hazards",
    "MODIS_Combined_Flood_3-Day", 9, "MODIS three-day flood-water detection. Cloud or missing coverage can obscure events.", lag_days=7)
gibs_overlay("surface-water-satellite", "Surface water · Landsat and Sentinel-2", "Oceans & nature",
    "OPERA_L3_Dynamic_Surface_Water_Extent-HLS", 12, "NASA OPERA water extent mapped from harmonized Landsat and Sentinel-2 observations.", min_zoom=5, lag_days=4)
gibs_overlay("sea-ice", "Daily sea ice concentration", "Oceans & nature",
    "GHRSST_L4_MUR_Sea_Ice_Concentration", 7, "Daily estimated sea ice concentration in both polar regions. The Web Mercator view ends at 85°.")
gibs_overlay("sea-temperature", "Daily sea surface temperature", "Oceans & nature",
    "GHRSST_L4_MUR25_Sea_Surface_Temperature", 6, "Daily MUR sea-surface temperature analysis at approximately 25 km grid resolution.")
gibs_overlay("settlement-extent", "Built-up areas · Landsat", "Maps & imagery",
    "Landsat_Human_Built-up_And_Settlement_Extent", 12, "Global Human Built-up and Settlement Extent derived from Landsat.", date=None, min_zoom=4)

add("goes-lightning", "Lightning flashes from orbit", "Weather", "GOES-East and GOES-West coverage",
    "Twenty-second samples of observed lightning flashes, with UTC timestamps and detected optical energy.",
    [("NOAA GOES open archive", lightning.SOURCE)], loader=lightning.goes_lightning, refresh=180, color="#efdc61")

add("tectonic-plate-boundaries", "Tectonic plate boundaries", "Hazards", "Worldwide",
    "The Peter Bird PB2002 plate boundaries for context alongside volcanoes and earthquakes.",
    [("Peter Bird, Hugo Ahlenius and csterling (ODC-By)", "https://github.com/fraxen/tectonicplates")],
    loader=open_earth.tectonic_boundaries, refresh=7 * 86400, color="#f9b85c")
add("rivers-and-lakes", "Major rivers and lakes", "Oceans & nature", "Worldwide",
    "Names and generalized geometry of major rivers and lakes from Natural Earth.",
    [("Natural Earth (public domain)", "https://www.naturalearthdata.com/about/terms-of-use/")],
    loader=open_earth.rivers_and_lakes, refresh=7 * 86400, color="#65bded")
add("forest-cover-loss", "Tree cover loss · 2001–2024", "Oceans & nature", "Worldwide",
    "Hansen/UMD tree-cover loss. Choose any archive date in 2001–2024 to display that year alone. Tree-cover loss can have many causes.",
    [("Hansen/UMD/Google/USGS/NASA", "https://storage.googleapis.com/earthenginepartners-hansen/GFC-2024-v1.12/download.html"),
     ("Global Forest Watch tiles", "https://tiles.globalforestwatch.org/")],
    tiles=["https://tiles.globalforestwatch.org/umd_tree_cover_loss/v1.12/dynamic/{z}/{x}/{y}.png?tree_cover_density_threshold=30{archive-year}"],
    max_zoom=12, opacity=0.85, refresh=86400)
add("french-rail-stations", "France · SNCF passenger stations", "Transport", "France",
    "Open SNCF passenger station locations, with UIC identifiers and links to the national schedule feed.",
    [("SNCF Open Data", "https://data.sncf.com/explore/dataset/liste-des-gares/")],
    loader=open_earth.french_stations, refresh=86400, color="#ffa0cc")
add("osm-power-network", "Power transmission lines and substations", "Infrastructure", "Worldwide, near map center",
    "Publicly mapped electricity transmission lines and substations, with voltage and operator where contributed.",
    [("OpenStreetMap contributors (ODbL)", "https://www.openstreetmap.org/copyright")],
    loader=open_earth.power_network, local=True, min_zoom=11, precision=15, refresh=86400, color="#ffb0f4")

# Rail, bus, ferry, runways, pipelines, cables, airspace and borders. The vector layers carry drawing hints
# (`_draw`) that the browser's ways renderer turns into raised track, runway strips and coloured routes.
OSM = ("OpenStreetMap contributors (ODbL)", "https://www.openstreetmap.org/copyright")
ORM = ("OpenRailwayMap (map CC BY-SA 2.0)", "https://www.openrailwaymap.org/")
for identifier, name, style, description in (
    ("railway-map", "Railway map", "standard", "Every mapped railway, metro and tram line with stations, yards and line names, drawn by OpenRailwayMap."),
    ("railway-speeds", "Railway line speeds", "maxspeed", "Signed maximum speeds along railway lines, coloured from slow to high speed."),
    ("railway-electrification", "Railway electrification", "electrification", "Which lines are electrified, with the voltage and current system."),
    ("railway-signals", "Railway signals and train protection", "signals", "Signals, signal boxes and train protection systems along the tracks."),
    ("railway-gauges", "Railway track gauges", "gauge", "Track gauge of every line: standard, broad, metre and narrow gauges."),
):
    add(identifier, name, "Transport", "Worldwide where mapped", description, [ORM, OSM],
        tiles=[f"https://tiles.openrailwaymap.org/{style}/{{z}}/{{x}}/{{y}}.png"], min_zoom=2, max_zoom=19, opacity=0.95, refresh=86400)
WAYMARKED = ("Waymarked Trails (CC BY-SA 3.0)", "https://waymarkedtrails.org/")
for identifier, name, style, description in (
    ("hiking-routes", "Hiking routes", "hiking", "Signposted walking and hiking routes, from long-distance trails to local loops."),
    ("cycling-routes", "Cycling routes", "cycling", "Signposted cycle routes: international, national, regional and local."),
    ("mtb-routes", "Mountain bike routes", "mtb", "Signposted mountain bike trails."),
    ("riding-routes", "Horse riding routes", "riding", "Signposted bridleways and riding routes."),
    ("skating-routes", "Inline skating routes", "skating", "Signposted inline skating routes."),
    ("winter-routes", "Winter sport routes", "slopes", "Ski and snowshoe routes, cross-country trails and sledding runs."),
):
    add(identifier, name, "Maps & imagery", "Worldwide where signposted", description, [WAYMARKED, OSM],
        tiles=[f"https://tile.waymarkedtrails.org/{style}/{{z}}/{{x}}/{{y}}.png"], min_zoom=4, max_zoom=18, opacity=0.95, refresh=86400)
add("cycling-map", "Cycling map", "Maps & imagery", "Worldwide",
    "A map made for cyclists: bike lanes, cycle tracks, bike parking, repair stations and road surfaces (CyclOSM).",
    [("CyclOSM (CC BY-SA 2.0)", "https://www.cyclosm.org/"), OSM],
    tiles=["https://a.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png"], min_zoom=0, max_zoom=20, opacity=0.9, refresh=86400)
add("topo-map", "Topographic map", "Maps & imagery", "Worldwide",
    "Contour lines, hill shading, paths and landmarks in a classic topographic style (OpenTopoMap).",
    [("OpenTopoMap (CC BY-SA 3.0)", "https://opentopomap.org/"), ("SRTM elevation", "https://www2.jpl.nasa.gov/srtm/"), OSM],
    tiles=["https://a.tile.opentopomap.org/{z}/{x}/{y}.png"], min_zoom=0, max_zoom=17, opacity=0.9, refresh=86400)
add("shipping-density", "Shipping traffic density", "Oceans & nature", "World oceans",
    "How much commercial shipping passes each ocean cell, from ship AIS positions over 2015-2021: brighter means "
    "busier lanes. Built locally from the World Bank's global raster by the data refresh.",
    [("World Bank / IMF Global Shipping Traffic Density (CC BY 4.0)", "https://datacatalog.worldbank.org/search/dataset/0037580/Global-Shipping-Traffic-Density")],
    tiles=["/api/v1/tiles/shipping/{z}/{x}/{y}.png"], min_zoom=0, max_zoom=9, opacity=0.85, refresh=86400)

add("osm-railways", "Railway tracks", "Transport", "Worldwide where mapped, near the view",
    "Each mapped track near the view as real track: a raised ballast bed with sleepers and rails when you are close, "
    "a railway line from further out. Bridges stand on their spans; tunnels are dashed.",
    [OSM], loader=ways.rail_lines, local=True, min_zoom=10, precision=40, follow=.012, refresh=86400, color="#c9cdd4")
add("us-rail-network", "US and Canada rail network", "Transport", "United States, Canada and Mexico border lines",
    "The official North American rail network: owners, subdivisions, passenger service and track counts.",
    [("US DOT BTS North American Rail Network (public domain)", "https://geodata.bts.gov/datasets/usdot::north-american-rail-network-lines/about")],
    loader=ways.us_rail_network, local=True, min_zoom=7, precision=4, refresh=7 * 86400, color="#d2b48c",
    bbox=(-170.0, 14.0, -52.0, 72.0))
add("bus-routes", "Bus routes", "Transport", "Cities with open timetables",
    "Every bus route near the view in its operator's own colour, with its stops, from the timetables operators publish.",
    [("Operators' GTFS timetables", "https://gtfs.org/"), ("Mobility Database", "https://mobilitydatabase.org/")],
    loader=gtfs_routes.bus_routes, local=True, clusters="beside", min_zoom=9, precision=10, refresh=300, color="#ffb84d")
add("osm-bus-routes", "Bus routes (OpenStreetMap)", "Transport", "Worldwide where mapped, near the view",
    "Bus and trolleybus routes as mapped by OpenStreetMap contributors, with their stops. Useful where no open timetable exists.",
    [OSM], loader=ways.osm_bus_routes, local=True, min_zoom=12, precision=40, follow=.02, refresh=86400, color="#ff9f43")
keyed("transitland-routes", "Bus routes (Transitland)", "Transport", "Worldwide where operators publish timetables",
      "Bus routes from Transitland's archive of operator timetables, including feeds the open catalog lacks.",
      [("Transitland", "https://www.transit.land/")], "TRANSITLAND_API_KEY", ways.TRANSITLAND_KEY,
      loader=ways.transitland_routes, local=True, min_zoom=10, precision=20, refresh=86400, color="#ffc46b")
add("ferry-routes", "Ferry routes", "Transport", "Worldwide where mapped",
    "Passenger and car ferry crossings mapped in OpenStreetMap, with operator and crossing time.",
    [OSM], loader=ways.ferry_routes, local=True, min_zoom=5, precision=2, refresh=86400, color="#6fc3ff")
add("airfields", "Small airfields, heliports and seaplane bases", "Transport", "Worldwide",
    "About 65,000 smaller airfields, heliports, seaplane bases and balloon ports near the view.",
    [("OurAirports (public domain)", "https://ourairports.com/data/")],
    loader=ways.airfields, local=True, clusters="all", min_zoom=5, precision=1, refresh=7 * 86400, color="#9fd3a5")
add("runways", "Runways", "Transport", "Worldwide",
    "Every runway near the view drawn as a strip on the ground at its true length and width, with centre line, "
    "threshold bars and runway numbers. Grass, gravel and water runways are coloured by surface.",
    [("OurAirports (public domain)", "https://ourairports.com/data/")],
    loader=ways.runways, local=True, clusters="beside", min_zoom=6, precision=2, refresh=7 * 86400, color="#d8dde3")
add("osm-airfields", "Runways, taxiways and aprons (OpenStreetMap)", "Transport", "Worldwide where mapped, near the view",
    "Exact runway, taxiway, apron and helipad shapes as mapped in OpenStreetMap, drawn with their markings.",
    [OSM], loader=ways.osm_airfields, local=True, clusters="beside", min_zoom=11, precision=16, follow=.04, refresh=86400, color="#e3e6ea")
add("us-airspace", "US controlled airspace", "Transport", "United States",
    "FAA class B, C and D airspace and surface class E areas as 3D volumes between their floors and ceilings. Not for navigation.",
    [("FAA Aeronautical Data Delivery Service (public domain)", "https://adds-faa.opendata.arcgis.com/")],
    loader=ways.faa_airspace, local=True, min_zoom=6, precision=2, refresh=86400, color="#4c9dff",
    bbox=(-180.0, 13.0, -64.0, 72.0))
keyed("openaip-airspace", "Airspace worldwide (openAIP)", "Transport", "Worldwide",
      "Controlled, restricted, danger and prohibited airspace worldwide as 3D volumes. Not for navigation.",
      [("openAIP (CC BY-NC 4.0)", "https://www.openaip.net/")], "OPENAIP_API_KEY", ways.OPENAIP_KEY,
      loader=ways.openaip_airspace, local=True, min_zoom=6, precision=2, refresh=86400, color="#d36bff")
add("pipelines", "Pipelines", "Infrastructure", "Worldwide where mapped, near the view",
    "Gas, oil, water and heat pipelines with what they carry, coloured by substance; buried runs are dashed.",
    [OSM, ("Open Infrastructure Map", "https://openinframap.org/")],
    loader=ways.pipelines, local=True, min_zoom=9, precision=8, follow=.08, refresh=86400, color="#ffcf5c")
add("osm-cables", "Telecom and buried power cables", "Infrastructure", "Worldwide where mapped, near the view",
    "Fibre and copper telecom lines and underground power cables mapped in OpenStreetMap.",
    [OSM, ("Open Infrastructure Map", "https://openinframap.org/")],
    loader=ways.cable_lines, local=True, min_zoom=10, precision=12, follow=.05, refresh=86400, color="#c48cff")
add("official-boundaries", "Official state and district borders", "Maps & imagery", "Worldwide",
    "First- and second-level divisions (states, provinces, districts, counties) of the country in view, from each government's own boundaries.",
    [("geoBoundaries (CC BY 4.0 / ODbL)", "https://www.geoboundaries.org/")],
    loader=ways.official_boundaries, local=True, min_zoom=4, precision=1, refresh=7 * 86400, color="#e7d9a8")


# Official players are pinned as a small directory. No stream or external player starts with the globe.
for identifier, name, group, coverage in (
    ("ocean-live", "Deep-sea expedition livestreams", LIVE, "NOAA, Nautilus and Schmidt expedition programs"),
    ("ocean-audio", "Live underwater audio", LIVE, "Ocean Networks Canada and Monterey Bay"),
    ("sky-cameras", "Observatory sky cameras", "Cameras", "Hawaii and Japan"),
    ("polar-cameras", "Antarctic research station cameras", "Cameras", "Antarctica and Macquarie Island"),
    ("parks-live", "Yellowstone and Yosemite webcams", "Cameras", "United States national parks"),
    ("wildlife-live", "Wildlife and aquarium cameras", "Cameras", "Africa and North America"),
    ("ports-live", "Rotterdam and Kiel harbor cameras", "Cameras", "Netherlands and Germany"),
    ("denmark-ais-archive", "Danish AIS replay archive", "Oceans & nature", "Denmark historical ship tracks"),
    ("space-broadcasts", "NASA and ESA live broadcasts", LIVE, "Space mission and launch coverage"),
    ("india-live-darshan", "India live darshan", LIVE, "Indian Ministry of Tourism directory"),
    ("deep-space-network", "NASA Deep Space Network live view", "Flights & space", "California, Spain and Australia"),
    ("bird-migration-live", "BirdCast live migration", "Oceans & nature", "United States"),
    ("india-earthquake-reports", "India regional earthquake reports", "Hazards", "India and nearby regions"),
):
    sources = list({entry[4]: entry[2] for entry in public_media.MEDIA[identifier]}.items())
    snapshots = identifier == "polar-cameras"
    add(identifier, name, group, coverage,
        "Latest published station photos, with each image's local capture time." if snapshots else
        "Official public player or report links. Supported direct embeds appear on the map card when selected.",
        [(title, url) for url, title in sources], loader=public_media.layer(identifier), refresh=900 if snapshots else 86400)

add("geonet-volcano-cameras", "GeoNet volcano cameras", "Cameras", "New Zealand",
    "Official camera snapshots from GeoNet's volcano monitoring network. Images refresh while the selected card is open.",
    [("GeoNet (CC BY 3.0 NZ)", "https://www.geonet.org.nz/data/types/camera")], loader=public_media.volcano_cameras,
    refresh=900, color="#f4ae8e")
add("belgian-rail", "Belgian rail departures", "Transport", "Belgium and cross-border stations",
    "Select an iRail station for published live departures, delays, platforms, and cancellations.",
    [("iRail", "https://docs.irail.be/")], loader=observations.belgian_trains, refresh=86400, color="#edd293")
add("finnish-port-calls", "Finnish port arrivals and departures", "Oceans & nature", "Finland",
    "Select a port to open current scheduled and observed visits from the Fintraffic v2 API.",
    [("Fintraffic Digitraffic", "https://www.digitraffic.fi/en/marine-traffic/")],
    loader=observations.finnish_ports, refresh=86400, color="#71dbe0")
add("canada-aqhi", "Canada air quality health index", "Weather", "Canada",
    "Reports the official AQHI from the latest observation available at each station.",
    [("Environment and Climate Change Canada", "https://api.weather.gc.ca/collections/aqhi-observations-realtime?f=html")],
    loader=observations.canada_air_quality, refresh=1200, color="#b0de78")
add("canada-river-gauges", "Canada river gauge observations", "Oceans & nature", "Canada, near the map view",
    "Select a stream gauge for local water level and discharge graphs.",
    [("Environment and Climate Change Canada", "https://wateroffice.ec.gc.ca/mainmenu/real_time_data_index_e.html")],
    loader=observations.canada_hydrometric, local=True, min_zoom=5, precision=2, refresh=7200, color="#66caff")
add("river-forecasts", "NOAA river gauges and forecasts", "Hazards", "United States, near the map view",
    "Observed river stage and forecast where NOAA publishes one. Select a gauge to load its latest time series.",
    [("NOAA National Water Prediction Service", "https://api.water.noaa.gov/nwps/v1/docs/")],
    loader=observations.river_forecasts, local=True, min_zoom=5, precision=2, refresh=1800, color="#7ea6ff")
add("water-quality-samples", "Water quality sample sites", "Oceans & nature", "United States, near the map view",
    "Where water chemistry has been sampled. Select a site for its nutrient data download.",
    [("EPA and USGS Water Quality Portal", "https://waterqualitydata.epa.gov/webservices_documentation/")],
    loader=observations.water_quality, local=True, min_zoom=8, precision=4, refresh=86400, color="#7de1ed")
add("earthscope-seismic-stations", "EarthScope seismic stations", "Hazards", "Global IU and II networks",
    "Broadband seismic stations with a short recent waveform available from each station's card.",
    [("EarthScope FDSN", "https://service.iris.edu/")], loader=observations.seismic_stations, refresh=86400, color="#f2a9a7")
add("usgs-magnetic-observatories", "USGS magnetic observatories", "Flights & space", "USGS observatories",
    "Select an observatory for measurements of the horizontal magnetic field.",
    [("USGS Geomagnetism", "https://www.usgs.gov/tools/web-service-geomagnetism-data")],
    loader=observations.geomagnetic_stations, refresh=86400, color="#d2b4ff")
add("solar-radio-absorption", "Solar radio absorption forecast", "Flights & space", "Worldwide",
    "A sampled map of NOAA's modeled high-frequency radio absorption grid. Only cells with an effect above the display threshold appear.",
    [("NOAA SWPC D-RAP", "https://www.spaceweather.gov/products/d-region-absorption-predictions-d-rap")],
    loader=observations.radio_absorption, refresh=300, color="#ffc18e")
add("gdp-ocean-drifters", "NOAA surface ocean drifters", "Oceans & nature", "Global ocean, near the map view",
    "Recent reported positions. Open a drifter for its recent track and sea temperature when available.",
    [("NOAA Global Drifter Program / Scripps", observations.DRIFTERS + ".html")],
    loader=observations.ocean_drifters, local=True, clusters="all", min_zoom=4, precision=1, refresh=3600, color="#7de6db")
add("aquatic-invasive-reports", "Aquatic invasive species · zebra mussel", "Oceans & nature", "USGS reports, near the map view",
    "Sampled USGS historical reports of zebra mussels, grouped geographically around the map view.",
    [("USGS Nonindigenous Aquatic Species database", "https://nas.er.usgs.gov/api/documentation.aspx")],
    loader=observations.invasive_aquatic, local=True, min_zoom=5, precision=1, refresh=86400, color="#e9a9ef")

add("ember-electricity", "Global electricity generation history", "Infrastructure", "Worldwide at country capitals",
    "Select a country for annual power generation and its most recent fuel mix.",
    [("Ember (CC BY 4.0)", "https://ember-energy.org/data/yearly-electricity-data/")],
    loader=observations.electricity_countries, refresh=86400, color="#ffd37f")
add("canada-active-fires", "Canada active fires", "Hazards", "Canada",
    "Active wildfires reported by the fire agencies of Canada, with size and stage of control.",
    [("Canadian Wildland Fire Information System (Open Government Licence - Canada)", "https://cwfis.cfs.nrcan.gc.ca/datamart"),
     ("Esri Canada copy", "https://www.arcgis.com/home/item.html?id=05e3093da99b4d36badd53538b388d9b")],
    loader=observations.canada_active_fires, refresh=1800, color="#ff8b53")

gibs_overlay("tempo-no2", "TEMPO nitrogen dioxide column", "Weather",
    "TEMPO_L3_NO2_Vertical_Column_Troposphere", 7,
    "Latest available TEMPO tropospheric nitrogen dioxide imagery over North America. These describe the atmospheric column.",
    date=None, opacity=.75)
add("british-bedrock", "British bedrock geology", "Maps & imagery", "Great Britain",
    "Onshore bedrock map from BGS at 1:625,000 scale.",
    [("Contains BGS materials © UKRI (Open Government Licence)", "https://www.bgs.ac.uk/technologies/web-map-services-wms/web-map-services-geology-625k/")],
    tiles=["https://ogc.bgs.ac.uk/cgi-bin/BGS_Bedrock_and_Superficial_Geology/ows?service=WMS&request=GetMap&version=1.1.1"
           "&layers=GBR_BGS_625k_BA&styles=&srs=EPSG:4326&bbox={bbox-epsg-4326}&width=256&height=256&format=image/png&transparent=true"],
    bbox=(-9, 49, 3, 61), max_zoom=10, opacity=.73, refresh=86400)
add("maritime-zones", "Maritime boundaries and zones", "Oceans & nature", "Worldwide seas",
    "Marine Regions exclusive economic zone overlay, with source attribution.",
    [("Marine Regions / VLIZ (CC BY)", "https://www.marineregions.org/disclaimer.php")],
    tiles=["https://geo.vliz.be/geoserver/MarineRegions/wms?service=WMS&request=GetMap&version=1.1.1&layers=eez"
           "&styles=&srs=EPSG:4326&bbox={bbox-epsg-4326}&width=256&height=256&format=image/png&transparent=true"],
    max_zoom=9, opacity=.55, refresh=86400)
add("hawaii-coastal-currents", "Hawaiʻi coastal current radar", "Oceans & nature", "Main Hawaiian Islands",
    "Latest available hourly surface current observations from coastal HF radar. Arrows show the measured flow.",
    [("PacIOOS / IOOS", "https://www.pacioos.hawaii.edu/metadata/hfradar_ushi_1km.html")],
    tiles=["https://pae-paha.pacioos.hawaii.edu/thredds/wms/hfradar_ushi_1km?service=WMS&request=GetMap&version=1.1.1"
           "&layers=surface_sea_water_velocity&styles=vector/rainbow&srs=EPSG:4326&bbox={bbox-epsg-4326}"
           "&width=256&height=256&format=image/png&transparent=true"],
    bbox=(-161, 18, -154, 23), place="Hawaii, United States", min_zoom=6, max_zoom=10, opacity=.84, refresh=3600)
add("us-protected-forest-areas", "PAD-US designated forest lands", "Oceans & nature", "US Forest Service coverage",
    "Forest Service National Designated Areas from the USFS publication of PAD-US.",
    [("USDA Forest Service / USGS PAD-US", "https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_PADUS_01/MapServer")],
    tiles=["https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_PADUS_01/MapServer/export?bbox={bbox-epsg-3857}"
           "&bboxSR=3857&imageSR=3857&size=256,256&format=png32&transparent=true&layers=show:1&f=image"],
    bbox=(-180, 17, -65, 72), min_zoom=6, max_zoom=13, opacity=.65, refresh=86400, far_empty=True)
