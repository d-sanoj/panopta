# Public data sources

The globe uses operator-published APIs where available. Coverage, refresh frequency, and reuse terms vary by source.
The Source catalog in the app distinguishes renderable layers from provider references. Flight fixes are reported positions, satellite points are predicted subpoints, and wind and air quality are modeled.

## APIs

- `GET /api/v1/layers` returns the searchable catalog, attribution, and raster templates.
- `GET /api/v1/library` returns 96 library entries with attribution, geographic bounds where supplied, access status and provider terms.
- `GET /api/v1/layers/{id}/features` returns GeoJSON with a fetch timestamp and stale flag. Regional feeds require `lat` and `lon`.
- `GET /api/v1/places?q=...` searches bundled cities, airports and landmark names and aliases first. Use `near=lat,lon` to rank ambiguous matches or supply the reference for a short plus code. It also accepts full plus codes, MGRS and WGS84 UTM (for example, `31N 448252 5411933`). Photon and OpenStreetMap Nominatim handle names outside the bundled data; both are pulled toward `near` (the browser sends the view) and the server caches answers per query and tenth of a degree. A numbered US address is also sent to the keyless [US Census geocoder](https://geocoding.geo.census.gov/geocoder/) at the same time, and Overture Maps address points around the street are the last try. Each address result names its `Source` and its `Pin`: `Exact` for a mapped address point, `Estimated along the block` for the Census, whose point is interpolated along the TIGER address range. An exact building that answers within 0.6 s wins over an estimate. `GET /api/v1/directions` forwards a two-point, distance-bounded driving route to OSRM.
- `GET /api/v1/aircraft/{hex}` looks up aircraft details and an available photo. Photo rights and attribution remain with the photographer.
- `GET /api/v1/transit/sources` returns the regional transit manifest and operator documentation.
- `GET /api/v1/routes/{car|foot|bike}` returns a route with turn-by-turn steps from OSRM.
- `GET /api/v1/satellites/{norad}/orbit` and `/passes?lat&lon` compute one orbit and the next 48 hours of passes with SGP4.
- `GET /api/v1/flights/{call_sign}/route` returns the published origin and destination.
- `GET /api/v1/osm-places?q&lat&lon` runs a cached Overpass query for a kind of place.
- `GET /api/v1/buildings/landmarks/14/{x}/{y}` returns OpenStreetMap buildings with roof shapes and colours in one z14 tile (Overpass, cached 30 days in `.cache/landmarks/`), for the 3D city.
- Light and dark street basemaps use [OpenFreeMap Positron](https://tiles.openfreemap.org/styles/positron), and OpenMapTiles from OpenStreetMap, painted in the browser (`street-map-worker.js`). Their relief shading is computed in the browser from the same [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) as the terrain; terrain sources with their own normals (Cesium World Terrain, Re:Earth) are shaded from the mesh.
- `GET /api/v1/buildings/designed/14/{x}/{y}` selects nearby placements from the [Landmarks dataset](https://landmarks.barrelman.dev/api/v1/latest.json). Models stream individually through the app and are checked against the release hashes. The bundled release contains CC0 model geometry and ODbL placements from OpenStreetMap.
- `/v1/3dtiles/...` passes Google Photorealistic 3D Tiles through with the server's `GOOGLE_MAPS_API_KEY` (404 without one). © Google; attribution shown in the footer.
- `GET /api/v1/wind-global?model=gfs|ifs&field=speed|temperature|pressure` returns the global 360 × 181 wind grid (u/v in m/s) and the selected scalar grid when requested.
- `GET /api/v1/imagery/recent?lat&lon` lists recent low-cloud Sentinel-2 scenes with preview corners.
- `GET /api/v1/status` reports each provider's last result since the server started.
- `GET /api/v1/observations/{provider}/{identifier}` returns the selected station, port, event, drifter, or country's bounded chart, table, or track. Cards request it on expansion.
- `GET|POST|DELETE /api/v1/annotations` is the shared pin board the MCP server writes to.

## Source inventory

### Public observations and broadcasts

| Layer | Coverage and display | Provider |
|---|---|---|
| Volcano cameras | New Zealand, refreshed stills | [GeoNet](https://www.geonet.org.nz/volcano/cameras) |
| Ocean dives and hydrophones | Expedition program pins and listening stations. Embeds where supported | [NOAA Ocean Exploration](https://oceanexplorer.noaa.gov/livestreams/), [Nautilus](https://nautiluslive.org/), [Schmidt Ocean Institute](https://schmidtocean.org/technology/live-from-rv-falkor/), [Ocean Networks Canada](https://www.oceannetworks.ca/multimedia/live-audio/), [MBARI](https://www.mbari.org/project/soundscape-listening-room/) |
| Public cameras | Antarctic station stills and observatory, park, wildlife, port, and darshan pins with publisher players | [Australian Antarctic Division](https://www.antarctica.gov.au/antarctic-operations/webcams/), plus the official source on each camera card |
| Space broadcasts and live viewers | NASA and ESA broadcasts, DSN station pins, U.S. bird migration and India seismic report viewers | [NASA](https://www.nasa.gov/ways-to-watch/), [ESA](https://www.esa.int/ESA_Multimedia/ESA_Web_TV), [NASA DSN](https://eyes.nasa.gov/apps/dsn/), [BirdCast](https://birdcast.org/migration-tools/live-migration-maps/), [India NCS](https://seismo.gov.in/MIS/riseq/earthquake/recent_earthquake) |
| River levels and forecasts | U.S. NOAA forecast gauges and Canadian monitored gauges, nearby search | [NOAA NWPS](https://api.water.noaa.gov/nwps/v1/docs/), [Canada GeoMet](https://api.weather.gc.ca/) |
| Environmental observations | Canadian AQHI, Canadian active fires, nearby U.S. nutrient samples, and sampled historical zebra mussel reports | [Canada GeoMet](https://api.weather.gc.ca/), [CWFIS](https://cwfis.cfs.nrcan.gc.ca/datamart), [Water Quality Portal](https://www.waterqualitydata.us/), [USGS NAS](https://nas.er.usgs.gov/api/documentation.aspx) |
| Seismic and geomagnetic observations | ShakeMap contours where the event has a published product, EarthScope broadband stations and recent waveform, USGS magnetic stations and provisional traces | [USGS ShakeMap](https://earthquake.usgs.gov/data/shakemap/), [EarthScope FDSN](https://service.iris.edu/fdsnws/), [USGS geomagnetism](https://geomag.usgs.gov/ws/data/) |
| Solar radio absorption and TEMPO | Global modeled HF absorption and latest available North American NO₂ raster | [NOAA SWPC](https://www.spaceweather.gov/products/d-region-absorption-predictions-d-rap), [NASA GIBS](https://www.earthdata.nasa.gov/data/projects/gibs) |
| Ocean observations | Recent drifter positions and tracks; latest available hourly Hawaiʻi coastal radar currents | [NOAA Global Drifter Program at Scripps](https://erddap.ldl.ucsd.edu/erddap/tabledap/GDP_GtsDrifterData.html), [PacIOOS](https://www.pacioos.hawaii.edu/metadata/hfradar_ushi_1km.html) |
| Transport | Belgian stations with upcoming departures, Finnish ports with published visits, and Danish AIS files for manual import | [iRail](https://docs.irail.be/), [Fintraffic](https://www.digitraffic.fi/en/marine-traffic/), [Danish Maritime Authority](https://www.soefartsstyrelsen.dk/sikkerhed-til-soes/sejladsinformation/ais-data) |
| Geography | Great Britain bedrock, global exclusive economic zones, and the U.S. Forest Service subset of PAD-US | [BGS](https://www.bgs.ac.uk/technologies/web-map-services-wms/web-map-services-geology-625k/), [Marine Regions](https://www.marineregions.org/), [USDA Forest Service](https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_PADUS_01/MapServer) |
| Electricity generation | Country-level annual generation history and fuel mix | [Ember](https://ember-energy.org/data/yearly-electricity-data/), CC BY 4.0 |

### Flights & space

| Layer | Status and coverage | Provider |
|---|---|---|
| Maryland road cameras (live video) | Map data · Maryland, US · Keyless | [Maryland CHART](https://chart.maryland.gov/) |
| US weather alerts | Map data · United States · Keyless (User-Agent required); zone shapes cached in `.cache/nws-zones/` | [NOAA National Weather Service](https://www.weather.gov/documentation/services-web-api) |
| Global disaster alerts | Map data · Global · Keyless | [GDACS](https://www.gdacs.org/) |
| Tsunami messages | Map data · Pacific, Atlantic, Caribbean · Keyless | [NOAA Tsunami Warning Centers](https://www.tsunami.gov/) |
| Volcano alerts | Map data · United States · Keyless | [USGS Volcano Hazards Program](https://volcanoes.usgs.gov/hans-public/) |
| Weather balloons | Map data · Volunteer receiver coverage · Keyless | [SondeHub](https://sondehub.org/) |
| Internet outages | Map data · Global by country · Keyless | [IODA, Georgia Tech](https://ioda.inetintel.cc.gatech.edu/) |
| Radiation readings | Map data · Volunteer coverage · Keyless, CC0 | [Safecast](https://safecast.org/data/) |
| Air quality sensors | Map data · Worldwide, densest in Europe · Keyless, ODbL | [Sensor.Community](https://sensor.community/) |
| Norway AIS vessels | Map data · Norwegian coast · Keyless, NLOD | [Norwegian Coastal Administration](https://kystdatahuset.no/) |
| US airport delays | Map data · United States · Keyless; airport positions from Virtual Radar Server standing data | [FAA NAS Status](https://nasstatus.faa.gov/) |
| Live radio | Map data · Worldwide · Keyless; community directory, streams belong to their stations | [Radio Browser](https://www.radio-browser.info/) |
| Wildfire cameras | Map data · California and Nevada · Keyless | [ALERTCalifornia](https://alertcalifornia.org/) |
| Volcano cameras | Map data · Alaska, Hawaii, Cascades and more · Keyless | [USGS ash cams](https://volcview.wr.usgs.gov/ashcam-gui/) |
| YouTube live streams | Map data when a key is set · Free Google key (`YOUTUBE_API_KEY`), 100 of 10,000 daily units per search | [YouTube Data API](https://developers.google.com/youtube/v3/docs/search/list) |
| National park webcams | Map data when a key is set · Free key (`NPS_API_KEY`) | [NPS API](https://www.nps.gov/subjects/developer/api-documentation.htm) |
| Windy webcams | Map data when a key is set · Free key (`WINDY_API_KEY`); free-tier images expire after 10 minutes | [Windy Webcams API](https://api.windy.com/webcams) |
| Traffic simulation speeds | Vector flow tiles when a key is set · `TOMTOM_API_KEY` | [TomTom vector flow tiles](https://developer.tomtom.com/traffic-api/documentation/traffic-flow/vector-flow-tiles) |
| Finland road speeds | Map data · Finland · Keyless, CC BY 4.0 | [Fintraffic Digitraffic](https://www.digitraffic.fi/en/road-traffic/) |
| London road disruptions | Map data · London · Keyless | [TfL Unified API](https://api.tfl.gov.uk/) |
| Shared scooters and bikes | Map data · about 960 systems · Keyless GBFS feeds; system index cached in `.cache/gbfs-index.json` | [MobilityData GBFS catalog](https://github.com/MobilityData/gbfs) |
| Public GPS traces | Map data · Worldwide · Keyless, ODbL | [OpenStreetMap API](https://wiki.openstreetmap.org/wiki/API_v0.6#Retrieving_GPS_points) |
| Europe weather warnings | Map data · 38 countries · Keyless | [Meteoalarm](https://meteoalarm.org/) |
| Canada weather alerts | Map data · Canada · Keyless | [MSC GeoMet OGC API](https://api.weather.gc.ca/) |
| England flood warnings | Map data · England · Keyless, OGL | [Environment Agency flood monitoring](https://environment.data.gov.uk/flood-monitoring/doc/reference) |
| Earthquakes (EMSC) | Map data · Global · Keyless | [EMSC seismic portal](https://www.seismicportal.eu/fdsn-wsevent.html) |
| Tide gauges | Map data · US · Keyless | [NOAA CO-OPS](https://api.tidesandcurrents.noaa.gov/api/prod/) |
| GB grid carbon intensity | Map data · Great Britain · Keyless | [Carbon Intensity API](https://carbon-intensity.github.io/api-definitions/) |
| Texas grid demand | Map data · Texas · Keyless | [ERCOT dashboards](https://www.ercot.com/gridmktinfo/dashboards) |
| US grid demand | Map data · US · `DEMO_KEY` or `EIA_API_KEY` | [EIA API v2](https://www.eia.gov/opendata/) |
| Internet probes | Map data · Global · Keyless | [RIPE Atlas API](https://atlas.ripe.net/docs/apis/rest-api-manual/) |
| Airports | Map data · Worldwide · Public domain | [OurAirports](https://ourairports.com/data/) |
| Street crime | Map data · England, Wales, Northern Ireland · Keyless, OGL | [data.police.uk](https://data.police.uk/docs/) |
| France fuel prices | Map data · France · Keyless, Licence Ouverte | [prix-carburants.gouv.fr](https://www.prix-carburants.gouv.fr/rubrique/opendata/) |
| Country facts | Country card · Keyless | [World Bank Indicators API](https://datahelpdesk.worldbank.org/knowledgebase/articles/889392) |
| PurpleAir, eBird, Open Charge Map, OpenCelliD | Map data when a key is set · Free keys (`PURPLEAIR_API_KEY`, `EBIRD_API_KEY`, `OPENCHARGEMAP_API_KEY`, `OPENCELLID_API_KEY`) | [PurpleAir](https://develop.purpleair.com/) · [eBird](https://documenter.getpostman.com/view/664302/S1ENwy59) · [Open Charge Map](https://openchargemap.org/site/develop/api) · [OpenCelliD](https://opencellid.org/) |
| ReliefWeb disasters | Map data when set · Approved app name (`RELIEFWEB_APPNAME`) | [ReliefWeb API](https://apidoc.reliefweb.int/) |
| More trains | Rail layer · Keyless | [Renfe GTFS-RT](https://data.renfe.com/) · [Entur vehicles API](https://developer.entur.org/) · [KTMB via data.gov.my](https://developer.data.gov.my/realtime-api/gtfs-realtime) · [TransLink Queensland](https://translink.com.au/about-translink/open-data) |
| Texas highway cameras | Map data · Texas · Keyless; snapshots proxied by the app | [TxDOT ITS](https://its.txdot.gov/) |
| Catalonia, Iceland and New Zealand cameras | Map data · Keyless | [Servei Català de Trànsit](https://www.gencat.cat/transit/opendata/) · [Vegagerðin](https://www.vegagerdin.is/) · [NZTA](https://www.journeys.nzta.govt.nz/traffic-cameras) |
| Washington State ferries | Map data · Keyless | [WSDOT Ferries API](https://wsdot.wa.gov/ferries/api/vessels/rest/help) |
| German motorway warnings | Map data · Keyless | [Autobahn API](https://autobahn.api.bund.dev/) |
| German river levels | Map data · Keyless | [Pegelonline](https://www.pegelonline.wsv.de/webservice/ueberblick) |
| Germany and Ireland weather warnings | Map data · Keyless | [DWD GeoServer](https://maps.dwd.de/) · [Met Éireann open data](https://www.met.ie/about-us/specialised-services/open-data) |
| Rain radar worldwide | Map tiles · Keyless, attribution | [RainViewer API](https://www.rainviewer.com/api.html) |
| Wikipedia and Commons nearby | Map data · Keyless, CC BY-SA | [MediaWiki geosearch](https://www.mediawiki.org/wiki/API:Geosearch) |
| Power plants | Map data · CC BY 4.0 | [WRI Global Power Plant Database](https://datasets.wri.org/dataset/globalpowerplantdatabase) |
| Geomagnetic activity | Aurora note · Keyless | [NOAA SWPC](https://services.swpc.noaa.gov/) |
| Refugee figures | Country card · Keyless | [UNHCR Refugee Statistics API](https://api.unhcr.org/docs/refugee-statistics.html) |
| adsb.fi | Aircraft backup · Keyless | [adsb.fi open data](https://github.com/adsbfi/opendata) |
| Wisconsin, Georgia, Louisiana, Ontario 511 cameras | Map data when a key is set · Free developer key (`WI511_API_KEY`, `GA511_API_KEY`, `LA511_API_KEY`, `ON511_API_KEY`) | [511 Wisconsin](https://511wi.gov/developers/doc) · [511 Georgia](https://511ga.org/developers/doc) · [511 Louisiana](https://511la.org/developers/doc) · [Ontario 511](https://511on.ca/developers/doc) |
| Aircraft | Map data · Regional, worldwide receiver network · Keyless | [adsb.lol](https://www.adsb.lol/) · [adsbdb](https://www.adsbdb.com/) · [Planespotters](https://www.planespotters.net/) |
| Satellites | Map data · Global · Keyless | [CelesTrak](https://celestrak.org/NORAD/documentation/gp-data-formats.php) |
| International Space Station | Map data · Global · Keyless | [CelesTrak](https://celestrak.org/) · [NASA](https://www.nasa.gov/international-space-station/) |
| ISS live telemetry | Map data · ISS · No published terms; personal use | [NASA ISSLive (no published terms)](https://www.nasa.gov/international-space-station/) · [CelesTrak](https://celestrak.org/) |
| OpenSky Network | Reference · Worldwide receiver network · Written license for operational use | [OpenSky Network](https://opensky-network.org/about/terms-of-use) |
| Military aircraft | Map data · Worldwide receiver network · Keyless | [adsb.lol](https://www.adsb.lol/) |
| Emergency squawks | Map data · Worldwide receiver network · Keyless | [adsb.lol](https://www.adsb.lol/) |
| GNSS interference | Map data · Worldwide where aircraft report accuracy · Keyless | [GPSJAM](https://gpsjam.org/) · [ADS-B Exchange](https://www.adsbexchange.com/) |
| Satellites · Stations | Map data · Global · Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/) |
| Satellites · Imaging | Map data · Global · Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/) |
| Satellites · Weather | Map data · Global · Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/) |
| Satellites · Navigation (GNSS) | Map data · Global · Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/) |
| Satellites · Telecom (GEO) | Map data · Global · Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/) |
| Satellites · Starlink | Map data · Global · Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/) |
| Satellites · Debris | Map data · Global · Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/) |
| Space missions | Map data · Global launch sites · Keyless | [The Space Devs Launch Library 2](https://thespacedevs.com/llapi) |
| My SDR receiver | Map data · Your local antenna · Your receiver | [readsb](https://github.com/wiedehopf/readsb) |
| SIGMETs and weather advisories | Map data · Worldwide (advisories over the US) · Keyless | [NOAA Aviation Weather Center](https://aviationweather.gov/data/api/) |
| G-AIRMETs (US) | Map data · Contiguous United States · Keyless | [NOAA Aviation Weather Center](https://aviationweather.gov/data/api/) |
| Pilot reports (PIREPs) | Reference · Mostly North America · Opt-in, set AWC_PIREPS_ENABLED=1 | [NOAA Aviation Weather Center](https://aviationweather.gov/data/api/) |
| Gliders and paragliders | Map data · Worldwide, near the map center · Keyless | [Open Glider Network (ODbL)](https://www.glidernet.org/) |
| Fireballs | Map data · Worldwide · Keyless | [NASA CNEOS](https://cneos.jpl.nasa.gov/fireballs/) |
| Meteor trajectories | Map data · Worldwide (where cameras are) · Keyless | [Global Meteor Network (CC BY 4.0)](https://globalmeteornetwork.org/data/) |
| Satellite ground stations | Map data · Worldwide · Keyless | [SatNOGS Network (CC BY-SA 4.0)](https://network.satnogs.org/) |
| Whole-Earth photos (DSCOVR) | Map data · The sunlit side of Earth · Keyless | [NASA EPIC](https://epic.gsfc.nasa.gov/) |
| Where the Moon is overhead | Map data · Worldwide · Keyless | [NASA SVS Dial-A-Moon](https://svs.gsfc.nasa.gov/gallery/moonphase/) |
| Solar flares and storms | Map data · The Sun, drawn over the place it was overhead · Keyless | [NASA DONKI (CCMC)](https://kauai.ccmc.gsfc.nasa.gov/DONKI/) |
| Neutrino alerts (IceCube) | Map data · The sky, drawn over the place it was overhead · Keyless | [IceCube via NASA GCN](https://gcn.gsfc.nasa.gov/amon_icecube_gold_bronze_events.html) |
| Wandering magnetic poles | Map data · The Arctic and the Southern Ocean · Keyless | [NOAA NCEI](https://www.ncei.noaa.gov/products/wandering-geomagnetic-poles) |
| Ionosphere electron content | Reference · Worldwide · Opt-in, set GLOTEC_ENABLED=1 | [NOAA SWPC GloTEC](https://www.swpc.noaa.gov/products/glotec) |

### Hazards

| Layer | Status and coverage | Provider |
|---|---|---|
| Earthquakes | Map data · Global · Keyless | [USGS](https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php) |
| Natural events | Map data · Global · Keyless | [NASA EONET](https://eonet.gsfc.nasa.gov/docs/v3) |
| Wildfire perimeters | Map data · United States · Keyless | [NIFC WFIGS](https://data-nifc.opendata.arcgis.com/) · [InciWeb](https://inciweb.wildfire.gov/) |
| Active cyclone advisories | Map data · Atlantic and eastern/central Pacific · Keyless | [NOAA NHC](https://www.nhc.noaa.gov/) · [CPHC](https://www.nhc.noaa.gov/?cpac) |
| JTWC cyclone warnings | Map data · Indian and Pacific basins · Keyless | [JTWC](https://www.metoc.navy.mil/jtwc/jtwc.html) |
| Active fires | Map data · Global, last 24 hours · Keyless | [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/) |
| Cyclone tracks and cones | Map data · Atlantic and eastern/central Pacific · Keyless | [NOAA NHC](https://www.nhc.noaa.gov/gis/) |
| Disaster damage mapping (Copernicus) | Map data · Worldwide · Keyless | [Copernicus Emergency Management Service](https://rapidmapping.emergency.copernicus.eu/) |
| NSW bush fires | Map data · New South Wales, Australia · Keyless | [NSW Rural Fire Service (CC BY 4.0)](https://www.rfs.nsw.gov.au/news-and-media/stay-up-to-date/feeds) |
| Avalanche danger | Map data · Switzerland and US mountain ranges · Keyless | [WSL Institute for Snow and Avalanche Research SLF (CC BY 4.0)](https://www.slf.ch/en/services-and-products/slf-data-service/) · [Avalanche.org](https://avalanche.org/) |
| US drought | Map data · United States · Keyless | [US Drought Monitor (NDMC, USDA, NOAA)](https://droughtmonitor.unl.edu/) |
| Japan earthquakes | Map data · Japan · Keyless | [P2PQuake (JMA data)](https://www.p2pquake.net/develop/json_api_v2/) |
| New Zealand earthquakes | Map data · New Zealand · Keyless | [GeoNet (CC BY 3.0 NZ)](https://api.geonet.org.nz/) |
| New Zealand volcano alerts | Map data · New Zealand · Keyless | [GeoNet (CC BY 3.0 NZ)](https://www.geonet.org.nz/volcano) |
| Smoke plumes | Reference · North America · Opt-in, set HMS_SMOKE_ENABLED=1 | [NOAA Hazard Mapping System](https://www.ospo.noaa.gov/products/land/hms.html) |

### Transport

| Layer | Status and coverage | Provider |
|---|---|---|
| Restricted airspace | Map data · United States · Keyless | [FAA Special Use Airspace](https://adds-faa.opendata.arcgis.com/) |
| Transit vehicles | Map data · Registered cities on several continents · Keyless | [GTFS-Realtime](https://gtfs.org/documentation/realtime/) · [Mobility Database](https://mobilitydatabase.org/) |
| Delhi live transit | Reference · Delhi, India · Authorized key | [Delhi live transit](https://otd.delhi.gov.in/documentation/) |
| OSRM directions | Reference · Worldwide where mapped · Built in: directions | [OSRM directions](https://routing.openstreetmap.de/) |
| TomTom traffic flow | Reference · Provider coverage · Optional metered service | [TomTom traffic flow](https://developer.tomtom.com/traffic-api/documentation/product-information/introduction) |
| California lane closures | Map data · California, United States · Keyless | [Caltrans Lane Closure System](https://cwwp2.dot.ca.gov/documentation/lcs/lcs.htm) |
| Rail | Map data · US, Canada, Finland and Ireland · Keyless | [Amtraker](https://amtraker.com/) · [Fintraffic](https://www.digitraffic.fi/en/railway-traffic/) · [Irish Rail](https://api.irishrail.ie/realtime/) |
| Bikeshare | Map data · Hundreds of cities worldwide · Keyless | [CityBikes](https://api.citybik.es/v2/) |
| Netherlands road speeds | Map data · Dutch motorways and main roads, every minute · Keyless | [NDW open data](https://opendata.ndw.nu/) |
| Railway tracks | Map data · Worldwide where mapped, near the view · Keyless | [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL) through Overpass |
| US and Canada rail network | Map data · North America · Keyless | [US DOT BTS North American Rail Network](https://geodata.bts.gov/datasets/usdot::north-american-rail-network-lines/about) (public domain) |
| Railway map, speeds, electrification, signals, gauges | Map imagery · Worldwide where mapped · Keyless | [OpenRailwayMap](https://www.openrailwaymap.org/) (tiles CC BY-SA 2.0, data ODbL) |
| Bus routes | Map data · Cities with open GTFS timetables · Keyless | Operators' GTFS feeds found through the [Mobility Database](https://mobilitydatabase.org/) catalog; each feed keeps its operator's licence |
| Bus routes (OpenStreetMap) | Map data · Worldwide where mapped · Keyless | [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL) |
| Ferry routes | Map data · Worldwide where mapped · Keyless | [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL) |
| Small airfields, heliports and seaplane bases; Runways | Map data · Worldwide · Keyless, bundled and refreshed monthly | [OurAirports](https://ourairports.com/data/) (public domain) |
| Runways, taxiways and aprons | Map data · Worldwide where mapped · Keyless | [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL) |
| US controlled airspace | Map data · United States · Keyless · Not for navigation | [FAA Aeronautical Data Delivery Service](https://adds-faa.opendata.arcgis.com/) (public domain) |

### Cameras

| Layer | Status and coverage | Provider |
|---|---|---|
| Singapore road cameras | Map data · Singapore · Keyless | [LTA / Data.gov.sg](https://guide.data.gov.sg/developer-guide/api-overview) |
| River cameras | Map data · United States · Keyless | [USGS NIMS](https://api.waterdata.usgs.gov/docs/nims/) |
| London road cameras | Map data · Greater London · Keyless | [Powered by TfL Open Data](https://tfl.gov.uk/info-for/open-data-users/) |
| Washington highway cameras | Map data · Washington State, US · Keyless | [WSDOT](https://wsdot.com/travel/real-time/cameras) |
| Windy public webcams | Reference · Worldwide catalog · Free key tier | [Windy public webcams](https://api.windy.com/webcams/docs) |
| QLDTraffic cameras and incidents | Reference · Queensland, Australia · Provider access | [QLDTraffic cameras and incidents](https://www.data.qld.gov.au/dataset/131940-traffic-and-travel-information-geojson-api) |
| Finland road weather cameras | Map data · Finland · Keyless | [Fintraffic Digitraffic](https://www.digitraffic.fi/en/road-traffic/) |
| New South Wales road cameras | Map data · New South Wales, Australia · Keyless | [Transport for NSW](https://opendata.transport.nsw.gov.au/dataset/live-traffic-cameras) |
| Hong Kong traffic snapshots | Map data · Hong Kong · Keyless | [Hong Kong Transport Department](https://data.gov.hk/en-data/dataset/hk-td-tis_2-traffic-snapshot-images) |
| DriveBC highway cameras | Map data · British Columbia · Keyless | [DriveBC / Government of British Columbia](https://www.drivebc.ca/) |
| Calgary road cameras | Map data · Calgary, Canada · Keyless | [Open Calgary](https://data.calgary.ca/Transportation-Transit/Traffic-Cameras/k7p9-kppz) |
| Norway road cameras | Map data · Norway · Keyless | [Norwegian Public Roads Administration](https://www.vegvesen.no/trafikk) |
| Toronto road cameras | Map data · Toronto, Canada · Keyless | [City of Toronto](https://open.toronto.ca/dataset/traffic-cameras/) |
| Delaware road cameras | Map data · Delaware, US · Keyless | [DelDOT](https://m.deldot.gov/DataFeeds/GetDataFeeds) |
| King County cameras | Map data · Washington State, US · Keyless | [King County Road Services](https://www5.kingcounty.gov/sdc/?Layer=trafficcamera_point) |
| Estonia road-weather cameras | Configurable · Estonia · `TARKTEE_API_KEY` | [Transpordiamet DATEX II](https://tarktee.transpordiamet.ee/assets/datex/DATEX_II_Estonian_profile_Tark_Tee.pdf) |
| Houston TranStar cameras | Configurable · Greater Houston, US · Written permission for external display and `CCTV_HOUSTON_ENABLED=1` | [Houston TranStar](https://traffic.houstontranstar.org/disclaimer.aspx) |
| Mapped ALPR cameras | Map data · Where mapped in OpenStreetMap · Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) · [DeFlock](https://deflock.me/) |
| Austin traffic cameras | Map data · Austin, Texas · Keyless | [City of Austin Open Data](https://data.austintexas.gov/Transportation-and-Mobility/Traffic-Cameras/b4k4-adkb) |
| Caltrans highway cameras | Map data · California, United States · Keyless | [Caltrans CWWP2](https://cwwp2.dot.ca.gov/documentation/cctv/cctv.htm) |
| Tallinn intersection cameras | Map data · Tallinn, Estonia · Keyless | [City of Tallinn](https://ristmikud.tallinn.ee/) |
| Oregon and Japan cameras | Map data · Oregon (US) and Japan rivers · Keyless | [ODOT TripCheck](https://www.tripcheck.com/) · [MLIT river cameras](https://www.river.go.jp/) |
| New York City DOT cameras | Reference · New York City · Data-sharing agreement | [New York City DOT cameras](https://www.nyc.gov/html/dot/html/about/datafeeds.shtml) |
| Florida 511 cameras | Reference · Florida, US · Permission for redistribution | [Florida 511 cameras](https://fl511.com/privacy#disclaimer) |
| Spain road cameras | Map data · Spain except Catalonia and the Basque Country · Keyless | [DGT National Access Point (DATEX II)](https://nap.dgt.es/) |

### Weather

| Layer | Status and coverage | Provider |
|---|---|---|
| Current weather | Map data · Worldwide point estimates · Free for eligible noncommercial use | [Open-Meteo](https://open-meteo.com/en/docs) |
| Air quality | Map data · Worldwide point estimates · Free for eligible noncommercial use | [Open-Meteo CAMS](https://open-meteo.com/en/docs/air-quality-api) · [EEA AQI](https://airindex.eea.europa.eu/AQI/) |
| NOAA GFS wind | Map data · Regional vectors, worldwide · Free for eligible noncommercial use | [NOAA GFS wind](https://www.ncei.noaa.gov/products/weather-climate-models/global-forecast) · [Open-Meteo](https://open-meteo.com/en/docs) |
| ECMWF IFS wind | Map data · Regional vectors, worldwide · Free for eligible noncommercial use | [ECMWF IFS wind](https://www.ecmwf.int/en/forecasts/datasets/open-data) · [Open-Meteo](https://open-meteo.com/en/docs) |
| Rain radar | Map imagery · Contiguous US · Keyless | [NOAA nowCOAST](https://nowcoast.noaa.gov/) |
| Lightning density | Map imagery · Americas and Pacific · Keyless | [NOAA nowCOAST](https://nowcoast.noaa.gov/) |
| Infrared satellite mosaic | Map imagery · Broad global coverage · Keyless | [NOAA nowCOAST](https://nowcoast.noaa.gov/) |
| Aurora forecast | Map data · Global polar regions · Keyless | [NOAA SWPC](https://www.swpc.noaa.gov/products/aurora-30-minute-forecast) |
| Airport weather reports | Map data · Worldwide stations near the map center · Keyless | [NOAA Aviation Weather Center](https://aviationweather.gov/data/api/) |

### Oceans & nature

| Layer | Status and coverage | Provider |
|---|---|---|
| Buoy observations | Map data · US and partner reporting waters · Keyless | [NOAA NDBC](https://www.ndbc.noaa.gov/) |
| Heritage shipwrecks | Map data · European waters · Keyless | [EMODnet](https://emodnet.ec.europa.eu/en/human-activities) |
| Recent wildlife sightings | Map data · Worldwide community coverage · Keyless | [iNaturalist](https://www.inaturalist.org/pages/api+reference) |
| Internet radio stations | Map data · Worldwide directory · Keyless | [Radio Browser](https://www.radio-browser.info/) |
| Wikidata shipwrecks | Map data · Global, uneven · Keyless | [Wikidata](https://www.wikidata.org/wiki/Q852190) · [Wikimedia Commons](https://commons.wikimedia.org/) |
| Wikimedia ship photos | Map data · Worldwide, near the map center · Keyless | [Wikimedia Commons (per-image licences)](https://commons.wikimedia.org/wiki/Category:Ships) |
| Salish Sea wildlife | Map data · Salish Sea · Keyless | [Acartia](https://acartia.io/) |
| Baltic AIS vessels | Map data · Fintraffic receiver coverage · Keyless | [Fintraffic / Finnish Transport Infrastructure Agency](https://www.digitraffic.fi/en/marine-traffic/) |
| River gage heights | Map data · United States, regional view · Keyless | [USGS Water Data API](https://api.waterdata.usgs.gov/docs/ogcapi) |
| Ocean floor | Map imagery · Global · Public domain | [GEBCO Grid](https://www.gebco.net/) |
| Ship transit counts | Map imagery · US waters, 2025 · Keyless | [NOAA Office for Coastal Management (AccessAIS)](https://marinecadastre.gov/accessais/) |
| Ship track replay | Your file · US waters (AccessAIS extract, CSV/Parquet/zip) · Keyless | [MarineCadastre AIS](https://hub.marinecadastre.gov/pages/vesseltraffic) |
| River flood forecast, forecast points, 100-year flood zones | Map imagery · Global · Keyless | [Copernicus GloFAS](https://global-flood.emergency.copernicus.eu/) |
| Population density | Map imagery and counts · Global, 100 m, 2000–2020 · Keyless (a free key raises limits) | [WorldPop](https://www.worldpop.org/) |
| Land cover | Map imagery · Global, 10 m, 2021 · Keyless · CC BY 4.0 | [ESA WorldCover](https://esa-worldcover.org/) |
| Argo floats | Map data · World ocean · Keyless | [Argo GDAC (Ifremer)](https://argo.ucsd.edu/data/) |
| Coral bleaching alerts | Map tiles · Tropical seas · Keyless | [NOAA Coral Reef Watch](https://coralreefwatch.noaa.gov/product/5km/) |
| Waves and currents | Map data · World ocean, near the map center · Keyless | [Open-Meteo Marine (CC BY 4.0, non-commercial)](https://open-meteo.com/en/docs/marine-weather-api) |
| Ocean gliders | Map data · Mostly US waters · Keyless | [US IOOS Glider DAC](https://gliders.ioos.us/) |
| Marine species sightings | Map data · World ocean · Keyless | [OBIS](https://obis.org/) |
| World ports | Map data · Worldwide · Keyless | [NGA World Port Index (Pub. 150)](https://msi.nga.mil/Publications/WPI) |
| Antarctic icebergs | Map data · Southern Ocean · Keyless | [US National Ice Center](https://usicecenter.gov/Products/AntarcIcebergs) |
| Meteorite landings | Map data · Worldwide · Keyless | [The Meteoritical Society via NASA](https://data.nasa.gov/) |
| Shipping traffic density | Map imagery · Worldwide, 2015–2021 AIS positions, built on this machine by the data refresh · Keyless | [World Bank / IMF Global Shipping Traffic Density](https://datacatalog.worldbank.org/search/dataset/0037580) (CC BY 4.0) |

### Maps & imagery

| Layer | Status and coverage | Provider |
|---|---|---|
| Nautical marks | Map imagery · Worldwide where mapped · Keyless | [OpenSeaMap](https://www.openseamap.org/) |
| Ski pistes | Map imagery · Worldwide where mapped · Keyless | [OpenSnowMap](https://www.opensnowmap.org/) |
| Hiking, cycling, mountain bike, riding, skating and winter routes | Map imagery · Worldwide where mapped · Keyless | [Waymarked Trails](https://waymarkedtrails.org/) (CC BY-SA 3.0, data ODbL) |
| Cycling map | Map imagery · Worldwide · Keyless | [CyclOSM](https://www.cyclosm.org/) (CC BY-SA 2.0, data ODbL) |
| Topographic map | Map imagery · Worldwide · Keyless | [OpenTopoMap](https://opentopomap.org/) (CC BY-SA 3.0, data ODbL and SRTM) |
| Official state and district borders | Map data · Worldwide · Keyless | [geoBoundaries](https://www.geoboundaries.org/) gbOpen; each country's licence is shown with its borders |
| NASA daily true-color imagery | Map imagery · Global with cloud and acquisition gaps · Keyless | [NASA GIBS](https://www.earthdata.nasa.gov/data/projects/gibs) |
| Esri World Imagery | Reference · Global, detail varies · Built in: basemap | [Esri World Imagery](https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer) |
| Sentinel-2 scenes | Map data · Nearby scene footprints worldwide · Keyless | [Element 84 Earth Search](https://earth-search.aws.element84.com/v1) |
| Overture places | Map data · Worldwide, near the map center · Keyless | [Overture Maps Foundation (CDLA Permissive 2.0, ODbL)](https://docs.overturemaps.org/) |
| Re:Earth Terrain | Reference · Global · Built in: terrain choice | [Re:Earth Terrain](https://terrain.reearth.land/) |
| National 3D buildings | 3D Tiles · Japan, the Netherlands, Switzerland (load by themselves below 25 km) · Keyless | [MLIT PLATEAU](https://www.mlit.go.jp/plateau/) · [3DBAG](https://3dbag.nl/) · [swisstopo swissBUILDINGS3D](https://www.swisstopo.admin.ch/en/landscape-model-swissbuildings3d-3-0-beta) |
| Building heights from satellite | Heights · Africa, South and Southeast Asia, Latin America (−56° to 42° lat) · Keyless · CC BY 4.0 | [Google Open Buildings 2.5D Temporal](https://sites.research.google/gr/open-buildings/temporal/) |
| 1 m lidar terrain | Terrain · United States, New Zealand · Keyless | [USGS 3DEP](https://www.usgs.gov/3d-elevation-program) · [LINZ (CC BY 4.0)](https://registry.opendata.aws/nz-elevation/) |
| Africa surface water | Map tiles · Africa · Keyless | [Digital Earth Africa](https://www.digitalearthafrica.org/platform-resources/services) |
| Africa cropland | Map tiles · Africa · Keyless | [Digital Earth Africa](https://www.digitalearthafrica.org/platform-resources/services) |
| Roman Empire map | Map tiles · The Roman world · Keyless | [Digital Atlas of the Roman Empire (CC BY 4.0, Johan Åhlfeldt)](https://imperium.ahlfeldt.se/) |

### Street-level imagery

| Layer | Status and coverage | Provider |
|---|---|---|
| KartaView street photos | Map data · Contributor coverage worldwide · Keyless | [KartaView](https://kartaview.org/terms) |
| Panoramax street photos | Map data · Federated coverage · Keyless | [Panoramax](https://panoramax.fr/) |

### News

| Layer | Status and coverage | Provider |
|---|---|---|
| GDELT mapped news | Map data · Global media coverage · Keyless | [GDELT](https://www.gdeltproject.org/data.html) |
| Local headlines | Map data · Locality search worldwide · Keyless | [Google News](https://news.google.com/) · [Photon](https://photon.komoot.io/) |
| S2 GhostMaps | Reference · Dataset-specific · Noncommercial source terms | [S2 GhostMaps](https://github.com/s2underground/GhostMaps) |
| Conflict events | Map data · Global media coverage · Keyless | [GDELT](https://www.gdeltproject.org/data.html) |

### Infrastructure

| Layer | Status and coverage | Provider |
|---|---|---|
| Datacenters | Map data · Global, uneven · Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Dams | Map data · Global, uneven · Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) · [Open Infrastructure Map](https://openinframap.org/) |
| Submarine cables | Map data · Global · Keyless · CC BY-NC-SA 3.0 | [TeleGeography](https://www.submarinecablemap.com/) |
| Mapped installations | Map data · Worldwide where mapped · Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| European power mix | Map data · 38 European countries · Keyless | [Energy-Charts, Fraunhofer ISE (CC BY 4.0)](https://api.energy-charts.info/) |
| Wind turbines (US) | Map data · United States, near the map center · Keyless | [US Wind Turbine Database (USGS, LBNL, ACP)](https://energy.usgs.gov/uswtdb/) |
| Amateur radio signals | Map data · Worldwide · Keyless | [PSKReporter](https://pskreporter.info/) |
| Tor relays | Map data · Worldwide · Keyless | [Tor Project Onionoo (CC0)](https://metrics.torproject.org/onionoo.html) |
| Internet route collectors | Map data · Worldwide · Keyless | [RIPE NCC RIS via RIPEstat](https://stat.ripe.net/docs/data_api) |
| Pipelines | Map data · Worldwide where mapped, near the view · Keyless | [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL) |
| Telecom and buried power cables | Map data · Worldwide where mapped, near the view · Keyless | [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL) |

### Society

| Layer | Status and coverage | Provider |
|---|---|---|
| Ancient places | Map data · The Greek and Roman world, near the map center · Keyless | [Pleiades (CC BY 3.0)](https://pleiades.stoa.org/) |
| World languages | Map data · Worldwide · Keyless | [Glottolog (CC BY 4.0)](https://glottolog.org/) |
| Night sky darkness | Map data · Worldwide · Keyless | [Globe at Night (NOIRLab, CC BY 4.0)](https://globeatnight.org/) |

### Optional layers with a free key

These register only when the key is set in the environment (see `.env.example`). They were not exercised without keys.

| Layer | Key | Provider |
|---|---|---|
| Street-level images | `MAPILLARY_CLIENT_TOKEN` | [Mapillary Graph API](https://www.mapillary.com/developer/api-documentation) |
| Air quality monitors | `OPENAQ_API_KEY` | [OpenAQ v3](https://docs.openaq.org/) |
| Live traffic flow | `TOMTOM_API_KEY` (tiles are proxied by the server) | [TomTom raster flow tiles](https://developer.tomtom.com/traffic-api/documentation/traffic-flow/raster-flow-tiles) |
| Airspace worldwide | `OPENAIP_API_KEY` | [openAIP](https://www.openaip.net/) (CC BY-NC 4.0) |
| Bus routes (Transitland) | `TRANSITLAND_API_KEY` | [Transitland REST API](https://www.transit.land/documentation/rest-api/) |

### Keyless Earth and near-Earth sources

The new layers load when selected. Use the **Archive date (UTC)** control for recent GMN tracks and date-aware imagery. At a supported date, the tree-cover-loss layer uses the selected year. **Near-Earth watchlists** in Air & space opens the Scout, Sentry, ESA and CelesTrak feeds on demand.

| Layers | Data and access |
|---|---|
| Meteor showers tonight and recent meteor tracks | [IAU established showers](https://iaumdc.astro.sk/downloads), [US Naval Observatory](https://aa.usno.navy.mil/data/api), [Global Meteor Network](https://globalmeteornetwork.org/data/) (CC BY 4.0) |
| Orbital fireballs, asteroid flybys and eclipse tracks | [NASA GOES Bolides](https://neo-bolide.ndc.nasa.gov/), [JPL close approaches](https://ssd-api.jpl.nasa.gov/doc/cad.html) and [Horizons](https://ssd-api.jpl.nasa.gov/doc/horizons.html), [NASA eclipse paths](https://eclipse.gsfc.nasa.gov/solar.html) |
| Solar wind, X-rays and observed lightning | [NOAA SWPC](https://www.swpc.noaa.gov/products-and-data), [NASA SDO](https://sdo.gsfc.nasa.gov/), [NOAA GOES open archive](https://registry.opendata.aws/noaa-goes/). Lightning uses a bounded 20-second sample from each satellite and shows the observed time. |
| Near-Earth watchlists | [NASA Scout](https://cneos.jpl.nasa.gov/scout/), [NASA Sentry](https://cneos.jpl.nasa.gov/sentry/), [ESA NEOCC](https://neo.ssa.esa.int/risk-list), [CelesTrak](https://celestrak.org/satcat/decayed-with-last.php). Candidate scores, model probabilities and reported decay dates remain in their original contexts. |
| Volcanoes, landslides, historical tsunamis and plate boundaries | [Smithsonian GVP](https://volcano.si.edu/database/webservices.cfm) (CC0), [NASA Global Landslide Catalog](https://catalog.data.gov/dataset/global-landslide-catalog-export) with citations in the layer, [NOAA NCEI](https://www.ngdc.noaa.gov/hazel/view/hazards/tsunami/event-data), [Peter Bird PB2002 as adapted by Hugo Ahlenius and csterling](https://github.com/fraxen/tectonicplates) (ODC-By) |
| Weather stations, CO₂, worldwide tide gauges, rivers and lakes | [NOAA GHCN](https://www.ncei.noaa.gov/pub/data/ghcn/daily/), [NOAA Global Monitoring Laboratory](https://gml.noaa.gov/ccgg/trends/data.html), [University of Hawaii Sea Level Center](https://uhslc.soest.hawaii.edu/datainfo/), [Natural Earth](https://www.naturalearthdata.com/) (public domain) |
| Biodiversity, rail stations and electricity infrastructure | [GBIF](https://techdocs.gbif.org/en/openapi/v1/occurrence) (CC0 and CC BY occurrence records), [NaPTAN](https://naptan.dft.gov.uk/) (Open Government Licence), [SNCF Open Data](https://data.sncf.com/explore/dataset/liste-des-gares/), [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL) |
| Night lights, volcanic SO₂, floods, surface water, sea ice, sea temperature and settlement extent | [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/access-basics/) public map tiles |
| Tree-cover loss by year | [Hansen/UMD/Google/USGS/NASA](https://storage.googleapis.com/earthenginepartners-hansen/GFC-2024-v1.12/download.html), [Global Forest Watch tile API](https://tiles.globalforestwatch.org/) |

### Personal, non-commercial use

Panopta is run for one person's own, non-commercial use. These sources allow that use, or publish no terms at all,
so they are drawn as layers with their licence named in the layer and a note that they are shown for personal use.
Code: `app/services/feeds/noncommercial.py`.

| Layer | Source and terms |
|---|---|
| Gravitational-wave alerts | [GraceDB public alerts](https://gracedb.ligo.org/superevents/public/) (LIGO, Virgo, KAGRA). Significant alerts only; each is drawn where its most likely sky position (the densest pixel of its multi-order sky map) was straight overhead when the wave arrived, with the likely source from its p_astro file. Sky maps are cached a week per event. |
| Neutron monitors (cosmic rays) | [NMDB](https://www.nmdb.eu/) NEST service, one ASCII request for about 40 stations every 30 minutes (mirror: previ.obspm.fr). Free for non-commercial use. Station positions are the towns and bases they stand in. |
| Magnetic observatories | [INTERMAGNET](https://intermagnet.org/) via the [Edinburgh node](https://imag-data.bgs.ac.uk/GIN_V1), CC BY-NC 4.0. The observatory list loads weekly; an observatory's last two days of minute data load when it is opened. |
| Bird song detections | [BirdWeather](https://app.birdweather.com/) GraphQL API (BirdNET detections), up to four pages of 250 stations every 30 minutes. No published terms. |
| Whale-listening buoys | [WHOI Robots4Whales](https://robots4whales.whoi.edu/) detections as served by the [MARACOOS ERDDAP](https://erddap.maracoos.org/erddap/) (CC0): the list of detection datasets, then the last three days of each platform that reported this week. |
| Hydrothermal vents | [InterRidge Vents Database 3.4](https://doi.org/10.1594/PANGAEA.917894) (Beaulieu and Szafrański 2020), listed by InterRidge as CC BY-NC-SA 4.0. A copy ships in `app/data/hydrothermal-vents.csv.gz`, so the layer needs no network. |
| Food insecurity (IPC) | [FEWS NET](https://fews.net/) Data Warehouse, current-situation IPC phases from the newest classification (searched month by month for up to eight months, then cached a day). Credited as FEWS NET's [use and attribution policy](https://help.fews.net/fdp/data-and-information-use-and-attribution-policy) asks; FEWS NET does not endorse the map. |
| Weather stations (Meteostat) | [Meteostat](https://meteostat.net/) station list (Parquet, cached a week) and, when a station is opened, its hourly CSV for the year. CC BY 4.0. |
| ISS live telemetry | [NASA ISSLive](https://www.nasa.gov/international-space-station/) Lightstreamer feed, relayed from one shared server session that opens on demand and closes when idle (`app/services/feeds/iss_telemetry.py`). No published terms; on by default, `ISS_TELEMETRY_ENABLED=0` switches it off. |
| Internet censorship tests | [OONI](https://ooni.org/data/) aggregation API, one request every six hours for last week's website tests per country. CC BY-NC-SA 4.0. |

### Checked and not built

| Source | Why not |
|---|---|
| [Home seismometers (Raspberry Shake)](https://raspberryshake.org/) | Raspberry Shake's terms do not allow its data to be integrated into another back end and passed on. |

### Tools and bundled data

| Use | Provider | Terms |
|---|---|---|
| 3D models of spacecraft, power stations, dams, buoys, icebergs, rockets and more | [NASA 3D Resources](https://science.nasa.gov/3d-resources/), [Space Curiosity](https://github.com/JaswanthKS/spacecraft-models), and models made for Panopta with [Tripo AI](https://www.tripo3d.ai/) | NASA material, CC BY 4.0, and free to share with Panopta. Every file is listed in [`CREDITS.md`](app/views/static/models/CREDITS.md) |
| Walk, bike and drive routes with steps | [routing.openstreetmap.de](https://routing.openstreetmap.de/) (OSRM, FOSSGIS) | OpenStreetMap data, ODbL; fair-use public service |
| Recent imagery previews | [Element 84 Earth Search](https://earth-search.aws.element84.com/v1) · Copernicus Sentinel-2 L2A | Copernicus data terms, attribution required |
| Global wind, temperature and pressure | [NOAA GFS 1°](https://nomads.ncep.noaa.gov/) via NOMADS or [ECMWF IFS](https://www.ecmwf.int/en/forecasts/datasets/open-data) via indexed GRIB ranges | NOAA US government data. ECMWF CC BY 4.0 |
| Keyless textured 3D city tiles | [Hong Kong Lands Department](https://p1hosting.csdi.gov.hk/csdi-webpage/apidoc/3d-visualisation-map-api), [City of Helsinki](https://www.hel.fi/en/decision-making/information-on-helsinki/maps-and-geospatial-data/helsinki-3d), [Métropole de Lyon](https://www.data.gouv.fr/datasets/photomaillage-3d-de-la-metropole-de-lyon) | Provider attribution in scene credits |
| Historical interactive street panoramas | [Google Maps Embed API](https://developers.google.com/maps/documentation/embed/embedding-map) | Requires a browser key and provider terms |
| Data Library | Provider metadata adapted from an MIT-licensed catalog | Catalog MIT notice in `app/data/map-library-LICENSE.txt`. The provider terms of each map or dataset still apply |
| Weather timeline frames | [NOAA nowCOAST](https://nowcoast.noaa.gov/) WMS `TIME` | U.S. government public data |
| OSM place queries, ALPR, installations | Public [Overpass API](https://wiki.openstreetmap.org/wiki/Overpass_API) mirrors (mail.ru, overpass-api.de, kumi, private.coffee) | ODbL; mirrors can be busy |
| Satellite orbits and passes | [CelesTrak](https://celestrak.org/) GP elements, SGP4 | Cached two hours on disk to respect download limits |
| Flight routes | [Virtual Radar Server standing data](https://www.virtualradarserver.co.uk/FlightRoutes.aspx) for arcs on every flight (daily SQLite download); [adsbdb](https://www.adsbdb.com/) for the selected flight | Published schedule routes, not live flight plans; a route is shown only when the aircraft sits near its path |
| Satellite sizes | [CelesTrak SATCAT](https://celestrak.org/satcat/search.php) radar cross-section (daily CSV), plus published dimensions for the ISS, Tiangong, Hubble and Starlink | Radar cross-section understates spacecraft with large solar arrays |
| Datacenters, dams | Bundled [OpenStreetMap](https://www.openstreetmap.org/copyright) extracts (`app/data/infrastructure/`) | ODbL |
| Cities | Bundled city list (`app/data/places/CITIES.md`) | CC0 |
| Landmarks | Bundled [Wikidata](https://www.wikidata.org/) names, English aliases and coordinates, exported through [QLever](https://qlever.dev/wikidata) with `scripts/build_landmarks.py`; refreshed weekly with only what changed | CC0 |
| Airports | Bundled [OurAirports](https://ourairports.com/data/) list (`app/data/places/AIRPORTS.md`) | Public domain |
| Tallinn and world camera packs | Bundled catalogs (`app/data/camera-packs/`) built from City of Tallinn, ODOT TripCheck and MLIT public camera listings | Each camera's license is in its card |

## Transit provenance

The manifest contains **60 regional GTFS-Realtime feeds**. It was seeded from public operator metadata documented in an MIT-licensed transit registry (see `THIRD_PARTY_NOTICES.md`). Each operator retains its own terms and attribution. The map chooses at most three nearby operator feeds per view and caches each operator's positions across nearby views.

A live check of the original 57 feeds on 2026-12-07 found vehicles in 54 feeds and valid empty responses in two. One feed returned an incomplete GTFS-Realtime envelope. Entur, MiWay and Adelaide Metro returned vehicles on 2026-12-09. Operators may pause or change their feeds.
