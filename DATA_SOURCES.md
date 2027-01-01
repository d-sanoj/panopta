# Data sources

Every source Panopta uses, with who runs it and on what terms, also those that ask for no credit. In the app, **Data credits** (the *i*
at the top right) says the same: the tables below are its text.

<p align="center"><img src="assets/data-sources/submarine-cables.webp" alt="Submarine cables and their landing points around Europe, Africa and Asia" width="820"></p>

- **Keyless first.** Nearly everything works without an account. The few layers that wait for a key are in [API_KEYS.md](API_KEYS.md).
- **Coverage, speed and terms differ.** An empty layer can mean that nothing is there or that nobody watches there; its card says which.
- **Some things are computed, not measured.** Satellites stand at predicted positions; wind, air quality and the traffic simulation are models.
- **The [MIT License](LICENSE) covers Panopta's code only**, never the data: each source keeps its own terms.
- **Not for navigation**, flight planning or emergencies.

[Layers](#layers) · [Globe, buildings and search](#globe-buildings-and-search) · [Non-commercial and special terms](#non-commercial-and-special-terms) ·
[Bundled data and tools](#bundled-data-and-tools) · [Live transit](#live-transit) · [Checked and not built](#checked-and-not-built)

## Layers

“Renewed” is how often the server may ask again while a layer is on. “Keyless” means that no account is needed; the provider's own terms
still apply. The same list comes from `GET /api/v1/layers`, and [SOURCE-HEALTH.md](docs/SOURCE-HEALTH.md) says which sources answered last time.
The app also lists nine sources that only lead to their provider, since they need a permission or a connection that is not built: they are not counted here.

<!-- layers: written by scripts/data_sources.py -->

**387 layers in 13 groups.** Press a group to open it.

<details>
<summary><b>Flights &amp; space</b> · 43 layers</summary>

| Layer | Where | Renewed | Access | Source |
|---|---|---|---|---|
| All airborne aircraft | Worldwide, live near the map center | 30 s | Keyless | [OpenSky Network](https://opensky-network.org/), [adsb.lol](https://www.adsb.lol/), [adsb.fi](https://adsb.fi/), [adsbdb](https://www.adsbdb.com/), [Planespotters](https://www.planespotters.net/) |
| Brightest satellites | Global | 15 s | Keyless | [CelesTrak](https://celestrak.org/NORAD/documentation/gp-data-formats.php) |
| International Space Station | Global | 25 s | Keyless | [CelesTrak](https://celestrak.org/), [NASA](https://www.nasa.gov/international-space-station/) |
| ISS live telemetry | ISS | 15 s | No published terms; personal use | [NASA ISSLive (no published terms)](https://www.nasa.gov/international-space-station/), [CelesTrak](https://celestrak.org/) |
| Military aircraft | Worldwide receiver network | 30 s | Keyless | [adsb.lol](https://www.adsb.lol/) |
| Emergency squawks | Worldwide receiver network | 30 s | Keyless | [adsb.lol](https://www.adsb.lol/) |
| GNSS interference | Worldwide where aircraft report accuracy | 6 hours | Keyless | [GPSJAM](https://gpsjam.org/), [ADS-B Exchange](https://www.adsbexchange.com/) |
| Space stations and visiting craft | Global | 20 s | Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/) |
| Earth-imaging satellites | Global | 20 s | Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/) |
| Weather satellites | Global | 20 s | Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/) |
| Navigation satellites (GPS and others) | Global | 20 s | Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/) |
| Telecom satellites (geostationary) | Global | 20 s | Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/) |
| Starlink satellites | Global | 30 s | Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/) |
| Satellite debris | Global | 20 s | Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/) |
| Other working satellites | Global | 30 s | Keyless | [CelesTrak](https://celestrak.org/NORAD/elements/), [NASA JPL Horizons (TESS and James Webb)](https://ssd-api.jpl.nasa.gov/doc/horizons.html) |
| Classified satellites (amateur-tracked) | Global | 1 min | Keyless | [Amateur Optical Tracking (SeeSat-L)](https://www.mmccants.org/), [Mike McCants' element sets](https://www.mmccants.org/tles/) |
| Space missions | Global launch sites | 1 hour | Keyless | [The Space Devs Launch Library 2](https://thespacedevs.com/llapi) |
| My SDR receiver | Your local antenna | 10 s | Your receiver | [readsb](https://github.com/wiedehopf/readsb) |
| Large and medium airports | Worldwide | 7 days | Keyless | [OurAirports (public domain)](https://ourairports.com/data/) |
| SIGMETs and weather advisories | Worldwide (advisories over the US) | 5 min | Keyless | [NOAA Aviation Weather Center](https://aviationweather.gov/data/api/) |
| G-AIRMETs (US) | Contiguous United States | 10 min | Keyless | [NOAA Aviation Weather Center](https://aviationweather.gov/data/api/) |
| Pilot reports (PIREPs) | Mostly North America | 5 min | Opt-in: set AWC_PIREPS_ENABLED=1 in .env | [Pilot reports (PIREPs)](https://aviationweather.gov/data/api/) |
| Gliders and paragliders | Worldwide, near the map center | 1 min | Keyless | [Open Glider Network (ODbL)](https://www.glidernet.org/) |
| Fireballs | Worldwide | 6 hours | Keyless | [NASA CNEOS](https://cneos.jpl.nasa.gov/fireballs/) |
| Meteor trajectories | Worldwide (where cameras are) | 6 hours | Keyless | [Global Meteor Network (CC BY 4.0)](https://globalmeteornetwork.org/data/) |
| Satellite ground stations | Worldwide | 6 hours | Keyless | [SatNOGS Network (CC BY-SA 4.0)](https://network.satnogs.org/) |
| Whole-Earth photos (DSCOVR) | The sunlit side of Earth | 3 hours | Keyless | [NASA EPIC](https://epic.gsfc.nasa.gov/) |
| Solar flares and storms | The Sun, drawn over the place it was overhead | 30 min | Keyless | [NASA DONKI (CCMC)](https://kauai.ccmc.gsfc.nasa.gov/DONKI/) |
| Neutrino alerts (IceCube) | The sky, drawn over the place it was overhead | 30 min | Keyless | [IceCube via NASA GCN](https://gcn.gsfc.nasa.gov/amon_icecube_gold_bronze_events.html) |
| Wandering magnetic poles | The Arctic and the Southern Ocean | 30 days | Keyless | [NOAA NCEI](https://www.ncei.noaa.gov/products/wandering-geomagnetic-poles) |
| Ionosphere electron content | Worldwide | 5 min | Opt-in: set GLOTEC_ENABLED=1 in .env | [Ionosphere electron content](https://www.swpc.noaa.gov/products/glotec) |
| Gravitational-wave alerts | The sky, drawn where it was overhead | 1 hour | Keyless | [GraceDB public alerts (LIGO, Virgo, KAGRA)](https://gracedb.ligo.org/superevents/public/) |
| Neutron monitors (cosmic rays) | Worldwide | 30 min | Free for personal, non-commercial use | [NMDB, the Neutron Monitor Database (non-commercial use)](https://www.nmdb.eu/) |
| Magnetic observatories | Worldwide | 7 days | Free for personal, non-commercial use | [INTERMAGNET (CC BY-NC 4.0)](https://intermagnet.org/), [BGS Edinburgh INTERMAGNET node](https://imag-data.bgs.ac.uk/GIN_V1) |
| Meteor showers tonight | At the map center | 1 hour | Keyless | [IAU Meteor Data Center](https://iaumdc.astro.sk/downloads), [US Naval Observatory](https://aa.usno.navy.mil/data/api), [IMO viewing calendar](https://www.imo.net/calendar/) |
| Meteor tracks · recent archive | Worldwide camera coverage | 6 hours | Keyless | [Global Meteor Network (CC BY 4.0)](https://globalmeteornetwork.org/data/) |
| Fireballs seen from orbit | GOES satellite coverage | 6 hours | Keyless | [NASA GOES GLM Bolides](https://neo-bolide.ndc.nasa.gov), [NASA All Sky fireball footage](https://fireballs.ndc.nasa.gov/Site/Welcome.html) |
| Asteroid close approaches · 3D | Near Earth | 6 hours | Keyless | [NASA JPL Close Approach Data](https://ssd-api.jpl.nasa.gov/doc/cad.html), [NASA JPL Horizons](https://ssd-api.jpl.nasa.gov/doc/horizons.html), [ESA Near-Earth Object Coordination Centre](https://neo.ssa.esa.int/close-approaches) |
| Solar eclipse paths | Upcoming central eclipses worldwide | 1 day | Keyless | [NASA Eclipse Catalog](https://eclipse.gsfc.nasa.gov/solar.html) |
| Solar wind and X-rays | Sun-facing side of Earth | 5 min | Keyless | [NOAA Space Weather Prediction Center](https://www.swpc.noaa.gov/products-and-data), [Helioviewer solar imagery](https://helioviewer.org/) |
| NASA Deep Space Network live view | California, Spain and Australia | 1 day | Keyless | [Canberra Deep Space Communication Complex](https://eyes.nasa.gov/apps/dsn/) |
| USGS magnetic observatories | USGS observatories | 1 day | Keyless | [USGS Geomagnetism](https://www.usgs.gov/tools/web-service-geomagnetism-data) |
| Solar radio absorption forecast | Worldwide | 5 min | Keyless | [NOAA SWPC D-RAP](https://www.spaceweather.gov/products/d-region-absorption-predictions-d-rap) |

</details>

<details>
<summary><b>Transport</b> · 35 layers</summary>

| Layer | Where | Renewed | Access | Source |
|---|---|---|---|---|
| Drone airspace (US) | United States, around the view | 1 hour | Keyless | [FAA UAS Data Delivery System](https://udds-faa.opendata.arcgis.com/), [FAA B4UFLY](https://www.faa.gov/uas/getting_started/b4ufly) |
| Restricted airspace | United States | 6 hours | Keyless | [FAA Special Use Airspace](https://adds-faa.opendata.arcgis.com/) |
| Netherlands live road speeds | Netherlands motorways and main roads | 2 min | Keyless | [NDW · Nationaal Dataportaal Wegverkeer (open data)](https://opendata.ndw.nu/) |
| Transit vehicles | Cities and regions in 22 countries | 25 s | Keyless | [GTFS-Realtime](https://gtfs.org/documentation/realtime/), [Mobility Database](https://mobilitydatabase.org/) |
| OSRM directions | Worldwide where mapped | Built in | Built in: directions | [OSRM directions](https://routing.openstreetmap.de/) |
| TomTom traffic flow | Provider coverage | 5 min | Optional metered service | [TomTom traffic flow](https://developer.tomtom.com/traffic-api/documentation/product-information/introduction) |
| California lane closures | California, United States | 10 min | Keyless | [Caltrans Lane Closure System](https://cwwp2.dot.ca.gov/documentation/lcs/lcs.htm) |
| Rail | US, Canada, Finland and Ireland | 1 min | Keyless | [Amtraker](https://amtraker.com/), [Fintraffic](https://www.digitraffic.fi/en/railway-traffic/), [Irish Rail](https://api.irishrail.ie/realtime/), [Renfe](https://data.renfe.com/), [Entur](https://developer.entur.org/), [KTMB, data.gov.my](https://developer.data.gov.my/realtime-api/gtfs-realtime), [Queensland Rail, Translink](https://translink.com.au/about-translink/open-data) |
| Bikeshare | Hundreds of cities worldwide | 2 min | Keyless | [CityBikes](https://api.citybik.es/v2/) |
| US airport delays | United States | 5 min | Keyless | [FAA NAS Status](https://nasstatus.faa.gov/) |
| Finland road speeds | Finland | 2 min | Keyless | [Fintraffic Digitraffic (CC BY 4.0)](https://www.digitraffic.fi/en/road-traffic/) |
| London road disruptions | London | 5 min | Keyless | [Transport for London](https://api.tfl.gov.uk/) |
| Shared scooters and bikes | About 1,000 systems worldwide, near the map center | 2 min | Keyless | [MobilityData GBFS catalog](https://github.com/MobilityData/gbfs) |
| Public GPS traces | Worldwide, near the map center | 1 day | Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/traces) |
| Washington State ferries | Puget Sound, Washington | 30 s | Keyless | [WSDOT Ferries](https://wsdot.wa.gov/ferries/api/vessels/rest/help) |
| German motorway warnings | Germany's motorways | 5 min | Keyless | [Autobahn GmbH des Bundes](https://autobahn.api.bund.dev/) |
| Great Britain rail, metro and ferry stops | Great Britain | 1 day | Keyless | [UK Department for Transport (Open Government Licence)](https://naptan.dft.gov.uk/) |
| France · SNCF passenger stations | France | 1 day | Keyless | [SNCF Open Data](https://data.sncf.com/explore/dataset/liste-des-gares/) |
| Railway map | Worldwide where mapped | Map tiles | Keyless | [OpenRailwayMap (map CC BY-SA 2.0)](https://www.openrailwaymap.org/), [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Railway line speeds | Worldwide where mapped | Map tiles | Keyless | [OpenRailwayMap (map CC BY-SA 2.0)](https://www.openrailwaymap.org/), [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Railway electrification | Worldwide where mapped | Map tiles | Keyless | [OpenRailwayMap (map CC BY-SA 2.0)](https://www.openrailwaymap.org/), [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Railway signals and train protection | Worldwide where mapped | Map tiles | Keyless | [OpenRailwayMap (map CC BY-SA 2.0)](https://www.openrailwaymap.org/), [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Railway track gauges | Worldwide where mapped | Map tiles | Keyless | [OpenRailwayMap (map CC BY-SA 2.0)](https://www.openrailwaymap.org/), [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Railway tracks | Worldwide where mapped, near the view | 1 day | Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| US and Canada rail network | United States, Canada and Mexico border lines | 7 days | Keyless | [US DOT BTS North American Rail Network (public domain)](https://geodata.bts.gov/datasets/usdot::north-american-rail-network-lines/about) |
| Bus routes | Cities with open timetables | 5 min | Keyless | [Operators' GTFS timetables](https://gtfs.org/), [Mobility Database](https://mobilitydatabase.org/) |
| Bus routes (OpenStreetMap) | Worldwide where mapped, near the view | 1 day | Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Bus routes (Transitland) | Worldwide where operators publish timetables | 5 min | Free key: add TRANSITLAND_API_KEY to .env | [Transitland](https://www.transit.land/) |
| Ferry routes | Worldwide where mapped | 1 day | Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Small airfields, heliports and seaplane bases | Worldwide | 7 days | Keyless | [OurAirports (public domain)](https://ourairports.com/data/) |
| Runways | Worldwide | 7 days | Keyless | [OurAirports (public domain)](https://ourairports.com/data/) |
| Runways, taxiways and aprons (OpenStreetMap) | Worldwide where mapped, near the view | 1 day | Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| US controlled airspace | United States | 1 day | Keyless | [FAA Aeronautical Data Delivery Service (public domain)](https://adds-faa.opendata.arcgis.com/) |
| Airspace worldwide (openAIP) | Worldwide | 5 min | Free key: add OPENAIP_API_KEY to .env | [openAIP (CC BY-NC 4.0)](https://www.openaip.net/) |
| Belgian rail departures | Belgium and cross-border stations | 1 day | Keyless | [iRail](https://docs.irail.be/) |

</details>

<details>
<summary><b>Hazards</b> · 39 layers</summary>

| Layer | Where | Renewed | Access | Source |
|---|---|---|---|---|
| Earthquakes worldwide (USGS) | Global | 3 min | Keyless | [USGS](https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php) |
| Natural events | Global | 15 min | Keyless | [NASA EONET](https://eonet.gsfc.nasa.gov/docs/v3) |
| Wildfire perimeters | United States | 10 min | Keyless | [NIFC WFIGS](https://data-nifc.opendata.arcgis.com/), [InciWeb](https://inciweb.wildfire.gov/) |
| Active cyclone advisories | Atlantic and eastern/central Pacific | 5 min | Keyless | [NOAA NHC](https://www.nhc.noaa.gov/), [CPHC](https://www.nhc.noaa.gov/?cpac) |
| River flood forecast (days 1-3) | Worldwide rivers | Map tiles | Keyless | [Copernicus Emergency Management Service, GloFAS](https://global-flood.emergency.copernicus.eu/) |
| River flood forecast (days 4-10) | Worldwide rivers | Map tiles | Keyless | [Copernicus Emergency Management Service, GloFAS](https://global-flood.emergency.copernicus.eu/) |
| River forecast points | Worldwide rivers | Map tiles | Keyless | [Copernicus Emergency Management Service, GloFAS](https://global-flood.emergency.copernicus.eu/) |
| 100-year flood zones | Worldwide rivers | Map tiles | Keyless | [Copernicus Emergency Management Service, GloFAS](https://global-flood.emergency.copernicus.eu/) |
| JTWC cyclone warnings | Indian and Pacific basins | 5 min | Keyless | [JTWC](https://www.metoc.navy.mil/jtwc/jtwc.html) |
| Active fires | Global, last 24 hours | 30 min | Keyless | [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/) |
| Cyclone tracks and cones | Atlantic and eastern/central Pacific | 30 min | Keyless | [NOAA NHC](https://www.nhc.noaa.gov/gis/) |
| US weather alerts | United States | 3 min | Keyless | [NOAA National Weather Service](https://www.weather.gov/documentation/services-web-api) |
| Global disaster alerts | Global | 10 min | Keyless | [GDACS (UN / European Commission)](https://www.gdacs.org/) |
| Tsunami messages | Pacific, Atlantic and Caribbean | 5 min | Keyless | [NOAA Tsunami Warning Centers](https://www.tsunami.gov/) |
| Volcano alerts | United States | 15 min | Keyless | [USGS Volcano Hazards Program](https://volcanoes.usgs.gov/hans-public/) |
| Europe weather warnings | 38 European countries | 30 min | Keyless | [Meteoalarm (EUMETNET)](https://meteoalarm.org/) |
| Canada weather alerts | Canada | 15 min | Keyless | [Environment and Climate Change Canada](https://api.weather.gc.ca/) |
| England flood warnings | England | 15 min | Keyless | [Environment Agency (OGL)](https://environment.data.gov.uk/flood-monitoring/doc/reference) |
| Earthquakes (EMSC) | Global, fastest in Europe | 5 min | Keyless | [EMSC](https://www.seismicportal.eu/) |
| Ongoing disasters (ReliefWeb) | Worldwide | 5 min | Free key: add RELIEFWEB_APPNAME to .env | [ReliefWeb](https://apidoc.reliefweb.int/) |
| Germany weather warnings | Germany, by district | 15 min | Keyless | [Deutscher Wetterdienst](https://www.dwd.de/) |
| Ireland weather warnings | Ireland | 15 min | Keyless | [Met Éireann (CC BY 4.0)](https://www.met.ie/about-us/specialised-services/open-data) |
| Disaster damage mapping (Copernicus) | Worldwide | 30 min | Keyless | [Copernicus Emergency Management Service](https://rapidmapping.emergency.copernicus.eu/) |
| NSW bush fires | New South Wales, Australia | 15 min | Keyless | [NSW Rural Fire Service (CC BY 4.0)](https://www.rfs.nsw.gov.au/news-and-media/stay-up-to-date/feeds) |
| Avalanche danger | Switzerland and US mountain ranges | 1 hour | Keyless | [WSL Institute for Snow and Avalanche Research SLF (CC BY 4.0)](https://www.slf.ch/en/services-and-products/slf-data-service/), [Avalanche.org](https://avalanche.org/) |
| US drought | United States | 1 day | Keyless | [US Drought Monitor (NDMC, USDA, NOAA)](https://droughtmonitor.unl.edu/) |
| Japan earthquakes | Japan | 2 min | Keyless | [P2PQuake (JMA data)](https://www.p2pquake.net/develop/json_api_v2/) |
| New Zealand earthquakes | New Zealand | 5 min | Keyless | [GeoNet (CC BY 3.0 NZ)](https://api.geonet.org.nz/) |
| New Zealand volcano alerts | New Zealand | 1 hour | Keyless | [GeoNet (CC BY 3.0 NZ)](https://www.geonet.org.nz/volcano) |
| Smoke plumes | North America | 5 min | Opt-in: set HMS_SMOKE_ENABLED=1 in .env | [Smoke plumes](https://www.ospo.noaa.gov/products/land/hms.html) |
| Global volcano catalog | Worldwide | 1 day | Keyless | [Smithsonian Global Volcanism Program (CC0)](https://doi.org/10.5479/si.GVP.VOTW5-2026.5.4) |
| Historical landslides | Worldwide, reports since 2007 | 7 days | Keyless | [NASA Global Landslide Catalog and Landslide Reporter (COOLR)](https://landslides.nasa.gov), [Kirschbaum et al. (2010)](https://doi.org/10.1007/s11069-009-9401-4), [Stanley & Kirschbaum (2016)](https://doi.org/10.1016/j.geomorph.2015.03.016) |
| Historical tsunami origins | Worldwide, since 1900 | 1 day | Keyless | [NOAA NCEI Global Historical Tsunami Database](https://www.ngdc.noaa.gov/hazel/view/hazards/tsunami/event-data) |
| Flood water · satellite observations | Global where available | Map tiles | Keyless | [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/access-basics/) |
| Tectonic plate boundaries | Worldwide | 7 days | Keyless | [Peter Bird, Hugo Ahlenius and csterling (ODC-By)](https://github.com/fraxen/tectonicplates) |
| India regional earthquake reports | India and nearby regions | 1 day | Keyless | [National Center for Seismology](https://seismo.gov.in/MIS/riseq/earthquake/recent_earthquake) |
| NOAA river gauges and forecasts | United States, near the map view | 30 min | Keyless | [NOAA National Water Prediction Service](https://api.water.noaa.gov/nwps/v1/docs/) |
| EarthScope seismic stations | Global IU and II networks | 1 day | Keyless | [EarthScope FDSN](https://service.iris.edu/) |
| Canada active fires | Canada | 30 min | Keyless | [Canadian Wildland Fire Information System (Open Government Licence - Canada)](https://cwfis.cfs.nrcan.gc.ca/datamart), [Esri Canada copy](https://www.arcgis.com/home/item.html?id=05e3093da99b4d36badd53538b388d9b) |

</details>

<details>
<summary><b>Weather</b> · 23 layers</summary>

| Layer | Where | Renewed | Access | Source |
|---|---|---|---|---|
| Current weather | Worldwide point estimates | 15 min | Free for eligible noncommercial use | [Open-Meteo](https://open-meteo.com/en/docs) |
| Air quality | Worldwide point estimates | 15 min | Free for eligible noncommercial use | [Open-Meteo CAMS](https://open-meteo.com/en/docs/air-quality-api), [EEA AQI](https://airindex.eea.europa.eu/AQI/) |
| NOAA GFS wind | Regional vectors, worldwide | 30 min | Free for eligible noncommercial use | [NOAA GFS wind](https://www.ncei.noaa.gov/products/weather-climate-models/global-forecast), [Open-Meteo](https://open-meteo.com/en/docs) |
| ECMWF IFS wind | Regional vectors, worldwide | 30 min | Free for eligible noncommercial use | [ECMWF IFS wind](https://www.ecmwf.int/en/forecasts/datasets/open-data), [Open-Meteo](https://open-meteo.com/en/docs) |
| Rain radar | Contiguous US | Map tiles | Keyless | [NOAA nowCOAST](https://nowcoast.noaa.gov/) |
| Lightning density | Americas and Pacific | Map tiles | Keyless | [NOAA nowCOAST](https://nowcoast.noaa.gov/) |
| Clouds (moving) | Whole world, every 10 minutes | Map tiles | Keyless | [NOAA nowCOAST](https://nowcoast.noaa.gov/), [NASA GIBS](https://www.earthdata.nasa.gov/gibs), [EUMETSAT](https://view.eumetsat.int/) |
| Aurora forecast | Global polar regions | 5 min | Keyless | [NOAA SWPC](https://www.swpc.noaa.gov/products/aurora-30-minute-forecast) |
| Airport weather reports | Worldwide stations near the map center | 10 min | Keyless | [NOAA Aviation Weather Center](https://aviationweather.gov/data/api/) |
| Weather balloons | Wherever volunteers receive them | 1 min | Keyless | [SondeHub](https://sondehub.org/) |
| Radiation readings | Worldwide where volunteers measure | 30 min | Keyless | [Safecast (CC0)](https://safecast.org/data/) |
| Air quality sensors | Worldwide, densest in Europe | 5 min | Keyless | [Sensor.Community (ODbL)](https://sensor.community/) |
| Tide gauges | US coasts and Great Lakes, near the map center | 10 min | Keyless | [NOAA Tides & Currents](https://tidesandcurrents.noaa.gov/) |
| PurpleAir sensors | Worldwide, near the map center | 5 min | Free key: add PURPLEAIR_API_KEY to .env | [PurpleAir](https://develop.purpleair.com/) |
| German river levels | Germany's federal waterways | 15 min | Keyless | [WSV Pegelonline](https://www.pegelonline.wsv.de/) |
| Rain radar (worldwide) | About 100 countries with weather radar | Map tiles | Keyless | [RainViewer](https://www.rainviewer.com/api.html) |
| Weather stations (Meteostat) | Around the map center | 1 day | Keyless | [Meteostat (CC BY 4.0)](https://meteostat.net/) |
| Historical weather stations | Worldwide, near map center | 1 day | Keyless | [NOAA NCEI GHCN Daily](https://www.ncei.noaa.gov/pub/data/ghcn/daily/) |
| Atmospheric CO₂ · Mauna Loa | Mauna Loa, Hawaii | 1 day | Keyless | [NOAA Global Monitoring Laboratory](https://gml.noaa.gov/ccgg/trends/data.html) |
| Volcanic sulfur dioxide | Global where available | Map tiles | Keyless | [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/access-basics/) |
| Lightning flashes from orbit | GOES-East and GOES-West coverage | 3 min | Keyless | [NOAA GOES open archive](https://registry.opendata.aws/noaa-goes/) |
| Canada air quality health index | Canada | 20 min | Keyless | [Environment and Climate Change Canada](https://api.weather.gc.ca/collections/aqhi-observations-realtime?f=html) |
| TEMPO nitrogen dioxide column | Global where available | Map tiles | Keyless | [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/access-basics/) |

</details>

<details>
<summary><b>Oceans &amp; nature</b> · 44 layers</summary>

| Layer | Where | Renewed | Access | Source |
|---|---|---|---|---|
| Buoy observations | US and partner reporting waters | 15 min | Keyless | [NOAA NDBC](https://www.ndbc.noaa.gov/) |
| Heritage shipwrecks | European waters | 1 day | Keyless | [EMODnet](https://emodnet.ec.europa.eu/en/human-activities) |
| Recent wildlife sightings | Worldwide community coverage | 10 min | Keyless | [iNaturalist](https://www.inaturalist.org/pages/api+reference) |
| Internet radio stations | Worldwide directory | 1 hour | Keyless | [Radio Browser](https://www.radio-browser.info/) |
| Buoys and beacons | Worldwide where mapped | 1 day | Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Ocean floor (GEBCO) | World oceans | Map tiles | Keyless | [GEBCO Compilation Group, GEBCO Grid (public domain)](https://www.gebco.net/) |
| US ship traffic (NOAA AIS) | US coasts and Great Lakes | Map tiles | Keyless | [NOAA Office for Coastal Management, MarineCadastre (CC0)](https://hub.marinecadastre.gov/pages/vesseltraffic), [AccessAIS](https://coast.noaa.gov/accessais/) |
| Wikidata shipwrecks | Global, uneven | 1 day | Keyless | [Wikidata](https://www.wikidata.org/wiki/Q852190), [Wikimedia Commons](https://commons.wikimedia.org/) |
| Wikimedia ship photos | Worldwide, near the map center | 1 day | Keyless | [Wikimedia Commons (per-image licences)](https://commons.wikimedia.org/wiki/Category:Ships) |
| Salish Sea wildlife | Salish Sea | 30 min | Keyless | [Acartia](https://acartia.io/) |
| Baltic AIS vessels | Fintraffic receiver coverage | 2 min | Keyless | [Fintraffic / Finnish Transport Infrastructure Agency](https://www.digitraffic.fi/en/marine-traffic/) |
| River gage heights | United States, regional view | 15 min | Keyless | [USGS Water Data API](https://api.waterdata.usgs.gov/docs/ogcapi) |
| Norway AIS vessels | Norwegian coast | 2 min | Keyless | [Norwegian Coastal Administration (NLOD)](https://kystdatahuset.no/) |
| Fishing activity | Worldwide oceans | 5 min | Free key: add GFW_API_TOKEN to .env | [Global Fishing Watch](https://globalfishingwatch.org/our-apis/) |
| Bird sightings | Worldwide, near the map center | 5 min | Free key: add EBIRD_API_KEY to .env | [eBird](https://documenter.getpostman.com/view/664302/S1ENwy59) |
| Argo floats | World ocean | 6 hours | Keyless | [Argo GDAC (Ifremer)](https://argo.ucsd.edu/data/) |
| Coral bleaching alerts | Tropical seas | Map tiles | Keyless | [NOAA Coral Reef Watch](https://coralreefwatch.noaa.gov/product/5km/) |
| Waves and currents | World ocean, near the map center | 1 hour | Keyless | [Open-Meteo Marine (CC BY 4.0, non-commercial)](https://open-meteo.com/en/docs/marine-weather-api) |
| Ocean gliders | Mostly US waters | 1 hour | Keyless | [US IOOS Glider DAC](https://gliders.ioos.us/) |
| Marine species sightings | World ocean | 6 hours | Keyless | [OBIS](https://obis.org/) |
| World ports | Worldwide | 7 days | Keyless | [NGA World Port Index (Pub. 150)](https://msi.nga.mil/Publications/WPI) |
| Antarctic icebergs | Southern Ocean | 1 day | Keyless | [US National Ice Center](https://usicecenter.gov/Products/AntarcIcebergs) |
| Meteorite landings | Worldwide | 30 days | Keyless | [The Meteoritical Society via NASA](https://data.nasa.gov/dataset/meteorite-landings), [Meteoritical Bulletin Database](https://www.lpi.usra.edu/meteor/) |
| Bird song detections | Worldwide | 30 min | No published terms; personal use | [BirdWeather (no published terms)](https://app.birdweather.com/) |
| Whale-listening buoys | North American coasts | 30 min | Keyless | [WHOI Robots4Whales](https://robots4whales.whoi.edu/), [MARACOOS ERDDAP (CC0)](https://erddap.maracoos.org/erddap/) |
| Hydrothermal vents | World ocean floor | 30 days | Free for personal, non-commercial use | [InterRidge Vents Database 3.4 (Beaulieu and Szafrański 2020)](https://doi.org/10.1594/PANGAEA.917894), [InterRidge vent fields](https://vents-data.interridge.org/) |
| Global sea-level gauges | International tide gauge network | 1 day | Keyless | [University of Hawaii Sea Level Center and NOAA](https://uhslc.soest.hawaii.edu/datainfo/) |
| Biodiversity records (GBIF) | Worldwide, near map center | 6 hours | Keyless | [Global Biodiversity Information Facility](https://techdocs.gbif.org/en/openapi/v1/occurrence) |
| Surface water · Landsat and Sentinel-2 | Global where available | Map tiles | Keyless | [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/access-basics/) |
| Daily sea ice concentration | Global where available | Map tiles | Keyless | [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/access-basics/) |
| Daily sea surface temperature | Global where available | Map tiles | Keyless | [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/access-basics/) |
| Major rivers and lakes | Worldwide | 7 days | Keyless | [Natural Earth (public domain)](https://www.naturalearthdata.com/about/terms-of-use/) |
| Tree cover loss · 2001–2024 | Worldwide | Map tiles | Keyless | [Hansen/UMD/Google/USGS/NASA](https://storage.googleapis.com/earthenginepartners-hansen/GFC-2024-v1.12/download.html), [Global Forest Watch tiles](https://tiles.globalforestwatch.org/) |
| Shipping traffic density | World oceans | Map tiles | Keyless | [World Bank / IMF Global Shipping Traffic Density (CC BY 4.0)](https://datacatalog.worldbank.org/search/dataset/0037580/Global-Shipping-Traffic-Density) |
| Danish AIS replay archive | Denmark historical ship tracks | 1 day | Keyless | [Danish AIS replay archive](https://www.soefartsstyrelsen.dk/sikkerhed-til-soes/sejladsinformation/ais-data) |
| BirdCast live migration | United States | 1 day | Keyless | [BirdCast live migration maps](https://birdcast.org/migration-tools/live-migration-maps/) |
| Finnish port arrivals and departures | Finland | 1 day | Keyless | [Fintraffic Digitraffic](https://www.digitraffic.fi/en/marine-traffic/) |
| Canada river gauge observations | Canada, near the map view | 2 hours | Keyless | [Environment and Climate Change Canada](https://wateroffice.ec.gc.ca/mainmenu/real_time_data_index_e.html) |
| Water quality sample sites | United States, near the map view | 1 day | Keyless | [EPA and USGS Water Quality Portal](https://waterqualitydata.epa.gov/webservices_documentation/) |
| NOAA surface ocean drifters | Global ocean, near the map view | 1 hour | Keyless | [NOAA Global Drifter Program / Scripps](https://erddap.ldl.ucsd.edu/erddap/tabledap/GDP_GtsDrifterData.html) |
| Aquatic invasive species · zebra mussel | USGS reports, near the map view | 1 day | Keyless | [USGS Nonindigenous Aquatic Species database](https://nas.er.usgs.gov/api/documentation.aspx) |
| Maritime boundaries and zones | Worldwide seas | Map tiles | Keyless | [Marine Regions / VLIZ (CC BY)](https://www.marineregions.org/disclaimer.php) |
| Hawaiʻi coastal current radar | Main Hawaiian Islands | Map tiles | Keyless | [PacIOOS / IOOS](https://www.pacioos.hawaii.edu/metadata/hfradar_ushi_1km.html) |
| PAD-US designated forest lands | US Forest Service coverage | Map tiles | Keyless | [USDA Forest Service / USGS PAD-US](https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_PADUS_01/MapServer) |

</details>

<details>
<summary><b>Cameras</b> · 41 layers</summary>

| Layer | Where | Renewed | Access | Source |
|---|---|---|---|---|
| Singapore road cameras | Singapore | 2 min | Keyless | [LTA / Data.gov.sg](https://guide.data.gov.sg/developer-guide/api-overview) |
| River cameras | United States | 15 min | Keyless | [USGS NIMS](https://api.waterdata.usgs.gov/docs/nims/) |
| London road cameras | Greater London | 5 min | Keyless | [Powered by TfL Open Data](https://tfl.gov.uk/info-for/open-data-users/) |
| Washington highway cameras | Washington State, US | 10 min | Keyless | [WSDOT](https://wsdot.com/travel/real-time/cameras) |
| Spain road cameras | Spain (not Catalonia or the Basque Country) | 1 hour | Keyless | [DGT · National Access Point (CC BY 4.0)](https://nap.dgt.es/) |
| Finland road weather cameras | Finland | 10 min | Keyless | [Fintraffic Digitraffic](https://www.digitraffic.fi/en/road-traffic/) |
| New South Wales road cameras | New South Wales, Australia | 5 min | Keyless | [Transport for NSW](https://opendata.transport.nsw.gov.au/dataset/live-traffic-cameras) |
| Hong Kong traffic snapshots | Hong Kong | 5 min | Keyless | [Hong Kong Transport Department](https://data.gov.hk/en-data/dataset/hk-td-tis_2-traffic-snapshot-images) |
| DriveBC highway cameras | British Columbia | 10 min | Keyless | [DriveBC / Government of British Columbia](https://www.drivebc.ca/) |
| Calgary road cameras | Calgary, Canada | 10 min | Keyless | [Open Calgary](https://data.calgary.ca/Transportation-Transit/Traffic-Cameras/k7p9-kppz) |
| Norway road cameras (some live video) | Norway | 10 min | Keyless | [Norwegian Public Roads Administration](https://www.vegvesen.no/trafikk) |
| Toronto road cameras | Toronto, Canada | 10 min | Keyless | [City of Toronto](https://open.toronto.ca/dataset/traffic-cameras/) |
| Delaware road cameras (live video) | Delaware, US | 10 min | Keyless | [DelDOT](https://m.deldot.gov/DataFeeds/GetDataFeeds) |
| Mapped ALPR cameras | Where mapped in OpenStreetMap | 1 day | Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright), [DeFlock](https://deflock.me/) |
| Austin traffic cameras | Austin, Texas | 10 min | Keyless | [City of Austin Open Data](https://data.austintexas.gov/Transportation-and-Mobility/Traffic-Cameras/b4k4-adkb) |
| Caltrans highway cameras (live video) | California, United States | 15 min | Keyless | [Caltrans CWWP2](https://cwwp2.dot.ca.gov/documentation/cctv/cctv.htm) |
| Oregon and Tokyo cameras | Oregon (US) and Tokyo rivers | 1 day | Keyless | [ODOT TripCheck](https://www.tripcheck.com/), [Tokyo Metropolitan Government (CC BY 4.0)](https://catalog.data.metro.tokyo.lg.jp/dataset/t000014d0000000028) |
| King County road cameras | King County, Washington | 10 min | Keyless | [King County Road Services](https://www5.kingcounty.gov/sdc/?Layer=trafficcamera_point) |
| Estonia road weather cameras | Estonia | 10 min | Registered key (TARKTEE_API_KEY) | [Transpordiamet DATEX II](https://tarktee.transpordiamet.ee/assets/datex/DATEX_II_Estonian_profile_Tark_Tee.pdf) |
| Houston TranStar cameras | Greater Houston | 10 min | Operator permission required | [Houston TranStar terms](https://traffic.houstontranstar.org/disclaimer.aspx) |
| Maryland road cameras (live video) | Maryland, US | 10 min | Keyless | [Maryland CHART](https://chart.maryland.gov/) |
| 511 Wisconsin cameras (live video) | Wisconsin, US | 5 min | Free key: add WI511_API_KEY to .env | [511 Wisconsin cameras (live video)](https://511wi.gov/developers/doc) |
| 511 Georgia cameras (live video) | Georgia, US | 5 min | Free key: add GA511_API_KEY to .env | [511 Georgia cameras (live video)](https://511ga.org/developers/doc) |
| 511 Louisiana cameras (live video) | Louisiana, US | 5 min | Free key: add LA511_API_KEY to .env | [511 Louisiana cameras (live video)](https://511la.org/developers/doc) |
| Ontario 511 cameras (live video) | Ontario, Canada | 5 min | Free key: add ON511_API_KEY to .env | [Ontario 511 cameras (live video)](https://511on.ca/developers/doc) |
| Wildfire cameras (California) | California and Nevada | 10 min | Keyless | [ALERTCalifornia, UC San Diego](https://alertcalifornia.org/) |
| Volcano cameras | Alaska, Hawaii, Cascades and more | 15 min | Keyless | [USGS Volcano Hazards Program](https://volcview.wr.usgs.gov/ashcam-gui/) |
| YouTube live streams | Worldwide, near the map center | 5 min | Free key: add YOUTUBE_API_KEY to .env | [YouTube Data API](https://developers.google.com/youtube/v3/docs/search/list) |
| National park webcams | US national parks | 5 min | Free key: add NPS_API_KEY to .env | [National Park Service API](https://www.nps.gov/subjects/developer/api-documentation.htm) |
| Windy webcams | Worldwide, near the map center | 5 min | Free key: add WINDY_API_KEY to .env | [Windy Webcams API](https://api.windy.com/webcams) |
| Texas highway cameras | Texas, statewide | 1 hour | Keyless | [Texas Department of Transportation](https://its.txdot.gov/) |
| Catalonia road cameras | Catalonia, Spain | 1 day | Keyless | [Generalitat de Catalunya (open data)](https://www.gencat.cat/transit/opendata/) |
| Iceland road cameras | Iceland | 1 day | Keyless | [Vegagerðin](https://www.vegagerdin.is/) |
| New Zealand highway cameras | New Zealand | 1 hour | Keyless | [NZ Transport Agency Waka Kotahi](https://www.journeys.nzta.govt.nz/traffic-cameras) |
| Photos nearby | Worldwide, near the map center | 1 day | Keyless | [Wikimedia Commons](https://commons.wikimedia.org/) |
| Observatory sky cameras | Hawaii and Japan | 1 day | Keyless | [Subaru · Maunakea night sky](https://subarutelescope.org/en/about/instrument/live_stream/index.html), [NAOJ observatory camera directory](https://www.nao.ac.jp/en/livecam/) |
| Antarctic research station cameras | Antarctica and Macquarie Island | 15 min | Keyless | [Casey research station](https://www.antarctica.gov.au/antarctic-operations/webcams/casey/), [Davis research station](https://www.antarctica.gov.au/antarctic-operations/webcams/davis/), [Mawson research station](https://www.antarctica.gov.au/antarctic-operations/webcams/mawson/), [Macquarie Island station](https://www.antarctica.gov.au/antarctic-operations/webcams/macquarie-island/) |
| Yellowstone and Yosemite webcams | United States national parks | 1 day | Keyless | [Old Faithful and Upper Geyser Basin](https://www.nps.gov/media/webcam/view.htm?id=CE843A37-74A2-4408-9176-26A8DCC97294), [Yosemite webcam collection](https://www.nps.gov/yose/learn/photosmultimedia/webcams.htm) |
| Wildlife and aquarium cameras | Africa and North America | 1 day | Keyless | [Cornell Lab Bird Cams](https://www.allaboutbirds.org/cams/), [Africam wildlife cameras](https://explore.org/livecams/africam), [Monterey Bay Aquarium Kelp Forest](https://www.montereybayaquarium.org/cams-videos/live-cams/kelp-forest-cam) |
| Rotterdam and Kiel harbor cameras | Netherlands and Germany | 1 day | Keyless | [Port of Rotterdam webcams](https://www.portofrotterdam.com/en/experience-online/webcams), [Port of Kiel webcams](https://www.portofkiel.com/webcam.html) |
| GeoNet volcano cameras | New Zealand | 15 min | Keyless | [GeoNet (CC BY 3.0 NZ)](https://www.geonet.org.nz/data/types/camera) |

</details>

<details>
<summary><b>Street-level imagery</b> · 2 layers</summary>

| Layer | Where | Renewed | Access | Source |
|---|---|---|---|---|
| KartaView street photos | Contributor coverage worldwide | 20 min | Keyless | [KartaView](https://kartaview.org/terms) |
| Panoramax street photos | Federated coverage | 20 min | Keyless | [Panoramax](https://panoramax.fr/) |

</details>

<details>
<summary><b>Live radio &amp; streams</b> · 5 layers</summary>

| Layer | Where | Renewed | Access | Source |
|---|---|---|---|---|
| Live radio | About 20,000 stations worldwide | 12 hours | Keyless | [Radio Browser](https://www.radio-browser.info/) |
| Deep-sea expedition livestreams | NOAA, Nautilus and Schmidt expedition programs | 1 day | Keyless | [NOAA Ocean Exploration · live dives](https://oceanexplorer.noaa.gov/livestreams/), [Nautilus Live · expedition cameras](https://nautiluslive.org/), [Schmidt Ocean Institute · Falkor (too)](https://schmidtocean.org/technology/live-from-rv-falkor/) |
| Live underwater audio | Ocean Networks Canada and Monterey Bay | 1 day | Keyless | [Saanich Inlet hydrophone](https://www.oceannetworks.ca/multimedia/live-audio/), [Monterey Bay underwater sound](https://www.mbari.org/project/soundscape-listening-room/) |
| NASA and ESA live broadcasts | Space mission and launch coverage | 1 day | Keyless | [NASA+ · space mission coverage](https://www.nasa.gov/ways-to-watch/), [ESA Web TV](https://www.esa.int/ESA_Multimedia/ESA_Web_TV) |
| India live darshan | Indian Ministry of Tourism directory | 1 day | Keyless | [Tirumala Tirupati live darshan](https://utsav.gov.in/view-darshan/tirumala-tirupati-4), [Srikalahasti live darshan](https://utsav.gov.in/public/view-darshan/srikalahasti-temple), [Dwaraka Tirumala live darshan](https://utsav.gov.in/view-darshan/dwaraka-tirumala-temple-1) |

</details>

<details>
<summary><b>News</b> · 11 layers</summary>

| Layer | Where | Renewed | Access | Source |
|---|---|---|---|---|
| GDELT mapped news | Global media coverage | 15 min | Keyless | [GDELT](https://www.gdeltproject.org/data.html) |
| Local headlines | Locality search worldwide | 10 min | Keyless | [Google News](https://news.google.com/), [Photon](https://photon.komoot.io/) |
| Conflict events | Global media coverage | 15 min | Keyless | [GDELT](https://www.gdeltproject.org/data.html) |
| Liveuamap conflict events | Worldwide, last 24 hours | 5 min | Paid key: add LIVEUAMAP_API_KEY to .env | [Liveuamap](https://liveuamap.com/) |
| World News API | Worldwide, near the map center | 5 min | Free key: add WORLDNEWSAPI_KEY to .env | [World News API](https://worldnewsapi.com/docs/) |
| GhostMaps: Common Intelligence Picture | Regions S2 Underground covers | 1 min | CC BY-NC-SA 4.0 · non-commercial use only | [S2 Underground GhostMaps](https://github.com/s2underground/GhostMaps), [Licence: CC BY-NC-SA 4.0 (non-commercial)](https://creativecommons.org/licenses/by-nc-sa/4.0/) |
| GhostMaps: Intelligence picture, last 30 days | Regions S2 Underground covers | 1 min | CC BY-NC-SA 4.0 · non-commercial use only | [S2 Underground GhostMaps](https://github.com/s2underground/GhostMaps), [Licence: CC BY-NC-SA 4.0 (non-commercial)](https://creativecommons.org/licenses/by-nc-sa/4.0/) |
| GhostMaps: Border crisis map | Regions S2 Underground covers | 1 min | CC BY-NC-SA 4.0 · non-commercial use only | [S2 Underground GhostMaps](https://github.com/s2underground/GhostMaps), [Licence: CC BY-NC-SA 4.0 (non-commercial)](https://creativecommons.org/licenses/by-nc-sa/4.0/) |
| GhostMaps: Iran intelligence picture | Regions S2 Underground covers | 1 min | CC BY-NC-SA 4.0 · non-commercial use only | [S2 Underground GhostMaps](https://github.com/s2underground/GhostMaps), [Licence: CC BY-NC-SA 4.0 (non-commercial)](https://creativecommons.org/licenses/by-nc-sa/4.0/) |
| GhostMaps: Iran kinetic events | Regions S2 Underground covers | 1 min | CC BY-NC-SA 4.0 · non-commercial use only | [S2 Underground GhostMaps](https://github.com/s2underground/GhostMaps), [Licence: CC BY-NC-SA 4.0 (non-commercial)](https://creativecommons.org/licenses/by-nc-sa/4.0/) |
| GhostMaps: Yemen front line | Regions S2 Underground covers | 1 min | CC BY-NC-SA 4.0 · non-commercial use only | [S2 Underground GhostMaps](https://github.com/s2underground/GhostMaps), [Licence: CC BY-NC-SA 4.0 (non-commercial)](https://creativecommons.org/licenses/by-nc-sa/4.0/) |

</details>

<details>
<summary><b>Society</b> · 8 layers</summary>

| Layer | Where | Renewed | Access | Source |
|---|---|---|---|---|
| Overture places | Worldwide, near the map center | 7 days | Keyless | [Overture Maps Foundation (CDLA Permissive 2.0, ODbL)](https://docs.overturemaps.org/) |
| Street crime | England, Wales and Northern Ireland, near the map center | 1 day | Keyless | [data.police.uk (OGL)](https://data.police.uk/docs/) |
| Wikipedia nearby | Worldwide, near the map center | 1 day | Keyless | [Wikipedia (CC BY-SA)](https://www.mediawiki.org/wiki/API:Geosearch) |
| Ancient places | The Greek and Roman world, near the map center | 7 days | Keyless | [Pleiades (CC BY 3.0)](https://pleiades.stoa.org/) |
| World languages | Worldwide | 30 days | Keyless | [Glottolog (CC BY 4.0)](https://glottolog.org/) |
| Night sky darkness | Worldwide | 30 days | Keyless | [Globe at Night (NOIRLab, CC BY 4.0)](https://globeatnight.org/) |
| Food insecurity (IPC) | Countries FEWS NET covers | 1 day | Free for personal, non-commercial use | [Famine Early Warning Systems Network (FEWS NET)](https://fews.net/) |
| Population by country | Countries and territories the World Bank counts | 1 day | Keyless | [World Bank, World Development Indicators (CC BY 4.0)](https://data.worldbank.org/indicator/SP.POP.TOTL), [Natural Earth (public domain)](https://www.naturalearthdata.com/) |

</details>

<details>
<summary><b>Infrastructure</b> · 23 layers</summary>

| Layer | Where | Renewed | Access | Source |
|---|---|---|---|---|
| Datacenters | Global, uneven | 1 day | Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Dams | Global, uneven | 1 day | Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright), [Wikidata (CC0)](https://www.wikidata.org/) |
| Submarine cables | Global | 1 day | Keyless · CC BY-NC-SA 3.0 | [TeleGeography](https://www.submarinecablemap.com/) |
| Mapped installations | Worldwide where mapped | 1 day | Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Internet outages | Global, by country | 10 min | Keyless | [IODA, Georgia Tech](https://ioda.inetintel.cc.gatech.edu/) |
| GB grid carbon intensity | Great Britain | 30 min | Keyless | [Carbon Intensity API (NESO)](https://carbonintensity.org.uk/) |
| Texas grid demand | Texas | 5 min | Keyless | [ERCOT](https://www.ercot.com/gridmktinfo/dashboards) |
| US grid demand | United States | 1 hour | Keyless (shared DEMO_KEY; add EIA_API_KEY for more) | [US EIA Grid Monitor](https://www.eia.gov/opendata/) |
| Internet probes | Global | 6 hours | Keyless | [RIPE NCC](https://atlas.ripe.net/) |
| EV chargers | Worldwide, near the map center | 5 min | Free key: add OPENCHARGEMAP_API_KEY to .env | [Open Charge Map](https://openchargemap.org/site/develop/api) |
| Cell towers | Worldwide, near the map center | 5 min | Free key: add OPENCELLID_API_KEY to .env | [OpenCelliD](https://opencellid.org/) |
| France fuel prices | France | 30 min | Keyless | [Ministère de l'Économie (Licence Ouverte)](https://www.prix-carburants.gouv.fr/rubrique/opendata/) |
| Power plants | Worldwide | 30 days | Keyless | [WRI Global Power Plant Database (CC BY 4.0)](https://datasets.wri.org/dataset/globalpowerplantdatabase) |
| European power mix | 38 European countries | 1 min | Keyless | [Energy-Charts, Fraunhofer ISE (CC BY 4.0)](https://api.energy-charts.info/) |
| Wind turbines (US) | United States, near the map center | 7 days | Keyless | [US Wind Turbine Database (USGS, LBNL, ACP)](https://energy.usgs.gov/uswtdb/) |
| Amateur radio signals | Worldwide | 10 min | Keyless | [PSKReporter](https://pskreporter.info/) |
| Tor relays | Worldwide | 6 hours | Keyless | [Tor Project Onionoo (CC0)](https://metrics.torproject.org/onionoo.html) |
| Internet route collectors | Worldwide | 1 hour | Keyless | [RIPE NCC RIS via RIPEstat](https://stat.ripe.net/docs/data_api) |
| Internet censorship tests | Worldwide | 6 hours | Free for personal, non-commercial use | [OONI, Open Observatory of Network Interference (CC BY-NC-SA 4.0)](https://ooni.org/data/) |
| Power transmission lines and substations | Worldwide, near map center | 1 day | Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Pipelines | Worldwide where mapped, near the view | 1 day | Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright), [Open Infrastructure Map](https://openinframap.org/) |
| Telecom and buried power cables | Worldwide where mapped, near the view | 1 day | Keyless | [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright), [Open Infrastructure Map](https://openinframap.org/) |
| Global electricity generation history | Worldwide at country capitals | 1 day | Keyless | [Ember (CC BY 4.0)](https://ember-energy.org/data/yearly-electricity-data/) |

</details>

<details>
<summary><b>Maps &amp; imagery</b> · 24 layers</summary>

| Layer | Where | Renewed | Access | Source |
|---|---|---|---|---|
| Nautical marks | Worldwide where mapped | Map tiles | Keyless | [Sea marks © OpenSeaMap contributors (CC BY-SA 2.0)](https://www.openseamap.org/), [Data © OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Ski pistes | Worldwide where mapped | Map tiles | Keyless | [Ski pistes © www.opensnowmap.org (CC BY-SA)](https://www.opensnowmap.org/), [Data © OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| NASA daily true-color imagery | Global with cloud and acquisition gaps | Map tiles | Keyless | [NASA GIBS](https://www.earthdata.nasa.gov/data/projects/gibs) |
| Population density | Worldwide, 100 m | Map tiles | Keyless | [WorldPop (CC BY 4.0)](https://www.worldpop.org/) |
| Land cover | Worldwide land, 10 m | Map tiles | Keyless | [ESA WorldCover 2021 (CC BY 4.0)](https://esa-worldcover.org/), [AWS Open Data](https://registry.opendata.aws/esa-worldcover-vito/) |
| Esri World Imagery | Global, detail varies | Built in | Built in: basemap | [Esri World Imagery](https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer) |
| Sentinel-2 scenes | Nearby scene footprints worldwide | 30 min | Keyless | [Element 84 Earth Search](https://earth-search.aws.element84.com/v1) |
| Re:Earth Terrain | Global | Built in | Built in: terrain choice | [Re:Earth Terrain](https://terrain.reearth.land/) |
| Africa surface water | Africa | Map tiles | Keyless | [Digital Earth Africa](https://www.digitalearthafrica.org/platform-resources/services) |
| Africa cropland | Africa | Map tiles | Keyless | [Digital Earth Africa](https://www.digitalearthafrica.org/platform-resources/services) |
| Roman Empire map | The Roman world | Map tiles | Keyless | [Digital Atlas of the Roman Empire (CC BY 4.0, Johan Åhlfeldt)](https://imperium.ahlfeldt.se/) |
| Earth at night · city lights | Global where available | Map tiles | Keyless | [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/access-basics/) |
| Nighttime satellite radiance | Global where available | Map tiles | Keyless | [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/access-basics/) |
| Built-up areas · Landsat | Global where available | Map tiles | Keyless | [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/access-basics/) |
| Hiking routes | Worldwide where signposted | Map tiles | Keyless | [Waymarked Trails (CC BY-SA 3.0)](https://waymarkedtrails.org/), [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Cycling routes | Worldwide where signposted | Map tiles | Keyless | [Waymarked Trails (CC BY-SA 3.0)](https://waymarkedtrails.org/), [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Mountain bike routes | Worldwide where signposted | Map tiles | Keyless | [Waymarked Trails (CC BY-SA 3.0)](https://waymarkedtrails.org/), [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Horse riding routes | Worldwide where signposted | Map tiles | Keyless | [Waymarked Trails (CC BY-SA 3.0)](https://waymarkedtrails.org/), [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Inline skating routes | Worldwide where signposted | Map tiles | Keyless | [Waymarked Trails (CC BY-SA 3.0)](https://waymarkedtrails.org/), [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Winter sport routes | Worldwide where signposted | Map tiles | Keyless | [Waymarked Trails (CC BY-SA 3.0)](https://waymarkedtrails.org/), [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Cycling map | Worldwide | Map tiles | Keyless | [CyclOSM (CC BY-SA 2.0)](https://www.cyclosm.org/), [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Topographic map | Worldwide | Map tiles | Keyless | [OpenTopoMap (CC BY-SA 3.0)](https://opentopomap.org/), [SRTM elevation](https://www2.jpl.nasa.gov/srtm/), [OpenStreetMap contributors (ODbL)](https://www.openstreetmap.org/copyright) |
| Official state and district borders | Worldwide | 7 days | Keyless | [geoBoundaries (CC BY 4.0 / ODbL)](https://www.geoboundaries.org/) |
| British bedrock geology | Great Britain | Map tiles | Keyless | [Contains BGS materials © UKRI (Open Government Licence)](https://www.bgs.ac.uk/technologies/web-map-services-wms/web-map-services-geology-625k/) |

</details>

<details>
<summary><b>Data Library</b> · 89 layers</summary>

| Layer | Where | Renewed | Access | Source |
|---|---|---|---|---|
| Alaska photos from the air and space | US | Map tiles | US public domain | [USGS The National Map: imagery](https://www.usgs.gov/programs/national-geospatial-program/national-map), [Provider terms](https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits) |
| Arizona aerial photos (2023) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by the Arizona Geographic Information Council; from far away: USGS The National Map](https://azgeo.az.gov/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Arkansas aerial photos (2023) | US | Map tiles | CC BY 4.0 | [Arkansas GIS Office](https://gis.arkansas.gov/), [Provider terms](https://creativecommons.org/licenses/by/4.0/) |
| Bavaria aerial photos | DE | Map tiles | CC BY 4.0 | [© Bayerische Vermessungsverwaltung](https://geodaten.bayern.de/opengeodata/), [Provider terms](https://creativecommons.org/licenses/by/4.0/) |
| Bismarck and Mandan aerial photos (2023) | US | Map tiles | No limits on use stated by North Dakota | [North Dakota GIS Hub; flown by 95West Aerial Mapping](https://www.gis.nd.gov/), [Provider terms](https://ndgishub.nd.gov/arcgis/rest/services/Imagery/AerialImage_BisMan_2023/ImageServer) |
| Connecticut aerial photos (2023) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by CT ECO, University of Connecticut; from far away: USGS The National Map](https://cteco.uconn.edu/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Dakota County aerial photos (2019) | US | Map tiles | Any use that is not commercial | [© Nearmap US, provided by Dakota County, Minnesota](https://www.co.dakota.mn.us/), [Provider terms](https://gisimg.co.dakota.mn.us/arcgis/rest/services/AerialPhotography/2019AirPhotoLeafOn3Inch_Fall/ImageServer) |
| Delaware aerial photos (2024) | US | Map tiles | No limits on use stated by the State of Delaware | [State of Delaware FirstMap](https://firstmap.delaware.gov/), [Provider terms](https://imagery.firstmap.delaware.gov/imagery/rest/services/DE_Imagery/DE_Imagery_2024/ImageServer) |
| Estonia aerial photos | EE | Map tiles | Estonian Land Board open data licence; credit required | [© Estonian Land Board (Maa-amet)](https://geoportaal.maaamet.ee/), [Provider terms](https://geoportaal.maaamet.ee/eng/Spatial-Data/Licence-of-open-data-p628.html) |
| Fort Worth aerial photos (2011) | US | Map tiles | No terms stated by Tarrant County | [Tarrant County and North Central Texas Council of Governments](https://www.tarrantcountytx.gov/), [Provider terms](https://mapitimage.tarrantcounty.com/arcgis/rest/services/Aerials/2011_NCTCOG_Ortho/ImageServer) |
| France aerial photos | FR | Map tiles | Licence Ouverte 2.0 (Etalab) | [© IGN, Géoplateforme](https://geoservices.ign.fr/), [Provider terms](https://www.etalab.gouv.fr/licence-ouverte-open-licence/) |
| Idaho aerial photos (2023) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by INSIDE Idaho, University of Idaho; from far away: USGS The National Map](https://insideidaho.org/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Illinois aerial photos (2019) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by the Illinois State Geological Survey; from far away: USGS The National Map](https://clearinghouse.isgs.illinois.edu/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Indiana aerial photos (2021 to 2024) | US | Map tiles | CC0 1.0 | [Indiana Geographic Information Office; from far away: USGS The National Map](https://www.in.gov/gis/), [Provider terms](https://registry.opendata.aws/in-imagery/) |
| Iowa aerial photos (NAIP) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by USGS The National Map; from far away: USGS The National Map](https://www.usgs.gov/programs/national-geospatial-program/national-map), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Japan aerial photos | JP | Map tiles | GSI content terms: free with credit | [GSI Tiles, Geospatial Information Authority of Japan](https://maps.gsi.go.jp/), [Provider terms](https://maps.gsi.go.jp/development/ichiran.html) |
| Kansas aerial photos (2023) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by the Kansas Data Access and Support Center; from far away: USGS The National Map](https://www.kansasgis.org/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Kentucky aerial photos (2022) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by the Commonwealth of Kentucky (KyFromAbove); from far away: USGS The National Map](https://kyfromabove.ky.gov/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Lake County aerial photos (2026) | US | Map tiles | No terms stated by Lake County | [Lake County Surveyor's Office; flown by GRW](https://www.lakecountyin.gov/), [Provider terms](https://tiles.arcgis.com/tiles/8CXRnvSfSpwdf0R6/arcgis/rest/services/LakeIN2026/MapServer) |
| Lawrence aerial photos (2026) | US | Map tiles | Public record of the City of Lawrence, without warranty | [City of Lawrence, Kansas](https://lawrenceks.org/), [Provider terms](https://tiles.arcgis.com/tiles/8O9UlSTnqjKptoda/arcgis/rest/services/Lawrence_KS_2026_AERIAL/MapServer) |
| Loudoun County aerial photos (2025) | US | Map tiles | No limits on use, by its own record | [Loudoun County and Virginia Department of Emergency Management; flown by Sanborn](https://geohub-loudoungis.opendata.arcgis.com/), [Provider terms](https://logis.loudoun.gov/metadata/2025_imagery.html) |
| Louisville aerial photos (2021) | US | Map tiles | No limits on use stated by Kentucky | [LOJIC and KyFromAbove, Commonwealth of Kentucky](https://kyfromabove.ky.gov/), [Provider terms](https://kyraster.ky.gov/arcgis/rest/services/ImageServices/Ky_LOJIC_2021_3IN/ImageServer) |
| Maine aerial photos (2018) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by the Maine GeoLibrary; from far away: USGS The National Map](https://www.maine.gov/geolib/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Maryland aerial photos (2023) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by Maryland iMAP; from far away: USGS The National Map](https://imap.maryland.gov/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Massachusetts aerial photos (2025) | US | Map tiles | No restrictions; credit MassGIS | [MassGIS, Commonwealth of Massachusetts](https://www.mass.gov/orgs/massgis-bureau-of-geographic-information), [Provider terms](https://tiles.arcgis.com/tiles/hGdibHYSPO59RG1h/arcgis/rest/services/Massachusetts_Aerial_Imagery_2025/MapServer) |
| Michigan aerial photos (2022) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by the State of Michigan; from far away: USGS The National Map](https://gis-michigan.opendata.arcgis.com/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Mississippi aerial photos (1990s, black and white) | US | Map tiles | US public domain (USDA) | [USDA Farm Service Agency; from far away: USGS The National Map](https://www.fsa.usda.gov/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Montana aerial photos (2023) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by the Montana State Library; from far away: USGS The National Map](https://msl.mt.gov/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Mountain Village drone photos (2023) | US | Map tiles | No terms stated by the town | [Town of Mountain Village, Colorado](https://townofmountainvillage.com/), [Provider terms](https://tiles.arcgis.com/tiles/Nefdxa42x2DnAd5Z/arcgis/rest/services/Mountain_Village_Orthos/MapServer) |
| New Hampshire aerial photos (2023) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by NH GRANIT, University of New Hampshire; from far away: USGS The National Map](https://granit.unh.edu/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| New Jersey aerial photos (2020) | US | Map tiles | Free to use as it is; credit New Jersey | [New Jersey Office of GIS](https://njgin.nj.gov/), [Provider terms](https://maps.nj.gov/arcgis/rest/services/Basemap/Orthos_Natural_2020_NJ_WM/MapServer) |
| New South Wales aerial photos | AU | Map tiles | CC BY 4.0 | [© State of New South Wales, Spatial Services](https://www.spatial.nsw.gov.au/), [Provider terms](https://www.spatial.nsw.gov.au/copyright) |
| New York aerial photos (2019) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by the New York State GIS Program Office](https://gis.ny.gov/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| North Carolina aerial photos (latest) | US | Map tiles | Free and unrestricted use (NC OneMap) | [NC OneMap, State of North Carolina](https://www.nconemap.gov/), [Provider terms](https://www.nconemap.gov/pages/terms) |
| North Dakota aerial photos (2024) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by the North Dakota GIS Hub; from far away: USGS The National Map](https://www.gis.nd.gov/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| North Rhine-Westphalia aerial photos | DE | Map tiles | Data licence Germany, Zero 2.0 | [Geobasis NRW](https://www.opengeodata.nrw.de/), [Provider terms](https://www.govdata.de/dl-de/zero-2-0) |
| Northwest Arkansas aerial photos (2024) | US | Map tiles | No terms stated by the counties | [Northwest Arkansas Regional Planning Commission, Washington County and Benton County](https://www.nwarpc.org/), [Provider terms](https://tiles.arcgis.com/tiles/G4bYaaas92zuKaUR/arcgis/rest/services/BentWashImg2024Pack/MapServer) |
| Oakland County aerial photos (2025) | US | Map tiles | No terms stated by Oakland County | [Oakland County, Michigan](https://www.oakgov.com/), [Provider terms](https://gisservices.oakgov.com/arcgis/rest/services/ImageServices/EnterpriseOrthoTC2025ImageService/ImageServer) |
| Ohio aerial photos (latest) | US | Map tiles | Available for public use | [Ohio Geographically Referenced Information Program](https://maps.ohio.gov/), [Provider terms](https://maps.ohio.gov/image/rest/services/osip_most_current_cache/MapServer) |
| Oregon aerial photos (2024) | US | Map tiles | No limits on use stated by the State of Oregon | [State of Oregon, Oregon Statewide Imagery Program; from far away: USGS The National Map](https://www.oregon.gov/geo/), [Provider terms](https://imagery.oregonexplorer.info/arcgis/rest/services/OSIP_2024/OSIP_2024_WM/ImageServer) |
| Oxford and Ole Miss aerial photos (2024) | US | Map tiles | No terms stated by MARIS | [MARIS, State of Mississippi](https://www.gis.ms.gov/), [Provider terms](https://tiles.arcgis.com/tiles/EAeOFj04EVkIaWLk/arcgis/rest/services/OleMiss_Basemap_ZL2/MapServer) |
| Pennsylvania aerial photos (2024) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by PASDA, Penn State University; from far away: USGS The National Map](https://www.pasda.psu.edu/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Poland aerial photos | PL | Map tiles | Open geodata, free to reuse (Polish geodesy law, art. 40a) | [© GUGiK, geoportal.gov.pl](https://www.geoportal.gov.pl/), [Provider terms](https://www.geoportal.gov.pl/) |
| Portugal photos from space (2023) | PT | Map tiles | CC BY 4.0 | [© Direção-Geral do Território](https://www.dgterritorio.gov.pt/), [Provider terms](https://www.dgterritorio.gov.pt/dados-abertos) |
| Rhode Island aerial photos (2020) | US | Map tiles | CC BY 4.0 | [University of Rhode Island Environmental Data Center, RIGIS](https://www.rigis.org/), [Provider terms](https://creativecommons.org/licenses/by/4.0/) |
| Spain aerial photos (PNOA) | ES | Map tiles | CC BY 4.0 | [PNOA, CC BY 4.0 scne.es](https://pnoa.ign.es/), [Provider terms](https://www.scne.es/productos.html) |
| Switzerland aerial photos | CH, LI | Map tiles | Free geodata of swisstopo; credit required | [© swisstopo, SWISSIMAGE](https://www.swisstopo.admin.ch/en/orthoimage-swissimage-10), [Provider terms](https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices) |
| Texas aerial photos (2022) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by the Texas Geographic Information Office; from far away: USGS The National Map](https://geographic.texas.gov/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Union County aerial photos (2023) | US | Map tiles | No terms stated by Union County | [Union County and City of Marysville, Ohio](https://www.unioncountyohio.gov/GIS-Mapping), [Provider terms](https://www7.co.union.oh.us/unioncountyohio/rest/services/AerialPhoto2023/MapServer) |
| United States aerial photos (NAIP) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by USGS The National Map; from far away: USGS The National Map](https://www.usgs.gov/programs/national-geospatial-program/national-map), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Vermont aerial photos (latest) | US | Map tiles | Freely available; no limits on use stated | [Vermont Center for Geographic Information](https://vcgi.vermont.gov/), [Provider terms](https://maps.vcgi.vermont.gov/arcgis/rest/services/EGC_services/IMG_VCGI_CLR_WM_CACHE/ImageServer) |
| Virginia aerial photos (NAIP) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by USGS The National Map; from far away: USGS The National Map](https://www.usgs.gov/programs/national-geospatial-program/national-map), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Wallonia aerial photos | BE | Map tiles | SPW open terms: free with credit | [© Service public de Wallonie (SPW)](https://geoportail.wallonie.be/), [Provider terms](https://geoportail.wallonie.be/catalogue-donnees) |
| Washington, D.C. aerial photos (2025) | US | Map tiles | CC BY 4.0 | [District of Columbia Office of the Chief Technology Officer; from far away: USGS The National Map](https://opendata.dc.gov/), [Provider terms](https://creativecommons.org/licenses/by/4.0/) |
| West Virginia aerial photos (2024) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by the West Virginia GIS Technical Center; from far away: USGS The National Map](https://wvgis.wvu.edu/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Wisconsin aerial photos (2022) | US | Map tiles | US public domain (USDA NAIP) | [USDA NAIP, served by the Wisconsin Department of Transportation; from far away: USGS The National Map](https://wisconsindot.gov/), [Provider terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip) |
| Earth at night, 2016 (Black Marble) | Worldwide | Map tiles | Open NASA data, no endorsement implied | [NASA GIBS, VIIRS Black Marble](https://www.earthdata.nasa.gov/gibs), [Provider terms](https://www.earthdata.nasa.gov/engage/open-data-services-software-policies) |
| How often land is under water, 1984 to 2024 | Worldwide | Map tiles | Copernicus: free, without restriction of use | [EC JRC/Google, Global Surface Water (Pekel et al., 2016)](https://global-surface-water.appspot.com/), [Provider terms](https://global-surface-water.appspot.com/download) |
| Japan map | JP | Map tiles | GSI content terms: free with credit | [GSI Tiles, Geospatial Information Authority of Japan](https://maps.gsi.go.jp/), [Provider terms](https://maps.gsi.go.jp/development/ichiran.html) |
| Norway counties and municipalities | NO | Map tiles | CC BY 4.0 | [© Kartverket](https://www.kartverket.no/), [Provider terms](https://www.kartverket.no/api-og-data/vilkar-for-bruk) |
| Norway hillshade | NO | Map tiles | CC BY 4.0 | [© Kartverket](https://www.kartverket.no/), [Provider terms](https://www.kartverket.no/api-og-data/vilkar-for-bruk) |
| Norway map | NO | Map tiles | CC BY 4.0 | [© Kartverket](https://www.kartverket.no/), [Provider terms](https://www.kartverket.no/api-og-data/vilkar-for-bruk) |
| Norway map in grey | NO | Map tiles | CC BY 4.0 | [© Kartverket](https://www.kartverket.no/), [Provider terms](https://www.kartverket.no/api-og-data/vilkar-for-bruk) |
| Norway map, printed style | NO | Map tiles | CC BY 4.0 | [© Kartverket](https://www.kartverket.no/), [Provider terms](https://www.kartverket.no/api-og-data/vilkar-for-bruk) |
| Norway property borders | NO | Map tiles | CC BY 4.0 | [© Kartverket](https://www.kartverket.no/), [Provider terms](https://www.kartverket.no/api-og-data/vilkar-for-bruk) |
| Norway sea charts | NO | Map tiles | CC BY 4.0 | [© Kartverket](https://www.kartverket.no/), [Provider terms](https://www.kartverket.no/api-og-data/vilkar-for-bruk) |
| Norway sea depths | NO | Map tiles | CC BY 4.0 | [© Kartverket](https://www.kartverket.no/), [Provider terms](https://www.kartverket.no/api-og-data/vilkar-for-bruk) |
| Norway terrain relief | NO | Map tiles | CC BY 4.0 | [© Kartverket](https://www.kartverket.no/), [Provider terms](https://www.kartverket.no/api-og-data/vilkar-for-bruk) |
| Rocks and their age (Macrostrat) | Worldwide | Map tiles | CC BY 4.0 | [Macrostrat and the makers of its source maps](https://macrostrat.org/), [Provider terms](https://macrostrat.org/about) |
| Shaded relief of the world (Mapterhorn) | Worldwide | Map tiles | Open data; each source has its own terms | [© Mapterhorn and its elevation sources](https://mapterhorn.com/attribution), [Provider terms](https://mapterhorn.com/attribution) |
| TopPlusOpen world map | Worldwide | Map tiles | Data licence Germany, Attribution 2.0 | [© BKG (German Federal Agency for Cartography and Geodesy), dl-de/by-2-0](https://gdz.bkg.bund.de/), [Provider terms](https://www.govdata.de/dl-de/by-2-0) |
| United States rivers and lakes (USGS) | US | Map tiles | US public domain | [USGS The National Map, National Hydrography Dataset](https://www.usgs.gov/national-hydrography), [Provider terms](https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits) |
| United States topographic map (USGS) | US | Map tiles | US public domain | [USGS The National Map](https://www.usgs.gov/programs/national-geospatial-program/national-map), [Provider terms](https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits) |
| Where nature was recorded (GBIF) | Worldwide | Map tiles | GBIF terms: CC0, CC BY or CC BY-NC by record | [GBIF.org](https://www.gbif.org/), [Provider terms](https://www.gbif.org/terms) |
| Buildings in the United States (FEMA) | US, PR, GU, VI, AS, MP | 1 day | CC BY 4.0 | [FEMA and Oak Ridge National Laboratory, USA Structures](https://www.arcgis.com/home/item.html?id=0ec8512ad21e4bb987d7e848d14e7e24), [Provider terms](https://creativecommons.org/licenses/by/4.0/) |
| Disaster alerts, read directly (GDACS) | Worldwide | 15 min | GDACS terms: free with credit, as an indication only | [GDACS (United Nations and European Commission)](https://www.gdacs.org/), [Provider terms](https://www.gdacs.org/About/termofuse.aspx) |
| Factories that report toxic releases (EPA) | US | 1 day | US public domain | [U.S. Environmental Protection Agency, Toxics Release Inventory](https://www.epa.gov/toxics-release-inventory-tri-program), [Provider terms](https://www.epa.gov/web-policies-and-procedures/epa-disclaimers) |
| Home energy ratings, England and Wales | GB | 1 day | Open Government Licence v3.0 | [Energy Performance of Buildings data © Crown copyright; placed by Addresscloud with OS Open UPRN, contains OS data © Crown copyright and database right](https://source.coop/addresscloud/epc), [Provider terms](https://epc.opendatacommunities.org/docs/copyright) |
| Large power plants in the United States (EIA) | US | 1 day | US public domain | [U.S. Energy Information Administration](https://atlas.eia.gov/), [Provider terms](https://www.eia.gov/about/copyrights_reuse.php) |
| Narrow passages of world shipping (IMF PortWatch) | Worldwide | 1 day | IMF terms: credit required; read them before you publish | [IMF PortWatch](https://portwatch.imf.org/), [Provider terms](https://www.imf.org/external/terms.htm) |
| Natural events, read directly (NASA EONET) | Worldwide | 15 min | Open NASA data, no endorsement implied | [NASA Earth Observatory Natural Event Tracker](https://eonet.gsfc.nasa.gov/), [Provider terms](https://www.nasa.gov/nasa-brand-center/images-and-media/) |
| Ports hit by disasters (IMF PortWatch) | Worldwide | 1 day | IMF terms: credit required; read them before you publish | [IMF PortWatch, with GDACS events](https://portwatch.imf.org/), [Provider terms](https://www.imf.org/external/terms.htm) |
| Power plants of the world (WRI) | Worldwide | 1 day | CC BY 4.0 | [World Resources Institute, Global Power Plant Database](https://datasets.wri.org/dataset/globalpowerplantdatabase), [Provider terms](https://creativecommons.org/licenses/by/4.0/) |
| Road bridges in the United States | US, PR | 1 day | US public domain | [US DOT Bureau of Transportation Statistics, National Bridge Inventory](https://www.bts.gov/ntad), [Provider terms](https://www.bts.gov/ntad) |
| Superfund pollution sites (EPA) | US | 1 day | US public domain | [U.S. Environmental Protection Agency, Superfund](https://www.epa.gov/superfund), [Provider terms](https://www.epa.gov/web-policies-and-procedures/epa-disclaimers) |
| Tide stations in the United States (NOAA) | US | 1 day | US public domain | [NOAA Center for Operational Oceanographic Products and Services](https://tidesandcurrents.noaa.gov/), [Provider terms](https://tidesandcurrents.noaa.gov/disclaimers.html) |
| Traffic camera positions in Amsterdam | NL | 1 day | Public unless the city says otherwise | [City of Amsterdam, traffic systems register](https://data.amsterdam.nl/), [Provider terms](https://schemas.data.amsterdam.nl/datasets/verkeersinformatiesystemen/dataset) |
| Volcanoes of the last 12,000 years (Smithsonian) | Worldwide | 1 day | Smithsonian terms: non-commercial use with credit | [Global Volcanism Program, Smithsonian Institution](https://volcano.si.edu/), [Provider terms](https://www.si.edu/termsofuse) |
| Weather alert areas in the United States (NWS) | US | 5 min | US public domain | [NOAA National Weather Service](https://www.weather.gov/), [Provider terms](https://www.weather.gov/disclaimer) |

</details>

<!-- end of layers -->

## Globe, buildings and search

| Used for | Provider | Terms |
|---|---|---|
| Satellite imagery | [Esri World Imagery](https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9) up close, [Sentinel-2 cloudless 2023 by EOX](https://cloudless.eox.at/) from afar | Esri terms with credit; EOX: CC BY-NC-SA 4.0, contains modified Copernicus Sentinel data |
| Street map | [OpenFreeMap](https://openfreemap.org/), [OpenMapTiles](https://openmaptiles.org/), [OpenStreetMap](https://www.openstreetmap.org/copyright) | ODbL; style credits in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) |
| First picture of the globe, borders, outlines of selected countries and states | [Natural Earth](https://www.naturalearthdata.com/) | Public domain |
| Blue Marble | [NASA Earth Observatory](https://earthobservatory.nasa.gov/) | NASA, with credit |
| Terrain and sea floor | [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/), [Re:Earth Terrain](https://terrain.reearth.land/) as the second choice | [Credits of each source](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) |
| Terrain at 1 metre | [USGS 3DEP](https://www.usgs.gov/3d-elevation-program) in the United States, [LINZ](https://registry.opendata.aws/nz-elevation/) in New Zealand | Public domain; CC BY 4.0 |
| Buildings | [Overture Maps](https://docs.overturemaps.org/), OpenStreetMap through OpenFreeMap; heights where both lack one: [Google Open Buildings 2.5D](https://sites.research.google/gr/open-buildings/temporal/) | ODbL and CDLA Permissive 2.0; CC BY 4.0 |
| Landmark models and placements | [Landmarks](https://github.com/alexwohlbruck/landmarks) | Models CC0 1.0, placements ODbL |
| National 3D buildings | [PLATEAU](https://www.mlit.go.jp/plateau/) (Japan), [3DBAG](https://docs.3dbag.nl/en/copyright/) (Netherlands), [swissBUILDINGS3D](https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices) (Switzerland) | Open data with credit |
| Photographed city models | [Hong Kong Lands Department](https://p1hosting.csdi.gov.hk/csdi-webpage/apidoc/3d-visualisation-map-api), [City of Helsinki](https://www.hel.fi/en/decision-making/information-on-helsinki/maps-and-geospatial-data/helsinki-3d), [Métropole de Lyon](https://www.data.gouv.fr/datasets/photomaillage-3d-de-la-metropole-de-lyon) | Open data with credit |
| Photorealistic 3D cities (with a key) | [Google](https://developers.google.com/maps/documentation/tile/3d-tiles), also through [Cesium ion](https://cesium.com/platform/cesium-ion/) | Google Maps Platform terms, Cesium ion terms |
| Addresses and places | Bundled lists first, then [Photon](https://photon.komoot.io/), [Nominatim](https://nominatim.org/), the [US Census geocoder](https://geocoding.geo.census.gov/) and Overture's addresses | ODbL; public domain; per address source |
| Dated imagery | [Esri Wayback](https://livingatlas.arcgis.com/wayback/), [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/) (HLS, VIIRS), EOX yearly mosaics; [Planet](https://www.planet.com/) and [Sentinel Hub](https://dataspace.copernicus.eu/) with a key | Each provider's terms, credited on the map |

## Non-commercial and special terms

Panopta is open source and not commercial. These sources allow that, or publish no terms; each layer names its licence. **Check them before
you use Panopta in a business.** The weather layers from Open-Meteo are free for non-commercial use too.

| Layer | Source and terms |
|---|---|
| Gravitational-wave alerts | [GraceDB public alerts](https://gracedb.ligo.org/superevents/public/) (LIGO, Virgo, KAGRA). Significant alerts only; each is drawn where its most likely sky position (the densest pixel of its multi-order sky map) was straight overhead when the wave arrived, with the likely source from its p_astro file. Sky maps are cached a week per event. |
| Neutron monitors (cosmic rays) | [NMDB](https://www.nmdb.eu/) NEST service, one ASCII request for about 40 stations every 30 minutes (mirror: previ.obspm.fr). Free for non-commercial use. Station positions are the towns and bases they stand in. |
| Magnetic observatories | [INTERMAGNET](https://intermagnet.org/) via the [Edinburgh node](https://imag-data.bgs.ac.uk/GIN_V1), CC BY-NC 4.0. The observatory list loads weekly; an observatory's last two days of minute data load when it is opened. |
| Bird song detections | [BirdWeather](https://app.birdweather.com/) GraphQL API (BirdNET detections), up to four pages of 250 stations every 30 minutes. No published terms. |
| Whale-listening buoys | [WHOI Robots4Whales](https://robots4whales.whoi.edu/) detections as served by the [MARACOOS ERDDAP](https://erddap.maracoos.org/erddap/) (CC0): the list of detection datasets, then the last three days of each platform that reported this week. |
| Hydrothermal vents | [InterRidge Vents Database 3.4](https://doi.org/10.1594/PANGAEA.917894) (Beaulieu and Szafrański 2020), listed by InterRidge as CC BY-NC-SA 4.0. A copy ships in `app/data/hydrothermal-vents.csv.gz`, so the layer needs no network. |
| Food insecurity (IPC) | [FEWS NET](https://fews.net/) Data Warehouse, current-situation IPC phases from the newest classification (searched month by month for up to eight months, then cached a day). Credited as FEWS NET's [use and attribution policy](https://help.fews.net/fdp/data-and-information-use-and-attribution-policy) asks; FEWS NET does not endorse the map. |
| Population by country | [World Bank](https://data.worldbank.org/indicator/SP.POP.TOTL), World Development Indicators, CC BY 4.0: four requests a day for the newest head count, density, growth and share living in towns of each country, drawn on Natural Earth outlines. No figure is published for Taiwan and a few territories, which are left off. |
| Weather stations (Meteostat) | [Meteostat](https://meteostat.net/) station list (Parquet, cached a week) and, when a station is opened, its hourly CSV for the year. CC BY 4.0. |
| ISS live telemetry | [NASA ISSLive](https://www.nasa.gov/international-space-station/) Lightstreamer feed, relayed from one shared server session that opens on demand and closes when idle (`app/services/feeds/iss_telemetry.py`). No published terms; on by default, `ISS_TELEMETRY_ENABLED=0` switches it off. |
| Internet censorship tests | [OONI](https://ooni.org/data/) aggregation API, one request every six hours for last week's website tests per country. CC BY-NC-SA 4.0. |
| GhostMaps | [S2 Underground](https://github.com/s2underground/GhostMaps), CC BY-NC-SA 4.0. Pinned to one commit at a time. |
| Airspace worldwide (with a key) | [openAIP](https://www.openaip.net/), CC BY-NC 4.0. |
| Fishing activity (with a key) | [Global Fishing Watch](https://globalfishingwatch.org/our-apis/), non-commercial use. |

## Bundled data and tools

| Use | Provider | Terms |
|---|---|---|
| 3D models of space stations, crew and cargo ships, NASA satellites, power stations, dams, weather buoys, icebergs, wrecks and more | [NASA 3D Resources](https://science.nasa.gov/3d-resources/), [Space Curiosity](https://github.com/JaswanthKS/spacecraft-models), and models made for Panopta with [Tripo AI](https://www.tripo3d.ai/) | NASA material, CC BY 4.0, and free to share with Panopta. Every file is listed in [`CREDITS.md`](app/views/static/models/CREDITS.md) |
| 3D models of aircraft, helicopters, satellites, ships, trains, road vehicles, buoys, rockets and street objects | Made for Panopta | Panopta's own, MIT License. Airliners and private aircraft wear Panopta's paint, not that of the airline or owner |
| Sizes that those models follow | [FAA Aircraft Characteristics Database](https://www.faa.gov/airports/engineering/aircraft_char_database), [EASA type certificates](https://www.easa.europa.eu/en/document-library/type-certificates), [IALA buoyage guidance](https://www.iala.int/), and the makers' published dimensions | Measurements are facts; credited all the same |
| Walk, bike and drive routes with steps | [routing.openstreetmap.de](https://routing.openstreetmap.de/) (OSRM, FOSSGIS) | OpenStreetMap data, ODbL; fair-use public service |
| Recent imagery previews | [Element 84 Earth Search](https://earth-search.aws.element84.com/v1) · Copernicus Sentinel-2 L2A | Copernicus data terms, attribution required |
| Global wind, temperature and pressure | [NOAA GFS 1°](https://nomads.ncep.noaa.gov/) via NOMADS or [ECMWF IFS](https://www.ecmwf.int/en/forecasts/datasets/open-data) via indexed GRIB ranges | NOAA US government data. ECMWF CC BY 4.0 |
| Weather timeline frames | [NOAA nowCOAST](https://nowcoast.noaa.gov/) WMS `TIME` | U.S. government public data |
| OSM place queries, outlines of airports, dams, ports and other sites, ALPR, installations, buoys and beacons | Public [Overpass API](https://wiki.openstreetmap.org/wiki/Overpass_API) mirrors (mail.ru, overpass-api.de, kumi, private.coffee) | ODbL; mirrors can be busy |
| Satellite orbits and passes | [CelesTrak](https://celestrak.org/) GP elements, SGP4 | Cached two hours on disk to respect download limits |
| Positions of TESS and the James Webb telescope | [NASA JPL Horizons](https://ssd-api.jpl.nasa.gov/doc/horizons.html) | US government data; asked every three days |
| Which Challenger, Legacy or Praetor a jet is | Bundled list (`app/data/jet-versions.json`) made from the [FAA Aircraft Registry](https://www.faa.gov/licenses_certificates/aircraft_certification/aircraft_registry/releasable_aircraft_download) with `scripts/build_jet_versions.py`; it holds addresses and versions, no owners | Public domain |
| Flight routes | [Virtual Radar Server standing data](https://www.virtualradarserver.co.uk/FlightRoutes.aspx) for arcs on every flight (daily SQLite download); [adsbdb](https://www.adsbdb.com/) for the selected flight | Published schedule routes, not live flight plans; a route is shown only when the aircraft sits near its path |
| Satellite sizes | [CelesTrak SATCAT](https://celestrak.org/satcat/search.php) radar cross-section (daily CSV), plus published dimensions for the ISS, Tiangong, Hubble and Starlink | Radar cross-section understates spacecraft with large solar arrays |
| Datacenters, dams | Bundled lists (`app/data/infrastructure/`) made from [OpenStreetMap](https://www.openstreetmap.org/copyright), for dams also [Wikidata](https://www.wikidata.org/), through [QLever](https://qlever.dev/) | OpenStreetMap ODbL; Wikidata CC0 |
| Cities | Bundled city list (`app/data/places/CITIES.md`) | CC0 |
| Landmarks | Bundled [Wikidata](https://www.wikidata.org/) names, English aliases and coordinates, exported through [QLever](https://qlever.dev/wikidata) with `scripts/build_landmarks.py`; refreshed weekly with only what changed | CC0 |
| Airports | Bundled [OurAirports](https://ourairports.com/data/) list (`app/data/places/AIRPORTS.md`) | Public domain |
| Country card | [World Bank Open Data](https://data.worldbank.org/), [UNHCR Refugee Data Finder](https://www.unhcr.org/refugee-statistics/) | CC BY 4.0 |
| Country names | [Unicode CLDR](https://cldr.unicode.org/) | Unicode License v3 |
| What imaging satellites see: width, detail and tilt of their cameras and radars | [CEOS Missions, Instruments and Measurements database](https://database.eohandbook.com/), [eoPortal](https://www.eoportal.org/) and the operators' own pages; each row of `app/data/imaging-sensors.json` links its page | CEOS CC BY 4.0; measurements are facts, credited all the same |
| Places and terms of transit feeds | [Mobility Database](https://mobilitydatabase.org/) catalog by MobilityData | Each feed keeps its operator's terms |
| Oregon and Tokyo cameras | Bundled list (`app/data/cameras/`) made from the [ODOT TripCheck](https://www.tripcheck.com/) inventory and the [river camera list](https://catalog.data.metro.tokyo.lg.jp/dataset/t000014d0000000028) of the Tokyo Metropolitan Government, whose live video is on YouTube | TripCheck is public; Tokyo CC BY 4.0 |

## Live transit

Buses, trams, trains and ferries come from **358 open GTFS-Realtime feeds** in 22 countries (`GET /api/v1/transit/sources` lists them).
They are found through the [Mobility Database](https://mobilitydatabase.org/). A feed is used only when it needs no key, its operator's terms
allow it (`app/data/transit-licences.json` holds the terms that were read) and it answers with current vehicles; the data refresh checks this
again. Four public feeds state no terms and forbid nothing (Charlotte, Bucharest, Cluj-Napoca and Iași); they are used and marked as such. Each operator is credited on its vehicles and under Data credits. The map asks at most 24 feeds near the view.

## Checked and not built

| Source | Why not |
|---|---|
| [Home seismometers (Raspberry Shake)](https://raspberryshake.org/) | Its terms do not allow the data to be built into another service and passed on. |
