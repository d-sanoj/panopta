# Panopta handoff

Written December 2026 so another agent (Codex) can continue without the earlier conversations.
Start with `AGENTS.md` (rules and commands), then this file, then `docs/TODO.md` (the work queue).
Last brought up to date on December 22, 2026. Dated reviews and earlier handoffs are in `docs/archive/`; read
them as history, not as the current state.

## What the product is

A browser globe at `/` (CesiumJS, real terrain and imagery) showing live public data: about 400 layers
(aircraft, ships, satellites, weather, quakes, fires, cameras, news, radio, infrastructure, transit, rail,
routes and trails; `GET /api/v1/layers` lists them, with data, tile and reference rows told apart by `mode`),
plus tools: control by any MCP client, recent satellite imagery, an imagery time machine with a swipe compare,
directions, traffic simulation, weather animation, camera
viewsheds and the Sun, Moon and planets at true positions. The owner's goal is parity with the best open
globes. Panopta keeps its FastAPI and Cesium architecture. The Data Library adapts the upstream catalog
under its MIT notice and preserves provider terms. `FEATURES.md` still has rows written for the old 2D
(MapLibre) page; re-auditing it against the globe is an open item in `docs/TODO.md`, which also has the
current parity status.

## December 9 integration

- Camera stills and HLS video can project in the Cesium scene. King County has live snapshots.
  Houston needs permission and an opt-in. Estonia's Tark Tee needs a registered key. Google Street View
  uses the optional Maps Embed browser key. See `.env.example` for the variables.
- The Data Library has 94 entries and 93 renderable by default. Entries whose terms ask for an operator opt-in are
  on unless `MAP_LIBRARY_OPT_IN` says otherwise (`none`, or a comma-separated list of IDs). City mesh choices are Hong Kong, Helsinki and Lyon.
- Weather supports global GFS and IFS wind with temperature and surface-pressure fields. Transit has 60
  registered providers and a trail for the selected vehicle.
- View context, shared annotations, camera-radius and satellite-pass workflows, cockpit, vessel bridge,
  satellite ride and feature labels are wired into the globe. `scripts/smoke.py` contains individual checks and writes screenshots to `scripts/out/`. After a failed
  check the next one starts on a fresh page. The globe draws only on request: anything that needs frames to finish
  (tiles being unpacked, a moving layer) must hold a pace in `earth.governor` and let it go when done.
- A city, national or worldwide 3D model that refuses, takes over 30 s or keeps failing tile by tile is replaced by the
  generated buildings (`unavailable` and `standInHere` in `scene.js`). City and national models are tried again every two
  minutes while the camera moves there.

## December 9 second pass (parity gaps)

- Overture buildings (keyless PMTiles reader, disk cache) where OSM is thin; procedural aircraft
  (9 kinds) and ship (7 kinds) glTF models chosen from ICAO type, ADS-B category and AIS ship type;
  ships near the camera become models at the sea surface (`fleet.js`).
- Satellites get their own spacecraft's model where one is published, else one of their kind (`spacecraft.js`). Wind turbines,
  power stations, dams, data centres, buoys, gliders, floats, icebergs, wrecks, balloons and waiting rockets become models near
  the camera (`sitemodels.js`, on the pool of `fleet.js`). `model-card.js` shows the same model in the info card. Files are in
  `static/models/space/` and `sites/`, in metres, nose along +X and top along +Y, with their credits inside; after adding one,
  run `scripts/model_credits.py`.
- `robust.js`: device budget (tile caches and model counts by memory/cores), retrying imagery and terrain
  requests, and a frame-rate monitor that steps detail down and back up.
- Eight interface languages with a picker (`i18n.js`, `i18n/*.json`), right-to-left Arabic.
- Keys panel can test and save keys to `.env` from this machine only (`key_store.py`).
- Pointer context; shared drawings and an event stream on the annotation
  board; share links restore searches and the selection; cockpit moving map and weather briefing.
- `uv run pytest` (about 950 tests, network blocked) and new smoke checks for each of the above.

## Parity, Tier 1 (December 9–10)

One commit per item, author Sanoj D, never pushed. Each has a smoke check.

| Item | Commit | What |
|---|---|---|
| 1 Fleet models | d8c786b | Transit vehicles (tram, bus, articulated bus, ferry) join aircraft and ships as procedural GLBs adapted from MIT-licensed models. |
| 2 MCP tools | f3fe842 | 47 tools in `app/mcp_server.py`; `/aircraft/search`, `/vessels/{id}/track` (in-memory trails, `tracks.py`). |
| 3 Smart layers | b20c49f | `smart.js`: layers switch on and off by altitude band with hysteresis, coverage boxes and a budget; every visit starts with it off; "auto" chips pin. |
| 4 Detection | f114fd3 | `tactical.js`: density stops 0–100 with per-kind budgets, HUD band and track count, FPS meter. |
| 5 Import, spotlight, roofs | c8646f9, 06abefd | `geoimport.js` (GeoJSON/GPX/KML/KMZ read in the browser, no remote fetches, limits); `spotlight.js` ("highlight Delta flights"); domes, onions, pyramids, gabled, hipped and skillion roofs from `/buildings/landmarks` in `buildings.js`. |
| 8 Shortcuts | fa949a3 | `shortcuts.js` owns every single key; `?` panel and a status-bar button. |

Items 6 and 7 of the brief (spotlight and import) were folded into item 5's commits. The look of the
smart switch, density control, import list, spotlight pill and shortcuts panel is a placeholder in
Panopta's current style; the owner decides the design.

Not verified: first-time landmark fetches (Overpass was busy during testing, cached tiles were used);
smart layers over a long real flight; KMZ files with ZIP64 or encryption are refused by design.

## Parity, Tier 2 (December 10)

Same rules as Tier 1: one commit per item, author Sanoj D, never pushed, a smoke check each.

| Item | Commit | What |
|---|---|---|
| 10 World clock | 8459930 | `clock.js`: scrub the time of day for sun, satellites and radar; L opens it; "rewind 3 hours" in the command bar. |
| 11 Stories player | 3a26957 | Removed December 22: the Stories panel, the story player and its six guided tours. |
| 12 Satellite swath | 8a7bd92 | `sensors.py` (62 imaging sensors), `/satellites/{norad}/orbit`, `swath.js` ground bands. |
| 13 Classified satellites | d8c1258 | `sat-classified` from amateur observers' element sets (mmccants.org), disk cache, 12 h refresh. |
| 14 ISS telemetry | cf391ef | Lightstreamer relay, on by default for personal use (`ISS_TELEMETRY_ENABLED=0` switches it off); panel from the ISS card and the "ISS live telemetry" layer. |
| 9 Languages | ba62613 | 15 interface languages (adds he, it, pt, ru, sv, uk, zh-Hant). |
| — | 4b6b15c | Fix: an empty `OVERPASS_URLS` in .env no longer disables every Overpass layer. |
| 15 Military context | 0341fff | `/awareness`: military aircraft, vessels and installations within 250 km; M or a card action. |
| 16 Drone airspace | c33cd26 | FAA layers and `/drone-airspace/check` ("Can I fly here?", U), DC FRZ and SFRA rules. |
| 17 Sea marks and pistes | 4493e3c | Verified over Rotterdam and Zermatt; ODbL and CC BY-SA credits. |
| 18 First-run missions | fda74a5 | Removed December 22: the "Where to start" card no longer shows on a first visit. |
| 19 Command bar | 6357402 | Removed: `commands.js` read plain commands without a model. The search box now finds places and switches one layer (`basic.py`). |
| 20 Radio tuner | d2d189f | `radiotuner.js`: the Live radio stations in view on a dial with tuning static; R, [ and ]. |
| — | c8b7cbd | Fix: Live radio skips Radio Browser mirrors that answer with an empty list (it was empty for 12 h). |
| 21 CCTV gizmo | 4d3cd29 | `cctvgizmo.js`: drag rings, arrows and knobs on a camera to set heading, pitch, position, mast, range and FOV. |

Placeholder look for every new panel (tuner, gizmo, drone check, awareness panel); the owner decides
the design.

ISS telemetry was off at first; since December 22 it is on by default for personal use. All 14 locales were
completed on December 22 (every string in `en.json`); new strings stay English until they are translated
(`scripts/extract_strings.py` reports coverage).

## Parity, Tier 3 (December 10)

Same rules: one commit per item, author Sanoj D, never pushed, a smoke check each. Nothing here spends money
unless the owner adds a key; every key path has a daily or per-hour cap and readable errors without the key.

| Item | Commit | What |
|---|---|---|
| 24 Analyst queries | d5abcad | Replaced by the `query_data` tool that connected apps use. |
| 23 Realtime voice | e418c4b | Removed December 22 with the built-in assistant. |
| 25 Data Library | 7eef2bb, a0756eb | User entries from `MAP_LIBRARY_DIR`, GeoJSONL, GeoParquet (range reads, partition index), terrarium relief (`relief.js`). |
| 26 Scene data packs | 559c757 | Removed December 22 with the Director panel (drawings, camera tours, packs, scene files). Share links and the orbit key now use `scenes.js`. |
| 27 Cyber Sonar | 68f28c2 | `sonar.js`: sweep over up to 900 contacts; S or "sonar on"; still under reduced motion. |
| 28 GhostMaps | d3730a8 | Six S2 Underground products as `ghostmaps-*` layers, commit-pinned, CC BY-NC-SA on every layer. |
| 29 Performance | 61271c4 | `scripts/perf.py` and `docs/PERFORMANCE.md` (startup 2.7 s, 60 FPS moving, 0 at rest; relief tiles are the next target). |
| LiveUAMap | acd0ae4 | `conflicts-live`, only with `LIVEUAMAP_API_KEY`; one read per 5 min, `LIVEUAMAP_DAILY_READS` (300). |
| WebUSB SDR | d205efe | `adsb.js` + `sdr.worker.js` + `sdr.js`: decode ADS-B from an RTL-SDR dongle in the browser (Air & space drawer); vendored `@jtarrio/webrtlsdr` driver (Apache-2.0). |
| Street View | a65a945 | Keyless Google Maps link; Maps Embed (free) after consent; nearest panorama via the free metadata lookup (`/streetview/nearest`). |
| Boot sequence | 3c46478 | `boot.js`: timed stages, slow-stage hints, readable failures; `#splash[data-stage]`, `--boot-progress` for styling. |
| Translations | 23694ce | 114 new strings; all 14 locales at 851/851 (machine translation). |

Placeholder look for every new panel (SDR panel, Street View consent, sonar); the owner decides the design.
The boot sequence adds no markup or CSS: the owner's own splash work was left as it is. The logo is now
`earth/panopta.svg` and `earth/panopta-loading.svg`; the unused `panopta-monogram.webp` was deleted on
December 22.

Not verified, and why:
- Real hardware and paid services: no RTL-SDR dongle is attached (the decoder was checked on reference
  messages and synthesized samples); no Liveuamap or Google keys on this server (both checked against mocked
  answers, and the Street View consent flow with Google stubbed out).
- HackRF support is not included in the browser SDR.

## Open data sources (December 11)

Every source here is keyless. Each has unit tests (`tests/test_data_sources.py`, `tests/test_data_source_routes.py`,
`tests/js/data-sources.test.mjs`) and a smoke check.

| Source | Where | How |
|---|---|---|
| PLATEAU, 3DBAG, swissBUILDINGS3D | `services/building_tilesets.py`, `globe.py` city meshes, `coverage.js`, `scene.js followNationalBuildings` | Load by themselves below 25 km inside a country outline (`NATIONAL_HEIGHT`), and go above 37.5 km or outside it. PLATEAU's LOD2 and LOD1 composites are merged on the server (`/buildings/plateau/tileset.json`). Switch: "Official national buildings". |
| Open Buildings 2.5D heights | `services/building_heights.py`, `s2cell.py`, `buildings.js readHeights` | z14 grid of heights (gzip uint16 dm) from the 2023 rasters; used when OSM has no height or levels. Disk cache `.cache/open-buildings`. |
| 1 m lidar terrain | `services/elevation.py`, `terrain.js` | Two extra terrain levels (to 15) in the US (3DEP exportImage) and NZ (LINZ COGs on AWS, Topo50 sheets), encoded as Terrarium. Disk cache `.cache/terrain-lidar`. |
| DGT cameras | `feeds/cameras.py spain_dgt` | Layer `spain-cameras`, DATEX II DevicePublication. |
| NDW speeds | `feeds/ndw.py`, `traffic.js matchSensors` | Layer `ndw-speeds`; `/traffic/ndw` for the simulation, which drives roads within 60 m of a sensor (same direction on one-way roads) at the measured speed. Site table cached a day on disk. |
| AccessAIS replay | `services/ais_replay.py`, `aisreplay.js` | Drop a CSV, Parquet or zip extract on the globe: replay bar, 15-minute wakes. Plus layer `ship-transits` (NOAA counts). |
| GEBCO | catalog `ocean-floor`, `scene.js setSeafloor` | Colour layer, and "Sea floor in 3D" (Terrarium bathymetry, which is ETOPO1). |
| GloFAS | catalog `glofas-*`, `flood-hazard-100y` | WMS layers. |
| WorldPop, WorldCover | `services/rasters.py`, `/population`, `/tiles/worldpop`, `/tiles/worldcover` | WMS proxy (no CORS upstream), counts by radius (action `population_near`), and land cover rendered from the AWS COGs. |

Limits found, so nobody chases them again:
- NOAA's daily raw AIS zips all return 404 now (the index pages are stale); replay works from an AccessAIS
  extract the user downloads and drops in.
- LINZ's own tile service needs a key at most zooms; the public COGs on AWS do not.
- The GloFAS API needs a Copernicus account; its WMS does not.
- Terrascope's WorldCover WMTS resets connections from here; the AWS COGs work.

## Open data round (December 13, branch `duetedits_feature`)

Forty new layers from the open data list, the 3D trees and animated water taken out, and a set of layer
fixes. Every new layer is keyless; DATA_SOURCES.md lists each one with its provider and refresh.

Where the code is:

| Module | Layers |
|---|---|
| `feeds/datasets.py` | Shared helpers: CSV tables with folded headers (`table`, `column`), time parsing, Maidenhead grid squares. |
| `feeds/aviation_hazards.py` | SIGMETs, G-AIRMETs (AWC), gliders (OGN), pilot reports (opt-in). |
| `feeds/space_events.py` | Fireballs (JPL), meteors (GMN), SatNOGS stations, astronaut photos, the Moon, solar storms (DONKI), neutrino alerts (IceCube via AMON), magnetic poles (NOAA WMM), ionosphere (opt-in). |
| `feeds/disasters.py` | Copernicus EMS activations, NSW fires, avalanche danger, US Drought Monitor, Japan and New Zealand quakes, NZ volcanoes, smoke plumes (opt-in). |
| `feeds/power.py` | Europe power mix (Fraunhofer ISE's Energy-Charts), wind turbines (USWTDB, local, zoom 8+). |
| `feeds/networks.py` | Radio spots (PSKReporter), Tor relays, BGP route collectors. |
| `feeds/seas.py` | Argo floats, marine forecast, ocean gliders, marine life (OBIS), ports, icebergs. |
| `feeds/heritage.py` | Meteorite landings, ancient places (Pleiades), languages, night-sky brightness. |
| `feeds/noncommercial.py` | Personal-use layers: bird song (BirdWeather), internet censorship (OONI), magnetic observatories (INTERMAGNET), neutron monitors (NMDB), hydrothermal vents (InterRidge, bundled), weather stations (Meteostat), whale-listening buoys (WHOI via MARACOOS), food insecurity (FEWS NET), gravitational-wave alerts (GraceDB). |
| `catalog.py` (end of file) | Registration, the `switch()` helper for opt-in sources, `wms_3857()` for WMS servers that need a Web Mercator bbox, four tile layers (coral bleaching, Africa water and crops, Roman empire) and the "Not built:" references. |
| `earth/heights.js` | Draws what sits above the ground: meteor streaks at their height and wind turbine masts with a rotor ring. |
| `services/positions.py` | Every position of the 15 layers that load only near the view but whose list of places is known (`clusters` in the catalog). `GET /layers/{id}/positions`, with how far the layer's own answer reaches, so nothing is drawn twice. |
| `earth/farpoints.js` | Those positions as points, and which of them the loaded layer replaces. `layers.js` draws them as clusters (`st.far`): `clusters="all"` stays clusters near the ground too, `"beside"` is then drawn in the layer's own way. |
| `services/overviews.py` | What any other such layer shows from far away: named places (its own, else well-known cities) and the outline of the area it covers. `GET /layers/{id}/overview`. |
| `earth/whereabouts.js` | Draws those marks and outlines, flies to them, and tells the layer list when a layer is out of view ("Show me"). |
| `earth/photo-tiles.js` | Aerial photo tiles: kept in the browser (5,000 pictures, 60 days), ready-made USGS pictures while a slow US service draws, and the watch that names a source that is down. |
| `earth/layermodel.js` | Pure functions the renderers share: imagery bands, tile URL templates, redraw signatures, the icon grid. |

Removed completely: `vegetation.js`, `water.js`, `services/vegetation.py`, the `/vegetation` route, the water mask
(`data/water-mask.bin.gz`, 903 KB) and its build script. `tests/test_removed_features.py` keeps them out.

Layer fixes:
- Dated imagery (time machine) was ordered below the basemaps and never showed; imagery now goes into named bands
  (`layermodel.BANDS`).
- Crossfading tile layers leaked a frame listener each time a fade was cut short.
- The redraw check compared only feature count and ids, so a changed magnitude or colour did not redraw.
- Lifting icons near the camera walked every icon each frame; a grid now finds the visible ones.
- Point layers that colour each feature with `_color` (power plants) were drawn in the layer colour.
- FeedClient's cache is pruned by age and size (`CACHE_ENTRIES`).

Opt-in sources (off unless their variable is `1`; each is in `.env.example`): pilot reports
(`AWC_PIREPS_ENABLED`), ionosphere (`GLOTEC_ENABLED`) and smoke plumes (`HMS_SMOKE_ENABLED`). They are off because
their endpoints could not be confirmed from the build machine. The fourteen sources left out are in
DATA_SOURCES.md under "Checked and not built", each with its reason.

Traps found this round:
- `space.js` claims any layer whose features carry "Altitude (km)"; use another key for heights.
- Big tables (meteorites, Pleiades, languages, night sky, Argo, ports, meteors) parse in a worker thread
  (`asyncio.to_thread`); parsing them on the event loop stalled every other request for up to 2 s.
- DONKI answers from `ccmc.gsfc.nasa.gov`; `kauai.ccmc.gsfc.nasa.gov` is only the fallback.
- IceCube's AMON notices write dates as YY/MM/DD (`space_events.amon_time`).
- ERDDAP's WMS 1.1.1 wants `srs=EPSG:4326` with a lon/lat bbox: the template token `{bbox-epsg-4326}` makes
  `layers.js` use a geographic tiling scheme.

## December 18 to 22 (branch `duetedits_feature`)

- **The built-in assistant was removed on December 22** (chat, voice, the local and cloud models, their keys and the
  sandbox for code they wrote). Any MCP client connects instead and has the same tools; the yellow MCP button
  shows the prompt. See [Connecting through MCP](CONNECT-THROUGH-MCP.md). `tests/test_removed_assistant.py` keeps it out.
- **A connected app writes its own visuals (December 24, the owner's choice).** `draw` and `show_results` are gone; `run_code` runs
  its JavaScript in a sandbox. It is asked to start one specialist per kind of data (`services/specialists.py`), on a model it picks.
  It can ask for one event or journey in layers (`flight_paths.py`, `quakes.py`, `disasters.py`, `weather_field.py`) and look at a picture of its work
  (`see_globe`). What it draws opens detail cards. **Clean map** (`clear.js`) empties the map, with an undo; clean view moved to the map controls.
- **One position for each aircraft.** Reports say when they were true (`_at`), and `air.js` keeps the newest of each aircraft (`hear`). Its
  symbol, a connected app's drawing, the selection mark and flight view all move from that one. What the person flies along with has no
  second mark: `project` in a drawing's code leaves it out until they leave.
- **Buildings** stand on the drawn ground (`building-ground.js`), heights come from data before guesses
  (`estimateHeights` in `building-mesh.js`), and the destination's buildings are prepared during a flight.
- **Layout:** desktop only; glass pill rows at the top and bottom edges, one search bar with the MCP pill,
  the workspace dock and map controls in one row. New logo (`panopta.svg`, curling `panopta-loading.svg`;
  `busy.js` curls the corner mark while something loads, and lets it finish its round). The curling one has no
  filter, which browsers draw in coarse pixels: `scripts/build_loading_logo.py` turns the drawing `scripts/panopta-curl.svg`
  into one plain outline for each frame. Run that again after changing the drawing.
- **Things that move** share one frame time (`motion.js`). Near the camera, satellites (`space.js`) and aircraft (`air.js`)
  are placed in every frame, the rest a few times a second; the drawing rate follows how fast the nearest crosses the screen.
  A selected satellite and its line both come from `orbit-path.js` (six-point curve through the server's samples), so the
  line runs through it; a new stretch is fetched before the samples end. A new aircraft report is eased in (`easeFrom`),
  and the flown line always ends at the aircraft. After a refresh the ring finds its thing again with `same-thing.js`.
- **Bundled data refresh** (`app/services/refresh/`, status at `GET /api/v1/data/refresh`): cities, airports,
  landmarks, cameras, transit feeds and the map library's provider checks are rebuilt into `.cache/data`.
  **Refresh data**, the pill beside MCP (`refresh.js`, `services/refresh/manual.py`), runs it at once in the same kind of
  child process, after refreshing the layers on the map. A modal box shows each source and holds the page until it is over
  or cancelled. A source read lately (a thirtieth of its interval) is not asked again. **Clean map** is the × in the map controls.
  **Named landmarks** are refreshed weekly by what changed (`named_landmarks` in `refresh/places.py`): the places edited
  since `meta.through`, plus every current id so that deleted ones go. Every 180 days the whole list is read, in bands.
- **New map layers:** rail (OpenStreetMap, BTS, OpenRailwayMap styles), airfields and runways, bus and ferry
  routes, FAA airspace, pipelines, cables, official boundaries, Waymarked Trails, CyclOSM, OpenTopoMap and the
  World Bank shipping density map (`feeds/ways.py`, `feeds/gtfs_routes.py`, drawn by `ways.js`).
- **Count and average views** are nested round bubbles on a fixed tile grid that split as you zoom.
- **Removed on December 22:** the classic layers bar (the topic sidebar is the only one), the 11 iptv-org TV
  layers, the Director panel (drawings, camera tours, scene packs, scene files), Stories and the six guided
  tours, the first-visit "Where to start" card, and the AISStream, APRS, Grid carbon worldwide and duplicate
  NYC and Florida camera rows. Share links and the orbit key use `scenes.js`. `tests/test_removed_director.py`
  keeps the removed code out.
- **Fixes from the December 22 review:** G-AIRMETs, landslides (NASA COOLR map service), meteorites (a saved
  copy in `app/data/meteorites.csv.gz`), upstream errors that name their cause and are remembered briefly,
  German motorways and ocean gliders answering in parts, Tor relays counted per country.
- **Personal-use layers:** the reference rows held back only by non-commercial licences or missing terms are
  now working layers (bird song, OONI, magnetic observatories, neutron monitors, hydrothermal vents, weather
  stations, whale buoys, food insecurity, gravitational waves), plus ISS telemetry, Wikimedia ship photos,
  Overture places and a Re:Earth terrain choice. Data Library entries that wait for an operator opt-in are on
  by default (`MAP_LIBRARY_OPT_IN` narrows them).
- **Housekeeping:** all 14 interface languages complete; the keys panel names the real cost of each key; Python packages updated (FastAPI 0.168, sse-starlette 4,
  pyarrow 27); the unused Cesium builds (`Cesium.js`, `index.cjs`) and `panopta-monogram.webp` removed.

## December 25: the job process under stress (branch `duetedits_feature`)

The job process for connected apps (`docs/AGENTIC_PLAN.md`) was run hard over the live connection in a real browser. What changed:

- **A query that fills memory no longer takes the tab down.** Queries run in a worker inside a hidden page on the other
  local name of the server (`127.0.0.1` and `localhost` are two sites, so the browser gives it a process of its own):
  `isolated-worker.js`, `query-host.js`, `GET /api/v1/live/query-host.html`. If that process dies, the query and any beside it
  are told so in words, and the map goes on. Where the hidden page cannot start, queries run in a page worker as before.
- **A tab closed, reloaded or put to sleep in the middle of a command** now gives the app a readable answer instead of
  `still_working` for ever (`LOST_SECONDS` in `services/live.py`, and `pagehide` in `connect.js`). The sharing ends with it,
  so a frozen page cannot run the command later. Measured: reload 12 s, closed tab 36 s.
- **Satellites in a query were slow because of the server**, not `queries.js`: FastAPI's encoder took about a second for each
  12 MB answer, and the whole answer was compressed at level 9. Capability answers are now written with `pydantic_core.to_json`
  (NaN and infinity become null) and compressed at level 6 (`main.py`). Twelve queries at once: about 1.5 s each, was 13 s.
- **Drawings are not stopped for a busy graphics card.** The drawing worker says when it waits for the GPU (`reading`), and
  the heartbeat ignores ticks that arrive late because the page itself was busy. A drawing stopped by the map is reported
  with its reason, one the person cleaned away as gone, and one the map could not measure in time costs no round the first time.
- `map.routes` with 25,000 aircraft: 22 ms a frame in Node, was 53 ms.
- Gate messages that cost an app an extra round were made plainer (`jobs.py`, `rules.py`, the GUIDE's examples in `map_tools.py`),
  and a place may be written as "world", "the view", a name or a list of names.
- A satellite that a query placed itself (its number then reads `satellite_number`) is drawn as a satellite by `model` and `routes`.
- Tests: `tests/test_stress_fixes.py`, `tests/test_live_routes.py`, `tests/js/isolated-worker.test.mjs`, and the smoke check
  `a_drawing_moves_the_view_only_after_a_press_and_shows_ships_and_satellites_as_models`.

## CI/CD (December 26)

Workflows live in `.github/workflows/`; the README's "CI and releases" table says what runs where.
- They run on pushes and pull requests to `main` and `duetedits_feature`. GitHub starts scheduled runs only from the files on
  the default branch: the daily audit and the weekly full suite start once these files are on `main`. They then read
  `SCHEDULED_BRANCH` (set at the top of `security.yml` and `nightly-smoke.yml`).
- `ci.yml` is also a reusable workflow (`workflow_call`): `release.yml` runs it before publishing anything.
- `.github/actions/serve` installs the app, starts it without keys and, when asked, installs Chromium.
- The browser checks of every push are the names in `CORE` in `scripts/smoke.py`, in six parts, each failed one tried once
  more. Add a check there when it does not depend on somebody else's service and passes without a graphics card. A name that
  no longer exists stops the run. Everything else runs weekly with `--report-only`.
- On Linux `scripts/smoke.py` renders with SwiftShader; `SMOKE_GPU=software` does the same on a Mac, where it takes every
  processor core: do not run many checks that way there. `--keyless` shows the map as without a Cesium key.
- `TEST_SLOWER=4` gives the speed tests of the browser modules four times as long (`tests/js/setup.mjs`).
- `scripts/dependency_report.py` replaces Dependabot: vulnerabilities and newer versions become one GitHub issue each per
  branch, assigned to the owner. A finding never fails the run; a source that could not be asked does. An issue closed by the
  owner stays closed until something new is found.
- When a file in `app/views/static/vendor/` changes, write its version in `.github/vendored-js/package.json` and run
  `npm install --package-lock-only` there; `tests/test_project_rules.py` compares the two.
- `.gitleaksignore` names seven false alarms in old commits. `.github/zizmor.yml` allows actions named by version tag.
- Lint rules are in `pyproject.toml` `[tool.ruff]`: mistakes only (pyflakes, bugbear, syntax), not style.
- The Dockerfile's uv must read `uv.lock` (format revision 5 needs uv 0.13 or later).

## Architecture

```
app/main.py                FastAPI app, lifespan (shared FeedClient, startup prefetch), JSON error handler
app/controllers/           HTTP routes, all under /api/v1 (pages.py serves the globe page at /)
  layers.py                layer catalog and features, aircraft, satellites, wind, routes, imagery,
                           sky, places (geocoding), regions (outlines), tiles proxies
  globe.py                 globe config (/globe), keys list, country facts, Esri Wayback releases
  premium.py               keyed tile proxies
  media.py, tiles3d.py     image/HLS proxy (CORS), Google 3D tiles proxy (key stays on the server)
  annotations.py           small shared pin board used by the MCP server
  streetview.py            Street View nearest panorama (free metadata lookup)
app/services/feeds/        one module per family of upstream feeds; http.py = FeedClient (httpx, LRU cache,
                           in-flight de-duplication, stale-on-error); catalog.py = the layer registry
app/services/              places (bundled gazetteer), recent_imagery (STAC/CMR + rio-tiler),
                           ephemeris (Astronomy Engine), buildings (OSM roofs), keys (key registry)
app/data/                  bundled data: cities, airports, camera packs, infrastructure, transit sources
app/mcp_server.py          MCP server, 61 tools, all on the shared capabilities; served by the web app at /mcp, or alone over stdio or HTTP
app/controllers/mcp.py     /mcp and the add-on for the Claude app (services/addon.py, data/addon/); this computer only
app/services/map_tools.py  the tools and actions of an open map, as a connected app is told them; lookup.py (names), geography.py (outlines)
app/services/capabilities.py  one registry of abilities for MCP and the app; live.py shares an open map
app/services/tracks.py     vessel trails recorded from the AIS layers (for get_vessel_track)
app/views/templates/earth.html   the only page
app/views/static/earth/    the browser app (ES modules, no build step)
  main.js       boot, selection (ring, info panel), wiring of every module, window.earth for debugging
  scene.js      Cesium viewer, imagery, terrain, lighting, photoreal 3D tiles, flyTo helpers
  layers.js     layer engine (fetch, refresh, draw billboards/lines/polygons, filters, lift to terrain)
  air.js        aircraft (billboards, 3D models near the camera, follow cam, route bows)
  space.js      satellites (SGP4 positions from the server, orbits, ride-along)
  planets.js    Sun, Moon, planets from /sky
  map-control.js  what a connected app can do with the open map (ACTIONS table); results.js shows matches in the right-hand box
  connect.js    the MCP pill and its drop: copy or replace the prompt, the connection's state, its steps and drawings; live.js (the link to the server),
                liquid.js (the glass drop's shape, springs and light) and liquid-worker.js (the thread it is drawn on)
  searchbox.js  the search box; basic.js (places and one layer's switch)
  net.js        getJSON (safe JSON fetch) and resolvePlace (geocode)
  nav.js        zoom/tilt controls, 2D/3D toggle, directions
  ui.js         drawers, settings, keys panel, foot-of-map pills (sidebar.js lists the layers, workspace-dock.js is the dock)
  info.js, viewshed.js, timemachine.js, weather.js, traffic.js(+worker), buildings.js, terrain.js(+worker),
  scenes.js (share links, orbit), optics.js, models.js, icons.js, sky.js (GPU line renderer, NOT astronomy)
  boot.js       boot stages on the splash (timings in window.earth.boot)
  map-tools.js  the 16 tools; globe-results.js (results kept, followed and watched), visuals.js (runs an app's own code),
                visual-sandbox.js (the worker it runs in), label-places.js (labels that do not overlap),
                dispatch.js and control-operator.js (named actions and controls)
  sonar.js, relief.js, adsb.js + sdr.js + sdr.worker.js (browser SDR)
```

### A connected MCP client

Panopta has no AI of its own. An app reaches the open map through MCP: `connect_globe` with the code from the MCP pill's
prompt, then `control_globe`. The page carries out each tool call (`connect.js`, `map-tools.js`) and says what really
happened. [Connecting through MCP](CONNECT-THROUGH-MCP.md) describes the tools, what stays with the person and how to check it.

**Jobs.** Anything that needs data or a drawing goes through a job: `open_job`, then the question, plan, queries, design,
drawing, review and answer, each checked before the next opens (`services/jobs.py`, `services/rules.py`;
[the plan](AGENTIC_PLAN.md) has the whole process and its limits). The app's code runs in two closed sandboxes: queries in
`query-sandbox.js` (in a process of its own, see December 25) and drawings in `visual-sandbox.js`. A command that takes longer
than the wait answers `still_working` with its `request_id`; sending the same `request_id` again waits for the same command,
and it runs once however often it is sent. A map that stops answering in the middle ends the sharing with a readable note.

**Exact requests** ("cameras in Texas", "flights from the USA to India") are one action, `show_on_map`. `POST /live/find`
(`services/finder.py`) runs it on the cached feeds without turning layers on, and keeps the matches for 30 minutes so
"only the Air India ones" narrows the same list. `map-control.js` pins just the matches (`layers.pin`) and hides the other
data layers until the results close: one flight is followed, several are listed.

**Control catalog.** Every button, switch, slider, list and field carries `data-control="<id>"`, its name in `app/views/static/earth/control-catalog.js` (tagged with `control(id, node)` from `controls.js`, or a `"data-control"` attribute). Each entry says what the control does and what using it takes. `tests/js/controls.test.mjs` fails when a control has no name or a name has no entry; the smoke check `every_control_is_named` does the same on screen. `node scripts/controls_report.mjs` writes `docs/CONTROLS.md`.

**The page's dispatcher.** `dispatch.js` is the one way a connected app reaches the page's own functions: an action from the server's list (`GET /live/tools`) with the arguments that list allows, or a control from the catalog through the Operator (`control-operator.js`), which opens the control's panel and leaves files, keys and anything that deletes or costs money to the person. The search box is never given it. Tests: `tests/js/dispatch.test.mjs`, `tests/js/map-tools.test.mjs`, smoke `wrong_requests_are_refused_in_words`, `search_finds_places_and_works_one_switch` and `two_countries_are_one_answer`.

**Traffic on the ground and at junctions.** Road heights come from AWS elevation tiles (sea level), but Cesium World Terrain and Re:Earth draw ellipsoid heights, tens of metres apart (the geoid: about 27 m in Dallas, 60 to 100 m in India), so cars hovered above the streets. Each road tile now learns its own offset from what its vehicles measure under them (`learnDrop` in `traffic.js`, the median of recent drops, ignoring impossible ones from terrain still coarse), and each vehicle follows the drawn ground within 40 m of it. In `traffic-sim.js` movements that do not cross share a junction (a queue following its leader, opposite approaches going straight or turning to their own kerb, the two carriageways of a divided road), an approach that has waited 6 simulated seconds gets its turn, and a vehicle that cannot move for 90 simulated seconds leaves the road, as dedicated traffic simulators do. Downtown Dallas: half the cars stood still before, about 30% after (smoke `traffic_sits_on_the_ground_and_flows`).

### Keys

All optional; see `.env.example` and `app/services/keys.py`. Important ones: `CESIUM_ION_TOKEN` (free for personal non-commercial use: photoreal Google
3D tiles via ion, Cesium World Terrain, OSM Buildings), `GOOGLE_MAPS_API_KEY` (metered photoreal tiles and
geocoding), `OPENSKY_*`, `TOMTOM_API_KEY`, `FIRMS_MAP_KEY`, `PLANET_API_KEY`, `SENTINEL_HUB_*`.
The photoreal keys in the owner's `.env` are empty,
which is why 3D cities outside well-mapped OSM areas look flat.

## State at handoff

- Work happens on `duetedits_feature`, which is pushed to GitHub. On December 22 it was 53 commits ahead of
  `main` and nothing behind; `main` was last changed on December 13 (7f6256c, "Improve globe navigation and
  terrain detail"). Commit and push only when the owner asks (`AGENTS.md`).
- The `.mcp.json` file on the owner's machine holds a private path and `.env` holds keys: never commit either.
- Still open from the December 19 handoff (`docs/archive/HANDOFF-2026-12-19.md`):
  - 3D buildings: the sinking and jumping were fixed on December 20, but its "done when" check (screenshots at
    1,200, 300 and 69 m in Miami Gardens, a downtown, San Francisco and Hyderabad, with and without the Cesium
    key) has no recorded result.
- Not checked in a browser on December 22: the completed translations, the removal of the unused Cesium builds
  and the package updates (the Python and browser-module unit tests pass; `scripts/smoke.py` was not run).
- Earlier work (December 9 to 11), since committed:
  - `/places`: Photon and OpenStreetMap Nominatim in parallel (first with results wins, 7 s cap each),
    `near=lat,lon` ranking, 404 JSON when nothing matches; `FeedError` messages kept through the cache.
  - `app/main.py`: catch-all exception handler that answers JSON (no bare text 500s).
  - `net.js` (new): `getJSON` used by every module; `resolvePlace`.
  - Regions fall back to a box; photoreal without a key falls back to OSM buildings.
  - `AGENTS.md`, `docs/HANDOFF.md`, `docs/TODO.md`, `scripts/smoke.py`.
  - Offline place search indexes 211,976 bundled Wikidata landmark records from
    `app/data/places/landmarks.json.gz`. It matches names and aliases, ranks ambiguous matches using
    proximity and notability, and uses the remote geocoders only when the bundled data has no match.
    Full and short plus codes, MGRS, and WGS84 UTM work locally. The `landmark_search` smoke check
    covers the API, the search box, and the fly-to action.
  - A country after the name ("Hyderabad, Pakistan", "Hyderabad in Pakistan", "Paris France") keeps only that
    country's matches (`country_scope` in `places.py`, names from `app/data/places/countries.json`, CLDR in the
    interface's languages). Before, an airport's alias won and plain "Hyderabad" meant India. It applies only
    when the whole text names nothing exactly ("New Mexico" stays the state), and a country with no such place
    ("Atlanta, Georgia") goes on to the remote geocoders.
  - House addresses are read in the order and script they are written (`address_text.py`: "Marienplatz 8, München",
    "Carrera 6 # 15-88", "東京都港区芝公園4-2-8"), then compared part by part with what the services answer
    (`addresses.py`: `judge`, `settle`). Only one confirmed house is flown to. A city in another language ("Praha") is
    confirmed by Nominatim, which matches every word; a bundled city of that name far away vetoes it (Buñol is in the
    province of Valencia). A number the geocoders lack is looked for along its street in Overture's address tiles
    (`mapped_houses` in `layers.py`), and a number found nowhere returns the street with `missing_number`. Japan's
    tiles hold blocks, so those pins say "The block, not the door". Tests: `tests/test_address_text.py`,
    `tests/test_address_search.py`, smoke `addresses_land_in_the_middle_of_the_screen`.
  - `earth.flyTo` never aims at sea level because the terrain was slow: `groundHeight` takes a coarse tile meanwhile and
    the place is centred again when the detailed height arrives.
- Verified (headless Chromium): "show the apple park" → Cupertino, "show me DFW", Taj Mahal,
  Springfield IL, earthquakes in Japan (3, framed), DFW→Apple Park flight route, recent imagery of Apple
  Park, nonsense place → readable "couldn't find" message, no page errors.

## Traps already hit (do not repeat)

- `sky.js` is imported by air.js, space.js and weather.js for `LinePrimitive`: never overwrite it.
- Cesium cannot place geometry at the Earth's centre: never show an entity before its position is set
  (the Moon crashed rendering this way).
- `Feature.geometry` (app/models/layers.py) is a dict, not an object.
- WebKit reports a JSON parse of an HTML/text error page as "The string did not match the expected
  pattern": always use `getJSON`.
- Two separately ground-clamped markers settle at different moments and drift apart while zooming: draw
  the selection ring in the icon's own billboard collection (main.js `ringAt`).
- Layers with more than 1500 points are not clamped to terrain for speed; `layers.js liftNearView` lifts
  the visible ones when the camera is low.
- Nominatim needs `accept-language=en`, at most one request a second, and caching (done in /regions).
- The STAC datetime must be RFC3339 (`…T00:00:00Z/..`).
- Planet/sky positions update in `scene.preRender`; with request-render mode, force a render when testing.
- The intro flight overrides `camera.setView` for about 5 s after load: wait or `cancelFlight()` in tests.
- A module named like a route function shadows it (`recent_imagery` was imported `as latest`).

