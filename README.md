# Panopta

A live 3D globe served by FastAPI and drawn with CesiumJS: aircraft, ships, satellites, weather, hazards, cameras, news and live media from public feeds, on real terrain and satellite imagery, with an assistant that drives it by voice or text. Everything works without a key; optional keys add more (see the **API keys** panel).

## Run locally

Install [uv](https://docs.astral.sh/uv/), then from this directory:

```sh
uv sync --locked
uv run fastapi dev --port 4173
```

Open [the globe](http://127.0.0.1:4173) or [the interactive API docs](http://127.0.0.1:4173/docs).

### Local assistant

Open Panopta normally. The first local browser launch starts Ollama in the background and downloads
the default 2.5 GB Qwen3 model once. The Assistant shows setup status while the globe and keyless
commands are usable. On macOS, Panopta can fetch a pinned portable runtime into its user cache if
Ollama is missing. On Linux and Windows it starts an installed Ollama runtime or reuses one already
running. The model loads when a question needs it and unloads after a short idle period.

If Gemini or OpenAI keys are configured, the Assistant's provider menu also offers those models.
Local questions stay with Ollama, and live map feeds still use the network. Set `PANOPTA_LOCAL_AI=0`
to disable local setup or `PANOPTA_LOCAL_MODEL` to choose another local model (`qwen3:8b` is the tested alternative).

## The globe

The app lives in `app/views/static/earth/` and uses the backend's API for every layer.

- **Terrain and imagery.** Keyless terrain from [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen Terrarium), decoded in a worker pool (Cesium World Terrain with `CESIUM_ION_TOKEN`; Re:Earth as a fallback). The default base blends [EOxCloudless](https://cloudless.eox.at/) Sentinel-2 from afar with Esri World Imagery up close; Esri only, Sentinel-2, OpenStreetMap, dark and NASA Blue Marble are one click away. The view and about 100 km around it are fetched ahead while the camera rests, so panning, turning and zooming nearby draw from the cache.
- **3D buildings everywhere.** Under **Globe & 3D**, the keyless building layer renders Overture and OpenStreetMap footprints, building parts, heights, courtyards and roofs where mapped. Façades are generated. The Taj Mahal and Statue of Liberty stream from the Landmarks catalog as you approach. Google and Cesium building options are also available with their respective keys.
- **Aircraft.** Every aircraft worldwide; the nearest 40 become 3D airliners. **Flight view** follows one in chase, cockpit or free camera, with a trail curtain from its OpenSky track and live altitude, ground speed, vertical speed and an altitude chart.
- **Satellites** at their SGP4 positions, with orbits and a ride-along camera.
- **Sun, Moon and planets** at their true positions (off by default; switch under Air & space, or ask for one). Computed on the server with [Astronomy Engine](https://github.com/cosinekitty/astronomy) (VSOP87 and a full lunar theory, about an arcminute from JPL Horizons) and turned into Earth-fixed coordinates every frame, so they rise and set with the real sky. The Moon is a sunlit sphere showing its true phase; planets are named dots at their real distance. Click one for distance, light time, brightness and constellation, or ask "where is Mars?" (`GET /api/v1/sky?time=`).
- **Weather in motion** (Weather panel). **Animated wind** draws streaks drifting with NOAA GFS 10 m wind worldwide (press **W**); the field loads once and the streaks keep flowing as you turn the globe. Radar, lightning and infrared layers get a **timeline** to loop or scrub the last three hours in 10-minute frames.
- **Traffic simulation** (Transport panel). Below about 30 km, vehicles drive every road around the view: roads come from OpenStreetMap, set on the terrain in background workers; cars turn at junctions, keep to their lane and to one-way streets, follow the car ahead, and pass through tunnels unseen. Their number and speed follow road class and local rush hours, colored by speed, at 1× to 60×. With `TOMTOM_API_KEY`, each road's speed comes from TomTom's live flow. Vehicle positions are always simulated.
- **Recent imagery** (⧗, top of the panel; or ask "latest satellite image of Dubai"). Every satellite pass over the view in the last 30 days, newest first, as picture cards with date, satellite, resolution, cloud cover and how much of the view it covers: Sentinel-2 at 10 m ([Element 84 Earth Search](https://earth-search.aws.element84.com/v1), rendered into tiles by this server from each scene's true-colour COG on AWS Open Data with [rio-tiler](https://github.com/cogeotiff/rio-tiler)), NASA HLS Sentinel-2 and Landsat 8/9 at 30 m (found in NASA CMR, drawn from NASA GIBS) and VIIRS at 250 m (daily). It starts on the newest clear image at the finest detail; filter by cloud (≤50/20/10%) and resolution, click a card to drape it, or press A to swipe it against another. All keyless (`GET /api/v1/imagery/latest?bbox=w,s,e,n`).
- **Imagery time machine** (⧗). Esri Wayback (every release since 2014), yearly Sentinel-2 mosaics, NASA HLS (30 m) and VIIRS daily imagery. A before/after swipe divider compares any two of them. Planet monthly basemaps and Sentinel Hub band combinations and radar appear when their keys are set.
- **Directions** (➤). Driving, cycling and walking routes with turn-by-turn steps, or a flight arc for long trips, and a camera that can fly the route.
- **Director** (✎). Draw pins, paths and areas, measure distances, record camera shots and play them as a tour, or orbit a point. Save the whole scene (camera, layers, imagery dates, drawings, tour) as a file or a link.
- **Assistant** (✦ Ask, Ctrl+K). Type or say what you want to see or know: "show satellites over the USA", "mark the top two earthquakes", "flights over India and Pakistan in different colors", "which country has the most wildfires?", "put a volcano symbol on the five tallest volcanoes", "loop the radar". The local model, Gemini or OpenAI works on it with tools: it searches every layer, shows exactly what matched, and draws any mark, line, area, symbol or chart, also with code of its own that runs in a sealed worker. Your view moves only when you ask for it. [How it works](docs/ASSISTANT-WORKSPACE.md).
- **Optics.** Night vision, thermal, CRT and black-and-white post-processing.
- **API keys panel** (⚿). Lists every optional key, whether it is set, its tier (free, metered or paid), what it unlocks and where to get it (`GET /api/v1/keys`; values never leave the server).

**Links.** The globe opens with no layers on; `?layers=flights,gdacs` turns layers on; `?c=lat,lon,zoom,bearing,pitch` opens on a place (web-map zoom; pitch 0 looks straight down), for example [Tokyo](http://127.0.0.1:4173/?c=35.68,139.76,12,0,50); `?city=new-york` opens a preset city (`boston`, `paris`, `toronto`, `hong-kong`, `london`, `mumbai`, `singapore`, `tokyo`); `?wind=1` starts the wind. Director scene links carry everything else.

Keys: `/` search · Ctrl+K ask · hold Space to talk · `W` animated wind · `Esc` close.

## Structure

- `app/main.py` assembles the application and mounts the static assets.
- `app/controllers/` handles page and REST routes, request handling, and HTTP responses.
- `app/models/` defines validated Pydantic response models.
- `app/services/` supplies globe configuration and the data feeds independently of the HTTP layer.
- `app/views/` renders the page and contains the template and browser assets.
- `app/core/` contains shared paths and API configuration.
- `app/data/` contains bundled data (country and state outlines from Natural Earth, public domain, [terms](https://www.naturalearthdata.com/about/terms-of-use/)).

The globe gets its configuration from `GET /api/v1/globe`; country polygons are at `GET /api/v1/countries` and World Bank facts at `GET /api/v1/countries/facts`. The health check is `GET /healthz`. For future feeds, keep provider access in the service layer and consume its API from the browser.

The renderer is [CesiumJS](https://cesium.com/platform/cesiumjs/) (Apache-2.0), vendored under `app/views/static/vendor/cesium/`.

## MCP server

Agents can use the globe through MCP. With the web app running:

```sh
uv run python -m app.mcp_server
```

It speaks stdio; `--http 4174` serves the same tools at `http://127.0.0.1:4174/mcp`, for this computer only. There are
59 tools. A country or state is searched inside its border, and an answer says when its source does not cover the area:

- **Any layer:** `query_layer` (filter, rank, count, follow up), `describe_layer`, `run_workflow` (compare places,
  what is near events, an area brief), `select_region`, `select_radius`, `select_areas`, `read_selection`, `list_capabilities`.
- **An open map:** `connect_globe`, `control_globe`, `globe_state`, `disconnect_globe`. The person at the map presses
  "Connect another AI app" in Ask and gives you the code ([how it works](docs/ASSISTANT-WORKSPACE.md#connecting-another-ai-app-mcp)).

- **Air and space:** `aircraft_in_area` (with `military` and `group_by`), `find_aircraft`, `get_aircraft_track`,
  `get_aircraft_info`, `flight_route`, `get_flight_briefing`, `next_satellite_pass`, `satellite_passes`,
  `satellites_overhead`, `get_recent_launches`, `get_gnss_integrity`.
- **Sea:** `vessels_in_area`, `find_vessel`, `get_vessel_track` (trails are recorded while the app reads AIS).
- **Hazards and weather:** `get_earthquakes`, `get_active_fires`, `get_fire_perimeters`, `get_cyclones`, `get_alerts`,
  `get_weather`, `get_wind`, `get_air_quality`.
- **City:** `find_cctv_cameras`, `find_alpr_cameras`, `get_bike_share`, `get_transit_vehicles`, `get_traffic_flow`,
  `plan_route`, `places_nearby`, `search_places`, `find_radio_stations`.
- **Infrastructure:** `find_submarine_cables`, `find_infrastructure`, `find_military_installations`.
- **Briefs:** `situation_brief`, `military_awareness`, `get_regional_brief`, `get_news`, `get_recent_imagery`.
- **Globe:** `list_layers`, `get_layer_features`, `add_annotation`, `add_drawing`, `remove_annotation`,
  `clear_annotations`, `show_in_panopta` (a link to a view), `provider_status`.

Pins and drawings it adds appear on every open globe. For Claude Code, register it with:

```sh
claude mcp add panopta -- uv run --directory /path/to/panopta python -m app.mcp_server
```

Set `GLOBE_URL` if the app is not on `http://127.0.0.1:4173`, and `ANNOTATIONS_TOKEN` on both sides to require a token for writing pins.

## Docker

```sh
docker compose up --build
```

The compose file publishes the app on `127.0.0.1:4173`, reads `.env` if present, and keeps the satellite element cache in a volume.

## CI and releases

GitHub Actions (`.github/workflows/`) checks every push and pull request to `main`:

| Workflow | When | What |
|---|---|---|
| `ci.yml` | push, pull request | Ruff, `uv lock --check`, actionlint; Python tests with coverage; browser-module tests; a core set of end-to-end checks in headless Chromium against a keyless server; the Docker image must report healthy. |
| `nightly-smoke.yml` | nightly, on demand | The full end-to-end suite; screenshots kept 7 days. Never blocks a pull request. |
| `codeql.yml` | push, pull request, weekly | Code scanning for Python and JavaScript (public repositories only). |
| `security.yml` | push, pull request, weekly | pip-audit over the locked dependencies; gitleaks over the history. |
| `release.yml` | tag `v*`, on demand | Runs CI, then publishes `ghcr.io/<owner>/panopta` (amd64 and arm64, with provenance and an SBOM) and a GitHub release. |

Dependabot (`.github/dependabot.yml`) opens weekly updates for Python, Actions and the Docker base image.
To release: `git tag v0.2.0 && git push origin v0.2.0`.

Actions minutes are free and unlimited on public repositories (Settings → General → Danger Zone → Change
visibility). On a private repository they count against the account's monthly allowance and CodeQL is skipped.
`.env` is git-ignored and the workflows use no secrets beyond GitHub's own token: check `git log -p` for keys
before making the repository public, and rotate any key that was ever committed.

## Public data

Turn feeds on from the layer groups in the left rail, or search for a layer by name. Each layer's ⓘ lists its provider, coverage and access terms; **More sources** in each group lists the ones that need a key or are not built yet.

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
- [Live trains in Spain and Norway](http://127.0.0.1:4173/?c=50,5,3.5,0,0&layers=rail), [Washington ferries](http://127.0.0.1:4173/?c=47.8,-122.6,8,0,0&layers=wa-ferries) and [Autobahn warnings with German river levels](http://127.0.0.1:4173/?c=51,10,5.5,0,0&layers=autobahn,german-rivers)
- [Texas highway cameras](http://127.0.0.1:4173/?c=30.27,-97.74,10,0,0&layers=texas-cameras) and [Iceland road cameras](http://127.0.0.1:4173/?c=64.9,-18.6,5.5,0,0&layers=iceland-cameras)
- [Rain radar worldwide](http://127.0.0.1:4173/?c=30,10,2,0,0&layers=world-radar)
- [Wikipedia and photos around the Eiffel Tower](http://127.0.0.1:4173/?c=48.8584,2.2945,14,0,0&layers=wikipedia,commons-photos)
- [See Boston transit vehicles](http://127.0.0.1:4173/?city=boston&layers=transit)
- [Procedural Manhattan](http://127.0.0.1:4173/?buildings=1&c=40.712,-74.009,15,35,55), [Taj Mahal](http://127.0.0.1:4173/?buildings=1&c=27.17502,78.04209,16.7,0,64), and [Statue of Liberty](http://127.0.0.1:4173/?buildings=1&c=40.68925,-74.04455,16.1,315,65)
- [See Panoramax and KartaView in Paris](http://127.0.0.1:4173/?city=paris&layers=panoramax,kartaview)
- [Explore textured Hong Kong with public cameras](http://127.0.0.1:4173/?mesh=hong-kong&layers=hong-kong-cameras)
- [Open Delaware's live road cameras](http://127.0.0.1:4173/?c=39.16,-75.52,9,0,0&layers=delaware-cameras) and select a camera to project its feed onto the globe.

The tap/click inspector links each record to its source. A feature's observation time appears when the feed supplies it. A layer's **fetched** time reports when the app read the provider. An empty valid response, stale cached data, and a provider error have different status messages.

The [source inventory](DATA_SOURCES.md) includes API endpoints and coverage. All default adapters use keyless access. Optional keyed layers (Mapillary, OpenAQ, TomTom, YouTube, NPS, Windy, PurpleAir, eBird, Open Charge Map, OpenCelliD, 511 cameras) become live when their free keys are set in `.env`; see [FEATURES.md](FEATURES.md) for the full feature list. Open-Meteo-based layers use its free noncommercial endpoint. Public-source links can require a separate key, permission, or provider agreement. Each layer's ⓘ lists those conditions.

**Globe tools.** Data Library searches 96 maps and datasets, with terms and coverage for each one. Weather lets you switch between NOAA GFS and ECMWF IFS and color the globe by wind speed, pressure or temperature. Analysis Workflows finds cameras near the center and computes upcoming satellite passes. Stories captures reusable scenes with captions and chapter links. In Globe & 3D, `H` toggles camera telemetry and `D` toggles brackets on enabled map features.

## Configuration

Copy `.env.example` to `.env` to set optional keys, then start the server with `uv run --env-file .env fastapi dev --port 4173`.

**Local building data.** Set `OVERTURE_PMTILES_PATH` to a downloaded Overture-compatible z14 vector archive to render buildings from disk. The archive needs a `building` layer and may include `building_part`. Areas outside the archive have no procedural footprints. The landmark models are bundled. Other globe layers use their configured sources.

**Interactive Street View and realtime voice.** Set `GOOGLE_STREET_VIEW_EMBED_KEY` for the Cameras drawer's panorama. Use a Google Cloud browser key restricted to your application's HTTP referrers and the Maps Embed API. Set `OPENAI_REALTIME_API_KEY` to enable live voice in a loopback browser session. The server keeps the long-lived OpenAI key and supplies short-lived session credentials.

**More live cameras.** Wisconsin, Georgia, Louisiana and Ontario publish live camera video through their 511 sites, which need a free developer key. Register on each site's developer page (for example [511wi.gov/developers/doc](https://511wi.gov/developers/doc)), put the key in `.env` as `WI511_API_KEY`, `GA511_API_KEY`, `LA511_API_KEY` or `ON511_API_KEY`, and restart. Until then each one is listed under **More sources** with the key it needs.

**More keys, more layers.** Each of these free keys switches on a layer; until it is set, **More sources** lists the layer with the key it needs: `YOUTUBE_API_KEY` (live YouTube streams near the map center), `NPS_API_KEY` (national park webcams), `WINDY_API_KEY` (Windy webcams), `PURPLEAIR_API_KEY`, `EBIRD_API_KEY`, `OPENCHARGEMAP_API_KEY`, `OPENCELLID_API_KEY`, `EIA_API_KEY` (US grid demand works without it on a shared demo key) and `RELIEFWEB_APPNAME`. `TOMTOM_API_KEY` adds the live flow layer and gives the traffic simulation real speeds.

**Photorealistic 3D tiles.** Google's [Photorealistic 3D Tiles](https://developers.google.com/maps/documentation/tile/3d-tiles) need a Google Cloud key with the **Map Tiles API** enabled (billing account required; Google's monthly free usage covers light personal use, check its pricing page). Put it in `.env` as `GOOGLE_MAPS_API_KEY`; the server passes tiles through `/v1/3dtiles/…` and adds the key itself, so it never reaches the browser. Alternatively a free [Cesium ion](https://ion.cesium.com/) token as `CESIUM_ION_TOKEN` streams the same tiles through Cesium ion (asset 2275207); that token is sent to the browser, so use one scoped to that asset. Google's terms require its attribution, which the footer shows while the tiles are on.

**Fresher worldwide aircraft.** Without an account, OpenSky allows about 100 worldwide downloads a day, so positions refresh every 20 minutes and are moved forward along each track in between. With a free account they refresh every 90 seconds: sign in at opensky-network.org, open **Account**, create an **API client**, and put its id and secret in `.env` as `OPENSKY_CLIENT_ID` and `OPENSKY_CLIENT_SECRET`. If the sign-in is rejected, the app falls back to anonymous access for an hour and logs a warning.
