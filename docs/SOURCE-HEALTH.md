# Source health

> **Dated record (checked December 22, 2026).** This run is from 19 December and was not repeated: the machine that
> brought the docs up to date could not reach most upstream hosts, so a new run there would only have measured its
> own network. Since this run:
> - **Added and not yet asked (28):** data layers `osm-railways`, `us-rail-network`, `bus-routes`, `osm-bus-routes`,
>   `ferry-routes`, `airfields`, `runways`, `osm-airfields`, `us-airspace`, `pipelines`, `osm-cables`,
>   `official-boundaries`; tile layers `railway-map`, `railway-speeds`, `railway-electrification`, `railway-signals`,
>   `railway-gauges`, `hiking-routes`, `cycling-routes`, `mtb-routes`, `riding-routes`, `skating-routes`,
>   `winter-routes`, `cycling-map`, `topo-map`, `shipping-density`; reference rows `transitland-routes` and
>   `openaip-airspace` (need a key).
> - **Now data layers, listed below as "Not asked" (15):** `bird-song`, `commons-ships`, `food-security`,
>   `gravitational-waves`, `hydrothermal-vents`, `internet-censorship`, `library-amsterdam-traffic-cameras`,
>   `library-imf-portwatch-chokepoints`, `library-imf-portwatch-disruptions`, `magnetic-observatories`,
>   `nasa-isslive`, `neutron-monitors`, `overture`, `weather-stations`, `whale-buoys`.
> - **Changed since (fixed on December 22):** `g-airmets`, `landslides`, `meteorites` (now a bundled copy),
>   `autobahn`, `ocean-gliders`, `tor-relays`, `ports`, `water-quality-samples`.
> - **Removed:** `ais`, `aprs`, `carbon-worldwide`, `library-cctv-florida-fl511`, `library-cctv-nyc-dot`.
>
> Rerun `uv run python scripts/source_health.py` against a running server on a machine with normal internet access
> to replace this file.

Asked through the app on 19 December 2026, 02:39 UTC by `scripts/source_health.py`. One request per layer, so a failure can be a passing one.
Layers that work around a point were asked in the middle of their area, or in New York when the catalog gives none.

| Result | Layers |
|---|---|
| Answered | 189 |
| Not asked | 165 |
| Answered, empty | 15 |
| Failed | 9 |

| Layer | Result | Seconds | Detail |
|---|---|---|---|
| autobahn | Failed |  | ReadTimeout |
| landslides | Failed | 1.4 | 502: The provider is temporarily unavailable. |
| meteorites | Failed | 1.7 | 502: The provider is temporarily unavailable. |
| moon | Failed | 5.1 | 502: The provider is temporarily unavailable. |
| ocean-gliders | Failed |  | ReadTimeout |
| ports | Failed | 6.3 | 502: The provider is temporarily unavailable. |
| satnogs | Failed | 13.5 | 502: The provider is temporarily unavailable. |
| us-grid | Failed | 2.0 | 502: The provider is temporarily unavailable. |
| water-quality-samples | Failed | 13.6 | 502: The provider is temporarily unavailable. |
| canada-active-fires | Answered, empty | 1.0 | 0 records |
| canada-river-gauges | Answered, empty | 2.4 | 0 records |
| cyclone-forecasts | Answered, empty | 0.0 | 0 records |
| cyclones | Answered, empty | 0.0 | 0 records |
| g-airmets | Answered, empty | 1.1 | 0 records |
| gliders | Answered, empty | 4.2 | 0 records |
| jtwc | Answered, empty | 0.0 | 0 records |
| ndw-speeds | Answered, empty | 2.0 | 0 records |
| scooters | Answered, empty | 0.0 | 0 records |
| sdr | Answered, empty | 0.0 | 0 records |
| solar-radio-absorption | Answered, empty | 1.6 | 0 records |
| tor-relays | Answered, empty | 3.7 | 0 records |
| transit | Answered, empty | 0.0 | 0 records |
| uk-crime | Answered, empty | 0.0 | 0 records |
| wind-turbines | Answered, empty | 4.7 | 0 records |
| acartia | Answered | 1.0 | 76 records |
| active-fires | Answered | 0.1 | 11,544 records |
| air-quality | Answered | 0.7 | 1 records |
| air-sensors | Answered | 2.0 | 9,033 records |
| airport-delays | Answered | 0.2 | 4 records |
| airports | Answered | 1.1 | 5,285 records |
| alertca-cameras | Answered | 1.4 | 1,244 records |
| alpr | Answered | 17.2 | 2,000 records |
| ancient-places | Answered | 2.8 | 413 records |
| aquatic-invasive-reports | Answered | 3.5 | 220 records |
| argo-floats | Answered | 3.3 | 3,140 records |
| atmospheric-co2 | Answered | 1.6 | 1 records |
| aurora | Answered | 0.2 | 45 records |
| austin-cameras | Answered | 0.9 | 826 records |
| avalanche-danger | Answered | 9.2 | 202 records |
| baltic-ais | Answered | 0.3 | 638 records |
| belgian-rail | Answered | 2.5 | 714 records |
| bikeshare | Answered | 2.0 | 2,521 records |
| bird-migration-live | Answered | 0.0 | 1 records |
| british-stations | Answered | 2.6 | 3,601 records |
| buoys | Answered | 0.1 | 788 records |
| calgary-cameras | Answered | 0.5 | 220 records |
| california-traffic | Answered | 6.9 | 3,065 records |
| caltrans-cameras | Answered | 2.9 | 3,457 records |
| canada-alerts | Answered | 1.2 | 61 records |
| canada-aqhi | Answered | 0.8 | 121 records |
| catalonia-cameras | Answered | 1.5 | 38 records |
| climate-stations | Answered | 3.6 | 100 records |
| close-approaches | Answered | 8.8 | 4 records |
| commons-photos | Answered | 2.1 | 50 records |
| conflicts | Answered | 0.2 | 381 records |
| copernicus-ems | Answered | 4.7 | 60 records |
| dams | Answered | 0.0 | 706 records |
| datacenters | Answered | 0.1 | 4,352 records |
| deep-space-network | Answered | 0.0 | 3 records |
| delaware-cameras | Answered | 0.2 | 378 records |
| denmark-ais-archive | Answered | 0.0 | 1 records |
| drivebc-cameras | Answered | 2.3 | 1,050 records |
| drone-airspace | Answered | 0.0 | 1,969 records |
| earth-photos | Answered | 1.3 | 11 records |
| earth-search | Answered | 0.4 | 18 records |
| earthquakes | Answered | 0.0 | 464 records |
| earthscope-seismic-stations | Answered | 3.1 | 120 records |
| ecmwf-wind | Answered | 0.1 | 50 records |
| ember-electricity | Answered | 1.5 | 208 records |
| emergency-squawks | Answered | 0.5 | 1 records |
| emsc-quakes | Answered | 2.2 | 327 records |
| ercot | Answered | 2.4 | 1 records |
| europe-power | Answered | 4.1 | 2 records |
| europe-warnings | Answered | 12.3 | 26 records |
| finland-cameras | Answered | 0.5 | 810 records |
| finland-traffic | Answered | 0.8 | 499 records |
| finnish-port-calls | Answered | 3.9 | 171 records |
| fire-perimeters | Answered | 0.4 | 32 records |
| fireballs | Answered | 1.0 | 89 records |
| flights | Answered | 0.5 | 7,122 records |
| france-fuel | Answered | 4.7 | 9,846 records |
| french-rail-stations | Answered | 4.3 | 2,950 records |
| gbif-occurrences | Answered | 2.8 | 100 records |
| gdacs | Answered | 4.6 | 45 records |
| gdelt | Answered | 0.1 | 194 records |
| gdp-ocean-drifters | Answered | 2.1 | 4 records |
| geonet-volcano-cameras | Answered | 3.4 | 11 records |
| german-rivers | Answered | 3.4 | 693 records |
| germany-warnings | Answered | 4.2 | 265 records |
| gfs-wind | Answered | 0.1 | 50 records |
| ghostmaps-border-crisis | Answered | 2.6 | 2,198 records |
| ghostmaps-cip | Answered | 6.9 | 1,598 records |
| ghostmaps-cip-30d | Answered | 5.8 | 142 records |
| ghostmaps-iran-cip | Answered | 2.7 | 2,389 records |
| ghostmaps-iran-kinetic | Answered | 0.1 | 1,559 records |
| ghostmaps-yemen-flot | Answered | 0.0 | 8 records |
| global-tide-gauges | Answered | 2.3 | 565 records |
| global-volcanoes | Answered | 1.9 | 1,209 records |
| gnss-interference | Answered | 1.5 | 1,717 records |
| goes-lightning | Answered | 1.7 | 409 records |
| google-news | Answered | 1.2 | 1 records |
| gps-traces | Answered | 6.5 | 4,000 records |
| historical-tsunamis | Answered | 8.2 | 1,520 records |
| hong-kong-cameras | Answered | 0.2 | 1,015 records |
| icebergs | Answered | 1.6 | 30 records |
| iceland-cameras | Answered | 3.1 | 499 records |
| india-earthquake-reports | Answered | 0.0 | 1 records |
| india-live-darshan | Answered | 0.0 | 3 records |
| installations | Answered | 20.8 | 218 records |
| internet-outages | Answered | 0.5 | 3 records |
| ireland-warnings | Answered | 2.0 | 1 records |
| iss | Answered | 0.0 | 1 records |
| japan-quakes | Answered | 4.1 | 53 records |
| kartaview | Answered | 4.0 | 65 records |
| king-county-cameras | Answered | 0.2 | 58 records |
| languages | Answered | 3.1 | 8,312 records |
| launches | Answered | 2.2 | 40 records |
| library-eia-power-plants | Answered | 1.4 | 2,459 records |
| library-epa-superfund-sites | Answered | 1.1 | 1,374 records |
| library-epa-toxic-release-facilities | Answered | 0.9 | 1 records |
| library-epc-england-wales | Answered | 4.6 | 606 records |
| library-fema-usa-structures | Answered | 1.4 | 2,000 records |
| library-gdacs-disaster-alerts | Answered | 1.3 | 76 records |
| library-gvp-holocene-volcanoes | Answered | 2.1 | 1,209 records |
| library-nasa-eonet-events | Answered | 1.7 | 1,075 records |
| library-noaa-tide-stations | Answered | 1.4 | 302 records |
| library-ntad-national-bridges | Answered | 1.1 | 2,000 records |
| library-nws-active-alerts | Answered | 0.9 | 21 records |
| library-wri-global-power-plants | Answered | 1.8 | 10,000 records |
| live-radio | Answered | 0.1 | 22,675 records |
| london-cameras | Answered | 0.6 | 810 records |
| london-roadworks | Answered | 0.4 | 82 records |
| magnetic-poles | Answered | 5.3 | 4 records |
| marine-forecast | Answered | 2.7 | 21 records |
| marine-life | Answered | 5.0 | 500 records |
| maryland-cameras | Answered | 0.2 | 550 records |
| metar | Answered | 0.3 | 94 records |
| meteor-archive | Answered | 10.3 | 1,661 records |
| meteor-showers | Answered | 4.2 | 11 records |
| meteors | Answered | 1.6 | 2,500 records |
| military-flights | Answered | 0.5 | 38 records |
| natural-events | Answered | 2.2 | 325 records |
| neutrinos | Answered | 3.3 | 72 records |
| night-sky | Answered | 4.9 | 10,658 records |
| norway-cameras | Answered | 3.8 | 926 records |
| norway-ships | Answered | 4.4 | 3,346 records |
| nsw-cameras | Answered | 0.3 | 253 records |
| nsw-fires | Answered | 2.2 | 41 records |
| nws-alerts | Answered | 1.4 | 518 records |
| nz-cameras | Answered | 7.6 | 246 records |
| nz-quakes | Answered | 3.3 | 100 records |
| nz-volcanoes | Answered | 2.6 | 12 records |
| ocean-audio | Answered | 0.0 | 2 records |
| ocean-live | Answered | 0.0 | 3 records |
| orbital-fireballs | Answered | 4.3 | 1,140 records |
| osm-power-network | Answered | 37.6 | 86 records |
| panoramax | Answered | 2.7 | 45 records |
| parks-live | Answered | 0.0 | 2 records |
| polar-cameras | Answered | 4.5 | 4 records |
| ports-live | Answered | 0.0 | 2 records |
| power-plants | Answered | 1.3 | 21,337 records |
| radiation | Answered | 0.7 | 31 records |
| radio | Answered | 1.6 | 650 records |
| radio-spots | Answered | 3.7 | 1,500 records |
| rail | Answered | 2.5 | 311 records |
| restricted-airspace | Answered | 1.1 | 569 records |
| ripe-atlas | Answered | 28.5 | 15,885 records |
| river-forecasts | Answered | 5.6 | 180 records |
| river-gauges | Answered | 0.6 | 250 records |
| rivers-and-lakes | Answered | 2.9 | 873 records |
| route-collectors | Answered | 9.3 | 23 records |
| sat-active | Answered | 5.5 | 4,130 records |
| sat-classified | Answered | 0.0 | 230 records |
| sat-debris | Answered | 6.7 | 2,684 records |
| sat-gnss | Answered | 0.0 | 151 records |
| sat-imaging | Answered | 7.2 | 338 records |
| sat-starlink | Answered | 0.3 | 10,536 records |
| sat-stations | Answered | 0.0 | 11 records |
| sat-telecom | Answered | 5.0 | 550 records |
| sat-weather | Answered | 4.0 | 74 records |
| satellites | Answered | 0.0 | 162 records |
| shipwrecks | Answered | 1.0 | 6,474 records |
| sigmets | Answered | 1.0 | 116 records |
| singapore-cameras | Answered | 0.9 | 8 records |
| sky-cameras | Answered | 0.0 | 2 records |
| solar-eclipses | Answered | 1.9 | 3 records |
| solar-measurements | Answered | 0.8 | 2 records |
| solar-storms | Answered | 2.4 | 111 records |
| sondes | Answered | 0.1 | 224 records |
| space-broadcasts | Answered | 0.0 | 2 records |
| spain-cameras | Answered | 0.0 | 1,983 records |
| submarine-cables | Answered | 0.6 | 2,665 records |
| tallinn-cameras | Answered | 0.0 | 255 records |
| tectonic-plate-boundaries | Answered | 0.8 | 241 records |
| texas-cameras | Answered | 4.0 | 4,156 records |
| tides | Answered | 4.8 | 20 records |
| toronto-cameras | Answered | 0.9 | 336 records |
| tsunami | Answered | 0.1 | 2 records |
| uk-carbon | Answered | 2.5 | 14 records |
| uk-floods | Answered | 10.1 | 29 records |
| us-drought | Answered | 4.4 | 5 records |
| usgs-cameras | Answered | 1.1 | 972 records |
| usgs-magnetic-observatories | Answered | 0.0 | 9 records |
| volcano-alerts | Answered | 0.4 | 3 records |
| volcano-cameras | Answered | 0.6 | 236 records |
| wa-ferries | Answered | 1.5 | 17 records |
| washington-cameras | Answered | 2.2 | 1,710 records |
| weather | Answered | 0.1 | 1 records |
| wikidata-wrecks | Answered | 0.7 | 1,199 records |
| wikipedia | Answered | 2.7 | 100 records |
| wildlife | Answered | 1.3 | 100 records |
| wildlife-live | Answered | 0.0 | 3 records |
| world-cameras | Answered | 0.0 | 2,230 records |
| africa-crops | Not asked |  | A picture: it has no rows to count or rank. |
| africa-water | Not asked |  | A picture: it has no rows to count or rank. |
| ais | Not asked |  | Listed for reference; Panopta has no feed for it. |
| animal-tracking | Not asked |  | Listed for reference; Panopta has no feed for it. |
| aprs | Not asked |  | Listed for reference; Panopta has no feed for it. |
| bird-song | Not asked |  | Listed for reference; Panopta has no feed for it. |
| birds | Not asked |  | Listed for reference; Panopta has no feed for it. |
| british-bedrock | Not asked |  | A picture: it has no rows to count or rank. |
| carbon-worldwide | Not asked |  | Listed for reference; Panopta has no feed for it. |
| cell-towers | Not asked |  | Listed for reference; Panopta has no feed for it. |
| clouds | Not asked |  | A picture: it has no rows to count or rank. |
| commons-ships | Not asked |  | Listed for reference; Panopta has no feed for it. |
| conflicts-live | Not asked |  | Listed for reference; Panopta has no feed for it. |
| coral-bleaching | Not asked |  | A picture: it has no rows to count or rank. |
| delhi-transit | Not asked |  | Listed for reference; Panopta has no feed for it. |
| earth-night-lights | Not asked |  | A picture: it has no rows to count or rank. |
| england-highways | Not asked |  | Listed for reference; Panopta has no feed for it. |
| esri-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| estonia-road-cameras | Not asked |  | Listed for reference; Panopta has no feed for it. |
| europe-grid | Not asked |  | Listed for reference; Panopta has no feed for it. |
| ev-chargers | Not asked |  | Listed for reference; Panopta has no feed for it. |
| fishing-vessels | Not asked |  | Listed for reference; Panopta has no feed for it. |
| fl511-cameras | Not asked |  | Listed for reference; Panopta has no feed for it. |
| flood-hazard-100y | Not asked |  | A picture: it has no rows to count or rank. |
| food-security | Not asked |  | Listed for reference; Panopta has no feed for it. |
| forest-cover-loss | Not asked |  | A picture: it has no rows to count or rank. |
| ga511-cameras | Not asked |  | Listed for reference; Panopta has no feed for it. |
| gibs | Not asked |  | A picture: it has no rows to count or rank. |
| glofas-floods | Not asked |  | A picture: it has no rows to count or rank. |
| glofas-floods-later | Not asked |  | A picture: it has no rows to count or rank. |
| glofas-points | Not asked |  | A picture: it has no rows to count or rank. |
| gravitational-waves | Not asked |  | Listed for reference; Panopta has no feed for it. |
| hawaii-coastal-currents | Not asked |  | A picture: it has no rows to count or rank. |
| home-seismometers | Not asked |  | Listed for reference; Panopta has no feed for it. |
| houston-cameras | Not asked |  | Listed for reference; Panopta has no feed for it. |
| hydrothermal-vents | Not asked |  | Listed for reference; Panopta has no feed for it. |
| internet-censorship | Not asked |  | Listed for reference; Panopta has no feed for it. |
| ionosphere | Not asked |  | Listed for reference; Panopta has no feed for it. |
| la511-cameras | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-ak-statewide-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-amsterdam-traffic-cameras | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-ar-statewide-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-az-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-bayern-dop40 | Not asked |  | A picture: it has no rows to count or rank. |
| library-bismarck-mandan-nd | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-bkg-topplus-open | Not asked |  | A picture: it has no rows to count or rank. |
| library-cctv-florida-fl511 | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-cctv-lithuania | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-cctv-nyc-dot | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-ct-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-dakota-county-mn | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-dc-statewide-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-de-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-ee-maa-amet-ortofoto | Not asked |  | A picture: it has no rows to count or rank. |
| library-gbif-occurrence-density | Not asked |  | A picture: it has no rows to count or rank. |
| library-grand-forks-nd | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-gsi-japan-map | Not asked |  | A picture: it has no rows to count or rank. |
| library-gsi-japan-photo | Not asked |  | A picture: it has no rows to count or rank. |
| library-ia-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-id-statewide-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-ign-orthophotos-france | Not asked |  | A picture: it has no rows to count or rank. |
| library-il-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-imf-portwatch-chokepoints | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-imf-portwatch-disruptions | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-in-statewide-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-jrc-surface-water | Not asked |  | A picture: it has no rows to count or rank. |
| library-kartverket-admin-units | Not asked |  | A picture: it has no rows to count or rank. |
| library-kartverket-cadastre | Not asked |  | A picture: it has no rows to count or rank. |
| library-kartverket-depth | Not asked |  | A picture: it has no rows to count or rank. |
| library-kartverket-hillshade | Not asked |  | A picture: it has no rows to count or rank. |
| library-kartverket-nautical-charts | Not asked |  | A picture: it has no rows to count or rank. |
| library-kartverket-terrain-relief | Not asked |  | A picture: it has no rows to count or rank. |
| library-kartverket-topo | Not asked |  | A picture: it has no rows to count or rank. |
| library-kartverket-topo-grey | Not asked |  | A picture: it has no rows to count or rank. |
| library-kartverket-toporaster | Not asked |  | A picture: it has no rows to count or rank. |
| library-ks-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-ky-statewide-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-lake-county-in | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-lawrence-ks | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-lee-county-fl | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-loudoun-county-va | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-louisville-lojic-ky | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-ma-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-macrostrat-geology | Not asked |  | A picture: it has no rows to count or rank. |
| library-mapterhorn-terrain | Not asked |  | A picture: it has no rows to count or rank. |
| library-maris-ms | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-md-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-me-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-mi-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-mountain-village-co | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-ms-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-mt-statewide-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-naip | Not asked |  | A picture: it has no rows to count or rank. |
| library-nasa-black-marble | Not asked |  | A picture: it has no rows to count or rank. |
| library-nc-statewide-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-nctcog-tx | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-nd-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-new-orleans-rpc-la | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-nh-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-nj-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-nrw-dop | Not asked |  | A picture: it has no rows to count or rank. |
| library-nsw-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-nwa-benton-washington-ar | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-ny-statewide-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-oakland-county-mi | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-oh-statewide-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-or-statewide-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-pa-statewide-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-pl-ortofotomapa | Not asked |  | A picture: it has no rows to count or rank. |
| library-pnoa-ma | Not asked |  | A picture: it has no rows to count or rank. |
| library-portland-metro-or | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-pt-dgt-ortos | Not asked |  | A picture: it has no rows to count or rank. |
| library-ri-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-swisstopo-swissimage | Not asked |  | A picture: it has no rows to count or rank. |
| library-tx-statewide-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-union-county-oh | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-usgs-hydrography | Not asked |  | A picture: it has no rows to count or rank. |
| library-usgs-topo | Not asked |  | A picture: it has no rows to count or rank. |
| library-va-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-vt-statewide-imagery | Not asked |  | A picture: it has no rows to count or rank. |
| library-wallonie-ortho | Not asked |  | A picture: it has no rows to count or rank. |
| library-wi-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| library-wv-statewide-imagery | Not asked |  | Listed for reference; Panopta has no feed for it. |
| lightning | Not asked |  | A picture: it has no rows to count or rank. |
| magnetic-observatories | Not asked |  | Listed for reference; Panopta has no feed for it. |
| maritime-zones | Not asked |  | A picture: it has no rows to count or rank. |
| nasa-isslive | Not asked |  | Listed for reference; Panopta has no feed for it. |
| neutron-monitors | Not asked |  | Listed for reference; Panopta has no feed for it. |
| night-radiance | Not asked |  | A picture: it has no rows to count or rank. |
| nps-webcams | Not asked |  | Listed for reference; Panopta has no feed for it. |
| nyc-cameras | Not asked |  | Listed for reference; Panopta has no feed for it. |
| ocean-floor | Not asked |  | A picture: it has no rows to count or rank. |
| on511-cameras | Not asked |  | Listed for reference; Panopta has no feed for it. |
| open-sky | Not asked |  | Listed for reference; Panopta has no feed for it. |
| osm-routing | Not asked |  | Listed for reference; Panopta has no feed for it. |
| overture | Not asked |  | Listed for reference; Panopta has no feed for it. |
| pilot-reports | Not asked |  | Listed for reference; Panopta has no feed for it. |
| purpleair | Not asked |  | Listed for reference; Panopta has no feed for it. |
| queensland-cameras | Not asked |  | Listed for reference; Panopta has no feed for it. |
| rain-radar | Not asked |  | A picture: it has no rows to count or rank. |
| reearth | Not asked |  | Listed for reference; Panopta has no feed for it. |
| reliefweb | Not asked |  | Listed for reference; Panopta has no feed for it. |
| road-traffic | Not asked |  | Listed for reference; Panopta has no feed for it. |
| roman-empire | Not asked |  | A picture: it has no rows to count or rank. |
| satellite-floods | Not asked |  | A picture: it has no rows to count or rank. |
| sea-ice | Not asked |  | A picture: it has no rows to count or rank. |
| sea-marks | Not asked |  | A picture: it has no rows to count or rank. |
| sea-temperature | Not asked |  | A picture: it has no rows to count or rank. |
| settlement-extent | Not asked |  | A picture: it has no rows to count or rank. |
| ship-transits | Not asked |  | A picture: it has no rows to count or rank. |
| ski-pistes | Not asked |  | A picture: it has no rows to count or rank. |
| smoke-plumes | Not asked |  | Listed for reference; Panopta has no feed for it. |
| surface-water-satellite | Not asked |  | A picture: it has no rows to count or rank. |
| tempo-no2 | Not asked |  | A picture: it has no rows to count or rank. |
| us-protected-forest-areas | Not asked |  | A picture: it has no rows to count or rank. |
| volcanic-so2 | Not asked |  | A picture: it has no rows to count or rank. |
| weather-stations | Not asked |  | Listed for reference; Panopta has no feed for it. |
| whale-buoys | Not asked |  | Listed for reference; Panopta has no feed for it. |
| wi511-cameras | Not asked |  | Listed for reference; Panopta has no feed for it. |
| windy-webcams | Not asked |  | Listed for reference; Panopta has no feed for it. |
| world-news | Not asked |  | Listed for reference; Panopta has no feed for it. |
| world-radar | Not asked |  | A picture: it has no rows to count or rank. |
| worldcover | Not asked |  | A picture: it has no rows to count or rank. |
| worldpop | Not asked |  | A picture: it has no rows to count or rank. |
| youtube-live | Not asked |  | Listed for reference; Panopta has no feed for it. |
