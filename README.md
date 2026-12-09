# Panopta

A working name. A local 3D globe served by FastAPI. It opens on Esri satellite imagery, with NASA Blue Marble (served locally), OpenStreetMap and an outline basemap one click away, plus selectable countries, coordinates and map controls. Street view streams public vector tiles and requires no map account or key.

## Run locally

Install [uv](https://docs.astral.sh/uv/), then from this directory:

```sh
uv sync --locked
uv run fastapi dev --port 4173
```

Open [the 3D Earth](http://127.0.0.1:4173), [the classic MapLibre globe](http://127.0.0.1:4173/classic) or [the interactive API docs](http://127.0.0.1:4173/docs).

## 3D Earth (`/`)

A CesiumJS rebuild of the globe (`app/views/static/earth/`), using the same backend and all of its layers.

- **Terrain and imagery.** Re:Earth quantized-mesh terrain with no key (Cesium World Terrain with `CESIUM_ION_TOKEN`), and Esri World Imagery, Sentinel-2 cloudless, OpenStreetMap, dark or NASA Blue Marble as the base. Sunlight shades day and night from orbit, and imagery stays bright below 300 km.
- **3D buildings everywhere.** Every OpenStreetMap building near the camera is extruded from the OpenFreeMap vector tiles onto the terrain, in any city, with no key. Google Photorealistic 3D Tiles (`GOOGLE_MAPS_API_KEY` or `CESIUM_ION_TOKEN`) and Cesium OSM Buildings (`CESIUM_ION_TOKEN`) are switches under **Globe & 3D**.
- **Aircraft.** Every aircraft worldwide; the nearest 40 become 3D airliners. **Flight view** follows one in chase, cockpit or free camera, with a trail curtain from its OpenSky track and live altitude, ground speed, vertical speed and an altitude chart.
- **Imagery time machine** (⧗). Esri Wayback (every release since 2014), yearly Sentinel-2 mosaics, NASA HLS (30 m) and VIIRS daily imagery, and the newest low-cloud Sentinel-2 scenes over the camera. A before/after swipe divider compares any two of them. Planet monthly basemaps and Sentinel Hub band combinations and radar appear when their keys are set.
- **Director** (✎). Draw pins, paths and areas, measure distances, record camera shots and play them as a tour, or orbit a point. Save the whole scene (camera, layers, imagery dates, drawings, tour) as a file or a link.
- **Assistant** (✦ Ask, Ctrl+K). Type or speak "show wildfires in California", "follow BAW117 in cockpit" or "compare 2016 and 2025". OpenAI or Gemini turns the request into globe actions.
- **Optics.** Night vision, thermal, CRT and black-and-white post-processing.
- **API keys panel** (⚿). Lists every optional key, whether it is set, its tier (free, metered or paid), what it unlocks and where to get it (`GET /api/v1/keys`; values never leave the server).

## Explore

An opening screen stays up while the heavy pieces load: the map engine, the first satellite and terrain tiles, the 3D city and sky engines, and the first data of every layer that is on (and the buildings in view when a link opens at street level). It never waits more than 25 seconds, and **Open now** appears after 5.

Zoom in to load streets, parks, waterways, and place labels. At zoom 14.5 the 3D city rises: every OpenStreetMap building with game-style facades (floors and windows sized in meters, glass towers, offices, brick, render, stone and industrial styles, sky reflections by day and lit windows at night, following the real sun), set on the terrain. Where OpenStreetMap maps a building's roof shape and colours (domes, onion domes, gabled, hipped, pyramidal, skillion roofs; `building:colour`, `roof:colour`, materials), those buildings are drawn with their real shapes instead of a flat block. Zooming never moves, turns or tilts the camera by itself: scroll, trackpad and pinch zoom stay on the screen center, and you tilt with right-drag (Ctrl-drag) or the 3D button.

The page opens on your country, and the ⌂ button returns there; type `world` in the command bar for the whole globe. The country comes only from coarse hints, never from a location request: a country code passed on by a CDN in front of the server (Cloudflare's `CF-IPCountry` and similar headers), otherwise the browser's time zone, otherwise its language region. The 3D button turns tilt, terrain and buildings on or off where you are. A direct link can open a city by ID, for example [New York](http://127.0.0.1:4173/?city=new-york) (also `boston`, `paris`, `toronto`, `hong-kong`, `london`, `mumbai`, `singapore`, `tokyo`).

**Photorealistic 3D (Google).** With `GOOGLE_MAPS_API_KEY` (or `CESIUM_ION_TOKEN`) in `.env`, a **Photorealistic 3D (Google)** switch appears under World basemap. It draws Google's Photorealistic 3D Tiles over the map from zoom 11 and hides the OpenStreetMap buildings while it is on.

## Structure

- `app/main.py` assembles the application and mounts the static assets.
- `app/controllers/` handles page and REST routes, request handling, and HTTP responses.
- `app/models/` defines validated Pydantic response models.
- `app/services/` supplies globe configuration independently of the HTTP layer.
- `app/views/` renders the page and contains the template and browser assets.
- `app/core/` contains shared paths and API configuration.
- `app/data/` contains the bundled basemap.

The globe gets its configuration from `GET /api/v1/globe` and the country polygons from `GET /api/v1/countries`. The health check is `GET /healthz`. For future feeds, keep provider access in the service layer and consume its API from the browser.

## Basemap and renderer

The bundled GeoJSON comes from Natural Earth’s 1:110m Admin 0 Countries dataset, release [5.1.2](https://github.com/nvkelso/natural-earth-vector/blob/v5.1.2/geojson/ne_110m_admin_0_countries.geojson). The application uses a reduced set of attributes and the source’s default boundaries. [Natural Earth terms](https://www.naturalearthdata.com/about/terms-of-use/)

The imagery tiles are a local Web Mercator reprojection of NASA Earth Observatory’s [Blue Marble: Next Generation with topography and bathymetry](https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography-bathymetry/), July 2004, at 8 km/pixel. The imagery is a static world-scale mosaic.

Street detail uses [OpenFreeMap](https://openfreemap.org/) and [OpenMapTiles](https://openmaptiles.org/) with [OpenStreetMap](https://www.openstreetmap.org/copyright) data. The 3D city (`city.js`, `city-worker.js`) reads the same vector tiles in a Web Worker, builds one mesh per z14 tile and paints the facades in a shader, so nothing is downloaded for textures. Roof shapes and colours come from OpenStreetMap through Overpass (`GET /api/v1/buildings/landmarks/14/{x}/{y}`), cached in `.cache/landmarks/` for 30 days; the first visit to a tile can take up to a minute, and the plain buildings show meanwhile. Coverage and height detail vary by location. If the browser lacks WebGL 2, the map falls back to plain extruded blocks. If the street tile service is unavailable during initial loading, the globe keeps the world basemap visible.

Terrain relief uses [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen Terrarium), with [EOxCloudless](https://cloudless.eox.at/) imagery by EOX IT Services GmbH. The imagery contains modified Copernicus Sentinel data from 2016 and 2017 and is provided under [CC BY 4.0](https://cloudless.eox.at/documentation/faq). The terrain toggle switches between satellite imagery with elevation and the flat vector street map. Named peaks, roads, and landmarks come from the same OpenStreetMap-derived vector data. Buildings are footprint-based models with varying height coverage.

Aircraft and satellites in **Sky in 3D** are drawn on the GPU (`skygl.js`): positions, route bows, tails and glints move in shaders, so ten thousand flights stay smooth. [earcut](https://github.com/mapbox/earcut) (ISC) triangulates roofs; [three.js](https://threejs.org/) (MIT) and [3d-tiles-renderer](https://github.com/NASA-AMMOS/3DTilesRendererJS) (Apache-2.0) draw the Google tiles, bundled as `vendor/tiles3d.mjs` with the Draco decoder in `vendor/draco/` and loaded only when that switch is on.

The browser renderer is [MapLibre GL JS 6.21.0](https://www.npmjs.com/package/maplibre-gl/v/6.21.0). The distribution files and license are under `app/views/static/vendor/`.

## Optics and HUD

**Day and night** (on by default, under World basemap) shades the night side of the Earth from the Sun's real position, with civil, nautical and astronomical twilight and a warm glow along the terminator. It redraws every minute, and scrubbing the weather timeline moves the sunlight with it. The code is in `app/views/static/daynight.js`.

The **Optics** panel switches the globe between normal (EO), night vision (NV), thermal (FLIR, ironbow palette), CRT monitor, and noir looks. The filters apply to the map canvas only, so popups, cards, and panels stay readable. **Tactical HUD** overlays a UTC clock, active layer count, camera latitude, longitude, approximate altitude, heading tape, pitch, and zoom. Both settings are kept in the URL, for example [night vision with HUD](http://127.0.0.1:4173/?optics=nv&hud=1). The film grain, CRT flicker, and recording indicator stop when the system asks for reduced motion. The code is in `app/views/static/optics.js`.

## Commands, missions and shortcuts

The command bar at the top takes plain text: `go to Tokyo`, `40.7,-74`, `LAX`, `thermal`, `hud on`, `flights on`, `find hospitals`, `track UAL123`, `chase`, `passes iss`, `orbit iss`, `wind particles`, `play radar`, `radio`, `draw`, `measure`, `switch to esri`, `north up`, `share`, `reset`. Type `help` for more.

**Mark places and measure between them.** Type two or more places (`dallas and new york`, `paris, berlin and rome`, or `mark tokyo`) to drop lettered pins and frame them; `add sydney` adds one more. Then `distance` (or `how far`) draws the great-circle link between the pins in order, labels each leg in km and miles, and says the total and a rough flight time. `distance from dallas to new york` and `how far is tokyo from london` do both at once; `clear pins` removes them. A name that is itself one place (Trinidad and Tobago) still flies there.

**Missions** stages layers and a camera for a theme (space, air, environment, infrastructure, cameras, explore).

Keys: `1`–`5` optics · `H` HUD · `D` detection boxes · `T` track the selected item · `C` chase view · `I` what is in view · `W` animated wind · `N` north up · `/` command bar · `` ` `` frame rate · `Esc` close.

Share links carry the camera (`c=lat,lon,zoom,bearing,pitch`), basemap, optics, HUD, layers, detection, wind and a tracked target (`track=flights:icao-a1b2c3`).

## Tracking and inspection

Select an aircraft, vessel or satellite and press **Track**: the camera follows each update and draws a fading trail. **Chase view** tilts the camera behind the target along its course. **Nearby** lists features from every loaded layer within 25–1,000 km. Satellites get **Orbit** (one ground track) and **Passes here** (next 48 hours over the map center, with naked-eye visibility). **Sky in 3D** draws aircraft at their reported altitude and satellites at their orbital altitude and physical size, to the same scale as the globe, and each airline flight's route as an arc that climbs from the origin, holds the aircraft's altitude and descends to the destination (routes from Virtual Radar Server standing data, downloaded once a day). Satellite sizes come from published dimensions for large spacecraft, CelesTrak SATCAT radar cross-section for most others, and a typical size by object type otherwise; each card shows the size and its basis. At true scale even the ISS is far smaller than a pixel from any view the map allows, so objects under a pixel are drawn as a faint 1-pixel speck. The default **Look** is **Motion graphics**: routes become tall glowing bows that brighten toward each aircraft, light flows toward the destination, airports glow like city lights, aircraft lead comet tails, satellites trail the last 4 minutes of their orbit and a selected satellite shows its orbit as a ring. Satellites sparkle in their orbit regime's color, with the LEO, MEO and GEO shells outlined. Keep zooming out past the map's limit (scroll or the − button) to enter **space view**: the Earth shrinks to a dot inside every orbit shell, on a pitch-black background. Aircraft move at their real speed, so the motion is only visible when zoomed in; most worldwide positions come from an OpenSky snapshot up to about 20 minutes old, moved forward along each track. **True scale** switches to real heights and sizes, where satellites can be shown as markers and aircraft height exaggerated (×10, ×25, ×50).

## Weather motion

Radar, lightning and infrared layers show a timeline to scrub or play the last three hours of nowCOAST frames. **Animated wind** draws particles over the entire globe from NOAA's GFS 1° global 10 m wind field (the newest model run, nearest forecast hour), colored by speed. The server downloads the GRIB2 file from NOMADS, decodes it and caches it for an hour.

## Tools

The **Tools** panel holds:

- **Draw** areas, lines and pins with colors and names, saved in this browser, exportable as GeoJSON.
- **Measure** distance, perimeter and area on the curved Earth.
- **Import** GeoJSON, GPX or KML (or drop a file on the globe). Files are read in the browser.
- **Scenes**: record camera shots, play them as a flight, export and import scene files.
- **Imagery**: drape the newest low-cloud Sentinel-2 preview over the map center.
- **Walk / bike**: two-click routes with turn-by-turn steps and a camera fly-along.
- **Radio**: a dial across geolocated stations; the globe flies to each and plays it. Clicking a station on the map plays it too. Everything plays in the page through one player, with a round play/pause button at the lower right of the globe. Hover it to see the station; with the radio layer on, its location is ringed on the map.
- **Traffic sim**: vehicles on every road in view from city zoom. Their number and speed follow road class and the local time of day (slower at rush hour), colored green, yellow or red by speed, at 1× to 60×. With `TOMTOM_API_KEY` set, each road's speed comes from TomTom's live flow instead. Vehicle positions are always made up.
- **Viewsheds**: view cones for cameras that publish a heading.
- **Status**: each provider's last result since the server started.
- **Agent pins**: the shared annotation board.

## MCP server

Agents can use the globe through MCP. With the web app running:

```sh
uv run python -m app.mcp_server
```

It speaks stdio and offers `list_layers`, `get_layer_features`, `search_places`, `add_annotation`, `clear_annotations`, `satellite_passes`, `flight_route` and `provider_status`. Pins it adds appear on every open globe within a few seconds, and a pin with `fly` moves the camera. For Claude Code, register it with:

```sh
claude mcp add panopta -- uv run --directory /path/to/panopta python -m app.mcp_server
```

Set `GLOBE_URL` if the app is not on `http://127.0.0.1:4173`, and `ANNOTATIONS_TOKEN` on both sides to require a token for writing pins.

## Docker

```sh
docker compose up --build
```

The compose file publishes the app on `127.0.0.1:4173`, reads `.env` if present, and keeps the satellite element cache in a volume.

## Public data

Open **Data layers** on the right to enable map feeds. The **Source catalog** lists each provider's coverage, access terms, and whether the app can render it. Use **Find a place** to center regional aircraft, transit, weather, or street imagery. **Driving route** accepts two clicks on the map.

- [Browse aircraft over New York](http://127.0.0.1:4173/?city=new-york&layers=flights)
- [See Hong Kong traffic cameras](http://127.0.0.1:4173/?city=hong-kong&layers=hong-kong-cameras)
- [See Singapore traffic cameras](http://127.0.0.1:4173/?city=singapore&layers=singapore-cameras)
- [Watch live Delaware road cameras](http://127.0.0.1:4173/?c=38.99,-75.45,10,0,0&layers=delaware-cameras): red dots stream live video; Caltrans and Norway cameras do too
- [Watch live Maryland road cameras](http://127.0.0.1:4173/?c=39.28,-76.62,10,0,0&layers=maryland-cameras)
- [US weather alerts, airport delays and weather balloons](http://127.0.0.1:4173/?c=38,-95,3.5,0,0&layers=nws-alerts,airport-delays,sondes)
- [Global disasters, volcanoes and tsunami messages](http://127.0.0.1:4173/?c=20,0,1.5,0,0&layers=gdacs,volcano-alerts,tsunami)
- [Air quality sensors and radiation across Europe](http://127.0.0.1:4173/?c=50,12,4,0,0&layers=air-sensors,radiation)
- [Internet outages](http://127.0.0.1:4173/?c=20,20,1.5,0,0&layers=internet-outages) and [ships off Norway](http://127.0.0.1:4173/?c=63,8,4.5,0,0&layers=norway-ships)
- [Watch live news TV from around the world](http://127.0.0.1:4173/?c=30,20,1.6,0,0&layers=news-tv), parliament, music, sports and other channels from the **Live TV & radio** group, and the ISS card's **Watch live** button
- [Listen to live radio](http://127.0.0.1:4173/?c=52.37,4.9,8&layers=live-radio): about 22,000 stations at their location
- [Wildfire and volcano cameras](http://127.0.0.1:4173/?c=40,-125,3.5,0,0&layers=alertca-cameras,volcano-cameras)
- [Shared scooters and bikes in Paris](http://127.0.0.1:4173/?city=paris&layers=scooters)
- [Europe weather warnings and Canada alerts](http://127.0.0.1:4173/?c=52,-30,2.2,0,0&layers=europe-warnings,canada-alerts)
- [France fuel prices](http://127.0.0.1:4173/?c=46.6,2.4,5.5,0,0&layers=france-fuel) and [GB grid carbon by region](http://127.0.0.1:4173/?c=54,-3,5,0,0&layers=uk-carbon)
- Click any country for World Bank facts (population, GDP, life expectancy, electricity and internet access)
- [Live trains in Spain and Norway](http://127.0.0.1:4173/?c=50,5,3.5,0,0&layers=rail), [Washington ferries](http://127.0.0.1:4173/?c=47.8,-122.6,8,0,0&layers=wa-ferries) and [Autobahn warnings with German river levels](http://127.0.0.1:4173/?c=51,10,5.5,0,0&layers=autobahn,german-rivers)
- [Texas highway cameras](http://127.0.0.1:4173/?c=30.27,-97.74,10,0,0&layers=texas-cameras) and [Iceland road cameras](http://127.0.0.1:4173/?c=64.9,-18.6,5.5,0,0&layers=iceland-cameras)
- [Rain radar worldwide](http://127.0.0.1:4173/?c=30,10,2,0,0&layers=world-radar)
- [Wikipedia and photos around the Eiffel Tower](http://127.0.0.1:4173/?c=48.8584,2.2945,14,0,0&layers=wikipedia,commons-photos)
- [See Boston transit vehicles](http://127.0.0.1:4173/?city=boston&layers=transit)
- [See Panoramax and KartaView in Paris](http://127.0.0.1:4173/?city=paris&layers=panoramax,kartaview)

The tap/click inspector links each record to its source. A feature's observation time appears when the feed supplies it. A layer's **fetched** time reports when the app read the provider. An empty valid response, stale cached data, and a provider error have different status messages.

The [source inventory](DATA_SOURCES.md) includes API endpoints and coverage. All default adapters use keyless access. Optional keyed layers (Mapillary, OpenAQ, TomTom, YouTube, NPS, Windy, PurpleAir, eBird, Open Charge Map, OpenCelliD, 511 cameras) become live when their free keys are set in `.env`; see [FEATURES.md](FEATURES.md) for the full feature list. Open-Meteo-based layers use its free noncommercial endpoint. Public-source links can require a separate key, permission, or provider agreement. See **Source catalog** for those conditions.

## Configuration

Copy `.env.example` to `.env` to set optional keys, then start the server with `uv run --env-file .env fastapi dev --port 4173`.

**More live cameras.** Wisconsin, Georgia, Louisiana and Ontario publish live camera video through their 511 sites, which need a free developer key. Register on each site's developer page (for example [511wi.gov/developers/doc](https://511wi.gov/developers/doc)), put the key in `.env` as `WI511_API_KEY`, `GA511_API_KEY`, `LA511_API_KEY` or `ON511_API_KEY`, and restart. Until then each one is listed in the catalog with the key it needs.

**More keys, more layers.** Each of these free keys switches on a layer; until it is set, the Source catalog lists the layer with the key it needs: `YOUTUBE_API_KEY` (live YouTube streams near the map center), `NPS_API_KEY` (national park webcams), `WINDY_API_KEY` (Windy webcams), `PURPLEAIR_API_KEY`, `EBIRD_API_KEY`, `OPENCHARGEMAP_API_KEY`, `OPENCELLID_API_KEY`, `EIA_API_KEY` (US grid demand works without it on a shared demo key) and `RELIEFWEB_APPNAME`. `TOMTOM_API_KEY` adds the live flow layer and gives the traffic simulation real speeds.

**Photorealistic 3D tiles.** Google's [Photorealistic 3D Tiles](https://developers.google.com/maps/documentation/tile/3d-tiles) need a Google Cloud key with the **Map Tiles API** enabled (billing account required; Google's monthly free usage covers light personal use, check its pricing page). Put it in `.env` as `GOOGLE_MAPS_API_KEY`; the server passes tiles through `/v1/3dtiles/…` and adds the key itself, so it never reaches the browser. Alternatively a free [Cesium ion](https://ion.cesium.com/) token as `CESIUM_ION_TOKEN` streams the same tiles through Cesium ion (asset 2275207); that token is sent to the browser, so use one scoped to that asset. Google's terms require its attribution, which the footer shows while the tiles are on.

**Fresher worldwide aircraft.** Without an account, OpenSky allows about 100 worldwide downloads a day, so positions refresh every 20 minutes and are moved forward along each track in between. With a free account they refresh every 90 seconds: sign in at opensky-network.org, open **Account**, create an **API client**, and put its id and secret in `.env` as `OPENSKY_CLIENT_ID` and `OPENSKY_CLIENT_SECRET`. If the sign-in is rejected, the app falls back to anonymous access for an hour and logs a warning.
