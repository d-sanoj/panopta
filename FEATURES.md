# Feature list

A feature-by-feature comparison with [God's Eye View](https://github.com/bilawalsidhu/gods-eye-view).

> **December 2026:** This list includes legacy MapLibre features. See [the work queue](docs/TODO.md) for the latest verified Cesium additions and remaining parity work.

**Status:** ✅ in Panopta · 🔑 in Panopta, appears when you add a free account key · 💰 skipped: needs a paid key · ⏭️ skipped: other reason (given)

## Globe, camera and navigation

| Feature | What it does | Status |
|---|---|---|
| 3D globe | Rotating Earth with imagery, borders and a coordinate grid | ✅ |
| Basemap stack | Esri satellite imagery by default; switch to NASA Blue Marble, OpenStreetMap or Outline | ✅ |
| Street detail and 3D city | Vector streets, and every OpenStreetMap building with game-style shader facades (floors and windows in meters, six styles, sky reflections, lit windows at night by the real sun), set on the terrain | ✅ |
| Landmark roofs | OpenStreetMap roof shapes and colours (dome, onion, gabled, hipped, pyramidal, skillion…) built as real geometry, from Overpass, cached per tile for 30 days | ✅ |
| Opening screen | Holds the globe until the map engine, imagery, 3D engines and first live data are loaded (25 s cap, Open now after 5 s) | ✅ |
| Terrain relief | Elevation with satellite imagery at close zoom | ✅ |
| Photoreal 3D cities | Google Photorealistic 3D Tiles in CesiumJS, straight from Google with `GOOGLE_MAPS_BROWSER_KEY`, through this server's proxy with `GOOGLE_MAPS_API_KEY`, or via `CESIUM_ION_TOKEN` | 🔑 |
| Public textured 3D cities | Municipal 3D Tiles for Hong Kong, Helsinki and Lyon in the same globe as live layers | ✅ |
| Data Library | 96 searchable catalog entries. 54 are renderable by default, with additional supported entries available via provider opt-in | ✅ |
| Reset globe | One control back to the full Earth | ✅ |
| Tilt and north up | 3D on/off and a north-up reset. Zoom stays on the screen center and never tilts or turns the camera by itself | ✅ |
| Home country | Opens on the visitor's country (CDN country header, else time zone, else language region; no location request); ⌂ returns there, the `world` command shows the whole globe | ✅ |
| Keyless search | Coordinates, `geo:` URIs and bundled cities/airports fly without a geocoder; Photon after (with a 6 s cap, falling back to the bundled list) | ✅ |
| Mark places and distance | `dallas and new york` pins both; `distance` draws the great-circle link with km/mi and flight time on each leg; `clear pins` | ✅ |
| Share links | Camera, optics, layers, city mesh, imagery and drawings in a scene link | ✅ |
| First-run missions | Presets that stage layers and fly the camera (space, environment, explore) | ✅ |
| Faster worldwide aircraft (optional) | A free OpenSky account (`OPENSKY_CLIENT_ID`/`OPENSKY_CLIENT_SECRET`) refreshes worldwide positions every 90 s instead of every 20 min | 🔑 |
| Keyboard shortcuts | `1`–`5` optics, `H` HUD, `D` detection, `T` track, `C` chase, `I` in view, `W` wind, `N` north, `/` command, `` ` `` frame rate, `Esc` out | ✅ |

## Look and HUD

| Feature | What it does | Status |
|---|---|---|
| Day and night | Night side shaded from the Sun's real position, with soft twilight and a warm glow at the terminator; updates every minute and follows the weather timeline | ✅ |
| Optics modes | Night vision, thermal (FLIR), CRT looks over the live globe | ✅ |
| Noir optics | High-contrast black-and-white look | ✅ |
| Tactical HUD | Clock, camera telemetry and heading tape over the view | ✅ |
| Detection overlay | Screen-space boxes and IDs on visible contacts, with a density setting | ✅ |
| Frame-rate meter | On-screen FPS readout | ✅ |
| AI HUD summary | Five-word AI readout of the current view | 💰 OpenAI key |

## Tracking and inspection

| Feature | What it does | Status |
|---|---|---|
| Click-to-inspect | Card with source fields, photo and links for any feature | ✅ |
| Click-to-track | Camera locks on a moving contact and draws a fading trail | ✅ |
| Chase / cockpit view | Camera rides behind a tracked aircraft along its heading | ✅ |
| Nearby | Contacts within 25–1,000 km of the selected item, across loaded layers | ✅ |
| Inspect (context) | With nothing selected, summarizes what each active layer has in view | ✅ |
| Layer query filter | Filter contacts by text, altitude or speed (e.g. only Delta flights, above 40,000 ft) | ✅ |
| Satellite passes | Next rise, peak and set of a satellite over the map center, with visibility | ✅ |
| 3D fleet models | 125 procedural aircraft/ship/train 3D models near the camera | ⏭️ needs a 3D-model renderer |
| Heading arrows | Aircraft, vessels and trains draw as arrows turned to their reported course | ✅ |

## Movement layers

| Feature | What it does | Status |
|---|---|---|
| Live flights | Every tracked aircraft worldwide (OpenSky), live ADS-B near the view, with photo and registration lookup | ✅ |
| Flight routes | Every airline flight with a published route shows a raised 3D arc: it climbs from the origin, holds the aircraft's reported altitude and descends to the destination. The leg flown glows; the leg ahead is dashed. Selecting a flight highlights its route | ✅ |
| Sky in 3D | Aircraft at their true barometric altitude and satellites at their true SGP4 altitude and true physical size, all to the globe's scale and hidden behind the Earth. Sizes: published dimensions for large spacecraft (ISS 109 m, Tiangong, Hubble, Starlink), CelesTrak radar cross-section for most others, a typical size by type otherwise. Objects smaller than a pixel show as a faint 1-pixel speck. Optional markers and aircraft height ×10/×25/×50 for visibility. Adds an All active satellites layer (about 15,800). Drawn on the GPU, so about 11,000 aircraft with routes stay smooth | ✅ |
| Space view | Zooming out past the map's limit keeps going into space until the Earth is a dot, showing every orbit shell; the background is pitch black with no decorative stars | ✅ |
| Motion-graphics look | Default look: each route is a tall glowing bow (height grows with route length) that brightens toward the aircraft, with light flowing toward the destination; airports glow like city lights; aircraft are bright heads with comet tails. Satellites sparkle in their orbit regime's color (LEO cyan, MEO gold, GEO violet, high orbits pink), sized by physical size, with the LEO, MEO and GEO shells outlined and labelled; a selected satellite shows its orbit as a glowing ring. Switch Look to True scale for real heights and sizes | ✅ |
| Military flights | Worldwide military ADS-B traffic in amber | ✅ |
| Emergency squawks | Aircraft broadcasting 7500/7600/7700 in red | ✅ |
| GNSS integrity | Daily map of GPS interference hot spots (GPSJAM) | ✅ |
| Satellites by class | Stations, imaging, weather, GNSS, telecom, Starlink and debris, each toggled with a count | ✅ |
| Orbit rings | Ground track of one orbit for a selected satellite | ✅ |
| ISS | Space station position and NASA live video link | ✅ |
| Live vessels (AISStream) | Global AIS ships | ⏭️ AISStream closed new keys and shuts down 2026-12-31 |
| Baltic vessels | Keyless Fintraffic AIS | ✅ |
| Norway vessels | Ships along the Norwegian coast with course and speed, from the Norwegian Coastal Administration's Kystdatahuset web API | ✅ |
| Transit | 60 registered GTFS-Realtime feeds. Selecting an identified vehicle records a trail from incoming position fixes | ✅ |
| Vessel bridge and satellite ride | Bridge view follows an AIS or WSF position with course and speed. Satellite ride offers a nadir view | ✅ |
| Rail | Live trains: Amtrak, Brightline and Via (North America), Finland, Ireland, Spain (Renfe), Norway (Entur), Malaysia (KTMB) and Queensland | ✅ |
| Washington State ferries | Every WSF vessel in service with route, speed and heading | ✅ |
| German motorway warnings | Jams, hazards and closures on every Autobahn | ✅ |
| US airport delays | FAA ground stops, ground delays, arrival/departure delays and closures | ✅ |
| Airports | About 5,300 large and medium airports (OurAirports) | ✅ |
| Bikeshare | Nearest GBFS system's station availability | ✅ |
| Traffic simulation | Vehicles on every road in view from city zoom (11+): how many and how fast follow road class and the local time of day, with slower rush hours; green, yellow and red show speed; 1× to 60× | ✅ |
| TomTom daily budget | Stops fetching TomTom tiles after `TOMTOM_DAILY_TILES` (default 20,000) a day | ✅ |
| Live speeds in the simulation | With a TomTom key, each road takes its live relative speed from TomTom's vector flow tiles (proxied, refreshed every 2 minutes) | 🔑 `TOMTOM_API_KEY` |
| Finland road speeds | About 500 Fintraffic road sensors: 5-minute speed and vehicles per hour each way | ✅ |
| London road disruptions | TfL road works, incidents and closures | ✅ |
| Shared scooters and bikes | Live free-floating e-scooters, e-bikes and mopeds from about 960 GBFS systems near the map center | ✅ |
| Public GPS traces | GPS tracks uploaded to OpenStreetMap near the map center (historical) | ✅ |
| Live traffic flow | TomTom congestion colors, tiles proxied so the key stays on the server | 🔑 `TOMTOM_API_KEY` |

## Events, hazards and weather

| Feature | What it does | Status |
|---|---|---|
| Earthquakes | USGS quakes | ✅ |
| Natural events | NASA EONET events | ✅ |
| Fire perimeters | NIFC wildfire boundaries | ✅ |
| Active fires | NASA FIRMS satellite fire detections, last 24 h (keyless CSV) | ✅ |
| Cyclone advisories | NHC/CPHC storm centers and JTWC warnings | ✅ |
| Cyclone tracks and cones | NHC forecast tracks and uncertainty cones | ✅ |
| Rain radar, lightning, clouds | NOAA nowCOAST observations | ✅ |
| Weather timeline | Scrub and play the last 3 hours of radar, clouds and lightning | ✅ |
| Animated wind | Global NOAA GFS and ECMWF IFS wind particles with optional temperature or pressure colors | ✅ |
| Wind vectors and point weather | Model wind grid, current weather, air quality, METARs | ✅ |
| Air-quality stations | OpenAQ monitoring locations near the map center | 🔑 `OPENAQ_API_KEY` |
| Aurora, buoys, river gauges | NOAA and USGS observations | ✅ |
| US weather alerts | Active NWS warnings, watches and advisories drawn over their zones, colored by severity | ✅ |
| Global disaster alerts | GDACS earthquakes, cyclones, floods, volcanoes, droughts and wildfires, colored green/orange/red by expected impact | ✅ |
| Tsunami messages | Latest bulletins from the US Tsunami Warning Centers (NTWC, PTWC) | ✅ |
| Volcano alerts | US volcanoes above normal, colored by aviation color code (USGS) | ✅ |
| Weather balloons | Radiosondes in flight with altitude, climb rate and drift (SondeHub) | ✅ |
| Radiation readings | Latest Safecast Geiger-counter reading per device, last 24 h | ✅ |
| Air-quality sensors | About 9,000 citizen PM2.5/PM10 sensors, colored by US EPA band (Sensor.Community) | ✅ |
| Space missions | Upcoming launches with pad, rocket and mission details (Launch Library 2) | ✅ |
| Conflict events | GDELT event-file reports of physical violence | ✅ |
| Mapped news | GDELT geocoded news and local headlines | ✅ |
| Liveuamap / World News API | Paid or quota-bound news sources | 💰 Liveuamap paid; local news already keyless via Google News RSS |

| Germany weather warnings | DWD warnings by district | ✅ |
| Ireland weather warnings | Met Éireann warnings in force | ✅ |
| German river levels | About 690 live federal waterway gauges, low/normal/high | ✅ |
| Rain radar worldwide | RainViewer's global radar mosaic, every 10 minutes | ✅ |
| Geomagnetic storm level | Current Kp index and storm scale in the aurora layer's note | ✅ |
| Europe weather warnings | Countries with Moderate or worse warnings, from Meteoalarm | ✅ |
| Canada weather alerts | Environment Canada warnings, watches and advisories with areas | ✅ |
| England flood warnings | Environment Agency alerts and warnings in force | ✅ |
| Earthquakes (EMSC) | Last 24 hours, fastest in Europe | ✅ |
| Tide gauges | Latest water level at the 20 NOAA gauges nearest the map center | ✅ |
| PurpleAir sensors | 10-minute PM2.5 near the map center | 🔑 `PURPLEAIR_API_KEY` |
| Bird sightings | eBird reports from the last 3 days near the map center | 🔑 `EBIRD_API_KEY` |
| Ongoing disasters (ReliefWeb) | UN OCHA's list of ongoing disasters by country | 🔑 `RELIEFWEB_APPNAME` |

## Cameras and street level

| Feature | What it does | Status |
|---|---|---|
| Public road cameras | 16 official camera feeds (London, Singapore, Hong Kong, Finland, NSW, Norway, …) | ✅ |
| More camera regions | Austin, Caltrans, Tallinn, Oregon, Japan rivers and other keyless catalogs | ✅ |
| Live TV (11 layers) | About 5,000 public channels from iptv-org in groups: news, parliament, main channels, business, weather, sports, music, culture and documentary, kids, religious, entertainment. Regional channels sit in their state or city (from broadcast area, name or language), national ones at the capital; click to watch in the page. Film, series, classic-film, cartoon and comedy channels are left out, and a daily check hides streams that don't answer | ✅ |
| Live radio | About 22,000 internet radio stations with a location and a secure stream (Radio Browser); click to listen in the page. The last good station list is kept on disk for when the directory is down | ✅ |
| ISS live video | The ISS card has a Watch live button with NASA's live stream | ✅ |
| Wildfire cameras | About 1,200 ALERTCalifornia mountain-top cameras with heading | ✅ |
| Volcano cameras | About 240 USGS and FAA volcano cameras | ✅ |
| YouTube live streams | Geotagged live streams near the map center, playing in the card | 🔑 `YOUTUBE_API_KEY` |
| National park webcams | About 235 NPS webcams | 🔑 `NPS_API_KEY` |
| Windy webcams | Webcams near the map center with live and timelapse players | 🔑 `WINDY_API_KEY` |
| More road cameras | Texas statewide (about 4,200, TxDOT), Iceland (about 500), New Zealand (about 250) and Catalonia | ✅ |
| Photos nearby | Geotagged Wikimedia Commons photos around the map center, credited | ✅ |
| Live CCTV video | Live video in the camera card from Caltrans (about 2,200 cameras), Maryland CHART (about 550), DelDOT (about 370) and Norway (about 150); live cameras are red dots, and a click on a shared spot opens the live one | ✅ |
| 511 live cameras | Wisconsin, Georgia, Louisiana and Ontario 511 cameras with live video | 🔑 `WI511_API_KEY`, `GA511_API_KEY`, `LA511_API_KEY`, `ON511_API_KEY` (free) |
| Live HLS video | In-card live video where the agency publishes HLS | ✅ |
| Camera viewsheds | Estimated view cones where a camera publishes its direction | ✅ |
| Camera projection | Camera snapshots and live HLS on a plane in the globe with adjustable heading, pitch and range | ✅ |
| King County, Estonia and Houston | King County snapshots are keyless. Estonia needs a Tark Tee key. Houston needs external-display permission and an explicit opt-in | Configurable |
| Mapped ALPR cameras | License-plate-reader locations tagged in OpenStreetMap | ✅ |
| KartaView, Panoramax | Keyless street-level photos | ✅ |
| Mapillary | Street-level photos near the map center | 🔑 `MAPILLARY_CLIENT_TOKEN` |
| Google Street View | Interactive panoramas open in the camera panel | 🔑 `GOOGLE_STREET_VIEW_EMBED_KEY` |

## Infrastructure and places

| Feature | What it does | Status |
|---|---|---|
| Datacenters | 4,352 OpenStreetMap datacenters (bundled, ODbL) | ✅ |
| Dams | 706 OpenStreetMap dams (bundled, ODbL) | ✅ |
| Submarine cables | TeleGeography cable routes and landing points (fetched live) | ✅ |
| Internet outages | Countries with IODA connectivity outage signals in the last 6 h, with affected regions | ✅ |
| Mapped installations | OpenStreetMap military sites in view | ✅ |
| Restricted airspace | FAA prohibited and restricted areas | ✅ |
| OSM places | "find hospitals"-style place queries around the view, via public Overpass mirrors | ✅ |
| Shipwrecks, wildlife, buoys | Heritage wrecks, iNaturalist and Acartia sightings | ✅ |

| Country facts | Clicking a country shows its capital, income group, population, GDP, GDP per person, life expectancy, electricity and internet access (World Bank) | ✅ |
| Power plants | About 21,000 plants of 10 MW and more, colored by fuel (WRI, 2021) | ✅ |
| Wikipedia nearby | Articles about places within 10 km, with photo and summary | ✅ |
| Refugees on the country card | Refugees from and hosted by each country, and people displaced inside it (UNHCR) | ✅ |
| Aircraft feed backup | adsb.fi takes over live positions near the map center when adsb.lol fails | ✅ |
| GB grid carbon intensity | Carbon intensity and generation mix for each GB region this half hour | ✅ |
| Texas grid demand | ERCOT demand and spare capacity, every 5 minutes | ✅ |
| US grid demand | Hourly demand of about 45 balancing authorities (EIA) | ✅ (shared demo key; `EIA_API_KEY` for more) |
| Internet probes | About 15,700 connected RIPE Atlas probes | ✅ |
| France fuel prices | Live pump prices at about 9,800 stations, colored cheap to dear | ✅ |
| Street crime | Crimes within a mile of the map center, latest month (England, Wales, Northern Ireland) | ✅ |
| EV chargers | Open Charge Map locations near the map center | 🔑 `OPENCHARGEMAP_API_KEY` |
| Cell towers | OpenCelliD cell positions near the map center | 🔑 `OPENCELLID_API_KEY` |

## Audio

| Feature | What it does | Status |
|---|---|---|
| World radio | Geolocated stations from Radio Browser; clicking one plays it in the page, never a new tab | ✅ |
| Radio mini player | Round play/pause button on the globe; hovering names the station and, with the radio layer on, rings its location | ✅ |
| Radio tuner | Drag a needle across nearby stations; the globe flies to each and plays it | ✅ |
| SDR receiver | Plot aircraft from your own dump1090/readsb receiver on the local network | ✅ |

## Tools and authoring

| Feature | What it does | Status |
|---|---|---|
| Directions | Two-click driving route | ✅ |
| Walk and cycle routes, steps, fly-along | More profiles, turn-by-turn list and a camera flight along the route | ✅ |
| Draw | Area, line and pin annotations with colors and names, saved in the browser | ✅ |
| Measure | Distance and area readouts while drawing | ✅ |
| Import | Load your own GeoJSON, GPX or KML files onto the globe | ✅ |
| Scene director | Record camera keyframes, play them as a tour, export and import scene files | ✅ |
| Stories | Order scenes into chapters, add captions, play them back and share a chapter or story file | ✅ |
| Analysis workflows | Find cameras near the view or calculate the next pass of a satellite, with selectable results | ✅ |
| Recent imagery | Drape the newest low-cloud Sentinel-2 scene preview over the map center; pick from the last 45 days | ✅ |
| MCP server | Lets Claude and other agents query layers and add annotations to a shared canvas | ✅ |
| Provider status | Each provider's last result since start: answering, serving cache, or failing | ✅ |
| Agent pins | Shared annotation board: pins from the MCP server or the HTTP API appear on every open globe | ✅ |
| Docker | Dockerfile and compose file with a cache volume | ✅ |

## AI and voice

| Feature | What it does | Status |
|---|---|---|
| Talk to it (voice) | Live OpenAI WebRTC speech, captions and local map actions, with browser integration tested against a simulated provider | 💰 `OPENAI_REALTIME_API_KEY` |
| Chat | Typed AI chat with the same map actions | 💰 OpenAI key (Gemini free tier not used) |
| Command bar | Keyless typed commands: "go to Tokyo", "night vision", "turn on flights", "reset" | ✅ |
| Visual grounding | AI reads signage from a screenshot | 💰 OpenAI key |

## Not carried over

| Feature | Reason |
|---|---|
| Nepal flood scene | Bundled non-commercial dataset for one demo; the scene director covers the capability |
| Pinokio launcher | Platform-specific installer for the reference's Node stack |
| CCTV calibration gizmo | The projection plane has heading, pitch and range controls. Terrain-aware calibration is pending |
| Codex/ChatGPT OAuth voice | Tied to the OpenAI voice feature |
